const { useState, useEffect, useRef, useMemo, useCallback } = React;
const h = React.createElement;

const LOOP_API = '/api/deepstudy/loop';
const LOOP_PREF = 'deepstudy.prefs.v4';

class LoopClientError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status || 0;
    this.code = code || '';
  }
}

function parsePrefs(current) {
  if (!current) return {};
  try {
    const raw = JSON.parse(current);
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}

function readPrefs() {
  try { return parsePrefs(localStorage.getItem(LOOP_PREF)); } catch { return {}; }
}

function writePrefs(patch) {
  try {
    // Do not overwrite unrelated preferences when the storage read itself fails.
    const previous = parsePrefs(localStorage.getItem(LOOP_PREF));
    localStorage.setItem(LOOP_PREF, JSON.stringify({ ...previous, ...patch }));
    return true;
  } catch { return false; }
}

// 设置里的「恢复默认」只清界面偏好：学习区目录、上次页签与学习数据保持不动。
const LOOP_RESETTABLE_PREFS = ['startupView', 'practiceTab', 'drill', 'favoritesKind', 'designTheme', 'designAccent', 'designDensity', 'designMotion', 'calendarView', 'calendarLayers', 'readingFont', 'readingSpacing', 'readingWidth'];
function loopResetPrefs() {
  try {
    const previous = parsePrefs(localStorage.getItem(LOOP_PREF));
    for (const key of LOOP_RESETTABLE_PREFS) delete previous[key];
    localStorage.setItem(LOOP_PREF, JSON.stringify(previous));
  } catch { return false; }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    try { window.dispatchEvent(new CustomEvent('deepstudy-prefs-reset')); } catch { /* 订阅者失败不影响重置结果 */ }
  }
  return true;
}

/**
 * 当前看板所在的学习区目录。它是客户端的选择状态，不是服务端的全局工作区：
 * 只决定「看板/课程/复习现在读哪个目录」，会话自己的数据目录仍由该会话的 cwd 决定。
 */
const loopAreaState = {
  active: (() => { const saved = readPrefs().area; return typeof saved === 'string' ? saved : ''; })(),
  known: new Map(),
  listeners: new Set(),
};
function loopGetActiveArea() { return loopAreaState.active; }
function loopComparePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function loopAreaPathName(dir) {
  const parts = String(dir || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean);
  return parts[parts.length - 1] || String(dir || '');
}
function loopAreaTitle(dir) {
  const hit = loopAreaState.known.get(loopComparePath(dir));
  if (hit && typeof hit.name === 'string' && hit.name.trim()) return hit.name.trim();
  return loopAreaPathName(dir) || loopT('area.fallback');
}
function loopCurrentAreaTitle() {
  const dir = loopGetActiveArea();
  return dir ? loopAreaTitle(dir) : '';
}
// 原生选择器的只读显示区可单独省略长文本，不会挤掉右侧箭头。它不是第二个交互按钮。
function loopPickerFace() {
  return typeof HTMLSelectedContentElement === 'function'
    ? h('button', { type: 'button', className: 'loop-picker-face' }, h('selectedcontent')) : null;
}
// 选项仍使用原始目录作值。原生可定制菜单把状态与名称分开，旧内核保留文字提示。
function loopAreaOption(dir) {
  const missing = dir.exists === false && !dir.canCreate;
  const name = dir.name || loopAreaPathName(dir.path);
  const status = missing ? loopT('area.picker.pathMissing') : dir.isDefault ? loopT('area.defaultTag') : '';
  const label = name + (missing ? loopT('area.missing') : dir.isDefault ? loopT('area.default') : '');
  return h('option', { key: dir.path, value: dir.path, disabled: missing, title: dir.path,
    'aria-label': label, 'data-meta': status || undefined },
    typeof HTMLSelectedContentElement === 'function' ? name : label);
}
function loopRememberAreas(dirs) {
  const next = new Map();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (dir && typeof dir.path === 'string') next.set(loopComparePath(dir.path), dir);
  }
  loopAreaState.known = next;
  // 保存过的「当前学习区」如果已经不在学习区列表里（例如默认学习区改名/换目录），回落到列表里的默认第一项，
  // 否则新会话会带着一个已失效的目录去请求 area-new。
  const saved = loopAreaState.active;
  if (saved && !next.has(loopComparePath(saved)) && next.size > 0) {
    const fallback = Array.from(next.values())[0];
    const nextPath = fallback && typeof fallback.path === 'string' ? fallback.path.trim() : '';
    if (nextPath && (typeof loopGuardSettingsArea !== 'function' || loopGuardSettingsArea(nextPath))) {
      loopAreaState.active = nextPath;
      writePrefs({ area: nextPath });
    }
  }
  for (const listener of [...loopAreaState.listeners]) {
    try { listener(loopAreaState.active); } catch { /* 某个订阅者失败不影响其余 */ }
  }
}
/** 已登记的学习区列表（按登记表顺序）；左侧学习区面板按它分组，形态与宿主工作区面板一致。 */
function loopKnownAreas() {
  return Array.from(loopAreaState.known.values());
}
function loopSetActiveArea(dir) {
  const next = typeof dir === 'string' ? dir.trim() : '';
  if (!next || next === loopAreaState.active) return;
  if (typeof loopGuardSettingsArea === 'function' && !loopGuardSettingsArea(next)) return;
  loopAreaState.active = next;
  writePrefs({ area: next });
  for (const listener of [...loopAreaState.listeners]) {
    try { listener(next); } catch { /* 某个订阅者失败不影响其余 */ }
  }
}
/** 打开一条会话时把看板切到它所属的学习区；不在已知列表里的普通项目 cwd 不切。 */
function loopSetActiveAreaForDir(dir) {
  const hit = loopAreaState.known.get(loopComparePath(dir));
  if (hit) loopSetActiveArea(hit.path);
}
function useLoopActiveArea() {
  const [active, setActive] = useState(loopAreaState.active);
  useEffect(() => {
    const update = () => setActive(loopAreaState.active);
    loopAreaState.listeners.add(update);
    update();
    return () => { loopAreaState.listeners.delete(update); };
  }, []);
  return active;
}
function useLoopKnownAreas() {
  const [areas, setAreas] = useState(() => loopKnownAreas());
  useEffect(() => {
    const update = () => setAreas(loopKnownAreas());
    loopAreaState.listeners.add(update);
    update();
    return () => { loopAreaState.listeners.delete(update); };
  }, []);
  return areas;
}

