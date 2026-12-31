import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installPayload } from '../../bin/deepstudy.mjs';
import { parseYaml } from '../../lib/yaml.ts';
import { planLessonCheck } from '../../lib/core/lesson-checkpoint.ts';
import { COACH_PROMPT } from '../../lib/loop/coach.ts';
import { apply as registerQA } from '../../lib/tools/qa-preset.ts';
import { apply as registerCoach } from '../../lib/tools/coach-preset.ts';
import { apply as registerLearning } from '../../lib/tools/learning-preset.ts';

function install(t, native = true) {
  const home = mkdtempSync(path.join(tmpdir(), 'deepstudy-checkpoint-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return installPayload({ native, profile: 'web', version: '0.4.0', dshHome: home, workspaceArg: path.join(home, 'study') });
}
const plugin = (preset, id) => preset.plugins.find(row => row.id === id);
const persona = preset => plugin(preset, 'persona').config.prefix;
const skillDir = preset => plugin(preset, 'skill-filesystem').config.customSkillDirs[0];
const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

// 运行真正的预设注册函数，只用内存收集宿主工具声明；不执行模型、画像或专项写入。
function definitions(register) {
  const defs = new Map();
  register({ tools: { register(tool) { defs.set(tool.name, tool); } } });
  return defs;
}

test('原生安装：三个人设只使用本节启动快照，缺失不推定零分，角色权限不扩张', t => {
  const { config: learning, qaConfig: qa, coachConfig: coach } = install(t).registration;
  for (const preset of [learning, qa, coach]) {
    assert.match(preset.description, /课节诊断/);
    assert.match(persona(preset), /课节诊断/);
    assert.match(persona(preset), /快照/);
    assert.match(persona(preset), /不是成绩|不代表成绩/);
    assert.match(persona(preset), /零分|0 分/);
    assert.doesNotMatch(persona(preset), /__DEEPSTUDY_/);
  }
  assert.ok(plugin(learning, 'tool-fs'));
  assert.equal(plugin(learning, 'skill-filesystem').config.includeDefaultRoots, false);
  assert.match(persona(learning), /lesson-checkpoint/);
  assert.doesNotMatch(persona(learning), /deepstudy_lesson_read/);
  const tools = definitions(registerLearning);
  assert.ok(tools.has('deepstudy_workspace_context'));
  assert.equal(tools.has('deepstudy_lesson_read'), false);
  assert.deepEqual(qa.plugins.map(row => row.id), ['persona', 'skill-filesystem', 'tool-skill', 'deepstudy-qa-tools']);
  assert.deepEqual(plugin(qa, 'skill-filesystem').config, {
    includeDefaultRoots: false, customSkillDirs: [skillDir(learning) + '/local-qa'],
  });
  assert.deepEqual(coach.plugins.map(row => row.id), ['persona', 'deepstudy-coach-tools']);
  assert.equal(persona(coach).trim(), COACH_PROMPT.trim());
});

test('同名节点：答疑和教练按 subjectSlug + node 定位，工具与提示词一致', t => {
  const { qaConfig, coachConfig } = install(t).registration;
  const qa = definitions(registerQA), coach = definitions(registerCoach);
  assert.deepEqual([...qa.keys()], ['deepstudy_lesson_read']);
  const reader = qa.get('deepstudy_lesson_read');
  assert.deepEqual(reader.declaration.writes, {});
  assert.deepEqual(Object.keys(reader.parameters.properties).sort(), ['node', 'subjectSlug']);
  const qaRules = read(skillDir(qaConfig), 'SKILL.md');
  for (const text of [qaRules, persona(qaConfig), persona(coachConfig)]) {
    assert.match(text, /deepstudy_lesson_read\(\{subjectSlug,\s*node\}\)/);
    assert.doesNotMatch(text, /deepstudy_lesson_read\(nodeId\)|只认节点 id|lesson-checkpoint/);
  }
  assert.doesNotMatch(qaRules, /deepstudy_(?:loop|practice|profile|workspace)_/);
  assert.match(qaRules, /found: false/);
  assert.deepEqual([...coach.keys()].sort(), ['deepstudy_lesson_read', 'deepstudy_loop_overview', 'deepstudy_practice_publish',
    'deepstudy_practice_validate', 'deepstudy_profile_read', 'deepstudy_profile_update']);
  const prompt = persona(coachConfig);
  assert.match(prompt, /evidenceCount/);
  assert.match(prompt, /openSets/);
  for (const name of ['deepstudy_practice_validate', 'deepstudy_practice_publish']) {
    const args = prompt.match(new RegExp(name + '\\(\\{([^}]+)\\}\\)'))?.[1];
    assert.ok(args, name + ' 应说明提交形状');
    assert.deepEqual(args.split(',').map(s => s.trim()).sort(), [...coach.get(name).parameters.required].sort());
  }
  assert.match(prompt, /校验失败[^。]*不发布/);
  assert.match(prompt, /setId/);
});

for (const native of [true, false]) {
  test(`${native ? '原生' : '独立'}安装：课节交接技能可发现，学习总控不把阅读、自评、提示及重做当作独立通过`, t => {
    const { registration, engine } = install(t, native);
    assert.equal(registration.mode, native ? 'bundle' : 'declarative');
    const root = native ? skillDir(registration.config) : path.join(engine, 'preset', 'skills');
    const main = read(root, 'learning-system', 'SKILL.md');
    const link = main.match(/\]\((\.\.\/lesson-checkpoint\/SKILL\.md)\)/)?.[1];
    assert.ok(link, '学习总控应链接到课节诊断技能');
    const file = path.resolve(root, 'learning-system', link);
    assert.equal(existsSync(file), true, '安装后的技能必须可解析');
    const text = read(file);
    const header = parseYaml(text.match(/^---\r?\n([\s\S]+?)\r?\n---/)[1]);
    assert.equal(header.name, 'lesson-checkpoint');
    assert.match(header.description, /课节诊断/);
    assert.notEqual(header['disable-model-invocation'], true);
    for (const reason of ['no-pool', 'unattempted', 'miss', 'hinted', 'partial', 'consolidate', 'ready']) {
      assert.ok(text.includes('`' + reason + '`'), reason + ' 缺交接说明');
    }
    for (const action of ['check', 'recall', 'next']) assert.ok(text.includes('`' + action + '`'));
    assert.match(text, /total\s*>\s*0/);
    assert.match(text, /covered\s*===?\s*total/);
    assert.match(text, /level\s*>=\s*3/);
    assert.match(text, /available\s*>\s*0/);
    for (const word of ['最近有效作答', '独立答对', '自评', '提示', '重做', '阅读', '快照', '学习区', 'subjectSlug', 'node']) assert.ok(text.includes(word), word);
    assert.doesNotMatch(main, /状态最多到.*[，,]直接进下一节点/);
    assert.match(main, /只有学生明确选择继续，才可直接进下一节点/);
    assert.match(main, /未达标[^。]*检测[^。]*复述/);
    assert.doesNotMatch(text, /deepstudy_lesson_read|deepstudy_practice_publish/);
  });
}

test('用真实诊断结果核对交接表：高等级但有缺口、无可练题和无题库均不建议进阶', t => {
  const { registration } = install(t);
  const protocol = read(skillDir(registration.config), 'lesson-checkpoint', 'SKILL.md');
  const independent = { latest: 'independent', candidates: [] };
  const blank = { candidates: ['q'] };
  const cases = [
    [5, [], 'no-pool', 'recall'],
    [1, [blank], 'unattempted', 'check'],
    [4, [independent, { ...blank, latest: 'miss' }], 'miss', 'check'],
    [3, [independent, { latest: 'hinted', candidates: [] }], 'hinted', 'recall'],
    [3, [independent, blank], 'partial', 'check'],
    [2, [independent], 'consolidate', 'recall'],
    [3, [independent], 'ready', 'next'],
  ];
  for (const [level, points, reason, action] of cases) {
    const { checkpoint } = planLessonCheck(level, points);
    assert.deepEqual([checkpoint.reason, checkpoint.action, checkpoint.ready], [reason, action, action === 'next']);
    assert.ok(protocol.includes('`' + checkpoint.reason + '`'));
    assert.ok(protocol.includes('`' + checkpoint.action + '`'));
  }
});
