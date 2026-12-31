/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 记忆生命周期

   一条记忆不该永远算「当前薄弱点」。这里给它一个状态机：

     candidate ──用户确认──► active ──出现矛盾证据──► uncertain ──再次确认──► active
        │                      │                          │
        └──用户忽略──► archived └──用户确认已解决──► resolved ──再次出现──► active

   - 只有 `active` 会作为「当前画像」注入教学上下文；`candidate` 必须用户确认才生效；
   - `resolved` 不再作为薄弱点提醒；`archived` 不再出现（除非用户恢复）；
   - 证据是事件编号，界面可以点开看原始作答；没有证据的条目不允许直接变成 active。

   存储：`<workspace>/.deepstudy/memory-lifecycle.json`（插件派生数据，可删除重建）。
   写入走原子替换；同一进程内的写操作串行，避免两个界面请求互相覆盖。

   自动信号只回答「是否值得提示你复核」：同一知识点在此前最后一次错误之后，
   有至少两天各独立答对过——这不是自动判定掌握，而是给出一条「你可能已经解决了」的候选。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { studyDataDir } from '../workspace.ts';
import { LoopError, storeForWorkspace } from './store.ts';

export const LIFECYCLE_FILE = 'memory-lifecycle.json';
export const LIFECYCLE_LIMITS = Object.freeze({
  items: 200,
  content: 600,
  key: 40,
  note: 300,
  evidenceIds: 50,
});

export type MemoryLifecycleStatus = 'candidate' | 'active' | 'uncertain' | 'resolved' | 'archived';
export type MemoryLifecycleScope = 'global' | 'subject' | 'node';
export type MemoryLifecycleKind = 'weakness' | 'habit' | 'preference' | 'fact' | 'route';
export type MemoryLifecycleSource = 'user' | 'evidence' | 'agent';

export const LIFECYCLE_STATUSES: MemoryLifecycleStatus[] = ['candidate', 'active', 'uncertain', 'resolved', 'archived'];

export interface MemoryLifecycleItem {
  id: string;
  content: string;
  key: string;
  kind: MemoryLifecycleKind;
  scope: MemoryLifecycleScope;
  subjectSlug: string;
  nodeId: string;
  nodeTitle: string;
  source: MemoryLifecycleSource;
  status: MemoryLifecycleStatus;
  evidenceIds: string[];
  evidenceCount: number;
  sessionId: string;
  note: string;
  createdAt: string;
  updatedAt: string;
  lastConfirmedAt: string;
}

export interface MemoryLifecycleSignal {
  independentCorrects: number;
  lastIndependentCorrectAt: string;
  lastWrongAt: string;
  suggestResolve: boolean;
}

export interface LifecycleItemView extends MemoryLifecycleItem {
  signal: MemoryLifecycleSignal | null;
}

export interface LifecycleView {
  items: LifecycleItemView[];
  counts: Record<MemoryLifecycleStatus, number>;
  file: string;
  limits: { items: number };
}

const ID_RE = /^[a-z0-9][a-z0-9-]{5,39}$/;
const KINDS: MemoryLifecycleKind[] = ['weakness', 'habit', 'preference', 'fact', 'route'];
const SCOPES: MemoryLifecycleScope[] = ['global', 'subject', 'node'];
const SOURCES: MemoryLifecycleSource[] = ['user', 'evidence', 'agent'];

const text = (value: unknown, limit: number): string => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function lifecycleFile(workspace: string): string {
  return path.join(studyDataDir(workspace), LIFECYCLE_FILE);
}

function relativeFile(): string {
  return path.join('.deepstudy', LIFECYCLE_FILE).replace(/\\/g, '/');
}