/** 今日概览的最近一次成功结果：主面板刷新后，左侧「学习区」立刻同步同一份数据。 */
const loopOverviewBus = { data: null, listeners: new Set() };
function publishLoopOverview(data) {
  if (!data || typeof data !== 'object') return;
  loopOverviewBus.data = data;
  for (const listener of [...loopOverviewBus.listeners]) {
    try { listener(data); } catch { /* 侧栏出问题不影响主面板 */ }
  }
}
function subscribeLoopOverview(listener) {
  loopOverviewBus.listeners.add(listener);
  return () => { loopOverviewBus.listeners.delete(listener); };
}

function uid() {
  try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch { /* older webview */ }
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14);
}

function errorText(error) {
  return (error && error.message) || loopT('common.errorFallback');
}

async function parseReply(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.ok === false || body.available === false) {
    const detail = body && body.error;
    const message = (detail && detail.message) || (typeof detail === 'string' && detail) || (body && body.message) || loopT('common.requestFailed', { status: response.status });
    const error = new LoopClientError(message, response.status, (detail && detail.code) || (body && body.code) || 'request-failed');
    error.body = body;
    throw error;
  }
  return body;
}

async function loopCall(action, payload, method) {
  const verb = method || (action === 'overview' ? 'GET' : 'POST');
  let url = LOOP_API + '/' + action;
  const init = { method: verb, headers: { accept: 'application/json' } };
  if (verb === 'GET') {
    if (action === 'overview') {
      const tz = learnerTimeZone();
      const params = [];
      if (tz) params.push('tz=' + encodeURIComponent(tz));
      const area = loopGetActiveArea();
      if (area) params.push('area=' + encodeURIComponent(area));
      if (params.length) url += '?' + params.join('&');
    }
  } else {
    init.headers['content-type'] = 'application/json';
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const area = loopGetActiveArea();
    const body = action !== 'mode' && action !== 'area' && area && !Object.prototype.hasOwnProperty.call(input, 'area')
      ? { ...input, area }
      : input;
    init.body = JSON.stringify(body);
  }
  let response;
  try { response = await fetch(url, init); }
  catch { throw new LoopClientError(loopT('common.network.loop'), 0, 'network'); }
  const body = await parseReply(response);
  return body.data !== undefined ? body.data : body;
}

