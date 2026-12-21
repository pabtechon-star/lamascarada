/* ============================================================================
   ESQUEMA DE DATOS DE UNA FICHA DE COTERIE
   ----------------------------------------------------------------------------
   Define la estructura normalizada de las 6 páginas y utilidades de validación,
   clonación y exportación/importación JSON.
   ============================================================================ */

(function () {
  const DOMAIN_TYPES = ['chasse', 'lien', 'portillon'];
  const TOTAL_ADVANTAGES = 5;
  const TOTAL_FLAWS = 5;
  const TOTAL_BACKGROUNDS = 9; // 3x3
  const TOTAL_DOMAIN_PHOTOS = 8; // Fiel al PDF: 3 + 3 + 2
  const TOTAL_KINDRED = 5; // 5 vástagos

  function generateUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function clampLevel(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(5, Math.round(n)));
  }

  function createEmptyCoterie(overrides = {}) {
    const now = new Date().toISOString();
    const id = overrides.id || generateUuid();

    const opinions = {};
    for (let from = 1; from <= TOTAL_KINDRED; from++) {
      for (let to = 1; to <= TOTAL_KINDRED; to++) {
        if (from !== to) {
          opinions[`${from}_${to}`] = '';
        }
      }
    }

    return {
      id,
      owner_id: overrides.owner_id || null,
      created_at: overrides.created_at || now,
      updated_at: overrides.updated_at || now,
      coterie: {
        name: '',
        coterie_type: '',
        objectives: '',
        other_traits: '',
      },
      domains: {
        chasse: { level: 0, description: '' },
        lien: { level: 0, description: '' },
        portillon: { level: 0, description: '' },
      },
      advantages: Array.from({ length: TOTAL_ADVANTAGES }, (_, i) => ({
        slot_index: i + 1,
        name: '',
        level: 0,
        details: '',
      })),
      flaws: Array.from({ length: TOTAL_FLAWS }, (_, i) => ({
        slot_index: i + 1,
        name: '',
        level: 0,
        details: '',
      })),
      backgrounds: Array.from({ length: TOTAL_BACKGROUNDS }, (_, i) => ({
        slot_index: i + 1,
        name: '',
        level: 0,
        details: '',
      })),
      domain_photos: Array.from({ length: TOTAL_DOMAIN_PHOTOS }, (_, i) => ({
        slot_index: i + 1,
        storage_path: null,
        image_url: null, // URL firmada o Data URL (en backup/local)
        caption: '',
      })),
      kindred: Array.from({ length: TOTAL_KINDRED }, (_, i) => ({
        slot_index: i + 1,
        name: '',
        nickname: '',
        generation: '',
        clan: '',
        title: '',
        player: '',
        portrait_path: null,
        portrait_url: null,
      })),
      kindred_opinions: opinions,
      notes: {
        content: '',
        advantages_details: '',
        flaws_details: '',
      },
    };
  }

  function normalizeCoterie(raw) {
    const base = createEmptyCoterie({
      id: raw && typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateUuid(),
      owner_id: raw?.owner_id || null,
      created_at: raw?.created_at || new Date().toISOString(),
      updated_at: raw?.updated_at || new Date().toISOString(),
    });

    if (!raw || typeof raw !== 'object') return base;

    if (raw.coterie && typeof raw.coterie === 'object') {
      base.coterie.name = String(raw.coterie.name ?? '');
      base.coterie.coterie_type = String(raw.coterie.coterie_type ?? '');
      base.coterie.objectives = String(raw.coterie.objectives ?? '');
      base.coterie.other_traits = String(raw.coterie.other_traits ?? '');
    }

    for (const key of DOMAIN_TYPES) {
      if (raw.domains && raw.domains[key]) {
        base.domains[key].level = clampLevel(raw.domains[key].level);
        base.domains[key].description = String(raw.domains[key].description ?? '');
      }
    }

    if (Array.isArray(raw.advantages)) {
      raw.advantages.forEach((item) => {
        const idx = Number(item?.slot_index);
        if (idx >= 1 && idx <= TOTAL_ADVANTAGES) {
          base.advantages[idx - 1] = {
            slot_index: idx,
            name: String(item.name ?? ''),
            level: clampLevel(item.level),
            details: String(item.details ?? ''),
          };
        }
      });
    }

    if (Array.isArray(raw.flaws)) {
      raw.flaws.forEach((item) => {
        const idx = Number(item?.slot_index);
        if (idx >= 1 && idx <= TOTAL_FLAWS) {
          base.flaws[idx - 1] = {
            slot_index: idx,
            name: String(item.name ?? ''),
            level: clampLevel(item.level),
            details: String(item.details ?? ''),
          };
        }
      });
    }

    if (Array.isArray(raw.backgrounds)) {
      raw.backgrounds.forEach((item) => {
        const idx = Number(item?.slot_index);
        if (idx >= 1 && idx <= TOTAL_BACKGROUNDS) {
          base.backgrounds[idx - 1] = {
            slot_index: idx,
            name: String(item.name ?? ''),
            level: clampLevel(item.level),
            details: String(item.details ?? ''),
          };
        }
      });
    }

    if (Array.isArray(raw.domain_photos)) {
      raw.domain_photos.forEach((item) => {
        const idx = Number(item?.slot_index);
        if (idx >= 1 && idx <= TOTAL_DOMAIN_PHOTOS) {
          base.domain_photos[idx - 1] = {
            slot_index: idx,
            storage_path: item.storage_path || null,
            image_url: item.image_url || null,
            caption: String(item.caption ?? ''),
          };
        }
      });
    }

    if (Array.isArray(raw.kindred)) {
      raw.kindred.forEach((item) => {
        const idx = Number(item?.slot_index);
        if (idx >= 1 && idx <= TOTAL_KINDRED) {
          base.kindred[idx - 1] = {
            slot_index: idx,
            name: String(item.name ?? ''),
            nickname: String(item.nickname ?? ''),
            generation: String(item.generation ?? ''),
            clan: String(item.clan ?? ''),
            title: String(item.title ?? ''),
            player: String(item.player ?? ''),
            portrait_path: item.portrait_path || null,
            portrait_url: item.portrait_url || null,
          };
        }
      });
    }

    if (raw.kindred_opinions && typeof raw.kindred_opinions === 'object') {
      Object.keys(base.kindred_opinions).forEach((k) => {
        if (raw.kindred_opinions[k] !== undefined) {
          base.kindred_opinions[k] = String(raw.kindred_opinions[k] ?? '');
        }
      });
    }

    if (raw.notes && typeof raw.notes === 'object') {
      base.notes.content = String(raw.notes.content ?? '');
      base.notes.advantages_details = String(raw.notes.advantages_details ?? '');
      base.notes.flaws_details = String(raw.notes.flaws_details ?? '');
    }

    return base;
  }

  function cloneCoterieAsNew(source) {
    const copy = normalizeCoterie(JSON.parse(JSON.stringify(source)));
    const now = new Date().toISOString();
    copy.id = generateUuid();
    copy.created_at = now;
    copy.updated_at = now;
    copy.coterie.name = source.coterie?.name
      ? `${source.coterie.name} (Copia)`
      : 'Nueva Coterie (Copia)';
    // Limpiar rutas remotas para no compartir referencias entre distintas Coteries
    copy.domain_photos.forEach((p) => { p.storage_path = null; });
    copy.kindred.forEach((k) => { k.portrait_path = null; });
    return copy;
  }

  function getByPath(obj, path) {
    const parts = path.split('.');
    let cur = obj;
    for (const part of parts) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function setByPath(obj, path, value) {
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (cur[part] == null || typeof cur[part] !== 'object') {
        cur[part] = {};
      }
      cur = cur[part];
    }
    cur[parts[parts.length - 1]] = value;
  }

  window.SheetSchema = {
    DOMAIN_TYPES,
    TOTAL_ADVANTAGES,
    TOTAL_FLAWS,
    TOTAL_BACKGROUNDS,
    TOTAL_DOMAIN_PHOTOS,
    TOTAL_KINDRED,
    generateUuid,
    clampLevel,
    createEmptyCoterie,
    normalizeCoterie,
    cloneCoterieAsNew,
    getByPath,
    setByPath,
  };
})();
