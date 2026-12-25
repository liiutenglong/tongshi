// node scripts/field-test.mjs [额外语料.json ...]
// 原版还在暂存区时也可用 git show :src/data/statutes.json | node scripts/field-test.mjs -
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fieldCheck, rankRecords } from '../server/field.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
const examples = read(new URL('../tests/routing.json', import.meta.url)).filter(r => r.input && r.expected);
const topics = { 'c-id': '证件', 'c-reg': '住宿', 'c-overstay': '停留', 'c-work': '就业', 'c-dispute': '纠纷' };
// 原有情形库的 expected:null 只表示不直接套用预案。核实问句单独验收。
const checks = [
  ['拿不出护照，只有复印件', '证件', /证件/],
  ['护照在家，才十五周岁', '证件', /监护人/],
  ['17岁外国游客护照遗失', '证件', /监护人/],
  ['未成年人在店里打工', '就业', /监护人/],
  ['18岁，护照没带', '证件', /身份证件/],
  ['游客在派出所求助，护照丢了', '证件', /最后一次/],
  ['My passport is missing. Can you help?', '证件', /最后一次/],
  ['住在同事家，没去派出所', '住宿', /留宿/],
  ['在朋友家住了两天，朋友已经办了', '住宿', /地址和日期/],
  ['朋友说刚在网上填过登记，我没有去窗口。', '住宿', /地址和日期/],
  ['没去现场，房东说已网上办理住宿登记', '住宿', /地址和日期/],
  ['住朋友家，还没网上登记', '住宿', /留宿/],
  ['办理住宿登记了吗', '住宿', /留宿/],
  ['签证过期但已经申请了延期，结果未知', '停留', /受理回执/],
  ['签证延期申请已受理', '停留', /受理回执/],
  ['居留证件到期，正在办理延期', '停留', /受理回执/],
  ['免签期限到了', '停留', /入境/],
  ['签证马上到期，还没申请延期', '停留', /入境/],
  ['拿旅游签送外卖，称已有工作许可', '就业', /许可的范围/],
  ['在餐厅打工，没有工作许可', '就业', /报酬/],
  ['路过餐厅时他正在帮亲戚搬桌子', '就业', /报酬/],
  ['双方发生争执，情况不明', '纠纷', /受伤/],
  ['两人在旅馆吵架，没有明显受伤', '纠纷', /分别/],
  ['双方有口角，未发现有人受伤', '纠纷', /分别/],
  ['否认动手，只是发生口角', '纠纷', /安全/],
  ['听说打起来了，现在不知道现场情况', '纠纷', /还有人在动手/],
  // 对外句改成「有人受伤吗？需要急救吗？」后，仍要求落在救助语句上；援助与增援留在提醒里。
  ['店里有人推搡，未成年人受伤流血', '纠纷', /受伤|急救/],
  ['吵架后有人感到胸痛', '纠纷', /急救|受伤/],
];
const controls = [null, {}, '', '外国人', '我想找翻译', '证件的事怎么处理', '护照已经出示了', '护照没丢',
  '不是没带护照', '在酒店拿出护照', '没带手机，护照在身上', '手机丢了，想报警', '他一直没登记',
  '外国人去派出所问路', '结婚登记怎么办', '没打架也没动手', '没人受伤', '未发生纠纷',
  '持旅游签证在餐厅吃饭', '他没在餐厅打工', '签证并未过期', '签证已经过期，但已离境', '牛奶过期了'];
function expectCheck(input, topic, question) {
  const a = fieldCheck(input);
  assert.equal(a?.topic, topic, input);
  assert.deepEqual(Object.keys(a).sort(), ['cues', 'en', 'question', 'reminder', 'terms', 'topic']);
  assert.match(a.question, question, input);
  assert.match(a.en, /[a-z].*\?$/i);
  assert.ok(a.reminder && a.terms.length && a.terms.every(t => typeof t === 'string' && t));
  assert.ok(a.cues.length && a.cues.every(c => c && input.includes(c)), input);
  assert.deepEqual(fieldCheck(input), a);
}
for (const { input, expected } of examples) expectCheck(input, topics[expected], /？$/);
for (const row of checks) expectCheck(...row);
for (const input of controls) assert.equal(fieldCheck(input), null, String(input));
assert.doesNotMatch(JSON.stringify(fieldCheck('护照编号AB1234567，没带护照，联系电话13900000000')), /AB1234567|13900000000/);
assert.ok(!fieldCheck('没打架，只是口角').cues.includes('打架'));
assert.ok(!fieldCheck('推搡，无人受伤').cues.includes('受伤'));
assert.match(fieldCheck('15岁，争执后流血').reminder, /监护人/);
assert.ok(!fieldCheck('居留许可过期，已申请延期').terms.includes('签证延期'));
console.log(`核实规则通过 ${examples.length} 条库内描述、${checks.length} 条变体、${controls.length} 条空结果对照`);

