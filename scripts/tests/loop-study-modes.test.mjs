import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STUDY_MODES, STUDY_MODE_CHAT, STUDY_MODE_ORDER, STUDY_MODE_SECTION, STUDY_DEPTHS,
  getStudyMode, getStudyDepth, setStudyMode, setStudyDepth, studyModeFile, studyModeDirective, studyModeCatalog, studyModePromptForSession,
} from '../../lib/loop/study-modes.ts';
import { LOOP_ROUTES, handleLoopRoute, registerLoopRoutes } from '../../lib/loop/routes.ts';

async function withWorkspace(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-modes-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

function fakeRoot() {
  const routes = [];
  const sections = [];
  const ctx = {
    inject(names, callback) {
      if (names.includes('connection')) {
        callback({
          effect: (fn) => fn(),
          connection: { fetch: { register(route) { routes.push(route); return () => {}; } } },
          get() { return undefined; },
        });
      } else if (names.includes('systemPrompt')) {
        callback({
          effect: (fn) => fn(),
          systemPrompt: { section(definition) { sections.push(definition); return () => {}; } },
          get() { return undefined; },
        });
      }
    },
    get() { return undefined; },
  };
  return { ctx, routes, sections, getSection: (name = STUDY_MODE_SECTION) => sections.find((item) => item.name === name) || null };
}

test('学习模式：目录固定为普通对话 + 七个模式（含课程设计），说明与协议正文齐全', () => {
  assert.deepEqual(STUDY_MODES.map((mode) => mode.id), ['chat', 'course-design', 'solve', 'ask', 'quiz', 'research', 'visualize', 'video']);
  assert.equal(STUDY_MODES[0].id, STUDY_MODE_CHAT);
  assert.equal(new Set(STUDY_MODES.map((mode) => mode.id)).size, STUDY_MODES.length);
  const catalog = studyModeCatalog();
  assert.equal(catalog.length, 8);
  for (const entry of catalog) {
    assert.equal(typeof entry.label, 'string');
    assert.ok(entry.label.length > 0);
    assert.ok(entry.brief.length > 0);
    assert.equal('prompt' in entry, false, '目录接口不应把提示词发给客户端');
  }
});

test('学习模式：普通对话与未知模式不注入；七个模式各自注入带模式名的协议正文', () => {
  assert.equal(studyModeDirective('chat'), '');
  assert.equal(studyModeDirective(''), '');
  assert.equal(studyModeDirective('nope'), '');
  assert.equal(studyModeDirective(null), '');
  for (const mode of STUDY_MODES.filter((item) => item.id !== 'chat')) {
    const directive = studyModeDirective(mode.id);
    assert.ok(directive.length > 200, `${mode.id} 应有实质性的协议正文`);
    assert.ok(directive.includes('学习模式协议'));
    assert.ok(directive.includes(`当前模式：${mode.label}（${mode.id}）`));
    assert.ok(directive.includes(mode.prompt));
  }
  // 每个模式的正文不同（不是同一段复制八遍）。
  assert.equal(new Set(STUDY_MODES.filter((m) => m.id !== 'chat').map((m) => m.prompt)).size, 7);
});

test('学习模式：读写 <学习工作区>/.deepstudy/study-modes.json；默认/清除/非法/损坏都安全', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-modes-store-'));
  try {
    const workspace = path.join(dir, 'ws');
    await fs.mkdir(workspace, { recursive: true });
    const file = studyModeFile(workspace);
    assert.equal(file, path.join(workspace, '.deepstudy', 'study-modes.json'));
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'chat');
    assert.equal(getStudyMode(workspace, ''), 'chat');
    assert.equal(getStudyMode(workspace, undefined), 'chat');

    assert.equal(setStudyMode(workspace, 'deepstudy-qa-1', 'solve'), true);
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(stored.version, 1);
    assert.equal(stored.sessions['deepstudy-qa-1'].mode, 'solve');
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'solve');
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-2'), 'chat');

    assert.equal(setStudyMode(workspace, 'deepstudy-qa-1', 'visualize'), true);
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'visualize');
    assert.equal(setStudyMode(workspace, 'deepstudy-qa-2', 'chat'), true);

    // 普通对话 = 删除条目；非法模式不写入。
    assert.equal(setStudyMode(workspace, 'deepstudy-qa-1', 'chat'), true);
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'chat');
    assert.equal(setStudyMode(workspace, 'deepstudy-qa-1', 'bogus'), false);
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'chat');
    assert.equal(setStudyMode(workspace, '', 'solve'), false);

    // 损坏的文件不抛出，退回默认；随后再写入会恢复成合法 JSON。
    await fs.writeFile(file, '{ not json', 'utf8');
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'chat');
    assert.equal(setStudyMode(workspace, 'deepstudy-qa-1', 'quiz'), true);
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'quiz');
    // 手工改坏的条目（未知 mode）在读取时被忽略。
    await fs.writeFile(file, JSON.stringify({ version: 1, sessions: { 'deepstudy-qa-1': { mode: 'mystery' } } }), 'utf8');
    assert.equal(getStudyMode(workspace, 'deepstudy-qa-1'), 'chat');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('学习模式路由：POST mode 读取/切换/校验；mode 路由为 POST', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-modes-route-'));
  try {
    await withWorkspace(dir, async () => {
      const sessionId = 'deepstudy-qa-route-1';
      const read = await handleLoopRoute('mode', post('mode', { sessionId }));
      assert.equal(read.status, 200);
      const readBody = await read.json();
      assert.equal(readBody.ok, true);
      assert.equal(readBody.data.sessionId, sessionId);
      assert.equal(readBody.data.mode, 'chat');
      assert.equal(readBody.data.modes.length, 8);
      assert.equal(readBody.data.modes.some((mode) => mode.id === 'research'), true);
      assert.equal('prompt' in readBody.data.modes[0], false);

      const set = await handleLoopRoute('mode', post('mode', { sessionId, mode: 'research' }));
      assert.equal(set.status, 200);
      const setBody = await set.json();
      assert.equal(setBody.data.mode, 'research');
      assert.equal(getStudyMode(dir, sessionId), 'research');
      const stored = JSON.parse(await fs.readFile(studyModeFile(dir), 'utf8'));
      assert.equal(stored.sessions[sessionId].mode, 'research');

      const readAgain = await (await handleLoopRoute('mode', post('mode', { sessionId }))).json();
      assert.equal(readAgain.data.mode, 'research');

      const clear = await (await handleLoopRoute('mode', post('mode', { sessionId, mode: 'chat' }))).json();
      assert.equal(clear.data.mode, 'chat');
      assert.equal(getStudyMode(dir, sessionId), 'chat');

      const bad = await handleLoopRoute('mode', post('mode', { sessionId, mode: 'hack' }));
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error.code, 'unknown-mode');
      assert.equal(getStudyMode(dir, sessionId), 'chat');

      const missing = await handleLoopRoute('mode', post('mode', { mode: 'solve' }));
      assert.equal(missing.status, 400);
      assert.equal((await missing.json()).error.code, 'session-required');

      const wrongMethod = await handleLoopRoute('mode', new Request(`http://local${LOOP_ROUTES.mode}`, { method: 'GET' }));
      assert.equal(wrongMethod.status, 405);

      const badBody = await handleLoopRoute('mode', new Request(`http://local${LOOP_ROUTES.mode}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{ broken' }));
      assert.equal(badBody.status, 400);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('执行挡位：按模式各自记忆，并写进系统提示协议', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-modes-depth-'));
  try {
    await withWorkspace(dir, async () => {
      const sessionId = 'deepstudy-qa-depth-1';
      assert.deepEqual(STUDY_DEPTHS.map((depth) => depth.id), ['fast', 'standard', 'deep']);
      assert.equal(getStudyDepth(dir, sessionId), 'standard');
      // 可视化设成快速，不影响解题。
      assert.equal(setStudyMode(dir, sessionId, 'visualize'), true);
      assert.equal(setStudyDepth(dir, sessionId, 'visualize', 'fast'), true);
      assert.equal(getStudyDepth(dir, sessionId), 'fast');
      assert.equal(getStudyDepth(dir, sessionId, 'solve'), 'standard');
      assert.equal(setStudyDepth(dir, sessionId, 'solve', 'deep'), true);
      assert.equal(getStudyDepth(dir, sessionId, 'solve'), 'deep');
      assert.equal(getStudyDepth(dir, sessionId, 'visualize'), 'fast');

      // 切模式只换当前模式，两个模式的记忆都在。
      const switched = await (await handleLoopRoute('mode', post('mode', { sessionId, mode: 'solve' }))).json();
      assert.equal(switched.data.mode, 'solve');
      assert.equal(switched.data.depth, 'deep');
      assert.equal(switched.data.depths.length, 3);
      const back = await (await handleLoopRoute('mode', post('mode', { sessionId, mode: 'visualize' }))).json();
      assert.equal(back.data.depth, 'fast');

      const directive = studyModeDirective('visualize', getStudyDepth(dir, sessionId));
      assert.ok(directive.includes('执行挡位：快速'));
      assert.ok(directive.includes('一次成稿'));
      assert.ok(studyModeDirective('visualize', undefined).includes('执行挡位：标准'));

      // 只在当前模式下换挡位。
      const depthOnly = await (await handleLoopRoute('mode', post('mode', { sessionId, depth: 'deep' }))).json();
      assert.equal(depthOnly.data.mode, 'visualize');
      assert.equal(depthOnly.data.depth, 'deep');
      assert.equal(getStudyDepth(dir, sessionId, 'solve'), 'deep');

      // 回到标准 = 清除该模式的记忆。
      assert.equal(setStudyDepth(dir, sessionId, 'visualize', 'standard'), true);
      assert.equal(getStudyDepth(dir, sessionId, 'visualize'), 'standard');

      const bad = await handleLoopRoute('mode', post('mode', { sessionId, depth: 'turbo' }));
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error.code, 'unknown-depth');

      // 旧格式（单 depth）迁移：挡位归到当时那个模式。
      await fs.writeFile(studyModeFile(dir), JSON.stringify({ version: 1, sessions: { legacy: { mode: 'research', depth: 'deep', updatedAt: new Date().toISOString() } } }), 'utf8');
      assert.equal(getStudyDepth(dir, 'legacy', 'research'), 'deep');
      assert.equal(getStudyDepth(dir, 'legacy', 'visualize'), 'standard');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('学习模式 → 系统提示：registerLoopRoutes 注册 section，按会话读取，普通对话/其他会话为空', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-modes-prompt-'));
  try {
    await withWorkspace(dir, async () => {
      const root = fakeRoot();
      registerLoopRoutes(root.ctx);
      assert.equal(root.routes.some((route) => route.path === LOOP_ROUTES.mode && route.methods.includes('POST')), true);
      const section = root.getSection();
      assert.ok(section, '应注册 systemPrompt section');
      assert.equal(section.name, STUDY_MODE_SECTION);
      assert.equal(section.order, STUDY_MODE_ORDER);
      assert.equal(section.interpolate, false);
      assert.equal(typeof section.text, 'function');
      assert.ok(section.order > 10200, '应排在部署人设后缀之后');

      const studyId = 'deepstudy-qa-prompt-1';
      const otherId = 'session-other';
      assert.equal(section.text({}), '');
      assert.equal(section.text({ session: { id: studyId } }), '');
      assert.equal(section.text({ session: { id: otherId } }), '');

      await handleLoopRoute('mode', post('mode', { sessionId: studyId, mode: 'solve' }));
      const prompt = section.text({ session: { id: studyId } });
      assert.ok(prompt.includes('当前模式：解题（solve）'));
      assert.ok(prompt.includes('解题计划'));
      assert.equal(section.text({ session: { id: otherId } }), '', '别的会话不应拿到这个模式');
      assert.equal(section.text({}), '');
      assert.equal(studyModePromptForSession(studyId).includes('当前模式：解题（solve）'), true);

      await handleLoopRoute('mode', post('mode', { sessionId: studyId, mode: 'video' }));
      const videoPrompt = section.text({ session: { id: studyId } });
      assert.ok(videoPrompt.includes('当前模式：视频讲解（video）'));
      assert.ok(!videoPrompt.includes('当前模式：解题'));

      // 换回普通对话 → 不再注入。
      await handleLoopRoute('mode', post('mode', { sessionId: studyId, mode: 'chat' }));
      assert.equal(section.text({ session: { id: studyId } }), '');
      assert.equal(studyModePromptForSession(studyId), '');

      // 宿主不提供 systemPrompt 时注册应静默跳过，不抛错。
      const onlyRoutes = { inject(names, callback) { if (names.includes('connection')) callback({ effect: (fn) => fn(), connection: { fetch: { register() { return () => {}; } } }, get() { return undefined; } }); }, get() { return undefined; } };
      assert.doesNotThrow(() => registerLoopRoutes(onlyRoutes));
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
