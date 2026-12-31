/**
 * 文档大纲：按顶层标题（H1–H6）生成可点击的目录浮层，点击把光标送到该标题并滚进视野。
 *
 * 约束：
 *  - 只读 `editor.state.doc` 的顶层 heading 节点，纯视图；不写文档、不触发 onChange。
 *  - 面板挂在各自编辑区、文档节点之外（独立引擎回退到 body），不参与 Markdown 序列化。
 *  - 文档变化才重排列表；纯光标移动只更新“当前所在标题”的高亮。
 *  - 只读（保存中）仍可打开与跳转：大纲是阅读辅助，不是编辑命令。
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { noteEditorT } from './i18n.js';

const PLUGIN_KEY = new PluginKey('noteOutline');
const outlinePanels = new WeakMap();
const INITIAL = Object.freeze({ open: false });

/** 可派发的大纲动作名。 */
export const NOTE_OUTLINE_ACTIONS = Object.freeze(['outline', 'outline-close']);

export function noteOutlineState(state) {
  if (!state) return INITIAL;
  return PLUGIN_KEY.getState(state) || INITIAL;
}

export function noteOutlineOpen(state) {
  return Boolean(noteOutlineState(state).open);
}

/**
 * 扫描顶层标题：`{ pos, size, level, text }`。pos 是标题内容起点（可直接落光标），
 * size 是节点 nodeSize（用于判断“光标是否在这个标题里”）。
 */
export function collectOutline(doc) {
  const items = [];
  if (!doc) return items;
  doc.forEach((node, offset) => {
    if (node.type.name !== 'heading') return;
    const level = Number(node.attrs && node.attrs.level) || 1;
    const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    items.push({
      pos: offset + 1,
      size: node.nodeSize,
      level: Math.min(6, Math.max(1, level)),
      text,
    });
  });
  return items;
}

/** 当前光标/选区落在哪个标题里（没有则 -1）。 */
export function activeOutlineIndex(items, selection) {
  if (!items || !items.length || !selection) return -1;
  const from = selection.from;
  const to = selection.to;
  for (let i = 0; i < items.length; i += 1) {
    const start = items[i].pos - 1;
    const end = start + items[i].size;
    if (from >= start && from <= end && to >= start && to <= end) return i;
  }
  return -1;
}

function dispatchOutline(view, open) {
  if (!view || view.isDestroyed) return false;
  try {
    view.dispatch(view.state.tr.setMeta(PLUGIN_KEY, { open: Boolean(open) }));
    return true;
  } catch {
    return false;
  }
}

export function openOutline(view) {
  return dispatchOutline(view, true);
}

export function closeOutline(view) {
  if (!view || view.isDestroyed) return false;
  const panel = outlinePanels.get(view);
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const inside = Boolean(panel && active && typeof panel.contains === 'function' && panel.contains(active));
  const ok = dispatchOutline(view, false);
  if (ok && inside) {
    try { view.focus(); } catch { /* 聚焦失败不影响关闭 */ }
  }
  return ok;
}

export function toggleOutline(view) {
  if (!view || view.isDestroyed) return false;
  return dispatchOutline(view, !noteOutlineOpen(view.state));
}

/** 跳到某个标题：只产生选区事务并聚焦编辑器。 */
export function gotoOutlineItem(view, index) {
  if (!view || view.isDestroyed) return false;
  const items = collectOutline(view.state.doc);
  const item = items[Number(index)];
  if (!item) return false;
  try {
    const target = Math.max(1, Math.min(item.pos, view.state.doc.content.size));
    const tr = view.state.tr
      .setSelection(TextSelection.near(view.state.doc.resolve(target), 1))
      .scrollIntoView();
    view.dispatch(tr);
    view.focus();
    return true;
  } catch {
    return false;
  }
}

export function runOutlineAction(view, action) {
  switch (action) {
    case 'outline': return toggleOutline(view);
    case 'outline-close': return closeOutline(view);
    default: return false;
  }
}

class OutlineView {
  constructor(view) {
    this.view = view;
    this.el = null;
    this.listEl = null;
    this.emptyEl = null;
    this.lastDoc = null;
  }

