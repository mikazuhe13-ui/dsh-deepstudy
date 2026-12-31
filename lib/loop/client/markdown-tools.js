/* 笔记 Markdown 工具栏的纯函数。只处理字符串与选区，方便单测；不依赖 DOM / React。 */

function clampRange(value, start, end) {
  const len = value.length;
  let s = Number.isFinite(start) ? Math.floor(start) : len;
  let e = Number.isFinite(end) ? Math.floor(end) : len;
  s = Math.max(0, Math.min(len, s));
  e = Math.max(0, Math.min(len, e));
  if (s > e) { const t = s; s = e; e = t; }
  return [s, e];
}

function mdToggleWrap(value, start, end, left, right, placeholder) {
  const [s, e] = clampRange(value, start, end);
  const sel = value.slice(s, e);
  if (sel.length >= left.length + right.length && sel.startsWith(left) && sel.endsWith(right)) {
    const inner = sel.slice(left.length, sel.length - right.length);
    return { value: value.slice(0, s) + inner + value.slice(e), selectionStart: s, selectionEnd: s + inner.length };
  }
  if (s >= left.length && value.slice(s - left.length, s) === left && value.slice(e, e + right.length) === right) {
    return { value: value.slice(0, s - left.length) + sel + value.slice(e + right.length), selectionStart: s - left.length, selectionEnd: e - left.length };
  }
  if (s === e) {
    return { value: value.slice(0, s) + left + placeholder + right + value.slice(e), selectionStart: s + left.length, selectionEnd: s + left.length + placeholder.length };
  }
  return { value: value.slice(0, s) + left + sel + right + value.slice(e), selectionStart: s + left.length, selectionEnd: e + left.length };
}

function mdTransformLines(value, start, end, transform) {
  const [s, e] = clampRange(value, start, end);
  let lineStart = value.lastIndexOf('\n', Math.max(0, s - 1)) + 1;
  let lineEnd = value.indexOf('\n', e);
  if (lineEnd === -1) lineEnd = value.length;
  const oldBlock = value.slice(lineStart, lineEnd);
  const lines = oldBlock.split('\n');
  const nextLines = transform(lines);
  const newBlock = nextLines.join('\n');
  const nextValue = value.slice(0, lineStart) + newBlock + value.slice(lineEnd);
  if (s === e) {
    const delta = newBlock.length - oldBlock.length;
    const cursor = Math.max(lineStart, Math.min(lineStart + newBlock.length, s + delta));
    return { value: nextValue, selectionStart: cursor, selectionEnd: cursor };
  }
  return { value: nextValue, selectionStart: lineStart, selectionEnd: lineStart + newBlock.length };
}

