import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DAY, INITIAL_STATE, MIN, schedule, replay, risk, forecast, activity, dayKey, dayDistance, validZone, validatePractice, practiceComplete, recallSchedule, interleaveBySkill } from '../../lib/loop/domain.ts';
import { LoopStore, LoopError } from '../../lib/loop/store.ts';
import { loopToolDefinitions } from '../../lib/loop/tools.ts';

const T0 = '2026-12-14T12:00:00.000Z';
const op = () => randomUUID();
const clone = (x) => structuredClone(x);

test('domain: 确定答对先拉长，再错回到 10 分钟；失败后 ease 下降且可恢复', () => {
  const a = schedule(INITIAL_STATE, true, 'sure', T0);
  assert.equal(a.grade, 'good'); assert.equal(a.state.reps, 1); assert.equal(a.state.intervalDays, 3); assert.equal(a.state.ease, 2.55);
  assert.equal(Date.parse(a.dueAt) - Date.parse(T0), 3 * 86400000);
  const b = schedule(clone({ ...a.state, dueAt: null }), false, 'sure', a.dueAt);
  assert.equal(b.grade, 'again'); assert.equal(b.state.reps, 0); assert.equal(b.state.intervalDays, 0); assert.equal(b.state.ease, 2.35);
  assert.equal(b.state.lapses, 1); assert.equal(Date.parse(b.dueAt) - Date.parse(a.dueAt), 600000);
  const c = schedule({ ...b.state, dueAt: null }, true, 'sure', b.dueAt);
  assert.equal(c.state.reps, 1); assert.equal(c.state.intervalDays, 3); assert.equal(c.state.ease, 2.4);
});

test('domain: 有点犹豫答对按困难档，间隔短于确定答对；后续间隔有上限', () => {
  const hard = schedule(INITIAL_STATE, true, 'unsure', T0);
  const good = schedule(INITIAL_STATE, true, 'sure', T0);
  assert.equal(hard.grade, 'hard'); assert.equal(hard.state.intervalDays, 1); assert.equal(good.state.intervalDays, 3);
  let state = { ...good.state };
  let now = Date.parse(good.dueAt);
  for (let i = 0; i < 60; i++) { const r = schedule(state, true, 'sure', now); assert.ok(r.state.intervalDays >= 1 && r.state.intervalDays <= 365); assert.ok(r.state.ease <= 2.8); state = r.state; now = Date.parse(r.dueAt); }
});

test('domain: 交错按技能轮流取，相邻两题不同技能；单技能不算交错', () => {
  const entries = [
    { id: 'a1', skill: 'A' }, { id: 'a2', skill: 'A' }, { id: 'a3', skill: 'A' },
    { id: 'b1', skill: 'B' }, { id: 'b2', skill: 'B' },
    { id: 'c1', skill: 'C' },
  ];
  assert.deepEqual(interleaveBySkill(entries, 4), ['a1', 'b1', 'c1', 'a2']);
  assert.deepEqual(interleaveBySkill(entries.slice(0, 3), 3), [], '只有一个技能就没有「交错」可言');
  assert.deepEqual(interleaveBySkill(entries, 2), ['a1', 'b1']);
  assert.deepEqual(interleaveBySkill(entries, 0), []);
  assert.deepEqual(interleaveBySkill([], 5), []);
});

test('store: 混合复习把到期项跨技能混排，先判方法（methodPrompt）', async () => {
  const f = await fixture(); const s = await f.store.snapshot();
  for (const o of s.originals) {
    await f.store.answer({ operationId: op(), itemId: o.id, itemVersion: o.fingerprint, choice: o.correctIndex, confidence: 'sure', sessionId: 's1' });
  }
  f.set('2026-12-17T12:00:00.000Z');
  const mixed = await f.store.session('mixed', 8);
  assert.equal(mixed.mode, 'mixed');
  assert.equal(mixed.methodPrompt, true);
  assert.ok(mixed.items.length >= 2 && mixed.items.length <= 8);
  assert.ok(new Set(mixed.items.map(i => i.skillId)).size >= 2);
  assert.notEqual(mixed.items[0].skillId, mixed.items[1].skillId, '前两题应来自不同技能');
  assert.ok(mixed.items.every(i => !('correctIndex' in i)));
  await assert.rejects(() => f.store.session('mixed', 9), /limit/);
});

test('store: 只有一个技能到期时拒绝混合复习，不退回成普通回访', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const one = s.originals[0];
  await f.store.answer({ operationId: op(), itemId: one.id, itemVersion: one.fingerprint, choice: one.correctIndex, confidence: 'sure', sessionId: 's1' });
  f.set('2026-12-17T12:00:00.000Z');
  await assert.rejects(() => f.store.session('mixed'), (e) => e instanceof LoopError && e.code === 'mixed-not-ready');
  const overview = await f.store.overview('Asia/Shanghai');
  assert.equal(overview.today.dueSkills, 1, '今日视图要能告诉界面还不够交错');
});

test('domain: replay 不修改输入并按时间重放', () => {
  const es = [{ itemId: 'x', at: T0, correct: true, confidence: 'sure', kind: 'loop' }, { itemId: 'x', at: '2026-12-18T12:00:00.000Z', correct: false, confidence: 'unsure', kind: 'loop' }];
  const before = clone(es); const state = replay([...es].reverse());
  assert.deepEqual(es, before); assert.equal(state.lapses, 1); assert.equal(state.reps, 0);
});

test('domain: 风险=近因加权的错误比例，犹豫半错，久远证据衰减，样本不足不武断', () => {
  assert.equal(risk([], T0).level, 'insufficient');
  const wrong = risk([{ itemId: 'a', at: T0, correct: false, confidence: 'sure', kind: 'loop' }], T0);
  assert.equal(wrong.W, 1); assert.equal(wrong.R, 0.6667); assert.equal(wrong.level, 'high');
  const unsure = risk([{ itemId: 'a', at: T0, correct: true, confidence: 'unsure', kind: 'loop' }], T0);
  assert.equal(unsure.R, 0.5); assert.equal(unsure.level, 'consolidate');
  const old = risk([{ itemId: 'a', at: T0, correct: false, confidence: 'sure', kind: 'loop' }], new Date(Date.parse(T0) + 28 * 86400000));
  assert.ok(old.W < 0.3); assert.equal(old.level, 'insufficient');
});

