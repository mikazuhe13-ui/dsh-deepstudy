/* DeepStudy · 交错混合复习（`review.js` × `today.js` × `store.session('mixed')`）
   ────────────────────────────────────────────────────────────────────────────────
   服务端的排序与门槛在 loop-core.test.mjs 里测；这一份按源码契约钉界面：
   入口只在两个以上技能到期时出现，进去以后先判方法、再看选项。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const review = fs.readFileSync(new URL('../../lib/loop/client/review.js', import.meta.url), 'utf8');
const today = fs.readFileSync(new URL('../../lib/loop/client/today.js', import.meta.url), 'utf8');
const style = fs.readFileSync(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');

test('今日页入口：至少两个技能到期才出现，点击开 mixed 会话', () => {
  assert.match(today, /const canMix = Number\(today\.dueSkills\) >= 2;/);
  assert.match(today, /loopT\('today\.review\.mixed'\)/);
  assert.match(today, /onStart\('mixed'\)/);
});

test('复习页文案：先说清楚「顺序打乱、先判方法」', () => {
  assert.match(review, /loopT\('review\.mode\.mixed\.kicker'\)/);
  assert.match(review, /loopT\('review\.mode\.mixed\.title'\)/);
  assert.match(review, /loopT\('review\.mode\.mixed\.sub'\)/);
});

test('闸门：想好了才展开选项，换题会重置', () => {
  assert.match(review, /const \[methodReady, setMethodReady\] = useState\(mode !== 'mixed'\);/);
  assert.match(review, /mode === 'mixed' && !methodReady/);
  assert.match(review, /loopT\('review\.method\.ready'\)/);
  assert.match(review, /setMethodReady\(mode !== 'mixed'\)/, '换题时重置闸门');
});

test('收尾文案：混合复习走自己的结束语', () => {
  assert.match(review, /mode === 'mixed' \? loopT\('review\.finish\.mixed'\)/);
});

test('样式：闸门是虚线框，和选项区分开', () => {
  assert.match(style, /\.loop-method-gate \{/);
  assert.match(style, /\.loop-method-gate-q \{/);
});
