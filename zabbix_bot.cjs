const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('node:child_process');
const dotenv = require('dotenv');
const winston = require('winston');
const Holidays = require('date-holidays');

const envPath = path.resolve(__dirname, '.env');
dotenv.config({ path: envPath });

const hd = new Holidays('BR', 'SP');

// ======================
// LOGGER
// ======================

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({
      format: 'YYYY-MM-DD HH:mm:ss'
    }),
    winston.format.printf(
      ({ timestamp, level, message }) =>
        `${timestamp} [${level.toUpperCase()}] ${message}`
    )
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: path.join(__dirname, 'zabbix.log') })
  ]
});

// ======================
// CONFIG
// ======================

const {
  ZABBIX_AE_URL,
  ZABBIX_AE_DASHBOARD_URL,
  ZABBIX_AE_USER,
  ZABBIX_AE_PASS,
  WHATSAPP_GRUPO_AE,
  CHECK_INTERVAL,
  API_TOKEN,
  API_PORT_WHATSAPP
} = process.env;

const TEMPO_MINIMO_ALERTA_MS = 5 * 60 * 1000;
const API_PORT = parseInt(API_PORT_WHATSAPP || 3241, 10);

function validarConfig() {
  const obrigatorias = {
    ZABBIX_AE_URL,
    ZABBIX_AE_DASHBOARD_URL,
    ZABBIX_AE_USER,
    ZABBIX_AE_PASS,
    WHATSAPP_GRUPO_AE,
    API_TOKEN
  };

  const ausentes = Object.entries(obrigatorias)
    .filter(([, valor]) => !valor)
    .map(([nome]) => nome);

  if (ausentes.length > 0) {
    throw new Error(`Variaveis ausentes no .env: ${ausentes.join(', ')}. Caminho usado: ${envPath}`);
  }

  if (!Number.isInteger(API_PORT) || API_PORT <= 0) {
    throw new Error(`API_PORT_WHATSAPP invalido: ${API_PORT_WHATSAPP}`);
  }
}

// ======================
// UTIL
// ======================

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function criarChaveAlerta(alerta) {
  return `${alerta.host}|${alerta.problem}|${alerta.severity}`;
}

// Feriados municipais de SP
const feriadosMunicipais = [
  '01-25' // Aniversário de São Paulo
];

function estaEmHorarioPermitido() {
  const agora = new Date();

  // Sábado (6) ou Domingo (0)
  if ([0, 6].includes(agora.getDay())) {
    return true;
  }

  // Feriados municipais SP (manual)
  const mesDia = 
    String(agora.getMonth() + 1).padStart(2, '0') + 
    '-' + 
    String(agora.getDate()).padStart(2, '0');

  if (feriadosMunicipais.includes(mesDia)) {
    logger.info(`Feriado municipal detectado: ${mesDia}`);
    return true;
  }

  // Feriados SP (biblioteca)
  if (hd.isHoliday(agora)) {
    const feriado = hd.isHoliday(agora);
    logger.info(
      `Feriado detectado: ${Array.isArray(feriado) ? feriado[0].name : feriado.name}`
    );
    return true;
  }

  const hora = agora.getHours();

  // Segunda a Sexta: 19h até 07h
  return hora >= 19 || hora < 7;
}

async function enviarParaApiWhatsApp(data) {
  return new Promise((resolve, reject) => {
    const jsonData = JSON.stringify(data);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData),
      'X-API-Token': API_TOKEN
    };

    const options = {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: '/',
      method: 'POST',
      headers
    };

    const req = http.request(options, res => {
      let responseData = '';

      res.on('data', chunk => {
        responseData += chunk;
      });

      res.on('end', () => {
        const statusCode = res.statusCode || 0;
        const resposta = responseData.trim();

        if (!resposta) {
          reject(new Error(`API WhatsApp retornou resposta vazia. HTTP ${statusCode}`));
          return;
        }

        let response;

        try {
          response = JSON.parse(resposta);
        } catch (error) {
          reject(new Error(`API WhatsApp retornou JSON invalido. HTTP ${statusCode}. Resposta: ${resposta.slice(0, 500)}`));
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          reject(new Error(`API WhatsApp retornou HTTP ${statusCode}. Resposta: ${resposta.slice(0, 500)}`));
          return;
        }

        if (response.success) {
          resolve(response);
          return;
        }

        reject(new Error(response.error || response.message || `API WhatsApp retornou success=false. Resposta: ${resposta.slice(0, 500)}`));
      });
    });

    req.on('error', error => {
      logger.error(
        `Falha ao conectar em ${options.hostname}:${options.port}`
      );

      logger.error(
        `Code=${error.code} Address=${error.address} Port=${error.port}`
      );

      reject(error);
    });

    req.setTimeout(30000, () => {
      req.destroy(new Error(`Timeout ao enviar mensagem para API WhatsApp em localhost:${API_PORT}`));
    });

    req.write(jsonData);
    req.end();
  });
}

