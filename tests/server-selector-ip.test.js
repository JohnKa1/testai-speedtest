import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import './helpers.js';
import {
  computeResultVerificationCode,
  DEFAULT_IP_SHARE_MODE,
  fetchClientNetworkInfo,
  formatClientIpForDisplay,
  getIpVersion,
  IP_SHARE_MODES,
  isUsableClientIp,
  isValidIpAddress,
  loadIpShareMode,
  parseCloudflareTrace,
  saveIpShareMode,
  shouldAutoFetchClientNetwork
} from '../src/services/client-network.service.js';
import {
  DEFAULT_RUNTIME_CONFIG,
  mergeRuntimeConfig
} from '../src/services/runtime-config.js';
import {
  buildEffectiveRuntimeConfig,
  buildServerCatalog,
  classifyLatencyTone,
  computeHaversineKm,
  discoverNearestServers,
  GLOBAL_SPEEDTEST_SERVERS,
  loadCustomServers,
  loadSavedServerSelection,
  probeCustomServer,
  resolveColoLabel,
  saveCustomServers,
  saveServerSelection,
  validateCustomServerInput
} from '../src/services/server-registry.service.js';
import { resolveLookingGlassApiBase } from '../src/services/looking-glass.service.js';
import { TEST_PROFILES } from '../src/config/speedtest.config.js';
import { SpeedTestService } from '../src/services/speedtest.service.js';
import { buildShareSummaryText, renderShareCardBlob } from '../src/services/share-card.js';
import {
  buildTechnicalReportTxt,
  exportHistoryCsv,
  exportHistoryJson,
  toHistoryRecord
} from '../src/storage/history.storage.js';
import { evaluateConnection } from '../src/diagnostics/connection-diagnostics.js';
import { evaluateGamingReadiness } from '../src/diagnostics/gaming-analyzer.js';
import { renderTechnicalPanel } from '../src/ui/diagnostics-view.js';
import {
  createRouteServerController,
  renderServerList,
  updateIpBadgeUI
} from '../src/ui/route-server-view.js';
import { updateRouteOriginBadge } from '../src/ui/telemetry-view.js';
import { METRIC_STATUS } from '../src/utils/validators.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

