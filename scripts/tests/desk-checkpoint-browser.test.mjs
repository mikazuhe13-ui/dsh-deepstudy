import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { chrome, notePage } from './note-browser-fixture.mjs';

const browser = { skip: !chrome && 'Set CHROME_PATH to Chrome or Edge' };
const area = '/study/a';
const self = { nodeId: 'intro', title: '面积的含义', level: 2, reason: 'recall', reads: 1,
  answered: 0, correct: 0, independent: 0, variants: 0, recall: 'good',
  checkpoint: { ready: false, covered: 0, total: 2, available: 3, reason: 'unattempted', action: 'check' } };
const hinted = { ...self, answered: 1, correct: 1, reason: 'hint-only', focus:'长方形的面积', checkpoint: { ...self.checkpoint, reason: 'hinted' } };
const ready = { ...self, level: 3, reason: 'independent-correct', answered: 3, correct: 3, independent: 2,
  checkpoint: { ready: true, covered: 2, total: 2, available: 3, reason: 'ready', action: 'next' } };
const noPool = { ...self, nodeId: 'end', title: '从平面到立体', reads: 0, level: 1, reason: 'in-progress', recall: null,
  checkpoint: { ready: false, covered: 0, total: 0, available: 0, reason: 'no-pool', action: 'recall' } };
const report = (row, slug = 'math') => ({ subjects: [{ slug, nodes: [row, noPool] }] });

// Open the released client, not a test copy of the course or review components.
// Only the slot host, local preferences and HTTP boundary are supplied here.
async function open(t, { width = 1280, initial = report(self), delay = false } = {}) {
  const page = await notePage(t, { width, height: 780 });
  page.setDefaultTimeout(8000);
  await page.evaluate(({ area, initial, delay }) => {
    const prefs = { view: 'courses', area, designTheme: 'light', designMotion: 'reduced' };
    Object.defineProperty(window, 'localStorage', { value: {
      getItem: key => key === 'deepstudy.prefs.v4' ? JSON.stringify(prefs) : null, setItem() {},
    } });
    const attempts = { coverage: { total: 2, answered: 0, right: 0, independent_right: 0 },
      questions: { explain: { 上次结果: { 自评: '答对了' } } } };
    const intro = { id: 'intro', title: '面积的含义', tier: '学习中', attempts,
      lesson_md: '面积表示一个平面区域的大小。例如，长方形的面积等于长乘宽。\n\n练习：一个长方形长 4 米、宽 3 米，求它的面积。' };
    const end = { id: 'end', title: '从平面到立体', tier: '未开始', lesson_md: '用底面积和高计算长方体的体积。' };
    const subjects = [{ slug: 'math', name: '数学', nodes: [intro, end] },
      { slug: 'physics', name: '物理', nodes: [{ ...intro, title: '运动的描述', lesson_md: '描述运动首先要选择参照物。' }, end] }];
    const state = window.checks = { report: initial, calls: [], delay };
    window.fetch = async (url, init = {}) => {
      const action = url.split('?')[0].split('/').pop();
      const payload = init.body ? JSON.parse(init.body) : {};
      state.calls.push({ action, payload });
      const ok = data => Response.json({ ok: true, data });
      switch (action) {
        case 'area': return ok({ dirs: [{ path: area, name: '学习区', exists: true, isDefault: true }, {path:'/study/b',name:'另一区',exists:true}], current: area });
        case 'library': return ok({ workspace: area, subjects });
        case 'notes': return Response.json({ resources: {}, resourceVersions: {} });
        case 'overview': return ok(null);
        case 'session-summary': return ok({ events: 1, minutes: 3, newNodes: 0, mastered: [],
          weak: [{subjectSlug: 'physics', nodeId: 'intro', title: '运动的描述'}] });
        case 'recall': return payload.op === 'submit'
          ? ok({ grade: payload.grade, at: '2026-12-01T00:00:00Z', dueAt: '2026-12-03T00:00:00Z' })
          : ok({ available: true, last: null });
        case 'mastery': {
          const result = state.report;
          if (state.delay) {
            state.delay = false;
            await new Promise(resolve => { state.release = resolve; });
          }
          return result ? ok(result) : Response.json({ error: '服务暂不可用' }, { status: 503 });
        }
        case 'session': return ok({ sessionId: 'check-1', mode: 'check', items: [{ kind: 'original',
          itemId: 'area-1', itemVersion: 'v1', subjectSlug: 'math', nodeId: 'intro', nodeTitle: intro.title,
          question: '长 4 米、宽 3 米的长方形面积是多少平方米？', options: ['12', '7'], hint: ['想一想面积公式。'] }] });
        case 'answer': return ok({ correct: true, correctChoice: 0, usedHint: payload.usedHint, grade: 'hard',
          explanation: '长乘宽得到十二平方米。', dueAt: '2026-12-02T00:00:00Z' });
        default: return Response.json({ error: 'Unexpected API' }, { status: 400 });
      }
    };
    const mount = document.querySelector('#mount');
    mount.className = '';
    window.__ModuleLoader__ = { load(mod) {
      mod.factory(id => id === 'react' ? React : ReactDOM).apply({ slots: {
        inject(name, run) { if (name === 'main') run(); },
        register(def, View) { ReactDOM.createRoot(mount).render(React.createElement(View)); },
      } });
    } };
  }, { area, initial, delay });
  await page.addScriptTag({ path: fileURLToPath(new URL('../../dist/client.js', import.meta.url)) });
  await page.locator('.loop-node-item').filter({ hasText: self.title }).click();
  await page.locator('.loop-accept').waitFor();
  return page;
}

