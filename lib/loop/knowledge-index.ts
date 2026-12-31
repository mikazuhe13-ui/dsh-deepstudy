/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 知识索引（分块 + 本机向量，落盘复用）

   为什么分块：整篇课件只做一个向量，问「进程和线程的区别」命中的是整篇，
   摘录只能从开头截，答非所问。这里按 chunkSize 把每篇切开、留 chunkOverlap 重叠，
   向量算在块上，命中就落到「哪一段」，摘录也从那一段开始。

   落盘位置 `<DSH_HOME>/deepstudy/knowledge/<sha1(workspace|libraryId)>/`：
   向量是派生数据，和嵌入缓存一样留在 DSH home，不往学生的学习区仓库里混。
   向量编码沿用 `retrieval.ts` 的 base64 Float32。

   没有向量服务也能建索引：只切块、只算关键词，`model` 是空串、块上没有向量，
   检索退化成**块级关键词**——比整篇关键词准，还不用联网。

   查询分词走 CJK 二元组：中文不靠空格断词，「进程调度」整串在课件里几乎不会
   一字不差出现，拆成「进程 / 程调 / 调度」才命中得了正文。
   ───────────────────────────────────────────────────────────────────────── */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { cosineSimilarity, decodeVector, embedCached, encodeVector } from './retrieval.ts';
import type { EmbedTarget } from './retrieval.ts';

export const INDEX_VERSION = 1 as const;
export const INDEX_LIMITS = Object.freeze({
  // 分块范围对齐 DeepTutor 的 64–8192；重叠另受「小于分块」约束。
  chunkSize: 8192,
  minChunkSize: 64,
  chunkOverlap: 4096,
  topK: 50,
  chunks: 4000,
  documents: 400,
});
/** 建库表单里的三个默认值（与 DeepTutor 的 512 / 50 / 5 对齐，用户看得懂）。 */
export const DEFAULT_CHUNK = Object.freeze({ chunkSize: 512, chunkOverlap: 50, topK: 5 });

export interface KnowledgeChunk {
  /** `<文档 id>#<序号>`，块级唯一。 */
  id: string;
  /** 文档（课节 / 导入文件）id，界面用它回课程原文。 */
  nodeId: string;
  title: string;
  source: string;
  start: number;
  text: string;
  /** base64 Float32；没有向量服务时是空串。 */
  v: string;
}

export interface KnowledgeDocument {
  nodeId: string;
  title: string;
  source: string;
  chars: number;
  chunks: number;
}

export interface KnowledgeIndex {
  version: typeof INDEX_VERSION;
  libraryId: string;
  title: string;
  /** 建索引时用的向量模型；空串 = 只做了关键词索引。 */
  model: string;
  dimensions: number;
  chunkSize: number;
  chunkOverlap: number;
  builtAt: string;
  documents: KnowledgeDocument[];
  chunks: KnowledgeChunk[];
}

/** 建索引的输入：一篇文档 = 一个可被检索的「原文」。 */
export interface IndexDocument {
  id: string;
  title: string;
  source: string;
  text: string;
}

export interface IndexSummary {
  /** 已发布的版本号（0 = 还没发布过）。 */
  version: number;
  /** 是否有新版本正在构建：期间旧版本继续对外提供检索。 */
  building: boolean;
  builtAt: string;
  documents: number;
  chunks: number;
  model: string;
  dimensions: number;
  chunkSize: number;
  chunkOverlap: number;
}

export interface IndexSearchHit {
  chunkId: string;
  nodeId: string;
  title: string;
  source: string;
  excerpt: string;
  start: number;
  score: number;
  vectorScore: number;
  fusedScore: number;
}

/* ── 数值口径 ──────────────────────────────────────────────────────────── */

export function clampChunkSize(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_CHUNK.chunkSize;
  return Math.min(INDEX_LIMITS.chunkSize, Math.max(INDEX_LIMITS.minChunkSize, Math.round(number)));
}

export function clampChunkOverlap(value: unknown, chunkSize: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return Math.min(DEFAULT_CHUNK.chunkOverlap, Math.max(0, chunkSize - 1));
  const max = Math.min(INDEX_LIMITS.chunkOverlap, Math.max(0, chunkSize - 1));
  return Math.min(max, Math.max(0, Math.round(number)));
}

export function clampTopK(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_CHUNK.topK;
  return Math.min(INDEX_LIMITS.topK, Math.max(1, Math.round(number)));
}

