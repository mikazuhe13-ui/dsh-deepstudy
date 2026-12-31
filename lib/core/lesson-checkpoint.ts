/** DeepStudy 课节诊断。只接收可核验的客观题，不从阅读时间、自评或课节状态推断独立作答。 */
export type PointOutcome = 'miss' | 'hinted' | 'independent';
export interface LessonPoint {
  latest?: PointOutcome;
  /** 已排除未到期、停用和暂不练习的题。 */
  candidates: string[];
}

export interface LessonCheckpoint {
  covered: number;
  total: number;
  available: number;
  ready: boolean;
  reason: 'no-pool' | 'unattempted' | 'miss' | 'hinted' | 'partial' | 'consolidate' | 'ready';
  action: 'check' | 'recall' | 'next';
}

// 能力等级描述历史表现，覆盖描述当前各点的最后一次有效表现。两者不能互相替代。
// 候选顺序按「最近答错 → 借助提示 → 尚未试过」；每个知识点只出一道，避免同点刷题。
export function planLessonCheck(level: number, points: Iterable<LessonPoint>) {
  const buckets = { miss: [] as string[], hinted: [] as string[], unseen: [] as string[], independent: [] as string[] };
  let covered = 0, total = 0, misses = 0, hints = 0, gapCount = 0, allCount = 0;
  for (const { latest, candidates } of points) {
    total++;
    if (latest === 'independent') covered++;
    else {
      if (latest === 'miss') misses++;
      if (latest === 'hinted') hints++;
      gapCount += candidates.length;
    }
    allCount += candidates.length;
    if (candidates.length) buckets[latest ?? 'unseen'].push(candidates[0]);
  }
  const reached = total > 0 && covered === total;
  const ready = reached && level >= 3;
  const reason: LessonCheckpoint['reason'] = !total ? 'no-pool' : ready ? 'ready' : reached ? 'consolidate'
    : misses ? 'miss' : hints ? 'hinted' : covered ? 'partial' : 'unattempted';
  // 某个薄弱点尚在冷却，不能用另一个已经会的点凑数。
  const available = reached ? allCount : gapCount;
  const checkpoint: LessonCheckpoint = {
    total, covered, available, ready, reason, action: ready ? 'next' : available ? 'check' : 'recall',
  };
  const items = reached ? buckets.independent : [...buckets.miss, ...buckets.hinted, ...buckets.unseen];
  return { checkpoint, items };
}
