import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleNotes } from '../../lib/notes/route.ts';
import { createDeskNotes, deskNoteAssociation } from '../../lib/loop/client/desk-notes.js';
import { noteEditBase } from '../../lib/loop/client/notes.js';

const scope = { area: '/study', subjectSlug: 'math', nodeId: 'n1', subject: '数学', title: '矩阵' };
const ref = { workspace: '/study', subject: 'math', node: 'n1', title: '矩阵' };
const original = { id: 'n-1', type: 'note', title: '初稿', markdown: '甲\r\n乙', parent: 'folder', owner: 'me', associations: [ref, { ...ref, subject: 'physics' }] };

test('完整编辑器提交使用打开时的资源及版本，而不是后来刷新的列表', () => {
  const versions = { 'n-1': 'old' };
  const base = noteEditBase(original, versions);
  versions['n-1'] = 'new';
  const req = base({ id: 'n-1', markdown: '改稿', title: '标题' });
  assert.deepEqual(req, { operation: 'resource', expectedVersion: 'old', resource: { ...original, markdown: '改稿', title: '标题' } });
  assert.equal(noteEditBase(null, {})({ id: 'n-2', markdown: '新建' }).expectedVersion, null);
});

// 走宿主真实 GET / POST，仅用临时数据根替换 DSH 的网络和用户目录。
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'deepstudy-desk-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const api = async payload => {
    const response = await handleNotes(new Request('http://local/api/deepstudy/notes', payload ? { method: 'POST', body: JSON.stringify(payload) } : {}), home);
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body.error.message), { status: response.status, body });
    return body;
  };
  let id = 0;
  const desk = createDeskNotes(api, () => 'note-' + (++id));
  const write = (resource, expectedVersion = null) => api({ operation: 'resource', resource, expectedVersion });
  return { api, desk, write, home };
}

test('删除确认期间侧栏保存新版，确认删除不能用旧正文覆盖新版', async t => {
  const { api, write } = await fixture(t);
  const first = await write(original);
  const source = await readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const slots = [], effects = [];
  let index;
  const ctx = vm.createContext({
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = init;
      return [slots[i], v => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
    },
    useEffect(fn) { effects.push(fn); }, useRef: current => ({ current }), useCallback: fn => fn, useMemo: fn => fn(),
    h: (type, props, ...children) => ({ type, props, children }), loopT: key => key, notesApi: api,
    Icon: 'icon', Pill: 'pill', Spinner: 'spinner', MarkdownView: 'md', deskNoteTarget: () => null,
    InlineNotice: 'notice', LoopClientError: Error, errorText: String, setTimeout: () => {},
  });
  vm.runInContext(source.replace(/^export .*$/gm, ''), ctx);
  ctx.useNoteEditor = () => ({ clearEditorSession() {} });
  const render = () => {
    index = 0; effects.length = 0;
    const nodes = [];
    const walk = el => { if (Array.isArray(el)) el.forEach(walk); else if (el?.type) { nodes.push(el); walk(el.children); } };
    walk(ctx.NotesView({}));
    return key => nodes.find(el => el.props?.['data-note-id'] === key || el.children.includes(key)).props.onClick();
  };
  render(); effects.forEach(fn => fn());
  await new Promise(resolve => setImmediate(resolve));
  render()(original.id);
  render()('note.trashAction');
  const latest = await write({ ...original, markdown: '侧栏新版' }, first.version);
  ctx.publishDeskNote(latest);
  await render()('note.delete.confirm');
  const saved = (await api()).resources[original.id];
  assert.equal(saved.markdown, '侧栏新版');
  assert.ok(!saved.trashed);
  render()('note.trashAction');
  await render()('note.delete.confirm');
  const trashed = (await api()).resources[original.id];
  assert.equal(trashed.trashed, true);
  assert.equal(trashed.markdown, '侧栏新版');
});

