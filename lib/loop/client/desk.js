// Shared study desk: board navigation and DSH session sidebar.
const DESK_KIND = 'deepstudy-desk';
const DESK_TAB = '@local/deepstudy/desk';
const DESK_CHILD = 'deepstudy.desk.sidebar.session';

// A normal project is never a learning directory. Only choose from the host’s
// registered areas; a learning conversation must not fall back to another one.
export function deskDefaultArea(dirs, chosen, active, own, learning = false) {
  const usable = dirs.filter(dir => dir?.path && (dir.exists !== false || dir.canCreate));
  if (learning) return usable.find(dir => dir.path === own)?.path || '';
  return usable.find(dir => dir.path === chosen)?.path || usable.find(dir => dir.path === active)?.path
    || usable.find(dir => dir.isDefault)?.path || usable[0]?.path || '';
}

export function deskResolveScope(area, picked, lessons) {
  if (picked?.area !== area || !picked.subjectSlug || !picked.nodeId) return { area };
  // A delayed catalogue can refresh a title, but never redirect a draft.
  return lessons?.find(item => item.subjectSlug === picked.subjectSlug && item.nodeId === picked.nodeId) || picked;
}

export function deskTabIndex(index, count, key) {
  if (!count) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowLeft') return (index + count - 1) % count;
  if (key === 'ArrowRight') return (index + 1) % count;
  return -1;
}

// Render below the retained session provider. The outer tab's own session is
// the project being worked on, not the recipient of a study question.
function DeskFixedChat({renderSlot}) {
  return renderSlot('conversation.session',{view:'chat'});
}
function DeskSessionContent({renderFactorySlot}) {
  return renderFactorySlot('conversation.content',{variant:'embedded',phase:'active',hero:false},
    {slots:{views:DeskFixedChat}});
}

// A tab may open the board before its navigation handler exists. Hand it off once,
// only after the correct learning area is mounted.
export function deskRoute(board, scope, noteId) {
  if (!scope?.area || board.reviewing) return false;
  board.pending = { area: scope.area, target: noteId ? ['notes', { kind: 'note', noteId }]
    : ['courses', { kind: 'course', view:'desk', subjectSlug: scope.subjectSlug || '', nodeId: scope.nodeId || '' }] };
  return true;
}

export function deskDeliverRoute(board, area, navigate) {
  if (!board.pending || board.pending.area !== area || !navigate || board.reviewing) return false;
  const { target } = board.pending;
  board.pending = null;
  navigate(...target);
  return true;
}

// Let the board's unsaved-note guard decide before switching the active area.
export function deskDispatchRoute(board,navigate) {
  const area = board.pending?.area;
  if (!area || !navigate) return false;
  return deskDeliverRoute(board,area,(page,intent)=>navigate(page,{...intent,area}));
}

export function deskMatchesLesson(scope,other) {
  return Boolean(scope?.nodeId && scope.area === other?.area && scope.subjectSlug === other.subjectSlug && scope.nodeId === other.nodeId);
}

function deskOpenBoard(ctx, scope, noteId) {
  if (!deskRoute(loopViewStore, scope, noteId)) return false;
  if (!loopSelectPanel(ctx, LOOP_STUDY_MAIN_ID)) { loopViewStore.pending = null; return false; }
  deskDispatchRoute(loopViewStore,loopViewStore.navigate);
  return true;
}

export function deskLessonScope(area, subject, node) {
  return { area, subjectSlug: String(subject?.slug || ''), subject: String(subject?.name || subject?.slug || ''),
    nodeId: String(node?.id ?? '').trim(), title: String(node?.title || node?.id || '') };
}

export function deskSessionDirectory(row,archived) {
  if (!row?.id?.startsWith('deepstudy-') || row.parentId || archived?.includes(row.id)) return '';
  return row.cwd || '';
}

// Keep unsubmitted first questions in this client only. Once a conversation
// exists its composer (including draft recovery) belongs to DSH.
export function deskQuestions() {
  const pending = new Map();
  return {
    read: key => pending.get(key) || '',
    write(key,text) { if (text) pending.set(key,text); else pending.delete(key); },
    sent(key,text) { if (pending.get(key)?.trim() === text) pending.delete(key); },
    clear: () => pending.clear(),
  };
}
const deskDrafts = deskQuestions();

export function deskNoteTarget(ref, areas) {
  if (!ref?.workspace || !ref.subject || !ref.node || !areas.some(dir=>dir.path===ref.workspace && dir.exists!==false)) return null;
  return {area:ref.workspace,subjectSlug:ref.subject,nodeId:ref.node};
}

export function deskLessons(book, area) {
  if (!area || book?.workspace !== area || !Array.isArray(book.subjects)) return [];
  return book.subjects.flatMap(subject => Array.isArray(subject?.nodes) && subject.slug
    ? subject.nodes.map(node => deskLessonScope(area,subject,node)).filter(scope => scope.nodeId) : []);
}

