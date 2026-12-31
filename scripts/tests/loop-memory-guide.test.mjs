import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

const source = await readFile(new URL('../../lib/loop/client/memory.js', import.meta.url), 'utf8');

// Render the client fragment with persistent hook slots and a local memory route.
function mount(sessions, events = 0) {
  const slots = [], calls = [], dirty = [];
  let cursor, effects, nodes;
  const render = vm.runInNewContext(source + '\nMemorySettings', {
    h(type, props, ...children) {
      const node = { type, ...props, children };
      nodes.push(node);
      return node;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index] || deps.some((dep, i) => dep !== slots[index][i])) effects.push(effect);
      slots[index] = deps;
    },
    window: { confirm: () => false },
    useLoopDesign: () => ({}), learnerTimeZone: () => 'UTC', loopCurrentAreaTitle: () => 'demo',
    LOOP_CAL_DEFAULTS: [], LOOP_DENSITIES: [], LOOP_ACCENTS: [], LOOP_THEMES: [],
    loopT: key => key, errorText: String, relativeText: String,
    async loopCall(route, body) {
      calls.push(body);
      if (body.op === 'sessions') return sessions();
      if (body.op === 'read') return { memory: { sections: [{ heading: '我是谁', body: '' }] } };
      if (body.op === 'profile') return { profile: { empty: !events, events, layers: { behavior: [] }, behavior: {}, metrics: [] } };
      if (body.op === 'distill') return { session: { events: 1, nodes: [], candidates: [{ key: 'fact', content: 'preview' }] } };
      return {};
    },
  });
  const onDirtyChange = (id, value) => dirty.push([id, value]);
  async function update() {
    await setImmediate();
    cursor = 0; effects = []; nodes = [];
    render({ open: true, onDirtyChange });
    effects.forEach(effect => effect());
  }
  return { update, calls, dirty, find: key => nodes.find(node => node.children.includes(key)),
    field: key => nodes.find(node => node.type === 'textarea' && node['aria-label'] === key) };
}

test('session failure is not an empty list; retry preserves the profile draft', async () => {
  let attempts = 0;
  const ui = mount(() => {
    if (!attempts++) throw Error('offline');
    return { sessions: [] };
  });
  await ui.update(); await ui.update();
  assert.ok(ui.find('memory.sessions.failed'));
  assert.ok(!ui.find('memory.sessions.none'));
  const who = ui.field('memory.section.who');
  let focused = false;
  who.ref.current = { focus() { focused = true; } };
  ui.find('memory.guide.edit').onClick();
  assert.ok(focused);
  who.onChange({ target: { value: 'draft' } });
  ui.find('memory.sessions.retry').onClick();
  await ui.update(); await ui.update();
  assert.ok(ui.find('memory.sessions.none'));
  assert.ok(!ui.find('memory.sessions.failed'));
  assert.equal(ui.field('memory.section.who').value, 'draft');
  assert.deepEqual(ui.dirty.at(-1), ['memory', true]);
  ui.find('memory.refresh').onClick();
  await ui.update(); await ui.update();
  assert.equal(ui.field('memory.section.who').value, 'draft');
  assert.equal(ui.calls.filter(x => x.op === 'read').length, 1);
});

test('latest session uses an empty id and preview does not write', async () => {
  const ui = mount(() => ({ sessions: [{ sessionId: 'abc', events: 1 }] }));
  await ui.update(); await ui.update();
  assert.ok(!ui.find('memory.sessions.none'));
  assert.ok(!ui.find('memory.layerEmpty.basic'));
  ui.find('memory.distill.run').onClick();
  await ui.update();
  assert.equal(ui.calls.find(x => x.op === 'distill').sessionId, '');
  assert.ok(ui.find('memory.distill.write'));
  assert.ok(!ui.calls.some(x => x.op === 'save'));
});

test('older events without session ids still support latest-session distillation', async () => {
  const ui = mount(() => ({ sessions: [] }), 2);
  await ui.update(); await ui.update();
  assert.ok(!ui.find('memory.sessions.none'));
  assert.equal(ui.find('memory.distill.run').disabled, false);
  ui.find('memory.distill.run').onClick();
  await ui.update();
  assert.equal(ui.calls.find(x => x.op === 'distill').sessionId, '');
});
