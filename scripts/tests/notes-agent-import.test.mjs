import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importAgentNote, officialProviderStatuses, AGENT_IMPORT_PROVIDERS } from '../../lib/notes/imports.ts';
import { NOTE_IMPORT_TOOL_NAME, noteImportToolDefinition, registerNoteImportTool } from '../../lib/notes/import-tool.ts';
import { handleNotesConnectors, NOTES_CONNECTORS_PATH } from '../../lib/notes/connectors.ts';
import { readNotesStore, writeNotesResource } from '../../lib/notes/store.ts';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-agent-import-'));
}

const page = (overrides = {}) => ({
  source: 'notion', sourceKey: 'https://www.notion.so/abc123', title: 'Notion 页面标题',
  markdown: '# 标题\n\n正文第一段。', url: 'https://www.notion.so/abc123', ...overrides,
});

test('助手导入：新建/已同步/更新，来源归入「云端」且 ID 稳定', async () => {
  const home = await tempHome();
  try {
    const created = await importAgentNote({ home, ...page() });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.status, 'created');
    assert.match(created.noteId, /^note-imp-[0-9a-f]{32}$/);
    let store = readNotesStore({ home }).value;
    const note = store.resources[created.noteId];
    assert.equal(note.type, 'note');
    assert.equal(note.title, 'Notion 页面标题');
    assert.equal(note.source, 'Notion');
    assert.equal(note.url, 'https://www.notion.so/abc123');
    assert.equal(note.markdown, '# 标题\n\n正文第一段。');

    const again = await importAgentNote({ home, ...page() });
    assert.equal(again.status, 'unchanged');
    assert.equal(again.noteId, created.noteId, '同一页面重复导入得到同一笔记 ID');
    assert.equal(Object.keys(readNotesStore({ home }).value.resources).length, 1);

    const updated = await importAgentNote({ home, ...page({ markdown: '# 标题\n\n正文已更新。' }) });
    assert.equal(updated.status, 'updated');
    assert.equal(updated.noteId, created.noteId);
    store = readNotesStore({ home }).value;
    assert.equal(store.resources[created.noteId].markdown, '# 标题\n\n正文已更新。');
    assert.equal(Object.keys(store.resources).length, 1, '更新不重复建笔记');
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('助手导入：本地改过的笔记冲突时不覆盖；本地删除的导入笔记不自动重建', async () => {
  const home = await tempHome();
  try {
    const created = await importAgentNote({ home, ...page() });
    const version = readNotesStore({ home }).value.resourceVersions[created.noteId];
    const edited = writeNotesResource({
      home, expectedVersion: version,
      resource: { ...readNotesStore({ home }).value.resources[created.noteId], title: '我手动改过的标题' },
    });
    assert.equal(edited.ok, true, edited.message);

    const conflict = await importAgentNote({ home, ...page({ markdown: '# 标题\n\n来源有新版本。' }) });
    assert.equal(conflict.ok, true);
    assert.equal(conflict.status, 'conflict');
    assert.match(conflict.message, /本地笔记在导入后被修改/);
    assert.equal(readNotesStore({ home }).value.resources[created.noteId].title, '我手动改过的标题', '冲突不覆盖本地编辑');
    assert.match(readNotesStore({ home }).value.resources[created.noteId].markdown, /正文第一段/, '本地正文保持原样');

    // 本地删除（进废纸篓）后再次导入：标记 missing-local，不重建。
    const trash = writeNotesResource({
      home, expectedVersion: readNotesStore({ home }).value.resourceVersions[created.noteId],
      resource: { ...readNotesStore({ home }).value.resources[created.noteId], trashed: true },
    });
    assert.equal(trash.ok, true, trash.message);
    const missing = await importAgentNote({ home, ...page({ markdown: '# 标题\n\n再导入一次。' }) });
    assert.equal(missing.status, 'missing-local');
    assert.notEqual(readNotesStore({ home }).value.resources[created.noteId].trashed, undefined, '仍保持删除状态');
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('助手导入：参数校验与多来源（飞书 / 腾讯文档）标签', async () => {
  const home = await tempHome();
  try {
    assert.equal((await importAgentNote({ home, ...page({ source: 'wechat' }) })).code, 'source-invalid');
    assert.equal((await importAgentNote({ home, ...page({ sourceKey: '   ' }) })).code, 'sourceKey-required');
    assert.equal((await importAgentNote({ home, ...page({ markdown: '  \n ' }) })).code, 'markdown-required');
    const huge = await importAgentNote({ home, ...page({ markdown: '字'.repeat(140000) }) });
    assert.equal(huge.ok, false);
    assert.equal(huge.code, 'note-too-large');
    assert.match(huge.message, /拆成多篇/);
    assert.equal((await importAgentNote({ home, ...page({ home: 'relative/path' }) })).code, 'path-invalid');

    const feishu = await importAgentNote({ home, ...page({ source: 'feishu', sourceKey: 'doc-1', title: '飞书文档' }) });
    assert.equal(feishu.status, 'created');
    assert.equal(readNotesStore({ home }).value.resources[feishu.noteId].source, '飞书');
    const tencent = await importAgentNote({ home, ...page({ source: 'tencent-docs', sourceKey: 'doc-2', title: '腾讯文档' }) });
    assert.equal(tencent.status, 'created');
    assert.equal(readNotesStore({ home }).value.resources[tencent.noteId].source, '腾讯文档');
    assert.notEqual(feishu.noteId, tencent.noteId, '不同来源即使 sourceKey 相同也不共用笔记');

    // 非法 URL 被丢弃；标题为空时从正文标题行推导。
    const derived = await importAgentNote({ home, ...page({ sourceKey: 'no-title', title: '', url: 'javascript:alert(1)', markdown: '## 从正文推导的标题\n\n正文' }) });
    assert.equal(derived.status, 'created');
    const note = readNotesStore({ home }).value.resources[derived.noteId];
    assert.equal(note.title, '从正文推导的标题');
    assert.equal(note.url, undefined);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('官方连接器状态：从 mcpManager 读取安装与连接状态，缺失时降级', () => {
  const ctx = { get: name => name === 'mcpManager' ? {
    list: () => [
      { name: 'notion', status: { state: 'connected' } },
      { name: 'feishu', status: { state: 'waiting-authorization' } },
    ],
  } : undefined };
  const statuses = officialProviderStatuses(ctx);
  assert.deepEqual(statuses.map(s => s.id), ['notion', 'feishu', 'tencent-docs']);
  const notion = statuses.find(s => s.id === 'notion');
  assert.equal(notion.connected, true);
  assert.equal(notion.installed, true);
  const feishu = statuses.find(s => s.id === 'feishu');
  assert.equal(feishu.installed, true);
  assert.equal(feishu.connected, false);
  const tencent = statuses.find(s => s.id === 'tencent-docs');
  assert.equal(tencent.installed, false);
  assert.equal(tencent.connected, false);

  for (const broken of [undefined, {}, { get: () => { throw new Error('no service'); } }, { get: () => ({ list: () => null }) }]) {
    const degraded = officialProviderStatuses(broken);
    assert.equal(degraded.length, 3);
    assert.ok(degraded.every(s => s.installed === false && s.connected === false));
  }
});

test('deepstudy_note_import 工具：schema 合法、写入本机笔记、可用 ctx.tools 注册', async () => {
  const home = await tempHome();
  try {
    const definition = noteImportToolDefinition(() => home);
    assert.equal(definition.name, NOTE_IMPORT_TOOL_NAME);
    assert.deepEqual(definition.parameters.properties.source.enum, AGENT_IMPORT_PROVIDERS.map(p => p.id));
    assert.deepEqual(definition.parameters.required, ['title', 'markdown', 'source', 'sourceKey']);
    assert.equal(typeof definition.output.render, 'function');

    const result = await definition.execute({ ...page(), source: 'notion', markdown: '# 助手写入\n\n正文' });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'created');
    assert.ok(readNotesStore({ home }).value.resources[result.noteId]);

    const noHome = await noteImportToolDefinition(() => undefined).execute(page());
    assert.equal(noHome.ok, false);
    assert.equal(noHome.code, 'no-home');

    const registered = [];
    registerNoteImportTool({ tools: { register: d => registered.push(d) }, get: name => name === 'profileContext' ? { home } : undefined });
    assert.equal(registered.length, 1);
    assert.equal(registered[0].name, NOTE_IMPORT_TOOL_NAME);
    const second = await registered[0].execute(page({ sourceKey: 'second', markdown: '第二篇' }));
    assert.equal(second.status, 'created');
    // 没有 tools 注册表的宿主：静默跳过，不抛错。
    registerNoteImportTool({});
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('连接器路由 GET 返回官方连接器状态；旧调用不带状态时 official 为空数组', async () => {
  const home = await tempHome();
  try {
    const response = await handleNotesConnectors(new Request('http://local' + NOTES_CONNECTORS_PATH, { method: 'GET' }), home, () => [
      { id: 'notion', server: 'notion', installed: true, state: 'connected', connected: true },
    ]);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.official, [{ id: 'notion', server: 'notion', installed: true, state: 'connected', connected: true }]);
    const legacy = await (await handleNotesConnectors(new Request('http://local' + NOTES_CONNECTORS_PATH, { method: 'GET' }), home)).json();
    assert.deepEqual(legacy.official, []);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('Notion 经助手导入：预设注册工具、面板有入口与引导语、中英文案齐全', async () => {
  const preset = await fs.readFile(new URL('../../lib/tools/learning-preset.ts', import.meta.url), 'utf8');
  const notes = await fs.readFile(new URL('../../lib/loop/client/notes.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
  assert.match(preset, /registerNoteImportTool\(ctx\)/, '学习模式预设必须注册助手导入工具');
  assert.match(notes, /function officialImportPrompt\(provider, query\)/);
  assert.match(notes, /deepstudy_note_import/);
  assert.match(notes, /mcp__' \+ source \+ '__/);
  assert.match(notes, /name: 'official-import-query'/);
  assert.match(notes, /loopT\('note\.connector\.officialStart'\)/);
  assert.match(notes, /loopCall\('session', \{\s*op: 'start', preset: 'learning'/);
  assert.match(notes, /studyAreaBringSession\(ctx, sessionId\)/);
  assert.match(notes, /Promise\.race\(\[/, '等待会话出现要有上限，不能卡在「正在开启会话…」');
  assert.match(notes, /studyAreaOpenSession\(ctx, sessionId\)/, '等不到列表刷新时按 id 直接打开会话');
  assert.match(notes, /note\.connector\.officialStarted/, '切不过去时要提示会话已创建');
  assert.match(notes, /officialNoSession/);
  assert.match(notes, /data-official-provider/);
  assert.match(css, /\.loop-connector-official\b/);
  assert.match(css, /\.loop-connector-provider\.is-online\b/);
  for (const key of ['officialReady', 'officialNeedAuth', 'officialCardTitle', 'officialLead', 'officialQuery',
    'officialQueryPh', 'officialHint', 'officialStart', 'officialStarting', 'officialManage', 'officialErrNotConnected', 'officialErr',
    'officialNoSession', 'officialStarted']) {
    assert.equal(typeof LOOP_ZH['note.connector.' + key], 'string', 'zh 缺少 note.connector.' + key);
    assert.equal(typeof LOOP_EN['note.connector.' + key], 'string', 'en 缺少 note.connector.' + key);
  }
  assert.doesNotMatch(LOOP_ZH['note.connector.lead'], /不会自动导入笔记/, '旧文案已更新为可经助手导入');
});
