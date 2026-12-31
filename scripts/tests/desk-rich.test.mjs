import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import vm from 'node:vm';
import { createDeskNotes } from '../../lib/loop/client/desk-notes.js';

const src = new URL('../../lib/loop/client/', import.meta.url);
const read = name => readFile(new URL(name, src), 'utf8');
const parts = await Promise.all(['locale-strings', 'runtime', 'brands', 'notes-fidelity', 'notes', 'desk-notes'].map(name => read(name + '.js')));
const factory = parts.join('\n').replace(/^export\s*\{[^}]*\};/gm, '').replace(/^export /gm, '');

// 只模拟宿主的挂载/重绘和 vendor 边界；按钮、切原文、草稿及保存门控都走真实实现。
function mount() {
  const hooks = [], effects = [], engines = [], writes = [];
  let cursor = 0, live = '', stable = true, finishReading;
  function slot(init) {
    const i = cursor++;
    return hooks[i] ||= { current: typeof init === 'function' ? init() : init };
  }
  const React = {
    Component: class {}, Fragment: Symbol(), createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(init) { const s = slot(init); return [s.current, next => { s.current = typeof next === 'function' ? next(s.current) : next; }]; },
    useMemo: init => slot(init).current, useCallback: fn => slot(() => fn).current, useRef: slot,
    useEffect(fn, deps) {
      const s = slot();
      if (!s.deps || deps.some((value, i) => value !== s.deps[i])) {
        s.deps = deps; effects.push(() => { s.cleanup?.(); s.cleanup = fn(); });
      }
    },
  };
  const calls = [];
  const ctx = vm.createContext({ React, TextEncoder, setTimeout, clearTimeout,
    FileReader: class {
      readAsDataURL() { finishReading = () => { this.result = 'data:image/png;base64,AA=='; this.onload(); }; }
    },
    NoteEditorVendor: {
      probeNoteMarkdown: text => stable ? text : text + '!',
      createNoteEngine(handlers) {
        engines.push(handlers); live = handlers.markdown;
        handlers.onState({ editable: true, commands: { heading: true, bold: true, ul: true, table: true, find: true, outline: true } });
        return { command(action, arg) {
          calls.push([action, arg]);
          if (action === 'image') { live += `![](${arg})`; handlers.onChange(live); }
          return true;
        }, getMarkdown: () => live, destroy() {} };
      },
    },
    fetch: async (url, init) => {
      if (!init?.body) return Response.json({ resources: {}, resourceVersions: {} });
      const body = JSON.parse(init.body); writes.push(body);
      return Response.json({ resource: body.resource, version: 'new' });
    },
  });
  vm.runInContext(factory, ctx);
  const scope = { area: '/a' };
  function render() {
    cursor = 0; const nodes = [];
    function walk(n) {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n?.type) return;
      if (typeof n.type === 'function') return walk(n.type(n.props));
      if (n.props.ref) n.props.ref.current = new EventTarget();
      nodes.push(n); walk(n.children);
    }
    walk(ctx.StudyDeskNotes({ scope }));
    for (const run of effects.splice(0)) run();
    return nodes;
  }
  return { render, engines, calls, writes,
    input(text) { live = text; engines.at(-1).onChange(text); },
    block() { stable = false; },
    async finishImage() { finishReading(); await new Promise(resolve => setImmediate(resolve)); },
    cleanup() { for (const s of hooks) s.cleanup?.(); },
  };
}

