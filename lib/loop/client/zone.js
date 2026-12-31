/* 学习助手「学习区」：左侧栏里与「工作区」并排的学习专区。
 *
 * DSH 的 `sidebar.workspaces` 槽位是 single（整体被工作区浏览器占用），没有可叠层的扩展点；
 * 所以这里在宿主自己的「工作区」标题旁放一个与「工作区」完全同款的纯文字页签，
 * 并把学习专区渲染进侧栏。学习区里列的就是学习会话本身（学习教练 / 答疑等）：
 * 点开哪一条，主区就切到那段对话；工作区的项目对话列表不再混入学习会话。
 * 「学习看板」入口不在这里——它是全局面板，住在左侧栏顶部导航（sidebar.panellist）。
 * 打开会话时按会话归属切换侧栏。打开学习看板时保留当前侧栏页签。
 * 点「学习区」页签不再强制跳学习看板：回到上次看过的学习对话（没有记录时取最近一条学习对话，
 * 一条学习对话都没有才回退到看板）；点「工作区」也优先回到上次看的工作区对话。
 * 搜索直接用宿主 header 里那枚自带的展开式搜索框（与工作区同一位置、同一样式、同一个 Ctrl+K），
 * 但我们只拿它的关键词来筛选学习对话；宿主自己的搜索结果列表在学习区模式下是隐藏的。
 */
const LOOP_STUDY_MAIN_ID = 'deepstudy';
// 本插件建的会话 id 都以 deepstudy- 开头。
const LOOP_STUDY_SESSION_PREFIXES = ['deepstudy-'];
const LOOP_SESSION_ROW_PREFIX = 'session:';
const LOOP_LAST_STUDY_KEY = 'deepstudy.lastStudySession';
const LOOP_LAST_WORK_KEY = 'deepstudy.lastWorkSession';

/* 记住两个页签各自上次看的对话，刷新后也还在。读不到本地存储时退回「最近一条」。 */
function loopReadStoredSession(key) {
  try {
    const value = window.localStorage.getItem(key);
    return typeof value === 'string' ? value : '';
  } catch { return ''; }
}
function loopStoreSession(key, id) {
  try { if (id) window.localStorage.setItem(key, id); } catch { /* 记不住时退回最近一条 */ }
}

const loopStudyMode = { active: false, listeners: new Set() };
function setLoopStudyMode(next) {
  if (loopStudyMode.active === Boolean(next)) return;
  loopStudyMode.active = Boolean(next);
  for (const listener of [...loopStudyMode.listeners]) {
    try { listener(); } catch { /* 单个订阅者出问题不影响模式 */ }
  }
}
function useLoopStudyMode() {
  const [active, setActive] = useState(loopStudyMode.active);
  useEffect(() => {
    const update = () => setActive(loopStudyMode.active);
    loopStudyMode.listeners.add(update);
    update();
    return () => { loopStudyMode.listeners.delete(update); };
  }, []);
  return active;
}

/* 学习区的搜索关键词：宿主搜索框是受控组件，状态在它自己的组件里；
 * 我们在它旁边读输入框的当前值，放进这个小存储里给学习对话列表做筛选。 */
const loopStudyQuery = { value: '', listeners: new Set() };
function setLoopStudyQuery(next) {
  const value = typeof next === 'string' ? next : '';
  if (loopStudyQuery.value === value) return;
  loopStudyQuery.value = value;
  for (const listener of [...loopStudyQuery.listeners]) {
    try { listener(); } catch { /* 单个订阅者出问题不影响筛选 */ }
  }
}
function useLoopStudyQuery() {
  const [value, setValue] = useState(loopStudyQuery.value);
  useEffect(() => {
    const update = () => setValue(loopStudyQuery.value);
    loopStudyQuery.listeners.add(update);
    update();
    return () => { loopStudyQuery.listeners.delete(update); };
  }, []);
  return value;
}

function loopSelectPanel(ctx, panelId) {
  try {
    if (!ctx || !ctx.layout || typeof ctx.layout.selectPanel !== 'function') return false;
    ctx.layout.selectPanel(panelId);
    return true;
  } catch (error) {
    console.warn('学习助手：当前界面还切换不到学习区。', error);
    return false;
  }
}

/* 宿主服务统一从 ctx.get 取（没有 inject 的服务直接读属性会抛错）。 */
function loopService(ctx, name) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') { const service = ctx.get(name); if (service) return service; }
  } catch { /* 这一版宿主没有暴露该服务 */ }
  try { return ctx[name] || null; } catch { return null; }
}

function loopReadPanelId(ctx) {
  try {
    const snap = ctx.layout.panelInfo.getSnapshot();
    return snap ? snap.activePanelId : null;
  } catch { return null; }
}

function loopNormalizePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function loopIsLearningId(id) {
  const text = String(id || '');
  return LOOP_STUDY_SESSION_PREFIXES.some(prefix => text.indexOf(prefix) === 0);
}

function loopSidebarTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return loopT('time.short.justNow');
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return loopT('time.short.minutes', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return loopT('time.short.hours', { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return loopT('time.short.days', { n: days });
  return loopT('time.short.date', { m: date.getMonth() + 1, d: date.getDate() });
}

/* 学习会话按固定 ID 前缀识别，子会话继承父会话归属。目录只用于分组。 */
function loopReadLearningSessions(ctx) {
  const result = { ready: true, items: [], learningIds: [] };
  const sessions = loopService(ctx, 'sessions');
  let snap = null;
  try { snap = sessions && sessions.list ? sessions.list.getSnapshot() : null; } catch { snap = null; }
  if (!snap || !Array.isArray(snap.ids) || !snap.byId) return result;
  result.ready = snap.phase !== 'loading';
  const rows = [];
  for (const id of snap.ids) { const row = snap.byId[id]; if (row) rows.push(row); }
  let archived = new Set();
  try {
    const workspaces = loopService(ctx, 'workspaces');
    const ws = workspaces && workspaces.list ? workspaces.list.getSnapshot() : null;
    if (Array.isArray(ws?.archivedSessionIds)) archived = new Set(ws.archivedSessionIds);
  } catch { /* 会话身份不依赖工作区登记表 */ }

  for (const row of rows) {
    let id = row.id;
    const visited = new Set();
    while (id && !loopIsLearningId(id) && !visited.has(id)) {
      visited.add(id);
      id = snap.byId[id]?.parentId;
    }
    if (!loopIsLearningId(id)) continue;
    result.learningIds.push(row.id);
    if (archived.has(row.id)) continue;
    if (row.parentId) continue; // 子会话留在所属对话下面，不单独列出
    const display = typeof row.displayTitle === 'string' ? row.displayTitle.trim() : '';
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const blank = typeof row.blank === 'boolean' ? row.blank : (display || title) === '新的学习对话';
    if (blank && !row.running) continue;
    result.items.push({
      id: row.id,
      title: display || title || loopT('sidebar.untitled'),
      updatedAt: Number(row.updatedAt) || 0,
      running: Boolean(row.running),
      cwd: typeof row.cwd === 'string' ? row.cwd : '',
    });
  }
  result.items.sort((a, b) => b.updatedAt - a.updatedAt);
  return result;
}

/* 从学习区回到工作区时，主区要落在一条真正的工作区对话上：
 * 优先取上次看的那条工作区对话（若它还在、未归档、不是学习会话）；
 * 否则取最近更新的一条工作区对话（未归档、非学习会话、有标题）。 */
function loopPickWorkspaceSession(ctx, learningIds, preferredId) {
  try {
    const sessions = loopService(ctx, 'sessions');
    const snap = sessions && sessions.list ? sessions.list.getSnapshot() : null;
    if (!snap || !Array.isArray(snap.ids) || !snap.byId) return '';
    const archived = new Set();
    try {
      const workspaces = loopService(ctx, 'workspaces');
      const ws = workspaces && workspaces.list ? workspaces.list.getSnapshot() : null;
      if (ws && Array.isArray(ws.archivedSessionIds)) {
        for (const id of ws.archivedSessionIds) archived.add(id);
      }
    } catch { /* 读不到归档列表时只排除学习会话 */ }
    const skip = new Set(learningIds || []);
    if (preferredId && !skip.has(preferredId) && !archived.has(preferredId)) {
      const row = snap.byId[preferredId];
      if (row && !row.parentId) return preferredId;
    }
    let best = '';
    let bestAt = -1;
    for (const id of snap.ids) {
      const row = snap.byId[id];
      if (!row || skip.has(id) || archived.has(id) || row.parentId) continue;
      const title = String(row.displayTitle || row.title || '').trim();
      if (!title) continue;
      const at = Number(row.updatedAt) || 0;
      if (at > bestAt) { bestAt = at; best = id; }
    }
    return best;
  } catch { return ''; }
}

function loopReadSidebarState(ctx) {
  const sessions = loopReadLearningSessions(ctx);
  let selectedId = '';
  try {
    const ui = loopService(ctx, 'uiWorkspace');
    const selection = ui && ui.selection ? ui.selection.getSnapshot() : null;
    if (selection && typeof selection.sessionId === 'string') selectedId = selection.sessionId;
  } catch { selectedId = ''; }
  return { ...sessions, selectedId };
}

function useLoopSidebarState(ctx) {
  const [state, setState] = useState(() => loopReadSidebarState(ctx));
  useEffect(() => {
    const update = () => setState(loopReadSidebarState(ctx));
    const offs = [];
    const bind = (service, key) => {
      try {
        const observable = service && service[key];
        if (observable && typeof observable.subscribe === 'function') {
          const off = observable.subscribe(update);
          if (typeof off === 'function') offs.push(off);
        }
      } catch { /* 这一项读不到就不订阅 */ }
    };
    bind(loopService(ctx, 'sessions'), 'list');
    bind(loopService(ctx, 'workspaces'), 'list');
    bind(loopService(ctx, 'uiWorkspace'), 'selection');
    bind(ctx && ctx.layout, 'panelInfo');
    update();
    return () => { for (const off of offs) { try { off(); } catch { /* ignore */ } } };
  }, [ctx]);
  return state;
}

/* 学习区面板的折叠状态：形态对齐宿主的工作区面板（分组可收起/展开），状态记在本地。 */
const LOOP_COLLAPSED_AREAS_KEY = 'deepstudy.collapsedAreas.v2';
function loopReadCollapsedAreas() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LOOP_COLLAPSED_AREAS_KEY) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter(key => typeof key === 'string') : []);
  } catch { return new Set(); }
}
function loopWriteCollapsedAreas(keys) {
  try { window.localStorage.setItem(LOOP_COLLAPSED_AREAS_KEY, JSON.stringify(Array.from(keys))); } catch { /* 记不住就只在本次会话生效 */ }
}

