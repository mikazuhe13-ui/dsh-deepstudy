/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 知识库（建库、导入文档、引擎清单）

   一个知识库就是学习区里的一个科目目录（`.learning/subjects/<slug>/`）：
   建库 = 建目录 + 空大纲，导入 = 往 lessons/ 里写一篇并往大纲里补一个节点。
   这样「知识库」与「课程」共用同一套读盘（lib/library.ts），检索、答疑、
   回课程原文都不用再写第二套。

   建库表单里的分块/重叠/返回条数/引擎是**索引参数**，不属于课程内容，
   所以落在 `<DSH_HOME>/deepstudy/knowledge-libraries.json`（插件私有），
   不往学生的学习区仓库里写。

   引擎只接本机能真跑的两条（关键词、向量），云端与外部引擎照实标「未接入」——
   界面可以先把位置摆出来，但不假装就绪。
   ───────────────────────────────────────────────────────────────────────── */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { readLibrary } from '../library.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { DEFAULT_CHUNK, clampChunkOverlap, clampChunkSize, clampTopK } from './knowledge-index.ts';
import { extractPdfText } from './pdf-text.ts';
import { retrievalTarget } from './retrieval.ts';
import type { RetrievalConfig } from './retrieval.ts';
import { LoopError } from './store.ts';

export const LIBRARY_LIMITS = Object.freeze({
  title: 60,
  files: 20,
  fileBytes: 50 * 1024 * 1024,
  libraries: 60,
});

export const KNOWLEDGE_ENGINES = ['local-keyword', 'local-vector', 'pageindex-cloud', 'pageindex-oss', 'graphrag', 'tencent-ima', 'weknora', 'kiwix'] as const;
export type KnowledgeEngineId = typeof KNOWLEDGE_ENGINES[number];

