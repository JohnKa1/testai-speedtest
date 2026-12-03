import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { build as viteBuild } from 'vite';

import {
  buildViteConfig,
  getRollupInputs,
  PUBLIC_SEO_PAGES,
  resolveDeployProfile,
} from '../vite.config.js';
import { shouldBypassPwaCache } from '../src/services/pwa.js';
import { applyEmbedMode } from '../src/utils/embed-mode.js';

const ROOT_DIR = process.cwd();
const PUBLIC_URL = 'https://testai-speedtest.vercel.app/';
const EXPECTED_CANONICAL_URLS = [
  PUBLIC_URL,
  ...PUBLIC_SEO_PAGES.map((slug) => `${PUBLIC_URL}${slug}/`),
];
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readUtf8(...segments) {
  return fs.readFileSync(path.join(ROOT_DIR, ...segments), 'utf8');
}

function createSwSandbox(origin = 'https://testai-speedtest.vercel.app') {
  const listeners = new Map();
  const cacheStores = new Map();
  let fetchHandler = async () => ({
    ok: true,
    type: 'basic',
    status: 200,
    body: 'network-ok',
    clone() {
      return { ...this };
    },
  });

  function getStore(name) {
    if (!cacheStores.has(name)) {
      cacheStores.set(name, new Map());
    }
    return cacheStores.get(name);
  }

  const cachesMock = {
    async open(name) {
      const store = getStore(name);
      return {
        async add(url) {
          store.set(url, { ok: true, type: 'basic', status: 200, body: `pre:${url}` });
        },
        async put(req, res) {
          const key = typeof req === 'string' ? req : req.url;
          store.set(key, res);
        },
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          if (store.has(key)) return store.get(key);
          const pathname = new URL(key, origin).pathname;
          return store.get(pathname) || undefined;
        },
      };
    },
    async keys() {
      return Array.from(cacheStores.keys());
    },
    async delete(name) {
      return cacheStores.delete(name);
    },
  };

  const sandbox = {
    self: {
      location: { origin },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      async skipWaiting() {},
      clients: { async claim() {} },
    },
    caches: cachesMock,
    URL,
    Promise,
    fetch: (...args) => fetchHandler(...args),
  };

  const swCode = readUtf8('public', 'sw.js');
  vm.runInNewContext(swCode, sandbox, { filename: 'public/sw.js' });

  return {
    listeners,
    cacheStores,
    setFetchImpl(fn) {
      fetchHandler = fn;
    },
    dispatchFetch(request) {
      let respondedWith = null;
      listeners.get('fetch')({
        request,
        respondWith(promise) {
          respondedWith = promise;
        },
      });
      return respondedWith;
    },
  };
}

