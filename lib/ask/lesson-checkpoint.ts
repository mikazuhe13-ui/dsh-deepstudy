import { storeForWorkspace } from '../loop/store.ts';

// 只投影本节计数和已知枚举。题库、复述、课程标题乃至报告中的自由文本都不是提示词。
const reasons = new Map([
  ['no-pool', '暂无可判分知识点'],
  ['unattempted', '尚无有效作答'],
  ['miss', '有知识点最近一次有效作答未答对'],
  ['hinted', '有知识点最近一次答对时使用了提示'],
  ['partial', '尚有知识点缺少独立答对的证据'],
  ['consolidate', '已覆盖各知识点，仍需巩固'],
  ['ready', '已达到本节进阶条件'],
]);
const actions = new Map([['check', '检测'], ['recall', '闭卷复述'], ['next', '下一节']]);

function validId(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('..')
    && /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u.test(value);
}

function summarize(node: Record<string, any>): string {
  const { level, answered, correct, independent, checkpoint } = node;
  if (!checkpoint) return '';
  const { ready, covered, total, available, reason, action } = checkpoint;
  const why = reasons.get(reason), next = actions.get(action);
  if (!why || !next || ![level, answered, correct, independent, covered, total, available]
    .every(n => Number.isSafeInteger(n) && n >= 0)) return '';
  if (level > 5 || independent > correct || correct > answered || covered > total || covered > independent
    || ready !== (reason === 'ready') || ready !== (action === 'next')
    || (total === 0) !== (reason === 'no-pool') || (total === 0 && available !== 0)
    || ready !== (total > 0 && covered === total && level >= 3)
    || (!ready && action !== (available ? 'check' : 'recall'))) return '';
  const coverage = total ? `知识点覆盖 ${covered}/${total}（各点最近有效作答独立答对）；` : '';
  return `课节诊断：L${level}；有效作答 ${answered} 次，答对 ${correct} 次，其中独立答对 ${independent} 次；`
    + `${coverage}可练 ${available} 题；${why}。建议：${next}。`;
}

/** 只认调用方指定且仍登记的学习区。读取或校验失败时，原课件指针照常使用。 */
export async function lessonCheckpoint(workspace: string, subjectSlug: unknown, nodeId: unknown, session: unknown): Promise<string> {
  if (!validId(subjectSlug, 128) || !validId(nodeId, 64)) return '';
  try {
    // study-areas 本身也会建立学习会话，延后加载以免在模块初始化时互相依赖。
    const { knownStudyAreaDir, sameStudyDir } = await import('../loop/study-areas.ts');
    if (workspace !== workspace.trim() || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(workspace)) return '';
    const area = knownStudyAreaDir(workspace);
    if (!area) return '';
    const live = session as { header?: { cwd?: string }; cwd?: string } | undefined;
    const cwd = live?.header?.cwd ?? live?.cwd;
    if (cwd !== undefined && !sameStudyDir(cwd, area)) return '';
    const report = await storeForWorkspace(area).mastery(subjectSlug);
    const subjects = report.subjects.filter(subject => subject.slug === subjectSlug);
    if (subjects.length !== 1) return '';
    const nodes = subjects[0].nodes.filter((node: { nodeId: string }) => node.nodeId === nodeId);
    return nodes.length === 1 ? summarize(nodes[0]) : '';
  } catch { return ''; }
}
