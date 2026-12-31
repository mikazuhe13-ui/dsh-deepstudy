import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoopStore } from '../../lib/loop/store.ts';
import { fileURLToPath } from 'node:url';
import { chrome, notePage } from './note-browser-fixture.mjs';

const browser = { skip: !chrome && 'Set CHROME_PATH to Chrome or Edge' };
const longTitle = '验收：用 strace 跟踪一个进程，从打开可执行文件到创建地址空间并执行首条指令';
const capture = async (page, name, box) => {
  if (!process.env.DSH_PICKER_SHOTS) return;
  const dir = new URL('../../docs/shots/rc565/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL(name + '.png', dir)), clip: box, animations: 'disabled' });
};

// Load the release module and mount the actual two slot registrations. Only
// the host services, in-memory data and directory chooser are test doubles.
async function open(t, { dark = false, dock = 380, many = false, empty = null } = {}) {
  const page = await notePage(t, { width: 1320, height: 720, dark });
  page.setDefaultTimeout(8000);
  await page.evaluate(({ dark, dock, longTitle, many, empty }) => {
    const prefs = empty ? {} : { view: 'knowledge', designTheme: dark ? 'dark' : 'light', designAccent: 'violet', area: '/study' };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: key => key === 'deepstudy.prefs.v4' ? JSON.stringify(prefs) : null, setItem() {},
    } });
    const dirs = [{ path: '/study', name: '默认学习区', exists: true, isDefault: true },
      { path: '/os', name: '操作系统', exists: true }, { path: '/old', name: '旧资料', exists: false }];
    const libraries = [{ id: 'os', title: '操作系统基础', documents: 12, chunks: 42, engine: 'keyword' },
      { id: 'math', title: '高等数学与线性代数', documents: 5, chunks: 10, engine: 'keyword' }];
    const subjects = [{ slug: 'os', name: '操作系统基础', nodes: [
      { id: 'a', title: '机器在同时发生什么' }, { id: 'b', title: '进程的地址空间' },
      { id: 'c', title: '系统调用' }, { id: 'd', title: longTitle },
    ] }, { slug: 'lab', name: '实践课', nodes: [{ id: 'e', title: '系统调用' }] }];
    if (many) for (let n = 1; n <= 45; n++) subjects[1].nodes.push({ id: 'lab-' + n, title: `实验 ${n}：验证进程的切换` });
    window.pickCount = 0;
    window.__DSH_DIRECTORY_PICKER__ = { pick: () => { window.pickCount++; return null; } };
    window.unexpected = [];
    window.fetch = async (url, init) => {
      if (empty) {
        const action = url.split('?')[0].split('/').pop();
        const request = init?.body ? JSON.parse(init.body) : {};
        if (Object.hasOwn(empty, action) && (!request.op || ['list', 'area-dirs'].includes(request.op))) return Response.json(empty[action]);
        window.unexpected.push([action, request.op]);
        return Response.json({}, { status: 400 });
      }
      if (url === '/api/deepstudy/loop/area') return Response.json({ dirs, current: '/study' });
      if (url.startsWith('/api/deepstudy/library')) return Response.json({ workspace: '/study', subjects });
      if (url === '/api/deepstudy/loop/knowledge') return Response.json({ libraries });
      if (url.startsWith('/api/deepstudy/notes')) return Response.json({ resources: {}, resourceVersions: {} });
      return Response.json({}, { status: 503 });
    };
    document.querySelector('#mount').replaceChildren();
    const root = document.querySelector('#mount');
    root.className = ''; root.style.cssText = `display:grid;grid-template-columns:minmax(0,1fr) ${dock}px;height:100vh;`;
    const registered = {};
    const ctx = { slots: {
      inject(key, fn) { if (key === 'main' || key === 'sidebar.right.pane.tab') fn(); },
      register(def, view) { registered[def.name] = view; },
    }, inject(keys, fn) { if (keys.includes('sidebarRightTabs')) fn(ctx); },
    effect: fn => fn(), sidebarRightTabs: { register() {} } };
    window.__ModuleLoader__ = { load(mod) {
      mod.factory(id => id === 'react' ? React : ReactDOM).apply(ctx);
      for (const name of ['main', 'sidebar.right.pane.tab']) {
        const slot = document.createElement('div'); slot.style.minWidth = '0'; root.append(slot);
        ReactDOM.createRoot(slot).render(React.createElement(registered[name], { sessionId: 'test-project' }));
      }
    } };
  }, { dark, dock, longTitle, many, empty });
  await page.addScriptTag({ path: fileURLToPath(new URL('../../dist/client.js', import.meta.url)) });
  if (empty) return { page };
  const area = page.locator('.loop-area-select'), library = page.locator('.loop-kn-search select');
  const lesson = page.locator('.loop-desk-lessons');
  await Promise.all([area.waitFor(), library.waitFor(), lesson.waitFor()]);
  return { page, area, library, lesson };
}

