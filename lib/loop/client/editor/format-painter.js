import { Extension, isActive } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';

const painterKey = new PluginKey('noteFormatPainter');
const styles = ['bold', 'italic', 'underline', 'highlight', 'strike', 'code'];
const isStyle = mark => styles.includes(mark.type.name);

// 按实际文本切片处理，不能跨过公式、图、硬换行，也不能把矩形选区当作整段连续文字。
function eachText(selection, visit) {
  for (const { $from, $to } of selection.ranges) {
    $from.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
      if (node.isAtom && !node.isText) return false;
      if (!node.isText || parent.type.spec.code) return;
      visit(node.marks, Math.max(pos, $from.pos), Math.min(pos + node.nodeSize, $to.pos), parent.type);
    });
  }
}

// null 是没有可吸取的文字，[] 是可复制的普通正文样式。混合选区取第一段文字的样式。
function sample(state) {
  const { empty, $from } = state.selection;
  if (empty) {
    if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
    return (state.storedMarks || $from.marks()).filter(isStyle);
  }
  let first = null;
  eachText(state.selection, marks => { if (!first) first = marks.filter(isStyle); });
  return first;
}

export function noteFormatState(state) {
  const enabled = Boolean(state && painterKey.get(state)?.spec.isEditable());
  const active = {};
  for (const name of [...styles, 'link']) active[name] = Boolean(state && isActive(state, name));
  for (const [action, name] of Object.entries({ ul: 'bulletList', ol: 'orderedList', task: 'taskList',
    quote: 'blockquote', codeblock: 'codeBlock', heading: 'heading', table: 'table' })) {
    active[action] = Boolean(state && isActive(state, name));
  }
  for (let level = 1; level <= 6; level++) active['h' + level] = active.heading && isActive(state, 'heading', { level });
  const source = enabled ? sample(state) : null;
  let canClear = Boolean(source?.length);
  if (enabled && !canClear && !state.selection.empty) eachText(state.selection, marks => { if (marks.some(isStyle)) canClear = true; });
  return { painter: enabled ? painterKey.getState(state)?.mode || '' : '', canPaint: source !== null, canClear, active };
}

function applyStyles(view, source, keepPainter, selection = view.state.selection) {
  const { state } = view;
  const tr = state.tr;
  let target = false;
  if (selection.empty) {
    const marks = state.storedMarks || state.selection.$from.marks();
    if (!marks.some(isStyle)) return false;
    tr.setStoredMarks(marks.filter(mark => !isStyle(mark)));
  } else {
    if (!selection.eq(state.selection)) tr.setSelection(selection);
    eachText(selection, (marks, from, to, parent) => {
      // 行内代码会排斥链接；冲突时保留目标片段，不让 addMark 隐式删除链接。
      const protectedMarks = marks.filter(mark => !isStyle(mark));
      if (source.some(style => !parent.allowsMarkType(style.type) || protectedMarks.some(mark =>
        style.type.excludes(mark.type) || mark.type.excludes(style.type)))) return;
      target = true;
      for (const mark of marks) if (isStyle(mark) && !mark.isInSet(source)) tr.removeMark(from, to, mark);
      for (const mark of source) if (!mark.isInSet(marks)) tr.addMark(from, to, mark);
    });
    if (!target) return false;
  }
  if (!keepPainter && painterKey.getState(state)) tr.setMeta(painterKey, null);
  if (!tr.docChanged && !tr.storedMarksSet && tr.getMeta(painterKey) === undefined) return false;
  view.dispatch(closeHistory(tr));
  return true;
}