test('侧记只按完整身份匹配，区域视图不显示其他区、未关联及废纸篓内容', async t => {
  const { desk, write } = await fixture(t);
  assert.deepEqual(deskNoteAssociation(scope), ref);
  assert.equal(deskNoteAssociation({ area: '/study' }), null);
  assert.equal(deskNoteAssociation({ ...scope, nodeId: ' ' }), null);
  await write(original);
  await write({ ...original, id: 'other', associations: [{ ...ref, node: 'n2' }] });
  await write({ ...original, id: 'bin', trashed: true });
  await write({ ...original, id: 'loose', associations: [] });
  await desk.refresh();
  assert.deepEqual(desk.list(scope).map(n => n.id), ['n-1']);
  assert.deepEqual(desk.list({ area: '/study' }).map(n => n.id).sort(), ['n-1', 'other']);
  for (const candidate of [{ ...scope, area: '/else' }, { ...scope, subjectSlug: 'other' }, { ...scope, nodeId: 'n3' }, {}, { ...scope, nodeId: '' }]) {
    assert.deepEqual(desk.list(candidate), []);
  }
});

test('侧记草稿随课节恢复，摘录只追加一次，未点击保存前不落盘', async t => {
  const { api, desk } = await fixture(t);
  desk.change(scope, { title: '自写', markdown: '之前的想法' });
  const seed = { nonce: 1, text: '第一行\n第二行' };
  desk.seed(scope, seed);
  desk.seed(scope, seed);
  assert.equal(desk.draft({ ...scope, area: '/else' }), undefined);
  assert.equal(desk.draft({ ...scope, subjectSlug: 'other' }), undefined);
  assert.equal(desk.draft({ ...scope, nodeId: 'n2' }), undefined);
  assert.deepEqual((await api()).resources, {});
  await desk.save(scope);
  const saved = Object.values((await api()).resources)[0];
  assert.equal(saved.markdown, '之前的想法\n\n> 第一行\n> 第二行');
  assert.equal(saved.title, '自写');
  assert.deepEqual(saved.associations, [ref]);
  assert.equal(desk.draft(scope), undefined);
});

test('学习区随记直接摘录、换区选课不串稿也不写盘；保存后新客户端从原笔记库找回', async t => {
  const { api, desk, write } = await fixture(t);
  const area = { area: 'D:\\课程 #1\\代数' };
  const other = { area: area.area + '进阶' };
  const lesson = { ...scope, ...area };
  const selection = { nonce: 'once', text: '先看维度\n再计算' };
  desk.change(area, { markdown: '自己的想法' });
  desk.seed(area, selection);
  desk.seed(area, selection);
  desk.change(lesson, { markdown: '课节草稿' });
  desk.seed(other, { nonce: 'other', text: '另一区' });
  await desk.refresh();
  assert.deepEqual((await api()).resources, {});
  assert.equal(desk.draft(area)?.resource.markdown, '自己的想法\n\n> 先看维度\n> 再计算');
  assert.equal(desk.draft(other).resource.markdown, '> 另一区');
  assert.equal(desk.draft(lesson).resource.markdown, '课节草稿');
  const id = await desk.save(area);
  await desk.save(other);
  const saved = (await api()).resources[id];
  assert.ok(saved.source);
  assert.equal(saved.associations, undefined);
  assert.equal(saved.courseRef, undefined);
  assert.equal(saved.markdown, '自己的想法\n\n> 先看维度\n> 再计算');
  await write({ ...saved, id: 'memos', source: 'Memos' });
  await write({ ...saved, id: 'unrelated', source: area.area });
  await write({ ...saved, id: 'deleted', trashed: true });
  await write({ ...saved, id: 'external', origin: { kind: 'file', mode: 'copy', name: 'import.md' } });
  const another = createDeskNotes(api, () => 'n-2');
  await another.refresh();
  assert.deepEqual(another.list(area), [saved]);
  assert.deepEqual(another.list(lesson), []);
  assert.deepEqual(another.list(other).map(n => n.markdown), ['> 另一区']);
  another.edit(area, id);
  another.change(area, { title: '补个标题' });
  await another.save(area);
  assert.deepEqual((await api()).resources[id], { ...saved, title: '补个标题' });
});

