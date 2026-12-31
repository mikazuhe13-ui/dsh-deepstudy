import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  studyAreasFromLibrary, studyAreaTitle, studyAreaContextMessage, studyAreaPromptForSession, studyAreaRoute,
  STUDY_AREA_SECTION, STUDY_AREA_ORDER,
  normalizeStudyDir, listStudyAreaDirs, studyAreaDirName, studyDirsFile, sameStudyDir, resolveSessionWorkspace,
} from '../../lib/loop/study-areas.ts';
import { LOOP_ROUTES, handleLoopRoute } from '../../lib/loop/routes.ts';
import { teachingMemoryPromptForSession } from '../../lib/loop/teaching-context.ts';
import { resolveWorkspace, configFile, readConfigObject } from '../../lib/workspace.ts';

async function withWorkspace(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-area-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir, root: '/engine' }));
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

/** 学习库：一门操作系统基础（有节点），一门坏掉的科目（缺 curriculum，读书端要隔离掉它）。 */
async function libraryFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-area-ws-'));
  const osDir = path.join(dir, '.learning', 'subjects', 'os');
  await fs.mkdir(osDir, { recursive: true });
  await fs.writeFile(path.join(osDir, 'subject.yaml'), 'name: 操作系统基础\ngoal: 搞懂进程与内存\n');
  await fs.writeFile(path.join(osDir, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 进程的概念\n    status: 进行中\n  - id: n2\n    title: 虚拟内存\n    status: 未开始\n');
  // 让 continue_node 指向 n1 或其他有效节点都行；字段缺失也能用（continueNode 为空时踢掉那句话）。
  const brokenDir = path.join(dir, '.learning', 'subjects', 'broken');
  await fs.mkdir(brokenDir, { recursive: true });
  await fs.writeFile(path.join(brokenDir, 'subject.yaml'), 'name: 坏科目\n');
  await fs.writeFile(path.join(brokenDir, 'curriculum.yaml'), 'nodes: [ this is not valid yaml\n');
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(subject, { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 未开始\n');
  return dir;
}

function modelDeps() {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    llm: { listProviders: () => [{ id: 'deepseek' }] },
  };
}

function creatingAgent() {
  const seen = { create: null, mounted: null, renamed: [], injected: [], followed: [] };
  const agent = { session: { id: '' }, inject: (m) => seen.injected.push(m), followup: (m) => seen.followed.push(m) };
  const presets = {
    async resolve(id) { return { id }; },
    async mount(agentCtx, id) { seen.mounted = { ctx: agentCtx, id }; },
    async acquireScope() { return { async dispose() {} }; },
  };
  const agents = {
    async create(options) {
      seen.create = options;
      agent.session = { id: options.sessionId, header: { cwd: options.meta?.cwd } };
      await options.setup({ name: 'agent-ctx' });
      return { agent };
    },
    get(sessionId) { return agent.session.id === sessionId ? agent : undefined; },
  };
  const sessionTitle = { rename(session, title) { seen.renamed.push({ sessionId: session?.id, title }); } };
  return { seen, services: { agentPresets: presets, agents, sessionTitle, ...modelDeps() }, agent };
}

test('学习区：从学习库快照取科目摘要（只挑上下文要用的字段），坏数据跳过', () => {
  const areas = studyAreasFromLibrary({
    subjects: [
      { slug: 'os', name: '操作系统基础', goal: ' 搞懂进程 ', status: '进行中', continue_node: 'n2', nodes: [{ id: 'n1', title: '进程' }, { id: 'n2', title: '虚拟内存' }] },
      { slug: '', name: '无标识' },
      { slug: 'nameless', name: '' },
      null,
      { slug: 'al', name: '线性代数', nodes: [{ number: 'n1', title: '矩阵' }], continue_node: 'n1' },
    ],
  });
  assert.deepEqual(areas, [
    { slug: 'os', name: '操作系统基础', goal: '搞懂进程', status: '进行中', continueNode: '虚拟内存' },
    { slug: 'al', name: '线性代数', goal: '', status: '', continueNode: '矩阵' },
  ]);
  assert.deepEqual(studyAreasFromLibrary(null), []);
  assert.deepEqual(studyAreasFromLibrary({ subjects: 'oops' }), []);
});

test('新用户先看到默认学习区，保存第一条学习对话时才创建目录', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-new-user-'));
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previousHome = process.env[homeKey];
  const previousDsh = process.env.DSH_HOME;
  process.env[homeKey] = home;
  process.env.DSH_HOME = path.join(home, '.dsh');
  try {
    const dir = path.join(home, 'DeepStudy');
    // 只建改名前的旧默认目录：证明无配置时不会把它当成默认学习区。
    await fs.mkdir(path.join(home, 'Deep' + 'Tutor'));
    assert.equal(resolveWorkspace(), dir, '无配置时不按旧目录名猜测默认学习区');
    const listed = await (await handleLoopRoute('area', post('area', { op: 'area-dirs' }))).json();
    assert.equal(listed.data.dirs[0].name, '默认学习区');
    assert.equal(listed.data.dirs[0].isDefault, true);
    assert.equal(listed.data.dirs[0].canCreate, true);
    await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
    const deps = creatingAgent();
    const response = await handleLoopRoute('area', post('area', { op: 'area-new' }), { ...modelDeps(), ...deps.services });
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    assert.equal((await fs.stat(dir)).isDirectory(), true);
    assert.equal((await response.json()).data.dir, dir);
  } finally {
    if (previousHome === undefined) delete process.env[homeKey]; else process.env[homeKey] = previousHome;
    if (previousDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousDsh;
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('先更换默认目录才能移除旧默认，历史学习会话仍绑定旧目录', async () => {
  const original = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-original-'));
  const replacement = path.join(original, 'replacement');
  try {
    await fs.mkdir(replacement);
    await withWorkspace(original, async () => {
      const call = body => handleLoopRoute('area', post('area', body));
      assert.equal(resolveWorkspace(), original);
      assert.equal((await call({ op: 'area-dir-remove', dir: original })).status, 400);
      assert.equal((await call({ op: 'area-dir-default', dir: replacement })).status, 400);
      assert.equal((await call({ op: 'area-dir-add', dir: replacement })).status, 200);
      const switched = await call({ op: 'area-dir-default', dir: replacement });
      assert.equal(switched.status, 200);
      assert.equal(resolveWorkspace(), replacement);
      const listed = (await switched.json()).data.dirs;
      assert.deepEqual(listed.map(area => [area.path, area.isDefault]), [[replacement, true], [original, false]]);
      assert.equal((await call({ op: 'area-dir-remove', dir: original })).status, 200);
      assert.deepEqual(listStudyAreaDirs(replacement).map(area => area.path), [replacement]);
      assert.equal(readConfigObject(configFile()).workspace, original);
      assert.equal(resolveSessionWorkspace({ id: 'deepstudy-area-old', header: { cwd: original } }), original);
      assert.equal((await fs.stat(original)).isDirectory(), true);
    });
  } finally {
    await fs.rm(original, { recursive: true, force: true });
  }
});

test('学习区目录：规范化、显示名与同目录判定', () => {
  const base = path.join(os.tmpdir(), 'DeepStudy');
  assert.equal(normalizeStudyDir(`  "${base}${path.sep}"  `), path.resolve(base));
  assert.equal(normalizeStudyDir('relative/dir'), '', '相对路径不是可保存的学习区目录');
  assert.equal(normalizeStudyDir(''), '');
  assert.equal(normalizeStudyDir(42), '');
  assert.equal(studyAreaDirName(base), 'DeepStudy');
  assert.equal(sameStudyDir(base, `${base}${path.sep}.`), true);
  assert.equal(sameStudyDir(base, path.join(os.tmpdir(), 'DeepStudy2')), false);
  if (process.platform === 'win32') assert.equal(sameStudyDir(base, base.toUpperCase()), true);
});

test('学习区目录：标题与上下文点名学习区目录、科目与当前位置（不再有自动开场白文案）', () => {
  const dir = path.join(path.parse(os.tmpdir()).root || '/', '学', 'DeepStudy');
  const subject = { slug: 'os', name: '操作系统基础', goal: '搞懂进程与内存', status: '进行中', continueNode: '进程的概念' };
  assert.equal(studyAreaTitle(dir), '学习区 · DeepStudy');
  const context = studyAreaContextMessage(dir, [subject]);
  assert.match(context, /【学习区】/);
  assert.match(context, /DeepStudy/);
  assert.match(context, /不是宿主工作区项目/);
  assert.match(context, /学习区目录就是这些数据的保存位置/);
  assert.match(context, /操作系统基础/);
  assert.match(context, /搞懂进程与内存/);
  assert.match(context, /进程的概念/);
  const empty = studyAreaContextMessage(dir, []);
  assert.match(empty, /还没有科目/);
  assert.equal(STUDY_AREA_SECTION, 'deepstudy:study-area');
  assert.ok(STUDY_AREA_ORDER > 10250, '学习区上下文应排在学习模式之后');
});

test('学习区路由：areas 返回学习库里的可用科目，并隔离坏科目；不泄漏整份 library', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const res = await handleLoopRoute('area', post('area', { op: 'areas' }), {});
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      const slugs = body.data.areas.map((a) => a.slug).sort();
      assert.deepEqual(slugs, ['algebra', 'os']);
      const os = body.data.areas.find((a) => a.slug === 'os');
      assert.equal(os.name, '操作系统基础');
      assert.equal(os.goal, '搞懂进程与内存');
      assert.equal(JSON.stringify(body.data).includes('lesson_md'), false, '不应把课件正文塞给选择器');

      const unknown = await handleLoopRoute('area', post('area', { op: 'bogus' }), {});
      assert.equal(unknown.status, 400);
      assert.equal((await unknown.json()).error.code, 'unknown-area-op');
      const wrongMethod = await handleLoopRoute('area', new Request(`http://local${LOOP_ROUTES.area}`, { method: 'GET' }));
      assert.equal(wrongMethod.status, 405);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('学习区目录：area-dirs 列出当前学习区目录；area-dir-add 登记已存在的文件夹并拒绝无效目录', async () => {
  const dir = await libraryFixture();
  const extraBase = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-area-extra-'));
  try {
    await withWorkspace(dir, async () => {
      const listed = await (await handleLoopRoute('area', post('area', { op: 'area-dirs' }), {})).json();
      assert.equal(listed.ok, true);
      assert.equal(listed.data.current, dir);
      assert.deepEqual(listed.data.dirs, [{ path: dir, name: path.basename(dir), current: true, isDefault: true, exists: true, canCreate: false, createdAt: (await fs.stat(dir)).birthtimeMs || undefined, subjects: 3 }], '初始只列出当前生效的学习区目录（subjects 是 .learning/subjects 下的科目目录数）');

      const fresh = path.join(extraBase, '考研笔记');
      await fs.mkdir(fresh);
      const added = await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: fresh }), {});
      const addedBody = await added.json();
      assert.equal(added.status, 200, JSON.stringify(addedBody));
      assert.equal(addedBody.data.dir, fresh);
      assert.deepEqual(addedBody.data.dirs.map((d) => d.path), [dir, fresh]);
      assert.equal(addedBody.data.dirs[1].name, '考研笔记');
      assert.equal(addedBody.data.dirs[1].current, false);
      assert.equal(addedBody.data.dirs[1].subjects, 0, '还没有科目的学习区显示 0 门科目');
      assert.equal(readConfigObject(configFile()).workspace, dir, '只是登记，不会偷偷切换当前学习区目录');
      const registry = JSON.parse(await fs.readFile(studyDirsFile(), 'utf8'));
      assert.deepEqual(registry.dirs, [fresh]);

      const again = await (await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: `${fresh}${path.sep}` }), {})).json();
      assert.equal(again.data.dirs.length, 2, '同一个目录重复登记只留一条');
      assert.deepEqual(listStudyAreaDirs(dir).map((d) => d.name), [path.basename(dir), '考研笔记']);

      // area-dir-remove：只取消登记，不动文件夹；默认学习区目录不允许移除
      const removed = await handleLoopRoute('area', post('area', { op: 'area-dir-remove', dir: fresh }), {});
      const removedBody = await removed.json();
      assert.equal(removed.status, 200, JSON.stringify(removedBody));
      assert.equal(removedBody.data.removed, fresh);
      assert.equal(removedBody.data.name, '考研笔记');
      assert.deepEqual(removedBody.data.dirs.map((d) => d.path), [dir]);
      assert.deepEqual(JSON.parse(await fs.readFile(studyDirsFile(), 'utf8')).dirs, []);
      assert.equal((await fs.stat(fresh)).isDirectory(), true, '从学习区列表移除不会删文件夹');
      const removeDefault = await handleLoopRoute('area', post('area', { op: 'area-dir-remove', dir }), {});
      assert.equal(removeDefault.status, 400);
      assert.equal((await removeDefault.json()).error.code, 'dir-default');

      const missing = await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: path.join(extraBase, '不存在') }), {});
      assert.equal(missing.status, 400);
      assert.equal((await missing.json()).error.code, 'dir-not-found');
      const relative = await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: 'some/relative' }), {});
      assert.equal(relative.status, 400);
      assert.equal((await relative.json()).error.code, 'dir-invalid');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(extraBase, { recursive: true, force: true });
  }
});

