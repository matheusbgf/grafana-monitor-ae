'use strict';

const path = require('node:path');
const dotenv = require('dotenv');

// ======================
// CONFIGURAÇÃO DO AMBIENTE
// ======================

const envPath = path.resolve(__dirname, '.env');

const resultadoEnv = dotenv.config({ path: envPath });

if (resultadoEnv.error) {
  throw new Error(`Falha ao carregar .env: ${resultadoEnv.error.message}`);
}

// ======================
// DEPENDÊNCIAS
// ======================

const puppeteer = require('puppeteer');
const fs = require('node:fs');
const http = require('node:http');
const winston = require('winston');
const Holidays = require('date-holidays');

const {
  checkAECheckpointAndSend,
  deveExecutarCheckpoint,
  sessaoZabbixExpirada,
} = require('./checkpoint_AE.cjs');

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
