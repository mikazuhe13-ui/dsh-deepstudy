/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 自适应教学（RC5.4 第二阶段）

   记忆页回答的是「你记住了我什么」；这里回答「这些记忆该怎样改变这一轮的教学」：
   讲多深、举多少例子、练习给多难、先复习哪个点、哪些结论不要再提。

   口径只有一处（`deriveStrategy` 纯函数）：
   - 只用已有证据：思维导图式的派生指标（独立完成率、提示依赖率、迁移率、自信偏差、
     错误复发率、复述表现、近期趋势）+ 用户确认过的长期记忆；
   - 每调整一档都要能指着一条证据说清依据；没有证据就保持常规档，不猜「你应该很难」；
   - 门槛写死：提示依赖 ≥40%（≥3 条）、独立完成 ≤50% 或 ≥80%（≥10 条）、
     错误复发 ≥30%（≥3 条）、迁移 ≤50% 或 ≥80%、复述 ≤50% 或 ≥80%、自信偏差 ≥30%；
   - 「优先复习」只取生命周期里 `active` 的薄弱点；`resolved` / `uncertain` /
     `candidate` / `archived` 只进「不要再当薄弱点」，不反过来当结论。

   两条读取路径共用一套规则：
   - `teachingStrategy`（异步，记忆页预览）：走 learningProfile，带行为统计，数字与
     「学习行为分析」区一致；
   - `teachingStrategySync`（同步，系统提示每轮）：直接读 `.deepstudy/events.ndjson`
     并用同一份 `measureLearningEvents` 算指标；文件过大（> 4MB）时退回「无证据」的
     常规档，而不是拿旧数字冒充现状。进程内按 size+mtime 记忆解析结果，不重复扫盘。

   只读：不写记忆、不改会话；设置单独存 `.deepstudy/teaching-strategy.json`（默认开）。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { readSharedMemory } from '../memory-file.ts';
import { studyDataDir } from '../workspace.ts';
import { CONFIDENCE_LABELS, confidenceOf, learningProfile, measureLearningEvents } from './learning-profile.ts';
import type { CognitiveMetric, Confidence, TrendView } from './learning-profile.ts';
import { readContextSettings, scenarioForStudyMode } from './memory-context.ts';
import type { ContextScenario } from './memory-context.ts';
import { readLifecycle } from './memory-lifecycle.ts';
import type { MemoryLifecycleItem } from './memory-lifecycle.ts';
import { parseProfile } from './profile.ts';
import { sessionStudyArea } from './study-areas.ts';
import { getStudyMode } from './study-modes.ts';

export const ADAPTIVE_SECTION = 'deepstudy:adaptive-teaching';
/** 跟在「教学记忆」（10252）之后：先给事实，再给怎么教。 */
export const ADAPTIVE_ORDER = 10253;
export const STRATEGY_FILE = 'teaching-strategy.json';
export const STRATEGY_LIMITS = Object.freeze({ focus: 3, avoid: 5, preferences: 5, eventsBytes: 4 * 1024 * 1024 });

/** 参与自适应教学的会话模式：只有真要「讲/练/建课」的模式才值得改教学方式。 */
export const ADAPTIVE_MODES: readonly string[] = Object.freeze(['chat', 'ask', 'solve', 'quiz', 'course-design']);

export type TeachingDepth = 'brief' | 'standard' | 'deep';
export type ExampleDensity = 'few' | 'balanced' | 'many';
export type PracticeDifficulty = 'gentle' | 'standard' | 'stretch';
export type StrategyScope = 'global' | 'subject' | 'node';
export type AvoidReason = 'resolved' | 'uncertain' | 'candidate' | 'archived';