test('全新学习区：真实空白概览、八个页签及右栏可用，不预置用户数据或自动开启会话', browser, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'deepstudy-empty-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const store = new LoopStore({ workspace });
  const overview = await store.overview('UTC');
  assert.equal(overview.subjects.length, 0); assert.equal(overview.profile.configured, false);
  const { page } = await open(t, { empty: { overview, area: { dirs: [{ path: '/study', name: '默认学习区', isDefault: true }], current: '/study' },
    library: { workspace: '/study', subjects: [] }, notes: { resources: {}, resourceVersions: {} }, knowledge: { libraries: [] },
    calendar: await store.calendar({ op: 'list' }), favorites: await store.favorites({ op: 'list' }), mistakes: await store.mistakes() } });
  await page.locator('.loop-desk-host .tiptap').waitFor();
  assert.equal(await page.locator('.loop-desk-lessons').count(), 0);
  for (const [tab, selector] of Object.entries({panorama:'.loop-welcome', today:'.loop-empty-inline', practice:'.loop-drill input[required]:not([type])',
    courses:'.loop-course-empty', calendar:'.loop-cal-empty', knowledge:'.loop-kn-empty-wrap', favorites:'.loop-fav-empty', notes:'.loop-note-blank'})) {
    if (tab !== 'panorama') await page.locator('#loop-nav-' + tab).click();
    const panel = page.locator('#loop-page-' + tab);
    await panel.locator(selector).first().waitFor();
    assert.equal(await panel.locator('[role=alert], .loop-crash').count(), 0, tab);
  }
  assert.deepEqual(await page.evaluate(() => window.unexpected), []);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  assert.equal(await page.locator('#loop-settings-title').textContent({timeout:1500}), '设置');
  assert.equal(await page.locator('.loop-settings-title small').count(), 0);
});

