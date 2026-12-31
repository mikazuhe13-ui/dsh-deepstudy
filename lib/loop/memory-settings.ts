/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 记忆设置（读 / 写共享记忆 MEMORY.yaml）

   记忆页原来只读：能看见「收藏多少、安排多少」，但看不见也改不了真正会进答疑上下文
   的那份 `.learning/MEMORY.yaml`。这里补上「看得见、改得动、迁得走」：

   - read：把四节（我是谁 / 教学偏好 / 学习习惯 / 积累）的正文和条目交给界面，
     并标出哪三节会注入答疑开场、哪一节（积累）永远不进注入；
   - save：只替换指定节的正文，标题行、节名顺序、节间注释原样保留——
     按分节改，不做整篇重写（与模板里的使用说明一致）；
   - migrate：旧格式 `.learning/MEMORY.md` 走 `lib/memory-migrate.ts` 一次性迁移，
     旧文件改名留底，不覆盖新文件。

   写盘前一定先回读校验：写完的文本要还能被 `readMemoryFile` 判读成同样的四节，
   否则不落盘。宁可报错，也不要写出一份「人看着在、读不出来」的记忆。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { atomicPublishSync } from '../atomic-write.ts';
import { ACCUMULATION_SECTION, MEMORY_FILE, MEMORY_SECTIONS, PROFILE_SECTIONS, readMemoryFile } from '../core/memory.ts';
import { readSharedMemory } from '../memory-file.ts';
import { migrateMemoryWorkspace } from '../memory-migrate.ts';
import { routeError } from '../route-envelope.ts';
import { distillSession, listLearningSessions } from './memory-distill.ts';
import { clearMemoryHistory, listMemoryHistory, readMemoryRevision, recordMemorySnapshot } from './memory-history.ts';
import { applyLifecycleAction, listLifecycle, upsertCandidate } from './memory-lifecycle.ts';
import { assertContextBudget, contextCatalog, readContextSettings, saveContextSettings, selectMemoryContext } from './memory-context.ts';
import { readStrategySettings, saveStrategySettings, teachingStrategy } from './adaptive-teaching.ts';
import { clearProfileCache, learningProfile } from './learning-profile.ts';
import { suggestFromSession } from './memory-suggest.ts';
import { LoopError } from './store.ts';

export interface MemorySectionPayload {
  heading: string;
  /** 标题行下面的正文（原样，供编辑）；文件里没有这一节时是空串。 */
  body: string;
  entries: Array<{ key: string; content: string }>;
  /** 这一节会进答疑开场注入（画像三节）；`积累` 永远不会。 */
  injectable: boolean;
}

export interface MemorySettingsView {
  /** 文件内容的 SHA-256 前 16 位：保存时带上它做乐观并发（文件不在时是空串的哈希）。 */
  revision: string;
  /** 相对学习区的路径，界面上照实显示。 */
  file: string;
  present: boolean;
  /** 真读到的是旧格式 MEMORY.md（还没迁移）。 */
  legacy: boolean;
  unreadable: boolean;
  warnings: string[];
  missing: string[];
  unknown: string[];
  empty: boolean;
  /** 画像三节的投影：答疑开张注入的就是这一段。 */
  injectable: string;
  updatedAt: string;
  sections: MemorySectionPayload[];
}

