const NOTE_CHAR_LIMIT = 131072;

const NOTE_ENGINE_STATE_EMPTY = Object.freeze({
  inTable: false, tableHeader: false, canUndo: false, canRedo: false, editable: false,
  canDeleteRow: false, canDeleteColumn: false, commands: Object.freeze({}),
});

/** 宿主工厂在 factory 作用域内注入的 vanilla Tiptap vendor；旧 bundle / 独立测试里可能没有。 */
function notesEditorVendor() {
  try {
    // 发布包里 vendor 是懒加载的：第一次真正需要编辑器时才初始化。
    if (typeof loopNoteEditorVendor === 'function') return loopNoteEditorVendor();
    return typeof NoteEditorVendor !== 'undefined' && NoteEditorVendor ? NoteEditorVendor : null;
  } catch { return null; }
}

function notesEditorHasVisualPipeline(vendor) {
  return Boolean(vendor && (typeof vendor.inspectNoteMarkdown === 'function' || typeof vendor.probeNoteMarkdown === 'function' || typeof vendor.roundTrip === 'function'));
}

/**
 * 入口与保存共用的严格往返。优先用 inspectNoteMarkdown 一次拿到 stable + byteIdentical + 原串
 * （不额外启动 probe）；没有 inspect 时退回 probeNoteMarkdown / roundTrip。任何回抛、非字符串、
 * 不稳定或非逐字结果都返回 null，由 notesFidelityMode / notesFidelityBody fail-closed。
 */
function notesEditorRoundTrip(vendor, value) {
  if (!vendor || typeof value !== 'string') return null;
  try {
    if (typeof vendor.inspectNoteMarkdown === 'function') {
      const info = vendor.inspectNoteMarkdown(value);
      if (!info || info.stable !== true || info.byteIdentical !== true || typeof info.markdown !== 'string') return null;
      return info.markdown;
    }
    if (typeof vendor.probeNoteMarkdown === 'function') return vendor.probeNoteMarkdown(value);
    if (typeof vendor.roundTrip === 'function') return vendor.roundTrip(value);
  } catch { /* 引擎异常按不稳定处理 */ }
  return null;
}

/**
 * 保守回退：这些文档即使引擎碰巧能把字符串往返，也不交给可视化编辑。
 * 图片例外：指向笔记库资源的受控引用（`![alt](deepstudy-asset:<id>)`）能逐字往返，
 * 只有外链图片、引用式图片和原始 HTML img 仍然回退原文。
 */
function notesEditorSourceReason(markdown) {
  if (typeof markdown !== 'string') return 'invalid';
  if (/^\uFEFF?---[ \t]*(?:\r\n|\r|\n)(?:[\s\S]*?(?:\r\n|\r|\n))?(?:---|\.\.\.)[ \t]*(?:\r\n|\r|\n|$)/.test(markdown)) return 'frontmatter';
  if (/!\[[^\]]*\](?!\(\s*deepstudy-asset:)/.test(markdown) || /<img\b/i.test(markdown)) return 'image';
  if (/^[ \t]*<!--/m.test(markdown)) return 'raw-html';
  if (/^[ \t]*<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul|video|audio|canvas|svg|math)(?:[ \t/>]|$)/im.test(markdown)) return 'raw-html';
  return '';
}

/**
 * 进入编辑时的模式决定：明显不支持的旧稿 -> source；其余必须通过同一严格往返
 * （stable + byteIdentical + 原串逐字相等）才 visual；vendor 不可用/异常一律 source。
 */
function notesEditorEntryDecision(markdown, vendor) {
  const activeVendor = vendor === undefined ? notesEditorVendor() : vendor;
  const unsupported = notesEditorSourceReason(markdown);
  if (unsupported) return { mode: 'source', reason: unsupported };
  if (!activeVendor || typeof activeVendor.createNoteEngine !== 'function' || !notesEditorHasVisualPipeline(activeVendor)) {
    return { mode: 'source', reason: 'engine-unavailable' };
  }
  const mode = notesFidelityMode(markdown, value => notesEditorRoundTrip(activeVendor, value));
  return mode === 'visual' ? { mode: 'visual', reason: '' } : { mode: 'source', reason: 'unstable' };
}

function notesEditorEntryMode(markdown, vendor) {
  return notesEditorEntryDecision(markdown, vendor).mode;
}

/**
 * 保存门控：与入口使用同一条严格往返；source 模式不调用 roundTrip，逐字采用 draft。
 * edited 只由用户正文编辑事务置 true；只改标题（edited=false）时始终返回 original。
 */
function notesEditorGate(options, vendor) {
  const activeVendor = vendor === undefined ? notesEditorVendor() : vendor;
  return notesFidelityBody(options, value => notesEditorRoundTrip(activeVendor, value));
}

/** 原文模式的说明文字：明确告诉用户为什么没有可视化、保存会怎样。 */
function notesSourceNotice(reason) {
  switch (reason) {
    case 'frontmatter': return loopT('note.notice.frontmatter');
    case 'image': return loopT('note.notice.image');
    case 'raw-html': return loopT('note.notice.rawHtml');
    case 'manual': return loopT('note.notice.manual');
    case 'gate': return loopT('note.notice.gate');
    case 'engine-unavailable': return loopT('note.notice.engineUnavailable');
    case 'engine-failed': return loopT('note.notice.engineFailed');
    default: return loopT('note.notice.unstable');
  }
}

function notesSnapshot(body) {
  const notes = body && body.resources && typeof body.resources === 'object' ? Object.values(body.resources).filter(r => r && typeof r === 'object' && r.type === 'note') : [];
  const versions = body && body.resourceVersions && typeof body.resourceVersions === 'object' ? { ...body.resourceVersions } : {};
  const assets = {};
  if (body && body.resources && typeof body.resources === 'object') {
    for (const item of Object.values(body.resources)) {
      if (item && item.type === 'image' && typeof item.id === 'string' && typeof item.src === 'string' && item.src) assets[item.id] = item.src;
    }
  }
  return { notes, versions, assets };
}

