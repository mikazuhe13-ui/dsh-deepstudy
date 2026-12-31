/**
 * 斜杠命令：在空段落行首输入 `/` 唤出块选择浮层（Notion / ima 式）。
 *
 * 约束（与本引擎的 Markdown 唯一真相一致）：
 *  - 菜单只列 GFM 能稳定表达的块：标题、列表、待办、引用、代码块、表格、分隔线、图片、链接；
 *    不提供 Markdown 里没有语法的结构（合并单元格、分栏、折叠块等）。
 *  - 菜单本身不写任何标记：`/query` 先按普通文本键入，执行时用一次删除事务清掉，
 *    再交给外层同一个 `command(action, arg)` 派发；Markdown 由引擎照常序列化。
 *  - 浮层挂在 body 上（position: fixed），不改变编辑器 DOM，不参与 Markdown 序列化。
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { noteEditorT } from './i18n.js';
import { syncNoteOverlayTheme } from './overlay-theme.js';

const MENU_CLASS = 'loop-note-slash';
const MENU_SELECTOR = '[data-slash-menu]';

/** 只列出 Markdown 能稳定表达的块；顺序即菜单顺序。labelKey 在渲染时取当前语言。 */
export const NOTE_SLASH_ITEMS = Object.freeze([
  { id: 'text', action: 'heading', arg: 0, labelKey: 'note.editor.slash.text', hint: '/text', keywords: ['正文', '段落', 'paragraph', 'text', 'p', 'body'] },
  { id: 'h1', action: 'heading', arg: 1, labelKey: 'note.editor.slash.h1', hint: '/h1', keywords: ['标题', '一级', 'heading', 'h1', 'title'] },
  { id: 'h2', action: 'heading', arg: 2, labelKey: 'note.editor.slash.h2', hint: '/h2', keywords: ['标题', '二级', 'heading', 'h2', 'title'] },
  { id: 'h3', action: 'heading', arg: 3, labelKey: 'note.editor.slash.h3', hint: '/h3', keywords: ['标题', '三级', 'heading', 'h3', 'title'] },
  { id: 'ul', action: 'ul', labelKey: 'note.editor.slash.ul', hint: '/ul', keywords: ['列表', '无序', '项目符号', 'bullet', 'list', 'ul'] },
  { id: 'ol', action: 'ol', labelKey: 'note.editor.slash.ol', hint: '/ol', keywords: ['列表', '有序', '编号', 'number', 'ordered', 'ol'] },
  { id: 'task', action: 'task', labelKey: 'note.editor.slash.task', hint: '/todo', keywords: ['待办', '任务', '勾选', 'todo', 'task', 'check'] },
  { id: 'quote', action: 'quote', labelKey: 'note.editor.slash.quote', hint: '/quote', keywords: ['引用', '摘录', 'quote', 'blockquote'] },
  { id: 'codeblock', action: 'codeblock', labelKey: 'note.editor.slash.codeblock', hint: '/code', keywords: ['代码', '代码块', 'code', 'codeblock', 'pre'] },
  { id: 'table', action: 'table', labelKey: 'note.editor.slash.table', hint: '/table', keywords: ['表格', 'table', 'grid'] },
  { id: 'hr', action: 'hr', labelKey: 'note.editor.slash.hr', hint: '/hr', keywords: ['分隔线', '分割线', '横线', 'divider', 'hr', 'rule'] },
  { id: 'image', action: 'image', labelKey: 'note.editor.slash.image', hint: '/image', keywords: ['图片', '照片', '插图', 'image', 'img', 'picture', 'photo'] },
  { id: 'link', action: 'link', labelKey: 'note.editor.slash.link', hint: '/link', keywords: ['链接', '网址', 'link', 'url', 'href'] },
  { id: 'formula', action: 'formula', labelKey: 'note.insert.formula', hint: '/math', keywords: ['公式', '数学', '方程', 'math', 'formula', 'latex', 'equation'] },
]);

/** 菜单项显示名（模块常量只存键，渲染时按当前语言解析）。 */
export function slashItemLabel(item) {
  if (!item) return '';
  if (item.labelKey) return noteEditorT(item.labelKey);
  return item.label || '';
}

const CLOSED = Object.freeze({ open: false, from: 0, query: '', index: 0 });
const SLASH_PLUGIN_KEY = new PluginKey('noteSlashMenu');

/** 浮层是否正打开；编辑器级快捷键（如表格内 Escape 退出）据此让位。 */
export function noteSlashMenuOpen(state) {
  if (!state) return false;
  const pluginState = SLASH_PLUGIN_KEY.getState(state);
  return Boolean(pluginState && pluginState.open);
}

