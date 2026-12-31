/**
 * 查找与替换：`Ctrl/⌘+F`（或工具栏「查找」）唤出浮层，高亮全部命中，Enter/Shift+Enter
 * 逐个跳转，支持区分大小写、替换当前与全部替换。
 *
 * 约束（与 Markdown 唯一真相一致）：
 *  - 高亮是 ProseMirror Decoration，只改视图、不改 doc：打开查找、输入查询、跳转都
 *    不触发 onChange，也不写任何标记进 Markdown。
 *  - 替换是一次真实事务；全部替换把所有命中倒序写进**同一个**事务并用 closeHistory
 *    封口，一次 undo 即完整还原，不会吞掉紧邻的键入。
 *  - 替换文本按纯文本插入，特殊字符由序列化器照常转义，结果仍是严格定点。
 *  - 面板挂在各自编辑区、文档节点之外（独立引擎回退到 body），不参与序列化；只读时
 *    查找/跳转/大小写仍可用，替换按钮禁用。
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { closeHistory } from '@tiptap/pm/history';
import { noteEditorT } from './i18n.js';

const PLUGIN_KEY = new PluginKey('noteFindReplace');
const findBars = new WeakMap();
const INITIAL = Object.freeze({
  open: false,
  query: '',
  replacement: '',
  matchCase: false,
  index: 0,
});

/** 工具栏/脚本可派发的查找动作名。 */
export const NOTE_FIND_ACTIONS = Object.freeze([
  'find', 'find-close', 'find-next', 'find-prev', 'find-replace', 'find-replace-all',
]);

/** 当前查找状态（未打开时返回空的常量对象）。 */
export function noteFindState(state) {
  if (!state) return INITIAL;
  const pluginState = PLUGIN_KEY.getState(state);
  return pluginState || INITIAL;
}

/** 浮层是否正打开；编辑器级快捷键（如 Escape 退出表格）据此让位。 */
export function noteFindOpen(state) {
  return Boolean(noteFindState(state).open);
}

/**
 * 扫描当前文档的全部命中（按文档顺序）。只扫文本节点，因此永远不会跨块/跨单元格；
 * 代码块与表格单元格里的文字同样可查。
 * @returns {{ from: number, to: number, text: string }[]}
 */
export function collectFindMatches(doc, query, matchCase) {
  const raw = String(query == null ? '' : query);
  if (!doc || !raw) return [];
  const needle = matchCase ? raw : raw.toLowerCase();
  if (!needle) return [];
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const haystack = matchCase ? node.text : node.text.toLowerCase();
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      matches.push({
        from: pos + index,
        to: pos + index + raw.length,
        text: node.text.slice(index, index + raw.length),
      });
      // 命中长度至少前进 1，查询为空串时已在上面提前返回。
      index = haystack.indexOf(needle, index + Math.max(1, needle.length));
    }
  });
  return matches;
}

function matchesOf(view) {
  const find = noteFindState(view.state);
  return collectFindMatches(view.state.doc, find.query, find.matchCase);
}

function normalizeIndex(index, count) {
  if (!count) return 0;
  return ((index % count) + count) % count;
}

function decorate(doc, find) {
  if (!find.open || !find.query) return null;
  const matches = collectFindMatches(doc, find.query, find.matchCase);
  if (!matches.length) return null;
  const active = normalizeIndex(find.index, matches.length);
  return DecorationSet.create(doc, matches.map((match, index) => Decoration.inline(match.from, match.to, {
    class: 'loop-note-find-hit' + (index === active ? ' is-active' : ''),
  })));
}

function selectMatch(view, match) {
  return TextSelection.create(view.state.doc, match.from, match.to);
}

function dispatchFind(view, meta) {
  if (!view || view.isDestroyed) return false;
  try {
    view.dispatch(view.state.tr.setMeta(PLUGIN_KEY, meta));
    return true;
  } catch {
    return false;
  }
}

