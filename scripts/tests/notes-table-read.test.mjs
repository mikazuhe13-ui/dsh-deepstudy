import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'node:fs';
import * as rich from '../../lib/loop/client/rich-markdown.js';
import { LOOP_ZH } from '../../lib/loop/client/locale-strings.js';

/*
 * 只读表格回归（task-9）：
 * - 真实 courses.js 的 MarkdownView 通过 node:vm 加载，h 用纯对象记录 React 元素树；
 * - 真实 rich-markdown.js 的 markdownToHtml 直接导入；
 * - 输入取自 Tiptap 3.35.3 实际序列化样式（对齐列、填充空格、a \| b、行内代码转义）。
 * 不启动浏览器、不写 DOM、不依赖任何运行时包。
 */

const CLIENT = new URL('../../lib/loop/client/', import.meta.url);
const [coursesSource, richSource] = await Promise.all([
  fs.readFile(new URL('courses.js', CLIENT), 'utf8'),
  fs.readFile(new URL('rich-markdown.js', CLIENT), 'utf8'),
]);

/* React.createElement 的纯对象替身；像 React 一样把嵌套数组摊平成直接子元素。 */
function flattenChildren(children) {
  const out = [];
  for (const child of children) {
    if (Array.isArray(child)) out.push(...flattenChildren(child));
    else out.push(child);
  }
  return out;
}

function h(type, props, ...children) {
  return { type, props: props || {}, children: flattenChildren(children) };
}

function newContext() {
  const context = {
    h,
    useMemo: fn => fn(),
    Icon: function Icon() { return null; },
    /* 与 runtime.js 的 loopT 同语义：没有 locale 服务时按中文表取值并插值。 */
    loopT: (key, params = {}) => Object.entries(params)
      .reduce((out, [name, value]) => out.split('{' + name + '}').join(String(value)), LOOP_ZH[key] || key),
    console,
  };
  context.globalThis = context;
  vm.createContext(context);
  return context;
}

function stripExports(source) {
  return source.replace(/^export\s*\{[^}]*\};[ \t]*$/gm, '/* export stripped for bundle simulation */');
}

/* 单独加载真实 courses.js：此时没有 rich-markdown 的共享声明，走动态检查后的回退。 */
function loadCoursesOnly() {
  const context = newContext();
  vm.runInContext(
    "'use strict';\n"
      + coursesSource
      + '\n;globalThis.__readTableTest = { MarkdownView: typeof MarkdownView === "function" ? MarkdownView : null, splitTableRow: typeof splitTableRow === "function" ? splitTableRow : null };',
    context,
  );
  return context;
}

/* 模拟 build-loop-client.mjs：courses.js 与 rich-markdown.js 直接拼进同一 factory 作用域。 */
function loadConcatenated() {
  const context = newContext();
  vm.runInContext(
    "'use strict';\n"
      + coursesSource
      + '\n/* ── rich-markdown.js ── */\n'
      + stripExports(richSource)
      + '\n;globalThis.__readTableTest = { MarkdownView, markdownToHtml, splitTableRow, isTableSep, tableAlignments };',
    context,
  );
  return context;
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
  visit(node);
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, visit);
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (!node || typeof node !== 'object') return '';
  return (node.children || []).map(textOf).join('');
}

function hasNode(node, predicate) {
  let found = false;
  walk(node, item => { if (predicate(item)) found = true; });
  return found;
}

function nodesOfType(tree, type) {
  const found = [];
  walk(tree, node => { if (node.type === type) found.push(node); });
  return found;
}

function countNodes(node, predicate) {
  let count = 0;
  walk(node, item => { if (predicate(item)) count += 1; });
  return count;
}

/* 直接子元素的形状：文本子元素保留字符串，元素子元素只记 tag 名。 */
function childSummary(node) {
  return (node.children || []).map(child => typeof child === 'string' ? child : child.type);
}

/* 从 MarkdownView 返回的 h 树里读出每张表的 [{tag,text,style}] 行。 */
function courseTables(tree) {
  const tables = [];
  walk(tree, node => {
    if (node.type !== 'table') return;
    const rows = [];
    walk(node, row => {
      if (row.type !== 'tr') return;
      rows.push((row.children || [])
        .filter(child => child && (child.type === 'th' || child.type === 'td'))
        .map(cell => ({ tag: cell.type, text: textOf(cell), style: cell.props.style, node: cell })));
    });
    tables.push(rows);
  });
  return tables;
}

/* 从 markdownToHtml 的已知结构里读出每张表的 [{tag,text,style,html}] 行。 */
function htmlTables(html) {
  const tables = [];
  const tableRe = /<table>([\s\S]*?)<\/table>/g;
  let tableMatch;
  while ((tableMatch = tableRe.exec(html))) {
    const rows = [];
    const rowRe = /<tr>([\s\S]*?)<\/tr>/g;
    let rowMatch;
    while ((rowMatch = rowRe.exec(tableMatch[1]))) {
      const cells = [];
      const cellRe = /<(th|td)([^>]*)>([\s\S]*?)<\/\1>/g;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) {
        const style = /\bstyle="([^"]*)"/.exec(cellMatch[2]);
        cells.push({
          tag: cellMatch[1],
          style: style ? style[1] : null,
          html: cellMatch[3],
          text: cellMatch[3].replace(/<br\s*\/?>/g, '').replace(/<[^>]+>/g, ''),
        });
      }
      rows.push(cells);
    }
    tables.push(rows);
  }
  return tables;
}

