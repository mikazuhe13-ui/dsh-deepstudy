/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 智能上下文选择

   同一份记忆，不是每个场景都全量塞进上下文。这里按学习场景给候选打分，
   在预算内挑出最相关的一小段，并明确告诉用户「哪些没被选、为什么」。

   候选来源只有两处，都是本机已有数据：
   - 记忆五层：基础画像 / 教学偏好 / 学习习惯 / 学习行为 / 认知表现 / 长期积累；
   - 生命周期里 `active` 的记忆条目（待确认的 candidate 不注入）。

   打分口径（都在代码里写死，界面不重复推导）：
   `score = 场景权重 + 时效 0.15 + 证据 0.2 + 可信 0.1 + 范围匹配 0.25`
   - 时效：30 天内线性衰减；没有时间就当 0（不是当最新）；
   - 证据：证据数量 / 10 封顶；用户手写的画像按 1；
   - 可信：用户确认 1.0、证据派生 0.8、Agent 0.6、自动统计 0.7；
   - 范围：全局 0.5、同课程 0.8、同知识点 1.0；课程不符降到 0（没指定课程时按 0.5 处理）。

   预算按「约 1.5 个字符 1 token」估算，只用于控制长度，不是计费口径。
   去重按归一化文本（去空白与标点）判重；被排除的条目都会带原因返回。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { atomicPublishSync } from '../atomic-write.ts';
import { readSharedMemory } from '../memory-file.ts';
import { studyDataDir } from '../workspace.ts';
import { learningProfile } from './learning-profile.ts';
import { readLifecycle } from './memory-lifecycle.ts';
import { LoopError } from './store.ts';

export const CONTEXT_SCENARIOS = ['new-course', 'explain', 'practice', 'exam', 'plan'] as const;
export type ContextScenario = typeof CONTEXT_SCENARIOS[number];
export type ContextLayer = 'basic' | 'preference' | 'habit' | 'behavior' | 'cognition' | 'accumulation' | 'weakness' | 'fact';

export const CONTEXT_BUDGETS = [500, 1500, 3000] as const;

/** 可开关的记忆层。「积累」按既有约定永不参与注入，所以不在此列（少一个无效开关）。 */
export const CONTEXT_LAYERS: ContextLayer[] = ['basic', 'preference', 'habit', 'behavior', 'cognition', 'weakness', 'fact'];

const SETTINGS_FILE = 'memory-context.json';
const MAX_ITEMS = 60;

const SCENARIO_WEIGHTS: Record<ContextScenario, Record<ContextLayer, number>> = {
  // 新课程：先知道我是谁、先修到什么程度、能投入多少时间。
  'new-course': { basic: 1, preference: 0.55, habit: 0.7, behavior: 0.35, cognition: 0.3, accumulation: 0.5, weakness: 0.2, fact: 0.3 },
  // 知识讲解：怎么讲最有效 > 具体薄弱点。
  explain: { basic: 0.7, preference: 1, habit: 0.6, behavior: 0.3, cognition: 0.45, accumulation: 0.7, weakness: 0.75, fact: 0.4 },
  // 习题训练：历史错误与薄弱知识优先。
  practice: { basic: 0.25, preference: 0.5, habit: 0.45, behavior: 0.55, cognition: 0.9, accumulation: 0.4, weakness: 1, fact: 0.4 },
  // 考前复习：掌握程度与遗忘风险优先。
  exam: { basic: 0.35, preference: 0.45, habit: 0.5, behavior: 0.7, cognition: 1, accumulation: 0.5, weakness: 0.9, fact: 0.4 },
  // 学习规划：可用时间与历史完成率优先。
  plan: { basic: 0.6, preference: 0.4, habit: 1, behavior: 0.9, cognition: 0.55, accumulation: 0.5, weakness: 0.35, fact: 0.3 },
};

export interface ContextSettings {
  enabled: boolean;
  budget: number;
  scenario: ContextScenario;
  disabledLayers: ContextLayer[];
}

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = Object.freeze({
  enabled: true,
  budget: 1500,
  scenario: 'explain',
  disabledLayers: [],
});

export interface ContextItem {
  id: string;
  layer: ContextLayer;
  text: string;
  score: number;
  scope: 'global' | 'subject' | 'node';
  source: string;
  evidenceCount: number;
  at: string;
  reason: string;
}

export interface ContextExcluded {
  id: string;
  layer: ContextLayer;
  text: string;
  reason: 'privacy-disabled' | 'layer-disabled' | 'duplicate' | 'over-budget' | 'not-confirmed';
}

