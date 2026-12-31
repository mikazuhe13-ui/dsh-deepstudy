/* 笔记所见即所得编辑器：Markdown ↔ 可编辑 HTML 的轻量转换。
   Markdown 仍是保存格式；HTML 只用于 contenteditable 表面。支持标题、段落、粗体/斜体/
   下划线/删除线/高亮、行内代码、代码块、引用、无序/有序/待办列表、表格、分隔线、链接、图片。 */

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, '&#39;');
}

/* Tiptap 写端会：1) 把文本里的 & < > 编码为实体；2) 用反斜杠转义 ASCII 标点
   （\\ ` * _ [ ] ~ 等）。读端只在文本输出阶段解一次实体，并先把反斜杠转义保护成
   私用区哨兵，避免被强调/链接/图片语法误匹配；代码段（行内代码与围栏）保持字面。 */
function isMarkdownPunctuation(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 0x21 && code <= 0x2f) || (code >= 0x3a && code <= 0x40) || (code >= 0x5b && code <= 0x60) || (code >= 0x7b && code <= 0x7e);
}

function protectMarkdownInlineEscapes(source) {
  const text = String(source ?? '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1 && text.slice(i + 1, close).indexOf('\n') === -1) {
        out += text.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    if (ch === '\\' && i + 1 < text.length && isMarkdownPunctuation(text[i + 1])) {
      out += String.fromCharCode(0xe100 + text.charCodeAt(i + 1));
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function restoreMarkdownInlineEscapes(value) {
  return String(value ?? '').replace(/[\uE121-\uE17E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xe100));
}

function decodeMarkdownEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return String(value ?? '').replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (whole, dec, hex, name) => {
    if (dec !== undefined) {
      const code = Number(dec);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (hex !== undefined) {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return named[name] || whole;
  });
}

function inlineHtml(source) {
  return inlineHtmlProtected(protectMarkdownInlineEscapes(String(source ?? '')));
}

function inlineHtmlProtected(text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|~~[^~\n]+~~|<u>[^<\n]+<\/u>|==[^=\n]+==|!\[[^\]\n]*\]\(https?:\/\/[^\s)]+\)|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|<[bB][rR]\s*\/?>|\uE000|[\uE121-\uE17E])/g;
  let out = '';
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out += escapeHtml(decodeMarkdownEntities(text.slice(last, match.index)));
    const token = match[0];
    if (token === '\uE000') out += '<br>';
    else if (token.length === 1 && token.charCodeAt(0) >= 0xe121 && token.charCodeAt(0) <= 0xe17e) out += escapeHtml(String.fromCharCode(token.charCodeAt(0) - 0xe100));
    else if (/^<[bB][rR]\s*\/?>$/.test(token)) out += '<br>';
    else if (token.startsWith('`')) out += '<code>' + escapeHtml(token.slice(1, -1)) + '</code>';
    else if (token.startsWith('**') || token.startsWith('__')) out += '<strong>' + inlineHtmlProtected(token.slice(2, -2)) + '</strong>';
    else if (token.startsWith('~~')) out += '<del>' + inlineHtmlProtected(token.slice(2, -2)) + '</del>';
    else if (token.startsWith('<u>')) out += '<u>' + inlineHtmlProtected(token.slice(3, -4)) + '</u>';
    else if (token.startsWith('==')) out += '<mark>' + inlineHtmlProtected(token.slice(2, -2)) + '</mark>';
    else if (token.startsWith('*')) out += '<em>' + inlineHtmlProtected(token.slice(1, -1)) + '</em>';
    else if (token.startsWith('![')) {
      const m = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (m) {
        const alt = restoreMarkdownInlineEscapes(decodeMarkdownEntities(m[1])) || loopT('note.imageAlt');
        out += `<img src="${escapeAttr(restoreMarkdownInlineEscapes(m[2]))}" alt="${escapeAttr(alt)}">`;
      } else out += escapeHtml(token);
    } else {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (m) out += `<a href="${escapeAttr(restoreMarkdownInlineEscapes(m[2]))}" target="_blank" rel="noopener noreferrer">${inlineHtmlProtected(m[1])}</a>`; else out += escapeHtml(token);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out += escapeHtml(decodeMarkdownEntities(text.slice(last)));
  return out;
}

/* ── 表格读端共享实现（课程阅读页 MarkdownView 也复用这一套 GFM/Tiptap 语义） ──
   GFM/Tiptap 只把「奇数个连续反斜杠之后的 |」当单元格内容（如 `a \| b`），其余 | 是列分隔；
   行首/行尾的可选边框按空单元处理，拆列后把 `\|` 还原成字面 |（行内代码里同样成立）。
   对齐来自分隔行（:--- / :---: / ---:），由读端转成语义 style；默认列不加样式。 */

function splitTableRow(line) {
  const text = String(line ?? '').trim();
  const cells = [];
  let cell = '';
  let slashes = 0;
  for (const ch of text) {
    if (ch === '|' && slashes % 2 === 0) {
      cells.push(cell);
      cell = '';
      slashes = 0;
      continue;
    }
    cell += ch;
    slashes = ch === '\\' ? slashes + 1 : 0;
  }
  cells.push(cell);
  // 可选外侧边框：去掉首/尾空单元，至少保留一格。尾部 `\|` 前是奇数个反斜杠，不会被当成边框。
  if (cells.length > 1 && !cells[0].trim()) cells.shift();
  if (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop();
  return cells.map(value => value.trim().replace(/\\\|/g, '|'));
}

function isTableSep(line) {
  if (!line || line.indexOf('-') < 0 || line.indexOf('|') < 0) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{2,}:?$/.test(cell));
}

function tableAlignments(separatorLine) {
  return splitTableRow(separatorLine).map(cell => {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function markdownToHtml(markdown) {
  const text = String(markdown ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  const isBlockStart = index => {
    const line = lines[index] || '';
    if (!line.trim()) return true;
    if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
    if (/^\s{0,3}(```|~~~)/.test(line)) return true;
    if (/^\s{0,3}>\s?/.test(line)) return true;
    if (/^\s{0,3}([-*+]|\d+[.)])\s+/.test(line)) return true;
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) return true;
    if (line.indexOf('|') >= 0 && isTableSep(lines[index + 1] || '')) return true;
    return false;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s{0,3}(```|~~~)\s*([^\s`]*)/.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const lang = fence[2] || '';
      const code = [];
      i++;
      while (i < lines.length && !new RegExp('^\\s{0,3}' + marker + '{3,}\\s*$').test(lines[i])) { code.push(lines[i]); i++; }
      if (i < lines.length) i++;
      out.push(`<pre><code${lang ? ` class="language-${escapeAttr(lang)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      out.push(`<h${level}>${inlineHtml(heading[2])}</h${level}>`);
      i++; continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s{0,3}>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
      out.push('<blockquote>' + markdownToHtml(quote.join('\n')) + '</blockquote>');
      continue;
    }
    if (line.indexOf('|') >= 0 && isTableSep(lines[i + 1] || '')) {
      const header = splitTableRow(line);
      const alignments = tableAlignments(lines[i + 1] || '');
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) { rows.push(splitTableRow(lines[i])); i++; }
      // 空单元格也放一个 <br> 占位：contenteditable 里才有正常行高和可见光标；序列化时 <br> 会还原为空。
      const cellHtml = cell => inlineHtml(cell) || '<br>';
      const alignAttr = ci => alignments[ci] ? ` style="text-align: ${alignments[ci]}"` : '';
      out.push('<table><thead><tr>' + header.map((cell, ci) => `<th${alignAttr(ci)}>${cellHtml(cell)}</th>`).join('') + '</tr></thead><tbody>' +
        rows.map(row => '<tr>' + header.map((_, ci) => `<td${alignAttr(ci)}>${cellHtml(row[ci] || '')}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    const firstList = /^\s{0,3}([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (firstList) {
      const ordered = /\d/.test(firstList[1]);
      const items = [];
      let hasTask = false;
      const listRe = ordered ? /^\s{0,3}\d+[.)]\s+(.*)$/ : /^\s{0,3}[-*+]\s+(.*)$/;
      while (i < lines.length) {
        const m = listRe.exec(lines[i]);
        if (!m) break;
        let content = m[1];
        let task = null;
        if (!ordered) { task = /^\[([ xX])\]\s+(.*)$/.exec(content); if (task) { content = task[2]; hasTask = true; } }
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s{2,}([-*+]|\d+[.)])\s+/.test(lines[i])) { content += ' ' + lines[i].trim(); i++; }
        if (task) items.push(`<li><input type="checkbox" contenteditable="false"${task[1] !== ' ' ? ' checked' : ''}> <span>${inlineHtml(content)}</span></li>`);
        else items.push(`<li>${inlineHtml(content)}</li>`);
      }
      out.push(`<${ordered ? 'ol' : 'ul'}${hasTask ? ' class="loop-task-list"' : ''}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    // 段落：保留原始行尾判断 Markdown 双空格硬换行；软换行仍用空格连接。
    const paragraph = [line];
    i++;
    while (i < lines.length && !isBlockStart(i)) { paragraph.push(lines[i]); i++; }
    let paragraphText = '';
    for (let pi = 0; pi < paragraph.length; pi++) {
      paragraphText += paragraph[pi].trim();
      if (pi < paragraph.length - 1) paragraphText += / {2,}$/.test(paragraph[pi]) ? '\uE000' : ' ';
    }
    out.push('<p>' + inlineHtml(paragraphText) + '</p>');
  }
  return out.length ? out.join('') : '<p><br></p>';
}

/* ── 可编辑 HTML → Markdown（浏览器 DOM；仅序列化本编辑器产生的结构） ── */

function mdText(text) {
  return String(text ?? '').replace(/\u00a0/g, ' ');
}

function inlineMd(node) {
  if (!node) return '';
  if (node.nodeType === 3) return mdText(node.nodeValue);
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'input') return '';
  if (tag === 'img') return `![${node.getAttribute('alt') || ''}](${node.getAttribute('src') || ''})`;
  const inner = Array.from(node.childNodes).map(inlineMd).join('');
  if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
  if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
  if (tag === 'u') return `<u>${inner}</u>`;
  if (tag === 's' || tag === 'strike' || tag === 'del') return `~~${inner}~~`;
  if (tag === 'mark') return `==${inner}==`;
  if (tag === 'code') return '`' + mdText(node.textContent) + '`';
  if (tag === 'a') { const href = node.getAttribute('href') || ''; return `[${inner || href}](${href})`; }
  if (tag === 'span') {
    const style = node.getAttribute('style') || '';
    if (/background-color/i.test(style)) return `==${inner}==`;
    return inner;
  }
  return inner;
}

function cleanInline(text) {
  return mdText(text).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

function serializeList(list, depth = 0) {
  const ordered = list.tagName.toLowerCase() === 'ol';
  let n = 0;
  const lines = [];
  for (const li of Array.from(list.children)) {
    if (!li || li.tagName.toLowerCase() !== 'li') continue;
    n += 1;
    const nested = Array.from(li.children).filter(child => /^(ul|ol)$/i.test(child.tagName));
    const taskInput = li.querySelector(':scope > input[type="checkbox"], :scope > span input[type="checkbox"]') || li.querySelector('input[type="checkbox"]');
    let parts = '';
    for (const child of Array.from(li.childNodes)) {
      if (child.nodeType === 1 && /^(ul|ol)$/i.test(child.tagName)) continue;
      if (child.nodeType === 1 && child.tagName.toLowerCase() === 'input') continue;
      if (child.nodeType === 1 && child.tagName.toLowerCase() === 'span' && child.querySelector('input[type="checkbox"]')) {
        const clone = child.cloneNode(true);
        clone.querySelectorAll('input[type="checkbox"]').forEach(input => input.remove());
        parts += inlineMd(clone);
      } else parts += inlineMd(child);
    }
    let text = cleanInline(parts).replace(/\n/g, ' ');
    let prefix = ordered ? `${n}. ` : '- ';
    if (taskInput) {
      const checked = Boolean(taskInput.checked || taskInput.hasAttribute('checked'));
      prefix = `- [${checked ? 'x' : ' '}] `;
    }
    let entry = prefix + text;
    if (nested.length) {
      for (const sub of nested) {
        const subText = serializeList(sub, depth + 1);
        entry += '\n' + subText.split('\n').filter(Boolean).map(line => '  ' + line).join('\n');
      }
    }
    lines.push(entry);
  }
  return lines.join('\n');
}

function serializeTable(table) {
  const rows = Array.from(table.querySelectorAll('tr')).map(tr => Array.from(tr.children)
    .filter(cell => /^(th|td)$/i.test(cell.tagName))
    .map(cell => cleanInline(inlineMd(cell)).replace(/\n/g, ' ').replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  const width = Math.max(...rows.map(row => row.length));
  if (width === 0) return '';
  const padded = rows.map(row => Array.from({ length: width }, (_, i) => row[i] || ''));
  const header = padded[0];
  const body = padded.slice(1);
  return ['| ' + header.join(' | ') + ' |', '| ' + header.map(() => '---').join(' | ') + ' |', ...body.map(row => '| ' + row.join(' | ') + ' |')].join('\n');
}

function blockMd(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.nodeValue && node.nodeValue.trim() ? cleanInline(node.nodeValue) : '';
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    return '#'.repeat(level) + ' ' + cleanInline(inlineMd(node)).replace(/\n/g, ' ');
  }
  if (tag === 'p') {
    if (node.querySelector('img')) return inlineMd(node).trim();
    return cleanInline(inlineMd(node));
  }
  if (tag === 'div') {
    const hasBlocks = Array.from(node.children).some(child => /^(p|div|h[1-6]|ul|ol|table|pre|blockquote|hr)$/i.test(child.tagName));
    if (hasBlocks) return Array.from(node.childNodes).map(blockMd).filter(Boolean).join('\n\n');
    return cleanInline(inlineMd(node));
  }
  if (tag === 'blockquote') {
    const inner = Array.from(node.childNodes).map(blockMd).filter(Boolean).join('\n\n') || cleanInline(inlineMd(node));
    return inner.split('\n').map(line => line ? '> ' + line : '>').join('\n');
  }
  if (tag === 'pre') {
    const codeEl = node.querySelector('code');
    const lang = (codeEl && /language-([^\s]+)/.exec(codeEl.className || '') || [])[1] || '';
    return '```' + lang + '\n' + mdText((codeEl || node).textContent || '').replace(/\n$/, '') + '\n```';
  }
  if (tag === 'ul' || tag === 'ol') return serializeList(node);
  if (tag === 'table') return serializeTable(node);
  if (tag === 'hr') return '---';
  if (tag === 'br') return '';
  if (tag === 'img') return inlineMd(node);
  return cleanInline(inlineMd(node));
}

function htmlToMarkdown(root) {
  if (!root) return '';
  const blocks = Array.from(root.childNodes).map(blockMd).map(block => block.trim()).filter(Boolean);
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ── 所见即所得：在当前光标/选区处插入 2×2 空表（浏览器 DOM） ──
   空单元格不预填任何可见文字；只用 <br> 作空行/光标占位，序列化时还原为空单元格。
   execCommand('insertHTML') 让插入留在浏览器原生撤销/重做栈里；只在插入后显式把 Range 收进首格。
   表内、列表项内、代码块内无法把表格保存为独立块（会被序列化吃掉或变成嵌套），一律安全阻止。 */

// 空格子用 <br> 占位撑起行高/光标；htmlToMarkdown 的 inlineMd/cleanInline 会把 <br> 还原成空，不会写成文字。
const EMPTY_TABLE_HTML = '<table><thead><tr><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td></tr></tbody></table>';
const TABLE_BLOCKED_ANCESTOR = 'table, ul, ol, li, pre';

function tableInsertParent(node, root, selector) {
  const element = node && node.nodeType === 1 ? node : (node && node.nodeType === 3 ? node.parentElement : null);
  if (!element || typeof element.closest !== 'function') return null;
  const hit = element.closest(selector);
  return hit && root.contains(hit) ? hit : null;
}

function tableInsertBlockReason(root, selection) {
  if (!selection || !selection.rangeCount) return '';
  const range = selection.getRangeAt(0);
  for (const node of [selection.anchorNode, selection.focusNode, range.startContainer, range.endContainer]) {
    const hit = tableInsertParent(node, root, TABLE_BLOCKED_ANCESTOR);
    if (hit) return hit.tagName === 'TABLE' ? 'inside-table' : 'unsafe-container';
  }
  if (!range.collapsed) {
    if (Array.from(root.querySelectorAll('table')).some(table => range.intersectsNode(table))) return 'inside-table';
    if (Array.from(root.querySelectorAll('ul, ol, li, pre')).some(node => range.intersectsNode(node))) return 'unsafe-container';
  }
  return '';
}

/**
 * 在可编辑区当前光标/选区处插入 2×2 空表，并把光标放进首格。
 * - 返回 { inserted: true, reason: '', table, cell } 或 { inserted: false, reason }；
 * - reason: 'inside-table'（光标/选区在表内或跨表）、'unsafe-container'（在列表项/代码块内）、
 *   'insert-failed'（浏览器未插入）、'no-editor' / 'no-document' / 'no-selection'。
 * - 若选中普通正文，则收起到选区末端再插入，不删除所选文字。
 */
function insertEmptyTableAtCaret(root) {
  if (!root) return { inserted: false, reason: 'no-editor' };
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) return { inserted: false, reason: 'no-document' };
  const selection = typeof doc.getSelection === 'function'
    ? doc.getSelection()
    : (typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null);
  if (typeof root.focus === 'function') root.focus();
  if (!selection) return { inserted: false, reason: 'no-selection' };
  let range = selection.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !root.contains(range.commonAncestorContainer)) {
    range = doc.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const blocked = tableInsertBlockReason(root, selection);
  if (blocked) return { inserted: false, reason: blocked };
  if (!range.collapsed) {
    range = range.cloneRange();
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  if (typeof doc.execCommand !== 'function') return { inserted: false, reason: 'insert-failed' };
  const previousTables = new Set(Array.from(root.querySelectorAll('table')));
  try { doc.execCommand('insertHTML', false, EMPTY_TABLE_HTML + '<p><br></p>'); } catch { /* 由下方是否出现新表判定 */ }
  const table = Array.from(root.querySelectorAll('table')).find(candidate => !previousTables.has(candidate)) || null;
  if (!table) return { inserted: false, reason: 'insert-failed' };
  // 防御：浏览器若仍把新表塞进旧表/列表项/代码块，立即撤回本次插入，绝不留下嵌套或会被序列化吃掉的表格。
  const blockedAncestor = table.parentElement && table.parentElement.closest
    ? table.parentElement.closest(TABLE_BLOCKED_ANCESTOR)
    : null;
  if (blockedAncestor && root.contains(blockedAncestor)) {
    try { doc.execCommand('undo'); } catch { /* 已尽力撤回 */ }
    return { inserted: false, reason: blockedAncestor.tagName === 'TABLE' ? 'inside-table' : 'unsafe-container' };
  }
  const cell = table.querySelector('th, td');
  if (cell) {
    const caret = doc.createRange();
    caret.selectNodeContents(cell);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
  }
  return { inserted: true, reason: '', table, cell };
}

export { markdownToHtml, htmlToMarkdown, escapeHtml, escapeAttr, insertEmptyTableAtCaret, splitTableRow, isTableSep, tableAlignments };
