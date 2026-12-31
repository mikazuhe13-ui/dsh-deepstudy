/**
 * 记忆中心：把「学习看板为这个学习区记住了什么」摊开给用户看。
 *
 * 五个区域（从「我知道自己是谁」到「数据在哪、怎么关掉」）：
 *   1. 我的学习画像：基础画像、教学偏好、长期积累（手写为主，可从会话提炼一条）；
 *   2. AI 对我的了解：只有用户确认过的长期记忆（active / uncertain）才在这里；
 *   3. 待确认记忆：规则提炼出来的候选，接受 / 编辑 / 忽略；
 *   4. 学习行为分析：真实的作答统计与认知指标，带样本量与证据等级；下面是同一批证据
 *      派生的「教学策略」预览（讲多深、举多少例子、练习多难、先复习什么、哪些不再提）；
 *   5. 历史版本与隐私管理：历史版本、个性化开关、上下文预算与 MEMORY.yaml 编辑。
 *
 * 没有数据时显示引导，而不是拿假数据填满界面。所有写入都走 `memory` 路由的并发保护。
 */
const MEMORY_HEADINGS = ['我是谁', '教学偏好', '学习习惯', '积累'];
const MEMORY_SECTION_KEY = { 我是谁: 'who', 教学偏好: 'prefs', 学习习惯: 'habits', 积累: 'accum' };
const MEMORY_LAYER_KEYS = ['basic', 'preference', 'accumulation'];
const CONTEXT_LAYER_KEYS = ['basic', 'preference', 'habit', 'behavior', 'cognition', 'weakness', 'fact'];
const CONTEXT_SCENARIOS = ['new-course', 'explain', 'practice', 'exam', 'plan'];
const CONTEXT_BUDGETS = [500, 1500, 3000];

function memorySectionKey(heading) {
  return MEMORY_SECTION_KEY[heading] || 'who';
}

function memorySectionLabel(heading) {
  return loopT('memory.section.' + memorySectionKey(heading));
}

function memorySectionHint(heading) {
  return loopT('memory.section.' + memorySectionKey(heading) + '.hint');
}

function memoryPercent(value) {
  return value === null || value === undefined ? '—' : Math.round(value * 100) + '%';
}