export interface ContextView {
  enabled: boolean;
  scenario: ContextScenario;
  budget: number;
  usedTokens: number;
  items: ContextItem[];
  excluded: ContextExcluded[];
  totalCandidates: number;
  settings: ContextSettings;
  generatedAt: string;
  note: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function settingsFile(workspace: string): string {
  return path.join(studyDataDir(workspace), SETTINGS_FILE);
}

function normalizeSettings(raw: any): ContextSettings {
  const enabled = raw && raw.enabled === false ? false : true;
  const budget = Number.isFinite(raw && raw.budget) ? Number(raw.budget) : DEFAULT_CONTEXT_SETTINGS.budget;
  const scenario: ContextScenario = CONTEXT_SCENARIOS.includes(raw && raw.scenario) ? raw.scenario : DEFAULT_CONTEXT_SETTINGS.scenario;
  const disabledLayers = (Array.isArray(raw && raw.disabledLayers) ? raw.disabledLayers : [])
    .filter((layer: unknown): layer is ContextLayer => typeof layer === 'string' && (CONTEXT_LAYERS as string[]).includes(layer))
    .slice(0, CONTEXT_LAYERS.length);
  return { enabled, budget: (CONTEXT_BUDGETS as readonly number[]).includes(budget) ? budget : DEFAULT_CONTEXT_SETTINGS.budget, scenario, disabledLayers };
}

/** 读设置：文件不在/坏掉一律用默认值（默认开启、1500、讲解场景）。 */
export function readContextSettings(workspace: string): ContextSettings {
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(settingsFile(workspace), 'utf8')));
  } catch {
    return { ...DEFAULT_CONTEXT_SETTINGS, disabledLayers: [] };
  }
}

