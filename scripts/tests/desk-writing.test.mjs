import test from 'node:test';
import assert from 'node:assert/strict';
import { chrome, notePage, mountEditors } from './note-browser-fixture.mjs';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
test('未应用的公式在看板受到离开保护，侧栏切换前要求先处理，不自动写入笔记', { skip: !chrome }, async t => {
  const page = await notePage(t);
  const { sidebar, board } = await mountEditors(page);
  for (const root of [board, sidebar]) {
    await root.locator('[data-tool=insert]').click();
    await root.locator('[data-insert-action=formula]').click();
    const input = root.locator('.loop-note-formula-input');
    await input.fill('a^2+b^2');
    if (root === board) {
      await board.locator('.loop-new-note').click();
      assert.ok(await board.locator('[role=dialog]').isVisible());
      await board.locator('.loop-flag-actions .loop-btn-primary').click();
    } else {
      await sidebar.locator('.loop-desk-switch button').last().click();
      assert.ok(await input.isVisible());
      assert.match(await sidebar.innerText(), /先确认或取消/);
    }
    assert.equal(await input.inputValue(), 'a^2+b^2');
    await input.press('Escape');
    assert.ok(await input.isHidden());
    assert.equal(await root.locator('.tiptap').textContent(), '');
  }
  assert.deepEqual(await page.evaluate(() => window.noteWrites), []);
});

test('斜杠公式菜单继承其编辑器的暗色背景；关闭或切换入口不会悬留', { skip: !chrome }, async t => {
  const page = await notePage(t, { dark: true });
  const { sidebar, board } = await mountEditors(page);
  const body = sidebar.locator('.tiptap');
  await body.click(); await page.keyboard.type('/math');
  const menu = page.locator('[data-slash-menu]:visible');
  await menu.waitFor();
  assert.equal(await menu.evaluate(el => getComputedStyle(el).backgroundColor),
    await sidebar.locator('.loop-dn-editor').evaluate(el => getComputedStyle(el).backgroundColor));
  await board.locator('.loop-note-title').click();
  await menu.waitFor({ state: 'hidden' });
});

test('专注写作切换保留文档和撤销栈，/math 可快速插入并保存后还原列表', { skip: !chrome }, async t => {
  const page = await notePage(t);
  const { board } = await mountEditors(page);
  const body = board.locator('.tiptap');
  const toggle = board.locator('[data-note-focus]');
  await body.click(); await page.keyboard.insertText('平衡条件');
  await page.keyboard.press(`${mod}+a`); await board.locator('[data-tool=bold]').click();
  assert.ok(await toggle.isVisible());
  await toggle.click();
  assert.ok(await board.locator('.loop-notes-listpane').isHidden());
  await body.press(`${mod}+z`);
  assert.equal(await body.locator('strong').count(), 0);
  assert.equal(await body.textContent(), '平衡条件');
  await body.press(`${mod}+End`); await page.keyboard.press('Enter');
  await page.keyboard.type('/math'); await page.keyboard.press('Enter');
  const input = board.locator('.loop-note-formula-input');
  assert.ok(await input.isVisible());
  await input.fill('\\sum F_x=0'); await input.press(`${mod}+Enter`);
  await body.locator('math').waitFor();
  await body.press(`${mod}+s`);
  await board.locator('.loop-note-viewbody math').waitFor();
  assert.ok(await board.locator('.loop-notes-listpane').isVisible());
  assert.equal(await page.evaluate(() => window.noteWrites[0].resource.markdown), '平衡条件\n\n$\\sum F_x=0$');
});

test('桌面插入链接不使用系统弹窗，保留选区、回焦、可移除和撤销', { skip: !chrome }, async t => {
  const page = await notePage(t);
  const { sidebar } = await mountEditors(page, { sidebarWidth: 280 });
  const body = sidebar.locator('.tiptap');
  await body.click(); await page.keyboard.insertText('教材');
  await body.press(`${mod}+a`); await body.press(`${mod}+k`);
  const url = sidebar.locator('input[type=url]');
  assert.ok(await url.isVisible());
  await url.fill('javascript:alert(1)'); await url.press('Enter');
  assert.equal(await url.getAttribute('aria-invalid'), 'true');
  assert.equal(await body.locator('a').count(), 0);
  await url.fill('https://example.org/book'); await url.press('Enter');
  assert.equal(await body.locator('a').textContent(), '教材');
  assert.ok(await body.evaluate(el => el === document.activeElement));
  // Ctrl+A 对应整篇选区，先折叠至右边界，再向左移动一字，明确位于链接内部。
  await body.press('ArrowRight'); await body.press('ArrowLeft'); await body.press(`${mod}+k`);
  assert.equal(await url.inputValue(), 'https://example.org/book');
  await sidebar.locator('[data-link-remove]').click();
  assert.equal(await body.locator('a').count(), 0);
  await body.press(`${mod}+z`); await body.locator('a').waitFor();
  await body.press(`${mod}+k`); await url.press('Escape');
  assert.ok(await body.evaluate(el => el === document.activeElement));
  assert.deepEqual(await page.evaluate(() => window.noteWrites), []);
});
