/* DeepStudy · 动态学习画像：行为统计、认知指标、证据门槛与可重算缓存
   ─────────────────────────────────────────────────────────────────────────────
   画像只从三类学习事件派生：review.answer / recall.submit / lesson.read。
   每项指标都要带 sampleSize 与 confidence；没有证据就是 null，不拿 0 冒充差表现。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-profile-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-profile-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return await run(home);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();
const skill = (slug, nodeId, nodeTitle) => ({ subject: { slug, title: slug === 'os' ? '操作系统' : '数学' }, nodeId, nodeTitle });

function answer(index, at, patch) {
  return {
    version: 1, id: `e-${index}`, type: 'review.answer', at, sessionId: 's1',
    skill: skill('os', 'n1', '进程调度'), itemId: 'i1', itemKind: 'original',
    question: '时间片轮转在什么时候切换？', correct: true, confidence: 'sure',
    ...patch,
  };
}

test('动态画像：独立/提示/迁移/自信偏差分开算，样本不足如实标注', async () => {
  const dir = await workspace();
  try {
    const events = [
      answer(1, daysAgo(3), { correct: false, confidence: 'sure' }),
      answer(2, daysAgo(3), { itemId: 'i2', correct: false, confidence: 'sure' }),
      answer(3, daysAgo(2), { itemId: 'i1', correct: true }),
      answer(4, daysAgo(2), { itemId: 'i3', correct: true, usedHint: true }),
      { version: 1, id: 'e-5', type: 'review.answer', at: daysAgo(1), sessionId: 's1', skill: skill('os', 'n2', '文件系统'), itemId: 'i4', itemKind: 'original', correct: true, confidence: 'sure' },
      { version: 1, id: 'e-6', type: 'review.answer', at: daysAgo(1), sessionId: 's1', skill: skill('os', 'n2', '文件系统'), itemId: 'i5', itemKind: 'original', correct: true, confidence: 'unsure' },
      answer(7, daysAgo(1), { itemId: 'i6', itemKind: 'variant', correct: false, confidence: 'sure' }),
      answer(8, daysAgo(1), { itemId: 'i6', itemKind: 'variant', correct: true, retry: true }),
      { version: 1, id: 'e-9', type: 'recall.submit', at: daysAgo(2), sessionId: 's1', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度', grade: 'hard' },
      { version: 1, id: 'e-10', type: 'lesson.read', at: daysAgo(3), sessionId: 's1', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度', activeMs: 600_000 },
      { version: 1, id: 'e-11', type: 'system.sync', at: daysAgo(1) },
    ];
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const result = await (await call({ op: 'profile' })).json();
      assert.equal(result.ok, true);
      const profile = result.data.profile;
      assert.equal(profile.scope, 'global');
      assert.equal(profile.behavior.answers, 7, '立即重做不算独立作答');
      assert.equal(profile.behavior.independentCorrect, 3);
      assert.equal(profile.behavior.hints, 1);
      assert.equal(profile.behavior.wrong, 3);
      assert.equal(profile.behavior.retries, 1);
      assert.equal(profile.behavior.recallSubmits, 1);
      assert.equal(profile.behavior.reads, 1);
      assert.ok(profile.behavior.readMinutes >= 10, '阅读停留换算成分钟');
      assert.equal(profile.events, 10, '系统事件不进画像');

      const metric = id => profile.metrics.find(row => row.id === id);
      assert.equal(metric('independentRate').value, Math.round(3 / 7 * 1000) / 1000);
      assert.equal(metric('independentRate').sampleSize, 7);
      assert.equal(metric('independentRate').confidence, 'low', '7 条证据 = 初步观察');
      assert.equal(metric('hintDependency').sampleSize, 7);
      assert.equal(metric('transferRate').sampleSize, 1);
      assert.equal(metric('transferRate').confidence, 'insufficient');
      assert.equal(metric('confidenceBias').sampleSize, 6, '只算选了「确定」的作答');
      assert.equal(metric('confidenceBias').value, Math.round(3 / 6 * 1000) / 1000);
      assert.equal(metric('stability').sampleSize, 3);
      assert.equal(metric('stability').value, 0);
      assert.equal(metric('errorRecurrence').sampleSize, 1);
      assert.equal(metric('recallRate').value, 0);
      assert.equal(profile.trend.direction, 'unknown', '只有一个 7 天窗口时不编趋势');

      const cachePath = path.join(dir, '.deepstudy', 'cache', 'learning-profile.json');
      assert.equal(await fs.stat(cachePath).then(() => true).catch(() => false), true, '派生结果写进可重算缓存');
      const second = await (await call({ op: 'profile' })).json();
      assert.equal(second.data.profile.cache.hit, true);
      const reset = await (await call({ op: 'profile-reset' })).json();
      assert.equal(reset.data.profile.cache.hit, false);
      assert.equal(reset.data.profile.behavior.answers, 7);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('动态画像：按课程与知识点收窄；别的课的证据不混进来', async () => {
  const dir = await workspace();
  try {
    const events = [
      answer(1, daysAgo(2), { correct: true }),
      answer(2, daysAgo(1), { correct: false }),
      { version: 1, id: 'e-3', type: 'review.answer', at: daysAgo(1), sessionId: 's2', skill: skill('math', 'm1', '极限'), itemId: 'x1', itemKind: 'original', correct: true, confidence: 'sure' },
    ];
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const subject = await (await call({ op: 'profile', scope: 'subject', subjectSlug: 'os' })).json();
      assert.equal(subject.data.profile.behavior.answers, 2);
      assert.equal(subject.data.profile.scope, 'subject');
      const node = await (await call({ op: 'profile', scope: 'node', subjectSlug: 'os', nodeId: 'n1' })).json();
      assert.equal(node.data.profile.behavior.answers, 2);
      assert.equal(node.data.profile.nodeTitle, '进程调度');
      const math = await (await call({ op: 'profile', scope: 'subject', subjectSlug: 'math' })).json();
      assert.equal(math.data.profile.behavior.answers, 1);
      const missing = await (await call({ op: 'profile', scope: 'node', subjectSlug: 'os' })).json();
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'profile-scope');
      const empty = await (await call({ op: 'profile', scope: 'subject', subjectSlug: 'chemistry' })).json();
      assert.equal(empty.data.profile.empty, true);
      assert.equal(empty.data.profile.metrics[0].value, null, '没有证据就是 null');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('动态画像：学习者画像与记忆分节进入五层，不把空值写成结论', async () => {
  const dir = await workspace();
  try {
    await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.learning', 'MEMORY.yaml'),
      ['# 学习者记忆', '我是谁:', '  现有技能: 会一点 Python', '', '教学偏好:', '  有效的讲法: 先给例子再讲定义', '', '学习习惯:', '  可投入时间: []', '', '积累:', '  复习节奏: 先合上书复述'].join('\n') + '\n',
    );
    await fs.writeFile(path.join(dir, '.deepstudy', 'profile.json'), JSON.stringify({
      version: 1, goal: '把操作系统补到能考试', examDate: '', explanationStyle: '多用图', traps: [], updatedAt: daysAgo(1),
    }));
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const result = await (await call({ op: 'profile' })).json();
      const layers = result.data.profile.layers;
      assert.deepEqual(layers.basic.map(entry => entry.text), ['现有技能：会一点 Python', '学习目标：把操作系统补到能考试']);
      assert.deepEqual(layers.preference.map(entry => entry.text), ['有效的讲法：先给例子再讲定义', '讲解偏好：多用图']);
      assert.deepEqual(layers.accumulation.map(entry => entry.text), ['复习节奏：先合上书复述']);
      assert.equal(result.data.profile.empty, false, '有手写画像就不是空页面');
      assert.equal(result.data.profile.behavior.answers, 0);
      assert.equal(result.data.profile.behavior.completionRate, null);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
