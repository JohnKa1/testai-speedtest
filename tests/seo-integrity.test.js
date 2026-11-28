import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { build as viteBuild } from 'vite';

import { createTestAiSeoPlugin, resolveDeployProfile } from '../vite.config.js';
import { shouldBypassPwaCache } from '../src/services/pwa.js';
import { applyEmbedMode } from '../src/utils/embed-mode.js';

const ROOT_DIR = process.cwd();
const PUBLIC_URL = 'https://testai-speedtest.vercel.app/';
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

  // Sem placeholders vazios nos <h2> e mantendo exatamente 2 <details>
  assert.equal(/<h2[^>]*>\s*—\s*<\/h2>/.test(html), false, 'Não deve haver <h2> vazio com "—"');
  assert.match(html, /<h2 id="simpleVerdictTitle">[^—<][^<]+<\/h2>/);
  assert.match(html, /<h2 id="diagTitle">[^—<][^<]+<\/h2>/);
  assert.match(html, /<h2 id="gamingTitle">[^—<][^<]+<\/h2>/);
  assert.equal((html.match(/<details\b/g) || []).length, 2);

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
  assert.deepEqual(locs, [PUBLIC_URL]);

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

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'testai-profile-'));
  const publicOut = path.join(tmpBase, 'dist-public');
  const onnetOut = path.join(tmpBase, 'dist-onnet');

  try {
    await viteBuild({
      root: ROOT_DIR,
      configFile: false,
      base: './',
      mode: 'public',
      logLevel: 'silent',
      plugins: [createTestAiSeoPlugin(resolveDeployProfile(undefined, 'public'))],
      build: { outDir: publicOut, emptyOutDir: true },
    });

    await viteBuild({
      root: ROOT_DIR,
      configFile: false,
      base: './',
      mode: 'onnet',
      logLevel: 'silent',
      plugins: [createTestAiSeoPlugin(resolveDeployProfile(undefined, 'onnet'))],
      build: { outDir: onnetOut, emptyOutDir: true },
    });

    // Perfil PUBLIC
    const pubHtml = fs.readFileSync(path.join(publicOut, 'index.html'), 'utf8');
    const pubRobots = fs.readFileSync(path.join(publicOut, 'robots.txt'), 'utf8');
    assert.ok(pubHtml.includes('rel="canonical"'));
    assert.ok(pubHtml.includes('application/ld+json'));
    assert.match(pubRobots, /Allow:\s*\//);
    assert.match(pubRobots, /Sitemap:\s*https:\/\/testai-speedtest\.vercel\.app\/sitemap\.xml/);
    assert.equal(fs.existsSync(path.join(publicOut, 'sitemap.xml')), true);
    assert.equal(fs.existsSync(path.join(publicOut, 'og-cover.png')), true);
    assert.equal(fs.existsSync(path.join(publicOut, '404.html')), true);

    // Perfil ONNET
    const onHtml = fs.readFileSync(path.join(onnetOut, 'index.html'), 'utf8');
    const onRobots = fs.readFileSync(path.join(onnetOut, 'robots.txt'), 'utf8');
    assert.equal(onHtml.includes('testai-speedtest.vercel.app'), false);
    assert.equal(onHtml.includes('rel="canonical"'), false);
    assert.equal(onHtml.includes('application/ld+json'), false);
    assert.match(onRobots, /^User-agent:\s*\*\r?\nDisallow:\s*\/\r?\n?$/);
    assert.equal(fs.existsSync(path.join(onnetOut, 'sitemap.xml')), false);
    assert.equal(fs.existsSync(path.join(onnetOut, 'og-cover.png')), false);
    assert.equal(fs.existsSync(path.join(onnetOut, '404.html')), true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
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
  assert.equal(env.cacheStores.get('testai-static-v4')?.has(homeReq.url), true);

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
  assert.equal(env.cacheStores.get('testai-static-v4')?.has(asset404Req.url), false);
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
