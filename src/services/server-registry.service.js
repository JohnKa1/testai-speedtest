/**
 * Registro global de servidores compatíveis, detecção rápida por proximidade (Geo + RTT paralelo),
 * validação segura (Anti-SSRF / CORS) de servidores customizados digitados pelo usuário
 * e persistência local da escolha.
 */

import {
  DEFAULT_RUNTIME_CONFIG,
  mergeRuntimeConfig,
  resolveRuntimeRoute,
  RUNTIME_ROUTES
} from './runtime-config.js';
import { expandIpv6ToEightGroups, getIpVersion } from './client-network.service.js';

export const SELECTED_SERVER_STORAGE_KEY = 'testai_selected_server_v1';
export const CUSTOM_SERVERS_STORAGE_KEY = 'testai_custom_servers_v1';
export const MAX_CUSTOM_SERVERS = 5;
const DEFAULT_PROBE_TIMEOUT_MS = 1800;

/** @type {Readonly<Record<string, { city: string, country: string }>>} */
export const CLOUDFLARE_COLO_MAP = Object.freeze({
  GRU: { city: 'São Paulo', country: 'BR' },
  GIG: { city: 'Rio de Janeiro', country: 'BR' },
  BSB: { city: 'Brasília', country: 'BR' },
  POA: { city: 'Porto Alegre', country: 'BR' },
  CWB: { city: 'Curitiba', country: 'BR' },
  CNF: { city: 'Belo Horizonte', country: 'BR' },
  FOR: { city: 'Fortaleza', country: 'BR' },
  REC: { city: 'Recife', country: 'BR' },
  SSA: { city: 'Salvador', country: 'BR' },
  BEL: { city: 'Belém', country: 'BR' },
  VIX: { city: 'Vitória', country: 'BR' },
  FLN: { city: 'Florianópolis', country: 'BR' },
  MAO: { city: 'Manaus', country: 'BR' },
  CGB: { city: 'Cuiabá', country: 'BR' },
  GYN: { city: 'Goiânia', country: 'BR' },
  NAT: { city: 'Natal', country: 'BR' },
  MCZ: { city: 'Maceió', country: 'BR' },
  SLZ: { city: 'São Luís', country: 'BR' },
  VCP: { city: 'Campinas', country: 'BR' },
  JOI: { city: 'Joinville', country: 'BR' },
  BNU: { city: 'Blumenau', country: 'BR' },
  RAO: { city: 'Ribeirão Preto', country: 'BR' },
  SJP: { city: 'São José do Rio Preto', country: 'BR' },
  CAC: { city: 'Cascavel', country: 'BR' },
  UDI: { city: 'Uberlândia', country: 'BR' },
  THE: { city: 'Teresina', country: 'BR' },
  JPA: { city: 'João Pessoa', country: 'BR' },
  AJU: { city: 'Aracaju', country: 'BR' },
  XAP: { city: 'Chapecó', country: 'BR' },
  NVT: { city: 'Navegantes', country: 'BR' },
  EZE: { city: 'Buenos Aires', country: 'AR' },
  COR: { city: 'Córdoba', country: 'AR' },
  SCL: { city: 'Santiago', country: 'CL' },
  BOG: { city: 'Bogotá', country: 'CO' },
  MDE: { city: 'Medellín', country: 'CO' },
  LIM: { city: 'Lima', country: 'PE' },
  MVD: { city: 'Montevidéu', country: 'UY' },
  ASU: { city: 'Assunção', country: 'PY' },
  PTY: { city: 'Cidade do Panamá', country: 'PA' },
  MEX: { city: 'Cidade do México', country: 'MX' },
  QRO: { city: 'Querétaro', country: 'MX' },
  GDL: { city: 'Guadalajara', country: 'MX' },
  MIA: { city: 'Miami', country: 'US' },
  ATL: { city: 'Atlanta', country: 'US' },
  JFK: { city: 'Nova York', country: 'US' },
  EWR: { city: 'Newark', country: 'US' },
  IAD: { city: 'Ashburn', country: 'US' },
  ORD: { city: 'Chicago', country: 'US' },
  DFW: { city: 'Dallas', country: 'US' },
  IAH: { city: 'Houston', country: 'US' },
  LAX: { city: 'Los Angeles', country: 'US' },
  SJC: { city: 'San Jose', country: 'US' },
  SEA: { city: 'Seattle', country: 'US' },
  DEN: { city: 'Denver', country: 'US' },
  YYZ: { city: 'Toronto', country: 'CA' },
  YUL: { city: 'Montreal', country: 'CA' },
  YVR: { city: 'Vancouver', country: 'CA' },
  LHR: { city: 'Londres', country: 'UK' },
  MAN: { city: 'Manchester', country: 'UK' },
  FRA: { city: 'Frankfurt', country: 'DE' },
  MUC: { city: 'Munique', country: 'DE' },
  AMS: { city: 'Amsterdã', country: 'NL' },
  CDG: { city: 'Paris', country: 'FR' },
  MRS: { city: 'Marselha', country: 'FR' },
  MAD: { city: 'Madri', country: 'ES' },
  BCN: { city: 'Barcelona', country: 'ES' },
  LIS: { city: 'Lisboa', country: 'PT' },
  MXP: { city: 'Milão', country: 'IT' },
  FCO: { city: 'Roma', country: 'IT' },
  ZRH: { city: 'Zurique', country: 'CH' },
  VIE: { city: 'Viena', country: 'AT' },
  ARN: { city: 'Estocolmo', country: 'SE' },
  WAW: { city: 'Varsóvia', country: 'PL' },
  DUB: { city: 'Dublin', country: 'IE' },
  DXB: { city: 'Dubai', country: 'AE' },
  JNB: { city: 'Joanesburgo', country: 'ZA' },
  CPT: { city: 'Cidade do Cabo', country: 'ZA' },
  BOM: { city: 'Mumbai', country: 'IN' },
  DEL: { city: 'Nova Délhi', country: 'IN' },
  SIN: { city: 'Singapura', country: 'SG' },
  HKG: { city: 'Hong Kong', country: 'HK' },
  NRT: { city: 'Tóquio', country: 'JP' },
  KIX: { city: 'Osaka', country: 'JP' },
  ICN: { city: 'Seul', country: 'KR' },
  SYD: { city: 'Sydney', country: 'AU' },
  MEL: { city: 'Melbourne', country: 'AU' },
  AKL: { city: 'Auckland', country: 'NZ' }
});

