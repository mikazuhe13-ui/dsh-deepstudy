/* FSRS 并行读侧（`lib/loop/fsrs.ts`）与迁移口径
   ────────────────────────────────────────────────────────────────────────────────
   这一层**不接管调度**：到期仍由 SM-2 计算，所以迁移的验收标准是"到期数差 0"。
   这里钉住的是 FSRS 自己的性质：目标间隔、评分方向、难度边界、迁移换算。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { FSRS_INITIAL, fromSm2, fsrsDueAt, intervalFor, retention, reviewFsrs } from '../../lib/loop/fsrs.ts';
import { replayFsrs } from '../../lib/loop/domain.ts';

test('FSRS：回忆概率随天数下降，目标 90% 对应的间隔与稳定度成正比', () => {
  assert.equal(Math.round(retention(10, 0) * 100), 100);
  assert.ok(retention(10, 90) < retention(10, 9), '越久越容易忘');
  assert.equal(intervalFor(10, 0.9), 10, 'S=10 天时，10 天后恰好 90%');
  assert.ok(intervalFor(20, 0.9) > intervalFor(10, 0.9));
  assert.ok(intervalFor(10, 0.95) < intervalFor(10, 0.9), '要求更高的留存 → 更短的间隔');
});

test('FSRS：记得则稳定度上升、难度下降；遗忘则稳定度打折、难度上升、遗忘次数+1', () => {
  const good = reviewFsrs({ s: 3, d: 5, reps: 0, lapses: 0 }, 'good', 3);
  assert.ok(good.s > 3); assert.ok(good.d < 5); assert.equal(good.reps, 1);
  const hard = reviewFsrs({ s: 3, d: 5, reps: 1, lapses: 0 }, 'hard', 3);
  assert.ok(hard.s > 3); assert.ok(hard.d > 5);
  const again = reviewFsrs({ s: 10, d: 5, reps: 3, lapses: 0 }, 'again', 10);
  assert.ok(again.s < 10); assert.ok(again.d > 5); assert.equal(again.lapses, 1);
  assert.ok(again.s >= 0.3, '稳定度有下限，不会被压到 0');
});

test('FSRS：难度与稳定度始终在边界内，连续遗忘也不会越界', () => {
  let state = { ...FSRS_INITIAL };
  for (let i = 0; i < 12; i += 1) state = reviewFsrs(state, 'again', 7);
  assert.equal(state.d, 10);
  assert.ok(state.s >= 0.3 && state.s <= 3650);
  let growing = { ...FSRS_INITIAL };
  for (let i = 0; i < 20; i += 1) growing = reviewFsrs(growing, 'good', 30);
  assert.ok(growing.d >= 1 && growing.s <= 3650);
});

test('FSRS：旧 SM-2 状态换算成初始稳定度与难度（错误率越高越难）', () => {
  assert.deepEqual(fromSm2({ intervalDays: 6, lapses: 0 }, 4), { s: 6, d: 2, reps: 0, lapses: 0 });
  const shaky = fromSm2({ intervalDays: 6, lapses: 3 }, 4);
  assert.ok(shaky.d > 2, '错过三次的题目难度更高');
  assert.equal(shaky.s, 6, '稳定度仍取上次的间隔');
  assert.equal(fromSm2(null).s, 1, '没复习过从 1 天起步');
});

test('FSRS 重放：带 fsrs 的事件直接用事件里的 s/d，不再二次增长', () => {
  const events = [
    { itemId: 'q1', at: '2026-12-01T00:00:00.000Z', correct: true, confidence: 'sure', kind: 'loop', fsrs: { s: 4, d: 4, rating: 'good' } },
  ];
  const state = replayFsrs(events);
  assert.equal(state.s, 4); assert.equal(state.d, 4);
  assert.equal(state.reps, 1);
  const legacy = replayFsrs([{ itemId: 'q1', at: '2026-12-01T00:00:00.000Z', correct: true, confidence: 'sure', kind: 'loop' }]);
  assert.ok(legacy.s > 1, '老事件按评分推进，不会停在初始值');
});

test('FSRS 到期时刻：等于 at 加上目标间隔', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const due = fsrsDueAt({ s: 4, d: 5, reps: 1, lapses: 0 }, at);
  assert.equal(Date.parse(due) - Date.parse(at), intervalFor(4) * 86400000);
});
