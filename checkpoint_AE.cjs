'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const puppeteer = require('puppeteer');
const dotenv = require('dotenv');
const Holidays = require('date-holidays');

dotenv.config({ path: path.resolve(__dirname, '.env') });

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

function deveExecutarCheckpoint(agora = new Date()) {
  const fimDeSemana = [0, 6].includes(agora.getDay());
  const feriado = Boolean(hd.isHoliday(agora));
  const horas = fimDeSemana || feriado ? [0, 12] : [0, 7, 19];
  return horas.includes(agora.getHours());
}

async function sessaoZabbixExpirada(page) {
  return page.evaluate(() => {
    const visivel = elemento => {
      if (!elemento) return false;
      const estilo = window.getComputedStyle(elemento);
      return estilo.display !== 'none' && estilo.visibility !== 'hidden';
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
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(body || '{}');
        } catch {
          reject(new Error(`API WhatsApp retornou JSON inválido (HTTP ${res.statusCode}).`));
          return;
        }

        if (res.statusCode < 200 || res.statusCode >= 300 || !parsed.success) {
          reject(new Error(parsed.error || parsed.message || `API WhatsApp retornou HTTP ${res.statusCode}.`));
          return;
        }
        resolve(parsed);
      });
    });

    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Timeout ao enviar o checkpoint para a API WhatsApp.')));
    req.end(jsonData);
  });
}

async function checkAECheckpointAndSend(existingPage = null) {
  if (!ZABBIX_AE_URL || !ZABBIX_AE_DASHBOARD_URL) {
    throw new Error('Configure ZABBIX_AE_URL e ZABBIX_AE_DASHBOARD_URL no .env.');
  }
  if (!AE_CHAT_ID || !API_TOKEN) {
    throw new Error('Configure WHATSAPP_GRUPO_AE e API_TOKEN no .env.');
  }
  if (!Number.isInteger(API_PORT) || API_PORT <= 0) {
    throw new Error('API_PORT_WHATSAPP inválida no .env.');
  }

  let browser = null;
  let page = existingPage;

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

    page.setDefaultNavigationTimeout(120000);
    await page.setViewport({ width: 1920, height: 1080 });
    await page.goto(ZABBIX_AE_DASHBOARD_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 120000,
    });
    await page.waitForTimeout(5000);

    if (await sessaoZabbixExpirada(page)) {
      throw new Error('Sessão Zabbix ausente ou expirada. Execute npm.cmd run authenticate e conclua o MFA.');
    }

    fs.mkdirSync(path.dirname(IMAGE_PATH), { recursive: true });
    await page.screenshot({ path: IMAGE_PATH, fullPage: false, timeout: 60000 });

    await enviarParaApiWhatsApp({
      groupId: AE_CHAT_ID,
      message: 'Checkpoint - ZABBIX [AGÊNCIA ESTADO]\n\n⏱️ Período atual do monitoramento.\n\nEquipe BOC\nCore | Technologies',
      tipo: 1,
      imagePath: IMAGE_PATH,
    });

    console.log(`✅ Checkpoint Zabbix enviado: ${IMAGE_PATH}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

if (require.main === module) {
  if (!deveExecutarCheckpoint()) {
    console.log('⏭️ Checkpoint não programado para este horário.');
    process.exit(0);
  }

  console.log('🟩 Iniciando o checkpoint da AE...');
  checkAECheckpointAndSend()
    .then(() => console.log('🟩 Checkpoint concluído.'))
    .catch(error => {
      console.error('🔴 Erro na execução do checkpoint:', error.message);
      process.exitCode = 1;
    });
}

module.exports = {
  checkAECheckpointAndSend,
  deveExecutarCheckpoint,
  sessaoZabbixExpirada,
};
