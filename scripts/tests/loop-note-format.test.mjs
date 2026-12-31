import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readNotesStore, writeNotesResource, parseNoteFile } from '../../lib/notes/store.ts';

const MARKER = '{"format":"deepstudy-notes","version":2}';
const NOTE = '---\ndeepstudy_notes: {"id":"note-01","type":"note","title":"笔记"}\n---\n## 我的理解\n正文。\n';

async function notesHome() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-notes-format-'));
  const root = path.join(home, 'deepstudy-notes');
  await fs.mkdir(path.join(root, 'resources'), { recursive: true });
  await fs.writeFile(path.join(root, '_format.json'), MARKER);
  await fs.writeFile(path.join(root, 'resources', 'r-note-01.md'), NOTE);
  return { home, root };
}

test('notes: 数据域可读，标题/正文/版本正确', async () => {
  const { home } = await notesHome();
  try {
    const snap = readNotesStore({ home });
    assert.equal(snap.ok, true, snap.message);
    const note = snap.value.resources['note-01'];
    assert.ok(note);
    assert.equal(note.type, 'note');
    assert.equal(note.title, '笔记');
    assert.equal(note.markdown, '## 我的理解\n正文。\n');
    assert.match(snap.value.resourceVersions['note-01'], /^[0-9a-f]{64}$/);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('notes: 保存后可再读，格式标记与元信息头保持不变', async () => {
  const { home, root } = await notesHome();
  try {
    const snap = readNotesStore({ home });
    assert.equal(snap.ok, true, snap.message);
    const saved = writeNotesResource({
      home,
      resource: { ...snap.value.resources['note-01'], title: '改过的笔记' },
      expectedVersion: snap.value.resourceVersions['note-01'],
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(JSON.parse(await fs.readFile(path.join(root, '_format.json'), 'utf8')).format, 'deepstudy-notes');
    const raw = await fs.readFile(path.join(root, 'resources', 'r-note-01.md'), 'utf8');
    assert.match(raw, /^---\ndeepstudy_notes: /);
    const reread = readNotesStore({ home });
    assert.equal(reread.ok, true, reread.message);
    assert.equal(reread.value.resources['note-01'].title, '改过的笔记');
    assert.equal(reread.value.resources['note-01'].markdown, '## 我的理解\n正文。\n');
    assert.equal(reread.value.resourceVersions['note-01'], saved.value.version);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('notes: parseNoteFile 只认新元信息头，拒绝缺头、旧头与坏 JSON', () => {
  const parsed = parseNoteFile(NOTE);
  assert.equal(parsed.meta.id, 'note-01');
  assert.equal(parsed.markdown, '## 我的理解\n正文。\n');
  assert.throws(() => parseNoteFile('---\nfoo: {"id":"x"}\n---\n正文'));
  assert.throws(() => parseNoteFile('---\nlegacy_notes: {"id":"x"}\n---\n正文'));
  assert.throws(() => parseNoteFile('---\ndeepstudy_notes: {oops}\n---\n正文'));
});

test('notes: 未知 format / 损坏 marker / 坏头都拒绝，不覆盖用户数据', async () => {
  const homes = [];
  try {
    for (const marker of ['{"format":"unknown-notes","version":2}', '{"format":"deepstudy-notes","version":9}', '{broken']) {
      const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-notes-bad-'));
      homes.push(home);
      const root = path.join(home, 'deepstudy-notes');
      await fs.mkdir(path.join(root, 'resources'), { recursive: true });
      await fs.writeFile(path.join(root, '_format.json'), marker);
      await fs.writeFile(path.join(root, 'resources', 'r-note-01.md'), NOTE);
      const snap = readNotesStore({ home });
      assert.equal(snap.ok, false, marker);
      assert.equal(snap.status, 503, marker);
      assert.equal(snap.code, 'file-shape-unknown', marker);
    }
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-notes-bad-'));
    homes.push(home);
    const root = path.join(home, 'deepstudy-notes');
    await fs.mkdir(path.join(root, 'resources'), { recursive: true });
    await fs.writeFile(path.join(root, '_format.json'), MARKER);
    await fs.writeFile(path.join(root, 'resources', 'r-note-01.md'), '---\nwrong_key: {"id":"note-01","type":"note"}\n---\n正文');
    const snap = readNotesStore({ home });
    assert.equal(snap.ok, false);
    assert.equal(snap.status, 503);
  } finally {
    await Promise.all(homes.map(home => fs.rm(home, { recursive: true, force: true })));
  }
});
