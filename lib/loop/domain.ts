/** Pure closed-loop learning model. No filesystem, HTTP, React, or ambient clock. */
export type Confidence = 'sure' | 'unsure';
export type Grade = 'again' | 'hard' | 'good';
export type RecallGrade = 'good' | 'hard' | 'again';
export const RECALL_GRADES: RecallGrade[] = ['good', 'hard', 'again'];
export const RECALL_GRADE_LABEL: Record<RecallGrade, string> = { good: '能讲清楚', hard: '讲得磕绊', again: '想不起来' };
export type Angle = 'target-error' | 'new-context' | 'reverse';
export const ANGLES: Angle[] = ['target-error', 'new-context', 'reverse'];
export const ANGLE_LABEL: Record<Angle, string> = { 'target-error': '针对错因', 'new-context': '换情境', reverse: '反向判断' };
export const FLAG_REASONS = ['wrong-key', 'ambiguous', 'out-of-scope', 'other'] as const;
export type FlagReason = (typeof FLAG_REASONS)[number];
export const MIN = 60_000, DAY = 86_400_000;

import { FSRS_INITIAL, reviewFsrs } from './fsrs.ts';
import type { FsrsState } from './fsrs.ts';

export interface ReviewState { reps: number; ease: number; intervalDays: number; dueAt: string | null; lapses: number; }
export interface ScheduleResult { state: ReviewState; grade: Grade; intervalMs: number; dueAt: string; }
export const INITIAL_STATE: ReviewState = Object.freeze({ reps: 0, ease: 2.5, intervalDays: 0, dueAt: null, lapses: 0 });

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const ms = (value: string | number | Date) => new Date(value).getTime();

/** Simplified SM-2 variant described in the approved design §4.2. Failure retains reduced ease. */
export function schedule(previous: Partial<ReviewState> | null | undefined, correct: boolean, confidence: Confidence, at: string | number | Date): ScheduleResult {
  const p = { ...INITIAL_STATE, ...(previous || {}) };
  const t = ms(at);
  if (!Number.isFinite(t)) throw new TypeError('Invalid review time');
  let grade: Grade, ease: number, reps: number, intervalDays: number, lapses = p.lapses || 0;
  if (!correct) {
    grade = 'again'; ease = Math.max(1.3, p.ease - 0.2); reps = 0; intervalDays = 0; lapses += 1;
  } else {
    const good = confidence === 'sure';
    grade = good ? 'good' : 'hard';
    ease = clamp(p.ease + (good ? 0.05 : -0.15), 1.3, 2.8);
    reps = (p.reps || 0) + 1;
    if (reps === 1) intervalDays = good ? 3 : 1;
    else if (reps === 2) intervalDays = good ? 6 : 3;
    else intervalDays = clamp(Math.round((p.intervalDays || 0) * ease * (good ? 1 : 0.75)), 1, 365);
  }
  const intervalMs = !correct ? 10 * MIN : Math.round(intervalDays * DAY);
  const dueAt = new Date(t + intervalMs).toISOString();
  return { state: { reps, ease: Number(ease.toFixed(2)), intervalDays, dueAt, lapses }, grade, intervalMs, dueAt };
}

/**
 * 闭卷复述复用同一套 SM-2 变体，不新增算法：只有「想不起来」算没想起来，
 * 「讲得磕绊」是答对但犹豫，「能讲清楚」是确定答对。三档评价因此和客观题同权。
 */
export function recallSchedule(previous: Partial<ReviewState> | null | undefined, grade: RecallGrade, at: string | number | Date): ScheduleResult {
  return schedule(previous, grade !== 'again', grade === 'hard' ? 'unsure' : 'sure', at);
}

export interface Evidence { itemId: string; at: string; correct: boolean; confidence: Confidence | null; kind: 'legacy' | 'loop'; source?: 'original' | 'variant'; /** 是否点开过分层提示：判对仍算对，但不作为"独立完成"的证据。 */ usedHint?: boolean; /** 答错后的立即重做：事件照写（错题本仍要看到真实错因），但**不算新证据**——掌握等级、结算与错题计数都跳过它。 */ retry?: boolean; /** FSRS 写入的复习结果（s/d 是**复习后**的状态）；旧事件没有这一项，读侧按 SM-2 换算。 */ fsrs?: { s: number; d: number; rating?: Grade }; }

/** Ordered evidence replay. Input is never mutated; a fresh state is returned. */
export function replay(evidence: Evidence[]): ReviewState {
  let state: ReviewState = { ...INITIAL_STATE };
  for (const e of [...evidence].sort((a, b) => ms(a.at) - ms(b.at))) {
    const c: Confidence = e.usedHint ? 'unsure' : e.confidence || 'sure';
    state = schedule(state, e.correct, c, e.at).state;
  }
  return state;
}

