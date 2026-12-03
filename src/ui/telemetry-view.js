/**
 * Módulo de visualização de telemetria ao vivo, progresso, banners e controles.
 */

import { computeGaugePercent, formatPtBrDecimal, setText } from '../utils/formatters.js';
import { isNonNegativeNumber, METRIC_STATUS } from '../utils/validators.js';
import {
  renderLatencyComparisonChart,
  renderThroughputChart
} from '../components/charts.js';
import { setButtonIconAndLabel } from './icons.js';

export const PHASE_LABELS = Object.freeze({
  booting: 'Inicializando',
  idle: 'Aguardando',
  latency: 'Medindo Ping',
  download: 'Testando Download',
  upload: 'Testando Upload',
  completed: 'Teste concluído',
  cancelled: 'Cancelado',
  error: 'Falha'
});

const DEFAULT_GAUGE_SCALE_MAX = 1200;

/**
 * Resolve o teto dinâmico da escala do velocímetro conforme o plano contratado.
 *
 * @param {number | null | undefined} planMbps
 * @returns {number}
 */
export function resolveGaugeScaleMax(planMbps) {
  if (!isNonNegativeNumber(planMbps) || planMbps <= DEFAULT_GAUGE_SCALE_MAX) {
    return DEFAULT_GAUGE_SCALE_MAX;
  }
  if (planMbps <= 2500) return 2500;
  if (planMbps <= 5000) return 5000;
  return 10000;
}

/**
 * Formata o rótulo máximo da escala do velocímetro (ex.: "1,2 Gbps").
 *
 * @param {number} maxMbps
 * @returns {string}
 */
export function formatGaugeScaleMaxLabel(maxMbps) {
  if (!isNonNegativeNumber(maxMbps) || maxMbps <= 0) {
    return '1,2 Gbps';
  }
  if (maxMbps >= 1000) {
    const gbps = maxMbps / 1000;
    const text = maxMbps % 1000 === 0 ? gbps.toFixed(0) : gbps.toFixed(1).replace('.', ',');
    return `${text} Gbps`;
  }
  return `${Math.round(maxMbps)} Mbps`;
}

/**
 * Converte velocidade para percentual no arco usando escala logarítmica suave.
 * Preserva 100% de compatibilidade com `computeGaugePercent` na escala padrão (1200 Mbps).
 *
 * @param {number | null | undefined} mbps
 * @param {number} [scaleMaxMbps]
 * @returns {number}
 */
export function computeGaugePercentForScale(mbps, scaleMaxMbps = DEFAULT_GAUGE_SCALE_MAX) {
  if (!isNonNegativeNumber(mbps) || mbps <= 0) {
    return 0;
  }
  if (scaleMaxMbps <= DEFAULT_GAUGE_SCALE_MAX) {
    return computeGaugePercent(mbps);
  }
  const pct = (Math.log10(mbps + 1) / Math.log10(scaleMaxMbps + 1)) * 100;
  return Math.max(2, Math.min(100, Math.round(pct)));
}

/**
 * Separa parte inteira e casa decimal (vírgula PT-BR) para renderização tabular estável.
 *
 * @param {string | number | null | undefined} formattedValue
 */
export function splitTabularSpeed(formattedValue) {
  const raw = String(formattedValue ?? '').trim();
  const decimalMatch = raw.match(/^(-?\d+)[.,](\d+)$/);
  if (decimalMatch) {
    return {
      isNumeric: true,
      intPart: decimalMatch[1],
      decPart: `,${decimalMatch[2]}`,
      text: `${decimalMatch[1]},${decimalMatch[2]}`
    };
  }
  if (/^-?\d+$/.test(raw)) {
    return {
      isNumeric: true,
      intPart: raw,
      decPart: '',
      text: raw
    };
  }
  return {
    isNumeric: false,
    intPart: raw || '—',
    decPart: '',
    text: raw || '—'
  };
}

