import test from 'node:test';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

test('未保存设置阻止直接切区和目录更新导致的自动切区', () => {
  const source = readFileSync(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  const writes = [];
  const api = runInNewContext(source + '\n;({loopSetActiveArea,loopRememberAreas,loopGetActiveArea})', {
    React: { Component: class {} }, localStorage: { getItem: () => JSON.stringify({area: 'A'}), setItem: (_, v) => writes.push(v) },
    loopGuardSettingsArea: next => next !== 'B',
  });
  api.loopSetActiveArea('B');
  assert.equal(api.loopGetActiveArea(), 'A');
  api.loopRememberAreas([{path:'B'}]);
  assert.equal(api.loopGetActiveArea(), 'A');
  assert.equal(writes.length, 0);
  api.loopSetActiveArea('C');
  assert.equal(api.loopGetActiveArea(), 'C');
});


test('恢复默认设置只清界面偏好，学习区与上次页签不动，并通知已挂载视图回落', () => {
  const source = readFileSync(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  let saved = JSON.stringify({ area: '/study', view: 'notes', startupView: 'today', practiceTab: 'mistakes', designTheme: 'dark', readingFont: 'large', favoritesKind: 'report', coursePos: { '/study': { subjectSlug: 'bio', nodeId: 'bio-2', at: 1 } } });
  const events = [];
  const api = runInNewContext(source + '\n;({loopResetPrefs,readPrefs})', {
    React: { Component: class {} },
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    CustomEvent: class { constructor(type) { this.type = type; } },
    window: { dispatchEvent: event => { events.push(event.type); return true; } },
  });
  assert.equal(api.loopResetPrefs(), true);
  assert.deepEqual(JSON.parse(saved), { area: '/study', view: 'notes', coursePos: { '/study': { subjectSlug: 'bio', nodeId: 'bio-2', at: 1 } } });
  assert.equal(api.readPrefs().area, '/study');
  assert.equal(api.readPrefs().view, 'notes');
  assert.deepEqual(events, ['deepstudy-prefs-reset'], '重置后要广播事件让已挂载的视图即时回落');
});

test('切区后不能编辑旧画像，延迟的保存结果不能覆盖新学习区', async () => {
  const app = readFileSync(new URL('../../lib/loop/client/app.js', import.meta.url), 'utf8');
  const callbacks = app.slice(app.indexOf('  const saveProfile ='), app.indexOf('  const finishReview ='));
  let area = 'A', resolve, writes = 0;
  let snapshot = { area: 'A', data: { profile: { goal: 'original' } } };
  const factory = runInNewContext(`(activeArea, overview) => { ${callbacks}; return {saveProfile, trapProfile}; }`, {
    busy: null, aliveRef: { current: true }, loopGetActiveArea: () => area, learnerTimeZone: () => '',
    setBusy() {}, setActionError() {}, setOverviewError() {}, flash() {}, loopT: String,
    setOverview: fn => { snapshot = fn(snapshot); },
    loopCall: () => { writes++; return new Promise(done => { resolve = done; }); },
  });
  const a = factory('A', snapshot.data);
  const late = a.saveProfile({ goal: 'old' });
  area = 'B';
  snapshot = { area, data: { profile: { goal: 'new' } } };
  resolve({goal: 'old'});
  assert.equal(await late, false);
  assert.equal(snapshot.data.profile.goal, 'new');
  assert.equal(await a.trapProfile({addTrap: {text:'old'}}), false);
  assert.equal(await factory('B', null).saveProfile({goal:'old'}), false);
  assert.equal(writes, 1);
});

const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('设置发布包包含双语阅读选项与搜索控件', () => {
  for (const key of ['reading.title', 'reading.font', 'reading.spacing', 'reading.width']) {
    assert.ok(LOOP_ZH[key] && LOOP_EN[key], key);
    assert.ok(client.includes(LOOP_EN[key]), key);
  }
  assert.ok(client.includes('.loop-settings-search'));
});

// 在测试进程中暴露发布包内的真实组件；不向分发代码添加测试钩子。
test('设置：真实浏览器切页、窄屏、键盘与草稿保护', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount"></div></body>' })
    : route.fulfill({ json: { data: { sessions: [], memory: { sections: [] }, profile: { empty: true, events: 0, layers: { behavior: [] }, metrics: [], behavior: {} } } } }));
  await page.goto('http://settings.test/');
  // 模拟宿主处于浅色：显式插件深色主题必须覆盖设置面板仍直接引用的宿主 token。
  await page.addStyleTag({ content: ':root { --dsw-alias-label-primary: #111; --dsw-alias-label-secondary: #35363a; --dsw-alias-bg-base: #f7f7f5; --dsw-alias-bg-layer-1: #fff; --dsw-alias-bg-layer-2: #fff; --dsw-alias-border-l2: rgba(0,0,0,.06); --dsw-alias-border-l3: rgba(0,0,0,.12); --dsw-alias-border-l4: rgba(0,0,0,.16); --dsw-alias-interactive-bg-hover: rgba(0,0,0,.05); --dsw-specific-sidebar-nav-item-active: #fff; }' });
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function SettingsDialog(', `
    const style = document.createElement("style"); style.textContent = LOOP_CSS; document.head.append(style);
    window.mountSettings = lang => {
      const dict = lang === "en" ? LOOP_EN : LOOP_ZH;
      loopLocale.t = (key, params) => Object.entries(params).reduce((s,[k,v]) => s.replaceAll("{"+k+"}",v), dict[key] || key);
      function Fixture() {
        const [open, setOpen] = useState(false);
        return h("div", {className:"loop-root", ...loopDesignAttrs(useLoopDesign()), "data-loop-theme":lang === "en" ? "dark" : "light"},
          h("button", {id:"opener",onClick:()=>setOpen(true)},"Open"),
          h("div", {className:"loop-view-courses"}, h("div", {className:"loop-reader"},
            h("div", {className:"loop-reader-body"}, h(MarkdownView, {source:"Lesson text", readingBody:true})))),
          h(SettingsDialog, {open, profile:{}, onClose:()=>setOpen(false), onSave:async()=>false, onTrap:async()=>false}));
      }
      const root = ReactDOM.createRoot(document.querySelector("#mount"));
      root.render(h(Fixture));
      window.unmountSettings = () => root.unmount();
    };
    function SettingsDialog(`) });
  assert.deepEqual(errors, []);
  for (const lang of ['zh', 'en']) {
    await page.evaluate(lang => window.mountSettings(lang), lang);
    await page.click('#opener');
    const mobile = page.locator('.loop-settings-mobile');
    for (const width of [1080, 680, 320]) {
      await page.setViewportSize({ width, height: 760 });
      const nav = page.locator('.loop-settings-nav-item');
      assert.equal(await nav.count(), 6);
      assert.equal(await page.locator('[data-section="general"] .loop-reading-settings').count(), 1);
      const ids = await mobile.locator('option').evaluateAll(options => options.map(el => el.value));
      for (const [index, id] of ids.entries()) {
        if (width <= 640) await mobile.selectOption(id);
        else await nav.nth(index).click();
        const section = page.locator(`[data-section="${id}"]:visible`);
        await section.waitFor();
        await section.locator('[aria-busy=true]').waitFor({ state: 'hidden' });
        if (process.env.DEEPSTUDY_TEST_SCREENSHOTS) {
          await page.locator('.loop-settings-panel').screenshot({path: `docs/shots/polish/${lang}-${width}-${id}.png`});
        }
        const overflow = await page.locator('.loop-settings-body').evaluate(n => n.scrollWidth - n.clientWidth);
        assert.ok(overflow <= 1, `${lang} ${id} at ${width}: ${overflow}px overflow`);
        if (id === 'retrieval' || id === 'multimodal') {
          const add = section.locator('.loop-retrieval-empty');
          await add.click();
          const form = section.locator('.loop-retrieval-form');
          await form.waitFor();
          assert.equal(await form.locator('input').first().evaluate(el => el === document.activeElement), true);
          assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
          if (process.env.DEEPSTUDY_TEST_SCREENSHOTS) await page.locator('.loop-settings-panel').screenshot({path: `docs/shots/polish/${lang}-${width}-${id}-edit.png`});
          await form.locator('.loop-retrieval-form-head button').click();
          assert.equal(await add.evaluate(el => el === document.activeElement), true);
        }
      }
    }
    await page.setViewportSize({width: 320, height: 720});
    await mobile.selectOption('memory');
    await page.locator('.loop-memory-guide button').first().waitFor();
    if (process.env.DEEPSTUDY_TEST_SCREENSHOTS) {
      await page.setViewportSize({width: 1100, height: 840});
      await page.locator('.loop-settings-panel').screenshot({path: `settings-memory-${lang}.png`});
      await page.setViewportSize({width: 320, height: 720});
    }
    await page.locator('.loop-memory-guide button').first().click();
    assert.ok(await page.locator('textarea.loop-memory-input').first().evaluate(n => n === document.activeElement));
    await mobile.selectOption('general');
    await mobile.selectOption('memory');
    await page.waitForFunction(() => document.querySelector('.loop-settings-body').scrollTop > 0);
    await page.locator('.loop-memory-jump').selectOption('history');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'memory-zone-history');
    await mobile.selectOption('general');
    const large = page.locator('[data-reading-key="reading.font"] button').last();
    await large.click();
    assert.equal(await page.locator('.loop-reading-preview p').evaluate(n => getComputedStyle(n).fontSize), '18px');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).readingFont), 'large');
    const prose = page.locator('[data-reading-body] .loop-md-p').first();
    assert.equal(await prose.evaluate(n => getComputedStyle(n).fontSize), '18px');
    await page.locator('[data-reading-key="reading.spacing"] button').last().click();
    assert.equal(await prose.evaluate(n => getComputedStyle(n).lineHeight), '37.8px');
    await page.locator('[data-reading-key="reading.width"] button').first().click();
    assert.equal(await page.locator('[data-reading-body]').evaluate(n => {
      const css = getComputedStyle(n);
      return parseFloat(css.maxWidth) / parseFloat(css.fontSize);
    }), 34);
    await page.locator('[data-reading-key="reading.width"] button').last().click();
    assert.equal(await page.locator('[data-reading-body]').evaluate(n => {
      const css = getComputedStyle(n);
      return parseFloat(css.maxWidth) / parseFloat(css.fontSize);
    }), 60);
    assert.equal(await page.locator('.loop-reading-settings [role="radiogroup"]').count(), 3);
    assert.equal(await page.locator('.loop-reading-settings [role="radio"][aria-checked="true"]').count(), 3);
    await page.locator('[data-reading-key="reading.font"] [role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).readingFont), 'small');
    // 状态行是 aria-live 区域：等它跟上已选档位，而不是依赖一次同步读取。
    await page.waitForFunction(() => {
      const status = document.querySelector('.loop-reading-status');
      const checked = document.querySelector('[data-reading-key="reading.font"] [role="radio"][aria-checked="true"]');
      return Boolean(status && checked && checked.textContent && status.textContent.includes(checked.textContent));
    });
    await page.locator('.loop-reading-settings > .loop-btn').click();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).readingFont), 'default');
    await page.keyboard.press('Escape');
    await page.locator('.loop-settings-panel').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.id === 'opener');
    await page.evaluate(() => window.unmountSettings());
  }
  await page.setViewportSize({width: 1280, height: 800});
  await page.evaluate(() => window.mountSettings('en'));
  await page.click('#opener');
  const search = page.locator('.loop-settings-search');
  await search.waitFor();
  // 宿主的浅色 token 不能漏进显式深色设置面板：标题、导航、卡片与下拉都要保持深色主题配色。
  const darkColors = await page.evaluate(() => {
    const css = node => getComputedStyle(node);
    return {
      title: css(document.querySelector('.loop-settings-title')).color,
      nav: css(document.querySelector('.loop-settings-nav-item:not(.is-active)')).color,
      navActiveBg: css(document.querySelector('.loop-settings-nav-item.is-active')).backgroundColor,
      cardBg: css(document.querySelector('.loop-general-card')).backgroundColor,
      pickerBg: css(document.querySelector('.loop-general-card select.loop-picker')).backgroundColor,
      pickerColor: css(document.querySelector('.loop-general-card select.loop-picker')).color,
    };
  });
  assert.equal(darkColors.title, 'rgb(238, 241, 231)', '深色设置标题应跟随看板浅色文字');
  assert.equal(darkColors.nav, 'rgb(238, 241, 231)', '深色设置导航文字应可读');
  assert.equal(darkColors.navActiveBg, 'rgba(238, 241, 231, 0.1)', '深色设置选中态不能借用宿主浅色白底');
  assert.equal(darkColors.cardBg, 'rgb(20, 23, 15)', '深色通用卡片应为深色底');
  assert.equal(darkColors.pickerBg, 'rgb(20, 23, 15)', '深色下拉框应为深色底');
  assert.equal(darkColors.pickerColor, 'rgb(238, 241, 231)', '深色下拉框文字应为浅色');
  // 通用设置默认打开：下拉改动即时落盘，恢复默认会清掉这些界面偏好。
  const general = page.locator('[data-section="general"]');
  const generalSelects = general.locator('select.loop-picker');
  assert.equal(await generalSelects.count(), 2);
  assert.equal(await generalSelects.nth(0).inputValue(), 'last');
  assert.equal(await generalSelects.nth(1).inputValue(), 'sets');
  // 原生下拉的颜色方案要跟随看板主题（这里是深色），不能写死 light dark 或 dark light。
  assert.equal(await generalSelects.nth(0).evaluate(el => getComputedStyle(el).colorScheme), 'dark');
  await generalSelects.nth(0).selectOption('today');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).startupView), 'today');
  await generalSelects.nth(1).selectOption('mistakes');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).practiceTab), 'mistakes');
  page.once('dialog', dialog => dialog.accept());
  await general.locator('.loop-general-card').nth(1).locator('button').click();
  await general.locator('.loop-general-note').waitFor();
  assert.equal(await generalSelects.nth(0).inputValue(), 'last');
  assert.equal(await generalSelects.nth(1).inputValue(), 'sets');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).startupView), undefined);
  await page.locator('.loop-settings-nav-item', { hasText: LOOP_EN['settings.nav.profile'] }).click();
  await page.click('.loop-profile-intro button');
  const field = page.locator('.loop-profile-form input').first();
  await field.fill('Private draft');
  await search.fill('zz_unmatched');
  await page.locator('.loop-settings-results [role=status]').waitFor();
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert.equal(await page.locator('.loop-settings-confirm').count(), 0);
  await search.fill(LOOP_EN['design.motion.title']);
  assert.ok(await page.locator('.loop-settings-results mark').count() > 0, '搜索结果应标出命中词');
  await search.press('ArrowDown');
  assert.ok(await page.locator('.loop-settings-results button').first().evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await page.waitForFunction(label => document.activeElement.closest('[role=group],[role=radiogroup]')?.getAttribute('aria-label') === label, LOOP_EN['design.motion.title']);
  // 外观五组都是单选：语义是 radiogroup，方向键换档并即时生效。
  assert.equal(await page.locator('[data-section="design"] [role="radiogroup"]').count(), 5);
  assert.equal(await page.locator('[data-section="design"] [role="radio"][aria-checked="true"]').count(), 5);
  await page.locator('[data-section="design"] [role="radio"][aria-checked="true"]').first().focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4')).designTheme), 'light');
  assert.equal(await page.locator('[data-section="design"] [role="radio"][aria-checked="true"]').first().evaluate(el => el === document.activeElement), true);
  await search.fill(LOOP_EN['reading.font']);
  await page.locator('.loop-settings-results button').first().click();
  await page.getByText(LOOP_EN['reading.font'], { exact: true }).last().waitFor();
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    const overflow = await page.locator('.loop-settings-panel, .loop-settings-body').evaluateAll(nodes => nodes.map(n => n.scrollWidth - n.clientWidth));
    assert.ok(overflow.every(n => n <= 1), `${width}: ${overflow}`);
    if (process.env.DEEPSTUDY_TEST_SCREENSHOTS) await page.screenshot({path: `settings-reading-${width}.png`});
  }
  await page.locator('.loop-settings-nav-item', { hasText: LOOP_EN['settings.nav.profile'] }).click();
  assert.equal(await field.inputValue(), 'Private draft');
  await page.keyboard.press('Escape');
  await page.locator('.loop-settings-confirm').waitFor();
  await page.keyboard.press('Escape');
  await field.waitFor();
  assert.equal(await field.inputValue(), 'Private draft');
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('Private draft')), false);
  assert.deepEqual(errors, []);
});

test('笔记与知识引擎：本地/云端分组、品牌图标、连接器与未接入配置页', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = async name => {
    if (!process.env.DEEPSTUDY_UI_SHOTS) return;
    await page.waitForTimeout(260);
    await page.screenshot({ path: `${process.env.DEEPSTUDY_UI_SHOTS}/${name}.png` });
  };
  const notesBody = {
    ok: true,
    resources: {
      'local-1': { id: 'local-1', type: 'note', title: '本地随记', markdown: '今天复习了进程调度。', updatedAt: '2026-12-30T08:00:00.000Z' },
      'memos-1': { id: 'memos-1', type: 'note', title: 'Memos 灵感', markdown: '来自 Memos 的一句话。', source: 'Memos', updatedAt: '2026-12-29T08:00:00.000Z' },
      'notion-1': { id: 'notion-1', type: 'note', title: 'Notion 读书笔记', markdown: '来自 Notion 的摘录。', source: 'Notion', updatedAt: '2026-12-28T08:00:00.000Z' },
    },
    resourceVersions: { 'local-1': 1, 'memos-1': 1, 'notion-1': 1 },
  };
  const knowledgeBody = {
    libraries: [],
    engines: [
      { id: 'local-keyword', status: 'ready', detail: '', requiresKey: false, requiresInstall: false, setupRequired: false, supports: ['keyword'] },
      { id: 'local-vector', status: 'needs-config', detail: '', requiresKey: false, requiresInstall: false, setupRequired: true, supports: ['hybrid', 'vector'] },
      { id: 'pageindex-cloud', status: 'unavailable', detail: 'not-connected', requiresKey: true, requiresInstall: false, setupRequired: true, supports: [] },
      { id: 'pageindex-oss', status: 'unavailable', detail: 'not-connected', requiresKey: false, requiresInstall: true, setupRequired: true, supports: [] },
      { id: 'graphrag', status: 'unavailable', detail: 'not-connected', requiresKey: false, requiresInstall: true, setupRequired: true, supports: [] },
      { id: 'tencent-ima', status: 'unavailable', detail: 'not-connected', requiresKey: true, requiresInstall: false, setupRequired: true, supports: [] },
      { id: 'weknora', status: 'unavailable', detail: 'not-connected', requiresKey: true, requiresInstall: false, setupRequired: true, supports: [] },
      { id: 'kiwix', status: 'unavailable', detail: 'not-connected', requiresKey: false, requiresInstall: true, setupRequired: true, supports: [] },
    ],
    retrieval: { enabled: false, models: [] },
    engineSettings: { profile: 'hybrid', topK: 5, vectorMultiplier: 2, keywordMultiplier: 2, rerank: 'none', rerankTopK: 50, chunkSize: 512, chunkOverlap: 50 },
    limits: { topK: { max: 50 }, multiplier: { max: 10 }, rerankTopK: { max: 100 } },
    tasks: [],
  };
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.isNavigationRequest()) {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount" style="height:100vh"></div></body>' });
    }
    if (url.pathname === '/api/deepstudy/notes') {
      return route.fulfill({ json: notesBody });
    }
    if (url.pathname === '/api/deepstudy/notes/connectors') {
      return route.fulfill({ json: { ok: true, connectors: [{ id: 'conn-1', provider: 'memos', name: 'Memos', baseUrl: 'http://127.0.0.1:5230', lastImportAt: '2026-12-29T09:00:00.000Z' }] } });
    }
    if (url.pathname === '/api/deepstudy/loop/knowledge') {
      const payload = request.postDataJSON() || {};
      if (payload.op === 'list') return route.fulfill({ json: { ok: true, data: knowledgeBody } });
      return route.fulfill({ json: { ok: true, data: { ok: true } } });
    }
    return route.fulfill({ json: { ok: true, data: {} } });
  });
  await page.goto('http://ui.test/');
  await page.addStyleTag({ content: 'html,body,#mount{height:100%}' });
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  const patched = client
    .replace('function NotesView(', `
      const style = document.createElement("style"); style.textContent = LOOP_CSS; document.head.append(style);
      window.mountNotes = () => {
        const root = ReactDOM.createRoot(document.querySelector("#mount"));
        function Fixture() {
          const design = useLoopDesign();
          return h("div", {className:"loop-root", ...loopDesignAttrs(design), style:{display:"flex",flexDirection:"column"}},
            h("div", {className:"loop-view-notes is-active", style:{flex:"1",minHeight:0,padding:"16px"}}, h(NotesView, {})));
        }
        root.render(h(Fixture));
        window.unmountNotes = () => root.unmount();
      };
      function NotesView(`)
    .replace('function StudyKnowledge(', `
      window.mountKnowledge = () => {
        const root = ReactDOM.createRoot(document.querySelector("#mount"));
        function Fixture() {
          const design = useLoopDesign();
          return h("div", {className:"loop-root", ...loopDesignAttrs(design), style:{display:"flex",flexDirection:"column"}},
            h("div", {className:"loop-view-knowledge is-active", style:{flex:"1",minHeight:0,padding:"16px"}}, h(StudyKnowledge, { area: "/study", active: true })));
        }
        root.render(h(Fixture));
        window.unmountKnowledge = () => root.unmount();
      };
      function StudyKnowledge(`);
  await page.addScriptTag({ content: patched });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.mountNotes());
  const scopeTabs = page.locator('.loop-note-scope-tab');
  await scopeTabs.first().waitFor();
  assert.equal(await scopeTabs.count(), 3);
  const tabTexts = await scopeTabs.allTextContents();
  assert.ok(tabTexts[0].includes('全部') && tabTexts[0].includes('3'), '全部来源带总数');
  assert.ok(tabTexts[1].includes('本地') && tabTexts[1].includes('1'), '本地来源计数');
  assert.ok(tabTexts[2].includes('云端') && tabTexts[2].includes('2'), '云端来源计数');
  assert.equal(await page.locator('.loop-note-item').count(), 3);
  assert.equal(await page.locator('.loop-note-cloud-tag').count(), 2);
  assert.equal(await page.locator('.loop-note-cloud-tag .loop-brand-logo[data-brand="memos"]').count(), 1);
  assert.equal(await page.locator('.loop-note-cloud-tag .loop-brand-logo[data-brand="notion"]').count(), 1);
  for (const width of [1280, 900, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const tabs = await scopeTabs.evaluateAll(nodes => nodes.map(node => ({
      w: node.scrollWidth - node.clientWidth, h: node.scrollHeight - node.clientHeight, text: node.textContent,
    })));
    for (const tab of tabs) {
      assert.ok(tab.w <= 1 && tab.h <= 1, `来源页签 ${width}px 下换行/溢出：${tab.text} (${tab.w}/${tab.h})`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await scopeTabs.nth(2).click();
  assert.equal(await page.locator('.loop-note-item').count(), 2, '云端分组只留外部导入笔记');
  assert.equal(await page.locator('.loop-note-item', { hasText: '本地随记' }).count(), 0);
  await scopeTabs.nth(1).click();
  assert.equal(await page.locator('.loop-note-item').count(), 1, '本地分组只留本地笔记');
  assert.equal(await page.locator('.loop-note-item', { hasText: 'Memos 灵感' }).count(), 0);
  // 打开云端笔记时，详情页要标明来源并带品牌图标。
  await scopeTabs.nth(2).click();
  await page.locator('.loop-note-item', { hasText: 'Memos 灵感' }).click();
  const origin = page.locator('.loop-note-cloud-origin');
  await origin.waitFor();
  assert.ok((await origin.textContent()).includes('来自 Memos'));
  assert.equal(await origin.locator('.loop-brand-logo[data-brand="memos"]').count(), 1);
  await shot('notes-cloud');
  await page.locator('.loop-open-connectors').click();
  const panel = page.locator('.loop-connector-panel');
  await panel.waitFor();
  await shot('notes-connectors');
  assert.equal(await panel.locator('.loop-connector-logo-stack .loop-brand-logo').count(), 4);
  const providers = panel.locator('.loop-connector-provider');
  assert.equal(await providers.count(), 7);
  assert.equal(await panel.locator('.loop-connector-provider.is-ready').count(), 1);
  assert.equal(await panel.locator('.loop-connector-provider.is-official').count(), 3);
  assert.equal(await panel.locator('.loop-connector-provider.is-planned').count(), 3);
  assert.equal(await panel.locator('.loop-connector-provider .loop-brand-logo').count(), 7);
  assert.equal(await panel.locator('.loop-connector-provider-on').count(), 1, '已连接的 Memos 显示在线圆点');
  assert.equal(await panel.locator('input[type="password"][name="memos-access-token"]').count(), 1, 'Memos 表单保留令牌输入');
  assert.ok((await panel.locator('.loop-connector-providers-hint').textContent()).includes('云端'));
  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await panel.evaluate(node => node.scrollWidth - node.clientWidth);
    assert.ok(overflow <= 1, `连接器面板 ${width}px 溢出 ${overflow}px`);
  }
  await panel.locator('.loop-flag-head .loop-icon-btn').click();
  await panel.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.unmountNotes());

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.mountKnowledge());
  const tabs = page.locator('.loop-kn-tab');
  await tabs.first().waitFor();
  assert.equal(await tabs.count(), 3, '知识库 / 视频 / 知识引擎');
  await tabs.nth(2).click();
  const cards = page.locator('.loop-kn-engine');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 8);
  assert.equal(await page.locator('.loop-kn-engine .loop-brand-logo').count(), 8, '每张引擎卡都有品牌图标');
  assert.equal(await page.locator('.loop-kn-engine .loop-kn-engine-kind').count(), 8, '每张卡标明本机/云端/自建');
  assert.equal(await page.locator('.loop-kn-engine.is-ready').count(), 1);
  assert.equal(await page.locator('.loop-kn-engine.is-needs-config').count(), 1);
  assert.equal(await page.locator('.loop-kn-engine.is-unavailable').count(), 6);
  await shot('knowledge-engines');
  const actions = await cards.locator('.loop-kn-engine-acts button').allTextContents();
  assert.equal(actions.filter(text => text === '配置参数').length, 2, '已接入与需配置都进入参数页');
  assert.equal(actions.filter(text => text === '查看接入说明').length, 6, '未接入引擎诚实给接入说明');
  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.locator('.loop-knowledge').evaluate(node => node.scrollWidth - node.clientWidth);
    assert.ok(overflow <= 1, `知识引擎列表 ${width}px 溢出 ${overflow}px`);
  }
  // 未接入的 PageIndex Cloud：打开后是接入说明 + 可填写的连接参数表单（只保存参数，仍如实标记未接入）。
  await page.setViewportSize({ width: 1280, height: 800 });
  const cloudCard = cards.filter({ hasText: 'PageIndex Cloud' });
  await cloudCard.locator('.loop-kn-engine-acts button').click();
  const enginePage = page.locator('.loop-kn-engine-page');
  await enginePage.waitFor();
  assert.equal(await enginePage.locator('.loop-kn-engine-pagehead .loop-brand-logo[data-brand="pageindex-cloud"]').count(), 1);
  assert.equal(await enginePage.locator('.loop-kn-engine-unavailable').count(), 1);
  assert.ok((await enginePage.locator('.loop-kn-engine-unavailable').textContent()).includes('尚未接入'));
  assert.equal(await enginePage.locator('.loop-kn-engine-env[open]').count(), 1, '未接入时默认展开接入条件');
  assert.ok((await enginePage.locator('.loop-kn-engine-fields').textContent()).includes('API Key'));
  assert.equal(await enginePage.locator('.loop-kn-engine-section.is-preview').count(), 1);
  assert.equal(await enginePage.locator('button[type="submit"]').count(), 1, '未接入引擎可填写并保存连接参数');
  assert.ok((await enginePage.locator('button[type="submit"]').textContent()).includes('保存连接配置'));
  assert.ok((await enginePage.locator('.loop-kn-engine-section').first().textContent()).includes('连接参数'));
  await shot('knowledge-engine-pageindex');
  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.locator('.loop-view-knowledge').evaluate(node => node.scrollWidth - node.clientWidth);
    assert.ok(overflow <= 1, `引擎配置页 ${width}px 溢出 ${overflow}px`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await enginePage.locator('.loop-btn-text').first().click();
  // 需配置的本机向量：说明要去的设置页，并保留参数表单。
  await cards.filter({ hasText: '本机向量' }).locator('.loop-kn-engine-acts button').click();
  await enginePage.waitFor();
  assert.equal(await enginePage.locator('.loop-kn-engine-pagehead .loop-brand-logo[data-brand="local-vector"]').count(), 1);
  assert.ok((await enginePage.locator('.loop-kn-engine-note').first().textContent()).includes('嵌入模型'));
  assert.equal(await enginePage.locator('.loop-kn-engine-section').count(), 2);
  assert.equal(await enginePage.locator('button[type="submit"]').count(), 1);
  await enginePage.locator('.loop-btn-text').first().click();
  await cards.filter({ hasText: '本地关键词' }).locator('.loop-kn-engine-acts button').click();
  await enginePage.waitFor();
  assert.equal(await enginePage.locator('.loop-kn-engine-section').count(), 2);
  assert.equal(await enginePage.locator('button[type="submit"]').count(), 1);
  assert.deepEqual(errors, []);
});

test('知识地图：双主题与窄屏、展开退出、缩放平移、关联高亮和进入课程', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><div id="mount" style="height:100vh"></div></body>' })
    : route.fulfill({ json: { ok: true, data: {} } }));
  await page.goto('http://map.test/');
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function SettingsDialog(', `
    const style = document.createElement("style"); style.textContent = LOOP_CSS; document.head.append(style);
    window.mountGraph = (theme, nodes, mastery) => {
      const root = ReactDOM.createRoot(document.querySelector("#mount"));
      window.openedNodes = [];
      const onOpen = id => window.openedNodes.push(id);
      function Fixture() {
        return h("div", {className:"loop-root", ...loopDesignAttrs(useLoopDesign()), "data-loop-theme":theme},
          h("div", {className:"loop-view-courses is-active"},
            h(KnowledgeGraph, {nodes, weakSkills:[], mastery, subjectSlug:"demo", onOpen})));
      }
      root.render(h(Fixture));
      window.unmountGraph = () => root.unmount();
    };
    function SettingsDialog(`) });
  const nodes = ['进程基础', '进程调度', '上下文切换', '同步与互斥', '信号量', '管程', '死锁', '资源分配', '安全状态', '银行家算法']
    .map((title, i) => ({ id: `n${i}`, number: String(i + 1), title, prerequisites: i ? [`n${i - 1}`] : [] }));
  nodes.push({ id: 'fifo', title: '先来先服务', prerequisites: ['n1'] },
    { id: 'rr', title: '时间片轮转', prerequisites: ['n1'] },
    { id: 'compare', title: '调度算法比较', prerequisites: ['fifo', 'rr'] });
  const mastery = { n0: { level: 4, reason: 'variant-correct' }, n1: { level: 2, reason: 'independent-correct', answered: 2, independent: 1 } };
  const expand = page.locator('.loop-graph [data-map=expand]');
  const dialog = page.locator('dialog.loop-graph[open]');
  const scroll = dialog.locator('.loop-graph-scroll');
  const canvas = dialog.locator('.loop-graph-canvas');
  const scale = () => canvas.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  const waitScale = (direction, value) => page.waitForFunction(({ direction, value }) => {
    const el = document.querySelector('dialog.loop-graph[open] .loop-graph-canvas');
    const zoom = new DOMMatrix(getComputedStyle(el).transform).a;
    return direction === 'in' ? zoom > value : direction === 'out' ? zoom < value : zoom === value;
  }, { direction, value });
  const shot = async name => {
    if (process.env.DEEPSTUDY_UI_SHOTS) await page.screenshot({ path: `${process.env.DEEPSTUDY_UI_SHOTS}/map-${name}.png` });
  };
  const colors = [];
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.evaluate(args => window.mountGraph(...args), [theme, nodes, mastery]);
    await expand.waitFor();
    assert.ok(await page.locator('.loop-graph:visible').evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${theme} 窄屏地图溢出`);
    await expand.click();
    await dialog.waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().width <= innerWidth), `${theme} 窄屏弹窗溢出`);
    assert.ok((await dialog.locator('[data-map=exit]').boundingBox()).y >= 48);
    await shot(`${theme}-320`);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expand.click();
    await dialog.waitFor();
    colors.push(await dialog.locator('.loop-graph-node').first().evaluate(el => getComputedStyle(el).color));
    assert.equal(await dialog.locator('.loop-graph-node').count(), nodes.length);
    await dialog.locator('[data-map=reset]').click();
    await waitScale('reset', 1);
    await dialog.locator('[data-map=in]').click();
    await waitScale('in', 1);
    const enlarged = await scale();
    await dialog.locator('[data-map=out]').click();
    await waitScale('out', enlarged);
    await dialog.locator('[data-map=reset]').click();
    await waitScale('reset', 1);
    await dialog.locator('[data-map=fit]').click();
    await waitScale('out', 1);
    assert.ok((await dialog.locator('[data-map=exit]').boundingBox()).y >= 48);
    await shot(`${theme}-fit`);
    await dialog.locator('[data-map=reset]').click();
    await waitScale('reset', 1);

    // 从真实空白处起拖，避免命中节点或工具栏。
    const point = await scroll.evaluate(el => {
      const rect = el.getBoundingClientRect();
      for (let y = rect.top + 20; y < rect.bottom - 20; y += 24) {
        const x = rect.left + rect.width * 0.7;
        const target = document.elementFromPoint(x, y);
        if (el.contains(target) && !target.closest('button,.loop-graph-node')) return { x, y };
      }
    });
    assert.ok(point, '地图应有可拖动的空白区域');
    const before = await canvas.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x - 120, point.y, { steps: 8 });
    await page.mouse.up();
    assert.ok(await canvas.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e) < before, '左拖应平移画布');
    await page.mouse.wheel(0, -120);
    await waitScale('in', 1);
    await dialog.locator('[data-map=fit]').click();
    await waitScale('out', 1);
    const node = dialog.locator('.loop-graph-node', { hasText: '进程调度' });
    await node.hover();
    const links = dialog.locator('.loop-graph-edge.is-linked');
    await links.first().waitFor({ state: 'attached' });
    assert.equal(await links.count(), 4);
    assert.ok(await links.first().evaluate(path => path.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none'));
    await node.click();
    const detail = dialog.locator('.loop-map-detail');
    await detail.waitFor();
    assert.match(await detail.textContent(), /进程调度/);
    assert.deepEqual(await page.evaluate(() => window.openedNodes), []);
    await shot(`${theme}-detail`);
    await dialog.locator('[data-map=learn]').click();
    assert.deepEqual(await page.evaluate(() => window.openedNodes), ['n1']);
    await page.evaluate(() => window.unmountGraph());
  }
  assert.notEqual(colors[0], colors[1], '地图弹窗文字颜色应随主题切换');
  assert.deepEqual(errors, []);
});
