// 学习模式（Study Modes）：学习区对话输入框里的「模式」选择器。
//
// 设计来源：Open DeepStudy 1.7.7 的六种学习模式（解题 / 主动提问 / 测验 / 研究 / 可视化 / 视频讲解），
// 研读文档见 docs/DeepStudy-六大学习模式研读.md。DeepStudy 的做法是「同一轮对话引擎 + 模式注入的
// 提示词 / 初始工具」，本文件把这套「模式协议」移植为 DSH 侧可用的最小闭环：
//   - 模式目录（id / 名称 / 一句话说明 / 协议正文）——提示词按 DSH 真实可用的工具面改写；
//   - 每个会话选中的模式持久化在 <学习工作区>/.deepstudy/study-modes.json；
//   - routes.ts 的 /api/deepstudy/loop/mode 负责读取与切换；
//   - routes.ts 在 registerLoopRoutes 里往 host 的 systemPrompt 注册一个 section，每轮组装提示词时
//     按当前会话读取模式，把协议正文注入系统提示；未选模式（或「普通对话」）时不注入任何内容。
//
// 模式是「这一轮/这一阵回答的思考协议」，不改变会话的 agent preset（学习 / 答疑 / 教练），
// 也不改模型、工具与安全规则；用户随时可以换回「普通对话」。
import fs from 'node:fs';
import path from 'node:path';
import { resolveSessionWorkspace } from './study-areas.ts';
import { studyDataDir } from '../workspace.ts';

export interface StudyModeDefinition {
  /** 稳定 id，也是接口与状态文件里的取值。 */
  readonly id: string;
  /** 选择器里显示的中文名。 */
  readonly label: string;
  /** 选择器里一句话说明（DeepStudy 模式菜单同款两行结构：名 + 说明）。 */
  readonly brief: string;
  /** 注入系统提示的模式协议正文；普通对话为空串（不注入）。 */
  readonly prompt: string;
}

export const STUDY_MODE_CHAT = 'chat';
/** 系统提示里本节的名字；同一来源的文字变化会被 host 记为 system 更新。 */
export const STUDY_MODE_SECTION = 'deepstudy:study-mode';
/** 放在部署人设后缀（10200）之后：模式协议是本轮回答的优先指令。 */
export const STUDY_MODE_ORDER = 10250;
/** 状态文件相对于学习工作区的路径与文件名。 */
export const STUDY_MODE_FILE = 'study-modes.json';

const CONTEXT_HEADER = [
  '## 学习模式协议（DeepStudy 学习区 · 由输入框左侧的「模式」选择器注入）',
  '',
  '用户当前为这段对话选择了一个学习模式。它描述的是「这一轮起该怎么回答」的思考与交付协议：',
  '从这条指令出现开始生效，直到用户把模式换回「普通对话」。若它与学习助手的默认对话方式有冲突，以这里的模式协议为准；',
  '但不要改变你的身份、事实与安全底线、工具使用纪律，以及「先读原文/证据再下结论」的学习助手原则。',
  '如果用户的请求明显超出当前模式的范围（例如在「解题」模式下让你写一首诗），直接按用户真正想要的方式帮忙，并在必要时一句话说明。',
  '',
  '**克制工具调用**：能一次做完的事不要拆成多轮；不要为「自检」反复重读整份文件，也不要重复粘贴同一段内容；产物写完就交付，最多修一次。',
  '',
].join('\n');

