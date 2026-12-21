/* ============================================================================
   ALMACÉN LOCAL PERSISTENTE (IndexedDB)
   ----------------------------------------------------------------------------
   Respaldo persistente de datos e imágenes cuando aún no se ha configurado
   un proyecto Supabase o no hay sesión iniciada. No usa localStorage como
   almacenamiento principal de fichas.
   ============================================================================ */

(function () {
  const DB_NAME = 'vtm_coterie_local_db';
  const DB_VERSION = 1;
  const STORE_COTERIES = 'coteries';
  const STORE_MEDIA = 'media';

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_COTERIES)) {
          db.createObjectStore(STORE_COTERIES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          db.createObjectStore(STORE_MEDIA, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function makeMediaKey(coterieId, kind, slotIndex) {
    return `${coterieId}::${kind}::${slotIndex}`;
  }

  async function listCoteries() {
    const db = await openDb();
    const tx = db.transaction(STORE_COTERIES, 'readonly');
    const items = await reqToPromise(tx.objectStore(STORE_COTERIES).getAll());
    return items
      .map((item) => window.SheetSchema.normalizeCoterie(item))
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  }

  async function getCoterie(id) {
    const db = await openDb();
    const tx = db.transaction(STORE_COTERIES, 'readonly');
    const item = await reqToPromise(tx.objectStore(STORE_COTERIES).get(id));
    if (!item) return null;
    const sheet = window.SheetSchema.normalizeCoterie(item);

    // Rehidratar URLs locales desde el store de blobs
    const mediaMap = await getMediaForCoterie(id);
    sheet.domain_photos.forEach((p) => {
      const k = makeMediaKey(id, 'domain', p.slot_index);
      if (mediaMap[k]) p.image_url = mediaMap[k];
    });
    sheet.kindred.forEach((kItem) => {
      const k = makeMediaKey(id, 'kindred', kItem.slot_index);
      if (mediaMap[k]) kItem.portrait_url = mediaMap[k];
    });
    return sheet;
  }

  async function saveCoterie(sheet) {
    const db = await openDb();
    const normalized = window.SheetSchema.normalizeCoterie(sheet);
    normalized.updated_at = new Date().toISOString();

    // Evitar duplicar grandes Data URLs en el registro JSON si ya viven en STORE_MEDIA
    const copy = JSON.parse(JSON.stringify(normalized));
    copy.domain_photos.forEach((p) => {
      if (p.storage_path && p.storage_path.startsWith('idb::')) p.image_url = null;
    });
    copy.kindred.forEach((k) => {
      if (k.portrait_path && k.portrait_path.startsWith('idb::')) k.portrait_url = null;
    });

    const tx = db.transaction(STORE_COTERIES, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_COTERIES).put(copy));
    return normalized;
  }

  async function deleteCoterie(id) {
    const db = await openDb();
    const tx = db.transaction([STORE_COTERIES, STORE_MEDIA], 'readwrite');
    await reqToPromise(tx.objectStore(STORE_COTERIES).delete(id));
    const mediaStore = tx.objectStore(STORE_MEDIA);
    const allKeys = await reqToPromise(mediaStore.getAllKeys());
    const prefix = `${id}::`;
    for (const key of allKeys) {
      if (typeof key === 'string' && key.startsWith(prefix)) {
        mediaStore.delete(key);
      }
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function saveImage(coterieId, kind, slotIndex, fileOrDataUrl) {
    const dataUrl = typeof fileOrDataUrl === 'string'
      ? fileOrDataUrl
      : await fileToDataUrl(fileOrDataUrl);
    const key = makeMediaKey(coterieId, kind, slotIndex);
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_MEDIA).put({ key, dataUrl, updated_at: Date.now() }));
    return {
      path: `idb::${key}`,
      url: dataUrl,
    };
  }

  async function deleteImage(coterieId, kind, slotIndex) {
    const key = makeMediaKey(coterieId, kind, slotIndex);
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_MEDIA).delete(key));
  }

  async function getMediaForCoterie(coterieId) {
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const all = await reqToPromise(tx.objectStore(STORE_MEDIA).getAll());
    const prefix = `${coterieId}::`;
    const map = {};
    for (const entry of all) {
      if (entry && typeof entry.key === 'string' && entry.key.startsWith(prefix)) {
        map[entry.key] = entry.dataUrl;
      }
    }
    return map;
  }

  async function exportCoterieWithMedia(sheet) {
    const copy = window.SheetSchema.normalizeCoterie(JSON.parse(JSON.stringify(sheet)));
    const mediaMap = await getMediaForCoterie(sheet.id);
    copy.domain_photos.forEach((p) => {
      const k = makeMediaKey(sheet.id, 'domain', p.slot_index);
      if (mediaMap[k]) p.image_url = mediaMap[k];
    });
    copy.kindred.forEach((kItem) => {
      const k = makeMediaKey(sheet.id, 'kindred', kItem.slot_index);
      if (mediaMap[k]) kItem.portrait_url = mediaMap[k];
    });
    return copy;
  }

  window.LocalStore = {
    listCoteries,
    getCoterie,
    saveCoterie,
    deleteCoterie,
    saveImage,
    deleteImage,
    exportCoterieWithMedia,
    fileToDataUrl,
  };
})();
