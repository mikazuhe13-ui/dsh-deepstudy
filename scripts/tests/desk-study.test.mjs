import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { chooseNextAction } from '../../lib/loop/cockpit.ts';
import { loopNodeRisk, loopNodeTone } from '../../lib/loop/client/graph-layout.js';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

// Exercise the unbundled components at the same h() boundary as loop-courses-unit.
const source = ['today', 'panorama', 'practice', 'courses'].map(file =>
  readFileSync(new URL(`../../lib/loop/client/${file}.js`, import.meta.url), 'utf8')).join('\n');
function client(dictionary = LOOP_ZH, inject = {}) {
  const env = {
    h: (tag, props, ...kids) => ({ tag, props: props || {}, kids: kids.flat().filter(k => k != null && k !== false) }),
    loopT: (key, args = {}) => (dictionary[key] || key).replace(/\{(\w+)\}/g, (_, name) => args[name]),
    loopNodeRisk, loopNodeTone, loopLevelText: value => value, todayLine: () => '12/27',
    React: { Fragment: 'fragment' }, Icon: 'icon', Pill: 'pill', Spinner: 'spinner', InlineNotice: 'notice',
    useState: x => [typeof x === 'function' ? x() : x, () => {}], useEffect: () => {},
    readPrefs: () => ({}), window: { addEventListener() {}, removeEventListener() {} },
    ...inject,
  };
  return new Function(...Object.keys(env), source + `\nreturn { PanoramaView, PanoramaHero, NextActionCard,
    TodayNextUp, ReviewCard, PracticeView, MistakeBookCard, CourseNodeList, LessonAcceptance, LessonOutline,
    panoTrailNodes, OpenSetCard, ReviewPlan: TodayPlanCard, courseMasteryFor, requestCourseMastery };`)(...Object.values(env));
}
const all = tree => !tree || !tree.kids ? [] : [tree, ...tree.kids.flatMap(all)];
const byClass = (tree, name) => all(tree).filter(el => el.props.className?.split(' ').includes(name));
const text = tree => tree?.kids ? tree.kids.map(text).join('') : String(tree ?? '');
const subject = { slug: 'os', title: '操作系统基础', total: 3, learned: 1, nodes: [
  { id: 'machine', number: '0001', title: '机器在同时发生什么', tier: '已学完', lesson_md: '正文', hasLesson: true },
  { id: 'memory', title: '进程的地址空间', tier: '未开始', hasLesson: false },
  { id: 'syscall', title: '系统调用', tier: '学习中', objective: '理解调用顺序', problem: '理解调用顺序', hasLesson: false },
] };

test('overview leads with the actual action, not a second complete copy of the course trail', () => {
  const ui = client();
  const today = { dueNow: 4, answered: 2 };
  const overview = { subjects: [subject], today, nextAction: chooseNextAction({ today }) };
  const view = ui.PanoramaView({ overview });
  assert.equal(view.kids[0].tag, ui.NextActionCard);
  const hero = ui.PanoramaHero({ overview });
  assert.equal(byClass(hero, 'loop-pano-trail-node').length, 0);
  assert.equal(text(hero).match(/4/g)?.length, 1, 'due count should appear just once in the compass');
  const plan = ui.ReviewPlan({ plan: { segments: [{ id: 'review', minutes: 5 }] }, nextAction: overview.nextAction });
  assert.equal(byClass(plan, 'loop-btn-primary').length, 0, 'avoid a second start button for the same review');
});

test('overview risks are subject-specific; a missing lesson opens its outline instead of bouncing to the list', () => {
  let opened;
  const nodes = client().panoTrailNodes(subject, [{ subjectSlug: 'other', nodeId: 'machine', level: 'high' }], target => { opened = target; });
  assert.doesNotMatch(nodes[0].props.className, /risk-high/);
  nodes[2].props.onClick();
  assert.deepEqual(opened, { subjectSlug: 'os', nodeId: 'syscall', view: 'desk' });
});