/** Browser-side zone name; the host falls back to its own zone when this is empty. */
function learnerTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

async function readLibrary(area = loopGetActiveArea()) {
  let response;
  try {
    const url = '/api/deepstudy/library' + (area ? '?area=' + encodeURIComponent(area) : '');
    response = await fetch(url, { headers: { accept: 'application/json' } });
  }
  catch { throw new LoopClientError(loopT('course.error.network'), 0, 'network'); }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const detail = body && body.error;
    throw new LoopClientError((detail && detail.message) || (typeof detail === 'string' ? detail : '') || loopT('course.error.http', { status: response.status }), response.status);
  }
  return body;
}

async function notesApi(payload) {
  let response;
  try {
    response = await fetch('/api/deepstudy/notes' + (payload ? '' : '?onCorrupt=skip'), payload ? {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload),
    } : { headers: { accept: 'application/json' } });
  } catch { throw new LoopClientError(loopT('note.error.network'), 0, 'network'); }
  return parseReply(response);
}

async function notesConnectorsApi(payload) {
  let response;
  try {
    response = await fetch('/api/deepstudy/notes/connectors', payload ? {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload),
    } : { headers: { accept: 'application/json' } });
  } catch { throw new LoopClientError(loopT('note.error.network'), 0, 'network'); }
  return parseReply(response);
}

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

function pad2(n) { return String(n).padStart(2, '0'); }

