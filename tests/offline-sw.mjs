// node --test tests/offline-sw.mjs — no browser, dependencies, network or production dist.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const origin = 'http://127.0.0.1';
const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };

// Run the real generator against an isolated Vite-shaped fixture next to the checkout.
function build(dir, revision) {
  const files = {
    '/index.html': `<script type="module" src="./assets/main-${revision}.js"></script>`,
    [`/assets/main-${revision}.js`]: `import("./OfflineDesk-${revision}.js")`,
    [`/assets/OfflineDesk-${revision}.js`]: 'import "./shared.js"; const deps = ["./desk.css"]',
    '/assets/shared.js': revision === 'A' ? '/* cards */' : 'import "./laws.js"',
    '/assets/laws.js': '/* local statutes */',
    '/assets/desk.css': 'main{}',
    '/fonts/inter-latin.woff2': 'font',
    '/assets/showcase.js': 'unrelated',
    '/assets/photo.jpg': 'large',
  };
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, 'dist', path), content);
  execFileSync(process.execPath, ['scripts/offline.mjs'], { cwd: dir });
  return { files, code: readFileSync(join(dir, 'dist/sw.js'), 'utf8') };
}

function loadWorker(code, store, network) {
  const listeners = {};
  const caches = {
    has: async key => store.has(key),
    keys: async () => [...store.keys()],
    delete: async key => store.delete(key),
    match: async (path, { cacheName }) => store.get(cacheName)?.get(path)?.clone(),
    open: async key => {
      if (!store.has(key)) store.set(key, new Map());
      const cache = store.get(key);
      return { put: async (path, value) => cache.set(path, value), match: async path => cache.get(path)?.clone() };
    },
  };
  const self = {
    location: { origin }, clients: { claim: async () => {} },
    addEventListener(type, listener) { listeners[type] = listener; },
  };
  // Only this mock fetch is visible to the generated worker. No sockets are opened.
  async function fetch(path, options) {
    network.requests.push(path);
    if (network.offline) throw new Error('offline');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(options.cache==='no-store' || (path.startsWith('/assets/') && options.cache==='force-cache'));
    if (network.stale===path && options.cache==='force-cache') return new Response('old bytes',{headers:{'Content-Type':'text/css'}});
    assert.ok(Object.hasOwn(network.files, path));
    return new Response(network.files[path], { headers: { 'Content-Type': mime[path.split('.').pop()] } });
  }
  runInNewContext(code, { self, caches, fetch, URL, crypto: webcrypto });
  function dispatch(type, fields = {}) {
    let result;
    const capture = promise => { result = promise; };
    listeners[type]({ ...fields, waitUntil: capture, respondWith: capture });
    return result;
  }
  return {
    install: () => dispatch('install'), activate: () => dispatch('activate'),
    request(path, mode = 'navigate', method = 'GET', headers = {}) {
      return dispatch('fetch', { request: { url: new URL(path, origin).href, mode, method, headers: new Headers(headers) } });
    },
    async ready(revision, repair = false) {
      let result;
      await dispatch('message', {
        data: { type: 'tongshi:offline-check', entries: [`/assets/main-${revision}.js`], repair },
        ports: [{ postMessage: value => { result = value; } }],
      });
      return result;
    },
  };
}

test('public shell, offline hits, repair and interrupted / extended releases', async t => {
  const dir = mkdtempSync(fileURLToPath(new URL('../../tongshi-offline-', import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['scripts', 'src/offline', 'dist/assets', 'dist/fonts']) mkdirSync(join(dir, sub), { recursive: true });
  for (const file of ['scripts/offline.mjs', 'src/offline/sw-template.js']) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(dir, file));
  }
  const a = build(dir, 'A');
  const b = build(dir, 'B');
  const store = new Map([['other-app', new Map()]]);
  const network = { offline: false, requests: [], files: a.files };
  const old = loadWorker(a.code, store, network);
  await old.install();
  await old.activate();
  const [, key] = store.keys();
  assert.deepEqual([...store.get(key).keys()].sort(), ['/assets/OfflineDesk-A.js', '/assets/desk.css',
    '/assets/main-A.js', '/assets/shared.js', '/fonts/inter-latin.woff2', '/index.html']);
  network.offline = true;
  network.requests.length = 0;
  for (const path of ['/', '/index.html']) assert.equal(await (await old.request(path)).text(), a.files['/index.html']);
  assert.equal(await (await old.request('/assets/shared.js', 'cors')).text(), a.files['/assets/shared.js']);
  for (const path of ['/api/health', '/api/login', '/api/asr', '/login', '/showcase.html', '/assets/photo.jpg',
    'https://other.invalid/assets/shared.js', '/assets/shared.js?token=test']) {
    assert.equal(old.request(path, 'cors'), undefined);
    assert.equal(old.request(path), undefined);
  }
  assert.equal(old.request('/', 'navigate', 'POST'), undefined);
  assert.equal(old.request('/assets/shared.js', 'cors', 'GET', { authorization: 'test' }), undefined);
  assert.equal(await old.ready('A'), true);
  assert.equal(await old.ready('B'), false);
  store.get(key).delete('/assets/desk.css');
  assert.equal(await old.ready('A'), false);
  assert.deepEqual(network.requests, []);
  network.offline = false;
  network.stale='/assets/desk.css';
  assert.equal(await old.ready('A', true), true);
  assert.deepEqual(network.requests, ['/assets/desk.css','/assets/desk.css']);
  network.stale=null;

  const next = loadWorker(b.code, store, network);
  network.files = { ...b.files, '/assets/laws.js': '<html>Login</html>' };
  await assert.rejects(next.install(), /Invalid public asset/);
  assert.deepEqual([...store.keys()], ['other-app', key]);
  network.offline = true;
  await assert.rejects(next.install(), /offline/);
  assert.equal(await old.ready('A'), true);
  network.offline = false;
  network.files = b.files;
  await next.install();
  network.offline = true;
  assert.equal(store.size, 3);
  assert.equal(await (await old.request('/')).text(), a.files['/index.html']);
  await next.activate();
  assert.ok(!store.has(key) && store.has('other-app'));
  assert.equal(await next.ready('B'), true);
  assert.equal(await (await next.request('/')).text(), b.files['/index.html']);
  assert.equal(await (await next.request('/assets/laws.js', 'cors')).text(), b.files['/assets/laws.js']);
});
