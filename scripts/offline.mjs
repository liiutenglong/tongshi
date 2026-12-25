import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const template = readFileSync(new URL('src/offline/sw-template.js', root), 'utf8').replace(/\r\n/g, '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const files = {};
let bytes = 0;

// Vite base './' emits relative imports and a quoted dependency list for lazy CSS.
// Walk only the main entry, including shared chunks. Never glob public/ or dist/.
function include(path) {
  // 装饰层支持 CSS 回退。离线页不用 WebGL，不为这些可选效果消耗流量。
  if (/^\/assets\/(?:glassFx|glassTextPainter|CompanionBody)-[\w-]+\.(?:js|css)$/.test(path)) return;
  if (Object.hasOwn(files, path)) return;
  const content = readFileSync(new URL(`dist${path}`, root));
  files[path] = hash(content);
  bytes += content.length;
  if (!/\.(html|js)$/.test(path)) return;
  const references = path === '/index.html'
    ? /\b(?:src|href)=["']((?:\.\/|\/)assets\/[\w.-]+\.(?:js|css))["']/g
    : /["']((?:\.\/|\/assets\/)[\w.-]+\.(?:js|css))["']/g;
  for (const [, ref] of content.toString('utf8').matchAll(references)) {
    include(new URL(ref, `https://build.invalid${path}`).pathname);
  }
}

include('/index.html');
include('/fonts/inter-latin.woff2');
if (!Object.keys(files).some(path => path.endsWith('.js'))) throw new Error('Missing Vite main entry');
const version = hash(template + JSON.stringify(files));
const worker = template.replace('__SHELL_MANIFEST__', JSON.stringify({ version, files }, null, 2));
writeFileSync(new URL('dist/sw.js', root), worker);
console.log(`Offline ${version.slice(0, 12)} / ${Object.keys(files).length} files / ${Math.ceil(bytes / 1024)} KiB`);