/**
 * Resolve nome amigável do PoP Cloudflare a partir do código IATA.
 *
 * @param {string | null | undefined} colo
 * @returns {string | null}
 */
export function resolveColoLabel(colo) {
  if (typeof colo !== 'string' || !colo.trim()) return null;
  const code = colo.trim().toUpperCase();
  const entry = Object.prototype.hasOwnProperty.call(CLOUDFLARE_COLO_MAP, code)
    ? CLOUDFLARE_COLO_MAP[code]
    : null;
  if (!entry) return code;
  return `${entry.city} (${code})`;
}

/** @type {readonly import('../types.js').MeasurementServerInfo[]} */
export const GLOBAL_SPEEDTEST_SERVERS = Object.freeze([
  Object.freeze({
    id: 'cloudflare-edge',
    name: 'Cloudflare Edge (Anycast Global)',
    shortName: 'Cloudflare',
    provider: 'Cloudflare',
    city: 'Borda Anycast (roteamento automático)',
    country: 'Global',
    region: 'Anycast Global',
    protocol: 'cloudflare',
    routeType: 'off-net-fallback',
    isAnycast: true,
    lat: null,
    lon: null,
    endpoints: Object.freeze({
      down: 'https://speed.cloudflare.com/__down',
      up: 'https://speed.cloudflare.com/__up',
      ping: 'https://speed.cloudflare.com/__down',
      meta: 'https://speed.cloudflare.com/meta'
    })
  })
]);

/**
 * Distância geodésica aproximada em km (fórmula de Haversine).
 *
 * @param {number | null | undefined} lat1
 * @param {number | null | undefined} lon1
 * @param {number | null | undefined} lat2
 * @param {number | null | undefined} lon2
 * @returns {number | null}
 */
export function computeHaversineKm(lat1, lon1, lat2, lon2) {
  const nums = [lat1, lon1, lat2, lon2].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [aLat, aLon, bLat, bLon] = nums;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return Math.round(6371 * c);
}

/**
 * @param {number | null | undefined} pingMs
 * @returns {'good' | 'warning' | 'danger' | 'neutral'}
 */
export function classifyLatencyTone(pingMs) {
  if (typeof pingMs !== 'number' || !Number.isFinite(pingMs) || pingMs < 0) {
    return 'neutral';
  }
  if (pingMs <= 35) return 'good';
  if (pingMs <= 90) return 'warning';
  return 'danger';
}

function cloneServer(server, overrides = {}) {
  return {
    ...server,
    endpoints: { ...server.endpoints },
    pingMs: null,
    reachable: null,
    tone: 'neutral',
    distanceKm: null,
    probedAt: null,
    ...overrides
  };
}

/**
 * Monta o catálogo unificado de servidores (On-Net local se ativo + Cloudflare Anycast +
 * nós globais ordenados por distância geográfica + servidores customizados salvos).
 *
 * @param {any} [baseRuntimeConfig]
 * @param {{
 *   clientNetwork?: import('../types.js').ClientNetworkInfo | null,
 *   customServers?: import('../types.js').MeasurementServerInfo[],
 *   allowInsecureLocal?: boolean
 * }} [options]
 * @returns {import('../types.js').MeasurementServerInfo[]}
 */
