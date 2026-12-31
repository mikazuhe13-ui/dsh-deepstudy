import { storeForWorkspace, LoopError } from './store.ts';
import { PRACTICE_COUNT, PRACTICE_OPTIONS, validatePractice } from './domain.ts';
import { resolveSessionWorkspace } from './study-areas.ts';

const fail = (error: unknown) => {
  if (error instanceof LoopError) return { ok: false, code: error.code, message: error.message };
  return { ok: false, code: 'internal', message: '这次操作没有完成，请稍后重试。' };
};
const angleEnum = ['target-error', 'new-context', 'reverse'];
/**
 * 注意：DSH 宿主只接受 type/oneOf/properties/required/additionalProperties/items/enum/const
 * 这些 JSON Schema 关键词（以及 description/title/default 等注解）。minLength、maxLength、
 * minItems、maxItems、minimum、maximum 会被 assertSupportedJsonSchema 拒绝，导致整个
 * 工具注册失败、预设加载失败。长度与范围约束统一写在 description 里，并由运行期
 * validatePractice / applyProfilePatch 兜底校验。
 */
const itemSchema = {
  type: 'object', additionalProperties: false, required: ['angle', 'question', 'options', 'correctIndex', 'explanation'],
  properties: {
    angle: { type: 'string', enum: angleEnum },
    question: { type: 'string', description: '题干，1–1200 字。' }, options: { type: 'array', items: { type: 'string', description: '单个选项，1–400 字。' }, description: PRACTICE_OPTIONS },
    correctIndex: { type: 'integer', description: '单个正确选项索引，四选一为 0–3，判断题为 0–1，必须是整数。' }, explanation: { type: 'string', description: '解析，1–1500 字。' },
    difficulty: { type: 'string', enum: ['gentle', 'standard', 'stretch'], description: '基础、常规或迁移挑战，按实际推理步骤标注。' },
    hints: { type: 'array', items: { type: 'string' }, description: '最多三条递进提示，每条 1–200 字，先观察条件，再定位原理，最后只给第一步。避免给出结论、选项号或答案。' },
    misconception: { type: 'string', description: '可选：针对的误区，最多 200 字。' }, errorHint: { type: 'string', description: '可选：错因提示，最多 200 字。' },
  },
};
/** DSH 的 ctx.tools.register 要求每个工具声明 output: { schema, render }，否则注册时直接抛错。 */
const loopOutput = () => ({
  schema: { type: 'object' },
  render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }],
});
export const loopToolDefinitions = (): any[] => [
  {
    name: 'deepstudy_loop_overview', description: '只读汇总学习者的真实作答：今日到期量、最需要帮助的技能、未完成专项、近期预测与历史错题；用来决定现在最该帮什么。',
    parameters: { type: 'object', additionalProperties: false, properties: { timezone: { type: 'string', description: 'IANA 时区，例如 Asia/Shanghai；省略用系统时区。' } } },
    output: loopOutput(),
    execute: async (args: any, exec: any) => { try { const workspace = resolveSessionWorkspace(exec?.agent); if (!workspace) return { ok: false, code: 'no-workspace', message: '未配置学习工作区。' }; return { ok: true, ...await storeForWorkspace(workspace).overview(args?.timezone) }; } catch (e) { return fail(e); } },
  },
  {
    name: 'deepstudy_practice_publish', description: `根据概览与知识点原题，为一个薄弱技能生成 ${PRACTICE_COUNT} 变式题并保存成专项，可混合四选一与判断题；必须引用该技能原题编号与具体命题理由。发布前可先调用 deepstudy_practice_validate；发布成功不代表学生已完成。`,
    parameters: {
      type: 'object', additionalProperties: false, required: ['skillId', 'rationale', 'sourceQuestionIds', 'items'],
      properties: {
        skillId: { type: 'string', description: '概览 weakSkills 给出的事实 ID。' }, rationale: { type: 'string', description: '为什么选这个技能与这些变式角度；针对具体作答证据，8–800 字。' },
        sourceQuestionIds: { type: 'array', items: { type: 'string' }, description: '来自该技能原题的编号，1–6 个。' }, items: { type: 'array', items: itemSchema, description: `${PRACTICE_COUNT} 变式题，可混合四选一与判断题，至少包含两种不同角度。` },
      },
    },
    output: loopOutput(),
    execute: async (args: any, exec: any) => { try { const workspace = resolveSessionWorkspace(exec?.agent); if (!workspace) return { ok: false, code: 'no-workspace', message: '未配置学习工作区。' }; return { ok: true, ...await storeForWorkspace(workspace).publish(args) }; } catch (e) { return fail(e); } },
  },
  {
    name: 'deepstudy_practice_validate', description: '在发布前校验一组 AI 变式草稿：字段完整、选项唯一且答案键合法、有可读讲解与明确变式角度；纯校验，不写入数据。',
    parameters: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: itemSchema, description: `${PRACTICE_COUNT} 变式题，可混合四选一与判断题，至少包含两种不同角度。` } } },
    output: loopOutput(),
    execute: async (args: any) => { const checked = validatePractice({ items: args?.items, originalQuestions: [], existingQuestions: [] }); return checked.ok ? { ok: true, valid: true, count: checked.items.length, items: checked.items } : { ok: false, code: 'practice-invalid', message: checked.errors.join('；'), errors: checked.errors }; },
  },
  {
    name: 'deepstudy_profile_read', description: '只读学习者的 L3 学习画像：学习目标、考试日期与倒计时、偏好的讲解方式、学习者自己标记的顽固误区（卡点）。用来调整讲解方式与取舍；空画像代表学生还没填写，不代表没有目标。',
    parameters: { type: 'object', additionalProperties: false, properties: { timezone: { type: 'string', description: 'IANA 时区，例如 Asia/Shanghai；省略用系统时区。' } } },
    output: loopOutput(),
    execute: async (args: any, exec: any) => { try { const workspace = resolveSessionWorkspace(exec?.agent); if (!workspace) return { ok: false, code: 'no-workspace', message: '未配置学习工作区。' }; return { ok: true, ...await storeForWorkspace(workspace).profileView(args?.timezone) }; } catch (e) { return fail(e); } },
  },
  {
    name: 'deepstudy_profile_update', description: '更新学习者的 L3 学习画像（学习者自己的目标、考试日期、讲解偏好与顽固误区）。只在学生明确说出新目标/考试日期/偏好，或明确确认一个反复卡住的误区时调用；不要替学生设定目标，不要写入未经确认的猜测。已想通某条误区时传 trapId + trapAction:"resolve"（须学生确认），彻底删掉传 "remove"，重新留意传 "reopen"。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        goal: { type: 'string', description: '学习目标，最多 160 字；传空字符串表示清空。只省略即保持不变。' },
        examDate: { type: 'string', description: '考试日期 YYYY-MM-DD；传空字符串清空。' },
        explanationStyle: { type: 'string', description: '偏好的讲解方式，最多 120 字，例如「先结论，再类比，最后自测」。' },
        addTrap: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', description: '一句话描述学生容易卡住的地方，2–200 字。' }, skillId: { type: 'string', description: '可选：概览 weakSkills 里的 skillId。' } } },
        trapId: { type: 'string', description: '要操作的误区编号（来自 deepstudy_profile_read）。' },
        trapAction: { type: 'string', enum: ['resolve', 'reopen', 'remove'], description: '对 trapId 的动作。' },
      },
    },
    output: loopOutput(),
    execute: async (args: any, exec: any) => {
      try {
        const workspace = resolveSessionWorkspace(exec?.agent); if (!workspace) return { ok: false, code: 'no-workspace', message: '未配置学习工作区。' };
        const store = storeForWorkspace(workspace);
        const input = { ...args };
        // 让学生标记的 skillId 可以顺带落上标题，方便回看；只接受概览里真实存在的技能。
        if (input?.addTrap && typeof input.addTrap === 'object' && input.addTrap.skillId) {
          const ov: any = await store.overview(args?.timezone);
          const hit = (ov.weakSkills || []).find((s: any) => s.skillId === input.addTrap.skillId);
          if (hit) input.addTrap = { ...input.addTrap, skillTitle: hit.title, subject: hit.subject };
        }
        return { ok: true, ...await store.updateProfile(input, { source: 'assistant', timezone: args?.timezone }) };
      } catch (e) { return fail(e); }
    },
  },
];
export function registerLoopTools(ctx: any): void {
  if (typeof ctx?.tools?.register !== 'function') throw new Error('当前宿主没有 ctx.tools：学习闭环工具注册不了');
  for (const definition of loopToolDefinitions()) {
    const mount = () => ctx.tools.register(definition);
    if (typeof ctx.effect === 'function') ctx.effect(mount, `deepstudy: ${definition.name}`); else mount();
  }
}
