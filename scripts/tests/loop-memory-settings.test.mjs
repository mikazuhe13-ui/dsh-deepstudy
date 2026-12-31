/* DeepStudy · 记忆设置：读四节、按节保存、旧格式迁移（`memory-settings.ts` × `routes.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   这一份盯三件事：
   1. 没建过记忆时读出四节骨架，保存后落成 MEMORY.yaml；
   2. 保存只换正文：文件抬头、节间注释、没提交的节都原样保留，「积累」不进注入；
   3. 旧格式 MEMORY.md 能读、能迁移，迁移前拒绝编辑。 */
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-mem-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-mem-home-'));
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

test('记忆设置：空工作区读出四节骨架，保存后落成 MEMORY.yaml', async () => {
  const dir = await workspace();
  try {
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const read = await (await call({ op: 'read' })).json();
      assert.equal(read.ok, true);
      assert.equal(read.data.memory.present, false);
      assert.equal(read.data.memory.file, '.learning/MEMORY.yaml');
      assert.deepEqual(read.data.memory.sections.map(item => item.heading), ['我是谁', '教学偏好', '学习习惯', '积累']);
      assert.equal(read.data.memory.injectable, '');

      const saved = await (await call({
        op: 'save',
        sections: [
          { heading: '我是谁', body: '现有技能:\n  - TypeScript' },
          { heading: '教学偏好', body: '有效的讲法:\n  - 先给一个反例再讲原理' },
        ],
      })).json();
      assert.equal(saved.ok, true);
      assert.equal(saved.data.memory.present, true);
      assert.match(saved.data.memory.injectable, /TypeScript/);
      assert.match(saved.data.memory.injectable, /反例/);

      const text = await fs.readFile(path.join(dir, '.learning', 'MEMORY.yaml'), 'utf8');
      assert.match(text, /^# 学习者记忆/m);
      assert.match(text, /学习习惯:/);
      assert.match(text, /积累: \{\}/);

      // 不认识的节名与重复提交都拒绝，别把记忆写成别的形状。
      const unknown = await (await call({ op: 'save', sections: [{ heading: '我是谁呀', body: '' }] })).json();
      assert.equal(unknown.ok, false);
      assert.equal(unknown.error.code, 'memory-section');
      const duplicated = await (await call({
        op: 'save',
        sections: [{ heading: '我是谁', body: '' }, { heading: '我是谁', body: '现有技能: []' }],
      })).json();
      assert.equal(duplicated.ok, false);
      assert.equal(duplicated.error.code, 'memory-section');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆设置：只换正文，抬头与节间注释保留，积累不进注入', async () => {
  const dir = await workspace();
  const file = path.join(dir, '.learning', 'MEMORY.yaml');
  try {
    await fs.writeFile(file, [
      '# 文件抬头：我自己的说明', '',
      '我是谁:', '  现有技能: []', '',
      '# 这条注释属于积累这一节', '积累:', '  先动手: 先跑最小例子再补理论', '',
    ].join('\n'));
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const before = await (await call({ op: 'read' })).json();
      const accum = before.data.memory.sections.find(item => item.heading === '积累');
      assert.equal(accum.entries[0].key, '先动手');
      assert.equal(accum.injectable, false);

      const saved = await (await call({
        op: 'save',
        sections: [{ heading: '我是谁', body: '现有技能:\n  - Rust' }],
      })).json();
      assert.equal(saved.ok, true);
      const text = await fs.readFile(file, 'utf8');
      assert.match(text, /# 文件抬头：我自己的说明/);
      assert.match(text, /# 这条注释属于积累这一节/);
      assert.match(text, /先动手: 先跑最小例子再补理论/);
      // 没提交的节不凭空造出来（这份文件本来就没有「教学偏好」）。
      assert.doesNotMatch(text, /教学偏好:/);

      // 积累的条目永远不会出现在注入投影里。
      assert.match(saved.data.memory.injectable, /Rust/);
      assert.doesNotMatch(saved.data.memory.injectable, /先动手/);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆提炼：从最近一次会话数出候选，别的会话不混进来', async () => {
  const dir = await workspace();
  try {
    await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
    const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
    const skill = { subject: { slug: 'os', title: '操作系统' }, nodeId: 'n1', nodeTitle: '进程调度' };
    const events = [
      { version: 1, id: 'e0', type: 'review.answer', at: at(200), sessionId: 's0', skill: { subject: { slug: 'os' }, nodeId: 'n1', nodeTitle: '进程调度' }, itemId: 'i0', question: '上一场会话的错题', correct: false, confidence: 'sure' },
      { version: 1, id: 'e1', type: 'lesson.read', at: at(50), sessionId: 's1', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度' },
      { version: 1, id: 'e2', type: 'review.answer', at: at(40), sessionId: 's1', skill, itemId: 'i1', question: '时间片轮转在什么时候切换进程？', correct: false, confidence: 'sure' },
      { version: 1, id: 'e2b', type: 'review.answer', at: at(25), sessionId: 's1', skill, itemId: 'i3', question: '后一次错的题：就绪队列的排序依据？', correct: false, confidence: 'sure' },
      { version: 1, id: 'e2c', type: 'review.answer', at: at(24), sessionId: 's1', skill, itemId: 'i3', question: '后一次错的题：就绪队列的排序依据？', correct: true, retry: true, confidence: 'sure' },
      { version: 1, id: 'e3', type: 'review.answer', at: at(30), sessionId: 's1', skill, itemId: 'i2', question: '就绪队列里排的是谁？', correct: true, usedHint: true, confidence: 'unsure' },
      { version: 1, id: 'e4', type: 'recall.submit', at: at(20), sessionId: 's1', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度', grade: 'again' },
    ];
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const result = await (await call({ op: 'distill' })).json();
      assert.equal(result.ok, true);
      const session = result.data.session;
      assert.equal(session.sessionId, 's1');
      assert.equal(session.events, 6, '只数本次会话，不含上一场');
      assert.equal(session.ignoredRetries, 1, '立即重做照实说忽略了几次');
      assert.deepEqual(session.nodes, ['进程调度']);
      const keys = session.candidates.map(item => item.key);
      assert.ok(keys.includes('提示依赖'));
      assert.ok(keys.includes('易错点'));
      assert.ok(keys.includes('复习节奏'));
      const wrong = session.candidates.find(item => item.key === '易错点');
      assert.match(wrong.content, /错了 2 次、涉及 2 道题/);
      assert.match(wrong.content, /后一次错的题/, '最近错题按时间取最新，不是最早那道');
      assert.match(wrong.evidence, /立即重试答对 1 次/);
      assert.doesNotMatch(wrong.content, /上一场会话/, '不把别的会话的错题算进来');
      assert.ok(session.candidates.every(item => item.evidence), '每条候选都带事实依据');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆并发：不同节自动合并，同一节被别处改过回 409 且不覆盖', async () => {
  const dir = await workspace();
  try {
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const first = await (await call({ op: 'save', sections: [{ heading: '我是谁', body: '现有技能:\n  - TypeScript' }] })).json();
      assert.equal(first.ok, true);
      const base = first.data.memory;
      assert.ok(base.revision, '读到的记忆带内容版本');
      const who = base.sections.find(item => item.heading === '我是谁').body;
      const prefs = base.sections.find(item => item.heading === '教学偏好').body;

      // 窗口 A：改「我是谁」
      const a = await (await call({
        op: 'save', baseRevision: base.revision,
        sections: [{ heading: '我是谁', body: '现有技能:\n  - Rust', originalBody: who }],
      })).json();
      assert.equal(a.ok, true);

      // 窗口 B：还拿着旧版本，但改的是没被动过的「教学偏好」→ 自动合并
      const b = await (await call({
        op: 'save', baseRevision: base.revision,
        sections: [{ heading: '教学偏好', body: '有效的讲法:\n  - 先给反例', originalBody: prefs }],
      })).json();
      assert.equal(b.ok, true);
      const merged = await fs.readFile(path.join(dir, '.learning', 'MEMORY.yaml'), 'utf8');
      assert.match(merged, /Rust/);
      assert.match(merged, /先给反例/);

      // 窗口 C：拿旧版本改「我是谁」——这一节在别处已经改过，409，且磁盘不被覆盖
      const c = await (await call({
        op: 'save', baseRevision: base.revision,
        sections: [{ heading: '我是谁', body: '现有技能:\n  - Go', originalBody: who }],
      })).json();
      assert.equal(c.ok, false);
      assert.equal(c.error.code, 'memory-conflict');
      assert.deepEqual(c.conflicts, ['我是谁']);
      assert.match(c.memory.sections.find(item => item.heading === '我是谁').body, /Rust/);
      assert.doesNotMatch(await fs.readFile(path.join(dir, '.learning', 'MEMORY.yaml'), 'utf8'), /Go/);
    });
    const client = await fs.readFile(new URL('../../lib/loop/client/memory.js', import.meta.url), 'utf8');
    assert.match(client, /baseRevision/);
    assert.match(client, /originalBody/);
    assert.match(client, /memory-conflict/);
    assert.match(client, /changedFromBase/, '冲突覆盖只提交本窗口真正改过的节');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆并发：陈旧锁会被清掉，不会把记忆永久锁死', async () => {
  const dir = await workspace();
  try {
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const lock = path.join(dir, '.learning', '.MEMORY.lock');
      await fs.writeFile(lock, 'stale');
      const old = new Date(Date.now() - 60_000);
      await fs.utimes(lock, old, old);
      const saved = await (await call({ op: 'save', sections: [{ heading: '我是谁', body: '现有技能: []' }] })).json();
      assert.equal(saved.ok, true);
      assert.equal(await fs.stat(lock).then(() => true).catch(() => false), false, '写完后锁要释放');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('记忆设置：旧 MEMORY.md 能读不能改，迁移后转成 MEMORY.yaml', async () => {
  const dir = await workspace();
  const legacy = path.join(dir, '.learning', 'MEMORY.md');
  try {
    await fs.writeFile(legacy, [
      '## 我是谁', '- 现有技能：TypeScript', '',
      '## 教学偏好', '- 有效的讲法：先给反例', '',
    ].join('\n'));
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const read = await (await call({ op: 'read' })).json();
      assert.equal(read.data.memory.legacy, true);
      assert.equal(read.data.memory.present, true);

      const refused = await (await call({ op: 'save', sections: [{ heading: '我是谁', body: '现有技能: []' }] })).json();
      assert.equal(refused.ok, false);
      assert.equal(refused.error.code, 'memory-legacy');

      const migrated = await (await call({ op: 'migrate' })).json();
      assert.equal(migrated.ok, true);
      assert.equal(migrated.data.migration.status, 'migrated');
      assert.equal(migrated.data.memory.legacy, false);
      assert.equal(migrated.data.memory.present, true);
      assert.match(migrated.data.memory.injectable, /反例/);
      const backup = migrated.data.migration.backup;
      assert.ok(backup, '旧文件要改名备份');
      assert.equal(await fs.stat(backup).then(() => true), true);
      assert.equal(await fs.stat(legacy).then(() => true).catch(() => false), false, '旧文件已改名');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
