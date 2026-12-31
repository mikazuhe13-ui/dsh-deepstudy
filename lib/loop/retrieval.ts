/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 嵌入模型与语义检索（OpenAI 兼容 embeddings）

   配置落点：`<DSH_HOME>/deepstudy/retrieval.json`——插件私有，**不进学习区目录**，
   免得把接口密钥混进学生的课程仓库。写入 0600 + 原子替换。
   一条模型 = 界面上的一张卡片；`defaultId` 决定检索时用谁，没设默认就用第一条。
   向量缓存：`<DSH_HOME>/deepstudy/embeddings/<workspace>-<model>.json`，
   只缓存算过的文本（按内容哈希），换模型/换维度自动另起一份。

   接口约定：POST `{baseUrl}/embeddings`，body `{ model, input, dimensions? }`，
   `Authorization: Bearer <key>`（本机 Ollama 之类可以不带 Key）。
   任何网络/格式错误都抛 LoopError，由调用方决定降级——检索不能因为向量服务挂了就整个失败。
   ───────────────────────────────────────────────────────────────────────── */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { LoopError } from './store.ts';

export const RETRIEVAL_VERSION = 2 as const;
export const RETRIEVAL_LIMITS = Object.freeze({
  models: 20,
  name: 80,
  provider: 60,
  baseUrl: 300,
  model: 120,
  apiKey: 600,
  dimensions: 4096,
  cacheEntries: 1200,
  batch: 32,
  timeoutMs: 20_000,
});

/** 一条嵌入模型（界面上的一张卡片）。 */
export interface RetrievalModel {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  dimensions: number;
  addedAt: string;
  updatedAt: string;
}

export interface RetrievalConfig {
  version: typeof RETRIEVAL_VERSION;
  enabled: boolean;
  defaultId: string;
  models: RetrievalModel[];
  updatedAt: string;
}

/** 回给界面的模型形状：**不带** apiKey 原文，只说有没有存过。 */
export interface RetrievalModelView {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  dimensions: number;
  hasKey: boolean;
  addedAt: string;
  updatedAt: string;
}

export interface RetrievalView {
  enabled: boolean;
  defaultId: string;
  models: RetrievalModelView[];
  updatedAt: string;
}

/** 真正发请求要的最小形状：一条已解析好的模型。 */
export interface EmbedTarget {
  baseUrl: string;
  model: string;
  apiKey: string;
  dimensions: number;
}

export interface RetrievalOpResult {
  ok: boolean;
  code?: string;
  message?: string;
  config: RetrievalConfig;
  changed: boolean;
  /** 这次改动落到的那条模型（`add` 用它回传新 id）。 */
  model?: RetrievalModel;
}

interface ModelFields {
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  dimensions: number;
}

const charCount = (s: string) => [...s].length;
const hasField = (input: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(input, key);

export function retrievalConfigFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'retrieval.json');
}

function retrievalCacheDir(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'embeddings');
}

export function emptyRetrievalConfig(): RetrievalConfig {
  return { version: RETRIEVAL_VERSION, enabled: false, defaultId: '', models: [], updatedAt: '' };
}

/** 地址去掉末尾斜杠；已经是 `/embeddings` 的整条地址原样保留。 */
export function normalizeBaseUrl(value: string): string {
  const raw = value.trim().replace(/\/+$/, '');
  if (!raw) return '';
  return raw;
}

/** 真正的请求地址：填到 `/v1` 或 `/v1/` 时补 `/embeddings`；填整条接口地址时照用。 */
export function embeddingEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  return /\/embeddings$/i.test(base) ? base : `${base}/embeddings`;
}

/* ── 读配置 ───────────────────────────────────────────────────────────── */

const cleanText = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function cleanDimensions(value: unknown): number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= RETRIEVAL_LIMITS.dimensions
    ? (value as number) : 0;
}

