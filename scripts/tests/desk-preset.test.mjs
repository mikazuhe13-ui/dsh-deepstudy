import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installPayload } from '../../bin/deepstudy.mjs';

function flatten(entries) {
  return entries.flatMap(row => row.group ? [row,...flatten(row.config)] : [row]);
}

test('native installation produces loadable learning presets without the retired Workflow/Ralph dependencies',t=>{
  const home=mkdtempSync(path.join(tmpdir(),'deepstudy-preset-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const {registration}=installPayload({native:true,profile:'web',dshHome:home,workspaceArg:path.join(home,'study')});
  assert.equal(registration.mode,'bundle');
  const learning=flatten(registration.config.plugins);
  const retired=learning.filter(row=>/^@deepseek-ai\/dsh-(?:workflow-|tool-workflow|tool-ralph|client-ui-workflow-run)/.test(row.name));
  assert.deepEqual(retired.map(row=>row.id),[],'DSH 0.4 rejects the whole preset if one of these rows never starts');
  assert.ok(!learning.some(row=>row.isolate?.workflowEngine));
  assert.ok(learning.some(row=>row.name==='dsh-deepstudy/learning-preset'));
  assert.ok(learning.some(row=>row.id==='tool-subagent' && row.config.provider==='spawn' && !row.disabled));
  assert.equal(learning.find(row=>row.id==='tool-subagent-fork').disabled,true);
  for (const preset of [registration.qaConfig,registration.coachConfig]) {
    const names=flatten(preset.plugins).map(row=>row.name);
    assert.ok(names.includes(`dsh-deepstudy/${preset.id}-preset`));
    assert.ok(!names.includes('dsh-deepstudy/learning-preset'));
  }
});
