/**
 * 笔记编辑器（vendor）的文案解析。
 *
 * 编辑器由 esbuild 打成独立 CJS vendor，作用域里没有宿主的 loopT；宿主通过
 * `createNoteEngine({ t })` / `engine.setTranslator(fn)` 注入翻译函数。没有注入
 * （独立浏览器测试、旧 bundle）时按与 runtime.js 相同的规则回退 LOOP_ZH 并插值，
 * 因此默认界面仍是中文，字典也不需要在这里重复一份。
 */

import { LOOP_ZH } from '../locale-strings.js';

let currentTranslator = null;

/** 注入宿主翻译函数（`null`/非函数 = 恢复内置中文回退）。 */
export function setNoteEditorTranslator(fn) {
  currentTranslator = typeof fn === 'function' ? fn : null;
}

/**
 * 解析一条编辑器文案；缺键回 key，`{name}` 用 params 插值。
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function noteEditorT(key, params) {
  if (currentTranslator) {
    try {
      const text = currentTranslator(key, params || {});
      if (typeof text === 'string' && text) return text;
    } catch {
      /* 注入方异常时退回内置中文表 */
    }
  }
  const text = LOOP_ZH[key] || key;
  if (!params) return text;
  return Object.entries(params).reduce(
    (out, [name, value]) => out.split('{' + name + '}').join(String(value)),
    text,
  );
}