test('domain: 时区日历、预测把逾期并入今天，近 14 天活动归入正确列', () => {
  assert.equal(validZone('Asia/Shanghai'), 'Asia/Shanghai'); assert.throws(() => validZone('Mars/Olympus')); assert.throws(() => validZone('__proto__'));
  assert.equal(dayKey('2026-12-14T17:00:00Z', 'Asia/Shanghai'), '2026-12-15');
  assert.equal(dayDistance('2026-12-14T23:30:00Z', '2026-12-15T00:30:00Z', 'UTC'), 1);
  const f = forecast([{ active: true, dueAt: '2026-12-01T00:00:00Z' }, { active: true, dueAt: T0 }, { active: true, dueAt: '2026-12-16T12:00:00Z' }, { active: false, dueAt: T0 }, { active: true, dueAt: null }], T0, 'UTC');
  assert.deepEqual(f, [2, 0, 1, 0, 0, 0, 0]);
  const acts = activity([{ itemId: 'x', at: T0, correct: true, confidence: 'sure', kind: 'loop' }, { itemId: 'y', at: '2026-12-01T00:00:00Z', correct: false, confidence: 'sure', kind: 'loop' }, { itemId: 'z', at: '2026-12-12T10:00:00Z', correct: true, confidence: 'sure', kind: 'loop' }], T0, 'UTC');
  assert.equal(acts.length, 14); assert.equal(acts[13], 1); assert.equal(acts[11], 1); assert.equal(acts[0], 1); assert.equal(acts.reduce((a, b) => a + b, 0), 3);
});

test('domain: 变式校验拒绝同质、复读、重复选项与非法键，接受至少两种角度', () => {
  const valid = {
    items: [
      { angle: 'new-context', question: '新情境下哪个结论成立？', options: ['甲结论', '乙结论', '丙结论', '丁结论'], correctIndex: 0, explanation: '甲结论由定义直接推出。' },
      { angle: 'reverse', question: '若结论不成立，可推出什么？', options: ['戊', '己', '庚', '辛'], correctIndex: 2, explanation: '取逆否命题即可判断。' },
    ], originalQuestions: ['原题：求矩阵乘积'], existingQuestions: [],
  };
  assert.equal(validatePractice(valid).ok, true);
  assert.equal(validatePractice({ ...valid, items: [valid.items[0]] }).ok, false);
  assert.equal(validatePractice({ ...valid, items: valid.items.map(it => ({ ...it, angle: 'reverse' })) }).ok, false);
  assert.equal(validatePractice({ ...valid, originalQuestions: [valid.items[0].question] }).ok, false);
  assert.equal(validatePractice({ ...valid, items: [{ ...valid.items[0], options: ['同', '同', '异', '另'] }, valid.items[1]] }).ok, false);
  assert.equal(validatePractice({ ...valid, items: [{ ...valid.items[0], correctIndex: 4 }, valid.items[1]] }).ok, false);
  assert.equal(validatePractice({ ...valid, items: [{ ...valid.items[0], options: [] }, valid.items[1]] }).ok, false);
  assert.equal(practiceComplete(0, 0), true); assert.equal(practiceComplete(3, 2), false);
});

test('domain: 专项判断题仅接受成对选项与单个有效索引，工具拒绝 51 题', async () => {
  const check = (options, correctIndex) => validatePractice({ originalQuestions: [], existingQuestions: [], items: [
    { ...goodVariant('reverse', '矩阵乘法满足交换律。'), options, correctIndex }, goodVariant('new-context', '如何判定矩阵能否相乘？', 3),
  ] }).ok;
  for (const options of [['正确', '错误'], ['对', '错'], ['True', 'False']]) {
    for (const index of [0, 1]) assert.equal(check(options, index), true);
    for (const index of [-1, 2, 0.5, true, [1]]) assert.equal(check(options, index), false);
  }
  for (const options of [['甲', '乙'], ['对', '错误'], ['对', '对'], ['对', '错', '未知']]) assert.equal(check(options, 0), false);
  const validate = loopToolDefinitions().find(t => t.name === 'deepstudy_practice_validate');
  const items = Array.from({ length: 51 }, (_, i) => goodVariant(i % 2 ? 'reverse' : 'new-context', `情境 ${i}`));
  assert.equal((await validate.execute({ items })).code, 'practice-invalid');
  assert.equal((await validate.execute({ items: items.slice(1) })).count, 50);
});

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-core-'));
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 已学完\n  - id: n2\n    title: 向量空间\n    status: 已学完\n  - id: n3\n    title: 特征值\n    status: 未开始\n');
  const quiz1 = {
    '矩阵乘法的维度': [
      { kind: '客观题', q: 'A 为 2×3，B 为 3×4，AB 的维度？', opts: ['2×3', '2×4', '3×3', '3×4'], ans: 1, why: '内维同为 3，外维为 2×4。' },
      { kind: '客观题', q: 'A 为 2×3，B 为 4×3，AB 是否有定义？', opts: ['有，2×3', '有，4×3', '没有定义', '无法确定'], ans: 2, why: '需要 A 的列数等于 B 的行数。', 提示: ['先把两个矩阵的维度写出来', '内维必须相同'], 卡片: true },
    ],
    '结合律': [{ kind: '客观题', q: '矩阵乘法满足下列哪条性质？', opts: ['交换律', '结合律', '消去律', '幂等律'], ans: 1, why: '(AB)C=A(BC) 在维度匹配时成立。' }],
  };
  const quiz2 = { '维数公式': [{ kind: '客观题', q: 'dim(U+V) 等于？', opts: ['dim U + dim V', 'dim U + dim V - dim(U∩V)', 'dim(U∩V)', 'dim U × dim V'], ans: 1, why: '由维数公式直接得到。' }] };
  await fs.writeFile(path.join(subject, 'lessons', '01-n1.quiz.json'), JSON.stringify(quiz1));
  await fs.writeFile(path.join(subject, 'lessons', '02-n2.quiz.json'), JSON.stringify(quiz2));
  let now = new Date(T0);
  const store = new LoopStore({ workspace: dir, now: () => new Date(now), id: randomUUID });
  return { dir, store, tick: (ms) => { now = new Date(now.getTime() + ms); }, set: (iso) => { now = new Date(iso); } };
}
const goodVariant = (angle, stem, answer = 0) => ({ angle, question: stem, options: ['甲选项', '乙选项', '丙选项', '丁选项'], correctIndex: answer, explanation: '依据矩阵乘法的维度匹配与结合律。', errorHint: '下次先检查内维。' });

test('store: 只读确认原题与已学内容；损坏题库产生警告而非崩溃', async () => {
  const f = await fixture(); await fs.writeFile(path.join(f.dir, '.learning', 'subjects', 'algebra', 'lessons', '03-bad.quiz.json'), '{oops');
  const o = await f.store.overview('Asia/Shanghai'); const s = await f.store.snapshot();
  assert.equal(s.originals.length, 4); assert.equal(s.skills.size, 3); assert.equal(o.timezone, 'Asia/Shanghai'); assert.ok(o.warnings.length >= 1);
  assert.equal(o.onboarding.availableCount, 4); assert.equal(o.weakSkills.length, 3); assert.ok(o.weakSkills.every(x => x.level === 'insufficient'));
  const check = await f.store.session('check', 2); assert.equal(check.items.length, 2); assert.equal(check.mode, 'check'); assert.ok(check.items.every(i => !('correctIndex' in i)));
  await assert.rejects(() => f.store.session('due', 21), /limit/); await assert.rejects(() => f.store.session('wat', 1), (e) => e instanceof LoopError && e.code === 'invalid-mode');
});