/* 置顶的学习对话（只记在本地）：置顶的排在分组最前，时间旁显示图钉，形态同宿主置顶会话。 */
const LOOP_PINNED_SESSIONS_KEY = 'deepstudy.pinnedSessions';
function loopReadPinnedSessions() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LOOP_PINNED_SESSIONS_KEY) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : []);
  } catch { return new Set(); }
}
function loopWritePinnedSessions(pinned) {
  try { window.localStorage.setItem(LOOP_PINNED_SESSIONS_KEY, JSON.stringify(Array.from(pinned))); } catch { /* 记不住就只在本次会话生效 */ }
}

/* 图标不再手画：直接用宿主 ui-theme 注入文档的图标 sprite（<symbol id="dsw-icon-<glyph>-regular">），
 * 与宿主工作区面板里 <IconXxx/> 渲染出来的 <svg><use href="#…"/></svg> 是同一份源码。 */
function loopHostIcon(glyph, size = 14) {
  const id = 'dsw-icon-' + glyph + '-regular';
  return h('svg', { width: size, height: size, 'data-icon': id, 'aria-hidden': 'true' }, h('use', { href: '#' + id }));
}

/* 行 / 分组头的 class 直接用宿主 Rows.module.css 的真实类名（前缀带 hash，如 wnFoaW_）。
 * 从宿主已渲染的分组行上读取前缀，宿主升级换 hash 也能自动跟上；读不到时回退当前版本的前缀。 */
let loopHostRowsPrefixCache = '';
function loopHostRowsPrefix() {
  if (loopHostRowsPrefixCache) return loopHostRowsPrefixCache;
  try {
    if (typeof document === 'undefined') return '';
    const probes = document.querySelectorAll('[data-slot="sidebar"] [class*="_projectRow"], [data-slot="sidebar"] [class*="_sessionRow"]');
    for (const probe of probes) {
      for (const cls of probe.classList) {
        const idx = cls.indexOf('_projectRow') !== -1 ? cls.indexOf('_projectRow') : cls.indexOf('_sessionRow');
        if (idx > 0) { loopHostRowsPrefixCache = cls.slice(0, idx + 1); return loopHostRowsPrefixCache; }
      }
    }
  } catch { /* ignore */ }
  return 'wnFoaW_';
}

