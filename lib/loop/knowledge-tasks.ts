/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 知识库长任务（导入 / 重建索引）

   为什么要任务化：一批课件导进来要逐篇解码、落盘、补大纲，再重建整库索引；
   向量化还要走网络。以前这些全在一次请求里做完——请求超时、界面一直转圈，
   中途想停也停不下来。现在拆成两段：

   - 请求只负责「登记任务并立刻返回 taskId」，正文不在这里等；
   - 任务在进程内异步跑，进度写进 `<DSH_HOME>/deepstudy/knowledge-tasks.json`，
     界面按 taskId 轮询；取消 = 置 `cancelRequested`，循环每篇 / 每批检查一次。

   任务表只用来**轮询进度**，不是持久队列：插件重启后未完成的任务不会续跑，
   读到的是一条停在 `running` 的旧记录，界面按「已失联」提示重新发起即可。
   最多留 20 条，终态任务落盘后从内存里摘掉。

   单篇导入仍走 `importKnowledgeDocuments`（同一套重名更新、大纲插入逻辑），
   这里只负责把它按文件切开、逐篇回报进度，并在导入后重建索引。
   ───────────────────────────────────────────────────────────────────────── */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { importKnowledgeDocuments, knowledgeSettingsFor, LIBRARY_LIMITS } from './knowledge-bases.ts';
import type { ImportedDocument } from './knowledge-bases.ts';
import { clearIndexCancel, requestIndexCancel } from './knowledge-index.ts';
import type { IndexSummary } from './knowledge-index.ts';
import { rebuildKnowledgeIndex } from './knowledge.ts';
import { readRetrievalConfig } from './retrieval.ts';
import type { RetrievalConfig } from './retrieval.ts';
import { LoopError } from './store.ts';

export const TASK_LIMITS = Object.freeze({ keep: 20 });

export type KnowledgeTaskState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type KnowledgeTaskKind = 'import' | 'index';

export interface KnowledgeTaskView {
  id: string;
  kind: KnowledgeTaskKind;
  libraryId: string;
  libraryTitle: string;
  /** 任务属于哪个学习区：列表按它过滤，切学习区不串任务。 */
  area: string;
  state: KnowledgeTaskState;
  /** queued / importing / indexing / chunk / embed / write / done */
  phase: string;
  /** 已完成数 / 总数（导入按文件，分块按篇，向量按块）。 */
  current: number;
  total: number;
  /** 正在处理的文件名；索引阶段为空串。 */
  fileName: string;
  imported: ImportedDocument[];
  skipped: Array<{ name: string; reason: string }>;
  warning: string;
  error: string;
  errorCode: string;
  startedAt: string;
  finishedAt: string;
  indexSummary: IndexSummary | null;
  cancelRequested: boolean;
}

/** 内存里的活跃任务：列表与轮询优先读它，落盘只用于「重启后还能看到上一条」。 */
const live = new Map<string, KnowledgeTaskView>();
const lastPersistAt = new Map<string, number>();
const PERSIST_INTERVAL = 300;

const terminal = (state: KnowledgeTaskState): boolean => state === 'completed' || state === 'failed' || state === 'cancelled';

export function knowledgeTasksFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'knowledge-tasks.json');
}

function wholeNumber(value: unknown): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(Number(value))) : 0;
}

