// 掌握等级与今日计划：两件纯算术，喂给总览与课程页。
//
// 设计口径（《v1.0 产品与技术总体设计书》§6.1、§3.1）：
//   · 掌握等级 L0–L5 是**派生量**，不落盘。磁盘上仍然只有进度三档；
//   · 每条等级都必须能指着一条证据说清「为什么是它」，所以返回值带 `reason`；
//   · 学习计划同样是派生的：到期量、下一节、专项、薄弱点由 overview 传进来，
//     这里只决定「分几段、各几分钟、按什么顺序」。
//
// 这一层不读文件、不调模型、不看时钟（时间由调用方传字符串），因此可以单测到每一条分支。

export type MasteryLevel = 0 | 1 | 2 | 3 | 4 | 5;

export const MASTERY_LEVELS: readonly MasteryLevel[] = Object.freeze([0, 1, 2, 3, 4, 5]);

/** 一个节点截至目前能拿到的全部证据（由 overview 从事件与作答聚合）。 */
export interface MasteryInput {
  /** 最近一次失败之后，同一次作答必须同时满足独立、正确，变式也按该事件判断。 */
  streak?: { first: string | null; last: string | null; variant: boolean };
  /** 进度三档：未开始 / 学习中 / 已学完。 */
  tier: string;
  /** 读过课件几次（`lesson.read` 事件；旧工作区恒为 0）。 */
  reads: number;
  /** 客观题作答次数（含变式）。 */
  answered: number;
  /** 其中答对的次数。 */
  correct: number;
  /** 其中**没用提示**就答对的次数。 */
  independentCorrect: number;
  /** 变式题作答次数（新情境 / 反向 / 针对错因）。 */
  variants: number;
  /** 变式题答对次数。 */
  variantCorrect: number;
  /** 最近一次闭卷复述的档位；没复述过是 null。 */
  recall: 'good' | 'hard' | 'again' | null;
  /** 最近一次正确证据的时刻（ISO）；没有就是 null。 */
  lastSuccessAt: string | null;
  /** 最近一次错误证据的时刻（ISO）；没有就是 null。 */
  lastFailureAt: string | null;
}

export interface MasteryVerdict {
  level: MasteryLevel;
  /** 一句话说明凭什么是这一级——页面上直接显示，不写"综合判断"。 */
  reason: string;
}

const DAY = 86_400_000;

function daysBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return (b - a) / DAY;
}

/**
 * 掌握等级。顺序是「从上往下第一个满足的就算」：
 * L5 → L4 → L3 → L2 → L1 → L0，避免多级同时成立时说不清。
 */
export function masteryLevel(input: MasteryInput): MasteryVerdict {
  const answered = Math.max(0, input.answered || 0);
  const correct = Math.max(0, input.correct || 0);
  const independent = Math.max(0, input.independentCorrect || 0);
  const reads = Math.max(0, input.reads || 0);
  const touched = reads > 0 || answered > 0 || input.recall !== null || input.tier === '学习中' || input.tier === '已学完';

  if (!touched) return { level: 0, reason: 'no-evidence' };

  // L5 要求两次独立成功相隔至少一周，且本轮有独立变式证据。
  const streak = input.streak;
  if (independent > 0 && streak?.variant) {
    const gap = daysBetween(streak.first, streak.last);
    if (independent >= 2 && gap !== null && gap >= 7) return { level: 5, reason: 'delayed-success' };
    return { level: 4, reason: 'variant-correct' };
  }

  // L3：独立应用 = 至少一半作答为独立答对。
  if (independent > 0 && (answered === 0 || independent / answered >= 0.5)) {
    return { level: 3, reason: 'independent-correct' };
  }

  // L2：初步理解 = 有正确记录但独立证据不足，或能复述出来。
  if (correct > 0 || input.recall === 'good' || input.recall === 'hard') {
    return { level: 2, reason: correct > 0 ? 'hint-only' : 'recall' };
  }

  // L1：已接触 = 读过或答过错题，但没有一条正确证据。
  return { level: 1, reason: answered > 0 ? 'wrong-only' : reads > 0 ? 'read-only' : 'in-progress' };
}

