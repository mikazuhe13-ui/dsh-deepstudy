import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {parseYaml} from '../../lib/yaml.ts';
const read = file => readFileSync(new URL('../../'+file,import.meta.url),'utf8');
const pkg=JSON.parse(read('package.json'));

test('npm 包、原生 Cordis 入口、Web 模块和三个预设使用同一个包名',async()=>{
  assert.equal(pkg.name,'dsh-deepstudy');
  assert.equal(parseYaml(read('cordis.patch.yml'))[0].insert[0].name,pkg.name);
  let entry;
  runInNewContext(read(pkg.exports['./client']),{window:{__ModuleLoader__:{load:row=>{entry=row;}}}});
  assert.equal(entry.id,pkg.name);
  for(const suffix of ['','/learning-preset','/qa-preset','/coach-preset']) {
    const plugin=await import(pkg.name+suffix);
    assert.equal(typeof plugin.apply,'function');
  }
  assert.equal(pkg.bin.deepstudy,'bin/deepstudy.mjs');
});

test('RC 仅允许预发布到 next；正式版仅允许发布到 latest，错标签和错误包名拒绝',async()=>{
  const {releaseChannel}=await import('../npm-release.mjs');
  const check=(version,pre,tag='v'+version,name='dsh-deepstudy')=>releaseChannel({version,name},tag,pre);
  assert.equal(check('0.1.0-rc.1.0',true),'next');
  assert.equal(check('2.0.0',false),'latest');
  for(const args of [['0.1.0-rc.1.0',false],['0.1.0',true],['0.1.0',false,'v0.1.1'],['1.0.0-alpha',true],['1.0.0',false,'v1.0.0','wrong'],['1.0.0-rc.01',true],['0.1.0',undefined]]) assert.throws(()=>check(...args));
});

test('公开包审核拒绝内部资料与非预期文件',async()=>{
  const {checkFiles}=await import('../npm-release.mjs');
  const files=['README.md','LICENSE','package.json','cordis.patch.yml','lib/preset.ts','dist/client.js','docs/images/icon.png','docs/images/logo.png','docs/规范/课件内容格式.md','locale/zh.json','locale/en.json','bin/deepstudy.mjs','preset/skills/learning-system/SKILL.md',...Object.values(pkg.exports).filter(f=>!f.includes('*')).map(f=>f.slice(2))];
  checkFiles(files,pkg);
  for(const bad of ['.npmrc','docs/handoff/note.md','docs/设计/旧验收.md','lib/.env','lib/../private.md','lib/.learning/subject.yaml','scripts/tests/x.mjs','lib/local.pem']) assert.throws(()=>checkFiles([...files,bad],pkg));
  assert.throws(()=>checkFiles(files.filter(p=>p!=='LICENSE'),pkg));
});
test('正式版默认验证覆盖所有测试文件，安装示例不走 next', () => {
  const { pretest, test: command } = pkg.scripts;
  for (const name of readdirSync(new URL('.', import.meta.url)).filter(n => n.endsWith('.test.mjs'))) {
    if (name.startsWith('desk-') && pretest.includes('desk-*.test.mjs')) continue;
    assert.ok(command.includes('scripts/tests/'+name), name);
  }
  assert.doesNotMatch(read('bin/deepstudy.mjs'), /dsh-deepstudy@next/);
  assert.equal(pkg.repository.url, 'git+https://github.com/mikazuhe13-ui/dsh-deepstudy.git');
});
