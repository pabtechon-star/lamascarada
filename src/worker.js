/* ============================================================================
   CLOUDFLARE WORKER — ENRUTAMIENTO DE INVITACIONES Y ACTIVOS ESTÁTICOS
   ----------------------------------------------------------------------------
   - Sirve /index.html con HTTP 200 en cualquier ruta dinámica /invitacion/:token
     (sin cambiar la URL del navegador y sin devolver el 404 genérico de CF).
   - Sirve /js/env.js desde variables de entorno del Worker si están definidas
     (solo SUPABASE_URL y SUPABASE_ANON_KEY; bloquea service_role / sb_secret_).
   - Bloquea el acceso directo a archivos sensibles (.env, scripts, supabase, src).
   ============================================================================ */

const BLOCKED_PREFIXES = ['/scripts/', '/supabase/', '/src/', '/.git/'];
const BLOCKED_FILES = new Set([
  '/.env',
  '/.env.local',
  '/.env.example',
  '/.gitignore',
  '/.assetsignore',
  '/package.json',
  '/package-lock.json',
  '/wrangler.jsonc',
  '/wrangler.toml',
  '/README.md',
]);

function isLikelyServiceRoleKey(key) {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(padded));
      if (payload && payload.role === 'service_role') return true;
    } catch (_) {
      // No es un JWT legible
    }
  }
  return false;
}

function isBlockedPath(pathname) {
  const lower = pathname.toLowerCase();
  const baseName = lower.slice(lower.lastIndexOf('/') + 1);
  if (baseName.startsWith('.env')) return true;
  if (BLOCKED_FILES.has(pathname) || BLOCKED_FILES.has(lower)) return true;
  return BLOCKED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isInvitationRoute(pathname) {
  return pathname === '/invitacion' || pathname === '/invitacion/' || /^\/invitacion\/[^/]+\/?$/.test(pathname);
}

function isAssetFileRequest(pathname) {
  return /\.[a-z0-9]{1,8}$/i.test(pathname);
}

async function serveIndexHtml(env, request) {
  const indexUrl = new URL('/index.html', request.url);
  const indexReq = new Request(indexUrl.toString(), {
    method: 'GET',
    headers: request.headers,
  });
  const assetRes = await env.ASSETS.fetch(indexReq);
  const headers = new Headers(assetRes.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : assetRes.body, {
    status: 200,
    headers,
  });
}

function serveEnvJsFromWorkerBindings(env) {
  const rawUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const rawKey = String(env.SUPABASE_ANON_KEY || '').trim();

  if (isLikelyServiceRoleKey(rawKey)) {
    const body =
      'window.__ENV__ = Object.freeze({ SUPABASE_URL: "", SUPABASE_ANON_KEY: "", ' +
      '__ERROR__: "Configuración rechazada por seguridad: no se permite service_role en el frontend." });\n';
    return new Response(body, {
      status: 500,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const payload = JSON.stringify({ SUPABASE_URL: rawUrl, SUPABASE_ANON_KEY: rawKey }, null, 2);
  const body =
    '/* Variables públicas de entorno servidas por Cloudflare Worker. */\n' +
    `window.__ENV__ = Object.freeze(${payload});\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let pathname = url.pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (_) {
      pathname = url.pathname;
    }

    // Bloquear archivos privados o de código fuente
    if (isBlockedPath(pathname)) {
      return new Response('Acceso denegado', {
        status: 403,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    // Servir /js/env.js dinámicamente si el Worker tiene variables configuradas
    if (pathname === '/js/env.js' && (env.SUPABASE_URL || env.SUPABASE_ANON_KEY)) {
      return serveEnvJsFromWorkerBindings(env);
    }

    // Ruta dinámica de invitaciones: /invitacion/:token
    if ((request.method === 'GET' || request.method === 'HEAD') && isInvitationRoute(pathname)) {
      return serveIndexHtml(env, request);
    }

    // Servir activos estáticos normales
    const res = await env.ASSETS.fetch(request);

    // Fallback HTML para rutas de navegación sin extensión que no sean archivos estáticos
    if (
      res.status === 404 &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !isAssetFileRequest(pathname) &&
      (request.headers.get('Accept') || '').includes('text/html')
    ) {
      return serveIndexHtml(env, request);
    }

    return res;
  },
};
