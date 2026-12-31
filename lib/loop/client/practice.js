/* Follow the host's recommended set even if a due review takes precedence. */
const PRACTICE_TABS = ['sets', 'mistakes'];

function practiceQueue(overview) {
  const sets = Array.isArray(overview.openSets) ? overview.openSets : [];
  const action = overview.nextAction;
  const chosen = [action, ...(action?.alternatives || [])].find(item => item?.target?.mode === 'set');
  const first = chosen && sets.find(item => item.id === chosen.target.setId);
  return first ? [first, ...sets.filter(item => item !== first)] : sets;
}

const DRILL_TYPES = ['single','judge','calculation','case'];
const DRILL_LEVELS = ['mixed','gentle','standard','stretch'];
function drillPrefs() {
  const saved = readPrefs().drill || {};
  const types = DRILL_TYPES.filter(id => Array.isArray(saved.types) && saved.types.includes(id));
  return { count: Number.isInteger(saved.count) && saved.count >= 2 && saved.count <= 50 ? saved.count : 4,
    types: types.length ? types : ['single','case'], difficulty: DRILL_LEVELS.includes(saved.difficulty) ? saved.difficulty : 'mixed' };
}

function DrillBuilder({ overview, group, clearGroup, busy, onBuild, onMistakes, onContinueSet }) {
  const [config, update] = useState(drillPrefs);
  const [target, setTarget] = useState('');
  const [focus, setFocus] = useState('');
  const [topic, setTopic] = useState('');
  const [written, setWritten] = useState(false);
  const { count, types, difficulty } = config;
  const skills = (overview.weakSkills || []).filter(s => s.evidenceCount > 0);
  const skill = group?.skill || skills.find(s => s.skillId === target);
  const free = !group && (target === 'topic' || !skills.length);
  const existing = !free && skill && (overview.openSets || []).find(s => s.skillId === skill.skillId);
  const t = (key, args) => loopT('drill.' + key, args);
  useEffect(() => {
    const reset = () => update(drillPrefs());
    window.addEventListener('deepstudy-prefs-reset', reset);
    return () => window.removeEventListener('deepstudy-prefs-reset', reset);
  }, []);
  useEffect(() => { if (group) { setTarget(''); setWritten(false); } }, [group]);
  const selected = free && written ? [...types,'written'] : types;
  const valid = Number.isInteger(count) && count >= 2 && count <= 50 && count >= selected.length && selected.length > 0;
  const allocation = valid ? selected.map((id,i) => t(id) + ' × ' + (Math.floor(count / selected.length) + Number(i < count % selected.length))).join('  ·  ') : t('invalid');
  const title = group?.skill ? group.skill.title : group ? group.nodeTitle + ' · ' + loopT('error.kind.' + group.kind) : free ? topic.trim() : skill?.title || t('auto');
  const submit = event => {
    event.preventDefault();
    if (!valid || busy || existing || (free && !title) || (!free && target && !skill && !group)) return;
    const practice = { count, types, difficulty, focus: focus.trim() };
    if (types.length) writePrefs({ drill: config });
    const prompt = t('prompt', { title, count, allocation, level: t(difficulty), focus: practice.focus || '—' }) + t(free ? 'chat' : 'publish');
    onBuild({ group:group?.skill ? null : group, skill:free ? null : skill, practice, title, prompt, free });
  };
  const chip = (id, pressed, onClick, text) => h('button', { type:'button', key:id, 'aria-pressed':pressed, onClick }, text || t(id));
  const row = (label, ...children) => h('div', { className:'loop-drill-row', role:'group', 'aria-label':t(label) }, h('strong', null, t(label)), ...children);
  return h('form', { className:'loop-drill', onSubmit:submit },
    h('header', null, h('h2', null, t('title')), h('button', { type:'button', onClick:onMistakes }, loopT('practice.sets.emptyAction'))),
    row('scope', group ? h(React.Fragment,null,h('span',null,title),h('button',{ type:'button', onClick:clearGroup },t('change'))) :
      h('select', { 'aria-label':t('scope'), value:free ? 'topic' : target, onChange:e => setTarget(e.target.value) },
        skills.length ? h('option',{value:''},t('auto')) : null,
        h('option',{value:'topic'},t('topic')),
        skills.map(s => h('option',{key:s.skillId,value:s.skillId},[s.subject,s.nodeTitle,s.title].filter(Boolean).join(' · ')))),
      free ? h('input',{ required:true, maxLength:100, value:topic, placeholder:t('topicHint'), 'aria-label':t('topic'), onChange:e=>setTopic(e.target.value) }) : null),
    row('count', ...[4,10,20,30,50].map(n=>chip(n,count===n,()=>update({...config,count:n}),String(n))),
      h('span',null,'2–50'), h('input',{ type:'number',min:2,max:50,required:true,'aria-label':t('custom'),title:t('custom'),value:count,onChange:e=>update({...config,count:e.target.value === '' ? '' : Number(e.target.value)}) })),
    row('type', ...DRILL_TYPES.map(id=>chip(id,types.includes(id),()=>update({...config,types:DRILL_TYPES.filter(k=>k===id ? !types.includes(k) : types.includes(k))}))),
      free ? chip('written',written,()=>setWritten(!written)) : null),
    row('level', ...DRILL_LEVELS.map(id=>chip(id,difficulty===id,()=>update({...config,difficulty:id})))),
    row('focus',h('input',{maxLength:200,value:focus,placeholder:t('focusHint'),'aria-label':t('focus'),onChange:e=>setFocus(e.target.value)})),
    h('footer', null,h('div',{'aria-live':'polite'},h('b',null,allocation),h('p',null,t(existing ? 'existing' : free ? 'chatNote' : 'note'))),
      existing ? h('button',{type:'button',onClick:()=>onContinueSet(existing.id)}, t('continue')) : h('button',{type:'submit',disabled:!!busy || !valid || (free && !title)},t(free ? 'start' : 'generate'))));
}