function parseModel(raw: unknown, index: number): RetrievalModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const model = cleanText(r.model, RETRIEVAL_LIMITS.model);
  const baseUrl = normalizeBaseUrl(cleanText(r.baseUrl, RETRIEVAL_LIMITS.baseUrl));
  if (!model && !baseUrl) return null;
  return {
    id: cleanText(r.id, 40) || `m${index + 1}`,
    name: cleanText(r.name, RETRIEVAL_LIMITS.name) || model,
    provider: cleanText(r.provider, RETRIEVAL_LIMITS.provider),
    baseUrl,
    model,
    apiKey: cleanText(r.apiKey, RETRIEVAL_LIMITS.apiKey),
    dimensions: cleanDimensions(r.dimensions),
    addedAt: typeof r.addedAt === 'string' ? r.addedAt : '',
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
  };
}

/**
 * 读出来的形状永远是最新的：version 1 的单条配置就地迁移成一条模型（默认就是它），
 * 这样老用户升级后不用重新填一遍。文件坏掉 / 字段不认识都当「没配置」。
 */
export function parseRetrievalConfig(raw: unknown): RetrievalConfig {
  const config = emptyRetrievalConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return config;
  const r = raw as Record<string, unknown>;
  if (r.version === 1) {
    const legacy = parseModel({ ...r, id: 'legacy' }, 0);
    if (!legacy) return config;
    return {
      version: RETRIEVAL_VERSION,
      enabled: r.enabled === true,
      defaultId: legacy.id,
      models: [legacy],
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    };
  }
  if (r.version !== RETRIEVAL_VERSION) return config;
  const seen = new Set<string>();
  const models = (Array.isArray(r.models) ? r.models : [])
    .map(parseModel)
    .filter((model): model is RetrievalModel => Boolean(model))
    .filter(model => (seen.has(model.id) ? false : (seen.add(model.id), true)))
    .slice(0, RETRIEVAL_LIMITS.models);
  const defaultId = cleanText(r.defaultId, 40);
  config.models = models;
  config.defaultId = models.some(model => model.id === defaultId) ? defaultId : (models[0]?.id || '');
  config.enabled = r.enabled === true && models.length > 0;
  config.updatedAt = typeof r.updatedAt === 'string' ? r.updatedAt : '';
  return config;
}

/** 读配置：文件不在 / 坏掉都当作「没配置」，绝不抛（检索入口每次都读它）。 */
export function readRetrievalConfig(file: string = retrievalConfigFile()): RetrievalConfig {
  try {
    return parseRetrievalConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return emptyRetrievalConfig();
  }
}

export function retrievalView(config: RetrievalConfig): RetrievalView {
  return {
    enabled: config.enabled,
    defaultId: config.defaultId,
    models: config.models.map(model => ({
      id: model.id,
      name: model.name,
      provider: model.provider,
      baseUrl: model.baseUrl,
      model: model.model,
      dimensions: model.dimensions,
      hasKey: Boolean(model.apiKey),
      addedAt: model.addedAt,
      updatedAt: model.updatedAt,
    })),
    updatedAt: config.updatedAt,
  };
}

/** 当前生效的模型：启用 + 默认项（没有默认就用第一条）；不可用时返回 null，调用方退回关键词。 */
export function retrievalTarget(config: RetrievalConfig | null | undefined): RetrievalModel | null {
  if (!config || !config.enabled || !config.models.length) return null;
  const model = config.models.find(item => item.id === config.defaultId) || config.models[0];
  if (!model || !model.baseUrl || !model.model) return null;
  return model;
}

/* ── 改配置 ───────────────────────────────────────────────────────────── */

function failed(config: RetrievalConfig, code: string, message: string): RetrievalOpResult {
  return { ok: false, code, message, config, changed: false };
}

/**
 * 把界面传来的字段并到一条模型上。`base` 为 null 表示新增。
 * `apiKey` 三态：字段不出现 = 不改；空串 = 清除；非空 = 覆盖。
 */
