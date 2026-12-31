/**
 * 块手柄：悬停任一顶层块时在左侧显示拖动/操作手柄，提供上移、下移、复制、删除
 * 与“转为标题 / 正文 / 列表 / 待办 / 引用”。
 *
 * 约束：
 *  - 只操作**顶层块**（doc 的直接子节点），不碰行内格式，不引入 Markdown 无法表达的节点。
 *  - 所有操作都是一次真实事务（可撤销）；移动/复制表格、列表、引用时拒绝会造成
 *    「两个同类块直接相邻」的位置——那种形态在 GFM 里会被合并或产生非定点空白。
 *  - 手柄与菜单挂在 body 上（position: fixed），不属于文档结构，不影响序列化。
 *  - 只读（保存中）不显示手柄；离开编辑器或文档变化即收起，不残留浮层。
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { noteEditorT } from './i18n.js';
import { syncNoteOverlayTheme } from './overlay-theme.js';

const PLUGIN_KEY = new PluginKey('noteBlockHandle');

/** 菜单项文案只存键，渲染时按当前语言解析。 */
const BLOCK_MENU_ITEMS = Object.freeze([
  { action: 'move-up', labelKey: 'note.editor.block.moveUp' },
  { action: 'move-down', labelKey: 'note.editor.block.moveDown' },
  { action: 'duplicate', labelKey: 'note.editor.block.duplicate' },
  { action: 'delete', labelKey: 'note.editor.block.delete' },
  { action: 'to-text', labelKey: 'note.editor.block.toText' },
  { action: 'to-h1', labelKey: 'note.editor.block.toH1' },
  { action: 'to-h2', labelKey: 'note.editor.block.toH2' },
  { action: 'to-h3', labelKey: 'note.editor.block.toH3' },
  { action: 'to-ul', labelKey: 'note.editor.block.toUl' },
  { action: 'to-ol', labelKey: 'note.editor.block.toOl' },
  { action: 'to-task', labelKey: 'note.editor.block.toTask' },
  { action: 'to-quote', labelKey: 'note.editor.block.toQuote' },
]);

/** 相邻同名即会被 Markdown 合并（或产生非定点空白）的块类型。 */
const MERGE_RISK = new Set(['table', 'bulletList', 'orderedList', 'taskList', 'blockquote']);

function canSitNextTo(a, b) {
  if (!a || !b) return true;
  return !(a.type.name === b.type.name && MERGE_RISK.has(a.type.name));
}

/** 把任意文档位置规整到所在（或紧邻）的顶层块；没有则返回 null。 */
export function topLevelBlock(state, pos) {
  const doc = state.doc;
  const value = Number.isFinite(pos) ? pos : 0;
  const clamped = Math.max(0, Math.min(value, doc.content.size));
  let $pos = null;
  try {
    $pos = doc.resolve(clamped);
  } catch {
    return null;
  }
  if ($pos.depth > 0) {
    const blockPos = $pos.before(1);
    const node = doc.nodeAt(blockPos);
    return node ? { pos: blockPos, node, index: $pos.index(0) } : null;
  }
  if ($pos.nodeAfter) return { pos: clamped, node: $pos.nodeAfter, index: $pos.index(0) };
  if ($pos.nodeBefore) {
    return { pos: clamped - $pos.nodeBefore.nodeSize, node: $pos.nodeBefore, index: Math.max(0, $pos.index(0) - 1) };
  }
  return null;
}

function blockIndexAt(doc, pos) {
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    if (offset === pos) return i;
    offset += doc.child(i).nodeSize;
  }
  return -1;
}

const TEXT_BLOCKS = new Set(['paragraph', 'heading']);

/** 每个菜单项在当前块/文档里的可用性（只读由外层统一拦截）。 */
export function blockActionAvailability(state, pos) {
  const doc = state.doc;
  const node = doc.nodeAt(pos);
  if (!node) return {};
  const index = blockIndexAt(doc, pos);
  const previous = index > 0 ? doc.child(index - 1) : null;
  const next = index >= 0 && index + 1 < doc.childCount ? doc.child(index + 1) : null;
  const last = index === doc.childCount - 1;
  const name = node.type.name;
  const isTextBlock = TEXT_BLOCKS.has(name);
  return {
    'move-up': index > 0 && canSitNextTo(node, previous),
    'move-down': index >= 0 && !last && canSitNextTo(node, next) && !(name === 'table' && index + 1 === doc.childCount - 1),
    duplicate: next ? canSitNextTo(node, next) : name !== 'table',
    delete: true,
    'to-text': name === 'heading',
    'to-h1': isTextBlock,
    'to-h2': isTextBlock,
    'to-h3': isTextBlock,
    'to-ul': name === 'paragraph',
    'to-ol': name === 'paragraph',
    'to-task': name === 'paragraph',
    'to-quote': isTextBlock,
  };
}