test('store: 新题首次入环，确定答对 3 天后才回访；犹豫答对排到 3 天后困难档，错误 10 分钟后再来', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const orig = s.originals[0];
  assert.equal((await f.store.session('due')).items.length, 0);
  const first = await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 's1' });
  assert.equal(first.correct, true); assert.equal(first.wasNew, true); assert.equal(first.grade, 'good'); assert.equal(first.item.intervalDays, 3); assert.match(first.dueAt, /^2026-12-17T12:00:00/);
  assert.equal((await f.store.session('due')).items.length, 0);
  await assert.rejects(() => f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: 0, confidence: 'sure', sessionId: 's1' }), (e) => e instanceof LoopError && e.code === 'not-due');
  f.set('2026-12-17T12:00:00.000Z'); const due = await f.store.session('due'); assert.equal(due.items[0].itemId, orig.id); assert.ok(!('correctIndex' in due.items[0])); assert.equal(due.items[0].schedule.reps, 1);
  const hard = await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'unsure', sessionId: 's2' });
  assert.equal(hard.grade, 'hard'); assert.equal(hard.item.reps, 2); assert.equal(hard.item.intervalDays, 3); assert.ok(Date.parse(hard.dueAt) > Date.parse('2026-12-17T12:00:00.000Z'));
  f.set(hard.dueAt); const wrong = await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'sure', sessionId: 's3' });
  assert.equal(wrong.correct, false); assert.equal(wrong.grade, 'again'); assert.equal(wrong.item.lapses, 1); assert.equal(Date.parse(wrong.dueAt) - Date.parse(hard.dueAt), 600000);
  assert.equal(wrong.correctChoice, orig.correctIndex); assert.ok(wrong.explanation.length > 0);
  assert.equal((await f.store.session('due')).items.some(i => i.itemId === orig.id), false);
  f.tick(600000); assert.equal((await f.store.session('due')).items.some(i => i.itemId === orig.id), true);
});

test('store: 答错后 10 分钟内可以立即重做，但重做只留事件、不算新证据', async () => {
  const f = await fixture(); const s = await f.store.snapshot();
  const orig = s.originals.find(o => o.nodeId === 'n2') || s.originals[0];
  const wrong = await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'sure', sessionId: 'r1' });
  assert.equal(wrong.correct, false); assert.equal(wrong.canRetry, true); assert.equal(wrong.retry, false);
  assert.equal(Date.parse(wrong.dueAt) - Date.parse(T0), 10 * MIN, '答错仍按十分钟排回访');
  const fix = await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 'r1' });
  assert.equal(fix.correct, true); assert.equal(fix.retry, true, '这一条标成重做');
  assert.ok(Date.parse(fix.dueAt) - Date.parse(T0) > 10 * MIN, '重做后回到正常回访节奏，不再卡在十分钟');
  const ev = (await f.store.snapshot()).events.filter(e => e.type === 'review.answer' && e.itemId === orig.id);
  assert.equal(ev.length, 2); assert.equal(ev[0].retry, undefined); assert.equal(ev[1].retry, true);
  const node = (await f.store.mastery('algebra')).subjects[0].nodes.find(n => n.nodeId === orig.nodeId);
  assert.equal(node.answered, 1, '重做不增加作答证据');
  assert.equal(node.correct, 0); assert.equal(node.independent, 0, '重做答对也不算独立完成');
  // 窗口之外回到正常节奏：十分钟后本来就是到期项，这次作答不再标重做
  const other = s.originals.find(o => o.id !== orig.id);
  await f.store.answer({ operationId: op(), itemId: other.id, itemVersion: other.fingerprint, choice: (other.correctIndex + 1) % 4, confidence: 'sure', sessionId: 'r2' });
  f.tick(11 * MIN);
  const normal = await f.store.answer({ operationId: op(), itemId: other.id, itemVersion: other.fingerprint, choice: other.correctIndex, confidence: 'sure', sessionId: 'r2' });
  assert.equal(normal.retry, false, '过了十分钟就是普通作答');
  const otherNode = (await f.store.mastery('algebra')).subjects[0].nodes.find(n => n.nodeId === other.nodeId);
  assert.equal(otherNode.correct, 1, '普通作对照常计入证据');
});

test('store: 提示随题下发；用了提示仍判对，但按犹豫档回访且不算独立掌握', async () => {
  const f = await fixture(); const s = await f.store.snapshot();
  const hinted = s.originals.find(o => o.hints.length);
  assert.ok(hinted, '题库里的 提示 应被读出');
  const sess = await f.store.session('check', 4);
  const item = sess.items.find(i => i.itemId === hinted.id);
  assert.deepEqual(item.hint, ['先把两个矩阵的维度写出来', '内维必须相同']);
  assert.deepEqual(sess.items.find(i => i.itemId !== hinted.id).hint, [], '没有提示的题下发空数组，不是 undefined');
  const res = await f.store.answer({ operationId: op(), itemId: hinted.id, itemVersion: hinted.fingerprint, choice: hinted.correctIndex, confidence: 'sure', usedHint: true, sessionId: 'hint' });
  assert.equal(res.correct, true); assert.equal(res.usedHint, true);
  assert.equal(res.grade, 'hard', '用了提示 → 按犹豫档，缩短回访间隔');
  const ev = (await f.store.snapshot()).events.find(e => e.itemId === hinted.id);
  assert.equal(ev.usedHint, true);
  const ov = await f.store.overview('Asia/Shanghai');
  const counts = ov.mastery.find(m => m.slug === 'algebra').counts;
  assert.equal(counts.L3, 0, '提示下的正确不能算 L3');
  assert.equal(counts.L2, 1);
});

test('store: 阅读留痕每天每节只记一条，读过未开始的一节就升到 L1', async () => {
  const f = await fixture();
  let ov = await f.store.overview('Asia/Shanghai');
  let counts = ov.mastery.find(m => m.slug === 'algebra').counts;
  assert.equal(counts.L0, 1, '未开始的节点在没读过之前是 L0');
  const first = await f.store.lessonRead({ subjectSlug: 'algebra', nodeId: 'n3', activeMs: 45000 });
  assert.equal(first.recorded, true);
  const again = await f.store.lessonRead({ subjectSlug: 'algebra', nodeId: 'n3', activeMs: 90000 });
  assert.equal(again.recorded, false, '同一天重复阅读不再记一条');
  const events = (await f.store.snapshot()).events.filter(e => e.type === 'lesson.read');
  assert.equal(events.length, 1); assert.equal(events[0].activeMs, 45000);
  ov = await f.store.overview('Asia/Shanghai');
  counts = ov.mastery.find(m => m.slug === 'algebra').counts;
  assert.equal(counts.L0, 0); assert.equal(counts.L1, 3, '读过就是 L1，但不会因为读过变成 L2');
  f.tick(86400000);
  assert.equal((await f.store.lessonRead({ subjectSlug: 'algebra', nodeId: 'n3', activeMs: 30000 })).recorded, true, '第二天可以再留一条');
  await assert.rejects(() => f.store.lessonRead({ subjectSlug: 'algebra', nodeId: 'n404' }), (e) => e.code === 'node-not-found');
  await assert.rejects(() => f.store.lessonRead({ nodeId: 'n3' }), (e) => e.code === 'invalid-target');
});

