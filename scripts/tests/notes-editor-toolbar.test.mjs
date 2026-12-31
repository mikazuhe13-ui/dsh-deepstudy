import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { applyMarkdownTool } from '../../lib/loop/client/markdown-tools.js';
import { markdownToHtml } from '../../lib/loop/client/rich-markdown.js';
import { notesFidelityMode, notesFidelityBody, notesApplySourceEdit } from '../../lib/loop/client/notes-fidelity.js';
import { LOOP_ZH } from '../../lib/loop/client/locale-strings.js';
import {
  NotesView, NoteToolbar, notesEditorEntryDecision, notesEditorEntryMode, notesEditorGate, notesSourceNotice,
} from '../../lib/loop/client/notes.js';

const apply = (value, action, start = value.length, end = start, arg) => applyMarkdownTool(value, start, end, action, arg);
const count = (value, needle) => value.split(needle).length - 1;

// notes.js 在宿主构建里与 notes-fidelity.js 处于同一 factory 作用域；Node 里 import 时把同一实现
// 注入全局，测试的仍是 notes.js 自身的接线与 notes-fidelity.js 的真实门控，而不是假门控。
globalThis.notesFidelityMode = notesFidelityMode;
globalThis.notesFidelityBody = notesFidelityBody;
globalThis.notesApplySourceEdit = notesApplySourceEdit;
// 文案同样来自宿主 factory 作用域里的 loopT；没有 locale 服务时按 runtime.js 的规则回退中文表。
globalThis.loopT = (key, params = {}) => Object.entries(params)
  .reduce((out, [name, value]) => out.split('{' + name + '}').join(String(value)), LOOP_ZH[key] || key);

test('工具栏：粗体/斜体/下划线/删除线/高亮/行内代码包裹选中文字并支持再点取消', () => {
  let r = apply('学习进程与线程', 'bold', 2, 7);
  assert.equal(r.value, '学习**进程与线程**');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), '进程与线程');
  r = apply(r.value, 'bold', r.selectionStart, r.selectionEnd);
  assert.equal(r.value, '学习进程与线程', '同一选区再次点击粗体应取消');

  for (const [action, left, right, text] of [
    ['italic', '*', '*', '斜体'], ['underline', '<u>', '</u>', '下划线'], ['strike', '~~', '~~', '删除'],
    ['highlight', '==', '==', '重点'], ['code', '`', '`', 'const a = 1'],
  ]) {
    const res = apply('前缀' + text + '后缀', action, 2, 2 + text.length);
    assert.equal(res.value, '前缀' + left + text + right + '后缀', action);
    assert.equal(res.value.slice(res.selectionStart, res.selectionEnd), text, action);
  }
});

test('工具栏：无选区时插入占位文字并选中它；选区外已有标记时也能取消', () => {
  let r = apply('', 'bold', 0, 0);
  assert.equal(r.value, '**粗体文字**');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), '粗体文字');
  r = apply(r.value, 'bold', r.selectionStart, r.selectionEnd);
  assert.equal(r.value, '粗体文字');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), '粗体文字');
});

test('工具栏：标题 H1/H2/H3 对所在行生效，重复点去掉；正文去掉所有标题前缀', () => {
  let r = apply('一句话', 'heading', 0, 0, 2);
  assert.equal(r.value, '## 一句话');
  r = apply(r.value, 'heading', 4, 4, 2);
  assert.equal(r.value, '一句话');
  r = apply('一\n二', 'heading', 0, 3, 1);
  assert.equal(r.value, '# 一\n# 二');
  r = apply(r.value, 'heading', 0, r.value.length, 3);
  assert.equal(r.value, '### 一\n### 二');
  r = apply(r.value, 'heading', 0, r.value.length, 0);
  assert.equal(r.value, '一\n二');
});

test('工具栏：无序/有序/待办/引用对多行生效并支持取消；空行保持空行', () => {
  let r = apply('甲\n\n乙', 'ul', 0, 4);
  assert.equal(r.value, '- 甲\n\n- 乙');
  r = apply(r.value, 'ul', 0, r.value.length);
  assert.equal(r.value, '甲\n\n乙');
  r = apply('甲\n乙', 'ol', 0, 3);
  assert.equal(r.value, '1. 甲\n2. 乙');
  r = apply(r.value, 'ol', 0, r.value.length);
  assert.equal(r.value, '甲\n乙');
  r = apply('甲\n乙', 'task', 0, 3);
  assert.equal(r.value, '- [ ] 甲\n- [ ] 乙');
  r = apply(r.value, 'task', 0, r.value.length);
  assert.equal(r.value, '甲\n乙');
  r = apply('甲\n乙', 'quote', 0, 3);
  assert.equal(r.value, '> 甲\n> 乙');
  r = apply(r.value, 'quote', 0, r.value.length);
  assert.equal(r.value, '甲\n乙');
});

test('工具栏：链接、表格、分隔线、代码块插入后给正确选区/光标', () => {
  let r = apply('看这里', 'link', 0, 3);
  assert.equal(r.value, '[看这里](https://)');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), 'https://');
  r = apply('', 'link', 0, 0);
  assert.equal(r.value, '[链接文字](https://)');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), 'https://');

  // 旧分栏/纯函数工具栏（markdown-tools.js）保留原契约；当前所见即所得工具栏走 notes.js +
  // rich-markdown.js 的空表插入，见文件末尾的真实浏览器 fixture 用例。
  r = apply('', 'table', 0, 0);
  assert.match(r.value, /^\| 列 1 \| 列 2 \|\n\| --- \| --- \|\n\| 单元格 \| 单元格 \|\n$/);
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), '列 1');

  r = apply('前文', 'hr', 2, 2);
  assert.equal(r.value, '前文\n---\n');
  r = apply('前文', 'hr', 0, 0);
  assert.equal(r.value, '---\n\n前文');

  r = apply('前\nconst a = 1;\n后', 'codeblock', 2, 14);
  assert.equal(r.value, '前\n```\nconst a = 1;\n```\n后');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), 'const a = 1;');
  r = apply('', 'codeblock', 0, 0);
  assert.equal(r.value, '```\n\n```\n');
  assert.equal(r.selectionStart, 4);
  const before = r.value.slice(0, r.selectionStart);
  assert.equal(count(before, '```'), 1);
});

test('所见即所得：Markdown 种子能转成可编辑 HTML（标题/表格/待办/图片/高亮/下划线）', () => {
  const html = markdownToHtml('# 标题\n\n| 列 1 | 列 2 |\n| --- | --- |\n| 甲 | 乙 |\n\n- [x] 已完成\n- [ ] 待办\n\n**粗**、*斜*、<u>下划线</u>、==高亮==、~~删除~~、`代码`\n\n![图](https://example.com/a.png)');
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<table><thead><tr><th>列 1<\/th><th>列 2<\/th><\/tr><\/thead><tbody><tr><td>甲<\/td><td>乙<\/td><\/tr><\/tbody><\/table>/);
  assert.match(html, /<ul class="loop-task-list"><li><input type="checkbox" contenteditable="false" checked> <span>已完成<\/span><\/li><li><input type="checkbox" contenteditable="false"> <span>待办<\/span><\/li><\/ul>/);
  assert.match(html, /<strong>粗<\/strong>/);
  assert.match(html, /<em>斜<\/em>/);
  assert.match(html, /<u>下划线<\/u>/);
  assert.match(html, /<mark>高亮<\/mark>/);
  assert.match(html, /<del>删除<\/del>/);
  assert.match(html, /<code>代码<\/code>/);
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="图">/);
});

test('工具栏：图片插入、缩进/反缩进', () => {
  let r = apply('说明', 'image', 0, 2);
  assert.equal(r.value, '![说明](https://)');
  assert.equal(r.value.slice(r.selectionStart, r.selectionEnd), 'https://');
  r = apply('', 'image', 0, 0);
  assert.equal(r.value, '![图片说明](https://)');
  r = apply('甲\n乙', 'indent', 0, 3);
  assert.equal(r.value, '  甲\n  乙');
  r = apply(r.value, 'indent', 0, r.value.length);
  assert.equal(r.value, '    甲\n    乙');
  r = apply(r.value, 'outdent', 0, r.value.length);
  assert.equal(r.value, '  甲\n  乙');
  r = apply('  甲', 'outdent', 0, 3);
  assert.equal(r.value, '甲');
});