function readModelFields(input: unknown, base: RetrievalModel | null): { ok: true; fields: ModelFields } | { ok: false; code: string; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, code: 'invalid-retrieval', message: '嵌入模型必须是一个对象。' };
  const patch = input as Record<string, unknown>;
  const fields: ModelFields = base
    ? { name: base.name, provider: base.provider, baseUrl: base.baseUrl, model: base.model, apiKey: base.apiKey, dimensions: base.dimensions }
    : { name: '', provider: '', baseUrl: '', model: '', apiKey: '', dimensions: 0 };

  if (hasField(patch, 'name')) {
    if (typeof patch.name !== 'string') return { ok: false, code: 'invalid-retrieval-name', message: '模型名称必须是文字。' };
    const name = patch.name.trim();
    if (charCount(name) > RETRIEVAL_LIMITS.name) return { ok: false, code: 'invalid-retrieval-name', message: `模型名称最多 ${RETRIEVAL_LIMITS.name} 个字符。` };
    fields.name = name;
  }
  if (hasField(patch, 'provider')) {
    if (typeof patch.provider !== 'string') return { ok: false, code: 'invalid-retrieval-provider', message: '提供方必须是文字。' };
    const provider = patch.provider.trim();
    if (charCount(provider) > RETRIEVAL_LIMITS.provider) return { ok: false, code: 'invalid-retrieval-provider', message: `提供方最多 ${RETRIEVAL_LIMITS.provider} 个字符。` };
    if (/\s/.test(provider)) return { ok: false, code: 'invalid-retrieval-provider', message: '提供方里不能有空格。' };
    fields.provider = provider;
  }
  if (hasField(patch, 'baseUrl')) {
    if (typeof patch.baseUrl !== 'string') return { ok: false, code: 'invalid-retrieval-url', message: '接口地址必须是文字。' };
    const url = normalizeBaseUrl(patch.baseUrl);
    if (charCount(url) > RETRIEVAL_LIMITS.baseUrl) return { ok: false, code: 'invalid-retrieval-url', message: `接口地址最多 ${RETRIEVAL_LIMITS.baseUrl} 个字符。` };
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, code: 'invalid-retrieval-url', message: '接口地址要以 http:// 或 https:// 开头。' };
    fields.baseUrl = url;
  }
  if (hasField(patch, 'model')) {
    if (typeof patch.model !== 'string') return { ok: false, code: 'invalid-retrieval-model', message: '向量模型名必须是文字。' };
    const model = patch.model.trim();
    if (charCount(model) > RETRIEVAL_LIMITS.model) return { ok: false, code: 'invalid-retrieval-model', message: `向量模型名最多 ${RETRIEVAL_LIMITS.model} 个字符。` };
    if (/\s/.test(model)) return { ok: false, code: 'invalid-retrieval-model', message: '向量模型名里不能有空格。' };
    fields.model = model;
  }
  if (hasField(patch, 'apiKey')) {
    if (typeof patch.apiKey !== 'string') return { ok: false, code: 'invalid-retrieval-key', message: 'API Key 必须是文字。' };
    const key = patch.apiKey.trim();
    if (charCount(key) > RETRIEVAL_LIMITS.apiKey) return { ok: false, code: 'invalid-retrieval-key', message: `API Key 最多 ${RETRIEVAL_LIMITS.apiKey} 个字符。` };
    fields.apiKey = key;
  }
  if (hasField(patch, 'dimensions')) {
    const raw = patch.dimensions;
    const value = raw === '' || raw === null || raw === undefined ? 0 : Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > RETRIEVAL_LIMITS.dimensions) {
      return { ok: false, code: 'invalid-retrieval-dimensions', message: `向量维度要么留空，要么填 1–${RETRIEVAL_LIMITS.dimensions} 的整数。` };
    }
    if (value > 0 && value < 16) return { ok: false, code: 'invalid-retrieval-dimensions', message: '向量维度至少 16。' };
    fields.dimensions = value;
  }
  if (!fields.baseUrl) return { ok: false, code: 'retrieval-incomplete', message: '先填好接口地址（http:// 或 https:// 开头）。' };
  if (!fields.model) return { ok: false, code: 'retrieval-incomplete', message: '先填好向量模型名。' };
  if (!fields.name) fields.name = fields.model;
  return { ok: true, fields };
}