function normalizeTask(raw: any): KnowledgeTaskView | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const libraryId = typeof raw.libraryId === 'string' ? raw.libraryId.trim() : '';
  if (!id || !libraryId) return null;
  const state: KnowledgeTaskState = ['queued', 'running', 'completed', 'failed', 'cancelled'].includes(raw.state)
    ? raw.state
    : 'failed';
  return {
    id,
    kind: raw.kind === 'index' ? 'index' : 'import',
    libraryId,
    libraryTitle: typeof raw.libraryTitle === 'string' ? raw.libraryTitle : libraryId,
    area: typeof raw.area === 'string' ? raw.area : '',
    state,
    phase: typeof raw.phase === 'string' ? raw.phase : state,
    current: wholeNumber(raw.current),
    total: wholeNumber(raw.total),
    fileName: typeof raw.fileName === 'string' ? raw.fileName : '',
    imported: Array.isArray(raw.imported)
      ? raw.imported.filter((item: any) => item && typeof item.nodeId === 'string').map((item: any) => ({
        nodeId: item.nodeId,
        title: typeof item.title === 'string' ? item.title : '',
        source: typeof item.source === 'string' ? item.source : '',
        chars: wholeNumber(item.chars),
      }))
      : [],
    skipped: Array.isArray(raw.skipped)
      ? raw.skipped.filter((item: any) => item && typeof item.name === 'string').map((item: any) => ({
        name: item.name,
        reason: typeof item.reason === 'string' ? item.reason : 'file-unreadable',
      }))
      : [],
    warning: typeof raw.warning === 'string' ? raw.warning : '',
    error: typeof raw.error === 'string' ? raw.error : '',
    errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : '',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : '',
    indexSummary: raw.indexSummary && typeof raw.indexSummary === 'object'
      ? {
        version: wholeNumber(raw.indexSummary.version),
        building: Boolean(raw.indexSummary.building),
        builtAt: typeof raw.indexSummary.builtAt === 'string' ? raw.indexSummary.builtAt : '',
        documents: wholeNumber(raw.indexSummary.documents),
        chunks: wholeNumber(raw.indexSummary.chunks),
        model: typeof raw.indexSummary.model === 'string' ? raw.indexSummary.model : '',
        dimensions: wholeNumber(raw.indexSummary.dimensions),
        chunkSize: wholeNumber(raw.indexSummary.chunkSize),
        chunkOverlap: wholeNumber(raw.indexSummary.chunkOverlap),
      }
      : null,
    cancelRequested: Boolean(raw.cancelRequested),
  };
}

function readTaskFile(): KnowledgeTaskView[] {
  try {
    const raw = JSON.parse(fs.readFileSync(knowledgeTasksFile(), 'utf8'));
    const tasks = (Array.isArray(raw && raw.tasks) ? raw.tasks : [])
      .map((item: any) => normalizeTask(item))
      .filter((item: KnowledgeTaskView | null): item is KnowledgeTaskView => Boolean(item));
    return tasks;
  } catch {
    return [];
  }
}

function snapshot(task: KnowledgeTaskView): KnowledgeTaskView {
  return { ...task, imported: task.imported.slice(), skipped: task.skipped.slice() };
}

/** 落盘：文件里已有的 + 内存里的活跃任务，按开始时间倒序留 20 条。 */
function saveTasks(): void {
  const merged = new Map<string, KnowledgeTaskView>();
  for (const task of readTaskFile()) merged.set(task.id, task);
  for (const [id, task] of live) merged.set(id, task);
  const tasks = [...merged.values()]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .slice(0, TASK_LIMITS.keep);
  // 终态任务已经写进文件，从内存摘掉即可；进程重启也能读到这一条。
  for (const task of tasks) if (terminal(task.state)) live.delete(task.id);
  fs.mkdirSync(path.dirname(knowledgeTasksFile()), { recursive: true });
  atomicPublishSync(knowledgeTasksFile(), `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`);
}

function persist(task: KnowledgeTaskView, force = false): void {
  const now = Date.now();
  if (!force && now - (lastPersistAt.get(task.id) || 0) < PERSIST_INTERVAL) return;
  lastPersistAt.set(task.id, now);
  saveTasks();
}

/** 任务列表：新→旧；给了学习区就只回这个区的。 */
export function listKnowledgeTasks(area = ''): KnowledgeTaskView[] {
  const merged = new Map<string, KnowledgeTaskView>();
  for (const task of readTaskFile()) merged.set(task.id, task);
  for (const [id, task] of live) merged.set(id, task);
  return [...merged.values()]
    .filter(task => !area || task.area === area)
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .map(snapshot);
}