const calls = (page, action) => page.evaluate(name => checks.calls.filter(c => c.action === name).map(c => c.payload), action);
const setReport = (page, data) => page.evaluate(value => { checks.report = value; }, data);
async function card(page, reason, action) {
  const panel = page.locator(`.loop-accept[data-checkpoint="${reason}"]`);
  await panel.waitFor();
  const primary = panel.locator(`button[data-next="${action}"]`);
  await primary.waitFor();
  assert.ok(await primary.isEnabled());
  if (reason !== 'ready') {
    assert.equal(await panel.locator('[data-next=next]').count(), 0);
    assert.equal(await panel.evaluate(el => el.classList.contains('is-pass')), false);
  }
  await panel.scrollIntoViewIfNeeded();
  const clipped = await panel.evaluate(el => {
    const bounds = el.closest('.loop-course-main').getBoundingClientRect();
    return [el, ...el.querySelectorAll('button')].filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.width && (rect.left < bounds.left - 1 || rect.right > Math.min(innerWidth, bounds.right) + 1 || node.scrollWidth > node.clientWidth + 1);
    }).map(node => node.className);
  });
  assert.deepEqual(clipped, [], `课节卡或按钮越界：${reason}`);
  if (process.env.DSH_CHECKPOINT_SHOTS === '1') {
    const dir = new URL('../../docs/shots/checkpoint/', import.meta.url);
    await mkdir(dir, { recursive: true });
    await panel.screenshot({ path: fileURLToPath(new URL(`${reason}-${page.viewportSize().width}.png`, dir)), animations: 'disabled' });
  }
  return primary;
}

test('从学习结算巩固同名节点时，实际进入所选科目而非当前科目', browser, async t => {
  const page = await open(t);
  await page.getByRole('button', { name: '结束学习', exact: true }).click();
  await page.locator('.loop-summary-lists button').click();
  assert.equal(await page.locator('#loop-reader-title').textContent(), '运动的描述');
  assert.equal((await calls(page, 'session-summary'))[0].area, area);
  assert.deepEqual((await calls(page, 'mastery')).at(-1), { area, subjectSlug: 'physics' });
});