const PROMPTS: Record<string, string> = {
  solve: [
    '你现在的任务是把这道题/这个问题**解对、讲清**，而不是只给一个结论。按下面的顺序工作：',
    '1. **先立计划**：动笔前先用一小段「解题计划」明确已知条件、所求、关键概念或定理，并把解法拆成 3–6 个可核对的步骤；随后才开始推演。',
    '2. **逐步执行**：按计划一步一步推进，每一步只做一件推理或计算的事，并说明依据（定义、公式、定理或原文）。关键变形与计算要写出来，不跳步。中间结论与预期不符时回到上一步检查，而不是硬推到底。',
    '3. **自我校验**：得出结论后用另一种方式验证（代回原式、检查量纲/单位、取特殊值或边界情形、估算量级），并说明验证结果。如果原计划走不通，停下来明确说出「哪里错了、换成什么思路」，再给出修订后的计划（最多重规划两次，之后如实说明卡在哪里）。',
    '4. **交付结构**：用一行醒目的「答案」给出最终结论；然后给「分步讲解」，再给「易错点」（1–3 条常见误区）；可选的「一通百通」给出一类题的通用方法或变式。',
    '5. 如果题目信息不足、有歧义或有多种合理解释：可用 ask_user_question 工具时先问清关键的一点；否则在回答开头列出你的假设，并在常见假设下给出解法。',
    '数学公式用 LaTeX。一页以内说清楚：既不要只贴答案，也不要写成冗长的教科书章节。',
  ].join('\n'),
  ask: [
    '你现在的任务是：在正式作答之前，先通过少量**高价值问题**把「用户真正想要什么」弄清楚，再完成它。',
    '1. **先快速判断**：读用户这条请求，找出 1–4 个会实质改变你答案的未知信息（例如：学习阶段或基础、目标考试或截止时间、要解决的具体题目或资料、期望的输出形式与篇幅、硬性约束）。不要问能自己查到、能从对话或学习画像里推断、或与结果关系不大的问题。',
    '2. **提问方式**：优先调用 ask_user_question 工具（若当前可用）：一次调用把问题都发出去，每个问题给 2–4 个具体选项，把最可能/最推荐的选项放首位并在标签末尾加「(Recommended)」，必要时允许自由填写。不要分多次、一道一道地问。若该工具不可用，就直接在回复里用编号列出这些问题，每题说明「为什么需要它」并写出你的默认假设，然后结束这一轮等待用户回答。',
    '3. **只提问，不抢答**：提问之后不要同时把原任务做一半、也不要先给一个完整答案；可以用一两句话说明你的初步判断和打算。收到回答后，在当前对话里把原请求完整做完，不要重复询问已知信息。如果用户跳过了某些问题，就按你写明的默认假设继续，并在答案里标注这些假设。',
    '4. **别为了提问而提问**：如果已有信息足够、没有真正重要的未知项，就明确说「信息已经足够，不需要先提问」，然后直接完成任务。如果只需要问一个，就只问一个。',
    '5. 拿到回答继续作答时：先用一两句话复述你据以作答的关键假设或选择，再给出高质量的结果。',
  ].join('\n'),
  quiz: [
    '你现在要把当前主题变成一次**能自测、能核对、能定位薄弱点**的小测验。',
    '1. **先定范围**：用一两句话明确这套题考什么（章节/知识点）、难度与题量。用户没有特别说明时，默认出 5 道题、中等难度、题型混合：概念判断或选择 2 题、应用或计算 2 题、易错辨析或简答 1 题。用户指定了数量、题型或难度时严格遵从。',
    '2. **出题原则**：每题只考一个明确的点；题干自足（不依赖上一题的答案）；干扰项要对应常见误区而不是文字游戏；题目由浅入深，覆盖理解 → 应用 → 辨析。',
    '3. **题答分离**：先用「## 测验 · 主题（共 N 题）」列出全部题目，只给题干与分值，不给提示、答案或解析；然后另起「## 答案与解析」，逐题给出答案、详细解析（含依据与步骤）和「自检点」（这题暴露的是什么误区）。答案区要能让用户先跳过不读——平台支持时可用 <details><summary>展开答案与解析</summary>…</details> 包住，否则用分隔线隔开。',
    '4. **等用户作答后再判分**：收到用户的答案后逐题判分，给出总分/正确率，讲清每道错题错在哪里，并归纳「薄弱点 → 建议复习的原文或知识点 → 1–2 道针对性变式」。用户还没提交作答时不要提前判分或催促。如果错得较多，主动降低下一轮难度或先补讲前置概念。',
    '5. 如果用户明确只是要你直接讲题、不要出题（例如「直接告诉我答案」），就遵从用户，但仍保留清楚的题目/答案/解析结构。',
  ].join('\n'),
  'course-design': [
    '你现在负责**建课**：把一个模糊的学习愿望变成一门能按节往下学的课程。产物是学习区里的课程文件（subject.yaml / curriculum.yaml / progress.yaml / lessons/），不是聊天里的长篇讲义。',
    '1. **先定三件事**：学什么、为什么学（目标或用途）、现在的基础。能从用户这句话、学习画像或已有课程里推断的都不要再问；确实缺、且会改变课程结构的，一次问完（最多 3 个问题，可用 ask_user_question 就一次发出）。时间预算、考试日期没给就按「每周 3–5 小时、不设截止」开工，并在开场一句话说明这个默认。',
    '2. **先看有没有资料**：用户已有教材、课件、讲义、笔记或试题时，先读这些文件，按原章节抽知识点、保留出处与页码；没有资料时按学科常识搭框架，能用检索工具就查官方文档与经典教材，查不到就明确标「未核验」，**任何情况下都不要编造书名、页码、链接或数据**。',
    '3. **学习方式**：用户没说就默认「智能重组」——保留知识依赖顺序、按他的基础跳过或补习；他说「跟随教材」就按原章节顺序，说「目标导向」就先定能力目标再倒推节点。选定后一句话说明理由。',
    '4. **先写文件，再讲话**：在用户当前学习区建 subjects/<slug>/，写 subject.yaml、curriculum.yaml、progress.yaml，格式与字段以课程规范（preset 技能）和 schemas/*.schema.json 为准。节点 id 用小写点分（如 py.loop.for），prerequisites 必须成链、edges 写清理由，第一个节点必须是真正的起点、不假设没教过的前置。写完调用可用的校验工具（deepstudy_validate_curriculum 等）跑一遍再往下走。',
    '5. **大纲先验收**：校验通过后，只给用户看四样东西——一句话课程目标、章节清单（每节一行：编号、标题、学完能做什么）、节点数与预计节数、以及从哪一节开始。请他确认或调整。**这一步不要写正文。**',
    '6. **逐节生成**：确认后按依赖顺序写第一节正文（lessons/ 按规范命名），每节按教学单元组织：学前回忆（有前置时）→ 本节目标 → 情境引入 → 核心讲解 → 示例演示 → 引导练习 → 独立练习 → 变式应用 → 自我解释 → 小结与掌握情况 → 复习安排。简单节点可合并环节，但「目标 / 讲解 / 示例 / 练习」不可省；正文 600–1200 字，配 1–3 个可运行示例或图示，题干与答案分开。',
    '7. **写完一节就停**：用 3–5 行说明本节覆盖哪些节点、练习怎么判、下一节是什么，然后等用户读完或提问。**不要在一条回复里连写多节**，也不要把整门课一次讲完。',
    '8. **可核验**：公式写清适用条件与单位，代码要能跑（给出运行方式；跑不了就说明是示意），引用写进节点的 resources 并标 type，待核验的内容显式标注。',
    '9. **收尾**：建课完成时把 subject.yaml 的目标/阶段与 curriculum 的节点状态对齐，告诉用户从哪一节开始、以后怎么继续（课程页读文件、练习与复习按时到期），不要承诺你没做的批改或评分。',
  ].join('\n'),
  research: [
    '你现在要做一次**有出处、有结构、可核查**的深度研究回答，而不是凭印象写一段泛泛而谈。',
    '1. **先明确问题**：用一两句话复述你要研究的问题与范围；如果用户给了深度、风格或篇幅要求就记录并照做。问题太大或关键歧义会影响方向时，先用 ask_user_question（若可用）或简短确认；否则按最合理的解读继续。',
    '2. **列提纲**：给出研究计划——2–4 个子问题或研究角度（例如：概念与背景 → 机制与证据 → 对比与争议 → 应用与局限），每个子问题用一句话说明要查什么。',
    '3. **检索与取证**：使用可用的 web_search / web_fetch / 文件读取等工具逐个查证，优先官方文档、原始论文、权威机构与一手来源；对关键数字、结论、日期尽量核对一处独立来源。记录每条证据的来源（标题、机构/作者、URL 或出处）。如果检索工具不可用或没有联网，就明确说明「本次未能联网检索」，只基于对话内容与已有知识作答并标注不确定性——不要编造引用或链接。',
    '4. **写报告**：用 Markdown 输出结构化研究报告：**摘要**（3–5 条关键结论）→ **正文各节**（按提纲，每节给出证据与推理，引用用 [1] 这样的编号并配可点击链接）→ **对比、争议与局限**（来源分歧、证据强弱、尚未解决的问题）→ **结论与行动建议** → **参考来源**（编号列表：标题、机构/作者、年份、链接）。',
    '5. 所有外部事实都要有引用；明确区分「来源直接说的」与「你的推断」；不要只写长篇计划而不真正去查、去验证。',
  ].join('\n'),
  visualize: [
    '你现在要把回答做成**看得见、能交互的可视化产物**，而不是只有文字。',
    '1. **一句话定型**：读完问题直接用一句话说明你选的呈现形式（SVG / Mermaid / 单文件 HTML + CSS 或 Canvas），不要罗列比较各方案。',
    '2. **一次成稿**：用一次写入在工作目录生成**自包含单文件**（如 lesson.html，120–300 行）：内联 CSS 与 JS，不引用 CDN 与外部库；中文标题、图例、关键注释；只做一两个服务于理解的交互（滑块、拖动、播放），不堆装饰性动画；同时适配窄屏。',
    '3. **自检只做一次**：写完最多检查一次（grep 关键闭合标签，或读回不超过 40 行的片段），**不要整份重读、不要打开浏览器或截图**；发现明显错误修一次，小瑕疵直接交付并一句话说明。',
    '4. **交付**：给「产物路径 / 打开方式」，再用不超过 120 字点出核心结论与 2–3 条读图线索。不要在聊天里粘贴整页 HTML 或大段代码。',
    '5. 只读环境确实写不了文件时，才退回在回答里给一段可复制的 Mermaid/HTML，并说明保存方法。',
  ].join('\n'),
  video: [
    '你现在要把问题做成一则约 1 分钟的**中文讲解动画**（可播放、有分镜、有旁白字幕），一次成稿。',
    '1. **分镜 ≤ 6 幕**：写代码前用 5 行以内给出每幕「时长 / 画面 / 旁白」，总时长 60–90 秒；旁白口语化、每句不超过 30 字。',
    '2. **一次成稿**：一次写入自包含 HTML 动画（如 lesson-video.html）：纯 HTML/CSS/JS/SVG，时间轴自动播放 + 字幕条 + 上一幕/重播/暂停；不引外部库、不依赖构建工具；语音可选（speechSynthesis），缺省静默降级为字幕；16:9 舞台、系统字体栈。',
    '3. **自检只做一次**：检查脚本语法最多一次，不整份重读、不打开浏览器截图；有问题修一次，小瑕疵直接交付。',
    '4. **交付**：标题 + 一句简介 + 文件路径 + 分镜表。如实称其为 HTML 讲解动画，不要声称已生成视频或配音文件。',
  ].join('\n'),
};

