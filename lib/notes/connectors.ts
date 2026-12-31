/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · Host 半 —— 全局外部笔记连接器（v1：Memos）

   连接器配置与导入映射是**全局**的：笔记域（deepstudy-notes）本来就是跨学习区共享
   的独立数据域，所以连接器也放在同一个 DSH 数据根下（`<home>/deepstudy/notes-connectors.json`），
   不按学习区拆分。学习区只影响学习数据，不影响这里的笔记来源。

   方向：v1 只做「Memos → DeepStudy 笔记」单向导入。绝不写回 Memos、绝不删除外部内容。
   本地已编辑的笔记与来源变化冲突时跳过并报告，不覆盖用户编辑。断开连接不删除已导入笔记。

   安全：token 只在服务端保存与请求头使用；GET / 回执永不返回 token；错误信息不回显 token。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { routeError } from '../route-envelope.ts';
import { MAX_NOTE_BYTES, MAX_NOTE_CHARS, MAX_REQUEST_BYTES } from './contracts.ts';
import { isValidNotesHome, readNotesStore, writeNotesResource } from './store.ts';
import { officialProviderStatuses, type OfficialProviderStatus } from './imports.ts';

export const NOTES_CONNECTORS_PATH = '/api/deepstudy/notes/connectors';

export const CONNECTOR_PROVIDERS = [
  { id: 'memos', title: 'Memos', status: 'ready', note: '自托管 / 本地 Memos（官方 API，单向导入）' },
  { id: 'joplin', title: 'Joplin', status: 'planned', note: '后续：Web Clipper Data API' },
  { id: 'siyuan', title: '思源笔记', status: 'planned', note: '后续：本地 kernel API' },
  { id: 'trilium', title: 'Trilium', status: 'planned', note: '后续：ETAPI' },
] as const;

export type ConnectorErrorCode =
  | 'connector-invalid'
  | 'connector-not-found'
  | 'connector-state-invalid'
  | 'connector-unavailable'
  | 'connector-upstream'
  | 'preview-changed'
  | 'notes-unavailable'
  | 'write-failed';

export class ConnectorError extends Error {
  code: ConnectorErrorCode;
  status: number;
  constructor(code: ConnectorErrorCode, message: string, status = 400) {
    super(message);
    this.name = 'ConnectorError';
    this.code = code;
    this.status = status;
  }
}

interface StoredConnector {
  id: string;
  provider: 'memos';
  name: string;
  baseUrl: string;
  token: string;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt?: string;
  lastImportAt?: string;
  lastImportSummary?: ImportSummary;
}

interface ConnectorMapping {
  connectorId: string;
  sourceKey: string;
  noteId: string;
  title: string;
  sourceHash: string;
  localVersion: string;
  importedAt: string;
}

interface ConnectorState {
  version: 1;
  connectors: StoredConnector[];
  mappings: ConnectorMapping[];
}

interface MemoLike {
  name?: unknown;
  id?: unknown;
  content?: unknown;
  contentText?: unknown;
  createTime?: unknown;
  updateTime?: unknown;
  createdTs?: unknown;
  updatedTs?: unknown;
  parent?: unknown;
  parentId?: unknown;
  state?: unknown;
}

interface RawMemo {
  sourceKey: string;
  title: string;
  markdown: string;
  chars: number;
  updatedAt: string;
  snippet: string;
}

type PreviewStatus = 'new' | 'update' | 'unchanged' | 'conflict' | 'missing-local' | 'skipped';

interface InternalPreviewItem extends RawMemo {
  noteId: string;
  status: PreviewStatus;
  reason?: string;
  sourceHash?: string;
  currentVersion?: string;
  existing?: Record<string, unknown>;
  adopt?: boolean;
}

export interface PreviewItem {
  sourceKey: string;
  title: string;
  chars: number;
  updatedAt: string;
  snippet: string;
  noteId: string;
  status: PreviewStatus;
  reason?: string;
}

export interface PreviewCounts {
  total: number;
  new: number;
  update: number;
  unchanged: number;
  conflict: number;
  missingLocal: number;
  skipped: number;
}

export interface PreviewSummary {
  items: PreviewItem[];
  counts: PreviewCounts;
  hasMore: boolean;
  fetchedAt: string;
}