export function readKnowledgeTask(id: string): KnowledgeTaskView | null {
  const key = String(id || '').trim();
  if (!key) return null;
  const active = live.get(key);
  if (active) return snapshot(active);
  const found = readTaskFile().find(task => task.id === key);
  return found ? snapshot(found) : null;
}

export interface StartKnowledgeTaskInput {
  workspace: string;
  kind: KnowledgeTaskKind;
  libraryId: string;
  /** kind=import 时的文件（`{ name, data }`，data 是 base64）。 */
  files?: unknown;
  /** 路由已经读好的向量配置，省一次读盘。 */
  retrieval?: RetrievalConfig | null;
}

const pause = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

const nameOf = (item: any): string => (item && typeof item.name === 'string' ? String(item.name).slice(0, 200) : '');

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 登记一个任务并立刻返回：落盘 → 让出一次事件循环 → 再开始干活。
 *
 * 先让出事件循环很关键：请求拿得到 taskId，用户也来得及点「取消」；
 * 同步校验照旧前置（库不存在、没选文件这类错直接回给请求，不用等轮询）。
 */
export function startKnowledgeTask(input: StartKnowledgeTaskInput): KnowledgeTaskView {
  const workspace = String(input.workspace || '');
  const libraryId = String(input.libraryId || '').trim();
  if (!libraryId) throw new LoopError(400, 'knowledge-library', '先选一个知识库。');
  if (!workspace) throw new LoopError(500, 'no-workspace', '还没确定学习区。');
  if (!isDirectory(path.join(workspace, '.learning', 'subjects', libraryId))) {
    throw new LoopError(404, 'library-missing', '这个知识库不在当前学习区里。');
  }
  const files = Array.isArray(input.files) ? input.files : [];
  if (input.kind === 'import') {
    if (!files.length) throw new LoopError(400, 'files-empty', '先选要导入的文件。');
    if (files.length > LIBRARY_LIMITS.files) throw new LoopError(413, 'files-too-many', `一次最多导入 ${LIBRARY_LIMITS.files} 个文件。`);
  }
  const config = input.retrieval === undefined || input.retrieval === null ? readRetrievalConfig() : input.retrieval;
  const now = new Date().toISOString();
  const task: KnowledgeTaskView = {
    id: `kt-${randomBytes(6).toString('hex')}`,
    kind: input.kind,
    libraryId,
    libraryTitle: knowledgeSettingsFor(libraryId).title,
    area: workspace,
    state: 'queued',
    phase: 'queued',
    current: 0,
    total: input.kind === 'import' ? files.length : 0,
    fileName: '',
    imported: [],
    skipped: [],
    warning: '',
    error: '',
    errorCode: '',
    startedAt: now,
    finishedAt: '',
    indexSummary: null,
    cancelRequested: false,
  };
  live.set(task.id, task);
  lastPersistAt.delete(task.id);
  persist(task, true);
  if (input.kind === 'import') void runImportTask(workspace, task, files, config);
  else void runIndexTask(workspace, task, config);
  return snapshot(task);
}

/** 取消：置标记即可，跑着的循环在下一篇 / 下一批停下；已落盘的文档不回滚。 */
export function cancelKnowledgeTask(id: string): KnowledgeTaskView | null {
  const key = String(id || '').trim();
  const task = live.get(key) || readTaskFile().find(item => item.id === key) || null;
  if (!task) return null;
  if (terminal(task.state)) return snapshot(task);
  task.cancelRequested = true;
  live.set(task.id, task);
  if (task.kind === 'index') requestIndexCancel(task.area, task.libraryId);
  persist(task, true);
  return snapshot(task);
}

