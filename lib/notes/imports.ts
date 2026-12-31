/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · Host 半 —— 官方连接器笔记的助手导入（Notion / 飞书 / 腾讯文档）

   DSH 官方连接器（如 @deepseek-ai/dsh-notion）把外部服务注册成 MCP 服务器，工具只给
   对话里的 Agent 用，插件拿不到 token 也不该绕过它。所以这条链路是「助手代导」：
   我们在预设里注册 deepstudy_note_import 工具；导入会话里，助手用官方连接器的读取类工具
   取回页面正文，整理成 Markdown 后逐篇调用该工具落盘。

   方向：官方连接器 → DeepStudy「云端」笔记，只读单向导入；绝不写回、绝不删除外部内容。
   本地已编辑过的笔记与来源变化冲突时保留本地并报告；本地已删除的导入笔记不自动重建。

   映射与连接器配置分开存放：`<home>/deepstudy/notes-agent-imports.json`（插件私有）。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAX_NOTE_BYTES, MAX_NOTE_CHARS } from './contracts.ts';
import { isValidNotesHome, readNotesStore, writeNotesResource } from './store.ts';

export const AGENT_IMPORT_PROVIDERS = [
  { id: 'notion', label: 'Notion', server: 'notion' },
  { id: 'feishu', label: '飞书', server: 'feishu' },
  { id: 'tencent-docs', label: '腾讯文档', server: 'tencent-docs' },
] as const;

export type AgentImportProviderId = (typeof AGENT_IMPORT_PROVIDERS)[number]['id'];

export interface AgentImportMapping {
  provider: AgentImportProviderId;
  sourceKey: string;
  noteId: string;
  title: string;
  sourceHash: string;
  localVersion: string;
  importedAt: string;
}

interface AgentImportState {
  version: 1;
  mappings: AgentImportMapping[];
}

export interface AgentImportInput {
  home: string;
  source?: unknown;
  sourceKey?: unknown;
  title?: unknown;
  markdown?: unknown;
  url?: unknown;
}

export interface AgentImportResult {
  ok: boolean;
  code?: string;
  status?: 'created' | 'updated' | 'unchanged' | 'conflict' | 'missing-local';
  noteId?: string;
  title?: string;
  chars?: number;
  message?: string;
}

export interface OfficialProviderStatus {
  id: AgentImportProviderId;
  server: string;
  installed: boolean;
  state: string;
  connected: boolean;
}

class AgentImportError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AgentImportError';
    this.code = code;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function agentImportsPath(home: string): string {
  return path.join(home, 'deepstudy', 'notes-agent-imports.json');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function loadState(home: string): Promise<AgentImportState> {
  let raw: string;
  try {
    raw = await fs.readFile(agentImportsPath(home), 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { version: 1, mappings: [] };
    throw new AgentImportError('import-state-invalid', '助手导入映射暂时无法读取；未作任何改动。');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new AgentImportError('import-state-invalid', '助手导入映射不是合法 JSON；未作任何改动。'); }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.mappings)) {
    throw new AgentImportError('import-state-invalid', '助手导入映射格式无法识别；未作任何改动。');
  }
  return { version: 1, mappings: parsed.mappings as AgentImportMapping[] };
}

async function saveState(home: string, state: AgentImportState): Promise<void> {
  const file = agentImportsPath(home);
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.notes-agent-imports-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch {
    try { await fs.unlink(tmp); } catch { /* 清理失败不掩盖主错误 */ }
    throw new AgentImportError('import-state-invalid', '助手导入映射保存失败；请检查 DSH 数据目录是否可写。');
  }
  try { await fs.chmod(file, 0o600); } catch { /* Windows / 文件系统不支持时不影响数据 */ }
}

const importQueues = new Map<string, Promise<unknown>>();
function withImportLock<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const previous = importQueues.get(home) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  const queued = next.catch(() => undefined);
  importQueues.set(home, queued);
  next.finally(() => {
    if (importQueues.get(home) === queued) importQueues.delete(home);
  }).catch(() => undefined);
  return next;
}

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const AGENT_IMP_NAMESPACE = 'deepstudy-agent-import-v1';

