function countOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value && typeof value === 'object') return Number(value.count ?? value.value ?? value.answered ?? 0) || 0;
  return 0;
}

function RhythmForecast({ forecast }) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() + i);
    const count = countOf(Array.isArray(forecast) ? forecast[i] : null);
    return { key: isoDay(d), count, isToday: i === 0, day: i === 0 ? loopT('today.today') : weekdayShort(d), date: `${d.getMonth() + 1}/${d.getDate()}` };
  });
  const max = Math.max(1, ...days.map(d => d.count));
  return h('section', { className: 'loop-panel loop-rhythm', 'aria-labelledby': 'loop-forecast-title' },
    h('header', { className: 'loop-panel-head' },
      h('div', null, h('p', { className: 'loop-kicker' }, loopT('today.rhythm.kicker')), h('h2', { id: 'loop-forecast-title' }, loopT('today.rhythm.title'))),
      h('span', { className: 'loop-panel-meta' }, loopT('today.rhythm.meta'))),
    h('div', { className: 'loop-forecast', role: 'list', 'aria-label': loopT('today.rhythm.aria') },
      days.map(d => h('div', { key: d.key, role: 'listitem', className: 'loop-forecast-col' + (d.count === 0 ? ' is-empty' : '') + (d.isToday ? ' is-today' : ''), 'aria-label': loopT('today.rhythm.itemAria', { date: d.date, day: d.day, count: d.count }) },
        h('span', { className: 'loop-forecast-count' }, d.count || '·'),
        h('span', { className: 'loop-forecast-bar', style: { height: Math.round(12 + (d.count / max) * 52) + 'px' }, 'aria-hidden': 'true' }),
        h('span', { className: 'loop-forecast-day' }, d.day),
        h('span', { className: 'loop-forecast-date' }, d.date)))));
}

function ActivityTrail({ activity }) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (13 - i));
    const raw = Array.isArray(activity) ? activity[i] : (activity && typeof activity === 'object' ? (activity[isoDay(d)] ?? null) : null);
    return { key: isoDay(d), count: countOf(raw), date: `${d.getMonth() + 1}/${d.getDate()}`, day: weekdayShort(d) };
  });
  const total = days.reduce((sum, d) => sum + d.count, 0);
  return h('section', { className: 'loop-panel loop-activity', 'aria-labelledby': 'loop-activity-title' },
    h('header', { className: 'loop-panel-head' },
      h('div', null, h('p', { className: 'loop-kicker' }, loopT('today.trace.kicker')), h('h2', { id: 'loop-activity-title' }, loopT('today.trace.title'))),
      h('span', { className: 'loop-panel-meta' }, loopT('today.trace.meta', { count: total }))),
    h('div', { className: 'loop-activity-row', role: 'list', 'aria-label': loopT('today.trace.aria') },
      days.map(d => h('span', { key: d.key, role: 'listitem', className: 'loop-activity-dot level-' + (d.count === 0 ? 0 : d.count < 2 ? 1 : d.count < 4 ? 2 : d.count < 7 ? 3 : 4), title: loopT('today.trace.dotTitle', { date: d.date, day: d.day, count: d.count }), 'aria-label': loopT('today.trace.dotAria', { date: d.date, count: d.count }) }))),
    h('p', { className: 'loop-activity-foot' }, loopT('today.trace.foot')));
}

function loopScrollToId(id) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(id);
  if (!el || typeof el.scrollIntoView !== 'function') return;
  let behavior = 'smooth';
  try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) behavior = 'auto'; } catch { /* 用浏览器默认行为 */ }
  el.scrollIntoView({ block: 'start', behavior });
}

// ReviewCard already has a dedicated action for due, check and browse.
function todaySeparateAction(action) {
  const target = action?.target;
  return Boolean(action?.title && target && target.type !== 'courses' &&
    !(target.type === 'session' && (target.mode === 'due' || target.mode === 'check')));
}
function TodayNextUp({ action, busy, onRun }) {
  if (!todaySeparateAction(action)) return null;
  return h('section', { className: 'loop-nextup', 'aria-labelledby': 'loop-nextup-title' },
    h('div', { className: 'loop-nextup-copy' },
      h('p', { className: 'loop-nextup-kicker' }, loopT('today.nextup')),
      h('strong', { id: 'loop-nextup-title' }, action.title),
      action.reason ? h('p', { className: 'loop-nextup-reason' }, action.reason) : null),
    h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: Boolean(busy), onClick: () => onRun(action.target) },
      action.ctaLabel || loopT('today.start'), h(Icon, { name: 'arrow', size: 18 })));
}

