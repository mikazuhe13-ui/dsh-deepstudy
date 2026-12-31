/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 动态学习画像（五层里的「派生三层」）

   共享记忆 `.learning/MEMORY.yaml` 是学生自己写的（基础画像、教学偏好、长期积累）；
   这里补的是**从真实学习事件算出来**的那三层：学习行为、认知表现、趋势。

   口径只写在这一处：
   - 只认三种学习事件（review.answer / recall.submit / lesson.read），系统事件不进统计；
   - 「独立答对」= 答对且没用提示、不是立即重做；用提示答对算「依赖」不算独立；
   - 每项指标都带 `sampleSize` 与 `confidence`：0–2 样本不足、3–9 初步观察、
     10–29 中等证据、≥30 较充分。等级只表示证据数量，不是统计置信度；
   - 没有证据就是 `value: null`，不拿 0 冒充「表现很差」。

   这些数字全部可重算：缓存在 `<workspace>/.deepstudy/cache/learning-profile.json`，
   按事件条数与首末时间失效，删掉文件也会重算。缓存只是省一次扫描，不是第二份事实。

   不做的事：不推断智力、人格、心理状态、学习风格，也不给「某科没天赋」这类结论。
   ───────────────────────────────────────────────────────────────────────── */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { readSharedMemory } from '../memory-file.ts';
import { studyDataDir } from '../workspace.ts';
import { parseProfile } from './profile.ts';
import type { LearnerProfile } from './profile.ts';
import { LoopError, storeForWorkspace } from './store.ts';

export type ProfileScope = 'global' | 'subject' | 'node';
export type Confidence = 'insufficient' | 'low' | 'medium' | 'high';
export type TrendDirection = 'up' | 'down' | 'flat' | 'unknown';

export const CONFIDENCE_LABELS: Record<Confidence, string> = {
  insufficient: '样本不足',
  low: '初步观察',
  medium: '中等证据',
  high: '较充分证据',
};

/** 证据数量门槛：只回答「有多少条独立证据」，不等于统计显著。 */
export function confidenceOf(sampleSize: number): Confidence {
  if (sampleSize >= 30) return 'high';
  if (sampleSize >= 10) return 'medium';
  if (sampleSize >= 3) return 'low';
  return 'insufficient';
}

export interface CognitiveMetric {
  id: string;
  value: number | null;
  sampleSize: number;
  confidence: Confidence;
  updatedAt: string;
  evidenceIds: string[];
}

export interface BehaviorStats {
  events: number;
  answers: number;
  independentCorrect: number;
  hints: number;
  wrong: number;
  retries: number;
  unsureCorrect: number;
  recallSubmits: number;
  recallGood: number;
  reads: number;
  sessions: number;
  activeDays: number;
  readMinutes: number;
  sessionMinutes: number;
  studyMinutes: number;
  practiceSets: number;
  practiceCompleted: number;
  completionRate: number | null;
  last7Answers: number;
  last7IndependentRate: number | null;
  last30Answers: number;
  firstAt: string;
  lastAt: string;
}

export interface TrendView {
  direction: TrendDirection;
  recentRate: number | null;
  previousRate: number | null;
  sampleSize: number;
}

export interface ProfileLayerEntry {
  text: string;
  source: 'memory' | 'learner' | 'derived';
  key: string;
  at: string;
}

export interface ProfileLayers {
  basic: ProfileLayerEntry[];
  preference: ProfileLayerEntry[];
  behavior: ProfileLayerEntry[];
  cognition: ProfileLayerEntry[];
  accumulation: ProfileLayerEntry[];
}

export interface LearningProfile {
  scope: ProfileScope;
  subjectSlug: string;
  nodeId: string;
  nodeTitle: string;
  generatedAt: string;
  updatedAt: string;
  events: number;
  behavior: BehaviorStats;
  metrics: CognitiveMetric[];
  trend: TrendView;
  layers: ProfileLayers;
  empty: boolean;
  warnings: string[];
  cache: { hit: boolean; file: string; key: string };
}

const CACHE_VERSION = 1;
const CACHE_LIMIT = 12;
const CACHE_FILE = 'cache/learning-profile.json';
const MAX_EVIDENCE_IDS = 20;
const LEARNING_TYPES = new Set(['review.answer', 'recall.submit', 'lesson.read']);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const isoDay = (value: string): string => {
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : '';
};