test('today shows real checkable question counts, and one action per review or check', () => {
  for (const dictionary of [LOOP_ZH, LOOP_EN]) {
    const ui = client(dictionary);
    for (const [dueNow, expected, mode] of [[0, 7, 'check'], [3, 3, 'due']]) {
      const overview = { today: { dueNow, dueSkills: dueNow ? 2 : 0 }, onboarding: { availableCount: 7 } };
      overview.nextAction = chooseNextAction(overview);
      assert.equal(ui.TodayNextUp({ action: overview.nextAction }), null);
      let started;
      const review = ui.ReviewCard({ overview, onStart: value => { started = value; } });
      assert.equal(text(byClass(review, 'loop-review-num')[0]), String(expected));
      assert.match(text(review), dictionary === LOOP_ZH ? /题待/ : /questions/);
      byClass(review, 'loop-btn-primary')[0].props.onClick();
      assert.equal(started, mode);
      assert.equal(text(review).includes(dictionary['today.review.mixed']), Boolean(dueNow));
    }
  }
});

test('today never calls completed reviews an empty course library', () => {
  const ui = client();
  const overview = { today: { dueNow: 0, answered: 12 }, onboarding: { hasEvidence: true, availableCount: 0 } };
  overview.nextAction = chooseNextAction(overview);
  const review = ui.ReviewCard({ overview });
  assert.ok(!text(review).includes(LOOP_ZH['today.review.emptyBody']));
  assert.equal(byClass(review, 'loop-review-num').length, 0);
  assert.equal(ui.TodayNextUp({ action: overview.nextAction }), null);
});

test('practice prioritizes the same unfinished set as the cockpit without mutating the source', () => {
  const ui = client();
  const openSets = Object.freeze([{ id: 'new', total: 5, answered: 0 }, { id: 'resume', total: 4, answered: 3 }]);
  const nextAction = chooseNextAction({ today: { dueNow: 2 }, openSets });
  const view = ui.PracticeView({ overview: { openSets, nextAction } });
  assert.deepEqual(all(view).filter(el => el.tag === ui.OpenSetCard).map(el => el.props.item.id), ['resume', 'new']);
  assert.match(text(view), /3\s*\/\s*9/);
  assert.deepEqual(openSets.map(s => s.id), ['new', 'resume']);
});

test('practice opens on the saved default tab from preferences', () => {
  const ui = client(LOOP_ZH, { readPrefs: () => ({ practiceTab: 'mistakes' }) });
  const view = ui.PracticeView({ overview: { openSets: [{ id: 'new', total: 5, answered: 0 }], nextAction: null } });
  const selected = all(view).filter(el => el.props.role === 'tab' && el.props['aria-selected'] === 'true');
  assert.deepEqual(selected.map(el => el.props.id), ['loop-practice-mistakes']);
});

test('mistake retrieval failure is retryable, not reported as zero mistakes', async () => {
  let state, run, calls = 0;
  const ui = client(LOOP_ZH, {
    loopGetActiveArea: () => 'os', subscribeLoopOverview: () => () => {},
    useState: init => [state ??= init, next => { state = next; }], useEffect: fn => { run = fn; },
    loopCall: async () => { if (++calls === 1) throw new Error('offline'); return { groups: [] }; },
  });
  const render = () => ui.MistakeBookCard({ emptyView: true });
  render(); run(); await new Promise(resolve => setImmediate(resolve));
  const failed = render();
  assert.ok(!text(failed).includes(LOOP_ZH['pano.mistakes.emptyTitle']));
  const retry = all(failed).find(el => el.tag === 'button');
  assert.ok(retry);
  retry.props.onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.ok(text(render()).includes(LOOP_ZH['pano.mistakes.emptyTitle']));
});

