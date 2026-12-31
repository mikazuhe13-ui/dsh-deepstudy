/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 视频学习（YouTube / Invidious）

   配置落点：`<DSH_HOME>/deepstudy/video-settings.json`，插件私有。
   存 provider 选择 + Invidious 连接 + 字幕适配器，并负责把视频字幕抽成
   「时刻 + 一句原文」，交给知识中心当普通文档导入；视频本身不落盘。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { DSH_DATA_DIR_NAME, dshHome } from '../workspace.ts';
import { LoopError } from './store.ts';

export const VIDEO_SETTINGS_VERSION = 1 as const;
export const VIDEO_SETTINGS_LIMITS = Object.freeze({
  baseUrl: 300,
  timeoutMs: 12_000,
});

export type VideoProvider = 'youtube' | 'invidious';
export type TranscriptAdapter = 'youtube-transcript-api' | 'pytube';

export interface VideoSettingsConfig {
  version: typeof VIDEO_SETTINGS_VERSION;
  provider: VideoProvider;
  invidiousApiUrl: string;
  invidiousBrowserUrl: string;
  transcriptAdapter: TranscriptAdapter;
  updatedAt: string;
}

export interface VideoView {
  provider: VideoProvider;
  invidiousApiUrl: string;
  invidiousBrowserUrl: string;
  transcriptAdapter: TranscriptAdapter;
  updatedAt: string;
}

export interface VideoTestResult { reachable: boolean; ms: number }

export interface EmbedOptions { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal }

const charCount = (s: string) => [...s].length;

export function videoSettingsFile(): string {
  return path.join(dshHome(), DSH_DATA_DIR_NAME, 'video-settings.json');
}

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function defaultVideoSettings(): VideoSettingsConfig {
  return {
    version: VIDEO_SETTINGS_VERSION,
    provider: 'youtube',
    invidiousApiUrl: '',
    invidiousBrowserUrl: '',
    transcriptAdapter: 'youtube-transcript-api',
    updatedAt: '',
  };
}

export function parseVideoSettings(raw: unknown): VideoSettingsConfig {
  const config = defaultVideoSettings();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return config;
  const r = raw as Record<string, unknown>;
  if (r.version !== VIDEO_SETTINGS_VERSION) return config;
  if (r.provider === 'invidious') config.provider = 'invidious'; else config.provider = 'youtube';
  config.invidiousApiUrl = typeof r.invidiousApiUrl === 'string'
    ? normalizeBaseUrl(r.invidiousApiUrl).slice(0, VIDEO_SETTINGS_LIMITS.baseUrl) : '';
  config.invidiousBrowserUrl = typeof r.invidiousBrowserUrl === 'string'
    ? normalizeBaseUrl(r.invidiousBrowserUrl).slice(0, VIDEO_SETTINGS_LIMITS.baseUrl) : '';
  if (r.transcriptAdapter === 'pytube') config.transcriptAdapter = 'pytube';
  config.updatedAt = typeof r.updatedAt === 'string' ? r.updatedAt : '';
  return config;
}

export function readVideoSettings(file: string = videoSettingsFile()): VideoSettingsConfig {
  try {
    return parseVideoSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return defaultVideoSettings();
  }
}

export function videoView(config: VideoSettingsConfig): VideoView {
  return {
    provider: config.provider,
    invidiousApiUrl: config.invidiousApiUrl,
    invidiousBrowserUrl: config.invidiousBrowserUrl,
    transcriptAdapter: config.transcriptAdapter,
    updatedAt: config.updatedAt,
  };
}

