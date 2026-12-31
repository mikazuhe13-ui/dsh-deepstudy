/** 数学节点只存原始定界符和 TeX。渲染器由外层注入，探针和剪贴板不依赖视觉 DOM。 */
import { Node } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { AllSelection, Plugin, TextSelection } from '@tiptap/pm/state';
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history';

const MAX_TEX = 2048;
const pairs = { '$': '$', '$$': '$$', '\\(': '\\)', '\\[': '\\]' };

function escaped(text, offset) {
  let start = offset;
  while (start > 0 && text[start - 1] === '\\') start--;
  return (offset - start) % 2 === 1;
}

/** 只检查给定起点；块级/行内代码由上层 Markdown 词法器或纯文本扫描器跳过。 */
export function matchNoteFormula(src, offset = 0) {
  if (typeof src !== 'string' || offset < 0 || !Number.isInteger(offset)) return null;
  const c = src[offset];
  if (c !== '$' && c !== '\\') return null;
  if (escaped(src, offset) || (c === '$' && src[offset - 1] === '$')) return null;
  const open = c === '$' && src[offset + 1] !== '$' ? '$' : src.slice(offset, offset + 2);
  const close = pairs[open];
  if (!close) return null;
  const display = open === '$$' || open === '\\[';
  const from = offset + open.length;
  for (let i = from; i < src.length && i <= from + MAX_TEX; i++) {
    if (!display && (src[i] === '\n' || src[i] === '\r')) return null;
    if (src.startsWith(close, i)) {
      const tex = src.slice(from, i);
      if (!tex.trim() || (display && /\n[ \t]*\n/.test(tex.replace(/\r\n?/g, '\n')))) return null;
      const end = i + close.length;
      if (open === '$' && (/^\s|\s$/.test(tex) || /^[+-]?[\d,.]+[，。；：、;:!?！？–—-]*$/.test(tex) || /[\d$]/.test(src[end] || ''))) return null;
      return { raw: src.slice(offset, end), tex, display };
    }
    if (src[i] === '$') return null; // 不接受嵌套/错误闭合的未转义美元符。
    if (src[i] === '\\' && /[\\$]/.test(src[i + 1] || '')) i++;
  }
  return null;
}

