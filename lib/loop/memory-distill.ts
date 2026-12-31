/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · 从本次学习会话提炼「积累」

   「积累」是只对跨科目成立的做法与事实，写一条的成本不该是「回忆整场会话再组织语言」。
   这里把最近一次会话的事件记录（复习作答、提示使用、复述评级、阅读留痕）数成事实，
   拼出几条候选，交给用户在记忆页里改完再写。

   只做**数事实**，不做推断：候选里出现的次数、评级、题干都来自 events.ndjson；
   事件里没有的信号一律不编。候选默认带「键: 一句话」的形状，键是索引（要读哪条 grep 键）。

   「本次会话」的口径：
   - 事件里带 sessionId 时，取最新一个 sessionId 的全部事件（客户端一次练习/复述就是一个 session）；
   - 老事件没有 sessionId 时，退化成「从最新一条往前、间隔不超过 90 分钟」的那一簇。
   这个口径写死在这里，界面不猜。
   ───────────────────────────────────────────────────────────────────────── */

import { storeForWorkspace } from './store.ts';

export interface MemoryCandidate {
  /** 积累的键（索引）：提示依赖 / 易错点 / 复习节奏 / 判断习惯 / 学习路线。 */
  key: string;
  /** 一句话，能泛化到别的课。 */
  content: string;
  /** 这条候选依据的事实（次数、评级、错题题干）。 */
  evidence: string;
}

export interface SessionDistill {
  sessionId: string;
  from: string;
  to: string;
  minutes: number;
  events: number;
  nodes: string[];
  candidates: MemoryCandidate[];
  /** 答错后 10 分钟内的立即重做：留事件，但不算独立证据，界面上照实说忽略了几次。 */
  ignoredRetries: number;
  /** 会话事件超过上限被截断：界面要提示「只看了最近 N 条」。 */
  truncated: boolean;
}

const SESSION_GAP_MS = 90 * 60_000;
const MAX_EVENTS = 200;
const MAX_CANDIDATES = 6;
const RECALL_AGAIN = 'again';
const RECALL_HARD = 'hard';
/** 只认这三种学习行为；别的系统事件既不进会话边界，也不进统计。 */
const LEARNING_TYPES = new Set(['review.answer', 'recall.submit', 'lesson.read']);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function clip(value: string, length: number): string {
  const body = value.replace(/\s+/g, ' ').trim();
  return body.length > length ? `${body.slice(0, length)}…` : body;
}

interface NodeFacts {
  title: string;
  /** 错误次数（不含立即重做）。 */
  wrong: number;
  /** 不同的错题条目：道数。 */
  wrongItems: Set<string>;
  hints: number;
  hintCorrect: number;
  retryCorrect: number;
  unsure: number;
  reads: number;
  recalls: string[];
  /** 最近一次错误：按事件时间取最新，不是「第一个赋值的」。 */
  lastWrong: { question: string; at: number } | null;
  lastIndependentCorrectAt: number | null;
}

function eventNode(event: any): { id: string; slug: string; title: string } {
  const skill = event && typeof event.skill === 'object' && event.skill ? event.skill : null;
  const subject = skill && typeof skill.subject === 'object' && skill.subject ? skill.subject : null;
  return {
    id: text(skill && skill.nodeId) || text(event && event.nodeId),
    slug: text(subject && subject.slug) || text(event && event.subjectSlug),
    title: text(skill && skill.nodeTitle) || text(event && event.nodeTitle),
  };
}

export interface PickedSession {
  events: any[];
  sessionId: string;
  ignoredRetries: number;
  truncated: boolean;
}

/** 取本次会话的事件：优先最新 sessionId，没有就按 90 分钟间隔聚簇。 */
export function pickSessionEvents(events: any[]): PickedSession {
  const sorted = events
    .filter(event => event && typeof event.type === 'string' && LEARNING_TYPES.has(event.type) && Number.isFinite(Date.parse(String(event.at))))
    .sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)));
  if (!sorted.length) return { events: [], sessionId: '', ignoredRetries: 0, truncated: false };
  const sessionId = text(sorted[sorted.length - 1].sessionId);
  let picked: any[];
  if (sessionId) {
    picked = sorted.filter(event => text(event.sessionId) === sessionId);
  } else {
    // 老事件没有 sessionId（也读不到「明确边界」）：只能按时间聚簇。遇到带 sessionId 的事件视作边界。
    picked = [sorted[sorted.length - 1]];
    for (let index = sorted.length - 2; index >= 0; index -= 1) {
      const gap = Date.parse(String(sorted[index + 1].at)) - Date.parse(String(sorted[index].at));
      if (gap > SESSION_GAP_MS || text(sorted[index].sessionId)) break;
      picked.unshift(sorted[index]);
    }
  }
  const ignoredRetries = picked.filter(event => event.type === 'review.answer' && event.retry === true).length;
  const truncated = picked.length > MAX_EVENTS;
  return { events: truncated ? picked.slice(-MAX_EVENTS) : picked, sessionId, ignoredRetries, truncated };
}

