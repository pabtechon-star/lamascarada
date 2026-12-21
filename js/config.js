/* ============================================================================
   CONFIGURACIÓN INTERNA DE SUPABASE MEDIANTE VARIABLES DE ENTORNO
   ----------------------------------------------------------------------------
   Lee exclusivamente SUPABASE_URL y SUPABASE_ANON_KEY desde el entorno
   (inyectadas en `window.__ENV__` desde `.env` mediante `scripts/dev-server.js`
   en desarrollo o `scripts/generate-env.js` en compilación/despliegue).

   SEGURIDAD:
   - No se incluyen credenciales reales en este archivo.
   - Usa ÚNICAMENTE la clave pública (anon / publishable).
   - NUNCA expongas la clave secreta `service_role` ni `sb_secret_` en el frontend.
   ============================================================================ */

(function () {
  function isLikelyServiceRoleKey(key) {
    if (!key) return false;
    if (key.startsWith('sb_secret_')) return true;
    const parts = key.split('.');
    if (parts.length === 3) {
      try {
        const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload && payload.role === 'service_role') return true;
      } catch (_) {
        // No es un JWT legible
      }
    }
    return false;
  }

  function readEnvSource() {
    if (typeof window !== 'undefined' && window.__ENV__ && typeof window.__ENV__ === 'object') {
      return window.__ENV__;
    }
    return {};
  }

  function isValidHttpUrl(value) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (_) {
      return false;
    }
  }

  window.APP_CONFIG = {
    STORAGE_BUCKET: 'coterie-media',
    ACTIVE_COTERIE_PREF_KEY: 'vtm_coterie_active_id_v1',

    getSupabaseConfig() {
      const env = readEnvSource();

      if (env.__ERROR__) {
        return {
          url: '',
          anonKey: '',
          configured: false,
          missingVars: [],
          error: 'Error de configuración en las variables de entorno del servidor.',
        };
      }

      const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
      const anonKey = String(env.SUPABASE_ANON_KEY || '').trim();
      const missingVars = [];

      if (!url) missingVars.push('SUPABASE_URL');
      if (!anonKey) missingVars.push('SUPABASE_ANON_KEY');

      if (missingVars.length > 0) {
        return {
          url,
          anonKey,
          configured: false,
          missingVars,
          error: `Faltan variables de entorno requeridas: ${missingVars.join(', ')}.`,
        };
      }

      if (!isValidHttpUrl(url)) {
        return {
          url: '',
          anonKey: '',
          configured: false,
          missingVars: [],
          error: 'La variable SUPABASE_URL no tiene un formato de URL válido.',
        };
      }

      if (isLikelyServiceRoleKey(anonKey)) {
        return {
          url: '',
          anonKey: '',
          configured: false,
          missingVars: [],
          error: 'Configuración rechazada por seguridad: SUPABASE_ANON_KEY no puede ser una clave service_role ni sb_secret_.',
        };
      }

      return {
        url,
        anonKey,
        configured: true,
        missingVars: [],
        error: null,
      };
    },

    isLikelyServiceRoleKey,
  };
})();
