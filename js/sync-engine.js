/* ============================================================================
   MOTOR DE SINCRONIZACIÓN AUTOMÁTICA BIDIRECCIONAL (IndexedDB <-> Supabase)
   ----------------------------------------------------------------------------
   - Comprueba periódicamente la disponibilidad real de Supabase (Auth + DB).
   - Procesa automáticamente la cola persistente (`sync_queue`) al volver la
     conexión o al iniciar sesión.
   - Transfiere también imágenes locales hacia Supabase Storage SIN borrar
     nunca los archivos originales de IndexedDB.
   - Detecta conflictos concurrentes, conserva ambas versiones en `snapshots`
     y detiene cualquier operación sobre Coteries ajenas sin permiso.
   - Mantiene siempre una copia local permanente en IndexedDB.
   ============================================================================ */

(function () {
  const CHECK_INTERVAL_MS = 30000;

  let isSyncing = false;
  let intervalId = null;
  let listenersBound = false;
  let statusCallback = null;
  let conflictCallback = null;
  let remoteUpdatedCallback = null;
  let getUserFn = () => null;
  let lastAvailability = false;

  function emit(payload) {
    if (typeof statusCallback === 'function') statusCallback(payload);
  }

  async function dataUrlToFile(dataUrl, fileName, mimeType) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const type = mimeType || blob.type || 'image/png';
    return new File([blob], fileName || 'imagen.png', { type });
  }

  async function cacheRemoteImageLocally(coterieId, kind, slotIndex, signedUrl) {
    if (!signedUrl || signedUrl.startsWith('data:')) return;
    try {
      const existing = await window.LocalStore.getImageEntry(coterieId, kind, slotIndex);
      if (existing?.dataUrl) return; // Nunca sobrescribir copia local existente
      const res = await fetch(signedUrl);
      if (!res.ok) return;
      const blob = await res.blob();
      const reader = new FileReader();
      const dataUrl = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      await window.LocalStore.saveImage(coterieId, kind, slotIndex, dataUrl, `${kind}-${slotIndex}`);
    } catch (_) {
      // Cachear imagen para uso offline es mejor esfuerzo
    }
  }

  async function checkAvailability() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      lastAvailability = false;
      return { available: false, reason: 'Sin conexión a internet.' };
    }
    const cfg = window.APP_CONFIG.getSupabaseConfig();
    if (!cfg.configured || !window.SupabaseService.isConfigured()) {
      lastAvailability = false;
      return { available: false, reason: cfg.error || 'Supabase no configurado.' };
    }
    const user = getUserFn();
    if (!user) {
      lastAvailability = false;
      return { available: false, reason: 'Sesión no iniciada.' };
    }
    const health = await window.SupabaseService.checkHealth();
    lastAvailability = Boolean(health.ok);
    return { available: Boolean(health.ok), reason: health.error };
  }

  function isAvailable() {
    return lastAvailability;
  }

  function isPermissionOrConflictError(err) {
    const msg = String(err?.message || err || '').toLowerCase();
    return msg.includes('row-level security') || msg.includes('permission denied') || msg.includes('42501');
  }

  async function processSingleOp(op, user) {
    await window.LocalStore.updateQueueOp(op.id, {
      status: 'in_progress',
      attempts: (op.attempts || 0) + 1,
    });

    if (op.op_type === 'delete_coterie') {
      try {
        await window.SupabaseService.deleteCoterie(op.coterie_id);
      } catch (err) {
        if (!String(err?.message || '').toLowerCase().includes('not found')) throw err;
      }
      await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
      return { skipped: false };
    }

    if (op.op_type === 'upsert_coterie') {
      const localSheet = await window.LocalStore.getCoterie(op.coterie_id);
      if (!localSheet || localSheet._sync?.deleted_locally) {
        await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
        return { skipped: true };
      }

      // Verificar si la Coterie ya existe remotamente (y comprobar conflictos / permisos)
      const remoteMeta = await window.SupabaseService.getCoterieMetaRemote(op.coterie_id);
      const lastKnownRemote = localSheet._sync?.remote_updated_at;

      if (
        remoteMeta &&
        lastKnownRemote &&
        new Date(remoteMeta.updated_at).getTime() > new Date(lastKnownRemote).getTime() + 1500 &&
        localSheet._sync?.status === 'pending' &&
        !op.payload?.forceLocal
      ) {
        // Conflicto detectado: preservar ambas versiones en snapshots sin sobrescribir
        const remoteFull = await window.SupabaseService.getCoterieFull(op.coterie_id);
        await window.LocalStore.saveSnapshot(op.coterie_id, 'local_before_conflict', localSheet);
        if (remoteFull) {
          await window.LocalStore.saveSnapshot(op.coterie_id, 'remote_before_conflict', remoteFull);
        }
        await window.LocalStore.saveCoterie(localSheet, {
          status: 'conflict',
          keepTimestamp: true,
          last_error: 'Conflicto de edición simultánea detectado.',
        });
        await window.LocalStore.updateQueueOp(op.id, {
          status: 'error',
          last_error: 'Conflicto detectado: existen cambios más recientes en la nube.',
        });
        if (typeof conflictCallback === 'function') {
          conflictCallback(op.coterie_id, localSheet, remoteFull);
        }
        return { conflict: true };
      }

      const saved = await window.SupabaseService.saveCoterieFull(localSheet, user.id);
      const serverMeta = await window.SupabaseService.getCoterieMetaRemote(op.coterie_id);
      await window.LocalStore.saveCoterie(saved, {
        status: 'synced',
        keepTimestamp: true,
        remote_updated_at: serverMeta?.updated_at || saved.updated_at,
        synced_at: new Date().toISOString(),
        last_error: null,
      });
      await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
      return { syncedCoterieId: op.coterie_id };
    }

    if (op.op_type === 'upload_image') {
      const { kind, slot_index } = op.payload || {};
      const entry = await window.LocalStore.getImageEntry(op.coterie_id, kind, slot_index);
      if (!entry?.dataUrl) {
        await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
        return { skipped: true };
      }

      const file = await dataUrlToFile(entry.dataUrl, entry.fileName, entry.mimeType);
      const uploaded = await window.SupabaseService.uploadImage(
        user.id,
        op.coterie_id,
        kind,
        slot_index,
        file
      );
      await window.SupabaseService.updateMediaPathInDb(op.coterie_id, kind, slot_index, uploaded.path);

      // Actualizar referencia remota en la copia local SIN borrar la imagen original de IndexedDB
      const localSheet = await window.LocalStore.getCoterie(op.coterie_id);
      if (localSheet) {
        if (kind === 'domain') {
          const p = localSheet.domain_photos[slot_index - 1];
          if (p) {
            p.storage_path = uploaded.path;
            p.image_url = uploaded.url || entry.dataUrl;
          }
        } else {
          const k = localSheet.kindred[slot_index - 1];
          if (k) {
            k.portrait_path = uploaded.path;
            k.portrait_url = uploaded.url || entry.dataUrl;
          }
        }
        await window.LocalStore.saveCoterie(localSheet, {
          status: 'synced',
          keepTimestamp: true,
          synced_at: new Date().toISOString(),
        });
      }

      await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
      return { uploadedImage: true };
    }

    if (op.op_type === 'delete_image') {
      const { kind, slot_index, storage_path } = op.payload || {};
      if (storage_path && !storage_path.startsWith('idb::')) {
        await window.SupabaseService.removeStorageObject(storage_path).catch(() => {});
      }
      await window.SupabaseService.updateMediaPathInDb(op.coterie_id, kind, slot_index, null);
      await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
      return { deletedImage: true };
    }

    await window.LocalStore.updateQueueOp(op.id, { status: 'synced', last_error: null });
    return {};
  }

  /**
   * Garantiza que cualquier Coterie o imagen guardada en IndexedDB antes de
   * activar la cola quede encolada de forma idempotente.
   */
  async function enqueueUnsyncedLocalRecords() {
    const localCoteries = await window.LocalStore.listCoteries({ includeDeleted: false });
    const existingPending = await window.LocalStore.getPendingQueueOps();

    for (const sheet of localCoteries) {
      const hasPending = existingPending.some(
        (op) => op.coterie_id === sheet.id && op.op_type === 'upsert_coterie'
      );
      if (!hasPending && sheet._sync?.status !== 'synced' && sheet._sync?.status !== 'conflict') {
        await window.LocalStore.enqueueSyncOp({
          coterie_id: sheet.id,
          op_type: 'upsert_coterie',
          target: 'coterie',
        });
      }

      // Verificar imágenes locales aún no subidas a Supabase Storage
      const mediaEntries = await window.LocalStore.listMediaEntriesForCoterie(sheet.id);
      for (const entry of mediaEntries) {
        const ref = entry.kind === 'domain'
          ? sheet.domain_photos[entry.slot_index - 1]?.storage_path
          : sheet.kindred[entry.slot_index - 1]?.portrait_path;
        const alreadyQueued = existingPending.some(
          (op) =>
            op.coterie_id === sheet.id &&
            op.op_type === 'upload_image' &&
            op.target === `${entry.kind}:${entry.slot_index}`
        );
        if (!alreadyQueued && (!ref || ref.startsWith('idb::'))) {
          await window.LocalStore.enqueueSyncOp({
            coterie_id: sheet.id,
            op_type: 'upload_image',
            target: `${entry.kind}:${entry.slot_index}`,
            payload: { kind: entry.kind, slot_index: entry.slot_index },
          });
        }
      }
    }
  }

  async function pullRemoteToLocalBackup(activeCoterieId) {
    const remoteList = await window.SupabaseService.listCoteries();
    const pendingOps = await window.LocalStore.getPendingQueueOps();
    const dirtyIds = new Set(pendingOps.map((op) => op.coterie_id));

    let pulledActive = null;

    for (const meta of remoteList) {
      if (dirtyIds.has(meta.id)) continue; // Nunca pisar cambios locales pendientes
      const localExisting = await window.LocalStore.getCoterie(meta.id);
      if (localExisting?._sync?.deleted_locally || localExisting?._sync?.status === 'conflict') continue;

      const needsPull =
        !localExisting ||
        !localExisting._sync?.remote_updated_at ||
        new Date(meta.updated_at).getTime() > new Date(localExisting._sync.remote_updated_at).getTime();

      if (needsPull) {
        const full = await window.SupabaseService.getCoterieFull(meta.id);
        if (!full) continue;
        await window.LocalStore.saveCoterie(full, {
          fromRemote: true,
          keepTimestamp: true,
          remote_updated_at: meta.updated_at,
          status: 'synced',
        });
        // Guardar copia local permanente de las imágenes remotas para acceso offline
        full.domain_photos.forEach((p) => {
          if (p.image_url) cacheRemoteImageLocally(full.id, 'domain', p.slot_index, p.image_url);
        });
        full.kindred.forEach((k) => {
          if (k.portrait_url) cacheRemoteImageLocally(full.id, 'kindred', k.slot_index, k.portrait_url);
        });
        if (meta.id === activeCoterieId) pulledActive = full;
      }
    }

    return pulledActive;
  }

  async function syncAll({ activeCoterieId = null, reason = 'auto' } = {}) {
    if (isSyncing) return { busy: true };

    const check = await checkAvailability();
    const pendingCountBefore = await window.LocalStore.getPendingCount();

    if (!check.available) {
      emit({
        phase: 'local',
        pendingCount: pendingCountBefore,
        processed: 0,
        total: pendingCountBefore,
        error: null,
        reason: check.reason,
      });
      return { available: false, pendingCount: pendingCountBefore };
    }

    isSyncing = true;
    const user = getUserFn();
    let processed = 0;
    let total = 0;
    let errors = [];

    try {
      await enqueueUnsyncedLocalRecords();
      const ops = await window.LocalStore.getPendingQueueOps();

      // Orden de dependencias: primero Coteries, luego imágenes, luego eliminaciones
      const orderWeight = {
        upsert_coterie: 1,
        upload_image: 2,
        delete_image: 3,
        delete_coterie: 4,
      };
      ops.sort((a, b) => (orderWeight[a.op_type] || 9) - (orderWeight[b.op_type] || 9));
      total = ops.length;

      emit({
        phase: 'syncing',
        pendingCount: total,
        processed: 0,
        total,
        error: null,
        reason,
      });

      for (const op of ops) {
        try {
          await processSingleOp(op, user);
          processed++;
          emit({
            phase: 'syncing',
            pendingCount: Math.max(0, total - processed),
            processed,
            total,
            error: null,
            reason,
          });
        } catch (err) {
          const msg = isPermissionOrConflictError(err)
            ? 'Sin permisos para modificar esta Coterie en Supabase (se detuvo sin alterar tus datos).'
            : (err?.message || 'Error al sincronizar elemento.');
          await window.LocalStore.updateQueueOp(op.id, { status: 'error', last_error: msg });
          errors.push(msg);
        }
      }

      // Actualizar copia local permanente con cambios de la nube (otros dispositivos / integrantes)
      const pulledActive = await pullRemoteToLocalBackup(activeCoterieId);
      if (pulledActive && typeof remoteUpdatedCallback === 'function') {
        remoteUpdatedCallback(pulledActive);
      }

      const remaining = await window.LocalStore.getPendingCount();
      if (errors.length > 0) {
        emit({
          phase: 'error',
          pendingCount: remaining,
          processed,
          total,
          error: errors[0],
        });
      } else {
        emit({
          phase: 'synced',
          pendingCount: remaining,
          processed,
          total,
          error: null,
        });
      }
      return { available: true, processed, total, errors, pendingCount: remaining };
    } catch (err) {
      lastAvailability = false;
      const remaining = await window.LocalStore.getPendingCount();
      emit({
        phase: 'error',
        pendingCount: remaining,
        processed,
        total,
        error: err?.message || 'Supabase no respondió durante la sincronización.',
      });
      return { available: false, error: err?.message || String(err), pendingCount: remaining };
    } finally {
      isSyncing = false;
    }
  }

  function start({ getUser, onStatus, onConflict, onRemoteUpdated }) {
    getUserFn = getUser;
    statusCallback = onStatus;
    conflictCallback = onConflict;
    remoteUpdatedCallback = onRemoteUpdated;

    if (!listenersBound) {
      listenersBound = true;
      window.addEventListener('online', () => syncAll({ reason: 'online' }));
      window.addEventListener('offline', () => {
        lastAvailability = false;
        window.LocalStore.getPendingCount().then((pendingCount) => {
          emit({ phase: 'local', pendingCount, processed: 0, total: pendingCount, error: null, reason: 'offline' });
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') syncAll({ reason: 'visibility' });
      });
    }

    if (intervalId) window.clearInterval(intervalId);
    intervalId = window.setInterval(() => {
      syncAll({ reason: 'periodic' });
    }, CHECK_INTERVAL_MS);
  }

  function stop() {
    if (intervalId) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  }

  window.SyncEngine = {
    start,
    stop,
    syncAll,
    checkAvailability,
    isAvailable,
    cacheRemoteImageLocally,
  };
})();