/* ── 查询分词 ──────────────────────────────────────────────────────────── */

// 中日韩统一表意文字（含扩展 A）、日文假名、谚文：这三种文字不靠空格断词。
const CJK_CLASS = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af';
const CJK_RUN_RE = new RegExp(`[${CJK_CLASS}]`, 'u');
const WORD_RUN_RE = new RegExp(`[${CJK_CLASS}]+|[\\p{L}\\p{N}]+`, 'gu');

/**
 * 查询分词：拉丁词按空白/标点切，CJK 连写按二元组切（长串另外保留整串）。
 *
 * 「进程调度」→ `进程 / 程调 / 调度`，正文里只要有「进程」就能命中；
 * 整串也留着，标题里写全了的那种命中会多拿一份分（排序更靠前）。
 * `limit` 是硬上限：粘贴进来一大段文字也不会退化成全表扫描。
 */
export function queryTerms(query: unknown, limit = 24): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  const text = String(query ?? '').toLowerCase().normalize('NFKC');
  for (const piece of text.split(/[^\p{L}\p{N}]+/u)) {
    if (!piece) continue;
    for (const run of piece.match(WORD_RUN_RE) || []) {
      if (CJK_RUN_RE.test(run)) {
        const chars = Array.from(run);
        if (chars.length === 1) push(chars[0]);
        else {
          if (chars.length <= 8) push(run);
          for (let index = 0; index + 1 < chars.length; index += 1) push(chars[index] + chars[index + 1]);
        }
      } else {
        push(run.slice(0, 40));
      }
      if (terms.length >= limit) return terms.slice(0, limit);
    }
  }
  return terms.slice(0, limit);
}

/** 关键词分：标题命中一份算 3，正文命中算 1（块级与整篇共用一个口径）。 */
export function keywordScore(terms: string[], title: string, text: string): number {
  const head = String(title ?? '').toLowerCase();
  const body = String(text ?? '').toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (head.includes(term)) score += 3;
    if (body.includes(term)) score += 1;
  }
  return score;
}

/** 摘录：从第一个命中词往前 100 字起切，没有命中就从开头切。 */
export function excerptFrom(text: string, terms: string[], length = 480): string {
  const body = String(text ?? '');
  const lower = body.toLowerCase();
  const found = terms.map(term => lower.indexOf(term)).filter(index => index >= 0);
  const offset = found.length ? Math.max(0, Math.min(...found) - 100) : 0;
  return body.slice(offset, offset + length).trim();
}

/* ── 切块 ──────────────────────────────────────────────────────────────── */

/**
 * 按 `chunkSize` 切块、块间留 `chunkOverlap` 字重叠。
 * 收尾尽量落在段落或句子边界（别把一句话从中间劈开）；单段超过一整块时照切不误。
 */
export function chunkText(text: string, chunkSize = DEFAULT_CHUNK.chunkSize, chunkOverlap = DEFAULT_CHUNK.chunkOverlap): Array<{ text: string; start: number }> {
  const body = String(text ?? '');
  const chunks: Array<{ text: string; start: number }> = [];
  if (!body.trim()) return chunks;
  const size = clampChunkSize(chunkSize);
  const overlap = clampChunkOverlap(chunkOverlap, size);
  let start = 0;
  while (start < body.length && chunks.length < INDEX_LIMITS.chunks) {
    let end = Math.min(body.length, start + size);
    if (end < body.length) {
      const window = body.slice(start, end);
      const candidates = [window.lastIndexOf('\n\n'), window.lastIndexOf('。'), window.lastIndexOf('\n')];
      const boundary = Math.max(...candidates);
      if (boundary > size * 0.5) end = start + boundary + 1;
    }
    const piece = body.slice(start, end).trim();
    if (piece) chunks.push({ text: piece, start });
    if (end >= body.length) break;
    const next = end - overlap;
    start = next > start ? next : end;
  }
  return chunks;
}

