import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dailyAnalytics, pickNextNode, chooseNextAction } from '../../lib/loop/cockpit.ts';
import { risk } from '../../lib/loop/domain.ts';
import { LoopStore } from '../../lib/loop/store.ts';

const T0 = '2026-12-19T16:30:00.000Z'; // Asia/Shanghai: 2026-12-20 00:30

test('cockpit: 30 天分析按学习者时区分桶，legacy 无把握度按确定计，空数据诚实返回 null', () => {
  const evidence = [
    { at: '2026-12-19T16:10:00.000Z', correct: true, confidence: 'sure', kind: 'loop' },   // 今天 00:10
    { at: '2026-12-19T15:50:00.000Z', correct: false, confidence: 'unsure', kind: 'loop' }, // 昨天 23:50
    { at: '2026-12-18T15:59:00.000Z', correct: true, confidence: null, kind: 'legacy' },   // 前天 23:59
  ];
  const a = dailyAnalytics(evidence, T0, 'Asia/Shanghai');
  assert.equal(a.windowDays, 30);
  assert.equal(a.daily.length, 30);
  assert.equal(a.from, '2026-11-21');
  assert.equal(a.to, '2026-12-20');
  assert.deepEqual(a.daily[29], { date: '2026-12-20', answered: 1, correct: 1 });
  assert.deepEqual(a.daily[28], { date: '2026-12-19', answered: 1, correct: 0 });
  assert.deepEqual(a.daily[27], { date: '2026-12-18', answered: 1, correct: 1 });
  assert.equal(a.totals.answered, 3);
  assert.equal(a.totals.correct, 2);
  assert.equal(a.totals.sureCorrect, 2);
  assert.equal(a.totals.accuracy, 67);
  assert.equal(a.totals.sureAccuracy, 67);
  assert.equal(a.totals.activeDays, 3);

  const empty = dailyAnalytics([], T0, 'Asia/Shanghai');
  assert.equal(empty.totals.answered, 0);
  assert.equal(empty.totals.correct, 0);
  assert.equal(empty.totals.sureCorrect, 0);
  assert.equal(empty.totals.accuracy, null);
  assert.equal(empty.totals.sureAccuracy, null);
  assert.equal(empty.totals.activeDays, 0);
  assert.equal(empty.daily.length, 30);
  assert.ok(empty.daily.every(d => d.answered === 0 && d.correct === 0));
});

test('cockpit: 30 天窗口含最早一天与今天，排除窗口外、未来与非法时间', () => {
  const evidence = [
    { at: '2026-11-20T15:59:59.000Z', correct: true, confidence: 'sure', kind: 'loop' }, // 11-20 23:59:59 → 窗口外
    { at: '2026-11-20T16:00:00.000Z', correct: true, confidence: 'sure', kind: 'loop' }, // 11-21 00:00 → 窗口第一天
    { at: '2026-12-20T16:30:01.000Z', correct: true, confidence: 'sure', kind: 'loop' }, // 未来 → 不计
    { at: 'not-a-date', correct: true, confidence: 'sure', kind: 'loop' },
  ];
  const a = dailyAnalytics(evidence, T0, 'Asia/Shanghai');
  assert.equal(a.totals.answered, 1);
  assert.equal(a.totals.activeDays, 1);
  assert.deepEqual(a.daily[0], { date: '2026-11-21', answered: 1, correct: 1 });
  assert.deepEqual(a.daily[29], { date: '2026-12-20', answered: 0, correct: 0 });
});

