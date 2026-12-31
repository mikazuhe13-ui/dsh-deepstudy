import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transformSync } from 'esbuild';

// Check the CSS emitted by the project's parser. This is a stylesheet contract,
// not a substitute for measuring the mounted DSH panel in a browser.
const file = new URL('../../lib/loop/client/desk-layout.css', import.meta.url);
const { code, warnings } = transformSync(existsSync(file) ? readFileSync(file, 'utf8') : '', { loader: 'css' });
const rules = [...code.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(({ index, 1: selectors, 2: declarations }) => ({
  index,
  // esbuild puts selector lists on separate lines, keeping :is(...) intact.
  selectors: selectors.trim().split(/,\s*\n\s*/),
  declarations: Object.fromEntries([...declarations.matchAll(/([\w-]+): ([^;]+);/g)].map(([, k, v]) => [k, v])),
}));
function styles(target, sheet = rules) {
  return Object.assign({}, ...sheet.filter(r => r.selectors.some(s => s.endsWith(target))).map(r => r.declarations));
}

test('layout compiles without leaking a selector to the host, notes editor or other views', () => {
  assert.deepEqual(warnings, []);
  assert.ok(rules.length, 'no layout CSS was emitted');
  for (const { selectors } of rules) for (const selector of selectors) {
    assert.match(selector, /^\.loop-(?:root\b|view-(?:courses|today|practice|panorama)\b)/);
    assert.match(selector, /\.loop-(?:topbar|view-(?:courses|today|practice|panorama))\b/, selector);
    assert.doesNotMatch(selector, /\.loop-(?:notes|note-editor|view-notes|settings|cal-|kn-|fav-)|ProseMirror/);
  }
  assert.doesNotMatch(code, /#[\da-f]{3,8}\b|prefers-color-scheme|!important/i);
});

test('course reader keeps its own scrollport and puts tools before a long lesson by default', () => {
  const main = styles('.loop-course-main');
  assert.equal(main['overflow-y'], 'auto');
  assert.equal(main['min-height'], '0');
  assert.equal(styles('.loop-view-courses').height, '100%');
  assert.match(main.container, /\/ size$/);
  const base = rules.filter(rule => rule.index < code.indexOf('@container ' + main.container.split(' ')[0]));
  assert.equal(styles('.loop-reader-side', base).position, 'static');
  assert.ok(Number(styles('.loop-reader-side', base).order) < 0, 'tools should not follow the whole lesson');
  assert.equal(styles('.loop-reader-cols', base)['grid-template-columns'], 'minmax(0, 1fr)');
});

test('resizing the course list must not make the reading tools oscillate at the cutoff', () => {
  // ResizeObserver watches main.clientWidth; a scrollbar that appears only when
  // the tools are open would narrow the content and close them again.
  const main = styles('.loop-course-main');
  assert.equal(main['scrollbar-gutter'], 'stable');
  const course = styles('.loop-courses:not(.loop-state-page)');
  assert.ok(course.container);
  const railQuery = code.match(/@container (\S+) \(max-width: (\d+)px\) \{\s*\.loop-view-courses \.loop-course-rail \{/);
  assert.ok(railQuery && course.container.startsWith(railQuery[1] + ' '));
  assert.ok(Number(railQuery[2]) >= 990, 'collapse the directory before squeezing the two reader tracks');
  const rail = styles('.loop-course-rail');
  assert.equal(rail['flex-direction'], 'row');
  assert.equal(rail.overflow, 'auto');
  assert.match(rail['grid-area'], /^1 \/ 1 \/ 2 \/ -1$/);
  assert.match(main['grid-area'], /^2 \/ 1 \/ -1 \/ -1$/);
});

test('wide reader uses its own available width, leaves a readable text column and bounds sticky tools', () => {
  const [container] = (styles('.loop-course-main').container || '').split(' ');
  const breakpoint = code.match(/@container (\S+) \(min-width: (\d+)px\) \{\s*\.loop-view-courses \.loop-reader\.is-side-open \{/);
  assert.ok(breakpoint, 'missing side-by-side reader container query');
  assert.equal(breakpoint[1], container);
  const reader = styles('.loop-reader.is-side-open');
  const tracks = reader['grid-template-columns']?.match(/^minmax\(0, 1fr\) clamp\((\d+)px, (\d+)cqw, (\d+)px\)$/);
  assert.ok(tracks, 'tools must not use a rigid viewport-sized track');
  const [, min, fraction, max] = tracks.map(Number);
  const gap = parseFloat(reader['column-gap']);
  for (const width of [Number(breakpoint[2]), 820, 1024, 1200]) {
    assert.ok(width >= Number(breakpoint[2]), `${width}px must support two columns`);
    const tools = Math.min(max, Math.max(min, width * fraction / 100));
    assert.ok(tools >= 340 && tools <= 420, `tools at ${width}px: ${tools}`);
    assert.ok(width - tools - gap >= 390, `text squeezed at ${width}px`);
  }
  const side = styles('.loop-reader-side');
  assert.equal(side.position, 'sticky');
  assert.match(side.height, /cqh/);
  assert.equal(side['grid-row'], '1 / -1');
  assert.equal(styles('.loop-reader-cols').display, 'contents');
});

test('focus remains visible and course rows do not shift on hover', () => {
  const focus = rules.filter(r => r.selectors.some(s => s.includes('.loop-node-item') && s.includes(':focus-visible')));
  assert.ok(focus.some(r => /solid/.test(r.declarations.outline)), 'missing visible lesson focus indicator');
  const row = styles('.loop-node-item');
  assert.ok(row['border-radius'] && row['border-radius'] !== '0');
  assert.doesNotMatch(row.transition || '', /\b(padding|all)\b/);
  const hover = styles('.loop-node-item:hover');
  assert.ok(hover['border-color'] || hover.background);
  assert.ok(!Object.keys(hover).some(k => k.startsWith('padding')));
});

test('today review is a content-sized card, not the standalone full-screen quiz', () => {
  const review = styles('.loop-review');
  assert.equal(review.height, 'auto');
  assert.equal(review.overflow, 'visible');
  assert.ok(rules.some(r => r.selectors.some(s => s.includes('.loop-view-today') && s.endsWith('.loop-review'))));
});