// 粘贴保持纯文本语义；只抽取明确公式，不将剪贴板当作 HTML 或整篇 Markdown 解析。
function* formulasIn(text, protectCode = false) {
  for (let i = 0; i < text.length;) {
    if (text.startsWith('\\\\', i)) { i += 2; continue; }
    if (text[i] === '`' || text.startsWith('~~~', i)) {
      let end = i + 1;
      while (text[end] === text[i]) end++;
      const close = text.indexOf(text.slice(i, end), end);
      if (close < 0) return;
      const after = close + (end - i);
      if (protectCode) {
        const code = text.slice(end, close);
        if (!code.includes('\n') && /\$[^$]+\$|\\[[(]/.test(code)) yield { index: i, code, after };
      }
      i = after;
      continue;
    }
    const match = matchNoteFormula(text, i);
    if (match) { yield { index: i, match }; i += match.raw.length; }
    else i++;
  }
}

// Enter 先走正常分段，只有完整闭合时才合并同一容器内的纯文本段落。
// 不劫持未闭合公式之后的 Enter，也不跨列表项、表格单元格或代码块取文。
function closeDisplayLines(state, $from) {
  const closer = $from.parent.textContent;
  if (closer !== '$$' && closer !== '\\]') return null;
  const opener = closer === '$$' ? '$$' : '\\[';
  const parent = $from.node(-1);
  let start = $from.start(), length = 0;
  const lines = [];
  for (let i = $from.index(-1) - 1; i >= 0; i--) {
    const block = parent.child(i);
    if (block.type.name !== 'paragraph' || block.childCount > 1 || (block.firstChild && (!block.firstChild.isText || block.firstChild.marks.length))) return null;
    start -= block.nodeSize;
    const text = block.textContent;
    if (text === opener) {
      const raw = [opener, ...lines.reverse(), closer].join('\n');
      const attrs = matchNoteFormula(raw);
      if (!attrs || attrs.raw !== raw) return null;
      return state.tr.replaceWith(start, $from.pos, state.schema.nodes.formula.create(attrs));
    }
    length += text.length + 1;
    if (length > MAX_TEX) return null;
    lines.push(text);
  }
  return null;
}

const codeMark = marks => marks.some(mark => mark.type.spec.code || mark.type.name === 'code');
function insideTable($pos) {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === 'table') return true;
  return false;
}

export function pasteNoteFormulas(view, text) {
  const { state } = view;
  const { $from } = state.selection;
  const marks = state.storedMarks || $from.marks();
  if (!state.schema.nodes.formula || $from.parent.type.spec.code || codeMark(marks) || !/[$\\]/.test(text)) return false;
  // 只有新的剪贴板输入在解析前归一化；原稿的字节校验不可在这里放宽。
  text = text.replace(/\r\n?/g, '\n');
  const inlineOnly = insideTable($from);
  const literal = [state.schema.marks.code.create()];
  const paragraphs = [];
  let parts = [], cursor = 0;
  const addText = value => {
    // Markdown 单换行是段内换行。按空行分段，避免额外生成空段及 &nbsp;。
    const lines = value.split('\n\n');
    lines.forEach((line, index) => {
      if (index) { paragraphs.push(state.schema.nodes.paragraph.create(null, parts)); parts = []; }
      if (line) parts.push(state.schema.text(line, marks));
    });
  };
  for (const { index, match, code, after } of formulasIn(text, true)) {
    addText(text.slice(cursor, index));
    // 如果仅把反引号当普通文字，序列化会转义它们，重开时内部 $code$ 就成了公式。
    if (code) {
      parts.push(state.schema.text(code, literal));
      cursor = after;
      continue;
    }
    if (inlineOnly && match.display) {
      // 不让表格把公式内部换行静默改为 <br>，保留可读的原文示例。
      match.raw.split('\n').forEach((line, i) => {
        if (i) parts.push(state.schema.nodes.hardBreak.create());
        if (line) parts.push(state.schema.text(line, literal));
      });
    } else parts.push(state.schema.nodes.formula.create(match, null, marks));
    cursor = index + match.raw.length;
  }
  if (!cursor) return false;
  addText(text.slice(cursor));
  paragraphs.push(state.schema.nodes.paragraph.create(null, parts));
  const tr = state.tr.replaceSelection(Slice.maxOpen(Fragment.fromArray(paragraphs)));
  view.dispatch(closeHistory(tr).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
  return true;
}

// 只转换刚刚在光标前闭合的表达式，不在重新聚焦、撤销或格式调整时重扫旧稿。
function convertAtCursor(state) {
  const { $from, empty, from } = state.selection;
  const left = $from.nodeBefore;
  if (!empty || !left?.isText || $from.parent.type.spec.code || codeMark(left.marks) || !/[$)\]]$/.test(left.text)) return null;
  const inlineOnly = insideTable($from);
  if (!inlineOnly && $from.parent.type.name === 'paragraph' && $from.parent.childCount === 1 && !left.marks.length && $from.end() === from) {
    const display = closeDisplayLines(state, $from);
    if (display) return display;
  }
  for (const { index, match } of formulasIn(left.text)) {
    if (index + match.raw.length !== left.text.length) continue;
    if (match.raw[0] === '$' && !match.display && /^[$\d]/.test($from.nodeAfter?.text || '')) return null;
    const node = inlineOnly && match.display ? state.schema.text(match.raw, [state.schema.marks.code.create()])
      : state.schema.nodes.formula.create(match, null, left.marks);
    return state.tr.replaceWith(from - match.raw.length, from, node);
  }
  return null;
}

// 公式后继续输入数字或相邻美元符会让原定界符被当作金额。仅检查改动两侧，
// 连同原交易换成无歧义的斜杠定界符；不改加载的原稿，也不额外制造撤销步骤。
function convertFormulaEdits(transactions, old, state) {
  if (!transactions.some(tr => tr.docChanged) || transactions.some(isHistoryTransaction)) return null;
  const conversion = transactions.some(tr => tr.getMeta('paste')) ? null : convertAtCursor(state);
  const tr = conversion || state.tr;
  const start = old.doc.content.findDiffStart(tr.doc.content);
  if (start == null) return conversion;
  const end = old.doc.content.findDiffEnd(tr.doc.content).b;
  tr.doc.nodesBetween(Math.max(start - 1, 0), Math.min(end + 1, tr.doc.content.size), (node, pos, parent, index) => {
    if (node.type.name !== 'formula' || !node.attrs.raw.startsWith('$')) return;
    const next = parent.maybeChild(index + 1), prev = parent.maybeChild(index - 1);
    const before = prev?.attrs.raw || prev?.text || '', after = next?.attrs.raw || next?.text || '';
    if (!before.endsWith('$') && !after.startsWith('$') && (node.attrs.display || !/^\d/.test(after))) return;
    const marker = node.attrs.display ? '\\[' : '\\(';
    const raw = marker + node.attrs.tex + pairs[marker];
    if (matchNoteFormula(raw)?.raw === raw) tr.setNodeMarkup(pos, undefined, { ...node.attrs, raw });
  });
  return tr.docChanged ? tr : null;
}