/** 一个知识库的索引参数（界面上「创建知识库」表单存下来的那一份）。 */
export interface KnowledgeLibraryRecord {
  id: string;
  title: string;
  engine: KnowledgeEngineId;
  /** null = 跟随引擎级全局设置（建库表单留空就是这种）。 */
  chunkSize: number | null;
  chunkOverlap: number | null;
  topK: number | null;
  modelId: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeRegistry {
  version: 1;
  libraries: KnowledgeLibraryRecord[];
}

/** 引擎级全局设置（对齐 DeepTutor 的「检索与分块」一页）：改检索参数下次查询生效，改分块下次重建生效。 */
export interface KnowledgeEngineSettings {
  profile: 'hybrid' | 'vector';
  topK: number;
  vectorMultiplier: number;
  keywordMultiplier: number;
  rerank: 'none' | 'keyword';
  rerankTopK: number;
  chunkSize: number;
  chunkOverlap: number;
  vectorIndex: 'flat';
  updatedAt: string;
}

export const ENGINE_DEFAULTS: KnowledgeEngineSettings = Object.freeze({
  profile: 'hybrid' as const,
  topK: 5,
  vectorMultiplier: 2,
  keywordMultiplier: 2,
  rerank: 'none' as const,
  rerankTopK: 50,
  chunkSize: DEFAULT_CHUNK.chunkSize,
  chunkOverlap: DEFAULT_CHUNK.chunkOverlap,
  vectorIndex: 'flat' as const,
  updatedAt: '',
});

export const ENGINE_LIMITS = Object.freeze({
  topK: { min: 1, max: 50 },
  multiplier: { min: 1, max: 10 },
  rerankTopK: { min: 1, max: 100 },
});

/** 一个知识库实际生效的参数 = 引擎级全局 ⊕ 每库覆盖。 */
export interface ResolvedKnowledgeSettings {
  id: string;
  title: string;
  engine: KnowledgeEngineId;
  modelId: string;
  profile: 'hybrid' | 'vector';
  chunkSize: number;
  chunkOverlap: number;
  topK: number;
  vectorMultiplier: number;
  keywordMultiplier: number;
  rerank: 'none' | 'keyword';
  rerankTopK: number;
  vectorIndex: 'flat';
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEngineConnection {
  baseUrl: string;
  apiKey: string;
  model: string;
  knowledgeBaseId: string;
  pythonPath: string;
  zimPath: string;
  updatedAt: string;
}

export interface KnowledgeEngineConnectionView {
  baseUrl: string;
  model: string;
  knowledgeBaseId: string;
  pythonPath: string;
  zimPath: string;
  hasKey: boolean;
  updatedAt: string;
}

export interface KnowledgeEngineView {
  id: KnowledgeEngineId;
  status: 'ready' | 'needs-config' | 'unavailable';
  detail: string;
  configured: boolean;
  connection: KnowledgeEngineConnectionView | null;
  /** 需要密钥才能连上（云端 / 托管服务）。 */
  requiresKey: boolean;
  /** 需要装额外依赖或起一个服务端。 */
  requiresInstall: boolean;
  /** 需要先填服务地址 / 授权，才算配置完。 */
  setupRequired: boolean;
  /** 这个引擎支持哪些检索方式；空数组 = 不参与检索、只摆位置。 */
  supports: string[];
}

/* ── 参数归一 ──────────────────────────────────────────────────────────── */

const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function engineOf(value: unknown): KnowledgeEngineId {
  return KNOWLEDGE_ENGINES.includes(value as KnowledgeEngineId) ? value as KnowledgeEngineId : 'local-keyword';
}

/** 留空 = 跟随全局：只有显式给了有效数字才算覆盖。 */
function optionalChunkSize(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? clampChunkSize(number) : null;
}

function optionalChunkOverlap(value: unknown, chunkSize: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? clampChunkOverlap(number, chunkSize) : null;
}

function optionalTopK(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? clampTopK(number) : null;
}

function normalizeRecord(raw: any, fallbackId = ''): KnowledgeLibraryRecord | null {
  const id = text(raw && raw.id, 80) || fallbackId;
  if (!id) return null;
  const chunkSize = optionalChunkSize(raw && raw.chunkSize);
  return {
    id,
    title: text(raw && raw.title, LIBRARY_LIMITS.title) || id,
    engine: engineOf(raw && raw.engine),
    chunkSize,
    chunkOverlap: optionalChunkOverlap(raw && raw.chunkOverlap, chunkSize || DEFAULT_CHUNK.chunkSize),
    topK: optionalTopK(raw && raw.topK),
    modelId: text(raw && raw.modelId, 40),
    createdAt: text(raw && raw.createdAt, 40),
    updatedAt: text(raw && raw.updatedAt, 40),
  };
}

/* ── 登记表 ────────────────────────────────────────────────────────────── */

export function knowledgeRegistryFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'knowledge-libraries.json');
}

export function readKnowledgeRegistry(file: string = knowledgeRegistryFile()): KnowledgeRegistry {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const seen = new Set<string>();
    const libraries = (Array.isArray(raw && raw.libraries) ? raw.libraries : [])
      .map((item: any) => normalizeRecord(item))
      .filter((item: KnowledgeLibraryRecord | null): item is KnowledgeLibraryRecord => {
        if (!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .slice(0, LIBRARY_LIMITS.libraries);
    return { version: 1, libraries };
  } catch {
    return { version: 1, libraries: [] };
  }
}

export function saveKnowledgeRegistry(registry: KnowledgeRegistry, file: string = knowledgeRegistryFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicPublishSync(file, `${JSON.stringify({ version: 1, libraries: registry.libraries }, null, 2)}\n`);
}

/* ── 引擎级全局设置（检索与分块）──────────────────────────────────────── */

export function engineSettingsFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'knowledge-engines.json');
}

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
};

function profileOf(value: unknown, fallback: 'hybrid' | 'vector'): 'hybrid' | 'vector' {
  return value === 'vector' || value === 'hybrid' ? value : fallback;
}

