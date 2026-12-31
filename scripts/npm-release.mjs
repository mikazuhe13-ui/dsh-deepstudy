import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

export function releaseChannel(pkg, tag, prerelease) {
  assert.equal(pkg.name,'dsh-deepstudy');
  assert.equal(tag,`v${pkg.version}`,'GitHub tag must match package.json');
  const version=/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*)?$/.exec(pkg.version);
  assert.ok(version,'Use a stable version or an -rc.N[.N] preview');
  assert.equal(prerelease,Boolean(version[1]),'GitHub pre-release flag does not match the version');
  return prerelease?'next':'latest';
}

export function checkFiles(files,pkg) {
  const required=['package.json','README.md','LICENSE','cordis.patch.yml','locale/en.json','locale/zh.json',pkg.icon,pkg.bin.deepstudy,
    'preset/skills/learning-system/SKILL.md','docs/规范/课件内容格式.md','lib/preset.ts',
    ...Object.values(pkg.exports).filter(s=>!s.includes('*')).map(s=>s.slice(2))];
  for(const name of required) assert.ok(files.includes(name),`Missing: ${name}`);
  const allowed=/^(?:(?:README\.md|LICENSE|package\.json|cordis\.patch\.yml|dist\/(?:client\.js|client-notices\.txt))|lib\/.+\.(?:ts|js|mjs|css|woff2|md)|lib\/katex\/(?:fonts\/)?LICENSE|bin\/[^/]+\.(?:mjs|ts)|locale\/(?:en|zh)\.json|assets\/(?:brand\/deepstudy-(?:mark|logo)\.png|fonts\/(?:loop-display\.woff2|SmileySans-LICENSE\.txt))|preset\/(?:skills|coach|qa|learning)\/.+\.(?:md|yml)|schemas\/[^/]+\.json|templates\/.+\.(?:md|yaml|sh|txt)|docs\/(?:ORIGINS\.md|images\/(?:logo|icon)\.png|使用\/(?:安装|使用说明)\.md|规范\/(?:课件内容格式|文件归属|阅读端呈现|Agent交接协议)\.md)|(?:antigravity|openai)\/deepstudy\/.+\.(?:mjs|md|json))$/;
  for(const file of files) {
    assert.ok(allowed.test(file) && !file.includes('\\') && !file.split('/').some(part=>!part || part==='node_modules' || (part.startsWith('.') && part!=='.codex-plugin')),`Unexpected file: ${file}`);
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const pkg=JSON.parse(readFileSync('package.json','utf8'));
  const locked=JSON.parse(readFileSync('package-lock.json','utf8'));
  for(const entry of [locked,locked.packages['']]) {
    assert.equal(entry.name,pkg.name);assert.equal(entry.version,pkg.version);
  }
  const [tag=`v${pkg.version}`,flag=String(pkg.version.includes('-'))]=process.argv.slice(2);
  assert.ok(['true','false'].includes(flag));
  const channel=releaseChannel(pkg,tag,flag==='true');
  const cli=process.env.npm_execpath;
  assert.ok(cli,'Run with npm run check:package');
  const [pack]=JSON.parse(execFileSync(process.execPath,[cli,'pack','--ignore-scripts','--dry-run','--json'],{encoding:'utf8',maxBuffer:8*1024*1024}));
  const files=pack.files.map(f=>f.path);
  checkFiles(files,pkg);
  const tracked=new Set(execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0'));
  for(const path of files) {
    assert.ok(tracked.has(path),`Untracked file: ${path}`);
    if(/\.(png|woff2)$/.test(path)) continue;
    const text=readFileSync(path,'utf8');
    assert.ok(!/(?:[a-z]:[\\/]Users[\\/]ASUS|D:[\\/]_学业|D:[\\/]_项目|\/home\/tofu\/)/i.test(text),`Local development path in ${path}`);
  }
  assert.equal(pack.filename,`${pkg.name}-${pkg.version}.tgz`);
  console.log(`Validated ${files.length} files for ${pack.filename} (${channel})`);
  if(process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,`channel=${channel}\nfilename=${pack.filename}\n`);
}