/* Tiptap 3.35.3 实际写回的形状：列宽填充、:------/---:/:------:、a \| b、**重点**。 */
const TIPTAP_LESSON = [
  '## 进程笔记',
  '',
  '| 内容     | 数值  | 解释     |',
  '| :------ | ---: | :------: |',
  '| a \\| b | 12  | **重点** |',
  '|        | 0   |        |',
  '',
  '表格后的正文仍在。',
].join('\n');

const ALIGN_TABLE = [
  '| 左 | 中 | 右 | 默认 |',
  '| :--- | :---: | ---: | --- |',
  '| l | c | r | d |',
].join('\n');

const CODE_TABLE = [
  '| 表达式 | 说明 |',
  '| :--- | ---: |',
  '| `a \\| b` | 位或 |',
  '| `x \\| y \\| z` | 多段 |',
].join('\n');

const COURSE_ALIGNS = ['left', 'right', 'center'];
const HTML_ALIGNS = ['text-align: left', 'text-align: right', 'text-align: center'];

test('共享拆行能力：转义竖线不拆列，奇偶反斜杠与可选边框都按 GFM/Tiptap 语义', () => {
  assert.equal(typeof rich.splitTableRow, 'function', 'rich-markdown 应导出共享拆行函数供阅读页复用');
  assert.equal(typeof rich.tableAlignments, 'function', 'rich-markdown 应导出对齐解析');
  assert.equal(typeof rich.isTableSep, 'function', 'rich-markdown 应导出分隔行判定');

  assert.deepEqual(rich.splitTableRow('| a \\| b | c |'), ['a | b', 'c'], '转义竖线留在同一格并还原为 |');
  assert.deepEqual(rich.splitTableRow('a \\| b | c'), ['a | b', 'c'], '无外侧边框时同样不误拆转义竖线');
  assert.deepEqual(rich.splitTableRow('| a \\| | b |'), ['a |', 'b'], '尾部的转义竖线不是边框，不能被切掉');
  assert.deepEqual(rich.splitTableRow('| a \\|'), ['a |'], '只有左框且内容以转义竖线结尾');
  assert.deepEqual(rich.splitTableRow('| a | b'), ['a', 'b'], '只带左框');
  assert.deepEqual(rich.splitTableRow('a | b |'), ['a', 'b'], '只带右框');
  assert.deepEqual(rich.splitTableRow('|  |  |'), ['', ''], '旧 2×2 空表的空表头');
  assert.deepEqual(rich.splitTableRow('|     |     |'), ['', ''], 'Tiptap 填充空表头');
  assert.deepEqual(rich.splitTableRow('| `a \\| b` | c |'), ['`a | b`', 'c'], '行内代码里的合法转义不拆列，还原给行内解析');
  assert.deepEqual(rich.splitTableRow(String.raw`| a \\| b |`), [String.raw`a \\`, 'b'], '偶数个反斜杠后的 | 仍是列分隔');
  assert.deepEqual(rich.tableAlignments('| :--- | :---: | ---: | --- |'), ['left', 'center', 'right', null]);
  assert.deepEqual(rich.tableAlignments('| :------ | ---: | :------: |'), ['left', 'right', 'center']);
  assert.equal(rich.isTableSep('| :--- | :---: | ---: |'), true);
  assert.equal(rich.isTableSep('a | b'), false);
});

test('课程阅读页 MarkdownView：Tiptap 表格的 a \\| b 不再错列/丢格，列对齐落到 style', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  assert.equal(typeof MarkdownView, 'function');
  const tree = MarkdownView({ source: TIPTAP_LESSON });
  const tables = courseTables(tree);
  assert.equal(tables.length, 1, '整篇 Markdown 应只产生一张表');

  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.tag), ['th', 'th', 'th']);
  assert.deepEqual(header.map(cell => cell.text), ['内容', '数值', '解释']);
  assert.deepEqual(header.map(cell => cell.style && cell.style.textAlign), COURSE_ALIGNS, '表头按分隔行输出语义 style.textAlign');
  assert.deepEqual(body.map(row => row.map(cell => cell.tag)), [['td', 'td', 'td'], ['td', 'td', 'td']]);
  assert.deepEqual(body.map(row => row.map(cell => cell.text)), [['a | b', '12', '重点'], ['', '0', '']], '转义竖线格保留，后格（12/重点）不再丢');
  for (const row of tables[0]) {
    assert.deepEqual(row.map(cell => cell.style && cell.style.textAlign), COURSE_ALIGNS, '表体与表头都按列继承对齐');
  }
  assert.equal(hasNode(body[0][2].node, node => node.type === 'strong'), true, '**重点** 仍渲染为 strong');
  assert.equal(textOf(tree).includes('表格后的正文仍在。'), true, '表格后的段落不能被吞');
  assert.equal(textOf(tree).includes('进程笔记'), true, '表格前的标题不能被吞');
});

test('rich-markdown.markdownToHtml：同一份 Tiptap 表格拆列、行内标记与 style 对齐都正确', () => {
  const html = rich.markdownToHtml(TIPTAP_LESSON);
  const tables = htmlTables(html);
  assert.equal(tables.length, 1);

  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.tag), ['th', 'th', 'th']);
  assert.deepEqual(header.map(cell => cell.text), ['内容', '数值', '解释']);
  assert.deepEqual(header.map(cell => cell.style), HTML_ALIGNS, '表头输出 text-align style');
  assert.deepEqual(body.map(row => row.map(cell => cell.text)), [['a | b', '12', '重点'], ['', '0', '']]);
  assert.deepEqual(body.map(row => row.map(cell => cell.style)), [HTML_ALIGNS, HTML_ALIGNS], '表体按列输出 text-align style');
  assert.match(html, /<strong>重点<\/strong>/);
  assert.match(html, /<th style="text-align: left">内容<\/th>/, '对齐是读端语义属性 style，而非新 CSS 类');
  assert.doesNotMatch(html, /a \\<\/td>/, '不能留下被截断的 a \\ 单元格');
});

