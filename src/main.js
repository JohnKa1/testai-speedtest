/**
 * Orquestrador principal do TestAi.
 * Coordena ciclo de vida do motor, loop de fluidez 60 FPS, alternância de modos
 * e inicialização segura dos módulos de interface em src/ui/.
 */

import { SpeedTestService } from './services/speedtest.service.js';
import { registerServiceWorker, setupInstallPrompt } from './services/pwa.js';
import {
  DEFAULT_RUNTIME_CONFIG,
  getRuntimeConfig,
  getRuntimeState,
  loadRuntimeConfig,
  resolveRuntimeRoute,
  RUNTIME_ROUTES,
  setRuntimeConfig
} from './services/runtime-config.js';
import {
  DEFAULT_IP_SHARE_MODE,
  fetchClientNetworkInfo,
  IP_SHARE_MODES,
  loadIpShareMode,
  saveIpShareMode,
  shouldAutoFetchClientNetwork
} from './services/client-network.service.js';
import {
  buildEffectiveRuntimeConfig,
  buildServerCatalog,
  discoverNearestServers,
  loadCustomServers,
  loadSavedServerSelection,
  MAX_CUSTOM_SERVERS,
  probeCustomServer,
  sanitizeAndValidateCustomServer,
  saveCustomServers,
  saveServerSelection
} from './services/server-registry.service.js';
import { createRouteServerController, updateIpBadgeUI } from './ui/route-server-view.js';
import { applyEmbedMode, copyTextToClipboard } from './utils/embed-mode.js';
import {
  buildHistoryEntry,
  clearHistory as clearInsightsHistory,
  computeComparisonDelta,
  exportHistoryAsCsv,
  exportHistoryAsJson,
  loadHistoryEntries,
  MAX_HISTORY_ENTRIES
} from './services/history.service.js';
import { evaluateUsageProfiles } from './services/usage-verdict.js';
import {
  renderRecentHistoryPanel,
  renderUsageVerdictsAndComparison,
  resetUsageVerdictsUI
} from './ui/insights-view.js';
import { setupLookingGlassPanel } from './ui/looking-glass-view.js';
import { evaluateConnection } from './diagnostics/connection-diagnostics.js';
import { evaluateGamingReadiness } from './diagnostics/gaming-analyzer.js';
import {
  evaluatePracticalCapabilities,
  evaluateSimpleStability,
  getLiveCapabilityMilestone
} from './diagnostics/capability-advisor.js';
import {
  renderHistoryChart,
  renderLatencyComparisonChart,
  renderThroughputChart
} from './components/charts.js';
import {
  appendHistoryRecord,
  buildTechnicalReportTxt,
  clearHistory,
  deleteHistoryRecord,
  exportHistoryCsv,
  exportHistoryJson,
  loadHistory,
  purgeDisallowedPersistedHistory,
  toHistoryRecord
} from './storage/history.storage.js';
import {
  loadContractedPlanMbps,
  parseContractedMbpsValue,
  saveContractedPlanMbps
} from './storage/preferences.storage.js';
import {
  computeMeanMbps,
  computePeakMbps,
  formatCoherentDeltaMs,
  formatDuration,
  formatLatency,
  formatPtBrDecimal,
  formatSpeed,
  getCanonicalSpeedMeta,
  resolvePrimaryAndPeakSpeed,
  setText
} from './utils/formatters.js';
import { isNonNegativeNumber, METRIC_STATUS } from './utils/validators.js';
import { setIconButton } from './ui/icons.js';
import {
  PHASE_LABELS,
  computeSmoothedTarget,
  downloadFile,
  formatContractedPlanReference,
  hideStatusBanner,
  renderTabularSpeedValue,
  resetTelemetryUI,
  resolveGaugeScaleMax,
  setActiveMetricPhase,
  setAllTelemetryEmpty,
  setBootLoadingControls,
  setContainerEmpty,
  setRunningControls,
  setSimpleStatTone,
  setUnitVisible,
  showStatusBanner,
  syncContextIndicator,
  updateLoadedJitterUI,
  updateOnlineIndicator,
  updateProgressBar,
  updateRouteOriginBadge,
  updateSimpleGauge,
  updateSimpleGaugePlanMarker
} from './ui/telemetry-view.js';
import {
  renderPracticalCapabilitiesPanel,
  renderSimpleVerdict,
  resetPracticalCapabilitiesPanel,
  setupSimpleStabilityCardInteraction,
  updateSimpleStabilityCardUI
} from './ui/simple-view.js';
import {
  renderDiagnosticsAndGaming,
  renderTechnicalPanel,
  resetDiagnosticsAndTechnicalUI,
  syncDiagnosticDetailsVisibility
} from './ui/diagnostics-view.js';
import { renderHistoryPanel } from './ui/history-view.js';

const state = {
  initialized: false,
  runtimeReady: false,
  /** @type {'on-net' | 'off-net-fallback'} */
  activeRoute: RUNTIME_ROUTES.OFF_NET_FALLBACK,
  /** @type {any} */
  baseRuntimeConfig: DEFAULT_RUNTIME_CONFIG,
  /** @type {import('./types.js').MeasurementServerInfo[]} */
  servers: [],
  /** @type {import('./types.js').MeasurementServerInfo[]} */
  customServers: [],
  /** @type {'auto' | 'manual'} */
  selectionMode: 'auto',
  /** @type {string | null} */
  selectedServerId: null,
  /** @type {import('./types.js').ClientNetworkInfo | null} */
  clientNetwork: null,
  /** @type {'full' | 'masked' | 'hidden'} */
  ipShareMode: DEFAULT_IP_SHARE_MODE,
  isLoadingClientNetwork: false,
  isScanningServers: false,
  isScanningExternal: false,
  /** @type {ReturnType<typeof createRouteServerController> | null} */
  routeServerController: null,
  uiMode: 'simple',
  activeTab: 'diagnostic',
  lastResult: null,
  lastDiagnosis: null,
  lastGaming: null,
  selectedDevice: null,
  history: [],
  recentHistory: [],
  selectedForCompare: [],
  latestSnapshot: null,
  displayLoopId: null,
  lastFrameTime: 0,
  lastRenderedSpeedText: '',
  renderedSpeedMbps: 0,
  targetSpeedMbps: 0,
  activePhase: 'idle',
  hasCompletedTest: false,
  contractedMbps: null,
  diagDetailsExpanded: false,
  backgroundedDuringRun: false,
  deviceLookupSeq: 0
};

function isLocalDevOrigin() {
  return (
    typeof window !== 'undefined' &&
    /^(localhost|127\.0\.0\.1)$/i.test(window.location?.hostname || '')
  );
}

function purgeDisallowedPersistedData() {
  purgeDisallowedPersistedHistory();
}

function updateSimplePlanReferenceUI(measuredMbps, contractedMbps) {
  const refEl = document.getElementById('simplePlanRef');
  if (!refEl) return;
  const text = formatContractedPlanReference(measuredMbps, contractedMbps);
  if (text) {
    refEl.textContent = text;
    refEl.classList.remove('hidden');
  } else {
    refEl.textContent = '';
    refEl.classList.add('hidden');
  }
}

function syncContractedPlanValue(rawValue, sourceId = '') {
  const parsed = parseContractedMbpsValue(rawValue);
  state.contractedMbps = parsed;
  if (sourceId !== 'init') {
    saveContractedPlanMbps(parsed);
  }
  const formattedVal = parsed !== null ? String(parsed) : '';

  const simpleInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('simpleContractedInput')
  );
  const advInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById('contractedInput')
  );

  if (simpleInput && sourceId !== 'simpleContractedInput') {
    simpleInput.value = formattedVal;
  }
  if (advInput && sourceId !== 'contractedInput') {
    advInput.value = formattedVal;
  }

  syncContextIndicator();
  const isGaugeIdle = !speedTestService.isRunning() && !state.lastResult;
  updateSimpleGaugePlanMarker(parsed, { isIdle: isGaugeIdle });

  if (state.lastResult) {
    const dlInfo = resolvePrimaryAndPeakSpeed(
      state.lastResult.series.downloadPoints,
      state.lastResult.metrics.download,
      state.lastResult.stats?.download,
      { measurementMode: state.lastResult.measurementMode }
    );
    const dlMeasured =
      dlInfo.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(dlInfo.primary);
    updateSimplePlanReferenceUI(dlMeasured ? dlInfo.primary : null, parsed);
    updateSimpleGauge(
      dlMeasured ? dlInfo.primary : 0,
      state.lastResult.incomplete ? 'warning' : state.lastDiagnosis?.severity || 'good',
      resolveGaugeScaleMax(parsed)
    );
  }
}

