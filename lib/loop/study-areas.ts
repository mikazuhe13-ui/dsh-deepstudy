/**
 * 学习区目录（学习助手 · 学习区不再选工作区）
 *
 * 学习区的空白对话在宿主新对话 hero 上显示「选择学习区」而不是「选择工作区」。
 * 选的是**学习区目录**（本机上的一个文件夹）：它决定学习数据（学习画像、课程、题库、
 * 复习卡、学习模式）保存在哪里，也决定这条学习对话的 cwd。它不是宿主工作区。
 *
 * 工作区用来工作，学习区用来学习：这里不读写宿主的 workspaceRegistry，也不把学习区目录或
 * 学习会话登记进宿主工作区；学习区目录只来自「默认学习区 + 本插件登记表（study-dirs.json）」。
 *
 *   POST { op: 'area-new' }                   建一条空白学习对话（答疑模式预设，cwd = 当前学习区目录）
 *   POST { op: 'area-dirs' }                  列出学习区目录（当前目录 + 登记过的目录）
 *   POST { op: 'area-dir-add', dir }          把一个已存在的文件夹登记为学习区目录
 *   POST { op: 'area-choose', sessionId, dir } 选好学习区目录（只绑定目录与改标题，不自动发消息）
 *   POST { op: 'areas' }                      当前学习区里的科目摘要（给上下文与旧客户端用）
 *
 * 宿主只有在 hero 且 chipTitle 已知（会话挂在已登记的工作区）时才放弃 inert 输入条；
 * 学习会话不属于任何宿主工作区，但它本来就有自己的 cwd 和输入框。选好学习区目录只做三件事：
 * 记住目录、把会话 cwd 落到该目录（换目录就新建一条）、把标题改成「学习区 · 目录名」。
 * **不**往对话里注入可见消息、**不**替用户发开场白（followup）——学习区上下文改由系统提示
 * （studyAreaPromptForSession，按会话 cwd 每轮组装）带给模型，第一条消息由用户自己发。
 * 不修改宿主，不把学习会话塞进工作区列表。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { readLibrary } from '../library.ts';
import { openAskSession } from '../ask/session.ts';
import { routeError } from '../route-envelope.ts';
import { isDefaultStudyWorkspace, readStudyAreaRegistry, resolveWorkspace, studyAreaRegistryFile } from '../workspace.ts';
import type { LoopRouteServices } from './routes.ts';

/** 新建的空白学习对话的标题；选定学习区目录后会改成「学习区 · 目录名」。 */
export const STUDY_AREA_PLACEHOLDER_TITLE = '新的学习对话';
const NO_WORKSPACE = '没找到学习工作区：请先在插件配置或 deepstudy-config.yaml 里设置 workspace。';

/** 只把上下文里真正要用的字段递给服务端（不把整份 library 塞进列表）。 */
export interface StudyAreaSummary {
  slug: string;
  name: string;
  goal: string;
  status: string;
  continueNode: string;
}

/** 一个可被选择的学习区目录。 */
export interface StudyAreaDirectory {
  path: string;
  name: string;
  current: boolean;
  isDefault: boolean;
  exists: boolean;
  canCreate: boolean;
  createdAt?: number;
  /** 这个学习区里已经建好的科目目录数（只看 .learning/subjects 的一级目录，给侧栏分组做学习信息用）。 */
  subjects: number;
}