function cacheFileOf(workspace: string): string {
  return path.join(studyDataDir(workspace), CACHE_FILE);
}

function relativeCacheFile(): string {
  return path.join('.deepstudy', CACHE_FILE).replace(/\\/g, '/');
}

function scopeKeyOf(scope: ProfileScope, subjectSlug: string, nodeId: string): string {
  if (scope === 'subject') return `subject:${subjectSlug}`;
  if (scope === 'node') return `node:${subjectSlug}:${nodeId}`;
  return 'global';
}

function eventScope(event: any): { slug: string; nodeId: string; nodeTitle: string } {
  const skill = event && typeof event.skill === 'object' && event.skill ? event.skill : null;
  const subject = skill && typeof skill.subject === 'object' && skill.subject ? skill.subject : null;
  return {
    slug: text(subject && subject.slug) || text(event && event.subjectSlug),
    nodeId: text(skill && skill.nodeId) || text(event && event.nodeId),
    nodeTitle: text(skill && skill.nodeTitle) || text(event && event.nodeTitle),
  };
}

/** 只读学习者自己填的画像；文件不在/坏掉都给空画像（页面照常打开，不抛）。 */
function readLearnerProfile(workspace: string): LearnerProfile {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(studyDataDir(workspace), 'profile.json'), 'utf8'));
    return parseProfile(raw).profile;
  } catch {
    return parseProfile(null).profile;
  }
}

interface MetricsInput {
  answers: Array<{ event: any; at: number; day: string; correct: boolean; hint: boolean; sure: boolean; variant: boolean; itemId: string }>;
  recalls: Array<{ event: any; at: number; grade: string }>;
}

function ratio(value: number, total: number): number | null {
  return total > 0 ? value / total : null;
}

function evidenceIdsOf(events: any[]): string[] {
  return events
    .slice(-MAX_EVIDENCE_IDS)
    .map(event => text(event && event.id))
    .filter(Boolean);
}

function latestAt(events: any[]): string {
  let best = '';
  let bestMs = -Infinity;
  for (const event of events) {
    const at = text(event && event.at);
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && ms > bestMs) { bestMs = ms; best = at; }
  }
  return best;
}

function metric(id: string, value: number | null, sampleSize: number, at: string, ids: string[]): CognitiveMetric {
  return {
    id,
    value: value === null ? null : Math.round(value * 1000) / 1000,
    sampleSize,
    confidence: confidenceOf(sampleSize),
    updatedAt: at,
    evidenceIds: ids,
  };
}

function computeMetrics(input: MetricsInput, updatedAt: string, allIds: string[]): CognitiveMetric[] {
  const answers = input.answers;
  const metrics: CognitiveMetric[] = [];
  const independent = answers.filter(row => row.correct && !row.hint);
  metrics.push(metric('independentRate', ratio(independent.length, answers.length), answers.length, updatedAt, allIds));
  const hints = answers.filter(row => row.hint);
  metrics.push(metric('hintDependency', ratio(hints.length, answers.length), answers.length, updatedAt, allIds));
  const variants = answers.filter(row => row.variant);
  metrics.push(metric('transferRate', ratio(variants.filter(row => row.correct && !row.hint).length, variants.length), variants.length, updatedAt, allIds));
  const sure = answers.filter(row => row.sure);
  metrics.push(metric('confidenceBias', ratio(sure.filter(row => !row.correct).length, sure.length), sure.length, updatedAt, allIds));

  // 知识稳定性：同一道题在不同日期都独立答对过；分母是「独立答对过至少一次」的题。
  const daysByItem = new Map<string, Set<string>>();
  for (const row of independent) {
    const set = daysByItem.get(row.itemId) || new Set<string>();
    set.add(row.day);
    daysByItem.set(row.itemId, set);
  }
  const stableItems = [...daysByItem.values()].filter(days => days.size >= 2).length;
  metrics.push(metric('stability', ratio(stableItems, daysByItem.size), daysByItem.size, updatedAt, allIds));

  // 错误复发率：答错 → 后来独立答对（算纠正）→ 纠正之后又答错。分母是「纠正过」的题。
  const byItem = new Map<string, MetricsInput['answers']>();
  for (const row of answers) {
    const list = byItem.get(row.itemId) || [];
    list.push(row);
    byItem.set(row.itemId, list);
  }
  let corrected = 0;
  let recurrent = 0;
  for (const rows of byItem.values()) {
    const ordered = rows.slice().sort((a, b) => a.at - b.at);
    let wrongBefore = false;
    let correctedAt = -1;
    for (const row of ordered) {
      if (!row.correct) {
        if (correctedAt >= 0 && row.at > correctedAt) recurrent += 1;
        wrongBefore = true;
        continue;
      }
      if (wrongBefore && !row.hint && correctedAt < 0) correctedAt = row.at;
    }
    if (correctedAt >= 0) corrected += 1;
  }
  metrics.push(metric('errorRecurrence', ratio(recurrent, corrected), corrected, updatedAt, allIds));

  const recalls = input.recalls;
  metrics.push(metric('recallRate', ratio(recalls.filter(row => row.grade === 'good').length, recalls.length), recalls.length, updatedAt, allIds));
  return metrics;
}

