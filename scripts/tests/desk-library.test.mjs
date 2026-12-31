import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('资料区以看板实际宽度收合；窄屏仍有返回笔记和日期标记，焦点有主题色描边', () => {
  const url = new URL('../../lib/loop/client/library-polish.css', import.meta.url);
  const css = existsSync(url) ? readFileSync(url, 'utf8') : '';
  assert.match(css, /@container [^{]+\(max-width:[^}]+[\s\S]*?\.loop-note-mobile-back\s*\{[^}]*display:\s*inline-flex/);
  assert.match(css, /@container [^{]+\(max-width:[^}]+[\s\S]*?\.loop-cal-day-marks/);
  assert.match(css, /:focus-visible\s*\{[^}]*outline:[^;]*var\(--loop-accent/);
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|@media\s*\(max-width/i);
});

// The plugin's view functions share the host's React factory. Exercise the actual
// event handlers and the resulting element trees without booting a second host.
async function page(file, component, data, options = {}) {
  let cursor = 0, tree;
  const state = [], mount = [], calls = [];
  const context = vm.createContext({
    h: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
      return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
    },
    useEffect: run => mount.push(run), useRef: current => ({ current }),
    useMemo: fn => fn(), useCallback: fn => fn, useLoopLocaleRevision: () => 0,
    readPrefs: () => ({}), writePrefs() {}, learnerTimeZone: () => 'UTC',
    loopCall: async (_, body) => { calls.push(body); return body.op === 'search' ? options.search : data; },
    notesApi: async () => data, loopT: key => key, pad2: day => String(day).padStart(2, '0'),
    Icon() {}, Spinner() {}, InlineNotice() {}, MarkdownView() {}, Pill() {}, loopPickerFace() { return null; }, relativeText: String,
    URL, clearTimeout, setTimeout: () => 1, ...options.globals,
  });
  const source = readFileSync(new URL(`../../lib/loop/client/${file}.js`, import.meta.url), 'utf8');
  vm.runInContext(source.replace(/^export \{[^}]+\};/gm, ''), context, { filename: file });
  const render = () => { cursor = 0; tree = context[component]({ area: 'A', onOpenConversation() {}, ...options.props }); };
  function nodes(node) { return node?.children ? [node, ...node.children.flatMap(nodes)] : []; }
  const all = name => nodes(tree).filter(n => n.props.className?.split(' ').includes(name) || n.type === name);
  const one = name => all(name)[0];
  render();
  for (const effect of mount) effect();
  await new Promise(resolve => setImmediate(resolve));
  render();
  return { all, one, render, calls, root: () => tree };
}

test('隐藏的日历、知识中心和收藏夹不发起列表请求', async () => {
  for (const [file, component] of [['calendar', 'StudyCalendar'], ['knowledge', 'StudyKnowledge'], ['favorites', 'StudyFavorites']]) {
    const ui = await page(file, component, { today: '2027-05-20', plans: [], items: [] }, { props: { active: false } });
    assert.equal(ui.calls.length, 0, file);
  }
});

test('收藏：直接匹配域名，能找到来源不同的同名报告', async () => {
  const items = ['a', 'b'].map(id => ({ id, kind: 'report', title: 'Report', source: `https://${id}.example.org/1` }));
  const ui = await page('favorites', 'StudyFavorites', { items });
  ui.one('input').props.onChange({ target: { value: 'B.example' } }); ui.render();
  assert.deepEqual(ui.all('loop-fav-card').map(n => n.props.key), ['b']);
});

test('月末翻页不跳过二月，日期选择器中的方向键不误翻底下的日历', async () => {
  const ui = await page('calendar', 'StudyCalendar', { today: '2028-01-31', plans: [] });
  const next = () => ui.root().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  next(); ui.render();
  assert.equal(ui.one('is-selected').props.key, '2028-02-29');
  ui.one('loop-cal-title').props.onClick(); ui.render(); next(); ui.render();
  assert.equal(ui.one('is-selected').props.key, '2028-02-29');
  assert.equal(ui.all('loop-cal-picker-day').find(n => n.type === 'button').props.key, '2028-03-01');
});

test('关闭所有来源后可恢复默认层，且切换时不打乱按钮位置', async () => {
  const ui = await page('calendar', 'StudyCalendar', { today: '2027-03-31', plans: [] });
  for (const b of ui.all('loop-cal-layer').slice(0, 3)) {
    ui.all('loop-cal-layer').find(n => n.props['data-layer'] === b.props['data-layer']).props.onClick(); ui.render();
    assert.equal(ui.one('loop-cal-layer').props['data-layer'], 'tasks');
  }
  const restore = ui.all('button').find(n => n.children.includes('cal.restoreLayers'));
  assert.ok(restore); restore.props.onClick(); ui.render();
  assert.equal(ui.all('loop-cal-layer').filter(n => n.props['aria-pressed']).length, 3);
});

test('空知识库不摆放不可用的提问、导入和检索表单', async () => {
  const ui = await page('knowledge', 'StudyKnowledge', { libraries: [] });
  assert.ok(ui.one('loop-kn-empty-wrap'));
  for (const part of ['loop-kn-ask', 'loop-kn-import', 'loop-kn-search']) assert.equal(ui.all(part).length, 0);
});

test('检索可直接选库；同一课的两段结果只选中一段，换库清空旧结果', async () => {
  const libraries = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
  const hits = ['1', '2'].map(chunkId => ({ nodeId: 'n1', chunkId, title: chunkId }));
  const ui = await page('knowledge', 'StudyKnowledge', { libraries }, { search: { hits } });
  const choose = id => { assert.ok(ui.one('select')); ui.one('select').props.onChange({ target: { value: id } }); ui.render(); };
  choose('a');
  ui.all('input').find(n => n.props.placeholder === 'knowledge.queryPlaceholder').props.onChange({ target: { value: 'abc' } }); ui.render();
  ui.one('loop-kn-search').props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve)); ui.render();
  assert.equal(ui.calls.at(-1).libraryId, 'a');
  ui.all('button').filter(b => b.children.includes('knowledge.pick'))[1].props.onClick(); ui.render();
  assert.deepEqual(ui.all('is-picked').map(n => n.props.key), ['2']);
  choose('b');
  assert.equal(ui.all('loop-kn-hit').length, 0); assert.equal(ui.all('loop-kn-ask').length, 0);
});

