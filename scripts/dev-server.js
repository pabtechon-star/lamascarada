'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadPublicSupabaseEnv, buildEnvScriptContent } = require('./generate-env');

const ROOT_DIR = path.resolve(__dirname, '..');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8080);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const BLOCKED_FILES = new Set(['.env', '.env.local', '.gitignore', 'package.json']);

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  // Servir variables públicas de entorno dinámicamente desde .env / process.env
  if (urlPath === '/js/env.js') {
    try {
      const publicEnv = loadPublicSupabaseEnv();
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buildEnvScriptContent(publicEnv));
    } catch (err) {
      res.writeHead(500, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(`window.__ENV__ = Object.freeze({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '', __ERROR__: ${JSON.stringify(err.message)} });\n`);
    }
    return;
  }

  // Ruta dinámica /invitacion/:token — sirve index.html con HTTP 200 igual que Cloudflare Worker
  if (urlPath === '/invitacion' || urlPath === '/invitacion/' || /^\/invitacion\/[^/]+\/?$/.test(urlPath)) {
    const indexPath = path.join(ROOT_DIR, 'index.html');
    fs.readFile(indexPath, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Error cargando index.html');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(content);
    });
    return;
  }

  const normalized = urlPath === '/' ? '/index.html' : urlPath;
  const relPath = normalized.replace(/^\/+/, '');
  const baseName = path.basename(relPath);

  // Nunca exponer archivos sensibles (.env, scripts, SQL)
  if (
    relPath.startsWith('scripts/') ||
    relPath.startsWith('supabase/') ||
    baseName.startsWith('.env') ||
    BLOCKED_FILES.has(baseName)
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Acceso denegado');
    return;
  }

  const filePath = path.resolve(ROOT_DIR, relPath);
  if (!filePath.startsWith(ROOT_DIR + path.sep) && filePath !== path.join(ROOT_DIR, 'index.html')) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Acceso denegado');
    return;
  }

  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('No encontrado');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Servidor activo en http://${HOST}:${PORT}/`);
  try {
    const publicEnv = loadPublicSupabaseEnv();
    const missing = [];
    if (!publicEnv.SUPABASE_URL) missing.push('SUPABASE_URL');
    if (!publicEnv.SUPABASE_ANON_KEY) missing.push('SUPABASE_ANON_KEY');
    if (missing.length > 0) {
      console.warn(`[env] Aviso: faltan variables de entorno (${missing.join(', ')}). Copia .env.example a .env.`);
    } else {
      console.log('[env] Variables de entorno de Supabase cargadas.');
    }
  } catch (err) {
    console.error(`[env] Error de configuración: ${err.message}`);
  }
});
