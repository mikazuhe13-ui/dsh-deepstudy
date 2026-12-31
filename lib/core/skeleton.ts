/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 纯函数域 core —— 正文骨架（内容层的「下限」检查）

   一节课件要有六个要素：**目标 / 前置 / 正文 / 示例 / 自测 / 小结**。规范写在
   `preset/skills/lesson-design/SKILL.md`（课件的唯一约束来源），这里只做机器能判的那半：

     · 目标——**不在这一层判**：front matter 的 `goal` 是格式层的必填项（缺了直接阻断，
       见 `lib/core/format.ts` 的 `FRONT_KEYS`），这里不重复报同一条；
     · 前置——有一节 `## 前置` / `## 先修` / `## 开始之前` 之类的小节；
     · 正文——除目标/前置/小结外，至少一节 `##` 小节带着内容（讲清一个着眼点）；
     · 示例——至少一个代码块、`::: code` / `::: figure` / `::: svg` 或一张表；
     · 自测——至少一个 `::: quiz` 题目位置（题归出题角色，正文只留位）；
     · 小结——有一节 `## 小结` / `## 总结` / `## 回顾`；
     · 提示阶梯——题库里至少一道题带「提示」（`提示: [...]`，只指步骤不指答案）。
       它只在题库**读得到**时判：题库不在时这条不报（那时该说的是「题库没交」）。

   三条边界：
     1. **标题措辞不设死**：按关键词认，`## 这一节要解决的问题` 也算目标。骨架管的是
        「有没有这个要素」，不是「标题必须叫这个」——后者会把课件写成填空题。
     2. **只报提示，不阻断**：存量课件不可能一夜补齐六个要素；先按提示报（与来源覆盖
        同一口径），补齐后再升级为阻断。判断分级的是调用方，不是这条规则。
     3. **不读盘、不读钟**：入口是已经解析好的块树，出口是几条问题。
   ───────────────────────────────────────────────────────────────────────── */

import type { Block } from './format.ts';

/** 目标那类标题：不参与「正文小节」的判定（目标本身由 front matter 必填项管）。 */
const GOAL_WORDS = ['目标', '学会', '收获'];
/** 前置的关键词。 */
const PRE_WORDS = ['前置', '先修', '预备', '开始之前', '需要先'];
/** 小结的关键词。 */
const SUMMARY_WORDS = ['小结', '总结', '回顾', '收束'];

export type SkeletonCode =
  | 'skeleton-prereq' | 'skeleton-body'
  | 'skeleton-example' | 'skeleton-quiz' | 'skeleton-summary' | 'skeleton-hint';

export interface SkeletonIssue {
  code: SkeletonCode;
  /** 缺的是整份文件的要素时给 1（与其它整体性问题同一口径） */
  line: number;
  message: string;
}

interface Section {
  text: string;
  line: number;
  /** 这一节标题之后、下一个 `##` 之前有没有内容块 */
  filled: boolean;
}

function walk(blocks: Block[], visit: (block: Block) => void): void {
  for (const block of blocks) {
    visit(block);
    const items = (block as { items?: { children?: Block | null }[] }).items;
    if (Array.isArray(items)) {
      for (const item of items) if (item.children) walk([item.children], visit);
    }
    const body = (block as { body?: Block[] }).body;
    if (Array.isArray(body)) walk(body, visit);
  }
}

/** 按 `##` 切小节：标题 + 它后面有没有内容（代码块、段落、指令、列表都算内容）。 */
function sectionsOf(blocks: Block[]): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const block of blocks) {
    if (block.kind === 'h2') {
      current = { text: (block as { text: string }).text, line: (block as { line: number }).line, filled: false };
      sections.push(current);
      continue;
    }
    if (current !== null) current.filled = true;
  }
  return sections;
}

function hasWord(section: Section, words: readonly string[]): boolean {
  return words.some((word) => section.text.includes(word));
}