test('收藏键盘切换同步焦点，未保存表单不会被第二个空态按钮清空', async () => {
  const ui = await page('favorites', 'StudyFavorites', { items: [] });
  let focused;
  const buttons = ui.all('loop-fav-tab').map((_, i) => ({ focus: () => { focused = i; } }));
  ui.one('loop-fav-tabs').props.onKeyDown({ key: 'ArrowRight', target: buttons[0], currentTarget: { querySelectorAll: () => buttons }, preventDefault() {} }); ui.render();
  assert.equal(focused, 1); assert.equal(ui.all('loop-fav-tab')[1].props['aria-pressed'], true);
  ui.all('button').find(n => n.children.includes('favorites.newReport')).props.onClick(); ui.render();
  assert.equal(ui.all('button').filter(n => !n.props.disabled && n.children.includes('favorites.newReport')).length, 0);
});

test('笔记可按课节查找；返回列表清除阅读态但保留搜索，废纸篓独立', async () => {
  const note = { id: '1', type: 'note', title: 'A', markdown: 'abc', associations: [{ subject: 'os', title: '调度', node: 'n1' }] };
  const ui = await page('notes', 'NotesView', { resources: { a: note, b: { ...note, id: '2', trashed: true }, c: { ...note, id: '3', associations: [] } } });
  ui.one('input').props.onChange({ target: { value: '调度' } }); ui.render();
  assert.equal(ui.all('loop-note-item').length, 1);
  assert.notEqual(ui.one('loop-note-item').props.role, 'listitem');
  ui.one('loop-note-item').props.onClick(); ui.render();
  assert.ok(ui.one('has-editor'));
  ui.one('loop-note-mobile-back').props.onClick(); ui.render();
  assert.equal(ui.one('has-editor'), undefined);
  assert.equal(ui.one('input').props.value, '调度');
});
