import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LoopStore, LoopError } from '../../lib/loop/store.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';
import { applyProfilePatch, daysUntilExam, parseProfile, profileView, PROFILE_LIMITS } from '../../lib/loop/profile.ts';
import { loopToolDefinitions, registerLoopTools } from '../../lib/loop/tools.ts';
import { readNotesStore } from '../../lib/notes/store.ts';

const T0 = '2026-12-15T07:00:00.000Z';
const op = () => randomUUID();

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-profile-'));
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: n1\n    title: 矩阵乘法\n    status: 已学完\n');
  const quiz = {
    '矩阵乘法的维度': [{ kind: '客观题', q: 'A 为 2×3，B 为 3×4，AB 的维度？', opts: ['2×3', '2×4', '3×3', '3×4'], ans: 1, why: '内维同为 3，外维为 2×4。' }],
    '特征值与特征向量': [{ kind: '客观题', q: '2×2 矩阵最多有几个特征值（计重数）？', opts: ['0', '1', '2', '4'], ans: 2, why: '特征多项式次数为 2。' }],
  };
  await fs.writeFile(path.join(subject, 'lessons', '01-n1.quiz.json'), JSON.stringify(quiz));
  const clock = { now: new Date(T0) };
  const store = new LoopStore({ workspace: dir, now: () => new Date(clock.now), id: randomUUID });
  const snapshot = await store.snapshot();
  const orig = snapshot.originals[0];
  await store.answer({ operationId: op(), itemId: orig.id, itemVersion: orig.fingerprint, choice: orig.correctIndex, confidence: 'sure', sessionId: 's1' });
  const overview = await store.overview('UTC');
  const skill = overview.weakSkills.find(s => s.evidenceCount > 0);
  const untouched = overview.weakSkills.find(s => s.evidenceCount === 0);
  return { dir, store, skill, untouched, orig, clock };
}

