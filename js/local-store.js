/* ============================================================================
   ALMACÉN LOCAL PERMANENTE (IndexedDB v2)
   ----------------------------------------------------------------------------
   REGLA FUNDAMENTAL:
   - IndexedDB conserva PERMANENTEMENTE una copia local completa de todas las
     Coteries y de todas sus imágenes (fotos de dominio y retratos), incluso
     después de sincronizarlas con Supabase.
   - Nunca se eliminan datos locales automáticamente al sincronizar ni al
     cambiar al modo en la nube.
   - Incluye cola persistente de sincronización (`sync_queue`) y respaldos de
     versiones en conflicto (`snapshots`).
   ============================================================================ */

(function () {
  const DB_NAME = 'vtm_coterie_local_db';
  const DB_VERSION = 2;
  const STORE_COTERIES = 'coteries';
  const STORE_MEDIA = 'media';
  const STORE_SYNC_QUEUE = 'sync_queue';
  const STORE_SNAPSHOTS = 'snapshots';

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
        if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
          const queueStore = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
          queueStore.createIndex('coterie_id', 'coterie_id', { unique: false });
          queueStore.createIndex('status', 'status', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          const snapStore = db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
          snapStore.createIndex('coterie_id', 'coterie_id', { unique: false });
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

  function hydrateSheetWithMedia(sheet, mediaMap) {
    const id = sheet.id;
    sheet.domain_photos.forEach((p) => {
      const k = makeMediaKey(id, 'domain', p.slot_index);
      if (mediaMap[k]) {
        p.local_image_url = mediaMap[k];
        if (!p.image_url) p.image_url = mediaMap[k];
      }
    });
    sheet.kindred.forEach((kItem) => {
      const k = makeMediaKey(id, 'kindred', kItem.slot_index);
      if (mediaMap[k]) {
        kItem.local_portrait_url = mediaMap[k];
        if (!kItem.portrait_url) kItem.portrait_url = mediaMap[k];
      }
    });
    return sheet;
  }

  function attachSyncMeta(normalized, rawOrMeta = {}) {
    normalized._sync = {
      status: rawOrMeta.status || rawOrMeta._sync?.status || 'pending', // 'synced' | 'pending' | 'conflict' | 'error'
      local_version: Number(rawOrMeta.local_version ?? rawOrMeta._sync?.local_version ?? 1),
      remote_updated_at: rawOrMeta.remote_updated_at ?? rawOrMeta._sync?.remote_updated_at ?? null,
      synced_at: rawOrMeta.synced_at ?? rawOrMeta._sync?.synced_at ?? null,
      last_error: rawOrMeta.last_error ?? rawOrMeta._sync?.last_error ?? null,
      deleted_locally: Boolean(rawOrMeta.deleted_locally ?? rawOrMeta._sync?.deleted_locally ?? false),
    };
    return normalized;
  }

  /* --------------------------------------------------------------------------
     Coteries (copia local permanente)
     -------------------------------------------------------------------------- */
  async function listCoteries({ includeDeleted = false } = {}) {
    const db = await openDb();
    const tx = db.transaction(STORE_COTERIES, 'readonly');
    const items = await reqToPromise(tx.objectStore(STORE_COTERIES).getAll());
    return items
      .filter((item) => includeDeleted || !item?._sync?.deleted_locally)
      .map((item) => attachSyncMeta(window.SheetSchema.normalizeCoterie(item), item))
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  }

  async function getCoterie(id) {
    const db = await openDb();
    const tx = db.transaction(STORE_COTERIES, 'readonly');
    const item = await reqToPromise(tx.objectStore(STORE_COTERIES).get(id));
    if (!item) return null;
    const sheet = attachSyncMeta(window.SheetSchema.normalizeCoterie(item), item);
    const mediaMap = await getMediaForCoterie(id);
    return hydrateSheetWithMedia(sheet, mediaMap);
  }

  async function saveCoterie(sheet, metaOverrides = null) {
    const db = await openDb();
    const existingTx = db.transaction(STORE_COTERIES, 'readonly');
    const existing = await reqToPromise(existingTx.objectStore(STORE_COTERIES).get(sheet.id));

    const normalized = window.SheetSchema.normalizeCoterie(sheet);
    const keepTimestamp = Boolean(metaOverrides && metaOverrides.keepTimestamp);
    if (!keepTimestamp) {
      normalized.updated_at = new Date().toISOString();
    } else if (sheet.updated_at) {
      normalized.updated_at = sheet.updated_at;
    }

    const prevMeta = existing?._sync || sheet?._sync || {};
    const nextVersion = metaOverrides?.local_version !== undefined
      ? Number(metaOverrides.local_version)
      : (metaOverrides?.fromRemote ? Number(prevMeta.local_version || 1) : Number(prevMeta.local_version || 0) + 1);

    attachSyncMeta(normalized, {
      status: metaOverrides?.status ?? (metaOverrides?.fromRemote ? 'synced' : 'pending'),
      local_version: Math.max(1, nextVersion),
      remote_updated_at: metaOverrides?.remote_updated_at !== undefined
        ? metaOverrides.remote_updated_at
        : (metaOverrides?.fromRemote ? normalized.updated_at : (prevMeta.remote_updated_at || null)),
      synced_at: metaOverrides?.synced_at !== undefined
        ? metaOverrides.synced_at
        : (metaOverrides?.fromRemote ? new Date().toISOString() : (prevMeta.synced_at || null)),
      last_error: metaOverrides?.last_error !== undefined ? metaOverrides.last_error : null,
      deleted_locally: metaOverrides?.deleted_locally !== undefined
        ? Boolean(metaOverrides.deleted_locally)
        : false,
    });

    // No duplicar grandes Data URLs en el registro JSON (viven permanentemente en STORE_MEDIA)
    const record = JSON.parse(JSON.stringify(normalized));
    record.domain_photos.forEach((p) => {
      if (p.image_url && p.image_url.startsWith('data:')) p.image_url = null;
      delete p.local_image_url;
    });
    record.kindred.forEach((k) => {
      if (k.portrait_url && k.portrait_url.startsWith('data:')) k.portrait_url = null;
      delete k.local_portrait_url;
    });

    const tx = db.transaction(STORE_COTERIES, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_COTERIES).put(record));

    const mediaMap = await getMediaForCoterie(normalized.id);
    return hydrateSheetWithMedia(normalized, mediaMap);
  }

  /**
   * Marca una Coterie como eliminada localmente (tombstone) mientras se
   * sincroniza la eliminación con Supabase, evitando que reaparezca.
   */
  async function markCoterieDeletedLocally(id) {
    const existing = await getCoterie(id);
    if (!existing) return;
    await saveCoterie(existing, {
      status: 'pending',
      deleted_locally: true,
    });
  }

  /**
   * Eliminación física local — únicamente por acción explícita y confirmada
   * del usuario (o tras confirmar eliminación en la nube iniciada por el usuario).
   */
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

  /* --------------------------------------------------------------------------
     Imágenes locales permanentes (nunca se borran tras subir a Storage)
     -------------------------------------------------------------------------- */
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function saveImage(coterieId, kind, slotIndex, fileOrDataUrl, fileName = '') {
    const dataUrl = typeof fileOrDataUrl === 'string'
      ? fileOrDataUrl
      : await fileToDataUrl(fileOrDataUrl);
    const mimeMatch = dataUrl.match(/^data:([^;,]+)/);
    const mimeType = (typeof fileOrDataUrl === 'object' && fileOrDataUrl?.type) || mimeMatch?.[1] || 'image/png';
    const name = fileName || (typeof fileOrDataUrl === 'object' && fileOrDataUrl?.name) || `${kind}-${slotIndex}.png`;
    const key = makeMediaKey(coterieId, kind, slotIndex);
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_MEDIA).put({
      key,
      coterie_id: coterieId,
      kind,
      slot_index: slotIndex,
      dataUrl,
      mimeType,
      fileName: name,
      updated_at: Date.now(),
    }));
    return {
      path: `idb::${key}`,
      url: dataUrl,
      mimeType,
      fileName: name,
    };
  }

  async function getImageEntry(coterieId, kind, slotIndex) {
    const key = makeMediaKey(coterieId, kind, slotIndex);
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    return reqToPromise(tx.objectStore(STORE_MEDIA).get(key));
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

  async function listMediaEntriesForCoterie(coterieId) {
    const db = await openDb();
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const all = await reqToPromise(tx.objectStore(STORE_MEDIA).getAll());
    const prefix = `${coterieId}::`;
    return all.filter((entry) => entry && typeof entry.key === 'string' && entry.key.startsWith(prefix));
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

  /* --------------------------------------------------------------------------
     Cola persistente de sincronización (`sync_queue`)
     -------------------------------------------------------------------------- */
  async function listQueueOps() {
    const db = await openDb();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const all = await reqToPromise(tx.objectStore(STORE_SYNC_QUEUE).getAll());
    return all.sort((a, b) => new Date(a.updated_at) - new Date(b.updated_at));
  }

  async function getPendingQueueOps() {
    const all = await listQueueOps();
    return all.filter((op) => op.status === 'pending' || op.status === 'error');
  }

  async function getPendingCount() {
    const ops = await getPendingQueueOps();
    return ops.length;
  }

  async function enqueueSyncOp({ coterie_id, op_type, target = 'coterie', payload = {} }) {
    const db = await openDb();
    const now = new Date().toISOString();
    const txRead = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const all = await reqToPromise(txRead.objectStore(STORE_SYNC_QUEUE).getAll());

    // Coalescer operaciones pendientes idénticas para mantener la cola compacta e idempotente
    const existing = all.find(
      (op) =>
        op.coterie_id === coterie_id &&
        op.op_type === op_type &&
        op.target === target &&
        (op.status === 'pending' || op.status === 'error')
    );

    const record = existing
      ? {
          ...existing,
          payload: { ...(existing.payload || {}), ...payload },
          status: 'pending',
          updated_at: now,
          last_error: null,
        }
      : {
          id: window.SheetSchema.generateUuid(),
          coterie_id,
          op_type, // 'upsert_coterie' | 'delete_coterie' | 'upload_image' | 'delete_image'
          target,
          payload,
          status: 'pending', // 'pending' | 'in_progress' | 'synced' | 'error'
          attempts: 0,
          last_error: null,
          created_at: now,
          updated_at: now,
        };

    const txWrite = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    await reqToPromise(txWrite.objectStore(STORE_SYNC_QUEUE).put(record));
    return record;
  }

  async function updateQueueOp(id, patch) {
    const db = await openDb();
    const txRead = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const existing = await reqToPromise(txRead.objectStore(STORE_SYNC_QUEUE).get(id));
    if (!existing) return null;
    const updated = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    const txWrite = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    await reqToPromise(txWrite.objectStore(STORE_SYNC_QUEUE).put(updated));
    return updated;
  }

  /* --------------------------------------------------------------------------
     Respaldos de versiones en conflicto (`snapshots`)
     -------------------------------------------------------------------------- */
  async function saveSnapshot(coterieId, source, sheetData) {
    const db = await openDb();
    const record = {
      id: window.SheetSchema.generateUuid(),
      coterie_id: coterieId,
      source, // 'local_before_conflict' | 'remote_before_conflict'
      data: JSON.parse(JSON.stringify(sheetData)),
      created_at: new Date().toISOString(),
    };
    const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    await reqToPromise(tx.objectStore(STORE_SNAPSHOTS).put(record));
    return record;
  }

  async function listSnapshots(coterieId) {
    const db = await openDb();
    const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
    const all = await reqToPromise(tx.objectStore(STORE_SNAPSHOTS).getAll());
    return all
      .filter((s) => s.coterie_id === coterieId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  window.LocalStore = {
    listCoteries,
    getCoterie,
    saveCoterie,
    markCoterieDeletedLocally,
    deleteCoterie,
    saveImage,
    getImageEntry,
    deleteImage,
    getMediaForCoterie,
    listMediaEntriesForCoterie,
    exportCoterieWithMedia,
    fileToDataUrl,
    listQueueOps,
    getPendingQueueOps,
    getPendingCount,
    enqueueSyncOp,
    updateQueueOp,
    saveSnapshot,
    listSnapshots,
  };
})();
