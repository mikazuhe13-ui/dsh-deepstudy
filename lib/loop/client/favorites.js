const LOOP_FAVORITE_LABELS = { conversation: 'favorites.kind.conversation', report: 'favorites.kind.report', question: 'favorites.kind.question' };
function favoriteKindLabel(kind) {
  const key = LOOP_FAVORITE_LABELS[kind];
  return key ? loopT(key) : '';
}

async function loopSaveFavorite(payload) {
  try {
    await loopCall('favorites', { op: 'save', ...payload });
    studyAreaToast(loopT('favorites.saved'));
  } catch (error) {
    studyAreaToast(loopT('favorites.saveFailed', { error: errorText(error) }));
  }
}

function favoriteReportLink(source) {
  try {
    const url = new URL(source);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** 卡片上只露域名：同名报告能靠它区分，长链接也不至于撑破卡片。 */
function favoriteSourceHost(source) {
  try { return new URL(source).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/** 命中高亮：按小写索引切片，不构造正则——用户的输入不会被当成模式解释。 */
function favoriteHighlight(text, needle) {
  const source = String(text || '');
  if (!needle || !source) return source;
  const lower = source.toLowerCase();
  if (!lower.includes(needle)) return source;
  const parts = [];
  let from = 0;
  let index = lower.indexOf(needle);
  let key = 0;
  while (index >= 0) {
    if (index > from) parts.push(source.slice(from, index));
    parts.push(h('mark', { key: 'hit-' + key, className: 'loop-fav-mark' }, source.slice(index, index + needle.length)));
    key += 1;
    from = index + needle.length;
    index = lower.indexOf(needle, from);
  }
  if (from < source.length) parts.push(source.slice(from));
  return parts;
}

function StudyFavorites({ area, onOpenConversation, onOpenCourse, active = true, refreshSignal: revision = 0 }) {
  const refreshSignal = active ? revision : null;
  const [items, setItems] = useState(null);
  // 类型筛选记住上一次的选择：去别的看板转一圈回来，还停在同一个分类里。
  const [kind, setKind] = useState(() => {
    const saved = readPrefs().favoritesKind;
    return ['', 'conversation', 'report', 'question'].includes(saved) ? saved : '';
  });
  const pickKind = value => { setKind(value); writePrefs({ favoritesKind: value }); };
  // 设置里恢复默认：已挂载的收藏立即回到「全部」，搜索词、分页与草稿保留。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const reset = () => setKind('');
    window.addEventListener('deepstudy-prefs-reset', reset);
    return () => window.removeEventListener('deepstudy-prefs-reset', reset);
  }, []);
  const [query, setQuery] = useState('');
  const [ranked, setRanked] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 移除是不可撤销的，先就地确认；删除期间也只锁这一张卡，不冻住整页。
  const [confirmId, setConfirmId] = useState('');
  const [removing, setRemoving] = useState('');
  const [saving, setSaving] = useState(false);
  // 刚移除的那条：十秒内可以原样退回，超时只是提示消失。
  const [removed, setRemoved] = useState(null);
  const [openExcerpt, setOpenExcerpt] = useState({});
  // 长列表一次只铺一屏卡片，剩下的按需再铺；筛选或搜索一变就回到第一屏。
  const [limit, setLimit] = useState(24);
  const searchRef = useRef(null);
  const gridRef = useRef(null);
  const returnTo = useRef(null);
  const nextCard = useRef(null);
  const listVersion = useRef(0);
  const term = query.trim();
  const searchFor = value => { setQuery(value); searchRef.current?.focus(); };
  const clearSearch = () => searchFor('');
  const clearFilter = () => { pickKind(''); searchRef.current?.focus(); };
  const request = async body => {
    const version = ++listVersion.current;
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      const data = await loopCall('favorites', { ...body, area });
      if (version === listVersion.current) setItems(data.items);
    } catch (failure) { if (version === listVersion.current) setError(errorText(failure)); }
    finally { if (version === listVersion.current) setBusy(false); }
  };
  const removeFavorite = async id => {
    const target = (items || []).find(item => item.id === id) || null;
    setRemoving(id);
    setError('');
    try {
      const data = await loopCall('favorites', { op: 'remove', id, area });
      setItems(data.items);
      setConfirmId('');
      if (target) setRemoved(target);
    } catch (failure) { setError(errorText(failure)); }
    finally { setRemoving(''); }
  };
  const undoRemove = async () => {
    if (!removed) return;
    try {
      const data = await loopCall('favorites', { op: 'restore', item: removed, area });
      setItems(data.items);
      setRemoved(null);
      studyAreaToast(loopT('favorites.restored'));
    } catch (failure) { setError(errorText(failure)); }
  };
  // 保存单走一条流程：不冻住整页，成功后收起表单并给一句可见的回执。
  const saveDraft = async () => {
    if (!draft || !String(draft.title || '').trim()) return;
    setSaving(true);
    setError('');
    try {
      const data = await loopCall('favorites', { ...draft, op: 'save', kind: 'report', area });
      setItems(data.items);
      setDraft(null);
      studyAreaToast(loopT(data.created === false ? 'favorites.alreadySaved' : 'favorites.saved'));
    } catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  };
  // 顶栏刷新：只重读收藏列表，不动搜索词与筛选
  useEffect(() => { void request({ op: 'list' }); }, [refreshSignal]);
  // 搜索词变化时问一次服务端：启用了向量检索就按语义排序（返回排好的 id），
  // 没启用或服务端出错就退回下面的本地包含匹配。
  useEffect(() => {
    if (!active || !term || !items?.length || busy) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      loopCall('favorites', { op: 'search', query: term, area })
        .then(data => { if (!cancelled) setRanked(Array.isArray(data.ids) && data.enabled && !data.warning ? { term, area, items, ids: data.ids } : null); })
        .catch(() => { if (!cancelled) setRanked(null); });
    }, 320);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [term, area, active, items, busy]);
  useEffect(() => {
    if (!active) { setConfirmId(''); return; }
    if (returnTo.current) {
      const { id, selector } = returnTo.current;
      const card = Array.from(gridRef.current?.children || []).find(node => node.dataset.id === id);
      (card?.querySelector(selector) || searchRef.current)?.focus({ preventScroll: true });
      returnTo.current = null;
    }
  }, [active]);
  useEffect(() => { setRanked(null); }, [term, items]);
  useEffect(() => { setLimit(24); setConfirmId(''); }, [kind, term]);
  useEffect(() => {
    if (active && nextCard.current !== null) gridRef.current?.children[nextCard.current]?.focus();
    nextCard.current = null;
  }, [limit, active]);
  useEffect(() => {
    if (!removed) return undefined;
    const timer = setTimeout(() => setRemoved(null), 15000);
    return () => clearTimeout(timer);
  }, [removed]);
  if (!active) return null;
  const needle = term.toLowerCase();
  const tabs = [{ id: '', labelKey: 'favorites.allTypes' }].concat(
    Object.entries(LOOP_FAVORITE_LABELS).map(([id, labelKey]) => ({ id, labelKey })));
  // 语义排序只用于原列表和原查询，不能挤掉本地字面命中。
  const order = ranked?.term === term && ranked.area === area && ranked.items === items
    ? new Map(ranked.ids.map((id, i) => [id, i])) : null;
  const matches = !needle ? (items || []) : (items || []).filter(item => order?.has(item.id)
    || [item.title, item.excerpt, ...(item.tags || [])].some(text => String(text || '').toLowerCase().includes(needle))
    || (item.kind === 'report' && favoriteSourceHost(item.source).toLowerCase().includes(needle)));
  const totals = { '': matches.length };
  for (const item of matches) totals[item.kind] = (totals[item.kind] || 0) + 1;
  const visible = kind ? matches.filter(item => item.kind === kind) : matches;
  if (order) visible.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
  const shown = visible.slice(0, limit);
  const card = item => {
    const expanded = Boolean(openExcerpt[item.id]);
    const longExcerpt = String(item.excerpt || '').length > 180;
    const confirming = confirmId === item.id;
    // 标题就是最自然的「打开」入口：有来源时点标题直接去对应位置，没有来源就保持纯文本。
    const openSource = event => {
      returnTo.current = { id: String(item.id), selector: event.currentTarget.classList.contains('loop-fav-title-btn') ? '.loop-fav-title-btn' : '.loop-fav-card-acts button' };
      if (item.kind === 'conversation') onOpenConversation(item.source);
      else onOpenCourse(item.course);
    };
    const primary = item.kind === 'conversation' && onOpenConversation ? openSource
      : item.kind === 'question' && item.course && onOpenCourse ? openSource
        : item.kind === 'report' && favoriteReportLink(item.source) ? () => window.open(favoriteReportLink(item.source), '_blank', 'noopener')
          : null;
    return [
      h('div', { key: 'head', className: 'loop-fav-card-head' },
        h('span', { className: 'loop-pill loop-pill-quiet' }, favoriteKindLabel(item.kind)),
        item.savedAt ? h('span', { className: 'loop-fav-card-time' }, loopT('favorites.savedAt', { time: relativeText(item.savedAt) })) : null),
      h('h3', { key: 'title', className: 'loop-fav-card-title' },
        primary
          ? h('button', {
            type: 'button', className: 'loop-fav-title-btn',
            title: loopT('favorites.openItemAria', { title: item.title }),
            onClick: primary,
          }, favoriteHighlight(item.title, needle))
          : favoriteHighlight(item.title, needle)),
      item.kind === 'report' && favoriteSourceHost(item.source)
        ? h('p', { key: 'source', className: 'loop-fav-card-source' }, favoriteHighlight(favoriteSourceHost(item.source), needle))
        : null,
      item.excerpt
        ? h('p', { key: 'excerpt', className: 'loop-fav-card-excerpt' + (expanded ? ' is-open' : '') }, favoriteHighlight(item.excerpt, needle))
        : null,
      longExcerpt ? h('button', {
        key: 'expand', type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-fav-expand', 'aria-expanded': expanded,
        onClick: () => setOpenExcerpt({ ...openExcerpt, [item.id]: !expanded }),
      }, expanded ? loopT('favorites.collapse') : loopT('favorites.expand')) : null,
      item.tags && item.tags.length
        ? h('ul', { key: 'tags', className: 'loop-fav-card-tags' }, item.tags.map(tag => h('li', { key: tag },
          h('button', {
            type: 'button', className: 'loop-fav-tag',
            title: loopT('favorites.tagFilterAria', { tag }),
            onClick: () => searchFor(tag),
          }, favoriteHighlight(tag, needle)))))
        : null,
      item.answer
        ? h('details', { key: 'answer', className: 'loop-fav-card-answer' },
          h('summary', null, loopT('favorites.viewAnswer')),
          h('p', { className: 'loop-favorite-excerpt' }, item.answer))
        : null,
      confirming
        ? h('div', { key: 'confirm', className: 'loop-fav-confirm', role: 'group', 'aria-label': loopT('favorites.removeConfirmHint') },
          h('span', { className: 'loop-fav-confirm-hint' }, loopT('favorites.removeConfirmFor', { title: item.title })),
          h('button', {
            type: 'button', className: 'loop-btn loop-btn-danger loop-btn-sm',
            disabled: removing === item.id, onClick: () => removeFavorite(item.id),
          }, removing === item.id ? loopT('favorites.removing') : loopT('favorites.removeConfirm')),
          h('button', {
            type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
            disabled: removing === item.id, onClick: () => setConfirmId(''),
          }, loopT('favorites.removeCancel')))
        : h('div', { key: 'acts', className: 'loop-fav-card-acts' },
          item.kind === 'conversation' && onOpenConversation
            ? h('button', {
              type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm',
              'aria-label': loopT('favorites.openItemAria', { title: item.title }),
              onClick: openSource,
            }, loopT('favorites.openConversation'))
            : null,
          item.kind === 'question' && item.course && onOpenCourse
            ? h('button', {
              type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm',
              'aria-label': loopT('favorites.openItemAria', { title: item.title }),
              onClick: openSource,
            }, loopT('favorites.questionSource'))
            : null,
          item.kind === 'report' && favoriteReportLink(item.source)
            ? h('a', {
              key: 'link', className: 'loop-btn loop-btn-secondary loop-btn-sm',
              href: favoriteReportLink(item.source), target: '_blank', rel: 'noopener noreferrer',
              'aria-label': loopT('favorites.openItemAria', { title: item.title }),
            }, loopT('favorites.reportSource'))
            : null,
          h('button', {
            type: 'button', key: 'remove', className: 'loop-btn loop-btn-text loop-btn-sm loop-fav-remove', disabled: Boolean(removing),
            'aria-label': loopT('favorites.removeAria', { title: item.title }),
            onClick: () => setConfirmId(item.id),
          }, loopT('favorites.remove'))),
    ];
  };
  const openDraft = () => setDraft({ title: '', excerpt: '', source: '', tags: '' });
  // 标签是逗号分隔的自由文本，输入时就把解析结果摆出来，免得存完才知道会切成什么样。
  const draftTags = draft ? String(draft.tags || '').split(/[,，]/).map(tag => tag.trim()).filter(Boolean).slice(0, 8) : [];
  // 标题必填，摘录与来源至少有一项——否则服务端一定会打回，不如先不让点。
  const draftReady = Boolean(draft)
    && Boolean(String(draft.title || '').trim())
    && Boolean(String(draft.excerpt || '').trim() || String(draft.source || '').trim());
  // 三种「空」不是一回事：没收藏过、类型下没有、搜索没命中，给的下一步动作各不相同。
  const empty = !items ? (error ? null : h('p', { className: 'loop-fav-status' }, loopT('favorites.loading')))
    : visible.length ? null
      : needle && items.length ? h('div', { className: 'loop-fav-empty loop-empty-panel', role: 'status' },
        h('span', { className: 'loop-empty-panel-icon', 'aria-hidden': 'true' }, h(Icon, { name: 'search', size: 22 })),
        h('p', { className: 'loop-fav-empty-title loop-empty-panel-title' }, loopT('favorites.emptySearchTitle')),
        h('p', { className: 'loop-fav-empty-body loop-empty-panel-note' }, loopT('favorites.emptySearch')),
        h('div', { className: 'loop-fav-empty-acts loop-empty-panel-actions' },
          kind ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: clearFilter }, loopT('favorites.searchAll')) : null,
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: clearSearch }, loopT('favorites.clearSearch'))))
        : items.length ? h('div', { className: 'loop-fav-empty loop-empty-panel' },
          h('span', { className: 'loop-empty-panel-icon', 'aria-hidden': 'true' }, h(Icon, { name: 'bookmark', size: 22 })),
          h('p', { className: 'loop-fav-empty-title loop-empty-panel-title' }, loopT('favorites.emptyKindTitle')),
          h('p', { className: 'loop-fav-empty-body loop-empty-panel-note' }, loopT('favorites.emptyKind')),
          h('div', { className: 'loop-empty-panel-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: clearFilter }, loopT('favorites.clearFilter'))))
          : h('div', { className: 'loop-fav-empty loop-empty-panel' },
            h('span', { className: 'loop-empty-panel-icon', 'aria-hidden': 'true' }, h(Icon, { name: 'bookmark', size: 22 })),
            h('p', { className: 'loop-fav-empty-title loop-empty-panel-title' }, loopT('favorites.emptyTitle')),
            h('p', { className: 'loop-fav-empty-body loop-empty-panel-note' }, loopT('favorites.empty')),
            h('div', { className: 'loop-empty-panel-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: openDraft }, loopT('favorites.newReport'))));
  return h('section', {
    className: 'loop-favorites', 'aria-label': loopT('favorites.aria'), 'aria-busy': busy || Boolean(removing),
    onFocus: () => { returnTo.current = null; },
    onKeyDown: event => {
      // 「/」聚焦搜索，焦点落在面板内任何位置都能用；Esc 先退确认态、再清搜索词。
      const tag = String((event.target && event.target.tagName) || '').toLowerCase();
      if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent?.isComposing) return;
      if (event.key === '/' && tag !== 'input' && tag !== 'textarea') {
        event.preventDefault();
        if (searchRef.current) searchRef.current.focus();
        return;
      }
      if (event.key !== 'Escape' || draft) return;
      if (confirmId || query) event.preventDefault();
      if (confirmId) setConfirmId('');
      else if (query) clearSearch();
    },
  },
    h('header', { className: 'loop-fav-head' },
      h('div', { className: 'loop-fav-heading' },
        h('h2', null, loopT('favorites.aria')),
        h('p', null, loopT('favorites.lead'))),
      h('button', {
        type: 'button', className: 'loop-btn loop-btn-primary', disabled: busy || Boolean(draft),
        onClick: openDraft,
      }, h(Icon, { name: 'plus', size: 15 }), loopT('favorites.newReport'))),
    h('div', { className: 'loop-fav-search', role: 'search', 'aria-label': loopT('favorites.searchAria') },
      h('input', {
        ref: searchRef,
        type: 'search', value: query, onChange: event => setQuery(event.target.value),
        placeholder: loopT('favorites.search'), 'aria-label': loopT('favorites.searchAria'),
        title: loopT('favorites.searchHint'), 'aria-keyshortcuts': '/',
      }),
      query
        ? h('button', {
          type: 'button', className: 'loop-fav-search-clear',
          'aria-label': loopT('favorites.clearSearch'), title: loopT('favorites.clearSearch'),
          onClick: clearSearch,
        }, h(Icon, { name: 'close', size: 13 }))
        : h('kbd', { 'aria-hidden': 'true' }, '/')),
    h('div', {
      className: 'loop-fav-tabs', role: 'group', 'aria-label': loopT('favorites.tabAria'),
      onKeyDown: event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = buttons.indexOf(event.target);
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length;
        pickKind(tabs[next].id); buttons[next].focus();
      },
    },
      tabs.map(tab => h('button', {
        key: tab.id || 'all', type: 'button', className: 'loop-fav-tab',
        'aria-pressed': kind === tab.id, onClick: () => pickKind(tab.id),
      }, loopT(tab.labelKey), h('span', { className: 'loop-fav-tab-count' }, String(totals[tab.id] || 0))))),
    draft ? h('form', {
      className: 'loop-fav-draft',
      onSubmit: event => { event.preventDefault(); void saveDraft(); },
      onKeyDown: event => { if (event.key === 'Escape') setDraft(null); },
    },
    h('h3', null, loopT('favorites.newReport')),
    h('label', { className: 'loop-field' },
      h('span', null, loopT('favorites.title')),
      h('input', { autoFocus: true, value: draft.title, maxLength: 160, required: true, placeholder: loopT('favorites.title'), onChange: event => setDraft({ ...draft, title: event.target.value }) })),
    h('label', { className: 'loop-field' },
      h('span', null, loopT('favorites.excerptAria')),
      h('textarea', { value: draft.excerpt, maxLength: 12000, placeholder: loopT('favorites.excerptPlaceholder'), onChange: event => setDraft({ ...draft, excerpt: event.target.value }) })),
    h('div', { className: 'loop-field-row' },
      h('label', { className: 'loop-field' },
        h('span', null, loopT('favorites.source')),
        h('input', { value: draft.source, type: 'url', maxLength: 2048, placeholder: loopT('favorites.source'), onChange: event => setDraft({ ...draft, source: event.target.value }) })),
      h('label', { className: 'loop-field' },
        h('span', null, loopT('favorites.tagsAria')),
        h('input', { value: draft.tags, maxLength: 250, placeholder: loopT('favorites.tagsPlaceholder'), onChange: event => setDraft({ ...draft, tags: event.target.value }) }))),
    draftTags.length
      ? h('div', { className: 'loop-fav-draft-tags' }, draftTags.map(tag => h('span', { key: tag, className: 'loop-fav-draft-tag' }, tag)))
      : null,
    h('div', { className: 'loop-fav-draft-acts' },
      h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: saving || !draftReady }, saving ? loopT('favorites.saving') : loopT('favorites.save')),
      h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => setDraft(null) }, loopT('favorites.cancel'))),
    draftReady ? null : h('p', { className: 'loop-fav-draft-hint' }, loopT('favorites.draftHint'))) : null,
    removed
      ? h('div', { className: 'loop-fav-undo', role: 'status' },
        h('span', { className: 'loop-fav-undo-text' }, loopT('favorites.removedOne', { title: removed.title })),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => { void undoRemove(); } }, loopT('favorites.undo')))
      : null,
    error ? h('p', { className: 'loop-fav-error', role: 'alert' }, error) : null,
    !items && error ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: () => request({ op: 'list' }) }, loopT('favorites.retry')) : null,
    needle && visible.length ? h('p', { className: 'loop-fav-count', role: 'status' }, loopT('favorites.resultCount', { n: visible.length })) : null,
    !draft && empty,
    visible.length
      ? h('ul', { ref: gridRef, className: 'loop-fav-grid' }, shown.map(item =>
        h('li', { key: item.id, tabIndex: -1, className: 'loop-fav-card', 'data-id': item.id, 'data-kind': item.kind }, card(item))))
      : null,
    visible.length > shown.length
      ? h('div', { className: 'loop-fav-more' }, h('button', {
        type: 'button', className: 'loop-btn loop-btn-secondary',
        onClick: () => { nextCard.current = shown.length; setLimit(limit + 24); },
      }, loopT('favorites.showMore', { n: visible.length - shown.length })))
      : null);
}