test('无有效学习区或课节身份残缺时不能误建随记', async t => {
  const { api, desk } = await fixture(t);
  for (const invalid of [{}, { area: ' ' }, { area: '/study', nodeId: 'n1' }, { ...scope, nodeId: '' }]) {
    desk.change(invalid, { markdown: '正文' });
    desk.seed(invalid, { nonce: 0, text: '摘录' });
    assert.equal(desk.draft(invalid), undefined);
  }
  assert.deepEqual((await api()).resources, {});
});

test('随记并发编辑：旧稿不覆盖新稿，冲突副本刷新后仍属原学习区', async t => {
  const { api, desk } = await fixture(t);
  const area = { area: '/study' };
  desk.change(area, { markdown: '起点' });
  const id = await desk.save(area);
  const another = createDeskNotes(api, () => 'copy');
  await another.refresh();
  another.edit(area, id);
  another.change(area, { markdown: '尚未提交的想法' });
  desk.edit(area, id);
  desk.change(area, { markdown: '最新版本' });
  await desk.save(area);
  await another.refresh();
  await another.save(area);
  assert.equal(another.draft(area).conflict, true);
  assert.equal(another.draft(area).resource.markdown, '尚未提交的想法');
  await another.save(area, true);
  await desk.refresh();
  assert.deepEqual(Object.fromEntries(desk.list(area).map(n => [n.id, n.markdown])), { [id]: '最新版本', copy: '尚未提交的想法' });
  assert.deepEqual(desk.list(scope), []);
  assert.deepEqual(desk.list({ area: '/else' }), []);
});

test('侧记修改只变指定文字，保留其他科目关联、目录及原始换行', async t => {
  const { api, desk, write } = await fixture(t);
  await write(original);
  await desk.refresh();
  desk.edit(scope, 'n-1');
  desk.change(scope, { title: '改名' });
  await desk.save(scope);
  assert.deepEqual((await api()).resources['n-1'], { ...original, title: '改名' });
});

test('编辑时刷新不能推进保存基线，真实 409 保留草稿，可另存而不覆盖新稿', async t => {
  const { api, desk, write } = await fixture(t);
  const first = await write(original);
  await desk.refresh();
  desk.edit(scope, 'n-1');
  desk.change(scope, { markdown: '本地修改' });
  await write({ ...original, markdown: '别处写的' }, first.version);
  await desk.refresh();
  await desk.save(scope);
  assert.equal(desk.draft(scope).conflict, true);
  assert.equal(desk.draft(scope).resource.markdown, '本地修改');
  assert.equal(desk.draft(scope).expectedVersion, first.version);
  await desk.save(scope, true);
  const { resources } = await api();
  assert.equal(resources['n-1'].markdown, '别处写的');
  const copy = Object.values(resources).find(n => n.id !== 'n-1');
  assert.equal(copy.markdown, '本地修改');
  assert.deepEqual(copy.associations, original.associations);
});

test('保存中摘录不被旧回执清空，也不会重复建笔记', async t => {
  const { api, desk } = await fixture(t);
  desk.change(scope, { markdown: '先写' });
  const saving = desk.save(scope);
  desk.seed(scope, { nonce: 2, text: '再摘录' });
  await saving;
  assert.equal(desk.draft(scope).resource.markdown, '先写\n\n> 再摘录');
  await desk.save(scope);
  assert.deepEqual(Object.values((await api()).resources).map(n => n.markdown), ['先写\n\n> 再摘录']);
});

test('卸载释放关闭保护和草稿，已发出的保存回执不能恢复旧状态', async t => {
  const { api } = await fixture(t);
  const page = new EventTarget();
  const desk = createDeskNotes(api, () => 'note-1', null, page);
  const canLeave = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  desk.change(scope, { markdown: '输入中' });
  assert.equal(canLeave(), false);
  const saved = desk.save(scope);
  desk.dispose();
  await saved;
  assert.equal(canLeave(), true);
  assert.equal(desk.draft(scope), undefined);
  assert.deepEqual(desk.list(scope), []);
});