/* ─────────────────────────────────────────────────────────────────────────
   落盘：一个知识库一个目录、多份版本文件、一份发布清单

   为什么要版本化：重建索引要重新切块、重算向量，长课件要几十秒。旧做法是
   「一个 `<scope>.json` 整体覆写」——写到一半崩了、或用户中途取消，手里就只剩
   半份索引，检索直接坏掉。现在改成：

     <DSH_HOME>/deepstudy/knowledge/<scope>/meta.json       发布清单（published / previous）
     <DSH_HOME>/deepstudy/knowledge/<scope>/version-N.json  每一版完整索引
     <DSH_HOME>/deepstudy/knowledge/<scope>/.cancel         取消标记（构建循环轮询它）

   构建时先把新版本写成 `version-(N+1).json`（`atomicPublishSync` 写临时文件再 rename），
   回读校验通过后才把 `meta.published` 指过去；中途取消或失败就删掉半成品、`meta` 不动，
   旧版本照旧可读——重建期间检索永远不会断。目录里留着上一版，新版本读不出来时回退。

   旧版的单文件 `<scope>.json` 在第一次被读到时自动迁移成 `version-1.json`，迁移完删掉旧文件。
   ───────────────────────────────────────────────────────────────────────── */

function indexRoot(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'knowledge');
}

/** 目录名沿用旧版的 sha1(workspace|libraryId) 前 24 位，迁移时能对上。 */
function indexScope(workspace: string, libraryId: string): string {
  return createHash('sha1').update(`${workspace || ''}|${libraryId || ''}`).digest('hex').slice(0, 24);
}

export function knowledgeIndexDir(workspace: string, libraryId: string): string {
  return path.join(indexRoot(), indexScope(workspace, libraryId));
}

/** 旧版单文件索引：只在迁移时读一次。 */
export function knowledgeIndexLegacyFile(workspace: string, libraryId: string): string {
  return path.join(indexRoot(), `${indexScope(workspace, libraryId)}.json`);
}

/** 发布清单：检索与卡片都先读它，再按 `published` 去读对应版本。 */
export function knowledgeIndexFile(workspace: string, libraryId: string): string {
  return path.join(knowledgeIndexDir(workspace, libraryId), 'meta.json');
}

export function knowledgeIndexVersionFile(workspace: string, libraryId: string, version: number): string {
  return path.join(knowledgeIndexDir(workspace, libraryId), `version-${version}.json`);
}

function indexCancelFile(workspace: string, libraryId: string): string {
  return path.join(knowledgeIndexDir(workspace, libraryId), '.cancel');
}

export interface KnowledgeIndexMeta {
  version: 1;
  libraryId: string;
  /** 当前对外提供读的版本号；0 = 还没发布过。 */
  published: number;
  /** 上一个发布版本：新版本读不出来时回退到它。 */
  previous: number;
  builtAt: string;
  documents: number;
  chunks: number;
  model: string;
  dimensions: number;
  chunkSize: number;
  chunkOverlap: number;
  /** 正在写的新版本；null = 没有构建在跑。 */
  building: { version: number; startedAt: string; phase: string; current: number; total: number } | null;
  updatedAt: string;
}

export interface KnowledgeIndexState {
  index: KnowledgeIndex;
  meta: KnowledgeIndexMeta;
}

const wholeNumber = (value: unknown, fallback = 0): number => (Number.isFinite(value) ? Math.max(0, Math.round(Number(value))) : fallback);

function parseMeta(raw: unknown, libraryId: string): KnowledgeIndexMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, any>;
  if (r.libraryId !== libraryId) return null;
  const building = r.building && typeof r.building === 'object'
    ? {
      version: wholeNumber(r.building.version),
      startedAt: typeof r.building.startedAt === 'string' ? r.building.startedAt : '',
      phase: typeof r.building.phase === 'string' ? r.building.phase : '',
      current: wholeNumber(r.building.current),
      total: wholeNumber(r.building.total),
    }
    : null;
  return {
    version: 1,
    libraryId,
    published: wholeNumber(r.published),
    previous: wholeNumber(r.previous),
    builtAt: typeof r.builtAt === 'string' ? r.builtAt : '',
    documents: wholeNumber(r.documents),
    chunks: wholeNumber(r.chunks),
    model: typeof r.model === 'string' ? r.model : '',
    dimensions: wholeNumber(r.dimensions),
    chunkSize: clampChunkSize(r.chunkSize),
    chunkOverlap: clampChunkOverlap(r.chunkOverlap, clampChunkSize(r.chunkSize)),
    building,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
  };
}

/** 读发布清单：文件不在 / 形状不认识都当「还没建索引」，不抛（检索入口每次都读）。 */
export function readIndexMeta(workspace: string, libraryId: string): KnowledgeIndexMeta | null {
  try {
    return parseMeta(JSON.parse(fs.readFileSync(knowledgeIndexFile(workspace, libraryId), 'utf8')), libraryId);
  } catch {
    return null;
  }
}