function noteIdFor(provider: AgentImportProviderId, sourceKey: string): string {
  // 用 provider + 来源 key，而不是会话或随机 id：同一篇外部页面重复导入得到同一笔记 ID，
  // 内容未变时幂等、变化时按版本更新，不会重复建笔记。
  return 'note-imp-' + hashText(`${AGENT_IMP_NAMESPACE}\n${provider}\n${sourceKey}`).slice(0, 32);
}

function providerOf(raw: unknown): (typeof AGENT_IMPORT_PROVIDERS)[number] | null {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!text) return null;
  for (const provider of AGENT_IMPORT_PROVIDERS) {
    if (text === provider.id || text === provider.server || text === provider.label.toLowerCase()) return provider;
  }
  if (text === 'lark') return AGENT_IMPORT_PROVIDERS[1];
  if (text === 'tencentdocs' || text === 'tencent_docs') return AGENT_IMPORT_PROVIDERS[2];
  return null;
}

function normalizeTitle(raw: unknown, markdown: string): string {
  let title = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!title) {
    const first = markdown.split('\n').map(line => line.trim()).find(Boolean) || '';
    title = first
      .replace(/^#{1,6}\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
  }
  if (!title) title = '未命名笔记';
  const chars = [...title];
  return chars.length > 120 ? chars.slice(0, 120).join('').trimEnd() + '…' : title;
}

function normalizeMarkdown(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
}

function normalizeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > 2048 || !/^https?:\/\//i.test(text)) return null;
  return text;
}

function fail(code: string, message: string): AgentImportResult {
  return { ok: false, code, message };
}

/**
 * 把助手整理好的一篇外部笔记写入 DeepStudy「云端」笔记（只读单向导入）。
 * 同 provider + sourceKey 幂等：新建 → 更新 → 已同步；本地已改返回 conflict 不覆盖；
 * 本地已删返回 missing-local 不自动重建。永不抛异常，错误都以 { ok:false, code, message } 返回。
 */
