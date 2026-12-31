/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · L3 学习者画像（learner profile）

   一份由学习者自己拥有的、可编辑的短画像：学习目标、考试日期、讲解偏好，
   以及「我容易卡住的地方」（顽固误区）。它只影响讲解方式与优先级取舍，
   绝不改写作答证据、掌握度或回访调度。

   存储：`<workspace>/.deepstudy/profile.json`，version 1。
   写入只经由 `LoopStore.updateProfile`（同一 FIFO 队列内）与原子替换。
   ───────────────────────────────────────────────────────────────────────── */

import { randomBytes } from 'node:crypto';
import { dayKey, DAY } from './domain.ts';

export const PROFILE_VERSION = 1 as const;
export const PROFILE_LIMITS = Object.freeze({
  goal: 160,
  explanationStyle: 120,
  trapText: 200,
  trapSkillId: 160,
  trapLabel: 200,
  traps: 40,
  activeTraps: 12,
});

export type TrapSource = 'learner' | 'assistant';
export type TrapStatus = 'active' | 'resolved';

export interface LearnerTrap {
  id: string;
  text: string;
  source: TrapSource;
  status: TrapStatus;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: TrapSource;
  skillId?: string;
  skillTitle?: string;
  subject?: string;
}

export interface LearnerProfile {
  version: typeof PROFILE_VERSION;
  goal: string;
  examDate: string;
  explanationStyle: string;
  traps: LearnerTrap[];
  updatedAt: string;
}

export interface LearnerProfileView extends LearnerProfile {
  daysToExam: number | null;
  activeTrapCount: number;
  configured: boolean;
  warnings: string[];
}

export function emptyProfile(): LearnerProfile {
  return { version: PROFILE_VERSION, goal: '', examDate: '', explanationStyle: '', traps: [], updatedAt: '' };
}

/** Calendar-day difference between today (in the learner's zone) and a YYYY-MM-DD exam date. */
export function daysUntilExam(examDate: string, now: string | number | Date, tz: string): number | null {
  if (!isExamDate(examDate)) return null;
  const [y, m, d] = examDate.split('-').map(Number);
  const [ny, nm, nd] = dayKey(now, tz).split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ny, nm - 1, nd)) / DAY);
}

export function isExamDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const charCount = (s: string) => [...s].length;
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Tolerant read: anything that is not a well-formed profile becomes an empty one with a warning. */
export function parseProfile(raw: unknown): { profile: LearnerProfile; corrupt: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { profile: emptyProfile(), corrupt: true };
  const r = raw as Record<string, unknown>;
  if (r.version !== PROFILE_VERSION) return { profile: emptyProfile(), corrupt: true };
  const text = (v: unknown, limit: number) => (typeof v === 'string' ? [...v].slice(0, limit).join('') : '');
  const profile: LearnerProfile = {
    version: PROFILE_VERSION,
    goal: text(r.goal, PROFILE_LIMITS.goal),
    examDate: isExamDate(r.examDate) ? r.examDate : '',
    explanationStyle: text(r.explanationStyle, PROFILE_LIMITS.explanationStyle),
    traps: [],
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
  };
  const traps = Array.isArray(r.traps) ? r.traps : [];
  for (const item of traps) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const t = item as Record<string, unknown>;
    const id = typeof t.id === 'string' && /^trap-[a-z0-9]{4,40}$/.test(t.id) ? t.id : '';
    const body = typeof t.text === 'string' ? t.text.trim() : '';
    if (!id || !body || charCount(body) > PROFILE_LIMITS.trapText) continue;
    if (profile.traps.some(x => x.id === id)) continue;
    const status: TrapStatus = t.status === 'resolved' ? 'resolved' : 'active';
    const source: TrapSource = t.source === 'assistant' ? 'assistant' : 'learner';
    const trap: LearnerTrap = { id, text: body, source, status, createdAt: typeof t.createdAt === 'string' ? t.createdAt : '' };
    if (status === 'resolved') {
      if (typeof t.resolvedAt === 'string') trap.resolvedAt = t.resolvedAt;
      trap.resolvedBy = t.resolvedBy === 'assistant' ? 'assistant' : 'learner';
    }
    if (typeof t.skillId === 'string' && charCount(t.skillId) <= PROFILE_LIMITS.trapSkillId) trap.skillId = t.skillId;
    if (typeof t.skillTitle === 'string' && charCount(t.skillTitle) <= PROFILE_LIMITS.trapLabel) trap.skillTitle = t.skillTitle;
    if (typeof t.subject === 'string' && charCount(t.subject) <= PROFILE_LIMITS.trapLabel) trap.subject = t.subject;
    profile.traps.push(trap);
    if (profile.traps.length >= PROFILE_LIMITS.traps) break;
  }
  return { profile, corrupt: false };
}