/** 打开浮层（输入框由视图聚焦）。 */
export function openFindBar(view) {
  return dispatchFind(view, { open: true });
}

/** 关闭浮层；焦点原本在浮层里时交还编辑器。 */
export function closeFindBar(view) {
  if (!view || view.isDestroyed) return false;
  const bar = findBars.get(view);
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const inside = Boolean(bar && active && typeof bar.contains === 'function' && bar.contains(active));
  const ok = dispatchFind(view, { open: false });
  if (ok && inside) {
    try { view.focus(); } catch { /* 聚焦失败不影响关闭 */ }
  }
  return ok;
}

/** 改查询：重置到首个命中并滚进视野（只产生选区事务，不改文档）。 */
export function setFindQuery(view, value) {
  if (!view || view.isDestroyed) return false;
  const query = String(value == null ? '' : value);
  const find = noteFindState(view.state);
  const matches = collectFindMatches(view.state.doc, query, find.matchCase);
  try {
    const tr = view.state.tr.setMeta(PLUGIN_KEY, { query, index: 0 });
    if (matches.length) tr.setSelection(selectMatch(view, matches[0])).scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** 切换区分大小写：按新口径重新落到首个命中。 */
export function setFindMatchCase(view, matchCase) {
  if (!view || view.isDestroyed) return false;
  const find = noteFindState(view.state);
  const next = Boolean(matchCase);
  const matches = collectFindMatches(view.state.doc, find.query, next);
  try {
    const tr = view.state.tr.setMeta(PLUGIN_KEY, { matchCase: next, index: 0 });
    if (matches.length) tr.setSelection(selectMatch(view, matches[0])).scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** 下一个/上一个命中（循环）；只改选区，不改文档。 */
export function stepFindMatch(view, direction) {
  if (!view || view.isDestroyed) return false;
  const find = noteFindState(view.state);
  const matches = matchesOf(view);
  if (!matches.length) return false;
  const current = normalizeIndex(find.index, matches.length);
  const step = direction < 0 ? -1 : 1;
  const next = normalizeIndex(current + step, matches.length);
  try {
    const tr = view.state.tr
      .setMeta(PLUGIN_KEY, { index: next })
      .setSelection(selectMatch(view, matches[next]))
      .scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** 替换当前命中；替换后光标落到新文本之后，命中表按新文档重算。 */
export function replaceCurrentMatch(view) {
  if (!view || view.isDestroyed || view.editable === false) return false;
  const find = noteFindState(view.state);
  const matches = matchesOf(view);
  if (!matches.length) return false;
  const index = normalizeIndex(find.index, matches.length);
  const target = matches[index];
  try {
    const tr = view.state.tr.insertText(find.replacement, target.from, target.to);
    closeHistory(tr);
    tr.setMeta(PLUGIN_KEY, { index });
    const caret = Math.min(target.from + find.replacement.length, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)).scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** 全部替换：单个事务 + closeHistory，一次 undo 完整还原。 */
export function replaceAllMatches(view) {
  if (!view || view.isDestroyed || view.editable === false) return false;
  const find = noteFindState(view.state);
  const matches = matchesOf(view);
  if (!matches.length) return false;
  try {
    const tr = view.state.tr;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      tr.insertText(find.replacement, matches[i].from, matches[i].to);
    }
    closeHistory(tr);
    tr.setMeta(PLUGIN_KEY, { index: 0 });
    tr.scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** 统一入口：把 action 名映射到上面的视图操作。 */
export function runFindAction(view, action) {
  switch (action) {
    case 'find': return openFindBar(view);
    case 'find-close': return closeFindBar(view);
    case 'find-next': return stepFindMatch(view, 1);
    case 'find-prev': return stepFindMatch(view, -1);
    case 'find-replace': return replaceCurrentMatch(view);
    case 'find-replace-all': return replaceAllMatches(view);
    default: return false;
  }
}

class FindBarView {
  constructor(view) {
    this.view = view;
    this.el = null;
    this.queryInput = null;
    this.countEl = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.caseBtn = null;
    this.replaceInput = null;
    this.replaceBtn = null;
    this.replaceAllBtn = null;
  }

  ensureEl() {
    if (this.el || typeof document === 'undefined') return this.el;
    const bar = document.createElement('div');
    bar.className = 'loop-note-find';
    bar.setAttribute('data-find-bar', 'true');
    bar.setAttribute('role', 'search');
    bar.setAttribute('aria-label', noteEditorT('note.editor.find.barAria'));
    bar.hidden = true;

    const query = document.createElement('input');
    query.type = 'search';
    query.className = 'loop-note-find-query';
    query.setAttribute('data-find-input', 'true');
    query.setAttribute('aria-label', noteEditorT('note.editor.find.queryAria'));
    query.setAttribute('placeholder', noteEditorT('note.editor.find.queryPh'));
    query.addEventListener('input', () => setFindQuery(this.view, query.value));
    query.addEventListener('keydown', event => this.onKeyDown(event, 'query'));

    const count = document.createElement('span');
    count.className = 'loop-note-find-count';
    count.setAttribute('data-find-count', 'true');
    count.setAttribute('role', 'status');
    count.setAttribute('aria-live', 'polite');
    count.textContent = '0/0';

    const button = (label, attr, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'loop-note-find-btn';
      btn.setAttribute(attr, 'true');
      btn.setAttribute('aria-label', title);
      btn.title = title;
      btn.textContent = label;
      // 点按钮不抢焦点：搜索框（或编辑器）里的光标保持不动。
      btn.addEventListener('mousedown', event => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
      });
      return btn;
    };

    const prev = button('↑', 'data-find-prev', noteEditorT('note.editor.find.prev'));
    const next = button('↓', 'data-find-next', noteEditorT('note.editor.find.next'));
    const caseBtn = button('Aa', 'data-find-case', noteEditorT('note.editor.find.matchCase'));
    caseBtn.setAttribute('aria-pressed', 'false');
    const close = button('×', 'data-find-close', noteEditorT('note.editor.find.close'));

    const replace = document.createElement('input');
    replace.type = 'text';
    replace.className = 'loop-note-find-replace-input';
    replace.setAttribute('data-find-replace', 'true');
    replace.setAttribute('aria-label', noteEditorT('note.editor.find.replaceAria'));
    replace.setAttribute('placeholder', noteEditorT('note.editor.find.replacePh'));
    replace.addEventListener('input', () => dispatchFind(this.view, { replacement: replace.value }));
    replace.addEventListener('keydown', event => this.onKeyDown(event, 'replace'));

    const replaceBtn = button(noteEditorT('note.editor.find.replace'), 'data-find-replace-one', noteEditorT('note.editor.find.replaceOneAria'));
    const replaceAllBtn = button(noteEditorT('note.editor.find.replaceAll'), 'data-find-replace-all', noteEditorT('note.editor.find.replaceAllAria'));

    prev.addEventListener('click', () => stepFindMatch(this.view, -1));
    next.addEventListener('click', () => stepFindMatch(this.view, 1));
    caseBtn.addEventListener('click', () => {
      const find = noteFindState(this.view.state);
      setFindMatchCase(this.view, !find.matchCase);
    });
    close.addEventListener('click', () => closeFindBar(this.view));
    replaceBtn.addEventListener('click', () => replaceCurrentMatch(this.view));
    replaceAllBtn.addEventListener('click', () => replaceAllMatches(this.view));

    bar.appendChild(query);
    bar.appendChild(count);
    bar.appendChild(prev);
    bar.appendChild(next);
    bar.appendChild(caseBtn);
    bar.appendChild(replace);
    bar.appendChild(replaceBtn);
    bar.appendChild(replaceAllBtn);
    bar.appendChild(close);
    const host = this.view.dom.closest('.loop-note-rich-wrap');
    if (host) host.prepend(bar); else document.body.appendChild(bar);
    findBars.set(this.view, bar);

    this.el = bar;
    this.queryInput = query;
    this.countEl = count;
    this.prevBtn = prev;
    this.nextBtn = next;
    this.caseBtn = caseBtn;
    this.replaceInput = replace;
    this.replaceBtn = replaceBtn;
    this.replaceAllBtn = replaceAllBtn;
    return bar;
  }

  onKeyDown(event, source) {
    if (!event) return;
    const key = String(event.key || '');
    if (event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey && key.toLowerCase() === 'f') {
      // 已经在查找框里再按 Ctrl/⌘+F：留在浮层并全选查询词，不弹浏览器查找条。
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (this.queryInput) {
        try { this.queryInput.focus({ preventScroll: true }); this.queryInput.select(); } catch { /* ignore */ }
      }
      return;
    }
    if (key === 'Escape') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      closeFindBar(this.view);
      return;
    }
    if (key !== 'Enter') return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (source === 'replace') {
      replaceCurrentMatch(this.view);
      return;
    }
    stepFindMatch(this.view, event.shiftKey ? -1 : 1);
  }

  focusQuery() {
    const input = this.queryInput;
    if (!input || typeof input.focus !== 'function') return;
    try {
      input.focus({ preventScroll: true });
      input.select();
    } catch {
      try { input.focus(); } catch { /* ignore */ }
    }
  }

  update(view) {
    const find = noteFindState(view.state);
    if (!find.open || view.isDestroyed) {
      this.hide();
      return;
    }
    const el = this.ensureEl();
    if (!el) return;
    const wasHidden = el.hidden;
    el.hidden = false;

    const matches = collectFindMatches(view.state.doc, find.query, find.matchCase);
    const count = matches.length;
    const index = normalizeIndex(find.index, count);
    if (this.queryInput && this.queryInput.value !== find.query) this.queryInput.value = find.query;
    if (this.replaceInput && this.replaceInput.value !== find.replacement) this.replaceInput.value = find.replacement;
    if (this.countEl) this.countEl.textContent = count ? `${index + 1}/${count}` : '0/0';
    const editable = view.editable !== false;
    if (this.replaceInput) this.replaceInput.disabled = !editable;
    if (this.replaceBtn) this.replaceBtn.disabled = !editable || !count;
    if (this.replaceAllBtn) this.replaceAllBtn.disabled = !editable || !count;
    if (this.prevBtn) this.prevBtn.disabled = !count;
    if (this.nextBtn) this.nextBtn.disabled = !count;
    if (this.caseBtn) {
      this.caseBtn.setAttribute('aria-pressed', find.matchCase ? 'true' : 'false');
      if (find.matchCase) this.caseBtn.classList.add('is-active');
      else this.caseBtn.classList.remove('is-active');
    }
    if (wasHidden) this.focusQuery();
  }

  hide() {
    if (this.el) this.el.hidden = true;
  }

  destroy() {
    findBars.delete(this.view);
    if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
    this.el = null;
    this.queryInput = null;
    this.countEl = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.caseBtn = null;
    this.replaceInput = null;
    this.replaceBtn = null;
    this.replaceAllBtn = null;
  }
}

export const NoteFindReplace = Extension.create({
  name: 'noteFindReplace',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: PLUGIN_KEY,
        state: {
          init: () => ({ ...INITIAL }),
          apply(tr, value) {
            const meta = tr.getMeta(PLUGIN_KEY);
            if (!meta) return value;
            return { ...value, ...meta };
          },
        },
        props: {
          decorations(state) {
            return decorate(state.doc, PLUGIN_KEY.getState(state) || INITIAL);
          },
        },
        view: view => new FindBarView(view),
      }),
    ];
  },
});
