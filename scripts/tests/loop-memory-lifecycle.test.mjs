/* DeepStudy · 记忆提炼三阶段与生命周期
   ─────────────────────────────────────────────────────────────────────────────
   - 事实只数事件；模式必须过阈值；候选进「待确认」，用户确认后才 active；
   - active 才进上下文；resolved 不再作为薄弱点；archived 不再出现；
   - 「你可能已经解决了」只是信号，不自动改状态。 */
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-life-'));
  await fs.mkdir(path.join(dir, '.learning'), { recursive: true });
  await fs.mkdir(path.join(dir, '.deepstudy'), { recursive: true });
  return dir;
}

async function withHome(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-life-home-'));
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

const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();
const skill = (slug, nodeId, nodeTitle) => ({ subject: { slug, title: slug === 'os' ? '操作系统' : '数学' }, nodeId, nodeTitle });

let seq = 0;
function answer(at, patch) {
  seq += 1;
  return {
    version: 1, id: `ev-${seq}`, type: 'review.answer', at, sessionId: 's1',
    skill: skill('os', 'n1', '进程调度'), itemId: 'i1', itemKind: 'original',
    question: '时间片轮转在什么时候切换？', correct: true, confidence: 'sure',
    ...patch,
  };
}

async function seed(dir) {
  seq = 0;
  const events = [
    answer(daysAgo(6), { correct: false }),
    answer(daysAgo(6), { itemId: 'i2', correct: false }),
    answer(daysAgo(5), { correct: false }),
    answer(daysAgo(4), { usedHint: true }),
    answer(daysAgo(4), { itemId: 'i3', usedHint: true }),
    answer(daysAgo(3), { itemId: 'i1', correct: true }),
    answer(daysAgo(1), { itemId: 'i1', correct: true }),
    answer(daysAgo(1), { itemId: 'i4', usedHint: true }),
    { version: 1, id: 'ev-recall', type: 'recall.submit', at: daysAgo(2), sessionId: 's1', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度', grade: 'again' },
  ];
  await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
}

test('提炼三阶段：事实、阈值模式与候选，未经确认不生效', async () => {
  const dir = await workspace();
  try {
    await seed(dir);
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const result = await (await call({ op: 'suggest', sessionId: 's1' })).json();
      assert.equal(result.ok, true);
      const suggest = result.data.suggest;
      assert.equal(suggest.facts.answers, 8);
      assert.equal(suggest.facts.independentCorrect, 2);
      assert.equal(suggest.facts.hints, 3);
      assert.equal(suggest.facts.wrong, 3);
      assert.equal(suggest.facts.wrongItems, 2);
      assert.deepEqual(suggest.facts.recall, { good: 0, hard: 0, again: 1 });
      assert.equal(suggest.ai.available, false, '没有模型就如实说没有');
      assert.equal(suggest.ai.used, false);

      const keys = suggest.patterns.map(pattern => pattern.key).sort();
      assert.deepEqual(keys, ['判断习惯', '复习节奏', '提示依赖', '易错点'].sort());
      const confidence = suggest.patterns.find(pattern => pattern.key === '判断习惯');
      assert.match(confidence.threshold, /≥ 2 题/);
      const wrong = suggest.patterns.find(pattern => pattern.key === '易错点');
      assert.match(wrong.threshold, /≥ 3 次/);
      assert.ok(wrong.evidenceCount >= 5);
      assert.ok(wrong.evidenceIds.length > 0, '候选必须带得出证据编号');

      const suggestion = suggest.suggestions.find(item => item.key === '易错点');
      assert.equal(suggestion.scope, 'node');
      assert.equal(suggestion.subjectSlug, 'os');
      assert.equal(suggestion.nodeId, 'n1');
      assert.equal(suggestion.sessionId, 's1');
      assert.ok(suggestion.createdAt);

      const before = await (await call({ op: 'lifecycle' })).json();
      assert.equal(before.data.lifecycle.items.length, 0, '候选只是建议，还没进生命周期');

      const added = await (await call({ op: 'lifecycle', action: 'candidate', item: suggestion })).json();
      assert.equal(added.ok, true);
      assert.equal(added.data.item.status, 'candidate');
      assert.equal(added.data.lifecycle.counts.candidate, 1);
      assert.equal(added.data.lifecycle.counts.active, 0);

      // 待确认不进上下文。
      const preview = await (await call({ op: 'context', scenario: 'practice', budget: 1500 })).json();
      assert.equal(preview.data.context.items.some(item => item.text.includes('进程调度')), false);

      const confirmed = await (await call({ op: 'lifecycle', action: 'confirm', id: added.data.item.id })).json();
      assert.equal(confirmed.data.item.status, 'active');
      assert.ok(confirmed.data.item.lastConfirmedAt);
      const practice = await (await call({ op: 'context', scenario: 'practice', budget: 1500 })).json();
      assert.equal(practice.data.context.items.some(item => item.text.includes('进程调度')), true, '确认后才注入');

      const resolved = await (await call({ op: 'lifecycle', action: 'resolve', id: added.data.item.id })).json();
      assert.equal(resolved.data.item.status, 'resolved');
      const afterResolve = await (await call({ op: 'context', scenario: 'practice', budget: 1500 })).json();
      assert.equal(afterResolve.data.context.items.some(item => item.text.includes('进程调度')), false, '已解决不再当薄弱点');

      const reopened = await (await call({ op: 'lifecycle', action: 'reopen', id: added.data.item.id })).json();
      assert.equal(reopened.data.item.status, 'active');

      const edited = await (await call({ op: 'lifecycle', action: 'edit', id: added.data.item.id, item: { content: '「进程调度」错题要先把状态变化画出来。' } })).json();
      assert.equal(edited.data.item.content, '「进程调度」错题要先把状态变化画出来。');

      const second = await (await call({
        op: 'lifecycle', action: 'candidate',
        item: { id: 'sug-second', content: '复习前先合上书复述一遍。', key: '复习节奏', kind: 'habit' },
      })).json();
      assert.equal(second.data.item.status, 'candidate');
      const ignored = await (await call({ op: 'lifecycle', action: 'ignore', id: 'sug-second' })).json();
      assert.equal(ignored.data.item.status, 'archived');
      assert.equal(ignored.data.lifecycle.counts.active, 1);

      const file = await fs.readFile(path.join(dir, '.deepstudy', 'memory-lifecycle.json'), 'utf8');
      assert.match(file, /状态|status/);
      const stored = JSON.parse(file);
      assert.equal(stored.items.find(item => item.id === 'sug-second').status, 'archived');

      const missing = await (await call({ op: 'lifecycle', action: 'confirm', id: 'mem-nope' })).json();
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'lifecycle-item');
      const malformed = await (await call({ op: 'lifecycle', action: 'confirm', id: 'bad id!' })).json();
      assert.equal(malformed.error.code, 'lifecycle-id');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('「你可能已经解决了」只是复核信号：跨两天独立答对才提示，不自动改状态', async () => {
  const dir = await workspace();
  try {
    seq = 0;
    await fs.writeFile(path.join(dir, '.deepstudy', 'events.ndjson'), [
      answer(daysAgo(5), { correct: false }),
      answer(daysAgo(3), { itemId: 'i1', correct: true }),
      answer(daysAgo(1), { itemId: 'i1', correct: true }),
    ].map(event => JSON.stringify(event)).join('\n') + '\n');
    await withHome(dir, async () => {
      const call = body => handleLoopRoute('memory', post('memory', body), {});
      const added = await (await call({
        op: 'lifecycle', action: 'candidate',
        item: { id: 'mem-weakness', content: '「进程调度」的时间片切换还没弄清。', key: '易错点', kind: 'weakness', scope: 'node', subjectSlug: 'os', nodeId: 'n1', nodeTitle: '进程调度' },
      })).json();
      await call({ op: 'lifecycle', action: 'confirm', id: added.data.item.id });
      const list = await (await call({ op: 'lifecycle' })).json();
      const item = list.data.lifecycle.items.find(row => row.id === 'mem-weakness');
      assert.equal(item.status, 'active', '信号不自动改状态');
      assert.equal(item.signal.independentCorrects, 2);
      assert.equal(item.signal.suggestResolve, true);
      assert.ok(item.signal.lastIndependentCorrectAt);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