/**
 * 同一串证据的 FSRS 视角（双读）。到期调度**暂时**仍以 SM-2 为准，所以这里只做重放：
 *   · 带 `fsrs` 的事件直接用事件里的 s/d（它已经是复习后的状态，不能再增长一次）；
 *   · 不带的老事件按三档评分喂给 `reviewFsrs`，从初始状态开始，结果可重复。
 * 回滚只需停止调用这个函数，磁盘上不需要任何迁移脚本。
 */
export function replayFsrs(evidence: Evidence[]): FsrsState {
  let state: FsrsState = { ...FSRS_INITIAL };
  for (const e of [...evidence].sort((a, b) => ms(a.at) - ms(b.at))) {
    const rating: Grade = (e.fsrs && e.fsrs.rating) || (e.correct ? (e.usedHint || e.confidence === 'unsure' ? 'hard' : 'good') : 'again');
    if (e.fsrs && Number.isFinite(e.fsrs.s) && Number.isFinite(e.fsrs.d)) {
      state = { s: e.fsrs.s, d: e.fsrs.d, reps: (state.reps || 0) + (rating === 'again' ? 0 : 1), lapses: (state.lapses || 0) + (rating === 'again' ? 1 : 0) };
      continue;
    }
    state = reviewFsrs(state, rating, 0);
  }
  return state;
}

export function risk(evidence: Evidence[], now: string | number | Date) {
  const ref = ms(now);
  let W = 0, F = 0;
  for (const e of evidence) {
    const age = Math.max(0, ref - ms(e.at)) / DAY;
    const w = 0.5 ** (age / 14);
    const f = !e.correct ? 1 : (e.usedHint || (e.kind === 'loop' && e.confidence === 'unsure') ? 0.5 : 0);
    W += w; F += w * f;
  }
  const R = (1 + F) / (2 + W);
  const level: 'insufficient' | 'high' | 'consolidate' | 'stable' = W < 0.75 ? 'insufficient' : R >= 0.62 ? 'high' : R >= 0.48 ? 'consolidate' : 'stable';
  return { W: Number(W.toFixed(4)), F: Number(F.toFixed(4)), R: Number(R.toFixed(4)), level };
}

export function validZone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz || tz.length > 80) throw new TypeError('无效的时区');
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(0); return tz; } catch { throw new TypeError('无效的时区'); }
}

/**
 * Route-boundary timezone: prefer the caller's zone, fall back to the host's zone, then UTC.
 * `validZone` stays strict for callers that need to reject bad input; this only keeps a missing
 * or stale browser zone (coach requests, older clients) from turning a whole request into a 500.
 */
