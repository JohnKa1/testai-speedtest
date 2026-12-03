/**
 * Renderização segura (somente createElement/textContent) dos 3 selos práticos
 * de uso, barra comparativa vs. teste anterior e painel de histórico recente.
 */

import { clearElement, createEl } from '../utils/formatters.js';
import { createSvgIcon } from './icons.js';

const LEVEL_TO_TONE = Object.freeze({
  otimo: 'good',
  bom: 'info',
  atencao: 'danger'
});

function formatSignedDelta(value, unit, decimals = 1, lowerIsBetter = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { text: 'N/D', tone: 'neutral' };
  }

  const threshold = decimals === 0 ? 0.5 : 0.05;
  if (Math.abs(value) < threshold) {
    return { text: `0 ${unit}`, tone: 'neutral' };
  }

  const sign = value > 0 ? '+' : '';
  const text = `${sign}${value.toFixed(decimals)} ${unit}`;
  const improved = lowerIsBetter ? value < 0 : value > 0;
  return {
    text,
    tone: improved ? 'good' : 'warning'
  };
}

function formatShortDateTime(rawTimestamp) {
  const d = new Date(rawTimestamp || '');
  if (Number.isNaN(d.getTime())) {
    return 'Data indisponível';
  }
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
}

function formatEntryMetric(value, unit, decimals = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'N/D';
  }
  return `${value.toFixed(decimals)} ${unit}`;
}

/**
 * Atualiza a seção de 3 selos de uso real e o comparativo com o teste anterior.
 *
 * @param {import('../services/usage-verdict.js').UsageVerdict[]} verdicts
 * @param {{
 *   downloadDeltaMbps: number | null,
 *   uploadDeltaMbps: number | null,
 *   pingDeltaMs: number | null,
 *   loadedDeltaMs: number | null
 * } | null} comparisonDelta
 */