test('SEO Fase 2A: index.html possui title, description, canonical, OG, Twitter, JSON-LD semântico, headings e 2 <details>', () => {
  const html = readUtf8('index.html');

  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  assert.ok(titleMatch, 'index.html deve conter <title>');
  assert.match(titleMatch[1], /TestAi/i);
  assert.match(titleMatch[1], /Teste de Velocidade da Internet/i);

  assert.match(
    html,
    /<meta\s+name="description"\s+content="[^"]*TestAi[^"]*bufferbloat[^"]*"\s*\/?>/i,
  );
  assert.match(
    html,
    /<link\s+rel="canonical"\s+href="https:\/\/testai-speedtest\.vercel\.app\/"\s*\/?>/i,
  );

  for (const ogProp of [
    'og:type',
    'og:locale',
    'og:site_name',
    'og:title',
    'og:description',
    'og:url',
    'og:image',
    'og:image:width',
    'og:image:height',
    'og:image:alt',
  ]) {
    assert.ok(
      html.includes(`property="${ogProp}"`),
      `Meta Open Graph ${ogProp} deve estar presente`,
    );
  }
  assert.ok(html.includes('content="https://testai-speedtest.vercel.app/og-cover.png"'));

  for (const twName of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    assert.ok(
      html.includes(`name="${twName}"`),
      `Meta Twitter Card ${twName} deve estar presente`,
    );
  }

  const ldMatch = html.match(
    /<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i,
  );
  assert.ok(ldMatch, 'index.html deve conter JSON-LD');
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld['@context'], 'https://schema.org');
  assert.equal(ld['@type'], 'WebApplication');
  assert.equal(ld.name, 'TestAi');
  assert.equal(ld.url, PUBLIC_URL);
  assert.equal(typeof ld.description, 'string');
  assert.ok(ld.description.length > 30);
  assert.equal(ld.applicationCategory, 'UtilitiesApplication');
  assert.equal(ld.inLanguage, 'pt-BR');
  assert.equal(ld.isAccessibleForFree, true);
  assert.equal(ld.offers?.price, '0');
  assert.equal('aggregateRating' in ld, false, 'JSON-LD não deve inventar avaliações');
  assert.equal('review' in ld, false, 'JSON-LD não deve inventar reviews');
  assert.equal('author' in ld, false, 'JSON-LD não deve inventar autor');

  // Sem placeholders vazios nos <h2> e mantendo exatamente 4 <details> recolhidos por padrão
  assert.equal(/<h2[^>]*>\s*—\s*<\/h2>/.test(html), false, 'Não deve haver <h2> vazio com "—"');
  assert.match(html, /<h2[^>]*id="simpleVerdictTitle"[^>]*>[^—<][^<]+<\/h2>/);
  assert.match(html, /<h2 id="diagTitle">[^—<][^<]+<\/h2>/);
  assert.match(html, /<h2 id="gamingTitle">[^—<][^<]+<\/h2>/);
  assert.equal((html.match(/<details\b/g) || []).length, 4);

  // Imagem social PNG 1200x630 válida
  const ogBuf = fs.readFileSync(path.join(ROOT_DIR, 'public', 'og-cover.png'));
  assert.deepEqual(ogBuf.subarray(0, 8), PNG_SIGNATURE, 'public/og-cover.png deve ser PNG válido');
  assert.equal(ogBuf.readUInt32BE(16), 1200);
  assert.equal(ogBuf.readUInt32BE(20), 630);
});