test('学习首页和阅读器：新用户、继续学习、窄屏与长标题', browser, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'deepstudy-reader-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const store = new LoopStore({ workspace });
  const overview = await store.overview('UTC');
  const { page } = await open(t, {dock: 0, empty: { overview, area: {dirs: [{ path:'/study', name:'默认学习区', isDefault:true }], current:'/study'},
    library: { workspace: '/study', subjects: [] }, notes: { resources: {}, resourceVersions: {} }, mistakes: await store.mistakes() }});
  const shots = async (id, widths) => {
    for (const width of widths) {
      await page.setViewportSize({width, height:800});
      const main = page.locator('#mount > div:first-child .loop-root').first();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      if (id === 'welcome') {
        assert.ok((await page.locator('.loop-welcome-actions button').first().boundingBox()).y < 420, 'first action is below the fold');
        assert.equal(await page.locator('.loop-pano-grid-rhythm').count(), 0);
      }
      if (id === 'reader') {
        if (width === 360) {
          assert.ok(await page.locator('#loop-nav-courses').evaluate(tab => {
            const r = tab.getBoundingClientRect(), strip = tab.parentElement.getBoundingClientRect();
            return r.left >= strip.left - 1 && r.right <= strip.right + 1;
          }), 'active tab should remain in view');
          const rows = await page.locator('.loop-reader-top-actions button').evaluateAll(items => items.map(b => b.offsetTop));
          assert.equal(new Set(rows).size, 1);
        }
        const active = page.locator('.loop-rail-node.is-active');
        assert.ok(await active.evaluate(el => {
          const rail = el.closest('.loop-course-rail').getBoundingClientRect(), box = el.getBoundingClientRect();
          return box.left >= rail.left && box.right <= rail.right && box.top >= rail.top && box.bottom <= rail.bottom;
        }), `current chapter hidden at ${width}`);
        assert.ok(await page.locator('.loop-course-main').evaluate(n => n.scrollWidth <= n.clientWidth + 1));
      }
      if (process.env.DSH_PICKER_SHOTS) await main.screenshot({ path: `docs/shots/home/${id}-${width}.png`, animations:'disabled' });
    }
  };
  await page.locator('.loop-welcome').waitFor();
  await shots('welcome', [1100, 360]);
  await page.evaluate(({overview, longTitle}) => {
    const nodes = Array.from({length:12}, (_, i) => ({ id:'lesson-'+i, title:i===9 ? longTitle : '操作系统原理 · 第'+(i+1)+'节',
      hasLesson:true, status:i===9?'学习中':'未开始', lesson_md:'## 从进程说起\n\n进程是正在运行的程序。每个进程都拥有独立的虚拟地址空间。\n\n## 观察系统调用\n\n切换进程时，操作系统需要保存当前进程的上下文。\n\n```js\nconst pid = process.pid;\n```\n\n'+ '继续观察进程如何共享资源。\n\n'.repeat(40) }));
    const subjects = [{slug:'os',name:'操作系统基础',title:'操作系统基础',nodes,total:12,learned:6,learning:1,notStarted:5,nextNode:nodes[9]}];
    const prev = window.fetch;
    window.fetch = (url, init) => {
      if (url.includes('/overview')) return Response.json({...overview, subjects, profile:{configured:true,goal:'理解进程与内存管理'}, nextAction:{title:'继续学习：进程的地址空间',reason:'上次读到虚拟内存，本节用实例观察进程如何启动。',ctaLabel:'继续阅读',target:{type:'course',subjectSlug:'os',nodeId:'lesson-9'}}});
      if (url.includes('/library')) { window.reads = (window.reads || 0) + 1; return Response.json({workspace:'/study',subjects}); }
      if (url.includes('/mastery') || url.includes('/recall')) return Response.json({});
      return prev(url,init);
    };
  }, {overview, longTitle});
  await page.setViewportSize({width:1100,height:800});
  await page.locator('button[aria-label="刷新当前页"]').first().click();
  const next = page.locator('.loop-pano-next-side button'); await next.waitFor();
  await shots('returning', [360,1100]);
  await next.click();
  await page.locator('#loop-reader-title').waitFor();
  await shots('reader', [1280, 860, 360]);
  assert.equal(await page.locator('#loop-reader-title').textContent(), longTitle);
  assert.equal(await page.evaluate(() => window.reads), 1);
});

async function expand(select) {
  assert.equal(await select.evaluate(el => getComputedStyle(el).appearance), 'base-select');
  await select.click();
  assert.ok(await select.evaluate(el => el.matches(':open')));
  const style = await select.evaluate(el => {
    const picker = getComputedStyle(el, '::picker(select)');
    return { radius: parseFloat(picker.borderRadius), background: picker.backgroundColor };
  });
  assert.ok(style.radius >= 8 && style.background !== 'rgba(0, 0, 0, 0)', JSON.stringify(style));
}

