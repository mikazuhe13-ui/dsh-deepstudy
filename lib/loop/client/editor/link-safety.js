/**
 * 链接与原始 HTML 的安全策略。
 *
 * 允许的链接协议只有 http / https。javascript:、data:、vbscript:、file:、
 * blob:、相对路径、mailto: 等一律视为不安全/不支持：载入时移除链接标记
 * （保留文字），不渲染可点击的 href，并把原因交给 inspectNoteMarkdown。
 *
 * 由于 @tiptap/markdown 的 Link.parseMarkdown 不会主动校验 href，这里在
 * 解析后的 JSON 上做一次白名单净化；Link 扩展自身也配置了同一套校验，
 * 因此 DOM 渲染、HTML 解析、自动链接和命令入口使用同一个判据。
 */

const SAFE_PROTOCOLS = new Set(['http:', 'https:']);
const MAX_HREF_LENGTH = 4096;
// 链接 destination 里会破坏 Markdown 或 HTML 属性的字符。normalizeSafeHref
// 会把 URL 规范成 URL.href 并百分号编码这些字符，保证序列化后仍是严格定点。
const MUST_ENCODE = /[()<>"'`\s\\]/g;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const IMG_TAG_RE = /<img\b/i;
// 笔记库内图片资源的受控引用（`![alt](deepstudy-asset:r-x)`），由 image-node.js 承载。
// 这几个字符集与资源 id 契约一致：小写 ASCII `[a-z0-9-]`，1..96。
const NOTE_ASSET_HREF_RE = /^deepstudy-asset:[a-z0-9-]{1,96}$/;
const UNSAFE_HTML_HREF_RE = /\bhref\s*=\s*(?:"\s*|\'\s*|)?\s*(?:javascript|data|vbscript|file|blob|filesystem)\s*:/i;
// <u> 由 Tiptap Underline 扩展原生处理；<br> 是硬换行（TSV 单元格内嵌换行
// 序列化为 <br>，必须允许才可严格往返）。其余原始 HTML 一律早退判不稳。
const ALLOWED_HTML_TOKENS = new Set(['<u>', '</u>', '<br>', '<br/>']);

/**
 * 把输入规范成可安全写入 Markdown 的 http/https URL；不合法返回 null。
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeSafeHref(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > MAX_HREF_LENGTH) return null;
  if (CONTROL_RE.test(value)) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!SAFE_PROTOCOLS.has(url.protocol)) return null;
  if (!url.hostname) return null;
  // URL.href 会规范化 host / 路径 / 空白；再把可能破坏 Markdown
  // destination 的括号、引号、反斜杠等百分号编码，保证往返定点。
  let href = url.href;
  href = href.replace(MUST_ENCODE, ch => {
    if (ch === ' ') return '%20';
    return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
  });
  if (href.length > MAX_HREF_LENGTH) return null;
  return href;
}

/** @param {unknown} raw */
export function isSafeHref(raw) {
  return normalizeSafeHref(raw) !== null;
}

/**
 * 解析后的 JSON 里，移除 href 不安全的 link mark（保留文字与其他 mark）。
 * 返回新对象，不改入参。
 * @param {any} doc
 * @returns {{ doc: any, changed: boolean }}
 */
export function sanitizeLinkJson(doc) {
  let changed = false;
  const visit = node => {
    if (!node || typeof node !== 'object') return node;
    let next = node;
    if (Array.isArray(node.marks) && node.marks.length > 0) {
      let marksChanged = false;
      const marks = [];
      for (const mark of node.marks) {
        if (!mark || mark.type !== 'link') {
          marks.push(mark);
          continue;
        }
        const normalized = normalizeSafeHref(mark.attrs?.href);
        if (!normalized) {
          marksChanged = true;
          continue;
        }
        if (normalized !== mark.attrs?.href) {
          marksChanged = true;
          marks.push({ ...mark, attrs: { ...(mark.attrs || {}), href: normalized } });
        } else {
          marks.push(mark);
        }
      }
      if (marksChanged) {
        changed = true;
        next = { ...next };
        if (marks.length > 0) next.marks = marks;
        else delete next.marks;
      }
    }
    if (Array.isArray(node.content)) {
      const content = node.content.map(visit);
      if (content.some((child, i) => child !== node.content[i])) {
        changed = true;
        next = { ...next, content };
      }
    }
    return next;
  };
  const out = visit(doc);
  return { doc: out, changed };
}

/**
 * 找出解析结果中所有不安全 link mark 的 href。
 * @param {any} doc
 * @returns {string[]}
 */
export function collectUnsafeLinkReasons(doc) {
  const found = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (mark && mark.type === 'link' && !isSafeHref(mark.attrs?.href)) found.push(String(mark.attrs?.href ?? ''));
      }
    }
    if (Array.isArray(node.content)) node.content.forEach(visit);
  };
  visit(doc);
  return found.length > 0 ? ['unsafe-link'] : [];
}

function rawTextOfToken(token) {
  return String(token?.raw ?? token?.text ?? '');
}

/**
 * 是否是笔记库内的受控图片引用（`deepstudy-asset:<id>`）。
 * @param {unknown} href
 * @returns {boolean}
 */
export function isNoteAssetHref(href) {
  return typeof href === 'string' && NOTE_ASSET_HREF_RE.test(href.trim());
}

/**
 * 通过 marked 的 token 树找出“引擎不支持/会丢失内容”的 Markdown 结构：
 *  - 图片：`![alt](url)`（不安装 Image，URL 会丢）或原始 `<img>`；
 *  - 原始 HTML：除 Tiptap Underline 自身处理的 `<u>` 外，任何 html token。
 * 代码块/行内代码里的同样字符串不会成为 image/html token，因此不误报。
 * @param {any[]} tokens
 * @returns {string[]}
 */
export function collectTokenRisks(tokens) {
  const reasons = new Set();
  const visit = value => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.type === 'string') {
      // 受控资源引用的图片能逐字往返，不再算风险；外链/相对路径/HTML img 仍然回退原文。
      if (value.type === 'image' && !isNoteAssetHref(value.href ?? value.url)) reasons.add('image');
      if (value.type === 'html') {
        const raw = rawTextOfToken(value);
        if (IMG_TAG_RE.test(raw)) reasons.add('image');
        if (UNSAFE_HTML_HREF_RE.test(raw)) reasons.add('unsafe-link');
        const normalized = raw.trim().toLowerCase().replace(/\s+/g, '');
        if (!ALLOWED_HTML_TOKENS.has(normalized)) reasons.add('raw-html');
      }
      if (value.type === 'link' && value.href != null && !isSafeHref(value.href)) {
        reasons.add('unsafe-link');
      }
    }
    for (const key of ['tokens', 'items', 'header', 'rows']) {
      if (value[key]) visit(value[key]);
    }
  };
  visit(tokens);
  return [...reasons];
}