export function saveContextSettings(workspace: string, patch: any): ContextSettings {
  const current = readContextSettings(workspace);
  const next = normalizeSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
  const target = settingsFile(workspace);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  atomicPublishSync(target, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`);
  return next;
}

function estimateTokens(body: string): number {
  return Math.max(1, Math.ceil([...body].length / 1.5));
}

function normalizeKey(body: string): string {
  return body.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

interface Candidate {
  id: string;
  layer: ContextLayer;
  text: string;
  scope: 'global' | 'subject' | 'node';
  subjectSlug: string;
  nodeId: string;
  source: string;
  evidenceCount: number;
  at: string;
  trust: number;
}

function recencyOf(at: string): number {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return 0;
  const ageDays = Math.max(0, (Date.now() - ms) / 86_400_000);
  return Math.max(0, 1 - ageDays / 30);
}

function scopeMatch(candidate: Candidate, subjectSlug: string, nodeId: string): number {
  // 没指定课程（全局预览）：无法判断相关性，按「全局」给中等分，而不是一律排除。
  if (!subjectSlug) return 0.5;
  if (candidate.scope === 'node') {
    if (candidate.subjectSlug !== subjectSlug) return 0;
    if (!nodeId) return 0.7;
    return candidate.nodeId === nodeId ? 1 : 0.4;
  }
  if (candidate.scope === 'subject') return candidate.subjectSlug === subjectSlug ? 0.8 : 0;
  return 0.5;
}

export interface ContextInput {
  scenario?: string;
  budget?: number;
  subjectSlug?: string;
  nodeId?: string;
  /** 关掉这次预览：不返回任何片段（界面上的隐私开关）。 */
  disabled?: boolean;
}

/** 学习模式 → 学习场景。模式是「这一轮怎么答」，场景决定记忆怎么选。 */
export const STUDY_MODE_SCENARIOS: Record<string, ContextScenario> = Object.freeze({
  chat: 'explain',
  'course-design': 'new-course',
  solve: 'practice',
  ask: 'explain',
  quiz: 'practice',
  research: 'explain',
  visualize: 'explain',
  video: 'explain',
});

export function scenarioForStudyMode(mode: unknown): ContextScenario {
  const id = typeof mode === 'string' ? mode.trim() : '';
  return STUDY_MODE_SCENARIOS[id] || 'explain';
}

function resolveInput(workspace: string, input: ContextInput) {
  const settings = readContextSettings(workspace);
  const scenario: ContextScenario = CONTEXT_SCENARIOS.includes(input.scenario as ContextScenario)
    ? input.scenario as ContextScenario
    : settings.scenario;
  const requestedBudget = Number.isFinite(input.budget) ? Number(input.budget) : settings.budget;
  const budget = (CONTEXT_BUDGETS as readonly number[]).includes(requestedBudget) ? requestedBudget : settings.budget;
  const enabled = input.disabled === true ? false : settings.enabled;
  return {
    settings,
    scenario,
    budget,
    enabled,
    subjectSlug: text(input.subjectSlug),
    nodeId: text(input.nodeId).replace(/^node:/, ''),
  };
}

/** 打分与预算：预览、系统提示注入共用同一套口径，不各算一份。 */
function rankContext(
  candidates: Candidate[],
  settings: ContextSettings,
  scenario: ContextScenario,
  budget: number,
  enabled: boolean,
  subjectSlug: string,
  nodeId: string,
): { items: ContextItem[]; excluded: ContextExcluded[]; usedTokens: number } {
  const excluded: ContextExcluded[] = [];
  const seen = new Set<string>();
  const scored: Array<Candidate & { score: number; match: number }> = [];
  for (const candidate of candidates.slice(0, 400)) {
    if (!enabled) { excluded.push({ id: candidate.id, layer: candidate.layer, text: candidate.text, reason: 'privacy-disabled' }); continue; }
    if (settings.disabledLayers.includes(candidate.layer)) { excluded.push({ id: candidate.id, layer: candidate.layer, text: candidate.text, reason: 'layer-disabled' }); continue; }
    const key = normalizeKey(candidate.text);
    if (key && seen.has(key)) { excluded.push({ id: candidate.id, layer: candidate.layer, text: candidate.text, reason: 'duplicate' }); continue; }
    if (key) seen.add(key);
    const match = scopeMatch(candidate, subjectSlug, nodeId);
    if (match === 0) continue; // 别的课程的记忆：这次场景不选，也不报成「被排除」
    const weight = SCENARIO_WEIGHTS[scenario][candidate.layer];
    const score = weight + recencyOf(candidate.at) * 0.15 + Math.min(1, candidate.evidenceCount / 10) * 0.2 + candidate.trust * 0.1 + match * 0.25;
    scored.push({ ...candidate, score: Math.round(score * 1000) / 1000, match });
  }
  scored.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)) || a.id.localeCompare(b.id));

  const items: ContextItem[] = [];
  let usedTokens = 0;
  for (const candidate of scored) {
    if (items.length >= MAX_ITEMS) {
      excluded.push({ id: candidate.id, layer: candidate.layer, text: candidate.text, reason: 'over-budget' });
      continue;
    }
    const cost = estimateTokens(candidate.text);
    if (usedTokens + cost > budget) {
      excluded.push({ id: candidate.id, layer: candidate.layer, text: candidate.text, reason: 'over-budget' });
      continue;
    }
    usedTokens += cost;
    items.push({
      id: candidate.id, layer: candidate.layer, text: candidate.text, score: candidate.score,
      scope: candidate.scope, source: candidate.source, evidenceCount: candidate.evidenceCount, at: candidate.at,
      reason: `场景权重 ${SCENARIO_WEIGHTS[scenario][candidate.layer]} + 时效 ${recencyOf(candidate.at).toFixed(2)} + 证据 ${Math.min(1, candidate.evidenceCount / 10).toFixed(2)} + 可信 ${candidate.trust} + 范围 ${candidate.match}`,
    });
  }
  return { items, excluded, usedTokens };
}

function lifecycleCandidates(workspace: string): Candidate[] {
  const candidates: Candidate[] = [];
  for (const item of readLifecycle(workspace)) {
    if (item.status !== 'active') continue;
    candidates.push({
      id: `life-${item.id}`,
      layer: item.kind === 'weakness' ? 'weakness' : 'fact',
      text: item.content,
      scope: item.scope,
      subjectSlug: item.subjectSlug,
      nodeId: item.nodeId,
      source: item.source === 'user' ? 'user' : item.source === 'agent' ? 'agent' : 'evidence',
      evidenceCount: item.evidenceCount,
      at: item.updatedAt || item.createdAt,
      trust: item.source === 'user' ? 1 : item.source === 'agent' ? 0.6 : 0.8,
    });
  }
  return candidates;
}

/** 手写记忆的候选：只读 MEMORY.yaml 画像三节。
 *  「积累」按既有约定永远不进注入（换一门课还成立的经验留在记忆页给人看），
 *  所以这里不生成积累候选，而不是生成后再筛掉。 */
function memoryCandidates(workspace: string): Candidate[] {
  const shared = readSharedMemory(workspace, { warn: false });
  const mapping: Array<{ heading: string; layer: ContextLayer }> = [
    { heading: '我是谁', layer: 'basic' },
    { heading: '教学偏好', layer: 'preference' },
    { heading: '学习习惯', layer: 'habit' },
  ];
  const candidates: Candidate[] = [];
  for (const { heading, layer } of mapping) {
    const found = shared.view.sections.find(section => section.heading === heading);
    if (!found) continue;
    found.entries.forEach((entry, index) => {
      const body = entry.key ? `${entry.key}：${entry.content}` : entry.content;
      if (!body.trim()) return;
      candidates.push({
        id: `memory-${layer}-${index}`, layer, text: body.trim(),
        scope: 'global', subjectSlug: '', nodeId: '',
        source: 'memory', evidenceCount: 1, at: '', trust: 1,
      });
    });
  }
  return candidates;
}

/**
 * 同步版选择：只用手写记忆（MEMORY.yaml 四节）与已生效的长期记忆。
 * 系统提示每轮组装必须同步返回，所以这里不扫学习事件、不读画像缓存——
 * 自动统计可能过期，宁可这一轮不带，也不把旧数字当事实写进提示词。
 */
export function selectMemoryContextSync(workspace: string, input: ContextInput = {}): ContextView {
  const { settings, scenario, budget, enabled, subjectSlug, nodeId } = resolveInput(workspace, input);
  const candidates = [...memoryCandidates(workspace), ...lifecycleCandidates(workspace)];
  const ranked = rankContext(candidates, settings, scenario, budget, enabled, subjectSlug, nodeId);
  return {
    enabled, scenario, budget,
    usedTokens: ranked.usedTokens,
    items: ranked.items,
    excluded: ranked.excluded,
    totalCandidates: candidates.length,
    settings,
    generatedAt: new Date().toISOString(),
    note: enabled
      ? '只选与当前场景相关的一小段；预算只控制长度，不改变任何记忆内容。'
      : '个性化上下文已关闭：这次不会把任何记忆放进教学上下文。',
  };
}

/**
 * 异步版选择（记忆页预览）：在手写记忆与已生效记忆之外，再带上按最新事件派生的
 * 行为与认知层。界面能看到每条的排除原因；系统提示注入走同步版。
 */
export async function selectMemoryContext(workspace: string, input: ContextInput = {}): Promise<ContextView> {
  const { settings, scenario, budget, enabled, subjectSlug, nodeId } = resolveInput(workspace, input);
  const profile = await learningProfile(workspace, { scope: nodeId ? 'node' : subjectSlug ? 'subject' : 'global', subjectSlug, nodeId });
  const layers = profile.layers;
  const candidates: Candidate[] = [];
  const push = (id: string, layer: ContextLayer, body: string, source: string, evidenceCount: number, at: string, trust: number) => {
    if (!body.trim()) return;
    candidates.push({
      id, layer, text: body.trim(), scope: 'global', subjectSlug: '', nodeId: '',
      source, evidenceCount, at, trust,
    });
  };
  layers.basic.forEach((entry, index) => push(`basic-${index}`, 'basic', entry.text, entry.source, 1, entry.at, 1));
  layers.preference.forEach((entry, index) => push(`preference-${index}`, 'preference', entry.text, entry.source, 1, entry.at, 1));
  // 行为与认知是自动统计：可信度低于用户手写，证据数取样本量。
  layers.behavior.forEach((entry, index) => push(`behavior-${index}`, 'behavior', entry.text, 'derived', 5, entry.at, 0.7));
  const metricSamples = new Map(profile.metrics.map(metric => [metric.id, metric.sampleSize]));
  layers.cognition.forEach((entry, index) => push(`cognition-${index}`, 'cognition', entry.text, 'derived', metricSamples.get(entry.key) || 3, entry.at, 0.7));
  // 「积累」不参与注入（既有隐私约定），这里不再生成候选。
  candidates.push(...lifecycleCandidates(workspace));
  const ranked = rankContext(candidates, settings, scenario, budget, enabled, subjectSlug, nodeId);
  return {
    enabled, scenario, budget,
    usedTokens: ranked.usedTokens,
    items: ranked.items,
    excluded: ranked.excluded,
    totalCandidates: candidates.length,
    settings,
    generatedAt: new Date().toISOString(),
    note: enabled
      ? '只选与当前场景相关的一小段；预算只控制长度，不改变任何记忆内容。'
      : '个性化上下文已关闭：这次不会把任何记忆放进教学上下文。',
  };
}

/** 场景目录给界面用（中英文案在前端，键固定）。 */
export function contextCatalog(): { scenarios: ContextScenario[]; budgets: number[]; layers: ContextLayer[] } {
  return { scenarios: [...CONTEXT_SCENARIOS], budgets: [...CONTEXT_BUDGETS], layers: [...CONTEXT_LAYERS] };
}

/** 供路由用：budget 不是 500/1500/3000 时给 422，而不是悄悄改成默认值。 */
export function assertContextBudget(value: unknown): void {
  if (value === undefined || value === null) return;
  const budget = Number(value);
  if (!(CONTEXT_BUDGETS as readonly number[]).includes(budget)) {
    throw new LoopError(422, 'context-budget', '上下文预算只能选 500、1500 或 3000。');
  }
}
