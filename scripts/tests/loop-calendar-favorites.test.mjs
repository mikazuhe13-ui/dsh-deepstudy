/* DeepStudy · 日历与收藏的真实浏览器交互
   ────────────────────────────────────────────────────────────────────────────────
   这两个页签此前只有 locale / 刷新页的间接用例：日周月切换、年月选择器、图层开关、
   收藏筛选与命中高亮都没有交互断言。这里把发布包里的组件挂到真实 Chromium 上跑：
     · 日历：月网格、图层开关（含偏好落盘）、标题年月选择器、键盘 1/2/3 与左右翻页、回访可点；
     · 收藏：卡片渲染、类型筛选、搜索命中高亮、Esc 清空与「/」聚焦；
     · 320px：四个重布局页面都没有横向溢出。
   数据接口用 loopCall 桩替换，不碰真实学习目录。 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import test from 'node:test';

import { LOOP_EN, LOOP_ZH } from '../../lib/loop/client/locale-strings.js';

const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

// 挂在 factory 里：组件、h、loopT 都已就位；只替换 loopCall 的数据源。
const HARNESS = `
    const style = document.createElement("style"); style.textContent = LOOP_CSS; document.head.append(style);
    window.mountViews = lang => {
      const dict = lang === "en" ? LOOP_EN : LOOP_ZH;
      loopLocale.t = (key, params) => Object.entries(params).reduce((s,[k,v]) => s.replaceAll("{"+k+"}",v), dict[key] || key);
      const calendarData = {
        today: "2026-12-30", dueNow: 2,
        layers: {
          tasks: { total: 2, days: { "2026-12-30": 2 }, items: { "2026-12-30": [{ title: "读第 3 章" }, { title: "做 5 道变式" }] } },
          reviews: { total: 3, days: { "2026-12-30": 3 }, items: { "2026-12-30": [{ title: "导数", at: "2026-12-30T09:00:00Z" }] } },
          recall: { total: 1, days: { "2026-12-30": 1 }, items: { "2026-12-30": [{ title: "矩阵" }] } }
        },
        plans: [{ id: "p1", date: "2026-12-30", title: "复盘函数极限" }]
      };
      const favoriteData = { items: [
        { id: "f1", kind: "conversation", title: "和导师聊极限", excerpt: "把 ε-δ 讲清楚", savedAt: "2026-12-30T02:00:00Z" },
        { id: "f2", kind: "question", title: "求导练习", excerpt: "隐函数求导", course: { subject: "math", node: "n1" } },
        { id: "f3", kind: "report", title: "学习复盘", excerpt: "本周完成 12 题", tags: ["周报"], source: "https://example.com/report/1" }
      ] };
      loopCall = async (action, body) => {
        if (action === "calendar") return calendarData;
        if (action === "favorites") {
          if (body.op === "search") return window.searchFavorites?.(body.query) || { ids: [], enabled: false };
          return { items: favoriteData.items.concat(window.extraFavorites || []) };
        }
        if (action === "knowledge") return { libraries: [{ id: "lib-1", title: "线性代数讲义", documents: 12, chunks: 240 }], engines: [], tasks: [] };
        return {};
      };
      function Fixture() {
        const [active, setActive] = useState(true);
        window.showFavorites = setActive;
        const [connect, setConnect] = useState(false);
        window.showConnectors = setConnect;
        if (connect) return h(NoteConnectors, { ctx: { get: name => name === 'pluginNavigation' && window.navigationMock }, onClose: () => setConnect(false) });
        return h("div", { className: "loop-root", "data-loop-theme": "light", "data-reading-font": "default", "data-reading-spacing": "default", "data-reading-width": "default" },
          h("div", { className: "loop-view loop-view-calendar is-active", id: "v-calendar" }, h(StudyCalendar, { onReview: () => { window.__reviewed = (window.__reviewed || 0) + 1; } })),
          h("div", { className: "loop-view loop-view-favorites is-active", id: "v-favorites" }, h(StudyFavorites, { area: "demo", active, onOpenCourse: () => setActive(false) })),
          h("div", { className: "loop-view loop-view-practice is-active", id: "v-practice" }, h(PracticeView, {
            onBuild: plan => { window.drill = plan; },
            overview: { weakSkills: [{ skillId:'skill1', title:'函数极限', subject:'高数', evidenceCount:2 }], openSets: [{ id: "s1", title: "极限专项", subject: "高数", nodeTitle: "函数极限", total: 10, answered: 4 }], nextAction: null },
            loading: false, error: "", busy: null, actionError: "",
            onReload() {}, onContinueSet() {}, onRetireSet() {}, onOpenCourse() {}, onMistakePractice() {}, onNavigate() {},
          })),
          h("div", { className: "loop-view loop-view-knowledge is-active", id: "v-knowledge" }, h(StudyKnowledge, { area: "demo", onOpenCourse() {}, onOpenConversation() {} })));
      }
      const root = ReactDOM.createRoot(document.querySelector("#mount"));
      root.render(h(Fixture));
      window.unmountViews = () => root.unmount();
      window.resetPrefs = () => loopResetPrefs();
    };
    function SettingsDialog(`;

test('日历与收藏：交互、键盘、命中高亮与 320px 复检', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount"></div></body>' })
    : route.fulfill({ json: { data: {} } }));
  await page.goto('http://views.test/');
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function SettingsDialog(', HARNESS) });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.mountViews('zh'));
  const setsTab = page.locator('#loop-practice-sets');
  await setsTab.press('ArrowRight');
  await page.waitForFunction(() => document.activeElement.id === 'loop-practice-mistakes' && document.activeElement.getAttribute('aria-selected') === 'true');
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.activeElement.id === 'loop-practice-sets' && document.activeElement.tabIndex === 0);
  // 通用设置改动练习默认页签时，已挂载的练习页要立刻切过去。
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('deepstudy-practice-tab', { detail: 'mistakes' })));
  await page.waitForFunction(() => document.getElementById('loop-practice-mistakes')?.getAttribute('aria-selected') === 'true');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('deepstudy-practice-tab', { detail: 'sets' })));
  await page.waitForFunction(() => document.getElementById('loop-practice-sets')?.getAttribute('aria-selected') === 'true');

  // ── 日历：月网格与图层 ──────────────────────────────────────────────
  const drill = page.locator('.loop-drill');
  await drill.locator('select').selectOption('skill1');
  const quantity = drill.locator('input[type=number]');
  assert.equal(await quantity.inputValue(), '4');
  await quantity.fill('51');
  const submit = drill.locator('[type=submit]');
  assert.ok(await submit.isDisabled());
  await quantity.fill('37');
  const chips = drill.locator('button[aria-pressed]');
  await chips.nth(6).click();
  await chips.last().click();
  await drill.locator('input:not([type])').last().fill('侧重辨析');
  await submit.click();
  const plan = await page.evaluate(() => window.drill);
  assert.equal(plan.skill.skillId, 'skill1');
  assert.deepEqual(plan.practice, { count:37, types:['single','judge','case'], difficulty:'stretch', focus:'侧重辨析' });
  assert.match(plan.prompt, /× 13.*× 12.*× 12/);
  await drill.locator('select').selectOption('topic');
  await drill.locator('input[required]:not([type])').fill('大学物理 · 动量守恒');
  await submit.click();
  assert.equal(await page.evaluate(() => window.drill.free), true);
  assert.match(await page.evaluate(() => window.drill.prompt), /动量守恒/);
  if (process.env.DEEPSTUDY_UI_SHOTS) await drill.screenshot({path:process.env.DEEPSTUDY_UI_SHOTS + '/drill.png'});

  const calendar = page.locator('#v-calendar');
  await calendar.locator('.loop-cal-days').waitFor();
  assert.equal(await calendar.locator('.loop-cal-day:not(.is-outside)').count(), 31, '12 月应铺满 31 天');
  const first = calendar.locator('.loop-cal-day').first();
  assert.equal(await first.locator('.loop-cal-day-num').textContent(), '30');
  assert.ok(await first.evaluate(el => { const s = getComputedStyle(el); return parseFloat(s.borderRightWidth) > 0 && s.borderRightColor !== 'rgba(0, 0, 0, 0)'; }), '1 日左侧保留分隔线');
  assert.equal(await calendar.locator('.loop-cal-day.is-today small').textContent(), '廿二');
  assert.equal(await calendar.locator('.loop-cal-preview').textContent(), '复盘函数极限');
  await calendar.locator('.loop-cal-day').last().click();
  assert.match(await calendar.locator('.loop-cal-title').textContent(), /2027/);
  await calendar.locator('.loop-cal-today').click();
  assert.ok(await calendar.locator('.loop-cal-day.has-due').count() >= 1, '有到期的日子要有标记');
  const tasksLayer = calendar.locator('.loop-cal-layer[data-layer="tasks"]');
  assert.equal(await tasksLayer.getAttribute('aria-pressed'), 'true');
  await tasksLayer.click();
  assert.equal(await tasksLayer.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).calendarLayers), ['reviews', 'recall'], '图层开关要落盘');
  await tasksLayer.click();

  // 标题里的年月选择器：打开、Esc 收起、焦点回标题
  await calendar.locator('.loop-cal-title').click();
  await calendar.locator('.loop-cal-picker[role="dialog"]').waitFor();
  await page.keyboard.press('Escape');
  await calendar.locator('.loop-cal-picker').waitFor({ state: 'detached' });
  assert.equal(await calendar.locator('.loop-cal-title').evaluate(el => el === document.activeElement), true, 'Esc 后焦点回标题');

  // 键盘：2 切周、3 切月、左右翻页、T 回今天
  await calendar.locator('.loop-cal-day').nth(14).click();
  await page.keyboard.press('2');
  await calendar.locator('.loop-cal-board:not(.is-day)').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).calendarView), 'week');
  const before = await calendar.locator('.loop-cal-wcell.is-selected').getAttribute('aria-label');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(label => {
    const cell = document.querySelector('#v-calendar .loop-cal-wcell.is-selected');
    return Boolean(cell && cell.getAttribute('aria-label') !== label);
  }, before);
  assert.equal(await calendar.locator('.loop-cal-wcell.is-selected').evaluate(el => el === document.activeElement), true, '翻页后焦点跟到新选中那天');
  await page.keyboard.press('3');
  await calendar.locator('.loop-cal-days').waitFor();
  await page.keyboard.press('t');
  assert.equal(await calendar.locator('.loop-cal-day.is-today.is-selected').count(), 1, 'T 回到今天并选中');

  // 回访层今天可点：点条目触发 onReview
  await page.keyboard.press('1');
  await calendar.locator('.loop-cal-board.is-day').waitFor();
  await calendar.locator('.loop-cal-day-item-btn').first().click();
  assert.equal(await page.evaluate(() => window.__reviewed), 1, '点回访条目应打开今天的回访');

  // ── 收藏：卡片、筛选、搜索高亮 ──────────────────────────────────────
  const favorites = page.locator('#v-favorites');
  await favorites.locator('.loop-fav-card').first().waitFor();
  assert.equal(await favorites.locator('.loop-fav-card').count(), 3);
  await favorites.locator('.loop-fav-tab').nth(1).click();
  assert.equal(await favorites.locator('.loop-fav-card').count(), 1, '按类型筛选只留对话');
  await favorites.locator('.loop-fav-tab').first().click();
  await favorites.locator('.loop-fav-search input').fill('12');
  await favorites.locator('.loop-fav-card').first().waitFor();
  assert.equal(await favorites.locator('.loop-fav-mark').count(), 1, '命中词要标出来');
  await page.keyboard.press('Escape');
  assert.equal(await favorites.locator('.loop-fav-search input').inputValue(), '');
  await favorites.locator('.loop-fav-tab').first().click();
  await page.keyboard.press('/');
  assert.equal(await favorites.locator('.loop-fav-search input').evaluate(el => el === document.activeElement), true, '「/」聚焦搜索');

  const search = favorites.locator('.loop-fav-search input');
  const tabs = favorites.locator('.loop-fav-tab');
  const cards = favorites.locator('.loop-fav-card');
  const empty = favorites.locator('.loop-fav-empty');
  await favorites.locator('.loop-fav-tag').click();
  assert.equal(await search.inputValue(), '周报');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await favorites.locator('.loop-fav-tab-count').allTextContents(), ['1', '0', '1', '0']);
  await tabs.nth(1).click();
  await empty.getByRole('button', { name: LOOP_ZH['favorites.searchAll'] }).click();
  assert.equal(await search.inputValue(), '周报');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  assert.equal(await tabs.first().getAttribute('aria-pressed'), 'true');
  await tabs.nth(1).click();
  await empty.getByRole('button', { name: LOOP_ZH['favorites.clearSearch'] }).click();
  assert.equal(await search.inputValue(), '');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  assert.equal(await cards.getAttribute('data-kind'), 'conversation');
  await tabs.first().click();

  // 旧请求晚到不能覆盖新查询，语义结果也不能吞掉本地命中。
  await page.evaluate(() => {
    window.pendingSearch = {};
    window.searchFavorites = query => new Promise(resolve => { window.pendingSearch[query] = resolve; });
  });
  await search.fill('旧查询');
  await page.waitForFunction(() => Boolean(window.pendingSearch['旧查询']));
  await search.fill('求导');
  await page.waitForFunction(() => Boolean(window.pendingSearch['求导']));
  await page.evaluate(() => window.pendingSearch['求导']({ enabled: true, ids: ['f3'] }));
  await cards.nth(1).waitFor();
  await page.evaluate(() => window.pendingSearch['旧查询']({ enabled: true, ids: ['f1'] }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(el => el.dataset.kind)), ['report', 'question']);
  await page.evaluate(() => { delete window.searchFavorites; });
  await tabs.last().click();
  await favorites.locator('.loop-fav-title-btn').click();
  await favorites.locator('.loop-favorites').waitFor({ state: 'detached' });
  await page.evaluate(() => window.showFavorites(true));
  await favorites.locator('.loop-fav-title-btn:focus').waitFor();
  assert.equal(await search.inputValue(), '求导');
  assert.equal(await tabs.last().getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  await tabs.first().click();

  // ── 恢复默认设置：已挂载的日历与收藏立即回落，不重挂载 ────────────────
  await search.fill('求导');
  await calendar.locator('.loop-cal-title').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('3');
  await calendar.locator('.loop-cal-days').waitFor();
  await calendar.locator('.loop-cal-day').nth(14).click();
  await page.keyboard.press('2');
  await calendar.locator('.loop-cal-board:not(.is-day)').waitFor();
  const tasksLayerReset = calendar.locator('.loop-cal-layer[data-layer="tasks"]');
  await tasksLayerReset.click();
  assert.equal(await tasksLayerReset.getAttribute('aria-pressed'), 'false');
  await tabs.nth(2).click();
  assert.equal(await tabs.nth(2).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).favoritesKind), 'report');
  await page.evaluate(() => window.resetPrefs());
  await calendar.locator('.loop-cal-days').waitFor();
  assert.equal(await tasksLayerReset.getAttribute('aria-pressed'), 'true', '重置后图层回默认');
  assert.equal(await tabs.first().getAttribute('aria-pressed'), 'true', '重置后收藏回到「全部」');
  assert.equal(await search.inputValue(), '求导', '重置只清偏好，保留搜索词');
  const resetPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')));
  assert.equal(resetPrefs.calendarView, undefined);
  assert.equal(resetPrefs.calendarLayers, undefined);
  assert.equal(resetPrefs.favoritesKind, undefined);
  await search.fill('');

  // ── 320px：四个重布局页面都没有横向溢出 ────────────────────────────
  for (const width of [320, 360, 768]) {
    await page.setViewportSize({ width, height: 900 });
    for (const id of ['v-calendar', 'v-favorites', 'v-practice', 'v-knowledge']) {
      const overflow = await page.locator('#' + id).evaluate(node => node.scrollWidth - node.clientWidth);
      assert.ok(overflow <= 1, `${id} at ${width}px 横向溢出 ${overflow}px`);
    }
  }
  await page.evaluate(() => {
    window.extraFavorites = Array.from({ length: 22 }, (_, i) => ({ id: 'extra-' + i, kind: 'report', title: '报告 ' + i }));
    window.showFavorites(false);
  });
  await favorites.locator('.loop-favorites').waitFor({ state: 'detached' });
  await page.evaluate(() => window.showFavorites(true));
  await favorites.locator('.loop-fav-more button').click();
  await favorites.locator('.loop-fav-card:focus').waitFor();
  assert.equal(await cards.nth(24).evaluate(el => el === document.activeElement), true, '焦点移到新一批的第一条');
  assert.deepEqual(errors, []);
  await page.evaluate(() => window.unmountViews());
});

test('英文界面：日历与收藏的标题、页签都走字典', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount"></div></body>' })
    : route.fulfill({ json: { data: {} } }));
  await page.goto('http://views-en.test/');
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function SettingsDialog(', HARNESS) });
  await page.evaluate(() => window.mountViews('en'));
  await page.locator('#v-calendar .loop-cal-days').waitFor();
  assert.ok((await page.locator('#v-calendar .loop-cal-summary').innerText()).length > 0);
  assert.equal(await page.locator('#v-calendar .loop-cal-weekday, #v-calendar .loop-cal-week span').first().innerText(), LOOP_EN['cal.weekday.1']);
  await page.locator('#v-favorites .loop-fav-card').first().waitFor();
  assert.ok((await page.locator('#v-favorites .loop-fav-tab').first().innerText()).startsWith(LOOP_EN['favorites.allTypes']));
  assert.equal(await page.locator('#v-favorites .loop-fav-search input').getAttribute('placeholder'), LOOP_EN['favorites.search']);
  assert.equal(await page.locator('#v-practice h1').innerText(), LOOP_EN['tab.practice']);
  assert.equal(await page.locator('#v-knowledge h2').first().innerText(), LOOP_EN['knowledge.aria']);
  for (const id of ['notion', 'feishu', 'tencent-docs']) {
    await page.evaluate(() => {
      window.navigationMock = { openSection(...args) { window.opened = args; } };
      window.showConnectors(true);
    });
    await page.locator(`button[data-provider="${id}"]`).click();
    assert.deepEqual(await page.evaluate(() => window.opened), ['connectors', 'official:' + id]);
    await page.locator('.loop-connector-panel').waitFor({state:'detached'});
  }
  await page.evaluate(() => { window.navigationMock = null; window.showConnectors(true); });
  await page.locator('button[data-provider="notion"]').click();
  await page.getByText(LOOP_EN['note.connector.officialNote']).waitFor();
  await page.evaluate(() => window.unmountViews());
});
