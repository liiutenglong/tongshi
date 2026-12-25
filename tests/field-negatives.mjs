// C2 反例回归：非冲突语境里的“打 / 停 / 被打”不能触发肢体冲突或制止伤害。
// 输出一行一例：问题 / 预期 / 实际 / 通过。断言失败即测试失败，不降低既有断言。
// 用法：node --test tests/field-negatives.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldCheck } from '../server/field.mjs';

const CONFLICT = /殴打|打架|斗殴|动手|推搡|撕扯|扭打|受伤|流血|制止|停手|被打|挨打/;

// 预期：不出现肢体冲突词、不出现“制止伤害”类处置句
const negatives = [
  '外国人正在打电话问路',
  '我还在打车',
  '正在打印证件',
  '护照被打开了',
  '谈话被打断了',
  '翻译已经停止了',
  '已经停止工作',
  '他在酒店已经停留了两天',
];

const positives = [
  ['还在打人', /停手/, '仍按正在发生'],
  ['没有人受伤，但还在打', /停手/, '否认伤情不等于已停手'],
];

const rows = [];
function record(input, expect, actual, pass) {
  rows.push({ input, expect, actual, pass });
}

test('反例：非冲突语境的「打 / 停 / 被打」不触发冲突', () => {
  for (const input of negatives) {
    const a = fieldCheck(input);
    const text = a ? `${a.topic}|${a.question}|${a.en}|${a.terms.join('/')}` : '(无核实卡)';
    const conflict = a ? CONFLICT.test(`${a.question}${a.en}${a.terms.join('')}`) : false;
    record(input, '不出现肢体冲突/制止伤害', text, !conflict);
    assert.equal(conflict, false, `${input}：不应出现肢体冲突或制止伤害，实际＝${text}`);
  }
});

test('正例：真实冲突语境仍要区分正在发生与否认伤情', () => {
  for (const [input, zh, why] of positives) {
    const a = fieldCheck(input);
    const text = a ? `${a.question}|${a.en}` : '(无核实卡)';
    const pass = Boolean(a && zh.test(a.question));
    record(input, `中文匹配 ${zh}（${why}）`, text, pass);
    assert.ok(a, `${input}：应给出核实卡`);
    assert.match(a.question, zh, `${input}：${why}`);
  }
});

test('汇总表（问题 / 预期 / 实际 / 通过）', () => {
  const lines = rows.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.input}  | 预期: ${r.expect}  | 实际: ${r.actual}`);
  console.log('\n' + lines.join('\n'));
  assert.ok(rows.every((r) => r.pass), '汇总表里有 FAIL 项');
});