function computeTrend(answers: MetricsInput['answers'], now: number): TrendView {
  const DAY = 86_400_000;
  const recent = answers.filter(row => row.at >= now - 7 * DAY);
  const previous = answers.filter(row => row.at >= now - 14 * DAY && row.at < now - 7 * DAY);
  const recentRate = ratio(recent.filter(row => row.correct && !row.hint).length, recent.length);
  const previousRate = ratio(previous.filter(row => row.correct && !row.hint).length, previous.length);
  const sampleSize = recent.length + previous.length;
  if (recentRate === null || previousRate === null) {
    return { direction: 'unknown', recentRate, previousRate, sampleSize };
  }
  const delta = recentRate - previousRate;
  return {
    direction: delta > 0.05 ? 'up' : delta < -0.05 ? 'down' : 'flat',
    recentRate,
    previousRate,
    sampleSize,
  };
}

export interface MeasuredEvents {
  /** 参与统计的学习事件（已按课程/知识点收窄并按时间排序）。 */
  scoped: any[];
  answers: MetricsInput['answers'];
  recalls: MetricsInput['recalls'];
  metrics: CognitiveMetric[];
  trend: TrendView;
  updatedAt: string;
}

export interface MeasureInput {
  scope?: string;
  subjectSlug?: string;
  nodeId?: string;
  /** 趋势窗口的「此刻」；默认当前时间，单测可以钉住。 */
  now?: number;
}

/**
 * 从事件流算指标与趋势：画像页（异步）与自适应教学（系统提示每轮的同步路径）共用这一份口径，
 * 不各算一套。只读事件数组，不碰磁盘。
 */
