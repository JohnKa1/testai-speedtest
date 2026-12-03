import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSheetManager } from '../src/ui/sheet.js';
import { createRouteServerController } from '../src/ui/route-server-view.js';
import { setRunningControls } from '../src/ui/telemetry-view.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readUtf8(...segments) {
  return fs.readFileSync(path.join(ROOT_DIR, ...segments), 'utf8');
}

function listJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsFiles(full));
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Cria um ambiente DOM mínimo e determinístico para testar focus sheets e armadilha de Tab.
 *
 * @param {{ reducedMotion?: boolean }} [opts]
 */
function createSheetDomEnv({ reducedMotion = true } = {}) {
  const elementsById = new Map();
  const docListeners = new Map();

  let activeElement = null;

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) {
            set.delete(c);
            return false;
          }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return Boolean(force);
      },
      toArray: () => [...set]
    };
  }

  function createEl(tagName, id = '', classes = []) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];

    const el = {
      tagName: tagName.toUpperCase(),
      id,
      disabled: false,
      hidden: false,
      tabIndex: tagName.toLowerCase() === 'button' || tagName.toLowerCase() === 'input' ? 0 : -1,
      textContent: '',
      value: '',
      dataset: {},
      parentElement: null,
      children,
      classList: makeClassList(classes),
      get className() {
        return el.classList.toArray().join(' ');
      },
      set className(val) {
        const next = String(val || '')
          .split(/\s+/)
          .filter(Boolean);
        el.classList = makeClassList(next);
      },
      setAttribute(name, val) {
        attrs.set(name, String(val));
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      appendChild(child) {
        child.parentElement = el;
        children.push(child);
        return child;
      },
      contains(node) {
        if (!node) return false;
        if (node === el) return true;
        return children.some((c) => c.contains(node));
      },
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
      querySelectorAll(selector) {
        const result = [];
        const tokens = selector
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        const matchesToken = (node, token) => {
          if (token.startsWith('.')) {
            return node.classList.contains(token.slice(1));
          }
          if (token.startsWith('#')) {
            return node.id === token.slice(1);
          }
          if (token === 'a[href]') {
            return node.tagName === 'A' && node.getAttribute('href') !== null;
          }
          if (token === 'button:not([disabled])') {
            return node.tagName === 'BUTTON' && !node.disabled;
          }
          if (token === 'input:not([disabled])') {
            return node.tagName === 'INPUT' && !node.disabled;
          }
          if (token === 'select:not([disabled])') {
            return node.tagName === 'SELECT' && !node.disabled;
          }
          if (token === 'textarea:not([disabled])') {
            return node.tagName === 'TEXTAREA' && !node.disabled;
          }
          if (token === '[tabindex]:not([tabindex="-1"])') {
            const raw = node.getAttribute('tabindex');
            return raw !== null && raw !== '-1';
          }
          return false;
        };

        const walk = (node) => {
          for (const child of node.children) {
            if (tokens.some((tok) => matchesToken(child, tok))) {
              result.push(child);
            }
            walk(child);
          }
        };
        walk(el);
        return result;
      },
      focus() {
        activeElement = el;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, extra = {}) {
        let defaultPrevented = false;
        const event = {
          type,
          target: el,
          currentTarget: el,
          get defaultPrevented() {
            return defaultPrevented;
          },
          preventDefault() {
            defaultPrevented = true;
          },
          stopPropagation() {},
          ...extra
        };
        for (const fn of listeners.get(type) || []) {
          fn(event);
        }
        return event;
      }
    };

    if (id) elementsById.set(id, el);
    return el;
  }

  const body = createEl('body');
  const doc = {
    body,
    get activeElement() {
      return activeElement;
    },
    set activeElement(el) {
      activeElement = el;
    },
    getElementById: (id) => elementsById.get(id) || null,
    querySelectorAll: () => [],
    createElement: (tag) => createEl(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchKeyDown({ key, shiftKey = false, target = null } = {}) {
      let defaultPrevented = false;
      const event = {
        key,
        shiftKey,
        target,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        }
      };
      for (const fn of docListeners.get('keydown') || []) {
        fn(event);
      }
      return event;
    }
  };

  const win = {
    matchMedia: (query) => ({
      matches:
        query === '(prefers-reduced-motion: no-preference)' ? !reducedMotion : false
    })
  };

  return { createEl, doc, win, body, elementsById };
}