/**
 * Atualiza o placar principal separando `<span class="speed-int">` e `<span class="speed-dec">`
 * via DOM API segura (com fallback para textContent em mocks mínimos).
 *
 * @param {string | HTMLElement | null} elOrId
 * @param {string | number | null | undefined} formattedValue
 */
export function renderTabularSpeedValue(elOrId, formattedValue) {
  if (typeof document === 'undefined' && typeof elOrId === 'string') return;
  const el =
    typeof elOrId === 'string'
      ? document.getElementById(elOrId)
      : elOrId;
  if (!el) return;

  const parsed = splitTabularSpeed(formattedValue);
  if (el.dataset?.lastSpeedText === parsed.text && el.firstChild) {
    return;
  }

  const canBuildDom =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    typeof el.appendChild === 'function' &&
    typeof el.removeChild === 'function';

  if (!canBuildDom) {
    el.textContent = parsed.text;
    if (el.dataset) el.dataset.lastSpeedText = parsed.text;
    return;
  }

  if (parsed.isNumeric) {
    const first = /** @type {any} */ (el.firstChild);
    const second = /** @type {any} */ (first?.nextSibling ?? el.children?.[1] ?? null);
    const hasCompatibleSpans =
      first?.className === 'speed-int' &&
      (parsed.decPart ? second?.className === 'speed-dec' : !second);

    if (hasCompatibleSpans) {
      first.textContent = parsed.intPart;
      if (second && parsed.decPart) {
        second.textContent = parsed.decPart;
      }
      if (el.dataset) el.dataset.lastSpeedText = parsed.text;
      return;
    }
  }

  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  el.textContent = '';

  if (!parsed.isNumeric) {
    el.textContent = parsed.text;
    if (el.dataset) el.dataset.lastSpeedText = parsed.text;
    return;
  }

  const intSpan = document.createElement('span');
  intSpan.className = 'speed-int';
  intSpan.textContent = parsed.intPart;
  el.appendChild(intSpan);

  if (parsed.decPart) {
    const decSpan = document.createElement('span');
    decSpan.className = 'speed-dec';
    decSpan.textContent = parsed.decPart;
    el.appendChild(decSpan);
  }

  if (el.dataset) el.dataset.lastSpeedText = parsed.text;
}

/**
 * Formata referência clara de atingimento sobre o plano contratado (ex.: "92% do plano contratado (400 Mbps)").
 *
 * @param {number | null | undefined} measuredMbps
 * @param {number | null | undefined} contractedMbps
 * @returns {string | null}
 */
export function formatContractedPlanReference(measuredMbps, contractedMbps) {
  if (
    !isNonNegativeNumber(contractedMbps) ||
    contractedMbps <= 0 ||
    !isNonNegativeNumber(measuredMbps)
  ) {
    return null;
  }
  const pct = Math.max(0, Math.round((measuredMbps / contractedMbps) * 100));
  return `${pct}% do plano contratado (${Math.round(contractedMbps)} Mbps)`;
}

/**
 * Atualiza rótulo de teto da escala e marcador visual do plano contratado no arco SVG.
 *
 * @param {number | null | undefined} contractedMbps
 * @param {{ isIdle?: boolean }} [options]
 */
export function updateSimpleGaugePlanMarker(contractedMbps, { isIdle = false } = {}) {
  if (typeof document === 'undefined') return;
  const scaleMax = resolveGaugeScaleMax(contractedMbps);
  setText('simpleGaugeMaxLabel', formatGaugeScaleMaxLabel(scaleMax));

  const marker = document.getElementById('simpleGaugeTargetMarker');
  if (!marker) return;

  if (!isNonNegativeNumber(contractedMbps) || contractedMbps <= 0) {
    marker.classList.add('hidden');
    return;
  }

  const pct = computeGaugePercentForScale(contractedMbps, scaleMax);
  const t = Math.max(0, Math.min(1, pct / 100));
  const arc = /** @type {any} */ (document.getElementById('simpleGaugeArc'));

  let cx;
  let cy;
  if (
    arc &&
    typeof arc.getTotalLength === 'function' &&
    typeof arc.getPointAtLength === 'function'
  ) {
    const totalLen = arc.getTotalLength();
    if (Number.isFinite(totalLen) && totalLen > 0) {
      const pt = arc.getPointAtLength(t * totalLen);
      cx = pt.x;
      cy = pt.y;
    }
  }

  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    const inv = 1 - t;
    cx = inv * inv * 24 + 2 * inv * t * 210 + t * t * 396;
    cy = inv * inv * 58 + 2 * inv * t * 6 + t * t * 58;
  }

  marker.setAttribute('cx', cx.toFixed(1));
  marker.setAttribute('cy', cy.toFixed(1));
  marker.classList.toggle('hidden', Boolean(isIdle));
}

