if (typeof LOOP_ZH !== 'undefined') {
  Object.assign(LOOP_ZH, {
    'deskNotes.quick': '学习区随记', 'deskNotes.quickTitle': '随记标题（可选）',
    'deskNotes.quickBody': '记下想法，或从对话中摘录…',
    'deskNotes.restored': '已恢复草稿，尚未保存', 'deskNotes.invalid': '请确认当前学习区。',
    'deskNotes.emptyArea': '保存后的随记会列在这里。',
    'deskNotes.body': '写下想法，或从课文中摘录…',
    'deskNotes.lesson': '本节笔记（{count}）', 'deskNotes.area': '学习区笔记（{count}）',
    'deskNotes.open': '打开完整笔记', 'deskNotes.refresh': '刷新笔记',
    'deskNotes.discard': '放弃这份未保存的草稿？', 'deskNotes.copy': '另存为新笔记',
    'deskNotes.conflict': '原笔记已变更。草稿仍在，可另存为新笔记，或取消编辑后查看最新版。',
    'deskNotes.empty': '还没有关联笔记。', 'deskNotes.saved': '已保存，打开完整笔记',
  });
  Object.assign(LOOP_EN, {
    'deskNotes.quick': 'Area note', 'deskNotes.quickTitle': 'Note title (optional)',
    'deskNotes.quickBody': 'Write a thought or clip text from the conversation…',
    'deskNotes.restored': 'Draft restored, not saved yet', 'deskNotes.invalid': 'Check your study area.',
    'deskNotes.emptyArea': 'Your saved notes will appear here.',
    'deskNotes.body': 'Write a thought or clip text from the lesson…',
    'deskNotes.lesson': 'Lesson notes ({count})', 'deskNotes.area': 'Study area notes ({count})',
    'deskNotes.open': 'Open full note', 'deskNotes.refresh': 'Refresh notes',
    'deskNotes.discard': 'Discard this unsaved draft?', 'deskNotes.copy': 'Save as a new note',
    'deskNotes.conflict': 'The original changed. Your draft is still here. Save a copy or cancel editing to see the latest version.',
    'deskNotes.empty': 'No linked notes yet.', 'deskNotes.saved': 'Saved. Open full note',
  });
}

function deskNoteAssociation(scope) {
  if (!scope || ![scope.area, scope.subjectSlug, scope.nodeId].every(v => typeof v === 'string' && v.trim())) return null;
  const ref = { workspace: scope.area, subject: scope.subjectSlug, node: scope.nodeId };
  if (scope.title) ref.title = scope.title;
  return ref;
}

// 随记仅使用笔记库已有的 source 元数据。按完整路径精确匹配，不靠标题、前缀或本机偏好识别。
const DESK_NOTE_SOURCE = 'deepstudy:area:v1:';
function deskQuickSource(scope) {
  if (typeof scope?.area !== 'string' || !scope.area.trim() || scope.subjectSlug != null || scope.nodeId != null) return null;
  return DESK_NOTE_SOURCE + scope.area;
}

