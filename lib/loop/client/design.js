/**
 * 设计（外观）设置：主题、强调色、密度、动效、日历默认视图。
 * 全部写进 deepstudy.prefs.v4，通过 .loop-root 上的 data-loop-* 属性生效；
 * 选「跟随系统」时不写任何属性，完全沿用宿主配色，避免两套变量打架。
 */
const LOOP_THEMES = [
  { id: 'system', labelKey: 'design.theme.system' },
  { id: 'light', labelKey: 'design.theme.light' },
  { id: 'dark', labelKey: 'design.theme.dark' },
];
const LOOP_ACCENTS = [
  { id: 'jade', labelKey: 'design.accent.jade' },
  { id: 'violet', labelKey: 'design.accent.violet' },
  { id: 'amber', labelKey: 'design.accent.amber' },
  { id: 'rose', labelKey: 'design.accent.rose' },
];
const LOOP_DENSITIES = [
  { id: 'comfortable', labelKey: 'design.density.comfortable' },
  { id: 'compact', labelKey: 'design.density.compact' },
];
const LOOP_MOTIONS = [
  { id: 'full', labelKey: 'design.motion.full' },
  { id: 'reduced', labelKey: 'design.motion.reduced' },
];
const LOOP_CAL_DEFAULTS = [
  { id: 'month', labelKey: 'design.calendarView.month' },
  { id: 'week', labelKey: 'design.calendarView.week' },
  { id: 'day', labelKey: 'design.calendarView.day' },
];
const LOOP_DESIGN_FALLBACK = { theme: 'system', accent: 'jade', density: 'comfortable', motion: 'full', calendarView: 'month' };

const LOOP_READING_OPTIONS = {
  readingFont: ['small', 'default', 'large'],
  readingSpacing: ['compact', 'default', 'loose'],
  readingWidth: ['narrow', 'default', 'wide'],
};
// Keep failed writes in memory across settings tabs and appearance changes.
let loopReadingPending = null;
function loopReadingRead(prefs) {
  return Object.fromEntries(Object.entries(LOOP_READING_OPTIONS).map(([key, choices]) =>
    [key, choices.includes(prefs[key]) ? prefs[key] : 'default']));
}

function loopDesignRead() {
  const prefs = readPrefs();
  const pick = (list, value, fallback) => (list.some(item => item.id === value) ? value : fallback);
  return {
    reading: loopReadingPending || loopReadingRead(prefs),
    theme: pick(LOOP_THEMES, prefs.designTheme, LOOP_DESIGN_FALLBACK.theme),
    accent: pick(LOOP_ACCENTS, prefs.designAccent, LOOP_DESIGN_FALLBACK.accent),
    density: pick(LOOP_DENSITIES, prefs.designDensity, LOOP_DESIGN_FALLBACK.density),
    motion: pick(LOOP_MOTIONS, prefs.designMotion, LOOP_DESIGN_FALLBACK.motion),
    // 日历自己也会写这个键，这里只负责"下一次打开时的默认视图"。
    calendarView: pick(LOOP_CAL_DEFAULTS, prefs.calendarView, LOOP_DESIGN_FALLBACK.calendarView),
  };
}

const loopDesignState = { current: null, listeners: new Set() };
function loopDesign() {
  if (!loopDesignState.current) loopDesignState.current = loopDesignRead();
  return loopDesignState.current;
}
function loopDesignSet(patch) {
  const prefs = {};
  if (patch.theme) prefs.designTheme = patch.theme;
  if (patch.accent) prefs.designAccent = patch.accent;
  if (patch.density) prefs.designDensity = patch.density;
  if (patch.motion) prefs.designMotion = patch.motion;
  if (patch.calendarView) prefs.calendarView = patch.calendarView;
  if (!Object.keys(prefs).length) return;
  writePrefs(prefs);
  loopDesignRefresh();
}
function loopDesignRefresh() {
  loopDesignState.current = loopDesignRead();
  for (const listener of [...loopDesignState.listeners]) {
    try { listener(loopDesignState.current); } catch { /* 某个订阅者失败不影响其余 */ }
  }
}
// 恢复默认设置：清掉可能残留的阅读写入失败缓存，并让外观/阅读立即按默认偏好刷新。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('deepstudy-prefs-reset', () => {
    loopReadingPending = null;
    loopDesignRefresh();
  });
}
function useLoopDesign() {
  const [current, setCurrent] = useState(() => loopDesign());
  useEffect(() => {
    const update = next => setCurrent(next);
    loopDesignState.listeners.add(update);
    update(loopDesignRead());
    return () => { loopDesignState.listeners.delete(update); };
  }, []);
  return current;
}
function loopReadingAttrs(reading) {
  return {
    'data-reading-font': reading.readingFont,
    'data-reading-spacing': reading.readingSpacing,
    'data-reading-width': reading.readingWidth,
  };
}
/** 跟随系统时不写 data-loop-theme，让宿主的配色变量原样生效。 */
function loopDesignAttrs(design) {
  const attrs = {
    ...loopReadingAttrs(design.reading),
    'data-loop-accent': design.accent,
    'data-loop-density': design.density,
    'data-loop-motion': design.motion,
  };
  if (design.theme !== 'system') attrs['data-loop-theme'] = design.theme;
  return attrs;
}