function mdSetHeading(value, start, end, level) {
  const lv = Math.max(0, Math.min(6, Number(level) || 0));
  const prefix = lv > 0 ? '#'.repeat(lv) + ' ' : '';
  return mdTransformLines(value, start, end, lines => {
    const filled = lines.filter(line => line.trim());
    const has = lv > 0 && filled.length > 0 && filled.every(line => line.startsWith(prefix));
    return lines.map(line => {
      if (!line.trim()) return line;
      const bare = line.replace(/^#{1,6}\s+/, '');
      return has ? bare : prefix + bare;
    });
  });
}

function mdPrefix(value, start, end, kind) {
  return mdTransformLines(value, start, end, lines => {
    const filled = lines.filter(line => line.trim());
    if (kind === 'quote') {
      const has = filled.length > 0 && filled.every(line => /^>\s?/.test(line));
      return lines.map(line => {
        if (!line.trim()) return line;
        const bare = line.replace(/^>\s?/, '');
        return has ? bare : '> ' + bare;
      });
    }
    if (kind === 'ul') {
      const has = filled.length > 0 && filled.every(line => /^[-*+]\s+/.test(line));
      return lines.map(line => {
        if (!line.trim()) return line;
        const bare = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
        return has ? bare : '- ' + bare;
      });
    }
    if (kind === 'ol') {
      const has = filled.length > 0 && filled.every(line => /^\d+[.)]\s+/.test(line));
      let n = 0;
      return lines.map(line => {
        if (!line.trim()) return line;
        const bare = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
        if (has) return bare;
        n += 1;
        return `${n}. ${bare}`;
      });
    }
    if (kind === 'task') {
      const has = filled.length > 0 && filled.every(line => /^[-*+]\s+\[[ xX]\]\s+/.test(line));
      return lines.map(line => {
        if (!line.trim()) return line;
        const bare = line.replace(/^(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s+/, '');
        return has ? bare : '- [ ] ' + bare;
      });
    }
    return lines;
  });
}

function mdInsertLink(value, start, end) {
  const [s, e] = clampRange(value, start, end);
  let sel = value.slice(s, e).replace(/\r?\n/g, ' ').trim();
  const label = sel || '链接文字';
  const url = 'https://';
  const insertion = `[${label}](${url})`;
  const urlStart = s + 1 + label.length + 2;
  return { value: value.slice(0, s) + insertion + value.slice(e), selectionStart: urlStart, selectionEnd: urlStart + url.length };
}

function mdInsertImage(value, start, end) {
  const [s, e] = clampRange(value, start, end);
  const alt = value.slice(s, e).replace(/\r?\n/g, ' ').trim() || '图片说明';
  const url = 'https://';
  const insertion = `![${alt}](${url})`;
  const urlStart = s + 2 + alt.length + 2;
  return { value: value.slice(0, s) + insertion + value.slice(e), selectionStart: urlStart, selectionEnd: urlStart + url.length };
}

function mdIndent(value, start, end, direction) {
  return mdTransformLines(value, start, end, lines => lines.map(line => {
    if (!line.trim()) return line;
    if (direction === 'outdent') return line.replace(/^ {1,2}/, '');
    return '  ' + line;
  }));
}

function mdInsertTable(value, start, end) {
  const [s] = clampRange(value, start, end);
  const before = s > 0 && value[s - 1] !== '\n' ? '\n' : '';
  const after = s < value.length && value[s] !== '\n' ? '\n' : '';
  const template = '| 列 1 | 列 2 |\n| --- | --- |\n| 单元格 | 单元格 |\n';
  const insertion = before + template + after;
  const nextValue = value.slice(0, s) + insertion + value.slice(s);
  const cellStart = s + before.length + 2;
  return { value: nextValue, selectionStart: cellStart, selectionEnd: cellStart + 3 };
}

function mdInsertHr(value, start, end) {
  const [s] = clampRange(value, start, end);
  const before = s > 0 && value[s - 1] !== '\n' ? '\n' : '';
  const after = s < value.length && value[s] !== '\n' ? '\n' : '';
  const insertion = before + '---\n' + after;
  return { value: value.slice(0, s) + insertion + value.slice(s), selectionStart: s + insertion.length, selectionEnd: s + insertion.length };
}

function mdInsertCodeBlock(value, start, end) {
  const [s, e] = clampRange(value, start, end);
  const sel = value.slice(s, e);
  const before = s > 0 && value[s - 1] !== '\n' ? '\n' : '';
  const after = e < value.length ? (value[e] === '\n' ? '' : '\n') : '\n';
  if (sel) {
    const insertion = before + '```\n' + sel + '\n```' + after;
    const nextValue = value.slice(0, s) + insertion + value.slice(e);
    const codeStart = s + before.length + 4;
    return { value: nextValue, selectionStart: codeStart, selectionEnd: codeStart + sel.length };
  }
  const insertion = before + '```\n\n```' + after;
  const nextValue = value.slice(0, s) + insertion + value.slice(s);
  const codeStart = s + before.length + 4;
  return { value: nextValue, selectionStart: codeStart, selectionEnd: codeStart };
}

function applyMarkdownTool(value, start, end, action, arg) {
  const source = String(value ?? '');
  switch (action) {
    case 'bold': return mdToggleWrap(source, start, end, '**', '**', '粗体文字');
    case 'italic': return mdToggleWrap(source, start, end, '*', '*', '斜体文字');
    case 'underline': return mdToggleWrap(source, start, end, '<u>', '</u>', '下划线文字');
    case 'strike': return mdToggleWrap(source, start, end, '~~', '~~', '删除线文字');
    case 'highlight': return mdToggleWrap(source, start, end, '==', '==', '高亮文字');
    case 'code': return mdToggleWrap(source, start, end, '`', '`', '代码');
    case 'heading': return mdSetHeading(source, start, end, arg);
    case 'quote': case 'ul': case 'ol': case 'task': return mdPrefix(source, start, end, action);
    case 'link': return mdInsertLink(source, start, end);
    case 'image': return mdInsertImage(source, start, end);
    case 'indent': case 'outdent': return mdIndent(source, start, end, action);
    case 'table': return mdInsertTable(source, start, end);
    case 'hr': return mdInsertHr(source, start, end);
    case 'codeblock': return mdInsertCodeBlock(source, start, end);
    default: {
      const [s, e] = clampRange(source, start, end);
      return { value: source, selectionStart: s, selectionEnd: e };
    }
  }
}

export { applyMarkdownTool, mdToggleWrap, mdPrefix, mdSetHeading };