// 「今日回访」主卡：照搬 DeepStudy Practice 页的卡片骨架 ——
// 卡头标题、大数字 + 状态词 + 一句说明 + 右侧主按钮、一条顶部分隔下的三格数字、卡下说明行。
function ReviewCard({ overview, busy, onStart, onOpenCourses }) {
  const today = overview.today || {};
  const dueNow = Number(today.dueNow) || 0;
  // 交错的门槛：至少两个不同技能同时到期（一个技能谈不上「混在一起选方法」）
  const canMix = Number(today.dueSkills) >= 2;
  const answered = Number(today.answered) || 0;
  const available = Number(overview.onboarding && overview.onboarding.availableCount) || 0;
  const hasEvidence = Boolean(overview.onboarding && overview.onboarding.hasEvidence);
  const forecast = Array.isArray(overview.forecast) ? overview.forecast : [];
  let later = 0;
  for (let i = 1; i < 7; i += 1) later += countOf(forecast[i]);
  const nextWhen = overview.nextDueAt ? dateTimeText(overview.nextDueAt) : '';
  let label, body, cta, run, hint;
  if (dueNow > 0) {
    label = loopT('study.reviewDue');
    body = loopT('today.review.dueBody');
    cta = loopT('today.review.dueCta');
    run = () => onStart('due');
    hint = loopT('today.review.dueHint');
  } else if (!hasEvidence && available > 0) {
    label = loopT('study.reviewCheck');
    body = loopT('today.review.checkBody');
    cta = loopT('today.review.checkCta');
    run = () => onStart('check');
    hint = loopT('today.review.checkHint');
  } else if (available > 0) {
    label = loopT('study.reviewCheck');
    body = loopT('today.review.againBody');
    cta = loopT('today.review.againCta');
    run = () => onStart('check');
    hint = nextWhen ? loopT('today.review.againHint', { when: nextWhen }) : loopT('today.review.againHintNone');
  } else {
    label = hasEvidence ? loopT('study.reviewClear') : loopT('today.review.emptyHint');
    body = hasEvidence ? '' : loopT('today.review.emptyBody');
    cta = loopT('today.review.emptyCta');
    run = () => onOpenCourses();
    hint = nextWhen ? loopT('today.review.againHint', { when: nextWhen }) : '';
  }
  const working = busy === 'start';
  const separate = todaySeparateAction(overview.nextAction);
  const count = dueNow || available;
  return h('section', { className: 'loop-review' + (dueNow > 0 ? ' is-due' : ''), 'aria-labelledby': 'loop-review-title' },
    h('header', { className: 'loop-review-head' }, h('h2', { id: 'loop-review-title' }, loopT('today.review.title'))),
    h('div', { className: 'loop-review-body' },
      h('div', { className: 'loop-review-lead' },
        count ? h('span', { className: 'loop-review-num' }, String(count)) : null,
        h('div', { className: 'loop-review-copy' },
          h('p', { className: 'loop-review-label' }, label),
          body ? h('p', { className: 'loop-review-desc' }, body) : null)),
      !count && separate && overview.nextAction.target.type === 'course' ? null :
        h('button', { type: 'button', className: 'loop-btn ' + (separate ? 'loop-btn-secondary' : 'loop-btn-primary'), disabled: Boolean(busy), onClick: run },
          working ? loopT('today.review.preparing') : cta, h(Icon, { name: 'arrow', size: 18 })),
      canMix ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: Boolean(busy), onClick: () => onStart('mixed'), title: loopT('today.review.mixedTitle') },
        loopT('today.review.mixed'), h(Icon, { name: 'target', size: 18 })) : null),
    h('div', { className: 'loop-review-stats' },
      h('div', { className: 'loop-review-stat' }, h('strong', null, String(answered)), h('span', null, loopT('today.review.answered'))),
      h('div', { className: 'loop-review-stat' }, h('strong', null, String(later)), h('span', null, loopT('today.review.later'))),
      h('div', { className: 'loop-review-stat' }, h('strong', null, String(available)), h('span', null, loopT('today.review.available')))),
    h('div', { className: 'loop-review-foot' },
      hint ? h('span', null, hint) : null,
      h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => loopGoToView('calendar') }, loopT('today.review.openPlan'), h(Icon, { name: 'arrow', size: 16 }))));
}