test('自测时暂时隐藏宽屏课节侧栏，返回仍保留笔记编辑器与未提交的公式', browser, async t => {
  const page = await open(t, { width: 1600 });
  const check = await card(page, 'unattempted', 'check');
  const side = page.locator('#loop-lesson-desk');
  await side.getByRole('button', {name:'笔记',exact:true}).click();
  await side.locator('[data-tool=insert]').click(); await side.locator('[data-insert-action=formula]').click();
  const field = side.locator('.loop-note-formula-input');
  await field.fill('a+b'); await check.click(); await page.locator('.loop-question-card').waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator('.loop-review-exit').click(); await card(page, 'unattempted', 'check');
  assert.equal(await field.count(), 1, '不能因临时隐藏而卸载课节侧栏');
  assert.equal(await field.inputValue(), 'a+b');
});

test('仅自评不能通过；本节检测带入学习区、科目和课节，退出与看提示答对后均回到原课', browser, async t => {
  const page = await open(t);
  assert.equal(await page.locator('.loop-accept.is-pass').count(), 0, '只有自评答对也被判为达标');
  const check = await card(page, 'unattempted', 'check');
  assert.deepEqual(await calls(page, 'session'), []);
  assert.deepEqual((await calls(page, 'mastery')).at(-1), { area, subjectSlug: 'math' });
  const draft = page.locator('.loop-recall-text');
  await draft.fill('退出检测后原课的复述草稿仍应保留');
  await check.click();
  await page.locator('.loop-question-card').waitFor();
  assert.equal(await check.isVisible(), false, '检测期间课程操作应隐藏');
  // 模拟外部学习区切换作用于同一个全局目录状态。
  await page.locator('.loop-area-select').evaluate(el => { el.value='/study/b'; el.dispatchEvent(new Event('change', {bubbles:true})); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator('.loop-review-exit').click();
  assert.equal(await page.locator('.loop-area-select').inputValue(), area);
  assert.deepEqual(await calls(page, 'session'), [{ mode: 'check', area, subjectSlug: 'math', nodeId: 'intro' }]);
  assert.deepEqual(await calls(page, 'answer'), []);
  await page.waitForFunction(() => checks.calls.filter(c => c.action === 'mastery').length >= 2);
  const again = await card(page, 'unattempted', 'check');
  assert.equal(await draft.inputValue(), '退出检测后原课的复述草稿仍应保留');
  await again.click();
  await page.locator('.loop-hint button').click();
  await page.locator('.loop-option').first().click();
  await page.locator('.loop-confidence-btn').first().click();
  await page.locator('.loop-question-actions button').click();
  await page.locator('.loop-feedback-actions .loop-btn-primary').waitFor();
  assert.equal((await calls(page, 'answer'))[0].usedHint, true);
  await setReport(page, report(hinted));
  await page.locator('.loop-feedback-actions .loop-btn-primary').click();
  assert.match(await page.locator('.loop-summary-actions button').textContent(), /返回本节/);
  await page.locator('.loop-summary-actions .loop-btn-primary').click();
  await card(page, 'hinted', 'check');
  assert.match(await page.locator('.loop-accept').innerText(), /长方形的面积/);
  assert.match(await page.locator('.loop-unit-strip').innerText(), /独立答对 0 \/ 答过 1/);
  assert.equal(await page.locator('#loop-reader-title').textContent(), self.title);
  assert.equal(await draft.inputValue(), '退出检测后原课的复述草稿仍应保留');
});

test('窄屏：覆盖不足时仍需检测，达标后进入下一节，无题池则直接复述并刷新证据', browser, async t => {
  const partial = { ...ready, focus:'长方形的面积', checkpoint: { ...self.checkpoint, reason: 'partial', covered: 1 } };
  const page = await open(t, { width: 360, initial: report(partial) });
  await card(page, 'partial', 'check');
  assert.match(await page.locator('.loop-accept').innerText(), /1\s*\/\s*2/);
  const refresh = page.getByRole('button', { name: '刷新当前页', exact: true });
  const miss = { ...self, level: 1, reason: 'wrong-only', answered: 1, recall: null,
    checkpoint: { ...self.checkpoint, reason: 'miss' } };
  const consolidate = { ...ready, level: 2, answered: 6, correct: 2, reason: 'hint-only',
    checkpoint: { ...self.checkpoint, reason: 'consolidate', covered: 2 } };
  for (const sample of [miss, consolidate]) {
    await setReport(page, report(sample));
    await refresh.click();
    await card(page, sample.checkpoint.reason, 'check');
  }
  await setReport(page, report(ready));
  await refresh.click();
  await (await card(page, 'ready', 'next')).click();
  const recall = await card(page, 'no-pool', 'recall');
  assert.equal(await page.locator('#loop-reader-title').textContent(), noPool.title);
  assert.doesNotMatch(await page.locator('.loop-accept').innerText(), /0\s*\/\s*0/);
  const field = page.locator('.loop-recall-text');
  await field.waitFor();
  await recall.click();
  await page.locator('.loop-recall-text:focus').waitFor();
  await field.fill('长方体每一层的面积相同，用底面积乘以高度就能得到体积。');
  await page.locator('.loop-recall-grade').first().click();
  const before = (await calls(page, 'mastery')).length;
  await setReport(page, { subjects: [{ slug: 'math', nodes: [ready, { ...noPool, level: 2, reason: 'recall', recall: 'good' }] }] });
  await page.locator('.loop-recall-actions .loop-btn-primary').click();
  await page.locator('.loop-recall-receipt').waitFor();
  await page.waitForFunction(n => checks.calls.filter(c => c.action === 'mastery').length > n, before);
  const saves = (await calls(page, 'recall')).filter(c => c.op === 'submit');
  assert.equal(saves.length, 1);
  assert.deepEqual([saves[0].area, saves[0].subjectSlug, saves[0].nodeId, saves[0].grade], [area, 'math', 'end', 'good']);
  await card(page, 'no-pool', 'recall');
  assert.match(await page.locator('.loop-accept-facts').innerText(), /L2/);
  assert.deepEqual(await calls(page, 'session'), []);
});

test('失效、旧版和科目错配的报告不放行，重试后只采信本课数据', browser, async t => {
  const page = await open(t, { initial: null });
  const unavailable = page.locator('.loop-accept[data-checkpoint=unavailable]');
  for (const next of [report({ ...ready, checkpoint: undefined }), report(ready, 'physics'),
    report({ ...ready, nodeId: 'other' }), report({ ...ready, checkpoint: { ...ready.checkpoint, covered: 1 } }), report(ready)]) {
    await unavailable.waitFor();
    assert.equal(await unavailable.locator('[data-next=next], [data-next=check]').count(), 0);
    assert.equal(await page.locator('.loop-accept.is-pass').count(), 0);
    await page.evaluate(value => { checks.report = value; checks.delay = true; checks.release = null; }, next);
    await unavailable.locator('.loop-accept-retry').click();
    await page.waitForFunction(() => !!checks.release);
    await page.locator('.loop-accept[data-checkpoint=loading]').waitFor();
    await page.evaluate(() => checks.release());
  }
  await card(page, 'ready', 'next');
  assert.deepEqual(await calls(page, 'session'), []);
});

test('跨科目同名 ID：先返回的本课提示结果不能被迟到的上科达标报告替换', browser, async t => {
  const page = await open(t, { initial: report(ready), delay: true });
  await page.waitForFunction(() => !!checks.release);
  const loading = page.locator('.loop-accept[data-checkpoint=loading]');
  await loading.waitFor();
  assert.equal(await loading.locator('[data-next=next], [data-next=check]').count(), 0);
  const physics = { ...hinted, title: '运动的描述' };
  await setReport(page, { subjects: [...report(ready).subjects, ...report(physics, 'physics').subjects] });
  await page.locator('.loop-subject-btn').filter({ hasText: '物理' }).click();
  await page.locator('.loop-node-item').filter({ hasText: physics.title }).click();
  await card(page, 'hinted', 'check');
  assert.deepEqual((await calls(page, 'mastery')).at(-1), { area, subjectSlug: 'physics' });
  await page.evaluate(async () => {
    checks.release();
    // Let the fetch promise, response.json() and React render settle before checking for a stale overwrite.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await page.locator('.loop-accept').getAttribute('data-checkpoint'), 'hinted');
  assert.equal(await page.locator('#loop-reader-title').textContent(), physics.title);
  assert.equal(await page.locator('.loop-accept [data-next=next]').count(), 0);
});