// 两个入口在同一工厂内共用。刷新只保留侧栏笔记/草稿引用的图片，不将草稿写入偏好。
function createDeskNotes(api, makeId, onSaved, page = globalThis.window) {
  const drafts = new Map(), listeners = new Set(), lastSeeds = new Map();
  const key = s => JSON.stringify([s.area, s.subjectSlug, s.nodeId]);
  const draft = s => drafts.get(key(s));
  let notes = [], versions = {}, assets = {}, revision = 0, request = 0, loading = false, loadError = null;
  // 页签收起会卸载编辑控件。关闭保护跟随未保存草稿，而不是当前可见的组件。
  let guarding = false, generation = 0;
  const guard = event => { event.preventDefault(); if (typeof event.returnValue === 'string') event.returnValue = ''; };
  const notify = (scope, writer) => {
    const dirty = [...drafts.values()].some(d => d.dirty);
    if (dirty !== guarding) {
      if (dirty) page?.addEventListener('beforeunload', guard);
      else page?.removeEventListener('beforeunload', guard);
      guarding = dirty;
    }
    revision++;
    for (const listener of listeners) listener(scope && key(scope), writer);
  };
  function dispose() {
    generation++; request++;
    drafts.clear(); listeners.clear(); lastSeeds.clear();
    notes = []; versions = {}; assets = {}; loading = false; loadError = null;
    notify();
  }
  function list(scope) {
    const ref = deskNoteAssociation(scope);
    const source = deskQuickSource(scope);
    if (!ref && !source) return [];
    return notes.filter(n => {
      if (n.trashed || n.type !== 'note' || typeof n.markdown !== 'string') return false;
      if (!n.associations?.length) return !!source && !n.origin && n.source === source;
      return n.associations.some(a => a.workspace === scope.area && (!ref || (a.subject === ref.subject && a.node === ref.node)));
    });
  }
  async function refresh() {
    const id = ++request;
    loading = true; loadError = null; notify();
    try {
      const body = await api();
      if (request !== id) return;
      notes = Object.values(body.resources).filter(n => n.type === 'note' && (n.associations?.length || n.source?.startsWith(DESK_NOTE_SOURCE)));
      versions = body.resourceVersions;
      const next = {};
      for (const note of notes.concat(Array.from(drafts.values(), d => d.resource))) {
        for (const match of (note.markdown || '').matchAll(/deepstudy-asset:([a-z0-9-]{1,96})/g)) {
          const image = body.resources[match[1]];
          if (image?.type === 'image' && image.src) next[match[1]] = image.src;
          else if (assets[match[1]]) next[match[1]] = assets[match[1]];
        }
      }
      assets = next;
    } catch (error) { if (request === id) loadError = error; }
    finally { if (request === id) { loading = false; notify(); } }
  }
  function received({ resource, version }, changedScope) {
    if (resource.type === 'image') {
      assets = { ...assets, [resource.id]: resource.src };
      return;
    }
    notes = [resource, ...notes.filter(n => n.id !== resource.id)];
    versions = { ...versions, [resource.id]: version };
    notify(changedScope);
    if (loading) void refresh(); // 不能让写入前的 GET 回执抹掉新稿。
  }
  function edit(scope, id) {
    const resource = list(scope).find(n => n.id === id);
    if (!resource || !versions[id] || draft(scope)) return;
    drafts.set(key(scope), { resource, expectedVersion: versions[id] });
    notify(scope);
  }
  function change(scope, patch, writer, sourceMode) {
    const old = draft(scope), ref = deskNoteAssociation(scope);
    const source = deskQuickSource(scope);
    if (!old && !ref && !source) return;
    const link = ref ? { associations: [ref] } : { source };
    const base = old || { resource: { type: 'note', id: makeId(), markdown: '', ...link }, expectedVersion: null };
    drafts.set(key(scope), { ...base, resource: { ...base.resource, ...patch }, sourceMode: sourceMode ?? base.sourceMode, dirty: true, error: null });
    notify(scope, writer);
  }
  function seed(scope, input) {
    if ((!deskNoteAssociation(scope) && !deskQuickSource(scope)) || input?.nonce == null || !input.text?.trim() || lastSeeds.get(key(scope)) === input.nonce) return;
    lastSeeds.set(key(scope), input.nonce);
    const prev = draft(scope)?.resource.markdown || '';
    const quote = input.text.split(/\r\n?|\n/).map(line => '> ' + line).join('\n');
    change(scope, { markdown: prev ? prev + '\n\n' + quote : quote });
  }
  function discard(scope) {
    if (draft(scope)?.saving) return;
    drafts.delete(key(scope)); notify(scope);
  }
  async function save(scope, copy = false) {
    const started = generation;
    const current = draft(scope);
    if (!current?.dirty || current.saving || (!!current.conflict !== copy)) return;
    const resource = { ...current.resource };
    if (!resource.markdown.trim() && !resource.title?.trim()) return;
    if (!resource.title?.trim()) delete resource.title;
    if (copy) resource.id = makeId();
    const expectedVersion = copy ? null : current.expectedVersion;
    drafts.set(key(scope), { ...current, saving: true, error: null }); notify();
    let body;
    try {
      body = await api({ operation: 'resource', resource, expectedVersion });
      if (started !== generation) return;
    } catch (error) {
      if (started !== generation) return;
      const conflict = current.conflict || error.status === 409;
      drafts.set(key(scope), { ...draft(scope), saving: false, conflict, error: error.status === 409 ? null : error });
      if (error.status === 409) void refresh(); else notify();
      return;
    }
    // 在途摘录或另一入口的新输入仍属下一稿，沿用本次回执，不能清空或重复新建。
    const latest = draft(scope);
    if (latest.resource === current.resource) drafts.delete(key(scope));
    else drafts.set(key(scope), { resource: { ...latest.resource, id: body.resource.id }, expectedVersion: body.version, dirty: true, sourceMode: latest.sourceMode });
    received(body, scope);
    if (onSaved) onSaved(body);
    return body.resource.id;
  }
  return { draft, list, edit, change, seed, discard, save, received, refresh, dispose,
    get assets() { return assets; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    get revision() { return revision; }, get loading() { return loading; }, get loadError() { return loadError; } };
}

const deskNoteBook = createDeskNotes(payload => notesApi(payload), () => 'note-' + uid(), body => publishDeskNote(body));

// 只适配侧栏草稿与提交，编辑器生命周期、命令、格式检查均由看板提供。
function DeskNoteEditor({ book, scope, writer, restored, onSaved, onInsertDirty, guardInsert }) {
  const [prefix] = useState(() => 'loop-dn-' + uid());
  const [notice, flash] = useState('');
  const [saveError, setSaveError] = useState('');
  const [copied, setCopied] = useState(false);
  const entry = book.draft(scope);
  const item = entry?.resource;
  const quick = !!deskQuickSource(scope);
  const saving = !!entry?.saving;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const source = useRef(!!entry?.sourceMode);
  const seen = useRef(item);
  const canSave = entry?.dirty && !saving && !!(item.markdown.trim() || item.title?.trim());
  const setDraft = next => {
    if (book.draft(scope)?.resource !== seen.current) return;
    book.change(scope, { markdown: next.markdown, title: next.title }, writer, source.current);
    seen.current = book.draft(scope)?.resource;
    setSaveError(''); flash('');
  };
  const onCommit = async next => {
    const current = book.draft(scope);
    if (!current?.dirty || current.resource !== seen.current || current.resource.markdown !== next.markdown) return;
    const id = await book.save(scope, !!current.conflict);
    if (id) onSaved(id);
  };
  const { fields, modeSwitch, save, copyDraft, bodyMode } = useNoteEditor({
    editing: true, draft: { id: prefix, title: item?.title || '', markdown: item?.markdown || '' },
    setDraft, saving, savingRef, setSaveError, setCopied, flash, assets: book.assets, onCommit, onInsertDirty,
    compact: { prefix, conflict: !!entry?.conflict, source: source.current, onModeChange: next => { source.current = next; },
      titlePlaceholder: quick ? loopT('deskNotes.quickTitle') : '' },
  });
  const cancel = () => {
    if (guardInsert?.current?.()) return;
    if (!entry.dirty || window.confirm(loopT('deskNotes.discard'))) book.discard(scope);
  };
  return h('div', { className: 'loop-dn-editor loop-note-editor', 'data-note-mode': bodyMode,
    style: { '--loop-dn-placeholder': JSON.stringify(loopT(quick ? 'deskNotes.quickBody' : 'deskNotes.body')) } },
    h('div', { className: 'loop-note-editor-status' }, modeSwitch),
    fields,
    notice ? h('p', { className: 'loop-dn-hint', role: 'status' }, notice) : null,
    entry?.conflict ? h('p', { role: 'alert' }, loopT('deskNotes.conflict')) : null,
    saveError || entry?.error ? h('p', { role: 'alert' }, saveError || errorText(entry.error)) : null,
    h('div', { className: 'loop-dn-tools' },
      h('span', { role: 'status', 'data-dirty': !!entry?.dirty }, entry?.dirty
        ? loopT(restored === item ? 'deskNotes.restored' : 'note.unsaved')
        : item ? loopT('note.edit') : loopT(quick ? 'deskNotes.quick' : 'note.newNote')),
      entry ? h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-text', disabled: saving, onClick: copyDraft }, copied ? loopT('note.copied') : loopT('note.copy')) : null,
      entry ? h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-text', disabled: saving, onClick: cancel }, loopT('note.cancel')) : null,
      h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-primary', disabled: !canSave, onClick: save },
        saving ? loopT('note.saving') : entry?.conflict ? loopT('deskNotes.copy') : loopT('note.save'))));
}

