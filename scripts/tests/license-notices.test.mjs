import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('LICENSE 只保留本项目的 MIT 条款，第三方文本不混进来', () => {
  const license = read('LICENSE');
  assert.match(license, /^MIT License/);
  assert.match(license, /The above copyright notice and this permission notice/);
  for (const term of ['KaTeX', 'SIL OFL', 'Smiley Sans', 'Tiptap', 'ProseMirror']) {
    assert.equal(license.includes(term), false, 'LICENSE 不应包含第三方条款：' + term);
  }
});

test('第三方通知单独成文件，且仍随发布包分发', () => {
  assert.ok(existsSync(new URL('../../dist/client-notices.txt', import.meta.url)));
  const notices = read('dist/client-notices.txt');
  assert.match(notices, /third-party copyright and license notices/);
  assert.match(notices, /Notes editor vendor/);
  assert.match(notices, /@tiptap\/core@/);
  for (const file of ['dist/client-notices.txt', 'dist/client.js', 'LICENSE', 'assets/fonts/SmileySans-LICENSE.txt']) {
    assert.ok(pkg.files.includes(file), '发布包缺少：' + file);
  }
});

test('KaTeX 的代码与字体许可各自独立、都随包与离线副本分发', () => {
  assert.match(read('lib/katex/LICENSE'), /MIT License/);
  assert.match(read('lib/katex/fonts/LICENSE'), /SIL OPEN FONT LICENSE/);
  const plan = read('lib/export/plan.ts');
  // 离线导出必须同时带上两份许可，不能合并成一份。
  assert.match(plan, /for \(const rel of \[LICENSE_FILE, `\$\{MATH_FONT_DIR\}\/\$\{LICENSE_FILE\}`\]\)/);
});

test('构建把通知写回 client-notices.txt 并压缩手写客户端', () => {
  const build = read('scripts/build-loop-client.mjs');
  assert.match(build, /path\.join\(root, 'dist', 'client-notices\.txt'\)/);
  assert.match(build, /path\.join\(root,'lib','katex','LICENSE'\)/);
  assert.match(build, /minifyWhitespace: true/);
  assert.match(build, /loader: 'css', minify: true/);
  assert.equal(build.includes("path.join(root, 'LICENSE')"), false, '通知不能写进 LICENSE');
});
