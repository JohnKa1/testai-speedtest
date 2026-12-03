const CACHE_NAME = 'testai-static-v5';
const CACHE_PREFIX = 'testai-static-';

const APP_SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest'];

/**
 * Determina se uma requisição deve ignorar completamente o Service Worker.
 * Regra crítica: nunca interceptar medições (/download, /upload, /ping, /meta, /api/*),
 * /metrics, /config.json, arquivos de rastreio/erro (/robots.txt, /sitemap.xml, /404.html),
 * variantes ?embed=*, speed.cloudflare.com ou métodos diferentes de GET.
 *
 * @param {Request} request
 * @param {string} currentOrigin
 * @returns {boolean}
 */
function shouldBypassRequest(request, currentOrigin) {
  if (!request || request.method !== 'GET') {
    return true;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(request.url, currentOrigin);
  } catch {
    return true;
  }

  // Nunca interceptar domínios externos (incluindo speed.cloudflare.com)
  if (parsedUrl.origin !== currentOrigin) {
    return true;
  }

  const { pathname, searchParams } = parsedUrl;

  // Nunca interceptar variantes do Modo Widget (?embed=1 / ?embed=true)
  if (searchParams.has('embed')) {
    return true;
  }

  // Nunca interceptar rotas de medição, métricas, config dinâmica, arquivos SEO/404 ou o próprio SW
  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/download' ||
    pathname === '/upload' ||
    pathname === '/ping' ||
    pathname === '/meta' ||
    pathname === '/metrics' ||
    pathname === '/config.json' ||
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname === '/404.html' ||
    pathname === '/sw.js'
  ) {
    return true;
  }

  // Interceptar apenas navegação do App Shell e assets estáticos
  const isAppShellNavigation =
    request.mode === 'navigate' && (pathname === '/' || pathname === '/index.html');
  const isEntryDocument = pathname === '/' || pathname === '/index.html';
  const isStaticAsset =
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest';

  return !(isAppShellNavigation || isEntryDocument || isStaticAsset);
}

/**
 * Estratégia Network-First com revalidação imediata em navegações do App Shell
 * e fallback offline estrito (nunca armazena respostas de erro nem substitui 404 por HTML).
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  let pathname = '';
  try {
    pathname = new URL(request.url, self.location?.origin || 'http://localhost').pathname;
  } catch {
    pathname = '';
  }

  try {
    const response =
      request.mode === 'navigate'
        ? await fetch(request, { cache: 'no-cache' })
        : await fetch(request);
    const cacheControl = (response?.headers?.get?.('cache-control') || '').toLowerCase();
    const hasPrivateOrNoStore = /\b(no-store|private)\b/.test(cacheControl);
    if (
      response &&
      response.ok &&
      response.status === 200 &&
      !hasPrivateOrNoStore &&
      (!response.type || response.type === 'basic') &&
      typeof response.clone === 'function'
    ) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }

    if (request.mode === 'navigate' && (pathname === '/' || pathname === '/index.html')) {
      const fallback = (await cache.match('/index.html')) || (await cache.match('/'));
      if (fallback) {
        return fallback;
      }
    }

    throw err;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(APP_SHELL_URLS.map((url) => cache.add(url))))
      .finally(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const origin = self.location?.origin || '';
  if (shouldBypassRequest(event.request, origin)) {
    return;
  }

  event.respondWith(networkFirst(event.request));
});
