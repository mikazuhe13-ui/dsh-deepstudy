import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

const area = 'D:\\Learn', scope = { area, subjectSlug: 'os', nodeId: 'n1', subject: 'OS', title: 'Memory' };
const id = 'deepstudy-qa-a', other = 'deepstudy-learning-b';
const row = (id, fields) => ({ id, title: 'Memory', cwd: area, updatedAt: 123, ...fields });
function host(rows, archivedSessionIds = []) {
  const byId = Object.fromEntries(rows.map(item => [item.id, item]));
  return {
    sessions: { list: { getSnapshot: () => ({ ids: Object.keys(byId), byId, phase: 'ready' }) } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds }) } },
  };
}

// Exercise the shipped zone filter and dictionary in the same lexical scope as the desk.
function load(data = new Map()) {
  const effects = [], states = [];
  let cursor = 0;
  const localStorage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const React = {
    Component: class {},
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
    useState: initial => {
      const at = cursor++;
      if (!(at in states)) states[at] = typeof initial === 'function' ? initial() : initial;
      return [states[at], value => { states[at] = typeof value === 'function' ? value(states[at]) : value; }];
    },
    useRef: current => ({ current }), useEffect: run => effects.push(run), useMemo: fn => fn(),
    useSyncExternalStore: (_, snapshot) => snapshot(),
  };
  const context = vm.createContext({ React, localStorage, window: { localStorage }, effects,
    rerender: () => { cursor = 0; effects.length = 0; },
    remount: () => { cursor = 0; effects.length = 0; states.length = 0; },
    LOOP_ZH: { ...LOOP_ZH }, LOOP_EN: { ...LOOP_EN } });
  for (const name of ['runtime', 'zone', 'desk-chat']) {
    const file = new URL(`../../lib/loop/client/${name}.js`, import.meta.url);
    vm.runInContext(readFileSync(file, 'utf8'), context, { filename: name });
  }
  assert.equal(typeof context.StudyDeskChat, 'function', '课程和右栏需要共用 StudyDeskChat');
  return context;
}

function find(tree, type) {
  if (!tree || !tree.children) return [];
  return [...(tree.type === type ? [tree] : []), ...tree.children.flatMap(child => find(child, type))];
}

test('右栏只列同区未归档、非当前主窗口的学习会话；选中后原地续聊，显式打开才跳转', () => {
  const api = load();
  const ctx = host([row(id), row(other, { cwd: 'd:/learn/' }), row('deepstudy-other', { cwd: 'D:\\Learn2' }),
    row('deepstudy-child', { parentId: id }), row('deepstudy-archived'), row('deepstudy-blank', { blank: true }),
    row('regular')], ['deepstudy-archived']);
  const opened = [];
  ctx.sessions.retain = assert.fail;
  const render = () => {
    api.rerender();
    return api.StudyDeskChat({ ctx, scope: { area }, compact: true, sessionId: id, onOpenSession: sid => opened.push(sid),
      hostKit: { SessionProvider: 'provider', renderFactorySlot: assert.fail } });
  };
  const tree = render();
  assert.equal(find(tree, 'textarea').length, 0, '新会话不再显示自制首问表单');
  assert.deepEqual(find(tree, 'option').map(o => o.props.value), ['', other]);
  find(tree, 'select')[0].props.onChange({ target: { value: other } });
  const selected = render();
  assert.equal(find(selected, api.DeskChatEmbed)[0]?.props.id, other);
  assert.deepEqual(opened, []);
  find(selected, 'button').find(btn => btn.children.includes(api.LOOP_ZH['deskChat.open'])).props.onClick();
  assert.deepEqual(opened, [other]);
});