export function buildServerCatalog(
  baseRuntimeConfig = DEFAULT_RUNTIME_CONFIG,
  { clientNetwork = null, customServers = [], allowInsecureLocal = false } = {}
) {
  const cfg = mergeRuntimeConfig(baseRuntimeConfig);
  const route = resolveRuntimeRoute(cfg);
  /** @type {import('../types.js').MeasurementServerInfo[]} */
  const list = [];
  const seenIds = new Set();

  if (route === RUNTIME_ROUTES.ON_NET) {
    const localServer = cloneServer({
      id: 'local-on-net',
      name: `${cfg.serverLabel} (${cfg.ispName})`,
      shortName: cfg.serverLabel,
      provider: cfg.ispName,
      city: 'Rede Local',
      country: 'On-Net',
      region: 'Infraestrutura do Provedor',
      protocol: 'testai',
      routeType: 'on-net',
      isAnycast: false,
      lat: null,
      lon: null,
      endpoints: { ...cfg.endpoints }
    });
    list.push(localServer);
    seenIds.add(localServer.id);
  }

  if (Array.isArray(baseRuntimeConfig?.servers)) {
    for (const rawItem of baseRuntimeConfig.servers) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const id = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : '';
      const down = typeof rawItem.endpoints?.down === 'string' ? rawItem.endpoints.down.trim() : '';
      const up = typeof rawItem.endpoints?.up === 'string' ? rawItem.endpoints.up.trim() : '';
      const ping = typeof rawItem.endpoints?.ping === 'string' ? rawItem.endpoints.ping.trim() : down;
      if (!id || !down || !up || seenIds.has(id)) continue;
      seenIds.add(id);
      list.push(
        cloneServer({
          id,
          name: String(rawItem.name || id),
          shortName: String(rawItem.shortName || rawItem.name || id),
          provider: String(rawItem.provider || cfg.ispName || 'Parceiro'),
          city: String(rawItem.city || ''),
          country: String(rawItem.country || ''),
          region: String(rawItem.region || 'Configurado'),
          protocol: rawItem.protocol === 'librespeed' ? 'librespeed' : 'testai',
          routeType: rawItem.routeType === 'on-net' ? 'on-net' : 'off-net-fallback',
          isAnycast: Boolean(rawItem.isAnycast),
          lat: Number.isFinite(Number(rawItem.lat)) ? Number(rawItem.lat) : null,
          lon: Number.isFinite(Number(rawItem.lon)) ? Number(rawItem.lon) : null,
          endpoints: { down, up, ping, meta: rawItem.endpoints?.meta || null }
        })
      );
    }
  }

  const cfColoLabel = resolveColoLabel(clientNetwork?.colo);
  const userLat = clientNetwork?.latitude ?? null;
  const userLon = clientNetwork?.longitude ?? null;

  const globalAnnotated = GLOBAL_SPEEDTEST_SERVERS.filter((s) => !seenIds.has(s.id)).map((srv) => {
    seenIds.add(srv.id);
    if (srv.id === 'cloudflare-edge') {
      return cloneServer(srv, {
        city: cfColoLabel || srv.city,
        colo: clientNetwork?.colo || null
      });
    }
    const distanceKm = computeHaversineKm(userLat, userLon, srv.lat, srv.lon);
    return cloneServer(srv, { distanceKm });
  });

  const anycastFirst = globalAnnotated.filter((s) => s.isAnycast);
  const geoNodes = globalAnnotated
    .filter((s) => !s.isAnycast)
    .sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      if (a.distanceKm !== null) return -1;
      if (b.distanceKm !== null) return 1;
      return 0;
    });

  list.push(...anycastFirst, ...geoNodes);

  if (Array.isArray(customServers)) {
    for (const rawCustom of customServers) {
      const sanitizedCustom = sanitizeAndValidateCustomServer(rawCustom, { allowInsecureLocal });
      if (!sanitizedCustom || seenIds.has(sanitizedCustom.id)) continue;
      seenIds.add(sanitizedCustom.id);
      list.push(sanitizedCustom);
    }
  }

  return list;
}

function buildServerProbeUrl(server, attempt = 0) {
  const basePing = server?.endpoints?.ping || server?.endpoints?.down || '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
  const url = new URL(basePing, fallbackOrigin);
  if (server.protocol === 'librespeed') {
    url.searchParams.set('cors', 'true');
  } else {
    url.searchParams.set('bytes', '0');
  }
  url.searchParams.set('during', 'discover');
  url.searchParams.set('a', String(attempt));
  url.searchParams.set('r', Math.random().toString(36).slice(2, 9));
  return url.href;
}

function isHtmlContentType(res) {
  const ct = res?.headers?.get?.('content-type') || '';
  return ct.toLowerCase().includes('text/html');
}