function finish(task: KnowledgeTaskView, state: KnowledgeTaskState): void {
  task.state = state;
  task.phase = 'done';
  task.cancelRequested = false;
  task.finishedAt = new Date().toISOString();
  persist(task, true);
}

function markCancelled(task: KnowledgeTaskView): void {
  task.state = 'cancelled';
  task.phase = 'done';
  task.finishedAt = new Date().toISOString();
  persist(task, true);
}

function fail(task: KnowledgeTaskView, error: unknown): void {
  task.state = 'failed';
  task.phase = 'done';
  task.errorCode = error instanceof LoopError ? error.code : 'task-failed';
  task.error = error instanceof Error ? error.message : String(error);
  task.finishedAt = new Date().toISOString();
  persist(task, true);
}

/** 导入后顺手重建索引：不建的话新文档检索不到，用户还得自己再点一次。 */
async function runIndexBuild(workspace: string, task: KnowledgeTaskView, config: RetrievalConfig): Promise<boolean> {
  const built = await rebuildKnowledgeIndex(workspace, task.libraryId, config, {
    shouldCancel: () => task.cancelRequested,
    onProgress: progress => {
      task.phase = progress.phase;
      task.current = progress.current;
      task.total = progress.total;
      persist(task);
    },
  });
  if (built.cancelled) return false;
  task.indexSummary = built.summary;
  task.warning = built.warning;
  return true;
}

async function runImportTask(workspace: string, task: KnowledgeTaskView, files: any[], config: RetrievalConfig): Promise<void> {
  await pause();
  if (task.cancelRequested) {
    // 取消发生在第一篇之前：整批都记「已取消」，别让人以为文件丢了。
    for (const rest of files) task.skipped.push({ name: nameOf(rest) || '(unnamed)', reason: 'cancelled' });
    return markCancelled(task);
  }
  task.state = 'running';
  task.phase = 'importing';
  task.total = files.length;
  persist(task, true);
  try {
    for (let index = 0; index < files.length; index += 1) {
      if (task.cancelRequested) {
        // 还没轮到的文件记「已取消」，不偷偷继续导。
        for (const rest of files.slice(index)) task.skipped.push({ name: nameOf(rest) || '(unnamed)', reason: 'cancelled' });
        return markCancelled(task);
      }
      const item = files[index];
      task.fileName = nameOf(item);
      task.current = index;
      persist(task);
      try {
        const result = importKnowledgeDocuments(workspace, task.libraryId, [item], new Date());
        task.imported.push(...result.imported);
        task.skipped.push(...result.skipped);
      } catch (error) {
        // 单篇失败不拖垮整批：记进 skipped，接着导下一篇。
        task.skipped.push({ name: task.fileName || '(unnamed)', reason: error instanceof LoopError ? error.code : 'file-unreadable' });
      }
      task.current = index + 1;
      persist(task);
      await pause();
    }
    if (task.imported.length) {
      task.phase = 'indexing';
      task.fileName = '';
      task.current = 0;
      task.total = 0;
      persist(task, true);
      if (!(await runIndexBuild(workspace, task, config)) || task.cancelRequested) return markCancelled(task);
    }
    finish(task, 'completed');
  } catch (error) {
    fail(task, error);
  }
}

async function runIndexTask(workspace: string, task: KnowledgeTaskView, config: RetrievalConfig): Promise<void> {
  await pause();
  // 清掉上一趟崩溃可能留下的取消标记：这次取消看 task.cancelRequested（进程内即时）。
  clearIndexCancel(workspace, task.libraryId);
  if (task.cancelRequested) return markCancelled(task);
  task.state = 'running';
  task.phase = 'indexing';
  persist(task, true);
  try {
    if (!(await runIndexBuild(workspace, task, config))) return markCancelled(task);
    finish(task, 'completed');
  } catch (error) {
    fail(task, error);
  } finally {
    clearIndexCancel(workspace, task.libraryId);
  }
}