test('按课节恢复最近选择，反查时保留之前的对话；跨科目、跨区和非学习会话不匹配', () => {
  const data = new Map(), api = load(data);
  api.deskRememberSession(scope, id);
  api.deskRememberSession(scope, other);
  api.deskRememberSession({ ...scope, subjectSlug: 'math' }, 'deepstudy-math');
  api.deskRememberSession({ ...scope, nodeId: 'n2' }, 'deepstudy-next');
  api.deskRememberSession(scope, 'ordinary');
  const restored = load(data);
  assert.deepEqual({ ...restored.deskScopeForSession(area, id) }, scope);
  assert.equal(restored.deskScopeForSession('D:/Learn2', other), null);
  assert.equal(restored.deskScopeForSession(area, 'ordinary'), null);
  const ctx = host([row(id), row(other), row('deepstudy-math'), row('deepstudy-next')]);
  const render = () => restored.StudyDeskChat({ ctx, scope: { ...scope, title: 'Renamed' }, starter: 'ask' });
  const tree = render();
  assert.equal(find(tree, 'select')[0].props.value, other);
  assert.deepEqual(find(tree, 'option').map(o => o.props.value), [other, id]);
  restored.deskRememberSession(scope, id);
  assert.equal(find(render(), 'select')[0].props.value, id);
});

test('归档、移区和子会话不能通过旧索引恢复；Linux 路径区分大小写', () => {
  const api = load();
  api.deskRememberSession(scope, id);
  for (const ctx of [host([row(id)], [id]), host([row(id, { cwd: 'D:/Other' })]), host([row(id, { parentId: other })])]) {
    const tree = api.StudyDeskChat({ ctx, scope, starter: 'ask', sessionId: id, onOpenSession: assert.fail });
    assert.equal(find(tree, 'button').length, 0);
    assert.match(JSON.stringify(tree), /ask/);
  }
  api.deskRememberSession({ ...scope, area: '/Users/A' }, other);
  assert.equal(api.deskScopeForSession('/users/a', other), null);
});

test('旧宿主可转到完整会话，恢复时通知外层但不自动打开或发送', () => {
  const api = load(), ctx = host([row(id)]), opened = [], selected = [];
  api.deskRememberSession(scope, id);
  const tree = api.StudyDeskChat({ ctx, scope, starter: 'ask', onOpenSession: s => opened.push(s), onSessionChange: s => selected.push(s) });
  api.effects.forEach(run => run());
  assert.deepEqual(selected, [id]);
  assert.deepEqual(opened, []);
  const button = find(tree, 'button').find(b => b.children.includes(api.LOOP_ZH['deskChat.open']));
  button.props.onClick();
  assert.deepEqual(opened, [id]);
});

test('嵌入会话在卸载时释放；迟到的 ready 不得重新挂载已经释放的引用', async () => {
  const api = load();
  const ready = Promise.withResolvers();
  let released = 0;
  const reference = { sessionId: id, ready: ready.promise, release() { released++; } };
  let retained;
  const sessions = { retain(target, options) { retained = { target, ...options }; return reference; } };
  const values = [];
  const dispose = api.deskChatHold(sessions, id, value => values.push(value));
  assert.equal(retained.target, id);
  assert.notEqual(retained.source, 'mainView');
  assert.equal(retained.facets?.conversation, true);
  dispose(); ready.resolve({ sessionId: id }); await new Promise(setImmediate);
  assert.equal(released, 1);
  assert.deepEqual(values, []);
  const close = api.deskChatHold(sessions, id, value => values.push(value));
  await new Promise(setImmediate);
  assert.equal(values[0], reference);
  close(); assert.equal(released, 2);
});

test('课程切换工具后保留主动选择的新对话，不让旧会话遮住尚未发送的首问', () => {
  const api = load(), ctx=host([row(id)]);
  api.deskRememberSession(scope,id);
  const tree = api.StudyDeskChat({ctx,scope,starter:'draft',resumeId:''});
  assert.match(JSON.stringify(tree),/draft/);
  assert.equal(find(tree,'select')[0].props.value,'');
});