async function singleProbeRequest(url, fetchImpl, timeoutMs, parentSignal) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const onParentAbort = () => {
    try {
      controller?.abort('parent-abort');
    } catch {
      // noop
    }
  };
  if (parentSignal?.aborted) {
    return { ok: false, rttMs: null };
  }
  parentSignal?.addEventListener?.('abort', onParentAbort, { once: true });

  const timeoutPromise = new Promise((_, reject) => {
    timer = globalThis.setTimeout(() => {
      try {
        controller?.abort('probe-timeout');
      } catch {
        // noop
      }
      reject(new Error('PROBE_TIMEOUT'));
    }, timeoutMs);
  });

  const start = performance.now();
  try {
    const res = await Promise.race([
      fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
        mode: 'cors',
        signal: controller?.signal
      }),
      timeoutPromise
    ]);
    const wallMs = performance.now() - start;
    await res?.text?.().catch(() => {});
    if (!res || !res.ok || isHtmlContentType(res)) {
      return { ok: false, rttMs: null };
    }
    return { ok: true, rttMs: Math.max(0.1, Math.round(wallMs * 10) / 10) };
  } catch {
    return { ok: false, rttMs: null };
  } finally {
    if (timer !== null) clearTimeout(timer);
    parentSignal?.removeEventListener?.('abort', onParentAbort);
  }
}

/**
 * Mede a latência HTTP/TLS real até um servidor de medição compatível.
 * Faz 1 aquecimento TLS + 1 amostra limpa quando a 1ª resposta é rápida para evitar
 * penalizar servidores por handshake frio.
 *
 * @param {import('../types.js').MeasurementServerInfo} server
 * @param {{ fetchImpl?: typeof globalThis.fetch, timeoutMs?: number, signal?: AbortSignal, allowInsecureLocal?: boolean }} [options]
 * @returns {Promise<{
 *   reachable: boolean,
 *   pingMs: number | null,
 *   tone: 'good' | 'warning' | 'danger' | 'neutral',
 *   status: 'online' | 'offline'
 * }>}
 */
export async function probeServerLatency(
  server,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    signal,
    allowInsecureLocal = false
  } = {}
) {
  if (typeof fetchImpl !== 'function' || !server?.endpoints?.ping) {
    return { reachable: false, pingMs: null, tone: 'neutral', status: 'offline' };
  }
  if (server.isCustom && !sanitizeAndValidateCustomServer(server, { allowInsecureLocal })) {
    return { reachable: false, pingMs: null, tone: 'neutral', status: 'offline' };
  }

  const first = await singleProbeRequest(
    buildServerProbeUrl(server, 0),
    fetchImpl,
    timeoutMs,
    signal
  );
  if (!first.ok || first.rttMs === null) {
    return { reachable: false, pingMs: null, tone: 'neutral', status: 'offline' };
  }

  let bestRtt = first.rttMs;
  if (first.rttMs < 700 && !signal?.aborted) {
    const second = await singleProbeRequest(
      buildServerProbeUrl(server, 1),
      fetchImpl,
      timeoutMs,
      signal
    );
    if (second.ok && second.rttMs !== null) {
      bestRtt = Math.min(first.rttMs, second.rttMs);
    }
  }

  return {
    reachable: true,
    pingMs: bestRtt,
    tone: classifyLatencyTone(bestRtt),
    status: 'online'
  };
}

/**
 * Sonda servidores em paralelo (priorizando On-Net, Anycast, customizados e os mais próximos
 * geograficamente), atualizando resultados progressivamente e elegendo o melhor servidor.
 *
 * @param {import('../types.js').MeasurementServerInfo[]} servers
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   timeoutMs?: number,
 *   maxProbes?: number,
 *   signal?: AbortSignal,
 *   allowInsecureLocal?: boolean,
 *   onServerProbed?: (servers: import('../types.js').MeasurementServerInfo[]) => void
 * }} [options]
 */
export async function discoverNearestServers(
  servers,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    maxProbes = 10,
    signal,
    allowInsecureLocal = false,
    onServerProbed
  } = {}
) {
  const working = Array.isArray(servers) ? servers.map((s) => ({ ...s, endpoints: { ...s.endpoints } })) : [];
  if (working.length === 0) {
    return { servers: [], bestServer: null };
  }

  const targets = working.slice(0, Math.max(1, maxProbes));

  const sortCurrent = () =>
    [...working].sort((a, b) => {
      const aOnNetOnline = a.routeType === 'on-net' && a.reachable === true;
      const bOnNetOnline = b.routeType === 'on-net' && b.reachable === true;
      if (aOnNetOnline !== bOnNetOnline) return aOnNetOnline ? -1 : 1;

      const aOk = a.reachable === true;
      const bOk = b.reachable === true;
      if (aOk !== bOk) return aOk ? -1 : 1;

      if (aOk && bOk && a.pingMs !== null && b.pingMs !== null) {
        if (a.pingMs !== b.pingMs) return a.pingMs - b.pingMs;
      }

      if (a.isAnycast !== b.isAnycast) return a.isAnycast ? -1 : 1;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      if (a.distanceKm !== null) return -1;
      if (b.distanceKm !== null) return 1;
      return 0;
    });

  await Promise.allSettled(
    targets.map(async (srv) => {
      const probe = await probeServerLatency(srv, {
        fetchImpl,
        timeoutMs,
        signal,
        allowInsecureLocal
      });
      srv.reachable = probe.reachable;
      srv.pingMs = probe.pingMs;
      srv.tone = probe.tone;
      srv.probedAt = new Date().toISOString();
      if (typeof onServerProbed === 'function' && !signal?.aborted) {
        onServerProbed(sortCurrent());
      }
    })
  );

  const sorted = sortCurrent();
  const bestServer =
    sorted.find((s) => s.routeType === 'on-net' && s.reachable === true) ||
    sorted.find((s) => s.reachable === true) ||
    sorted.find((s) => s.id === 'cloudflare-edge') ||
    sorted[0] ||
    null;

  return { servers: sorted, bestServer };
}

