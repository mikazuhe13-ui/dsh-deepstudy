/* DeepStudy · RC5.4 自适应教学
   ─────────────────────────────────────────────────────────────────────────────
   规则必须能指着证据说清每一档；没有证据就保持常规档；已解决/待确认的记忆
   只能进「不要再当薄弱点」，不能反过来当结论。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';
import { setStudyMode } from '../../lib/loop/study-modes.ts';
import { ADAPTIVE_ORDER, ADAPTIVE_SECTION, deriveStrategy, adaptiveTeachingPromptForSession, teachingStrategy } from '../../lib/loop/adaptive-teaching.ts';

const SESSION = 'deepstudy-area-33333333-3333-4333-8333-333333333333';
const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-adaptive-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-adaptive-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();
const skill = (slug, nodeId, nodeTitle) => ({ subject: { slug }, nodeId, nodeTitle });
const session = cwd => ({ id: SESSION, header: { cwd } });

function answer(index, patch) {
  return {
    version: 1, id: `e-${index}`, type: 'review.answer', at: daysAgo(2), sessionId: 's1',
    skill: skill('os', 'n1', '进程调度'), itemId: `i${index}`, itemKind: 'original',
    correct: true, confidence: 'sure',
    ...patch,
  };
}

/** 12 次作答：6 次靠提示、6 次独立；独立完成率与提示依赖都是 50%。 */
function needsSupport() {
  const events = [];
  for (let index = 1; index <= 6; index += 1) events.push(answer(index, { usedHint: true, confidence: 'unsure' }));
  for (let index = 7; index <= 12; index += 1) events.push(answer(index, {}));
  return events;
}

/** 12 次全部独立答对：可以少铺垫、适度加难。 */
function canStretch() {
  return Array.from({ length: 12 }, (_, index) => answer(index + 1, {}));
}

async function writeEvents(dir, events) {
  await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
}

async function writeLifecycle(dir, items) {
  const now = new Date().toISOString();
  await fs.writeFile(path.join(dir, '.deepstudy', 'memory-lifecycle.json'), JSON.stringify({
    version: 1,
    items: items.map(item => ({
      id: 'mem-weakness', content: '「进程调度」的时间片切换还没弄清。', key: '易错点', kind: 'weakness',
      scope: 'node', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度',
      source: 'evidence', status: 'active', evidenceIds: ['e1', 'e2'], evidenceCount: 2,
      sessionId: 's1', note: '', createdAt: now, updatedAt: now, lastConfirmedAt: now,
      ...item,
    })),
  }, null, 2));
}

const baseFacts = patch => ({
  enabled: true, scenario: 'practice', mode: 'quiz', scope: 'global', subjectSlug: '', nodeId: '',
  metrics: [], trend: null, focus: [], avoid: [], preferences: [],
  evidence: { events: 0, asOf: '', source: 'none' },
  ...patch,
});

const metricRow = (id, value, sampleSize, confidence = 'medium') => ({
  id, value, sampleSize, confidence, updatedAt: new Date().toISOString(), evidenceIds: [],
});

test('策略派生：没有证据就保持常规档，不编档位', () => {
  const strategy = deriveStrategy(baseFacts({}));
  assert.equal(strategy.enabled, true);
  assert.equal(strategy.adaptive, false);
  assert.equal(strategy.depth, 'standard');
  assert.equal(strategy.examples, 'balanced');
  assert.equal(strategy.practice, 'standard');
  assert.deepEqual(strategy.signals, []);
  assert.match(strategy.note, /常规/);
});

test('策略派生：支撑证据够多就讲得更细、练习更轻；长期独立就少铺垫、加难', () => {
  const support = deriveStrategy(baseFacts({
    metrics: [metricRow('hintDependency', 0.5, 12), metricRow('independentRate', 0.5, 12)],
  }));
  assert.equal(support.depth, 'deep');
  assert.equal(support.examples, 'many');
  assert.equal(support.practice, 'gentle');
  assert.equal(support.adaptive, true);
  assert.equal(support.signals.length, 2);
  assert.match(support.signals[0].text, /提示依赖率 50%（12 条证据，中等证据）/);
  for (const signal of support.signals) assert.ok(signal.confidence, '每条依据都带证据等级');

  const stretch = deriveStrategy(baseFacts({ metrics: [metricRow('independentRate', 1, 12)] }));
  assert.equal(stretch.depth, 'brief');
  assert.equal(stretch.examples, 'few');
  assert.equal(stretch.practice, 'stretch');
  assert.equal(stretch.signals[0].direction, 'stretch');
});

test('策略派生：样本不足不触发档位；关闭后不回任何档位依据', () => {
  const thin = deriveStrategy(baseFacts({ metrics: [metricRow('hintDependency', 1, 2, 'insufficient')] }));
  assert.equal(thin.adaptive, false);
  assert.equal(thin.depth, 'standard', '2 条证据不足以改变教学方式');

  const disabled = deriveStrategy(baseFacts({ enabled: false, metrics: [metricRow('hintDependency', 0.9, 12)] }));
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.adaptive, false);
  assert.equal(disabled.depth, 'standard');
  assert.deepEqual(disabled.signals, []);
});