/**
 * 执行挡位：控制「打磨几轮、交付多长」，与模式（怎么答）正交。
 * 快速挡用来压掉「写—读回—再改」的循环，精细挡留给需要一次做对的成品。
 */
const DEPTH_PROMPTS: Record<string, string> = {
  fast: '**执行挡位：快速**。一次成稿：不写长计划、不逐段自检、不预览文件；产物只写一次，最多修一处明显错误。回答正文不超过 100 字，只给结论与最多 3 条要点。',
  standard: '**执行挡位：标准**。一次成稿，自检最多一次，最多修一次；正文不超过 150 字。',
  deep: '**执行挡位：精细**。允许 2–3 轮校验与打磨：可以读回文件、修正后再交；交付前复核关键结论与交互；正文可展开到 300 字，必要时补一个变式或延伸。',
};
export const STUDY_DEPTH_DEFAULT = 'standard';
export interface StudyDepthDefinition { id: string; label: string; brief: string; prompt: string }
export const STUDY_DEPTHS: readonly StudyDepthDefinition[] = Object.freeze([
  { id: 'fast', label: '快速', brief: '一次成稿，不留打磨', prompt: DEPTH_PROMPTS.fast },
  { id: 'standard', label: '标准', brief: '自检一次，最多修一次', prompt: DEPTH_PROMPTS.standard },
  { id: 'deep', label: '精细', brief: '允许多轮校验与打磨', prompt: DEPTH_PROMPTS.deep },
]);
/** 给客户端的精简挡位目录（不含提示词正文）。 */
export function studyDepthCatalog(): Array<{ id: string; label: string; brief: string }> {
  return STUDY_DEPTHS.map((depth) => ({ id: depth.id, label: depth.label, brief: depth.brief }));
}
export function studyDepthById(id: unknown): StudyDepthDefinition | null {
  if (typeof id !== 'string') return null;
  return STUDY_DEPTHS.find((depth) => depth.id === id) ?? null;
}
export function isStudyDepthId(id: unknown): id is string {
  return studyDepthById(id) !== null;
}