async function withWorkspace(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(home); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('profile: a fresh workspace has an empty, unconfigured profile exposed on the overview', async () => {
  const f = await fixture();
  const p = await f.store.profileView('UTC');
  assert.equal(p.configured, false);
  assert.equal(p.goal, '');
  assert.equal(p.examDate, '');
  assert.equal(p.explanationStyle, '');
  assert.equal(p.daysToExam, null);
  assert.deepEqual(p.traps, []);
  assert.deepEqual(p.warnings, []);
  const ov = await f.store.overview('UTC');
  assert.deepEqual(ov.profile.traps, []);
  assert.equal(ov.profile.configured, false);
  assert.equal(await fs.access(path.join(f.dir, '.deepstudy', 'profile.json')).then(() => true, () => false), false, 'reading never creates a file');
});

test('profile: goals, exam date with timezone-correct countdown, and explanation style persist and clear', async () => {
  const f = await fixture();
  let v = await f.store.updateProfile({ goal: '  期末把线性代数真正学懂  ', examDate: '2026-12-20', explanationStyle: '先给结论，再用类比解释，最后自测' }, { source: 'learner', timezone: 'Asia/Shanghai' });
  assert.equal(v.configured, true);
  assert.equal(v.goal, '期末把线性代数真正学懂');
  assert.equal(v.explanationStyle, '先给结论，再用类比解释，最后自测');
  assert.equal(v.daysToExam, 5, '2026-12-15 15:00 Shanghai → 12-20 is 5 days away');
  // Same instant, different learner zones: it is still 12-15 in UTC → same countdown, but crossing local midnight differs.
  assert.equal((await f.store.profileView('UTC')).daysToExam, 5);
  f.clock.now = new Date('2026-12-15T17:00:00.000Z');
  assert.equal(daysUntilExam('2026-12-20', f.clock.now, 'Asia/Shanghai'), 4, 'already 12-16 in Shanghai');
  assert.equal(daysUntilExam('2026-12-20', f.clock.now, 'UTC'), 5);
  // A fresh store instance reads the persisted file.
  const again = new LoopStore({ workspace: f.dir, now: () => new Date(T0), id: randomUUID });
  const reread = await again.profileView('UTC');
  assert.equal(reread.goal, '期末把线性代数真正学懂');
  assert.equal(reread.examDate, '2026-12-20');
  assert.equal(reread.updatedAt, new Date(T0).toISOString());
  // Clearing keeps the rest intact.
  v = await f.store.updateProfile({ examDate: '', goal: '' }, { source: 'learner', timezone: 'UTC' });
  assert.equal(v.goal, '');
  assert.equal(v.examDate, '');
  assert.equal(v.explanationStyle, '先给结论，再用类比解释，最后自测');
  assert.equal(v.daysToExam, null);
});

test('profile: invalid input is rejected with a clear error and never overwrites the stored profile', async () => {
  const f = await fixture();
  await f.store.updateProfile({ goal: '保持原样' }, { source: 'learner', timezone: 'UTC' });
  const bad = [
    [{ examDate: '2026-02-30' }, 'invalid-exam-date'],
    [{ examDate: '26-12-20' }, 'invalid-exam-date'],
    [{ goal: '字'.repeat(PROFILE_LIMITS.goal + 1) }, 'invalid-goal'],
    [{ goal: 123 }, 'invalid-goal'],
    [{ explanationStyle: '字'.repeat(PROFILE_LIMITS.explanationStyle + 1) }, 'invalid-style'],
    [{ addTrap: { text: ' ' } }, 'invalid-trap'],
    [{ addTrap: '不是对象' }, 'invalid-trap'],
    [{ addTrap: { text: '字'.repeat(PROFILE_LIMITS.trapText + 1) } }, 'invalid-trap'],
    [{ trapId: 'trap-doesnotexist', trapAction: 'resolve' }, 'unknown-trap'],
    [{ trapId: 'x', trapAction: 'explode' }, 'invalid-trap-action'],
  ];
  for (const [patch, code] of bad) {
    await assert.rejects(() => f.store.updateProfile(patch, { source: 'learner', timezone: 'UTC' }), (e) => e instanceof LoopError && e.status === 400 && e.code === code);
  }
  await assert.rejects(() => f.store.updateProfile(null, { source: 'learner', timezone: 'UTC' }), (e) => e instanceof LoopError && e.code === 'invalid-profile');
  const still = await f.store.profileView('UTC');
  assert.equal(still.goal, '保持原样');
  assert.deepEqual(still.traps, []);
});

test('profile: traps can be added, deduped, resolved, reopened, removed and are capped per spec', async () => {
  const f = await fixture();
  const first = await f.store.updateProfile({ addTrap: { text: '我总分不清进程和线程的地址空间', skillId: f.skill.skillId } }, { source: 'learner', timezone: 'UTC' });
  assert.equal(first.traps.length, 1);
  assert.equal(first.activeTrapCount, 1);
  assert.equal(first.traps[0].source, 'learner');
  assert.match(first.traps[0].id, /^trap-[0-9a-f]{8}$/);
  assert.equal(first.traps[0].skillId, f.skill.skillId);
  // Dedupe normalizes whitespace and case; nothing is written twice.
  const dup = await f.store.updateProfile({ addTrap: { text: '  我总分不清进程和线程的地址空间 ' } }, { source: 'assistant', timezone: 'UTC' });
  assert.equal(dup.traps.length, 1);
  assert.equal(dup.traps[0].source, 'learner');
  // An empty patch is a no-op, not a rewrite.
  const before = await fs.readFile(path.join(f.dir, '.deepstudy', 'profile.json'), 'utf8');
  f.clock.now = new Date('2026-12-16T07:00:00.000Z');
  const noop = await f.store.updateProfile({}, { source: 'learner', timezone: 'UTC' });
  assert.equal(noop.updatedAt, first.updatedAt);
  assert.equal(await fs.readFile(path.join(f.dir, '.deepstudy', 'profile.json'), 'utf8'), before);
  const id = first.traps[0].id;
  const resolved = await f.store.updateProfile({ trapId: id, trapAction: 'resolve' }, { source: 'learner', timezone: 'UTC' });
  assert.equal(resolved.traps[0].status, 'resolved');
  assert.equal(resolved.traps[0].resolvedBy, 'learner');
  assert.equal(resolved.traps[0].resolvedAt, '2026-12-16T07:00:00.000Z');
  assert.equal(resolved.activeTrapCount, 0);
  const reopened = await f.store.updateProfile({ resolveTrapId: undefined, trapId: id, trapAction: 'reopen' }, { source: 'learner', timezone: 'UTC' });
  assert.equal(reopened.traps[0].status, 'active');
  assert.equal(reopened.traps[0].resolvedAt, undefined);
  // Active cap: 12; the 13th is refused until one is removed.
  for (let i = 0; i < PROFILE_LIMITS.activeTraps - 1; i += 1) await f.store.updateProfile({ addTrap: { text: `卡点编号 ${i}` } }, { source: 'learner', timezone: 'UTC' });
  let full = await f.store.profileView('UTC');
  assert.equal(full.activeTrapCount, PROFILE_LIMITS.activeTraps);
  await assert.rejects(() => f.store.updateProfile({ addTrap: { text: '第十三条' } }, { source: 'learner', timezone: 'UTC' }), (e) => e instanceof LoopError && e.code === 'too-many-traps');
  const removed = await f.store.updateProfile({ trapId: first.traps[0].id, trapAction: 'remove' }, { source: 'learner', timezone: 'UTC' });
  assert.equal(removed.traps.length, PROFILE_LIMITS.activeTraps - 1);
  assert.equal(removed.traps.some(t => t.id === first.traps[0].id), false);
  full = await f.store.updateProfile({ addTrap: { text: '第十三条' } }, { source: 'assistant', timezone: 'UTC' });
  assert.equal(full.activeTrapCount, PROFILE_LIMITS.activeTraps);
  assert.equal(full.traps.find(t => t.text === '第十三条').source, 'assistant');
});

test('profile: pure parser tolerates missing/corrupt files and a corrupt file is backed up before being replaced', async () => {
  const f = await fixture();
  const file = path.join(f.dir, '.deepstudy', 'profile.json');
  await fs.writeFile(file, '{ not json');
  const v = await f.store.profileView('UTC');
  assert.equal(v.configured, false);
  assert.equal(v.warnings.length, 1);
  assert.match(v.warnings[0], /画像/);
  const fixed = await f.store.updateProfile({ goal: '重新开始' }, { source: 'learner', timezone: 'UTC' });
  assert.equal(fixed.goal, '重新开始');
  assert.deepEqual(fixed.warnings, []);
  const entries = await fs.readdir(path.join(f.dir, '.deepstudy'));
  const backups = entries.filter(n => n.startsWith('profile.corrupt-') && n.endsWith('.json'));
  assert.equal(backups.length, 1, 'the unreadable file is preserved as a dated backup');
  assert.equal(await fs.readFile(path.join(f.dir, '.deepstudy', backups[0]), 'utf8'), '{ not json');
  // Wrong shapes parse to an empty profile; unknown versions are flagged corrupt.
  assert.equal(parseProfile({ version: 2 }).corrupt, true);
  assert.equal(parseProfile('nope').corrupt, true);
  const partial = parseProfile({ version: 1, goal: 'g', traps: [{ id: 'bad id', text: 'x' }, { id: 'trap-abcd1234', text: '有效', status: 'weird', source: 'weird' }] });
  assert.equal(partial.corrupt, false);
  assert.equal(partial.profile.traps.length, 1);
  assert.equal(partial.profile.traps[0].status, 'active');
  assert.equal(partial.profile.traps[0].source, 'learner');
  // Pure patch helper never mutates the input.
  const frozen = Object.freeze({ version: 1, goal: 'a', examDate: '', explanationStyle: '', traps: [], updatedAt: '' });
  const out = applyProfilePatch(frozen, { goal: 'b' }, { source: 'learner', now: T0, tz: 'UTC' });
  assert.equal(out.ok, true);
  assert.equal(frozen.goal, 'a');
  assert.equal(out.profile.goal, 'b');
});

test('profile: the route updates with source=learner; deepstudy tools read it and write with source=assistant', async () => {
  const f = await fixture();
  await withWorkspace(f.dir, async () => {
    const res = await handleLoopRoute('profile', post('profile', { goal: '弄懂特征值', examDate: '2027-01-10', timezone: 'Asia/Shanghai' }));
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.data.goal, '弄懂特征值');
    assert.equal(body.data.traps.length, 0);
    const registered = [];
    registerLoopTools({ tools: { register: (d) => { registered.push(d); return () => {}; } }, effect: (mount) => mount() });
    const read = registered.find(d => d.name === 'deepstudy_profile_read');
    const update = registered.find(d => d.name === 'deepstudy_profile_update');
    const seen = await read.execute({ timezone: 'UTC' });
    assert.equal(seen.ok, true);
    assert.equal(seen.goal, '弄懂特征值');
    const added = await update.execute({ addTrap: { text: '总把特征值和行列式搞混', skillId: f.skill.skillId }, timezone: 'UTC' });
    assert.equal(added.ok, true);
    assert.equal(added.traps.length, 1);
    assert.equal(added.traps[0].source, 'assistant');
    assert.equal(added.traps[0].skillId, f.skill.skillId);
    assert.equal(added.traps[0].skillTitle, f.skill.title, 'skill reference is enriched from the real overview');
    const resolved = await update.execute({ trapId: added.traps[0].id, trapAction: 'resolve', timezone: 'UTC' });
    assert.equal(resolved.traps[0].status, 'resolved');
    assert.equal(resolved.traps[0].resolvedBy, 'assistant');
    // Setting a goal without touching traps keeps them.
    const goalOnly = await update.execute({ goal: '二刷错题', timezone: 'UTC' });
    assert.equal(goalOnly.goal, '二刷错题');
    assert.equal(goalOnly.traps.length, 1);
    const mismatch = await update.execute({ trapId: 'trap-missing', trapAction: 'remove' });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'unknown-trap');
    const bad = await update.execute({ examDate: '明年' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'invalid-exam-date');
    // Declaration sanity for the new tools.
    for (const name of ['deepstudy_profile_read', 'deepstudy_profile_update']) {
      const def = loopToolDefinitions().find(d => d.name === name);
      assert.ok(def, name);
      assert.equal(def.output.schema.type, 'object');
      assert.equal(typeof def.output.render, 'function');
    }
  });
});

