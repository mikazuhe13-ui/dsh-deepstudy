import test from 'node:test';
import assert from 'node:assert/strict';
import { loopGraphLayout, loopNodeRisk, loopNodeTone, CARD_W } from '../../lib/loop/client/graph-layout.js';

const nodes = [
  { id: 'n1', title: '进程的概念', status: '未开始', prerequisites: [] },
  { id: 'n2', title: '线程', status: '已学完', prerequisites: ['n1'] },
  { id: 'n3', title: '调度', status: '学习中', prerequisites: ['n1', 'n2'] },
  { id: 'n4', title: '孤儿节点', status: '未开始', prerequisites: [] },
];

test('layout: 按最长路径分层，列=层、行保持大纲次序，边只连存在的前置', () => {
  const g = loopGraphLayout(nodes);
  assert.deepEqual(g.columns.map(c => c.join('|')), ['n1|n4', 'n2', 'n3']);
  assert.equal(g.level.get('n3'), 2);
  assert.equal(g.positions.get('n1').x, g.positions.get('n4').x);
  assert.ok(g.positions.get('n3').x > g.positions.get('n2').x);
  assert.equal(g.edges.length, 3);
  const e = g.edges.find(e => e.from === 'n2' && e.to === 'n3');
  assert.ok(e.d.startsWith('M ') && e.d.includes('C '));
  assert.equal(g.width, 3 * CARD_W + 2 * 76 + 12);
  assert.equal(g.height, 2 * 56 + 14 + 12);
});

test('layout: 根据容器宽高切换布局，分支居中，跨层连线绕开节点', () => {
  const wide = loopGraphLayout(nodes, { width: 1400, height: 250 });
  const tall = loopGraphLayout(nodes, { width: 320, height: 700 });
  assert.ok(wide.positions.get('n2').x > wide.positions.get('n1').x);
  assert.ok(tall.positions.get('n2').y > tall.positions.get('n1').y);
  assert.equal(tall.positions.get('n2').x + CARD_W / 2, tall.width / 2);
  assert.match(tall.edges.find(e => e.from === 'n1' && e.to === 'n3').d, /Q .* L .* Q /);
});

test('layout: 空大纲与自环/缺失前置不崩溃', () => {
  assert.equal(loopGraphLayout([]).width, 0);
  assert.equal(loopGraphLayout(null).keys.length, 0);
  const g = loopGraphLayout([{ id: 'a', prerequisites: ['a', 'ghost'] }]);
  assert.deepEqual(g.columns[0], ['a']);
  assert.equal(g.edges.length, 0);
});

test('layout: 意外成环按最深一侧切断，不无限递归', () => {
  const g = loopGraphLayout([
    { id: 'a', prerequisites: ['b'] },
    { id: 'b', prerequisites: ['a'] },
  ]);
  assert.equal(typeof g.level.get('a'), 'number');
  assert.equal(typeof g.level.get('b'), 'number');
  assert.ok(g.columns.flat().sort().join() === 'a,b');
  assert.ok(g.edges.length === 2);
});

test('risk: weakSkills 按 nodeId 聚合，取最薄弱档，node: 前缀与未知节点安全', () => {
  const weak = [
    { skillId: 's1', nodeId: 'n2', level: 'consolidate', R: 0.5, evidenceCount: 3 },
    { skillId: 's2', nodeId: 'node:n2', level: 'high', R: 0.7, evidenceCount: 2 },
    { skillId: 's3', nodeId: 'nope', level: 'high', R: 0.9, evidenceCount: 9 },
  ];
  const r = loopNodeRisk(nodes, weak);
  assert.equal(r.size, 1);
  assert.equal(r.get('n2').level, 'high');
  assert.equal(r.get('n2').R, 0.7);
  assert.equal(r.get('n2').evidence, 5);
  assert.equal(r.get('n2').skills.length, 2);
  assert.equal(loopNodeRisk(nodes, null).size, 0);
  assert.equal(loopNodeRisk(null, weak).size, 0);
});

test('risk: 同档取更高 R；empty weakSkills 得空图', () => {
  const r = loopNodeRisk([{ id: 'n1', prerequisites: [] }], [
    { nodeId: 'n1', level: 'consolidate', R: 0.4, evidenceCount: 1 },
    { nodeId: 'n1', level: 'consolidate', R: 0.6, evidenceCount: 1 },
  ]);
  assert.equal(r.get('n1').R, 0.6);
});

test('tone: 已学节点按风险染色，未学节点按大纲状态', () => {
  assert.equal(loopNodeTone('已学完', { level: 'high' }), 'risk-high');
  assert.equal(loopNodeTone('已学完', { level: 'consolidate' }), 'risk-consolidate');
  assert.equal(loopNodeTone('已学完', { level: 'stable' }), 'risk-stable');
  assert.equal(loopNodeTone('已学完', { level: 'insufficient' }), 'risk-untested');
  assert.equal(loopNodeTone('已学完', null), 'risk-stable');
  assert.equal(loopNodeTone('学习中'), 'risk-learning');
  assert.equal(loopNodeTone('未开始'), 'risk-new');
});
