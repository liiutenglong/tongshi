import {readFileSync} from 'node:fs';
import {rankRecords} from '../../server/field.mjs';
const read = p => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const rows = read('src/data/statutes.json');
const cases = read('tests/routing.json').filter(q => q.input && q.expected);
const ids = {
  'c-id': ['crj-38'], 'c-reg': ['crj-39'], 'c-work': ['crj-43', 'crj-41'],
  'c-overstay': ['crj-29','tl-36','tl-25','crj-37','crj-78'],
  'c-dispute': ['za-51','za-9','ga-178']
};
function pairs(s) {
  const t = s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  return new Set(Array.from(t.slice(1), (_, i) => t.slice(i, i + 2)));
}
const lib = rows.map(r => ({
  id: r.id, g: pairs([r.law,r.article,r.topic,r.gist,r.text].join(' '))
}));
const score = [0, 0, 0, 0];
for (const {input, expected} of cases) {
  const q = [...pairs(input)];
  const a = lib.map(r => ({id: r.id, n: q.filter(w => r.g.has(w)).length}))
    .filter(r => r.n > 0).sort((x, y) => y.n - x.n).map(r => r.id);
  const b = rankRecords(input, rows, 3).articles.map(r => r.id);
  const hit = list => list.some(k => ids[expected].includes(k));
  [a.slice(0,1), a.slice(0,3), b.slice(0,1), b.slice(0,3)]
    .forEach((v, i) => { if (hit(v)) score[i]++; });
}
console.log(rows.length, cases.length, ...score);