export function deskReadProgress(scroller, active, readable) {
  if (!active || !readable || !scroller?.clientHeight) return 0;
  return scroller.scrollHeight <= scroller.clientHeight + 8 ? 1 :
    (scroller.scrollTop + scroller.clientHeight) / scroller.scrollHeight;
}

export function deskContinueNode(nodes, status) {
  const done = new Set(nodes.filter(item => /已学完|已掌握/.test(status(item))).map(item => String(item.id)));
  const available = nodes.filter(item => !/已学完|已掌握/.test(status(item)) &&
    (!Array.isArray(item.prerequisites) || item.prerequisites.every(id => done.has(String(id)))));
  return available.find(item => /学习中/.test(status(item))) || available[0] || null;
}

// Selections are transient and user initiated. Never write to a note or send to a
// model from a selection action. Only the selected session may consume its text.
const deskSelections = new Map();
const deskReceivers = new Map();
function deskSubscribe(id, receive) {
  if (!id) return;
  deskReceivers.set(id, receive);
  if (deskSelections.has(id)) {
    receive(deskSelections.get(id));
    deskSelections.delete(id);
  }
  return () => { if (deskReceivers.get(id) === receive) deskReceivers.delete(id); };
}

function DeskExcerpt({ctx, sessionId, readText, clearSelection, dismiss}) {
  useLoopLocaleRevision();
  const [failed, setFailed] = useState(false);
  if (!loopIsLearningId(sessionId)) return null;
  const capture = () => {
    const selected = readText()?.trim();
    const text = selected && typeof lessonSelectionText === 'function'
      ? lessonSelectionText(selected, globalThis.getSelection?.()) : selected;
    if (!text) return;
    const seed = {nonce:uid(), text};
    try {
      const sidebar = loopService(ctx, 'sidebarRight');
      if (sidebar?.mounted?.getSnapshot() === sessionId) sidebar.openTab(DESK_KIND);
      else if (!deskReceivers.has(sessionId)) { setFailed(true); return; }
      const receive = deskReceivers.get(sessionId);
      if (receive) receive(seed);
      else { deskSelections.clear(); deskSelections.set(sessionId,seed); }
      clearSelection(); dismiss();
    } catch { setFailed(true); }
  };
  return h('button',{type:'button',className:'loop-desk-excerpt',onMouseDown:e=>e.preventDefault(),onClick:capture},
    h(Icon,{name:'notes',size:15}),loopT(failed ? 'desk.retry' : 'desk.excerpt'));
}

// Only the active tool is mounted. In particular this releases retained native
// conversations when switching tools instead of hiding a live composer.
function StudyDesk({ctx, hostKit, scope, compact=false, sessionId, starter, practice, onOpenNote, onOpenSession, request, insertGuard}) {
  const localGuard = useRef(null);
  const guardInsert = insertGuard || localGuard;
  const [tool, setTool] = useState(compact ? 'notes' : 'chat');
  const [seed, setSeed] = useState(null);
  const [selection,setSelection] = useState(null);
  const scopeKey = JSON.stringify([sessionId,scope.area,scope.subjectSlug,scope.nodeId]);
  const current = selection?.key === scopeKey ? selection.id : undefined;
  const onSessionChange = useCallback(id => setSelection(old => old?.id === id && old.key === scopeKey ? old : {key:scopeKey,id}),[scopeKey]);
  const [problem, setProblem] = useState('');
  const capture = useCallback(next => {
    setSeed(old => old && old.nonce !== next.nonce ? {...next,text:old.text+'\n\n'+next.text} : next);
    setTool('notes');
  }, []);
  useEffect(() => compact && loopIsLearningId(sessionId) ? deskSubscribe(sessionId,capture) : undefined,[compact,sessionId,capture]);
  useEffect(() => tool === 'chat' && current && (!compact || current !== sessionId)
    ? deskSubscribe(current,capture) : undefined,[current,compact,sessionId,tool,capture]);
  useEffect(() => {
    if (!request || (request.tool !== 'notes' && guardInsert.current?.())) return;
    setTool(request.tool);
  }, [request]);
  const open = async id => {
    setProblem('');
    try { await onOpenSession(id); } catch (error) { setProblem(errorText(error)); }
  };
  const options = compact ? ['notes','chat'] : ['chat','notes','practice'];
  return h('div',{className:'loop-desk'},
    h('div',{className:'loop-desk-switch',role:'group','aria-label':loopT('desk.title')},
      options.map(key => h('button',{type:'button',key,'aria-pressed':tool===key,onClick:()=>{ if (key!==tool && guardInsert.current?.()) return; setTool(key); setProblem(''); }},
        h(Icon,{name:key==='chat'?'chat':key==='practice'?'target':'notes',size:16}),loopT('desk.'+key)))),
    problem && h('p',{className:'loop-desk-error',role:'alert'},problem),
    h('div',{className:'loop-desk-panel',key:tool,'data-desk-tool':tool},
      tool === 'notes' ? h(StudyDeskNotes,{scope,onOpenNote,seed,guardInsert,onSeedUsed:nonce=>setSeed(old=>old?.nonce===nonce?null:old)})
        : tool === 'practice' ? practice
        : h(StudyDeskChat,{key:scopeKey,ctx,hostKit,scope,compact,sessionId,starter,resumeId:current,onOpenSession:open,onSessionChange})));
}

