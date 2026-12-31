/**
 * 笔记 Markdown 保真门控 —— 无 DOM、无网络、无全局状态、同步；不依赖具体编辑器。
 *
 * 设计意图：Markdown 是唯一持久格式，视觉编辑器只是表面。只有当前引擎能把一份
 * Markdown 逐字（严格字符串相等）往返时，才允许把该稿交给视觉编辑；否则留在源文
 * 编辑，并在保存时使用用户看得见的精确文本。本文件与具体引擎/库无关，roundTrip
 * 由集成层注入（同步的 parse+serialize）。
 *
 * 约定：
 * - 不做任何 trim、BOM 去除、CRLF 归一、Unicode 归一或转义规整；比较一律 ===。
 * - roundTrip 必须是同步函数，输入/输出均为 Markdown 字符串。
 * - 任何回抛、非字符串返回值或无法确认的情况都 fail-closed：入口判为 'source'，
 *   保存门控返回 { ok: false, reason: 'unstable-markdown' }。
 * - edited 只有严格为 true 才表示正文被编辑过；否则（未编辑/标题-only）永远采用原文。
 * - source + edited：精确保存 draft，不调用 roundTrip。
 * - visual + edited：要求第二次严格往返 roundTrip(draft) === draft 才保存 draft。
 * - 本模块不预判图片、原始 HTML、脚本或扩展语法是否“安全”或可否解析；只比较字符串。
 *   Markdown 的解析/消毒/XSS/外链安全由集成层负责。
 * - 源文回写 notesApplySourceEdit 独立于上述门控：它不调用 roundTrip，只按 textarea 的
 *   LF 视图把一次连续修改映回 raw；不会把“原文能显示”当作“保存不丢”的证据。
 *
 * 局限（不要超出证据宣称）：
 * 1. 入口严格相等 + 保存前 draft 严格往返，只能说明原稿与最终稿各自是当前引擎的
 *    往返定点；不能证明一次局部视觉编辑之后，未触及的段落/字符仍逐字未变。引擎
 *    仍可能重新序列化整篇，而 roundTrip(draft) === draft 依旧成立。要证明局部
 *    保真，需要编辑映射、逐段对比等额外证据，本门控不提供这种保证。
 * 2. 不验证 Markdown 语义、不判断渲染结果是否等价、不做安全过滤/消毒。
 * 3. 不读写笔记 API、fetch、DOM、storage；只调用注入的 roundTrip 并返回普通对象。
 */

/**
 * 入口判定：只有 roundTrip(source) 严格 === source 才返回 'visual'；否则 'source'。
 * 空串也走同一规则：仅在 roundTrip('') === '' 时默认 visual。
 * 非字符串原稿、缺失/非函数 roundTrip、回抛或非字符串结果均 fail-closed 为 'source'。
 */
function notesFidelityMode(source, roundTrip) {
  if (typeof source !== 'string' || typeof roundTrip !== 'function') return 'source';
  try {
    const result = roundTrip(source);
    return typeof result === 'string' && result === source ? 'visual' : 'source';
  } catch {
    return 'source';
  }
}

/**
 * 保存门控。返回 { ok: true, markdown } 或 { ok: false, reason: 'unstable-markdown' }。
 * - original 必须为字符串，否则拒绝。
 * - edited !== true：正文未编辑，无条件返回原文（标题-only 也不会把 draft 落盘）。
 * - edited === true 且 mode === 'source'：返回精确 draft（draft 必须为字符串）。
 * - edited === true 且 mode === 'visual'：draft 必须为字符串，且通过第二次严格往返
 *   roundTrip(draft) === draft，才返回 draft；否则拒绝。
 * - 未知 mode、非字符串 draft、roundTrip 缺失/回抛/返回非字符串：一律拒绝。
 * - mode 必须是 notesFidelityMode(original, roundTrip) 的入口判定结果；本函数以该
 *   判定为前提，只做保存前的第二次严格往返，不重新判定入口。
 * - 不调用任何真实 API；不修改入参；失败对象固定为 { ok: false, reason: 'unstable-markdown' }。
 */
function notesFidelityBody(options, roundTrip) {
  if (!options || typeof options !== 'object') return { ok: false, reason: 'unstable-markdown' };
  const original = options.original;
  if (typeof original !== 'string') return { ok: false, reason: 'unstable-markdown' };
  if (options.edited !== true) return { ok: true, markdown: original };
  const draft = options.draft;
  if (typeof draft !== 'string') return { ok: false, reason: 'unstable-markdown' };
  if (options.mode === 'source') return { ok: true, markdown: draft };
  if (options.mode !== 'visual') return { ok: false, reason: 'unstable-markdown' };
  if (notesFidelityMode(draft, roundTrip) !== 'visual') return { ok: false, reason: 'unstable-markdown' };
  return { ok: true, markdown: draft };
}

/**
 * 把 raw Markdown 映射成 textarea 的 LF 显示文本，并记录每个显示边界对应的 raw 偏移。
 * 与 HTML textarea 的值规范化一致：CRLF 与裸 CR 都折叠为一个 LF；BOM 是普通字符。
 */
function notesFidelityLfView(raw) {
  let text = '';
  const boundaries = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\r') {
      if (raw[i + 1] === '\n') i++;
      text += '\n';
    } else {
      text += raw[i];
    }
    boundaries.push(i + 1);
  }
  return { text, boundaries };
}

function notesFidelityFirstNewline(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r') return text[i + 1] === '\n' ? '\r\n' : '\r';
    if (text[i] === '\n') return '\n';
  }
  return '';
}

