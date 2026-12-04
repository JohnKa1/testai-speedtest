/**
 * Diálogo focado de seleção e busca de modelo de aparelho, construído sobre sheet.js.
 * Mantém desacoplamento estrito da grade de marcas e do painel de resultado.
 */

import { clearElement, createEl } from '../utils/formatters.js';
import { buildGoogleSearchUrl } from '../utils/google-search.js';

/**
 * @typedef {{
 *   id: string,
 *   displayLabel: string,
 *   placeholderText: string,
 *   searchBrand: string
 * }} DeviceBrandDialogMeta
 */

/**
 * Cria o controlador isolado da folha modal `#deviceModelSheet`.
 *
 * @param {{
 *   sheetManager?: any,
 *   sheetId?: string,
 *   getSuggestions?: (brandId: string, rawInput: string, limit?: number) => Array<{ model: string }>,
 *   onSubmit?: (rawQuery: string, options?: { brandId?: string | null }) => Promise<any> | any,
 *   onClose?: ((ctx: { reason: string, brandId: string | null }) => void) | null,
 *   win?: Window,
 *   doc?: Document,
 *   suggestionDebounceMs?: number
 * }} [config]
 */
export function createDeviceModelDialog(config = {}) {
  const {
    sheetManager = null,
    sheetId = 'device-model',
    getSuggestions = null,
    onSubmit = null,
    onClose = null,
    win = typeof globalThis.window !== 'undefined' ? globalThis.window : undefined,
    doc = typeof globalThis.document !== 'undefined' ? globalThis.document : undefined,
    suggestionDebounceMs
  } = config;

  const effectiveDebounceMs =
    typeof suggestionDebounceMs === 'number'
      ? Math.max(0, suggestionDebounceMs)
      : typeof win?.requestAnimationFrame === 'function'
        ? 90
        : 0;

  /** @type {DeviceBrandDialogMeta | null} */
  let activeBrandMeta = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let suggestionTimerId = null;
  /** @type {HTMLElement | null} */
  let fallbackTriggerEl = null;
  let fallbackIsOpen = false;
  let viewportListening = false;
  /** @type {number | null} */
  let viewportFrameId = null;
  /** @type {number | null} */
  let preMeasuredVvHeight = null;
  let sheetRegistered = false;

  const getEl = (id) => doc?.getElementById?.(id) || null;

  const supportsDomBubbling = (el) =>
    typeof HTMLElement === 'function' && el instanceof HTMLElement;

  const clearSuggestionTimer = () => {
    if (suggestionTimerId !== null) {
      clearTimeout(suggestionTimerId);
      suggestionTimerId = null;
    }
  };

  const cancelViewportFrame = () => {
    if (viewportFrameId !== null) {
      win?.cancelAnimationFrame?.(viewportFrameId);
      viewportFrameId = null;
    }
  };

  const applyViewportHeightValue = (vvHeight) => {
    const sheetEl = getEl('deviceModelSheet');
    if (!sheetEl?.style || typeof vvHeight !== 'number' || !Number.isFinite(vvHeight)) return;
    const avail = Math.max(260, Math.round(vvHeight - 24));
    sheetEl.style.setProperty?.('--vv-height', `${avail}px`);
  };

  const syncVisualViewport = () => {
    const vv = win?.visualViewport;
    if (!vv || typeof vv.height !== 'number') return;
    applyViewportHeightValue(vv.height);
  };

  const scheduleVisualViewportSync = () => {
    if (typeof win?.requestAnimationFrame !== 'function') {
      syncVisualViewport();
      return;
    }
    cancelViewportFrame();
    viewportFrameId = win.requestAnimationFrame(() => {
      viewportFrameId = null;
      syncVisualViewport();
    });
  };

  const attachViewportListeners = () => {
    const vv = win?.visualViewport;
    if (!vv || viewportListening) return;
    viewportListening = true;
    if (preMeasuredVvHeight !== null) {
      applyViewportHeightValue(preMeasuredVvHeight);
      preMeasuredVvHeight = null;
    } else {
      scheduleVisualViewportSync();
    }
    vv.addEventListener?.('resize', scheduleVisualViewportSync);
    vv.addEventListener?.('scroll', scheduleVisualViewportSync);
  };

  const detachViewportListeners = () => {
    cancelViewportFrame();
    preMeasuredVvHeight = null;
    const vv = win?.visualViewport;
    if (vv && viewportListening) {
      vv.removeEventListener?.('resize', scheduleVisualViewportSync);
      vv.removeEventListener?.('scroll', scheduleVisualViewportSync);
    }
    viewportListening = false;
    const sheetEl = getEl('deviceModelSheet');
    sheetEl?.style?.removeProperty?.('--vv-height');
  };

  const showFeedback = (tone, text) => {
    const el = getEl('deviceFeedback');
    if (!el) return;
    el.className = `device-feedback tone-${tone}`;
    clearElement(el);
    el.textContent = text;
    el.classList?.remove?.('hidden');
  };

  const hideFeedback = () => {
    const el = getEl('deviceFeedback');
    if (el) el.classList?.add?.('hidden');
    const linkEl = getEl('deviceGoogleLink');
    if (linkEl) linkEl.classList?.remove?.('is-secondary-action');
  };

  const syncGoogleFallbackLink = (rawModel = '', { highlightAsAction = false } = {}) => {
    const linkEl = /** @type {HTMLAnchorElement | null} */ (getEl('deviceGoogleLink'));
    const searchBrand = activeBrandMeta ? activeBrandMeta.searchBrand : '';
    const url = buildGoogleSearchUrl(searchBrand, rawModel);

    if (!linkEl) return url;

    if (linkEl.dataset && !linkEl.dataset.guardBound) {
      linkEl.dataset.guardBound = 'true';
      linkEl.addEventListener?.('click', (ev) => {
        if (linkEl.getAttribute?.('aria-disabled') === 'true' || !linkEl.getAttribute?.('href')) {
          ev?.preventDefault?.();
        }
      });
    }

    if (!url) {
      linkEl.removeAttribute?.('href');
      linkEl.setAttribute?.('aria-disabled', 'true');
      linkEl.classList?.remove?.('is-secondary-action');
      return null;
    }

    linkEl.setAttribute?.('href', url);
    linkEl.setAttribute?.('aria-disabled', 'false');
    linkEl.classList?.toggle?.('is-secondary-action', Boolean(highlightAsAction));
    return url;
  };

  const clearSuggestions = () => {
    clearSuggestionTimer();
    const box = getEl('deviceSuggestionsBox');
    const container = getEl('deviceLiveSuggestions');
    if (box) box.classList?.add?.('hidden');
    if (container) clearElement(container);
  };

  const closeSuggestionsIfOpen = (ev = null) => {
    const box = getEl('deviceSuggestionsBox');
    const wasOpen = Boolean(box && !box.classList?.contains?.('hidden'));
    if (!wasOpen) return false;
    clearSuggestions();
    ev?.preventDefault?.();
    const input = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
    if (input && typeof input.focus === 'function') {
      input.focus();
    }
    return true;
  };

  const handleEscapeKey = (ev) => {
    if (!ev || ev.key !== 'Escape') return false;
    if (closeSuggestionsIfOpen(ev)) {
      ev.stopPropagation?.();
      return true;
    }
    return false;
  };

  const submitQuery = (rawQuery) => {
    clearSuggestionTimer();
    if (typeof onSubmit === 'function') {
      return onSubmit(rawQuery, { brandId: activeBrandMeta?.id || null });
    }
    return undefined;
  };

  const selectSuggestionChip = (btn, container) => {
    const model = btn?.dataset?.model || btn?.textContent || '';
    if (!model) return;
    container?.querySelectorAll?.('.chip-btn.is-active')?.forEach((el) => {
      el.classList?.remove?.('is-active');
    });
    btn.classList?.add?.('is-active');
    const input = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
    if (input) {
      input.value = model;
    }
    submitQuery(model);
  };

  const renderLiveSuggestions = (rawInput = '') => {
    const box = getEl('deviceSuggestionsBox');
    const container = getEl('deviceLiveSuggestions');
    const titleEl = getEl('deviceSuggestionsTitle');
    if (!box || !container || typeof getSuggestions !== 'function') return;

    const brandId = activeBrandMeta?.id;
    const trimmed = String(rawInput || '').trim();
    if (!brandId || !trimmed) {
      box.classList?.add?.('hidden');
      clearElement(container);
      return;
    }

    const suggestions = getSuggestions(brandId, trimmed, 10);
    clearElement(container);

    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      box.classList?.add?.('hidden');
      return;
    }

    if (titleEl) {
      titleEl.textContent = 'Modelos correspondentes:';
    }

    const useDelegation = supportsDomBubbling(container);
    if (useDelegation && container.dataset && !container.dataset.delegatedBound) {
      container.dataset.delegatedBound = 'true';
      container.addEventListener?.('keydown', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        if (targetEl?.closest?.('.suggestion-chip')) {
          handleEscapeKey(ev);
        }
      });
      container.addEventListener?.('click', (ev) => {
        const targetEl = /** @type {Element | null} */ (ev?.target || null);
        const chipBtn = /** @type {HTMLElement | null} */ (
          targetEl?.closest?.('.suggestion-chip') || null
        );
        if (!chipBtn) return;
        ev?.stopPropagation?.();
        selectSuggestionChip(chipBtn, container);
      });
    }

    const frag =
      typeof doc?.createDocumentFragment === 'function' ? doc.createDocumentFragment() : null;
    const targetParent = frag || container;

    suggestions.forEach((item) => {
      const btn = /** @type {HTMLButtonElement} */ (createEl('button', 'chip-btn suggestion-chip', item.model));
      btn.type = 'button';
      btn.setAttribute?.('role', 'option');
      if (btn.dataset) {
        btn.dataset.model = item.model;
      }

      if (!useDelegation) {
        btn.addEventListener?.('keydown', handleEscapeKey);
        btn.addEventListener?.('click', (ev) => {
          ev?.stopPropagation?.();
          selectSuggestionChip(btn, container);
        });
      }

      targetParent.appendChild(btn);
    });

    if (frag) {
      container.appendChild(frag);
    }

    box.classList?.remove?.('hidden');
  };

  const bindDialogInteractions = () => {
    const inputEl = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
    if (inputEl && (!inputEl.dataset || !inputEl.dataset.dialogLiveBound)) {
      if (inputEl.dataset) inputEl.dataset.dialogLiveBound = 'true';
      inputEl.addEventListener?.('input', () => {
        const currentValue = inputEl.value || '';
        syncGoogleFallbackLink(currentValue, { highlightAsAction: false });
        clearSuggestionTimer();
        if (effectiveDebounceMs > 0) {
          const snapshotValue = currentValue;
          suggestionTimerId = setTimeout(() => {
            suggestionTimerId = null;
            renderLiveSuggestions(snapshotValue);
          }, effectiveDebounceMs);
        } else {
          renderLiveSuggestions(currentValue);
        }
      });
      inputEl.addEventListener?.('keydown', (ev) => {
        if (ev?.key === 'Escape') {
          const handled = handleEscapeKey(ev);
          if (!handled && !sheetManager && isOpen()) {
            ev.preventDefault?.();
            close({ restoreFocus: true, reason: 'escape' });
          }
        }
      });
    }

    const formEl = getEl('deviceSearchForm');
    if (formEl && (!formEl.dataset || !formEl.dataset.dialogSubmitBound)) {
      if (formEl.dataset) formEl.dataset.dialogSubmitBound = 'true';
      formEl.addEventListener?.('submit', (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        const queryEl = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
        submitQuery(queryEl?.value || '');
      });
    }

    const suggestionsBox = getEl('deviceSuggestionsBox');
    if (suggestionsBox && (!suggestionsBox.dataset || !suggestionsBox.dataset.dialogEscBound)) {
      if (suggestionsBox.dataset) suggestionsBox.dataset.dialogEscBound = 'true';
      suggestionsBox.addEventListener?.('keydown', handleEscapeKey);
    }

    const closeBtn = getEl('closeDeviceModelSheetBtn');
    if (closeBtn && (!closeBtn.dataset || !closeBtn.dataset.dialogCloseBound)) {
      if (closeBtn.dataset) closeBtn.dataset.dialogCloseBound = 'true';
      closeBtn.addEventListener?.('click', (ev) => {
        ev?.stopPropagation?.();
        close({ restoreFocus: true, reason: 'close-button' });
      });
    }
  };

  const ensureRegistered = () => {
    bindDialogInteractions();
    syncGoogleFallbackLink('', { highlightAsAction: false });
    if (!sheetManager || sheetRegistered) return;
    const sheetEl = getEl('deviceModelSheet');
    if (!sheetEl) return;

    sheetRegistered = true;
    sheetManager.registerSheet(sheetId, {
      panelEl: sheetEl,
      deferFocusOnOpen: true,
      initialFocusEl: () => getEl('deviceQueryInput') || getEl('closeDeviceModelSheetBtn'),
      onOpen: () => {
        attachViewportListeners();
      },
      onClose: ({ reason }) => {
        detachViewportListeners();
        clearSuggestionTimer();
        onClose?.({ reason, brandId: activeBrandMeta?.id || null });
      },
      onEscape: (ev) => handleEscapeKey(ev)
    });
  };

  /**
   * Atualiza o conteúdo da folha para a marca informada sem obrigatoriamente abri-la.
   *
   * @param {DeviceBrandDialogMeta} brandMeta
   * @param {{ preserveInput?: boolean }} [options]
   */
  const prepareBrand = (brandMeta, { preserveInput = false } = {}) => {
    if (!brandMeta) return;
    ensureRegistered();
    activeBrandMeta = brandMeta;
    clearSuggestionTimer();

    const step2 = getEl('deviceModelStep');
    if (step2) {
      step2.classList?.remove?.('hidden');
    }

    const sheetTitleEl = getEl('deviceModelSheetTitle');
    if (sheetTitleEl) {
      sheetTitleEl.textContent = `Modelo — ${brandMeta.displayLabel}`;
    }

    const sheetSubtitleEl = getEl('deviceModelSheetSubtitle');
    if (sheetSubtitleEl) {
      sheetSubtitleEl.textContent = `Digite ou escolha um modelo de ${brandMeta.displayLabel} (2015–2026)`;
    }

    const labelEl = getEl('deviceQueryLabel');
    if (labelEl) {
      labelEl.textContent = `Modelo da ${brandMeta.displayLabel}`;
    }

    const inputEl = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
    const searchBtn = /** @type {HTMLButtonElement | null} */ (getEl('deviceSearchBtn'));

    if (inputEl) {
      inputEl.disabled = false;
      inputEl.placeholder = brandMeta.placeholderText;
      if (!preserveInput) {
        inputEl.value = '';
      }
    }

    if (searchBtn) {
      searchBtn.disabled = false;
      searchBtn.textContent = 'Consultar';
    }

    hideFeedback();
    if (!preserveInput) {
      clearSuggestions();
      syncGoogleFallbackLink('', { highlightAsAction: false });
    } else {
      const currentVal = inputEl ? inputEl.value : '';
      renderLiveSuggestions(currentVal);
      syncGoogleFallbackLink(currentVal, { highlightAsAction: false });
    }
  };

  /**
   * Abre a folha modal de modelo para a marca ativa.
   *
   * @param {DeviceBrandDialogMeta} brandMeta
   * @param {{ triggerEl?: HTMLElement | null, preserveInput?: boolean, focusInput?: boolean }} [options]
   */
  const openForBrand = (
    brandMeta,
    { triggerEl = null, preserveInput = false, focusInput = true } = {}
  ) => {
    // Mede VisualViewport antes das mutações DOM de prepareBrand/open para evitar ForcedReflow
    const vv = win?.visualViewport;
    preMeasuredVvHeight = vv && typeof vv.height === 'number' ? vv.height : null;

    prepareBrand(brandMeta, { preserveInput });

    if (sheetManager) {
      const opened = sheetManager.open(sheetId, { forceOpen: true, triggerEl });
      if (!opened) {
        preMeasuredVvHeight = null;
      }
      return opened;
    }

    const sheetEl = getEl('deviceModelSheet');
    fallbackTriggerEl = triggerEl || null;
    fallbackIsOpen = true;
    sheetEl?.classList?.remove?.('hidden');
    attachViewportListeners();

    if (focusInput) {
      const inputEl = /** @type {HTMLInputElement | null} */ (getEl('deviceQueryInput'));
      if (inputEl && typeof inputEl.focus === 'function') {
        inputEl.focus();
      }
    }
    return true;
  };

  const close = ({ restoreFocus = true, reason = 'close' } = {}) => {
    clearSuggestionTimer();
    if (sheetManager) {
      if (sheetManager.getActiveId?.() === sheetId) {
        return sheetManager.close({ restoreFocus, reason });
      }
      return false;
    }

    if (!fallbackIsOpen) return false;
    fallbackIsOpen = false;
    detachViewportListeners();
    const sheetEl = getEl('deviceModelSheet');
    sheetEl?.classList?.add?.('hidden');
    onClose?.({ reason, brandId: activeBrandMeta?.id || null });
    if (restoreFocus && fallbackTriggerEl && typeof fallbackTriggerEl.focus === 'function') {
      fallbackTriggerEl.focus();
    }
    fallbackTriggerEl = null;
    return true;
  };

  const setBusy = (isBusy, rawQuery = '') => {
    const trimmed = String(rawQuery || '').trim();
    const btn = /** @type {HTMLButtonElement | null} */ (getEl('deviceSearchBtn'));
    if (btn) {
      btn.disabled = Boolean(isBusy);
      btn.textContent = isBusy ? 'Consultando...' : 'Consultar';
    }
    if (isBusy && trimmed) {
      syncGoogleFallbackLink(trimmed, { highlightAsAction: false });
      showFeedback('info', `Consultando especificações de "${trimmed}"...`);
    }
  };

  const applyLookupOutcome = (lookup, rawQuery = '') => {
    const trimmed = String(rawQuery || '').trim();
    if (!lookup || lookup.status === 'aborted') {
      return;
    }

    setBusy(false, trimmed);

    if (lookup.status === 'found' && lookup.device) {
      hideFeedback();
      syncGoogleFallbackLink(trimmed, { highlightAsAction: false });
      clearSuggestions();
      close({ restoreFocus: false, reason: 'model-found' });
      return;
    }

    if (lookup.status === 'empty' || !trimmed) {
      syncGoogleFallbackLink('', { highlightAsAction: false });
      showFeedback('warning', lookup.message || 'Informe o modelo do aparelho.');
      return;
    }

    syncGoogleFallbackLink(trimmed, { highlightAsAction: true });

    if (lookup.status === 'error') {
      showFeedback('danger', 'Não foi possível consultar agora.');
      return;
    }

    showFeedback('warning', `Não encontramos “${trimmed}” nas fontes consultadas.`);
  };

  const isOpen = () =>
    sheetManager ? sheetManager.getActiveId?.() === sheetId : fallbackIsOpen;

  const destroy = () => {
    clearSuggestionTimer();
    detachViewportListeners();
    fallbackIsOpen = false;
    fallbackTriggerEl = null;
  };

  // Vincula interações iniciais caso o DOM já esteja pronto no momento da criação
  ensureRegistered();

  return {
    prepareBrand,
    openForBrand,
    close,
    setBusy,
    applyLookupOutcome,
    isOpen,
    destroy
  };
}
