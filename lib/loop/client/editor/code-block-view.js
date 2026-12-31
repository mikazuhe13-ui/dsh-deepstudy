/**
 * 代码块节点视图（vanilla DOM，无 React / 无新依赖）。
 *
 * 复用 StarterKit 内置 CodeBlock 的同一 schema 与 Markdown parser/render：
 * 通过 `extendStarterKitWithCodeBlock` 在 StarterKit 展开后的扩展列表里找到
 * 那个 codeBlock 扩展实例，仅 `extend({ addNodeView })` 挂上本视图；不改
 * node name、attrs、parseMarkdown、renderMarkdown。
 *
 * 每块工具条：
 *  - 语言：可搜索列表（aria combobox/listbox），默认纯文本；选中写 node.attrs.language；
 *    未知既有语言原样显示/保留；打开/搜索/关闭不改文档；关闭后恢复正文选区。
 *  - 换行：仅切换视图 class/attr/aria-pressed，绝不 dispatch 任何事务。
 *  - 复制：只把当前 node.textContent 交给 navigator.clipboard.writeText；失败提示。
 *  - 删除：整块删除；唯一位替换为空段落；单次 undo 可恢复；删后焦点回正文。
 *  - 只读（saving → editor.isEditable=false）：语言/删除 aria-disabled 且 no-op；
 *    换行/复制仍可用。
 *
 * DOM/aria 契约见 README.md 与测试 notes-tiptap-engine.test.mjs。
 */

import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import {
  codeLanguageLabel,
  codeLanguageOptionValue,
  normalizeCodeLanguage,
  searchCodeLanguages,
} from './code-languages.js';
import { noteEditorT } from './i18n.js';

const STATUS_CLEAR_MS = 3000;

let nextCodeBlockUid = 0;

function createEl(tag, className, attrs) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined) continue;
      if (key === 'text') el.textContent = value;
      else el.setAttribute(key, value);
    }
  }
  return el;
}

function focusElement(el) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    try {
      el.focus();
    } catch {
      /* ignore */
    }
  }
}

/**
 * 取 StarterKit 展开后的 codeBlock 扩展实例，仅扩展 addNodeView。
 * 这样 schema / Markdown parseMarkdown / renderMarkdown / 命令全部沿用
 * StarterKit 内同一 CodeBlock 扩展（不直接 import extension-code-block）。
 *
 * @param {any} StarterKitExtension
 * @returns {any} 可照常 `.configure(options)` 的扩展
 */
export function extendStarterKitWithCodeBlock(StarterKitExtension) {
  return StarterKitExtension.extend({
    addExtensions() {
      const baseExtensions = typeof this.parent === 'function' ? this.parent() : [];
      return baseExtensions.map(extension => {
        if (!extension || extension.name !== 'codeBlock') return extension;
        return extension.extend({
          addNodeView() {
            return props => createCodeBlockNodeView(props);
          },
        });
      });
    },
  });
}

/**
 * @param {any} props Tiptap 传入的 { node, view, getPos, editor, extension, ... }
 */