function notesFidelityLastNewline(text) {
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === '\n') return i > 0 && text[i - 1] === '\r' ? '\r\n' : '\n';
    if (text[i] === '\r') return '\r';
  }
  return '';
}

/**
 * 为改动区里新出现的换行挑一种既有行尾风格，只影响新换行，不改写其它行：
 * 1. 前缀末尾的既有行尾（插入点紧跟在一个换行之后）；
 * 2. 后缀开头的既有行尾（插入点紧挨着一个换行之前，例如在行内或行尾回车）；
 * 3. 前缀内最近的一个行尾；
 * 4. 后缀内最近的一个行尾；
 * 5. 全文第一个既有行尾；
 * 6. 原稿完全没有换行时默认 '\n'。
 * 若候选是裸 CR 而后缀以 LF 开头，跳到下一候选，避免相邻拼接成一个 CRLF 而丢换行。
 */
function notesFidelityNewlineStyle(rawPrefix, rawSuffix, raw) {
  const candidates = [];
  if (rawPrefix.endsWith('\r\n')) candidates.push('\r\n');
  else if (rawPrefix.endsWith('\n')) candidates.push('\n');
  else if (rawPrefix.endsWith('\r')) candidates.push('\r');
  if (rawSuffix.startsWith('\r\n')) candidates.push('\r\n');
  else if (rawSuffix.startsWith('\n')) candidates.push('\n');
  else if (rawSuffix.startsWith('\r')) candidates.push('\r');
  candidates.push(
    notesFidelityLastNewline(rawPrefix),
    notesFidelityFirstNewline(rawSuffix),
    notesFidelityFirstNewline(raw),
    '\n',
  );
  for (const candidate of candidates) {
    if (!candidate) continue;
    // 裸 CR 紧挨后缀开头的 LF 会拼成一个 CRLF，导致丢掉一个换行；改用下一候选风格。
    if (candidate === '\r' && rawSuffix.startsWith('\n')) continue;
    return candidate;
  }
  return '\n';
}

/**
 * 拼接 raw 片段时避免「裸 CR 紧贴 LF 拼成 CRLF」而丢掉一个换行：出现这种边界就多补一个 CR，
 * 使 LF 视图仍是 left 的换行 + right 的换行。CRLF/LF 原稿不会走到补 CR 的分支。
 */
function notesFidelityJoinRaw(left, insertedRaw, right) {
  let out = left;
  if (insertedRaw) {
    if (out.endsWith('\r') && insertedRaw.startsWith('\n')) out += '\r';
    out += insertedRaw;
  }
  if (out.endsWith('\r') && right.startsWith('\n')) out += '\r';
  return out + right;
}

/**
 * 独立门控（源文编辑器用）：把 `nextTextareaValue` 相对 `previousRaw` 的 LF 视图所做的
 * 「一个连续修改」映射回 raw 偏移，未改动区域原样取 `previousRaw` 的切片（混合 CRLF/LF、
 * BOM、裸 CR 均不归一、不剥离）。
 * - 差异用「最长公共前缀 + 不重叠的最长公共后缀」刻画；中间视为一次替换。
 * - 新换行按 notesFidelityNewlineStyle 的邻近/首个既有风格写入；其它行尾不动。
 * - nextTextareaValue 若含 CRLF/裸 CR，先按 textarea 的 LF 语义折叠再比较。
 * - 无变化（LF 视图相等）时逐字返回完全原稿。
 * - 非字符串输入不抛出：previousRaw 不是字符串返回 ''；nextTextareaValue 不是字符串
 *   返回 previousRaw（fail-closed，不拼出未经确认的正文）。
 * 局限：
 * 1. 假定调用方把变更当作一个连续修改；若相对上次 raw 实际存在多处不相邻编辑，首尾
 *    公共段之间的未改行也会被算进替换区，其原始混合行尾可能被新风格覆盖。
 * 2. 只能按字符串首尾公共段定位，不理解 Markdown 结构、选区或光标；不是通用 diff/patch。
 * 3. 不改写、校验或保存任何数据；是否落盘/冲突处理由集成层决定。
 */
function notesApplySourceEdit(previousRaw, nextTextareaValue) {
  if (typeof previousRaw !== 'string') return '';
  if (typeof nextTextareaValue !== 'string') return previousRaw;
  const previous = notesFidelityLfView(previousRaw);
  const nextText = nextTextareaValue.replace(/\r\n?/g, '\n');
  if (nextText === previous.text) return previousRaw;

  let prefix = 0;
  const prefixMax = Math.min(previous.text.length, nextText.length);
  while (prefix < prefixMax && previous.text.charCodeAt(prefix) === nextText.charCodeAt(prefix)) prefix++;

  let suffix = 0;
  const suffixMax = Math.min(previous.text.length - prefix, nextText.length - prefix);
  while (
    suffix < suffixMax
    && previous.text.charCodeAt(previous.text.length - 1 - suffix) === nextText.charCodeAt(nextText.length - 1 - suffix)
  ) suffix++;

  const rawPrefix = previousRaw.slice(0, previous.boundaries[prefix]);
  const rawSuffix = previousRaw.slice(previous.boundaries[previous.text.length - suffix]);
  const inserted = nextText.slice(prefix, nextText.length - suffix);
  const encoded = inserted.indexOf('\n') === -1
    ? inserted
    : inserted.replace(/\n/g, notesFidelityNewlineStyle(rawPrefix, rawSuffix, previousRaw));
  return notesFidelityJoinRaw(rawPrefix, encoded, rawSuffix);
}

export { notesFidelityMode, notesFidelityBody, notesApplySourceEdit };
