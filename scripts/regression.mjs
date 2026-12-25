import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { unmatchedCitations } from '../server/citations.mjs';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const scratch = mkdtempSync(join(tmpdir(), 'tongshi-regression-'));
try {
  writeFileSync(join(scratch,'package.json'),'{"type":"commonjs"}');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--module','commonjs','--target','ES2022',
    '--esModuleInterop','--resolveJsonModule','--skipLibCheck','--outDir',scratch,
    'src/data/cases.ts','src/data/provisions.ts','src/lib/match.ts','src/lib/history.ts'], {stdio:'inherit'});
  const require = createRequire(join(scratch,'test.cjs'));
  const { CASES } = require('./data/cases.js');
  const { PROVISIONS } = require('./data/provisions.js');
  const { checks } = require('./data/checks.js');
  const { resolvePreset } = require('./lib/match.js');
  const history = require('./lib/history.js');
  const rows = JSON.parse(readFileSync('tests/routing.json','utf8'));
  assert.deepEqual([rows.filter(r=>r.pick).length,rows.filter(r=>!r.pick && r.expected).length,
    rows.filter(r=>!r.expected).length],[5,16,18]);
  for (const row of rows) {
    const input = row.pick ? CASES.find(c=>c.id===row.pick).scene : row.input;
    assert.equal(resolvePreset(input,CASES,row.pick)?.item.id ?? null,row.expected,input);
  }
  console.log('Routing 39/39 (5 manual, 16 examples, 18 controls)');
  assert.equal(new Set(CASES.map(c=>c.id)).size, 5);
  for (const item of CASES) {
    assert.equal(resolvePreset(item.scene + '新增材料', CASES,item.id),undefined);
    assert.ok(item.provisionIds.every(id=>PROVISIONS.some(p=>p.id===id)));
    assert.ok(checks[item.id].length >= 2);
    for (const q of checks[item.id]) assert.ok(q.zh && q.en && q.note && q.label);
  }
  console.log('Bilingual options:',Object.values(checks).flat().length,'/ statute records:',PROVISIONS.length);
  const arts = [{law:'示例法',num:'第三十九条、第七十六条'}];
  assert.deepEqual(unmatchedCitations('《示例法》第39条、第七十六条',arts),[]);
  assert.deepEqual(unmatchedCitations('《示例法》第三十九条、第九百九十九条',arts),['《示例法》第九百九十九条']);
  assert.equal(unmatchedCitations('《另一法》第三十九条',arts).length,1);
  assert.equal(unmatchedCitations('第39条',arts).length,1);
  assert.deepEqual(unmatchedCitations('《示例法》第一千二百六十条',[{law:'示例法',num:'第1260条'}]),[]);
  for(let i=0;i<6;i++) history.pushRecent(String(i),'sample');
  history.pushRecent('3','new');
  assert.deepEqual(history.loadRecent().map(i=>i.text),['3','5','4','2','1']);
  history.clearRecent();
  assert.deepEqual(history.loadRecent(),[]);
  console.log('Citation checks and session history checks passed');
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