test('行内代码中的合法转义竖线：两端都不拆列，代码内容显示为 |', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tables = courseTables(MarkdownView({ source: CODE_TABLE }));
  assert.equal(tables.length, 1);
  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.text), ['表达式', '说明']);
  assert.deepEqual(body.map(row => row.map(cell => cell.text)), [['a | b', '位或'], ['x | y | z', '多段']]);
  assert.equal(hasNode(body[0][0].node, node => node.type === 'code' && textOf(node) === 'a | b'), true, '代码节点内容为 a | b');
  assert.equal(hasNode(body[1][0].node, node => node.type === 'code' && textOf(node) === 'x | y | z'), true);

  const html = rich.markdownToHtml(CODE_TABLE);
  const [htmlHeader, ...htmlBody] = htmlTables(html)[0];
  assert.deepEqual(htmlHeader.map(cell => cell.text), ['表达式', '说明']);
  assert.deepEqual(htmlBody.map(row => row.map(cell => cell.text)), [['a | b', '位或'], ['x | y | z', '多段']]);
  assert.match(html, /<code>a \| b<\/code>/);
  assert.match(html, /<code>x \| y \| z<\/code>/);
});

test('可选外侧边框、空单元格与旧 2×2 空表回归：阅读页与富文本预览都仍正确', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;

  for (const sample of [
    ['甲 | 乙\n--- | ---\n1 | 2', [['甲', '乙'], ['1', '2']]],
    ['| 甲 | 乙\n--- | ---\n1 | 2 |', [['甲', '乙'], ['1', '2']]],
    ['| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |', [['甲', '乙'], ['1', '2']]],
  ]) {
    const [markdown, expected] = sample;
    const tables = courseTables(MarkdownView({ source: markdown }));
    assert.equal(tables.length, 1, '应识别为表格：' + markdown);
    assert.deepEqual(tables[0].map(row => row.map(cell => cell.text)), expected);
    assert.deepEqual(tables[0].map(row => row.map(cell => cell.tag)), expected.map(row => row.map(() => row === expected[0] ? 'th' : 'td')));
    assert.equal(tables[0].every(row => row.every(cell => cell.style === undefined)), true, '默认 --- 列不输出对齐 style');

    const html = rich.markdownToHtml(markdown);
    assert.deepEqual(htmlTables(html)[0].map(row => row.map(cell => cell.text)), expected);
    assert.doesNotMatch(html, /text-align/, '默认 --- 列不输出对齐 style');
  }

  const OLD_EMPTY = '|  |  |\n| --- | --- |\n|  |  |';
  const PADDED_EMPTY = '|     |     |\n| --- | --- |\n|     |     |';
  for (const empty of [OLD_EMPTY, PADDED_EMPTY]) {
    const tables = courseTables(MarkdownView({ source: empty }));
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0].map(row => row.map(cell => cell.tag)), [['th', 'th'], ['td', 'td']]);
    assert.deepEqual(tables[0].map(row => row.map(cell => cell.text)), [['', ''], ['', '']]);
    assert.equal(tables[0].every(row => row.every(cell => cell.style === undefined)), true);

    assert.equal(
      rich.markdownToHtml(empty),
      '<table><thead><tr><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td></tr></tbody></table>',
      '旧空表/Tiptap 空表在富文本预览里仍是可放光标的 <br> 空单元格',
    );
  }
});

test('列对齐：:--- / :---: / ---: 输出语义 style，默认列不加样式', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tables = courseTables(MarkdownView({ source: ALIGN_TABLE }));
  assert.equal(tables.length, 1);
  const expectedStyles = ['left', 'center', 'right', undefined];
  for (const row of tables[0]) {
    assert.deepEqual(row.map(cell => cell.style && cell.style.textAlign), expectedStyles);
    assert.equal(row[3].style, undefined, '默认列不输出 style');
  }
  assert.deepEqual(tables[0].map(row => row.map(cell => cell.text)), [['左', '中', '右', '默认'], ['l', 'c', 'r', 'd']]);

  const html = rich.markdownToHtml(ALIGN_TABLE);
  const [header, ...body] = htmlTables(html)[0];
  const expectedHtmlStyles = ['text-align: left', 'text-align: center', 'text-align: right', null];
  assert.deepEqual(header.map(cell => cell.style), expectedHtmlStyles);
  assert.deepEqual(body.map(row => row.map(cell => cell.style)), [expectedHtmlStyles]);
  assert.match(html, /<th style="text-align: left">左<\/th>/);
  assert.match(html, /<th style="text-align: center">中<\/th>/);
  assert.match(html, /<th style="text-align: right">右<\/th>/);
  assert.match(html, /<th>默认<\/th>/, '默认列保持无 style');
  assert.match(html, /<td>d<\/td>/, '默认列正文保持无 style');
});