function countAreaSubjects(dir: string): number {
  try {
    return fs.readdirSync(path.join(dir, '.learning', 'subjects'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).length;
  } catch { return 0; }
}

/** 从学习库快照里取科目列表：坏掉的科目（不在 subjects 里）不显示，也不拖垮其余科目。 */
export function studyAreasFromLibrary(library: unknown): StudyAreaSummary[] {
  const subjects = library && typeof library === 'object' ? (library as any).subjects : undefined;
  if (!Array.isArray(subjects)) return [];
  const areas: StudyAreaSummary[] = [];
  for (const subject of subjects) {
    if (!subject || typeof subject !== 'object') continue;
    const slug = typeof subject.slug === 'string' ? subject.slug.trim() : '';
    const name = typeof subject.name === 'string' ? subject.name.trim() : '';
    if (!slug || !name) continue;
    const continueId = typeof subject.continue_node === 'string' ? subject.continue_node : '';
    const nodes = Array.isArray(subject.nodes) ? subject.nodes : [];
    const node = continueId ? nodes.find((n: any) => n && (n.id === continueId || n.number === continueId)) : undefined;
    areas.push({
      slug,
      name,
      goal: typeof subject.goal === 'string' ? subject.goal.trim() : '',
      status: typeof subject.status === 'string' ? subject.status.trim() : '',
      continueNode: node && typeof node.title === 'string' ? node.title.trim() : '',
    });
  }
  return areas;
}

/* ------------------------------------------------------------------ */
/* 学习区目录注册表：<DSH_HOME>/deepstudy/study-dirs.json               */
/* ------------------------------------------------------------------ */

const STUDY_DIRS_VERSION = 1;
const MAX_STUDY_DIRS = 24;

export function studyDirsFile(): string {
  return studyAreaRegistryFile();
}

/** 规范成绝对路径（去掉末尾分隔符与 `.`）；无效值返回空串。 */
export function normalizeStudyDir(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!raw || raw.length > 1000 || raw.includes('\0')) return '';
  if (!path.isAbsolute(raw)) return '';
  try { return path.resolve(raw); } catch { return ''; }
}

function dirKey(dir: string): string {
  return process.platform === 'win32' ? dir.toLowerCase() : dir;
}

export function sameStudyDir(a: string, b: string): boolean {
  const left = normalizeStudyDir(a);
  const right = normalizeStudyDir(b);
  return Boolean(left && right) && dirKey(left) === dirKey(right);
}

function dirExists(dir: string): boolean {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

/**
 * 一个目录是否是已知的学习区：当前安装器配置的默认学习区，或登记表里选过的目录。
 * 普通项目目录不算。返回值是规范化后的目录（大小写比较遵循平台），无效则返回空串。
 */
export function knownStudyAreaDir(value: unknown): string {
  const dir = normalizeStudyDir(value);
  if (!dir) return '';
  if (sameStudyDir(dir, resolveWorkspace())) return dir;
  return readStudyDirRegistry().some((existing) => sameStudyDir(existing, dir)) ? dir : '';
}

/**
 * 一条会话所属的学习区目录。
 *
 * 学习区会话在创建时把 meta.cwd 设成目录（与宿主工作区的会话一样）。读取时只看这个 cwd，
 * 不再看后来别处改成什么全局默认目录。老会话没记 cwd，或 cwd 是普通项目目录时，才回退。
 */
export function sessionStudyArea(session: unknown): string {
  const source = session && typeof session === 'object' ? session as any : null;
  const inner = source?.session && typeof source.session === 'object' ? source.session : source;
  const raw = inner?.header?.cwd ?? inner?.cwd ?? '';
  const cwd = normalizeStudyDir(raw);
  if (!cwd) return '';
  if (sameStudyDir(cwd, resolveWorkspace())) return cwd;
  if (readStudyDirRegistry().some(existing => sameStudyDir(existing, cwd))) return cwd;
  if (typeof inner?.id === 'string' && /^deepstudy-/.test(inner.id)
      && removedStudyAreas().some(existing => sameStudyDir(existing, cwd))) return cwd;
  return '';
}

/** 会话级工作区：优先用这条会话自己的学习区目录；没有绑定时才回退到默认目录。 */
export function resolveSessionWorkspace(
  session: unknown,
  fallback: string = resolveWorkspace(),
): string {
  return sessionStudyArea(session) || fallback;
}

/** 菜单里显示的名字：文件夹名；盘符根目录没有名字时退回完整路径。 */
export function studyAreaDirName(dir: string): string {
  const normalized = normalizeStudyDir(dir) || String(dir || '').trim();
  if (isDefaultStudyWorkspace(normalized)) return '默认学习区';
  const base = path.basename(normalized);
  return base || normalized;
}

function readStudyDirRegistry(): string[] {
  const parsed = readStudyAreaRegistry();
  const list = Array.isArray(parsed?.dirs) ? parsed.dirs : [];
  const dirs: string[] = [];
  for (const item of list) {
    const dir = normalizeStudyDir(item);
    if (!dir) continue;
    if (dirs.some((existing) => dirKey(existing) === dirKey(dir))) continue;
    dirs.push(dir);
  }
  return dirs;
}

function removedStudyAreas(): string[] {
  const removed = readStudyAreaRegistry().removedDirs;
  return Array.isArray(removed) ? removed.map(normalizeStudyDir).filter(Boolean) : [];
}

function writeStudyDirRegistry(
  dirs: string[],
  defaultDir = readStudyAreaRegistry().defaultDir,
  removedDirs = removedStudyAreas(),
): void {
  const file = studyDirsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ version: STUDY_DIRS_VERSION, dirs, defaultDir, ...(removedDirs.length ? { removedDirs } : {}) }, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
}