function isBlockedPrivateIpv4Octets(octets, allowInsecureLocal) {
  const [a, b, c] = octets;
  if (a === 127) return !allowInsecureLocal;
  if (a === 0 || a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC 6598
  if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF Protocol
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function isBlockedPrivateHostname(hostname, allowInsecureLocal) {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return !allowInsecureLocal;
  }

  const ipVer = getIpVersion(lower);
  if (ipVer === 4) {
    return isBlockedPrivateIpv4Octets(lower.split('.').map(Number), allowInsecureLocal);
  }

  if (ipVer === 6) {
    const g = expandIpv6ToEightGroups(lower);
    if (!g) return true;

    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 0) return true; // ::
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 1) return !allowInsecureLocal; // ::1

    // ::/96 (IPv4-compatible), ::ffff:0:0/96 (IPv4-mapped) e ::ffff:0:0:0/96 (IPv4-translated)
    const isV4CompatOrMapped = allZeroPrefix && (g[5] === 0 || g[5] === 0xffff);
    const isV4Translated =
      g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0;
    if (isV4CompatOrMapped || isV4Translated) {
      return isBlockedPrivateIpv4Octets(
        [(g[6] >>> 8) & 0xff, g[6] & 0xff, (g[7] >>> 8) & 0xff, g[7] & 0xff],
        allowInsecureLocal
      );
    }

    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // fe80::/10, fec0::/10
    if ((g[0] & 0xff00) === 0xff00) return true; // Multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // Documentação
    if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // Discard

    // NAT64 (64:ff9b::/96 e 64:ff9b:1::/48)
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 0x0001)
    ) {
      return isBlockedPrivateIpv4Octets(
        [(g[6] >>> 8) & 0xff, g[6] & 0xff, (g[7] >>> 8) & 0xff, g[7] & 0xff],
        allowInsecureLocal
      );
    }

    // 6to4 (2002::/16)
    if (g[0] === 0x2002) {
      return isBlockedPrivateIpv4Octets(
        [(g[1] >>> 8) & 0xff, g[1] & 0xff, (g[2] >>> 8) & 0xff, g[2] & 0xff],
        allowInsecureLocal
      );
    }

    return false;
  }

  return false;
}

const SENSITIVE_QUERY_PARAM_RE =
  /^(?:token|access_token|auth|authorization|secret|password|passwd|api_?key|key|session|sid|jwt|signature|sig)$/i;

function validateCustomEndpointUrl(rawUrl, allowInsecureLocal) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  const baseCheck = validateCustomServerInput(trimmed, { allowInsecureLocal });
  if (!baseCheck.valid || !baseCheck.hostname) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.hash) return null;
    for (const paramKey of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_PARAM_RE.test(paramKey)) {
        return null;
      }
    }
    return {
      href: `${parsed.origin}${parsed.pathname}${parsed.search}`,
      origin: parsed.origin,
      hostname: baseCheck.hostname
    };
  } catch {
    return null;
  }
}

/**
 * Sanitiza e revalida integralmente um servidor personalizado (no momento de salvar,
 * ao recuperar do localStorage e imediatamente antes de sondar ou iniciar medição).
 *
 * @param {any} rawItem
 * @param {{ allowInsecureLocal?: boolean }} [options]
 * @returns {import('../types.js').MeasurementServerInfo | null}
 */