test('自适应教学段：按模式给档位与判据，普通会话与非学习模式不注入', async () => {
  const dir = await workspace();
  try {
    await writeEvents(dir, needsSupport());
    await withHome(dir, async () => {
      setStudyMode(dir, SESSION, 'quiz');
      const prompt = adaptiveTeachingPromptForSession(session(dir));
      assert.match(prompt, /【自适应教学 · 场景：习题训练｜讲解深度：深入｜例子：多举例｜练习难度：循序渐进】/);
      assert.match(prompt, /判据：提示依赖率 50%（12 条证据/);
      assert.match(prompt, /只按这些调整讲解详略/, '提示词要限定只改教学方式');

      setStudyMode(dir, SESSION, 'solve');
      assert.match(adaptiveTeachingPromptForSession(session(dir)), /场景：习题训练/);

      // 研究类模式不改教学方式，不注入。
      setStudyMode(dir, SESSION, 'research');
      assert.equal(adaptiveTeachingPromptForSession(session(dir)), '');

      // 普通宿主会话、非学习区目录不注入。
      assert.equal(adaptiveTeachingPromptForSession('host-session-1'), '');
      assert.equal(adaptiveTeachingPromptForSession({ id: 'deepstudy-qa-x', header: { cwd: path.join(os.tmpdir(), 'not-a-study-area') } }), '');

      // 个性化总开关关闭：整段不注入。
      setStudyMode(dir, SESSION, 'quiz');
      await fs.writeFile(path.join(dir, '.deepstudy', 'memory-context.json'), JSON.stringify({ version: 1, enabled: false }));
      assert.equal(adaptiveTeachingPromptForSession(session(dir)), '');

      // 自适应开关关闭：也不注入。
      await fs.writeFile(path.join(dir, '.deepstudy', 'memory-context.json'), JSON.stringify({ version: 1, enabled: true }));
      await fs.writeFile(path.join(dir, '.deepstudy', 'teaching-strategy.json'), JSON.stringify({ version: 1, enabled: false }));
      assert.equal(adaptiveTeachingPromptForSession(session(dir)), '');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('自适应教学段：优先复习只取已生效薄弱点，已解决/待确认只进「不要再当薄弱点」', async () => {
  const dir = await workspace();
  try {
    await writeEvents(dir, canStretch());
    await writeLifecycle(dir, [
      { id: 'mem-active', content: '「进程调度」的时间片切换还没弄清。', status: 'active', evidenceCount: 3 },
      { id: 'mem-resolved', content: '「缺页中断」已经解决了。', status: 'resolved', evidenceCount: 4 },
      { id: 'mem-candidate', content: '「死锁」可能是薄弱点。', status: 'candidate', evidenceCount: 2 },
      { id: 'mem-uncertain', content: '「文件系统」判断有矛盾。', status: 'uncertain', evidenceCount: 1 },
    ]);
    await withHome(dir, async () => {
      setStudyMode(dir, SESSION, 'quiz');
      const prompt = adaptiveTeachingPromptForSession(session(dir));
      assert.match(prompt, /优先复习：「进程调度」的时间片切换还没弄清。（3 条证据）/);
      const avoidLine = prompt.split('\n').find(line => line.startsWith('- 不要再当成当前薄弱点：')) || '';
      assert.match(avoidLine, /「缺页中断」已经解决了。（用户确认已解决）/);
      assert.match(avoidLine, /「死锁」可能是薄弱点。（待确认，未经用户确认）/);
      assert.match(avoidLine, /「文件系统」判断有矛盾。（证据不一致，待复核）/);
      assert.equal(avoidLine.includes('进程调度'), false, '已生效的薄弱点只进优先复习');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆路由：teaching-strategy 与设置读写都走真实派生', async () => {
  const dir = await workspace();
  try {
    await writeEvents(dir, needsSupport());
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const read = await (await call({ op: 'teaching-strategy', scenario: 'practice' })).json();
      assert.equal(read.ok, true);
      assert.equal(read.data.strategy.depth, 'deep');
      assert.equal(read.data.strategy.evidence.events, 12);
      assert.equal(read.data.settings.enabled, true);

      const off = await (await call({ op: 'teaching-strategy-settings', settings: { enabled: false } })).json();
      assert.equal(off.data.settings.enabled, false);
      const after = await (await call({ op: 'teaching-strategy' })).json();
      assert.equal(after.data.strategy.enabled, false);
      assert.equal(after.data.strategy.adaptive, false);

      const back = await (await call({ op: 'teaching-strategy-settings', settings: { enabled: true } })).json();
      assert.equal(back.data.settings.enabled, true);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆路由：按课程收窄时别的课程事件不参与策略', async () => {
  const dir = await workspace();
  try {
    await writeEvents(dir, [
      ...needsSupport(),
      ...Array.from({ length: 12 }, (_, index) => answer(index + 1, { skill: skill('math', 'm1', '极限'), id: `m-${index + 1}` })),
    ]);
    await withHome(dir, async () => {
      const strategy = await teachingStrategy(dir, { scope: 'subject', subjectSlug: 'math', scenario: 'practice' });
      assert.equal(strategy.evidence.events, 12);
      assert.equal(strategy.depth, 'brief', '数学这边全是独立答对，可以少铺垫');
      assert.equal(strategy.scope, 'subject');
      assert.equal(strategy.subjectSlug, 'math');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('策略常量与提示词段的位置稳定', () => {
  assert.equal(ADAPTIVE_SECTION, 'deepstudy:adaptive-teaching');
  assert.ok(ADAPTIVE_ORDER > 10252, '排在教学记忆之后');
});