test('首问回执先于列表到达时不能切回上一条，也不能恢复已从列表消失的归档项', () => {
  const api = load();
  api.deskRememberSession(scope, other);
  api.deskRememberSession(scope, id);
  const render = ctx => api.StudyDeskChat({ ctx, scope, starter: 'ask', sessionId: id });
  assert.equal(find(render(host([row(other)])), 'select')[0].props.value, id);
  assert.equal(find(render(host([], [id])), 'button').length, 0);
  const broken = host([]);
  broken.sessions.list.getSnapshot = () => { throw new Error('host closed'); };
  assert.doesNotThrow(() => render(broken));
});

test('无稳定课节 ID 时可继续本次明确传入的同区对话，但不能据此建立长期绑定', () => {
  const api = load();
  api.deskRememberSession({ area }, id);
  const tree = api.StudyDeskChat({ ctx: host([row(id)]), scope: { area }, starter: 'ask', sessionId: id });
  assert.equal(find(tree, 'select')[0].props.value, id);
  assert.equal(api.deskScopeForSession(area, id), null);
});

test('宿主打开历史失败时仅释放一次并提供降级状态', async () => {
  const api = load();
  let releases = 0;
  const values = [];
  const close = api.deskChatHold({ retain: () => ({ ready: Promise.reject(new Error('offline')), release: () => releases++ }) },
    id, value => values.push(value));
  await new Promise(setImmediate);
  assert.deepEqual(values, [null]);
  assert.equal(releases, 1);
  close(); assert.equal(releases, 1);
});

test('课程手动切换、另开及新首问切回都应通知外层，切换不等于发送', () => {
  const api = load(), ctx = host([row(id), row(other)]), changed = [];
  api.deskRememberSession(scope, id); api.deskRememberSession(scope, other);
  const render = sessionId => {
    api.rerender();
    const tree = api.StudyDeskChat({ ctx, scope, sessionId, starter: 'first question', onSessionChange: sid => changed.push(sid) });
    api.effects.forEach(run => run());
    return tree;
  };
  find(render(), 'select')[0].props.onChange({ target: { value: id } });
  find(render(), 'button').find(b => b.props['aria-label'] === api.LOOP_ZH['deskChat.new']).props.onClick();
  assert.match(JSON.stringify(render()), /first question/);
  api.deskRememberSession(scope, other);
  render(other);
  assert.deepEqual(changed, [other, id, '', other]);
});

test('正文工厂通过 SessionProvider 接收已保留的引用，不复用主会话', async () => {
  const api = load();
  const reference = { sessionId: id, ready: Promise.resolve({ sessionId: id }), release() {} };
  const props = { id, sessions: { retain: () => reference }, hostKit: {
    SessionProvider: 'provider', renderFactorySlot: (name, options) => ({ type: name, props: options, children: [] }),
  } };
  api.DeskChatEmbed(props);
  const cleanup = api.effects[0]();
  await new Promise(setImmediate);
  api.rerender();
  const tree = api.DeskChatEmbed(props);
  const provider = find(tree, 'provider')[0];
  assert.equal(provider.props.session, reference);
  assert.equal(find(provider, 'conversation.content')[0].props.variant, 'embedded');
  cleanup();
});

test('首问发送失败返回空白会话时保留明确的打开入口，不自动重发或退回前一条', () => {
  const api = load();
  api.deskRememberSession(scope, other); api.deskRememberSession(scope, id);
  const ctx = host([row(id, { blank: true }), row(other)]);
  const tree = api.StudyDeskChat({ ctx, scope, sessionId: id, starter: 'ask' });
  assert.equal(find(tree, 'select')[0].props.value, id);
  assert.equal(find(api.StudyDeskChat({ ctx, scope, starter: 'ask' }), 'select')[0].props.value, other);
});

