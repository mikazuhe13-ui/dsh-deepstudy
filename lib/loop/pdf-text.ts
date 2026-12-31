/* ─────────────────────────────────────────────────────────────────────────
   DeepStudy · PDF 取文（只做「能读的那一类」，读不出就明说）

   知识中心导入 PDF 只需要**文字**，不需要版式。这里不引第三方解析器：
   扫出每段 `stream … endstream`，FlateDecode 的用 zlib 解压，再从内容流里
   取 `(...)Tj` 与 `[...]TJ` 两种最普遍的写字操作，遇到 `Td` / `TD` / `T*` / `ET` 换行。

   明确做不到的两类：
     · 扫描件（整页是图）——没有文字可抽；
     · 用 Identity-H 子集字体编码的中文 PDF——内容流里存的是字形 id 不是 Unicode，
       抽出来会是乱码。这两种都抛 `pdf-no-text`，由调用方告诉用户「先转成文本」，
       而不是把乱码当成正文塞进知识库。
   ───────────────────────────────────────────────────────────────────────── */

import zlib from 'node:zlib';

import { LoopError } from './store.ts';

/** 一段内容流里能抽出来的字：先按操作符扫，再按字面量解码。 */
const SHOW_RE = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]\\]|\\.)*\]\s*TJ|(?:^|[^A-Za-z])(T\*|Td|TD|ET)(?![A-Za-z])/g;
const LITERAL_RE = /\((?:\\.|[^\\()])*\)/g;

function decodeLiteral(raw: string): string {
  const body = raw.slice(1, -1);
  let out = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = body[index + 1];
    index += 1;
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\n') { /* 行尾续行，什么都不加 */ }
    else if (/[0-7]/.test(next)) {
      let digits = next;
      while (digits.length < 3 && /[0-7]/.test(body[index + 1] || '')) {
        index += 1;
        digits += body[index];
      }
      out += String.fromCharCode(parseInt(digits, 8));
    } else out += next;
  }
  return out;
}

/** `<48656C6C6F>` 这种十六进制串：先按 latin1，明显是 UTF-16BE 就换一种读法。 */
function decodeHex(raw: string): string {
  const hex = raw.replace(/[^0-9A-Fa-f]/g, '');
  if (!hex || hex.length % 2) return '';
  const bytes = Buffer.from(hex, 'hex');
  const even = bytes.filter((_, index) => index % 2 === 0).filter(byte => byte === 0).length;
  if (bytes.length >= 2 && even >= bytes.length / 4) return bytes.swap16().toString('utf16le');
  return bytes.toString('latin1');
}

function textFromContentStream(content: string): string {
  let out = '';
  SHOW_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SHOW_RE.exec(content)) !== null) {
    const token = match[0];
    if (match[1]) {
      out += '\n';
      continue;
    }
    if (token.trim().endsWith('Tj')) {
      out += decodeLiteral(token.trim().replace(/\s*Tj$/, ''));
      continue;
    }
    // `[...] TJ`：数组里可能是字面量，也可能是十六进制串，中间还能夹字距调整。
    const body = token.trim().replace(/\s*TJ$/, '');
    const pieces: string[] = [];
    LITERAL_RE.lastIndex = 0;
    let literal: RegExpExecArray | null;
    while ((literal = LITERAL_RE.exec(body)) !== null) pieces.push(decodeLiteral(literal[0]));
    const hexRe = /<([0-9A-Fa-f\s]+)>/g;
    let hex: RegExpExecArray | null;
    while ((hex = hexRe.exec(body)) !== null) pieces.push(decodeHex(hex[1]));
    out += pieces.join('');
  }
  return out;
}

function inflate(raw: Buffer): Buffer | null {
  if (!raw.length) return null;
  const attempts = [() => zlib.inflateSync(raw), () => zlib.inflateRawSync(raw)];
  for (const attempt of attempts) {
    try {
      const out = attempt();
      if (out && out.length) return out;
    } catch {
      // 不是压缩流，落到下面按原文试
    }
  }
  return raw;
}

/** 抽出来的字里有多少是「人读得懂」的：判断是不是字形 id 乱码。 */
function readableRatio(text: string): number {
  if (!text.length) return 0;
  let readable = 0;
  for (const char of text) {
    if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\u0020-\u007e\n]/.test(char)) readable += 1;
  }
  return readable / text.length;
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 从 PDF 字节里抽正文。抽不出可读文字时抛 `pdf-no-text`——
 * 调用方按「这个 PDF 读不出文字（扫描件或子集字体）」提示用户转文本，不当成空文件静默通过。
 */
export function extractPdfText(buffer: Buffer): string {
  if (!buffer || !buffer.length) throw new LoopError(400, 'pdf-empty', '这个 PDF 是空文件。');
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new LoopError(400, 'pdf-invalid', '这不是一个 PDF 文件。');
  }
  const raw = buffer.toString('latin1');
  const parts: string[] = [];
  let cursor = 0;
  while (parts.length < 2000) {
    const at = raw.indexOf('stream', cursor);
    if (at < 0) break;
    let after = at + 6;
    if (raw.startsWith('\r\n', after)) after += 2;
    else if (raw[after] === '\n' || raw[after] === '\r') after += 1;
    const end = raw.indexOf('endstream', after);
    if (end < 0) break;
    cursor = end + 9;
    const decoded = inflate(buffer.subarray(after, end));
    if (!decoded) continue;
    const content = decoded.toString('latin1');
    if (!content.includes('Tj') && !content.includes('TJ')) continue;
    parts.push(textFromContentStream(content));
  }
  const text = tidy(parts.join('\n'));
  if (text.replace(/\s/g, '').length < 10 || readableRatio(text) < 0.7) {
    throw new LoopError(400, 'pdf-no-text', '这个 PDF 读不出文字（可能是扫描件或子集字体）。先转成文本或 Markdown 再导入。');
  }
  return text;
}
