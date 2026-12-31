import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validZone, resolveZone } from '../../lib/loop/domain.ts';
import { LoopStore } from '../../lib/loop/store.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const T0 = '2026-12-15T07:00:00.000Z';
const op = () => randomUUID();

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-coach-'));
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 已学完\n');
  const quiz = { '矩阵乘法的维度': [{ kind: '客观题', q: 'A 为 2×3，B 为 3×4，AB 的维度？', opts: ['2×3', '2×4', '3×3', '3×4'], ans: 1, why: '内维同为 3，外维为 2×4。' }] };
  await fs.writeFile(path.join(subject, 'lessons', '01-n1.quiz.json'), JSON.stringify(quiz));
  let now = new Date(T0);
  const store = new LoopStore({ workspace: dir, now: () => new Date(now), id: randomUUID });
  const snapshot = await store.snapshot();
  const orig = snapshot.originals[0];
  await store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 's1' });
  const overview = await store.overview('UTC');
  const skill = overview.weakSkills.find(s => s.evidenceCount > 0);
  return { dir, store, skill };
}

/** 错题本入口的夹具：与上面同一门课，但第一题故意答错，留下一组真实错题。 */
async function mistakeFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-mistake-'));
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 已学完\n');
  const quiz = { '矩阵乘法的维度': [{ kind: '客观题', q: 'A 为 2×3，B 为 3×4，AB 的维度？', opts: ['2×3', '2×4', '3×3', '3×4'], ans: 1, why: '内维同为 3，外维为 2×4。' }] };
  await fs.writeFile(path.join(subject, 'lessons', '01-n1.quiz.json'), JSON.stringify(quiz));
  const store = new LoopStore({ workspace: dir, now: () => new Date(T0), id: randomUUID });
  const snapshot = await store.snapshot();
  const orig = snapshot.originals[0];
  await store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: (orig.correctIndex + 1) % 4, confidence: 'sure', sessionId: 'm1' });
  const group = (await store.mistakes()).groups[0];
  return { dir, store, group };
}

async function withWorkspace(dir, run) {  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('zone: strict validator stays strict; route resolver falls back for missing or stale zones', async () => {
  assert.equal(validZone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.throws(() => validZone(undefined));
  for (const raw of [undefined, '', '__proto__', 'Mars/Olympus']) {
    const zone = resolveZone(raw);
    assert.equal(validZone(zone), zone);
  }
  const f = await fixture();
  assert.equal((await f.store.overview('Asia/Shanghai')).timezone, 'Asia/Shanghai');
  assert.equal(validZone((await f.store.overview(undefined)).timezone), (await f.store.overview(undefined)).timezone);
  assert.equal(validZone((await f.store.overview('Mars/Olympus')).timezone), (await f.store.overview('Mars/Olympus')).timezone);
});

test('coach: missing timezone no longer collapses into the generic 500; no model is a reported 503', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const res = await handleLoopRoute('coach', post('coach', { skillId: f.skill.skillId }), {});
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'coach-unavailable');
    assert.match(body.error.message, /模型/);
    assert.doesNotMatch(body.error.message, /暂时无法完成这次操作/);
  });
});

