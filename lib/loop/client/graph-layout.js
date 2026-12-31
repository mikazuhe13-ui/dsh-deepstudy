/**
 * 学习助手 · 知识图谱的纯计算半：布局与风险聚合。不碰 React、DOM、fetch——
 * 同一份函数既被客户端 bundle 拼进去，也被 scripts/tests/loop-client-graph.test.mjs 直接加载单测。
 * 坐标是「卡片左上角」；卡片宽高由调用方（courses.js 的 CSS）与这里的默认值保持一致。
 */

const CARD_W = 216;
const CARD_H = 56;
const GAP_X = 76;
const GAP_Y = 14;
const PAD = 6;

function nodeKeyOf(node, index) {
  return String(node && (node.id || node.key || node.slug || node.number) || 'node-' + index);
}

function prereqIds(node) {
  return Array.isArray(node && node.prerequisites) ? node.prerequisites.filter(id => typeof id === 'string' && id) : [];
}

/**
 * 依赖分层（与 lib/library.ts levelsOf 同一口径：层号 = 到根的最长路径，意外成环按 0 切断）。
 * 返回 { keys, byId, level, columns, positions, edges, width, height }。
 * columns[level] 是该层节点 key 的稳定顺序（保持大纲原有次序）。
 */
function loopGraphLayout(nodes, viewport) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map();
  list.forEach((node, i) => { byId.set(nodeKeyOf(node, i), node); });
  const memo = new Map();
  const depth = (key, seen) => {
    if (memo.has(key)) return memo.get(key);
    if (seen.has(key)) return 0;
    const node = byId.get(key);
    if (!node) return 0;
    const prereqs = prereqIds(node).filter(id => byId.has(id) && id !== key);
    let value = 0;
    if (prereqs.length) {
      const next = new Set(seen); next.add(key);
      value = 1 + Math.max(...prereqs.map(id => depth(id, next)));
    }
    memo.set(key, value);
    return value;
  };
  const level = new Map();
  const columns = [];
  for (const key of byId.keys()) {
    const lv = depth(key, new Set());
    level.set(key, lv);
    (columns[lv] || (columns[lv] = [])).push(key);
  }
  for (let lv = 0; lv < columns.length; lv++) if (!columns[lv]) columns[lv] = [];
  const positions = new Map();
  const maxRows = columns.reduce((n, col) => Math.max(n, col.length), 0);
  const pad = viewport ? 24 : PAD;
  const size = (count, card, gap) => count ? pad * 2 + count * card + (count - 1) * gap : 0;
  const dimensions = vertical => ({
    width: size(vertical ? maxRows : columns.length, CARD_W, vertical ? 18 : viewport ? 48 : GAP_X),
    height: size(vertical ? columns.length : maxRows, CARD_H, vertical ? 34 : GAP_Y),
  });
  const fit = box => Math.min(viewport.width / box.width, viewport.height / box.height);
  const vertical = viewport && fit(dimensions(true)) > fit(dimensions(false));
  const { width, height } = dimensions(vertical);
  columns.forEach((keys, lv) => {
    keys.forEach((key, row) => {
      const offset = row + (maxRows - keys.length) / 2;
      const x = pad + (vertical ? offset * (CARD_W + 18) : lv * (CARD_W + (viewport ? 48 : GAP_X)));
      const y = pad + (vertical ? lv * (CARD_H + 34) : offset * (CARD_H + GAP_Y));
      positions.set(key, { x, y, w: CARD_W, h: CARD_H, level: lv, row });
    });
  });
  const edges = [];
  for (const [key, node] of byId) {
    for (const prereq of prereqIds(node)) {
      if (!byId.has(prereq) || prereq === key) continue;
      const a = positions.get(prereq); const b = positions.get(key);
      if (!a || !b) continue;
      // 在主轴坐标中布线，跨层依赖绕开中间节点。
      const point = (u, v) => vertical ? `${v} ${u}` : `${u} ${v}`;
      const start = vertical ? a.y + a.h : a.x + a.w, end = vertical ? b.y : b.x;
      const p = vertical ? a.x + a.w / 2 : a.y + a.h / 2, q = vertical ? b.x + b.w / 2 : b.y + b.h / 2;
      const mid = (start + end) / 2;
      let d = `M ${point(start,p)} `;
      if (viewport && b.level > a.level + 1) {
        const span = vertical ? width : height;
        const lane = 6 + a.level % 4 * 4;
        const v = p + q <= span ? lane : span - lane;
        d += `Q ${point(start+16,p)} ${point(start+16,v)} L ${point(end-16,v)} Q ${point(end-16,q)} ${point(end,q)}`;
      } else d += `C ${point(mid,p)}, ${point(mid,q)}, ${point(end,q)}`;
      edges.push({ from: prereq, to: key, d });
    }
  }
  return { keys: [...byId.keys()], byId, level, columns, positions, edges, width, height, card: { w: CARD_W, h: CARD_H } };
}

const LEVEL_RANK = { insufficient: 0, stable: 1, consolidate: 2, high: 3 };

/**
 * 把学习助手概览的 weakSkills（skill.nodeId 对齐课程节点 id，历史数据可能带 node: 前缀）
 * 聚合到每个课程节点上：取最薄弱档（high > consolidate > stable > insufficient），
 * 同档时取更高的风险值 R。返回 Map(nodeKey → { level, R, evidence, skills })。
 */
function loopNodeRisk(nodes, weakSkills) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map();
  const keyOf = new Map();
  list.forEach((node, i) => { const key = nodeKeyOf(node, i); byId.set(key, node); keyOf.set(node, key); });
  const out = new Map();
  const skills = Array.isArray(weakSkills) ? weakSkills : [];
  for (const raw of skills) {
    if (!raw || typeof raw !== 'object') continue;
    const nodeId = String(raw.nodeId ?? '').replace(/^node:/, '');
    const key = byId.has(nodeId) ? nodeId : null;
    if (!key) continue;
    const level = LEVEL_RANK[raw.level] !== undefined ? raw.level : 'insufficient';
    const R = typeof raw.R === 'number' && Number.isFinite(raw.R) ? raw.R : 0;
    const evidence = Math.max(0, Number(raw.evidenceCount) || 0);
    const prev = out.get(key);
    if (!prev) { out.set(key, { level, R, evidence, skills: [raw] }); continue; }
    if (LEVEL_RANK[level] > LEVEL_RANK[prev.level] || (LEVEL_RANK[level] === LEVEL_RANK[prev.level] && R > prev.R)) { prev.level = level; prev.R = R; }
    prev.evidence += evidence;
    prev.skills.push(raw);
  }
  return out;
}

/** 视觉档位：已学节点按回访风险染色；未学节点按大纲状态。返回 tone（CSS 类名后缀）。 */
function loopNodeTone(status, risk) {
  const text = String(status || '');
  if (/已学完|已掌握|完成/.test(text)) {
    const level = risk && risk.level;
    if (level === 'high') return 'risk-high';
    if (level === 'consolidate') return 'risk-consolidate';
    if (level === 'stable') return 'risk-stable';
    if (level === 'insufficient') return 'risk-untested';
    return 'risk-stable';
  }
  if (/学习中|进行/.test(text)) return 'risk-learning';
  return 'risk-new';
}

/* Node 单测用 ESM 具名导入；bundle 由 build-loop-client.mjs 拼接时会剥掉 export 行，
   这些声明进入 factory 的共享作用域，与 runtime.js 的 h/useState 等同名约定一致。 */
export { loopGraphLayout, loopNodeRisk, loopNodeTone, CARD_W, CARD_H, GAP_X, GAP_Y, PAD };