function PracticeView({ overview, loading, error, busy, actionError, onReload, onContinueSet, onRetireSet, onOpenCourse, onMistakePractice, onNavigate, group, clearGroup, onBuild }) {
  const [tab, setTab] = useState(() => readPrefs().practiceTab === 'mistakes' ? 'mistakes' : 'sets');
  useEffect(() => {
    const sync = event => { if (PRACTICE_TABS.includes(event.detail)) setTab(event.detail); };
    window.addEventListener('deepstudy-practice-tab', sync);
    return () => window.removeEventListener('deepstudy-practice-tab', sync);
  }, []);
  useEffect(() => { if (group) setTab('sets'); }, [group]);
  if (!overview && loading) return h('div', { className: 'loop-practice loop-state-page' }, h(Spinner, { label: loopT('practice.loading') }));
  if (!overview && error) return h('div', { className: 'loop-practice loop-state-page' }, h(InlineNotice, { tone: 'error' },
    h('strong', null, loopT('practice.loadFailed')), h('p', null, error),
    h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: onReload }, loopT('today.retry'))));
  if (!overview) return null;
  const openSets = practiceQueue(overview);
  const total = openSets.reduce((sum, set) => sum + Number(set.total), 0);
  const answered = openSets.reduce((sum, set) => sum + Number(set.answered), 0);
  return h('div', { className: 'loop-practice' },
    h('header', { className: 'loop-practice-head' },
      h('div', { className: 'loop-practice-headline' },
        h('h1', { id: 'loop-practice-title' }, loopT('tab.practice')),
        tab === 'sets' && total > 0 ? h('p', { className: 'loop-practice-progress' }, loopT('study.setProgress', { answered, total })) : null),
      h('div', { className: 'loop-practice-tabs', role: 'tablist', 'aria-label': loopT('practice.tabsAria') },
        PRACTICE_TABS.map((id, index) => h('button', {
          tabIndex: tab === id ? 0 : -1,
          onKeyDown: event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const next = deskTabIndex(index, PRACTICE_TABS.length, event.key);
            if (next < 0) return;
            event.preventDefault();
            event.currentTarget.parentElement.children[next].focus();
            setTab(PRACTICE_TABS[next]);
          },
          key: id, id: 'loop-practice-' + id, type: 'button', role: 'tab', 'aria-selected': tab === id ? 'true' : 'false', 'aria-controls': 'loop-practice-content',
          className: 'loop-practice-tab' + (tab === id ? ' is-active' : ''),
          onClick: () => setTab(id),
        }, loopT('practice.tab.' + id), id === 'sets' && openSets.length ? h('em', null, String(openSets.length)) : null)))),
    error ? h('div', { role: 'status' }, h(InlineNotice, { tone: 'warn' }, loopT('today.stale'),
      h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: onReload }, loopT('today.retryShort')))) : null,
    actionError ? h(InlineNotice, { tone: 'error' }, actionError) : null,
    h('div', { id: 'loop-practice-content', role: 'tabpanel', 'aria-labelledby': 'loop-practice-' + tab }, tab === 'sets'
      ? h('div', { className:'loop-practice-body' },
        h(DrillBuilder, { overview, group, clearGroup, busy, onBuild, onMistakes:()=>setTab('mistakes'), onContinueSet }),
        openSets.length ? h('section', { className: 'loop-practice-body', 'aria-labelledby': 'loop-practice-title' },
          h('h2', { className: 'loop-sr-only' }, loopT('practice.sets.title')),
          h('div', { className: 'loop-set-list' }, openSets.map(item => h(OpenSetCard, { key: item.id, item, busy, onContinue: onContinueSet, onRetire: onRetireSet }))))
        : null)
      : h('section', { className: 'loop-practice-body' }, h(MistakeBookCard, { onOpenCourse, onNavigate, onPractice: onMistakePractice, busy, limit: 0, emptyView: true }))));
}
