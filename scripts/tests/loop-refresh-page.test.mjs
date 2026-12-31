/* DeepStudy · 顶栏「刷新当前页」（`app.js` × 各页自己的重读信号）
   ────────────────────────────────────────────────────────────────
   刷新不再一律走概览接口：概览/今日重读概览，其余页各自重读自己的数据，
   且在刷新时保留当前选中项、搜索词与草稿。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const app = read('../../lib/loop/client/app.js');
const courses = read('../../lib/loop/client/courses.js');
const calendar = read('../../lib/loop/client/calendar.js');
const knowledge = read('../../lib/loop/client/knowledge.js');
const favorites = read('../../lib/loop/client/favorites.js');
const notes = read('../../lib/loop/client/notes.js');

test('按钮文案改成「刷新当前页」，概览类才走概览接口', () => {
  assert.match(app, /'aria-label': loopT\('refresh\.title'\), title: loopT\('refresh\.title'\)/);
  assert.doesNotMatch(app, /刷新学习看板/);
  assert.match(app, /if \(view === 'panorama' \|\| view === 'today' \|\| view === 'practice'\) \{ void refreshOverview/);
});

test('其余页各自认一个刷新信号，且只有当前页收到它', () => {
  assert.match(app, /setPageRefresh\(n => n \+ 1\)/);
  for (const [prop, viewName] of [['StudyKnowledge', 'knowledge'], ['StudyFavorites', 'favorites'], ['StudyCalendar', 'calendar'], ['CoursesView', 'courses'], ['NotesView', 'notes']]) {
    assert.ok(app.includes(`refreshSignal: view === '${viewName}' ? pageRefresh : 0`), `${prop} 只在自己可见时收到刷新信号`);
  }
});

test('课程页：信号只推进重读，不动节点选择', () => {
  assert.match(courses, /refreshSignal = 0/);
  assert.match(courses, /if \(refreshSignal\) setRefreshTick\(n => n \+ 1\)/);
});

test('日历 / 知识 / 收藏：重读时保留日期、检索词与筛选', () => {
  assert.match(calendar, /useEffect\(\(\) => \{ void request\(\{ op: 'list' \}\); \}, \[refreshSignal\]\)/);
  assert.match(knowledge, /useEffect\(\(\) => \{ void request\('list'\); \}, \[refreshSignal\]\)/);
  assert.match(favorites, /useEffect\(\(\) => \{ void request\(\{ op: 'list' \}\); \}, \[refreshSignal\]\)/);
});

test('笔记页：重读快照但不切换当前笔记', () => {
  assert.match(notes, /openRequest = null, refreshSignal = 0/);
  assert.match(notes, /if \(!refreshSignal\) return; void refresh\(\)/);
});
