import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chrome, notePage, mountEditors } from './note-browser-fixture.mjs';

const browser = { skip: !chrome && 'Set CHROME_PATH to a local Chrome or Edge executable' };
const tool = (root, name) => root.locator(`[data-tool="${name}"]`);
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

// Feed the real paste handler without reading or changing the desktop clipboard.
async function paste(body, text) {
  await body.focus();
  await body.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    data.setData('text/html', '<b>这不是原文</b>');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, text);
}

async function fits(root, selector) {
  const overflow = await root.evaluate((pane, query) => {
    const { left, right } = pane.getBoundingClientRect();
    return [...pane.querySelectorAll(query)].filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && (rect.left < left - 1 || rect.right > right + 1 || el.scrollWidth > el.clientWidth + 1);
    }).map(el => [el.className, el.clientWidth, el.scrollWidth]);
  }, selector);
  assert.deepEqual(overflow, [], `horizontal overflow: ${selector}`);
}

test('双入口首次输入不重挂，中文标题和粘贴、撤销、保存、重开原文互不串稿', browser, async t => {
  const page = await notePage(t);
  const { board, sidebar } = await mountEditors(page);
  for (const [root, topic] of [[sidebar, '侧栏'], [board, '看板']]) {
    const body = root.locator('.tiptap');
    await body.click();
    await page.keyboard.insertText(topic);
    assert.ok(await body.evaluate(el => el === document.activeElement), 'first input lost focus');
    await page.keyboard.insertText('笔记');
    await paste(body, '：要点');
    assert.equal(await body.textContent(), topic + '笔记：要点');
    await body.press(`${mod}+a`);
    await tool(root, 'bold').click();
    await body.locator('strong').waitFor();
    await page.keyboard.press(`${mod}+z`);
    await body.locator('strong').waitFor({ state: 'detached' });
    assert.equal(await body.textContent(), topic + '笔记：要点');
    await root.locator('.loop-note-title').fill(topic + '标题');
  }
  assert.deepEqual(await page.evaluate(() => window.noteWrites), []);
  await sidebar.locator('.tiptap').press(`${mod}+s`);
  await sidebar.locator('.loop-dn-item').click();
  assert.equal(await sidebar.locator('.loop-note-title').inputValue(), '侧栏标题');
  assert.equal(await sidebar.locator('.tiptap').textContent(), '侧栏笔记：要点');
  await board.locator('.loop-note-title').press(`${mod}+s`);
  await board.locator('.loop-note-view .loop-btn-primary').click();
  assert.equal(await board.locator('.loop-note-title').inputValue(), '看板标题');
  assert.equal(await board.locator('.tiptap').textContent(), '看板笔记：要点');
  for (const [root, topic] of [[board, '看板'], [sidebar, '侧栏']]) {
    await root.locator('.loop-note-source-toggle').click();
    const source = root.locator('.loop-note-source-editor');
    assert.equal(await source.inputValue(), topic + '笔记：要点');
    const text = `---\ntitle: ${topic}\n---\n${topic}  \n下一行\n`;
    await source.fill(text);
    await source.press(`${mod}+s`);
    await source.waitFor({ state: 'detached' });
    if (root === board) await board.locator('.loop-note-view .loop-btn-primary').click();
    else await sidebar.locator('.loop-dn-item').click();
    assert.equal(await source.inputValue(), text);
  }
  const writes = await page.evaluate(() => window.noteWrites);
  assert.deepEqual(writes.map(w => w.expectedVersion), [null, null, 'v2', 'v1']);
  assert.notEqual(writes[0].resource.id, writes[1].resource.id);
  assert.equal(writes[2].resource.id, writes[1].resource.id);
  assert.equal(writes[3].resource.id, writes[0].resource.id);
});