describe('TestAi — Etapa A: Contenção de Riscos, Privacidade, Isolamento On-Net e Catálogo', () => {
  it('1. valida IPv4/IPv6, corrige mascaramento de IPv6 comprimido e define masked como padrão', () => {
    assert.equal(DEFAULT_IP_SHARE_MODE, IP_SHARE_MODES.MASKED);
    assert.equal(getIpVersion('200.160.2.3'), 4);
    assert.equal(getIpVersion('2804:14c:10:8000::1'), 6);
    assert.equal(getIpVersion('999.10.0.1'), 0);
    assert.equal(isValidIpAddress('177.22.14.99'), true);
    assert.equal(isValidIpAddress('invalid-ip'), false);

    assert.equal(formatClientIpForDisplay('177.22.14.99', IP_SHARE_MODES.FULL), '177.22.14.99');
    assert.equal(formatClientIpForDisplay('177.22.14.99', IP_SHARE_MODES.MASKED), '177.22.14.•••');
    assert.equal(formatClientIpForDisplay('177.22.14.99', IP_SHARE_MODES.HIDDEN), null);

    // Mascaramento correto para IPv6 completo, comprimido e IPv4-mapped (sem vazar bits finais)
    assert.equal(
      formatClientIpForDisplay('2804:14c:10:8000::1', IP_SHARE_MODES.MASKED),
      '2804:14c:10::••••'
    );
    assert.equal(
      formatClientIpForDisplay('2804::1', IP_SHARE_MODES.MASKED),
      '2804:0:0::••••'
    );
    assert.equal(
      formatClientIpForDisplay('2001:db8::abcd:1', IP_SHARE_MODES.MASKED),
      '2001:db8:0::••••'
    );
    assert.equal(
      formatClientIpForDisplay('::ffff:192.0.2.128', IP_SHARE_MODES.MASKED),
      '::ffff:192.0.2.•••'
    );

    const parsedTrace = parseCloudflareTrace('ip=179.99.10.20\ncolo=GRU\nloc=BR\n');
    assert.deepEqual(parsedTrace, { ip: '179.99.10.20', colo: 'GRU', loc: 'BR' });

    // Padrão de storage quando vazio ou inválido deve ser 'masked'
    const mem = createMemoryStorage();
    assert.equal(loadIpShareMode(mem), 'masked');
    saveIpShareMode('full', mem);
    assert.equal(loadIpShareMode(mem), 'full');
    saveIpShareMode('hidden', mem);
    assert.equal(loadIpShareMode(mem), 'hidden');
  });

  it('2. identificador de sessão não permite recuperar o octeto mascarado e remove expressões enganosas', () => {
    const sample = {
      id: 'run-1',
      timestamp: '2026-12-02T15:00:00Z',
      metrics: { download: { value: 500 }, upload: { value: 250 }, ping: { value: 12 } }
    };

    // Em modo masked, dois IPs da mesma /24 produzem exatamente o mesmo código
    const maskedCode10 = computeResultVerificationCode(sample, '177.22.14.10', 'masked');
    const maskedCode200 = computeResultVerificationCode(sample, '177.22.14.200', 'masked');
    assert.match(maskedCode10, /^TA-[0-9A-F]{8}$/);
    assert.equal(maskedCode10, maskedCode200);

    // Em modo hidden, o IP não entra no cálculo
    const hiddenCodeA = computeResultVerificationCode(sample, '177.22.14.10', 'hidden');
    const hiddenCodeB = computeResultVerificationCode(sample, '8.8.8.8', 'hidden');
    assert.equal(hiddenCodeA, hiddenCodeB);

    // Garante que "ORIGEM VERIFICADA" e "IP verificado" foram removidos de index.html e src/
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.equal(/ORIGEM VERIFICADA|IP verificado/i.test(html), false);
    for (const rel of [
      ['src', 'services', 'share-card.js'],
      ['src', 'services', 'client-network.service.js'],
      ['src', 'storage', 'history.storage.js'],
      ['src', 'ui', 'route-server-view.js']
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), ...rel), 'utf8');
      assert.equal(
        /ORIGEM VERIFICADA|IP verificado/i.test(src),
        false,
        `${rel.join('/')} não deve conter afirmações enganosas de verificação`
      );
    }
  });

  it('3. isolamento On-Net: /api/meta saudável não consulta speed.cloudflare.com/meta nem cdn-cgi/trace', async () => {
    const calledUrls = [];
    const onNetInfo = await fetchClientNetworkInfo(
      { endpoints: { meta: 'https://pop.isp.test/api/meta' } },
      {
        fetchImpl: async (url) => {
          calledUrls.push(String(url));
          if (String(url).includes('/api/meta')) {
            return /** @type {any} */ ({
              ok: true,
              json: async () => ({ ispName: 'FibraSul', clientIp: '186.200.10.5' })
            });
          }
          throw new Error(`Chamada externa indevida em On-Net: ${url}`);
        }
      }
    );

    assert.equal(onNetInfo.ok, true);
    assert.equal(onNetInfo.ip, '186.200.10.5');
    assert.equal(onNetInfo.isp, 'FibraSul');
    assert.equal(onNetInfo.source, 'on-net-meta');
    assert.deepEqual(calledUrls, ['https://pop.isp.test/api/meta']);

    // Quando não há /api/meta (deploy público), usa Cloudflare /meta e fallback cdn-cgi/trace
    const traceFallback = await fetchClientNetworkInfo(null, {
      fetchImpl: async (url) => {
        if (String(url).includes('cdn-cgi/trace')) {
          return /** @type {any} */ ({
            ok: true,
            text: async () => 'ip=201.10.20.30\ncolo=GIG\nloc=BR\n'
          });
        }
        return /** @type {any} */ ({ ok: false, status: 503 });
      }
    });
    assert.equal(traceFallback.ok, true);
    assert.equal(traceFallback.ip, '201.10.20.30');
    assert.equal(traceFallback.colo, 'GIG');
    assert.equal(traceFallback.source, 'cloudflare-trace');

    // Offline total continua sem lançar exceção
    const offline = await fetchClientNetworkInfo(null, {
      fetchImpl: async () => {
        throw new Error('Offline');
      }
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.ip, null);
  });

  it('4. catálogo padrão remove nós Clouvider, mantém Cloudflare Edge Anycast e preserva servidores do operador On-Net', async () => {
    assert.equal(GLOBAL_SPEEDTEST_SERVERS.length, 1);
    assert.equal(GLOBAL_SPEEDTEST_SERVERS[0].id, 'cloudflare-edge');
    assert.equal(GLOBAL_SPEEDTEST_SERVERS[0].isAnycast, true);
    assert.equal(
      GLOBAL_SPEEDTEST_SERVERS.some((s) => /clouvider/i.test(`${s.id} ${s.provider} ${s.endpoints?.down}`)),
      false
    );

    const serverRegSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'services', 'server-registry.service.js'),
      'utf8'
    );
    assert.equal(/clouvider/i.test(serverRegSrc), false, 'server-registry não deve conter referências a Clouvider');

    assert.equal(resolveColoLabel('GRU'), 'São Paulo (GRU)');
    assert.equal(classifyLatencyTone(18), 'good');
    assert.equal(classifyLatencyTone(60), 'warning');
    assert.equal(classifyLatencyTone(140), 'danger');
    assert.ok((computeHaversineKm(-23.55, -46.63, -30.03, -51.22) || 0) > 500);

    const catalogWithOperator = buildServerCatalog(
      {
        ispName: 'FibraSul',
        serverLabel: 'POP Matriz',
        endpoints: {
          down: '/api/down',
          up: '/api/up',
          ping: '/api/ping',
          meta: '/api/meta'
        },
        servers: [
          {
            id: 'pop-filial-02',
            name: 'POP Filial Norte',
            shortName: 'POP Norte',
            provider: 'FibraSul',
            routeType: 'on-net',
            protocol: 'testai',
            endpoints: {
              down: 'https://pop2.fibrasul.test/api/down',
              up: 'https://pop2.fibrasul.test/api/up',
              ping: 'https://pop2.fibrasul.test/api/ping',
              meta: 'https://pop2.fibrasul.test/api/meta'
            }
          }
        ]
      },
      {
        clientNetwork: {
          ok: true,
          ip: '177.10.20.30',
          ipVersion: 4,
          isp: 'FibraSul',
          asn: null,
          city: null,
          region: null,
          country: null,
          colo: null,
          latitude: null,
          longitude: null,
          source: 'on-net-meta',
          fetchedAt: ''
        }
      }
    );

    assert.equal(catalogWithOperator[0].id, 'local-on-net');
    assert.equal(catalogWithOperator[1].id, 'pop-filial-02');
    assert.equal(catalogWithOperator[2].id, 'cloudflare-edge');
    assert.equal(catalogWithOperator.length, 3);

    // Em inicialização On-Net, somente nós On-Net são sondados; rota externa permanece listada sem disparo automático
    const probedUrls = [];
    const onNetTargets = catalogWithOperator.filter((s) => s.routeType === 'on-net');
    const { servers, bestServer } = await discoverNearestServers(onNetTargets, {
      fetchImpl: async (url, init = {}) => {
        probedUrls.push(String(url));
        if (String(url).includes('pop2.fibrasul.test')) {
          await abortableDelay(30, init.signal);
        } else {
          await abortableDelay(5, init.signal);
        }
        return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
      },
      timeoutMs: 800
    });

    assert.equal(probedUrls.some((u) => u.includes('speed.cloudflare.com')), false);
    assert.ok(bestServer && bestServer.routeType === 'on-net');
    assert.equal(servers.length, 2);
  });

  it('5. Looking Glass aponta para origem local mesmo com rota externa selecionada', () => {
    const baseOnNetConfig = {
      ispName: 'FibraSul',
      serverLabel: 'POP Matriz',
      endpoints: {
        down: '/api/down',
        up: '/api/up',
        ping: '/api/ping',
        meta: '/api/meta'
      }
    };
    const externalServer = GLOBAL_SPEEDTEST_SERVERS[0];
    const effectiveExternal = buildEffectiveRuntimeConfig(baseOnNetConfig, externalServer);

    // Prova que effectiveExternal aponta para speed.cloudflare.com, enquanto baseOnNetConfig mantém origem local
    assert.equal(resolveLookingGlassApiBase(effectiveExternal), 'https://speed.cloudflare.com');
    assert.equal(resolveLookingGlassApiBase(baseOnNetConfig), '');

    // Confirma que main.js passa a configuração base (não getEffectiveRuntimeConfig) para setupLookingGlassPanel
    const mainJs = fs.readFileSync(path.join(process.cwd(), 'src', 'main.js'), 'utf8');
    assert.match(
      mainJs,
      /setupLookingGlassPanel\(\{\s*getConfig:\s*\(\)\s*=>\s*state\.baseRuntimeConfig\s*\|\|\s*getRuntimeConfig\(\)\s*\}\)/
    );
    assert.equal(
      /setupLookingGlassPanel\(\{\s*getConfig:\s*getEffectiveRuntimeConfig\s*\}\)/.test(mainJs),
      false
    );
  });

  it('6. modo hidden nunca expõe o IP na interface, card PNG, WhatsApp, TXT e Telemetria Técnica', async () => {
    const prevDoc = globalThis.document;
    const elements = new Map();
    const makeEl = (id = '') => {
      const classSet = new Set();
      return {
        id,
        textContent: '',
        disabled: false,
        dataset: {},
        children: [],
        colSpan: 1,
        classList: {
          add: (...items) => items.forEach((c) => classSet.add(c)),
          remove: (...items) => items.forEach((c) => classSet.delete(c)),
          toggle: (c, force) => (force ? classSet.add(c) : classSet.delete(c)),
          contains: (c) => classSet.has(c)
        },
        setAttribute() {},
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        removeChild(c) {
          this.children = this.children.filter((x) => x !== c);
          return c;
        }
      };
    };

    for (const id of [
      'userIpBadge',
      'userIpDot',
      'userIpText',
      'ipAddressValue',
      'ipCopyBtn',
      'ipRefreshBtn',
      'ipIspValue',
      'ipLocationValue',
      'techMetricsBody',
      'techContextGrid',
      'techSessionId'
    ]) {
      elements.set(id, makeEl(id));
    }

    try {
      globalThis.document = /** @type {any} */ ({
        getElementById: (id) => elements.get(id) || null,
        querySelectorAll: () => [],
        createElement: (tag) => makeEl(tag)
      });

      const netInfo = /** @type {any} */ ({
        ok: true,
        ip: '177.55.66.77',
        ipVersion: 4,
        isp: 'Vivo Fibra',
        asn: 'AS26599',
        city: 'São Paulo',
        country: 'BR',
        colo: 'GRU'
      });

      // Modo hidden na UI: nunca expõe IP, ISP, ASN, cidade, país ou PoP
      updateIpBadgeUI(netInfo, 'hidden');
      assert.equal(elements.get('userIpText').textContent, 'IP oculto');
      assert.equal(elements.get('ipAddressValue').textContent, 'Oculto pela privacidade');
      assert.equal(elements.get('ipIspValue').textContent, 'Oculto pela privacidade');
      assert.equal(elements.get('ipLocationValue').textContent, 'Oculto pela privacidade');
      assert.equal(elements.get('ipCopyBtn').disabled, true);
      assert.equal(elements.get('ipRefreshBtn').disabled, true);
      assert.equal(elements.get('userIpDot').classList.contains('hidden'), true);

      // Modo masked na UI: exibe IP mascarado em ambos os campos
      updateIpBadgeUI(netInfo, 'masked');
      assert.equal(elements.get('userIpText').textContent, '177.55.66.•••');
      assert.equal(elements.get('ipAddressValue').textContent, '177.55.66.•••');
      assert.equal(elements.get('ipCopyBtn').disabled, false);

      // Modo full quando explicitamente selecionado
      updateIpBadgeUI(netInfo, 'full');
      assert.equal(elements.get('userIpText').textContent, '177.55.66.77');
      assert.equal(elements.get('ipAddressValue').textContent, '177.55.66.77');

      // Telemetria Técnica com hidden não expõe o IP
      const hiddenResult = /** @type {any} */ ({
        id: 'run-hidden-1',
        timestamp: '2026-12-02T15:00:00Z',
        incomplete: false,
        durationMs: 9500,
        measurementMode: 'commercial',
        profile: { id: 'standard', label: 'Padrão' },
        context: { linkType: 'ethernet', contractedMbps: 500, notes: '' },
        network: { ip: '177.55.66.77', ipShareMode: 'hidden', isp: 'Vivo Fibra' },
        server: { id: 'cloudflare-edge', label: 'Cloudflare', protocol: 'cloudflare' },
        metrics: {
          download: { value: 450, status: METRIC_STATUS.MEASURED, unit: 'Mbps' },
          upload: { value: 220, status: METRIC_STATUS.MEASURED, unit: 'Mbps' },
          ping: { value: 11, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          jitter: { value: 1.5, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          downloadLatency: { value: 18, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          uploadLatency: { value: 16, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          downloadJitter: { value: 2.1, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          uploadJitter: { value: 1.9, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          downloadLatencyDelta: { value: 7, status: METRIC_STATUS.MEASURED, unit: 'ms' },
          uploadLatencyDelta: { value: 5, status: METRIC_STATUS.MEASURED, unit: 'ms' }
        },
        stats: {
          download: { count: 4, min: 420, p10: 425, p50: 440, mean: 442, p90: 450, p95: 455, max: 460, stdDev: 10, cv: 0.02 },
          upload: { count: 4, min: 200, p10: 205, p50: 215, mean: 216, p90: 220, p95: 222, max: 225, stdDev: 6, cv: 0.03 },
          unloadedLatency: { count: 8, min: 10, p10: 10, p50: 11, mean: 11, p90: 12, p95: 12, max: 13, stdDev: 1, cv: 0.08 },
          downloadLatency: null,
          uploadLatency: null
        },
        transfer: { totalDownloadBytes: 100_000_000, totalUploadBytes: 50_000_000, totalBytes: 150_000_000 },
        series: {
          downloadPoints: [{ index: 0, bps: 450e6, mbps: 450, elapsedMs: 1200 }],
          uploadPoints: [{ index: 0, bps: 220e6, mbps: 220, elapsedMs: 1200 }],
          unloadedLatencyPoints: [{ index: 0, ms: 11 }],
          downloadLatencyPoints: [{ index: 0, ms: 18 }],
          uploadLatencyPoints: [{ index: 0, ms: 16 }]
        }
      });

      renderTechnicalPanel(hiddenResult);
      const ctxTexts = elements
        .get('techContextGrid')
        .children.flatMap((item) => item.children.map((c) => c.textContent));
      assert.equal(ctxTexts.some((t) => t.includes('177.55.66')), false);
      assert.ok(ctxTexts.includes('Oculto'));

      const hiddenCfg = { ispName: 'TestAi', serverLabel: 'Cloudflare', clientNetwork: netInfo, ipShareMode: 'hidden' };
      const summaryHidden = buildShareSummaryText(hiddenResult, hiddenCfg);
      assert.equal(summaryHidden.includes('177.55.66'), false);

      const diag = evaluateConnection(hiddenResult);
      const gaming = evaluateGamingReadiness(hiddenResult);
      const txtHidden = buildTechnicalReportTxt(hiddenResult, diag, gaming, '', hiddenCfg);
      assert.equal(txtHidden.includes('177.55.66'), false);

      const drawnHidden = [];
      const fakeBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
      await renderShareCardBlob(hiddenResult, hiddenCfg, {
        createCanvas: (w, h) => ({
          width: w,
          height: h,
          getContext: () => ({
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            font: '',
            textAlign: 'left',
            beginPath() {},
            moveTo() {},
            lineTo() {},
            quadraticCurveTo() {},
            closePath() {},
            fill() {},
            stroke() {},
            fillRect() {},
            fillText(t) {
              drawnHidden.push(String(t));
            },
            createRadialGradient: () => ({ addColorStop() {} })
          }),
          toBlob: (cb) => cb(fakeBlob)
        })
      });
      assert.equal(drawnHidden.some((t) => t.includes('177.55.66')), false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('7. histórico nunca salva o IP completo e valida custom server + preservação do motor', async () => {
    const ssrf = validateCustomServerInput('http://169.254.169.254/latest/meta-data');
    assert.equal(ssrf.valid, false);
    const customTestAi = await probeCustomServer('speed.meuprovedor.test', {
      fetchImpl: async (url) => {
        if (String(url).includes('/api/ping')) {
          return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
        }
        return /** @type {any} */ ({ ok: false, status: 404, headers: new Headers(), text: async () => '' });
      }
    });
    assert.equal(customTestAi.ok, true);
    assert.equal(customTestAi.server?.protocol, 'testai');

    const mem = createMemoryStorage();
    saveServerSelection('manual', 'custom-speed.meuprovedor.test', mem);
    assert.deepEqual(loadSavedServerSelection(mem), {
      mode: 'manual',
      serverId: 'custom-speed.meuprovedor.test'
    });
    if (customTestAi.server) {
      saveCustomServers([customTestAi.server], mem);
      assert.equal(loadCustomServers(mem).length, 1);
    }

    const origLightOpts = TEST_PROFILES.light.options;
    TEST_PROFILES.light.options = {
      ...origLightOpts,
      idlePingCount: 3,
      idlePingIntervalMs: 5,
      maxIdleLatencyMs: 200,
      pingTimeoutMs: 100,
      loadedLatencyThrottle: 80,
      downloadDurationMs: 460,
      uploadDurationMs: 460,
      sampleIntervalMs: 40,
      rollingWindowMs: 200,
      rampDiscardMs: 40,
      downloadConcurrency: 1,
      uploadConcurrency: 1
    };

    try {
      const effectiveCfg = buildEffectiveRuntimeConfig(
        undefined,
        GLOBAL_SPEEDTEST_SERVERS[0],
        {
          ok: true,
          ip: '177.55.66.77',
          ipVersion: 4,
          isp: 'Vivo Fibra',
          asn: 'AS26599',
          city: 'São Paulo',
          region: 'SP',
          country: 'BR',
          colo: 'GRU',
          latitude: -23.55,
          longitude: -46.63,
          source: 'cloudflare-meta',
          fetchedAt: ''
        }
      );
      assert.equal(effectiveCfg.ipShareMode, 'masked');

      const mockFetch = async (url, init = {}) => {
        const parsed = new URL(String(url));
        if (parsed.searchParams.get('bytes') === '0') {
          return /** @type {any} */ ({ ok: true, status: 200, headers: new Headers(), text: async () => '' });
        }
        if (init.method === 'POST') {
          await abortableDelay(15, init.signal);
          return /** @type {any} */ ({ ok: true, status: 200, headers: new Headers(), text: async () => '' });
        }
        await abortableDelay(15, init.signal);
        return /** @type {any} */ ({
          ok: true,
          status: 200,
          headers: new Headers(),
          arrayBuffer: async () => new Uint8Array(64_000).buffer
        });
      };

      const result = await new Promise((resolve, reject) => {
        const svc = new SpeedTestService(
          {
            onFinish: resolve,
            onError: (e) => reject(new Error(e?.message || 'Erro'))
          },
          { fetchImpl: mockFetch, runtimeConfig: effectiveCfg }
        );
        svc.start('light', {
          network: { ip: '177.55.66.77', ipShareMode: 'masked', isp: 'Vivo Fibra' },
          server: { id: 'cloudflare-edge', label: effectiveCfg.serverLabel, protocol: 'cloudflare' }
        });
      });

      // Registro histórico nunca armazena o IP do usuário
      const diag = evaluateConnection(result);
      const gaming = evaluateGamingReadiness(result);
      const rec = toHistoryRecord(result, diag, gaming, effectiveCfg);
      const histJson = exportHistoryJson([rec]);
      const histCsv = exportHistoryCsv([rec]);
      assert.equal('network' in rec, false);
      assert.equal(histJson.includes('177.55.66.77'), false);
      assert.equal(histCsv.includes('177.55.66.77'), false);

      // Resumo e Card PNG no modo padrão masked usam IP mascarado e rótulos honestos
      const summaryMasked = buildShareSummaryText(result, effectiveCfg);
      assert.match(summaryMasked, /IP da sessão:\s*177\.55\.66\.••• \(Vivo Fibra\)/);
      assert.match(summaryMasked, /Sessão:\s*#TA-[0-9A-F]{8}/);
      assert.equal(summaryMasked.includes('177.55.66.77'), false);

      const drawnTexts = [];
      const fakeBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
      await renderShareCardBlob(result, effectiveCfg, {
        createCanvas: (w, h) => ({
          width: w,
          height: h,
          getContext: () => ({
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            font: '',
            textAlign: 'left',
            beginPath() {},
            moveTo() {},
            lineTo() {},
            quadraticCurveTo() {},
            closePath() {},
            fill() {},
            stroke() {},
            fillRect() {},
            fillText(t) {
              drawnTexts.push(String(t));
            },
            createRadialGradient: () => ({ addColorStop() {} })
          }),
          toBlob: (cb) => cb(fakeBlob)
        })
      });
      assert.ok(drawnTexts.some((t) => t.includes('IP DA SESSÃO · 177.55.66.•••')));
      assert.equal(drawnTexts.some((t) => t.includes('177.55.66.77')), false);
      assert.equal(drawnTexts.some((t) => /ORIGEM VERIFICADA/i.test(t)), false);
    } finally {
      TEST_PROFILES.light.options = origLightOpts;
    }
  });

  it('8. selo updateRouteOriginBadge preserva comportamento para custom e regional', () => {
    const prevDoc = globalThis.document;
    const textEl = { textContent: '' };
    const pingChip = {
      textContent: '',
      classes: new Set(['hidden']),
      classList: {
        add: (c) => pingChip.classes.add(c),
        remove: (c) => pingChip.classes.delete(c)
      }
    };
    const badgeClasses = new Set();
    const badgeEl = {
      textContent: '',
      setAttribute() {},
      classList: {
        toggle(c, force) {
          if (force) badgeClasses.add(c);
          else badgeClasses.delete(c);
        }
      }
    };

    try {
      globalThis.document = /** @type {any} */ ({
        getElementById(id) {
          if (id === 'routeOriginBadge') return badgeEl;
          if (id === 'routeOriginText') return textEl;
          if (id === 'routePingChip') return pingChip;
          return null;
        }
      });

      updateRouteOriginBadge(
        { ispName: 'TestAi' },
        'off-net-fallback',
        {
          selectedServer: /** @type {any} */ ({
            id: 'custom-speed-isp-test',
            shortName: 'speed.isp.test',
            name: 'speed.isp.test (Custom)',
            isCustom: true,
            pingMs: 14.2,
            routeType: 'off-net-fallback'
          })
        }
      );

      assert.equal(textEl.textContent, 'Servidor Custom • speed.isp.test');
      assert.equal(badgeClasses.has('is-custom-route'), true);
      assert.equal(pingChip.textContent, '14 ms');
      assert.equal(pingChip.classes.has('hidden'), false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('9. isolamento On-Net estrito: nunca faz fallback para Cloudflare quando /api/meta falha ou está ausente', async () => {
    const baseOnNet = {
      ispName: 'FibraSul',
      serverLabel: 'POP Matriz',
      endpoints: {
        down: '/api/down',
        up: '/api/up',
        ping: '/api/ping',
        meta: 'https://pop.fibrasul.test/api/meta'
      }
    };

    // 9a. HTTP 500
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(baseOnNet, {
        fetchImpl: async (url) => {
          calledUrls.push(String(url));
          return /** @type {any} */ ({ ok: false, status: 500 });
        }
      });
      assert.deepEqual(calledUrls, ['https://pop.fibrasul.test/api/meta']);
      assert.equal(info.ok, false);
      assert.equal(info.ip, null);
      assert.equal(info.source, 'unavailable');
    }

    // 9b. Timeout / Abort
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(baseOnNet, {
        timeoutMs: 20,
        fetchImpl: (url, init) => {
          calledUrls.push(String(url));
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), {
              once: true
            });
          });
        }
      });
      assert.deepEqual(calledUrls, ['https://pop.fibrasul.test/api/meta']);
      assert.equal(info.ok, false);
      assert.equal(info.ip, null);
      assert.equal(info.source, 'unavailable');
    }

    // 9c. JSON inválido
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(baseOnNet, {
        fetchImpl: async (url) => {
          calledUrls.push(String(url));
          return /** @type {any} */ ({
            ok: true,
            status: 200,
            json: async () => {
              throw new SyntaxError('Unexpected token');
            }
          });
        }
      });
      assert.deepEqual(calledUrls, ['https://pop.fibrasul.test/api/meta']);
      assert.equal(info.ok, false);
      assert.equal(info.ip, null);
      assert.equal(info.source, 'unavailable');
    }

    // 9d. Resposta 200 sem clientIp
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(baseOnNet, {
        fetchImpl: async (url) => {
          calledUrls.push(String(url));
          return /** @type {any} */ ({
            ok: true,
            status: 200,
            json: async () => ({ ispName: 'FibraSul' })
          });
        }
      });
      assert.deepEqual(calledUrls, ['https://pop.fibrasul.test/api/meta']);
      assert.equal(info.ok, false);
      assert.equal(info.ip, null);
      assert.equal(info.source, 'unavailable');
    }

    // 9e. Endpoint meta não configurado em instalação On-Net
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(
        {
          ispName: 'FibraSul',
          serverLabel: 'POP Matriz',
          endpoints: { down: '/api/down', up: '/api/up', ping: '/api/ping', meta: null }
        },
        {
          fetchImpl: async (url) => {
            calledUrls.push(String(url));
            return /** @type {any} */ ({ ok: true, json: async () => ({ clientIp: '1.2.3.4' }) });
          }
        }
      );
      assert.deepEqual(calledUrls, []);
      assert.equal(info.ok, false);
      assert.equal(info.ip, null);
      assert.equal(info.source, 'unavailable');
    }

    // 9f. Somente allowExternalFallback explícito (true) permite consulta externa em On-Net
    {
      const calledUrls = [];
      const info = await fetchClientNetworkInfo(baseOnNet, {
        allowExternalFallback: true,
        fetchImpl: async (url) => {
          const s = String(url);
          calledUrls.push(s);
          if (s.includes('/api/meta')) return /** @type {any} */ ({ ok: false, status: 500 });
          if (s.includes('speed.cloudflare.com/meta')) {
            return /** @type {any} */ ({
              ok: true,
              json: async () => ({ clientIp: '200.160.2.3', asOrganization: 'TestNet', asn: 26599, colo: 'GRU' })
            });
          }
          return /** @type {any} */ ({ ok: false, status: 404 });
        }
      });
      assert.deepEqual(calledUrls, [
        'https://pop.fibrasul.test/api/meta',
        'https://speed.cloudflare.com/meta'
      ]);
      assert.equal(info.ok, true);
      assert.equal(info.source, 'cloudflare-meta');
    }
  });

  it('10. mergeRuntimeConfig preserva e sanitiza servers[] do operador e mantém rótulo correto do nó secundário', () => {
    // Config sem servers continua idêntico ao DEFAULT_RUNTIME_CONFIG
    assert.deepEqual(mergeRuntimeConfig(null), DEFAULT_RUNTIME_CONFIG);

    const merged = mergeRuntimeConfig({
      ispName: 'FibraSul',
      serverLabel: 'POP Matriz',
      endpoints: {
        down: '/api/down',
        up: '/api/up',
        ping: '/api/ping',
        meta: '/api/meta'
      },
      servers: [
        {
          id: 'pop-filial-02',
          name: 'POP Filial Norte',
          shortName: 'POP Norte',
          city: 'Joinville',
          country: 'BR',
          routeType: 'on-net',
          protocol: 'testai',
          arbitraryField: 'should-be-stripped',
          endpoints: {
            down: 'https://pop2.fibrasul.test/api/down',
            up: 'https://pop2.fibrasul.test/api/up',
            ping: 'https://pop2.fibrasul.test/api/ping'
          }
        },
        {
          id: 'insecure-http',
          name: 'Insecure',
          routeType: 'on-net',
          endpoints: {
            down: 'http://insecure.example/down',
            up: 'http://insecure.example/up'
          }
        },
        {
          id: 'xss-scheme',
          name: 'Bad Scheme',
          endpoints: {
            down: 'javascript:alert(1)',
            up: 'https://valid.example/up'
          }
        }
      ]
    });

    assert.equal(merged.servers?.length, 1);
    assert.equal(merged.servers?.[0].id, 'pop-filial-02');
    assert.equal('arbitraryField' in /** @type {any} */ (merged.servers?.[0]), false);

    const catalog = buildServerCatalog(merged);
    assert.deepEqual(
      catalog.map((s) => s.id),
      ['local-on-net', 'pop-filial-02', 'cloudflare-edge']
    );

    const primaryEff = buildEffectiveRuntimeConfig(merged, catalog[0]);
    const secondaryEff = buildEffectiveRuntimeConfig(merged, catalog[1]);
    assert.equal(primaryEff.serverLabel, 'POP Matriz');
    assert.equal(secondaryEff.serverLabel, 'POP Norte');
    assert.equal(secondaryEff.endpoints.down, 'https://pop2.fibrasul.test/api/down');

    const prevDoc = globalThis.document;
    const textEl = { textContent: '' };
    const badgeEl = { textContent: '', setAttribute() {}, classList: { toggle() {} } };
    try {
      globalThis.document = /** @type {any} */ ({
        getElementById(id) {
          if (id === 'routeOriginBadge') return badgeEl;
          if (id === 'routeOriginText') return textEl;
          return null;
        }
      });
      updateRouteOriginBadge(secondaryEff, 'on-net', { selectedServer: catalog[1] });
      assert.equal(textEl.textContent, 'Servidor Local • POP Norte');
    } finally {
      globalThis.document = prevDoc;
    }

    const fakeResult = /** @type {any} */ ({
      id: 'run-pop-norte',
      timestamp: '2026-12-02T16:00:00Z',
      durationMs: 8000,
      routeType: 'on-net',
      measurementMode: 'commercial',
      profile: { id: 'standard', label: 'Padrão' },
      context: { linkType: 'cabo', contractedMbps: 600, notes: '' },
      server: { id: 'pop-filial-02', label: secondaryEff.serverLabel, protocol: 'testai' },
      transfer: { totalDownloadBytes: 1000, totalUploadBytes: 1000, totalBytes: 2000 },
      metrics: {
        download: { value: 550, status: METRIC_STATUS.MEASURED },
        upload: { value: 300, status: METRIC_STATUS.MEASURED },
        ping: { value: 6, status: METRIC_STATUS.MEASURED },
        jitter: { value: 1, status: METRIC_STATUS.MEASURED },
        downloadLatency: { value: 9, status: METRIC_STATUS.MEASURED },
        uploadLatency: { value: 10, status: METRIC_STATUS.MEASURED },
        downloadLatencyDelta: { value: 3, status: METRIC_STATUS.MEASURED },
        uploadLatencyDelta: { value: 4, status: METRIC_STATUS.MEASURED },
        downloadJitter: { value: 1.2, status: METRIC_STATUS.MEASURED },
        uploadJitter: { value: 1.3, status: METRIC_STATUS.MEASURED }
      },
      stats: { download: { p50: 540, p90: 550 }, upload: { p50: 295, p90: 300 } }
    });

    const rec = toHistoryRecord(fakeResult, evaluateConnection(fakeResult), evaluateGamingReadiness(fakeResult), secondaryEff);
    assert.equal(rec.serverLabel, 'POP Norte');
    const txt = buildTechnicalReportTxt(fakeResult, evaluateConnection(fakeResult), evaluateGamingReadiness(fakeResult), '', secondaryEff);
    assert.ok(txt.includes('POP Norte (FibraSul · Servidor Local On-Net)'));
  });

  it('11. validação/mascaramento IP rejeita 0.0.0.0, ::, ::1 e fe80::1 e trata IPv4-translated e formatos IPv6', () => {
    // Rejeitados como IP de cliente utilizável, mas sem quebrar bloqueio SSRF de hosts privados
    for (const nonClientIp of ['0.0.0.0', '::', '::1', 'fe80::1', 'FE80::1']) {
      assert.equal(isUsableClientIp(nonClientIp), false, `${nonClientIp} não deve ser aceito como IP público de cliente`);
      assert.equal(formatClientIpForDisplay(nonClientIp, 'full'), null);
      assert.equal(formatClientIpForDisplay(nonClientIp, 'masked'), null);
      assert.equal(formatClientIpForDisplay(nonClientIp, 'hidden'), null);
      assert.equal(parseCloudflareTrace(`ip=${nonClientIp}\ncolo=GRU\n`).ip, null);
    }

    // Proteção Anti-SSRF para custom server continua bloqueando loopback/unspecified/link-local
    assert.equal(validateCustomServerInput('https://[::1]/').valid, false);
    assert.equal(validateCustomServerInput('https://0.0.0.0/').valid, false);
    assert.equal(validateCustomServerInput('https://[fe80::1]/').valid, false);

    // IPv4-translated RFC 2765 (::ffff:0:192.0.2.128) sem expor último octeto
    assert.equal(isUsableClientIp('::ffff:0:192.0.2.128'), true);
    assert.equal(
      formatClientIpForDisplay('::ffff:0:192.0.2.128', 'masked'),
      '::ffff:0:192.0.2.•••'
    );

    // IPv6 completos, comprimidos, maiúsculos e IPv4-mapped preservados
    assert.equal(
      formatClientIpForDisplay('2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'masked'),
      '2001:db8:85a3::••••'
    );
    assert.equal(formatClientIpForDisplay('2001:DB8::ABCD', 'masked'), '2001:db8:0::••••');
    assert.equal(
      formatClientIpForDisplay('0:0:0:0:0:ffff:192.0.2.128', 'masked'),
      '::ffff:192.0.2.•••'
    );
    assert.equal(isUsableClientIp('200.160.2.3'), true);
    assert.equal(isUsableClientIp('2804:14c:10:8000::1'), true);

    // Formatos inválidos unificados via expandIpv6ToEightGroups
    for (const bad of [
      ':192.0.2.128',
      '1:2:3:4:5:6::192.0.2.128',
      '2001:db8::192.0.2.128:1',
      'fe80::1%eth0',
      '2001:db8:::1',
      '2001:db8::1::2',
      '2001:db8::g123'
    ]) {
      assert.equal(getIpVersion(bad), 0, `${bad} deve ter versão 0`);
      assert.equal(isUsableClientIp(bad), false);
    }
  });

  it('12. modo hidden evita coleta automática no boot, oculta metadados e relatórios respeitam o modo atual sem mutação', () => {
    assert.equal(shouldAutoFetchClientNetwork(IP_SHARE_MODES.HIDDEN), false);
    assert.equal(shouldAutoFetchClientNetwork(IP_SHARE_MODES.MASKED), true);
    assert.equal(shouldAutoFetchClientNetwork(IP_SHARE_MODES.FULL), true);

    const resultWithoutIp = /** @type {any} */ ({
      id: 'run-no-ip-1',
      timestamp: '2026-12-02T16:10:00Z',
      incomplete: false,
      durationMs: 7000,
      measurementMode: 'commercial',
      profile: { id: 'standard', label: 'Padrão' },
      context: { linkType: 'cabo', contractedMbps: 500, notes: '' },
      server: { id: 'cloudflare-edge', label: 'Cloudflare', protocol: 'cloudflare' },
      transfer: { totalDownloadBytes: 50_000_000, totalUploadBytes: 25_000_000, totalBytes: 75_000_000 },
      metrics: {
        download: { value: 400, status: METRIC_STATUS.MEASURED, unit: 'Mbps' },
        upload: { value: 200, status: METRIC_STATUS.MEASURED, unit: 'Mbps' },
        ping: { value: 12, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        jitter: { value: 1.5, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        downloadLatency: { value: 16, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        uploadLatency: { value: 18, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        downloadJitter: { value: 2.0, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        uploadJitter: { value: 2.2, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        downloadLatencyDelta: { value: 4, status: METRIC_STATUS.MEASURED, unit: 'ms' },
        uploadLatencyDelta: { value: 6, status: METRIC_STATUS.MEASURED, unit: 'ms' }
      },
      stats: {
        download: { count: 4, min: 380, p10: 385, p50: 395, mean: 394, p90: 400, p95: 405, max: 410, stdDev: 5, cv: 0.01 },
        upload: { count: 4, min: 180, p10: 185, p50: 195, mean: 194, p90: 200, p95: 202, max: 205, stdDev: 4, cv: 0.02 },
        unloadedLatency: { count: 5, min: 11, p10: 11, p50: 12, mean: 12, p90: 13, p95: 13, max: 14, stdDev: 1, cv: 0.05 },
        downloadLatency: null,
        uploadLatency: null
      },
      series: {
        downloadPoints: [{ index: 0, bps: 400e6, mbps: 400, elapsedMs: 1200 }],
        uploadPoints: [{ index: 0, bps: 200e6, mbps: 200, elapsedMs: 1200 }],
        unloadedLatencyPoints: [{ index: 0, ms: 12 }],
        downloadLatencyPoints: [{ index: 0, ms: 16 }],
        uploadLatencyPoints: [{ index: 0, ms: 18 }]
      }
    });

    const diag = evaluateConnection(resultWithoutIp);
    const gaming = evaluateGamingReadiness(resultWithoutIp);
    const cfgMasked = {
      ispName: 'TestAi',
      serverLabel: 'Cloudflare',
      ipShareMode: 'masked',
      clientNetwork: { ip: '200.160.2.3', isp: 'ISP Teste', asn: 'AS1234', city: 'Curitiba', country: 'BR', colo: 'CWB' }
    };
    const cfgHidden = { ...cfgMasked, ipShareMode: 'hidden', clientNetwork: null };

    assert.match(buildTechnicalReportTxt(resultWithoutIp, diag, gaming, '', cfgMasked), /200\.160\.2\.•••/);
    const hiddenTxt = buildTechnicalReportTxt(resultWithoutIp, diag, gaming, '', cfgHidden);
    assert.equal(hiddenTxt.includes('200.160.2'), false);
    assert.equal(hiddenTxt.includes('IP da Sessão'), false);

    // Garante que main.js não injeta IP no resultado do motor e passa modo explicitamente em copyReportBtn / downloadTxtBtn
    const mainJs = fs.readFileSync(path.join(process.cwd(), 'src', 'main.js'), 'utf8');
    assert.equal(mainJs.includes('shouldAutoFetchClientNetwork(state.ipShareMode)'), true);
    assert.equal(/speedTestService\.start\([^)]*\bnetwork\s*:/.test(mainJs), false);
    assert.match(mainJs, /buildResultAndConfigForExport\(state\.lastResult\)/);
  });

  it('13. polimentos de UX da Etapa A: Cloudflare Sob demanda em On-Net, sem flicker de IP no boot e transparência do botão Mais próximo', () => {
    const prevDoc = globalThis.document;
    const makeEl = (tagName = '', id = '') => {
      const classSet = new Set();
      const attrs = new Map();
      return {
        tagName,
        id,
        textContent: '',
        className: '',
        disabled: false,
        dataset: {},
        children: [],
        value: '',
        get firstChild() {
          return this.children[0] || null;
        },
        classList: {
          add: (...items) => items.forEach((c) => classSet.add(c)),
          remove: (...items) => items.forEach((c) => classSet.delete(c)),
          toggle: (c, force) => (force === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : force ? classSet.add(c) : classSet.delete(c)),
          contains: (c) => classSet.has(c)
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        addEventListener() {},
        querySelector(sel) {
          if (sel === '.btn-label') {
            return this.children.find((c) => String(c.className).includes('btn-label')) || null;
          }
          return null;
        },
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        removeChild(c) {
          this.children = this.children.filter((x) => x !== c);
          return c;
        }
      };
    };

    const elements = new Map();
    for (const id of [
      'serverList',
      'routeOriginBadge',
      'userIpBadge',
      'userIpDot',
      'userIpText',
      'ipAddressValue',
      'ipCopyBtn',
      'ipRefreshBtn',
      'ipIspValue',
      'ipLocationValue',
      'serverSelectorPopover',
      'ipIdentityPopover',
      'closeServerPopoverBtn',
      'closeIpPopoverBtn',
      'autoDetectServersBtn',
      'autoSelectServerBtn',
      'autoBestServerMeta',
      'serverRegionLabel',
      'customServerForm',
      'customServerInput',
      'customServerBtn',
      'customServerFeedback'
    ]) {
      elements.set(id, makeEl('div', id));
    }
    const autoBtnLabel = makeEl('span', '');
    autoBtnLabel.className = 'btn-label';
    autoBtnLabel.textContent = 'Mais próximo';
    elements.get('autoDetectServersBtn').appendChild(autoBtnLabel);

    const findTexts = (node) => {
      const out = [];
      if (node.textContent) out.push(node.textContent);
      for (const c of node.children || []) out.push(...findTexts(c));
      return out;
    };

    try {
      globalThis.document = /** @type {any} */ ({
        getElementById: (id) => elements.get(id) || null,
        querySelectorAll: () => [],
        createElement: (tag) => makeEl(tag),
        addEventListener() {}
      });

      const unprobedServers = /** @type {any[]} */ ([
        {
          id: 'local-on-net',
          name: 'POP Matriz',
          shortName: 'POP Matriz',
          provider: 'FibraSul',
          protocol: 'testai',
          routeType: 'on-net',
          pingMs: null,
          reachable: null,
          tone: 'neutral'
        },
        {
          id: 'cloudflare-edge',
          name: 'Cloudflare Edge (Anycast Global)',
          shortName: 'Cloudflare',
          provider: 'Cloudflare',
          region: 'Anycast Global',
          protocol: 'cloudflare',
          routeType: 'off-net-fallback',
          isAnycast: true,
          pingMs: null,
          reachable: null,
          tone: 'neutral'
        }
      ]);

      // 1a. On-Net parado (sem varredura): Cloudflare Edge não mostra "Sondando...", mostra "Sob demanda"
      renderServerList(unprobedServers, { isScanningServers: false, isOnNetBase: true });
      const textsStopped = findTexts(elements.get('serverList'));
      assert.equal(textsStopped.includes('Sondando...'), false);
      assert.ok(textsStopped.includes('Sob demanda'));
      assert.ok(textsStopped.includes('Não sondado'));

      // 1b. Boot On-Net (isScanningServers: true, isScanningExternal: false): só On-Net mostra "Sondando..."
      renderServerList(unprobedServers, {
        isScanningServers: true,
        isOnNetBase: true,
        isScanningExternal: false
      });
      const textsBootOnNet = findTexts(elements.get('serverList'));
      assert.equal(textsBootOnNet.filter((t) => t === 'Sondando...').length, 1);
      assert.ok(textsBootOnNet.includes('Sob demanda'));

      // 1c. Varredura externa explícita em On-Net: Cloudflare Edge passa a mostrar "Sondando..."
      renderServerList(unprobedServers, {
        isScanningServers: true,
        isOnNetBase: true,
        isScanningExternal: true
      });
      const textsExtScan = findTexts(elements.get('serverList'));
      assert.equal(textsExtScan.filter((t) => t === 'Sondando...').length, 2);

      // 1d. Deploy público parado sem sondagem: mostra "Não sondado"
      renderServerList([unprobedServers[1]], { isScanningServers: false, isOnNetBase: false });
      assert.ok(findTexts(elements.get('serverList')).includes('Não sondado'));

      // 2 e 3. Controller syncUI preserva "Detectando..." (sem flicker) e rotula botão em On-Net
      let mockState = {
        servers: unprobedServers,
        selectedServerId: 'local-on-net',
        selectionMode: /** @type {'auto' | 'manual'} */ ('auto'),
        clientNetwork: null,
        ipShareMode: /** @type {'full' | 'masked' | 'hidden'} */ ('masked'),
        isLoadingClientNetwork: true,
        isScanningServers: true,
        isScanningExternal: false,
        isOnNetBase: true
      };

      const controller = createRouteServerController({
        getState: () => mockState,
        isRunning: () => false,
        onSelectAuto() {},
        onSelectServer() {},
        async onRescanServers() {},
        async onAddCustomServer() {
          return { ok: false };
        },
        onRemoveCustomServer() {},
        async onRefreshIp() {},
        onChangeIpShareMode() {}
      });

      controller.syncUI();
      assert.equal(elements.get('userIpText').textContent, 'Detectando...');
      assert.equal(elements.get('ipAddressValue').textContent, 'Detectando...');
      assert.equal(autoBtnLabel.textContent, 'Sondar (+ externas)');
      const hintOnNet = elements.get('autoDetectServersBtn').getAttribute('title') || '';
      assert.match(hintOnNet, /Cloudflare Edge/i);
      assert.match(hintOnNet, /servidores externos/i);

      // Em hidden, loading continua oculto pela privacidade
      mockState = { ...mockState, ipShareMode: 'hidden', isLoadingClientNetwork: true };
      controller.syncUI();
      assert.equal(elements.get('userIpText').textContent, 'IP oculto');
      assert.equal(elements.get('ipAddressValue').textContent, 'Oculto pela privacidade');

      // Em deploy público, botão mantém "Mais próximo"
      mockState = { ...mockState, ipShareMode: 'masked', isLoadingClientNetwork: false, isOnNetBase: false };
      controller.syncUI();
      assert.equal(autoBtnLabel.textContent, 'Mais próximo');
      assert.equal(elements.get('userIpText').textContent, 'IP indisponível');
    } finally {
      globalThis.document = prevDoc;
    }
  });

  /**
   * Harness isolado para importar `src/main.js` e testar janelas de inicialização e
   * condições de corrida assíncronas entre consultas de IP e troca para modo `hidden`.
   */
  async function mountMainWithMock({ initialMode = 'masked', fetchHandler }) {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevStorage = globalThis.localStorage;
    const prevFetch = globalThis.fetch;
    const prevGetComputedStyle = globalThis.getComputedStyle;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;

    const storageMap = new Map();
    if (initialMode) {
      storageMap.set('testai_ip_share_mode_v1', initialMode);
    }

    const elements = new Map();
    const makeDomNode = (tagName = 'div', id = '') => {
      const classSet = new Set();
      const attrs = new Map();
      const listeners = new Map();
      return {
        tagName,
        id,
        textContent: '',
        value: '',
        disabled: false,
        dataset: {},
        style: { setProperty() {}, width: '', height: '' },
        parentElement: null,
        children: [],
        get firstChild() {
          return this.children[0] || null;
        },
        classList: {
          add: (...items) => items.forEach((c) => classSet.add(c)),
          remove: (...items) => items.forEach((c) => classSet.delete(c)),
          toggle: (c, force) =>
            force === undefined
              ? classSet.has(c)
                ? classSet.delete(c)
                : classSet.add(c)
              : force
                ? classSet.add(c)
                : classSet.delete(c),
          contains: (c) => classSet.has(c)
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        addEventListener(ev, fn) {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        async dispatchClick(extra = {}) {
          const list = listeners.get('click') || [];
          for (const fn of list) {
            await fn({ stopPropagation() {}, preventDefault() {}, target: this, ...extra });
          }
        },
        querySelector() {
          return null;
        },
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        removeChild(c) {
          this.children = this.children.filter((x) => x !== c);
          return c;
        },
        contains() {
          return true;
        },
        closest() {
          return null;
        },
        scrollIntoView() {},
        getBoundingClientRect() {
          return { width: 400, height: 180 };
        },
        getContext() {
          return {
            setTransform() {},
            clearRect() {},
            fillText() {},
            measureText: () => ({ width: 40 }),
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            fillRect() {},
            arc() {},
            fill() {},
            closePath() {},
            save() {},
            restore() {}
          };
        }
      };
    };

    const getEl = (id) => {
      if (!elements.has(id)) {
        const node = makeDomNode('div', id);
        if (id === 'profileSelect') node.value = 'light';
        if (id === 'userIpText') node.textContent = 'Detectando...';
        elements.set(id, node);
      }
      return elements.get(id);
    };

    const privacyBtns = ['full', 'masked', 'hidden'].map((mode) => {
      const btn = makeDomNode('button', `privacy-${mode}`);
      btn.dataset = { ipShareMode: mode };
      return btn;
    });

    const winListeners = new Map();
    const intervals = [];

    globalThis.localStorage = /** @type {any} */ ({
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    });
    globalThis.fetch = fetchHandler;
    globalThis.getComputedStyle = /** @type {any} */ (() => ({ getPropertyValue: () => '' }));
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.window = /** @type {any} */ ({
      ...prevWindow,
      location: { origin: 'https://pop.fibrasul.test', hostname: 'pop.fibrasul.test', search: '' },
      addEventListener(ev, fn) {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
      setInterval: (fn, ms) => {
        const id = setInterval(fn, ms);
        intervals.push(id);
        return id;
      },
      clearInterval: (id) => clearInterval(id),
      devicePixelRatio: 1
    });
    globalThis.document = /** @type {any} */ ({
      readyState: 'complete',
      documentElement: getEl('html'),
      body: getEl('body'),
      hidden: false,
      title: 'TestAi',
      addEventListener() {},
      getElementById: (id) => getEl(id),
      querySelectorAll(sel) {
        if (sel === '.ip-privacy-btn') return privacyBtns;
        return [];
      },
      createElement: (tag) => makeDomNode(tag),
      createTextNode: (t) => ({ t })
    });

    const cleanup = () => {
      intervals.forEach((id) => clearInterval(id));
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.localStorage = prevStorage;
      globalThis.fetch = prevFetch;
      globalThis.getComputedStyle = prevGetComputedStyle;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    };

    const uniqueTag = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await import(`../src/main.js?raceTest=${uniqueTag}`);

    return {
      elements,
      getEl,
      privacyBtns: {
        full: privacyBtns[0],
        masked: privacyBtns[1],
        hidden: privacyBtns[2]
      },
      storageMap,
      winListeners,
      cleanup
    };
  }

  function createDeferred() {
    /** @type {(v?: any) => void} */
    let resolve = () => {};
    /** @type {(e?: any) => void} */
    let reject = () => {};
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  const flushMicrotasks = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  };

  it('14. corrige janela inicial antes do config.json e impede que resposta atrasada em refreshClientNetworkAndServers restaure IP após troca para hidden', async () => {
    // 14a. Boot em hidden: exibe "IP oculto" imediatamente e nunca consulta /api/meta
    {
      const cfgDeferred = createDeferred();
      const metaCalls = [];
      const harness = await mountMainWithMock({
        initialMode: 'hidden',
        fetchHandler: async (url) => {
          const s = String(url);
          if (s.includes('config.json')) return cfgDeferred.promise;
          if (s.includes('/api/meta')) metaCalls.push(s);
          return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
        }
      });

      try {
        // Antes mesmo do retorno de loadRuntimeConfig(), UI já está protegida em "IP oculto"
        assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Oculto pela privacidade');

        cfgDeferred.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ispName: 'FibraSul',
            serverLabel: 'POP Matriz',
            endpoints: { down: '/api/down', up: '/api/up', ping: '/api/ping', meta: '/api/meta' }
          })
        });
        await flushMicrotasks(12);

        assert.equal(metaCalls.length, 0);
        assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');
      } finally {
        harness.cleanup();
      }
    }

    // 14b e 14c. Boot em masked -> janela inicial mantém "Detectando..." -> resposta atrasada de /api/meta
    // após troca para hidden (inclusive masked -> hidden -> masked) não restaura o IP em memória
    {
      const cfgDeferred = createDeferred();
      const metaDeferred = createDeferred();
      let metaStartedDeferred = createDeferred();

      const harness = await mountMainWithMock({
        initialMode: 'masked',
        fetchHandler: async (url) => {
          const s = String(url);
          if (s.includes('config.json')) return cfgDeferred.promise;
          if (s.includes('/api/meta')) {
            metaStartedDeferred.resolve();
            return metaDeferred.promise;
          }
          return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
        }
      });

      try {
        // Mesmo antes de loadRuntimeConfig() resolver, abrir o popover de IP mantém "Detectando..." (sem flash de "IP indisponível")
        await harness.getEl('userIpBadge').dispatchClick();
        assert.equal(harness.getEl('userIpText').textContent, 'Detectando...');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Detectando...');

        cfgDeferred.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ispName: 'FibraSul',
            serverLabel: 'POP Matriz',
            endpoints: { down: '/api/down', up: '/api/up', ping: '/api/ping', meta: '/api/meta' }
          })
        });

        await metaStartedDeferred.promise;
        assert.equal(harness.getEl('userIpText').textContent, 'Detectando...');

        // Usuário alterna para hidden enquanto /api/meta ainda está pendente
        await harness.privacyBtns.hidden.dispatchClick();
        assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Oculto pela privacidade');

        // Agora resolve a resposta atrasada com o IP bruto
        metaDeferred.resolve({
          ok: true,
          status: 200,
          json: async () => ({ clientIp: '186.200.99.77', ispName: 'FibraSul' })
        });
        await flushMicrotasks(14);

        // Permanece em hidden e nunca vaza o IP
        assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Oculto pela privacidade');

        // Alternar de volta para masked sem clicar Atualizar prova que state.clientNetwork permaneceu null
        await harness.privacyBtns.masked.dispatchClick();
        assert.equal(harness.getEl('userIpText').textContent, 'IP indisponível');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Não detectado');
        assert.equal(JSON.stringify([...harness.storageMap.entries()]).includes('186.200.99.77'), false);

        // 14c: Testa invalidação irreversível masked -> hidden -> masked ANTES de a resposta atrasada chegar
        const onlineMetaDeferred = createDeferred();
        metaStartedDeferred = createDeferred();
        globalThis.fetch = async (url) => {
          const s = String(url);
          if (s.includes('/api/meta')) {
            metaStartedDeferred.resolve();
            return onlineMetaDeferred.promise;
          }
          return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
        };

        const onlineHandlers = harness.winListeners.get('online') || [];
        for (const fn of onlineHandlers) fn();
        await metaStartedDeferred.promise;
        assert.equal(harness.getEl('userIpText').textContent, 'Detectando...');

        // Troca masked -> hidden -> masked enquanto consulta ainda está em voo
        await harness.privacyBtns.hidden.dispatchClick();
        await harness.privacyBtns.masked.dispatchClick();

        onlineMetaDeferred.resolve({
          ok: true,
          status: 200,
          json: async () => ({ clientIp: '186.200.77.66', ispName: 'FibraSul' })
        });
        await flushMicrotasks(14);

        assert.equal(harness.getEl('userIpText').textContent, 'IP indisponível');
        assert.equal(harness.getEl('ipAddressValue').textContent, 'Não detectado');
      } finally {
        harness.cleanup();
      }
    }
  });

  it('15. impede que resposta atrasada em onRefreshIp() restaure IP após troca para hidden', async () => {
    let callCount = 0;
    let refreshDeferred = createDeferred();
    let refreshStartedDeferred = createDeferred();

    const harness = await mountMainWithMock({
      initialMode: 'masked',
      fetchHandler: async (url) => {
        const s = String(url);
        if (s.includes('config.json')) {
          return /** @type {any} */ ({
            ok: true,
            status: 200,
            json: async () => ({
              ispName: 'FibraSul',
              serverLabel: 'POP Matriz',
              endpoints: { down: '/api/down', up: '/api/up', ping: '/api/ping', meta: '/api/meta' }
            })
          });
        }
        if (s.includes('/api/meta')) {
          callCount += 1;
          if (callCount === 1) {
            return /** @type {any} */ ({
              ok: true,
              status: 200,
              json: async () => ({ clientIp: '186.200.10.1', ispName: 'FibraSul' })
            });
          }
          refreshStartedDeferred.resolve();
          return refreshDeferred.promise;
        }
        return /** @type {any} */ ({ ok: true, status: 204, headers: new Headers(), text: async () => '' });
      }
    });

    try {
      await flushMicrotasks(14);
      assert.equal(harness.getEl('userIpText').textContent, '186.200.10.•••');

      // Dispara atualização manual via #ipRefreshBtn e intercepta antes da resposta
      const clickPromise = harness.getEl('ipRefreshBtn').dispatchClick();
      await refreshStartedDeferred.promise;
      assert.equal(harness.getEl('userIpText').textContent, 'Detectando...');

      // Enquanto onRefreshIp() aguarda, usuário muda para hidden
      await harness.privacyBtns.hidden.dispatchClick();
      assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');

      // Resposta atrasada chega com novo IP
      refreshDeferred.resolve({
        ok: true,
        status: 200,
        json: async () => ({ clientIp: '186.200.88.99', ispName: 'FibraSul' })
      });
      await clickPromise;
      await flushMicrotasks(8);

      // UI continua protegida em hidden
      assert.equal(harness.getEl('userIpText').textContent, 'IP oculto');
      assert.equal(harness.getEl('ipAddressValue').textContent, 'Oculto pela privacidade');

      // Ao voltar para masked sem nova requisição, nem o IP antigo nem o atrasado foram mantidos
      await harness.privacyBtns.masked.dispatchClick();
      assert.equal(harness.getEl('userIpText').textContent, 'IP indisponível');
      assert.equal(harness.getEl('ipAddressValue').textContent, 'Não detectado');

      // Testa também invalidação definitiva masked -> onRefreshIp -> hidden -> masked antes da resposta atrasada
      refreshDeferred = createDeferred();
      refreshStartedDeferred = createDeferred();
      const clickPromise2 = harness.getEl('ipRefreshBtn').dispatchClick();
      await refreshStartedDeferred.promise;
      assert.equal(harness.getEl('userIpText').textContent, 'Detectando...');

      await harness.privacyBtns.hidden.dispatchClick();
      await harness.privacyBtns.masked.dispatchClick();

      refreshDeferred.resolve({
        ok: true,
        status: 200,
        json: async () => ({ clientIp: '186.200.55.44', ispName: 'FibraSul' })
      });
      await clickPromise2;
      await flushMicrotasks(8);

      assert.equal(harness.getEl('userIpText').textContent, 'IP indisponível');
      assert.equal(harness.getEl('ipAddressValue').textContent, 'Não detectado');
    } finally {
      harness.cleanup();
    }
  });
});