/* 悬停卡里的时间文案（同宿主 hoverTimeLabel：N分钟前 / N小时前 / N天前）。 */
function loopHoverTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return loopT('time.hover.justNow');
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return loopT('time.hover.minutes', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return loopT('time.hover.hours', { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return loopT('time.hover.days', { n: days });
  return loopT('time.hover.date', { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() });
}

/* 悬停卡片 / ⋯ 菜单都挂在 document.body 上（宿主 HoverCard 同样如此）：
 * 侧栏容器带 overflow:auto 与 transform/contain，fixed 定位放在侧栏里会被裁掉、或被“定位到下方”。 */
function loopBuildHoverCardNode(card) {
  if (!card || typeof document === 'undefined') return null;
  const hp = loopHostRowsPrefix();
  const hc = suffix => hp + suffix;
  const root = document.createElement('div');
  root.className = 'loop-sidezone-hovercard';
  root.setAttribute('role', 'tooltip');
  const content = document.createElement('div');
  content.className = hc('hoverContent');
  const addText = (suffix, text) => {
    if (!text) return;
    const line = document.createElement('div');
    line.className = hc(suffix);
    line.textContent = text;
    content.appendChild(line);
  };
  const addStatus = (dotClass, text) => {
    const line = document.createElement('div');
    line.className = hc('hoverStatus');
    const dot = document.createElement('span');
    dot.className = 'loop-sidezone-hover-dot' + (dotClass ? ' ' + dotClass : '');
    line.appendChild(dot);
    const label = document.createElement('span');
    label.textContent = text;
    line.appendChild(label);
    content.appendChild(line);
  };
  if (card.kind === 'row' && card.item) {
    const item = card.item;
    addText('hoverTitle', item.title);
    addText('hoverPath', item.cwd || '');
    addText('hoverTime', loopHoverTime(item.updatedAt));
    addStatus(item.running ? 'is-running' : '', item.running ? loopT('sidebar.running') : loopT('sidebar.idle'));
  } else if (card.kind === 'group' && card.group) {
    const group = card.group;
    addText('hoverTitle', group.name);
    addText('hoverPath', group.dir || '');
    const date = parseDate(group.createdAt);
    if (date) {
      const pad = value => String(value).padStart(2, '0');
      addText('hoverTime', loopT('sidebar.createdAt', { date: loopT('time.hover.date', { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() }) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) }));
    }
  } else {
    return null;
  }
  root.appendChild(content);
  return root;
}

function loopBindMenu(node, { anchor, last }, close) {
  const rows = Array.from(node.querySelectorAll('[role="menuitem"]:not(:disabled)'));
  const onDown = event => {
    if (!node.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const onKey = event => {
    const { key } = event;
    if (key === 'Escape' || key === 'Tab') {
      // Tab 从原触发器继续正常的侧栏焦点顺序。
      if (key === 'Escape') event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus({ preventScroll: true });
      return;
    }
    const current = rows.indexOf(document.activeElement);
    let next;
    if (key === 'Home') next = 0;
    else if (key === 'End') next = rows.length - 1;
    else if (key === 'ArrowDown') next = (current + 1) % rows.length;
    else if (key === 'ArrowUp') next = current <= 0 ? rows.length - 1 : current - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    rows[next]?.focus();
  };
  node.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onDown, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  rows[last ? rows.length - 1 : 0]?.focus();
  return () => {
    node.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    node.remove();
  };
}

function loopBuildMenuNode(entries) {
  if (typeof document === 'undefined') return null;
  const root = document.createElement('div');
  root.className = 'loop-sidezone-menu';
  root.setAttribute('role', 'menu');
  root.setAttribute('aria-label', loopT('sidebar.areaActions'));
  for (const entry of entries) {
    if (entry.danger) {
      const separator = document.createElement('div');
      separator.className = 'loop-sidezone-menu-separator';
      separator.setAttribute('role', 'separator');
      root.appendChild(separator);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = Boolean(entry.disabled);
    button.tabIndex = -1;
    button.setAttribute('role', 'menuitem');
    button.className = 'loop-sidezone-menu-item' + (entry.danger ? ' is-danger' : '');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('loop-sidezone-menu-icon');
    if (entry.icon === 'bookmark') {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      svg.setAttribute('viewBox', '0 0 24 24');
      path.setAttribute('d', 'M7 3h10a2 2 0 0 1 2 2v16l-7-4.5L5 21V5a2 2 0 0 1 2-2Z');
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '2');
      svg.appendChild(path);
    } else {
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#dsw-icon-' + entry.icon + '-regular');
      svg.appendChild(use);
    }
    button.append(svg, document.createTextNode(entry.label));
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      try { entry.run(); } catch (error) { try { console.warn('学习助手：菜单操作失败。', error); } catch { /* ignore */ } }
    });
    root.appendChild(button);
  }
  return root;
}

/* 学习区面板：只列学习区与学习对话（工作区是工作、学习区是学习，两套目录互不相通）。
 * 形态对齐宿主的工作区面板：按目录分组、分组可折叠、行悬停换成行操作（⋯ 更多 / 归档 / 置顶，分组头是 ⋯ 更多 / 新建对话）；
 * 页签与 header 右侧图标仍用宿主自己的。学习区多出来的：点分组标题把看板切到该学习区，⋯ 菜单里有学习区/学习对话的操作。 */
function StudyZonePanel({ ctx } = {}) {
  useLoopLocaleRevision();
  const active = useLoopStudyMode();
  const activeArea = useLoopActiveArea();
  const knownAreas = typeof useLoopKnownAreas === 'function' ? useLoopKnownAreas() : [];
  const state = useLoopSidebarState(ctx);
  const items = state.items || [];
  const selectedId = state.selectedId;
  const [collapsed, setCollapsed] = useState(() => loopReadCollapsedAreas());
  const [creatingArea, setCreatingArea] = useState('');
  const [pinned, setPinned] = useState(() => loopReadPinnedSessions());
  const [menu, setMenu] = useState(null);
  const togglePin = id => {
    if (!id) return;
    setPinned(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      loopWritePinnedSessions(next);
      return next;
    });
  };
  const closeMenu = () => setMenu(prev => (prev ? null : prev));
  const menuTrigger = payload => {
    const open = event => {
      event.preventDefault();
      event.stopPropagation();
      dropHoverCard();
      const anchor = event.currentTarget;
      setMenu(menu?.anchor === anchor && event.type === 'click' ? null : { ...payload, anchor, last: event.key === 'ArrowUp' });
    };
    return {
      onClick: open,
      onKeyDown: event => {
        // Enter 和空格由原生 button 触发 click，避免重复开合。
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') open(event);
      },
    };
  };
  // 主区停在对话时，侧栏也要加载登记名单。历史会话的 cwd 不能重新登记已经移除的学习区。
  useEffect(() => {
    if (!active || knownAreas.length > 0) return undefined;
    let stale = false;
    try {
      loopCall('area', { op: 'area-dirs' }).then(data => {
        if (stale) return;
        const dirs = data && Array.isArray(data.dirs) ? data.dirs : [];
        if (dirs.length && typeof loopRememberAreas === 'function') loopRememberAreas(dirs);
      }).catch(() => {});
    } catch { /* 网络请求在下次打开学习区时可重试 */ }
    return () => { stale = true; };
  }, [active, knownAreas.length]);
  const toggleGroup = key => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      loopWriteCollapsedAreas(next);
      return next;
    });
  };
  const startInArea = async group => {
    if (!group || !group.dir || creatingArea) return;
    setCreatingArea(group.key);
    try {
      // 已经正停在这个学习区的空白对话里就不重复建；否则新建一条正的 area-new 会话，再收掉同区遗留的旧空白占位。
      // （不打开旧列表里的空白会话：旧临时空白可能已失效，openSession 它会让宿主退回一个没有工作区的通用新草稿。）
      if (typeof studyAreaSelectedIsBlank === 'function' && studyAreaSelectedIsBlank(ctx, group.dir)) {
        if (typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(group.dir);
        return;
      }
      const data = await loopCall('area', { op: 'area-new', timezone: learnerTimeZone(), area: group.dir });
      const sessionId = data && data.sessionId ? String(data.sessionId) : '';
      if (!sessionId) throw new Error(loopT('area.session.notReturnedNew'));
      if (typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(group.dir);
      if (typeof studyAreaBringSession === 'function') await studyAreaBringSession(ctx, sessionId);
      if (typeof studyAreaArchiveOtherBlanks === 'function') studyAreaArchiveOtherBlanks(ctx, group.dir, sessionId);
    } catch (error) {
      if (typeof studyAreaToast === 'function') studyAreaToast(loopT('sidebar.createFailed', { error: errorText(error) }));
    } finally { setCreatingArea(''); }
  };
  const openOnBoard = group => {
    if (!group || !group.dir) return;
    if (typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(group.dir);
    if (typeof loopSelectPanel === 'function') loopSelectPanel(ctx, LOOP_STUDY_MAIN_ID);
  };
  const setDefaultArea = async group => {
    try {
      const data = await loopCall('area', { op: 'area-dir-default', dir: group.dir });
      loopRememberAreas(data.dirs);
      loopSetActiveArea(data.current);
      studyAreaToast(loopT('sidebar.defaultSet', { name: group.name }));
    } catch (error) {
      studyAreaToast(loopT('sidebar.defaultFailed', { error: errorText(error) }));
    }
  };
  const removeFromList = async group => {
    if (!group || !group.dir) return;
    try {
      const data = await loopCall('area', { op: 'area-dir-remove', dir: group.dir });
      if (data && Array.isArray(data.dirs) && typeof loopRememberAreas === 'function') loopRememberAreas(data.dirs);
      const fallback = data && typeof data.current === 'string' ? data.current : '';
      if (fallback && typeof loopSetActiveArea === 'function') loopSetActiveArea(fallback);
      if (typeof studyAreaToast === 'function') studyAreaToast(loopT('sidebar.removed', { name: group.name }));
    } catch (error) {
      if (typeof studyAreaToast === 'function') studyAreaToast(loopT('sidebar.removeFailed', { error: errorText(error) }));
    }
  };
  const copyTitle = async title => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(title);
        if (typeof studyAreaToast === 'function') studyAreaToast(loopT('sidebar.titleCopied'));
      }
    } catch { /* 剪贴板不可用时忽略 */ }
  };
  /* 悬停卡片（同宿主 HoverCard：延时出现、244px 宽、fixed 定位；分组卡片显示名称/路径/目录创建时间，会话卡片显示标题/路径/时间/状态）。 */
  const [hoverCard, setHoverCard] = useState(null);
  const hoverTimerRef = useRef(0);
  const dropHoverCard = () => {
    if (hoverTimerRef.current) { try { clearTimeout(hoverTimerRef.current); } catch { /* ignore */ } hoverTimerRef.current = 0; }
    setHoverCard(prev => (prev ? null : prev));
  };
  const planHoverCard = (payload, event) => {
    if (hoverTimerRef.current) { try { clearTimeout(hoverTimerRef.current); } catch { /* ignore */ } hoverTimerRef.current = 0; }
    let rect = null;
    try { rect = event && event.currentTarget && typeof event.currentTarget.getBoundingClientRect === 'function' ? event.currentTarget.getBoundingClientRect() : null; } catch { rect = null; }
    const show = () => {
      const width = 244;
      let top = rect ? rect.top : 80;
      // 侧栏的 [data-slot="sidebar"] 是 display:contents，getBoundingClientRect() 全是 0——不能拿它当参照，
      // 否则 left 会被钳成 8px（卡片显示在侧栏里面）。用侧栏里实际渲染出尺寸的容器来量右边界：
      // 优先我们的面板宿主（[data-loop-study-host]，study 模式下就是侧栏内容区），其次宿主 header。
      let anchorRight = 0;
      try {
        const hostBox = document.querySelector('[data-loop-study-host]');
        if (hostBox) {
          const box = hostBox.getBoundingClientRect();
          if (box.width > 0 && box.height > 0) { anchorRight = box.right + 8; top = Math.max(box.top + 8, top); }
        }
      } catch { /* ignore */ }
      if (!anchorRight) {
        try {
          const header = document.querySelector('[data-slot="sidebar"] [data-sidebar-workspace-header]');
          if (header) { const box = header.getBoundingClientRect(); if (box.width > 0) anchorRight = box.right + 8; }
        } catch { /* ignore */ }
      }
      if (!anchorRight) anchorRight = rect && rect.right > 0 ? rect.right + 8 : 300;
      const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const left = Math.max(8, Math.min(anchorRight, winW - width - 8));
      const safeTop = Math.max(8, Math.min(top, winH - 120));
      setHoverCard({ ...payload, left, top: safeTop });
    };
    try { hoverTimerRef.current = setTimeout(show, 800); } catch { show(); }
  };
  useEffect(() => {
    const cancel = () => dropHoverCard();
    window.addEventListener('scroll', cancel, true);
    return () => {
      window.removeEventListener('scroll', cancel, true);
      if (hoverTimerRef.current) { try { clearTimeout(hoverTimerRef.current); } catch { /* ignore */ } }
    };
  }, []);
  // 宿主恢复上次会话（例如点「学习区」页签）不一定走 openConversation，选中项一变就同步看板区域。
  useEffect(() => {
    const selected = items.find(entry => entry.id === selectedId);
    if (selected && selected.cwd && typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(selected.cwd);
  }, [selectedId, items]);
  /* 关键词来自宿主 header 的搜索框：点 🔍 或 Ctrl+K 展开的是宿主原生搜索条，位置和样式完全同工作区。 */
  const query = useLoopStudyQuery();

  const openConversation = sessionId => {
    const item = items.find(entry => entry.id === sessionId);
    if (item && item.cwd && typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(item.cwd);
    /* 和宿主在工作区里点搜索结果一样：带着关键词打开一条对话时，先把搜索收起、清空。
     * 宿主搜索框是受控组件，不能只改 DOM 的 value——点它自己的 × 才会走它的 setQuery('') 与收起。 */
    try {
      const searchInput = typeof document !== 'undefined'
        ? document.querySelector('[data-slot="sidebar"] [data-sidebar-workspace-header] input[type="text"]')
        : null;
      if (searchInput && searchInput.value) {
        const header = searchInput.closest('[data-sidebar-workspace-header]');
        const clear = header ? header.querySelector('button[class*="clearButton"]') : null;
        if (clear) clear.click();
        setLoopStudyQuery('');
      }
    } catch { /* 清不掉筛选也要能打开对话 */ }
    try {
      const ui = loopService(ctx, 'uiWorkspace');
      if (ui && typeof ui.openSession === 'function') {
        ui.openSession(sessionId);
        return;
      }
    } catch (error) {
      try { console.warn('学习助手：打不开这条学习对话。', error); } catch { /* ignore */ }
    }
  };
  const needle = query.trim().toLowerCase();
  const visible = needle ? items.filter(item => String(item.title || '').toLowerCase().includes(needle)) : items;
  const groups = [];
  const byDir = new Map();
  const ensureGroup = (dir, name, exists, createdAt, isDefault) => {
    const key = typeof loopComparePath === 'function' ? loopComparePath(dir) : String(dir || '');
    let group = byDir.get(key);
    if (!group) {
      group = {
        key, dir: String(dir || ''),
        name: name || (typeof loopAreaPathName === 'function' ? loopAreaPathName(dir) : '') || loopT('sidebar.unassigned'),
        exists: exists !== false, createdAt, isDefault: Boolean(isDefault), items: [],
      };
      byDir.set(key, group); groups.push(group);
    }
    return group;
  };
  // 只建立登记过的分组，随后挂入这些目录下的学习会话。
  for (const area of knownAreas) ensureGroup(area && area.path, area && area.name, area?.exists !== false || area?.canCreate, area?.createdAt, area?.isDefault);
  for (const item of visible) byDir.get(loopComparePath(item.cwd))?.items.push(item);
  if (needle) {
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      if (groups[index].items.length === 0) groups.splice(index, 1);
    }
  }
  let body = null;
  if (!state.ready) {
    body = h('p', { className: 'loop-sidezone-empty' }, loopT('sidebar.loading'));
  } else if (groups.length === 0 && !needle) {
    body = h('p', { className: 'loop-sidezone-empty' }, loopT('sidebar.empty'));
  } else if (groups.length === 0) {
    body = h('p', { className: 'loop-sidezone-empty' }, loopT('sidebar.emptySearch'));
  } else {
    body = h('div', { className: 'loop-sidezone-groups' }, groups.map(group => {
      const groupActive = Boolean(activeArea) && loopComparePath(activeArea) === group.key;
      // 搜索时临时展开匹配项；平时点当前分组头可以正常收起/展开（跟宿主工作区一样，收起后里面的会话行隐藏）。
      const isCollapsed = !needle && collapsed.has(group.key);
      const groupMenuOpen = Boolean(menu && menu.kind === 'group' && menu.key === group.key);
      // 照抄宿主 Rows 的 ProjectRow：同一个wnFoaW_projectRow 类名、同样的 DOM 结构
      // （slot/folder + slot/chevron + projectText/title + rowActions/iconButton），样式与悬停行为全部由宿主 CSS 生效。
      const hp = loopHostRowsPrefix();
      const hc = suffix => hp + suffix;
      const activateGroup = () => {
        // 点别的学习区＝切过去并展开它；点当前学习区才折叠/展开（避免“想切区结果把会话全收起来”）。
        if (!groupActive) {
          if (group.dir && typeof loopSetActiveAreaForDir === 'function') loopSetActiveAreaForDir(group.dir);
          if (collapsed.has(group.key)) toggleGroup(group.key);
          return;
        }
        toggleGroup(group.key);
      };
      const head = h('div', {
        className: [hc('projectRow'), groupMenuOpen ? hc('menuOpen') : '', 'loop-sidezone-group-head'].filter(Boolean).join(' '),
        role: 'treeitem',
        'data-row-key': 'loop-workspace:' + group.key,
        'data-loop-study-group': group.key,
        'aria-expanded': isCollapsed ? 'false' : 'true',
        'aria-label': loopT('sidebar.groupToggleAria', { action: isCollapsed ? loopT('sidebar.expand') : loopT('sidebar.collapse'), name: group.name }),
        tabIndex: 0,
        onClick: activateGroup,
        onKeyDown: event => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          activateGroup();
        },
        onMouseEnter: event => planHoverCard({ kind: 'group', group }, event),
        onMouseLeave: dropHoverCard,
      },
        h('span', { className: hc('slot') + ' ' + hc('folder') + (groupActive ? ' ' + hc('folderActive') : '') },
          loopHostIcon(isCollapsed ? 'folder-close' : 'folder-open', 16)),
        h('span', { className: hc('slot') + ' ' + hc('chevron') },
          h('svg', { className: hc('arrow') + (isCollapsed ? '' : ' ' + hc('arrowOpen')), width: 14, height: 14, 'data-icon': 'dsw-icon-triangle-right-fill-regular', 'aria-hidden': 'true' },
            h('use', { href: '#dsw-icon-triangle-right-fill-regular' }))),
        h('span', { className: hc('projectText') },
          h('span', { className: hc('title') }, group.name)),
        h('span', { className: hc('rowActions'), onClick: event => event.stopPropagation() },
          h('button', {
            type: 'button',
            className: hc('iconButton') + ' loop-sidezone-group-more',
            'aria-label': loopT('sidebar.groupMoreAria', { name: group.name }),
            'aria-haspopup': 'menu',
            'aria-expanded': menu && menu.kind === 'group' && menu.key === group.key ? 'true' : 'false',
            'data-loop-tip': loopT('sidebar.more'),
            ...menuTrigger({ kind: 'group', key: group.key, group }),
          }, loopHostIcon('ellipsis-outline', 14)),
          group.dir && group.exists !== false
            ? h('button', {
              type: 'button',
              className: hc('iconButton') + ' loop-sidezone-group-add',
              'aria-label': loopT('sidebar.newInGroup', { name: group.name }),
              'data-loop-tip': loopT('sidebar.newConversation'),
              'aria-keyshortcuts': groupActive ? studyAreaNewShortcut() : undefined,
              disabled: creatingArea === group.key,
              onClick: event => { event.preventDefault(); event.stopPropagation(); void startInArea(group); },
            }, loopHostIcon('new-chat-outline', 14))
            : null));
      // 置顶的对话排到分组最前（同宿主置顶会话）。
      const orderedItems = group.items.slice().sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
      return h('section', { key: group.key || 'none', className: 'loop-sidezone-group' + (groupActive ? ' is-current' : '') },
        head,
        !isCollapsed && orderedItems.length ? h('div', { className: 'loop-sidezone-list', role: 'group', 'aria-label': loopT('sidebar.groupListAria', { name: group.name }) }, orderedItems.map(item => {
          const current = selectedId === item.id;
          const rowMenuOpen = Boolean(menu && menu.kind === 'row' && menu.id === item.id);
          const itemPinned = pinned.has(item.id);
          const openRow = () => openConversation(item.id);
          // 照抄宿主 Rows 的 SessionRow：同一个 wnFoaW_sessionRow 类名 + slot/title/rowResting(time、pinIndicator)/rowActions(iconButton…)；
          // 悬停时时间换成行操作（⋯ 更多、归档盒、图钉）完全由宿主 CSS 生效。
          return h('div', {
            key: item.id,
            className: [hc('sessionRow'), current ? hc('selected') : '', rowMenuOpen ? hc('menuOpen') : '', 'loop-sidezone-row-wrap'].filter(Boolean).join(' '),
            role: 'treeitem',
            'data-row-key': 'loop-session:' + item.id,
            'data-loop-study-session': item.id,
            'aria-selected': current ? 'true' : 'false',
            tabIndex: 0,
            onClick: openRow,
            onKeyDown: event => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              openRow();
            },
            onMouseEnter: event => planHoverCard({ kind: 'row', item }, event),
            onMouseLeave: dropHoverCard,
          },
            h('span', { className: hc('slot') },
              item.running ? h('span', { className: 'loop-sidezone-running', 'aria-label': loopT('sidebar.running') }) : null),
            h('span', { className: hc('title') + ' loop-sidezone-row-title' }, item.title),
            h('span', { className: hc('rowResting') },
              h('span', { className: hc('time') + ' ' + hc('timestamp') }, loopSidebarTime(item.updatedAt)),
              itemPinned ? h('span', { className: hc('pinIndicator'), role: 'img', 'aria-label': loopT('sidebar.pinned'), title: loopT('sidebar.pinned') }, loopHostIcon('pin-fill', 14)) : null),
            h('span', { className: hc('rowActions'), onClick: event => event.stopPropagation() },
              h('button', {
                type: 'button',
                className: hc('iconButton') + ' loop-sidezone-row-more',
                'aria-label': loopT('sidebar.itemMoreAria', { title: item.title }),
                'aria-haspopup': 'menu',
                'aria-expanded': rowMenuOpen ? 'true' : 'false',
                'data-loop-tip': loopT('sidebar.more'),
                ...menuTrigger({ kind: 'row', id: item.id, title: item.title, cwd: item.cwd, groupKey: group.key }),
              }, loopHostIcon('ellipsis-outline', 14)),
              h('span', { className: hc('rowQuickActions') },
                h('button', {
                  type: 'button',
                  className: hc('iconButton') + ' loop-sidezone-row-act',
                  'aria-label': loopT('sidebar.archiveAria', { title: item.title }),
                  'data-loop-tip': loopT('sidebar.archive'),
                  onClick: event => {
                    event.preventDefault(); event.stopPropagation();
                    if (typeof studyAreaArchiveSession === 'function') studyAreaArchiveSession(ctx, item.id, { returnToStudy: true });
                  },
                }, loopHostIcon('archive-outline', 14)),
                h('button', {
                  type: 'button',
                  className: hc('iconButton') + ' loop-sidezone-row-pin',
                  'aria-label': loopT(itemPinned ? 'sidebar.unpinAria' : 'sidebar.pinAria', { title: item.title }),
                  'data-loop-tip': itemPinned ? loopT('sidebar.unpin') : loopT('sidebar.pin'),
                  onClick: event => { event.preventDefault(); event.stopPropagation(); togglePin(item.id); },
                }, loopHostIcon(itemPinned ? 'pin-fill' : 'pin-outline', 14)))));
        })) : null);
    }));
  }

  // ⋯ 菜单：学习区自己的操作入口（学习区面板多出来的功能）。
  const menuEntries = [];
  if (menu) {
    if (menu.kind === 'group' && menu.group) {
      const group = menu.group;
      menuEntries.push({ label: loopT('sidebar.newConversation'), icon: 'new-chat-outline', run: () => { closeMenu(); void startInArea(group); } });
      menuEntries.push({ label: loopT('sidebar.openOnBoard'), icon: 'folder-open', run: () => { closeMenu(); openOnBoard(group); } });
      if (group.isDefault) {
        menuEntries.push({
          label: knownAreas.some(area => !area.isDefault && (area.exists || area.canCreate)) ? loopT('sidebar.defaultFirst') : loopT('sidebar.addAnotherToDefault'),
          icon: 'trash-outline', disabled: true,
        });
      } else if (group.dir) {
        if (group.exists) {
          menuEntries.push({ label: loopT('sidebar.setDefault'), icon: 'pin-outline', run: () => { closeMenu(); void setDefaultArea(group); } });
        }
        menuEntries.push({ label: loopT('sidebar.remove'), icon: 'trash-outline', danger: true, run: () => { closeMenu(); void removeFromList(group); } });
      }
    } else if (menu.kind === 'row') {
      menuEntries.push({ label: loopT('sidebar.favorite'), icon: 'bookmark', run: () => {
        closeMenu();
        void loopSaveFavorite({ kind: 'conversation', title: menu.title, source: menu.id, area: menu.cwd });
      } });
      menuEntries.push({ label: pinned.has(menu.id) ? loopT('sidebar.unpin') : loopT('sidebar.pinConversation'), icon: pinned.has(menu.id) ? 'pin-fill' : 'pin-outline', run: () => { closeMenu(); togglePin(menu.id); } });
      menuEntries.push({ label: loopT('sidebar.archive'), icon: 'archive-outline', run: () => { closeMenu(); if (typeof studyAreaArchiveSession === 'function') studyAreaArchiveSession(ctx, menu.id, { returnToStudy: true }); } });
      menuEntries.push({ label: loopT('sidebar.copyTitle'), icon: 'copy-outline', run: () => { closeMenu(); void copyTitle(menu.title || ''); } });
    }
  }
  const hoverNodeRef = useRef(null);
  // 菜单、悬停卡片都用原生 DOM 挂到 document.body（不是渲染在侧栏里的 fixed）：
  // 侧栏容器 overflow:auto 且有 transform/contain，fixed 放里面会被裁掉并“掉到下方”；宿主 HoverCard 同样挂在 body 上。
  useEffect(() => {
    if (!menu || !menuEntries.length) return undefined;
    const node = loopBuildMenuNode(menuEntries);
    if (!node) return undefined;
    document.body.appendChild(node);
    const anchor = menu.anchor.getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    const margin = 12;
    const gap = 4;
    const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - bounds.width - margin));
    const below = anchor.bottom + gap;
    const above = anchor.top - bounds.height - gap;
    const idealTop = below + bounds.height > window.innerHeight - margin && above >= margin ? above : below;
    const top = Math.max(margin, Math.min(idealTop, window.innerHeight - bounds.height - margin));
    node.style.left = left + 'px';
    node.style.top = top + 'px';
    return loopBindMenu(node, menu, closeMenu);
  }, [menu]);
  useEffect(() => {
    if (hoverNodeRef.current) { try { hoverNodeRef.current.remove(); } catch { /* ignore */ } hoverNodeRef.current = null; }
    if (!hoverCard || menu) return undefined;
    const node = loopBuildHoverCardNode(hoverCard);
    if (!node) return undefined;
    node.style.left = hoverCard.left + 'px';
    node.style.top = hoverCard.top + 'px';
    document.body.appendChild(node);
    hoverNodeRef.current = node;
    return () => { try { node.remove(); } catch { /* ignore */ } if (hoverNodeRef.current === node) hoverNodeRef.current = null; };
  }, [hoverCard, menu, activeArea]);
  // 图标按钮的提示气泡（照宿主 Tooltip 的 .bubble：tooltip 底色、3px 7px 内边距、13px/20px、sm 圆角）；
  // 也挂 document.body，按按钮下方右对齐显示。
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let tipNode = null;
    let timer = 0;
    const hideTip = () => {
      if (timer) { try { clearTimeout(timer); } catch { /* ignore */ } timer = 0; }
      if (tipNode) { try { tipNode.remove(); } catch { /* ignore */ } tipNode = null; }
    };
    const showTip = target => {
      hideTip();
      const text = target.getAttribute('data-loop-tip');
      if (!text) return;
      timer = setTimeout(() => {
        timer = 0;
        // 菜单已经展开时不再冒提示气泡：焦点落在 ⋯ 上会触发 focusin，
        // 气泡会压在菜单顶部挡住第一项。
        if (document.querySelector('.loop-sidezone-menu')) return;
        try {
          const rect = target.getBoundingClientRect();
          const tip = document.createElement('div');
          tip.className = 'loop-sidezone-tip';
          tip.setAttribute('role', 'tooltip');
          tip.textContent = text;
          document.body.appendChild(tip);
          const shortcut = target.getAttribute('aria-keyshortcuts');
          if (shortcut) {
            const key = document.createElement('kbd');
            key.textContent = shortcut.replace('Control', 'Ctrl').replace('Meta', '⌘').replace(/\+/g, ' + ');
            tip.appendChild(key);
          }
          const box = tip.getBoundingClientRect();
          const left = Math.max(8, Math.min(rect.right - box.width, window.innerWidth - box.width - 8));
          let top = rect.bottom + 8;
          if (top + box.height > window.innerHeight - 8) top = Math.max(8, rect.top - box.height - 8);
          tip.style.left = left + 'px';
          tip.style.top = top + 'px';
          tipNode = tip;
        } catch { /* ignore */ }
      }, 500);
    };
    const findTip = event => (event.target instanceof Element ? event.target.closest('[data-loop-tip]') : null);
    const onOver = event => {
      const target = findTip(event);
      if (!target) return;
      const from = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (from && target.contains(from)) return;
      showTip(target);
    };
    const onOut = event => {
      const target = findTip(event);
      if (!target) return;
      const to = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (to && target.contains(to)) return;
      hideTip();
    };
    const onDown = () => hideTip();
    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('mouseout', onOut, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('focusin', onOver, true);
    document.addEventListener('focusout', onOut, true);
    window.addEventListener('scroll', hideTip, true);
    window.addEventListener('blur', hideTip);
    return () => {
      hideTip();
      document.removeEventListener('mouseover', onOver, true);
      document.removeEventListener('mouseout', onOut, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('focusin', onOver, true);
      document.removeEventListener('focusout', onOut, true);
      window.removeEventListener('scroll', hideTip, true);
      window.removeEventListener('blur', hideTip);
    };
  }, [menu]);

  return h('div', { className: 'loop-sidezone-panel', 'data-loop-study-panel': '', 'data-loop-zone': active ? 'study' : 'work' }, body);
}

