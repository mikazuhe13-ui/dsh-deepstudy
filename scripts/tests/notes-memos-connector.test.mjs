import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { handleNotesConnectors, NOTES_CONNECTORS_PATH } from '../../lib/notes/connectors.ts';
import { readNotesStore, writeNotesResource } from '../../lib/notes/store.ts';

const TOKEN = 'memos-test-token-please-do-not-leak';

async function makeMemos(initialMemos, { token = TOKEN, legacyOnly = false } = {}) {
  const state = { memos: initialMemos, nextPageToken: '' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/memos' && !legacyOnly) {
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { message: 'unauthorized' });
      return send(200, { memos: state.memos, nextPageToken: state.nextPageToken });
    }
    if (legacyOnly && url.pathname === '/api/v1/memos') {
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { message: 'unauthorized' });
      return send(200, { data: state.memos, nextPageToken: state.nextPageToken });
    }
    send(404, { message: 'not found' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

function post(home, body) {
  return handleNotesConnectors(new Request('http://local' + NOTES_CONNECTORS_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), home);
}

function getConnectors(home) {
  return handleNotesConnectors(new Request('http://local' + NOTES_CONNECTORS_PATH, { method: 'GET' }), home);
}

async function json(response) {
  return response.json();
}

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-memos-connector-'));
}

test('Memos 连接：URL/token 校验；连接失败不保存；成功响应绝不回显 token', async () => {
  const home = await tempHome();
  const memos = await makeMemos([{ name: 'memos/one', content: '# 第一条\n正文' }]);
  try {
    let response = await post(home, { operation: 'connect', baseUrl: 'ftp://127.0.0.1:5230', token: 'x' });
    assert.equal(response.status, 400);
    assert.equal((await json(response)).error.code, 'connector-invalid');
    response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: '' });
    assert.equal(response.status, 400);
    assert.equal((await json(response)).error.code, 'connector-invalid');
    response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: 'wrong-token' });
    assert.equal(response.status, 502);
    const wrong = await json(response);
    assert.equal(wrong.error.code, 'connector-upstream');
    assert.doesNotMatch(JSON.stringify(wrong), /wrong-token|secret-token/);

    response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, new RegExp(TOKEN), '响应不能带回访问令牌');
    const body = JSON.parse(text);
    assert.equal(body.ok, true);
    assert.equal(body.connector.hasToken, true);
    assert.equal(body.connector.provider, 'memos');
    assert.equal(body.preview.counts.new, 1);

    const listedText = await (await getConnectors(home)).text();
    assert.doesNotMatch(listedText, new RegExp(TOKEN), 'GET 也不能返回访问令牌');
    assert.equal(JSON.parse(listedText).connectors.length, 1);
    const stateRaw = await fs.readFile(path.join(home, 'deepstudy', 'notes-connectors.json'), 'utf8');
    assert.match(stateRaw, /notes-connectors|token/);
    assert.equal(JSON.parse(stateRaw).connectors[0].token, TOKEN, 'token 只在本地 profile 数据文件中保存');
  } finally { await memos.close(); await fs.rm(home, { recursive: true, force: true }); }
});

test('Memos 导入绑定预览，远端增项或同键改文均须重新确认', async t => {
  const home = await tempHome();
  const memos = await makeMemos([{ name: 'memos/one', content: '第一条' }]);
  t.after(async () => { await memos.close(); await fs.rm(home, { recursive: true, force: true }); });
  const { connector, preview } = await json(await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN }));
  const submit = snapshot => post(home, { operation: 'import', connectorId: connector.id, previewId: snapshot.previewId });
  memos.state.memos.push({ name: 'memos/two', content: '第二条' });
  assert.equal((await submit(preview)).status, 409);
  assert.ok(preview.previewId);
  const refresh = async () => (await json(await post(home, { operation: 'preview', connectorId: connector.id }))).preview;
  const two = await refresh();
  memos.state.memos[1].content = '修改后';
  const stale = await submit(two);
  assert.equal(stale.status, 409);
  assert.equal((await json(stale)).error.code, 'preview-changed');
  assert.deepEqual(Object.keys(readNotesStore({ home }).value.resources), []);
  assert.equal((await json(await submit(await refresh()))).result.added, 2);
});

