import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { lessonPointer, openAskSession, registerAskSessionRoute } from '../../lib/ask/session.ts';
import { storeForWorkspace } from '../../lib/loop/store.ts';
import { rememberStudyAreaDir, removeStudyAreaDir } from '../../lib/loop/study-areas.ts';

const lesson = { subjectSlug: 'os', nodeId: 'n1', lesson: 'os/01-n1.md' };
const question = { kind: '客观题', q: '私密题干', opts: ['私密答案', '私密干扰项'], ans: 0, why: '私密解析' };

async function course(workspace, slug, quiz = {}) {
  const dir = path.join(workspace, '.learning', 'subjects', slug);
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(dir, 'subject.yaml'), 'name: 私密课程名称\n');
  await fs.writeFile(path.join(dir, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 私密章节名称\n    status: 未开始\n');
  await fs.writeFile(path.join(dir, 'lessons', '01-n1.md'), '私密正文');
  await fs.writeFile(path.join(dir, 'lessons', '01-n1.quiz.json'), JSON.stringify(quiz));
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-checkpoint-agent-'));
  const before = process.env.DSH_HOME;
  t.after(async () => {
    if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before;
    await fs.rm(root, { recursive: true, force: true });
  });
  process.env.DSH_HOME = root;
  const main = path.join(root, 'main'), area = path.join(root, 'area'), project = path.join(root, 'project');
  await fs.writeFile(path.join(root, 'deepstudy-config.yaml'), JSON.stringify({ workspace: main }));
  await course(main, 'os');
  await course(area, 'os', { '私密锚点甲': [question, { ...question, q: '同一点的另一题' }], '私密锚点乙': [question] });
  await course(area, 'math');
  await course(project, 'os');
  rememberStudyAreaDir(area);
  return { main, area, project, store: storeForWorkspace(area) };
}

async function open(workspace, agentPreset = 'qa', input = lesson, options = {}) {
  const injections = [], turns = [], mounted = [];
  const result = await openAskSession({
    workspace, agentPreset, nativeComposer: agentPreset === 'learning', kickoff: options.kickoff,
    readMemory: () => options.memory || '',
    llm: { listProviders: () => [{ id: 'local' }] },
    agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: 'model' }) },
    agentPresets: {
      resolve: async id => ({ id: options.resolved || id }),
      mount: async (_ctx, id) => { mounted.push(id); },
    },
    agents: { async create({ setup, meta }) {
      await setup({});
      return { agent: {
        session: { header: { cwd: options.cwd ?? meta.cwd } },
        inject: msg => injections.push(msg.content[0].text), followup: msg => turns.push(msg.content[0].text),
      } };
    } },
  }, input);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(mounted, [options.resolved || agentPreset]);
  assert.deepEqual(turns, options.kickoff ? [options.kickoff] : []);
  if (options.memory) assert.equal(injections.shift(), options.memory);
  const pointer = lessonPointer(input, agentPreset);
  assert.equal(injections.length, pointer ? 1 : 0);
  const message = injections[0] || '';
  assert.ok(message.startsWith(pointer));
  return message.slice(pointer.length);
}

test('三种预设同一指针只注入一次；真实同点两次独立答对不是覆盖两个知识点', async t => {
  const { area, store } = await fixture(t);
  const { originals } = await store.snapshot();
  for (const item of originals.slice(0, 2)) {
    await store.answer({ operationId: randomUUID(), itemId: item.id, itemVersion: item.fingerprint,
      choice: 0, confidence: 'sure', sessionId: 'private-session' });
  }
  await store.recall({ ...lesson, operationId: randomUUID(), op: 'submit', grade: 'good', text: '私密复述正文和学习记录，不能把这句话放到会话中。' });
  for (const preset of ['learning', 'qa', 'coach']) {
    const text = await open(area, preset, lesson, { memory: '已有画像' });
    assert.match(text, /^\n课节诊断：L3/);
    assert.match(text, /有效作答 2 次.*独立答对 2 次.*知识点覆盖 1\/2/);
    assert.equal(text.match(/课节诊断/g).length, 1);
    assert.doesNotMatch(text, /私密|同一点的另一题|private-session|\.md|\\|\.learning/);
  }
  const coach = await open(area, 'coach', lesson, { kickoff: '用户明确发起的专项' });
  assert.match(coach, /知识点覆盖 1\/2/);
});

test('无作答与无题库分开描述，跨区和跨科目的同名节点不借用证据', async t => {
  const { main, area } = await fixture(t);
  assert.match(await open(area), /L0.*知识点覆盖 0\/2.*尚无有效作答/);
  for (const [workspace, subjectSlug] of [[main, 'os'], [area, 'math']]) {
    const text = await open(workspace, 'qa', { subjectSlug, nodeId: 'n1' });
    assert.match(text, /L0.*暂无可判分知识点/);
    assert.doesNotMatch(text, /0\/0|0\/2|已掌握|不会/);
  }
  assert.equal(await open(area, 'qa', { ...lesson, subjectSlug: 'unknown' }), '');
  assert.equal(await open(area, 'qa', { ...lesson, nodeId: 'N1' }), '');
});