/** @type {Promise<{ devicePanel: any, renderDeviceComparisonPanel: (device: any, lastResult?: any) => void }> | null} */
let devicePanelLoadPromise = null;
/** @type {{ devicePanel: any, renderDeviceComparisonPanel: (device: any, lastResult?: any) => void } | null} */
let devicePanelModule = null;
/** @type {Promise<typeof import('./services/share-card.js')> | null} */
let shareCardModulePromise = null;
/** @type {IntersectionObserver | null} */
let scrollRevealObserver = null;
let shareFeedbackTimerId = null;
let copySummaryTimerId = null;

function ensureDevicePanelLoaded() {
  if (!devicePanelLoadPromise) {
    devicePanelLoadPromise = Promise.all([
      import('./services/device-specs.service.js'),
      import('./ui/device-model-dialog.js'),
      import('./ui/device-panel.js')
    ])
      .then(([{ DeviceSpecsService }, { createDeviceModelDialog }, { createDevicePanelController }]) => {
        const deviceService = new DeviceSpecsService();
        /** @type {any} */
        let devicePanel = null;
        const modelDialog = createDeviceModelDialog({
          sheetManager: state.routeServerController?.getSheetManager?.() || null,
          getSuggestions: (brandId, rawInput, limit) =>
            deviceService.getBrandSuggestions(brandId, rawInput, limit),
          onSubmit: (rawQuery, opts) => devicePanel?.handleDeviceLookup?.(rawQuery, opts)
        });
        devicePanel = createDevicePanelController({ deviceService, state, modelDialog });
        devicePanel.renderBrandCards();
        deviceService.scheduleCatalogWarmup?.();
        devicePanelModule = {
          devicePanel,
          renderDeviceComparisonPanel: (device, lastResult) =>
            devicePanel.renderResult(device, lastResult)
        };
        return devicePanelModule;
      })
      .catch((err) => {
        devicePanelLoadPromise = null;
        throw err;
      });
  }
  return devicePanelLoadPromise;
}

function loadShareCardModule() {
  if (!shareCardModulePromise) {
    shareCardModulePromise = import('./services/share-card.js').catch((err) => {
      shareCardModulePromise = null;
      throw err;
    });
  }
  return shareCardModulePromise;
}

function markElementRevealed(el) {
  if (!el?.classList) return;
  el.classList.add('is-visible');
  scrollRevealObserver?.unobserve(el);
}

function setupScrollReveal() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.body?.classList?.contains?.('is-embed')) return;
  if (typeof IntersectionObserver !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;

  scrollRevealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          markElementRevealed(entry.target);
        }
      }
    },
    { threshold: 0.06, rootMargin: '0px 0px -16px 0px' }
  );

  const targets = [
    document.getElementById('simpleVerdictCard'),
    document.getElementById('usageVerdictSection'),
    document.getElementById('recentHistoryDisclosure'),
    document.getElementById('deviceLookupDisclosure'),
    document.querySelector?.('.app-footer') ?? null
  ];

  for (const el of targets) {
    if (!el?.classList) continue;
    el.classList.add('reveal-on-scroll');
    if (!el.classList.contains('hidden')) {
      scrollRevealObserver.observe(el);
    }
  }
}

function revealDynamicResultSection(id) {
  const el = document.getElementById(id);
  if (!el?.classList || !el.classList.contains('reveal-on-scroll')) return;
  if (el.classList.contains('is-visible')) return;

  if (!scrollRevealObserver) {
    el.classList.add('is-visible');
    return;
  }

  scrollRevealObserver.observe(el);
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const rect = el.getBoundingClientRect?.();
      const viewH = window.innerHeight || document.documentElement?.clientHeight || 900;
      if (!rect || rect.top < viewH) {
        markElementRevealed(el);
      }
    });
  } else {
    markElementRevealed(el);
  }
}

function clearShareFeedbackTimer() {
  if (shareFeedbackTimerId !== null) {
    clearTimeout(shareFeedbackTimerId);
    shareFeedbackTimerId = null;
  }
}

function clearCopySummaryTimer() {
  if (copySummaryTimerId !== null) {
    clearTimeout(copySummaryTimerId);
    copySummaryTimerId = null;
  }
}

function clearSimpleActionFeedback() {
  const feedbackEl = document.getElementById('simpleActionFeedback');
  if (!feedbackEl) return;
  feedbackEl.textContent = '';
  feedbackEl.className = 'simple-action-feedback hidden';
}

/**
 * Exibe feedback discreto abaixo da barra de ações do Modo Simples sem alterar
 * a largura fixa (48x48px) dos botões compactos de compartilhar/copiar.
 *
 * @param {string} message
 * @param {'good' | 'warning' | 'info'} [tone]
 */
function showSimpleActionFeedback(message, tone = 'info') {
  const feedbackEl = document.getElementById('simpleActionFeedback');
  if (!feedbackEl) return;
  feedbackEl.textContent = message;
  feedbackEl.className = `simple-action-feedback tone-${tone}`;
}

function setShareButtonVisible(visible) {
  clearShareFeedbackTimer();
  clearCopySummaryTimer();
  clearSimpleActionFeedback();
  const secondaryWrap = document.getElementById('simpleSecondaryActions');
  if (secondaryWrap) {
    secondaryWrap.classList.toggle('hidden', !visible);
  }
  const shareBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('shareResultBtn')
  );
  if (shareBtn) {
    shareBtn.classList.toggle('hidden', !visible);
    shareBtn.disabled = !visible;
    setIconButton(shareBtn, 'shareOut', 'Compartilhar resultado');
  }
  const copyBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('copySummaryBtn')
  );
  if (copyBtn) {
    copyBtn.classList.toggle('hidden', !visible);
    copyBtn.disabled = !visible;
    setIconButton(copyBtn, 'copy', 'Copiar resumo');
  }
}

/**
 * @param {any} config
 * @param {'on-net' | 'off-net-fallback'} [activeRoute]
 * @param {import('./types.js').MeasurementServerInfo | null} [selectedServer]
 */
function applyRuntimeBranding(
  config,
  activeRoute = RUNTIME_ROUTES.OFF_NET_FALLBACK,
  selectedServer = null
) {
  if (!config || typeof document === 'undefined' || !document) return;

  if (document.body?.dataset) {
    document.body.dataset.runtimeRoute = activeRoute;
  }
  updateRouteOriginBadge(config, activeRoute, {
    selectedServer,
    selectionMode: state.selectionMode,
    colo: state.clientNetwork?.colo || null
  });

  if (config.ispName && config.ispName !== DEFAULT_RUNTIME_CONFIG.ispName) {
    const ispEl = document.getElementById('ispNamePill');
    if (ispEl) {
      ispEl.textContent = config.ispName;
      ispEl.classList.remove('hidden');
    }
    document.title = `${config.ispName} — Diagnóstico Inteligente de Internet`;
  }

  const serverEl = document.getElementById('serverInfo');
  if (serverEl) {
    if (serverEl.dataset) {
      serverEl.dataset.route = activeRoute;
    }
    serverEl.textContent = config.serverLabel || DEFAULT_RUNTIME_CONFIG.serverLabel;
  }
}

function getSelectedServer() {
  if (!Array.isArray(state.servers) || state.servers.length === 0) return null;
  return state.servers.find((s) => s.id === state.selectedServerId) || state.servers[0] || null;
}

function getEffectiveRuntimeConfig() {
  const base = state.baseRuntimeConfig || getRuntimeConfig() || DEFAULT_RUNTIME_CONFIG;
  return buildEffectiveRuntimeConfig(base, getSelectedServer(), state.clientNetwork, state.ipShareMode, {
    allowInsecureLocal: isLocalDevOrigin()
  });
}

function buildResultAndConfigForExport(result) {
  const effectiveCfg = getEffectiveRuntimeConfig();
  const exportConfig = {
    ...effectiveCfg,
    ipShareMode: state.ipShareMode,
    clientNetwork: state.ipShareMode === IP_SHARE_MODES.HIDDEN ? null : effectiveCfg.clientNetwork
  };
  const exportResult = result?.network
    ? {
        ...result,
        network: {
          ...result.network,
          ip: state.ipShareMode === IP_SHARE_MODES.HIDDEN ? null : result.network.ip,
          ipShareMode: state.ipShareMode
        }
      }
    : result;
  return { exportResult, exportConfig };
}

function syncRouteAndServerUI() {
  const selected = getSelectedServer();
  const effective = getEffectiveRuntimeConfig();
  const activeRoute = selected
    ? resolveRuntimeRoute(effective, { usedFallback: selected.routeType !== 'on-net' })
    : getRuntimeState().activeRoute;

  state.activeRoute = activeRoute;
  speedTestService.setRuntimeConfig(effective);
  applyRuntimeBranding(effective, activeRoute, selected);
  state.routeServerController?.syncUI();
}