function OpenSetCard({ item, busy, onContinue, onRetire }) {
  const [confirming, setConfirming] = useState(false);
  const percent = item.total > 0 ? Math.round((item.answered / item.total) * 100) : 0;
  const working = busy === 'set:' + item.id || busy === 'retire:' + item.id;
  return h('article', { className: 'loop-set-card' },
    h('div', { className: 'loop-set-main' },
      h('div', { className: 'loop-set-tags' }, h(Pill, { tone: 'amber' }, loopT('today.sets.variant')), item.subject ? h('span', { className: 'loop-set-subject' }, item.subject) : null, item.nodeTitle ? h('span', { className: 'loop-set-subject' }, item.nodeTitle) : null),
      h('h3', null, item.title || loopT('today.sets.untitled')),
      h('div', { className: 'loop-set-progress-row' },
        h('div', { className: 'loop-progress', role: 'progressbar', 'aria-label': loopT('today.sets.progress'), 'aria-valuemin': '0', 'aria-valuemax': String(item.total), 'aria-valuenow': String(item.answered) }, h('span', { style: { width: percent + '%' } })),
        h('span', { className: 'loop-set-progress-text' }, loopT('today.sets.count', { answered: item.answered, total: item.total })))),
    h('div', { className: 'loop-set-side' },
      confirming
        ? h('div', { className: 'loop-set-confirm', role: 'group', 'aria-label': loopT('today.sets.confirmAria') },
          h('p', null, loopT('today.sets.confirmBody')),
          h('div', { className: 'loop-inline-actions' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-quiet loop-btn-sm', disabled: working, onClick: () => setConfirming(false) }, loopT('today.sets.rethink')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-ghost-danger loop-btn-sm', disabled: working, onClick: () => onRetire(item.id) }, working ? loopT('today.sets.hiding') : loopT('today.sets.confirm'))))
        : h(React.Fragment, null,
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: Boolean(busy), onClick: () => onContinue(item.id) }, working ? loopT('today.review.preparing') : (item.answered > 0 ? loopT('today.sets.continue') : loopT('today.sets.start')), h(Icon, { name: 'arrow', size: 18 })),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: Boolean(busy), onClick: () => setConfirming(true) }, loopT('today.sets.skip')))));
}