function matchesQuery(item, query) {
  if (!query) return true;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [slashItemLabel(item), item.hint.replace(/^\//, ''), ...(item.keywords || [])]
    .join(' ')
    .toLowerCase();
  return needle.split(/\s+/).every(part => haystack.includes(part));
}

/**
 * 当前可见项：按查询过滤，并剔除当前选区不可用的命令（表内块级格式等）。
 * @param {ReadonlyArray<any>} items
 * @param {string} query
 * @param {(action: string, arg?: any) => boolean} [resolve]
 */
export function visibleSlashItems(items, query, resolve) {
  const source = Array.isArray(items) ? items : NOTE_SLASH_ITEMS;
  return source.filter(item => {
    if (!matchesQuery(item, query)) return false;
    if (typeof resolve !== 'function') return true;
    try {
      return resolve(item.action, item.arg) === true;
    } catch {
      return true;
    }
  });
}

/** 只在“空段落行首、无选区、可编辑”时接管 `/`；表格单元格里也允许（菜单项由 resolve 过滤）。 */
function canStartSlash(state) {
  const selection = state.selection;
  if (!selection.empty) return false;
  const $from = selection.$from;
  if (!$from.parent || $from.parent.type.name !== 'paragraph') return false;
  if ($from.parentOffset !== 0) return false;
  return true;
}

function closeMenu(view) {
  try {
    view.dispatch(view.state.tr.setMeta(SLASH_PLUGIN_KEY, { type: 'close' }));
  } catch {
    /* 关闭失败时菜单会在下一次 update 里自然消失 */
  }
}

/**
 * 清掉 `/query` 文本并执行对应命令。两步都是真实事务：先删除触发文本（可选撤销），
 * 再交给外层同一套命令；任何一步失败都不会抛错。
 */
function applyItem(view, item, options) {
  const pluginState = SLASH_PLUGIN_KEY.getState(view.state);
  if (!pluginState || !pluginState.open) return false;
  const from = pluginState.from;
  const to = view.state.selection.from;
  if (to <= from) return false;
  try {
    const tr = view.state.tr.delete(from, to).setMeta(SLASH_PLUGIN_KEY, { type: 'close' });
    view.dispatch(tr);
  } catch {
    return false;
  }
  let ok = false;
  if (typeof options.run === 'function') {
    try {
      ok = options.run(item.action, item.arg, item) === true;
    } catch {
      ok = false;
    }
  }
  // 面板挂载后由输入框接管焦点，不要再抢回正文。
  if (ok && (item.action === 'link' || item.action === 'formula')) return true;
  try {
    view.focus();
  } catch {
    /* 聚焦失败不影响命令结果 */
  }
  return ok;
}

class SlashMenuView {
  constructor(view, options, editor) {
    this.view = view;
    this.options = options;
    this.editor = editor;
    this.el = null;
    this.listEl = null;
    this.emptyEl = null;
    this.lastSignature = '';
    this.onDocumentMouseDown = event => {
      if (!this.el || this.el.hidden) return;
      const target = event && event.target;
      if (target && this.el.contains(target)) return;
      closeMenu(this.view);
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('mousedown', this.onDocumentMouseDown, true);
    }
  }

  ensureEl() {
    if (this.el || typeof document === 'undefined') return this.el;
    const el = document.createElement('div');
    el.className = MENU_CLASS;
    el.setAttribute('data-slash-menu', 'true');
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', noteEditorT('note.editor.slash.insertAria'));
    el.hidden = true;

    const tip = document.createElement('p');
    tip.className = 'loop-note-slash-tip';
    tip.textContent = noteEditorT('note.editor.slash.tip');

    const list = document.createElement('div');
    list.className = 'loop-note-slash-list';
    list.setAttribute('data-slash-list', 'true');
    list.addEventListener('mousedown', event => {
      // 保住编辑器的选区/光标：点菜单不要抢焦点，也不让 PM 把鼠标按下当成新选区。
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
    });
    list.addEventListener('click', event => {
      const target = event && event.target;
      const button = target && typeof target.closest === 'function' ? target.closest('[data-slash-id]') : null;
      if (!button || button.disabled) return;
      const id = button.getAttribute('data-slash-id');
      const item = (this.options.items || NOTE_SLASH_ITEMS).find(entry => entry.id === id);
      if (item) applyItem(this.view, item, this.options);
    });

    const empty = document.createElement('p');
    empty.className = 'loop-note-slash-empty';
    empty.setAttribute('data-slash-empty', 'true');
    empty.textContent = noteEditorT('note.editor.slash.empty');
    empty.hidden = true;

    el.appendChild(tip);
    el.appendChild(list);
    el.appendChild(empty);
    document.body.appendChild(el);
    this.el = el;
    this.listEl = list;
    this.emptyEl = empty;
    return el;
  }

  render(items, index) {
    const el = this.ensureEl();
    if (!el || !this.listEl) return;
    const signature = items.map(item => item.id + ':' + slashItemLabel(item)).join(',') + '|' + index;
    if (signature !== this.lastSignature) {
      this.lastSignature = signature;
      const list = this.listEl;
      while (list.firstChild) list.removeChild(list.firstChild);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'loop-note-slash-item' + (i === index ? ' is-active' : '');
        button.setAttribute('role', 'option');
        button.setAttribute('data-slash-id', item.id);
        button.setAttribute('data-slash-action', item.action);
        button.setAttribute('aria-selected', i === index ? 'true' : 'false');
        const label = document.createElement('span');
        label.className = 'loop-note-slash-label';
        label.textContent = slashItemLabel(item);
        const hint = document.createElement('span');
        hint.className = 'loop-note-slash-hint';
        hint.textContent = item.hint || '';
        button.appendChild(label);
        button.appendChild(hint);
        list.appendChild(button);
      }
    }
    if (this.emptyEl) this.emptyEl.hidden = items.length > 0;
  }

  position(from) {
    const el = this.el;
    if (!el || typeof window === 'undefined') return;
    let coords = null;
    try {
      coords = this.view.coordsAtPos(from);
    } catch {
      coords = null;
    }
    if (!coords) {
      el.hidden = true;
      return;
    }
    syncNoteOverlayTheme(el, this.view);
    el.hidden = false;
    el.style.left = '0px';
    el.style.top = '0px';
    const box = el.getBoundingClientRect();
    const margin = 8;
    const width = box.width || 240;
    const height = box.height || 240;
    const left = Math.max(margin, Math.min(coords.left, window.innerWidth - width - margin));
    let top = coords.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, coords.top - height - 6);
    }
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  hide() {
    if (this.el) this.el.hidden = true;
    this.lastSignature = '';
  }

  update(view) {
    const pluginState = SLASH_PLUGIN_KEY.getState(view.state);
    // 只读（保存中）或引擎销毁：立即收起。
    if (!pluginState || !pluginState.open || !view.editable || view.isDestroyed) {
      this.hide();
      return;
    }
    const items = visibleSlashItems(this.options.items, pluginState.query, this.options.resolve);
    if (!items.length) {
      this.render(items, -1);
      // 没有匹配项时不弹空白面板：保留 `/query` 文本，等用户继续输入或删掉。
      this.hide();
      return;
    }
    const index = pluginState.index % items.length;
    this.render(items, index);
    this.position(pluginState.from);
  }

  destroy() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('mousedown', this.onDocumentMouseDown, true);
    }
    if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
    this.el = null;
    this.listEl = null;
    this.emptyEl = null;
  }
}