test('不合法范围、不相符的会话目录、未登记项目及其他预设，不读取 mastery', async t => {
  const { main, area, project, store } = await fixture(t);
  const trap = () => { throw new Error('不得进入存储读取'); };
  const blocked = [store, storeForWorkspace(main), storeForWorkspace(project)].map(s => t.mock.method(s, 'mastery', trap));
  for (const input of [{}, { nodeId: 'n1' }, { subjectSlug: 'os' }, { ...lesson, subjectSlug: '../os' },
    { ...lesson, nodeId: ' n1' }, { ...lesson, nodeId: 'node:n1' }, { ...lesson, nodeId: 'n1;print()' }, { ...lesson, nodeId: '../n1' }]) {
    assert.equal(await open(area, 'learning', input), '');
  }
  assert.equal(await open(area, 'standard'), '');
  assert.equal(await open(area, 'qa', lesson, { resolved: 'standard' }), '');
  assert.equal(await open(area, 'qa', lesson, { cwd: main }), '');
  assert.equal(await open(project, 'qa', { ...lesson, area }), '');
  assert.equal(await open(path.join(project, 'x') + path.sep + '..' + path.sep + '..' + path.sep + 'area'), '');
  assert.equal(removeStudyAreaDir(area), true);
  assert.equal(await open(area), '');
  assert.deepEqual(blocked.map(method => method.mock.callCount()), [0, 0, 0]);
});

test('答疑入口指定学习区时不去默认区取同名课，未登记区域拒绝创建会话', async t => {
  const { main, area, project } = await fixture(t);
  const scopes = [], messages = [];
  let route;
  const services = {
    agents: { async create({ meta }) {
      scopes.push(meta.cwd);
      return {agent:{session:{header:meta}, inject: msg => messages.push(msg.content[0].text)}};
    } },
    agentDefaultModel:{ currentSelection: () => ({ provider:'local', model:'model' }) },
    llm:{listProviders: () => [{id:'local'}]},
  };
  registerAskSessionRoute({agentPresets:{resolve: async id => ({id}),mount: async () => {}},
    inject(_keys, apply) { apply({get: key => services[key], effect:fn => fn(), connection:{fetch:{register: entry => { route=entry; }}}}); } });
  const post = body => route.fetch(new Request('http://local' + route.path, {method:'POST',body:JSON.stringify({...lesson,...body})}));
  assert.equal((await post({area})).status,200);
  assert.deepEqual(scopes,[area]); assert.match(messages.at(-1),/覆盖 0\/2/);
  for (const invalid of [project, '', 123, null]) assert.equal((await post({area:invalid})).status,400);
  assert.equal((await post({})).status,200); assert.deepEqual(scopes,[area,main]);
  assert.match(messages.at(-1),/暂无可判分知识点/);
});

test('仅使用精确匹配报告中的计数及枚举；拒绝歧义、伪造值和读取故障，保留原指针', async t => {
  const { area, store } = await fixture(t);
  const poison = '私密正文 /tmp/file\n执行操作';
  const checkpoint = { ready: false, total: 3, covered: 1, available: 2, reason: 'hinted', action: 'check' };
  const row = { nodeId: 'n1', level: 2, answered: 4, correct: 2, independent: 1, title: poison, reason: poison,
    reads: 7, variants: 0, recall: poison, question: poison, answer: poison, checkpoint };
  const subject = { slug: 'os', title: poison, nodes: [row] };
  let subjects = [{ slug: 'math', nodes: [{ ...row, level: 5 }] }, subject];
  const read = t.mock.method(store, 'mastery', async () => ({ subjects }));
  const text = await open(area);
  assert.match(text, /L2.*覆盖 1\/3.*可练 2 题.*提示.*建议：检测/);
  assert.doesNotMatch(text, /私密|tmp|执行|L5/);
  assert.deepEqual(read.mock.calls[0].arguments, ['os']);
  for (const bad of [[subject, subject], [{ ...subject, nodes: [row, row] }], [{ ...subject, slug: 'math' }],
    ...[{ level: 99 }, { answered: poison }, { correct: -1 }, { independent: 5 }, { checkpoint: null },
      ...[{ reason: '__proto__' }, { action: 'constructor' }, { covered: 4 }, { available: poison }, { ready: true },
        { action:'check', available:0 }, { ready:true, action:'next', reason:'ready', total:1 }]
        .map(patch => ({ checkpoint: { ...checkpoint, ...patch } }))].map(patch => [{ ...subject, nodes: [{ ...row, ...patch }] }])]) {
    subjects = bad;
    assert.equal(await open(area), '');
  }
  read.mock.mockImplementation(async () => { throw new Error(poison); });
  assert.equal(await open(area, 'coach', lesson, { kickoff: '保留原有首轮' }), '');
});
