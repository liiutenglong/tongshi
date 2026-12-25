import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const manifest = 'dist/release.json';
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = `${dir}/${e.name}`;
    if (e.isSymbolicLink()) throw new Error(`Unexpected link: ${path}`);
    return e.isDirectory() ? files(path) : [path];
  });
}
function fingerprint(paths) {
  const hash = createHash('sha256');
  for (const path of paths.sort()) {
    const raw = readFileSync(path);
    const bytes = /\.(?:tsx?|m?js|css|json|ya?ml|html|txt|svg|py|bat)$/i.test(path)
      ? raw.toString('utf8').replace(/\r\n/g, '\n') : raw;
    hash.update(JSON.stringify([path,createHash('sha256').update(bytes).digest('hex')]) + '\n');
  }
  return hash.digest('hex');
}
const inputs = [...files('src'), ...files('public'), ...files('scripts').filter(f=>f.endsWith('.mjs')),
  ...files('server/asr').filter(f=>/\.(py|mjs|txt)$/.test(f) && !f.includes('__pycache__') && !f.includes('/models/')),
  ...files('tests').filter(f=>/\.(json|mjs)$/.test(f)),
  'server/agent.mjs', 'server/static.mjs','server/field.mjs','server/citations.mjs',
  'server/asr_server.py','server/send_feedback.py','server/send_reset_code.py',
  'start.bat','start-lab.bat','index.html','showcase.html','package.json','pnpm-lock.yaml','tsconfig.json','vite.config.ts'];
const result = {
  version: JSON.parse(readFileSync('package.json','utf8')).version,
  sourceHash: fingerprint(inputs),
  distHash: fingerprint(files('dist').filter(path => path !== manifest)),
};
if (process.argv.includes('--check')) {
  if (!isDeepStrictEqual(result, JSON.parse(readFileSync(manifest,'utf8')))) {
    console.error('Source or dist changed. Rebuild with pnpm run verify.');
    process.exit(1);
  }
  console.log(`Verified ${result.version} / ${result.sourceHash.slice(0,12)}`);
} else {
  writeFileSync(manifest, JSON.stringify(result,null,2) + '\n');
}