  ensureEl() {
    if (this.el || typeof document === 'undefined') return this.el;
    const panel = document.createElement('div');
    panel.className = 'loop-note-outline';
    panel.setAttribute('data-outline-panel', 'true');
    panel.setAttribute('role', 'navigation');
    panel.setAttribute('aria-label', noteEditorT('note.editor.outline.panelAria'));
    panel.hidden = true;

    const head = document.createElement('div');
    head.className = 'loop-note-outline-head';
    const title = document.createElement('span');
    title.className = 'loop-note-outline-title';
    title.textContent = noteEditorT('note.editor.outline.title');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'loop-note-outline-close';
    close.setAttribute('data-outline-close', 'true');
    close.setAttribute('aria-label', noteEditorT('note.editor.outline.closeAria'));
    close.title = noteEditorT('note.editor.outline.closeTitle');
    close.textContent = '×';
    close.addEventListener('mousedown', event => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
    });
    close.addEventListener('click', () => closeOutline(this.view));
    head.appendChild(title);
    head.appendChild(close);

    const list = document.createElement('div');
    list.className = 'loop-note-outline-list';
    list.setAttribute('data-outline-list', 'true');

    const empty = document.createElement('p');
    empty.className = 'loop-note-outline-empty';
    empty.setAttribute('data-outline-empty', 'true');
    empty.textContent = noteEditorT('note.editor.outline.empty');
    empty.hidden = true;

    panel.addEventListener('keydown', event => {
      if (!event || event.key !== 'Escape') return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      closeOutline(this.view);
    });

    panel.appendChild(head);
    panel.appendChild(list);
    panel.appendChild(empty);
    const host = this.view.dom.closest('.loop-note-rich-wrap');
    if (host) host.prepend(panel); else document.body.appendChild(panel);
    outlinePanels.set(this.view, panel);

    this.el = panel;
    this.listEl = list;
    this.emptyEl = empty;
    return panel;
  }

  render(view) {
    const items = collectOutline(view.state.doc);
    const list = this.listEl;
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'loop-note-outline-item';
      button.setAttribute('data-outline-item', 'true');
      button.setAttribute('data-outline-index', String(i));
      button.setAttribute('data-outline-level', String(item.level));
      button.style.setProperty('--outline-depth', String(item.level - 1));
      button.textContent = item.text || noteEditorT('note.editor.outline.emptyHeading');
      button.title = item.text || noteEditorT('note.editor.outline.emptyHeading');
      button.addEventListener('mousedown', event => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
      });
      button.addEventListener('click', () => gotoOutlineItem(this.view, i));
      list.appendChild(button);
    }
    if (this.emptyEl) this.emptyEl.hidden = items.length > 0;
  }

  markActive(view) {
    const list = this.listEl;
    if (!list) return;
    const items = collectOutline(view.state.doc);
    const active = activeOutlineIndex(items, view.state.selection);
    const buttons = list.querySelectorAll('[data-outline-index]');
    for (let i = 0; i < buttons.length; i += 1) {
      const isActive = i === active;
      if (isActive) {
        buttons[i].classList.add('is-active');
        buttons[i].setAttribute('aria-current', 'true');
      } else {
        buttons[i].classList.remove('is-active');
        buttons[i].removeAttribute('aria-current');
      }
    }
  }

  update(view) {
    const state = noteOutlineState(view.state);
    if (!state.open || view.isDestroyed) {
      if (this.el) this.el.hidden = true;
      return;
    }
    const el = this.ensureEl();
    if (!el) return;
    el.hidden = false;
    if (this.lastDoc !== view.state.doc) {
      this.lastDoc = view.state.doc;
      this.render(view);
    }
    this.markActive(view);
  }

  destroy() {
    outlinePanels.delete(this.view);
    if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
    this.el = null;
    this.listEl = null;
    this.emptyEl = null;
    this.lastDoc = null;
  }
}

export const NoteOutline = Extension.create({
  name: 'noteOutline',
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
        view: view => new OutlineView(view),
      }),
    ];
  },
});
