/* DeepStudy · 记忆历史与显式会话：旧内容留档、恢复可回退、按 sessionId 提炼
   ─────────────────────────────────────────────────────────────────────────────
   历史目录约定在 `<workspace>/.deepstudy/memory-history/`（插件派生数据），
   恢复操作先给当前内容留一条 `restore` 快照，避免「恢复错了就回不去」。 */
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-hist-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-hist-home-'));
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

test('记忆历史：保存前留旧版、可查看可恢复，恢复本身也留档', async () => {
  const dir = await workspace();
  try {
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const first = await (await call({ op: 'save', sections: [{ heading: '我是谁', body: '现有技能:\n  - TypeScript' }] })).json();
      assert.equal(first.ok, true);
      // 第一次保存时文件本来不存在：没有旧内容可留，历史为空。
      let history = await (await call({ op: 'history' })).json();
      assert.equal(history.data.history.revisions.length, 0);
      assert.equal(history.data.history.dir, '.deepstudy/memory-history');

      const who = first.data.memory.sections.find(item => item.heading === '我是谁').body;
      const second = await (await call({
        op: 'save', baseRevision: first.data.memory.revision,
        sections: [{ heading: '我是谁', body: '现有技能:\n  - Rust', originalBody: who }],
      })).json();
      assert.equal(second.ok, true);

      history = await (await call({ op: 'history' })).json();
      assert.equal(history.data.history.revisions.length, 1);
      const record = history.data.history.revisions[0];
      assert.equal(record.source, 'user');
      assert.deepEqual(record.changedSections, ['我是谁']);

      const read = await (await call({ op: 'history-read', id: record.id })).json();
      assert.match(read.data.content, /TypeScript/);

      // 恢复必须带当前版本：不带 / 带旧版本都不许直接盖掉最新内容。
      const noRevision = await (await call({ op: 'restore', id: record.id })).json();
      assert.equal(noRevision.ok, false);
      assert.equal(noRevision.error.code, 'memory-revision');
      const stale = await (await call({ op: 'restore', id: record.id, baseRevision: first.data.memory.revision })).json();
      assert.equal(stale.ok, false);
      assert.equal(stale.error.code, 'memory-conflict');
      assert.match(stale.memory.sections.find(item => item.heading === '我是谁').body, /Rust/, '冲突时不覆盖最新内容');
      assert.match(await fs.readFile(path.join(dir, '.learning', 'MEMORY.yaml'), 'utf8'), /Rust/);

      const restored = await (await call({
        op: 'restore', id: record.id, baseRevision: second.data.memory.revision,
      })).json();
      assert.equal(restored.ok, true);
      const text = await fs.readFile(path.join(dir, '.learning', 'MEMORY.yaml'), 'utf8');
      assert.match(text, /TypeScript/);
      assert.doesNotMatch(text, /Rust/);
      assert.equal(restored.data.history.revisions[0].source, 'restore', '恢复操作本身也留了一份备份');

      const missing = await (await call({ op: 'history-read', id: 'nope-nope' })).json();
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'memory-history');

      const cleared = await (await call({ op: 'history-clear' })).json();
      assert.equal(cleared.data.history.revisions.length, 0);
      assert.equal(await fs.stat(path.join(dir, '.deepstudy', 'memory-history', 'manifest.json')).then(() => true).catch(() => false), false);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('会话列表与指定会话提炼：选哪一场就只数哪一场', async () => {
  const dir = await workspace();
  try {
    await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
    const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
    const skill = (nodeId, nodeTitle) => ({ subject: { slug: 'os' }, nodeId, nodeTitle });
    const events = [
      { version: 1, id: 'a1', type: 'review.answer', at: at(30), sessionId: 's1', skill: skill('n1', '进程调度'), itemId: 'i1', question: '时间片轮转在什么时候切换？', correct: false, confidence: 'sure' },
      { version: 1, id: 'b1', type: 'review.answer', at: at(10), sessionId: 's2', skill: skill('n2', '文件系统'), itemId: 'i2', question: 'inode 里存了什么？', correct: true, usedHint: true, confidence: 'sure' },
    ];
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const sessions = await (await call({ op: 'sessions' })).json();
      assert.equal(sessions.data.sessions.length, 2);
      assert.equal(sessions.data.sessions[0].sessionId, 's2', '最近的会话排最前');
      assert.deepEqual(sessions.data.sessions[0].nodes, ['文件系统']);

      const older = await (await call({ op: 'distill', sessionId: 's1' })).json();
      assert.equal(older.data.session.sessionId, 's1');
      assert.deepEqual(older.data.session.nodes, ['进程调度']);
      assert.doesNotMatch(older.data.session.candidates.map(item => item.content).join(' '), /文件系统/);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
