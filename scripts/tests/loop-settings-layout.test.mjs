import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transformSync } from 'esbuild';

// Stylesheet contracts only; integration checks measure the mounted dialog.
const file = new URL('../../lib/loop/client/settings.css', import.meta.url);
const { code, warnings } = transformSync(existsSync(file) ? readFileSync(file, 'utf8') : '', { loader: 'css' });
const panel = '.loop-settings-panel';
function rules(css, selector) {
  return [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
    .filter(([, list]) => list.trim().split(/,\s*\n\s*/).includes(selector))
    .map(([, , body]) => body).join('\n');
}

test('settings styles are scoped and use the host keyboard focus ring', () => {
  assert.deepEqual(warnings, []);
  for (const [, selectors] of code.matchAll(/([^{}]+)\{[^{}]+\}/g)) {
    for (const s of selectors.trim().split(/,\s*\n\s*/)) assert.ok(s.startsWith(panel), s);
  }
  assert.match(code, /:focus-visible\s*\{[^}]*outline: [^;]*var\(--dsw-focus-ring-color/);
});

test('discard confirmation stays in the panel and scrolls on short screens', () => {
  const style = rules(code, `${panel} .loop-settings-confirm`);
  assert.match(style, /position: absolute/);
  assert.match(style, /inset: 0/);
  assert.match(style, /overflow-y: auto/);
  assert.match(style, /flex-wrap: wrap/);
});

test('long English labels and actions wrap rather than clipping', () => {
  assert.match(rules(code, panel), /overflow-wrap: anywhere/);
  for (const selector of ['.loop-settings-nav-label', '.loop-settings-results button', '.loop-btn']) {
    assert.match(rules(code, `${panel} ${selector}`), /white-space: normal/, selector);
  }
  assert.match(rules(code, `${panel} .loop-settings-nav-item`), /height: auto/);
});

test('320px layout keeps search and replaces the grouped list with a bounded select', () => {
  const [desktop, mobile] = code.split('@media (max-width: 640px)');
  assert.ok(mobile);
  assert.match(rules(desktop, `${panel} .loop-settings-mobile`), /display: none/);
  assert.match(rules(mobile, `${panel} .loop-settings-mobile`), /display: block/);
  assert.match(rules(mobile, `${panel} .loop-settings-nav-list`), /display: none/);
  for (const control of ['search', 'mobile']) {
    const style = rules(desktop, `${panel} .loop-settings-${control}`);
    assert.match(style, /min-width: 0;/);
    assert.match(style, /width: 100%;/);
  }
  assert.doesNotMatch(rules(code, `${panel} .loop-settings-search`), /display: none/);
});