test('学习区：area-new 建一条空白学习对话（学习库 cwd、答疑模式预设、不自动开聊、不占宿主工作区）', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const res = await handleLoopRoute('area', post('area', { op: 'area-new' }), fake.services);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.ok, true);
      assert.match(body.data.sessionId, /^deepstudy-area-[0-9a-f-]{36}$/);
      assert.equal(body.data.op, 'new');
      assert.equal(fake.seen.create.meta.cwd, dir, '会话的 cwd 是学习库，不是宿主工作区');
      assert.equal(fake.seen.create.meta.agentPreset, 'qa', '学习区空白对话用答疑模式预设，不新建宿主工作区');
      assert.equal(fake.seen.followed.length, 0, '空白就是空白：不自动开聊');
      assert.equal(fake.seen.renamed.length, 1);
      assert.equal(fake.seen.renamed[0].title, '新的学习对话');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('右栏：首次输入前即创建独立的 learning 会话，传课节指针，绝不代发首问', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const res = await handleLoopRoute('area',post('area',{op:'area-new',surface:'desk',area:dir,
        subjectSlug:'os', nodeId:'n1', subject:'操作系统基础', node:'进程的概念', kickoff:'不可发送'}),fake.services);
      const body = await res.json();
      assert.equal(res.status,200,JSON.stringify(body));
      assert.match(body.data.sessionId,/^deepstudy-desk-/);
      assert.equal(fake.seen.create.meta.cwd,dir);
      assert.equal(fake.seen.create.meta.agentPreset,'learning');
      assert.equal(fake.seen.mounted.id,'learning');
      assert.equal(fake.seen.followed.length,0);
      assert.match(JSON.stringify(fake.seen.injected),/os.*n1/);
      assert.equal(fake.seen.renamed.length,0,'空会话由 DSH 在真实首问后命名');
    });
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('右栏：宿主已判定学习预设不可用时停止建会话，不降级或重发',async()=>{
  const dir=await libraryFixture();
  try {
    await withWorkspace(dir,async()=>{
      const fake=creatingAgent();
      fake.services.agentPresets.resolve=async id=>({id,broken:'tool-ralph: never started'});
      const response=await handleLoopRoute('area',post('area',{op:'area-new',surface:'desk',area:dir}),fake.services);
      assert.equal(response.status,503);
      const {error}=await response.json();
      assert.equal(error.code,'preset-unavailable');
      assert.match(error.message,/学习模式.*tool-ralph/);
      assert.equal(fake.seen.create,null);
      assert.equal(fake.seen.followed.length,0);
    });
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('右栏：无默认模型时可先开原生输入框选模型，未登记目录不建会话',async()=>{
  const dir=await libraryFixture();
  try {
    await withWorkspace(dir,async()=>{
      const fake=creatingAgent();
      fake.services.agentDefaultModel.currentSelection=()=>null;
      const open=area=>handleLoopRoute('area',post('area',{op:'area-new',surface:'desk',area}),fake.services);
      assert.equal((await open(path.join(dir,'unknown'))).status,400);
      assert.equal(fake.seen.create,null);
      assert.equal((await open(dir)).status,200);
      assert.equal(fake.seen.create.agentOptions?.model,undefined);
      assert.equal(fake.seen.followed.length,0);
    });
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('学习区：area-new 按指定学习区目录新建会话，不改全局默认目录', async () => {
  const dir = await libraryFixture();
  const extraBase = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-area-new-explicit-'));
  const target = path.join(extraBase, '第二个学习区');
  await fs.mkdir(target);
  try {
    await withWorkspace(dir, async () => {
      const added = await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: target }), {});
      assert.equal(added.status, 200);
      const fake = creatingAgent();
      const res = await handleLoopRoute('area', post('area', { op: 'area-new', area: target }), fake.services);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(fake.seen.create.meta.cwd, target);
      assert.equal(fake.seen.create.meta.agentPreset, 'qa');
      assert.equal(fake.seen.followed.length, 0, '空白会话不自动开聊');
      assert.equal(resolveWorkspace(), dir);
      assert.equal(readConfigObject(configFile()).workspace, dir);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(extraBase, { recursive: true, force: true });
  }
});

test('学习区：选当前学习区目录 → 在线会话原地改标题，不注入可见消息、不自动发消息', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const created = await (await handleLoopRoute('area', post('area', { op: 'area-new' }), fake.services)).json();
      const sessionId = created.data.sessionId;
      assert.equal(fake.seen.followed.length, 0);
      fake.seen.renamed.length = 0;

      const res = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId, dir }), fake.services);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.data.op, 'choose');
      assert.equal(body.data.sessionId, sessionId, '同一目录：在线会话原地绑定，不另建会话');
      assert.equal(body.data.dir, dir);
      assert.equal(body.data.name, path.basename(dir));
      assert.equal(body.data.started, false, '不再自动发开场消息');
      assert.equal(body.data.resumed, false);
      assert.equal(body.data.switched, false);
      assert.equal(body.data.renamed, true);
      assert.equal(fake.seen.renamed[0].title, `学习区 · ${path.basename(dir)}`);
      assert.equal(fake.seen.injected.length, 0, '不往对话里注入可见消息');
      assert.equal(fake.seen.followed.length, 0, '不替用户发任何消息');
      assert.equal(readConfigObject(configFile()).workspace, dir, '没有换目录就不改写配置');
      assert.deepEqual(JSON.parse(await fs.readFile(studyDirsFile(), 'utf8')).dirs, [dir], '选过的学习区目录会记进登记表');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('学习区：换到另一个目录 → 只为新会话绑定新目录，不改全局工作区，不自动发消息（目标目录记忆改由系统提示带上）', async () => {
  const dir = await libraryFixture();
  const extraBase = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-area-switch-'));
  const target = path.join(extraBase, '新学习区');
  await fs.mkdir(target);
  await fs.mkdir(path.join(target, '.learning'), { recursive: true });
  await fs.writeFile(path.join(target, '.learning', 'MEMORY.yaml'), '教学偏好:\n  有效的讲法: [目标目录的共享记忆]\n');
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const created = await (await handleLoopRoute('area', post('area', { op: 'area-new' }), fake.services)).json();
      const oldId = created.data.sessionId;
      fake.seen.followed.length = 0;
      fake.seen.injected.length = 0;
      fake.seen.renamed.length = 0;

      const res = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: oldId, dir: target }), fake.services);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.data.sessionId !== oldId, true, '换目录不能沿用旧 cwd 的会话');
      assert.equal(body.data.replaced, oldId);
      assert.equal(body.data.dir, target);
      assert.equal(body.data.name, '新学习区');
      assert.equal(body.data.switched, true);
      assert.equal(body.data.resumed, true);
      assert.equal(body.data.started, false);
      assert.match(body.data.sessionId, /^deepstudy-area-[0-9a-f-]{36}$/);
      assert.equal(fake.seen.create.meta.cwd, target, '新学习对话的 cwd 是选定的学习区目录');
      assert.equal(fake.seen.create.meta.agentPreset, 'qa');
      assert.equal(fake.seen.followed.length, 0, '不替用户发开场消息');
      assert.equal(fake.seen.injected.length, 0, '不往对话里注入可见消息');
      assert.equal(fake.seen.renamed.at(-1).title, '学习区 · 新学习区');
      // 学习区上下文只带目录与科目；目标目录自己的共享记忆改由「教学记忆」段按场景精选后注入。
      const prompt = studyAreaPromptForSession(fake.agent.session);
      assert.match(prompt, /新学习区/);
      assert.match(prompt, /还没有科目/);
      const memoryPrompt = teachingMemoryPromptForSession(fake.agent.session);
      assert.match(memoryPrompt, /目标目录的共享记忆/, '系统提示应带入目标目录自己的共享记忆');

      assert.equal(resolveWorkspace(), dir, '切换一个会话的学习区不能改全局默认目录');
      const saved = readConfigObject(configFile());
      assert.equal(saved.workspace, dir);
      assert.equal(saved.root, '/engine', '配置里的其他字段保留');
      const dirs = JSON.parse(await fs.readFile(studyDirsFile(), 'utf8')).dirs;
      assert.deepEqual(dirs, [target], '选过的目录登记在注册表里');

      const listed = await (await handleLoopRoute('area', post('area', { op: 'area-dirs', sessionId: body.data.sessionId }), fake.services)).json();
      assert.deepEqual(listed.data.dirs.map((d) => d.path), [dir, target], '目录选择器保留默认学习区，并列出已登记的会话目录');
      assert.equal(listed.data.dirs[0].isDefault, true);
      assert.equal(listed.data.dirs[1].current, true);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(extraBase, { recursive: true, force: true });
  }
});