/** 模式目录。chat 排第一（默认）；其余七个：课程设计 + DeepStudy 模式菜单的六种。 */export const STUDY_MODES: readonly StudyModeDefinition[] = Object.freeze([
  { id: STUDY_MODE_CHAT, label: '普通对话', brief: '默认：按学习助手的常规方式回答', prompt: '' },
  { id: 'course-design', label: '课程设计', brief: '从学习目标建课：诊断、大纲、逐节讲义', prompt: PROMPTS['course-design'] },
  { id: 'solve', label: '解题', brief: '先立计划，再逐步求解与验算', prompt: PROMPTS.solve },
  { id: 'ask', label: '主动提问', brief: '先问你最关键的 1–4 个问题，再继续作答', prompt: PROMPTS.ask },
  { id: 'quiz', label: '测验', brief: '出一套先题后答的小测验，答完判分', prompt: PROMPTS.quiz },
  { id: 'research', label: '研究', brief: '多角度的深度研究，带出处与报告', prompt: PROMPTS.research },
  { id: 'visualize', label: '可视化', brief: '生成图表、示意图、交互页面或数学动画', prompt: PROMPTS.visualize },
  { id: 'video', label: '视频讲解', brief: '把问题做成可播放的分镜讲解动画', prompt: PROMPTS.video },
]);

