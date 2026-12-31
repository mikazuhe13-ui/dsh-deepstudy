import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('panorama client: 视图、默认入口、图标与偏好迁移契约存在', () => {
  const app = read('lib/loop/client/app.js');
  assert.match(app, /id:\s*'panorama'/);
  assert.match(app, /loopT\('tab\.' \+ item\.id\)/, '页签文案应来自字典，不再保留硬编码副本');
  assert.match(app, /LOOP_DEFAULT_VIEW\s*=\s*'panorama'/);
  const runtime = read('lib/loop/client/runtime.js');
  assert.match(runtime, /LOOP_PREF\s*=\s*'deepstudy\.prefs\.v4'/);
  assert.match(runtime, /name === 'panorama'/);
  const build = read('scripts/build-loop-client.mjs');
  assert.match(build, /'panorama\.js'/);
});

test('panorama client: 全景组件、关键区块与样式已落地', () => {
  const src = read('lib/loop/client/panorama.js');
  for (const name of ['PanoramaView', 'PanoramaHero', 'NextActionCard', 'SubjectProgress', 'RhythmPanel', 'RecentFootprints', 'RecentNotes', 'AtlasMap']) {
    assert.match(src, new RegExp('function ' + name + '\\b'), 'missing ' + name);
  }
  assert.match(src, /pano\.notes\.kicker/);
  assert.match(src, /pano\.notes\.meta/);
  assert.match(src, /pano\.rhythm\.sure/);
  const css = read('lib/loop/client/style.css');
  assert.match(css, /\.loop-pano\b/);
  assert.match(css, /\.loop-pano-hero\b/);
  assert.match(css, /\.loop-pano-rhythm\b/);
});

test('review fixes: 回访线索/薄弱点/画像互不串 id，subject trail 与可点回访计数存在', () => {
  const today = read('lib/loop/client/today.js');
  assert.match(today, /idPrefix = 'loop'/);
  assert.match(today, /focusSection === 'weak'/);
  assert.match(today, /focusSection === 'clues'/);
  assert.match(today, /focusIdx >= 5/);
  const pano = read('lib/loop/client/panorama.js');
  assert.match(pano, /function panoTrailNodes/);
  assert.match(pano, /loop-pano-subject-trail/);
  assert.match(pano, /loop-pano-recall-action/);
  assert.match(pano, /section: 'weak'/);
  assert.match(pano, /idPrefix: 'loop-pano'/);
  assert.match(pano, /target\.section/);
  const css = read('lib/loop/client/style.css');
  assert.match(css, /\.loop-pano-recall-action\b/);
  assert.match(css, /\.pano-tone-unreadable\b/);
  assert.doesNotMatch(css, /\.loop-pano-map-body \.loop-graph-node\s*\{/);
  const app = read('lib/loop/client/app.js');
  assert.match(app, /focusSection/);
});

test('review fixes: course intent consumed once；无课件目标回退概览', () => {
  const courses = read('lib/loop/client/courses.js');
  assert.match(courses, /appliedIntentRef/);
  assert.match(courses, /function nodeHasLesson/);
  assert.match(courses, /loopT\('course\.intent\.nodeNoLesson'\)/);
});

test('错题本：「生成专项」交给教练会话，插件自己不调模型', () => {
  const pano = read('lib/loop/client/panorama.js');
  assert.match(pano, /loopT\('pano\.mistakes\.generate'\)/);
  assert.match(pano, /onPractice\(group\)/);
  assert.match(pano, /onMistakePractice/);
  const app = read('lib/loop/client/app.js');
  assert.match(app, /origin: 'mistakes'/);
  assert.match(app, /onMistakePractice: practiceMistakes/);
});

test('练习一级页：两个页签，专项复用今日卡片，错题本全量展示', () => {
  const practice = read('lib/loop/client/practice.js');
  assert.match(practice, /const PRACTICE_TABS = \['sets', 'mistakes'\];/);
  assert.match(practice, /function PracticeView\b/);
  assert.match(practice, /h\(OpenSetCard, \{ key: item\.id, item, busy, onContinue: onContinueSet, onRetire: onRetireSet \}\)/);
  assert.match(practice, /h\(MistakeBookCard, \{ onOpenCourse, onNavigate, onPractice: onMistakePractice, busy, limit: 0, emptyView: true \}\)/);
  assert.match(practice, /loopT\('practice\.sets\.emptyAction'\)/);
  const app = read('lib/loop/client/app.js');
  assert.match(app, /h\(PracticeView, \{/);
  assert.match(app, /h\(StudyPage, \{ id:'practice', view \},\s*h\(PracticeView,/);
  assert.match(app, /'loop-view loop-view-'\s*\+\s*id/);
  const build = read('scripts/build-loop-client.mjs');
  assert.match(build, /'practice\.js'/);
  const pano = read('lib/loop/client/panorama.js');
  assert.match(pano, /function MistakeBookCard\(\{ onOpenCourse, onNavigate, onPractice, busy, limit = 4, emptyView = false \}\)/);
});

test('panorama client: dist bundle 含全景与 v4 偏好（构建后）', () => {
  const dist = read('dist/client.js');
  assert.match(dist, /function PanoramaView\b/);
  assert.match(dist, /deepstudy\.prefs\.v4/);
  assert.match(dist, /loop-pano-hero/);
});

test('today client: Hero 接 nextAction，薄弱点含证据回执/抽屉与原文入口', () => {
  const today = read('lib/loop/client/today.js');
  assert.match(today, /nextAction/);
  // 下一步条不再自己枚举 kind，统一交给 panoRunTarget 执行（session/set、skill、course、courses）。
  assert.match(today, /function TodayNextUp/);
  assert.match(today, /panoRunTarget/);
  assert.match(today, /onContinueSet/);
  assert.match(today, /evidenceLog/);
  assert.match(today, /dueAt/);
  assert.match(today, /loopT\('today\.skill\.readSource'\)/);
  assert.match(today, /focusSignal/);
  assert.match(today, /onOpenSkill/);
  const app = read('lib/loop/client/app.js');
  assert.match(app, /focusSkill/);
  assert.match(app, /onOpenSkill:\s*openSkillEvidence/);
});

test('courses client: 消费课程意图，移除不存在的原课程占位', () => {
  const courses = read('lib/loop/client/courses.js');
  assert.match(courses, /courseIntent/);
  assert.match(courses, /loopT\('course\.intent\.nodeMissing'\)/);
  assert.match(courses, /onGoToday/);
  assert.doesNotMatch(courses, /原课程学习页/);
  assert.doesNotMatch(courses, /DSH 的课程学习页/);
  assert.match(courses, /loopT\('course\.markdown\.quizTitle'\)/);
  const app = read('lib/loop/client/app.js');
  assert.match(app, /courseIntent/);
});

test('notes client: 打开普通笔记不再误称错题笔记', () => {
  const notes = read('lib/loop/client/notes.js');
  assert.match(notes, /openRequest\.extracted|openRequest && openRequest\.extracted/);
  assert.match(notes, /loopT\('note\.notice\.opened'\)/);
});