test('Memos 导入闭环：全局配置、略过空/超长内容、幂等、保护本地编辑、断开不删笔记', async () => {
  const home = await tempHome();
  const big = 'x'.repeat(128 * 1024 + 1);
  const memos = await makeMemos([
    { name: 'memos/one', content: '# 第一条\n正文 A', updateTime: '2026-12-19T10:00:00.000Z' },
    { name: 'memos/two', content: '## 第二条\n正文 B', updateTime: '2026-12-19T11:00:00.000Z' },
    { name: 'memos/empty', content: '   ' },
    { name: 'memos/big', content: big },
    { name: 'memos/comment', content: '这是一条评论', parent: 'memos/one' },
  ]);
  memos.state.nextPageToken = 'next';
  try {
    let response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN });
    let body = await json(response);
    assert.equal(body.preview.counts.new, 2);
    assert.equal(body.preview.counts.skipped, 2);
    assert.equal(body.preview.hasMore, true);
    const connectorId = body.connector.id;
    const snapshot = readNotesStore({ home });
    assert.equal(Object.keys(snapshot.value.resources).length, 0, '仅预览不写入笔记');

    response = await post(home, { operation: 'import', connectorId });
    body = await json(response);
    assert.equal(body.ok, true);
    assert.equal(body.result.added, 2);
    assert.equal(body.result.skipped, 2);
    assert.equal(body.result.failed, 0);
    const snap1 = readNotesStore({ home });
    const notes1 = Object.values(snap1.value.resources).filter(n => n.type === 'note');
    assert.equal(notes1.length, 2);
    assert.deepEqual(notes1.map(n => n.title).sort(), ['第一条', '第二条']);
    assert.equal(notes1.find(n => n.title === '第一条').markdown, '# 第一条\n正文 A');
    assert.equal(notes1.find(n => n.title === '第一条').source, 'Memos');
    assert.ok(notes1.every(n => /^note-imp-[0-9a-f]{32}$/.test(n.id)));
    const idOne = notes1.find(n => n.title === '第一条').id;
    const idTwo = notes1.find(n => n.title === '第二条').id;

    response = await post(home, { operation: 'preview', connectorId });
    body = await json(response);
    assert.equal(body.preview.counts.unchanged, 2);
    assert.equal(body.preview.counts.new, 0);
    assert.equal(body.preview.counts.update, 0);

    // 本地改第一条；Memos 改第二条 → 一个冲突、一个可更新。
    const savedLocal = writeNotesResource({ home, resource: { ...notes1.find(n => n.title === '第一条'), title: '本地改过的第一条' }, expectedVersion: snap1.value.resourceVersions[idOne] });
    assert.equal(savedLocal.ok, true, savedLocal.message);
    memos.state.memos[1].content = '## 第二条\n正文 B（来自 Memos 的新版）';
    memos.state.memos[1].updateTime = '2026-12-19T12:00:00.000Z';

    response = await post(home, { operation: 'preview', connectorId });
    body = await json(response);
    assert.equal(body.preview.counts.conflict, 1);
    assert.equal(body.preview.counts.update, 1);
    const conflictItem = body.preview.items.find(i => i.status === 'conflict');
    assert.equal(conflictItem.noteId, idOne);
    assert.match(conflictItem.reason, /本地笔记在导入后被修改/);

    response = await post(home, { operation: 'import', connectorId });
    body = await json(response);
    assert.equal(body.result.updated, 1);
    assert.equal(body.result.conflicts, 1);
    const snap2 = readNotesStore({ home });
    assert.equal(snap2.value.resources[idOne].title, '本地改过的第一条', '冲突不覆盖本地编辑');
    assert.match(snap2.value.resources[idTwo].markdown, /来自 Memos 的新版/);
    assert.equal(Object.keys(snap2.value.resources).length, 2);

    // 再导入一次：冲突仍在、来源无新变化。
    response = await post(home, { operation: 'import', connectorId });
    body = await json(response);
    assert.equal(body.result.added, 0);
    assert.equal(body.result.updated, 0);
    assert.equal(body.result.conflicts, 1);
    assert.equal(body.result.unchanged, 1);

    response = await post(home, { operation: 'disconnect', connectorId });
    body = await json(response);
    assert.equal(body.removed, true);
    const list = await (await getConnectors(home)).json();
    assert.equal(list.connectors.length, 0);
    assert.equal(Object.keys(readNotesStore({ home }).value.resources).length, 2, '断开连接不删除已导入笔记');
    response = await post(home, { operation: 'preview', connectorId });
    assert.equal(response.status, 404);
    assert.equal((await json(response)).error.code, 'connector-not-found');
  } finally { await memos.close(); await fs.rm(home, { recursive: true, force: true }); }
});

