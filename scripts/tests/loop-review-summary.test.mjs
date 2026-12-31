/* DeepStudy · 复习 / 专项结束页的下一步入口（`review.js` × `app.js` × `locale-strings.js`）
   ────────────────────────────────────────────────────────────────────────────────
   做完一小节自测（lesson）仍只留「返回本节」；日常回访与专项练习结束时，
   主按钮带用户回今日看下一步，次按钮保留原来的退出路径。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { LOOP_EN, LOOP_ZH } from '../../lib/loop/client/locale-strings.js';

const review = fs.readFileSync(new URL('../../lib/loop/client/review.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../../lib/loop/client/app.js', import.meta.url), 'utf8');

test('复习结束页：非 lesson 且传入 onGoToday 时渲染「回今日看下一步」与次按钮', () => {
  assert.match(review, /function ReviewView\(\{ request, onExit, onFinished, onOpenSession, onGoToday \}\)/);
  const actions = review.slice(review.indexOf("className: 'loop-summary-actions'"), review.indexOf("className: 'loop-summary-actions'") + 700);
  assert.match(actions, /lesson \|\| typeof onGoToday !== 'function'/);
  assert.match(actions, /loop-btn loop-btn-primary loop-btn-xl', onClick: onGoToday \}, loopT\('review\.summary\.next'\)/);
  assert.match(actions, /loop-btn loop-btn-secondary loop-btn-xl', onClick: onExit \}, back\)/);
  assert.match(review, /const back = loopT\(lesson \? 'review\.lesson\.back' : 'review\.backToday'\);/);
});

test('应用层把「回今日」接到先收尾复习、再切回今日', () => {
  assert.match(app, /const leaveReviewForToday = \(\) => \{ finishReview\(\); navigate\('today'\); \};/);
  assert.match(app, /h\(ReviewView, \{[^\n]*onExit: finishReview, onGoToday: leaveReviewForToday, onFinished: markReviewFinished \}\)/);
});

test('判断题和四选一：方向键从未选状态进入并循环，数字键不越界', () => {
  const choose = vm.runInNewContext(`${review}\nreviewChoiceForKey`);
  for (const count of [2, 4]) {
    for (const key of ['ArrowDown', 'ArrowRight']) {
      assert.equal(choose(key, null, count), 0);
      assert.equal(choose(key, count - 1, count), 0);
    }
    for (const key of ['ArrowUp', 'ArrowLeft']) {
      assert.equal(choose(key, null, count), count - 1);
      assert.equal(choose(key, 0, count), count - 1);
    }
    assert.equal(choose('1', null, count), 0);
    assert.equal(choose(String(count), null, count), count - 1);
    assert.equal(choose(String(count + 1), null, count), null);
  }
});

test('50 题专项：顶部仅展示最近记录，结束页保留全部圆点并可换行', () => {
  assert.match(review, /h\(ReviewResultBars, \{ recent: recent\.slice\(-8\) \}\)/);
  assert.match(review, /h\(ReviewResultBars, \{ recent \}\)/);
  const bars = vm.runInNewContext(`${review}\nReviewResultBars`, {
    loopT: key => key, h: (tag, props, children) => ({ tag, props, children }),
  });
  const tally = bars({ recent: Array.from({ length: 50 }, () => ({ correct: true })) });
  assert.equal(tally.children.length, 50);
  assert.equal(tally.props.style.flexWrap, 'wrap');
});

test('文案双语齐全，且与「回到今日」区分开', () => {
  assert.equal(LOOP_ZH['review.summary.next'], '回今日看下一步');
  assert.equal(LOOP_EN['review.summary.next'], 'Back to Today for the next step');
  assert.notEqual(LOOP_ZH['review.summary.next'], LOOP_ZH['review.backToday']);
});