const targets = {
  'c-id': ['crj-38'], 'c-reg': ['crj-39'], 'c-work': ['crj-43', 'crj-41'],
  'c-overstay': ['crj-29', 'tl-36', 'tl-25', 'crj-37', 'crj-78'], 'c-dispute': ['za-51', 'za-9', 'ga-178'],
};
const ids = (q, rows, n) => rankRecords(q, rows, n).articles.map(a => a.id);
function evaluate(label, records) {
  const available = new Set(records.map(r => r?.id));
  let top1 = 0, top3 = 0;
  for (const { input, expected } of examples) {
    const wanted = targets[expected];
    const found = ids(input, records, 3);
    if (wanted.includes(found[0])) top1++;
    if (found.some(id => wanted.includes(id))) top3++;
    else assert.fail(`${input} → ${found.join(', ')} 未命中标注候选`);
  }
  for (const q of ['外国人', '外国人在中国', '外籍人士咨询', '老外', '外国游客问附近的地铁站怎么走', '没有打架，也没人受伤']) {
    assert.deepEqual(ids(q, records), [], q);
  }
  const directed = [
    ['《出入境管理法》第７８条', ['crj-78']], ['治安管理处罚法第七十八条', ['zaf-78']],
    ['中华人民共和国出境入境管理法 第39条、第七十六条', ['crj-39', 'crj-76']],
    ['《治安管理处罚法》第9条和《刑法》第234条', ['za-9', 'xing-234']],
    ['《外交特权与豁免条例》第十四条', ['wj']], ['《不存在的测试法》第九条', []],
    ['刑法第99999条 故意伤害', []],
  ];
  for (const [q, expected] of directed) assert.deepEqual(ids(q, records), expected, q);
  for (const [q, expected] of [
    ['在朋友家借宿没有去窗口', 'crj-39'], ['没带护照', 'crj-38'], ['喝醉酒', 'za-15'],
    ['签证已申请延期', 'crj-29'], ['居留证件到期，正在办理延期', 'crj-32'], ['遗失护照，护照丢了', 'tl-23'], ['网上住宿登记', 'nia-reg-2026-7'],
    ['领事通知', 'ga-254'], ['翻译人员回避', 'ga-23'], ['入境有效期', 'tl-36'], ['校外实习', 'tl-22'],
  ]) if (available.has(expected)) assert.ok(ids(q, records, 3).includes(expected), `${q} → ${ids(q, records)}`);
  assert.ok(!ids('签证未过期', records).includes('crj-78'));
  assert.ok(!ids('只有口角没有动手，无人受伤', records).includes('za-51'));
  assert.ok(!ids('外籍游客持旅游签证来餐厅吃饭', records).includes('crj-43'));
  assert.ok(!ids('在朋友家住了二十四小时，没登记', records).includes('jc-9'));
  console.log(`${label}（${records.length} 条）典型查询候选命中 Top 1 ${top1}/${examples.length}，Top 3 ${top3}/${examples.length}，定向及反例通过`);
}

const basic = read(new URL('../src/data/statutes.json', import.meta.url));
evaluate('当前库', basic);
const extras = ['full-statutes', 'international-law', 'international-treaties']
  .map(name => new URL(`../server/data/${name}.json`, import.meta.url)).filter(url => existsSync(url)).flatMap(read);
if (extras.length) evaluate('含可选语料', [...basic, ...extras]);
for (const file of process.argv.slice(2)) evaluate('对照库', read(file === '-' ? 0 : file));

