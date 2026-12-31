/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 工具域 —— 「学习教练」预设的工具面行

   它把两件只读/受控工具注册进**学习教练预设作用域**：
     · deepstudy_lesson_read（lessonReadTool）—— 按节点读原文与原题；
     · 学习闭环工具（registerLoopTools）—— overview / practice_validate /
       practice_publish，以及学习画像的 profile_read / profile_update。只能写
       「AI 变式专项」与学生明确确认的画像（前者不改课程、原题库或作答历史；
       后者只影响讲解方式与取舍，不改掌握度或回访），不能改课程、原题库或作答历史。

   与答疑模式（qa-preset.ts）同一种姿势：只注册本预设用的工具，不继承学习
   模式的完整工具面。工具说明与参数 schema 的单一来源分别是
   `./lesson-read.ts` 与 `../loop/tools.ts`。
   ───────────────────────────────────────────────────────────────────────── */

import { registerStudyTool } from './define.ts';
import { lessonReadTool } from './lesson-read.ts';
import { registerLoopTools } from '../loop/tools.ts';
import type { ServiceReader } from './capability.ts';

/** 预设行插件在 agent 作用域里跑（`agentPresets.mount(agentCtx, id)`），所以 tools 服务在。 */
export const inject = ['tools'];

/** `ctx.inject(['tools'], …)` 给的那层上下文：这条行只用得到这两个成员。 */
export interface CoachPresetContext extends ServiceReader {
  tools?: { register?: (definition: unknown) => unknown };
  effect?: (fn: () => unknown, description?: string) => unknown;
}

export function apply(ctx: CoachPresetContext): void {
  registerStudyTool(ctx, lessonReadTool());
  registerLoopTools(ctx);
}