function WeakSkillRow({ skill, index, busy, onCoach, onExtract, onOpenCourse, focusSignal }) {
  const [expanded, setExpanded] = useState(Boolean(focusSignal));
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const rowRef = useRef(null);
  useEffect(() => {
    if (!focusSignal) return undefined;
    setExpanded(true);
    let frame = null;
    const scroll = () => {
      const el = rowRef.current;
      if (!el || typeof el.scrollIntoView !== 'function') return;
      let behavior = 'smooth';
      try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) behavior = 'auto'; } catch { /* 用浏览器默认行为 */ }
      el.scrollIntoView({ block: 'nearest', behavior });
    };
    if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(scroll);
    else frame = setTimeout(scroll, 0);
    return () => { if (frame !== null) { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame); else clearTimeout(frame); } };
  }, [focusSignal]);
  const working = busy === 'coach:' + skill.skillId;
  const extracting = busy === 'note:' + skill.skillId;
  const levelText = loopLevelText(skill.level);
  const recent = Array.isArray(skill.recent) ? skill.recent.slice(-6) : [];
  const evidenceCount = Number(skill.evidenceCount) || 0;
  const evidenceLog = Array.isArray(skill.evidenceLog) ? skill.evidenceLog : [];
  const visibleLog = (showAllEvidence ? evidenceLog : evidenceLog.slice(-8)).slice().reverse();
  const riskValue = Number(skill.R);
  const fValue = Number(skill.F);
  const dueAt = typeof skill.dueAt === 'string' ? skill.dueAt : '';
  const dueTime = dueAt ? Date.parse(dueAt) : NaN;
  const dueLabel = !dueAt || !Number.isFinite(dueTime) ? loopT('today.skill.none') : dueTime <= Date.now() ? loopT('today.skill.due') : dateTimeText(dueAt);
  const recentRight = recent.filter(r => r.correct).length;
  const recentWrong = recent.length - recentRight;
  const nodeTargetId = typeof skill.nodeId === 'string' ? skill.nodeId.replace(/^node:/, '') : '';
  const skillTitle = skill.title || skill.anchor || loopT('today.skill.untitled');
  return h('article', { ref: rowRef, className: 'loop-skill-row' + (expanded ? ' is-open' : '') },
    h('div', { className: 'loop-skill-index', 'aria-hidden': 'true' }, String(index + 1).padStart(2, '0')),
    h('div', { className: 'loop-skill-main' },
      h('div', { className: 'loop-skill-meta' }, h(Pill, { tone: LEVEL_TONE[skill.level] || 'quiet' }, levelText), h('span', null, [skill.subject, skill.nodeTitle].filter(Boolean).join(' · '))),
      h('h3', null, skillTitle),
      h('p', { className: 'loop-skill-evidence' }, loopT('today.skill.evidence', { count: evidenceCount }), recent.length ? h('span', { className: 'loop-skill-dots', 'aria-label': loopT('today.skill.recentAria') + recent.map(r => r.correct ? loopT('today.skill.right') : loopT('today.skill.wrong')).join(' · ') }, recent.map((r, i) => h('i', { key: i, className: r.correct ? 'ok' : 'miss', title: r.correct ? loopT('today.skill.right') : loopT('today.skill.wrong') }))) : null),
      expanded ? h('div', { className: 'loop-skill-detail' },
        skill.question ? h('div', { className: 'loop-skill-question' }, h('span', null, loopT('today.skill.lastQuestion')), h('p', null, skill.question)) : null,
        skill.errorHint ? h('p', { className: 'loop-skill-hint' }, h('strong', null, loopT('today.skill.clue')), skill.errorHint) : null,
        h('div', { className: 'loop-evidence' },
          h('div', { className: 'loop-evidence-head' },
            h('div', null, h('p', { className: 'loop-kicker' }, loopT('today.skill.receipt')), h('h4', null, loopT('today.skill.why'))),
            h('span', { className: 'loop-evidence-count' }, loopT('today.skill.evidenceMeta', { level: levelText, count: evidenceCount }))),
          h('dl', { className: 'loop-evidence-facts' },
            h('div', null, h('dt', null, loopT('today.skill.risk')), h('dd', null, Number.isFinite(riskValue) ? riskValue.toFixed(2) : '—')),
            h('div', null, h('dt', null, loopT('today.skill.weight')), h('dd', null, Number.isFinite(fValue) ? fValue.toFixed(2) : '—')),
            h('div', null, h('dt', null, loopT('today.skill.last6')), h('dd', null, recent.length ? loopT('today.skill.ratio', { right: recentRight, wrong: recentWrong }) : loopT('today.skill.noneYet'))),
            h('div', null, h('dt', null, loopT('today.skill.next')), h('dd', null, dueLabel))),
          h('p', { className: 'loop-evidence-formula' }, loopT('today.skill.formula')),
          h('div', { className: 'loop-evidence-log-head' },
            h('h4', null, loopT('today.skill.recentLog')),
            h('span', null, evidenceLog.length ? loopT('today.skill.logMeta', { count: Math.min(evidenceLog.length, 20) }) : '')),
          evidenceLog.length
            ? h(React.Fragment, null,
              h('ol', { className: 'loop-evidence-log' }, visibleLog.map((e, i) => {
                const conf = e.confidence === 'unsure' ? loopT('today.skill.hesitant') : e.confidence === 'sure' ? loopT('today.skill.sure') : loopT('today.skill.earlier');
                const source = e.source === 'variant' ? loopT('today.skill.variant') : loopT('today.skill.original');
                return h('li', { key: `${e.at || 'at'}-${i}`, className: 'loop-evidence-item' },
                  h('span', { className: 'loop-evidence-dot ' + (e.correct ? 'ok' : 'miss'), 'aria-hidden': 'true' }),
                  h('div', { className: 'loop-evidence-copy' },
                    h('p', { className: 'loop-evidence-q' }, e.question || loopT('today.skill.noQuestion')),
                    h('p', { className: 'loop-evidence-meta' }, loopT('today.skill.metaLine', { at: dateTimeText(e.at), result: e.correct ? loopT('today.skill.right') : loopT('today.skill.wrong'), confidence: conf, source }))));
              })),
              evidenceLog.length > 8 ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-evidence-more', 'aria-expanded': showAllEvidence, onClick: () => setShowAllEvidence(v => !v) }, showAllEvidence ? loopT('today.skill.showLess') : loopT('today.skill.showMore', { count: evidenceLog.length - 8 })) : null)
            : h('p', { className: 'loop-evidence-empty' }, loopT('today.skill.noEvidence'))),
        h('div', { className: 'loop-inline-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: () => onCoach(skill, 'practice') }, working ? loopT('today.review.preparing') : loopT('today.skill.practice')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: Boolean(busy), onClick: () => onCoach(skill, 'explain') }, loopT('today.skill.explain')),
          typeof onOpenCourse === 'function' && nodeTargetId ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => onOpenCourse({ subjectSlug: skill.subjectSlug, nodeId: nodeTargetId }) }, loopT('today.skill.readSource')) : null,
          typeof onExtract === 'function' ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: Boolean(busy), onClick: () => onExtract(skill) }, extracting ? loopT('today.skill.saving') : loopT('today.skill.extract')) : null,
          h('span', { className: 'loop-note-inline' }, loopT('today.skill.note')))) : null),
    h('div', { className: 'loop-skill-actions' },
      h('button', { type: 'button', className: 'loop-icon-btn', 'aria-expanded': expanded, 'aria-label': loopT(expanded ? 'today.skill.collapse' : 'today.skill.expand', { title: skillTitle }), onClick: () => setExpanded(v => !v) }, h(Icon, { name: 'chevron', size: 20 })),
      h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: () => onCoach(skill, 'practice') }, loopT('today.skill.practiceShort'))));
}