function StudyDeskNotes({ scope = {}, onOpenNote, seed, onSeedUsed, guardInsert }) {
  useLoopLocaleRevision();
  const book = deskNoteBook;
  const [, update] = useState(0);
  const [receipt, setReceipt] = useState(null);
  const writer = useRef({}).current;
  const [epoch, resetEditor] = useState(0);
  const [pending, setPending] = useState(false);
  const [warn, setWarn] = useState(false);
  useEffect(() => {
    if (!pending) { setWarn(false); return; }
    const stop = event => { event.preventDefault(); event.returnValue = ''; };
    if (guardInsert) guardInsert.current = () => { setWarn(true); return true; };
    window.addEventListener('beforeunload', stop);
    return () => {
      if (guardInsert) guardInsert.current = null;
      window.removeEventListener('beforeunload', stop);
    };
  }, [guardInsert, pending]);
  const ref = deskNoteAssociation(scope);
  const quick = !!deskQuickSource(scope);
  const scopeId = JSON.stringify([scope.area, scope.subjectSlug, scope.nodeId]);
  const draft = book.draft(scope);
  const item = draft?.resource;
  // 只在重开侧栏或切回原范围时提示恢复，首次键入不误报。
  const restored = useMemo(() => draft?.dirty ? item : null, [scopeId]);
  const notes = book.list(scope);
  // 只在收到另一编辑器/摘录的正文、切稿或提交后换文档；本人输入不能重置选区和撤销栈。
  useEffect(() => book.subscribe((changed, by) => {
    if (changed === scopeId && by !== writer) resetEditor(n => n + 1);
    update(book.revision);
  }), [book, scopeId, writer]);
  useEffect(() => { if (scope.area) void book.refresh(); }, [scopeId]);
  useEffect(() => {
    if ((!ref && !quick) || seed?.nonce == null) return;
    if (pending) { setWarn(true); return; }
    book.seed(scope, seed);
    if (onSeedUsed) onSeedUsed(seed.nonce);
  }, [scopeId, seed?.nonce, pending]);
  const saved = !draft && receipt?.scopeId === scopeId && notes.some(n => n.id === receipt.id);
  return h('section', { className: 'loop-desk-notes', 'aria-label': loopT('note.listAria') },
    !ref && !quick ? h('p', { className: 'loop-dn-hint' }, loopT('deskNotes.invalid')) :
      h(DeskNoteEditor, { key: scopeId + ':' + epoch, scope, book, writer, restored, guardInsert, onInsertDirty: setPending, onSaved: id => setReceipt({ scopeId, id }) }),
    pending && warn && h('p', { role: 'alert' }, loopT('note.toolbar.panelPending')),
    saved ? h('div', { role: 'status' }, onOpenNote
      ? h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-text', onClick: () => onOpenNote(receipt.id) }, loopT('deskNotes.saved'))
      : loopT('note.saved')) : null,
    h('div', { className: 'loop-dn-heading' },
      h('strong', null, loopT(ref ? 'deskNotes.lesson' : 'deskNotes.area', { count: notes.length })),
      h('button', { type: 'button', className: 'loop-icon-btn loop-icon-btn-sm', disabled: book.loading,
        'aria-label': loopT('deskNotes.refresh'), title: loopT('deskNotes.refresh'), onClick: book.refresh }, h(Icon, { name: 'refresh', size: 15 }))),
    book.loadError ? h('p', { role: 'alert' }, errorText(book.loadError)) : null,
    !notes.length && !book.loadError ? h('p', { className: 'loop-dn-hint', role: 'status' }, loopT(book.loading ? 'note.loading' : quick ? 'deskNotes.emptyArea' : 'deskNotes.empty')) : null,
    notes.map(note => {
      const title = note.title || loopT('note.untitled');
      const open = () => onOpenNote(note.id);
      return h('div', { key: note.id, className: 'loop-dn-row', 'data-current': item?.id === note.id },
        h('button', { type: 'button', className: 'loop-dn-item', disabled: !!draft || pending,
          'aria-label': loopT('note.edit') + ': ' + title,
          onClick: () => book.edit(scope, note.id) },
          h('strong', null, title), h('span', null, noteSnippet(note.markdown.slice(0, 400)))),
        onOpenNote ? h('button', { type: 'button', className: 'loop-icon-btn loop-icon-btn-sm', 'aria-label': loopT('deskNotes.open') + ': ' + title,
          title: loopT('deskNotes.open'), onClick: open }, h(Icon, { name: 'arrow', size: 16 })) : null);
    }));
}

export { createDeskNotes, deskNoteAssociation };