test('store: mastery 报告逐节点给等级与理由，可按科目过滤', async () => {
  const f = await fixture();
  await f.store.lessonRead({ subjectSlug: 'algebra', nodeId: 'n3', activeMs: 40000 });
  const report = await f.store.mastery('algebra');
  assert.equal(report.subjects.length, 1);
  const nodes = report.subjects[0].nodes;
  const read = nodes.find(n => n.nodeId === 'n3');
  assert.deepEqual({ level: read.level, reason: read.reason }, { level: 1, reason: 'read-only' });
  const untouched = nodes.find(n => n.nodeId === 'n1');
  assert.equal(untouched.level, 1, '进度已学完但没有作答证据，仍然是 L1');
  assert.equal(nodes.find(n => n.nodeId === 'n2').level, 1);
  assert.equal(report.subjects[0].counts.L0, 0);
  assert.equal((await f.store.mastery('nope')).subjects.length, 0);
  assert.ok((await f.store.mastery()).subjects.length >= 1);
});

test('store: 学习结算按窗口聚合事件；窗口里没事件就返回零，不编造', async () => {
  const f = await fixture();
  const empty = await f.store.sessionSummary({ from: '2026-12-20T00:00:00.000Z', to: '2026-12-20T01:00:00.000Z' });
  assert.equal(empty.events, 0); assert.equal(empty.minutes, 0);
  assert.deepEqual(empty.mastered, []); assert.deepEqual(empty.weak, []);
  const s = await f.store.snapshot(); const o = s.originals[0];
  await f.store.answer({ operationId: op(), itemId: o.id, itemVersion: o.fingerprint, choice: o.correctIndex, confidence: 'sure', sessionId: 's1' });
  const sum = await f.store.sessionSummary({});
  assert.equal(sum.events, 1);
  assert.ok(sum.minutes >= 1);
  assert.equal(sum.newNodes, 1);
  assert.equal(sum.mastered.length, 1);
  assert.equal(sum.mastered[0].nodeId, o.nodeId);
  assert.ok(sum.next && sum.next.nodeId, '结算末尾要给出下一节');
});

test('store: 错题本按节点归拢答错证据并给出错误类型，全对时为空', async () => {
  const f = await fixture();
  const s = await f.store.snapshot(); const o = s.originals[0];
  assert.equal((await f.store.mistakes()).total, 0, '还没答错就没有错题');
  const wrongChoice = (o.correctIndex + 1) % o.options.length;
  await f.store.answer({ operationId: op(), itemId: o.id, itemVersion: o.fingerprint, choice: wrongChoice, confidence: 'sure', sessionId: 'm1' });
  const book = await f.store.mistakes();
  assert.equal(book.total, 1);
  const group = book.groups[0];
  assert.equal(group.nodeId, o.nodeId);
  assert.equal(group.count, 1, 'count 是这一组里的错题道数');
  assert.equal(group.wrongs, 1, 'wrongs 是这一组总共错了几次');
  assert.equal(group.kind, 'unknown');
  assert.equal(group.items.length, 1);
  assert.equal(group.items[0].itemId, o.id);
  assert.ok(group.lastQuestion, '要带上最近一次错题题干');
  assert.equal(group.lastAt.length > 0, true);
});

test('store: 同一节点按「节点 × 错误类型」分开——曾对后错与连续答错各成一条', async () => {
  const f = await fixture();
  const s = await f.store.snapshot();
  const relapseItem = s.originals.find(o => o.question.includes('2×3，B 为 3×4'));
  const repeatedItem = s.originals.find(o => o.question.includes('4×3'));
  assert.ok(relapseItem && repeatedItem && relapseItem.nodeId === repeatedItem.nodeId, '两道题要落在同一个节点');
  // 曾对后错：先答对，隔天确定地答错（同题答对过 + 这次很确定）
  const first = await f.store.answer({ operationId: op(), itemId: relapseItem.id, itemVersion: relapseItem.fingerprint, choice: relapseItem.correctIndex, confidence: 'sure', sessionId: 'k1' });
  f.set(first.dueAt);
  await f.store.answer({ operationId: op(), itemId: relapseItem.id, itemVersion: relapseItem.fingerprint, choice: (relapseItem.correctIndex + 1) % 4, confidence: 'sure', sessionId: 'k1' });
  // 连续答错：同一道题连着错两次
  const b1 = await f.store.answer({ operationId: op(), itemId: repeatedItem.id, itemVersion: repeatedItem.fingerprint, choice: (repeatedItem.correctIndex + 1) % 4, confidence: 'sure', sessionId: 'k2' });
  // 越过十分钟重做窗口再错一次：这才是「又错一遍」，不是当场重做
  f.set(new Date(Date.parse(b1.dueAt) + 60_000).toISOString());
  await f.store.answer({ operationId: op(), itemId: repeatedItem.id, itemVersion: repeatedItem.fingerprint, choice: (repeatedItem.correctIndex + 2) % 4, confidence: 'sure', sessionId: 'k2' });
  const book = await f.store.mistakes();
  const same = book.groups.filter(g => g.nodeId === relapseItem.nodeId);
  assert.equal(same.length, 2, '同一节点不再合并成一条，类型也不能只看最近一轮');
  const relapse = same.find(g => g.kind === 'relapse');
  const repeated = same.find(g => g.kind === 'repeated');
  assert.ok(relapse && repeated, `期望 relapse + repeated，实得 ${same.map(g => g.kind).join('/')}`);
  assert.equal(relapse.count, 1); assert.equal(relapse.wrongs, 1);
  assert.equal(relapse.items[0].itemId, relapseItem.id);
  assert.ok(relapse.lastQuestion.includes('维度'), '这一组要带自己那道题的题干');
  assert.equal(repeated.count, 1); assert.equal(repeated.wrongs, 2, '这道题错了两次');
  assert.equal(repeated.lastQuestion, repeatedItem.question);
  assert.ok(repeated.reason && repeated.action, '每组都带下一步');
});