test('旧普通表仍对：无转义竖线、默认对齐的常规表格与 A11y 外壳不变', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const plain = '| 列 1 | 列 2 |\n| --- | --- |\n| 甲 | 乙 |';
  const tree = MarkdownView({ source: plain });
  const wrap = [];
  walk(tree, node => { if (node.props && node.props.className === 'loop-md-tablewrap') wrap.push(node); });
  assert.equal(wrap.length, 1, '阅读页表格滚动外壳保持');
  assert.equal(wrap[0].props.tabIndex, 0);
  assert.equal(wrap[0].props.role, 'region');
  assert.equal(wrap[0].props['aria-label'], LOOP_ZH['course.markdown.tableAria']);
  assert.deepEqual(courseTables(tree)[0].map(row => row.map(cell => cell.text)), [['列 1', '列 2'], ['甲', '乙']]);
  assert.equal(courseTables(tree)[0].every(row => row.every(cell => cell.style === undefined)), true);

  const html = rich.markdownToHtml(plain);
  assert.match(html, /<table><thead><tr><th>列 1<\/th><th>列 2<\/th><\/tr><\/thead><tbody><tr><td>甲<\/td><td>乙<\/td><\/tr><\/tbody><\/table>/, '普通表 HTML 输出与原契约一致');
});

test('独立加载 courses.js 的 VM：共享声明不存在时动态检查并回退到等价拆列', () => {
  const context = loadCoursesOnly();
  assert.equal(typeof context.splitTableRow, 'undefined', '该 VM 只加载了 courses.js，没有 rich-markdown 共享声明');
  const { MarkdownView } = context.__readTableTest;
  const tables = courseTables(MarkdownView({ source: TIPTAP_LESSON }));
  assert.equal(tables.length, 1);
  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.text), ['内容', '数值', '解释']);
  assert.deepEqual(body.map(row => row.map(cell => cell.text)), [['a | b', '12', '重点'], ['', '0', '']]);
  assert.deepEqual(header.map(cell => cell.style && cell.style.textAlign), COURSE_ALIGNS);

  // 回退与共享实现同语义：尾部转义竖线不是边框，行内代码里的转义同样还原。
  const edge = ['| a \\| | b |', '| --- | --- |', '| `x \\| y` | 1 |'].join('\n');
  const edgeTables = courseTables(MarkdownView({ source: edge }));
  assert.equal(edgeTables.length, 1);
  assert.deepEqual(edgeTables[0].map(row => row.map(cell => cell.text)), [['a |', 'b'], ['x | y', '1']]);
});

test('两个模块拼进同一作用域（bundle 形态）无 splitTableRow 重名冲突，两端渲染一致', () => {
  const context = loadConcatenated();
  const { MarkdownView, markdownToHtml, splitTableRow, isTableSep, tableAlignments } = context.__readTableTest;
  assert.equal(typeof splitTableRow, 'function', '拼接后应只有 rich-markdown 的共享 splitTableRow');
  assert.equal(typeof isTableSep, 'function');
  assert.equal(typeof tableAlignments, 'function');

  const tables = courseTables(MarkdownView({ source: TIPTAP_LESSON }));
  assert.equal(tables.length, 1);
  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.text), ['内容', '数值', '解释']);
  assert.deepEqual(body.map(row => row.map(cell => cell.text)), [['a | b', '12', '重点'], ['', '0', '']]);
  assert.deepEqual(header.map(cell => cell.style && cell.style.textAlign), COURSE_ALIGNS, '拼接后 courses 应调用共享实现，而非被同名旧声明覆盖');

  const html = markdownToHtml(TIPTAP_LESSON);
  const [htmlHeader, ...htmlBody] = htmlTables(html)[0];
  assert.deepEqual(htmlHeader.map(cell => cell.text), ['内容', '数值', '解释']);
  assert.deepEqual(htmlBody.map(row => row.map(cell => cell.text)), [['a | b', '12', '重点'], ['', '0', '']]);
  assert.deepEqual(htmlHeader.map(cell => cell.style), HTML_ALIGNS, 'bundle 内 rich-markdown 的预览同样按共享实现输出');
});

/* 笔记只读回退（notes.js 的 MarkdownView）不自动加载外链图片：
   allowRemoteImages=false 时 img 变成可明确点击的外链；课程阅读页默认行为不变。 */
const IMAGE_DOC = [
  '开头 ![图](https://example.com/a.png) 结尾',
  '',
  '**粗体里的 ![图二](https://example.com/b.png)**',
  '',
  '| 图 | 说明 |',
  '| :--- | ---: |',
  '| ![表图](https://example.com/c.png) | `code` |',
  '',
  '> 引用 ![引图](https://example.com/d.png)',
  '',
  '- 列表 ![列表图](https://example.com/e.png)',
  '',
  '普通链接 [文字](https://example.com/page)',
].join('\n');
const IMAGE_SRCS = ['https://example.com/a.png', 'https://example.com/b.png', 'https://example.com/c.png', 'https://example.com/d.png', 'https://example.com/e.png'];
const IMAGE_ALTS = ['图', '图二', '表图', '引图', '列表图'];

