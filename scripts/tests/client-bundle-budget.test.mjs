/* DeepStudy · 发布包首屏预算
   ────────────────────────────────────────────────────────────────────────────────
   发布包是宿主一次性加载的单个 JS：每多 100 KB，首屏就多一次解析与编译。
   这里把「体积上限」和「重资源必须懒加载」钉成用例，避免改着改着悄悄变重。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const file = new URL('../../dist/client.js', import.meta.url);
const client = fs.readFileSync(file, 'utf8');
const bytes = Buffer.byteLength(client);

test('发布包体积在首屏预算内', () => {
  assert.ok(bytes <= 2500000, `dist/client.js 已达 ${bytes} 字节，超过 2.5 MB 预算`);
});

test('编辑器 vendor 与数学引擎都是懒初始化：首屏不为未用到的能力付费', () => {
  // vendor 只在第一次打开笔记编辑器时执行；顶层不再有立刻执行的 IIFE。
  assert.match(client, /function loopNoteEditorVendor\(\)/);
  assert.match(client, /if \(__noteEditorVendor\) return __noteEditorVendor;/);
  assert.doesNotMatch(client, /const NoteEditorVendor\s*=\s*\(function/);
  // KaTeX 同样延后：首屏只解析，不执行。
  assert.match(client, /let mathEngine; function lessonKatex\(\)/);
  // 两处调用点都走懒入口，不直接读全局。
  const notes = fs.readFileSync(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const courses = fs.readFileSync(new URL('../../lib/loop/client/courses.js', import.meta.url), 'utf8');
  assert.match(notes, /typeof loopNoteEditorVendor === 'function'\) return loopNoteEditorVendor\(\)/);
  assert.match(courses, /typeof loopNoteEditorVendor === 'function' \? loopNoteEditorVendor\(\)/);
});

test('样式与脚本都已压缩：没有成段注释与缩进残留', () => {
  assert.ok(!client.includes('/* ── '), '发布包不应带上逐文件的注释横幅');
  assert.doesNotMatch(client, /@font-face\s+\{/, 'CSS 应被压缩（@font-face 与 { 之间不留空格）');
  const css = /const LOOP_CSS = ("(?:[^"\\]|\\.)*")/.exec(client);
  assert.ok(css, '发布包应内联 LOOP_CSS');
  assert.ok(Buffer.byteLength(JSON.parse(css[1])) <= 430000, `内联 CSS 已达 ${Buffer.byteLength(JSON.parse(css[1]))} 字节`);
});