test('store: 变式都没做对、原题答对过 → 归为无法迁移，不是概念不清', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const orig = s.originals[0];
  await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 't0' });
  const draft = [goodVariant('new-context', '将矩阵换为旋转矩阵，维度规则如何应用？', 2), goodVariant('reverse', '已知 AB 无定义，下列哪个内维关系必然成立？', 1)];
  const pub = await f.store.publish({ skillId: orig.skillId, rationale: '矩阵维度题已经会做；用旋转矩阵换情境，再用逆否判断检查边界。', sourceQuestionIds: [orig.id], items: draft });
  const ses = await f.store.session('set', 6, pub.setId);
  const published = await f.store.snapshot();
  for (const item of ses.items) {
    const rec = published.variants.get(item.itemId).item;
    await f.store.answer({ operationId: op(), itemId: item.itemId, itemVersion: item.itemVersion, choice: (rec.correctIndex + 1) % 4, confidence: 'unsure', sessionId: ses.sessionId });
  }
  const book = await f.store.mistakes();
  const group = book.groups.find(g => g.kind === 'transfer');
  assert.ok(group, `期望 transfer，实得 ${book.groups.map(g => g.kind).join('/')}`);
  assert.equal(group.nodeId, orig.nodeId);
  assert.equal(group.count, 2, '两道变式合成一组');
  assert.equal(group.wrongs, 2);
  assert.equal(group.action, 'new-context');
  assert.ok(book.groups.every(g => g.nodeId !== orig.nodeId || g.kind === 'transfer'), '原题没错，这一节不该出现别的归因');
});

test('store: 闪卡就是被标记的客观题，随题下发 card，不改指纹也不单独排队', async () => {
  const f = await fixture();
  const s = await f.store.snapshot();
  const cards = s.originals.filter(o => o.card);
  assert.equal(cards.length, 1, '题库里 卡片:true 的那道被认出来');
  const plain = s.originals.find(o => !o.card);
  const sess = await f.store.session('check', 8);
  assert.equal(sess.items.find(i => i.itemId === cards[0].id).card, true);
  assert.equal(sess.items.find(i => i.itemId === plain.id).card, false);
  assert.equal(typeof cards[0].fingerprint, 'string');
});

test('store: 作答事件并行写入 fsrs，到期仍按 SM-2 计算（迁移前后到期数差 0）', async () => {
  const f = await fixture();
  const s = await f.store.snapshot(); const o = s.originals[0];
  const before = (await f.store.overview('Asia/Shanghai')).today;
  await f.store.answer({ operationId: op(), itemId: o.id, itemVersion: o.fingerprint, choice: o.correctIndex, confidence: 'sure', sessionId: 'f1' });
  const ev = (await f.store.snapshot()).events.find(e => e.type === 'review.answer' && e.itemId === o.id);
  assert.ok(ev.fsrs, '事件里要带 fsrs');
  assert.ok(ev.fsrs.s > 0);
  assert.ok(ev.fsrs.d >= 1 && ev.fsrs.d <= 10);
  assert.equal(ev.fsrs.rating, ev.grade);
  const state = (await f.store.snapshot()).states.get(o.id);
  assert.ok(Date.parse(state.dueAt) - Date.parse(ev.at) >= 86400000, 'SM-2 仍把它排到几天后');
  const after = (await f.store.overview('Asia/Shanghai')).today;
  assert.equal(after.dueNow, before.dueNow, '到期数不变：FSRS 这一轮不接管调度');
});

test('store: 到期记忆卡只数卡片题，普通题到期不影响这个数', async () => {
  const f = await fixture();
  const s = await f.store.snapshot();
  const card = s.originals.find(o => o.card);
  const plain = s.originals.find(o => !o.card);
  const wrongOf = item => (item.correctIndex + 1) % item.options.length;
  await f.store.answer({ operationId: op(), itemId: card.id, itemVersion: card.fingerprint, choice: wrongOf(card), confidence: 'unsure', sessionId: 'c1' });
  f.tick(11 * 60000);
  let ov = await f.store.overview('Asia/Shanghai');
  assert.ok(ov.today.dueNow >= 1);
  assert.equal(ov.today.dueCards, 1, '到期项里有一张记忆卡');
  await f.store.answer({ operationId: op(), itemId: plain.id, itemVersion: plain.fingerprint, choice: wrongOf(plain), confidence: 'unsure', sessionId: 'c1' });
  f.tick(11 * 60000);
  ov = await f.store.overview('Asia/Shanghai');
  assert.ok(ov.today.dueNow >= 2);
  assert.equal(ov.today.dueCards, 1, '普通题到期不增加卡片数');
});

test('store: 幂等重放同回执且不重复计分，同键异参 409，原题变更 409，无有效证据拒绝出题', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const orig = s.originals[0]; const id = op();
  const a = await f.store.answer({ operationId: id, itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 's' });
  const count = (await f.store.snapshot()).events.length;
  const b = await f.store.answer({ operationId: id, itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 's' });
  assert.deepEqual(a, b); assert.equal((await f.store.snapshot()).events.length, count);
  await assert.rejects(() => f.store.answer({ operationId: id, itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'sure', sessionId: 's' }), (e) => e instanceof LoopError && e.code === 'idempotency-conflict' && e.status === 409);
  await assert.rejects(() => f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: 'deadbeef', choice: 0, confidence: 'sure', sessionId: 's' }), (e) => e.code === 'source-changed');
  await assert.rejects(() => f.store.answer({ operationId: 'short', itemId: orig.id, itemVersion: orig.fingerprint, choice: 0, confidence: 'sure' }), (e) => e.code === 'invalid-operation');
  await assert.rejects(() => f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: 9, confidence: 'sure' }), (e) => e.code === 'invalid-choice');
  await assert.rejects(() => f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: 0, confidence: 'maybe' }), (e) => e.code === 'invalid-confidence');
  const untouched = s.originals.find(o => o.skillId !== orig.skillId);
  await assert.rejects(() => f.store.publish({ skillId: untouched.skillId, rationale: '还没有作答证据，不应出题', sourceQuestionIds: [untouched.id], items: [goodVariant('new-context', '没有证据的题一？'), goodVariant('reverse', '没有证据的题二？')] }), (e) => e.code === 'no-evidence');
});

test('store: 薄弱排序随证据更新，历史误区读取，7 天预测只含有内容的学习项', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const wrong = s.originals.find(o => o.key === '结合律#0'); const right = s.originals.find(o => o.key !== '结合律#0');
  await fs.writeFile(path.join(f.dir, '.learning', 'subjects', 'algebra', 'misconceptions.yaml'), 'misconceptions:\n  - topic: 矩阵维度\n    evidence: 把内维与外维混淆\n    status: 未消解\n  - topic: 已处理\n    status: 已消解\n');
  await f.store.answer({ operationId: op(), itemId: wrong.id, itemVersion: wrong.fingerprint, choice: (wrong.correctIndex + 1) % 4, confidence: 'unsure' });
  await f.store.answer({ operationId: op(), itemId: right.id, itemVersion: right.fingerprint, choice: right.correctIndex, confidence: 'sure' });
  const o = await f.store.overview('Asia/Shanghai'); assert.equal(o.weakSkills[0].skillId, wrong.skillId); assert.equal(o.weakSkills[0].level, 'high'); assert.equal(o.weakSkills[0].recent[0].correct, false);
  assert.equal(o.misconceptions.length, 1); assert.equal(o.misconceptions[0].topic, '矩阵维度'); assert.equal(o.today.answered, 2);
  assert.equal(o.forecast.reduce((a, b) => a + b, 0), 2); assert.equal(o.activity[13], 2); assert.ok(o.nextDueAt);
});