export function measureLearningEvents(events: any[], input: MeasureInput = {}): MeasuredEvents {
  const scope = input.scope === 'subject' ? 'subject' : input.scope === 'node' ? 'node' : 'global';
  const subjectSlug = text(input.subjectSlug);
  const nodeId = text(input.nodeId).replace(/^node:/, '');
  const scoped: any[] = (Array.isArray(events) ? events : []).filter(event => {
    if (!event || typeof event.type !== 'string' || !LEARNING_TYPES.has(event.type)) return false;
    if (!Number.isFinite(Date.parse(text(event.at)))) return false;
    const where = eventScope(event);
    if (scope === 'subject') return where.slug === subjectSlug;
    if (scope === 'node') return where.slug === subjectSlug && where.nodeId === nodeId;
    return true;
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const answers: MetricsInput['answers'] = [];
  const recalls: MetricsInput['recalls'] = [];
  for (const event of scoped) {
    if (event.type === 'review.answer') {
      if (event.retry === true) continue; // 立即重做不算独立证据，只在行为统计里单独计 retries
      answers.push({
        event,
        at: Date.parse(event.at),
        day: isoDay(event.at),
        correct: event.correct === true,
        hint: event.usedHint === true,
        sure: event.confidence === 'sure',
        variant: event.itemKind === 'variant',
        itemId: text(event.itemId) || text(event.id),
      });
    } else if (event.type === 'recall.submit') {
      recalls.push({ event, at: Date.parse(event.at), grade: text(event.grade) });
    }
  }
  const updatedAt = latestAt(scoped);
  const metrics = computeMetrics({ answers, recalls }, updatedAt, evidenceIdsOf(scoped));
  return { scoped, answers, recalls, metrics, trend: computeTrend(answers, input.now ?? Date.now()), updatedAt };
}

function computeBehavior(events: any[], answers: MetricsInput['answers'], recalls: MetricsInput['recalls'], snapshot: any): BehaviorStats {
  const days = new Set<string>();
  const sessionIds = new Set<string>();
  const sessionSpan = new Map<string, { first: number; last: number }>();
  let readMs = 0;
  for (const event of events) {
    const at = Date.parse(text(event && event.at));
    if (Number.isFinite(at)) days.add(isoDay(text(event.at)));
    const sessionId = text(event && event.sessionId);
    if (sessionId) {
      sessionIds.add(sessionId);
      const span = sessionSpan.get(sessionId);
      if (!span) sessionSpan.set(sessionId, { first: at, last: at });
      else { span.first = Math.min(span.first, at); span.last = Math.max(span.last, at); }
    }
    if (event && event.type === 'lesson.read') {
      const activeMs = Number(event.activeMs);
      if (Number.isFinite(activeMs) && activeMs > 0) readMs += Math.min(6 * 3600_000, activeMs);
    }
  }
  let sessionMinutes = 0;
  for (const span of sessionSpan.values()) {
    if (!Number.isFinite(span.first) || !Number.isFinite(span.last) || span.last <= span.first) continue;
    sessionMinutes += Math.min(120, Math.max(1, Math.round((span.last - span.first) / 60_000)));
  }
  const readMinutes = Math.round(readMs / 60_000);
  const sets: any[] = Array.isArray(snapshot && snapshot.sets) ? snapshot.sets : [];
  const byItem: Map<string, unknown> = snapshot && snapshot.byItem instanceof Map ? snapshot.byItem : new Map();
  let completed = 0;
  for (const set of sets) {
    const items = Array.isArray(set && set.items) ? set.items : [];
    if (!items.length) continue;
    if (items.every((item: any) => item && byItem.has(item.id))) completed += 1;
  }
  const now = Date.now();
  const last7 = answers.filter(row => row.at >= now - 7 * 86_400_000);
  const last30 = answers.filter(row => row.at >= now - 30 * 86_400_000);
  return {
    events: events.length,
    answers: answers.length,
    independentCorrect: answers.filter(row => row.correct && !row.hint).length,
    hints: answers.filter(row => row.hint).length,
    wrong: answers.filter(row => !row.correct).length,
    retries: answers.filter(row => row.event && row.event.retry === true).length,
    unsureCorrect: answers.filter(row => row.correct && row.event && row.event.confidence === 'unsure').length,
    recallSubmits: recalls.length,
    recallGood: recalls.filter(row => row.grade === 'good').length,
    reads: events.filter(event => event && event.type === 'lesson.read').length,
    sessions: sessionIds.size,
    activeDays: days.size,
    readMinutes,
    sessionMinutes,
    studyMinutes: readMinutes + sessionMinutes,
    practiceSets: sets.length,
    practiceCompleted: completed,
    completionRate: ratio(completed, sets.length),
    last7Answers: last7.length,
    last7IndependentRate: ratio(last7.filter(row => row.correct && !row.hint).length, last7.length),
    last30Answers: last30.length,
    firstAt: events.length ? text(events[0].at) : '',
    lastAt: events.length ? text(events[events.length - 1].at) : '',
  };
}

function behaviorEntries(behavior: BehaviorStats): ProfileLayerEntry[] {
  const entries: ProfileLayerEntry[] = [];
  if (behavior.answers) {
    entries.push({
      text: `已作答 ${behavior.answers} 次，独立答对 ${behavior.independentCorrect} 次${behavior.hints ? `，用了 ${behavior.hints} 次提示` : ''}。`,
      source: 'derived', key: '作答', at: behavior.lastAt,
    });
  }
  if (behavior.studyMinutes) {
    entries.push({
      text: `累计学习约 ${behavior.studyMinutes} 分钟（阅读停留 ${behavior.readMinutes} 分钟 + ${behavior.sessions} 次作答会话 ${behavior.sessionMinutes} 分钟）。`,
      source: 'derived', key: '时长', at: behavior.lastAt,
    });
  }
  if (behavior.practiceSets) {
    entries.push({
      text: `专项题组完成 ${behavior.practiceCompleted} / ${behavior.practiceSets} 组${behavior.completionRate === null ? '' : `（完成率 ${Math.round(behavior.completionRate * 100)}%）`}。`,
      source: 'derived', key: '完成率', at: behavior.lastAt,
    });
  }
  if (behavior.activeDays) {
    entries.push({
      text: `在 ${behavior.activeDays} 个学习日留下记录，最近 7 天作答 ${behavior.last7Answers} 次。`,
      source: 'derived', key: '频率', at: behavior.lastAt,
    });
  }
  return entries;
}

const METRIC_TEXT: Record<string, (metric: CognitiveMetric) => string> = {
  independentRate: row => `独立完成率 ${pct(row.value)}：不靠提示自己答对的比例。`,
  hintDependency: row => `提示依赖率 ${pct(row.value)}：用到提示的作答占比。`,
  transferRate: row => `知识迁移率 ${pct(row.value)}：换情境的变式题能独立答对的比例。`,
  confidenceBias: row => `自信偏差 ${pct(row.value)}：选了「确定」却答错的比例。`,
  stability: row => `知识稳定性 ${pct(row.value)}：同一道题在不同日期都独立答对的比例。`,
  errorRecurrence: row => `错误复发率 ${pct(row.value)}：纠正之后又答错的比例。`,
  recallRate: row => `闭卷复述表现 ${pct(row.value)}：复述评为「能讲清楚」的比例。`,
};

function pct(value: number | null): string {
  return value === null ? '还没有证据' : `${Math.round(value * 100)}%`;
}

function cognitionEntries(metrics: CognitiveMetric[]): ProfileLayerEntry[] {
  return metrics
    .filter(row => row.value !== null)
    .map(row => ({
      text: `${METRIC_TEXT[row.id] ? METRIC_TEXT[row.id](row) : row.id}（${row.sampleSize} 条证据，${CONFIDENCE_LABELS[row.confidence]}）`,
      source: 'derived' as const, key: row.id, at: row.updatedAt,
    }));
}

/* ── 缓存 ──────────────────────────────────────────────────────────────── */

interface CacheEntry { key: string; generatedAt: string; profile: LearningProfile }
interface CacheFile { version: number; entries: Record<string, CacheEntry> }

function readCache(workspace: string): CacheFile {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFileOf(workspace), 'utf8'));
    if (!raw || raw.version !== CACHE_VERSION || typeof raw.entries !== 'object' || !raw.entries) {
      return { version: CACHE_VERSION, entries: {} };
    }
    return { version: CACHE_VERSION, entries: raw.entries as Record<string, CacheEntry> };
  } catch {
    return { version: CACHE_VERSION, entries: {} };
  }
}

