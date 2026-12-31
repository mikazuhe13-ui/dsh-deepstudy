/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 工具域 —— deepstudy_note_import

   官方连接器（Notion / 飞书 / 腾讯文档）的页面由学习助手在会话里读取、整理成 Markdown，
   再通过这个工具逐篇写进 DeepStudy「云端」笔记。只在「学习模式」预设作用域注册；宿主没有
   tools 注册表时静默跳过，不拖垮预设其余工具。
   ───────────────────────────────────────────────────────────────────────── */

import { AGENT_IMPORT_PROVIDERS, importAgentNote } from './imports.ts';
import { MAX_NOTE_BYTES, MAX_NOTE_CHARS } from './contracts.ts';
import { dshHome } from '../workspace.ts';

export const NOTE_IMPORT_TOOL_NAME = 'deepstudy_note_import';

const toolOutput = () => ({
  schema: { type: 'object' },
  render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }],
});

export function noteImportToolDefinition(resolveHome: () => string | undefined): any {
  return {
    name: NOTE_IMPORT_TOOL_NAME,
    description: '把外部笔记页面（经 DSH 官方 Notion / 飞书 / 腾讯文档连接器读取并整理成 Markdown）单向导入 DeepStudy 的「云端」笔记。每篇调用一次；同一来源同一 sourceKey 重复调用是幂等更新（已同步不重复写入）；本地已修改的笔记不会被覆盖（返回 conflict）；只写入 DeepStudy，绝不写回或删除外部服务。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['title', 'markdown', 'source', 'sourceKey'],
      properties: {
        title: { type: 'string', description: '笔记标题，1–120 字。' },
        markdown: { type: 'string', description: `整理后的 Markdown 正文（不含 front matter），单篇上限 ${MAX_NOTE_CHARS} 字符 / ${MAX_NOTE_BYTES} 字节；太长请按小节拆成多篇。` },
        source: { type: 'string', enum: AGENT_IMPORT_PROVIDERS.map(p => p.id), description: '来源连接器 id：notion、feishu 或 tencent-docs。' },
        sourceKey: { type: 'string', description: '来源侧稳定唯一标识，建议用页面 URL 或页面 ID；同一页面再次导入必须传相同值。' },
        url: { type: 'string', description: '可选：来源页面链接（http/https），会作为笔记来源链接保存。' },
      },
    },
    output: toolOutput(),
    execute: async (args: any) => {
      try {
        const home = resolveHome();
        if (!home) return { ok: false, code: 'no-home', message: '没找到 DSH 数据根，无法写入笔记。' };
        return await importAgentNote({
          home, source: args?.source, sourceKey: args?.sourceKey,
          title: args?.title, markdown: args?.markdown, url: args?.url,
        });
      } catch {
        return { ok: false, code: 'internal', message: '这次导入没有完成，请稍后重试。' };
      }
    },
  };
}

export function registerNoteImportTool(ctx: any): void {
  if (typeof ctx?.tools?.register !== 'function') return;
  const resolveHome = (): string | undefined => {
    try {
      const profile: any = ctx?.get?.('profileContext');
      if (typeof profile?.home === 'string' && profile.home) return profile.home;
    } catch { /* 取不到宿主服务时回退环境变量 */ }
    try { return dshHome(); } catch { return undefined; }
  };
  const definition = noteImportToolDefinition(resolveHome);
  const mount = () => ctx.tools.register(definition);
  if (typeof ctx.effect === 'function') ctx.effect(mount, `deepstudy: ${definition.name}`); else mount();
}