function normalize(raw: any): MemoryLifecycleItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id, 40).toLowerCase();
  const content = text(raw.content, LIFECYCLE_LIMITS.content);
  if (!ID_RE.test(id) || !content) return null;
  const status: MemoryLifecycleStatus = LIFECYCLE_STATUSES.includes(raw.status) ? raw.status : 'candidate';
  const scope: MemoryLifecycleScope = SCOPES.includes(raw.scope) ? raw.scope : 'global';
  const kind: MemoryLifecycleKind = KINDS.includes(raw.kind) ? raw.kind : 'fact';
  const source: MemoryLifecycleSource = SOURCES.includes(raw.source) ? raw.source : 'user';
  const evidenceIds = (Array.isArray(raw.evidenceIds) ? raw.evidenceIds : [])
    .filter((item: unknown) => typeof item === 'string')
    .slice(0, LIFECYCLE_LIMITS.evidenceIds);
  return {
    id,
    content,
    key: text(raw.key, LIFECYCLE_LIMITS.key),
    kind,
    scope,
    subjectSlug: text(raw.subjectSlug, 80),
    nodeId: text(raw.nodeId, 120).replace(/^node:/, ''),
    nodeTitle: text(raw.nodeTitle, 120),
    source,
    status,
    evidenceIds,
    evidenceCount: Number.isFinite(raw.evidenceCount) ? Math.max(0, Math.round(raw.evidenceCount)) : evidenceIds.length,
    sessionId: text(raw.sessionId, 120),
    note: text(raw.note, LIFECYCLE_LIMITS.note),
    createdAt: text(raw.createdAt, 40),
    updatedAt: text(raw.updatedAt, 40),
    lastConfirmedAt: text(raw.lastConfirmedAt, 40),
  };
}

/** 读生命周期清单：文件不在/坏掉都当空清单，绝不抛（记忆页每次打开都读）。 */
export function readLifecycle(workspace: string): MemoryLifecycleItem[] {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(lifecycleFile(workspace), 'utf8'));
  } catch {
    return [];
  }
  const list = Array.isArray(raw && raw.items) ? raw.items : [];
  const seen = new Set<string>();
  const items: MemoryLifecycleItem[] = [];
  for (const item of list) {
    const normalized = normalize(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    items.push(normalized);
    if (items.length >= LIFECYCLE_LIMITS.items) break;
  }
  return items;
}

let writeQueue: Promise<unknown> = Promise.resolve();

function writeLifecycle(workspace: string, items: MemoryLifecycleItem[]): void {
  const target = lifecycleFile(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicPublishSync(target, `${JSON.stringify({ version: 1, items: items.slice(0, LIFECYCLE_LIMITS.items) }, null, 2)}\n`);
}

/** 串行化同进程内的读改写：两个界面同时确认时，后一个会基于前一个的结果再写。 */
function mutate<T>(workspace: string, run: (items: MemoryLifecycleItem[]) => { items: MemoryLifecycleItem[]; result: T }): Promise<T> {
  const next = writeQueue.then(() => {
    const outcome = run(readLifecycle(workspace));
    writeLifecycle(workspace, outcome.items);
    return outcome.result;
  });
  writeQueue = next.then(() => undefined, () => undefined);
  return next;
}

export interface CandidateInput {
  id?: string;
  content: string;
  key?: string;
  kind?: string;
  scope?: string;
  subjectSlug?: string;
  nodeId?: string;
  nodeTitle?: string;
  source?: string;
  evidenceIds?: string[];
  evidenceCount?: number;
  sessionId?: string;
  note?: string;
}

function candidateId(input: CandidateInput): string {
  const wanted = text(input.id, 40).toLowerCase();
  if (wanted && ID_RE.test(wanted)) return wanted;
  const seed = `${text(input.key, 40)}|${text(input.content, 200)}|${text(input.sessionId, 120)}|${text(input.nodeId, 120)}`;
  let sum = 0;
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) >>> 0;
  return `mem-${sum.toString(36).padStart(6, '0')}`;
}

