/* DeepStudy · 课程页的「无来源 / 清单未产出」徽标（`lib/loop/client/courses.js`）
   ────────────────────────────────────────────────────────────────────────────────
   渲染端没有 DOM 测试台，这一份按本仓库既有口径做**源码契约**断言：徽标文案、读的字段、
   样式类名任何一样被改掉都会红，提醒同步改测试与视觉稿。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const courses = fs.readFileSync(new URL('../../lib/loop/client/courses.js', import.meta.url), 'utf8');
const style = fs.readFileSync(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');

test('课程页读宿主算好的 resources_gap，不在界面上另算', () => {
  assert.match(courses, /const sourceGap = \(subject && subject\.resources_gap\) \|\| null;/);
  assert.match(courses, /h\(CourseNodeList, \{ subject, onOpen: openNode, gap: sourceGap \}\)/);
});

test('科目页顶：清单未产出 / 无来源 / 清单膨胀 / 未标服务 四个徽标都在', () => {
  assert.match(courses, /loopT\('course\.source\.listNotProduced'\)/);
  assert.match(courses, /loopT\('course\.source\.missing'\)/);
  assert.match(courses, /loopT\('course\.source\.overLimit'\)/);
  assert.match(courses, /loopT\('course\.source\.unmarked'\)/);
});

test('节点行只在清单真的在时标「无来源」，且按 node.id 对', () => {
  assert.match(courses, /const missing = gap && gap\.present \? new Set\(gap\.missing\.map\(String\)\) : null;/);
  assert.match(courses, /missing\.has\(nodeId\)/);
});

test('徽标是虚线提示，不是进度：样式类命名与三档 chip 分开', () => {
  assert.match(style, /\.loop-subject-chip\.is-gap \{ border-style: dashed; \}/);
  assert.match(style, /\.loop-node-source \{/);
  assert.match(style, /\.loop-subject-source-chips \{ margin-top: 8px; \}/);
});

test('书架和空状态都显示上次读取的警告，刷新失败可重试', () => {
  const rail = courses.indexOf("subject ? h('aside', { ref: railRef");
  const empty = courses.indexOf("!subject ? h('div', { className: 'loop-course-empty'");
  const reader = courses.indexOf(": node ? h('article'", empty);
  for (const branch of [courses.slice(rail, empty), courses.slice(empty, reader)]) {
    assert.match(branch, /unreadableNotice/);
    assert.match(branch, /staleNotice/);
    assert.match(branch, /disabled: loading, onClick: refreshCourses/);
    assert.match(branch, /refreshLabel/);
  }
  assert.match(courses, /loading \? 'course.page.refreshing' : error \? 'today.retry'/);
  assert.match(courses, /loopT\('course.page.unreadable', \{ count: unreadable.length \}\)/);
  const load = courses.slice(courses.indexOf('setLoading(true); setError'), courses.indexOf('}, [refreshTick, area]'));
  assert.match(load, /if \(stale\) return;/);
  assert.doesNotMatch(load, /setData\(null\)|setSubjectSlug|setNodeId|scrollTop/);
});

test('默认打开的课节在刷新重排后仍属原科目，原科目消失不串同号节点', () => {
  const select = new Function('data', 'subjectSlug', 'nodeId', `
    ${courses.slice(courses.indexOf('function nodeKey('), courses.indexOf('function lessonNumber('))}
    ${courses.slice(courses.indexOf('function subjectNodes('), courses.indexOf('function nodeHasLesson('))}
    ${courses.slice(courses.indexOf('const subjects = Array.isArray(data && data.subjects)'), courses.indexOf('const nodeIndex = node ?'))}
    return node;
  `);
  const a = { slug: 'a', nodes: [{ id: '1' }] };
  const b = { slug: 'b', nodes: [{ id: '1' }] };
  assert.match(courses, /openNode = id => navigateCourse\(subject.slug, id\)/);
  assert.equal(select({ subjects: [b, a] }, 'a', '1'), a.nodes[0]);
  assert.equal(select({ subjects: [b] }, 'a', '1'), null);
  assert.equal(select({ subjects: [] }, 'a', '1'), null);
});

test('课程页续读：按学习区记住上次课节，外部跳转优先，失效节点只回落科目', () => {
  assert.match(courses, /const COURSE_POS_KEY = 'coursePos'/);
  assert.match(courses, /function coursePosRead\(area\)/);
  assert.match(courses, /function coursePosWrite\(area, subjectSlug, nodeId\)/);
  assert.match(courses, /if \(id\) coursePosWrite\(area, slug, id\)/);
  assert.match(courses, /if \(target\) coursePosWrite\(area, target\.slug, courseIntent\.nodeId\)/);
  assert.match(courses, /if \(!data \|\| loading \|\| courseIntent \|\| restoredRef\.current\) return;/);
  assert.match(courses, /const readableNode = hit && nodeHasLesson\(hit\) \? saved\.nodeId : null;/);
  assert.match(courses, /setSubjectSlug\(current => current \?\? target\.slug\);/);
  assert.match(courses, /setNodeId\(current => current \?\? readableNode\);/);
  assert.match(courses, /keys\.slice\(COURSE_POS_LIMIT\)/);
});

test('自动重读失败不把旧书架当成跳转结果，手动导航可取消待跳转', () => {
  assert.match(courses, /if \(missing && error && retriedIntentRef.current === courseIntent.nonce\) return;\s+appliedIntentRef\.current = courseIntent\.nonce;/);
  assert.match(courses, /const navigateCourse = [^\n]+\n\s+if \(courseIntent\) appliedIntentRef\.current = courseIntent\.nonce;/);
});
