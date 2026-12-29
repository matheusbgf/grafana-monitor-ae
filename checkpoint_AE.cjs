'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer');
const dotenv = require('dotenv');
const Holidays = require('date-holidays');

// O processo principal carrega o .env antes de importar este módulo.
// Se o checkpoint for executado diretamente, ele carrega seu próprio ambiente.
if (require.main === module) {
  dotenv.config({ path: path.resolve(__dirname, '.env') });
}

const hd = new Holidays('BR', 'SP');

const ZABBIX_AE_URL = process.env.ZABBIX_AE_URL || '';
const ZABBIX_AE_DASHBOARD_URL = process.env.ZABBIX_AE_DASHBOARD_URL || '';
const ZABBIX_AE_BROWSER_DATA_DIR = path.resolve(
  __dirname,
  process.env.ZABBIX_AE_BROWSER_DATA_DIR || 'data/zabbix-profile'
);
const AE_CHAT_ID = process.env.WHATSAPP_GRUPO_AE || '';
const API_TOKEN = process.env.API_TOKEN || '';
const API_PORT = Number.parseInt(
  process.env.API_PORT_WHATSAPP || process.env.API_PORT || '3241',
  10
);
const IMAGE_PATH = path.join(__dirname, 'prints', 'Checkpoint.png');

function insecureHttpOriginArgs(url) {
  if (!url) return [];

  const parsedUrl = new URL(url);

  return parsedUrl.protocol === 'http:'
    ? [`--unsafely-treat-insecure-origin-as-secure=${parsedUrl.origin}`]
    : [];
}

function validarConfigCheckpoint() {
  const obrigatorias = {
    ZABBIX_AE_URL,
    ZABBIX_AE_DASHBOARD_URL,
    WHATSAPP_GRUPO_AE: AE_CHAT_ID,
    API_TOKEN,
  };

  const ausentes = Object.entries(obrigatorias)
    .filter(([, valor]) => !valor)
    .map(([nome]) => nome);

  if (ausentes.length > 0) {
    throw new Error(
      `Configurações ausentes no ambiente: ${ausentes.join(', ')}. ` +
      'Verifique o arquivo .env carregado pelo processo principal.'
    );
  }

  if (!Number.isInteger(API_PORT) || API_PORT <= 0 || API_PORT > 65535) {
    throw new Error(`Porta da API WhatsApp inválida: ${API_PORT}`);
  }
}

function deveExecutarCheckpoint(agora = new Date()) {
  const fimDeSemana = [0, 6].includes(agora.getDay());
  const feriado = Boolean(hd.isHoliday(agora));
  const horas = fimDeSemana || feriado ? [0, 12] : [0, 7, 19];

  return horas.includes(agora.getHours());
}

async function sessaoZabbixExpirada(page) {
  if (!page || page.isClosed()) {
    throw new Error('Não é possível verificar a sessão: página do Zabbix indisponível.');
  }

  return page.evaluate(() => {
    const visivel = elemento => {
      if (!elemento) return false;

      const estilo = window.getComputedStyle(elemento);

      return estilo.display !== 'none' &&
        estilo.visibility !== 'hidden' &&
        elemento.getClientRects().length > 0;
    };

    const usuario = document.querySelector(
      '#name, input[name="username"], input[name="user"]'
    );
    const senha = document.querySelector('input[type="password"]');

    return visivel(usuario) || visivel(senha);
  });
}

async function enviarParaApiWhatsApp(data) {
  return new Promise((resolve, reject) => {
    const jsonData = JSON.stringify(data);

    const req = http.request({
      hostname: '127.0.0.1',
      port: API_PORT,
      path: '/',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(jsonData),
        'X-API-Token': API_TOKEN,
      },
    }, res => {
      let body = '';

      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk;
      });

      res.on('end', () => {
        let parsed;

        try {
          parsed = JSON.parse(body || '{}');
        } catch {
          reject(
            new Error(
              `API WhatsApp retornou JSON inválido (HTTP ${res.statusCode}). ` +
              `Resposta: ${body.slice(0, 500)}`
            )
          );
          return;
        }

        if (
          res.statusCode < 200 ||
          res.statusCode >= 300 ||
          !parsed.success
        ) {
          reject(
            new Error(
              parsed.error ||
              parsed.message ||
              `API WhatsApp retornou HTTP ${res.statusCode}.`
            )
          );
          return;
        }

        resolve(parsed);
      });
    });

    req.on('error', error => {
      reject(
        new Error(
          `Falha ao conectar à API WhatsApp em localhost:${API_PORT}: ${error.message}`
        )
      );
    });

    req.setTimeout(30000, () => {
      req.destroy(
        new Error('Timeout ao enviar o checkpoint para a API WhatsApp.')
      );
    });

    req.end(jsonData);
  });
}