test('旧宿主没有列表时只转交当次回执，不静默恢复历史，不一直显示加载中', () => {
  const api = load(), opened = [];
  const ctx = { sessions: { retain: assert.fail } };
  const hostKit = { SessionProvider: 'provider', renderFactorySlot: assert.fail };
  api.deskRememberSession(scope, id);
  const render = (target, sessionId) => api.StudyDeskChat({ ctx, hostKit, scope: target, sessionId, starter: 'ask', onOpenSession: sid => opened.push(sid) });
  assert.equal(find(render(scope), 'button').length, 0);
  for (const target of [scope, { area }]) {
    const tree = render(target, id);
    assert.equal(find(tree, 'p')[0]?.children[0], api.LOOP_ZH['deskChat.fallback']);
    find(tree, 'button').find(btn => btn.children.includes(api.LOOP_ZH['deskChat.open'])).props.onClick();
  }
  assert.deepEqual(opened, [id, id]);
});

function inline() {
  const api = load(), ctx = host([row(id), row(other), row('project')]);
  const requests = [], selected = [], opened = [];
  ctx.sessions.retain = assert.fail;
  api.fetch = (url, options) => {
    const response = Promise.withResolvers();
    requests.push({ url, body: JSON.parse(options.body), response });
    return response.promise;
  };
  const render = (props = {}) => {
    api.rerender();
    const tree = api.StudyDeskChat({ ctx, scope: { area }, compact: true, sessionId: 'project',
      hostKit: { SessionProvider: 'provider', renderFactorySlot: assert.fail },
      onOpenSession: sid => opened.push(sid), onSessionChange: sid => selected.push(sid), ...props });
    api.effects.forEach(run => run());
    return tree;
  };
  const respond = async (index, sid, fields = {}) => {
    const snap = ctx.sessions.list.getSnapshot();
    snap.byId[sid] = row(sid,{blank:true,...fields});
    snap.ids.push(sid);
    requests[index].response.resolve(Response.json({ok:true,data:{sessionId:sid,dir:area}}));
    await new Promise(setImmediate);
  };
  return { api, ctx, requests, selected, opened, render, respond };
}

const flush = () => new Promise(setImmediate);
const freshId='deepstudy-desk-one';

test('旧进程的失效工作流错误给出升级提示，保留技术详情，不循环建会话', async()=>{
  const {api,render,requests}=inline();
  render();
  const diagnostic='建答疑会话失败：workflow-ptc (@deepseek-ai/dsh-workflow-ptc): never started';
  requests[0].response.resolve(Response.json({ok:false,error:{code:'session-create-failed',message:diagnostic}},{status:503}));
  await flush();
  const failed=render();
  assert.equal(find(failed,'details').length,1);
  assert.match(JSON.stringify(find(failed,'details')),/workflow-ptc/);
  assert.match(JSON.stringify(failed),/学习预设/);
  assert.equal(requests.length,1);
  assert.equal(find(failed,'textarea').length,0);
  assert.equal(find(failed,api.DeskChatEmbed).length,0);
});

test('新对话还没发消息就呈现与历史相同的原生编辑器，不切主会话、不发首问、重复挂载只建一次',async()=>{
  const {api,requests,render,respond,opened,selected}=inline();
  api.loopSetActiveArea('D:/Elsewhere');
  const creating=render();
  assert.equal(find(creating,'textarea').length,0);
  api.remount();render();
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'/api/deepstudy/loop/area');
  assert.deepEqual(requests[0].body,{op:'area-new',surface:'desk',area});
  await respond(0,freshId);
  const conversation=render();
  assert.equal(find(conversation,api.DeskChatEmbed)[0]?.props.id,freshId);
  assert.equal(find(conversation,'select')[0].props.value,'');
  assert.equal(selected.at(-1),freshId);
  assert.deepEqual(opened,[]);
  api.remount();render();assert.equal(requests.length,1);
});