function buildRoutePopoverHarness(env) {
  const { createEl } = env;
  const bar = createEl('div', 'routeStatusBar');
  const routeBtn = createEl('button', 'routeOriginBadge');
  const ipBtn = createEl('button', 'userIpBadge');
  const detailsBtn = createEl('button', 'connectionDetailsTrigger');
  bar.appendChild(routeBtn);
  bar.appendChild(ipBtn);
  bar.appendChild(detailsBtn);

  // Sheet: details
  const detailsPopover = createEl('div', 'connectionDetailsPopover', ['route-popover', 'hidden']);
  detailsPopover.setAttribute('aria-labelledby', 'detailsPopoverTitle');
  const closeDetailsBtn = createEl('button', 'closeConnectionDetailsPopoverBtn', ['route-close-btn']);
  const openServerFromPopoverBtn = createEl('button', 'openServerFromPopoverBtn');
  const openIpFromPopoverBtn = createEl('button', 'openIpFromPopoverBtn');
  detailsPopover.appendChild(closeDetailsBtn);
  detailsPopover.appendChild(openServerFromPopoverBtn);
  detailsPopover.appendChild(openIpFromPopoverBtn);

  // Sheet: server
  const serverPopover = createEl('div', 'serverSelectorPopover', ['route-popover', 'hidden']);
  serverPopover.setAttribute('aria-labelledby', 'serverPopoverTitle');
  const backFromServerBtn = createEl('button', 'backFromServerSheetBtn', ['sheet-back-btn', 'hidden']);
  const autoDetectBtn = createEl('button', 'autoDetectServersBtn', ['route-scan-btn']);
  const autoBtnLabel = createEl('span', '');
  autoBtnLabel.className = 'btn-label';
  autoDetectBtn.appendChild(autoBtnLabel);
  const closeServerBtn = createEl('button', 'closeServerPopoverBtn', ['route-close-btn']);
  const customInput = createEl('input', 'customServerInput');
  const customSubmitBtn = createEl('button', 'customServerBtn');
  const autoSelectBtn = createEl('button', 'autoSelectServerBtn');
  const serverList = createEl('ul', 'serverList');
  serverPopover.appendChild(backFromServerBtn);
  serverPopover.appendChild(autoDetectBtn);
  serverPopover.appendChild(closeServerBtn);
  serverPopover.appendChild(customInput);
  serverPopover.appendChild(customSubmitBtn);
  serverPopover.appendChild(autoSelectBtn);
  serverPopover.appendChild(serverList);

  // Sheet: ip
  const ipPopover = createEl('div', 'ipIdentityPopover', ['route-popover', 'hidden']);
  ipPopover.setAttribute('aria-labelledby', 'ipPopoverTitle');
  const backFromIpBtn = createEl('button', 'backFromIpSheetBtn', ['sheet-back-btn', 'hidden']);
  const ipRefreshBtn = createEl('button', 'ipRefreshBtn', ['route-scan-btn']);
  const closeIpBtn = createEl('button', 'closeIpPopoverBtn', ['route-close-btn']);
  const ipCopyBtn = createEl('button', 'ipCopyBtn');
  ipPopover.appendChild(backFromIpBtn);
  ipPopover.appendChild(ipRefreshBtn);
  ipPopover.appendChild(closeIpBtn);
  ipPopover.appendChild(ipCopyBtn);

  const backdrop = createEl('div', 'routePopoverBackdrop', ['route-popover-backdrop', 'hidden']);

  for (const id of [
    'serverRegionLabel',
    'autoBestServerMeta',
    'customServerFeedback',
    'userIpText',
    'userIpDot',
    'ipAddressValue',
    'ipIspValue',
    'ipLocationValue',
    'connPopoverRoute',
    'connPopoverPing',
    'connPopoverIp'
  ]) {
    createEl('span', id);
  }

  bar.appendChild(detailsPopover);
  bar.appendChild(serverPopover);
  bar.appendChild(ipPopover);
  bar.appendChild(backdrop);

  return {
    routeBtn,
    ipBtn,
    detailsBtn,
    detailsPopover,
    closeDetailsBtn,
    openServerFromPopoverBtn,
    openIpFromPopoverBtn,
    serverPopover,
    backFromServerBtn,
    closeServerBtn,
    customInput,
    autoSelectBtn,
    ipPopover,
    backFromIpBtn,
    closeIpBtn,
    ipCopyBtn,
    backdrop
  };
}