export function renderUsageVerdictsAndComparison(verdicts, comparisonDelta) {
  const section = document.getElementById('usageVerdictSection');
  const grid = document.getElementById('usageVerdictGrid');
  const emptyEl = document.getElementById('usageVerdictEmpty');
  const deltaBar = document.getElementById('comparisonDeltaBar');
  if (!section || !grid) return;

  section.classList.remove('hidden');
  clearElement(grid);

  const list = Array.isArray(verdicts) ? verdicts : [];
  emptyEl?.classList?.toggle('hidden', list.length > 0);
  for (const item of list) {
    const tone = LEVEL_TO_TONE[item.level] || 'info';
    const card = createEl('article', 'card usage-verdict-card');
    if (item.reason) {
      card.title = item.reason;
    }

    const top = createEl('div', 'usage-verdict-top');
    const titleWrap = createEl('div', 'usage-verdict-title-wrap');
    const iconSvg = item.icon ? createSvgIcon(item.icon, { size: 18 }) : null;
    if (iconSvg) {
      titleWrap.appendChild(iconSvg);
    }
    titleWrap.appendChild(createEl('h3', 'usage-verdict-title', item.title));
    top.appendChild(titleWrap);
    top.appendChild(createEl('span', `capability-pill tone-${tone}`, item.label));

    card.appendChild(top);
    card.appendChild(createEl('p', 'usage-verdict-reason', item.reason));

    const headroomPct =
      typeof item.headroomPct === 'number' && Number.isFinite(item.headroomPct)
        ? Math.max(0, Math.min(100, Math.round(item.headroomPct)))
        : 50;
    const marginWrap = createEl('div', 'usage-margin-wrap');
    const track = createEl('div', 'usage-margin-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = createEl('div', `usage-margin-fill tone-${tone}`);
    fill.style.width = `${headroomPct}%`;
    track.appendChild(fill);
    marginWrap.appendChild(track);
    if (item.headroomLabel) {
      marginWrap.appendChild(createEl('span', 'usage-margin-label', item.headroomLabel));
    }
    card.appendChild(marginWrap);

    grid.appendChild(card);
  }

  if (!deltaBar) return;
  clearElement(deltaBar);

  if (!comparisonDelta) {
    deltaBar.classList?.add('is-empty');
    deltaBar.appendChild(
      createEl(
        'span',
        'comparison-delta-empty',
        'Primeiro teste registrado — execute outro para comparar.'
      )
    );
    return;
  }

  deltaBar.classList?.remove('is-empty');
  deltaBar.appendChild(createEl('span', 'comparison-delta-label', 'Vs. teste anterior'));

  const dlDelta = formatSignedDelta(comparisonDelta.downloadDeltaMbps, '', 1, false);
  const ulDelta = formatSignedDelta(comparisonDelta.uploadDeltaMbps, '', 1, false);
  const pingDelta = formatSignedDelta(comparisonDelta.pingDeltaMs, 'ms', 0, true);

  const items = [
    { prefix: 'Download', text: dlDelta.text.trim().replace('.', ','), tone: dlDelta.tone },
    { prefix: 'Upload', text: ulDelta.text.trim().replace('.', ','), tone: ulDelta.tone },
    { prefix: 'Ping', text: pingDelta.text.trim(), tone: pingDelta.tone }
  ];

  for (const chip of items) {
    deltaBar.appendChild(
      createEl('span', `comparison-delta-chip tone-${chip.tone}`, `${chip.prefix} ${chip.text}`)
    );
  }
}

/**
 * Restaura a seção de selos de uso para estado aguardando durante uma nova medição.
 */
export function resetUsageVerdictsUI() {
  const grid = document.getElementById('usageVerdictGrid');
  const emptyEl = document.getElementById('usageVerdictEmpty');
  const deltaBar = document.getElementById('comparisonDeltaBar');
  clearElement(grid);
  clearElement(deltaBar);
  emptyEl?.classList?.remove('hidden');
}

/**
 * Renderiza a lista discreta de até 10 testes recentes e atualiza os botões de exportação/limpeza.
 *
 * @param {any[]} entries
 */
export function renderRecentHistoryPanel(entries) {
  const listEl = document.getElementById('recentHistoryList');
  const emptyEl = document.getElementById('recentHistoryEmpty');
  const countBadgeEl = document.getElementById('recentHistoryCountBadge');
  const csvBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('recentExportCsvBtn')
  );
  const jsonBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('recentExportJsonBtn')
  );
  const clearBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById('recentClearHistoryBtn')
  );

  const list = Array.isArray(entries) ? entries.slice(0, 10) : [];
  const hasItems = list.length > 0;

  if (countBadgeEl) {
    countBadgeEl.textContent = list.length === 1 ? '1 teste' : `${list.length} testes`;
  }
  if (csvBtn) csvBtn.disabled = !hasItems;
  if (jsonBtn) jsonBtn.disabled = !hasItems;
  if (clearBtn) clearBtn.disabled = !hasItems;
  if (emptyEl) emptyEl.classList.toggle('hidden', hasItems);

  if (!listEl) return;
  clearElement(listEl);

  for (const entry of list) {
    const li = createEl('li', 'recent-history-item');

    const metaRow = createEl('div', 'recent-history-meta');
    metaRow.appendChild(
      createEl(
        'span',
        'recent-history-time mono',
        `${formatShortDateTime(entry.timestamp)} · ${entry.ispName || 'TestAi'} (${entry.serverLabel || 'Edge'})`
      )
    );
    metaRow.appendChild(
      createEl('span', 'recent-history-stability', entry.stabilityLabel || '—')
    );

    const metricsText = `↓ ${formatEntryMetric(entry.downloadMbps, 'Mbps', 1)} · ↑ ${formatEntryMetric(entry.uploadMbps, 'Mbps', 1)} · Ping ${formatEntryMetric(entry.pingMs, 'ms', 0)} · Δ ${formatEntryMetric(entry.loadedDeltaMs, 'ms', 0)}`;
    const metricsRow = createEl('div', 'recent-history-metrics mono', metricsText);

    li.appendChild(metaRow);
    li.appendChild(metricsRow);
    listEl.appendChild(li);
  }
}