test('coach: creates a real coach-preset session, injects memory/lesson and wakes it with a followup kickoff', async () => {
  const f = await fixture();
  assert.ok(Array.isArray(f.skill.sourceQuestionIds) && f.skill.sourceQuestionIds.length > 0, 'overview weakSkills expose citable source question ids');
  await withWorkspace(f.dir, async () => {
    const seen = { create: null, mounted: null, renamed: null, injected: [], followed: [], resolved: [] };
    let acquired = 0;
    const presets = {
      async resolve(id) { seen.resolved.push(id); if (id === 'coach') return { id: 'coach' }; throw new Error(`no preset ${id}`); },
      async mount(agentCtx, id) { seen.mounted = { ctx: agentCtx, id }; },
      async acquireScope() { acquired += 1; return { async dispose() {} }; },
    };
    const services = {
      agentPresets: presets,
      agents: {
        async create(options) { seen.create = options; await options.setup({ name: 'agent-ctx' }); return { agent: { session: { id: options.sessionId }, inject: message => seen.injected.push(message), followup: message => seen.followed.push(message) } }; },
      },
      sessionTitle: { rename(session, title) { seen.renamed = { session, title }; } },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
      llm: { listProviders: () => [{ id: 'deepseek' }] },
    };
    const res = await handleLoopRoute('coach', post('coach', { skillId: f.skill.skillId, timezone: 'Asia/Shanghai' }), services);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.data.available, true);
    assert.match(body.data.sessionId, /^deepstudy-coach-[0-9a-f-]{36}$/);
    assert.equal(body.data.skillId, f.skill.skillId);
    assert.equal(body.data.renamed, true);
    assert.equal(body.data.started, true);
    assert.equal(acquired, 1, 'preset scope acquired and released once');
    assert.equal(seen.create.meta.cwd, f.dir);
    assert.equal(seen.create.meta.agentPreset, 'coach', 'coach route binds the real coach preset, never silently learning');
    assert.deepEqual(seen.resolved, ['coach']);
    assert.deepEqual(seen.create.agentOptions, { provider: 'deepseek', model: 'deepseek-chat' });
    assert.equal(seen.mounted.id, 'coach');
    assert.equal(seen.renamed.session.id, body.data.sessionId);
    assert.equal(seen.renamed.title, `学习教练 · ${f.skill.title}`);
    assert.equal(seen.injected.length, 1, 'the lesson pointer is injected into context (no shared memory in this fixture)');
    assert.match(JSON.stringify(seen.injected[0]), /deepstudy_lesson_read/);
    assert.equal(seen.followed.length, 1, 'exactly one real user turn wakes the new session');
    const kickoff = seen.followed[0];
    assert.equal(kickoff.role, 'user');
    assert.ok(kickoff.id && kickoff.source && kickoff.source.kind === 'user');
    const text = JSON.stringify(kickoff);
    assert.match(text, /学习助手概览/);
    assert.ok(text.includes(f.skill.title), 'kickoff names the chosen skill');
    assert.match(text, /发布/);
  });
});

test('coach: 非法专项配置在创建会话前返回 400', async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.dir, { recursive: true, force: true }));
  const valid = { count: 2, types: ['single'], difficulty: 'mixed', focus: '' };
  await withWorkspace(f.dir, async () => {
    for (const practice of [null, [], '2', {}, ...[
      { count: 1 }, { count: 51 }, { count: 2.5 }, { count: '2' }, { types: [] }, { types: 'single' },
      { types: ['judge', 'judge'] }, { types: ['judge', 'single', 'case'] }, { types: ['constructor'] },
      { types: [['single']] }, { difficulty: 'hard' }, { focus: undefined }, { focus: 1 }, { focus: '字'.repeat(201) },
    ].map(change => ({ ...valid, ...change }))]) {
      const res = await handleLoopRoute('coach', post('coach', { practice }), {});
      assert.equal(res.status, 400, JSON.stringify(practice));
      assert.equal((await res.json()).error.code, 'invalid-practice');
    }
  });
});

test('coach: 指定技能、自动选点和错题本均按专项配额开场', async t => {
  const f = await mistakeFixture();
  t.after(() => fs.rm(f.dir, { recursive: true, force: true }));
  const { skillId } = (await f.store.overview('UTC')).weakSkills[0];
  const { subjectSlug, nodeId, kind } = f.group;
  const turns = [];
  const services = {
    agentPresets: { async resolve(id) { return { id }; }, async mount() {} },
    agents: { async create(options) {
      await options.setup({});
      return { agent: { session: { id: options.sessionId }, inject() {}, followup(message) { turns.push(JSON.stringify(message)); } } };
    } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    llm: { listProviders: () => [{ id: 'deepseek' }] },
  };
  await withWorkspace(f.dir, async () => {
    const start = async (target, practice) => {
      const res = await handleLoopRoute('coach', post('coach', { ...target, practice }), services);
      assert.equal(res.status, 200, JSON.stringify(await res.json()));
      const text = turns.shift();
      assert.match(text, /分层提示.*避免重复.*deepstudy_practice_validate.*deepstudy_practice_publish.*setId.*targetSkill.*count/);
      return text;
    };
    const focus = '矩阵'.repeat(100);
    const skill = await start({ skillId }, { count: 50, types: ['case', 'judge', 'calculation', 'single'], difficulty: 'mixed', focus });
    assert.ok(skill.includes(skillId) && skill.includes(focus));
    assert.match(skill, /共 50 题.*情境应用单选（case）13 题、判断（judge）13 题、计算单选（calculation）12 题、概念单选（single）12 题.*mixed.*正确.*错误/);
    const auto = await start({}, { count: 2, types: ['single'], difficulty: 'gentle', focus: '' });
    assert.match(auto, /自动选择.*概念单选（single）2 题.*每题均为 gentle/);
    const mistake = await start({ origin: 'mistakes', subjectSlug, nodeId, kind }, { count: 3, types: ['calculation', 'judge'], difficulty: 'stretch', focus: '内维' });
    assert.match(mistake, /错题本.*sourceQuestionIds.*计算单选（calculation）2 题、判断（judge）1 题.*每题均为 stretch.*内维/);
    assert.ok(mistake.includes(f.group.lastQuestion));
  });
});

test('coach: a missing coach preset is a reported 503, not a silent downgrade to learning', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const calls = { created: 0, resolved: [] };
    const services = {
      agentPresets: {
        async resolve(id) { calls.resolved.push(id); throw new Error('no preset ' + id); },
        async mount() {},
      },
      agents: { async create() { calls.created += 1; return { agent: {} }; } },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
      llm: { listProviders: () => [{ id: 'deepseek' }] },
    };
    const res = await handleLoopRoute('coach', post('coach', { skillId: f.skill.skillId, timezone: 'UTC' }), services);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'coach-unavailable');
    assert.match(body.error.message, /学习教练/);
    assert.match(body.error.message, /（coach）/);
    assert.deepEqual(calls.resolved, ['coach']);
    assert.equal(calls.created, 0);
  });
});