test('SEO Fase 2A: robots.txt, sitemap.xml e 404.html seguem contrato técnico e acessível', () => {
  const robots = readUtf8('public', 'robots.txt');
  assert.match(robots, /^User-agent:\s*\*/m);
  assert.match(robots, /^Allow:\s*\//m);
  assert.match(robots, /^Disallow:\s*\/api\//m);
  assert.match(robots, /^Disallow:\s*\/metrics/m);
  assert.match(robots, /^Sitemap:\s*https:\/\/testai-speedtest\.vercel\.app\/sitemap\.xml/m);
  assert.equal(/Disallow:\s*\/sw\.js/i.test(robots), false);
  assert.equal(/Disallow:\s*\/manifest\.webmanifest/i.test(robots), false);

  const sitemap = readUtf8('public', 'sitemap.xml');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, EXPECTED_CANONICAL_URLS);

  const notFoundHtml = readUtf8('public', '404.html');
  assert.match(notFoundHtml, /<meta\s+name="robots"\s+content="noindex"\s*\/?>/i);
  assert.match(notFoundHtml, /href="\/"/);
  const smallFontRegex =
    /font-size:\s*(?:0?\.[0-7]\d*rem|0?\.8(?:0\d*|1[0-1]\d*|12[0-4]?)?rem|(?:[0-9]|1[0-2])(?:\.\d+)?px)/;
  assert.equal(smallFontRegex.test(notFoundHtml), false, '404.html não deve usar font-size < 13px');
});

test('Separação comportamental de perfis: resolveDeployProfile e builds Vite reais public vs onnet', async () => {
  assert.equal(resolveDeployProfile('public', 'onnet'), 'public');
  assert.equal(resolveDeployProfile('onnet', 'public'), 'onnet');
  assert.equal(resolveDeployProfile('', 'public'), 'public');
  assert.equal(resolveDeployProfile(undefined, undefined), 'onnet');
  assert.equal(resolveDeployProfile('qualquer-coisa', 'public'), 'onnet');

  assert.deepEqual(Object.keys(getRollupInputs('onnet', ROOT_DIR)), ['main']);
  assert.deepEqual(Object.keys(getRollupInputs('public', ROOT_DIR)), [
    'main',
    ...PUBLIC_SEO_PAGES,
  ]);

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'testai-profile-'));
  const publicOut = path.join(tmpBase, 'dist-public');
  const onnetOut = path.join(tmpBase, 'dist-onnet');

  // Simula contaminação prévia no diretório de saída On-Net para validar limpeza obrigatória
  fs.mkdirSync(path.join(onnetOut, 'sobre-o-testai'), { recursive: true });
  fs.writeFileSync(path.join(onnetOut, 'sobre-o-testai', 'index.html'), '<html>stale</html>');
  fs.writeFileSync(path.join(onnetOut, 'sitemap.xml'), '<urlset/>');

  try {
    const publicCfg = buildViteConfig(resolveDeployProfile(undefined, 'public'), {
      rootDir: ROOT_DIR,
      outDir: publicOut,
    });
    await viteBuild({
      root: ROOT_DIR,
      configFile: false,
      logLevel: 'silent',
      ...publicCfg,
    });

    const onnetCfg = buildViteConfig(resolveDeployProfile(undefined, 'onnet'), {
      rootDir: ROOT_DIR,
      outDir: onnetOut,
    });
    await viteBuild({
      root: ROOT_DIR,
      configFile: false,
      logLevel: 'silent',
      ...onnetCfg,
    });

    // Perfil PUBLIC: home + 4 páginas estáticas + assets + sitemap com 5 URLs
    const pubHtml = fs.readFileSync(path.join(publicOut, 'index.html'), 'utf8');
    const pubRobots = fs.readFileSync(path.join(publicOut, 'robots.txt'), 'utf8');
    assert.ok(pubHtml.includes('rel="canonical"'));
    assert.ok(pubHtml.includes('application/ld+json'));
    assert.equal((pubHtml.match(/<details\b/g) || []).length, 4);
    assert.ok(pubHtml.includes('class="footer-nav"'));
    for (const slug of PUBLIC_SEO_PAGES) {
      assert.ok(pubHtml.includes(`href="/${slug}/"`), `Home pública deve linkar para /${slug}/`);
      assert.equal(
        fs.existsSync(path.join(publicOut, slug, 'index.html')),
        true,
        `dist public deve gerar ${slug}/index.html`,
      );
    }
    assert.match(pubRobots, /Allow:\s*\//);
    assert.match(pubRobots, /Sitemap:\s*https:\/\/testai-speedtest\.vercel\.app\/sitemap\.xml/);
    assert.equal(fs.existsSync(path.join(publicOut, 'sitemap.xml')), true);
    const pubSitemap = fs.readFileSync(path.join(publicOut, 'sitemap.xml'), 'utf8');
    const pubLocs = [...pubSitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual(pubLocs, EXPECTED_CANONICAL_URLS);
    assert.equal(fs.existsSync(path.join(publicOut, 'og-cover.png')), true);
    assert.equal(fs.existsSync(path.join(publicOut, '404.html')), true);

    // Validação profunda de cada página da Camada 2 no artefato final (dist-public)
    const seenTitles = new Set();
    const seenDescriptions = new Set();
    const expectedBreadcrumbNames = {
      'internet-rapida-mas-travando': 'Internet rápida mas travando',
      'velocidade-contratada-wifi-lento': 'Velocidade contratada e Wi-Fi lento',
      'ping-alto-e-lag-em-jogos': 'Ping alto e lag em jogos',
      'sobre-o-testai': 'Sobre o TestAi',
    };

    for (const slug of PUBLIC_SEO_PAGES) {
      const pageHtml = fs.readFileSync(path.join(publicOut, slug, 'index.html'), 'utf8');
      const expectedCanonical = `${PUBLIC_URL}${slug}/`;

      const titleMatch = pageHtml.match(/<title>([\s\S]*?)<\/title>/i);
      assert.ok(titleMatch && titleMatch[1].trim().length > 15);
      assert.equal(seenTitles.has(titleMatch[1].trim()), false, `Title duplicado em ${slug}`);
      seenTitles.add(titleMatch[1].trim());

      const descMatch = pageHtml.match(/<meta\s+name="description"\s+content="([^"]+)"/i);
      assert.ok(descMatch && descMatch[1].trim().length > 40);
      assert.equal(seenDescriptions.has(descMatch[1].trim()), false, `Description duplicada em ${slug}`);
      seenDescriptions.add(descMatch[1].trim());

      const escapedCanonical = expectedCanonical.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(
        pageHtml,
        new RegExp(`<link\\s+rel="canonical"\\s+href="${escapedCanonical}"`, 'i'),
        `${slug} deve ter canonical exato`,
      );
      assert.match(
        pageHtml,
        new RegExp(`<meta\\s+property="og:url"\\s+content="${escapedCanonical}"`, 'i'),
        `${slug} deve ter og:url exato`,
      );
      assert.match(
        pageHtml,
        /<meta\s+property="og:image"\s+content="https:\/\/testai-speedtest\.vercel\.app\/og-cover\.png"/i,
      );
      assert.match(
        pageHtml,
        /<meta\s+name="twitter:image"\s+content="https:\/\/testai-speedtest\.vercel\.app\/og-cover\.png"/i,
      );

      // Único <h1>, hierarquia <h2>, zero scripts executáveis, zero referências a src/, conteúdo visível
      assert.equal((pageHtml.match(/<h1\b/g) || []).length, 1, `${slug} deve ter exatamente 1 <h1>`);
      assert.ok((pageHtml.match(/<h2\b/g) || []).length >= 2, `${slug} deve ter >= 2 <h2>`);
      const nonLdScripts = [...pageHtml.matchAll(/<script\b([^>]*)>/gi)].filter(
        (m) => !/type=["']application\/ld\+json["']/i.test(m[1]),
      );
      assert.equal(nonLdScripts.length, 0, `${slug} não deve depender de <script> executável`);
      assert.equal(/\/src\/|\bsrc\//i.test(pageHtml), false, `${slug} não deve referenciar src/ no dist`);
      assert.equal(/class=["'][^"']*\bhidden\b/i.test(pageHtml), false, `${slug} não deve conter classes hidden`);
      assert.ok(pageHtml.includes('href="/"'), `${slug} deve conter CTA para /`);

      // Todos os links locais de CSS/ícones apontam para arquivos existentes em dist-public
      const assetHrefs = [...pageHtml.matchAll(/<link[^>]+href="(\/(?:assets|icons)\/[^"]+)"/gi)].map(
        (m) => m[1],
      );
      assert.ok(
        assetHrefs.some((h) => h.startsWith('/assets/') && h.endsWith('.css')),
        `${slug} deve referenciar bundle CSS empacotado em /assets/`,
      );
      for (const assetHref of assetHrefs) {
        const diskAsset = path.join(publicOut, assetHref.replace(/^\//, ''));
        assert.equal(
          fs.existsSync(diskAsset),
          true,
          `Asset ${assetHref} referenciado em ${slug} deve existir em dist-public`,
        );
      }

      // Breadcrumb visível + JSON-LD semântico sem campos fictícios
      const breadcrumbMatch = pageHtml.match(
        /<nav\s+class="breadcrumb"\s+aria-label="Breadcrumb">([\s\S]*?)<\/nav>/i,
      );
      assert.ok(breadcrumbMatch, `${slug} deve conter breadcrumb visível`);
      assert.ok(breadcrumbMatch[1].includes('href="/"'));
      assert.ok(breadcrumbMatch[1].includes(expectedBreadcrumbNames[slug]));

      const ldMatch = pageHtml.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i);
      assert.ok(ldMatch, `${slug} deve conter JSON-LD`);
      const ld = JSON.parse(ldMatch[1]);
      assert.equal(ld['@context'], 'https://schema.org');
      assert.ok(Array.isArray(ld['@graph']));
      const bc = ld['@graph'].find((item) => item['@type'] === 'BreadcrumbList');
      assert.ok(bc && Array.isArray(bc.itemListElement) && bc.itemListElement.length === 2);
      assert.equal(bc.itemListElement[0].name, 'Início');
      assert.equal(bc.itemListElement[0].item, PUBLIC_URL);
      assert.equal(bc.itemListElement[1].name, expectedBreadcrumbNames[slug]);
      assert.equal(bc.itemListElement[1].item, expectedCanonical);

      const expectedPageType = slug === 'sobre-o-testai' ? 'AboutPage' : 'Article';
      const pageEntity = ld['@graph'].find((item) => item['@type'] === expectedPageType);
      assert.ok(pageEntity, `${slug} deve conter entidade JSON-LD ${expectedPageType}`);
      assert.equal('datePublished' in pageEntity, false);
      assert.equal('dateModified' in pageEntity, false);
      assert.equal('author' in pageEntity, false);
      assert.equal('aggregateRating' in pageEntity, false);
      assert.equal('review' in pageEntity, false);
    }

    // Perfil ONNET: apenas home sem links/páginas editoriais, sem sitemap/og-cover, com limpeza prévia
    const onHtml = fs.readFileSync(path.join(onnetOut, 'index.html'), 'utf8');
    const onRobots = fs.readFileSync(path.join(onnetOut, 'robots.txt'), 'utf8');
    assert.equal(onHtml.includes('testai-speedtest.vercel.app'), false);
    assert.equal(onHtml.includes('rel="canonical"'), false);
    assert.equal(onHtml.includes('application/ld+json'), false);
    assert.equal(onHtml.includes('footer-nav'), false);
    assert.equal((onHtml.match(/<details\b/g) || []).length, 4);
    for (const slug of PUBLIC_SEO_PAGES) {
      assert.equal(onHtml.includes(slug), false, `Home On-Net não deve conter link para ${slug}`);
      assert.equal(
        fs.existsSync(path.join(onnetOut, slug)),
        false,
        `dist On-Net não deve conter diretório ${slug}`,
      );
    }
    const onAssets = fs.readdirSync(path.join(onnetOut, 'assets'));
    assert.equal(
      onAssets.some((f) => f.includes('content-pages')),
      false,
      'dist On-Net não deve empacotar CSS da Camada 2',
    );
    assert.match(onRobots, /^User-agent:\s*\*\r?\nDisallow:\s*\/\r?\n?$/);
    assert.equal(fs.existsSync(path.join(onnetOut, 'sitemap.xml')), false);
    assert.equal(fs.existsSync(path.join(onnetOut, 'og-cover.png')), false);
    assert.equal(fs.existsSync(path.join(onnetOut, '404.html')), true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('CSS da Camada 2 respeita tokens.css, fonte >= 13px e preserva 8 parciais em main.css', () => {
  const mainCss = readUtf8('src', 'styles', 'main.css');
  const importMatches = mainCss.match(/@import\s+['"][^'"]+['"];/g) || [];
  assert.equal(importMatches.length, 8, 'main.css deve manter exatamente 8 imports modulares');
  assert.equal(mainCss.includes('content-pages.css'), false);

  const contentCss = readUtf8('src', 'styles', 'content-pages.css');
  assert.match(contentCss, /@import\s+'\.\/tokens\.css';/);
  assert.equal(
    /#[0-9a-fA-F]{3,8}|rgba?\(/.test(contentCss),
    false,
    'content-pages.css não deve conter hexadecimais ou rgba() fora de tokens.css',
  );
  const smallFontRegex =
    /font-size:\s*(?:0?\.[0-7]\d*rem|0?\.8(?:0\d*|1[0-1]\d*|12[0-4]?)?rem|(?:[0-9]|1[0-2])(?:\.\d+)?px)/;
  assert.equal(smallFontRegex.test(contentCss), false, 'content-pages.css não deve usar fonte < 13px');
});

test('Service Worker: bypass de robots/sitemap/404/?embed=*, sem cache de 404/500 e sem fallback HTML em rotas inválidas', async () => {
  const origin = 'https://testai-speedtest.vercel.app';
  const env = createSwSandbox(origin);

  const bypassCases = [
    { url: `${origin}/robots.txt`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/sitemap.xml`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/404.html`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/?embed=1`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/?embed=true`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/?tema=escuro&embed=1`, method: 'GET' },
    { url: `${origin}/internet-rapida-mas-travando/`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/velocidade-contratada-wifi-lento/`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/ping-alto-e-lag-em-jogos/`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/sobre-o-testai/`, method: 'GET', mode: 'navigate' },
    { url: `${origin}/rota-inexistente`, method: 'GET', mode: 'navigate' },
  ];

  for (const req of bypassCases) {
    assert.equal(shouldBypassPwaCache(req, origin), true, `shouldBypassPwaCache deve ignorar ${req.url}`);
    assert.equal(env.dispatchFetch(req), null, `sw.js não deve interceptar ${req.url}`);
  }

  // Navegação raiz normal é tratada pelo SW e cacheada quando status === 200
  const homeReq = { url: `${origin}/`, method: 'GET', mode: 'navigate' };
  const store = (await env.listeners) ? env.cacheStores : null;
  assert.ok(store);

  env.setFetchImpl(async () => ({
    ok: true,
    type: 'basic',
    status: 200,
    body: 'home-html',
    clone() {
      return { ok: true, type: 'basic', status: 200, body: 'cached-home-html' };
    },
  }));
  const okHome = await env.dispatchFetch(homeReq);
  assert.equal(okHome.body, 'home-html');
  assert.equal(env.cacheStores.get('testai-static-v5')?.has(homeReq.url), true);

  // Respostas 404/500 em asset ou entrada não devem ser gravadas no cache
  const asset404Req = { url: `${origin}/assets/inexistente.js`, method: 'GET' };
  env.setFetchImpl(async () => ({
    ok: false,
    type: 'basic',
    status: 404,
    body: 'not-found',
    clone() {
      return { ok: false, type: 'basic', status: 404, body: 'not-found' };
    },
  }));
  const res404 = await env.dispatchFetch(asset404Req);
  assert.equal(res404.status, 404);
  assert.equal(env.cacheStores.get('testai-static-v5')?.has(asset404Req.url), false);
});

test('Proteção server-side e complementar de ?embed=1, ausência de soft-404 e proteção de /metrics', () => {
  const vercel = JSON.parse(readUtf8('vercel.json'));
  assert.equal(vercel.buildCommand, 'npm run build:public');
  const embedRule = vercel.headers.find(
    (h) =>
      Array.isArray(h.has) &&
      h.has.some((cond) => cond.type === 'query' && cond.key === 'embed'),
  );
  assert.ok(embedRule, 'vercel.json deve possuir header condicional por query embed');
  assert.ok(
    embedRule.headers.some(
      (hdr) => hdr.key === 'X-Robots-Tag' && hdr.value === 'noindex, follow',
    ),
  );

  const nginxConf = readUtf8('deploy', 'nginx.conf');
  assert.match(nginxConf, /map\s+\$arg_embed\s+\$testai_robots_tag/);
  assert.match(nginxConf, /"~\*\^\(1\|true\)\$"\s+"noindex, follow"/);
  assert.match(nginxConf, /add_header\s+X-Robots-Tag\s+\$testai_robots_tag\s+always;/);
  assert.match(nginxConf, /try_files\s+\$uri\s+\$uri\/\s+=404;/);
  assert.equal(/try_files\s+\$uri\s+\$uri\/\s+\/index\.html;/.test(nginxConf), false);
  assert.match(nginxConf, /error_page\s+404\s+\/404\.html;/);
  assert.match(nginxConf, /location\s+=\s+\/metrics[\s\S]*?return\s+403;/);

  const caddyfile = readUtf8('Caddyfile');
  assert.match(caddyfile, /query\s+embed=\*/);
  assert.match(caddyfile, /X-Robots-Tag\s+"noindex, follow"/);
  assert.match(caddyfile, /handle\s+\/metrics[\s\S]*?respond\s+"Forbidden"\s+403/);

  // Comportamento complementar no DOM via applyEmbedMode
  const headChildren = [];
  const makeMeta = () => {
    const attrs = new Map();
    return {
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      remove() {
        const idx = headChildren.indexOf(this);
        if (idx >= 0) headChildren.splice(idx, 1);
      },
    };
  };
  const bodyClasses = new Set();
  const docMock = /** @type {any} */ ({
    body: {
      classList: {
        toggle(cls, force) {
          if (force) bodyClasses.add(cls);
          else bodyClasses.delete(cls);
        },
      },
    },
    head: {
      querySelector(sel) {
        if (sel === 'meta[name="robots"]') {
          return headChildren.find((el) => el.getAttribute('name') === 'robots') || null;
        }
        return null;
      },
      appendChild(el) {
        headChildren.push(el);
      },
    },
    createElement(tag) {
      assert.equal(tag, 'meta');
      return makeMeta();
    },
  });

  assert.equal(applyEmbedMode('?embed=1', docMock), true);
  assert.equal(bodyClasses.has('is-embed'), true);
  assert.equal(headChildren.length, 1);
  assert.equal(headChildren[0].getAttribute('content'), 'noindex, follow');

  assert.equal(applyEmbedMode('', docMock), false);
  assert.equal(bodyClasses.has('is-embed'), false);
  assert.equal(headChildren.length, 0);
});

test('deploy/entrypoint.sh é idempotente, aplica ROBOTS_ALLOW_INDEX fail-safe e bloqueia injeção', () => {
  const entrypoint = readUtf8('deploy', 'entrypoint.sh');
  assert.equal(/\bsed\s+-i\b/.test(entrypoint), false, 'entrypoint.sh não deve usar sed -i destrutivo');
  assert.match(entrypoint, /NGINX_TEMPLATE/);
  assert.match(entrypoint, /ROBOTS_ALLOW_INDEX_RAW="\$\{ROBOTS_ALLOW_INDEX:-false\}"/);
  assert.match(entrypoint, /\[\s*"\$ROBOTS_ALLOW_INDEX_RAW"\s*=\s*"true"\s*\]/);

  const dockerfile = readUtf8('Dockerfile');
  assert.match(dockerfile, /TESTAI_DEPLOY_PROFILE=onnet/);
  assert.match(dockerfile, /\/etc\/nginx\/templates\/default\.conf\.template/);

  const compose = readUtf8('docker-compose.yml');
  assert.match(compose, /ROBOTS_ALLOW_INDEX:\s*"\$\{ROBOTS_ALLOW_INDEX:-false\}"/);

  const envExample = readUtf8('.env.example');
  assert.match(envExample, /ROBOTS_ALLOW_INDEX=false/);
  assert.match(envExample, /MAX_UPLOAD_BYTES=/);
  assert.match(envExample, /LOOKING_GLASS_RATE_LIMIT=/);

  // Execução comportamental real do entrypoint quando um shell POSIX (`sh`) está disponível
  const hasSh = spawnSync('sh', ['-c', 'true'], { encoding: 'utf8' }).status === 0;
  if (!hasSh) {
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testai-entry-'));
  const templatePath = path.join(tmpDir, 'default.conf.template');
  const outConfPath = path.join(tmpDir, 'default.conf');
  const webRoot = path.join(tmpDir, 'html');
  fs.mkdirSync(webRoot, { recursive: true });
  fs.copyFileSync(path.join(ROOT_DIR, 'deploy', 'nginx.conf'), templatePath);
  fs.writeFileSync(path.join(webRoot, 'sitemap.xml'), '<urlset/>', 'utf8');

  try {
    const runEntry = (extraEnv = {}) =>
      spawnSync('sh', [path.join(ROOT_DIR, 'deploy', 'entrypoint.sh')], {
        encoding: 'utf8',
        env: {
          ...process.env,
          NGINX_TEMPLATE_PATH: templatePath,
          NGINX_CONF_OUT: outConfPath,
          WEB_ROOT: webRoot,
          TESTAI_SKIP_NGINX_EXEC: '1',
          ...extraEnv,
        },
      });

    // 1. Ausente/inválido -> fail-safe Disallow: / + noindex, nofollow e remoção de sitemap.xml
    const r1 = runEntry({
      ROBOTS_ALLOW_INDEX: 'invalid',
      ALLOWED_FRAME_ANCESTORS: "https://isp.net.br; add_header X-Injected 1",
    });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(fs.existsSync(path.join(webRoot, 'sitemap.xml')), false);
    assert.match(fs.readFileSync(path.join(webRoot, 'robots.txt'), 'utf8'), /Disallow: \//);
    const conf1 = fs.readFileSync(outConfPath, 'utf8');
    assert.equal(conf1.includes('X-Injected'), false);
    assert.match(conf1, /default "noindex, nofollow";/);

    // 2. Segunda execução com valores alterados reflete o novo estado sem acumular diretivas
    const r2 = runEntry({
      ROBOTS_ALLOW_INDEX: 'true',
      ALLOWED_FRAME_ANCESTORS: "'self' https://central.isp.net.br",
    });
    assert.equal(r2.status, 0, r2.stderr);
    const robots2 = fs.readFileSync(path.join(webRoot, 'robots.txt'), 'utf8');
    assert.match(robots2, /Allow: \//);
    const conf2 = fs.readFileSync(outConfPath, 'utf8');
    assert.match(conf2, /frame-ancestors 'self' https:\/\/central\.isp\.net\.br;/);
    assert.match(conf2, /default "";/);

    // 3. Terceira execução revertendo para padrão vazio restaura bloqueio sem resíduo anterior
    const r3 = runEntry({
      ROBOTS_ALLOW_INDEX: '',
      ALLOWED_FRAME_ANCESTORS: '',
    });
    assert.equal(r3.status, 0, r3.stderr);
    const conf3 = fs.readFileSync(outConfPath, 'utf8');
    assert.equal(conf3.includes('central.isp.net.br'), false);
    assert.match(conf3, /frame-ancestors 'self';/);
    assert.match(conf3, /default "noindex, nofollow";/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
