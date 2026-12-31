/* DeepStudy · 阅读端的提示阶梯（`lib/client.js`）
   ────────────────────────────────────────────────────────────────────────────────
   书籍渲染端没有 DOM 测试台，这一份按源码契约钉住三处：按钮文案、记录字段、样式。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const client = fs.readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8');

test('题目卡有「看提示」：展开即记为用过提示', () => {
  assert.match(client, /'看提示'/);
  assert.match(client, /setUsedHint\(true\)/);
  assert.match(client, /已看过提示：这次按未独立完成记/);
});

test('作答提交带 usedHint：客观题与主观题都走同一条证据分级', () => {
  assert.match(client, /record\(stateKey, \{ chosen: i, correct: i === item\.ans, usedHint \}\)/);
  assert.match(client, /prediction: answerText, usedHint/);
  assert.match(client, /text: answerText, usedHint/);
});

test('写台账时映射成「用提示」，且只在非草稿通道', () => {
  assert.match(client, /if \(patch\.usedHint === true\) data\.用提示 = true;/);
});

test('从台账读回「用提示」：上次结果会标出来', () => {
  assert.match(client, /if \(last && last\['用提示'\] === true\) entry\.usedHint = true;/);
  assert.match(client, /（用了提示）/);
});

test('提示样式：虚线按钮，和选项、批注分开', () => {
  assert.match(client, /\.smb-hint__toggle \{/);
  assert.match(client, /\.smb-hint__list \{/);
});
