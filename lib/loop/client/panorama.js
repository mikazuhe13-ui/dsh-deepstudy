/* 全景驾驶舱：只读展示 overview 的全局投影 + 把行动交给 LoopRoot。
   不维护第二套学习状态；所有数字来自服务端同源投影，缺失字段按诚实空态处理。
   文案全部走 loopT（字典在 locale-strings.js），语言跟随宿主全局设置。 */

function panoNum(value) { return Number.isFinite(Number(value)) ? Number(value) : 0; }
function panoPercent(part, total) { return total > 0 ? Math.round((part / total) * 100) : 0; }
function panoDateParts(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}
function panoDateShort(dateStr) {
  const parts = panoDateParts(dateStr);
  return parts ? `${parts.m}/${parts.d}` : String(dateStr || '');
}
function panoDateLong(dateStr) {
  const parts = panoDateParts(dateStr);
  return parts ? loopT('pano.dateLong', { m: parts.m, d: parts.d }) : String(dateStr || '');
}
function panoWeekday(dateStr) {
  const parts = panoDateParts(dateStr);
  if (!parts) return '';
  const day = new Date(parts.y, parts.m - 1, parts.d).getDay();
  return loopT('weekday.' + day) || '';
}
function panoSourceText(source) { return source === 'variant' ? loopT('pano.source.variant') : loopT('pano.source.original'); }
function panoConfidenceText(confidence) {
  return confidence === 'unsure' ? loopT('pano.confidence.unsure') : confidence === 'sure' ? loopT('pano.confidence.sure') : loopT('today.skill.earlier');
}
function panoTierText(tier) {
  const code = { '已学完': 'learned', '学习中': 'learning', '未开始': 'new' }[tier];
  return loopT('tier.' + (code || 'new'));
}
function panoIsReadableTier(tier) { return tier === '已学完' || tier === '学习中' || tier === '未开始'; }

function panoRunTarget(target, actions) {
  if (!target || typeof target !== 'object') return;
  const handlers = actions || {};
  if (target.type === 'session') {
    if (target.mode === 'set' && target.setId) { if (typeof handlers.onContinueSet === 'function') handlers.onContinueSet(target.setId); return; }
    if (target.mode === 'due' || target.mode === 'check') { if (typeof handlers.onStart === 'function') handlers.onStart(target.mode); return; }
    return;
  }
  if (target.type === 'skill' && target.skillId) { if (typeof handlers.onOpenSkill === 'function') handlers.onOpenSkill(target.skillId); return; }
  if (target.type === 'course') {
    if (typeof handlers.onOpenCourse === 'function') handlers.onOpenCourse({ subjectSlug: target.subjectSlug || '', nodeId: target.nodeId || '', view: target.view || '' });
    return;
  }
  if (target.type === 'today') {
    if (typeof handlers.onNavigate === 'function') handlers.onNavigate('today', target.section ? { kind: 'section', section: target.section } : undefined);
    return;
  }
  if (target.type === 'courses') { if (typeof handlers.onNavigate === 'function') handlers.onNavigate('courses'); }
}