test('coach: a session that cannot be woken is reported as coach-start-failed with its session id', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const services = {
      agentPresets: { async resolve(id) { return { id }; }, async mount() {} },
      agents: { async create(options) { await options.setup({}); return { agent: { session: { id: options.sessionId }, inject() {} } }; } },
      sessionTitle: { rename() {} },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
      llm: { listProviders: () => [{ id: 'deepseek' }] },
    };
    const res = await handleLoopRoute('coach', post('coach', { skillId: f.skill.skillId, timezone: 'UTC' }), services);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'coach-start-failed');
    assert.match(body.error.message, /不能自动开始对话/);
    assert.match(body.error.sessionId, /^deepstudy-coach-/);
  });
});

test('coach: 错题本入口按「科目 × 节点 × 错因」定位，开场白点名真实错题', async () => {
  const f = await mistakeFixture();
  await withWorkspace(f.dir, async () => {
    const seen = { create: null, resolved: [], renamed: null, followed: [] };
    const services = {
      agentPresets: { async resolve(id) { seen.resolved.push(id); return { id }; }, async mount() {} },
      agents: {
        async create(options) {
          seen.create = options; await options.setup({});
          return { agent: { session: { id: options.sessionId }, inject() {}, followup(message) { seen.followed.push(message); } } };
        },
      },
      sessionTitle: { rename(session, title) { seen.renamed = { session, title }; } },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
      llm: { listProviders: () => [{ id: 'deepseek' }] },
    };
    const res = await handleLoopRoute('coach', post('coach', {
      origin: 'mistakes', subjectSlug: f.group.subjectSlug, nodeId: f.group.nodeId, kind: f.group.kind, timezone: 'UTC',
    }), services);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.data.title, `学习教练 · ${f.group.nodeTitle}`);
    assert.equal(body.data.skillId, null, '错题本入口不假装有单个技能');
    assert.deepEqual(body.data.mistakes, { subjectSlug: f.group.subjectSlug, nodeId: f.group.nodeId, kind: f.group.kind });
    assert.equal(seen.renamed.title, `学习教练 · ${f.group.nodeTitle}`);
    assert.deepEqual(seen.resolved, ['coach']);
    assert.equal(seen.followed.length, 1);
    const text = JSON.stringify(seen.followed[0]);
    assert.match(text, /错题本/);
    assert.ok(text.includes(f.group.lastQuestion), '开场白要引用真实错题题干');
    assert.match(text, /待诊断|连续答错|曾对后错|概念不清|粗心|记忆遗忘|方法误用|实现错误|无法迁移|前置缺失/, '要点名错因，而不是只说「薄弱」');
    assert.match(text, /发布/);
  });
});

