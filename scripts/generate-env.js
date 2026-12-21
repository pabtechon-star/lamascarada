'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT_DIR, '.env');
const OUT_FILE = path.join(ROOT_DIR, 'js', 'env.js');

/**
 * Parsea un archivo .env simple sin dependencias externas.
 */
function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function isLikelyServiceRoleKey(key) {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
      if (payload && payload.role === 'service_role') return true;
    } catch (_) {
      // No es un JWT legible
    }
  }
  return false;
}

/**
 * Lee exclusivamente las variables públicas permitidas para el frontend.
 * Las variables de process.env tienen prioridad sobre el archivo .env.
 */
function loadPublicSupabaseEnv() {
  let fileEnv = {};
  if (fs.existsSync(ENV_FILE)) {
    fileEnv = parseDotEnv(fs.readFileSync(ENV_FILE, 'utf8'));
  }

  const supabaseUrl = String(process.env.SUPABASE_URL ?? fileEnv.SUPABASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const supabaseAnonKey = String(process.env.SUPABASE_ANON_KEY ?? fileEnv.SUPABASE_ANON_KEY ?? '').trim();

  if (isLikelyServiceRoleKey(supabaseAnonKey)) {
    throw new Error(
      'Seguridad: se detectó una clave service_role o sb_secret_ en SUPABASE_ANON_KEY. ' +
      'Usa exclusivamente la clave pública (anon / publishable) en el frontend.'
    );
  }

  return {
    SUPABASE_URL: supabaseUrl,
    SUPABASE_ANON_KEY: supabaseAnonKey,
  };
}

function buildEnvScriptContent(publicEnv) {
  const payload = JSON.stringify(publicEnv, null, 2);
  return (
    '/* Archivo generado automáticamente desde variables de entorno. No editar ni subir a Git. */\n' +
    `window.__ENV__ = Object.freeze(${payload});\n`
  );
}

function main() {
  const publicEnv = loadPublicSupabaseEnv();
  fs.writeFileSync(OUT_FILE, buildEnvScriptContent(publicEnv), 'utf8');

  const missing = [];
  if (!publicEnv.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!publicEnv.SUPABASE_ANON_KEY) missing.push('SUPABASE_ANON_KEY');

  if (missing.length > 0) {
    console.warn(`[env] js/env.js generado con variables faltantes: ${missing.join(', ')}`);
  } else {
    console.log('[env] js/env.js generado correctamente desde el entorno.');
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[env] Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  parseDotEnv,
  isLikelyServiceRoleKey,
  loadPublicSupabaseEnv,
  buildEnvScriptContent,
};