test('右栏由看板工具栏驱动真实编辑接口，启用项派发到对应引擎，标题及菜单使用独立 ID', t => {
  const m = mount(); t.after(m.cleanup);
  m.render();
  assert.equal(m.engines.length, 1, '打开随记必须创建 Tiptap 引擎');
  const nodes = m.render();
  const tool = (name, arg) => nodes.find(n => n.props['data-tool'] === name && n.props['data-arg'] === arg);
  for (const [name, arg] of [['heading', '2'], ['bold'], ['ul'], ['find'], ['outline']]) {
    const button = tool(name, arg);
    assert.equal(button.props.disabled, false);
    button.props.onClick();
  }
  assert.equal(tool('row-delete'), undefined, '表格外不挤占侧栏');
  const trigger = tool('insert');
  trigger.props.onClick({ detail: 1 });
  const expanded = m.render();
  const popup = expanded.find(n => n.props.role === 'menu');
  assert.equal(popup.props.id, trigger.props['aria-controls']);
  assert.notEqual(popup.props.id, 'loop-note-insert-popup');
  expanded.find(n => n.props['data-tool'] === 'table').props.onClick();
  assert.deepEqual(m.calls, [['heading', 2], ['bold', undefined], ['ul', undefined], ['find', undefined], ['outline', undefined], ['table', undefined]]);
  const title = nodes.find(n => n.props.type === 'text');
  assert.ok(title.props.id && title.props.id !== 'loop-note-title');
  title.props.onChange({ target: { value: '线代' } });
  m.input('## 内积');
  m.render();
  assert.equal(m.engines.length, 1, '本人键入不可重建编辑器');
});

test('视觉稿往返不安全时拦截写入，切原文后仍可逐字保存随记及标题', async t => {
  const m = mount(); t.after(m.cleanup);
  m.render();
  assert.equal(m.engines.length, 1, '不是退化为独立 textarea');
  m.render().find(n => n.props.type === 'text').props.onChange({ target: { value: '实验' } });
  m.input('**保留我**'); m.block();
  const save = () => m.render().find(n => n.type === 'button' && n.children.includes('保存笔记')).props.onClick();
  await save(); assert.equal(m.writes.length, 0);
  m.render().find(n => n.props.className?.includes('loop-note-source-toggle')).props.onClick();
  const area = m.render().find(n => n.type === 'textarea');
  assert.equal(area.props.defaultValue ?? area.props.value, '**保留我**');
  area.props.onInput({ target: { value: '**保留我**\n\n尾行' } });
  await save();
  assert.equal(m.writes.length, 1);
  assert.equal(m.writes[0].resource.title, '实验');
  assert.equal(m.writes[0].resource.markdown, '**保留我**\n\n尾行');
  assert.equal(m.writes[0].resource.source, 'deepstudy:area:v1:/a');
});

test('看板上传的图片即时供侧栏编辑使用；刷新只保留关联图片，卸载释放数据', async () => {
  const image = { id: 'pic-1', type: 'image', src: 'data:image/png;base64,AA==' };
  const note = { id: 'note-1', type: 'note', source: 'deepstudy:area:v1:/a', markdown: '![图](deepstudy-asset:pic-1)' };
  const book = createDeskNotes(async () => ({ resources: { 'pic-1': image, 'pic-2': { ...image, id: 'pic-2' }, 'note-1': note }, resourceVersions: { 'note-1': 'a' } }));
  book.received({ resource: image, version: 'image-version' });
  assert.deepEqual(book.assets, { 'pic-1': image.src });
  await book.refresh();
  assert.deepEqual(book.assets, { 'pic-1': image.src });
  book.dispose();
  assert.deepEqual(book.assets, {});
});

test('图片读入时按钮、编辑器快捷键及切原文均不得抢先保存或丢失图片', async t => {
  const m = mount(); t.after(m.cleanup);
  m.render(); m.input('正文');
  const save = () => m.render().find(n => n.type === 'button' && n.children.includes('保存笔记')).props.onClick();
  const input = m.render().find(n => n.props.type === 'file');
  input.props.onChange({ target: { files: [{ type: 'image/png', size: 1 }] } });
  m.engines.at(-1).onSave();
  assert.equal(m.writes.length, 0, '快捷键不能先写入不含图片的笔记');
  await save();
  assert.equal(m.writes.length, 0);
  m.render().find(n => n.props.className?.includes('loop-note-source-toggle')).props.onClick();
  const pending = m.render();
  assert.ok(!pending.some(n => n.type === 'textarea'));
  assert.ok(pending.some(n => n.props.role === 'status' && n.children.some(text => /图片/.test(text))));
  await m.finishImage();
  await save();
  assert.deepEqual(m.writes.map(w => w.resource.type), ['image', 'note']);
  assert.equal(m.writes[1].resource.markdown, `正文![](deepstudy-asset:${m.writes[0].resource.id})`);
});

