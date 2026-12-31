/* 首条消息和后续对话共用 DSH 原生输入框。插件只管理会话选择和课节关联。 */
if (typeof LOOP_ZH !== 'undefined') {
  Object.assign(LOOP_ZH, {
    'deskChat.area': '本学习区的对话', 'deskChat.lesson': '本节对话',
    'deskChat.new': '新对话', 'deskChat.open': '打开完整会话',
    'deskChat.loading': '正在载入对话…', 'deskChat.unavailable': '请重启 DSH 以加载原生学习对话。',
    'deskChat.fallback': '这里暂时无法显示对话。请打开完整会话继续。',
    'deskChat.failed': '未能打开对话，请从学习区的会话列表重试。',
    'deskChat.retired': '当前学习预设仍依赖 DSH 已移除的组件。请更新 DeepStudy，完全退出并重新打开 DSH。',
    'deskChat.details': '查看错误详情',
  });
  Object.assign(LOOP_EN, {
    'deskChat.area': 'Chats in this study area', 'deskChat.lesson': 'Chats for this lesson',
    'deskChat.new': 'New chat', 'deskChat.open': 'Open full chat',
    'deskChat.loading': 'Loading chat…', 'deskChat.unavailable': 'Restart DSH to load native study chat.',
    'deskChat.fallback': 'This chat can’t be displayed here. Open the full chat to continue.',
    'deskChat.failed': 'Couldn’t open this chat. Try again from your study area’s chat list.',
    'deskChat.retired': 'This study preset needs components removed from DSH. Update DeepStudy, then quit and reopen DSH.',
    'deskChat.details': 'Show error details',
  });
}

function deskChatArea(path) {
  if (typeof path !== 'string' || !path) return '';
  // 盘符、UNC 路径允许两种分隔符；不能把 Linux 上的两个同名异大小写目录合并。
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return loopComparePath(path);
  return path.replace(/\/+$/, '') || '/';
}

const deskChatVolatile = new Map();
function deskChatLinks(area) {
  const key = 'deepstudy.desk.chats.v1:' + deskChatArea(area);
  let rows;
  try { rows = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* 私密浏览或旧索引损坏 */ }
  rows = deskChatVolatile.get(key) || rows;
  return { key, rows: Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && loopIsLearningId(row.id)
    && row.scope?.nodeId && row.scope.subjectSlug && deskChatArea(row.scope.area) === deskChatArea(area)) : [] };
}

function deskRememberSession(scope, id) {
  if (!scope?.area || !scope.subjectSlug || !scope.nodeId || typeof id !== 'string' || !loopIsLearningId(id)) return;
  const { area, subjectSlug, nodeId, subject, title } = scope;
  const { key, rows } = deskChatLinks(area);
  const next = [{ id, scope: { area, subjectSlug, nodeId, subject, title } }, ...rows.filter(row => row.id !== id)].slice(0, 500);
  try { localStorage.setItem(key, JSON.stringify(next)); deskChatVolatile.delete(key); }
  catch { deskChatVolatile.set(key, next); }
}

function deskScopeForSession(area, id) {
  if (!area || !id) return null;
  return deskChatLinks(area).rows.find(row => row.id === id)?.scope || null;
}

// 迟到的 ready 不能重新挂上已释放的引用；卸载不停止宿主中正在运行的回合。
function deskChatHold(sessions, id, publish) {
  let reference;
  try { reference = sessions.retain(id, { source: 'deepstudyDesk', facets: { conversation: true } }); }
  catch { publish(null); return; }
  let live = true;
  function release() {
    if (!live) return;
    live = false;
    try { reference?.release(); } catch { /* 宿主可能已卸载 */ }
  }
  Promise.resolve(reference?.ready).then(() => {
    if (live) publish(reference || null);
  }, () => {
    if (live) { release(); publish(null); }
  });
  return release;
}

function deskChatStatus(key) {
  return h('p', { className: 'loop-desk-chat-status', role: 'status' }, loopT(key));
}

// 首问回执可能先于列表到达；发送失败时宿主也可能已创建了空白会话。
// 仅本次回执可以使用这些例外，不能通过历史索引恢复旧空白占位。
function deskChatReceipt(ctx, sessions, id, scope) {
  try {
    const archived = loopService(ctx, 'workspaces')?.list?.getSnapshot()?.archivedSessionIds;
    if (archived?.includes(id)) return null;
    const row = sessions?.list?.getSnapshot()?.byId?.[id];
    if (row && (!row.blank || row.parentId || deskChatArea(row.cwd) !== deskChatArea(scope.area))) return null;
    return { id, title: scope.title || loopT('deskChat.lesson'), pending: !row };
  } catch { return null; }
}

class DeskChatBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? deskChatStatus('deskChat.fallback') : this.props.children; }
}

function DeskChatEmbed({ sessions, id, hostKit }) {
  const [held, setHeld] = useState(undefined);
  useEffect(() => deskChatHold(sessions, id, setHeld), [sessions, id]);
  if (held === undefined) return deskChatStatus('deskChat.loading');
  if (!held) return deskChatStatus('deskChat.fallback');
  const content = hostKit.renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false });
  if (!content) return deskChatStatus('deskChat.fallback');
  return h('div', { className: 'loop-desk-chat-native' }, h(hostKit.SessionProvider, { session: held }, content));
}

// DSH owns draft text and attachments. Keep only IDs and creation state here.
const deskChatDrafts = new Map();
const deskChatListeners = new Set();
function deskChatSubscribe(listener) {
  deskChatListeners.add(listener);
  return () => deskChatListeners.delete(listener);
}
function deskChatDispose() {
  deskChatListeners.clear(); deskChatDrafts.clear(); deskChatVolatile.clear();
}
function deskChatUpdate(key, draft) {
  deskChatDrafts.set(key, draft);
  for (const listener of deskChatListeners) listener();
}

async function deskPrepareBlank(key, scope, parentId) {
  if (deskChatDrafts.get(key)?.request || !scope.area?.trim()) return;
  const request = {};
  deskChatUpdate(key, { request, id:'' });
  const { area, subjectSlug, nodeId, subject, title } = scope;
  try {
    const result = await loopCall('area', {
      op:'area-new', surface:'desk', area,
      ...(subjectSlug && nodeId ? { subjectSlug, nodeId, subject:subject || subjectSlug, node:title || nodeId } : {}),
    });
    const state = deskChatDrafts.get(key);
    if (state?.request !== request) return;
    const id = result?.sessionId;
    if (typeof id !== 'string' || !id.startsWith('deepstudy-desk-') || id === parentId || deskChatArea(result.dir) !== deskChatArea(area)) {
      throw new Error(loopT('deskChat.unavailable'));
    }
    if (subjectSlug && nodeId) deskRememberSession(scope,id);
    // Selecting history during creation must not be undone by a late response.
    deskChatUpdate(key,{id:state.id || id, receipt:id});
  } catch (failure) {
    const state = deskChatDrafts.get(key);
    if (state?.request === request) deskChatUpdate(key,{id:state.id,error:errorText(failure)});
  }
}