test('从历史点加号复用尚未发送的草稿，发送后再点加号才换新会话',async()=>{
  const {api,ctx,render,requests,respond}=inline();
  render();await respond(0,freshId);
  const choose=sid=>find(render(),'select')[0].props.onChange({target:{value:sid}});
  const plus=()=>find(render(),'button').find(b=>b.props['aria-label']===api.LOOP_ZH['deskChat.new']).props.onClick();
  choose(id);assert.equal(find(render(),api.DeskChatEmbed)[0].props.id,id);
  plus();assert.equal(find(render(),api.DeskChatEmbed)[0].props.id,freshId);
  assert.equal(requests.length,1);
  ctx.sessions.list.getSnapshot().byId[freshId].blank=false;
  api.remount(); // Re-read the updated host catalogue after the first message.
  assert.equal(find(render(),'select')[0].props.value,freshId);
  plus();render();assert.equal(requests.length,2);
  await respond(1,'deepstudy-desk-two');
  assert.equal(find(render(),api.DeskChatEmbed)[0].props.id,'deepstudy-desk-two');
});

test('不同课节、学习区和主会话不可串用空白草稿；迟到的回执不抢焦点',async()=>{
  const {api,render,requests,respond}=inline();
  render({scope});
  assert.equal(requests[0].body.subjectSlug,'os');assert.equal(requests[0].body.nodeId,'n1');
  const second={scope:{...scope,nodeId:'n2'}};
  render(second);await respond(0,freshId);
  assert.equal(find(render(second),api.DeskChatEmbed).length,0);
  await respond(1,'deepstudy-desk-two');
  assert.equal(find(render(second),api.DeskChatEmbed)[0].props.id,'deepstudy-desk-two');
  assert.equal(find(render({scope}),api.DeskChatEmbed)[0].props.id,freshId);
  render({scope,sessionId:other});render({scope:{...scope,area:'/tmp'}});
  assert.equal(requests.length,4);
});

test('建会话失败显示可重试状态；无学习区、无嵌入能力时不创建隐形会话',async()=>{
  const {api,render,requests,respond}=inline();
  render({scope:{area:' '}});render({hostKit:null});assert.equal(requests.length,0);
  render();requests[0].response.reject(new Error('offline'));await flush();
  const retry=render();assert.match(JSON.stringify(retry),/alert/);assert.equal(requests.length,1);
  find(retry,'button').find(b=>b.children.includes(api.LOOP_ZH['desk.retry'])).props.onClick();
  await respond(1,freshId);assert.equal(find(render(),api.DeskChatEmbed)[0].props.id,freshId);
});

test('不接受主会话、已归档会话、跨区或非学习会话作为空白会话',async()=>{
  for(const [sid,fields] of [['project',{}],[freshId,{cwd:'/wrong'}],[freshId,{parentId:'x'}],[freshId,{archived:true}]]){
    const {api,ctx,render,respond}=inline();
    render();if(fields.archived)ctx.workspaces.list.getSnapshot().archivedSessionIds.push(sid);
    await respond(0,sid,fields);assert.equal(find(render(),api.DeskChatEmbed).length,0);
  }
});

test('首条消息前切换到既有会话，晚到的新建结果不切走，卸载后不再写入绑定',async()=>{
  const {api,render,respond,requests}=inline();
  find(render(),'select')[0].props.onChange({target:{value:id}});
  await respond(0,freshId);assert.equal(find(render(),api.DeskChatEmbed)[0].props.id,id);
  render({scope});api.deskChatDispose();await respond(1,'deepstudy-desk-three');
  assert.equal(api.deskScopeForSession(area,'deepstudy-desk-three'),null);
  assert.equal(requests.length,2);
});

test('resumeId 仅恢复符合当前学习区、课节且非承载会话的对话，不自动发送', () => {
  const { api, render, requests } = inline();
  api.deskRememberSession(scope, id);
  api.deskRememberSession({ ...scope, subjectSlug: 'math' }, other);
  for (const props of [{ scope, resumeId: other }, { scope: { area: '/tmp' }, resumeId: id },
    { sessionId: id, resumeId: id }, { resumeId: 'project' }]) {
    api.remount();
    assert.equal(find(render(props), api.DeskChatEmbed).length, 0);
  }
  api.remount();
  assert.equal(find(render({ scope, resumeId: id }), api.DeskChatEmbed)[0]?.props.id, id);
  assert.equal(requests.length, 0);
});