/** 示例：代码围栏、`::: code`、配图、内联示意图、表格，任意一个都算。 */
function hasExample(blocks: Block[]): boolean {
  let found = false;
  walk(blocks, (block) => {
    if (found) return;
    if (block.kind === 'code' || block.kind === 'table') found = true;
    else if (block.kind === 'directive') {
      const name = (block as { name: string }).name;
      if (name === 'code' || name === 'figure' || name === 'svg') found = true;
    }
  });
  return found;
}

/** 自测：一个 `::: quiz` 题目位置就算（有没有题、有没有 empty_reason 是另一层的事）。 */
function hasQuiz(blocks: Block[]): boolean {
  let found = false;
  walk(blocks, (block) => {
    if (!found && block.kind === 'directive' && (block as { name: string }).name === 'quiz') found = true;
  });
  return found;
}

/** 题库里有没有一道题带提示；题库空或读不到时返回 null（不判这一条）。 */
function hintState(pool: unknown): boolean | null {
  if (pool === null || pool === undefined || typeof pool !== 'object' || Array.isArray(pool)) return null;
  let questions = 0;
  for (const value of Object.values(pool as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    for (const one of value) {
      if (one === null || typeof one !== 'object' || Array.isArray(one)) continue;
      questions += 1;
      const hints = (one as Record<string, unknown>)['提示'];
      if (Array.isArray(hints) && hints.some((hint) => typeof hint === 'string' && hint.trim() !== '')) return true;
      if (typeof hints === 'string' && hints.trim() !== '') return true;
    }
  }
  return questions > 0 ? false : null;
}

/**
 * 查一课的正文骨架，返回缺失的要素（按前置→正文→示例→自测→小结→提示阶梯的顺序）。
 *
 * 纯函数：同样的块树与题库永远得到同样的结果；不读盘、不读钟、不改入参。
 */
export function checkLessonSkeleton(blocks: Block[], pool?: unknown): SkeletonIssue[] {
  const issues: SkeletonIssue[] = [];
  const sections = sectionsOf(blocks);

  const prereq = sections.find((section) => hasWord(section, PRE_WORDS));
  if (!prereq) {
    issues.push({
      code: 'skeleton-prereq',
      line: 1,
      message: '正文骨架缺「前置」小节：加一节 ## 前置，写清读这节之前需要会什么；没学过的知识不要直接放进正文',
    });
  }

  // 正文小节：不算目标/前置/小结那三节，且标题下真有内容
  const bodySection = sections.find((section) => section.filled
    && !hasWord(section, GOAL_WORDS)
    && !hasWord(section, PRE_WORDS)
    && !hasWord(section, SUMMARY_WORDS));
  if (!bodySection) {
    issues.push({
      code: 'skeleton-body',
      line: 1,
      message: '正文骨架缺正文小节：除目标/前置/小结外，至少要有一节 ## 小节讲清一个着眼点（标题≤14 字）',
    });
  }

  if (!hasExample(blocks)) {
    issues.push({
      code: 'skeleton-example',
      line: 1,
      message: '正文骨架缺「示例」：至少给一个代码块、一张配图（::: figure / ::: svg）或一张对照表',
    });
  }

  if (!hasQuiz(blocks)) {
    issues.push({
      code: 'skeleton-quiz',
      line: 1,
      message: '正文骨架缺「自测」：至少留一个 ::: quiz 题目位置（题由出题角色出）；确实没有题就在锚点上写 empty_reason',
    });
  }

  const summary = sections.find((section) => hasWord(section, SUMMARY_WORDS));
  if (!summary) {
    issues.push({
      code: 'skeleton-summary',
      line: 1,
      message: '正文骨架缺「小结」：最后加一节 ## 小结，收束这节最重要的判断',
    });
  }

  // 提示阶梯：例题 → 半提示 → 独立；整节连一道带提示的题都没有，学生只能「会就做、不会就卡」
  if (hintState(pool) === false) {
    issues.push({
      code: 'skeleton-hint',
      line: 1,
      message: '正文骨架缺「提示阶梯」：题库里没有一道题带 `提示`。至少留一道可逐级展开的提示（只指步骤，不指答案），让「看提示做出来」和「独立做出来」分得开',
    });
  }

  return issues;
}