test('图片安全集成：默认/显式 true 时课程阅读仍渲染原 img；false 时笔记回退无 img，只留无 Referer 的显式外链', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;

  for (const props of [{}, { allowRemoteImages: true }]) {
    const tree = MarkdownView({ source: IMAGE_DOC, ...props });
    const images = [];
    walk(tree, node => { if (node.type === 'img') images.push(node); });
    assert.deepEqual(images.map(node => node.props.src), IMAGE_SRCS, '默认/显式 true 的课程阅读不得改变原有图片行为（含粗体/表格/引用/列表递归）');
    assert.deepEqual(images.map(node => node.props.alt), IMAGE_ALTS);
    for (const image of images) {
      assert.equal(image.props.className, 'loop-md-image');
      assert.equal(image.props.loading, 'lazy');
      assert.equal(image.props.referrerPolicy, 'no-referrer');
    }
  }

  const safeTree = MarkdownView({ source: IMAGE_DOC, allowRemoteImages: false });
  const safeImages = [];
  const links = [];
  walk(safeTree, node => {
    if (node.type === 'img') safeImages.push(node);
    if (node.type === 'a') links.push(node);
  });
  assert.equal(safeImages.length, 0, 'allowRemoteImages=false 时任何位置（含递归行内标记）都不能产生 img');
  assert.equal(links.length, 6, '5 张图片各给一个显式外链，普通链接保持');
  assert.deepEqual(links.slice(0, 5).map(node => node.props.href), IMAGE_SRCS);
  assert.deepEqual(links.slice(0, 5).map(node => textOf(node)), IMAGE_ALTS, '外链使用图片替代文字作为可见文案');
  for (const link of links.slice(0, 5)) {
    assert.equal(link.props.target, '_blank');
    assert.equal(link.props.rel, 'noopener noreferrer');
    assert.equal(link.props.referrerPolicy, 'no-referrer', '外链不得发送 Referer');
  }
  assert.equal(links[5].props.href, 'https://example.com/page', '普通 Markdown 链接不受影响');
  assert.equal(textOf(links[5]), '文字');

  // 对齐与图片安全互不干扰：表格列对齐仍按列输出。
  const table = courseTables(safeTree)[0];
  assert.deepEqual(table[0].map(cell => cell.style && cell.style.textAlign), ['left', 'right']);
  assert.deepEqual(table[1].map(cell => cell.style && cell.style.textAlign), ['left', 'right']);
});

/* ── 硬换行 / 反斜杠转义 / HTML 实体（2.8 读端兼容，仍只动只读解析） ── */

const TSV_HARD_BREAK_TABLE = [
  '| 左列 | 数值 | 解释 |',
  '| :--- | ---: | :---: |',
  '| 第一行<br>第二行 | 12 | a \\| b<br>续行 |',
  '| 第三行<br />第四行 | 0 | 尾 |',
].join('\n');

test('Tiptap TSV 单元格硬换行：<br>/<br /> 渲染真实换行、不显示字面，转义竖线与对齐仍同列', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tables = courseTables(MarkdownView({ source: TSV_HARD_BREAK_TABLE }));
  assert.equal(tables.length, 1);
  const [header, ...body] = tables[0];
  assert.deepEqual(header.map(cell => cell.text), ['左列', '数值', '解释']);
  assert.equal(body.length, 2);
  for (const row of tables[0]) {
    assert.equal(row.length, 3, '<br> 与转义竖线都不改变列数');
    assert.deepEqual(row.map(cell => cell.style && cell.style.textAlign), COURSE_ALIGNS);
  }
  assert.deepEqual(childSummary(body[0][0].node), ['第一行', 'br', '第二行'], '<br> 产生真实 br 元素');
  assert.deepEqual(childSummary(body[1][0].node), ['第三行', 'br', '第四行'], '<br /> 同样产生真实 br 元素');
  assert.deepEqual(childSummary(body[0][2].node), ['a | b', 'br', '续行'], '转义竖线、<br>、对齐同格仍 3 列');
  assert.equal(tables[0].some(row => row.some(cell => cell.text.includes('<br'))), false, '不能显示字面 <br>');

  const html = rich.markdownToHtml(TSV_HARD_BREAK_TABLE);
  const [htmlHeader, ...htmlBody] = htmlTables(html)[0];
  assert.deepEqual(htmlHeader.map(cell => cell.text), ['左列', '数值', '解释']);
  assert.deepEqual(htmlBody.map(row => row.length), [3, 3]);
  assert.equal(htmlBody[0][0].html, '第一行<br>第二行');
  assert.equal(htmlBody[1][0].html, '第三行<br>第四行');
  assert.equal(htmlBody[0][2].html, 'a | b<br>续行');
  assert.doesNotMatch(html, /&lt;br\s*\/?&gt;/i, '安全 <br> 不能被转义成字面文本');
  assert.deepEqual(htmlHeader.map(cell => cell.style), HTML_ALIGNS);
  assert.deepEqual(htmlBody.map(row => row.map(cell => cell.style)), [HTML_ALIGNS, HTML_ALIGNS]);
});

test('段落双空格硬换行不再被 join(" ") 吞掉：真实 <br>、软换行保持空格、CRLF/粗体也正确', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const source = '第一行  \n第二行\n\n普通软换行\n下一行';
  const tree = MarkdownView({ source });
  const paragraphs = nodesOfType(tree, 'p');
  assert.equal(paragraphs.length, 2);
  assert.deepEqual(childSummary(paragraphs[0]), ['第一行', 'br', '第二行']);
  assert.equal(countNodes(paragraphs[0], node => node.type === 'br'), 1);
  assert.equal(textOf(paragraphs[1]), '普通软换行 下一行', '单换行仍是软换行，保留 join(" ") 的空格');
  assert.equal(countNodes(paragraphs[1], node => node.type === 'br'), 0);
  assert.equal(rich.markdownToHtml(source), '<p>第一行<br>第二行</p><p>普通软换行 下一行</p>');

  assert.deepEqual(childSummary(nodesOfType(MarkdownView({ source: '甲   \r\n乙' }), 'p')[0]), ['甲', 'br', '乙'], '三个尾空格与 CRLF 源同样是硬换行');
  assert.equal(rich.markdownToHtml('甲   \r\n乙'), '<p>甲<br>乙</p>');

  const strong = nodesOfType(MarkdownView({ source: '**第一行  \n第二行**' }), 'strong')[0];
  assert.ok(strong, '粗体仍被识别');
  assert.deepEqual(childSummary(strong), ['第一行', 'br', '第二行'], '粗体跨硬换行时 br 在 strong 内');
  assert.equal(rich.markdownToHtml('**第一行  \n第二行**'), '<p><strong>第一行<br>第二行</strong></p>');
});