test('笔记编辑器：NotesView 改由宿主 factory 的 Tiptap vendor 驱动，保真门控与原文回退已接线', async () => {
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const courses = await fs.readFile(new URL('../../lib/loop/client/courses.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
  const build = await fs.readFile(new URL('../../scripts/build-loop-client.mjs', import.meta.url), 'utf8');
  const fidelity = await fs.readFile(new URL('../../lib/loop/client/notes-fidelity.js', import.meta.url), 'utf8');
  assert.match(notes, /function NoteToolbar/);
  assert.match(notes, /loopT\('note\.toolbar\.aria'\)/);
  assert.match(notes, /h\(NoteToolbar, \{ onAction: applyToolbar/);
  assert.match(notes, /NoteEditorVendor/);
  assert.match(notes, /createNoteEngine\(/);
  assert.match(notes, /onChange:/);
  assert.match(notes, /onState:/);
  assert.match(notes, /onSave:/);
  assert.match(notes, /notesEditorEntryDecision/);
  assert.match(notes, /notesFidelityMode/);
  assert.match(notes, /notesFidelityBody/);
  assert.match(notes, /notesApplySourceEdit/);
  assert.match(notes, /inspectNoteMarkdown|probeNoteMarkdown/);
  assert.match(notes, /const save = async/);
  assert.match(notes, /engine\.getMarkdown\(\)/);
  assert.match(notes, /data-note-mode/);
  assert.match(notes, /data-note-surface/);
  assert.match(notes, /loop-note-source-editor/);
  assert.match(notes, /loop-note-table-hint/);
  assert.match(notes, /loop-note-engine/);
  assert.match(notes, /'row-add'/);
  assert.match(notes, /'row-delete'/);
  assert.match(notes, /'column-add'/);
  assert.match(notes, /'column-delete'/);
  assert.match(notes, /'table-delete'/);
  assert.match(notes, /Shift\+Tab/);
  assert.match(notes, /Escape/);
  assert.doesNotMatch(notes, /contentEditable\s*:/, '笔记页面不再自己挂 contenteditable，避免与 ProseMirror 双重挂载');
  assert.doesNotMatch(notes, /ref: richRef|syncRich|htmlToMarkdown\(|markdownToHtml\(|insertEmptyTableAtCaret|execCommand/);
  assert.doesNotMatch(notes, /btn\('图片'/, '引擎未实现图片节点，工具栏不再显示图片按钮');
  assert.match(notes, /loopT\('note\.visualMode'\)/);
  assert.match(build, /'notes-fidelity\.js'/);
  assert.match(build, /'markdown-tools\.js'/);
  assert.match(build, /'rich-markdown\.js'/);
  assert.match(build, /NoteEditorVendor/);
  assert.match(fidelity, /function notesFidelityMode/);
  assert.match(fidelity, /function notesFidelityBody/);
  assert.match(fidelity, /function notesApplySourceEdit/);
  assert.match(css, /\.loop-note-engine \.tiptap\b/, 'Tiptap 3 的根元素 class 是 .tiptap（vendor 另加 .loop-note-prosemirror）');
  assert.match(css, /\.loop-note-engine \.tiptap table\b/);
  assert.match(css, /\.loop-note-table-hint\b/);
  assert.match(css, /\.loop-note-source-editor\b/);
  assert.doesNotMatch(css, /\.loop-note-rich\b(?!-)/, '旧的 notes.js contenteditable 表面样式不再保留');
  assert.match(css, /\.loop-md-mark\b/);
  assert.match(css, /\.loop-md-task-item\b/);
  assert.ok(courses.includes('<u>[^<\\n]+<\\/u>'), 'MarkdownView 应支持 <u> 下划线');
  assert.ok(courses.includes('==[^=\\n]+=='), 'MarkdownView 应支持 == 高亮');
  assert.match(courses, /loop-md-task-item/);
  assert.match(courses, /loop-md-image/);
  assert.ok(courses.includes("token.startsWith('![')"), 'MarkdownView 应识别图片语法');
  assert.doesNotMatch(notes, /loop-note-viewmodes/, '不再要求分栏/仅预览的旁路视图');
  assert.doesNotMatch(notes, /h\(MarkdownView, \{ source: draft\.markdown \}\)/, '编辑区直接渲染，不再用右侧预览');
});

/* ── 集成层纯逻辑：入口模式决定与保存门控（真实 notes-fidelity；假 vendor 注入 round-trip） ── */

function makeNotesEditorVendor(transform = value => value, options = {}) {
  const calls = { inspect: 0, probe: 0, create: 0 };
  const run = typeof transform === 'function' ? transform : value => value;
  const vendor = {
    calls,
    createNoteEngine() { calls.create += 1; throw new Error('假 vendor 不创建真实引擎'); },
    inspectNoteMarkdown(value) {
      calls.inspect += 1;
      const markdown = run(value);
      return { ok: true, stable: options.stable !== false, markdown, byteIdentical: markdown === value, idempotent: true, reasons: [] };
    },
    probeNoteMarkdown(value) { calls.probe += 1; return run(value); },
    roundTrip(value) { return run(value); },
  };
  return vendor;
}

test('笔记模式入口：frontmatter/图片/原始 HTML 直接原文；其余必须 stable + byteIdentical + 严格往返', () => {
  const identity = makeNotesEditorVendor();
  assert.deepEqual(notesEditorEntryDecision('# 标题\n\n正文。', identity), { mode: 'visual', reason: '' });
  assert.equal(notesEditorEntryMode('', identity), 'visual', '空新笔记也走同一严格语义');
  assert.equal(notesEditorEntryMode('| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |', identity), 'visual');
  assert.equal(notesEditorEntryMode('<u>下划线</u> 和 ==高亮==', identity), 'visual', '行内扩展格式仍交给严格 probe 判定');
  assert.equal(notesEditorEntryMode('  段首空格  \n\n', identity), 'visual', '引擎逐字保留的空格原文不应被额外改写');
  assert.equal(identity.calls.inspect, 5, '每次入口只调用一次 inspect，不重复 probe');
  assert.equal(identity.calls.probe, 0);

  for (const [label, markdown, reason] of [
    ['YAML frontmatter', '---\ntopic: 操作系统\n---\n\n# 标题', 'frontmatter'],
    ['空 frontmatter', '---\n---\n正文', 'frontmatter'],
    ['CRLF frontmatter', '---\r\ntopic: x\r\n---\r\n\r\n正文', 'frontmatter'],
    ['Markdown 图片', '正文\n\n![图](https://example.org/a.png)', 'image'],
    ['引用式图片', '正文\n\n![图][pic]\n\n[pic]: https://example.org/a.png', 'image'],
    ['HTML img', '<img src="https://example.org/a.png">', 'image'],
    ['块级 HTML', '<div>原始 HTML</div>', 'raw-html'],
    ['HTML 注释', '<!-- 注释 -->\n正文', 'raw-html'],
  ]) {
    assert.deepEqual(notesEditorEntryDecision(markdown, identity), { mode: 'source', reason }, label);
  }
  assert.equal(identity.calls.inspect, 5, '明显不支持的文档不应再启动 inspect/probe');

  const normalize = makeNotesEditorVendor(value => value.replace(/\n+$/, ''));
  assert.deepEqual(notesEditorEntryDecision('正文\n', normalize), { mode: 'source', reason: 'unstable' }, '尾换行被规范化必须回退原文');
  assert.equal(normalize.calls.inspect, 1);
  assert.equal(normalize.calls.probe, 0);
  assert.deepEqual(notesEditorEntryDecision('正文', normalize), { mode: 'visual', reason: '' });

  const unstable = makeNotesEditorVendor(value => value, { stable: false });
  assert.deepEqual(notesEditorEntryDecision('正文', unstable), { mode: 'source', reason: 'unstable' }, 'stable=false 即使字符相同也回退');
  const notByteIdentical = makeNotesEditorVendor(value => value.replace(/\r\n/g, '\n'));
  assert.equal(notesEditorEntryMode('一\r\n二', notByteIdentical), 'source');

  const throwing = { createNoteEngine() {}, inspectNoteMarkdown() { throw new Error('引擎异常'); }, probeNoteMarkdown(value) { return value; } };
  assert.deepEqual(notesEditorEntryDecision('正文', throwing), { mode: 'source', reason: 'unstable' }, 'inspect 回抛 fail-closed');
  const badResult = { createNoteEngine() {}, inspectNoteMarkdown() { return { stable: true, byteIdentical: true, markdown: 42 }; } };
  assert.deepEqual(notesEditorEntryDecision('正文', badResult), { mode: 'source', reason: 'unstable' });

  const probeOnly = { createNoteEngine() {}, probeNoteMarkdown: value => value };
  assert.equal(notesEditorEntryMode('正文', probeOnly), 'visual', '没有 inspect 时退回 probeNoteMarkdown');
  const probeOnlyNormalize = { createNoteEngine() {}, probeNoteMarkdown: value => value.trim() };
  assert.equal(notesEditorEntryMode('  正文  ', probeOnlyNormalize), 'source');

  assert.deepEqual(notesEditorEntryDecision('正文', null), { mode: 'source', reason: 'engine-unavailable' });
  assert.deepEqual(notesEditorEntryDecision('正文', {}), { mode: 'source', reason: 'engine-unavailable' });
  assert.deepEqual(notesEditorEntryDecision(undefined, identity), { mode: 'source', reason: 'invalid' });
  assert.match(notesSourceNotice('frontmatter'), /frontmatter|元信息/);
  assert.match(notesSourceNotice('image'), /图片/);
  assert.match(notesSourceNotice('unstable'), /原文编辑/);
});

test('保存门控：标题-only 保原正文且不调用 roundTrip；视觉稿严格复验；原文精确保存 CRLF/BOM', () => {
  const identity = makeNotesEditorVendor();
  const originalCrlf = '# 旧标题\r\n\r\n原正文\r\n';
  const titleOnly = notesEditorGate({ original: originalCrlf, draft: '# 旧标题\n\n原正文\n', edited: false, mode: 'visual' }, identity);
  assert.deepEqual(titleOnly, { ok: true, markdown: originalCrlf }, '只改标题时即使 draft 被归一化也保存原正文');
  assert.equal(identity.calls.inspect + identity.calls.probe, 0, '未编辑正文不得启动 round-trip');

  const sourceOnly = makeNotesEditorVendor(() => { throw new Error('source 模式不应调用 roundTrip'); });
  const raw = '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n';
  assert.deepEqual(notesEditorGate({ original: '旧稿', draft: raw, edited: true, mode: 'source' }, sourceOnly), { ok: true, markdown: raw });
  assert.equal(sourceOnly.calls.inspect + sourceOnly.calls.probe, 0, 'source 精确 draft 不经过视觉序列化');
  assert.deepEqual(notesEditorGate({ original: originalCrlf, draft: '被改坏', edited: false, mode: 'source' }, sourceOnly), { ok: true, markdown: originalCrlf });

  assert.deepEqual(notesEditorGate({ original: '旧', draft: '新', edited: true, mode: 'visual' }, identity), { ok: true, markdown: '新' });
  assert.equal(identity.calls.inspect, 1, '视觉编辑保存前做一次严格复验');

  const normalize = makeNotesEditorVendor(value => value.replace(/\n+$/, ''));
  assert.deepEqual(notesEditorGate({ original: '旧', draft: '新\n', edited: true, mode: 'visual' }, normalize), { ok: false, reason: 'unstable-markdown' });
  assert.equal(normalize.calls.inspect, 1);
  assert.deepEqual(notesEditorGate({ original: '旧', draft: '新', edited: true, mode: 'visual' }, null), { ok: false, reason: 'unstable-markdown' });
  assert.deepEqual(notesEditorGate({ original: '旧', draft: '新', edited: true, mode: 'visual' }, { inspectNoteMarkdown() { throw new Error('boom'); } }), { ok: false, reason: 'unstable-markdown' });
  assert.deepEqual(notesEditorGate({ original: '旧', draft: '新', edited: true, mode: 'visual' }, makeNotesEditorVendor(v => v, { stable: false })), { ok: false, reason: 'unstable-markdown' }, 'stable=false 的视觉稿不得保存');
  assert.deepEqual(notesEditorGate({ original: undefined, draft: '新', edited: false, mode: 'source' }, null), { ok: false, reason: 'unstable-markdown' }, '缺失原文 fail-closed');
});

test('原文模式端到端：textarea 的 LF 视图经 notesApplySourceEdit 回写后，保存提交保持 CRLF/BOM 逐字不变', () => {
  const original = '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n';
  const textareaInitial = original.replace(/\r\n?/g, '\n');
  assert.equal(notesApplySourceEdit(original, textareaInitial), original, '未修改时逐字返回原稿');
  const editedLf = textareaInitial.replace('第二段', '第二段（补记）');
  const nextRaw = notesApplySourceEdit(original, editedLf);
  assert.equal(nextRaw, '\uFEFF# 标题\r\n\r\n第一段\n第二段（补记）\r\n', '未编辑的第二段仍保留裸 LF；新行/原 CRLF 不变；BOM 保留');
  assert.deepEqual(notesEditorGate({ original, draft: nextRaw, edited: true, mode: 'source' }, null), { ok: true, markdown: nextRaw });
  // 只改标题（正文未编辑）时即使原文模式也不能拿 textarea 的 LF 视图覆盖原稿
  assert.deepEqual(notesEditorGate({ original, draft: textareaInitial, edited: false, mode: 'source' }, null), { ok: true, markdown: original });
});

/* ── NotesView 集成行为：真实 NotesView + 真实 notes-fidelity + 假引擎/假 notesApi（不启动浏览器） ── */

const NOTES_VIEW_FRAGMENT = Symbol('notes-view-fragment');
const NOTES_VIEW_TOOL_COMMANDS = [
  'undo', 'redo', 'bold', 'italic', 'underline', 'strike', 'highlight', 'code', 'heading', 'quote',
  'ul', 'ol', 'indent', 'outdent', 'codeblock', 'hr', 'table', 'task', 'link',
  'row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete', 'image',
];

function notesViewInitialState(overrides = {}) {
  const commands = Object.fromEntries(NOTES_VIEW_TOOL_COMMANDS.map(name => [name, false]));
  commands.bold = true; commands.italic = true; commands.underline = true; commands.strike = true;
  commands.highlight = true; commands.code = true; commands.heading = true; commands.quote = true;
  commands.ul = true; commands.ol = true; commands.indent = true; commands.outdent = true;
  commands.codeblock = true; commands.hr = true; commands.table = true; commands.task = true; commands.link = true;
  commands.image = true; commands.formula = true; commands.painter = true; commands['clear-format'] = true;
  return { inTable: false, tableHeader: false, canUndo: false, canRedo: false, editable: true, canDeleteRow: false, canDeleteColumn: false, commands, ...overrides };
}

function createNotesViewHarness(options = {}) {
  const store = {
    notes: (options.notes || []).map(note => ({ ...note })),
    versions: { ...(options.versions || {}) },
  };
  const calls = {
    api: [], clipboard: [], created: [], commands: [], destroyed: 0, setEditable: [],
    alerts: [], markdownViews: [], inspect: 0, probe: 0, postCount: 0, getCount: 0, focus: [],
  };
  const engineConfig = options.engine || {};
  const transform = typeof engineConfig.probe === 'function' ? engineConfig.probe : value => value;
  const stableFlag = engineConfig.stable !== false;
  let engineHandlers = null;
  let engineMarkdown = '';
  let engineState = null;

  class HarnessLoopClientError extends Error {
    constructor(message, status, code) { super(message); this.status = status || 0; this.code = code || ''; }
  }

  const emitChange = markdown => { engineMarkdown = markdown; if (engineHandlers) engineHandlers.onChange(markdown); };
  const emitState = state => { engineState = state; if (engineHandlers) engineHandlers.onState(state); };
  const emitSave = () => { if (engineHandlers) engineHandlers.onSave(); };

  const vendor = {
    createNoteEngine(handlers) {
      calls.created.push(handlers);
      engineHandlers = handlers;
      engineMarkdown = handlers.markdown;
      const engine = {
        getMarkdown() {
          if (typeof engineConfig.getMarkdown === 'function') return engineConfig.getMarkdown(engineMarkdown, calls, handlers);
          return engineMarkdown;
        },
        roundTrip(value) { return transform(value); },
        command(action, arg) {
          calls.commands.push([action, arg]);
          if (typeof engineConfig.command === 'function') return engineConfig.command(action, arg, handlers, calls);
          return engineConfig.commandResult === undefined ? true : engineConfig.commandResult;
        },
        setEditable(value) { calls.setEditable.push(value); return value; },
        destroy() { calls.destroyed += 1; },
      };
      if (typeof engineConfig.onCreate === 'function') engineConfig.onCreate({ handlers, engine, emitChange, emitState, emitSave, calls });
      const initial = engineConfig.initialState || notesViewInitialState();
      Promise.resolve().then(() => { if (engineHandlers === handlers && !engineState) handlers.onState(initial); });
      return engine;
    },
    inspectNoteMarkdown(value) {
      calls.inspect += 1;
      const markdown = transform(value);
      return { ok: true, stable: stableFlag, markdown, byteIdentical: markdown === value, idempotent: true, reasons: [] };
    },
    probeNoteMarkdown(value) { calls.probe += 1; return transform(value); },
    roundTrip(value) { calls.probe += 1; return transform(value); },
  };

  const notesApi = async payload => {
    calls.api.push(payload);
    if (!payload) {
      calls.getCount += 1;
      const snapshot = () => {
        const resources = {};
        for (const note of store.notes) resources[note.id] = { ...note };
        return { resources, resourceVersions: { ...store.versions } };
      };
      if (typeof options.onGet === 'function') {
        const handled = await options.onGet({ count: calls.getCount, store, calls, snapshot });
        if (handled !== undefined) return handled;
      }
      return snapshot();
    }
    if (payload.operation === 'resource') {
      calls.postCount += 1;
      if (typeof options.onPost === 'function') {
        const handled = await options.onPost({ payload, store, calls, attempt: calls.postCount, LoopClientError: HarnessLoopClientError });
        if (handled) {
          if (handled.throw) throw handled.throw;
          if (handled.body) return handled.body;
        }
      }
      const note = { ...payload.resource };
      const index = store.notes.findIndex(item => item.id === note.id);
      if (index >= 0) store.notes[index] = note; else store.notes.unshift(note);
      const version = (store.versions[note.id] || 0) + 1;
      store.versions[note.id] = version;
      return { resource: note, version };
    }
    throw new Error('意外的 notesApi 调用：' + JSON.stringify(payload));
  };

  // ── 极简 hooks 运行时：只驱动 NotesView 这一个有状态组件（其子组件均为无状态展示组件） ──
  const slots = Object.create(null);
  let hookIndex = 0;
  let pendingEffects = [];
  let dirty = false;
  let rendered = false;
  let tree = null;
  const props = options.props || { active: true };
  const depsChanged = (a, b) => {
    if (!a || !b || a.length !== b.length) return true;
    for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return true;
    return false;
  };
  function useState(initial) {
    const i = hookIndex++;
    if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
    const slot = slots[i];
    const set = next => {
      const value = typeof next === 'function' ? next(slot.value) : next;
      if (!Object.is(value, slot.value)) { slot.value = value; dirty = true; }
    };
    return [slot.value, set];
  }
  function useRef(initial) {
    const i = hookIndex++;
    if (!(i in slots)) slots[i] = { current: initial };
    return slots[i];
  }
  function useMemo(factory, deps) {
    const i = hookIndex++;
    const slot = slots[i];
    if (!slot || !slot.memo || depsChanged(slot.memo.deps, deps)) slots[i] = { memo: { value: factory(), deps } };
    return slots[i].memo.value;
  }
  const useCallback = (fn, deps) => useMemo(() => fn, deps);
  function useEffect(fn, deps) {
    const i = hookIndex++;
    pendingEffects.push({ i, fn, deps });
  }

  function h(type, properties, ...children) {
    const next = { ...(properties || {}) };
    if (children.length) next.children = children.length === 1 ? children[0] : children;
    return { type, props: next };
  }
  const ReactStub = { Fragment: NOTES_VIEW_FRAGMENT, createElement: h };
  const Icon = () => null;
  const LoopMark = () => null;
  const Spinner = ({ label }) => h('span', { className: 'loop-loading' }, label || '');
  const Pill = ({ children }) => h('span', { className: 'loop-pill' }, children);
  const InlineNotice = ({ tone = 'error', children }) => h('div', { className: 'loop-notice loop-notice-' + tone, role: tone === 'error' ? 'alert' : 'status' }, children);
  const MarkdownView = ({ source, allowRemoteImages }) => {
    calls.markdownViews.push({ source, allowRemoteImages });
    return h('div', { className: 'loop-md' }, source);
  };
  const errorText = error => (error && error.message) || String(error);
  const notesConnectorsApi = async () => ({ connectors: [] });
  const windowListeners = new Map();
  const windowStub = {
    addEventListener(type, handler, capture) {
      const list = windowListeners.get(type) || [];
      list.push({ handler, capture: capture === true || Boolean(capture && capture.capture === true) });
      windowListeners.set(type, list);
    },
    removeEventListener(type, handler, capture) {
      const captureFlag = capture === true || Boolean(capture && capture.capture === true);
      const list = (windowListeners.get(type) || []).filter(item => !(item.handler === handler && item.capture === captureFlag));
      windowListeners.set(type, list);
    },
    confirm: () => true,
    prompt: () => { throw new Error('桌面端不支持浏览器 prompt'); },
    alert: message => calls.alerts.push(message),
  };
  const documentStub = { activeElement: null };
  const navigatorStub = { clipboard: { writeText: async text => { calls.clipboard.push(text); } } };

  const globalValues = {
    h, React: ReactStub, useState, useEffect, useRef, useMemo, useCallback,
    useLoopLocaleRevision: () => 0,
    notesApi, notesConnectorsApi, errorText, uid: () => 'harness', LoopClientError: HarnessLoopClientError,
    Icon, InlineNotice, Spinner, LoopMark, Pill, MarkdownView, window: windowStub, document: documentStub, navigator: navigatorStub,
    NoteEditorVendor: vendor,
  };
  const previousGlobals = {};
  for (const [name, value] of Object.entries(globalValues)) {
    previousGlobals[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
  }

  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object' && 'children' in node) return textOf(node.children);
    return '';
  }
  function expand(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(expand).filter(child => child !== null);
    if (typeof node.type === 'function') return expand(node.type({ ...(node.props || {}) }));
    if (node.type === NOTES_VIEW_FRAGMENT) return expand(node.props ? node.props.children : null);
    if (typeof node.type === 'string') return { type: node.type, props: node.props || {}, children: expand(node.props ? node.props.children : null) };
    return null;
  }
  function walk(node, visit) {
    if (node === null || node === undefined || typeof node === 'string' || typeof node === 'number') return;
    if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
    visit(node);
    if (node.children !== undefined) walk(node.children, visit);
  }
  let hostByNode = new Map();
  function matchesSelector(node, selector) {
    if (selector === '[role="menuitem"]:not(:disabled)') return node.props.role === 'menuitem' && !node.props.disabled;
    if (selector === '[role="menuitem"]') return node.props.role === 'menuitem';
    if (selector === 'button') return node.type === 'button';
    return false;
  }
  function hostElement(node) {
    if (hostByNode.has(node)) return hostByNode.get(node);
    const nodeProps = node.props || {};
    const element = {
      __notesHarnessHost: true,
      __node: node,
      __parent: null,
      tagName: String(node.type || '').toUpperCase(),
      className: nodeProps.className || '',
      id: nodeProps.id || '',
      value: nodeProps.defaultValue !== undefined ? String(nodeProps.defaultValue).replace(/\r\n?/g, '\n') : '',
      textContent: textOf(node), innerHTML: '', focused: false,
      getAttribute(name) { const value = nodeProps[name]; return value === undefined || value === null ? null : String(value); },
      querySelector(selector) { return element.querySelectorAll(selector)[0] || null; },
      querySelectorAll(selector) {
        const results = [];
        const visit = child => {
          if (!child || typeof child !== 'object') return;
          if (Array.isArray(child)) { for (const item of child) visit(item); return; }
          if (typeof child.type !== 'string') return;
          if (matchesSelector(child, selector)) results.push(hostElement(child));
          visit(child.children);
        };
        visit(node.children);
        return results;
      },
      closest(selector) {
        const selectors = String(selector || '').split(',').map(part => part.trim()).filter(Boolean);
        let cursor = element;
        while (cursor) {
          for (const part of selectors) {
            if (part.startsWith('#') && cursor.id === part.slice(1)) return cursor;
            if (part.startsWith('.') && String(cursor.className || '').split(/\s+/).includes(part.slice(1))) return cursor;
          }
          cursor = cursor.__parent || null;
        }
        return null;
      },
      contains(other) {
        let cursor = other;
        while (cursor) { if (cursor === element) return true; cursor = cursor.__parent || null; }
        return false;
      },
      focus() {
        if (documentStub.activeElement && documentStub.activeElement !== element) documentStub.activeElement.focused = false;
        element.focused = true;
        documentStub.activeElement = element;
        calls.focus.push({ id: element.id, tool: nodeProps['data-tool'] || '', role: nodeProps.role || '', tagName: element.tagName, text: textOf(node).trim() });
      },
      blur() { if (documentStub.activeElement === element) documentStub.activeElement = null; element.focused = false; },
      addEventListener() {}, removeEventListener() {},
    };
    hostByNode.set(node, element);
    return element;
  }
  // 把 ref（对象或回调）接到真实宿主节点；setAttribute 用到的 `__parent` 让 contains/外部点击语义可测。
  function linkHosts(node, parent) {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) linkHosts(child, parent); return; }
    if (typeof node.type !== 'string') return;
    const element = hostElement(node);
    element.__parent = parent || null;
    if (node.props && node.props.ref) {
      if (typeof node.props.ref === 'object') node.props.ref.current = element;
      else if (typeof node.props.ref === 'function') node.props.ref(element);
    }
    if (node.children !== undefined) linkHosts(node.children, element);
  }
  function runEffects() {
    for (const effect of pendingEffects) {
      const slot = slots[effect.i];
      if (slot && slot.effect && !depsChanged(slot.effect.deps, effect.deps)) continue;
      if (slot && typeof slot.cleanup === 'function') { try { slot.cleanup(); } catch { /* ignore */ } }
      const cleanup = effect.fn();
      const existing = slots[effect.i] || {};
      slots[effect.i] = { ...existing, effect: { deps: effect.deps }, cleanup: typeof cleanup === 'function' ? cleanup : null };
    }
  }
  function renderOnce() {
    hookIndex = 0;
    pendingEffects = [];
    dirty = false;
    hostByNode = new Map();
    tree = expand(NotesView({ ...props }));
    linkHosts(tree, null);
    rendered = true;
    runEffects();
  }
  async function settle() {
    for (let i = 0; i < 80; i += 1) {
      if (!rendered || dirty) renderOnce();
      await new Promise(resolve => setTimeout(resolve, 0));
      if (dirty) continue;
      await Promise.resolve();
      if (dirty) continue;
      break;
    }
    if (dirty) renderOnce();
  }
  const allNodes = predicate => {
    const matches = [];
    walk(tree, node => { if (node && node.type && predicate(node)) matches.push(node); });
    return matches;
  };
  const findOne = predicate => allNodes(predicate)[0] || null;
  const byTool = tool => findOne(node => node.type === 'button' && node.props['data-tool'] === tool);
  const button = (label, exact = false) => {
    if (typeof label === 'function') return findOne(node => node.type === 'button' && label(node));
    return findOne(node => node.type === 'button' && (exact ? textOf(node).trim() === label : textOf(node).includes(label)));
  };
  const text = () => textOf(tree);
  const labels = () => allNodes(node => node.type === 'button').map(node => textOf(node).replace(/\s+/g, ' ').trim());
  const activeListItem = () => {
    const node = findOne(item => item.type === 'button'
      && String(item.props.className || '').split(/\s+/).includes('loop-note-item')
      && String(item.props.className || '').split(/\s+/).includes('is-active'));
    return node ? textOf(node) : '';
  };
  const titleInput = () => findOne(node => node.type === 'input' && node.props.id === 'loop-note-title');
  const sourceArea = () => findOne(node => node.type === 'textarea' && node.props.id === 'loop-note-source');
  const editorNode = () => findOne(node => typeof node.props.className === 'string' && node.props.className.split(/\s+/).includes('loop-note-editor'));
  const contentEditableHost = () => findOne(node => node.props && Object.prototype.hasOwnProperty.call(node.props, 'contentEditable'));
  const insertTrigger = () => findOne(node => node.type === 'button' && node.props['data-insert-trigger'] === 'true');
  const insertMenu = () => findOne(node => node && node.props && node.props['data-insert-popup'] === 'true');
  const insertRoot = () => findOne(node => node && node.props && node.props['data-insert-root'] === 'true');
  const insertItems = () => allNodes(node => node.type === 'button' && node.props.role === 'menuitem');
  const elementFor = node => (node ? hostElement(node) : null);
  const activeElement = () => documentStub.activeElement;
  function windowEvent(init = {}) {
    const event = { defaultPrevented: false, propagationStopped: false, ...init };
    event.preventDefault = () => { event.defaultPrevented = true; };
    event.stopPropagation = () => { event.propagationStopped = true; };
    return event;
  }
  function dispatchWindow(type, event) {
    const list = (windowListeners.get(type) || []).slice();
    for (const entry of list) if (entry.capture) entry.handler(event);
    for (const entry of list) if (!entry.capture) entry.handler(event);
    return event;
  }
  async function pressKey(target, key, extras = {}) {
    const node = typeof target === 'function' ? target() : target;
    if (!node) throw new Error('找不到按键目标');
    const event = windowEvent({ key, ...extras });
    if (typeof node.props.onKeyDown === 'function') node.props.onKeyDown(event);
    await settle();
    return event;
  }
  async function click(target, clickOptions = {}) {
    const node = typeof target === 'function' ? target() : target;
    if (!node) throw new Error('找不到要点击的元素');
    if (node.props.disabled) throw new Error('元素被禁用：' + textOf(node));
    if (clickOptions.mouseDown !== false && typeof node.props.onMouseDown === 'function') node.props.onMouseDown({ preventDefault() {} });
    if (typeof node.props.onClick !== 'function') throw new Error('元素没有 onClick');
    node.props.onClick({ preventDefault() {}, stopPropagation() {}, detail: clickOptions.detail === undefined ? 1 : clickOptions.detail });
    await settle();
  }
  async function setTitle(value) {
    const input = titleInput();
    if (!input) throw new Error('找不到标题输入框');
    input.props.onChange({ target: { value } });
    await settle();
  }
  async function typeSource(value) {
    const area = sourceArea();
    if (!area) throw new Error('找不到原文 textarea');
    area.props.onInput({ target: { value } });
    await settle();
  }
  async function openNote(id) {
    await selectNote(id);
    const edit = button('编辑笔记');
    if (!edit) throw new Error('找不到「编辑笔记」按钮');
    await click(edit);
  }
  async function setOpenRequest(request) {
    props.openRequest = request;
    dirty = true;
    await settle();
  }
  async function selectNote(id) {
    const item = findOne(node => node.type === 'button' && String(node.props.className || '').includes('loop-note-item') && textOf(node).includes((store.notes.find(note => note.id === id) || {}).title || ''));
    if (!item) throw new Error('找不到笔记列表项：' + id);
    await click(item);
  }
  function unmount() {
    for (const key of Object.keys(slots)) {
      const slot = slots[key];
      if (slot && typeof slot.cleanup === 'function') { try { slot.cleanup(); } catch { /* ignore */ } slot.cleanup = null; }
    }
    for (const [name, descriptor] of Object.entries(previousGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else { try { delete globalThis[name]; } catch { /* ignore */ } }
    }
  }

  return {
    vendor, calls, store, settle, click, button, byTool, text, titleInput, sourceArea, editorNode,
    labels, activeListItem, contentEditableHost, setTitle, typeSource, openNote, selectNote, setOpenRequest, unmount, emitChange, emitState, emitSave,
    textOf, insertTrigger, insertMenu, insertRoot, insertItems, elementFor, activeElement, windowEvent, dispatchWindow, pressKey,
    find: predicate => findOne(predicate),
    get handlers() { return engineHandlers; },
    get tree() { return tree; },
  };
}

function withNotesViewHarness(options, run) {
  return async () => {
    const harness = createNotesViewHarness(options);
    try { await run(harness); } finally { harness.unmount(); }
  };
}

test('NotesView 视觉路径：初始化不乱写草稿、标题-only 保存原正文、onSave 与 CAS 生效、表格按钮按引擎状态派发', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-a', type: 'note', title: '旧笔记', markdown: '# 旧标题\n\n原正文\n' }],
  versions: { 'note-a': 3 },
  engine: {
    // 模拟引擎在初始化时误发一次「规范化后的」onChange：这不是文档事务，不能写草稿/置 edited。
    onCreate({ emitChange }) { emitChange('# 旧标题\n\n原正文'); },
    initialState: notesViewInitialState(),
  },
}, async harness => {
  await harness.settle();
  assert.equal(harness.text().includes('旧笔记'), true);
  assert.equal(harness.calls.created.length, 0, '查看模式不应创建编辑器引擎');
  await harness.selectNote('note-a');
  await harness.settle();
  assert.equal(harness.calls.markdownViews.at(-1).allowRemoteImages, false, '笔记预览不得自动加载远程图片');
  await harness.click(harness.button('编辑笔记'));
  await harness.settle();

  assert.equal(harness.calls.created.length, 1);
  const created = harness.calls.created[0];
  assert.equal(created.markdown, '# 旧标题\n\n原正文\n', '引擎应收到进入编辑时的原稿');
  assert.equal(created.element.__notesHarnessHost, true);
  assert.equal(created.element.className, 'loop-note-engine');
  assert.equal(typeof created.onChange, 'function');
  assert.equal(typeof created.onState, 'function');
  assert.equal(typeof created.onSave, 'function');
  assert.equal(harness.editorNode().props['data-note-mode'], 'visual');
  assert.equal(harness.sourceArea(), null, '视觉模式不应同时挂原文 textarea');
  assert.equal(harness.text().includes('所见即所得'), true);
  assert.equal(harness.text().includes('Shift+Tab'), false, '表外不要占用编辑区域提示表格操作');
  // 挂载容器只交出 ref，不再自己写 contentEditable（引擎的 .ProseMirror 才是可编辑面）。
  assert.equal(harness.contentEditableHost(), null, 'NotesView 不自行挂 contentEditable，避免与 ProseMirror 双重挂载');
  await harness.click(harness.button('复制草稿'));
  assert.equal(harness.calls.clipboard.at(-1), '# 旧笔记\n\n# 旧标题\n\n原正文\n', '正文未编辑时复制草稿优先进入编辑时的原文，而不是引擎初始化序列化');

  // 初始化后（引擎 onState microtask）工具栏可用性来自 commands/canUndo/canRedo。
  assert.equal(harness.byTool('bold').props.disabled, false);
  assert.equal(harness.byTool('table'), null, '表格入口移入「插入」菜单，外层不再直接暴露');
  assert.equal(harness.byTool('link'), null, '链接入口移入「插入」菜单');
  assert.equal(harness.byTool('codeblock'), null, '代码块入口移入「插入」菜单');
  assert.equal(harness.byTool('hr'), null, '分隔线入口移入「插入」菜单');
  assert.equal(harness.byTool('quote'), null, '引用入口移入「插入」菜单');
  assert.equal(harness.byTool('row-add'), null, '表外不显示行列按钮');
  assert.equal(harness.byTool('row-delete'), null);
  assert.equal(harness.byTool('image'), null, '图片入口在「插入」菜单里，外层不直接暴露');
  assert.equal(harness.button('图片'), null);
  assert.equal(harness.byTool('more').props['aria-expanded'], false);
  assert.equal(harness.insertMenu(), null, '插入菜单初始关闭');
  const insertTrigger = harness.byTool('insert');
  assert.ok(insertTrigger, '工具栏应有「插入」菜单触发按钮');
  assert.equal(insertTrigger.props.disabled, false);
  await harness.click(insertTrigger);
  assert.ok(harness.insertMenu(), '点击「插入」后菜单打开');
  assert.equal(harness.byTool('insert').props['aria-expanded'], 'true');
  assert.equal(harness.byTool('table').props.disabled, false);
  assert.match(harness.byTool('table').props['aria-label'], /插入表格/);
  assert.equal(harness.button('H2').props['data-tool'], 'heading');
  assert.equal(harness.button('H2').props['data-arg'], '2');

  // 从插入菜单选择表格，沿用原引擎命令派发；表内/表头状态按 onState 更新。
  await harness.click(harness.byTool('table'));
  assert.deepEqual(harness.calls.commands.at(-1), ['table', undefined]);
  assert.equal(harness.insertMenu(), null, '选择后菜单关闭');
  harness.emitState(notesViewInitialState({
    inTable: true, tableHeader: true, canDeleteRow: false, canDeleteColumn: true, canUndo: true,
    commands: { ...notesViewInitialState().commands, undo: true, 'row-add': true, 'row-delete': false, 'column-add': true, 'column-delete': true, 'table-delete': true },
  }));
  await harness.settle();
  assert.equal(harness.byTool('row-add').props.disabled, false);
  assert.match(harness.byTool('row-add').props['aria-label'], /加行/);
  assert.match(harness.byTool('row-delete').props['aria-label'], /表头行不能删/);
  assert.match(harness.text(), /Escape/);
  assert.equal(harness.byTool('row-delete').props.disabled, true, '表头行不能删：按钮应禁用');
  await harness.click(harness.byTool('row-add'));
  assert.deepEqual(harness.calls.commands.at(-1), ['row-add', undefined]);
  await harness.click(harness.button('H2'));
  assert.deepEqual(harness.calls.commands.at(-1), ['heading', 2]);
  harness.emitState(notesViewInitialState({
    inTable: true, tableHeader: false, canDeleteRow: true, canDeleteColumn: true, canUndo: true,
    commands: { ...notesViewInitialState().commands, undo: true, 'row-add': true, 'row-delete': true, 'column-add': true, 'column-delete': true, 'table-delete': true },
  }));
  await harness.settle();
  assert.equal(harness.byTool('row-delete').props.disabled, false);
  await harness.click(harness.byTool('row-delete'));
  assert.deepEqual(harness.calls.commands.at(-1), ['row-delete', undefined]);
  await harness.click(harness.byTool('column-delete'));
  assert.deepEqual(harness.calls.commands.at(-1), ['column-delete', undefined]);
  await harness.click(harness.byTool('table-delete'));
  assert.deepEqual(harness.calls.commands.at(-1), ['table-delete', undefined]);

  // 只改标题：正文未编辑，保存必须提交原稿（不是引擎初始化时规范化过的文本）。
  await harness.setTitle('新标题');
  assert.equal(harness.text().includes('有未保存的改动'), true);
  harness.emitSave();
  await harness.settle();
  const posts = harness.calls.api.filter(item => item && item.operation === 'resource');
  assert.equal(posts.length, 1, '引擎 onSave（Ctrl/Cmd+S）应触发一次保存');
  assert.equal(posts[0].resource.title, '新标题');
  assert.equal(posts[0].resource.markdown, '# 旧标题\n\n原正文\n', '标题-only 必须写回原正文，逐字含尾换行');
  assert.equal(posts[0].expectedVersion, 3, '既有 CAS expectedVersion 语义保持');
  assert.equal(harness.calls.destroyed, 1, '保存成功后应销毁引擎');
  assert.equal(harness.titleInput(), null, '保存成功应退出编辑');
  assert.equal(harness.calls.setEditable.includes(false), true, '保存中应切为只读');
}));

test('更多格式与插入互斥，格式刷能单次吸取和连续使用，样式状态反映选区', {}, withNotesViewHarness({
  notes: [{ id: 'fmt', type: 'note', title: '排版', markdown: '段落' }], versions: { fmt: 1 },
  engine: { initialState: notesViewInitialState() },
}, async harness => {
  await harness.settle(); await harness.openNote('fmt'); await harness.settle();
  await harness.click(harness.byTool('more'));
  assert.equal(harness.byTool('more').props['aria-expanded'], true);
  const formatPopup = harness.find(n => n.props['data-format-popup']);
  assert.equal(formatPopup?.props.hidden, false);
  const popupTools = [];
  const collect = node => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button' && node.props && node.props['data-tool']) popupTools.push(node.props['data-tool']);
    if (node.children !== undefined) collect(node.children);
  };
  collect(formatPopup && formatPopup.children);
  assert.deepEqual(popupTools, ['code', 'indent', 'outdent', 'find', 'outline'], '更多菜单只保留低频项，常用格式直接在外层');
  assert.match(harness.byTool('find').props['aria-label'], /查找/);
  assert.match(harness.byTool('outline').props['aria-label'], /大纲/);
  await harness.click(harness.byTool('insert'));
  assert.equal(harness.byTool('more').props['aria-expanded'], false);
  assert.ok(harness.insertMenu());
  await harness.click(harness.byTool('insert'));
  await harness.click(harness.byTool('painter'));
  assert.deepEqual(harness.calls.commands.at(-1), ['painter', 'once']);
  harness.emitState(notesViewInitialState({ painter: 'once', active: { bold: true } })); await harness.settle();
  assert.equal(harness.byTool('bold').props['aria-pressed'], true);
  assert.equal(harness.byTool('painter').props['aria-pressed'], true);
  await harness.click(harness.byTool('painter'), { detail: 2 });
  assert.deepEqual(harness.calls.commands.at(-1), ['painter', 'locked']);
  await harness.click(harness.byTool('clear-format'));
  assert.equal(harness.calls.commands.at(-1)[0], 'clear-format');
  assert.ok(!harness.calls.api.some(item => item?.operation === 'resource'));
}));

test('插入菜单：图片、表格、链接、代码、公式、分隔线和引用；打开/关闭不碰草稿与 API', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-insert', type: 'note', title: '插入', markdown: '前文后' }],
  versions: { 'note-insert': 1 },
  engine: { initialState: notesViewInitialState() },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-insert');
  await harness.settle();

  // 外层不再重复暴露五个插入入口；只保留一个「插入」菜单触发按钮。
  for (const action of ['table', 'link', 'codeblock', 'hr', 'quote']) {
    assert.equal(harness.byTool(action), null, `${action} 不应再直接出现在外层工具栏`);
  }
  const trigger = harness.insertTrigger();
  assert.ok(trigger, '工具栏应有「插入」菜单触发按钮');
  assert.equal(harness.textOf(trigger).replace(/\s+/g, ''), '插入▾');
  assert.equal(trigger.props['aria-haspopup'], 'menu');
  assert.equal(trigger.props['aria-expanded'], 'false');
  assert.equal(trigger.props['aria-controls'], 'loop-note-insert-popup');
  assert.equal(trigger.props.disabled, false);
  assert.equal(harness.insertMenu(), null, '插入菜单初始关闭');
  assert.deepEqual(harness.labels().filter(label => ['表格', '链接', '代码块', '分隔线', '引用'].includes(label)), [], '关闭时不应有外露的五个插入按钮');

  // 鼠标打开：触发按钮 mousedown 必须 preventDefault（保住编辑器选区），且只改 UI 状态。
  const commandsBefore = harness.calls.commands.length;
  const apiBefore = harness.calls.api.length;
  let triggerMouseDownPrevented = false;
  trigger.props.onMouseDown({ preventDefault() { triggerMouseDownPrevented = true; } });
  assert.equal(triggerMouseDownPrevented, true, '触发按钮 mousedown 必须 preventDefault 以保住正文选区');
  await harness.click(trigger);
  assert.equal(harness.calls.commands.length, commandsBefore, '打开菜单不应派发引擎命令');
  assert.equal(harness.calls.api.length, apiBefore, '打开菜单不应读写笔记 API');
  const menu = harness.insertMenu();
  assert.ok(menu, '点击后菜单应打开');
  assert.equal(menu.props.role, 'menu');
  assert.equal(menu.props.id, 'loop-note-insert-popup');
  assert.equal(menu.props['aria-label'], '插入内容');
  assert.equal(harness.insertTrigger().props['aria-expanded'], 'true');
  const items = harness.insertItems();
  assert.deepEqual(items.map(item => harness.textOf(item).trim()), ['图片', '表格', '链接', '代码块', '公式', '分隔线', '引用']);
  assert.deepEqual(items.map(item => item.props['data-tool']), ['image', 'table', 'link', 'codeblock', 'formula', 'hr', 'quote']);
  for (const item of items) {
    assert.equal(item.props.role, 'menuitem');
    assert.equal(item.props.type, 'button');
    assert.equal(item.props.disabled, false);
    assert.equal(item.props.tabIndex === undefined || item.props.tabIndex >= 0, true, '菜单项必须在自然 Tab 顺序里，不能 roving tabindex=-1');
    let prevented = false;
    item.props.onMouseDown({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true, `${item.props['data-tool']} 菜单项 mousedown 必须 preventDefault 以保住正文选区`);
  }

  // 再点触发按钮关闭；不派发命令。
  await harness.click(harness.insertTrigger());
  assert.equal(harness.insertMenu(), null, '再次点击触发按钮关闭菜单');
  assert.equal(harness.calls.commands.length, commandsBefore);

  // 逐项从菜单选择：走原 applyToolbar→engine.command 链，每次选择后菜单关闭，不直接写 draft/API。
  const expected = [
    ['table', 'table', undefined],
    ['link', 'link', 'https://example.org/a'],
    ['codeblock', 'codeblock', undefined],
    ['formula', 'formula', undefined],
    ['hr', 'hr', undefined],
    ['quote', 'quote', undefined],
  ];  for (const [tool, action, arg] of expected) {
    await harness.click(harness.insertTrigger());
    const target = harness.byTool(tool);
    assert.ok(target, `打开菜单后应出现 ${tool} 菜单项`);
    assert.equal(target.props.role, 'menuitem');
    await harness.click(target);
    if (tool === 'link') await confirmLink(harness, arg);
    assert.deepEqual(harness.calls.commands.at(-1), [action, arg], `${tool} 菜单项应沿用原命令与参数`);
    assert.equal(harness.insertMenu(), null, `选择 ${tool} 后菜单关闭`);
    assert.equal(harness.insertTrigger().props['aria-expanded'], 'false');
  }
  assert.equal(harness.calls.api.length, apiBefore, '仅操作插入菜单不应读写笔记 API');
  assert.equal(harness.calls.api.filter(item => item && item.operation === 'resource').length, 0, '插入菜单不能直接持久化');
}));

let insertSaveResolver = null;
test('插入菜单：逐项跟随引擎按光标 disabled；代码块内保留退出项；表格内块级项禁用；保存中/只读自动关闭且不可派发', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-disabled', type: 'note', title: '状态', markdown: '前文' }],
  versions: { 'note-disabled': 1 },
  engine: { initialState: notesViewInitialState() },
  onPost: async ({ attempt }) => {
    if (attempt === 1) return await new Promise(resolve => { insertSaveResolver = () => resolve(null); });
    return null;
  },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-disabled');
  await harness.settle();

  // 代码块内：引擎只允许 codeblock（用于退出代码格式），表格/链接/分隔线/引用都禁用。
  harness.emitState(notesViewInitialState({
    commands: { ...notesViewInitialState().commands, table: false, link: false, hr: false, quote: false, codeblock: true, formula: false, image: false },
  }));
  await harness.settle();
  await harness.click(harness.insertTrigger());
  let items = harness.insertItems();
  assert.deepEqual(items.map(item => item.props['data-tool']), ['image', 'table', 'link', 'codeblock', 'formula', 'hr', 'quote']);
  assert.deepEqual(items.map(item => item.props.disabled), [true, true, true, false, true, true, true], '代码块内只保留退出代码块');
  assert.equal(harness.insertTrigger().props.disabled, false, '仍有一个可用项时触发按钮保持可用');
  await harness.click(harness.byTool('codeblock'));
  assert.deepEqual(harness.calls.commands.at(-1), ['codeblock', undefined], '代码块内从菜单选「代码块」仍沿用原命令退出代码格式');
  assert.equal(harness.insertMenu(), null);

  // 表格内：块级项（表格/代码块/分隔线/引用）禁用，链接仍可用。
  harness.emitState(notesViewInitialState({
    inTable: true,
    commands: { ...notesViewInitialState().commands, image: false, table: false, link: true, codeblock: false, hr: false, quote: false },
  }));
  await harness.settle();
  await harness.click(harness.insertTrigger());
  items = harness.insertItems();
  assert.deepEqual(items.map(item => item.props.disabled), [true, true, false, true, false, true, true], '表格内可用链接与行内公式');
  assert.equal(harness.insertTrigger().props.disabled, false, '表格内链接可用，触发按钮保持可用');
  await harness.click(harness.byTool('link'));
  await confirmLink(harness, 'https://example.org/a');
  assert.deepEqual(harness.calls.commands.at(-1), ['link', 'https://example.org/a'], '表格内链接保留选区并派发 link 命令');

  // 全部不可用（例如只读/光标位置不允许任何插入）：触发按钮禁用、菜单关闭。
  harness.emitState(notesViewInitialState({
    editable: false,
    commands: { ...notesViewInitialState().commands, image: false, table: false, link: false, codeblock: false, hr: false, quote: false, formula: false },
  }));
  await harness.settle();
  assert.equal(harness.insertTrigger().props.disabled, true, '五个插入命令都不可用时触发按钮必须禁用');
  assert.equal(harness.insertMenu(), null, '没有可用项时菜单不保持打开');

  // 恢复可用后打开菜单，开始保存：触发按钮禁用、菜单关闭、引擎切只读、命令不被派发。
  harness.emitState(notesViewInitialState());
  await harness.settle();
  await harness.click(harness.insertTrigger());
  assert.ok(harness.insertMenu(), '前置：保存前菜单打开');
  harness.emitChange('前文（改）');
  await harness.settle();
  const tableCommandsBeforeSave = harness.calls.commands.filter(([action]) => action === 'table').length;
  await harness.click(harness.button('保存笔记'));
  assert.equal(typeof insertSaveResolver, 'function', '保存请求应处于挂起状态');
  assert.equal(harness.insertMenu(), null, '进入保存中应自动关闭菜单');
  assert.equal(harness.insertTrigger().props.disabled, true, '保存中触发按钮应禁用');
  assert.equal(harness.calls.setEditable.includes(false), true, '保存中引擎应切为只读');
  assert.equal(harness.calls.commands.filter(([action]) => action === 'table').length, tableCommandsBeforeSave, '保存中不能从菜单派发命令');
  insertSaveResolver(); insertSaveResolver = null;
  await harness.settle();
  assert.equal(harness.titleInput(), null, '保存成功后退出编辑');
  assert.equal(harness.store.notes.find(note => note.id === 'note-disabled').markdown, '前文（改）');
}));

test('插入菜单：键盘打开聚焦首项、方向键跳过禁用项并循环、Tab 不拦截、Escape/外部点击不抢编辑器焦点', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-keys', type: 'note', title: '键盘', markdown: '前文' }],
  versions: { 'note-keys': 1 },
  engine: { initialState: notesViewInitialState() },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-keys');
  await harness.settle();

  // 键盘用户 Tab 到触发按钮，Enter/Space 触发原生 button click（detail=0）：打开并把焦点放首个可用项。
  let trigger = harness.insertTrigger();
  harness.elementFor(trigger).focus();
  assert.equal(harness.activeElement(), harness.elementFor(trigger), '前置：焦点在「插入」触发按钮');
  await harness.click(trigger, { detail: 0, mouseDown: false });
  assert.ok(harness.insertMenu(), '键盘激活触发按钮应打开菜单');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image', '键盘打开后焦点落在首个可用菜单项');
  assert.equal(harness.insertTrigger().props['aria-expanded'], 'true');

  // ArrowDown / ArrowUp / Home / End 在可用项间移动并循环。
  await harness.pressKey(harness.insertMenu(), 'ArrowDown');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'table', 'ArrowDown 到下一项');
  await harness.pressKey(harness.insertMenu(), 'ArrowDown');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'link');
  await harness.pressKey(harness.insertMenu(), 'ArrowUp');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'table', 'ArrowUp 回上一项');
  await harness.pressKey(harness.insertMenu(), 'End');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'quote', 'End 到最后一项');
  await harness.pressKey(harness.insertMenu(), 'ArrowDown');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image', 'ArrowDown 在末项时循环到首项');
  await harness.pressKey(harness.insertMenu(), 'Home');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image');

  // Tab 不拦截：保持菜单打开并让浏览器按 DOM 自然顺序推进焦点（菜单项都未设 tabIndex=-1）。
  const tabEvent = await harness.pressKey(harness.insertMenu(), 'Tab');
  assert.equal(tabEvent.defaultPrevented, false, 'Tab 不应被 preventDefault，保留浏览器自然焦点顺序');
  assert.ok(harness.insertMenu(), 'Tab 在菜单内不关闭菜单（焦点离开插入根后由 blur 关闭）');
  assert.equal(harness.insertItems().every(item => item.props.tabIndex === undefined || item.props.tabIndex >= 0), true, '菜单项都在自然 Tab 顺序里');

  // Escape（焦点在菜单项内）：关闭菜单、阻止继续传播，并把焦点还给触发按钮。
  const beforeEscapeFocus = harness.calls.focus.length;
  const escapeInMenu = harness.dispatchWindow('keydown', harness.windowEvent({ key: 'Escape' }));
  await harness.settle();
  assert.equal(harness.insertMenu(), null, 'Escape 关闭菜单');
  assert.equal(escapeInMenu.defaultPrevented, true, 'Escape 应 preventDefault，避免编辑器同时退出表格');
  assert.equal(escapeInMenu.propagationStopped, true, 'Escape 应在捕获阶段被菜单消费');
  assert.equal(harness.calls.focus.length, beforeEscapeFocus + 1, '焦点原在插入根内，关闭时只回焦触发按钮一次');
  assert.equal(harness.calls.focus.at(-1).tool, 'insert', 'Escape 后焦点回触发按钮');
  assert.equal(harness.insertTrigger().props['aria-expanded'], 'false');
  assert.equal(harness.calls.commands.length, 0, '打开/移动/关闭菜单不得派发引擎命令');

  // 禁用项被方向键跳过：仅 link 禁用。
  harness.emitState(notesViewInitialState({ commands: { ...notesViewInitialState().commands, link: false } }));
  await harness.settle();
  trigger = harness.insertTrigger();
  harness.elementFor(trigger).focus();
  await harness.click(trigger, { detail: 0, mouseDown: false });
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image');
  await harness.pressKey(harness.insertMenu(), 'ArrowDown');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'table', 'ArrowDown 前进到下一项（跳过 disabled 的「链接」）');
  await harness.pressKey(harness.insertMenu(), 'ArrowUp');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image', 'ArrowUp 回到首项');
  harness.dispatchWindow('keydown', harness.windowEvent({ key: 'Escape' }));
  await harness.settle();
  assert.equal(harness.insertMenu(), null);

  // 鼠标打开：焦点留在编辑器，Escape 关闭但不回焦触发按钮、不移动编辑器焦点。
  harness.emitState(notesViewInitialState());
  await harness.settle();
  const editorEl = harness.elementFor(harness.editorNode());
  editorEl.focus();
  const focusBeforeMouseOpen = harness.calls.focus.length;
  await harness.click(harness.insertTrigger());
  assert.ok(harness.insertMenu(), '鼠标点击打开菜单');
  assert.equal(harness.activeElement(), editorEl, '鼠标打开菜单不得把焦点从编辑器移走');
  assert.equal(harness.calls.focus.length, focusBeforeMouseOpen, '鼠标打开菜单不应调用 focus()');
  const focusBeforeMouseEscape = harness.calls.focus.length;
  const mouseEscape = harness.dispatchWindow('keydown', harness.windowEvent({ key: 'Escape' }));
  await harness.settle();
  assert.equal(harness.insertMenu(), null, '鼠标打开后 Escape 也应关闭菜单');
  assert.equal(mouseEscape.defaultPrevented, true, '菜单打开时 Escape 由菜单消费，不触发编辑器表格退出');
  assert.equal(harness.calls.focus.length, focusBeforeMouseEscape, '焦点原在编辑器时，Escape 关闭菜单不得抢焦点/回焦触发按钮');
  assert.equal(harness.activeElement(), editorEl, 'Escape 关闭后编辑器焦点原样保留');

  // 外部点击：只关闭，不 preventDefault、不 refocus；点击插入根内部不误关。
  await harness.click(harness.insertTrigger());
  assert.ok(harness.insertMenu());
  const outsideEl = harness.elementFor(harness.titleInput());
  outsideEl.focus();
  const focusBeforeOutside = harness.calls.focus.length;
  const outsideDown = harness.dispatchWindow('mousedown', harness.windowEvent({ target: outsideEl }));
  await harness.settle();
  assert.equal(harness.insertMenu(), null, '外部 mousedown 关闭菜单');
  assert.equal(outsideDown.defaultPrevented, false, '外部点击不得 preventDefault 抢走点击目标自己的默认行为');
  assert.equal(outsideDown.propagationStopped, false, '外部点击不得停止传播');
  assert.equal(harness.calls.focus.length, focusBeforeOutside, '外部点击关闭不得额外调用 focus()');
  assert.equal(harness.activeElement(), outsideEl, '外部点击后的焦点留在用户点击的目标上');

  await harness.click(harness.insertTrigger());
  assert.ok(harness.insertMenu());
  const insideEl = harness.elementFor(harness.insertTrigger());
  harness.dispatchWindow('mousedown', harness.windowEvent({ target: insideEl }));
  await harness.settle();
  assert.ok(harness.insertMenu(), '点击插入根内部（触发按钮）不应被外部点击逻辑关掉');
  await harness.click(harness.insertTrigger());
  assert.equal(harness.insertMenu(), null, '再次点击触发按钮关闭');
}));