/* 工作区浏览器里的学习会话行不再出现：学习对话只住在学习区。
 * 「未分组」里若全是学习会话，行被隐藏后整组也隐藏。宿主在分组折叠时不渲染会话行，
 * 所以这里从会话/工作区快照判断这个桶里还有没有别的工作区会话；宁可多留，不要误藏。 */
function loopUngroupedHasWorkSessions(ctx, learningIds) {
  try {
    const sessions = loopService(ctx, 'sessions');
    const snap = sessions && sessions.list ? sessions.list.getSnapshot() : null;
    if (!snap || !Array.isArray(snap.ids) || !snap.byId) return true;
    const workspaces = loopService(ctx, 'workspaces');
    const ws = workspaces && workspaces.list ? workspaces.list.getSnapshot() : null;
    const members = new Set();
    if (ws && Array.isArray(ws.items)) {
      for (const item of ws.items) {
        if (item && Array.isArray(item.sessionIds)) {
          for (const id of item.sessionIds) members.add(id);
        }
      }
    }
    const archived = new Set(Array.isArray(ws?.archivedSessionIds) ? ws.archivedSessionIds : []);
    const learning = new Set(learningIds || []);
    for (const id of snap.ids) {
      if (members.has(id) || archived.has(id) || learning.has(id)) continue;
      const row = snap.byId[id];
      if (!row) continue;
      if (row.origin === 'subagent' || row.origin === 'side') continue;
      return true;
    }
    return false;
  } catch { return true; }
}

