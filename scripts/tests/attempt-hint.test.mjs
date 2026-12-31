/* DeepStudy · 「用了提示」的写读往返（`lib/attempts.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   证据分级的最小闭环：前端说看过提示 → 作答历史与「上次结果」都带上 `用提示` →
   覆盖率据此把「答对」和「独立答对」分开 → 回访按未独立完成缩短间隔。

   这一份只管写读与幂等边界；覆盖率的口径在 core-coverage.test.mjs。 */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { attemptsVersion, readAttempts, writeAttempts } from '../../lib/attempts.ts';

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-hint-'));
  const subject = path.join(root, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'lessons', '0001-n1.md'), '# 矩阵乘法\n');
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\nslug: algebra\n');
  return root;
}

function write(root, answers, operationId) {
  return writeAttempts({
    workspace: root,
    subject: 'algebra',
    node: 'n1',
    questions: answers,
    // 第一次作答也要带基线版本：空串会被拒（挡覆盖别人的作答）
    expectedVersion: attemptsVersion({ workspace: root, subject: 'algebra', node: 'n1' }),
    operationId,
  });
}

function questionsOf(root) {
  return readAttempts({ workspace: root, subject: 'algebra', node: 'n1' }).data.题;
}

test('看过提示再作答：历史与上次结果都带「用提示」，且只写 true 不写 false', async () => {
  const root = await workspace();
  const result = write(root, { '矩阵乘法#0': { 选: 1, 对: true, 用提示: true } }, 'op-hint');
  assert.equal(result.ok, true);

  const entry = questionsOf(root)['矩阵乘法#0'];
  assert.equal(entry.上次结果.用提示, true);
  assert.equal(entry.上次结果.对, true);
  assert.equal(entry.作答历史.length, 1);
  assert.equal(entry.作答历史[0].用提示, true);
});

test('没用提示：不落这个键，旧形状不变', async () => {
  const root = await workspace();
  write(root, { '矩阵乘法#0': { 选: 0, 对: false } }, 'op-plain');

  const entry = questionsOf(root)['矩阵乘法#0'];
  assert.equal(Object.hasOwn(entry.上次结果, '用提示'), false);
  assert.equal(Object.hasOwn(entry.作答历史[0], '用提示'), false);
});

test('同一道题先看提示、后独立：上次结果回到「没看提示」，独立答对才成立', async () => {
  const root = await workspace();
  write(root, { '矩阵乘法#0': { 选: 1, 对: true, 用提示: true } }, 'op-1');
  write(root, { '矩阵乘法#0': { 选: 1, 对: true } }, 'op-2');

  const entry = questionsOf(root)['矩阵乘法#0'];
  assert.equal(entry.作答历史.length, 2);
  assert.equal(entry.作答历史[0].用提示, true);
  assert.equal(Object.hasOwn(entry.作答历史[1], '用提示'), false);
  assert.equal(Object.hasOwn(entry.上次结果, '用提示'), false, '上次结果跟最近一次走');
});