function writeIndexMeta(workspace: string, libraryId: string, meta: KnowledgeIndexMeta): void {
  fs.mkdirSync(knowledgeIndexDir(workspace, libraryId), { recursive: true });
  atomicPublishSync(knowledgeIndexFile(workspace, libraryId), `${JSON.stringify(meta, null, 2)}\n`);
}

function metaOf(index: KnowledgeIndex, published: number, previous: number, now = new Date().toISOString()): KnowledgeIndexMeta {
  return {
    version: 1,
    libraryId: index.libraryId,
    published,
    previous,
    builtAt: index.builtAt,
    documents: index.documents.length,
    chunks: index.chunks.length,
    model: index.model,
    dimensions: index.dimensions,
    chunkSize: index.chunkSize,
    chunkOverlap: index.chunkOverlap,
    building: null,
    updatedAt: now,
  };
}

function emptyMeta(libraryId: string, now = new Date().toISOString()): KnowledgeIndexMeta {
  return {
    version: 1,
    libraryId,
    published: 0,
    previous: 0,
    builtAt: '',
    documents: 0,
    chunks: 0,
    model: '',
    dimensions: 0,
    chunkSize: DEFAULT_CHUNK.chunkSize,
    chunkOverlap: DEFAULT_CHUNK.chunkOverlap,
    building: null,
    updatedAt: now,
  };
}

function parseIndex(raw: unknown): KnowledgeIndex | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, any>;
  if (r.version !== INDEX_VERSION || typeof r.libraryId !== 'string') return null;
  const chunks: KnowledgeChunk[] = (Array.isArray(r.chunks) ? r.chunks : [])
    .filter((chunk: any) => chunk && typeof chunk.id === 'string' && typeof chunk.text === 'string')
    .map((chunk: any) => ({
      id: chunk.id,
      nodeId: typeof chunk.nodeId === 'string' ? chunk.nodeId : '',
      title: typeof chunk.title === 'string' ? chunk.title : '',
      source: typeof chunk.source === 'string' ? chunk.source : '',
      start: Number.isFinite(chunk.start) ? chunk.start : 0,
      text: chunk.text,
      v: typeof chunk.v === 'string' ? chunk.v : '',
    }));
  const documents: KnowledgeDocument[] = (Array.isArray(r.documents) ? r.documents : [])
    .filter((doc: any) => doc && typeof doc.nodeId === 'string')
    .map((doc: any) => ({
      nodeId: doc.nodeId,
      title: typeof doc.title === 'string' ? doc.title : '',
      source: typeof doc.source === 'string' ? doc.source : '',
      chars: Number.isFinite(doc.chars) ? doc.chars : 0,
      chunks: Number.isFinite(doc.chunks) ? doc.chunks : 0,
    }));
  return {
    version: INDEX_VERSION,
    libraryId: r.libraryId,
    title: typeof r.title === 'string' ? r.title : '',
    model: typeof r.model === 'string' ? r.model : '',
    dimensions: Number.isFinite(r.dimensions) ? r.dimensions : 0,
    chunkSize: clampChunkSize(r.chunkSize),
    chunkOverlap: clampChunkOverlap(r.chunkOverlap, clampChunkSize(r.chunkSize)),
    builtAt: typeof r.builtAt === 'string' ? r.builtAt : '',
    documents,
    chunks,
  };
}

function readVersion(workspace: string, libraryId: string, version: number): KnowledgeIndex | null {
  if (!(version > 0)) return null;
  try {
    const index = parseIndex(JSON.parse(fs.readFileSync(knowledgeIndexVersionFile(workspace, libraryId, version), 'utf8')));
    return index && index.libraryId === libraryId ? index : null;
  } catch {
    return null;
  }
}

/** 旧版单文件 → version-1 + meta：迁移只做一次，迁移完删掉旧文件。 */
function migrateLegacyIndex(workspace: string, libraryId: string): KnowledgeIndexState | null {
  const legacy = knowledgeIndexLegacyFile(workspace, libraryId);
  let index: KnowledgeIndex | null = null;
  try {
    index = parseIndex(JSON.parse(fs.readFileSync(legacy, 'utf8')));
  } catch {
    return null;
  }
  if (!index || index.libraryId !== libraryId) return null;
  try {
    fs.mkdirSync(knowledgeIndexDir(workspace, libraryId), { recursive: true });
    atomicPublishSync(knowledgeIndexVersionFile(workspace, libraryId, 1), `${JSON.stringify(index)}\n`);
    writeIndexMeta(workspace, libraryId, metaOf(index, 1, 0));
    fs.unlinkSync(legacy);
  } catch {
    // 迁移写失败也把读到的旧索引交出去：这一次检索照常，下次读还会再试迁移。
  }
  return { index, meta: metaOf(index, 1, 0) };
}

