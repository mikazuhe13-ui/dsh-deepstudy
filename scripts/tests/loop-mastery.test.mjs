/* 掌握等级与今日计划（`lib/loop/mastery.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   这两件事都是派生量：磁盘上没有"掌握度"字段，计划也不落盘。这里钉住两条契约：

     · 等级必须能被一条证据解释（reason 非空且稳定）；
     · 计划必须只反映真实待办：没有待办就没有计划，分钟数之和等于预计用时且不超过预算。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { LoopStore } from '../../lib/loop/store.ts';

import { buildTodayPlan, classifyError, masteryCounts, masteryLevel } from '../../lib/loop/mastery.ts';

const base = {
  tier: '未开始', reads: 0, answered: 0, correct: 0, independentCorrect: 0,
  variants: 0, variantCorrect: 0, recall: null, lastSuccessAt: null, lastFailureAt: null,
};

test('掌握等级：完全没有证据是 L0，且说明是 no-evidence', () => {
  const verdict = masteryLevel({ ...base });
  assert.equal(verdict.level, 0);
  assert.equal(verdict.reason, 'no-evidence');
});

test('掌握等级：只读过、只答错、进度在学习中都停在 L1', () => {
  assert.deepEqual(masteryLevel({ ...base, reads: 2 }), { level: 1, reason: 'read-only' });
  assert.deepEqual(masteryLevel({ ...base, answered: 2 }), { level: 1, reason: 'wrong-only' });
  assert.deepEqual(masteryLevel({ ...base, tier: '学习中' }), { level: 1, reason: 'in-progress' });
});

test('掌握等级：能复述或只有提示下的正确证据是 L2', () => {
  assert.deepEqual(masteryLevel({ ...base, recall: 'good' }), { level: 2, reason: 'recall' });
  assert.deepEqual(masteryLevel({ ...base, recall: 'hard' }), { level: 2, reason: 'recall' });
  assert.deepEqual(masteryLevel({ ...base, answered: 1, correct: 1 }), { level: 2, reason: 'hint-only' });
});

test('掌握等级：无提示正确且正确率过半才是 L3；正确率过低退回 L2', () => {
  assert.equal(masteryLevel({ ...base, answered: 2, correct: 1, independentCorrect: 1 }).level, 3);
  assert.equal(masteryLevel({ ...base, answered: 2, correct: 2, independentCorrect: 2 }).level, 3);
  const low = masteryLevel({ ...base, answered: 4, correct: 1, independentCorrect: 1 });
  assert.equal(low.level, 2, '1/4 的正确率不足以说明独立应用');
  assert.equal(low.reason, 'hint-only');
});

test('掌握等级：独立与变式必须来自同一次成功', () => {
  const mixed = { ...base, answered: 2, correct: 2, independentCorrect: 1, variants: 1, variantCorrect: 1 };
  assert.equal(masteryLevel(mixed).level, 3);
  const streak = { first: at(1), last: at(1), variant: true };
  assert.deepEqual(masteryLevel({ ...mixed, streak }), { level: 4, reason: 'variant-correct' });
});

test('稳定掌握：从未失败也能晋级，独立成功须跨七天并含变式', () => {
  const evidence = { ...base, answered: 2, correct: 2, independentCorrect: 2, variants: 1, variantCorrect: 1 };
  const grade = (day, variant) => masteryLevel({ ...evidence, streak: { first: at(1), last: at(day), variant } });
  assert.equal(grade(7, true).level, 4);
  assert.equal(grade(8, false).level, 3);
  assert.deepEqual(grade(8, true), { level: 5, reason: 'delayed-success' });
  assert.equal(masteryLevel({ ...evidence, lastFailureAt: at(1), lastSuccessAt: at(10) }).level, 3);
});

test('掌握等级：只有失败时刻、没有成功时刻时不会跳级', () => {
  const verdict = masteryLevel({ ...base, answered: 3, lastFailureAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(verdict.level, 1);
});

test('等级分布：L0–L5 六档齐全，非法值不计入', () => {
  assert.deepEqual(masteryCounts([0, 1, 3, 3, 5]), { L0: 1, L1: 1, L2: 0, L3: 2, L4: 0, L5: 1 });
  assert.deepEqual(masteryCounts([]), { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 });
});

test('今日计划：没有任何待办时返回空段，不编造任务', () => {
  const plan = buildTodayPlan({ dueNow: 0, dueSkills: 0, openItems: 0, hasNextLesson: false, weakCount: 0, hasMilestone: false });
  assert.equal(plan.segments.length, 0);
  assert.equal(plan.minutes, 45);
});

test('今日计划：顺序为 复习 → 新课 → 练习 → 项目 → 收尾，且分钟数之和等于预算', () => {
  const plan = buildTodayPlan({ dueNow: 5, dueSkills: 2, openItems: 3, hasNextLesson: true, weakCount: 2, hasMilestone: true, budget: 60 });
  assert.deepEqual(plan.segments.map(segment => segment.id), ['review', 'lesson', 'practice', 'project', 'summary']);
  assert.equal(plan.segments.reduce((sum, segment) => sum + segment.minutes, 0), 60);
  assert.equal(plan.minutes, 60);
  assert.equal(plan.segments[0].count, 5);
});

test('今日计划：只有新课也带一段收尾；预算被夹在 10–240 分钟', () => {
  const plan = buildTodayPlan({ dueNow: 0, dueSkills: 0, openItems: 0, hasNextLesson: true, weakCount: 0, hasMilestone: false });
  assert.deepEqual(plan.segments.map(segment => segment.id), ['lesson', 'summary']);
  assert.equal(plan.minutes, 45);
  assert.equal(buildTodayPlan({ dueNow: 1, dueSkills: 0, openItems: 0, hasNextLesson: false, weakCount: 0, hasMilestone: false, budget: 2 }).minutes, 10);
  assert.equal(buildTodayPlan({ dueNow: 1, dueSkills: 0, openItems: 0, hasNextLesson: false, weakCount: 0, hasMilestone: false, budget: 999 }).minutes, 240);
});

// ── 错误归因七类 ──────────────────────────────────────────────────────────────

const at = (day) => `2026-12-${String(day).padStart(2, '0')}T08:00:00.000Z`;
const wrong = (day, extra = {}) => ({ correct: false, at: at(day), ...extra });
const right = (day, extra = {}) => ({ correct: true, at: at(day), ...extra });

test('归因：没有错误证据时返回 null（不硬塞一个类型）', () => {
  assert.equal(classifyError({ recent: [] }), null);
  assert.equal(classifyError({ recent: [right(1), right(2)] }), null);
});

test('归因：交付物运行失败优先于一切（先排除环境问题）', () => {
  const verdict = classifyError({ recent: [wrong(1), wrong(2), wrong(3)], failedRun: true, weakPrereqs: 1 });
  assert.deepEqual(verdict, { kind: 'implementation', reason: 'run-failed', action: 'debug-in-lab' });
});

test('归因：前置有薄弱且最近答错 → 前置缺失；前置没问题时不下这个结论', () => {
  assert.deepEqual(classifyError({ recent: [wrong(1), wrong(2)], weakPrereqs: 2 }), { kind: 'prerequisite', reason: 'weak-prerequisite', action: 'open-prerequisite' });
  assert.equal(classifyError({ recent: [wrong(1), wrong(2)], weakPrereqs: 0 }), null);
  assert.equal(classifyError({ recent: [wrong(1), right(2)], weakPrereqs: 2 }), null, '最近一次答对就不是前置问题');
});

test('归因：重复错误或确信答错均不足以判断原因', () => {
  assert.equal(classifyError({ recent: [wrong(1), wrong(2), wrong(3)] }), null);
  assert.equal(classifyError({ recent: [right(1, { itemId: 'q' }), wrong(2, { itemId: 'q', confidence: 'sure' })] }).kind, 'relapse');
});

test('归因：复述想不起来 / 遗忘次数上升 → 记忆遗忘', () => {
  assert.deepEqual(classifyError({ recent: [wrong(1)], recall: 'again' }), { kind: 'forgetting', reason: 'recall-failed', action: 'shorten-interval' });
  assert.deepEqual(classifyError({ recent: [wrong(1)], lapses: 2 }), { kind: 'forgetting', reason: 'lapses-up', action: 'shorten-interval' });
});

test('归因：独立做对原题后，两道不同变式失败才提示迁移困难', () => {
  const variant = (day, itemId) => wrong(day, { source: 'variant', itemId });
  const check = (...recent) => classifyError({ recent });
  assert.equal(check(right(1), variant(2, 'a')), null);
  assert.equal(check(right(1), variant(2, 'a'), variant(3, 'a')).kind, 'repeated');
  assert.equal(check(right(1, { usedHint: true }), variant(2, 'a'), variant(3, 'b')), null);
  assert.equal(check(variant(3, 'a'), right(1), variant(2, 'b')).kind, 'transfer');
});

test('今日计划：单题无需填满预算，大题量只安排可完成的部分', () => {
  const plan = dueNow => buildTodayPlan({ dueNow, dueSkills: 1, openItems: 0, hasNextLesson: false, weakCount: 0, hasMilestone: false });
  assert.equal(plan(0).plannedMinutes, 0);
  assert.equal(plan(1).plannedMinutes, 4);
  assert.equal(plan(100).segments[0].count, 21);
  assert.equal(plan(100).plannedMinutes, 45);
});

test('今日计划：不同预算下所有任务组合总和正确', () => {
  for (const budget of [10, 15, 45, 60, 240]) for (let mask = 0; mask < 16; mask++) {
    const p = buildTodayPlan({ budget, dueNow: mask & 1, dueSkills: 0, openItems: mask & 2, weakCount: 0,
      hasNextLesson: Boolean(mask & 4), hasMilestone: Boolean(mask & 8) });
    assert.equal(p.plannedMinutes, p.segments.reduce((sum, s) => sum + s.minutes, 0));
    assert.ok(p.plannedMinutes <= budget);
  }
});

test('从事件聚合掌握度：提示、重试和失败不得拼成独立迁移或跨周证据', async () => {
  const subject = { slug: 'logic', nodes: [{ id: 'a', title: 'A', tier: '学习中' }] };
  const orig = { itemId: 'q', source: 'original' };
  const variant = { itemId: 'v', source: 'variant' };
  const store = new LoopStore({ workspace: process.cwd() });
  const grade = async (...effective) => {
    store.snapshot = async () => ({
      originals: [{ id: 'q', subject, nodeId: 'a', skillId: 's' }], subjects: [subject], effective,
      flags: new Map(), states: new Map(), byItem: new Map(), now: at(10),
      variants: new Map([['v', { set: { skillId: 's' } }]]),
      skills: new Map([['s', { id: 's', subject, nodeId: 'a' }]]), events: [], recall: new Map(),
    });
    return (await store.mastery()).subjects[0].nodes[0].level;
  };
  assert.equal(await grade(right(1, orig), right(8, { ...variant, usedHint: true })), 3);
  assert.equal(await grade(right(1, orig), right(8, { ...variant, retry: true })), 3);
  assert.equal(await grade(right(1, orig), right(8, variant)), 5);
  assert.equal(await grade(right(1, orig), wrong(2, variant), right(10, variant)), 4);
  assert.equal(await grade(right(1, variant), wrong(2, orig), right(10, orig)), 3);
});