let discoverySeq = 0;
let ipLookupSeq = 0;

function mergeProbedIntoCatalog(catalog, probedList) {
  const byId = new Map(probedList.map((s) => [s.id, s]));
  return catalog.map((item) => byId.get(item.id) || item);
}

async function refreshClientNetworkAndServers({ includeExternal = false } = {}) {
  const seq = ++discoverySeq;
  const baseCfg = state.baseRuntimeConfig || getRuntimeConfig() || DEFAULT_RUNTIME_CONFIG;
  const isOnNetBase = resolveRuntimeRoute(baseCfg) === RUNTIME_ROUTES.ON_NET;
  const allowAutoIpLookup = shouldAutoFetchClientNetwork(state.ipShareMode);
  const ipSeq = ++ipLookupSeq;

  state.isScanningServers = true;
  state.isScanningExternal = Boolean(includeExternal || !isOnNetBase);
  state.isLoadingClientNetwork = allowAutoIpLookup && !state.clientNetwork;
  if (!allowAutoIpLookup) {
    state.clientNetwork = null;
  }
  updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
    isLoading: state.isLoadingClientNetwork
  });
  state.routeServerController?.syncUI();

  try {
    const netInfo = allowAutoIpLookup ? await fetchClientNetworkInfo(baseCfg) : null;
    if (ipSeq === ipLookupSeq) {
      state.isLoadingClientNetwork = false;
    }
    const ipLookupInvalidated =
      !allowAutoIpLookup ||
      ipSeq !== ipLookupSeq ||
      state.ipShareMode === IP_SHARE_MODES.HIDDEN;
    if (!ipLookupInvalidated) {
      state.clientNetwork = netInfo;
    } else if (state.ipShareMode === IP_SHARE_MODES.HIDDEN) {
      state.clientNetwork = null;
    }

    if (seq !== discoverySeq) {
      if (ipSeq === ipLookupSeq) {
        updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
          isLoading: state.isLoadingClientNetwork
        });
      }
      return;
    }

    updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
      isLoading: state.isLoadingClientNetwork
    });

    const initialCatalog = buildServerCatalog(baseCfg, {
      clientNetwork: state.ipShareMode === IP_SHARE_MODES.HIDDEN ? null : state.clientNetwork,
      customServers: state.customServers,
      allowInsecureLocal: isLocalDevOrigin()
    });
    state.servers = initialCatalog;
    if (!state.selectedServerId && initialCatalog.length > 0) {
      state.selectedServerId = initialCatalog[0].id;
    }
    syncRouteAndServerUI();

    const probeTargets =
      isOnNetBase && !includeExternal
        ? initialCatalog.filter((s) => s.routeType === 'on-net')
        : initialCatalog;

    const { servers: probedServers, bestServer } = await discoverNearestServers(probeTargets, {
      allowInsecureLocal: isLocalDevOrigin(),
      onServerProbed(partialList) {
        if (seq !== discoverySeq) return;
        state.servers = mergeProbedIntoCatalog(initialCatalog, partialList);
        if (state.selectionMode === 'auto') {
          const currentBest =
            state.servers.find((s) => s.routeType === 'on-net' && s.reachable === true) ||
            state.servers.find((s) => s.reachable === true);
          if (currentBest) {
            state.selectedServerId = currentBest.id;
            syncRouteAndServerUI();
            return;
          }
        }
        state.routeServerController?.syncUI();
      }
    });

    if (seq !== discoverySeq) return;
    const mergedCatalog =
      isOnNetBase && !includeExternal
        ? mergeProbedIntoCatalog(initialCatalog, probedServers)
        : probedServers;
    state.servers = mergedCatalog;

    if (state.selectionMode === 'manual' && state.selectedServerId) {
      const manualMatch = mergedCatalog.find((s) => s.id === state.selectedServerId);
      if (!manualMatch || manualMatch.reachable === false) {
        state.selectionMode = 'auto';
        state.selectedServerId = bestServer?.id || mergedCatalog[0]?.id || null;
        saveServerSelection('auto', null);
      }
    } else {
      state.selectionMode = 'auto';
      state.selectedServerId = bestServer?.id || mergedCatalog[0]?.id || null;
    }
  } catch {
    // Falha silenciosa mantém fallback padrão
  } finally {
    if (ipSeq === ipLookupSeq) {
      state.isLoadingClientNetwork = false;
    }
    if (seq === discoverySeq) {
      state.isScanningServers = false;
      state.isScanningExternal = false;
      syncRouteAndServerUI();
    }
  }
}

function refreshHistoryView() {
  renderHistoryPanel({
    state,
    skipChart: state.uiMode !== 'advanced' || state.activeTab !== 'history',
    onDeleteRecord(id) {
      state.history = deleteHistoryRecord(id);
      state.recentHistory = state.history.slice(0, MAX_HISTORY_ENTRIES);
      state.selectedForCompare = state.selectedForCompare.filter((item) => item !== id);
      refreshHistoryView();
      renderRecentHistoryPanel(state.recentHistory);
    },
    onToggleCompare(id) {
      if (state.selectedForCompare.includes(id)) {
        state.selectedForCompare = state.selectedForCompare.filter((item) => item !== id);
      } else {
        state.selectedForCompare = [...state.selectedForCompare.slice(-1), id];
      }
      refreshHistoryView();
    }
  });
}

function syncActiveLiveSpeedUI(formatted, mbps, phase) {
  if (state.uiMode === 'simple') {
    renderTabularSpeedValue('simpleCurrentSpeed', formatted);
    updateSimpleGauge(
      mbps,
      phase === 'upload' ? 'upload' : 'download',
      resolveGaugeScaleMax(state.contractedMbps)
    );
  } else {
    setText('currentSpeed', formatPtBrDecimal(formatted));
  }
}

function setUiMode(mode) {
  const normalized = mode === 'advanced' ? 'advanced' : 'simple';
  state.uiMode = normalized;
  document.body.dataset.uiMode = normalized;

  const simpleSec = document.getElementById('simpleExperience');
  const advSec = document.getElementById('advancedExperience');
  const simpleBtn = document.getElementById('modeSimpleBtn');
  const advBtn = document.getElementById('modeAdvancedBtn');

  simpleSec?.classList.toggle('hidden', normalized !== 'simple');
  advSec?.classList.toggle('hidden', normalized !== 'advanced');

  simpleBtn?.classList.toggle('active', normalized === 'simple');
  simpleBtn?.setAttribute('aria-pressed', String(normalized === 'simple'));

  advBtn?.classList.toggle('active', normalized === 'advanced');
  advBtn?.setAttribute('aria-pressed', String(normalized === 'advanced'));

  setText('modeBadge', normalized === 'simple' ? 'DIAGNÓSTICO INTELIGENTE' : 'NOC DIAGNOSTICS');
  setText(
    'brandSubtitle',
    normalized === 'simple'
      ? 'Descubra sua velocidade real e o que sua internet faz com estabilidade'
      : 'Telemetria de vazão, latência sob carga (bufferbloat) e diagnóstico técnico'
  );

  if (
    speedTestService.isRunning() &&
    (state.activePhase === 'download' || state.activePhase === 'upload')
  ) {
    syncActiveLiveSpeedUI(
      state.renderedSpeedMbps.toFixed(1),
      state.renderedSpeedMbps,
      state.activePhase
    );
  }

  // Re-renderiza gráficos ao entrar no modo avançado para ajustar dimensões do Canvas
  if (normalized === 'advanced') {
    const srcPoints = state.lastResult?.series || state.latestSnapshot?.snapshot?.series;
    if (srcPoints) {
      renderThroughputChart(
        document.getElementById('throughputChart'),
        srcPoints.downloadPoints,
        srcPoints.uploadPoints
      );
    } else {
      renderThroughputChart(document.getElementById('throughputChart'), [], []);
    }
    renderLatencyComparisonChart(document.getElementById('latencyChart'), state.lastResult);
    if (state.activeTab === 'history') {
      renderHistoryChart(document.getElementById('historyChart'), state.history);
    }
  }
}

