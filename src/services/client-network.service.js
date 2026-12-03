/**
 * Serviço de identificação de IP de sessão, metadados de rede do usuário (ASN/ISP/PoP)
 * e identificador determinístico não-criptográfico para referência de resultados.
 */

import { resolveRuntimeRoute, RUNTIME_ROUTES } from './runtime-config.js';

export const IP_SHARE_MODES = Object.freeze({
  FULL: 'full',
  MASKED: 'masked',
  HIDDEN: 'hidden'
});

export const DEFAULT_IP_SHARE_MODE = IP_SHARE_MODES.MASKED;
export const IP_SHARE_MODE_STORAGE_KEY = 'testai_ip_share_mode_v1';
const DEFAULT_FETCH_TIMEOUT_MS = 2400;

function isValidIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return false;
  }
  return true;
}

/**
 * Expande um endereço IPv6 (incluindo notação `::` e IPv4-mapped/translated)
 * para 8 grupos de 16 bits. Retorna `null` se o formato for inválido.
 *
 * @param {string} ip
 * @returns {number[] | null}
 */
export function expandIpv6ToEightGroups(ip) {
  if (typeof ip !== 'string') return null;
  let working = ip.trim().toLowerCase();
  if (!working.includes(':') || working.includes(':::')) return null;

  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = working.slice(lastColon + 1);
    if (!isValidIpv4(v4Part)) return null;
    const octets = v4Part.split('.').map(Number);
    const highHex = ((octets[0] << 8) | octets[1]).toString(16);
    const lowHex = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${highHex}:${lowHex}`;
  }

  const dblParts = working.split('::');
  if (dblParts.length > 2) return null;

  const parseSegment = (seg) => {
    if (seg === '') return [];
    const tokens = seg.split(':');
    const out = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const groups = parseSegment(dblParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegment(dblParts[0]);
  const right = parseSegment(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function isValidIpv6(ip) {
  return expandIpv6ToEightGroups(ip) !== null;
}

/**
 * Retorna a versão do IP válido (`4` para IPv4, `6` para IPv6, `0` se inválido).
 *
 * @param {any} value
 * @returns {0 | 4 | 6}
 */
export function getIpVersion(value) {
  if (typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || /\s/.test(trimmed)) return 0;
  if (isValidIpv4(trimmed)) return 4;
  if (isValidIpv6(trimmed)) return 6;
  return 0;
}

/**
 * @param {any} value
 * @returns {boolean}
 */
export function isValidIpAddress(value) {
  return getIpVersion(value) !== 0;
}

function isIpv4MappedGroups(groups) {
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  );
}

function isIpv4TranslatedGroups(groups) {
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0xffff &&
    groups[5] === 0
  );
}

/**
 * Verifica se o endereço é sintaticamente válido e utilizável como IP de cliente
 * (rejeita explicitamente `0.0.0.0`, `::`, `::1` e `fe80::/10` link-local, sem
 * bloquear endereços públicos IPv4/IPv6 válidos).
 *
 * @param {any} value
 * @returns {boolean}
 */
export function isUsableClientIp(value) {
  const version = getIpVersion(value);
  if (version === 0 || typeof value !== 'string') return false;
  const trimmed = value.trim();

  if (version === 4) {
    return trimmed !== '0.0.0.0';
  }

  const groups = expandIpv6ToEightGroups(trimmed);
  if (!groups) return false;

  const isUnspecified = groups.every((g) => g === 0);
  if (isUnspecified) return false;

  const isLoopback =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1;
  if (isLoopback) return false;

  // fe80::/10 (link-local, inclui fe80::1 e variações)
  if ((groups[0] & 0xffc0) === 0xfe80) return false;

  if ((isIpv4MappedGroups(groups) || isIpv4TranslatedGroups(groups)) && groups[6] === 0 && groups[7] === 0) {
    return false;
  }

  return true;
}

/**
 * Indica se a preferência de privacidade permite consulta automática de IP no boot/reconexão.
 *
 * @param {'full' | 'masked' | 'hidden'} [ipShareMode]
 * @returns {boolean}
 */
export function shouldAutoFetchClientNetwork(ipShareMode = DEFAULT_IP_SHARE_MODE) {
  return ipShareMode !== IP_SHARE_MODES.HIDDEN;
}

/**
 * Faz o parse do payload texto de `cdn-cgi/trace` da Cloudflare.
 *
 * @param {string} text
 * @returns {{ ip: string | null, colo: string | null, loc: string | null }}
 */
export function parseCloudflareTrace(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ip: null, colo: null, loc: null };
  }
  /** @type {Record<string, string>} */
  const map = {};
  for (const line of text.split(/\r?\n/)) {
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key && val) {
      map[key] = val;
    }
  }
  return {
    ip: isUsableClientIp(map.ip) ? map.ip.trim() : null,
    colo: typeof map.colo === 'string' && map.colo.length >= 3 ? map.colo.toUpperCase() : null,
    loc: typeof map.loc === 'string' && map.loc.length === 2 ? map.loc.toUpperCase() : null
  };
}

function readCleanString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteCoord(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs, asJson = true) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  const timeoutPromise = new Promise((_, reject) => {
    timer = globalThis.setTimeout(() => {
      try {
        controller?.abort('timeout');
      } catch {
        // noop
      }
      reject(new Error('NETWORK_META_TIMEOUT'));
    }, timeoutMs);
  });

  try {
    const res = await Promise.race([
      fetchImpl(url, {
        cache: 'no-store',
        mode: 'cors',
        signal: controller?.signal
      }),
      timeoutPromise
    ]);
    if (!res || !res.ok) {
      return null;
    }
    return asJson ? await res.json() : await res.text();
  } catch {
    return null;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Consulta o IP e metadados de rede do usuário:
 * 1) `endpoints.meta` (On-Net ISP `/api/meta`, quando configurado) — em instalações On-Net,
 *    encerra imediatamente em caso de sucesso ou falha sem consultar serviços externos
 *    (salvo quando `allowExternalFallback: true` for explicitamente informado).
 * 2) `https://speed.cloudflare.com/meta` (IP + ASN + Cidade + Colo + Lat/Lon)
 * 3) `https://one.one.one.one/cdn-cgi/trace` (fallback resiliente para IP/Colo)
 *
 * Nunca lança exceção; retorna estrutura normalizada mesmo offline.
 *
 * @param {any} [runtimeConfig]
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   timeoutMs?: number,
 *   allowExternalFallback?: boolean
 * }} [deps]
 * @returns {Promise<import('../types.js').ClientNetworkInfo>}
 */
