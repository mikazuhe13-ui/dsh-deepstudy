/* DeepStudy · 课程单元同屏（`lib/loop/client/courses.js`）
   ────────────────────────────────────────────────────────────────────────────────
   阅读页要在同一屏里给出四件事：正文长度、题与作答、证据、来源，并且能从状态条跳到回访。
   这一份按源码契约钉住接线与文案。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const courses = fs.readFileSync(new URL('../../lib/loop/client/courses.js', import.meta.url), 'utf8');
const style = fs.readFileSync(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');

test('状态条的算术来自 unit-summary，不在界面另算', () => {
  assert.match(courses, /const unit = node\s*\n\s*\? unitSummary\(\{ node, lessonText: nodeLessonSource\(node\), quizCount: quizzes\.length, resourcesGap: subject && subject\.resources_gap, cards: lessonCardCount\(node\) \}\)/);
});

test('记忆卡张数从题库里数（卡片:true），只在有卡时多出一格', () => {
  assert.match(courses, /function lessonCardCount\(node\)/);
  assert.match(courses, /q\.卡片 === true/);
  assert.match(courses, /summary\.cards > 0 \? h\('span', \{ className: 'loop-unit-cell' \}/);
  assert.match(courses, /loopT\('course\.unit\.cards'\)/);
});

test('四格与回访入口都在：正文 / 题 / 证据 / 来源 / 看回访', () => {
  assert.match(courses, /loopT\('course\.unit\.text'\)/);
  assert.match(courses, /loopT\('course\.unit\.quiz'\)/);
  assert.match(courses, /loopT\('course\.unit\.evidence'\)/);
  assert.match(courses, /loopT\('course\.unit\.source'\)/);
  assert.match(courses, /loopT\('course\.unit\.recall'\)/);
  assert.match(courses, /scrollIntoView/);
});

test('状态条在正文分栏之前，回访面板包了 ref 才能跳转', () => {
  const strip = courses.indexOf('h(UnitStrip, {');
  const cols = courses.indexOf("h('div', { className: 'loop-reader-cols' },");
  assert.ok(strip > 0 && cols > 0 && strip < cols, '状态条应在正文分栏之前');
  assert.match(courses, /h\('div', \{ ref: recallRef \}, h\(LessonRecallPanel/);
});

test('样式：状态条是独立的浅色条，不是卡片堆叠', () => {
  assert.match(style, /\.loop-unit-strip \{/);
  assert.match(style, /\.loop-unit-cell\.is-missing strong/);
  assert.match(style, /\.loop-unit-recall \{/);
});

const reader = new Function('h','useMemo','loopT', courses + '\nreturn {nodeLessonSource,nodeHasLesson,MarkdownView,LessonOutline,lessonGaps}')(
  (tag,props,...children)=>({tag,props,children}), f=>f(), key=>key
);
test('outline text never contributes to lesson size or empty headings', () => {
  const node={title:'Address space',objective:'Explain mapping',concepts:[],pitfalls:[]};
  assert.equal(reader.nodeLessonSource(node),'');
  assert.equal(reader.nodeHasLesson(node),false);
  const view=reader.LessonOutline({node,busy:false,onStart:n=>assert.equal(n,node)});
  assert.doesNotMatch(JSON.stringify(view),/h3/);
  view.children.find(child=>child.tag==='button').props.onClick();
});
test('legacy body and nested lesson content agree with directory',()=>{
  for(const node of [{content:'body'},{lesson:{markdown:' ',content:'body'}},{lesson_md:'body'}]){
    assert.equal(reader.nodeHasLesson(node),true);
    assert.equal(reader.nodeLessonSource(node),'body');
  }
});
test('valid study steps expand as text, malformed steps remain code',()=>{
  const render=lines=>JSON.stringify(reader.MarkdownView({source:['~~~study-steps',...lines,'~~~'].join('\n')}));
  assert.match(render(['A | one','B | two']),/loop-lesson-steps/);
  assert.match(render(['A | one','B']),/loop-md-code-wrap/);
  assert.match(render(Array(11).fill('X | Y')),/loop-md-code-wrap/);
});

test('lesson suggestions distinguish short outlines, real examples and external quizzes',()=>{
  assert.deepEqual(reader.lessonGaps('---\nexample: practice\n---\n## 例题\n~~~js\nexercise\n~~~',0),['explain','example','exercise']);
  assert.deepEqual(reader.lessonGaps('例如'+ '解释'.repeat(75),1),[]);
  assert.deepEqual(reader.lessonGaps('For example, try it.',0),['explain']);
});

test('moment pair calculates inverse force and rejects bad dimensions',()=>{
  const diagram=new Function('h','loopT',courses+'\nreturn momentDiagram')((tag,props,...children)=>({tag,props,children}),key=>key);
  const pair=JSON.stringify(diagram(['2 3 100']));
  assert.match(pair,/150 N/);
  assert.match(pair,/300 N·m/);
  assert.match(pair,/12,110 25,103/);
  assert.match(pair,/190,110 177,103/);
  for(const row of ['0 2 3','1 2 -3','1 2 3 4','1 2 NaN']) assert.equal(diagram([row]),null);
});
test('lesson equations honor code spans and standalone blocks',()=>{
  const out=JSON.stringify(reader.MarkdownView({source:'`$x$` and $y$\n$$\nz^2\n$$'}));
  assert.equal(out.match(/loop-equation-inline/g)?.length,1);
  assert.match(out,/"loop-equation"/);
});

test('curve parameters and derivatives are bounded and deterministic',()=>{
 const {curveInputs,curvePoint}=new Function(courses+'\nreturn {curveInputs,curvePoint}')();
 assert.deepEqual(curveInputs(['1 0 0 -2']),[1,0,0,-2]);
 for(const x of ['1 0 0 -4','2 0 Infinity 1','a() 0 0 1','1 1 1','1 11 1 1']) assert.equal(curveInputs([x]),null);
 assert.deepEqual(curvePoint(1,0,0,-2),{y:4,slope:-4});
 assert.deepEqual(curvePoint(0,0,5,3),{y:5,slope:0});
});