const HEADING_LINE_RE = /^([^\s#][^:]*?)[ \t]*:(?:[ \t].*)?$/;

function unquoteName(text: string): string {
  const quoted = /^(['"])([\s\S]*)\1$/.exec(text);
  return (quoted ? quoted[2] : text).trim();
}

function isBlankOrComment(line: string): boolean {
  return /^[ \t]*(?:#.*)?$/.test(line);
}

const splitLines = (text: string): string[] => text.split(/\r?\n/);

/** 文件不存在时的骨架：四节齐全，积累只留一行注释（非内容）。 */
function skeleton(): string {
  return [
    '# 学习者记忆 —— 跨科目、跨会话的共享记忆。',
    '# 每节按「键:」或「- 一条」写在对应标题下面；按分节增补，不做整篇重写。',
    '',
    '我是谁:',
    '  现有技能: []',
    '',
    '教学偏好:',
    '  有效的讲法: []',
    '',
    '学习习惯:',
    '  可投入时间: []',
    '',
    `# ${ACCUMULATION_SECTION} —— 换一门课还成立的做法与事实；这一节不进任何注入。`,
    `${ACCUMULATION_SECTION}: {}`,
    '',
  ].join('\n');
}

/** 一节正文 = 节原文去掉标题行。 */
function bodyOf(sectionText: string): string {
  const lines = splitLines(sectionText);
  return lines.slice(1).join('\n').trimEnd();
}

function updatedAtOf(file: string, present: boolean): string {
  if (!present) return '';
  try {
    return fs.statSync(file).mtime.toISOString();
  } catch {
    return '';
  }
}

/* ── 并发控制 ──────────────────────────────────────────────────────────── */

const MEMORY_LOCK_FILE = '.MEMORY.lock';
const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 3_000;

/** 内容版本：只取 SHA-256 前 16 位，够区分文件内容，也不至于把整份记忆塞进请求。 */
export function revisionOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 跨进程写锁：`<workspace>/.learning/.MEMORY.lock` 用 O_EXCL 建。
 * 进程崩掉会留下锁文件——超过 15 秒没动就按陈旧锁删掉，别把记忆永久锁死。
 */
async function acquireMemoryLock(workspace: string): Promise<() => void> {
  const file = path.join(workspace, '.learning', MEMORY_LOCK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
      fs.closeSync(fd);
      return () => { try { fs.unlinkSync(file); } catch { /* 锁已经不在了 */ } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(file);
          continue;
        }
      } catch { /* 锁刚好被释放：下一轮直接抢 */ }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new LoopError(409, 'memory-busy', '记忆正在被另一个窗口写入，稍后重试。');
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }
}

/** 磁盘上某一节的正文；文件里没有这一节就是 null。 */
function sectionBodyOnDisk(text: string, heading: string): string | null {
  const found = readMemoryFile('shared', text).sections.find(section => section.heading === heading);
  return found ? bodyOf(found.text) : null;
}

export interface SaveMemoryOutcome {
  memory?: MemorySettingsView;
  /** 同一节在别的窗口改过：不回写，把磁盘版本交回去让用户看差异。 */
  conflict?: { conflicts: string[]; memory: MemorySettingsView };
}

export function readMemorySettings(workspace: string): MemorySettingsView {
  const shared = readSharedMemory(workspace, { warn: false });
  const sections = MEMORY_SECTIONS.shared.map(heading => {
    const found = shared.view.sections.find(section => section.heading === heading);
    return {
      heading,
      body: found ? bodyOf(found.text) : '',
      entries: found ? found.entries.map(entry => ({ key: entry.key, content: entry.content })) : [],
      injectable: (PROFILE_SECTIONS as readonly string[]).includes(heading),
    };
  });
  return {
    revision: revisionOf(shared.text ?? ''),
    file: path.join('.learning', MEMORY_FILE).replace(/\\/g, '/'),
    present: shared.present,
    legacy: shared.legacy,
    unreadable: shared.unreadable,
    warnings: shared.warnings,
    missing: shared.view.missing.slice(),
    unknown: shared.view.unknown.slice(),
    empty: shared.view.empty,
    injectable: shared.view.injectable,
    updatedAt: updatedAtOf(shared.file, shared.present),
    sections,
  };
}

/** 正文行归一：去行尾空白、去首尾空行；顶格写的行补两个空格，避免顶出新的节。 */
function normalizeBody(body: string): string[] {
  const lines = splitLines(body).map(line => line.replace(/[ \t]+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map(line => (line.trim() && !/^[ \t]/.test(line) ? `  ${line}` : line));
}

function headingIndexOf(lines: string[], heading: string): number {
  return lines.findIndex(line => {
    if (/^[ \t]/.test(line)) return false;
    const match = HEADING_LINE_RE.exec(line);
    return match !== null && unquoteName(match[1] ?? '') === heading;
  });
}

/**
 * 按节替换正文：只动这些节的正文，标题与节间注释（属于下一节的说明书）原样保留。
 * 文件里缺这一节就补在末尾，不重排已有的节。
 */
export function applySectionBodies(text: string, updates: Array<{ heading: string; body: string }>): string {
  const lines = splitLines(text);
  for (const update of updates) {
    const heading = headingIndexOf(lines, update.heading);
    const bodyLines = normalizeBody(update.body);
    if (heading < 0) {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push('', `${update.heading}:`, ...bodyLines);
      continue;
    }
    let end = lines.length;
    for (let index = heading + 1; index < lines.length; index += 1) {
      if (/^[^\s#]/.test(lines[index] ?? '') && HEADING_LINE_RE.test(lines[index] ?? '')) {
        end = index;
        break;
      }
    }
    // 下一节标题上方的空行/注释块属于下一节，别跟着本节正文一起换掉。
    let cut = end;
    while (cut > heading + 1 && isBlankOrComment(lines[cut - 1] ?? '')) cut -= 1;
    lines.splice(heading + 1, cut - (heading + 1), ...bodyLines);
  }
  let next = lines.join('\n');
  while (next.endsWith('\n\n')) next = next.slice(0, -1);
  if (!next.endsWith('\n')) next += '\n';
  return next;
}

/** 写完回读：原来有哪些节，写完还得有哪些（缺一节 = 这份记忆读起来就少一块画像）。 */
function assertSectionsIntact(text: string, before: string[]): void {
  const view = readMemoryFile('shared', text);
  const missing = before.filter(heading => !view.sections.some(section => section.heading === heading));
  if (missing.length) {
    throw new LoopError(422, 'memory-invalid', `保存后会缺这几节：${missing.join('、')}。`);
  }
}

/**
 * 保存：只替换提交的节；同一节在别处改过就回冲突，不静默覆盖。
 *
 * 乐观并发口径：
 * - 客户端带 `baseRevision`（读到时文件内容的哈希）与每节的 `originalBody`（读到时这一节的正文）；
 * - 磁盘版本不同时，逐节判断——提交的节在磁盘上**还是原来那份**就能安全合并，
 *   被别处改过的节进 `conflicts`，整次保存回 409，让用户先看差异；
 * - 不带 `baseRevision` 的调用（Agent / 脚本直写）不做版本比对，但仍然走写锁与结构校验。
 */
export async function saveMemorySettings(workspace: string, body: any): Promise<SaveMemoryOutcome> {
  const input = Array.isArray(body?.sections) ? body.sections : [];
  if (!input.length) throw new LoopError(400, 'memory-empty', '没有要保存的记忆内容。');
  const updates: Array<{ heading: string; body: string; originalBody: string | null }> = [];
  for (const item of input) {
    const heading = typeof item?.heading === 'string' ? item.heading.trim() : '';
    if (!MEMORY_SECTIONS.shared.includes(heading)) {
      throw new LoopError(422, 'memory-section', `记忆里没有「${heading || '(空节名)'}」这一节。`);
    }
    if (updates.some(update => update.heading === heading)) {
      throw new LoopError(422, 'memory-section', `「${heading}」这一节重复提交了。`);
    }
    if (typeof item?.body !== 'string') {
      throw new LoopError(422, 'memory-body', `「${heading}」的正文必须是文本。`);
    }
    if (item.body.length > 20000) throw new LoopError(413, 'memory-too-large', `「${heading}」这一节太长了（上限 20000 字）。`);
    updates.push({ heading, body: item.body, originalBody: typeof item?.originalBody === 'string' ? item.originalBody : null });
  }
  const baseRevision = typeof body?.baseRevision === 'string' ? body.baseRevision.trim() : '';

  const release = await acquireMemoryLock(workspace);
  try {
    const shared = readSharedMemory(workspace, { warn: false });
    if (shared.legacy) {
      throw new LoopError(409, 'memory-legacy', '共享记忆还是旧格式 MEMORY.md：先点「迁移成 MEMORY.yaml」，迁移完再编辑。');
    }
    const diskText = shared.text ?? '';
    if (baseRevision && baseRevision !== revisionOf(diskText)) {
      const conflicts = updates
        .filter(update => update.originalBody === null || sectionBodyOnDisk(diskText, update.heading) !== update.originalBody)
        .map(update => update.heading);
      if (conflicts.length) return { conflict: { conflicts, memory: readMemorySettings(workspace) } };
    }

    const current = shared.text ?? skeleton();
    const before = readMemoryFile('shared', current).sections.map(section => section.heading);
    const next = applySectionBodies(current, updates.map(update => ({ heading: update.heading, body: update.body })));
    assertSectionsIntact(next, before);
    if (next === current) return { memory: readMemorySettings(workspace) };

    const file = path.join(workspace, '.learning', MEMORY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 先留旧内容，再原子写：写到一半崩了，历史里还有上一版。
    recordMemorySnapshot({
      workspace,
      before: diskText,
      after: next,
      source: body?.source === 'agent' ? 'agent' : 'user',
      changedSections: updates.map(update => update.heading),
      reason: typeof body?.reason === 'string' ? body.reason : '',
    });
    atomicPublishSync(file, next);
    return { memory: readMemorySettings(workspace) };
  } finally {
    release();
  }
}

export interface RestoreMemoryOutcome {
  memory?: MemorySettingsView;
  /** 当前记忆在别处改过：不回写，把最新的磁盘版本交回去让用户先看差异。 */
  conflict?: { memory: MemorySettingsView };
}

/**
 * 恢复历史版本：先把当前内容留成一条 `restore` 快照，再写回旧内容——恢复错了还能再恢复回来。
 * 必须带 `baseRevision`（界面读到的当前版本）：拿旧版本直接恢复会把别的窗口刚写的内容盖掉，
 * 这种时候回 409，让用户在看过差异之后再决定。
 */
export async function restoreMemoryRevision(workspace: string, id: unknown, baseRevision: string): Promise<RestoreMemoryOutcome> {
  const found = readMemoryRevision(workspace, id);
  if (!found) throw new LoopError(404, 'memory-history', '找不到这个历史版本。');
  const parsed = readMemoryFile('shared', found.content);
  if (!parsed.sections.length) throw new LoopError(422, 'memory-history', '这个历史版本读不出分节，不能恢复。');
  if (!baseRevision) throw new LoopError(400, 'memory-revision', '恢复历史需要带上当前记忆的版本号：先刷新记忆再恢复。');
  const release = await acquireMemoryLock(workspace);
  try {
    const shared = readSharedMemory(workspace, { warn: false });
    if (shared.legacy) throw new LoopError(409, 'memory-legacy', '共享记忆还是旧格式 MEMORY.md：先迁移成 MEMORY.yaml 再恢复历史。');
    const before = shared.text ?? '';
    if (revisionOf(before) !== baseRevision) return { conflict: { memory: readMemorySettings(workspace) } };
    const next = found.content.endsWith('\n') ? found.content : `${found.content}\n`;
    if (before === next) return { memory: readMemorySettings(workspace) };
    recordMemorySnapshot({
      workspace,
      before,
      after: next,
      source: 'restore',
      changedSections: parsed.sections.map(section => section.heading),
      reason: `恢复到 ${found.record.id}`,
    });
    const file = path.join(workspace, '.learning', MEMORY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicPublishSync(file, next);
    return { memory: readMemorySettings(workspace) };
  } finally {
    release();
  }
}

export async function memoryRoute(workspace: string, body: any): Promise<Response> {
  const op = typeof body?.op === 'string' ? body.op : 'read';
  if (op === 'read') return Response.json({ ok: true, data: { memory: readMemorySettings(workspace) } });
  if (op === 'save') {
    const outcome = await saveMemorySettings(workspace, body);
    if (outcome.conflict) {
      return routeError(409, 'memory-conflict', '这份记忆在另一个窗口里改过同一节：先看两边差异，再决定保存哪一份。', outcome.conflict);
    }
    return Response.json({ ok: true, data: { memory: outcome.memory } });
  }
  if (op === 'distill') {
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    return Response.json({ ok: true, data: { session: await distillSession(workspace, { sessionId }) } });
  }
  if (op === 'sessions') {
    return Response.json({ ok: true, data: { sessions: await listLearningSessions(workspace) } });
  }
  if (op === 'history') return Response.json({ ok: true, data: { history: listMemoryHistory(workspace) } });
  if (op === 'history-read') {
    const found = readMemoryRevision(workspace, body?.id);
    if (!found) return routeError(404, 'memory-history', '找不到这个历史版本。');
    return Response.json({ ok: true, data: { revision: found.record, content: found.content } });
  }
  if (op === 'restore') {
    const baseRevision = typeof body?.baseRevision === 'string' ? body.baseRevision.trim() : '';
    const outcome = await restoreMemoryRevision(workspace, body?.id, baseRevision);
    if (outcome.conflict) {
      return routeError(409, 'memory-conflict', '当前记忆在别处改过：先看两边差异，再决定是否恢复。', outcome.conflict);
    }
    return Response.json({ ok: true, data: { memory: outcome.memory, history: listMemoryHistory(workspace) } });
  }
  if (op === 'history-clear') {
    clearMemoryHistory(workspace);
    return Response.json({ ok: true, data: { history: listMemoryHistory(workspace) } });
  }
  if (op === 'profile') {
    const profile = await learningProfile(workspace, {
      scope: body?.scope,
      subjectSlug: body?.subjectSlug,
      nodeId: body?.nodeId,
      recompute: body?.recompute === true,
    });
    return Response.json({ ok: true, data: { profile } });
  }
  if (op === 'profile-reset') {
    clearProfileCache(workspace);
    const profile = await learningProfile(workspace, {
      scope: body?.scope,
      subjectSlug: body?.subjectSlug,
      nodeId: body?.nodeId,
      recompute: true,
    });
    return Response.json({ ok: true, data: { profile } });
  }
  if (op === 'suggest') {
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    return Response.json({ ok: true, data: { suggest: await suggestFromSession(workspace, { sessionId }) } });
  }
  if (op === 'lifecycle') {
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    if (!action) {
      return Response.json({ ok: true, data: { lifecycle: await listLifecycle(workspace, { status: body?.status }) } });
    }
    const outcome = action === 'candidate'
      ? { item: await upsertCandidate(workspace, body?.item || {}), changed: true }
      : await applyLifecycleAction(workspace, body?.id, action, body?.item || body?.patch || {});
    return Response.json({
      ok: true,
      data: { item: outcome.item, changed: outcome.changed, lifecycle: await listLifecycle(workspace, { status: body?.status }) },
    });
  }
  if (op === 'context') {
    assertContextBudget(body?.budget);
    const context = await selectMemoryContext(workspace, {
      scenario: body?.scenario,
      budget: body?.budget === undefined ? undefined : Number(body.budget),
      subjectSlug: body?.subjectSlug,
      nodeId: body?.nodeId,
      disabled: body?.disabled === true,
    });
    return Response.json({ ok: true, data: { context } });
  }
  if (op === 'context-settings') {
    if (body?.settings && typeof body.settings === 'object') {
      assertContextBudget(body.settings.budget);
      const settings = saveContextSettings(workspace, body.settings);
      return Response.json({ ok: true, data: { settings, catalog: contextCatalog() } });
    }
    return Response.json({ ok: true, data: { settings: readContextSettings(workspace), catalog: contextCatalog() } });
  }
  if (op === 'teaching-strategy') {
    const strategy = await teachingStrategy(workspace, {
      mode: body?.mode,
      scenario: body?.scenario,
      subjectSlug: body?.subjectSlug,
      nodeId: body?.nodeId,
    });
    return Response.json({ ok: true, data: { strategy, settings: readStrategySettings(workspace) } });
  }
  if (op === 'teaching-strategy-settings') {
    if (body?.settings && typeof body.settings === 'object') {
      const settings = saveStrategySettings(workspace, body.settings);
      return Response.json({ ok: true, data: { settings } });
    }
    return Response.json({ ok: true, data: { settings: readStrategySettings(workspace) } });
  }
  if (op === 'migrate') {
    const result = migrateMemoryWorkspace({ workspace });
    return Response.json({
      ok: true,
      data: {
        migration: {
          status: result.status,
          warnings: result.warnings,
          backup: result.backup || '',
          sections: result.sections,
          accumulations: result.accumulations,
        },
        memory: readMemorySettings(workspace),
      },
    });
  }
  return routeError(400, 'memory-op', '未知的记忆操作。');
}