export function saveVideoSettings(config: VideoSettingsConfig, file: string = videoSettingsFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicPublishSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

function validateUrl(url: string, field: string): string | null {
  if (!url) return null;
  if (charCount(url) > VIDEO_SETTINGS_LIMITS.baseUrl) return `${field} 最多 ${VIDEO_SETTINGS_LIMITS.baseUrl} 个字符。`;
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return `${field} 要以 http:// 或 https:// 开头。`;
  return null;
}

export function applyVideoPatch(current: VideoSettingsConfig, input: unknown, now: string = new Date().toISOString()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false as const, code: 'invalid-video-settings', message: '视频学习设置必须是一个对象。', config: current, changed: false };
  }
  const patch = input as Record<string, unknown>;
  const next: VideoSettingsConfig = { ...current };
  let changed = false;

  if (Object.prototype.hasOwnProperty.call(patch, 'provider')) {
    if (patch.provider !== 'youtube' && patch.provider !== 'invidious') {
      return { ok: false as const, code: 'invalid-video-provider', message: 'provider 只能是 youtube 或 invidious。', config: current, changed: false };
    }
    if (patch.provider !== next.provider) { next.provider = patch.provider; changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'invidiousApiUrl')) {
    if (typeof patch.invidiousApiUrl !== 'string') {
      return { ok: false as const, code: 'invalid-video-url', message: 'Invidious API 地址必须是文字。', config: current, changed: false };
    }
    const url = normalizeBaseUrl(patch.invidiousApiUrl);
    const err = validateUrl(url, 'Invidious API 地址');
    if (err) return { ok: false as const, code: 'invalid-video-url', message: err, config: current, changed: false };
    if (url !== next.invidiousApiUrl) { next.invidiousApiUrl = url; changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'invidiousBrowserUrl')) {
    if (typeof patch.invidiousBrowserUrl !== 'string') {
      return { ok: false as const, code: 'invalid-video-url', message: 'Invidious 浏览器地址必须是文字。', config: current, changed: false };
    }
    const url = normalizeBaseUrl(patch.invidiousBrowserUrl);
    const err = validateUrl(url, 'Invidious 浏览器地址');
    if (err) return { ok: false as const, code: 'invalid-video-url', message: err, config: current, changed: false };
    if (url !== next.invidiousBrowserUrl) { next.invidiousBrowserUrl = url; changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'transcriptAdapter')) {
    if (patch.transcriptAdapter !== 'youtube-transcript-api' && patch.transcriptAdapter !== 'pytube') {
      return { ok: false as const, code: 'invalid-video-transcript', message: '字幕适配器不认识。', config: current, changed: false };
    }
    if (patch.transcriptAdapter !== next.transcriptAdapter) { next.transcriptAdapter = patch.transcriptAdapter; changed = true; }
  }
  if (next.provider === 'invidious' && !next.invidiousApiUrl) {
    return { ok: false as const, code: 'video-incomplete', message: '选了自托管 Invidious 就必须填后端 API 地址。', config: current, changed: false };
  }
  if (changed) next.updatedAt = now;
  return { ok: true as const, config: next, changed };
}

/* ── 连接测试 ─────────────────────────────────────────────────────────── */

export async function testInvidious(url: string, options: EmbedOptions = {}): Promise<VideoTestResult> {
  const started = Date.now();
  if (!url) throw new LoopError(409, 'video-incomplete', '请先填好 Invidious 后端 API 地址。');
  const fetchImpl = options.fetchImpl || fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: options.signal || AbortSignal.timeout(options.timeoutMs || VIDEO_SETTINGS_LIMITS.timeoutMs),
    });
  } catch (error: any) {
    const reason = error && error.name === 'TimeoutError' ? '请求超时' : (error && error.message) || '无法连接';
    throw new LoopError(502, 'video-unreachable', `连不上 Invidious 服务：${reason}`);
  }
  if (!response.ok && response.status >= 500) {
    throw new LoopError(502, 'video-http', `Invidious 服务返回 ${response.status}。`);
  }
  return { reachable: response.ok || response.status < 500, ms: Date.now() - started };
}

/* ── 字幕 / 文字稿 ─────────────────────────────────────────────────────
   视频本身不落盘：把字幕或文字稿抽成「时刻 + 一句原文」，再交给知识中心
   当普通文档导入。这样检索、答疑、出题全部复用现有链路，时间戳还能点回原片。
   ─────────────────────────────────────────────────────────────────────── */

export interface TranscriptSegment { at: number | null; text: string }
export interface TranscriptResult {
  provider: 'youtube' | 'bilibili';
  id: string;
  /** B 站多 P 视频的分 P 序号，从 1 开始；YouTube 恒为 1。 */
  part: number;
  title: string;
  segments: TranscriptSegment[];
}

const TRANSCRIPT_LIMITS = Object.freeze({ segments: 4000, text: 400_000, timeoutMs: 20_000 });

