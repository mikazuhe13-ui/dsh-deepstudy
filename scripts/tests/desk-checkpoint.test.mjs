import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LoopStore } from '../../lib/loop/store.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';
import { getOpenAiSkillUi } from '../../bin/openai-skill-ui.mjs';

const target = { subjectSlug: 'math', nodeId: 'intro' };
const question = q => ({ kind: '客观题', q, opts: ['甲', '乙'], ans: 0, why: '测试解析' });
const pool = { 方向: [question('方向一'), question('方向二')], 大小: [question('大小')] };
async function fixture(t, bank = pool) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'ds-checkpoint-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const at = slug => path.join(workspace, '.learning', 'subjects', slug);
  for (const slug of ['math', 'other']) {
    const dir = at(slug);
    await mkdir(path.join(dir, 'lessons'), { recursive: true });
    await writeFile(path.join(dir, 'subject.yaml'), `name: ${slug}\n`);
    await writeFile(path.join(dir, 'curriculum.yaml'), 'nodes:\n  - id: intro\n    title: 入门\n    status: 未开始\n  - id: other\n    title: 其他\n    status: 已学完\n');
    for (const id of ['intro','other']) {
      await writeFile(path.join(dir,'lessons',`01-${id}.md`), '## 正文');
      await writeFile(path.join(dir,'lessons',`01-${id}.quiz.json`), JSON.stringify(bank));
    }
  }
  let time = Date.parse('2026-01-01T12:00:00Z');
  const store = new LoopStore({ workspace, now: () => new Date(time) });
  const report = async () => (await store.mastery('math')).subjects[0].nodes[0];
  const check = (limit = 3) => store.session('check', limit, undefined, target);
  const answer = async (item, choice = 0, usedHint = false) => {
    time += 1000;
    return store.answer({ operationId: randomUUID(), itemId: item.itemId, itemVersion: item.itemVersion, choice, usedHint, confidence:'sure' });
  };
  return { workspace, dir: at('math'), store, report, check, answer, advance: ms => { time += ms; } };
}

test('只测当前课节：每个知识点至多一题，不泄露答案，不污染全局检测或写进度', async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.report()).checkpoint, { total:2, covered:0, available:3, ready:false, reason:'unattempted', action:'check' });
  const session = await f.check();
  assert.deepEqual(session.items.map(i => i.question), ['方向一','大小']);
  for (const item of session.items) {
    assert.equal(item.nodeId, 'intro'); assert.equal(item.subjectSlug, 'math');
    assert.ok(!('explanation' in item) && !('correctIndex' in item));
  }
  assert.ok((await f.store.session('check')).items.every(i => i.nodeId === 'other'));
  assert.deepEqual(await readdir(f.workspace), ['.learning']);
  assert.equal((await f.store.snapshot()).events.length, 0);
});

test('一道独立答对不覆盖其他知识点；提示、立即订正不放行，等到可复测后再更新', async t => {
  const f = await fixture(t);
  const [one, two] = (await f.check()).items;
  await f.answer(one);
  const partial = await f.report();
  assert.equal(partial.level, 3); assert.equal(partial.checkpoint.reason, 'partial');
  assert.equal(partial.focus, '大小');
  assert.equal(partial.checkpoint.covered, 1); assert.equal(partial.checkpoint.ready, false);
  assert.deepEqual((await f.check()).items.map(i => i.itemId), [two.itemId]);
  await f.answer(two, 0, true);
  assert.deepEqual((await f.report()).checkpoint, { total:2, covered:1, available:0, ready:false, reason:'hinted', action:'recall' });
  assert.deepEqual((await f.check()).items, []);
  f.advance(86400000); assert.equal((await f.report()).checkpoint.action, 'check');
  await f.answer(two, 1); assert.ok((await f.answer(two)).retry);
  const after = await f.report();
  assert.equal(after.checkpoint.reason, 'miss'); assert.equal(after.checkpoint.covered, 1);
  assert.equal(after.independent, 1); assert.equal(after.answered, 3);
  f.advance(7 * 86400000); await f.answer(two);
  assert.equal((await f.report()).checkpoint.action, 'next');
  assert.equal((await f.report()).checkpoint.ready, true);
  assert.equal((await f.report()).focus, null);
  await f.answer((await f.check()).items.find(i => i.targetSkill === '方向'), 1);
  assert.equal((await f.report()).checkpoint.ready, false);
});

test('复述、阅读和自评不代替客观题；没有可判分题时不宣称掌握', async t => {
  const f = await fixture(t, { 复述: [{ kind:'主观题', q:'自己讲解' }] });
  await f.store.lessonRead({ ...target, activeMs: 45000 });
  await f.store.recall({ ...target, op:'submit', operationId:randomUUID(), text:'我可以用自己的语言讲清楚这个概念和反例。', grade:'good' });
  const data = await f.report();
  assert.equal(data.level, 2);
  assert.deepEqual(data.checkpoint, { total:0, covered:0, available:0, ready:false, reason:'no-pool', action:'recall' });
  assert.deepEqual((await f.check()).items, []);
});