test('store: 50 道混合专项跨实例重载、全套作答、判断题到期回访及同技能去重', async () => {
  const f = await fixture(); const [orig] = (await f.store.snapshot()).originals;
  await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure' });
  const items = Array.from({ length: 50 }, (_, i) => i % 2 === 0
    ? goodVariant('new-context', `第 ${i + 1} 组矩阵相乘的结果维度是？`, 3)
    : { ...goodVariant('reverse', `2×${i} 矩阵与 ${i + 1}×3 矩阵能相乘。`, 1), options: [['正确', '错误'], ['对', '错'], ['True', 'False']][i % 3] });
  const draft = { skillId: orig.skillId, sourceQuestionIds: [orig.id], rationale: '检验能否分辨可乘条件与结果维度。', items };
  const { setId, count } = await f.store.publish(draft); assert.equal(count, 50);
  const store = new LoopStore({ workspace: f.dir, now: () => new Date(T0) });
  const session = await store.session('set', undefined, setId);
  assert.equal(session.items.length, 50);
  const answer = ({ itemId, itemVersion }, choice) => store.answer({ operationId: op(), itemId, itemVersion, choice, confidence: 'sure' });
  await assert.rejects(() => answer(session.items[49], 2), { code: 'invalid-choice' });
  for (const [i, item] of session.items.entries()) {
    assert.deepEqual(item.options, items[i].options); assert.ok(!('correctIndex' in item));
    const result = await answer(item, i === 49 ? 0 : items[i].correctIndex);
    assert.equal(result.correct, i !== 49); assert.equal(result.correctChoice, items[i].correctIndex);
    if (i === 0) assert.equal((await f.store.session('set', 50, setId)).items.length, 49);
  }
  await assert.rejects(() => f.store.session('set', 50, setId), { code: 'practice-complete' });
  await assert.rejects(() => f.store.publish(draft), { code: 'practice-invalid' });
  f.tick(11 * MIN);
  const [due] = (await f.store.session('due')).items;
  assert.equal(due.itemId, session.items[49].itemId); assert.deepEqual(due.options, items[49].options);
  const review = await f.store.answer({ operationId: op(), itemId: due.itemId, itemVersion: due.itemVersion, choice: 1, confidence: 'sure' });
  assert.equal(review.correct, true); assert.equal(review.wasNew, false);
});

test('store: AI 变式单独练习并进入回访；报告有错立即永久停用，不计分且不改变原题掌握度', async () => {
  const f = await fixture(); let s = await f.store.snapshot(); const orig = s.originals[0];
  await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'unsure' });
  s = await f.store.snapshot(); const skillId = orig.skillId; const beforeOrig = s.states.get(orig.id);
  const draft = [goodVariant('new-context', '将矩阵换为旋转矩阵，维度规则如何应用？', 2), goodVariant('reverse', '已知 AB 无定义，下列哪个内维关系必然成立？', 1)];
  const validation = validatePractice({ items: draft, originalQuestions: s.originals.map(o => o.question), existingQuestions: [] }); assert.equal(validation.ok, true);
  await assert.rejects(() => f.store.publish({ skillId, rationale: '只写复读题', sourceQuestionIds: [orig.id], items: [goodVariant('new-context', orig.question), goodVariant('reverse', '另一道不重复的题？')] }), (e) => e.code === 'practice-invalid');
  const pub = await f.store.publish({ skillId, rationale: '最近矩阵维度题未掌握；用旋转矩阵换情境，再用逆否判断检查边界。', sourceQuestionIds: [orig.id], items: draft }); assert.equal(pub.count, 2); assert.match(pub.setId, /^set_/);
  await assert.rejects(() => f.store.publish({ skillId, rationale: '不应重复发布同一个进行中的专项。', sourceQuestionIds: [orig.id], items: [goodVariant('new-context', '重复发布检测题一？'), goodVariant('reverse', '重复发布检测题二？')] }), (e) => e.code === 'practice-open');
  const o = await f.store.overview('UTC'); assert.equal(o.openSets.length, 1); assert.equal(o.openSets[0].answered, 0); assert.equal(o.openSets[0].total, 2);
  const ses = await f.store.session('set', 6, pub.setId); assert.equal(ses.items.length, 2); assert.equal(ses.mode, 'set'); assert.equal(ses.items[0].kind, 'variant'); assert.equal(ses.items[0].sourceLabel, 'AI 变式'); assert.ok(ses.items[0].rationale.includes('矩阵')); assert.ok(!('correctIndex' in ses.items[0]));
  assert.equal((await f.store.session('due')).items.length, 0, '未作答的变式不混入间隔队列');
  const v = ses.items[0]; const published = await f.store.snapshot(); const vRec = published.variants.get(v.itemId).item;
  const va = await f.store.answer({ operationId: op(), itemId: v.itemId, itemVersion: v.itemVersion, choice: vRec.correctIndex, confidence: 'sure', sessionId: ses.sessionId });
  assert.equal(va.wasNew, true); assert.equal(va.grade, 'good'); assert.equal(va.item.intervalDays, 3);
  s = await f.store.snapshot(); assert.deepEqual(s.states.get(orig.id), beforeOrig, '原题的掌握状态不受变式作答影响');
  const remaining = await f.store.session('set', 6, pub.setId); assert.equal(remaining.items.length, 1);
  const bad = remaining.items[0]; const res = await f.store.flag({ operationId: op(), itemId: bad.itemId, reason: 'wrong-key', note: '答案键与讲解矛盾' });
  assert.equal(res.disabled, true); assert.equal(res.already, false);
  await assert.rejects(() => f.store.answer({ operationId: op(), itemId: bad.itemId, itemVersion: bad.itemVersion, choice: 0, confidence: 'sure' }), (e) => e.code === 'item-disabled');
  await assert.rejects(() => f.store.flag({ operationId: op(), itemId: orig.id, reason: 'wrong-key' }), (e) => e.code === 'item-not-found');
  await assert.rejects(() => f.store.flag({ operationId: op(), itemId: v.itemId, reason: 'because' }), (e) => e.code === 'invalid-reason');
  let again = await f.store.flag({ operationId: op(), itemId: v.itemId, reason: 'ambiguous', note: '改口不应覆盖第一次记录' });
  again = await f.store.flag({ operationId: op(), itemId: v.itemId, reason: 'wrong-key', note: '改口不应覆盖第一次记录' });
  assert.equal(again.already, true); assert.equal(again.reason, 'ambiguous'); assert.equal(again.note, '改口不应覆盖第一次记录');
  const afterFlag = await f.store.overview('UTC');
  assert.equal(afterFlag.openSets.length, 0, '剩余题目已停用后不再展示可开始题组'); assert.equal(afterFlag.weakSkills.find(x => x.skillId === skillId).evidenceCount, 1);
  assert.ok(!afterFlag.weakSkills.flatMap(x => x.recent).some(e => e.at === va.dueAt));
});