test('插入菜单：焦点 Shift+Tab 从首项→触发→待办离开插入根即关闭，根内移动不关闭且不抢焦点', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-blur', type: 'note', title: '失焦关闭', markdown: '前文' }],
  versions: { 'note-blur': 1 },
  engine: { initialState: notesViewInitialState() },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-blur');
  await harness.settle();

  const trigger = harness.insertTrigger();
  harness.elementFor(trigger).focus();
  await harness.click(trigger, { detail: 0, mouseDown: false });
  assert.ok(harness.insertMenu(), '前置：键盘 Enter 打开菜单');
  assert.equal(harness.activeElement().getAttribute('data-tool'), 'image', '前置：首项获得焦点');

  // 焦点从首项回触发按钮（仍在插入根内）：不应关闭。
  const root = harness.insertRoot();
  assert.ok(root, '应有插入根容器');
  assert.equal(typeof root.props.onBlur, 'function', '失焦关闭必须挂在插入根（而非仅弹层）上，才能覆盖触发按钮失焦');
  const rootHost = harness.elementFor(root);
  const triggerHost = harness.elementFor(harness.insertTrigger());
  assert.equal(rootHost.contains(triggerHost), true, '前置：触发按钮位于插入根内');
  root.props.onBlur({ relatedTarget: triggerHost });
  await harness.settle();
  assert.ok(harness.insertMenu(), '焦点仍在插入根内（首项→触发）时不应关闭菜单');

  // 焦点再从触发按钮移到根外的前一个可聚焦控件（待办）：关闭菜单，焦点留在待办不抢回。
  const todo = harness.byTool('task');
  assert.equal(todo.props.disabled, false, '前置：待办按钮可用，是触发按钮前的可聚焦控件');
  const todoHost = harness.elementFor(todo);
  assert.equal(rootHost.contains(todoHost), false, '前置：待办位于插入根之外');
  todoHost.focus();
  const focusAfterTodo = harness.calls.focus.length;
  root.props.onBlur({ relatedTarget: todoHost });
  await harness.settle();
  assert.equal(harness.insertMenu(), null, '焦点离开插入根到待办后应关闭菜单');
  assert.equal(harness.insertTrigger().props['aria-expanded'], 'false');
  assert.equal(harness.calls.focus.length, focusAfterTodo, '失焦关闭菜单不得额外调用 focus() 抢焦点');
  assert.equal(harness.activeElement(), todoHost, '焦点留在待办按钮上');
}));