/** 把一条候选放进「待确认」：同一 id 已在就更新证据与内容，不重复堆叠。 */
export async function upsertCandidate(workspace: string, input: CandidateInput): Promise<LifecycleItemView> {
  const content = text(input.content, LIFECYCLE_LIMITS.content);
  if (!content) throw new LoopError(400, 'lifecycle-content', '候选记忆需要一句具体的内容。');
  const id = candidateId(input);
  const now = new Date().toISOString();
  return mutate(workspace, items => {
    const index = items.findIndex(item => item.id === id);
    const previous = index >= 0 ? items[index] : null;
    const evidenceIds = (Array.isArray(input.evidenceIds) ? input.evidenceIds : [])
      .filter((item): item is string => typeof item === 'string')
      .slice(0, LIFECYCLE_LIMITS.evidenceIds);
    const next: MemoryLifecycleItem = {
      id,
      content,
      key: text(input.key, LIFECYCLE_LIMITS.key),
      kind: KINDS.includes(input.kind as MemoryLifecycleKind) ? input.kind as MemoryLifecycleKind : 'fact',
      scope: SCOPES.includes(input.scope as MemoryLifecycleScope) ? input.scope as MemoryLifecycleScope : 'global',
      subjectSlug: text(input.subjectSlug, 80),
      nodeId: text(input.nodeId, 120).replace(/^node:/, ''),
      nodeTitle: text(input.nodeTitle, 120),
      source: SOURCES.includes(input.source as MemoryLifecycleSource) ? input.source as MemoryLifecycleSource : 'evidence',
      status: previous ? previous.status : 'candidate',
      evidenceIds: evidenceIds.length ? evidenceIds : (previous ? previous.evidenceIds : []),
      evidenceCount: Number.isFinite(input.evidenceCount)
        ? Math.max(0, Math.round(Number(input.evidenceCount)))
        : Math.max(evidenceIds.length, previous ? previous.evidenceCount : 0),
      sessionId: text(input.sessionId, 120) || (previous ? previous.sessionId : ''),
      note: text(input.note, LIFECYCLE_LIMITS.note) || (previous ? previous.note : ''),
      createdAt: previous ? previous.createdAt : now,
      updatedAt: now,
      lastConfirmedAt: previous ? previous.lastConfirmedAt : '',
    };
    const list = index >= 0 ? items.map((item, at) => (at === index ? next : item)) : [next, ...items];
    return { items: list, result: { ...next, signal: null } };
  });
}

const STATUS_ACTIONS = ['confirm', 'ignore', 'resolve', 'reopen', 'uncertain', 'archive', 'remove', 'edit'] as const;
export type LifecycleAction = typeof STATUS_ACTIONS[number];

export interface LifecycleActionOutcome {
  item: MemoryLifecycleItem | null;
  items: MemoryLifecycleItem[];
  changed: boolean;
}

/** 状态迁移：只允许表里这几条边，别的一律 422，避免界面把已解决的又当薄弱点。 */
export async function applyLifecycleAction(workspace: string, id: unknown, action: unknown, patch: any = {}): Promise<LifecycleActionOutcome> {
  const wanted = text(id, 40).toLowerCase();
  if (!ID_RE.test(wanted)) throw new LoopError(400, 'lifecycle-id', '无效的记忆编号。');
  if (!STATUS_ACTIONS.includes(action as LifecycleAction)) throw new LoopError(400, 'lifecycle-action', '未知的记忆操作。');
  const now = new Date().toISOString();
  return mutate(workspace, items => {
    const index = items.findIndex(item => item.id === wanted);
    if (index < 0) throw new LoopError(404, 'lifecycle-item', '找不到这条记忆，可能已经被删除；刷新后再试。');
    const current = items[index];
    if (action === 'remove') {
      const list = items.filter(item => item.id !== wanted);
      return { items: list, result: { item: null, items: list, changed: true } };
    }
    const next: MemoryLifecycleItem = { ...current };
    if (action === 'edit') {
      const content = text(patch && patch.content, LIFECYCLE_LIMITS.content);
      if (!content) throw new LoopError(400, 'lifecycle-content', '改完的这一条不能是空的。');
      next.content = content;
      if (typeof (patch && patch.key) === 'string') next.key = text(patch.key, LIFECYCLE_LIMITS.key);
      if (typeof (patch && patch.note) === 'string') next.note = text(patch.note, LIFECYCLE_LIMITS.note);
      next.updatedAt = now;
    } else if (action === 'confirm') {
      if (current.status === 'active') return { items, result: { item: current, items, changed: false } };
      next.status = 'active';
      next.lastConfirmedAt = now;
      next.updatedAt = now;
    } else if (action === 'ignore') {
      next.status = 'archived';
      next.updatedAt = now;
    } else if (action === 'resolve') {
      next.status = 'resolved';
      next.lastConfirmedAt = now;
      next.updatedAt = now;
    } else if (action === 'reopen') {
      next.status = 'active';
      next.lastConfirmedAt = now;
      next.updatedAt = now;
    } else if (action === 'uncertain') {
      next.status = 'uncertain';
      next.updatedAt = now;
    } else if (action === 'archive') {
      next.status = 'archived';
      next.updatedAt = now;
    }
    const list = items.map((item, at) => (at === index ? next : item));
    return { items: list, result: { item: next, items: list, changed: next.updatedAt !== current.updatedAt || next.status !== current.status } };
  });
}

