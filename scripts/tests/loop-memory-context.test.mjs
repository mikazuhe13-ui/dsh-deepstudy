/* DeepStudy · 智能上下文选择
   ─────────────────────────────────────────────────────────────────────────────
   按场景取相关记忆：预算内、去重、范围过滤、可关个性化；
   被排除的条目要带原因返回，界面不自己猜。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-context-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-context-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return await run(home);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function seedMemory(dir) {
  const long = '把长句拆成三步讲：先给一个生活里的例子，再写出定义，最后对照一道题；如果我还是没懂，就换一个反例说明边界。';
  const prefs = [
    '有效的讲法: 先给例子再讲定义',
    '有效的讲法: 先给例子再讲定义',
    ...Array.from({ length: 16 }, (_, index) => `讲法${index + 1}: ${long}`),
  ];
  await fs.writeFile(path.join(dir, '.learning', 'MEMORY.yaml'), [
    '# 学习者记忆',
    '我是谁:',
    '  现有技能: 会一点 Python',
    '',
    '教学偏好:',
    ...prefs.map(line => `  ${line}`),
    '',
    '学习习惯:',
    '  可投入时间: 每天晚上 40 分钟',
    '  节奏: 一次只学一小节',
    '',
    '积累:',
    '  复习节奏: 先合上书复述',
    '',
  ].join('\n'));
}

test('上下文选择：按场景打分、预算截断、去重并给出排除原因', async () => {
  const dir = await workspace();
  try {
    await seedMemory(dir);
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), [
      { version: 1, id: 'q1', type: 'review.answer', at: new Date(Date.now() - 86400000).toISOString(), sessionId: 's1', skill: { subject: { slug: 'os', title: '操作系统' }, nodeId: 'n1', nodeTitle: '进程调度' }, itemId: 'i1', itemKind: 'original', correct: false, confidence: 'sure' },
      { version: 1, id: 'q2', type: 'review.answer', at: new Date(Date.now() - 86400000).toISOString(), sessionId: 's1', skill: { subject: { slug: 'os', title: '操作系统' }, nodeId: 'n1', nodeTitle: '进程调度' }, itemId: 'i2', itemKind: 'original', correct: true, confidence: 'sure' },
    ].map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const created = await (await call({
        op: 'lifecycle', action: 'candidate',
        item: { id: 'mem-weakness', content: '「进程调度」的时间片切换还没弄清。', key: '易错点', kind: 'weakness', scope: 'node', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度', evidenceCount: 4 },
      })).json();
      await call({ op: 'lifecycle', action: 'confirm', id: created.data.item.id });

      const settings = await (await call({ op: 'context-settings' })).json();
      assert.equal(settings.data.settings.enabled, true);
      assert.equal(settings.data.settings.budget, 1500);
      assert.deepEqual(settings.data.catalog.scenarios, ['new-course', 'explain', 'practice', 'exam', 'plan']);

      const practice = await (await call({ op: 'context', scenario: 'practice', budget: 500 })).json();
      const view = practice.data.context;
      assert.equal(view.scenario, 'practice');
      assert.equal(view.budget, 500);
      assert.ok(view.usedTokens <= 500);
      assert.ok(view.items.length > 0);
      assert.ok(view.items.some(item => item.layer === 'weakness'), '习题场景优先薄弱点');
      assert.ok(view.excluded.some(item => item.reason === 'over-budget'), '超出预算的条目要说明原因');
      assert.ok(view.excluded.some(item => item.reason === 'duplicate'), '重复条目要去重');
      assert.ok(view.items.every(item => typeof item.reason === 'string' && item.reason.length > 0));

      const filtered = await (await call({ op: 'context', scenario: 'practice', budget: 1500, subjectSlug: 'os', nodeId: 'n1' })).json();
      assert.ok(filtered.data.context.items.some(item => item.text.includes('进程调度')));

      const saved = await (await call({ op: 'context-settings', settings: { disabledLayers: ['weakness'] } })).json();
      assert.deepEqual(saved.data.settings.disabledLayers, ['weakness']);
      const withoutWeakness = await (await call({ op: 'context', scenario: 'practice', budget: 1500 })).json();
      assert.equal(withoutWeakness.data.context.items.some(item => item.layer === 'weakness'), false);
      assert.ok(withoutWeakness.data.context.excluded.some(item => item.reason === 'layer-disabled'));

      await call({ op: 'context-settings', settings: { enabled: false } });
      const off = await (await call({ op: 'context', scenario: 'practice', budget: 1500 })).json();
      assert.equal(off.data.context.enabled, false);
      assert.equal(off.data.context.items.length, 0);
      assert.ok(off.data.context.excluded.every(item => item.reason === 'privacy-disabled'));

      // 单次预览也可以临时覆盖开关，避免把「关闭」写成永久设置。
      const inline = await (await call({ op: 'context', scenario: 'practice', budget: 1500, disabled: true })).json();
      assert.equal(inline.data.context.items.length, 0);

      const badBudget = await (await call({ op: 'context', budget: 1234 })).json();
      assert.equal(badBudget.ok, false);
      assert.equal(badBudget.error.code, 'context-budget');

      // 恢复开启，并把场景持久化；下次不带 scenario 时用保存的场景。
      await call({ op: 'context-settings', settings: { enabled: true, scenario: 'exam', budget: 3000 } });
      const reopened = await (await call({ op: 'context', budget: 3000 })).json();
      assert.equal(reopened.data.context.scenario, 'exam');
      assert.equal(reopened.data.context.settings.scenario, 'exam');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