function panoTrailNodes(subject, weakSkills, onOpenCourse) {
  const nodes = subject && Array.isArray(subject.nodes) ? subject.nodes : [];
  const riskMap = loopNodeRisk(nodes, Array.isArray(weakSkills)
    ? weakSkills.filter(skill => skill && (!skill.subjectSlug || skill.subjectSlug === subject.slug)) : []);
  return nodes.map((node, index) => {
    const key = String(node.id || node.key || index);
    const riskInfo = riskMap.get(key) || null;
    const tierLabel = panoIsReadableTier(node.tier) ? panoTierText(node.tier) : loopT('tier.new');
    const readable = node.hasLesson !== false;
    // 颜色看原始 tier（loopNodeTone 认的是数据值），aria 用翻译后的标签
    const tone = readable ? loopNodeTone(node.tier, riskInfo) : 'unreadable';
    const riskText = riskInfo ? loopLevelText(riskInfo.level) : '';
    const aria = loopT('pano.node.aria', {
      subject: subject.title || loopT('pano.trail.untitledSubject'),
      node: node.title || loopT('pano.node.untitled'),
      status: tierLabel,
      risk: riskText ? loopT('pano.node.riskSep', { risk: riskText }) : '',
      noLesson: readable ? '' : loopT('pano.node.noLesson'),
    });
    return h('button', {
      key, type: 'button', className: 'loop-pano-trail-node pano-tone-' + tone, title: aria,
      'aria-label': aria, onClick: () => onOpenCourse({ subjectSlug: subject.slug, nodeId: node.id, view: 'desk' }),
    },
      h('span', { className: 'loop-pano-trail-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'loop-pano-trail-label' }, node.title || loopT('pano.node.untitled')));
  });
}

function PanoramaHero({ overview, onNavigate }) {
  const profile = overview.profile || {};
  const today = overview.today || {};
  const subjects = Array.isArray(overview.subjects) ? overview.subjects : [];
  const goal = typeof profile.goal === 'string' ? profile.goal.trim() : '';
  const days = typeof profile.daysToExam === 'number' ? profile.daysToExam : null;
  let examLine = '';
  if (profile.examDate) {
    examLine = loopT('pano.hero.exam', { date: profile.examDate }) + (days === null ? '' : days > 0 ? loopT('today.profile.daysLeft', { days }) : days === 0 ? loopT('today.profile.daysToday') : loopT('today.profile.daysPast', { days: -days }));
  }
  const dueNow = panoNum(today.dueNow);
  const answered = panoNum(today.answered);
  const totalNodes = subjects.reduce((sum, s) => sum + panoNum(s.total), 0);
  const learnedNodes = subjects.reduce((sum, s) => sum + panoNum(s.learned), 0);
  const active = Boolean(profile.configured || goal || profile.examDate || profile.explanationStyle);
  return h('section', { className: 'loop-pano-hero', 'aria-label': loopT('pano.hero.kicker') },
    h('div', { className: 'loop-pano-hero-copy' },
      h('h2', { id: 'loop-pano-goal', className: 'loop-pano-goal' }, goal || loopT('pano.hero.facts', { learned: learnedNodes, total: totalNodes })),
      examLine ? h('p', { className: 'loop-pano-exam' }, examLine) : null,
      goal ? h('p', { className: 'loop-pano-hero-facts' }, loopT('pano.hero.facts', { learned: learnedNodes, total: totalNodes })) : null,
      h('div', { className: 'loop-pano-hero-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onNavigate('today', { kind: 'section', section: 'profile' }) }, h(Icon, { name: 'edit', size: 16 }), active ? loopT('pano.hero.edit') : loopT('pano.hero.fill')))),
    h('aside', { className: 'loop-pano-compass', 'aria-label': loopT('pano.compass.aria') },
      h('p', { className: 'loop-pano-compass-date' }, todayLine()),
      dueNow || overview.onboarding?.hasEvidence ? h('strong', { className: 'loop-pano-compass-due' },
        dueNow ? loopT('pano.hero.due', { count: dueNow }) : loopT('pano.hero.clear')) : null,
      h('p', { className: 'loop-pano-compass-note' }, loopT('pano.compass.answered', { count: answered }))));
}

function NextActionCard({ action, busy, onRun }) {
  if (!action || typeof action !== 'object') return null;
  const alternatives = Array.isArray(action.alternatives) ? action.alternatives.slice(0, 2) : [];
  return h('section', { className: 'loop-pano-next', 'aria-labelledby': 'loop-pano-next-title' },
    h('div', { className: 'loop-pano-next-main' },
      h('p', { className: 'loop-kicker' }, loopT('today.nextup')),
      h('h2', { id: 'loop-pano-next-title' }, action.title || loopT('pano.next.fallback')),
      action.reason ? h('p', { className: 'loop-pano-next-reason' }, action.reason) : null,
      alternatives.length ? h('div', { className: 'loop-pano-next-alts' },
        h('span', { className: 'loop-pano-next-alts-label' }, loopT('pano.next.also')),
        alternatives.map((alt, index) => h('button', {
          key: (alt.kind || 'alt') + '-' + index, type: 'button', className: 'loop-pano-alt',
          disabled: Boolean(busy), title: alt.reason || '', 'aria-label': loopT('pano.next.altAria', { title: alt.title || loopT('pano.next.altFallback'), reason: alt.reason || '' }),
          onClick: () => onRun(alt.target),
        }, alt.title || alt.ctaLabel || loopT('pano.next.altFallbackShort'), h(Icon, { name: 'arrow', size: 14 })))) : null),
    h('div', { className: 'loop-pano-next-side' },
      h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', title: loopT('pano.next.foot'), disabled: Boolean(busy), onClick: () => onRun(action.target) },
        busy ? loopT('today.review.preparing') : (action.ctaLabel || loopT('pano.next.start')), h(Icon, { name: 'arrow', size: 19 }))));
}

function SubjectProgress({ subjects, weakSkills, onOpenCourse, onNavigate }) {
  const list = Array.isArray(subjects) ? subjects : [];
  return h('section', { className: 'loop-pano-section loop-pano-subjects', 'aria-labelledby': 'loop-pano-subjects-title' },
    h('header', { className: 'loop-pano-section-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.subjects.kicker')),
        h('h2', { id: 'loop-pano-subjects-title' }, loopT('pano.subjects.title'))),
      h('span', { className: 'loop-pano-meta' }, loopT('pano.subjects.meta'))),
    list.length
      ? h('div', { className: 'loop-pano-subject-list' }, list.map(subject => {
        const total = panoNum(subject.total);
        const learned = panoNum(subject.learned);
        const learning = panoNum(subject.learning);
        const notStarted = panoNum(subject.notStarted);
        const due = panoNum(subject.dueCount);
        const high = panoNum(subject.highCount);
        const consolidate = panoNum(subject.consolidateCount);
        const next = subject.nextNode && subject.nextNode.id ? subject.nextNode : null;
        const nodes = Array.isArray(subject.nodes) ? subject.nodes : [];
        const unreadable = nodes.filter(n => !n.hasLesson).length;
        const trailNodes = panoTrailNodes(subject, weakSkills, onOpenCourse);
        const goWeak = () => onNavigate('today', { kind: 'section', section: 'weak' });
        const goDue = () => onNavigate('today', { kind: 'section', section: 'hero' });
        const title = subject.title || loopT('pano.subject.untitled');
        const barLabel = total
          ? loopT('pano.subject.barAria', { title, learned, learning, notStarted, total })
          : loopT('pano.subject.barEmpty', { title });
        return h('article', { key: subject.slug || subject.title, className: 'loop-pano-subject' },
          h('div', { className: 'loop-pano-subject-head' },
            h('div', { className: 'loop-pano-subject-heading' },
              h('div', { className: 'loop-pano-subject-name-row' },
                h('h3', null, title),
                subject.status ? h('span', { className: 'loop-pano-subject-status' }, subject.status) : null),
              subject.goal ? h('p', { className: 'loop-pano-subject-goal' }, subject.goal) : null),
            h('div', { className: 'loop-pano-subject-actions' },
              next ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', onClick: () => onOpenCourse({ subjectSlug: subject.slug, nodeId: next.id }) }, loopT('pano.subject.continue'), h(Icon, { name: 'arrow', size: 16 })) : null,
              total > 0 ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onOpenCourse({ subjectSlug: subject.slug, view: 'graph' }) }, loopT('pano.subject.graph')) : null,
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => onOpenCourse({ subjectSlug: subject.slug }) }, loopT('pano.subject.course')))),
          h('div', { className: 'loop-pano-subject-progress' },
            h('div', { className: 'loop-pano-subject-bar', role: 'img', 'aria-label': barLabel },
              learned > 0 ? h('span', { className: 'is-learned', style: { width: panoPercent(learned, total) + '%' } }) : null,
              learning > 0 ? h('span', { className: 'is-learning', style: { width: panoPercent(learning, total) + '%' } }) : null,
              notStarted > 0 ? h('span', { className: 'is-new', style: { width: panoPercent(notStarted, total) + '%' } }) : null),
            h('span', { className: 'loop-pano-subject-count' }, total ? loopT('pano.subject.count', { learned, total }) : loopT('pano.subject.noNodes'))),
          h('div', { className: 'loop-pano-subject-meta' },
            h('span', { className: 'loop-pano-subject-legend' }, loopT('pano.subject.legend', { learned, learning, notStarted })),
            next
              ? h('span', { className: 'loop-pano-next-node' }, h('span', null, loopT('pano.subject.next')), h('strong', null, next.title || loopT('pano.node.untitled')))
              : h('span', { className: 'loop-pano-next-node is-empty' }, h('span', null, loopT('pano.subject.next')), h('strong', null, total ? loopT('pano.subject.nextEmpty') : loopT('pano.subject.nextNone')), unreadable > 0 ? h('small', { title: loopT('pano.subject.unreadableTip') }, loopT('pano.subject.unreadable', { count: unreadable })) : null)),
          trailNodes.length ? h('details', { className: 'loop-pano-route', open: trailNodes.length <= 5 && list.length <= 3 },
            h('summary', null, loopT('course.page.treeAria'), ' · ', loopT('course.page.nodeCount', { count: trailNodes.length })),
            h('div', { className: 'loop-pano-subject-trail', role: 'group', 'aria-label': loopT('pano.subject.trailAria', { title }) }, trailNodes)) : null,
          h('div', { className: 'loop-pano-recall' },
            h('span', { className: 'loop-pano-recall-label' }, loopT('pano.subject.recall')),
            due > 0 ? h('button', { type: 'button', className: 'loop-pano-recall-action', title: loopT('pano.subject.dueTitle', { count: due }), 'aria-label': loopT('pano.subject.dueAria', { count: due }), onClick: goDue }, h(Pill, { tone: 'amber' }, loopT('pano.subject.duePill', { count: due }))) : h('span', { className: 'loop-pano-recall-none', title: loopT('pano.subject.noneDueTitle') }, loopT('pano.subject.noneDue')),
            high > 0 ? h('button', { type: 'button', className: 'loop-pano-recall-action', title: loopT('pano.subject.highTitle', { count: high }), 'aria-label': loopT('pano.subject.highAria', { count: high }), onClick: goWeak }, h(Pill, { tone: 'rose' }, loopT('pano.subject.highPill', { count: high }))) : null,
            consolidate > 0 ? h('button', { type: 'button', className: 'loop-pano-recall-action', title: loopT('pano.subject.consolidateTitle', { count: consolidate }), 'aria-label': loopT('pano.subject.consolidateAria', { count: consolidate }), onClick: goWeak }, h(Pill, { tone: 'amber' }, loopT('pano.subject.consolidatePill', { count: consolidate }))) : null,
            high === 0 && consolidate === 0 ? h('span', { className: 'loop-pano-recall-none', title: loopT('pano.subject.noRiskTitle') }, loopT('pano.subject.noRisk')) : null,
            h('span', { className: 'loop-pano-recall-evidence' }, loopT('pano.subject.evidence', { count: panoNum(subject.evidenceCount) }))));
      }))
      : h('div', { className: 'loop-pano-empty' },
        h('strong', null, loopT('pano.empty.noCourses')),
        h('p', null, loopT('pano.empty.noCoursesBody')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onNavigate('courses') }, loopT('pano.trail.go'))));
}