function newModelId(config: RetrievalConfig): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `m-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    if (!config.models.some(model => model.id === id)) return id;
  }
  return `m-${Date.now().toString(36)}`;
}

export function addRetrievalModel(current: RetrievalConfig, input: unknown, now: string = new Date().toISOString()): RetrievalOpResult {
  if (current.models.length >= RETRIEVAL_LIMITS.models) return failed(current, 'retrieval-full', `最多保存 ${RETRIEVAL_LIMITS.models} 个嵌入模型。`);
  const parsed = readModelFields(input, null);
  if (!parsed.ok) return failed(current, parsed.code, parsed.message);
  const model: RetrievalModel = { id: newModelId(current), ...parsed.fields, addedAt: now, updatedAt: now };
  const config: RetrievalConfig = {
    ...current,
    models: [...current.models, model],
    defaultId: current.defaultId || model.id,
    updatedAt: now,
  };
  return { ok: true, config, changed: true, model };
}

export function updateRetrievalModel(current: RetrievalConfig, input: unknown, now: string = new Date().toISOString()): RetrievalOpResult {
  const id = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).id : undefined;
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'retrieval-model-missing', '要修改哪个模型？请带上模型 id。');
  const existing = current.models.find(model => model.id === id);
  if (!existing) return failed(current, 'retrieval-model-missing', '这个嵌入模型已经不在列表里了。');
  const parsed = readModelFields(input, existing);
  if (!parsed.ok) return failed(current, parsed.code, parsed.message);
  const next: RetrievalModel = { ...existing, ...parsed.fields, updatedAt: now };
  const changed = (['name', 'provider', 'baseUrl', 'model', 'apiKey', 'dimensions'] as const).some(key => next[key] !== existing[key]);
  if (!changed) return { ok: true, config: current, changed: false, model: existing };
  const config: RetrievalConfig = { ...current, models: current.models.map(model => (model.id === id ? next : model)), updatedAt: now };
  return { ok: true, config, changed: true, model: next };
}

export function removeRetrievalModel(current: RetrievalConfig, id: unknown, now: string = new Date().toISOString()): RetrievalOpResult {
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'retrieval-model-missing', '要删除哪个模型？请带上模型 id。');
  const existing = current.models.find(model => model.id === id);
  if (!existing) return failed(current, 'retrieval-model-missing', '这个嵌入模型已经不在列表里了。');
  const models = current.models.filter(model => model.id !== id);
  // 删掉默认项就退到剩下的第一条；一条都不剩就把开关也关掉，免得留下「启用着但没模型」的状态。
  const config: RetrievalConfig = {
    ...current,
    models,
    defaultId: current.defaultId === id ? (models[0]?.id || '') : current.defaultId,
    enabled: models.length ? current.enabled : false,
    updatedAt: now,
  };
  return { ok: true, config, changed: true };
}

export function setDefaultRetrievalModel(current: RetrievalConfig, id: unknown, now: string = new Date().toISOString()): RetrievalOpResult {
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'retrieval-model-missing', '要设为默认哪个模型？请带上模型 id。');
  if (!current.models.some(model => model.id === id)) return failed(current, 'retrieval-model-missing', '这个嵌入模型已经不在列表里了。');
  if (current.defaultId === id) return { ok: true, config: current, changed: false };
  return { ok: true, config: { ...current, defaultId: id, updatedAt: now }, changed: true };
}

export function setRetrievalEnabled(current: RetrievalConfig, enabled: unknown, now: string = new Date().toISOString()): RetrievalOpResult {
  if (typeof enabled !== 'boolean') return failed(current, 'invalid-retrieval', '启用开关必须是 true 或 false。');
  if (enabled && !current.models.length) return failed(current, 'retrieval-empty', '先添加一个嵌入模型，再启用向量检索。');
  if (enabled === current.enabled) return { ok: true, config: current, changed: false };
  return { ok: true, config: { ...current, enabled, updatedAt: now }, changed: true };
}

export function saveRetrievalConfig(config: RetrievalConfig, file: string = retrievalConfigFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicPublishSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

/* ── 调用 embeddings 接口 ─────────────────────────────────────────────── */

export interface EmbedOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function retrievalIncomplete(): LoopError {
  return new LoopError(409, 'retrieval-incomplete', '向量检索还没配置好：请先在设置里添加一个嵌入模型。');
}

export async function embedTexts(target: EmbedTarget, inputs: string[], options: EmbedOptions = {}): Promise<number[][]> {
  const texts = inputs.map(text => String(text ?? ''));
  if (!texts.length) return [];
  if (!target || !target.baseUrl || !target.model) throw retrievalIncomplete();
  const url = embeddingEndpoint(target.baseUrl);
  const body: Record<string, unknown> = { model: target.model, input: texts };
  if (target.dimensions > 0) body.dimensions = target.dimensions;
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  const fetchImpl = options.fetchImpl || fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal || AbortSignal.timeout(options.timeoutMs || RETRIEVAL_LIMITS.timeoutMs),
    });
  } catch (error: any) {
    const reason = error && error.name === 'TimeoutError' ? '请求超时' : (error && error.message) || '无法连接';
    throw new LoopError(502, 'embedding-unreachable', `连不上向量服务：${reason}`);
  }
  const payload: any = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload && payload.error && (payload.error.message || payload.error.code);
    throw new LoopError(502, 'embedding-http', `向量服务返回 ${response.status}${detail ? '：' + String(detail).slice(0, 200) : ''}`);
  }
  const data = payload && Array.isArray(payload.data) ? payload.data : null;
  if (!data || data.length !== texts.length) throw new LoopError(502, 'embedding-shape', '向量服务返回的条数与请求不一致。');
  const vectors: number[][] = [];
  let size = 0;
  for (const item of data) {
    const vector = item && Array.isArray(item.embedding) ? item.embedding : null;
    if (!vector || !vector.length || !vector.every((value: unknown) => typeof value === 'number' && Number.isFinite(value))) {
      throw new LoopError(502, 'embedding-shape', '向量服务返回的向量格式不对。');
    }
    if (!size) size = vector.length;
    else if (vector.length !== size) throw new LoopError(502, 'embedding-shape', '向量服务返回的向量长度不一致。');
    vectors.push(vector as number[]);
  }
  return vectors;
}

/* ── 向量缓存 ─────────────────────────────────────────────────────────── */

interface CacheEntry { h: string; v: string; t: number }
interface CacheFile { version: 1; model: string; items: CacheEntry[] }

const sha1 = (text: string) => createHash('sha1').update(text).digest('hex');

function cacheFile(workspace: string, target: EmbedTarget): string {
  const scope = sha1(`${target.model}|${target.dimensions}|${workspace || ''}`).slice(0, 24);
  return path.join(retrievalCacheDir(), `${scope}.json`);
}

export function encodeVector(vector: number[]): string {
  return Buffer.from(Float32Array.from(vector).buffer).toString('base64');
}

export function decodeVector(encoded: string): number[] | null {
  try {
    const buffer = Buffer.from(encoded, 'base64');
    if (!buffer.byteLength || buffer.byteLength % 4) return null;
    const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    return Array.from(new Float32Array(copy));
  } catch {
    return null;
  }
}

function readCache(file: string): CacheFile {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) return { version: 1, model: '', items: [] };
    return { version: 1, model: typeof raw.model === 'string' ? raw.model : '', items: raw.items.filter((item: any) => item && typeof item.h === 'string' && typeof item.v === 'string' && typeof item.t === 'number') };
  } catch {
    return { version: 1, model: '', items: [] };
  }
}

function writeCache(file: string, cache: CacheFile): void {
  const items = cache.items.slice(-RETRIEVAL_LIMITS.cacheEntries);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicPublishSync(file, `${JSON.stringify({ version: 1, model: cache.model, items })}\n`);
  } catch {
    // 缓存写不进去不影响这次检索：顶多下次再算一遍。
  }
}

/**
 * 带缓存的向量化：同一条文本在同一模型下只请求一次。
 * 返回的数组与 `texts` 一一对应；缓存里解不出来的条目会重新请求。
 */
export async function embedCached(target: EmbedTarget, workspace: string, texts: string[], options: EmbedOptions = {}): Promise<number[][]> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    const body = String(text ?? '').slice(0, 8000);
    if (!body.trim() || seen.has(body)) continue;
    seen.add(body);
    unique.push(body);
  }
  if (!unique.length) throw new LoopError(400, 'embedding-empty', '没有可向量化的文本。');
  const file = cacheFile(workspace, target);
  const cache = readCache(file);
  const known = new Map<string, number[]>();
  for (const item of cache.items) {
    const vector = decodeVector(item.v);
    if (vector) known.set(item.h, vector);
  }
  const missing = unique.filter(text => !known.has(sha1(text)));
  if (missing.length) {
    const fetched: Array<{ h: string; v: string; t: number }> = [];
    for (let start = 0; start < missing.length; start += RETRIEVAL_LIMITS.batch) {
      const batch = missing.slice(start, start + RETRIEVAL_LIMITS.batch);
      const vectors = await embedTexts(target, batch, options);
      const now = Date.now();
      batch.forEach((text, index) => {
        const h = sha1(text);
        known.set(h, vectors[index]);
        fetched.push({ h, v: encodeVector(vectors[index]), t: now });
      });
    }
    cache.model = target.model;
    const fresh = new Set(fetched.map(item => item.h));
    cache.items = cache.items.filter(item => !fresh.has(item.h)).concat(fetched);
    writeCache(file, cache);
  }
  return texts.map(text => {
    const body = String(text ?? '').slice(0, 8000);
    return known.get(sha1(body)) || [];
  });
}

/* ── 相似度与融合排序 ─────────────────────────────────────────────────── */

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || !a.length || a.length !== b.length) return 0;
  let dot = 0; let left = 0; let right = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    left += a[i] * a[i];
    right += b[i] * b[i];
  }
  if (!left || !right) return 0;
  return dot / Math.sqrt(left * right);
}

export interface VectorDoc { id: string; text: string }

/** 每个文档与查询的余弦相似度（0–1，负数按 0 处理）。 */
export async function vectorScores(
  target: EmbedTarget,
  workspace: string,
  docs: VectorDoc[],
  query: string,
  options: EmbedOptions = {},
): Promise<Map<string, number>> {
  const usable = docs.filter(doc => doc && doc.id && typeof doc.text === 'string' && doc.text.trim());
  if (!usable.length || !query.trim()) return new Map();
  const vectors = await embedCached(target, workspace, [query, ...usable.map(doc => doc.text)], options);
  const queryVector = vectors[0];
  const scores = new Map<string, number>();
  usable.forEach((doc, index) => {
    scores.set(doc.id, Math.max(0, cosineSimilarity(queryVector, vectors[index + 1])));
  });
  return scores;
}

export interface KeywordHit { score: number }

/**
 * 关键词分数与余弦相似度融合：先把关键词分归一到 0–1，再按 45/55 加权。
 * 只有关键词命中、或余弦高于 `minScore` 的条目会留下——纯噪声不因为「有点相似」挤进结果。
 */
export function fuseRanks<T extends KeywordHit>(
  keywordHits: T[],
  scores: Map<string, number>,
  idOf: (hit: T) => string,
  options: { limit?: number; minScore?: number; keywordWeight?: number } = {},
): Array<T & { vectorScore: number; fusedScore: number }> {
  const limit = options.limit ?? 6;
  const minScore = options.minScore ?? 0.28;
  const keywordWeight = options.keywordWeight ?? 0.45;
  const vectorWeight = 1 - keywordWeight;
  const maxKeyword = keywordHits.reduce((max, hit) => Math.max(max, hit.score || 0), 0) || 1;
  const ranked: Array<T & { vectorScore: number; fusedScore: number }> = [];
  for (const hit of keywordHits) {
    const vectorScore = scores.get(idOf(hit)) || 0;
    const keywordScore = (hit.score || 0) / maxKeyword;
    if (!hit.score && vectorScore < minScore) continue;
    ranked.push({ ...hit, vectorScore, fusedScore: keywordWeight * keywordScore + vectorWeight * vectorScore });
  }
  ranked.sort((a, b) => b.fusedScore - a.fusedScore || b.vectorScore - a.vectorScore);
  return ranked.slice(0, limit);
}

/* ── 收藏的向量排序 ───────────────────────────────────────────────────── */

export interface FavoriteLike { id?: unknown; title?: unknown; excerpt?: unknown; tags?: unknown; answer?: unknown }

/** 收藏列表的向量排序：返回按相似度排好的 id；没启用就返回 `enabled:false`，由界面退回本地过滤。 */
export async function rankFavoriteIds(
  workspace: string,
  items: FavoriteLike[],
  query: string,
  config: RetrievalConfig | null | undefined,
  options: EmbedOptions = {},
): Promise<{ enabled: boolean; ids: string[]; warning?: string }> {
  const target = retrievalTarget(config);
  if (!target) return { enabled: false, ids: [] };
  const needle = typeof query === 'string' ? query.trim() : '';
  if (!needle || needle.length > 500) return { enabled: true, ids: [] };
  const docs = items
    .map(item => ({
      id: typeof item.id === 'string' ? item.id : '',
      text: [item.title, item.excerpt, Array.isArray(item.tags) ? item.tags.join(' ') : '', item.answer]
        .filter(value => typeof value === 'string' && value.trim())
        .join('\n')
        .slice(0, 1600),
    }))
    .filter(doc => doc.id && doc.text.trim());
  if (!docs.length) return { enabled: true, ids: [] };
  try {
    const scores = await vectorScores(target, workspace, docs, needle, options);
    const vectorIds = [...scores.entries()]
      .filter(([, score]) => score >= 0.3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60)
      .map(([id]) => id);
    // 向量分低的标题/标签精确命中也要留住：两条路的结果取并集，向量优先。
    const terms = [...new Set(needle.toLowerCase().split(/\s+/))].slice(0, 12);
    const keywordIds = terms.length
      ? docs.filter(doc => terms.some(term => doc.text.toLowerCase().includes(term))).map(doc => doc.id)
      : [];
    return { enabled: true, ids: [...new Set([...vectorIds, ...keywordIds])].slice(0, 60) };
  } catch {
    return { enabled: true, ids: [], warning: 'vector-failed' };
  }
}

/* ── 设置路由（`retrieval` 动作）──────────────────────────────────────── */

export interface RetrievalTestResult { model: string; dimensions: number; ms: number }

export async function testRetrieval(target: EmbedTarget, options: EmbedOptions = {}): Promise<RetrievalTestResult> {
  const started = Date.now();
  const vectors = await embedTexts(target, ['deepstudy retrieval test'], { ...options, timeoutMs: options.timeoutMs || 12_000 });
  return { model: target.model, dimensions: vectors[0]?.length || 0, ms: Date.now() - started };
}

const badRequest = (code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status: 400 });

export async function retrievalRoute(body: any, options: EmbedOptions = {}): Promise<Response> {
  const op = body && typeof body.op === 'string' ? body.op : 'get';
  const stored = readRetrievalConfig();
  const commit = (result: RetrievalOpResult) => {
    if (!result.ok) return badRequest(result.code || 'invalid-retrieval', result.message || '向量检索设置没有改动。');
    if (result.changed) saveRetrievalConfig(result.config);
    return Response.json({ ok: true, data: { ...retrievalView(result.config), modelId: result.model ? result.model.id : '' } });
  };
  if (op === 'get') return Response.json({ ok: true, data: { ...retrievalView(stored), configFile: retrievalConfigFile() } });
  if (op === 'add') return commit(addRetrievalModel(stored, body));
  if (op === 'update') return commit(updateRetrievalModel(stored, body));
  if (op === 'remove') return commit(removeRetrievalModel(stored, body && body.id));
  if (op === 'default') return commit(setDefaultRetrievalModel(stored, body && body.id));
  if (op === 'enable') return commit(setRetrievalEnabled(stored, body && body.enabled));
  if (op === 'test') {
    // 草稿优先：界面可以先测再存；只给 id 时就拿已存的那条（密钥沿用已存的）。
    const base = body && typeof body.id === 'string' ? stored.models.find(model => model.id === body.id) || null : null;
    const parsed = readModelFields(body, base);
    if (!parsed.ok) return Response.json({ ok: false, error: { code: parsed.code, message: parsed.message } }, { status: 409 });
    try {
      const result = await testRetrieval(parsed.fields, options);
      return Response.json({ ok: true, data: result });
    } catch (error: any) {
      if (error instanceof LoopError) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status });
      throw error;
    }
  }
  return badRequest('retrieval-operation', '只支持读取、添加、修改、删除、设默认、开关或测试嵌入模型。');
}