export function computeSmoothedTarget(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const recent = points.slice(-3);
  const weights = [0.2, 0.3, 0.5].slice(-recent.length);
  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  return recent.reduce((acc, pt, idx) => acc + pt.mbps * (weights[idx] / weightSum), 0);
}

export function setContainerEmpty(childId, isEmpty) {
  const child = document.getElementById(childId);
  const box = child?.closest('.simple-stat, .metric-card, .avg-box, .canvas-wrap');
  if (box) {
    box.classList.toggle('is-empty', Boolean(isEmpty));
  }
}

export function setAllTelemetryEmpty(isEmpty) {
  [
    'simpleDownloadVal',
    'simpleUploadVal',
    'simplePingVal',
    'simpleStabilityVal',
    'avgSpeed',
    'uploadValue',
    'pingValue',
    'jitterValue',
    'downloadLatencyValue',
    'uploadLatencyValue',
    'loadedJitterValue',
    'throughputChart',
    'latencyChart'
  ].forEach((id) => setContainerEmpty(id, isEmpty));
}

export function updateSimpleGauge(mbps, tone = 'idle', scaleMaxMbps = DEFAULT_GAUGE_SCALE_MAX) {
  const stage = document.getElementById('simpleSpeedStage');
  if (!stage) return;
  stage.style.setProperty('--pct', String(computeGaugePercentForScale(mbps, scaleMaxMbps)));
  stage.dataset.gaugeTone = tone || 'idle';
}

export function setUnitVisible(id, visible) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.toggle('hidden', !visible);
  }
}

export function setSimpleStatTone(id, tone) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('tone-good', 'tone-warning', 'tone-danger', 'tone-info');
  if (tone === 'good' || tone === 'warning' || tone === 'danger' || tone === 'info') {
    el.classList.add(`tone-${tone}`);
  }
}

/**
 * @param {import('../types.js').MetricEntry} dlJitterMetric
 * @param {import('../types.js').MetricEntry} ulJitterMetric
 * @param {boolean} [showEmptyWhenMissing]
 */
export function updateLoadedJitterUI(dlJitterMetric, ulJitterMetric, showEmptyWhenMissing = true) {
  const hasDl = dlJitterMetric?.status === METRIC_STATUS.MEASURED;
  const hasUl = ulJitterMetric?.status === METRIC_STATUS.MEASURED;

  if (!hasDl && !hasUl) {
    setText('loadedJitterValue', '—');
    setText('loadedJitterBreakdownMeta', '↓ — · ↑ — ms');
    if (showEmptyWhenMissing) {
      setContainerEmpty('loadedJitterValue', true);
    }
    return;
  }

  setContainerEmpty('loadedJitterValue', false);
  const maxVal = Math.max(hasDl ? dlJitterMetric.value : 0, hasUl ? ulJitterMetric.value : 0);
  setText('loadedJitterValue', `${formatPtBrDecimal(maxVal.toFixed(1))} ms`);
  setText(
    'loadedJitterBreakdownMeta',
    `↓ ${hasDl ? formatPtBrDecimal(dlJitterMetric.value.toFixed(1)) : '—'} · ↑ ${hasUl ? formatPtBrDecimal(ulJitterMetric.value.toFixed(1)) : '—'} ms`
  );
}