function moveBlock(view, pos, direction) {
  const state = view.state;
  const doc = state.doc;
  const node = doc.nodeAt(pos);
  const index = blockIndexAt(doc, pos);
  if (!node || index < 0) return false;
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= doc.childCount) return false;
  const neighbor = doc.child(targetIndex);
  if (!canSitNextTo(node, neighbor)) return false;
  const size = node.nodeSize;
  const insertBefore = direction < 0
    ? pos - neighbor.nodeSize
    : pos + size + neighbor.nodeSize;
  // 表格落成文档最后一个块时，序列化不是严格定点（表后必须有非表块）。
  if (node.type.name === 'table' && insertBefore === doc.content.size) return false;
  try {
    const tr = state.tr;
    tr.delete(pos, pos + size);
    const destination = insertBefore > pos ? insertBefore - size : insertBefore;
    tr.insert(destination, node);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(destination + 1, tr.doc.content.size)), 1));
    // 每次块操作都独立成一个撤销步：一次 undo 只退这一步，不吞掉紧邻的键入。
    closeHistory(tr);
    tr.scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

function duplicateBlock(view, pos) {
  const state = view.state;
  const doc = state.doc;
  const node = doc.nodeAt(pos);
  const index = blockIndexAt(doc, pos);
  if (!node || index < 0) return false;
  const next = index + 1 < doc.childCount ? doc.child(index + 1) : null;
  if (!canSitNextTo(node, next)) return false;
  if (!next && node.type.name === 'table') return false;
  try {
    const tr = state.tr.insert(pos + node.nodeSize, node);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos + node.nodeSize + 1, tr.doc.content.size)), 1));
    closeHistory(tr);
    tr.scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

function deleteBlock(view, pos) {
  const state = view.state;
  const doc = state.doc;
  const node = doc.nodeAt(pos);
  const index = blockIndexAt(doc, pos);
  if (!node || index < 0) return false;
  try {
    const tr = state.tr;
    if (doc.childCount === 1) {
      // doc 必须至少有一个块：唯一位直接替换成空段落，用户可以继续写。
      tr.replaceWith(pos, pos + node.nodeSize, state.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1), 1));
    } else {
      tr.delete(pos, pos + node.nodeSize);
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), 1));
    }
    closeHistory(tr);
    tr.scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

function convertBlock(view, editor, pos, action) {
  const state = view.state;
  const doc = state.doc;
  const node = doc.nodeAt(pos);
  if (!node) return false;
  const name = node.type.name;
  const schema = state.schema;
  try {
    if (action === 'to-text') {
      if (name !== 'heading') return false;
      const tr = state.tr.setNodeMarkup(pos, schema.nodes.paragraph, {});
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1), 1));
      closeHistory(tr);
      view.dispatch(tr);
      return true;
    }
    if (action === 'to-h1' || action === 'to-h2' || action === 'to-h3') {
      if (!TEXT_BLOCKS.has(name)) return false;
      const level = Number(action.slice(-1));
      const tr = state.tr.setNodeMarkup(pos, schema.nodes.heading, { level });
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1), 1));
      closeHistory(tr);
      view.dispatch(tr);
      return true;
    }
    if (name !== 'paragraph') return false;
    const selection = TextSelection.near(state.doc.resolve(Math.min(pos + 1, state.doc.content.size)), 1);
    // 列表/待办/引用走官方命令；先用 closeHistory 把这步与之前的键入分开，
    // 保证一次 undo 只退“转换”本身。
    const chain = editor.chain().focus().setTextSelection(selection)
      .command(({ tr }) => {
        closeHistory(tr);
        return true;
      });
    if (action === 'to-ul') return !!chain.toggleBulletList().run();
    if (action === 'to-ol') return !!chain.toggleOrderedList().run();
    if (action === 'to-task') return !!chain.toggleTaskList().run();
    if (action === 'to-quote') return !!chain.toggleBlockquote().run();
  } catch {
    return false;
  }
  return false;
}

/** 执行一个块操作；返回是否真的改了文档。 */
export function runBlockAction(view, editor, pos, action) {
  switch (action) {
    case 'move-up': return moveBlock(view, pos, -1);
    case 'move-down': return moveBlock(view, pos, 1);
    case 'duplicate': return duplicateBlock(view, pos);
    case 'delete': return deleteBlock(view, pos);
    case 'to-text':
    case 'to-h1':
    case 'to-h2':
    case 'to-h3':
    case 'to-ul':
    case 'to-ol':
    case 'to-task':
    case 'to-quote':
      return convertBlock(view, editor, pos, action);
    default: return false;
  }
}