function startDisplayLoop() {
  stopDisplayLoop();
  state.renderedSpeedMbps = 0;
  state.targetSpeedMbps = 0;
  state.lastRenderedSpeedText = '';
  state.lastFrameTime = performance.now();

  const tick = (now) => {
    if (!speedTestService.isRunning()) {
      state.displayLoopId = null;
      return;
    }

    const dt = Math.min(64, Math.max(8, now - state.lastFrameTime));
    state.lastFrameTime = now;

    const alpha = 1 - Math.exp(-dt / 140);
    state.renderedSpeedMbps += (state.targetSpeedMbps - state.renderedSpeedMbps) * alpha;

    if (Math.abs(state.targetSpeedMbps - state.renderedSpeedMbps) < 0.05) {
      state.renderedSpeedMbps = state.targetSpeedMbps;
    }

    if (state.activePhase === 'download' || state.activePhase === 'upload') {
      const formatted = state.renderedSpeedMbps.toFixed(1);
      if (formatted !== state.lastRenderedSpeedText) {
        state.lastRenderedSpeedText = formatted;
        syncActiveLiveSpeedUI(formatted, state.renderedSpeedMbps, state.activePhase);
      }
    }

    state.displayLoopId = requestAnimationFrame(tick);
  };

  state.displayLoopId = requestAnimationFrame(tick);
}

function stopDisplayLoop() {
  if (state.displayLoopId !== null) {
    cancelAnimationFrame(state.displayLoopId);
    state.displayLoopId = null;
  }
}

const speedTestService = new SpeedTestService({
  onStart({ profile }) {
    state.latestSnapshot = null;
    state.activePhase = 'latency';
    state.lastRenderedSpeedText = '';
    state.backgroundedDuringRun = false;
    resetTelemetryUI(profile.label);
    updateSimpleGaugePlanMarker(state.contractedMbps, { isIdle: false });
    resetDiagnosticsAndTechnicalUI();
    resetPracticalCapabilitiesPanel();
    updateSimpleStabilityCardUI(null, null);
    setRunningControls(true, { hasCompleted: state.hasCompletedTest });
    setShareButtonVisible(false);
    resetUsageVerdictsUI();
    hideStatusBanner();
    startDisplayLoop();
  },

  onProgress(payload) {
    state.latestSnapshot = payload;
    applyLiveTelemetryUpdate(payload);
  },

  onFinish(result) {
    stopDisplayLoop();
    setActiveMetricPhase(null);
    state.hasCompletedTest = true;
    setRunningControls(false, { hasCompleted: true });
    handleCompletedResult(result);
    if (state.backgroundedDuringRun) {
      showStatusBanner(
        'warning',
        'A aba ficou em segundo plano durante o teste; navegadores reduzem timers em background e isso pode alterar a precisão. Repita mantendo esta aba visível.'
      );
    }
  },

  onCancel() {
    stopDisplayLoop();
    setActiveMetricPhase(null);
    setRunningControls(false, { hasCompleted: state.hasCompletedTest });
    setShareButtonVisible(false);
    resetUsageVerdictsUI();
    resetPracticalCapabilitiesPanel();
    updateSimpleStabilityCardUI(null, null);
    setAllTelemetryEmpty(false);
    updateSimpleGauge(0, 'idle', resolveGaugeScaleMax(state.contractedMbps));
    updateSimpleGaugePlanMarker(state.contractedMbps, { isIdle: true });
    state.activePhase = 'cancelled';
    setText('phaseLabel', PHASE_LABELS.cancelled);
    setText('simplePhaseLabel', PHASE_LABELS.cancelled);
    setText(
      'simpleLiveHint',
      state.hasCompletedTest
        ? 'Medição cancelada. Clique em Testar novamente quando quiser recomeçar.'
        : 'Medição cancelada. Clique em Iniciar Teste quando quiser recomeçar.'
    );
    document.getElementById('simpleLiveHint')?.classList.remove('hidden');
    updateProgressBar(0, 'Teste cancelado pelo usuário.');
    showStatusBanner('warning', 'Execução interrompida manualmente.');
  },

  onError(errorPayload) {
    const failedPhase = state.activePhase;
    stopDisplayLoop();
    setActiveMetricPhase(null);
    if (errorPayload.partialResult) {
      state.hasCompletedTest = true;
    }
    setRunningControls(false, { hasCompleted: state.hasCompletedTest });
    state.activePhase = 'error';
    updateSimpleStabilityCardUI(null, null);
    setText('phaseLabel', PHASE_LABELS.error);
    setText('simplePhaseLabel', PHASE_LABELS.error);
    updateProgressBar(0, 'Execução interrompida por falha.');

    const bannerMessage =
      failedPhase === 'upload' && errorPayload.code === 'TIMEOUT'
        ? 'O envio (upload) deste dispositivo/rede local para a internet atingiu o tempo limite sem novas amostras. Verifique sinal Wi-Fi, VPN/extensões ou tente no cabo antes de concluir falha no provedor.'
        : errorPayload.message;
    showStatusBanner('danger', bannerMessage);

    if (errorPayload.partialResult) {
      handleCompletedResult(errorPayload.partialResult, true);
    } else {
      setShareButtonVisible(false);
      resetUsageVerdictsUI();
      resetPracticalCapabilitiesPanel();
      setAllTelemetryEmpty(false);
      updateSimpleGauge(0, 'danger', resolveGaugeScaleMax(state.contractedMbps));
      updateSimpleGaugePlanMarker(state.contractedMbps, { isIdle: true });
    }
  }
});

function applyLiveTelemetryUpdate(payload) {
  const { phase, progressPercent, snapshot } = payload;
  setActiveMetricPhase(phase);

  const previousPhase = state.activePhase;
  state.activePhase = phase;

  if (previousPhase !== phase && (phase === 'download' || phase === 'upload')) {
    state.renderedSpeedMbps = 0;
    state.lastRenderedSpeedText = '';
  }

  const phaseText = PHASE_LABELS[phase] || phase;
  setText('phaseLabel', phaseText);
  setText('simplePhaseLabel', phaseText);

  const progressMessages = {
    latency: 'Medindo ping e estabilidade inicial...',
    download: 'Medindo velocidade de download e resposta sob carga...',
    upload: 'Medindo velocidade de upload e resposta sob carga...'
  };
  updateProgressBar(progressPercent, progressMessages[phase] || 'Executando telemetria...');

  const avgDownloadMbps = computeMeanMbps(snapshot.series.downloadPoints);
  const avgUploadMbps = computeMeanMbps(snapshot.series.uploadPoints);
  const peakDownloadMbps = computePeakMbps(snapshot.series.downloadPoints);
  const peakUploadMbps = computePeakMbps(snapshot.series.uploadPoints);

  if (phase === 'download') {
    setText('liveMetricTitle', 'DOWNLOAD EM TEMPO REAL');
    setText('simpleHeroEyebrow', 'Velocidade de download');
    const target = computeSmoothedTarget(snapshot.series.downloadPoints);
    if (isNonNegativeNumber(target)) {
      state.targetSpeedMbps = target;
      setText('simpleLiveHint', getLiveCapabilityMilestone(target, 'download'));
    }
    if (isNonNegativeNumber(peakDownloadMbps)) {
      setContainerEmpty('avgSpeed', false);
      setText('avgSpeed', formatPtBrDecimal(peakDownloadMbps.toFixed(1)));
    }
  } else if (phase === 'upload') {
    setText('liveMetricTitle', 'UPLOAD EM TEMPO REAL');
    setText('simpleHeroEyebrow', 'Velocidade de upload');
    const target = computeSmoothedTarget(snapshot.series.uploadPoints);
    if (isNonNegativeNumber(target)) {
      state.targetSpeedMbps = target;
      setText('simpleLiveHint', getLiveCapabilityMilestone(target, 'upload'));
    }
    if (isNonNegativeNumber(avgUploadMbps)) {
      const avgUpStr = avgUploadMbps.toFixed(1);
      setContainerEmpty('uploadValue', false);
      setContainerEmpty('simpleUploadVal', false);
      setText('uploadValue', formatPtBrDecimal(avgUpStr));
      setText('simpleUploadVal', formatPtBrDecimal(avgUpStr));
    }
    if (isNonNegativeNumber(peakUploadMbps)) {
      setContainerEmpty('avgSpeed', false);
      setText('avgSpeed', formatPtBrDecimal(peakUploadMbps.toFixed(1)));
      setText('simpleUploadAvg', 'Mbps');
      setText('uploadPeakMeta', `Mbps · Pico ${formatPtBrDecimal(peakUploadMbps.toFixed(1))}`);
    }
  } else {
    setText('liveMetricTitle', 'SONDAGEM DE LATÊNCIA');
    setText('simpleHeroEyebrow', 'Medindo latência');
    setText('simpleLiveHint', getLiveCapabilityMilestone(0, 'latency'));
  }

  setText(
    'avgBreakdown',
    `↓ ${isNonNegativeNumber(peakDownloadMbps) ? formatPtBrDecimal(peakDownloadMbps.toFixed(1)) : '—'} · ↑ ${isNonNegativeNumber(peakUploadMbps) ? formatPtBrDecimal(peakUploadMbps.toFixed(1)) : '—'} Mbps`
  );

  const m = snapshot.metrics;
  if (!isNonNegativeNumber(avgUploadMbps) && m.upload.status === METRIC_STATUS.MEASURED) {
    const upFormatted = formatSpeed(m.upload.value);
    setContainerEmpty('uploadValue', false);
    setContainerEmpty('simpleUploadVal', false);
    setText('uploadValue', formatPtBrDecimal(upFormatted));
    setText('simpleUploadVal', formatPtBrDecimal(upFormatted));
  }
  if (m.ping.status === METRIC_STATUS.MEASURED) {
    const pingFormatted = formatLatency(m.ping.value);
    setContainerEmpty('pingValue', false);
    setContainerEmpty('simplePingVal', false);
    setText('pingValue', pingFormatted);
    setText('simplePingVal', pingFormatted);
  }
  if (m.jitter.status === METRIC_STATUS.MEASURED) {
    setContainerEmpty('jitterValue', false);
    setText('jitterValue', formatPtBrDecimal(formatLatency(m.jitter.value, 1)));
  }
  if (m.downloadLatency.status === METRIC_STATUS.MEASURED) {
    setContainerEmpty('downloadLatencyValue', false);
    setText('downloadLatencyValue', formatLatency(m.downloadLatency.value));
  }
  if (m.uploadLatency.status === METRIC_STATUS.MEASURED) {
    setContainerEmpty('uploadLatencyValue', false);
    setText('uploadLatencyValue', formatLatency(m.uploadLatency.value));
  }
  updateLoadedJitterUI(m.downloadJitter, m.uploadJitter, true);

  const hasThroughputPts =
    snapshot.series.downloadPoints.length > 0 || snapshot.series.uploadPoints.length > 0;
  setContainerEmpty('throughputChart', !hasThroughputPts);

  if (state.uiMode === 'advanced') {
    renderThroughputChart(
      document.getElementById('throughputChart'),
      snapshot.series.downloadPoints,
      snapshot.series.uploadPoints
    );
  }
}