function writeCache(workspace: string, file: CacheFile): void {
  const keys = Object.keys(file.entries);
  if (keys.length > CACHE_LIMIT) {
    for (const key of keys.slice(0, keys.length - CACHE_LIMIT)) delete file.entries[key];
  }
  const target = cacheFileOf(workspace);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    atomicPublishSync(target, `${JSON.stringify(file, null, 2)}\n`);
  } catch {
    // 缓存写不进去不影响这次结果：下次重算一遍就行。
  }
}

function eventsKey(events: any[], snapshot: any): string {
  const last = events.length ? text(events[events.length - 1].at) : '';
  const first = events.length ? text(events[0].at) : '';
  const subjects = Array.isArray(snapshot && snapshot.subjects) ? snapshot.subjects.length : 0;
  return createHash('sha256').update(`${events.length}|${first}|${last}|${subjects}`, 'utf8').digest('hex').slice(0, 16);
}

export interface ProfileInput {
  scope?: string;
  subjectSlug?: string;
  nodeId?: string;
  recompute?: boolean;
}

/** 读画像：默认走缓存；事件有变化或强制重算时重新派生。没有事件时返回空画像，不编数字。 */
export async function learningProfile(workspace: string, input: ProfileInput = {}): Promise<LearningProfile> {
  const scope: ProfileScope = input.scope === 'subject' ? 'subject' : input.scope === 'node' ? 'node' : 'global';
  const subjectSlug = text(input.subjectSlug);
  const nodeId = text(input.nodeId).replace(/^node:/, '');
  if (scope === 'subject' && !subjectSlug) throw new LoopError(400, 'profile-scope', '按课程看画像需要指定课程。');
  if (scope === 'node' && (!subjectSlug || !nodeId)) throw new LoopError(400, 'profile-scope', '按知识点看画像需要指定课程与节点。');

  const snapshot: any = await storeForWorkspace(workspace).snapshot();
  const allEvents: any[] = Array.isArray(snapshot && snapshot.events) ? snapshot.events : [];
  const key = eventsKey(allEvents, snapshot);
  const scopeKey = scopeKeyOf(scope, subjectSlug, nodeId);
  const file = readCache(workspace);
  const cached = file.entries[scopeKey];
  if (!input.recompute && cached && cached.key === key && cached.profile && cached.profile.scope === scope) {
    return { ...cached.profile, cache: { hit: true, file: relativeCacheFile(), key } };
  }

  const warnings: string[] = Array.isArray(snapshot && snapshot.warnings) ? snapshot.warnings.slice() : [];
  const measured = measureLearningEvents(allEvents, { scope, subjectSlug, nodeId });
  const { scoped, answers, recalls, metrics, trend, updatedAt } = measured;
  const behavior = computeBehavior(scoped, answers, recalls, snapshot);
  // retries 要在完整事件里数：上面把重做排除出独立证据，但行为统计需要知道重做过几次。
  behavior.retries = scoped.filter(event => event.type === 'review.answer' && event.retry === true).length;

  const shared = readSharedMemory(workspace, { warn: false });
  const learner = readLearnerProfile(workspace);
  const sectionEntries = (heading: string): ProfileLayerEntry[] => {
    const found = shared.view.sections.find(section => section.heading === heading);
    if (!found) return [];
    return found.entries.map(entry => ({
      text: entry.key ? `${entry.key}：${entry.content}` : entry.content,
      source: 'memory' as const, key: entry.key, at: '',
    }));
  };
  const basic: ProfileLayerEntry[] = [...sectionEntries('我是谁')];
  if (learner.goal) basic.push({ text: `学习目标：${learner.goal}`, source: 'learner', key: '学习目标', at: learner.updatedAt });
  if (learner.examDate) basic.push({ text: `考试日期：${learner.examDate}`, source: 'learner', key: '考试日期', at: learner.updatedAt });
  const preference: ProfileLayerEntry[] = [...sectionEntries('教学偏好')];
  if (learner.explanationStyle) preference.push({ text: `讲解偏好：${learner.explanationStyle}`, source: 'learner', key: '讲解偏好', at: learner.updatedAt });
  for (const trap of learner.traps.filter(item => item.status === 'active')) {
    preference.push({ text: `留意卡点：${trap.text}`, source: 'learner', key: '卡点', at: trap.createdAt });
  }
  const accumulation: ProfileLayerEntry[] = shared.view.accumulations.map(entry => ({
    text: entry.key ? `${entry.key}：${entry.content}` : entry.content,
    source: 'memory' as const, key: entry.key, at: '',
  }));

  const profile: LearningProfile = {
    scope, subjectSlug, nodeId,
    nodeTitle: scope === 'node' ? text(scoped[scoped.length - 1] && eventScope(scoped[scoped.length - 1]).nodeTitle) : '',
    generatedAt: new Date().toISOString(),
    updatedAt,
    events: scoped.length,
    behavior,
    metrics,
    trend,
    layers: { basic, preference, behavior: behaviorEntries(behavior), cognition: cognitionEntries(metrics), accumulation },
    empty: scoped.length === 0 && basic.length === 0 && preference.length === 0 && accumulation.length === 0,
    warnings,
    cache: { hit: false, file: relativeCacheFile(), key },
  };
  file.entries[scopeKey] = { key, generatedAt: profile.generatedAt, profile };
  writeCache(workspace, file);
  return profile;
}

/** 删缓存 = 下一次打开重算（界面上的「重新计算」走这里）。 */
export function clearProfileCache(workspace: string): void {
  try { fs.unlinkSync(cacheFileOf(workspace)); } catch { /* 缓存本来就不在 */ }
}
