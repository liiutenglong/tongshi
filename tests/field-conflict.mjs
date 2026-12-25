// 冲突类专项回归：区分否认动作 / 否认伤情、主客体、正在 / 已停 / 未知、伤情与更正。
// 只验证规则与本地检索线索，不连接任何模型；中文与英文必须是同一分支的一对。
// 对外句允许问句或祈使句（「警察！马上停手！」不是问句），内部动作必须有提醒承接。
// 用法：node --test tests/field-conflict.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldCheck } from '../server/field.mjs';

/** 一次核验：结构、语种配对、线索来源，以及「不能把否认的动作当当前事实召回」。 */
function check(input, expect) {
  const a = fieldCheck(input);
  assert.ok(a, `${input}：应进入本地核验`);
  assert.equal(a.topic, '纠纷', `${input}：应落在纠纷`);
  assert.deepEqual(Object.keys(a).sort(), ['cues', 'en', 'question', 'reminder', 'terms', 'topic']);
  assert.match(a.question, expect.zh, `${input}：中文问句`);
  assert.match(a.en, expect.en, `${input}：英文问句`);
  // 问句或祈使句都可以（「警察！马上停手！」不是问句），但不接受用陈述句糊过去
  assert.ok(/[?？!！]$/u.test(a.en), `${input}：英文要是问句或祈使句`);
  assert.ok(/[?？!！]$/u.test(a.question), `${input}：中文要是问句或祈使句`);
  assert.ok(a.reminder && a.reminder.length > 6, `${input}：要有民警提示`);
  assert.ok(a.cues.every((c) => c && input.includes(c)), `${input}：线索必须来自原话`);
  if (expect.noViolenceTerm) {
    assert.ok(!a.terms.includes('殴打'), `${input}：否认动作后不能把「殴打」当当前事实召回`);
    assert.ok(!a.cues.includes('殴打'), `${input}：否认动作后线索里不能出现「殴打」`);
  }
  if (expect.violenceTerm) assert.ok(a.terms.includes('殴打'), `${input}：正在发生时应召回动作词`);
  return a;
}

// 对外句不能夹带民警内部动作（警力、处置、增援、保护现场）
const INTERNAL = /支援|警力|处置|增援|保护现场|组织救治/;
function assertExternalClean(a, input) {
  assert.ok(!INTERNAL.test(a.question), `${input}：中文对外句不能出现内部动作`);
  assert.ok(!INTERNAL.test(a.en), `${input}：英文对外句不能出现内部动作`);
}

test('未知状态：只描述打人，不推断仍在发生', () => {
  const a = check('外国人打人了怎么办', { zh: /还有人在动手/, en: /still being attacked/, violenceTerm: true });
  assert.ok(!/已停|停止/.test(a.question));
  assert.ok(!/故意伤害|罪名|处罚/.test(a.question + a.reminder));
  assertExternalClean(a, '外国人打人了怎么办');
});

test('正在发生：对外只给一句能当面喊出口的话，处置留在提醒里', () => {
  const a = check('有人正在打人', { zh: /停手/, en: /Stop now/, violenceTerm: true });
  assertExternalClean(a, '有人正在打人');
  assert.match(a.reminder, /制止|处置|支援|救治/, '内部提醒要承接处置动作');
  const b = check('没有人受伤，但还在打', { zh: /停手/, en: /Stop now/, violenceTerm: true });
  assertExternalClean(b, '没有人受伤，但还在打');
  assert.ok(!/有人受伤吗/.test(b.question), '已否认伤情时，问句不能把受伤当成待确认事实');
});

test('已停手 + 伤情未知：不问“是不是停了”，也不默认受伤', () => {
  // 提到伤情时会先进入救助分支（topic 可能是「求助」），仍要落在伤情/急救句上
  const hurtCase = fieldCheck('已经停手，有人受伤');
  assert.ok(hurtCase);
  assert.ok(['纠纷', '求助'].includes(hurtCase.topic), '伤情句应落在纠纷或求助');
  assert.match(hurtCase.question, /受伤|急救/, '伤情句要问伤情或急救');
  assert.match(hurtCase.en, /hurt|ambulance/);
  assert.ok(!/已经停手了吗/.test(hurtCase.question), '已停手不应再问是否停了');
  const b = fieldCheck('打架已经停了');
  assert.ok(b);
  assert.match(b.question, /有人受伤吗/, '已停手先问伤情');
  assert.match(b.en, /Is anyone hurt/);
  assert.ok(!/已经停手了吗/.test(b.question));
});