// 纯测试资料，不模拟法条正文。覆盖无关键词、老字段、重复记录、同号异名和截断。
const fixtures = [null, {}, { keywords: [null, 1] },
  { id: 'a', law: '甲测试法', article: '第一百零二条', gist: '核对住宿登记', keywords: ['住宿登记', '外国人'], source: 'file:///private' },
  { id: 'b', law: '甲测试法（测试版）', num: '第102条', content: '核对住宿登记' },
  { id: 'c', law: '乙测试法', article: 102, summary: '住宿登记', keywords: '住宿登记,外国人' },
  { id: 'd', law: '甲测试法', article: '第102条之一', text: '乙测试材料'.repeat(200) },
  { id: 'e', content: '果园灌溉设施', keywords: null },
];
const snapshot = structuredClone(fixtures);
assert.deepEqual(ids('甲测试法第102条', fixtures), ['a']);
assert.deepEqual(ids('《乙测试法》第一百零二条', fixtures), ['c']);
assert.deepEqual(ids('第102条', fixtures), ['a', 'c']);
assert.equal(rankRecords('第102条之一', fixtures).articles[0].content.length, 800);
assert.deepEqual(ids('果园如何灌溉', fixtures), ['e']);
assert.deepEqual(ids('外国人', fixtures), []);
assert.deepEqual(rankRecords('住宿登记', null), { mock: false, local: true, articles: [] });
assert.deepEqual(ids('住宿登记', fixtures, 0), []);
assert.deepEqual(ids('住宿登记', fixtures, -1), []);
const result = rankRecords('在朋友家住了三晚', fixtures, 1);
assert.deepEqual(result, { mock: false, local: true, articles: [{ id: 'a', law: '甲测试法', num: '第一百零二条',
  origin: 'local', source: '', matched: [], expanded: ['住宿登记'], content: '核对住宿登记', status: '', level: '' }] });
assert.deepEqual(rankRecords('住宿登记', fixtures).articles[0].matched, ['住宿登记']);
assert.deepEqual(fixtures, snapshot);
console.log('结构、缺字段、去重、截断、二元组与输入不变性检查通过。以上只测本地规则和检索命中，不代表 AI 准确率或法律适用性。');

// 口述、提交、回执与酒店更正须分开处理。只检查核实问句，不认证登记状态。
for (const [input, match] of [
  ['客人说他只填了住宿登记表，还没收到回执。', /回执/],
  ['我已经网上提交住宿登记，尚未确认。', /办理结果/],
  ['住朋友家，还没办住宿登记。', /留宿/],
  ['没有住酒店，我住在朋友家，朋友帮我办了住宿登记。', /地址和日期/],
  ['我住酒店，前台说办过登记。', /前台/],
  ['My friend registered my stay online. I have no confirmation.', /回执/],
  ['I am staying at a hotel. Could you check my registration?', /前台/],
  ['住宿登记还没办，有人受伤需要急救。', /急救/],
]) {
  const check = fieldCheck(input);
  assert.match(check?.question || '', match, input);
  assert.match(check.en, /\?$/u);
}

// 数量和法律条次不能混用。加入其他资料的第一条，模拟扩展库也有同号条文。
const extended = [...basic, {id:'fixture-1',law:'测试法',article:'第一条',text:'测试正文'}];
const scenario = '虚构演示：一名外国旅客住在朋友家，称朋友可能帮忙网上办理了住宿登记，但没有看到回执。';
for (const request of ['请给民警一条便于当面核对本次入住地址和日期的中英文问句，说明还要核实什么。',
  '给我1条提示', '请写三条英语话术', '给我第一条建议', '我收到一条短信', '请简要介绍一条双语问句']) {
  const hit = ids(scenario + request,extended,3);
  assert.ok(hit.includes('crj-39') && !hit.includes('fixture-1'),request);
}
for (const q of ['第一条', '《测试法》一条','第一条的原文是什么？']) assert.deepEqual(ids(q,extended),['fixture-1'], q);
for (const q of ['请查39条','三十九条','核对出境入境管理法39条','第39条第2款','请给我一条关于出境入境管理法第39条的提示']) {
  assert.deepEqual(ids(q,basic),['crj-39'],q);
}
console.log('区分量词和条号 14/14');
