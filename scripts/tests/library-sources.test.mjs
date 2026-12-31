/* DeepStudy · 课程页的「无来源」数据从哪来（`lib/library.ts` → payload.resources_gap）
   ────────────────────────────────────────────────────────────────────────────────
   这一份钉**接线**，不重算覆盖率（算术在 source-gap.test.mjs）：

     · payload 里每门科目都带 resources_gap；
     · 清单在：只列真没来源的节点；清单不在：present=false、missing 为空（界面报「未产出」）；
     · 清单里的社区/缺口不算来源。 */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildLibrary } from '../../lib/library.ts';

async function workspace({ resources } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-resources-'));
  const subject = path.join(root, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\nslug: algebra\ngoal: 会算\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), [
    'nodes:',
    '  - id: n1',
    '    title: 矩阵乘法',
    '  - id: n2',
    '    title: 逆矩阵',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(subject, 'progress.yaml'), 'nodes: {}\n');
  if (resources !== undefined) {
    await fs.writeFile(path.join(subject, 'RESOURCES.md'), resources);
  }
  return root;
}

function subjectOf(payload) {
  assert.equal(payload.subjects.length, 1);
  return payload.subjects[0];
}

test('清单在：没被服务到的节点进 missing', async () => {
  const root = await workspace({
    resources: [
      '# 资源清单',
      '',
      '## 来源',
      '',
      '- [A 教材](https://a.example) · 服务 n1',
      '- [B 没标](https://b.example)',
      '',
      '## 社区',
      '',
      '- [D 论坛](https://d.example) · 服务 n2',
      '',
    ].join('\n'),
  });
  const gap = subjectOf(buildLibrary({ workspace: root })).resources_gap;
  assert.equal(gap.present, true);
  assert.deepEqual(gap.missing, ['n2'], '社区里的条目不算来源');
  assert.equal(gap.entries, 2);
  assert.equal(gap.unmarked, 1);
  assert.equal(gap.limit, 4);
  assert.equal(gap.overLimit, false);
});

test('清单不在：present=false，missing 为空（界面报「清单未产出」）', async () => {
  const gap = subjectOf(buildLibrary({ workspace: await workspace() })).resources_gap;
  assert.equal(gap.present, false);
  assert.deepEqual(gap.missing, []);
  assert.equal(gap.nodeCount, 2);
});
