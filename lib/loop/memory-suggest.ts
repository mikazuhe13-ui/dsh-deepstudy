/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 记忆提炼（三阶段：事实 → 模式 → 候选）

   第一阶段只数事实，纯本地确定性计算：本次会话答了多少、用了几次提示、错了哪几道、
   原题与变式各错多少、复述评级、阅读留痕。事实现场生成，不进任何模型。

   第二阶段用规则识别「值得记一笔」的重复现象（提示依赖、易错点、迁移落差、
   自信偏差、复述卡壳、学习路线）。每条模式都带触发阈值与证据事件编号，
   达不到阈值就不生成——宁可少一条，也不要编一条。

   第三阶段是**可选**的模型润色：当前宿主没有注入模型服务，本次候选全部来自本地规则
   （`ai.available === false`）。模型即使接上也只能产出候选，不能直接写长期记忆。

   候选进入「待确认」，用户接受/编辑/忽略；接受才写进 `.deepstudy/memory-lifecycle.json`
   并生效，见 `memory-lifecycle.ts`。
   ───────────────────────────────────────────────────────────────────────── */

import { storeForWorkspace } from './store.ts';
import { pickSessionEvents } from './memory-distill.ts';
import type { Confidence } from './learning-profile.ts';
import { confidenceOf } from './learning-profile.ts';

const LEARNING_TYPES = new Set(['review.answer', 'recall.submit', 'lesson.read']);
const MAX_EVENTS = 200;
const MAX_SUGGESTIONS = 6;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function clip(value: string, length: number): string {
  const body = value.replace(/\s+/g, ' ').trim();
  return body.length > length ? `${body.slice(0, length)}…` : body;
}

function eventNode(event: any): { slug: string; id: string; title: string } {
  const skill = event && typeof event.skill === 'object' && event.skill ? event.skill : null;
  const subject = skill && typeof skill.subject === 'object' && skill.subject ? skill.subject : null;
  return {
    slug: text(subject && subject.slug) || text(event && event.subjectSlug),
    id: text(skill && skill.nodeId) || text(event && event.nodeId),
    title: text(skill && skill.nodeTitle) || text(event && event.nodeTitle),
  };
}

export interface DistillNodeFacts {
  slug: string;
  nodeId: string;
  nodeTitle: string;
  attempts: number;
  independentCorrect: number;
  hints: number;
  wrong: number;
  wrongItems: number;
  retryCorrect: number;
  unsureCorrect: number;
  sureWrong: number;
  originalAttempts: number;
  originalWrong: number;
  variantAttempts: number;
  variantWrong: number;
  recalls: string[];
  reads: number;
  lastWrongQuestion: string;
  evidenceIds: string[];
}

export interface DistillFacts {
  sessionId: string;
  from: string;
  to: string;
  minutes: number;
  events: number;
  answers: number;
  independentCorrect: number;
  hints: number;
  wrong: number;
  wrongItems: number;
  retries: number;
  retryCorrect: number;
  unsureCorrect: number;
  sureWrong: number;
  originalAttempts: number;
  originalWrong: number;
  variantAttempts: number;
  variantWrong: number;
  recall: { good: number; hard: number; again: number };
  reads: number;
  nodes: DistillNodeFacts[];
}

export interface DistillPattern {
  id: string;
  key: string;
  kind: 'weakness' | 'habit' | 'preference' | 'fact' | 'route';
  content: string;
  evidence: string;
  /** 触发这条规则的阈值（照实写，方便用户判断证据够不够）。 */
  threshold: string;
  evidenceIds: string[];
  evidenceCount: number;
  nodeTitle: string;
  subjectSlug: string;
  nodeId: string;
}

export interface MemorySuggestion {
  id: string;
  patternId: string;
  key: string;
  kind: DistillPattern['kind'];
  content: string;
  evidence: string;
  evidenceIds: string[];
  evidenceCount: number;
  confidence: Confidence;
  createdAt: string;
  sessionId: string;
  scope: 'global' | 'subject' | 'node';
  subjectSlug: string;
  nodeId: string;
  nodeTitle: string;
}

