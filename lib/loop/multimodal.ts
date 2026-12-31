/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 多模态生成（图片 / 视频模型列表）

   配置落点：`<DSH_HOME>/deepstudy/multimodal.json`——插件私有，不写进学习区。
   一份模型 = 一条 Provider + Model + 可选 API Key + 能力标签（image / video / both）。
   目前只负责**存配置与做连接测试**；真正调宿主已有的生成接口，不在这里实现。
   写文件：0600 + 原子替换；回给界面的形状不含密钥原文。
   ───────────────────────────────────────────────────────────────────────── */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { LoopError } from './store.ts';

export const MULTIMODAL_VERSION = 1 as const;
export const MULTIMODAL_LIMITS = Object.freeze({
  models: 20,
  name: 80,
  provider: 60,
  baseUrl: 300,
  model: 120,
  apiKey: 600,
  timeoutMs: 15_000,
});

export type MultimodalPurpose = 'image' | 'video' | 'both';

export interface MultimodalModel {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  purpose: MultimodalPurpose;
  addedAt: string;
  updatedAt: string;
}

export interface MultimodalConfig {
  version: typeof MULTIMODAL_VERSION;
  defaultId: string;
  models: MultimodalModel[];
  updatedAt: string;
}

export interface MultimodalModelView {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  purpose: MultimodalPurpose;
  hasKey: boolean;
  addedAt: string;
  updatedAt: string;
}

export interface MultimodalView {
  defaultId: string;
  models: MultimodalModelView[];
  updatedAt: string;
}

export interface MultimodalTestResult { model: string; ms: number }
export interface EmbedOptions { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal }

interface MultimodalOpResult {
  ok: boolean;
  code?: string;
  message?: string;
  config: MultimodalConfig;
  changed: boolean;
  model?: MultimodalModel;
}

const charCount = (s: string) => [...s].length;
const hasField = (input: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(input, key);

export function multimodalConfigFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'multimodal.json');
}

export function emptyMultimodalConfig(): MultimodalConfig {
  return { version: MULTIMODAL_VERSION, defaultId: '', models: [], updatedAt: '' };
}

function cleanText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function cleanPurpose(value: unknown): MultimodalPurpose {
  if (value === 'image' || value === 'video' || value === 'both') return value;
  return 'image';
}

function parseModel(raw: unknown, index: number): MultimodalModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const model = cleanText(r.model, MULTIMODAL_LIMITS.model);
  const baseUrl = normalizeBaseUrl(cleanText(r.baseUrl, MULTIMODAL_LIMITS.baseUrl));
  if (!model && !baseUrl) return null;
  return {
    id: cleanText(r.id, 40) || `m${index + 1}`,
    name: cleanText(r.name, MULTIMODAL_LIMITS.name) || model,
    provider: cleanText(r.provider, MULTIMODAL_LIMITS.provider),
    baseUrl,
    model,
    apiKey: cleanText(r.apiKey, MULTIMODAL_LIMITS.apiKey),
    purpose: cleanPurpose(r.purpose),
    addedAt: typeof r.addedAt === 'string' ? r.addedAt : '',
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
  };
}

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function parseMultimodalConfig(raw: unknown): MultimodalConfig {
  const config = emptyMultimodalConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return config;
  const r = raw as Record<string, unknown>;
  if (r.version !== MULTIMODAL_VERSION) return config;
  const seen = new Set<string>();
  const models = (Array.isArray(r.models) ? r.models : [])
    .map(parseModel)
    .filter((model): model is MultimodalModel => Boolean(model))
    .filter(model => (seen.has(model.id) ? false : (seen.add(model.id), true)))
    .slice(0, MULTIMODAL_LIMITS.models);
  const defaultId = cleanText(r.defaultId, 40);
  config.models = models;
  config.defaultId = models.some(model => model.id === defaultId) ? defaultId : (models[0]?.id || '');
  config.updatedAt = typeof r.updatedAt === 'string' ? r.updatedAt : '';
  return config;
}

export function readMultimodalConfig(file: string = multimodalConfigFile()): MultimodalConfig {
  try {
    return parseMultimodalConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return emptyMultimodalConfig();
  }
}

