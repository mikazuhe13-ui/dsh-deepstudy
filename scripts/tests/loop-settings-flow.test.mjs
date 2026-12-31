import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = file => readFileSync(new URL('../../lib/loop/client/' + file, import.meta.url), 'utf8');
const app = source('app.js');
const today = source('today.js');

// Run component handlers with retained state, including a new parent callback on each render.
function fixture(code, component) {
  const slots = [];
  let i, nodes;
  function useState(initial) {
    const n = i++;
    if (!(n in slots)) slots[n] = typeof initial === 'function' ? initial() : initial;
    return [slots[n], value => { slots[n] = typeof value === 'function' ? value(slots[n]) : value; }];
  }
  const render = vm.runInNewContext(code + '\n' + component, {
    useState, useRef: current => useState({ current })[0], useEffect() {}, useCallback: fn => fn,
    loopT: key => key, useLoopLocaleRevision() {}, LOOP_RELEASE_NAME: 'test', Icon: 'Icon',
    GeneralSettings: 'general', readPrefs: () => ({}), writePrefs: () => true, loopStartupChoice: () => 'last', loopPracticeTabChoice: () => 'sets',
    LOOP_STARTUP_VIEWS: ['last'], LOOP_PRACTICE_TABS: ['sets', 'mistakes'], loopResetPrefs: () => true, window: { dispatchEvent() {} },
    LearnerProfile: 'profile', MemorySettings: 'memory', ReadingSettings: 'reading', DesignSettings: 'design',
    RetrievalSettings: 'retrieval', MultimodalSettings: 'multimodal',
    h(type, props, ...children) { const node = { type, ...props, children }; nodes.push(node); return node; },
  });
  return props => { i = 0; nodes = []; render(props); return nodes; };
}

test('visiting another category retains mounted panels and selection through a parent render', () => {
  const render = fixture(app.slice(app.indexOf('function SettingsDialog'), app.indexOf('function LoopRoot')), 'SettingsDialog');
  const draw = () => render({ open: true, onClose() {} });
  const panel = (nodes, id) => nodes.find(n => n.key === id && typeof n.hidden === 'boolean');
  const first = draw();
  assert.equal(panel(first, 'general').hidden, false);
  assert.equal(panel(first, 'reading'), undefined);
  assert.ok(!first.some(n => n.type === 'option' && n.value === 'reading'));
  first.find(n => n.type === 'select').onChange({ target: { value: 'design' } });
  assert.equal(panel(draw(), 'general').hidden, true);
  assert.equal(panel(draw(), 'design').hidden, false);
});

test('failed trap is visible without opening profile editor and keeps the text', async () => {
  const render = fixture(today.slice(today.indexOf('function LearnerProfile'), today.indexOf('function Clues')), 'LearnerProfile');
  const draw = () => render({ profile: {}, onTrap: async () => false });
  const entry = () => draw().find(n => n.placeholder === 'today.profile.trapPh');
  entry().onChange({target: {value: 'my issue'}});
  await draw().find(n => n.children.includes('today.profile.add')).onClick();
  assert.ok(draw().some(n => n.role === 'alert'));
  assert.equal(entry().value, 'my issue');
});

test('failed profile save remains dirty and retry submits the same draft', async () => {
  const render = fixture(today.slice(today.indexOf('function LearnerProfile'), today.indexOf('function Clues')), 'LearnerProfile');
  const attempts = [];
  const draw = () => render({ profile: {}, onSave: async patch => attempts.push(patch.goal) === 2 });
  const click = key => draw().find(n => n.children.includes('today.profile.' + key)).onClick();
  click('begin');
  draw().find(n => n.placeholder === 'today.profile.goalPh').onChange({ target: { value: 'draft' } });
  await click('save');
  assert.ok(draw().some(n => n['data-loop-dirty']));
  assert.ok(draw().some(n => n.role === 'alert'));
  await click('save');
  assert.deepEqual(attempts, ['draft', 'draft']);
  assert.ok(!draw().some(n => n['data-loop-dirty']));
});