test('两处入口共享正文；未选课节时直接写、追加选文、按快捷键保存；切回时提示恢复', async t => {
  const { home, write, api } = await fixture(t);
  await write(original);
  const parts = await Promise.all(['locale-strings', 'runtime', 'brands', 'notes-fidelity', 'notes', 'desk-notes'].map(name =>
    readFile(new URL('../../lib/loop/client/' + name + '.js', import.meta.url), 'utf8')));
  const factory = parts.join('\n').replace(/^export\s*\{[^}]*\};/gm, '').replace(/^export /gm, '');
  // 只替代宿主 React 的元素工厂和调度器；渲染后手动重绘，GET / POST 仍走正式路由。
  const effects = [];
  const React = { Component: class {}, Fragment: Symbol(), createElement: (type, props, ...children) => ({ type, props, children }),
    useState: init => [typeof init === 'function' ? init() : init, () => {}], useEffect: fn => effects.push(fn),
    useMemo: fn => fn(), useRef: current => ({ current }) };
  const ctx = vm.createContext({ React, TextEncoder, fetch: (url, init) => handleNotes(new Request('http://local' + url, init), home) });
  vm.runInContext(factory, ctx);
  assert.equal(typeof ctx.StudyDeskNotes, 'function');
  await vm.runInContext('deskNoteBook.refresh()', ctx);
  let opened, consumed;
  function render(at, seed) {
    effects.length = 0;
    const tree = ctx.StudyDeskNotes({ scope: at, seed, onOpenNote: id => { opened = id; }, onSeedUsed: nonce => { consumed = nonce; } });
    const elements = [];
    const walk = item => {
      if (Array.isArray(item)) item.forEach(walk);
      else if (item?.type === ctx.DeskNoteEditor) walk(item.type(item.props));
      else if (item?.type) { elements.push(item); walk(item.children); }
    };
    walk(tree);
    return elements;
  }
  // 测试环境不注入 Tiptap，走共用编辑器的原文退路。
  const field = at => render(at).find(el => el.type === 'textarea')?.props;
  const area = { area: '/study' };
  assert.ok(field(area), '无需课节就有编辑框');
  field(area).onInput({ target: { value: '自己写' } });
  render(area, { nonce: 1, text: '待摘录' });
  for (const effect of effects) effect()?.();
  assert.equal(consumed, 1);
  assert.equal(field(area).defaultValue, '自己写\n\n> 待摘录');
  assert.equal(field(scope).defaultValue, '');
  assert.ok(render(area).some(el => el.props?.role === 'status' && el.children.some(text => /恢复.*未保存/.test(text))));
  assert.deepEqual(Object.keys((await api()).resources), ['n-1']);
  for (const metaKey of [false, true]) {
    const box = field(area);
    let prevented = false;
    await box.onKeyDown({ key: 's', ctrlKey: !metaKey, metaKey, preventDefault() { prevented = true; } });
    assert.ok(prevented);
    assert.equal(field(area).defaultValue, '');
    if (!metaKey) field(area).onInput({ target: { value: '第二篇' } });
  }
  assert.deepEqual(Object.values((await api()).resources).filter(n => n.id !== 'n-1').map(n => n.markdown).sort(), ['自己写\n\n> 待摘录', '第二篇'].sort());
  const full = render(scope).find(el => el.type === 'button' && el.props['aria-label']?.includes('打开完整笔记'));
  full.props.onClick();
  assert.equal(opened, 'n-1');
  field(scope).onInput({ target: { value: '正在写' } });
  assert.equal(field({ ...scope }).defaultValue, '正在写');
  assert.equal(field({ ...scope, nodeId: 'n2' }).defaultValue, '');
  assert.equal(field(scope).defaultValue, '正在写');
});
