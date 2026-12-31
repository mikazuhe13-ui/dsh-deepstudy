/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 教学提示词里的记忆段（RC5.4）

   学习区的系统提示原来每轮带的是**整份画像三节**：内容对，但不分场景、不看预算，
   也没法关。这里换成「按当前学习场景选出来的一小段」：

   - 场景由学习模式决定（解题/测验 → 习题训练；课程设计 → 新课程；其余 → 讲解）；
   - 选择口径与记忆页预览完全一致（`selectMemoryContextSync`），只带手写记忆与
     已生效的长期记忆；自动统计可能过期，不往提示词里写；
   - 个性化总开关关掉、或这一场景没有可选记忆时，整段不注入（返回空串）；
   - 任何异常都返回空串，普通宿主对话与其他系统提示段不受影响。

   只读：不写任何文件，也不改会话里的消息。
   ───────────────────────────────────────────────────────────────────────── */

import { getStudyMode } from './study-modes.ts';
import { sessionStudyArea } from './study-areas.ts';
import { scenarioForStudyMode, selectMemoryContextSync } from './memory-context.ts';
import type { ContextScenario } from './memory-context.ts';

export const TEACHING_MEMORY_SECTION = 'deepstudy:teaching-memory';
/** 跟在「学习模式」（10250）与「学习区」（10251）之后。 */
export const TEACHING_MEMORY_ORDER = 10252;

const SCENARIO_LABELS: Record<ContextScenario, string> = {
  'new-course': '新课程',
  explain: '知识讲解',
  practice: '习题训练',
  exam: '考前复习',
  plan: '学习规划',
};

function sessionIdOf(session: unknown): string {
  if (typeof session === 'string') return session.trim();
  if (!session || typeof session !== 'object') return '';
  const outer = session as any;
  const inner = outer.session && typeof outer.session === 'object' ? outer.session : outer;
  return typeof inner.id === 'string' ? inner.id.trim() : '';
}

/**
 * systemPrompt section 的 text 回调：按会话所属学习区与当前模式，返回本轮的记忆片段。
 * 只认插件建的学习会话（`deepstudy-` 前缀）；没有记忆、个性化关闭或异常时返回空串。
 */
export function teachingMemoryPromptForSession(session: unknown): string {
  try {
    const id = sessionIdOf(session);
    if (!id || !/^deepstudy-/.test(id)) return '';
    const workspace = sessionStudyArea(session);
    if (!workspace) return '';
    const mode = getStudyMode(workspace, id);
    const scenario = scenarioForStudyMode(mode);
    const context = selectMemoryContextSync(workspace, { scenario });
    if (!context.enabled || context.items.length === 0) return '';
    return [
      `【教学记忆 · 场景：${SCENARIO_LABELS[scenario]}｜预算 ${context.budget} tokens｜已选 ${context.items.length} / ${context.totalCandidates} 条】`,
      ...context.items.map(item => `- ${item.text}`),
      '以上是按当前学习场景选出的记忆片段：只在确实相关时使用；与本次问题无关就不要强行套用，也不要把片段里的推测当成新的学习结论。',
    ].join('\n');
  } catch (error) {
    console.warn(`学习助手：教学记忆没有注入成功。${error instanceof Error ? error.message : String(error)}`);
    return '';
  }
}