function LearnerProfile({ profile, busy, onSave, onTrap }) {
  const p = profile || {};
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(p.goal || '');
  const [examDate, setExamDate] = useState(p.examDate || '');
  const [style, setStyle] = useState(p.explanationStyle || '');
  const [trapText, setTrapText] = useState('');
  const [trapError, setTrapError] = useState('');
  const [err, setErr] = useState('');
  const configured = Boolean(p.configured);
  const traps = Array.isArray(p.traps) ? p.traps : [];
  const activeTraps = traps.filter(t => t && t.status !== 'resolved');
  const resolvedTraps = traps.filter(t => t && t.status === 'resolved');
  const working = Boolean(busy);
  const dirty = Boolean(trapText) || (editing && (goal !== (p.goal || '') || examDate !== (p.examDate || '') || style !== (p.explanationStyle || '')));
  useEffect(() => {
    if (!editing) { setGoal(p.goal || ''); setExamDate(p.examDate || ''); setStyle(p.explanationStyle || ''); }
  }, [p.goal, p.examDate, p.explanationStyle, editing]);
  const begin = () => { setGoal(p.goal || ''); setExamDate(p.examDate || ''); setStyle(p.explanationStyle || ''); setErr(''); setEditing(true); };
  const save = async () => {
    const g = goal.trim(); const s = style.trim();
    if ([...g].length > 160) { setErr(loopT('today.profile.errGoal')); return; }
    if ([...s].length > 120) { setErr(loopT('today.profile.errStyle')); return; }
    if (examDate && !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) { setErr(loopT('today.profile.errDate')); return; }
    setErr('');
    const ok = await onSave({ goal: g, examDate, explanationStyle: s });
    if (ok) setEditing(false);
    else setErr(loopT('settings.flow.failed'));
  };
  const addTrap = async () => {
    const text = trapText.trim();
    if ([...text].length < 2) { setTrapError(loopT('today.profile.errTrapMin')); return; }
    if ([...text].length > 200) { setTrapError(loopT('today.profile.errTrapMax')); return; }
    setTrapError('');
    const ok = await onTrap({ addTrap: { text } });
    if (ok) setTrapText('');
    else setTrapError(loopT('settings.flow.failed'));
  };
  const days = p.daysToExam;
  const examLine = p.examDate
    ? `${p.examDate}${typeof days === 'number' ? (days > 0 ? loopT('today.profile.daysLeft', { days }) : days === 0 ? loopT('today.profile.daysToday') : loopT('today.profile.daysPast', { days: -days })) : ''}`
    : '';
  return h('section', { className: 'loop-profile', id: 'loop-profile', 'data-loop-dirty': dirty || undefined, 'aria-labelledby': 'loop-profile-title' },
    h('header', { className: 'loop-section-head' },
      h('div', null, h('p', { className: 'loop-kicker' }, loopT('today.profile.kicker')), h('h2', { id: 'loop-profile-title' }, loopT('today.profile.title'))),
      h('span', { className: 'loop-panel-meta' }, configured ? (p.updatedAt ? loopT('today.profile.updated', { when: relativeText(p.updatedAt) }) : loopT('today.profile.setup')) : loopT('today.profile.unset'))),
    !editing && configured ? h('div', { className: 'loop-profile-grid' },
      h('div', { className: 'loop-profile-item' }, h('span', { className: 'loop-profile-label' }, loopT('today.profile.goal')), h('strong', null, p.goal || loopT('today.profile.missing'))),
      h('div', { className: 'loop-profile-item' }, h('span', { className: 'loop-profile-label' }, loopT('today.profile.exam')), h('strong', null, examLine || loopT('today.profile.missing'))),
      h('div', { className: 'loop-profile-item' }, h('span', { className: 'loop-profile-label' }, loopT('today.profile.style')), h('strong', null, p.explanationStyle || loopT('today.profile.missing'))),
      h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm loop-profile-edit', disabled: working, onClick: begin }, h(Icon, { name: 'edit', size: 16 }), loopT('today.profile.edit')))
    : null,
    !editing && !configured ? h('div', { className: 'loop-profile-intro' },
      h('p', null, loopT('today.profile.intro')),
      h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: working, onClick: begin }, h(Icon, { name: 'edit', size: 16 }), loopT('today.profile.begin')))
    : null,
    editing ? h('div', { className: 'loop-profile-form' },
      h('label', { className: 'loop-profile-field' }, h('span', null, loopT('today.profile.goal')), h('input', { type: 'text', value: goal, maxLength: 160, placeholder: loopT('today.profile.goalPh'), onChange: e => setGoal(e.target.value) })),
      h('label', { className: 'loop-profile-field' }, h('span', null, loopT('today.profile.examOptional')), h('input', { type: 'date', value: examDate, onChange: e => setExamDate(e.target.value) })),
      h('label', { className: 'loop-profile-field loop-profile-field-wide' }, h('span', null, loopT('today.profile.styleOptional')), h('input', { type: 'text', value: style, maxLength: 120, placeholder: loopT('today.profile.stylePh'), onChange: e => setStyle(e.target.value) })),
      err ? h('p', { className: 'loop-profile-error', role: 'alert' }, err) : null,
      h('div', { className: 'loop-inline-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: working, onClick: save }, working ? loopT('today.profile.saving') : loopT('today.profile.save')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: working, onClick: () => { setEditing(false); setErr(''); } }, loopT('today.profile.cancel'))))
    : null,
    h('div', { className: 'loop-profile-traps' },
      h('div', { className: 'loop-profile-traps-head' },
        h('h3', null, loopT('today.profile.traps')),
        h('span', { className: 'loop-panel-meta' }, activeTraps.length ? loopT('today.profile.trapsMeta', { count: activeTraps.length }) : loopT('today.profile.trapsEmpty'))),
      activeTraps.length ? h('ul', { className: 'loop-trap-list' }, activeTraps.map(t => h('li', { key: t.id, className: 'loop-trap-item' },
        h('span', { className: 'loop-trap-badge' }, t.source === 'assistant' ? loopT('today.profile.byAssistant') : loopT('today.profile.byMe')),
        h('span', { className: 'loop-trap-text' }, t.text),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: working, title: loopT('today.profile.resolveTitle'), onClick: () => onTrap({ trapId: t.id, trapAction: 'resolve' }) }, loopT('today.profile.resolved')),
        h('button', { type: 'button', className: 'loop-icon-btn loop-icon-btn-sm', disabled: working, 'aria-label': loopT('today.profile.removeAria', { text: t.text }), title: loopT('today.profile.removeTitle'), onClick: () => { if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(loopT('today.profile.removeConfirm'))) return; onTrap({ trapId: t.id, trapAction: 'remove' }); } }, h(Icon, { name: 'close', size: 15 })))))
        : h('p', { className: 'loop-profile-empty' }, loopT('today.profile.trapEmpty')),
      h('div', { className: 'loop-trap-add' },
        h('input', { type: 'text', value: trapText, maxLength: 200, placeholder: loopT('today.profile.trapPh'), 'aria-label': loopT('today.profile.trapAria'), onChange: e => { setTrapText(e.target.value); setTrapError(''); }, onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); if (!working && trapText.trim().length >= 2) addTrap(); } } }),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: working || [...trapText.trim()].length < 2, onClick: addTrap }, h(Icon, { name: 'plus', size: 16 }), loopT('today.profile.add'))),
      trapError ? h('p', { className: 'loop-profile-error', role: 'alert' }, trapError) : null,
      resolvedTraps.length ? h('details', { className: 'loop-trap-resolved' },
        h('summary', null, loopT('today.profile.resolvedCount', { count: resolvedTraps.length })),
        h('ul', { className: 'loop-trap-list is-resolved' }, resolvedTraps.map(t => h('li', { key: t.id, className: 'loop-trap-item is-resolved' },
          h('span', { className: 'loop-trap-text' }, t.text),
          h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: working, onClick: () => onTrap({ trapId: t.id, trapAction: 'reopen' }) }, loopT('today.profile.reopen')))))) : null),
    h('p', { className: 'loop-note-inline loop-profile-foot' }, loopT('today.profile.foot')));
}