async function enviarMensagemWhatsApp(message) {
  await enviarParaApiWhatsApp({
    groupId: WHATSAPP_GRUPO_AE,
    message,
    tipo: 2
  });
}

// ======================
// CONTROLE DE ALERTAS
// ======================

const estadoFile = path.join(__dirname, 'alertas_estado.json');
let alertasEstado = new Map();
let processamentoEmAndamento = false;

function carregarEstado() {
  if (!fs.existsSync(estadoFile)) return;

  try {
    const data = JSON.parse(fs.readFileSync(estadoFile, 'utf8'));
    alertasEstado = new Map(Object.entries(data));
  } catch (e) {
    logger.error(`Erro carregando alertas_estado.json: ${e.message}`);
  }
}

function salvarEstado() {
  fs.writeFileSync(
    estadoFile,
    JSON.stringify(Object.fromEntries(alertasEstado), null, 2)
  );
}

// ======================
// ZABBIX
// ======================

let browser;
let page;

async function iniciarZabbix() {
  logger.info('Abrindo navegador...');

  browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  page = await browser.newPage();

  logger.info('Abrindo login do Zabbix...');

  const loginResponse = await page.goto(ZABBIX_AE_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000
  });

  const loginStatus = loginResponse?.status();

  // DEBUG SCREENSHOT
  await page.screenshot({ path: path.join(__dirname, 'debug_login.png') });

  if (loginStatus && loginStatus >= 500) {
    await page.screenshot({ path: path.join(__dirname, 'debug_login_http_error.png') });
    throw new Error(`Zabbix indisponivel no login. HTTP ${loginStatus}. Verifique VPN, proxy, nginx ou servico do Zabbix.`);
  }

  if (loginStatus && loginStatus >= 400) {
    await page.screenshot({ path: path.join(__dirname, 'debug_login_http_error.png') });
    throw new Error(`Falha ao abrir login do Zabbix. HTTP ${loginStatus}. Verifique ZABBIX_AE_URL.`);
  }

  // ======================
  // LOGIN ROBUSTO
  // ======================

  try {
    // tenta selector padrao
    await page.waitForSelector('#name', {
      timeout: 15000
    });

    await page.type('#name', ZABBIX_AE_USER, { delay: 50 });
    await page.type('input[name="password"]', ZABBIX_AE_PASS, { delay: 50 });

  } catch (e) {
    logger.warn('Selector padrao falhou, tentando fallback...');

    // fallback (Zabbix moderno)
    await page.waitForSelector('#name, input[name="username"], input[type="text"]', { timeout: 30000 });

    const inputs = await page.$$('input');

    if (inputs.length >= 2) {
      await inputs[0].type(ZABBIX_AE_USER, { delay: 50 });
      await inputs[1].type(ZABBIX_AE_PASS, { delay: 50 });
    } else {
      throw new Error('Campos de login nao encontrados');
    }
  }

  logger.info('Enviando login...');

  await Promise.all([
    page.keyboard.press('Enter'),
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 })
  ]);

  logger.info('Login realizado');

  const dashboardResponse = await page.goto(ZABBIX_AE_DASHBOARD_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000
  });

  const dashboardStatus = dashboardResponse?.status();

  if (dashboardStatus && dashboardStatus >= 500) {
    await page.screenshot({ path: path.join(__dirname, 'debug_dashboard_http_error.png') });
    throw new Error(`Zabbix indisponivel no dashboard. HTTP ${dashboardStatus}. Verifique VPN, proxy, nginx ou servico do Zabbix.`);
  }

  if (dashboardStatus && dashboardStatus >= 400) {
    await page.screenshot({ path: path.join(__dirname, 'debug_dashboard_http_error.png') });
    throw new Error(`Falha ao abrir dashboard do Zabbix. HTTP ${dashboardStatus}. Verifique ZABBIX_AE_DASHBOARD_URL.`);
  }

  await sleep(10000);

  logger.info('Dashboard carregado');
}

// ======================
// COLETA
// ======================

async function coletarAlertas() {
  logger.info('Atualizando dashboard...');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(8000);

  const alertas = await page.evaluate(() => {
    const resultado = [];

    document.querySelectorAll('.list-table tbody tr').forEach(row => {
      const cols = row.querySelectorAll('td');
      if (cols.length < 6) return;
      resultado.push({
        severity: cols[2]?.innerText.trim(),
        host: cols[4]?.innerText.trim(),
        problem: cols[5]?.innerText.trim()
      });
    });

    return resultado;
  });

  return alertas.filter(a => ['High', 'Disaster'].includes(a.severity));
}