export function multimodalView(config: MultimodalConfig): MultimodalView {
  return {
    defaultId: config.defaultId,
    models: config.models.map(model => ({
      id: model.id,
      name: model.name,
      provider: model.provider,
      baseUrl: model.baseUrl,
      model: model.model,
      purpose: model.purpose,
      hasKey: Boolean(model.apiKey),
      addedAt: model.addedAt,
      updatedAt: model.updatedAt,
    })),
    updatedAt: config.updatedAt,
  };
}

export function defaultMultimodalModel(config: MultimodalConfig): MultimodalModel | null {
  if (!config.models.length) return null;
  return config.models.find(model => model.id === config.defaultId) || config.models[0];
}

/* ── 改配置 ───────────────────────────────────────────────────────────── */

function failed(config: MultimodalConfig, code: string, message: string): MultimodalOpResult {
  return { ok: false, code, message, config, changed: false };
}

function newModelId(config: MultimodalConfig): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `m-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    if (!config.models.some(model => model.id === id)) return id;
  }
  return `m-${Date.now().toString(36)}`;
}

function readModelFields(input: unknown, base: MultimodalModel | null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false as const, code: 'invalid-multimodal', message: '多模态模型必须是一个对象。' };
  }
  const patch = input as Record<string, unknown>;
  // fields 里只包含可编辑的业务字段：路由层会补上 id / addedAt / updatedAt。
  const fields: { name: string; provider: string; baseUrl: string; model: string; apiKey: string; purpose: MultimodalPurpose } = base
    ? { name: base.name, provider: base.provider, baseUrl: base.baseUrl, model: base.model, apiKey: base.apiKey, purpose: base.purpose }
    : { name: '', provider: '', baseUrl: '', model: '', apiKey: '', purpose: 'image' };

  if (hasField(patch, 'name')) {
    if (typeof patch.name !== 'string') return { ok: false as const, code: 'invalid-multimodal-name', message: '名称必须是文字。' };
    const name = patch.name.trim();
    if (charCount(name) > MULTIMODAL_LIMITS.name) return { ok: false as const, code: 'invalid-multimodal-name', message: `名称最多 ${MULTIMODAL_LIMITS.name} 个字符。` };
    fields.name = name;
  }
  if (hasField(patch, 'provider')) {
    if (typeof patch.provider !== 'string') return { ok: false as const, code: 'invalid-multimodal-provider', message: '提供方必须是文字。' };
    const provider = patch.provider.trim();
    if (charCount(provider) > MULTIMODAL_LIMITS.provider) return { ok: false as const, code: 'invalid-multimodal-provider', message: `提供方最多 ${MULTIMODAL_LIMITS.provider} 个字符。` };
    if (/\s/.test(provider)) return { ok: false as const, code: 'invalid-multimodal-provider', message: '提供方里不能有空格。' };
    fields.provider = provider;
  }
  if (hasField(patch, 'baseUrl')) {
    if (typeof patch.baseUrl !== 'string') return { ok: false as const, code: 'invalid-multimodal-url', message: '接口地址必须是文字。' };
    const url = normalizeBaseUrl(patch.baseUrl);
    if (url && charCount(url) > MULTIMODAL_LIMITS.baseUrl) return { ok: false as const, code: 'invalid-multimodal-url', message: `接口地址最多 ${MULTIMODAL_LIMITS.baseUrl} 个字符。` };
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false as const, code: 'invalid-multimodal-url', message: '接口地址要以 http:// 或 https:// 开头。' };
    fields.baseUrl = url;
  }
  if (hasField(patch, 'model')) {
    if (typeof patch.model !== 'string') return { ok: false as const, code: 'invalid-multimodal-model', message: '模型名必须是文字。' };
    const model = patch.model.trim();
    if (charCount(model) > MULTIMODAL_LIMITS.model) return { ok: false as const, code: 'invalid-multimodal-model', message: `模型名最多 ${MULTIMODAL_LIMITS.model} 个字符。` };
    if (/\s/.test(model)) return { ok: false as const, code: 'invalid-multimodal-model', message: '模型名里不能有空格。' };
    fields.model = model;
  }
  if (hasField(patch, 'apiKey')) {
    if (typeof patch.apiKey !== 'string') return { ok: false as const, code: 'invalid-multimodal-key', message: 'API Key 必须是文字。' };
    const key = patch.apiKey.trim();
    if (charCount(key) > MULTIMODAL_LIMITS.apiKey) return { ok: false as const, code: 'invalid-multimodal-key', message: `API Key 最多 ${MULTIMODAL_LIMITS.apiKey} 个字符。` };
    fields.apiKey = key;
  }
  if (hasField(patch, 'purpose')) {
    if (!['image', 'video', 'both'].includes(String(patch.purpose))) return { ok: false as const, code: 'invalid-multimodal-purpose', message: '能力标签只能是 image / video / both。' };
    fields.purpose = cleanPurpose(patch.purpose);
  }
  if (!fields.baseUrl || !fields.model) {
    return { ok: false as const, code: 'multimodal-incomplete', message: '先填好接口地址与模型名。' };
  }
  if (!fields.name) fields.name = fields.model || fields.provider;
  return { ok: true as const, fields };
}

export function addMultimodalModel(current: MultimodalConfig, input: unknown, now: string = new Date().toISOString()): MultimodalOpResult {
  if (current.models.length >= MULTIMODAL_LIMITS.models) return failed(current, 'multimodal-full', `最多保存 ${MULTIMODAL_LIMITS.models} 个多模态模型。`);
  const parsed = readModelFields(input, null);
  if (!parsed.ok) return failed(current, parsed.code, parsed.message);
  const model: MultimodalModel = { id: newModelId(current), ...parsed.fields, addedAt: now, updatedAt: now };
  const config: MultimodalConfig = {
    ...current,
    models: [...current.models, model],
    defaultId: current.defaultId || model.id,
    updatedAt: now,
  };
  return { ok: true, config, changed: true, model };
}

export function updateMultimodalModel(current: MultimodalConfig, input: unknown, now: string = new Date().toISOString()): MultimodalOpResult {
  const id = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).id : undefined;
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'multimodal-model-missing', '要修改哪个模型？请带上模型 id。');
  const existing = current.models.find(model => model.id === id);
  if (!existing) return failed(current, 'multimodal-model-missing', '这个多模态模型已经不在列表里了。');
  const parsed = readModelFields(input, existing);
  if (!parsed.ok) return failed(current, parsed.code, parsed.message);
  const next: MultimodalModel = { id: existing.id, ...parsed.fields, updatedAt: now };
  const changed = (['name', 'provider', 'baseUrl', 'model', 'apiKey', 'purpose'] as const).some(key => next[key] !== existing[key]);
  if (!changed) return { ok: true, config: current, changed: false, model: existing };
  const config: MultimodalConfig = { ...current, models: current.models.map(model => (model.id === id ? next : model)), updatedAt: now };
  return { ok: true, config, changed: true, model: next };
}

export function removeMultimodalModel(current: MultimodalConfig, id: unknown, now: string = new Date().toISOString()): MultimodalOpResult {
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'multimodal-model-missing', '要删除哪个模型？请带上模型 id。');
  if (!current.models.some(model => model.id === id)) return failed(current, 'multimodal-model-missing', '这个多模态模型已经不在列表里了。');
  const models = current.models.filter(model => model.id !== id);
  const config: MultimodalConfig = {
    ...current,
    models,
    defaultId: current.defaultId === id ? (models[0]?.id || '') : current.defaultId,
    updatedAt: now,
  };
  return { ok: true, config, changed: true };
}

export function setDefaultMultimodalModel(current: MultimodalConfig, id: unknown, now: string = new Date().toISOString()): MultimodalOpResult {
  if (typeof id !== 'string' || !id.trim()) return failed(current, 'multimodal-model-missing', '要设为默认哪个模型？请带上模型 id。');
  if (!current.models.some(model => model.id === id)) return failed(current, 'multimodal-model-missing', '这个多模态模型已经不在列表里了。');
  if (current.defaultId === id) return { ok: true, config: current, changed: false };
  return { ok: true, config: { ...current, defaultId: id, updatedAt: now }, changed: true };
}

export function saveMultimodalConfig(config: MultimodalConfig, file: string = multimodalConfigFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicPublishSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

/* ── 连接测试 ─────────────────────────────────────────────────────────── */

function testableUrl(baseUrl: string, model: string): string {
  if (!baseUrl) return '';
  // 宿主多模态常见路径：/v1/images/generations /v1/videos/generations
  if (/\/(images|videos)\/generations$/i.test(baseUrl)) return baseUrl;
  if (/\/v1$/i.test(baseUrl)) return `${baseUrl}/images/generations`;
  return baseUrl;
}

/**
 * 不真正发生成请求，只做一次轻量的 OPTIONS / HEAD 或最小 GET，确认地址可达。
 * 真要发 image/video 请求会触发计费，测试面板不该做那个。
 */
export async function testMultimodal(model: MultimodalModel, options: EmbedOptions = {}): Promise<MultimodalTestResult> {
  const started = Date.now();
  if (!model.baseUrl) throw new LoopError(409, 'multimodal-incomplete', '先填好接口地址与模型名，再测试连接。');
  const url = testableUrl(model.baseUrl, model.model);
  const fetchImpl = options.fetchImpl || fetch;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (model.apiKey) headers.authorization = `Bearer ${model.apiKey}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: options.signal || AbortSignal.timeout(options.timeoutMs || MULTIMODAL_LIMITS.timeoutMs),
    });
  } catch (error: any) {
    const reason = error && error.name === 'TimeoutError' ? '请求超时' : (error && error.message) || '无法连接';
    throw new LoopError(502, 'multimodal-unreachable', `连不上多模态服务：${reason}`);
  }
  // 404 / 405 / 400 都算可达——说明地址通了，只是我们没发对 endpoint 或 method。
  // 真正发生成请求得 POST 且带 body，测试面板不该做。
  if (!response.ok && response.status >= 500) {
    throw new LoopError(502, 'multimodal-http', `多模态服务返回 ${response.status}。`);
  }
  return { model: model.model || model.provider, ms: Date.now() - started };
}