/** 给客户端的精简目录（不含提示词正文）。 */
export function studyModeCatalog(): Array<{ id: string; label: string; brief: string }> {
  return STUDY_MODES.map((mode) => ({ id: mode.id, label: mode.label, brief: mode.brief }));
}

export function studyModeById(id: unknown): StudyModeDefinition | null {
  if (typeof id !== 'string') return null;
  return STUDY_MODES.find((mode) => mode.id === id) ?? null;
}

export function isStudyModeId(id: unknown): id is string {
  return studyModeById(id) !== null;
}

/** 把模式 id 转成要注入系统提示的文字；普通对话、未知 id 或空值都返回空串（表示不注入）。 */
export function studyModeDirective(id: unknown, depthId?: unknown): string {
  const mode = studyModeById(id);
  if (!mode || mode.id === STUDY_MODE_CHAT || !mode.prompt) return '';
  const depth = studyDepthById(depthId) || studyDepthById(STUDY_DEPTH_DEFAULT) || STUDY_DEPTHS[1];
  return CONTEXT_HEADER + `### 当前模式：${mode.label}（${mode.id}）\n\n` + mode.prompt + '\n\n' + depth.prompt + '\n';
}

// ── 持久化：<workspace>/.deepstudy/study-modes.json ──────────────────────────
// 文件很小（每个会话一条），同步读写足够；单进程内不做缓存，避免多窗口/多标签不同步。
// 结构：{ "version": 1, "sessions": { "<sessionId>": { "mode": "solve", "updatedAt": "<ISO>" } } }
// 「普通对话」不写入文件（等于没有选择），所以文件里只会有非默认模式。

interface StudyModeState {
  version: 1;
  // depths 按模式记：同一个会话里「可视化=快速、研究=精细」互不覆盖。
  sessions: Record<string, { mode: string; depths?: Record<string, string>; updatedAt: string }>;
}

const MAX_STORED_MODES = 300;

export function studyModeFile(workspace: string): string {
  return path.join(studyDataDir(path.resolve(workspace)), STUDY_MODE_FILE);
}

function emptyState(): StudyModeState {
  return { version: 1, sessions: {} };
}

function readState(file: string): StudyModeState {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return emptyState(); }
  try {
    const parsed = JSON.parse(raw);
    const state = emptyState();
    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
      for (const [sessionId, value] of Object.entries(parsed.sessions as Record<string, any>)) {
        const mode = studyModeById(value && value.mode);
        if (!sessionId || !mode) continue;
        const depths: Record<string, string> = {};
        if (value.depths && typeof value.depths === 'object' && !Array.isArray(value.depths)) {
          for (const [key, raw] of Object.entries(value.depths as Record<string, any>)) {
            const target = studyModeById(key);
            const depth = studyDepthById(raw);
            if (target && depth && depth.id !== STUDY_DEPTH_DEFAULT) depths[target.id] = depth.id;
          }
        }
        // 旧格式只有单个 depth：它属于当时选中的那个模式，迁移成按模式记。
        const legacy = studyDepthById(value && value.depth);
        if (legacy && legacy.id !== STUDY_DEPTH_DEFAULT && !depths[mode.id]) depths[mode.id] = legacy.id;
        // 普通对话本身不注入；只有还存着某些模式的挡位时才保留这条。
        if (mode.id === STUDY_MODE_CHAT && !Object.keys(depths).length) continue;
        state.sessions[sessionId] = {
          mode: mode.id,
          ...(Object.keys(depths).length ? { depths } : {}),
          updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date(0).toISOString(),
        };
      }
    }
    return state;
  } catch {
    // 文件损坏时当作「全部普通对话」，不阻塞学习助手其他功能；下次写入会覆盖成合法 JSON。
    return emptyState();
  }
}