const SAFE_BR_DOC = [
  '甲 <br> 乙',
  '',
  '甲<br />乙',
  '',
  '行内代码 `<br>` 与 `<br />` 不改行',
  '',
  '转义实体 &lt;br&gt; 与 &lt;br /&gt; 保持字面',
  '',
  '<img src="https://example.com/raw.png" alt="原始图">',
  '',
  '<script>alert(1)</script>',
  '',
  '<br onclick="alert(1)">',
  '',
  '```html',
  '<br>',
  '```',
].join('\n');

test('仅安全字面 <br>/<br />：任意 HTML 不注入、代码不转、带属性的 br 不认', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tree = MarkdownView({ source: SAFE_BR_DOC });
  const paragraphs = nodesOfType(tree, 'p');
  assert.equal(paragraphs.length, 7);
  assert.deepEqual(childSummary(paragraphs[0]), ['甲 ', 'br', ' 乙']);
  assert.deepEqual(childSummary(paragraphs[1]), ['甲', 'br', '乙']);

  assert.equal(countNodes(paragraphs[2], node => node.type === 'br'), 0, '行内代码里的 <br> 是字面文本');
  assert.deepEqual(nodesOfType(paragraphs[2], 'code').map(code => textOf(code)), ['<br>', '<br />']);

  assert.equal(countNodes(paragraphs[3], node => node.type === 'br'), 0, '&lt;br&gt; 不能变成换行');
  assert.equal(textOf(paragraphs[3]), '转义实体 <br> 与 <br /> 保持字面', '实体只在文本输出阶段解码成可见字符，不重新解析');

  assert.equal(nodesOfType(paragraphs[4], 'img').length, 0, '原始 HTML img 不能变成 img 节点');
  assert.equal(textOf(paragraphs[4]), '<img src="https://example.com/raw.png" alt="原始图">', '原始 HTML 只显示为文字');
  assert.equal(nodesOfType(paragraphs[5], 'script').length, 0);
  assert.equal(textOf(paragraphs[5]), '<script>alert(1)</script>');
  assert.equal(countNodes(paragraphs[6], node => node.type === 'br'), 0, '带属性的 <br onclick> 不是安全字面 br');
  assert.equal(textOf(paragraphs[6]), '<br onclick="alert(1)">');

  const pres = nodesOfType(tree, 'pre');
  assert.equal(pres.length, 1);
  assert.equal(countNodes(pres[0], node => node.type === 'br'), 0, '围栏代码里的 <br> 保持字面');
  assert.equal(textOf(pres[0]), '<br>');

  const html = rich.markdownToHtml(SAFE_BR_DOC);
  assert.match(html, /<p>甲 <br> 乙<\/p>/);
  assert.match(html, /<p>甲<br>乙<\/p>/);
  assert.equal((html.match(/<br>/g) || []).length, 2, '全篇只有两个安全字面 br 变成真实换行');
  const codePara = /<p>行内代码[\s\S]*?<\/p>/.exec(html)[0];
  assert.doesNotMatch(codePara, /<br/);
  assert.match(codePara, /<code>&lt;br&gt;<\/code> 与 <code>&lt;br \/&gt;<\/code>/);
  assert.equal((html.match(/<img\b/g) || []).length, 0, '原始 HTML img 不能被注入为标签');
  assert.equal(html.includes('&lt;img src=&quot;https://example.com/raw.png&quot; alt=&quot;原始图&quot;&gt;'), true);
  assert.equal((html.match(/<script\b/g) || []).length, 0, '原始 HTML script 不能被注入');
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(html.includes('&lt;br onclick=&quot;alert(1)&quot;&gt;'), true);
  assert.equal(html.includes('<pre><code class="language-html">&lt;br&gt;</code></pre>'), true);
});

const ESCAPE_DOC = [
  'a\\_b\\_c 与字面 \\*star\\* 以及 !\\[x\\](https://example.org/a.png)',
  '',
  '反斜杠本身 \\\\ 与反引号 \\` 以及 \\# 井号',
  '',
  '行内代码 `a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)` 不剥反斜杠',
  '',
  '强调里的 escaped closing：*强调 \\* 不结束*',
  '',
  '链接里的 escaped closing：[标签 \\] 尾](https://example.org/x)',
  '',
  '```md',
  'a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)',
  '```',
].join('\n');

const ESCAPE_TABLE = [
  '| 转义 | 值 |',
  '| :--- | ---: |',
  '| a\\_b \\*star\\* | !\\[x\\](https://example.org/a.png) |',
].join('\n');

