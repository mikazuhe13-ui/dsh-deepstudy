/* DeepStudy · 笔记图片（笔记库资源 + Markdown 受控引用）
   ────────────────────────────────────────────────────────────────────────────────
   引擎侧的节点/往返/命令在 notes-tiptap-engine.test.mjs 的浏览器用例里测；
   这一份钉笔记这一层的接线：快照收集图片资源、引擎拿到 assets、插图入口、
   粘贴/拖入、阅读态展开，以及「外链图片仍然回退原文」这条保守边界。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = rel => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const notes = read('lib/loop/client/notes.js');
const courses = read('lib/loop/client/courses.js');
const image = read('lib/loop/client/editor/image-node.js');
const vendor = read('lib/loop/client/editor/vendor-entry.js');
const linkSafety = read('lib/loop/client/editor/link-safety.js');

test('快照收集图片资源：只认 type=image 且 src 是字符串', () => {
  assert.match(notes, /const assets = \{\};/);
  assert.match(notes, /item\.type === 'image'/);
  assert.match(notes, /assets\[item\.id\] = item\.src/);
  assert.match(notes, /setNotes\(snap\.notes\); setVersions\(snap\.versions\); setAssets\(snap\.assets\);/);
});

test('引擎拿到 assets，并在新图落库后登记映射（不重建编辑器）', () => {
  assert.match(notes, /assets: assetsRef\.current/);
  assert.match(notes, /engine\.registerAssets\(\{ \[id\]: dataUrl \}\)/);
  assert.match(vendor, /const registerAssets = next =>/);
  assert.match(vendor, /registerAssets,/);
  assert.match(vendor, /function collectNoteAssets\(assets\)/);
  assert.match(image, /this\.options\.resolveAsset/);
  assert.doesNotMatch(vendor, /assetReverse/, '同内容的两张图片不能按 data URL 推断资源身份');
});

test('插图入口：插入菜单第一项 + 文件选择器 + 尺寸/体积前置校验', () => {
  assert.match(notes, /\{ action: 'image', label: 'note\.insert\.image'/);
  assert.match(notes, /if \(action === 'image'\) return pickImage\(\);/);
  assert.match(notes, /accept: 'image\/png,image\/jpeg,image\/webp'/);
  assert.match(notes, /const NOTE_IMAGE_MAX_BYTES = 4 \* 1024 \* 1024;/);
  assert.match(notes, /const NOTE_IMAGE_MAX_DIMENSION = 8192;/);
  assert.match(notes, /NOTE_IMAGE_MAX_PIXELS = 16 \* 1000 \* 1000;/);
  // 落库成功后才插入引用；落库失败不写正文。
  assert.match(notes, /const body = await notesApi\(\{ operation: 'resource', resource, expectedVersion: null \}\);/);
  assert.match(notes, /engine\.command\('image', 'deepstudy-asset:' \+ id\)/);
});

test('粘贴与拖入：宿主捕获阶段接住图片文件，交给同一入库流程', () => {
  assert.match(notes, /host\.addEventListener\('paste', grab, true\)/);
  assert.match(notes, /host\.addEventListener\('drop', grab, true\)/);
  assert.match(notes, /const file = files\.find\(isNoteImageFile\);/);
  assert.match(notes, /void insertImageFile\(file\);/);
});

test('保守边界：受控引用可进可视化编辑，外链图片仍回退原文', () => {
  assert.ok(notes.includes('(?!\\(\\s*deepstudy-asset:)'), '受控引用放行、其余图片仍判 image');
  assert.match(notes, /case 'image': return loopT\('note\.notice\.image'\)/);
  // 阅读态：先展开成 data URL 再交给 MarkdownView；外链仍按「只给可点击链接」处理。
  assert.match(notes, /noteInlineAssets\(selected\.markdown, assets\)/);
  assert.match(notes, /function noteInlineAssets\(markdown, assets\)/);
  assert.match(courses, /data:image\\\/\(\?:png\|jpeg\|webp\);base64,/);
  assert.match(courses, /const inline = \/\^data:image\\\//);
});

test('图片节点：只认受控引用与 data URL，拒绝外链/相对路径', () => {
  assert.match(image, /export const NOTE_ASSET_SCHEME = 'deepstudy-asset:';/);
  assert.match(image, /const ASSET_SRC_RE = \/\^deepstudy-asset:\(\[a-z0-9-\]\{1,96\}\)\$\/;/);
  assert.match(image, /const DATA_SRC_RE = \/\^data:image\\\/\(\?:png\|jpeg\|webp\);base64,/);
  assert.match(image, /export function normalizeNoteImageSrc\(raw\)/);
  assert.match(image, /inline: true/);
  assert.match(image, /atom: true/);
  assert.doesNotMatch(image, /@tiptap\/extension-image/);
});

test('安全扫描放行受控引用，其它图片仍算风险', () => {
  assert.match(linkSafety, /const NOTE_ASSET_HREF_RE = \/\^deepstudy-asset:\[a-z0-9-\]\{1,96\}\$\/;/);
  assert.match(linkSafety, /export function isNoteAssetHref\(href\)/);
  assert.match(linkSafety, /if \(value\.type === 'image' && !isNoteAssetHref\(value\.href \?\? value\.url\)\) reasons\.add\('image'\);/);
});

test('dist 已包含图片节点与资源登记（构建后）', () => {
  const dist = read('dist/client.js');
  assert.match(dist, /deepstudy-asset:/);
  assert.match(dist, /loop-note-image/);
  assert.match(dist, /registerAssets/);
});