export function profileView(profile: LearnerProfile, now: string | number | Date, tz: string, warnings: string[] = []): LearnerProfileView {
  const activeTrapCount = profile.traps.filter(t => t.status === 'active').length;
  return {
    ...profile,
    daysToExam: profile.examDate ? daysUntilExam(profile.examDate, now, tz) : null,
    activeTrapCount,
    configured: Boolean(profile.goal || profile.examDate || profile.explanationStyle || activeTrapCount),
    warnings: [...warnings],
  };
}

export interface ProfilePatchResult {
  ok: boolean;
  code?: string;
  message?: string;
  profile: LearnerProfile;
  changed: boolean;
}

export interface ProfilePatchContext {
  source: TrapSource;
  now: string;
  tz: string;
  newId?: () => string;
}

/**
 * Apply a partial patch. Only the keys present in the patch change; an empty string clears a text field.
 * Trap operations: `addTrap: { text, skillId?, skillTitle?, subject? }`, `trapId` with
 * `trapAction: 'resolve' | 'reopen' | 'remove'` (or shorthand `resolveTrapId` / `removeTrapId`).
 */
export function applyProfilePatch(current: LearnerProfile, input: unknown, ctx: ProfilePatchContext): ProfilePatchResult {
  const unchanged = (profile: LearnerProfile = current): ProfilePatchResult => ({ ok: true, profile, changed: false });
  const failed = (code: string, message: string): ProfilePatchResult => ({ ok: false, code, message, profile: current, changed: false });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failed('invalid-profile', '学习画像的更新内容必须是一个对象。');
  const patch = input as Record<string, unknown>;
  const next: LearnerProfile = { ...current, traps: current.traps.map(t => ({ ...t })) };
  let changed = false;

  if (Object.prototype.hasOwnProperty.call(patch, 'goal')) {
    if (typeof patch.goal !== 'string') return failed('invalid-goal', '学习目标必须是文字。');
    const goal = patch.goal.trim();
    if (charCount(goal) > PROFILE_LIMITS.goal) return failed('invalid-goal', `学习目标最多 ${PROFILE_LIMITS.goal} 个字。`);
    if (goal !== next.goal) { next.goal = goal; changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'explanationStyle')) {
    if (typeof patch.explanationStyle !== 'string') return failed('invalid-style', '讲解偏好必须是文字。');
    const style = patch.explanationStyle.trim();
    if (charCount(style) > PROFILE_LIMITS.explanationStyle) return failed('invalid-style', `讲解偏好最多 ${PROFILE_LIMITS.explanationStyle} 个字。`);
    if (style !== next.explanationStyle) { next.explanationStyle = style; changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'examDate')) {
    if (typeof patch.examDate !== 'string') return failed('invalid-exam-date', '考试日期必须是 YYYY-MM-DD 或空。');
    const date = patch.examDate.trim();
    if (date !== '' && !isExamDate(date)) return failed('invalid-exam-date', '考试日期格式应为 YYYY-MM-DD，且是真实存在的日期。');
    if (date !== next.examDate) { next.examDate = date; changed = true; }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'addTrap')) {
    const raw = patch.addTrap;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return failed('invalid-trap', 'addTrap 需要是 { text, skillId? } 对象。');
    const add = raw as Record<string, unknown>;
    const text = typeof add.text === 'string' ? add.text.replace(/\s+/g, ' ').trim() : '';
    if (charCount(text) < 2) return failed('invalid-trap', '误区至少写 2 个字，具体一点更容易被照顾到。');
    if (charCount(text) > PROFILE_LIMITS.trapText) return failed('invalid-trap', `一条误区最多 ${PROFILE_LIMITS.trapText} 个字。`);
    const skillId = typeof add.skillId === 'string' ? add.skillId.trim() : '';
    const skillTitle = typeof add.skillTitle === 'string' ? add.skillTitle.trim() : '';
    const subject = typeof add.subject === 'string' ? add.subject.trim() : '';
    if (charCount(skillId) > PROFILE_LIMITS.trapSkillId || charCount(skillTitle) > PROFILE_LIMITS.trapLabel || charCount(subject) > PROFILE_LIMITS.trapLabel) return failed('invalid-trap', '误区的知识点引用过长。');
    const active = next.traps.filter(t => t.status === 'active');
    if (active.some(t => collapse(t.text) === collapse(text))) return unchanged(next);
    if (active.length >= PROFILE_LIMITS.activeTraps) return failed('too-many-traps', `还在留意的误区最多 ${PROFILE_LIMITS.activeTraps} 条，先标记几条已经想通或删掉。`);
    const id = ctx.newId ? ctx.newId() : `trap-${randomBytes(4).toString('hex')}`;
    const trap: LearnerTrap = { id, text, source: ctx.source, status: 'active', createdAt: ctx.now };
    if (skillId) trap.skillId = skillId;
    if (skillTitle) trap.skillTitle = skillTitle;
    if (subject) trap.subject = subject;
    next.traps.unshift(trap);
    changed = true;
  }

  let trapId = typeof patch.trapId === 'string' ? patch.trapId : '';
  let trapAction = typeof patch.trapAction === 'string' ? patch.trapAction : '';
  if (typeof patch.resolveTrapId === 'string') { trapId = patch.resolveTrapId; trapAction = 'resolve'; }
  else if (typeof patch.removeTrapId === 'string') { trapId = patch.removeTrapId; trapAction = 'remove'; }
  else if (typeof patch.reopenTrapId === 'string') { trapId = patch.reopenTrapId; trapAction = 'reopen'; }
  if (trapAction) {
    if (!['resolve', 'reopen', 'remove'].includes(trapAction)) return failed('invalid-trap-action', 'trapAction 只能是 resolve、reopen 或 remove。');
    const index = next.traps.findIndex(t => t.id === trapId);
    if (index < 0) return failed('unknown-trap', '找不到这条误区，可能已经被删除或标记过；请刷新后再试。');
    const trap = next.traps[index];
    if (trapAction === 'remove') { next.traps.splice(index, 1); changed = true; }
    else if (trapAction === 'resolve') {
      if (trap.status !== 'resolved') {
        const activeNow = next.traps.filter(t => t.status === 'active').length;
        if (activeNow > PROFILE_LIMITS.activeTraps) { /* resolving always allowed */ }
        trap.status = 'resolved'; trap.resolvedAt = ctx.now; trap.resolvedBy = ctx.source; changed = true;
      }
    } else if (trapAction === 'reopen') {
      if (trap.status !== 'active') {
        if (next.traps.filter(t => t.status === 'active' && t.id !== trap.id).length >= PROFILE_LIMITS.activeTraps) return failed('too-many-traps', `还在留意的误区最多 ${PROFILE_LIMITS.activeTraps} 条，先标记几条已经想通或删掉。`);
        trap.status = 'active'; delete trap.resolvedAt; delete trap.resolvedBy; changed = true;
      }
    }
  }

  if (next.traps.length > PROFILE_LIMITS.traps) {
    // Drop the oldest resolved traps; never drop an active one.
    const active = next.traps.filter(t => t.status === 'active');
    const resolved = next.traps.filter(t => t.status === 'resolved').slice(0, Math.max(0, PROFILE_LIMITS.traps - active.length));
    next.traps = [...active, ...resolved];
    changed = true;
  }
  if (changed) next.updatedAt = ctx.now;
  return { ok: true, profile: next, changed };
}
