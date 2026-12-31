/* 端到端走查：用真实文件跑一遍「课程 → 学习 → 练习 → 掌握 → 结算」。
   ────────────────────────────────────────────────────────────────────────────────
   这一份不测 AI 生成（模型不在 Node 里），只测**课程文件已经在磁盘上之后**，
   插件自己的每一环能不能把同一份事实读对：

     ① 建课产物 → ② 阅读留痕（L1）→ ③ 带提示作答（不算独立）→ ④ 无提示答对（L3）
     → ⑤ 答错进入错题本（带类型）→ ⑥ 结算给出时长与新接触 → ⑦ 今日到期含记忆卡

   用一条真实课程：Python 零基础到机械数据分析（第 1 节 for 循环 + 传感器数据）。 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

import { LoopStore } from '../../lib/loop/store.ts';

const SUBJECT = 'python-mech';
const LESSON = `---
title: 3.2 for 循环与传感器数据
goal: 用 for 循环统计超过警戒温度的数据
---

## 本节要解决的问题

传感器记录了 1000 个温度数据，如何找出超过警戒温度的那些？

::: quiz 一级 锚点：for 循环按顺序逐个处理可迭代对象
:::
`;

const POOL = {
  'for 循环按顺序逐个处理可迭代对象': [
    { kind: '客观题', q: 'for x in temps: 这行代码对 temps 做了什么？', opts: ['修改 temps', '逐个取出元素依次执行循环体', '只取第一个元素', '把 temps 排序'], ans: 1, why: 'for 每次取出一个元素，循环体对每个元素各执行一次。', 提示: ['先想想 for 后面那个名字代表什么', '它每次只拿到一个元素'], 卡片: true },
    { kind: '客观题', q: '统计超温次数，计数器应该在循环体内还是循环外自增？', opts: ['循环体内', '循环体外', '两处都行', '不需要计数器'], ans: 0, why: '每命中一个超温数据就要加一，所以自增写在循环体里。' },
    { kind: '客观题', q: '想找出温度列表里的最大值，用哪个内置函数最直接？', opts: ['sum()', 'max()', 'len()', 'sorted()'], ans: 1, why: 'max() 直接返回最大值，不需要自己遍历比较。' },
  ],
};

async function buildCourse() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ds-walkthrough-'));
  const dir = path.join(root, '.learning', 'subjects', SUBJECT);
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(dir, 'subject.yaml'), 'name: Python 机械数据分析\ngoal: 能独立处理机械振动与温度数据\n');
  await fs.writeFile(path.join(dir, 'curriculum.yaml'), [
    'nodes:',
    '  - id: py.basics',
    '    title: 变量与类型',
    '    kind: 概念',
    '    objective: 能说清数字、字符串、列表的区别',
    '    prerequisites: []',
    '    status: 已学完',
    '  - id: py.loop',
    '    title: for 循环与传感器数据',
    '    kind: 实操',
    '    objective: 用 for 循环统计超温次数',
    '    prerequisites: [py.basics]',
    '    status: 已学完',
    '  - id: py.func',
    '    title: 函数',
    '    kind: 概念',
    '    objective: 把统计逻辑封装成函数',
    '    prerequisites: [py.loop]',
    '    status: 未开始',
    '  - id: py.project',
    '    title: 阶段项目：温度异常报告',
    '    kind: 实验',
    '    objective: 交出一份可运行的异常统计脚本',
    '    prerequisites: [py.func]',
    '    status: 未开始',
    'edges:',
    '  - from: py.basics',
    '    to: py.loop',
    '    reason: 循环要操作列表',
    '  - from: py.loop',
    '    to: py.func',
    '    reason: 先会用再封装',
    '  - from: py.func',
    '    to: py.project',
    '    reason: 项目要用函数组织',
  ].join('\n'));
  await fs.writeFile(path.join(dir, 'progress.yaml'), 'updated_at: 2026-12-21T00:00:00.000Z\n');
  await fs.writeFile(path.join(dir, 'lessons', '0001-py.loop.md'), LESSON);
  await fs.writeFile(path.join(dir, 'lessons', '0001-py.loop.quiz.json'), JSON.stringify(POOL, null, 2));
  return { root, dir, store: new LoopStore({ workspace: root, id: randomUUID }) };
}

test('端到端：一门零基础课程从建好文件到结算，每一环读到的都是同一份事实', async () => {
  const { store } = await buildCourse();

  // ① 建课产物被读成 4 个节点、3 道题，其中 1 道记忆卡
  const snap = await store.snapshot();
  assert.equal(snap.originals.length, 3);
  assert.equal(snap.originals.filter(o => o.card).length, 1);
  assert.ok(snap.originals.every(o => o.hints.length >= (o.card ? 2 : 0)));

  // ② 读过一节 → 该节点 L1（有进度、有阅读，但没有作答证据）
  await store.lessonRead({ subjectSlug: SUBJECT, nodeId: 'py.func', activeMs: 45000 });
  let report = await store.mastery(SUBJECT);
  let nodes = report.subjects[0].nodes;
  assert.deepEqual({ level: nodes.find(n => n.nodeId === 'py.func').level, reason: nodes.find(n => n.nodeId === 'py.func').reason }, { level: 1, reason: 'read-only' });

  // ③ 用提示答对 → 判对，但只能到 L2，且按「犹豫」档排回访
  const card = snap.originals.find(o => o.card);
  const withHint = await store.answer({ operationId: randomUUID(), itemId: card.id, itemVersion: card.fingerprint, choice: card.correctIndex, confidence: 'sure', usedHint: true, sessionId: 'walk-1' });
  assert.equal(withHint.correct, true);
  assert.equal(withHint.grade, 'hard');
  report = await store.mastery(SUBJECT);
  nodes = report.subjects[0].nodes;
  assert.equal(nodes.find(n => n.nodeId === 'py.loop').level, 2, '用了提示不能算独立应用');

  // ④ 无提示答对第二题 → L3
  const plain = snap.originals.find(o => !o.card);
  await store.answer({ operationId: randomUUID(), itemId: plain.id, itemVersion: plain.fingerprint, choice: plain.correctIndex, confidence: 'sure', sessionId: 'walk-1' });
  report = await store.mastery(SUBJECT);
  nodes = report.subjects[0].nodes;
  const loop = nodes.find(n => n.nodeId === 'py.loop');
  assert.equal(loop.level, 3, '无提示答对、正确率过半 → 独立应用');
  assert.equal(loop.independent, 1, '只有第二题算独立；用了提示的第一题不算');

  // ⑤ 结算：同一次学习留下的证据能算出新接触节点与独立掌握
  const summary = await store.sessionSummary({});
  assert.ok(summary.events >= 3, '阅读 + 两次作答');
  assert.equal(summary.newNodes >= 1, true);
  assert.equal(summary.mastered.length, 1);
  assert.equal(summary.mastered[0].nodeId, 'py.loop');
  assert.ok(summary.next && summary.next.nodeId === 'py.func', '下一节应是还没开始的函数');

  // ⑥ 今日计划与到期记忆卡：刚答对的两题都排到几天后，今天没有到期卡
  const overview = await store.overview('Asia/Shanghai');
  assert.equal(overview.todayPlan.segments.length > 0, true, '有下一节就该有计划');
  assert.equal(overview.today.dueCards, 0);
  assert.equal(overview.mastery.find(m => m.slug === SUBJECT).counts.L3, 1);

  // ⑦ 答错第三题 → 错题本给出类型与题干（这一题还没排过回访，可以立刻作答）
  const third = snap.originals.find(o => o.id !== card.id && o.id !== plain.id);
  const wrong = await store.answer({ operationId: randomUUID(), itemId: third.id, itemVersion: third.fingerprint, choice: (third.correctIndex + 1) % third.options.length, confidence: 'sure', sessionId: 'walk-2' });
  assert.equal(wrong.correct, false);
  const book = await store.mistakes();
  assert.ok(book.total >= 1, '答错的题必须出现在错题本');
  const group = book.groups[0];
  assert.equal(group.nodeId, 'py.loop');
  assert.equal(group.kind, 'unknown');
  assert.ok(group.lastQuestion.includes('最大值'));
});