/** 读最近一次会话（或指定 sessionId），数出事实并拼候选；没有事件时回空对象，不抛。 */
export async function distillSession(workspace: string, options: { sessionId?: string } = {}): Promise<SessionDistill> {
  const snapshot = await storeForWorkspace(workspace).snapshot();
  const events: any[] = Array.isArray((snapshot as any).events) ? (snapshot as any).events : [];
  const wanted = text(options.sessionId);
  let picked: any[] = [];
  let sessionId = '';
  let ignoredRetries = 0;
  let truncated = false;
  if (wanted) {
    picked = events
      .filter(event => event && typeof event.type === 'string' && LEARNING_TYPES.has(event.type)
        && Number.isFinite(Date.parse(String(event.at))) && text(event.sessionId) === wanted)
      .sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)));
    sessionId = wanted;
    ignoredRetries = picked.filter(event => event.type === 'review.answer' && event.retry === true).length;
    truncated = picked.length > MAX_EVENTS;
    if (truncated) picked = picked.slice(-MAX_EVENTS);
  } else {
    const chosen = pickSessionEvents(events);
    picked = chosen.events;
    sessionId = chosen.sessionId;
    ignoredRetries = chosen.ignoredRetries;
    truncated = chosen.truncated;
  }
  if (!picked.length) {
    return {
      sessionId, from: '', to: '', minutes: 0, events: 0, nodes: [], candidates: [],
      ignoredRetries, truncated,
    };
  }
  const first = Date.parse(String(picked[0].at));
  const last = Date.parse(String(picked[picked.length - 1].at));
  const nodes = new Map<string, NodeFacts>();
  for (const event of picked) {
    const info = eventNode(event);
    if (!info.id) continue;
    const key = `${info.slug}::${info.id}`;
    const row = nodes.get(key) || {
      title: info.title || info.id, wrong: 0, wrongItems: new Set<string>(), hints: 0, hintCorrect: 0,
      retryCorrect: 0, unsure: 0, reads: 0, recalls: [], lastWrong: null, lastIndependentCorrectAt: null,
    };
    if (event.type === 'review.answer') {
      const at = Date.parse(String(event.at));
      if (event.retry) {
        if (event.correct) row.retryCorrect += 1;
      } else if (event.correct) {
        if (event.usedHint) row.hintCorrect += 1;
        else row.lastIndependentCorrectAt = Number.isFinite(at) ? Math.max(row.lastIndependentCorrectAt ?? at, at) : row.lastIndependentCorrectAt;
      } else {
        row.wrong += 1;
        if (event.itemId) row.wrongItems.add(String(event.itemId));
        // 最近一次错误按时间取：最早那道不能顶掉最新那道。
        if (!row.lastWrong || (Number.isFinite(at) && at >= row.lastWrong.at)) {
          row.lastWrong = { question: text(event.question), at: Number.isFinite(at) ? at : 0 };
        }
      }
      if (event.usedHint) row.hints += 1;
      if (event.correct && !event.usedHint && event.confidence === 'unsure') row.unsure += 1;
    } else if (event.type === 'recall.submit') {
      row.recalls.push(text(event.grade));
    } else if (event.type === 'lesson.read') {
      row.reads += 1;
    }
    nodes.set(key, row);
  }
  const rows = [...nodes.values()];
  const candidates: MemoryCandidate[] = [];
  for (const row of rows) {
    if (row.hints > 0) {
      candidates.push({
        key: '提示依赖',
        content: `做「${row.title}」这类题时用了 ${row.hints} 次提示：下次先独立写完整思路，再对照提示补差。`,
        evidence: `本次「${row.title}」${row.hints} 次作答用了提示，其中提示后答对 ${row.hintCorrect} 次`,
      });
    }
  }
  for (const row of rows) {
    if (row.wrong > 0 && candidates.length < MAX_CANDIDATES) {
      const lastQuestion = row.lastWrong && row.lastWrong.question ? row.lastWrong.question : '';
      const corrected = row.lastWrong !== null && row.lastIndependentCorrectAt !== null && row.lastIndependentCorrectAt >= row.lastWrong.at;
      candidates.push({
        key: '易错点',
        content: `「${row.title}」这次错了 ${row.wrong} 次、涉及 ${row.wrongItems.size} 道题：先把题干条件与边界抄一遍再动笔${lastQuestion ? `（最近错的是「${clip(lastQuestion, 36)}」）` : ''}。`,
        evidence: `本次错误 ${row.wrong} 次 / ${row.wrongItems.size} 道题${row.retryCorrect ? `；立即重试答对 ${row.retryCorrect} 次，不计独立正确` : ''}${corrected ? '；此后已独立答对' : ''}`,
      });
    }
  }
  for (const row of rows) {
    if (candidates.length >= MAX_CANDIDATES) break;
    const again = row.recalls.includes(RECALL_AGAIN);
    const hard = !again && row.recalls.includes(RECALL_HARD);
    if (again || hard) {
      candidates.push({
        key: '复习节奏',
        content: `「${row.title}」复述时${again ? '想不起来' : '讲得磕绊'}：下次先合上书用自己的话讲一遍，再回原文对照。`,
        evidence: `本次复述评级：${again ? '想不起来' : '讲得磕绊'}`,
      });
    }
  }
  for (const row of rows) {
    if (candidates.length >= MAX_CANDIDATES) break;
    if (row.unsure > 0) {
      candidates.push({
        key: '判断习惯',
        content: `「${row.title}」有 ${row.unsure} 题答对了但当时没把握：把犹豫的那个点写下来再确认。`,
        evidence: `本次有 ${row.unsure} 题答对但选了「有点犹豫」`,
      });
    }
  }
  for (const row of rows) {
    if (candidates.length >= MAX_CANDIDATES) break;
    if (row.reads > 0 && row.wrong === 0 && row.hints === 0 && row.unsure === 0 && !row.recalls.length) {
      candidates.push({
        key: '学习路线',
        content: `这次从「${row.title}」开始读：先读原文再做这一节的题，比直接做题顺。`,
        evidence: `本次读了「${row.title}」，没有出错记录`,
      });
    }
  }
  return {
    sessionId: sessionId || text(picked[picked.length - 1].sessionId),
    from: new Date(first).toISOString(),
    to: new Date(last).toISOString(),
    minutes: Math.max(1, Math.min(120, Math.round((last - first) / 60_000))),
    events: picked.length,
    nodes: rows.map(row => row.title).slice(0, 8),
    candidates: candidates.slice(0, MAX_CANDIDATES),
    ignoredRetries,
    truncated,
  };
}

