/* DeepStudy · 盘问自适应（`preset/skills/learning-system` × `learning-discovery`）
   ────────────────────────────────────────────────────────────────────────────────
   技能是提示词资产，没有运行期测试台；这一份按**协议契约**断言：

     · 新科目只卡两问（目的、程度），其余三项（前置/项目/载体）明确延后并给默认值；
     · 表单项已答过的不再问；
     · 结束标准改成「两问有答案 + 延后项有默认」，不再要求 frontier 空；
     · 方向探索的交接口径与之一致，不留旧硬规则。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const system = read('../../preset/skills/learning-system/SKILL.md');
const discovery = read('../../preset/skills/learning-discovery/SKILL.md');

test('新科目盘问：两问必答，三事延后', () => {
  assert.match(system, /两问必答，三事边学边补/);
  assert.match(system, /\| 学它的目的 \|/);
  assert.match(system, /\| 想学到什么程度 \|/);
  assert.match(system, /\| 前置知识基础 \|/);
  assert.match(system, /\| 配套项目 \|/);
  assert.match(system, /\| 实验课载体 \|/);
});

test('延后项各有默认值，也各有必须补的时机', () => {
  assert.match(system, /零基础 \+ 一节可跳过的先修补层/);
  assert.match(system, /暂不绑定，先用课程主线里的小练习/);
  assert.match(system, /本机命令行 \+ 参考解 \+ 测试/);
  assert.match(system, /第一次出实践类题目之前/);
  assert.match(system, /第一个实操\/实验节点开工之前/);
});

test('已答过的不再问：表单四项与共享记忆都算已答', () => {
  assert.match(system, /已经答过的不再问/);
  assert.match(system, /开课表单已收「科目、学习目标、考试日期、每周可用时间」/);
  assert.match(system, /「共享记忆」里已有的基础、水平、偏好自己读，不问/);
});

test('结束标准从 frontier 空改成两问有答案', () => {
  assert.match(system, /两问必有答案（明确说"不知道"也算答案）/);
  assert.match(system, /三个延后项各有一句默认值或"待确认"记录，就可以建课/);
  assert.doesNotMatch(system, /\*\*结束标准\*\*：frontier 空/);
  assert.doesNotMatch(system, /盘问完才建课程/);
});

test('首次使用：基础与讲法偏好可跳过，默认零基础起步', () => {
  assert.match(system, /必问「想学什么」；基础与讲法偏好可以不问/);
  assert.match(system, /默认「零基础起步、先看具体例子」/);
});

test('方向探索交接：同一套自适应口径，不留旧的 frontier 硬要求', () => {
  assert.match(discovery, /前置基础、配套项目、实验载体按原科目盘问的延后规则处理/);
  assert.match(discovery, /原新科目盘问以「两问必有答案、延后项有默认」结束/);
  assert.doesNotMatch(discovery, /仍以 \*\*frontier 空\*\* 结束/);
});
