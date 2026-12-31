/* 课程单元状态条：一屏里先回答四件事——正文多长、题答到哪、证据够不够、有没有来源。
   ────────────────────────────────────────────────────────────────────────────────
   纯函数，只做算术与取值，不碰 DOM：

     · 字数按 Markdown 剔除语法后估算（front matter、`:::` 指令行、标记符号都不算）；
     · 题与证据优先用宿主算好的 `attempts.coverage`（与阅读端统计同一份），没有就退回题数；
     · 来源三态：`true` 有来源 / `false` 清单在但这节没被服务 / `null` 清单还没产出。

   状态词（未开始/学习中/已学完）不在这里判：它归 `courseStatus`，这里只把传进来的值带出去。 */
export function countReadable(text) {
  if (!text) return 0;
  let body = String(text);
  // front matter 不是正文
  body = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  // `::: quiz …` / `::: figure …` 这类指令行与收尾 `:::`（只留标题文本）
  body = body.replace(/^\s*:::\s*.*$/gm, '');
  // Markdown 的标记符号（含列表的 `-`）不算字；代码里的字仍算
  body = body.replace(/[#>*_`~|[\]()!-]/g, ' ');
  return body.replace(/\s+/g, '').length;
}

export function unitSummary({ node, lessonText, quizCount, resourcesGap, cards }) {
  const coverage = (node && node.attempts && node.attempts.coverage) || null;
  const total = coverage ? coverage.total : Number(quizCount || 0);
  const answered = coverage ? coverage.answered : 0;
  const right = coverage ? coverage.right : 0;
  // 老课件没有提示使用信息时只知道答对数，不能声称是独立完成。
  const independentRight = coverage && typeof coverage.independent_right === 'number'
    ? coverage.independent_right
    : coverage ? null : 0;

  let hasSource = null;
  if (resourcesGap && resourcesGap.present) {
    const id = node && node.id != null ? String(node.id) : '';
    hasSource = !(resourcesGap.missing || []).map(String).includes(id);
  }

  return {
    chars: countReadable(lessonText),
    total,
    answered,
    right,
    independentRight,
    // 记忆卡张数：题库里标了 `卡片:true` 的客观题，和普通题同一个队列。
    cards: Math.max(0, Number(cards || 0)),
    hasSource,
    complete: !!coverage && coverage.complete === true,
  };
}
