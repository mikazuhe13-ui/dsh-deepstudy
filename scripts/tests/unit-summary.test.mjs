/* DeepStudy · 课程单元状态条（`lib/loop/client/unit-summary.js`）
   ────────────────────────────────────────────────────────────────────────────────
   四格数字的唯一算术在这里，界面上不另算：

     · 字数：Markdown 语法与 `:::` 指令不算字，front matter 不算正文；
     · 题与证据：优先用宿主算好的 `attempts.coverage`，没有就退回题数、作答记 0；
     · 来源三态：有来源 / 清单在但这节没被服务 / 清单未产出（null）。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { countReadable, unitSummary } from '../../lib/loop/client/unit-summary.js';

test('字数：front matter、::: 指令、Markdown 标记都不算', () => {
  const text = [
    '---',
    'title: 矩阵乘法',
    'goal: 会算',
    '---',
    '',
    '## 前置',
    '',
    '- 会加法',
    '',
    '::: quiz 理解 锚点：矩阵乘法',
    ':::',
    '',
  ].join('\n');
  assert.equal(countReadable(text), 5, '「前置」+「会加法」五个字');
});

test('字数：代码里的字算，围栏反引号不算', () => {
  // ```js / const a = 1; / ``` → 去掉反引号与空白后是 jsconsta=1;
  assert.equal(countReadable('```js\nconst a = 1;\n```\n'), 11);
});

test('没正文：0 字，不抛', () => {
  assert.equal(countReadable(''), 0);
  assert.equal(countReadable(null), 0);
});

test('有 coverage：题与证据都按宿主算好的数', () => {
  const summary = unitSummary({
    node: { id: 'n1', attempts: { coverage: { total: 2, answered: 2, right: 2, independent_right: 1, complete: true } } },
    lessonText: '正文',
    quizCount: 2,
    resourcesGap: null,
  });
  assert.equal(summary.total, 2);
  assert.equal(summary.answered, 2);
  assert.equal(summary.right, 2);
  assert.equal(summary.independentRight, 1, '其中只有一道是没用提示答对的');
  assert.equal(summary.complete, true);
  assert.equal(summary.chars, 2);
});

test('旧 payload 没有 independent_right：保留答对数，不能推断为独立完成', () => {
  const summary = unitSummary({
    node: { id: 'n1', attempts: { coverage: { total: 1, answered: 1, right: 1, complete: true } } },
    lessonText: '',
    quizCount: 1,
    resourcesGap: null,
  });
  assert.equal(summary.right, 1);
  assert.equal(summary.independentRight, null);
});

test('没 coverage：退回题数，作答记 0，complete 为 false', () => {
  const summary = unitSummary({ node: { id: 'n1' }, lessonText: '', quizCount: 3, resourcesGap: null });
  assert.equal(summary.total, 3);
  assert.equal(summary.answered, 0);
  assert.equal(summary.right, 0);
  assert.equal(summary.complete, false);
});

test('来源三态：有来源 / 没被服务 / 清单未产出', () => {
  const gap = { present: true, missing: ['n2'] };
  assert.equal(unitSummary({ node: { id: 'n1' }, lessonText: '', quizCount: 0, resourcesGap: gap }).hasSource, true);
  assert.equal(unitSummary({ node: { id: 'n2' }, lessonText: '', quizCount: 0, resourcesGap: gap }).hasSource, false);
  assert.equal(unitSummary({ node: { id: 'n1' }, lessonText: '', quizCount: 0, resourcesGap: { present: false, missing: [] } }).hasSource, null);
  assert.equal(unitSummary({ node: { id: 'n1' }, lessonText: '', quizCount: 0, resourcesGap: null }).hasSource, null);
});

test('节点 id 是数字也按字符串比：1 对得上 missing 里的 "1"', () => {
  const summary = unitSummary({ node: { id: 1 }, lessonText: '', quizCount: 0, resourcesGap: { present: true, missing: ['1'] } });
  assert.equal(summary.hasSource, false);
});
