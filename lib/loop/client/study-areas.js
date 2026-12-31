// 学习区（学习助手 · 学习区不再选工作区）
// 只在学习区里工作：
//   1) 学习区空白对话的原生 hero 芯片「选择工作区」→「选择学习区」，点开的是**学习区目录**选择器
//      （文件夹列表 + 搜索 + 当前项 ✓ + 「添加学习区目录…」），外观对齐宿主的「搜索工作区」菜单；
//   2) 学习区里点宿主「新建会话」→ 建一条学习对话（学习区目录 cwd、答疑模式预设），不落到宿主工作区；
//   3) 选定学习区目录只由服务端绑定目录并改标题，不自动发任何消息；学习区上下文走系统提示。
// 每个学习区就是一个目录：选另一个目录时服务端只在那个目录新建一条学习会话，旧会话与全局配置不动。
// 普通工作区对话完全不受影响（不改 DOM、不拦按钮）。

const STUDY_AREA_LABEL = '选择学习区';

/**
 * 当前主区显示的学习会话上下文；不在学习区对话里返回 null。
 * 切换会话时 DOM 里可能同时挂着多个 `[data-conversation-content]`（旧会话保活/隐藏），
 * 不能只取第一个：优先取正在显示 hero 的学习会话根节点，其次取任意 hero 根，最后才是第一个。
 */
function studyAreaReadContext(selectedId = '') {
  const roots = Array.from(document.querySelectorAll('[data-conversation-content][data-conversation-session]'));
  if (!roots.length) return null;
  const isLearningId = (value) => typeof loopIsLearningId === 'function' && loopIsLearningId(value);
  const phaseOf = (el) => el.getAttribute('data-content-phase') || '';
  const sessionOf = (el) => el.getAttribute('data-conversation-session') || '';
  const root = selectedId
    ? roots.find(el => sessionOf(el) === selectedId && el.getClientRects().length > 0)
    : roots.find(el => el.getClientRects().length > 0 && phaseOf(el) === 'hero' && isLearningId(sessionOf(el)))
      || roots.find(el => el.getClientRects().length > 0);
  if (!root) return null;
  const sessionId = sessionOf(root);
  const phase = phaseOf(root);
  const inStudy = document.documentElement.dataset.loopSidebar === 'study' || (loopStudyMode && loopStudyMode.active === true);
  const isLearning = isLearningId(sessionId);
  return { root, sessionId, phase, inStudy, isLearning, hero: phase === 'hero' };
}

/** 这条 hero 是否是学习区的空白对话（学习会话，或学习区模式下的学习会话）。 */
function studyAreaHeroContext(selectedId) {
  const info = studyAreaReadContext(selectedId);
  if (!info || !info.hero || !info.sessionId) return null;
  if (!info.isLearning) return null;
  return info;
}

function studyAreaIsWorkspaceChip(button) {
  if (!button || button.tagName !== 'BUTTON') return false;
  if (button.hasAttribute('data-loop-area-chip')) return true;
  const aria = button.getAttribute('aria-label') || '';
  if (aria === STUDY_AREA_LABEL) return true;
  return /工作区|workspace/i.test(aria) && button.getAttribute('aria-haspopup') === 'menu';
}

function studyAreaSelectedName() {
  return typeof loopCurrentAreaTitle === 'function' ? loopCurrentAreaTitle() : '';
}

/** 学习区情况下，chip 显示当前学习区名；没有选中目录时才显示「选择学习区」。 */
function studyAreaChipLabel() {
  return studyAreaSelectedName() || loopT('area.picker.label');
}

function studyAreaComposerPlaceholder() {
  const name = studyAreaSelectedName();
  return name ? loopT('area.picker.inArea', { name }) : loopT('area.picker.placeholder');
}

/** 把学习区空白 hero 的工作区芯片改写成当前学习区名（或未选择时的「选择学习区」）；其他芯片一律不碰。 */
function studyAreaRelabelChips(active, root) {
  // 只改写当前这个学习区 hero 根里的芯片；多会话保活时别去动隐藏的旧对话根。
  const chips = active && root
    ? Array.from(root.querySelectorAll('button[aria-haspopup="menu"]'))
    : Array.from(document.querySelectorAll('[data-conversation-content] button[aria-haspopup="menu"]'));
  const wanted = studyAreaChipLabel();
  for (const chip of chips) {
    if (active) {
      if (!studyAreaIsWorkspaceChip(chip)) continue;
      const aria = chip.getAttribute('aria-label') || '';
      if (!chip.hasAttribute('data-loop-area-chip')) {
        chip.setAttribute('data-loop-area-chip', '');
        if (chip.dataset.loopAreaOrigAria === undefined) chip.dataset.loopAreaOrigAria = aria;
      }
      if (aria !== wanted) {
        chip.setAttribute('aria-label', wanted);
      }
      const label = chip.querySelector('[class*="workspaceLabel"]');
      if (label && label.textContent !== wanted) {
        if (label.dataset.loopAreaOrig === undefined) label.dataset.loopAreaOrig = label.textContent || '';
        label.textContent = wanted;
      }
    } else if (chip.dataset.loopAreaOrigAria !== undefined) {
      // 离开学习区空白对话后恢复宿主原文案（一般是回归宿主自己的重渲染，这里只兜底）。
      chip.setAttribute('aria-label', chip.dataset.loopAreaOrigAria);
      delete chip.dataset.loopAreaOrigAria;
      delete chip.dataset.loopAreaChip;
      const label = chip.querySelector('[class*="workspaceLabel"]');
      if (label && label.dataset.loopAreaOrig !== undefined) {
        label.textContent = label.dataset.loopAreaOrig;
        delete label.dataset.loopAreaOrig;
      }
    }
  }
}