function MemorySettings({ open, onDirtyChange }) {
  const design = useLoopDesign();
  const [stats, setStats] = useState(null);
  const [memory, setMemory] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  // 画像 / 生命周期 / 上下文：派生数据，打开页面时一起取。
  const [profile, setProfile] = useState(null);
  const [lifecycle, setLifecycle] = useState(null);
  const [context, setContext] = useState(null);
  const [ctxSettings, setCtxSettings] = useState(null);
  // 教学策略：由行为统计与已确认记忆派生，只读预览。
  const [strategy, setStrategy] = useState(null);
  const [strategySettings, setStrategySettings] = useState(null);
  const [scenario, setScenario] = useState('explain');
  const [budget, setBudget] = useState(1500);
  const [editingLife, setEditingLife] = useState(null);
  // 「从本次会话提炼」：候选来自服务端数出来的事实，选中后可以改，再写入「积累」。
  const [distill, setDistill] = useState(null);
  const [picked, setPicked] = useState(-1);
  const [entryKey, setEntryKey] = useState('');
  const [entryContent, setEntryContent] = useState('');
  const [distilling, setDistilling] = useState(false);
  // 三阶段候选（进「待确认」）。
  const [suggest, setSuggest] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [editingSuggestion, setEditingSuggestion] = useState(null);
  // 保存冲突：同一节在别的窗口改过。保留草稿，先把磁盘版本摆出来让用户选。
  const [conflict, setConflict] = useState(null);
  // 会话选择与历史版本：提炼可以指定某一次会话；每次保存前的旧内容都留在历史里。
  const profileInput = useRef(null);
  const distillButton = useRef(null);
  const [sessions, setSessions] = useState([]);
  const [sessionStatus, setSessionStatus] = useState('loading');
  const [sessionRetry, setSessionRetry] = useState(0);
  const [sessionId, setSessionId] = useState('');
  const [history, setHistory] = useState(null);
  const [historyView, setHistoryView] = useState(null);
  const [pendingRestore, setPendingRestore] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [signal, setSignal] = useState(0);

  // Retry only the session list: re-reading memory here would erase unsaved edits.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setSessionStatus('loading');
    loopCall('memory', { op: 'sessions' }).then(result => {
      if (cancelled) return;
      if (!Array.isArray(result?.sessions)) { setSessionStatus('failed'); return; }
      const list = result.sessions;
      setSessions(list);
      setSessionId(current => list.some(item => item.sessionId === current) ? current : '');
      setSessionStatus('ready');
    }, () => { if (!cancelled) setSessionStatus('failed'); });
    return () => { cancelled = true; };
  }, [open, signal, sessionRetry]);

  const adopt = view => {
    setMemory(view);
    const next = {};
    for (const heading of MEMORY_HEADINGS) {
      const found = view && Array.isArray(view.sections) ? view.sections.find(item => item.heading === heading) : null;
      next[heading] = found ? found.body : '';
    }
    setDraft(next);
  };

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setBusy(true);
    setError('');
    (async () => {
      try {
        const [favorites, calendar, memoryResult, historyResult, profileResult, lifecycleResult, settingsResult] = await Promise.all([
          loopCall('favorites', { op: 'list' }),
          loopCall('calendar', { op: 'list', timezone: learnerTimeZone() }),
          loopCall('memory', { op: 'read' }),
          loopCall('memory', { op: 'history' }),
          loopCall('memory', { op: 'profile' }),
          loopCall('memory', { op: 'lifecycle' }),
          loopCall('memory', { op: 'context-settings' }),
        ]);
        if (cancelled) return;
        setHistory(historyResult.history || null);
        setStats({
          favorites: Array.isArray(favorites.items) ? favorites.items.length : 0,
          plans: Array.isArray(calendar.plans) ? calendar.plans.length : 0,
          due: Number(calendar.dueNow || 0),
          recall: Number(calendar.layers && calendar.layers.recall ? calendar.layers.recall.total : 0),
        });
        adopt(memoryResult.memory || null);
        setProfile(profileResult.profile || null);
        setLifecycle(lifecycleResult.lifecycle || null);
        const settings = settingsResult.settings || null;
        setCtxSettings(settings);
        setScenario(settings && settings.scenario ? settings.scenario : 'explain');
        setBudget(settings && settings.budget ? settings.budget : 1500);
        try {
          const preview = await loopCall('memory', {
            op: 'context',
            scenario: settings && settings.scenario ? settings.scenario : 'explain',
            budget: settings && settings.budget ? settings.budget : 1500,
          });
          if (!cancelled) setContext(preview.context || null);
        } catch { /* 预览失败不影响其他区域 */ }
        try {
          const plan = await loopCall('memory', {
            op: 'teaching-strategy',
            scenario: settings && settings.scenario ? settings.scenario : 'explain',
          });
          if (!cancelled) {
            setStrategy(plan.strategy || null);
            setStrategySettings(plan.settings || null);
          }
        } catch { /* 策略预览失败不影响其他区域 */ }
      } catch (failure) {
        if (!cancelled) setError(errorText(failure));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, signal]);

  const dirty = Boolean(memory) && memory.sections.some(item => (draft[item.heading] ?? '') !== item.body);
  const selected = distill?.candidates?.[picked];
  const hasDraft = dirty || entryKey !== (selected?.key ?? '') || entryContent !== (selected?.content ?? '') ||
    Boolean(editingLife && editingLife.content !== lifecycle?.items?.find(item => item.id === editingLife.id)?.content) ||
    Boolean(editingSuggestion && editingSuggestion.content !== suggest?.suggestions?.find(item => item.id === editingSuggestion.id)?.content);
  useEffect(() => { onDirtyChange?.('memory', hasDraft); }, [hasDraft, onDirtyChange]);
  // Legacy events have no session id; the latest-session route groups them by time.
  const noSessions = sessionStatus === 'ready' && !sessions.length && profile?.events === 0;
  const locked = busy || saving || Boolean(memory && memory.legacy);

  const save = () => {
    if (!memory || saving) return;
    const changed = memory.sections
      .filter(item => (draft[item.heading] ?? '') !== item.body)
      .map(item => ({ heading: item.heading, body: draft[item.heading] ?? '', originalBody: item.body }));
    if (!changed.length) { setNotice(loopT('memory.noChanges')); return; }
    setSaving(true);
    setError('');
    setNotice('');
    setConflict(null);
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'save', baseRevision: memory.revision, sections: changed });
        adopt(result.memory || null);
        setNotice(loopT('memory.saved'));
      } catch (failure) {
        if (failure && failure.code === 'memory-conflict') {
          const body = (failure && failure.body) || {};
          setConflict({ kind: 'save', conflicts: Array.isArray(body.conflicts) ? body.conflicts : [], disk: body.memory || null });
          setError(loopT('memory.conflict.title'));
        } else { setError(errorText(failure)); }
      } finally { setSaving(false); }
    })();
  };

  const diskSectionBody = (disk, heading) => {
    const found = disk && Array.isArray(disk.sections) ? disk.sections.find(item => item.heading === heading) : null;
    return found ? found.body : '';
  };

  const reloadConflict = () => {
    if (!conflict) return;
    adopt(conflict.disk || null);
    setConflict(null);
    setError('');
    setNotice(loopT('memory.conflict.reloaded'));
  };

  /**
   * 只覆盖「我在这个窗口里真正改过的节」：以打开时的记忆为基线比较草稿，
   * 没动过的节一律不提交——别处刚更新的学习习惯不会被这里顺手盖掉。
   */
  const changedFromBase = () => {
    if (!memory) return [];
    return memory.sections
      .filter(item => (draft[item.heading] ?? '') !== item.body)
      .map(item => item.heading);
  };

  const overwriteConflict = () => {
    if (!conflict || !conflict.disk || conflict.kind === 'restore' || saving) return;
    const disk = conflict.disk;
    const sections = changedFromBase().map(heading => ({
      heading,
      body: draft[heading] ?? '',
      originalBody: diskSectionBody(disk, heading),
    }));
    if (!sections.length) { setConflict(null); return; }
    setSaving(true);
    setError('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'save', baseRevision: disk.revision, sections });
        adopt(result.memory || null);
        setConflict(null);
        setNotice(loopT('memory.saved'));
      } catch (failure) {
        // 解决冲突的过程中又有人写：回到冲突态，让用户重新看一眼再决定。
        if (failure && failure.code === 'memory-conflict') {
          const body = (failure && failure.body) || {};
          setConflict({ kind: 'save', conflicts: Array.isArray(body.conflicts) ? body.conflicts : [], disk: body.memory || null });
          setError(loopT('memory.conflict.title'));
        } else { setError(errorText(failure)); }
      } finally { setSaving(false); }
    })();
  };

  const forceRestore = () => {
    if (!conflict || !conflict.disk || conflict.kind !== 'restore' || !conflict.restoreId) return;
    sendRestore(conflict.restoreId, conflict.disk.revision);
  };

  const copyDraft = () => {
    const text = MEMORY_HEADINGS
      .map(heading => (draft[heading] || '').trim() ? heading + ':\n' + draft[heading] : '')
      .filter(Boolean)
      .join('\n\n');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard.writeText(text);
        setNotice(loopT('memory.conflict.copied'));
      }
    } catch { /* 剪贴板不可用时什么都不做，草稿还在编辑器里 */ }
  };

  const migrate = () => {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'migrate' });
        adopt(result.memory || null);
        const migration = result.migration || {};
        setNotice(loopT('memory.migrated') + (migration.backup ? ' ' + loopT('memory.migratedBackup', { file: migration.backup }) : ''));
        if (Array.isArray(migration.warnings) && migration.warnings.length) setError(migration.warnings.join(' '));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  const pickCandidate = index => {
    const list = distill && Array.isArray(distill.candidates) ? distill.candidates : [];
    const candidate = list[index];
    setPicked(index);
    if (candidate) {
      setEntryKey(candidate.key);
      setEntryContent(candidate.content);
    }
  };

  const runDistill = () => {
    if (distilling || saving) return;
    setDistilling(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'distill', sessionId });
        setDistill(result.session || null);
        const list = result.session && Array.isArray(result.session.candidates) ? result.session.candidates : [];
        if (list.length) {
          setPicked(0);
          setEntryKey(list[0].key);
          setEntryContent(list[0].content);
        } else {
          setPicked(-1);
          setEntryKey('');
          setEntryContent('');
        }
      } catch (failure) { setError(errorText(failure)); }
      finally { setDistilling(false); }
    })();
  };

  /** 只写「积累」一节：其他节的草稿原样留在编辑器里，不被这次写入冲掉。 */
  const writeAccumulation = () => {
    const content = entryContent.trim();
    if (!content) { setError(loopT('memory.distill.emptyContent')); return; }
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const key = entryKey.trim();
        const line = (key ? key + ': ' : '- ') + content;
        const current = (draft['积累'] || '').replace(/\s+$/, '');
        const body = current ? current + '\n' + line : line;
        const base = memory && Array.isArray(memory.sections) ? memory.sections.find(item => item.heading === '积累') : null;
        const result = await loopCall('memory', {
          op: 'save',
          baseRevision: memory ? memory.revision : '',
          sections: [{ heading: '积累', body, originalBody: base ? base.body : '' }],
        });
        setMemory(result.memory || null);
        const accum = result.memory && Array.isArray(result.memory.sections)
          ? result.memory.sections.find(item => item.heading === '积累')
          : null;
        setDraft(previous => ({ ...previous, 积累: accum ? accum.body : body }));
        setDistill(null);
        setPicked(-1);
        setEntryKey('');
        setEntryContent('');
        setNotice(loopT('memory.distill.saved'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  /* ── 三阶段候选与生命周期 ─────────────────────────────────────────── */

  const runSuggest = () => {
    if (suggesting || saving) return;
    setSuggesting(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'suggest', sessionId });
        setSuggest(result.suggest || null);
        setEditingSuggestion(null);
      } catch (failure) { setError(errorText(failure)); }
      finally { setSuggesting(false); }
    })();
  };

  const acceptSuggestion = (suggestion, content) => {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const body = { ...suggestion, content: (content || suggestion.content).trim() };
        const added = await loopCall('memory', { op: 'lifecycle', action: 'candidate', item: body });
        const confirmed = await loopCall('memory', { op: 'lifecycle', action: 'confirm', id: added.item.id });
        setLifecycle(confirmed.lifecycle || null);
        setEditingSuggestion(null);
        setNotice(loopT('memory.suggest.accepted'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  const ignoreSuggestion = suggestion => {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const added = await loopCall('memory', { op: 'lifecycle', action: 'candidate', item: suggestion });
        const ignored = await loopCall('memory', { op: 'lifecycle', action: 'ignore', id: added.item.id });
        setLifecycle(ignored.lifecycle || null);
        setNotice(loopT('memory.suggest.ignored'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  const lifecycleAction = (id, action, item) => {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'lifecycle', action, id, item });
        setLifecycle(result.lifecycle || null);
        setEditingLife(null);
        setNotice(loopT('memory.lifecycle.saved'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  const recomputeProfile = () => {
    if (busy || saving) return;
    setBusy(true);
    setError('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'profile-reset' });
        setProfile(result.profile || null);
        setNotice(loopT('memory.profile.recomputed'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setBusy(false); }
    })();
  };

  /* ── 上下文预览与隐私开关 ─────────────────────────────────────────── */

  const previewContext = (nextScenario, nextBudget, overrides) => {
    const useScenario = nextScenario || scenario;
    const useBudget = nextBudget || budget;
    (async () => {
      try {
        const result = await loopCall('memory', {
          op: 'context', scenario: useScenario, budget: useBudget,
          ...(overrides || {}),
        });
        setContext(result.context || null);
      } catch (failure) { setError(errorText(failure)); }
    })();
  };

  const saveContext = patch => {
    if (saving) return;
    setSaving(true);
    setError('');
    (async () => {
      try {
        const result = await loopCall('memory', {
          op: 'context-settings',
          settings: { ...(ctxSettings || {}), ...patch },
        });
        setCtxSettings(result.settings || null);
        if (result.settings && result.settings.scenario) setScenario(result.settings.scenario);
        if (result.settings && result.settings.budget) setBudget(result.settings.budget);
        const next = result.settings || {};
        const preview = await loopCall('memory', {
          op: 'context',
          scenario: next.scenario || scenario,
          budget: next.budget || budget,
        });
        setContext(preview.context || null);
        setNotice(loopT('memory.privacy.saved'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  const toggleLayer = layer => {
    const current = ctxSettings && Array.isArray(ctxSettings.disabledLayers) ? ctxSettings.disabledLayers : [];
    const next = current.includes(layer) ? current.filter(item => item !== layer) : [...current, layer];
    saveContext({ disabledLayers: next });
  };

  /** 教学策略开关：关掉后系统提示不再带自适应档位，页面仍显示派生结果供参考。 */
  const saveStrategySettings = patch => {
    if (saving) return;
    setSaving(true);
    setError('');
    (async () => {
      try {
        const result = await loopCall('memory', {
          op: 'teaching-strategy-settings',
          settings: { ...(strategySettings || {}), ...patch },
        });
        setStrategySettings(result.settings || null);
        const next = await loopCall('memory', { op: 'teaching-strategy', scenario });
        setStrategy(next.strategy || null);
        setNotice(loopT('memory.privacy.saved'));
      } catch (failure) { setError(errorText(failure)); }
      finally { setSaving(false); }
    })();
  };

  /* ── 历史版本 ─────────────────────────────────────────────────────── */

  const viewRevision = id => {
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'history-read', id });
        setHistoryView({ id, content: result.content || '', revision: result.revision || null });
      } catch (failure) { setError(errorText(failure)); }
    })();
  };

  const restoreRevision = id => {
    setPendingRestore(id);
    viewRevision(id);
  };

  /** 恢复必须带当前版本：别的窗口在期间改过就回 409，不静默盖掉。 */
  const sendRestore = (id, baseRevision) => {
    if (!id || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'restore', id, baseRevision });
        adopt(result.memory || null);
        setHistory(result.history || null);
        setHistoryView(null);
        setPendingRestore('');
        setConflict(null);
        setNotice(loopT('memory.history.restored'));
      } catch (failure) {
        if (failure && failure.code === 'memory-conflict') {
          const body = (failure && failure.body) || {};
          setConflict({ kind: 'restore', restoreId: id, disk: body.memory || null, conflicts: [] });
          setError(loopT('memory.conflict.title'));
        } else { setError(errorText(failure)); }
      } finally { setSaving(false); }
    })();
  };

  const confirmRestore = () => {
    if (!pendingRestore) return;
    if (dirty) { setError(loopT('memory.history.dirty')); return; }
    sendRestore(pendingRestore, memory ? memory.revision : '');
  };

  const cancelRestore = () => {
    setPendingRestore('');
    setHistoryView(null);
  };

  const clearHistory = () => {
    if (typeof window !== 'undefined' && window.confirm && !window.confirm(loopT('memory.history.clearConfirm'))) return;
    (async () => {
      try {
        const result = await loopCall('memory', { op: 'history-clear' });
        setHistory(result.history || null);
        setHistoryView(null);
        setNotice(loopT('memory.history.cleared'));
      } catch (failure) { setError(errorText(failure)); }
    })();
  };

  /* ── 渲染小件 ─────────────────────────────────────────────────────── */

  const stat = (labelKey, value, key) => h('div', { className: 'loop-memory-stat', key },
    h('b', null, busy && stats === null ? '…' : String(value)),
    h('span', null, loopT(labelKey)));
  const row = (labelKey, value, key) => h('div', { className: 'loop-memory-row', key },
    h('span', null, loopT(labelKey)),
    h('span', null, value));
  const areaTitle = loopCurrentAreaTitle();

  const zone = (id, titleKey, hintKey, children) => h('section', { className: 'loop-memory-zone', key: id, 'aria-labelledby': 'memory-zone-' + id },
    h('div', { className: 'loop-memory-zone-head' },
      h('h3', { id: 'memory-zone-' + id, tabIndex: -1 }, loopT(titleKey)),
      h('p', { className: 'loop-memory-hint' }, loopT(hintKey))),
    ...children);

  const layerTitle = key => loopT('memory.layer.' + key);

  const entryList = (entries, emptyKey) => (entries && entries.length
    ? h('ul', { className: 'loop-memory-list' }, entries.map((entry, index) => h('li', { key: 'entry-' + index },
      h('span', null, entry.text),
      entry.source === 'derived' ? h('i', { className: 'loop-memory-tag' }, loopT('memory.profile.derived')) : null)))
    : h('p', { className: 'loop-memory-hint' }, loopT(emptyKey || 'memory.layerEmpty')));

  const layerCard = (key, entries, emptyKey) => h('div', { className: 'loop-memory-card', key },
    h('h4', null, layerTitle(key)),
    entryList(entries, emptyKey));

  const metricRow = metric => {
    const percent = metric.value === null ? 0 : Math.max(0, Math.min(100, Math.round(metric.value * 100)));
    return h('div', { className: 'loop-memory-metric', key: metric.id },
      h('div', { className: 'loop-memory-metric-head' },
        h('span', null, loopT('memory.metric.' + metric.id)),
        h('b', null, memoryPercent(metric.value))),
      h('div', { className: 'loop-memory-bar', 'aria-hidden': 'true' },
        h('i', { style: { width: percent + '%' } })),
      h('span', { className: 'loop-memory-time' },
        loopT('memory.metric.sample', { n: metric.sampleSize }) + ' · ' + loopT('memory.confidence.' + metric.confidence)));
  };

  const trending = profile && profile.trend ? profile.trend : null;
  const trendText = !trending || trending.direction === 'unknown'
    ? loopT('memory.trend.unknown')
    : loopT('memory.trend.' + trending.direction, { recent: memoryPercent(trending.recentRate), previous: memoryPercent(trending.previousRate) });

  const lifeItems = lifecycle && Array.isArray(lifecycle.items)
    ? lifecycle.items.filter(item => item.status === 'active' || item.status === 'uncertain')
    : [];
  const pendingItems = lifecycle && Array.isArray(lifecycle.items)
    ? lifecycle.items.filter(item => item.status === 'candidate')
    : [];

  const lifeItem = item => {
    const editing = editingLife && editingLife.id === item.id;
    return h('div', { className: 'loop-memory-item', key: item.id },
      h('div', { className: 'loop-memory-item-head' },
        h('span', { className: 'loop-pill' }, loopT('memory.lifecycle.status.' + item.status)),
        item.kind === 'weakness' ? h('span', { className: 'loop-pill loop-pill-quiet' }, layerTitle('weakness')) : null,
        h('span', { className: 'loop-memory-time' }, loopT('memory.lifecycle.evidence', { n: item.evidenceCount })),
        item.sessionId ? h('span', { className: 'loop-memory-time' }, loopT('memory.lifecycle.session', { id: item.sessionId.slice(0, 8) })) : null),
      editing
        ? h('div', { className: 'loop-memory-field' },
          h('textarea', {
            className: 'loop-memory-input', rows: 2, value: editingLife.content,
            'aria-label': loopT('memory.lifecycle.edit'),
            onChange: event => setEditingLife({ id: item.id, content: event.target.value }),
          }),
          h('div', { className: 'loop-memory-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving || !editingLife.content.trim(), onClick: () => lifecycleAction(item.id, 'edit', { content: editingLife.content }) }, loopT('memory.lifecycle.save')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => setEditingLife(null) }, loopT('memory.lifecycle.cancel'))))
        : h('p', { className: 'loop-memory-item-body' }, item.content),
      item.signal && item.signal.suggestResolve && item.status === 'active'
        ? h('div', { className: 'loop-memory-signal' },
          h('span', null, loopT('memory.lifecycle.signal', { n: item.signal.independentCorrects })),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'resolve') }, loopT('memory.lifecycle.markResolved')))
        : null,
      editing ? null : h('div', { className: 'loop-memory-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => setEditingLife({ id: item.id, content: item.content }) }, loopT('memory.lifecycle.edit')),
        item.status === 'active' ? h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'resolve') }, loopT('memory.lifecycle.resolve')) : null,
        item.status === 'uncertain' ? h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'confirm') }, loopT('memory.lifecycle.confirm')) : null,
        h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'archive') }, loopT('memory.lifecycle.archive')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'remove') }, loopT('memory.lifecycle.remove'))));
  };

  const suggestionItem = suggestion => {
    const editing = editingSuggestion && editingSuggestion.id === suggestion.id;
    return h('div', { className: 'loop-memory-item loop-memory-pending', key: suggestion.id },
      h('div', { className: 'loop-memory-item-head' },
        h('b', null, suggestion.key || loopT('memory.pending.untitled')),
        h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('memory.confidence.' + suggestion.confidence)),
        h('span', { className: 'loop-memory-time' }, loopT('memory.lifecycle.evidence', { n: suggestion.evidenceCount }))),
      editing
        ? h('div', { className: 'loop-memory-field' },
          h('textarea', {
            className: 'loop-memory-input', rows: 3, value: editingSuggestion.content,
            'aria-label': loopT('memory.pending.edit'),
            onChange: event => setEditingSuggestion({ id: suggestion.id, content: event.target.value }),
          }))
        : h('p', { className: 'loop-memory-item-body' }, suggestion.content),
      h('p', { className: 'loop-memory-hint' }, suggestion.evidence),
      h('div', { className: 'loop-memory-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving, onClick: () => acceptSuggestion(suggestion, editing ? editingSuggestion.content : '') }, loopT('memory.pending.accept')),
        editing
          ? h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => setEditingSuggestion(null) }, loopT('memory.lifecycle.cancel'))
          : h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => setEditingSuggestion({ id: suggestion.id, content: suggestion.content }) }, loopT('memory.pending.edit')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => ignoreSuggestion(suggestion) }, loopT('memory.pending.ignore'))));
  };

  const badges = [];
  if (memory) {
    if (memory.legacy) badges.push(loopT('memory.badge.legacy'));
    if (!memory.present) badges.push(loopT('memory.badge.missing'));
    if (memory.unreadable) badges.push(loopT('memory.badge.unreadable'));
    if (memory.present && !memory.legacy && !memory.unreadable) badges.push(loopT('memory.badge.ready'));
  }

  const showGuide = Boolean(profile && profile.empty && (!lifecycle || (lifecycle.counts.active + lifecycle.counts.uncertain + lifecycle.counts.candidate) === 0));

  /** 教学策略：三档 + 每档依据 + 优先复习 + 不再当薄弱点 + 开关。 */
  const strategyPill = (group, value) => h('span', { className: 'loop-pill', key: 'strategy-' + group },
    loopT('memory.strategy.' + group) + ' · ' + loopT('memory.strategy.' + group + '.' + value));

  const strategyBlock = () => {
    if (!strategy) return null;
    const off = Boolean(strategySettings && strategySettings.enabled === false);
    return h('div', { className: 'loop-memory-block' },
      h('h3', null, loopT('memory.strategy.title')),
      h('p', { className: 'loop-memory-hint' }, loopT('memory.strategy.hint')),
      h('div', { className: 'loop-memory-meta' },
        strategyPill('depth', strategy.depth),
        strategyPill('examples', strategy.examples),
        strategyPill('practice', strategy.practice)),
      off
        ? h('p', { className: 'loop-memory-hint' }, loopT('memory.strategy.disabled'))
        : strategy.signals.length
          ? h('div', null,
            h('h4', null, loopT('memory.strategy.basis')),
            h('ul', { className: 'loop-memory-list' }, strategy.signals.map(signal => h('li', { key: 'signal-' + signal.id },
              h('span', null, signal.text),
              h('i', { className: 'loop-memory-tag' }, loopT('memory.confidence.' + signal.confidence))))))
          : h('p', { className: 'loop-memory-hint' }, loopT('memory.strategy.defaults')),
      strategy.focus.length
        ? h('div', null,
          h('h4', null, loopT('memory.strategy.focus')),
          h('ul', { className: 'loop-memory-list' }, strategy.focus.map(item => h('li', { key: 'focus-' + item.id },
            h('span', null, item.text + (item.nodeTitle ? ' · ' + item.nodeTitle : '')),
            h('i', { className: 'loop-memory-tag' }, loopT('memory.lifecycle.evidence', { n: item.evidenceCount }))))))
        : null,
      strategy.avoid.length
        ? h('div', null,
          h('h4', null, loopT('memory.strategy.avoid')),
          h('ul', { className: 'loop-memory-list' }, strategy.avoid.map(item => h('li', { key: 'avoid-' + item.id },
            h('span', null, item.text),
            h('i', { className: 'loop-memory-tag' }, loopT('memory.strategy.avoid.' + item.reason))))))
        : null,
      h('p', { className: 'loop-memory-hint' }, loopT('memory.strategy.note')),
      h('label', { className: 'loop-memory-check' },
        h('input', {
          type: 'checkbox',
          checked: !off,
          disabled: saving,
          onChange: event => saveStrategySettings({ enabled: event.target.checked }),
        }),
        h('span', null, loopT('memory.strategy.enabled'))),
      h('p', { className: 'loop-memory-time' }, loopT('memory.strategy.evidence', {
        events: strategy.evidence.events,
        at: strategy.evidence.asOf ? relativeText(strategy.evidence.asOf) : loopT('memory.strategy.noEvidence'),
      })));
  };

  return h('section', { className: 'loop-memory', 'aria-label': loopT('memory.title'), 'aria-busy': busy || saving ? 'true' : 'false' },
    h('div', { className: 'loop-memory-topline' },
      h('p', { className: 'loop-memory-lead' }, loopT('memory.lead')),
      h('select', { className: 'loop-memory-jump', 'aria-label': loopT('memory.jump'), value: '',
        onChange: event => {
          const container = event.currentTarget.closest('.loop-memory');
          const heading = container.querySelector('#memory-zone-' + event.target.value);
          heading?.focus({ preventScroll: true });
          heading?.scrollIntoView({ block: 'start' });
        } },
        h('option', { value: '', disabled: true }, loopT('memory.jump')),
        ['profile', 'ai', 'pending', 'behavior', 'manage', 'editor', 'history'].map(id =>
          h('option', { key: id, value: id }, loopT(id === 'editor' ? 'memory.file.title' : id === 'history' ? 'memory.history.title' : 'memory.zone.' + id))))),
    h('div', { className: 'loop-memory-stats' },
      stat('memory.stats.favorites', stats ? stats.favorites : 0),
      stat('memory.stats.plans', stats ? stats.plans : 0),
      stat('memory.stats.due', stats ? stats.due : 0),
      stat('memory.stats.recall', stats ? stats.recall : 0)),
    error ? h('p', { className: 'loop-kn-status' }, error) : null,
    notice ? h('p', { className: 'loop-kn-status' }, notice) : null,
    conflict ? h('div', { className: 'loop-memory-conflict' },
      h('h3', null, loopT('memory.conflict.title')),
      conflict.kind === 'restore'
        ? h('p', { className: 'loop-memory-hint' }, loopT('memory.conflict.restoreHint'))
        : h('p', { className: 'loop-memory-hint' }, loopT('memory.conflict.hint', { sections: conflict.conflicts.join('、') })),
      conflict.kind === 'restore' ? null : conflict.conflicts.map(heading => h('div', { className: 'loop-memory-conflict-row', key: 'conflict-' + heading },
        h('b', null, heading),
        h('pre', { className: 'loop-memory-inject-body' },
          loopT('memory.conflict.disk') + '\n' + (diskSectionBody(conflict.disk, heading) || loopT('memory.conflict.empty'))))),
      h('div', { className: 'loop-memory-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: conflict.kind === 'restore' ? cancelRestore : reloadConflict },
          conflict.kind === 'restore' ? loopT('memory.conflict.cancel') : loopT('memory.conflict.reload')),
        conflict.kind === 'restore'
          ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving, onClick: forceRestore },
            loopT('memory.conflict.forceRestore'))
          : h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving, onClick: overwriteConflict },
            loopT('memory.conflict.mine')),
        conflict.kind === 'restore' ? null : h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: copyDraft },
          loopT('memory.conflict.copy')))) : null,

    showGuide ? h('div', { className: 'loop-memory-guide' },
      h('p', { className: 'loop-memory-hint' }, loopT('memory.guide.start')),
      h('div', { className: 'loop-memory-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: locked,
          onClick: () => profileInput.current?.focus() }, loopT('memory.guide.edit')),
        !noSessions ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: distilling || saving,
          onClick: () => distillButton.current?.focus() }, loopT('memory.guide.distill')) : null)) : null,

    zone('profile', 'memory.zone.profile', 'memory.zone.profileHint', [
      !showGuide && profile ? h('div', { className: 'loop-memory-grid' },
        layerCard('basic', profile.layers.basic, 'memory.layerEmpty.basic'),
        layerCard('preference', profile.layers.preference, 'memory.layerEmpty.preference')) : null,
      !showGuide && profile ? layerCard('accumulation', profile.layers.accumulation, 'memory.layerEmpty.accumulation') : null,
      memory ? h('div', { className: 'loop-memory-distill' },
        h('div', { className: 'loop-memory-distill-head' },
          h('h3', null, loopT('memory.distill.title')),
          h('div', { className: 'loop-memory-distill-actions' },
            sessions.length ? h('select', {
              className: 'loop-memory-select', value: sessionId,
              'aria-label': loopT('memory.sessions.label'),
              onChange: event => setSessionId(event.target.value),
            },
            h('option', { value: '' }, loopT('memory.sessions.latest')),
            sessions.map(item => h('option', { value: item.sessionId, key: item.sessionId },
              loopT('memory.sessions.option', { at: relativeText(item.to), events: item.events })))) : null,
            h('button', {
              type: 'button', className: 'loop-btn loop-btn-secondary',
              ref: distillButton, disabled: noSessions || distilling || saving, onClick: runDistill,
            }, distilling ? loopT('memory.distill.running') : loopT('memory.distill.run')))),
        sessionStatus === 'failed' ? h('div', { className: 'loop-memory-actions' },
          h('span', { role: 'status', className: 'loop-memory-hint' }, loopT('memory.sessions.failed')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary',
            onClick: () => setSessionRetry(value => value + 1) }, loopT('memory.sessions.retry'))) : null,
        h('p', { className: 'loop-memory-hint' }, noSessions ? loopT('memory.sessions.none') : loopT('memory.distill.hint')),
        distill ? (distill.events ? h('div', { className: 'loop-memory-distill-body' },
          h('p', { className: 'loop-memory-time' }, [
            loopT('memory.distill.meta', { minutes: distill.minutes, events: distill.events, nodes: distill.nodes.length }),
            distill.ignoredRetries ? ' · ' + loopT('memory.distill.retries', { n: distill.ignoredRetries }) : '',
            distill.truncated ? ' · ' + loopT('memory.distill.truncated', { n: distill.events }) : '',
          ].join('')),
          distill.candidates.length
            ? h('div', { className: 'loop-memory-candidates', role: 'radiogroup', 'aria-label': loopT('memory.distill.title') },
              distill.candidates.map((candidate, index) => h('button', {
                key: 'candidate-' + index,
                type: 'button', role: 'radio', 'aria-checked': picked === index,
                className: 'loop-memory-candidate' + (picked === index ? ' is-active' : ''),
                onClick: () => pickCandidate(index),
              },
              h('b', null, candidate.key),
              h('span', null, candidate.content),
              h('i', null, candidate.evidence))))
            : h('p', { className: 'loop-memory-hint' }, loopT('memory.distill.none')),
          h('div', { className: 'loop-memory-field' },
            h('label', { className: 'loop-memory-label' }, loopT('memory.distill.key')),
            h('input', {
              className: 'loop-memory-input loop-memory-key', type: 'text',
              value: entryKey, placeholder: loopT('memory.distill.keyPlaceholder'),
              onChange: event => setEntryKey(event.target.value),
            })),
          h('div', { className: 'loop-memory-field' },
            h('label', { className: 'loop-memory-label' }, loopT('memory.distill.content')),
            h('textarea', {
              className: 'loop-memory-input', rows: 2, value: entryContent,
              placeholder: loopT('memory.distill.contentPlaceholder'),
              onChange: event => setEntryContent(event.target.value),
            })),
          h('div', { className: 'loop-memory-actions' },
            h('button', {
              type: 'button', className: 'loop-btn loop-btn-primary',
              disabled: saving || !entryContent.trim(), onClick: writeAccumulation,
            }, saving ? loopT('memory.distill.writing') : loopT('memory.distill.write'))))
          : h('p', { className: 'loop-memory-hint' }, loopT('memory.distill.empty'))) : null)
        : null,
    ]),

    zone('ai', 'memory.zone.ai', 'memory.zone.aiHint', [
      lifeItems.length
        ? h('div', { className: 'loop-memory-items' }, lifeItems.map(lifeItem))
        : h('p', { className: 'loop-memory-hint' }, loopT('memory.lifecycle.empty')),
    ]),

    zone('pending', 'memory.zone.pending', 'memory.zone.pendingHint', [
      h('div', { className: 'loop-memory-actions' },
        sessions.length ? h('select', {
          className: 'loop-memory-select', value: sessionId,
          'aria-label': loopT('memory.sessions.label'),
          onChange: event => setSessionId(event.target.value),
        },
        h('option', { value: '' }, loopT('memory.sessions.latest')),
        sessions.map(item => h('option', { value: item.sessionId, key: 'pending-' + item.sessionId },
          loopT('memory.sessions.option', { at: relativeText(item.to), events: item.events })))) : null,
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: noSessions || suggesting || saving, onClick: runSuggest },
          suggesting ? loopT('memory.suggest.running') : loopT('memory.suggest.run'))),
      h('p', { className: 'loop-memory-hint' }, loopT('memory.suggest.hint')),
      suggest ? h('div', { className: 'loop-memory-distill-body' },
        h('p', { className: 'loop-memory-time' }, loopT('memory.suggest.facts', {
          events: suggest.events, answers: suggest.facts.answers, wrong: suggest.facts.wrong,
          hints: suggest.facts.hints, nodes: suggest.facts.nodes.length,
        })),
        suggest.ai && !suggest.ai.used ? h('p', { className: 'loop-memory-hint' }, suggest.ai.reason) : null,
        suggest.suggestions.length
          ? h('div', { className: 'loop-memory-items' }, suggest.suggestions.map(suggestionItem))
          : h('p', { className: 'loop-memory-hint' }, loopT('memory.suggest.none')))
        : null,
      pendingItems.length
        ? h('div', { className: 'loop-memory-items' }, pendingItems.map(item => {
          const editing = editingLife && editingLife.id === item.id;
          return h('div', { className: 'loop-memory-item', key: 'pending-' + item.id },
            h('div', { className: 'loop-memory-item-head' },
              h('span', { className: 'loop-pill' }, loopT('memory.lifecycle.status.candidate')),
              h('b', null, item.key || loopT('memory.pending.untitled')),
              h('span', { className: 'loop-memory-time' }, loopT('memory.lifecycle.evidence', { n: item.evidenceCount }))),
            editing
              ? h('div', { className: 'loop-memory-field' },
                h('textarea', {
                  className: 'loop-memory-input', rows: 2, value: editingLife.content,
                  'aria-label': loopT('memory.pending.edit'),
                  onChange: event => setEditingLife({ id: item.id, content: event.target.value }),
                }),
                h('div', { className: 'loop-memory-actions' },
                  h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving || !editingLife.content.trim(), onClick: () => lifecycleAction(item.id, 'edit', { content: editingLife.content }) }, loopT('memory.lifecycle.save')),
                  h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => setEditingLife(null) }, loopT('memory.lifecycle.cancel'))))
              : h('p', { className: 'loop-memory-item-body' }, item.content),
            h('div', { className: 'loop-memory-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: saving, onClick: () => lifecycleAction(item.id, 'confirm') }, loopT('memory.pending.accept')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => setEditingLife({ id: item.id, content: item.content }) }, loopT('memory.pending.edit')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: saving, onClick: () => lifecycleAction(item.id, 'ignore') }, loopT('memory.pending.ignore'))));
        }))
        : h('p', { className: 'loop-memory-hint' }, loopT('memory.pending.empty')),
    ]),

    zone('behavior', 'memory.zone.behavior', 'memory.zone.behaviorHint', [
      profile && profile.events === 0 && profile.layers.behavior.length === 0
        ? h('p', { className: 'loop-memory-hint' }, loopT('memory.behavior.empty'))
        : h('div', null,
          h('div', { className: 'loop-memory-stats loop-memory-stats-tight' },
            stat('memory.behavior.answers', profile ? profile.behavior.answers : 0),
            stat('memory.behavior.independent', profile ? memoryPercent(profile.behavior.last7IndependentRate) : '—'),
            stat('memory.behavior.minutes', profile ? profile.behavior.studyMinutes : 0),
            stat('memory.behavior.completion', profile ? memoryPercent(profile.behavior.completionRate) : '—'),
            stat('memory.behavior.days', profile ? profile.behavior.activeDays : 0),
            stat('memory.behavior.last7', profile ? profile.behavior.last7Answers : 0)),
          h('p', { className: 'loop-memory-hint' }, trendText),
          h('div', { className: 'loop-memory-metrics' }, profile ? profile.metrics.map(metricRow) : null)),
      strategyBlock(),
      h('div', { className: 'loop-memory-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: busy || saving, onClick: recomputeProfile },
          loopT('memory.profile.recompute')),
        profile && profile.updatedAt ? h('span', { className: 'loop-memory-time' }, loopT('memory.file.updated', { at: relativeText(profile.updatedAt) })) : null),
    ]),

    zone('manage', 'memory.zone.manage', 'memory.zone.manageHint', [
      h('div', { className: 'loop-memory-block' },
        h('h3', null, loopT('memory.privacy.title')),
        h('p', { className: 'loop-memory-hint' }, loopT('memory.privacy.hint')),
        h('label', { className: 'loop-memory-check' },
          h('input', {
            type: 'checkbox',
            checked: Boolean(ctxSettings && ctxSettings.enabled),
            disabled: saving,
            onChange: event => saveContext({ enabled: event.target.checked }),
          }),
          h('span', null, loopT('memory.privacy.enabled'))),
        h('div', { className: 'loop-memory-checks' },
          CONTEXT_LAYER_KEYS.map(layer => h('label', { className: 'loop-memory-check', key: 'layer-' + layer },
            h('input', {
              type: 'checkbox',
              checked: Boolean(ctxSettings && Array.isArray(ctxSettings.disabledLayers) && !ctxSettings.disabledLayers.includes(layer)),
              disabled: saving,
              onChange: () => toggleLayer(layer),
            }),
            h('span', null, layerTitle(layer))))),
        h('div', { className: 'loop-memory-context' },
          h('div', { className: 'loop-memory-context-head' },
            h('label', { className: 'loop-memory-label' }, loopT('memory.context.scenario')),
            h('select', {
              className: 'loop-memory-select', value: scenario,
              onChange: event => { setScenario(event.target.value); previewContext(event.target.value, budget); },
            }, CONTEXT_SCENARIOS.map(key => h('option', { value: key, key: 'scenario-' + key }, loopT('memory.context.scenario.' + key)))),
            h('label', { className: 'loop-memory-label' }, loopT('memory.context.budget')),
            h('select', {
              className: 'loop-memory-select', value: String(budget),
              onChange: event => { const next = Number(event.target.value); setBudget(next); previewContext(scenario, next); },
            }, CONTEXT_BUDGETS.map(value => h('option', { value: String(value), key: 'budget-' + value }, loopT('memory.context.budgetValue', { n: value }))))),
          h('p', { className: 'loop-memory-time' }, context
            ? loopT('memory.context.used', { used: context.usedTokens, budget: context.budget }) + ' · ' + loopT('memory.context.total', { n: context.totalCandidates })
            : loopT('memory.context.empty')),
          context && context.note ? h('p', { className: 'loop-memory-hint' }, context.note) : null,
          context && context.items.length
            ? h('ul', { className: 'loop-memory-list' }, context.items.map(item => h('li', { key: 'ctx-' + item.id },
              h('span', null, item.text),
              h('i', { className: 'loop-memory-tag' }, layerTitle(item.layer) + ' · ' + item.score))))
            : h('p', { className: 'loop-memory-hint' }, loopT('memory.context.none')),
          context && context.excluded.length
            ? h('p', { className: 'loop-memory-hint' }, loopT('memory.context.excluded', {
              n: context.excluded.length,
              reasons: [...new Set(context.excluded.map(item => loopT('memory.context.reason.' + item.reason)))].join('、'),
            }))
            : null)),
      h('div', { className: 'loop-memory-block' },
        h('h3', { id: 'memory-zone-editor', tabIndex: -1 }, loopT('memory.file.title')),
        h('p', { className: 'loop-memory-hint' }, loopT('memory.file.hint')),
        h('div', { className: 'loop-memory-meta' },
          h('code', null, memory ? memory.file : '.learning/MEMORY.yaml'),
          badges.map((label, index) => h('span', { className: 'loop-pill loop-pill-quiet', key: 'badge-' + index }, label)),
          memory && memory.updatedAt ? h('span', { className: 'loop-memory-time' }, loopT('memory.file.updated', { at: relativeText(memory.updatedAt) })) : null),
        memory && memory.warnings && memory.warnings.length
          ? h('p', { className: 'loop-memory-hint' }, memory.warnings.join(' '))
          : null,
        memory && memory.legacy
          ? h('div', { className: 'loop-memory-actions' },
            h('p', { className: 'loop-memory-hint' }, loopT('memory.legacy.hint')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: saving, onClick: migrate },
              saving ? loopT('memory.migrating') : loopT('memory.migrate')))
          : null,
        memory ? h('div', { className: 'loop-memory-editor' },
          MEMORY_HEADINGS.map(heading => h('div', { className: 'loop-memory-field', key: heading },
            h('label', { className: 'loop-memory-label' },
              h('span', null, memorySectionLabel(heading)),
              heading === '积累' ? h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('memory.section.notInjected')) : null),
            h('p', { className: 'loop-memory-hint' }, memorySectionHint(heading)),
            h('textarea', {
              className: 'loop-memory-input',
              ref: heading === '我是谁' ? profileInput : undefined,
              rows: heading === '积累' ? 4 : 3,
              value: draft[heading] ?? '',
              disabled: locked,
              spellcheck: 'false',
              'aria-label': memorySectionLabel(heading),
              onChange: event => setDraft(current => ({ ...current, [heading]: event.target.value })),
            }))),
          h('div', { className: 'loop-memory-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: locked || !dirty, onClick: save },
              saving ? loopT('memory.saving') : loopT('memory.save')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: busy || saving, onClick: () => {
              if (!dirty || window.confirm(loopT('settings.flow.discard'))) setSignal(value => value + 1);
            } },
              loopT('memory.refresh')),
            dirty ? h('span', { className: 'loop-memory-hint' }, loopT('memory.unsaved')) : null)) : null,
        memory ? h('div', { className: 'loop-memory-inject' },
          h('h3', null, loopT('memory.inject.title')),
          h('p', { className: 'loop-memory-hint' }, loopT('memory.inject.hint')),
          memory.injectable
            ? h('pre', { className: 'loop-memory-inject-body' }, memory.injectable)
            : h('p', { className: 'loop-memory-hint' }, loopT('memory.inject.empty'))) : null),
      h('div', { className: 'loop-memory-block' },
        h('h3', { id: 'memory-zone-history', tabIndex: -1 }, loopT('memory.history.title')),
        h('p', { className: 'loop-memory-hint' }, loopT('memory.history.hint', {
          count: history ? history.revisions.length : 0,
          limit: history ? history.limits.revisions : 30,
          mb: history ? (history.bytes / (1024 * 1024)).toFixed(1) : '0.0',
        })),
        history && history.revisions.length
          ? h('div', { className: 'loop-memory-revisions' },
            history.revisions.map(revision => h('div', { className: 'loop-memory-revision', key: revision.id },
              h('span', { className: 'loop-memory-time' }, relativeText(revision.createdAt)),
              h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('memory.history.source.' + revision.source)),
              h('span', { className: 'loop-memory-hint' }, revision.changedSections.join('、')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => viewRevision(revision.id) },
                loopT('memory.history.view')),
              h('button', {
                type: 'button', className: 'loop-btn loop-btn-text',
                disabled: saving, onClick: () => restoreRevision(revision.id),
              }, loopT('memory.history.restore')))))
          : h('p', { className: 'loop-memory-hint' }, loopT('memory.history.empty')),
        historyView ? h('div', { className: 'loop-memory-revision-preview' },
          h('p', { className: 'loop-memory-time' }, loopT('memory.history.preview')),
          h('pre', { className: 'loop-memory-inject-body' }, historyView.content)) : null,
        pendingRestore ? h('div', { className: 'loop-memory-actions' },
          h('span', { className: 'loop-memory-hint' }, loopT('memory.history.confirmRestore')),
          h('button', {
            type: 'button', className: 'loop-btn loop-btn-primary',
            disabled: saving, onClick: confirmRestore,
          }, loopT('memory.history.confirm')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: cancelRestore },
            loopT('memory.history.cancel'))) : null,
        history && history.revisions.length
          ? h('div', { className: 'loop-memory-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: clearHistory },
              loopT('memory.history.clear'))) : null),
      h('div', { className: 'loop-memory-block' },
        h('h3', null, loopT('memory.area')),
        row('memory.areaName', areaTitle || loopT('memory.areaUnknown')),
        row('memory.location', loopT('memory.locationValue'))),
      h('div', { className: 'loop-memory-block' },
        h('h3', null, loopT('memory.prefs')),
        row('memory.prefView', memoryLabelOf(LOOP_CAL_DEFAULTS, design.calendarView, 'design.calendarView.month')),
        row('memory.prefDensity', memoryLabelOf(LOOP_DENSITIES, design.density, 'design.density.comfortable')),
        row('memory.prefAccent', memoryLabelOf(LOOP_ACCENTS, design.accent, 'design.accent.jade')),
        row('memory.prefTheme', memoryLabelOf(LOOP_THEMES, design.theme, 'design.theme.system'))),
    ]));
}

function memoryLabelOf(list, id, fallbackKey) {
  const hit = list.find(item => item.id === id);
  return hit ? loopT(hit.labelKey) : loopT(fallbackKey);
}