function DeskRightBody({ctx, hostKit, sessionId, area, onChangeArea, areas}) {
  const insertGuard = useRef(null);
  const [lessons,setLessons] = useState(null);
  const [problem,setProblem] = useState('');
  const [reload,setReload] = useState(0);
  const [picked,setPicked] = useState(() => deskScopeForSession(area,sessionId));
  const [failedJump,setFailedJump] = useState(null);
  useEffect(() => {
    let stale = false;
    setProblem('');
    readLibrary(area).then(body=>{
      if (!stale) setLessons(deskLessons(body.data || body,area));
    }).catch(()=>{if (!stale) setProblem(loopT('desk.lessonsFailed'));});
    return () => { stale=true; };
  },[area,reload]);
  const scope = useMemo(()=>deskResolveScope(area,picked,lessons),[area,picked,lessons]);
  const index = lessons?.indexOf(scope) ?? -1;
  // 按科目标识分组，值仍指向原始课节列表，避免同名课节串稿。
  const lessonOptions = useMemo(() => {
    const groups = new Map();
    const subjectsByTitle = new Map();
    lessons?.forEach(({ title, subjectSlug }) => {
      if (!subjectsByTitle.has(title)) subjectsByTitle.set(title, subjectSlug);
      else if (subjectsByTitle.get(title) !== subjectSlug) subjectsByTitle.set(title, null);
    });
    lessons?.forEach((item, i) => {
      if (!groups.has(item.subjectSlug)) groups.set(item.subjectSlug, { subject: item.subject, options: [] });
      const label = subjectsByTitle.get(item.title) === null ? item.title + ' · ' + item.subject : item.title;
      groups.get(item.subjectSlug).options.push(h('option', { key: item.nodeId, value: i, title: label }, label));
    });
    return Array.from(groups, ([slug, group]) => h('optgroup', { key: slug, label: group.subject }, group.options));
  }, [lessons]);
  const jump = (noteId,target=scope) => {
    if (insertGuard.current?.()) return;
    if (!deskOpenBoard(ctx,target,noteId)) { setFailedJump({noteId,target}); return; }
    setFailedJump(null);
    if (!noteId && deskMatchesLesson(target,deskScopeForSession(area,sessionId))) deskRememberSession(target,sessionId);
  };
  return h(React.Fragment,null,
    h('div',{className:'loop-desk-context'},
      areas.length > 1 ? h('select',{className:'loop-picker','aria-label':loopT('area.select'),title:area,value:area,onChange:e=>{ if (!insertGuard.current?.()) onChangeArea(e.target.value); }},
        loopPickerFace(), areas.map(loopAreaOption))
        : h('strong',{title:area},h(StudyBoardIcon,{size:16}),areas[0]?.name || loopAreaTitle(area)),
      h('button',{type:'button',className:'loop-btn loop-btn-text loop-btn-sm',onClick:()=>jump()},
        loopT(scope.nodeId?'desk.back':'tab.courses'),h(Icon,{name:'arrow',size:16})),
      lessons?.length || scope.nodeId ? h('select',{className:'loop-desk-lessons loop-picker','data-linked':!!scope.nodeId,
        title:scope.nodeId ? [scope.subject,scope.title || scope.nodeId].filter(Boolean).join(' / ') : loopT('desk.choose'),
        value:scope.nodeId && index<0 ? -2 : index,'aria-label':loopT('desk.lessonLabel'),onChange:e=>{
        if (insertGuard.current?.()) return;
        const lesson = lessons?.[Number(e.target.value)];
        setFailedJump(null); setPicked(lesson || null);
      }},loopPickerFace(),h('option',{value:-1,className:'loop-picker-reset'},loopT(scope.nodeId ? 'desk.unlink' : 'desk.choose')),
        scope.nodeId && index<0 ? h('option',{value:-2,disabled:true},scope.title || scope.nodeId) : null,
        lessonOptions) : null),
    problem && h('div',{className:'loop-desk-error',role:'alert'},problem,' ',h('button',{type:'button',className:'loop-btn loop-btn-text',onClick:()=>setReload(n=>n+1)},loopT('today.retry'))),
    failedJump && h('div',{className:'loop-desk-error',role:'alert'},loopT('desk.cannotOpen'),' ',
      h('button',{type:'button',className:'loop-btn loop-btn-text',onClick:()=>jump(failedJump.noteId,failedJump.target)},loopT('today.retry'))),
    h(StudyDesk,{ctx,hostKit,compact:true,scope,sessionId,insertGuard,
      onOpenSession:id=>studyAreaBringSession(ctx,id),onOpenNote:jump}));
}

