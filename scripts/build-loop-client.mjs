#!/usr/bin/env node
/**
 * Build the hand-written 学习助手 DeepStudy client into one self-registering plugin bundle.
 * No framework is bundled: the host exposes React through the module loader.
 * The pinned vanilla Tiptap notes-editor vendor (see scripts/build-notes-vendor.mjs)
 * is built by esbuild and embedded as `NoteEditorVendor` inside the same factory scope.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNotesVendor, mergeClientNotices } from './build-notes-vendor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageName = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name;
const src = path.join(root, 'lib', 'loop', 'client');
const out = path.join(root, 'dist', 'client.js');
// 第三方通知单独成文件：LICENSE 只保留本项目自己的 MIT 条款。
const noticesOut = path.join(root, 'dist', 'client-notices.txt');
// notes-fidelity.js must be in the factory scope before notes.js consumes it.
const parts = ['locale-strings.js', 'runtime.js', 'design.js', 'brands.js', 'memory.js', 'graph-layout.js', 'start-kickoff.js', 'unit-summary.js', 'today.js', 'panorama.js', 'practice.js', 'calendar.js', 'favorites.js', 'knowledge.js', 'guided-review.js', 'review.js', 'lesson-images.js', 'courses.js', 'markdown-tools.js', 'rich-markdown.js', 'notes-fidelity.js', 'note-formula.js', 'notes.js', 'desk-notes.js', 'desk-chat.js', 'desk.js', 'app.js', 'zone.js', 'study-modes.js', 'study-areas.js'];
// CSS 里的 UTF-8 BOM 会落在 @font-face 之后，被 CSS 解析器当成非法 token，
// 让紧随其后的 .loop-root 规则整条失效（自定义属性全部丢失）。统一剥掉。
const readCss = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const css = readCss(path.join(src, 'style.css'));
const zoneCss = readCss(path.join(src, 'zone.css'));
const studyModesCss = readCss(path.join(src, 'study-modes.css'));
const studyAreasCss = readCss(path.join(src, 'study-areas.css'));
const deskCss = ['desk-layout.css', 'desk.css', 'desk-chat.css', 'desk-notes.css', 'study-polish.css', 'library-polish.css', 'note-tools.css', 'note-formula.css', 'pickers.css', 'settings.css', 'reading.css', 'memory-settings.css'].map(name => readCss(path.join(src,name))).join('\n');

const fontFile = path.join(root, 'assets', 'fonts', 'loop-display.woff2');
if (!fs.existsSync(fontFile)) {
  throw new Error('Missing display font. Run: python scripts/build-loop-font.py');
}
const fontBase64 = fs.readFileSync(fontFile).toString('base64');
const fontFace = '@font-face{font-family:"LoopDisplay";src:url(data:font/woff2;base64,' + fontBase64 + ') format("woff2");font-display:block;font-style:oblique;font-weight:400;}\n';
// 品牌徽标（紫色双翼）内嵌成数据 URI：运行时不依赖本地文件路径，也不用远程图片。
const brandFile = path.join(root, 'assets', 'brand', 'deepstudy-mark.png');
if (!fs.existsSync(brandFile)) {
  throw new Error('Missing brand mark. Run: python scripts/build-brand-assets.py');
}
const brandMark = 'data:image/png;base64,' + fs.readFileSync(brandFile).toString('base64');
let js = '';
for (const name of parts) {
  const file = path.join(src, name);
  if (!fs.existsSync(file)) throw new Error(`Missing client source: ${name}`);
  // graph-layout.js / notes-fidelity.js / markdown-tools.js / rich-markdown.js share
  // ESM export lines with `node --test`; inside the factory they must be stripped.
  // Also strip bare `export ` prefixes from declarations should a part start using them.
  const code = fs.readFileSync(file, 'utf8')
    .replace(/^export\s*\{[^}]*\};[ \t]*$/gm, '/* export stripped for bundle */')
    .replace(/^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm, '');
  js += `\n/* ── ${name} ── */\n` + code + '\n';
}
// 手写客户端只做「去空白 + 等价语法收紧」，不改标识符：发布包因此更小，
// 但函数名与类名仍可在产物里检索（诊断与用例都依赖这一点）。
const esbuild = await import('esbuild');
const jsSourceBytes = Buffer.byteLength(js);
js = (await esbuild.transform(js, {
  loader: 'js', minifyWhitespace: true, minifySyntax: true,
  target: ['chrome124'], charset: 'utf8', legalComments: 'none',
})).code;
// Vanilla Tiptap vendor: built from lib/loop/client/editor/vendor-entry.js by esbuild.
// It is a self-contained CJS module; the wrapper only gives it module/exports and the
// host `require` (React is never bundled). Nothing is attached to window.
const vendor = await buildNotesVendor({ root });
const releaseName = JSON.parse(fs.readFileSync(path.join(root,'locale','zh.json'),'utf8')).meta.title;
if (!releaseName || releaseName !== JSON.parse(fs.readFileSync(path.join(root,'locale','en.json'),'utf8')).meta.title) {
  throw new Error('DeepStudy release name must match across package locales');
}
const mathSource = fs.readFileSync(path.join(root,'lib/katex/katex.min.js'),'utf8');
// KaTeX 的代码与 CSS 是 MIT、字体是 SIL OFL 1.1：两份许可各自独立，分别随包分发，
// 不合并进 LICENSE，也不相互替代。
const mathLicense = fs.readFileSync(path.join(root,'lib','katex','LICENSE'),'utf8').trim();
const vendorBlock = [
  '/* KaTeX 0.18.7 '+mathLicense+' */',
  'let mathEngine; function lessonKatex(){ if(mathEngine) return mathEngine; const module={exports:{}}; const exports=module.exports;',
  mathSource,
  'return mathEngine=module.exports;}',
  '      // ── 笔记编辑器 vendor：Tiptap 3.35.3（vanilla，esbuild CJS 内嵌；不含 React） ──',
  '      // 只在第一次真正打开笔记编辑器时才初始化：首屏不必为它付出执行与按需编译的成本。',
  '      let __noteEditorVendor = null;',
  '      function loopNoteEditorVendor() {',
  '        if (__noteEditorVendor) return __noteEditorVendor;',
  '        const module = { exports: {} };',
  '        const exports = module.exports;',
  '        (function (module, exports, require) {',
  vendor.code,
  '        })(module, exports, require);',
  '        return __noteEditorVendor = module.exports;',
  '      }',
].join('\n');
// 样式同样压缩：注释与空白不参与运行时，选择器与类名保持原样。
const cssJoined = [fontFace + css, zoneCss, studyModesCss, studyAreasCss, deskCss].join('\n');
const cssSourceBytes = Buffer.byteLength(cssJoined);
const loopCss = (await esbuild.transform(cssJoined, {
  loader: 'css', minify: true, target: ['chrome124'], charset: 'utf8',
})).code;
const bundle = [
  '// 学习助手 DeepStudy — generated by scripts/build-loop-client.mjs. Edit lib/loop/client/* instead.',
  '(function () {',
  "  'use strict';",
  "  var loader = window.__ModuleLoader__;",
  "  if (!loader || typeof loader.load !== 'function') throw new Error('学习助手：找不到 DSH 客户端模块加载器');",
  "  loader.load({",
  `    id: ${JSON.stringify(packageName)},`,
  '    factory(require) {',
  "      const React = require('react');",
  "      const ReactDOM = require('react-dom/client');",
  vendorBlock,
  `      const LOOP_CSS = ${JSON.stringify(loopCss)};`,
  `      const LOOP_BRAND_MARK = ${JSON.stringify(brandMark)};`,
  `      const LOOP_RELEASE_NAME = ${JSON.stringify(releaseName)};`,
  js,
  '      return {',
  "        inject: ['slots', 'layout'],",
  '        apply(ctx) {',
  '          const mounted = mountLoop(ctx, {',
  '            openSession: sessionId => {',
  '              try {',
  '                const api = ctx.uiWorkspace;',
  '                if (api && typeof api.openSession === \'function\') { api.openSession(sessionId); return true; }',
  '              } catch { /* 由调用方提示去左侧会话列表打开 */ }',
  '              return false;',
  '            },',
  '          });',
  '          const cleanups = [];',
  '          // The host owns the left panel selection; we contribute its row and body.',
  "          ctx.slots.inject('main', () => {",
  '            const dispose = ctx.slots.register({',
  "              name: 'main', key: 'deepstudy', children: { 'deepstudy.desk.session': { kind: 'single', scope: 'session' } },",
  '            }, mounted.Root);',
  "            if (typeof dispose === 'function') cleanups.push(dispose);",
  '            return dispose;',
  '          });',
  '          // 左侧栏顶部导航：「学习看板」与 插件 / 自动化任务 / 代码评审 / 记忆系统 并列，',
  '          // 点击后由宿主把主区切到学习看板（id 与 main key 相同才会被侧栏认作对应面板）。',
  '          // order 32 排在记忆系统（31）之后、「更多」之前。',
  '          try {',
  "            ctx.slots.inject('sidebar.panellist', () => {",
  "              const icon = props => h(StudyBoardIcon, { size: props && typeof props.size === 'number' ? props.size : 18 });",
  '              // label 是注册那一刻求值的字符串，宿主按读到的文本渲染，语言再变也不会自己更新。',
  '              // 所以订阅字典变更：语言一换就注销旧行、用新文案重新登记（与老阅读端同一套做法）。',
  '              let label = null;',
  '              let dispose = null;',
  '              const syncLabel = () => {',
  "                const next = loopT('app.title');",
  '                if (next === label) return;',
  "                if (typeof dispose === 'function') { try { dispose(); } catch { /* 旧行已经移除 */ } }",
  '                label = next;',
  "                dispose = ctx.slots.register({ name: 'sidebar.panellist', id: 'deepstudy', order: 32, label: next }, icon);",
  '              };',
  '              syncLabel();',
  '              const offLocale = subscribeLoopLocale(syncLabel);',
  "              const cleanup = () => { offLocale(); if (typeof dispose === 'function') { try { dispose(); } catch { /* 已移除 */ } } };",
  '              cleanups.push(cleanup);',
  '              return cleanup;',
  '            });',
  '          } catch (error) {',
  "            console.warn('学习助手：学习看板的侧栏入口没有接通，学习区仍可使用。', error);",
  '          }',
  '          // 左侧栏「学习区」：工作区标题旁的入口、侧栏学习导航，以及随主面板切换的模式。',
  '          try {',
  '            const disposeDesk = mountDesk(ctx);',
  "            if (typeof disposeDesk === 'function') cleanups.push(disposeDesk);",
  "          } catch (error) { console.warn('DeepStudy: study sidebar unavailable', error); }",
  '          // 宿主没有布局服务时只放弃这一处入口，主面板照常工作。',
  '          try {',
  '            const disposeSidebar = mountStudySidebar(ctx);',
  "            if (typeof disposeSidebar === 'function') cleanups.push(disposeSidebar);",
  '          } catch (error) {',
  "            console.warn('学习助手：左侧学习区没有接通，主面板仍可使用。', error);",
  '          }',
  '          // 学习模式选择器：学习区对话输入框左侧（conversation.input.left）。普通对话不显示。',
  '          try {',
  '            const disposeModes = mountStudyModes(ctx);',
  "            if (typeof disposeModes === 'function') cleanups.push(disposeModes);",
  '          } catch (error) {',
  "            console.warn('学习助手：学习模式选择器没有接通，对话仍可使用。', error);",
  '          }',
  '          // 学习区入口：hero 芯片「选择学习区」、学习区菜单与学习区新建会话。普通工作区不受影响。',
  '          try {',
  '            const disposeAreas = mountStudyAreas(ctx);',
  "            if (typeof disposeAreas === 'function') cleanups.push(disposeAreas);",
  '          } catch (error) {',
  "            console.warn('学习助手：学习区入口没有接通，其余功能不受影响。', error);",
  '          }',
  '          return () => {',
  "            for (const dispose of cleanups.reverse()) { try { dispose(); } catch { /* already removed */ } }",
  "            const style = document.getElementById('loop-client-style'); if (style) style.remove();",
  '            delete document.documentElement.dataset.loopThemeHost;',
  '          };',
  '        },',
  '      };',
  '    },',
  '  });',
  '})();',
  '',
].join('\n');
fs.mkdirSync(path.dirname(out), { recursive: true });
// Notices: keep the previous client-notices.txt verbatim (not re-verified) and
// replace/append only the independent notes-editor vendor section generated from
// the exact packages esbuild actually bundled.
const previousNotices = fs.existsSync(noticesOut) ? fs.readFileSync(noticesOut, 'utf8') : '';
const nextNotices = mergeClientNotices(previousNotices, vendor.packages);
fs.writeFileSync(out, bundle, 'utf8');
fs.writeFileSync(noticesOut, nextNotices, 'utf8');
process.stdout.write(`built ${path.relative(root, out)} · ${Buffer.byteLength(bundle)} bytes (js ${jsSourceBytes}→${Buffer.byteLength(js)}, css ${cssSourceBytes}→${Buffer.byteLength(loopCss)}, notes vendor: ${vendor.bytes} bytes, ${vendor.packages.length} packages, exports: ${vendor.exportNames.join(', ')})\n`);
process.stdout.write(`updated ${path.relative(root, noticesOut)} · ${Buffer.byteLength(nextNotices)} bytes\n`);