/** @type {Record<string, { accent: string | null, selectors: string[] }>} */
const PHASE_FOCUS_MAP = Object.freeze({
  latency: {
    accent: null,
    selectors: ['#simplePingVal', '#pingValue'],
  },
  download: {
    accent: 'download',
    selectors: ['#simpleDownloadVal', '#downloadLatencyValue'],
  },
  upload: {
    accent: 'upload',
    selectors: ['#simpleUploadVal', '#uploadValue'],
  },
});

/** @type {Document | null} */
let lastPhaseDoc = null;
/** @type {string | null | undefined} */
let lastPhaseVal;

/**
 * Destaca sutilmente o indicador correspondente à etapa ativa do teste
 * ("Staging the focus"), mantendo os demais cards em estado neutro.
 *
 * @param {string | null | undefined} phase
 */
export function setActiveMetricPhase(phase) {
  if (typeof document === 'undefined') return;
  if (lastPhaseDoc === document && lastPhaseVal === phase) return;
  lastPhaseDoc = document;
  lastPhaseVal = phase;

  document
    .querySelectorAll('.simple-stat.is-active-phase, .metric-card.is-active-phase')
    .forEach((el) => {
      el.classList.remove('is-active-phase');
      el.removeAttribute('data-phase-accent');
    });

  const spec =
    phase && Object.prototype.hasOwnProperty.call(PHASE_FOCUS_MAP, phase)
      ? PHASE_FOCUS_MAP[phase]
      : null;
  if (!spec) return;

  for (const selector of spec.selectors) {
    const valueEl = document.querySelector(selector);
    const cardEl = valueEl?.closest('.simple-stat, .metric-card');
    if (!cardEl) continue;
    cardEl.classList.add('is-active-phase');
    if (spec.accent) {
      cardEl.setAttribute('data-phase-accent', spec.accent);
    }
  }
}

export function resetTelemetryUI(profileLabel, thermometer = null) {
  setAllTelemetryEmpty(true);
  updateSimpleGauge(0, 'idle');
  setUnitVisible('simpleSpeedUnit', true);
  setUnitVisible('advSpeedUnit', true);

  ['simpleDownloadVal', 'simpleUploadVal', 'simplePingVal', 'simpleStabilityVal'].forEach(
    (id) => setSimpleStatTone(id, 'neutral')
  );

  // Modo Simples
  setText('simpleHeroEyebrow', 'Iniciando teste');
  setText('simplePhaseLabel', 'Preparando');
  renderTabularSpeedValue('simpleCurrentSpeed', '0.0');
  setText('simplePlanRef', '');
  document.getElementById('simplePlanRef')?.classList.add('hidden');
  setText('simpleActionFeedback', '');
  document.getElementById('simpleActionFeedback')?.classList.add('hidden');
  setText('simpleUploadVal', '—');
  setText('simplePingVal', '—');
  setText('simpleStabilityVal', '—');
  setText('simpleStabilitySub', 'sob carga');
  setText('simpleUploadAvg', 'Mbps');
  setText('simpleLiveHint', 'Iniciando sondagem com a borda mais próxima...');
  document.getElementById('simpleLiveHint')?.classList.remove('hidden');
  document.getElementById('simpleVerdictCard')?.classList.add('hidden');

  // Modo Avançado
  setText('currentSpeed', '0,0');
  setText('liveMetricTitle', 'VAZÃO ATUAL');
  setText('phaseLabel', 'Iniciando');
  setText('avgSpeed', '—');
  setText('avgBreakdown', '↓ — · ↑ — Mbps');
  setText('uploadPeakMeta', 'Mbps');

  [
    'uploadValue',
    'pingValue',
    'jitterValue',
    'downloadLatencyValue',
    'uploadLatencyValue',
    'loadedJitterValue'
  ].forEach((id) => setText(id, '—'));

  setText('downloadLatencyDeltaMeta', 'ms carregado');
  setText('uploadLatencyDeltaMeta', 'ms carregado');
  setText('loadedJitterBreakdownMeta', '↓ — · ↑ — ms');

  thermometer?.reset();
  setActiveMetricPhase('latency');
  updateProgressBar(4, `Inicializando perfil ${profileLabel}...`);

  if (typeof document !== 'undefined' && document.body?.dataset?.uiMode === 'advanced') {
    renderThroughputChart(document.getElementById('throughputChart'), [], []);
    renderLatencyComparisonChart(document.getElementById('latencyChart'), null);
  }
}