test('store: 暂不做一套专项隐藏它但保留已作答历史；重复操作幂等，其他题组不受影响', async () => {
  const f = await fixture(); let s = await f.store.snapshot(); const orig = s.originals[0]; await fs.writeFile(path.join(f.dir, '.learning', 'subjects', 'algebra', 'misconceptions.yaml'), 'misconceptions: []\n');
  await f.store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'sure' });
  s = await f.store.snapshot(); const skillId = orig.skillId;
  const { setId } = await f.store.publish({ skillId, rationale: '第一次矩阵维度题答错，用换情境与反向判断来诊断是否真正掌握。', sourceQuestionIds: [orig.id], items: [goodVariant('new-context', '若 A、B 是旋转矩阵，先判定什么？'), goodVariant('reverse', '从乘积维度反推，哪一个条件可能成立？')] });
  const r1 = await f.store.retire({ operationId: op(), setId }); assert.equal(r1.retired, true); assert.equal(r1.already, false);
  await assert.rejects(() => f.store.retire({ operationId: op(), setId: 'set_nope' }), (e) => e.code === 'set-not-found');
  await assert.rejects(() => f.store.retire({ operationId: op(), setId: '../oops' }), (e) => e.code === 'invalid-set');
  await assert.rejects(() => f.store.session('set', 6, setId), (e) => e.code === 'practice-unavailable');
  let o = await f.store.overview('Asia/Shanghai'); assert.equal(o.openSets.length, 0); assert.equal(o.forecast.reduce((a, b) => a + b, 0), 1, '已作答的原题仍按期回访');
  const newSet = await f.store.publish({ skillId, rationale: '学生愿意重新尝试另一种讲法，因此新建一套而不是恢复旧题组。', sourceQuestionIds: [orig.id], items: [goodVariant('new-context', '重新尝试：矩阵复合的顺序改变什么？'), goodVariant('reverse', '重新尝试：由结果维度判断内维是否匹配？')] }); assert.notEqual(newSet.setId, setId);
  o = await f.store.overview('Asia/Shanghai'); assert.equal(o.openSets.length, 1);
  const retired = await f.store.retire({ operationId: op(), setId }); assert.equal(retired.already, true);
});

test('store: 并发首次作答只记一次，幂等键竞态安全', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const orig = s.originals[0]; const id = op();
  const payload = { operationId: id, itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 'race' };
  const results = await Promise.all(Array.from({ length: 12 }, () => f.store.answer(payload)));
  assert.equal(results.filter(x => x.correct === true).length, 12); assert.equal(new Set(results.map(x => x.revision)).size, 1);
  assert.equal((await f.store.snapshot()).events.length, 1);
});

test('store: 兼容旧 attempts 只读证据，不重复写入旧文件', async () => {
  const f = await fixture(); const s = await f.store.snapshot(); const orig = s.originals[0];
  const attemptsDir = path.join(f.dir, '.learning', 'subjects', 'algebra', 'attempts'); await fs.mkdir(attemptsDir, { recursive: true });
  const legacy = { 节点: 'n1', 题: { [orig.key]: { 作答历史: [{ 选: (orig.correctIndex + 1) % 4, 对: false, 时: T0 }] } } };
  const file = path.join(attemptsDir, '01-n1.json'); const raw = JSON.stringify(legacy); await fs.writeFile(file, raw);
  const snap = await f.store.snapshot(); assert.equal(snap.legacy.length, 1); assert.equal(snap.effective.length, 1); assert.equal(snap.legacy[0].itemId, orig.id);
  assert.equal(await fs.readFile(file, 'utf8'), raw); const o = await f.store.overview('UTC'); assert.ok(o.weakSkills[0].R > 0.5); assert.ok(o.onboarding.hasEvidence);
});

test('domain: 复述三档映射到同一套间隔：想不起来 10 分钟，磕绊与讲清楚按 SM-2', () => {
  const good = recallSchedule(null, 'good', T0);
  const hard = recallSchedule(null, 'hard', T0);
  const again = recallSchedule(null, 'again', T0);
  assert.equal(good.grade, 'good'); assert.equal(hard.grade, 'hard'); assert.equal(again.grade, 'again');
  assert.equal(good.intervalMs, 3 * DAY); assert.equal(hard.intervalMs, 1 * DAY); assert.equal(again.intervalMs, 10 * MIN);
  assert.equal(again.state.lapses, 1); assert.equal(good.state.reps, 1);
});

test('store: 闭卷复述独立记账，不进入选择题队列、不改课程进度', async () => {
  const f = await fixture();
  try {
    const before = { due: (await f.store.session('due')).items.length, check: (await f.store.session('check')).items.length, events: (await f.store.snapshot()).events.length };
    const empty = await f.store.recall({ op: 'view', subjectSlug: 'algebra', nodeId: 'n1' });
    assert.equal(empty.last, null); assert.equal(empty.available, true); assert.equal(empty.nodeTitle, '矩阵乘法');
    const saved = await f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'good', text: '矩阵乘法按内维匹配，先左行后右列，逐项乘再加。' });
    assert.equal(saved.grade, 'good'); assert.equal(saved.reps, 1); assert.equal(saved.wasNew, true);
    assert.equal(Date.parse(saved.dueAt) - Date.parse(T0), 3 * DAY);
    const after = { due: (await f.store.session('due')).items.length, check: (await f.store.session('check')).items.length, events: (await f.store.snapshot()).events.length };
    assert.equal(after.due, before.due); assert.equal(after.check, before.check);
    assert.equal(after.events, before.events + 1);
    const view = await f.store.recall({ op: 'view', subjectSlug: 'algebra', nodeId: 'n1' });
    assert.equal(view.available, false); assert.equal(view.last.grade, 'good'); assert.ok(view.last.text.includes('内维'));
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'hard', text: '矩阵乘法按内维匹配，先左行后右列，逐项乘再加。' }), (e) => e.code === 'not-due' && e.status === 409);
    f.set(saved.dueAt);
    const hard = await f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n2', grade: 'hard', text: '向量空间是对加法和数乘封闭的向量集合，维数是基的大小。' });
    assert.equal(hard.grade, 'hard'); assert.equal(hard.reps, 1); assert.equal(Date.parse(hard.dueAt) - Date.parse(saved.dueAt), 1 * DAY);
    const again = await f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'again', text: '矩阵乘法按内维匹配，先左行后右列，逐项乘再加。' });
    assert.equal(again.grade, 'again'); assert.equal(again.reps, 0); assert.equal(again.lapses, 1);
    assert.equal(Date.parse(again.dueAt) - Date.parse(saved.dueAt), 10 * MIN);
  } finally { await fs.rm(f.dir, { recursive: true, force: true }); }
});