function clockText(value) {
  const d = parseDate(value);
  if (!d) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function dateTimeText(value) {
  const d = parseDate(value);
  if (!d) return loopT('time.later');
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return loopT('time.today', { time: clockText(value) });
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return loopT('time.tomorrow', { time: clockText(value) });
  return loopT('time.dateTime', { m: d.getMonth() + 1, d: d.getDate(), time: clockText(value) });
}

function relativeText(value) {
  const d = parseDate(value);
  if (!d) return loopT('time.justNow');
  const ms = Date.now() - d.getTime();
  if (ms < 0) return dateTimeText(value);
  const m = Math.floor(ms / 60000);
  if (m < 1) return loopT('time.justNow');
  if (m < 60) return loopT('time.minutesAgo', { n: m });
  const hr = Math.floor(m / 60);
  if (hr < 24) return loopT('time.hoursAgo', { n: hr });
  const days = Math.floor(hr / 24);
  if (days < 7) return loopT('time.daysAgo', { n: days });
  return loopT('time.date', { m: d.getMonth() + 1, d: d.getDate() });
}

function isoDay(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

function todayLine() {
  const d = new Date();
  return loopT('date.today', { m: d.getMonth() + 1, d: d.getDate(), week: weekdayShort(d) });
}

function weekdayShort(d) { return loopT('weekday.' + d.getDay()); }
const LEVEL_TONE = { insufficient: 'quiet', high: 'rose', consolidate: 'jade', stable: 'jade' };

function Icon({ name, size = 24, strokeWidth = 1.8, className = '' }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', className: 'loop-icon ' + className };
  let body;
  if (name === 'today') body = [
    h('path', { key: 'sun', d: 'M6.5 16a5.5 5.5 0 0 1 11 0M12 3v3M4 7l2 2M20 7l-2 2M2 16h20M6 20h12' }),
  ];
  else if (name === 'panorama') body = [h('path', { key: 'a', d: 'M3.5 6.5l5.5-2.2 6 2.2 5.5-2.2v13.2L15 19.7l-6-2.2-5.5 2.2z' }), h('path', { key: 'b', d: 'M9 4.3v13.2M15 6.5v13.2' }), h('path', { key: 'c', d: 'M6.5 13.1c1.7-2.3 3.2-2.7 5-1.4 1.7 1.2 3.2 1 5.7-.8' }), h('circle', { key: 'd', cx: '6.7', cy: '13', r: '1.05', fill: 'currentColor', stroke: 'none' })];
  else if (name === 'courses') body = [h('path', { key: 'a', d: 'M4 5.5c2.8-.8 5.3-.4 8 1.3 2.7-1.7 5.2-2.1 8-1.3v12c-2.8-.8-5.3-.4-8 1.3-2.7-1.7-5.2-2.1-8-1.3z' }), h('path', { key: 'b', d: 'M12 6.8v12' })];
  else if (name === 'notes') body = [h('path', { key: 'a', d: 'M5 4.5h9l4.5 4.5v10.5H5z' }), h('path', { key: 'b', d: 'M14 4.5V9h4.5M8 13h7M8 16h5' })];
  else if (name === 'chat') body = [h('path', {key:'a',d:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6'})];
  else if (name === 'calendar') body = [h('rect',{key:'a',x:3.5,y:5,width:17,height:16,rx:3}),h('path',{key:'b',d:'M8 3v4m8-4v4M4 10h16M8 14h2m4 0h2M8 17h2'})];
  else if (name === 'bookmark') body = [h('path',{key:'a',d:'M7 3h10a2 2 0 0 1 2 2v16l-7-4.5L5 21V5a2 2 0 0 1 2-2Z'})];
  else if (name === 'network') body = [h('path',{key:'a',d:'M10.5 8 6 16m7.5-8L18 16M8 18h8'}),...[[12,5],[5,18],[19,18]].map(([cx,cy])=>h('circle',{key:cx,cx,cy,r:2.7}))];
  else if (name === 'refresh') body = [h('path', { key: 'a', d: 'M20.5 12a8.5 8.5 0 1 1-8.5-8.5c2.38 0 4.66.95 6.36 2.59l2.14 2.01' }), h('path', { key: 'b', d: 'M20.5 4v4.1h-4.1' })];
  else if (name === 'arrow') body = [h('path', { key: 'a', d: 'M5 12h13M13 6l6 6-6 6' })];
  else if (name === 'back') body = [h('path', { key: 'a', d: 'M19 12H6M11 6l-6 6 6 6' })];
  else if (name === 'check') body = [h('path', { key: 'a', d: 'M5 12.5l4.3 4.3L19 7' })];
  else if (name === 'close') body = [h('path', { key: 'a', d: 'M6 6l12 12M18 6L6 18' })];
  else if (name === 'clock') body = [h('circle', { key: 'a', cx: '12', cy: '12', r: '8.2' }), h('path', { key: 'b', d: 'M12 7.5V12l3 2' })];
  else if (name === 'chevron') body = [h('path', { key: 'a', d: 'M9 6l6 6-6 6' })];
  else if (name === 'sun') body = [h('circle', { key: 'a', cx: '12', cy: '12', r: '3.7' }), h('path', { key: 'b', d: 'M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4' })];
  else if (name === 'moon') body = [h('path', { key: 'a', d: 'M19.5 14.8A8 8 0 0 1 9.2 4.5a8.2 8.2 0 1 0 10.3 10.3z' })];
  else if (name === 'search') body = [h('circle', { key: 'a', cx: 10, cy: 10, r: 6.5 }), h('path', { key: 'b', d: 'M15 15l5.5 5.5' })];
  else if (name === 'image') body = [h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 16, rx: 3 }), h('circle', { key: 'b', cx: 8, cy: 9, r: 1.5 }), h('path', { key: 'c', d: 'M4 18l5-5 3 3 4-5 5 5' })];
  else if (name === 'video') body = [h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 16, rx: 3 }), h('path', { key: 'b', d: 'M10 8.5l5.5 3.5-5.5 3.5z' })];
  else if (name === 'plus') body = [h('path', { key: 'a', d: 'M12 5v14M5 12h14' })];
  else if (name === 'trash') body = [h('path', { key: 'a', d: 'M4.5 7h15M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5' })];
  else if (name === 'send') body = [h('path', { key: 'a', d: 'M20.5 3.5L3 10.8l7.1 2.6 2.6 7.1z' }), h('path', { key: 'b', d: 'M10.1 13.4l5.1-5.1' })];
  else if (name === 'flag') body = [h('path', { key: 'a', d: 'M6 21V4M6 5h11l-2.2 3.8L17 13H6' })];
  else if (name === 'copy') body = [h('rect', { key: 'a', x: '8.5', y: '8.5', width: '11', height: '11', rx: '2' }), h('path', { key: 'b', d: 'M15.5 8.5v-3a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3' })];
  else if (name === 'edit') body = [h('path', { key: 'a', d: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4' })];
  else if (name === 'settings') body = [
    h('circle', { key: 'a', cx: '12', cy: '12', r: '3.1' }),
    h('path', { key: 'b', d: 'M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z' }),
  ];
  else if (name === 'save') body = [h('path', { key: 'a', d: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6' })];
  else if (name === 'alert') body = [h('path', { key: 'a', d: 'M12 3.5l9 16H3zM12 9v5M12 17v.3' })];
  else if (name === 'target') body = [h('circle', { key: 'a', cx: '12', cy: '12', r: '8' }), h('circle', { key: 'b', cx: '12', cy: '12', r: '4.2' }), h('circle', { key: 'c', cx: '12', cy: '12', r: '1', fill: 'currentColor', stroke: 'none' })];
  else body = [h('circle', { key: 'a', cx: '12', cy: '12', r: '8' })];
  return h('svg', common, body);
}

/** 侧栏入口图标：书本与书签，对应「学习平台」。 */
function StudyIcon({ size = 20 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', className: 'loop-icon loop-study-icon' },
    h('path', { key: 'cover', d: 'M4 19.5V6a2 2 0 0 1 2-2h13v15.5' }),
    h('path', { key: 'pages', d: 'M6 17.5h13V21H6a2 2 0 0 1 0-3.5z' }),
    h('path', { key: 'lines', d: 'M8.5 8.5h7M8.5 12h5' }));
}

// dsh-deepstudy 的紫色双翼标记（PNG 数据 URI 由构建脚本从 assets/brand 注入）。
// 用它替代早期「回路」波浪符号，在侧栏、弹窗、空状态与复盘卡片中保持一致。
function LoopMark({ size = 44, withWordmark = false }) {
  const src = typeof LOOP_BRAND_MARK === 'string' ? LOOP_BRAND_MARK : '';
  const mark = src
    ? h('img', { src, width: size, height: size, alt: '', 'aria-hidden': 'true', draggable: 'false', className: 'loop-mark-svg loop-brand-mark' })
    : h('span', { className: 'loop-mark-svg loop-brand-fallback', style: { width: size, height: size, fontSize: Math.round(size * 0.46) }, 'aria-hidden': 'true' }, '学');
  if (!withWordmark) return mark;
  return h('span', { className: 'loop-lockup' }, mark, h('span', { className: 'loop-lockup-text' }, h('strong', null, loopT('brand.name')), h('small', null, LOOP_RELEASE_NAME)));
}

function RailLogo() {
  return h('div', { className: 'loop-rail-brand', 'aria-label': LOOP_RELEASE_NAME },
    h(LoopMark, { size: 44 }),
    h('span', { className: 'loop-rail-word' }, loopT('brand.name')),
    h('span', { className: 'loop-rail-sub' }, LOOP_RELEASE_NAME));
}

// 「学习看板」导航入口的专用图标：书本与书签——圆角闭合书封、两行书页文字与底部书页线，
// 资料与笔记的意象；线条风格与宿主侧栏图标一致。
function StudyBoardIcon({ size = 18 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', className: 'loop-icon loop-board-icon' },
    h('rect', { key: 'cover', x: 4.4, y: 3.4, width: 15.2, height: 17.2, rx: 2.8 }),
    h('path', { key: 'line1', d: 'M8.5 8.2h8' }),
    h('path', { key: 'line2', d: 'M8.5 11.5h6.2' }),
    h('path', { key: 'pages', d: 'M6.5 17.4h11' }));
}

function Spinner({ label = loopT('common.loading') }) {
  return h('span', { className: 'loop-loading', role: 'status' }, h('span', { className: 'loop-spinner', 'aria-hidden': 'true' }), label);
}

function InlineNotice({ tone = 'error', children, action }) {
  return h('div', { className: 'loop-notice loop-notice-' + tone, role: tone === 'error' ? 'alert' : 'status' },
    h('span', { className: 'loop-notice-icon' }, h(Icon, { name: tone === 'error' ? 'alert' : 'today', size: 20 })),
    h('div', { className: 'loop-notice-body' }, children), action || null);
}

function Pill({ tone = 'quiet', children }) {
  return h('span', { className: 'loop-pill loop-pill-' + tone }, children);
}

function SourceLine({ children }) {
  return h('p', { className: 'loop-source' }, children);
}

class LoopBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { try { console.error('[学习助手] 界面异常', error); } catch { /* ignore */ } }
  render() {
    if (this.state.failed) return h('div', { className: 'loop-crash', role: 'alert' }, h(LoopMark, { size: 44 }), h('h2', null, loopT('crash.title')), h('p', null, loopT('crash.body')), h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => this.setState({ failed: false }) }, loopT('crash.retry')));
    return this.props.children;
  }
}

/* ── 跟随宿主全局语言 ─────────────────────────────────────────────────────
   宿主提供 locale 服务（register / bind / subscribe），阅读端用的是同一套。
   学习看板在这里注册自己的命名空间：外壳与页签先走字典，页面正文按同一方式逐步迁移。
   缺键回退中文；旧宿主没有 locale 服务时，loopT 直接读中文表，界面照常。 */
// 字典在 locale-strings.js（纯数据，便于测试键对齐）；这里只保留注册、回退与订阅。
const loopLocale = { t: null, revision: 0, listeners: new Set() };
function loopT(key, params = {}) {
  if (loopLocale.t) return loopLocale.t(key, params);
  const text = LOOP_ZH[key] || key;
  return Object.entries(params).reduce((out, [name, value]) => out.split('{' + name + '}').join(String(value)), text);
}
function loopLevelText(level) {
  return level && LOOP_ZH['level.' + level] ? loopT('level.' + level) : loopT('level.watch');
}
/** 当前界面语言：宿主把语言标在 <html lang> 上；读不到时按中文。 */
function loopLang() {
  try {
    const lang = String(document && document.documentElement && document.documentElement.lang || '').toLowerCase();
    if (lang.startsWith('en')) return 'en';
    if (lang.startsWith('zh')) return 'zh';
  } catch { /* 没有 document 的环境按中文 */ }
  return 'zh';
}
function notifyLoopLocale() {
  loopLocale.revision += 1;
  for (const listener of [...loopLocale.listeners]) { try { listener(); } catch { /* 一处订阅出错不影响其他处 */ } }
}
function subscribeLoopLocale(listener) {
  loopLocale.listeners.add(listener);
  return () => { loopLocale.listeners.delete(listener); };
}
function useLoopLocaleRevision() {
  const [revision, setRevision] = useState(loopLocale.revision);
  useEffect(() => subscribeLoopLocale(() => setRevision(loopLocale.revision)), []);
  return revision;
}
function loopHostService(ctx, name) {
  try { if (ctx && typeof ctx.get === 'function') { const got = ctx.get(name); if (got) return got; } }
  catch { /* 服务不在或取值就抛：走兜底 */ }
  try { return (ctx && ctx[name]) || null; } catch { return null; }
}
function registerLoopLocale(ctx) {
  const start = scope => {
    const locale = loopHostService(scope, 'locale') || loopHostService(ctx, 'locale');
    const owner = scope && typeof scope.effect === 'function' ? scope : ctx;
    if (!locale || typeof locale.register !== 'function' || typeof locale.bind !== 'function' || typeof owner.effect !== 'function') return;
    owner.effect(() => {
      const unregister = locale.register(LOOP_LOCALE_NS, { zh: LOOP_ZH, en: LOOP_EN });
      let unsubscribe;
      try {
        loopLocale.t = locale.bind(LOOP_LOCALE_NS);
        if (typeof locale.subscribe === 'function') unsubscribe = locale.subscribe(notifyLoopLocale);
        notifyLoopLocale();
      } catch (error) {
        if (typeof unsubscribe === 'function') unsubscribe();
        loopLocale.t = null;
        unregister();
        throw error;
      }
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        if (typeof unsubscribe === 'function') unsubscribe();
        loopLocale.t = null;
        unregister();
        notifyLoopLocale();
      };
    }, 'deepstudy: 学习看板字典');
  };
  // 不给 main 声明硬 locale 依赖：旧宿主没有这项服务也能照常显示中文
  const optionalStart = scope => {
    try { start(scope); }
    catch (error) { try { console.warn('[deepstudy] Loop locale unavailable: ' + String(error && error.message || error)); } catch { /* ignore */ } }
  };
  try {
    if (typeof ctx.inject === 'function') ctx.inject(['locale'], optionalStart);
    else optionalStart(ctx);
  } catch { optionalStart(ctx); }
}