function rerankOf(value: unknown, fallback: 'none' | 'keyword'): 'none' | 'keyword' {
  return value === 'keyword' || value === 'none' ? value : fallback;
}

export function normalizeEngineSettings(raw: any, fallback: KnowledgeEngineSettings = ENGINE_DEFAULTS): KnowledgeEngineSettings {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const chunkSize = clampChunkSize(r.chunkSize === undefined ? fallback.chunkSize : r.chunkSize);
  return {
    profile: profileOf(r.profile, fallback.profile),
    topK: clampInt(r.topK === undefined ? fallback.topK : r.topK, fallback.topK, ENGINE_LIMITS.topK.min, ENGINE_LIMITS.topK.max),
    vectorMultiplier: clampInt(r.vectorMultiplier === undefined ? fallback.vectorMultiplier : r.vectorMultiplier, fallback.vectorMultiplier, ENGINE_LIMITS.multiplier.min, ENGINE_LIMITS.multiplier.max),
    keywordMultiplier: clampInt(r.keywordMultiplier === undefined ? fallback.keywordMultiplier : r.keywordMultiplier, fallback.keywordMultiplier, ENGINE_LIMITS.multiplier.min, ENGINE_LIMITS.multiplier.max),
    rerank: rerankOf(r.rerank, fallback.rerank),
    rerankTopK: clampInt(r.rerankTopK === undefined ? fallback.rerankTopK : r.rerankTopK, fallback.rerankTopK, ENGINE_LIMITS.rerankTopK.min, ENGINE_LIMITS.rerankTopK.max),
    chunkSize,
    chunkOverlap: clampChunkOverlap(r.chunkOverlap === undefined ? fallback.chunkOverlap : r.chunkOverlap, chunkSize),
    // 目前只有 flat（全量余弦）；hnsw 没有近似图实现，传进来也回落 flat，不假装有。
    vectorIndex: 'flat',
    updatedAt: text(r.updatedAt, 40) || fallback.updatedAt,
  };
}

/** 读引擎级设置：文件不在 / 坏掉都当默认值，绝不抛（每次检索都要读）。 */
export function readEngineSettings(file: string = engineSettingsFile()): KnowledgeEngineSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 落盘形状是 `{ version, settings }`：这里拆开，别把外层当设置读。
    return normalizeEngineSettings(raw && raw.settings ? raw.settings : raw);
  } catch {
    return { ...ENGINE_DEFAULTS };
  }
}

/** 保存引擎级设置：只合并传进来的字段，落盘 0600 之外的原子写由 atomicPublishSync 保证。 */
export function saveEngineSettings(patch: any, now = new Date().toISOString()): KnowledgeEngineSettings {
  const base = readEngineSettings();
  const next = normalizeEngineSettings({ ...base, ...(patch && typeof patch === 'object' ? patch : {}), updatedAt: now }, base);
  fs.mkdirSync(path.dirname(engineSettingsFile()), { recursive: true });
  atomicPublishSync(engineSettingsFile(), `${JSON.stringify({ version: 1, settings: next }, null, 2)}\n`);
  return next;
}

/** 生效参数 = 全局 ⊕ 每库覆盖；老记录里写死的数照旧覆盖，留空的跟随全局。 */
export function knowledgeSettingsFor(id: string, title = ''): ResolvedKnowledgeSettings {
  const global = readEngineSettings();
  const found = readKnowledgeRegistry().libraries.find(item => item.id === id);
  const chunkSize = found && found.chunkSize !== null ? found.chunkSize : global.chunkSize;
  return {
    id,
    title: title || (found ? found.title : id),
    // 默认「本机向量」：没配模型时建索引自动退化成块级关键词，行为与旧版一致，
    // 配好了就自动用上语义——不用让人再回来改一次引擎。
    engine: found ? found.engine : 'local-vector',
    modelId: found ? found.modelId : '',
    profile: global.profile,
    chunkSize,
    chunkOverlap: found && found.chunkOverlap !== null ? found.chunkOverlap : Math.min(global.chunkOverlap, Math.max(0, chunkSize - 1)),
    topK: found && found.topK !== null ? found.topK : global.topK,
    vectorMultiplier: global.vectorMultiplier,
    keywordMultiplier: global.keywordMultiplier,
    rerank: global.rerank,
    rerankTopK: global.rerankTopK,
    vectorIndex: global.vectorIndex,
    createdAt: found ? found.createdAt : '',
    updatedAt: found ? found.updatedAt : '',
  };
}