export async function fetchClientNetworkInfo(
  runtimeConfig = null,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    allowExternalFallback = false
  } = {}
) {
  const safeTimeout =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.floor(Number(timeoutMs))
      : DEFAULT_FETCH_TIMEOUT_MS;

  /** @type {import('../types.js').ClientNetworkInfo} */
  const baseResult = {
    ok: false,
    ip: null,
    ipVersion: 0,
    isp: null,
    asn: null,
    city: null,
    region: null,
    country: null,
    colo: null,
    latitude: null,
    longitude: null,
    source: 'unavailable',
    fetchedAt: new Date().toISOString()
  };

  if (typeof fetchImpl !== 'function') {
    return baseResult;
  }

  const metaUrl = readCleanString(runtimeConfig?.endpoints?.meta);
  const hasLocalMetaEndpoint = Boolean(metaUrl && !/speed\.cloudflare\.com\/meta/i.test(metaUrl));
  const isOnNetRuntime =
    hasLocalMetaEndpoint ||
    (Boolean(runtimeConfig) && resolveRuntimeRoute(runtimeConfig) === RUNTIME_ROUTES.ON_NET);

  if (hasLocalMetaEndpoint && metaUrl) {
    const metaPayload = await fetchWithTimeout(fetchImpl, metaUrl, safeTimeout, true);
    if (metaPayload && typeof metaPayload === 'object' && isUsableClientIp(metaPayload.clientIp)) {
      const onNetIp = metaPayload.clientIp.trim();
      const onNetIsp = readCleanString(metaPayload.ispName);
      return {
        ...baseResult,
        ok: true,
        ip: onNetIp,
        ipVersion: getIpVersion(onNetIp),
        isp: onNetIsp,
        source: 'on-net-meta',
        fetchedAt: new Date().toISOString()
      };
    }
  }

  if (isOnNetRuntime && !allowExternalFallback) {
    return baseResult;
  }

  const cfMeta = await fetchWithTimeout(
    fetchImpl,
    'https://speed.cloudflare.com/meta',
    safeTimeout,
    true
  );

  if (cfMeta && typeof cfMeta === 'object') {
    const cfIp = isUsableClientIp(cfMeta.clientIp) ? cfMeta.clientIp.trim() : null;
    const asnRaw = cfMeta.asn !== undefined && cfMeta.asn !== null ? String(cfMeta.asn).trim() : '';
    const asnFormatted = asnRaw ? (asnRaw.toUpperCase().startsWith('AS') ? asnRaw : `AS${asnRaw}`) : null;
    const coloRaw = readCleanString(cfMeta.colo);

    if (cfIp || coloRaw || cfMeta.city) {
      return {
        ok: Boolean(cfIp),
        ip: cfIp,
        ipVersion: getIpVersion(cfIp),
        isp: readCleanString(cfMeta.asOrganization),
        asn: asnFormatted,
        city: readCleanString(cfMeta.city),
        region: readCleanString(cfMeta.region),
        country: readCleanString(cfMeta.country),
        colo: coloRaw ? coloRaw.toUpperCase() : null,
        latitude: readFiniteCoord(cfMeta.latitude),
        longitude: readFiniteCoord(cfMeta.longitude),
        source: 'cloudflare-meta',
        fetchedAt: new Date().toISOString()
      };
    }
  }

  const traceText = await fetchWithTimeout(
    fetchImpl,
    'https://one.one.one.one/cdn-cgi/trace',
    safeTimeout,
    false
  );
  const parsedTrace = parseCloudflareTrace(traceText);
  if (parsedTrace.ip) {
    return {
      ...baseResult,
      ok: true,
      ip: parsedTrace.ip,
      ipVersion: getIpVersion(parsedTrace.ip),
      country: parsedTrace.loc,
      colo: parsedTrace.colo,
      source: 'cloudflare-trace',
      fetchedAt: new Date().toISOString()
    };
  }

  return baseResult;
}