test('a late mistake response cannot replace a refresh or cross the active learning area', async () => {
  let area = 'os', state, run, refresh, resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  const ui = client(LOOP_ZH, {
    loopGetActiveArea: () => area, subscribeLoopOverview: load => { refresh = load; return () => {}; },
    useState: init => [state ??= init, next => { state = next; }], useEffect: fn => { run = fn; },
    loopCall: () => refresh ? Promise.resolve({ groups: [{ nodeTitle: 'syscall', kind: 'unknown' }] }) : old,
  });
  const render = () => ui.MistakeBookCard({ emptyView: true });
  render(); const dispose = run(); await refresh(); resolveOld({ groups: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(render()), /syscall/);
  area = 'other';
  assert.doesNotMatch(text(render()), /syscall/);
  dispose();
});

test('course numbering stays consistent and long identifiers do not replace the navigation key', () => {
  const ui = client();
  const nodes = [...subject.nodes, { id: 'appendix', number: 'very-long-identifier', title: '附录' }];
  let opened;
  const list = ui.CourseNodeList({ subject: { nodes }, onOpen: key => { opened = key; } });
  assert.deepEqual(byClass(list, 'loop-node-number').map(text), ['01', '02', '03', '04']);
  byClass(list, 'loop-node-item')[3].props.onClick();
  assert.equal(opened, 'appendix');
});

test('a refreshed book or second subject cannot inherit another graph’s mastery labels', () => {
  const { courseMasteryFor } = client();
  const snapshot = { subject, map: { machine: { level: 4 } } };
  assert.equal(courseMasteryFor(snapshot, subject).machine.level, 4);
  assert.equal(courseMasteryFor(snapshot, { ...subject, slug: 'hardware' }), null);
  assert.equal(courseMasteryFor(snapshot, { ...subject }), null);
  assert.equal(courseMasteryFor(null, subject), null);
});

test('an outline does not repeat the objective or show an assessment', () => {
  const ui = client();
  const node = subject.nodes[2];
  assert.equal(ui.LessonAcceptance({ node }), null);
  const outline = ui.LessonOutline({ node });
  assert.ok(!text(outline).includes(node.objective));
  assert.ok(text(outline).includes(LOOP_ZH['course.build.start']));
});

const lesson = { ...subject.nodes[0], attempts: {
  coverage: { independent_right: 1, total: 1, answered: 1 }, questions: { q1: { 上次结果: { 自评: '答对了' } } },
} };
const report = {
  nodeId: lesson.id, level: 3, reason: 'independent-correct', independent: 3, answered: 4,
  correct: 4, reads: 2, variants: 1, recall: 'good',
  checkpoint: { total: 2, covered: 1, available: 8, reason: 'partial', action: 'check', ready: false },
};
const actions = tree => all(tree).filter(el => el.props['data-next']);

test('loading, failure, legacy grades and contradictory reports never promote one local answer or a self-assessment', () => {
  const ui = client();
  for (const [loading, evidence] of [[true, report], [false, null], [false, { ...report, checkpoint: undefined }],
    [false, { ...report, nodeId: 'other' }], [false, { ...report, checkpoint: { ...report.checkpoint, action: 'next', ready: true } }],
    [false, { ...report, checkpoint: { ...report.checkpoint, covered: -1 } }],
    [false, { ...report, checkpoint: { ...report.checkpoint, reason: 'future' } }]]) {
    const clicked = [];
    const card = ui.LessonAcceptance({ node: lesson, nextNode: subject.nodes[1], loading, evidence,
      onRecall: () => clicked.push('recall'), onRetry: () => clicked.push('retry') });
    assert.equal(card.props['data-checkpoint'], loading ? 'loading' : 'unavailable');
    assert.doesNotMatch(card.props.className, /is-pass/);
    assert.doesNotMatch(text(card), /达标|进入下一节|自评通过/);
    for (const btn of all(card).filter(el => el.tag === 'button')) btn.props.onClick();
    assert.deepEqual(clicked.sort(), loading ? ['recall'] : ['recall', 'retry']);
  }
});

test('the report owns the seven bilingual diagnoses and their actions; coverage counts skills, not attempts', () => {
  for (const language of [LOOP_ZH, LOOP_EN]) {
    const ui = client(language);
    const explanations = new Set();
    for (const [reason, action, covered, total, available] of [
      ['no-pool', 'recall', 0, 0, 0], ['unattempted', 'check', 0, 2, 8], ['miss', 'check', 0, 2, 8],
      ['hinted', 'check', 0, 2, 8], ['partial', 'check', 1, 2, 8], ['consolidate', 'check', 2, 2, 8],
      ['ready', 'next', 2, 2, 8],
    ]) {
      const checkpoint = { reason, action, ready: reason === 'ready', covered, total, available };
      const calls = [];
      const card = ui.LessonAcceptance({ node: lesson, nextNode: subject.nodes[1], evidence: { ...report, level: reason === 'consolidate' ? 2 : 3, checkpoint },
        onCheck: () => calls.push('check'), onOpenNext: () => calls.push('next'), onRecall: () => calls.push('recall') });
      assert.equal(card.props['data-checkpoint'], reason);
      assert.equal(card.props.className.includes('is-pass'), checkpoint.ready);
      const note = text(byClass(card, 'loop-accept-note')[0]);
      assert.ok(note && !note.includes('course.accept.'));
      assert.match(note, language === LOOP_ZH ? /[\u4e00-\u9fff]/ : /[a-z]/i);
      explanations.add(note);
      if (total) assert.ok(text(card).includes(`${covered} / ${total}`));
      else assert.doesNotMatch(text(card), /0\s*\/\s*0/);
      assert.deepEqual(actions(card).map(el => el.props['data-next']), [action]);
      actions(card)[0].props.onClick();
      assert.deepEqual(calls, [action]);
    }
    assert.equal(explanations.size, 7);
  }
});

test('mastery requests reject late results, isolate equal ids by subject, and preserve old graph labels', async () => {
  const pending = [], received = [];
  const { requestCourseMastery } = client(LOOP_ZH, {
    loopCall: (action, payload) => new Promise((resolve, reject) => pending.push({ action, payload, resolve, reject })),
  });
  const request = { area: '/study/a', subject, node: lesson };
  const deliver = snapshot => received.push(snapshot);
  const stop = requestCourseMastery(request, deliver);
  assert.equal(pending[0].action, 'mastery');
  assert.deepEqual(pending[0].payload, { area: '/study/a', subjectSlug: 'os' });
  stop();
  const current = { ...request, subject: { ...subject, slug: 'hardware' } };
  requestCourseMastery(current, deliver);
  pending[1].resolve({ subjects: [{ slug: 'os', nodes: [report] }, { slug: 'hardware', nodes: [
    { nodeId: lesson.id, level: 1, reason: 'read-only' }, { ...report, nodeId: 'other' },
  ] }] });
  pending[0].resolve({ subjects: [{ slug: 'os', nodes: [report] }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.length, 1);
  assert.equal(received[0].request, current);
  assert.equal(received[0].map[lesson.id].level, 1);
  assert.equal(received[0].map[lesson.id].checkpoint, undefined);
  assert.equal(received[0].map.other.checkpoint, report.checkpoint);
  requestCourseMastery(request, deliver);
  pending[2].reject(new Error('offline'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received[1].request, request);
  assert.equal(received[1].map[lesson.id], undefined);
});

test('a ready final lesson has no fake next link; the recall control remains usable', () => {
  const checkpoint = { ...report.checkpoint, covered: 2, reason: 'ready', ready: true, action: 'next' };
  let recalled = false;
  const card = client().LessonAcceptance({ node: lesson, evidence: { ...report, checkpoint }, onRecall: () => { recalled = true; } });
  assert.equal(card.props['data-checkpoint'], 'ready');
  assert.ok(!actions(card).some(el => el.props['data-next'] === 'next'));
  assert.doesNotMatch(text(card), /进入下一节/);
  all(card).find(el => el.tag === 'button').props.onClick();
  assert.ok(recalled);
});

test('review and summary copy distinguishes independent performance from whole-lesson coverage', () => {
  for (const [key, zh, en] of [['review.lesson.back', '返回本节', 'Back to lesson'], ['review.lesson.title', '本节自测', 'Lesson check'],
    ['review.lesson.empty', '本节暂无可练的题，稍后再试。', 'No questions are available for this lesson yet.']]) {
    assert.equal(LOOP_ZH[key], zh); assert.equal(LOOP_EN[key], en);
  }
  assert.equal(LOOP_ZH['course.summary.mastered'], '本次独立答对');
  assert.equal(LOOP_ZH['pano.mastery.solid'], '可独立应用');
  assert.match(LOOP_EN['pano.mastery.solidTitle'], /coverage|cover(ed)? every/i);
});

test('only the four learning views receive polish, including narrow desk actions and keyboard focus', () => {
  const file = new URL('../../lib/loop/client/study-polish.css', import.meta.url);
  const { code, warnings } = transformSync(existsSync(file) ? readFileSync(file, 'utf8') : '', { loader: 'css' });
  assert.deepEqual(warnings, []);
  const scopes = new Set();
  for (const [, list] of code.matchAll(/([^{}]+)\{[^{}]+\}/g)) {
    for (const selector of list.trim().split(/,\s*\n\s*/)) {
      const match = selector.match(/^\.loop-view-(panorama|today|practice|courses)\s/);
      assert.ok(match, `unscoped selector: ${selector}`);
      scopes.add(match[1]);
    }
  }
  assert.equal(scopes.size, 4);
  assert.match(code, /@container loop-board \(max-width:/);
  assert.match(code, /@container loop-reader \(max-width:/);
  assert.match(code, /summary:focus-visible/);
  assert.doesNotMatch(code, /!important|\.loop-desk-|\.loop-topbar|#[0-9a-f]{3,8}\b/i);
});