test('notes: extracting a weak skill writes one traceable, idempotent note into the shared notes store', async () => {
  const f = await fixture();
  const notesHome = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-notes-home-'));
  try {
    await withWorkspace(f.dir, async () => {
    const services = { notesHome, workspace: f.dir };
    const res = await handleLoopRoute('note', post('note', { skillId: f.skill.skillId, timezone: 'UTC' }), services);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.data.created, true);
    assert.equal(body.data.already, false);
    assert.match(body.data.noteId, /^loop-[0-9a-f]{12}$/);
    const snap = readNotesStore({ home: notesHome });
    assert.equal(snap.ok, true);
    const note = snap.value.resources[body.data.noteId];
    assert.ok(note, 'note exists in the canonical notes store');
    assert.equal(note.type, 'note');
    assert.equal(note.title, `错题回访 · ${f.skill.title}`);
    assert.equal(note.trashed, undefined);
    assert.match(note.markdown, /# 错题回访 · 矩阵乘法的维度/);
    assert.ok(note.markdown.includes(f.orig.question), 'the original question is quoted');
    assert.match(note.markdown, /\*\*正确答案\*\*：B\. /);
    assert.match(note.markdown, /## 回访记录/);
    assert.match(note.markdown, /\| 答对 \|/);
    assert.match(note.markdown, /## 来源/);
    assert.ok(note.markdown.includes(f.skill.skillId));
    assert.ok(note.markdown.includes(f.skill.sourceQuestionIds[0]));
    assert.ok(note.markdown.includes(f.skill.nodeTitle));
    assert.match(note.markdown, /## 我写下的/);
    assert.equal(Array.isArray(note.associations), true);
    assert.equal(note.associations[0].workspace, f.dir);
    assert.equal(note.associations[0].subject, f.skill.subject);
    assert.equal(note.associations[0].title, f.skill.nodeTitle);
    assert.equal(typeof snap.value.resourceVersions[body.data.noteId], 'string');
    // Second click: same note, same version, same body — no duplicate resource.
    const again = await (await handleLoopRoute('note', post('note', { skillId: f.skill.skillId, timezone: 'UTC' }), services)).json();
    assert.equal(again.ok, true);
    assert.equal(again.data.noteId, body.data.noteId);
    assert.equal(again.data.already, true);
    assert.equal(again.data.created, false);
    const snap2 = readNotesStore({ home: notesHome });
    assert.equal(Object.values(snap2.value.resources).filter(r => r.type === 'note').length, 1);
    assert.equal(snap2.value.resourceVersions[body.data.noteId], snap.value.resourceVersions[body.data.noteId], 'idempotent repeat does not rewrite the note');
    assert.equal(snap2.value.resources[body.data.noteId].markdown, note.markdown);
    // A skill with no evidence at all cannot be excerpted.
    assert.ok(f.untouched, 'fixture has a learned skill without answers');
    const empty = await handleLoopRoute('note', post('note', { skillId: f.untouched.skillId, timezone: 'UTC' }), services);
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).error.code, 'note-needs-evidence');
    // Unknown skill.
    const unknown = await handleLoopRoute('note', post('note', { skillId: 'nope' }), services);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error.code, 'unknown-skill');
    // No notes home configured.
    const noHome = await handleLoopRoute('note', post('note', { skillId: f.skill.skillId }), { workspace: f.dir });
    assert.equal(noHome.status, 503);
    assert.equal((await noHome.json()).error.code, 'notes-unavailable');
    // Trashing then re-extracting restores the same note.
    const trashed = { ...snap2.value.resources[body.data.noteId], trashed: true };
    const { writeNotesResource } = await import('../../lib/notes/store.ts');
    const t = writeNotesResource({ home: notesHome, resource: trashed, expectedVersion: snap2.value.resourceVersions[body.data.noteId] });
    assert.equal(t.ok, true, JSON.stringify(t));
    const restored = await (await handleLoopRoute('note', post('note', { skillId: f.skill.skillId, timezone: 'UTC' }), services)).json();
    assert.equal(restored.ok, true);
    assert.equal(restored.data.noteId, body.data.noteId);
    assert.equal(restored.data.restored, true);
    assert.equal(restored.data.created, false);
    const snap3 = readNotesStore({ home: notesHome });
    assert.equal(snap3.value.resources[body.data.noteId].trashed, undefined, 'restored note is out of the trash');
    assert.equal(snap3.value.resources[body.data.noteId].markdown, note.markdown);
    });
  } finally {
    await fs.rm(notesHome, { recursive: true, force: true });
  }
});