/** 登记一个学习区目录（已登记则原地不动）。 */
export function rememberStudyAreaDir(dir: string): void {
  const normalized = normalizeStudyDir(dir);
  if (!normalized) return;
  const dirs = readStudyDirRegistry();
  if (dirs.some((existing) => dirKey(existing) === dirKey(normalized))) return;
  dirs.push(normalized);
  writeStudyDirRegistry(dirs.slice(-MAX_STUDY_DIRS));
}

/** 从学习区登记表里移除一个目录（只取消登记，不动文件夹里的任何数据）；返回是否真的移除了。 */
export function removeStudyAreaDir(dir: string): boolean {
  const normalized = normalizeStudyDir(dir);
  if (!normalized) return false;
  const dirs = readStudyDirRegistry();
  const next = dirs.filter((existing) => dirKey(existing) !== dirKey(normalized));
  if (next.length === dirs.length) return false;
  const retired = removedStudyAreas();
  if (!retired.some(existing => sameStudyDir(existing, normalized))) retired.push(normalized);
  writeStudyDirRegistry(next, undefined, retired);
  return true;
}

/**
 * 菜单列出的学习区目录：当前目录在前，其后是登记过的学习区目录（纯本插件自己的列表，不读宿主工作区）。
 */
export function listStudyAreaDirs(current: string, defaultDir: string = resolveWorkspace()): StudyAreaDirectory[] {
  const ordered: string[] = [];
  const push = (value: unknown) => {
    const dir = normalizeStudyDir(value);
    if (!dir) return;
    if (ordered.some((existing) => dirKey(existing) === dirKey(dir))) return;
    ordered.push(dir);
  };
  push(defaultDir);
  for (const dir of readStudyDirRegistry()) push(dir);
  return ordered.map((dir) => {
    let stat: fs.Stats | undefined;
    try { stat = fs.statSync(dir); } catch { /* 目录可能已被移走 */ }
    const exists = stat?.isDirectory() === true;
    const createdAt = stat?.isDirectory() && stat.birthtimeMs > 0 ? stat.birthtimeMs : undefined;
    return {
      path: dir,
      name: studyAreaDirName(dir),
      current: sameStudyDir(current, dir),
      isDefault: sameStudyDir(defaultDir, dir),
      exists,
      canCreate: !stat && isDefaultStudyWorkspace(dir),
      createdAt,
      subjects: exists ? countAreaSubjects(dir) : 0,
    };
  });
}

/* ------------------------------------------------------------------ */
/* 消息文案                                                            */
/* ------------------------------------------------------------------ */

/** 学习区标题：与宿主工具区分的独立前缀，不占用「答疑 · …」的答疑会话识别。 */
export function studyAreaTitle(dir: string): string {
  return `学习区 · ${studyAreaDirName(dir)}`;
}