export function createCodeBlockNodeView(props) {
  const editor = props.editor;
  const getPos = props.getPos;
  let node = props.node;
  let currentLanguage = normalizeCodeLanguage(node.attrs && node.attrs.language);
  let destroyed = false;
  let wrapped = false;
  let open = false;
  let savedSelection = null;
  let optionRefs = [];
  let activeIndex = -1;
  let statusTimer = null;

  const uid = `loop-note-code-${++nextCodeBlockUid}`;
  const listboxId = `${uid}-langs`;

  /* ── DOM ─────────────────────────────────────────────────────── */

  const wrapper = createEl('div', 'loop-note-code-block', {
    'data-codeblock': '',
    'data-language': currentLanguage || '',
    'data-wrap': 'off',
  });

  const toolbar = createEl('div', 'loop-note-code-bar', {
    'data-codeblock-toolbar': '',
    contenteditable: 'false',
  });

  const languageGroup = createEl('div', 'loop-note-code-language', { 'data-codeblock-language': '' });

  const trigger = createEl('button', 'loop-note-code-lang-trigger', {
    type: 'button',
    'data-codeblock-language-trigger': '',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    'aria-controls': listboxId,
    'aria-label': noteEditorT('note.editor.code.languageAria', { language: codeLanguageLabel(currentLanguage) }),
    title: noteEditorT('note.editor.code.languageTitle'),
  });
  const triggerLabel = createEl('span', 'loop-note-code-lang-label', {
    'data-codeblock-language-label': '',
    text: codeLanguageLabel(currentLanguage),
  });
  const triggerCaret = createEl('span', 'loop-note-code-lang-caret', { 'aria-hidden': 'true', text: '▾' });
  trigger.append(triggerLabel, triggerCaret);

  const popover = createEl('div', 'loop-note-code-languages', {
    'data-codeblock-language-popover': '',
  });
  popover.hidden = true;

  const searchInput = createEl('input', 'loop-note-code-lang-search', {
    type: 'search',
    'data-codeblock-language-search': '',
    role: 'combobox',
    'aria-label': noteEditorT('note.editor.code.searchAria'),
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': listboxId,
    placeholder: noteEditorT('note.editor.code.searchPh'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  searchInput.setAttribute('aria-activedescendant', '');

  const listEl = createEl('div', 'loop-note-code-lang-list', {
    id: listboxId,
    role: 'listbox',
    'aria-label': noteEditorT('note.editor.code.listAria'),
    'data-codeblock-language-list': '',
  });

  const emptyEl = createEl('p', 'loop-note-code-lang-empty', {
    'data-codeblock-language-empty': '',
    text: noteEditorT('note.editor.code.empty'),
  });
  emptyEl.hidden = true;

  popover.append(searchInput, listEl, emptyEl);
  languageGroup.append(trigger, popover);

  const actions = createEl('div', 'loop-note-code-actions');

  const wrapBtn = createEl('button', 'loop-note-code-btn loop-note-code-wrap', {
    type: 'button',
    'data-codeblock-wrap': '',
    'aria-pressed': 'false',
    'aria-label': noteEditorT('note.editor.code.wrap'),
    title: noteEditorT('note.editor.code.wrap'),
    text: noteEditorT('note.editor.code.wrapLabel'),
  });
  const copyBtn = createEl('button', 'loop-note-code-btn loop-note-code-copy', {
    type: 'button',
    'data-codeblock-copy': '',
    'aria-label': noteEditorT('note.editor.code.copy'),
    title: noteEditorT('note.editor.code.copy'),
    text: noteEditorT('note.editor.code.copyLabel'),
  });
  const deleteBtn = createEl('button', 'loop-note-code-btn loop-note-code-delete', {
    type: 'button',
    'data-codeblock-delete': '',
    'aria-label': noteEditorT('note.editor.code.delete'),
    title: noteEditorT('note.editor.code.delete'),
    text: noteEditorT('note.editor.code.deleteLabel'),
  });
  const statusEl = createEl('span', 'loop-note-code-status', {
    'data-codeblock-status': '',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });
  actions.append(wrapBtn, copyBtn, deleteBtn, statusEl);

  toolbar.append(languageGroup, actions);

  const preEl = createEl('pre', 'loop-note-code-pre');
  const codeEl = createEl('code', 'loop-note-code-content', { 'data-codeblock-code': '' });
  preEl.append(codeEl);
  wrapper.append(toolbar, preEl);

  /* ── 状态 / 视图同步 ──────────────────────────────────────────── */

  function currentOptionValue() {
    return codeLanguageOptionValue(currentLanguage);
  }

  function syncLabels() {
    const label = codeLanguageLabel(currentLanguage);
    triggerLabel.textContent = label;
    trigger.setAttribute('aria-label', noteEditorT('note.editor.code.languageAria', { language: label }));
    trigger.title = noteEditorT('note.editor.code.languageTitle');
    searchInput.setAttribute('aria-label', noteEditorT('note.editor.code.searchAria'));
    searchInput.setAttribute('placeholder', noteEditorT('note.editor.code.searchPh'));
    listEl.setAttribute('aria-label', noteEditorT('note.editor.code.listAria'));
    emptyEl.textContent = noteEditorT('note.editor.code.empty');
    wrapBtn.setAttribute('aria-label', noteEditorT('note.editor.code.wrap'));
    wrapBtn.title = noteEditorT('note.editor.code.wrap');
    wrapBtn.textContent = noteEditorT('note.editor.code.wrapLabel');
    copyBtn.setAttribute('aria-label', noteEditorT('note.editor.code.copy'));
    copyBtn.title = noteEditorT('note.editor.code.copy');
    copyBtn.textContent = noteEditorT('note.editor.code.copyLabel');
    deleteBtn.setAttribute('aria-label', noteEditorT('note.editor.code.delete'));
    deleteBtn.title = noteEditorT('note.editor.code.delete');
    deleteBtn.textContent = noteEditorT('note.editor.code.deleteLabel');
  }

  function syncLanguageUi() {
    syncLabels();
    wrapper.setAttribute('data-language', currentLanguage || '');
  }

  function syncEditableUi() {
    let editable = true;
    try {
      editable = !!(editor && editor.isEditable);
    } catch {
      editable = true;
    }
    wrapper.classList.toggle('is-readonly', !editable);
    const flag = editable ? 'false' : 'true';
    trigger.setAttribute('aria-disabled', flag);
    trigger.classList.toggle('is-disabled', !editable);
    deleteBtn.setAttribute('aria-disabled', flag);
    deleteBtn.classList.toggle('is-disabled', !editable);
    if (!editable && open) closePicker({ focus: 'none' });
  }

  function applyWrapped() {
    wrapper.classList.toggle('is-wrapped', wrapped);
    wrapper.setAttribute('data-wrap', wrapped ? 'on' : 'off');
    wrapBtn.setAttribute('aria-pressed', wrapped ? 'true' : 'false');
  }

  function setActiveIndex(index, opts) {
    if (!optionRefs.length) {
      activeIndex = -1;
      searchInput.setAttribute('aria-activedescendant', '');
      return;
    }
    const count = optionRefs.length;
    let next = index;
    if (next < 0) next = count - 1;
    if (next >= count) next = 0;
    activeIndex = next;
    optionRefs.forEach((ref, i) => {
      ref.el.classList.toggle('is-active', i === next);
    });
    const activeEl = optionRefs[next].el;
    searchInput.setAttribute('aria-activedescendant', activeEl.id);
    if (opts && opts.scroll) {
      try {
        activeEl.scrollIntoView({ block: 'nearest' });
      } catch {
        /* ignore */
      }
    }
  }

  function renderOptions() {
    const query = searchInput.value || '';
    const matches = searchCodeLanguages(query, currentLanguage);
    listEl.textContent = '';
    optionRefs = [];
    const selectedValue = currentOptionValue();

    matches.forEach((entry, index) => {
      const option = createEl('button', 'loop-note-code-lang-option', {
        type: 'button',
        role: 'option',
        id: `${listboxId}-opt-${index}`,
        'data-codeblock-language-option': entry.value,
        'aria-selected': entry.value === selectedValue ? 'true' : 'false',
        tabindex: '-1',
      });
      option.textContent = entry.label;
      option.addEventListener('mousedown', event => {
        // 保持焦点在搜索框，避免 click 前被 blur 导致下拉关闭。
        event.preventDefault();
      });
      option.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        selectLanguage(entry.value);
      });
      listEl.appendChild(option);
      optionRefs.push({ el: option, entry });
    });

    if (!optionRefs.length) {
      emptyEl.hidden = false;
      activeIndex = -1;
      searchInput.removeAttribute('aria-activedescendant');
      return;
    }
    emptyEl.hidden = true;
    let active = optionRefs.findIndex(ref => ref.entry.value === selectedValue);
    if (active < 0) active = 0;
    setActiveIndex(active);
  }

  function moveActive(delta) {
    if (!optionRefs.length) return;
    const base = activeIndex < 0 ? (delta > 0 ? -1 : 0) : activeIndex;
    setActiveIndex(base + delta, { scroll: true });
  }

  function onDocumentMouseDown(event) {
    if (!open) return;
    const target = event && event.target;
    if (target && toolbar.contains(target)) return;
    // 点击工具条之外：仅关闭浮层，不改 PM 选区/文档（PM 自己处理后续点击）。
    closePicker({ focus: 'none' });
  }

  function openPicker() {
    if (destroyed || !editor || editor.isDestroyed || open) return;
    let editable = true;
    try {
      editable = !!editor.isEditable;
    } catch {
      editable = true;
    }
    if (!editable) return;
    savedSelection = editor.state.selection;
    open = true;
    searchInput.value = '';
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    searchInput.setAttribute('aria-expanded', 'true');
    renderOptions();
    document.addEventListener('mousedown', onDocumentMouseDown, true);
    focusElement(searchInput);
  }

  function restoreEditorFocus(selection) {
    if (destroyed || !editor || editor.isDestroyed) return;
    try {
      const target = selection || editor.state.selection;
      if (target) {
        try {
          // 仅选区事务：不触发 onChange，但把 DOM 选区同步回原 PM 选区/光标。
          editor.view.dispatch(editor.state.tr.setSelection(target));
        } catch {
          /* 原选区失效时退回当前状态选区 */
        }
      }
      editor.view.focus();
    } catch {
      /* ignore */
    }
  }

  function closePicker(options) {
    const opts = options || {};
    const wasOpen = open;
    open = false;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.value = '';
    searchInput.removeAttribute('aria-activedescendant');
    activeIndex = -1;
    document.removeEventListener('mousedown', onDocumentMouseDown, true);
    const selection = savedSelection;
    savedSelection = null;
    if (!wasOpen) return;
    if (opts.focus === 'trigger') {
      focusElement(trigger);
    } else if (opts.focus === 'editor') {
      restoreEditorFocus(selection);
    }
  }

  /* ── 语言选择 ─────────────────────────────────────────────────── */

  function selectLanguage(value) {
    if (destroyed || !editor || editor.isDestroyed) return;
    let editable = true;
    try {
      editable = !!editor.isEditable;
    } catch {
      editable = true;
    }
    if (!editable) {
      closePicker({ focus: 'none' });
      return;
    }
    const nextLanguage = normalizeCodeLanguage(value);
    if (codeLanguageOptionValue(nextLanguage) === currentOptionValue()) {
      // 选中当前语言：只关闭浮层并回到正文，不产生无意义事务。
      closePicker({ focus: 'editor' });
      return;
    }
    let pos = null;
    try {
      pos = typeof getPos === 'function' ? getPos() : null;
    } catch {
      pos = null;
    }
    if (typeof pos !== 'number') {
      closePicker({ focus: 'none' });
      return;
    }
    try {
      const state = editor.state;
      const targetNode = state.doc.nodeAt(pos);
      if (!targetNode || targetNode.type.name !== 'codeBlock') {
        closePicker({ focus: 'none' });
        return;
      }
      // 只改 language 属性；不 setSelection、不替换节点 → 选区/光标原样保留。
      const tr = state.tr.setNodeMarkup(pos, undefined, {
        ...targetNode.attrs,
        language: nextLanguage,
      });
      // 语言切换单独成一个撤销分组，不吞掉紧邻的正文键入。
      closeHistory(tr);
      editor.view.dispatch(tr);
      // 零步 closeHistory 事务把历史游标封口：紧随其后的正文键入（即使在同一
      // 500ms 合并窗口内）另起撤销步。undo 先只退键入，再 undo 才还原语言。
      try {
        editor.view.dispatch(closeHistory(editor.state.tr));
      } catch {
        /* 历史封口失败不影响语言切换本身 */
      }
    } catch {
      closePicker({ focus: 'none' });
      return;
    }
    closePicker({ focus: 'editor' });
  }

  /* ── 复制 ─────────────────────────────────────────────────────── */

  function currentCodeText() {
    try {
      const pos = typeof getPos === 'function' ? getPos() : null;
      if (typeof pos === 'number') {
        const current = editor.state.doc.nodeAt(pos);
        if (current && current.type.name === 'codeBlock') return current.textContent;
      }
    } catch {
      /* 退回最近一次 update 的 node */
    }
    return node ? node.textContent : '';
  }

  function showCopyStatus(ok) {
    if (destroyed) return;
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    statusEl.setAttribute('data-state', ok ? 'copied' : 'failed');
    statusEl.textContent = ok ? noteEditorT('note.editor.code.copied') : noteEditorT('note.editor.code.copyFailed');
    statusTimer = window.setTimeout(() => {
      statusTimer = null;
      if (destroyed) return;
      statusEl.removeAttribute('data-state');
      statusEl.textContent = '';
    }, STATUS_CLEAR_MS);
  }

  async function copyCodeText() {
    if (destroyed) return;
    const text = currentCodeText();
    let clipboard = null;
    try {
      clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
    } catch {
      clipboard = null;
    }
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      showCopyStatus(false);
      return;
    }
    try {
      await clipboard.writeText(text);
      showCopyStatus(true);
    } catch {
      showCopyStatus(false);
    }
  }

  /* ── 删除 ─────────────────────────────────────────────────────── */

  function deleteCodeBlock() {
    if (destroyed || !editor || editor.isDestroyed) return;
    let editable = true;
    try {
      editable = !!editor.isEditable;
    } catch {
      editable = true;
    }
    if (!editable) return;
    let pos = null;
    try {
      pos = typeof getPos === 'function' ? getPos() : null;
    } catch {
      pos = null;
    }
    if (typeof pos !== 'number') return;
    try {
      const state = editor.state;
      const targetNode = state.doc.nodeAt(pos);
      if (!targetNode || targetNode.type.name !== 'codeBlock') return;
      const $pos = state.doc.resolve(pos);
      const parent = $pos.parent;
      const tr = state.tr;
      const paragraphType = state.schema.nodes.paragraph;

      // 引用里仅此一个代码块时，不能只把代码块换成空段落留在引用里：空 blockquote
      // 序列化成 `>` 不是严格定点（probe/inspect 不稳定 → 无法保存）。从直接父级
      // 向上找连续的「仅一个子节点」的 blockquote 祖先链，整条链一起移除；若某层
      // 引用还有非空兄弟（childCount > 1），链在此停止，引用与兄弟保留。
      let emptyQuoteTopDepth = 0;
      if (parent && parent.type.name === 'blockquote' && parent.childCount === 1) {
        emptyQuoteTopDepth = $pos.depth;
        for (let depth = $pos.depth - 1; depth >= 1; depth -= 1) {
          const ancestor = $pos.node(depth);
          if (ancestor && ancestor.type.name === 'blockquote' && ancestor.childCount === 1) {
            emptyQuoteTopDepth = depth;
          } else {
            break;
          }
        }
      }

      const placeSelectionNearOrParagraph = anchor => {
        const at = Math.min(anchor, tr.doc.content.size);
        try {
          tr.setSelection(TextSelection.near(tr.doc.resolve(at), -1));
          return;
        } catch {
          /* 没有可放文本光标的文本块（例如只剩分隔线）时，顶层末尾补空段落 */
        }
        const appendAt = tr.doc.content.size;
        tr.insert(appendAt, paragraphType.create());
        tr.setSelection(TextSelection.create(tr.doc, appendAt + 1));
      };

      if (emptyQuoteTopDepth > 0) {
        // 移除代码块 + 仅含它（逐层唯一子节点）的空引用祖先链。
        const from = $pos.before(emptyQuoteTopDepth);
        const to = $pos.after(emptyQuoteTopDepth);
        tr.delete(from, to);
        const afterDeletePos = Math.min(from, tr.doc.content.size);
        if (tr.doc.childCount === 0) {
          // 删完整篇只剩空引用：顶层补空段落并聚焦，用户可直接继续输入。
          tr.insert(0, paragraphType.create());
          tr.setSelection(TextSelection.create(tr.doc, 1));
        } else {
          // 引用链若在某个非 doc 容器里（例如列表项内仅有引用），该容器可能被
          // 清空；此时原地（容器内）补空段落，保证结构合法且可继续输入。
          let $after = null;
          try {
            $after = tr.doc.resolve(afterDeletePos);
          } catch {
            $after = null;
          }
          if ($after && $after.parent !== tr.doc && $after.parent.childCount === 0) {
            tr.insert(afterDeletePos, paragraphType.create());
            tr.setSelection(TextSelection.create(tr.doc, afterDeletePos + 1));
          } else {
            placeSelectionNearOrParagraph(afterDeletePos);
          }
        }
      } else if (parent.childCount === 1) {
        // 唯一块（或父容器里仅此一块）：删掉会让 doc/容器不合法，原地替换成
        // 空段落，光标落段内，用户无需点击即可继续输入。
        const paragraph = paragraphType.create();
        tr.replaceWith(pos, pos + targetNode.nodeSize, paragraph);
        tr.setSelection(TextSelection.create(tr.doc, pos + 1));
      } else {
        tr.delete(pos, pos + targetNode.nodeSize);
        placeSelectionNearOrParagraph(pos);
      }
      // 删除独立成撤销步；随后一个零步 closeHistory 事务把“删除后的继续键入”
      // 与删除分开（undo 先撤键入，再 undo 恢复代码块）。
      closeHistory(tr);
      tr.scrollIntoView();
      editor.view.dispatch(tr);
      try {
        editor.view.dispatch(closeHistory(editor.state.tr));
      } catch {
        /* 历史封口失败不影响删除本身 */
      }
      try {
        editor.view.focus();
      } catch {
        /* ignore */
      }
    } catch {
      /* 删除失败安全 no-op：不改文档 */
    }
  }

  /* ── 事件 ─────────────────────────────────────────────────────── */

  toolbar.addEventListener('mousedown', event => {
    const target = event.target;
    if (target === searchInput) return;
    if (target && typeof target.closest === 'function' && target.closest('button')) {
      // 工具条按钮不抢编辑器焦点/选区；键盘用户仍可 Tab 到按钮按 Enter/Space。
      event.preventDefault();
    }
  });

  trigger.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    if (destroyed || !editor || editor.isDestroyed) return;
    let editable = true;
    try {
      editable = !!editor.isEditable;
    } catch {
      editable = true;
    }
    if (!editable) return;
    if (open) closePicker({ focus: 'trigger' });
    else openPicker();
  });

  trigger.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (open) closePicker({ focus: 'trigger' });
    else restoreEditorFocus(null);
  });

  searchInput.addEventListener('input', () => {
    if (open) renderOptions();
  });

  searchInput.addEventListener('keydown', event => {
    // 搜索框里的按键绝不能冒泡成正文输入/快捷键。
    event.stopPropagation();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && optionRefs[activeIndex]) selectLanguage(optionRefs[activeIndex].entry.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePicker({ focus: 'trigger' });
    } else if (event.key === 'Tab') {
      closePicker({ focus: 'none' });
    }
  });
  searchInput.addEventListener('keypress', event => event.stopPropagation());
  searchInput.addEventListener('keyup', event => event.stopPropagation());

  wrapBtn.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    // 纯视图状态：只改自己持有的 DOM class/attr，不碰 editor/state/history。
    wrapped = !wrapped;
    applyWrapped();
  });

  copyBtn.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    copyCodeText();
  });

  deleteBtn.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    deleteCodeBlock();
  });

  preEl.addEventListener('mousedown', event => {
    if (event.target !== preEl) return;
    event.preventDefault();
    if (destroyed || !editor || editor.isDestroyed) return;
    try {
      const pos = typeof getPos === 'function' ? getPos() : null;
      if (typeof pos !== 'number') return;
      const targetNode = editor.state.doc.nodeAt(pos);
      if (!targetNode || targetNode.type.name !== 'codeBlock') return;
      const endInside = pos + targetNode.nodeSize - 1;
      const selection = TextSelection.near(editor.state.doc.resolve(endInside), -1);
      editor.view.dispatch(editor.state.tr.setSelection(selection));
      editor.view.focus();
    } catch {
      /* ignore */
    }
  });

  function onEditableChange() {
    syncEditableUi();
  }

  function onLocaleChange() {
    syncLabels();
    const state = statusEl.getAttribute('data-state');
    if (state === 'copied') statusEl.textContent = noteEditorT('note.editor.code.copied');
    else if (state === 'failed') statusEl.textContent = noteEditorT('note.editor.code.copyFailed');
    if (open) renderOptions();
  }

  try {
    if (editor && typeof editor.on === 'function') editor.on('loopEditableChange', onEditableChange);
  } catch {
    /* 订阅失败时仍由点击时 isEditable 检查兜底 */
  }
  try {
    if (editor && typeof editor.on === 'function') editor.on('loopLocaleChange', onLocaleChange);
  } catch {
    /* 订阅失败时保持创建时的语言 */
  }

  /* ── ProseMirror NodeView 接口 ────────────────────────────────── */

  function update(nextNode) {
    if (!nextNode || !node || nextNode.type !== node.type) return false;
    node = nextNode;
    const nextLanguage = normalizeCodeLanguage(nextNode.attrs && nextNode.attrs.language);
    if (nextLanguage !== currentLanguage) {
      currentLanguage = nextLanguage;
      syncLanguageUi();
      if (open) renderOptions();
    }
    return true;
  }

  function stopEvent(event) {
    const target = event && event.target;
    if (!target) return false;
    if (toolbar.contains(target)) return true;
    if (target === preEl) return true;
    if (target === wrapper) return true;
    return false;
  }

  function ignoreMutation(mutation) {
    const target = mutation && mutation.target;
    if (!target) return true;
    // contentDOM 里的文本结构变更交给 ProseMirror；其余（工具条/浮层/换行 class）
    // 都是本视图自己的 DOM 更新，必须忽略，避免 PM 误判结构损坏。
    if (target === codeEl || (typeof codeEl.contains === 'function' && codeEl.contains(target))) {
      return mutation.type === 'attributes';
    }
    return true;
  }

  function destroy() {
    destroyed = true;
    open = false;
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
    document.removeEventListener('mousedown', onDocumentMouseDown, true);
    try {
      if (editor && typeof editor.off === 'function') editor.off('loopEditableChange', onEditableChange);
    } catch {
      /* ignore */
    }
    try {
      if (editor && typeof editor.off === 'function') editor.off('loopLocaleChange', onLocaleChange);
    } catch {
      /* ignore */
    }
  }

  // 初始同步（只读创建时立即正确显示 aria-disabled / is-readonly）。
  syncLanguageUi();
  syncEditableUi();

  return {
    dom: wrapper,
    contentDOM: codeEl,
    update,
    stopEvent,
    ignoreMutation,
    destroy,
  };
}