test('插入菜单：鼠标打开保留编辑器焦点；Tab 离开编辑器到根外控件时由 focusin 关闭，editor/根内焦点不误关且不抢焦点', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-focusin', type: 'note', title: '焦点离开', markdown: '前文' }],
  versions: { 'note-focusin': 1 },
  engine: { initialState: notesViewInitialState() },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-focusin');
  await harness.settle();

  const editorHostNode = harness.find(node => node.props && node.props.id === 'loop-note-body');
  assert.ok(editorHostNode, '前置：应能找到编辑器宿主 #loop-note-body');
  const editorHostEl = harness.elementFor(editorHostNode);
  editorHostEl.focus();
  const focusBeforeOpen = harness.calls.focus.length;
  await harness.click(harness.insertTrigger());
  assert.ok(harness.insertMenu(), '鼠标点击打开菜单');
  assert.equal(harness.activeElement(), editorHostEl, '鼠标打开菜单必须保留编辑器焦点');
  assert.equal(harness.calls.focus.length, focusBeforeOpen, '鼠标打开菜单不得调用 focus()');

  // 焦点进入编辑器情境（例如在编辑区内点击/移动）不应关闭鼠标打开的菜单。
  harness.dispatchWindow('focusin', harness.windowEvent({ target: editorHostEl }));
  await harness.settle();
  assert.ok(harness.insertMenu(), '焦点仍在编辑器情境（#loop-note-body）内时不应误关菜单');

  // 模拟 Tab 把焦点从编辑器移到根外且编辑器之外的控件（例如「复制草稿」）：菜单应关闭且焦点留在该控件。
  const copyButton = harness.button('复制草稿');
  assert.ok(copyButton, '前置：应能找到编辑器之后的「复制草稿」按钮');
  const copyHost = harness.elementFor(copyButton);
  assert.equal(editorHostEl.contains(copyHost), false, '前置：「复制草稿」位于编辑器之外');
  copyHost.focus();
  const focusAfterCopy = harness.calls.focus.length;
  const focusInEvent = harness.dispatchWindow('focusin', harness.windowEvent({ target: copyHost }));
  await harness.settle();
  assert.equal(harness.insertMenu(), null, '焦点从编辑器 Tab 到根外控件后应关闭菜单（focusin）');
  assert.equal(harness.insertTrigger().props['aria-expanded'], 'false');
  assert.equal(harness.calls.focus.length, focusAfterCopy, 'focusin 关闭菜单不得调用 focus() 抢焦点');
  assert.equal(harness.activeElement(), copyHost, '焦点留在 Tab 到的「复制草稿」按钮上');
  assert.equal(focusInEvent.defaultPrevented, false, 'focusin 关闭不得 preventDefault');
  assert.equal(focusInEvent.propagationStopped, false, 'focusin 关闭不得 stopPropagation');
}));

