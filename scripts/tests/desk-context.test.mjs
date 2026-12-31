import assert from 'node:assert/strict';
import test from 'node:test';
import {lessonReadTool} from '../../lib/tools/lesson-read.ts';
import * as sessions from '../../lib/ask/session.ts';

test('the learning preset receives the precise course file without a QA-only tool',()=>{
  const lesson = {nodeId:'n1',subjectSlug:'systems',lesson:'systems/001-n1.md'};
  const prompt = sessions.lessonPointer(lesson,'learning');
  assert.ok(prompt.includes('.learning/subjects/systems/lessons/001-n1.md'));
  assert.doesNotMatch(prompt,/deepstudy_lesson_read/);
  assert.doesNotMatch(sessions.lessonPointer({...lesson,lesson:'other/001-n1.md'},'learning'),/other/);
  assert.doesNotMatch(sessions.lessonPointer({...lesson,subjectSlug:'../other'},'learning'),/\.\.\/other/);
  assert.match(sessions.lessonPointer(lesson,'coach'),/deepstudy_lesson_read.*systems/);
});

test('a repeated node ID cannot silently select the first subject or its quiz',async()=>{
  const lessons = ['algebra','systems'].map(slug=>({slug,node:'n1',file:slug+'/001-n1.md',markdown:slug}));
  const run = {access:{read:domain=>domain==='lessons'?lessons:[]}};
  const tool = lessonReadTool();
  const read = args=>tool.execute({node:'n1',...args},run);
  assert.equal((await read({subjectSlug:'systems'})).markdown,'systems');
  assert.equal((await read({subjectSlug:'unknown'})).found,false);
  assert.equal((await read({})).found,false);
  lessons.shift();
  assert.equal((await read({})).markdown,'systems');
});
