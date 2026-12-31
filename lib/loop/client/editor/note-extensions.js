/**
 * 粘贴与键鼠安全边界：纯文本粘贴、TSV 网格粘贴入口、HTML 仅供取纯文本。
 *
 * ProseMirror 原生的 paste handler 会接受 text/html 并解析成富文本/链接。
 * 本引擎显式限制为 **纯文本粘贴**：
 *  - 表内 + 矩形 TSV → 单事务填充（tsv.js）；
 *  - 其他一切（普通文本、表外 TSV、非矩形 TSV、超限 TSV）→ 用
 *    view.pasteText 走 ProseMirror 原生纯文本粘贴（保留换行分段等行为）；
 *  - 只在没有 text/plain 或需校验数学注释时，用 inert <template> 提取文本；
 *    不插入 HTML、不加载图片/脚本。
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { TextSelection } from '@tiptap/pm/state';
import { getTableContext } from './table-context.js';
import { analyzeTsv, applyTsvToSelection } from './tsv.js';
import { matchNoteFormula, pasteNoteFormulas } from './formula.js';

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
  'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
  'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

// Ignore optional mrow wrappers but not structure: x^2 must not validate as x2.
function mathShape(node) {
  if (node.nodeType === 3) return node.nodeValue.replace(/\s/g, '');
  const body = Array.from(node.childNodes, mathShape).join('');
  return node.localName === 'mrow' ? body : `<${node.localName}>${body}</${node.localName}>`;
}

function verifiedMath(math, render) {
  const sem = math.firstElementChild;
  if (!render || math.childElementCount !== 1 || sem?.localName !== 'semantics' || sem.childElementCount !== 2) return null;
  const [body, annotation] = sem.children;
  if (!annotation.matches('annotation[encoding="application/x-tex" i]') || annotation.childElementCount || !body.textContent.trim()) return null;
  const tex = annotation.textContent;
  const display = math.getAttribute('display') === 'block' || !!math.closest('.katex-display');
  const raw = display ? '\\[' + tex + '\\]' : '\\(' + tex + '\\)';
  if (matchNoteFormula(raw)?.raw !== raw || /<\/?[a-z][^>]*>|(^|[^\\])%/i.test(tex)) return null;
  // Use the editor's trusted, bounded KaTeX renderer, never clipboard HTML.
  const check = document.createElement('span');
  if (!render(tex, display, check)) return null;
  const actual = check.querySelector('math > semantics')?.firstElementChild;
  return actual && mathShape(actual) === mathShape(body) ? raw : null;
}

// Match the whole selection in DOM order, preserving the host's exact prose.
// Some browsers copy both KaTeX layers; never replace a substring by value.
function alignMath(plain, parts, tail, both) {
  let at = 0, last = 0, out = '';
  const skip = () => { while (at < plain.length && /[\s\u200b]/.test(plain[at])) at++; };
  const read = (text, formula = false) => {
    for (const ch of text) {
      if (/[\s\u200b]/.test(ch)) continue;
      skip();
      if (at >= plain.length) return false;
      const got = String.fromCodePoint(plain.codePointAt(at));
      if (got !== ch && (!formula || got.normalize('NFKC') !== ch.normalize('NFKC'))) return false;
      at += got.length;
    }
    return true;
  };
  for (const { prefix, visible, duplicated, raw } of parts) {
    if (!read(prefix)) return null;
    skip();
    const start = at;
    if (!read(visible, true) || (both && duplicated && !read(visible, true))) return null;
    out += plain.slice(last, start) + raw;
    last = at;
  }
  if (!read(tail)) return null;
  skip();
  return at === plain.length ? out + plain.slice(last) : null;
}

function readHtmlClipboard(html, plain, render) {
  if (typeof html !== 'string' || html === '' || typeof document === 'undefined') return { text: plain };
  try {
    const template = document.createElement('template');
    template.innerHTML = html;
    const root = template.content;
    root.querySelectorAll('script, style, noscript, template, svg, img, picture, video, audio, iframe, object, embed, [hidden], annotation-xml').forEach(node => node.remove());
    const parts = [];
    let remaining = 64;
    let out = '';
    const walk = node => {
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType === 11 || node.nodeType === 9) {
        for (const child of node.childNodes) walk(child);
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.localName === 'annotation' || node.style?.display === 'none' || node.style?.visibility === 'hidden') return;
      const math = node.localName === 'math' ? node : node.matches('.katex') ? node.querySelector('math') : null;
      if (math) {
        const raw = !node.closest('pre,code,kbd,samp') && remaining-- > 0 && verifiedMath(math, render);
        if (raw) {
          const visible = math.firstElementChild.firstElementChild.textContent;
          const alternate = node.querySelector('.katex-html')?.textContent;
          const duplicated = alternate && alternate.replace(/[\s\u200b]/g, '') === visible.replace(/\s/g, '');
          if (/\$\s*$/.test(out) && /^\s*\d/.test(visible)) out += visible;
          else { parts.push({ prefix: out, visible, duplicated, raw }); out = ''; }
        } else {
          math.querySelectorAll('annotation').forEach(el => el.remove());
          out += math.textContent;
        }
        return;
      }
      const tag = node.tagName;
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      const block = BLOCK_TAGS.has(tag);
      if (block && (out || parts.length) && !out.endsWith('\n')) out += '\n';
      for (const child of node.childNodes) walk(child);
      if (block && (out || parts.length) && !out.endsWith('\n')) out += '\n';
    };
    walk(root);
    if (plain && parts.length) return { text: alignMath(plain, parts, out, false) ?? alignMath(plain, parts, out, true) ?? plain };
    const text = plain || (parts.map(p => p.prefix + p.raw).join('') + out)
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+|\n+$/g, '');
    const code = root.querySelector('pre,code');
    return { text, literal: !!code && code.textContent.trim() === text.trim() && out.trim() === text.trim() };
  } catch {
    return { text: plain };
  }
}

export function htmlToPlainText(html) {
  return readHtmlClipboard(html, '', null).text;
}

function readClipboard(event) {
  const data = event?.clipboardData;
  if (!data) return { text: '', html: '' };
  let text = '';
  let html = '';
  try {
    text = data.getData('text/plain') || data.getData('Text') || '';
  } catch {
    text = '';
  }
  try {
    html = data.getData('text/html') || '';
  } catch {
    html = '';
  }
  return { text: typeof text === 'string' ? text : '', html: typeof html === 'string' ? html : '' };
}

/**
 * @param {import('@tiptap/pm/view').EditorView} view
 * @param {ClipboardEvent} event
 * @param {WeakSet<object>} plainEvents
 * @param {Function} [renderFormula]
 * @returns {boolean}
 */