/** 写回某个知识库的参数（新建、关联已有、表单改参数都走这里）。 */
export function upsertKnowledgeSettings(patch: Partial<KnowledgeLibraryRecord> & { id: string }, now = new Date().toISOString()): KnowledgeLibraryRecord {
  const registry = readKnowledgeRegistry();
  const existing = registry.libraries.find(item => item.id === patch.id);
  const base = existing || normalizeRecord({ ...knowledgeSettingsFor(patch.id), createdAt: now })!;
  const chunkSize = patch.chunkSize === undefined ? base.chunkSize : optionalChunkSize(patch.chunkSize);
  const next: KnowledgeLibraryRecord = {
    ...base,
    ...(patch.title === undefined ? {} : { title: text(patch.title, LIBRARY_LIMITS.title) || base.title }),
    engine: patch.engine === undefined ? base.engine : engineOf(patch.engine),
    chunkSize,
    chunkOverlap: patch.chunkOverlap === undefined
      ? base.chunkOverlap
      : optionalChunkOverlap(patch.chunkOverlap, chunkSize || DEFAULT_CHUNK.chunkSize),
    topK: patch.topK === undefined ? base.topK : optionalTopK(patch.topK),
    modelId: patch.modelId === undefined ? base.modelId : text(patch.modelId, 40),
    createdAt: base.createdAt || now,
    updatedAt: now,
  };
  const libraries = registry.libraries.filter(item => item.id !== next.id);
  // 新登记的排前面：界面上最近建的那张卡片应该在左边。
  libraries.unshift(next);
  saveKnowledgeRegistry({ version: 1, libraries: libraries.slice(0, LIBRARY_LIMITS.libraries) });
  return next;
}

/* ── 引擎清单 ──────────────────────────────────────────────────────────── */

/**
 * 引擎目录：一条 = 一张卡片。
 *
 * 状态是**算出来的**，不是写死的常量：本机两条按嵌入模型是否启用判定；
 * 云端 / 外部引擎本插件还没有对应的客户端，一律 `unavailable`（界面说「未接入」，
 * 不说「未安装」），但把 requiresKey / requiresInstall / setupRequired 照实带出去，
 * 让界面能说清「接它需要什么」。
 */
export function knowledgeEngineConnectionsFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'knowledge-engine-connections.json');
}

const CONNECTION_ENGINES = KNOWLEDGE_ENGINES.filter(id => id !== 'local-keyword' && id !== 'local-vector');
const CONNECTION_LIMITS = { baseUrl: 500, apiKey: 600, model: 200, knowledgeBaseId: 160, pythonPath: 500, zimPath: 500 };

function normalizeConnection(raw: any): KnowledgeEngineConnection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = (key: keyof typeof CONNECTION_LIMITS) => text(raw[key], CONNECTION_LIMITS[key]);
  return {
    baseUrl: clean('baseUrl'), apiKey: clean('apiKey'), model: clean('model'),
    knowledgeBaseId: clean('knowledgeBaseId'), pythonPath: clean('pythonPath'), zimPath: clean('zimPath'),
    updatedAt: text(raw.updatedAt, 40),
  };
}

