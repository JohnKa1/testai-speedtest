import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { makeResult } from './helpers.js';
import { METRIC_STATUS } from '../src/utils/validators.js';
import { RUNTIME_ROUTES, resolveRuntimeRoute } from '../src/services/runtime-config.js';
import { SpeedTestService, computeJitterMs } from '../src/services/speedtest.service.js';
import { evaluateSimpleStability } from '../src/diagnostics/capability-advisor.js';
import {
  CUSTOM_SERVERS_STORAGE_KEY,
  MAX_CUSTOM_SERVERS,
  buildEffectiveRuntimeConfig,
  buildServerCatalog,
  loadCustomServers,
  probeServerLatency,
  sanitizeAndValidateCustomServer,
  saveCustomServers,
  validateCustomServerInput
} from '../src/services/server-registry.service.js';
import {
  UNIFIED_HISTORY_KEY,
  LEGACY_HISTORY_V1_KEY,
  appendHistoryRecord,
  clearHistory,
  loadHistory,
  purgeDisallowedPersistedHistory,
  saveHistory
} from '../src/storage/history.storage.js';
import {
  CONTRACTED_PLAN_STORAGE_KEY,
  loadContractedPlanMbps,
  saveContractedPlanMbps
} from '../src/storage/preferences.storage.js';
import { shouldBypassPwaCache } from '../src/services/pwa.js';
import {
  IP_SHARE_MODES,
  IP_SHARE_MODE_STORAGE_KEY,
  formatClientIpForDisplay,
  loadIpShareMode,
  saveIpShareMode,
  shouldAutoFetchClientNetwork
} from '../src/services/client-network.service.js';
import {
  resolveStabilityContextualExplanation,
  setupSimpleStabilityCardInteraction,
  updateSimpleStabilityCardUI
} from '../src/ui/simple-view.js';
import { setRunningControls } from '../src/ui/telemetry-view.js';
import { isPrivateOrReservedIp } from '../server/looking-glass.js';
import { createMeasurementServer } from '../server/index.js';

const ROOT = process.cwd();

function readUtf8(...segments) {
  return fs.readFileSync(path.join(ROOT, ...segments), 'utf8');
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    has(k) {
      return map.has(String(k));
    }
  };
}

function createDomElement(tagName, id = '', ns = null) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName,
    id,
    namespaceURI: ns,
    hidden: false,
    disabled: false,
    textContent: '',
    children: [],
    dataset: {},
    classList: {
      add(...tokens) {
        for (const t of tokens) classes.add(t);
      },
      remove(...tokens) {
        for (const t of tokens) classes.delete(t);
      },
      toggle(token, force) {
        const next = force === undefined ? !classes.has(token) : Boolean(force);
        if (next) classes.add(token);
        else classes.delete(token);
        return next;
      },
      contains(token) {
        return classes.has(token);
      }
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    appendChild(child) {
      el.children.push(child);
      if (child && typeof child.textContent === 'string' && !el.children.length) {
        el.textContent += child.textContent;
      }
      return child;
    },
    replaceChildren(...nodes) {
      el.children = [...nodes];
      el.textContent = nodes.map((n) => n?.textContent || '').join('');
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const fns = listeners.get(event.type) || [];
      for (const fn of fns) fn(event);
    }
  };
  return el;
}