test('旧作答台账同节点不同科目互不串联；独立证据比例不足不建议进入下一节', async t => {
  const f = await fixture(t, { 方向: [question('甲')] });
  await mkdir(path.join(f.dir,'attempts'));
  const history = [false,false,true].map((right,i) => ({ 对:right, 选:right?0:1, 时:`2025-11-0${i+1}T12:00:00Z` }));
  await writeFile(path.join(f.dir,'attempts','01-intro.json'), JSON.stringify({ 节点:'intro', 题:{'方向#0':{ 作答历史:history }} }));
  const row = await f.report();
  assert.equal(row.level, 2);assert.equal(row.checkpoint.reason,'consolidate');assert.equal(row.checkpoint.action,'check');
  assert.equal((await f.store.mastery('other')).subjects[0].nodes[0].checkpoint.covered, 0);
});

test('已更换原题的旧指纹不授予新题成绩，也不挡住新题检测', async t => {
  const f = await fixture(t, { 方向:[question('旧题')] });
  await f.answer((await f.check()).items[0]);
  await writeFile(path.join(f.dir,'lessons','01-intro.quiz.json'), JSON.stringify({ 方向:[question('全新考点')] }));
  assert.equal((await f.report()).checkpoint.reason, 'unattempted');
  assert.equal((await f.check()).items[0].question, '全新考点');
  assert.equal((await f.store.snapshot()).events.length, 1, '保留原始历史');
});

test('课程检测请求必须完整对应学习区、科目、节点，不退回其他课程', async t => {
  const f = await fixture(t);
  const home = path.join(f.workspace, 'home'); await mkdir(home);
  await writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({workspace:f.workspace}));
  const before = process.env.DSH_HOME; process.env.DSH_HOME = home;
  t.after(() => { if (before == null) delete process.env.DSH_HOME; else process.env.DSH_HOME = before; });
  const request = params => handleLoopRoute('session', new Request('http://local' + LOOP_ROUTES.session, {
    method:'POST', body:JSON.stringify({mode:'check',area:f.workspace,...params}) }));
  assert.equal((await request({subjectSlug:'math'})).status, 400);
  assert.equal((await request({nodeId:'intro'})).status, 400);
  assert.equal((await request({...target, area:''})).status, 400);
  assert.equal((await request({...target, area:home})).status, 400);
  assert.equal((await request({...target, nodeId:'absent'})).status, 404);
  const session = (await (await request(target)).json()).data;
  assert.deepEqual(session.items.map(i=>[i.subjectSlug,i.nodeId]),[['math','intro'],['math','intro']]);
});

test('变式归入原知识点；被举报的题不再贡献覆盖，暂不做的专项不再作为检测候选', async t => {
  const f = await fixture(t, { 方向: [question('原题')] });
  const first = (await f.check()).items[0]; await f.answer(first, 1);
  const variant = (angle, stem) => ({ angle, question:stem, options:['选甲','选乙','选丙','选丁'], correctIndex:0, explanation:'比较条件。' });
  const set = await f.store.publish({skillId:first.skillId, sourceQuestionIds:[first.itemId], rationale:'检验方向判断在不同情境下是否仍然可靠。',
    items:[variant('new-context','换成反方向后如何判断？'),variant('reverse','从结果反推最初的方向。')]});
  const item = (await f.check()).items[0]; assert.equal(item.kind,'variant');
  assert.equal((await f.report()).focus,'方向');
  await f.answer(item);
  const passed = await f.report(); assert.equal(passed.level, 4); assert.equal(passed.checkpoint.total,1); assert.ok(passed.checkpoint.ready);
  await f.store.flag({ operationId:randomUUID(), itemId:item.itemId, reason:'wrong-key' });
  assert.equal((await f.report()).checkpoint.reason,'miss');
  await f.store.retire({ operationId:randomUUID(),setId:set.setId });
  assert.equal((await f.report()).checkpoint.action,'recall');
  assert.deepEqual((await f.check()).items, []);
});

test('新增课节诊断协议保留明确调用边界且不破坏既有技能打包', async () => {
  const ui = getOpenAiSkillUi('lesson-checkpoint');
  assert.match(ui,/allow_implicit_invocation: false/);
  assert.match(ui,/\$lesson-checkpoint/);
  const terms = await readFile(new URL('../../LICENSE', import.meta.url), 'utf8');
  assert.match(terms,/Copyright \(c\) 2026 Cattofu/);assert.match(terms,/The above copyright notice and this permission notice/);
});