/**
 * Atualiza estado visual dos botões e indicadores enquanto um teste está em execução.
 *
 * @param {boolean} isRunning
 * @param {{ hasCompleted?: boolean }} [options]
 */
export function setRunningControls(isRunning, { hasCompleted = false } = {}) {
  const active = Boolean(isRunning);
  document.body?.classList?.toggle('is-measuring', active);

  const btnAdv = document.getElementById('startBtnAdv');
  const btnSimple = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('startBtnSimple')
  );
  const cancelBtnSimple = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('cancelBtnSimple')
  );
  const profileSel = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('profileSelect')
  );
  const panel = document.getElementById('telemetryPanel');
  const phaseBadge = document.getElementById('phaseLabel');
  const simplePhaseBadge = document.getElementById('simplePhaseLabel');
  const thermoFill = document.getElementById('thermoFill');
  const progressSection = document.getElementById('progressSection');

  if (progressSection) progressSection.classList.toggle('is-running', active);
  if (panel) panel.setAttribute('aria-busy', String(active));
  if (profileSel) profileSel.disabled = active;

  phaseBadge?.classList.toggle('is-live', active);
  simplePhaseBadge?.classList.toggle('is-live', active);
  thermoFill?.classList.toggle('is-streaming', active);

  if (btnAdv) {
    btnAdv.textContent = active ? 'Cancelar Medição' : 'Iniciar Diagnóstico';
    btnAdv.classList.toggle('cancel', active);
  }
  if (btnSimple) {
    const simpleLabel = active
      ? 'Medindo...'
      : hasCompleted
        ? 'Testar novamente'
        : 'Iniciar Teste';
    const simpleIcon = active ? 'radar' : hasCompleted ? 'refresh' : 'play';
    btnSimple.disabled = active;
    btnSimple.setAttribute('aria-busy', String(active));
    setButtonIconAndLabel(btnSimple, simpleIcon, simpleLabel);
    btnSimple.classList.toggle('is-measuring', active);
  }
  if (cancelBtnSimple) {
    cancelBtnSimple.classList.toggle('hidden', !active);
    cancelBtnSimple.disabled = !active;
  }

  const routeBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('routeOriginBadge')
  );
  if (routeBtn) {
    routeBtn.disabled = active;
    if (active) {
      routeBtn.setAttribute?.('aria-expanded', 'false');
    }
  }
  if (active) {
    for (const id of [
      'serverSelectorPopover',
      'ipIdentityPopover',
      'connectionDetailsPopover'
    ]) {
      const sheetEl = document.getElementById(id);
      sheetEl?.classList?.add?.('hidden');
      sheetEl?.classList?.remove?.('is-open', 'is-closing', 'is-viewport-anchored');
    }
    const backdropEl = document.getElementById('routePopoverBackdrop');
    backdropEl?.classList?.add?.('hidden');
    backdropEl?.classList?.remove?.('is-open', 'is-closing');
    document.body?.classList?.remove?.('is-sheet-open');
    document.getElementById('userIpBadge')?.setAttribute?.('aria-expanded', 'false');
    document.getElementById('connectionDetailsTrigger')?.setAttribute?.('aria-expanded', 'false');
  }
}

/**
 * Mantém botões de início bloqueados em estado de inicialização até que
 * `loadRuntimeConfig()` resolva ou entre em fallback por timeout.
 *
 * @param {boolean} isBooting
 */
