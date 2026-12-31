// 学习模式选择器（输入框左侧 · conversation.input.left）
// 参考 Open DeepStudy 的模式菜单：默认对话 + 课程设计 / 解题 / 主动提问 / 测验 / 研究 / 可视化 / 视频讲解。
// 只在学习区的对话里出现（会话 id 以 deepstudy-/deepstudy- 开头，或预设是 learning/qa/coach），
// 普通工作区对话不受影响。选择的模式由宿主服务端持久化，并通过 systemPrompt section 在每一轮注入协议。

const STUDY_MODE_FALLBACK = [
  { id: 'chat', label: '普通对话', brief: '默认：按学习助手的常规方式回答' },
  { id: 'course-design', label: '课程设计', brief: '从学习目标建课：诊断、大纲、逐节讲义' },
  { id: 'solve', label: '解题', brief: '先立计划，再逐步求解与验算' },
  { id: 'ask', label: '主动提问', brief: '先问你最关键的 1–4 个问题，再继续作答' },
  { id: 'quiz', label: '测验', brief: '出一套先题后答的小测验，答完判分' },
  { id: 'research', label: '研究', brief: '多角度的深度研究，带出处与报告' },
  { id: 'visualize', label: '可视化', brief: '生成图表、示意图、交互页面或数学动画' },
  { id: 'video', label: '视频讲解', brief: '把问题做成可播放的分镜讲解动画' },
];

/** 执行挡位：控制打磨几轮，与模式正交；服务端按会话持久化。 */
const STUDY_DEPTH_FALLBACK = [
  { id: 'fast', label: '快速', brief: '一次成稿，不留打磨' },
  { id: 'standard', label: '标准', brief: '自检一次，最多修一次' },
  { id: 'deep', label: '精细', brief: '允许多轮校验与打磨' },
];
const STUDY_DEPTH_DEFAULT = 'standard';

/** 每个模式一枚 24×24 线稿图标（描边 currentColor，跟随主题与选中态）。 */
const STUDY_MODE_GLYPHS = {
  chat: ['M4.2 5.8h15.6v10.4H9.3L4.2 19.4z', 'M8 9.4h8', 'M8 12.4h5.2'],
  'course-design': ['M4.6 4.2h9.2a2 2 0 0 1 2 2v13.6H6.6a2 2 0 0 1-2-2z', 'M8.2 8.4h4.4', 'M8.2 11.6h4.4', 'M17.4 7.6H20v12.2h-2.6'],
  solve: ['M4 19.6h4.4v-4h4.1v-4.1h4V7.4H20V3.8', 'M15.2 7.4l2.4 0', 'M10.6 11.5l0 0'],
  ask: ['M4 5.2h16v11.4H11l-4.3 3.2v-3.2H4z', 'M9.6 9.2a2.5 2.5 0 1 1 3.4 2.3c-.7.4-1 .9-1 1.6', 'M12 15.1h.01'],
  quiz: ['M9 4.2h6v2.8H9z', 'M9 4.2H6.4v15.6h11.2V4.2H15', 'M9.2 10.6l1.5 1.5 2.8-3', 'M14.4 11.4h1.8', 'M9 16.3h7'],
  research: ['M10.4 4.4a6 6 0 1 0 0 12a6 6 0 1 0 0-12', 'M14.8 14.8l4.8 4.8', 'M10.4 7.4l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z'],
  visualize: ['M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12z', 'M12 3.5V12h8.5', 'M14.2 3.9A8.5 8.5 0 0 1 20.1 9.8h-5.9z'],
  video: ['M3.4 8.2h17.2v11.2H3.4z', 'M3.6 8.2l1.5-3.9 15.8 3.1-.4 1', 'M9.1 4.7l1.5 3.2', 'M14.1 5.6l1.5 3.1', 'M10.2 11.4l4.6 2.5-4.6 2.5z'],
};

function studyModeIsStudyConversation(sessionId, preset) {
  if (preset === 'learning' || preset === 'qa' || preset === 'coach') return true;
  return typeof sessionId === 'string' && /^deepstudy-/.test(sessionId);
}

function StudyModeGlyph({ id, size = 18 }) {
  const glyphs = STUDY_MODE_GLYPHS[id] || STUDY_MODE_GLYPHS.chat;
  return h('svg', {
    className: 'loop-mode-svg', viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': 'true', focusable: 'false',
  }, glyphs.map((d, index) => h('path', { key: index, d })));
}

