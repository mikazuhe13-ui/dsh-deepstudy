import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { LOOP_ROUTES, handleLoopRoute } from '../../lib/loop/routes.ts';
import { rememberStudyAreaDir } from '../../lib/loop/study-areas.ts';
import { getStudyMode, studyModePromptForSession } from '../../lib/loop/study-modes.ts';
import { loopToolDefinitions } from '../../lib/loop/tools.ts';
import { storeForWorkspace } from '../../lib/loop/store.ts';
import { defineStudyTool } from '../../lib/tools/define.ts';
import { resolveWorkspace } from '../../lib/workspace.ts';

async function makeArea(root, name, goal) {
  const dir = path.join(root, name);
  const subject = path.join(dir, '.learning', 'subjects', 'os');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), `name: ${name}课程\ngoal: ${goal}\n`);
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 进程\n    status: 未开始\n');
  await storeForWorkspace(dir).updateProfile({ goal }, { source: 'learner', timezone: 'UTC' });
  return dir;
}

async function withTwoAreas(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-isolation-'));
  const home = path.join(root, 'home');
  await fs.mkdir(home);
  const areaA = await makeArea(root, 'A', 'A区目标');
  const areaB = await makeArea(root, 'B', 'B区目标');
  const project = path.join(root, '普通项目');
  await fs.mkdir(project);
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: areaA }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  rememberStudyAreaDir(areaB);
  try {
    await run({ root, areaA, areaB, project });
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
}

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('会话隔离：学习模式保存到会话自己的学习区目录，提示词也按该会话目录读取', async () => {
  await withTwoAreas(async ({ areaA, areaB }) => {
    const sessionId = 'deepstudy-area-isolated';
    const services = { agents: { get: id => id === sessionId ? { session: { id, header: { cwd: areaB } } } : undefined } };
    const res = await handleLoopRoute('mode', post('mode', { sessionId, mode: 'solve' }), services);
    assert.equal(res.status, 200);
    assert.equal(getStudyMode(areaB, sessionId), 'solve', 'B 区会话的模式应存进 B 区目录');
    assert.equal(getStudyMode(areaA, sessionId), 'chat', '不能写进全局默认的 A 区');
    const promptB = studyModePromptForSession({ id: sessionId, header: { cwd: areaB } });
    assert.match(promptB, /当前模式：解题（solve）/);
    assert.equal(studyModePromptForSession({ id: sessionId, header: { cwd: areaA } }), '', '同一会话标识在 A 区不应拿到 B 区模式');
    assert.equal(resolveWorkspace(), areaA, '读取/切换模式不能修改全局 workspace');
  });
});

test('看板 API 隔离：overview 按请求的学习区读取，显式传入未登记目录会被拒绝', async () => {
  await withTwoAreas(async ({ areaB, project }) => {
    const url = `http://local${LOOP_ROUTES.overview}?area=${encodeURIComponent(areaB)}&tz=UTC`;
    const res = await handleLoopRoute('overview', new Request(url, { method: 'GET' }), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.profile.goal, 'B区目标');

    const bad = await handleLoopRoute('overview', new Request(`http://local${LOOP_ROUTES.overview}?area=${encodeURIComponent(project)}&tz=UTC`, { method: 'GET' }), {});
    assert.equal(bad.status, 400, '普通项目目录不能当学习区读取');
    assert.equal((await bad.json()).error.code, 'area-invalid');
  });
});

test('通用学习工具隔离：vault 按调用会话的 cwd 选学习区，而不是全局默认目录', async () => {
  await withTwoAreas(async ({ areaA, areaB }) => {
    const tool = defineStudyTool({ get: () => undefined }, {
      name: 'tmp_read_workspace_path',
      description: '读取当前会话所属学习区的目录。',
      parameters: { type: 'object', additionalProperties: false },
      reads: ['workspace'],
      output: { schema: { type: 'object' }, render: () => [] },
      execute: async (_args, run) => run.vault.facts().path,
    });
    const result = await tool.execute({}, {
      agent: { id: 'session-b', session: { id: 'session-b', header: { cwd: areaB } } },
      signal: new AbortController().signal,
    });
    assert.equal(result, areaB);
    assert.notEqual(result, areaA);
  });
});

