/* DeepStudy · RC5.4 教学提示词接入
   ─────────────────────────────────────────────────────────────────────────────
   系统提示里的记忆段必须：按学习模式选场景、尊重预算与个性化开关、
   只带已生效的长期记忆，普通会话不注入。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { setStudyMode } from '../../lib/loop/study-modes.ts';
import { scenarioForStudyMode, selectMemoryContextSync } from '../../lib/loop/memory-context.ts';
import { TEACHING_MEMORY_ORDER, TEACHING_MEMORY_SECTION, teachingMemoryPromptForSession } from '../../lib/loop/teaching-context.ts';

const SESSION = 'deepstudy-area-11111111-1111-4111-8111-111111111111';

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-teach-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
  return dir;
}

async function withWorkspace(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-teach-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const session = cwd => ({ id: SESSION, header: { cwd } });

async function writeMemory(dir, lines) {
  await fs.writeFile(path.join(dir, '.learning', 'MEMORY.yaml'), lines.join('\n') + '\n');
}

async function writeLifecycle(dir, items) {
  await fs.writeFile(path.join(dir, '.deepstudy', 'memory-lifecycle.json'), JSON.stringify({ version: 1, items }, null, 2));
}

async function writeSettings(dir, settings) {
  await fs.writeFile(path.join(dir, '.deepstudy', 'memory-context.json'), JSON.stringify({ version: 1, enabled: true, budget: 1500, scenario: 'explain', disabledLayers: [], ...settings }, null, 2));
}

function lifeItem(patch) {
  const now = new Date().toISOString();
  return {
    id: 'mem-weakness', content: '「进程调度」的时间片切换还没弄清。', key: '易错点', kind: 'weakness',
    scope: 'node', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度',
    source: 'evidence', status: 'active', evidenceIds: ['e1', 'e2'], evidenceCount: 2,
    sessionId: 's1', note: '', createdAt: now, updatedAt: now, lastConfirmedAt: now,
    ...patch,
  };
}

test('教学记忆段：按模式选场景，只带手写记忆与已生效条目', async () => {
  const dir = await workspace();
  try {
    await writeMemory(dir, [
      '# 学习者记忆',
      '我是谁:',
      '  现有技能: 会一点 Python',
      '教学偏好:',
      '  有效的讲法: 先给例子再讲定义',
      '学习习惯:',
      '  可投入时间: 每天晚上 40 分钟',
      '积累:',
      '  复习节奏: 先合上书复述',
    ]);
    await writeLifecycle(dir, [
      lifeItem({}),
      lifeItem({ id: 'mem-candidate', content: '待确认的候选不该出现在提示词里。', status: 'candidate' }),
      lifeItem({ id: 'mem-resolved', content: '已经解决的知识点不再提醒。', status: 'resolved' }),
    ]);
    await withWorkspace(dir, async () => {
      setStudyMode(dir, SESSION, 'quiz');
      const prompt = teachingMemoryPromptForSession(session(dir));
      assert.match(prompt, /【教学记忆 · 场景：习题训练/);
      assert.match(prompt, /进程调度/);
      assert.match(prompt, /先给例子再讲定义/);
      assert.match(prompt, /每天晚上 40 分钟/);
      assert.equal(prompt.includes('先合上书复述'), false, '「积累」按既有约定不进注入');
      assert.equal(prompt.includes('待确认的候选'), false);
      assert.equal(prompt.includes('已经解决的知识点'), false);
      assert.match(prompt, /只在确实相关时使用/, '提示词要告诉模型别硬套');

      setStudyMode(dir, SESSION, 'course-design');
      assert.match(teachingMemoryPromptForSession(session(dir)), /场景：新课程/);
      setStudyMode(dir, SESSION, 'chat');
      assert.match(teachingMemoryPromptForSession(session(dir)), /场景：知识讲解/);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('教学记忆段：预算截断、逐层关闭、总开关与普通会话', async () => {
  const dir = await workspace();
  try {
    const long = Array.from({ length: 24 }, (_, index) => `讲法${index + 1}: 先给一个生活里的例子，再写出定义，最后对照一道题说明边界与例外情况，确认我真的理解。`);
    await writeMemory(dir, [
      '教学偏好:',
      ...long.map(line => `  ${line}`),
      '积累:',
      '  复习节奏: 先合上书复述',
    ]);
    await writeLifecycle(dir, [lifeItem({})]);
    await withWorkspace(dir, async () => {
      setStudyMode(dir, SESSION, 'solve');
      await writeSettings(dir, { budget: 500 });
      const prompt = teachingMemoryPromptForSession(session(dir));
      assert.match(prompt, /场景：习题训练｜预算 500 tokens/);
      const bullets = prompt.split('\n').filter(line => line.startsWith('- '));
      assert.ok(bullets.length > 0);
      assert.ok(bullets.length < 25, '超预算的条目要被截掉');
      assert.match(prompt, /进程调度/, '薄弱点在习题场景优先进入预算');

      await writeSettings(dir, { budget: 1500, disabledLayers: ['weakness'] });
      const withoutWeakness = teachingMemoryPromptForSession(session(dir));
      assert.equal(withoutWeakness.includes('进程调度'), false, '关掉的层不注入');

      await writeSettings(dir, { budget: 1500, enabled: false });
      assert.equal(teachingMemoryPromptForSession(session(dir)), '', '个性化关闭时整段不注入');

      await writeSettings(dir, { budget: 1500 });
      assert.equal(teachingMemoryPromptForSession('host-session-1'), '', '普通宿主会话不注入');
      assert.equal(teachingMemoryPromptForSession({ id: 'deepstudy-qa-x', header: { cwd: path.join(os.tmpdir(), 'not-a-study-area') } }), '', '不在学习区目录的会话不注入');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('教学记忆段：模式到场景的映射与常量稳定', () => {
  assert.equal(scenarioForStudyMode('quiz'), 'practice');
  assert.equal(scenarioForStudyMode('solve'), 'practice');
  assert.equal(scenarioForStudyMode('course-design'), 'new-course');
  assert.equal(scenarioForStudyMode('ask'), 'explain');
  assert.equal(scenarioForStudyMode('nope'), 'explain');
  assert.equal(TEACHING_MEMORY_SECTION, 'deepstudy:teaching-memory');
  assert.ok(TEACHING_MEMORY_ORDER > 10251, '排在模式与学习区之后');
});

test('同步选择与异步预览共用同一套打分与预算口径', async () => {
  const dir = await workspace();
  try {
    await writeMemory(dir, ['教学偏好:', '  有效的讲法: 先给例子再讲定义', '积累:', '  复习节奏: 先合上书复述']);
    await writeLifecycle(dir, [lifeItem({})]);
    await withWorkspace(dir, async () => {
      await writeSettings(dir, { budget: 500, scenario: 'practice' });
      const sync = selectMemoryContextSync(dir, { scenario: 'practice' });
      assert.equal(sync.enabled, true);
      assert.equal(sync.budget, 500);
      assert.equal(sync.scenario, 'practice');
      assert.equal(sync.items[0].layer, 'weakness', '习题场景先选薄弱点');
      assert.ok(sync.usedTokens <= 500);
      assert.equal(sync.totalCandidates, 2);
      assert.ok(sync.excluded.every(item => typeof item.reason === 'string'));
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