export function readKnowledgeEngineConnections(file: string = knowledgeEngineConnectionsFile()): Record<string, KnowledgeEngineConnection> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const source = raw && raw.connections && typeof raw.connections === 'object' ? raw.connections : {};
    return Object.fromEntries(CONNECTION_ENGINES.map(id => [id, normalizeConnection(source[id])]).filter(([, value]) => value));
  } catch { return {}; }
}

function connectionView(connection: KnowledgeEngineConnection | null): KnowledgeEngineConnectionView | null {
  if (!connection) return null;
  return { baseUrl: connection.baseUrl, model: connection.model, knowledgeBaseId: connection.knowledgeBaseId,
    pythonPath: connection.pythonPath, zimPath: connection.zimPath, hasKey: Boolean(connection.apiKey), updatedAt: connection.updatedAt };
}

export function saveKnowledgeEngineConnection(engineId: unknown, patch: any, now = new Date().toISOString()): KnowledgeEngineConnectionView {
  if (!CONNECTION_ENGINES.includes(engineId as any)) throw new LoopError(400, 'knowledge-engine', '这个引擎不支持连接配置。');
  const current = readKnowledgeEngineConnections();
  const base = current[engineId as string] || { baseUrl: '', apiKey: '', model: '', knowledgeBaseId: '', pythonPath: '', zimPath: '', updatedAt: '' };
  const next = normalizeConnection({ ...base, ...(patch && typeof patch === 'object' ? patch : {}), updatedAt: now });
  if (!next) throw new LoopError(400, 'knowledge-engine-config', '连接配置必须是对象。');
  fs.mkdirSync(path.dirname(knowledgeEngineConnectionsFile()), { recursive: true });
  const connections = { ...current, [engineId as string]: next };
  atomicPublishSync(knowledgeEngineConnectionsFile(), `${JSON.stringify({ version: 1, connections }, null, 2)}\n`);
  return connectionView(next)!;
}

export function knowledgeEngines(config: RetrievalConfig | null | undefined): KnowledgeEngineView[] {
  const target = retrievalTarget(config);
  const connections = readKnowledgeEngineConnections();
  const notWired = (id: KnowledgeEngineId) => ({ status: 'unavailable' as const, detail: 'not-connected', configured: Boolean(connections[id]), connection: connectionView(connections[id] || null) });
  return [
    {
      id: 'local-keyword', status: 'ready', detail: '', configured: true, connection: null,
      requiresKey: false, requiresInstall: false, setupRequired: false,
      supports: ['keyword'],
    },
    {
      id: 'local-vector', status: target ? 'ready' : 'needs-config', configured: Boolean(target), connection: null,
      detail: target ? `${target.name} · ${target.model}` : '',
      requiresKey: false, requiresInstall: false, setupRequired: !target,
      supports: ['hybrid', 'vector'],
    },
    {
      id: 'pageindex-cloud', ...notWired('pageindex-cloud'),
      requiresKey: true, requiresInstall: false, setupRequired: true,
      supports: [],
    },
    {
      id: 'pageindex-oss', ...notWired('pageindex-oss'),
      requiresKey: false, requiresInstall: true, setupRequired: true,
      supports: [],
    },
    {
      id: 'graphrag', ...notWired('graphrag'),
      requiresKey: false, requiresInstall: true, setupRequired: true,
      supports: [],
    },
    {
      id: 'tencent-ima', ...notWired('tencent-ima'),
      requiresKey: true, requiresInstall: false, setupRequired: true,
      supports: [],
    },
    {
      id: 'weknora', ...notWired('weknora'),
      requiresKey: true, requiresInstall: false, setupRequired: true,
      supports: [],
    },
    {
      id: 'kiwix', ...notWired('kiwix'),
      requiresKey: false, requiresInstall: true, setupRequired: true,
      supports: [],
    },
  ];
}

/* ── 建库 / 关联已有 ───────────────────────────────────────────────────── */