/** 选好学习区目录后第一次注入的上下文（inject 到 next-step 桶，不显示为一条用户消息）。 */
export function studyAreaContextMessage(dir: string, subjects: StudyAreaSummary[] = []): string {
  const normalized = normalizeStudyDir(dir) || String(dir || '').trim();
  const name = studyAreaDirName(normalized);
  const lines: string[] = [];
  lines.push(`【学习区】这条对话在学习区目录「${name}」（${normalized}）里进行：这里是学习助手的学习区，不是宿主工作区项目。学习数据（学习画像、课程、题库、复习卡与学习模式）都保存在这个目录对应的学习库里——学习区目录就是这些数据的保存位置。`);
  if (subjects.length > 0) {
    lines.push('- 这个学习区里已有的科目：');
    for (const subject of subjects.slice(0, 12)) {
      const detail: string[] = [];
      if (subject.status) detail.push(subject.status);
      if (subject.goal) detail.push(`目标：${subject.goal}`);
      if (subject.continueNode) detail.push(`继续到「${subject.continueNode}」`);
      lines.push(`  · ${subject.name}${detail.length ? `（${detail.join('；')}）` : ''}`);
    }
  } else {
    lines.push('- 这个学习区里还没有科目。');
  }
  lines.push('请以这个学习区目录里的学习资料为范围；需要时先用学习助手工具读取学习画像、课程、题库与复习卡，不要凭空编造资料。');
  return lines.join('\n');
}

/** 系统提示里学习区上下文段的名字与排序（跟在「学习模式」之后）。 */
export const STUDY_AREA_SECTION = 'deepstudy:study-area';
export const STUDY_AREA_ORDER = 10251;

/**
 * systemPrompt section 的 text 回调：按会话自己的 cwd 判断它是否在学习区里，是就返回学习区上下文
 * （目录、已有科目）。共享记忆改由 `teachingMemoryPromptForSession` 按场景精选后单独注入，
 * 这一段不再重复带整份记忆。只认本插件建的学习会话（deepstudy- 前缀），
 * 普通宿主对话不注入任何内容；任何异常都返回空串。
 */