test('cockpit: 30 天分析用日历日而非固定 24 小时，DST 边界不串日', () => {
  // America/New_York 2026-03-08 02:00 进入夏令时；now 为 03-09 00:30 EDT。
  const now = '2026-03-09T04:30:00.000Z';
  const evidence = [
    { at: '2026-03-08T04:00:00.000Z', correct: true, confidence: 'sure', kind: 'loop' },  // 03-07 23:00 EST → 3 天前桶（索引 27）
    { at: '2026-03-08T08:00:00.000Z', correct: true, confidence: 'sure', kind: 'loop' },  // 03-08 04:00 EDT → 昨天桶（索引 28）
  ];
  const a = dailyAnalytics(evidence, now, 'America/New_York');
  assert.equal(a.to, '2026-03-09');
  assert.equal(a.from, '2026-02-08');
  assert.equal(a.daily[29].date, '2026-03-09');
  assert.equal(a.daily[28].date, '2026-03-08');
  assert.equal(a.daily[27].date, '2026-03-07');
  assert.equal(a.daily[27].answered, 1);
  assert.equal(a.daily[28].answered, 1);
  assert.equal(a.totals.answered, 2);
});

test('domain: risk 返回 F，R=(1+F)/(2+W) 仍可解释', () => {
  const wrong = risk([{ itemId: 'a', at: T0, correct: false, confidence: 'sure', kind: 'loop' }], T0);
  assert.equal(wrong.W, 1);
  assert.equal(wrong.F, 1);
  assert.equal(wrong.R, 0.6667);
  const unsure = risk([{ itemId: 'a', at: T0, correct: true, confidence: 'unsure', kind: 'loop' }], T0);
  assert.equal(unsure.F, 0.5);
  assert.ok(Math.abs(unsure.R - (1 + unsure.F) / (2 + unsure.W)) < 0.0001);
  const sure = risk([{ itemId: 'a', at: T0, correct: true, confidence: 'sure', kind: 'loop' }], T0);
  assert.equal(sure.F, 0);
  assert.ok(sure.R < wrong.R);
});

const node = (id, tier, hasLesson, prerequisites = []) => ({
  id, title: '节点 ' + id, kind: '概念', number: '', tier, hasLesson, prerequisites,
});

test('cockpit: nextNode 先选可读的「学习中」，再选前置满足且可读的「未开始」，永不选无课件节点', () => {
  const base = [
    node('n1', '已学完', true),
    node('n2', '学习中', false, ['n1']),
    node('n3', '未开始', true, ['n1']),
    node('n4', '未开始', true, ['n3']),
  ];
  assert.equal(pickNextNode(base).id, 'n3');
  assert.equal(pickNextNode([...base.map(n => n.id === 'n2' ? { ...n, hasLesson: true } : n)]).id, 'n2');
  assert.equal(pickNextNode([node('a', '未开始', false), node('b', '已学完', true)]), null);
  assert.equal(pickNextNode([]), null);
});

const weak = (over = {}) => ({
  skillId: 's1', title: '进程与程序的区别', subjectSlug: 'os', nodeId: 'n1',
  level: 'high', R: 0.72, evidenceCount: 2, recentAt: '2026-12-18T00:00:00.000Z', ...over,
});
const set = (id, answered, total, createdAt = '2026-12-17T00:00:00.000Z') => ({
  id, skillId: 's1', title: '专项 ' + id, subject: '操作系统基础', nodeTitle: '机器在同时发生什么', total, answered, createdAt,
});
const subject = (slug = 'os', nextId = 'n2') => ({
  slug, title: '操作系统基础', nextNode: nextId ? { id: nextId, title: '系统调用', kind: '概念', number: '0002' } : null,
});
const baseInput = (over = {}) => ({
  today: { dueNow: 0, answered: 0 },
  openSets: [],
  weakSkills: [],
  flagged: [],
  onboarding: { availableCount: 0, hasEvidence: false },
  subjects: [],
  ...over,
});

