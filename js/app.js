/* ============================================================================
   APLICACIÓN PRINCIPAL — VAMPIRO: LA MASCARADA | FICHA DE COTERIE
   ============================================================================ */

(function () {
  const PAGE_TITLES = {
    1: 'Portada',
    2: 'Coterie y Dominio',
    3: 'Ventajas, Defectos y Trasfondos',
    4: 'Fotos de Dominio',
    5: 'Vástagos',
    6: 'Notas',
  };

  const MAX_MEMBERS = 6;

  const INVITE_STATUS_LABELS = {
    active: 'Activa',
    used: 'Utilizada',
    revoked: 'Revocada',
    expired: 'Expirada',
  };

  const state = {
    currentPage: 1,
    mode: 'local', // 'local' | 'supabase'
    session: null,
    user: null,
    supabaseError: null,
    authSubscription: null,
    coteriesMeta: [],
    membersByCoterie: {},
    activeSheet: null,
    saveTimer: null,
    isSaving: false,
    hasUnsavedLocalChanges: false,
    hasRemoteConflict: false,
    lastLocalSaveAt: 0,
    remoteRefreshTimer: null,
    pendingImageTarget: null, // { kind: 'domain' | 'kindred', slotIndex }
    pendingInviteToken: null,
    inviteModalCoterieId: null,
    inviteModalCoterieName: '',
    lastGeneratedInviteUrl: '',
    syncPhase: 'local', // 'local' | 'syncing' | 'synced' | 'error'
    syncPendingCount: 0,
    syncDetailText: '',
  };

  /* --------------------------------------------------------------------------
     Utilidades de estado de guardado y fechas
     -------------------------------------------------------------------------- */
  function setSaveState(kind, text) {
    const indicator = document.getElementById('save-indicator');
    const textEl = document.getElementById('save-text');
    if (!indicator || !textEl) return;
    indicator.dataset.state = kind;
    textEl.textContent = text;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Intl.DateTimeFormat('es-ES', {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(iso));
    } catch (_) {
      return String(iso).slice(0, 16);
    }
  }

  function updateHeaderLabels() {
    const name = state.activeSheet?.coterie?.name?.trim() || 'Coterie sin nombre';
    const labelEl = document.getElementById('active-coterie-label');
    if (labelEl) labelEl.textContent = name;

    const hintEl = document.getElementById('cover-coterie-name-hint');
    if (hintEl) {
      hintEl.textContent = state.activeSheet?.coterie?.name?.trim()
        ? `Ficha activa: ${state.activeSheet.coterie.name.trim()}`
        : '';
    }

    const modeBanner = document.getElementById('mode-banner');
    const modeBannerText = document.getElementById('mode-banner-text');
    const authLabel = document.getElementById('auth-btn-label');
    const storageNote = document.getElementById('coteries-storage-note');

    if (state.mode === 'supabase' && state.user) {
      modeBanner.hidden = true;
      modeBannerText.textContent = '';
      authLabel.textContent = state.user.user_metadata?.display_name || state.user.email?.split('@')[0] || 'Conectado';
    } else if (state.supabaseError) {
      modeBanner.hidden = false;
      modeBannerText.textContent = `Conexión con Supabase no disponible: ${state.supabaseError} Se mantiene el guardado local en IndexedDB.`;
      authLabel.textContent = 'Cuenta';
    } else {
      modeBanner.hidden = true;
      modeBannerText.textContent = '';
      authLabel.textContent = window.SupabaseService.isConfigured() ? 'Iniciar sesión' : 'Cuenta';
    }

    updateSyncStatusUI();
  }

  function updateSyncStatusUI(override = null) {
    if (override) {
      if (override.phase) state.syncPhase = override.phase;
      if (typeof override.pendingCount === 'number') state.syncPendingCount = override.pendingCount;
      if (override.detail !== undefined) state.syncDetailText = override.detail;
    }

    const strip = document.getElementById('sync-status-strip');
    const mainEl = document.getElementById('coteries-storage-note');
    const detailEl = document.getElementById('sync-status-detail');
    const retryBtn = document.getElementById('btn-sync-retry');

    if (strip) strip.dataset.phase = state.syncPhase;

    if (mainEl) {
      if (state.syncPhase === 'syncing') {
        mainEl.textContent = 'Sincronizando con Supabase...';
      } else if (state.syncPhase === 'synced' && state.user) {
        mainEl.textContent = 'Almacenamiento activo: Supabase (PostgreSQL + Storage + Realtime)';
      } else if (state.syncPhase === 'error') {
        mainEl.textContent = 'Error de sincronización';
      } else {
        mainEl.textContent = 'Almacenamiento activo: Local (IndexedDB)';
      }
    }

    if (detailEl) {
      if (state.syncDetailText) {
        detailEl.textContent = state.syncDetailText;
      } else if (state.syncPendingCount > 0) {
        detailEl.textContent = `${state.syncPendingCount} cambio(s) pendiente(s) de sincronizar.`;
      } else {
        detailEl.textContent = 'Todos los cambios están respaldados localmente.';
      }
    }

    if (retryBtn) {
      retryBtn.disabled = state.syncPhase === 'syncing' || !state.user;
      retryBtn.textContent = state.syncPhase === 'error' ? 'Reintentar' : 'Sincronizar';
    }
  }

  function handleSyncStatusEvent(ev) {
    const pending = ev.pendingCount || 0;
    let detail = '';

    if (ev.phase === 'syncing') {
      detail = ev.total > 0
        ? `Procesando ${ev.processed}/${ev.total} elemento(s)...`
        : 'Comprobando cambios con la nube...';
      setSaveState('saving', `Sincronizando ${ev.processed}/${ev.total}…`);
    } else if (ev.phase === 'synced') {
      detail = pending > 0
        ? `${pending} cambio(s) pendiente(s). Copia local conservada.`
        : 'Sincronizado con la nube. Copia local conservada.';
      setSaveState('saved', 'Sincronizado · Copia local');
      state.mode = state.user ? 'supabase' : 'local';
    } else if (ev.phase === 'error') {
      detail = `${ev.error || 'No se pudo completar la sincronización.'} Puedes reintentar sin perder datos.`;
      setSaveState('error', pending > 0 ? `Error (${pending} pend.)` : 'Error de sincronización');
    } else {
      detail = pending > 0
        ? `${pending} cambio(s) pendiente(s). Se sincronizarán automáticamente al conectar.`
        : (ev.reason ? `${ev.reason} Trabajando con la copia local.` : 'Trabajando localmente.');
      setSaveState('saved', pending > 0 ? `Local (${pending} pend.)` : 'Guardado (local)');
      state.mode = 'local';
    }

    updateSyncStatusUI({
      phase: ev.phase,
      pendingCount: pending,
      detail,
    });
  }

  /* --------------------------------------------------------------------------
     Navegación entre las 6 páginas
     -------------------------------------------------------------------------- */
  function goToPage(pageNum, updateHash = true) {
    const n = Math.max(1, Math.min(6, Number(pageNum) || 1));
    state.currentPage = n;

    document.querySelectorAll('.sheet-page').forEach((sec) => {
      sec.classList.toggle('is-active', Number(sec.dataset.page) === n);
    });

    document.querySelectorAll('.page-tab').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.page) === n);
    });

    const indicator = document.getElementById('pager-indicator');
    const nameEl = document.getElementById('pager-name');
    const prevBtn = document.getElementById('btn-prev-page');
    const nextBtn = document.getElementById('btn-next-page');

    if (indicator) indicator.textContent = `Página ${n} de 6`;
    if (nameEl) nameEl.textContent = PAGE_TITLES[n] || '';
    if (prevBtn) prevBtn.disabled = n <= 1;
    if (nextBtn) nextBtn.disabled = n >= 6;

    if (updateHash && window.location.hash !== `#pagina-${n}`) {
      history.replaceState(null, '', `#pagina-${n}`);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function readInitialPageFromHash() {
    const m = window.location.hash.match(/^#pagina-([1-6])$/);
    return m ? Number(m[1]) : 1;
  }

  /* --------------------------------------------------------------------------
     Construcción dinámica de secciones repetitivas (Páginas 3, 4 y 5)
     -------------------------------------------------------------------------- */
  function buildDynamicSheetDom() {
    // 1. Hidratar los 3 indicadores de Dominio en Página 2
    window.UIComponents.hydrateExistingRatingBoxes(document.getElementById('page-2'), handleFieldChange);

    // 2. Página 3 — 5 filas de Ventajas y 5 filas de Defectos
    const advWrap = document.getElementById('advantages-rows');
    const flawsWrap = document.getElementById('flaws-rows');
    advWrap.innerHTML = '';
    flawsWrap.innerHTML = '';

    for (let i = 0; i < window.SheetSchema.TOTAL_ADVANTAGES; i++) {
      const row = document.createElement('div');
      row.className = 'trait-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'sheet-input-line';
      input.dataset.bind = `advantages.${i}.name`;
      input.setAttribute('aria-label', `Ventaja ${i + 1}`);
      const rating = window.UIComponents.buildRatingBox(
        `advantages.${i}.level`,
        `Nivel de Ventaja ${i + 1}`,
        handleFieldChange
      );
      row.append(input, rating);
      advWrap.appendChild(row);
    }

    for (let i = 0; i < window.SheetSchema.TOTAL_FLAWS; i++) {
      const row = document.createElement('div');
      row.className = 'trait-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'sheet-input-line';
      input.dataset.bind = `flaws.${i}.name`;
      input.setAttribute('aria-label', `Defecto ${i + 1}`);
      const rating = window.UIComponents.buildRatingBox(
        `flaws.${i}.level`,
        `Nivel de Defecto ${i + 1}`,
        handleFieldChange
      );
      row.append(input, rating);
      flawsWrap.appendChild(row);
    }

    // 3. Página 3 — Cuadrícula 3×3 de Trasfondos (9 espacios)
    const bgGrid = document.getElementById('backgrounds-grid');
    bgGrid.innerHTML = '';
    for (let i = 0; i < window.SheetSchema.TOTAL_BACKGROUNDS; i++) {
      const card = document.createElement('div');
      card.className = 'bg-card';

      const head = document.createElement('div');
      head.className = 'bg-card-head';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'sheet-input-line';
      nameInput.dataset.bind = `backgrounds.${i}.name`;
      nameInput.setAttribute('aria-label', `Trasfondo ${i + 1}`);
      const rating = window.UIComponents.buildRatingBox(
        `backgrounds.${i}.level`,
        `Nivel de Trasfondo ${i + 1}`,
        handleFieldChange
      );
      head.append(nameInput, rating);

      const details = document.createElement('textarea');
      details.className = 'sheet-textarea sheet-textarea--ruled sheet-textarea--ruled-5';
      details.dataset.bind = `backgrounds.${i}.details`;
      details.rows = 5;
      details.setAttribute('aria-label', `Detalles de Trasfondo ${i + 1}`);

      card.append(head, details);
      bgGrid.appendChild(card);
    }

    // 4. Página 4 — Fotos de Dominio (layout exacto PDF: 3 + 3 + 2 = 8 espacios)
    const photosRoot = document.getElementById('domain-photos-grid');
    photosRoot.innerHTML = '';

    const rowsSpec = [
      { className: 'photo-row-3', slots: [1, 2, 3], captionClass: 'photo-caption-2', rows: 2 },
      { className: 'photo-row-3', slots: [4, 5, 6], captionClass: 'photo-caption-2', rows: 2 },
      { className: 'photo-row-2', slots: [7, 8], captionClass: 'photo-caption-3', rows: 3 },
    ];

    rowsSpec.forEach((spec) => {
      const rowEl = document.createElement('div');
      rowEl.className = spec.className;

      spec.slots.forEach((slotIndex) => {
        const slot = document.createElement('div');
        slot.className = 'photo-slot';

        const frame = window.UIComponents.createCropFrame({
          kind: 'domain',
          slotIndex,
          emptyLabel: `Foto de dominio ${slotIndex}`,
          onPick: openImagePicker,
          onZoom: zoomMedia,
          onRemove: confirmRemoveMedia,
          onDropFile: processImageFile,
        });

        const caption = document.createElement('textarea');
        caption.className = `sheet-textarea sheet-textarea--ruled ${spec.captionClass}`;
        caption.dataset.bind = `domain_photos.${slotIndex - 1}.caption`;
        caption.rows = spec.rows;
        caption.setAttribute('aria-label', `Descripción de foto de dominio ${slotIndex}`);

        slot.append(frame, caption);
        rowEl.appendChild(slot);
      });

      photosRoot.appendChild(rowEl);
    });

    // 5. Página 5 — 5 bloques de Vástagos con retrato y opiniones
    const kindredRoot = document.getElementById('kindred-list');
    kindredRoot.innerHTML = '';

    for (let slotIndex = 1; slotIndex <= window.SheetSchema.TOTAL_KINDRED; slotIndex++) {
      const idx = slotIndex - 1;
      const card = document.createElement('article');
      card.className = 'kindred-card';
      card.dataset.kindredSlot = String(slotIndex);

      const portraitFrame = window.UIComponents.createCropFrame({
        kind: 'kindred',
        slotIndex,
        emptyLabel: `Retrato ${slotIndex}`,
        extraClass: 'kindred-portrait',
        onPick: openImagePicker,
        onZoom: zoomMedia,
        onRemove: confirmRemoveMedia,
        onDropFile: processImageFile,
      });

      const num = document.createElement('div');
      num.className = 'kindred-number';
      num.textContent = String(slotIndex);

      const fields = document.createElement('div');
      fields.className = 'kindred-fields';

      const meta = document.createElement('div');
      meta.className = 'kindred-meta-grid';
      const metaFields = [
        { label: 'Nombre:', key: 'name' },
        { label: 'Clan:', key: 'clan' },
        { label: 'Apodo:', key: 'nickname' },
        { label: 'Título:', key: 'title' },
        { label: 'Generación:', key: 'generation' },
        { label: 'Jugador:', key: 'player' },
      ];
      metaFields.forEach((f) => {
        const lbl = document.createElement('label');
        lbl.className = 'inline-field';
        const span = document.createElement('span');
        span.className = 'field-label';
        span.textContent = f.label;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'sheet-input-line';
        inp.dataset.bind = `kindred.${idx}.${f.key}`;
        inp.autocomplete = 'off';
        lbl.append(span, inp);
        meta.appendChild(lbl);
      });

      const opTitle = document.createElement('p');
      opTitle.className = 'kindred-opinions-title';
      opTitle.textContent = 'Opinión sobre los demás';

      const opList = document.createElement('div');
      opList.className = 'kindred-opinions';
      for (let to = 1; to <= window.SheetSchema.TOTAL_KINDRED; to++) {
        if (to === slotIndex) continue;
        const opRow = document.createElement('label');
        opRow.className = 'opinion-row';
        const opLbl = document.createElement('span');
        opLbl.className = 'opinion-arrow-label';
        opLbl.textContent = `${slotIndex} → ${to}:`;
        const opInp = document.createElement('input');
        opInp.type = 'text';
        opInp.className = 'sheet-input-line';
        opInp.dataset.bind = `kindred_opinions.${slotIndex}_${to}`;
        opInp.dataset.opinionTo = String(to);
        opRow.append(opLbl, opInp);
        opList.appendChild(opRow);
      }

      fields.append(meta, opTitle, opList);
      card.append(portraitFrame, num, fields);
      kindredRoot.appendChild(card);
    }

    // Vincular eventos input/change a todos los campos data-bind
    document.querySelectorAll('[data-bind]').forEach((el) => {
      el.addEventListener('input', () => {
        handleFieldChange(el.dataset.bind, el.value);
      });
    });
  }

  /* --------------------------------------------------------------------------
     Sincronización modelo <-> DOM
     -------------------------------------------------------------------------- */
  function renderActiveSheet() {
    const s = state.activeSheet;
    if (!s) return;

    document.querySelectorAll('[data-bind]').forEach((el) => {
      const val = window.SheetSchema.getByPath(s, el.dataset.bind);
      const next = val == null ? '' : String(val);
      if (el.value !== next) {
        el.value = next;
      }
    });

    document.querySelectorAll('.rating-box[data-rating-bind]').forEach((box) => {
      const val = window.SheetSchema.getByPath(s, box.dataset.ratingBind);
      window.UIComponents.updateRatingBox(box, val);
    });

    // Imágenes de Dominio
    s.domain_photos.forEach((p) => {
      const frame = document.querySelector(`.crop-frame[data-media-kind="domain"][data-slot-index="${p.slot_index}"]`);
      window.UIComponents.updateCropFrameImage(frame, p.image_url, p.caption || `Foto de dominio ${p.slot_index}`);
    });

    // Retratos de Vástagos
    s.kindred.forEach((k) => {
      const frame = document.querySelector(`.crop-frame[data-media-kind="kindred"][data-slot-index="${k.slot_index}"]`);
      const alt = k.name || k.nickname || `Vástago ${k.slot_index}`;
      window.UIComponents.updateCropFrameImage(frame, k.portrait_url, alt);
    });

    updateOpinionPlaceholders();
    updateHeaderLabels();
  }

  function updateOpinionPlaceholders() {
    const s = state.activeSheet;
    if (!s) return;
    document.querySelectorAll('[data-opinion-to]').forEach((inp) => {
      const toSlot = Number(inp.dataset.opinionTo);
      const target = s.kindred[toSlot - 1];
      const label = target?.nickname?.trim() || target?.name?.trim() || '';
      inp.placeholder = label ? `Sobre ${label}` : '';
    });
  }

  /* --------------------------------------------------------------------------
     Edición y guardado automático con debounce
     -------------------------------------------------------------------------- */
  function handleFieldChange(bindPath, value) {
    if (!state.activeSheet) return;
    window.SheetSchema.setByPath(state.activeSheet, bindPath, value);

    if (bindPath === 'coterie.name') {
      updateHeaderLabels();
    }
    if (bindPath.startsWith('kindred.') && (bindPath.endsWith('.name') || bindPath.endsWith('.nickname'))) {
      updateOpinionPlaceholders();
    }

    state.hasUnsavedLocalChanges = true;
    scheduleSave();
  }

  function showConflictBanner(show) {
    const banner = document.getElementById('conflict-banner');
    if (banner) banner.hidden = !show;
  }

  function scheduleSave(immediate = false) {
    if (state.hasRemoteConflict) {
      setSaveState('error', 'Conflicto pendiente');
      return;
    }
    setSaveState('saving', 'Guardando…');
    if (state.saveTimer) {
      window.clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    if (immediate) {
      flushSave();
    } else {
      state.saveTimer = window.setTimeout(flushSave, 650);
    }
  }

  async function flushSave() {
    if (!state.activeSheet || state.isSaving || state.hasRemoteConflict) return;
    state.isSaving = true;
    state.lastLocalSaveAt = Date.now();

    try {
      // SIEMPRE guardar primero en IndexedDB (copia local permanente + cola persistente)
      const localSaved = await window.LocalStore.saveCoterie(state.activeSheet, {
        status: 'pending',
      });
      state.activeSheet.updated_at = localSaved.updated_at;
      state.activeSheet._sync = localSaved._sync;
      await window.LocalStore.enqueueSyncOp({
        coterie_id: state.activeSheet.id,
        op_type: 'upsert_coterie',
        target: 'coterie',
      });

      const pendingCount = await window.LocalStore.getPendingCount();

      // Actualizar metadatos en memoria para el selector de Coteries
      const idx = state.coteriesMeta.findIndex((m) => m.id === state.activeSheet.id);
      const entry = {
        id: state.activeSheet.id,
        created_at: state.activeSheet.created_at,
        updated_at: state.activeSheet.updated_at,
        coterie: {
          name: state.activeSheet.coterie.name,
          coterie_type: state.activeSheet.coterie.coterie_type,
        },
      };
      if (idx >= 0) state.coteriesMeta[idx] = entry;
      else state.coteriesMeta.unshift(entry);

      state.hasUnsavedLocalChanges = false;
      setSaveState('saved', state.user ? 'Guardado local · Sincronizando…' : `Local (${pendingCount} pend.)`);
      updateSyncStatusUI({ pendingCount });

      // Si hay sesión autenticada y Supabase está configurado, sincronizar en segundo plano
      if (state.user && window.SupabaseService.isConfigured() && window.SyncEngine) {
        window.SyncEngine.syncAll({ activeCoterieId: state.activeSheet.id, reason: 'save' });
      }
    } catch (err) {
      console.error('Error al guardar la ficha:', err);
      setSaveState('error', 'Error al guardar');
      window.UIComponents.showToast(`No se pudo guardar: ${err?.message || err}`, 'error', 4500);
    } finally {
      state.isSaving = false;
    }
  }

  /* --------------------------------------------------------------------------
     Gestión de imágenes (Fotos de dominio y Retratos)
     -------------------------------------------------------------------------- */
  function openImagePicker(kind, slotIndex) {
    state.pendingImageTarget = { kind, slotIndex };
    const input = document.getElementById('shared-image-input');
    input.value = '';
    input.click();
  }

  async function processImageFile(kind, slotIndex, file) {
    if (!state.activeSheet || !file) return;
    if (!file.type.startsWith('image/')) {
      window.UIComponents.showToast('Selecciona un archivo de imagen válido (JPG, PNG, WebP o GIF).', 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      window.UIComponents.showToast('La imagen supera el límite máximo de 10 MB.', 'error');
      return;
    }

    setSaveState('saving', 'Guardando imagen…');
    try {
      // SIEMPRE guardar primero la copia original permanente en IndexedDB
      const localSaved = await window.LocalStore.saveImage(state.activeSheet.id, kind, slotIndex, file);

      if (kind === 'domain') {
        const photo = state.activeSheet.domain_photos[slotIndex - 1];
        photo.storage_path = localSaved.path;
        photo.image_url = localSaved.url;
        const frame = document.querySelector(`.crop-frame[data-media-kind="domain"][data-slot-index="${slotIndex}"]`);
        window.UIComponents.updateCropFrameImage(frame, localSaved.url, photo.caption || `Foto de dominio ${slotIndex}`);
      } else {
        const kindred = state.activeSheet.kindred[slotIndex - 1];
        kindred.portrait_path = localSaved.path;
        kindred.portrait_url = localSaved.url;
        const frame = document.querySelector(`.crop-frame[data-media-kind="kindred"][data-slot-index="${slotIndex}"]`);
        window.UIComponents.updateCropFrameImage(frame, localSaved.url, kindred.name || `Vástago ${slotIndex}`);
      }

      // Encolar subida hacia Supabase Storage (sin borrar jamás la copia local)
      await window.LocalStore.enqueueSyncOp({
        coterie_id: state.activeSheet.id,
        op_type: 'upload_image',
        target: `${kind}:${slotIndex}`,
        payload: { kind, slot_index: slotIndex },
      });

      await flushSave();
      window.UIComponents.showToast('Imagen guardada en tu copia local y encolada para sincronización.', 'ok');
    } catch (err) {
      console.error('Error guardando imagen:', err);
      setSaveState('error', 'Error de imagen');
      window.UIComponents.showToast(`No se pudo guardar la imagen: ${err?.message || err}`, 'error', 4500);
    }
  }

  function zoomMedia(kind, slotIndex) {
    if (!state.activeSheet) return;
    if (kind === 'domain') {
      const p = state.activeSheet.domain_photos[slotIndex - 1];
      if (p?.image_url) window.UIComponents.openLightbox(p.image_url, p.caption || `Foto de dominio ${slotIndex}`);
    } else {
      const k = state.activeSheet.kindred[slotIndex - 1];
      if (k?.portrait_url) {
        const label = [k.name, k.nickname ? `"${k.nickname}"` : '', k.clan].filter(Boolean).join(' — ');
        window.UIComponents.openLightbox(k.portrait_url, label || `Vástago ${slotIndex}`);
      }
    }
  }

  async function confirmRemoveMedia(kind, slotIndex) {
    const label = kind === 'domain' ? `la foto de dominio ${slotIndex}` : `el retrato del Vástago ${slotIndex}`;
    const ok = await window.UIComponents.showConfirm('Eliminar imagen', `¿Deseas eliminar ${label}?`, 'Eliminar');
    if (!ok || !state.activeSheet) return;

    try {
      let prevRemotePath = null;
      if (kind === 'domain') {
        const p = state.activeSheet.domain_photos[slotIndex - 1];
        prevRemotePath = p.storage_path && !p.storage_path.startsWith('idb::') ? p.storage_path : null;
        await window.LocalStore.deleteImage(state.activeSheet.id, 'domain', slotIndex);
        p.storage_path = null;
        p.image_url = null;
      } else {
        const k = state.activeSheet.kindred[slotIndex - 1];
        prevRemotePath = k.portrait_path && !k.portrait_path.startsWith('idb::') ? k.portrait_path : null;
        await window.LocalStore.deleteImage(state.activeSheet.id, 'kindred', slotIndex);
        k.portrait_path = null;
        k.portrait_url = null;
      }
      await window.LocalStore.enqueueSyncOp({
        coterie_id: state.activeSheet.id,
        op_type: 'delete_image',
        target: `${kind}:${slotIndex}`,
        payload: { kind, slot_index: slotIndex, storage_path: prevRemotePath },
      });
      renderActiveSheet();
      await flushSave();
      window.UIComponents.showToast('Imagen eliminada.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al eliminar imagen: ${err?.message || err}`, 'error');
    }
  }

  /* --------------------------------------------------------------------------
     Carga y administración de múltiples Coteries
     -------------------------------------------------------------------------- */
  async function loadWorkspaceData() {
    try {
      // 1. Cargar SIEMPRE primero desde IndexedDB (funciona incluso si Supabase está pausado o caído)
      const localList = await window.LocalStore.listCoteries({ includeDeleted: false });
      state.coteriesMeta = localList;

      // 2. Si el usuario inició sesión y Supabase responde, sincronizar cola pendiente y copia local
      if (state.user && window.SupabaseService.isConfigured() && window.SyncEngine) {
        const syncRes = await window.SyncEngine.syncAll({ reason: 'load' });
        if (syncRes.available) {
          state.mode = 'supabase';
          state.coteriesMeta = await window.LocalStore.listCoteries({ includeDeleted: false });
        } else {
          state.mode = 'local';
        }
      } else {
        state.mode = 'local';
      }

      const preferredId = localStorage.getItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY);
      let targetId = state.coteriesMeta.some((c) => c.id === preferredId)
        ? preferredId
        : state.coteriesMeta[0]?.id;

      if (!targetId) {
        const fresh = window.SheetSchema.createEmptyCoterie();
        state.activeSheet = fresh;
        await flushSave();
        targetId = fresh.id;
      } else {
        await openCoterie(targetId, false);
      }

      localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, targetId);
      renderActiveSheet();
      updateHeaderLabels();
    } catch (err) {
      console.error('Error cargando datos:', err);
      state.activeSheet = window.SheetSchema.createEmptyCoterie();
      renderActiveSheet();
      setSaveState('error', 'Error de carga');
      window.UIComponents.showToast(`Error al cargar fichas: ${err?.message || err}`, 'error', 5000);
    }
  }

  async function openCoterie(coterieId, showToastMsg = true) {
    window.SupabaseService.unsubscribeRealtime();
    // Cargar copia local inmediata desde IndexedDB
    let loaded = await window.LocalStore.getCoterie(coterieId);

    // Si Supabase está disponible y no hay cambios pendientes locales, refrescar y respaldar localmente
    if (
      state.mode === 'supabase' &&
      state.user &&
      (!loaded || loaded._sync?.status === 'synced')
    ) {
      try {
        const remote = await window.SupabaseService.getCoterieFull(coterieId);
        if (remote) {
          loaded = await window.LocalStore.saveCoterie(remote, {
            fromRemote: true,
            keepTimestamp: true,
            remote_updated_at: remote.updated_at,
            status: 'synced',
          });
          remote.domain_photos.forEach((p) => {
            if (p.image_url) window.SyncEngine?.cacheRemoteImageLocally(remote.id, 'domain', p.slot_index, p.image_url);
          });
          remote.kindred.forEach((k) => {
            if (k.portrait_url) window.SyncEngine?.cacheRemoteImageLocally(remote.id, 'kindred', k.slot_index, k.portrait_url);
          });
        }
      } catch (err) {
        console.warn('Supabase no disponible al abrir ficha; usando copia local:', err?.message || err);
        state.mode = 'local';
      }
    }

    if (!loaded) {
      throw new Error('No se encontró la ficha solicitada.');
    }
    state.activeSheet = loaded;
    state.hasUnsavedLocalChanges = false;
    state.hasRemoteConflict = loaded._sync?.status === 'conflict';
    showConflictBanner(state.hasRemoteConflict);
    localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, loaded.id);
    renderActiveSheet();

    if (state.mode === 'supabase' && state.user) {
      window.SupabaseService.subscribeToCoterie(loaded.id, handleRealtimeEvent);
    }

    if (showToastMsg) {
      window.UIComponents.showToast(`Ficha abierta: ${loaded.coterie.name || 'Coterie sin nombre'}`, 'ok');
    }
  }

  function handleRealtimeEvent(table) {
    // Cambios de membresías o invitaciones: refrescar listas en vivo
    if (table === 'coterie_members' || table === 'coterie_invitations') {
      const coteriesModal = document.getElementById('modal-coteries');
      const invitesModal = document.getElementById('modal-invitations');
      if (coteriesModal && !coteriesModal.hidden) {
        refreshAndRenderCoteriesModal();
      }
      if (invitesModal && !invitesModal.hidden && state.inviteModalCoterieId) {
        refreshInvitationsModal(state.inviteModalCoterieId, state.inviteModalCoterieName);
      }
      return;
    }

    // Evitar sobrescribir mientras el usuario acaba de guardar localmente
    if (state.isSaving || Date.now() - state.lastLocalSaveAt < 1800) return;

    // Control de concurrencia: si hay cambios locales sin guardar, advertir antes de sobrescribir
    if (state.hasUnsavedLocalChanges) {
      state.hasRemoteConflict = true;
      if (state.saveTimer) {
        window.clearTimeout(state.saveTimer);
        state.saveTimer = null;
      }
      setSaveState('error', 'Conflicto de edición');
      showConflictBanner(true);
      return;
    }

    if (state.remoteRefreshTimer) window.clearTimeout(state.remoteRefreshTimer);
    state.remoteRefreshTimer = window.setTimeout(async () => {
      if (!state.activeSheet || state.mode !== 'supabase' || state.hasUnsavedLocalChanges) return;
      try {
        const refreshed = await window.SupabaseService.getCoterieFull(state.activeSheet.id);
        if (refreshed) {
          // Respaldar actualización remota en la copia local permanente
          state.activeSheet = await window.LocalStore.saveCoterie(refreshed, {
            fromRemote: true,
            keepTimestamp: true,
            remote_updated_at: refreshed.updated_at,
            status: 'synced',
          });
          refreshed.domain_photos.forEach((p) => {
            if (p.image_url) window.SyncEngine?.cacheRemoteImageLocally(refreshed.id, 'domain', p.slot_index, p.image_url);
          });
          refreshed.kindred.forEach((k) => {
            if (k.portrait_url) window.SyncEngine?.cacheRemoteImageLocally(refreshed.id, 'kindred', k.slot_index, k.portrait_url);
          });
          state.hasUnsavedLocalChanges = false;
          state.hasRemoteConflict = false;
          showConflictBanner(false);
          renderActiveSheet();
          setSaveState('saved', 'Sincronizado · Copia local');
          window.UIComponents.showToast('Actualizado por otro integrante.', 'info', 2200);
        }
      } catch (err) {
        console.warn('Error en sincronización Realtime:', err);
      }
    }, 550);
  }

  async function resolveConflictLoadRemote() {
    if (!state.activeSheet || !window.SupabaseService.isConfigured()) return;
    try {
      // Conservar snapshot de la versión local antes de reemplazar
      await window.LocalStore.saveSnapshot(state.activeSheet.id, 'local_before_conflict', state.activeSheet);
      const refreshed = await window.SupabaseService.getCoterieFull(state.activeSheet.id);
      if (refreshed) {
        state.activeSheet = await window.LocalStore.saveCoterie(refreshed, {
          fromRemote: true,
          keepTimestamp: true,
          remote_updated_at: refreshed.updated_at,
          status: 'synced',
        });
      }
      state.hasUnsavedLocalChanges = false;
      state.hasRemoteConflict = false;
      showConflictBanner(false);
      renderActiveSheet();
      setSaveState('saved', 'Sincronizado · Copia local');
      window.UIComponents.showToast('Se cargaron los cambios remotos (versión local respaldada).', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error cargando cambios remotos: ${err?.message || err}`, 'error');
    }
  }

  async function resolveConflictKeepMine() {
    if (!state.activeSheet) return;
    state.hasRemoteConflict = false;
    showConflictBanner(false);
    await window.LocalStore.saveCoterie(state.activeSheet, { status: 'pending' });
    await window.LocalStore.enqueueSyncOp({
      coterie_id: state.activeSheet.id,
      op_type: 'upsert_coterie',
      target: 'coterie',
      payload: { forceLocal: true },
    });
    if (state.user && window.SyncEngine) {
      await window.SyncEngine.syncAll({ activeCoterieId: state.activeSheet.id, reason: 'conflict_keep_local' });
    }
    window.UIComponents.showToast('Se conservaron tus cambios locales y se encolaron para sincronización.', 'ok');
  }

  async function createNewCoterie() {
    const fresh = window.SheetSchema.createEmptyCoterie();
    state.activeSheet = fresh;
    await flushSave();
    localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, fresh.id);
    renderActiveSheet();
    if (state.mode === 'supabase' && state.user) {
      window.SupabaseService.subscribeToCoterie(fresh.id, handleRealtimeEvent);
    }
    renderCoteriesModalList();
    closeModal('modal-coteries');
    goToPage(2);
    window.UIComponents.showToast('Nueva ficha de Coterie creada.', 'ok');
  }

  async function duplicateCoterie(coterieId) {
    try {
      let source = state.activeSheet?.id === coterieId
        ? state.activeSheet
        : state.mode === 'supabase'
          ? await window.SupabaseService.getCoterieFull(coterieId)
          : await window.LocalStore.getCoterie(coterieId);
      if (!source) return;

      const copy = window.SheetSchema.cloneCoterieAsNew(source);

      if (state.mode === 'local') {
        for (const p of copy.domain_photos) {
          if (p.image_url) {
            const saved = await window.LocalStore.saveImage(copy.id, 'domain', p.slot_index, p.image_url);
            p.storage_path = saved.path;
            p.image_url = saved.url;
          }
        }
        for (const k of copy.kindred) {
          if (k.portrait_url) {
            const saved = await window.LocalStore.saveImage(copy.id, 'kindred', k.slot_index, k.portrait_url);
            k.portrait_path = saved.path;
            k.portrait_url = saved.url;
          }
        }
      } else if (state.mode === 'supabase' && state.user) {
        for (let i = 0; i < copy.domain_photos.length; i++) {
          const origPath = source.domain_photos[i]?.storage_path;
          if (origPath) {
            const cloned = await window.SupabaseService.copyStorageObject(origPath, state.user.id, copy.id, 'domain', i + 1);
            if (cloned) {
              copy.domain_photos[i].storage_path = cloned.path;
              copy.domain_photos[i].image_url = cloned.url;
            }
          }
        }
        for (let i = 0; i < copy.kindred.length; i++) {
          const origPath = source.kindred[i]?.portrait_path;
          if (origPath) {
            const cloned = await window.SupabaseService.copyStorageObject(origPath, state.user.id, copy.id, 'kindred', i + 1);
            if (cloned) {
              copy.kindred[i].portrait_path = cloned.path;
              copy.kindred[i].portrait_url = cloned.url;
            }
          }
        }
      }

      state.activeSheet = copy;
      await flushSave();
      localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, copy.id);
      renderActiveSheet();
      renderCoteriesModalList();
      window.UIComponents.showToast('Coterie duplicada correctamente.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al duplicar: ${err.message || err}`, 'error');
    }
  }

  async function deleteCoterieById(coterieId) {
    const meta = state.coteriesMeta.find((c) => c.id === coterieId);
    const label = meta?.coterie?.name?.trim() || 'Coterie sin nombre';
    const membersCount = (state.membersByCoterie[coterieId] || []).length;
    const sharedWarn = membersCount > 1
      ? ` Esta acción afectará a los ${membersCount} integrantes y no se puede deshacer.`
      : ' Esta acción no se puede deshacer.';
    const ok = await window.UIComponents.showConfirm(
      'Eliminar ficha de Coterie',
      `¿Seguro que deseas eliminar permanentemente "${label}"?${sharedWarn}`,
      'Eliminar para todos'
    );
    if (!ok) return;

    try {
      // Marcar como eliminada localmente (tombstone) y encolar eliminación en Supabase
      await window.LocalStore.markCoterieDeletedLocally(coterieId);
      await window.LocalStore.enqueueSyncOp({
        coterie_id: coterieId,
        op_type: 'delete_coterie',
        target: 'coterie',
      });

      if (state.user && window.SupabaseService.isConfigured() && window.SyncEngine) {
        const res = await window.SyncEngine.syncAll({ reason: 'delete_coterie' });
        if (res.available && !res.errors?.length) {
          await window.LocalStore.deleteCoterie(coterieId);
        }
      }

      delete state.membersByCoterie[coterieId];
      state.coteriesMeta = state.coteriesMeta.filter((c) => c.id !== coterieId);

      if (state.activeSheet?.id === coterieId) {
        if (state.coteriesMeta.length > 0) {
          await openCoterie(state.coteriesMeta[0].id, false);
        } else {
          const fresh = window.SheetSchema.createEmptyCoterie();
          state.activeSheet = fresh;
          await flushSave();
          renderActiveSheet();
        }
      }

      await refreshAndRenderCoteriesModal();
      window.UIComponents.showToast('Ficha eliminada.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al eliminar: ${err?.message || err}`, 'error');
    }
  }

  async function leaveCoterieById(coterieId) {
    const meta = state.coteriesMeta.find((c) => c.id === coterieId);
    const label = meta?.coterie?.name?.trim() || 'Coterie sin nombre';
    const ok = await window.UIComponents.showConfirm(
      'Salir de la Coterie',
      `¿Deseas abandonar "${label}"? Todos los datos y fotografías se conservarán para los demás integrantes. Podrás volver a entrar mediante una nueva invitación.`,
      'Salir de la Coterie'
    );
    if (!ok) return;

    try {
      await window.SupabaseService.leaveCoterie(coterieId);
      delete state.membersByCoterie[coterieId];
      state.coteriesMeta = state.coteriesMeta.filter((c) => c.id !== coterieId);

      if (state.activeSheet?.id === coterieId) {
        if (state.coteriesMeta.length > 0) {
          await openCoterie(state.coteriesMeta[0].id, false);
        } else {
          const fresh = window.SheetSchema.createEmptyCoterie();
          state.activeSheet = fresh;
          await flushSave();
          renderActiveSheet();
        }
      }

      await refreshAndRenderCoteriesModal();
      window.UIComponents.showToast(`Abandonaste la Coterie "${label}".`, 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al salir de la Coterie: ${err?.message || err}`, 'error');
    }
  }

  async function removeMemberById(coterieId, member) {
    const ok = await window.UIComponents.showConfirm(
      'Quitar integrante',
      `¿Deseas quitar a "${member.display_name || member.email}" de esta Coterie? Los datos de la ficha se conservarán.`,
      'Quitar integrante'
    );
    if (!ok) return;
    try {
      await window.SupabaseService.removeCoterieMember(coterieId, member.user_id);
      if (member.user_id === state.user?.id) {
        state.coteriesMeta = state.coteriesMeta.filter((c) => c.id !== coterieId);
      }
      await refreshAndRenderCoteriesModal();
      window.UIComponents.showToast('Integrante actualizado.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al quitar integrante: ${err?.message || err}`, 'error');
    }
  }

  async function refreshAndRenderCoteriesModal() {
    if (state.mode === 'supabase' && state.user) {
      try {
        state.coteriesMeta = await window.SupabaseService.listCoteries();
        const entries = await Promise.all(
          state.coteriesMeta.map(async (meta) => {
            try {
              const members = await window.SupabaseService.listCoterieMembers(meta.id);
              return [meta.id, members];
            } catch (_) {
              return [meta.id, []];
            }
          })
        );
        state.membersByCoterie = Object.fromEntries(entries);
      } catch (err) {
        console.warn('Error cargando integrantes:', err);
      }
    }
    renderCoteriesModalList();
  }

  function renderCoteriesModalList() {
    const container = document.getElementById('coteries-list');
    container.innerHTML = '';

    if (state.coteriesMeta.length === 0) {
      container.innerHTML = '<p class="modal-subtitle">Aún no hay fichas guardadas.</p>';
      return;
    }

    const isCloud = state.mode === 'supabase' && Boolean(state.user);

    state.coteriesMeta.forEach((meta) => {
      const item = document.createElement('div');
      const isCurrent = state.activeSheet?.id === meta.id;
      const coterieName = meta.coterie?.name?.trim() || 'Coterie sin nombre';
      item.className = `coterie-list-item coterie-list-item--collab ${isCurrent ? 'is-current' : ''}`;

      const topRow = document.createElement('div');
      topRow.className = 'coterie-item-top';

      const info = document.createElement('div');
      info.className = 'coterie-item-info';

      const name = document.createElement('p');
      name.className = 'coterie-item-name';
      name.textContent = `COTERIE: ${coterieName.toUpperCase()}`;
      if (isCurrent) name.textContent += ' (Activa)';

      const details = document.createElement('p');
      details.className = 'coterie-item-meta';
      details.textContent = `Creada: ${formatDate(meta.created_at)} · Modificada: ${formatDate(meta.updated_at)} · ID: ${meta.id.slice(0, 8)}`;

      info.append(name, details);

      const actions = document.createElement('div');
      actions.className = 'coterie-item-actions';

      if (!isCurrent) {
        const btnOpen = document.createElement('button');
        btnOpen.type = 'button';
        btnOpen.className = 'gothic-btn gothic-btn--primary';
        btnOpen.textContent = 'Abrir';
        btnOpen.addEventListener('click', async () => {
          await openCoterie(meta.id);
          closeModal('modal-coteries');
          goToPage(2);
        });
        actions.appendChild(btnOpen);
      }

      const btnDup = document.createElement('button');
      btnDup.type = 'button';
      btnDup.className = 'gothic-btn';
      btnDup.textContent = 'Duplicar';
      btnDup.addEventListener('click', () => duplicateCoterie(meta.id));
      actions.appendChild(btnDup);

      if (isCloud) {
        const btnLeave = document.createElement('button');
        btnLeave.type = 'button';
        btnLeave.className = 'gothic-btn';
        btnLeave.textContent = 'Salir';
        btnLeave.title = 'Abandonar esta Coterie sin eliminar sus datos';
        btnLeave.addEventListener('click', () => leaveCoterieById(meta.id));
        actions.appendChild(btnLeave);
      }

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'gothic-btn gothic-btn--danger';
      btnDel.textContent = 'Eliminar';
      btnDel.addEventListener('click', () => deleteCoterieById(meta.id));
      actions.appendChild(btnDel);

      topRow.append(info, actions);
      item.appendChild(topRow);

      // Apartado INTEGRANTES (visible en modo Supabase colaborativo)
      if (isCloud) {
        const members = state.membersByCoterie[meta.id] || [];
        const isFull = members.length >= MAX_MEMBERS;

        const membersBox = document.createElement('div');
        membersBox.className = 'coterie-members-box';

        const head = document.createElement('div');
        head.className = 'coterie-members-head';

        const title = document.createElement('p');
        title.className = 'coterie-members-title';
        title.textContent = `INTEGRANTES (${members.length}/${MAX_MEMBERS})`;

        const btnInvite = document.createElement('button');
        btnInvite.type = 'button';
        btnInvite.className = 'gothic-btn gothic-btn--primary';
        btnInvite.textContent = '+ Invitar integrantes';
        btnInvite.disabled = isFull;
        btnInvite.style.padding = '4px 10px';
        btnInvite.style.fontSize = '0.66rem';
        btnInvite.addEventListener('click', () => openInvitationsModal(meta.id, coterieName));

        head.append(title, btnInvite);
        membersBox.appendChild(head);

        const listEl = document.createElement('div');
        listEl.className = 'coterie-members-list';

        members.forEach((member) => {
          const row = document.createElement('div');
          row.className = 'member-row';

          const avatar = document.createElement('div');
          avatar.className = 'member-avatar';
          avatar.textContent = (member.display_name || member.email || 'V').charAt(0).toUpperCase();

          const mInfo = document.createElement('div');
          mInfo.className = 'member-info';

          const nameLine = document.createElement('p');
          nameLine.className = 'member-name-line';
          nameLine.textContent = member.display_name || 'Vástago';

          const roleBadge = document.createElement('span');
          roleBadge.className = `role-badge ${member.is_creator ? 'role-badge--creator' : 'role-badge--member'}`;
          roleBadge.textContent = member.is_creator ? 'Creador' : 'Integrante';

          const statusPill = document.createElement('span');
          statusPill.className = 'status-pill status-pill--active';
          statusPill.textContent = 'Activo';

          nameLine.append(roleBadge, statusPill);

          const mMeta = document.createElement('p');
          mMeta.className = 'member-meta';
          mMeta.textContent = `${member.email || 'Sin correo'} · Incorporado: ${formatDate(member.joined_at)}`;

          mInfo.append(nameLine, mMeta);
          row.append(avatar, mInfo);

          if (member.user_id !== state.user?.id) {
            const btnRemove = document.createElement('button');
            btnRemove.type = 'button';
            btnRemove.className = 'gothic-btn gothic-btn--danger';
            btnRemove.textContent = 'Quitar';
            btnRemove.style.padding = '3px 8px';
            btnRemove.style.fontSize = '0.62rem';
            btnRemove.addEventListener('click', () => removeMemberById(meta.id, member));
            row.appendChild(btnRemove);
          }

          listEl.appendChild(row);
        });

        membersBox.appendChild(listEl);

        if (isFull) {
          const warn = document.createElement('p');
          warn.className = 'capacity-warning';
          warn.textContent = 'Esta Coterie ha alcanzado su capacidad máxima de 6 integrantes';
          membersBox.appendChild(warn);
        }

        item.appendChild(membersBox);
      }

      container.appendChild(item);
    });
  }

  /* --------------------------------------------------------------------------
     Sistema de invitaciones mediante enlaces seguros
     -------------------------------------------------------------------------- */
  const INVITE_SESSION_KEY = 'vtm_coterie_pending_invite_v1';

  const INVITE_ERROR_TITLES = {
    invalid: 'Invitación inexistente',
    expired: 'Invitación expirada',
    revoked: 'Invitación revocada',
    used: 'Invitación utilizada',
    full: 'Coterie completa',
    already_member: 'Ya perteneces a esta Coterie',
    connection_error: 'Error de conexión con Supabase',
  };

  function buildInvitationUrl(rawToken) {
    return `${window.location.origin}/invitacion/${encodeURIComponent(rawToken)}`;
  }

  function extractInviteTokenFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const qToken = params.get('invitacion');
    if (qToken && qToken.trim()) return qToken.trim();

    const m = window.location.pathname.match(/^\/invitacion\/([^/]+)\/?$/);
    if (m && m[1]) {
      try {
        return decodeURIComponent(m[1]).trim();
      } catch (_) {
        return m[1].trim();
      }
    }

    // Recuperar invitación pendiente si el usuario volvió tras iniciar sesión / confirmar correo
    if (window.location.pathname === '/invitacion' || window.location.pathname === '/invitacion/') {
      return '';
    }
    try {
      const saved = sessionStorage.getItem(INVITE_SESSION_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch (_) {
      // Ignorar si sessionStorage no está disponible
    }
    return null;
  }

  function savePendingInviteToken(token) {
    state.pendingInviteToken = token || null;
    try {
      if (token) sessionStorage.setItem(INVITE_SESSION_KEY, token);
      else sessionStorage.removeItem(INVITE_SESSION_KEY);
    } catch (_) {
      // Ignorar
    }
  }

  function clearInviteTokenFromUrl() {
    savePendingInviteToken(null);
    const cleanUrl = window.location.origin + '/' + (window.location.hash || '');
    history.replaceState(null, '', cleanUrl);
  }

  function setInviteScreenVisible(visible) {
    const screen = document.getElementById('invite-screen');
    if (screen) screen.hidden = !visible;
    document.body.classList.toggle('is-invite-view', Boolean(visible));
  }

  function renderInviteErrorBox(body, statusKey, message) {
    const errBox = document.createElement('div');
    errBox.className = 'invite-screen-error';

    const title = document.createElement('p');
    title.className = 'invite-screen-error-title';
    title.textContent = INVITE_ERROR_TITLES[statusKey] || 'Invitación no disponible';

    const desc = document.createElement('p');
    desc.className = 'invite-screen-error-desc';
    desc.textContent = message || 'No se pudo procesar este enlace de invitación.';

    errBox.append(title, desc);
    body.appendChild(errBox);
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.style.position = 'fixed';
    tmp.style.opacity = '0';
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
  }

  async function openInvitationsModal(coterieId, coterieName) {
    state.inviteModalCoterieId = coterieId;
    state.inviteModalCoterieName = coterieName || 'Coterie sin nombre';
    state.lastGeneratedInviteUrl = '';
    document.getElementById('invite-generated-box').hidden = true;
    document.getElementById('invite-generated-url').value = '';
    openModal('modal-invitations');
    await refreshInvitationsModal(coterieId, state.inviteModalCoterieName);
  }

  async function refreshInvitationsModal(coterieId, coterieName) {
    document.getElementById('invite-coterie-name').textContent = coterieName || 'Coterie sin nombre';
    const listEl = document.getElementById('invitations-list');
    listEl.innerHTML = '<p class="modal-subtitle">Cargando invitaciones…</p>';

    try {
      const [members, invitations] = await Promise.all([
        window.SupabaseService.listCoterieMembers(coterieId),
        window.SupabaseService.listCoterieInvitations(coterieId),
      ]);
      state.membersByCoterie[coterieId] = members;

      const count = members.length;
      const slotsLeft = Math.max(0, MAX_MEMBERS - count);
      const isFull = count >= MAX_MEMBERS;

      document.getElementById('invite-member-count').textContent = `${count}/${MAX_MEMBERS}`;
      document.getElementById('invite-slots-left').textContent = String(slotsLeft);
      document.getElementById('invite-capacity-warning').hidden = !isFull;
      document.getElementById('btn-generate-invite').disabled = isFull;
      document.getElementById('btn-regenerate-invite').disabled = isFull;

      listEl.innerHTML = '';
      if (!invitations.length) {
        listEl.innerHTML = '<p class="modal-subtitle">Aún no se han generado enlaces de invitación para esta Coterie.</p>';
        return;
      }

      invitations.forEach((inv) => {
        const row = document.createElement('div');
        row.className = 'invitation-item';

        const info = document.createElement('div');
        info.className = 'invitation-item-info';

        const badge = document.createElement('span');
        badge.className = `status-pill status-pill--${inv.status}`;
        badge.textContent = INVITE_STATUS_LABELS[inv.status] || inv.status;

        const meta = document.createElement('p');
        meta.className = 'invitation-item-meta';
        meta.textContent = `Creada por ${inv.created_by_name || 'Integrante'} el ${formatDate(inv.created_at)} · Expira: ${formatDate(inv.expires_at)}`;

        info.append(badge, meta);
        row.appendChild(info);

        if (inv.status === 'active') {
          const btnRevoke = document.createElement('button');
          btnRevoke.type = 'button';
          btnRevoke.className = 'gothic-btn gothic-btn--danger';
          btnRevoke.textContent = 'Revocar enlace';
          btnRevoke.style.padding = '4px 10px';
          btnRevoke.style.fontSize = '0.66rem';
          btnRevoke.addEventListener('click', async () => {
            const ok = await window.UIComponents.showConfirm(
              'Revocar invitación',
              '¿Deseas revocar este enlace? Nadie podrá unirse con él.',
              'Revocar'
            );
            if (!ok) return;
            try {
              await window.SupabaseService.revokeCoterieInvitation(inv.id);
              window.UIComponents.showToast('Invitación revocada.', 'ok');
              await refreshInvitationsModal(coterieId, coterieName);
            } catch (err) {
              window.UIComponents.showToast(`Error revocando invitación: ${err?.message || err}`, 'error');
            }
          });
          row.appendChild(btnRevoke);
        }

        listEl.appendChild(row);
      });
    } catch (err) {
      listEl.innerHTML = '';
      window.UIComponents.showToast(`Error cargando invitaciones: ${err?.message || err}`, 'error');
    }
  }

  async function handleGenerateInvitation() {
    if (!state.inviteModalCoterieId) return;
    try {
      const res = await window.SupabaseService.createCoterieInvitation(state.inviteModalCoterieId, 7);
      const url = buildInvitationUrl(res.token);
      state.lastGeneratedInviteUrl = url;
      document.getElementById('invite-generated-url').value = url;
      document.getElementById('invite-generated-box').hidden = false;
      window.UIComponents.showToast('Enlace de invitación generado (válido por 7 días).', 'ok');
      await refreshInvitationsModal(state.inviteModalCoterieId, state.inviteModalCoterieName);
    } catch (err) {
      window.UIComponents.showToast(err?.message || 'No se pudo generar la invitación.', 'error', 4500);
    }
  }

  async function handleIncomingInvitation(rawToken) {
    const body = document.getElementById('invite-preview-body');
    const actions = document.getElementById('invite-accept-actions');
    if (!body || !actions) return;

    const cleanToken = String(rawToken || '').trim();
    savePendingInviteToken(cleanToken || null);
    body.innerHTML = '<p class="modal-subtitle" style="text-align:center;">Validando enlace de invitación…</p>';
    actions.innerHTML = '';
    setInviteScreenVisible(true);

    const addHomeButton = (label = 'Ir al inicio') => {
      const btnHome = document.createElement('button');
      btnHome.type = 'button';
      btnHome.className = 'gothic-btn';
      btnHome.textContent = label;
      btnHome.addEventListener('click', () => {
        clearInviteTokenFromUrl();
        setInviteScreenVisible(false);
        goToPage(1);
      });
      actions.appendChild(btnHome);
    };

    if (!cleanToken) {
      body.innerHTML = '';
      renderInviteErrorBox(
        body,
        'invalid',
        'No se incluyó un token de invitación en el enlace. Solicita un nuevo enlace a tu Coterie.'
      );
      addHomeButton();
      return;
    }

    if (!window.SupabaseService.isConfigured()) {
      body.innerHTML = '';
      renderInviteErrorBox(body, 'connection_error', getSupabaseUnavailableMessage());
      const btnRetry = document.createElement('button');
      btnRetry.type = 'button';
      btnRetry.className = 'gothic-btn gothic-btn--primary';
      btnRetry.textContent = 'Reintentar';
      btnRetry.addEventListener('click', async () => {
        await refreshSupabaseState();
        await handleIncomingInvitation(cleanToken);
      });
      actions.appendChild(btnRetry);
      addHomeButton();
      return;
    }

    try {
      const info = await window.SupabaseService.previewCoterieInvitation(cleanToken);
      body.innerHTML = '';
      actions.innerHTML = '';

      const memberCount = typeof info.member_count === 'number' ? info.member_count : null;
      const maxMembers = info.max_members || MAX_MEMBERS;
      const slotsLeft = memberCount !== null ? Math.max(0, maxMembers - memberCount) : null;

      if (info.coterie_name || info.inviter_name || memberCount !== null) {
        const card = document.createElement('div');
        card.className = 'invite-screen-card';

        if (info.coterie_name) {
          const title = document.createElement('h2');
          title.className = 'invite-screen-coterie';
          title.textContent = info.coterie_name;
          card.appendChild(title);
        }

        if (info.inviter_name) {
          const inviter = document.createElement('p');
          inviter.className = 'invite-screen-inviter';
          inviter.textContent = `Invitado por: ${info.inviter_name}`;
          card.appendChild(inviter);
        }

        if (memberCount !== null) {
          const metrics = document.createElement('div');
          metrics.className = 'invite-screen-metrics';

          const statMembers = document.createElement('div');
          statMembers.className = 'invite-stat';
          statMembers.innerHTML = `<span class="invite-stat-label">Integrantes actuales</span><strong class="invite-stat-value">${memberCount}/${maxMembers}</strong>`;

          const statSlots = document.createElement('div');
          statSlots.className = 'invite-stat';
          statSlots.innerHTML = `<span class="invite-stat-label">Espacios disponibles</span><strong class="invite-stat-value">${slotsLeft}</strong>`;

          metrics.append(statMembers, statSlots);
          card.appendChild(metrics);
        }

        if (info.expires_at) {
          const exp = document.createElement('p');
          exp.className = 'invite-screen-expires';
          exp.textContent = `Enlace válido hasta: ${formatDate(info.expires_at)}`;
          card.appendChild(exp);
        }

        body.appendChild(card);
      }

      if (!info.valid) {
        renderInviteErrorBox(
          body,
          info.status || 'invalid',
          info.reason || 'El enlace de invitación no existe o ya no es válido.'
        );

        if (info.already_member && info.coterie_id) {
          const btnOpen = document.createElement('button');
          btnOpen.type = 'button';
          btnOpen.className = 'gothic-btn gothic-btn--primary';
          btnOpen.textContent = 'Abrir Coterie';
          btnOpen.addEventListener('click', async () => {
            clearInviteTokenFromUrl();
            setInviteScreenVisible(false);
            await openCoterie(info.coterie_id);
            goToPage(2);
          });
          actions.appendChild(btnOpen);
        }

        addHomeButton();
        return;
      }

      if (!state.user) {
        const hint = document.createElement('p');
        hint.className = 'form-hint';
        hint.style.textAlign = 'center';
        hint.textContent = 'Inicia sesión o regístrate para aceptar o rechazar esta invitación. Al autenticarte regresarás automáticamente aquí.';
        body.appendChild(hint);

        const btnReg = document.createElement('button');
        btnReg.type = 'button';
        btnReg.className = 'gothic-btn';
        btnReg.textContent = 'Registrarse';
        btnReg.addEventListener('click', () => {
          switchAuthTab('register');
          syncAuthModalUI();
          openModal('modal-auth');
        });

        const btnLogin = document.createElement('button');
        btnLogin.type = 'button';
        btnLogin.className = 'gothic-btn gothic-btn--primary';
        btnLogin.textContent = 'Iniciar sesión';
        btnLogin.addEventListener('click', () => {
          switchAuthTab('login');
          syncAuthModalUI();
          openModal('modal-auth');
        });

        const btnRejectAnon = document.createElement('button');
        btnRejectAnon.type = 'button';
        btnRejectAnon.className = 'gothic-btn';
        btnRejectAnon.textContent = 'RECHAZAR INVITACIÓN';
        btnRejectAnon.addEventListener('click', () => {
          clearInviteTokenFromUrl();
          setInviteScreenVisible(false);
          goToPage(1);
          window.UIComponents.showToast('Invitación rechazada.', 'info');
        });

        actions.append(btnReg, btnLogin, btnRejectAnon);
        return;
      }

      const btnReject = document.createElement('button');
      btnReject.type = 'button';
      btnReject.className = 'gothic-btn';
      btnReject.textContent = 'RECHAZAR INVITACIÓN';
      btnReject.addEventListener('click', () => {
        clearInviteTokenFromUrl();
        setInviteScreenVisible(false);
        goToPage(1);
        window.UIComponents.showToast('Invitación rechazada.', 'info');
      });

      const btnAccept = document.createElement('button');
      btnAccept.type = 'button';
      btnAccept.className = 'gothic-btn gothic-btn--primary';
      btnAccept.textContent = 'ACEPTAR INVITACIÓN';
      btnAccept.addEventListener('click', async () => {
        btnAccept.disabled = true;
        btnAccept.textContent = 'Uniéndose…';
        try {
          const accepted = await window.SupabaseService.acceptCoterieInvitation(cleanToken);
          clearInviteTokenFromUrl();
          setInviteScreenVisible(false);
          await loadWorkspaceData();
          await openCoterie(accepted.coterie_id, false);
          goToPage(2);
          window.UIComponents.showToast(
            `Te uniste a "${accepted.coterie_name}" (${accepted.member_count}/${accepted.max_members || MAX_MEMBERS}).`,
            'ok',
            4500
          );
        } catch (err) {
          btnAccept.disabled = false;
          btnAccept.textContent = 'ACEPTAR INVITACIÓN';
          const msg = err?.message || 'No se pudo aceptar la invitación.';
          window.UIComponents.showToast(msg, 'error', 5000);
          // Revalidar estado actual por si expiró, se revocó o se llenó entre carga y clic
          await handleIncomingInvitation(cleanToken);
        }
      });

      actions.append(btnReject, btnAccept);
    } catch (err) {
      body.innerHTML = '';
      actions.innerHTML = '';
      renderInviteErrorBox(
        body,
        'connection_error',
        `No se pudo verificar la invitación con Supabase: ${err?.message || 'error de red o servidor'}.`
      );
      const btnRetry = document.createElement('button');
      btnRetry.type = 'button';
      btnRetry.className = 'gothic-btn gothic-btn--primary';
      btnRetry.textContent = 'Reintentar';
      btnRetry.addEventListener('click', () => handleIncomingInvitation(cleanToken));
      actions.appendChild(btnRetry);
      addHomeButton();
    }
  }

  /* --------------------------------------------------------------------------
     Exportación / Impresión / Backup JSON
     -------------------------------------------------------------------------- */
  async function exportJsonBackup() {
    if (!state.activeSheet) return;
    try {
      let data = state.activeSheet;
      if (state.mode === 'local') {
        data = await window.LocalStore.exportCoterieWithMedia(state.activeSheet);
      }
      const payload = {
        format: 'vtm-coterie-backup',
        version: 1,
        exported_at: new Date().toISOString(),
        data,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = (data.coterie?.name || 'coterie')
        .toLowerCase()
        .replace(/[^a-z0-9áéíóúñ_-]+/gi, '-')
        .replace(/^-|-$/g, '') || 'coterie';
      a.href = url;
      a.download = `ficha-coterie-${slug}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      window.UIComponents.showToast('Copia de seguridad JSON descargada.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error exportando JSON: ${err.message || err}`, 'error');
    }
  }

  async function dataUrlToFile(dataUrl, baseName) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    return new File([blob], `${baseName}.${ext}`, { type: blob.type || 'image/png' });
  }

  async function importJsonBackup(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawData = parsed?.format === 'vtm-coterie-backup' ? parsed.data : parsed;
      if (!rawData || typeof rawData !== 'object' || !rawData.coterie) {
        throw new Error('El archivo no tiene el formato válido de copia de seguridad de Coterie.');
      }

      const imported = window.SheetSchema.cloneCoterieAsNew(rawData);
      imported.coterie.name = rawData.coterie?.name || 'Coterie importada';

      if (state.mode === 'local') {
        for (const p of imported.domain_photos) {
          if (p.image_url && p.image_url.startsWith('data:')) {
            const saved = await window.LocalStore.saveImage(imported.id, 'domain', p.slot_index, p.image_url);
            p.storage_path = saved.path;
            p.image_url = saved.url;
          }
        }
        for (const k of imported.kindred) {
          if (k.portrait_url && k.portrait_url.startsWith('data:')) {
            const saved = await window.LocalStore.saveImage(imported.id, 'kindred', k.slot_index, k.portrait_url);
            k.portrait_path = saved.path;
            k.portrait_url = saved.url;
          }
        }
      } else if (state.mode === 'supabase' && state.user) {
        for (const p of imported.domain_photos) {
          if (p.image_url && p.image_url.startsWith('data:')) {
            const imgFile = await dataUrlToFile(p.image_url, `domain-${p.slot_index}`);
            const uploaded = await window.SupabaseService.uploadImage(state.user.id, imported.id, 'domain', p.slot_index, imgFile);
            p.storage_path = uploaded.path;
            p.image_url = uploaded.url;
          }
        }
        for (const k of imported.kindred) {
          if (k.portrait_url && k.portrait_url.startsWith('data:')) {
            const imgFile = await dataUrlToFile(k.portrait_url, `kindred-${k.slot_index}`);
            const uploaded = await window.SupabaseService.uploadImage(state.user.id, imported.id, 'kindred', k.slot_index, imgFile);
            k.portrait_path = uploaded.path;
            k.portrait_url = uploaded.url;
          }
        }
      }

      state.activeSheet = imported;
      await flushSave();
      localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, imported.id);
      renderActiveSheet();
      goToPage(2);
      window.UIComponents.showToast('Copia de seguridad importada como nueva ficha.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`No se pudo importar: ${err.message || err}`, 'error', 4800);
    }
  }

  function printOrExportPdf() {
    window.UIComponents.showToast('Preparando las 6 páginas para imprimir / guardar como PDF…', 'info', 2500);
    window.setTimeout(() => window.print(), 180);
  }

  /* --------------------------------------------------------------------------
     Modales y Autenticación
     -------------------------------------------------------------------------- */
  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = false;
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  function setAuthFeedback(message, isError = false) {
    const el = document.getElementById('auth-feedback');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', isError);
  }

  function getSupabaseUnavailableMessage() {
    if (state.supabaseError) {
      return `Servicio de autenticación no disponible: ${state.supabaseError}`;
    }
    return 'No se pudo establecer conexión con el servicio de autenticación.';
  }

  function switchAuthTab(tabName) {
    document.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.authTab === tabName);
    });
    document.querySelectorAll('[data-auth-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.authPanel !== tabName;
    });
    setAuthFeedback('');
  }

  function syncAuthModalUI() {
    const signedInPanel = document.getElementById('auth-signed-in-panel');
    const tabsWrap = document.getElementById('auth-tabs-wrap');

    if (state.user && state.mode === 'supabase') {
      if (signedInPanel) signedInPanel.hidden = false;
      if (tabsWrap) tabsWrap.hidden = true;
      const name = state.user.user_metadata?.display_name || state.user.email?.split('@')[0] || 'Vástago';
      const userNameEl = document.getElementById('auth-user-name');
      const userEmailEl = document.getElementById('auth-user-email');
      const avatarEl = document.getElementById('auth-avatar-initial');
      if (userNameEl) userNameEl.textContent = name;
      if (userEmailEl) userEmailEl.textContent = state.user.email || '';
      if (avatarEl) avatarEl.textContent = name.charAt(0).toUpperCase();
    } else {
      if (signedInPanel) signedInPanel.hidden = true;
      if (tabsWrap) tabsWrap.hidden = false;
      if (state.supabaseError) {
        setAuthFeedback(getSupabaseUnavailableMessage(), true);
      } else {
        setAuthFeedback('');
      }
    }
  }

  async function refreshSupabaseState() {
    const cfg = window.APP_CONFIG.getSupabaseConfig();
    state.supabaseError = null;

    if (!cfg.configured) {
      state.supabaseError = cfg.error || 'Variables de entorno de Supabase no definidas.';
      state.mode = 'local';
      state.session = null;
      state.user = null;
      updateHeaderLabels();
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      state.supabaseError = 'No se pudo cargar la librería cliente de Supabase.';
      state.mode = 'local';
      state.session = null;
      state.user = null;
      updateHeaderLabels();
      return;
    }

    window.SupabaseService.initClient();

    try {
      const session = await window.SupabaseService.getSession();
      state.session = session;
      state.user = session?.user || null;
      state.mode = state.user ? 'supabase' : 'local';

      if (state.authSubscription?.data?.subscription) {
        state.authSubscription.data.subscription.unsubscribe();
      }
      state.authSubscription = window.SupabaseService.onAuthStateChange(async (_event, nextSession) => {
        state.session = nextSession;
        state.user = nextSession?.user || null;
        state.mode = state.user ? 'supabase' : 'local';
        syncAuthModalUI();
        updateHeaderLabels();
        await loadWorkspaceData();
        if (state.user && state.pendingInviteToken) {
          closeModal('modal-auth');
          await handleIncomingInvitation(state.pendingInviteToken);
        }
      });
    } catch (err) {
      console.error('Error conectando con Supabase:', err);
      state.supabaseError = err?.message || 'Error al verificar la conexión con Supabase.';
      state.mode = 'local';
      state.session = null;
      state.user = null;
    }
    updateHeaderLabels();
  }

  /* --------------------------------------------------------------------------
     Eventos globales de interfaz
     -------------------------------------------------------------------------- */
  function bindEvents() {
    // Pestañas y navegación
    document.querySelectorAll('.page-tab').forEach((btn) => {
      btn.addEventListener('click', () => goToPage(Number(btn.dataset.page)));
    });
    document.getElementById('btn-enter-sheet').addEventListener('click', () => goToPage(2));
    document.getElementById('btn-prev-page').addEventListener('click', () => goToPage(state.currentPage - 1));
    document.getElementById('btn-next-page').addEventListener('click', () => goToPage(state.currentPage + 1));

    // Atajos de teclado (Alt+← / Alt+→)
    document.addEventListener('keydown', (e) => {
      if (e.altKey && e.key === 'ArrowRight') goToPage(state.currentPage + 1);
      if (e.altKey && e.key === 'ArrowLeft') goToPage(state.currentPage - 1);
      if (e.key === 'Escape') {
        window.UIComponents.closeLightbox();
        document.getElementById('export-menu').hidden = true;
        document.getElementById('btn-export-menu').setAttribute('aria-expanded', 'false');
        document.querySelectorAll('.modal-overlay').forEach((m) => { m.hidden = true; });
      }
    });

    // Dropdown Archivo
    const exportBtn = document.getElementById('btn-export-menu');
    const exportMenu = document.getElementById('export-menu');
    exportBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = exportMenu.hidden;
      exportMenu.hidden = !willOpen;
      exportBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', () => {
      if (!exportMenu.hidden) {
        exportMenu.hidden = true;
        exportBtn.setAttribute('aria-expanded', 'false');
      }
    });

    document.getElementById('btn-export-pdf').addEventListener('click', printOrExportPdf);
    document.getElementById('btn-print-sheet').addEventListener('click', printOrExportPdf);
    document.getElementById('btn-export-json').addEventListener('click', exportJsonBackup);
    document.getElementById('btn-import-json').addEventListener('click', () => {
      document.getElementById('import-json-input').value = '';
      document.getElementById('import-json-input').click();
    });
    document.getElementById('import-json-input').addEventListener('change', (e) => {
      importJsonBackup(e.target.files?.[0]);
    });

    // Input de imagen compartido
    document.getElementById('shared-image-input').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file && state.pendingImageTarget) {
        processImageFile(state.pendingImageTarget.kind, state.pendingImageTarget.slotIndex, file);
      }
      state.pendingImageTarget = null;
    });

    // Lightbox
    document.getElementById('lightbox-close').addEventListener('click', window.UIComponents.closeLightbox);
    document.getElementById('lightbox').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox') window.UIComponents.closeLightbox();
    });

    // Cerrar modales
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay && overlay.id !== 'modal-confirm') {
          overlay.hidden = true;
        }
      });
    });

    // Botón manual de sincronización / reintentar en el gestor de Coteries
    const syncRetryBtn = document.getElementById('btn-sync-retry');
    if (syncRetryBtn) {
      syncRetryBtn.addEventListener('click', () => {
        if (!state.user) {
          syncAuthModalUI();
          openModal('modal-auth');
          window.UIComponents.showToast('Inicia sesión para sincronizar tus Coteries con Supabase.', 'info');
          return;
        }
        window.SyncEngine?.syncAll({ activeCoterieId: state.activeSheet?.id, reason: 'manual' });
      });
    }

    // Modal Coteries
    document.getElementById('btn-open-coteries').addEventListener('click', async () => {
      renderCoteriesModalList();
      openModal('modal-coteries');
      await refreshAndRenderCoteriesModal();
    });
    document.getElementById('btn-create-coterie').addEventListener('click', createNewCoterie);

    // Resolución de conflicto Realtime (edición simultánea)
    document.getElementById('btn-conflict-load-remote').addEventListener('click', resolveConflictLoadRemote);
    document.getElementById('btn-conflict-keep-mine').addEventListener('click', resolveConflictKeepMine);

    // Modal Invitaciones
    document.getElementById('btn-generate-invite').addEventListener('click', handleGenerateInvitation);
    document.getElementById('btn-regenerate-invite').addEventListener('click', handleGenerateInvitation);
    document.getElementById('btn-copy-invite').addEventListener('click', async () => {
      const url = document.getElementById('invite-generated-url').value;
      if (!url) return;
      try {
        await copyTextToClipboard(url);
        window.UIComponents.showToast('Enlace de invitación copiado al portapapeles.', 'ok');
      } catch (_) {
        window.UIComponents.showToast('No se pudo copiar automáticamente; selecciona el enlace.', 'error');
      }
    });
    document.getElementById('btn-share-invite').addEventListener('click', async () => {
      const url = document.getElementById('invite-generated-url').value;
      if (!url) return;
      if (navigator.share) {
        try {
          await navigator.share({
            title: `Invitación a Coterie: ${state.inviteModalCoterieName}`,
            text: `Únete a la Coterie "${state.inviteModalCoterieName}" en Vampiro: La Mascarada.`,
            url,
          });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      try {
        await copyTextToClipboard(url);
        window.UIComponents.showToast('Enlace copiado para compartir.', 'ok');
      } catch (_) {
        window.UIComponents.showToast('No se pudo compartir ni copiar el enlace.', 'error');
      }
    });
    // (Botón de cierre del antiguo modal eliminado; la pantalla dedicada gestiona sus propios botones)

    // Modal Cuenta
    const openAuthBtn = document.getElementById('btn-open-auth');
    if (openAuthBtn) {
      openAuthBtn.addEventListener('click', () => {
        try {
          syncAuthModalUI();
        } catch (err) {
          console.error('Error actualizando ventana de Cuenta:', err);
        }
        openModal('modal-auth');
      });
    }

    document.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchAuthTab(btn.dataset.authTab));
    });

    // Formularios Auth
    document.getElementById('form-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!window.SupabaseService.isConfigured()) {
        setAuthFeedback(getSupabaseUnavailableMessage(), true);
        return;
      }
      const fd = new FormData(e.target);
      try {
        setAuthFeedback('Iniciando sesión…');
        await window.SupabaseService.signIn(String(fd.get('email')), String(fd.get('password')));
        setAuthFeedback('');
        closeModal('modal-auth');
        window.UIComponents.showToast('Sesión iniciada correctamente.', 'ok');
      } catch (err) {
        setAuthFeedback(err.message || 'No se pudo iniciar sesión.', true);
      }
    });

    document.getElementById('form-register').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!window.SupabaseService.isConfigured()) {
        setAuthFeedback(getSupabaseUnavailableMessage(), true);
        return;
      }
      const fd = new FormData(e.target);
      try {
        setAuthFeedback('Creando cuenta…');
        const res = await window.SupabaseService.signUp(
          String(fd.get('email')),
          String(fd.get('password')),
          String(fd.get('display_name'))
        );
        if (res.session) {
          closeModal('modal-auth');
          window.UIComponents.showToast('Cuenta creada e iniciada.', 'ok');
        } else {
          setAuthFeedback('Cuenta creada. Revisa tu correo para confirmar tu dirección.');
        }
      } catch (err) {
        setAuthFeedback(err.message || 'No se pudo crear la cuenta.', true);
      }
    });

    document.getElementById('form-recover').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!window.SupabaseService.isConfigured()) {
        setAuthFeedback(getSupabaseUnavailableMessage(), true);
        return;
      }
      const fd = new FormData(e.target);
      try {
        await window.SupabaseService.resetPassword(String(fd.get('email')));
        setAuthFeedback('Si el correo existe, recibirás un enlace de recuperación.');
      } catch (err) {
        setAuthFeedback(err.message || 'Error enviando correo de recuperación.', true);
      }
    });

    document.getElementById('btn-sign-out').addEventListener('click', async () => {
      await window.SupabaseService.signOut();
      state.mode = 'local';
      state.session = null;
      state.user = null;
      await loadWorkspaceData();
      closeModal('modal-auth');
      window.UIComponents.showToast('Sesión cerrada.', 'info');
    });

    // Guardado inmediato antes de cerrar pestaña
    window.addEventListener('beforeunload', () => {
      if (state.saveTimer) {
        window.clearTimeout(state.saveTimer);
        flushSave();
      }
    });
    // Permitir abrir el apartado Cuenta y cerrar modales incluso si hay errores previos
    if (state.supabaseError) {
      updateHeaderLabels();
    }
  }

  /* --------------------------------------------------------------------------
     Arranque
     -------------------------------------------------------------------------- */
  async function init() {
    buildDynamicSheetDom();
    bindEvents();
    goToPage(readInitialPageFromHash(), false);

    if (window.SyncEngine) {
      window.SyncEngine.start({
        getUser: () => state.user,
        onStatus: handleSyncStatusEvent,
        onConflict: (coterieId) => {
          if (state.activeSheet?.id === coterieId) {
            state.hasRemoteConflict = true;
            showConflictBanner(true);
            setSaveState('error', 'Conflicto detectado');
          }
        },
        onRemoteUpdated: (remoteSheet) => {
          if (state.activeSheet?.id === remoteSheet.id && !state.hasUnsavedLocalChanges && !state.hasRemoteConflict) {
            state.activeSheet = remoteSheet;
            renderActiveSheet();
          }
        },
      });
    }

    await refreshSupabaseState();
    await loadWorkspaceData();
    const incomingToken = extractInviteTokenFromUrl();
    if (incomingToken !== null) {
      await handleIncomingInvitation(incomingToken);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