export const NoteFormula = Node.create({
  name: 'formula', group: 'inline', inline: true, atom: true, selectable: true,
  addAttributes() { return { tex: { default: '' }, raw: { default: '' }, display: { default: false } }; },
  markdownTokenizer: {
    name: 'formula', level: 'inline',
    start: src => src.search(/\$|\\[[(]/),
    tokenize(src, tokens) {
      if (src[0] === '$' && tokens.at(-1)?.raw?.endsWith('$')) return undefined;
      const attrs = matchNoteFormula(src);
      return attrs ? { type: 'formula', raw: attrs.raw, attrs } : undefined;
    },
  },
  parseMarkdown: token => ({ type: 'formula', attrs: token.attrs }),
  renderMarkdown: node => node.attrs.raw,
  renderText: ({ node }) => node.attrs.raw,
  renderHTML: ({ node }) => ['span', { 'data-raw': node.attrs.raw }, node.attrs.raw],
  addProseMirrorPlugins() { return [new Plugin({ appendTransaction: convertFormulaEdits })]; },
  addNodeView() {
    const { renderFormula, open } = this.options;
    return ({ editor, node, getPos }) => {
      const { raw, tex, display } = node.attrs;
      const dom = document.createElement('span');
      dom.className = 'loop-note-formula';
      dom.dataset.display = String(display); dom.dataset.raw = raw; dom.dataset.tex = tex;
      dom.setAttribute('role', 'math'); dom.setAttribute('aria-label', tex);
      dom.contentEditable = 'false';
      try {
        if (renderFormula?.(tex, display, dom) !== true) dom.textContent = raw;
      } catch { dom.textContent = raw; }
      const edit = event => {
        if (!editor.isEditable || !open) return;
        const from = getPos();
        if (typeof from !== 'number' || editor.state.doc.nodeAt(from) !== node) return;
        event.preventDefault(); event.stopPropagation();
        open(editor, { from, to: from + node.nodeSize, node });
      };
      dom.addEventListener('dblclick', edit);
      return { dom, destroy() { dom.removeEventListener('dblclick', edit); } };
    };
  },
});

function targetFor(state) {
  let selection = state.selection;
  if (selection instanceof AllSelection && state.doc.childCount === 1 && state.doc.firstChild.isTextblock) {
    selection = TextSelection.create(state.doc, 1, state.doc.content.size - 1);
  }
  const { from, to, $from, $to, node } = selection;
  if (node?.type.name === 'formula') return { from, to, node };
  if (!(selection instanceof TextSelection) || !$from.sameParent($to) || $from.parent.type.spec.code || to - from > MAX_TEX) return null;
  if (codeMark(state.storedMarks || $from.marks())) return null;
  if (from !== to && !state.doc.slice(from, to).content.content.every(n => n.isText && !codeMark(n.marks))) return null;
  return { from, to, node: null };
}

export const canInsertFormula = state => !!targetFor(state);
let serial = 0;

/** 面板只拿一次性标记；文档引用、真实范围和原始定界符留在当前引擎，不能由调用方指定。 */
export function formulaSession(onHostAction) {
  let pending;
  function open(editor, target = targetFor(editor.state)) {
    if (!target || !editor.isEditable || typeof onHostAction !== 'function') return false;
    const { node, from, to } = target;
    const doc = editor.state.doc;
    const token = 'formula-' + (++serial);
    const initial = node ? node.attrs : { raw: '', display: false, tex: doc.textBetween(from, to) };
    const inlineOnly = insideTable(doc.resolve(from));
    pending = { doc, token, from, to, node, inlineOnly };
    try { if (onHostAction('formula', { ...initial, token, inlineOnly }) === true) return true; } catch { /* 未打开不留替换授权 */ }
    pending = null;
    return false;
  }
  function apply(editor, arg) {
    const { state } = editor;
    if (!pending || pending.doc !== state.doc || arg?.token !== pending.token || !editor.isEditable) return false;
    const { tex, display } = arg;
    if (typeof tex !== 'string' || typeof display !== 'boolean' || !tex.trim() || tex.length > MAX_TEX) return false;
    const { node, from, to, inlineOnly } = pending;
    if (inlineOnly && (/[\r\n]/.test(tex) || (display && !node?.attrs.display))) return false;
    const slash = node?.attrs.raw.startsWith('\\');
    const next = state.doc.resolve(to).nodeAfter;
    const previous = state.doc.resolve(from).nodeBefore;
    const markers = display ? (slash ? ['\\[', '$$'] : ['$$', '\\[']) : (slash ? ['\\(', '$'] : ['$', '\\(']);
    for (const marker of markers) {
      if (marker === '$' && /^\d/.test(next?.text || '')) continue;
      if (marker[0] === '$' && ((previous?.attrs.raw || previous?.text)?.endsWith('$') || (next?.attrs.raw || next?.text)?.startsWith('$'))) continue;
      const raw = marker + tex + pairs[marker];
      const attrs = matchNoteFormula(raw);
      if (!attrs || attrs.raw !== raw || attrs.tex !== tex) continue;
      const formula = state.schema.nodes.formula.create(attrs, null, node?.marks || state.doc.resolve(from).marks());
      const tr = state.tr.replaceWith(from, to, formula);
      tr.setSelection(TextSelection.create(tr.doc, from + formula.nodeSize));
      pending = null;
      editor.view.dispatch(closeHistory(tr).scrollIntoView());
      return true;
    }
    return false;
  }
  return { open, apply };
}