export function sanitizeAndValidateCustomServer(rawItem, { allowInsecureLocal = false } = {}) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
    return null;
  }

  const downEp = validateCustomEndpointUrl(rawItem.endpoints?.down, allowInsecureLocal);
  const upEp = validateCustomEndpointUrl(rawItem.endpoints?.up, allowInsecureLocal);
  const pingSource =
    typeof rawItem.endpoints?.ping === 'string' && rawItem.endpoints.ping.trim()
      ? rawItem.endpoints.ping
      : rawItem.endpoints?.down;
  const pingEp = validateCustomEndpointUrl(pingSource, allowInsecureLocal);

  if (!downEp || !upEp || !pingEp) {
    return null;
  }
  if (upEp.origin !== downEp.origin || pingEp.origin !== downEp.origin) {
    return null;
  }

  let safeMeta = null;
  if (typeof rawItem.endpoints?.meta === 'string' && rawItem.endpoints.meta.trim()) {
    const metaEp = validateCustomEndpointUrl(rawItem.endpoints.meta, allowInsecureLocal);
    if (metaEp && metaEp.origin === downEp.origin) {
      safeMeta = metaEp.href;
    }
  }

  const normalizedHostId = `custom-${downEp.hostname.toLowerCase().replace(/[^a-z0-9.-]/g, '-')}`;
  const rawId = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
  const safeId =
    rawId &&
    rawId.startsWith('custom-') &&
    rawId !== 'local-on-net' &&
    rawId !== 'cloudflare-edge' &&
    !/[\u0000-\u001F\s]/.test(rawId)
      ? rawId.slice(0, 80)
      : normalizedHostId;

  const protocol =
    rawItem.protocol === 'librespeed'
      ? 'librespeed'
      : rawItem.protocol === 'cloudflare'
        ? 'cloudflare'
        : 'testai';

  const safeHost = downEp.hostname.slice(0, 80);
  const safeShortName =
    typeof rawItem.shortName === 'string' && rawItem.shortName.trim()
      ? rawItem.shortName.trim().slice(0, 80)
      : safeHost;
  const safeName =
    typeof rawItem.name === 'string' && rawItem.name.trim()
      ? rawItem.name.trim().slice(0, 100)
      : `${safeHost} (Custom)`;

  return cloneServer({
    id: safeId,
    name: safeName,
    shortName: safeShortName,
    provider: 'Servidor Customizado',
    city: safeHost,
    country: 'Custom',
    region: 'Manual',
    protocol,
    routeType: 'off-net-fallback',
    isAnycast: false,
    isCustom: true,
    lat: null,
    lon: null,
    endpoints: {
      down: downEp.href,
      up: upEp.href,
      ping: pingEp.href,
      meta: safeMeta
    }
  });
}

/**
 * Valida entrada manual de servidor customizado contra esquemas perigosos, credenciais na URL,
 * IPs privados/metadata (Anti-SSRF no browser) e impõe HTTPS fora de localhost dev.
 *
 * @param {string} rawInput
 * @param {{ allowInsecureLocal?: boolean }} [options]
 * @returns {{
 *   valid: boolean,
 *   normalizedBaseUrl?: string,
 *   hostname?: string,
 *   code?: string,
 *   error?: string
 * }}
 */
export function validateCustomServerInput(rawInput, { allowInsecureLocal = false } = {}) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!trimmed) {
    return {
      valid: false,
      code: 'EMPTY_HOST',
      error: 'Digite o endereço HTTPS do servidor compatível (ex.: speed.seuprovedor.com.br).'
    };
  }

  if (/[\u0000-\u001F\s]/.test(trimmed)) {
    return {
      valid: false,
      code: 'INVALID_CHARS',
      error: 'Endereço inválido: remova espaços ou caracteres de controle.'
    };
  }

  if (/^(javascript|data|file|ftp|vbscript):/i.test(trimmed)) {
    return {
      valid: false,
      code: 'UNSAFE_SCHEME',
      error: 'Apenas servidores HTTP/HTTPS são permitidos.'
    };
  }

  const isLocalLike = /^(http:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed);
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${isLocalLike && allowInsecureLocal ? 'http' : 'https'}://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return {
      valid: false,
      code: 'MALFORMED_URL',
      error: 'Formato de servidor inválido. Informe um domínio ou URL HTTPS válida.'
    };
  }

  if (parsed.username || parsed.password || parsed.hash) {
    return {
      valid: false,
      code: 'CREDENTIALS_FORBIDDEN',
      error: 'Credenciais embutidas na URL não são permitidas.'
    };
  }

  for (const paramKey of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_PARAM_RE.test(paramKey)) {
      return {
        valid: false,
        code: 'TOKEN_FORBIDDEN',
        error: 'Tokens ou chaves privadas na URL não são permitidos.'
      };
    }
  }

  const hostname = parsed.hostname;
  const normalizedHostForScheme = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopbackHttpTarget =
    normalizedHostForScheme === 'localhost' ||
    normalizedHostForScheme === '127.0.0.1' ||
    normalizedHostForScheme === '::1';

  if (
    parsed.protocol !== 'https:' &&
    !(allowInsecureLocal && parsed.protocol === 'http:' && isLoopbackHttpTarget)
  ) {
    return {
      valid: false,
      code: 'HTTPS_REQUIRED',
      error: 'Use HTTPS para medir a velocidade com segurança neste navegador.'
    };
  }

  if (
    !hostname ||
    (!hostname.includes('.') &&
      normalizedHostForScheme !== 'localhost' &&
      normalizedHostForScheme !== '::1')
  ) {
    return {
      valid: false,
      code: 'INVALID_HOST',
      error: 'Informe um domínio completo válido (ex.: speed.provedor.com.br).'
    };
  }

  if (isBlockedPrivateHostname(hostname, allowInsecureLocal)) {
    return {
      valid: false,
      code: 'PRIVATE_HOST_BLOCKED',
      error: 'Endereços internos ou reservados não são permitidos para consulta externa.'
    };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return {
    valid: true,
    normalizedBaseUrl: `${parsed.origin}${cleanPath}`,
    hostname
  };
}