test('学习区：当前项、默认标识和添加目录操作分开；取消后不改变原选择', browser, async t => {
  const { page, area } = await open(t);
  await expand(area);
  const selected = area.locator('option:checked');
  assert.equal(await selected.textContent(), '默认学习区');
  assert.equal(await selected.getAttribute('data-meta'), '默认');
  assert.ok(await area.locator('option[value="/old"]').isDisabled());
  await capture(page, 'area', { x: 490, y: 0, width: 450, height: 270 });
  await area.locator('option[value="__add__"]').click();
  assert.equal(await page.evaluate(() => pickCount), 1);
  assert.equal(await area.inputValue(), '/study');
  await area.click(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.equal(await area.inputValue(), '/os');
});

test('课程知识库：不显示不可选占位行，显示文档数，Esc 取消，选择后保持检索输入', browser, async t => {
  const { page, library } = await open(t, { dark: true });
  await expand(library);
  assert.ok(await library.locator('option[value=""]').isHidden());
  assert.equal(await library.locator('option[value=os]').getAttribute('data-meta'), '12 篇');
  await page.keyboard.press('Escape'); assert.equal(await library.inputValue(), '');
  await library.selectOption('os');
  const query = page.locator('.loop-kn-search input'); await query.fill('系统调用');
  await library.click();
  const box = await library.boundingBox();
  await capture(page, 'library', { x: box.x - 16, y: box.y - 33, width: box.width + 32, height: 184 });
  await library.locator('option[value=math]').click();
  assert.equal(await library.inputValue(), 'math'); assert.equal(await query.inputValue(), '系统调用');
  await page.locator('.loop-kn-toolbar button').first().click();
  await page.locator('.loop-kn-mode-btn').last().click();
  assert.deepEqual(await page.locator('.loop-kn-form select').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).appearance)),
    ['base-select', 'base-select', 'base-select']);
});

for (const dock of [280, 488]) test(`课节：${dock}px 侧栏按课程分组，长标题不越界，同名课节保持独立草稿`, browser, async t => {
  const { page, lesson } = await open(t, { dock });
  await expand(lesson);
  assert.deepEqual(await lesson.locator('optgroup').evaluateAll(els => els.map(el => el.label)), ['操作系统基础', '实践课']);
  const item = lesson.locator('option[value="3"]');
  assert.equal(await item.textContent(), longTitle);
  const row = await item.boundingBox();
  assert.ok(row.height > 42 && row.x >= 1320 - dock && row.x + row.width <= 1320, JSON.stringify(row));
  await capture(page, 'lesson-' + dock, { x: 1320 - dock, y: 0, width: dock, height: 546 });
  await item.click();
  assert.equal(await lesson.inputValue(), '3');
  assert.ok(await lesson.evaluate(el => el.getBoundingClientRect().right < innerWidth && el.offsetHeight < 48));
  assert.ok((await lesson.getAttribute('title')).includes(longTitle));
  await page.mouse.move(0, 0);
  await capture(page, 'closed-' + dock, { x: 1320 - dock, y: 0, width: dock, height: 170 });
  assert.ok(await lesson.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '收起后长标题不应挤掉下拉箭头');
  const title = page.locator('.loop-desk-host .loop-note-title');
  await lesson.selectOption('2'); await title.fill('操作系统笔记');
  assert.match(await lesson.locator('option:checked').textContent(), /操作系统基础/);
  await lesson.selectOption('4'); assert.equal(await title.inputValue(), '');
  assert.match(await lesson.locator('option:checked').textContent(), /实践课/);
  await lesson.selectOption('2'); assert.equal(await title.inputValue(), '操作系统笔记');
  await lesson.selectOption('-1'); assert.equal(await title.inputValue(), '');
});

test('较长课节目录在深色窄栏中受限于视口，键盘跳转、取消和解除关联正常', browser, async t => {
  const { page, lesson } = await open(t, { dark: true, dock: 312, many: true });
  await page.setViewportSize({ width: 1320, height: 490 });
  await lesson.selectOption('1'); await expand(lesson);
  assert.equal(await lesson.locator('option[value="-1"]').innerText(), '不关联课节');
  await page.keyboard.press('End');
  const last = lesson.locator('option').last();
  await last.waitFor();
  await page.waitForFunction(() => document.querySelector('.loop-desk-lessons').options[50].getBoundingClientRect().bottom <= innerHeight);
  const row = await last.boundingBox();
  assert.ok(row.y > 0 && row.y + row.height <= 490 && row.x >= 1008);
  await page.keyboard.press('Escape'); assert.equal(await lesson.inputValue(), '1');
  await lesson.click(); await page.keyboard.press('End'); await page.keyboard.press('Enter');
  assert.equal(await lesson.inputValue(), '49');
  await lesson.click(); await page.keyboard.press('Home'); await page.keyboard.press('Enter');
  assert.equal(await lesson.inputValue(), '-1');
});