export function runNoteFormat(editor, action, arg) {
  if (!editor || editor.isDestroyed || !editor.isEditable || !painterKey.get(editor.state)) return false;
  const { state, view } = editor;
  if (action === 'clear-format') return applyStyles(view, [], false);
  if (action !== 'painter') return false;
  const current = painterKey.getState(state);
  if (arg === 'cancel') {
    if (!current) return false;
    view.dispatch(state.tr.setMeta(painterKey, null));
    return true;
  }
  if (arg !== 'once' && arg !== 'locked') return false;
  const marks = current?.marks || sample(state);
  if (!marks) return false;
  view.dispatch(state.tr.setMeta(painterKey, { mode: arg, marks }));
  return true;
}

// Chrome 可在下一帧之后才发 selectionchange。只在编辑器自己的文本选区内读取已释放的
// 两个端点；单元格、全选等结构化选区继续使用编辑器的 ranges，绝不猜测另一份选区。
function releasedSelection(view) {
  const { selection, doc } = view.state;
  if (!(selection instanceof TextSelection)) return selection;
  const dom = view.dom.ownerDocument.getSelection();
  if (!dom || dom.isCollapsed || !view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return null;
  const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset);
  const head = view.posAtDOM(dom.focusNode, dom.focusOffset);
  if (anchor === selection.anchor && head === selection.head) return selection;
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
}

export const NoteFormatPainter = Extension.create({
  name: 'noteFormatPainter',
  addProseMirrorPlugins() {
    const editor = this.editor;
    let frame = 0, start = null, mouseDoc = null;
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      if (mouseDoc) mouseDoc.removeEventListener('mouseup', finish, true);
      mouseDoc = null; frame = 0; start = null;
    };
    // 浏览器先结束原生选区，再让编辑器同步 DOM 选区。不能对每个 selectionUpdate 刷一遍。
    function finish() {
      const before = start;
      stop();
      if (!before) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (editor.isDestroyed || !editor.isEditable || !editor.view.hasFocus()) return;
        const state = editor.state;
        const brush = painterKey.getState(state);
        if (!brush || before.$from.doc !== state.doc) return;
        const selection = releasedSelection(editor.view);
        if (!selection || selection.empty || selection.eq(before)) return;
        applyStyles(editor.view, brush.marks, brush.mode === 'locked', selection);
      });
    }
    return [new Plugin({
      key: painterKey,
      isEditable: () => editor.isEditable,
      state: {
        init: () => null,
        apply: (tr, current) => tr.getMeta(painterKey) === undefined ? current : tr.getMeta(painterKey),
      },
      props: {
        handleDOMEvents: {
          mousedown(view, event) {
            if (event.button !== 0 || !view.editable || !painterKey.getState(view.state)) return false;
            stop(); start = view.state.selection;
            mouseDoc = view.dom.ownerDocument;
            mouseDoc.addEventListener('mouseup', finish, true);
            return false;
          },
          keydown(view, event) {
            if (event.isComposing || !view.editable) return false;
            const brush = painterKey.getState(view.state);
            const mod = event.ctrlKey || event.metaKey;
            if (event.key === 'Escape' && brush) runNoteFormat(editor, 'painter', 'cancel');
            else if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') {
              if (!event.repeat) runNoteFormat(editor, 'painter', brush ? 'cancel' : 'once');
            } else if (mod && event.altKey && !event.shiftKey && (event.key === '\\' || event.code === 'Backslash')) {
              if (!event.repeat) runNoteFormat(editor, 'clear-format');
            } else {
              if (brush && !start && (event.key === 'Shift' || event.shiftKey || (mod && event.key.toLowerCase() === 'a'))) {
                start = view.state.selection;
              }
              return false;
            }
            event.preventDefault();
            return true;
          },
          keyup(view, event) {
            if (!mouseDoc && start && (event.key === 'Shift' || !event.shiftKey)) finish();
            return false;
          },
          blur() { stop(); return false; },
        },
      },
      view: () => ({
        update(view) {
          if (!painterKey.getState(view.state)) stop();
          else if (!view.editable) view.dispatch(view.state.tr.setMeta(painterKey, null));
        },
        destroy: stop,
      }),
    })];
  },
});