function DesignSettings({ open }) {
  const design = useLoopDesign();
  // 每次打开设置都重新读一遍偏好：别的标签页/上一次会话里改过也能对齐。
  useEffect(() => { if (open) loopDesignState.current = loopDesignRead(); }, [open]);
  // 五组都是单选：radiogroup 语义 + 方向键在档位间移动并即时生效（Tab 只停在当前档，离开整组）。
  const group = (titleKey, hintKey, list, key) => {
    const label = loopT(titleKey);
    const move = event => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const at = list.findIndex(item => item.id === design[key]);
      const next = list[(at + step + list.length) % list.length];
      loopDesignSet({ [key]: next.id });
      const target = event.currentTarget.querySelectorAll('button')[list.indexOf(next)];
      if (target) target.focus();
    };
    return h('div', { className: 'loop-design-group' },
      h('div', { className: 'loop-design-group-head' },
        h('h3', null, label),
        h('p', null, loopT(hintKey))),
      h('div', { className: 'loop-design-choices', role: 'radiogroup', 'aria-label': label, onKeyDown: move },
        list.map(item => h('button', {
          key: item.id,
          type: 'button',
          role: 'radio',
          'aria-checked': design[key] === item.id,
          tabIndex: design[key] === item.id ? 0 : -1,
          className: 'loop-design-choice' + (design[key] === item.id ? ' is-active' : ''),
          onClick: () => loopDesignSet({ [key]: item.id }),
        },
        key === 'accent' ? h('i', { className: 'loop-design-swatch', 'data-accent': item.id, 'aria-hidden': 'true' }) : null,
        h('span', null, loopT(item.labelKey))))));
  };
  return h('section', { className: 'loop-design', 'aria-label': loopT('design.title') },
    h('p', { className: 'loop-design-lead' }, loopT('design.lead')),
    group('design.theme.title', 'design.theme.hint', LOOP_THEMES, 'theme'),
    group('design.accent.title', 'design.accent.hint', LOOP_ACCENTS, 'accent'),
    group('design.density.title', 'design.density.hint', LOOP_DENSITIES, 'density'),
    group('design.motion.title', 'design.motion.hint', LOOP_MOTIONS, 'motion'),
    group('design.layout.title', 'design.layout.hint', LOOP_CAL_DEFAULTS, 'calendarView'));
}

function ReadingSettings({ open }) {
  const { reading } = useLoopDesign();
  if (!open) return null;
  function apply(next) {
    loopReadingPending = writePrefs(next) ? null : next;
    loopDesignRefresh();
  }
  // 三档是单选：radiogroup 语义 + 方向键在档位间移动（Tab 仍只停在当前档，离开整组）。
  function group(key, title) {
    const label = loopT(title);
    const options = LOOP_READING_OPTIONS[key];
    const move = event => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const at = options.indexOf(reading[key]);
      const next = options[(at + step + options.length) % options.length];
      apply({ ...reading, [key]: next });
      const target = event.currentTarget.querySelectorAll('button')[options.indexOf(next)];
      if (target) target.focus();
    };
    return h('div', { className: 'loop-design-group', 'data-reading-key': title },
      h('div', { className: 'loop-design-group-head' }, h('h3', null, label)),
      h('div', { className: 'loop-design-choices', role: 'radiogroup', 'aria-label': label, onKeyDown: move },
        options.map(value => h('button', {
          key: value, type: 'button', role: 'radio',
          'aria-checked': reading[key] === value,
          tabIndex: reading[key] === value ? 0 : -1,
          className: 'loop-design-choice' + (reading[key] === value ? ' is-active' : ''),
          onClick: () => apply({ ...reading, [key]: value }),
        }, loopT('reading.' + value)))));
  }
  const current = [['readingFont', 'reading.font'], ['readingSpacing', 'reading.spacing'], ['readingWidth', 'reading.width']]
    .map(([key, title]) => loopT(title) + ' ' + loopT('reading.' + reading[key])).join(' · ');
  return h('section', { className: 'loop-design loop-reading-settings', 'aria-label': loopT('reading.title') },
    h('p', { className: 'loop-design-lead' }, loopT('reading.scope')),
    h('p', { className: 'loop-reading-status', role: 'status', 'aria-live': 'polite' }, current),
    group('readingFont', 'reading.font'),
    group('readingSpacing', 'reading.spacing'),
    group('readingWidth', 'reading.width'),
    h('div', { className: 'loop-reading-preview', ...loopReadingAttrs(reading) },
      h('h4', null, loopT('reading.preview')),
      h('p', { className: 'loop-md-p' }, loopT('reading.sample'))),
    loopReadingPending ? h('p', { role: 'alert' }, loopT('reading.unsaved')) : null,
    h('button', { type: 'button', className: 'loop-btn', onClick: () => apply(loopReadingRead({})) }, loopT('reading.reset')));
}
