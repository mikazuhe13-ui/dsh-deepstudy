/**
 * Learning cockpit projections — pure functions only: no filesystem, HTTP,
 * React, or ambient clock. All time windows use the learner's timezone.
 */
import { dayDistance, dayKey } from './domain.ts';

export interface TraceEvidence {
  at: string;
  correct: boolean;
  confidence?: 'sure' | 'unsure' | null;
  kind?: 'legacy' | 'loop';
}

export interface TraceDay {
  date: string;
  answered: number;
  correct: number;
}

export interface OverviewAnalytics {
  windowDays: number;
  from: string;
  to: string;
  daily: TraceDay[];
  totals: {
    answered: number;
    correct: number;
    sureCorrect: number;
    accuracy: number | null;
    sureAccuracy: number | null;
    activeDays: number;
  };
}

function shiftDateKey(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + delta));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Last `days` calendar days (oldest → today), bucketed in the learner's timezone. */
export function dailyAnalytics(evidence: TraceEvidence[], now: string | number | Date, tz: string, days = 30): OverviewAnalytics {
  const windowDays = Number.isFinite(days) && days >= 1 ? Math.trunc(days) : 30;
  const to = dayKey(now, tz);
  const daily: TraceDay[] = Array.from({ length: windowDays }, (_, i) => ({
    date: shiftDateKey(to, i - (windowDays - 1)),
    answered: 0,
    correct: 0,
  }));
  let sureCorrect = 0;
  for (const item of Array.isArray(evidence) ? evidence : []) {
    if (!item || typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at))) continue;
    const distance = dayDistance(item.at, now, tz);
    if (!Number.isFinite(distance) || distance < 0 || distance >= windowDays) continue;
    const slot = daily[windowDays - 1 - distance];
    slot.answered += 1;
    if (item.correct === true) {
      slot.correct += 1;
      if (item.confidence !== 'unsure') sureCorrect += 1;
    }
  }
  let answered = 0;
  let correct = 0;
  let activeDays = 0;
  for (const day of daily) {
    answered += day.answered;
    correct += day.correct;
    if (day.answered > 0) activeDays += 1;
  }
  return {
    windowDays,
    from: daily[0].date,
    to: daily[daily.length - 1].date,
    daily,
    totals: {
      answered,
      correct,
      sureCorrect,
      accuracy: answered ? Math.round((correct / answered) * 100) : null,
      sureAccuracy: answered ? Math.round((sureCorrect / answered) * 100) : null,
      activeDays,
    },
  };
}

export interface NextNodeCandidate {
  id: string;
  title: string;
  kind?: string;
  number?: string;
  tier: '未开始' | '学习中' | '已学完' | string;
  hasLesson: boolean;
  prerequisites?: string[];
}

export interface NextNode {
  id: string;
  title: string;
  kind: string;
  number: string;
}

/**
 * First readable node that is worth continuing. Never recommends a node
 * without a lesson; prereq gate only applies to not-yet-started nodes.
 */
export function pickNextNode(nodes: NextNodeCandidate[]): NextNode | null {
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map(list.map(node => [node.id, node]));
  const readable = (node: NextNodeCandidate) => Boolean(node && node.hasLesson === true);
  const pick = (node: NextNodeCandidate): NextNode => ({
    id: node.id,
    title: node.title,
    kind: node.kind || '概念',
    number: node.number || '',
  });
  const learning = list.find(node => node.tier === '学习中' && readable(node));
  if (learning) return pick(learning);
  const ready = list.find(node => {
    if (node.tier !== '未开始' || !readable(node)) return false;
    const prerequisites = Array.isArray(node.prerequisites) ? node.prerequisites : [];
    return prerequisites.every(id => byId.get(id)?.tier === '已学完');
  });
  if (ready) return pick(ready);
  const readableUnlearned = list.find(node => readable(node) && node.tier !== '已学完');
  return readableUnlearned ? pick(readableUnlearned) : null;
}

export type NextActionKind =
  | 'review-due'
  | 'open-set'
  | 'weak-skill'
  | 'flagged'
  | 'check-first'
  | 'check-more'
  | 'continue-reading'
  | 'start-learning'
  | 'all-clear';

export type NextActionTarget =
  | { type: 'session'; mode: 'due' | 'check' | 'set'; setId?: string }
  | { type: 'skill'; skillId: string }
  | { type: 'course'; subjectSlug?: string; nodeId?: string; view?: 'list' | 'graph' }
  | { type: 'today'; section?: 'clues' }
  | { type: 'courses' };

export interface NextActionChoice {
  kind: NextActionKind;
  title: string;
  reason: string;
  ctaLabel: string;
  target: NextActionTarget;
}

export interface NextAction extends NextActionChoice {
  alternatives: NextActionChoice[];
}

export interface ActionOpenSet {
  id: string;
  title?: string;
  total?: number;
  answered?: number;
  createdAt?: string;
}

export interface ActionWeakSkill {
  skillId: string;
  title?: string;
  R?: number;
  level?: string;
  evidenceCount?: number;
  recentAt?: string | null;
}

export interface ActionSubject {
  slug: string;
  title?: string;
  nextNode?: { id: string; title?: string; kind?: string; number?: string } | null;
}

export interface NextActionInput {
  today?: { dueNow?: number; answered?: number };
  openSets?: ActionOpenSet[];
  weakSkills?: ActionWeakSkill[];
  flagged?: unknown[];
  onboarding?: { availableCount?: number; hasEvidence?: boolean };
  subjects?: ActionSubject[];
}