export interface SuggestView {
  sessionId: string;
  from: string;
  to: string;
  minutes: number;
  events: number;
  ignoredRetries: number;
  truncated: boolean;
  facts: DistillFacts;
  patterns: DistillPattern[];
  suggestions: MemorySuggestion[];
  ai: { available: boolean; used: boolean; reason: string };
}

function emptyFacts(): DistillFacts {
  return {
    sessionId: '', from: '', to: '', minutes: 0, events: 0,
    answers: 0, independentCorrect: 0, hints: 0, wrong: 0, wrongItems: 0,
    retries: 0, retryCorrect: 0, unsureCorrect: 0, sureWrong: 0,
    originalAttempts: 0, originalWrong: 0, variantAttempts: 0, variantWrong: 0,
    recall: { good: 0, hard: 0, again: 0 }, reads: 0, nodes: [],
  };
}

function hashId(seed: string): string {
  let sum = 0;
  for (const char of seed) sum = (sum * 31 + char.codePointAt(0)!) >>> 0;
  return `sug-${sum.toString(36).padStart(6, '0')}`;
}

function summarizeSession(events: any[]): DistillFacts {
  const facts = emptyFacts();
  if (!events.length) return facts;
  const first = Date.parse(text(events[0].at));
  const last = Date.parse(text(events[events.length - 1].at));
  facts.from = new Date(first).toISOString();
  facts.to = new Date(last).toISOString();
  facts.minutes = Math.max(1, Math.min(120, Math.round((last - first) / 60_000)));
  facts.events = events.length;
  const rows = new Map<string, DistillNodeFacts>();
  const wrongItems = new Set<string>();
  const evidenceIds: string[] = [];
  for (const event of events) {
    const id = text(event && event.id);
    if (id) evidenceIds.push(id);
    const info = eventNode(event);
    if (!info.id) continue;
    const key = `${info.slug}::${info.id}`;
    const row = rows.get(key) || {
      slug: info.slug, nodeId: info.id, nodeTitle: info.title || info.id,
      attempts: 0, independentCorrect: 0, hints: 0, wrong: 0, wrongItems: 0,
      retryCorrect: 0, unsureCorrect: 0, sureWrong: 0,
      originalAttempts: 0, originalWrong: 0, variantAttempts: 0, variantWrong: 0,
      recalls: [], reads: 0, lastWrongQuestion: '', evidenceIds: [],
    };
    if (id) row.evidenceIds.push(id);
    if (event.type === 'review.answer') {
      const variant = event.itemKind === 'variant';
      if (event.retry === true) {
        facts.retries += 1;
        if (event.correct === true) { facts.retryCorrect += 1; row.retryCorrect += 1; }
      } else {
        facts.answers += 1;
        row.attempts += 1;
        if (variant) { facts.variantAttempts += 1; row.variantAttempts += 1; }
        else { facts.originalAttempts += 1; row.originalAttempts += 1; }
        if (event.correct === true) {
          if (event.usedHint !== true) { facts.independentCorrect += 1; row.independentCorrect += 1; }
          if (event.confidence === 'unsure') { facts.unsureCorrect += 1; row.unsureCorrect += 1; }
        } else {
          facts.wrong += 1;
          row.wrong += 1;
          if (variant) { facts.variantWrong += 1; row.variantWrong += 1; }
          else { facts.originalWrong += 1; row.originalWrong += 1; }
          if (event.confidence === 'sure') { facts.sureWrong += 1; row.sureWrong += 1; }
          const itemId = text(event.itemId);
          if (itemId) wrongItems.add(itemId);
          row.lastWrongQuestion = text(event.question);
        }
        if (event.usedHint === true) { facts.hints += 1; row.hints += 1; }
      }
    } else if (event.type === 'recall.submit') {
      const grade = text(event.grade);
      if (grade === 'good') facts.recall.good += 1;
      else if (grade === 'hard') facts.recall.hard += 1;
      else if (grade === 'again') facts.recall.again += 1;
      row.recalls.push(grade);
    } else if (event.type === 'lesson.read') {
      facts.reads += 1;
      row.reads += 1;
    }
    rows.set(key, row);
  }
  facts.wrongItems = wrongItems.size;
  facts.nodes = [...rows.values()];
  // 道数必须按 itemId 去重，且分节点统计：不能拿「错误次数」冒充「几道题」。
  const itemsByNode = new Map<string, Set<string>>();
  for (const event of events) {
    if (event.type !== 'review.answer' || event.retry === true || event.correct === true) continue;
    const info = eventNode(event);
    const itemId = text(event.itemId);
    if (!info.id || !itemId) continue;
    const key = `${info.slug}::${info.id}`;
    const set = itemsByNode.get(key) || new Set<string>();
    set.add(itemId);
    itemsByNode.set(key, set);
  }
  for (const row of facts.nodes) {
    row.wrongItems = itemsByNode.get(`${row.slug}::${row.nodeId}`)?.size || 0;
  }
  return facts;
}