/** 每个「课程::节点」的独立答对与最近错误时间；只用于「你可能已经解决了」的提示。 */
async function lifecycleSignals(workspace: string): Promise<Map<string, MemoryLifecycleSignal>> {
  const snapshot: any = await storeForWorkspace(workspace).snapshot();
  const events: any[] = Array.isArray(snapshot && snapshot.events) ? snapshot.events : [];
  const rows = new Map<string, { lastWrongAt: number; independent: Map<string, number> }>();
  for (const event of events) {
    if (!event || event.type !== 'review.answer' || event.retry === true) continue;
    const at = Date.parse(text(event.at, 40));
    if (!Number.isFinite(at)) continue;
    const skill = event.skill && typeof event.skill === 'object' ? event.skill : null;
    const subject = skill && skill.subject && typeof skill.subject === 'object' ? skill.subject : null;
    const slug = text(subject && subject.slug, 80) || text(event.subjectSlug, 80);
    const nodeId = text(skill && skill.nodeId, 120) || text(event.nodeId, 120);
    if (!slug || !nodeId) continue;
    const key = `${slug}::${nodeId}`;
    const row = rows.get(key) || { lastWrongAt: 0, independent: new Map<string, number>() };
    if (event.correct === true && event.usedHint !== true) {
      const day = new Date(at).toISOString().slice(0, 10);
      if (day && (!row.independent.has(day) || row.independent.get(day)! < at)) row.independent.set(day, at);
    } else if (event.correct !== true) {
      row.lastWrongAt = Math.max(row.lastWrongAt, at);
    }
    rows.set(key, row);
  }
  const result = new Map<string, MemoryLifecycleSignal>();
  for (const [key, row] of rows) {
    const later = [...row.independent.values()].filter(at => at > row.lastWrongAt).sort((a, b) => a - b);
    const lastIndependentCorrectAt = later.length ? new Date(later[later.length - 1]).toISOString() : '';
    result.set(key, {
      independentCorrects: later.length,
      lastIndependentCorrectAt,
      lastWrongAt: row.lastWrongAt ? new Date(row.lastWrongAt).toISOString() : '',
      suggestResolve: later.length >= 2 && row.lastWrongAt > 0,
    });
  }
  return result;
}

/** 列生命周期：附带每个条目所在知识点的自动信号；`status` 可过滤。 */
export async function listLifecycle(workspace: string, options: { status?: string } = {}): Promise<LifecycleView> {
  const items = readLifecycle(workspace);
  const signals = await lifecycleSignals(workspace);
  const views: LifecycleItemView[] = items.map(item => ({
    ...item,
    signal: item.nodeId ? signals.get(`${item.subjectSlug}::${item.nodeId}`) || null : null,
  }));
  const counts: Record<MemoryLifecycleStatus, number> = { candidate: 0, active: 0, uncertain: 0, resolved: 0, archived: 0 };
  for (const item of views) counts[item.status] += 1;
  const status = LIFECYCLE_STATUSES.includes(options.status as MemoryLifecycleStatus) ? options.status as MemoryLifecycleStatus : '';
  return {
    items: status ? views.filter(item => item.status === status) : views,
    counts,
    file: relativeFile(),
    limits: { items: LIFECYCLE_LIMITS.items },
  };
}

/** 只取会进教学上下文的那几条：active（有矛盾证据的 uncertain 不算，candidate 更不能算）。 */
export function activeLifecycle(workspace: string): MemoryLifecycleItem[] {
  return readLifecycle(workspace).filter(item => item.status === 'active');
}
