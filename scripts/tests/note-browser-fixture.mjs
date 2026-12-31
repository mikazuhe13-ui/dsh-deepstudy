// Real Chrome, React and editor sources. No server, persistent profile or OS clipboard.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const src = new URL('../../lib/loop/client/', import.meta.url);
const read = name => readFileSync(new URL(name, src), 'utf8').replace(/^\uFEFF/, '');
export const chrome = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
  chromium.executablePath()].find(p => p && existsSync(p));

async function bundle(contents) {
  const result = await build({ stdin: { contents, resolveDir: fileURLToPath(src) }, bundle: true, write: false,
    platform: 'browser', format: 'iife', logOverride: { 'duplicate-object-key': 'silent' },
    define: { 'process.env.NODE_ENV': '"production"' } });
  return result.outputFiles[0].text;
}

let react, editors;
export async function notePage(t, { dark = false, width = 1440, height = 900 } = {}) {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const errors = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, [], 'unhandled browser errors or external requests');
  });
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', locale: 'zh-CN' });
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => { errors.push(route.request().url()); return route.abort(); });
  await page.setContent(`<!doctype html><html lang="zh"><meta charset="utf-8"><style>body{margin:0}</style>
    <body><div id="mount" class="loop-root" data-loop-theme="${dark ? 'dark' : 'light'}" style="height:100vh"></div></body></html>`);
  await page.addStyleTag({ content: read('style.css') });
  react ??= bundle(`window.React = require('react'); window.ReactDOM = require('react-dom/client');`);
  await page.addScriptTag({ content: await react });
  return page;
}

// The client factory shares declarations between source files. Keep that scope
// here too, but build in memory so tests never depend on the state of dist/.
function editorBundle() {
  const parts = ['locale-strings', 'runtime', 'design', 'brands', 'courses', 'rich-markdown', 'notes-fidelity',
    'note-formula', 'notes', 'desk-notes', 'desk-chat', 'desk', 'zone'];
  const source = parts.map(name => read(name + '.js')
    .replace(/^export\s*\{[^}]*\};[ \t]*$/gm, '').replace(/^export /gm, '')).join('\n');
  return bundle(`import * as NoteEditorVendor from './editor/vendor-entry.js';
    function lessonKatex() { return window.katex; }
    ${source}
    window.mountNotes = (board, sidebar) => {
      ReactDOM.createRoot(board).render(h(NotesView, {}));
      ReactDOM.createRoot(sidebar).render(h(DeskRightTab, { ctx: {}, sessionId: 'test-project' }));
    };`);
}

export async function mountEditors(page, { sidebarWidth = 320 } = {}) {
  const styles = ['zone', 'study-modes', 'study-areas', 'desk-layout', 'desk', 'desk-chat', 'desk-notes',
    'study-polish', 'library-polish', 'note-tools', 'note-formula'];
  await page.addStyleTag({ content: styles.map(name => read(name + '.css')).join('\n') });
  editors ??= editorBundle();
  await page.addScriptTag({ content: read('../../katex/katex.min.js') });
  await page.addScriptTag({ content: await editors });
  await page.evaluate(width => {
    // Keep both editors on the real fetch/parseReply path with a shared, versioned in-memory library.
    const area = '/test/study';
    const resources = {}, resourceVersions = {};
    window.noteWrites = [];
    window.fetch = async (url, init = {}) => {
      const request = init.body && JSON.parse(init.body);
      if (url === '/api/deepstudy/loop/area' && request.op === 'area-dirs') {
        return Response.json({ dirs: [{ name: '数学学习区', path: area, exists: true, isDefault: true }] });
      }
      if (url.startsWith('/api/deepstudy/library?')) return Response.json({ workspace: area, subjects: [] });
      if (url === '/api/deepstudy/notes?onCorrupt=skip') return Response.json({ resources, resourceVersions });
      if (url !== '/api/deepstudy/notes' || request?.operation !== 'resource') throw new Error(`Unexpected request: ${url}`);
      const { resource, expectedVersion } = request;
      const { id } = resource;
      if (expectedVersion !== (resourceVersions[id] ?? null)) return Response.json({ error: 'Version conflict' }, { status: 409 });
      window.noteWrites.push(request);
      resources[id] = resource;
      const version = resourceVersions[id] = `v${window.noteWrites.length}`;
      return Response.json({ resource, version });
    };
    const mount = document.querySelector('#mount');
    mount.style.display = 'grid';
    mount.style.gridTemplateColumns = `minmax(0,1fr) ${width}px`;
    mount.style.gridTemplateRows = 'minmax(0,1fr)';
    mount.innerHTML = `<div class="loop-shell"><div class="loop-page"><div class="loop-workspace">
      <div class="loop-view loop-view-notes is-active" id="board"></div></div></div></div><div id="sidebar"></div>`;
    window.mountNotes(document.querySelector('#board'), document.querySelector('#sidebar'));
  }, sidebarWidth);
  const board = page.locator('#board'), sidebar = page.locator('#sidebar');
  await board.locator('.loop-new-note').click();
  await sidebar.locator('.loop-desk-host').evaluate(el => { el.dataset.loopTheme = document.querySelector('#mount').dataset.loopTheme; });
  for (const root of [board, sidebar]) await root.locator('.tiptap[contenteditable=true]').waitFor();
  return { board, sidebar };
}