/** 读索引 + 发布清单：published 读不出来就回退 previous，两个都不行才算「没建索引」。 */
export function readKnowledgeIndexState(workspace: string, libraryId: string): KnowledgeIndexState | null {
  const meta = readIndexMeta(workspace, libraryId);
  if (!meta) return migrateLegacyIndex(workspace, libraryId);
  const current = readVersion(workspace, libraryId, meta.published);
  if (current) return { index: current, meta };
  const fallback = readVersion(workspace, libraryId, meta.previous);
  if (fallback) return { index: fallback, meta };
  return null;
}

export function readKnowledgeIndex(workspace: string, libraryId: string): KnowledgeIndex | null {
  const state = readKnowledgeIndexState(workspace, libraryId);
  return state ? state.index : null;
}

export function indexSummary(index: KnowledgeIndex, extra: { version?: number; building?: boolean } = {}): IndexSummary {
  return {
    version: wholeNumber(extra.version),
    building: Boolean(extra.building),
    builtAt: index.builtAt,
    documents: index.documents.length,
    chunks: index.chunks.length,
    model: index.model,
    dimensions: index.dimensions,
    chunkSize: index.chunkSize,
    chunkOverlap: index.chunkOverlap,
  };
}

/* ── 版本发布 ──────────────────────────────────────────────────────────── */

function versionFiles(workspace: string, libraryId: string): number[] {
  try {
    return fs.readdirSync(knowledgeIndexDir(workspace, libraryId))
      .map(name => /^version-(\d+)\.json$/.exec(name))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map(match => Number(match[1]));
  } catch {
    return [];
  }
}

function removeVersionFile(workspace: string, libraryId: string, version: number): void {
  try { fs.unlinkSync(knowledgeIndexVersionFile(workspace, libraryId, version)); } catch {
    // 删不掉也不影响发布清单：它已经指回旧版本了。
  }
}

/** 新版本号：比已发布、上一版、磁盘上已有的都大，绝不覆盖一份读完的版本。 */
function beginBuild(workspace: string, libraryId: string): number {
  const meta = readIndexMeta(workspace, libraryId) || emptyMeta(libraryId);
  const version = Math.max(meta.published, meta.previous, ...versionFiles(workspace, libraryId), 0) + 1;
  const now = new Date().toISOString();
  writeIndexMeta(workspace, libraryId, {
    ...meta,
    building: { version, startedAt: now, phase: 'building', current: 0, total: 0 },
    updatedAt: now,
  });
  return version;
}

function clearBuilding(workspace: string, libraryId: string): void {
  const meta = readIndexMeta(workspace, libraryId);
  if (!meta || !meta.building) return;
  try {
    writeIndexMeta(workspace, libraryId, { ...meta, building: null, updatedAt: new Date().toISOString() });
  } catch {
    // 清标记失败不影响已发布版本：下次构建会再覆盖这一份清单。
  }
}

/** 只留 published / previous 两个版本文件，其余删掉（老版本没有回退价值）。 */
function pruneVersions(workspace: string, libraryId: string, published: number, previous: number): void {
  for (const version of versionFiles(workspace, libraryId)) {
    if (version === published || version === previous) continue;
    removeVersionFile(workspace, libraryId, version);
  }
}

/** 取消标记：构建循环每篇 / 每批检查一次，跨进程也能停。 */
export function requestIndexCancel(workspace: string, libraryId: string): void {
  try {
    fs.mkdirSync(knowledgeIndexDir(workspace, libraryId), { recursive: true });
    fs.writeFileSync(indexCancelFile(workspace, libraryId), `${new Date().toISOString()}\n`);
  } catch {
    // 写不进取消标记就靠任务里的 shouldCancel：两条路有一条通就够停。
  }
}

export function indexCancelRequested(workspace: string, libraryId: string): boolean {
  try {
    return fs.existsSync(indexCancelFile(workspace, libraryId));
  } catch {
    return false;
  }
}