function RhythmPanel({ overview, onNavigate }) {
  const analytics = overview.analytics && typeof overview.analytics === 'object' ? overview.analytics : {};
  const totals = analytics.totals && typeof analytics.totals === 'object' ? analytics.totals : {};
  const daily = Array.isArray(analytics.daily) ? analytics.daily : [];
  const forecast = Array.isArray(overview.forecast) ? overview.forecast : [];
  const answered = panoNum(totals.answered);
  const correct = panoNum(totals.correct);
  const accuracy = totals.accuracy === null || totals.accuracy === undefined ? null : panoNum(totals.accuracy);
  const sureAccuracy = totals.sureAccuracy === null || totals.sureAccuracy === undefined ? null : panoNum(totals.sureAccuracy);
  const activeDays = panoNum(totals.activeDays);
  const max = Math.max(1, ...daily.map(d => panoNum(d.answered)));
  const ariaSummary = daily.length
    ? loopT('pano.rhythm.summary', {
      days: daily.length,
      answered,
      accuracy: accuracy === null ? loopT('pano.rhythm.none') : accuracy + '%',
      sure: sureAccuracy === null ? loopT('pano.rhythm.none') : sureAccuracy + '%',
      active: activeDays,
    })
    : loopT('pano.rhythm.summaryNone');
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() + i);
    return { key: isoDay(d), count: panoNum(forecast[i]), isToday: i === 0, day: i === 0 ? loopT('today.today') : weekdayShort(d), date: `${d.getMonth() + 1}/${d.getDate()}` };
  });
  const fmax = Math.max(1, ...days.map(d => d.count));
  return h('section', { className: 'loop-pano-section loop-pano-rhythm', 'aria-labelledby': 'loop-pano-rhythm-title' },
    h('header', { className: 'loop-pano-section-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.rhythm.kicker')),
        h('h2', { id: 'loop-pano-rhythm-title' }, loopT('pano.rhythm.title'))),
      h('span', { className: 'loop-pano-meta' }, daily.length ? `${panoDateLong(daily[0].date)} — ${panoDateLong(daily[daily.length - 1].date)}` : loopT('pano.rhythm.range'))),
    h('div', { className: 'loop-pano-metrics' },
      h('div', null, h('strong', null, String(answered)), h('span', null, loopT('pano.rhythm.answered'))),
      h('div', null, h('strong', null, accuracy === null ? '—' : accuracy + '%'), h('span', null, loopT('pano.rhythm.accuracy'))),
      h('div', null, h('strong', null, sureAccuracy === null ? '—' : sureAccuracy + '%'), h('span', { title: loopT('pano.rhythm.sureTitle') }, loopT('pano.rhythm.sure'))),
      h('div', null, h('strong', null, String(activeDays)), h('span', null, loopT('pano.rhythm.active')))),
    answered === 0
      ? h('div', { className: 'loop-pano-empty loop-pano-rhythm-empty' },
        h('strong', null, loopT('pano.rhythm.emptyTitle')),
        h('p', null, loopT('pano.rhythm.emptyBody')),
        typeof onNavigate === 'function' ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onNavigate('today') }, loopT('pano.rhythm.goToday')) : null)
      : h('div', { className: 'loop-pano-rhythm-grid' },
        h('div', { className: 'loop-pano-rhythm-main' },
          h('div', { className: 'loop-pano-daybars', role: 'img', 'aria-label': ariaSummary },
            daily.map(day => {
              const a = panoNum(day.answered); const c = panoNum(day.correct);
              const tone = a === 0 ? 'zero' : c === a ? 'good' : c === 0 ? 'miss' : 'mixed';
              const height = a === 0 ? 4 : Math.max(9, Math.round((a / max) * 68));
              return h('span', { key: day.date, className: 'loop-pano-day is-' + tone, style: { height: height + 'px' }, title: loopT('pano.rhythm.dayTooltip', { date: panoDateLong(day.date), answered: a, correct: c }), 'aria-hidden': 'true' });
            })),
          h('div', { className: 'loop-pano-dayaxis', 'aria-hidden': 'true' },
            daily.length ? h('span', null, panoDateShort(daily[0].date)) : null,
            daily.length > 14 ? h('span', null, panoDateShort(daily[Math.floor(daily.length / 2)].date)) : null,
            daily.length ? h('span', null, loopT('today.today')) : null),
          h('div', { className: 'loop-pano-rhythm-caption' }, loopT('pano.rhythm.caption'))),
        h('div', { className: 'loop-pano-forecast' },
          h('h3', null, loopT('pano.rhythm.forecast')),
          h('div', { className: 'loop-pano-forecast-cols', role: 'list', 'aria-label': loopT('pano.rhythm.forecastAria') },
            days.map(d => h('div', { key: d.key, role: 'listitem', className: 'loop-pano-forecast-col' + (d.count === 0 ? ' is-empty' : '') + (d.isToday ? ' is-today' : ''), 'aria-label': loopT('today.rhythm.itemAria', { date: d.date, day: d.day, count: d.count }) },
              h('span', { className: 'loop-pano-forecast-count' }, d.count || '·'),
              h('span', { className: 'loop-pano-forecast-bar', style: { height: Math.round(5 + (d.count / fmax) * 34) + 'px' }, 'aria-hidden': 'true' }),
              h('span', { className: 'loop-pano-forecast-day' }, d.day)))))),
    daily.length ? h('details', { className: 'loop-pano-details' },
      h('summary', null, loopT('pano.rhythm.details')),
      h('div', { className: 'loop-pano-tablewrap', tabIndex: 0, role: 'region', 'aria-label': loopT('pano.rhythm.tableAria') },
        h('table', { className: 'loop-pano-table' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, loopT('pano.rhythm.date')), h('th', { scope: 'col' }, loopT('pano.rhythm.answered')), h('th', { scope: 'col' }, loopT('pano.rhythm.correct')), h('th', { scope: 'col' }, loopT('pano.rhythm.accuracy')))),
          h('tbody', null, daily.map((day, i) => {
            const a = panoNum(day.answered); const c = panoNum(day.correct);
            return h('tr', { key: day.date, className: i === daily.length - 1 ? 'is-today' : '' },
              h('td', null, `${panoDateLong(day.date)} ${panoWeekday(day.date)}`),
              h('td', null, String(a)), h('td', null, String(c)), h('td', null, a ? Math.round((c / a) * 100) + '%' : '—'));
          }))))) : null,
    h('details', { className: 'loop-pano-details' },
      h('summary', null, loopT('pano.rhythm.defsSummary')),
      h('ul', { className: 'loop-pano-defs' },
        h('li', null, loopT('pano.rhythm.def1')),
        h('li', null, loopT('pano.rhythm.def2')),
        h('li', null, loopT('pano.rhythm.def3')),
        h('li', null, loopT('pano.rhythm.def4')))));
}