function Clues({ overview, idPrefix = 'loop' }) {
  const misconceptions = Array.isArray(overview.misconceptions) ? overview.misconceptions : [];
  const flagged = Array.isArray(overview.flagged) ? overview.flagged : [];
  if (!misconceptions.length && !flagged.length) return null;
  const clueId = idPrefix + '-clues';
  const titleId = idPrefix + '-clues-title';
  return h('section', { className: 'loop-clues', id: clueId, 'aria-labelledby': titleId },
    h('header', { className: 'loop-section-head' },
      h('div', null, h('p', { className: 'loop-kicker' }, loopT('today.clues.kicker')), h('h2', { id: titleId }, loopT('today.clues.title'))),
      h('span', { className: 'loop-panel-meta' }, loopT('today.clues.meta', { count: misconceptions.length + flagged.length }))),
    h('div', { className: 'loop-clue-grid' },
      misconceptions.slice(0, 4).length ? h('div', { className: 'loop-clue-col' },
        h('h3', null, h(Icon, { name: 'flag', size: 17 }), loopT('today.clues.misconceptions')),
        misconceptions.slice(0, 4).map((m, i) => h('div', { key: m.id || i, className: 'loop-clue-item' },
          h('div', { className: 'loop-clue-meta' }, h('span', null, m.subject || loopT('today.clues.course')), m.status ? h('span', null, m.status) : null),
          h('strong', null, m.topic || loopT('today.clues.one')),
          m.evidence ? h('p', null, m.evidence) : null))) : null,
      flagged.slice(0, 4).length ? h('div', { className: 'loop-clue-col' },
        h('h3', null, h(Icon, { name: 'flag', size: 17 }), loopT('today.clues.flagged')),
        flagged.slice(0, 4).map((f, i) => h('div', { key: f.itemId || i, className: 'loop-clue-item' },
          h('div', { className: 'loop-clue-meta' }, h('span', null, f.targetSkill || loopT('today.clues.variant')), h('span', null, relativeText(f.at))),
          h('strong', null, f.question || loopT('today.clues.oneFlagged')),
          h('p', null, [f.reason, f.note].filter(Boolean).join(' · ') || loopT('today.clues.reason'))))) : null));
}

