// Optional desktop integration check. Invoke with the bundled DSH_NODE_EXECUTABLE
// and ELECTRON_RUN_AS_NODE=1. No browser, JSON-RPC listener or model request.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
if (!process.env.DSH_INSTALL_DIR || !process.versions.electron) throw new Error('Use the DSH desktop runtime');
const anchor=path.join(process.env.DSH_INSTALL_DIR,'package.json');
const r=createRequire(anchor);
const tempRoot=path.join(root,'.dsh-inspect');
fs.mkdirSync(tempRoot,{recursive:true});
const temp=fs.mkdtempSync(path.join(tempRoot,'preset-smoke-'));
const ws=path.join(temp,'study');
process.env.DSH_HOME=temp;
delete process.env.DSH_PROFILE_DIR;
delete process.env.DSH_PRIMARY_RUNTIME;
process.env.DSH_PROFILE='smoke';
const url=p=>pathToFileURL(p).href;
const fromProject=p=>import(url(path.join(root,p)));
async function run(){
  const {boot,loadOverlayPatches,getDshRuntimeVersion}=r('@deepseek-ai/dsh-app-boot');
  const {installPayload}=await fromProject('bin/deepstudy.mjs');
  const {registration}=installPayload({native:true,dshHome:temp,profile:'smoke',workspaceArg:ws});
  const patches=['base','sdk-app','sdk-preset'].flatMap(n=>loadOverlayPatches('smoke',r.resolve(`@deepseek-ai/dsh-${n}/cordis.patch.yml`)));
  for(const id of ['sdk-jsonrpc-server','sdk-app-startup','hmr','mcp-manager','schedule','tool-plugin-manager','creation-recommendations','plugin-recommendations'])patches.push({id,disabled:true});
  patches.push({id:'typert-loader',config:{packages:[]}});
  const file=path.join(temp,'root.yml');fs.writeFileSync(file,'[]\n');
  const ctx=await boot('smoke',file,patches,undefined,url(anchor));
  try{
    const registry=ctx.extend({baseUrl:url(anchor)}).get('agentPresets');
    if(!registry)throw new Error('No preset registry');
    const resolveLocal=createRequire(path.join(root,'package.json'));
    for(const config of [registration.config,registration.qaConfig,registration.coachConfig]){
      // Outside the user's profile the loader cannot find the bundle by name.
      // Use this checkout's package exports; all other packages come from DSH.
      for(const row of config.plugins) if(row.name.startsWith('dsh-deepstudy/')) row.name=url(resolveLocal.resolve(row.name));
      await registry.register(config);
      const status=await registry.resolve(config.id);
      console.log('PRESET',getDshRuntimeVersion(),config.id,status.broken||'OK');
      if(status.broken)throw new Error(status.broken);
    }
    const learning=registry.inspectCompositions().find(item=>item.id==='learning');
    assert.deepEqual(learning.leakedServices,[]);
    assert.ok(learning.modules.some(m=>m.moduleName==='@deepseek-ai/dsh-tool-subagent'));
    assert.ok(learning.modules.some(m=>m.moduleName.endsWith('/learning-preset.mjs')));
    assert.ok(!learning.modules.some(m=>/workflow|ralph/.test(m.moduleName)));
    const {studyAreaRoute}=await fromProject('lib/loop/study-areas.ts');
    const response=await studyAreaRoute(ws,{op:'area-new',surface:'desk',area:ws},{agents:ctx.get('agents'),agentPresets:registry,agentDefaultModel:ctx.get('agentDefaultModel'),llm:ctx.get('llm')});
    const body=await response.json();
    if(!response.ok)throw new Error(JSON.stringify(body));
    const live=ctx.get('agents').get(body.data.sessionId);
    if(!live||live.session.header.agentPreset!=='learning'||live.session.header.cwd!==ws)throw new Error('session scope mismatch');
    assert.ok(live.session.id.startsWith('deepstudy-desk-'));
    assert.equal(live.session.ownEvents().filter(e=>e.type==='user/message'||e.type==='turn/start').length,0);
    console.log('SESSION',response.status,'learning; active modules',learning.modules.length,'; user messages and turns: 0');
  }finally{await ctx.fiber.dispose();}
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{if(path.dirname(temp)===tempRoot && path.basename(temp).startsWith('preset-smoke-')) fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});});