test('store: 复述幂等、分档与文本校验、科目与节点必须存在', async () => {
  const f = await fixture();
  try {
    const payload = { operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'good', text: '矩阵乘法的内维必须相同，结果取外维，顺序不能交换。' };
    const a = await f.store.recall({ op: 'submit', ...payload });
    const b = await f.store.recall({ op: 'submit', ...payload });
    assert.equal(a.revision, b.revision); assert.equal((await f.store.snapshot()).events.length, 1);
    await assert.rejects(() => f.store.recall({ op: 'submit', ...payload, text: '矩阵乘法的内维必须相同，结果取外维，顺序确实不能交换。' }), (e) => e.code === 'idempotency-conflict');
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n2', grade: 'good', text: '太短' }), (e) => e.code === 'invalid-recall-text');
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n2', grade: 'good', text: '长'.repeat(601) }), (e) => e.code === 'invalid-recall-text');
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n2', grade: 'great', text: '向量空间对加法和数乘封闭，维数是基的大小。' }), (e) => e.code === 'invalid-recall-grade');
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'nope', nodeId: 'n1', grade: 'good', text: '向量空间对加法和数乘封闭，维数是基的大小。' }), (e) => e.code === 'subject-not-found');
    await assert.rejects(() => f.store.recall({ op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'nope', grade: 'good', text: '向量空间对加法和数乘封闭，维数是基的大小。' }), (e) => e.code === 'node-not-found');
    await assert.rejects(() => f.store.recall({ op: 'watch' }), (e) => e.code === 'invalid-recall-op');
    assert.equal((await f.store.snapshot()).events.length, 1);
  } finally { await fs.rm(f.dir, { recursive: true, force: true }); }
});

test('calendar: 按时区投影到期回访，安排可重放、修改与移除且不跨学习区', async () => {  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-calendar-'));
  try {
    const first = new LoopStore({ workspace });
    const other = new LoopStore({ workspace: path.join(workspace, 'other') });
    const scheduleState = {
      now: '2026-12-14T23:30:00Z',
      due: [['overdue']],
      states: new Map([
        ['overdue', { dueAt: '2026-12-09T01:00:00Z' }],
        ['future', { dueAt: '2026-12-15T18:00:00Z' }],
      ]),
      originals: [], variants: new Map(), skills: new Map(),
      effective: [{ itemId: 'overdue', at: '2026-12-13T02:00:00Z', correct: true, confidence: 'sure', kind: 'loop', source: 'original' }],
      recall: new Map([['recall:algebra:n1', {
        subjectSlug: 'algebra', nodeId: 'n1', subject: '线性代数', nodeTitle: '向量空间', grade: 'good',
        text: '向量空间对加法和数乘封闭。', at: '2026-12-14T12:00:00Z',
        state: { reps: 1, ease: 2.55, intervalDays: 3, dueAt: '2026-12-14T20:00:00Z', lapses: 0 },
      }]]),
    };
    first.snapshot = async () => scheduleState;
    const list = () => first.calendar({ op: 'list', timezone: 'Asia/Shanghai' });
    const initial = await list();
    assert.equal(initial.today, '2026-12-15');
    assert.deepEqual(initial.due, { '2026-12-15': 1, '2026-12-16': 1 });
    // 四层各自可数：回访到期按天、复述到期按天、足迹按作答日，任务层随安排增减。
    assert.deepEqual(initial.layers.reviews.days, { '2026-12-15': 1, '2026-12-16': 1 });
    assert.equal(initial.layers.reviews.total, 2);
    assert.equal(initial.layers.reviews.items['2026-12-15'][0].title, '待回访题目');
    assert.equal(initial.recallNow, 1);
    assert.deepEqual(initial.layers.recall.days, { '2026-12-15': 1 });
    assert.equal(initial.layers.recall.items['2026-12-15'][0].meta, '线性代数 · 待复述 · 上次能讲清楚');
    assert.deepEqual(initial.layers.footprints.days, { '2026-12-13': 1, '2026-12-14': 1 });
    assert.equal(initial.layers.tasks.total, 0);
    await assert.rejects(fs.stat(path.join(workspace, '.deepstudy')), { code: 'ENOENT' });
    const draft = { op: 'save', id: randomUUID(), date: initial.today, title: '复习课程' };
    await Promise.all([first.calendar(draft), first.calendar(draft)]);
    const saved = await list();
    assert.equal(saved.plans.length, 1);
    assert.deepEqual(saved.layers.tasks.days, { '2026-12-15': 1 });
    assert.equal(saved.layers.tasks.items['2026-12-15'][0].title, '复习课程');
    assert.deepEqual((await other.calendar({ op: 'list' })).plans, []);
    await assert.rejects(first.calendar({ ...draft, date: '2026-02-31' }), { code: 'calendar-plan' });
    await first.calendar({ ...draft, date: '2026-12-16', title: '修改安排' });
    assert.equal((await list()).plans[0].date, '2026-12-16');
    await first.calendar({ op: 'remove', id: draft.id });
    assert.deepEqual(await list(), initial);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('favorites: 三种收藏去重、题目版本校验、来源保留与目录隔离', async () => {
  const a = await fixture();
  const b = await fixture();
  try {
    const original = (await a.store.snapshot()).originals[0];
    const save = data => a.store.favorites({ op: 'save', ...data });
    await Promise.all([save({ kind: 'conversation', source: 'deepstudy-area-one', title: '有用的解释' }),
      save({ kind: 'conversation', source: 'deepstudy-area-one', title: '同一对话' })]);
    await save({ kind: 'report', title: '研究报告', excerpt: '报告摘要', source: 'https://example.com/report', tags: '学习,研究,学习' });
    await assert.rejects(save({ kind: 'report', title: '错误链接', source: 'javascript:alert(1)' }), { code: 'favorite-source' });
    await assert.rejects(save({ kind: 'question', source: original.id, version: 'old' }), { code: 'favorite-question' });
    await save({ kind: 'question', source: original.id, version: original.fingerprint });
    const { items } = await a.store.favorites({ op: 'list' });
    assert.deepEqual(items.map(item => item.kind).sort(), ['conversation', 'question', 'report']);
    const question = items.find(item => item.kind === 'question');
    assert.equal(question.source, original.id);
    assert.ok(question.answer);
    assert.deepEqual(question.course, { subjectSlug: original.subject.slug, nodeId: original.nodeId });
    assert.deepEqual(items.find(item => item.kind === 'report').tags, ['学习', '研究']);
    assert.deepEqual((await b.store.favorites({ op: 'list' })).items, []);
    await a.store.favorites({ op: 'remove', id: question.id });
    assert.ok((await a.store.snapshot()).originals.some(item => item.id === original.id));
    assert.equal((await a.store.favorites({ op: 'list' })).items.length, 2);
  } finally {
    await fs.rm(a.dir, { recursive: true, force: true });
    await fs.rm(b.dir, { recursive: true, force: true });
  }
});