/** 只认公开的视频页链接；短链、watch、shorts、embed 与 B 站 BV 号都归一到 id，B 站额外带分 P。 */
export function parseVideoLink(value: unknown): { provider: 'youtube' | 'bilibili'; id: string; part: number } | null {
  const url = String(value == null ? '' : value).trim();
  if (!url || url.length > VIDEO_SETTINGS_LIMITS.baseUrl) return null;
  const youtube = url.match(/(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|v\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  if (youtube) return { provider: 'youtube', id: youtube[1], part: 1 };
  const bilibili = url.match(/(BV[0-9A-Za-z]{10})/);
  if (bilibili && /bilibili\.com|b23\.tv/i.test(url)) {
    const page = url.match(/[?&]p=(\d{1,3})/);
    return { provider: 'bilibili', id: bilibili[1], part: page ? Math.max(1, Number(page[1])) : 1 };
  }
  return null;
}

function timestampSeconds(raw: string): number {
  if (!/^(?:(?:\d+:)?[0-5]?\d:[0-5]\d|\d+)(?:[.,]\d+)?$/.test(raw)) return NaN;
  return raw.replace(',', '.').split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

function addSegment(out: TranscriptSegment[], at: number | null, text: string): void {
  const last = out[out.length - 1];
  if (at !== null && last?.at === at) {
    last.text += ' ' + text;
    return;
  }
  if (out.length >= TRANSCRIPT_LIMITS.segments) {
    throw new LoopError(413, 'video-text-large', `字幕或文字稿最多 ${TRANSCRIPT_LIMITS.segments} 段，请分批导入。`);
  }
  out.push({ at, text });
}

/** 明显是字幕的内容必须完整通过时间轴校验，不能降级成普通文字稿。 */
export function parseSubtitleText(text: string, allowPlain = true): TranscriptSegment[] {
  if (text.length > TRANSCRIPT_LIMITS.text && charCount(text) > TRANSCRIPT_LIMITS.text) {
    throw new LoopError(413, 'video-text-large', '字幕或文字稿最多 400000 个字符，请分批导入。');
  }
  const out: TranscriptSegment[] = [];
  const source = text.replace(/\r\n?/g, '\n').trim();
  if (!source) return out;
  const blocks = source.split(/\n(?:[ \t]*\n)+/);
  if (!/^WEBVTT\b|-->|^\s*\d+:\d{2}(?::\d{2})?(?:[.,]\d+|\s*[-→=])/m.test(source)) {
    if (allowPlain) for (const block of blocks) addSegment(out, null, block.trim());
    return out;
  }
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim());
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue;
    const arrow = lines.findIndex(line => line.includes('-->'));
    if (arrow < 0 && /^WEBVTT\b/.test(lines[0])) continue;
    if (arrow < 0 || arrow > 1 || lines.slice(arrow + 1).some(line => line.includes('-->'))) return [];
    const cue = lines[arrow].match(/^(\S+?)\s*-->\s*(\S+)(?:\s+.*)?$/);
    if (!cue) return [];
    const start = timestampSeconds(cue[1]);
    const end = timestampSeconds(cue[2]);
    if (!(start < end) || !Number.isSafeInteger(Math.round(end))) return [];
    const body = lines.slice(arrow + 1).join(' ').replace(/<[^<>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!body) return [];
    addSegment(out, Math.round(start), body);
  }
  return out;
}

/** YouTube 的 json3 字幕：events[].tStartMs + segs[].utf8。 */
function segmentsFromJson3(payload: any): TranscriptSegment[] {
  const events = payload && Array.isArray(payload.events) ? payload.events : [];
  const out: TranscriptSegment[] = [];
  for (const event of events) {
    if (!event || !Array.isArray(event.segs)) continue;
    const text = event.segs.map((seg: any) => (seg && typeof seg.utf8 === 'string' ? seg.utf8 : '')).join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (!Number.isFinite(event.tStartMs) || event.tStartMs < 0) return [];
    addSegment(out, Math.round(event.tStartMs / 1000), text);
  }
  return out;
}

function transcriptHeaders(): Record<string, string> {
  return {
    accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  };
}

async function readText(url: string, options: EmbedOptions, headers: Record<string, string> = transcriptHeaders()): Promise<string> {
  const fetchImpl = options.fetchImpl || fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: options.signal || AbortSignal.timeout(options.timeoutMs || TRANSCRIPT_LIMITS.timeoutMs),
    });
  } catch (error: any) {
    const reason = error && error.name === 'TimeoutError' ? '请求超时' : (error && error.message) || '无法连接';
    throw new LoopError(502, 'video-unreachable', `取字幕时连不上外部服务：${reason}`);
  }
  if (!response.ok) throw new LoopError(502, 'video-http', `外部服务返回 ${response.status}。`);
  const text = await response.text();
  if (text.length > TRANSCRIPT_LIMITS.text) throw new LoopError(413, 'video-text-large', '字幕体积超出上限，请换更短的视频。');
  return text;
}