export function studyAreaPromptForSession(session: unknown): string {
  try {
    const outer = session && typeof session === 'object' ? (session as any) : null;
    const inner = outer?.session && typeof outer.session === 'object' ? outer.session : outer;
    const rawId = typeof session === 'string' ? session : (typeof inner?.id === 'string' ? inner.id : '');
    const id = rawId.trim();
    if (!id || !/^deepstudy-/.test(id)) return '';
    const dir = sessionStudyArea(inner);
    if (!dir) return '';
    const subjects = readAreaSubjects(dir);
    return studyAreaContextMessage(dir, subjects);
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

function areaError(view: any, fallback: string): Response {
  return Response.json({
    ok: false,
    error: {
      code: view?.error?.code ?? 'area-unavailable',
      message: view?.error?.message ?? view?.reason ?? fallback,
      ...(view?.sessionId ? { sessionId: view.sessionId } : {}),
    },
    available: view?.available ?? false,
  }, { status: 503 });
}

/** 侧栏使用学习预设，其余学习区入口沿用答疑预设。两者都不发送开场消息。 */
async function newAreaSession(workspace: string, services: LoopRouteServices, body: any): Promise<Response> {
  const desk = body.surface === 'desk';
  const linked = desk && typeof body.subjectSlug === 'string' && body.subjectSlug.trim()
    && typeof body.nodeId === 'string' && body.nodeId.trim();
  const view: any = await openAskSession({
    workspace,
    agentPresets: services.agentPresets,
    agents: services.agents,
    sessionTitle: services.sessionTitle,
    agentDefaultModel: services.agentDefaultModel,
    llm: services.llm,
    createId: () => `deepstudy-${desk ? 'desk' : 'area'}-${randomUUID()}`,
    ...(desk ? { nativeComposer: true, agentPreset: 'learning' } : {}),
    titlePrefix: '',
    kickoff: '',
  }, linked ? { subject: body.subject, subjectSlug: body.subjectSlug, nodeId: body.nodeId, node: body.node }
    : { subject: STUDY_AREA_PLACEHOLDER_TITLE });
  if (!view.ok) return areaError(view, '学习对话暂时建不出来，请稍后再试。');
  return Response.json({ ok: true, data: { op: 'new', available: true, sessionId: view.sessionId, title: view.title ?? STUDY_AREA_PLACEHOLDER_TITLE, renamed: view.renamed ?? false, dir: workspace } });
}

/** 登记一个已存在的学习区目录（只记在本插件自己的登记表里，不动宿主工作区）。 */
async function addStudyDir(workspace: string, body: any): Promise<Response> {
  const dir = normalizeStudyDir(body?.dir);
  if (!dir) return routeError(400, 'dir-invalid', '请选择一个本机上的文件夹作为学习区目录');
  if (!dirExists(dir)) return routeError(400, 'dir-not-found', '这个学习区目录不存在或无法访问，请重新选择');
  try {
    rememberStudyAreaDir(dir);
  } catch (error) {
    return routeError(500, 'dir-save-failed', `学习区目录暂时记不住：${error instanceof Error ? error.message : String(error)}`);
  }
  return Response.json({ ok: true, data: { dirs: listStudyAreaDirs(workspace), dir, name: studyAreaDirName(dir) } });
}

function readAreaSubjects(dir: string): StudyAreaSummary[] {
  try { return studyAreasFromLibrary(readLibrary({ workspace: dir, isolateBrokenSubjects: true })); } catch { return []; }
}

/**
 * 选好学习区目录（只绑定，不自动发任何消息）。
 *
 * - 目录就是这条会话当前的学习区：在线会话原地改标题即可，不注入可见消息、不发开场白。
 * - 选了另一个目录：旧会话留在原学习区不动，在目标目录新建一条空白学习会话（已打开），旧空白占位由客户端收起。
 * - 学习区上下文由系统提示段（studyAreaPromptForSession）按 cwd 每轮带给模型，第一条消息始终由用户自己发。
 * - 每个会话的目录由 cwd 决定，这里不再把任何目录写成全局 workspace。
 */
async function chooseAreaDir(workspace: string, body: any, services: LoopRouteServices): Promise<Response> {
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!sessionId || sessionId.length > 200) return routeError(400, 'session-required', '缺少会话标识，无法选择学习区');
  // 只允许把本插件建的学习会话（deepstudy- 前缀）绑定到学习区。
  if (!/^deepstudy-/.test(sessionId)) return routeError(400, 'session-not-learning', '只有学习区的对话才能选择学习区');

  const dir = normalizeStudyDir(body?.dir);
  if (!dir) return routeError(400, 'dir-required', '请先选择一个学习区目录');
  if (!dirExists(dir) && !(isDefaultStudyWorkspace(dir) && knownStudyAreaDir(dir))) {
    return routeError(400, 'dir-not-found', '这个学习区目录不存在或无法访问，请重新选择');
  }

  const name = studyAreaDirName(dir);
  try { rememberStudyAreaDir(dir); } catch { /* 登记表写不进不影响本次选择 */ }

  const agents = services.agents;
  const live = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
  const sessionDir = live?.session ? resolveSessionWorkspace(live.session, workspace) : workspace;
  const switched = Boolean(live) && !sameStudyDir(dir, sessionDir);
  if (!switched && live) {
    let renamed = false;
    try {
      const titleService = services.sessionTitle;
      const session = live.session;
      if (session && titleService && typeof titleService.rename === 'function') {
        titleService.rename(session, studyAreaTitle(dir));
        renamed = true;
      }
    } catch { renamed = false; }
    return Response.json({ ok: true, data: { op: 'choose', dir, name, sessionId, started: false, resumed: false, switched: false, renamed } });
  }

  // 新建一条空白学习会话（不注入可见消息、不发开场白，hero 留着等用户自己输入第一句话）。
  // 旧空白会话由客户端收起；其他学习区的会话与配置完全不动。
  const view: any = await openAskSession({
    workspace: dir,
    agentPresets: services.agentPresets,
    agents,
    sessionTitle: services.sessionTitle,
    agentDefaultModel: services.agentDefaultModel,
    llm: services.llm,
    createId: () => `deepstudy-area-${randomUUID()}`,
    titlePrefix: '',
    kickoff: '',
    readMemory: () => '',
  });
  if (!view.ok) return areaError(view, '学习区对话暂时打不开，请稍后再试。');
  let renamed = false;
  if (view.sessionId) {
    try {
      const titleService = services.sessionTitle;
      const fresh = agents && typeof agents.get === 'function' ? agents.get(view.sessionId) : undefined;
      const session = fresh?.session;
      if (session && titleService && typeof titleService.rename === 'function') {
        titleService.rename(session, studyAreaTitle(dir));
        renamed = true;
      }
    } catch { /* 标题失败不影响会话 */ }
  }
  return Response.json({ ok: true, data: { op: 'choose', dir, name, sessionId: view.sessionId, replaced: sessionId, started: false, resumed: true, switched, renamed } });
}

/** `POST /api/deepstudy/loop/area` 的路由体。 */
export async function studyAreaRoute(workspace: string, body: any, services: LoopRouteServices = {}): Promise<Response> {
  const op = body?.op;
  if (op === 'area-choose') return await chooseAreaDir(workspace, body, services);
  if (op === 'area-dir-add') return await addStudyDir(workspace, body);
  if (op === 'area-dir-default') {
    const dir = normalizeStudyDir(body?.dir);
    if (!dir || !knownStudyAreaDir(dir)) return routeError(400, 'area-invalid', '请先添加要设为默认的学习区。');
    if (sameStudyDir(dir, workspace)) {
      return Response.json({ ok: true, data: { dirs: listStudyAreaDirs(dir, dir), current: dir } });
    }
    if (!dirExists(dir) && !isDefaultStudyWorkspace(dir)) return routeError(400, 'dir-not-found', '请选一个可访问的学习区目录。');
    const dirs = readStudyDirRegistry().filter(existing => !sameStudyDir(existing, dir) && !sameStudyDir(existing, workspace));
    try { writeStudyDirRegistry([...dirs.slice(-(MAX_STUDY_DIRS - 2)), workspace, dir], dir); } catch (error) {
      return routeError(500, 'dir-save-failed', `默认学习区暂时不能保存：${error instanceof Error ? error.message : String(error)}`);
    }
    return Response.json({ ok: true, data: { dirs: listStudyAreaDirs(dir, dir), current: dir } });
  }
  if (op === 'area-dir-remove') {
    const dir = normalizeStudyDir(body?.dir);
    if (!dir) return routeError(400, 'dir-invalid', '请选择要移除的学习区目录');
    if (sameStudyDir(dir, workspace)) return routeError(400, 'dir-default', '请先把另一个学习区设为默认，再移除这个学习区。');
    try { removeStudyAreaDir(dir); } catch (error) {
      return routeError(500, 'dir-save-failed', `学习区目录暂时移不掉：${error instanceof Error ? error.message : String(error)}`);
    }
    return Response.json({ ok: true, data: { dirs: listStudyAreaDirs(workspace), current: workspace, removed: dir, name: studyAreaDirName(dir) } });
  }
  const requested = normalizeStudyDir(body?.area ?? body?.dir);
  const requestedKnown = requested ? knownStudyAreaDir(requested) : '';
  if (requested && !requestedKnown) return routeError(400, 'area-invalid', '这个目录还不是已登记的学习区，请重新选择。');
  if (op === 'area-new') {
    const dir = requestedKnown || workspace;
    if (!dir) return routeError(500, 'no-workspace', NO_WORKSPACE);
    if (requestedKnown) { try { rememberStudyAreaDir(dir); } catch { /* 缓存写不进不阻塞建会话 */ } }
    return await newAreaSession(dir, services, body);
  }
  if (op === 'area-dirs') {
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    const live = sessionId && services.agents && typeof services.agents.get === 'function' ? services.agents.get(sessionId) : undefined;
    const current = live?.session ? resolveSessionWorkspace(live.session, workspace) : (requestedKnown || workspace);
    return Response.json({ ok: true, data: { dirs: listStudyAreaDirs(current, workspace), current } });
  }
  if (op === 'areas') {
    try {
      const subjects = readAreaSubjects(requestedKnown || workspace);
      return Response.json({ ok: true, data: { areas: subjects } });
    } catch (error) {
      return routeError(500, 'library-unavailable', `学习库暂时读不出来：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return routeError(400, 'unknown-area-op', '未知的学习区操作');
}