/**
 * 学习区空白 hero 的输入框还是宿主的「先选工作区」惰性占位：编辑区 aria-label 与
 * data-placeholder、以及占位文案都写着「选择一个工作区开始」。这里只改这两处文案，
 * 让整屏说法一致（芯片「选择学习区」+ 占位「选择一个学习区开始」）；布局与行为不动。
 */
function studyAreaRelabelComposer(active, root) {
  const wantedLabel = studyAreaChipLabel();
  const wantedPlaceholder = studyAreaComposerPlaceholder();
  const holders = active && root
    ? Array.from(root.querySelectorAll('[data-composer-placeholder]'))
    : Array.from(document.querySelectorAll('[data-composer-placeholder][data-loop-area-orig-text]'));
  for (const holder of holders) {
    if (active) {
      if (holder.dataset.loopAreaOrigText === undefined) holder.dataset.loopAreaOrigText = holder.textContent || '';
      if (holder.textContent !== wantedPlaceholder) holder.textContent = wantedPlaceholder;
    } else if (holder.dataset.loopAreaOrigText !== undefined) {
      holder.textContent = holder.dataset.loopAreaOrigText;
      delete holder.dataset.loopAreaOrigText;
    }
  }
  const editors = active && root
    ? Array.from(root.querySelectorAll('[role="textbox"][aria-label]'))
    : Array.from(document.querySelectorAll('[role="textbox"][data-loop-area-orig-aria], [role="textbox"][data-loop-area-orig-placeholder]'));
  for (const editor of editors) {
    if (active) {
      const aria = editor.getAttribute('aria-label') || '';
      if (!/工作区|workspace/i.test(aria) && editor.dataset.loopAreaOrigAria === undefined) continue;
      if (editor.dataset.loopAreaOrigAria === undefined) editor.dataset.loopAreaOrigAria = aria;
      if (aria !== wantedLabel) editor.setAttribute('aria-label', wantedLabel);
      const placeholder = editor.getAttribute('data-placeholder');
      if (placeholder !== null) {
        if (editor.dataset.loopAreaOrigPlaceholder === undefined) editor.dataset.loopAreaOrigPlaceholder = placeholder;
        if (placeholder !== wantedPlaceholder) editor.setAttribute('data-placeholder', wantedPlaceholder);
      }
    } else {
      if (editor.dataset.loopAreaOrigAria !== undefined) {
        editor.setAttribute('aria-label', editor.dataset.loopAreaOrigAria);
        delete editor.dataset.loopAreaOrigAria;
      }
      if (editor.dataset.loopAreaOrigPlaceholder !== undefined) {
        editor.setAttribute('data-placeholder', editor.dataset.loopAreaOrigPlaceholder);
        delete editor.dataset.loopAreaOrigPlaceholder;
      }
    }
  }
}

/** 轻提示：学习区操作失败时告诉用户原因，不打断。 */
function studyAreaToast(text) {
  try {
    let el = document.getElementById('loop-area-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'loop-area-toast';
      el.className = 'loop-area-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('is-shown');
    clearTimeout(el._loopAreaTimer);
    el._loopAreaTimer = setTimeout(() => { try { el.classList.remove('is-shown'); } catch { /* removed */ } }, 4600);
  } catch { /* ignore */ }
}

/**
 * 从系统文件夹选择器添加一个学习区目录并切过去（侧栏学习区面板 footer / header 的「＋」共用）。
 * 只登记在本插件自己的学习区登记表里，不碰宿主工作区。返回规范化后的目录；取消或失败返回空串。
 */
async function studyAreaAddFromPicker(ctx) {
  const pick = studyAreaDirectoryPicker(ctx);
  if (!pick) { studyAreaToast(loopT('area.pickUnavailable')); return ''; }
  let picked = null;
  try { picked = await pick(); } catch (error) {
    if (!studyAreaIsCancel(error)) studyAreaToast(loopT('area.picker.openFailed', { error: errorText(error) }));
    return '';
  }
  if (!picked) return '';
  try {
    const data = await loopCall('area', { op: 'area-dir-add', dir: picked });
    const dir = data && typeof data.dir === 'string' && data.dir ? data.dir : picked;
    if (data && Array.isArray(data.dirs) && typeof loopRememberAreas === 'function') loopRememberAreas(data.dirs);
    if (typeof loopSetActiveArea === 'function') loopSetActiveArea(dir);
    const label = data && typeof data.name === 'string' && data.name ? data.name : (typeof loopAreaPathName === 'function' ? loopAreaPathName(dir) : dir);
    studyAreaToast(loopT('area.picker.added', { name: label }));
    return dir;
  } catch (error) {
    studyAreaToast(loopT('area.picker.addFailed', { error: errorText(error) }));
    return '';
  }
}

/** 关闭并移除学习区菜单。 */
let loopAreaMenuEl = null;
let loopAreaMenuCleanup = null;
function studyAreaCloseMenu() {
  const menu = loopAreaMenuEl;
  loopAreaMenuEl = null;
  loopAreaMenuCleanup?.();
  loopAreaMenuCleanup = null;
  if (!menu) return;
  try {
    if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) menu.hidePopover();
  } catch { /* ignore */ }
  try { menu.remove(); } catch { /* ignore */ }
}