test('原文可回到所见即所得，采用最新稿并保留未保存状态；不支持的内容留在原文', async t => {
  const m = mount(); t.after(m.cleanup);
  const toggle = mode => {
    const button = m.render().find(n => n.props.className?.includes('loop-note-' + mode + '-toggle'));
    assert.ok(button, '需要 ' + mode + ' 模式入口');
    button.props.onClick();
  };
  const writeSource = value => m.render().find(n => n.type === 'textarea').props.onInput({ target: { value } });
  m.render(); toggle('source'); toggle('visual');
  m.render(); assert.equal(m.engines.length, 2, '空稿也能切回');
  m.input('第一版'); toggle('source');
  writeSource('![外部](https://example.org/img.png)'); toggle('visual');
  assert.ok(m.render().some(n => n.type === 'textarea'));
  assert.equal(m.engines.length, 2);
  writeSource('## 更新后的标题'); toggle('visual');
  const current = m.render();
  assert.equal(m.engines.at(-1).markdown, '## 更新后的标题');
  assert.ok(current.some(n => n.props['data-dirty'] === true));
  assert.equal(m.writes.length, 0);
  await current.find(n => n.type === 'button' && n.children.includes('保存笔记')).props.onClick();
  assert.equal(m.writes[0].resource.markdown, '## 更新后的标题');
});

test('不稳定的 Markdown 不切回所见即所得，原文仍能精确保存', async t => {
  const m = mount(); t.after(m.cleanup);
  m.render(); m.input('测试  ');
  m.render().find(n => n.props.className?.includes('loop-note-source-toggle')).props.onClick();
  m.block();
  const button = m.render().find(n => n.props.className?.includes('loop-note-visual-toggle'));
  assert.ok(button);
  button.props.onClick();
  assert.equal(m.render().find(n => n.type === 'textarea').props.defaultValue, '测试  ');
  assert.equal(m.engines.length, 1);
  await m.render().find(n => n.type === 'button' && n.children.includes('保存笔记')).props.onClick();
  assert.equal(m.writes[0].resource.markdown, '测试  ');
});

const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
test('真实 Tiptap 双实例：查找、大纲和 Esc 返回焦点均限定在所属编辑器', { skip: !chrome }, async t => {
  const vendor = await build({ entryPoints: [fileURLToPath(new URL('editor/vendor-entry.js', src))], bundle: true, write: false, format: 'iife', globalName: 'V', platform: 'browser', logLevel: 'silent' });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div class="loop-root loop-desk-notes" style="width:280px">' +
    '<div class="loop-note-rich-wrap"><div class="loop-note-engine"></div></div>'.repeat(2) + '</div>');
  await page.addStyleTag({ content: (await read('style.css')) + '\n' + (await read('desk-notes.css')) });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.evaluate(() => {
    window.engines = Array.from(document.querySelectorAll('.loop-note-engine'), (element, i) => V.createNoteEngine({ element, markdown: '# Test ' + i }));
    for (const engine of engines) { engine.command('find'); engine.command('outline'); }
  });
  const panes = page.locator('.loop-note-rich-wrap');
  for (let i = 0; i < 2; i++) {
    const pane = panes.nth(i);
    assert.equal(await pane.locator('[data-find-bar]').count(), 1);
    assert.equal(await pane.locator('[data-outline-item]').innerText(), 'Test ' + i);
    assert.equal(await pane.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  }
  await panes.nth(1).locator('[data-find-input]').press('Escape');
  assert.equal(await panes.nth(1).locator('.tiptap').evaluate(el => el === document.activeElement), true);
  assert.equal(await panes.nth(0).locator('[data-find-bar]').isVisible(), true);
  await page.evaluate(() => engines.forEach(engine => engine.destroy()));
  assert.equal(await page.locator('[data-find-bar], [data-outline-panel]').count(), 0);
});