describe('P3 Folha de foco única (src/ui/sheet.js) + Achado #3', () => {
  it('1. abre/fecha details, server e ip como folha única modal com backdrop, scroll lock e atributos ARIA', () => {
    const env = createSheetDomEnv({ reducedMotion: true });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = /** @type {any} */ (env.doc);
    globalThis.window = /** @type {any} */ (env.win);

    try {
      const ui = buildRoutePopoverHarness(env);
      const controller = createRouteServerController({
        getState: () => ({
          servers: [
            {
              id: 'cf',
              name: 'Cloudflare',
              shortName: 'Cloudflare',
              provider: 'Cloudflare',
              protocol: 'cloudflare',
              routeType: 'off-net-fallback',
              pingMs: 14,
              reachable: true,
              tone: 'warning'
            }
          ],
          selectedServerId: 'cf',
          selectionMode: 'auto',
          clientNetwork: { ip: '203.0.113.42', city: 'São Paulo', country: 'BR' },
          ipShareMode: 'masked'
        }),
        isRunning: () => false,
        onSelectAuto() {},
        onSelectServer() {},
        onRescanServers: async () => {},
        onAddCustomServer: async () => ({ ok: false }),
        onRemoveCustomServer() {},
        onRefreshIp: async () => {},
        onChangeIpShareMode() {}
      });

      for (const [key, trigger, panel, closeBtn, expectedLabelledBy] of [
        ['details', ui.detailsBtn, ui.detailsPopover, ui.closeDetailsBtn, 'detailsPopoverTitle'],
        ['server', ui.routeBtn, ui.serverPopover, ui.closeServerBtn, 'serverPopoverTitle'],
        ['ip', ui.ipBtn, ui.ipPopover, ui.closeIpBtn, 'ipPopoverTitle']
      ]) {
        trigger.focus();
        trigger.dispatch('click');

        assert.equal(controller.isOpen(), true, `${key}: folha deve estar aberta`);
        assert.equal(panel.classList.contains('hidden'), false, `${key}: painel visível`);
        assert.equal(panel.classList.contains('is-open'), true, `${key}: .is-open aplicado`);
        assert.equal(panel.classList.contains('is-viewport-anchored'), true);
        assert.equal(ui.backdrop.classList.contains('hidden'), false, `${key}: backdrop visível`);
        assert.equal(env.body.classList.contains('is-sheet-open'), true, `${key}: scroll lock ativo`);
        assert.equal(panel.getAttribute('role'), 'dialog');
        assert.equal(panel.getAttribute('aria-modal'), 'true');
        assert.equal(panel.getAttribute('aria-labelledby'), expectedLabelledBy);
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(env.doc.activeElement, closeBtn, `${key}: foco movido para dentro do diálogo`);

        closeBtn.dispatch('click');
        assert.equal(controller.isOpen(), false, `${key}: folha fechada`);
        assert.equal(panel.classList.contains('hidden'), true);
        assert.equal(ui.backdrop.classList.contains('hidden'), true);
        assert.equal(env.body.classList.contains('is-sheet-open'), false);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(env.doc.activeElement, trigger, `${key}: foco restaurado ao gatilho`);
      }
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('2. garante folha única sem empilhamento e navegação "Voltar" (details -> server -> goBack -> details)', () => {
    const env = createSheetDomEnv({ reducedMotion: true });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = /** @type {any} */ (env.doc);
    globalThis.window = /** @type {any} */ (env.win);

    try {
      const ui = buildRoutePopoverHarness(env);
      const controller = createRouteServerController({
        getState: () => ({
          servers: [],
          selectedServerId: null,
          selectionMode: 'auto',
          clientNetwork: { ip: '203.0.113.42', city: 'São Paulo', country: 'BR' },
          ipShareMode: 'masked'
        }),
        isRunning: () => false,
        onSelectAuto() {},
        onSelectServer() {},
        onRescanServers: async () => {},
        onAddCustomServer: async () => ({ ok: false }),
        onRemoveCustomServer() {},
        onRefreshIp: async () => {},
        onChangeIpShareMode() {}
      });

      const mgr = controller.getSheetManager();

      // 1) Abre details a partir do botão da barra
      ui.detailsBtn.focus();
      ui.detailsBtn.dispatch('click');
      assert.equal(mgr.getActiveId(), 'details');

      // 2) Navega de details -> server (sem empilhar dois painéis visíveis)
      ui.openServerFromPopoverBtn.dispatch('click');
      assert.equal(mgr.getActiveId(), 'server');
      assert.equal(ui.detailsPopover.classList.contains('hidden'), true);
      assert.equal(ui.serverPopover.classList.contains('hidden'), false);
      assert.equal(ui.backFromServerBtn.classList.contains('hidden'), false);
      assert.equal(env.body.classList.contains('is-sheet-open'), true);

      // 3) Clica em "Voltar" -> retorna para details sem botão Voltar, mantendo scroll lock e backdrop
      ui.backFromServerBtn.dispatch('click');
      assert.equal(mgr.getActiveId(), 'details');
      assert.equal(ui.detailsPopover.classList.contains('hidden'), false);
      assert.equal(ui.serverPopover.classList.contains('hidden'), true);
      assert.equal(ui.backFromServerBtn.classList.contains('hidden'), true);
      assert.equal(ui.backdrop.classList.contains('hidden'), false);
      assert.equal(env.body.classList.contains('is-sheet-open'), true);

      // 4) Fecha details -> foco volta ao gatilho raiz (#connectionDetailsTrigger)
      ui.closeDetailsBtn.dispatch('click');
      assert.equal(mgr.isOpen(), false);
      assert.equal(env.doc.activeElement, ui.detailsBtn);

      // 5) Também valida: abrir details -> ip -> fechar direto no X do ip restaura foco para #connectionDetailsTrigger
      ui.detailsBtn.dispatch('click');
      ui.openIpFromPopoverBtn.dispatch('click');
      assert.equal(mgr.getActiveId(), 'ip');
      assert.equal(ui.backFromIpBtn.classList.contains('hidden'), false);
      ui.closeIpBtn.dispatch('click');
      assert.equal(mgr.isOpen(), false);
      assert.equal(env.doc.activeElement, ui.detailsBtn);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('3. armadilha Tab/Shift+Tab dentro da folha e precedência do Escape sem cancelar medição ativa', () => {
    const env = createSheetDomEnv({ reducedMotion: true });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = /** @type {any} */ (env.doc);
    globalThis.window = /** @type {any} */ (env.win);

    try {
      const ui = buildRoutePopoverHarness(env);
      const controller = createRouteServerController({
        getState: () => ({
          servers: [],
          selectedServerId: null,
          selectionMode: 'auto',
          clientNetwork: { ip: '203.0.113.42', city: 'São Paulo', country: 'BR' },
          ipShareMode: 'masked'
        }),
        isRunning: () => false,
        onSelectAuto() {},
        onSelectServer() {},
        onRescanServers: async () => {},
        onAddCustomServer: async () => ({ ok: false }),
        onRemoveCustomServer() {},
        onRefreshIp: async () => {},
        onChangeIpShareMode() {}
      });

      // Simula listener global de main.js registrado ANTES do listener da folha
      let cancelledRunCount = 0;
      let runIsActive = true;
      const runEscapeHandler = (e) => {
        if (e.defaultPrevented || controller.isOpen()) return;
        if (e.key === 'Escape' && runIsActive) {
          cancelledRunCount += 1;
        }
      };

      // Abre folha IP (backFromIpBtn oculto, então primeiro focável é ipRefreshBtn e último é ipCopyBtn)
      ui.ipBtn.focus();
      ui.ipBtn.dispatch('click');
      assert.equal(env.doc.activeElement, ui.closeIpBtn);

      // Shift+Tab no primeiro focável visível (ipRefreshBtn) cicla para o último (ipCopyBtn)
      const firstVisible = env.doc.getElementById('ipRefreshBtn');
      firstVisible.focus();
      const shiftTabEvt = env.doc.dispatchKeyDown({ key: 'Tab', shiftKey: true });
      assert.equal(shiftTabEvt.defaultPrevented, true);
      assert.equal(env.doc.activeElement, ui.ipCopyBtn);

      // Tab no último focável visível (ipCopyBtn) cicla para o primeiro (ipRefreshBtn)
      const tabEvt = env.doc.dispatchKeyDown({ key: 'Tab', shiftKey: false });
      assert.equal(tabEvt.defaultPrevented, true);
      assert.equal(env.doc.activeElement, firstVisible);

      // Escape com folha aberta: main.js NÃO cancela o teste; folha fecha e restaura foco
      const escWhileOpen = {
        key: 'Escape',
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        }
      };
      runEscapeHandler(escWhileOpen);
      assert.equal(cancelledRunCount, 0, 'Escape com sheet aberto não pode cancelar medição');

      const escDocEvt = env.doc.dispatchKeyDown({ key: 'Escape' });
      assert.equal(escDocEvt.defaultPrevented, true);
      assert.equal(controller.isOpen(), false);
      assert.equal(env.doc.activeElement, ui.ipBtn);

      // Escape com folha fechada: agora cancela o teste ativo
      runEscapeHandler({
        key: 'Escape',
        defaultPrevented: false,
        preventDefault() {}
      });
      assert.equal(cancelledRunCount, 1);

      // setRunningControls(true) limpa estado de todas as folhas e scroll lock
      ui.ipBtn.dispatch('click');
      assert.equal(env.body.classList.contains('is-sheet-open'), true);
      setRunningControls(true);
      assert.equal(ui.ipPopover.classList.contains('hidden'), true);
      assert.equal(ui.ipPopover.classList.contains('is-open'), false);
      assert.equal(ui.backdrop.classList.contains('hidden'), true);
      assert.equal(env.body.classList.contains('is-sheet-open'), false);
      assert.equal(ui.ipBtn.getAttribute('aria-expanded'), 'false');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('4. respeita prefers-reduced-motion: reduce (0ms sem timer) vs no-preference (is-closing + timer 160ms)', () => {
    // 4a. Reduced motion: fecha sincronamente sem usar setTimeout
    {
      const env = createSheetDomEnv({ reducedMotion: true });
      const panel = env.createEl('div', 'sheetA', ['hidden']);
      const trigger = env.createEl('button', 'triggerA');
      const closeBtn = env.createEl('button', 'closeA');
      panel.appendChild(closeBtn);
      const backdrop = env.createEl('div', 'backdropA', ['hidden']);

      const mgr = createSheetManager({
        backdropEl: backdrop,
        doc: /** @type {any} */ (env.doc),
        win: /** @type {any} */ (env.win),
        exitDurationMs: 160
      });
      mgr.registerSheet('a', { panelEl: panel, triggerEl: trigger, initialFocusEl: closeBtn });

      const prevSetTimeout = globalThis.setTimeout;
      let timerCalls = 0;
      globalThis.setTimeout = /** @type {any} */ ((fn, ms) => {
        timerCalls += 1;
        return prevSetTimeout(fn, ms);
      });

      try {
        mgr.open('a');
        assert.equal(panel.classList.contains('hidden'), false);
        mgr.close({ restoreFocus: true });
        assert.equal(timerCalls, 0, 'Em reduced-motion, não deve agendar timer de saída');
        assert.equal(panel.classList.contains('hidden'), true);
        assert.equal(panel.classList.contains('is-closing'), false);
        assert.equal(backdrop.classList.contains('hidden'), true);
      } finally {
        globalThis.setTimeout = prevSetTimeout;
        mgr.destroy();
      }
    }

    // 4b. no-preference: aplica .is-closing e oculta após 160ms; cancelar se reabrir antes
    {
      const env = createSheetDomEnv({ reducedMotion: false });
      const panel = env.createEl('div', 'sheetB', ['hidden']);
      const trigger = env.createEl('button', 'triggerB');
      const closeBtn = env.createEl('button', 'closeB');
      panel.appendChild(closeBtn);
      const backdrop = env.createEl('div', 'backdropB', ['hidden']);

      const scheduled = [];
      const cleared = [];
      let nextTimerId = 1;
      const prevSetTimeout = globalThis.setTimeout;
      const prevClearTimeout = globalThis.clearTimeout;
      globalThis.setTimeout = /** @type {any} */ ((fn, ms) => {
        const id = nextTimerId++;
        scheduled.push({ id, fn, ms, active: true });
        return id;
      });
      globalThis.clearTimeout = /** @type {any} */ ((id) => {
        cleared.push(id);
        const item = scheduled.find((s) => s.id === id);
        if (item) item.active = false;
      });

      const mgr = createSheetManager({
        backdropEl: backdrop,
        doc: /** @type {any} */ (env.doc),
        win: /** @type {any} */ (env.win),
        exitDurationMs: 160
      });
      mgr.registerSheet('b', { panelEl: panel, triggerEl: trigger, initialFocusEl: closeBtn });

      try {
        mgr.open('b');
        assert.equal(panel.classList.contains('is-open'), true);
        assert.equal(backdrop.classList.contains('is-open'), true);

        mgr.close({ restoreFocus: true });
        assert.equal(mgr.isOpen(), false);
        assert.equal(env.body.classList.contains('is-sheet-open'), false);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(panel.classList.contains('is-open'), false);
        assert.equal(panel.classList.contains('is-closing'), true);
        assert.equal(backdrop.classList.contains('is-closing'), true);
        assert.equal(panel.classList.contains('hidden'), false, 'Aguarda 160ms antes de .hidden');
        assert.ok(scheduled.some((t) => t.ms === 160));

        // Reabrir antes dos 160ms cancela os timers de saída
        mgr.open('b');
        assert.ok(cleared.length >= 2, 'Timers de saída de painel e backdrop devem ser cancelados');
        assert.equal(panel.classList.contains('is-closing'), false);
        assert.equal(panel.classList.contains('is-open'), true);

        // Fechar e disparar os timers pendentes conclui transição
        mgr.close({ restoreFocus: false });
        for (const t of scheduled) {
          if (t.active) t.fn();
        }
        assert.equal(panel.classList.contains('is-closing'), false);
        assert.equal(panel.classList.contains('hidden'), true);
        assert.equal(backdrop.classList.contains('is-closing'), false);
        assert.equal(backdrop.classList.contains('hidden'), true);
      } finally {
        globalThis.setTimeout = prevSetTimeout;
        globalThis.clearTimeout = prevClearTimeout;
        mgr.destroy();
      }
    }
  });

  it('5. contrato estático: sem overlays/modais duplicados, Achado #3 aplicado e disclosure intacto', () => {
    const html = readUtf8('index.html');
    const baseCss = readUtf8('src', 'styles', 'base.css');
    const controlsCss = readUtf8('src', 'styles', 'controls.css');
    const statesCss = readUtf8('src', 'styles', 'states-tooltips.css');
    const mainJs = readUtf8('src', 'main.js');

    // Nenhum <dialog> nativo duplicado ou role="dialog" fora das 3 folhas registradas
    assert.equal(/<dialog\b/i.test(html), false, 'index.html não deve conter <dialog> paralelo');
    const dialogIds = [];
    const dialogTagRegex = /<div\b[^>]*role="dialog"[^>]*>/g;
    for (const match of html.matchAll(dialogTagRegex)) {
      const idMatch = match[0].match(/id="([^"]+)"/);
      dialogIds.push(idMatch ? idMatch[1] : 'unknown');
      assert.match(match[0], /aria-modal="true"/);
      assert.match(match[0], /aria-labelledby="/);
    }
    assert.deepEqual(dialogIds, [
      'serverSelectorPopover',
      'ipIdentityPopover',
      'connectionDetailsPopover',
      'deviceModelSheet'
    ]);

    // Nenhum modal/dialog/backdrop extra em src/
    for (const jsFile of listJsFiles(path.join(ROOT_DIR, 'src'))) {
      const content = fs.readFileSync(jsFile, 'utf8');
      assert.equal(/<dialog\b/i.test(content), false, `${jsFile} não deve criar <dialog>`);
      if (!jsFile.endsWith(`${path.sep}sheet.js`)) {
        assert.equal(
          /setAttribute\([^)]*['"]role['"]\s*,\s*['"]dialog['"]/.test(content),
          false,
          `${jsFile} não deve registrar role="dialog" fora de sheet.js`
        );
      }
    }

    // Apenas um backdrop único
    const backdropMatches = html.match(/route-popover-backdrop/g) || [];
    assert.equal(backdropMatches.length, 1);

    // Botões Voltar e <details id="connectionDetailsDisclosure"> intacto e fechado por padrão
    assert.ok(html.includes('id="backFromServerSheetBtn"'));
    assert.ok(html.includes('id="backFromIpSheetBtn"'));
    assert.match(html, /<details class="disclosure-panel" id="connectionDetailsDisclosure">/);
    assert.ok(html.includes('id="openServerSelectorFromDetailsBtn"'));
    assert.ok(html.includes('id="openIpPrivacyFromDetailsBtn"'));

    // Achado #3: sem gradiente linear-gradient(--reveal-sheen) em .reveal-on-scroll
    assert.equal(statesCss.includes('--reveal-sheen'), false);
    assert.equal(
      /\.reveal-on-scroll[\s\S]*?background-image\s*:/m.test(statesCss),
      false
    );

    // Animação de folha apenas dentro de @media (prefers-reduced-motion: no-preference)
    const noPrefIdx = statesCss.indexOf('@media (prefers-reduced-motion: no-preference)');
    assert.ok(noPrefIdx > -1);
    const beforeNoPref = statesCss.slice(0, noPrefIdx);
    assert.equal(beforeNoPref.includes('.route-popover'), false);
    assert.equal(beforeNoPref.includes('.route-popover-backdrop'), false);

    // Scroll lock + pausa de .bg-layer em base.css e touch targets >= 44px em controls.css
    assert.match(baseCss, /body\.is-sheet-open\s*\{\s*overflow:\s*hidden;/);
    assert.match(baseCss, /body\.is-sheet-open\s+\.bg-layer/);
    assert.match(controlsCss, /\.sheet-back-btn\s*\{[^}]*min-height:\s*44px/s);
    assert.match(controlsCss, /\.route-close-btn\s*\{[^}]*width:\s*44px;\s*height:\s*44px/s);
    assert.match(controlsCss, /\.route-scan-btn\s*\{[^}]*min-height:\s*44px/s);

    // main.js verifica isOpen() antes de cancelar medição com Escape
    assert.match(
      mainJs,
      /if\s*\(\s*e\.defaultPrevented\s*\|\|\s*state\.routeServerController\?\.isOpen\?\.\(\)\s*\)\s*return;/
    );
  });

  it('6. suporta deferFocusOnOpen (evitando ForcedReflow síncrono) e onEscape em 2 níveis', () => {
    const env = createSheetDomEnv({ reducedMotion: true });
    const trigger = env.createEl('button', 'brandTrigger');
    const panel = env.createEl('div', 'deviceModelSheet', ['route-popover', 'hidden']);
    const inputEl = env.createEl('input', 'deviceQueryInput');
    const closeBtn = env.createEl('button', 'closeDeviceModelSheetBtn');
    panel.appendChild(inputEl);
    panel.appendChild(closeBtn);
    const backdrop = env.createEl('div', 'routePopoverBackdrop', ['hidden']);

    let nextRafId = 1;
    const rafQueue = new Map();
    const cancelledRafs = [];
    env.win.requestAnimationFrame = (fn) => {
      const id = nextRafId++;
      rafQueue.set(id, fn);
      return id;
    };
    env.win.cancelAnimationFrame = (id) => {
      cancelledRafs.push(id);
      rafQueue.delete(id);
    };

    let innerOpen = true;
    const mgr = createSheetManager({
      backdropEl: backdrop,
      doc: /** @type {any} */ (env.doc),
      win: /** @type {any} */ (env.win)
    });

    mgr.registerSheet('device-model', {
      panelEl: panel,
      triggerEl: trigger,
      initialFocusEl: inputEl,
      deferFocusOnOpen: true,
      onEscape: () => {
        if (innerOpen) {
          innerOpen = false;
          return true;
        }
        return false;
      }
    });

    // 1. deferFocusOnOpen adia o foco até o próximo animation frame
    trigger.focus();
    mgr.open('device-model', { forceOpen: true, triggerEl: trigger });
    assert.equal(mgr.isOpen(), true);
    assert.notEqual(env.doc.activeElement, inputEl, 'Foco não deve rodar sincronamente no mesmo frame');
    assert.equal(rafQueue.size, 1);

    for (const [id, fn] of [...rafQueue.entries()]) {
      rafQueue.delete(id);
      fn();
    }
    assert.equal(env.doc.activeElement, inputEl, 'Foco deve ir para o input no animation frame');

    // 2. Fechar antes do rAF cancela o agendamento sem mover foco atrasado
    mgr.close({ restoreFocus: true });
    assert.equal(env.doc.activeElement, trigger);
    mgr.open('device-model', { forceOpen: true, triggerEl: trigger });
    assert.equal(rafQueue.size, 1);
    mgr.close({ restoreFocus: true });
    assert.ok(cancelledRafs.length >= 1, 'rAF pendente deve ser cancelado ao fechar');
    assert.equal(rafQueue.size, 0);

    // 3. Escape em 2 níveis: 1º consome sugestão interna, 2º fecha folha e devolve foco ao gatilho
    innerOpen = true;
    mgr.open('device-model', { forceOpen: true, triggerEl: trigger });
    for (const [id, fn] of [...rafQueue.entries()]) {
      rafQueue.delete(id);
      fn();
    }
    let preventedCount = 0;
    mgr.handleKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      preventDefault() {
        preventedCount += 1;
      }
    });
    assert.equal(preventedCount, 1);
    assert.equal(innerOpen, false);
    assert.equal(mgr.isOpen(), true, '1º Escape deve fechar apenas camada interna e manter a folha aberta');

    mgr.handleKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      preventDefault() {
        preventedCount += 1;
      }
    });
    assert.equal(preventedCount, 2);
    assert.equal(mgr.isOpen(), false, '2º Escape deve fechar a folha');
    assert.equal(env.doc.activeElement, trigger, '2º Escape deve restaurar foco no gatilho original');

    mgr.destroy();
  });
});