function RecentFootprints({ overview, onOpenSkill }) {
  const attempts = Array.isArray(overview.recentAttempts) ? overview.recentAttempts : [];
  const weakIds = new Set((Array.isArray(overview.weakSkills) ? overview.weakSkills : []).map(s => s && s.skillId).filter(Boolean));
  return h('section', { className: 'loop-pano-section loop-pano-footprints', 'aria-labelledby': 'loop-pano-footprints-title' },
    h('header', { className: 'loop-pano-section-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.trace.kicker')),
        h('h2', { id: 'loop-pano-footprints-title' }, loopT('pano.trace.title'))),
      h('span', { className: 'loop-pano-meta' }, attempts.length ? loopT('pano.trace.meta', { count: attempts.length }) : loopT('pano.trace.none'))),
    attempts.length
      ? h('div', { className: 'loop-pano-attempts' }, attempts.map((a, index) => {
        const interactive = Boolean(a.skillId && weakIds.has(a.skillId));
        const meta = [dateTimeText(a.at), [a.subject, a.nodeTitle].filter(Boolean).join(' › '), panoSourceText(a.source), panoConfidenceText(a.confidence)].filter(Boolean).join(' · ');
        const content = [
          h('span', { key: 'mark', className: 'loop-pano-attempt-mark ' + (a.correct ? 'ok' : 'miss') }, h(Icon, { name: a.correct ? 'check' : 'close', size: 15 }), a.correct ? loopT('today.skill.right') : loopT('today.skill.wrong')),
          h('span', { key: 'copy', className: 'loop-pano-attempt-copy' },
            h('strong', { className: 'loop-pano-attempt-q' }, a.question || loopT('pano.trace.noQuestion')),
            h('span', { className: 'loop-pano-attempt-meta' }, meta)),
          interactive ? h(Icon, { key: 'arrow', name: 'chevron', size: 16, className: 'loop-pano-attempt-arrow' }) : null,
        ];
        return interactive
          ? h('button', { key: `${a.at || 'attempt'}-${index}`, type: 'button', className: 'loop-pano-attempt is-link', onClick: () => onOpenSkill(a.skillId), 'aria-label': loopT('pano.trace.openAria', { title: a.skillTitle || loopT('today.skill.untitled'), question: a.question || '' }) }, content)
          : h('div', { key: `${a.at || 'attempt'}-${index}`, className: 'loop-pano-attempt' }, content);
      }))
      : h('div', { className: 'loop-pano-empty' },
        h('strong', null, loopT('pano.trace.emptyTitle')),
        h('p', null, loopT('pano.trace.emptyBody'))),
    attempts.length ? h('p', { className: 'loop-pano-footprint-note' }, loopT('pano.trace.note')) : null);
}

