/** 四层日历：同一格里能叠「任务截止 / 回访到期 / 复述到期 / 学习足迹」，全部来自当前学习区。 */
const CAL_LAYERS = [
  { id: 'tasks', labelKey: 'cal.layer.tasks.label', shortKey: 'cal.layer.tasks.short', hintKey: 'cal.layer.tasks.hint' },
  { id: 'reviews', labelKey: 'cal.layer.reviews.label', shortKey: 'cal.layer.reviews.short', hintKey: 'cal.layer.reviews.hint' },
  { id: 'recall', labelKey: 'cal.layer.recall.label', shortKey: 'cal.layer.recall.short', hintKey: 'cal.layer.recall.hint' },
  { id: 'footprints', labelKey: 'cal.layer.footprints.label', shortKey: 'cal.layer.footprints.short', hintKey: 'cal.layer.footprints.hint' },
];
const CAL_DEFAULT_LAYERS = ['tasks', 'reviews', 'recall'];
const CAL_LAYER_PREF = 'calendarLayers';
const CAL_VIEWS = [{ id: 'day', labelKey: 'cal.view.day' }, { id: 'week', labelKey: 'cal.view.week' }, { id: 'month', labelKey: 'cal.view.month' }];
const CAL_VIEW_PREF = 'calendarView';
const CAL_WEEKDAY_KEYS = ['weekday.0', 'weekday.1', 'weekday.2', 'weekday.3', 'weekday.4', 'weekday.5', 'weekday.6'];
const calendarWeekday = day => loopT(CAL_WEEKDAY_KEYS[day] || 'weekday.0');
const calendarLayerLabel = layer => loopT(layer.labelKey);
const calendarLayerShort = layer => loopT(layer.shortKey);
const calendarLayerHint = layer => loopT(layer.hintKey);
function readCalendarLayers() {
  const saved = readPrefs()[CAL_LAYER_PREF];
  const ids = Array.isArray(saved) ? saved.filter(id => CAL_LAYERS.some(layer => layer.id === id)) : [];
  return new Set(ids.length ? ids : CAL_DEFAULT_LAYERS);
}
function readCalendarView() {
  const saved = readPrefs()[CAL_VIEW_PREF];
  return CAL_VIEWS.some(view => view.id === saved) ? saved : 'month';
}
const calendarDay = value => new Date(value + 'T00:00:00Z');
const calendarKey = date => date.toISOString().slice(0, 10);
/**
 * 服务端按「题目」逐条记账：同一课时的多道题共享同一个 nodeTitle，到了日历上就成了
 * 一屏同名条目。这里只做展示层合并——同标题同出处合成一行，并记住合并了几条。
 */
function groupCalendarItems(items) {
  const groups = new Map();
  for (const item of items) {
    const id = String(item.title || '') + '\u0000' + String(item.meta || '');
    const found = groups.get(id);
    if (found) found.count += 1;
    else groups.set(id, { key: item.key, title: String(item.title || ''), meta: String(item.meta || ''), at: item.at || '', count: 1 });
  }
  return [...groups.values()];
}

