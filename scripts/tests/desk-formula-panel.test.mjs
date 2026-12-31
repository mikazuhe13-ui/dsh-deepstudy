import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { chrome, notePage } from './note-browser-fixture.mjs';

const base = new URL('../../lib/loop/client/', import.meta.url);
const read = path => readFileSync(new URL(path, base), 'utf8');
const source = read('note-formula.js');
const css = read('note-formula.css');
function panelAPI(engine) {
  const zh = {}, en = {};
  const api = new Function('lessonKatex', 'LOOP_ZH', 'LOOP_EN', source +
    '\nreturn { noteRenderFormula, noteFormulaTemplate };')(() => engine, zh, en);
  return { ...api, zh, en };
}

test('renderer bounds expansion, never trusts input and preserves rejected TeX as plain text', () => {
  const calls = [];
  const { noteRenderFormula } = panelAPI({ render(tex, target, options) {
    calls.push({ tex, options });
    if (tex.includes('bad')) throw new Error('parse failure');
  } });
  const target = {};
  assert.equal(noteRenderFormula('x^2', true, target), true);
  const options = calls[0].options;
  assert.equal(options.output, 'mathml');
  assert.equal(options.displayMode, true);
  assert.equal(options.trust, false);
  assert.equal(options.throwOnError, true);
  assert.equal(options.strict, 'error');
  assert.ok(options.maxExpand > 0 && options.maxExpand <= 200);
  assert.ok(options.maxSize > 0 && options.maxSize <= 8);
  for (const tex of ['', '  ', 'x'.repeat(2049), 'a\nb', '$a$', 'x$$y']) {
    assert.equal(noteRenderFormula(tex, false, target), false);
    assert.equal(target.textContent, tex);
  }
  assert.equal(calls.length, 1, 'reject oversized or delimited input before parsing');
  const raw = '<img src=x onerror=bad>';
  assert.equal(noteRenderFormula(raw, false, target), false);
  assert.equal(target.textContent, raw);
  assert.equal(noteRenderFormula('a\nb', true, target), true);
  assert.equal(noteRenderFormula('a\n  \nb', true, target), false, '段落分隔会拆散公式');
  assert.equal(noteRenderFormula('\\$5', false, target), true);
  assert.equal(calls.at(-1).options.displayMode, false);
});

test('templates wrap the selection and select the next editable argument without losing surrounding text', () => {
  const { noteFormulaTemplate } = panelAPI();
  for (const [name, expected, selected] of [
    ['frac', 'a+\\frac{x+y}{b}=z', 'b'], ['sqrt', 'a+\\sqrt{x+y}=z', ''],
    ['sup', 'a+{x+y}^{2}=z', '2'], ['sub', 'a+{x+y}_{i}=z', 'i'],
  ]) {
    const { tex, from, to } = noteFormulaTemplate('a+x+y=z', 2, 5, name);
    assert.equal(tex, expected);
    assert.equal(tex.slice(from, to), selected);
  }
  assert.equal(noteFormulaTemplate('x', 1, 1, 'sup').tex, 'x^{2}');
  for (const name of ['frac', 'sqrt', 'sup', 'sub', 'sum', 'int']) {
    const { tex, from, to } = noteFormulaTemplate('', 0, 0, name);
    assert.ok(tex && tex.slice(from, to), name);
  }
});

test('formula labels are bilingual and panel styles cannot leak to other editors or the host', () => {
  const { zh, en } = panelAPI();
  assert.equal(zh['note.formula'], '公式');
  assert.equal(en['note.formula'], 'Formula');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of Object.keys(zh)) assert.ok(zh[key].trim() && en[key].trim());
  assert.ok(css);
  const result = transformSync(css, { loader: 'css' });
  assert.deepEqual(result.warnings, []);
  for (const [, selectors] of result.code.matchAll(/([^{}]+)\{[^{}]+\}/g)) {
    for (const selector of selectors.trim().split(/,\s*\n\s*/)) assert.match(selector, /^\.loop-note-(?:editor|formula)\b.*$/, selector);
  }
  assert.doesNotMatch(result.code, /position:\s*fixed|#[0-9a-f]{3,8}\b|!important/i);
});

async function mount(t, { initial, dark = false, language = 'zh', width = 260 }) {
  const page = await notePage(t, { dark, width, height: 620 });
  await page.addStyleTag({ content: read('desk-notes.css') + '\n' + css });
  await page.addScriptTag({ content: read('../../katex/katex.min.js') });
  await page.addScriptTag({ content: `(() => {
    const { useState, useRef, useEffect, createElement:h } = React;
    ${read('locale-strings.js').replace(/^export /gm, '')}
    const lessonKatex = () => window.katex;
    const loopT = key => (${language === 'zh' ? 'LOOP_ZH' : 'LOOP_EN'})[key] || key;
    ${source}
    window.renderMath = noteRenderFormula;
    window.startPanel = initial => {
      window.applied = []; window.cancelled = 0; window.accept = true;
      const props = { initial, onApply: draft => { applied.push(draft); return accept; }, onCancel: () => { cancelled++; } };
      ReactDOM.createRoot(document.getElementById('mount')).render(h('div', { className:'loop-desk-notes' },
        h('div', { className:'loop-dn-editor loop-note-editor' }, h(NoteFormulaPanel, props))));
    };
  })();` });
  await page.evaluate(data => startPanel(data), initial);
  const panel = page.locator('.loop-note-formula-panel');
  await panel.waitFor();
  const input = panel.locator('textarea');
  return { page, panel, input, apply: panel.locator('.loop-note-formula-apply') };
}

