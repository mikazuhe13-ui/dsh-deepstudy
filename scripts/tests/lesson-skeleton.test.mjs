/* DeepStudy · 正文骨架（`lib/core/skeleton.ts` × `lib/core/lesson.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   规范在 `preset/skills/lesson-design/SKILL.md`，这一份钉机器能判的那半：

     · 六要素：目标 / 前置 / 正文 / 示例 / 自测 / 小结；
     · 标题措辞不设死，按关键词认（别名要能用）；
     · 缺要素只报**提示**，不进 errors、不影响「这课能不能交付」；
     · 示例可以是代码块、`::: code`、`::: figure` / `::: svg` 或一张表。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseLesson } from '../../lib/core/lesson.ts';

/** 题库里那道题只用来让对账安静（骨架测试不关心题目内容）。 */
const POOL = { 矩阵乘法: [{ type: 'choice', q: '2×3 乘 3×2 得几行几列？', options: ['2×2', '3×3'], answer: 0, 提示: ['先看结果的行数由谁定'] }] };

function parse(text, options = {}) {
  return parseLesson(text, 'lessons/0001-n1.md', {
    pool: POOL, poolFile: '0001-n1.quiz.json', poolPresent: true, ...options,
  });
}

/** 只挑骨架那几条提示（对账、题型另有自己的提示）。 */
function skeletonNotes(result) {
  return result.notes.filter((note) => note.message.startsWith('正文骨架'));
}

/** 一条缺哪个要素的断言：按关键词认，不按整句比。 */
function missing(result, word) {
  return skeletonNotes(result).some((note) => note.message.includes(`缺「${word}」`) || note.message.includes(`缺${word}小节`));
}

const COMPLETE = `---
title: 矩阵乘法
goal: 会手算 2×2 矩阵乘法
---

## 前置

- 会矩阵加法，知道什么叫向量

## 怎么算

矩阵乘法按「行乘列」逐项相乘再求和。

\`\`\`text
[1 2] · [5 6] = 1×5 + 2×7
\`\`\`

::: quiz 理解 锚点：矩阵乘法
:::

## 小结

先看行列，再逐项相乘累加。
`;

test('六要素齐：一条骨架提示都不报', () => {
  const result = parse(COMPLETE);
  assert.deepEqual(skeletonNotes(result), []);
  assert.deepEqual(result.errors, [], '骨架检查不该制造错误');
});

test('只有正文：前置/示例/自测/小结四条一起报出来', () => {
  const result = parse(`---
title: 矩阵乘法
goal: 会算
---

## 怎么算

矩阵乘法按行乘列。
`);
  assert.equal(missing(result, '前置'), true);
  assert.equal(missing(result, '示例'), true);
  assert.equal(missing(result, '自测'), true);
  assert.equal(missing(result, '小结'), true);
  assert.equal(missing(result, '正文'), false, '有一节带内容的小节，正文不该报');
});

test('一个 ## 小节都没有：正文与示例一起报', () => {
  const result = parse(`---
title: 矩阵乘法
goal: 会算
---

只有一段没有小节的正文。
`);
  assert.equal(missing(result, '正文'), true);
  assert.equal(missing(result, '示例'), true);
});

test('标题措辞可以换：开始之前 / 总结 都认', () => {
  const result = parse(`---
title: 矩阵乘法
goal: 会手算 2×2 矩阵乘法
---

## 本节目标

会手算 2×2 矩阵乘法。

## 开始之前

会矩阵加法。

## 核心算法

按行乘列，逐项相乘再求和。

| 步骤 | 动作 |
| --- | --- |
| 1 | 取左矩阵的一行 |

## 总结

先看行列，再逐项累加。
`);
  assert.equal(missing(result, '前置'), false);
  assert.equal(missing(result, '小结'), false);
  assert.equal(missing(result, '示例'), false, '表格也算示例');
  assert.equal(missing(result, '正文'), false, '「本节目标」不该被当成正文小节');
});

test('示例可以用配图：::: figure 与 ::: code 一样算', () => {
  const withFigure = parse(`---
title: 矩阵乘法
goal: 会算
---

## 前置

会加法。

## 怎么算

先看下面这张图。

::: figure img/a.png
alt: 行乘列示意
:::

::: quiz 理解 锚点：矩阵乘法
:::

## 小结

先看行列。
`, { checkFigureSrc: () => null });
  assert.equal(missing(withFigure, '示例'), false);

  const withCodeDirective = parse(`---
title: 矩阵乘法
goal: 会算
---

## 前置

会加法。

## 怎么算

::: code text
1×5 + 2×7
:::

::: quiz 理解 锚点：矩阵乘法
:::

## 小结

先看行列。
`);
  assert.equal(missing(withCodeDirective, '示例'), false);
});

test('没有题目位置但写了 empty_reason 也算自测：题目位置本身在', () => {
  const result = parse(`---
title: 矩阵乘法
goal: 会算
---

## 前置

会加法。

## 怎么算

按行乘列。

\`\`\`text
1×5 + 2×7
\`\`\`

::: quiz 理解 锚点：矩阵乘法
empty_reason: 这一节先只讲算法，题留到实操课
:::

## 小结

先看行列。
`);
  assert.equal(missing(result, '自测'), false);
});

test('题库没有一道带提示的题：报「提示阶梯」', () => {
  const result = parse(COMPLETE, {
    pool: { 矩阵乘法: [{ type: 'choice', q: '2×3 乘 3×2 得几行几列？', options: ['2×2', '3×3'], answer: 0 }] },
  });
  assert.equal(skeletonNotes(result).some((note) => note.message.includes('提示阶梯')), true);
});

test('题库不在：不判「提示阶梯」（那时该说的是题库没交）', () => {
  const result = parse(COMPLETE, { pool: null, poolPresent: undefined });
  assert.equal(skeletonNotes(result).some((note) => note.message.includes('提示阶梯')), false);
});

test('骨架提示不阻断：errors 为空，notes 才带上它们', () => {
  // 不给题库：这一测试只看骨架提示，对账（题库里没人用的键）不该混进来
  const result = parse(`---
title: 矩阵乘法
goal: 会算
---

## 怎么算

矩阵乘法按行乘列。
`, { pool: null, poolPresent: undefined });
  assert.equal(result.errors.length, 0);
  assert.ok(skeletonNotes(result).length >= 4);
  assert.ok(skeletonNotes(result).every((note) => note.line === 1), '缺整份要素时行号给 1');
});