test('Tiptap 反斜杠转义：a\\_b、\\*star\\*、!\\[x\\](...) 显示字面；escaped closing 不提前闭合，代码不剥反斜杠', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tree = MarkdownView({ source: ESCAPE_DOC });
  const paragraphs = nodesOfType(tree, 'p');
  assert.equal(paragraphs.length, 5);

  assert.equal(textOf(paragraphs[0]), 'a_b_c 与字面 *star* 以及 ![x](https://example.org/a.png)', '三条真实产物都不再带反斜杠，也不误链/误图');
  assert.equal(nodesOfType(paragraphs[0], 'em').length, 0);
  assert.equal(nodesOfType(paragraphs[0], 'img').length, 0);
  assert.equal(nodesOfType(paragraphs[0], 'a').length, 0);
  assert.equal(textOf(paragraphs[1]), '反斜杠本身 \\ 与反引号 ` 以及 # 井号', '反斜杠/反引号/井号转义为字面字符');
  assert.equal(nodesOfType(paragraphs[1], 'code').length, 0);

  const codeParagraph = paragraphs[2];
  assert.deepEqual(nodesOfType(codeParagraph, 'code').map(code => textOf(code)), ['a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)'], '行内代码不剥反斜杠');
  assert.equal(nodesOfType(codeParagraph, 'img').length + nodesOfType(codeParagraph, 'a').length + nodesOfType(codeParagraph, 'em').length, 0);

  const em = nodesOfType(paragraphs[3], 'em')[0];
  assert.ok(em, '强调仍成立');
  assert.equal(textOf(em), '强调 * 不结束', '项内 escaped closing 是字面星号，不提前结束强调');
  const link = nodesOfType(paragraphs[4], 'a')[0];
  assert.ok(link, '链接仍成立');
  assert.equal(link.props.href, 'https://example.org/x');
  assert.equal(textOf(link), '标签 ] 尾', '链接文字里的 escaped closing 不提前结束链接');

  const pres = nodesOfType(tree, 'pre');
  assert.equal(pres.length, 1);
  assert.equal(textOf(pres[0]), 'a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)', '围栏代码里的反斜杠原样保留');

  const html = rich.markdownToHtml(ESCAPE_DOC);
  assert.equal(html.includes('<p>a_b_c 与字面 *star* 以及 ![x](https://example.org/a.png)</p>'), true);
  assert.equal(html.includes('<p>反斜杠本身 \\ 与反引号 ` 以及 # 井号</p>'), true);
  assert.equal(html.includes('<p>行内代码 <code>a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)</code> 不剥反斜杠</p>'), true);
  assert.equal(html.includes('<p>强调里的 escaped closing：<em>强调 * 不结束</em></p>'), true);
  assert.equal(html.includes('<p>链接里的 escaped closing：<a href="https://example.org/x" target="_blank" rel="noopener noreferrer">标签 ] 尾</a></p>'), true);
  assert.equal(html.includes('<pre><code class="language-md">a\\_b \\*star\\* !\\[x\\](https://example.org/a.png)</code></pre>'), true);
  assert.equal((html.match(/<img\b/g) || []).length, 0);

  // 表格单元格里同样生效：转义后不误链/误图，列数与对齐不变。
  const tables = courseTables(MarkdownView({ source: ESCAPE_TABLE }));
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].map(row => row.map(cell => cell.text)), [['转义', '值'], ['a_b *star*', '![x](https://example.org/a.png)']]);
  assert.deepEqual(tables[0].map(row => row.map(cell => cell.style && cell.style.textAlign)), [['left', 'right'], ['left', 'right']]);
  const htmlTable = rich.markdownToHtml(ESCAPE_TABLE);
  assert.equal(htmlTable.includes('<td style="text-align: left">a_b *star*</td><td style="text-align: right">![x](https://example.org/a.png)</td>'), true);
  assert.equal((htmlTable.match(/<img\b/g) || []).length + (htmlTable.match(/<a\b/g) || []).length, 0);
});

const ENTITY_DOC = [
  'a &lt; b &amp; c &gt; d',
  '',
  '引号 &quot;与&#39;及&#x27;与&#x2F;',
  '',
  '&lt;br&gt; 不是换行；&amp;lt;br&amp;gt; 只解一层；&lt;img src=&quot;https://example.com/x.png&quot;&gt; 不是图片',
  '',
  '行内代码 `a &lt; b &amp; c &quot;x&quot;` 不解码',
  '',
  '```html',
  'a &lt; b &amp; c',
  '```',
].join('\n');