function handleCompletedResult(result, isPartial = false) {
  setAllTelemetryEmpty(false);

  const diagnosis = evaluateConnection(result);
  const gaming = evaluateGamingReadiness(result);

  state.lastResult = result;
  state.lastDiagnosis = diagnosis;
  state.lastGaming = gaming;
  state.activePhase = isPartial ? 'error' : 'completed';

  const m = result.metrics;
  const isCommercial = result.measurementMode === 'commercial';
  const speedMeta = getCanonicalSpeedMeta(result.measurementMode);
  const dlInfo = resolvePrimaryAndPeakSpeed(
    result.series.downloadPoints,
    m.download,
    result.stats?.download,
    { measurementMode: result.measurementMode }
  );
  const ulInfo = resolvePrimaryAndPeakSpeed(
    result.series.uploadPoints,
    m.upload,
    result.stats?.upload,
    { measurementMode: result.measurementMode }
  );

  const dlMeasured =
    dlInfo.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(dlInfo.primary);
  const dlFinal = formatSpeed(dlInfo.primary, 1, dlInfo.status);
  const ulFinal = formatSpeed(ulInfo.primary, 1, ulInfo.status);
  const pingFinal = formatLatency(m.ping.value, 0, m.ping.status);

  // Atualiza Modo Simples (linguagem humana sem jargão estatístico P90/P50)
  setText('simpleHeroEyebrow', 'Velocidade de download');
  setText('simplePhaseLabel', isPartial ? 'Teste parcial' : PHASE_LABELS.completed);
  renderTabularSpeedValue('simpleCurrentSpeed', dlFinal);
  setUnitVisible('simpleSpeedUnit', dlMeasured);

  const ulSimpleText =
    ulInfo.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(ulInfo.primary)
      ? ulInfo.primary.toFixed(1).replace('.', ',')
      : ulInfo.status === METRIC_STATUS.FAILED
        ? 'Indisp.'
        : '—';
  const pingSimpleText =
    m.ping.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(m.ping.value)
      ? Math.round(m.ping.value).toString()
      : m.ping.status === METRIC_STATUS.FAILED
        ? 'Indisp.'
        : '—';

  setText('simpleUploadVal', ulSimpleText);
  setText('simplePingVal', pingSimpleText);
  setText('simpleUploadAvg', 'Mbps');
  const uploadAvgEl = document.getElementById('simpleUploadAvg');
  if (uploadAvgEl) {
    if (isNonNegativeNumber(ulInfo.peak)) {
      uploadAvgEl.title = `Pico observado: ${ulInfo.peak.toFixed(1).replace('.', ',')} Mbps`;
    } else {
      uploadAvgEl.removeAttribute('title');
    }
  }

  setSimpleStatTone(
    'simpleUploadVal',
    m.upload.status === METRIC_STATUS.FAILED ? 'danger' : 'neutral'
  );
  setSimpleStatTone(
    'simplePingVal',
    m.ping.status === METRIC_STATUS.FAILED ? 'danger' : 'neutral'
  );

  const stability = evaluateSimpleStability(result, isPartial);
  setText('simpleStabilityVal', stability.label);
  setText('simpleStabilitySub', stability.sub);
  setSimpleStatTone('simpleStabilityVal', stability.tone);
  updateSimpleStabilityCardUI(result, stability);

  const activePlanMbps = state.contractedMbps ?? result.context?.contractedMbps ?? null;
  updateSimpleGauge(
    dlMeasured ? dlInfo.primary : 0,
    isPartial ? 'warning' : diagnosis.severity,
    resolveGaugeScaleMax(activePlanMbps)
  );
  updateSimpleGaugePlanMarker(activePlanMbps, { isIdle: false });
  updateSimplePlanReferenceUI(dlMeasured ? dlInfo.primary : null, activePlanMbps);

  const uploadUnavailable = isPartial && m.upload.status !== METRIC_STATUS.MEASURED;
  setText(
    'simpleLiveHint',
    uploadUnavailable
      ? 'Medição parcial: o envio deste dispositivo/rede local para a internet não concluiu. Confira os detalhes abaixo.'
      : isPartial
        ? 'Medição parcial concluída. Confira o resumo abaixo.'
        : 'Medição concluída com sucesso.'
  );
  document.getElementById('simpleLiveHint')?.classList.add('hidden');

  renderSimpleVerdict(diagnosis);

  // Atualiza Modo Avançado (estatística canônica idêntica no destaque, com Pico/P50 secundários)
  setText('phaseLabel', isPartial ? 'Parcial' : 'Concluído');
  setText('liveMetricTitle', speedMeta.downloadTitle);
  setText('uploadMetricLabel', speedMeta.uploadTitle);
  setText('currentSpeed', formatPtBrDecimal(dlFinal));
  setUnitVisible('advSpeedUnit', dlMeasured);
  setText('uploadValue', formatPtBrDecimal(ulFinal));
  let uploadMetaText = 'Mbps';
  if (isCommercial && isNonNegativeNumber(result.stats?.upload?.p50)) {
    uploadMetaText = isNonNegativeNumber(ulInfo.peak)
      ? `Mbps · P50 ${formatPtBrDecimal(result.stats.upload.p50.toFixed(1))} · Pico ${formatPtBrDecimal(ulInfo.peak.toFixed(1))}`
      : `Mbps · P50 ${formatPtBrDecimal(result.stats.upload.p50.toFixed(1))}`;
  } else if (isNonNegativeNumber(ulInfo.peak)) {
    uploadMetaText = `Mbps · Pico ${formatPtBrDecimal(ulInfo.peak.toFixed(1))}`;
  }
  setText('uploadPeakMeta', uploadMetaText);
  setText('pingValue', pingFinal);
  setText('jitterValue', formatPtBrDecimal(formatLatency(m.jitter.value, 1, m.jitter.status)));
  setText('downloadLatencyValue', formatLatency(m.downloadLatency.value, 0, m.downloadLatency.status));
  setText('uploadLatencyValue', formatLatency(m.uploadLatency.value, 0, m.uploadLatency.status));
  updateLoadedJitterUI(m.downloadJitter, m.uploadJitter, false);

  const dlDeltaCoherentText = formatCoherentDeltaMs(
    m.ping.value,
    m.downloadLatency.value,
    m.downloadLatencyDelta.value
  );
  const ulDeltaCoherentText = formatCoherentDeltaMs(
    m.ping.value,
    m.uploadLatency.value,
    m.uploadLatencyDelta.value
  );

  setText('downloadLatencyDeltaMeta', `ms (${dlDeltaCoherentText})`);
  setText('uploadLatencyDeltaMeta', `ms (${ulDeltaCoherentText})`);

  setText(
    'avgSpeed',
    formatPtBrDecimal(
      formatSpeed(
        dlInfo.peak,
        1,
        isNonNegativeNumber(dlInfo.peak) ? METRIC_STATUS.MEASURED : METRIC_STATUS.UNAVAILABLE
      )
    )
  );
  setText(
    'avgBreakdown',
    formatPtBrDecimal(
      `↓ ${formatSpeed(dlInfo.peak, 1, isNonNegativeNumber(dlInfo.peak) ? METRIC_STATUS.MEASURED : METRIC_STATUS.UNAVAILABLE)} · ↑ ${formatSpeed(ulInfo.peak, 1, isNonNegativeNumber(ulInfo.peak) ? METRIC_STATUS.MEASURED : METRIC_STATUS.UNAVAILABLE)} Mbps`
    )
  );

  if (!isPartial) {
    updateProgressBar(
      100,
      `Diagnóstico concluído em ${formatPtBrDecimal(formatDuration(result.durationMs))}.`
    );
  }

  setText(
    'throughputChartMeta',
    `↓ ${result.series.downloadPoints.length} pts · ↑ ${result.series.uploadPoints.length} pts`
  );
  setText(
    'latencyChartMeta',
    `Ocioso ${formatLatency(m.ping.value)} ms · ↓ ${dlDeltaCoherentText} · ↑ ${ulDeltaCoherentText}`
  );
  if (state.uiMode === 'advanced') {
    renderThroughputChart(
      document.getElementById('throughputChart'),
      result.series.downloadPoints,
      result.series.uploadPoints
    );
    renderLatencyComparisonChart(document.getElementById('latencyChart'), result);
  }

  if (result.routeType === 'on-net' || result.routeType === 'off-net-fallback') {
    state.activeRoute = result.routeType;
    applyRuntimeBranding(getEffectiveRuntimeConfig(), result.routeType, getSelectedServer());
  }

  renderDiagnosticsAndGaming(diagnosis, gaming, state);
  renderTechnicalPanel(result, getEffectiveRuntimeConfig());

  if (state.selectedDevice && devicePanelModule) {
    devicePanelModule.renderDeviceComparisonPanel(state.selectedDevice, state.lastResult);
  }

  const effectiveCfg = getEffectiveRuntimeConfig();
  const previousEntry = state.history[0] || state.recentHistory[0] || null;
  const record = toHistoryRecord(result, diagnosis, gaming, effectiveCfg);
  state.history = appendHistoryRecord(record);
  state.recentHistory = state.history.slice(0, MAX_HISTORY_ENTRIES);
  refreshHistoryView();

  const currentEntry = state.recentHistory[0] || buildHistoryEntry(result, effectiveCfg);
  const comparisonDelta = computeComparisonDelta(currentEntry, previousEntry);
  const usageVerdicts = evaluateUsageProfiles(result);
  renderUsageVerdictsAndComparison(usageVerdicts, comparisonDelta);
  renderPracticalCapabilitiesPanel(evaluatePracticalCapabilities(result));
  renderRecentHistoryPanel(state.recentHistory);

  revealDynamicResultSection('simpleVerdictCard');
  revealDynamicResultSection('usageVerdictSection');
  setShareButtonVisible(true);
}