// ======================
// ENVIO
// ======================

async function processarAlertas() {
  if (!estaEmHorarioPermitido()) {
    logger.info('Fora da janela operacional do cliente AE.');
    return;
  }

  if (processamentoEmAndamento) {
    logger.warn('Processamento anterior ainda em andamento, pulando ciclo.');
    return;
  }

  processamentoEmAndamento = true;

  try {
    const alertas = await coletarAlertas();
    const alertasAtuais = new Set();
    const agora = Date.now();

    for (const alerta of alertas) {
      const chave = criarChaveAlerta(alerta);
      alertasAtuais.add(chave);

      let estado = alertasEstado.get(chave);

      if (!estado) {
        estado = {
          firstSeenAt: agora,
          notified: false,
          alerta
        };

        alertasEstado.set(chave, estado);
        salvarEstado();

        logger.info(`Alerta detectado, aguardando 5 minutos: ${chave}`);
        continue;
      }

      estado.alerta = alerta;

      const tempoAtivo = agora - estado.firstSeenAt;

      if (!estado.notified && tempoAtivo >= TEMPO_MINIMO_ALERTA_MS) {
        const mensagem = `🚨 *ALERTA DE MONITORAMENTO* - *ZABBIX [AGÊNCIA ESTADO]*\n\n*🖥️ Host:* ${alerta.host}\n*📋 Evento:* ${alerta.problem}\n*⚠️ Severidade:* ${alerta.severity}\n\n*Equipe BOC*\n*Core | Technologies*`;
        logger.info(`Enviando alerta: ${chave}`);

        await enviarMensagemWhatsApp(mensagem);

        estado.notified = true;
        salvarEstado();
      }
    }

    for (const [chave, estado] of alertasEstado) {
      if (alertasAtuais.has(chave)) continue;

      if (estado.notified) {
        const alerta = estado.alerta;

        const mensagem = `*✅Evento normalizado:* ${alerta.host}\n | ${alerta.problem}`;

        logger.info(`Enviando normalizacao: ${chave}`);

        await enviarMensagemWhatsApp(mensagem);
      } else {
        const tempoMonitoradoMs = Date.now() - estado.firstSeenAt;
        const tempoMonitoradoMin = Math.floor(tempoMonitoradoMs / 60000);

        logger.info(`Alerta saiu sem envio confirmado apos ${tempoMonitoradoMin} minuto(s): ${chave}`);
      }

      alertasEstado.delete(chave);
      salvarEstado();
    }

  } catch (err) {
    logger.error(`Erro: ${err?.stack || err?.message || String(err)}`);
  } finally {
    processamentoEmAndamento = false;
  }
}

// ======================
// LOOP
// ======================

let ultimoCheckpointAgendado = null;

function horasDeCheckpoint(agora) {
  const fimDeSemana = [0, 6].includes(agora.getDay());
  const feriado = Boolean(hd.isHoliday(agora));
  return fimDeSemana || feriado ? [0, 12] : [0, 7, 19];
}

function verificarCheckpointAgendado() {
  const agora = new Date();
  const horasProgramadas = horasDeCheckpoint(agora);

  // Run once during the first five minutes of each scheduled hour, including
  // when the monitor starts shortly after the exact hour.
  if (!horasProgramadas.includes(agora.getHours()) || agora.getMinutes() >= 5) {
    return;
  }

  const slot = `${agora.getFullYear()}-${agora.getMonth() + 1}-${agora.getDate()}-${agora.getHours()}`;
  if (slot === ultimoCheckpointAgendado) return;
  ultimoCheckpointAgendado = slot;

  logger.info('Iniciando checkpoint agendado do Zabbix AE.');
  const checkpoint = spawn(
    process.execPath,
    [path.join(__dirname, 'checkpoint_AE.cjs')],
    { cwd: __dirname, env: process.env, stdio: 'inherit' }
  );

  checkpoint.on('error', error => {
    logger.error(`Falha ao iniciar checkpoint: ${error.message}`);
  });
  checkpoint.on('exit', (code, signal) => {
    if (code === 0) {
      logger.info('Processo de checkpoint agendado encerrado.');
    } else {
      logger.error(`Processo de checkpoint encerrou com code=${code} signal=${signal || 'none'}.`);
    }
  });
}

async function iniciarMonitoramento() {
  try {
    validarConfig();
    carregarEstado();
    await iniciarZabbix();

    verificarCheckpointAgendado();
    setInterval(verificarCheckpointAgendado, 30000);

    await processarAlertas();

    setInterval(
      processarAlertas,
      parseInt(CHECK_INTERVAL || 60000, 10)
    );

  } catch (err) {
    logger.error(`Falha inicial: ${err.message}`);
  }
}

iniciarMonitoramento();