export function handleNotePaste(view, event, plainEvents, renderFormula) {
  if (!view) return false;
  // 只读：不接管、不插入（正常浏览器也不会把 paste 派给不可编辑区域）。
  if (!view.editable) return true;
  // 由本 handler 调用 view.pasteText 触发的嵌套 doPaste：不再拦截，让
  // ProseMirror 用纯文本解析（preferPlain=true）。
  if (plainEvents.has(event)) return false;

  const payload = readClipboard(event);
  let { text, literal } = payload;
  if (payload.html && (!text || (!text.includes('\t') && /application\/x-tex|<(?:pre|code)\b/i.test(payload.html)))) {
    const { $from } = view.state.selection;
    const code = $from.parent.type.spec.code || (view.state.storedMarks || $from.marks()).some(mark => mark.type.spec.code);
    ({ text, literal } = readHtmlClipboard(payload.html, text, code ? null : renderFormula));
  }

  if (text && text.includes('\t')) {
    const ctx = getTableContext(view.state);
    const isTextInTable = ctx.inTable
      && ctx.selectionKind === 'text'
      && view.state.selection instanceof TextSelection;
    if (isTextInTable) {
      const grid = analyzeTsv(text);
      if (grid) {
        const result = applyTsvToSelection(view, grid);
        if (result.ok) return true;
      }
    }
  }

  // 公式仍基于纯文本解析，在分段前保护独立公式内部的换行。
  if (!literal && pasteNoteFormulas(view, text)) return true;
  // 其余一律纯文本：忽略 HTML 结构，交给 ProseMirror 的 plain-text paste 路径。
  plainEvents.add(event);
  try {
    view.pasteText(text, event);
  } catch {
    // 粘贴失败时也不回退到 HTML 解析，直接吞掉，避免把不可信 HTML 插入文档。
  }
  return true;
}

export const NotePaste = Extension.create({
  name: 'notePaste',
  priority: 1000,
  addProseMirrorPlugins() {
    const plainEvents = new WeakSet();
    const render = this.editor.extensionManager.extensions.find(e => e.name === 'formula')?.options.renderFormula;
    return [
      new Plugin({
        key: new PluginKey('notePaste'),
        props: {
          handlePaste(view, event) {
            return handleNotePaste(view, event, plainEvents, render);
          },
        },
      }),
    ];
  },
});