test('学习区：area-choose 遇到不在内存里的旧空白会话时新建同目录空白学习对话，不自动发消息', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const oldId = 'deepstudy-area-00000000-0000-4000-8000-000000000000';
      fake.agent.session.id = 'some-other-session';
      const res = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: oldId, dir }), fake.services);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.data.resumed, true);
      assert.equal(body.data.switched, false);
      assert.notEqual(body.data.sessionId, oldId);
      assert.equal(body.data.replaced, oldId);
      assert.equal(fake.seen.create.meta.cwd, dir);
      assert.equal(fake.seen.create.meta.agentPreset, 'qa');
      assert.equal(body.data.started, false);
      assert.equal(fake.seen.followed.length, 0, '不替用户发开场消息');
      assert.equal(fake.seen.injected.length, 0, '不往对话里注入可见消息');
      assert.equal(fake.seen.renamed.at(-1).title, `学习区 · ${path.basename(dir)}`);
      // 系统提示仍会把学习区目录与科目带给模型。
      const prompt = studyAreaPromptForSession(fake.agent.session);
      assert.match(prompt, /【学习区】/);
      assert.match(prompt, /线性代数/);
      assert.equal(studyAreaPromptForSession('session-other'), '', '普通宿主对话不注入学习区上下文');
      assert.equal(studyAreaPromptForSession({ id: 'deepstudy-area-x', header: { cwd: path.join(os.tmpdir(), 'not-a-study-area') } }), '', '不在学习区目录的会话不注入');
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('学习区：只有学习会话能被绑定；无效目录 400，工作区会话保持原样', async () => {
  const dir = await libraryFixture();
  try {
    await withWorkspace(dir, async () => {
      const fake = creatingAgent();
      const notLearning = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: 'session-4b6a7402-adee-4c0a-bd33-005d04e0316d', dir }), fake.services);
      assert.equal(notLearning.status, 400);
      assert.equal((await notLearning.json()).error.code, 'session-not-learning');
      assert.equal(fake.seen.injected.length + fake.seen.followed.length + fake.seen.renamed.length, 0, '不许碰普通工作区对话');

      const missingDir = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: 'deepstudy-area-x' }), fake.services);
      assert.equal(missingDir.status, 400);
      assert.equal((await missingDir.json()).error.code, 'dir-required');

      const relative = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: 'deepstudy-area-x', dir: 'not/absolute' }), fake.services);
      assert.equal(relative.status, 400);
      assert.equal((await relative.json()).error.code, 'dir-required');

      const nonexistent = await handleLoopRoute('area', post('area', { op: 'area-choose', sessionId: 'deepstudy-area-x', dir: path.join(dir, 'nope') }), fake.services);
      assert.equal(nonexistent.status, 400);
      assert.equal((await nonexistent.json()).error.code, 'dir-not-found');

      const missingSession = await handleLoopRoute('area', post('area', { op: 'area-choose', dir }), fake.services);
      assert.equal(missingSession.status, 400);
      assert.equal((await missingSession.json()).error.code, 'session-required');
      assert.equal(fake.seen.followed.length, 0);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