/** 第二阶段：规则模式。每条都写明阈值；达不到就不生成。 */
function detectPatterns(facts: DistillFacts): DistillPattern[] {
  const patterns: DistillPattern[] = [];
  for (const row of facts.nodes) {
    const ratio = row.attempts ? row.hints / row.attempts : 0;
    if (row.hints >= 2 && ratio >= 0.3) {
      patterns.push({
        id: `hint:${row.slug}:${row.nodeId}`,
        key: '提示依赖',
        kind: 'weakness',
        content: `做「${row.nodeTitle}」这类题时用了 ${row.hints} 次提示（占本次该知识点作答 ${Math.round(ratio * 100)}%）：下次先独立写完整思路，再对照提示补差。`,
        evidence: `本次「${row.nodeTitle}」作答 ${row.attempts} 次，其中 ${row.hints} 次用了提示`,
        threshold: '提示 ≥ 2 次且占该知识点作答 ≥ 30%',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
    if (row.wrong >= 3 && row.wrongItems >= 2) {
      const question = row.lastWrongQuestion ? `（最近错的是「${clip(row.lastWrongQuestion, 36)}」）` : '';
      patterns.push({
        id: `wrong:${row.slug}:${row.nodeId}`,
        key: '易错点',
        kind: 'weakness',
        content: `「${row.nodeTitle}」这次错了 ${row.wrong} 次、涉及 ${row.wrongItems} 道题：先把题干条件与边界抄一遍再动笔${question}。`,
        evidence: `本次错误 ${row.wrong} 次 / ${row.wrongItems} 道题`,
        threshold: '同一知识点错 ≥ 3 次且涉及 ≥ 2 道题',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
    const originalRate = row.originalAttempts ? row.originalWrong / row.originalAttempts : 0;
    const variantRate = row.variantAttempts ? row.variantWrong / row.variantAttempts : 0;
    if (row.variantAttempts >= 2 && variantRate >= 0.5 && variantRate > originalRate) {
      patterns.push({
        id: `transfer:${row.slug}:${row.nodeId}`,
        key: '迁移落差',
        kind: 'weakness',
        content: `「${row.nodeTitle}」的变式题比原题更容易错（原题错 ${row.originalWrong}/${row.originalAttempts}，变式错 ${row.variantWrong}/${row.variantAttempts}）：换情境时先找与例题相同的结构再动笔。`,
        evidence: `原题 ${row.originalAttempts} 次错 ${row.originalWrong} 次；变式 ${row.variantAttempts} 次错 ${row.variantWrong} 次`,
        threshold: '变式作答 ≥ 2 次且错误率 ≥ 50%，并高于原题错误率',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
    if (row.sureWrong >= 2) {
      patterns.push({
        id: `confidence:${row.slug}:${row.nodeId}`,
        key: '判断习惯',
        kind: 'habit',
        content: `「${row.nodeTitle}」有 ${row.sureWrong} 题选了「确定」却答错：做完先回读题干里的限定词，再确认答案。`,
        evidence: `本次有 ${row.sureWrong} 题「确定但答错」`,
        threshold: '同一知识点「确定但答错」≥ 2 题',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
    const again = row.recalls.filter(grade => grade === 'again').length;
    const hard = row.recalls.filter(grade => grade === 'hard').length;
    if (again + hard > 0) {
      patterns.push({
        id: `recall:${row.slug}:${row.nodeId}`,
        key: '复习节奏',
        kind: 'habit',
        content: `「${row.nodeTitle}」复述时${again ? '想不起来' : '讲得磕绊'}：下次先合上书用自己的话讲一遍，再回原文对照。`,
        evidence: `本次复述评级：${again ? '想不起来' : '讲得磕绊'}${again && hard ? `（另有 ${hard} 次磕绊）` : ''}`,
        threshold: '出现「想不起来」或「讲得磕绊」的复述 ≥ 1 次',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
    if (facts.answers === 0 && row.reads > 0) {
      patterns.push({
        id: `route:${row.slug}:${row.nodeId}`,
        key: '学习路线',
        kind: 'route',
        content: `这次从「${row.nodeTitle}」开始读、还没做题：先读原文再做这一节的两三道题，检验是不是真的看懂了。`,
        evidence: `本次读了「${row.nodeTitle}」，没有作答记录`,
        threshold: '本次只阅读、没有作答',
        evidenceIds: row.evidenceIds.slice(-20),
        evidenceCount: row.evidenceIds.length,
        nodeTitle: row.nodeTitle, subjectSlug: row.slug, nodeId: row.nodeId,
      });
    }
  }
  return patterns
    .sort((a, b) => b.evidenceCount - a.evidenceCount || a.key.localeCompare(b.key))
    .slice(0, MAX_SUGGESTIONS);
}

/** 读一次会话（或指定 sessionId），走完三阶段；没有学习事件时给空事实与提示，不抛。 */
export async function suggestFromSession(workspace: string, options: { sessionId?: string } = {}): Promise<SuggestView> {
  const snapshot: any = await storeForWorkspace(workspace).snapshot();
  const events: any[] = Array.isArray(snapshot && snapshot.events) ? snapshot.events : [];
  const wanted = text(options.sessionId);
  let picked: any[] = [];
  let sessionId = '';
  let ignoredRetries = 0;
  let truncated = false;
  if (wanted) {
    picked = events
      .filter(event => event && typeof event.type === 'string' && LEARNING_TYPES.has(event.type)
        && Number.isFinite(Date.parse(text(event.at))) && text(event.sessionId) === wanted)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    sessionId = wanted;
    ignoredRetries = picked.filter(event => event.type === 'review.answer' && event.retry === true).length;
    truncated = picked.length > MAX_EVENTS;
    if (truncated) picked = picked.slice(-MAX_EVENTS);
  } else {
    const chosen = pickSessionEvents(events);
    picked = chosen.events;
    sessionId = chosen.sessionId;
    ignoredRetries = chosen.ignoredRetries;
    truncated = chosen.truncated;
  }
  const facts = summarizeSession(picked);
  facts.sessionId = sessionId;
  const patterns = picked.length ? detectPatterns(facts) : [];
  const createdAt = new Date().toISOString();
  const suggestions: MemorySuggestion[] = patterns.map(pattern => ({
    id: hashId(`${pattern.id}|${sessionId}|${pattern.content}`),
    patternId: pattern.id,
    key: pattern.key,
    kind: pattern.kind,
    content: pattern.content,
    evidence: pattern.evidence,
    evidenceIds: pattern.evidenceIds,
    evidenceCount: pattern.evidenceCount,
    confidence: confidenceOf(pattern.evidenceCount),
    createdAt,
    sessionId,
    scope: pattern.nodeId ? 'node' : 'global',
    subjectSlug: pattern.subjectSlug,
    nodeId: pattern.nodeId,
    nodeTitle: pattern.nodeTitle,
  }));
  return {
    sessionId,
    from: facts.from,
    to: facts.to,
    minutes: facts.minutes,
    events: facts.events,
    ignoredRetries,
    truncated,
    facts,
    patterns,
    suggestions,
    ai: {
      available: false,
      used: false,
      reason: '当前宿主没有配置模型：本次候选全部由本地规则生成，未经模型改写。',
    },
  };
}
