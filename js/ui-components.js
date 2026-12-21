/* ============================================================================
   COMPONENTES DE INTERFAZ REUTILIZABLES
   - Indicador visual de 5 círculos (0–5 puntos)
   - Marcos de fotografía / retrato con marcas de esquina tipo imprenta
   - Notificaciones toast, confirmación modal y lightbox
   ============================================================================ */

(function () {
  function showToast(message, type = 'info', duration = 3200) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type === 'ok' ? 'toast--ok' : type === 'error' ? 'toast--error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    window.setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      window.setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function showConfirm(title, message, okLabel = 'Confirmar') {
    const modal = document.getElementById('modal-confirm');
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const okBtn = document.getElementById('btn-confirm-ok');
    const cancelBtn = document.getElementById('btn-confirm-cancel');

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okLabel;
    modal.hidden = false;

    return new Promise((resolve) => {
      function cleanup(result) {
        modal.hidden = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onEsc);
        resolve(result);
      }
      function onOk() { cleanup(true); }
      function onCancel() { cleanup(false); }
      function onBackdrop(e) { if (e.target === modal) cleanup(false); }
      function onEsc(e) { if (e.key === 'Escape') cleanup(false); }

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onEsc);
    });
  }

  function openLightbox(src, caption = '') {
    const box = document.getElementById('lightbox');
    const img = document.getElementById('lightbox-img');
    const cap = document.getElementById('lightbox-caption');
    if (!src) return;
    img.src = src;
    img.alt = caption || 'Imagen ampliada';
    cap.textContent = caption || '';
    cap.hidden = !caption;
    box.hidden = false;
  }

  function closeLightbox() {
    const box = document.getElementById('lightbox');
    const img = document.getElementById('lightbox-img');
    box.hidden = true;
    img.src = '';
  }

  function buildRatingBox(bindPath, labelText, onChange) {
    const box = document.createElement('div');
    box.className = 'rating-box';
    box.dataset.ratingBind = bindPath;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', labelText || 'Nivel (0 a 5)');

    for (let i = 1; i <= 5; i++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'rating-dot';
      dot.dataset.value = String(i);
      dot.setAttribute('aria-label', `${labelText || 'Nivel'}: ${i}`);
      dot.setAttribute('aria-pressed', 'false');
      dot.addEventListener('click', () => {
        const current = Number(box.dataset.value || 0);
        const next = current === i ? i - 1 : i;
        updateRatingBox(box, next);
        if (typeof onChange === 'function') onChange(bindPath, next);
      });
      box.appendChild(dot);
    }
    return box;
  }

  function updateRatingBox(box, value) {
    const clamped = window.SheetSchema.clampLevel(value);
    box.dataset.value = String(clamped);
    const dots = box.querySelectorAll('.rating-dot');
    dots.forEach((dot) => {
      const v = Number(dot.dataset.value);
      const filled = v <= clamped;
      dot.classList.toggle('is-filled', filled);
      dot.setAttribute('aria-pressed', filled ? 'true' : 'false');
    });
  }

  function hydrateExistingRatingBoxes(root, onChange) {
    root.querySelectorAll('.rating-box[data-rating-bind]').forEach((box) => {
      if (box.children.length > 0) return;
      const bindPath = box.dataset.ratingBind;
      const labelText = box.dataset.label || 'Nivel';
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', labelText);
      for (let i = 1; i <= 5; i++) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'rating-dot';
        dot.dataset.value = String(i);
        dot.setAttribute('aria-label', `${labelText}: ${i}`);
        dot.setAttribute('aria-pressed', 'false');
        dot.addEventListener('click', () => {
          const current = Number(box.dataset.value || 0);
          const next = current === i ? i - 1 : i;
          updateRatingBox(box, next);
          if (typeof onChange === 'function') onChange(bindPath, next);
        });
        box.appendChild(dot);
      }
    });
  }

  function createCropFrame({ kind, slotIndex, emptyLabel, extraClass = '', onPick, onZoom, onRemove, onDropFile }) {
    const frame = document.createElement('div');
    frame.className = `crop-frame ${extraClass}`.trim();
    frame.dataset.mediaKind = kind;
    frame.dataset.slotIndex = String(slotIndex);
    frame.setAttribute('tabindex', '0');
    frame.setAttribute('role', 'button');
    frame.setAttribute('aria-label', emptyLabel || 'Espacio de imagen');

    const corners = document.createElement('span');
    corners.className = 'crop-frame-corners';
    corners.setAttribute('aria-hidden', 'true');
    frame.appendChild(corners);

    const img = document.createElement('img');
    img.alt = emptyLabel || 'Imagen';
    img.hidden = true;
    frame.appendChild(img);

    const empty = document.createElement('div');
    empty.className = 'crop-empty-prompt no-print';
    empty.innerHTML = `
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="1"/>
        <circle cx="8.5" cy="9.5" r="1.6"/>
        <path d="m21 16-5-5-6 6-2-2-5 5"/>
      </svg>
      <span>${emptyLabel || 'Subir imagen'}</span>
    `;
    frame.appendChild(empty);

    const actions = document.createElement('div');
    actions.className = 'crop-actions no-print';

    const btnZoom = document.createElement('button');
    btnZoom.type = 'button';
    btnZoom.className = 'crop-action-btn';
    btnZoom.textContent = 'Ampliar';
    btnZoom.addEventListener('click', (e) => {
      e.stopPropagation();
      onZoom(kind, slotIndex);
    });

    const btnReplace = document.createElement('button');
    btnReplace.type = 'button';
    btnReplace.className = 'crop-action-btn';
    btnReplace.textContent = 'Reemplazar';
    btnReplace.addEventListener('click', (e) => {
      e.stopPropagation();
      onPick(kind, slotIndex);
    });

    const btnRemove = document.createElement('button');
    btnRemove.type = 'button';
    btnRemove.className = 'crop-action-btn crop-action-btn--danger';
    btnRemove.textContent = 'Eliminar';
    btnRemove.addEventListener('click', (e) => {
      e.stopPropagation();
      onRemove(kind, slotIndex);
    });

    actions.append(btnZoom, btnReplace, btnRemove);
    actions.hidden = true;
    frame.appendChild(actions);

    frame.addEventListener('click', () => {
      if (!img.hidden && img.getAttribute('src')) {
        onZoom(kind, slotIndex);
      } else {
        onPick(kind, slotIndex);
      }
    });

    frame.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        frame.click();
      }
    });

    // Drag & drop
    frame.addEventListener('dragover', (e) => {
      e.preventDefault();
      frame.classList.add('is-dragover');
    });
    frame.addEventListener('dragleave', () => frame.classList.remove('is-dragover'));
    frame.addEventListener('drop', (e) => {
      e.preventDefault();
      frame.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith('image/')) {
        onDropFile(kind, slotIndex, file);
      }
    });

    return frame;
  }

  function updateCropFrameImage(frame, url, altText = '') {
    if (!frame) return;
    const img = frame.querySelector('img');
    const empty = frame.querySelector('.crop-empty-prompt');
    const actions = frame.querySelector('.crop-actions');

    if (url) {
      img.src = url;
      img.alt = altText || 'Imagen';
      img.hidden = false;
      empty.hidden = true;
      actions.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      empty.hidden = false;
      actions.hidden = true;
    }
  }

  window.UIComponents = {
    showToast,
    showConfirm,
    openLightbox,
    closeLightbox,
    buildRatingBox,
    updateRatingBox,
    hydrateExistingRatingBoxes,
    createCropFrame,
    updateCropFrameImage,
  };
})();
