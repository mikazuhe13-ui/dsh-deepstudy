/**
 * 笔记 frontmatter 前缀保护（生产实现，源自已通过的 Tiptap 隔离原型）。
 *
 * Tiptap 的 Markdown manager 没有 YAML frontmatter 概念。这里只在文档开头
 * 识别一个完整的 `---` / `...` 闭合块，把原文前缀（BOM、分隔行、YAML、
 * 闭合行后的空行）逐字节保留，只把正文交给编辑器；保存时原样拼回。
 * 它不解析、不校验、不改写 YAML；没有完整块时原样返回。
 *
 * 注意：NotesView 当前对 frontmatter 原文保守走源码编辑器；此 helper 是
 * 防御性兜底，保证即使调用方把完整笔记传进引擎也不会损坏前缀。
 */

const OPEN_RE = /^(?:\uFEFF)?---[ \t]*(?:\r?\n|$)/;
const CLOSE_RE = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
const BLANK_LINES_RE = /^(?:[ \t]*(?:\r?\n|$))*/;

/**
 * @param {string} source
 * @returns {{ hasFrontmatter: boolean, prefix: string, yaml: string, body: string }}
 */
export function splitFrontmatter(source) {
  if (typeof source !== 'string') {
    throw new TypeError('splitFrontmatter expects a string');
  }
  const open = OPEN_RE.exec(source);
  if (!open || open[0].length === 0 || open[0].length >= source.length) {
    return { hasFrontmatter: false, prefix: '', yaml: '', body: source };
  }
  const rest = source.slice(open[0].length);
  CLOSE_RE.lastIndex = 0;
  const close = CLOSE_RE.exec(rest);
  if (!close) {
    return { hasFrontmatter: false, prefix: '', yaml: '', body: source };
  }
  const afterClose = rest.slice(close.index + close[0].length);
  BLANK_LINES_RE.lastIndex = 0;
  const separator = BLANK_LINES_RE.exec(afterClose)?.[0] ?? '';
  const body = afterClose.slice(separator.length);
  return {
    hasFrontmatter: true,
    prefix: source.slice(0, source.length - body.length),
    yaml: rest.slice(0, close.index),
    body,
  };
}

/**
 * @param {{ prefix?: string } | undefined} split
 * @param {string} bodyMarkdown
 * @returns {string}
 */
export function recombineFrontmatter(split, bodyMarkdown) {
  return (split?.prefix ?? '') + (bodyMarkdown ?? '');
}
