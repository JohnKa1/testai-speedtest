/**
 * Gerenciador único de folha de foco (focus sheet) modal.
 * Garante no máximo uma folha ativa por vez, bloqueio de rolagem,
 * armadilha de foco (Tab / Shift+Tab), navegação "Voltar" e fechamento por Esc.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

/**
 * Resolve uma referência opcional para um elemento DOM.
 *
 * @param {HTMLElement | string | (() => HTMLElement | null) | null | undefined} target
 * @param {HTMLElement | null | undefined} scopeEl
 * @param {Document | undefined} doc
 * @returns {HTMLElement | null}
 */
function resolveElement(target, scopeEl, doc) {
  if (!target) return null;
  if (typeof target === 'function') {
    return target() || null;
  }
  if (typeof target === 'string') {
    return (
      scopeEl?.querySelector?.(target) ||
      doc?.getElementById?.(target.replace(/^#/, '')) ||
      null
    );
  }
  return target;
}

/**
 * Verifica se um elemento é visível e apto a receber foco dentro da folha.
 *
 * @param {any} el
 * @param {any} panelEl
 * @param {Window | undefined} win
 * @returns {boolean}
 */
function isFocusableVisible(el, panelEl, win) {
  if (!el || el.disabled) return false;
  if (el.getAttribute?.('disabled') !== null && el.getAttribute?.('disabled') !== undefined) {
    return false;
  }
  if (el.getAttribute?.('aria-hidden') === 'true') return false;
  if (el.hidden) return false;

  let cur = el;
  while (cur && cur !== panelEl) {
    if (cur.classList?.contains?.('hidden') || cur.hidden) return false;
    const computed = win?.getComputedStyle?.(cur);
    if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) {
      return false;
    }
    cur = cur.parentElement || null;
  }
  return true;
}

/**
 * Coleta descendentes focáveis visíveis e habilitados de `panelEl`.
 *
 * @param {any} panelEl
 * @param {Window | undefined} win
 * @returns {HTMLElement[]}
 */
function getFocusableElements(panelEl, win) {
  if (!panelEl || typeof panelEl.querySelectorAll !== 'function') return [];
  const rawList = Array.from(panelEl.querySelectorAll(FOCUSABLE_SELECTOR) || []);
  return rawList.filter((el) => isFocusableVisible(el, panelEl, win));
}

/**
 * Move o foco para um elemento sem rolar a página quando suportado.
 *
 * @param {any} el
 */
function focusElement(el) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

/**
 * Cria um controlador único de folhas de foco modais.
 *
 * @param {{
 *   backdropEl?: HTMLElement | null,
 *   doc?: Document,
 *   win?: Window,
 *   bodyClass?: string,
 *   openClass?: string,
 *   closingClass?: string,
 *   exitDurationMs?: number
 * }} [config]
 */
export function createSheetManager(config = {}) {
  const {
    backdropEl = null,
    doc = globalThis.document,
    win = globalThis.window,
    bodyClass = 'is-sheet-open',
    openClass = 'is-open',
    closingClass = 'is-closing',
    exitDurationMs = 160
  } = config;

  /**
   * @typedef {{
   *   id: string,
   *   panelEl: HTMLElement | null,
   *   triggerEl: HTMLElement | null,
   *   initialFocusEl: HTMLElement | string | (() => HTMLElement | null) | null,
   *   backBtnEl: HTMLElement | null,
   *   deferFocusOnOpen: boolean,
   *   onOpen: ((ctx: { id: string, fromSheet: string | null }) => void) | null,
   *   onClose: ((ctx: { id: string, reason: string, nextId?: string | null }) => void) | null,
   *   onEscape: ((event: KeyboardEvent | any) => boolean) | null,
   *   closeTimerId: ReturnType<typeof setTimeout> | null,
   *   focusFrameId: number | null
   * }} SheetEntry
   */

  /** @type {Map<string, SheetEntry>} */
  const sheets = new Map();

  /** @type {string | null} */
  let activeId = null;
  /** @type {string | null} */
  let parentId = null;
  /** @type {HTMLElement | null} */
  let rootTriggerEl = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let backdropTimerId = null;

  const prefersMotion = () =>
    Boolean(win?.matchMedia?.('(prefers-reduced-motion: no-preference)')?.matches);

  const clearPanelFocusFrame = (/** @type {SheetEntry | undefined} */ entry) => {
    if (entry && entry.focusFrameId !== null && entry.focusFrameId !== undefined) {
      win?.cancelAnimationFrame?.(entry.focusFrameId);
      entry.focusFrameId = null;
    }
  };

  const clearPanelTimer = (/** @type {SheetEntry | undefined} */ entry) => {
    clearPanelFocusFrame(entry);
    if (entry && entry.closeTimerId !== null) {
      clearTimeout(entry.closeTimerId);
      entry.closeTimerId = null;
    }
  };

  const clearBackdropTimer = () => {
    if (backdropTimerId !== null) {
      clearTimeout(backdropTimerId);
      backdropTimerId = null;
    }
  };

  const syncAriaExpanded = (/** @type {string | null} */ openSheetId) => {
    for (const [id, entry] of sheets.entries()) {
      entry.triggerEl?.setAttribute?.('aria-expanded', id === openSheetId ? 'true' : 'false');
    }
  };

  const hidePanelImmediately = (/** @type {SheetEntry} */ entry) => {
    clearPanelTimer(entry);
    entry.panelEl?.classList?.remove?.(openClass);
    entry.panelEl?.classList?.remove?.(closingClass);
    entry.panelEl?.classList?.remove?.('is-viewport-anchored');
    entry.panelEl?.classList?.add?.('hidden');
    entry.backBtnEl?.classList?.add?.('hidden');
  };

  const showBackdrop = () => {
    if (!backdropEl) return;
    clearBackdropTimer();
    backdropEl.classList?.remove?.(closingClass);
    backdropEl.classList?.remove?.('hidden');
    backdropEl.classList?.add?.(openClass);
  };

  const hideBackdrop = (animate) => {
    if (!backdropEl) return;
    clearBackdropTimer();
    backdropEl.classList?.remove?.(openClass);

    if (animate && exitDurationMs > 0) {
      backdropEl.classList?.add?.(closingClass);
      backdropTimerId = setTimeout(() => {
        backdropTimerId = null;
        if (activeId !== null) return;
        backdropEl.classList?.remove?.(closingClass);
        backdropEl.classList?.add?.('hidden');
      }, exitDurationMs);
      return;
    }

    backdropEl.classList?.remove?.(closingClass);
    backdropEl.classList?.add?.('hidden');
  };

  const focusSheetOnOpen = (/** @type {SheetEntry} */ entry) => {
    const panelEl = entry.panelEl;
    if (!panelEl) return;

    const explicit = resolveElement(entry.initialFocusEl, panelEl, doc);
    if (explicit && isFocusableVisible(explicit, panelEl, win)) {
      focusElement(explicit);
      return;
    }

    const focusables = getFocusableElements(panelEl, win);
    if (focusables.length > 0) {
      focusElement(focusables[0]);
      return;
    }

    if (typeof panelEl.tabIndex !== 'number' || panelEl.tabIndex < 0) {
      panelEl.tabIndex = -1;
    }
    focusElement(panelEl);
  };

  /**
   * Registra uma folha de foco no gerenciador único.
   *
   * @param {string} id
   * @param {{
   *   panelEl?: HTMLElement | null,
   *   triggerEl?: HTMLElement | null,
   *   initialFocusEl?: HTMLElement | string | (() => HTMLElement | null) | null,
   *   backBtnEl?: HTMLElement | null,
   *   deferFocusOnOpen?: boolean,
   *   onOpen?: ((ctx: { id: string, fromSheet: string | null }) => void) | null,
   *   onClose?: ((ctx: { id: string, reason: string, nextId?: string | null }) => void) | null,
   *   onEscape?: ((event: KeyboardEvent | any) => boolean) | null
   * }} [options]
   */
  const registerSheet = (id, options = {}) => {
    if (!id) return;
    const existing = sheets.get(id);
    if (existing) clearPanelTimer(existing);

    const panelEl = options.panelEl || null;
    if (panelEl) {
      panelEl.setAttribute?.('role', 'dialog');
      panelEl.setAttribute?.('aria-modal', 'true');
    }
    options.backBtnEl?.classList?.add?.('hidden');

    sheets.set(id, {
      id,
      panelEl,
      triggerEl: options.triggerEl || null,
      initialFocusEl: options.initialFocusEl || null,
      backBtnEl: options.backBtnEl || null,
      deferFocusOnOpen: Boolean(options.deferFocusOnOpen),
      onOpen: typeof options.onOpen === 'function' ? options.onOpen : null,
      onClose: typeof options.onClose === 'function' ? options.onClose : null,
      onEscape: typeof options.onEscape === 'function' ? options.onEscape : null,
      closeTimerId: null,
      focusFrameId: null
    });
  };

  /**
   * Abre uma folha registrada, garantindo no máximo uma folha aberta.
   *
   * @param {string} id
   * @param {{
   *   forceOpen?: boolean,
   *   triggerEl?: HTMLElement | null,
   *   fromSheet?: string | null,
   *   preserveRootTrigger?: boolean
   * }} [options]
   * @returns {boolean}
   */
  const open = (
    id,
    { forceOpen = false, triggerEl = null, fromSheet = null, preserveRootTrigger = false } = {}
  ) => {
    const entry = sheets.get(id);
    if (!entry) return false;

    if (activeId === id && !forceOpen) {
      close({ restoreFocus: true });
      return false;
    }

    const prevId = activeId;
    const prevEntry = prevId ? sheets.get(prevId) : undefined;

    if (preserveRootTrigger && rootTriggerEl) {
      // Mantém o gatilho raiz original durante navegação "Voltar".
    } else if (fromSheet) {
      const parentEntry = sheets.get(fromSheet);
      rootTriggerEl =
        rootTriggerEl ||
        parentEntry?.triggerEl ||
        triggerEl ||
        entry.triggerEl ||
        /** @type {HTMLElement | null} */ (doc?.activeElement || null);
    } else {
      rootTriggerEl =
        triggerEl ||
        entry.triggerEl ||
        /** @type {HTMLElement | null} */ (doc?.activeElement || null);
    }

    parentId = fromSheet && sheets.has(fromSheet) && fromSheet !== id ? fromSheet : null;

    // Garante fechamento imediato de qualquer outra folha (inclusive alguma em saída animada).
    for (const [otherId, otherEntry] of sheets.entries()) {
      if (otherId !== id) {
        hidePanelImmediately(otherEntry);
      }
    }
    if (prevEntry && prevId !== id) {
      prevEntry.onClose?.({ id: prevId, reason: 'switch', nextId: id });
    }

    clearPanelTimer(entry);
    activeId = id;

    if (entry.panelEl) {
      entry.panelEl.setAttribute?.('role', 'dialog');
      entry.panelEl.setAttribute?.('aria-modal', 'true');
      entry.panelEl.classList?.remove?.(closingClass);
      entry.panelEl.classList?.remove?.('hidden');
      entry.panelEl.classList?.add?.('is-viewport-anchored');
      entry.panelEl.classList?.add?.(openClass);
    }

    if (entry.backBtnEl) {
      entry.backBtnEl.classList?.toggle?.('hidden', !parentId);
    }

    showBackdrop();
    doc?.body?.classList?.add?.(bodyClass);
    syncAriaExpanded(id);

    entry.onOpen?.({ id, fromSheet: parentId });
    if (entry.deferFocusOnOpen && typeof win?.requestAnimationFrame === 'function') {
      clearPanelFocusFrame(entry);
      entry.focusFrameId = win.requestAnimationFrame(() => {
        entry.focusFrameId = null;
        if (activeId !== id) return;
        focusSheetOnOpen(entry);
      });
    } else {
      focusSheetOnOpen(entry);
    }
    return true;
  };

  /**
   * Fecha a folha ativa.
   *
   * @param {{ restoreFocus?: boolean, reason?: string }} [options]
   * @returns {boolean}
   */
  const close = ({ restoreFocus = true, reason = 'close' } = {}) => {
    const closingId = activeId;
    if (!closingId) return false;

    const entry = sheets.get(closingId);
    const restoreTarget = restoreFocus ? rootTriggerEl : null;

    activeId = null;
    parentId = null;
    rootTriggerEl = null;

    syncAriaExpanded(null);
    doc?.body?.classList?.remove?.(bodyClass);

    const animate = prefersMotion();
    if (entry) {
      clearPanelTimer(entry);
      entry.panelEl?.classList?.remove?.(openClass);

      if (animate && exitDurationMs > 0) {
        entry.panelEl?.classList?.add?.(closingClass);
        entry.closeTimerId = setTimeout(() => {
          entry.closeTimerId = null;
          if (activeId === closingId) return;
          hidePanelImmediately(entry);
        }, exitDurationMs);
      } else {
        hidePanelImmediately(entry);
      }

      entry.onClose?.({ id: closingId, reason });
    }

    hideBackdrop(animate);

    if (restoreTarget) {
      focusElement(restoreTarget);
    }
    return true;
  };

  /**
   * Retorna à folha anterior quando aberta via `fromSheet`.
   *
   * @returns {boolean}
   */
  const goBack = () => {
    if (!activeId || !parentId || !sheets.has(parentId)) return false;
    const targetId = parentId;
    return open(targetId, {
      forceOpen: true,
      fromSheet: null,
      preserveRootTrigger: true
    });
  };

  /**
   * Indica se alguma folha está aberta no momento.
   *
   * @returns {boolean}
   */
  const isOpen = () => activeId !== null;

  /**
   * Retorna o identificador da folha ativa ou `null`.
   *
   * @returns {string | null}
   */
  const getActiveId = () => activeId;

  /**
   * Trata tecla Escape quando uma folha está aberta.
   *
   * @param {KeyboardEvent | any} event
   * @returns {boolean}
   */
  const handleEscape = (event) => {
    if (!isOpen()) return false;
    if (event?.defaultPrevented) return true;
    const entry = activeId ? sheets.get(activeId) : undefined;
    if (entry?.onEscape && entry.onEscape(event) === true) {
      event?.preventDefault?.();
      return true;
    }
    event?.preventDefault?.();
    close({ restoreFocus: true, reason: 'escape' });
    return true;
  };

  /**
   * Trata navegação por teclado (Escape e armadilha Tab/Shift+Tab) na folha ativa.
   *
   * @param {KeyboardEvent | any} event
   * @returns {boolean}
   */
  const handleKeyDown = (event) => {
    if (!isOpen()) return false;
    const key = event?.key;
    if (key === 'Escape') {
      return handleEscape(event);
    }
    if (key !== 'Tab') return false;

    const entry = activeId ? sheets.get(activeId) : undefined;
    const panelEl = entry?.panelEl;
    if (!panelEl) return false;

    const focusables = getFocusableElements(panelEl, win);
    if (focusables.length === 0) {
      event?.preventDefault?.();
      if (typeof panelEl.tabIndex !== 'number' || panelEl.tabIndex < 0) {
        panelEl.tabIndex = -1;
      }
      focusElement(panelEl);
      return true;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = /** @type {HTMLElement | null} */ (doc?.activeElement || null);
    const isInside = current ? Boolean(panelEl.contains?.(current)) : false;

    if (event?.shiftKey) {
      if (!isInside || current === first || current === panelEl) {
        event?.preventDefault?.();
        focusElement(last);
        return true;
      }
      return false;
    }

    if (!isInside || current === last) {
      event?.preventDefault?.();
      focusElement(first);
      return true;
    }

    return false;
  };

  /**
   * Limpa timers e estado do gerenciador.
   */
  const destroy = () => {
    clearBackdropTimer();
    for (const entry of sheets.values()) {
      hidePanelImmediately(entry);
    }
    if (backdropEl) {
      backdropEl.classList?.remove?.(openClass);
      backdropEl.classList?.remove?.(closingClass);
      backdropEl.classList?.add?.('hidden');
    }
    activeId = null;
    parentId = null;
    rootTriggerEl = null;
    syncAriaExpanded(null);
    doc?.body?.classList?.remove?.(bodyClass);
    sheets.clear();
  };

  return {
    registerSheet,
    open,
    close,
    goBack,
    isOpen,
    getActiveId,
    handleKeyDown,
    handleEscape,
    destroy
  };
}