test('已停手 + 伤情不确定：仍要给核实卡，问伤情而不是状态', () => {
  for (const input of ['停手了，不清楚有没有人受伤', '已经停手，不确定有没有人受伤']) {
    const a = fieldCheck(input);
    assert.ok(a, `${input}：不能整句无卡片`);
    assert.match(a.question, /有人受伤吗/, `${input}：应问伤情`);
    assert.match(a.en, /Is anyone hurt/);
  }
  // 现场状态说不清（含“不清楚是否还在打”）时，回到状态确认
  const s = fieldCheck('不清楚现场是否还在打');
  assert.ok(s, '状态说不清也要给核实卡');
  assert.match(s.question, /还有人在动手/, '状态不明先问是否仍在发生');
});

test('否认动作：回到安全确认与分别陈述，不召回动作词', () => {
  const a = check('否认动手，只是发生口角', { zh: /安全|分别/, en: /safe|what happened/, noViolenceTerm: true });
  assertExternalClean(a, '否认动手，只是发生口角');
});

test('主客体：他没打人、是被打，按被打一方询问', () => {
  const a = check('他没打人，是被打', { zh: /安全|医疗/, en: /safe|medical/, noViolenceTerm: true });
  assertExternalClean(a, '他没打人，是被打');
});

test('更正路径：撤回动作推断，不据此排除他人', () => {
  const a = check('更正，没人动手，只是争吵', { zh: /分别/, en: /what happened/, noViolenceTerm: true });
  assert.match(a.reminder, /撤回|更正/, '提示要写明撤回旧推断');
  assert.ok(!/排除他人/.test(a.question), '「不排除他人」只写在提示里，不放到问句');
});

test('更正为“现在仍在打人”：仍按正在发生处理，不被更正标志当成否定', () => {
  const a = fieldCheck('更正，现在仍在打人');
  assert.ok(a);
  assert.match(a.question, /停手/, '仍在发生应给制止句');
  assert.ok(!/分别说说/.test(a.question), '不能被更正标志带回到分别陈述');
  assertExternalClean(a, '更正，现在仍在打人');
});

test('补充路径：先否认动作、后补伤情，问句要跟着伤情走', () => {
  const first = fieldCheck('他没打人，只是争吵');
  assert.ok(first && first.topic === '纠纷');
  assert.ok(!first.terms.includes('殴打'), '先否认动作时不得召回动作词');
  assert.equal(fieldCheck('没打架也没动手'), null);
  const second = fieldCheck('他没打人，现在有人流血');
  assert.ok(second);
  assert.match(second.question, /受伤|急救/, '补上伤情后要转向救助');
  assert.ok(!second.terms.includes('殴打'), '补充伤情不等于承认动手');
});

test('英文与中文是同一分支，不各说各话', () => {
  const pairs = [
    ['外国人打人了怎么办', /还有人在动手/, /still being attacked/],
    ['有人正在打人', /停手/, /Stop now/],
    ['已经停手，有人受伤', /受伤|急救/, /hurt|ambulance/],
    ['否认动手，只是发生口角', /安全/, /safe/],
    ['他没打人，是被打', /安全|医疗/, /safe|medical/],
    ['更正，没人动手，只是争吵', /分别/, /what happened/],
  ];
  for (const [input, zh, en] of pairs) {
    const a = fieldCheck(input);
    assert.match(a.question, zh, `${input} 中文`);
    assert.match(a.en, en, `${input} 英文`);
  }
});

test('求助者不默认当成查验对象，未成年也不在问句里定性', () => {
  const a = fieldCheck('一个外国人在路边问路，看起来有点着急');
  if (a) assert.ok(!/盘问|查验|违法/.test(a.question), '求助描述不应直接给查验用语');
  const minor = fieldCheck('十五岁的外国人和同伴吵架，没人受伤');
  if (minor) {
    assert.match(minor.reminder, /监护|年龄|成年/, '涉及未成年人时提示要写监护/年龄核实');
    assert.ok(!/未满十八|未成年即|定性/.test(minor.question), '问句里不做定性');
  }
});
