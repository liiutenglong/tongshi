// node scripts/check-laws.mjs [--online]    只读，不启动服务，不写缓存。
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { unmatchedCitations } from '../server/citations.mjs';

function read(file) {
  const bytes = readFileSync(new URL(file, import.meta.url));
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  assert(!text.startsWith('\uFEFF') && !text.includes('\uFFFD'), file + ' 异常编码');
  return text;
}
const rows = JSON.parse(read('../src/data/statutes.json'));
assert(Array.isArray(rows) && rows.length > 0);
// 独立固定法名与直达页，避免误链到同域首页。更新来源时同步审读版本。
const sources = {
  "中华人民共和国人民警察法": "https://hnga.henan.gov.cn/2021/11-03/2340596.html",
  "中华人民共和国出境入境管理法": "https://www.nia.gov.cn/n741440/n741547/c1013311/content.html",
  "中华人民共和国治安管理处罚法": "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2025/art_8a1c722747214869b28c0ad7a0f8bb7a.html",
  "中华人民共和国刑法": "https://fgk.chinatax.gov.cn/zcfgk/c100009/c5212248/content.html",
  "中华人民共和国外交特权与豁免条例": "https://www.mfa.gov.cn/web/lbfw_673061/fgzl_673083/202201/t20220114_10495611.shtml",
  "中华人民共和国外国人入境出境管理条例": "https://www.mee.gov.cn/zcwj/gwywj/202508/t20250815_1125409.shtml",
  "外国人在中国就业管理规定": "https://www.nia.gov.cn/n741440/n741547/c1295867/content.html",
  "国务院关于出境入境管理的规定": "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/fgs/art/2026/art_d0fedd109c2b4203b578a68942452f29.html",
  "公安机关办理行政案件程序规定": "https://www.nia.gov.cn/n741440/n741587/n1316094/n1459238/c1460750/content.html",
  "中华人民共和国未成年人保护法": "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2023/art_54358c05e57642ab895176413f7cd4d7.html",
  "中华人民共和国刑事诉讼法": "https://www.spp.gov.cn/zdgz/201810/t20181027_396818.shtml",
  "中华人民共和国领事特权与豁免条例": "https://www.mfa.gov.cn/web/lbfw_673061/fgzl_673083/202201/t20220114_10495614.shtml",
  "中华人民共和国行政处罚法": "https://wap.miit.gov.cn/zwgk/zcwj/flfg/art/2022/art_76d37c09bd594d67b80ec2aa6fababcc.html",
  "国家移民管理局关于全国推广网上办理外国人旅馆以外住宿登记的公告": "https://www.nia.gov.cn/n897453/c1806111/content.html",
  "网上办理外国人旅馆以外住宿登记政策解读": "https://www.nia.gov.cn/n794014/n1050181/n1050484/c1806139/content.html"
};
const legacy = {
  "jc-9": "中华人民共和国人民警察法|第九条",
  "crj-38": "中华人民共和国出境入境管理法|第三十八条",
  "crj-39": "中华人民共和国出境入境管理法|第三十九条",
  "crj-43": "中华人民共和国出境入境管理法|第四十三条",
  "crj-76": "中华人民共和国出境入境管理法|第七十六条",
  "crj-78": "中华人民共和国出境入境管理法|第七十八条",
  "crj-80": "中华人民共和国出境入境管理法|第八十条",
  "crj-81": "中华人民共和国出境入境管理法|第八十一条",
  "za-5": "中华人民共和国治安管理处罚法|第五条",
  "za-9": "中华人民共和国治安管理处罚法|第九条",
  "za-10": "中华人民共和国治安管理处罚法|第十条",
  "za-15": "中华人民共和国治安管理处罚法|第十五条",
  "za-51": "中华人民共和国治安管理处罚法|第五十一条",
  "xing-234": "中华人民共和国刑法|第二百三十四条",
  "xing-277": "中华人民共和国刑法|第二百七十七条",
  "zaf-78": "中华人民共和国治安管理处罚法|第七十八条",
  "wj": "中华人民共和国外交特权与豁免条例|第十二条、第十四条、第二十五条"
};
const ids = new Map();
const articles = new Set();
const bySource = new Map();
const clean = s => s.replace(/[\s\u200b\ufeff]+/g, '');
const fields = 'id law article topic gist text status level source checkedAt summary version kind'.split(' ');
for (const r of rows) {
  for (const f of fields) assert(typeof r[f] === 'string' && r[f].trim(), r.id + ' 缺少 ' + f);
  assert(/^[a-z0-9-]+$/.test(r.id) && !ids.has(r.id), '无效或重复 ID ' + r.id);
  ids.set(r.id, r);
  assert.equal(r.source, sources[r.law], r.id + ' 法名/来源');
  const url = new URL(r.source);
  assert(url.protocol === 'https:' && url.hostname.endsWith('.gov.cn') && url.pathname.length > 1, r.id);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(r.checkedAt) && new Date(r.checkedAt).toISOString().slice(0,10) === r.checkedAt, r.id);
  assert.equal(r.summary, r.gist, r.id + ' 摘要不一致');
  assert(r.text !== r.gist && r.text.length <= 800 && !/[<>]|\.{3}|……/.test(r.text), r.id + ' 正文异常或将被截断');
  assert(Array.isArray(r.keywords) && r.keywords.length && r.keywords.every(w => typeof w === 'string' && w.trim() === w && w.length >= 2) && new Set(r.keywords).size === r.keywords.length, r.id + ' 关键词');
  if (r.kind === '法条原文') {
    assert(['法律','行政法规','部门规章'].includes(r.level) && r.status === '现行有效', r.id);
    const nums = r.article.split('、');
    assert.equal(nums.length, r.id === 'wj' ? 3 : 1);
    for (const n of nums) {
      assert(/^第[一二三四五六七八九十百零]+条$/.test(n) && r.text.split('\n').some(t => t.startsWith(n + '　')), r.id + n);
      const key = r.law + '|' + n;
      assert(!articles.has(key), '重复收录 ' + key);
      articles.add(key);
      assert.deepEqual(unmatchedCitations('《' + r.law + '》' + n, [{law:r.law, num:r.article}]), [], r.id);
    }
    if (r.id !== 'wj') assert.deepEqual(unmatchedCitations('《' + r.law + '》第' + r.id.split('-').at(-1) + '条', [{law:r.law, num:r.article}]), [], r.id + ' 数字条号不符');
  } else {
    assert(r.status === '办事参考（非法条）' && /^国家移民管理局/.test(r.level) && !/第.+条/.test(r.article) && ['公告原文节选','政策问答原文'].includes(r.kind), r.id);
  }
  if (!bySource.has(r.source)) bySource.set(r.source, []);
  bySource.get(r.source).push(r);
}
for (const [id, key] of Object.entries(legacy)) {
  const r = ids.get(id);
  assert(r && r.law + '|' + r.article === key, '旧引用错位 ' + id);
}
for (const r of rows) for (const id of r.relatedIds || []) assert(id !== r.id && ids.has(id), r.id + ' 关联无效 ' + id);
const cases = [...read('../src/data/cases.ts').matchAll(/provisionIds\s*:\s*\[([^\]]+)\]/g)];
assert(cases.length >= 5, '未识别五类情形，请复核引用结构');
const refs = new Set(cases.flatMap(m => [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map(x => x[1])));
assert(refs.size > 0);
for (const id of refs) assert(ids.has(id), '情形引用不存在 ' + id);
for (const [id, fragment] of Object.entries({
  'crj-76':'旅馆未按照规定办理外国人住宿登记的', 'xing-277':'暴力袭击正在依法执行职务的人民警察',
  'za-101':'应当配备翻译人员', 'wb-131':'无国籍人', 'tl-36':'自入境次日开始计算',
  'tl-22':'未加注', 'ga-241':'书面声明', 'nia-reg-2026-7':'同等效力', 'nia-reg-q4':'无需再次登记'
})) assert(ids.get(id)?.text.includes(fragment), '重点段落缺失 ' + id);
const legal = rows.filter(r => r.kind === '法条原文').length;
console.log('离线通过', { records:rows.length, legal, articles:articles.size, guidance:rows.length-legal, sources:bySource.size, legacy:Object.keys(legacy).length, cases:cases.length, refs:refs.size });

// 仅发送固定公开页的 GET 请求。按段落边界比较整条，包括最后一款。网页改版须人工辨别。
async function compare([url, records]) {
  const res = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(20000) });
  assert(res.ok, url + ' HTTP ' + res.status);
  const html = new TextDecoder('utf-8', {fatal:true}).decode(await res.arrayBuffer());
  const paragraphs = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .replace(/[\r\n\t]/g,'').replace(/<\/?(?:p|div|br|h\d|li|tr)\b[^>]*>/gi,'\n')
    .replace(/<[^>]+>/g,'').replace(/&nbsp;|&#12288;|&#160;/gi,' ').replace(/&ldquo;/g,'“').replace(/&rdquo;/g,'”')
    .split('\n').map(clean).filter(Boolean);
  const whole = paragraphs.join('');
  for (const r of records) {
    let expected;
    if (r.kind === '法条原文') {
      expected = r.article.split('、').map(n => {
        const i = paragraphs.findIndex(t => t.startsWith(n) && !t.startsWith(n + '之') && t.length > n.length);
        assert(i !== -1, r.id + ' 未定位 ' + n);
        let j = i + 1;
        while (j < paragraphs.length && !/^第[零一二三四五六七八九十百千]+[条章节编]/.test(paragraphs[j])) j++;
        return paragraphs.slice(i,j).join('');
      }).join('');
    } else if (r.kind === '政策问答原文') {
      const i = paragraphs.findIndex(t => t.startsWith(r.article.at(-1) + '、'));
      const j = paragraphs.findIndex((t,k) => k > i && /^[一二三四五六]、/.test(t));
      assert(i >= 0 && j > i, r.id);
      expected = paragraphs.slice(i,j).join('');
    } else {
      assert(whole.includes('2026年第7号'), r.id);
      expected = whole.split('2026年第7号').at(-1).split('特此公告。')[0];
    }
    assert(clean(r.text) === expected, r.id + ' 正文或页面分段变化，须复查 ' + url);
  }
  console.log('网页匹配', records[0].law, records.length);
}
if (process.argv.includes('--online')) {
  const results = await Promise.allSettled([...bySource].map(compare));
  for (const [i, result] of results.entries()) if (result.status === 'rejected') {
    console.error('未核实', [...bySource.keys()][i], result.reason.message, result.reason.cause?.message || '');
    process.exitCode = 1;
  }
  if (!process.exitCode) console.log('所有来源正文匹配。未自动判断效力、摘要或适用性。');
}
