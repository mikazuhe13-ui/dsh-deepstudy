/* DeepStudy · 视频学习工作台（真实浏览器）
   用发布包里的 dist/client.js 挂载 KnowledgeVideo，后端用假 loopCall：
   验证取字幕 → 逐句跳转 → 标重点（落 localStorage）→ 搜索/只看重点 → 导入知识库。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));

test('视频工作台：播放器、逐句跳转、重点、搜索与导入', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // 外链播放器不在这里验证：嵌入页用空白文档应答，避免测试去连 YouTube。
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('http://video.test/'))
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount"></div></body>' });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
  });
  await page.goto('http://video.test/');
  const vendor = await (await import('esbuild')).build({
    stdin: { resolveDir: process.cwd(), contents:
      'window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };' },
    bundle: true, write: false, platform: 'browser',
  });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function StudyKnowledge(', `
    const __style = document.createElement("style"); __style.textContent = LOOP_CSS; document.head.append(__style);
    window.__mountVideo = lang => {
      const dict = lang === "en" ? LOOP_EN : LOOP_ZH;
      loopLocale.t = (key, params) => Object.entries(params || {}).reduce((text, [name, value]) => text.replaceAll("{" + name + "}", value), dict[key] || key);
      const calls = [];
      const fixture = () => window.__videoFixture;
      loopCall = async (action, payload) => {
        calls.push({ action, payload });
        if (action === "video" && fixture() && ["resolve", "transcript"].includes(payload.op)) return fixture();
        if (action === "video" && payload.op === "resolve")
          return { provider: "youtube", id: "dQw4w9WgXcQ", part: 1 };
        if (action === "video" && payload.op === "transcript")
          return { provider: "youtube", id: "dQw4w9WgXcQ", part: 1, title: "导数入门", segments: [
            { at: 0, text: "开场：这节课讲导数" },
            { at: 12, text: "导数的定义是瞬时变化率" },
            { at: 90, text: "切线斜率就是导数" },
            { at: 400, text: "最后做一道练习" },
          ] };
        if (action === "video") return { provider: "youtube", invidiousApiUrl: "", invidiousBrowserUrl: "", transcriptAdapter: "youtube-transcript-api", updatedAt: "" };
        if (action === "knowledge" && payload.op === "import") return { task: { id: "task-1", state: "queued" } };
        return {};
      };
      window.__calls = calls;
      const root = ReactDOM.createRoot(document.querySelector("#mount"));
      root.render(h("div", { className: "loop-root", "data-loop-theme": "light", "data-loop-accent": "jade" },
        h(KnowledgeVideo, {
          area: window.__area, libraries: [{ id: "kb-1", title: "线性代数" }], libraryId: "kb-1", busy: false,
          onPickLibrary() {}, onTask() {}, onImported() {}, onNeedLibrary() {},
        })));
      window.__unmountVideo = () => root.unmount();
    };
    function StudyKnowledge(`) });
  assert.deepEqual(errors, []);

  await page.evaluate(() => window.__mountVideo('zh'));
  await page.locator('input[type="url"]').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await page.getByRole('button', { name: LOOP_ZH['knowledge.video.fetch'] }).click();

  const rows = page.locator('.loop-kn-body li');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 4, '四句字幕都要渲染');
  assert.equal(await page.locator('iframe[title="' + LOOP_ZH['knowledge.video.player'] + '"]').count(), 1, '有链接就有播放器');
  assert.equal(await page.getByRole('button', { name: /00:12 导数的定义/ }).count(), 1, '章节条要能定位到章节');

  // 点第二句：高亮当前句，并让播放器跳到 12 秒。
  await page.locator('.loop-kn-body li button').nth(2).click();
  const active = page.locator('.loop-kn-body li').nth(1);
  assert.equal(await active.locator('[aria-current="true"]').count(), 1, '点过的那句要标记为当前句');
  assert.match(await page.locator('iframe').getAttribute('src'), /start=12/, '嵌入播放器跳到该秒');

  // 标重点：按钮状态与 localStorage 同步。
  await active.getByRole('button', { name: LOOP_ZH['knowledge.video.mark'] }).click();
  assert.equal(await active.getByRole('button', { name: LOOP_ZH['knowledge.video.unmark'] }).count(), 1);
  const markKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('deepstudy-video-marks:v2:')));
  assert.ok(markKey);
  const saved = await page.evaluate(key => localStorage.getItem(key), markKey);
  assert.deepEqual(JSON.parse(saved), [1]);

  // 只看重点：只剩刚才那条。
  await page.getByRole('button', { name: new RegExp(LOOP_ZH['knowledge.video.marksOnly'].replace('{n}', '1')) }).click();
  assert.equal(await page.locator('.loop-kn-body li').count(), 1);
  await page.getByRole('button', { name: /只看重点/ }).click();

  // Esc 直接退出「只看重点」，不必去点那个小按钮。
  await page.getByRole('button', { name: /只看重点/ }).click();
  assert.equal(await page.locator('.loop-kn-body li').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.loop-kn-body li').count(), 4, 'Esc 要退回全量列表');

  // 取消最后一条重点后自动退出过滤，不留一个空列表。
  await page.getByRole('button', { name: new RegExp(LOOP_ZH['knowledge.video.marksOnly'].replace('{n}', '1')) }).click();
  assert.equal(await page.locator('.loop-kn-body li').count(), 1);
  await page.locator('.loop-kn-body li').first().getByRole('button', { name: LOOP_ZH['knowledge.video.unmark'] }).click();
  assert.equal(await page.locator('.loop-kn-body li').count(), 4, '取消最后一条重点要自动退出过滤');
  assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), markKey)), []);
  // 重新标上，后面的导入要带「重点」段。
  await page.locator('.loop-kn-body li').nth(1).getByRole('button', { name: LOOP_ZH['knowledge.video.mark'] }).click();

  const search = page.locator('input[type="search"]');
  const filter = page.getByRole('button', { name: /只看重点/ });
  await filter.click();
  await search.fill('切线');
  assert.equal(await rows.count(), 0);
  assert.ok(await page.getByText('0 / 4 句').count());
  await search.press('Escape');
  assert.equal(await search.inputValue(), '切线');
  assert.equal(await rows.count(), 1);
  await search.press('Escape');
  assert.equal(await rows.count(), 4);
  await filter.click();
  await search.fill('切线');
  await page.getByRole('button', { name: '显示全部' }).click();
  assert.equal(await rows.count(), 4);
  assert.equal(await search.inputValue(), '');
  assert.equal(await filter.getAttribute('aria-pressed'), 'false');

  // 搜索过滤。
  await page.locator('input[type="search"]').fill('切线');
  assert.equal(await page.locator('.loop-kn-body li').count(), 1);
  await page.locator('input[type="search"]').fill('不存在的句子');
  assert.ok(await page.getByText(LOOP_ZH['knowledge.video.noMatch']).count());
  await page.locator('input[type="search"]').fill('');

  // 导入：带重点的文档走 knowledge import，并把重点写进正文。
  await page.getByRole('button', { name: /导入到/ }).click();
  const imported = await page.evaluate(() => window.__calls.filter(call => call.payload && call.payload.op === 'import'));
  assert.equal(imported.length, 1);
  const body = Buffer.from(imported[0].payload.files[0].data, 'base64').toString('utf8');
  assert.match(body, /^# 导数入门/);
  assert.match(body, /## 重点/);
  assert.match(body, /\[00:12\]\(https:\/\/youtu\.be\/dQw4w9WgXcQ\?t=12\) 导数的定义是瞬时变化率/);
  assert.match(body, /## 字幕与文字稿/);

  await page.locator('input[type="url"]').fill('https://example.org/lesson.mp4');
  await page.getByRole('button', { name: LOOP_ZH['knowledge.video.fetch'] }).click();
  await page.getByText(LOOP_ZH['knowledge.video.noCaptions']).waitFor();
  assert.equal(await page.getByRole('button', { name: /导入到/ }).count(), 0);
  await page.getByRole('button', { name: LOOP_ZH['knowledge.video.addCaptions'] }).click();
  await page.locator('textarea').fill('字幕');
  await page.getByRole('button', { name: LOOP_ZH['knowledge.video.parse'] }).click();
  await rows.first().waitFor();
  assert.equal(await page.locator('video').getAttribute('src'), 'https://example.org/lesson.mp4');
  assert.deepEqual(errors, []);
  const loadPart = async (part, text) => {
    await page.evaluate(({ part, text }) => { window.__videoFixture = { provider: 'bilibili', id: 'BV123', part, title: '同名课', segments: [{ at: 0, text }] }; }, { part, text });
    await page.locator('input[type="url"]').fill('https://www.bilibili.com/video/BV123?p=' + part);
    await page.getByRole('button', { name: LOOP_ZH['knowledge.video.fetch'] }).click();
    await rows.first().waitFor();
  };
  const unmark = rows.getByRole('button', { name: LOOP_ZH['knowledge.video.unmark'] });
  await loadPart(1, '开头');
  await rows.first().getByRole('button', { name: LOOP_ZH['knowledge.video.mark'] }).click();
  await loadPart(2, '开头');
  assert.equal(await unmark.count(), 0, '不同分集不共用重点');
  await loadPart(1, '更新字幕');
  assert.equal(await unmark.count(), 0, '字幕变化不套用旧序号');
  await loadPart(1, '开头');
  await unmark.waitFor();
  await page.evaluate(() => { window.__unmountVideo(); window.__area = 'another'; window.__mountVideo('zh'); });
  await loadPart(1, '开头');
  assert.equal(await unmark.count(), 0, '不同学习区不共用重点');
  await page.evaluate(() => { window.__unmountVideo(); window.__mountVideo('zh'); });
  const paste = async text => {
    await page.evaluate(text => { window.__videoFixture = { segments: [{ at: 0, text }] }; }, text);
    await page.locator('textarea').fill(text);
    await page.getByRole('button', { name: LOOP_ZH['knowledge.video.parse'] }).click();
    await rows.first().waitFor();
  };
  const upload = async () => {
    await page.getByRole('button', { name: /导入到/ }).click();
    return page.evaluate(() => window.__calls.findLast(call => call.payload.op === 'import').payload.files[0]);
  };
  await paste('第一份字幕');
  await rows.first().getByRole('button', { name: LOOP_ZH['knowledge.video.mark'] }).click();
  const first = await upload();
  await unmark.click();
  const again = await upload();
  assert.equal(first.name, again.name, '只改重点再次导入应更新同一篇');
  assert.notEqual(first.data, again.data);
  await page.getByRole('button', { name: LOOP_ZH['knowledge.video.addCaptions'] }).click();
  await paste('第二份字幕');
  assert.equal(await unmark.count(), 0);
  const second = await upload();
  assert.match(first.name, /^deepstudy-video-[a-f0-9]{16}\.md$/);
  assert.notEqual(first.name, second.name);
  assert.doesNotMatch(Buffer.from(second.data, 'base64').toString('utf8'), /## 重点/);
  assert.deepEqual(errors, []);
  await page.evaluate(() => window.__unmountVideo());
});
