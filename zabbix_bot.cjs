const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const http = require('http');
const dotenv = require('dotenv');
const winston = require('winston');
const Holidays = require('date-holidays');
const {
  checkAECheckpointAndSend,
  deveExecutarCheckpoint,
  sessaoZabbixExpirada,
} = require('./checkpoint_AE.cjs');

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
  WHATSAPP_GRUPO_AE,
  CHECK_INTERVAL,
  API_TOKEN,
  API_PORT_WHATSAPP
} = process.env;

const TEMPO_MINIMO_ALERTA_MS = 5 * 60 * 1000;
const API_PORT = parseInt(API_PORT_WHATSAPP || 3241, 10);
const ZABBIX_AE_BROWSER_DATA_DIR = path.resolve(
  __dirname,
  process.env.ZABBIX_AE_BROWSER_DATA_DIR || 'data/zabbix-profile'
);

function insecureHttpOriginArgs(url) {
  if (!url) return [];
  const parsedUrl = new URL(url);
  return parsedUrl.protocol === 'http:'
    ? [`--unsafely-treat-insecure-origin-as-secure=${parsedUrl.origin}`]
    : [];
}

function validarConfig() {
  const obrigatorias = {
    ZABBIX_AE_URL,
    ZABBIX_AE_DASHBOARD_URL,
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

function normalizarSeveridade(severidade) {
  const valor = String(severidade || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (['high', 'alta'].includes(valor)) return 'High';
  if (['disaster', 'desastre'].includes(valor)) return 'Disaster';
  if (/^p\s*[-:]?\s*3$/.test(valor)) return 'P3';
  return null;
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
let checkpointEmAndamento = false;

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
    headless: false,
    userDataDir: ZABBIX_AE_BROWSER_DATA_DIR,
    ignoreHTTPSErrors: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-features=HttpsFirstBalancedModeAutoEnable',
      ...insecureHttpOriginArgs(ZABBIX_AE_URL),
    ]
  });

  page = await browser.newPage();

  logger.info('Abrindo dashboard do Zabbix com a sessão persistente...');

  const loginResponse = await page.goto(ZABBIX_AE_DASHBOARD_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000
  });

  const loginStatus = loginResponse?.status();

  await page.screenshot({ path: path.join(__dirname, 'debug_login.png') });

  if (loginStatus && loginStatus >= 500) {
    await page.screenshot({ path: path.join(__dirname, 'debug_login_http_error.png') });
    throw new Error(`Zabbix indisponivel no login. HTTP ${loginStatus}. Verifique VPN, proxy, nginx ou servico do Zabbix.`);
  }

  if (loginStatus && loginStatus >= 400) {
    await page.screenshot({ path: path.join(__dirname, 'debug_login_http_error.png') });
    throw new Error(`Falha ao abrir dashboard do Zabbix. HTTP ${loginStatus}. Verifique ZABBIX_AE_DASHBOARD_URL.`);
  }

  await sleep(5000);
  if (await sessaoZabbixExpirada(page)) {
    throw new Error('Sessão Zabbix ausente ou expirada. Execute npm.cmd run authenticate e conclua o MFA.');
  }

  await page.waitForSelector('.list-table', { timeout: 60000 });
  logger.info('Dashboard Zabbix autenticado e pronto.');
}

// ======================
// COLETA
// ======================