async function checkAECheckpointAndSend(existingPage = null) {
  validarConfigCheckpoint();

  let browser = null;
  let page = existingPage;
  const paginaFoiCriadaAqui = !existingPage;

  try {
    if (!page) {
      fs.mkdirSync(ZABBIX_AE_BROWSER_DATA_DIR, { recursive: true });

      browser = await puppeteer.launch({
        headless: false,
        userDataDir: ZABBIX_AE_BROWSER_DATA_DIR,
        ignoreHTTPSErrors: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--ignore-certificate-errors',
          '--disable-features=HttpsFirstBalancedModeAutoEnable',
          ...insecureHttpOriginArgs(ZABBIX_AE_URL),
        ],
      });

      page = await browser.newPage();
    }

    if (page.isClosed()) {
      throw new Error('A página do Zabbix foi fechada antes da execução do checkpoint.');
    }

    page.setDefaultNavigationTimeout(120000);
    await page.setViewport({ width: 1920, height: 1080 });

    await page.goto(ZABBIX_AE_DASHBOARD_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });

    await page.waitForTimeout(5000);

    if (await sessaoZabbixExpirada(page)) {
      throw new Error(
        'Sessão Zabbix ausente ou expirada. Execute npm run authenticate e conclua o MFA.'
      );
    }

    fs.mkdirSync(path.dirname(IMAGE_PATH), { recursive: true });

    await page.screenshot({
      path: IMAGE_PATH,
      fullPage: false,
      timeout: 60000,
    });

    if (!fs.existsSync(IMAGE_PATH)) {
      throw new Error(`A captura do checkpoint não foi criada: ${IMAGE_PATH}`);
    }

    const imagem = fs.statSync(IMAGE_PATH);

    if (!imagem.isFile() || imagem.size === 0) {
      throw new Error(`A imagem do checkpoint está vazia ou inválida: ${IMAGE_PATH}`);
    }

    await enviarParaApiWhatsApp({
      groupId: AE_CHAT_ID,
      message:
        'Checkpoint - ZABBIX [AGÊNCIA ESTADO]\n\n' +
        '⏱️ Período atual do monitoramento.\n\n' +
        'Equipe BOC\nCore | Technologies',
      tipo: 1,
      imagePath: IMAGE_PATH,
    });

    console.log(`✅ Checkpoint Zabbix enviado: ${IMAGE_PATH}`);
  } catch (error) {
    error.message = `Falha no checkpoint Zabbix AE: ${error.message}`;
    throw error;
  } finally {
    // Quando a página é compartilhada com o monitor principal,
    // não fechamos o navegador nem a página existente.
    if (browser && paginaFoiCriadaAqui) {
      await browser.close().catch(() => {});
    }
  }
}

if (require.main === module) {
  console.log('🟩 Iniciando o checkpoint da AE...');

  try {
    validarConfigCheckpoint();

    if (!deveExecutarCheckpoint()) {
      console.log('⏭️ Checkpoint não programado para este horário.');
      process.exitCode = 0;
    } else {
      checkAECheckpointAndSend()
        .then(() => {
          console.log('🟩 Checkpoint concluído.');
        })
        .catch(error => {
          console.error(
            '🔴 Erro na execução do checkpoint:',
            error.stack || error.message || String(error)
          );
          process.exitCode = 1;
        });
    }
  } catch (error) {
    console.error(
      '🔴 Erro na configuração do checkpoint:',
      error.stack || error.message || String(error)
    );
    process.exitCode = 1;
  }
}

module.exports = {
  checkAECheckpointAndSend,
  deveExecutarCheckpoint,
  sessaoZabbixExpirada,
};
