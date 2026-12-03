/**
 * Gerador de card visual (PNG via Canvas 2D nativo) e compartilhamento
 * para WhatsApp / Web Share API com fallback para download direto em desktop.
 */

import { DEFAULT_RUNTIME_CONFIG, resolveRuntimeRoute } from './runtime-config.js';
import {
  computeResultVerificationCode,
  DEFAULT_IP_SHARE_MODE,
  formatClientIpForDisplay
} from './client-network.service.js';
import { evaluateSimpleStability } from '../diagnostics/capability-advisor.js';
import {
  evaluateLoadedLatencySpikes,
  evaluateProbeLoss
} from '../diagnostics/stability-rules.js';
import {
  computeCoherentLatencyDeltaMs,
  formatDeltaMs,
  formatMetricWithUnit,
  resolvePrimaryAndPeakSpeed
} from '../utils/formatters.js';
import { isNonNegativeNumber, METRIC_STATUS } from '../utils/validators.js';

function padTwo(value) {
  return String(value).padStart(2, '0');
}

function resolveResultDate(result) {
  const raw = result?.timestamp || Date.now();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/**
 * Gera o nome de arquivo padronizado para download/compartilhamento do PNG.
 *
 * @param {Partial<import('../types.js').SpeedTestResult> | null | undefined} result
 * @returns {string}
 */
export function buildShareFilename(result) {
  const d = resolveResultDate(result);
  const yyyy = d.getFullYear();
  const mm = padTwo(d.getMonth() + 1);
  const dd = padTwo(d.getDate());
  const hh = padTwo(d.getHours());
  const min = padTwo(d.getMinutes());
  return `testai-resultado-${yyyy}${mm}${dd}-${hh}${min}.png`;
}

/**
 * Extrai e normaliza métricas e textos exibidos tanto no resumo textual
 * quanto no card Canvas 2D, evitando divergência entre ambos.
 *
 * @param {any} result
 * @param {any} [runtimeConfig]
 */
function extractShareCardData(result, runtimeConfig = DEFAULT_RUNTIME_CONFIG) {
  const cfg = runtimeConfig || DEFAULT_RUNTIME_CONFIG;
  const ispName =
    typeof cfg.ispName === 'string' && cfg.ispName.trim().length > 0
      ? cfg.ispName.trim()
      : DEFAULT_RUNTIME_CONFIG.ispName;
  const serverLabel =
    typeof result?.server?.label === 'string' && result.server.label.trim().length > 0
      ? result.server.label.trim()
      : typeof cfg.serverLabel === 'string' && cfg.serverLabel.trim().length > 0
        ? cfg.serverLabel.trim()
        : DEFAULT_RUNTIME_CONFIG.serverLabel;

  const measurementMode =
    (result?.measurementMode || cfg.measurementMode) === 'commercial'
      ? 'commercial'
      : 'sustained';
  const isCommercial = measurementMode === 'commercial';

  const m = result?.metrics || {};
  const dlInfo = resolvePrimaryAndPeakSpeed(
    result?.series?.downloadPoints || [],
    m.download,
    result?.stats?.download || null,
    { measurementMode }
  );
  const ulInfo = resolvePrimaryAndPeakSpeed(
    result?.series?.uploadPoints || [],
    m.upload,
    result?.stats?.upload || null,
    { measurementMode }
  );

  const dlMeasured =
    dlInfo.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(dlInfo.primary);
  const ulMeasured =
    ulInfo.status === METRIC_STATUS.MEASURED && isNonNegativeNumber(ulInfo.primary);

  const dlPrimaryText = formatMetricWithUnit(dlInfo.primary, 'Mbps', 1, dlInfo.status);
  const ulPrimaryText = formatMetricWithUnit(ulInfo.primary, 'Mbps', 1, ulInfo.status);

  const dlNumberText = dlMeasured ? Number(dlInfo.primary).toFixed(1) : dlPrimaryText;
  const ulNumberText = ulMeasured ? Number(ulInfo.primary).toFixed(1) : ulPrimaryText;

  let dlSubText = isCommercial ? 'Modo P90' : 'Média sustentada';
  if (isCommercial) {
    if (isNonNegativeNumber(dlInfo.sustained)) {
      dlSubText = `Sustentado: ${dlInfo.sustained.toFixed(1)} Mbps`;
    } else if (isNonNegativeNumber(dlInfo.peak)) {
      dlSubText = `Pico: ${dlInfo.peak.toFixed(1)} Mbps`;
    }
  } else if (isNonNegativeNumber(dlInfo.peak)) {
    dlSubText = `Pico: ${dlInfo.peak.toFixed(1)} Mbps`;
  }

  let ulSubText = isCommercial ? 'Modo P90' : 'Média sustentada';
  if (isCommercial) {
    if (isNonNegativeNumber(ulInfo.sustained)) {
      ulSubText = `Sustentado: ${ulInfo.sustained.toFixed(1)} Mbps`;
    } else if (isNonNegativeNumber(ulInfo.peak)) {
      ulSubText = `Pico: ${ulInfo.peak.toFixed(1)} Mbps`;
    }
  } else if (isNonNegativeNumber(ulInfo.peak)) {
    ulSubText = `Pico: ${ulInfo.peak.toFixed(1)} Mbps`;
  }

  const pingText = formatMetricWithUnit(
    m.ping?.value,
    'ms',
    0,
    m.ping?.status || METRIC_STATUS.UNAVAILABLE
  );
  const jitterText = formatMetricWithUnit(
    m.jitter?.value,
    'ms',
    1,
    m.jitter?.status || METRIC_STATUS.UNAVAILABLE
  );

  const dlDelta =
    m.downloadLatencyDelta?.status === METRIC_STATUS.MEASURED
      ? computeCoherentLatencyDeltaMs(
          m.ping?.value,
          m.downloadLatency?.value,
          m.downloadLatencyDelta.value
        )
      : null;
  const ulDelta =
    m.uploadLatencyDelta?.status === METRIC_STATUS.MEASURED
      ? computeCoherentLatencyDeltaMs(
          m.ping?.value,
          m.uploadLatency?.value,
          m.uploadLatencyDelta.value
        )
      : null;
  const validDeltas = [dlDelta, ulDelta].filter(isNonNegativeNumber);
  const maxDelta = validDeltas.length > 0 ? Math.max(...validDeltas) : null;
  const deltaText = formatDeltaMs(maxDelta);

  const routeType =
    result?.routeType === 'on-net' || result?.routeType === 'off-net-fallback'
      ? result.routeType
      : resolveRuntimeRoute(cfg);
  const routeModeLabel =
    routeType === 'on-net' ? 'Servidor Local (On-Net)' : 'Cloudflare Edge (Off-Net)';

  const stability = evaluateSimpleStability(result, Boolean(result?.incomplete));
  const rawSpikes = result?.loadedSpikes;
  const loadedSpikes =
    rawSpikes && typeof rawSpikes.hasSevereSpike === 'boolean'
      ? rawSpikes
      : evaluateLoadedLatencySpikes(result);
  const probeLoss = evaluateProbeLoss(result);

  let loadAnomalyNote = '';
  if (probeLoss.hasRelevantLoss) {
    loadAnomalyNote = `Perda de sondas: ${Math.round(probeLoss.worstLossPct)}% (${probeLoss.worstPhase})`;
  } else if (loadedSpikes.status === 'recurrent' && loadedSpikes.peakMs !== null) {
    loadAnomalyNote = `Picos sob carga: até ${Math.round(loadedSpikes.peakMs)} ms (${loadedSpikes.peakPhase})`;
  } else if (loadedSpikes.hasSevereSpike && loadedSpikes.peakMs !== null) {
    loadAnomalyNote = `Pico severo: ${Math.round(loadedSpikes.peakMs)} ms (${loadedSpikes.peakPhase})`;
  }

  const d = resolveResultDate(result);
  const dateTimeLabel = `${padTwo(d.getDate())}/${padTwo(d.getMonth() + 1)}/${d.getFullYear()} ${padTwo(d.getHours())}:${padTwo(d.getMinutes())}`;

  const rawClientIp =
    typeof result?.network?.ip === 'string' && result.network.ip.trim().length > 0
      ? result.network.ip.trim()
      : typeof cfg?.clientNetwork?.ip === 'string' && cfg.clientNetwork.ip.trim().length > 0
        ? cfg.clientNetwork.ip.trim()
        : null;
  const ipShareMode = result?.network?.ipShareMode || cfg?.ipShareMode || DEFAULT_IP_SHARE_MODE;
  const displayIp = formatClientIpForDisplay(rawClientIp, ipShareMode);
  const clientIsp =
    typeof result?.network?.isp === 'string' && result.network.isp.trim().length > 0
      ? result.network.isp.trim()
      : typeof cfg?.clientNetwork?.isp === 'string' && cfg.clientNetwork.isp.trim().length > 0
        ? cfg.clientNetwork.isp.trim()
        : '';
  const sessionCode = displayIp
    ? computeResultVerificationCode(result, displayIp, ipShareMode)
    : '';

  return {
    ispName,
    serverLabel,
    routeType,
    routeModeLabel,
    isCommercial,
    dlMeasured,
    ulMeasured,
    dlNumberText,
    ulNumberText,
    dlPrimaryText,
    ulPrimaryText,
    dlSubText,
    ulSubText,
    pingText,
    jitterText,
    deltaText,
    stabilityLabel: stability.label,
    stabilitySub: stability.sub,
    stabilityTone: stability.tone,
    loadAnomalyNote,
    dateTimeLabel,
    displayIp,
    clientIsp,
    sessionCode
  };
}

/**
 * Gera resumo curto em texto puro para acompanhar a imagem no compartilhamento.
 *
 * @param {any} result
 * @param {any} [runtimeConfig]
 * @returns {string}
 */
export function buildShareSummaryText(result, runtimeConfig = DEFAULT_RUNTIME_CONFIG) {
  const data = extractShareCardData(result, runtimeConfig);
  const headerBrand =
    data.ispName !== DEFAULT_RUNTIME_CONFIG.ispName
      ? `${data.ispName} • TestAi`
      : 'TestAi — Medidor de Velocidade';
  const modeLabel = data.isCommercial ? 'Comercial (P90)' : 'Sustentado (P50)';
  const serverDisplay =
    data.serverLabel === 'Cloudflare Edge' && data.routeType !== 'on-net'
      ? `${data.routeModeLabel}`
      : `${data.serverLabel} • ${data.routeModeLabel}`;

  const lines = [
    headerBrand,
    `Servidor: ${serverDisplay} (${data.dateTimeLabel})`,
    `Modo: ${modeLabel}`,
    `Download: ${data.dlPrimaryText} (${data.dlSubText})`,
    `Upload: ${data.ulPrimaryText} (${data.ulSubText})`,
    `Ping: ${data.pingText} | Jitter: ${data.jitterText}`,
    `Latência sob carga: ${data.deltaText} | Estabilidade: ${data.stabilityLabel} (${data.stabilitySub})`
  ];
  if (data.loadAnomalyNote) {
    lines.push(`Alerta sob carga: ${data.loadAnomalyNote}`);
  }
  if (data.displayIp) {
    const ispSuffix = data.clientIsp ? ` (${data.clientIsp})` : '';
    lines.push(`IP da sessão: ${data.displayIp}${ispSuffix} | Sessão: #${data.sessionCode}`);
  }
  return lines.join('\n');
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function resolveToneColor(tone) {
  if (tone === 'good') return '#10B981';
  if (tone === 'warning') return '#F59E0B';
  if (tone === 'danger') return '#EF4444';
  return '#FAFAFA';
}

function drawHeroMetricCard(ctx, opts) {
  const { x, y, width, height, title, numberText, showUnit, subText, accentColor, borderColor } =
    opts;

  drawRoundedRect(ctx, x, y, width, height, 20);
  ctx.fillStyle = 'rgba(16, 19, 27, 0.88)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  // Filete especular de vidro na borda superior
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(x + 24, y + 1, width - 48, 1);

  // Barra superior minimalista de destaque
  drawRoundedRect(ctx, x + 28, y + 24, 48, 4, 2);
  ctx.fillStyle = accentColor;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.fillStyle = accentColor;
  ctx.font = '700 20px Inter, system-ui, sans-serif';
  ctx.fillText(title, x + 28, y + 68);

  ctx.fillStyle = '#FAFAFA';
  ctx.font = '800 84px "JetBrains Mono", monospace';
  ctx.fillText(numberText, x + 28, y + 178);

  if (showUnit) {
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '600 24px Inter, system-ui, sans-serif';
    ctx.fillText('Mbps', x + 28, y + 224);
  }

  ctx.fillStyle = '#A1A1AA';
  ctx.font = '500 21px Inter, system-ui, sans-serif';
  ctx.fillText(subText, x + 28, y + height - 32);
}

function drawQualityCard(ctx, opts) {
  const { x, y, width, height, label, valueText, subText = '', valueColor = '#FAFAFA' } = opts;

  drawRoundedRect(ctx, x, y, width, height, 16);
  ctx.fillStyle = 'rgba(16, 19, 27, 0.88)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();

  // Filete especular de vidro na borda superior
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(x + 20, y + 1, width - 40, 1);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '600 18px Inter, system-ui, sans-serif';
  ctx.fillText(label, x + 28, y + 46);

  ctx.fillStyle = valueColor;
  ctx.font = '700 38px "JetBrains Mono", monospace';
  ctx.fillText(valueText, x + 28, subText ? y + 100 : y + 112);

  if (subText) {
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '500 18px Inter, system-ui, sans-serif';
    ctx.fillText(subText, x + 28, y + 132);
  }
}

/**
 * Renderiza o card visual do resultado em PNG via Canvas 2D nativo.
 *
 * @param {any} result
 * @param {any} [runtimeConfig]
 * @param {{ createCanvas?: (w: number, h: number) => any, width?: number, height?: number }} [deps]
 * @returns {Promise<Blob>}
 */
export async function renderShareCardBlob(
  result,
  runtimeConfig = DEFAULT_RUNTIME_CONFIG,
  deps = {}
) {
  const width = deps.width ?? 1080;
  const height = deps.height ?? 1080;
  const canvas =
    typeof deps.createCanvas === 'function'
      ? deps.createCanvas(width, height)
      : document.createElement('canvas');

  if (!canvas) {
    throw new Error('Elemento Canvas indisponível para gerar card.');
  }

  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Contexto Canvas 2D indisponível.');
  }

  const data = extractShareCardData(result, runtimeConfig);

  // Fundo fosco escuro com blush radial branco de estúdio
  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, width, height);

  if (typeof ctx.createRadialGradient === 'function') {
    const topBlush = ctx.createRadialGradient(width / 2, 120, 20, width / 2, 120, 620);
    topBlush.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
    topBlush.addColorStop(1, 'rgba(5, 6, 8, 0)');
    ctx.fillStyle = topBlush;
    ctx.fillRect(0, 0, width, height);

    const pearlBlush = ctx.createRadialGradient(880, 240, 20, 880, 240, 460);
    pearlBlush.addColorStop(0, 'rgba(226, 232, 240, 0.05)');
    pearlBlush.addColorStop(1, 'rgba(5, 6, 8, 0)');
    ctx.fillStyle = pearlBlush;
    ctx.fillRect(0, 0, width, height);
  }

  // Cabeçalho: provedor, servidor e data/hora
  const pad = 64;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#00E5FF';
  ctx.font = '700 19px Inter, system-ui, sans-serif';
  ctx.fillText('RELATÓRIO DE VELOCIDADE', pad, 92);

  ctx.fillStyle = '#FAFAFA';
  ctx.font = '800 44px Inter, system-ui, sans-serif';
  ctx.fillText(data.ispName, pad, 148);

  ctx.fillStyle = '#A1A1AA';
  ctx.font = '500 23px Inter, system-ui, sans-serif';
  const cardServerLine =
    data.serverLabel === 'Cloudflare Edge' && data.routeType !== 'on-net'
      ? `Servidor: ${data.routeModeLabel}`
      : `Servidor: ${data.serverLabel} • ${data.routeModeLabel}`;
  ctx.fillText(cardServerLine, pad, 188);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#FAFAFA';
  ctx.font = '600 21px "JetBrains Mono", monospace';
  ctx.fillText(data.dateTimeLabel, width - pad, 148);

  ctx.fillStyle = data.isCommercial ? '#00E5FF' : '#A1A1AA';
  ctx.font = '600 18px Inter, system-ui, sans-serif';
  ctx.fillText(data.isCommercial ? 'MODO COMERCIAL · P90' : 'MODO SUSTENTADO · P50', width - pad, 184);

  // Cartões principais: Download e Upload
  const heroY = 216;
  const heroH = 304;
  const heroW = 460;
  const heroGap = 32;

  drawHeroMetricCard(ctx, {
    x: pad,
    y: heroY,
    width: heroW,
    height: heroH,
    title: '↓ DOWNLOAD',
    numberText: data.dlNumberText,
    showUnit: data.dlMeasured,
    subText: data.dlSubText,
    accentColor: '#00E5FF',
    borderColor: 'rgba(0, 229, 255, 0.34)'
  });

  drawHeroMetricCard(ctx, {
    x: pad + heroW + heroGap,
    y: heroY,
    width: heroW,
    height: heroH,
    title: '↑ UPLOAD',
    numberText: data.ulNumberText,
    showUnit: data.ulMeasured,
    subText: data.ulSubText,
    accentColor: '#A78BFA',
    borderColor: 'rgba(167, 139, 250, 0.32)'
  });

  // Grid de qualidade 2x2
  const gridY = 542;
  const cardW = 462;
  const cardH = 144;
  const colGap = 28;
  const rowGap = 20;

  drawQualityCard(ctx, {
    x: pad,
    y: gridY,
    width: cardW,
    height: cardH,
    label: 'PING EM REPOUSO',
    valueText: data.pingText
  });

  drawQualityCard(ctx, {
    x: pad + cardW + colGap,
    y: gridY,
    width: cardW,
    height: cardH,
    label: 'JITTER',
    valueText: data.jitterText
  });

  drawQualityCard(ctx, {
    x: pad,
    y: gridY + cardH + rowGap,
    width: cardW,
    height: cardH,
    label: 'LATÊNCIA SOB CARGA',
    valueText: data.deltaText
  });

  drawQualityCard(ctx, {
    x: pad + cardW + colGap,
    y: gridY + cardH + rowGap,
    width: cardW,
    height: cardH,
    label: 'ESTABILIDADE',
    valueText: data.stabilityLabel,
    subText: data.loadAnomalyNote || data.stabilitySub,
    valueColor: resolveToneColor(data.stabilityTone)
  });

  // Identificação informativa da sessão (IP conforme preferência de privacidade + código de sessão)
  const authY = 872;
  const authH = 64;
  const authW = width - pad * 2;
  drawRoundedRect(ctx, pad, authY, authW, authH, 14);
  ctx.fillStyle = 'rgba(16, 19, 27, 0.92)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = data.displayIp
    ? 'rgba(0, 229, 255, 0.30)'
    : 'rgba(255, 255, 255, 0.10)';
  ctx.stroke();

  drawRoundedRect(ctx, pad + 22, authY + 26, 12, 12, 6);
  ctx.fillStyle = data.displayIp ? '#10B981' : '#A1A1AA';
  ctx.fill();

  ctx.textAlign = 'left';
  if (data.displayIp) {
    ctx.fillStyle = '#FAFAFA';
    ctx.font = '600 20px "JetBrains Mono", monospace';
    const ispTag = data.clientIsp ? ` · ${data.clientIsp.slice(0, 22)}` : '';
    ctx.fillText(`IP DA SESSÃO · ${data.displayIp}${ispTag}`, pad + 46, authY + 39);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#00E5FF';
    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.fillText(`#${data.sessionCode}`, width - pad - 22, authY + 39);
  } else {
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '500 19px Inter, system-ui, sans-serif';
    ctx.fillText('Medição executada localmente no dispositivo do usuário', pad + 46, authY + 39);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText(String(result?.id || 'TestAi').slice(0, 18), width - pad - 22, authY + 39);
  }

  // Rodapé discreto
  const footerLineY = 958;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(pad, footerLineY, width - pad * 2, 1);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '600 22px Inter, system-ui, sans-serif';
  const footerLeft =
    data.ispName !== DEFAULT_RUNTIME_CONFIG.ispName
      ? `${data.ispName} • Tecnologia TestAi`
      : 'TestAi — Diagnóstico Inteligente de Internet';
  ctx.fillText(footerLeft, pad, 1008);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#00E5FF';
  ctx.font = '600 20px "JetBrains Mono", monospace';
  ctx.fillText('PWA · Medição em tempo real', width - pad, 1008);

  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Falha ao converter o card Canvas para PNG.'));
        }
      }, 'image/png');
    });
  }

  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' });
  }

  throw new Error('Canvas atual não suporta exportação em Blob PNG.');
}