const linkField = harness => harness.find(n => n.type === 'input' && n.props.type === 'url');
async function confirmLink(harness, value) {
  const field = linkField(harness);
  assert.ok(field, '桌面模式使用行内链接编辑器，不调用 prompt');
  field.props.onChange({ target: { value } }); await harness.settle();
  await harness.pressKey(linkField(harness), 'Enter');
}
let insertLinkHarness = null;
let insertLinkReject = true;
const insertLinkOptions = {
  notes: [{ id: 'note-link-focus', type: 'note', title: '链接焦点', markdown: '前文' }],
  versions: { 'note-link-focus': 1 },
  engine: {
    initialState: notesViewInitialState(),
    command(action) {
      if (action !== 'link') return true;
      if (insertLinkReject) return false;
      // 模拟真实引擎成功后的 syncFocus：把 DOM 焦点放回编辑器正文。
      if (insertLinkHarness) insertLinkHarness.elementFor(insertLinkHarness.editorNode()).focus();
      return true;
    },
  },
};
test('键盘插入链接：Esc 取消，错误可原地更正；成功时保持引擎编辑器焦点', { timeout: 30000 }, withNotesViewHarness(insertLinkOptions, async harness => {
  insertLinkHarness = harness;
  insertLinkReject = true;
  try {
    await harness.settle();
    await harness.openNote('note-link-focus');
    await harness.settle();

    const keyboardChooseLink = async () => {
      const trigger = harness.insertTrigger();
      harness.elementFor(trigger).focus();
      await harness.click(trigger, { detail: 0, mouseDown: false });
      assert.ok(harness.insertMenu(), '前置：键盘打开菜单');
      assert.equal(harness.activeElement().getAttribute('data-tool'), 'image', '前置：首项聚焦');
      await harness.pressKey(harness.insertMenu(), 'ArrowDown');
      await harness.pressKey(harness.insertMenu(), 'ArrowDown');
      assert.equal(harness.activeElement().getAttribute('data-tool'), 'link', '前置：方向键到链接项');
      await harness.click(harness.byTool('link'), { detail: 0, mouseDown: false });
      assert.ok(linkField(harness));
    };

    await keyboardChooseLink();
    await harness.pressKey(linkField(harness), 'Escape');
    assert.equal(harness.insertMenu(), null, '取消后菜单关闭');
    assert.equal(linkField(harness), null);
    assert.equal(harness.text().includes('有未保存的改动'), false, '取消不应改草稿');

    await keyboardChooseLink();
    await confirmLink(harness, 'ftp://example.org/not-allowed');
    assert.equal(harness.calls.alerts.length, 0);
    assert.match(harness.text(), /http:\/\/ 或 https:\/\//);
    assert.equal(linkField(harness).props['aria-invalid'], true);
    assert.equal(harness.calls.commands.filter(([action]) => action === 'link').length, 0, '非法 URL 不应调用引擎 link 命令');

    await confirmLink(harness, 'https://example.org/a');
    assert.deepEqual(harness.calls.commands.at(-1), ['link', 'https://example.org/a'], '合法 URL 仍派发原 link 命令');
    assert.equal(linkField(harness).props.value, 'https://example.org/a');
    assert.equal(harness.text().includes('当前选区不能插入链接'), true, '引擎拒绝时保留原提示');
    assert.equal(harness.calls.commands.filter(([action]) => action === 'link').length, 1);

    // 4) 成功：引擎 syncFocus 聚焦编辑器；选择逻辑不得把焦点抢回触发按钮。
    insertLinkReject = false;
    const before = harness.calls.focus.length;
    await confirmLink(harness, 'https://example.org/ok');
    assert.equal(linkField(harness), null);
    assert.deepEqual(harness.calls.commands.at(-1), ['link', 'https://example.org/ok']);
    assert.equal(harness.insertMenu(), null, '成功后菜单关闭');
    assert.notEqual(harness.calls.focus.at(-1).tool, 'insert', '成功时不得回焦触发按钮（保持引擎编辑器焦点）');
    assert.equal(harness.calls.focus.length, before + 1, '成功时只发生引擎 syncFocus 的一次聚焦');
  } finally {
    insertLinkHarness = null;
    insertLinkReject = true;
  }
}));

test('NotesView 视觉保存门控：不稳定草稿被拒绝且保留；显式报错并可切原文精确保存；复制草稿读引擎最后文本', { timeout: 30000 }, withNotesViewHarness({
  notes: [{ id: 'note-b', type: 'note', title: '我的笔记', markdown: '# 标题\n\n正文' }],
  versions: { 'note-b': 11 },
  engine: {
    // 任何尾换行都会被规范化：原稿没有尾换行 -> 可进视觉；编辑稿带尾换行 -> 无法严格往返。
    probe: value => value.replace(/\n+$/, ''),
    initialState: notesViewInitialState(),
  },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-b');
  await harness.settle();
  assert.equal(harness.editorNode().props['data-note-mode'], 'visual');

  harness.emitChange('# 标题\n\n改稿\n');
  await harness.settle();
  assert.equal(harness.text().includes('有未保存的改动'), true);
  await harness.click(harness.button('复制草稿'));
  assert.equal(harness.calls.clipboard.at(-1), '# 我的笔记\n\n# 标题\n\n改稿\n', '复制草稿应包含标题与引擎当前 Markdown');

  const inspectBefore = harness.calls.inspect;
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  assert.equal(harness.calls.postCount, 0, '视觉门控失败绝不能调用保存 API');
  assert.equal(harness.calls.inspect, inspectBefore + 1, '保存前对 live draft 做一次严格复验');
  assert.equal(harness.text().includes('无法逐字稳定复现'), true, '门控失败必须有显式报错');
  assert.equal(harness.text().includes('没有保存'), true);
  assert.equal(harness.titleInput() !== null, true, '草稿仍在编辑框里');
  const gateButton = harness.button('切到原文编辑');
  assert.ok(gateButton, '门控失败后应提供「切到原文编辑」按钮');
  assert.equal(gateButton.props.className.includes('loop-note-gate-source'), true);

  await harness.click(gateButton);
  await harness.settle();
  assert.equal(harness.editorNode().props['data-note-mode'], 'source');
  assert.equal(harness.calls.destroyed, 1, '切到原文应销毁视觉引擎');
  assert.equal(harness.calls.created.length, 1, '原文模式不得再创建引擎');
  assert.equal(harness.sourceArea().props.defaultValue, '# 标题\n\n改稿\n', '原文初值应为门控失败时保留的 live draft');
  assert.equal(harness.text().includes('原文编辑'), true);

  // 原文编辑：门控失败后的草稿在 textarea 中继续编辑，保存走精确文本且不再调用视觉 round-trip。
  const inspectAfterSwitch = harness.calls.inspect;
  await harness.typeSource('# 标题\n\n定稿\n');
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  assert.equal(harness.calls.inspect, inspectAfterSwitch, 'source 模式保存不得调用视觉序列化');
  assert.equal(harness.calls.postCount, 1);
  const post = harness.calls.api.filter(item => item && item.operation === 'resource').at(-1);
  assert.equal(post.resource.markdown, '# 标题\n\n定稿\n', '原文模式应逐字保存当前文本');
  assert.equal(post.resource.title, '我的笔记');
  assert.equal(post.expectedVersion, 11);
  assert.equal(harness.titleInput(), null, '保存成功后退出编辑');
}));

test('NotesView 原文回退：frontmatter/CRLF/BOM 旧稿直接原文，标题-only 与混合换行编辑精确保存', { timeout: 30000 }, withNotesViewHarness({
  notes: [
    { id: 'note-old', type: 'note', title: '旧笔记', markdown: '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n' },
    { id: 'note-fm', type: 'note', title: '元信息笔记', markdown: '---\ntopic: 操作系统\n---\n\n正文' },
  ],
  versions: { 'note-old': 7, 'note-fm': 2 },
  engine: {
    // 真实引擎用 LF 序列化，CRLF/BOM 原稿必然不逐字相等 -> 入口 source。
    probe: value => value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'),
  },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-old');
  await harness.settle();
  assert.equal(harness.editorNode().props['data-note-mode'], 'source');
  assert.equal(harness.calls.created.length, 0, '原文模式旧稿不应创建视觉引擎');
  assert.equal(harness.sourceArea().props.defaultValue, '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n');
  assert.equal(harness.text().includes('原文编辑'), true);
  assert.equal(harness.text().includes('逐字'), true);

  // 只改标题：正文原文（BOM、CRLF、裸 LF、尾换行）逐字保存。
  await harness.setTitle('旧笔记改名');
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  let post = harness.calls.api.filter(item => item && item.operation === 'resource').at(-1);
  assert.equal(post.resource.markdown, '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n');
  assert.equal(post.resource.title, '旧笔记改名');
  assert.equal(post.expectedVersion, 7);
  assert.equal(harness.calls.created.length, 0);

  // 重新打开，在 textarea（LF 视图）里编辑一段；回写后混合换行与原 BOM 保持。
  await harness.openNote('note-old');
  await harness.settle();
  assert.equal(harness.editorNode().props['data-note-mode'], 'source');
  const lfView = '\uFEFF# 标题\n\n第一段\n第二段\n';
  await harness.typeSource(lfView.replace('第二段', '第二段（补记）'));
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  post = harness.calls.api.filter(item => item && item.operation === 'resource').at(-1);
  assert.equal(post.resource.markdown, '\uFEFF# 标题\r\n\r\n第一段\n第二段（补记）\r\n', '未改行的混合行尾与 BOM 原样保留，新行沿用邻近 CRLF');
  assert.equal(post.expectedVersion, 8);
  assert.equal(harness.calls.created.length, 0, '原文编辑全程不创建视觉引擎');
  assert.equal(harness.calls.probe, 0, 'source 模式保存不调用 probe/roundTrip');

  // frontmatter 旧稿：即使引擎能解析也不进视觉；说明文字明确，textarea 可编辑。
  const inspectBefore = harness.calls.inspect;
  await harness.openNote('note-fm');
  await harness.settle();
  assert.equal(harness.editorNode().props['data-note-mode'], 'source');
  assert.equal(harness.calls.created.length, 0);
  assert.equal(harness.sourceArea().props.defaultValue, '---\ntopic: 操作系统\n---\n\n正文');
  assert.equal(harness.text().includes('frontmatter'), true);
  assert.equal(harness.calls.inspect, inspectBefore, 'frontmatter 在保守检查处回退，不启动 inspect/probe');
}));

test('NotesView 既有保护：未保存离开确认、复制草稿、409 冲突保留草稿并在重试时使用新 expectedVersion', { timeout: 30000 }, withNotesViewHarness({
  notes: [
    { id: 'note-a', type: 'note', title: '甲', markdown: '# 甲\n\n正文' },
    { id: 'note-b', type: 'note', title: '乙', markdown: '# 乙\n\n正文' },
  ],
  versions: { 'note-a': 2, 'note-b': 5 },
  engine: { initialState: notesViewInitialState() },
  onPost: async ({ attempt, store, LoopClientError }) => {
    if (attempt === 1) {
      // 模拟其他窗口先保存：服务器版本前进到 3，再返回 409。
      store.notes = store.notes.map(note => note.id === 'note-a' ? { ...note, markdown: '# 甲\n\n服务器上的新版本' } : note);
      store.versions['note-a'] = 3;
      throw new LoopClientError('版本冲突', 409, 'version-conflict');
    }
    return null;
  },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-a');
  await harness.settle();
  harness.emitChange('# 甲\n\n本地改稿');
  await harness.settle();
  await harness.setTitle('甲改');
  assert.equal(harness.text().includes('有未保存的改动'), true);

  // 未保存离开确认保持：点另一张笔记先弹确认，不切走。
  await harness.click(harness.button('乙'));
  assert.equal(harness.text().includes('要放下这次改动吗？'), true);
  assert.equal(harness.text().includes('你有还没保存的文字'), true);
  assert.equal(harness.titleInput().props.value, '甲改');
  await harness.click(harness.button('留下继续写'));
  assert.equal(harness.text().includes('要放下这次改动吗？'), false);
  assert.equal(harness.titleInput().props.value, '甲改', '留下继续写后草稿仍在');

  // 复制草稿保持：标题 + 引擎当前正文。
  await harness.click(harness.button('复制草稿'));
  assert.equal(harness.calls.clipboard.at(-1), '# 甲改\n\n# 甲\n\n本地改稿');

  // 第一次保存 409：不写覆盖，草稿保留，冲突提示出现。
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  assert.equal(harness.calls.postCount, 1);
  const firstPost = harness.calls.api.filter(item => item && item.operation === 'resource')[0];
  assert.equal(firstPost.expectedVersion, 2);
  assert.equal(harness.text().includes('这篇笔记在其他窗口被修改了'), true, '409 后应显示冲突提示');
  assert.equal(harness.text().includes('服务器上的新版本'), true);
  assert.equal(harness.titleInput().props.value, '甲改', '409 后草稿不能被覆盖');
  assert.equal(harness.calls.clipboard.at(-1), '# 甲改\n\n# 甲\n\n本地改稿', '409 后复制草稿仍是本地草稿');

  // 再次保存：沿用既有语义——用我的草稿覆盖服务器，expectedVersion 为刷新后的 3。
  await harness.click(harness.button('保存笔记'));
  await harness.settle();
  assert.equal(harness.calls.postCount, 2);
  const secondPost = harness.calls.api.filter(item => item && item.operation === 'resource')[1];
  assert.equal(secondPost.expectedVersion, 3, '409 重读后的重试应使用最新版本号');
  assert.equal(secondPost.resource.markdown, '# 甲\n\n本地改稿');
  assert.equal(secondPost.resource.title, '甲改');
  assert.equal(harness.titleInput(), null, '覆盖成功后退出编辑');
  assert.equal(harness.store.notes.find(note => note.id === 'note-a').markdown, '# 甲\n\n本地改稿');
}));

let lateGetResolver = null;
let lateGetSnapshot = null;
let latePostResolver = null;
const lateOpenRequestTest = withNotesViewHarness({
  notes: [
    { id: 'note-a', type: 'note', title: '甲', markdown: '# 甲\n\n正文' },
    { id: 'note-b', type: 'note', title: '乙', markdown: '# 乙\n\n正文' },
  ],
  versions: { 'note-a': 2, 'note-b': 5 },
  engine: { initialState: notesViewInitialState() },
  props: { active: true, openRequest: null },
  onGet: async ({ count, snapshot }) => {
    if (count === 1) return snapshot();
    lateGetSnapshot = snapshot;
    return await new Promise(resolve => { lateGetResolver = resolve; });
  },
  onPost: async ({ attempt }) => {
    if (attempt === 1) return await new Promise(resolve => { latePostResolver = () => resolve(null); });
    return null;
  },
}, async harness => {
  await harness.settle();
  await harness.openNote('note-a');
  await harness.settle();
  harness.emitChange('# 甲\n\n本地未保存');
  await harness.settle();
  assert.equal(harness.text().includes('有未保存的改动'), true);

  // 1) 已有未保存草稿时，迟到的 openRequest GET 返回：不切换、不清草稿，只提示稍后重试。
  await harness.setOpenRequest({ id: 'note-b', nonce: 1 });
  assert.equal(harness.calls.getCount, 2);
  assert.equal(typeof lateGetResolver, 'function');
  const resolveFirst = lateGetResolver; lateGetResolver = null;
  resolveFirst(lateGetSnapshot());
  await harness.settle();
  assert.equal(harness.text().includes('这次没有切换'), true, '迟到 GET 应显示没有切换的提示');
  assert.equal(harness.text().includes('稍后'), true, '提示用户稍后重试');
  assert.equal(harness.titleInput() !== null, true, '草稿仍留在编辑面');
  assert.equal(harness.titleInput().props.value, '甲', '草稿标题没有被目标笔记替换');
  assert.equal(harness.button('编辑笔记'), null, '没有被切到目标笔记的只读视图');
  assert.equal(harness.calls.postCount, 0, '迟到 GET 不得触发保存或覆盖');
  await harness.click(harness.button('复制草稿'));
  assert.equal(harness.calls.clipboard.at(-1), '# 甲\n\n# 甲\n\n本地未保存', '迟到 GET 之后本地草稿仍完整');

  // 2) 正在保存时迟到的 openRequest GET：同样不切换/不清草稿；保存照常完成并落在原笔记。
  await harness.click(harness.button('保存笔记'));
  assert.equal(typeof latePostResolver, 'function', '保存请求应处于挂起状态');
  assert.equal(harness.titleInput().props.disabled, true, '保存中编辑面应为只读');
  await harness.setOpenRequest({ id: 'note-b', nonce: 2 });
  assert.equal(harness.calls.getCount, 3);
  assert.equal(typeof lateGetResolver, 'function');
  const resolveSecond = lateGetResolver; lateGetResolver = null;
  resolveSecond(lateGetSnapshot());
  await harness.settle();
  assert.equal(harness.text().includes('这次没有切换'), true, '保存中迟到 GET 也要提示稍后重试');
  assert.equal(harness.titleInput() !== null, true, '正在保存的草稿不能被清掉');
  assert.equal(harness.titleInput().props.value, '甲');
  assert.equal(harness.button('编辑笔记'), null, '保存中也不能切到目标笔记');
  assert.equal(harness.calls.postCount, 1, '迟到 GET 不得取消/重复保存');
  latePostResolver(); latePostResolver = null;
  await harness.settle();
  assert.equal(harness.titleInput(), null, '保存成功后退出编辑');
  assert.equal(harness.calls.postCount, 1);
  assert.equal(harness.store.notes.find(note => note.id === 'note-a').markdown, '# 甲\n\n本地未保存');
  assert.equal(harness.activeListItem().includes('甲'), true, '保存完成后仍落在原笔记');
  assert.equal(harness.activeListItem().includes('乙'), false, '迟到 openRequest 没有被静默应用');
});
test('NotesView openRequest 迟到 GET：已有未保存草稿/正在保存时不切换、不清草稿，仅提示稍后重试', { timeout: 30000 }, lateOpenRequestTest);

/* ── 所见即所得空表：真实浏览器隔离 fixture ──
   仅启动无头 Chrome/Edge，profile 用 os.tmpdir() 下的一次性临时目录（用后删除），
   页面/模块由 127.0.0.1 临时 HTTP 服务提供；不读写用户 profile/笔记数据，不操作用户窗口。 */

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>DeepStudy 空表 fixture</title>
<style>
  body { margin: 24px; font-family: sans-serif; }
  .fixture-toolbar { margin-bottom: 10px; }
  #insert-table { padding: 6px 14px; font-size: 14px; }
  #editor { min-height: 220px; border: 1px solid #888; padding: 8px; outline: none; }
  #editor table { border-collapse: collapse; }
  #editor th, #editor td { border: 1px solid #888; min-width: 56px; height: 28px; padding: 4px; }
</style>
</head>
<body>
<div class="fixture-toolbar"><button id="insert-table" type="button" title="插入表格" aria-label="插入表格">表格</button></div>
<div id="editor" contenteditable="true" class="loop-note-rich" role="textbox" aria-multiline="true" aria-label="笔记正文（所见即所得）"></div>
<script type="module">
  import * as Rich from '/rich-markdown.js';
  window.Rich = Rich;
  const editor = document.getElementById('editor');
  const button = document.getElementById('insert-table');
  window.draft = '';
  window.events = [];
  window.lastInsert = null;
  const sync = () => { window.draft = Rich.htmlToMarkdown(editor); return window.draft; };
  window.syncDraft = sync;
  window.reset = markdown => {
    editor.innerHTML = Rich.markdownToHtml(markdown || '');
    window.draft = Rich.htmlToMarkdown(editor);
    window.events = [];
    window.lastInsert = null;
    return window.draft;
  };
  editor.addEventListener('input', event => { window.events.push(event.inputType || ''); sync(); });
  // 与 notes.js 一致：工具栏按钮 mousedown preventDefault 保住正文选区，click 调生产插表函数并回写草稿。
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    if (typeof Rich.insertEmptyTableAtCaret !== 'function') { window.lastInsert = { inserted: false, reason: 'missing-helper' }; return; }
    const result = Rich.insertEmptyTableAtCaret(editor);
    window.lastInsert = { inserted: Boolean(result && result.inserted), reason: (result && result.reason) || '' };
    if (result && result.inserted) sync();
  });
  window.findTextNode = needle => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) if ((node.nodeValue || '').indexOf(needle) >= 0) return node;
    return null;
  };
  window.placeCaretInText = (needle, offset = 0) => {
    const node = window.findTextNode(needle);
    if (!node) return false;
    const index = node.nodeValue.indexOf(needle) + offset;
    editor.focus();
    const range = document.createRange();
    range.setStart(node, index);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };
  window.selectInText = (needle, from, to) => {
    const node = window.findTextNode(needle);
    if (!node) return false;
    const base = node.nodeValue.indexOf(needle);
    editor.focus();
    const range = document.createRange();
    range.setStart(node, base + from);
    range.setEnd(node, base + to);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };
  window.selectBetween = (fromNeedle, toNeedle) => {
    const startNode = window.findTextNode(fromNeedle);
    const endNode = window.findTextNode(toNeedle);
    if (!startNode || !endNode) return false;
    editor.focus();
    const range = document.createRange();
    range.setStart(startNode, startNode.nodeValue.indexOf(fromNeedle));
    range.setEnd(endNode, endNode.nodeValue.indexOf(toNeedle) + toNeedle.length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };
  window.snapshotEditor = () => {
    const edit = document.getElementById('editor');
    const tables = Array.from(edit.querySelectorAll('table'));
    const cells = Array.from(edit.querySelectorAll('th,td'));
    const selection = window.getSelection();
    const anchorNode = selection && selection.anchorNode;
    const anchorEl = anchorNode ? (anchorNode.nodeType === 3 ? anchorNode.parentElement : anchorNode) : null;
    const anchorCell = anchorEl && anchorEl.closest ? anchorEl.closest('th,td') : null;
    const firstTable = tables[0] || null;
    const trailing = firstTable ? firstTable.nextElementSibling : null;
    return {
      html: edit.innerHTML,
      md: window.draft,
      lastInsert: window.lastInsert,
      events: window.events.slice(),
      tableCount: tables.length,
      nestedTableCount: edit.querySelectorAll('table table').length,
      tables: tables.map(table => Array.from(table.querySelectorAll('tr')).map(tr => ({
        section: tr.parentElement.tagName,
        cells: Array.from(tr.children).map(cell => ({ tag: cell.tagName, text: cell.textContent })),
      }))),
      cellTexts: cells.map(cell => cell.textContent),
      cellHtmls: cells.map(cell => cell.innerHTML),
      anchorTag: anchorEl ? anchorEl.tagName : '',
      anchorCellIndex: anchorCell ? cells.indexOf(anchorCell) : -1,
      anchorOffset: selection && selection.rangeCount ? selection.getRangeAt(0).startOffset : -1,
      selectionText: selection ? selection.toString() : '',
      activeId: document.activeElement ? document.activeElement.id : '',
      trailingTag: trailing ? trailing.tagName : '',
      trailingText: trailing ? trailing.textContent : '',
      trailingEditable: Boolean(trailing && trailing.isContentEditable),
    };
  };
  window.ready = true;
</script>
</body>
</html>`;

async function findChromeExecutable() {
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.DSH_TEST_CHROME,
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    ...(process.platform === 'win32' ? [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      local ? path.join(local, 'Google/Chrome/Application/chrome.exe') : '',
      local ? path.join(local, 'Microsoft/Edge/Application/msedge.exe') : '',
    ] : []),
    ...(process.platform === 'darwin' ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ] : []),
    ...(process.platform !== 'win32' && process.platform !== 'darwin' ? [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    ] : []),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { await fs.access(candidate); return candidate; } catch { /* try next */ }
  }
  return null;
}

const BROWSER_START_TIMEOUT_MS = 20000;
const BROWSER_WS_TIMEOUT_MS = 10000;
const BROWSER_CLOSE_TIMEOUT_MS = 3000;
const CDP_CALL_TIMEOUT_MS = 15000;
const FIXTURE_START_ATTEMPTS = 3;

// WHATWG fetch / WebSocket 共用的坏端口规则。Chrome --remote-debugging-port=0 偶尔会
// 随机到这些端口，导致 Node fetch('/json/list') 报 bad port；fixture HTTP 与调试端口都显式选规则外的空闲端口。
const BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000,
  6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function isSafePort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535 && !BAD_PORTS.has(port);
}

async function findSafePort() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    if (isSafePort(port)) return port;
  }
  throw new Error('找不到避开 fetch/WebSocket 坏端口规则的本地空闲端口');
}

async function listenSafe(server) {
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    if (isSafePort(port)) return port;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error('fixture HTTP 服务找不到安全端口');
}

async function startBrowserFixture(chromePath) {
  const richSource = await fs.readFile(new URL('../../lib/loop/client/rich-markdown.js', import.meta.url), 'utf8');
  let server = null;
  let chrome = null;
  let ws = null;
  let profileDir = null;
  let seq = 0;
  const pending = new Map();
  const eventWaiters = new Map();
  const cleanup = async () => {
    try { if (ws && ws.readyState <= 1) ws.close(); } catch { /* ignore */ }
    try {
      if (chrome && chrome.exitCode === null) {
        chrome.kill();
        const exited = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(false), BROWSER_CLOSE_TIMEOUT_MS);
          chrome.once('exit', () => { clearTimeout(timer); resolve(true); });
        });
        if (!exited && chrome.pid) {
          if (process.platform === 'win32') {
            await new Promise(resolve => {
              const killer = spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
              const timer = setTimeout(resolve, BROWSER_CLOSE_TIMEOUT_MS);
              killer.once('exit', () => { clearTimeout(timer); resolve(); });
              killer.once('error', () => { clearTimeout(timer); resolve(); });
            });
          } else {
            try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
          }
        }
      }
    } catch { /* ignore */ }
    try {
      if (server) {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(() => resolve()));
      }
    } catch { /* ignore */ }
    try { if (profileDir) await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch { /* 临时目录清理失败不掩盖测试结果 */ }
  };
  try {
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (pathname === '/rich-markdown.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(richSource);
        return;
      }
      if (pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(FIXTURE_HTML);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    const port = await listenSafe(server);
    profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notes-table-fixture-'));
    const debugPort = await findSafePort();
    let stderr = '';
    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-extensions', '--disable-default-apps', '--disable-breakpad', '--mute-audio',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profileDir}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const browserWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Chrome 启动超时（${BROWSER_START_TIMEOUT_MS}ms）：` + stderr.slice(-800))), BROWSER_START_TIMEOUT_MS);
      const onData = chunk => {
        stderr += chunk.toString();
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (match) { clearTimeout(timer); chrome.stderr.off('data', onData); resolve(match[1]); }
      };
      chrome.stderr.on('data', onData);
      chrome.once('error', error => { clearTimeout(timer); reject(new Error('无法启动 Chrome：' + error.message)); });
      chrome.once('exit', code => { clearTimeout(timer); reject(new Error('Chrome 提前退出（' + code + '）：' + stderr.slice(-800))); });
    });
    const browserPort = new URL(browserWsUrl).port;
    if (browserPort !== String(debugPort)) throw new Error(`Chrome DevTools 端口与预期不一致：${browserPort} != ${debugPort}`);
    const targetsResponse = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(CDP_CALL_TIMEOUT_MS) });
    if (!targetsResponse.ok) throw new Error('读取 Chrome page targets 失败：HTTP ' + targetsResponse.status);
    const targets = await targetsResponse.json();
    const target = targets.find(entry => entry.type === 'page');
    if (!target) throw new Error('没有找到 Chrome page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`连接 Chrome DevTools WebSocket 超时（${BROWSER_WS_TIMEOUT_MS}ms）`)), BROWSER_WS_TIMEOUT_MS);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连接 Chrome DevTools WebSocket 失败')); }, { once: true });
    });
    ws.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.id && pending.has(message.id)) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error('CDP ' + message.error.message));
        else waiter.resolve(message.result);
        return;
      }
      if (message.method && eventWaiters.has(message.method)) {
        const waiters = eventWaiters.get(message.method);
        eventWaiters.delete(message.method);
        for (const resolve of waiters) resolve(message.params);
      }
    });
    ws.addEventListener('close', () => {
      for (const waiter of pending.values()) waiter.reject(new Error('Chrome DevTools WebSocket 已关闭'));
      pending.clear();
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} 超时（${CDP_CALL_TIMEOUT_MS}ms）`));
      }, CDP_CALL_TIMEOUT_MS);
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try { ws.send(JSON.stringify({ id, method, params })); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
    const waitForEvent = (method, timeoutMs = CDP_CALL_TIMEOUT_MS) => new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { if (settled) return; settled = true; reject(new Error(`等待 ${method} 超时（${timeoutMs}ms）`)); }, timeoutMs);
      const list = eventWaiters.get(method) || [];
      list.push(params => { if (settled) return; settled = true; clearTimeout(timer); resolve(params); });
      eventWaiters.set(method, list);
    });
    await send('Page.enable');
    await send('Runtime.enable');
    const loaded = waitForEvent('Page.loadEventFired');
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await loaded;
    const evaluate = async expression => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (response.exceptionDetails) {
        const detail = (response.exceptionDetails.exception && response.exceptionDetails.exception.description) || response.exceptionDetails.text;
        throw new Error('页面脚本异常：' + detail);
      }
      return response.result ? response.result.value : undefined;
    };
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = await evaluate('window.ready === true');
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!ready) throw new Error('浏览器 fixture 未就绪');
    const click = async selector => {
      const point = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
      if (!point || !point.w || !point.h) throw new Error('找不到可点击的 ' + selector);
      const x = Math.round(point.x);
      const y = Math.round(point.y);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const type = async text => { await send('Input.insertText', { text }); };
    return { evaluate, send, click, type, close: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function withBrowserFixture(t, run) {
  const chromePath = await findChromeExecutable();
  if (!chromePath) { t.skip('未找到 Chrome / Edge，跳过真实浏览器 fixture'); return; }
  let fixture = null;
  let startupError = null;
  // 只重试 fixture 的预启动阶段（HTTP/Chrome/WS/首个页面加载）；业务断言都在 run() 内，失败绝不重试。
  for (let attempt = 1; attempt <= FIXTURE_START_ATTEMPTS && !fixture; attempt++) {
    try {
      fixture = await startBrowserFixture(chromePath);
    } catch (error) {
      startupError = error;
      if (attempt < FIXTURE_START_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 150 * attempt));
    }
  }
  if (!fixture) {
    throw new Error(`浏览器 fixture 启动失败（已尝试 ${FIXTURE_START_ATTEMPTS} 次）：${startupError && startupError.message}`, { cause: startupError });
  }
  try { await run(fixture); } finally { await fixture.close(); }
}

test('测试基础设施：fixture 选用的调试/HTTP 端口避开 fetch/WebSocket 坏端口规则', async () => {
  for (const bad of [6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) {
    assert.equal(isSafePort(bad), false, bad + ' 应被判为 fetch/WebSocket 坏端口');
  }
  const picked = [];
  for (let i = 0; i < 16; i += 1) picked.push(await findSafePort());
  assert.equal(picked.every(isSafePort), true, 'findSafePort 只能返回规则外端口：' + picked.join(','));
});

test('笔记编辑器：空表与行列按钮通过引擎命令派发，rich-markdown 空表函数只作为历史模块保留', async () => {
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const start = notes.indexOf("case 'table':");
  const end = start >= 0 ? notes.indexOf("case 'row-add':", start) : -1;
  assert.ok(start >= 0 && end > start, "applyToolbar 仍应保留 case 'table' 分支");
  const tableCase = notes.slice(start, end);
  assert.match(tableCase, /engine\.command\('table'\)/, '表格按钮应派发引擎的 table 命令');
  assert.match(tableCase, /return ok;/, '表格分支应返回命令结果，供插入菜单在失败时归还键盘焦点');
  assert.doesNotMatch(tableCase, /列 1|列 2|单元格|<table>/, '不应再写死占位文本或表格模板');
  assert.match(notes, /data-insert-trigger/, '工具栏的「插入」菜单触发按钮需要保留');
  for (const [action, key] of [['table', 'note.insert.table'], ['link', 'note.insert.link'], ['codeblock', 'note.insert.codeblock'], ['hr', 'note.insert.hr'], ['quote', 'note.insert.quote']]) {
    assert.ok(notes.includes(`action: '${action}', label: '${key}'`), `插入菜单必须保留「${key}」项`);
    assert.doesNotMatch(notes, new RegExp(`btn\\(loopT\\('${key}'`), `「${key}」不应再作为外层独立按钮重复出现`);
  }
  assert.doesNotMatch(notes, /insertEmptyTableAtCaret/, 'NotesView 不再调用旧的 contentEditable 空表补丁');
  const rich = await import('../../lib/loop/client/rich-markdown.js');
  assert.equal(typeof rich.insertEmptyTableAtCaret, 'function', 'rich-markdown 历史空表函数仍可被旧模块测试直接使用');
});

test('真实浏览器：点「表格」插入 2×2 空表，首格可直接输入，表后可继续写并保存为 Markdown', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    await page.evaluate("window.reset('')");
    await page.click('#editor p');
    await page.click('#insert-table');
    const inserted = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(inserted.lastInsert, { inserted: true, reason: '' }, '点工具栏「表格」应成功插入');
    assert.equal(inserted.tableCount, 1, '应只插入一张表');
    assert.equal(inserted.nestedTableCount, 0, '不应产生嵌套表格');
    assert.deepEqual(inserted.tables, [[
      { section: 'THEAD', cells: [{ tag: 'TH', text: '' }, { tag: 'TH', text: '' }] },
      { section: 'TBODY', cells: [{ tag: 'TD', text: '' }, { tag: 'TD', text: '' }] },
    ]], '应插入 2×2 空表：一行两个表头格 + 一行两个正文格，所有单元格为空');
    assert.deepEqual(inserted.cellTexts, ['', '', '', ''], '不得预填「列 1 / 列 2 / 单元格」等任何文本');
    assert.deepEqual(inserted.cellHtmls, ['<br>', '<br>', '<br>', '<br>'], '空单元格只用 <br> 占位保住行高/光标，不是任何可见文本');
    assert.doesNotMatch(inserted.html, /列 1|列 2|单元格/, 'DOM 里不能残留旧模板文字');
    assert.equal(inserted.anchorTag, 'TH', '插入后光标应直接落在首格');
    assert.equal(inserted.anchorCellIndex, 0, '光标应在第 1 个单元格');
    assert.equal(inserted.activeId, 'editor', '插入后编辑区应保持焦点');
    assert.equal(inserted.trailingTag, 'P', '表后应保留一段可继续写的段落');
    assert.equal(inserted.trailingEditable, true, '表后的段落应可编辑');
    assert.equal(inserted.md, '|  |  |\n| --- | --- |\n|  |  |', '空表应保存为合法 Markdown，空格不预填文字');
    assert.doesNotMatch(inserted.md, /br|列 1|列 2|单元格/i, '<br> 占位符和旧模板文字都不能进入 Markdown');

    await page.type('甲');
    const typed = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(typed.cellTexts, ['甲', '', '', ''], '首格应可直接键入，文字进入第 1 格');
    assert.equal(typed.anchorTag, 'TH');
    assert.equal(typed.md, '| 甲 |  |\n| --- | --- |\n|  |  |', '首格键入应写入第一列表头并序列化为 Markdown');

    await page.click('#editor table + p');
    await page.type('表后继续');
    const continued = await page.evaluate('window.snapshotEditor()');
    assert.equal(continued.trailingText, '表后继续', '表后的段落应可继续输入');
    assert.equal(continued.md, '| 甲 |  |\n| --- | --- |\n|  |  |\n\n表后继续', '表格与表后正文应一起保存为 Markdown');
    assert.deepEqual(continued.cellTexts, ['甲', '', '', ''], '表后输入不能改变表格内容');
  });
});

test('真实浏览器：空表 Markdown 重开后空格仍可编辑，<br> 不会被序列化成正文', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    await page.evaluate("window.reset('')");
    await page.click('#editor p');
    await page.click('#insert-table');
    await page.type('甲');
    const saved = await page.evaluate('window.draft');
    assert.equal(saved, '| 甲 |  |\n| --- | --- |\n|  |  |');

    // 模拟保存后重开：不留 DOM，仅用刚保存的 Markdown 重新播种。
    const reopened = await page.evaluate(`(() => { window.reset(${JSON.stringify(saved)}); return window.snapshotEditor(); })()`);
    assert.equal(reopened.tableCount, 1);
    assert.deepEqual(reopened.cellTexts, ['甲', '', '', ''], '重开后原有文字保留，空格仍为空');
    assert.deepEqual(reopened.cellHtmls, ['甲', '<br>', '<br>', '<br>'], '重开后空格带 <br> 占位，可点入并显示光标');
    assert.equal(reopened.md, saved, '重开不应改写 Markdown');

    await page.click('#editor th:nth-child(2)');
    await page.type('乙');
    let snap = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(snap.cellTexts, ['甲', '乙', '', ''], '重开后空表头格可点入并输入');
    assert.equal(snap.md, '| 甲 | 乙 |\n| --- | --- |\n|  |  |');

    await page.click('#editor tbody td:nth-child(1)');
    await page.type('丙');
    snap = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(snap.cellTexts, ['甲', '乙', '丙', ''], '重开后空正文格可点入并输入');
    assert.equal(snap.md, '| 甲 | 乙 |\n| --- | --- |\n| 丙 |  |');

    // 浏览器常用 <br> 占位空单元格；序列化必须当空内容/换行处理，不能把 "br" 或 "<br>" 写成文字。
    const br = await page.evaluate(`(() => {
      const ed = document.getElementById('editor');
      ed.innerHTML = '<table><thead><tr><th><br></th><th>列二<br></th></tr></thead><tbody><tr><td><br></td><td>x<br>y</td></tr></tbody></table>';
      window.syncDraft();
      return { html: ed.innerHTML, md: window.draft };
    })()`);
    assert.equal(br.md, '|  | 列二 |\n| --- | --- |\n|  | x y |');
    assert.doesNotMatch(br.md, /br/i, '<br> 占位符不能被序列化为正文文字');
    assert.doesNotMatch(br.md, /&lt;|&gt;/, '不能把尖括号转义文本写进 Markdown');
  });
});

test('真实浏览器：选中已有正文后点「表格」不删除所选文字，表格插在选区结束处', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    await page.evaluate("window.reset('前文后')");
    const selected = await page.evaluate(`(() => { const ok = window.selectInText('前文后', 1, 2); return { ok, selectionText: window.getSelection().toString(), html: document.getElementById('editor').innerHTML }; })()`);
    assert.equal(selected.ok, true);
    assert.equal(selected.selectionText, '文', '前置条件：应选中「文」');

    await page.click('#insert-table');
    const snap = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(snap.lastInsert, { inserted: true, reason: '' });
    assert.equal(snap.tableCount, 1);
    assert.equal(snap.nestedTableCount, 0);
    assert.deepEqual(snap.cellTexts, ['', '', '', '']);
    assert.equal(snap.anchorCellIndex, 0, '插表后光标在首格');
    assert.equal(snap.md, '前文\n\n|  |  |\n| --- | --- |\n|  |  |\n\n后', '所选「文」不能被替换或删除；表格应插在选区结束处，保留前文与后文');
    assert.equal((snap.md.match(/文/g) || []).length, 1, '原文中的「文」恰应保留一次');
    assert.match(snap.html, /前文/);
    assert.match(snap.html, /后/);
  });
});

test('真实浏览器：光标在表格内或选区跨表格时点「表格」被安全阻止，不产生嵌套表格', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    const existing = '| 甲 | 乙 |\n| --- | --- |\n| 丙 | 丁 |';
    const before = await page.evaluate(`(() => { window.reset(${JSON.stringify(existing)}); const ok = window.placeCaretInText('丙', 1); return { ...window.snapshotEditor(), caretPlaced: ok }; })()`);
    assert.equal(before.caretPlaced, true);
    assert.equal(before.tableCount, 1);
    assert.equal(before.selectionText, '', '前置条件：光标收拢在已有表格单元格内');

    await page.click('#insert-table');
    const blocked = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(blocked.lastInsert, { inserted: false, reason: 'inside-table' }, '表内插表应被安全阻止并返回未插入');
    assert.equal(blocked.tableCount, 1, '不能多出第二张表');
    assert.equal(blocked.nestedTableCount, 0, '不能产生嵌套表格');
    assert.equal(blocked.html, before.html, '被阻止时 DOM 原样保留');
    assert.equal(blocked.md, existing, '被阻止时 Markdown 原样保留');
    assert.deepEqual(blocked.cellTexts, ['甲', '乙', '丙', '丁'], '已有单元格文字不能丢失');
    assert.equal(blocked.selectionText, '', '原光标/选区应保留');

    const spanningMd = '前\n\n| 甲 | 乙 |\n| --- | --- |\n| 丙 | 丁 |\n\n后';
    const beforeSpan = await page.evaluate(`(() => { window.reset(${JSON.stringify(spanningMd)}); const ok = window.selectBetween('前', '后'); return { ...window.snapshotEditor(), selected: ok }; })()`);
    assert.equal(beforeSpan.selected, true);
    assert.ok(beforeSpan.selectionText.includes('甲') && beforeSpan.selectionText.includes('后'), '前置条件：选区跨过整张表');
    await page.click('#insert-table');
    const spanBlocked = await page.evaluate('window.snapshotEditor()');
    assert.deepEqual(spanBlocked.lastInsert, { inserted: false, reason: 'inside-table' }, '跨表选区也应被安全阻止');
    assert.equal(spanBlocked.tableCount, 1);
    assert.equal(spanBlocked.nestedTableCount, 0);
    assert.equal(spanBlocked.html, beforeSpan.html, '跨表选区被阻止时 DOM 原样保留');
    assert.equal(spanBlocked.md, spanningMd, '跨表选区被阻止时 Markdown 原样保留');
    assert.equal(spanBlocked.selectionText, beforeSpan.selectionText, '被阻止时不应清空/改动选区');
  });
});

test('真实浏览器：列表项或代码块内点「表格」被安全阻止，不产生会丢失表格的改写', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    const cases = [
      ['无序列表', '- 第一项\n- 第二项', '第二项'],
      ['有序列表', '1. 第一项\n2. 第二项', '第一项'],
      ['待办列表', '- [ ] 待办一\n- [x] 待办二', '待办一'],
      ['代码块', '```\nconst a = 1;\n```', 'const a = 1;'],
    ];
    for (const [label, markdown, caretText] of cases) {
      const before = await page.evaluate(`(() => { window.reset(${JSON.stringify(markdown)}); const ok = window.placeCaretInText(${JSON.stringify(caretText)}, 1); return { ...window.snapshotEditor(), caretPlaced: ok }; })()`);
      assert.equal(before.caretPlaced, true, label + '：应能把光标放进内容里');
      assert.equal(before.tableCount, 0, label + '：初始不应有表格');
      await page.click('#insert-table');
      const after = await page.evaluate('window.snapshotEditor()');
      assert.deepEqual(after.lastInsert, { inserted: false, reason: 'unsafe-container' }, label + '：应安全阻止并返回未插入');
      assert.equal(after.tableCount, 0, label + '：不能插入表格');
      assert.equal(after.nestedTableCount, 0);
      assert.equal(after.html, before.html, label + '：被阻止时 DOM 原文不能变化');
      assert.equal(after.md, before.md, label + '：被阻止时 Markdown 原文不能变化');
      assert.equal(after.md, markdown, label + '：列表/代码块的 Markdown 不能被改写或丢失');
    }
  });
});

test('真实浏览器：插空表仍走浏览器原生撤销/重做栈，撤销后草稿 Markdown 同步回退', { timeout: 120000 }, async t => {
  await withBrowserFixture(t, async page => {
    await page.evaluate("window.reset('')");
    await page.click('#editor p');
    await page.click('#insert-table');
    const inserted = await page.evaluate('window.snapshotEditor()');
    assert.equal(inserted.tableCount, 1);
    assert.equal(inserted.md, '|  |  |\n| --- | --- |\n|  |  |');

    const undone = await page.evaluate(`(() => { const ed = document.getElementById('editor'); ed.focus(); const ok = document.execCommand('undo'); window.syncDraft(); return { ok, ...window.snapshotEditor() }; })()`);
    assert.equal(undone.ok, true, '浏览器原生 undo 应可用');
    assert.equal(undone.tableCount, 0, '原生撤销应整步撤回表格插入');
    assert.equal(undone.md, '', '撤销后草稿 Markdown 也应回到空');
    assert.ok(undone.events.includes('historyUndo'), '应通过浏览器原生 historyUndo 输入事件回写草稿');

    const redone = await page.evaluate(`(() => { const ed = document.getElementById('editor'); ed.focus(); const ok = document.execCommand('redo'); window.syncDraft(); return { ok, ...window.snapshotEditor() }; })()`);
    assert.equal(redone.ok, true, '浏览器原生 redo 应可用');
    assert.equal(redone.tableCount, 1, '原生重做应恢复空表');
    assert.equal(redone.nestedTableCount, 0);
    assert.equal(redone.md, '|  |  |\n| --- | --- |\n|  |  |');
    assert.deepEqual(redone.cellTexts, ['', '', '', ''], '重做恢复的仍是空表');
  });
});
