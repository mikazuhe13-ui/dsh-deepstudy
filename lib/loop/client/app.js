const LOOP_DEFAULT_VIEW = 'panorama';
const LOOP_VIEWS = [
  { id: 'panorama', icon: 'panorama' },
  { id: 'today', icon: 'today' },
  { id: 'courses', icon: 'courses' },
  { id: 'practice', icon: 'target' },
  { id: 'calendar', icon: 'calendar' },
  { id: 'notes', icon: 'notes' },
  { id: 'knowledge', icon: 'network' },
  { id: 'favorites', icon: 'bookmark' },
];
// 通用设置：启动页可固定到某个页签，默认跟随上次停留的页签。
const LOOP_STARTUP_VIEWS = ['last', ...LOOP_VIEWS.map(item => item.id)];
const LOOP_PRACTICE_TABS = ['sets', 'mistakes'];
function loopStartupChoice() {
  const saved = readPrefs().startupView;
  return LOOP_STARTUP_VIEWS.includes(saved) ? saved : 'last';
}
function loopPracticeTabChoice() {
  const saved = readPrefs().practiceTab;
  return LOOP_PRACTICE_TABS.includes(saved) ? saved : 'sets';
}
// 主面板与左侧「学习区」共用同一个页面选择：主面板是唯一改动者，侧栏只读取并请求切换。
const loopViewStore = { view: LOOP_DEFAULT_VIEW, reviewing: false, navigate: null, listeners: new Set() };
const loopSavedView = readPrefs().view;
if (LOOP_VIEWS.some(item => item.id === loopSavedView)) loopViewStore.view = loopSavedView;
const loopStartupPref = readPrefs().startupView;
if (LOOP_VIEWS.some(item => item.id === loopStartupPref)) loopViewStore.view = loopStartupPref;
function notifyLoopView() {
  for (const listener of [...loopViewStore.listeners]) {
    try { listener(); } catch { /* 侧栏出问题不影响主面板 */ }
  }
}
function useLoopViewState() {
  const [state, setState] = useState(() => ({ view: loopViewStore.view, reviewing: loopViewStore.reviewing }));
  useEffect(() => {
    const update = () => setState({ view: loopViewStore.view, reviewing: loopViewStore.reviewing });
    loopViewStore.listeners.add(update);
    update();
    return () => { loopViewStore.listeners.delete(update); };
  }, []);
  return state;
}
function loopGoToView(next) {
  if (!LOOP_VIEWS.some(item => item.id === next)) return;
  if (loopViewStore.reviewing) return;
  if (typeof loopViewStore.navigate === 'function') { loopViewStore.navigate(next); return; }
  if (loopViewStore.view === next) return;
  writePrefs({ view: next });
  loopViewStore.view = next;
  notifyLoopView();
}

function LoopTabs({ view, onNavigate }) {
  const strip = useRef(null);
  const [edges,setEdges] = useState(0);
  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    setEdges((el.scrollLeft > 1 ? 1 : 0) | (el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? 2 : 0));
  },[]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const tab = el.querySelector('[aria-selected="true"]');
      if (tab) {
        const box = tab.getBoundingClientRect(), bounds = el.getBoundingClientRect();
        if (box.left < bounds.left) el.scrollLeft += box.left - bounds.left;
        else if (box.right > bounds.right) el.scrollLeft += box.right - bounds.right;
      }
      measure();
    });
    observer.observe(el);
    for (const tab of el.children) observer.observe(tab);
    return () => observer.disconnect();
  },[measure]);
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[view]);
  const scroll = dir => {
    const el = strip.current;
    if (el) el.scrollBy({left: dir * Math.max(96,el.clientWidth * .72)});
  };
  const arrow = dir => h('button',{type:'button',className:'loop-icon-btn loop-nav-step',
    'aria-label':loopT(dir<0?'nav.previous':'nav.more'), disabled: !(edges & (dir<0 ? 1 : 2)),
    onClick:()=>scroll(dir)},h(Icon,{name:'chevron',size:16}));
  return h('div',{className:'loop-nav-strip'},edges ? arrow(-1) : null,
    h('div', { ref:strip, onScroll:measure, className: 'loop-tabs', role: 'tablist', 'aria-label': loopT('nav.aria') }, LOOP_VIEWS.map((item,index) => {
      const active = view === item.id;
      const onKeyDown = e => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const next = deskTabIndex(index,LOOP_VIEWS.length,e.key);
        if (next < 0) return;
        e.preventDefault();
        strip.current?.children[next]?.focus();
        onNavigate(LOOP_VIEWS[next].id);
      };
      return h('button', { key: item.id, id:'loop-nav-'+item.id, type: 'button', role: 'tab', tabIndex:active?0:-1,
        'aria-controls':'loop-page-'+item.id,'aria-selected': active ? 'true' : 'false', className: 'loop-tab' + (active ? ' is-active' : ''), onKeyDown, onClick: () => onNavigate(item.id) },
        h(Icon, { name: item.icon, size: 16 }),
        h('span', null, loopT('tab.' + item.id)));
    })),edges ? arrow(1) : null);
}

// Leave expensive library pages cold until first use. Once visited keep their
// local search, date, and draft state while moving among this area's tabs.
function StudyPage({id, view, lazy = false, children}) {
  const visible = id === view;
  const [visited,setVisited] = useState(!lazy || visible);
  useEffect(()=>{ if (visible && !visited) setVisited(true); },[visible,visited]);
  return h('div',{className:'loop-view loop-view-'+id+(visible?' is-active':' is-hidden'),
    role:'tabpanel',id:'loop-page-'+id,'aria-labelledby':'loop-nav-'+id,hidden:!visible},
    visible || visited ? children : null);
}

