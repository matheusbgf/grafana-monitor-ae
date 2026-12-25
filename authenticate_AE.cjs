'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const puppeteer = require('puppeteer');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '.env') });

const loginUrl = process.env.ZABBIX_AE_URL || '';
const dashboardUrl = process.env.ZABBIX_AE_DASHBOARD_URL || loginUrl;
const profileDir = path.resolve(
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

async function loginFormVisible(page) {
  return page.evaluate(() => {
    const visible = element => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };

    return [
      document.querySelector('#name'),
      document.querySelector('input[name="username"]'),
      document.querySelector('input[name="user"]'),
      document.querySelector('input[type="password"]'),
    ].some(visible);
  });
}

async function main() {
  if (!loginUrl) throw new Error('Configure ZABBIX_AE_URL no .env.');
  if (!dashboardUrl) throw new Error('Configure ZABBIX_AE_DASHBOARD_URL no .env.');

  fs.mkdirSync(profileDir, { recursive: true });
  const browser = await puppeteer.launch({
    headless: false,
    userDataDir: profileDir,
    ignoreHTTPSErrors: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--ignore-certificate-errors',
      '--disable-features=HttpsFirstBalancedModeAutoEnable',
      ...insecureHttpOriginArgs(loginUrl),
    ],
  });
  const terminal = readline.createInterface({ input: stdin, output: stdout });

  try {
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(120000);
    await page.setViewport({ width: 1920, height: 1080 });
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });

    console.log('Conclua o login do Zabbix e o MFA na janela aberta.');
    await terminal.question('Quando o Zabbix estiver aberto, pressione Enter aqui.');

    await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForTimeout(3000);

    const expectedHost = new URL(dashboardUrl).hostname;
    const actualHost = new URL(page.url()).hostname;
    if (actualHost !== expectedHost || await loginFormVisible(page)) {
      throw new Error('O Zabbix ainda mostra login/MFA. Conclua o acesso e tente novamente.');
    }

    console.log('Sessão Zabbix confirmada e salva no perfil local.');
    console.log(`Perfil: ${profileDir}`);
  } finally {
    terminal.close();
    await browser.close();
  }
}

main().catch(error => {
  console.error('Falha na autenticação do Zabbix AE:', error.message);
  process.exitCode = 1;
});