function RecentNotes({ active, onOpenNote, onNavigate }) {
  const [state, setState] = useState({ loading: true, error: '', notes: [] });
  const [reloadTick, setReloadTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    let stale = false;
    setState(prev => ({ ...prev, loading: true, error: '' }));
    notesApi().then(body => {
      if (stale) return;
      const resources = body && body.resources && typeof body.resources === 'object' ? Object.values(body.resources) : [];
      const notes = resources.filter(n => n && n.type === 'note' && n.trashed !== true).slice(0, 3);
      setState({ loading: false, error: '', notes });
    }).catch(error => {
      if (!stale) setState(prev => ({ ...prev, loading: false, error: errorText(error) }));
    });
    return () => { stale = true; };
  }, [active, reloadTick]);
  return h('section', { className: 'loop-pano-section loop-pano-notes', 'aria-labelledby': 'loop-pano-notes-title' },
    h('header', { className: 'loop-pano-section-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.notes.kicker')),
        h('h2', { id: 'loop-pano-notes-title' }, loopT('pano.notes.title'))),
      h('span', { className: 'loop-pano-meta' }, loopT('pano.notes.meta'))),
    state.loading
      ? h('div', { className: 'loop-pano-notes-state' }, h(Spinner, { label: loopT('pano.notes.loading') }))
      : state.error
        ? h('div', { className: 'loop-pano-notes-state', role: 'alert' }, h('p', null, loopT('pano.notes.error') + state.error), h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => setReloadTick(n => n + 1) }, loopT('today.retryShort')))
        : state.notes.length
          ? h(React.Fragment, null,
            h('div', { className: 'loop-pano-note-list' }, state.notes.map(n => {
              const snippet = noteSnippet(n.markdown || '');
              const short = [...snippet].slice(0, 80).join('') + ([...snippet].length > 80 ? '…' : '');
              return h('button', { key: n.id, type: 'button', className: 'loop-pano-note', onClick: () => onOpenNote(n.id), 'aria-label': loopT('pano.notes.openAria', { title: n.title || loopT('pano.notes.untitled') }) },
                h('strong', null, n.title || loopT('pano.notes.untitled')), h('span', null, short));
            })),
            h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-pano-note-more', onClick: () => onNavigate('notes') }, loopT('pano.notes.more'), h(Icon, { name: 'arrow', size: 16 })))
          : h('div', { className: 'loop-pano-empty' },
            h('strong', null, loopT('pano.notes.emptyTitle')),
            h('p', null, loopT('pano.notes.emptyBody')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onNavigate('notes') }, loopT('pano.notes.write'))),
    h('p', { className: 'loop-pano-notes-note' }, loopT('pano.notes.foot')));
}

