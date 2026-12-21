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

  const state = {
    currentPage: 1,
    mode: 'local', // 'local' | 'supabase'
    session: null,
    user: null,
    supabaseError: null,
    authSubscription: null,
    coteriesMeta: [],
    activeSheet: null,
    saveTimer: null,
    isSaving: false,
    lastLocalSaveAt: 0,
    remoteRefreshTimer: null,
    pendingImageTarget: null, // { kind: 'domain' | 'kindred', slotIndex }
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
      if (storageNote) storageNote.textContent = 'Almacenamiento activo: Supabase (PostgreSQL + Storage + Realtime)';
    } else if (state.supabaseError) {
      modeBanner.hidden = false;
      modeBannerText.textContent = `Conexión con Supabase no disponible: ${state.supabaseError} Se mantiene el guardado local en IndexedDB.`;
      authLabel.textContent = 'Cuenta';
      if (storageNote) storageNote.textContent = 'Almacenamiento activo: Local (IndexedDB)';
    } else {
      modeBanner.hidden = true;
      modeBannerText.textContent = '';
      authLabel.textContent = window.SupabaseService.isConfigured() ? 'Iniciar sesión' : 'Cuenta';
      if (storageNote) storageNote.textContent = 'Almacenamiento activo: Local (IndexedDB)';
    }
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

    scheduleSave();
  }

  function scheduleSave(immediate = false) {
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
    if (!state.activeSheet || state.isSaving) return;
    state.isSaving = true;
    state.lastLocalSaveAt = Date.now();

    try {
      if (state.mode === 'supabase' && state.user) {
        const saved = await window.SupabaseService.saveCoterieFull(state.activeSheet, state.user.id);
        state.activeSheet.updated_at = saved.updated_at;
        setSaveState('saved', 'Guardado en la nube');
      } else {
        const saved = await window.LocalStore.saveCoterie(state.activeSheet);
        state.activeSheet.updated_at = saved.updated_at;
        setSaveState('saved', 'Guardado (local)');
      }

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
    } catch (err) {
      console.error('Error al guardar la ficha:', err);
      setSaveState('error', 'Error al guardar');
      window.UIComponents.showToast(`No se pudo guardar: ${err.message || err}`, 'error', 4500);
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

    setSaveState('saving', 'Subiendo imagen…');
    try {
      let result;
      const prevPath = kind === 'domain'
        ? state.activeSheet.domain_photos[slotIndex - 1].storage_path
        : state.activeSheet.kindred[slotIndex - 1].portrait_path;

      if (state.mode === 'supabase' && state.user) {
        result = await window.SupabaseService.uploadImage(state.user.id, state.activeSheet.id, kind, slotIndex, file);
        if (prevPath && prevPath !== result.path) {
          window.SupabaseService.removeStorageObject(prevPath).catch(() => {});
        }
      } else {
        result = await window.LocalStore.saveImage(state.activeSheet.id, kind, slotIndex, file);
      }

      if (kind === 'domain') {
        const photo = state.activeSheet.domain_photos[slotIndex - 1];
        photo.storage_path = result.path;
        photo.image_url = result.url;
        const frame = document.querySelector(`.crop-frame[data-media-kind="domain"][data-slot-index="${slotIndex}"]`);
        window.UIComponents.updateCropFrameImage(frame, result.url, photo.caption || `Foto de dominio ${slotIndex}`);
      } else {
        const kindred = state.activeSheet.kindred[slotIndex - 1];
        kindred.portrait_path = result.path;
        kindred.portrait_url = result.url;
        const frame = document.querySelector(`.crop-frame[data-media-kind="kindred"][data-slot-index="${slotIndex}"]`);
        window.UIComponents.updateCropFrameImage(frame, result.url, kindred.name || `Vástago ${slotIndex}`);
      }

      await flushSave();
      window.UIComponents.showToast('Imagen guardada correctamente.', 'ok');
    } catch (err) {
      console.error('Error subiendo imagen:', err);
      setSaveState('error', 'Error de imagen');
      window.UIComponents.showToast(`No se pudo subir la imagen: ${err.message || err}`, 'error', 4500);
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
      if (kind === 'domain') {
        const p = state.activeSheet.domain_photos[slotIndex - 1];
        if (state.mode === 'supabase' && p.storage_path) {
          await window.SupabaseService.removeStorageObject(p.storage_path);
        } else {
          await window.LocalStore.deleteImage(state.activeSheet.id, 'domain', slotIndex);
        }
        p.storage_path = null;
        p.image_url = null;
      } else {
        const k = state.activeSheet.kindred[slotIndex - 1];
        if (state.mode === 'supabase' && k.portrait_path) {
          await window.SupabaseService.removeStorageObject(k.portrait_path);
        } else {
          await window.LocalStore.deleteImage(state.activeSheet.id, 'kindred', slotIndex);
        }
        k.portrait_path = null;
        k.portrait_url = null;
      }
      renderActiveSheet();
      await flushSave();
      window.UIComponents.showToast('Imagen eliminada.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al eliminar imagen: ${err.message || err}`, 'error');
    }
  }

  /* --------------------------------------------------------------------------
     Carga y administración de múltiples Coteries
     -------------------------------------------------------------------------- */
  async function loadWorkspaceData() {
    try {
      if (state.mode === 'supabase' && state.user) {
        state.coteriesMeta = await window.SupabaseService.listCoteries();
      } else {
        state.coteriesMeta = await window.LocalStore.listCoteries();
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
      setSaveState('saved', state.mode === 'supabase' ? 'Guardado en la nube' : 'Guardado (local)');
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
    let loaded = null;
    if (state.mode === 'supabase' && state.user) {
      loaded = await window.SupabaseService.getCoterieFull(coterieId);
    } else {
      loaded = await window.LocalStore.getCoterie(coterieId);
    }
    if (!loaded) {
      throw new Error('No se encontró la ficha solicitada.');
    }
    state.activeSheet = loaded;
    localStorage.setItem(window.APP_CONFIG.ACTIVE_COTERIE_PREF_KEY, loaded.id);
    renderActiveSheet();

    if (state.mode === 'supabase' && state.user) {
      window.SupabaseService.subscribeToCoterie(loaded.id, handleRealtimeEvent);
    }

    if (showToastMsg) {
      window.UIComponents.showToast(`Ficha abierta: ${loaded.coterie.name || 'Coterie sin nombre'}`, 'ok');
    }
  }

  function handleRealtimeEvent() {
    // Evitar sobrescribir mientras el usuario acaba de guardar localmente
    if (state.isSaving || Date.now() - state.lastLocalSaveAt < 1800) return;
    if (state.remoteRefreshTimer) window.clearTimeout(state.remoteRefreshTimer);
    state.remoteRefreshTimer = window.setTimeout(async () => {
      if (!state.activeSheet || state.mode !== 'supabase') return;
      try {
        const refreshed = await window.SupabaseService.getCoterieFull(state.activeSheet.id);
        if (refreshed) {
          state.activeSheet = refreshed;
          renderActiveSheet();
          setSaveState('saved', 'Sincronizado');
        }
      } catch (err) {
        console.warn('Error en sincronización Realtime:', err);
      }
    }, 550);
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
    const ok = await window.UIComponents.showConfirm(
      'Eliminar ficha de Coterie',
      `¿Seguro que deseas eliminar permanentemente "${label}"? Esta acción no se puede deshacer.`,
      'Eliminar'
    );
    if (!ok) return;

    try {
      if (state.mode === 'supabase' && state.user) {
        await window.SupabaseService.deleteCoterie(coterieId);
      } else {
        await window.LocalStore.deleteCoterie(coterieId);
      }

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

      renderCoteriesModalList();
      window.UIComponents.showToast('Ficha eliminada.', 'ok');
    } catch (err) {
      window.UIComponents.showToast(`Error al eliminar: ${err.message || err}`, 'error');
    }
  }

  function renderCoteriesModalList() {
    const container = document.getElementById('coteries-list');
    container.innerHTML = '';

    if (state.coteriesMeta.length === 0) {
      container.innerHTML = '<p class="modal-subtitle">Aún no hay fichas guardadas.</p>';
      return;
    }

    state.coteriesMeta.forEach((meta) => {
      const item = document.createElement('div');
      const isCurrent = state.activeSheet?.id === meta.id;
      item.className = `coterie-list-item ${isCurrent ? 'is-current' : ''}`;

      const info = document.createElement('div');
      info.className = 'coterie-item-info';

      const name = document.createElement('p');
      name.className = 'coterie-item-name';
      name.textContent = meta.coterie?.name?.trim() || 'Coterie sin nombre';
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

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'gothic-btn gothic-btn--danger';
      btnDel.textContent = 'Eliminar';
      btnDel.addEventListener('click', () => deleteCoterieById(meta.id));

      actions.append(btnDup, btnDel);
      item.append(info, actions);
      container.appendChild(item);
    });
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

    // Modal Coteries
    document.getElementById('btn-open-coteries').addEventListener('click', () => {
      renderCoteriesModalList();
      openModal('modal-coteries');
    });
    document.getElementById('btn-create-coterie').addEventListener('click', createNewCoterie);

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
    await refreshSupabaseState();
    await loadWorkspaceData();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