export const DEPTH_LABELS: Record<TeachingDepth, string> = { brief: '简洁', standard: '常规', deep: '深入' };
export const EXAMPLE_LABELS: Record<ExampleDensity, string> = { few: '少而精', balanced: '适量', many: '多举例' };
export const PRACTICE_LABELS: Record<PracticeDifficulty, string> = { gentle: '循序渐进', standard: '常规', stretch: '适度加难' };
export const SCENARIO_LABELS: Record<ContextScenario, string> = {
  'new-course': '新课程',
  explain: '知识讲解',
  practice: '习题训练',
  exam: '考前复习',
  plan: '学习规划',
};
const AVOID_LABELS: Record<AvoidReason, string> = {
  resolved: '用户确认已解决',
  uncertain: '证据不一致，待复核',
  candidate: '待确认，未经用户确认',
  archived: '用户已忽略',
};
const METRIC_NAMES: Record<string, string> = {
  independentRate: '独立完成率',
  hintDependency: '提示依赖率',
  transferRate: '知识迁移率',
  confidenceBias: '自信偏差',
  stability: '知识稳定性',
  errorRecurrence: '错误复发率',
  recallRate: '闭卷复述',
};

export interface StrategySignal {
  id: string;
  /** 一句话依据：指标数值、证据数、等级与建议动作。 */
  text: string;
  value: number | null;
  sampleSize: number;
  confidence: Confidence;
  direction: 'support' | 'stretch';
}

export interface StrategyFocus {
  id: string;
  text: string;
  subjectSlug: string;
  nodeId: string;
  nodeTitle: string;
  evidenceCount: number;
}

export interface StrategyAvoid {
  id: string;
  text: string;
  reason: AvoidReason;
}

export interface StrategyEvidence {
  /** 参与统计的学习事件条数。 */
  events: number;
  /** 最近一条证据的时间；没有证据是空串。 */
  asOf: string;
  /** `events` = 这次真的按事件算过；`none` = 没证据或事件日志过大而退回常规档。 */
  source: 'events' | 'none';
}

export interface TeachingStrategy {
  enabled: boolean;
  /** 与常规档不同：至少一档被证据改动。 */
  adaptive: boolean;
  scenario: ContextScenario;
  mode: string;
  scope: StrategyScope;
  subjectSlug: string;
  nodeId: string;
  depth: TeachingDepth;
  examples: ExampleDensity;
  practice: PracticeDifficulty;
  /** 支撑分 - 推进分；只用于解释档位，不是「能力分数」。 */
  score: number;
  signals: StrategySignal[];
  focus: StrategyFocus[];
  avoid: StrategyAvoid[];
  preferences: string[];
  evidence: StrategyEvidence;
  generatedAt: string;
  note: string;
}

export interface StrategySettings { enabled: boolean }

export const DEFAULT_STRATEGY_SETTINGS: StrategySettings = Object.freeze({ enabled: true });

export interface StrategyInput {
  mode?: string;
  scenario?: string;
  scope?: string;
  subjectSlug?: string;
  nodeId?: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const percent = (value: number | null): string => (value === null ? '—' : `${Math.round(value * 100)}%`);

function settingsFile(workspace: string): string {
  return path.join(studyDataDir(path.resolve(workspace)), STRATEGY_FILE);
}

/** 读设置：文件不在/坏掉一律当开启（教学策略默认生效，用户可关）。 */
export function readStrategySettings(workspace: string): StrategySettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(workspace), 'utf8'));
    return { enabled: !(raw && raw.enabled === false) };
  } catch {
    return { enabled: DEFAULT_STRATEGY_SETTINGS.enabled };
  }
}

