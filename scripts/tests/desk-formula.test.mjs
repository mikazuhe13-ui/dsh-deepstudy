import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
const check = (name, run) => test(name, { skip: !chrome && 'Chrome/Edge unavailable' }, run);
let browser, page;
before(async () => {
  if (!chrome) return;
  const vendor = await build({ entryPoints: [fileURLToPath(new URL('../../lib/loop/client/editor/vendor-entry.js', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'V', platform: 'browser', logLevel: 'silent' });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  page = await browser.newPage();
  await page.route('**/*', route => route.abort());
  await page.setContent('<!doctype html><style>.tiptap{white-space:pre-wrap}</style><div id="mount"></div>');
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.evaluate(() => {
    window.openNote = markdown => {
      window.engine?.destroy();
      window.changes = []; window.request = null; window.state = null;
      window.engine = V.createNoteEngine({ element: document.querySelector('#mount'), markdown,
        renderFormula(tex, display, element) {
          if (tex === 'bad') return false;
          element.textContent = (display ? 'D:' : 'I:') + tex;
          return true;
        },
        onChange: text => changes.push(text), onState: value => { window.state = value; },
        onHostAction(kind, params) { if (kind !== 'formula') return false; window.request = params; return true; },
      });
    };
  });
});
after(async () => browser?.close());
const fresh = markdown => page.evaluate(s => openNote(s), markdown);
const read = () => page.evaluate(() => engine.getMarkdown());
const count = () => page.locator('.loop-note-formula').count();
const cmd = (action, arg) => page.evaluate(([name, value]) => engine.command(name, value), [action, arg]);
const paste = text => page.evaluate(value => {
  const transfer = new DataTransfer();
  transfer.setData('text/plain', value);
  document.querySelector('.tiptap').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
}, text);

check('载入四种定界符与多行公式，原串和严格 Markdown 探针均逐字不变', async () => {
  const md = '求 $a_i^2+b_i^2$ 与 \\(\\sqrt{x}\\)。\n\n$$\n\\frac{x_1}{y_2}\n$$\n\n\\[x < y\\]';
  await fresh(md);
  assert.equal(await count(), 4);
  assert.deepEqual(await page.locator('.loop-note-formula').evaluateAll(nodes => nodes.map(n => [n.dataset.display, n.textContent])), [
    ['false', 'I:a_i^2+b_i^2'], ['false', 'I:\\sqrt{x}'], ['true', 'D:\n\\frac{x_1}{y_2}\n'], ['true', 'D:x < y'],
  ]);
  assert.equal(await read(), md);
  const info = await page.evaluate(s => V.inspectNoteMarkdown(s), md);
  assert.ok(info.stable && info.byteIdentical && info.idempotent, JSON.stringify(info));
  assert.deepEqual(await page.evaluate(() => changes), []);
});

check('代码、金额、转义、未闭合不转；渲染失败保留定界符和源码', async () => {
  const md = '`$x$`\n\n```js\nconst p = "$x$"\n```\n\n$5 and $10, $2.50$ 或 $5–$10。$x+y';
  await fresh(md);
  assert.equal(await count(), 0, await page.locator('.loop-note-formula').allTextContents().then(v => v.join(' ')));
  assert.equal(await read(), md);
  await fresh('\\$x$');
  assert.equal(await count(), 0);
  await fresh('前文 $bad$ 后文');
  assert.equal(await count(), 1);
  assert.equal(await page.locator('.loop-note-formula').textContent(), '$bad$');
  assert.equal(await read(), '前文 $bad$ 后文');
});

check('连续键入只在闭合时转换，转换后仍可继续输入和撤销', async () => {
  for (const text of ['$x^2$', '$$x_1$$', '\\(x+1\\)', '\\[y\\]']) {
    await fresh(''); await page.locator('.tiptap').focus();
    await page.keyboard.type(text.slice(0, -1));
    assert.equal(await count(), 0, text);
    await page.keyboard.type(text.slice(-1));
    assert.equal(await count(), 1, text);
    await page.keyboard.type(' next');
    assert.equal(await read(), text + ' next');
    assert.ok(await cmd('undo'));
    assert.notEqual(await read(), text + ' next');
  }
});

check('混合粘贴保留多行 LaTeX、纯文本和货币，单次撤销；代码块不转', async () => {
  const source = '价格 $5 and $10；$x_i$ \\(a+b\\) $$\n\\begin{matrix}a&b\\\\c&d\\end{matrix}\n$$';
  await fresh(''); await page.locator('.tiptap').focus(); await paste(source);
  assert.equal(await count(), 3);
  assert.equal(await read(), source);
  assert.ok(await cmd('undo')); assert.equal(await read(), '');
  assert.ok(await cmd('redo')); assert.equal(await read(), source);
  await fresh(''); await cmd('codeblock'); await paste('$x$');
  assert.equal(await count(), 0);
  assert.equal(await page.evaluate(() => state.commands.formula), false);
});

check('选中文本交面板，临时只读不使确认失效；双击原位回编，保留原定界符、可撤销', async () => {
  await fresh('a+b'); await page.locator('.tiptap').focus(); await page.keyboard.press('Control+a');
  assert.equal(await page.evaluate(() => state.commands.formula), true);
  assert.ok(await cmd('formula'));
  const insert = await page.evaluate(() => request);
  assert.equal(insert.tex, 'a+b'); assert.equal(insert.raw, '');
  await page.evaluate(() => engine.setEditable(false));
  assert.equal(await cmd('formula', insert), false);
  await page.evaluate(() => engine.setEditable(true));
  assert.ok(await cmd('formula', { ...insert, tex: 'x^2' }));
  assert.equal(await read(), '$x^2$');
  assert.equal(await cmd('formula', insert), false);
  assert.ok(await cmd('undo')); assert.equal(await read(), 'a+b');
  await fresh('原 \\(x\\) 末');
  await page.locator('.loop-note-formula').dblclick();
  const edit = await page.evaluate(() => request);
  assert.equal(edit.tex, 'x'); assert.equal(edit.raw, '\\(x\\)');
  assert.ok(await cmd('formula', { ...edit, tex: 'y' }));
  assert.equal(await read(), '原 \\(y\\) 末');
  assert.ok(await cmd('undo')); assert.equal(await read(), '原 \\(x\\) 末');
});

check('旧面板回执、跨编辑器回执及非法定界符不能覆盖草稿', async () => {
  await fresh('原'); await page.locator('.tiptap').focus(); await page.keyboard.press('End');
  assert.ok(await cmd('formula'));
  const old = await page.evaluate(() => request);
  assert.equal(old.tex, '');
  await page.keyboard.type('new');
  assert.equal(await cmd('formula', { ...old, tex: 'x' }), false);
  assert.equal(await read(), '原new');
  await fresh('原'); assert.ok(await cmd('formula'));
  const now = await page.evaluate(() => request);
  assert.equal(await cmd('formula', { ...old, tex: 'x' }), false);
  for (const tex of ['', '  ', 'x$y', 'a\nb', 'x'.repeat(2049)]) assert.equal(await cmd('formula', { ...now, tex }), false);
  assert.equal(await read(), '原');
});

check('真实 Enter 键输入独立公式多行源码，闭合后可原样重开', async () => {
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
    await fresh(''); await page.locator('.tiptap').focus();
    await page.keyboard.type(open); await page.keyboard.press('Enter');
    await page.keyboard.type('x_1 + y_2'); await page.keyboard.press('Enter');
    await page.keyboard.type(close);
    const raw = open + '\nx_1 + y_2\n' + close;
    assert.equal(await count(), 1, await read());
    assert.equal(await read(), raw);
    await fresh(raw); assert.equal(await count(), 1);
  }
});

check('引用摘录与代码示例重开时保持源码；纯文本粘贴不解析反引号内的公式', async () => {
  const md = '> 摘录 $a_i$\n> $$\n> x=\\frac{1}{2}\n> $$';
  await fresh(md);
  assert.equal(await count(), 2); assert.equal(await read(), md);
  await fresh(''); await page.locator('.tiptap').focus();
  await paste('`$code$` and $x_i$');
  assert.deepEqual(await page.locator('.loop-note-formula').allTextContents(), ['I:x_i']);
  const saved = await read();
  await fresh(saved);
  assert.deepEqual(await page.locator('.loop-note-formula').allTextContents(), ['I:x_i']);
  assert.equal(await page.locator('.tiptap code').textContent(), '$code$');
});

check('金额和转义边界不能吞掉下一段公式，匹配器只尝试指定起点', async () => {
  const samples = ['价格 $3.20，$x+1$', '$3~$10', '$3-$5', '$x$100', '$a\\$b$', '\\$x$', '$$x$', '$x\ny$', '$10$', '$2+3$', '\\(7\\)'];
  const matches = await page.evaluate(rows => rows.map(src => [...src].map((_, i) => V.matchNoteFormula(src, i)?.raw).filter(Boolean)), samples);
  assert.deepEqual(matches, [['$x+1$'], [], [], [], ['$a\\$b$'], [], [], [], [], ['$2+3$'], ['\\(7\\)']]);
});

check('跨段粘贴独立公式不额外插空段；保存后可通过原引擎严格重开', async () => {
  for (const gap of ['\n', '\n\n']) {
    const md = ['开头', '$$\nx_1 + x_2\n$$', '结尾'].join(gap);
    await fresh(''); await page.locator('.tiptap').focus(); await paste(md);
    const saved = await read();
    assert.equal(saved, md);
    const info = await page.evaluate(value => V.inspectNoteMarkdown(value), saved);
    assert.ok(info.byteIdentical && info.stable, JSON.stringify(info));
    await fresh(saved);
    assert.equal(await count(), 1); assert.equal(await read(), md);
  }
});

check('两段普通文字之间插入独立公式，编辑和阅读协议都能识别', async () => {
  await fresh('B'); await page.locator('.tiptap').focus(); await page.keyboard.press('Home'); await page.keyboard.type('A');
  assert.equal(await read(), 'AB');
  assert.ok(await cmd('formula'));
  const initial = await page.evaluate(() => request);
  assert.ok(await cmd('formula', { ...initial, tex: 'x^2', display: true }));
  const saved = await read();
  assert.equal(saved, 'A$$x^2$$B');
  assert.deepEqual(await page.evaluate(md => V.matchNoteFormula(md, 1), saved), { raw: '$$x^2$$', tex: 'x^2', display: true });
  await page.addScriptTag({ path: fileURLToPath(new URL('../../lib/katex/katex.min.js', import.meta.url)) });
  await page.addScriptTag({ path: fileURLToPath(new URL('../../lib/loop/client/courses.js', import.meta.url)) });
  const rendered = await page.evaluate(md => {
    window.NoteEditorVendor = V; window.lessonKatex = () => katex;
    window.h = (tag, props, ...children) => {
      const el = document.createElement(tag); el.append(...children); props?.ref?.(el); return el;
    };
    return renderInline(md, 'f').map(n => typeof n === 'string' ? n : n.querySelector('math')?.getAttribute('display') || n.outerHTML);
  }, saved);
  assert.deepEqual(rendered, ['A', 'block', 'B']);
  await fresh(saved); assert.equal(await count(), 1);
  assert.equal(await page.locator('.loop-note-formula').getAttribute('data-display'), 'true');
});

check('在数字旁插入行内公式不会在下一次打开时变成金额', async () => {
  await fresh('123'); await page.locator('.tiptap').focus(); await page.keyboard.press('Home');
  assert.ok(await cmd('formula'));
  const initial = await page.evaluate(() => request);
  assert.ok(await cmd('formula', { ...initial, tex: 'x', display: false }));
  const saved = await read();
  await fresh(saved); assert.equal(await count(), 1, saved);
});

check('Windows 混合粘贴：仅新输入换行转为 LF，公式内外保持可保存，原稿不被重写', async () => {
  const source = '模型 $$\r\nx_1 = y_2\r\n$$\r\n\r\n`$code$` 及 $d_i$';
  await fresh(''); await page.locator('.tiptap').focus(); await paste(source);
  const md = await read();
  assert.equal(md, source.replace(/\r\n/g, '\n'));
  assert.equal(await page.evaluate(s => V.inspectNoteMarkdown(s).byteIdentical, md), true);
  assert.equal(await page.evaluate(s => V.inspectNoteMarkdown(s).byteIdentical, source), false);
  await fresh(md); assert.equal(await count(), 2);
});

check('公式回编后继续键入数字，保存重开仍是一个公式', async () => {
  await fresh('$a$'); await page.locator('.loop-note-formula').dblclick();
  const initial = await page.evaluate(() => request);
  assert.ok(await cmd('formula', { ...initial, tex: 'x' }));
  await page.keyboard.type('123');
  const md = await read();
  assert.equal(md, '\\(x\\)123');
  await fresh(md); assert.equal(await count(), 1);
  assert.equal(await read(), md);
});

check('独立公式不能跨 Markdown 空段；面板拒绝后没有写入', async () => {
  await fresh(''); assert.ok(await cmd('formula'));
  const initial = await page.evaluate(() => request);
  for (const tex of ['a\n\nb', 'a\n \t\nb', 'a\r\n\r\nb']) {
    assert.equal(await page.evaluate(s => V.matchNoteFormula(s), '$$' + tex + '$$'), null);
    assert.equal(await cmd('formula', { ...initial, tex, display: true }), false);
  }
  assert.equal(await read(), '');
});

check('表格内新建与粘贴只允许单行行内公式，旧单行 display 可以回编', async () => {
  await fresh(''); assert.ok(await cmd('table')); assert.ok(await cmd('formula'));
  const initial = await page.evaluate(() => request);
  assert.equal(initial.inlineOnly, true);
  assert.equal(await cmd('formula', { ...initial, tex: 'x', display: true }), false);
  assert.equal(await cmd('formula', { ...initial, tex: '\na+b\n', display: true }), false);
  assert.ok(await cmd('formula', { ...initial, tex: 'x' }));
  await paste(' $$abc$$ 和 $y$');
  assert.equal(await count(), 2);
  const saved = await read();
  await fresh(saved); assert.equal(await count(), 2, saved);
  await fresh('| $$a$$ | b |\n| --- | --- |\n| c | d |');
  assert.equal(await count(), 1);
  await page.locator('.loop-note-formula').dblclick();
  const old = await page.evaluate(() => request);
  assert.equal(old.inlineOnly, true);
  assert.equal(await cmd('formula', { ...old, tex: '\na+b\n', display: true }), false);
  assert.ok(await cmd('formula', { ...old, tex: 'x', display: true }));
  assert.match(await read(), /\$\$x\$\$/);
  await fresh(''); assert.ok(await cmd('table'));
  await paste('$$\r\na+b\r\n$$');
  const table = await read();
  assert.equal(await count(), 0);
  assert.equal(await page.evaluate(s => V.inspectNoteMarkdown(s).byteIdentical, table), true, table);
  await fresh(table);
  assert.equal(await count(), 0, table);
  assert.match(await page.locator('.tiptap th').first().textContent(), /a\+b/);
});
