/**
 * 代码块语言目录（纯数据 + 搜索/显示辅助；无 DOM、无依赖、不联网）。
 *
 * `value` 是写入 Markdown 围栏的 canonical fence 语言标识；`label` 用于工具栏
 * 与选项显示；`aliases` 只参与搜索匹配，不会改写用户已有/选中的围栏值。
 * 纯文本用空字符串表示；空语言写入 Markdown 时围栏不带语言。
 *
 * 未知的既有语言（例如 ```zig 或旧稿里的 ```js）不在目录中：
 * `codeLanguageLabel` 原样回显，`searchCodeLanguages` 在列表首位给出一个当前
 * 语言选项，打开/搜索/关闭都不会改写它。
 */

import { noteEditorT } from './i18n.js';

export const CODE_BLOCK_LANGUAGES = Object.freeze([
  Object.freeze({ value: '', label: '纯文本', aliases: Object.freeze(['plain', 'plaintext', 'text', 'txt', '纯文本', '无']) }),
  Object.freeze({ value: 'bash', label: 'Bash', aliases: Object.freeze(['sh', 'shell', 'zsh']) }),
  Object.freeze({ value: 'c', label: 'C', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'cmake', label: 'CMake', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'cpp', label: 'C++', aliases: Object.freeze(['c++', 'cc', 'cxx', 'hpp']) }),
  Object.freeze({ value: 'csharp', label: 'C#', aliases: Object.freeze(['c#', 'cs']) }),
  Object.freeze({ value: 'css', label: 'CSS', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'dockerfile', label: 'Dockerfile', aliases: Object.freeze(['docker']) }),
  Object.freeze({ value: 'go', label: 'Go', aliases: Object.freeze(['golang']) }),
  Object.freeze({ value: 'html', label: 'HTML', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'java', label: 'Java', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'javascript', label: 'JavaScript', aliases: Object.freeze(['js', 'jsx', 'node']) }),
  Object.freeze({ value: 'json', label: 'JSON', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'kotlin', label: 'Kotlin', aliases: Object.freeze(['kt']) }),
  Object.freeze({ value: 'makefile', label: 'Makefile', aliases: Object.freeze(['make']) }),
  Object.freeze({ value: 'markdown', label: 'Markdown', aliases: Object.freeze(['md']) }),
  Object.freeze({ value: 'php', label: 'PHP', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'python', label: 'Python', aliases: Object.freeze(['py', 'py3', 'python3']) }),
  Object.freeze({ value: 'ruby', label: 'Ruby', aliases: Object.freeze(['rb']) }),
  Object.freeze({ value: 'rust', label: 'Rust', aliases: Object.freeze(['rs']) }),
  Object.freeze({ value: 'sql', label: 'SQL', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'swift', label: 'Swift', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'typescript', label: 'TypeScript', aliases: Object.freeze(['ts', 'tsx']) }),
  Object.freeze({ value: 'xml', label: 'XML', aliases: Object.freeze([]) }),
  Object.freeze({ value: 'yaml', label: 'YAML', aliases: Object.freeze(['yml']) }),
]);

const KEYS = new Map(CODE_BLOCK_LANGUAGES.map((entry, index) => [entry.value, index]));

/**
 * 规范化围栏语言属性：null/undefined/'' → null（纯文本），其余保留原字符串
 * （不做大小写/别名归一化，保证未知既有语言“原样保留”）。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeCodeLanguage(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text === '' ? null : text;
}

/**
 * 语言显示名：已知用 label，空/纯文本用「纯文本」，未知原样返回。
 * @param {unknown} value
 * @returns {string}
 */
export function codeLanguageLabel(value) {
  const normalized = normalizeCodeLanguage(value);
  if (normalized === null) return noteEditorT('note.editor.code.plainText');
  const index = KEYS.get(normalized);
  return index === undefined ? normalized : CODE_BLOCK_LANGUAGES[index].label;
}

/**
 * 选项值（写入 `data-codeblock-language-option` 与比较用）：纯文本为 ''，
 * 其余为原始语言字符串。
 * @param {unknown} value
 * @returns {string}
 */
export function codeLanguageOptionValue(value) {
  const normalized = normalizeCodeLanguage(value);
  return normalized === null ? '' : normalized;
}

/**
 * 搜索/列出语言选项。
 *
 * 匹配字段：label、value、aliases（大小写不敏感）；得分顺序：完全相等 → 前缀 →
 * 子串，同分按目录顺序。当前语言若是未知既有语言，会在列表最前合成一个
 * `{ value: 当前原值, label: 当前原值, unknown: true }` 选项（仅当空查询或
 * 原值包含查询词时），使其在打开浮层时可见、可选且不被改写。
 *
 * @param {unknown} rawQuery
 * @param {unknown} [currentLanguage]
 * @returns {{ value: string, label: string, aliases: string[], unknown?: boolean }[]}
 */
export function searchCodeLanguages(rawQuery, currentLanguage) {
  const query = String(rawQuery === null || rawQuery === undefined ? '' : rawQuery).trim().toLowerCase();
  const current = normalizeCodeLanguage(currentLanguage);
  const results = [];

  if (current !== null && !KEYS.has(current)) {
    const haystack = current.toLowerCase();
    if (query === '' || haystack.includes(query)) {
      let score = 2;
      if (query !== '') {
        if (haystack === query) score = 0;
        else if (haystack.startsWith(query)) score = 1;
      }
      results.push({ entry: { value: current, label: current, aliases: [], unknown: true }, score, index: -1 });
    }
  }

  CODE_BLOCK_LANGUAGES.forEach((entry, index) => {
    const fields = [entry.label, entry.value, ...entry.aliases]
      .map(field => String(field || '').toLowerCase())
      .filter(Boolean);
    let score = Infinity;
    if (query === '') {
      score = 3;
    } else {
      for (const field of fields) {
        if (field === query) score = Math.min(score, 0);
        else if (field.startsWith(query)) score = Math.min(score, 1);
        else if (field.includes(query)) score = Math.min(score, 2);
      }
    }
    if (score !== Infinity) results.push({ entry, score, index });
  });

  results.sort((a, b) => a.score - b.score || a.index - b.index);
  // 纯文本的显示名跟随当前语言；匹配字段仍是目录里的原始 label/aliases。
  return results.map(result => (
    result.entry.value === ''
      ? { ...result.entry, label: noteEditorT('note.editor.code.plainText') }
      : result.entry
  ));
}
