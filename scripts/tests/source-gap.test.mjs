/* DeepStudy · 资源清单覆盖率（`lib/core/resources.ts` 的 `sourceCoverage`）
   ────────────────────────────────────────────────────────────────────────────────
   这是**唯一一份算术**：校验器与课程页徽标都从它取数。这一份钉口径：

     · 只数来源节里的条目（社区、缺口不算来源）；
     · 一条来源服务多个节点时，每个节点都算被服务；
     · 「服务」写了不存在的 id → 进 unknown（带首次出现行号）；
     · 没写服务标记的条目只计数，不参与覆盖率；
     · 清单不在（正文空白）时 missing 为空：界面上报「清单未产出」，不逐节点刷「无来源」；
     · 膨胀判据：条目数 > 节点数 × SOURCE_ENTRY_LIMIT，没有节点时不算膨胀。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SOURCE_ENTRY_LIMIT, sourceCoverage } from '../../lib/core/resources.ts';
import { validateResources } from '../../lib/core/validate.ts';

const MANIFEST = `# 资源清单

> 这份文件是「来源够不够」的台账，不是书单。

## 来源

- [A 教材](https://a.example) · 服务 n1
- [B 视频](https://b.example) · 服务 n2、n3
- [C 文章](https://c.example) · 服务 n9
- [E 没标服务](https://e.example)

## 社区

- [D 论坛](https://d.example) · 服务 n9

## Gaps

- 缺一本讲清楚矩阵乘法的教材
`;

test('覆盖率：只数来源节，多个服务都算，未标服务的只计数', () => {
  const coverage = sourceCoverage(MANIFEST, ['n1', 'n2', 'n3']);
  assert.equal(coverage.present, true);
  assert.equal(coverage.entries, 4, '社区与缺口里的条目不算来源');
  assert.deepEqual(coverage.missing, [], 'n1/n2/n3 都被服务到了');
  assert.equal(coverage.unmarked, 1, '[E] 没写服务标记');
  assert.equal(coverage.limit, 3 * SOURCE_ENTRY_LIMIT);
  assert.equal(coverage.overLimit, false);
});

test('覆盖率：服务里写了不存在的节点 → 进 unknown，带行号且只报首次', () => {
  const coverage = sourceCoverage(`${MANIFEST}\n- [F 重复](https://f.example) · 服务 n9\n`, ['n1', 'n2', 'n3']);
  assert.deepEqual(coverage.unknown.map((one) => one.id), ['n9'], '同一个 id 只记一次');
  assert.ok(coverage.unknown[0].line > 1);
});

test('覆盖率：服务标记里的重复 token 去重，不影响谁被服务', () => {
  const markdown = '## 来源\n\n- [A](https://a.example) · 服务 n1、n1\n';
  const coverage = sourceCoverage(markdown, ['n1', 'n2']);
  assert.deepEqual(coverage.missing, ['n2']);
});

test('覆盖率：缺来源的节点按大纲顺序列出', () => {
  const markdown = '## 来源\n\n- [A](https://a.example) · 服务 n2\n';
  const coverage = sourceCoverage(markdown, ['n1', 'n2', 'n3']);
  assert.deepEqual(coverage.missing, ['n1', 'n3']);
});

test('覆盖率：清单不在时 missing 为空（界面报「清单未产出」，不逐节点报）', () => {
  for (const markdown of ['', '   \n\n']) {
    const coverage = sourceCoverage(markdown, ['n1', 'n2']);
    assert.equal(coverage.present, false);
    assert.equal(coverage.entries, 0);
    assert.deepEqual(coverage.missing, []);
    assert.equal(coverage.unmarked, 0);
  }
});

test('覆盖率：条数超过节点数 × 2 算膨胀；没有节点时不算', () => {
  const markdown = Array.from({ length: 5 }, (_, i) => `- [S${i}](https://s${i}.example) · 服务 n1`).join('\n');
  const grown = sourceCoverage(`## 来源\n\n${markdown}\n`, ['n1', 'n2']);
  assert.equal(grown.overLimit, true);
  assert.equal(grown.limit, 4);

  const noNodes = sourceCoverage(`## 来源\n\n${markdown}\n`, []);
  assert.equal(noNodes.overLimit, false, '没有节点就没有可比的倍数');
  assert.equal(noNodes.limit, 0);
});

test('校验器与徽标同一份算术：消息与覆盖率对得上', () => {
  const markdown = '## 来源\n\n- [A](https://a.example) · 服务 n1\n- [B](https://b.example) · 服务 n9\n';
  const coverage = sourceCoverage(markdown, ['n1', 'n2']);
  const report = validateResources({ file: 'RESOURCES.md', markdown, nodeIds: ['n1', 'n2'] });

  assert.deepEqual(coverage.missing, ['n2']);
  assert.equal(coverage.unknown.length, 1);
  assert.ok(report.problems.some((one) => one.message.includes('还有 1 个节点指不出一处来源')));
  assert.ok(report.problems.some((one) => one.message.includes('不存在的节点 id: n9')));
  assert.ok(report.problems.every((one) => one.blocking === false), '覆盖率一律是提示，不阻断');
});
