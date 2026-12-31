import test from 'node:test';
import assert from 'node:assert/strict';
import * as desk from '../../lib/loop/client/desk.js';

const scope = { area:'/user/OS', subjectSlug:'kernel', subject:'OS', nodeId:'42', title:'PID' };

test('a blank study session resolves by its own registered directory, never by another open area',()=>{
  const row = {id:'deepstudy-qa-new',cwd:'/user/OS',blank:true};
  assert.equal(desk.deskSessionDirectory(row,[]),scope.area);
  assert.equal(desk.deskSessionDirectory(row,[row.id]),'');
  assert.equal(desk.deskSessionDirectory({...row,parentId:'other'},[]),'');
  assert.equal(desk.deskSessionDirectory({...row,id:'project'},[]),'');
});

test('lesson generation records the target ID even when the reader has no selected lesson',()=>{
  assert.deepEqual(desk.deskLessonScope('/user/OS',{slug:'kernel',name:'OS'},{id:'42',title:'PID'}),scope);
});

test('a slow confirmation cannot clear a newer question or another lesson draft',()=>{
  const drafts = desk.deskQuestions();
  drafts.write('A','why?'); drafts.write('B','how?');
  drafts.write('A','why now?'); drafts.sent('A','why?');
  assert.equal(drafts.read('A'),'why now?');
  drafts.sent('A','why now?');
  assert.equal(drafts.read('A'),''); assert.equal(drafts.read('B'),'how?');
  drafts.clear(); assert.equal(drafts.read('B'),'');
});

test('right bar returns to the exact lesson once, even when the board is not mounted yet', () => {
  const routes = [];
  const board = {};
  assert.equal(desk.deskRoute(board, scope), true);
  assert.equal(desk.deskDeliverRoute(board, '/user/os', (...args) => routes.push(args)), false);
  assert.equal(desk.deskDeliverRoute(board, scope.area, (...args) => routes.push(args)), true);
  desk.deskDeliverRoute(board, scope.area, (...args) => routes.push(args));
  assert.deepEqual(routes,[['courses',{kind:'course', subjectSlug:'kernel',nodeId:'42',view:'desk'}]]);
});

test('an explicit note request is not lost and does not interrupt active review', () => {
  const board = { reviewing: true };
  assert.equal(desk.deskRoute(board,scope,'n-1'), false);
  assert.equal(board.pending, undefined);
  board.reviewing = false;
  desk.deskRoute(board,scope,'n-1');
  let opened;
  desk.deskDeliverRoute(board,scope.area,(view,intent) => { opened = [view,intent]; });
  assert.deepEqual(opened, ['notes',{kind:'note',noteId:'n-1'}]);
});

test('lesson picker uses real IDs, not display titles, indexes or another area’s library', () => {
  const book = {workspace:scope.area,subjects:[{slug:'kernel',name:'OS',nodes:[{title:'PID'},{id:'42',title:'PID'}]}]};
  assert.deepEqual(desk.deskLessons(book,scope.area),[scope]);
  assert.deepEqual(desk.deskLessons(book,'/user/os'),[]);
});

test('a saved note returns only to a known study area and its exact course and node', () => {
  const areas = [{path:'/user/OS',exists:true},{path:'/user/old',exists:false}];
  const ref = {workspace:'/user/OS',subject:'kernel',node:'42'};
  assert.deepEqual(desk.deskNoteTarget(ref,areas),{area:'/user/OS',subjectSlug:'kernel',nodeId:'42'});
  for (const workspace of ['/user/old','/user/os','/outside']) {
    assert.equal(desk.deskNoteTarget({...ref,workspace},areas),null);
  }
  assert.equal(desk.deskNoteTarget({...ref,node:''},areas),null);
});

test('reading requires a visible scroller, active page and real lesson content', () => {
  const scroller = {scrollTop:60, clientHeight:20, scrollHeight:100};
  assert.equal(desk.deskReadProgress(scroller,true,true),.8);
  assert.equal(desk.deskReadProgress(scroller,false,true),0);
  assert.equal(desk.deskReadProgress(scroller,true,false),0);
  assert.equal(desk.deskReadProgress({...scroller,clientHeight:0},true,true),0);
});

test('continue action respects prerequisites and distinguishes outline from readable lessons', () => {
  const list = [{id:'2',prerequisites:['1'],status:'学习中',lesson_md:'B'}, {id:'1',status:'未开始'}];
  assert.equal(desk.deskContinueNode(list,n=>n.status),list[1]);
  list[1].status='已学完';
  assert.equal(desk.deskContinueNode(list,n=>n.status),list[0]);
  list[0].status='已学完';
  assert.equal(desk.deskContinueNode(list,n=>n.status),null);
});

test('side tab and selection action register independently and dispose together', () => {
  const registrations = new Set();
  const add = key => { registrations.add(key); return () => registrations.delete(key); };
  const ctx = { sidebarRightTabs:{ register: def => add(def.kind) }, slots:{inject:(_,fn)=>fn(),register:def=>add(def.name)} };
  const close = desk.deskRegister(ctx);
  assert.ok(registrations.has('deepstudy-desk'));
  assert.ok(registrations.has('sidebar.right.pane.tab'));
  assert.ok(registrations.has('conversation.chat.selection-actions'));
  close();
  assert.equal(registrations.size,0);
});