function StudyDeskChat({ ctx, hostKit, scope, onOpenSession, onSessionChange, starter, sessionId, resumeId, compact = false }) {
  const { ready, items } = useLoopSidebarState(ctx);
  const sessions = loopService(ctx, 'sessions');
  const area = deskChatArea(scope?.area);
  const here = items.filter(item => area && deskChatArea(item.cwd) === area && (!compact || item.id !== sessionId));
  const [choice, setChoice] = useState(null);
  const [failed, setFailed] = useState('');
  const [late, setLate] = useState('');
  const key = JSON.stringify([area, scope?.subjectSlug, scope?.nodeId, sessionId]);
  const draft = React.useSyncExternalStore(deskChatSubscribe, () => compact ? deskChatDrafts.get(key) : undefined);
  const open = async id => {
    setFailed('');
    try { if (!onOpenSession || await onOpenSession(id) === false) setFailed(id); }
    catch { setFailed(id); }
  };

  // 选择了课节则只接受该课节的绑定。无课节时右栏可继续同一学习区的其他对话。
  const byId = new Map(here.map(item => [item.id, item]));
  const lesson = area && scope.subjectSlug && scope.nodeId;
  const links = lesson ? deskChatLinks(scope.area).rows.filter(row =>
    row.scope.subjectSlug === scope.subjectSlug && row.scope.nodeId === scope.nodeId) : [];
  // 缺真实节点 ID 时只处理本次首问回执，不根据课名猜测或建立长期绑定。
  const fresh = compact ? draft?.receipt : area && loopIsLearningId(sessionId) && (!lesson || links[0]?.id === sessionId) && sessionId;
  const receipt = fresh && !byId.has(fresh) && deskChatReceipt(ctx, sessions, fresh, scope);
  if (receipt) byId.set(fresh, receipt);
  const rows = lesson ? links.map(row => byId.get(row.id)).filter(Boolean)
    : compact ? [...byId.values()] : byId.has(sessionId) ? [byId.get(sessionId)] : [];
  // An empty selection means the learner explicitly chose a new question, not
  // that the most recent thread should take over after a trip to Notes.
  const selected = compact ? draft?.id ?? resumeId : choice?.key === key ? choice.id : resumeId ?? rows[0]?.id;
  const active = ready && rows.some(row => row.id === selected) ? selected : '';
  const canEmbed = hostKit?.SessionProvider && typeof hostKit.renderFactorySlot === 'function'
    && typeof sessions?.retain === 'function' && typeof sessions.list?.getSnapshot === 'function';
  const isBlank = compact && receipt && active === fresh;
  useEffect(() => {
    if (compact && ready && canEmbed && !active && !resumeId && !deskChatDrafts.has(key)) {
      void deskPrepareBlank(key,scope,sessionId);
    }
  }, [compact,ready,canEmbed,active,key,resumeId]);
  useEffect(() => {
    if (ready) onSessionChange?.(active);
  }, [compact, ready, active, key]);
  useEffect(() => {
    if (!receipt?.pending || fresh !== active) return;
    if (typeof sessions?.refresh === 'function') {
      try { Promise.resolve(sessions.refresh()).catch(() => {}); } catch { /* 旧宿主仍可打开完整会话 */ }
    }
    const timer = setTimeout(() => setLate(fresh), 8000);
    return () => clearTimeout(timer);
  }, [receipt?.pending, sessions, fresh, active]);

  if (compact && !area.trim()) return deskChatStatus('area.choose');
  if (!ready) return deskChatStatus('deskChat.loading');

  const choose = id => {
    if (id && !rows.some(row => row.id === id)) return;
    if (id) deskRememberSession(scope, id);
    if (!compact) setChoice({ key, id });
    else if (id || receipt || draft?.request) deskChatUpdate(key, { ...draft, id:id || fresh || '' });
    else if (canEmbed) void deskPrepareBlank(key,scope,sessionId);
    setFailed('');
  };
  const blankError = compact && !active && !draft?.request && (draft?.error || (draft?.id && loopT('deskChat.failed')));
  const retired = blankError && /(?:workflow-ptc|tool-workflow|tool-ralph)\b/.test(blankError);
  return h('div', { className: 'loop-desk-chat' },
    compact || active || rows.length ? h('div', { className: 'loop-desk-chat-tools' },
      h('select', { 'aria-label': loopT(lesson ? 'deskChat.lesson' : 'deskChat.area'), value: isBlank ? '' : active, onChange: e => choose(e.target.value) },
        compact || !active ? h('option', { value: '' }, loopT('deskChat.new')) : null,
        rows.filter(item=>!compact || item !== receipt).map(item => h('option', { key: item.id, value: item.id }, item.title + (item.updatedAt ? ' · ' + dateTimeText(item.updatedAt) : '')))),
      active && (compact || starter) ? h('button', { type: 'button', className: 'loop-desk-chat-new', disabled:Boolean(isBlank), 'aria-label': loopT('deskChat.new'), title: loopT('deskChat.new'), onClick: () => choose('') }, h(Icon, { name: 'plus', size: 17 })) : null,
      active ? h('button', { type: 'button', className: 'loop-desk-chat-open', onClick: () => open(active) }, loopT('deskChat.open')) : null) : null,
    active && failed === active ? deskChatStatus('deskChat.failed') : null,
    !active && !compact ? h('div', { className: 'loop-desk-chat-starter' },starter) :
      blankError ? h('div',{className:'loop-desk-error',role:'alert'},retired ? loopT('deskChat.retired') : blankError,' ',
        h('button',{type:'button',className:'loop-btn loop-btn-text',onClick:()=>choose('')},loopT('desk.retry')),
        retired ? h('details',null,h('summary',null,loopT('deskChat.details')),h('pre',null,blankError)) : null) :
      !active ? deskChatStatus(canEmbed ? 'deskChat.loading' : 'deskChat.unavailable') :
      !canEmbed ? deskChatStatus('deskChat.fallback') : byId.get(active)?.pending ? deskChatStatus(late === active ? 'area.session.missing' : 'deskChat.loading') :
        h(DeskChatBoundary, { key: active }, h(DeskChatEmbed, { sessions, id: active, hostKit })));
}