test('cockpit: nextAction 顶层按 9 级优先级：due > open-set > weak > flagged > check > continue', () => {
  const due = chooseNextAction(baseInput({
    today: { dueNow: 2, answered: 0 }, openSets: [set('a', 0, 4)], weakSkills: [weak()],
    flagged: [{ itemId: 'f1', question: 'x' }], onboarding: { availableCount: 2, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(due.kind, 'review-due');
  assert.deepEqual(due.target, { type: 'session', mode: 'due' });
  assert.match(due.reason, /2 个知识点/);
  assert.equal(due.ctaLabel, '开始今日回访');
  assert.ok(due.alternatives.length <= 2);
  assert.ok(due.alternatives.every(x => x.kind !== 'review-due'));

  const open = chooseNextAction(baseInput({
    openSets: [set('a', 1, 4, '2026-12-18T00:00:00.000Z'), set('b', 3, 4, '2026-12-17T00:00:00.000Z')],
    weakSkills: [weak()], flagged: [{ itemId: 'f1' }], onboarding: { availableCount: 2, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(open.kind, 'open-set');
  assert.deepEqual(open.target, { type: 'session', mode: 'set', setId: 'b' });
  assert.equal(open.ctaLabel, '继续这一组');
  assert.deepEqual(open.alternatives.map(x => x.kind), ['weak-skill', 'flagged']);

  const openTie = chooseNextAction(baseInput({
    openSets: [set('a', 2, 4, '2026-12-18T00:00:00.000Z'), set('b', 2, 4, '2026-12-17T00:00:00.000Z')],
  }));
  assert.equal(openTie.target.setId, 'b', '已答比例并列时选最早创建的一组');

  const weakSkill = chooseNextAction(baseInput({
    weakSkills: [weak({ skillId: 'low', evidenceCount: 0, R: 0.9, level: 'high' }), weak({ skillId: 's1', evidenceCount: 3, R: 0.66, level: 'consolidate' })],
    flagged: [{ itemId: 'f1' }], onboarding: { availableCount: 1, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(weakSkill.kind, 'weak-skill');
  assert.deepEqual(weakSkill.target, { type: 'skill', skillId: 's1' });
  assert.equal(weakSkill.ctaLabel, '看证据，练一练');
  assert.match(weakSkill.reason, /3 条证据/);

  const flagged = chooseNextAction(baseInput({
    flagged: [{ itemId: 'f1', question: 'x' }], onboarding: { availableCount: 1, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(flagged.kind, 'flagged');
  assert.deepEqual(flagged.target, { type: 'today', section: 'clues' });
  assert.equal(flagged.ctaLabel, '查看题目线索');

  const first = chooseNextAction(baseInput({
    onboarding: { availableCount: 3, hasEvidence: false }, subjects: [subject()],
  }));
  assert.equal(first.kind, 'check-first');
  assert.deepEqual(first.target, { type: 'session', mode: 'check' });
  assert.equal(first.ctaLabel, '检测已学内容');

  const more = chooseNextAction(baseInput({
    onboarding: { availableCount: 2, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(more.kind, 'check-more');
  assert.equal(more.ctaLabel, '检测已学内容');

  const cont = chooseNextAction(baseInput({
    onboarding: { availableCount: 0, hasEvidence: true }, subjects: [subject()],
  }));
  assert.equal(cont.kind, 'continue-reading');
  assert.deepEqual(cont.target, { type: 'course', subjectSlug: 'os', nodeId: 'n2' });
  assert.equal(cont.ctaLabel, '继续读这一节');

  const start = chooseNextAction(baseInput());
  assert.equal(start.kind, 'start-learning');
  assert.deepEqual(start.target, { type: 'courses' });
  assert.equal(start.ctaLabel, '去课程');

  const clear = chooseNextAction(baseInput({ onboarding: { availableCount: 0, hasEvidence: true } }));
  assert.equal(clear.kind, 'all-clear');
  assert.equal(clear.ctaLabel, '去课程里看看');
});

test('cockpit: alternatives 最多 2 个、不重复主 kind；输入不被修改', () => {
  const input = baseInput({
    today: { dueNow: 2, answered: 0 },
    openSets: [set('a', 0, 4)],
    weakSkills: [weak()],
    flagged: [{ itemId: 'f1' }],
    onboarding: { availableCount: 2, hasEvidence: true },
    subjects: [subject()],
  });
  const before = JSON.stringify(input);
  const out = chooseNextAction(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(out.alternatives.length, 2);
  assert.deepEqual(out.alternatives.map(x => x.kind), ['open-set', 'weak-skill']);
  assert.equal(new Set(out.alternatives.map(x => x.kind)).size, out.alternatives.length);
  assert.ok(out.alternatives.every(x => x.kind !== out.kind));
  for (const alt of out.alternatives) {
    assert.ok(alt.title && alt.reason && alt.ctaLabel && alt.target);
  }
});

/* ── Task 2: store 集成（有效状态 / subjects / overview 投影） ───────────── */

async function writeSubject(root, slug, { name, goal = '', curriculum, progress, lessons = {}, quizzes = {} }) {
  const dir = path.join(root, '.learning', 'subjects', slug);
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(dir, 'subject.yaml'), `name: ${name}\ngoal: ${goal}\nstatus: 进行中\n`);
  await fs.writeFile(path.join(dir, 'curriculum.yaml'), curriculum);
  if (progress !== undefined) await fs.writeFile(path.join(dir, 'progress.yaml'), progress);
  for (const [file, body] of Object.entries(lessons)) await fs.writeFile(path.join(dir, 'lessons', file), body);
  for (const [file, body] of Object.entries(quizzes)) await fs.writeFile(path.join(dir, 'lessons', file), JSON.stringify(body));
  return dir;
}
const oneQuiz = (label) => ({ [label]: [{ kind: '客观题', q: label + '题目', opts: ['甲', '乙', '丙', '丁'], ans: 0, why: '因为 ' + label }] });
const op = () => randomUUID();

test('store: 有效进度只认 progress.yaml（回退 curriculum），旧六档归一，checkable/subjects 一致', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-cockpit-status-'));
  await writeSubject(root, 'algebra', {
    name: '线性代数',
    curriculum: 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 未开始\n  - id: n2\n    title: 向量空间\n    status: 已学完\n',
    progress: 'updated_at: "2026-12-19T00:00:00.000Z"\nnodes:\n  n1:\n    status: 已学完\n  n2:\n    status: 未开始\n',
    lessons: { '0001-n1.md': '# 矩阵乘法\n正文' },
    quizzes: { '0001-n1.quiz.json': oneQuiz('n1'), '0002-n2.quiz.json': oneQuiz('n2') },
  });
  const store = new LoopStore({ workspace: root, now: () => new Date(T0), id: randomUUID });
  const o = await store.overview('Asia/Shanghai');
  assert.equal(o.onboarding.availableCount, 1);
  const check = await store.session('check');
  assert.deepEqual(check.items.map(item => item.nodeId), ['n1'], '只有 progress=已学完 的 n1 可检测，不能被 curriculum 的旧状态带回 n2');
  assert.equal(o.subjects.length, 1);
  const s = o.subjects[0];
  assert.equal(s.slug, 'algebra');
  assert.equal(s.total, 2);
  assert.equal(s.learned, 1);
  assert.equal(s.learning, 0);
  assert.equal(s.notStarted, 1);
  assert.equal(s.nodes.find(n => n.id === 'n1').tier, '已学完');
  assert.equal(s.nodes.find(n => n.id === 'n2').tier, '未开始');
  assert.equal(s.nextNode, null, 'n2 没有 .md 课件，不能作为继续读的下一节');
  assert.equal(o.nextAction.kind, 'check-first');
  await fs.rm(root, { recursive: true, force: true });
});

test('store: progress 旧六档归一为三档；progress 损坏产生 warning 并回退 curriculum', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-cockpit-tier-'));
  await writeSubject(root, 'algebra', {
    name: '线性代数',
    curriculum: 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 未开始\n  - id: n2\n    title: 向量空间\n    status: 已学完\n',
    progress: 'nodes:\n  n1:\n    status: 初步理解\n',
    lessons: { '0001-n1.md': '# 矩阵乘法\n' },
    quizzes: { '0001-n1.quiz.json': oneQuiz('n1'), '0002-n2.quiz.json': oneQuiz('n2') },
  });
  const store = new LoopStore({ workspace: root, now: () => new Date(T0), id: randomUUID });
  const o = await store.overview('UTC');
  assert.equal(o.subjects[0].nodes.find(n => n.id === 'n1').tier, '学习中', '初步理解 → 学习中');
  assert.equal(o.subjects[0].nodes.find(n => n.id === 'n2').tier, '已学完', 'progress 未写的节点回退 curriculum');
  await fs.writeFile(path.join(root, '.learning', 'subjects', 'algebra', 'progress.yaml'), '{oops');
  const corrupt = await store.overview('UTC');
  assert.ok(corrupt.warnings.some(w => /学习进度|progress/.test(w)), '损坏的 progress 应有 warning');
  assert.equal(corrupt.subjects[0].nodes.find(n => n.id === 'n1').tier, '未开始', '损坏时回退 curriculum');
  assert.equal(corrupt.subjects[0].nodes.find(n => n.id === 'n2').tier, '已学完');
  await fs.writeFile(path.join(root, '.learning', 'subjects', 'algebra', 'progress.yaml'), 'nodes: []\n');
  const badShape = await store.overview('UTC');
  assert.ok(badShape.warnings.some(w => /学习进度|progress/.test(w)), '形状错误的 progress 应有 warning');
  assert.equal(badShape.subjects[0].nodes.find(n => n.id === 'n1').tier, '未开始');
  await fs.rm(root, { recursive: true, force: true });
});

test('store: lesson 文件名与 library.findLesson 同口径（仅 <anything>-<id>.md；精确 id.md 不算）', async () => {
  for (const [file, expected] of [['lesson-n2.md', true], ['n2.md', false]]) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-cockpit-lesson-'));
    await writeSubject(root, 'os', {
      name: '操作系统基础',
      curriculum: 'nodes:\n  - id: n2\n    title: 系统调用\n    status: 未开始\n',
      progress: 'nodes:\n  n2:\n    status: 未开始\n',
      lessons: { [file]: '# 系统调用\n正文\n' },
    });
    const store = new LoopStore({ workspace: root, now: () => new Date(T0), id: randomUUID });
    const o = await store.overview('UTC');
    assert.equal(o.subjects[0].nodes[0].hasLesson, expected, file);
    assert.equal(o.subjects[0].nextNode && o.subjects[0].nextNode.id, expected ? 'n2' : null, file);
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function overviewFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-cockpit-overview-'));
  await writeSubject(root, 'os', {
    name: '操作系统基础',
    goal: '能独立解释进程与系统调用',
    curriculum: 'nodes:\n  - id: n1\n    title: 机器在同时发生什么\n    status: 已学完\n  - id: n2\n    title: 系统调用\n    status: 学习中\n    prerequisites: [n1]\n  - id: n3\n    title: 还没写的一节\n    status: 未开始\n',
    progress: 'updated_at: "2026-12-18T00:00:00.000Z"\nnodes:\n  n1:\n    status: 已学完\n  n2:\n    status: 学习中\n',
    lessons: { '0001-n1.md': '# 机器在同时发生什么\n正文', '0002-n2.md': '# 系统调用\n正文' },
    quizzes: { '0001-n1.quiz.json': oneQuiz('n1'), '0002-n2.quiz.json': oneQuiz('n2') },
  });
  let now = new Date(T0);
  const store = new LoopStore({ workspace: root, now: () => new Date(now), id: randomUUID });
  const fixture = { root, store, items: [], tick: ms => { now = new Date(now.getTime() + ms); } };
  fixture.items = (await store.session('check')).items;
  return fixture;
}

test('store.overview: subjects/analytics/recentAttempts/weakSkills 证据与 nextAction 同源且一致', async () => {
  const f = await overviewFixture();
  const [first, second] = f.items;
  await f.store.answer({ operationId: op(), itemId: first.itemId, itemVersion: first.itemVersion, choice: 0, confidence: 'sure', sessionId: 's1' });
  f.tick(1000);
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 1, confidence: 'sure', sessionId: 's1' });
  f.tick(11 * 60 * 1000);
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 0, confidence: 'sure', sessionId: 's2' });
  const o = await f.store.overview('Asia/Shanghai');
  assert.equal(o.subjects.length, 1);
  const s = o.subjects[0];
  assert.equal(s.title, '操作系统基础');
  assert.equal(s.goal, '能独立解释进程与系统调用');
  assert.equal(s.total, 3);
  assert.equal(s.learned, 1);
  assert.equal(s.learning, 1);
  assert.equal(s.notStarted, 1);
  assert.equal(s.nextNode.id, 'n2');
  assert.equal(s.nextNode.title, '系统调用');
  assert.equal(s.evidenceCount, 3);
  assert.equal(s.dueCount, 0);
  assert.equal(s.highCount, 0);
  assert.equal(s.consolidateCount, 1);
  assert.deepEqual(s.nodes.map(n => n.id), ['n1', 'n2', 'n3']);
  assert.equal(s.nodes.find(n => n.id === 'n3').hasLesson, false);
  assert.equal(s.nodes.find(n => n.id === 'n2').hasLesson, true);
  assert.equal(s.nodes.find(n => n.id === 'n2').number, '0002');
  assert.equal(o.analytics.windowDays, 30);
  assert.equal(o.analytics.daily.length, 30);
  assert.equal(o.analytics.to, '2026-12-20');
  assert.equal(o.analytics.from, '2026-11-21');
  assert.deepEqual(o.analytics.totals, { answered: 3, correct: 2, sureCorrect: 2, accuracy: 67, sureAccuracy: 67, activeDays: 1 });
  assert.deepEqual(o.analytics.daily[29], { date: '2026-12-20', answered: 3, correct: 2 });
  assert.equal(o.recentAttempts.length, 3);
  assert.equal(o.recentAttempts[0].correct, true);
  assert.equal(o.recentAttempts[0].question, 'n2题目');
  assert.equal(o.recentAttempts[0].subjectSlug, 'os');
  assert.equal(o.recentAttempts[0].nodeId, 'n2');
  assert.equal(o.recentAttempts[0].source, 'original');
  assert.equal(o.recentAttempts[0].kind, 'loop');
  assert.equal(o.recentAttempts[0].confidence, 'sure');
  assert.equal(o.recentAttempts[1].correct, false);
  assert.equal(o.recentAttempts[2].question, 'n1题目');
  assert.ok(o.recentAttempts[0].skillId && o.recentAttempts[0].skillTitle);
  const top = o.weakSkills[0];
  assert.equal(top.level, 'consolidate');
  assert.equal(top.evidenceCount, 2);
  assert.equal(typeof top.F, 'number');
  assert.ok(top.F > 0);
  assert.equal(top.evidenceLog.length, 2);
  assert.deepEqual(top.evidenceLog.map(e => [e.correct, e.source, e.question, e.confidence]), [
    [false, 'original', 'n2题目', 'sure'],
    [true, 'original', 'n2题目', 'sure'],
  ]);
  assert.ok(top.dueAt && Date.parse(top.dueAt) > Date.parse(T0));
  assert.equal(o.nextAction.kind, 'weak-skill');
  assert.equal(o.nextAction.target.skillId, top.skillId);
  assert.deepEqual(o.nextAction.alternatives.map(a => a.kind), ['continue-reading']);
  await fs.rm(f.root, { recursive: true, force: true });
});

test('store.overview: 到期时 subjects.dueCount 与 nextAction 为 review-due', async () => {
  const f = await overviewFixture();
  const second = f.items[1];
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 1, confidence: 'sure', sessionId: 's1' });
  f.tick(11 * 60 * 1000);
  const o = await f.store.overview('Asia/Shanghai');
  assert.equal(o.today.dueNow, 1);
  assert.equal(o.subjects[0].dueCount, 1);
  assert.equal(o.nextAction.kind, 'review-due');
  await fs.rm(f.root, { recursive: true, force: true });
});

test('store.overview: 被 flagged 的题目证据不进 analytics/evidenceLog/recentAttempts', async () => {
  const f = await overviewFixture();
  const [first, second] = f.items;
  await f.store.answer({ operationId: op(), itemId: first.itemId, itemVersion: first.itemVersion, choice: 0, confidence: 'sure', sessionId: 's1' });
  f.tick(1000);
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 1, confidence: 'sure', sessionId: 's1' });
  const flag = { version: 1, id: randomUUID(), type: 'practice.flag', at: new Date().toISOString(), itemId: first.itemId, reason: 'ambiguous', note: '测试标记', result: { itemId: first.itemId, disabled: true } };
  await fs.appendFile(path.join(f.root, '.deepstudy', 'events.ndjson'), JSON.stringify(flag) + '\n');
  const o = await f.store.overview('Asia/Shanghai');
  assert.equal(o.analytics.totals.answered, 1);
  assert.equal(o.analytics.totals.correct, 0);
  assert.equal(o.recentAttempts.length, 1);
  assert.equal(o.recentAttempts[0].question, 'n2题目');
  const q1Skill = o.weakSkills.find(w => w.nodeId === 'n1');
  assert.ok(q1Skill);
  assert.equal(q1Skill.evidenceCount, 0);
  assert.equal(q1Skill.evidenceLog.length, 0);
  assert.ok(o.weakSkills.every(w => w.evidenceLog.every(e => e.question !== 'n1题目')));
  assert.ok(o.subjects[0].evidenceCount === 1);
  await fs.rm(f.root, { recursive: true, force: true });
});

test('store.overview: 孤儿证据不挤掉 recentAttempts 的可用记录', async () => {
  const f = await overviewFixture();
  const [first, second] = f.items;
  await f.store.answer({ operationId: op(), itemId: first.itemId, itemVersion: first.itemVersion, choice: 0, confidence: 'sure', sessionId: 's1' });
  f.tick(1000);
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 1, confidence: 'sure', sessionId: 's1' });
  f.tick(11 * 60 * 1000);
  await f.store.answer({ operationId: op(), itemId: second.itemId, itemVersion: second.itemVersion, choice: 0, confidence: 'sure', sessionId: 's2' });
  const orphans = Array.from({ length: 4 }, (_, i) => ({
    version: 1, id: randomUUID(), type: 'review.answer', at: new Date(Date.parse(T0) + 12 * 60 * 1000 + i * 1000).toISOString(),
    itemId: `orig:orphan:n1:deadbeef${i}`, itemKind: 'original', correct: true, confidence: 'sure', sessionId: 's-orphan',
  }));
  await fs.appendFile(path.join(f.root, '.deepstudy', 'events.ndjson'), orphans.map(o => JSON.stringify(o)).join('\n') + '\n');
  const o = await f.store.overview('Asia/Shanghai');
  assert.equal(o.recentAttempts.length, 3, '4 条孤儿证据之后仍应保留全部 3 条可用记录');
  assert.deepEqual(o.recentAttempts.map(a => a.question), ['n2题目', 'n2题目', 'n1题目']);
  assert.ok(o.recentAttempts.every(a => a.question && a.skillId && a.nodeId));
  await fs.rm(f.root, { recursive: true, force: true });
});