async function coletarAlertas() {
  logger.info('Atualizando dashboard...');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(8000);

  if (await sessaoZabbixExpirada(page)) {
    throw new Error('Sessão Zabbix expirou. Execute npm.cmd run authenticate e conclua o MFA.');
  }

  const tabela = await page.evaluate(() => {
    const tabela = document.querySelector('.list-table');
    if (!tabela) return { headers: [], indices: {}, linhas: [] };

    const normalizar = texto => String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
    const headers = [...tabela.querySelectorAll('thead th, [role="columnheader"]')]
      .map(celula => normalizar(celula.innerText || celula.getAttribute('aria-label') || celula.title));
    const localizarColuna = aliases => {
      const exata = headers.findIndex(header => aliases.includes(header));
      return exata >= 0
        ? exata
        : headers.findIndex(header => aliases.some(alias => header.includes(alias)));
    };
    const indices = {
      severity: localizarColuna(['severity', 'severidade', 'gravidade', 'priority', 'prioridade']),
      host: localizarColuna(['host', 'hosts']),
      problem: localizarColuna(['problem', 'problema', 'event', 'evento']),
    };
    const linhas = [...tabela.querySelectorAll('tbody tr')].map(row => {
      const celulas = [...row.querySelectorAll('td')].map(celula => celula.innerText.trim());
      return {
        severity: indices.severity >= 0 ? celulas[indices.severity] || '' : '',
        host: indices.host >= 0 ? celulas[indices.host] || '' : '',
        problem: indices.problem >= 0 ? celulas[indices.problem] || '' : '',
        contexto: row.innerText.trim(),
        celulas,
      };
    });

    return { headers, indices, linhas };
  });

  const { headers, indices, linhas } = tabela;
  if (Object.keys(indices).length === 0) {
    logger.warn('Não encontrei a tabela de problemas do Zabbix com a classe .list-table.');
    return [];
  }

  const colunasAusentes = Object.entries(indices)
    .filter(([, indice]) => indice < 0)
    .map(([nome]) => nome);
  if (colunasAusentes.length > 0) {
    const primeiraLinha = linhas[0]?.celulas.join(' | ') || 'nenhuma linha';
    logger.warn(
      `Não identifiquei as colunas ${colunasAusentes.join(', ')}. Cabeçalhos lidos: ${headers.join(' | ') || 'nenhum'}. Primeira linha: ${primeiraLinha}.`
    );
    return [];
  }

  for (const linha of linhas) delete linha.celulas;

  const avaliados = linhas
    .map(alerta => {
      const severidadeOriginal = String(alerta.severity || '').trim();
      const severidade = normalizarSeveridade(severidadeOriginal);
      const contexto = `${alerta.contexto} ${alerta.host} ${alerta.problem}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      const ehP3 = severidade === 'P3' || /\bp\s*[-:]?\s*3\b/i.test(contexto);
      const ehPreProd = /\bpre[\s_-]?(?:prod(?:uction)?|producao)\b/i.test(contexto);

      return {
        ...alerta,
        severity: severidade || severidadeOriginal || (ehP3 ? 'P3' : 'Não informada'),
        deveEnviar:
          ['High', 'Disaster'].includes(severidade) || ehP3 || ehPreProd,
      };
    });

  if (avaliados.length === 0) {
    logger.info('Nenhuma linha de alerta foi lida na tabela do Zabbix.');
  } else {
    const detalhes = avaliados.map(alerta => {
      const situacao = alerta.deveEnviar ? 'ENVIAR' : 'IGNORAR';
      const severidade = alerta.severity || 'Sem severidade';
      const host = String(alerta.host || 'Sem host').replace(/\s+/g, ' ').trim();
      const problema = String(alerta.problem || 'Sem evento').replace(/\s+/g, ' ').trim();
      return `- [${situacao}] ${severidade} | ${host} | ${problema}`;
    });
    logger.info(`Alertas lidos do Zabbix:\n${detalhes.join('\n')}`);
  }

  return avaliados
    .filter(alerta => alerta.deveEnviar)
    .map(({ contexto, deveEnviar, ...alerta }) => alerta);
}

// ======================
// ENVIO
// ======================

async function processarAlertas() {
  if (!estaEmHorarioPermitido()) {
    logger.info('Fora da janela operacional do cliente AE.');
    return;
  }

  if (checkpointEmAndamento) {
    logger.info('Checkpoint em andamento; ciclo de alertas adiado.');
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

function verificarCheckpointAgendado() {
  const agora = new Date();

  // Run once during the first five minutes of each scheduled hour, including
  // when the monitor starts shortly after the exact hour.
  if (!deveExecutarCheckpoint(agora) || agora.getMinutes() >= 5) {
    return;
  }

  const slot = `${agora.getFullYear()}-${agora.getMonth() + 1}-${agora.getDate()}-${agora.getHours()}`;
  if (
    slot === ultimoCheckpointAgendado ||
    processamentoEmAndamento ||
    checkpointEmAndamento
  ) return;

  ultimoCheckpointAgendado = slot;
  checkpointEmAndamento = true;

  logger.info('Iniciando checkpoint agendado do Zabbix AE.');
  checkAECheckpointAndSend(page)
    .then(() => logger.info('Checkpoint agendado do Zabbix AE concluído.'))
    .catch(error => logger.error(`Falha no checkpoint agendado: ${error.message}`))
    .finally(() => { checkpointEmAndamento = false; });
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
    if (browser) await browser.close().catch(() => {});
  }
}

iniciarMonitoramento();
