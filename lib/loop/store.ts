import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { parseYaml } from '../yaml.ts';
import { toTier } from '../core/rules.ts';
import { planLessonCheck, type LessonPoint } from '../core/lesson-checkpoint.ts';
import { activity, ANGLES, ANGLE_LABEL, dayKey, FLAG_REASONS, forecast, INITIAL_STATE, interleaveBySkill, MAX_PRACTICE_ITEMS, practiceComplete, validPracticeOptions, questionHints, RECALL_GRADES, RECALL_GRADE_LABEL, recallSchedule, replay, replayFsrs, resolveZone, risk, schedule, validatePractice } from './domain.ts';
import { fromSm2, reviewFsrs } from './fsrs.ts';
import type { Confidence, Evidence, FlagReason, Grade, RecallGrade, ReviewState, VariantDraft } from './domain.ts';
import { chooseNextAction, dailyAnalytics, pickNextNode } from './cockpit.ts';
import { buildTodayPlan, classifyError, masteryCounts, masteryLevel, transferVerdict } from './mastery.ts';
import { applyProfilePatch, emptyProfile, parseProfile, profileView } from './profile.ts';
import type { LearnerProfile, LearnerProfileView, TrapSource } from './profile.ts';
import { studyDataDir } from '../workspace.ts';

export class LoopError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const stable = (v: unknown): string => JSON.stringify(v, Object.keys(v && typeof v === 'object' && !Array.isArray(v) ? v as object : {}).sort());
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const safeId = (v: unknown, re = /^[A-Za-z0-9_.:-]{2,160}$/) => typeof v === 'string' && re.test(v);
const opId = (v: unknown) => { if (!safeId(v, /^[A-Za-z0-9_.-]{8,100}$/)) throw new LoopError(400, 'invalid-operation', 'operationId 必须是 8–100 位字母、数字、下划线、点或连字符'); return v as string; };
const readJson = (s: string) => JSON.parse(s);
const LEARNED = new Set(['已学完', '学习中', 'learning', 'done', 'completed', 'in-progress']);
/** 答错后允许立即重做的窗口：超过这段时间就回到正常回访节奏，不再接受「重做」。 */
const RETRY_WINDOW_MS = 10 * 60_000;
const quizKeys = (answer: number) => `ABCD`[answer] || '';
/** 复述按「课程 + 节点」记账：一节有正文就能复述，不依赖这一节有没有题库。 */
const recallKey = (subjectSlug: string, nodeId: string) => `recall:${subjectSlug}:${nodeId}`;
interface RecallRecord { subjectSlug: string; nodeId: string; subject: string; nodeTitle: string; at: string; grade: RecallGrade; text: string; state: ReviewState; }
export interface LoopStoreOptions { workspace: string; now?: () => Date; id?: () => string; }
interface SubjectNodeRow { id: string; title: string; kind: string; tier: string; number: string; hasLesson: boolean; prerequisites: string[]; }
interface SubjectInfo { slug: string; title: string; goal?: string; status?: string; updatedAt?: string; rows?: SubjectNodeRow[]; }
interface SubjectRoot { slug: string; dir: string; title: string; goal: string; status: string; updatedAt: string; nodes: Map<string, any>; nodeOrder: Map<string, number>; rows: SubjectNodeRow[]; quizFiles: string[]; }
interface Original { id: string; kind: 'original'; skillId: string; key: string; subject: SubjectInfo; nodeId: string; nodeTitle: string; nodeStatus: string; anchorKey: string; anchorText: string; index: number; question: string; options: string[]; correctIndex: number; explanation: string; /** 分层提示（题库的 `提示` 字段）；不进指纹，改提示不算换题。 */ hints: string[]; /** 闪卡标记（题库的 `卡片: true`）：只是同一道客观题的展示标签。 */ card: boolean; fingerprint: string; }
interface Variant extends VariantDraft { id: string; kind: 'variant'; setId: string; }
interface PracticeSet { version: 1; id: string; skillId: string; skill: Record<string, unknown>; rationale: string; createdAt: string; sourceQuestionIds: string[]; items: Variant[]; }
interface Skill { id: string; subject: SubjectInfo; nodeId: string; nodeTitle: string; anchorKey: string; anchorText: string; originalItemIds: string[]; question: string; explanation: string; }
interface Fact { operationId?: string; opHash?: string; type: string; at?: string; [k: string]: unknown; }
interface EffectiveEvidence extends Evidence { source: 'original' | 'variant'; setId?: string; }
export type LoopItem = Original | Variant;

/**
 * Workspace repository. One LoopStore instance is shared per resolved workspace in one Host.
 * Mutations use one in-process FIFO. Multi-process writers are deliberately not supported.
 */