function subjectDir(workspace: string, slug: string): string {
  return path.join(workspace, '.learning', 'subjects', slug);
}

function subjectsDir(workspace: string): string {
  return path.join(workspace, '.learning', 'subjects');
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** 标题里的换行会毁掉 YAML / Markdown，统一压成空格。 */
function oneLine(value: string): string {
  return String(value).replace(/\s+/g, ' ').trim();
}

function yamlScalar(value: string): string {
  return JSON.stringify(oneLine(value));
}

function newSlug(workspace: string): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const slug = `kb-${randomBytes(3).toString('hex')}`;
    if (!isDirectory(subjectDir(workspace, slug))) return slug;
  }
  return `kb-${Date.now().toString(36)}`;
}

export interface CreateLibraryResult {
  id: string;
  title: string;
  created: boolean;
  settings: KnowledgeLibraryRecord;
}

/**
 * 建一个新知识库：科目目录 + 空大纲 + 空课件目录，再把索引参数登记下来。
 * 建出来的库在导入第一篇文档之前**不出现在课程列表**里（零节点科目照旧跳过），
 * 但知识中心按登记表认它，所以界面上一开始就能看到这张卡。
 */
export function createKnowledgeBase(workspace: string, input: any): CreateLibraryResult {
  const title = oneLine(text(input && input.title, LIBRARY_LIMITS.title));
  if (!title) throw new LoopError(400, 'library-title', '给知识库起个名字（1–60 字）。');
  if (!isDirectory(subjectsDir(workspace))) {
    throw new LoopError(409, 'library-workspace', '学习工作区还没建好（缺 .learning/subjects）。先在课程页建一门课，或跑一次安装。');
  }
  if (readKnowledgeRegistry().libraries.length >= LIBRARY_LIMITS.libraries) {
    throw new LoopError(409, 'library-full', `最多登记 ${LIBRARY_LIMITS.libraries} 个知识库。`);
  }
  const id = newSlug(workspace);
  const dir = subjectDir(workspace, id);
  fs.mkdirSync(path.join(dir, 'lessons'), { recursive: true });
  const now = new Date();
  fs.writeFileSync(path.join(dir, 'subject.yaml'), [
    `name: ${yamlScalar(title)}`,
    `slug: ${id}`,
    `created_at: ${now.toISOString().slice(0, 10)}`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'curriculum.yaml'), 'nodes: []\n');
  const settings = upsertKnowledgeSettings({
    id,
    title,
    engine: input && input.engine,
    // 表单留空 = 跟随引擎级全局（存 null），不要在建库那天把当时的全局值写死。
    chunkSize: input && input.chunkSize ? input.chunkSize : null,
    chunkOverlap: input && input.chunkOverlap ? input.chunkOverlap : null,
    topK: input && input.topK ? input.topK : null,
    modelId: input && input.modelId,
  }, now.toISOString());
  return { id, title, created: true, settings };
}

/** 「关联已有」：不改目录，只把某门已存在的科目登记成知识库并定下索引参数。 */
export function linkKnowledgeBase(workspace: string, input: any): CreateLibraryResult {
  const id = text(input && input.id, 80);
  if (!id) throw new LoopError(400, 'library-id', '要关联哪一门课？请带上科目 id。');
  if (/[\\/]/.test(id) || id.startsWith('.')) throw new LoopError(400, 'library-id', '这个科目 id 不合法。');
  const dir = subjectDir(workspace, id);
  if (!isDirectory(dir)) throw new LoopError(404, 'library-missing', '学习区里没有这个科目。');
  const subject = readLibrary({ workspace, isolateBrokenSubjects: true }).subjects.find(item => item.slug === id);
  const title = oneLine((input && text(input.title, LIBRARY_LIMITS.title)) || (subject && subject.name) || id);
  const settings = upsertKnowledgeSettings({
    id,
    title,
    engine: input && input.engine,
    chunkSize: input && input.chunkSize ? input.chunkSize : null,
    chunkOverlap: input && input.chunkOverlap ? input.chunkOverlap : null,
    topK: input && input.topK ? input.topK : null,
    modelId: input && input.modelId,
  });
  return { id, title, created: false, settings };
}