test('闭环工具隔离：deepstudy_profile_read 读取调用会话所在学习区的画像', async () => {
  await withTwoAreas(async ({ areaA, areaB }) => {
    const tool = loopToolDefinitions().find(item => item.name === 'deepstudy_profile_read');
    assert.ok(tool);
    const result = await tool.execute({ timezone: 'UTC' }, {
      agent: { id: 'session-b', session: { id: 'session-b', header: { cwd: areaB } } },
      signal: new AbortController().signal,
    });
    assert.equal(result.ok, true);
    assert.equal(result.goal, 'B区目标');
    assert.notEqual(result.goal, 'A区目标');
    assert.equal(resolveWorkspace(), areaA);
  });
});

test('客户端隔离：看板请求自动携带当前学习区，模式和会话操作不误带目录', async () => {
  const src = await fs.readFile(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  const prefs = new Map([['deepstudy.prefs.v4', JSON.stringify({ area: 'D:\\Areas\\B' })]]);
  const calls = [];
  const context = {
    React: { Component: class {}, useState() {}, useEffect() {}, useRef() {}, useMemo() {}, useCallback() {} },
    localStorage: {
      getItem: key => prefs.has(key) ? prefs.get(key) : null,
      setItem: (key, value) => { prefs.set(key, String(value)); },
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    },
    Intl, URL, encodeURIComponent, setTimeout, clearTimeout, console,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(src + '\n;globalThis.__loopApiTest = { loopCall, readLibrary, loopSetActiveArea, loopGetActiveArea, loopAreaPathName, loopRememberAreas, loopKnownAreas, loopAreaState };', context);
  const api = context.__loopApiTest;
  assert.equal(api.loopAreaPathName('C:\\Areas\\B'), 'B', '客户端目录名称辅助函数必须存在');

  // 侧栏学习区面板的分组名单来自这里：登记学习区后要通知订阅者（含名称/存在状态）。
  let notified = 0;
  const listener = () => { notified += 1; };
  api.loopAreaState.listeners.add(listener);
  api.loopRememberAreas([{ path: 'D:\\Areas\\B', name: 'B区', exists: true }, { path: 'D:\\Areas\\C', name: 'C区', exists: true }]);
  assert.equal(api.loopKnownAreas().map(area => area.name).join(','), 'B区,C区');
  assert.equal(notified, 1, '学习区名单更新要通知侧栏重绘');
  api.loopRememberAreas([{ path: 'D:\\Areas\\C', name: 'C区', exists: true }]);
  assert.equal(notified, 2);
  api.loopAreaState.listeners.delete(listener);
  api.loopRememberAreas([{ path: 'D:\\Areas\\B', name: 'B区', exists: true }]);

  await api.loopCall('overview');
  assert.match(calls.at(-1).url, /\/api\/deepstudy\/loop\/overview\?/);
  assert.match(calls.at(-1).url, /area=D%3A%5CAreas%5CB/);
  await api.loopCall('profile', { goal: 'x' });
  assert.equal(JSON.parse(calls.at(-1).init.body).area, 'D:\\Areas\\B');
  await api.loopCall('mode', { sessionId: 's' });
  assert.equal('area' in JSON.parse(calls.at(-1).init.body), false, '模式接口应按 sessionId 解析目录');
  await api.loopCall('area', { op: 'area-dirs' });
  assert.equal('area' in JSON.parse(calls.at(-1).init.body), false);
  await api.readLibrary();
  assert.equal(calls.at(-1).url, '/api/deepstudy/library?area=D%3A%5CAreas%5CB');

  api.loopSetActiveArea('D:\\Areas\\C');
  await api.loopCall('overview');
  assert.match(calls.at(-1).url, /area=D%3A%5CAreas%5CC/);
  // v4 起学习区偏好写入新键；旧 v3 只用于一次性迁移（view 丢弃，area/theme 保留）。
  assert.equal(JSON.parse(prefs.get('deepstudy.prefs.v4')).area, 'D:\\Areas\\C');
});

test('学习区与宿主工作区互不相通：不列、不登记宿主工作区，也不把学习会话挂进工作区', async () => {
  await withTwoAreas(async ({ root, areaA, areaB }) => {
    const work = path.join(root, '工作项目');
    await fs.mkdir(work);
    const calls = { created: [], attached: [] };
    const workspace = { workspaceId: 'w-work', path: work, title: '工作项目', async attachSession(id) { calls.attached.push(id); } };
    const registry = {
      list: () => [workspace],
      create: async (dir, title) => { calls.created.push({ dir, title }); return { path: dir, title }; },
    };

    // 即使调用方递进来宿主的工作区注册表，学习区也不读它：只有默认学习区 + 登记过的学习区目录
    const listed = await handleLoopRoute('area', post('area', { op: 'area-dirs' }), { workspaceRegistry: registry });
    const body = await listed.json();
    assert.equal(listed.status, 200, JSON.stringify(body));
    assert.deepEqual(body.data.dirs.map(dir => dir.path), [areaA, areaB], '只列学习区自己的目录，不列宿主工作区');
    assert.equal(body.data.dirs.some(dir => dir.name === '工作项目'), false);

    const extra = path.join(root, '新学习区');
    await fs.mkdir(extra);
    const added = await handleLoopRoute('area', post('area', { op: 'area-dir-add', dir: extra }), { workspaceRegistry: registry });
    assert.equal(added.status, 200, await added.clone().text());
    assert.equal((await added.json()).data.name, '新学习区');
    assert.deepEqual(calls, { created: [], attached: [] }, '添加学习区不登记宿主工作区');

    // 宿主工作区的目录不是学习区：不能拿来读学习数据
    const bad = await handleLoopRoute('overview', new Request(`http://local${LOOP_ROUTES.overview}?area=${encodeURIComponent(work)}&tz=UTC`, { method: 'GET' }), { workspaceRegistry: registry });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'area-invalid');
  });
});

test('侧栏更多菜单：打开即聚焦、方向键循环、Esc 归还焦点，重新打开不重复监听', async () => {
  const src = await fs.readFile(new URL('../../lib/loop/client/zone.js', import.meta.url), 'utf8');
  assert.match(src, /sidebar\.favorite'\), icon: 'bookmark'/);
  assert.match(src, /sidebar\.pinConversation'\), icon: [^\n]*'pin-outline'/);
  for (const kind of ['group', 'row']) assert.ok(src.includes(`...menuTrigger({ kind: '${kind}'`));
  const document = new EventTarget();
  const window = new EventTarget();
  const bind = vm.runInNewContext(src.slice(src.indexOf('function loopBindMenu('), src.indexOf('function loopBuildMenuNode(')) + '\nloopBindMenu', { document, window });
  const focusable = () => ({ focus() { document.activeElement = this; } });
  const anchor = focusable();
  const rows = [focusable(), focusable(), focusable()];
  const node = Object.assign(new EventTarget(), {
    querySelectorAll(selector) {
      assert.equal(selector, '[role="menuitem"]:not(:disabled)');
      return rows;
    },
    remove() {},
  });
  const press = key => node.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
  let closed = 0;
  const close = () => { closed++; };
  anchor.focus();
  const cleanup = bind(node, { anchor }, close);
  assert.equal(document.activeElement, rows[0]);
  for (const [key, index] of [['ArrowUp', 2], ['ArrowDown', 0], ['ArrowDown', 1], ['End', 2], ['Home', 0]]) {
    assert.equal(press(key), false);
    assert.equal(document.activeElement, rows[index]);
  }
  assert.equal(press('Enter'), true, '保留按钮的原生激活行为');
  assert.equal(press('Escape'), false);
  assert.equal(document.activeElement, anchor);
  cleanup();
  const cleanupAgain = bind(node, { anchor, last: true }, close);
  assert.equal(document.activeElement, rows[2]);
  assert.equal(press('Tab'), true);
  assert.equal(document.activeElement, anchor);
  cleanupAgain();
  window.dispatchEvent(new Event('resize'));
  assert.equal(closed, 2);
});

test('学习区面板形态：按本插件登记的学习区分组、可折叠，不再把宿主工作区当分组来源', async () => {
  const zoneSrc = await fs.readFile(new URL('../../lib/loop/client/zone.js', import.meta.url), 'utf8');
  const zoneCss = await fs.readFile(new URL('../../lib/loop/client/zone.css', import.meta.url), 'utf8');
  assert.match(zoneSrc, /useLoopKnownAreas\(/, '学习区面板的分组应来自本插件的学习区名单');
  assert.match(zoneSrc, /loopReadCollapsedAreas\(/, '分组要像工作区面板一样可以收起/展开');
  assert.equal(/state\.areas|nativeAreas/.test(zoneSrc), false, '不再从宿主工作区列表取学习区');
  assert.doesNotMatch(zoneSrc, /loopService\(ctx, 'workspaceRegistry'\)/);
  // 学习区面板多出来的学习功能：分组头部新建对话、行内归档、header ＋ 拦成添加学习区。
  assert.match(zoneSrc, /loop-sidezone-group-add/, '分组头部应有「在这个学习区新建对话」按钮');
  assert.match(zoneSrc, /loop-sidezone-row-act[\s\S]{0,200}sidebar\.archive/, '会话行悬停应有归档操作');
  // 右侧图标与宿主悬停行一一对应：分组头 ⋯ 更多 + 新建对话；会话行 ⋯ 更多 + 归档 + 置顶；⋯ 菜单可展开。
  assert.match(zoneSrc, /loop-sidezone-group-more/, '分组头右侧应有 ⋯ 更多按钮');
  assert.match(zoneSrc, /loop-sidezone-row-more/, '会话行右侧应有 ⋯ 更多按钮');
  assert.match(zoneSrc, /loop-sidezone-row-pin/, '会话行右侧应有置顶（图钉）按钮');
  assert.match(zoneSrc, /loop-sidezone-menu/, '⋯ 应能打开操作菜单');
  // 直接照抄宿主源码：行/分组用宿主 Rows.module.css 的真实类名，图标用宿主文档里的 sprite（dsw-icon-…），不再手画。
  assert.match(zoneSrc, /loopHostRowsPrefix\(\)/, '应从宿主已渲染行读取 Rows CSS 模块前缀（换 hash 也能跟上）');
  for (const suffix of ['projectRow', 'sessionRow', 'rowActions', 'rowResting', 'iconButton', 'rowQuickActions', 'pinIndicator', 'folderActive', 'menuOpen', 'selected']) {
    assert.match(zoneSrc, new RegExp(`hc\\('${suffix}'\\)`), `应使用宿主真实类名 ${suffix}`);
  }
  for (const glyph of ['ellipsis-outline', 'new-chat-outline', 'archive-outline', 'pin-outline', 'pin-fill', 'folder-open', 'folder-close', 'triangle-right-fill']) {
    assert.equal(zoneSrc.includes(glyph), true, `应使用宿主图标 sprite：${glyph}`);
  }
  assert.match(zoneSrc, /loopHostIcon\(/, '图标统一走 loopHostIcon 渲染宿主 sprite');
  assert.match(zoneSrc, /dsw-icon-/, '图标应从宿主 ui-theme 的 symbol sprite 引用');
  for (const cls of ['hoverContent', 'hoverTitle', 'hoverPath', 'hoverTime', 'hoverStatus']) {
    assert.equal(zoneSrc.includes(`'${cls}'`), true, `悬停卡片内容应使用宿主 Rows 的 ${cls} 类`);
  }
  assert.match(zoneCss, /\.loop-sidezone-hovercard\s*\{[^}]*width:\s*244px/, '悬停卡片尺寸应同宿主 HoverCard（244px）');
  // 浮层底色必须跟主题走：浅色主题下不能用写死的深色兜底，否则菜单会变成一块黑底 + 深色字。
  const menuBlock = (zoneCss.match(/\.loop-sidezone-menu\s*\{[^}]*\}/) || [''])[0];
  assert.match(menuBlock, /background:[^;]*light-dark\(/, '⋯ 菜单底色应使用 light-dark 主题兜底');
  assert.doesNotMatch(menuBlock, /#262629|#232830/, '⋯ 菜单底色不能写死深色');
  assert.match(menuBlock, /color:[^;]*light-dark\(/, '⋯ 菜单文字色应跟随主题');
  // 悬停卡片 / ⋯ 菜单必须挂到 document.body（宿主 HoverCard 也是浮层）：挂在侧栏里 fixed 会被 overflow/transform 裁掉、掉到下方。
  assert.match(zoneSrc, /loopBuildHoverCardNode/, '悬停卡片应通过 body 浮层渲染');
  assert.match(zoneSrc, /loopBuildMenuNode/, '⋯ 菜单应通过 body 浮层渲染');
  assert.match(zoneSrc, /document\.body\.appendChild\(node\)/, '浮层节点应 append 到 document.body');
  assert.equal(/className: 'loop-sidezone-hovercard'/.test(zoneSrc), false, '悬停卡片不再渲染在侧栏 React 树里');
  // 定位参照必须是侧栏里真实有尺寸的容器：[data-slot="sidebar"] 是 display:contents，rect 全 0，会把卡片钳到左侧 8px。
  assert.match(zoneSrc, /querySelector\('\[data-loop-study-host\]'\)/, '悬停卡片右侧定位应量 [data-loop-study-host] 的右边界');
  // 图标按钮提示气泡（宿主 Tooltip 同款）：按钮带 data-loop-tip，气泡挂 body。
  assert.match(zoneSrc, /'data-loop-tip'/, '图标按钮应带 data-loop-tip 提示文案');
  assert.match(zoneCss, /\.loop-sidezone-tip\s*\{[^}]*padding:\s*3px 7px/, '提示气泡内边距应同宿主 Tooltip（3px 7px）');
  assert.equal(/document\.querySelector\('\[data-slot="sidebar"\]'\);\s*\n\s*if \(sidebar\) \{ const box/.test(zoneSrc), false, '不能用 display:contents 的 sidebar 槽量位置');
  // 分组头上不再加工作区面板没有的「N 门科目」「当前」徽标（用户要求删掉，保持与工作区面板同形）。
  assert.equal(/loop-sidezone-group-subjects|loop-sidezone-group-current/.test(zoneSrc), false, '分组头不应再渲染科目数/当前徽标');
  assert.equal(/['"]当前学习区['"]|这个学习区里有/.test(zoneSrc), false, '悬停卡片也不应再显示科目数/当前学习区');
  // 收起/展开箭头方向与宿主一致：收起时不加 arrowOpen（▶ 向右），展开时加 arrowOpen（宿主 CSS 旋转 90° → ▾ 向下）。
  assert.match(zoneSrc, /hc\('arrow'\) \+ \(isCollapsed \? '' : ' ' \+ hc\('arrowOpen'\)\)/, '折叠箭头方向应跟宿主 arrow/arrowOpen 一致');
  assert.match(zoneSrc, /studyAreaAddFromPicker\(ctx\)/, '宿主 header 的「＋」在学习区模式下应改为添加学习区');
  // 形态与宿主工作区面板一致：列表下方不出现工作区面板没有的独立版块；行结构照宿主 ProjectRow / SessionRow。
  assert.equal(/loop-sidezone-add-area/.test(zoneSrc), false, '列表下方不能多出工作区面板没有的版块');
  assert.match(zoneSrc, /hc\('slot'\) \+ ' ' \+ hc\('folder'\)/, '分组头应使用宿主的 slot + folder 图标槽');
  assert.match(zoneSrc, /hc\('slot'\) \+ ' ' \+ hc\('chevron'\)/, '分组头应使用宿主的 slot + chevron 展开箭头槽');
  assert.match(zoneSrc, /hc\('projectText'\)/, '分组头应使用宿主的 projectText 容器');
  assert.match(zoneSrc, /hc\('sessionRow'\)/, '会话行应直接使用宿主 sessionRow 类（悬停让位时间等由宿主 CSS 生效）');
  // 点「学习区」页签要先切侧栏模式，不能只等宿主选中变化（目标会话已是当前会话时会“点了没反应”）。
  assert.match(zoneSrc, /studyMode = true;\s*rootEl\.setAttribute\('data-loop-sidebar', 'study'\);\s*schedule\(\);/, '点学习区页签应立即切到学习区侧栏模式');
  // 侧栏自己补拉学习区名单（主区没打开看板时也要列出空学习区分组）；点当前分组头可正常收起/展开。
  assert.match(zoneSrc, /loopCall\('area', \{ op: 'area-dirs' \}\)/, '侧栏应自己补拉学习区名单');
  assert.match(zoneSrc, /const isCollapsed = !needle && collapsed\.has\(group\.key\);/, '分组收起只由折叠状态决定，不能被“当前会话所在分组”锁死');
  assert.equal(/holdsCurrent/.test(zoneSrc), false, '去掉 holdsCurrent：否则点当前分组头永远收不起来');
  assert.match(zoneSrc, /deepstudy\.collapsedAreas\.v2/, '折叠状态存储键升级，清掉之前误收起留下的旧状态');
  assert.match(zoneCss, /--dsw-alias-interactive-bg-hover/, '菜单悬停底色复用宿主 token');
  assert.match(zoneCss, /--dsw-alias-state-business-primary/, '菜单焦点环仍复用宿主 business 主色');
  assert.equal(/loop-sidezone-group-subjects|loop-sidezone-group-current/.test(zoneCss), false, '科目数/当前徽标的样式一并删掉');
  assert.equal(/loop-sidezone-add-area/.test(zoneCss), false);
  // 不再手写重复的行/图标 CSS：行样式交给宿主 Rows.module.css，zone.css 只保留学习区多出来的部分。
  assert.equal(/\.loop-sidezone-row\b/.test(zoneCss), false, '会话行样式应来自宿主，不再自定义 .loop-sidezone-row');
  assert.equal(/\.loop-sidezone-group-head\b/.test(zoneCss), false, '分组行样式应来自宿主，不再自定义 .loop-sidezone-group-head');
  assert.equal(/\.wnFoaW_/.test(zoneCss), false, '不硬编码宿主 hash 前缀，运行时从宿主 DOM 读取');
  const areaSrc = await fs.readFile(new URL('../../lib/loop/client/study-areas.js', import.meta.url), 'utf8');
  assert.match(areaSrc, /async function studyAreaAddFromPicker\(ctx\)/, '添加学习区目录的选择器流程应存在');
  // 点「新会话」不再每点一次就多堆一条「新的学习对话」：已有空白学习对话就复用并收掉多余的空白占位。
  assert.match(areaSrc, /function studyAreaFindBlankSessions\(ctx, areaDir\)/, '应能找出当前学习区里还没开聊的空白学习对话');
  assert.match(areaSrc, /function studyAreaArchiveOtherBlanks\(ctx, areaDir, keepId\)/, '应能收掉同区多余的空白占位');
  assert.match(areaSrc, /function studyAreaSelectedIsBlank\(ctx, areaDir\)/, '应能判断当前正打开的是不是本学习区的空白学习对话');
  assert.match(areaSrc, /if \(defaultArea && studyAreaSelectedIsBlank\(ctx, defaultArea\)\) return;/, '点新会话时只在当前已停在空白学习对话里才跳过；否则一律 area-new 新建');
  // 不能去 openSession 旧列表里的空白会话：旧临时空白可能已失效，打开会让宿主退回「选择工作区 / 标准模式」的通用新草稿。
  assert.equal(/studyAreaBringSession\(ctx, keep\)/.test(areaSrc), false, '不要打开旧列表里的空白占位来“复用”');
  assert.match(areaSrc, /studyAreaArchiveOtherBlanks\(ctx, data\.dir \|\| dir, nextId\)/, '选定学习区后收掉同区其它空白占位');
  assert.match(areaSrc, /studyAreaArchiveOtherBlanks\(ctx, data\.dir, sessionId\)/, '新建后收掉同区多余的空白占位');
  assert.match(areaSrc, /loopCall\('area', \{ op: 'area-new', timezone: learnerTimeZone\(\) \}\)/, '全局新建会话由服务端选择默认学习区');
  const areaHostSrc = await fs.readFile(new URL('../../lib/loop/study-areas.ts', import.meta.url), 'utf8');
  assert.equal(/studyAreaKickoff|live\.followup\(|live\.inject\(/.test(areaHostSrc), false, '选学习区不再自动发开场消息或注入可见消息');
  assert.match(areaHostSrc, /export function studyAreaPromptForSession\(/, '学习区上下文改由系统提示按会话 cwd 带入');
  const routesSrc = await fs.readFile(new URL('../../lib/loop/routes.ts', import.meta.url), 'utf8');
  assert.match(routesSrc, /STUDY_AREA_SECTION/, '系统提示应注册学习区上下文段');
  const runtimeSrc = await fs.readFile(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  assert.match(runtimeSrc, /if \(saved && !next\.has\(loopComparePath\(saved\)\) && next\.size > 0\)/, '保存的当前学习区失效时回落到默认第一项');
  assert.match(zoneSrc, /studyAreaSelectedIsBlank\(ctx, group\.dir\)/, '分组头的＋只在当前已停在空白对话里才跳过，否则新建');
  assert.equal(/studyAreaBringSession\(ctx, keep\)/.test(zoneSrc), false, '分组头的＋也不要打开旧空白占位');
  assert.equal(/DTDBG/.test(areaSrc + zoneSrc), false, '调试提示要清干净');
  assert.match(zoneSrc, /if \(blank && !row\.running\) continue;/, '空白草稿不进入历史列表，正在发送的会话保留');
  // 学习区 hero 芯片点击拦截要按「被点的芯片自己所在的对话根」判断，不能在多会话保活时只比全局第一个根。
  assert.match(areaSrc, /const chipRoot = chip\.closest\('\[data-conversation-content\]'\);/, '芯片点击拦截应按被点芯片自己的对话根判断');
  assert.match(areaSrc, /const inStudyHero = Boolean\(chipRoot\) && \(chip\.hasAttribute\('data-loop-area-chip'\) \|\| \(chipPhase === 'hero' && chipLearning\)\);/, '只有学习区 hero 的芯片才拦，普通工作区 hero 仍走宿主菜单');
  assert.match(areaSrc, /document\.addEventListener\('pointerdown', onActivationCapture, true\)/, '必须在宿主 pointerdown 打开工作区菜单之前拦截');
  assert.match(areaSrc, /document\.addEventListener\('mousedown', onActivationCapture, true\)/, '必须覆盖宿主的 mousedown 菜单入口');
  assert.match(areaSrc, /event\.type === 'click' && studyAreaNewSessionButton/, '新建会话仍只在 click 时触发，不因 pointerdown 重复建会话');
  assert.match(areaSrc, /if \(event\.type !== 'click'\) return;\s*\n\s*studyAreaOpenMenu\(chip, chipSession, ctx\);/, 'pointer 阶段只拦截宿主，学习区菜单统一在 click 阶段打开，避免被 light-dismiss 立即关闭');
  assert.match(areaSrc, /const closeHostPicker = \(chip\) =>/, '打开学习区菜单前必须通过宿主 onClick 收起已打开的宿主菜单');
  assert.match(areaSrc, /chip\.getAttribute\('aria-expanded'\) !== 'true'/, '只有宿主菜单确实展开时才补发 synthetic click，不能反向把它打开');
  assert.match(areaSrc, /if \(bypassHostChip\) return;/, '关闭宿主菜单的 synthetic click 不应再次被学习区拦截');
  assert.match(areaSrc, /button\[data-loop-area-chip\]\[aria-expanded="true"\]/, '观察器要兜底接管新建会话时序里漏拦的宿主菜单');
  assert.match(areaSrc, /querySelectorAll\('\[data-conversation-content\]\[data-conversation-session\]'\)/, '读取 hero 上下文要遍历所有对话根，优先取正在显示的学习 hero');
  assert.match(areaSrc, /installStudyAreaWorkspaceTitles\(ctx\)/, '必须为学习会话补齐宿主 chipTitle，否则 InputBar 不会绑定 Lexical');
  assert.equal(/workspaces\.create\s*\(|workspaceRegistry\s*\./.test(areaSrc), false, '解锁输入不能注册或改写宿主工作区');
});

test('学习区输入解锁：chipTitle 适配只对学习会话 find 生效，不污染工作区列表，且快照身份稳定', async () => {
  const src = await fs.readFile(new URL('../../lib/loop/client/study-areas.js', import.meta.url), 'utf8');
  const originalSnapshot = { items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null };
  const readSnapshot = () => originalSnapshot;
  const list = { getSnapshot: readSnapshot };
  const ctx = {
    get(name) {
      if (name === 'workspaces') return { list };
      if (name === 'sessions') return { list: { getSnapshot: () => ({ byId: { 'deepstudy-area-1': { cwd: 'D:\\Areas\\DeepStudy' } } }) } };
      return undefined;
    },
  };
  const sandbox = {
    console,
    loopIsLearningId: id => /^(deepstudy-|study(?:loop|mate)-)/.test(String(id || '')),
    loopGetActiveArea: () => 'D:\\Areas\\DeepStudy',
    loopKnownAreas: () => [{ path: 'D:\\Areas\\DeepStudy', name: 'DeepStudy' }],
    loopComparePath: value => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(),
    loopAreaPathName: value => String(value || '').split(/[\\/]/).filter(Boolean).at(-1) || '',
  };
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;globalThis.__installStudyAreaWorkspaceTitles = installStudyAreaWorkspaceTitles;', sandbox);
  const off = sandbox.__installStudyAreaWorkspaceTitles(ctx);
  assert.equal(typeof off, 'function');
  const snapshot = list.getSnapshot();
  assert.notEqual(snapshot, originalSnapshot);
  assert.equal(snapshot.items.length, 0, '临时学习区视图不能进入可枚举的工作区列表');
  assert.deepEqual(Array.from(snapshot.items), [], 'map/迭代/长度都应与真实工作区列表一致');

  const view = snapshot.items.find(workspace => workspace.sessionIds.includes('deepstudy-area-1'));
  assert.equal(view.title, 'DeepStudy');
  assert.equal(view.path, 'D:\\Areas\\DeepStudy');
  assert.deepEqual(Array.from(view.sessionIds), ['deepstudy-area-1']);
  assert.equal(snapshot.items.find(workspace => workspace.sessionIds.includes('session-other')), undefined, '普通工作区会话不命中学习区适配');
  assert.equal(snapshot.items.find(workspace => workspace.workspaceId === 'missing'), undefined, '其它 find 谓词不被临时视图污染');
  assert.equal(list.getSnapshot(), snapshot, '同一原始快照必须返回同一包装，避免 useSyncExternalStore 重复渲染');
  off();
  assert.equal(list.getSnapshot, readSnapshot, '卸载时恢复原读取器');
});