test('coach: 错题本组已不存在给 404，定位字段不全给 400', async () => {
  const f = await mistakeFixture();
  await withWorkspace(f.dir, async () => {
    const otherKind = f.group.kind === 'method' ? 'concept' : 'method';
    const missing = await handleLoopRoute('coach', post('coach', { origin: 'mistakes', subjectSlug: f.group.subjectSlug, nodeId: f.group.nodeId, kind: otherKind, timezone: 'UTC' }), {});
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'mistake-not-found');
    const invalid = await handleLoopRoute('coach', post('coach', { origin: 'mistakes', subjectSlug: f.group.subjectSlug }), {});
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'invalid-target');
  });
});

test('session/start: 按 learning 预设真开一条会话，并把开场说明作为第一条用户消息发出去', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const seen = { create: null, resolved: [], followed: [] };
    const services = {
      agentPresets: { async resolve(id) { seen.resolved.push(id); return { id }; }, async mount() {} },
      agents: {
        async create(options) {
          seen.create = options; await options.setup({});
          return { agent: { session: { id: options.sessionId }, followup(message) { seen.followed.push(message); } } };
        },
      },
      sessionTitle: { rename() {} },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
      llm: { listProviders: () => [{ id: 'deepseek' }] },
    };
    const res = await handleLoopRoute('session', post('session', {
      op: 'start', preset: 'learning', subject: '线性代数', titlePrefix: '建课',
      kickoff: '我想从零开始学线性代数，请先搭出课程框架。',
    }), services);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.data.sessionId, seen.create.sessionId);
    assert.equal(body.data.title, '建课 · 线性代数');
    assert.equal(body.data.preset, 'learning');
    assert.equal(body.data.started, true);
    assert.equal(seen.create.meta.agentPreset, 'learning', '冷启动走学习模式预设，不是答疑预设');
    assert.equal(seen.create.meta.cwd, f.dir, '会话的 cwd 就是当前学习区');
    assert.deepEqual(seen.resolved, ['learning']);
    assert.equal(seen.followed.length, 1);
    assert.match(JSON.stringify(seen.followed[0]), /从零开始学线性代数/);
  });
});

test('session/start: 空开场白、未知预设都当场拒绝；没有模型时如实报 503', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const calls = { created: 0 };
    const silent = { agents: { async create() { calls.created += 1; return null; } } };
    const missing = await handleLoopRoute('session', post('session', { op: 'start', kickoff: '   ' }), silent);
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, 'kickoff-required');
    const bad = await handleLoopRoute('session', post('session', { op: 'start', preset: 'qa', kickoff: '做点事' }), silent);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'preset-invalid');
    assert.equal(calls.created, 0, '参数不对时一条会话都不建');
    const noModel = await handleLoopRoute('session', post('session', { op: 'start', kickoff: '做点事' }), silent);
    assert.equal(noModel.status, 503);
    const body = await noModel.json();
    assert.equal(body.error.code, 'model-unavailable');
    assert.equal(body.available, false);
  });
});

test('loop tools: every registered tool declares output { schema, render } and renders its value as text', async () => {
  const { loopToolDefinitions } = await import('../../lib/loop/tools.ts');
  const defs = loopToolDefinitions();
  assert.deepEqual(defs.map(d => d.name).sort(), ['deepstudy_loop_overview', 'deepstudy_practice_publish', 'deepstudy_practice_validate', 'deepstudy_profile_read', 'deepstudy_profile_update']);
  for (const d of defs) {
    assert.equal(typeof d.output, 'object', d.name);
    assert.equal(d.output.schema.type, 'object', d.name);
    assert.equal(typeof d.output.render, 'function', d.name);
    const out = d.output.render({}, { ok: true, value: '学习闭环' });
    assert.deepEqual(out, [{ type: 'text', text: JSON.stringify({ ok: true, value: '学习闭环' }, null, 2) }]);
  }
  const registered = [];
  const { registerLoopTools } = await import('../../lib/loop/tools.ts');
  registerLoopTools({ tools: { register: (d) => { registered.push(d); return () => {}; } }, effect: (mount) => mount() });
  assert.equal(registered.length, 5);
  const validated = await registered.find(d => d.name === 'deepstudy_practice_validate');
  const bad = await validated.execute({ items: [{ angle: 'new-context', question: '题', options: ['A', 'A', 'B', 'C'], correctIndex: 0, explanation: '讲解' }] });
  assert.equal(bad.ok, false);
});