export const NoteSlashMenu = Extension.create({
  name: 'noteSlashMenu',

  addOptions() {
    return {
      items: NOTE_SLASH_ITEMS,
      /** (action, arg, item) => boolean：由 vendor-entry 接到同一个 command()。 */
      run: null,
      /** (action, arg) => boolean：当前选区下该命令是否可用。 */
      resolve: null,
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const editor = this.editor;
    const key = SLASH_PLUGIN_KEY;

    return [
      new Plugin({
        key,
        state: {
          init: () => CLOSED,
          apply(tr, previous, oldState, newState) {
            const meta = tr.getMeta(key);
            if (meta && meta.type === 'close') return CLOSED;
            if (!previous.open) {
              if (meta && meta.type === 'open') {
                return { open: true, from: meta.from, query: '', index: 0 };
              }
              return previous;
            }
            if (meta && meta.type === 'move') {
              return { ...previous, index: Math.max(0, previous.index + meta.delta) };
            }
            // 打开期间：不允许出现非空选区、跨块或回退到 `/` 之前的位置。
            const selection = newState.selection;
            if (!selection.empty) return CLOSED;
            const end = selection.from;
            if (end <= previous.from) return CLOSED;
            let text = '';
            try {
              text = newState.doc.textBetween(previous.from, end, '\n', '\n');
            } catch {
              return CLOSED;
            }
            if (!text || text.charAt(0) !== '/' || text.indexOf('\n') !== -1) return CLOSED;
            const query = text.slice(1);
            if (query === previous.query) return previous;
            return { open: true, from: previous.from, query, index: 0 };
          },
        },
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== '/' || !view.editable) return false;
            const state = view.state;
            if (!canStartSlash(state) || from !== to) return false;
            try {
              const tr = state.tr.insertText('/', from, to).setMeta(key, { type: 'open', from });
              view.dispatch(tr);
              return true;
            } catch {
              return false;
            }
          },
          handleKeyDown(view, event) {
            const pluginState = key.getState(view.state);
            if (!pluginState || !pluginState.open || !view.editable) return false;
            const items = visibleSlashItems(options.items, pluginState.query, options.resolve);
            const index = items.length ? pluginState.index % items.length : -1;
            const key_ = String(event.key || '');
            if (key_ === 'Escape') {
              event.preventDefault();
              closeMenu(view);
              return true;
            }
            if (key_ === 'ArrowDown' || key_ === 'ArrowUp') {
              event.preventDefault();
              if (!items.length) return true;
              try {
                view.dispatch(view.state.tr.setMeta(key, { type: 'move', delta: key_ === 'ArrowDown' ? 1 : -1 }));
              } catch {
                /* 移动失败时保持当前项 */
              }
              return true;
            }
            if (key_ === 'Enter' || key_ === 'Tab') {
              event.preventDefault();
              if (!items.length || index < 0) {
                closeMenu(view);
                return true;
              }
              applyItem(view, items[index], options);
              return true;
            }
            return false;
          },
        },
        view: view => new SlashMenuView(view, options, editor),
      }),
    ];
  },
});

export default NoteSlashMenu;