function noteSnippet(markdown) {
  const plain = String(markdown || '')
    .replace(/!\[[^\]]*\]\(deepstudy-asset:[^)]*\)/g, ' ' + loopT('note.snippet.image') + ' ')
    .replace(/```[\s\S]*?```/g, ' ' + loopT('note.snippet.code') + ' ')
    .replace(/[#>*_`~\-\[\]()!|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain || loopT('note.snippet.empty');
}

function noteCharCount(markdown) { return [...String(markdown || '')].length; }
function noteSourceInfo(note) {
  const label = String(note && note.source || '').trim();
  return label ? { kind: 'cloud', label, brand: loopNoteBrandId(label) } : { kind: 'local', label: '', brand: '' };
}

/* 笔记图片：格式与体积上限跟数据层契约（lib/notes/contracts.ts MEDIA_LIMITS）一致，
   前端先挡一次，避免把注定 400 的请求送到存储层。 */
const NOTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const NOTE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const NOTE_IMAGE_MAX_DIMENSION = 8192;
const NOTE_IMAGE_MAX_PIXELS = 16 * 1000 * 1000;

function isNoteImageFile(file) {
  return Boolean(file) && NOTE_IMAGE_TYPES.includes(String(file.type || '').toLowerCase());
}

function noteReadImageFile(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') { reject(new Error(loopT('note.error.fileReader'))); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(loopT('note.error.imageRead')));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

/** 读图片自然尺寸；解不出来返回 null（拒绝插图前会再由存储层兜底校验）。 */
function noteImageSize(dataUrl) {
  return new Promise(resolve => {
    if (typeof window === 'undefined' || typeof window.Image !== 'function') { resolve(null); return; }
    const img = new window.Image();
    img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** 阅读态把 `deepstudy-asset:<id>` 展开成 data URL；找不到资源的引用保持原样（不静默删）。 */
function noteInlineAssets(markdown, assets) {
  const source = String(markdown || '');
  if (!source || !source.includes('deepstudy-asset:') || !assets || typeof assets !== 'object') return source;
  return source.replace(/deepstudy-asset:([a-z0-9-]{1,96})/g, (whole, id) => (typeof assets[id] === 'string' && assets[id] ? assets[id] : whole));
}

function sameNoteContent(note, draft) {
  if (!note || !draft) return false;
  return String(note.markdown || '') === String(draft.markdown || '') && String(note.title || '').trim() === String(draft.title || '').trim();
}

function noteResourceFromDraft(draft, existing) {
  const resource = { ...(existing || {}), id: draft.id, type: 'note', markdown: draft.markdown };
  const title = String(draft.title || '').trim();
  if (title) resource.title = title; else delete resource.title;
  return resource;
}

// 资源和版本一起冻结在打开编辑的时刻；刷新列表不是同意覆盖新版。
function noteEditBase(existing, versions) {
  const expectedVersion = existing ? versions[existing.id] : null;
  return draft => ({ operation: 'resource', resource: noteResourceFromDraft(draft, existing), expectedVersion });
}

const deskNoteListeners = new Set();
function publishDeskNote(body) {
  for (const receive of deskNoteListeners) receive(body);
}

const CONNECTOR_STATUS_TEXT = {
  new: ['note.connector.status.new', 'new'],
  update: ['note.connector.status.update', 'update'],
  unchanged: ['note.connector.status.unchanged', 'ok'],
  conflict: ['note.connector.status.conflict', 'conflict'],
  'missing-local': ['note.connector.status.missingLocal', 'conflict'],
  skipped: ['note.connector.status.skipped', 'skip'],
};

// 插入项只在菜单内显示。非图标字体环境也使用一致的线条和尺寸。
const NOTE_TOOL_PATHS = {
  focus: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  restore: 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5',
  undo: 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2',
  redo: 'm15 5 6 6-6 6m6-6H10a6 6 0 0 0-6 6v2',
  painter: 'M4 3h14v6H4zM18 6h3v6l-10 2v2m-1 0h2v6h-2z',
  'clear-format': 'M3 14 13 3l8 7-10 11H9zM7 10l8 7m-4 4h10',
  more: 'm5 6 6 6-6 6m8-12 6 6-6 6', insert: 'M12 3a9 9 0 1 0 .01 0M8 12h8m-4-4v8',
  image: 'M3 5h18v14H3zM4 17l5-5 4 4 3-3 5 5M15 9a1 1 0 1 0 .01 0',
  table: 'M3 4h18v16H3zM3 10h18M10 4v16',
  link: 'm10 14 4-4m-5 0 5-5a4 4 0 0 1 6 6l-3 3m-2 0-5 5a4 4 0 0 1-6-6l3-3',
  codeblock: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 3l-4 18', formula: 'M3 8q1-3 4-3h14M9 5q0 9-3 14m10-14v11q0 5 5 2',
  hr: 'M3 12h18', quote: 'M6 5 3 19M10 7h11m-12 5h9m-10 5h7',
  find: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6', outline: 'M4 5h16M4 12h2m4 0h10M4 19h2m4 0h10',
  ul: 'M3 6h1m-1 6h1m-1 6h1M9 6h12M9 12h12M9 18h12', ol: 'M3 5h1v5m-2 5q4-3 3 0l-3 4h4M10 7h11M10 17h11',
  task: 'm2 6 2 2 4-5m-6 14 2 2 4-5M12 6h9m-9 11h9',
  indent: 'M3 5h18M3 19h18m-10-7h10M3 9l3 3-3 3', outdent: 'M3 5h18M3 19h18m-10-7h10M6 9l-3 3 3 3',
  highlight: 'm6 13 10-10 5 5-10 10zM8 15l-4 4h5l1-2M3 22h12',
};
function noteToolIcon(name) {
  return h('svg', { key: name, width: 17, height: 17, viewBox: '0 0 24 24', stroke: 'currentColor', fill: 'none', strokeWidth: 1.8,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' }, h('path', { d: NOTE_TOOL_PATHS[name] }));
}
// 文案存键、渲染时再取：模块加载时还不知道宿主语言。
const NOTE_INSERT_ITEMS = [
  { action: 'image', label: 'note.insert.image', aria: 'note.insert.imageAria' },
  { action: 'table', label: 'note.insert.table', aria: 'note.insert.tableAria' },
  { action: 'link', label: 'note.insert.link', aria: 'note.insert.linkAria' },
  { action: 'codeblock', label: 'note.insert.codeblock', aria: 'note.insert.codeblockAria' },
  { action: 'formula', label: 'note.insert.formula', aria: 'note.insert.formulaAria' },
  { action: 'hr', label: 'note.insert.hr', aria: 'note.insert.hrAria' },
  { action: 'quote', label: 'note.insert.quote', aria: 'note.insert.quoteAria' },
];
const NOTE_INSERT_ACTIONS = NOTE_INSERT_ITEMS.map(item => item.action);

function NoteToolbar({ onAction, disabled, canUndo, canRedo, commands, active = {}, painter, inTable, insertOpen, onInsertOpenChange, prefix = 'loop-note' }) {
  const popupId = prefix + '-insert-popup';
  const formatId = prefix + '-format-popup';
  const [expanded, setExpanded] = useState(false);
  const formatRoot = useRef(null);
  const formatButton = useRef(null);
  const moreOpen = expanded && !disabled && !insertOpen;
  useEffect(() => {
    if (!moreOpen) { if (expanded) setExpanded(false); return; }
    const doc = formatRoot.current?.ownerDocument;
    if (!doc) return;
    const outside = e => { if (!formatRoot.current?.contains(e.target)) setExpanded(false); };
    const escape = e => {
      if (e.key !== 'Escape' || e.isComposing) return;
      const root = formatRoot.current;
      setExpanded(false);
      if (!root?.closest('.loop-note-editor')?.contains(e.target) && e.target !== doc.body) return;
      e.preventDefault(); e.stopPropagation();
      if (root.contains(doc.activeElement)) formatButton.current?.focus({ preventScroll: true });
    };
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    doc.addEventListener('keydown', escape, true);
    return () => {
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside, true);
      doc.removeEventListener('keydown', escape, true);
    };
  }, [moreOpen, expanded]);
  // 只显示引擎实际支持、且当前选区可用的格式。commands 来自 onState；初始化前一律禁用，
  // 避免在只读/表外/表头等位置点出无效操作。
  const available = commands && typeof commands === 'object' ? commands : {};
  const allowed = action => {
    if (disabled) return false;
    if (action === 'undo') return canUndo === true || available.undo === true;
    if (action === 'redo') return canRedo === true || available.redo === true;
    return available[action] === true;
  };
  const insertRootRef = useRef(null);
  const insertTriggerRef = useRef(null);
  const insertPopupRef = useRef(null);
  const insertFocusRef = useRef('');
  const insertAvailable = NOTE_INSERT_ACTIONS.some(action => allowed(action));
  const triggerDisabled = Boolean(disabled) || !insertAvailable;
  const menuOpen = Boolean(insertOpen) && !triggerDisabled;
  const setMenuOpen = next => { if (typeof onInsertOpenChange === 'function') onInsertOpenChange(Boolean(next)); };
  const enabledInsertItems = () => {
    const popup = insertPopupRef.current;
    if (!popup || typeof popup.querySelectorAll !== 'function') return [];
    try { return Array.from(popup.querySelectorAll('[role="menuitem"]:not(:disabled)')); } catch { return []; }
  };
  const focusInsertItem = which => {
    const items = enabledInsertItems();
    if (!items.length) return;
    const target = which === 'last' ? items[items.length - 1] : items[0];
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { /* ignore */ } }
    }
  };
  // 键盘打开（Enter/Space/方向键）后把焦点送进首个/末个可用项；鼠标打开保持编辑器焦点与选区不动。
  useEffect(() => {
    if (!menuOpen) return;
    const intent = insertFocusRef.current;
    insertFocusRef.current = '';
    if (intent === 'first' || intent === 'last') focusInsertItem(intent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);
  // 菜单打开期间：外部 mousedown 只关闭、不 preventDefault 也不 refocus；Escape 在捕获阶段消费，
  // 避免编辑器同时把 Escape 当成「退出表格」。焦点原本在编辑器就留在编辑器；原本在插入根内则回触发按钮。
  useEffect(() => {
    if (!menuOpen) return undefined;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onPointerDown = event => {
      const root = insertRootRef.current;
      const target = event && event.target;
      if (root && typeof root.contains === 'function' && target && root.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = event => {
      if (!event || event.key !== 'Escape') return;
      const root = insertRootRef.current;
      const owner = root?.closest?.('.loop-note-editor');
      if (owner && event.target?.nodeType && !owner.contains(event.target)) { setMenuOpen(false); return; }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const focusedInside = Boolean(root && active && typeof root.contains === 'function' && root.contains(active));
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      setMenuOpen(false);
      if (focusedInside && insertTriggerRef.current && typeof insertTriggerRef.current.focus === 'function') {
        try { insertTriggerRef.current.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
    const onFocusIn = event => {
      // 鼠标打开时焦点原本留在编辑器（root onBlur 不会触发）；Tab 把焦点移出编辑器到根外控件时
      // 由 focusin 兜底关闭。仅当新焦点既不在插入根内、也不在编辑器语境（正文宿主/引擎）时才关闭，
      // 所以 Shift+Tab 回触发按钮或焦点进入编辑器都不会误关，也不在这里移动焦点。
      const target = event && event.target;
      if (!target || typeof target.closest !== 'function') return;
      const root = insertRootRef.current;
      if (root && typeof root.contains === 'function' && root.contains(target)) return;
      if (target.closest('.loop-note-engine')?.id === prefix + '-body') return;
      setMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('focusin', onFocusIn, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);
  const openInsert = focusIntent => {
    if (triggerDisabled) return;
    setExpanded(false);
    insertFocusRef.current = focusIntent || '';
    setMenuOpen(true);
  };
  const closeInsert = restoreFocus => {
    setMenuOpen(false);
    if (restoreFocus && insertTriggerRef.current && typeof insertTriggerRef.current.focus === 'function') {
      try { insertTriggerRef.current.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  };
  const chooseInsert = action => {
    if (!allowed(action)) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const root = insertRootRef.current;
    const fromMenuKeyboard = Boolean(root && active && typeof root.contains === 'function' && root.contains(active));
    setMenuOpen(false);
    const ok = onAction(action) === true;
    // 键盘从菜单选择但命令取消/被拒绝：菜单项随后卸载，不能把焦点丢给 body，交还触发按钮。
    // 成功时引擎已经 syncFocus 到编辑器，这里绝不抢回焦点。
    if (!ok && fromMenuKeyboard && insertTriggerRef.current && typeof insertTriggerRef.current.focus === 'function') {
      try { insertTriggerRef.current.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  };
  const btn = (label, action, arg, aria, extraClass = '') => h('button', {
    key: action + '-' + String(arg === undefined ? '' : arg), type: 'button',
    className: 'loop-md-tool ' + extraClass, title: aria, 'aria-label': aria,
    'data-tool': action, 'data-arg': arg === undefined ? undefined : String(arg),
    disabled: !allowed(action),
    'aria-pressed': action === 'painter' ? !!painter : action === 'heading' ? (arg ? !!active['h' + arg] : !active.heading) : active[action],
    onMouseDown: e => e.preventDefault(), onClick: event => {
      setExpanded(false);
      if (action === 'painter') return onAction(action, event?.detail === 2 || event?.shiftKey ? 'locked' : painter ? 'cancel' : 'once');
      return onAction(action, arg);
    },
  }, label);
  const group = (key, label, children) => h('div', { key, className: 'loop-md-tool-group', 'data-tools': key, role: 'group', 'aria-label': label }, children);
  const insertTrigger = h('button', {
    ref: insertTriggerRef, type: 'button',
    className: 'loop-md-tool loop-note-insert-trigger' + (menuOpen ? ' is-open' : ''),
    'data-tool': 'insert', 'data-insert-trigger': 'true',
    'aria-haspopup': 'menu', 'aria-expanded': menuOpen ? 'true' : 'false',
    'aria-controls': popupId,
    'aria-label': loopT('note.toolbar.insertTriggerAria'),
    title: loopT('note.toolbar.insertTriggerAria'),
    disabled: triggerDisabled,
    onMouseDown: e => { if (e && typeof e.preventDefault === 'function') e.preventDefault(); },
    onClick: e => {
      if (triggerDisabled) return;
      if (menuOpen) {
        // 焦点还在菜单项里时用鼠标点触发按钮关闭：把焦点交给触发按钮，避免随菜单卸载掉到 body。
        // 焦点在编辑器（鼠标打开）时保持原样，不抢编辑器焦点。
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        const root = insertRootRef.current;
        const activeInside = Boolean(root && active && typeof root.contains === 'function' && root.contains(active));
        closeInsert(activeInside && active !== insertTriggerRef.current);
        return;
      }
      // 键盘 Enter/Space 的原生 click detail=0：把焦点送进菜单；鼠标 click detail>=1：保持编辑器焦点与选区。
      openInsert(e && e.detail === 0 ? 'first' : '');
    },
    onKeyDown: e => {
      const key = e && e.key;
      if (key === 'Escape') {
        if (!menuOpen) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        closeInsert(false);
        return;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        if (menuOpen) focusInsertItem(key === 'ArrowDown' ? 'first' : 'last');
        else openInsert(key === 'ArrowDown' ? 'first' : 'last');
      }
    },
  }, noteToolIcon('insert'), h('span', { className: 'loop-note-insert-label' }, loopT('note.toolbar.insertTrigger')), h('span', { className: 'loop-note-insert-caret', 'aria-hidden': 'true' }, '▾'));
  const insertPopup = menuOpen ? h('div', {
    ref: insertPopupRef, id: popupId, className: 'loop-note-insert-popup',
    role: 'menu', 'aria-label': loopT('note.toolbar.insertMenuAria'), 'data-insert-popup': 'true',
    onMouseDown: e => { if (e && typeof e.preventDefault === 'function') e.preventDefault(); },
    onKeyDown: e => {
      const key = e && e.key;
      if (key === 'Escape') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        closeInsert(true);
        return;
      }
      if (key === 'Tab') return; // 不拦截：让浏览器按自然顺序在可用项/后续控件间移动焦点。
      if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
      const items = enabledInsertItems();
      if (!items.length) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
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
    },
  }, NOTE_INSERT_ITEMS.map(item => h('button', {
    key: item.action, type: 'button', role: 'menuitem',
    className: 'loop-md-tool loop-note-insert-item',
    'data-tool': item.action, 'data-insert-action': item.action,
    title: loopT(item.aria), 'aria-label': loopT(item.aria),
    disabled: !allowed(item.action),
    onMouseDown: e => { if (e && typeof e.preventDefault === 'function') e.preventDefault(); },
    onClick: () => chooseInsert(item.action),
  }, noteToolIcon(item.action), loopT(item.label)))) : null;
  // 「更多」只收低频操作：行内代码、缩进、查找与大纲；常用格式直接摆在工具栏上。
  const formats = h('div', { id: formatId, hidden: !moreOpen, 'data-format-popup': 'true', className: 'loop-note-formats',
    role: 'group', 'aria-label': loopT('note.toolbar.more') },
    group('extras', loopT('note.toolbar.more'), [
      btn(noteToolIcon('codeblock'), 'code', undefined, loopT('note.toolbar.code')),
      btn(noteToolIcon('indent'), 'indent', undefined, loopT('note.toolbar.indentAria')),
      btn(noteToolIcon('outdent'), 'outdent', undefined, loopT('note.toolbar.outdentAria')),
    ]),
    group('assist', loopT('note.toolbar.assist'), [
      btn([noteToolIcon('find'), loopT('note.toolbar.find')], 'find', undefined, loopT('note.toolbar.findAria')),
      btn([noteToolIcon('outline'), loopT('note.toolbar.outline')], 'outline', undefined, loopT('note.toolbar.outlineAria')),
    ]));
  return h('div', { className: 'loop-note-toolbar', role: 'toolbar', 'aria-label': loopT('note.toolbar.aria') },
    group('history', loopT('note.toolbar.history'), [
      btn(noteToolIcon('undo'), 'undo', undefined, loopT('note.toolbar.undo')),
      btn(noteToolIcon('redo'), 'redo', undefined, loopT('note.toolbar.redo')),
    ]),
    group('paint', loopT('note.toolbar.inline'), [
      btn(noteToolIcon('painter'), 'painter', undefined, loopT('note.toolbar.painter')),
      btn(noteToolIcon('clear-format'), 'clear-format', undefined, loopT('note.toolbar.clear')),
    ]),
    group('insert', loopT('note.toolbar.insert'), [
      h('div', {
        key: 'insert-menu', ref: insertRootRef, className: 'loop-note-insert' + (menuOpen ? ' is-open' : ''), 'data-insert-root': 'true',
        onBlur: e => {
          // blur 挂在插入根而不是浮层上：焦点从菜单项→触发按钮→待办等根外控件时也能关闭；
          // 仍根内移动（触发↔菜单项）不关闭。null relatedTarget（如 prompt）交给外部/选择逻辑处理。
          const next = e && e.relatedTarget;
          const root = insertRootRef.current;
          if (!next || !root || typeof root.contains !== 'function') return;
          if (root.contains(next)) return;
          setMenuOpen(false);
        },
      }, insertTrigger, insertPopup),
    ]),
    group('heading', loopT('note.toolbar.heading'), [
      btn(loopT('note.toolbar.paragraph'), 'heading', 0, loopT('note.toolbar.paragraphAria')),
      btn('H1', 'heading', 1, loopT('note.toolbar.h1')),
      btn('H2', 'heading', 2, loopT('note.toolbar.h2')),
      btn('H3', 'heading', 3, loopT('note.toolbar.h3')),
    ]),
    group('inline', loopT('note.toolbar.inline'), [
      btn('B', 'bold', undefined, loopT('note.toolbar.bold'), 'is-bold'),
      btn('I', 'italic', undefined, loopT('note.toolbar.italic'), 'is-italic'),
      btn('U', 'underline', undefined, loopT('note.toolbar.underline'), 'is-underline'),
      btn('S', 'strike', undefined, loopT('note.toolbar.strike'), 'is-strike'),
      btn(noteToolIcon('highlight'), 'highlight', undefined, loopT('note.toolbar.highlight'), 'is-highlight'),
    ]),
    group('blocks', loopT('note.toolbar.blocks'), [
      ...['ul', 'ol', 'task'].map((action, i) => btn(noteToolIcon(action), action, undefined,
        loopT(['note.toolbar.bulletAria', 'note.toolbar.orderedAria', 'note.toolbar.taskAria'][i]))),
    ]),
    h('div', { ref: formatRoot, className: 'loop-note-more' },
      h('button', { ref: formatButton, type: 'button', className: 'loop-md-tool', 'data-tool': 'more', disabled,
        'aria-controls': formatId, 'aria-expanded': moreOpen, 'aria-label': loopT('note.toolbar.more'), title: loopT('note.toolbar.more'),
        onMouseDown: e => e.preventDefault(), onClick: () => { setMenuOpen(false); setExpanded(!moreOpen); },
      }, h('span', null, loopT('note.toolbar.format')), noteToolIcon('more')), formats),
    painter && h('div', { className: 'loop-note-painter-hint', role: 'status' }, loopT(painter === 'locked' ? 'note.toolbar.paintLocked' : 'note.toolbar.paintOnce')),
    inTable && group('table-ops', loopT('note.toolbar.tableOps'), [
      btn(loopT('note.toolbar.rowAdd'), 'row-add', undefined, loopT('note.toolbar.rowAddAria'), 'is-table-op'),
      btn(loopT('note.toolbar.rowDelete'), 'row-delete', undefined, loopT('note.toolbar.rowDeleteAria'), 'is-table-op'),
      btn(loopT('note.toolbar.columnAdd'), 'column-add', undefined, loopT('note.toolbar.columnAddAria'), 'is-table-op'),
      btn(loopT('note.toolbar.columnDelete'), 'column-delete', undefined, loopT('note.toolbar.columnDeleteAria'), 'is-table-op'),
      btn(loopT('note.toolbar.tableDelete'), 'table-delete', undefined, loopT('note.toolbar.tableDeleteAria'), 'is-table-op'),
    ]),
    inTable && group('table-align', loopT('note.toolbar.tableAlign'), [
      btn(loopT('note.toolbar.alignLeft'), 'table-align', 'left', loopT('note.toolbar.alignLeftAria'), 'is-table-op'),
      btn(loopT('note.toolbar.alignCenter'), 'table-align', 'center', loopT('note.toolbar.alignCenterAria'), 'is-table-op'),
      btn(loopT('note.toolbar.alignRight'), 'table-align', 'right', loopT('note.toolbar.alignRightAria'), 'is-table-op'),
    ]));
}

function connectorTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  try { return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

const NOTE_CONNECTOR_PROVIDERS = [
  { id: 'memos', name: 'Memos', state: 'ready', hint: 'note.connector.memosDesc' },
  { id: 'notion', name: 'Notion', state: 'official', hint: 'note.connector.statusOfficial' },
  { id: 'feishu', name: '飞书', state: 'official', hint: 'note.connector.statusOfficial' },
  { id: 'tencent-docs', name: '腾讯文档', state: 'official', hint: 'note.connector.statusOfficial' },
  { id: 'joplin', name: 'Joplin', state: 'planned', hint: 'note.connector.statusPlanned' },
  { id: 'siyuan', name: '思源笔记', state: 'planned', hint: 'note.connector.statusPlanned' },
  { id: 'trilium', name: 'Trilium', state: 'planned', hint: 'note.connector.statusPlanned' },
];

/** 官方连接器导入的开场说明：助手用官方连接器的读取类工具取回页面，整理后逐篇调用 deepstudy_note_import 落盘。 */
function officialImportPrompt(provider, query) {
  const name = provider.name;
  const source = provider.id;
  const ask = String(query || '').trim();
  return [
    '请帮我把 ' + name + ' 里的笔记只读导入 DeepStudy 的「云端」笔记。',
    ask ? '用户指定的范围：' + ask : '用户没有指定范围：请从最近编辑的页面里挑选最值得收藏的 5 篇（跳过空白页、纯数据库视图和模板页）。',
    '',
    '要求：',
    '1. 只用 ' + name + ' 官方连接器提供的读取类工具（工具名以 mcp__' + source + '__ 开头）。若工具列表里只有按需加载入口，先加载搜索、读取类工具；不要加载或调用任何创建、修改、删除、评论类工具，绝不写回 ' + name + '。',
    '2. 逐篇读取页面正文，整理成干净的 Markdown：保留标题层级、列表、待办、引用、代码块、表格；去掉页面图标、封面、评论与重复导航等噪音。',
    '3. 每整理好一篇就调用 deepstudy_note_import 保存一次：title=页面标题；markdown=整理后的正文；source="' + source + '"；sourceKey=页面 URL 或页面 ID（同一页面必须保持一致）；url=页面 URL。',
    '4. 单篇超过约 12 万字符或工具提示超限时，按小节拆成多篇，标题加「（上）/（下）」等后缀，sourceKey 用「页面 ID#part1」这类稳定后缀。',
    '5. deepstudy_note_import 返回 conflict 表示本地笔记被改过、未覆盖：不要重试覆盖，汇总时说明即可；missing-local 表示本地已删除、不自动重建。',
    '6. 全部处理完后用简短中文汇总：新建/更新/已同步各几篇，冲突或跳过几篇及原因。不要粘贴全文。',
    '7. 如果 ' + name + ' 的工具没有出现或授权失效，直接告诉我去 DSH「插件」里重新连接 ' + name + '，不要改用其他来源。',
  ].join('\n');
}

/**
 * 全局外部笔记连接器（Memos 单向导入 + DSH 官方连接器经助手只读导入）。
 * 这个面板不把 token 放到回执里显示；断开连接只断映射，不删除已导入的笔记。
 */
function NoteConnectors({ ctx, onClose, onImported }) {
  const openOfficial = id => {
    const navigation = loopService(ctx, 'pluginNavigation');
    if (typeof navigation?.openSection !== 'function') return setError(loopT('note.connector.officialNote'));
    try {
      navigation.openSection('connectors', 'official:' + id);
    } catch {
      setError(loopT('note.connector.officialNote'));
      return;
    }
    onClose();
  };
  const [official, setOfficial] = useState([]);
  const [officialSel, setOfficialSel] = useState('');
  const [officialQuery, setOfficialQuery] = useState('');
  const [officialStarting, setOfficialStarting] = useState(false);
  const officialStatus = id => official.find(o => o.id === id) || null;
  const selectedOfficial = NOTE_CONNECTOR_PROVIDERS.find(p => p.id === officialSel) || null;
  const selectedOfficialStatus = selectedOfficial ? officialStatus(selectedOfficial.id) : null;
  const startOfficialImport = async () => {
    if (officialStarting || busy || !selectedOfficial || !selectedOfficialStatus) return;
    if (!selectedOfficialStatus.connected) { setError(loopT('note.connector.officialErrNotConnected', { name: selectedOfficial.name })); return; }
    setOfficialStarting(true); setError(''); setNotice('');
    try {
      const data = await loopCall('session', {
        op: 'start', preset: 'learning', titlePrefix: '导入 ' + selectedOfficial.name,
        kickoff: officialImportPrompt(selectedOfficial, officialQuery),
      });
      const sessionId = data && data.sessionId;
      if (!sessionId) throw new Error(loopT('note.connector.officialNoSession'));
      // 会话已在服务端建好并在后台跑；这里最多等 1.8 秒让它出现在会话列表，
      // 等不到就直接让宿主按 id 打开，再不行就关掉面板并提示会话已创建——绝不卡在「正在开启会话…」。
      let opened = false;
      if (typeof studyAreaBringSession === 'function') {
        let timer = 0;
        try {
          opened = await Promise.race([
            Promise.resolve(studyAreaBringSession(ctx, sessionId)).then(() => true),
            new Promise(resolve => { timer = setTimeout(() => resolve(false), 1800); }),
          ]);
        } catch { opened = false; } finally { clearTimeout(timer); }
      }
      if (!opened && typeof studyAreaOpenSession === 'function') {
        try { opened = Boolean(studyAreaOpenSession(ctx, sessionId)); } catch { opened = false; }
      }
      if (!opened && typeof studyAreaToast === 'function') {
        studyAreaToast(loopT('note.connector.officialStarted', { name: selectedOfficial.name }));
      }
      onClose();
    } catch (err) {
      setError(loopT('note.connector.officialErr', { reason: errorText(err) }));
    } finally { setOfficialStarting(false); }
  };
  const [connectors, setConnectors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:5230');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const memosConnector = connectors.find(c => c.provider === 'memos') || null;
  const connected = Boolean(memosConnector);
  const counts = preview && preview.counts ? preview.counts : null;
  const importable = counts ? Number(counts.new || 0) + Number(counts.update || 0) : 0;

  const loadConnectors = useCallback(async () => {
    const data = await notesConnectorsApi();
    const list = Array.isArray(data.connectors) ? data.connectors : [];
    setConnectors(list);
    const officialList = Array.isArray(data.official) ? data.official : [];
    setOfficial(officialList);
    setOfficialSel(prev => prev || ((officialList.find(o => o.connected) || {}).id || ''));
    const memos = list.find(c => c.provider === 'memos');
    if (memos && memos.baseUrl) setBaseUrl(prev => prev === 'http://127.0.0.1:5230' ? memos.baseUrl : prev);
    return list;
  }, []);

  useEffect(() => {
    let stale = false;
    notesConnectorsApi().then(data => {
      if (stale) return;
      const list = Array.isArray(data.connectors) ? data.connectors : [];
      setConnectors(list);
      const officialList = Array.isArray(data.official) ? data.official : [];
      setOfficial(officialList);
      setOfficialSel(prev => prev || ((officialList.find(o => o.connected) || {}).id || ''));
      const memos = list.find(c => c.provider === 'memos');
      if (memos && memos.baseUrl) setBaseUrl(memos.baseUrl);
      setLoading(false);
    }).catch(err => { if (!stale) { setError(errorText(err)); setLoading(false); } });
    return () => { stale = true; };
  }, []);

  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const connect = async () => {
    const url = baseUrl.trim();
    const secret = token.trim();
    if (!url) { setError(loopT('note.connector.errUrl')); return; }
    if (!secret && !connected) { setError(loopT('note.connector.errToken')); return; }
    setBusy('connect'); setError(''); setNotice(''); setResult(null); setPreview(null);
    try {
      const data = await notesConnectorsApi({ operation: 'connect', provider: 'memos', baseUrl: url, token: secret });
      setConnectors(list => {
        const rest = list.filter(c => c.id !== data.connector.id);
        return [...rest, data.connector];
      });
      setToken('');
      setPreview(data.preview || null);
      setNotice(loopT('note.connector.noticeConnected'));
    } catch (err) { setError(errorText(err)); } finally { setBusy(''); }
  };

  const loadPreview = async (connector) => {
    setBusy('preview'); setError(''); setNotice(''); setResult(null);
    try {
      const data = await notesConnectorsApi({ operation: 'preview', connectorId: connector.id });
      setPreview(data.preview || null);
    } catch (err) { setError(errorText(err)); } finally { setBusy(''); }
  };

  const doImport = async (connector) => {
    if (!connector || busy) return;
    setBusy('import'); setError(''); setNotice(''); setResult(null);
    try {
      const data = await notesConnectorsApi({ operation: 'import', connectorId: connector.id, previewId: preview.previewId });
      setResult(data.result || null);
      setConnectors(list => list.map(c => c.id === connector.id ? data.connector : c));
      const moved = (data.result && (data.result.added + data.result.updated)) || 0;
      if (moved > 0 && typeof onImported === 'function') onImported(data.result);
      try {
        const after = await notesConnectorsApi({ operation: 'preview', connectorId: connector.id });
        setPreview(after.preview || null);
      } catch { /* 导入已成功；重新预览失败时保留结果，不把成功误报成失败 */ }
      setNotice(moved > 0 ? loopT('note.connector.noticeImported', { count: moved }) : loopT('note.connector.noticeNothing'));
    } catch (err) {
      if (err.code === 'preview-changed') {
        setPreview(null);
        setError(loopT('note.connector.previewChanged'));
      } else setError(errorText(err));
    } finally { setBusy(''); }
  };

  const disconnect = async (connector) => {
    if (!connector || busy) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(loopT('note.connector.confirmDisconnect'))) return;
    setBusy('disconnect'); setError(''); setNotice(''); setResult(null); setPreview(null);
    try {
      await notesConnectorsApi({ operation: 'disconnect', connectorId: connector.id });
      setConnectors(list => list.filter(c => c.id !== connector.id));
      setToken('');
      setNotice(loopT('note.connector.noticeDisconnected'));
    } catch (err) { setError(errorText(err)); } finally { setBusy(''); }
  };

  return h('div', { className: 'loop-flag-overlay', role: 'presentation' },
    h('section', { className: 'loop-flag-panel loop-connector-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-connector-title' },
      h('div', { className: 'loop-flag-head loop-connector-head' },
        h('div', { className: 'loop-connector-headline' },
          h('div', { className: 'loop-connector-logo-stack', 'aria-hidden': 'true' }, ['memos', 'notion', 'feishu', 'tencent-docs'].map(id => h(LoopBrandLogo, { key: id, id, size: 30 }))),
          h('div', null, h('p', { className: 'loop-kicker' }, 'NOTES CONNECTORS / ' + loopT('note.connector.kicker')), h('h2', { id: 'loop-connector-title' }, loopT('note.connector.title')))),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('note.connector.closeAria'), disabled: Boolean(busy), onClick: onClose }, h(Icon, { name: 'close', size: 20 }))),
      h('p', { className: 'loop-flag-lead' }, loopT('note.connector.lead')),
      h('div', { className: 'loop-connector-providers', 'aria-label': loopT('note.connector.providers') },
        NOTE_CONNECTOR_PROVIDERS.map(provider => {
          const os = provider.state === 'official' ? officialStatus(provider.id) : null;
          const osConnected = Boolean(os && os.connected);
          const osInstalled = Boolean(os && os.installed);
          const selected = provider.state === 'official' && officialSel === provider.id && osConnected;
          const hintKey = osConnected ? 'note.connector.officialReady' : (osInstalled ? 'note.connector.officialNeedAuth' : provider.hint);
          const cardClass = 'loop-connector-provider is-' + provider.state + (osConnected ? ' is-online' : '') + (selected ? ' is-selected' : '');
          if (provider.state === 'official' && osConnected) {
            const choose = () => { setOfficialSel(provider.id); setError(''); };
            return h('div', {
              key: provider.id, className: cardClass, 'data-provider': provider.id,
              role: 'button', tabIndex: 0, 'aria-pressed': selected,
              onClick: choose, onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } },
            },
              h(LoopBrandLogo, { id: provider.id, size: 26 }),
              h('span', { className: 'loop-connector-provider-copy' }, h('strong', null, provider.name), h('span', null, loopT(hintKey))),
              h('span', { className: 'loop-connector-provider-on', role: 'img', 'aria-label': loopT('note.connector.connected'), title: loopT('note.connector.connected') }));
          }
          return h(provider.state === 'official' ? 'button' : 'div', {
            key: provider.id, className: cardClass, 'data-provider': provider.id,
            ...(provider.state === 'official' ? { type: 'button', disabled: Boolean(busy), onClick: () => openOfficial(provider.id) } : {}),
          },
            h(LoopBrandLogo, { id: provider.id, size: 26 }),
            h('span', { className: 'loop-connector-provider-copy' }, h('strong', null, provider.name), h('span', null, loopT(hintKey))),
            provider.state === 'ready' && connected ? h('span', { className: 'loop-connector-provider-on', role: 'img', 'aria-label': loopT('note.connector.connected'), title: loopT('note.connector.connected') }) : null);
        })),
      h('p', { className: 'loop-connector-providers-hint' }, loopT('note.connector.providersHint')),
      error ? h('div', { className: 'loop-connector-notice', role: 'alert' }, h(InlineNotice, { tone: 'error' }, h('span', null, error))) : null,
      notice ? h('div', { className: 'loop-connector-notice', role: 'status' }, h(InlineNotice, { tone: 'ok' }, h('span', null, notice))) : null,
      loading ? h('p', { className: 'loop-connector-loading' }, loopT('note.connector.loading')) : h(React.Fragment, null,
        selectedOfficial && selectedOfficialStatus && selectedOfficialStatus.connected ? h('div', { className: 'loop-connector-card loop-connector-official', 'data-official-provider': selectedOfficial.id },
          h('div', { className: 'loop-connector-card-main' },
            h(LoopBrandLogo, { id: selectedOfficial.id, size: 38 }),
            h('div', null,
              h('div', { className: 'loop-connector-card-title' }, h('span', { className: 'loop-connector-dot', 'aria-hidden': 'true' }), h('strong', null, loopT('note.connector.officialCardTitle', { name: selectedOfficial.name })), h('span', { className: 'loop-connector-badge' }, loopT('note.connector.connected'))),
              h('div', { className: 'loop-connector-meta' }, loopT('note.connector.officialLead', { name: selectedOfficial.name })))),
          h('div', { className: 'loop-connector-official-form' },
            h('label', { className: 'loop-connector-field' }, h('span', null, loopT('note.connector.officialQuery')),
              h('input', { type: 'text', name: 'official-import-query', value: officialQuery, placeholder: loopT('note.connector.officialQueryPh'), autoComplete: 'off', spellCheck: false, disabled: officialStarting || Boolean(busy), onChange: e => setOfficialQuery(e.target.value) })),
            h('div', { className: 'loop-connector-form-foot' },
              h('span', { className: 'loop-connector-hint' }, loopT('note.connector.officialHint')),
              h('span', { className: 'loop-connector-card-actions' },
                h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: Boolean(busy) || officialStarting, onClick: () => openOfficial(selectedOfficial.id) }, loopT('note.connector.officialManage')),
                h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy) || officialStarting, onClick: startOfficialImport }, officialStarting ? loopT('note.connector.officialStarting') : loopT('note.connector.officialStart'))))))
          : null,
        memosConnector ? h('div', { className: 'loop-connector-card' },
          h('div', { className: 'loop-connector-card-main' },
            h(LoopBrandLogo, { id: 'memos', size: 38 }),
            h('div', null,
              h('div', { className: 'loop-connector-card-title' }, h('span', { className: 'loop-connector-dot', 'aria-hidden': 'true' }), h('strong', null, memosConnector.name || 'Memos'), h('span', { className: 'loop-connector-badge' }, loopT('note.connector.connected'))),
              h('div', { className: 'loop-connector-url' }, memosConnector.baseUrl),
              h('div', { className: 'loop-connector-meta' }, memosConnector.lastImportAt ? loopT('note.connector.lastImport', { when: connectorTime(memosConnector.lastImportAt) }) : loopT('note.connector.neverImported')))),
          h('div', { className: 'loop-connector-card-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: () => loadPreview(memosConnector) }, busy === 'preview' ? loopT('note.connector.reading') : loopT('note.connector.read')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: Boolean(busy), onClick: () => disconnect(memosConnector) }, busy === 'disconnect' ? loopT('note.connector.disconnecting') : loopT('note.connector.disconnect'))))
          : h('div', { className: 'loop-connector-empty' }, h(LoopBrandLogo, { id: 'memos', size: 30 }), h('span', null, loopT('note.connector.empty'))),
        h('form', { className: 'loop-connector-form', onSubmit: e => { e.preventDefault(); connect(); } },
          h('div', { className: 'loop-connector-form-title' }, connected ? loopT('note.connector.reconnectTitle') : loopT('note.connector.connectTitle')),
          h('div', { className: 'loop-connector-fields' },
            h('label', { className: 'loop-connector-field' }, h('span', null, loopT('note.connector.baseUrl')),
              h('input', { type: 'text', name: 'memos-base-url', value: baseUrl, placeholder: 'http://127.0.0.1:5230', autoComplete: 'off', spellCheck: false, disabled: Boolean(busy), onChange: e => setBaseUrl(e.target.value) })),
            h('label', { className: 'loop-connector-field' }, h('span', null, loopT('note.connector.token')),
              h('input', { type: 'password', name: 'memos-access-token', value: token, placeholder: connected ? loopT('note.connector.tokenSaved') : loopT('note.connector.tokenPh'), autoComplete: 'off', spellCheck: false, disabled: Boolean(busy), onChange: e => setToken(e.target.value) }))),
          h('div', { className: 'loop-connector-form-foot' },
            h('span', { className: 'loop-connector-hint' }, loopT('note.connector.tokenHint')),
            h('button', { type: 'submit', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy) }, busy === 'connect' ? loopT('note.connector.testing') : (connected ? loopT('note.connector.testUpdate') : loopT('note.connector.testConnect')))),
        preview ? h('div', { className: 'loop-connector-preview' },
          h('div', { className: 'loop-connector-preview-head' },
            h('strong', null, loopT('note.connector.previewTitle')),
            h('span', null, loopT('note.connector.counts', { total: counts.total, new: counts.new, update: counts.update, unchanged: counts.unchanged, conflict: counts.conflict, skipped: counts.skipped }))),
          preview.hasMore ? h('p', { className: 'loop-connector-hint' }, loopT('note.connector.first100')) : null,
          preview.items && preview.items.length ? h('ul', { className: 'loop-connector-list' }, preview.items.slice(0, 12).map(item => {
            const st = CONNECTOR_STATUS_TEXT[item.status] || [item.status, 'skip'];
            return h('li', { key: item.sourceKey, className: 'loop-connector-item' },
              h('div', { className: 'loop-connector-item-main' }, h('strong', null, item.title || loopT('note.connector.unnamed')), h('span', { className: 'loop-connector-item-snippet' }, item.snippet || (item.reason || '')), item.reason && item.status !== 'skipped' ? h('span', { className: 'loop-connector-item-reason' }, item.reason) : null),
              h('span', { className: 'loop-connector-item-side' }, h('span', { className: 'loop-connector-status is-' + st[1] }, loopT(st[0])), h('span', { className: 'loop-connector-chars' }, loopT('note.chars', { count: item.chars }))));
          })) : h('p', { className: 'loop-connector-hint' }, loopT('note.connector.none')),
          preview.items && preview.items.length > 12 ? h('p', { className: 'loop-connector-hint' }, loopT('note.connector.more', { count: preview.items.length - 12 })) : null,
          h('div', { className: 'loop-connector-preview-actions' },
            h('span', { className: 'loop-connector-hint' }, importable > 0 ? loopT('note.connector.willImport', { count: importable }) : loopT('note.connector.nothing')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: Boolean(busy) || importable === 0 || !memosConnector, onClick: () => doImport(memosConnector) }, busy === 'import' ? loopT('note.connector.importing') : loopT('note.connector.importCta', { count: importable })))) : null,
        result ? h('div', { className: 'loop-connector-result', role: 'status' },
          h('strong', null, loopT('note.connector.importDone')),
          h('p', null, loopT('note.connector.result', { added: result.added, updated: result.updated, unchanged: result.unchanged, conflicts: result.conflicts, skipped: result.skipped, failed: result.failed }) + (result.missingLocal ? loopT('note.connector.missingLocal', { count: result.missingLocal }) : '')),
          result.errors && result.errors.length ? h('ul', null, result.errors.slice(0, 5).map((err, i) => h('li', { key: i }, `${err.title}：${err.message}`))) : null,
          result.conflicts > 0 ? h('p', { className: 'loop-connector-hint' }, loopT('note.connector.conflictHint')) : null) : null,
        h('div', { className: 'loop-connector-planned' },
          h('strong', null, loopT('note.connector.next')),
          h('span', null, loopT('note.connector.planned'))),
        h('div', { className: 'loop-connector-foot' },
          h('span', { className: 'loop-connector-hint' }, loopT('note.connector.foot')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: onClose }, loopT('note.connector.done')))))));
}

// 完整页和侧记共用一个编辑器：标题、原文、工具派发、图片与 Markdown 保真门控。
// 外层只负责草稿归属和提交，保存基线不随编辑表面切换而改变。
function useNoteEditor({ editing, draft, setDraft, saving, savingRef, setSaveError, setCopied, flash, assets, setAssets, onCommit, onInsertDirty, compact }) {
  // 侧栏由外层按范围与外部稿件变化挂载。看板则在 begin 时选择模式。
  const [initial] = useState(() => compact ? (compact.source ? { mode: 'source', reason: 'manual' } : notesEditorEntryDecision(draft.markdown)) : null);
  const prefix = compact?.prefix || 'loop-note';
  const [bodyMode, setBodyMode] = useState(initial?.mode || 'visual');
  const [entryReason, setEntryReason] = useState(initial?.reason || '');
  const [engineState, setEngineState] = useState(NOTE_ENGINE_STATE_EMPTY);
  const [insertOpen, setInsertOpen] = useState(false);
  const [formula, setFormula] = useState(null);
  const [link, setLink] = useState(null);
  const pendingInsert = !!(formula || link);
  const linkEdited = !!link && link.value !== link.existing;
  useEffect(() => {
    if (!linkEdited || !onInsertDirty) return;
    onInsertDirty(true);
    return () => onInsertDirty(false);
  }, [linkEdited, onInsertDirty]);
  // 全局语言变更时只重标编辑器常驻 UI，不重建引擎（避免丢草稿/选区）。
  const localeRevision = useLoopLocaleRevision();
  const assetsRef = useRef({});
  assetsRef.current = assets;
  const fileInputRef = useRef(null);
  const imageBusyRef = useRef(false);
  const editorHostRef = useRef(null);
  const engineRef = useRef(null);
  const creatingEngineRef = useRef(false);
  const originalBodyRef = useRef(draft?.markdown || '');
  const bodyEditedRef = useRef(false);
  const sourceRawRef = useRef(draft?.markdown || '');
  const sourceSeedRef = useRef(draft?.markdown || '');
  const draftRef = useRef(null);
  const saveRef = useRef(null);
  // 斜杠菜单里的图片/链接要回到宿主（选文件、问 URL），用 ref 拿最新渲染的派发函数。
  const hostActionRef = useRef(null);
  draftRef.current = draft;

  // 撤销由 Tiptap 或原生文本框管理，不再额外缓存一份无上限的正文快照列表。
  const changeDraft = nextDraft => {
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  };

  const clearEditorSession = () => {
    setFormula(null); setLink(null);
    originalBodyRef.current = '';
    bodyEditedRef.current = false;
    sourceRawRef.current = '';
    setEngineState(NOTE_ENGINE_STATE_EMPTY);
    setInsertOpen(false);
    setEntryReason('');
  };
  const begin = fresh => {
    setFormula(null); setLink(null);
    const decision = notesEditorEntryDecision(fresh.markdown);
    originalBodyRef.current = fresh.markdown;
    bodyEditedRef.current = false;
    sourceRawRef.current = fresh.markdown;
    sourceSeedRef.current = fresh.markdown;
    draftRef.current = fresh;
    setBodyMode(decision.mode);
    setEntryReason(decision.reason);
    setEngineState(NOTE_ENGINE_STATE_EMPTY);
    setInsertOpen(false);
    setDraft(fresh);
  };
  /** 保存：视觉模式最后同步读取引擎；读出失败/引擎缺失/门控失败都保留草稿、不调用保存 API。 */
  const save = async () => {
    const current = draftRef.current;
    if (!current || savingRef.current || saving) return;
    if (pendingInsert) { flash(loopT('note.toolbar.panelPending')); return; }
    if (imageBusyRef.current) { flash(loopT('note.imagePending')); return; }
    const original = originalBodyRef.current;
    let live = current.markdown;
    if (bodyMode === 'visual') {
      const engine = engineRef.current;
      if (!engine || typeof engine.getMarkdown !== 'function') {
        setSaveError(loopT('note.error.editorNotReady'));
        return;
      }
      try {
        const snapshot = engine.getMarkdown();
        if (typeof snapshot !== 'string') {
          setSaveError(loopT('note.error.engineUnreadable'));
          return;
        }
        live = snapshot;
      } catch (error) {
        setSaveError(loopT('note.error.engineUnreadable'));
        return;
      }
    }
    const edited = bodyEditedRef.current === true;
    // 只改标题（edited=false）时 notesFidelityBody 直接返回原文，不调用 roundTrip；
    // 视觉编辑稿必须通过 stable + 逐字往返；原文编辑稿精确保存。
    const engine = engineRef.current;
    const gate = notesEditorGate({ original, draft: live, edited, mode: bodyMode }, engine?.inspectNoteMarkdown ? engine : undefined);
    if (!gate || gate.ok !== true) {
      if (edited && live !== current.markdown) {
        const liveDraft = { ...current, markdown: live };
        draftRef.current = liveDraft;
        setDraft(liveDraft);
      }
      setSaveError(loopT('note.error.gate'));
      return;
    }
    const saveDraft = { ...current, markdown: gate.markdown };
    if (edited && live !== current.markdown) {
      // 保存前同步读到的最后内容也留在草稿里；万一下一步失败/切原文，不丢这段文本。
      draftRef.current = { ...current, markdown: live };
      setDraft(draftRef.current);
    }
    const chars = noteCharCount(saveDraft.markdown);
    if (chars > NOTE_CHAR_LIMIT) { setSaveError(loopT('note.error.tooManyChars', { chars, limit: NOTE_CHAR_LIMIT })); return; }
    const bytes = new TextEncoder().encode(saveDraft.markdown).length;
    if (bytes > 512 * 1024) { setSaveError(loopT('note.error.tooLarge')); return; }
    setInsertOpen(false);
    return onCommit(saveDraft);
  };
  saveRef.current = compact?.conflict ? null : save;

  const copyDraft = async () => {
    const current = draftRef.current || draft;
    if (!current) return;
    let markdown = current.markdown;
    if (bodyEditedRef.current !== true) {
      // 正文没被编辑过：优先用进入编辑时的原文，不让引擎初始化/异常序列化影响复制内容。
      markdown = originalBodyRef.current;
    } else if (bodyMode === 'visual' && engineRef.current) {
      try { const live = engineRef.current.getMarkdown(); if (typeof live === 'string') markdown = live; } catch { /* 用草稿里最后一次序列化 */ }
    }
    try { await navigator.clipboard.writeText((current.title ? '# ' + current.title + '\n\n' : '') + markdown); setCopied(true); setTimeout(() => setCopied(false), 2200); } catch { setCopied(false); }
  };

  /**
   * 视觉编辑的 draft 只由引擎的真实文档事务（onChange）更新；初始化、切状态、纯选区、
   * setEditable 都不写 draft。onState 只影响工具栏可用性，不影响 edited 标记。
   */
  const handleEngineChange = markdown => {
    if (typeof markdown !== 'string' || creatingEngineRef.current) return;
    const prev = draftRef.current;
    if (!prev || prev.markdown === markdown) return;
    bodyEditedRef.current = true;
    changeDraft({ ...prev, markdown });
  };
  const handleEngineState = state => {
    const source = state && typeof state === 'object' ? state : {};
    const commands = source.commands && typeof source.commands === 'object' ? source.commands : {};
    setEngineState({
      inTable: Boolean(source.inTable), tableHeader: Boolean(source.tableHeader),
      canUndo: Boolean(source.canUndo), canRedo: Boolean(source.canRedo),
      editable: Boolean(source.editable),
      canDeleteRow: Boolean(source.canDeleteRow), canDeleteColumn: Boolean(source.canDeleteColumn),
      painter: source.painter || '', active: source.active || {},
      commands: { ...commands },
    });
  };
  // 「插入」菜单只在编辑中/视觉模式/非保存中/至少有一个插入命令可用时保持打开；否则自动关闭。
  const insertCommandsAvailable = NOTE_INSERT_ACTIONS.some(action => engineState.commands && engineState.commands[action] === true);
  useEffect(() => {
    if (insertOpen && (!editing || bodyMode !== 'visual' || saving || !insertCommandsAvailable)) setInsertOpen(false);
  }, [insertOpen, editing, bodyMode, saving, insertCommandsAvailable]);

  // 编辑器生命周期：每个「编辑中 + 视觉模式 + 笔记 id」只建一个引擎；离开编辑或切到原文即 destroy。
  // 创建期间屏蔽 onChange（防止初始化序列化污染草稿）；创建失败自动退回可编辑原文，不阻断写入。
  useEffect(() => {
    if (!editing || !draft || bodyMode !== 'visual') return undefined;
    const host = editorHostRef.current;
    const vendor = notesEditorVendor();
    if (!host || !vendor || typeof vendor.createNoteEngine !== 'function') {
      setBodyMode('source'); setEntryReason('engine-unavailable'); setEngineState(NOTE_ENGINE_STATE_EMPTY);
      return undefined;
    }
    let cancelled = false;
    let engine = null;
    creatingEngineRef.current = true;
    try {
      engine = vendor.createNoteEngine({
        element: host,
        markdown: draftRef.current.markdown,
        assets: assetsRef.current,
        renderFormula: typeof noteRenderFormula === 'function' ? noteRenderFormula : undefined,
        onChange: markdown => { if (!cancelled) handleEngineChange(markdown); },
        onState: state => { if (!cancelled) handleEngineState(state); },
        onSave: () => { const fn = saveRef.current; if (typeof fn === 'function') fn(); },
        onHostAction: (action, arg) => {
          if (cancelled || savingRef.current) return false;
          if (action === 'formula') {
            if (imageBusyRef.current) { flash(loopT('note.imagePending')); return false; }
            setInsertOpen(false); setFormula(arg); return true;
          }
          const fn = hostActionRef.current;
          return typeof fn === 'function' ? fn(action, arg) === true : false;
        },
        t: loopT,
      });
    } catch (error) {
      creatingEngineRef.current = false;
      setBodyMode('source'); setEntryReason('engine-failed'); setEngineState(NOTE_ENGINE_STATE_EMPTY);
      return undefined;
    }
    creatingEngineRef.current = false;
    if (!engine || typeof engine.getMarkdown !== 'function' || typeof engine.command !== 'function') {
      try { if (engine && typeof engine.destroy === 'function') engine.destroy(); } catch { /* ignore */ }
      setBodyMode('source'); setEntryReason('engine-failed'); setEngineState(NOTE_ENGINE_STATE_EMPTY);
      return undefined;
    }
    engineRef.current = engine;
    return () => {
      cancelled = true;
      if (engineRef.current === engine) engineRef.current = null;
      try { if (typeof engine.destroy === 'function') engine.destroy(); } catch { /* 销毁失败不阻断离开编辑 */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, draft && draft.id, bodyMode]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || bodyMode !== 'visual' || typeof engine.setTranslator !== 'function') return;
    try { engine.setTranslator(loopT); } catch { /* 语言切换失败时保持原语言 */ }
  }, [localeRevision, bodyMode, editing, draft && draft.id]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || bodyMode !== 'visual' || typeof engine.setEditable !== 'function') return;
    try { engine.setEditable(!saving && !pendingInsert); } catch { /* 引擎只读切换失败时仍由命令返回 false 兜底 */ }
  }, [saving, pendingInsert, bodyMode, editing, draft && draft.id]);

  const finishInsert = (action, value) => {
    const engine = engineRef.current;
    if (!engine || savingRef.current || !pendingInsert) return false;
    engine.setEditable(true);
    if (action && !engine.command(action, value)) { engine.setEditable(false); return false; }
    setFormula(null); setLink(null); flash('');
    if (!action) editorHostRef.current?.querySelector?.('.tiptap')?.focus({ preventScroll: true });
    return true;
  };
  const applyLink = () => {
    const url = link.value.trim();
    let valid = false;
    try { valid = /^https?:\/\//i.test(url) && !!new URL(url).hostname; } catch { /* 允许在原位更正 */ }
    if (!valid) setLink({ ...link, error: 'note.alert.linkScheme' });
    else if (!finishInsert('link', url)) setLink({ ...link, error: 'note.error.linkSelection' });
  };
  const linkKeys = e => {
    if (e.nativeEvent?.isComposing || e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishInsert(); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyLink(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation(); setLink({ ...link, error: 'note.toolbar.panelPending' });
    }
  };

  // 图片粘贴/拖入：ProseMirror 的 paste 只吃文本，图片文件必须在宿主捕获阶段接住。
  useEffect(() => {
    const host = editorHostRef.current;
    if (!host || !editing || bodyMode !== 'visual') return undefined;
    const grab = event => {
      const data = event && (event.clipboardData || event.dataTransfer);
      const files = data && data.files ? Array.from(data.files) : [];
      const file = files.find(isNoteImageFile);
      if (!file) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      void insertImageFile(file);
    };
    const onDragOver = event => {
      const data = event && event.dataTransfer;
      const items = data && data.items ? Array.from(data.items) : [];
      if (!items.some(item => item.kind === 'file' && /^image\/(png|jpeg|webp)$/i.test(String(item.type || '')))) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
    };
    host.addEventListener('paste', grab, true);
    host.addEventListener('drop', grab, true);
    host.addEventListener('dragover', onDragOver, true);
    return () => {
      host.removeEventListener('paste', grab, true);
      host.removeEventListener('drop', grab, true);
      host.removeEventListener('dragover', onDragOver, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, draft && draft.id, bodyMode]);

  const switchToSource = reason => {
    const current = draftRef.current || draft;
    if (!current || savingRef.current || pendingInsert) return;
    if (imageBusyRef.current) { flash(loopT('note.imagePending')); return; }
    // 只换编辑表面：不重新序列化、不改 draft。draft 已由 onChange / 原文 input 保持最新。
    sourceRawRef.current = current.markdown;
    sourceSeedRef.current = current.markdown;
    compact?.onModeChange(true);
    setBodyMode('source');
    setEntryReason(reason || 'manual');
    setInsertOpen(false);
    setEngineState(NOTE_ENGINE_STATE_EMPTY);
  };
  const switchToVisual = () => {
    const current = draftRef.current;
    if (!current || savingRef.current) return;
    if (notesEditorEntryDecision(current.markdown).mode !== 'visual') {
      setSaveError(loopT('note.visualBlocked'));
      return;
    }
    // 若建引擎失败，原文退路也从当前稿重开。切模式不重设保存基线和正文编辑标记。
    sourceSeedRef.current = current.markdown;
    compact?.onModeChange(false);
    setSaveError(''); setEntryReason(''); setBodyMode('visual');
  };
  const handleSourceInput = event => {
    const nextValue = event && event.target ? event.target.value : '';
    const previousRaw = sourceRawRef.current;
    const nextRaw = typeof notesApplySourceEdit === 'function' ? notesApplySourceEdit(previousRaw, nextValue) : nextValue;
    if (nextRaw === previousRaw) return;
    sourceRawRef.current = nextRaw;
    bodyEditedRef.current = true;
    const prev = draftRef.current;
    if (!prev || prev.markdown === nextRaw) return;
    changeDraft({ ...prev, markdown: nextRaw });
  };

  /**
   * 插入一张本地图片：先落成笔记库资源（type:'image'，data URL），再把
   * `deepstudy-asset:<id>` 交给引擎。落库失败就不插，避免正文里出现一条
   * 指向不存在资源的引用。
   */
  const insertImageFile = async file => {
    if (!file || imageBusyRef.current || pendingInsert) return false;
    if (!editing || bodyMode !== 'visual' || savingRef.current) { flash(loopT('note.error.imageVisualOnly')); return false; }
    if (!isNoteImageFile(file)) { flash(loopT('note.error.imageType')); return false; }
    if (Number(file.size) > NOTE_IMAGE_MAX_BYTES) { flash(loopT('note.error.imageTooBig')); return false; }
    const engine = engineRef.current;
    if (!engine || typeof engine.command !== 'function') { flash(loopT('note.error.editorWaiting')); return false; }
    imageBusyRef.current = true;
    try {
      const dataUrl = await noteReadImageFile(file);
      if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(dataUrl)) { flash(loopT('note.error.imageFormat')); return false; }
      const size = await noteImageSize(dataUrl);
      if (size && size.width > 0 && size.height > 0
        && (size.width > NOTE_IMAGE_MAX_DIMENSION || size.height > NOTE_IMAGE_MAX_DIMENSION || size.width * size.height > NOTE_IMAGE_MAX_PIXELS)) {
        flash(loopT('note.error.imageDimension'));
        return false;
      }
      const id = 'pic-' + uid().toLowerCase().replace(/[^a-z0-9-]/g, '');
      const resource = { id, type: 'image', mime: String(file.type || ''), bytes: Number(file.size) || 0, src: dataUrl };
      if (size && size.width > 0 && size.height > 0) { resource.width = size.width; resource.height = size.height; }
      const body = await notesApi({ operation: 'resource', resource, expectedVersion: null });
      if (engine !== engineRef.current || savingRef.current) return false;
      if (typeof deskNoteBook !== 'undefined') deskNoteBook.received(body);
      if (compact) publishDeskNote(body);
      else setAssets(prev => ({ ...prev, [id]: dataUrl }));
      if (typeof engine.registerAssets === 'function') engine.registerAssets({ [id]: dataUrl });
      const inserted = engine.command('image', 'deepstudy-asset:' + id) === true;
      if (!inserted) {
        flash(loopT('note.notice.imageUnplaced'));
        return false;
      }
      flash(loopT('note.notice.imageInserted'));
      return true;
    } catch (error) {
      flash(errorText(error));
      return false;
    } finally {
      imageBusyRef.current = false;
    }
  };

  const pickImage = () => {
    const input = fileInputRef.current;
    if (!input || typeof input.click !== 'function') return false;
    input.value = '';
    input.click();
    return true;
  };

  /** 所有格式/表格按钮统一派发给引擎；不再直接改 DOM。返回是否真的执行成功。 */
  const applyToolbar = (action, arg) => {
    const current = draftRef.current || draft;
    if (!current || savingRef.current || saving) return false;
    if (bodyMode !== 'visual') return false;
    const engine = engineRef.current;
    if (!engine || typeof engine.command !== 'function') return false;
    if (action === 'image') return pickImage();
    if (action === 'link') {
      if (pendingInsert || imageBusyRef.current) return false;
      const existing = engine.linkHref?.() || '';
      setInsertOpen(false); setLink({ value: existing, existing, error: '' });
      return true;
    }
    switch (action) {
      case 'undo':
      case 'redo':
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strike':
      case 'highlight':
      case 'code':
      case 'heading':
      case 'quote':
      case 'ul':
      case 'ol':
      case 'task':
      case 'codeblock':
      case 'hr':
      case 'indent':
      case 'outdent':
        return engine.command(action, arg) === true;
      case 'table': {
        const ok = engine.command('table') === true;
        if (!ok) flash(loopT('note.error.tablePlacement'));
        return ok;
      }
      case 'row-add':
      case 'column-add':
      case 'table-delete': {
        const ok = engine.command(action) === true;
        if (!ok) flash(loopT('note.error.tableCursor'));
        return ok;
      }
      case 'table-align': {
        const ok = engine.command('table-align', arg) === true;
        if (!ok) flash(loopT('note.error.tableAlignCursor'));
        return ok;
      }
      case 'row-delete': {
        const ok = engine.command('row-delete') === true;
        if (!ok) {
          flash(engineState.tableHeader ? loopT('note.error.rowDeleteHeader') : loopT('note.error.rowDeleteCursor'));
        }
        return ok;
      }
      case 'column-delete': {
        const ok = engine.command('column-delete') === true;
        if (!ok) flash(loopT('note.error.columnDeleteCursor'));
        return ok;
      }
      default: return engine.command(action, arg) === true;
    }
  };
  hostActionRef.current = applyToolbar;

  const shortcut = e => {
    if (e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 's') return;
    e.preventDefault(); e.stopPropagation?.();
    return saveRef.current?.();
  };
  const modeSwitch = editing && draft && h(React.Fragment, null,
    h('span', { className: 'loop-note-direct-hint' + (bodyMode === 'source' ? ' is-source' : '') }, bodyMode === 'source' ? loopT('note.sourceMode') : loopT('note.visualMode')),
    bodyMode === 'visual' ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-note-source-toggle', title: loopT('note.sourceToggleTitle'), 'aria-label': loopT('note.sourceToggleAria'), disabled: saving || pendingInsert, onClick: () => switchToSource('manual') }, noteToolIcon('codeblock'), loopT('note.sourceToggle'))
      : h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-note-visual-toggle', disabled: saving, onClick: switchToVisual }, loopT('note.switchVisual')));
  const fields = editing && draft ? h(React.Fragment, null,
          h('label', { className: 'loop-note-titlelabel', htmlFor: prefix + '-title' }, loopT('note.titleLabel')),
          h('input', { id: prefix + '-title', className: 'loop-note-title', type: 'text', value: draft.title, maxLength: 200, placeholder: compact?.titlePlaceholder || loopT('note.titlePlaceholder'), disabled: saving, onChange: e => changeDraft({ ...draftRef.current, title: e.target.value }), onKeyDown: shortcut }),
          h('label', { className: 'loop-note-titlelabel', htmlFor: prefix + (bodyMode === 'source' ? '-source' : '-body') }, bodyMode === 'source' ? loopT('note.bodySourceLabel') : loopT('note.bodyVisualLabel')),
          bodyMode === 'source' ? h(React.Fragment, null,
            h('p', { className: 'loop-note-mode-banner', role: 'note' }, notesSourceNotice(entryReason)),
            h('div', { className: 'loop-note-source-wrap', 'data-note-surface': 'source' },
              h('textarea', {
                key: draft.id, id: prefix + '-source', className: 'loop-note-body loop-note-source-editor',
                'data-note-surface': 'source',
                'aria-label': loopT('note.sourceAria'),
                defaultValue: sourceSeedRef.current, spellCheck: false, disabled: saving,
                onInput: handleSourceInput,
                'aria-keyshortcuts': 'Control+S Meta+S', onKeyDown: shortcut,
              })))
            : h(React.Fragment, null,
              h(NoteToolbar, { onAction: applyToolbar, disabled: saving || pendingInsert, canUndo: Boolean(engineState.canUndo), canRedo: Boolean(engineState.canRedo), active: engineState.active, painter: engineState.painter, inTable: engineState.inTable, commands: engineState.commands, insertOpen, onInsertOpenChange: setInsertOpen, prefix }),
              formula && h(NoteFormulaPanel, { key: formula.token, initial: formula, onDirty: onInsertDirty, onApply: value => finishInsert('formula', value), onCancel: () => finishInsert() }),
              link && h('div', { className: 'loop-note-link-panel', role: 'group', 'aria-label': loopT('note.insert.link'),
                onKeyDown: e => { if (e.key === 'Escape') linkKeys(e); } },
                h('input', { type: 'url', autoFocus: true, spellCheck: false, autoComplete: 'off', dir: 'ltr', maxLength: 4096,
                  'aria-label': loopT('note.prompt.linkUrl'), 'aria-invalid': !!link.error, 'aria-describedby': link.error ? prefix + '-url-error' : undefined,
                  placeholder: 'https://', value: link.value, onChange: e => setLink({ ...link, value: e.target.value, error: '' }), onKeyDown: linkKeys }),
                link.error && h('span', { id: prefix + '-url-error', role: 'alert' }, loopT(link.error)),
                link.existing && h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-text', 'data-link-remove': 'true', onClick: () => finishInsert('unlink') }, loopT('note.toolbar.unlink')),
                h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-text', onClick: () => finishInsert() }, loopT('note.cancel')),
                h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-primary', onClick: applyLink, disabled: !link.value.trim() }, loopT('note.toolbar.apply'))),
              h('input', {
                ref: fileInputRef, type: 'file', className: 'loop-note-image-input',
                accept: 'image/png,image/jpeg,image/webp', tabIndex: -1, 'aria-hidden': 'true',
                onChange: e => {
                  const input = e && e.target;
                  const file = input && input.files ? input.files[0] : null;
                  if (file) void insertImageFile(file);
                  if (input) input.value = '';
                },
              }),
              engineState.inTable && h('p', { className: 'loop-note-table-hint is-in-table', role: 'note' },
                h('kbd', null, 'Tab'), loopT('note.tableHint.nextCell'), h('kbd', null, 'Shift+Tab'), loopT('note.tableHint.prevCell'), h('kbd', null, 'Tab'), loopT('note.tableHint.newRow'), h('kbd', null, 'Escape'), loopT('note.tableHint.exit')),
              h('div', { className: 'loop-note-rich-wrap', 'data-note-surface': 'visual' },
                h('div', {
                  id: prefix + '-body', ref: editorHostRef, className: 'loop-note-engine', 'data-note-engine': 'tiptap',
                  onKeyDown: e => { if (e.defaultPrevented && (e.ctrlKey || e.metaKey)) e.stopPropagation(); },
                })))) : null;
  return { begin, clearEditorSession, bodyMode, switchToSource, fields, modeSwitch, save, copyDraft };
}

function NotesView({ ctx, guardRef, areas = [], onReturn, active = true, openRequest = null, refreshSignal = 0 }) {
  const [notes, setNotes] = useState([]);
  const [versions, setVersions] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [insertDirty, setInsertDirty] = useState(false);
  const [draft, setDraft] = useState(null);
  const [baseline, setBaseline] = useState('');
  const [query, setQuery] = useState('');
  const [noteScope, setNoteScope] = useState('all');
  const [trashView, setTrashView] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [deleteAsk, setDeleteAsk] = useState(null);
  const [copied, setCopied] = useState(false);
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  // 笔记库里的图片资源（id → data URL）：供编辑器与阅读态显示，正文保留原始引用。
  const [assets, setAssets] = useState({});
  const noticeTimer = useRef(null);
  const listRef = useRef(null);
  const searchRef = useRef(null);
  const returnToList = useRef('');
  useEffect(() => {
    if (!returnToList.current || selectedId) return;
    const previous = Array.from(listRef.current?.querySelectorAll('button[data-note-id]') || []).find(el => el.dataset.noteId === returnToList.current);
    (previous || searchRef.current)?.focus();
    returnToList.current = '';
  }, [selectedId]);
  const editBaseRef = useRef(null);
  const savingRef = useRef(false);
  const flash = useCallback(message => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 4200);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  const applySnapshot = useCallback((body, mode) => {
    const snap = notesSnapshot(body);
    setNotes(snap.notes); setVersions(snap.versions); setAssets(snap.assets);
    if (mode === 'initial') { setSelectedId(null); setEditing(false); setDraft(null); setBaseline(''); }
  }, []);

  const refresh = useCallback(async (mode) => {
    try {
      const body = await notesApi();
      applySnapshot(body, mode);
      return body;
    } catch (error) { throw error; }
  }, [applySnapshot]);

  useEffect(() => {
    let stale = false;
    setLoading(true); setLoadError('');
    notesApi().then(body => { if (stale) return; applySnapshot(body, 'initial'); setLoading(false); }).catch(error => { if (stale) return; setLoadError(errorText(error)); setLoading(false); });
    return () => { stale = true; };
  }, [applySnapshot]);

  // 顶栏「刷新当前页」：只重读快照，不切换选中的笔记（applySnapshot 对非 initial 模式保留选中与草稿）
  useEffect(() => { if (!refreshSignal) return; void refresh().catch(() => {}); }, [refreshSignal, refresh]);
  useEffect(() => {
    const receive = ({ resource, version }) => {
      if (resource.type === 'image') {
        setAssets(prev => ({ ...prev, [resource.id]: resource.src }));
        return;
      }
      setNotes(list => [resource, ...list.filter(n => n.id !== resource.id)]);
      setVersions(v => ({ ...v, [resource.id]: version }));
    };
    deskNoteListeners.add(receive);
    return () => deskNoteListeners.delete(receive);
  }, []);

  // 从「今日」摘录的错题笔记：重新读取宿主真实数据、并入当前快照，再翻开这一张。
  // 若这张笔记刚在别处被编辑过，这里不会覆盖服务端版本或草稿，只选中最新内容。
  const openNonce = openRequest && openRequest.nonce;
  useEffect(() => {
    if (!openRequest || !openRequest.id) return undefined;
    let stale = false;
    notesApi().then(body => {
      if (stale) return;
      // 迟到的 GET 返回时，用户可能已经在编辑面里写了未保存草稿（或正在保存）：
      // 此时不能切换笔记/清空草稿；保留当前草稿，提示用户稍后从入口重新打开。
      if (dirtyRef.current || savingRef.current) {
        flash(loopT('note.notice.openBusy'));
        return;
      }
      applySnapshot(body, 'merge');
      setTrashView(false); setSelectedId(openRequest.id); setEditing(false); setDraft(null); setBaseline('');
      setSaveError(''); setConflict(null); setPendingAction(null); setDeleteAsk(null); setCopied(false);
      if (body && typeof body.resources === 'object' && body.resources && body.resources[openRequest.id]) flash(openRequest.extracted ? loopT('note.notice.openedExtracted') : loopT('note.notice.opened'));
    }).catch(error => { if (!stale) setSaveError(errorText(error)); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNonce]);

  const selected = useMemo(() => notes.find(n => n.id === selectedId) || null, [notes, selectedId]);
  const normalizedDraft = draft ? { id: draft.id, title: draft.title, markdown: draft.markdown } : null;
  const isDirty = Boolean(editing && (insertDirty || (normalizedDraft && JSON.stringify(normalizedDraft) !== baseline)));
  const dirtyRef = useRef(isDirty); dirtyRef.current = isDirty;

  useEffect(() => {
    if (!guardRef) return undefined;
    guardRef.current = continuation => {
      if (!active || !dirtyRef.current) return false;
      setPendingAction({ kind: 'leave', run: continuation });
      return true;
    };
    return () => { if (guardRef && guardRef.current) guardRef.current = null; };
  }, [guardRef, active]);

  useEffect(() => {
    if (!isDirty) return undefined;
    const guard = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [isDirty]);

  const enterEditor = (fresh, existing = null) => {
    setFocusMode(false);
    editBaseRef.current = noteEditBase(existing, versions);
    begin(fresh);
    setBaseline(JSON.stringify(fresh)); setEditing(true);
    setSaveError(''); setConflict(null); setCopied(false);
  };
  const doSelect = note => {
    clearEditorSession();
    setSelectedId(note.id); setEditing(false); setDraft(null); setBaseline(''); setSaveError(''); setConflict(null); setCopied(false); flash('');
  };
  const doNew = () => {
    const id = 'note-' + uid().toLowerCase().replace(/[^a-z0-9-]/g, '');
    const fresh = { id, title: '', markdown: '' };
    setSelectedId(null); setTrashView(false); setBaseline('');
    enterEditor(fresh);
    flash('');
  };
  const doView = () => { clearEditorSession(); setEditing(false); setDraft(null); setBaseline(''); setSaveError(''); setConflict(null); };
  const doTrash = async ({ note, expectedVersion }) => {
    setBusyId(note.id); setSaveError(''); setNotice('');
    try {
      const resource = { ...note, trashed: true };
      const body = await notesApi({ operation: 'resource', resource, expectedVersion });
      if (typeof deskNoteBook !== 'undefined') deskNoteBook.received(body);
      setVersions(v => ({ ...v, [note.id]: body.version }));
      setNotes(list => list.map(n => n.id === note.id ? body.resource : n));
      if (selectedId === note.id) { setSelectedId(null); setEditing(false); setDraft(null); }
      flash(loopT('note.notice.trashed'));
    } catch (error) {
      if (error instanceof LoopClientError && error.status === 409) {
        try { await refresh(); setSaveError(loopT('note.notice.trashConflict')); }
        catch (refreshError) { setSaveError(errorText(refreshError)); }
      } else setSaveError(errorText(error));
    } finally { setBusyId(null); setDeleteAsk(null); }
  };
  const doRestore = async note => {
    setBusyId(note.id); setSaveError(''); setNotice('');
    try {
      const resource = { ...note }; delete resource.trashed;
      const expected = Object.prototype.hasOwnProperty.call(versions, note.id) ? versions[note.id] : null;
      const body = await notesApi({ operation: 'resource', resource, expectedVersion: expected });
      if (typeof deskNoteBook !== 'undefined') deskNoteBook.received(body);
      setVersions(v => ({ ...v, [note.id]: body.version }));
      setNotes(list => list.map(n => n.id === note.id ? body.resource : n));
      flash(loopT('note.notice.restored'));
    } catch (error) {
      if (error instanceof LoopClientError && error.status === 409) {
        try { await refresh(); setSaveError(loopT('note.notice.restoreConflict')); }
        catch (refreshError) { setSaveError(errorText(refreshError)); }
      } else setSaveError(errorText(error));
    } finally { setBusyId(null); }
  };
  const execute = action => {
    if (!action) return;
    if (action.kind === 'select') doSelect(action.note);
    else if (action.kind === 'new') doNew();
    else if (action.kind === 'view') doView();
    else if (action.kind === 'cancel-new') doView();
    else if (action.kind === 'trash') setDeleteAsk({ note: action.note, expectedVersion: versions[action.note.id] });
    else if (action.kind === 'leave') { dirtyRef.current = false; action.run(); }
  };
  const attempt = action => {
    if (isDirty) setPendingAction(action); else execute(action);
  };
  const beginEdit = () => {
    if (!selected) return;
    const fresh = { id: selected.id, title: selected.title || '', markdown: selected.markdown || '' };
    enterEditor(fresh, selected);
  };

  const saveToBoard = async saveDraft => {
    setSaving(true); savingRef.current = true; setSaveError(''); setConflict(null); setNotice('');
    try {
      const body = await notesApi(editBaseRef.current(saveDraft));
      if (typeof deskNoteBook !== 'undefined') deskNoteBook.received(body);
      const savedNote = body.resource;
      setVersions(v => ({ ...v, [saveDraft.id]: body.version }));
      setNotes(list => [savedNote, ...list.filter(n => n.id !== savedNote.id)]);
      clearEditorSession();
      setSelectedId(savedNote.id); setEditing(false); setDraft(null); setBaseline(''); setCopied(false);
      flash(loopT('note.notice.saved'));
    } catch (error) {
      if (error instanceof LoopClientError && error.status === 409) {
        try {
          const freshBody = await notesApi();
          const freshSnap = notesSnapshot(freshBody);
          const currentNote = freshSnap.notes.find(n => n.id === saveDraft.id) || null;
          if (currentNote && !currentNote.trashed && sameNoteContent(currentNote, saveDraft)) {
            setNotes(freshSnap.notes); setVersions(freshSnap.versions);
            clearEditorSession();
            setSelectedId(currentNote.id); setEditing(false); setDraft(null); setBaseline('');
            flash(loopT('note.notice.saved'));
          } else {
            applySnapshot(freshBody, 'merge');
            // 仅在展示了冲突内容后，用户再次保存才可用该版作为新基线。
            if (currentNote && !currentNote.trashed) editBaseRef.current = noteEditBase(currentNote, freshSnap.versions);
            setConflict({ current: currentNote, at: Date.now() });
          }
        } catch (reloadError) {
          setSaveError(loopT('note.error.reloadFailed', { error: errorText(error), reload: errorText(reloadError) }));
        }
      } else {
        setSaveError(loopT('note.error.saveFailed', { error: errorText(error) }));
      }
    } finally { savingRef.current = false; setSaving(false); }
  };
  const { begin, clearEditorSession, bodyMode, switchToSource, fields, modeSwitch, save, copyDraft } = useNoteEditor({
    editing, draft, setDraft, saving, savingRef, setSaveError, setCopied, flash, assets, setAssets, onCommit: saveToBoard, onInsertDirty: setInsertDirty,
  });
  const activeList = notes.filter(n => trashView ? n.trashed === true : n.trashed !== true);
  const trashCount = notes.filter(n => n.trashed === true).length;
  const localCount = activeList.filter(n => noteSourceInfo(n).kind === 'local').length;
  const cloudCount = activeList.length - localCount;
  const effectiveScope = trashView ? 'all' : noteScope;
  const scopeList = effectiveScope === 'all' ? activeList : activeList.filter(n => noteSourceInfo(n).kind === effectiveScope);
  const q = query.trim().toLowerCase();
  const matches = value => String(value || '').toLowerCase().includes(q);
  const filtered = scopeList.filter(n => !q || matches(n.title) || matches(n.markdown)
    || n.associations?.some(a => matches(a.title) || matches(a.subject) || matches(a.node)));
  const hasEditor = editing || Boolean(selected);
  const chars = draft ? noteCharCount(draft.markdown) : 0;

  if (loading) return h('div', { className: 'loop-notes loop-state-page' }, h(Spinner, { label: loopT('note.loading') }));
  if (loadError && !notes.length) return h('div', { className: 'loop-notes loop-state-page' }, h(InlineNotice, { tone: 'error' }, h('strong', null, loopT('note.loadTitle')), h('p', null, loadError)), h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => { setLoading(true); setLoadError(''); refresh('initial').then(() => setLoading(false)).catch(err => { setLoadError(errorText(err)); setLoading(false); }); } }, loopT('note.retry')));

  return h('div', { className: 'loop-notes' + (hasEditor ? ' has-editor' : '') + (editing && focusMode ? ' is-writing' : '') },
    h('aside', { className: 'loop-notes-listpane', 'aria-label': loopT('note.listAria') },
      h('div', { className: 'loop-notes-listhead' },
        h('h2', null, loopT('tab.notes')),
        h('div', { className: 'loop-notes-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-new-note', onClick: () => attempt({ kind: 'new' }) }, h(Icon, { name: 'plus', size: 19 }), loopT('note.new')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-open-connectors', onClick: () => setConnectorsOpen(true) }, h(Icon, { name: 'notes', size: 17 }), loopT('note.connect')))),
      h('label', { className: 'loop-search', htmlFor: 'loop-note-search' },
        h('input', { id: 'loop-note-search', type: 'search', ref: searchRef, value: query,
          'aria-label': trashView ? loopT('note.searchTrash') : loopT('note.searchSources'),
          placeholder: trashView ? loopT('note.searchTrash') : loopT('note.searchSources'),
          onChange: e => setQuery(e.target.value) })),
      !trashView ? h('div', { className: 'loop-note-scope-tabs', role: 'group', 'aria-label': loopT('note.scope.aria') },
        [['all', loopT('note.scope.all'), activeList.length], ['local', loopT('note.scope.local'), localCount], ['cloud', loopT('note.scope.cloud'), cloudCount]].map(([id, label, count]) =>
          h('button', { key: id, type: 'button', className: 'loop-note-scope-tab' + (noteScope === id ? ' is-active' : ''), 'aria-pressed': noteScope === id, onClick: () => { setNoteScope(id); setSaveError(''); } },
            id === 'local' ? h(Icon, { name: 'notes', size: 14 }) : id === 'cloud' ? h(Icon, { name: 'network', size: 14 }) : null,
            h('span', null, label), h('span', { className: 'loop-note-scope-count' }, String(count))))) : null,
      h('div', { className: 'loop-notes-listmeta' },
        h('span', { role: 'status' }, loopT(trashView ? 'note.trashMeta' : 'note.listMeta', { count: scopeList.length }) + (q ? loopT('note.listMetaFound', { count: filtered.length }) : '')),
        trashCount > 0 || trashView ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => { setTrashView(v => !v); setNoteScope('all'); setQuery(''); setSaveError(''); } }, trashView ? loopT('note.backToList') : loopT('note.trashMetaShort', { count: trashCount })) : null),
      h('div', { className: 'loop-note-list', ref: listRef },
        filtered.length ? filtered.map(n => {
          const active = !editing && selectedId === n.id;
          const origin = noteSourceInfo(n);
          const source = n.associations?.find(a => matches(a.title) || matches(a.subject) || matches(a.node)) || n.associations?.[0];
          const sourceLabel = source && [source.subject, source.title || source.node].filter(Boolean).join(' / ');
          const titleRow = h('span', { className: 'loop-note-item-title' },
            h('strong', null, n.title || loopT('note.untitled')),
            origin.kind === 'cloud' ? h('span', { className: 'loop-note-cloud-tag', title: loopT('note.scope.cloudFrom', { source: origin.label }) }, h(LoopBrandLogo, { id: origin.brand, size: 13 }), h('span', { className: 'loop-note-cloud-tag-copy' }, origin.label)) : null);
          return trashView
            ? h('article', { key: n.id, className: 'loop-note-item is-trash' },
              h('div', { className: 'loop-note-item-main' }, titleRow, h('p', null, noteSnippet(n.markdown))),
              h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: busyId === n.id, onClick: () => doRestore(n) }, busyId === n.id ? loopT('note.restoring') : loopT('note.restore')))
            : h('button', { key: n.id, type: 'button', 'data-note-id': n.id, className: 'loop-note-item' + (active ? ' is-active' : ''), 'aria-current': active ? 'true' : undefined, onClick: () => attempt({ kind: 'select', note: n }) },
              h('span', { className: 'loop-note-item-main' }, titleRow, h('span', { className: 'loop-note-snippet' }, noteSnippet(n.markdown).slice(0, 180)),
                sourceLabel ? h('span', { className: 'loop-note-origin', title: sourceLabel }, h(Icon, { name: 'courses', size: 14 }), sourceLabel) : null),
              h('span', { className: 'loop-note-item-count' }, loopT('note.chars', { count: noteCharCount(n.markdown) })));
        }) : h('div', { className: 'loop-note-filter-empty' },
          h('p', null, q ? loopT('note.emptySearch') : trashView ? loopT('note.emptyTrash') : effectiveScope === 'cloud' ? loopT('note.scope.cloudEmpty') : effectiveScope === 'local' ? loopT('note.scope.localEmpty') : loopT('note.emptyList')),
          q ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => { setQuery(''); searchRef.current?.focus(); } }, loopT('note.clearSearch'))
            : !trashView && effectiveScope === 'cloud' && cloudCount === 0 ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => setConnectorsOpen(true) }, h(LoopBrandLogo, { id: 'memos', size: 16 }), loopT('note.scope.connectCloud'))
            : !trashView && effectiveScope === 'local' && localCount === 0 ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', onClick: () => attempt({ kind: 'new' }) }, h(Icon, { name: 'plus', size: 16 }), loopT('note.scope.newLocal')) : null))),
    h('main', { className: 'loop-notes-editorpane', 'aria-label': loopT('note.bodyAria') },
      notice ? h('div', { className: 'loop-note-toast', role: 'status' }, h(Icon, { name: 'check', size: 17 }), notice) : null,
      saveError ? h('div', { className: 'loop-note-errorwrap' }, h(InlineNotice, { tone: 'error' },
        h('span', null, saveError),
        editing && bodyMode === 'visual' ? h('div', { className: 'loop-note-error-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm loop-note-gate-source', disabled: saving, onClick: () => switchToSource('gate') }, loopT('note.switchSourceGate'))) : null)) : null,
      !editing && !selected ? h('div', { className: 'loop-note-blank' },
        h('div', { className: 'loop-note-blank-art' }, h(Icon, { name: 'notes', size: 40 })),
        h('h2', null, loopT('note.blankTitle')),
              h('p', null, loopT('note.blankBody')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => attempt({ kind: 'new' }) }, h(Icon, { name: 'plus', size: 18 }), loopT('note.new')))
        : editing && draft ? h('div', { className: 'loop-note-editor', 'data-note-mode': bodyMode },
          h('div', { className: 'loop-note-editor-top' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-note-mobile-back', onClick: () => attempt(selected ? { kind: 'view' } : { kind: 'cancel-new' }) }, h(Icon, { name: 'back', size: 17 }), loopT('note.back')),
            h('div', { className: 'loop-note-editor-status' },
              h('span', { className: 'loop-note-editstate' }, h('i', { className: isDirty ? 'is-dirty' : '' }), isDirty ? loopT('note.unsaved') : (selected ? loopT('note.saved') : loopT('note.newNote'))),
              modeSwitch,
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', 'data-note-focus': 'true',
                title: loopT(focusMode ? 'note.focusExit' : 'note.focus'), 'aria-label': loopT('note.focus'), 'aria-pressed': focusMode,
                onMouseDown: e => e.preventDefault(), onClick: () => setFocusMode(v => !v) }, noteToolIcon(focusMode ? 'restore' : 'focus')))),
          conflict ? h('div', { className: 'loop-note-conflict', role: 'alert' },
            h(Icon, { name: 'alert', size: 20 }),
            h('div', null, h('strong', null, loopT('note.conflict.title')), h('p', null, loopT('note.conflict.body')),
              conflict.current ? h('details', null, h('summary', null, loopT('note.conflict.showServer')), h('pre', null, (conflict.current.title ? conflict.current.title + '\n\n' : '') + (conflict.current.markdown || loopT('note.conflict.empty')))) : null,
              h('div', { className: 'loop-inline-actions' },
                conflict.current ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => { const current = conflict.current; if (current.trashed) { setEditing(false); setDraft(null); setConflict(null); flash(loopT('note.conflict.serverTrashed')); } else doSelect(current); } }, loopT('note.conflict.adopt')) : null,
                h('span', { className: 'loop-note-conflict-hint' }, loopT('note.conflict.hint'))))) : null,
          fields,
          h('div', { className: 'loop-note-editor-foot' },
            h('div', { className: 'loop-note-counts' }, h('span', { className: chars > NOTE_CHAR_LIMIT ? 'is-over' : '' }, loopT('note.charsLimit', { count: chars, limit: NOTE_CHAR_LIMIT })), h('span', null, loopT('note.saveHint'))),
            h('div', { className: 'loop-inline-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: saving, onClick: copyDraft }, h(Icon, { name: copied ? 'check' : 'copy', size: 16 }), copied ? loopT('note.copied') : loopT('note.copy')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: saving, onClick: () => attempt(selected ? { kind: 'view' } : { kind: 'cancel-new' }) }, loopT('note.cancel')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving, onClick: save }, saving ? h(React.Fragment, null, h('span', { className: 'loop-spinner loop-spinner-small', 'aria-hidden': 'true' }), loopT('note.saving')) : h(React.Fragment, null, h(Icon, { name: 'save', size: 18 }), loopT('note.save'))))))
        : selected ? h('article', { className: 'loop-note-view' },
          h('div', { className: 'loop-note-editor-top' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-note-mobile-back', onClick: () => { returnToList.current = selected.id; setSelectedId(null); } }, h(Icon, { name: 'back', size: 17 }), loopT('note.back')),
            h('span', { className: 'loop-note-viewstate' }, h(Icon, { name: 'check', size: 15 }), loopT('note.saved')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', onClick: beginEdit }, h(Icon, { name: 'edit', size: 16 }), loopT('note.edit'))),
          noteSourceInfo(selected).kind === 'cloud' ? h('div', { className: 'loop-note-cloud-origin' },
            h(LoopBrandLogo, { id: noteSourceInfo(selected).brand, size: 18 }),
            h('span', null, loopT('note.scope.cloudFrom', { source: noteSourceInfo(selected).label }))) : null,
          h('h1', { className: 'loop-note-view-title' }, selected.title || loopT('note.untitled')),
          selected.associations && selected.associations.length ? h('div', { className: 'loop-note-assoc' }, selected.associations.map((a, i) => {
            const target = onReturn && deskNoteTarget(a,areas);
            const label = [a.title || a.subject, a.node].filter(Boolean).join(' · ');
            return target ? h('button',{key:i,type:'button',className:'loop-btn loop-btn-text loop-btn-sm loop-desk-return',
              onClick:()=>onReturn(target)},h(Icon,{name:'courses',size:16}),loopT('desk.back')+' · '+label)
              : h(Pill, { key: i, tone: 'quiet' }, label);
          })) : null,
          selected.markdown && selected.markdown.trim() ? h('div', { className: 'loop-note-viewbody' }, h(MarkdownView, { source: noteInlineAssets(selected.markdown, assets), allowRemoteImages: false })) : h('p', { className: 'loop-note-viewempty' }, loopT('note.viewEmpty')),
          h('footer', { className: 'loop-note-viewfoot' },
            h('span', { className: 'loop-note-counts' }, loopT('note.charsMarkdown', { count: noteCharCount(selected.markdown) })),
            h('div', { className: 'loop-inline-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-ghost-danger', disabled: busyId === selected.id, onClick: () => attempt({ kind: 'trash', note: selected }) }, h(Icon, { name: 'trash', size: 17 }), loopT('note.trashAction')))))
        : null),
    pendingAction && pendingAction.kind !== 'trash' ? h('div', { className: 'loop-flag-overlay', role: 'presentation' },
      h('section', { className: 'loop-flag-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-note-leave-title' },
        h('div', { className: 'loop-flag-head' }, h('div', null, h('p', { className: 'loop-kicker' }, loopT('note.leave.kicker')), h('h2', { id: 'loop-note-leave-title' }, pendingAction.kind === 'leave' ? loopT('note.leave.title') : loopT('note.leave.titleAlt'))), h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('note.leave.closeAria'), onClick: () => setPendingAction(null) }, h(Icon, { name: 'close', size: 20 }))),
        h('p', { className: 'loop-flag-lead' }, loopT('note.leave.body')),
        h('div', { className: 'loop-flag-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => setPendingAction(null) }, loopT('note.leave.stay')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-ghost-danger', onClick: () => { const action = pendingAction; setPendingAction(null); execute(action); } }, loopT('note.leave.discard'))))) : null,
    deleteAsk ? h('div', { className: 'loop-flag-overlay', role: 'presentation' },
      h('section', { className: 'loop-flag-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-note-delete-title' },
        h('div', { className: 'loop-flag-head' }, h('div', null, h('p', { className: 'loop-kicker' }, loopT('note.delete.kicker')), h('h2', { id: 'loop-note-delete-title' }, loopT('note.delete.title'))), h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('note.delete.closeAria'), onClick: () => setDeleteAsk(null) }, h(Icon, { name: 'close', size: 20 }))),
        h('p', { className: 'loop-flag-lead' }, loopT('note.delete.body', { title: deleteAsk.note.title || loopT('note.untitled') })),
        h('div', { className: 'loop-flag-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => setDeleteAsk(null) }, loopT('note.delete.cancel')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-danger', onClick: () => doTrash(deleteAsk) }, loopT('note.delete.confirm'))))) : null,
    connectorsOpen ? h(NoteConnectors, { ctx,
      onClose: () => setConnectorsOpen(false),
      onImported: result => {
        refresh('merge').catch(() => {});
        const moved = result ? Number(result.added || 0) + Number(result.updated || 0) : 0;
        if (moved > 0) flash(loopT('note.notice.imported', { count: moved }));
      },
    }) : null);
}

export { NotesView, NoteToolbar, notesEditorVendor, notesEditorRoundTrip, notesEditorSourceReason, notesEditorEntryDecision, notesEditorEntryMode, notesEditorGate, notesSourceNotice, noteEditBase };