export function clearIndexCancel(workspace: string, libraryId: string): void {
  try { fs.unlinkSync(indexCancelFile(workspace, libraryId)); } catch {
    // 没有标记本来就是清空后的状态。
  }
}

/* ── 建索引 ────────────────────────────────────────────────────────────── */

/** 建索引时可注入的钩子：进度回报、取消检查、发布前测试点。 */
export interface BuildIndexHooks {
  fetchImpl?: typeof fetch;
  /** 进度回报：分块按篇、向量按批、写盘一次（界面进度条用，节流交给调用方）。 */
  onProgress?: (progress: { phase: 'chunk' | 'embed' | 'write'; current: number; total: number }) => void;
  /** 用户取消：每篇 / 每批检查一次，返回 true 就放弃这次构建，已发布版本原样保留。 */
  shouldCancel?: () => boolean;
  /** 新版本已落盘、发布清单还没改之前调一次（验证「重建期间旧索引仍可读」）。 */
  beforePublish?: () => void;
}

export interface BuildIndexInput {
  workspace: string;
  libraryId: string;
  title: string;
  documents: IndexDocument[];
  chunkSize?: number;
  chunkOverlap?: number;
  /** 没有可用向量模型时传 null：仍然建块级关键词索引。 */
  target?: EmbedTarget | null;
  options?: BuildIndexHooks;
}

export interface BuildIndexResult {
  /** 取消时是 null：这一趟没有发布新版本，旧版本继续对外提供检索。 */
  index: KnowledgeIndex | null;
  summary: IndexSummary | null;
  /** 向量服务失败时会重建成关键词索引，这里带回 `vector-failed`。 */
  warning: string;
  cancelled: boolean;
  /** 新发布（或取消时未发布）的版本号。 */
  version: number;
}

/**
 * 建索引：切块 → （有模型就）向量化 → 写新版本 → 发布。
 *
 * 向量服务失败**不挡建索引**：退回关键词索引并带 `warning`，界面照实说
 * 「这次没算上语义」，检索仍然可用。文档一篇都没有时也照建（空索引），
 * 界面据此显示「0 篇」，而不是把「没导入」误报成「索引坏了」。
 *
 * 取消只停这一趟：`meta` 不动、半成品版本文件删掉，检索照旧读旧版本。
 */
export async function buildKnowledgeIndex(input: BuildIndexInput): Promise<BuildIndexResult> {
  const options = input.options || {};
  const workspace = input.workspace;
  const libraryId = input.libraryId;
  const report = (phase: 'chunk' | 'embed' | 'write', current: number, total: number) => {
    if (!options.onProgress) return;
    try { options.onProgress({ phase, current, total }); } catch {
      // 进度回报是旁路，坏掉不能挡建索引。
    }
  };
  const cancelled = () => indexCancelRequested(workspace, libraryId) || Boolean(options.shouldCancel && options.shouldCancel());
  const chunkSize = clampChunkSize(input.chunkSize);
  const chunkOverlap = clampChunkOverlap(input.chunkOverlap, chunkSize);
  const documents: KnowledgeDocument[] = [];
  const chunks: KnowledgeChunk[] = [];
  const version = beginBuild(workspace, libraryId);
  const abort = (): BuildIndexResult => {
    clearBuilding(workspace, libraryId);
    clearIndexCancel(workspace, libraryId);
    return { index: null, summary: null, warning: '', cancelled: true, version: 0 };
  };
  try {
    let model = '';
    let dimensions = 0;
    let warning = '';
    const list = input.documents.slice(0, INDEX_LIMITS.documents);
    for (const doc of list) {
      if (cancelled()) return abort();
      const text = String(doc.text ?? '');
      if (!text.trim()) continue;
      const pieces = chunkText(text, chunkSize, chunkOverlap);
      if (!pieces.length) continue;
      pieces.forEach((piece, order) => {
        chunks.push({
          id: `${doc.id}#${order}`,
          nodeId: doc.id,
          title: doc.title,
          source: doc.source,
          start: piece.start,
          text: piece.text,
          v: '',
        });
      });
      documents.push({ nodeId: doc.id, title: doc.title, source: doc.source, chars: text.length, chunks: pieces.length });
      report('chunk', documents.length, list.length);
    }
    const target = input.target || null;
    if (target && target.model && chunks.length) {
      report('embed', 0, chunks.length);
      try {
        const vectors = await embedCached(target, workspace, chunks.map(chunk => chunk.text), options);
        if (cancelled()) return abort();
        chunks.forEach((chunk, order) => {
          const vector = vectors[order];
          if (vector && vector.length) chunk.v = encodeVector(vector);
        });
        model = target.model;
        dimensions = vectors[0] ? vectors[0].length : 0;
      } catch {
        warning = 'vector-failed';
        for (const chunk of chunks) chunk.v = '';
      }
      report('embed', chunks.length, chunks.length);
    }
    if (cancelled()) return abort();
    const index: KnowledgeIndex = {
      version: INDEX_VERSION,
      libraryId: input.libraryId,
      title: input.title,
      model,
      dimensions,
      chunkSize,
      chunkOverlap,
      builtAt: new Date().toISOString(),
      documents,
      chunks,
    };
    report('write', 0, 1);
    if (options.beforePublish) options.beforePublish();
    const versionFile = knowledgeIndexVersionFile(workspace, libraryId, version);
    fs.mkdirSync(path.dirname(versionFile), { recursive: true });
    atomicPublishSync(versionFile, `${JSON.stringify(index)}\n`);
    // 回读校验：写坏 / 截断的版本文件绝不发布。
    const written = readVersion(workspace, libraryId, version);
    if (!written || written.chunks.length !== chunks.length) throw new Error('index-verify-failed');
    if (cancelled()) {
      removeVersionFile(workspace, libraryId, version);
      return abort();
    }
    const meta = readIndexMeta(workspace, libraryId) || emptyMeta(libraryId);
    writeIndexMeta(workspace, libraryId, metaOf(index, version, meta.published));
    pruneVersions(workspace, libraryId, version, meta.published);
    clearIndexCancel(workspace, libraryId);
    report('write', 1, 1);
    return { index, summary: indexSummary(index, { version, building: false }), warning, cancelled: false, version };
  } catch (error) {
    removeVersionFile(workspace, libraryId, version);
    clearBuilding(workspace, libraryId);
    clearIndexCancel(workspace, libraryId);
    throw error;
  }
}