function StudyCalendar({ onReview, busy, active: visible = true, refreshSignal: revision = 0 }) {
  const refreshSignal = visible ? revision : null;
  const [data, setData] = useState(null);
  const [date, setDate] = useState('');
  const [mode, setMode] = useState(readCalendarView);
  const [draft, setDraft] = useState(null);
  const lunarMonth = mode === 'month' && loopT('cal.weekday.1') === '一' ? date.slice(0, 7) : '';
  const lunar = useMemo(() => {
    if (!lunarMonth) return [];
    const formatter = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { timeZone: 'UTC', month: 'long', day: 'numeric' });
    if (formatter.resolvedOptions().calendar !== 'chinese') return [];
    const at = calendarDay(lunarMonth + '-01');
    const labels = [];
    for (let day = 1; day <= 31; day++) {
      at.setUTCDate(day);
      const parts = formatter.formatToParts(at);
      const n = Number(parts.find(p => p.type === 'day').value);
      labels[day] = n === 1 ? parts.find(p => p.type === 'month').value
        : n === 10 ? '初十' : n === 20 ? '二十' : n === 30 ? '三十'
        : '初十廿'[Math.floor(n / 10)] + '十一二三四五六七八九'[n % 10];
    }
    return labels;
  }, [lunarMonth]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [layers, setLayers] = useState(readCalendarLayers);
  // 某一层当天条目太多时先折起来；展开状态只活在这一次打开里，刷新当前页不会重置。
  const [expanded, setExpanded] = useState({});
  // 点标题弹出的年月选择：只记「正在浏览哪一年」，选完月份才真正跳转。
  const [picker, setPicker] = useState(null);
  const pickerButton = useRef(null);
  const boardRef = useRef(null);
  const closePicker = () => { setPicker(null); pickerButton.current?.focus(); };
  const shiftPicker = amount => {
    const view = calendarDay(picker.month + '-01');
    view.setUTCMonth(view.getUTCMonth() + amount);
    setPicker({ month: calendarKey(view).slice(0, 7) });
  };
  // 学习安排的删除确认：只锁住正在确认的那一条，其余照常可点。
  const [confirmPlan, setConfirmPlan] = useState('');
  const request = async body => {
    if (!visible) return;
    setPending(true);
    setError('');
    try {
      const result = await loopCall('calendar', { ...body, timezone: learnerTimeZone() });
      setData(result);
      setDate(current => current || result.today);
      if (body.op !== 'list') setDraft(null);
      if (body.op === 'save') { setDate(body.date); studyAreaToast(loopT('cal.planSaved')); }
      if (body.op === 'remove') { setConfirmPlan(''); studyAreaToast(loopT('cal.planRemoved')); }
    } catch (error) { setError(errorText(error)); }
    finally { setPending(false); }
  };
  // 顶栏「刷新当前页」只重读日历，不动当前选中日期与视图偏好
  useEffect(() => { void request({ op: 'list' }); }, [refreshSignal]);
  useEffect(() => { if (!visible) { setPicker(null); setConfirmPlan(''); } }, [visible]);
  // 设置里恢复默认：视图与图层立即回默认；保留当前选中日期，也不重拉数据。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const reset = () => { setMode('month'); setLayers(new Set(CAL_DEFAULT_LAYERS)); };
    window.addEventListener('deepstudy-prefs-reset', reset);
    return () => window.removeEventListener('deepstudy-prefs-reset', reset);
  }, []);
  const toggleLayer = id => {
    const next = new Set(layers);
    if (next.has(id)) next.delete(id); else next.add(id);
    setLayers(next);
    writePrefs({ [CAL_LAYER_PREF]: CAL_LAYERS.filter(layer => next.has(layer.id)).map(layer => layer.id) });
  };
  const switchMode = next => { setMode(next); writePrefs({ [CAL_VIEW_PREF]: next }); };
  if (!date || !data) return h('section', { className: 'loop-calendar', 'aria-label': loopT('cal.aria') },
    h('div', { className: 'loop-cal-blank' },
      error ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: () => request({ op: 'list' }) }, loopT('cal.retry', { error }))
        : h('p', { className: 'loop-cal-empty' }, loopT('cal.loading'))));
  const month = date.slice(0, 7);
  const start = calendarDay(month + '-01');
  const first = (start.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = Math.ceil((first + days) / 7) * 7;
  const dayKey = day => month + '-' + String(day).padStart(2, '0');
  const layerOf = id => (data.layers && data.layers[id]) || { total: 0, days: {}, items: {} };
  const countOf = (id, key) => Number(layerOf(id).days[key]) || 0;
  const itemsOf = (id, key) => layerOf(id).items[key] || [];
  const active = CAL_LAYERS.filter(layer => layers.has(layer.id));
  const selected = calendarDay(date);
  const monthKeys = Array.from({ length: days }, (_, i) => dayKey(i + 1));
  const weekBegin = (() => { const from = calendarDay(date); from.setUTCDate(from.getUTCDate() - ((from.getUTCDay() + 6) % 7)); return from; })();
  const weekEnd = new Date(weekBegin.getTime() + 6 * 86400000);
  const weekKeys = Array.from({ length: 7 }, (_, i) => calendarKey(new Date(weekBegin.getTime() + i * 86400000)));
  const rangeKeys = mode === 'month' ? monthKeys : mode === 'week' ? weekKeys : [date];
  const rangeCount = id => rangeKeys.reduce((sum, key) => sum + countOf(id, key), 0);
  const rangePlans = data.plans.filter(plan => rangeKeys.indexOf(plan.date) >= 0).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const plansOf = key => data.plans.filter(plan => plan.date === key);
  const visiblePlans = plansOf(date);
  const isToday = date === data.today;
  const title = mode === 'month'
    ? loopT('cal.monthYear', { y: start.getUTCFullYear(), m: start.getUTCMonth() + 1 })
    : mode === 'week'
      ? loopT('cal.weekRange', { m1: weekBegin.getUTCMonth() + 1, d1: weekBegin.getUTCDate(), m2: weekEnd.getUTCMonth() + 1, d2: weekEnd.getUTCDate() })
      : loopT('cal.dayFull', { m: selected.getUTCMonth() + 1, d: selected.getUTCDate(), week: calendarWeekday(selected.getUTCDay()) });
  const stepLabel = mode === 'month' ? [loopT('cal.prevMonth'), loopT('cal.nextMonth')] : mode === 'week' ? [loopT('cal.prevWeek'), loopT('cal.nextWeek')] : [loopT('cal.prevDay'), loopT('cal.nextDay')];
  const shift = amount => {
    const next = calendarDay(date);
    if (mode === 'month') {
      // 从 31 日翻到短月要落在月末，直接 setUTCMonth 会溢出到下一个月。
      const day = next.getUTCDate();
      next.setUTCMonth(next.getUTCMonth() + amount + 1, 0);
      next.setUTCDate(Math.min(day, next.getUTCDate()));
    }
    else next.setUTCDate(next.getUTCDate() + amount * (mode === 'week' ? 7 : 1));
    setDate(calendarKey(next));
    setDraft(null);
  };
  const goToday = () => { setDate(data.today); setDraft(null); };
  const select = key => { setDate(key); setDraft(null); };
  // 视图切换与翻页会换掉原来的按钮，焦点跟着落到新选中的那天，键盘操作不会断。
  const keepFocus = () => {
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 0);
    frame(() => {
      const board = boardRef.current;
      if (!board) return;
      const target = board.querySelector('.loop-cal-days [aria-pressed="true"], .loop-cal-board [aria-pressed="true"]')
        || board.querySelector('.loop-cal-title');
      if (target && typeof target.focus === 'function') target.focus();
    });
  };
  /**
   * 面板内键盘：←/→ 按当前视图翻页、T 回今天、1/2/3 切日/周/月、Esc 收起年月面板。
   * 焦点在输入框（写学习安排）里时全部让回原生行为，避免把日期输错。
   */
  const onKeyDown = event => {
    const tag = String((event.target && event.target.tagName) || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (picker) {
      if (event.key === 'Escape') closePicker();
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') shiftPicker(event.key === 'ArrowRight' ? 1 : -1);
      else return;
      event.preventDefault();
      return;
    }
    const views = { 1: 'day', 2: 'week', 3: 'month' };
    if (views[event.key]) { switchMode(views[event.key]); keepFocus(); event.preventDefault(); return; }
    if (event.key === 'ArrowLeft') { shift(-1); keepFocus(); event.preventDefault(); return; }
    if (event.key === 'ArrowRight') { shift(1); keepFocus(); event.preventDefault(); return; }
    if (event.key === 't' || event.key === 'T') { goToday(); keepFocus(); event.preventDefault(); }
  };
  /** 月历面板：一次点选直接落到具体某天，日/周/月三种视图里都能用。 */
  const renderPicker = () => {
    const view = calendarDay(picker.month + '-01');
    const offset = (view.getUTCDay() + 6) % 7;
    const total = new Date(Date.UTC(view.getUTCFullYear(), view.getUTCMonth() + 1, 0)).getUTCDate();
    const cellCount = Math.ceil((offset + total) / 7) * 7;
    return h('div', { className: 'loop-cal-picker-wrap', onBlur: e => {
      if (e.relatedTarget && e.relatedTarget !== pickerButton.current && !e.currentTarget.contains(e.relatedTarget)) setPicker(null);
    } },
      h('button', {
        type: 'button', className: 'loop-cal-picker-scrim', tabIndex: -1,
        'aria-label': loopT('cal.closePicker'), onClick: closePicker,
      }),
      h('div', { className: 'loop-cal-picker', role: 'dialog', 'aria-label': loopT('cal.pickMonth') },
        h('div', { className: 'loop-cal-picker-head' },
          h('button', {
            type: 'button', className: 'loop-icon-btn',
            title: loopT('cal.prevMonth'), 'aria-label': loopT('cal.prevMonth'),
            autoFocus: true, onClick: () => shiftPicker(-1),
          }, h(Icon, { name: 'back', size: 14 })),
          h('span', { className: 'loop-cal-picker-year', role: 'status' }, loopT('cal.monthYear', { y: view.getUTCFullYear(), m: view.getUTCMonth() + 1 })),
          h('button', {
            type: 'button', className: 'loop-icon-btn',
            title: loopT('cal.nextMonth'), 'aria-label': loopT('cal.nextMonth'),
            onClick: () => shiftPicker(1),
          }, h(Icon, { name: 'chevron', size: 14 }))),
        h('div', { className: 'loop-cal-picker-week', 'aria-hidden': 'true' },
          Array.from({ length: 7 }, (_, index) => h('span', { key: index }, calendarWeekday((index + 1) % 7)))),
        h('div', { className: 'loop-cal-picker-grid' },
          Array.from({ length: cellCount }, (_, index) => {
            const day = index - offset + 1;
            if (day < 1 || day > total) return h('span', { key: 'pad-' + index, className: 'loop-cal-picker-day is-blank' });
            const key = picker.month + '-' + pad2(day);
            return h('button', {
              key, type: 'button',
              className: 'loop-cal-picker-day'
                + (key === date ? ' is-current' : '')
                + (key === data.today ? ' is-today' : ''),
              'aria-pressed': key === date,
              'aria-label': key, onClick: () => { closePicker(); select(key); },
            }, day);
          }))));
  };
  const dayNumber = Array.from({ length: cells }, (_, index) => index - first + 1);
  // 月格只有 ~60px：最多两行标记，超出用「+N」收口，避免把格子撑破。
  const marksOf = key => {
    const due = active.filter(layer => countOf(layer.id, key));
    if (!due.length) return null;
    const compact = due.length > 2;
    const shown = compact ? due.slice(0, 1) : due;
    return h('span', { className: 'loop-cal-day-marks', 'aria-hidden': 'true' },
      shown.map(layer => h('span', { key: layer.id, className: 'loop-cal-mark', 'data-layer': layer.id },
        h('i', { className: 'loop-cal-dot' }), countOf(layer.id, key) + ' ' + calendarLayerShort(layer))),
      compact ? h('span', { key: 'more', className: 'loop-cal-mark is-more' }, '+' + (due.length - 1)) : null);
  };
  /** 条目上最有用的时间是「什么时候到期/发生」：当天给时刻，逾期给天数，跨天给日期。 */
  const itemTime = (item, layerId) => {
    if (layerId === 'tasks' || !item.at) return '';
    const at = parseDate(item.at);
    if (!at) return '';
    const day = isoDay(at);
    if (day === data.today) return clockText(item.at);
    if (day < data.today && layerId !== 'footprints') {
      const late = Math.round((Date.parse(data.today + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) / 86400000);
      return late > 0 ? loopT('cal.daysLate', { n: late }) : clockText(item.at);
    }
    return loopT('cal.dateShort', { m: at.getMonth() + 1, d: at.getDate() });
  };
  const dayChips = active.filter(layer => countOf(layer.id, date)).map(layer => h('span', {
    key: layer.id, className: 'loop-cal-chip', 'data-layer': layer.id,
  }, h('i', { className: 'loop-cal-dot', 'aria-hidden': 'true' }),
  String(countOf(layer.id, date)) + ' ' + calendarLayerShort(layer)));
  const layerRow = layer => h('li', { key: layer.id },
    h('button', {
      type: 'button', className: 'loop-cal-layer', 'data-layer': layer.id,
      'aria-pressed': layers.has(layer.id),
      title: calendarLayerHint(layer),
      onClick: () => toggleLayer(layer.id),
    },
    h('span', { className: 'loop-cal-layer-check', 'aria-hidden': 'true' }, layers.has(layer.id) ? h(Icon, { name: 'check', size: 12 }) : null),
    h('span', { className: 'loop-cal-layer-name' }, calendarLayerLabel(layer)),
    h('span', { className: 'loop-cal-layer-count' }, String(rangeCount(layer.id)))));
  const daySection = layer => {
    const items = itemsOf(layer.id, date);
    if (!items.length) return null;
    const groups = groupCalendarItems(items);
    const total = Number(countOf(layer.id, date)) || items.length;
    const open = Boolean(expanded[layer.id]);
    const visible = open ? groups : groups.slice(0, 5);
    const hidden = groups.length - visible.length;
    // 回访这一层是可以直接动手的：点任意一条就开今天的回访队列。
    const actionable = layer.id === 'reviews' && isToday && data.dueNow > 0 && typeof onReview === 'function';
    const cells = group => {
      const time = itemTime(group, layer.id);
      const head = h('span', { key: 'body', className: 'loop-cal-day-item-body' },
        h('span', { className: 'loop-cal-day-item-title' }, group.title),
        (group.meta || time) ? h('span', { className: 'loop-cal-day-item-meta' },
          group.meta || null,
          group.meta && time ? h('span', { className: 'loop-cal-sep', 'aria-hidden': 'true' }, ' · ') : null,
          time || null) : null);
      return [
        h('span', { key: 'dot', className: 'loop-cal-day-item-dot', 'aria-hidden': 'true' }),
        head,
        group.count > 1 ? h('span', { key: 'count', className: 'loop-cal-day-item-count' }, '×' + group.count) : null,
      ];
    };
    return h('section', { key: layer.id, className: 'loop-cal-day-layer', 'data-layer': layer.id },
      h('div', { className: 'loop-cal-day-layer-head' },
        h('h5', null, calendarLayerLabel(layer)),
        h('span', null, groups.length < total
          ? loopT('cal.groupedCount', { n: total, m: groups.length })
          : loopT('cal.itemsCount', { n: total }))),
      h('ul', { className: 'loop-cal-day-items' },
        visible.map(group => h('li', { key: group.key, className: 'loop-cal-day-item' + (actionable ? ' is-actionable' : '') },
          actionable
            ? h('button', {
              type: 'button', className: 'loop-cal-day-item-btn',
              title: loopT('cal.reviewItemTitle'), disabled: Boolean(busy), onClick: onReview,
            }, cells(group))
            : cells(group)))),
      hidden > 0 ? h('button', {
        type: 'button', className: 'loop-btn loop-btn-text loop-cal-more',
        onClick: () => setExpanded({ ...expanded, [layer.id]: true }),
      }, loopT('cal.moreItems', { n: hidden })) : null,
      open && groups.length > 5 ? h('button', {
        type: 'button', className: 'loop-btn loop-btn-text loop-cal-more',
        onClick: () => setExpanded({ ...expanded, [layer.id]: false }),
      }, loopT('cal.fewerItems')) : null);
  };
  // 安排有专用可编辑列表；避免在所选日期下再出现一组完全相同的只读行。
  const daySections = active.filter(layer => mode === 'day' || layer.id !== 'tasks').map(daySection).filter(Boolean);
  const dayAria = (key, day) => loopT('cal.dateShort', { m: Number(key.slice(5, 7)), d: day })
    + (key === data.today ? loopT('cal.todaySuffix') : '')
    + active.filter(layer => countOf(layer.id, key)).map(layer => loopT('cal.countLayer', { n: countOf(layer.id, key), layer: calendarLayerLabel(layer) })).join('');
  const renderMonth = () => h('div', { className: 'loop-cal-month' },
    h('div', { className: 'loop-cal-week', 'aria-hidden': 'true' },
      [1, 2, 3, 4, 5, 6, 0].map(day => {
        const key = CAL_WEEKDAY_KEYS[day];
        return h('span', { key }, loopT('cal.weekday.' + day));
      })),
    h('div', { className: 'loop-cal-days' },
      dayNumber.map(offset => {
        const outside = offset < 1 || offset > days;
        const key = outside ? calendarKey(new Date(start.getTime() + (offset - 1) * 86400000)) : dayKey(offset);
        const day = Number(key.slice(-2));
        const plans = layers.has('tasks') ? plansOf(key) : [];
        const label = dayAria(key, day) + plans.map(plan => ' · ' + plan.title).join('');
        const classes = ['loop-cal-day'];
        if (outside) classes.push('is-outside');
        if (key === date) classes.push('is-selected');
        if (key === data.today) classes.push('is-today');
        if (active.some(layer => countOf(layer.id, key))) classes.push('has-due');
        return h('button', {
          type: 'button', key, className: classes.join(' '),
          'aria-pressed': key === date, 'aria-label': label, title: label,
          'aria-current': key === data.today ? 'date' : undefined,
          onClick: () => { select(key); if (outside) keepFocus(); },
        },
        h('span', { className: 'loop-cal-day-num' }, String(day)),
        !outside && lunar[day] && h('small', null, lunar[day]),
        plans.length > 0 && h('span', { className: 'loop-cal-preview' }, plans[0].title),
        marksOf(key));
      })));
  const renderWeek = () => h('div', { className: 'loop-cal-board', role: 'group', 'aria-label': loopT('cal.weekAria') },
    weekKeys.map(key => {
      const day = calendarDay(key);
      const classes = ['loop-cal-wcell'];
      if (key === date) classes.push('is-selected');
      if (key === data.today) classes.push('is-today');
      const label = loopT('cal.dateShort', { m: day.getUTCMonth() + 1, d: day.getUTCDate() });
      return h('button', {
        type: 'button', key, className: classes.join(' '),
        'aria-pressed': key === date,
        'aria-label': label + (key === data.today ? loopT('cal.todaySuffix') : '')
          + active.filter(layer => countOf(layer.id, key)).map(layer => loopT('cal.countLayer', { n: countOf(layer.id, key), layer: calendarLayerLabel(layer) })).join(''),
        onClick: () => select(key),
      },
      h('span', { className: 'loop-cal-wcell-head' },
        h('span', { className: 'loop-cal-wcell-week' }, calendarWeekday(day.getUTCDay())),
        h('span', { className: 'loop-cal-wcell-num' }, String(day.getUTCDate()))),
      marksOf(key));
    }));
  const renderDay = () => h('div', { className: 'loop-cal-board is-day', 'aria-label': loopT('cal.dayBoardAria') },
    daySections.length
      ? daySections
      : h('p', { className: 'loop-cal-empty' }, active.length ? loopT('cal.emptyDay') : loopT('cal.noLayers')));
  return h('section', { className: 'loop-calendar', ref: boardRef, 'aria-label': loopT('cal.aria'), 'aria-busy': pending, onKeyDown },
    h('header', { className: 'loop-cal-head' },
      h('div', { className: 'loop-cal-heading' },
        h('h2', null,
          h('span', { className: 'loop-cal-title-wrap' },
            h('button', {
              type: 'button', className: 'loop-cal-title', ref: pickerButton,
              'aria-haspopup': 'dialog', 'aria-expanded': Boolean(picker), 'aria-label': title + ' · ' + loopT('cal.pickMonth'),
              title: loopT('cal.pickMonth'),
              onClick: () => setPicker(picker ? null : { month: date.slice(0, 7) }),
            }, title, h('span', { className: 'loop-cal-title-caret', 'aria-hidden': 'true' }, h(Icon, { name: 'chevron', size: 14 }))))),
        picker ? renderPicker() : null,
        h('p', { className: 'loop-cal-summary' },
          h('span', null, rangeCount('reviews') ? loopT('cal.summary.reviews', { n: rangeCount('reviews') }) : loopT('cal.summary.noReviews')),
          h('span', { className: 'loop-cal-sep', 'aria-hidden': 'true' }, '·'),
          h('span', null, rangeCount('recall') ? loopT('cal.summary.recall', { n: rangeCount('recall') }) : loopT('cal.summary.noRecall')),
          h('span', { className: 'loop-cal-sep', 'aria-hidden': 'true' }, '·'),
          h('span', null, rangePlans.length ? loopT('cal.summary.plans', { n: rangePlans.length }) : loopT('cal.summary.noPlans')),
          rangeCount('footprints') ? h('span', { className: 'loop-cal-sep', 'aria-hidden': 'true' }, '·') : null,
          rangeCount('footprints') ? h('span', null, loopT('cal.summary.footprints', { n: rangeCount('footprints') })) : null)),
      h('div', { className: 'loop-cal-nav' },
        h('div', { className: 'loop-cal-view', role: 'group', 'aria-label': loopT('cal.viewAria'), title: loopT('cal.keyboardHint') },
          CAL_VIEWS.map((view, index) => h('button', {
            key: view.id, type: 'button', className: 'loop-cal-view-btn',
            'aria-pressed': mode === view.id, 'aria-keyshortcuts': String(index + 1), onClick: () => switchMode(view.id),
          }, loopT(view.labelKey)))),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': stepLabel[0], 'aria-keyshortcuts': 'ArrowLeft', title: stepLabel[0], onClick: () => shift(-1) }, h(Icon, { name: 'back', size: 16 })),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-cal-today', 'aria-keyshortcuts': 'T', title: loopT('cal.keyboardHint'), onClick: goToday }, loopT('cal.today')),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': stepLabel[1], 'aria-keyshortcuts': 'ArrowRight', title: stepLabel[1], onClick: () => shift(1) }, h(Icon, { name: 'chevron', size: 16 })))),
    h('div', { className: 'loop-cal-body' },
      h('aside', { className: 'loop-cal-rail', 'aria-label': loopT('cal.sourcesAria') },
        h('div', { className: 'loop-cal-block' },
          h('div', { className: 'loop-cal-block-head' },
            h('h4', null, loopT('cal.fromWorkspace')),
            h('span', { className: 'loop-cal-block-hint' }, loopT('cal.local'))),
          h('ul', { className: 'loop-cal-layers' }, CAL_LAYERS.map(layerRow)),
          !active.length && h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => {
            setLayers(new Set(CAL_DEFAULT_LAYERS)); writePrefs({ [CAL_LAYER_PREF]: CAL_DEFAULT_LAYERS });
          } }, loopT('cal.restoreLayers'))),
        h('div', { className: 'loop-cal-block' },
          h('div', { className: 'loop-cal-block-head' },
            h('h4', null, mode === 'month' ? loopT('cal.monthPlans') : mode === 'week' ? loopT('cal.weekAria') : loopT('cal.dayBoardAria')),
            draft ? null : h('button', {
              type: 'button', className: 'loop-btn loop-btn-text', disabled: pending,
              onClick: () => setDraft({ id: uid(), date, title: '' }),
            }, h(Icon, { name: 'plus', size: 14 }), loopT('cal.new'))),
          rangePlans.length ? [
            h('ul', { key: 'plans', className: 'loop-cal-rail-plans' },
              rangePlans.slice(0, 12).map(plan => h('li', { key: plan.id },
                h('button', {
                  type: 'button', className: 'loop-cal-rail-plan' + (plan.date === date ? ' is-current' : ''),
                  onClick: () => select(plan.date),
                },
                h('span', { className: 'loop-cal-rail-plan-date' }, plan.date.slice(5).replace('-', '/')),
                h('span', { className: 'loop-cal-rail-plan-title' }, plan.title))))),
            // 原来超过 12 条就静默截断，用户以为安排丢了。
            rangePlans.length > 12 ? h('p', { key: 'more', className: 'loop-cal-empty' }, loopT('cal.plansMore', { n: rangePlans.length - 12 })) : null,
          ] : h('p', { className: 'loop-cal-empty' }, loopT('cal.emptyRange')))),
      mode === 'month' ? renderMonth() : mode === 'week' ? renderWeek() : renderDay(),
      h('aside', { className: 'loop-cal-side', 'aria-label': loopT('cal.selectedAria') },
        h('div', { className: 'loop-cal-side-head', 'aria-live': 'polite' },
          h('h3', null, loopT('cal.dateShort', { m: selected.getUTCMonth() + 1, d: selected.getUTCDate() })),
          h('p', null, calendarWeekday(selected.getUTCDay()) + (isToday ? loopT('cal.weekdayToday') : '')),
          !active.length ? h('p', { className: 'loop-cal-hint' }, loopT('cal.noLayers')) : !layers.has('reviews') ? null
            : isToday && data.dueNow > 0 ? h('button', {
              type: 'button', className: 'loop-btn loop-btn-primary loop-cal-review', disabled: Boolean(busy),
              onClick: onReview, title: loopT('cal.reviewTodayTitle'),
            }, h(Icon, { name: 'target', size: 15 }), loopT('cal.reviewTodayTitle') + ' · ' + data.dueNow)
              : h('p', { className: 'loop-cal-hint' }, countOf('reviews', date) ? loopT('cal.reviewCount', { n: countOf('reviews', date) }) : loopT('cal.noReviewsDue'))),
        dayChips.length ? h('div', { className: 'loop-cal-chips' }, dayChips) : null,
        isToday && data.recallNow > 0 && layers.has('recall')
          ? h('p', { className: 'loop-cal-hint' }, loopT('cal.recallDue', { n: data.recallNow }))
          : null,
        mode === 'day' ? null : daySections,
        h('div', { className: 'loop-cal-plans-head' },
          h('h4', null, loopT('cal.plansTitle')),
          draft ? null : h('button', {
            type: 'button', className: 'loop-btn loop-btn-text', disabled: pending,
            onClick: () => setDraft({ id: uid(), date, title: '' }),
          }, h(Icon, { name: 'plus', size: 14 }), loopT('cal.add'))),
        visiblePlans.length ? h('ul', { className: 'loop-cal-plans' },
          visiblePlans.map(plan => h('li', { key: plan.id, className: 'loop-cal-plan' + (confirmPlan === plan.id ? ' is-confirming' : '') },
            h('span', { className: 'loop-cal-plan-title' }, plan.title),
            confirmPlan === plan.id
              ? h('span', { className: 'loop-cal-plan-acts' },
                h('button', {
                  type: 'button', className: 'loop-btn loop-btn-danger loop-btn-sm', disabled: pending,
                  title: loopT('cal.planRemoveConfirm', { title: plan.title }),
                  onClick: () => { void request({ op: 'remove', id: plan.id }); },
                }, loopT('cal.confirmRemove')),
                h('button', {
                  type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
                  onClick: () => setConfirmPlan(''),
                }, loopT('cal.keepPlan')))
              : h('span', { className: 'loop-cal-plan-acts' },
                h('button', {
                  type: 'button', className: 'loop-icon-btn', title: loopT('cal.edit'), 'aria-label': loopT('cal.editAria', { title: plan.title }), disabled: pending,
                  onClick: () => setDraft(plan),
                }, h(Icon, { name: 'edit', size: 14 })),
                h('button', {
                  type: 'button', className: 'loop-icon-btn', title: loopT('cal.remove'), 'aria-label': loopT('cal.removeAria', { title: plan.title }), disabled: pending,
                  onClick: () => setConfirmPlan(plan.id),
                }, h(Icon, { name: 'trash', size: 14 }))))))
          : !draft && h('p', { className: 'loop-cal-empty' }, loopT('cal.emptyPlans')),
        draft ? h('form', {
          className: 'loop-cal-form',
          onSubmit: event => { event.preventDefault(); void request({ ...draft, op: 'save' }); },
        },
        h('label', { className: 'loop-cal-field' },
          h('span', null, loopT('cal.planName')),
          h('input', { autoFocus: true, value: draft.title, maxLength: 120, required: true, placeholder: loopT('cal.planPlaceholder'), onChange: event => setDraft({ ...draft, title: event.target.value }) })),
        h('label', { className: 'loop-cal-field' },
          h('span', null, loopT('cal.dateLabel')),
          h('input', { type: 'date', value: draft.date, required: true, onChange: event => setDraft({ ...draft, date: event.target.value }) })),
        h('div', { className: 'loop-cal-form-acts' },
          h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: pending }, loopT('cal.save')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => setDraft(null) }, loopT('cal.cancel')))) : null,
        error ? h('p', { className: 'loop-cal-error', role: 'alert' }, error) : null)));
}