/* ── 导入文档 ──────────────────────────────────────────────────────────── */

export interface ImportedDocument {
  nodeId: string;
  title: string;
  source: string;
  chars: number;
}

export interface ImportResult {
  imported: ImportedDocument[];
  skipped: Array<{ name: string; reason: string }>;
}

function lessonNumber(name: string): number {
  const match = /^(\d+)/.exec(name);
  return match ? Number(match[1]) : 0;
}

function nextLessonNumber(lessonsDir: string): number {
  let max = 0;
  for (const name of fs.readdirSync(lessonsDir)) max = Math.max(max, lessonNumber(name));
  return max + 1;
}

function headingOf(markdown: string, fallback: string): string {
  for (const line of markdown.split(/\r?\n/)) {
    if (/^#\s+/.test(line)) return oneLine(line.replace(/^#\s+/, '')) || fallback;
  }
  return fallback;
}

/**
 * 往 `curriculum.yaml` 里补一个节点。
 *
 * 只做**插入**，不重写整份文件：学生手写的注释、别的键都原样留着。
 * 认三种常见形状——没有 nodes 键、`nodes: []` 行内空表、以及块列表（插到下一个顶层键之前）。
 */
export function appendCurriculumNode(fileText: string, node: { id: string; title: string }): string {
  const entry = [`  - id: ${node.id}`, `    title: ${yamlScalar(node.title)}`];
  const body = String(fileText || '');
  if (!body.trim()) return ['nodes:', ...entry, ''].join('\n');
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex(line => /^nodes\s*:\s*(.*)$/.test(line));
  if (at < 0) {
    const trimmed = body.replace(/\s*$/, '');
    return [trimmed, '', 'nodes:', ...entry, ''].join('\n');
  }
  const inline = /^nodes\s*:\s*(.*)$/.exec(lines[at])![1].trim();
  if (inline === '[]') {
    const next = lines.slice();
    next[at] = 'nodes:';
    next.splice(at + 1, 0, ...entry);
    return `${next.join('\n').replace(/\s*$/, '')}\n`;
  }
  // 块列表：往后找第一个顶层键（顶格、非注释），插到它前面；没有就补在文件末尾。
  let end = lines.length;
  for (let index = at + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || /^\s/.test(line) || /^#/.test(line)) continue;
    end = index;
    break;
  }
  const before = lines.slice(0, end).join('\n').replace(/\s*$/, '');
  const after = lines.slice(end).join('\n').replace(/\s*$/, '');
  const pieces = [before, ...entry];
  if (after) pieces.push('', after);
  return `${pieces.join('\n')}\n`;
}

/** 导入的文本先按扩展名取；PDF 另走 `pdf-text.ts`，读不出就把它记进 skipped。 */
function decodeUpload(name: string, base64: string): string {
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) throw new LoopError(400, 'file-empty', '这个文件是空的。');
  if (buffer.length > LIBRARY_LIMITS.fileBytes) throw new LoopError(413, 'file-too-large', '单个文件最多 50 MB。');
  if (/\.pdf$/i.test(name)) return extractPdfText(buffer);
  return buffer.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/**
 * 导入文档：每篇落成 `lessons/<NNNN>-doc-<NNNN>.md` 并在大纲里补一个节点。
 * 标题重名的按「更新」处理（覆盖正文，不重复加节点）——重复导入同一份文件不该长出两篇。
 */
export function importKnowledgeDocuments(workspace: string, libraryId: string, files: unknown, now = new Date()): ImportResult {
  const slug = text(libraryId, 80);
  if (!slug) throw new LoopError(400, 'library-id', '先选一个知识库。');
  const dir = subjectDir(workspace, slug);
  if (!isDirectory(dir)) throw new LoopError(404, 'library-missing', '这个知识库不在当前学习区里。');
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw new LoopError(400, 'files-empty', '先选要导入的文件。');
  if (list.length > LIBRARY_LIMITS.files) throw new LoopError(413, 'files-too-many', `一次最多导入 ${LIBRARY_LIMITS.files} 个文件。`);

  const lessonsDir = path.join(dir, 'lessons');
  fs.mkdirSync(lessonsDir, { recursive: true });
  const curriculumFile = path.join(dir, 'curriculum.yaml');
  let curriculum = fs.existsSync(curriculumFile) ? fs.readFileSync(curriculumFile, 'utf8') : '';
  const subject = readLibrary({ workspace, isolateBrokenSubjects: true }).subjects.find(item => item.slug === slug);
  const byTitle = new Map<string, any>((subject ? subject.nodes : []).map((node: any) => [String(node.title), node]));
  let number = nextLessonNumber(lessonsDir);

  const imported: ImportedDocument[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const item of list) {
    const name = oneLine(text(item && item.name, 200));
    const base64 = typeof (item && item.data) === 'string' ? item.data : '';
    if (!name || !base64) {
      skipped.push({ name: name || '(unnamed)', reason: 'file-empty' });
      continue;
    }
    if (!/\.(md|markdown|txt|pdf)$/i.test(name)) {
      skipped.push({ name, reason: 'file-type' });
      continue;
    }
    let body = '';
    try {
      body = decodeUpload(name, base64);
    } catch (error) {
      skipped.push({ name, reason: error instanceof LoopError ? error.code : 'file-unreadable' });
      continue;
    }
    const fallbackTitle = name.replace(/\.[^.]+$/, '');
    const heading = headingOf(body, fallbackTitle);
    const videoId = /^deepstudy-video-([a-f0-9]{16})\.md$/.exec(name)?.[1];
    // 视频只按工作台生成的来源标识更新，不能仅凭同名覆盖课程或旧资料。
    const existing = videoId
      ? [...byTitle.values()].find(node => String(node.id).endsWith(`-video-${videoId}`))
      : byTitle.get(heading);
    let title = existing?.title || heading;
    if (videoId && !existing) {
      for (let n = 2; byTitle.has(title); n++) title = `${heading} (${n})`;
    }
    const markdown = /^#\s+/.test(body) ? body : `# ${title}\n\n${body}`;
    if (existing) {
      // 同名文档按更新处理：沿用原来的课件文件名，只换正文。
      const fileName = existing.lesson ? String(existing.lesson).split('/').pop() : '';
      if (fileName) {
        fs.writeFileSync(path.join(lessonsDir, fileName), markdown.endsWith('\n') ? markdown : `${markdown}\n`);
        imported.push({ nodeId: String(existing.id), title, source: `${slug}/${fileName}`, chars: markdown.length });
        continue;
      }
    }
    const nodeId = `doc-${String(number).padStart(4, '0')}` + (videoId ? `-video-${videoId}` : '');
    const fileName = `${String(number).padStart(4, '0')}-${nodeId}.md`;
    fs.writeFileSync(path.join(lessonsDir, fileName), markdown.endsWith('\n') ? markdown : `${markdown}\n`);
    if (videoId) byTitle.set(title, { id: nodeId, title, lesson: fileName });
    curriculum = appendCurriculumNode(curriculum, { id: nodeId, title });
    fs.writeFileSync(curriculumFile, curriculum);
    imported.push({ nodeId, title, source: `${slug}/${fileName}`, chars: markdown.length });
    number += 1;
  }
  if (imported.length) {
    const settings = knowledgeSettingsFor(slug, subject ? subject.name : slug);
    upsertKnowledgeSettings({ id: slug, title: settings.title }, now.toISOString());
  }
  return { imported, skipped };
}