test('表格内限制为单行；多行和空段有修正提示，不提交损坏公式', { skip: !chrome }, async t => {
  const { page, panel, input, apply } = await mount(t, { initial: { tex: 'x', display: false, inlineOnly: true } });
  assert.equal(await panel.locator('button[data-display="true"]').isDisabled(), true);
  await input.fill('a\nb');
  assert.equal(await apply.isDisabled(), true);
  assert.match(await panel.locator('[role=alert]').innerText(), /表格/);
  await input.press('Control+Enter');
  assert.deepEqual(await page.evaluate(() => applied), []);
});

test('React + local KaTeX: 260px dark sidebar inserts templates, toggles display, and only applies on request', { skip: !chrome }, async t => {
  const initial = { tex: '', display: false, raw: '', token: 'lesson-2' };
  const { page, panel, input, apply } = await mount(t, { initial, dark: true });
  assert.ok(await input.evaluate(el => document.activeElement === el));
  assert.ok(await apply.isDisabled());
  await panel.locator('[data-template="frac"]').click();
  await panel.locator('.loop-note-formula-preview math mfrac').waitFor();
  await page.keyboard.type('x+1');
  assert.equal(await input.inputValue(), '\\frac{x+1}{b}');
  await panel.locator('button[data-display="true"]').click();
  await panel.locator('math[display="block"]').waitFor();
  assert.deepEqual(await page.evaluate(() => applied), []);
  await input.press('Control+Enter');
  assert.deepEqual(await page.evaluate(() => applied), [{ ...initial, display: true, tex: '\\frac{x+1}{b}' }]);
  for (const name of ['sqrt', 'sup', 'sub', 'sum', 'int']) {
    await input.fill('');
    await panel.locator(`[data-template="${name}"]`).click();
    await panel.locator('math').waitFor();
    assert.ok(await apply.isEnabled(), name);
  }
  await input.fill('x+'.repeat(400) + 'y');
  await panel.locator('math').waitFor();
  assert.ok(await panel.evaluate(el => [el, el.parentElement, el.closest('.loop-root')].every(n => n.clientWidth >= n.scrollWidth)));
  assert.ok(await panel.locator('.loop-note-formula-preview').evaluate(el => el.scrollWidth > el.clientWidth));
  assert.ok(await panel.evaluate(el => el.offsetHeight < 360 && [...el.querySelectorAll('button')].every(b => b.clientWidth >= b.scrollWidth)));
});

test('invalid input and failed edits preserve the draft; composing Esc and Enter are not panel shortcuts', { skip: !chrome }, async t => {
  const initial = { tex: 'a^2', display: false, raw: '$a^2$', token: 'original' };
  const { page, panel, input, apply } = await mount(t, { initial, language: 'en', width: 660 });
  await panel.locator('math msup').waitFor();
  for (const tex of ['\\frac{', 'x'.repeat(2049), 'a\nb', '$$x$$']) {
    await input.fill(tex);
    await panel.locator('[aria-invalid="true"]').waitFor();
    assert.ok(await apply.isDisabled());
    assert.equal(await input.inputValue(), tex);
    await input.press('Control+Enter');
  }
  await input.fill('z+1');
  await panel.locator('math').waitFor();
  await input.evaluate(el => {
    for (const key of ['Escape', 'Enter']) el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, ctrlKey: true, bubbles: true }));
    window.accept = false;
  });
  assert.deepEqual(await page.evaluate(() => [applied, cancelled]), [[], 0]);
  await apply.click();
  await panel.getByRole('alert').waitFor();
  assert.equal(await input.inputValue(), 'z+1');
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await input.press('Escape');
  assert.deepEqual(await page.evaluate(() => [applied, cancelled]), [[{ ...initial, tex: 'z+1' }], 1]);
  assert.ok(await panel.getByRole('button', { name: 'Cancel' }).isVisible());
});

test('long inline and block math stay inside a note, malformed markup is inert, unsafe commands cannot create links', { skip: !chrome }, async t => {
  const { page } = await mount(t, { initial: { tex: '', display: false } });
  const result = await page.evaluate(() => {
    const parent = document.querySelector('.loop-note-editor');
    const el = document.createElement('span'); el.className = 'loop-note-formula'; parent.append(el);
    const sizes = [false, true].map(display => {
      el.dataset.display = String(display);
      const ok = renderMath('a+'.repeat(100) + '1', display, el);
      return ok && el.clientWidth < el.scrollWidth && parent.clientWidth >= parent.scrollWidth;
    });
    const bad = '\\frac{<img src=x onerror=alert(1)>';
    const fallback = !renderMath(bad, false, el) && el.textContent === bad && !el.querySelector('img');
    renderMath('\\href{https://example.org}{x}', false, el);
    return [sizes, fallback, !!el.querySelector('a, [href]')];
  });
  assert.deepEqual(result, [[true, true], true, false]);
});

test('editing wraps the active range, blocks accidental note saves, and applies exactly once via Meta+Enter', { skip: !chrome }, async t => {
  const initial = { tex: 'a+x+y=z', display: false, raw: '\\(a+x+y=z\\)', token: 'edit-1' };
  const { page, panel, input } = await mount(t, { initial });
  await input.evaluate(el => el.setSelectionRange(2, 5));
  await panel.locator('[data-template="sqrt"]').click();
  const tex = 'a+\\sqrt{x+y}=z';
  assert.equal(await input.inputValue(), tex);
  const blocked = await input.evaluate(el => {
    const save = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(save);
    return save.defaultPrevented;
  });
  assert.ok(blocked, 'Ctrl+S must not reach the outer note or browser while editing a formula');
  await panel.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => applied), []);
  await input.press('Meta+Enter');
  assert.deepEqual(await page.evaluate(() => applied), [{ ...initial, tex }]);
});