export class LoopStore {
  readonly workspace: string;
  readonly dir: string;
  private readonly now: () => Date;
  private readonly id: () => string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(options: LoopStoreOptions) {
    this.workspace = path.resolve(options.workspace); this.dir = studyDataDir(this.workspace);
    this.now = options.now || (() => new Date()); this.id = options.id || randomUUID;
  }
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn); this.queue = run.then(() => undefined, () => undefined); return await run;
  }
  private readEventsText(raw: string): { events: Fact[]; warnings: string[]; badLines: number } {
    const events: Fact[] = []; let badLines = 0;
    for (const [i, line] of raw.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try { const v = readJson(line); if (!v || typeof v !== 'object' || typeof v.type !== 'string') throw new Error('shape'); events.push(v); }
      catch { badLines += 1; }
    }
    return { events, warnings: badLines ? [`events.ndjson 有 ${badLines} 行无法读取，已跳过；其余记录照常使用。`] : [], badLines };
  }
  private async append(event: Fact): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, 'events.ndjson');
    let prefix = '';
    try { const old = await fs.readFile(file); if (old.length && old[old.length - 1] !== 10) prefix = '\n'; } catch (e: any) { if (e?.code !== 'ENOENT') throw e; }
    await fs.appendFile(file, prefix + JSON.stringify(event) + '\n', 'utf8');
  }
  private async readModel(): Promise<{
    subjects: SubjectInfo[]; originals: Original[]; skills: Map<string, Skill>; sets: PracticeSet[];
    variants: Map<string, { set: PracticeSet; item: Variant }>; events: Fact[]; warnings: string[];
    flags: Map<string, Fact>; retires: Map<string, Fact>; legacy: Evidence[];
  }> {
    const warnings: string[] = []; let events: Fact[] = [];
    try { const r = this.readEventsText(await fs.readFile(path.join(this.dir, 'events.ndjson'), 'utf8')); events = r.events; warnings.push(...r.warnings); } catch (e: any) { if (e?.code !== 'ENOENT') warnings.push('闭环事件日志暂时无法读取。'); }
    const roots: SubjectRoot[] = [];
    const learning = path.join(this.workspace, '.learning', 'subjects');
    let slugs: string[] = [];
    try { slugs = (await fs.readdir(learning, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch (e: any) { if (e?.code !== 'ENOENT') warnings.push('课程目录暂时无法读取。'); }
    for (const slug of slugs) {
      const dir = path.join(learning, slug); let title = slug; let goal = ''; let status = '';
      const nodes = new Map<string, any>(); const nodeOrder = new Map<string, number>();
      try { const meta: any = parseYaml(await fs.readFile(path.join(dir, 'subject.yaml'), 'utf8')) || {}; title = str(meta.name) || slug; goal = str(meta.goal); status = str(meta.status); } catch { warnings.push(`课程 ${slug} 的 subject.yaml 无法读取，已使用目录名。`); }
      try {
        const c: any = parseYaml(await fs.readFile(path.join(dir, 'curriculum.yaml'), 'utf8')) || {};
        (Array.isArray(c.nodes) ? c.nodes : []).forEach((n: any, i: number) => { if (n && typeof n.id === 'string') { nodes.set(n.id, n); nodeOrder.set(n.id, i); } });
      } catch { warnings.push(`课程 ${title} 的大纲无法读取，相关原题暂不可用。`); }
      let progressNodes: Record<string, any> = {}; let updatedAt = '';
      try {
        const raw: any = parseYaml(await fs.readFile(path.join(dir, 'progress.yaml'), 'utf8'));
        if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) {
          warnings.push(`${title} 的学习进度格式无法识别，已按大纲初始状态显示。`);
        } else if (raw && raw.nodes !== undefined && raw.nodes !== null && (typeof raw.nodes !== 'object' || Array.isArray(raw.nodes))) {
          warnings.push(`${title} 的学习进度格式无法识别，已按大纲初始状态显示。`);
        }
        progressNodes = raw && typeof raw === 'object' && raw.nodes && typeof raw.nodes === 'object' && !Array.isArray(raw.nodes) ? raw.nodes : {};
        updatedAt = str(raw && raw.updated_at);
      } catch (e: any) {
        if (e?.code !== 'ENOENT') warnings.push(`${title} 的学习进度无法读取，已按大纲初始状态显示。`);
      }
      let files: string[] = [];
      try { files = (await fs.readdir(path.join(dir, 'lessons'))).sort(); } catch { /* 没建课件目录时仍有大纲与进度 */ }
      const quizFiles = files.filter(f => /\.quiz\.(json|ya?ml)$/i.test(f));
      // 与 library.findLesson 同一口径：任意以 `<anything>-<nodeId>.md` 结尾的课件都认；精确 `<nodeId>.md` 不算。
      const mdFiles = files.filter(f => f.endsWith('.md') && !/\.quiz\./.test(f));
      const rows: SubjectNodeRow[] = [];
      for (const [id, index] of [...nodeOrder.entries()].sort((a, b) => a[1] - b[1])) {
        const raw = nodes.get(id) || {};
        const run = progressNodes[id] && typeof progressNodes[id] === 'object' ? progressNodes[id] : {};
        const effectiveStatus = toTier(str(run.status) || str(raw.status) || '未开始');
        const mdFile = mdFiles.find(f => f.slice(0, -3).endsWith('-' + id));
        const numberMatch = mdFile ? /^(\d+)/.exec(mdFile.slice(0, -3)) : null;
        rows.push({
          id, title: str(raw.title) || id, kind: str(raw.kind) || '概念', tier: effectiveStatus,
          number: numberMatch ? numberMatch[1] : '', hasLesson: Boolean(mdFile),
          prerequisites: Array.isArray(raw.prerequisites) ? raw.prerequisites.filter((p: any) => typeof p === 'string') : [],
        });
      }
      roots.push({ slug, dir, title, goal, status, updatedAt, nodes, nodeOrder, rows, quizFiles });
    }
    const originals: Original[] = []; const skills = new Map<string, Skill>(); const legacy: Evidence[] = [];
    for (const r of roots) {
      const subject = { slug: r.slug, title: r.title }; const lessons = path.join(r.dir, 'lessons');
      for (const f of r.quizFiles) {
        const nodeId = f.replace(/^\d+-/, '').replace(/\.quiz\.(json|ya?ml)$/i, ''); const node = r.nodes?.get(nodeId) || {}; const nodeTitle = str(node.title) || nodeId;
        const status = r.rows.find(row => row.id === nodeId)?.tier || toTier(str(node.status));
        let quiz: any;
        try { const raw = await fs.readFile(path.join(lessons, f), 'utf8'); quiz = /\.json$/i.test(f) ? readJson(raw) : parseYaml(raw); } catch { warnings.push(`${r.title} · ${nodeTitle} 的题库无法读取，已跳过。`); continue; }
        let offset = 0;
        for (const [anchorKey, pool] of Object.entries<any>(quiz || {})) {
          if (!Array.isArray(pool)) continue;
          let anchorText = anchorKey;
          pool.forEach((q: any, qi: number) => {
            if (!q || typeof q.q !== 'string' || !Array.isArray(q.opts) || q.opts.length < 2 || !Number.isInteger(q.ans) || q.ans < 0 || q.ans >= q.opts.length) { if (!q || q.kind === '客观题' || !q.kind) warnings.push(`${r.title} · ${nodeTitle} 有无法识别的客观题，已跳过。`); return; }
            if (q.kind && q.kind !== '客观题') return;
            const key = `${anchorKey}#${qi}`; const sidSeed = `${r.slug}\n${nodeId}\n${anchorKey}`; const skillId = `skill:${r.slug}:${nodeId}:${hash(sidSeed).slice(0, 12)}`;
            const id = `orig:${r.slug}:${nodeId}:${hash(`${sidSeed}\n${qi}`).slice(0, 12)}`;
            const core = { anchorKey, anchorText, question: q.q, options: q.opts.map(str), correctIndex: q.ans, explanation: str(q.why) || str(q.why_text) || str(q.explanation) };
            const fingerprint = hash(JSON.stringify(core)).slice(0, 24);
            const item: Original = { id, kind: 'original', skillId, key, subject, nodeId, nodeTitle, nodeStatus: status, anchorKey, anchorText, index: qi, question: core.question, options: core.options, correctIndex: core.correctIndex, explanation: core.explanation, hints: Array.isArray(q.提示) ? q.提示.map(str).filter(Boolean) : [], card: q.卡片 === true, fingerprint };
            originals.push(item); offset++;
            const existing = skills.get(skillId);
            if (existing) existing.originalItemIds.push(id); else skills.set(skillId, { id: skillId, subject, nodeId, nodeTitle, anchorKey, anchorText, originalItemIds: [id], question: core.question, explanation: core.explanation });
          });
        }
      }
    }
    // 老台账的题号只在课节内唯一。同一科目的课节可以共用“基础概念#0”等锚点。
    const byNodeKey = new Map(originals.map(o => [JSON.stringify([o.subject.slug, o.nodeId, o.key]), o]));
    for (const root of roots) {
      const folder = path.join(root.dir, 'attempts');
      let files: string[];
      try {
        files = (await fs.readdir(folder)).filter(file => file.endsWith('.json')).sort();
      } catch (error: any) {
        if (error?.code !== 'ENOENT') warnings.push(root.title + ' 的历史作答目录暂时无法读取。');
        continue;
      }
      for (const file of files) {
        try {
          const record = readJson(await fs.readFile(path.join(folder, file), 'utf8'));
          const nodeId = str(record.节点) || file.replace(/^\d+-/, '').replace(/\.json$/, '');
          for (const [key, question] of Object.entries<any>(record.题 || {})) {
            const orig = byNodeKey.get(JSON.stringify([root.slug, nodeId, key]));
            if (!orig || !Array.isArray(question?.作答历史)) continue;
            for (const attempt of question.作答历史) {
              if (typeof attempt?.对 !== 'boolean' || !Number.isInteger(attempt.选)
                || typeof attempt.时 !== 'string' || !Number.isFinite(Date.parse(attempt.时))) continue;
              const usedHint = attempt.用提示 === true;
              legacy.push({ itemId: orig.id, at: attempt.时, correct: attempt.对,
                confidence: usedHint ? 'unsure' : null, usedHint, kind: 'legacy' });
            }
          }
        } catch { warnings.push(root.title + ' 有历史作答文件无法读取，已跳过。'); }
      }
    }
    const variants = new Map<string, { set: PracticeSet; item: Variant }>(); const sets: PracticeSet[] = [];
    let pfiles: string[] = []; try { pfiles = (await fs.readdir(path.join(this.dir, 'practice'))).filter(f => f.endsWith('.json')).sort(); } catch {}
    for (const f of pfiles) {
      try {
        const s = readJson(await fs.readFile(path.join(this.dir, 'practice', f), 'utf8'));
        if (!s || s.version !== 1 || !/^set_[a-z0-9_]+$/.test(s.id) || f !== `${s.id}.json` || !safeId(s.skillId) || !Array.isArray(s.items) || s.items.length < 2 || s.items.length > MAX_PRACTICE_ITEMS) throw new Error('shape');
        if (!skills.has(s.skillId)) { warnings.push(`题组 ${s.id} 的目标技能已不在当前课程中，已忽略。`); continue; }
        // 整组通过后才登记，避免坏文件的前几题泄漏到到期队列。
        const checked = new Map<string, Variant>();
        for (const it of s.items) {
          if (!it || !ANGLES.includes(it.angle) || !str(it.question) || !validPracticeOptions(it.options)
            || !Number.isInteger(it.correctIndex) || it.correctIndex < 0 || it.correctIndex >= it.options.length
            || !safeId(it.id) || variants.has(it.id) || checked.has(it.id)) throw new Error('item');
          checked.set(it.id, { ...it, kind: 'variant', setId: s.id });
        }
        for (const [id, item] of checked) variants.set(id, { set: s, item });
        sets.push(s);
      } catch { warnings.push(`专项题组 ${f} 无法读取，已忽略；不展示损坏题目。`); }
    }
    const flags = new Map<string, Fact>(), retires = new Map<string, Fact>();
    for (const e of events) {
      if (e.type === 'practice.flag' && typeof e.itemId === 'string' && !flags.has(e.itemId)) flags.set(e.itemId, e);
      if (e.type === 'practice.retire' && typeof e.setId === 'string' && !retires.has(e.setId)) retires.set(e.setId, e);
    }
    return { subjects: roots.map(r => ({ slug: r.slug, title: r.title, goal: r.goal, status: r.status, updatedAt: r.updatedAt, rows: r.rows })), originals, skills, sets, variants, events, warnings, flags, retires, legacy };
  }
  private effective(model: Awaited<ReturnType<LoopStore['readModel']>>): EffectiveEvidence[] {
    const out: EffectiveEvidence[] = [];
    const versions = new Map(model.originals.map(o => [o.id, o.fingerprint]));
    for (const e of model.legacy) if (!model.flags.has(e.itemId)) out.push({ ...e, source: 'original' });
    for (const e of model.events) {
      if (e.type !== 'review.answer' || typeof e.itemId !== 'string' || model.flags.has(e.itemId) || typeof e.at !== 'string' || !Number.isFinite(Date.parse(e.at)) || typeof e.correct !== 'boolean') continue;
      // 同一题位改题后，不再用旧版记录给新题计分或锁住它的检测入口。原始事件不改写。
      const version = versions.get(e.itemId);
      if (version && e.itemVersion != null && e.itemVersion !== version) continue;
      const src = e.itemKind === 'variant' ? 'variant' : 'original'; out.push({ itemId: e.itemId, at: e.at, correct: e.correct, confidence: (e.confidence === 'unsure' ? 'unsure' : 'sure'), kind: 'loop', source: src, usedHint: e.usedHint === true, retry: e.retry === true, ...(e.fsrs && Number.isFinite(e.fsrs.s) ? { fsrs: { s: e.fsrs.s, d: e.fsrs.d, rating: (e.fsrs.rating === 'again' ? 'again' : e.fsrs.rating === 'hard' ? 'hard' : 'good') } } : {}), setId: str(e.setId) || undefined });
    }
    return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
  async snapshot() {
    const now = this.now(); const iso = now.toISOString(); const m = await this.readModel(); const ev = this.effective(m);
    const byItem = new Map<string, EffectiveEvidence[]>(); for (const e of ev) { const list = byItem.get(e.itemId) || []; list.push(e); byItem.set(e.itemId, list); }
    const states = new Map<string, ReviewState>();
    for (const o of m.originals) states.set(o.id, byItem.has(o.id) ? replay(byItem.get(o.id)!) : { ...INITIAL_STATE });
    for (const [id, { set }] of m.variants) { if (m.flags.has(id) || m.retires.has(set.id)) continue; states.set(id, byItem.has(id) ? replay(byItem.get(id)!) : { ...INITIAL_STATE }); }
    // 复述自成一路证据：单独重放，不并入 states，避免混进选择题的到期队列与预测。
    const recall = new Map<string, RecallRecord>();
    for (const e of [...m.events].filter(e => e.type === 'recall.submit' && typeof e.at === 'string' && typeof e.subjectSlug === 'string' && typeof e.nodeId === 'string' && RECALL_GRADES.includes(e.grade as RecallGrade)).sort((a, b) => Date.parse(a.at as string) - Date.parse(b.at as string))) {
      const key = recallKey(e.subjectSlug as string, e.nodeId as string);
      const prev = recall.get(key); const grade = e.grade as RecallGrade;
      recall.set(key, {
        subjectSlug: e.subjectSlug as string, nodeId: e.nodeId as string,
        subject: str(e.subject), nodeTitle: str(e.nodeTitle),
        at: e.at as string, grade, text: str(e.text),
        state: recallSchedule(prev ? prev.state : INITIAL_STATE, grade, e.at as string).state,
      });
    }
    const flaggedItems = new Set(m.flags.keys());
    const questionById = new Map<string, string>();
    for (const o of m.originals) questionById.set(o.id, o.question);
    for (const [id, v] of m.variants) questionById.set(id, v.item.question);
    const weakSkills = [...m.skills.values()].map(s => {
      const ids = new Set([...s.originalItemIds, ...[...m.variants.values()].filter(v => v.set.skillId === s.id && !flaggedItems.has(v.item.id)).map(v => v.item.id)]);
      const es = ev.filter(e => !e.retry && ids.has(e.itemId)); const r = risk(es, iso);
      const hints = m.events.filter(e => e.type === 'review.answer' && ids.has(e.itemId as string) && !e.correct && (str((e as any).errorHint))).slice(-1).map(e => str((e as any).errorHint));
      let dueAt: string | null = null;
      for (const id of ids) {
        const due = states.get(id)?.dueAt;
        if (due && Number.isFinite(Date.parse(due)) && (!dueAt || Date.parse(due) < Date.parse(dueAt))) dueAt = due;
      }
      const evidenceLog = es.slice(-20).map(e => ({ at: e.at, correct: e.correct, usedHint: Boolean(e.usedHint), confidence: e.confidence ?? null, kind: e.kind, source: e.source, question: questionById.get(e.itemId) || '' }));
      return { skillId: s.id, title: s.anchorText, anchor: s.anchorText, subject: s.subject.title, subjectSlug: s.subject.slug, nodeId: s.nodeId, nodeTitle: s.nodeTitle, sourceQuestionIds: [...s.originalItemIds], ...r, dueAt, evidenceLog, evidenceCount: es.length, recentAt: es.length ? es[es.length - 1].at : null, recent: es.slice(-8).map(e => ({ correct: e.correct, usedHint: Boolean(e.usedHint), confidence: e.confidence, at: e.at })), errorHint: hints[0] || '', question: s.question, explanation: s.explanation };
    }).sort((a, b) => b.R - a.R || String(b.recentAt || '').localeCompare(String(a.recentAt || '')));
    const openSets: any[] = [];
    for (const s of m.sets) {
      const valid = s.items.filter(i => !flaggedItems.has(i.id)); const answered = valid.filter(i => byItem.has(i.id)).length;
      if (!m.retires.has(s.id) && valid.length > 0 && !practiceComplete(valid.length, answered)) {
        openSets.push({ id: s.id, skillId: s.skillId, title: str(s.skill?.title) || s.skillId, subject: str(s.skill?.subject) || '', nodeTitle: str(s.skill?.nodeTitle) || '', total: valid.length, answered, createdAt: s.createdAt, source: '专项变式' });
      }
    }
    const due = [...states.entries()].filter(([, st]) => st.dueAt && Date.parse(st.dueAt) <= now.getTime()).sort((a, b) => Date.parse(a[1].dueAt!) - Date.parse(b[1].dueAt!) || risk(byItem.get(b[0]) || [], iso).R - risk(byItem.get(a[0]) || [], iso).R);
    const future = [...states.values()].map(s => s.dueAt).filter((d): d is string => !!d && Date.parse(d) > now.getTime()).sort((a, b) => Date.parse(a) - Date.parse(b));
    const checkable = m.originals.filter(o => LEARNED.has(o.nodeStatus) && !byItem.has(o.id) && !flaggedItems.has(o.id));
    const flagged = [...m.flags.values()].map(e => { const v = m.variants.get(e.itemId as string); return v ? { itemId: v.item.id, setId: v.set.id, reason: e.reason, note: str(e.note), at: e.at, question: v.item.question, targetSkill: str(v.set.skill?.title) || v.set.skillId } : null; }).filter(Boolean);
    const itemSubject = new Map<string, string>();
    for (const o of m.originals) itemSubject.set(o.id, o.subject.slug);
    for (const [id, v] of m.variants) {
      const skill = m.skills.get(v.set.skillId);
      itemSubject.set(id, skill?.subject.slug || str(v.set.skill?.subjectSlug));
    }
    const evidenceBySubject = new Map<string, number>();
    for (const e of ev) { if (e.retry) continue; const slug = itemSubject.get(e.itemId); if (slug) evidenceBySubject.set(slug, (evidenceBySubject.get(slug) || 0) + 1); }
    const dueBySubject = new Map<string, number>();
    for (const [id] of due) { const slug = itemSubject.get(id); if (slug) dueBySubject.set(slug, (dueBySubject.get(slug) || 0) + 1); }
    const highBySubject = new Map<string, number>();
    const consolidateBySubject = new Map<string, number>();
    for (const s of weakSkills) {
      if (s.level === 'high') highBySubject.set(s.subjectSlug, (highBySubject.get(s.subjectSlug) || 0) + 1);
      if (s.level === 'consolidate') consolidateBySubject.set(s.subjectSlug, (consolidateBySubject.get(s.subjectSlug) || 0) + 1);
    }
    const subjects = m.subjects.map((subject) => {
      const rows = Array.isArray(subject.rows) ? subject.rows : [];
      return {
        slug: subject.slug, title: subject.title, goal: subject.goal || '', status: subject.status || '', updatedAt: subject.updatedAt || '',
        total: rows.length, learned: rows.filter(n => n.tier === '已学完').length, learning: rows.filter(n => n.tier === '学习中').length, notStarted: rows.filter(n => n.tier === '未开始').length,
        nodes: rows.map(n => ({ id: n.id, title: n.title, kind: n.kind, tier: n.tier, number: n.number, hasLesson: n.hasLesson, prerequisites: [...n.prerequisites] })),
        nextNode: pickNextNode(rows),
        dueCount: dueBySubject.get(subject.slug) || 0,
        highCount: highBySubject.get(subject.slug) || 0,
        consolidateCount: consolidateBySubject.get(subject.slug) || 0,
        evidenceCount: evidenceBySubject.get(subject.slug) || 0,
      };
    });
    const misconceptions: any[] = [];
    for (const r of m.subjects) {
      try { const raw: any = parseYaml(await fs.readFile(path.join(this.workspace, '.learning', 'subjects', r.slug, 'misconceptions.yaml'), 'utf8')) || {}; const list = Array.isArray(raw) ? raw : (Array.isArray(raw.misconceptions) ? raw.misconceptions : Array.isArray(raw.items) ? raw.items : []); for (const it of list) { if (!it || typeof it !== 'object' || str(it.status) === '已消解') continue; misconceptions.push({ ...it, subject: r.title, subjectSlug: r.slug, topic: str(it.topic) || '未消解误区', evidence: str(it.evidence) || str(it.original) || '', status: str(it.status) || '未处理' }); } } catch {}
    }
    const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(now.getTime() + i * 86400000); return { key: dayKey(d, 'UTC'), label: ['周日','周一','周二','周三','周四','周五','周六'][d.getUTCDay()] }; });
    // Labels are overwritten by the caller using the validated learner timezone; counts stay timezone-aware here only when supplied separately.
    return { now: iso, originals: m.originals, skills: m.skills, sets: m.sets, variants: m.variants, states, recall, due, byItem, checkable, legacy: m.legacy, effective: ev, flags: m.flags, retires: m.retires, weakSkills, openSets, flagged, subjects, misconceptions, nextDueAt: future[0] || null, activity: activity(ev, iso, 'UTC'), forecast: forecast([...states.entries()].map(([id, st]) => ({ dueAt: st.dueAt, active: true })), iso, 'UTC'), warnings: m.warnings, revision: m.events.length, events: m.events };
  }
  async favorites(input: any) {
    const file = path.join(this.dir, 'favorites.json');
    const op = input?.op;
    if (!['list', 'save', 'remove', 'restore'].includes(op)) throw new LoopError(400, 'favorite-operation', '无效的收藏操作。');
    return this.exclusive(async () => {
      type Favorite = { id: string; kind: string; title: string; excerpt: string; source: string; tags: string[]; answer?: string; course?: { subjectSlug: string; nodeId: string }; savedAt: string };
      let items: Favorite[] = [];
      try { items = JSON.parse(await fs.readFile(file, 'utf8')); }
      catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
      if (!Array.isArray(items)) throw new Error('Invalid favorites store');
      if (op === 'list') return { items };
      if (op === 'remove') {
        if (!/^[a-f0-9]{64}$/.test(str(input.id))) throw new LoopError(400, 'favorite-id', '无效的收藏编号。');
        if (!items.some(item => item.id === input.id)) return { items };
        items = items.filter(item => item.id !== input.id);
      } else if (op === 'restore') {
        // 撤销移除：客户端把刚删掉的那条原样退回。只做形状校验，不重新推导内容，
        // 这样题目（需要 fingerprint）也能恢复，编号保持不变。
        const raw = input.item && typeof input.item === 'object' ? input.item : {};
        const id = str(raw.id);
        if (!/^[a-f0-9]{64}$/.test(id)) throw new LoopError(400, 'favorite-id', '无效的收藏编号。');
        const kind = str(raw.kind);
        if (!['conversation', 'report', 'question'].includes(kind)) throw new LoopError(400, 'favorite-kind', '无效的收藏类型。');
        const title = str(raw.title);
        const excerpt = str(raw.excerpt);
        const source = str(raw.source);
        if (!title || title.length > 160 || excerpt.length > 12000 || source.length > 2048) {
          throw new LoopError(400, 'favorite-content', '标题最多 160 字，摘录最多 12000 字，链接最多 2048 字。');
        }
        if (!items.some(item => item.id === id)) {
          const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((tag: any) => typeof tag === 'string').map((tag: string) => tag.slice(0, 24)))].slice(0, 10) : [];
          const answer = typeof raw.answer === 'string' ? raw.answer : undefined;
          const course = raw.course && typeof raw.course.subjectSlug === 'string' && typeof raw.course.nodeId === 'string'
            ? { subjectSlug: raw.course.subjectSlug, nodeId: raw.course.nodeId }
            : undefined;
          items = [{ id, kind, title, excerpt, source, tags, answer, course, savedAt: str(raw.savedAt) || this.now().toISOString() }, ...items];
        }
      } else {
        const kind = str(input.kind);
        let title = str(input.title);
        let excerpt = str(input.excerpt);
        let source = str(input.source);
        let key = source;
        let answer: string | undefined;
        let course: Favorite['course'];
        if (kind === 'conversation') {
          if (!/^deepstudy-[A-Za-z0-9_.:-]{1,180}$/.test(source)) {
            throw new LoopError(400, 'favorite-source', '请选择有效的学习对话。');
          }
        } else if (kind === 'report') {
          if (source) {
            try {
              const url = new URL(source);
              if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
              source = url.href;
            } catch { throw new LoopError(400, 'favorite-source', '报告来源仅支持 HTTP 或 HTTPS 链接。'); }
          }
          if (!excerpt && !source) throw new LoopError(400, 'favorite-report', '请输入报告摘录或来源链接。');
          key = source + '\n' + excerpt;
        } else if (kind === 'question') {
          const snapshot = await this.snapshot();
          const original = snapshot.originals.find(item => item.id === source);
          const variant = snapshot.variants.get(source);
          const item = original || variant?.item;
          const version = original ? original.fingerprint : variant ? `${variant.set.id}:${variant.item.id}` : '';
          if (!item || version !== input.version) throw new LoopError(409, 'favorite-question', '这道题的版本已变化，请重新打开后收藏。');
          const skill = snapshot.skills.get(original?.skillId || variant?.set.skillId || '');
          if (skill) course = { subjectSlug: skill.subject.slug, nodeId: skill.nodeId };
          key = source + ':' + version;
          title = item.question.slice(0, 160);
          excerpt = [item.question, ...item.options.map((option, index) => `${index + 1}. ${option}`)].join('\n');
          answer = [item.options[item.correctIndex], item.explanation].filter(Boolean).join('\n');
        } else {
          throw new LoopError(400, 'favorite-kind', '请选择学习对话、研究报告或题目。');
        }
        if (!title || title.length > 160 || excerpt.length > 12000 || source.length > 2048) {
          throw new LoopError(400, 'favorite-content', '标题最多 160 字，摘录最多 12000 字，链接最多 2048 字。');
        }
        const id = hash(kind + '\n' + key);
        // 同一条内容再存一次不算新增：告诉客户端「已有」，别让用户以为又加了一条。
        if (items.some(item => item.id === id)) return { items, id, created: false };
        if (items.length >= 1000) throw new LoopError(409, 'favorite-limit', '收藏已满，请先移除不需要的条目。');
        const tags = [...new Set(str(input.tags).split(/[,，]/).map(tag => tag.trim().slice(0, 24)).filter(Boolean))].slice(0, 10);
        items = [{ id, kind, title, excerpt, source, tags, answer, course, savedAt: this.now().toISOString() }, ...items];
      }
      await fs.mkdir(this.dir, { recursive: true });
      const temp = path.join(this.dir, `.favorites.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, JSON.stringify(items, null, 2), { flag: 'wx' });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
      return { items, created: op === 'save' };
    });
  }

  async calendar(input: any) {
    const file = path.join(this.dir, 'calendar.json');
    const op = input?.op;
    if (!['list', 'save', 'remove'].includes(op)) throw new LoopError(400, 'calendar-operation', '无效的日历操作。');
    const plans = await this.exclusive(async () => {
      type Plan = { id: string; date: string; title: string };
      let items: Plan[] = [];
      try { items = JSON.parse(await fs.readFile(file, 'utf8')); }
      catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
      if (!Array.isArray(items)) throw new Error('Invalid calendar store');
      if (op === 'list') return items;
      const id = input?.id;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(id)) throw new LoopError(400, 'calendar-id', '学习安排编号无效。');
      const next = items.filter(item => item.id !== id);
      if (op === 'save') {
        const date = input?.date;
        const title = typeof input?.title === 'string' ? input.title.trim() : '';
        const parsed = typeof date === 'string' ? new Date(date + 'T00:00:00Z') : new Date(NaN);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date || !title || title.length > 120) {
          throw new LoopError(400, 'calendar-plan', '请输入有效日期和不超过 120 字的学习安排。');
        }
        next.push({ id, date, title });
      }
      await fs.mkdir(this.dir, { recursive: true });
      const temp = path.join(this.dir, `.calendar.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, JSON.stringify(next, null, 2), { flag: 'wx' });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
      return next;
    });
    const snapshot = await this.snapshot();
    const tz = resolveZone(input?.timezone);
    const now = Date.parse(snapshot.now);
    const today = dayKey(snapshot.now, tz);
    /** 过期项归到今天：日历上不把逾期分散到已经过去的日子。 */
    const landOn = (value: string) => { const date = dayKey(value, tz); return date < today ? today : date; };
    const due: Record<string, number> = {};
    for (const state of snapshot.states.values()) {
      if (!state.dueAt) continue;
      const key = landOn(state.dueAt);
      due[key] = (due[key] || 0) + 1;
    }
    // 四层日历：任务截止 / 回访到期 / 复述到期 / 学习足迹。所有数据都从本工作区的 .deepstudy 推导，
    // 客户端只是按层开关渲染，不另存一份。
    type CalItem = { key: string; title: string; meta: string; at: string };
    type CalLayer = { total: number; items: Record<string, CalItem[]>; days: Record<string, number> };
    const blank = (): CalLayer => ({ total: 0, items: {}, days: {} });
    const layers: Record<'tasks' | 'reviews' | 'recall' | 'footprints', CalLayer> = {
      tasks: blank(), reviews: blank(), recall: blank(), footprints: blank(),
    };
    const ITEMS_PER_DAY = 30;
    const addItem = (layer: CalLayer, date: string, item: CalItem) => {
      layer.total += 1;
      layer.days[date] = (layer.days[date] || 0) + 1;
      const list = layer.items[date] || (layer.items[date] = []);
      if (list.length < ITEMS_PER_DAY) list.push(item);
    };
    type ItemInfo = { subject: string; subjectSlug: string; nodeId: string; nodeTitle: string };
    const itemInfo = new Map<string, ItemInfo>();
    for (const o of snapshot.originals) itemInfo.set(o.id, { subject: o.subject.title, subjectSlug: o.subject.slug, nodeId: o.nodeId, nodeTitle: o.nodeTitle });
    for (const [id, v] of snapshot.variants) {
      const skill = snapshot.skills.get(v.set.skillId);
      if (!skill) continue;
      itemInfo.set(id, { subject: skill.subject.title, subjectSlug: skill.subject.slug, nodeId: skill.nodeId, nodeTitle: skill.nodeTitle });
    }
    for (const plan of plans) {
      addItem(layers.tasks, plan.date, { key: plan.id, title: plan.title, meta: '学习安排', at: plan.date + 'T00:00:00.000Z' });
    }
    for (const [id, state] of snapshot.states) {
      if (!state.dueAt) continue;
      const info = itemInfo.get(id);
      const overdue = dayKey(state.dueAt, tz) < today;
      addItem(layers.reviews, landOn(state.dueAt), {
        key: id, title: info ? info.nodeTitle : '待回访题目',
        meta: [info?.subject, overdue ? '已到期' : '到期回访'].filter(Boolean).join(' · '),
        at: state.dueAt,
      });
    }
    let recallNow = 0;
    for (const [key, record] of snapshot.recall) {
      const dueAt = record.state.dueAt;
      if (!dueAt) continue;
      if (Date.parse(dueAt) <= now) recallNow += 1;
      const overdue = dayKey(dueAt, tz) < today;
      addItem(layers.recall, landOn(dueAt), {
        key, title: record.nodeTitle || record.nodeId,
        meta: [record.subject, (overdue ? '已到期' : '待复述') + ' · 上次' + RECALL_GRADE_LABEL[record.grade]].filter(Boolean).join(' · '),
        at: dueAt,
      });
    }
    for (const e of snapshot.effective) {
      const info = itemInfo.get(e.itemId);
      addItem(layers.footprints, dayKey(e.at, tz), {
        key: e.itemId + '@' + e.at, title: info ? info.nodeTitle : '一次练习',
        meta: [info?.subject, e.correct ? '答对' : '答错'].filter(Boolean).join(' · '), at: e.at,
      });
    }
    for (const [key, record] of snapshot.recall) {
      addItem(layers.footprints, dayKey(record.at, tz), {
        key: 'recall:' + key, title: record.nodeTitle || record.nodeId,
        meta: [record.subject, '闭卷复述 · ' + RECALL_GRADE_LABEL[record.grade]].filter(Boolean).join(' · '), at: record.at,
      });
    }
    return { today, due, dueNow: snapshot.due.length, recallNow, plans, layers };
  }

  async overview(tzRaw: unknown) {
    const tz = (await import('./domain.ts')).resolveZone(tzRaw);
    const p = await this.snapshot(); const now = p.now;
    const stateRows = [...p.states.entries()].map(([id, st]) => ({ dueAt: st.dueAt, active: true }));
    // 到期项涉及几个不同技能：少于两个就不给「混合复习」入口（先有基本认识再交错）
    const dueSkillOf = new Map<string, string>();
    for (const o of p.originals) dueSkillOf.set(o.id, o.skillId);
    for (const [id, v] of p.variants) dueSkillOf.set(id, v.set.skillId);
    const due = p.due.filter(([id, st]) => p.states.has(id) && st.dueAt! <= now);
    const cardIds = new Set(p.originals.filter(o => o.card).map(o => o.id));
    const attempts = p.effective.filter(e => !e.retry);
    const today = { dueNow: due.length, dueCards: due.filter(([id]) => cardIds.has(id)).length, dueSkills: new Set(p.due.map(([id]) => dueSkillOf.get(id)).filter(Boolean)).size, answered: attempts.filter(e => e.kind === 'loop' && dayKey(e.at, tz) === dayKey(now, tz)).length };
    const onboarding = { availableCount: p.checkable.length, hasEvidence: p.effective.length > 0 };
    const analytics = dailyAnalytics(attempts, now, tz, 30);
    const itemInfo = new Map<string, { subject: string; subjectSlug: string; nodeId: string; nodeTitle: string; skillId: string; skillTitle: string; question: string }>();
    for (const o of p.originals) {
      const skill = p.skills.get(o.skillId);
      itemInfo.set(o.id, { subject: o.subject.title, subjectSlug: o.subject.slug, nodeId: o.nodeId, nodeTitle: o.nodeTitle, skillId: o.skillId, skillTitle: skill?.anchorText || o.anchorText, question: o.question });
    }
    for (const [id, v] of p.variants) {
      const skill = p.skills.get(v.set.skillId);
      if (!skill) continue;
      itemInfo.set(id, { subject: skill.subject.title, subjectSlug: skill.subject.slug, nodeId: skill.nodeId, nodeTitle: skill.nodeTitle, skillId: skill.id, skillTitle: skill.anchorText, question: v.item.question });
    }
    const recentAttempts = attempts.map(e => {
      const info = itemInfo.get(e.itemId);
      if (!info) return null;
      return { at: e.at, correct: e.correct, confidence: e.confidence ?? null, kind: e.kind, source: e.source, ...info };
    }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(-6).reverse();
    const nextAction = chooseNextAction({ today, openSets: p.openSets, weakSkills: p.weakSkills, flagged: p.flagged, onboarding, subjects: p.subjects });
    // 掌握等级与今日计划：都从同一份证据派生，等级不落盘、计划不落盘。
    const rowsOf = (s: any): any[] => (Array.isArray(s?.rows) ? s.rows : Array.isArray(s?.nodes) ? s.nodes : []);
    const mastery = this.masteryFrom(p).subjects.map(s => ({ slug: s.slug, title: s.title, total: s.total, counts: s.counts }));
    const openItems = p.openSets.reduce((sum, s) => sum + Math.max(0, (Number(s.total) || 0) - (Number(s.answered) || 0)), 0);
    const hasNextLesson = p.subjects.some(s => rowsOf(s).some((r: any) => r.tier !== '已学完' && r.hasLesson));
    const hasMilestone = p.subjects.some(s => rowsOf(s).some((r: any) => r.kind === '实验' && r.tier !== '已学完'));
    const todayPlan = buildTodayPlan({ dueNow: today.dueNow, dueSkills: today.dueSkills, openItems, hasNextLesson, weakCount: p.weakSkills.length, hasMilestone });
    return { generatedAt: now, timezone: tz, today, nextDueAt: p.nextDueAt, weakSkills: p.weakSkills.map(s => ({ ...s, recent: s.recent.slice(-6) })), openSets: p.openSets, forecast: forecast(stateRows, now, tz), activity: activity(attempts, now, tz), analytics, recentAttempts, nextAction, mastery, todayPlan, subjects: p.subjects, misconceptions: p.misconceptions, flagged: p.flagged, onboarding, profile: await this.profileView(tz), warnings: p.warnings, revision: p.revision };
  }

  /**
   * 掌握报告：从同一份快照里一次算出每个节点的等级与理由。
   * overview 只取汇总（分布），课程页要明细（L 徽标 + 为什么是这一级）；
   * 「独立」= 答对且没点开提示（事件 usedHint / 旧作答的 `用提示`），变式单独计数。
   */
  private masteryFrom(p: Awaited<ReturnType<LoopStore['snapshot']>>, target?: { subjectSlug: string; nodeId: string }) {
    const lessonKey = (slug: string, nodeId: string) => JSON.stringify([slug, nodeId]);
    const points = new Map<string, Map<string, LessonPoint>>();
    const where = new Map<string, { key: string; point: LessonPoint; skillId: string }>();
    const originals = new Map<string, { answered: number; total: number }>();
    const now = Date.parse(p.now);
    const add = (id: string, skillId: string, slug: string, nodeId: string) => {
      if (p.flags.has(id) || where.has(id)) return;
      const key = lessonKey(slug, nodeId);
      const group = points.get(key) ?? new Map<string, LessonPoint>();
      points.set(key, group);
      const point: LessonPoint = group.get(skillId) ?? { candidates: [] };
      group.set(skillId, point);
      where.set(id, { key, point, skillId });
      const state = p.states.get(id);
      if (state && (!p.byItem.has(id) || (state.dueAt && Date.parse(state.dueAt) <= now))) point.candidates.push(id);
    };
    for (const o of p.originals) {
      if (p.flags.has(o.id) || where.has(o.id)) continue;
      add(o.id, o.skillId, o.subject.slug, o.nodeId);
      const key = lessonKey(o.subject.slug, o.nodeId);
      const tally = originals.get(key) ?? { answered: 0, total: 0 };
      tally.total++;
      if (p.byItem.get(o.id)?.some(e => !e.retry)) tally.answered++;
      originals.set(key, tally);
    }
    for (const [id, v] of p.variants) {
      const skill = p.skills.get(v.set.skillId);
      if (skill) add(id, skill.id, skill.subject.slug, skill.nodeId);
    }
    const evidence = new Map<string, { answered: number; correct: number; independent: number; streak: { first: string | null; last: string | null; variant: boolean }; variants: number; variantCorrect: number; lastSuccessAt: string | null; lastFailureAt: string | null }>();
    for (const e of p.effective) {
      if (e.retry) continue; // 答错后的立即重做：只留事件，不算新证据（错题本也只记原始那一次）
      const info = where.get(e.itemId);
      if (!info) continue;
      const { key, point } = info;
      point.latest = !e.correct ? 'miss' : e.usedHint ? 'hinted' : 'independent';
      const row = evidence.get(key) || { streak: { first: null, last: null, variant: false }, answered: 0, correct: 0, independent: 0, variants: 0, variantCorrect: 0, lastSuccessAt: null, lastFailureAt: null };
      row.answered += 1;
      if (e.correct) {
        row.correct += 1;
        if (!e.usedHint) {
          row.independent += 1;
          // effective() 已按时间排序，重做在进入本循环前排除。
          const at = Date.parse(e.at);
          if (Number.isFinite(at) && (!row.lastFailureAt || at > Date.parse(row.lastFailureAt))) {
            row.streak.first ??= e.at;
            row.streak.last = e.at;
            row.streak.variant ||= e.source === 'variant';
          }
        }
        if (!row.lastSuccessAt || Date.parse(e.at) > Date.parse(row.lastSuccessAt)) row.lastSuccessAt = e.at;
      } else if (!row.lastFailureAt || Date.parse(e.at) > Date.parse(row.lastFailureAt)) {
        row.lastFailureAt = e.at;
        row.streak = { first: null, last: null, variant: false };
      }
      if (e.source === 'variant') { row.variants += 1; if (e.correct) row.variantCorrect += 1; }
      evidence.set(key, row);
    }
    // 阅读留痕按节点计数：只服务 L1「读过」与学习时长，不参与回访调度。
    const reads = new Map<string, number>();
    for (const e of p.events) {
      if (e.type !== 'lesson.read' || typeof e.subjectSlug !== 'string' || typeof e.nodeId !== 'string') continue;
      const key = lessonKey(e.subjectSlug, e.nodeId);
      reads.set(key, (reads.get(key) || 0) + 1);
    }
    let lessonItems: string[] = [];
    const subjects = p.subjects.map(s => {
      const nodes = s.nodes.map(row => {
        const key = lessonKey(s.slug, row.id);
        const ev = evidence.get(key);
        const recall = p.recall.get(recallKey(s.slug, row.id)) || null;
        const verdict = masteryLevel({
          tier: row.tier,
          reads: reads.get(key) || 0,
          answered: ev ? ev.answered : 0,
          correct: ev ? ev.correct : 0,
          streak: ev?.streak,
          independentCorrect: ev ? ev.independent : 0,
          variants: ev ? ev.variants : 0,
          variantCorrect: ev ? ev.variantCorrect : 0,
          recall: recall ? (recall.grade as 'good' | 'hard' | 'again') : null,
          lastSuccessAt: ev ? ev.lastSuccessAt : null,
          lastFailureAt: ev ? ev.lastFailureAt : null,
        });
        const plan = planLessonCheck(verdict.level, points.get(key)?.values() ?? []);
        if (target?.subjectSlug === s.slug && target.nodeId === row.id) lessonItems = plan.items;
        const first = plan.checkpoint.action === 'check' && where.get(plan.items[0]);
        return {
          nodeId: row.id, title: row.title, level: verdict.level, reason: verdict.reason,
          reads: reads.get(key) || 0, answered: ev?.answered ?? 0, correct: ev?.correct ?? 0,
          independent: ev?.independent ?? 0, variants: ev?.variants ?? 0, recall: recall?.grade ?? null,
          originals: originals.get(key) ?? { answered: 0, total: 0 }, checkpoint: plan.checkpoint,
          focus: first ? p.skills.get(first.skillId)?.anchorText || null : null,
        };
      });
      return { slug: s.slug, title: s.title, total: nodes.length, counts: masteryCounts(nodes.map((n: any) => n.level)), nodes };
    });
    return { subjects, lessonItems };
  }

  /** 课程页用：只读报告，可按科目过滤；没有数据时给空数组，不编造。 */
  async mastery(subjectSlug?: unknown) {
    const p = await this.snapshot();
    const { subjects } = this.masteryFrom(p);
    const slug = str(subjectSlug);
    return { subjects: slug ? subjects.filter(s => s.slug === slug) : subjects };
  }

  /**
   * 学习结算：把一段时间里的事件聚合成本次学习的成果。
   * 全部派生，不落文件；没有事件就返回空清单（页面显示「这次没有留下证据」），绝不编造数字。
   * 时长是窗口内首末事件的跨度，夹在 1–120 分钟——它是"这次学了多久"，不是预测。
   */
  async sessionSummary(input?: any) {
    const p = await this.snapshot();
    const nowMs = this.now().getTime();
    const toRaw = str(input?.to); const fromRaw = str(input?.from);
    const end = toRaw && Number.isFinite(Date.parse(toRaw)) ? Date.parse(toRaw) : nowMs;
    const start = fromRaw && Number.isFinite(Date.parse(fromRaw)) ? Date.parse(fromRaw) : end - 12 * 3600_000;
    const windowEvents = p.events.filter(e => { const t = Date.parse(str(e.at)); return Number.isFinite(t) && t >= start && t <= end; });
    const rowsOf = (s: any): any[] => (Array.isArray(s?.rows) ? s.rows : Array.isArray(s?.nodes) ? s.nodes : []);
    const agg = new Map<string, { subjectSlug: string; nodeId: string; title: string; right: number; independent: number; wrong: number; reads: number; recall: string | null }>();
    let first = Infinity; let last = -Infinity;
    for (const e of windowEvents) {
      const t = Date.parse(str(e.at)); if (Number.isFinite(t)) { first = Math.min(first, t); last = Math.max(last, t); }
      const skill = e.type === 'review.answer' && e.skill ? e.skill : null;
      const subjectSlug = str(skill ? skill.subject && skill.subject.slug : e.subjectSlug);
      const nodeId = str(skill ? skill.nodeId : e.nodeId);
      const title = str(skill ? skill.nodeTitle : e.nodeTitle);
      if (!nodeId) continue;
      const key = `${subjectSlug}::${nodeId}`;
      const row = agg.get(key) || { subjectSlug, nodeId, title, right: 0, independent: 0, wrong: 0, reads: 0, recall: null };
      if (e.type === 'review.answer') { if (e.retry) { /* 重做不计入结算 */ } else if (e.correct) { row.right += 1; if (!e.usedHint) row.independent += 1; } else row.wrong += 1; }
      else if (e.type === 'lesson.read') row.reads += 1;
      else if (e.type === 'recall.submit') row.recall = str(e.grade) || null;
      agg.set(key, row);
    }
    // 首次出现：在全量事件里找每个节点的最早证据时刻，落在窗口内就是这次"新学/新碰"的节点。
    const firstSeen = new Map<string, number>();
    for (const e of p.events) {
      const skill = e.type === 'review.answer' && e.skill ? e.skill : null;
      const nodeId = str(skill ? skill.nodeId : e.nodeId); if (!nodeId) continue;
      const t = Date.parse(str(e.at)); if (!Number.isFinite(t)) continue;
      const key = `${str(skill ? skill.subject && skill.subject.slug : e.subjectSlug)}::${nodeId}`;
      firstSeen.set(key, Math.min(firstSeen.get(key) ?? t, t));
    }
    const all = [...agg.entries()].map(([key, row]) => ({ key, ...row, isNew: (firstSeen.get(key) ?? 0) >= start }));
    const mastered = all.filter(r => r.independent > 0 && r.wrong === 0).slice(0, 6).map(r => ({ subjectSlug: r.subjectSlug, nodeId: r.nodeId, title: r.title }));
    const weak = all.filter(r => r.wrong > 0).slice(0, 6).map(r => ({ subjectSlug: r.subjectSlug, nodeId: r.nodeId, title: r.title }));
    const next = (() => {
      for (const s of p.subjects) {
        const rows = rowsOf(s);
        const row = rows.find((r: any) => r.tier !== '已学完' && r.hasLesson) || rows.find((r: any) => r.tier !== '已学完');
        if (row) return { subjectSlug: s.slug, nodeId: row.id, title: row.title };
      }
      return null;
    })();
    const span = windowEvents.length ? Math.round((last - first) / 60000) : 0;
    return {
      minutes: windowEvents.length ? Math.max(1, Math.min(120, span)) : 0,
      events: windowEvents.length,
      newNodes: all.filter(r => r.isNew).length,
      mastered, weak, next,
      from: new Date(start).toISOString(), to: new Date(end).toISOString(),
    };
  }

  /**
   * 错题本：按「节点 × 错误类型」细分。
   * 归因是**逐题**做的——同一节里「粗心」和「概念不清」不该合成一条，也不能只看最近一轮；
   * 唯一的跨题例外是「无法迁移」：它本来就要看同一节点里变式与原题的对照，交给 transferVerdict。
   * 只读，不新建文件、不自动出题（出题仍走 deepstudy_practice_publish 那条链路）。
   */
  async mistakes() {
    const p = await this.snapshot();
    const where = new Map<string, { subjectSlug: string; subjectTitle: string; nodeId: string; nodeTitle: string }>();
    for (const o of p.originals) where.set(o.id, { subjectSlug: o.subject.slug, subjectTitle: o.subject.title, nodeId: o.nodeId, nodeTitle: o.nodeTitle });
    for (const [id, v] of p.variants) {
      const skill = p.skills.get(v.set.skillId);
      if (skill) where.set(id, { subjectSlug: skill.subject.slug, subjectTitle: skill.subject.title, nodeId: skill.nodeId, nodeTitle: skill.nodeTitle });
    }
    // 题干与最近时间从事件里取（p.effective 不带题干）。
    const questionOf = new Map<string, { question: string; at: string }>();
    for (const e of p.events) {
      if (e.type !== 'review.answer' || !e.itemId) continue;
      const at = str(e.at); const prev = questionOf.get(e.itemId);
      if (!prev || Date.parse(at) > Date.parse(prev.at)) questionOf.set(e.itemId, { question: str(e.question), at });
    }
    const byNode = new Map<string, { subjectSlug: string; subjectTitle: string; nodeId: string; nodeTitle: string; entries: Evidence[] }>();
    for (const e of p.effective) {
      if (e.retry) continue; // 答错后的立即重做：只留事件，不算新证据（错题本也只记原始那一次）
      const info = where.get(e.itemId);
      if (!info) continue;
      const key = `${info.subjectSlug}::${info.nodeId}`;
      const row = byNode.get(key) || { ...info, entries: [] };
      row.entries.push(e);
      byNode.set(key, row);
    }
    const groups = new Map<string, { subjectSlug: string; subjectTitle: string; nodeId: string; nodeTitle: string; kind: string; reason: string; action: string; count: number; wrongs: number; lastAt: string; lastQuestion: string; items: { itemId: string; question: string; wrongs: number; lastAt: string }[] }>();
    for (const row of byNode.values()) {
      const transfer = transferVerdict(row.entries); // 技能级：整节点的变式对照
      const byItem = new Map<string, Evidence[]>();
      for (const e of row.entries) { const list = byItem.get(e.itemId) || []; list.push(e); byItem.set(e.itemId, list); }
      for (const [itemId, list] of byItem) {
        const ordered = list.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const wrongs = ordered.filter(e => !e.correct);
        if (!wrongs.length) continue;
        // 变式题：先看「整节点的变式是不是都没做对、原题却对过」，那是迁移问题，不是这一题的概念问题。
        const verdict = (ordered[ordered.length - 1].source === 'variant' ? transfer : null) || classifyError({ recent: ordered });
        const kind = verdict ? verdict.kind : 'unknown';
        const key = `${row.subjectSlug}::${row.nodeId}::${kind}`;
        const last = wrongs[wrongs.length - 1];
        const question = (questionOf.get(itemId) || {}).question || '';
        const group = groups.get(key) || {
          subjectSlug: row.subjectSlug, subjectTitle: row.subjectTitle, nodeId: row.nodeId, nodeTitle: row.nodeTitle,
          kind, reason: '', action: '', count: 0, wrongs: 0, lastAt: '', lastQuestion: '', items: [],
        };
        group.count += 1;
        group.wrongs += wrongs.length;
        // 组里多条题时，理由与下一步跟着最近那一条走；题干也取最近一次的。
        if (!group.lastAt || Date.parse(last.at) >= Date.parse(group.lastAt)) {
          group.lastAt = last.at;
          group.lastQuestion = question;
          group.reason = verdict ? verdict.reason : 'needs-diagnosis';
          group.action = verdict ? verdict.action : 'checklist';
        }
        if (group.items.length < 5) group.items.push({ itemId, question, wrongs: wrongs.length, lastAt: last.at });
        groups.set(key, group);
      }
    }
    const list = [...groups.values()].sort((a, b) => b.count - a.count || b.wrongs - a.wrongs || Date.parse(b.lastAt) - Date.parse(a.lastAt));
    return { total: list.length, groups: list.slice(0, 40) };
  }

  /** Read the learner-owned profile. A missing file is an empty profile; a corrupt one is flagged, never thrown. */
  private async readProfileFile(): Promise<{ profile: LearnerProfile; corrupt: boolean; warnings: string[] }> {
    const file = path.join(this.dir, 'profile.json');
    let raw: string;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (e: any) { if (e?.code === 'ENOENT') return { profile: emptyProfile(), corrupt: false, warnings: [] }; return { profile: emptyProfile(), corrupt: true, warnings: ['学习画像文件暂时无法读取，已按空白画像处理。'] }; }
    try {
      const parsed = parseProfile(JSON.parse(raw));
      if (parsed.corrupt) return { profile: parsed.profile, corrupt: true, warnings: ['学习画像文件格式无法识别，已按空白画像处理。'] };
      return { profile: parsed.profile, corrupt: false, warnings: [] };
    } catch {
      return { profile: emptyProfile(), corrupt: true, warnings: ['学习画像文件格式无法识别，已按空白画像处理。'] };
    }
  }
  async profileView(tzRaw?: unknown): Promise<LearnerProfileView> {
    const tz = (await import('./domain.ts')).resolveZone(tzRaw);
    const read = await this.readProfileFile();
    return profileView(read.profile, this.now(), tz, read.warnings);
  }
  /** Route (learner) and tool (assistant) share this one serialized writer. */
  async updateProfile(input: unknown, opts: { source: TrapSource; timezone?: unknown } = { source: 'learner' }): Promise<LearnerProfileView> {
    return this.exclusive(async () => {
      const tz = (await import('./domain.ts')).resolveZone(opts.timezone);
      const read = await this.readProfileFile();
      const stamp = this.now(); const now = stamp.toISOString();
      const result = applyProfilePatch(read.profile, input, { source: opts.source, now, tz, newId: () => `trap-${randomBytes(4).toString('hex')}` });
      if (!result.ok) throw new LoopError(400, result.code || 'invalid-profile', result.message || '学习画像的更新内容无效。');
      if (result.changed || read.corrupt) {
        await fs.mkdir(this.dir, { recursive: true });
        const file = path.join(this.dir, 'profile.json');
        if (read.corrupt) {
          // Never silently discard an unreadable file: keep it as a dated backup before writing a fresh profile.
          try { await fs.rename(file, path.join(this.dir, `profile.corrupt-${stamp.getTime()}.json`)); } catch { /* nothing to preserve */ }
        }
        const temp = path.join(this.dir, `.profile.${randomUUID()}.tmp`);
        try {
          await fs.writeFile(temp, JSON.stringify(result.profile, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
          await fs.rename(temp, file);
        } catch (e) { try { await fs.unlink(temp); } catch {} throw e; }
      }
      return profileView(result.profile, stamp, tz, []);
    });
  }

  /**
   * Build a traceable excerpt for one skill from its real evidence. The note is deterministic per skill
   * (id `loop-<hash12>`), so clicking twice returns the existing note instead of creating duplicates.
   */
  async noteDraft(input: { skillId: unknown; timezone?: unknown }) {
    const tz = (await import('./domain.ts')).resolveZone(input?.timezone);
    const skillId = str(input?.skillId);
    const p = await this.snapshot(); const now = p.now;
    const skill = p.weakSkills.find(s => s.skillId === skillId);
    if (!skill) throw new LoopError(404, 'unknown-skill', '这个知识点不在当前概览里，请刷新后再试。');
    if (!skill.evidenceCount) throw new LoopError(409, 'note-needs-evidence', '这个知识点还没有作答证据，先做一次练习再摘录。');
    let when = (iso: string) => { try { return new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)); } catch { return iso.slice(0, 16).replace('T', ' '); } };
    const items = p.originals.filter((o: any) => o.skillId === skillId);
    const primary: any = items[0];
    const letters = 'ABCD';
    const levelText: Record<string, string> = { high: '高薄弱', consolidate: '待巩固', stable: '较稳定', insufficient: '证据不足' };
    const riskScore = typeof (skill as any).R === 'number' ? `（风险值 ${((skill as any).R as number).toFixed(2)}）` : '';
    const lines: string[] = [];
    lines.push(`# 错题回访 · ${skill.title}`, '');
    lines.push(`> 摘录自「学习助手」· ${skill.subject} / ${skill.nodeTitle} · ${when(now)}`, '');
    lines.push('## 我在哪儿卡住', '');
    lines.push(`- 当前状态：${levelText[skill.level as string] || '待观察'}${riskScore}`);
    lines.push(`- 已积累作答证据：${skill.evidenceCount} 条`);
    const recent = (skill.recent || []).slice(-6);
    if (recent.length) lines.push(`- 最近表现：${recent.map((r: any) => `${r.correct ? '✓ 对' : '✗ 错'}${r.confidence === 'unsure' ? '·犹豫' : r.confidence === 'sure' ? '·确定' : ''}`).join(' ｜ ')}`);
    if ((skill as any).errorHint) lines.push(`- AI 记录的错因线索：${(skill as any).errorHint}`);
    lines.push('');
    if (primary) {
      lines.push('## 原题', '');
      lines.push(primary.question, '');
      primary.options.forEach((opt: string, i: number) => lines.push(`- ${letters[i] || i + 1}. ${opt}`));
      lines.push('', `**正确答案**：${letters[primary.correctIndex] || primary.correctIndex + 1}. ${primary.options[primary.correctIndex] || ''}`, '');
      if (primary.explanation) lines.push(`**讲解**：${primary.explanation}`, '');
    }
    lines.push('## 我写下的', '', '（在这里用自己的话写一遍：我当时是怎么想的？错在哪一步？下次怎么判断？）', '');
    lines.push('## 回访记录', '', '| 时间 | 结果 | 把握 | 来源 |', '| --- | --- | --- | --- |');
    const evidence: any[] = p.effective.filter((e: any) => skill.sourceQuestionIds.includes(e.itemId) || [...p.variants.values()].some((v: any) => v.set.skillId === skillId && v.item.id === e.itemId));
    for (const e of evidence.slice(-12)) {
      lines.push(`| ${when(e.at)} | ${e.correct ? '答对' : '答错'} | ${e.confidence === 'unsure' ? '有点犹豫' : e.confidence === 'sure' ? '确定' : '—'} | ${e.source === 'variant' ? 'AI 变式' : '原题'} |`);
    }
    lines.push('');
    const profile = await this.profileView(tz);
    const relatedTraps = profile.traps.filter(t => t.status === 'active' && t.skillId === skillId);
    if (relatedTraps.length) {
      lines.push('## 我标记过的卡点', '');
      for (const t of relatedTraps) lines.push(`- ${t.text}（${t.source === 'assistant' ? '学习助手记录' : '我标记'} · ${when(t.createdAt)}）`);
      lines.push('');
    }
    lines.push('## 来源', '');
    lines.push(`- 课程：${skill.subject} / ${skill.nodeTitle}`);
    lines.push(`- 节点编号：${String(skill.nodeId).replace(/^node:/, '')}`);
    lines.push(`- 技能编号：${skill.skillId}`);
    lines.push(`- 原题编号：${skill.sourceQuestionIds.join('、')}`);
    const markdown = lines.join('\n') + '\n';
    const title = `错题回访 · ${skill.title}`.slice(0, 80);
    const id = `loop-${hash(skillId).slice(0, 12)}`;
    const nodeId = String(skill.nodeId).replace(/^node:/, '');
    const resource = { id, type: 'note', title, markdown, associations: [{ workspace: this.workspace, subject: skill.subject, node: nodeId, title: skill.nodeTitle }] };
    return { resource, title, skillTitle: skill.title };
  }
  private async findExisting(operationId: string, opHash: string, model?: Awaited<ReturnType<LoopStore['readModel']>>) {
    const m = model || await this.readModel(); const e = [...m.events].reverse().find(e => e.operationId === operationId);
    if (!e) return null; if (e.opHash !== opHash) throw new LoopError(409, 'idempotency-conflict', '同一操作编号被用于不同请求，已拒绝覆盖。'); return e;
  }
  async session(mode: unknown, limitRaw: unknown, setIdRaw?: unknown, lesson?: { subjectSlug?: unknown; nodeId?: unknown }) {
    if (mode !== 'due' && mode !== 'check' && mode !== 'set' && mode !== 'mixed') throw new LoopError(400, 'invalid-mode', 'mode 只能是 due、check、set 或 mixed');
    const max = mode === 'due' ? 20 : mode === 'set' ? MAX_PRACTICE_ITEMS : mode === 'mixed' ? 8 : 10; const limit = limitRaw === undefined ? max : Number(limitRaw); if (!Number.isInteger(limit) || limit < 1 || limit > max) throw new LoopError(400, 'invalid-limit', `limit 必须为 1–${max} 的整数`);
    const p = await this.snapshot(); const chosen: string[] = [];
    if (lesson) {
      const subjectSlug = str(lesson.subjectSlug), nodeId = str(lesson.nodeId);
      if (mode !== 'check' || !nodeId || !subjectSlug || setIdRaw != null) throw new LoopError(400, 'invalid-target', '本节自测需要明确的科目和课节。');
      if (!p.subjects.some(s => s.slug === subjectSlug && s.nodes.some(n => n.id === nodeId))) throw new LoopError(404, 'node-not-found', '当前学习区未找到该课节，请刷新后再试。');
      const plan = this.masteryFrom(p, { subjectSlug, nodeId });
      chosen.push(...plan.lessonItems.slice(0, limitRaw === undefined ? 3 : limit));
    } else if (mode === 'due') chosen.push(...p.due.slice(0, limit).map(([id]) => id)); else if (mode === 'mixed') {
      // 交错：按技能分桶轮流取，相邻两题尽量不同技能。少于两个技能就是「还不够交错」，
      // 不退回成普通回访——那样学生会以为自己在混练，其实还是在单练。
      const skillOf = new Map<string, string>();
      for (const o of p.originals) skillOf.set(o.id, o.skillId);
      for (const [id, v] of p.variants) skillOf.set(id, v.set.skillId);
      chosen.push(...interleaveBySkill(p.due.map(([id]) => ({ id, skill: skillOf.get(id) || '' })), limit));
      if (!chosen.length) throw new LoopError(409, 'mixed-not-ready', '混合复习至少要有两个不同知识点同时到期：先把新学的两节各做一次回访，再回来交错练。');
    } else if (mode === 'set') {
      const setId = str(setIdRaw); const set = p.sets.find(s => s.id === setId);
      if (!set || p.retires.has(set.id)) throw new LoopError(409, 'practice-unavailable', '这套专项已完成、已暂不做或不存在。');
      const valid = set.items.filter(i => !p.flags.has(i.id)); const unanswered = valid.filter(i => !p.byItem.has(i.id)).map(i => i.id);
      if (!unanswered.length) throw new LoopError(409, 'practice-complete', valid.length ? '这套专项已完成；每道题现在按自己的回访时间出现在今日队列。' : '这套专项的题目均已停用。');
      chosen.push(...unanswered.slice(0, limit));
    } else {
      const order = new Map(p.originals.filter(o => LEARNED.has(o.nodeStatus)).map(o => [o.id, o.nodeStatus === '已学完' ? 0 : 1]));
      chosen.push(...[...p.checkable].sort((a, b) => (order.get(a.id)! - order.get(b.id)!) || a.subject.slug.localeCompare(b.subject.slug) || a.nodeId.localeCompare(b.nodeId) || a.key.localeCompare(b.key)).slice(0, limit).map(o => o.id));
    }
    const items = chosen.map(id => {
      const o = p.originals.find(o => o.id === id) || null; const v = o ? null : p.variants.get(id); const src: any = o || v!.item; const skill = p.skills.get(o ? o.skillId : v!.set.skillId)!; const st = p.states.get(id) || { ...INITIAL_STATE };
      return { itemId: id, itemVersion: o ? o.fingerprint : `${v!.set.id}:${v!.item.id}`, kind: o ? 'original' : 'variant', sourceLabel: o ? '原题' : 'AI 变式', angle: v ? v.item.angle : undefined, angleLabel: v ? ANGLE_LABEL[v.item.angle] : undefined, skillId: skill.id, targetSkill: skill.anchorText, subject: skill.subject.title, subjectSlug: skill.subject.slug, nodeId: skill.nodeId, nodeTitle: skill.nodeTitle, skillLabel: `${skill.subject.title} › ${skill.nodeTitle} › ${skill.anchorText}`, question: src.question, options: [...src.options], hint: questionHints(src.hints, src.options[src.correctIndex]), card: o ? o.card === true : false,
        difficulty: v?.item.difficulty || 'standard', rationale: v?.set.rationale, schedule: { reps: st.reps, ease: st.ease, intervalDays: st.intervalDays, dueAt: st.dueAt, lapses: st.lapses } };
    });
    const set = mode === 'set' ? p.sets.find(s => s.id === str(setIdRaw)) : undefined;
    return { sessionId: this.id(), mode, ...(set ? { setId: set.id, title: `${str(set.skill?.subject) || ''} · ${ANGLE_LABEL[set.items[0].angle]}专项` } : {}), ...(mode === 'mixed' ? { methodPrompt: true } : {}), items, remainingDue: mode === 'due' || mode === 'mixed' ? Math.max(0, p.due.length - items.length) : p.due.length, reason: items.length ? undefined : lesson ? '本节暂无可练的题，稍后再试。' : mode === 'due' ? '此刻没有到期项' : '已学内容中没有待检测的客观题' };
  }
  async answer(input: any) {
    const operationId = opId(input?.operationId); const opHash = hash(stable({ ...input, operationId: undefined }));
    return this.exclusive(async () => {
      const m = await this.readModel(); const prior = await this.findExisting(operationId, opHash, m); if (prior) return prior.result;
      const now = this.now(); const at = now.toISOString(); const itemId = str(input.itemId); const choice = input.choice; const confidence = input.confidence as Confidence;
      const p = await this.snapshot(); // fresh projections inside the same critical section
      const orig = p.originals.find(o => o.id === itemId); const variant = orig ? null : p.variants.get(itemId);
      if (!orig && !variant) throw new LoopError(409, 'item-disabled', '这个学习项已停用或已不存在。');
      if (orig) { if (orig.fingerprint !== input.itemVersion) throw new LoopError(409, 'source-changed', '原题已变更，本次不计入。'); }
      else { if (variant!.set.id !== str((input.itemVersion || '')).split(':')[0]) throw new LoopError(409, 'source-changed', '题组版本不符，本次不计入。'); if (p.flags.has(itemId)) throw new LoopError(409, 'item-disabled', '这道题已被报告有误并永久停用，不再计分或出题。'); if (p.retires.has(variant!.set.id)) throw new LoopError(409, 'item-disabled', '这套专项已暂不做，不再接受作答。'); }
      const item: LoopItem = orig || variant!.item; const skill = p.skills.get(orig ? orig.skillId : variant!.set.skillId);
      if (!skill) throw new LoopError(409, 'item-disabled', '所属课程已不存在。');
      if (!Number.isInteger(choice) || choice < 0 || choice >= item.options.length) throw new LoopError(400, 'invalid-choice', '选择的选项无效。');
      if (confidence !== 'sure' && confidence !== 'unsure') throw new LoopError(400, 'invalid-confidence', '请选择确定或有点犹豫。');
      const before = p.states.get(itemId) || { ...INITIAL_STATE }; const past = p.byItem.get(itemId) || [];
      // 答错后 10 分钟内允许立即重做：这不是新证据（掌握等级、结算、错题计数都跳过它），
      // 但事件照写——错题本要看到真实错因，调度也照这次作答推进，别把人卡在同一题上十分钟。
      const lastEvidence = past.length ? past[past.length - 1] : null;
      const elapsed = lastEvidence ? now.getTime() - Date.parse(lastEvidence.at) : Infinity;
      const retry = !!lastEvidence && !lastEvidence.correct && elapsed >= 0 && elapsed < RETRY_WINDOW_MS;
      if (past.length > 0 && !retry && (!before.dueAt || Date.parse(before.dueAt) > now.getTime())) throw new LoopError(409, 'not-due', '这一项还没到下次回访时间，刚才的作答已经被记录。');
      if (!past.length || before.dueAt === null) { if (orig && !LEARNED.has(orig.nodeStatus)) { /* a concrete due-only item can still be reviewed; new detection is limited to learned nodes in session selection */ } }
      const correct = choice === item.correctIndex;
      // 用了提示：这一题仍然判对，但**不算独立完成**——隔天按「犹豫」档排回访，
      // 事件里留 usedHint 给掌握等级（L2 而不是 L3）。提示不改变题目本身，也不改指纹。
      const usedHint = input?.usedHint === true;
      const graded = schedule(past.length ? before : INITIAL_STATE, correct, usedHint ? 'unsure' : confidence, at);
      // FSRS 并行写：以 SM-2 状态（没有旧 fsrs 时）或事件里的 fsrs 为起点，把这次复习写进事件。
      // 到期调度仍以 SM-2 为准——这一项只增加"双读"的写侧，不改任何既有 dueAt。
      const fsrsBefore = past.some(e => e.fsrs) ? replayFsrs(past) : fromSm2(before, past.length);
      const lastAt = past.length ? past[past.length - 1].at : null;
      const daysSinceLast = lastAt ? Math.max(0, (Date.parse(at) - Date.parse(lastAt)) / 86_400_000) : 0;
      const fsrsAfter = reviewFsrs(fsrsBefore, graded.grade, daysSinceLast);
      const revision = p.revision + 1; const result: any = { correct, correctChoice: item.correctIndex, explanation: item.explanation, grade: graded.grade, gradeLabel: graded.grade === 'again' ? '重来' : graded.grade === 'hard' ? '困难' : '良好', confidence, usedHint, retry, canRetry: !correct, dueAt: graded.dueAt, intervalMs: graded.intervalMs, previousDueAt: past.length ? before.dueAt : null, wasNew: past.length === 0, item: { itemId, itemVersion: orig ? orig.fingerprint : input.itemVersion, reps: graded.state.reps, ease: graded.state.ease, intervalDays: graded.state.intervalDays, dueAt: graded.dueAt, lapses: graded.state.lapses, mode: 'due' }, revision };
      // 解析只在作答后下发。只列出大纲里真实存在的直接前置。
      const nodes = p.subjects.find(subject => subject.slug === skill.subject.slug)?.nodes || [];
      const prerequisites = nodes.find(node => node.id === skill.nodeId)?.prerequisites || [];
      result.prerequisites = nodes.filter(node => node.id !== skill.nodeId && prerequisites.includes(node.id))
        .map(node => ({
          id: node.id, title: node.title, hasLesson: node.hasLesson,
          needsReview: p.weakSkills.some(candidate => candidate.subjectSlug === skill.subject.slug
            && candidate.nodeId === node.id && candidate.evidenceCount > 0
            && (candidate.level === 'high' || candidate.level === 'consolidate')),
        }));
      if (variant) {
        result.rationale = str(variant.set.rationale);
        if (!correct) result.errorHint = str(variant.item.errorHint);
      }
      const event: Fact = { version: 1, id: this.id(), operationId, opHash, type: 'review.answer', at, sessionId: str(input.sessionId), itemId, itemKind: orig ? 'original' : 'variant', itemVersion: orig ? orig.fingerprint : input.itemVersion, skillId: skill.id, skill: { ...skill }, skillKey: `${skill.subject.title} › ${skill.nodeTitle} › ${skill.anchorText}`, choice, confidence, correct, usedHint, ...(retry ? { retry: true } : {}), grade: graded.grade, fsrs: { s: fsrsAfter.s, d: fsrsAfter.d, rating: graded.grade }, correctChoice: item.correctIndex, explanation: item.explanation, question: item.question, options: [...item.options], ...(variant ? { setId: variant.set.id, angle: variant.item.angle } : {}), ...(result.errorHint ? { errorHint: result.errorHint } : {}), result };
      await this.append(event); return result;
    });
  }
  /**
   * 阅读留痕：同一门课的同一个节点，每天最多记一条。
   * 它只回答「读过没有」（掌握等级 L1）和估算学习时长；不给分、不改进度、不进回访队列。
   * 客户端在「停留 ≥30 秒且读到 80%」时调用一次，重复调用由这里按本地日期去重。
   */
  async lessonRead(input: any) {
    const subjectSlug = str(input?.subjectSlug);
    const nodeId = str(input?.nodeId).replace(/^node:/, '');
    if (!subjectSlug || !nodeId) throw new LoopError(400, 'invalid-target', '需要课程与节点。');
    const activeMs = Math.max(0, Math.min(6 * 3600_000, Math.round(Number(input?.activeMs) || 0)));
    return this.exclusive(async () => {
      const p = await this.snapshot();
      const subject = p.subjects.find((s: any) => s.slug === subjectSlug);
      const nodes = subject && Array.isArray(subject.nodes) ? subject.nodes : [];
      const row = nodes.find((n: any) => n.id === nodeId);
      if (!subject || !row) throw new LoopError(404, 'node-not-found', '这门课或这一节已不存在。');
      const now = this.now(); const at = now.toISOString();
      const localDay = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : ''; };
      const day = localDay(at);
      const seen = p.events.some(e => e.type === 'lesson.read' && e.subjectSlug === subjectSlug && e.nodeId === nodeId && localDay(str(e.at)) === day);
      if (seen) return { recorded: false, at };
      await this.append({ version: 1, id: this.id(), operationId: this.id(), type: 'lesson.read', at, subjectSlug, nodeId, nodeTitle: row.title, activeMs } as Fact);
      return { recorded: true, at, activeMs };
    });
  }
  /** 课程 + 节点必须真的在当前学习区里；复述不依赖题库，所以只查大纲，不查 skill。 */
  private findRecallNode(p: any, input: any) {
    const subjectSlug = str(input?.subjectSlug);
    const nodeId = str(input?.nodeId).replace(/^node:/, '');
    const subject = Array.isArray(p?.subjects) ? p.subjects.find((s: any) => s && s.slug === subjectSlug) : null;
    if (!subject) throw new LoopError(404, 'subject-not-found', '这门课不在当前学习区里，刷新课程后再试。');
    const node = Array.isArray(subject.nodes) ? subject.nodes.find((n: any) => n && n.id === nodeId) : null;
    if (!node) throw new LoopError(404, 'node-not-found', '这一节不在当前大纲里，刷新课程后再试。');
    return { subjectSlug: subject.slug as string, nodeId: node.id as string, subject: String(subject.title || ''), nodeTitle: String(node.title || node.id) };
  }
  /**
   * 闭卷复述：读完一节，闭卷写一两句，再自评三档。
   * `op:'view'` 只读这一节上一次的复述与下次时间；`op:'submit'` 才写事件。
   * 复述不改课程进度、不进选择题队列，也不做机器判分——文字是留给教练与自己的证据。
   */
  async recall(input: any) {
    const op = str(input?.op);
    if (op === 'view') {
      const p = await this.snapshot();
      const node = this.findRecallNode(p, input);
      const record = p.recall.get(recallKey(node.subjectSlug, node.nodeId)) || null;
      const dueAt = record && record.state.dueAt ? record.state.dueAt : null;
      return {
        ...node, dueAt,
        last: record ? { at: record.at, grade: record.grade, gradeLabel: RECALL_GRADE_LABEL[record.grade], text: record.text, dueAt, reps: record.state.reps, intervalDays: record.state.intervalDays } : null,
        available: !dueAt || Date.parse(dueAt) <= this.now().getTime(),
      };
    }
    if (op !== 'submit') throw new LoopError(400, 'invalid-recall-op', '复述接口只接受 view 或 submit。');
    const operationId = opId(input?.operationId); const opHash = hash(stable({ ...input, operationId: undefined }));
    return this.exclusive(async () => {
      const m = await this.readModel(); const prior = await this.findExisting(operationId, opHash, m); if (prior) return prior.result;
      const p = await this.snapshot();
      const node = this.findRecallNode(p, input);
      const text = str(input?.text);
      if (text.length < 20 || text.length > 600) throw new LoopError(400, 'invalid-recall-text', '复述写 20–600 字：用一两句话说清这一节到底在讲什么。');
      const grade = input?.grade as RecallGrade;
      if (!RECALL_GRADES.includes(grade)) throw new LoopError(400, 'invalid-recall-grade', '请选择能讲清楚、讲得磕绊或想不起来。');
      const key = recallKey(node.subjectSlug, node.nodeId); const before = p.recall.get(key) || null;
      const now = this.now(); const at = now.toISOString();
      if (before && before.state.dueAt && Date.parse(before.state.dueAt) > now.getTime()) throw new LoopError(409, 'not-due', '这一节还没到下次复述时间，刚才那次已经记下了。');
      const graded = recallSchedule(before ? before.state : INITIAL_STATE, grade, at);
      const result: any = {
        ...node, grade, gradeLabel: RECALL_GRADE_LABEL[grade], text, at, dueAt: graded.dueAt, intervalMs: graded.intervalMs,
        previousDueAt: before && before.state.dueAt ? before.state.dueAt : null, wasNew: !before,
        reps: graded.state.reps, ease: graded.state.ease, intervalDays: graded.state.intervalDays, lapses: graded.state.lapses, revision: p.revision + 1,
      };
      await this.append({
        version: 1, id: this.id(), operationId, opHash, type: 'recall.submit', at,
        subjectSlug: result.subjectSlug, nodeId: result.nodeId, subject: result.subject, nodeTitle: result.nodeTitle,
        skillKey: `${result.subject} › ${result.nodeTitle}`, grade, text,
        dueAt: graded.dueAt, reps: graded.state.reps, ease: graded.state.ease, intervalDays: graded.state.intervalDays, lapses: graded.state.lapses, result,
      });
      return result;
    });
  }
  async flag(input: any) {
    const operationId = opId(input?.operationId); const opHash = hash(stable({ ...input, operationId: undefined }));
    return this.exclusive(async () => {
      const m = await this.readModel(); const prior = await this.findExisting(operationId, opHash, m); if (prior) return prior.result;
      const itemId = str(input.itemId); const v = m.variants.get(itemId); if (!v) throw new LoopError(404, 'item-not-found', '只能反馈 AI 变式题的问题。');
      const reason = input.reason as FlagReason; if (!FLAG_REASONS.includes(reason)) throw new LoopError(400, 'invalid-reason', '请选择反馈原因。');
      const note = str(input.note); if (note.length > 300) throw new LoopError(400, 'note-too-long', '补充说明不超过 300 字。');
      const first = m.flags.get(itemId); if (first) return { itemId, disabled: true, reason: first.reason, note: str(first.note), at: first.at, already: true };
      const revision = m.events.length + 1; const result = { itemId, setId: v.set.id, disabled: true, reason, note, at: this.now().toISOString(), already: false, revision };
      await this.append({ version: 1, id: this.id(), operationId, opHash, type: 'practice.flag', at: result.at, itemId, setId: v.set.id, reason, note, result }); return result;
    });
  }
  async retire(input: any) {
    const operationId = opId(input?.operationId); const opHash = hash(stable({ ...input, operationId: undefined }));
    return this.exclusive(async () => {
      const m = await this.readModel(); const prior = await this.findExisting(operationId, opHash, m); if (prior) return prior.result;
      const setId = str(input.setId); if (!safeId(setId, /^set_[a-z0-9_]+$/)) throw new LoopError(400, 'invalid-set', '题组编号格式无效。');
      const set = m.sets.find(s => s.id === setId); if (!set) throw new LoopError(404, 'set-not-found', '这套专项不复存在。');
      const first = m.retires.get(setId); if (first) return { setId, retired: true, already: true, at: first.at };
      const at = this.now().toISOString(); const result = { setId, retired: true, already: false, at, revision: m.events.length + 1 };
      await this.append({ version: 1, id: this.id(), operationId, opHash, type: 'practice.retire', at, setId, result }); return result;
    });
  }
  /** Used by the publish tool and directly by integration tests. */
  async publish(input: any) {
    return this.exclusive(async () => {
      const p = await this.snapshot(); const skillId = str(input?.skillId); const skill = p.skills.get(skillId); if (!skill) throw new LoopError(400, 'unknown-skill', '目标技能不存在于当前工作区的课程中，请用概览返回的 skillId。');
      const evidence = p.effective.filter(e => [...skill.originalItemIds, ...[...p.variants.values()].filter(v => v.set.skillId === skillId && !p.flags.has(v.item.id)).map(v => v.item.id)].includes(e.itemId)); if (!evidence.length) throw new LoopError(400, 'no-evidence', '该技能还没有任何有效证据，不能凭猜测出专项题；先完成课程客观题。');
      const open = p.openSets.find(s => s.skillId === skillId); if (open) throw new LoopError(409, 'practice-open', `该技能已有进行中的题组 ${open.id}，请先继续或暂不做它，不要重复发布。`);
      const rationale = str(input.rationale); if (!rationale || rationale.length > 800) throw new LoopError(400, 'invalid-rationale', 'rationale 不能为空且不超过 800 字。');
      const origIds = Array.isArray(input.sourceQuestionIds) ? input.sourceQuestionIds.filter((x: unknown) => typeof x === 'string') : []; if (!origIds.length || origIds.some((id: string) => !skill.originalItemIds.includes(id))) throw new LoopError(400, 'invalid-source', 'sourceQuestionIds 必须来自该技能的原题编号。');
      const sameSkillSets = p.sets.filter(s => s.skillId === skillId && !p.retires.has(s.id));
      const existing = sameSkillSets.flatMap(s => s.items.map(i => i.question));
      const originals = p.originals.filter(o => o.skillId === skillId);
      const checked = validatePractice({ items: input.items as VariantDraft[], originalQuestions: originals.map(o => o.question), existingQuestions: existing });
      if (!checked.ok) throw new LoopError(400, 'practice-invalid', checked.errors.join('；'));
      if (checked.items.some(i => i.angle === 'target-error') && !rationale) throw new LoopError(400, 'invalid-angle', '缺少具体错因依据。');
      const stamp = this.now(); const setId = `set_${stamp.getTime().toString(36)}_${randomBytes(4).toString('hex')}`;
      const items: Variant[] = checked.items.map((it, i) => ({ ...it, id: `${setId}:${i + 1}`, kind: 'variant', setId, angle: it.angle as any, question: str(it.question), options: it.options.map(str), explanation: str(it.explanation), ...(str(it.misconception) ? { misconception: str(it.misconception) } : {}), ...(str(it.errorHint) ? { errorHint: str(it.errorHint) } : {}) }));
      const set: PracticeSet = { version: 1, id: setId, skillId, skill: { title: skill.anchorText, anchor: skill.anchorText, subject: skill.subject.title, subjectSlug: skill.subject.slug, nodeId: skill.nodeId, nodeTitle: skill.nodeTitle, question: skill.question }, rationale, createdAt: stamp.toISOString(), sourceQuestionIds: origIds, items };
      const dir = path.join(this.dir, 'practice'); await fs.mkdir(dir, { recursive: true }); const target = path.join(dir, `${setId}.json`); const temp = path.join(dir, `.${setId}.${randomUUID()}.tmp`);
      try { await fs.writeFile(temp, JSON.stringify(set, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); try { await fs.access(target); throw new LoopError(409, 'set-exists', '题组编号已存在，未覆盖。'); } catch (e: any) { if (e?.code !== 'ENOENT') throw e; } await fs.rename(temp, target); } catch (e) { try { await fs.unlink(temp); } catch {} throw e; }
      return { setId, count: items.length, targetSkill: skill.anchorText, message: '题组已发布。回到「今日」开始专项练习；首次作答后每道变式会按自己的表现进入回访。' };
    });
  }
}
const stores = new Map<string, LoopStore>();
export function storeForWorkspace(workspace: string): LoopStore {
  const key = path.resolve(workspace); let s = stores.get(key); if (!s) { s = new LoopStore({ workspace: key }); stores.set(key, s); } return s;
}
