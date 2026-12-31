/* DeepStudy · 课程页续读（`courses.js` × `runtime.js`）
   ────────────────────────────────────────────────────────────────────────────────
   把发布包里的 CoursesView 挂到真实 Chromium 上跑：
     · 点开课节后把「学习区 → 科目 + 课节」写进 deepstudy.prefs.v4；
     · 重新挂载同一学习区直接回到原课节；
     · 失效节点只回落科目概览，不报错、不弹提示；
     · 外部跳转意图优先于上次位置，并更新已保存位置；
     · 不同学习区各记各的，互不串位。
   readLibrary / loopCall 用桩替换，不碰真实学习目录。 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import test from 'node:test';

import { LOOP_ZH } from '../../lib/loop/client/locale-strings.js';

const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8');
const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

const HARNESS = `
    const style = document.createElement("style"); style.textContent = LOOP_CSS; document.head.append(style);
    style.textContent += "html,body,#mount { height: 100%; margin: 0; }";
    window.mountCourses = props => {
      loopLocale.t = (key, params) => Object.entries(params || {}).reduce((s,[k,v]) => s.replaceAll("{"+k+"}",v), LOOP_ZH[key] || key);
      loopCall = async () => ({});
      readLibrary = async area => JSON.parse(JSON.stringify(window.__libraries[area]));
      function Fixture() {
        return h("div", { className: "loop-root", ...loopDesignAttrs(useLoopDesign()), "data-loop-theme": "light" },
          h("div", { className: "loop-view loop-view-courses" },
            h(CoursesView, { ctx: {}, hostKit: {}, active: true, onGoToday() {}, area: props.area, courseIntent: props.courseIntent || null, refreshSignal: 0 })));
      }
      const root = ReactDOM.createRoot(document.querySelector("#mount"));
      root.render(h(Fixture));
      window.unmountCourses = () => root.unmount();
    };
    function SettingsDialog(`;

const lesson = '# 课节\n\n这一段正文用来让课程页进入阅读态，内容足够短，不会触发额外请求。\n\n- 要点一\n- 要点二\n';

test('课程页续读：按学习区记住上次课节，外部跳转优先，失效节点只回落科目', { skip: !chrome && 'Chromium unavailable' }, async t => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><div id="mount"></div></body>' })
    : route.fulfill({ json: { data: {} } }));
  await page.goto('http://courses.test/');
  const vendor = await build({ stdin: { resolveDir: process.cwd(), contents:
    `window.__ModuleLoader__ = { load: mod => mod.factory(id => id === "react" ? require("react") : require("react-dom/client")) };` },
    bundle: true, write: false, platform: 'browser' });
  await page.addScriptTag({ content: vendor.outputFiles[0].text });
  await page.addScriptTag({ content: client.replace('function SettingsDialog(', HARNESS) });
  await page.setViewportSize({ width: 1280, height: 900 });

  const subjects = () => [
    { slug: 'bio', name: '生物电子', nodes: [
      { id: 'bio-1', title: '第一课 传感器原理', lesson },
      { id: 'bio-2', title: '第二课 柔性基底', lesson },
    ] },
    { slug: 'math', name: '高数', nodes: [{ id: 'm-1', title: '极限与连续', lesson }] },
  ];
  await page.evaluate(subjects => {
    window.__libraries = {
      '/study': { workspace: '/study', subjects, unreadable: [] },
      '/other': { workspace: '/other', subjects: [{ slug: 'chem', name: '化学', nodes: [{ id: 'chem-1', title: '化学第一课', lesson: '# 化学\\n\\n正文' }] }], unreadable: [] },
    };
  }, subjects());
  const mount = async props => {
    await page.evaluate(p => window.mountCourses(p), props);
    await page.locator('.loop-rail-node').first().waitFor();
  };
  const unmount = () => page.evaluate(() => window.unmountCourses());
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('deepstudy.prefs.v4') || '{}'));
  const activeNode = () => page.locator('.loop-rail-node.is-active');

  // ① 手动点开第二课：写入当前学习区位置
  await mount({ area: '/study' });
  await page.locator('.loop-rail-node').filter({ hasText: '第二课 柔性基底' }).click();
  await page.locator('#loop-reader-title').filter({ hasText: '第二课 柔性基底' }).waitFor();
  assert.equal((await activeNode().innerText()).includes('第二课 柔性基底'), true);
  let saved = (await prefs()).coursePos?.['/study'];
  assert.equal(saved?.subjectSlug, 'bio');
  assert.equal(saved?.nodeId, 'bio-2');
  assert.ok(saved?.at > 0);

  // ② 卸载重挂载同一学习区：直接回到第二课，而不是回到科目概览
  await unmount();
  await mount({ area: '/study' });
  await page.locator('#loop-reader-title').filter({ hasText: '第二课 柔性基底' }).waitFor();
  assert.equal((await activeNode().innerText()).includes('第二课 柔性基底'), true, '重开课程页应恢复上次课节');

  // ③ 失效节点：回落科目概览，不报错、不弹警告
  await unmount();
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('deepstudy.prefs.v4'));
    prefs.coursePos['/study'] = { subjectSlug: 'bio', nodeId: 'gone', at: Date.now() };
    localStorage.setItem('deepstudy.prefs.v4', JSON.stringify(prefs));
  });
  await mount({ area: '/study' });
  await page.locator('.loop-subject-overview').waitFor();
  assert.equal((await page.locator('.loop-subject-btn.is-active').innerText()).includes('生物电子'), true);
  assert.equal(await activeNode().count(), 0, '失效课节不应被标成当前课节');
  assert.equal(await page.locator('.loop-course-warning').count(), 0, '失效节点回落科目时不弹提示');

  // ④ 外部跳转意图优先于已保存位置，并更新已保存位置
  await unmount();
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('deepstudy.prefs.v4'));
    prefs.coursePos['/study'] = { subjectSlug: 'bio', nodeId: 'bio-2', at: Date.now() };
    localStorage.setItem('deepstudy.prefs.v4', JSON.stringify(prefs));
  });
  await mount({ area: '/study', courseIntent: { view: 'course', subjectSlug: 'math', nodeId: 'm-1', nonce: 'intent-1' } });
  await page.locator('#loop-reader-title').filter({ hasText: '极限与连续' }).waitFor();
  assert.equal((await activeNode().innerText()).includes('极限与连续'), true, '外部跳转应盖过上次位置');
  saved = (await prefs()).coursePos?.['/study'];
  assert.equal(saved?.subjectSlug, 'math');
  assert.equal(saved?.nodeId, 'm-1');

  // ⑤ 学习区隔离：/other 恢复自己的位置，/study 仍记着自己的位置
  await unmount();
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('deepstudy.prefs.v4'));
    prefs.coursePos['/other'] = { subjectSlug: 'chem', nodeId: 'chem-1', at: Date.now() + 1000 };
    localStorage.setItem('deepstudy.prefs.v4', JSON.stringify(prefs));
  });
  await mount({ area: '/other' });
  await page.locator('#loop-reader-title').filter({ hasText: '化学第一课' }).waitFor();
  assert.equal((await activeNode().innerText()).includes('化学第一课'), true, '/other 应恢复自己的课节');
  await unmount();
  await mount({ area: '/study' });
  await page.locator('#loop-reader-title').filter({ hasText: '极限与连续' }).waitFor();
  assert.equal((await activeNode().innerText()).includes('极限与连续'), true, '/study 的位置不受 /other 影响');
  assert.deepEqual(errors, []);
  await unmount();
});