/**
 * Testa handshake CORS e compatibilidade de protocolo (TestAi, Cloudflare ou LibreSpeed)
 * contra um servidor informado manualmente pelo usuário.
 *
 * @param {string} rawInput
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   timeoutMs?: number,
 *   allowInsecureLocal?: boolean
 * }} [options]
 */
export async function probeCustomServer(
  rawInput,
  { fetchImpl = globalThis.fetch, timeoutMs = 2400, allowInsecureLocal = false } = {}
) {
  const validation = validateCustomServerInput(rawInput, { allowInsecureLocal });
  if (!validation.valid || !validation.normalizedBaseUrl || !validation.hostname) {
    return {
      ok: false,
      code: validation.code || 'INVALID_SERVER',
      error: validation.error || 'Servidor inválido.'
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      code: 'FETCH_UNAVAILABLE',
      error: 'Navegador sem suporte a validação de servidor.'
    };
  }

  const base = validation.normalizedBaseUrl;
  const parsedBase = new URL(base);
  const origin = parsedBase.origin;
  const pathWithoutTrailing = parsedBase.pathname.replace(/\/+$/, '');
  const libreBase = pathWithoutTrailing.endsWith('/backend') ? base : `${origin}/backend`;

  /** @type {Array<{ protocol: 'testai' | 'cloudflare' | 'librespeed', pingUrl: string, endpoints: { down: string, up: string, ping: string, meta: string | null } }>} */
  const candidates = [
    {
      protocol: 'testai',
      pingUrl: `${base}/api/ping?bytes=0&during=custom-check`,
      endpoints: {
        down: `${base}/api/down`,
        up: `${base}/api/up`,
        ping: `${base}/api/ping`,
        meta: `${base}/api/meta`
      }
    },
    {
      protocol: 'cloudflare',
      pingUrl: `${base}/__down?bytes=0&during=custom-check`,
      endpoints: {
        down: `${base}/__down`,
        up: `${base}/__up`,
        ping: `${base}/__down`,
        meta: null
      }
    },
    {
      protocol: 'librespeed',
      pingUrl: `${base}/empty.php?cors=true&during=custom-check`,
      endpoints: {
        down: `${base}/garbage.php`,
        up: `${base}/empty.php`,
        ping: `${base}/empty.php`,
        meta: `${base}/getIP.php`
      }
    }
  ];

  if (libreBase !== base) {
    candidates.push({
      protocol: 'librespeed',
      pingUrl: `${libreBase}/empty.php?cors=true&during=custom-check`,
      endpoints: {
        down: `${libreBase}/garbage.php`,
        up: `${libreBase}/empty.php`,
        ping: `${libreBase}/empty.php`,
        meta: `${libreBase}/getIP.php`
      }
    });
  }

  for (const candidate of candidates) {
    const res = await singleProbeRequest(
      `${candidate.pingUrl}&r=${Math.random().toString(36).slice(2, 8)}`,
      fetchImpl,
      timeoutMs
    );
    if (res.ok && res.rttMs !== null) {
      const hostname = validation.hostname;
      /** @type {import('../types.js').MeasurementServerInfo} */
      const server = {
        id: `custom-${hostname.toLowerCase().replace(/[^a-z0-9.-]/g, '-')}`,
        name: `${hostname} (Custom)`,
        shortName: hostname,
        provider: 'Servidor Customizado',
        city: hostname,
        country: 'Custom',
        region: 'Manual',
        protocol: candidate.protocol,
        routeType: 'off-net-fallback',
        isAnycast: false,
        isCustom: true,
        lat: null,
        lon: null,
        pingMs: res.rttMs,
        reachable: true,
        tone: classifyLatencyTone(res.rttMs),
        distanceKm: null,
        probedAt: new Date().toISOString(),
        endpoints: candidate.endpoints
      };
      return { ok: true, server };
    }
  }

  return {
    ok: false,
    code: 'INCOMPATIBLE_OR_CORS',
    error:
      'Servidor inacessível, incompatível ou sem CORS liberado para o navegador (use um nó TestAi, Cloudflare ou LibreSpeed com HTTPS/CORS).'
  };
}

/**
 * Monta uma cópia efetiva do runtimeConfig combinando configurações globais do provedor/padrão
 * com o servidor escolhido, protocolo ativo e metadados de IP do cliente (sem mutar os originais).
 *
 * @param {any} baseConfig
 * @param {import('../types.js').MeasurementServerInfo | null | undefined} selectedServer
 * @param {import('../types.js').ClientNetworkInfo | null} [clientNetwork]
 * @param {'full' | 'masked' | 'hidden'} [ipShareMode]
 * @param {{ allowInsecureLocal?: boolean }} [options]
 */