export function saveStrategySettings(workspace: string, patch: any): StrategySettings {
  const current = readStrategySettings(workspace);
  const next: StrategySettings = { enabled: patch && patch.enabled === false ? false : patch && patch.enabled === true ? true : current.enabled };
  const target = settingsFile(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicPublishSync(target, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`);
  return next;
}

/* ── 事件：同步读，按 size+mtime 记忆 ─────────────────────────────────── */

const EVENTS_FILE = 'events.ndjson';
const eventMemo = new Map<string, { size: number; mtimeMs: number; events: any[] }>();

/** 同步读事件日志。日志过大时不解析（退回常规档），也不把半份统计当证据。 */
function readEventsSync(workspace: string): { events: any[]; truncated: boolean } {
  const file = path.join(studyDataDir(path.resolve(workspace)), EVENTS_FILE);
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return { events: [], truncated: false }; }
  const memo = eventMemo.get(file);
  if (memo && memo.size === stat.size && memo.mtimeMs === stat.mtimeMs) return { events: memo.events, truncated: false };
  if (stat.size > STRATEGY_LIMITS.eventsBytes) return { events: [], truncated: true };
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return { events: [], truncated: false }; }
  const events: any[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const body = line.trim();
    if (!body) continue;
    try { events.push(JSON.parse(body)); } catch { /* 坏行跳过：一行坏不该让整轮没有策略 */ }
  }
  if (eventMemo.size >= 8) {
    const oldest = eventMemo.keys().next();
    if (!oldest.done) eventMemo.delete(oldest.value);
  }
  eventMemo.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, events });
  return { events, truncated: false };
}

/* ── 事实收集 ─────────────────────────────────────────────────────────── */

function resolveScope(input: StrategyInput): { scope: StrategyScope; subjectSlug: string; nodeId: string } {
  const subjectSlug = text(input.subjectSlug);
  const nodeId = text(input.nodeId).replace(/^node:/, '');
  const scope: StrategyScope = input.scope === 'subject' ? 'subject' : input.scope === 'node' ? 'node' : nodeId && subjectSlug ? 'node' : subjectSlug ? 'subject' : 'global';
  if (scope === 'node' && (!subjectSlug || !nodeId)) return { scope: 'global', subjectSlug: '', nodeId: '' };
  if (scope === 'subject' && !subjectSlug) return { scope: 'global', subjectSlug: '', nodeId: '' };
  return { scope, subjectSlug, nodeId };
}

/** 记忆条目是否与这次教学有关：没指定课程时不做课程过滤（全局预览）。 */
function inScope(item: MemoryLifecycleItem, subjectSlug: string, nodeId: string): boolean {
  if (item.scope === 'node') {
    if (!subjectSlug) return true;
    if (item.subjectSlug !== subjectSlug) return false;
    return !nodeId || item.nodeId === nodeId;
  }
  if (item.scope === 'subject') return !subjectSlug || item.subjectSlug === subjectSlug;
  return true;
}

function lifecycleFacts(workspace: string, subjectSlug: string, nodeId: string): { focus: StrategyFocus[]; avoid: StrategyAvoid[] } {
  const scoped = readLifecycle(workspace).filter(item => inScope(item, subjectSlug, nodeId));
  const focus = scoped
    .filter(item => item.status === 'active' && item.kind === 'weakness')
    .sort((a, b) => b.evidenceCount - a.evidenceCount || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, STRATEGY_LIMITS.focus)
    .map(item => ({
      id: item.id,
      text: item.content,
      subjectSlug: item.subjectSlug,
      nodeId: item.nodeId,
      nodeTitle: item.nodeTitle,
      evidenceCount: item.evidenceCount,
    }));
  const avoid = scoped
    .filter(item => item.status !== 'active')
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, STRATEGY_LIMITS.avoid)
    .map(item => ({ id: item.id, text: item.content, reason: item.status as AvoidReason }));
  return { focus, avoid };
}

/** 用户自己写的教学偏好：只原样列出，不从字面猜任何结论。 */
function memoryPreferences(workspace: string): string[] {
  const shared = readSharedMemory(workspace, { warn: false });
  const found = shared.view.sections.find(section => section.heading === '教学偏好');
  const entries = found
    ? found.entries.map(entry => (entry.key ? `${entry.key}：${entry.content}` : entry.content)).map(body => body.trim()).filter(Boolean)
    : [];
  return entries.slice(0, STRATEGY_LIMITS.preferences);
}

function learnerPreferences(workspace: string): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(studyDataDir(path.resolve(workspace)), 'profile.json'), 'utf8'));
    const profile = parseProfile(raw).profile;
    return profile.explanationStyle ? [`讲解偏好：${profile.explanationStyle}`] : [];
  } catch {
    return [];
  }
}

/* ── 规则：支撑 / 推进 ────────────────────────────────────────────────── */

export interface StrategyFacts {
  enabled: boolean;
  scenario: ContextScenario;
  mode: string;
  scope: StrategyScope;
  subjectSlug: string;
  nodeId: string;
  metrics: CognitiveMetric[];
  trend: TrendView | null;
  focus: StrategyFocus[];
  avoid: StrategyAvoid[];
  preferences: string[];
  evidence: StrategyEvidence;
}

interface Evaluation {
  support: number;
  stretch: number;
  signals: StrategySignal[];
}

function evaluate(facts: StrategyFacts): Evaluation {
  const byId = new Map(facts.metrics.map(metric => [metric.id, metric]));
  const signals: StrategySignal[] = [];
  let support = 0;
  let stretch = 0;

  const push = (metric: CognitiveMetric, weight: number, direction: 'support' | 'stretch', advice: string) => {
    if (direction === 'support') support += weight; else stretch += weight;
    signals.push({
      id: metric.id,
      text: `${METRIC_NAMES[metric.id] || metric.id} ${percent(metric.value)}（${metric.sampleSize} 条证据，${CONFIDENCE_LABELS[metric.confidence]}）：${advice}。`,
      value: metric.value,
      sampleSize: metric.sampleSize,
      confidence: metric.confidence,
      direction,
    });
  };
  const metric = (id: string): CognitiveMetric | null => byId.get(id) || null;

  const hint = metric('hintDependency');
  if (hint && hint.value !== null && hint.sampleSize >= 3 && hint.value >= 0.4) push(hint, 2, 'support', '不少作答靠提示，先讲清再练');

  const independent = metric('independentRate');
  if (independent && independent.value !== null && independent.sampleSize >= 10 && independent.value <= 0.5) push(independent, 2, 'support', '独立作答比例偏低，练习先降难度');
  if (independent && independent.value !== null && independent.sampleSize >= 10 && independent.value >= 0.8) push(independent, 2, 'stretch', '多数能独立做对，可以少铺垫、适度加难');

  const recurrence = metric('errorRecurrence');
  if (recurrence && recurrence.value !== null && recurrence.sampleSize >= 3 && recurrence.value >= 0.3) push(recurrence, 1, 'support', '纠正后又错，需要对比辨析与更短复习间隔');

  const transfer = metric('transferRate');
  if (transfer && transfer.value !== null && transfer.sampleSize >= 3 && transfer.value <= 0.5) push(transfer, 1, 'support', '换情境就不稳，例子要换情境讲');
  if (transfer && transfer.value !== null && transfer.sampleSize >= 5 && transfer.value >= 0.8) push(transfer, 1, 'stretch', '换情境也能独立做对，可以给更难的变式');

  const recall = metric('recallRate');
  if (recall && recall.value !== null && recall.sampleSize >= 3 && recall.value <= 0.5) push(recall, 1, 'support', '闭卷复述还不能讲清楚，先补讲再练');
  if (recall && recall.value !== null && recall.sampleSize >= 3 && recall.value >= 0.8) push(recall, 1, 'stretch', '能闭卷讲清楚，可以减少铺垫');

  const bias = metric('confidenceBias');
  if (bias && bias.value !== null && bias.sampleSize >= 3 && bias.value >= 0.3) push(bias, 0.5, 'support', '选了「确定」却答错，练习后要求自我校验');

  const trend = facts.trend;
  if (trend && trend.direction !== 'unknown' && trend.direction !== 'flat' && trend.sampleSize >= 4) {
    const direction: 'support' | 'stretch' = trend.direction === 'down' ? 'support' : 'stretch';
    if (direction === 'support') support += 1; else stretch += 1;
    signals.push({
      id: 'trend',
      text: `近期独立完成率 ${percent(trend.recentRate)}，前一周 ${percent(trend.previousRate)}（${trend.sampleSize} 次作答）：${direction === 'support' ? '近一周在下滑' : '近一周在回升'}。`,
      value: trend.recentRate,
      sampleSize: trend.sampleSize,
      confidence: confidenceOf(trend.sampleSize),
      direction,
    });
  }
  return { support, stretch, signals };
}

/** 规则口径：净支撑分 ≥2 加讲解量与例子；≤-2 收讲解；练习在 1.5 处分档。 */
export function deriveStrategy(facts: StrategyFacts): TeachingStrategy {
  const base = {
    scenario: facts.scenario,
    mode: text(facts.mode) || 'chat',
    scope: facts.scope,
    subjectSlug: facts.subjectSlug,
    nodeId: facts.nodeId,
    focus: facts.focus,
    avoid: facts.avoid,
    preferences: facts.preferences,
    evidence: facts.evidence,
    generatedAt: new Date().toISOString(),
  };
  if (!facts.enabled) {
    return {
      ...base, enabled: false, adaptive: false,
      depth: 'standard', examples: 'balanced', practice: 'standard', score: 0, signals: [],
      note: '自适应教学已关闭：这一轮按常规深度与难度讲。',
    };
  }
  const { support, stretch, signals } = evaluate(facts);
  const score = Math.round((support - stretch) * 10) / 10;
  const depth: TeachingDepth = score >= 2 ? 'deep' : score <= -2 ? 'brief' : 'standard';
  const examples: ExampleDensity = score >= 2 ? 'many' : score <= -1.5 ? 'few' : 'balanced';
  const practice: PracticeDifficulty = score >= 1.5 ? 'gentle' : score <= -1.5 ? 'stretch' : 'standard';
  const adaptive = depth !== 'standard' || examples !== 'balanced' || practice !== 'standard';
  return {
    ...base, enabled: true, adaptive, depth, examples, practice, score, signals,
    note: adaptive
      ? '按本机学习记录调整讲解详略、举例多少与练习难度；证据不足的地方保持常规，不据此给用户贴标签。'
      : '看到的证据还不足以改变教学方式：这一轮按常规深度与难度讲。',
  };
}

function buildFacts(workspace: string, input: {
  scope: StrategyScope; subjectSlug: string; nodeId: string;
  metrics: CognitiveMetric[]; trend: TrendView | null;
  evidence: StrategyEvidence; enabled: boolean; mode: string; scenario: ContextScenario;
}): StrategyFacts {
  const { focus, avoid } = lifecycleFacts(workspace, input.subjectSlug, input.nodeId);
  return {
    enabled: input.enabled,
    scenario: input.scenario,
    mode: input.mode,
    scope: input.scope,
    subjectSlug: input.subjectSlug,
    nodeId: input.nodeId,
    metrics: input.metrics,
    trend: input.trend,
    focus,
    avoid,
    preferences: [...memoryPreferences(workspace), ...learnerPreferences(workspace)].slice(0, STRATEGY_LIMITS.preferences),
    evidence: input.evidence,
  };
}

function scenarioOf(input: StrategyInput): ContextScenario {
  const known = ['new-course', 'explain', 'practice', 'exam', 'plan'];
  return known.includes(text(input.scenario)) ? text(input.scenario) as ContextScenario : scenarioForStudyMode(input.mode);
}

/* ── 两条读取路径 ─────────────────────────────────────────────────────── */

/** 记忆页预览：走 learningProfile，指标与「学习行为分析」区完全一致。 */
export async function teachingStrategy(workspace: string, input: StrategyInput = {}): Promise<TeachingStrategy> {
  const { scope, subjectSlug, nodeId } = resolveScope(input);
  const enabled = readStrategySettings(workspace).enabled;
  const scenario = scenarioOf(input);
  const mode = text(input.mode) || 'chat';
  if (!enabled) {
    return deriveStrategy(buildFacts(workspace, {
      scope, subjectSlug, nodeId, metrics: [], trend: null, enabled: false, mode, scenario,
      evidence: { events: 0, asOf: '', source: 'none' },
    }));
  }
  const profile = await learningProfile(workspace, { scope, subjectSlug, nodeId });
  return deriveStrategy(buildFacts(workspace, {
    scope, subjectSlug, nodeId, metrics: profile.metrics, trend: profile.trend, enabled: true, mode, scenario,
    evidence: { events: profile.events, asOf: profile.updatedAt, source: profile.events ? 'events' : 'none' },
  }));
}

/** 系统提示每轮：同步版。事件日志过大或没有事件时退回常规档，不拿旧数字当现状。 */
export function teachingStrategySync(workspace: string, input: StrategyInput = {}): TeachingStrategy {
  const { scope, subjectSlug, nodeId } = resolveScope(input);
  const enabled = readStrategySettings(workspace).enabled;
  const scenario = scenarioOf(input);
  const mode = text(input.mode) || 'chat';
  if (!enabled) {
    return deriveStrategy(buildFacts(workspace, {
      scope, subjectSlug, nodeId, metrics: [], trend: null, enabled: false, mode, scenario,
      evidence: { events: 0, asOf: '', source: 'none' },
    }));
  }
  const { events, truncated } = readEventsSync(workspace);
  const measured = truncated ? null : measureLearningEvents(events, { scope, subjectSlug, nodeId });
  return deriveStrategy(buildFacts(workspace, {
    scope, subjectSlug, nodeId,
    metrics: measured ? measured.metrics : [],
    trend: measured ? measured.trend : null,
    enabled: true, mode, scenario,
    evidence: { events: measured ? measured.scoped.length : 0, asOf: measured ? measured.updatedAt : '', source: measured && measured.scoped.length ? 'events' : 'none' },
  }));
}

/* ── 系统提示 ─────────────────────────────────────────────────────────── */

function sessionIdOf(session: unknown): string {
  if (typeof session === 'string') return session.trim();
  if (!session || typeof session !== 'object') return '';
  const outer = session as any;
  const inner = outer.session && typeof outer.session === 'object' ? outer.session : outer;
  return typeof inner.id === 'string' ? inner.id.trim() : '';
}

function renderAdaptivePrompt(strategy: TeachingStrategy): string {
  const lines = [
    `【自适应教学 · 场景：${SCENARIO_LABELS[strategy.scenario]}｜讲解深度：${DEPTH_LABELS[strategy.depth]}｜例子：${EXAMPLE_LABELS[strategy.examples]}｜练习难度：${PRACTICE_LABELS[strategy.practice]}】`,
  ];
  if (strategy.signals.length) lines.push(`- 判据：${strategy.signals.map(signal => signal.text).join('；')}`);
  if (strategy.focus.length) lines.push(`- 优先复习：${strategy.focus.map(item => `${item.text}（${item.evidenceCount} 条证据）`).join('；')}`);
  if (strategy.avoid.length) lines.push(`- 不要再当成当前薄弱点：${strategy.avoid.map(item => `${item.text}（${AVOID_LABELS[item.reason]}）`).join('；')}`);
  lines.push('只按这些调整讲解详略、举例多少与练习难度；不要据此给用户贴标签，也不要编造记录里没有的掌握情况。');
  return lines.join('\n');
}

/**
 * systemPrompt section 的 text 回调：按会话的学习模式给这一轮的教学策略。
 * 只认插件建的学习会话；个性化总开关或教学策略开关关闭、模式不在适用范围内时返回空串。
 */
export function adaptiveTeachingPromptForSession(session: unknown): string {
  try {
    const id = sessionIdOf(session);
    if (!id || !/^deepstudy-/.test(id)) return '';
    const workspace = sessionStudyArea(session);
    if (!workspace) return '';
    const mode = getStudyMode(workspace, id);
    if (!ADAPTIVE_MODES.includes(mode)) return '';
    if (!readContextSettings(workspace).enabled) return '';
    if (!readStrategySettings(workspace).enabled) return '';
    const strategy = teachingStrategySync(workspace, { mode, scenario: scenarioForStudyMode(mode) });
    if (!strategy.enabled) return '';
    if (!strategy.adaptive && strategy.focus.length === 0 && strategy.avoid.length === 0) return '';
    return renderAdaptivePrompt(strategy);
  } catch (error) {
    console.warn(`学习助手：自适应教学策略没有注入成功。${error instanceof Error ? error.message : String(error)}`);
    return '';
  }
}