test('Memos 兼容：旧版 /api/v1/memos 回退；重连不填 token 时沿用已存令牌', async () => {
  const home = await tempHome();
  const memos = await makeMemos([{ id: 7, content: '旧版本 API 的 Memo', updatedTs: 1766131200 }], { legacyOnly: true });
  try {
    let response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN });
    assert.equal(response.status, 200);
    let body = await json(response);
    assert.equal(body.preview.counts.new, 1);
    assert.equal(body.preview.items[0].title, '旧版本 API 的 Memo');
    const connectorId = body.connector.id;

    response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl });
    assert.equal(response.status, 200);
    body = await json(response);
    assert.equal(body.connector.id, connectorId, '同一 provider 重连沿用原连接器');
    assert.equal(body.preview.counts.new, 1);
    assert.equal((await (await getConnectors(home)).json()).connectors.length, 1);
  } finally { await memos.close(); await fs.rm(home, { recursive: true, force: true }); }
});

test('Memos：损坏的连接器配置不会静默重建或丢失状态', async () => {
  const home = await tempHome();
  try {
    await fs.mkdir(path.join(home, 'deepstudy'), { recursive: true });
    await fs.writeFile(path.join(home, 'deepstudy', 'notes-connectors.json'), '{broken', 'utf8');
    const response = await getConnectors(home);
    assert.equal(response.status, 500);
    assert.equal((await json(response)).error.code, 'connector-state-invalid');
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('Memos 断开后重连同一服务：笔记 ID 稳定，未改动的内容接管为已同步、不重复导入', async () => {
  const home = await tempHome();
  const memos = await makeMemos([{ name: 'memos/stable-one', content: '# 稳定 ID\n正文', updateTime: '2026-12-19T10:00:00.000Z' }]);
  try {
    let response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN });
    let body = await json(response);
    const firstId = body.connector.id;
    response = await post(home, { operation: 'import', connectorId: firstId });
    body = await json(response);
    const noteId = body.result.noteIds[0];
    response = await post(home, { operation: 'disconnect', connectorId: firstId });
    assert.equal(response.status, 200);
    assert.equal(Object.keys(readNotesStore({ home }).value.resources).length, 1);

    response = await post(home, { operation: 'connect', baseUrl: memos.baseUrl, token: TOKEN });
    body = await json(response);
    assert.equal(body.preview.counts.unchanged, 1);
    assert.equal(body.preview.counts.new, 0);
    assert.equal(body.preview.items[0].noteId, noteId, '同一个 Memos 与来源 key 得到同一笔记 ID');
    response = await post(home, { operation: 'import', connectorId: body.connector.id });
    body = await json(response);
    assert.equal(body.result.added, 0);
    assert.equal(body.result.unchanged, 1);
    assert.equal(Object.keys(readNotesStore({ home }).value.resources).length, 1, '不重复建笔记');
  } finally { await memos.close(); await fs.rm(home, { recursive: true, force: true }); }
});

test('Memos UI：笔记页有全局连接器入口、令牌不回显与全局/不写回说明', async () => {
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const runtime = await fs.readFile(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
  assert.match(notes, /function NoteConnectors/);
  assert.match(notes, /loopT\('note\.connect'\)/);
  assert.match(notes, /loopT\('note\.connector\.lead'\)/);
  assert.match(notes, /loopT\('note\.connector\.tokenHint'\)/);
  assert.match(notes, /type: 'password', name: 'memos-access-token'/);
  assert.match(notes, /loopT\('note\.connector\.planned'\)/);
  assert.match(notes, /onImported/);
  assert.match(notes, /operation: 'import'.*previewId: preview\.previewId/);
  assert.match(runtime, /async function notesConnectorsApi/);
  assert.match(css, /\.loop-connector-panel\b/);
  assert.match(css, /\.loop-connector-status\.is-conflict\b/);
});

test('笔记本地/云端：按 source 分组、来源徽标与空态引导', async () => {
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
  const build = await fs.readFile(new URL('../../scripts/build-loop-client.mjs', import.meta.url), 'utf8');
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  assert.ok(build.indexOf("'brands.js'") > build.indexOf("'design.js'") && build.indexOf("'brands.js'") < build.indexOf("'notes.js'"), '品牌模块要先于笔记与知识引擎加载');
  assert.match(notes, /function noteSourceInfo\(note\)/);
  assert.match(notes, /const \[noteScope, setNoteScope\] = useState\('all'\)/);
  assert.match(notes, /effectiveScope === 'all' \? activeList : activeList\.filter\(n => noteSourceInfo\(n\)\.kind === effectiveScope\)/);
  assert.match(notes, /loop-note-scope-tabs/);
  assert.match(notes, /note\.scope\.cloudFrom/);
  assert.match(notes, /loop-note-cloud-tag/);
  assert.match(notes, /loop-note-cloud-origin/);
  assert.match(notes, /loopT\('note\.scope\.connectCloud'\)/);
  assert.match(notes, /loopT\('note\.scope\.newLocal'\)/);
  assert.match(notes, /setTrashView\(v => !v\); setNoteScope\('all'\)/, '切到回收站时回到全部来源');
  for (const key of ['note.scope.aria', 'note.scope.all', 'note.scope.local', 'note.scope.cloud', 'note.scope.localEmpty', 'note.scope.cloudEmpty', 'note.scope.connectCloud', 'note.scope.newLocal', 'note.scope.cloudFrom']) {
    assert.ok(LOOP_ZH[key] && LOOP_EN[key], `缺双语文案：${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
  assert.match(css, /\.loop-note-scope-tabs\b/);
  assert.match(css, /\.loop-note-cloud-tag\b/);
});

test('外部笔记来源：官方风格品牌图标覆盖已接入、引导与计划中的来源', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = await fs.readFile(new URL('../../lib/loop/client/brands.js', import.meta.url), 'utf8');
  const api = runInNewContext(source + '\n;({ loopBrandFor, loopNoteBrandId, LOOP_BRAND_LOGOS })', { h: () => null });
  for (const id of ['memos', 'notion', 'feishu', 'tencent-docs', 'joplin', 'siyuan', 'trilium', 'cloud']) {
    const brand = api.loopBrandFor(id);
    assert.ok(brand && brand.bg && brand.glyph, `品牌 ${id} 缺图标`);
  }
  for (const id of ['memos', 'notion', 'feishu', 'tencent-docs', 'joplin', 'siyuan', 'trilium']) {
    const brand = api.loopBrandFor(id);
    assert.match(brand.glyph, /<image[^>]+href="data:image\/(png|svg\+xml);base64,/, `${id} 应内联官方离线图标`);
    assert.doesNotMatch(brand.glyph, /<text\b/, `${id} 不得再用字母/汉字占位`);
  }
  assert.equal(api.loopNoteBrandId('Memos'), 'memos');
  assert.equal(api.loopNoteBrandId('Notion'), 'notion');
  assert.equal(api.loopNoteBrandId('飞书文档'), 'feishu');
  assert.equal(api.loopNoteBrandId('思源笔记'), 'siyuan');
  assert.equal(api.loopNoteBrandId('未知云端来源'), 'cloud');
  assert.equal(api.loopNoteBrandId(''), '');
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
  for (const id of ['memos', 'notion', 'feishu', 'tencent-docs', 'joplin', 'siyuan', 'trilium']) {
    assert.ok(notes.includes(`id: '${id}'`), `连接器缺少来源 ${id}`);
  }
  assert.match(notes, /const NOTE_CONNECTOR_PROVIDERS = \[/);
  assert.match(notes, /state: 'ready'/);
  assert.match(notes, /state: 'official'/);
  assert.match(notes, /state: 'planned'/);
  assert.match(notes, /h\(LoopBrandLogo, \{ id: provider\.id, size: 26 \}\)/);
  assert.match(notes, /loop-connector-logo-stack/);
  assert.match(notes, /loop-connector-provider-on/);
  assert.match(css, /\.loop-brand-logo\b/);
  assert.match(css, /\.loop-connector-providers\b/);
  assert.match(css, /\.loop-connector-provider\.is-ready\b/);
});