export function buildEffectiveRuntimeConfig(
  baseConfig,
  selectedServer,
  clientNetwork = null,
  ipShareMode = 'masked',
  { allowInsecureLocal = false } = {}
) {
  const safeBase = mergeRuntimeConfig(baseConfig || DEFAULT_RUNTIME_CONFIG);
  let effectiveServer = selectedServer;
  if (effectiveServer?.isCustom) {
    effectiveServer = sanitizeAndValidateCustomServer(effectiveServer, { allowInsecureLocal });
  }
  if (!effectiveServer || !effectiveServer.endpoints) {
    return {
      ...safeBase,
      clientNetwork,
      ipShareMode
    };
  }

  const isPrimaryLocalOnNet = effectiveServer.id === 'local-on-net';
  const serverDisplayLabel = isPrimaryLocalOnNet
    ? safeBase.serverLabel
    : effectiveServer.colo
      ? `${effectiveServer.shortName || effectiveServer.name} (${effectiveServer.colo})`
      : effectiveServer.shortName || effectiveServer.name;

  return {
    ...safeBase,
    serverLabel: serverDisplayLabel,
    endpoints: {
      down: effectiveServer.endpoints.down,
      up: effectiveServer.endpoints.up,
      ping: effectiveServer.endpoints.ping,
      meta: effectiveServer.endpoints.meta ?? null
    },
    serverProtocol: effectiveServer.protocol || 'cloudflare',
    selectedServerId: effectiveServer.id,
    selectedServerMeta: effectiveServer,
    clientNetwork,
    ipShareMode
  };
}

function resolveStorage(storage) {
  if (storage === null) return null;
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * @param {Storage | null} [storage]
 * @returns {{ mode: 'auto' | 'manual', serverId: string | null }}
 */
export function loadSavedServerSelection(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') {
    return { mode: 'auto', serverId: null };
  }
  try {
    const raw = store.getItem(SELECTED_SERVER_STORAGE_KEY);
    if (!raw) return { mode: 'auto', serverId: null };
    const parsed = JSON.parse(raw);
    if (parsed && parsed.mode === 'manual' && typeof parsed.serverId === 'string' && parsed.serverId.trim()) {
      return { mode: 'manual', serverId: parsed.serverId.trim() };
    }
  } catch {
    // noop
  }
  return { mode: 'auto', serverId: null };
}

/**
 * @param {'auto' | 'manual'} mode
 * @param {string | null} serverId
 * @param {Storage | null} [storage]
 */
export function saveServerSelection(mode, serverId, storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.setItem !== 'function') return;
  try {
    store.setItem(
      SELECTED_SERVER_STORAGE_KEY,
      JSON.stringify({
        mode: mode === 'manual' && serverId ? 'manual' : 'auto',
        serverId: mode === 'manual' && serverId ? serverId : null
      })
    );
  } catch {
    // noop
  }
}

/**
 * @param {Storage | null} [storage]
 * @param {{ allowInsecureLocal?: boolean }} [options]
 * @returns {import('../types.js').MeasurementServerInfo[]}
 */
export function loadCustomServers(storage, { allowInsecureLocal = false } = {}) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') return [];
  try {
    const raw = store.getItem(CUSTOM_SERVERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    /** @type {import('../types.js').MeasurementServerInfo[]} */
    const clean = [];
    const seenIds = new Set();
    for (const item of parsed) {
      if (clean.length >= MAX_CUSTOM_SERVERS) break;
      const sanitized = sanitizeAndValidateCustomServer(item, { allowInsecureLocal });
      if (!sanitized || seenIds.has(sanitized.id)) continue;
      seenIds.add(sanitized.id);
      clean.push(sanitized);
    }
    return clean;
  } catch {
    return [];
  }
}

/**
 * @param {import('../types.js').MeasurementServerInfo[]} servers
 * @param {Storage | null} [storage]
 * @param {{ allowInsecureLocal?: boolean }} [options]
 */
export function saveCustomServers(servers, storage, { allowInsecureLocal = false } = {}) {
  const store = resolveStorage(storage);
  if (!store || typeof store.setItem !== 'function') return;
  try {
    /** @type {any[]} */
    const clean = [];
    const seenIds = new Set();
    for (const rawItem of Array.isArray(servers) ? servers : []) {
      if (clean.length >= MAX_CUSTOM_SERVERS) break;
      const sanitized = sanitizeAndValidateCustomServer(rawItem, { allowInsecureLocal });
      if (!sanitized || seenIds.has(sanitized.id)) continue;
      seenIds.add(sanitized.id);
      clean.push({
        id: sanitized.id,
        name: sanitized.name,
        shortName: sanitized.shortName,
        provider: sanitized.provider,
        city: sanitized.city,
        country: sanitized.country,
        region: sanitized.region,
        protocol: sanitized.protocol,
        routeType: 'off-net-fallback',
        isAnycast: false,
        isCustom: true,
        endpoints: sanitized.endpoints
      });
    }
    store.setItem(CUSTOM_SERVERS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // noop
  }
}