/** 线描图标（16px 级）：文件夹、搜索、加号、对勾。 */
function studyAreaIcon(name, size) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const paths = {
    folder: ['M3.6 7.4c0-1 .8-1.8 1.8-1.8h3.3c.5 0 1 .2 1.3.6l1.1 1.4h6.5c1 0 1.8.8 1.8 1.8v7.2c0 1-.8 1.8-1.8 1.8H5.4c-1 0-1.8-.8-1.8-1.8z'],
    search: ['M10.8 4.6a6.2 6.2 0 1 1 0 12.4 6.2 6.2 0 0 1 0-12.4z', 'M19.6 19.6l-3.5-3.5'],
    check: ['M5.2 12.6l4.4 4.4L18.8 7.6'],
    plus: ['M12 5.2v13.6', 'M5.2 12h13.6'],
  };
  for (const d of paths[name] || []) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

/** 把菜单放进 top-layer（原生 Popover，自动点外部/Esc 关闭），不支持时退回 fixed。 */
function studyAreaShowMenu(anchor, menu) {
  document.body.appendChild(menu);
  loopAreaMenuEl = menu;
  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const { width, height } = menu.getBoundingClientRect();
    const margin = 12;
    const gap = 4;
    const left = Math.max(margin, Math.min(rect.left, vw - width - margin));
    const below = rect.bottom + gap;
    const above = rect.top - height - gap;
    const preferred = below + height > vh - margin && above >= margin ? above : below;
    const top = Math.max(margin, Math.min(preferred, vh - height - margin));
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  };
  try {
    if (typeof menu.showPopover === 'function') { if (!menu.matches(':popover-open')) menu.showPopover(); }
    else menu.style.display = 'flex';
  } catch { menu.style.display = 'flex'; }
  place();
  const reposition = () => { if (menu.isConnected) place(); };
  const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
  sizeObserver?.observe(menu);
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  loopAreaMenuCleanup = () => {
    sizeObserver?.disconnect();
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
  };
  menu.addEventListener('toggle', event => {
    if (event.newState === 'closed' && loopAreaMenuEl === menu) studyAreaCloseMenu();
  });
  if (typeof menu.addEventListener === 'function') {
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); studyAreaCloseMenu(); try { anchor.focus(); } catch { /* ignore */ } return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
      const items = Array.from(menu.querySelectorAll('[role="menuitemradio"]')).filter((el) => !el.disabled);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      let next = 0;
      if (event.key === 'ArrowDown') next = (index + 1) % items.length;
      else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
      else if (event.key === 'End') next = items.length - 1;
      event.preventDefault(); event.stopPropagation();
      try { items[next].focus({ preventScroll: true }); } catch { items[next].focus(); }
    });
  }
  const first = menu.querySelector('[role="menuitemradio"]');
  if (first) { try { first.focus({ preventScroll: true }); } catch { /* ignore */ } }
}

/* ------------------------------------------------------------------ */
/* 宿主服务（ctx.get / ctx[name] 都试；拿不到返回 undefined）           */
/* ------------------------------------------------------------------ */

function studyAreaService(ctx, name) {
  try { if (ctx && typeof ctx.get === 'function') { const value = ctx.get(name); if (value) return value; } } catch { /* ignore */ }
  try { return ctx ? ctx[name] : undefined; } catch { return undefined; }
}

/** 系统目录选择器：优先 Desktop 的目录选择桥，否则用宿主 uiWorkspace.pickDirectory。没有可用选择器返回 null。 */
function studyAreaDirectoryPicker(ctx) {
  const type = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  try {
    const bridge = typeof globalThis !== 'undefined' ? globalThis.__DSH_DIRECTORY_PICKER__ : null;
    if (bridge && typeof bridge.pick === 'function') return () => Promise.resolve(bridge.pick()).then(type);
  } catch { /* fallthrough */ }
  const service = studyAreaService(ctx, 'uiWorkspace');
  if (service && typeof service.pickDirectory === 'function') return () => Promise.resolve(service.pickDirectory()).then(type);
  return null;
}

function studyAreaIsCancel(error) {
  const text = `${error && (error.code || error.name || '')} ${error && error.message ? error.message : error}`;
  return /cancel|取消|abort|dismiss/i.test(text);
}

function studyAreaOpenSession(ctx, sessionId) {
  try {
    const api = studyAreaService(ctx, 'uiWorkspace');
    if (api && typeof api.openSession === 'function') { api.openSession(sessionId); return true; }
  } catch { /* fallthrough */ }
  try { if (typeof openSession === 'function') return openSession(sessionId); } catch { /* ignore */ }
  return false;
}

function studyAreaSessionKnown(ctx, sessionId) {
  try {
    const sessions = studyAreaService(ctx, 'sessions');
    const list = sessions && sessions.list;
    const snap = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
    return !!(snap && snap.byId && snap.byId[sessionId]);
  } catch { return false; }
}