test('notes: extraction leaves answer evidence, schedule and mastery untouched', async () => {
  const f = await fixture();
  const notesHome = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-notes-home-'));
  try {
    await withWorkspace(f.dir, async () => {
    const before = await f.store.session('due', 10);
    const ovBefore = await f.store.overview('UTC');
    const res = await handleLoopRoute('note', post('note', { skillId: f.skill.skillId, timezone: 'UTC' }), { notesHome, workspace: f.dir });
    assert.equal((await res.json()).ok, true);
    const after = await f.store.session('due', 10);
    const ovAfter = await f.store.overview('UTC');
    assert.equal(after.items.length, before.items.length);
    assert.deepEqual(ovAfter.weakSkills.map(s => [s.skillId, s.R, s.evidenceCount]), ovBefore.weakSkills.map(s => [s.skillId, s.R, s.evidenceCount]));
    assert.equal(ovAfter.forecast.week, ovBefore.forecast.week);
    assert.equal(ovAfter.activity.total || ovAfter.activity.count || JSON.stringify(ovAfter.activity), ovBefore.activity.total || ovBefore.activity.count || JSON.stringify(ovBefore.activity));
    assert.equal(ovAfter.revision, ovBefore.revision, 'no learning events are appended by an excerpt');
    });
  } finally {
    await fs.rm(notesHome, { recursive: true, force: true });
  }
});