function loopMarkWorkspaceRows(sidebar, learningIds, hideUngrouped) {
  const list = sidebar.querySelector('[data-slot="sidebar.workspaces"] [data-sidebar-list-area]');
  if (!list) return;
  const learning = new Set(learningIds || []);
  for (const row of list.querySelectorAll('[data-row-key^="session:"]')) {
    const id = (row.getAttribute('data-row-key') || '').slice(LOOP_SESSION_ROW_PREFIX.length);
    if (learning.has(id)) {
      if (!row.hasAttribute('data-loop-ws-hidden')) row.setAttribute('data-loop-ws-hidden', '');
    } else if (row.hasAttribute('data-loop-ws-hidden')) {
      row.removeAttribute('data-loop-ws-hidden');
    }
  }
  const ungrouped = list.querySelector('[data-row-key="workspace:"]');
  if (!ungrouped) return;
  const group = ungrouped.parentElement || ungrouped;
  if (hideUngrouped) {
    if (!group.hasAttribute('data-loop-ws-empty')) group.setAttribute('data-loop-ws-empty', '');
  } else if (group.hasAttribute('data-loop-ws-empty')) {
    group.removeAttribute('data-loop-ws-empty');
  }
}

/**
 * Put the 「学习区」 entry beside the host's own 「工作区」 heading and keep a body host for
 * the study zone next to the host's workspaces slot. Non-React DOM work only places
 * two elements; the panel inside the host is a normal React root.
 */