/** 等服务端新建的会话出现在客户端会话列表里（必要时请宿主刷新列表），再让宿主打开它。 */
async function studyAreaBringSession(ctx, sessionId) {
  const sessions = studyAreaService(ctx, 'sessions');
  const refresh = sessions && typeof sessions.refresh === 'function' ? sessions.refresh.bind(sessions) : null;
  const deadline = Date.now() + 8000;
  let lastRefresh = 0;
  for (;;) {
    if (studyAreaSessionKnown(ctx, sessionId)) break;
    if (Date.now() >= deadline) throw new Error(loopT('area.session.missing'));
    if (refresh && Date.now() - lastRefresh >= 600) {
      lastRefresh = Date.now();
      try { await refresh(); } catch { /* 下一轮再试 */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  if (!studyAreaOpenSession(ctx, sessionId)) throw new Error(loopT('area.session.openFailed'));
}

/** 归档会话；用户归档当前学习对话后，回到学习看板。清理空草稿时不导航。 */
async function studyAreaArchiveSession(ctx, sessionId, { returnToStudy = false } = {}) {
  const wasSelected = returnToStudy && studyAreaSelectedSessionId(ctx) === sessionId;
  try {
    const api = studyAreaService(ctx, 'uiWorkspace');
    if (typeof api?.archiveSession !== 'function') return;
    await api.archiveSession(sessionId, { stopActivity: false });
    if (wasSelected && loopStudyMode.active && !studyAreaSelectedSessionId(ctx) && loopReadPanelId(ctx) === null) {
      loopSelectPanel(ctx, LOOP_STUDY_MAIN_ID);
    }
  } catch (error) {
    if (returnToStudy) studyAreaToast(loopT('area.session.archiveFailed', { error: errorText(error) }));
  }
}

function studyAreaSelectedSessionId(ctx) {
  try {
    const ui = studyAreaService(ctx, 'uiWorkspace');
    const snap = ui && ui.selection ? ui.selection.getSnapshot() : null;
    return snap && typeof snap.sessionId === 'string' ? snap.sessionId : '';
  } catch { return ''; }
}

/**
 * 这个学习区里还没开聊的空白学习对话（宿主会话行上的 blank 标记；没有该字段时退回占位标题判断）。
 * 当前选中的排最前，其次按更新时间从新到旧。
 */
function studyAreaFindBlankSessions(ctx, areaDir) {
  try {
    const sessions = studyAreaService(ctx, 'sessions');
    const list = sessions && sessions.list;
    const snap = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
    if (!snap || !Array.isArray(snap.ids) || !snap.byId) return [];
    const selectedId = studyAreaSelectedSessionId(ctx);
    const want = areaDir && typeof loopNormalizePath === 'function' ? loopNormalizePath(areaDir) : '';
    const blanks = [];
    for (const id of snap.ids) {
      const row = snap.byId[id];
      // A sidebar blank can hold an unsent native draft, including attachments.
      if (!row || row.parentId || id.startsWith('deepstudy-desk-')) continue;
      const isStudy = typeof loopIsLearningId === 'function' ? loopIsLearningId(id) : String(id || '').indexOf('deepstudy-') === 0;
      if (!isStudy) continue;
      const title = String(row.displayTitle || row.title || '').trim();
      const isBlank = typeof row.blank === 'boolean' ? row.blank : title === '新的学习对话';
      if (!isBlank) continue;
      if (want && row.cwd && typeof loopNormalizePath === 'function' && loopNormalizePath(row.cwd) !== want) continue;
      blanks.push({ id, selected: id === selectedId, updatedAt: Number(row.updatedAt) || 0 });
    }
    blanks.sort((a, b) => Number(b.selected) - Number(a.selected) || b.updatedAt - a.updatedAt);
    return blanks.map(entry => entry.id);
  } catch { return []; }
}

/**
 * 当前选中的会话本身是不是「这个学习区里还没开聊的空白学习对话」。
 * 只认当前正打开的这一条（确实在宿主里活着）；不要去 openSession 旧列表里的空白占位——
 * 那些可能是很早以前遗留/已归档的临时空白，宿主打不开它时会退回到一个没有工作区的通用新草稿（变成工作区新对话）。
 */
function studyAreaSelectedIsBlank(ctx, areaDir) {
  try {
    const selectedId = studyAreaSelectedSessionId(ctx);
    if (!selectedId) return false;
    const isStudy = typeof loopIsLearningId === 'function' ? loopIsLearningId(selectedId) : String(selectedId || '').indexOf('deepstudy-') === 0;
    if (!isStudy) return false;
    const sessions = studyAreaService(ctx, 'sessions');
    const snap = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function' ? sessions.list.getSnapshot() : null;
    const row = snap && snap.byId ? snap.byId[selectedId] : null;
    if (!row || row.parentId) return false;
    const title = String(row.displayTitle || row.title || '').trim();
    const isBlank = typeof row.blank === 'boolean' ? row.blank : title === '新的学习对话';
    if (!isBlank) return false;
    if (areaDir && typeof loopNormalizePath === 'function') {
      if (!row.cwd) return false;
      if (loopNormalizePath(row.cwd) !== loopNormalizePath(areaDir)) return false;
    }
    return true;
  } catch { return false; }
}

/** 只保留 keepId 这一条空白学习对话，其余同学习区的空白占位收起来，免得侧栏堆一串「新的学习对话」。 */
function studyAreaArchiveOtherBlanks(ctx, areaDir, keepId) {
  let removed = 0;
  for (const id of studyAreaFindBlankSessions(ctx, areaDir)) {
    if (id === keepId) continue;
    studyAreaArchiveSession(ctx, id);
    removed += 1;
  }
  return removed;
}

/**
 * 选好学习区目录：服务端记住保存位置并改标题（不自动发消息）。
 * 同一目录 → 在线会话原地唤醒（sessionId 不变）；换了目录 / 会话不在内存 → 新会话（已打开），旧空白会话收起。
 */
async function studyAreaChooseDir(ctx, sessionId, dir) {
  const data = await loopCall('area', { op: 'area-choose', sessionId, dir });
  const nextId = data && data.sessionId ? String(data.sessionId) : '';
  if (!nextId) throw new Error(loopT('area.session.notReturned'));
  if (typeof loopSetActiveArea === 'function') loopSetActiveArea(data.dir || dir);
  if (nextId !== sessionId) {
    await studyAreaBringSession(ctx, nextId);
    studyAreaArchiveSession(ctx, sessionId);
  }
  // 选定学习区后，把同一学习区里其它还没开聊的空白占位也收起来（只留刚唤醒的这条）。
  studyAreaArchiveOtherBlanks(ctx, data.dir || dir, nextId);
  return data;
}

/* ------------------------------------------------------------------ */
/* 选择学习区目录菜单                                                  */
/* ------------------------------------------------------------------ */

/** 打开学习区目录菜单：仿宿主「搜索工作区」的文件夹选择器（搜索 / 目录行 / 当前 ✓ / 添加文件夹）。 */
function studyAreaOpenMenu(anchor, sessionId, ctx) {
  studyAreaCloseMenu();
  const menu = document.createElement('div');
  menu.className = 'loop-area-menu';
  menu.setAttribute('popover', 'auto');
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', loopT('area.picker.menuAria'));

  const search = document.createElement('label');
  search.className = 'loop-area-search';
  const searchIcon = document.createElement('span');
  searchIcon.className = 'loop-area-search-icon';
  searchIcon.appendChild(studyAreaIcon('search', 16));
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'loop-area-search-input';
  input.placeholder = loopT('area.picker.search');
  input.setAttribute('aria-label', loopT('area.picker.search'));
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');
  search.appendChild(searchIcon);
  search.appendChild(input);

  const list = document.createElement('div');
  list.className = 'loop-area-list';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', loopT('area.picker.listAria'));

  const foot = document.createElement('div');
  foot.className = 'loop-area-foot';
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'loop-area-add';
  add.appendChild(studyAreaIcon('plus', 14));
  const addLabel = document.createElement('span');
  addLabel.textContent = loopT('area.picker.add');
  add.appendChild(addLabel);
  foot.appendChild(add);

  menu.appendChild(search);
  menu.appendChild(list);
  menu.appendChild(foot);
  studyAreaShowMenu(anchor, menu);

  let cancelled = false;
  let dirs = [];
  let loaded = false;
  let busy = false;
  let query = '';

  const showStatus = (text, extra) => {
    const status = document.createElement('div');
    status.className = 'loop-area-status' + (extra ? ' ' + extra : '');
    status.setAttribute('role', 'status');
    status.textContent = text;
    list.appendChild(status);
  };
  const clearError = () => { const box = menu.querySelector('.loop-area-error'); if (box) box.remove(); };
  const fail = (text) => {
    clearError();
    const box = document.createElement('div');
    box.className = 'loop-area-error';
    box.setAttribute('role', 'alert');
    box.textContent = text;
    menu.insertBefore(box, foot);
  };
  const reflectBusy = () => {
    add.disabled = busy;
    for (const el of Array.from(list.querySelectorAll('.loop-area-item'))) el.disabled = busy || el.dataset.missing === '1';
  };
  const setBusy = (value) => { busy = value; reflectBusy(); };

  const renderList = () => {
    if (cancelled) return;
    list.textContent = '';
    if (!loaded) { showStatus(loopT('area.picker.loading')); return; }
    const needle = query.trim().toLowerCase();
    const visible = dirs.filter((dir) => !needle
      || String(dir.name || '').toLowerCase().includes(needle)
      || String(dir.path || '').toLowerCase().includes(needle));
    if (!visible.length) {
      showStatus(needle ? loopT('area.picker.emptySearch') : loopT('area.picker.empty'), 'is-empty');
      return;
    }
    for (const dir of visible) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'loop-area-item' + (dir.current ? ' is-current' : '');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', dir.current ? 'true' : 'false');
      item.dataset.dir = dir.path;
      item.title = dir.path;
      if (!dir.exists) item.dataset.missing = '1';
      const icon = document.createElement('span');
      icon.className = 'loop-area-item-icon';
      icon.appendChild(studyAreaIcon('folder', 14));
      const text = document.createElement('span');
      text.className = 'loop-area-item-text';
      const label = document.createElement('span');
      label.className = 'loop-area-item-label';
      label.textContent = dir.name || dir.path;
      text.appendChild(label);
      if (!dir.exists) {
        const sub = document.createElement('span');
        sub.className = 'loop-area-item-path';
        sub.textContent = loopT('area.picker.pathMissing');
        text.appendChild(sub);
      }
      item.appendChild(icon);
      item.appendChild(text);
      if (dir.current) {
        const check = document.createElement('span');
        check.className = 'loop-area-check';
        check.appendChild(studyAreaIcon('check', 16));
        item.appendChild(check);
      }
      if (!dir.exists && !dir.canCreate) item.disabled = true;
      item.addEventListener('click', () => { void choose(dir); });
      list.appendChild(item);
    }
    reflectBusy();
  };

  /** 选定一个学习区目录：服务端记住保存位置并改标题（不自动发消息）；成功后关闭菜单。 */
  const choose = async (dir) => {
    if (busy || cancelled) return;
    clearError();
    setBusy(true);
    const active = Array.from(list.querySelectorAll('.loop-area-item')).find((el) => el.dataset.dir === dir.path);
    if (active) { active.classList.add('is-busy'); active.setAttribute('aria-busy', 'true'); }
    try {
      await studyAreaChooseDir(ctx, sessionId, dir.path);
      cancelled = true;
      studyAreaCloseMenu();
    } catch (error) {
      if (cancelled || loopAreaMenuEl !== menu) { studyAreaToast(loopT('area.picker.selectFailed', { error: errorText(error) })); return; }
      setBusy(false);
      if (active) { active.classList.remove('is-busy'); active.removeAttribute('aria-busy'); }
      fail(loopT('area.picker.selectThisFailed', { error: errorText(error) }));
    }
  };

  /** 添加学习区目录：走系统文件夹选择器，选定后登记并绑定到当前学习对话。 */
  const addDirectory = async () => {
    if (busy || !loaded) return;
    const pick = studyAreaDirectoryPicker(ctx);
    if (!pick) { fail(loopT('area.picker.noPicker')); return; }
    clearError();
    setBusy(true);
    let picked = null;
    try { picked = await pick(); } catch (error) {
      if (cancelled || loopAreaMenuEl !== menu) return;
      setBusy(false);
      if (!studyAreaIsCancel(error)) fail(loopT('area.picker.openFailed', { error: errorText(error) }));
      return;
    }
    if (cancelled || loopAreaMenuEl !== menu) return;
    if (!picked) { setBusy(false); return; }
    try {
      const data = await loopCall('area', { op: 'area-dir-add', dir: picked });
      if (cancelled || loopAreaMenuEl !== menu) return;
      dirs = data && Array.isArray(data.dirs) ? data.dirs : dirs;
      if (typeof loopRememberAreas === 'function') loopRememberAreas(dirs);
      loaded = true;
      renderList();
      // 服务端返回的是规范化后的目录（宿主工作区会做 realpath）：直接用它，别再拿原始选择结果去比对。
      const saved = data && typeof data.dir === 'string' && data.dir ? data.dir : picked;
      await studyAreaChooseDir(ctx, sessionId, saved);
      cancelled = true;
      studyAreaCloseMenu();
    } catch (error) {
      if (cancelled || loopAreaMenuEl !== menu) { studyAreaToast(loopT('area.picker.selectFailed', { error: errorText(error) })); return; }
      setBusy(false);
      fail(loopT('area.picker.addThisFailed', { error: errorText(error) }));
    }
  };
  add.addEventListener('click', () => { void addDirectory(); });
  input.addEventListener('input', () => { query = input.value || ''; renderList(); });

  menu.addEventListener('toggle', (event) => { if (event && event.newState === 'closed') cancelled = true; });

  loopCall('area', { op: 'area-dirs', sessionId }).then((data) => {
    if (cancelled || loopAreaMenuEl !== menu) return;
    dirs = data && Array.isArray(data.dirs) ? data.dirs : [];
    loaded = true;
    renderList();
    if (document.activeElement !== input) { try { input.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }).catch((error) => {
    if (cancelled || loopAreaMenuEl !== menu) return;
    loaded = true;
    list.textContent = '';
    showStatus(loopT('area.picker.readFailed', { error: errorText(error) }), 'is-error');
  });
}

/**
 * 学习区里点「新建会话」：不回落到宿主工作区。
 * 已经正停在这个学习区的一条空白学习对话里就不重复建；否则一律通过 area-new 新建一条正的空白学习对话，
 * 再把同区里遗留的旧空白占位收起来——不去打开旧列表里的空白会话（旧临时空白可能已失效，打开会让宿主退回通用新草稿）。
 */
let loopAreaCreating = false;
async function studyAreaCreateNew(ctx) {
  if (loopAreaCreating) return;
  loopAreaCreating = true;
  try {
    const defaultArea = loopKnownAreas().find(area => area.isDefault)?.path || '';
    if (defaultArea && studyAreaSelectedIsBlank(ctx, defaultArea)) return;
    const data = await loopCall('area', { op: 'area-new', timezone: learnerTimeZone() });
    const sessionId = data && data.sessionId ? String(data.sessionId) : '';
    if (!sessionId) throw new Error(loopT('area.session.notReturnedNew'));
    if (data.dir) loopSetActiveArea(data.dir);
    await studyAreaBringSession(ctx, sessionId);
    if (data.dir) studyAreaArchiveOtherBlanks(ctx, data.dir, sessionId);
  } catch (error) {
    studyAreaToast(loopT('area.session.createFailed', { error: errorText(error) }));
  } finally { loopAreaCreating = false; }
}

function studyAreaNewShortcut() {
  return /Mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta+N' : 'Control+N';
}

function studyAreaNewSessionButton(button) {
  if (!button || button.tagName !== 'BUTTON') return false;
  if (button.closest('[role="menu"], [role="menuitem"], [role="dialog"]')) return false;
  const aria = (button.getAttribute('aria-label') || '').trim();
  return aria === '新建会话' || aria === '新会话' || aria === 'New session' || aria === 'New chat';
}

/**
 * 给宿主 ConversationContent 的 chipTitle 推导补一层**只读、内存态**的学习区目录适配。
 *
 * 宿主源码：hero 且 chipTitle === undefined 时 inert=true，InputBar 随之 workspaceTrigger=true，
 * DraftEditor 收到 editor=null，Lexical 完全不绑定——只改 DOM 的 contenteditable 会得到假输入框。
 * 学习会话不属于宿主工作区，因此这里只包装 WorkspaceSnapshot.items.find：
 *   - 真工作区命中、数组枚举、map、长度和宿主工作区列表全部保持原样；
 *   - 只有宿主按 sessionIds.includes(sessionId) 查「这条学习会话属于谁」且没命中时，
 *     才返回一条按该会话 cwd 生成的临时视图，让 chipTitle 有值、输入框真正解锁。
 * 不写 workspaceRegistry、不调 workspaces.create，也不往 items 数组里添加可枚举的工作区。
 */
function installStudyAreaWorkspaceTitles(ctx) {
  const workspaces = studyAreaService(ctx, 'workspaces');
  const list = workspaces && workspaces.list;
  if (!list || typeof list.getSnapshot !== 'function') return null;
  const originalGetSnapshot = list.getSnapshot;
  const readSnapshot = originalGetSnapshot.bind(list);
  const cache = new WeakMap();
  const virtualFor = (sessionId) => {
    let cwd = '';
    try {
      const sessions = studyAreaService(ctx, 'sessions');
      const snap = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function' ? sessions.list.getSnapshot() : null;
      cwd = snap && snap.byId && snap.byId[sessionId] && typeof snap.byId[sessionId].cwd === 'string' ? snap.byId[sessionId].cwd : '';
    } catch { /* 退回当前学习区 */ }
    if (!cwd && typeof loopGetActiveArea === 'function') cwd = loopGetActiveArea() || '';
    const known = typeof loopKnownAreas === 'function'
      ? loopKnownAreas().find((area) => area && loopComparePath(area.path) === loopComparePath(cwd))
      : null;
    const title = known && known.name ? known.name : (typeof loopAreaPathName === 'function' ? loopAreaPathName(cwd) : '') || loopT('area.fallback');
    return {
      workspaceId: `deepstudy-study-area:${sessionId}`, path: cwd, title,
      sessionIds: [sessionId], createdAt: '', updatedAt: '',
    };
  };
  const patched = function () {
    const snapshot = readSnapshot();
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.items)) return snapshot;
    const cached = cache.get(snapshot);
    if (cached) return cached;
    const items = snapshot.items.slice();
    Object.defineProperty(items, 'find', {
      configurable: true,
      value: function (predicate, thisArg) {
        const found = Array.prototype.find.call(this, predicate, thisArg);
        if (found !== undefined) return found;
        // ConversationContent 的真实谓词是 workspace => workspace.sessionIds.includes(sessionId)。
        // probe 只捕获这一次查询的学习会话 id；其它 find 谓词不会因它意外命中。
        let requestedId = '';
        const probe = {
          workspaceId: '', path: '', title: '', createdAt: '', updatedAt: '',
          sessionIds: {
            includes: (id) => {
              if (typeof loopIsLearningId !== 'function' || !loopIsLearningId(id)) return false;
              requestedId = id;
              return true;
            },
          },
        };
        const matched = Boolean(predicate.call(thisArg, probe, this.length, this));
        return matched && requestedId ? virtualFor(requestedId) : undefined;
      },
    });
    const wrapped = { ...snapshot, items };
    cache.set(snapshot, wrapped);
    return wrapped;
  };
  try { list.getSnapshot = patched; } catch { return null; }
  if (list.getSnapshot !== patched) return null;
  return () => {
    try { if (list.getSnapshot === patched) list.getSnapshot = originalGetSnapshot; } catch { /* ignore */ }
  };
}

/** 只替换当前学习区的新对话标题，退出该页面时恢复宿主标题。 */
function studyAreaHeroHeadline() {
  const title = '探索未至之境';
  let originalNode = null;
  return root => {
    const replacement = loopT('area.heroTitle');
    if (originalNode && (!root || !root.contains(originalNode) || originalNode.nodeValue !== replacement)) {
      if (originalNode.nodeValue === replacement) originalNode.nodeValue = title;
      originalNode = null;
    }
    if (!root || originalNode) return;
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      if (node.nodeValue !== title) continue;
      originalNode = node;
      node.nodeValue = replacement;
      break;
    }
  };
}

/** 挂载学习区：DOM 芯片改写观察器 + 文档捕获阶段点击拦截。返回卸载函数。 */
function mountStudyAreas(ctx) {
  if (typeof document === 'undefined' || !ctx) return undefined;
  const offWorkspaceTitles = installStudyAreaWorkspaceTitles(ctx);
  const relabelHeadline = studyAreaHeroHeadline();
  let syncing = false;
  let scheduled = false;
  let bypassHostChip = false;
  // 宿主 WorkspaceChip 的 onClick 只是切换 pickerOpen。若它已因新建会话时序或旧状态打开，
  // 必须先借宿主自己的 onClick 把它关掉，否则学习区菜单会和「搜索工作区」菜单叠在一起。
  const closeHostPicker = (chip) => {
    if (!chip || chip.getAttribute('aria-expanded') !== 'true') return;
    bypassHostChip = true;
    try { chip.click(); } catch { /* 宿主没接住也不影响学习区菜单 */ } finally { bypassHostChip = false; }
  };

  const sync = () => {
    if (syncing) return;
    syncing = true;
    try {
      const hero = studyAreaHeroContext(studyAreaSelectedSessionId(ctx));
      studyAreaRelabelChips(!!hero, hero ? hero.root : null);
      studyAreaRelabelComposer(!!hero, hero ? hero.root : null);
      relabelHeadline(hero?.root ?? null);
      // 兜底恢复：若某次点击恰好发生在学习区标记/拦截尚未就绪时，宿主会先打开自己的工作区菜单。
      // 观察器看到可见学习区芯片处于 aria-expanded=true 时，替用户关掉宿主菜单并换成学习区菜单。
      const missed = Array.from(document.querySelectorAll('[data-conversation-content][data-content-phase="hero"] button[data-loop-area-chip][aria-expanded="true"]'))
        .find((chip) => chip.getClientRects().length > 0);
      if (missed) {
        closeHostPicker(missed);
        if (!loopAreaMenuEl) {
          const root = missed.closest('[data-conversation-content]');
          let sessionId = root ? (root.getAttribute('data-conversation-session') || '') : '';
          if (!sessionId) { const info = studyAreaReadContext(); if (info) sessionId = info.sessionId || ''; }
          if (sessionId) studyAreaOpenMenu(missed, sessionId, ctx);
        }
      }
    } finally { syncing = false; }
  };
  const scheduleSync = () => {
    if (scheduled) return;
    scheduled = true;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    raf(() => { scheduled = false; sync(); });
  };

  const onActivationCapture = (event) => {
    if (bypassHostChip) return; // closeHostPicker 发出的 synthetic click 要真正到达宿主 onClick
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    // 1) 学习区空白 hero 的芯片：宿主可能在 pointerdown/mousedown 就打开工作区菜单，
    //    只在 click 拦截已经太晚；必须在指针按下阶段就拦下，click 同时保留给键盘/辅助技术激活。
    //    直接看「被点的这个芯片自己所在的对话根节点」：多会话保活时 DOM 里可能有多个
    //    [data-conversation-content]，不能再拿全局 querySelector 的第一个根去比对，否则换过会话后
    //    这里比对失败，点击就落回宿主自己的「工作区」菜单了。
    const chip = target.closest('button[aria-haspopup="menu"]');
    if (chip && studyAreaIsWorkspaceChip(chip)) {
      if (event.type !== 'click' && typeof event.button === 'number' && event.button !== 0) return;
      const chipRoot = chip.closest('[data-conversation-content]');
      const chipPhase = chipRoot ? (chipRoot.getAttribute('data-content-phase') || '') : '';
      let chipSession = chipRoot ? (chipRoot.getAttribute('data-conversation-session') || '') : '';
      if (!chipSession) {
        // 根节点上暂时没有 session 属性时，退回当前选中会话，保证随后「选学习区」能拿到 sessionId。
        try { const info = studyAreaReadContext(); if (info && info.sessionId) chipSession = info.sessionId; } catch { /* ignore */ }
        if (!chipSession) {
          try { const ui = studyAreaService(ctx, 'uiWorkspace'); const snap = ui && ui.selection ? ui.selection.getSnapshot() : null; if (snap && snap.sessionId) chipSession = snap.sessionId; } catch { /* ignore */ }
        }
      }
      const chipLearning = typeof loopIsLearningId === 'function' && loopIsLearningId(chipSession);
      // 只有学习区的 hero 才拦：芯片已被我们改写成学习区芯片，或者它在一条学习会话的空白 hero 里。
      // （普通工作区 hero 的芯片没有 data-loop-area-chip、会话 id 也不是学习会话，照旧走宿主工作区菜单。）
      const inStudyHero = Boolean(chipRoot) && (chip.hasAttribute('data-loop-area-chip') || (chipPhase === 'hero' && chipLearning));
      if (inStudyHero) {
        closeHostPicker(chip); // 旧宿主菜单若还开着，先走宿主自己的 onClick 收起它
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        // pointerdown/mousedown 只拦住宿主，不能在这里 showPopover：原生 light-dismiss 会在同一轮
        // 指针操作里把刚打开的菜单关掉。真正的学习区菜单统一在 click 阶段打开（键盘 click 也走这里）。
        if (event.type !== 'click') return;
        studyAreaOpenMenu(chip, chipSession, ctx);
        return;
      }
    }
    // 2) 学习区里宿主的新建会话按钮：只在 click 建学习对话，不在最近工作区里建。
    if (event.type === 'click' && studyAreaNewSessionButton(target.closest('button'))) {
      const inStudy = document.documentElement.dataset.loopSidebar === 'study' || (loopStudyMode && loopStudyMode.active === true);
      if (inStudy) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        void studyAreaCreateNew(ctx);
      }
    }
  };

  document.addEventListener('pointerdown', onActivationCapture, true);
  document.addEventListener('mousedown', onActivationCapture, true);
  document.addEventListener('click', onActivationCapture, true);
  const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => scheduleSync()) : null;
  if (observer) observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-loop-sidebar', 'data-content-phase', 'data-conversation-session', 'aria-label', 'data-placeholder'] });
  let offArea = null;
  try {
    if (typeof loopAreaState !== 'undefined' && loopAreaState && loopAreaState.listeners) {
      loopAreaState.listeners.add(scheduleSync);
      offArea = () => { try { loopAreaState.listeners.delete(scheduleSync); } catch { /* ignore */ } };
    }
  } catch { /* no reactive area store */ }
  const onKey = event => {
    if (event.key === 'Escape') studyAreaCloseMenu();
    if (!loopStudyMode.active || event.key.toLowerCase() !== 'n' || event.altKey || event.shiftKey) return;
    const mac = studyAreaNewShortcut() === 'Meta+N';
    if (event.metaKey !== mac || event.ctrlKey === mac) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void studyAreaCreateNew(ctx);
  };
  window.addEventListener('keydown', onKey, true);
  sync();

  return () => {
    document.removeEventListener('pointerdown', onActivationCapture, true);
    document.removeEventListener('mousedown', onActivationCapture, true);
    document.removeEventListener('click', onActivationCapture, true);
    window.removeEventListener('keydown', onKey, true);
    if (offArea) offArea();
    if (observer) observer.disconnect();
    if (typeof offWorkspaceTitles === 'function') offWorkspaceTitles();
    studyAreaCloseMenu();
    studyAreaRelabelChips(false);
    studyAreaRelabelComposer(false, null);
    relabelHeadline(null);
    const toast = document.getElementById('loop-area-toast');
    if (toast) toast.remove();
  };
}
