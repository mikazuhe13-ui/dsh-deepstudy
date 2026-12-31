/* DeepStudy · 原子文件发布（`lib/atomic-write.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   这一份只钉**发布语义**，不碰 attempts / annotations / reference 各自的版本栅栏：

     · 内容写进去能原样读回来（字符串与 Buffer 都行）；
     · 覆盖已有文件时，新内容整体替换，不留临时文件；
     · 发布失败时旧文件一个字节都不动，临时文件尽量清掉；
     · 临时名以点开头、`.tmp` 收尾，不会被各模块的 `.md` / `.json` 枚举当成业务文件。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { atomicPublishSync } from '../../lib/atomic-write.ts';

/** 一个临时目录；测试结束由内核回收（与其它套件同一口径，不写用户数据）。 */
function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'deepstudy-atomic-'));
}

function listing(dir) {
  return fs.readdirSync(dir).sort();
}

test('原子发布：新文件写完可原样读回，目录里不留临时文件', () => {
  const dir = tempDir();
  const target = path.join(dir, 'attempts.json');
  atomicPublishSync(target, '{"题":{}}\n');
  assert.equal(fs.readFileSync(target, 'utf8'), '{"题":{}}\n');
  assert.deepEqual(listing(dir), ['attempts.json'], '临时文件必须已经清掉');
});

test('原子发布：覆盖已有文件时整体替换，旧内容不会残留', () => {
  const dir = tempDir();
  const target = path.join(dir, 'reference.md');
  atomicPublishSync(target, 'old');
  atomicPublishSync(target, 'new-and-longer');
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-and-longer');
  assert.deepEqual(listing(dir), ['reference.md']);
});

test('原子发布：Buffer 与字符串同一口径，字节原样落盘', () => {
  const dir = tempDir();
  const target = path.join(dir, 'blob.bin');
  const bytes = Buffer.from([0, 1, 2, 250, 255]);
  atomicPublishSync(target, bytes);
  assert.deepEqual([...fs.readFileSync(target)], [0, 1, 2, 250, 255]);
});

test('原子发布：目标不存在时发布失败，不留下半截文件与临时文件', () => {
  const dir = tempDir();
  const target = path.join(dir, 'missing', 'attempts.json');
  assert.throws(() => atomicPublishSync(target, 'x'));
  assert.deepEqual(listing(dir), [], '父目录都没有时不该凭空造出文件');
});

test('原子发布：目标是目录时失败并清理临时文件，目录原样保留', () => {
  const dir = tempDir();
  const target = path.join(dir, 'occupied.json');
  fs.mkdirSync(target);
  assert.throws(() => atomicPublishSync(target, 'x'));
  assert.ok(fs.statSync(target).isDirectory(), '目标目录不能被 rename 顶掉');
  assert.deepEqual(listing(dir), ['occupied.json'], '临时文件必须已经清掉');
});