export function setBootLoadingControls(isBooting) {
  if (typeof document === 'undefined' || !document) return;
  const booting = Boolean(isBooting);
  document.body?.classList?.toggle('is-booting', booting);

  const btnSimple = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('startBtnSimple')
  );
  const btnAdv = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('startBtnAdv')
  );

  if (btnSimple) {
    btnSimple.disabled = booting;
    btnSimple.setAttribute('aria-busy', String(booting));
    setButtonIconAndLabel(btnSimple, 'play', booting ? 'Inicializando...' : 'Iniciar Teste');
  }
  if (btnAdv) {
    btnAdv.disabled = booting;
    btnAdv.setAttribute('aria-busy', String(booting));
    btnAdv.textContent = booting ? 'Inicializando...' : 'Iniciar Diagnóstico';
  }

  setText('simplePhaseLabel', booting ? PHASE_LABELS.booting : PHASE_LABELS.idle);
  setText('phaseLabel', booting ? PHASE_LABELS.booting : PHASE_LABELS.idle);
}

/**
 * Atualiza o selo visual discreto de rota/servidor ativo (On-Net vs Off-Net / Cloudflare / Custom),
 * mantendo paridade entre modo completo e Modo Widget (`?embed=1`).
 *
 * @param {any} config
 * @param {'on-net' | 'off-net-fallback'} [activeRoute]
 * @param {{
 *   selectedServer?: import('../types.js').MeasurementServerInfo | null,
 *   selectionMode?: 'auto' | 'manual',
 *   colo?: string | null
 * }} [options]
 */
export function updateRouteOriginBadge(config, activeRoute = 'off-net-fallback', options = {}) {
  if (typeof document === 'undefined' || !document) return;
  const badgeEl = document.getElementById('routeOriginBadge');
  if (!badgeEl) return;

  const isOnNet = activeRoute === 'on-net';
  const rawIsp = typeof config?.ispName === 'string' ? config.ispName.trim() : '';
  const ispLabel = rawIsp || 'Provedor';
  const srv = options.selectedServer || config?.selectedServerMeta || null;
  const isCustom = Boolean(srv?.isCustom);
  const isDefaultCf = !srv || srv.id === 'cloudflare-edge';

  let labelText;
  if (isOnNet) {
    const secondaryNodeLabel =
      srv && srv.id !== 'local-on-net' ? srv.shortName || srv.name : '';
    labelText = secondaryNodeLabel
      ? `Servidor Local • ${secondaryNodeLabel}`
      : `Servidor Local • ${ispLabel}`;
  } else if (isCustom) {
    labelText = `Servidor Custom • ${srv.shortName || srv.name}`;
  } else if (!isDefaultCf && srv?.shortName) {
    labelText = `Rota Externa • ${srv.shortName}`;
  } else {
    labelText = 'Rota Externa • Cloudflare';
  }

  const explanation = isOnNet
    ? 'Medição On-Net: o teste ocorre diretamente contra o servidor local do provedor, avaliando com precisão a sua rede de acesso sem depender de rotas externas.'
    : isCustom
      ? `Medição em servidor customizado (${srv?.shortName || ''}). Clique para trocar ou detectar automaticamente o servidor mais próximo.`
      : 'Medição Off-Net em servidor externo. Clique para escolher manualmente ou detectar automaticamente o servidor mais próximo da sua região.';

  badgeEl.setAttribute('data-route', isOnNet ? 'on-net' : 'off-net-fallback');
  badgeEl.setAttribute('title', explanation);
  badgeEl.setAttribute('data-tip', explanation);
  badgeEl.setAttribute('aria-label', `${labelText}. ${explanation}`);
  badgeEl.classList?.toggle('tone-good', isOnNet);
  badgeEl.classList?.toggle('tone-warning', !isOnNet);
  badgeEl.classList?.toggle('is-custom-route', !isOnNet && isCustom);

  const textNode = document.getElementById('routeOriginText');
  if (textNode) {
    textNode.textContent = labelText;
  } else {
    badgeEl.textContent = labelText;
  }

  const shortNode = document.getElementById('routeShortName');
  if (shortNode) {
    let shortText;
    if (isOnNet) {
      const secondaryNodeLabel =
        srv && srv.id !== 'local-on-net' ? srv.shortName || srv.name : '';
      shortText = secondaryNodeLabel || ispLabel;
    } else if (isCustom) {
      shortText = srv?.shortName || srv?.name || 'Custom';
    } else if (!isDefaultCf && srv?.shortName) {
      shortText = srv.shortName;
    } else {
      shortText = 'Cloudflare';
    }
    shortNode.textContent = shortText;
  }

  const pingChip = document.getElementById('routePingChip');
  const pingSep = document.getElementById('routePingSep');
  let pingSummary = '—';
  if (pingChip) {
    const pingMs = srv?.pingMs;
    const coloCode = options.colo || srv?.colo || null;
    if (typeof pingMs === 'number' && Number.isFinite(pingMs)) {
      pingSummary = `${Math.round(pingMs)} ms`;
      pingChip.textContent = coloCode && isDefaultCf
        ? `${coloCode} · ${Math.round(pingMs)} ms`
        : pingSummary;
      pingChip.classList?.remove('hidden');
      pingSep?.classList?.remove('hidden');
    } else if (coloCode && isDefaultCf) {
      pingSummary = String(coloCode);
      pingChip.textContent = pingSummary;
      pingChip.classList?.remove('hidden');
      pingSep?.classList?.remove('hidden');
    } else {
      pingChip.textContent = '';
      pingChip.classList?.add('hidden');
      pingSep?.classList?.add('hidden');
    }
  }

  setText('connDetailRoute', labelText);
  setText('connDetailPing', pingSummary);
  setText('connPopoverRoute', labelText);
  setText('connPopoverPing', pingSummary);
}