class BlockHandleView {
  constructor(view, editor) {
    this.view = view;
    this.editor = editor;
    this.blockPos = null;
    this.handle = null;
    this.menu = null;
    this.menuOpen = false;
    this.hideTimer = null;
    this.lastState = null;

    this.onMouseMove = event => this.handleMouseMove(event);
    this.onMouseLeave = () => this.scheduleHide();
    this.onReposition = () => this.place();
    this.onDocumentMouseDown = event => {
      if (!this.menuOpen) return;
      const target = event && event.target;
      if (this.handle && this.handle.contains(target)) return;
      if (this.menu && this.menu.contains(target)) return;
      this.closeMenu(false);
    };
    this.onWindowKeyDown = event => {
      if (!this.menuOpen || !event || event.key !== 'Escape') return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      this.closeMenu(true);
    };

    view.dom.addEventListener('mousemove', this.onMouseMove);
    view.dom.addEventListener('mouseleave', this.onMouseLeave);
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.onReposition, true);
      window.addEventListener('resize', this.onReposition);
      window.addEventListener('keydown', this.onWindowKeyDown, true);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('mousedown', this.onDocumentMouseDown, true);
    }
  }

  ensureHandle() {
    if (this.handle || typeof document === 'undefined') return this.handle;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'loop-note-block-handle';
    button.setAttribute('data-block-handle', 'true');
    button.setAttribute('aria-label', noteEditorT('note.editor.block.handleAria'));
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.title = noteEditorT('note.editor.block.title');
    button.textContent = '⠿';
    button.hidden = true;
    button.addEventListener('mousedown', event => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      this.cancelHide();
    });
    button.addEventListener('mouseenter', () => this.cancelHide());
    button.addEventListener('mouseleave', () => { if (!this.menuOpen) this.scheduleHide(); });
    button.addEventListener('click', event => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      this.toggleMenu();
    });
    button.addEventListener('keydown', event => {
      const key = event && event.key;
      if (key === 'ArrowDown' || key === 'Enter' || key === ' ') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        this.openMenu();
      }
    });
    document.body.appendChild(button);
    this.handle = button;
    return button;
  }

  ensureMenu() {
    if (this.menu || typeof document === 'undefined') return this.menu;
    const menu = document.createElement('div');
    menu.className = 'loop-note-block-menu';
    menu.setAttribute('data-block-menu', 'true');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', noteEditorT('note.editor.block.menuAria'));
    menu.hidden = true;
    menu.addEventListener('mousedown', event => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      this.cancelHide();
    });
    menu.addEventListener('click', event => {
      const target = event && event.target;
      const button = target && typeof target.closest === 'function' ? target.closest('[data-block-action]') : null;
      if (!button || button.disabled) return;
      this.run(button.getAttribute('data-block-action'));
    });
    menu.addEventListener('keydown', event => this.onMenuKeyDown(event));
    menu.addEventListener('mouseleave', () => { if (!this.menuOpen) this.scheduleHide(); });
    document.body.appendChild(menu);
    this.menu = menu;
    return menu;
  }

  onMenuKeyDown(event) {
    const key = event && event.key;
    if (!key) return;
    if (key === 'Escape') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      this.closeMenu(true);
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
    const items = this.enabledItems();
    if (!items.length) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const index = items.indexOf(active);
    let next = 0;
    if (key === 'Home') next = 0;
    else if (key === 'End') next = items.length - 1;
    else if (key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    const target = items[next];
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  enabledItems() {
    const menu = this.menu;
    if (!menu) return [];
    return Array.from(menu.querySelectorAll('[data-block-action]:not(:disabled)'));
  }

  handleMouseMove(event) {
    if (!this.view.editable || this.view.isDestroyed) return;
    if (!event) return;
    let info = null;
    try {
      info = this.view.posAtCoords({ left: event.clientX, top: event.clientY });
    } catch {
      info = null;
    }
    if (!info) return;
    const block = topLevelBlock(this.view.state, info.pos);
    if (!block) {
      this.scheduleHide();
      return;
    }
    this.cancelHide();
    this.blockPos = block.pos;
    this.place();
  }

  place() {
    const handle = this.ensureHandle();
    if (!handle) return;
    if (this.blockPos == null || !this.view.editable || this.view.isDestroyed) {
      this.hide();
      return;
    }
    let element = null;
    try {
      element = this.view.nodeDOM(this.blockPos);
    } catch {
      element = null;
    }
    if (!element || typeof element.getBoundingClientRect !== 'function') {
      this.hide();
      return;
    }
    const rect = element.getBoundingClientRect();
    if (!rect || rect.height === 0 || (rect.width === 0 && rect.height === 0)) {
      this.hide();
      return;
    }
    const left = Math.max(4, rect.left - 26);
    const top = Math.max(4, rect.top + 4);
    handle.style.left = left + 'px';
    handle.style.top = top + 'px';
    syncNoteOverlayTheme(handle, this.view);
    handle.hidden = false;
    if (this.menuOpen) this.placeMenu();
  }

  placeMenu() {
    const menu = this.ensureMenu();
    const handle = this.handle;
    if (!menu || !handle) return;
    syncNoteOverlayTheme(menu, this.view);
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const handleRect = handle.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, (typeof window !== 'undefined' ? window.innerWidth : 1024) - (box.width || 180) - margin);
    const left = Math.min(Math.max(margin, handleRect.left), maxLeft);
    let top = handleRect.bottom + 4;
    const viewport = typeof window !== 'undefined' ? window.innerHeight : 768;
    if (top + (box.height || 260) > viewport - margin) {
      top = Math.max(margin, handleRect.top - (box.height || 260) - 4);
    }
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  renderMenu() {
    const menu = this.ensureMenu();
    if (!menu) return;
    const state = this.view.state;
    const availability = this.blockPos == null ? {} : blockActionAvailability(state, this.blockPos);
    while (menu.firstChild) menu.removeChild(menu.firstChild);
    for (const item of BLOCK_MENU_ITEMS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'loop-note-block-menu-item';
      button.setAttribute('role', 'menuitem');
      button.setAttribute('data-block-action', item.action);
      button.textContent = noteEditorT(item.labelKey);
      button.disabled = availability[item.action] !== true;
      menu.appendChild(button);
    }
  }

  openMenu() {
    if (!this.view.editable || this.blockPos == null) return;
    this.renderMenu();
    this.menuOpen = true;
    if (this.handle) this.handle.setAttribute('aria-expanded', 'true');
    this.placeMenu();
    this.cancelHide();
    const items = this.enabledItems();
    if (items.length && typeof items[0].focus === 'function') {
      try { items[0].focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  toggleMenu() {
    if (this.menuOpen) this.closeMenu(false);
    else this.openMenu();
  }

  closeMenu(restoreFocus) {
    this.menuOpen = false;
    if (this.menu) this.menu.hidden = true;
    if (this.handle) this.handle.setAttribute('aria-expanded', 'false');
    // 只在键盘 Escape 关闭时把焦点还给手柄；点外部关闭时保持用户当前的焦点不动。
    if (restoreFocus && this.handle) {
      try { this.handle.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  run(action) {
    if (this.blockPos == null || !this.view.editable) return false;
    const pos = this.blockPos;
    const ok = runBlockAction(this.view, this.editor, pos, action);
    this.closeMenu(false);
    try { this.view.focus(); } catch { /* ignore */ }
    if (ok) {
      // 文档已变：块位置可能整体位移，收起手柄，等下一次悬停重新定位。
      this.blockPos = null;
      this.hide();
    } else {
      this.place();
      this.renderMenu();
    }
    return ok;
  }

  scheduleHide() {
    this.cancelHide();
    if (this.menuOpen) return;
    if (typeof window === 'undefined') {
      this.hide();
      return;
    }
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.menuOpen) this.hide();
    }, 240);
  }

  cancelHide() {
    if (this.hideTimer != null && typeof window !== 'undefined') {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  hide() {
    if (this.handle) this.handle.hidden = true;
    if (this.menuOpen) this.closeMenu(false);
    else if (this.menu) this.menu.hidden = true;
    this.blockPos = null;
  }

  update(view, previousState) {
    if (!view.editable || view.isDestroyed) {
      this.hide();
      return;
    }
    if (previousState && previousState.doc !== view.state.doc) {
      this.hide();
      return;
    }
    if (this.blockPos != null) this.place();
  }

  destroy() {
    this.cancelHide();
    this.view.dom.removeEventListener('mousemove', this.onMouseMove);
    this.view.dom.removeEventListener('mouseleave', this.onMouseLeave);
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.onReposition, true);
      window.removeEventListener('resize', this.onReposition);
      window.removeEventListener('keydown', this.onWindowKeyDown, true);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('mousedown', this.onDocumentMouseDown, true);
    }
    if (this.handle && this.handle.parentNode) this.handle.parentNode.removeChild(this.handle);
    if (this.menu && this.menu.parentNode) this.menu.parentNode.removeChild(this.menu);
    this.handle = null;
    this.menu = null;
  }
}

export const NoteBlockHandle = Extension.create({
  name: 'noteBlockHandle',

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: PLUGIN_KEY,
        view: view => new BlockHandleView(view, editor),
      }),
    ];
  },
});

export default NoteBlockHandle;