export interface ImportSummary {
  added: number;
  updated: number;
  unchanged: number;
  conflicts: number;
  missingLocal: number;
  skipped: number;
  failed: number;
  noteIds: string[];
  errors: Array<{ title: string; message: string }>;
  at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function statePath(home: string): string {
  return path.join(home, 'deepstudy', 'notes-connectors.json');
}

function emptyState(): ConnectorState {
  return { version: 1, connectors: [], mappings: [] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function loadState(home: string): Promise<ConnectorState> {
  let raw: string;
  try {
    raw = await fs.readFile(statePath(home), 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return emptyState();
    throw new ConnectorError('connector-state-invalid', '笔记连接器配置暂时无法读取。', 500);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new ConnectorError('connector-state-invalid', '笔记连接器配置不是合法 JSON；未作任何改动。', 500); }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.connectors) || !Array.isArray(parsed.mappings)) {
    throw new ConnectorError('connector-state-invalid', '笔记连接器配置格式无法识别；未作任何改动。', 500);
  }
  return { version: 1, connectors: parsed.connectors as StoredConnector[], mappings: parsed.mappings as ConnectorMapping[] };
}

async function saveState(home: string, state: ConnectorState): Promise<void> {
  const file = statePath(home);
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.notes-connectors-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    try { await fs.unlink(tmp); } catch { /* 清理失败不掩盖主错误 */ }
    throw new ConnectorError('connector-state-invalid', '笔记连接器配置保存失败；请检查 DSH 数据目录是否可写。', 500);
  }
  try { await fs.chmod(file, 0o600); } catch { /* Windows / 文件系统不支持时不影响数据 */ }
}

const connectorQueues = new Map<string, Promise<unknown>>();
function withConnectorLock<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const previous = connectorQueues.get(home) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  const queued = next.catch(() => undefined);
  connectorQueues.set(home, queued);
  next.finally(() => {
    if (connectorQueues.get(home) === queued) connectorQueues.delete(home);
  }).catch(() => undefined);
  return next;
}

function normalizeBaseUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) throw new ConnectorError('connector-invalid', '请填写 Memos 地址，例如 http://127.0.0.1:5230。');
  if (text.length > 2048) throw new ConnectorError('connector-invalid', 'Memos 地址太长了。');
  if (!/^https?:\/\//i.test(text)) throw new ConnectorError('connector-invalid', 'Memos 地址要以 http:// 或 https:// 开头。');
  let url: URL;
  try { url = new URL(text); } catch { throw new ConnectorError('connector-invalid', 'Memos 地址格式不正确。'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConnectorError('connector-invalid', 'Memos 地址只支持 http/https。');
  if (url.username || url.password) throw new ConnectorError('connector-invalid', 'Memos 地址里不能带账号密码；请把访问令牌填在单独字段里。');
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return [...raw.replace(/\s+/g, ' ').trim()].slice(0, 80).join('');
}

function sanitizeToken(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const token = raw.trim();
  if (token.length > 4096) throw new ConnectorError('connector-invalid', 'Memos 访问令牌太长了。');
  return token;
}

function publicConnector(c: StoredConnector): Record<string, unknown> {
  return {
    id: c.id,
    provider: c.provider,
    name: c.name,
    baseUrl: c.baseUrl,
    hasToken: Boolean(c.token),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    lastCheckedAt: c.lastCheckedAt || null,
    lastImportAt: c.lastImportAt || null,
    lastImportSummary: c.lastImportSummary || null,
  };
}

function findConnector(state: ConnectorState, id: unknown): StoredConnector {
  if (typeof id !== 'string' || !id) throw new ConnectorError('connector-invalid', '缺少 connectorId。');
  const c = state.connectors.find(x => x.id === id && x.provider === 'memos');
  if (!c) throw new ConnectorError('connector-not-found', '没有找到这个笔记连接器；可能已经断开。', 404);
  return c;
}

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const IMP_NAMESPACE = 'deepstudy-memos-import-v1';

function noteIdFor(connector: Pick<StoredConnector, 'provider' | 'baseUrl'>, sourceKey: string): string {
  // 用 provider + 规范化后的服务地址，而不是连接器随机 id：断开后重连同一个 Memos
  // 会得到同样的笔记 ID；若内容未变，可接管旧笔记而不是重复导入。
  return 'note-imp-' + hashText(`${IMP_NAMESPACE}\n${connector.provider}\n${connector.baseUrl}\n${sourceKey}`).slice(0, 32);
}

function sourceKeyFor(m: MemoLike, index: number): string {
  const raw = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : '';
  if (raw) return raw.length <= 200 ? raw : 'name:' + hashText(raw).slice(0, 32);
  const id = typeof m.id === 'string' || typeof m.id === 'number' ? String(m.id) : '';
  if (id) return 'memos/' + id;
  // 最后手段：用内容 + 时间生成稳定键；同内容同时间才视为同一条。
  return 'anon:' + hashText(JSON.stringify([m.content, m.createTime, m.updatedTs, index])).slice(0, 32);
}

function toIsoDate(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }
  return '';
}

function titleFromContent(content: string, updatedAt: string): string {
  const first = content.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
  let title = first
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim();
  if (title) return [...title].slice(0, 60).join('') + ([...title].length > 60 ? '…' : '');
  const d = updatedAt ? new Date(updatedAt) : null;
  const label = d && Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
  return label ? `Memos · ${label}` : '未命名 Memo';
}

function normalizeMemo(m: MemoLike, index: number): { raw?: RawMemo; skipped?: string } {
  const content = typeof m.content === 'string' ? m.content : (typeof m.contentText === 'string' ? m.contentText : '');
  if (!content.trim()) return { skipped: '没有正文（可能只有附件或空内容）' };
  const chars = [...content].length;
  const bytes = Buffer.byteLength(content, 'utf8');
  if (chars > MAX_NOTE_CHARS) return { skipped: `正文 ${chars} 字符，超过单篇笔记 ${MAX_NOTE_CHARS} 字符上限` };
  if (bytes > MAX_NOTE_BYTES) return { skipped: `正文 ${bytes} 字节，超过单篇笔记 ${Math.floor(MAX_NOTE_BYTES / 1024)} KiB 上限` };
  const sourceKey = sourceKeyFor(m, index);
  const updatedAt = toIsoDate(m.updateTime) || toIsoDate(m.updatedTs) || toIsoDate(m.createTime) || toIsoDate(m.createdTs);
  const title = titleFromContent(content, updatedAt);
  const snippet = [...content.replace(/[#>*_`~\-\[\]()!|]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 120).join('');
  return { raw: { sourceKey, title, markdown: content, chars, updatedAt, snippet: snippet || '（无文字预览）' } };
}

function isCommentMemo(m: MemoLike): boolean {
  if (m.parent !== undefined && m.parent !== null && m.parent !== '') return true;
  if (m.parentId !== undefined && m.parentId !== null && m.parentId !== '') return true;
  return false;
}

async function fetchJsonWithToken(url: string, token: string): Promise<{ status: number; body?: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new ConnectorError('connector-upstream', '连接 Memos 超时（10 秒）；请确认服务已启动、地址可访问。', 502);
    throw new ConnectorError('connector-upstream', '连不上 Memos 服务；请确认地址可访问、服务已启动。', 502);
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) return { status: 404 };
  if (response.status === 401 || response.status === 403) {
    throw new ConnectorError('connector-upstream', `Memos 拒绝了访问令牌（HTTP ${response.status}）；请检查访问令牌是否有效、是否有读取权限。`, 502);
  }
  if (!response.ok) {
    throw new ConnectorError('connector-upstream', `Memos 返回了 HTTP ${response.status}；请检查地址与权限后重试。`, 502);
  }
  let body: unknown;
  try { body = await response.json(); } catch { throw new ConnectorError('connector-upstream', 'Memos 返回的不是 JSON；请确认地址指向 Memos 服务。', 502); }
  return { status: response.status, body };
}

async function fetchMemos(connector: Pick<StoredConnector, 'baseUrl' | 'token'>): Promise<{ memos: MemoLike[]; hasMore: boolean; apiPath: string }> {
  // 当前 Memos 的 API 是 /api/memos；旧版本用 /api/v1/memos。404 时回退一次，其他错误直接报告。
  const candidates = ['/api/memos', '/api/v1/memos'];
  let last404 = false;
  for (const suffix of candidates) {
    const url = `${connector.baseUrl}${suffix}?pageSize=100`;
    const result = await fetchJsonWithToken(url, connector.token);
    if (result.status === 404) { last404 = true; continue; }
    const body: any = result.body;
    const raw = Array.isArray(body) ? body : (Array.isArray(body?.memos) ? body.memos : (Array.isArray(body?.data) ? body.data : []));
    return { memos: raw, hasMore: Boolean(body?.nextPageToken || body?.pageToken || body?.hasMore), apiPath: suffix };
  }
  if (last404) throw new ConnectorError('connector-upstream', '这个地址下没找到 Memos API（/api/memos 与 /api/v1/memos 都返回 404）；请检查地址是否指向 Memos。', 502);
  return { memos: [], hasMore: false, apiPath: candidates[0] };
}

function previewCounts(items: InternalPreviewItem[]): PreviewCounts {
  const counts: PreviewCounts = { total: items.length, new: 0, update: 0, unchanged: 0, conflict: 0, missingLocal: 0, skipped: 0 };
  for (const item of items) {
    if (item.status === 'new') counts.new += 1;
    else if (item.status === 'update') counts.update += 1;
    else if (item.status === 'unchanged') counts.unchanged += 1;
    else if (item.status === 'conflict') counts.conflict += 1;
    else if (item.status === 'missing-local') counts.missingLocal += 1;
    else counts.skipped += 1;
  }
  return counts;
}

function publicPreview(items: InternalPreviewItem[]): PreviewItem[] {
  return items.map(item => ({
    sourceKey: item.sourceKey, title: item.title, chars: item.chars, updatedAt: item.updatedAt, snippet: item.snippet,
    noteId: item.noteId, status: item.status, ...(item.reason ? { reason: item.reason } : {}),
  }));
}

async function buildInternalPreview(home: string, connector: StoredConnector, state: ConnectorState, memos: MemoLike[], hasMore: boolean): Promise<{ items: InternalPreviewItem[]; hasMore: boolean; fetchedAt: string }> {
  const notesResult = readNotesStore({ home, onCorrupt: 'skip' });
  if (!notesResult.ok) throw new ConnectorError('notes-unavailable', notesResult.message || '本地笔记库暂时读不出来。', notesResult.status || 503);
  const resources = (notesResult.value.resources || {}) as Record<string, Record<string, unknown>>;
  const versions = (notesResult.value.resourceVersions || {}) as Record<string, string>;
  const mappingByKey = new Map<string, ConnectorMapping>();
  for (const mapping of state.mappings) {
    if (mapping.connectorId === connector.id) mappingByKey.set(mapping.sourceKey, mapping);
  }
  const seenKeys = new Set<string>();
  const items: InternalPreviewItem[] = [];
  memos.forEach((memo, index) => {
    if (isCommentMemo(memo)) return;
    const normalized = normalizeMemo(memo, index);
    const sourceKey = normalized.raw ? normalized.raw.sourceKey : sourceKeyFor(memo, index);
    const noteId = noteIdFor(connector, sourceKey);
    if (normalized.skipped || !normalized.raw) {
      const content = typeof memo.content === 'string' ? memo.content : '';
      items.push({
        sourceKey, title: titleFromContent(content, toIsoDate(memo.updateTime) || toIsoDate(memo.updatedTs)), markdown: '', chars: [...content].length, updatedAt: '', snippet: '',
        noteId, status: 'skipped', reason: normalized.skipped || '无法识别这条 Memo',
      });
      return;
    }
    const raw = normalized.raw;
    if (seenKeys.has(sourceKey)) {
      items.push({ ...raw, noteId, status: 'skipped', reason: '来源中存在重复的 Memo 标识，已跳过重复项' });
      return;
    }
    seenKeys.add(sourceKey);
    const mapping = mappingByKey.get(sourceKey);
    const existing = resources[noteId];
    const currentVersion = versions[noteId] || '';
    const sourceHash = hashText(raw.markdown);
    if (mapping) {
      if (!existing || existing.type !== 'note' || existing.trashed === true) {
        items.push({ ...raw, noteId, sourceHash, currentVersion, status: 'missing-local', reason: '之前导入的笔记已不存在或进了废纸篓；不会自动重建。' });
      } else if (currentVersion !== mapping.localVersion) {
        items.push({ ...raw, noteId, sourceHash, currentVersion, existing, status: 'conflict', reason: '本地笔记在导入后被修改；为保护你的编辑，不覆盖本地。' });
      } else if (sourceHash === mapping.sourceHash) {
        items.push({ ...raw, noteId, sourceHash, currentVersion, existing, status: 'unchanged' });
      } else {
        items.push({ ...raw, noteId, sourceHash, currentVersion, existing, status: 'update' });
      }
    } else if (existing && existing.type === 'note' && existing.trashed !== true && String(existing.markdown || '') === raw.markdown) {
      items.push({ ...raw, noteId, sourceHash, currentVersion, existing, status: 'unchanged', adopt: true });
    } else if (existing) {
      items.push({ ...raw, noteId, sourceHash, currentVersion, existing, status: 'conflict', reason: '同一 ID 的笔记已存在但不在导入映射里，且内容不同；为安全不覆盖。' });
    } else {
      items.push({ ...raw, noteId, sourceHash, currentVersion: '', status: 'new' });
    }
  });
  return { items, hasMore, fetchedAt: nowIso() };
}

// Bind confirmation to the full normalized content and local versions, not just counts or snippets.
function previewId(items: InternalPreviewItem[]): string {
  return hashText(JSON.stringify(items.map(item => [
    item.noteId, item.sourceKey, item.status, item.title, item.sourceHash, item.currentVersion, item.adopt,
  ])));
}

function previewResponse(internal: Awaited<ReturnType<typeof buildInternalPreview>>) {
  const { items, hasMore, fetchedAt } = internal;
  return { previewId: previewId(items), items: publicPreview(items), counts: previewCounts(items), hasMore, fetchedAt };
}

async function connect(home: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return withConnectorLock(home, async () => {
    const state = await loadState(home);
    const baseUrl = normalizeBaseUrl(body.baseUrl);
    const existing = state.connectors.find(c => c.provider === 'memos');
    const token = sanitizeToken(body.token) || existing?.token || '';
    if (!token) throw new ConnectorError('connector-invalid', '请填写 Memos 访问令牌（在 Memos 个人设置 → 访问令牌里创建）。');
    const name = sanitizeName(body.name) || existing?.name || 'Memos';
    const now = nowIso();
    const connector: StoredConnector = {
      id: existing?.id || 'conn-memos-' + crypto.randomBytes(8).toString('hex'),
      provider: 'memos', name, baseUrl, token,
      createdAt: existing?.createdAt || now, updatedAt: now,
      ...(existing?.lastImportAt ? { lastImportAt: existing.lastImportAt } : {}),
      ...(existing?.lastImportSummary ? { lastImportSummary: existing.lastImportSummary } : {}),
    };
    // 先真连一次并取回数据；失败时不保存（已有连接保持原样）。
    const fetched = await fetchMemos(connector);
    connector.lastCheckedAt = now;
    if (existing) Object.assign(existing, connector);
    else state.connectors.push(connector);
    await saveState(home, state);
    const internal = await buildInternalPreview(home, connector, state, fetched.memos, fetched.hasMore);
    return { connector: publicConnector(existing || connector), preview: previewResponse(internal) };
  });
}

async function preview(home: string, connectorId: unknown): Promise<Record<string, unknown>> {
  return withConnectorLock(home, async () => {
    const state = await loadState(home);
    const connector = findConnector(state, connectorId);
    const fetched = await fetchMemos(connector);
    const internal = await buildInternalPreview(home, connector, state, fetched.memos, fetched.hasMore);
    return { connector: publicConnector(connector), preview: previewResponse(internal) };
  });
}

async function importMemos(home: string, connectorId: unknown, expectedPreview?: unknown): Promise<Record<string, unknown>> {
  return withConnectorLock(home, async () => {
    const state = await loadState(home);
    const connector = findConnector(state, connectorId);
    const fetched = await fetchMemos(connector);
    const internal = await buildInternalPreview(home, connector, state, fetched.memos, fetched.hasMore);
    if (expectedPreview !== undefined && expectedPreview !== previewId(internal.items)) {
      throw new ConnectorError('preview-changed', '待导入的笔记已变化，未写入任何内容。请重新预览后再导入。', 409);
    }
    const summary: ImportSummary = { added: 0, updated: 0, unchanged: 0, conflicts: 0, missingLocal: 0, skipped: 0, failed: 0, noteIds: [], errors: [], at: nowIso() };
    let mappingChanged = false;
    const updateMapping = (item: InternalPreviewItem, localVersion: string) => {
      let mapping = state.mappings.find(m => m.connectorId === connector.id && m.sourceKey === item.sourceKey);
      if (!mapping) {
        mapping = { connectorId: connector.id, sourceKey: item.sourceKey, noteId: item.noteId, title: item.title, sourceHash: item.sourceHash || '', localVersion, importedAt: summary.at };
        state.mappings.push(mapping);
      } else {
        mapping.title = item.title;
        mapping.sourceHash = item.sourceHash || '';
        mapping.localVersion = localVersion;
        mapping.importedAt = summary.at;
      }
      mappingChanged = true;
    };
    for (const item of internal.items) {
      if (item.status === 'unchanged') {
        if (item.adopt && item.currentVersion) updateMapping(item, item.currentVersion);
        summary.unchanged += 1;
        continue;
      }
      if (item.status === 'conflict') { summary.conflicts += 1; continue; }
      if (item.status === 'missing-local') { summary.missingLocal += 1; continue; }
      if (item.status === 'skipped') { summary.skipped += 1; continue; }
      if (item.status !== 'new' && item.status !== 'update') continue;
      const resource: Record<string, unknown> = item.status === 'new'
        ? { id: item.noteId, type: 'note', title: item.title, markdown: item.markdown, source: 'Memos' }
        : { ...(item.existing || {}), id: item.noteId, type: 'note', title: item.title, markdown: item.markdown, source: 'Memos' };
      const result = writeNotesResource({ home, resource, expectedVersion: item.status === 'new' ? null : (item.currentVersion || null) });
      if (!result.ok) {
        summary.failed += 1;
        summary.errors.push({ title: item.title, message: result.message || '写入笔记失败' });
        if (result.code === 'version-conflict') summary.conflicts += 1;
        continue;
      }
      updateMapping(item, result.value.version);
      if (item.status === 'new') summary.added += 1; else summary.updated += 1;
      summary.noteIds.push(item.noteId);
    }
    if (mappingChanged || summary.added || summary.updated) {
      connector.lastImportAt = summary.at;
      connector.lastImportSummary = summary;
      connector.updatedAt = summary.at;
      await saveState(home, state);
    }
    return { connector: publicConnector(connector), result: summary };
  });
}

async function disconnect(home: string, connectorId: unknown): Promise<Record<string, unknown>> {
  return withConnectorLock(home, async () => {
    const state = await loadState(home);
    const connector = findConnector(state, connectorId);
    const before = state.mappings.length;
    state.connectors = state.connectors.filter(c => c.id !== connector.id);
    state.mappings = state.mappings.filter(m => m.connectorId !== connector.id);
    await saveState(home, state);
    return { removed: true, connectorId: connector.id, removedMappings: before - state.mappings.length };
  });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const buffer = await request.arrayBuffer().catch(() => null);
  if (buffer === null) throw new ConnectorError('connector-invalid', '请求体读取失败。');
  if (buffer.byteLength > MAX_REQUEST_BYTES) throw new ConnectorError('connector-invalid', '请求体过大。');
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(buffer).toString('utf8')); } catch { throw new ConnectorError('connector-invalid', '请求体要是合法 JSON。'); }
  if (!isRecord(parsed)) throw new ConnectorError('connector-invalid', '请求体要是 JSON 对象。');
  return parsed;
}

/** 连接器路由：GET 列出连接器（永不返回 token）与官方连接器状态；POST 执行 connect/preview/import/disconnect。 */
export async function handleNotesConnectors(
  request: Request, home: string, official: OfficialProviderStatus[] | (() => OfficialProviderStatus[]) = [],
): Promise<Response> {
  try {
    if (!isValidNotesHome(home)) return routeError(400, 'path-invalid', '数据根必须是绝对路径。');
    if (request.method === 'GET') {
      const state = await loadState(home);
      let officialStatuses: OfficialProviderStatus[] = [];
      try { officialStatuses = typeof official === 'function' ? official() : official; } catch { officialStatuses = []; }
      return Response.json({
        ok: true, connectors: state.connectors.map(publicConnector), providers: CONNECTOR_PROVIDERS,
        official: Array.isArray(officialStatuses) ? officialStatuses : [],
      });
    }
    if (request.method !== 'POST') return routeError(405, 'method-not-allowed', '笔记连接器只收 GET / POST');
    const body = await readJsonBody(request);
    const operation = body.operation;
    if (operation === 'connect') return Response.json({ ok: true, ...(await connect(home, body)) });
    if (operation === 'preview') return Response.json({ ok: true, ...(await preview(home, body.connectorId)) });
    if (operation === 'import') return Response.json({ ok: true, ...(await importMemos(home, body.connectorId, body.previewId)) });
    if (operation === 'disconnect') return Response.json({ ok: true, ...(await disconnect(home, body.connectorId)) });
    throw new ConnectorError('connector-invalid', 'operation 只支持 connect / preview / import / disconnect。');
  } catch (error) {
    if (error instanceof ConnectorError) return routeError(error.status, error.code, error.message);
    console.warn('学习助手：笔记连接器发生未预期错误。', error instanceof Error ? error.message : String(error));
    return routeError(500, 'internal', '笔记连接器请求未能完成；未改动笔记。');
  }
}