function studyModeMenuItems(menu) {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll('[role="menuitemradio"]')).filter((el) => !el.disabled);
}

function StudyModePicker(props) {
  useLoopLocaleRevision();
  const sessionId = typeof props.loopStudyModeSessionId === 'string' ? props.loopStudyModeSessionId
    : (typeof props.sessionId === 'string' ? props.sessionId : '');
  let preset = null;
  try { preset = typeof props.useProjection === 'function' ? props.useProjection('agentPreset') : null; } catch { preset = null; }
  const eligible = !!sessionId && studyModeIsStudyConversation(sessionId, preset);

  const [modes, setModes] = useState(STUDY_MODE_FALLBACK);
  const [mode, setMode] = useState('chat');
  const [depths, setDepths] = useState(STUDY_DEPTH_FALLBACK);
  const [depth, setDepth] = useState(STUDY_DEPTH_DEFAULT);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('idle'); // idle | loading | ready | failed
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const itemRefs = useRef({});

  // 进入学习区对话时，向宿主读取这条会话当前的模式与最新目录。
  useEffect(() => {
    if (!eligible) return undefined;
    let cancelled = false;
    setStatus('loading');
    setError('');
    loopCall('mode', { sessionId }).then((data) => {
      if (cancelled) return;
      if (data && Array.isArray(data.modes) && data.modes.length) setModes(data.modes);
      if (data && Array.isArray(data.depths) && data.depths.length) setDepths(data.depths);
      setMode(data && typeof data.mode === 'string' ? data.mode : 'chat');
      setDepth(data && typeof data.depth === 'string' ? data.depth : STUDY_DEPTH_DEFAULT);
      setStatus('ready');
    }).catch(() => {
      if (cancelled) return;
      // 老版本宿主或本地服务暂时不可用：不显示一个点不动的控件。
      setStatus('failed');
    });
    return () => { cancelled = true; };
  }, [eligible, sessionId]);

  useEffect(() => {
    if (!eligible) setOpen(false);
  }, [eligible]);

  const hidden = !eligible || status === 'failed';
  const isOpen = open && !hidden;

  // 用原生 Popover API 把菜单放进 top-layer：不被输入框的 overflow / transform 裁切，也自带点外部与 Esc 关闭。
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return undefined;
    if (!isOpen) {
      try {
        if (typeof menu.hidePopover === 'function' && typeof menu.matches === 'function' && menu.matches(':popover-open')) menu.hidePopover();
        else if (typeof menu.showPopover !== 'function') menu.style.display = 'none';
      } catch { /* nothing to hide */ }
      return undefined;
    }
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const viewportW = window.innerWidth || 1024;
      const viewportH = window.innerHeight || 768;
      const margin = 12;
      const width = Math.min(332, viewportW - margin * 2);
      // 先定宽再量高：宽度会影响说明文字的换行，反过来量会得到错误高度、把菜单顶出屏幕。
      menu.style.width = Math.round(width) + 'px';
      const height = menu.offsetHeight || 360;
      let left = rect.left;
      if (left + width > viewportW - margin) left = viewportW - width - margin;
      if (left < margin) left = margin;
      let top = rect.top - height - 8;
      if (top < margin) top = Math.min(rect.bottom + 8, viewportH - height - margin);
      if (top < margin) top = margin;
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
    };
    try {
      if (typeof menu.showPopover === 'function') { if (!menu.matches(':popover-open')) menu.showPopover(); }
      else { menu.style.display = 'flex'; }
    } catch { menu.style.display = 'flex'; }
    place();
    const timer = setTimeout(() => { try { place(); } catch { /* ignore */ } }, 0);
    const selected = itemRefs.current[mode];
    if (selected && typeof selected.focus === 'function') {
      try { selected.focus({ preventScroll: true }); } catch { /* older webview */ }
    }
    let off = null;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const reposition = () => place();
      window.addEventListener('resize', reposition);
      off = () => window.removeEventListener('resize', reposition);
    }
    return () => { clearTimeout(timer); if (off) off(); };
  }, [isOpen, error, mode]);

  // Esc / 点外部关闭时（popover 的 toggle 事件），同步回 React 状态。
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu || typeof menu.addEventListener !== 'function') return undefined;
    const onToggle = (event) => { if (event && event.newState === 'closed') setOpen(false); };
    menu.addEventListener('toggle', onToggle);
    return () => menu.removeEventListener('toggle', onToggle);
  }, [eligible, status]);

  // 不支持 Popover API 的老 WebView 兜底：Esc 与点外部关闭。
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const menu = menuRef.current;
    if (menu && typeof menu.showPopover === 'function') return undefined;
    const onKey = (event) => { if (event.key === 'Escape') { setOpen(false); if (triggerRef.current) triggerRef.current.focus(); } };
    const onPointer = (event) => {
      const target = event.target;
      if (rootRef.current && target instanceof Node && rootRef.current.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointer, true); };
  }, [isOpen]);

  const choose = useCallback((nextId) => {
    if (!nextId || saving) return;
    if (nextId === mode) { setOpen(false); if (triggerRef.current) triggerRef.current.focus(); return; }
    setSaving(nextId);
    setError('');
    loopCall('mode', { sessionId, mode: nextId }).then((data) => {
      if (data && Array.isArray(data.modes) && data.modes.length) setModes(data.modes);
      if (data && Array.isArray(data.depths) && data.depths.length) setDepths(data.depths);
      setMode(data && typeof data.mode === 'string' ? data.mode : nextId);
      if (data && typeof data.depth === 'string') setDepth(data.depth);
      setSaving('');
      setOpen(false);
      if (triggerRef.current) { try { triggerRef.current.focus({ preventScroll: true }); } catch { /* ignore */ } }
    }).catch((err) => {
      setSaving('');
      setError(errorText(err));
    });
  }, [sessionId, mode, saving]);

  // 换挡位不关菜单：只改当前模式的记忆，切到别的模式会带出那个模式自己的挡位。
  const chooseDepth = useCallback((nextId) => {
    if (!nextId || saving || nextId === depth) return;
    setSaving('depth:' + nextId);
    setError('');
    loopCall('mode', { sessionId, mode, depth: nextId }).then((data) => {
      if (data && Array.isArray(data.depths) && data.depths.length) setDepths(data.depths);
      if (data && Array.isArray(data.modes) && data.modes.length) setModes(data.modes);
      if (data && typeof data.mode === 'string') setMode(data.mode);
      setDepth(data && typeof data.depth === 'string' ? data.depth : nextId);
      setSaving('');
    }).catch((err) => {
      setSaving('');
      setError(errorText(err));
    });
  }, [sessionId, mode, depth, saving]);

  if (hidden) return null;

  const fallback = STUDY_MODE_FALLBACK[0];
  const current = modes.find((item) => item.id === mode) || (mode === 'chat' ? fallback : null) || fallback;
  const custom = current.id !== 'chat';
  const busy = !!saving;
  const depthItem = depths.find((item) => item.id === depth) || STUDY_DEPTH_FALLBACK[1];
  // 普通对话不注入任何协议，挡位在那里没有意义：禁用而不是假装能设。
  const depthLocked = mode === 'chat';

  const onMenuKeyDown = (event) => {
    const items = studyModeMenuItems(menuRef.current);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Tab') { setOpen(false); return; }
    else return;
    event.preventDefault();
    event.stopPropagation();
    items[next].focus();
  };

  const onRootBlur = (event) => {
    const next = event.relatedTarget;
    if (!next) return;
    if (rootRef.current && rootRef.current.contains(next)) return;
    if (isOpen) setOpen(false);
  };

  return h('span', { ref: rootRef, className: 'loop-mode', onBlur: onRootBlur },
    h('button', {
      ref: triggerRef, type: 'button',
      className: 'loop-mode-trigger' + (custom ? ' is-set' : '') + (isOpen ? ' is-open' : '') + (busy ? ' is-busy' : ''),
      'aria-haspopup': 'menu', 'aria-expanded': isOpen ? 'true' : 'false', 'aria-label': loopT('mode.triggerAria', { mode: current.label }),
      title: loopT('mode.triggerTitle', { mode: current.label, depth: depthItem.label, brief: current.brief }),
      disabled: status !== 'ready' || busy,
      onClick: () => {
        const menu = menuRef.current;
        const visiblyOpen = !!(menu && typeof menu.matches === 'function' && menu.matches(':popover-open'));
        if (isOpen || visiblyOpen) { setOpen(false); return; }
        setError('');
        setOpen(true);
      },
      onKeyDown: (event) => {
        if (event.key === 'ArrowDown' && !isOpen) { event.preventDefault(); setOpen(true); }
        else if (event.key === 'ArrowUp' && !isOpen) { event.preventDefault(); setError(''); setOpen(true); }
      },
    },
      h('span', { className: 'loop-mode-glyph' }, busy ? h('span', { className: 'loop-mode-spinner', 'aria-hidden': 'true' }) : h(StudyModeGlyph, { id: current.id, size: 16 })),
      h('span', { className: 'loop-mode-label' }, current.label),
      h('svg', { className: 'loop-mode-chevron', viewBox: '0 0 12 12', width: 10, height: 10, 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M2.6 4.4 6 7.8l3.4-3.4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })),
    ),
    h('div', {
      ref: menuRef, className: 'loop-mode-menu', popover: 'auto', role: 'menu', 'aria-label': loopT('mode.menuAria'),
      onKeyDown: onMenuKeyDown,
    },
      h('div', { className: 'loop-mode-menu-head' },
        h('span', { className: 'loop-mode-menu-title' }, loopT('mode.menuTitle')),
        h('span', { className: 'loop-mode-menu-hint' }, loopT('mode.menuHint')),
      ),
      h('div', { className: 'loop-mode-depth' + (depthLocked ? ' is-off' : ''), role: 'group', 'aria-label': loopT('mode.depthGroupAria'), title: depthLocked ? loopT('mode.depthLockedTitle') : loopT('mode.depthTitle') },
        h('span', { className: 'loop-mode-depth-label' }, loopT('mode.depthLabel')),
        h('span', { className: 'loop-mode-depth-seg' }, depths.map((item) => h('button', {
          key: item.id, type: 'button',
          className: 'loop-mode-depth-btn' + (item.id === depth ? ' is-on' : ''),
          'aria-pressed': item.id === depth ? 'true' : 'false',
          title: item.label + ' · ' + item.brief,
          disabled: busy || depthLocked,
          onClick: () => chooseDepth(item.id),
        }, item.label))),
        depthLocked ? h('span', { className: 'loop-mode-depth-note' }, loopT('mode.depthNote')) : null),
      h('div', { className: 'loop-mode-menu-list' },
        modes.map((item) => {
          const selected = item.id === mode;
          const itemBusy = saving === item.id;
          return h('button', {
            key: item.id, type: 'button', role: 'menuitemradio',
            'aria-checked': selected ? 'true' : 'false',
            'aria-busy': itemBusy ? 'true' : undefined,
            tabIndex: selected ? 0 : -1,
            disabled: busy,
            className: 'loop-mode-item' + (selected ? ' is-selected' : '') + (itemBusy ? ' is-busy' : ''),
            title: item.label + ' · ' + item.brief,
            ref: (el) => { if (el) itemRefs.current[item.id] = el; else delete itemRefs.current[item.id]; },
            onClick: () => choose(item.id),
          },
            h('span', { className: 'loop-mode-item-icon' }, itemBusy ? h('span', { className: 'loop-mode-spinner', 'aria-hidden': 'true' }) : h(StudyModeGlyph, { id: item.id, size: 20 })),
            h('span', { className: 'loop-mode-item-text' },
              h('span', { className: 'loop-mode-item-label' }, item.label),
              h('span', { className: 'loop-mode-item-brief' }, item.brief),
            ),
            h('span', { className: 'loop-mode-item-check', 'aria-hidden': 'true' }, selected ? h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none' },
              h('path', { d: 'M3.2 8.4l3.1 3.1 6.5-7', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' })) : null),
          );
        }),
      ),
      error ? h('div', { className: 'loop-mode-error', role: 'alert' }, error) : null,
      h('div', { className: 'loop-mode-menu-foot' }, busy ? loopT('mode.switching') : loopT('mode.foot')),
    ),
  );
}

/** 把学习模式选择器挂到对话输入框左侧；宿主没有这个插槽时静默跳过。 */
function mountStudyModes(ctx) {
  if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return undefined;
  try {
    ctx.slots.inject('conversation.input.left', () => {
      try {
        return ctx.slots.register({
          name: 'conversation.input.left',
          id: 'deepstudy-study-mode',
          order: 40,
          inject: (sessionId) => ({ loopStudyModeSessionId: sessionId }),
        }, StudyModePicker);
      } catch (error) {
        console.warn('学习助手：学习模式选择器没有注册成功。', error);
        return undefined;
      }
    });
  } catch (error) {
    console.warn('学习助手：宿主不支持对话输入框左侧插槽，学习模式选择器未启用。', error);
  }
  return undefined;
}