test('recall: 只读视图、提交复述与错误信封；只收 POST', async () => {
  const f = await fixture();
  try {
    await withWorkspace(f.dir, async () => {
      const view = await handleLoopRoute('recall', post('recall', { op: 'view', subjectSlug: 'algebra', nodeId: 'n1' }), {});
      const viewed = await view.json();
      assert.equal(view.status, 200); assert.equal(viewed.ok, true);
      assert.equal(viewed.data.last, null); assert.equal(viewed.data.available, true); assert.equal(viewed.data.nodeTitle, '矩阵乘法');
      const submitted = await handleLoopRoute('recall', post('recall', { op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'hard', text: '矩阵乘法要求内维相同，结果取外维，乘法不满足交换律。' }), {});
      const saved = await submitted.json();
      assert.equal(submitted.status, 200); assert.equal(saved.data.grade, 'hard'); assert.ok(saved.data.dueAt);
      const again = await handleLoopRoute('recall', post('recall', { op: 'view', subjectSlug: 'algebra', nodeId: 'n1' }), {});
      const reread = await again.json();
      assert.equal(reread.data.available, false); assert.equal(reread.data.last.grade, 'hard');
      const bad = await handleLoopRoute('recall', post('recall', { op: 'submit', operationId: op(), subjectSlug: 'algebra', nodeId: 'n1', grade: 'nope', text: '矩阵乘法要求内维相同，结果取外维，乘法不满足交换律。' }), {});
      assert.equal(bad.status, 400); assert.equal((await bad.json()).error.code, 'invalid-recall-grade');
      const wrongMethod = await handleLoopRoute('recall', new Request(`http://local${LOOP_ROUTES.recall}`, { method: 'GET' }), {});
      assert.equal(wrongMethod.status, 405);
    });
  } finally { await fs.rm(f.dir, { recursive: true, force: true }); }
});

test('knowledge: 按科目查原文，答疑和出题只发送所选库的证据', async () => {
  const f = await fixture();
  try {
    await withWorkspace(f.dir, async () => {
      const subjects = path.join(f.dir, '.learning', 'subjects');
      await fs.writeFile(path.join(subjects, 'algebra', 'lessons', '01-n1.md'), '# 矩阵乘法\n矩阵 evidence-A');
      const other = path.join(subjects, 'other');
      await fs.mkdir(path.join(other, 'lessons'), { recursive: true });
      await fs.writeFile(path.join(other, 'subject.yaml'), 'name: 另一科目\n');
      await fs.writeFile(path.join(other, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 另一科目\n');
      await fs.writeFile(path.join(other, 'lessons', '01-n1.md'), '# 矩阵\n矩阵 evidence-B');
      const messages = [];
      const services = {
        agentPresets: { async resolve(id) { assert.equal(id, 'qa'); return { id }; }, async mount() {} },
        agents: { async create(options) {
          assert.equal(options.meta.cwd, f.dir);
          return { agent: { session: { id: options.sessionId }, followup(message) { messages.push(message); } } };
        } },
        agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
        llm: { listProviders: () => [{ id: 'deepseek' }] },
      };
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), services);
      const catalog = await (await call({ op: 'list' })).json();
      assert.ok(catalog.data.libraries.some(library => library.id === 'algebra'));
      const result = await (await call({ op: 'search', libraryId: 'algebra', query: '矩阵' })).json();
      assert.equal(result.data.hits[0].subjectSlug, 'algebra');
      assert.equal(result.data.hits[0].nodeId, 'n1');
      assert.match(result.data.hits[0].excerpt, /evidence-A/);
      assert.doesNotMatch(JSON.stringify(result), /evidence-B/);
      assert.equal((await call({ op: 'ask', libraryId: 'algebra', query: '不存在的词' })).status, 404);
      assert.equal((await call({ op: 'search', libraryId: 'algebra', query: '矩阵', area: path.join(f.dir, 'unknown') })).status, 400);
      for (const op of ['ask', 'practice']) {
        const response = await call({ op, libraryId: 'algebra', query: '矩阵', question: '为什么做矩阵乘法时要检查两个内维？' });
        assert.equal(response.status, 200, JSON.stringify(await response.json()));
      }
      assert.equal(messages.length, 2);
      for (const message of messages) {
        assert.match(JSON.stringify(message), /evidence-A/);
        assert.doesNotMatch(JSON.stringify(message), /evidence-B/);
      }
      assert.match(JSON.stringify(messages[0]), /为什么做矩阵乘法时要检查两个内维/);
      assert.match(JSON.stringify(messages[1]), /出 3 道/);
    });
  } finally { await fs.rm(f.dir, { recursive: true, force: true }); }
});