// ── 错误归因 ────────────────────────────────────────────────────────────────
// 七类错误与它们各自的下一步（交接书 04 §3、05 §2）。分类只读证据、不做判断：
// 顺序即优先级，从上往下第一个命中即返回；一类都不命中时返回 null（没有错误就没有归因）。

export type ErrorKind = 'repeated' | 'relapse' | 'unknown' | 'concept' | 'prerequisite' | 'forgetting' | 'method' | 'implementation' | 'careless' | 'transfer';

/** 归因之后给出的动作 id：客户端据此挑一个按钮，服务端不直接改任何文件。 */
export type ErrorAction = 're-explain' | 'open-prerequisite' | 'shorten-interval' | 'contrast-methods' | 'debug-in-lab' | 'checklist' | 'new-context';

export interface ErrorEvidence {
  /** 这道题是否答对。 */
  correct: boolean;
  /** 作答时刻（ISO）；用于排序，调用方给的顺序不保证。 */
  at: string;
  /** 题目 id；用于判断「同一道题以前答对过」。 */
  itemId?: string;
  /** 作答时的自信程度。 */
  confidence?: 'sure' | 'unsure' | null;
  /** 是否点开过提示。 */
  usedHint?: boolean;
  /** 原题还是变式。 */
  source?: 'original' | 'variant';
}

export interface ErrorInput {
  /** 这个技能最近的作答（新旧不限，函数内部按时间排序）。 */
  recent: ErrorEvidence[];
  /** 最近一次闭卷复述的档位。 */
  recall?: 'good' | 'hard' | 'again' | null;
  /** 复习状态里的遗忘次数。 */
  lapses?: number;
  /** 前置技能里已经有薄弱证据的数量（0 表示前置没有问题）。 */
  weakPrereqs?: number;
  /** 最近一次交付物运行是否非 0 退出。 */
  failedRun?: boolean;
}

export interface ErrorVerdict {
  kind: ErrorKind;
  reason: string;
  action: ErrorAction;
}

/**
 * 「无法迁移」：变式题都没做对，但原题上答对过。
 * 这是一条**技能级**结论（要有多道变式才有意义），所以单独导出：
 * 错题本逐题归因时拿它看同一节点的全部证据，classifyError 内部也用它。
 */
export function transferVerdict(evidence: ErrorEvidence[]): ErrorVerdict | null {
  const recent = Array.isArray(evidence) ? evidence : [];
  const variants = recent.filter(e => e.source === 'variant');
  const distinct = new Set(variants.map(e => e.itemId).filter(Boolean));
  if (distinct.size >= 2 && variants.every(e => !e.correct) && recent.some(e => e.correct && !e.usedHint && e.source !== 'variant')) {
    return { kind: 'transfer', reason: 'variant-failed', action: 'new-context' };
  }
  return null;
}

/**
 * 归因。优先级顺序是有理由的：先排除"程序/环境"这类外部原因，再看前置，
 * 再检查遗忘与迁移，证据不足则保留待诊断状态。
 */
export function classifyError(input: ErrorInput): ErrorVerdict | null {
  const recent = (Array.isArray(input.recent) ? input.recent : []).slice().sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  const last = recent[recent.length - 1] || null;
  if (input.failedRun) return { kind: 'implementation', reason: 'run-failed', action: 'debug-in-lab' };
  if ((input.weakPrereqs || 0) > 0 && last && !last.correct) return { kind: 'prerequisite', reason: 'weak-prerequisite', action: 'open-prerequisite' };
  // 仅凭连续答错次数或自信程度，无法区分概念、方法与粗心。
  if (!last || last.correct) return null;
  if (input.recall === 'again' || (input.lapses || 0) >= 2) {
    return { kind: 'forgetting', reason: (input.lapses || 0) >= 2 ? 'lapses-up' : 'recall-failed', action: 'shorten-interval' };
  }
  const transfer = transferVerdict(recent);
  if (transfer) return transfer;
  if (!last.itemId) return null;
  const previous = recent.slice(0, -1).reverse().find(e => e.itemId === last.itemId);
  if (!previous) return null;
  return previous.correct
    ? { kind: 'relapse', reason: 'previously-correct', action: 'checklist' }
    : { kind: 'repeated', reason: 'repeated-wrong', action: 'contrast-methods' };
}