export interface LearningSession {
  sessionId: string;
  from: string;
  to: string;
  events: number;
  nodes: string[];
}

/** 最近的学习会话清单（按 sessionId 分组、时间倒序），供「选择历史会话」用；没有 sessionId 的事件不进列表。 */
export async function listLearningSessions(workspace: string, limit = 10): Promise<LearningSession[]> {
  const snapshot = await storeForWorkspace(workspace).snapshot();
  const events: any[] = Array.isArray((snapshot as any).events) ? (snapshot as any).events : [];
  const groups = new Map<string, any[]>();
  for (const event of events) {
    if (!event || typeof event.type !== 'string' || !LEARNING_TYPES.has(event.type)) continue;
    if (!Number.isFinite(Date.parse(String(event.at)))) continue;
    const sessionId = text(event.sessionId);
    if (!sessionId) continue;
    const list = groups.get(sessionId) || [];
    list.push(event);
    groups.set(sessionId, list);
  }
  return [...groups.entries()]
    .map(([sessionId, list]) => {
      const sorted = list.slice().sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)));
      const nodes: string[] = [];
      for (const event of sorted) {
        const title = eventNode(event).title;
        if (title && !nodes.includes(title)) nodes.push(title);
      }
      return {
        sessionId,
        from: new Date(Date.parse(String(sorted[0].at))).toISOString(),
        to: new Date(Date.parse(String(sorted[sorted.length - 1].at))).toISOString(),
        events: sorted.length,
        nodes: nodes.slice(0, 8),
      };
    })
    .sort((a, b) => Date.parse(b.to) - Date.parse(a.to))
    .slice(0, limit);
}