export function updateProgressBar(percent, label) {
  const bar = document.getElementById('progressBar');
  const section = document.getElementById('progressSection');

  if (bar) bar.style.width = `${percent}%`;
  if (section) {
    section.setAttribute('aria-valuenow', String(percent));
    section.setAttribute('aria-valuetext', label);
  }
  setText('progressLabel', label);
  setText('progressPercent', `${percent}%`);
}

export function showStatusBanner(severity, message) {
  const banner = document.getElementById('statusBanner');
  if (!banner) return;
  banner.className = `status-banner severity-${severity}`;
  banner.textContent = message;
  banner.classList.remove('hidden');
}

export function hideStatusBanner() {
  const banner = document.getElementById('statusBanner');
  if (banner) banner.classList.add('hidden');
}

export function updateOnlineIndicator() {
  const online = typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
    ? navigator.onLine
    : true;
  const dot = document.getElementById('networkDot');
  if (dot) {
    dot.classList.toggle('online', online);
    dot.classList.toggle('offline', !online);
  }
  setText('networkStatusText', online ? 'Online' : 'Offline');
}

export function syncContextIndicator() {
  const toggleBtn = document.getElementById('contextToggleBtn');
  const drawer = document.getElementById('contextDrawer');
  const linkEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('linkTypeSelect'));
  const contractedEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById('contractedInput')
  );
  const linkVal = linkEl?.value || 'nao-informado';
  const contractedVal = Number(contractedEl?.value);

  if (!toggleBtn || !drawer) return;

  const isOpen = !drawer.classList.contains('hidden');
  const hasContext =
    linkVal !== 'nao-informado' || (Number.isFinite(contractedVal) && contractedVal > 0);

  toggleBtn.classList.toggle('has-context', hasContext);
  if (isOpen) {
    toggleBtn.textContent = 'Ocultar contexto';
  } else {
    toggleBtn.textContent = hasContext ? 'Contexto definido' : '+ Contexto opcional';
  }
}

export function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