function DeskRightTab({ctx,sessionId,useTabInfo,SessionProvider,renderSlot}) {
  useLoopLocaleRevision();
  const hostKit = useMemo(()=>({SessionProvider,renderFactorySlot: typeof renderSlot === 'function'
    ? () => renderSlot(DESK_CHILD,{}) : null}),[SessionProvider,renderSlot]);
  const visible = useTabInfo ? useTabInfo().tab.visible : true;
  const design = useLoopDesign();
  const snapshot = useLoopSidebarState(ctx);
  const [dirs,setDirs] = useState(null);
  const [problem,setProblem] = useState('');
  const [chosen,setChosen] = useState(loopGetActiveArea);
  const [reload,setReload] = useState(0);
  useEffect(()=>{
    if (!visible) return;
    let stale = false;
    setProblem('');
    loopCall('area',{op:'area-dirs'}).then(data=>{
      if (!stale) setDirs((data.dirs || []).filter(d=>d.path && (d.exists!==false || d.canCreate)));
    }).catch(error=>{ if (!stale) setProblem(errorText(error)); });
    return ()=>{stale=true;};
  },[visible,reload]);
  const row = loopService(ctx,'sessions')?.list?.getSnapshot?.()?.byId?.[sessionId];
  const archived = loopService(ctx,'workspaces')?.list?.getSnapshot?.()?.archivedSessionIds;
  const cwd = deskSessionDirectory(row || snapshot.items.find(item=>item.id===sessionId),archived);
  const own = cwd && dirs?.find(d=>deskChatArea(d.path)===deskChatArea(cwd));
  const area = deskDefaultArea(dirs || [],chosen,'',own?.path,loopIsLearningId(sessionId));
  return h('div',{className:'loop-root loop-desk-host',...loopDesignAttrs(design)},
    h(LoopBoundary,null,!visible ? null : problem ? h('div',{role:'alert'},problem,h('button',{type:'button',className:'loop-btn',onClick:()=>setReload(n=>n+1)},loopT('today.retry')))
      : !dirs || (!snapshot.ready && loopIsLearningId(sessionId) && !own) ? h(Spinner,null) : area ? h(DeskRightBody,{key:JSON.stringify([sessionId,area]),ctx,hostKit,sessionId,area,areas:own?[own]:dirs,onChangeArea:setChosen})
        : h('div',{className:'loop-desk-welcome'},h(StudyBoardIcon,{size:28}),h('h2',null,loopT('desk.title')),
          h('p',null,loopT('desk.start')),
          h('button',{type:'button',className:'loop-btn loop-btn-secondary',onClick:()=>setReload(n=>n+1)},loopT('today.retry')),
          h('button',{type:'button',className:'loop-btn loop-btn-primary',onClick:()=>loopSelectPanel(ctx,LOOP_STUDY_MAIN_ID)},loopT('app.title')))));
}

export function deskRegister(ctx) {
  const title = () => loopT('desk.title');
  const cleanup = [];
  const dispose = () => { for (const off of cleanup.splice(0).reverse()) if (typeof off==='function') off(); };
  try {
    const register = (name, def, Component) => ctx.slots.inject(name,()=>ctx.slots.register({name,...def}, props=>h(Component,{...props,ctx})));
    cleanup.push(register('sidebar.right.pane.tab',{key:DESK_TAB,children:{[DESK_CHILD]:{kind:'single',scope:'session'}}},DeskRightTab));
    cleanup.push(ctx.slots.inject(DESK_CHILD,()=>ctx.slots.register({name:DESK_CHILD},DeskSessionContent)));
    cleanup.push(ctx.sidebarRightTabs.register({id:DESK_TAB,kind:DESK_KIND,title,
      guide:[{id:'open',order:35,title,description:()=>loopT('desk.description'),icon:props=>h(StudyBoardIcon,props)}]}));
    cleanup.push(register('conversation.chat.selection-actions',{id:DESK_TAB,order:35},DeskExcerpt));
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function mountDesk(ctx) {
  const release = ctx.inject?.(['sidebarRightTabs','sidebarRight','slots'],scope=>{
    scope.effect(()=>deskRegister(scope),'DeepStudy: study desk');
  });
  return () => {
    deskNoteBook.dispose?.();
    deskChatDispose();
    deskSelections.clear(); deskReceivers.clear(); deskDrafts.clear();
    if (typeof release === 'function') release();
  };
}
