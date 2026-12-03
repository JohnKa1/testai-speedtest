/**
 * Módulo de renderização e humanização do veredito simplificado no Modo Simples.
 */

import { clearElement, createEl, setText } from '../utils/formatters.js';
import { isNonNegativeNumber, METRIC_STATUS } from '../utils/validators.js';
import {
  evaluateLoadedLatencySpikes,
  evaluateProbeLoss
} from '../diagnostics/stability-rules.js';

/**
 * Traduz notações técnicas (`Δ +X ms ↓ / ↑`) do veredito para linguagem humana no Modo Simples,
 * preservando integralmente notas de pico isolado e picos recorrentes sob carga.
 *
 * @param {string | null | undefined} summary
 * @returns {string}
 */
export function humanizeSimpleVerdictSummary(summary) {
  const raw = String(summary || '');
  if (!raw) return '';

  const describePair = (dlRaw, ulRaw) => {
    const dl = Number(dlRaw);
    const ul = Number(ulRaw);
    if (!Number.isFinite(dl) && !Number.isFinite(ul)) {
      return 'variação de latência não medida durante download e upload';
    }
    const maxDelta = Math.max(Number.isFinite(dl) ? dl : 0, Number.isFinite(ul) ? ul : 0);
    if (maxDelta <= 0) {
      return 'sem aumento de latência durante download e upload';
    }
    if (maxDelta <= 15) {
      return 'aumento mínimo de latência sob carga';
    }
    if (maxDelta <= 40) {
      return 'aumento leve de latência sob carga';
    }
    return `aumento perceptível de latência (+${Math.round(maxDelta)} ms) sob carga`;
  };

  let out = raw;

  out = out.replace(
    /\s*e mínima variação sob saturação\s*\((?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↓\s*\/\s*(?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↑\)/gi,
    (_, dl, ul) => {
      const dlN = Number(dl);
      const ulN = Number(ul);
      if (dlN === 0 && ulN === 0) {
        return ', sem aumento de latência durante download e upload';
      }
      return `, com ${describePair(dl, ul)}`;
    }
  );

  out = out.replace(
    /\s*e variação mediana controlada sob carga\s*\((?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↓\s*\/\s*(?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↑\)/gi,
    (_, dl, ul) => {
      const dlN = Number(dl);
      const ulN = Number(ul);
      if (dlN === 0 && ulN === 0) {
        return ', sem aumento mediano de latência durante download e upload';
      }
      return `, com ${describePair(dl, ul)}`;
    }
  );

  out = out.replace(
    /\((?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↓\s*\/\s*(?:Δ\s*)?(?:\+(\d+)\s*ms|N\/D)\s*↑\)/gi,
    (_, dl, ul) => `(${describePair(dl, ul)})`
  );

  out = out.replace(
    /\(Δ\s*\+(\d+)\s*ms no download e Δ\s*\+(\d+)\s*ms no upload\)/gi,
    '(aumento de +$1 ms no download e +$2 ms no upload)'
  );

  out = out.replace(/Δ\s*\+(\d+)\s*ms/g, 'aumento de +$1 ms');
  out = out.replace(/Δ\s*N\/D/g, 'variação indisponível');
  out = out.replace(/\s*\(P(?:90|50)\)/gi, '');

  return out;
}

/**
 * @param {import('../types.js').DiagnosisResult} diagnosis
 */
export function renderSimpleVerdict(diagnosis) {
  const card = document.getElementById('simpleVerdictCard');
  const badge = document.getElementById('simpleVerdictBadge');
  const dot = document.getElementById('simpleVerdictDot');
  if (!card) return;

  card.classList.remove('hidden', 'severity-good', 'severity-warning', 'severity-danger');
  card.classList.add(`severity-${diagnosis.severity}`);

  if (dot) {
    dot.classList.remove('tone-good', 'tone-warning', 'tone-danger', 'tone-info');
    dot.classList.add(`tone-${diagnosis.severity || 'info'}`);
  }

  if (badge) {
    const labels = {
      good: 'CONEXÃO SAUDÁVEL',
      warning: 'PONTO DE ATENÇÃO',
      danger: 'GARGALO DETECTADO'
    };
    badge.textContent = labels[diagnosis.severity] || 'DIAGNÓSTICO';
  }
  setText('simpleVerdictTitle', diagnosis.title);
  setText('simpleVerdictSummary', humanizeSimpleVerdictSummary(diagnosis.summary));
}

const CONTEXTUAL_STABILITY_WIFI_MESSAGE =
  'Oscilações desse tipo podem ser comuns em conexões Wi-Fi, especialmente devido à distância do roteador, interferências e congestionamento do sinal. Isso não significa necessariamente um problema na fibra.';

const CONTEXTUAL_STABILITY_ETHERNET_MESSAGE =
  'Mesmo em conexão cabeada, oscilações isoladas sob uso intenso podem ocorrer por fila temporária no roteador, qualidade do cabo ou outros dispositivos usando a rede local — sem necessariamente indicar problema na fibra.';

const CONTEXTUAL_STABILITY_NEUTRAL_MESSAGE =
  'Oscilações isoladas sob uso intenso podem ocorrer por fila temporária no roteador, uso simultâneo de outros dispositivos na rede local ou variações de sinal no ambiente — sem necessariamente indicar um problema na fibra.';

/**
 * Avalia se o card de Estabilidade deve oferecer explicação contextual ao usuário:
 * somente quando Download, Upload e Ping estão excelentes, sem perda de pacotes
 * significativa ou picos recorrentes, e a Estabilidade ficou abaixo de "Moderada".
 *
 * Não altera métricas, classificação, histórico ou diagnóstico técnico.
 *
 * @param {import('../types.js').SpeedTestResult | null | undefined} result
 * @param {{ label?: string, sub?: string, tone?: string } | null | undefined} stability
 * @returns {{
 *   available: boolean,
 *   triggerLabel: string,
 *   title: string,
 *   message: string,
 *   connectionKind: 'ethernet' | 'wifi' | 'unknown' | 'none'
 * }}
 */
export function resolveStabilityContextualExplanation(result, stability) {
  const unavailable = {
    available: false,
    triggerLabel: '',
    title: '',
    message: '',
    connectionKind: /** @type {'none'} */ ('none')
  };

  if (!result || result.incomplete === true || !stability) {
    return unavailable;
  }

  const label = String(stability.label || '').trim();
  const isBelowModerate =
    stability.tone === 'danger' ||
    /^(sens[ií]vel|inst[aá]vel|aten[cç][aã]o|cr[ií]tica|baixa|ruim)$/i.test(label);
  if (!isBelowModerate || /^(excelente|moderada|parcial|inconclusiva)$/i.test(label)) {
    return unavailable;
  }

  const m = /** @type {Partial<import('../types.js').SpeedTestMetrics>} */ (result.metrics || {});
  const dlMeasured =
    m.download?.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(m.download.value);
  const ulMeasured =
    m.upload?.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(m.upload.value);
  const pingMeasured =
    m.ping?.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(m.ping.value);
  if (!dlMeasured || !ulMeasured || !pingMeasured) {
    return unavailable;
  }

  const dl = Number(m.download.value);
  const ul = Number(m.upload.value);
  const ping = Number(m.ping.value);
  const contracted = isNonNegativeNumber(result.context?.contractedMbps)
    ? Number(result.context.contractedMbps)
    : null;

  const dlExcellent = dl >= 100 && (!contracted || dl >= contracted * 0.75);
  const ulExcellent = ul >= 50;
  const pingExcellent = ping <= 25;
  if (!dlExcellent || !ulExcellent || !pingExcellent) {
    return unavailable;
  }

  const probeLoss = evaluateProbeLoss(result);
  if (probeLoss.isSevereLoss || probeLoss.isModerateLoss || probeLoss.hasRelevantLoss) {
    return unavailable;
  }

  const rawSpikes = result.loadedSpikes;
  const loadedSpikes =
    rawSpikes && typeof rawSpikes.status === 'string'
      ? rawSpikes
      : evaluateLoadedLatencySpikes(result);
  if (loadedSpikes.status === 'recurrent') {
    return unavailable;
  }

  const linkType = String(result.context?.linkType || '').trim().toLowerCase();
  const isEthernet = linkType === 'ethernet' || linkType === 'cabo';
  const isWifi = linkType.startsWith('wifi') || linkType.startsWith('wi-fi');

  const connectionKind = isEthernet
    ? /** @type {'ethernet'} */ ('ethernet')
    : isWifi
      ? /** @type {'wifi'} */ ('wifi')
      : /** @type {'unknown'} */ ('unknown');
  const message = isEthernet
    ? CONTEXTUAL_STABILITY_ETHERNET_MESSAGE
    : isWifi
      ? CONTEXTUAL_STABILITY_WIFI_MESSAGE
      : CONTEXTUAL_STABILITY_NEUTRAL_MESSAGE;

  return {
    available: true,
    triggerLabel: 'Entender',
    title: 'Entenda esta oscilação',
    message,
    connectionKind
  };
}

/**
 * Atualiza a interatividade e a explicação contextual do card `#simpleStabilityCard`
 * sem alterar a classificação ou os textos originais da estabilidade.
 *
 * @param {import('../types.js').SpeedTestResult | null} result
 * @param {{ label?: string, sub?: string, tone?: string } | null} stability
 */
export function updateSimpleStabilityCardUI(result, stability) {
  if (typeof document === 'undefined' || !document) return;
  const card = document.getElementById('simpleStabilityCard');
  const hint = document.getElementById('simpleStabilityHint');
  const detail = document.getElementById('simpleStabilityDetail');
  if (!card || !hint || !detail) return;

  const info = resolveStabilityContextualExplanation(result, stability);
  card.classList.remove('is-expanded');
  detail.classList.add('hidden');
  clearElement(detail);

  if (!info.available) {
    card.classList.remove('is-interactive');
    card.removeAttribute('role');
    card.removeAttribute('tabindex');
    card.removeAttribute('aria-expanded');
    card.removeAttribute('aria-controls');
    card.removeAttribute('aria-label');
    hint.textContent = '';
    hint.classList.add('hidden');
    return;
  }

  card.classList.add('is-interactive');
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-controls', 'simpleStabilityDetail');
  card.setAttribute('aria-expanded', 'false');
  card.setAttribute(
    'aria-label',
    `Estabilidade ${stability?.label || ''}. Toque para entender: ${info.title}`
  );
  hint.textContent = info.triggerLabel;
  hint.classList.remove('hidden');

  const titleEl = createEl('strong', '', info.title);
  const textEl = createEl('p', '', info.message);
  detail.appendChild(titleEl);
  detail.appendChild(textEl);
}

/**
 * Renderiza os 4 cartões práticos de uso ("Ver mais usos") dentro de `#moreUsesDisclosure`
 * exclusivamente via DOM API segura.
 *
 * @param {import('../types.js').CapabilityCard[]} capabilities
 */
export function renderPracticalCapabilitiesPanel(capabilities) {
  if (typeof document === 'undefined' || !document) return;
  const grid = document.getElementById('capabilitiesGrid');
  const emptyEl = document.getElementById('moreUsesEmpty');
  if (!grid) return;

  clearElement(grid);
  const list = Array.isArray(capabilities) ? capabilities : [];
  if (list.length === 0) {
    grid.classList.add('hidden');
    emptyEl?.classList?.remove('hidden');
    return;
  }

  emptyEl?.classList?.add('hidden');
  grid.classList.remove('hidden');

  for (const cap of list) {
    const tone =
      cap.tone === 'good' || cap.tone === 'warning' || cap.tone === 'danger' || cap.tone === 'info'
        ? cap.tone
        : 'info';
    const card = createEl('article', 'capability-card');

    const head = createEl('div', 'capability-card-head');
    head.appendChild(createEl('h3', 'capability-card-title', cap.title || ''));
    head.appendChild(createEl('span', `capability-pill tone-${tone}`, cap.status || '—'));

    card.appendChild(head);
    if (cap.description) {
      card.appendChild(createEl('p', 'capability-card-detail', cap.description));
    }
    grid.appendChild(card);
  }
}

/**
 * Limpa a grade de "Ver mais usos" ao iniciar ou cancelar uma medição.
 */
export function resetPracticalCapabilitiesPanel() {
  if (typeof document === 'undefined' || !document) return;
  const grid = document.getElementById('capabilitiesGrid');
  const emptyEl = document.getElementById('moreUsesEmpty');
  if (grid) {
    clearElement(grid);
    grid.classList.add('hidden');
  }
  emptyEl?.classList?.remove('hidden');
}

/**
 * Sincroniza o resumo dentro do acordeão `#connectionDetailsDisclosure`, respeitando
 * integralmente o modo de privacidade `hidden` (nunca exibindo IP/ASN/ISP ocultos).
 *
 * @param {{
 *   routeLabel?: string | null,
 *   pingText?: string | null,
 *   ipDisplayText?: string | null,
 *   ipShareMode?: 'full' | 'masked' | 'hidden',
 *   isLoadingIp?: boolean
 * }} info
 */
export function updateConnectionDetailsSummary(info = {}) {
  if (typeof document === 'undefined' || !document) return;

  if (info.routeLabel) {
    setText('connDetailRoute', info.routeLabel);
  }
  setText('connDetailPing', info.pingText || '—');

  if (info.ipShareMode === 'hidden') {
    setText('connDetailIp', 'Oculto pela privacidade');
    return;
  }
  if (info.isLoadingIp) {
    setText('connDetailIp', 'Detectando...');
    return;
  }
  setText('connDetailIp', info.ipDisplayText || 'Indisponível');
}

/**
 * Registra clique/toque e suporte de teclado (Enter/Espaço) para abrir/fechar
 * a explicação contextual no card de Estabilidade.
 */
export function setupSimpleStabilityCardInteraction() {
  if (typeof document === 'undefined' || !document) return;
  const card = document.getElementById('simpleStabilityCard');
  const detail = document.getElementById('simpleStabilityDetail');
  if (!card || !detail || card.dataset?.contextualBound === 'true') return;
  if (card.dataset) {
    card.dataset.contextualBound = 'true';
  }

  const toggleDetail = () => {
    if (!card.classList.contains('is-interactive')) return;
    const willOpen = detail.classList.contains('hidden');
    detail.classList.toggle('hidden', !willOpen);
    card.classList.toggle('is-expanded', willOpen);
    card.setAttribute('aria-expanded', String(willOpen));
  };

  card.addEventListener('click', toggleDetail);
  card.addEventListener('keydown', (e) => {
    if (!card.classList.contains('is-interactive')) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleDetail();
    }
  });
}