function CoachDialog({ state, onClose, onOpenSession }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (!state) return null;
  const prompt = state.prompt || (state.ok
    ? loopT('coach.promptOk', { skill: state.skillTitle || '' })
    : loopT('coach.promptPlain'));
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 2200); } catch { setCopied(false); }
  };
  return h('div', { className: 'loop-flag-overlay loop-coach-overlay', role: 'presentation' },
    h('section', { className: 'loop-coach-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-coach-title' },
      h('div', { className: 'loop-flag-head' },
        h('div', null, h('p', { className: 'loop-kicker' }, state.ok ? loopT('coach.kickerOk') : loopT('coach.kickerFail')), h('h2', { id: 'loop-coach-title' }, state.ok ? loopT('coach.titleOk') : loopT('coach.titleFail'))),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('coach.closeAria'), onClick: onClose }, h(Icon, { name: 'close', size: 20 }))),
      h('div', { className: 'loop-coach-mark' }, h(LoopMark, { size: 52 })),
      state.ok ? h(React.Fragment, null,
        state.free ? h('p',{className:'loop-coach-lead'},state.skillTitle,' · ',loopT('drill.chatNote')) : h('p', { className: 'loop-coach-lead' }, loopT('coach.leadBefore', { title: state.title ? loopT('coach.leadTitle', { title: state.title }) : '' }), h('strong', null, state.skillTitle || loopT('coach.skillFallback')), loopT('coach.leadAfter')),
        !state.free && h('ol', { className: 'loop-coach-steps' },
          h('li', null, loopT('coach.step1')),
          h('li', null, loopT('coach.step2')),
          h('li', null, loopT('coach.step3'))),
        h('div', { className: 'loop-flag-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => { onClose(); if (onOpenSession) onOpenSession(state.sessionId); } }, h(Icon, { name: 'send', size: 18 }), loopT('coach.openSession')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onClose }, loopT('coach.later'))))
        : h(React.Fragment, null,
          h('p', { className: 'loop-coach-lead' }, state.reason || loopT('coach.failReason'), loopT('coach.failLeadAfter')),
          h('pre', { className: 'loop-coach-prompt' }, prompt),
          h('div', { className: 'loop-flag-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: copy }, h(Icon, { name: copied ? 'check' : 'copy', size: 18 }), copied ? loopT('coach.copied') : loopT('coach.copyPrompt')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onClose }, loopT('coach.dismiss'))))));
}

/* 设置里的「嵌入模型」：一份模型列表，选一条做默认，知识中心与收藏就按它的语义排序。
   配置住在 ~/.dsh/deepstudy/retrieval.json（插件私有），密钥只上行、不回显。 */
function useModelDraft(draft, setDraft) {
  const original = useRef(null);
  const opener = useRef(null);
  const dirty = draft && Object.keys(draft).some(key => draft[key] !== original.current[key]);
  const startDraft = next => {
    if (dirty && !window.confirm(loopT('settings.flow.discard'))) return;
    opener.current = document.activeElement;
    original.current = next; setDraft(next);
  };
  const cancelDraft = () => {
    if (dirty && !window.confirm(loopT('settings.flow.discard'))) return;
    setDraft(null);
    opener.current?.focus();
  };
  return { dirty, startDraft, cancelDraft };
}

function RetrievalSettings({ open }) {
  useLoopLocaleRevision();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [state, setState] = useState({ enabled: false, defaultId: '', models: [] });
  const [draft, setDraft] = useState(null);
  const [confirming, setConfirming] = useState('');
  const apply = data => setState({
    enabled: Boolean(data && data.enabled),
    defaultId: (data && data.defaultId) || '',
    models: Array.isArray(data && data.models) ? data.models : [],
  });
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setLoading(true); setError(''); setNotice('');
    loopCall('retrieval', { op: 'get' })
      .then(data => { if (!cancelled) apply(data); })
      .catch(failure => { if (!cancelled) setError(loopT('settings.retrieval.loadFailed', { error: errorText(failure) })); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open]);
  // 每次改动都回传整份列表：服务端是唯一真相，界面不做本地合并，免得两端对不上。
  const run = async (kind, body) => {
    setBusy(kind); setError(''); setNotice('');
    try {
      const data = await loopCall('retrieval', body);
      apply(data);
      return data;
    } catch (failure) {
      setError(errorText(failure));
      return null;
    } finally {
      setBusy('');
    }
  };
  const defaultModel = state.models.find(model => model.id === state.defaultId) || state.models[0] || null;
  const toggleEnabled = async event => {
    setConfirming('');
    await run('enable', { op: 'enable', enabled: event.target.checked });
  };
  const { dirty, startDraft, cancelDraft } = useModelDraft(draft, setDraft);
  const openAdd = () => { setConfirming(''); startDraft({ id: '', name: '', provider: '', baseUrl: '', model: '', apiKey: '', dimensions: '' }); };
  const openEdit = model => {
    setConfirming('');
    startDraft({
      id: model.id, name: model.name, provider: model.provider, baseUrl: model.baseUrl,
      model: model.model, apiKey: '', dimensions: model.dimensions ? String(model.dimensions) : '', hasKey: model.hasKey,
    });
  };
  const updateDraft = patch => setDraft(current => (current ? { ...current, ...patch } : current));
  // 密钥留空 = 不修改：编辑时不会把已存的 Key 冲掉。
  const draftPayload = () => ({
    name: draft.name,
    provider: draft.provider,
    baseUrl: draft.baseUrl,
    model: draft.model,
    dimensions: draft.dimensions,
    ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
  });
  const saveDraft = async () => {
    const data = await run('save', draft.id ? { op: 'update', id: draft.id, ...draftPayload() } : { op: 'add', ...draftPayload() });
    if (data) { setDraft(null); setNotice(loopT('settings.retrieval.saved')); }
  };
  const testDraft = async () => {
    const data = await run('test', { op: 'test', ...(draft.id ? { id: draft.id } : {}), ...draftPayload() });
    if (data) setNotice(loopT('settings.retrieval.testOk', { model: data.model, dimensions: data.dimensions, ms: data.ms }));
  };
  const makeDefault = async model => {
    setConfirming('');
    await run('default', { op: 'default', id: model.id });
  };
  const removeModel = async model => {
    if (confirming !== model.id) { setConfirming(model.id); return; }
    const data = await run('remove', { op: 'remove', id: model.id });
    if (data) {
      setConfirming('');
      if (draft && draft.id === model.id) setDraft(null);
    }
  };
  const disabled = loading || Boolean(busy);
  return h('section', { className: 'loop-retrieval', 'data-loop-dirty': dirty || undefined, 'aria-label': loopT('settings.retrieval.title'), 'aria-busy': disabled ? 'true' : 'false' },
    h('div', { className: 'loop-profile-traps-head' },
      h('span', { className: 'loop-note-inline' }, loading
        ? loopT('common.loading')
        : state.enabled && defaultModel
          ? loopT('settings.retrieval.on', { model: defaultModel.name || defaultModel.model })
          : loopT('settings.retrieval.off'))),
    h('p', { className: 'loop-note-inline' }, loopT('settings.retrieval.lead')),
    h('label', { className: 'loop-retrieval-toggle' },
      h('input', { type: 'checkbox', checked: state.enabled, disabled: disabled || !state.models.length, onChange: toggleEnabled }),
      h('span', null, loopT('settings.retrieval.enable'))),
    state.models.length
      ? h('div', { className: 'loop-retrieval-list' },
        state.models.map(model => {
          const isDefault = model.id === state.defaultId;
          return h('div', { key: model.id, className: 'loop-retrieval-row' },
            h('div', { className: 'loop-retrieval-row-main' },
              h('p', { className: 'loop-retrieval-name' }, model.name || model.model),
              h('p', { className: 'loop-retrieval-meta' }, [model.provider, model.model].filter(Boolean).join(' · ') || model.baseUrl)),
            h('div', { className: 'loop-retrieval-row-side' },
              isDefault
                ? h('span', { className: 'loop-retrieval-badge' }, loopT('settings.retrieval.defaultBadge'))
                : h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled, onClick: () => makeDefault(model) }, loopT('settings.retrieval.setDefault')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled, onClick: () => openEdit(model) }, loopT('settings.retrieval.edit')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-retrieval-remove', disabled, onClick: () => removeModel(model) }, confirming === model.id ? loopT('settings.retrieval.removeConfirm') : loopT('settings.retrieval.remove'))));
        }))
      : null,
    !loading && !state.models.length
      ? h('button', { type: 'button', className: 'loop-retrieval-empty', disabled, onClick: openAdd },
        h(Icon, { name: 'plus', size: 16 }),
        loopT('settings.retrieval.add'))
      : state.models.length
        ? h('button', { type: 'button', className: 'loop-retrieval-add-row', disabled, onClick: openAdd },
          h(Icon, { name: 'plus', size: 16 }),
          loopT('settings.retrieval.add'))
        : null,
    draft
      ? h('div', { className: 'loop-retrieval-form' },
        h('div', { className: 'loop-retrieval-form-head' },
          h('h4', null, draft.id ? loopT('settings.retrieval.editTitle') : loopT('settings.retrieval.addTitle')),
          h('button', { type: 'button', className: 'loop-icon-btn loop-icon-btn-sm', 'aria-label': loopT('settings.retrieval.cancel'), disabled: Boolean(busy), onClick: cancelDraft }, h(Icon, { name: 'close', size: 16 }))),
        h('div', { className: 'loop-profile-form' },
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.name')),
            h('input', { type: 'text', autoFocus: true, value: draft.name, disabled: Boolean(busy), placeholder: loopT('settings.retrieval.namePh'), maxLength: 80, onChange: event => updateDraft({ name: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.provider')),
            h('input', { type: 'text', value: draft.provider, disabled: Boolean(busy), placeholder: loopT('settings.retrieval.providerPh'), maxLength: 60, onChange: event => updateDraft({ provider: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.baseUrl')),
            h('input', { type: 'text', value: draft.baseUrl, disabled: Boolean(busy), placeholder: loopT('settings.retrieval.baseUrlPh'), maxLength: 300, onChange: event => updateDraft({ baseUrl: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.model')),
            h('input', { type: 'text', value: draft.model, disabled: Boolean(busy), placeholder: loopT('settings.retrieval.modelPh'), maxLength: 120, onChange: event => updateDraft({ model: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.apiKey')),
            h('input', { type: 'password', value: draft.apiKey, disabled: Boolean(busy), autoComplete: 'off', maxLength: 600, placeholder: draft.hasKey ? loopT('settings.retrieval.apiKeySavedPh') : loopT('settings.retrieval.apiKeyPh'), onChange: event => updateDraft({ apiKey: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.retrieval.dimensions')),
            h('input', { type: 'number', value: draft.dimensions, disabled: Boolean(busy), min: 0, max: 4096, step: 1, placeholder: loopT('settings.retrieval.dimensionsPh'), onChange: event => updateDraft({ dimensions: event.target.value }) }))),
        h('div', { className: 'loop-inline-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: testDraft }, busy === 'test' ? loopT('settings.retrieval.testing') : loopT('settings.retrieval.test')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy), onClick: saveDraft }, busy === 'save' ? loopT('settings.retrieval.saving') : loopT('settings.retrieval.save'))))
      : null,
    error ? h('p', { className: 'loop-profile-error', role: 'alert' }, error) : null,
    notice ? h('p', { className: 'loop-note-inline', role: 'status' }, notice) : null);
}

/* 多模态生成设置：图片/视频模型列表，默认那条给宿主的生成功能用。 */
function MultimodalSettings({ open }) {
  useLoopLocaleRevision();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [state, setState] = useState({ defaultId: '', models: [] });
  const [draft, setDraft] = useState(null);
  const [confirming, setConfirming] = useState('');
  const apply = data => setState({
    defaultId: (data && data.defaultId) || '',
    models: Array.isArray(data && data.models) ? data.models : [],
  });
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setLoading(true); setError(''); setNotice('');
    loopCall('multimodal', { op: 'get' })
      .then(data => { if (!cancelled) apply(data); })
      .catch(failure => { if (!cancelled) setError(loopT('settings.multimodal.loadFailed', { error: errorText(failure) })); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open]);
  const run = async (kind, body) => {
    setBusy(kind); setError(''); setNotice('');
    try {
      const data = await loopCall('multimodal', body);
      apply(data);
      return data;
    } catch (failure) {
      setError(errorText(failure));
      return null;
    } finally { setBusy(''); }
  };
  const defaultModel = state.models.find(model => model.id === state.defaultId) || state.models[0] || null;
  const { dirty, startDraft, cancelDraft } = useModelDraft(draft, setDraft);
  const openAdd = () => { setConfirming(''); startDraft({ id: '', name: '', provider: '', baseUrl: '', model: '', apiKey: '', purpose: 'image' }); };
  const openEdit = model => {
    setConfirming('');
    startDraft({
      id: model.id, name: model.name, provider: model.provider, baseUrl: model.baseUrl,
      model: model.model, apiKey: '', purpose: model.purpose, hasKey: model.hasKey,
    });
  };
  const updateDraft = patch => setDraft(current => (current ? { ...current, ...patch } : current));
  const draftPayload = () => ({
    name: draft.name, provider: draft.provider, baseUrl: draft.baseUrl,
    model: draft.model, purpose: draft.purpose,
    ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
  });
  const saveDraft = async () => {
    const data = await run('save', draft.id ? { op: 'update', id: draft.id, ...draftPayload() } : { op: 'add', ...draftPayload() });
    if (data) { setDraft(null); setNotice(loopT('settings.multimodal.saved')); }
  };
  const testDraft = async () => {
    const data = await run('test', { op: 'test', ...(draft.id ? { id: draft.id } : {}), ...draftPayload() });
    if (data) setNotice(loopT('settings.multimodal.testOk', { model: data.model, ms: data.ms }));
  };
  const makeDefault = async model => { setConfirming(''); await run('default', { op: 'default', id: model.id }); };
  const removeModel = async model => {
    if (confirming !== model.id) { setConfirming(model.id); return; }
    const data = await run('remove', { op: 'remove', id: model.id });
    if (data) { setConfirming(''); if (draft && draft.id === model.id) setDraft(null); }
  };
  const disabled = loading || Boolean(busy);
  const purposeLabel = p => ({ image: loopT('settings.multimodal.purposeImage'), video: loopT('settings.multimodal.purposeVideo'), both: loopT('settings.multimodal.purposeBoth') }[p] || p);
  const purposePillClass = () => 'loop-retrieval-pill loop-multimodal-pill';
  return h('section', { className: 'loop-retrieval loop-multimodal', 'data-loop-dirty': dirty || undefined, 'aria-label': loopT('settings.multimodal.title'), 'aria-busy': disabled ? 'true' : 'false' },
    h('div', { className: 'loop-profile-traps-head' },
      h('span', { className: 'loop-note-inline' }, loading
        ? loopT('common.loading')
        : defaultModel
          ? loopT('settings.multimodal.on', { model: defaultModel.name || defaultModel.model })
          : loopT('settings.multimodal.off'))),
    h('p', { className: 'loop-note-inline' }, loopT('settings.multimodal.lead')),
    state.models.length
      ? h('div', { className: 'loop-retrieval-list' },
        state.models.map(model => {
          const isDefault = model.id === state.defaultId;
          return h('div', { key: model.id, className: 'loop-retrieval-row' },
            h('div', { className: 'loop-retrieval-row-main' },
              h('div', { className: 'loop-retrieval-name-row' },
                h('p', { className: 'loop-retrieval-name' }, model.name || model.model),
                h('span', { className: purposePillClass(model.purpose) }, purposeLabel(model.purpose))),
              h('p', { className: 'loop-retrieval-meta' }, [model.provider, model.model].filter(Boolean).join(' · ') || model.baseUrl)),
            h('div', { className: 'loop-retrieval-row-side' },
              isDefault
                ? h('span', { className: 'loop-retrieval-badge' }, loopT('settings.multimodal.defaultBadge'))
                : h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled, onClick: () => makeDefault(model) }, loopT('settings.multimodal.setDefault')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled, onClick: () => openEdit(model) }, loopT('settings.multimodal.edit')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-retrieval-remove', disabled, onClick: () => removeModel(model) }, confirming === model.id ? loopT('settings.multimodal.removeConfirm') : loopT('settings.multimodal.remove'))));
        }))
      : null,
    !loading && !state.models.length
      ? h('button', { type: 'button', className: 'loop-retrieval-empty', disabled, onClick: openAdd },
        h(Icon, { name: 'plus', size: 16 }),
        loopT('settings.multimodal.add'))
      : state.models.length
        ? h('button', { type: 'button', className: 'loop-retrieval-add-row', disabled, onClick: openAdd },
          h(Icon, { name: 'plus', size: 16 }),
          loopT('settings.multimodal.add'))
        : null,
    draft
      ? h('div', { className: 'loop-retrieval-form' },
        h('div', { className: 'loop-retrieval-form-head' },
          h('h4', null, draft.id ? loopT('settings.multimodal.editTitle') : loopT('settings.multimodal.addTitle')),
          h('button', { type: 'button', className: 'loop-icon-btn loop-icon-btn-sm', 'aria-label': loopT('settings.multimodal.cancel'), disabled: Boolean(busy), onClick: cancelDraft }, h(Icon, { name: 'close', size: 16 }))),
        h('div', { className: 'loop-profile-form' },
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.name')),
            h('input', { type: 'text', autoFocus: true, value: draft.name, disabled: Boolean(busy), placeholder: loopT('settings.multimodal.namePh'), maxLength: 80, onChange: event => updateDraft({ name: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.provider')),
            h('input', { type: 'text', value: draft.provider, disabled: Boolean(busy), placeholder: loopT('settings.multimodal.providerPh'), maxLength: 60, onChange: event => updateDraft({ provider: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.baseUrl')),
            h('input', { type: 'text', value: draft.baseUrl, disabled: Boolean(busy), placeholder: loopT('settings.multimodal.baseUrlPh'), maxLength: 300, onChange: event => updateDraft({ baseUrl: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.model')),
            h('input', { type: 'text', value: draft.model, disabled: Boolean(busy), placeholder: loopT('settings.multimodal.modelPh'), maxLength: 120, onChange: event => updateDraft({ model: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.apiKey')),
            h('input', { type: 'password', value: draft.apiKey, disabled: Boolean(busy), autoComplete: 'off', maxLength: 600, placeholder: draft.hasKey ? loopT('settings.multimodal.apiKeySavedPh') : loopT('settings.multimodal.apiKeyPh'), onChange: event => updateDraft({ apiKey: event.target.value }) })),
          h('label', { className: 'loop-profile-field' }, h('span', null, loopT('settings.multimodal.purpose')),
            h('select', { value: draft.purpose, disabled: Boolean(busy), onChange: event => updateDraft({ purpose: event.target.value }) },
              h('option', { value: 'image' }, loopT('settings.multimodal.purposeImage')),
              h('option', { value: 'video' }, loopT('settings.multimodal.purposeVideo')),
              h('option', { value: 'both' }, loopT('settings.multimodal.purposeBoth'))))),
        h('div', { className: 'loop-inline-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: testDraft }, busy === 'test' ? loopT('settings.multimodal.testing') : loopT('settings.multimodal.test')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy), onClick: saveDraft }, busy === 'save' ? loopT('settings.multimodal.saving') : loopT('settings.multimodal.save'))))
      : null,
    error ? h('p', { className: 'loop-profile-error', role: 'alert' }, error) : null,
    notice ? h('p', { className: 'loop-note-inline', role: 'status' }, notice) : null);
}

/* 通用设置：启动页、练习默认页签与恢复默认。改动即时写入本机偏好，不经过服务端。 */
function GeneralSettings({ open, ctx }) {
  useLoopLocaleRevision();
  const [startupView, setStartupView] = useState(() => loopStartupChoice());
  const [notesPath, setNotesPath] = useState(() => readPrefs().notesPath || '');
  const [notesNotice, setNotesNotice] = useState('');
  const [practiceTab, setPracticeTab] = useState(() => loopPracticeTabChoice());
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!open) return;
    setStartupView(loopStartupChoice());
    setPracticeTab(loopPracticeTabChoice());
    setNotesPath(readPrefs().notesPath || '');
    setNotice(''); setNotesNotice('');
  }, [open]);
  const pickStartup = event => {
    const value = LOOP_STARTUP_VIEWS.includes(event.target.value) ? event.target.value : 'last';
    setStartupView(value);
    writePrefs({ startupView: value });
    setNotice('');
  };
  const pickPractice = event => {
    const value = LOOP_PRACTICE_TABS.includes(event.target.value) ? event.target.value : 'sets';
    setPracticeTab(value);
    writePrefs({ practiceTab: value });
    setNotice('');
    // 练习页常驻在看板里：偏好一改就通知它切换，而不是等下次重新打开。
    window.dispatchEvent(new CustomEvent('deepstudy-practice-tab', { detail: value }));
  };
  const pickNotesPath = async () => {
    const picker = studyAreaDirectoryPicker(ctx);
    if (!picker) { setNotesNotice(loopT('general.notesPath.unavailable')); return; }
    const selected = await picker();
    if (!selected) return;
    try {
      const saved = await notesApi({ operation: 'location', path: selected });
      setNotesPath(saved.path || selected); writePrefs({ notesPath: saved.path || selected });
      setNotesNotice(loopT('general.notesPath.saved'));
    } catch (error) { setNotesNotice(errorText(error)); }
  };
  const reset = () => {
    if (!window.confirm(loopT('general.reset.confirm'))) return;
    loopResetPrefs();
    window.dispatchEvent(new CustomEvent('deepstudy-practice-tab', { detail: 'sets' }));
    setStartupView('last');
    setPracticeTab('sets');
    setNotice(loopT('general.reset.done'));
  };
  return h('section', { className: 'loop-general-settings', 'aria-label': loopT('settings.nav.general') },
    h('h4', null, loopT('settings.flow.general')),
    h('div', { className: 'loop-general-card' },
      h('label', { className: 'loop-general-row' },
        h('span', null,
          h('strong', null, loopT('general.startup.title')),
          h('small', null, loopT('general.startup.hint'))),
        h('select', { className: 'loop-picker', value: startupView, 'aria-label': loopT('general.startup.title'), onChange: pickStartup },
          LOOP_STARTUP_VIEWS.map(id => h('option', { key: id, value: id }, id === 'last' ? loopT('general.startup.last') : loopT('tab.' + id))))),
      h('label', { className: 'loop-general-row' },
        h('span', null,
          h('strong', null, loopT('general.practice.title')),
          h('small', null, loopT('general.practice.hint'))),
        h('select', { className: 'loop-picker', value: practiceTab, 'aria-label': loopT('general.practice.title'), onChange: pickPractice },
          LOOP_PRACTICE_TABS.map(id => h('option', { key: id, value: id }, loopT('practice.tab.' + id))))),
      h('div', { className: 'loop-general-row loop-general-notes-path' },
        h('span', null, h('strong', null, loopT('general.notesPath.title')), h('small', null, loopT('general.notesPath.hint'))),
        h('div', { className: 'loop-general-path-actions' },
          h('code', { title: notesPath || loopT('general.notesPath.default') }, notesPath || loopT('general.notesPath.default')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: pickNotesPath }, loopT('general.notesPath.choose'))))),
    h('h4', null, loopT('reading.title')),
    h(ReadingSettings, { open }),
    h('div', { className: 'loop-general-card' },
      h('div', { className: 'loop-general-row' },
        h('span', null,
          h('strong', null, loopT('general.reset.title')),
          h('small', null, loopT('general.reset.hint'))),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: reset }, loopT('general.reset.action')))),
    notice ? h('p', { className: 'loop-general-note', role: 'status' }, notice) : null,
    notesNotice ? h('p', { className: 'loop-general-note', role: 'status' }, notesNotice) : null,
    h('p', { className: 'loop-general-version' }, LOOP_RELEASE_NAME));
}

/* 设置：左侧分类导航 + 右侧内容，与宿主官方设置弹窗同一布局。
   只放偏好，不放任何进度；学习区与目录在顶栏切换。 */
let loopGuardSettingsArea;

function SettingsDialog({ open, profile, busy, onSave, onTrap, onClose, profileFallback, ctx }) {
  useLoopLocaleRevision();
  const [section, setSection] = useState('general');
  const [visited, setVisited] = useState(['general']);
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState(false);
  const panel = useRef(null);
  const previous = useRef(null);
  const memoryDirty = useRef(false);
  const positions = useRef({});
  const onDirtyChange = useCallback((id, dirty) => { memoryDirty.current = dirty; }, []);
  const dirty = () => memoryDirty.current || Boolean(panel.current?.querySelector('[data-loop-dirty="true"]'));
  const requestClose = () => {
    if (!dirty()) return onClose();
    previous.current = document.activeElement;
    setConfirming(true);
  };
  const cancel = () => { setConfirming(false); };
  useEffect(() => {
    if (!open) {
      setSection('general'); setVisited(['general']); setQuery(''); setConfirming(false);
      memoryDirty.current = false; previous.current = null; positions.current = {};
      return;
    }
    const opener = document.activeElement;
    panel.current.querySelector('.loop-settings-search').focus();
    return () => opener?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    if (confirming) panel.current.querySelector('.loop-settings-confirm button').focus();
    else if (previous.current) { previous.current.focus(); previous.current = null; }
  }, [open, confirming]);
  useEffect(() => {
    if (!open) return;
    loopGuardSettingsArea = () => {
      if (dirty() && !window.confirm(loopT('settings.flow.discard'))) return false;
      onClose();
      return true;
    };
    const onKey = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (confirming) cancel();
        else if (panel.current.querySelector('.loop-settings-search').value) {
          setQuery(''); panel.current.querySelector('.loop-settings-search').focus();
        } else requestClose();
      } else if (event.key === 'Tab') {
        const root = confirming ? panel.current.querySelector('.loop-settings-confirm') : panel.current;
        const controls = [...root.querySelectorAll('button,input,select,textarea,summary,a[href],[tabindex]')]
          .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (document.activeElement === edge || !root.contains(document.activeElement)) {
          event.preventDefault(); (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { loopGuardSettingsArea = undefined; window.removeEventListener('keydown', onKey, true); };
  }, [open, confirming, onClose]);
  if (!open) return null;
  const groups = [
    { name: loopT('settings.flow.general'), items: [
      { id: 'general', label: loopT('settings.nav.general'), keys: ['general.startup.title', 'general.startup.hint', 'general.practice.title', 'general.practice.hint', 'reading.title', 'reading.font', 'reading.spacing', 'reading.width', 'reading.reset', 'general.reset.title', 'general.reset.hint'],
        render: () => h(GeneralSettings, { open, ctx }) },
    ] },
    { name: loopT('settings.flow.learn'), items: [
      { id: 'profile', label: loopT('settings.nav.profile'), keys: ['today.profile.goal', 'today.profile.exam', 'today.profile.style', 'today.profile.traps'],
        render: () => profileFallback || h(LearnerProfile, { profile, busy: Boolean(busy), onSave, onTrap }) },
      { id: 'memory', label: loopT('settings.nav.memory'), keys: ['memory.zone.profile', 'memory.distill.title', 'memory.file.title', 'memory.section.accum', 'memory.guide.edit', 'memory.zone.ai', 'memory.zone.pending', 'memory.zone.behavior', 'memory.zone.manage', 'memory.history.title', 'memory.section.who', 'memory.section.prefs', 'memory.section.habits'],
        render: () => h(MemorySettings, { open, onDirtyChange }) },
    ] },
    { name: loopT('settings.flow.look'), items: [
      { id: 'design', label: loopT('settings.nav.design'), keys: ['design.theme.title', 'design.accent.title', 'design.density.title', 'design.motion.title', 'design.layout.title'], render: () => h(DesignSettings, { open }) },
    ] },
    { name: loopT('settings.flow.services'), items: [
      { id: 'retrieval', label: loopT('settings.nav.retrieval'), keys: ['settings.retrieval.enable', 'settings.retrieval.dimensions', 'settings.retrieval.add'], render: () => h(RetrievalSettings, { open }) },
      { id: 'multimodal', label: loopT('settings.nav.multimodal'), keys: ['settings.multimodal.purpose', 'settings.multimodal.add'], render: () => h(MultimodalSettings, { open }) },
    ] },
  ];
  const icons = { general: 'settings', profile: 'target', memory: 'bookmark', design: 'sun', retrieval: 'network', multimodal: 'image' };
  const sections = groups.flatMap(group => group.items);
  const term = query.trim().toLocaleLowerCase();
  const matches = text => text.toLocaleLowerCase().includes(term);
  // 结果里把命中的词标成 <mark>：大小写不敏感，只切分不改写原文。
  const mark = text => {
    const lower = text.toLocaleLowerCase();
    const pieces = [];
    let from = 0;
    for (let at = lower.indexOf(term, from); at >= 0; at = lower.indexOf(term, from)) {
      if (at > from) pieces.push(text.slice(from, at));
      pieces.push(h('mark', { key: at }, text.slice(at, at + term.length)));
      from = at + term.length;
    }
    if (!pieces.length) return text;
    if (from < text.length) pieces.push(text.slice(from));
    return pieces;
  };
  const results = term ? sections.flatMap(item => {
    const keys = [...item.keys];
    if (item.id === 'retrieval' || item.id === 'multimodal') {
      for (const name of ['name', 'provider', 'baseUrl', 'model', 'apiKey']) keys.push('settings.' + item.id + '.' + name);
    }
    const hits = keys.filter(key => matches(loopT(key)));
    if (hits.length) return hits.map(key => ({ item, key }));
    return matches(item.label) || matches(loopT('settings.flow.' + item.id)) ? [{ item }] : [];
  }) : [];
  const select = (id, key) => {
    const currentBody = panel.current?.querySelector('.loop-settings-body');
    if (currentBody) positions.current[section] = currentBody.scrollTop;
    setQuery(''); setSection(id);
    setVisited(current => current.includes(id) ? current : [...current, id]);
    if (!panel.current) return;
    requestAnimationFrame(() => {
      const body = panel.current?.querySelector('.loop-settings-body');
      if (!body) return;
      body.scrollTop = key ? 0 : positions.current[id] || 0;
      const active = body.querySelector('[data-section="' + id + '"]:not([hidden])');
      if (!active) return;
      const title = panel.current.querySelector('.loop-settings-section-title');
      let target = title;
      if (key) {
        const label = loopT(key);
        const group = [...active.querySelectorAll('[role="group"], [role="radiogroup"]')].find(el => el.getAttribute('aria-label') === label);
        const field = [...active.querySelectorAll('label')].find(el => el.querySelector('span')?.textContent === label);
        const named = [...active.querySelectorAll('button,h3,h4,textarea')].find(el =>
          el.getAttribute('aria-label') === label || el.textContent.trim() === label);
        const control = [...active.querySelectorAll('select,input,textarea')].find(el => el.getAttribute('aria-label') === label);
        target = group?.querySelector('button[aria-checked="true"], button[aria-pressed="true"]') || field?.querySelector('input,select,textarea') || control || named
          || active.querySelector('.loop-profile-edit,.loop-profile-intro button,.loop-retrieval-add-row') || title;
        if (target.disabled) target = title;
        if (target.tabIndex < 0) target.tabIndex = -1;
      }
      if (target === title && !title.getClientRects().length) target = panel.current.querySelector('.loop-settings-mobile');
      target.focus({ preventScroll: !key });
    });
  };
  const blocked = confirming ? { inert: true } : {};
  return h('div', { className: 'loop-flag-overlay loop-settings-overlay', role: 'presentation', onClick: event => { if (!confirming && event.target === event.currentTarget) requestClose(); } },
    h('section', { ref: panel, className: 'loop-settings-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-settings-title' },
      h('div', { className: 'loop-settings-title' }, h('h2', { id: 'loop-settings-title' }, loopT('settings.heading'))),
      h('div', { className: 'loop-settings-header', ...blocked },
        h('button', { type: 'button', className: 'loop-settings-close', 'aria-label': loopT('settings.close'), onClick: requestClose }, h(Icon, { name: 'close', size: 14 }))),
      h('nav', { className: 'loop-settings-nav', 'aria-label': loopT('settings.navAria'), ...blocked },
        h('label', { className: 'loop-settings-searchbox' }, h(Icon, { name: 'search', size: 16 }),
        h('input', { type: 'search', className: 'loop-settings-search', value: query, placeholder: loopT('settings.flow.search'), 'aria-label': loopT('settings.flow.search'),
          onChange: event => setQuery(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent.isComposing || !results.length) return;
            if (event.key === 'Enter') select(results[0].item.id, results[0].key);
            if (event.key === 'ArrowDown') { event.preventDefault(); panel.current.querySelector('.loop-settings-results button').focus(); }
          } })),
        term ? h('div', { className: 'loop-settings-results', onKeyDown: event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          const next = event.key === 'ArrowUp' ? event.target.previousElementSibling : event.target.nextElementSibling;
          (next?.matches('button') ? next : panel.current.querySelector('.loop-settings-search')).focus();
        } },
          results.map(({ item, key }) => h('button', { type: 'button', key: key || item.id, onClick: () => select(item.id, key) },
            key ? h('span', null, mark(item.label), ' · ', mark(loopT(key))) : mark(item.label))),
          !results.length ? h('p', { role: 'status' }, loopT('settings.flow.empty')) : null,
          h('button', { type: 'button', onClick: () => { setQuery(''); panel.current.querySelector('input').focus(); } }, loopT('settings.flow.clear'))) : null,
        h('select', { className: 'loop-settings-mobile', value: section, 'aria-label': loopT('settings.navAria'), onChange: event => select(event.target.value) },
          groups.map(group => h('optgroup', { key: group.name, label: group.name }, group.items.map(item => h('option', { key: item.id, value: item.id }, item.label))))),
        !term ? h('div', { className: 'loop-settings-nav-list' }, groups.flatMap(group => [
          ...group.items.map(item => h('button', { key: item.id, type: 'button',
            className: 'loop-settings-nav-item' + (section === item.id ? ' is-active' : ''),
            'aria-current': section === item.id ? 'true' : undefined, onClick: () => select(item.id),
          }, h(Icon, { name: icons[item.id], size: 16 }), h('span', { className: 'loop-settings-nav-label' }, item.label))),
        ])) : null),
      h('div', { className: 'loop-settings-body', ...blocked },
        h('h3', { className: 'loop-settings-section-title', tabIndex: -1 }, sections.find(item => item.id === section).label),
        sections.filter(item => visited.includes(item.id)).map(item => h('div', { key: item.id, 'data-section': item.id, hidden: section !== item.id },
          item.render())),
        section === 'profile' ? h('p', { className: 'loop-settings-foot' }, loopT('settings.foot')) : null),
      confirming ? h('div', { className: 'loop-settings-confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-discard' },
        h('p', { id: 'loop-discard' }, loopT('settings.flow.discard')),
        h('div', { className: 'loop-inline-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: cancel }, loopT('settings.flow.stay')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: onClose }, loopT('settings.flow.leave')))) : null));
}

function LoopRoot({ openSession, ctx, SessionProvider, renderFactorySlot } = {}) {
  // 跟随宿主全局语言：订阅一次，切换语言时整棵看板重绘（loopT 始终读最新字典）
  useLoopLocaleRevision();
  const viewState = useLoopViewState();
  const view = viewState.view;
  const [snapshot, setOverview] = useState(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [overviewError, setOverviewError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(null);
  const [reviewRequest, setReviewRequest] = useState(null);
  const [coach, setCoach] = useState(null);
  const [drillGroup, setDrillGroup] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [noteRequest, setNoteRequest] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 顶栏刷新只作用于当前页：概览类走概览接口，其余页各读各的数据（见 refreshCurrentPage）
  const [pageRefresh, setPageRefresh] = useState(0);
  const [focusSkill, setFocusSkill] = useState(null);
  const [courseIntent, setCourseIntent] = useState(null);
  const [focusSection, setFocusSection] = useState(null);
  const selectedArea = useLoopActiveArea();
  // 左侧分组也能修改全局选择；本节自测不能因此重挂原课或把答案写入另一个目录。
  const activeArea = reviewRequest?.lesson?.area || selectedArea;
  useEffect(() => { setDrillGroup(null); }, [activeArea]);
  // Never seed an editable form with the previous area while a new overview is pending.
  const overview = snapshot?.area === activeArea ? snapshot.data : null;
  const hostKit = useMemo(() => ({SessionProvider, renderFactorySlot}), [SessionProvider, renderFactorySlot]);
  const design = useLoopDesign();
  const [areas, setAreas] = useState([]);
  const [areaLoading, setAreaLoading] = useState(true);
  const [areaError, setAreaError] = useState('');
  const [areaReady, setAreaReady] = useState(false);
  const guardRef = useRef(null);
  const seqRef = useRef(0);
  const aliveRef = useRef(true);
  const scrollRef = useRef(null);
  const scrollMemo = useRef({});
  React.useLayoutEffect(() => { scrollMemo.current = {}; }, [activeArea]);
  const flashTimer = useRef(null);
  const navigateRef = useRef(null);

  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; if (flashTimer.current) clearTimeout(flashTimer.current); }; }, []);
  useEffect(() => {
    let stale = false;
    setAreaLoading(true); setAreaError('');
    loopCall('area', { op: 'area-dirs' }).then(data => {
      if (stale) return;
      const dirs = data && Array.isArray(data.dirs) ? data.dirs : [];
      setAreas(dirs);
      if (typeof loopRememberAreas === 'function') loopRememberAreas(dirs);
      const current = data && typeof data.current === 'string' ? data.current : '';
      const hit = dirs.find(dir => dir && loopComparePath(dir.path) === loopComparePath(activeArea || current));
      const next = hit ? hit.path : current;
      if (next && next !== activeArea) loopSetActiveArea(next);
      setAreaLoading(false);
      setAreaReady(true);
    }).catch(error => {
      if (stale) return;
      setAreaError(errorText(error));
      setAreaLoading(false);
      setAreaReady(true);
    });
    return () => { stale = true; };
  }, [activeArea]);

  const flash = useCallback(text => {
    setAnnouncement(text);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => { if (aliveRef.current) setAnnouncement(''); }, 4800);
  }, []);
  const changeArea = async value => {
    if (!value) return;
    setAreaError('');
    if (value === '__add__') {
      const pick = typeof studyAreaDirectoryPicker === 'function' ? studyAreaDirectoryPicker(ctx) : null;
      if (!pick) { setAreaError(loopT('area.pickUnavailable')); return; }
      try {
        const picked = await pick();
        if (!picked) return;
        const data = await loopCall('area', { op: 'area-dir-add', dir: picked });
        const dir = data && data.dir ? data.dir : picked;
        if (data && Array.isArray(data.dirs)) {
          setAreas(data.dirs);
          if (typeof loopRememberAreas === 'function') loopRememberAreas(data.dirs);
        }
        loopSetActiveArea(dir);
        flash(loopT('area.addedSwitch', { name: data && data.name ? data.name : loopAreaPathName(dir) }));
      } catch (error) { setAreaError(errorText(error)); }
      return;
    }
    loopSetActiveArea(value);
  };
  const refreshOverview = useCallback(async (opts = {}) => {
    const area = loopGetActiveArea();
    const seq = ++seqRef.current;
    if (!opts.silent) setLoadingOverview(true);
    try {
      const data = await loopCall('overview');
      if (!aliveRef.current || seq !== seqRef.current || area !== loopGetActiveArea()) return;
      setOverview({ area, data }); setOverviewError('');
      publishLoopOverview(data);
    } catch (error) {
      if (!aliveRef.current || seq !== seqRef.current || area !== loopGetActiveArea()) return;
      setOverviewError(errorText(error));
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoadingOverview(false);
    }
  }, []);
  // 等学习区目录校验完再拉概览：本机存着的旧目录失效时，避免先用错目录请求一次再报错闪一下。
  useEffect(() => { if (areaReady) refreshOverview(); }, [refreshOverview, activeArea, areaReady]);
  useEffect(() => {
    const onFocus = () => { if (aliveRef.current && areaReady && !reviewRequest && document.visibilityState !== 'hidden') refreshOverview({ silent: true }); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshOverview, reviewRequest, areaReady]);
  const fullReview = Boolean(reviewRequest && !reviewRequest.lesson);
  React.useLayoutEffect(() => {
    const workspace = scrollRef.current;
    if (!workspace) return;
    workspace.scrollTop = scrollMemo.current[view] || 0;
  }, [view, activeArea, fullReview]);

  const navigate = (next, intent) => {
    if (next === view && !intent) return;
    const run = () => {
      const destination = intent?.area || activeArea;
      if (destination !== activeArea) loopSetActiveArea(destination);
      if (scrollRef.current) scrollMemo.current[view] = scrollRef.current.scrollTop;
      if (next === 'today' && intent && intent.kind === 'skill' && intent.skillId) {
        setFocusSkill({ id: intent.skillId, nonce: Date.now() + Math.random() });
      } else {
        setFocusSkill(null);
      }
      setFocusSection(next === 'today' && intent && intent.kind === 'section' && intent.section ? intent.section : null);
      if (next === 'courses' && intent && intent.kind === 'course') {
        setCourseIntent({ area:destination, subjectSlug: intent.subjectSlug || '', nodeId: intent.nodeId || '', view: intent.view || '', nonce: Date.now() + Math.random() });
      } else {
        setCourseIntent(null);
      }
      if (next === 'notes' && intent && intent.kind === 'note' && intent.noteId) {
        setNoteRequest({ id: intent.noteId, nonce: Date.now() + Math.random(), already: false, extracted: false });
      }
      loopViewStore.view = next; writePrefs({ view: next });
      notifyLoopView(); setActionError('');
      if (next === 'today' || next === 'practice') refreshOverview({ silent: true });
    };
    if (view === 'notes' && guardRef.current && guardRef.current(run)) return;
    run();
  };
  navigateRef.current = navigate;
  useEffect(() => {
    const bridge = (next, intent) => { if (navigateRef.current) navigateRef.current(next, intent); };
    loopViewStore.navigate = bridge;
    if (areaReady) deskDispatchRoute(loopViewStore,bridge);
    return () => { if (loopViewStore.navigate === bridge) loopViewStore.navigate = null; };
  }, [activeArea,areaReady]);
  useEffect(() => {
    loopViewStore.reviewing = Boolean(reviewRequest);
    notifyLoopView();
  }, [reviewRequest]);
  const enterFullReview = request => {
    if (scrollRef.current) scrollMemo.current[view] = scrollRef.current.scrollTop;
    setFocusSection(null);
    setFocusSkill(null);
    setReviewRequest(request);
  };
  const startSession = mode => {
    if (busy) return;
    setActionError(''); setCoach(null);
    if (mode === 'set') return;
    enterFullReview({ mode });
  };
  const startLessonCheck = ({ area, subjectSlug, nodeId }) => {
    if (busy || reviewRequest || view !== 'courses' || !area || area !== activeArea || !subjectSlug || !nodeId) return;
    setActionError(''); setCoach(null);
    setReviewRequest({ mode: 'check', lesson: { area, subjectSlug, nodeId } });
  };
  const continueSet = setId => {
    if (busy) return;
    setActionError(''); setCoach(null);
    enterFullReview({ mode: 'set', setId });
  };
  const openSkillEvidence = skillId => {
    if (!skillId) return;
    navigate('today', { kind: 'skill', skillId });
  };
  const openCourse = target => {
    if (!target) return;
    navigate('courses', { kind: 'course', subjectSlug: target.subjectSlug || '', nodeId: target.nodeId || '', view: target.view || '' });
  };
  const openNote = noteId => {
    if (!noteId) return;
    navigate('notes', { kind: 'note', noteId });
  };
  const returnFromNote = target => {
    if (!deskRoute(loopViewStore, target)) return;
    deskDispatchRoute(loopViewStore,navigate);
  };
  const retireSet = async setId => {
    if (busy) return;
    setBusy('set:' + setId); setActionError('');
    try {
      await loopCall('retire', { operationId: uid(), setId });
      await refreshOverview({ silent: true });
      flash(loopT('set.retired'));
    } catch (error) { setActionError(errorText(error)); }
    finally { if (aliveRef.current) setBusy(null); }
  };
  const askCoach = async (skill, intent) => {
    if (busy) return;
    if (intent === 'practice') return practiceMistakes({ skill });
    setBusy('coach:' + skill.skillId); setActionError('');
    try {
      const tz = learnerTimeZone();
      const data = await loopCall('coach', tz ? { skillId: skill.skillId, timezone: tz } : { skillId: skill.skillId });
      deskRememberSession({area:activeArea,subjectSlug:skill.subjectSlug,nodeId:skill.nodeId,subject:skill.subject,title:skill.nodeTitle},data.sessionId);
      if (!aliveRef.current) return;
      setCoach({ ok: true, sessionId: data.sessionId, title: data.title, skillTitle: skill.title || skill.anchor || loopT('coach.anchorFallback'), intent });
    } catch (error) {
      if (!aliveRef.current) return;
      setCoach({ ok: false, reason: errorText(error), intent });
    } finally { if (aliveRef.current) setBusy(null); }
  };
  // 从今日和错题本带入目标，确认配置后再开教练会话。
  const practiceMistakes = group => {
    setDrillGroup({ ...group, area: activeArea });
    navigate('practice');
    scrollMemo.current.practice = 0;
    if (view === 'practice' && scrollRef.current) scrollRef.current.scrollTop = 0;
  };
  const buildDrill = async ({group, skill, practice, title, prompt, free}) => {
    if (busy) return;
    setBusy('drill'); setActionError('');
    try {
      const target = group ? { origin: 'mistakes', subjectSlug: group.subjectSlug, nodeId: group.nodeId, kind: group.kind } : { skillId: skill?.skillId };
      const data = free ? await loopCall('session', { op:'start', preset:'learning', mode:'quiz', kickoff:prompt, subject:title, node:title, area:activeArea })
        : await loopCall('coach', { ...target, practice, timezone:learnerTimeZone(), area:activeArea });
      if (!aliveRef.current || activeArea !== loopGetActiveArea()) return;
      const source = group || skill;
      if (source) deskRememberSession({area:activeArea,subjectSlug:source.subjectSlug,nodeId:source.nodeId,subject:source.subjectTitle || source.subject,title:source.nodeTitle},data.sessionId);
      setCoach({ ok:true, free, sessionId:data.sessionId, title:data.title, skillTitle:title, intent:'practice' });
      refreshOverview({silent:true});
    } catch (error) {
      if (!aliveRef.current || activeArea !== loopGetActiveArea()) return;
      setCoach({ ok:false, reason:errorText(error), prompt, intent:'practice' });
    } finally { if (aliveRef.current) setBusy(null); }
  };
  const extractNote = async skill => {
    if (busy) return;
    setBusy('note:' + skill.skillId); setActionError('');
    try {
      const tz = learnerTimeZone();
      const data = await loopCall('note', tz ? { skillId: skill.skillId, timezone: tz } : { skillId: skill.skillId });
      if (!aliveRef.current) return;
      setNoteRequest({ id: data.noteId, nonce: uid(), already: Boolean(data.already), extracted: true });
      // 摘录结果直接翻到「笔记」；用的是已经落盘的错题证据，不改今日进度。
      navigate('notes');
      flash(data.already ? loopT('note.extract.existing') : loopT('note.extract.created'));
    } catch (error) { if (aliveRef.current) setActionError(errorText(error)); }
    finally { if (aliveRef.current) setBusy(null); }
  };
  const saveProfile = async patch => {
    if (busy || !overview || activeArea !== loopGetActiveArea()) return false;
    setBusy('profile'); setActionError('');
    try {
      const tz = learnerTimeZone();
      const data = await loopCall('profile', tz ? { ...patch, timezone: tz } : patch);
      if (!aliveRef.current || activeArea !== loopGetActiveArea()) return false;
      setOverview(prev => prev?.area === activeArea ? { ...prev, data: { ...prev.data, profile: data } } : prev);
      setOverviewError('');
      flash(loopT('settings.notice.profileSaved'));
      return true;
    } catch (error) { if (aliveRef.current) setActionError(errorText(error)); return false; }
    finally { if (aliveRef.current) setBusy(null); }
  };
  const trapProfile = async patch => {
    if (busy || !overview || activeArea !== loopGetActiveArea()) return false;
    setBusy('profile'); setActionError('');
    try {
      const tz = learnerTimeZone();
      const data = await loopCall('profile', tz ? { ...patch, timezone: tz } : patch);
      if (!aliveRef.current || activeArea !== loopGetActiveArea()) return false;
      setOverview(prev => prev?.area === activeArea ? { ...prev, data: { ...prev.data, profile: data } } : prev);
      setOverviewError('');
      if (patch.addTrap) flash(loopT('settings.notice.trapAdded'));
      else if (patch.trapAction === 'resolve') flash(loopT('settings.notice.trapResolved'));
      else if (patch.trapAction === 'remove') flash(loopT('settings.notice.trapRemoved'));
      else if (patch.trapAction === 'reopen') flash(loopT('settings.notice.trapReopened'));
      return true;
    } catch (error) { if (aliveRef.current) setActionError(errorText(error)); return false; }
    finally { if (aliveRef.current) setBusy(null); }
  };
  const finishReview = () => {
    if (reviewRequest?.lesson) {
      loopSetActiveArea(reviewRequest.lesson.area);
      requestAnimationFrame(() => {
        const card = scrollRef.current?.querySelector('.loop-view-courses.is-active .loop-accept');
        card?.focus({ preventScroll: true });
        card?.scrollIntoView({ block: 'nearest' });
      });
    }
    setReviewRequest(null); refreshOverview({ silent: true });
  };
  const leaveReviewForToday = () => { finishReview(); navigate('today'); };
  const markReviewFinished = useCallback(() => { refreshOverview({ silent: true }); }, [refreshOverview]);
  const closeCoach = useCallback(() => setCoach(null), []);
  const openCoachSession = openSession ? sessionId => {
    try { const result = openSession(sessionId); if (result === false) { setActionError(loopT('coach.sessionReady')); } } catch { setActionError(loopT('coach.sessionReady')); }
  } : sessionId => { setActionError(loopT('coach.sessionReadyWithId', { id: sessionId })); };

  const refreshCurrentPage = useCallback(() => {
    if (view === 'panorama' || view === 'today' || view === 'practice') { void refreshOverview({ silent: Boolean(overview) }); return; }
    // 课程 / 日历 / 知识 / 收藏 / 笔记：各自认一个信号，重读自己的数据
    setPageRefresh(n => n + 1);
  }, [view, refreshOverview, overview]);

  const rootProps = { className: 'loop-root', ...loopDesignAttrs(design) };
  const checking = Boolean(reviewRequest?.lesson);
  const review = reviewRequest && h(ReviewView, { request: reviewRequest, onOpenSession: openCoachSession, onExit: finishReview, onGoToday: leaveReviewForToday, onFinished: markReviewFinished });
  if (review && !checking) return h('div', rootProps, h(LoopBoundary, null, review));
  return h('div', rootProps,
    h(LoopBoundary, null,
      // 本节自测只隐藏阅读区，不卸载正在编辑的复述、笔记或课节上下文。
      h('div', { className: 'loop-shell', hidden: checking },
        h('div', { className: 'loop-page' },
          h('h1', { className: 'loop-sr-only' }, loopT('app.title')),
          h('div', { className: 'loop-topbar' },
            h(LoopTabs, { view, onNavigate: navigate }),
            h('div', { className: 'loop-page-actions' },
              h('label', { className: 'loop-area-picker', title: activeArea || loopT('area.select') },
                h('span', { className: 'loop-area-picker-label' }, loopT('area.label')),
                h('select', {
                  className: 'loop-area-select loop-picker', 'aria-label': loopT('area.select'),
                  value: activeArea || '', disabled: areaLoading && areas.length === 0,
                  onChange: event => { void changeArea(event.target.value); },
                },
                  loopPickerFace(),
                  !activeArea ? h('option', { value: '', disabled: true, hidden: true }, areaLoading ? loopT('area.loading') : loopT('area.choose')) : null,
                  activeArea && !areas.some(dir => loopComparePath(dir.path) === loopComparePath(activeArea))
                    ? h('option', { value: activeArea }, loopAreaPathName(activeArea)) : null,
                  areas.map(loopAreaOption),
                  h('option', { value: '__add__', className: 'loop-picker-action' }, loopT('area.add')))),
              areaError ? h('span', { className: 'loop-area-error', role: 'alert', title: areaError }, loopT('area.error')) : null,
              h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('settings.title'), title: loopT('settings.title'), onClick: () => setSettingsOpen(true) }, h(Icon, { name: 'settings', size: 18 })),
              h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('refresh.title'), title: loopT('refresh.title'), disabled: (view === 'panorama' || view === 'today' || view === 'practice') && loadingOverview, onClick: refreshCurrentPage }, h('span', { className: (view === 'panorama' || view === 'today' || view === 'practice') && loadingOverview ? 'loop-icon-spin' : '' }, h(Icon, { name: 'refresh', size: 18 }))))),
          h('div', { className: 'loop-workspace', ref: scrollRef },
            h(StudyPage, { id:'knowledge', view, lazy:true, key:'knowledge:'+activeArea },
              h(StudyKnowledge, { active: view === 'knowledge', area: activeArea, refreshSignal: view === 'knowledge' ? pageRefresh : 0, onOpenConversation: sessionId => studyAreaBringSession(ctx, sessionId), onOpenCourse: openCourse })),
            h(StudyPage, { id:'favorites', view, lazy:true, key:'favorites:'+activeArea },
              h(StudyFavorites, { active: view === 'favorites', area: activeArea, refreshSignal: view === 'favorites' ? pageRefresh : 0, onOpenConversation: openCoachSession, onOpenCourse: openCourse })),
            h(StudyPage, { id:'calendar', view, lazy:true, key:'calendar:'+activeArea },
              h(StudyCalendar, { active: view === 'calendar', busy, refreshSignal: view === 'calendar' ? pageRefresh : 0, onReview: () => startSession('due') })),
            h(StudyPage, { id:'panorama', view },
              h(PanoramaView, { overview, loading: loadingOverview, error: overviewError, active: view === 'panorama', busy, actionError, onReload: () => refreshOverview(), onStart: startSession, onContinueSet: continueSet, onOpenSkill: openSkillEvidence, onOpenCourse: openCourse, onOpenNote: openNote, onNavigate: navigate, onMistakePractice: practiceMistakes })),
            h(StudyPage, { id:'today', view },
              h(TodayView, { overview, loading: loadingOverview, error: overviewError, onReload: () => refreshOverview(), onStart: startSession, onContinueSet: continueSet, onRetireSet: retireSet, onCoach: askCoach, onOpenCourses: () => navigate('courses'), onOpenCourse: openCourse, onOpenSkill: openSkillEvidence, focusSkill, focusSection, onExtract: extractNote, onSaveProfile: saveProfile, onTrap: trapProfile, busy, actionError })),
            h(StudyPage, { id:'practice', view },
              h(PracticeView, { key:activeArea, group:drillGroup?.area === activeArea ? drillGroup : null, clearGroup:()=>setDrillGroup(null), onBuild:buildDrill, overview, loading: loadingOverview, error: overviewError, busy, actionError, onReload: () => refreshOverview(), onContinueSet: continueSet, onRetireSet: retireSet, onOpenCourse: openCourse, onMistakePractice: practiceMistakes, onNavigate: navigate })),
            h(StudyPage, { id:'courses', view, lazy:true },
              h(CoursesView, { key: activeArea, ctx, hostKit, active: view === 'courses', checking, onLessonCheck: startLessonCheck, onGoToday: () => navigate('today'), area: activeArea, refreshSignal: view === 'courses' ? pageRefresh : 0, courseIntent: courseIntent?.area === activeArea ? courseIntent : null, onOpenSession: openCoachSession, onOpenNote: openNote })),
            h(StudyPage, { id:'notes', view, lazy:true },
              h(NotesView, { ctx, guardRef, areas, onReturn: returnFromNote, active: view === 'notes', refreshSignal: view === 'notes' ? pageRefresh : 0, openRequest: noteRequest })))),
        announcement ? h('div', { className: 'loop-shell-toast', role: 'status' }, h(Icon, { name: 'check', size: 16 }), announcement) : null), review),
    h(CoachDialog, { state: coach, onClose: closeCoach, onOpenSession: openCoachSession }),
    h(SettingsDialog, { ctx, open: settingsOpen, profile: overview && overview.profile,
      profileFallback: overview ? null : overviewError && !loadingOverview
        ? h('div', { role: 'alert' }, h('p', null, overviewError),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: () => refreshOverview() }, loopT('today.retryShort')))
        : h('p', { role: 'status' }, loopT('common.loading')),
      busy: busy === 'profile', onSave: saveProfile, onTrap: trapProfile, onClose: () => setSettingsOpen(false) }));
}

function mountLoop(ctx, options = {}) {
  if (typeof document === 'undefined') return () => {};
  // 先接上宿主语言服务：切换语言时 loopT 拿到新字典，看板随之重绘
  registerLoopLocale(ctx);
  let style = document.getElementById('loop-client-style');
  if (!style) {
    style = document.createElement('style'); style.id = 'loop-client-style'; style.textContent = LOOP_CSS;
    document.head.appendChild(style);
  }
  const openSession = options.openSession || null;
  return {
    Root: props => h(LoopRoot, { ...props, openSession, ctx }),
  };
}