const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function chooseOpenSet(sets: ActionOpenSet[]): ActionOpenSet | null {
  const usable = sets.filter(item => item && clean(item.id) && num(item.total) > 0);
  if (!usable.length) return null;
  return [...usable].sort((a, b) => {
    const ratioA = num(a.answered) / num(a.total);
    const ratioB = num(b.answered) / num(b.total);
    if (ratioB !== ratioA) return ratioB - ratioA;
    const created = clean(a.createdAt).localeCompare(clean(b.createdAt));
    if (created !== 0) return created;
    return clean(a.id).localeCompare(clean(b.id));
  })[0];
}

/**
 * Deterministic "what next" from real state. No randomness, no AI, no
 * mutation. Alternatives are the next two candidates by the same priority.
 */
export function chooseNextAction(input: NextActionInput): NextAction {
  const today = input.today || {};
  const onboarding = input.onboarding || {};
  const dueNow = Math.max(0, num(today.dueNow));
  const availableCount = Math.max(0, num(onboarding.availableCount));
  const hasEvidence = Boolean(onboarding.hasEvidence);
  const openSets = Array.isArray(input.openSets) ? input.openSets : [];
  const weakSkills = Array.isArray(input.weakSkills) ? input.weakSkills : [];
  const flagged = Array.isArray(input.flagged) ? input.flagged : [];
  const subjects = Array.isArray(input.subjects) ? input.subjects : [];
  const candidates: NextActionChoice[] = [];

  if (dueNow > 0) {
    candidates.push({
      kind: 'review-due',
      title: '今日回访',
      reason: `有 ${dueNow} 个知识点已到期。先找回，再决定哪一处该补。`,
      ctaLabel: '开始今日回访',
      target: { type: 'session', mode: 'due' },
    });
  }

  const openSet = chooseOpenSet(openSets);
  if (openSet) {
    const total = num(openSet.total);
    const answered = Math.min(total, Math.max(0, num(openSet.answered)));
    candidates.push({
      kind: 'open-set',
      title: `继续专项「${clean(openSet.title) || '未命名专项'}」`,
      reason: `已答 ${answered}/${total}，还差 ${Math.max(0, total - answered)} 道。先把手头这一组做完。`,
      ctaLabel: '继续这一组',
      target: { type: 'session', mode: 'set', setId: clean(openSet.id) },
    });
  }

  const weak = weakSkills
    .filter(item => item && num(item.evidenceCount) > 0 && (item.level === 'high' || item.level === 'consolidate'))
    .sort((a, b) => (num(b.R) - num(a.R)) || clean(b.recentAt).localeCompare(clean(a.recentAt)))[0];
  if (weak) {
    const evidenceCount = Math.round(num(weak.evidenceCount));
    const R = num(weak.R).toFixed(2);
    candidates.push({
      kind: 'weak-skill',
      title: `补一补「${clean(weak.title) || '这个知识点'}」`,
      reason: `最近的作答里，它最需要先看一眼（R ${R}，${evidenceCount} 条证据）。先看证据，再决定怎么练。`,
      ctaLabel: '看证据，练一练',
      target: { type: 'skill', skillId: clean(weak.skillId) },
    });
  }

  if (flagged.length > 0) {
    candidates.push({
      kind: 'flagged',
      title: '回看有疑点的题',
      reason: `有 ${flagged.length} 道题被标记，已停用、不计入回访。先看一遍线索，再决定下一步。`,
      ctaLabel: '查看题目线索',
      target: { type: 'today', section: 'clues' },
    });
  }

  if (!hasEvidence && availableCount > 0) {
    candidates.push({
      kind: 'check-first',
      title: '先测一测已学内容',
      reason: `有 ${availableCount} 道已学题还没检测过。凭第一反应作答，结果只用来安排回访。`,
      ctaLabel: '检测已学内容',
      target: { type: 'session', mode: 'check' },
    });
  }

  if (hasEvidence && availableCount > 0) {
    candidates.push({
      kind: 'check-more',
      title: '检测更多已学内容',
      reason: `还有 ${availableCount} 道已学题没测过，可以顺手补一轮证据。`,
      ctaLabel: '检测已学内容',
      target: { type: 'session', mode: 'check' },
    });
  }

  const nextSubject = subjects.find(subject => subject && subject.nextNode && clean(subject.nextNode.id));
  if (nextSubject && nextSubject.nextNode) {
    candidates.push({
      kind: 'continue-reading',
      title: `继续学「${clean(nextSubject.nextNode.title) || '下一节'}」`,
      reason: `${clean(nextSubject.title) || '课程'} · 下一节。回到原文，把这一节读完。`,
      ctaLabel: '继续读这一节',
      target: { type: 'course', subjectSlug: clean(nextSubject.slug), nodeId: clean(nextSubject.nextNode.id) },
    });
  }

  if (!candidates.length) {
    candidates.push(hasEvidence ? {
      kind: 'all-clear',
      title: '今天已经稳稳走过一轮',
      reason: '没有到期回访，也没有待检验的题。可以自由翻看课程或整理笔记。',
      ctaLabel: '去课程里看看',
      target: { type: 'courses' },
    } : {
      kind: 'start-learning',
      title: '从第一门课开始',
      reason: '还没有可回访的作答证据。先去课程里读一小节，学过的内容会进入检测。',
      ctaLabel: '去课程',
      target: { type: 'courses' },
    });
  }

  const [primary, ...rest] = candidates;
  return {
    ...primary,
    alternatives: rest.slice(0, 2).map(({ kind, title, reason, ctaLabel, target }) => ({ kind, title, reason, ctaLabel, target })),
  };
}