test('看板和窄栏：常用工具可见，更多格式按需展开，表格操作仅在表内显示', browser, async t => {
  const page = await notePage(t);
  const { board, sidebar } = await mountEditors(page, { sidebarWidth: 280 });
  for (const root of [board, sidebar]) {
    for (const name of ['painter', 'clear-format', 'insert', 'bold', 'more']) {
      assert.ok(await tool(root, name).isVisible(), `${name} must be visible without opening a menu`);
    }
    const tableTools = root.locator('.loop-md-tool.is-table-op:visible');
    assert.equal(await tableTools.count(), 0);
    await fits(root, '.loop-note-editor, .loop-note-toolbar, .loop-md-tool');
    const body = root.locator('.tiptap');
    await body.click();
    await page.keyboard.insertText('课堂要点');
    await tool(root, 'more').click();
    const more = root.locator('[data-format-popup]');
    await more.waitFor();
    await fits(root, '[data-format-popup], [data-format-popup] button');
    for (const name of ['code', 'indent', 'outdent', 'find', 'outline']) {
      assert.ok(await more.locator(`[data-tool=${name}]`).isVisible(), `${name} stays in the More menu`);
    }
    assert.equal(await more.locator('[data-tool=bold]').count(), 0, 'bold must not be duplicated inside More');
    await page.keyboard.press('Escape');
    await more.waitFor({ state: 'hidden' });
    assert.ok(await body.evaluate(el => el === document.activeElement), 'Escape lost the editor selection');
    await root.locator('[data-tool=heading][data-arg="2"]').click();
    await body.locator('h2').waitFor();
    await body.press('End');
    await page.keyboard.press('Enter');
    await tool(root, 'insert').click();
    await fits(root, '[data-insert-popup], [data-insert-action]');
    await root.locator('[data-insert-action=table]').click();
    await root.locator('.tiptap td').first().click();
    await tableTools.first().waitFor();
    await fits(root, '.loop-note-toolbar, .loop-md-tool');
    await root.locator('.tiptap').press('Escape');
    await tableTools.first().waitFor({ state: 'hidden' });
  }
});

test('笔记工具栏常驻常用格式，中文加粗呈现真实字重差异', browser, async t => {
  const page = await notePage(t);
  const { board } = await mountEditors(page);
  const body = board.locator('.tiptap');
  // 常用格式直接摆在工具栏上，不必先展开「更多」。
  for (const selector of ['[data-tool=heading][data-arg="0"]', '[data-tool=heading][data-arg="1"]',
    '[data-tool=heading][data-arg="2"]', '[data-tool=heading][data-arg="3"]',
    '[data-tool=bold]', '[data-tool=italic]', '[data-tool=underline]', '[data-tool=strike]',
    '[data-tool=highlight]', '[data-tool=ul]', '[data-tool=ol]', '[data-tool=task]']) {
    assert.ok(await board.locator(`.loop-note-toolbar > .loop-md-tool-group ${selector}`).isVisible(), `${selector} 应直接可见`);
  }
  await tool(board, 'more').click();
  const more = board.locator('[data-format-popup]');
  await more.waitFor();
  for (const name of ['code', 'indent', 'outdent', 'find', 'outline']) {
    assert.ok(await more.locator(`[data-tool=${name}]`).isVisible(), `${name} 留在更多菜单`);
  }
  for (const name of ['bold', 'italic', 'underline', 'strike', 'highlight', 'ul', 'ol', 'task']) {
    assert.equal(await more.locator(`[data-tool=${name}]`).count(), 0, `${name} 不应重复放进更多菜单`);
  }
  await page.keyboard.press('Escape');
  await more.waitFor({ state: 'hidden' });

  // 视觉验证：同一段中文的普通与加粗渲染像素必须不同；字体缺粗体字面且禁止合成时两者会一模一样。
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = '__bold_probe';
    host.className = 'loop-note-engine';
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;min-height:0;padding:4px;background:#fff;overflow:visible';
    host.innerHTML = '<div class="tiptap" style="min-height:0"><p style="margin:0"><span id="probe-plain" style="font-size:20px">加粗测试文字</span><strong id="probe-bold" style="font-size:20px">加粗测试文字</strong></p></div>';
    document.querySelector('.loop-root').appendChild(host);
  });
  const plain = await page.locator('#probe-plain').screenshot();
  const bold = await page.locator('#probe-bold').screenshot();
  assert.ok(!plain.equals(bold), '中文加粗必须产生可见的字重差异');
  assert.match(await page.locator('#probe-bold').evaluate(el => getComputedStyle(el).fontSynthesis), /weight/);
  await page.evaluate(() => document.getElementById('__bold_probe')?.remove());

  // 在真实笔记里选中文字点 B：既有 strong 语义，也真的呈现字重。
  await body.click();
  await page.keyboard.insertText('学习加粗');
  await body.press(`${mod}+a`);
  await tool(board, 'bold').click();
  await body.locator('strong').waitFor();
  assert.equal(await body.locator('strong').textContent(), '学习加粗');
  assert.equal(await body.locator('strong').evaluate(el => getComputedStyle(el).fontWeight), '700');
  assert.match(await body.locator('strong').evaluate(el => getComputedStyle(el).fontSynthesis), /weight/);
});