/**
 * Compartilha o card visual via Web Share API (com arquivo PNG) no mobile
 * ou aciona download direto do PNG como fallback em desktop.
 *
 * @param {any} result
 * @param {any} [runtimeConfig]
 * @param {{
 *   navigatorObj?: any,
 *   doc?: any,
 *   urlApi?: any,
 *   FileCtor?: any,
 *   renderBlob?: typeof renderShareCardBlob,
 *   createCanvas?: (w: number, h: number) => any
 * }} [deps]
 * @returns {Promise<{ status: 'shared' | 'downloaded' | 'cancelled', filename: string, text: string, blob: Blob }>}
 */
export async function shareTestResult(
  result,
  runtimeConfig = DEFAULT_RUNTIME_CONFIG,
  deps = {}
) {
  const navigatorObj = deps.navigatorObj ?? globalThis.navigator;
  const doc = deps.doc ?? globalThis.document;
  const urlApi = deps.urlApi ?? globalThis.URL;
  const FileCtor = deps.FileCtor ?? globalThis.File;
  const renderBlob = deps.renderBlob ?? renderShareCardBlob;

  const filename = buildShareFilename(result);
  const text = buildShareSummaryText(result, runtimeConfig);
  const ispName =
    typeof runtimeConfig?.ispName === 'string' && runtimeConfig.ispName.trim().length > 0
      ? runtimeConfig.ispName.trim()
      : DEFAULT_RUNTIME_CONFIG.ispName;
  const title =
    ispName !== DEFAULT_RUNTIME_CONFIG.ispName
      ? `Resultado de Velocidade — ${ispName}`
      : 'Resultado de Velocidade — TestAi';

  const blob = await renderBlob(result, runtimeConfig, { createCanvas: deps.createCanvas });

  const supportsWebShare =
    typeof FileCtor === 'function' &&
    typeof navigatorObj?.canShare === 'function' &&
    typeof navigatorObj?.share === 'function';

  if (supportsWebShare) {
    try {
      const file = new FileCtor([blob], filename, { type: 'image/png' });
      if (navigatorObj.canShare({ files: [file] })) {
        await navigatorObj.share({ files: [file], title, text });
        return { status: 'shared', filename, text, blob };
      }
    } catch (err) {
      if (err && typeof err === 'object' && /** @type {any} */ (err).name === 'AbortError') {
        return { status: 'cancelled', filename, text, blob };
      }
      // Outras falhas de Web Share seguem para o download automático do PNG
    }
  }

  if (
    !doc ||
    typeof doc.createElement !== 'function' ||
    !urlApi ||
    typeof urlApi.createObjectURL !== 'function'
  ) {
    throw new Error('Ambiente sem suporte para download do card PNG.');
  }

  const objectUrl = urlApi.createObjectURL(blob);
  try {
    const anchor = doc.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    if (anchor.style) {
      anchor.style.display = 'none';
    }
    if (doc.body && typeof doc.body.appendChild === 'function') {
      doc.body.appendChild(anchor);
    }
    if (typeof anchor.click === 'function') {
      anchor.click();
    }
    if (typeof anchor.remove === 'function') {
      anchor.remove();
    } else if (doc.body && typeof doc.body.removeChild === 'function') {
      doc.body.removeChild(anchor);
    }
  } finally {
    if (typeof urlApi.revokeObjectURL === 'function') {
      urlApi.revokeObjectURL(objectUrl);
    }
  }

  return { status: 'downloaded', filename, text, blob };
}