export async function importAgentNote(input: AgentImportInput): Promise<AgentImportResult> {
  const home = typeof input?.home === 'string' ? input.home : '';
  if (!isValidNotesHome(home)) return fail('path-invalid', '数据根必须是绝对路径。');
  const provider = providerOf(input?.source);
  if (!provider) return fail('source-invalid', 'source 只支持 notion、feishu 或 tencent-docs。');
  const sourceKey = typeof input?.sourceKey === 'string' ? input.sourceKey.trim() : '';
  if (!sourceKey) return fail('sourceKey-required', '缺少 sourceKey：请传来源页面的 URL 或页面 ID，同一页面保持一致。');
  if (sourceKey.length > 2000) return fail('sourceKey-too-long', 'sourceKey 过长；请传页面 URL 或页面 ID。');
  const markdown = normalizeMarkdown(input?.markdown);
  if (!markdown) return fail('markdown-required', '正文为空，未导入。请传入整理后的 Markdown 正文。');
  const chars = [...markdown].length;
  const bytes = Buffer.byteLength(markdown, 'utf8');
  if (chars > MAX_NOTE_CHARS || bytes > MAX_NOTE_BYTES) {
    return fail('note-too-large', `正文 ${chars} 字符 / ${bytes} 字节，超过单篇上限（${MAX_NOTE_CHARS} 字符 / ${MAX_NOTE_BYTES} 字节）；请按小节拆成多篇后分别导入。`);
  }
  const title = normalizeTitle(input?.title, markdown);
  const url = normalizeUrl(input?.url);
  const noteId = noteIdFor(provider.id, sourceKey);
  const sourceHash = hashText(`${title}\n\n${markdown}`);

  try {
    return await withImportLock(home, async () => {
      const state = await loadState(home);
      const store = readNotesStore({ home, onCorrupt: 'skip' });
      if (!store.ok) return fail('notes-unavailable', store.message || '本地笔记库暂时读不出来。');
      const resources = (store.value.resources || {}) as Record<string, Record<string, unknown>>;
      const versions = (store.value.resourceVersions || {}) as Record<string, string>;
      const mapping = state.mappings.find(m => m.provider === provider.id && m.sourceKey === sourceKey);
      const existing = resources[noteId];
      const currentVersion = versions[noteId] || '';
      const liveNote = existing && existing.type === 'note' && existing.trashed !== true ? existing : null;

      if (mapping) {
        if (!liveNote) return { ok: true, status: 'missing-local', noteId, title, chars, message: '之前导入的笔记已在本地删除，为尊重删除不自动重建。' };
        if (currentVersion !== mapping.localVersion) {
          return { ok: true, status: 'conflict', noteId, title, chars, message: '本地笔记在导入后被修改；为保护你的编辑，不覆盖本地。' };
        }
        if (sourceHash === mapping.sourceHash) {
          return { ok: true, status: 'unchanged', noteId, title, chars };
        }
      } else if (liveNote) {
        if (String(liveNote.markdown || '') === markdown && String(liveNote.title || '') === title) {
          // 内容完全一致的旧笔记：只补映射（接管），不重写内容。
          state.mappings.push({ provider: provider.id, sourceKey, noteId, title, sourceHash, localVersion: currentVersion, importedAt: nowIso() });
          await saveState(home, state);
          return { ok: true, status: 'unchanged', noteId, title, chars };
        }
        return { ok: true, status: 'conflict', noteId, title, chars, message: '同一 ID 的笔记已存在但不在导入映射里，且内容不同；为安全不覆盖。' };
      }

      const isNew = !mapping;
      const base = isNew ? {} : { ...(liveNote || {}) };
      const resource: Record<string, unknown> = {
        ...base, id: noteId, type: 'note', title, markdown,
        source: provider.label,
        ...(url ? { url } : {}),
      };
      delete resource.trashed;
      const result = writeNotesResource({ home, resource, expectedVersion: isNew ? null : (currentVersion || null) });
      if (!result.ok) {
        if (result.code === 'version-conflict') {
          return { ok: true, status: 'conflict', noteId, title, chars, message: '写入时发现本地版本已变化；未覆盖本地，请稍后重试。' };
        }
        return fail(result.code || 'write-failed', result.message || '写入笔记失败。');
      }
      state.mappings = state.mappings.filter(m => !(m.provider === provider.id && m.sourceKey === sourceKey));
      state.mappings.push({
        provider: provider.id, sourceKey, noteId, title, sourceHash,
        localVersion: result.value.version, importedAt: nowIso(),
      });
      await saveState(home, state);
      return { ok: true, status: isNew ? 'created' : 'updated', noteId, title, chars };
    });
  } catch (error) {
    if (error instanceof AgentImportError) return fail(error.code, error.message);
    return fail('internal', '这次导入没有完成，请稍后重试。');
  }
}

/**
 * 读取 DSH MCP 管理器里官方连接器（notion / feishu / tencent-docs）的安装与连接状态。
 * 管理器缺失或形状不符时一律降级为「未安装」，不影响笔记其余功能。
 */
export function officialProviderStatuses(ctx: any): OfficialProviderStatus[] {
  let servers: any[] = [];
  try {
    let manager: any;
    try { manager = ctx?.get?.('mcpManager'); } catch { manager = undefined; }
    if (!manager) { try { manager = ctx?.mcpManager; } catch { manager = undefined; } }
    if (manager && typeof manager.list === 'function') {
      const list = manager.list();
      if (Array.isArray(list)) servers = list;
    }
  } catch { servers = []; }
  const byName = new Map<string, any>();
  for (const entry of servers) {
    if (entry && typeof entry.name === 'string') byName.set(entry.name, entry);
  }
  return AGENT_IMPORT_PROVIDERS.map(provider => {
    const entry = byName.get(provider.server);
    const state = typeof entry?.status?.state === 'string' ? entry.status.state : '';
    return {
      id: provider.id, server: provider.server, installed: Boolean(entry), state,
      connected: state === 'connected',
    };
  });
}

export function agentImportProviderLabel(id: string): string {
  return AGENT_IMPORT_PROVIDERS.find(p => p.id === id)?.label || id;
}