function mountStudySidebar(ctx) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  if (!ctx || !ctx.layout || !ctx.layout.panelInfo || typeof ReactDOM === 'undefined' || !ReactDOM || typeof ReactDOM.createRoot !== 'function') return () => {};
  const doc = document;
  const rootEl = doc.documentElement;
  let trigger = null;
  let host = null;
  let root = null;
  let observer = null;
  const unsubscribes = [];
  let raf = 0;
  let disposed = false;
  let studyMode = false;
  let appliedMode = false;
  let lastSelectedId = '';
  let headerLabel = null;

  const readSelectedId = () => {
    try {
      const ui = loopService(ctx, 'uiWorkspace');
      const snap = ui && ui.selection ? ui.selection.getSnapshot() : null;
      return snap && typeof snap.sessionId === 'string' ? snap.sessionId : '';
    } catch { return ''; }
  };
  /* 宿主搜索框在 header 里始终挂着（未展开时只是 tabIndex=-1），读它的当前值即可。
   * 学习区模式下这个词只驱动我们自己的学习对话列表。 */
  const readHostSearchValue = () => {
    try {
      const input = doc.querySelector('[data-slot="sidebar"] [data-sidebar-workspace-header] input[type="text"]');
      return input && typeof input.value === 'string' ? input.value : '';
    } catch { return ''; }
  };
  const syncHostQuery = () => {
    if (disposed) return;
    setLoopStudyQuery(studyMode ? readHostSearchValue() : '');
  };

  /* 点「学习区」页签时去哪里：优先回到上次看过的学习对话；没有记录或那条已经不在列表里，
   * 就取最近更新的一条学习对话；一条学习对话都没有才回到学习看板（在那里可以开始新的学习对话）。 */
  const pickStudySession = () => {
    try {
      const snapshot = loopReadLearningSessions(ctx);
      const areas = new Set(loopKnownAreas().map(area => loopComparePath(area.path)));
      const items = snapshot.items.filter(item => areas.has(loopComparePath(item.cwd)));
      const preferred = loopReadStoredSession(LOOP_LAST_STUDY_KEY);
      if (preferred && items.some(item => item.id === preferred)) return preferred;
      const newest = items[0];
      return newest ? newest.id : '';
    } catch { return ''; }
  };

  /* 学习区里点「工作区」：回到工作区说话，再看工作区侧栏。
   * 主区若停在看板上，先收起看板；当前选中的是学习对话时改开最近一条工作区对话，
   * 免得工作区侧栏里找不到主区正在读的那条会话。 */
  const leaveStudy = () => {
    const fromBoard = loopReadPanelId(ctx) === LOOP_STUDY_MAIN_ID;
    const selected = readSelectedId();
    studyMode = false;
    let left = false;
    try {
      const snapshot = loopReadLearningSessions(ctx);
      const inStudy = snapshot.learningIds.indexOf(selected) !== -1;
      if (inStudy || fromBoard) {
        const target = loopPickWorkspaceSession(ctx, snapshot.learningIds, loopReadStoredSession(LOOP_LAST_WORK_KEY));
        const ui = loopService(ctx, 'uiWorkspace');
        if (target) {
          if (ui && typeof ui.openSession === 'function') {
            ui.openSession(target);
            left = true;
          }
        } else if (inStudy && typeof ui?.startSession === 'function') {
          ui.startSession();
          left = true;
        }
      }
      if (!left && fromBoard) left = loopSelectPanel(ctx, null);
    } catch { /* 选不到工作区对话时仍要切回工作区侧栏 */ }
    schedule();
  };

  const makeTrigger = () => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'loop-sidetab-trigger';
    btn.setAttribute('data-loop-study-trigger', '');
    /* 与「工作区」标签同款：纯文字、同字号同字重同基线、同弱色；不加图标与底框。 */
    btn.textContent = loopT('area.label');
    btn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      /* 已经在学习区里（正在看某条学习对话或学习看板）：点当前页签不跳走。 */
      if (rootEl.getAttribute('data-loop-sidebar') === 'study') return;
      /* 用户明确点了「学习区」：先把侧栏切进学习区模式。
       * 目标学习会话如果正好已经是当前会话（例如刚离开学习区时没切走 / 主区停在空白学习 hero），
       * 选中项不会变化，只靠 sync() 里“选中变化”那条判断会点完没反应。 */
      studyMode = true;
      rootEl.setAttribute('data-loop-sidebar', 'study');
      schedule();
      const target = pickStudySession();
      if (target) {
        try {
          const ui = loopService(ctx, 'uiWorkspace');
          if (ui && typeof ui.openSession === 'function') {
            loopStoreSession(LOOP_LAST_STUDY_KEY, target);
            ui.openSession(target);
            schedule();
            return;
          }
        } catch (error) {
          try { console.warn('学习助手：打不开上次的学习对话。', error); } catch { /* ignore */ }
        }
      }
      /* 没有可打开的学习对话时，回到学习看板（从那里开始一次新的学习）。 */
      loopSelectPanel(ctx, LOOP_STUDY_MAIN_ID);
      schedule();
    });
    return btn;
  };

  /* 学习区模式下宿主 header 的「工作区」标签就是切回去的页签：
   * 加 pointer 与键盘可达性，点击/回车回到工作区；工作区模式下恢复成原来的纯标签。 */
  const onHeaderLabelClick = () => {
    if (rootEl.getAttribute('data-loop-sidebar') !== 'study') return;
    leaveStudy();
  };
  const onHeaderLabelKey = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (rootEl.getAttribute('data-loop-sidebar') !== 'study') return;
    event.preventDefault();
    leaveStudy();
  };
  const bindHeaderLabel = header => {
    const label = header ? header.querySelector('[class*="sectionLabel"]') : null;
    if (label !== headerLabel) {
      if (headerLabel) {
        headerLabel.removeEventListener('click', onHeaderLabelClick);
        headerLabel.removeEventListener('keydown', onHeaderLabelKey);
      }
      headerLabel = label;
      if (headerLabel) {
        headerLabel.addEventListener('click', onHeaderLabelClick);
        headerLabel.addEventListener('keydown', onHeaderLabelKey);
      }
    }
    if (!headerLabel) return;
    if (studyMode) {
      headerLabel.setAttribute('data-loop-work-label', '');
      headerLabel.style.cursor = 'pointer';
      headerLabel.title = loopT('sidebar.backToWorkspace');
      headerLabel.setAttribute('role', 'button');
      headerLabel.tabIndex = 0;
    } else if (headerLabel.hasAttribute('data-loop-work-label')) {
      headerLabel.removeAttribute('data-loop-work-label');
      headerLabel.style.cursor = '';
      headerLabel.removeAttribute('title');
      headerLabel.removeAttribute('role');
      headerLabel.removeAttribute('tabindex');
    }
  };

  const syncTriggerState = () => {
    if (!trigger) return;
    trigger.textContent = loopT('area.label');
    trigger.classList.toggle('is-active', studyMode);
    trigger.setAttribute('aria-pressed', studyMode ? 'true' : 'false');
    trigger.title = studyMode ? loopT('sidebar.opened') : loopT('sidebar.openHint');
    trigger.setAttribute('aria-label', studyMode ? loopT('sidebar.opened') : loopT('sidebar.open'));
    // 「学习区」页签紧跟宿主「工作区」标题：标题宽度随语言变化（Workspace 比工作区宽），
    // 每次同步按实际标题右边缘重新定位，避免两种文字粘在一起。
    try {
      const headerEl = trigger.parentElement;
      const labelEl = headerEl && headerEl.querySelector('[class*="sectionLabel"]');
      if (headerEl && labelEl) {
        const offset = labelEl.getBoundingClientRect().right - headerEl.getBoundingClientRect().left;
        trigger.style.left = Math.max(0, Math.round(offset + 16)) + 'px';
      }
    } catch { /* 量不到时保留样式表里的默认位置 */ }
  };

  const sync = () => {
    if (disposed) return;
    raf = 0;
    try {
      const sessions = loopReadLearningSessions(ctx);
      const panelId = loopReadPanelId(ctx);
      const selectedId = readSelectedId();
      // 面板导航独立于侧栏，只用实际展示的会话同步页签。
      if (panelId === null && selectedId !== lastSelectedId) {
        lastSelectedId = selectedId;
        // 归档清空选中项时保留当前页签。
        if (selectedId) studyMode = sessions.learningIds.includes(selectedId);
      }
      if (studyMode !== appliedMode) {
        appliedMode = studyMode;
        setLoopStudyMode(studyMode);
        if (studyMode) rootEl.setAttribute('data-loop-sidebar', 'study');
        else rootEl.removeAttribute('data-loop-sidebar');
      }
      /* 记住两个页签各自「上次看的对话」。看板打开时不动学习对话的记录；
       * 学习区里记住的必须是列表里的对话（子会话不记）。 */
      if (selectedId) {
        if (sessions.learningIds.indexOf(selectedId) !== -1) {
          if (studyMode && sessions.items.some(item => item.id === selectedId)) {
            loopStoreSession(LOOP_LAST_STUDY_KEY, selectedId);
          }
        } else if (!studyMode && panelId === null) {
          loopStoreSession(LOOP_LAST_WORK_KEY, selectedId);
        }
      }
      syncHostQuery();
      const sidebar = doc.querySelector('[data-slot="sidebar"]');
      if (!sidebar) return;
      const header = sidebar.querySelector('[data-sidebar-workspace-header]');
      if (header) {
        if (!trigger) trigger = makeTrigger();
        if (trigger.parentElement !== header) {
          for (const stale of header.querySelectorAll('[data-loop-study-trigger]')) {
            if (stale !== trigger) stale.remove();
          }
          header.appendChild(trigger);
        }
        syncTriggerState();
      }
      bindHeaderLabel(header);
      const anchor = sidebar.querySelector('[data-slot="sidebar.workspaces"]');
      if (anchor && anchor.parentElement) {
        if (!host) {
          host = doc.createElement('div');
          host.className = 'loop-sidetab-host';
          host.setAttribute('data-loop-study-host', '');
        }
        for (const stale of anchor.parentElement.querySelectorAll('[data-loop-study-host]')) {
          if (stale !== host) stale.remove();
        }
        if (host.parentElement !== anchor.parentElement || host.previousElementSibling !== anchor) {
          anchor.parentElement.insertBefore(host, anchor.nextSibling);
        }
        if (!root) {
          root = ReactDOM.createRoot(host);
          root.render(h(StudyZonePanel, { ctx }));
        }
      }
      loopMarkWorkspaceRows(sidebar, sessions.learningIds, !loopUngroupedHasWorkSessions(ctx, sessions.learningIds));
    } catch (error) {
      try { console.warn('学习助手：左侧学习区这次没有画出来。', error); } catch { /* ignore */ }
    }
  };

  const schedule = () => {
    if (disposed || raf) return;
    try { raf = window.requestAnimationFrame(sync); }
    catch { raf = 1; sync(); }
  };

  try {
    if (typeof ctx.layout.panelInfo.subscribe === 'function') {
      const off = ctx.layout.panelInfo.subscribe(schedule);
      if (typeof off === 'function') unsubscribes.push(off);
    }
    const ui = loopService(ctx, 'uiWorkspace');
    try {
      const selection = ui && ui.selection;
      if (selection && typeof selection.subscribe === 'function') {
        const off = selection.subscribe(schedule);
        if (typeof off === 'function') unsubscribes.push(off);
      }
    } catch { /* 这一版宿主没有选择状态，侧栏仍可手动切换 */ }
    const sessionsService = loopService(ctx, 'sessions');
    try {
      const list = sessionsService && sessionsService.list;
      if (list && typeof list.subscribe === 'function') {
        const off = list.subscribe(schedule);
        if (typeof off === 'function') unsubscribes.push(off);
      }
    } catch { /* ignore */ }
    try {
      const workspacesService = loopService(ctx, 'workspaces');
      const wsList = workspacesService && workspacesService.list;
      if (wsList && typeof wsList.subscribe === 'function') {
        const off = wsList.subscribe(schedule);
        if (typeof off === 'function') unsubscribes.push(off);
      }
    } catch { /* ignore */ }
    observer = new MutationObserver(schedule);
    observer.observe(doc.body, { childList: true, subtree: true });
    /* 学习区的搜索就是宿主 header 的原生搜索条：不拦它的点击、不改它的样式。
     * 这里只旁听它的变化：键入（input）立即同步；Esc / 清空 / 收起是宿主自己的受控状态，
     * 等它的处理器跑完（setTimeout 0）再读输入框的值。 */
    const onHostSearchInput = event => {
      if (rootEl.getAttribute('data-loop-sidebar') !== 'study') return;
      const target = event.target;
      if (!target || target.tagName !== 'INPUT' || typeof target.closest !== 'function') return;
      if (!target.closest('[data-sidebar-workspace-header]')) return;
      setLoopStudyQuery(typeof target.value === 'string' ? target.value : '');
    };
    const onHostSearchGesture = event => {
      if (rootEl.getAttribute('data-loop-sidebar') !== 'study') return;
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      if (!target.closest('[data-sidebar-workspace-header]')) return;
      window.setTimeout(syncHostQuery, 0);
    };
    /* 学习区模式下，宿主 header 的「＋（添加工作区）」改成添加学习区目录：
     * 同一个位置、同一个交互，只是加进学习区登记表，不会往宿主工作区里加东西。 */
    const onHeaderAddClick = event => {
      if (rootEl.getAttribute('data-loop-sidebar') !== 'study') return;
      const target = event.target instanceof Element ? event.target : null;
      const button = target && typeof target.closest === 'function'
        ? target.closest('[data-slot="sidebar"] [data-sidebar-workspace-header] button')
        : null;
      if (!button) return;
      const aria = (button.getAttribute('aria-label') || '').trim();
      if (aria !== '添加工作区' && aria !== '添加学习区' && !/^add workspace$/i.test(aria)) return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      void studyAreaAddFromPicker(ctx);
    };
    doc.addEventListener('input', onHostSearchInput, true);
    doc.addEventListener('keydown', onHostSearchGesture, true);
    doc.addEventListener('click', onHostSearchGesture, true);
    doc.addEventListener('click', onHeaderAddClick, true);
    unsubscribes.push(() => {
      try {
        doc.removeEventListener('input', onHostSearchInput, true);
        doc.removeEventListener('keydown', onHostSearchGesture, true);
        doc.removeEventListener('click', onHostSearchGesture, true);
        doc.removeEventListener('click', onHeaderAddClick, true);
      } catch { /* ignore */ }
    });
    sync();
  } catch (error) {
    try { console.warn('学习助手：左侧学习区的监听没有装上。', error); } catch { /* ignore */ }
  }

  return () => {
    disposed = true;
    if (raf) { try { window.cancelAnimationFrame(raf); } catch { /* ignore */ } }
    for (const off of unsubscribes) { try { if (typeof off === 'function') off(); } catch { /* ignore */ } }
    try { if (observer) observer.disconnect(); } catch { /* ignore */ }
    try { if (root && typeof root.unmount === 'function') root.unmount(); } catch { /* ignore */ }
    try {
      if (headerLabel) {
        headerLabel.removeEventListener('click', onHeaderLabelClick);
        headerLabel.removeEventListener('keydown', onHeaderLabelKey);
      }
    } catch { /* ignore */ }
    headerLabel = null;
    try { if (trigger && trigger.parentElement) trigger.parentElement.removeChild(trigger); } catch { /* ignore */ }
    try { if (host && host.parentElement) host.parentElement.removeChild(host); } catch { /* ignore */ }
    rootEl.removeAttribute('data-loop-sidebar');
    setLoopStudyMode(false);
    root = null; host = null; trigger = null;
  };
}