test('Tiptap HTML 实体只在文本 token 输出阶段解码：amp/lt/gt/quot/#39 正确，&lt;br&gt; 不变换行、不注入，代码不解码', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const tree = MarkdownView({ source: ENTITY_DOC });
  const paragraphs = nodesOfType(tree, 'p');
  assert.equal(paragraphs.length, 4);
  assert.equal(textOf(paragraphs[0]), 'a < b & c > d');
  assert.equal(textOf(paragraphs[1]), '引号 "与\'及\'与/', 'quot、&#39;、hex 数字实体都只在文本输出阶段解码');
  assert.equal(
    textOf(paragraphs[2]),
    '<br> 不是换行；&lt;br&gt; 只解一层；<img src="https://example.com/x.png"> 不是图片',
    '&lt;br&gt; 解码为文字而不是换行；&amp;lt;br&amp;gt; 只解一层；实体图片不是 img 节点',
  );
  assert.equal(countNodes(paragraphs[2], node => node.type === 'br' || node.type === 'img'), 0, '实体解码后不得重新解析成 HTML/换行');
  const inlineCode = nodesOfType(paragraphs[3], 'code')[0];
  assert.equal(textOf(inlineCode), 'a &lt; b &amp; c &quot;x&quot;', '行内代码不做实体解码');
  const pres = nodesOfType(tree, 'pre');
  assert.equal(pres.length, 1);
  assert.equal(textOf(pres[0]), 'a &lt; b &amp; c', '围栏代码不做实体解码');

  const html = rich.markdownToHtml(ENTITY_DOC);
  assert.equal(html.includes('<p>a &lt; b &amp; c &gt; d</p>'), true);
  assert.equal(html.includes('<p>引号 &quot;与\'及\'与/</p>'), true);
  assert.equal(html.includes('&lt;br&gt; 不是换行'), true);
  assert.equal(html.includes('&amp;lt;br&amp;gt; 只解一层'), true);
  assert.equal(html.includes('&lt;img src=&quot;https://example.com/x.png&quot;&gt; 不是图片'), true);
  assert.equal((html.match(/<br>/g) || []).length, 0, '&lt;br&gt; 绝不能写成真实 <br>');
  assert.equal((html.match(/<img\b/g) || []).length, 0, '实体解码出来的 <img> 不能作为 HTML 注入');
  assert.equal(html.includes('<code>a &amp;lt; b &amp;amp; c &amp;quot;x&amp;quot;</code>'), true, '代码里的实体源码原样保留并只做 HTML 转义');
  assert.equal(html.includes('<pre><code class="language-html">a &amp;lt; b &amp;amp; c</code></pre>'), true);

  const entityTable = '| 实体 | 值 |\n| --- | --- |\n| a &lt; b &amp; c | &quot;x&quot; |';
  const cells = courseTables(MarkdownView({ source: entityTable }))[0].map(row => row.map(cell => cell.text));
  assert.deepEqual(cells, [['实体', '值'], ['a < b & c', '"x"']]);
  assert.equal(rich.markdownToHtml(entityTable).includes('<td>a &lt; b &amp; c</td><td>&quot;x&quot;</td>'), true);
});

test('硬换行/转义/实体修复后无外图策略保持：allowRemoteImages=false 仍无 img，原始 HTML 图片只显示文字', () => {
  const { MarkdownView } = loadCoursesOnly().__readTableTest;
  const doc = [
    '第一行  ',
    '第二行![远图](https://example.com/remote.png)<br>尾',
    '',
    '| 含图 | 右 |',
    '| :--- | ---: |',
    '| ![表图](https://example.com/table.png)<br>续 | a\\_b |',
    '',
    '<img src="https://example.com/raw.png">',
  ].join('\n');

  const safe = MarkdownView({ source: doc, allowRemoteImages: false });
  assert.equal(nodesOfType(safe, 'img').length, 0, 'allowRemoteImages=false 时任何位置都不产生 img');
  const links = nodesOfType(safe, 'a');
  assert.deepEqual(links.map(link => link.props.href), ['https://example.com/remote.png', 'https://example.com/table.png']);
  for (const link of links) {
    assert.equal(link.props.rel, 'noopener noreferrer');
    assert.equal(link.props.referrerPolicy, 'no-referrer');
  }
  const paragraphs = nodesOfType(safe, 'p');
  assert.equal(countNodes(paragraphs[0], node => node.type === 'br'), 2, '段落硬换行 + 行人 <br> 都生效');
  assert.equal(countNodes(paragraphs[1], node => node.type === 'br'), 0);
  assert.equal(textOf(paragraphs[1]), '<img src="https://example.com/raw.png">', '原始 HTML img 只是文字');
  const table = courseTables(safe)[0];
  assert.equal(countNodes(table[1][0].node, node => node.type === 'br'), 1);
  assert.equal(table[1][1].text, 'a_b');

  const course = MarkdownView({ source: doc });
  assert.deepEqual(nodesOfType(course, 'img').map(node => node.props.src), ['https://example.com/remote.png', 'https://example.com/table.png']);

  const html = rich.markdownToHtml(doc);
  const htmlImgs = html.match(/<img\b[^>]*>/g) || [];
  assert.equal(htmlImgs.length, 2, 'legacy HTML 层仍按既有图片语法输出，不新增原始 HTML img');
  assert.equal(htmlImgs.some(tag => tag.includes('raw.png')), false);
  assert.equal(html.includes('&lt;img src=&quot;https://example.com/raw.png&quot;&gt;'), true);
});

test('静态：两处旧 split("|") 拆列已移除，拼接后只有一个 splitTableRow 声明', () => {
  assert.doesNotMatch(coursesSource, /\.split\(\s*['"]\|['"]\s*\)/, 'courses.js 不应再用 split("|") 拆表列');
  assert.doesNotMatch(richSource, /\.split\(\s*['"]\|['"]\s*\)/, 'rich-markdown.js 不应再用 split("|") 拆表列');
  const declarations = (coursesSource + '\n' + richSource).match(/function\s+splitTableRow\s*\(/g) || [];
  assert.equal(declarations.length, 1, '拼接后只能有一份 splitTableRow 声明，避免同名函数互相覆盖');
  assert.match(coursesSource, /typeof\s+splitTableRow\s*===\s*['"]function['"]/, 'courses 应动态检查共享声明是否存在，兼容只加载单文件的 VM');
  assert.match(richSource, /function\s+tableAlignments\s*\(/, '对齐解析应与拆列一起放在共享实现里');
});