function startMeasurementRun() {
  if (speedTestService.isRunning() || !state.runtimeReady) {
    return;
  }

  const profileEl = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('profileSelect')
  );
  const linkEl = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('linkTypeSelect')
  );
  const contractedEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById('contractedInput')
  );
  const simpleContractedEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById('simpleContractedInput')
  );
  const notesEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById('techNotesInput')
  );

  const profileId = profileEl?.value || 'standard';
  const linkType = linkEl?.value || 'nao-informado';
  const contractedMbps =
    state.contractedMbps ??
    parseContractedMbpsValue(contractedEl?.value) ??
    parseContractedMbpsValue(simpleContractedEl?.value);
  const notes = notesEl?.value || '';

  const rawSelected = getSelectedServer();
  const allowLocal = isLocalDevOrigin();
  const selectedServer =
    rawSelected?.isCustom && !sanitizeAndValidateCustomServer(rawSelected, { allowInsecureLocal: allowLocal })
      ? state.servers.find((s) => !s.isCustom) || null
      : rawSelected;

  if (rawSelected?.isCustom && !selectedServer) {
    state.selectionMode = 'auto';
    saveServerSelection('auto', null);
  }

  const effectiveCfg = buildEffectiveRuntimeConfig(
    state.baseRuntimeConfig || getRuntimeConfig() || DEFAULT_RUNTIME_CONFIG,
    selectedServer,
    state.clientNetwork,
    state.ipShareMode,
    { allowInsecureLocal: allowLocal }
  );
  speedTestService.setRuntimeConfig(effectiveCfg);

  state.routeServerController?.closeAllPopovers?.({ restoreFocus: false });

  speedTestService.start(profileId, {
    linkType,
    contractedMbps,
    notes,
    server: selectedServer
      ? {
          id: selectedServer.id,
          label: effectiveCfg.serverLabel,
          protocol: selectedServer.protocol,
          pingMs: selectedServer.pingMs ?? null,
          colo: selectedServer.colo ?? null
        }
      : null
  });
}

function triggerStartOrCancel() {
  if (speedTestService.isRunning()) {
    speedTestService.cancel();
    return;
  }
  startMeasurementRun();
}

function cancelActiveMeasurement() {
  if (speedTestService.isRunning()) {
    speedTestService.cancel();
  }
}

function setupTabs() {
  const tabButtons = /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll('.tab-btn')
  );
  const tabPanels = document.querySelectorAll('.tab-panel');

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      state.activeTab = target || 'diagnostic';

      tabButtons.forEach((b) => {
        const active = b.dataset.tab === target;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });

      tabPanels.forEach((panel) => {
        const match = panel.id === `panel-${target}`;
        panel.classList.toggle('active', match);
        panel.classList.toggle('hidden', !match);
      });

      if (target === 'history' && state.uiMode === 'advanced') {
        renderHistoryChart(document.getElementById('historyChart'), state.history);
      }
    });
  });
}