async function readJson(url: string, options: EmbedOptions): Promise<any> {
  const text = await readText(url, options, { ...transcriptHeaders(), accept: 'application/json' });
  try { return JSON.parse(text); } catch { throw new LoopError(502, 'video-http', '外部服务返回的不是 JSON。'); }
}

const NO_CAPTION = '这个视频没有公开字幕。可以把字幕文件或文字稿粘贴进来，一样能导入知识库。';

/** YouTube 原生页：从播放器配置里取第一条字幕轨（含自动字幕），顺带读页面标题。 */
async function youtubeNative(id: string, options: EmbedOptions): Promise<{ title: string; segments: TranscriptSegment[] }> {
  const html = await readText(`https://www.youtube.com/watch?v=${id}&hl=en`, options);
  const heading = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]*)"/i) || html.match(/<title>([^<]*)<\/title>/i);
  const title = heading ? heading[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+-\s+YouTube\s*$/i, '').trim() : '';
  const found = html.match(/"captionTracks":(\[[^\]]*\])/);
  if (!found) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  let tracks: any[] = [];
  try { tracks = JSON.parse(found[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')); } catch { tracks = []; }
  const track = Array.isArray(tracks) ? tracks.find(item => item && typeof item.baseUrl === 'string') : null;
  if (!track) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  const json = await readJson(track.baseUrl + '&fmt=json3', options);
  const segments = segmentsFromJson3(json);
  if (!segments.length) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  return { title, segments };
}

/** 自托管 Invidious：先列字幕轨，再按 label 取 VTT；标题读不到就留空，文档那边有兜底。 */
async function youtubeInvidious(id: string, apiUrl: string, options: EmbedOptions): Promise<{ title: string; segments: TranscriptSegment[] }> {
  const base = normalizeBaseUrl(apiUrl);
  if (!base) throw new LoopError(409, 'video-incomplete', '先填好 Invidious 后端 API 地址，或改回原生 YouTube。');
  const tracks = await readJson(`${base}/api/v1/captions/${id}`, options);
  // 老版本 Invidious 直接回数组，新版本包一层 captions；两种都认。
  const list = Array.isArray(tracks) ? tracks : (tracks && Array.isArray(tracks.captions) ? tracks.captions : []);
  const track = list.find((item: any) => item && typeof item.label === 'string');
  if (!track) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  const vtt = await readText(`${base}/api/v1/captions/${id}?label=${encodeURIComponent(track.label)}`, options);
  const segments = parseSubtitleText(vtt);
  if (!segments.length) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  let title = '';
  try {
    const meta = await readJson(`${base}/api/v1/videos/${id}?fields=title`, options);
    if (meta && typeof meta.title === 'string') title = meta.title.trim();
  } catch { /* 标题只是锦上添花，读不到不影响字幕 */ }
  return { title, segments };
}

/** B 站：BV 号 → 分 P 的 cid → 字幕列表 → 字幕 JSON（无公开字幕时如实报错）。 */
async function bilibiliTranscript(id: string, part: number, options: EmbedOptions): Promise<{ title: string; segments: TranscriptSegment[] }> {
  const view = await readJson(`https://api.bilibili.com/x/web-interface/view?bvid=${id}`, options);
  const data = view && view.data ? view.data : null;
  if (!data) throw new LoopError(404, 'video-not-found', '找不到这个 B 站视频，请检查链接。');
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const page = pages[part - 1];
  const cid = page && page.cid ? page.cid : data.cid;
  const title = typeof data.title === 'string' ? data.title : '';
  const suffix = page && typeof page.part === 'string' && pages.length > 1 ? ` · ${page.part}` : '';
  if (!cid) throw new LoopError(404, 'video-not-found', '找不到这个 B 站视频，请检查链接。');
  const player = await readJson(`https://api.bilibili.com/x/player/v2?bvid=${id}&cid=${cid}`, options);
  const list = player && player.data && player.data.subtitle && Array.isArray(player.data.subtitle.subtitles) ? player.data.subtitle.subtitles : [];
  const track = list.find((item: any) => item && typeof item.subtitle_url === 'string' && item.subtitle_url);
  if (!track) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  const url = track.subtitle_url.startsWith('//') ? 'https:' + track.subtitle_url : track.subtitle_url;
  const json = await readJson(url, options);
  const body = json && Array.isArray(json.body) ? json.body : [];
  const segments: TranscriptSegment[] = [];
  for (const item of body) {
    const text = String((item && item.content) || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (!Number.isFinite(item.from) || item.from < 0) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
    addSegment(segments, Math.floor(item.from), text);
  }
  if (!segments.length) throw new LoopError(409, 'video-no-caption', NO_CAPTION);
  return { title: title + suffix, segments };
}

export async function fetchVideoTranscript(input: { url?: unknown; text?: unknown }, options: EmbedOptions = {}): Promise<TranscriptResult> {
  // 手上有字幕原文就先解析，不联网：文件上传、粘贴文字稿走这条。
  const pasted = typeof input.text === 'string' ? input.text : '';
  if (input.text !== undefined) {
    const segments = parseSubtitleText(pasted);
    if (!segments.length) throw new LoopError(422, 'video-subtitle-empty', '文字稿为空或字幕时间轴不完整，请检查原文。');
    return { provider: 'youtube', id: '', part: 1, title: '', segments };
  }
  const link = parseVideoLink(input.url);
  if (!link) throw new LoopError(422, 'video-unsupported-link', '只支持 YouTube 和 B 站的视频页链接，或直接上传字幕。');
  const settings = readVideoSettings();
  if (link.provider === 'bilibili') {
    const result = await bilibiliTranscript(link.id, link.part, options);
    return { provider: 'bilibili', id: link.id, part: link.part, title: result.title, segments: result.segments };
  }
  const segments = settings.provider === 'invidious'
    ? await youtubeInvidious(link.id, settings.invidiousApiUrl, options)
    : await youtubeNative(link.id, options);
  return { provider: 'youtube', id: link.id, part: 1, title: segments.title, segments: segments.segments };
}

/* ── 路由 ─────────────────────────────────────────────────────────────── */

export async function videoRoute(body: any, options: EmbedOptions = {}): Promise<Response> {
  const op = body && typeof body.op === 'string' ? body.op : 'get';
  const stored = readVideoSettings();
  // 只解析链接身份：没字幕也能先把播放器与来源信息摆出来。
  if (op === 'resolve') {
    const link = parseVideoLink(body.url);
    if (!link) return Response.json({ ok: false, error: { code: 'video-unsupported-link', message: '只支持 YouTube 和 B 站的视频页链接。' } }, { status: 422 });
    return Response.json({ ok: true, data: link });
  }
  if (op === 'transcript') {
    try {
      const data = await fetchVideoTranscript({ url: body.url, text: body.text }, options);
      return Response.json({ ok: true, data });
    } catch (error: any) {
      if (error instanceof LoopError) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status });
      throw error;
    }
  }
  if (op === 'get') return Response.json({ ok: true, data: { ...videoView(stored), configFile: videoSettingsFile() } });
  if (op === 'save') {
    const result = applyVideoPatch(stored, body);
    if (!result.ok) return Response.json({ ok: false, error: { code: result.code, message: result.message } }, { status: 400 });
    if (result.changed) saveVideoSettings(result.config);
    return Response.json({ ok: true, data: videoView(result.config) });
  }
  if (op === 'test') {
    // 测试时允许用草稿（界面先测再存）；没给草稿就用已存的。
    const draft = applyVideoPatch(stored, body, stored.updatedAt);
    const toTest = draft.ok ? draft.config : stored;
    if (toTest.provider === 'youtube') {
      return Response.json({ ok: true, data: { reachable: true, ms: 0, note: '原生 YouTube 直连，不需后端测试。' } });
    }
    try {
      const result = await testInvidious(toTest.invidiousApiUrl, options);
      return Response.json({ ok: true, data: result });
    } catch (error: any) {
      if (error instanceof LoopError) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status });
      throw error;
    }
  }
  return Response.json({ ok: false, error: { code: 'video-operation', message: '只支持读取、保存、测试设置、解析链接或抽取字幕。' } }, { status: 400 });
}
