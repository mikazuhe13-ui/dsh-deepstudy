// FSRS（简化实现）：与 domain.ts 的 SM-2 变体并行运行的第二套记忆模型。
//
// 定位（交接书 04 §4）：**双读单写**——
//   · 读侧：SM-2 与 FSRS 同时可算，到期调度暂时仍以 SM-2 为准（dueAt 不受影响，回滚只改读侧）；
//   · 写侧：新作答事件额外写 `fsrs:{s,d,rating}`，旧事件靠 `fromSm2` 换算初始值；
//   · 验收：迁移前后同一天到期项数必须完全一致。
//
// 这里刻意**不**声称是 FSRS-5 的原版参数。只用它的两条主干公式，参数取保守值：
//   回忆概率  R(t,S) = (1 + t / (9S))^-1
//   目标间隔  I(S,r) = 9S (1/r - 1)
// 这样 S 的单位就是"天"，可与 SM-2 的 intervalDays 直接对齐，迁移不需要额外标定。

import type { Grade } from './domain.ts';

export const FSRS_DAY = 86_400_000;
/** 目标回忆概率：0.9 对应对齐 SM-2 的"到点复习"。 */
export const TARGET_RETENTION = 0.9;
const MAX_STABILITY = 3650;

export interface FsrsState {
  /** 稳定度（天）：记住多久后回忆概率降到 90%。 */
  s: number;
  /** 难度 1–10：越大越难。 */
  d: number;
  /** 成功复习次数。 */
  reps: number;
  /** 遗忘次数。 */
  lapses: number;
}

export const FSRS_INITIAL: FsrsState = Object.freeze({ s: 1, d: 5, reps: 0, lapses: 0 });

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 100) / 100;

/** 距上次复习 t 天时的回忆概率。 */
export function retention(stabilityDays: number, days: number): number {
  const s = Math.max(0.1, stabilityDays || 0.1);
  const t = Math.max(0, days || 0);
  return 1 / (1 + t / (9 * s));
}

/** 想让回忆概率保持在 r 以上，S 对应的间隔天数。 */
export function intervalFor(stabilityDays: number, r: number = TARGET_RETENTION): number {
  const s = Math.max(0.1, stabilityDays || 0.1);
  const target = clamp(r, 0.5, 0.99);
  return Math.max(1, Math.round(9 * s * (1 / target - 1)));
}

/**
 * 旧工作的迁移入口：把 SM-2 状态换算成 FSRS 初始状态。
 * 稳定度直接取上次的实际间隔（没复习过就是 1 天）；难度由历史错误率抬升。
 */
export function fromSm2(sm2: { intervalDays?: number; ease?: number; lapses?: number } | null | undefined, attempts = 0): FsrsState {
  const intervalDays = Number(sm2 && sm2.intervalDays) || 0;
  const lapses = Number(sm2 && sm2.lapses) || 0;
  const errorRate = attempts > 0 ? clamp(lapses / Math.max(1, attempts), 0, 1) : (lapses > 0 ? 0.3 : 0);
  const s = clamp(intervalDays > 0 ? intervalDays : 1, 0.5, MAX_STABILITY);
  const d = clamp(2 + 8 * errorRate, 1, 10);
  return { s: round(s), d: round(d), reps: 0, lapses };
}

/**
 * 一次复习后的新状态。评分沿用已有的三档（again / hard / good）：
 * 忘了 → 稳定度打折、难度上升；犹豫 → 小幅增长；记得 → 增长幅度随难度递减。
 */
export function reviewFsrs(state: FsrsState | null | undefined, rating: Grade, daysSinceLast = 0): FsrsState {
  const p = state || FSRS_INITIAL;
  const d0 = clamp(Number(p.d) || 5, 1, 10);
  const s0 = clamp(Number(p.s) || 1, 0.1, MAX_STABILITY);
  if (rating === 'again') {
    return { s: round(Math.max(0.3, s0 * 0.4)), d: round(clamp(d0 + 1, 1, 10)), reps: p.reps || 0, lapses: (p.lapses || 0) + 1 };
  }
  const r = retention(s0, daysSinceLast);
  // 忘了的边缘（r 低）说明这一轮信息量大，增长多一点；已经记得很牢则增长收敛。
  // 但"成功复习"至少要有一点增长——否则同一天连续复习会原地踏步。
  const floor = rating === 'hard' ? 1.08 : 1.25;
  const growth = Math.max(floor, rating === 'hard' ? 1 + 0.6 * (1 - r) : 1 + (1 - r) * (2.2 - 0.12 * d0));
  const s1 = clamp(s0 * growth, Math.max(1, s0 * 0.9), MAX_STABILITY);
  const d1 = rating === 'hard' ? clamp(d0 + 0.3, 1, 10) : clamp(d0 - 0.6, 1, 10);
  return { s: round(s1), d: round(d1), reps: (p.reps || 0) + 1, lapses: p.lapses || 0 };
}

/** 下一次到期时刻（ISO）。 */
export function fsrsDueAt(state: FsrsState, at: string | number | Date): string {
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) throw new TypeError('Invalid review time');
  return new Date(t + intervalFor(state.s) * FSRS_DAY).toISOString();
}
