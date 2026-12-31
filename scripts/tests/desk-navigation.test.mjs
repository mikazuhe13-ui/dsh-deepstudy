import test from 'node:test';
import assert from 'node:assert/strict';
import * as desk from '../../lib/loop/client/desk.js';

const areas = [{path:'/Study/A',isDefault:true},{path:'/Study/B'},{path:'/gone',exists:false}];
test('ordinary sessions start immediately in the chosen, active or default study area, in that order',()=>{
  assert.equal(desk.deskDefaultArea(areas,'','/Study/B'),'/Study/B');
  assert.equal(desk.deskDefaultArea(areas,'/Study/A','/Study/B'),'/Study/A');
  assert.equal(desk.deskDefaultArea(areas,'/gone','/study/b'),'/Study/A');
  assert.equal(desk.deskDefaultArea([{path:'/first',exists:false,canCreate:true}]),'/first');
  assert.equal(desk.deskDefaultArea([]),'');
});

test('a study chat is locked to its own area, even while the session list is loading',()=>{
  assert.equal(desk.deskDefaultArea(areas,'/Study/A','','/Study/B',true),'/Study/B');
  assert.equal(desk.deskDefaultArea(areas,'/Study/B','/Study/A','',true),'');
  assert.equal(desk.deskDefaultArea(areas,'/Study/B','','/gone',true),'');
});

test('discarding the pending navigation keeps the active area and consumes the rejected route',()=>{
  const board={}; let area='/Study/A', confirm;
  desk.deskRoute(board,{area:'/Study/B',subjectSlug:'sys',nodeId:'n1'});
  const navigate = (_view,intent)=>{confirm=()=>{area=intent.area;};};
  assert.equal(desk.deskDispatchRoute(board,navigate),true);
  assert.equal(area,'/Study/A');
  assert.equal(desk.deskDispatchRoute(board,navigate),false);
  confirm(); assert.equal(area,'/Study/B');
});

test('only an explicitly linked matching chat may be preferred on return, never a different lesson',()=>{
  const scope={area:'/Study/B',subjectSlug:'sys',nodeId:'n1'};
  assert.equal(desk.deskMatchesLesson(scope,{...scope,nodeId:'n2'}),false);
  assert.equal(desk.deskMatchesLesson(scope,null),false);
  assert.equal(desk.deskMatchesLesson(scope,{...scope}),true);
});

test('the optional lesson selector never replaces an area draft when the catalogue arrives',()=>{
  const pending = {area:'/Study/B',subjectSlug:'os',nodeId:'17',title:'Old'};
  const refreshed = {...pending,title:'Updated'};
  assert.deepEqual(desk.deskResolveScope('/Study/B',null,[refreshed]),{area:'/Study/B'});
  assert.deepEqual(desk.deskResolveScope('/Study/B',pending,[refreshed]),refreshed);
  assert.deepEqual(desk.deskResolveScope('/Study/B',pending,null),pending);
  assert.deepEqual(desk.deskResolveScope('/Study/A',pending,[refreshed]),{area:'/Study/A'});
});

test('the sidebar owns a unique session child; rendering its native factory fixes the visible view to chat',()=>{
  const defs = new Map();
  const ctx={sidebarRightTabs:{register:()=>()=>{}},slots:{inject:(_,fn)=>fn(),register:(def,body)=>{
    defs.set(def.name,{def,body});return ()=>defs.delete(def.name);
  }}};
  const dispose = desk.deskRegister(ctx);
  const name='deepstudy.desk.sidebar.session';
  assert.equal(defs.get('sidebar.right.pane.tab').def.children?.[name]?.scope,'session');
  const content=defs.get(name).body({renderFactorySlot:(...args)=>args});
  assert.equal(content[0],'conversation.content');
  assert.equal(content[1].variant,'embedded');
  assert.deepEqual(content[2].slots.views({renderSlot:(...args)=>args}),['conversation.session',{view:'chat'}]);
  dispose();assert.equal(defs.size,0);
});

test('the main eight tabs wrap with arrow keys and support the ends without trapping Tab',()=>{
  assert.equal(desk.deskTabIndex(0,8,'ArrowLeft'),7);
  assert.equal(desk.deskTabIndex(7,8,'ArrowRight'),0);
  assert.equal(desk.deskTabIndex(3,8,'Home'),0);
  assert.equal(desk.deskTabIndex(3,8,'End'),7);
  assert.equal(desk.deskTabIndex(3,8,'Tab'),-1);
});