/* ── 路由 ─────────────────────────────────────────────────────────────── */

const badRequest = (code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status: 400 });

export async function multimodalRoute(body: any, options: EmbedOptions = {}): Promise<Response> {
  const op = body && typeof body.op === 'string' ? body.op : 'get';
  const stored = readMultimodalConfig();
  const commit = (result: MultimodalOpResult) => {
    if (!result.ok) return badRequest(result.code || 'invalid-multimodal', result.message || '多模态模型设置没有改动。');
    if (result.changed) saveMultimodalConfig(result.config);
    return Response.json({ ok: true, data: { ...multimodalView(result.config), modelId: result.model ? result.model.id : '' } });
  };
  if (op === 'get') return Response.json({ ok: true, data: { ...multimodalView(stored), configFile: multimodalConfigFile() } });
  if (op === 'add') return commit(addMultimodalModel(stored, body));
  if (op === 'update') return commit(updateMultimodalModel(stored, body));
  if (op === 'remove') return commit(removeMultimodalModel(stored, body && body.id));
  if (op === 'default') return commit(setDefaultMultimodalModel(stored, body && body.id));
  if (op === 'test') {
    const base = body && typeof body.id === 'string' ? stored.models.find(model => model.id === body.id) || null : null;
    const parsed = readModelFields(body, base);
    if (!parsed.ok) return Response.json({ ok: false, error: { code: parsed.code, message: parsed.message } }, { status: 409 });
    const model: MultimodalModel = { id: body && typeof body.id === 'string' ? body.id : '', ...parsed.fields };
    try {
      const result = await testMultimodal(model, options);
      return Response.json({ ok: true, data: result });
    } catch (error: any) {
      if (error instanceof LoopError) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status });
      throw error;
    }
  }
  return badRequest('multimodal-operation', '只支持读取、添加、修改、删除、设默认或测试多模态模型。');
}
