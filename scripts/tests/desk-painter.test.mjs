import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(p => p && existsSync(p));

// Bundle only the extension under test, not the main application's in-progress vendor entry.
const extension = './lib/loop/client/editor/format-painter.js';
const source = `
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Highlight } from '@tiptap/extension-highlight';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { NoteImage } from './lib/loop/client/editor/image-node.js';
import { NoteFormula } from './lib/loop/client/editor/formula.js';
import { NoteFormatPainter, runNoteFormat, noteFormatState } from '${extension}';
const make = element => new Editor({element, injectCSS:false,
  extensions:[StarterKit.configure({trailingNode:false,link:{openOnClick:false,autolink:false}}),
    Highlight,TaskItem,TaskList,NoteImage,NoteFormula,NoteFormatPainter],
  content:'<p><strong>source</strong> plain <em>target</em> last</p>'});
window.e = make(document.querySelector('#one'));
window.other = make(document.querySelector('#two'));
window.fmt = (action,arg,editor=e)=>runNoteFormat(editor,action,arg);
window.snap = (editor=e)=>noteFormatState(editor.state);
window.select = (from,to=from)=>{ e.commands.setTextSelection({from,to}); e.view.focus(); };
window.release = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); };
`;

test('格式刷 · 独立 Chrome 真实 Tiptap', { skip: !chrome && '请设置 CHROME_PATH' }, async t => {
  assert.ok(existsSync(new URL('../../' + extension, import.meta.url)), '缺少笔记格式刷扩展');
  const bundle = await build({ stdin: { contents: source, resolveDir: root }, write: false, bundle: true, platform: 'browser' });
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.setContent('<style>.tiptap{font:20px monospace;white-space:pre-wrap}</style><div id="one"></div><div id="two"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const reset = () => page.evaluate(() => {
    e.setEditable(true, false); fmt('painter','cancel');
    e.commands.setContent('<p><strong>source</strong> plain <em>target</em> last</p>');
    select(1,7);
  });

  await t.test('真实鼠标拖动期间不动原文，释放后替换样式且单次退出，撤销独立', async () => {
    await reset();
    const before = await page.evaluate(() => e.getHTML());
    assert.equal(await page.evaluate(() => fmt('painter','once')), true);
    const box = await page.locator('#one em').boundingBox();
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 });
    await page.evaluate(() => release());
    assert.equal(await page.evaluate(() => e.getHTML()), before);
    await page.mouse.up(); await page.evaluate(() => release());
    assert.match(await page.evaluate(() => e.getHTML()), /<strong>target<\/strong>/);
    assert.equal(await page.evaluate(() => snap().painter), '');
    assert.equal(await page.evaluate(() => { e.commands.undo(); return e.getHTML(); }), before);
  });

  await t.test('键盘只在完成选择后应用，连续模式可多次使用，Esc 取消且不污染其他实例', async () => {
    await reset();
    await page.keyboard.press('Control+Shift+c');
    assert.equal(await page.evaluate(() => snap().painter), 'once');
    await page.evaluate(() => { fmt('painter','locked'); select(14); });
    assert.equal(await page.evaluate(() => snap(other).painter), '');
    await page.keyboard.down('Shift');
    for (let i=0; i<6; i++) await page.keyboard.press('ArrowRight');
    await page.evaluate(() => release());
    assert.match(await page.evaluate(() => e.getHTML()), /<em>target<\/em>/);
    await page.keyboard.up('Shift'); await page.evaluate(() => release());
    assert.match(await page.evaluate(() => e.getHTML()), /<strong>target<\/strong>/);
    assert.equal(await page.evaluate(() => snap().painter), 'locked');
    await page.evaluate(() => select(21));
    await page.keyboard.press('Shift+End'); await page.evaluate(() => release());
    assert.match(await page.evaluate(() => e.getHTML()), /<strong>last<\/strong>/);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => snap().painter), '');
  });

  await t.test('Chrome 延迟 selectionchange 时以原生键盘释放端点为准，不能漏刷或只刷前半段', async () => {
    await reset();
    await page.evaluate(() => {
      fmt('painter', 'once'); select(14);
      window.delaySelection = event => event.stopImmediatePropagation();
      document.addEventListener('selectionchange', delaySelection, true);
    });
    try {
      await page.keyboard.down('Shift');
      await page.keyboard.press('End');
      assert.deepEqual(await page.evaluate(() => [document.getSelection().toString(), e.state.selection.empty]), ['target last', true]);
      await page.keyboard.up('Shift'); await page.evaluate(() => release());
      assert.match(await page.evaluate(() => e.getHTML()), /<strong>target last<\/strong>/);
      assert.equal(await page.evaluate(() => snap().painter), '');
    } finally {
      await page.evaluate(() => document.removeEventListener('selectionchange', delaySelection, true));
      await page.keyboard.up('Shift');
    }
  });

  await t.test('清除只改选区行内格式；保留段落、链接、图片和数学原子，支持撤销', async () => {
    await reset();
    const before = await page.evaluate(() => {
      e.commands.setContent({ type:'doc', content:[
        {type:'heading',attrs:{level:2},content:[{type:'text',text:'Head',marks:[{type:'bold'}]}]},
        {type:'paragraph', content:[
          {type:'text',text:'link',marks:[{type:'link',attrs:{href:'https://example.org/'}},{type:'highlight'}]},
          {type:'formula',attrs:{tex:'a+b',raw:'$a+b$',display:false},marks:[{type:'italic'}]},
          {type:'image',attrs:{src:'deepstudy-asset:img1'},marks:[{type:'bold'}]},
        ]},
        {type:'codeBlock',content:[{type:'text',text:'const x=0;'}]},
      ]});
      e.commands.selectAll(); e.view.focus(); return e.getJSON();
    });
    assert.equal(await page.evaluate(() => snap().canClear), true);
    await page.keyboard.press('Control+Alt+Backslash');
    const expected = structuredClone(before);
    delete expected.content[0].content[0].marks;
    expected.content[1].content[0].marks = expected.content[1].content[0].marks.filter(m => m.type === 'link');
    assert.deepEqual(await page.evaluate(() => e.getJSON()), expected);
    assert.equal(await page.evaluate(() => snap().canClear), false);
    assert.deepEqual(await page.evaluate(() => { e.commands.undo(); return e.getJSON(); }), before);
  });

  await t.test('吸取链接内字样不带地址，目标链接保留；代码标记不排挤目标链接', async () => {
    for (const mark of ['strong','code']) {
      await reset();
      const initial = await page.evaluate(tag => {
        e.commands.setContent('<p><a href="https://example.org/source"><'+tag+'>AAA</'+tag+'></a> <a href="https://example.org/target">BBB</a> CCC</p>');
        select(1,4); fmt('painter','once'); select(5);
        return e.getHTML();
      }, mark);
      await page.keyboard.press('Shift+End'); await page.evaluate(() => release());
      const result = await page.evaluate(() => e.getJSON().content[0].content);
      assert.equal(result.find(n=>n.text.includes('BBB')).marks.find(m=>m.type==='link')?.attrs.href, 'https://example.org/target');
      const last = result.at(-1);
      assert.ok(last.text.includes('CCC'));
      assert.deepEqual(last.marks?.map(m=>m.type), [mark === 'strong' ? 'bold' : 'code'], JSON.stringify({ mark, initial, result }));
    }
  });

  await t.test('Meta 快捷键吸取多种行内样式，跨公式和图片应用后单步复原', async () => {
    await reset();
    const before = await page.evaluate(() => {
      e.commands.setContent({type:'doc',content:[{type:'paragraph',content:[
        {type:'text',text:'ABC',marks:['italic','underline','strike','highlight'].map(type=>({type}))},
        {type:'text',text:' text'},
        {type:'formula',attrs:{raw:'$x$',tex:'x'}},
        {type:'image',attrs:{src:'deepstudy-asset:img1'}},
        {type:'text',text:'end'},
      ]}]});
      select(1,4); return e.getJSON();
    });
    await page.keyboard.press('Meta+Shift+c');
    assert.equal(await page.evaluate(() => snap().painter), 'once');
    await page.evaluate(() => select(4));
    await page.keyboard.press('Shift+End'); await page.evaluate(() => release());
    const painted = await page.evaluate(() => e.getJSON().content[0].content);
    assert.deepEqual(painted.filter(n=>n.type!=='text'), before.content[0].content.filter(n=>n.type!=='text'));
    assert.deepEqual(painted.at(-1).marks, before.content[0].content[0].marks);
    assert.deepEqual(await page.evaluate(() => { e.commands.undo(); return e.getJSON(); }), before);
    await page.evaluate(() => select(1,4));
    await page.keyboard.press('Meta+Alt+Backslash');
    assert.equal(await page.evaluate(() => snap().canClear), false);
  });

  await t.test('只读禁用并退出；光标清除只影响后续输入，活动状态反映当前块', async () => {
    await reset();
    assert.equal(await page.evaluate(() => snap().active.bold), true);
    assert.equal(await page.evaluate(() => { fmt('painter','locked'); e.setEditable(false,false); return fmt('clear-format'); }), false);
    assert.deepEqual(await page.evaluate(() => [snap().painter,snap().canClear,snap().canPaint,fmt('painter','once')]), ['',false,false,false]);
    const html = await page.evaluate(() => { e.setEditable(true,false); select(4); fmt('clear-format'); return e.getHTML(); });
    assert.match(html, /<strong>source<\/strong>/);
    await page.keyboard.type('X');
    assert.match(await page.evaluate(() => e.getHTML()), /<strong>sou<\/strong>X<strong>rce<\/strong>/);
    assert.equal(await page.evaluate(() => { e.commands.setContent('<h3>Head</h3>'); select(2); return snap().active.h3; }), true);
    assert.equal(await page.evaluate(() => { e.commands.setContent('<ul><li>List</li></ul>'); select(3); return snap().active.ul; }), true);
    assert.equal(await page.evaluate(() => { e.commands.setContent('<pre><code>code</code></pre>'); select(2); return snap().canPaint; }), false);
  });
  await page.evaluate(() => { e.destroy(); other.destroy(); });
  assert.deepEqual(errors, []);
});