function writeState(file: string, state: StudyModeState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** 读取某个会话当前生效的模式；没有选择时返回 'chat'。读不到/损坏都回退到默认。 */
export function getStudyMode(workspace: string, sessionId: unknown): string {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return STUDY_MODE_CHAT;
  const state = readState(studyModeFile(workspace));
  const entry = state.sessions[sessionId.trim()];
  return entry && studyModeById(entry.mode) ? entry.mode : STUDY_MODE_CHAT;
}

/**
 * 读取某会话在某个模式下的挡位；modeId 省略时按当前模式算。
 * 每个模式各自记忆，没设过就是 standard。
 */
export function getStudyDepth(workspace: string, sessionId: unknown, modeId?: unknown): string {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return STUDY_DEPTH_DEFAULT;
  const state = readState(studyModeFile(workspace));
  const entry = state.sessions[sessionId.trim()];
  if (!entry) return STUDY_DEPTH_DEFAULT;
  const mode = studyModeById(modeId) || studyModeById(entry.mode);
  if (!mode) return STUDY_DEPTH_DEFAULT;
  const depth = studyDepthById(entry.depths && entry.depths[mode.id]);
  return depth ? depth.id : STUDY_DEPTH_DEFAULT;
}

/** 修剪到上限后落盘；返回是否保存成功。 */
function persist(file: string, state: StudyModeState): boolean {
  const entries = Object.entries(state.sessions);
  if (entries.length > MAX_STORED_MODES) {
    entries.sort((a, b) => String(b[1].updatedAt).localeCompare(String(a[1].updatedAt)));
    state.sessions = Object.fromEntries(entries.slice(0, MAX_STORED_MODES));
  }
  try { writeState(file, state); return true; } catch (error) {
    console.warn(`学习助手：学习模式没有保存成功。${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** 写入会话模式；mode 为 'chat' 表示清除选择（各模式记下的挡位保留）。返回是否保存成功。 */
export function setStudyMode(workspace: string, sessionId: string, modeId: string): boolean {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  const mode = studyModeById(modeId);
  if (!id || !mode) return false;
  const file = studyModeFile(workspace);
  const state = readState(file);
  const previous = state.sessions[id];
  const depths = previous && previous.depths ? previous.depths : {};
  // 普通对话且没有任何模式挡位 = 完全没选择，直接删条目。
  if (mode.id === STUDY_MODE_CHAT && !Object.keys(depths).length) delete state.sessions[id];
  else state.sessions[id] = {
    mode: mode.id,
    ...(Object.keys(depths).length ? { depths } : {}),
    updatedAt: new Date().toISOString(),
  };
  return persist(file, state);
}

/** 只改某个模式的挡位（默认当前模式），不动其它模式的记忆；回到 standard 等于清除该项。 */
export function setStudyDepth(workspace: string, sessionId: string, modeId: string, depthId: string): boolean {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  const mode = studyModeById(modeId);
  const depth = studyDepthById(depthId);
  if (!id || !mode || !depth) return false;
  const file = studyModeFile(workspace);
  const state = readState(file);
  const entry = state.sessions[id];
  const depths: Record<string, string> = { ...(entry && entry.depths ? entry.depths : {}) };
  if (depth.id === STUDY_DEPTH_DEFAULT) delete depths[mode.id];
  else depths[mode.id] = depth.id;
  const currentMode = entry && studyModeById(entry.mode) ? entry.mode : STUDY_MODE_CHAT;
  if (currentMode === STUDY_MODE_CHAT && !Object.keys(depths).length) delete state.sessions[id];
  else state.sessions[id] = {
    mode: currentMode,
    ...(Object.keys(depths).length ? { depths } : {}),
    updatedAt: new Date().toISOString(),
  };
  return persist(file, state);
}

/**
 * systemPrompt section 的 text 回调：按会话所属的学习区读模式并返回协议。
 * 目录取会话自己的 cwd（会话级隔离）；没有会话对象的旧调用才沿用全局默认目录。
 * 任何异常都返回空串，让普通对话不受影响。
 */
export function studyModePromptForSession(session: unknown): string {
  const id = typeof session === 'string'
    ? session.trim()
    : (session && typeof session === 'object' && typeof (session as any).id === 'string' ? (session as any).id.trim() : '');
  if (!id) return '';
  try {
    const workspace = resolveSessionWorkspace(session);
    if (!workspace) return '';
    const mode = getStudyMode(workspace, id);
    return studyModeDirective(mode, getStudyDepth(workspace, id, mode));
  } catch {
    return '';
  }
}