export function resolveZone(tz: unknown): string {
  const candidates: unknown[] = [tz];
  try { candidates.push(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { /* no host zone */ }
  candidates.push('UTC');
  for (const candidate of candidates) {
    try { return validZone(candidate); } catch { /* try the next candidate */ }
  }
  return 'UTC';
}

export function dayKey(value: string | number | Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Calendar-day distance using the learner's wall calendar, not fixed 24h arithmetic (DST-safe). */
export function dayDistance(from: string | number | Date, to: string | number | Date, tz: string): number {
  const key = dayKey(from, tz).split('-').map(Number), target = dayKey(to, tz).split('-').map(Number);
  return Math.round((Date.UTC(target[0], target[1] - 1, target[2]) - Date.UTC(key[0], key[1] - 1, key[2])) / DAY);
}

/** Seven real calendar buckets starting today. Overdue items belong to today. */
export function forecast(states: Array<{ dueAt: string | null; active: boolean }>, now: string | number | Date, tz: string, days = 7): number[] {
  const out = Array(days).fill(0);
  for (const s of states) {
    if (!s.active || !s.dueAt) continue;
    const d = dayDistance(now, s.dueAt, tz);
    out[clamp(d, 0, days - 1)] += 1;
  }
  return out;
}

/** Fourteen calendar buckets ending today. */
export function activity(evidence: Evidence[], now: string | number | Date, tz: string, days = 14): number[] {
  const out = Array(days).fill(0);
  for (const e of evidence) {
    const d = dayDistance(e.at, now, tz);
    if (d >= 0 && d < days) out[days - 1 - d] += 1;
  }
  return out;
}

export function practiceComplete(totalValid: number, answeredValid: number): boolean {
  return totalValid === 0 || answeredValid >= totalValid;
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const clean = (s: unknown) => typeof s === 'string' ? s.trim() : '';
export const MAX_PRACTICE_ITEMS = 50;
export const PRACTICE_COUNT = `2–${MAX_PRACTICE_ITEMS} 道（默认 4 道）`;
export const PRACTICE_OPTIONS = '四选一须提供 4 个互异选项，每项 1–400 字；判断题须依次提供「正确/错误」「对/错」或「True/False」中的一对选项';

export function validPracticeOptions(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  const options = Array.from(raw, clean);
  if (options.length === 2) {
    const [yes, no] = options.map(norm);
    return (yes === '正确' && no === '错误') || (yes === '对' && no === '错') || (yes === 'true' && no === 'false');
  }
  return options.length === 4 && options.every(o => o.length > 0 && o.length <= 400) && new Set(options.map(norm)).size === 4;
}

export interface VariantDraft {
  angle: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  misconception?: string;
  errorHint?: string;
  hints?: string[];
  difficulty?: 'gentle' | 'standard' | 'stretch';
}

/** 在下发之前拦住明显直给的答案。题目作者仍需核对每一层提示的语义。 */
export function questionHints(raw: unknown, answer: string): string[] {
  if (!Array.isArray(raw)) return [];
  const direct = /(?:正确答案|答案(?:是|为|[:：])|应选|选项\s*[A-H]\s*(?:正确|是对的)|(?:correct\s+(?:answer|choice|option)|answer\s+is)\b)/i;
  const hints = raw.map(clean).filter(value => value && !direct.test(value) && norm(value) !== norm(answer));
  return [...new Set(hints)];
}

/** Structural/link/duplicate validation only. Never claims semantic truth. */
export function validatePractice(input: { items: VariantDraft[]; originalQuestions: string[]; existingQuestions: string[] }): { ok: true; items: VariantDraft[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length < 2 || items.length > MAX_PRACTICE_ITEMS) errors.push(`变式题数必须为 ${PRACTICE_COUNT}`);
  const angles = new Set<string>();
  const seen = new Set<string>(input.originalQuestions.map(norm));
  for (const q of input.existingQuestions) seen.add(norm(q));
  items.forEach((raw, i) => {
    const n = i + 1, q = clean((raw as any)?.question), options = Array.isArray(raw?.options) ? raw.options.map(clean) : [];
    if (!ANGLES.includes(raw?.angle as Angle)) errors.push(`第 ${n} 题角度必须是 target-error / new-context / reverse；不知道错因时不要虚构 target-error`);
    else angles.add(raw.angle);
    if (!q || q.length > 1200) errors.push(`第 ${n} 题题干不能为空且不超过 1200 字`);
    if (!validPracticeOptions(options)) errors.push(`第 ${n} 题：${PRACTICE_OPTIONS}`);
    if (!Number.isInteger(raw?.correctIndex) || raw.correctIndex < 0 || raw.correctIndex >= options.length) errors.push(`第 ${n} 题正确选项索引必须为 ${options.length === 2 ? '0–1' : '0–3'} 的整数`);
    if (!clean(raw?.explanation) || clean(raw.explanation).length > 1500) errors.push(`第 ${n} 题解析不能为空且不超过 1500 字`);
    if (raw?.difficulty !== undefined && !['gentle', 'standard', 'stretch'].includes(raw.difficulty)) {
      errors.push('第 ' + n + ' 题难度应为 gentle、standard 或 stretch');
    }
    if (raw?.hints !== undefined) {
      const hints = raw.hints;
      if (!Array.isArray(hints) || hints.length > 3 || hints.some(h => clean(h).length > 200)
        || questionHints(hints, options[raw.correctIndex] || '').length !== hints.length) {
        errors.push('第 ' + n + ' 题请提供至多三条不同的递进提示，每条 1–200 字，不能直接给答案');
      }
    }
    if (q) { const key = norm(q); if (seen.has(key)) errors.push(`第 ${n} 题与原题或已有变式重复，请改成同一技能的检索练习而非换字复述`); seen.add(key); }
  });
  if (items.length >= 2 && angles.size < 2) errors.push('一个题组至少需要两种不同角度（如换情境＋反向判断）');
  return errors.length ? { ok: false, errors } : { ok: true, items };
}

/**
 * 交错：把到期项按技能分桶、轮流取，尽量做到相邻两题不同技能。
 *
 * 只做一件事——决定顺序；够不够交错由调用方判（少于两个技能返回空数组，
 * 对应「先有基本认识再混练」：一个技能谈不上交错）。
 * 桶内保持原顺序（到期先后的顺序由 snapshot 给定），所以同一技能里更早到期的先出。
 */
export function interleaveBySkill(entries: readonly { id: string; skill: string }[], limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 1) return [];
  const buckets: string[][] = [];
  const bySkill = new Map<string, string[]>();
  for (const entry of entries) {
    if (!entry.skill) continue;
    let bucket = bySkill.get(entry.skill);
    if (!bucket) { bucket = []; bySkill.set(entry.skill, bucket); }
    bucket.push(entry.id);
  }
  if (bySkill.size < 2) return [];
  buckets.push(...bySkill.values());
  const out: string[] = [];
  for (let round = 0; out.length < limit && buckets.some(bucket => bucket.length > round); round += 1) {
    for (const bucket of buckets) {
      if (out.length >= limit) break;
      if (bucket.length > round) out.push(bucket[round]);
    }
  }
  return out;
}