function initApp() {
  if (state.initialized) return;
  state.initialized = true;

  // Registra controles críticos primeiro para nenhum erro de painel impedir o clique
  window.addEventListener('online', () => {
    updateOnlineIndicator();
    refreshClientNetworkAndServers().catch(() => {});
  });
  window.addEventListener('offline', updateOnlineIndicator);

  /** @type {ReturnType<typeof setTimeout> | null} */
  let resizeTimerId = null;
  window.addEventListener('resize', () => {
    if (state.uiMode !== 'advanced') return;
    if (resizeTimerId !== null) clearTimeout(resizeTimerId);
    resizeTimerId = setTimeout(() => {
      resizeTimerId = null;
      if (state.uiMode !== 'advanced') return;
      if (state.lastResult) {
        renderThroughputChart(
          document.getElementById('throughputChart'),
          state.lastResult.series.downloadPoints,
          state.lastResult.series.uploadPoints
        );
        renderLatencyComparisonChart(document.getElementById('latencyChart'), state.lastResult);
      }
      if (state.activeTab === 'history') {
        renderHistoryChart(document.getElementById('historyChart'), state.history);
      }
    }, 150);
  });

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || state.routeServerController?.isOpen?.()) return;
    if (e.key === 'Escape' && speedTestService.isRunning()) {
      speedTestService.cancel();
    }
  });

  const syncPageHiddenState = () => {
    document.body?.classList?.toggle('is-page-hidden', Boolean(document.hidden));
  };
  syncPageHiddenState();

  document.addEventListener('visibilitychange', () => {
    syncPageHiddenState();
    if (!speedTestService.isRunning()) return;
    if (document.hidden) {
      state.backgroundedDuringRun = true;
    } else if (state.backgroundedDuringRun) {
      showStatusBanner(
        'warning',
        'Esta aba ficou em segundo plano durante a medição. Mantenha-a visível para evitar desaceleração de timers do navegador.'
      );
    }
  });

  document.getElementById('modeSimpleBtn')?.addEventListener('click', () => setUiMode('simple'));
  document.getElementById('modeAdvancedBtn')?.addEventListener('click', () => setUiMode('advanced'));
  document.getElementById('openAdvancedFromSimpleBtn')?.addEventListener('click', () => {
    setUiMode('advanced');
    document.getElementById('diagnosticCard')?.scrollIntoView({ behavior: 'smooth' });
  });

  const contextToggleBtn = document.getElementById('contextToggleBtn');
  const contextDrawer = document.getElementById('contextDrawer');
  contextToggleBtn?.addEventListener('click', () => {
    if (!contextDrawer) return;
    const willOpen = contextDrawer.classList.contains('hidden');
    contextDrawer.classList.toggle('hidden', !willOpen);
    contextToggleBtn.setAttribute('aria-expanded', String(willOpen));
    syncContextIndicator();
  });

  document.getElementById('linkTypeSelect')?.addEventListener('change', syncContextIndicator);
  document.getElementById('contractedInput')?.addEventListener('input', (e) => {
    const target = /** @type {HTMLInputElement | null} */ (e.target);
    syncContractedPlanValue(target?.value ?? '', 'contractedInput');
  });
  document.getElementById('simpleContractedInput')?.addEventListener('input', (e) => {
    const target = /** @type {HTMLInputElement | null} */ (e.target);
    syncContractedPlanValue(target?.value ?? '', 'simpleContractedInput');
  });

  document.getElementById('diagDetailsToggle')?.addEventListener('click', () => {
    state.diagDetailsExpanded = !state.diagDetailsExpanded;
    syncDiagnosticDetailsVisibility(state.diagDetailsExpanded);
  });

  document.getElementById('startBtnSimple')?.addEventListener('click', startMeasurementRun);
  document.getElementById('cancelBtnSimple')?.addEventListener('click', cancelActiveMeasurement);
  document.getElementById('startBtnAdv')?.addEventListener('click', triggerStartOrCancel);

  const shareBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('shareResultBtn')
  );
  shareBtn?.addEventListener('click', async () => {
    if (!state.lastResult || shareBtn.disabled) return;
    clearShareFeedbackTimer();
    clearCopySummaryTimer();
    shareBtn.disabled = true;
    setIconButton(shareBtn, 'radar', 'Gerando card de resultado');
    showSimpleActionFeedback('Gerando card de resultado...', 'info');

    let status = 'error';
    try {
      const { shareTestResult } = await loadShareCardModule();
      const { exportResult, exportConfig } = buildResultAndConfigForExport(state.lastResult);
      const outcome = await shareTestResult(exportResult, exportConfig);
      status = outcome.status;
      if (status === 'shared') {
        setIconButton(shareBtn, 'check', 'Resultado compartilhado');
        showSimpleActionFeedback('Resultado compartilhado!', 'good');
      } else if (status === 'downloaded') {
        setIconButton(shareBtn, 'check', 'Card pronto para compartilhar');
        showSimpleActionFeedback('Card salvo para compartilhar!', 'good');
      } else {
        setIconButton(shareBtn, 'shareOut', 'Compartilhar resultado');
        clearSimpleActionFeedback();
      }
    } catch {
      setIconButton(shareBtn, 'shareOut', 'Erro ao gerar card');
      showSimpleActionFeedback('Não foi possível gerar o card.', 'warning');
    }

    if (status === 'cancelled') {
      shareBtn.disabled = speedTestService.isRunning();
      return;
    }

    shareFeedbackTimerId = setTimeout(() => {
      shareFeedbackTimerId = null;
      if (speedTestService.isRunning()) return;
      setIconButton(shareBtn, 'shareOut', 'Compartilhar resultado');
      clearSimpleActionFeedback();
      shareBtn.disabled = false;
    }, 2200);
  });

  const copySummaryBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('copySummaryBtn')
  );
  copySummaryBtn?.addEventListener('click', async () => {
    if (!state.lastResult || copySummaryBtn.disabled) return;
    clearCopySummaryTimer();
    clearShareFeedbackTimer();
    copySummaryBtn.disabled = true;

    let copied = false;
    try {
      const { buildShareSummaryText } = await loadShareCardModule();
      const { exportResult, exportConfig } = buildResultAndConfigForExport(state.lastResult);
      const summaryText = buildShareSummaryText(exportResult, exportConfig);
      copied = await copyTextToClipboard(summaryText);
    } catch {
      copied = false;
    }
    setIconButton(
      copySummaryBtn,
      copied ? 'check' : 'copy',
      copied ? 'Resumo copiado' : 'Erro ao copiar resumo'
    );
    showSimpleActionFeedback(
      copied ? 'Resumo copiado!' : 'Não foi possível copiar o resumo.',
      copied ? 'good' : 'warning'
    );

    copySummaryTimerId = setTimeout(() => {
      copySummaryTimerId = null;
      if (speedTestService.isRunning()) return;
      setIconButton(copySummaryBtn, 'copy', 'Copiar resumo');
      clearSimpleActionFeedback();
      copySummaryBtn.disabled = false;
    }, 2000);
  });

  const openPopoverFromDetails = (/** @type {'server' | 'ip'} */ kind) => (/** @type {Event} */ e) => {
    e.stopPropagation();
    const triggerEl = /** @type {HTMLElement | null} */ (
      e.currentTarget ||
        document.getElementById(
          kind === 'server' ? 'openServerSelectorFromDetailsBtn' : 'openIpPrivacyFromDetailsBtn'
        )
    );
    state.routeServerController?.openPopover?.(kind, {
      forceOpen: true,
      triggerEl
    });
  };
  document
    .getElementById('openServerSelectorFromDetailsBtn')
    ?.addEventListener('click', openPopoverFromDetails('server'));
  document
    .getElementById('openIpPrivacyFromDetailsBtn')
    ?.addEventListener('click', openPopoverFromDetails('ip'));

  const deviceLookupDisclosure = /** @type {HTMLDetailsElement | null} */ (
    document.getElementById('deviceLookupDisclosure')
  );
  deviceLookupDisclosure?.addEventListener('toggle', () => {
    if (deviceLookupDisclosure.open) {
      ensureDevicePanelLoaded().catch(() => {});
    }
  });

  document.getElementById('copyReportBtn')?.addEventListener('click', async () => {
    if (!state.lastResult || !state.lastDiagnosis || !state.lastGaming) return;
    const notesEl = /** @type {HTMLInputElement | null} */ (
      document.getElementById('techNotesInput')
    );
    const notes = notesEl?.value || '';
    const { exportResult, exportConfig } = buildResultAndConfigForExport(state.lastResult);
    const txt = buildTechnicalReportTxt(
      exportResult,
      state.lastDiagnosis,
      state.lastGaming,
      notes,
      exportConfig
    );
    try {
      await navigator.clipboard.writeText(txt);
      showStatusBanner('good', 'Laudo técnico copiado para a área de transferência.');
    } catch {
      downloadFile(`testai-laudo-${state.lastResult.id}.txt`, txt, 'text/plain;charset=utf-8');
    }
  });

  document.getElementById('downloadTxtBtn')?.addEventListener('click', () => {
    if (!state.lastResult || !state.lastDiagnosis || !state.lastGaming) return;
    const notesEl = /** @type {HTMLInputElement | null} */ (
      document.getElementById('techNotesInput')
    );
    const notes = notesEl?.value || '';
    const { exportResult, exportConfig } = buildResultAndConfigForExport(state.lastResult);
    const txt = buildTechnicalReportTxt(
      exportResult,
      state.lastDiagnosis,
      state.lastGaming,
      notes,
      exportConfig
    );
    downloadFile(`testai-laudo-${state.lastResult.id}.txt`, txt, 'text/plain;charset=utf-8');
  });

  document.getElementById('exportJsonBtn')?.addEventListener('click', () => {
    downloadFile(
      `testai-historico-${Date.now()}.json`,
      exportHistoryJson(state.history),
      'application/json;charset=utf-8'
    );
  });

  document.getElementById('exportCsvBtn')?.addEventListener('click', () => {
    downloadFile(
      `testai-historico-${Date.now()}.csv`,
      exportHistoryCsv(state.history),
      'text/csv;charset=utf-8'
    );
  });

  document.getElementById('clearHistoryBtn')?.addEventListener('click', () => {
    state.history = clearHistory();
    state.recentHistory = [];
    state.selectedForCompare = [];
    refreshHistoryView();
    renderRecentHistoryPanel(state.recentHistory);
    resetUsageVerdictsUI();
  });

  document.getElementById('recentExportCsvBtn')?.addEventListener('click', () => {
    if (!state.recentHistory.length) return;
    downloadFile(
      `testai-historico-${Date.now()}.csv`,
      exportHistoryAsCsv(state.recentHistory),
      'text/csv;charset=utf-8'
    );
  });

  document.getElementById('recentExportJsonBtn')?.addEventListener('click', () => {
    if (!state.recentHistory.length) return;
    downloadFile(
      `testai-historico-${Date.now()}.json`,
      exportHistoryAsJson(state.recentHistory),
      'application/json;charset=utf-8'
    );
  });

  document.getElementById('recentClearHistoryBtn')?.addEventListener('click', () => {
    state.recentHistory = clearInsightsHistory();
    state.history = [];
    state.selectedForCompare = [];
    refreshHistoryView();
    renderRecentHistoryPanel(state.recentHistory);
    resetUsageVerdictsUI();
  });

  applyEmbedMode();
  setUiMode('simple');
  setupTabs();
  setupScrollReveal();
  setupSimpleStabilityCardInteraction();
  updateOnlineIndicator();
  purgeDisallowedPersistedData();
  syncContractedPlanValue(loadContractedPlanMbps(), 'init');
  if (deviceLookupDisclosure?.open) {
    ensureDevicePanelLoaded().catch(() => {});
  }
  /** @type {ReturnType<typeof setTimeout> | null} */
  let installHintTimerId = null;
  setupInstallPrompt({
    onFallback: (message) => {
      let toast = document.getElementById('pwaInstallToast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'pwaInstallToast';
        toast.className = 'pwa-install-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        toast.addEventListener('click', () => {
          toast?.classList.add('hidden');
        });
        document.body.appendChild(toast);
      }
      toast.textContent = message;
      toast.classList.remove('hidden');
      if (installHintTimerId) clearTimeout(installHintTimerId);
      installHintTimerId = setTimeout(() => {
        installHintTimerId = null;
        toast?.classList.add('hidden');
      }, 6500);
    },
  });
  registerServiceWorker();
  const lookingGlassPanel = setupLookingGlassPanel({
    getConfig: () => state.baseRuntimeConfig || getRuntimeConfig()
  });

  state.ipShareMode = loadIpShareMode();
  state.isLoadingClientNetwork = shouldAutoFetchClientNetwork(state.ipShareMode);
  if (!state.isLoadingClientNetwork) {
    state.clientNetwork = null;
  }
  state.customServers = loadCustomServers(undefined, {
    allowInsecureLocal: isLocalDevOrigin()
  });
  const savedSelection = loadSavedServerSelection();
  state.selectionMode = savedSelection.mode;
  state.selectedServerId = savedSelection.serverId;

  state.routeServerController = createRouteServerController({
    getState: () => ({
      servers: state.servers,
      selectedServerId: state.selectedServerId,
      selectionMode: state.selectionMode,
      clientNetwork: state.clientNetwork,
      ipShareMode: state.ipShareMode,
      isLoadingClientNetwork: state.isLoadingClientNetwork,
      isScanningServers: state.isScanningServers,
      isScanningExternal: state.isScanningExternal,
      isOnNetBase:
        resolveRuntimeRoute(state.baseRuntimeConfig || getRuntimeConfig()) ===
        RUNTIME_ROUTES.ON_NET
    }),
    isRunning: () => speedTestService.isRunning(),
    onSelectAuto() {
      state.selectionMode = 'auto';
      saveServerSelection('auto', null);
      const best =
        state.servers.find((s) => s.routeType === 'on-net' && s.reachable === true) ||
        state.servers.find((s) => s.reachable === true) ||
        state.servers[0];
      state.selectedServerId = best?.id || null;
      syncRouteAndServerUI();
    },
    onSelectServer(serverId) {
      const target = state.servers.find((s) => s.id === serverId);
      if (!target) return;
      state.selectionMode = 'manual';
      state.selectedServerId = target.id;
      saveServerSelection('manual', target.id);
      syncRouteAndServerUI();
    },
    async onRescanServers() {
      await refreshClientNetworkAndServers({ includeExternal: true });
    },
    async onAddCustomServer(rawInput) {
      const allowInsecureLocal = isLocalDevOrigin();
      const outcome = await probeCustomServer(rawInput, { allowInsecureLocal });
      if (!outcome.ok || !outcome.server) {
        return outcome;
      }
      const nextCustom = [
        outcome.server,
        ...state.customServers.filter((s) => s.id !== outcome.server.id)
      ].slice(0, MAX_CUSTOM_SERVERS);
      state.customServers = nextCustom;
      saveCustomServers(nextCustom, undefined, { allowInsecureLocal });

      state.servers = [
        ...state.servers.filter((s) => s.id !== outcome.server.id),
        outcome.server
      ];
      state.selectionMode = 'manual';
      state.selectedServerId = outcome.server.id;
      saveServerSelection('manual', outcome.server.id);
      syncRouteAndServerUI();
      return outcome;
    },
    onRemoveCustomServer(serverId) {
      state.customServers = state.customServers.filter((s) => s.id !== serverId);
      saveCustomServers(state.customServers, undefined, {
        allowInsecureLocal: isLocalDevOrigin()
      });
      state.servers = state.servers.filter((s) => s.id !== serverId);
      if (state.selectedServerId === serverId) {
        state.selectionMode = 'auto';
        saveServerSelection('auto', null);
        const best =
          state.servers.find((s) => s.routeType === 'on-net' && s.reachable === true) ||
          state.servers.find((s) => s.reachable === true) ||
          state.servers[0];
        state.selectedServerId = best?.id || null;
      }
      syncRouteAndServerUI();
    },
    async onRefreshIp() {
      if (!shouldAutoFetchClientNetwork(state.ipShareMode)) {
        ipLookupSeq += 1;
        state.isLoadingClientNetwork = false;
        state.clientNetwork = null;
        updateIpBadgeUI(null, state.ipShareMode, { isLoading: false });
        return;
      }
      const ipSeq = ++ipLookupSeq;
      state.isLoadingClientNetwork = true;
      updateIpBadgeUI(state.clientNetwork, state.ipShareMode, { isLoading: true });
      try {
        const net = await fetchClientNetworkInfo(state.baseRuntimeConfig);
        if (ipSeq !== ipLookupSeq || state.ipShareMode === IP_SHARE_MODES.HIDDEN) {
          if (state.ipShareMode === IP_SHARE_MODES.HIDDEN) {
            state.clientNetwork = null;
          }
          return;
        }
        state.clientNetwork = net;
      } finally {
        if (ipSeq === ipLookupSeq) {
          state.isLoadingClientNetwork = false;
        }
        updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
          isLoading: state.isLoadingClientNetwork
        });
      }
    },
    onChangeIpShareMode(mode) {
      state.ipShareMode = saveIpShareMode(mode);
      if (state.ipShareMode === IP_SHARE_MODES.HIDDEN) {
        ipLookupSeq += 1;
        state.isLoadingClientNetwork = false;
        state.clientNetwork = null;
      }
      updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
        isLoading: state.isLoadingClientNetwork
      });
      if (state.lastResult) {
        renderTechnicalPanel(state.lastResult, getEffectiveRuntimeConfig());
      }
    }
  });

  updateIpBadgeUI(state.clientNetwork, state.ipShareMode, {
    isLoading: state.isLoadingClientNetwork
  });

  state.runtimeReady = false;
  setBootLoadingControls(true);
  updateRouteOriginBadge(getRuntimeConfig(), state.activeRoute);

  loadRuntimeConfig()
    .then((config) => {
      const rtState = getRuntimeState();
      state.baseRuntimeConfig = config;
      state.activeRoute = rtState.activeRoute;
      state.servers = buildServerCatalog(config, {
        clientNetwork: state.clientNetwork,
        customServers: state.customServers
      });
      if (!state.selectedServerId && state.servers.length > 0) {
        state.selectedServerId = state.servers[0].id;
      }
      speedTestService.setRuntimeConfig(getEffectiveRuntimeConfig());
      applyRuntimeBranding(getEffectiveRuntimeConfig(), rtState.activeRoute, getSelectedServer());
    })
    .catch(() => {
      const fallback = setRuntimeConfig(null, { usedFallback: true });
      state.baseRuntimeConfig = fallback;
      state.activeRoute = RUNTIME_ROUTES.OFF_NET_FALLBACK;
      state.servers = buildServerCatalog(fallback, {
        clientNetwork: state.clientNetwork,
        customServers: state.customServers
      });
      if (!state.selectedServerId && state.servers.length > 0) {
        state.selectedServerId = state.servers[0].id;
      }
      speedTestService.setRuntimeConfig(getEffectiveRuntimeConfig());
      applyRuntimeBranding(
        getEffectiveRuntimeConfig(),
        RUNTIME_ROUTES.OFF_NET_FALLBACK,
        getSelectedServer()
      );
    })
    .finally(() => {
      state.runtimeReady = true;
      if (!speedTestService.isRunning()) {
        setBootLoadingControls(false);
      }
      lookingGlassPanel.refreshAvailability().catch(() => {});
      refreshClientNetworkAndServers().catch(() => {});
    });

  try {
    state.history = loadHistory();
    state.recentHistory = loadHistoryEntries();
    refreshHistoryView();
    renderRecentHistoryPanel(state.recentHistory);
  } catch (err) {
    console.error('[TestAi] Falha ao carregar histórico local unificado:', err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
