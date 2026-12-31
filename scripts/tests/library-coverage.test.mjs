/* DeepStudy · 阅读端 payload 里的作答完成度（`lib/library.ts` × `lib/core/coverage.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   这一份钉**接线**，不重算算术（算术在 core-coverage.test.mjs）：

     · 每个节点的 `attempts.coverage` 必须由宿主算好，阅读端不再自己数；
     · 题 id 与盘上 attempts 的键逐字对齐（`<锚点文本>#<题号>`）；
     · 没作答 / 作答文件坏掉时退回全 0，不抛；
     · coverage 是派生读数：它不写进 progress，也不改任何文件。 */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildLibrary } from '../../lib/library.ts';

/** 现造一个只含一门科目的临时学习工作区（测试数据现造现弃，不碰用户工作区）。 */
async function workspace({ attempts } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-library-'));
  const subject = path.join(root, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(subject, 'attempts'), { recursive: true });

  await fs.writeFile(path.join(subject, 'subject.yaml'), [
    'name: 线性代数',
    'slug: algebra',
    'goal: 能独立做题',
    'created_at: "2026-12-01"',
    'updated_at: "2026-12-20"',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), [
    'nodes:',
    '  - id: n1',
    '    title: 矩阵乘法',
    '    status: 未开始',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(subject, 'progress.yaml'), 'nodes: {}\n');
  await fs.writeFile(path.join(subject, 'lessons', '0001-n1.md'), [
    '---',
    'title: 矩阵乘法',
    '---',
    '',
    '# 矩阵乘法',
    '',
    '::: quiz 理解 锚点：矩阵乘法',
    ':::',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(subject, 'lessons', '0001-n1.quiz.json'), JSON.stringify({
    矩阵乘法: [
      { type: 'choice', stem: '2×3 与 3×2 相乘得到几行几列？', options: ['2×2', '3×3'], answer: 0 },
      { type: 'choice', stem: '矩阵乘法满足交换律吗？', options: ['满足', '不满足'], answer: 1 },
    ],
  }, null, 2));

  if (attempts !== undefined) {
    await fs.writeFile(path.join(subject, 'attempts', '0001-n1.json'), JSON.stringify({
      节点: 'n1',
      课件: '0001-n1.md',
      最后写入: '2026-12-20T10:00:00.000Z',
      题: attempts,
    }, null, 2));
  }
  return root;
}

/** 一条作答记录（只带 coverage 需要的 `上次结果.对`，其余字段照真形状补全）。 */
function answer(right) {
  return {
    id: '',
    作答历史: [{ 时: '2026-12-20T10:00:00.000Z', 选: 0, 对: right }],
    上次结果: { 时: '2026-12-20T10:00:00.000Z', 选: 0, 对: right },
  };
}

function nodeOf(payload) {
  assert.equal(payload.subjects.length, 1, '这门科目应该读得出来');
  return payload.subjects[0].nodes[0];
}

test('没有作答文件：coverage 全 0，present 为 false，不抛', async () => {
  const payload = buildLibrary({ workspace: await workspace() });
  const node = nodeOf(payload);
  assert.equal(node.attempts.present, false);
  assert.deepEqual(node.attempts.coverage, {
    total: 2, answered: 0, right: 0, independent_right: 0, complete: false, every_anchor_right: false,
    anchors: [{ key: '矩阵乘法', total: 2, answered: 0, right: 0, independent_right: 0 }],
  });
});

test('答了一道对题：coverage 跟着 attempts 走，complete 仍为 false', async () => {
  const payload = buildLibrary({
    workspace: await workspace({ attempts: { '矩阵乘法#0': answer(true) } }),
  });
  const node = nodeOf(payload);
  assert.equal(node.attempts.present, true);
  assert.equal(node.attempts.coverage.total, 2);
  assert.equal(node.attempts.coverage.answered, 1);
  assert.equal(node.attempts.coverage.right, 1);
  assert.equal(node.attempts.coverage.complete, false);
});

test('题全答过：complete 为 true；答对过的锚点撑起 every_anchor_right', async () => {
  const payload = buildLibrary({
    workspace: await workspace({
      attempts: { '矩阵乘法#0': answer(true), '矩阵乘法#1': answer(false) },
    }),
  });
  const coverage = nodeOf(payload).attempts.coverage;
  assert.equal(coverage.answered, 2);
  assert.equal(coverage.right, 1);
  assert.equal(coverage.complete, true);
  assert.equal(coverage.every_anchor_right, true, '#0 答对过，就算这个锚点答对过');
});

test('作答文件坏成非 JSON：当没作答过，coverage 全 0，payload 照常产出', async () => {
  const root = await workspace();
  await fs.writeFile(path.join(root, '.learning', 'subjects', 'algebra', 'attempts', '0001-n1.json'), '{oops');
  const node = nodeOf(buildLibrary({ workspace: root }));
  assert.equal(node.attempts.present, false);
  assert.equal(node.attempts.coverage.total, 2);
  assert.equal(node.attempts.coverage.answered, 0);
});

test('coverage 是派生读数：读一遍不写任何文件，进度文件字节不变', async () => {
  const root = await workspace({ attempts: { '矩阵乘法#0': answer(true) } });
  const progress = path.join(root, '.learning', 'subjects', 'algebra', 'progress.yaml');
  const before = await fs.readFile(progress, 'utf8');
  buildLibrary({ workspace: root });
  buildLibrary({ workspace: root });
  assert.equal(await fs.readFile(progress, 'utf8'), before);
});
