/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 记忆历史版本

   记忆是跨会话一直在用的数据：一次误覆盖、一次迁移写坏，丢的不是一行笔记，
   而是几个月的画像。这里在每次成功写入前，把**旧内容**留成一份快照：

   `<workspace>/.deepstudy/memory-history/`
   ├── manifest.json        版本清单（id / 时间 / 来源 / 改动节 / 哈希 / 字节数）
   └── snapshots/<id>.yaml  旧内容原文

   为什么放 `.deepstudy` 而不是和 `MEMORY.yaml` 并排：记忆正文是学生可见的学习数据，
   历史快照是插件为了可恢复而留的实现产物（docs/规范/文件归属.md 已补一行说明），
   混进 `.learning/` 会让「学生打开学习区」时多出一堆不该他管的文件。

   容量口径：默认留最近 30 版、总量 20MB；超了从最旧的开始删（清单与文件一起删）。
   恢复本身也走同一套：先把当前内容留成一条 `restore` 快照，再写回旧内容——
   恢复错了还能再恢复回来。
   ───────────────────────────────────────────────────────────────────────── */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { studyDataDir } from '../workspace.ts';

export const HISTORY_LIMITS = Object.freeze({
  revisions: 30,
  bytes: 20 * 1024 * 1024,
});

export type MemoryRevisionSource = 'user' | 'agent' | 'migration' | 'restore';

export interface MemoryRevisionRecord {
  id: string;
  createdAt: string;
  source: MemoryRevisionSource;
  /** 这次写入动了哪几节。 */
  changedSections: string[];
  /** 快照内容的 SHA-256 前 16 位，用来识别「同一份内容反复存」。 */
  hash: string;
  size: number;
  /** 相对历史目录的快照路径。 */
  file: string;
  reason: string;
}

export interface MemoryHistoryView {
  revisions: MemoryRevisionRecord[];
  bytes: number;
  limits: { revisions: number; bytes: number };
  dir: string;
}

const ID_RE = /^[a-z0-9-]{6,40}$/;
const SOURCES: MemoryRevisionSource[] = ['user', 'agent', 'migration', 'restore'];

export function memoryHistoryDir(workspace: string): string {
  return path.join(studyDataDir(workspace), 'memory-history');
}

function manifestFile(workspace: string): string {
  return path.join(memoryHistoryDir(workspace), 'manifest.json');
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeRecord(raw: any): MemoryRevisionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id, 40);
  const file = text(raw.file, 120);
  if (!ID_RE.test(id) || !file.startsWith('snapshots/')) return null;
  const source = SOURCES.includes(raw.source) ? raw.source as MemoryRevisionSource : 'user';
  const size = Number.isFinite(raw.size) ? Math.max(0, Math.round(raw.size)) : 0;
  return {
    id,
    createdAt: text(raw.createdAt, 40),
    source,
    changedSections: (Array.isArray(raw.changedSections) ? raw.changedSections : []).filter(item => typeof item === 'string').slice(0, 8),
    hash: text(raw.hash, 64),
    size,
    file,
    reason: text(raw.reason, 200),
  };
}

/** 读清单：文件不在 / 坏掉都当「还没有历史」，绝不抛（记忆页每次打开都要读）。 */
function readManifest(workspace: string): MemoryRevisionRecord[] {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestFile(workspace), 'utf8'));
    const seen = new Set<string>();
    return (Array.isArray(raw && raw.revisions) ? raw.revisions : [])
      .map((item: any) => normalizeRecord(item))
      .filter((item: MemoryRevisionRecord | null): item is MemoryRevisionRecord => {
        if (!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
  } catch {
    return [];
  }
}

function writeManifest(workspace: string, revisions: MemoryRevisionRecord[]): void {
  fs.mkdirSync(memoryHistoryDir(workspace), { recursive: true });
  atomicPublishSync(manifestFile(workspace), `${JSON.stringify({ version: 1, revisions }, null, 2)}\n`);
}

function dropSnapshot(workspace: string, record: MemoryRevisionRecord): void {
  try {
    fs.unlinkSync(path.join(memoryHistoryDir(workspace), record.file));
  } catch { /* 文件已经不在：清单删掉就行 */ }
}

export interface RecordSnapshotInput {
  workspace: string;
  /** 写入前磁盘上的内容（空串 = 文件还不存在，没有可备份的旧内容）。 */
  before: string;
  /** 写入后的内容：和 before 一样就不留空版本。 */
  after: string;
  source: MemoryRevisionSource;
  changedSections: string[];
  reason?: string;
}

/** 写入前留一份旧内容。返回新记录；没旧内容 / 内容没变就返回 null。 */
export function recordMemorySnapshot(input: RecordSnapshotInput): MemoryRevisionRecord | null {
  const before = String(input.before ?? '');
  if (!before.trim() || before === input.after) return null;
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const file = `snapshots/${id}.yaml`;
  const records = readManifest(input.workspace);
  const record: MemoryRevisionRecord = {
    id,
    createdAt: new Date().toISOString(),
    source: input.source,
    changedSections: input.changedSections.filter(heading => typeof heading === 'string').slice(0, 8),
    hash: createHash('sha256').update(before, 'utf8').digest('hex').slice(0, 16),
    size: Buffer.byteLength(before, 'utf8'),
    file,
    reason: text(input.reason, 200),
  };
  const target = path.join(memoryHistoryDir(input.workspace), file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicPublishSync(target, before);

  let next = [record, ...records];
  while (next.length > HISTORY_LIMITS.revisions) {
    const dropped = next.pop();
    if (dropped) dropSnapshot(input.workspace, dropped);
  }
  let bytes = next.reduce((sum, item) => sum + item.size, 0);
  while (bytes > HISTORY_LIMITS.bytes && next.length > 1) {
    const dropped = next.pop();
    if (!dropped) break;
    bytes -= dropped.size;
    dropSnapshot(input.workspace, dropped);
  }
  writeManifest(input.workspace, next);
  return record;
}

export function listMemoryHistory(workspace: string): MemoryHistoryView {
  const revisions = readManifest(workspace);
  return {
    revisions,
    bytes: revisions.reduce((sum, item) => sum + item.size, 0),
    limits: { revisions: HISTORY_LIMITS.revisions, bytes: HISTORY_LIMITS.bytes },
    dir: path.join('.deepstudy', 'memory-history').replace(/\\/g, '/'),
  };
}

export function readMemoryRevision(workspace: string, id: unknown): { record: MemoryRevisionRecord; content: string } | null {
  const wanted = text(id, 40);
  if (!ID_RE.test(wanted)) return null;
  const record = readManifest(workspace).find(item => item.id === wanted);
  if (!record) return null;
  try {
    return { record, content: fs.readFileSync(path.join(memoryHistoryDir(workspace), record.file), 'utf8') };
  } catch {
    return null;
  }
}

/** 清空历史：清单与快照一起删（界面要明确告诉用户这会删掉什么）。 */
export function clearMemoryHistory(workspace: string): void {
  const dir = memoryHistoryDir(workspace);
  try {
    fs.rmSync(path.join(dir, 'snapshots'), { recursive: true, force: true });
  } catch { /* 目录不在就算了 */ }
  try {
    fs.unlinkSync(path.join(dir, 'manifest.json'));
  } catch { /* 清单不在就算了 */ }
}