/**
 * Formata o endereço IP de acordo com a preferência de privacidade para exibição/compartilhamento.
 *
 * @param {string | null | undefined} ip
 * @param {'full' | 'masked' | 'hidden'} [mode]
 * @returns {string | null}
 */
export function formatClientIpForDisplay(ip, mode = DEFAULT_IP_SHARE_MODE) {
  if (mode === IP_SHARE_MODES.HIDDEN) {
    return null;
  }
  if (!isUsableClientIp(ip) || typeof ip !== 'string') {
    return null;
  }
  const version = getIpVersion(ip);
  const trimmed = ip.trim();
  if (mode === IP_SHARE_MODES.FULL) {
    return trimmed;
  }

  if (version === 4) {
    const parts = trimmed.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.•••`;
  }

  const groups = expandIpv6ToEightGroups(trimmed);
  if (!groups) {
    return null;
  }

  if (isIpv4MappedGroups(groups)) {
    const o1 = (groups[6] >>> 8) & 0xff;
    const o2 = groups[6] & 0xff;
    const o3 = (groups[7] >>> 8) & 0xff;
    return `::ffff:${o1}.${o2}.${o3}.•••`;
  }

  if (isIpv4TranslatedGroups(groups)) {
    const o1 = (groups[6] >>> 8) & 0xff;
    const o2 = groups[6] & 0xff;
    const o3 = (groups[7] >>> 8) & 0xff;
    return `::ffff:0:${o1}.${o2}.${o3}.•••`;
  }

  const prefix = groups
    .slice(0, 3)
    .map((g) => g.toString(16))
    .join(':');
  return `${prefix}::••••`;
}

/**
 * @param {Storage | null} [storage]
 * @returns {'full' | 'masked' | 'hidden'}
 */
export function loadIpShareMode(storage) {
  const store =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!store || typeof store.getItem !== 'function') {
    return DEFAULT_IP_SHARE_MODE;
  }
  try {
    const raw = store.getItem(IP_SHARE_MODE_STORAGE_KEY);
    if (raw === IP_SHARE_MODES.MASKED || raw === IP_SHARE_MODES.HIDDEN || raw === IP_SHARE_MODES.FULL) {
      return raw;
    }
  } catch {
    // noop
  }
  return DEFAULT_IP_SHARE_MODE;
}

/**
 * @param {'full' | 'masked' | 'hidden'} mode
 * @param {Storage | null} [storage]
 */
export function saveIpShareMode(mode, storage) {
  const normalized =
    mode === IP_SHARE_MODES.FULL || mode === IP_SHARE_MODES.HIDDEN || mode === IP_SHARE_MODES.MASKED
      ? mode
      : DEFAULT_IP_SHARE_MODE;
  const store =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!store || typeof store.setItem !== 'function') return normalized;
  try {
    store.setItem(IP_SHARE_MODE_STORAGE_KEY, normalized);
  } catch {
    // noop
  }
  return normalized;
}

/**
 * Gera um identificador determinístico curto (FNV-1a 32-bit, não-criptográfico) para
 * referência da sessão compartilhada. Respeita o modo de privacidade (`masked`/`hidden`)
 * sem incluir o IP completo quando o usuário optar por mascará-lo ou ocultá-lo.
 *
 * @param {any} result
 * @param {string | null | undefined} [clientIp]
 * @param {'full' | 'masked' | 'hidden'} [mode]
 * @returns {string}
 */
export function computeResultVerificationCode(
  result,
  clientIp = '',
  mode = DEFAULT_IP_SHARE_MODE
) {
  const id = String(result?.id || 'run');
  const ts = String(result?.timestamp || '');
  const dl = Number(result?.metrics?.download?.value);
  const ul = Number(result?.metrics?.upload?.value);
  const ping = Number(result?.metrics?.ping?.value);

  const rawIp = typeof clientIp === 'string' ? clientIp.trim() : '';
  let ip = '';
  if (mode === IP_SHARE_MODES.HIDDEN) {
    ip = '';
  } else if (mode === IP_SHARE_MODES.MASKED) {
    ip = rawIp.includes('•••')
      ? rawIp
      : formatClientIpForDisplay(rawIp, IP_SHARE_MODES.MASKED) || '';
  } else {
    ip = rawIp;
  }

  const payload = [
    id,
    ts,
    Number.isFinite(dl) ? dl.toFixed(1) : 'na',
    Number.isFinite(ul) ? ul.toFixed(1) : 'na',
    Number.isFinite(ping) ? ping.toFixed(1) : 'na',
    ip
  ].join('|');

  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `TA-${hash.toString(16).toUpperCase().padStart(8, '0')}`;
}