/** 按科目汇总的等级分布；只数有这个节点的科目。 */
export function masteryCounts(levels: MasteryLevel[]): Record<`L${MasteryLevel}`, number> {
  const counts = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 } as Record<`L${MasteryLevel}`, number>;
  for (const level of levels) {
    const key = `L${level}` as `L${MasteryLevel}`;
    if (Number.isFinite(level) && level >= 0 && level <= 5) counts[key] += 1;
  }
  return counts;
}

/** 今日计划的一段。`id` 决定文案（客户端按 id 取双语词条），服务端不返回中文。 */
export interface PlanSegment {
  id: 'review' | 'lesson' | 'practice' | 'project' | 'summary';
  minutes: number;
  /** 这一段涉及的数量（到期项 / 题数 / 节数），没有就是 undefined。 */
  count?: number;
}

export interface PlanInput {
  /** 此刻到期的客观题数量。 */
  dueNow: number;
  /** 到期项覆盖几个不同技能（≥2 才值得交错练）。 */
  dueSkills: number;
  /** 未完成的专项里还有多少题。 */
  openItems: number;
  /** 下一节是否已经写好正文。 */
  hasNextLesson: boolean;
  /** 薄弱技能数（连续错 / 依赖提示）。 */
  weakCount: number;
  /** 项目/实验课是否还有未验收的里程碑。 */
  hasMilestone: boolean;
  /** 用户给自己的每日预算（分钟）；缺省 45。 */
  budget?: number;
}

/**
 * 今日计划：从真实待办里挑这一段该做什么，按「先回忆 → 再学新的 → 再练 → 再迁移 → 收尾」排。
 * 没有任何待办时返回空列表（页面据此显示「今天没有到期项」而不是编造任务）。
 * minutes 保留原始预算，plannedMinutes 是各段分配总和，可以小于预算。
 */
export function buildTodayPlan(input: PlanInput): { minutes: number; plannedMinutes: number; segments: PlanSegment[] } {
  const budget = Math.max(10, Math.min(240, Math.round(input.budget ?? 45)));
  const segments: PlanSegment[] = [];
  const dueNow = Math.max(0, input.dueNow || 0);
  const openItems = Math.max(0, input.openItems || 0);
  const weakCount = Math.max(0, input.weakCount || 0);

  // 保留 minutes 作为可用预算。按任务量封顶，未使用的分钟不再塞给最长的一段。
  const tasks: { id: PlanSegment['id']; cap: number; weight: number; unit?: number; minutes: number }[] = [];
  if (dueNow) tasks.push({ id: 'review', cap: dueNow * 2, weight: 3, unit: 2, minutes: 0 });
  if (input.hasNextLesson) tasks.push({ id: 'lesson', cap: 45, weight: 4, minutes: 0 });
  if (openItems || weakCount || input.dueSkills >= 2) {
    tasks.push({ id: 'practice', cap: openItems ? openItems * 4 : Math.min(24, Math.max(1, weakCount) * 6),
      weight: 3 + Math.min(3, weakCount), unit: openItems ? 4 : undefined, minutes: 0 });
  }
  if (input.hasMilestone) tasks.push({ id: 'project', cap: 45, weight: 3, minutes: 0 });
  const summary = tasks.length ? 2 : 0;
  for (let left = budget - summary; left > 0; left--) {
    const active = tasks.filter(task => task.minutes < task.cap);
    if (!active.length) break;
    const next = active.reduce((a, b) => a.weight / (1 + a.minutes) >= b.weight / (1 + b.minutes) ? a : b);
    next.minutes++;
  }
  for (const { id, minutes, unit } of tasks) {
    if (!minutes) continue;
    const count = unit ? Math.floor(minutes / unit) : 0;
    segments.push({ id, minutes, ...(count ? { count } : {}) });
  }
  if (summary) segments.push({ id: 'summary', minutes: summary });
  return { minutes: budget, plannedMinutes: segments.reduce((sum, s) => sum + s.minutes, 0), segments };
}