function AtlasMap({ subjects, weakSkills, defaultSlug, onOpenCourse }) {
  const list = Array.isArray(subjects) ? subjects : [];
  const [mapSlug, setMapSlug] = useState(defaultSlug || '');
  const subject = list.find(s => s.slug === mapSlug) || list[0] || null;
  const nodes = subject && Array.isArray(subject.nodes) ? subject.nodes : [];
  const subjectWeak = subject ? (Array.isArray(weakSkills) ? weakSkills : []).filter(w => w && (!w.subjectSlug || w.subjectSlug === subject.slug)) : [];
  return h('section', { className: 'loop-pano-section loop-pano-map', 'aria-labelledby': 'loop-pano-map-title' },
    h('header', { className: 'loop-pano-section-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.map.kicker')),
        h('h2', { id: 'loop-pano-map-title' }, loopT('pano.map.title'))),
      h('span', { className: 'loop-pano-meta' }, loopT('pano.map.meta'))),
    list.length
      ? h(React.Fragment, null,
        h('div', { className: 'loop-pano-map-tabs', role: 'group', 'aria-label': loopT('pano.map.tabsAria') }, list.map(s => h('button', {
          key: s.slug || s.title, type: 'button', className: 'loop-pano-map-tab' + (subject && s.slug === subject.slug ? ' is-active' : ''), 'aria-pressed': subject && s.slug === subject.slug ? 'true' : 'false', onClick: () => setMapSlug(s.slug || ''),
        }, s.title || loopT('pano.subject.untitled')))),
        nodes.length
          ? h('div', { className: 'loop-pano-map-body' }, h(KnowledgeGraph, { key: subject.slug, subjectSlug: subject.slug, nodes, weakSkills: subjectWeak, onOpen: nodeId => onOpenCourse({ subjectSlug: subject.slug, nodeId, view: 'desk' }) }))
          : h('div', { className: 'loop-pano-empty' }, h('strong', null, loopT('pano.map.emptyNodes')), h('p', null, loopT('pano.map.emptyNodesBody'))))
      : h('div', { className: 'loop-pano-empty' }, h('strong', null, loopT('pano.map.empty')), h('p', null, loopT('pano.map.emptyBody'))));
}

/* 今日计划：把「现在该做什么」按分钟拆开——复习 → 新课 → 练习 → 项目 → 收尾。
   段落与分钟都由宿主按真实待办派生（lib/loop/mastery.ts）；这里只排版与选第一个动作。
   没有待办时整块不出现：宁可少一块，也不摆一排空任务。 */
const PLAN_ORDER = ['review', 'lesson', 'practice', 'project', 'summary'];