/* ── 块级检索 ──────────────────────────────────────────────────────────── */

export interface SearchIndexInput {
  workspace: string;
  query: string;
  topK?: number;
  /** hybrid = 关键词 + 向量融合；vector = 只按语义排（没模型就明说，不偷偷退回关键词）。 */
  profile?: 'hybrid' | 'vector';
  /** 两路候选各放大几倍再融合（DeepTutor 同名参数，默认 2）。 */
  vectorMultiplier?: number;
  keywordMultiplier?: number;
  /** 第二遍重排：none = 按融合分，keyword = 按关键词命中重排（本机没有模型重排）。 */
  rerank?: 'none' | 'keyword';
  rerankTopK?: number;
  /** 与索引里记的模型一致才会走向量：换模型后旧向量没有可比性。 */
  target?: EmbedTarget | null;
  options?: { fetchImpl?: typeof fetch };
}

export interface SearchIndexResult {
  hits: IndexSearchHit[];
  mode: 'keyword' | 'hybrid';
  /** `vector-required` = 选了向量画像但没有可用模型；`vector-failed` = 请求失败后退回关键词。 */
  warning: string;
}

const RRF_K = 60;

const clampMultiplier = (value: unknown): number => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 2;
  return Math.min(10, Math.max(1, Math.round(number)));
};

const clampRerankTopK = (value: unknown): number => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 50;
  return Math.min(100, Math.max(1, Math.round(number)));
};

/**
 * 块级检索，三条路：
 * 1. `vector` 画像：只按余弦排；没有可用模型/没有向量就返回空 + `vector-required`；
 * 2. `hybrid` 画像：向量与关键词各取「topK × 倍率」个候选，按 RRF 融合（参考 DeepTutor 的融合方式）；
 * 3. `rerank: 'keyword'`：对融合后的前 `rerankTopK` 个候选再按关键词分排一遍（本机只有这种重排）。
 */