test('格式刷通过真实工具栏复制到下段，清除和撤销不影响另一入口', browser, async t => {
  const page = await notePage(t);
  const { board, sidebar } = await mountEditors(page);
  for (const [root, other] of [[board, sidebar], [sidebar, board]]) {
    const body = root.locator('.tiptap');
    await body.click();
    await page.keyboard.insertText('甲');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('乙');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await tool(root, 'bold').click();
    await body.locator('strong').waitFor();
    await tool(root, 'painter').click();
    await root.locator('[data-tool=painter][aria-pressed=true]').waitFor();
    assert.notEqual(await tool(other, 'painter').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    const target = body.locator('p:last-child strong');
    await target.waitFor();
    assert.equal(await target.textContent(), '乙');
    await tool(root, 'clear-format').click();
    await target.waitFor({ state: 'detached' });
    await body.press(`${mod}+z`);
    await target.waitFor();
    assert.deepEqual(await body.locator('strong').allTextContents(), ['甲', '乙']);
  }
});

test('双入口公式：插入、重新编辑取消、原文往返和保存读回', browser, async t => {
  const page = await notePage(t, { dark: true, width: 1152 });
  const { board, sidebar } = await mountEditors(page, { sidebarWidth: 280 });
  for (const root of [board, sidebar]) {
    const body = root.locator('.tiptap');
    await body.click();
    await page.keyboard.insertText('面积为');
    await tool(root, 'insert').click();
    const insert = root.locator('[data-insert-action=formula]');
    assert.ok(await insert.isVisible(), 'missing formula insertion');
    await insert.click();
    const panel = root.locator('.loop-note-formula-panel');
    const input = panel.locator('textarea');
    await input.fill('\\pi r^2');
    await panel.locator('math').waitFor();
    await fits(root, '.loop-note-formula-panel, .loop-note-formula-panel button');
    await input.press(`${mod}+Enter`);
    const formula = body.locator('.loop-note-formula');
    await formula.locator('math').waitFor();
    await formula.dblclick();
    assert.equal(await input.inputValue(), '\\pi r^2');
    await input.fill('x');
    await input.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await root.locator('.loop-note-source-toggle').click();
    assert.equal(await root.locator('.loop-note-source-editor').inputValue(), '面积为$\\pi r^2$');
    await root.locator('.loop-note-visual-toggle').click();
    await formula.locator('math').waitFor();
    await body.press(`${mod}+s`);
    if (root === board) await board.locator('.loop-note-viewbody math').waitFor();
    else await sidebar.locator('.loop-dn-item').waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.noteWrites.map(w => w.resource.markdown)), ['面积为$\\pi r^2$', '面积为$\\pi r^2$']);
});

// DSH_NOTE_SHOTS=1 node --test scripts/tests/desk-editor-real.test.mjs
if (process.env.DSH_NOTE_SHOTS === '1') {
  for (const [name, width, sidebarWidth, dark] of [['light', 1500, 380, false], ['dark', 1500, 380, true], ['narrow', 860, 280, false]]) {
    test(`preview: ${name}`, browser, async t => {
      const page = await notePage(t, { dark, width, height: 820 });
      const { board, sidebar } = await mountEditors(page, { sidebarWidth });
      await board.locator('.loop-note-title').fill('从几何理解勾股定理');
      await paste(board.locator('.tiptap'), '直角三角形的两条直角边分别为 $a$ 和 $b$，斜边为 $c$。\n\n$$a^2+b^2=c^2$$\n\n沿三条边向外作正方形。两个较小正方形的面积之和，等于最大的正方形面积。');
      await sidebar.locator('.loop-note-title').fill('随堂推导');
      await paste(sidebar.locator('.tiptap'), '已知两条直角边长为 3 和 4。\n\n$c=\\sqrt{3^2+4^2}=5$');
      for (const root of [board, sidebar]) await root.locator('.tiptap .loop-note-formula math').first().waitFor();
      const dir = new URL('../../docs/shots/rc564/', import.meta.url);
      await mkdir(dir, { recursive: true });
      const capture = async label => {
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: fileURLToPath(new URL(`editors-${label}.png`, dir)), caret: 'hide', animations: 'disabled' });
      };
      if (name === 'light') await tool(board, 'more').click();
      if (name === 'dark') await tool(sidebar, 'insert').click();
      await capture(name);
      if (name === 'light') {
        await page.keyboard.press('Escape');
        await sidebar.locator('.tiptap .loop-note-formula').dblclick();
        await sidebar.locator('.loop-note-formula-panel math').waitFor();
        await capture('formula');
      }
    });
  }
}