function TodayPlanCard({ plan, mastery, busy, nextAction, onStart, onNavigate, dueCards }) {
  const segments = plan && Array.isArray(plan.segments) ? plan.segments.slice().sort((a, b) => PLAN_ORDER.indexOf(a.id) - PLAN_ORDER.indexOf(b.id)) : [];
  const minutes = Number(plan?.plannedMinutes ?? plan?.minutes) || 0;
  const counts = { l0: 0, learning: 0, solid: 0 };
  for (const subject of Array.isArray(mastery) ? mastery : []) {
    const c = subject && subject.counts ? subject.counts : null;
    if (!c) continue;
    counts.l0 += Number(c.L0) || 0;
    counts.learning += (Number(c.L1) || 0) + (Number(c.L2) || 0);
    counts.solid += (Number(c.L3) || 0) + (Number(c.L4) || 0) + (Number(c.L5) || 0);
  }
  if (!segments.length) return null;
  // The next-action card already starts the recommended review or lesson.
  const review = segments.some(segment => segment.id === 'review');
  const target = nextAction?.target;
  const sameAction = review ? target?.mode === 'due' : target?.type === 'course' || target?.type === 'courses';
  return h('section', { className: 'loop-plan-card', 'aria-labelledby': 'loop-plan-card-title' },
    h('header', { className: 'loop-plan-card-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('pano.plan.kicker')),
        h('h2', { id: 'loop-plan-card-title' }, loopT('pano.plan.title', { minutes }))),
      h('div', { className: 'loop-plan-card-mastery', role: 'group', 'aria-label': loopT('pano.plan.masteryAria') },
        h('span', { title: loopT('pano.mastery.solidTitle') }, loopT('pano.mastery.solid'), h('strong', null, String(counts.solid))),
        h('span', { title: loopT('pano.mastery.learningTitle') }, loopT('pano.mastery.learning'), h('strong', null, String(counts.learning))),
        h('span', { title: loopT('pano.mastery.newTitle') }, loopT('pano.mastery.new'), h('strong', null, String(counts.l0))))),
    h('ol', { className: 'loop-plan-card-list' }, segments.map((segment, index) => h('li', { key: segment.id + index },
      h('span', { className: 'loop-plan-card-num', 'aria-hidden': 'true' }, String(index + 1).padStart(2, '0')),
      h('span', { className: 'loop-plan-card-label' }, loopT('pano.plan.' + segment.id)),
      segment.count ? h('em', { className: 'loop-plan-card-count' }, loopT('pano.plan.count', { count: segment.count })) : null,
      segment.id === 'review' && Number(dueCards) > 0 ? h('em', { className: 'loop-plan-card-count' }, loopT('pano.plan.dueCards', { count: Number(dueCards) })) : null,
      h('span', { className: 'loop-plan-card-minutes' }, loopT('pano.plan.minutes', { minutes: segment.minutes }))))),
    !sameAction ? h('div', { className: 'loop-plan-card-actions' },
      h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: Boolean(busy), onClick: () => review ? onStart('due') : onNavigate('courses') },
        review ? loopT('today.review.dueCta') : loopT('pano.trail.go'), h(Icon, { name: 'arrow', size: 16 }))) : null);
}

/* 错题本：按「节点 × 错误类型」细分——同一节里粗心与概念不清各占一行。
   归因在宿主（lib/loop/mastery.ts#classifyError），这里只排版；没有错题时整块不出现。 */
function MistakeBookCard({ onOpenCourse, onNavigate, onPractice, busy, limit = 4, emptyView = false }) {
  const area = loopGetActiveArea();
  const [state, setState] = useState({ loading: true, groups: [] });
  useEffect(() => {
    let generation = 0;
    const load = async () => {
      if (area !== loopGetActiveArea()) return;
      const current = ++generation;
      try {
        const body = await loopCall('mistakes');
        if (generation !== current) return;
        if (Array.isArray(body?.groups)) { setState({ area, groups: body.groups }); return; }
      } catch { /* A failed read is not an empty mistake book. */ }
      if (generation === current) setState({ area, retry: () => { setState({ loading: true }); load(); } });
    };
    load();
    const unsubscribe = subscribeLoopOverview(load);
    return () => { generation++; unsubscribe(); };
  }, [area]);
  if (state.loading || state.area !== area) return emptyView ? h('div', { className: 'loop-practice-loading' }, h(Spinner, { label: loopT('practice.loading') })) : null;
  if (state.retry) return h('div', { className: 'loop-refresh-warning', role: 'alert' }, h(InlineNotice, { tone: 'warn' },
    loopT('study.retryMistakes'), h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: state.retry }, loopT('today.retryShort'))));
  if (!state.groups.length) {
    // 练习页的错题本页签没有别的内容，空着会让人以为坏了；全景页的卡片则整块让位。
    return emptyView
      ? h('div', { className: 'loop-empty-inline' },
        h('p', { className: 'loop-empty-inline-title' }, loopT('pano.mistakes.emptyTitle')),
        h('p', null, loopT('pano.mistakes.emptyBody')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: () => onNavigate('today') }, loopT('course.goToday')))
      : null;
  }
  const shown = limit > 0 ? state.groups.slice(0, limit) : state.groups;
  const titleId = emptyView ? 'loop-practice-mistake-title' : 'loop-mistake-title';
  return h('section', { className: 'loop-mistake-card', 'aria-labelledby': titleId },
    h('header', { className: 'loop-mistake-head' },
      h('h2', { id: titleId }, loopT('pano.mistakes.title', { count: state.groups.length })),
      h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => onNavigate(emptyView ? 'today' : 'practice') }, emptyView ? loopT('course.goToday') : loopT('pano.mistakes.practice'), h(Icon, { name: 'arrow', size: 16 }))),
    h('ul', { className: 'loop-mistake-list' }, shown.map(group => {
      const key = group.subjectSlug + '::' + group.nodeId + '::' + group.kind;
      const working = busy === 'mistake:' + group.nodeId + ':' + group.kind;
      return h('li', { key, className: 'loop-mistake-item' },
        h('button', { type: 'button', className: 'loop-mistake-row', onClick: () => onOpenCourse({ subjectSlug: group.subjectSlug, nodeId: group.nodeId, view: 'desk' }) },
          h('span', { className: 'loop-mistake-kind' }, loopT('error.kind.' + group.kind)),
          h('span', { className: 'loop-mistake-body' },
            h('strong', null, group.subjectTitle ? group.subjectTitle + ' · ' : '', group.nodeTitle || loopT('pano.node.untitled')),
            group.lastQuestion ? h('small', null, group.lastQuestion) : null),
          h('em', null, loopT('pano.mistakes.count', { count: group.count, wrongs: group.wrongs })),
          h(Icon, { name: 'arrow', size: 16 })),
        typeof onPractice === 'function' ? h('button', {
          type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm loop-mistake-gen',
          disabled: Boolean(busy), onClick: () => onPractice(group),
        }, working ? loopT('pano.mistakes.generating') : loopT('pano.mistakes.generate')) : null);
    })));
}