describe('TestAi — Etapa B: UX, Privacidade, Hardening e Estabilidade Contextual', () => {
  it('1/2. Ordem hierárquica da UI: hero com ações integradas (48x48 secundárias), 3 cards fora do hero e plano na segunda dobra', () => {
    const html = readUtf8('index.html');
    const stageIdx = html.indexOf('class="simple-speed-stage"');
    const verdictIdx = html.indexOf('id="simpleVerdictCard"');
    const primaryIdx = html.indexOf('id="simplePrimaryAction"');
    const startBtnIdx = html.indexOf('id="startBtnSimple"');
    const cancelBtnIdx = html.indexOf('id="cancelBtnSimple"');
    const secondaryIdx = html.indexOf('id="simpleSecondaryActions"');
    const shareBtnIdx = html.indexOf('id="shareResultBtn"');
    const copyBtnIdx = html.indexOf('id="copySummaryBtn"');
    const gridIdx = html.indexOf('class="simple-summary-grid"');
    const usageIdx = html.indexOf('id="usageVerdictSection"');
    const contractedIdx = html.indexOf('id="simpleContractedInput"');

    assert.ok(stageIdx > 0);
    assert.ok(verdictIdx > stageIdx, 'Veredito humano deve ficar abaixo do arco de velocidade');
    assert.ok(primaryIdx > verdictIdx, 'Barra de ação integrada deve ficar abaixo do diagnóstico no hero');
    assert.ok(startBtnIdx > primaryIdx && cancelBtnIdx > startBtnIdx);
    assert.ok(secondaryIdx > cancelBtnIdx && shareBtnIdx > secondaryIdx && copyBtnIdx > shareBtnIdx);
    assert.ok(gridIdx > copyBtnIdx, 'Grade compacta de 3 métricas deve ficar logo abaixo do card principal');
    assert.ok(usageIdx > gridIdx, 'Bloco "Pronto para o seu dia a dia?" deve ficar após os 3 cards');
    assert.ok(contractedIdx > usageIdx, 'Campo de plano contratado deve ficar discreto na segunda dobra');
    assert.equal(html.includes('id="simpleDownloadVal"'), false, 'Download redundante não deve duplicar nos cards inferiores');
  });

  it('3/11. Posição fixa e controle de estado de execução (#startBtnSimple disabled/Medindo... + #cancelBtnSimple + Escape)', () => {
    const prevDoc = globalThis.document;
    const startBtnSimple = createDomElement('button', 'startBtnSimple');
    const cancelBtnSimple = createDomElement('button', 'cancelBtnSimple');
    cancelBtnSimple.classList.add('hidden');
    const startBtnAdv = createDomElement('button', 'startBtnAdv');
    const map = new Map([
      ['startBtnSimple', startBtnSimple],
      ['cancelBtnSimple', cancelBtnSimple],
      ['startBtnAdv', startBtnAdv]
    ]);

    try {
      globalThis.document = {
        body: createDomElement('body'),
        getElementById: (id) => map.get(id) || null,
        createElement: (tag) => createDomElement(tag),
        createElementNS: (ns, tag) => createDomElement(tag, '', ns)
      };

      // Estado inicial
      setRunningControls(false, { hasCompleted: false });
      assert.equal(startBtnSimple.disabled, false);
      assert.equal(startBtnSimple.getAttribute('aria-busy'), 'false');
      assert.equal(startBtnSimple.textContent, 'Iniciar Teste');
      assert.equal(cancelBtnSimple.classList.contains('hidden'), true);

      // Estado executando: impede cliques duplicados no principal e exibe cancelar dedicado
      setRunningControls(true, { hasCompleted: false });
      assert.equal(startBtnSimple.disabled, true);
      assert.equal(startBtnSimple.getAttribute('aria-busy'), 'true');
      assert.equal(startBtnSimple.textContent, 'Medindo...');
      assert.equal(cancelBtnSimple.classList.contains('hidden'), false);
      assert.equal(cancelBtnSimple.disabled, false);
      assert.equal(startBtnAdv.textContent, 'Cancelar Medição');

      // Estado concluído
      setRunningControls(false, { hasCompleted: true });
      assert.equal(startBtnSimple.disabled, false);
      assert.equal(startBtnSimple.getAttribute('aria-busy'), 'false');
      assert.equal(startBtnSimple.textContent, 'Testar novamente');
      assert.equal(cancelBtnSimple.classList.contains('hidden'), true);
    } finally {
      globalThis.document = prevDoc;
    }

    const mainJs = readUtf8('src', 'main.js');
    assert.match(mainJs, /cancelBtnSimple.*addEventListener\('click',\s*cancelActiveMeasurement\)/s);
    assert.match(mainJs, /e\.key === 'Escape'[\s\S]*speedTestService\.cancel\(\)/);
  });

  it('4. Responsividade mobile (360px/390px), alvos >= 48px, prefers-reduced-motion e tokens CSS', () => {
    const simpleCss = readUtf8('src', 'styles', 'simple-mode.css');
    const responsiveCss = readUtf8('src', 'styles', 'responsive.css');

    assert.match(simpleCss, /\.simple-primary-action[\s\S]*min-height:\s*48px;/);
    assert.match(responsiveCss, /@media\s*\(max-width:\s*480px\)[\s\S]*\.simple-speed-stage[\s\S]*max-width:\s*340px;/);
    assert.match(responsiveCss, /@media\s*\(max-width:\s*480px\)[\s\S]*\.simple-primary-action\s+\.btn-primary/);
    assert.match(responsiveCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('5/6. Política de persistência: histórico apenas em RAM, expurgo seletivo e preservação segura do plano contratado e modo de privacidade', () => {
    const mainJs = readUtf8('src', 'main.js');
    assert.match(mainJs, /syncContractedPlanValue\(loadContractedPlanMbps\(\),\s*'init'\)/);
    assert.match(mainJs, /saveContractedPlanMbps\(parsed\)/);
    assert.equal(
      /purgeDisallowedPersistedData\(\)\s*\{[^}]*removeItem/s.test(mainJs),
      false,
      'purgeDisallowedPersistedData não deve apagar testai_contracted_mbps'
    );

    const storage = createMemoryStorage({
      [UNIFIED_HISTORY_KEY]: JSON.stringify([{ id: 'old-v2', publicIp: '203.0.113.10' }]),
      [LEGACY_HISTORY_V1_KEY]: JSON.stringify([{ id: 'old-v1' }]),
      testai_custom_servers_v1: JSON.stringify([{ id: 'custom-1', name: 'POP' }]),
      testai_selected_server_v1: 'custom-1',
      [CONTRACTED_PLAN_STORAGE_KEY]: '500',
      [IP_SHARE_MODE_STORAGE_KEY]: 'hidden'
    });

    purgeDisallowedPersistedHistory(storage);
    assert.equal(storage.has(UNIFIED_HISTORY_KEY), false);
    assert.equal(storage.has(LEGACY_HISTORY_V1_KEY), false);
    assert.equal(storage.has('testai_custom_servers_v1'), true);
    assert.equal(storage.getItem('testai_selected_server_v1'), 'custom-1');
    assert.equal(storage.getItem(CONTRACTED_PLAN_STORAGE_KEY), '500');
    assert.equal(storage.getItem(IP_SHARE_MODE_STORAGE_KEY), 'hidden');

    // Plano contratado: persiste apenas valor numérico válido e rejeita payload adulterado
    const prefStorage = createMemoryStorage();
    assert.equal(saveContractedPlanMbps(' 600 ', prefStorage), 600);
    assert.equal(prefStorage.getItem(CONTRACTED_PLAN_STORAGE_KEY), '600');
    assert.equal(loadContractedPlanMbps(prefStorage), 600);
    assert.equal(prefStorage.length, 1);

    for (const invalidVal of ['{"ip":"198.51.100.1"}', '-10', '999999', 'abc', { ip: '1.2.3.4' }]) {
      assert.equal(saveContractedPlanMbps(invalidVal, prefStorage), null);
      assert.equal(prefStorage.has(CONTRACTED_PLAN_STORAGE_KEY), false);
    }

    prefStorage.setItem(CONTRACTED_PLAN_STORAGE_KEY, '{"result":900}');
    assert.equal(loadContractedPlanMbps(prefStorage), null);
    saveContractedPlanMbps('', prefStorage);
    assert.equal(prefStorage.has(CONTRACTED_PLAN_STORAGE_KEY), false);

    // Modo de privacidade: estritamente 'full' | 'masked' | 'hidden', fallback seguro para 'masked'
    saveIpShareMode(IP_SHARE_MODES.HIDDEN, prefStorage);
    assert.equal(loadIpShareMode(prefStorage), 'hidden');
    prefStorage.setItem(IP_SHARE_MODE_STORAGE_KEY, 'admin');
    assert.equal(loadIpShareMode(prefStorage), 'masked');
    assert.equal(saveIpShareMode(/** @type {any} */ ('tampered'), prefStorage), 'masked');
    assert.equal(prefStorage.getItem(IP_SHARE_MODE_STORAGE_KEY), 'masked');

    clearHistory(storage);
    const rec = {
      id: 'mem-1',
      timestamp: '2026-12-02T12:00:00.000Z',
      downloadMbps: 500,
      uploadMbps: 250,
      pingMs: 8
    };
    saveHistory([rec], storage);
    appendHistoryRecord({ ...rec, id: 'mem-2' }, storage);

    const inMemory = loadHistory(storage);
    assert.equal(inMemory.length, 2);
    assert.equal(storage.has(UNIFIED_HISTORY_KEY), false, 'Histórico da sessão nunca deve gravar em localStorage');
    assert.equal(storage.has(LEGACY_HISTORY_V1_KEY), false);

    clearHistory(storage);
  });

  it('7/8. Servidores personalizados: persistem válidos (até 5), sobrevivem reload e rejeitam SSRF/HTTP/credenciais no load e no uso', async () => {
    const storage = createMemoryStorage();
    const validServers = [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `custom-${n}`,
      name: `POP-${n}`,
      city: `Cidade-${n}`,
      regionLabel: 'Brasil',
      endpoints: {
        ping: `https://speed-${n}.provedor.net.br/ping`,
        down: `https://speed-${n}.provedor.net.br/down`,
        up: `https://speed-${n}.provedor.net.br/up`
      }
    }));

    saveCustomServers(validServers, storage, { allowInsecureLocal: false });
    const reloaded = loadCustomServers(storage, { allowInsecureLocal: false });
    assert.equal(reloaded.length, MAX_CUSTOM_SERVERS);
    assert.equal(reloaded[0].isCustom, true);
    assert.equal(reloaded[0].routeType, 'off-net-fallback');

    // Simular adulteração manual no localStorage com múltiplos vetores inválidos/SSRF
    const poisoned = [
      {
        id: 'ok-pop',
        name: 'POP Legítimo',
        routeType: 'on-net', // Tentativa de falsificar routeType no storage
        endpoints: {
          ping: 'https://pop.isp.net.br/ping',
          down: 'https://pop.isp.net.br/down',
          up: 'https://pop.isp.net.br/up'
        }
      },
      {
        id: 'bad-http',
        name: 'HTTP Inseguro',
        endpoints: {
          ping: 'http://speed.isp.net.br/ping',
          down: 'http://speed.isp.net.br/down',
          up: 'http://speed.isp.net.br/up'
        }
      },
      {
        id: 'bad-meta',
        name: 'Metadata',
        endpoints: {
          ping: 'https://169.254.169.254/latest/meta-data',
          down: 'https://169.254.169.254/down',
          up: 'https://169.254.169.254/up'
        }
      },
      {
        id: 'bad-ipv6-mapped',
        name: 'IPv4 Mapped Loopback',
        endpoints: {
          ping: 'https://[::ffff:127.0.0.1]/ping',
          down: 'https://[::ffff:127.0.0.1]/down',
          up: 'https://[::ffff:127.0.0.1]/up'
        }
      },
      {
        id: 'bad-ipv6-zero-mapped',
        name: 'IPv4 Mapped Expanded',
        endpoints: {
          ping: 'https://[0:0:0:0:0:ffff:127.0.0.1]/ping',
          down: 'https://[0:0:0:0:0:ffff:127.0.0.1]/down',
          up: 'https://[0:0:0:0:0:ffff:127.0.0.1]/up'
        }
      },
      {
        id: 'bad-6to4',
        name: '6to4 Privado',
        endpoints: {
          ping: 'https://[2002:7f00:0001::1]/ping',
          down: 'https://[2002:7f00:0001::1]/down',
          up: 'https://[2002:7f00:0001::1]/up'
        }
      },
      {
        id: 'bad-creds',
        name: 'Com Senha',
        endpoints: {
          ping: 'https://user:pass@speed.isp.net.br/ping',
          down: 'https://user:pass@speed.isp.net.br/down',
          up: 'https://user:pass@speed.isp.net.br/up'
        }
      },
      {
        id: 'bad-token-query',
        name: 'Query Sensível',
        endpoints: {
          ping: 'https://speed.isp.net.br/ping?token=segredo',
          down: 'https://speed.isp.net.br/down',
          up: 'https://speed.isp.net.br/up'
        }
      },
      {
        id: 'bad-origin-mismatch',
        name: 'Origens Diferentes',
        endpoints: {
          ping: 'https://a.isp.net.br/ping',
          down: 'https://b.isp.net.br/down',
          up: 'https://a.isp.net.br/up'
        }
      }
    ];
    storage.setItem(CUSTOM_SERVERS_STORAGE_KEY, JSON.stringify(poisoned));

    const cleaned = loadCustomServers(storage, { allowInsecureLocal: false });
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].id, 'custom-pop.isp.net.br');
    assert.equal(cleaned[0].isCustom, true);
    assert.equal(cleaned[0].routeType, 'off-net-fallback');

    // Validação direta na entrada do formulário
    const formCheck = validateCustomServerInput(
      'https://[::ffff:169.254.169.254]/latest',
      { allowInsecureLocal: false }
    );
    assert.equal(formCheck.valid, false);

    // Revalidação no catálogo e no momento do probe/medição contra objeto manipulado em memória
    const unsafeInMemory = {
      id: 'custom-injected',
      name: 'Injetado',
      isCustom: true,
      routeType: 'off-net-fallback',
      endpoints: {
        ping: 'https://[::ffff:127.0.0.1]/ping',
        down: 'https://[::ffff:127.0.0.1]/down',
        up: 'https://[::ffff:127.0.0.1]/up'
      }
    };
    assert.equal(sanitizeAndValidateCustomServer(unsafeInMemory, { allowInsecureLocal: false }), null);

    let fetchCalled = false;
    const probeRes = await probeServerLatency(unsafeInMemory, {
      allowInsecureLocal: false,
      fetchImpl: async () => {
        fetchCalled = true;
        return { ok: true };
      }
    });
    assert.equal(probeRes.reachable, false);
    assert.equal(fetchCalled, false, 'Não pode disparar fetch para endpoint customizado inválido');

    const catalog = buildServerCatalog(
      { deploymentMode: 'public', servers: [] },
      { customServers: [unsafeInMemory], allowInsecureLocal: false }
    );
    assert.equal(catalog.some((s) => s.id === 'custom-injected'), false);

    const eff = buildEffectiveRuntimeConfig(
      {
        deploymentMode: 'public',
        routeType: 'off-net-fallback',
        endpoints: {
          down: 'https://speed.cloudflare.com/__down',
          up: 'https://speed.cloudflare.com/__up',
          ping: 'https://speed.cloudflare.com/__down?bytes=0'
        }
      },
      unsafeInMemory,
      null,
      'masked',
      { allowInsecureLocal: false }
    );
    assert.equal(eff.endpoints.down.includes('127.0.0.1'), false);
  });

  it('9. PWA e Cache Storage: sem cache para /api/*, /meta, /metrics, config.json e Cache-Control privado/no-store', async () => {
    const origin = 'https://testai-speedtest.vercel.app';
    assert.equal(shouldBypassPwaCache({ url: `${origin}/meta`, method: 'GET' }, origin), true);
    assert.equal(shouldBypassPwaCache({ url: `${origin}/api/meta`, method: 'GET' }, origin), true);
    assert.equal(shouldBypassPwaCache({ url: `${origin}/metrics`, method: 'GET' }, origin), true);
    assert.equal(shouldBypassPwaCache({ url: `${origin}/config.json`, method: 'GET' }, origin), true);
    assert.equal(shouldBypassPwaCache({ url: `${origin}/cdn-cgi/trace`, method: 'GET' }, origin), true);

    const swSource = readUtf8('public', 'sw.js');
    assert.match(swSource, /const CACHE_NAME = 'testai-static-v5';/);

    const putEntries = [];
    const listeners = {};
    const swContext = {
      URL,
      Request,
      Response,
      Headers,
      location: { origin },
      self: {
        location: { origin },
        skipWaiting: () => {},
        clients: { claim: async () => {} },
        addEventListener: (ev, fn) => {
          listeners[ev] = fn;
        }
      },
      caches: {
        open: async () => ({
          addAll: async () => {},
          put: async (req, res) => {
            putEntries.push({ url: typeof req === 'string' ? req : req.url, res });
          },
          match: async () => null
        }),
        keys: async () => [],
        delete: async () => true,
        match: async () => null
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        type: 'basic',
        headers: new Headers({ 'cache-control': 'no-store, private' }),
        clone() {
          return this;
        }
      })
    };
    vm.runInNewContext(swSource, swContext);

    let capturedResponsePromise = null;
    listeners.fetch({
      request: { url: `${origin}/`, method: 'GET', mode: 'navigate' },
      respondWith(p) {
        capturedResponsePromise = p;
      }
    });
    assert.ok(capturedResponsePromise);
    await capturedResponsePromise;
    assert.equal(putEntries.length, 0, 'sw.js não deve gravar no cache respostas com no-store/private');
  });

  it('10. Modo hidden no boot e em runtime nunca exibe nem restaura IP bruto', () => {
    assert.equal(shouldAutoFetchClientNetwork(IP_SHARE_MODES.HIDDEN), false);
    const formattedHidden = formatClientIpForDisplay('198.51.100.77', IP_SHARE_MODES.HIDDEN);
    assert.equal(formattedHidden, null);
    const formattedMasked = formatClientIpForDisplay('198.51.100.77', IP_SHARE_MODES.MASKED);
    assert.equal(formattedMasked, '198.51.100.•••');
    assert.equal(formattedMasked.includes('.77'), false);
  });

  it('12/13. APIs do servidor: Anti-SSRF IPv6, /metrics fail-closed, CORS restrito, CSP style-src-elem e allowInsecureLocal estritamente loopback', async () => {
    assert.equal(isPrivateOrReservedIp('::ffff:0:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:169.254.169.254'), true);
    assert.equal(isPrivateOrReservedIp('2002:7f00:0001::1'), true);
    assert.equal(isPrivateOrReservedIp('2002:c0a8:0101::1'), true);
    assert.equal(isPrivateOrReservedIp('2001::1'), true);
    assert.equal(isPrivateOrReservedIp('2001:4860:4860::8888'), false);

    // Item 3: allowInsecureLocal permite HTTP apenas para loopback (localhost, 127.0.0.1, [::1])
    const pubHttpInLocal = validateCustomServerInput('http://public-http.example.net/ping', {
      allowInsecureLocal: true
    });
    assert.equal(pubHttpInLocal.valid, false);
    assert.equal(pubHttpInLocal.code, 'HTTPS_REQUIRED');
    assert.equal(
      validateCustomServerInput('http://127.0.0.1:3001/ping', { allowInsecureLocal: true }).valid,
      true
    );
    assert.equal(
      validateCustomServerInput('http://localhost:3001/ping', { allowInsecureLocal: true }).valid,
      true
    );
    assert.equal(
      validateCustomServerInput('http://[::1]:3001/ping', { allowInsecureLocal: true }).valid,
      true
    );
    assert.equal(
      validateCustomServerInput('http://127.0.0.1:3001/ping', { allowInsecureLocal: false }).valid,
      false
    );

    const serverIndexJs = readUtf8('server', 'index.js');
    assert.match(serverIndexJs, /'X-Content-Type-Options':\s*'nosniff'/);
    assert.match(serverIndexJs, /'Referrer-Policy':\s*'no-referrer'/);
    assert.match(serverIndexJs, /const acquireLookingGlassSlot\s*=/);
    assert.match(serverIndexJs, /maxLookingGlassPerIp/);

    // Itens 4 e 5: /metrics fail-closed fora de loopback sem CORS + CORS restrito em Looking Glass
    const makeReq = (method, url, headers = {}, body = null, remoteAddress = '127.0.0.1') => {
      const req = /** @type {any} */ (new EventEmitter());
      req.method = method;
      req.url = url;
      req.headers = headers;
      req.socket = { remoteAddress };
      req.destroy = () => {};
      if (body !== null) {
        queueMicrotask(() => {
          req.emit('data', Buffer.from(body));
          req.emit('end');
        });
      }
      return req;
    };
    const makeRes = () => {
      const res = /** @type {any} */ (new EventEmitter());
      res.statusCode = 0;
      res.headers = {};
      res.chunks = [];
      res.writableEnded = false;
      res.writeHead = (code, hdrs = {}) => {
        res.statusCode = code;
        res.headers = { ...res.headers, ...hdrs };
      };
      res.write = (c) => {
        res.chunks.push(Buffer.from(c));
        return true;
      };
      res.end = (c) => {
        if (c) res.chunks.push(Buffer.from(c));
        res.writableEnded = true;
        res.body = Buffer.concat(res.chunks).toString('utf8');
        res.emit('finish');
      };
      return res;
    };

    const defaultServer = createMeasurementServer({
      metricsToken: '',
      trustProxy: true,
      allowedOrigin: '*',
      lookingGlassLookup: async () => [{ address: '1.1.1.1', family: 4 }],
      lookingGlassProbe: async (ip, port) => ({
        target: ip,
        resolvedIp: ip,
        port,
        samplesMs: [5],
        minMs: 5,
        avgMs: 5,
        maxMs: 5,
        jitterMs: 0,
        packetLossPct: 0
      })
    });

    // /metrics em 127.0.0.1 sem token -> 200 (compatível com metrics.test.js) e SEM CORS
    const resMetricsLocal = makeRes();
    defaultServer.emit('request', makeReq('GET', '/metrics', {}, null, '127.0.0.1'), resMetricsLocal);
    assert.equal(resMetricsLocal.statusCode, 200);
    assert.equal(resMetricsLocal.headers['Access-Control-Allow-Origin'], undefined);

    // /metrics de IP externo sem token -> 403 fail-closed e SEM CORS
    const resMetricsExternal = makeRes();
    defaultServer.emit('request', makeReq('GET', '/metrics', {}, null, '198.51.100.10'), resMetricsExternal);
    assert.equal(resMetricsExternal.statusCode, 403);
    assert.equal(resMetricsExternal.headers['Access-Control-Allow-Origin'], undefined);

    // /metrics via proxy confiável representando cliente externo -> 403 fail-closed
    const resMetricsProxiedExt = makeRes();
    defaultServer.emit(
      'request',
      makeReq('GET', '/metrics', { 'x-forwarded-for': '203.0.113.5' }, null, '127.0.0.1'),
      resMetricsProxiedExt
    );
    assert.equal(resMetricsProxiedExt.statusCode, 403);

    // Looking Glass com ALLOWED_ORIGIN='*' -> omite wildcard Access-Control-Allow-Origin
    const resLgDefault = makeRes();
    await new Promise((resolve) => {
      resLgDefault.once('finish', resolve);
      defaultServer.emit(
        'request',
        makeReq('POST', '/api/looking-glass', {}, JSON.stringify({ host: '1.1.1.1', port: 443 }), '198.51.100.11'),
        resLgDefault
      );
    });
    assert.equal(resLgDefault.statusCode, 200);
    assert.equal(resLgDefault.headers['Access-Control-Allow-Origin'], undefined);

    // OPTIONS /api/looking-glass com ALLOWED_ORIGIN='*' -> sem wildcard
    const resLgOptDefault = makeRes();
    defaultServer.emit('request', makeReq('OPTIONS', '/api/looking-glass'), resLgOptDefault);
    assert.equal(resLgOptDefault.statusCode, 204);
    assert.equal(resLgOptDefault.headers['Access-Control-Allow-Origin'], undefined);

    // Rotas de medição mantêm CORS '*' quando ALLOWED_ORIGIN='*'
    const resPing = makeRes();
    defaultServer.emit('request', makeReq('GET', '/api/ping'), resPing);
    assert.equal(resPing.statusCode, 204);
    assert.equal(resPing.headers['Access-Control-Allow-Origin'], '*');

    // Looking Glass com ALLOWED_ORIGIN explícito -> envia exatamente a origem configurada
    const scopedServer = createMeasurementServer({
      allowedOrigin: 'https://noc.provedor.com.br',
      lookingGlassLookup: async () => [{ address: '1.1.1.1', family: 4 }],
      lookingGlassProbe: async (ip, port) => ({
        target: ip,
        resolvedIp: ip,
        port,
        samplesMs: [5],
        minMs: 5,
        avgMs: 5,
        maxMs: 5,
        jitterMs: 0,
        packetLossPct: 0
      })
    });
    const resLgScoped = makeRes();
    await new Promise((resolve) => {
      resLgScoped.once('finish', resolve);
      scopedServer.emit(
        'request',
        makeReq('POST', '/api/looking-glass', {}, JSON.stringify({ host: '1.1.1.1', port: 443 }), '198.51.100.12'),
        resLgScoped
      );
    });
    assert.equal(resLgScoped.statusCode, 200);
    assert.equal(resLgScoped.headers['Access-Control-Allow-Origin'], 'https://noc.provedor.com.br');
    assert.equal(resLgScoped.headers.Vary, 'Origin');

    // Itens 1, 6 e 7: CSP endurecida, index.html sem style="--pct: 0", nginx preservando frame-ancestors 'self' e card expandido full-width
    const html = readUtf8('index.html');
    const simpleCss = readUtf8('src', 'styles', 'simple-mode.css');
    const vercelJson = readUtf8('vercel.json');
    const nginxConf = readUtf8('deploy', 'nginx.conf');

    assert.equal(html.includes('style="--pct: 0"'), false);
    assert.match(simpleCss, /\.simple-speed-stage\s*\{[^}]*--pct:\s*0;/s);
    assert.match(simpleCss, /\.simple-stat\.is-expanded\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/s);
    assert.match(vercelJson, /style-src-elem 'self' https:\/\/fonts\.googleapis\.com; style-src-attr 'unsafe-inline';/);
    assert.match(nginxConf, /style-src-elem 'self' https:\/\/fonts\.googleapis\.com; style-src-attr 'unsafe-inline';/);
    assert.match(nginxConf, /frame-ancestors 'self';/);
  });

  it('14/15. Preservação de perfis Public/On-Net, contratos do motor e não mutação pelos explicadores', () => {
    assert.equal(typeof SpeedTestService, 'function');
    assert.equal(computeJitterMs([10, 11, 10, 11, 10, 11, 10]), 1);

    const sampleForClassifier = makeResult({ context: { linkType: 'wifi', contractedMbps: 500, notes: '' } });
    const stabilitySnapshot = evaluateSimpleStability(sampleForClassifier);
    const frozenBefore = JSON.stringify({ sampleForClassifier, stabilitySnapshot });
    resolveStabilityContextualExplanation(sampleForClassifier, stabilitySnapshot);
    assert.equal(
      JSON.stringify({ sampleForClassifier, stabilitySnapshot }),
      frozenBefore,
      'Explicação contextual nunca pode mutar resultado ou classificação de estabilidade'
    );

    const configPublic = buildEffectiveRuntimeConfig(
      {
        deploymentMode: 'public',
        routeType: 'off-net-fallback',
        endpoints: {
          down: 'https://speed.cloudflare.com/__down',
          up: 'https://speed.cloudflare.com/__up',
          ping: 'https://speed.cloudflare.com/__down?bytes=0'
        }
      },
      null,
      null,
      'masked'
    );
    assert.equal(resolveRuntimeRoute(configPublic), RUNTIME_ROUTES.OFF_NET_FALLBACK);

    const configOnNet = buildEffectiveRuntimeConfig(
      {
        deploymentMode: 'onnet',
        routeType: 'on-net',
        endpoints: { down: '/api/down', up: '/api/up', ping: '/api/ping' }
      },
      null,
      null,
      'masked'
    );
    assert.equal(resolveRuntimeRoute(configOnNet), RUNTIME_ROUTES.ON_NET);
  });

  describe('Parte 6 — Card de Estabilidade com explicação contextual', () => {
    function buildContextualFixture({
      dl = 620,
      ul = 310,
      ping = 9,
      contractedMbps = 500,
      linkType = 'wifi',
      lossPct = 0,
      timeouts = 0,
      spikeStatus = 'isolated',
      incomplete = false
    } = {}) {
      return makeResult({
        incomplete,
        context: { linkType, contractedMbps, notes: '' },
        metrics: {
          download: { value: dl, status: METRIC_STATUS.MEASURED },
          upload: { value: ul, status: METRIC_STATUS.MEASURED },
          ping: { value: ping, status: METRIC_STATUS.MEASURED },
          jitter: { value: 2.1, status: METRIC_STATUS.MEASURED },
          downloadLatency: { value: ping + 12, status: METRIC_STATUS.MEASURED },
          uploadLatency: { value: ping + 14, status: METRIC_STATUS.MEASURED },
          downloadJitter: { value: 4, status: METRIC_STATUS.MEASURED },
          uploadJitter: { value: 4, status: METRIC_STATUS.MEASURED },
          downloadLatencyDelta: { value: 12, status: METRIC_STATUS.MEASURED },
          uploadLatencyDelta: { value: 14, status: METRIC_STATUS.MEASURED }
        },
        latencyProbes: {
          idle: { attempts: 10, succeeded: 10, timeouts: 0, failures: 0, lossPct: 0, maxMs: 12, p95Ms: 11 },
          download: {
            attempts: 8,
            succeeded: Math.max(0, 8 - timeouts),
            timeouts,
            failures: 0,
            lossPct,
            maxMs: 42,
            p95Ms: 38
          },
          upload: { attempts: 8, succeeded: 8, timeouts: 0, failures: 0, lossPct: 0, maxMs: 40, p95Ms: 36 }
        },
        loadedSpikes: {
          status: spikeStatus,
          spikeCount: spikeStatus === 'recurrent' ? 3 : 1,
          peakMs: 95,
          peakDeltaMs: 80,
          peakPhase: 'download',
          hasSevereSpike: false,
          totalSamples: 10
        }
      });
    }

    it('6.1 Todos os indicadores excelentes e estabilidade abaixo de Moderada em Wi-Fi -> explicação contextual disponível', () => {
      const result = buildContextualFixture({ linkType: 'wifi' });
      const info = resolveStabilityContextualExplanation(result, { label: 'Instável', tone: 'danger' });
      assert.equal(info.available, true);
      assert.equal(info.connectionKind, 'wifi');
      assert.match(info.message, /Wi-Fi/i);
    });

    it('6.2 Estabilidade Excelente -> explicação contextual não disponível', () => {
      const result = buildContextualFixture({ linkType: 'wifi' });
      const info = resolveStabilityContextualExplanation(result, { label: 'Excelente', tone: 'good' });
      assert.equal(info.available, false);
    });

    it('6.3 Estabilidade Moderada -> explicação contextual não disponível', () => {
      const result = buildContextualFixture({ linkType: 'wifi' });
      const info = resolveStabilityContextualExplanation(result, { label: 'Moderada', tone: 'warning' });
      assert.equal(info.available, false);
    });

    it('6.4 Perda de pacotes relevante -> explicação contextual não disponível', () => {
      const result = buildContextualFixture({ linkType: 'wifi', lossPct: 12, timeouts: 2 });
      const info = resolveStabilityContextualExplanation(result, { label: 'Crítica', tone: 'danger' });
      assert.equal(info.available, false);
    });

    it('6.5 Picos recorrentes -> explicação contextual não disponível', () => {
      const result = buildContextualFixture({ linkType: 'wifi', spikeStatus: 'recurrent' });
      const info = resolveStabilityContextualExplanation(result, { label: 'Instável', tone: 'danger' });
      assert.equal(info.available, false);
    });

    it('6.6 Download, Upload ou Ping degradados -> explicação contextual não disponível', () => {
      assert.equal(
        resolveStabilityContextualExplanation(
          buildContextualFixture({ dl: 40, contractedMbps: 500 }),
          { label: 'Instável', tone: 'danger' }
        ).available,
        false
      );
      assert.equal(
        resolveStabilityContextualExplanation(
          buildContextualFixture({ ul: 15 }),
          { label: 'Instável', tone: 'danger' }
        ).available,
        false
      );
      assert.equal(
        resolveStabilityContextualExplanation(
          buildContextualFixture({ ping: 68 }),
          { label: 'Instável', tone: 'danger' }
        ).available,
        false
      );
    });

    it('6.7 Conexão cabeada/Ethernet -> não atribui automaticamente ao Wi-Fi', () => {
      const result = buildContextualFixture({ linkType: 'ethernet' });
      const info = resolveStabilityContextualExplanation(result, { label: 'Sensível', tone: 'danger' });
      assert.equal(info.available, true);
      assert.equal(info.connectionKind, 'ethernet');
      assert.equal(/Wi-Fi/i.test(info.message), false, 'Em conexão cabeada não deve culpar Wi-Fi');
    });

    it('6.7b Meio de acesso não informado -> usa mensagem neutra sem presumir Wi-Fi nem cabo', () => {
      for (const unknownLink of ['nao-informado', '']) {
        const result = buildContextualFixture({ linkType: unknownLink });
        const info = resolveStabilityContextualExplanation(result, { label: 'Instável', tone: 'danger' });
        assert.equal(info.available, true);
        assert.equal(info.connectionKind, 'unknown');
        assert.equal(/wi-?fi/i.test(info.message), false, 'Meio desconhecido não deve presumir Wi-Fi');
        assert.equal(/cabeada|ethernet/i.test(info.message), false, 'Meio desconhecido não deve presumir cabo');
      }
    });

    it('6.8/6.9 Interação acessível (clique, Enter, Espaço), aria-expanded e preservação do rótulo técnico original', () => {
      const prevDoc = globalThis.document;
      const card = createDomElement('div', 'simpleStabilityCard');
      const val = createDomElement('strong', 'simpleStabilityVal');
      const sub = createDomElement('small', 'simpleStabilitySub');
      const hint = createDomElement('span', 'simpleStabilityHint');
      const detail = createDomElement('div', 'simpleStabilityDetail');
      val.textContent = 'Instável';
      sub.textContent = 'Oscilação pontual';
      hint.classList.add('hidden');
      detail.classList.add('hidden');

      const map = new Map([
        ['simpleStabilityCard', card],
        ['simpleStabilityVal', val],
        ['simpleStabilitySub', sub],
        ['simpleStabilityHint', hint],
        ['simpleStabilityDetail', detail]
      ]);

      try {
        globalThis.document = {
          getElementById: (id) => map.get(id) || null,
          createElement: (tag) => createDomElement(tag)
        };

        setupSimpleStabilityCardInteraction();
        const result = buildContextualFixture({ linkType: 'wifi' });
        updateSimpleStabilityCardUI(result, { label: 'Instável', sub: 'Oscilação pontual', tone: 'danger' });

        assert.equal(card.classList.contains('is-interactive'), true);
        assert.equal(card.getAttribute('role'), 'button');
        assert.equal(card.getAttribute('tabindex'), '0');
        assert.equal(card.getAttribute('aria-expanded'), 'false');
        assert.equal(hint.classList.contains('hidden'), false);
        assert.equal(detail.classList.contains('hidden'), true);

        // Clique abre a explicação sem alterar classificação/subtítulo originais
        card.dispatchEvent({ type: 'click', preventDefault() {} });
        assert.equal(card.getAttribute('aria-expanded'), 'true');
        assert.equal(detail.classList.contains('hidden'), false);
        assert.equal(val.textContent, 'Instável');
        assert.equal(sub.textContent, 'Oscilação pontual');

        // Enter fecha
        card.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
        assert.equal(card.getAttribute('aria-expanded'), 'false');
        assert.equal(detail.classList.contains('hidden'), true);

        // Espaço reabre
        card.dispatchEvent({ type: 'keydown', key: ' ', preventDefault() {} });
        assert.equal(card.getAttribute('aria-expanded'), 'true');
        assert.equal(detail.classList.contains('hidden'), false);

        // Quando estabilidade volta a Excelente, limpa interatividade
        updateSimpleStabilityCardUI(result, { label: 'Excelente', tone: 'good' });
        assert.equal(card.classList.contains('is-interactive'), false);
        assert.equal(card.getAttribute('role'), null);
        assert.equal(hint.classList.contains('hidden'), true);
      } finally {
        globalThis.document = prevDoc;
      }
    });
  });
});

function cancelBtnTextSafe(btn) {
  return btn?.textContent || '';
}

function cancelBtnAdvText(btn) {
  return cancelBtnTextSafe(btn);
}