function TodayView({ overview, loading, error, onReload, onStart, onContinueSet, onRetireSet, onCoach, onOpenCourses, onOpenCourse, onOpenSkill, focusSkill, focusSection, onExtract, onSaveProfile, onTrap, busy, actionError }) {
  const [showAllSkills, setShowAllSkills] = useState(false);
  useEffect(() => {
    const sectionId = focusSection === 'profile' ? 'loop-profile'
      : focusSection === 'weak' ? 'loop-weak'
        : focusSection === 'clues' ? 'loop-clues'
          : focusSection === 'hero' ? 'loop-review-title' : '';
    if (!sectionId || !overview) return undefined;
    const frame = requestAnimationFrame(() => loopScrollToId(sectionId));
    return () => cancelAnimationFrame(frame);
  }, [focusSection, Boolean(overview)]);
  if (!overview && loading) return h('div', { className: 'loop-today loop-state-page' }, h(Spinner, { label: loopT('today.loading') }));
  if (!overview && error) return h('div', { className: 'loop-today loop-state-page' }, h(InlineNotice, { tone: 'error' },
    h('strong', null, loopT('today.loadFailed')), h('p', null, error), h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: onReload }, loopT('today.retry'))));
  if (!overview) return null;
  const weak = Array.isArray(overview.weakSkills) ? overview.weakSkills : [];
  const openSets = Array.isArray(overview.openSets) ? overview.openSets : [];
  const focusIdx = focusSkill ? weak.findIndex(skill => skill && skill.skillId === focusSkill.id) : -1;
  const visible = showAllSkills || focusIdx >= 5 ? weak : weak.slice(0, 5);
  const warnings = Array.isArray(overview.warnings) ? overview.warnings : [];
  return h('div', { className: 'loop-today' },
    error ? h('div', { className: 'loop-refresh-warning', role: 'status' }, h(InlineNotice, { tone: 'warn' }, h('span', null, loopT('today.stale'), error), h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: onReload }, loopT('today.retryShort')))) : null,
    warnings.length ? h('div', { className: 'loop-warning-line', role: 'status' }, h(Icon, { name: 'alert', size: 17 }), h('span', null, loopT('today.warnings', { count: warnings.length }))) : null,
    actionError ? h(InlineNotice, { tone: 'error' }, actionError) : null,
    h(TodayNextUp, {
      action: overview.nextAction,
      busy,
      onRun: target => panoRunTarget(target, {
        onStart,
        onContinueSet,
        onOpenSkill,
        onOpenCourse,
        onNavigate: (view, payload) => {
          if (payload && payload.section === 'clues') loopScrollToId('loop-clues');
          else loopGoToView(view);
        },
      }),
    }),
    h(ReviewCard, { overview, busy, onStart, onOpenCourses }),
    h('details', { className: 'loop-analytics' },
      h('summary', { className: 'loop-analytics-summary' }, h('span', null, loopT('today.analytics')), h(Icon, { name: 'chevron', size: 18 })),
      h('div', { className: 'loop-analytics-body' },
        h(RhythmForecast, { forecast: overview.forecast }),
        h(ActivityTrail, { activity: overview.activity }))),
    openSets.length ? h('section', { className: 'loop-today-sets', 'aria-labelledby': 'loop-sets-title' },
      h('header', { className: 'loop-section-head' },
        h('h2', { id: 'loop-sets-title' }, loopT('practice.sets.title')),
        h('span', { className: 'loop-panel-meta' }, loopT('today.sets.meta', { count: openSets.length }))),
      h('div', { className: 'loop-set-list' }, openSets.map(item => h(OpenSetCard, { key: item.id, item, busy, onContinue: onContinueSet, onRetire: onRetireSet })))) : null,
    h('div', { className: 'loop-today-lower' },
      h('section', { className: 'loop-weak', id: 'loop-weak', 'aria-labelledby': 'loop-weak-title' },
        h('header', { className: 'loop-section-head' },
          h('h2', { id: 'loop-weak-title' }, loopT('today.repair.title')),
          weak.length ? h('span', { className: 'loop-panel-meta' }, loopT('today.repair.meta', { count: weak.length })) : null),
        weak.length
          ? h(React.Fragment, null,
            h('div', { className: 'loop-skill-list' }, visible.map((skill, i) => h(WeakSkillRow, { key: skill.skillId, skill, index: i, busy, onCoach, onExtract, onOpenCourse, focusSignal: focusSkill && focusSkill.id === skill.skillId ? focusSkill.nonce : 0 }))),
            weak.length > 5 ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-more-btn', onClick: () => setShowAllSkills(v => !v) }, showAllSkills ? loopT('today.repair.less') : loopT('today.repair.all', { count: weak.length }), h(Icon, { name: 'chevron', size: 16 })) : null)
          : h('div', { className: 'loop-empty-inline' },
            h('p', { className: 'loop-empty-inline-title' }, overview.onboarding && overview.onboarding.hasEvidence ? loopT('today.empty.okTitle') : loopT('today.empty.needTitle')),
            h('p', null, overview.onboarding && overview.onboarding.hasEvidence ? loopT('today.empty.okBody') : loopT('today.empty.needBody')))),
      h(Clues, { overview })),
    h(LearnerProfile, { profile: overview.profile, busy, onSave: onSaveProfile, onTrap }));
}