function FirstCourseGuide({ onOpenCourse, onNavigate }) {
  return h('section', { className: 'loop-plan-card loop-welcome', 'aria-labelledby': 'loop-welcome-title' },
    h('p', { className: 'loop-kicker' }, loopT('course.start.kicker')),
    h('h2', { id: 'loop-welcome-title' }, loopT('setup.welcome')),
    h('p', null, loopT('setup.intro')),
    h('div', { className: 'loop-welcome-actions' },
      h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => onOpenCourse({ view: 'start' }) },
        h(Icon, { name: 'plus', size: 16 }), loopT('course.page.newSubject')),
      h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: () => onNavigate('today', { kind: 'section', section: 'profile' }) }, loopT('setup.profile'))),
    h('small', null, loopT('setup.host')),
    h('ol', null,
      h('li', null, h('strong', null, loopT('setup.step1')), h('p', null, loopT('setup.hint1'))),
      h('li', null, h('strong', null, loopT('setup.step2')), h('p', null, loopT('setup.hint2'))),
      h('li', null, h('strong', null, loopT('setup.step3')), h('p', null, loopT('setup.hint3')))));
}

function PanoramaView({ overview, loading, error, active, busy, actionError, onReload, onStart, onContinueSet, onOpenSkill, onOpenCourse, onOpenNote, onNavigate, onMistakePractice }) {
  if (!overview && loading) return h('div', { className: 'loop-pano loop-state-page' }, h(Spinner, { label: loopT('pano.loading') }));
  if (!overview && error) return h('div', { className: 'loop-pano loop-state-page' }, h(InlineNotice, { tone: 'error' },
    h('strong', null, loopT('pano.loadFailed')), h('p', null, error), h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: onReload }, loopT('today.retry'))));
  if (!overview) return null;
  const subjects = Array.isArray(overview.subjects) ? overview.subjects : [];
  const weakSkills = Array.isArray(overview.weakSkills) ? overview.weakSkills : [];
  const warnings = Array.isArray(overview.warnings) ? overview.warnings : [];
  const next = overview.nextAction && typeof overview.nextAction === 'object' ? overview.nextAction : null;
  const actions = { onStart, onContinueSet, onOpenSkill, onOpenCourse, onNavigate };
  const showRhythm = subjects.length || overview.onboarding?.hasEvidence || overview.recentAttempts?.length
    || overview.analytics?.totals?.answered || overview.forecast?.some(item => countOf(item) > 0);
  const go = target => panoRunTarget(target, actions);
  let mapDefault = '';
  if (next && next.target && next.target.type === 'course' && next.target.subjectSlug) mapDefault = next.target.subjectSlug;
  else if (next && next.target && next.target.type === 'skill') { const hit = weakSkills.find(w => w.skillId === next.target.skillId); if (hit && hit.subjectSlug) mapDefault = hit.subjectSlug; }
  return h('div', { className: 'loop-pano' },
    error ? h('div', { className: 'loop-refresh-warning', role: 'status' }, h(InlineNotice, { tone: 'warn' }, h('span', null, loopT('today.stale'), error), h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: onReload }, loopT('today.retryShort')))) : null,
    warnings.length ? h('div', { className: 'loop-warning-line', role: 'status' }, h(Icon, { name: 'alert', size: 17 }), h('span', null, loopT('today.warnings', { count: warnings.length }))) : null,
    actionError ? h(InlineNotice, { tone: 'error' }, actionError) : null,
    subjects.length && next ? h(NextActionCard, { action: next, busy, onRun: go }) : null,
    !subjects.length && !warnings.length && !error
      ? h(FirstCourseGuide, { onOpenCourse, onNavigate })
      : h(PanoramaHero, { overview, onNavigate }),
    h(TodayPlanCard, {
      plan: overview.todayPlan, mastery: overview.mastery, busy, nextAction: next,
      dueCards: overview.today && overview.today.dueCards,
      onStart, onNavigate,
    }),
    h(MistakeBookCard, { onOpenCourse, onNavigate, onPractice: onMistakePractice, busy }),
    subjects.length ? h(SubjectProgress, { subjects, weakSkills, onOpenCourse, onNavigate }) : null,
    showRhythm ? h('div', { className: 'loop-pano-grid loop-pano-grid-rhythm' },
      h(RhythmPanel, { overview, onNavigate }),
      h(RecentFootprints, { overview, onOpenSkill })) : null,
    h('div', { className: subjects.length ? 'loop-pano-grid loop-pano-grid-map' : 'loop-pano-grid' },
      subjects.length ? h(AtlasMap, { subjects, weakSkills, defaultSlug: mapDefault, onOpenCourse }) : null,
      h(RecentNotes, { active, onOpenNote, onNavigate })),
    h(Clues, { overview, idPrefix: 'loop-pano' }));
}