export async function searchKnowledgeIndex(index: KnowledgeIndex, input: SearchIndexInput): Promise<SearchIndexResult> {
  const query = String(input.query ?? '').trim();
  const topK = clampTopK(input.topK);
  const profile = input.profile === 'vector' ? 'vector' : 'hybrid';
  const vectorPool = Math.max(topK, topK * clampMultiplier(input.vectorMultiplier));
  const keywordPool = Math.max(topK, topK * clampMultiplier(input.keywordMultiplier));
  const rerankTopK = Math.max(topK, clampRerankTopK(input.rerankTopK));
  const terms = queryTerms(query);
  const byId = new Map(index.chunks.map(chunk => [chunk.id, chunk]));

  // 每一块的分数先各算一遍：向量分与关键词分（两路都要，重排时还要用关键词分）。
  const keywordScores = new Map<string, number>();
  for (const chunk of index.chunks) {
    const score = keywordScore(terms, chunk.title, chunk.text);
    if (score) keywordScores.set(chunk.id, score);
  }

  const vectorScores = new Map<string, number>();
  let warning = '';
  const target = input.target || null;
  if (target && index.model && index.model === target.model && query) {
    try {
      const [queryVector] = await embedCached(target, input.workspace, [query], input.options || {});
      for (const chunk of index.chunks) {
        const vector = decodeVector(chunk.v);
        if (!vector || !vector.length) continue;
        vectorScores.set(chunk.id, Math.max(0, cosineSimilarity(queryVector, vector)));
      }
    } catch {
      warning = 'vector-failed';
    }
  }

  const vectorRanked = [...vectorScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, vectorPool)
    .map(([chunkId]) => chunkId);
  const keywordRanked = [...keywordScores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, keywordPool)
    .map(([chunkId]) => chunkId);

  if (profile === 'vector') {
    if (!vectorRanked.length) {
      // 选了「只看向量」却没有向量可用：说清楚，不要拿关键词结果冒充。
      return { hits: [], mode: 'keyword', warning: warning || 'vector-required' };
    }
    const ordered = input.rerank === 'keyword'
      ? vectorRanked.slice().sort((a, b) => (keywordScores.get(b) || 0) - (keywordScores.get(a) || 0))
      : vectorRanked;
    return { hits: buildHits(ordered.slice(0, topK), byId, terms, keywordScores, vectorScores, null), mode: 'hybrid', warning };
  }

  // hybrid：RRF 融合两路候选（名次越靠前分越高），融合分归一化到 0–1 便于界面读。
  const fused = new Map<string, number>();
  const addRank = (chunkId: string, rank: number) => {
    fused.set(chunkId, (fused.get(chunkId) || 0) + 1 / (RRF_K + rank + 1));
  };
  vectorRanked.forEach((chunkId, rank) => addRank(chunkId, rank));
  keywordRanked.forEach((chunkId, rank) => addRank(chunkId, rank));
  const maxFused = Math.max(0, ...fused.values()) || 1;
  let ordered = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([chunkId]) => chunkId);
  if (input.rerank === 'keyword') {
    ordered = ordered.slice(0, rerankTopK).sort((a, b) => {
      const diff = (keywordScores.get(b) || 0) - (keywordScores.get(a) || 0);
      return diff || (fused.get(b) || 0) - (fused.get(a) || 0);
    });
  }
  return { hits: buildHits(ordered.slice(0, topK), byId, terms, keywordScores, vectorScores, (chunkId) => (fused.get(chunkId) || 0) / maxFused), mode: vectorRanked.length ? 'hybrid' : 'keyword', warning };
}

function buildHits(
  ids: string[],
  byId: Map<string, KnowledgeChunk>,
  terms: string[],
  keywordScores: Map<string, number>,
  vectorScores: Map<string, number>,
  fusedOf: ((chunkId: string) => number) | null,
): IndexSearchHit[] {
  return ids.flatMap(chunkId => {
    const chunk = byId.get(chunkId);
    if (!chunk) return [];
    return [{
      chunkId,
      nodeId: chunk.nodeId,
      title: chunk.title,
      source: chunk.source,
      excerpt: excerptFrom(chunk.text, terms),
      start: chunk.start,
      score: keywordScores.get(chunkId) || 0,
      vectorScore: Number((vectorScores.get(chunkId) || 0).toFixed(4)),
      fusedScore: Number((fusedOf ? fusedOf(chunkId) : (vectorScores.get(chunkId) || 0)).toFixed(4)),
    }];
  });
}

/** 索引与当前设置是否对得上；对不上界面提示「需要重建」，检索照旧可用。 */
export function indexIsStale(index: KnowledgeIndex, settings: { chunkSize: number; chunkOverlap: number }, targetModel: string): boolean {
  if (index.chunkSize !== settings.chunkSize || index.chunkOverlap !== settings.chunkOverlap) return true;
  if (targetModel && index.model && index.model !== targetModel) return true;
  return false;
}
