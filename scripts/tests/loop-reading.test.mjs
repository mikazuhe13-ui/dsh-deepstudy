import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = file => readFileSync(new URL('../../lib/loop/client/' + file, import.meta.url), 'utf8');
const script = new vm.Script([source('runtime.js'), source('design.js'),
  '({ loopDesignAttrs, loopDesign, ReadingSettings })'].join('\n'));

function mount(initial) {
  let stored = JSON.stringify(initial);
  const storage = {
    getItem(key) { assert.equal(key, 'deepstudy.prefs.v4'); return stored; },
    setItem(key, value) {
      if (this.denied) throw new Error('storage unavailable');
      stored = value;
    },
  };
  const React = {
    Component: class {},
    createElement: (tag, props, ...children) => ({ tag, ...props, children: children.flat() }),
    useState: init => [init(), () => {}], useEffect() {},
  };
  const api = script.runInNewContext({ React, localStorage: storage, LOOP_ZH: {} });
  const controls = () => {
    const nodes = [];
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      nodes.push(node); node.children.forEach(walk);
    }
    walk(api.ReadingSettings({ open: true }));
    return nodes;
  };
  return { storage, prefs: () => JSON.parse(stored), attrs: () => api.loopDesignAttrs(api.loopDesign()), controls,
    click(key) { controls().find(n => n.tag === 'button' && JSON.stringify(n.children).includes(key)).onClick(); },
  };
}

test('legacy and invalid choices use defaults independently; reset preserves other preferences', () => {
  const old = { designAccent: 'rose', area: 'one', other: { enabled: true } };
  const view = mount({ ...old, readingFont: 'large', readingSpacing: ['loose'], readingWidth: 'invalid' });
  assert.equal(view.attrs()['data-reading-font'], 'large');
  assert.equal(view.attrs()['data-reading-spacing'], 'default');
  assert.equal(view.attrs()['data-reading-width'], 'default');
  assert.equal(view.controls().filter(n => n['aria-checked'] === true).length, 3);
  view.click('reading.loose');
  view.click('reading.wide');
  assert.equal(view.attrs()['data-reading-spacing'], 'loose');
  assert.equal(view.attrs()['data-reading-width'], 'wide');
  view.click('reading.reset');
  assert.deepEqual(view.prefs(), { ...old, readingFont: 'default', readingSpacing: 'default', readingWidth: 'default' });
});

test('rejected writes update the session, show a warning, and retry all reading choices', () => {
  const view = mount({ area: 'two' });
  view.storage.denied = true;
  view.click('reading.small');
  assert.equal(view.attrs()['data-reading-font'], 'small');
  assert.ok(view.controls().some(n => n.role === 'alert'));
  assert.deepEqual(view.prefs(), { area: 'two' });
  view.storage.denied = false;
  view.click('reading.compact');
  assert.equal(view.prefs().readingFont, 'small');
  assert.equal(view.prefs().readingSpacing, 'compact');
  assert.ok(!view.controls().some(n => n.role === 'alert'));
});

test('a denied read cannot erase unrelated preferences even if writes still work', () => {
  const view = mount({ area: 'one', designTheme: 'dark' });
  view.storage.getItem = () => { throw new Error('blocked'); };
  view.click('reading.large');
  assert.deepEqual(view.prefs(), { area: 'one', designTheme: 'dark' });
  assert.ok(view.controls().some(n => n.role === 'alert'));
});

test('arrow keys move the current reading radio and keep one checked per group', () => {
  const view = mount({ area: 'three' });
  const groups = view.controls().filter(n => n && n.role === 'radiogroup');
  assert.equal(groups.length, 3);
  for (const group of groups) {
    const radios = group.children.filter(n => n && n.role === 'radio');
    assert.equal(radios.length, 3);
    assert.equal(radios.filter(n => n['aria-checked'] === true).length, 1);
  }
  let prevented = 0;
  groups[0].onKeyDown({ key: 'ArrowRight', preventDefault: () => { prevented++; }, currentTarget: { querySelectorAll: () => [] } });
  assert.equal(prevented, 1);
  assert.equal(view.prefs().readingFont, 'large');
  assert.equal(view.attrs()['data-reading-font'], 'large');
});

test('notes do not opt in to course typography', () => {
  const render = vm.runInNewContext(source('courses.js') + '\nMarkdownView', {
    useMemo: fn => fn(), h: (tag, props) => props,
  });
  assert.equal(render({ source: 'Text' })['data-reading-body'], undefined);
  assert.equal(render({ source: 'Text', readingBody: true })['data-reading-body'], '');
});
