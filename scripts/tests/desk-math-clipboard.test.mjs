import assert from 'node:assert/strict';
import test from 'node:test';
import { chrome, notePage, mountEditors } from './note-browser-fixture.mjs';

// Use a real editable view with synthetic clipboard flavors, never the OS clipboard.
const browser = { skip: !chrome && 'Set CHROME_PATH to a local Chrome or Edge executable' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
async function fixture(t) {
  const page = await notePage(t);
  const { board, sidebar } = await mountEditors(page);
  const paste = async (root, html, plain) => {
    const body = root.locator('.tiptap');
    await body.focus();
    await body.evaluate((el, { html, plain }) => {
      const data = new DataTransfer();
      if (plain != null) data.setData('text/plain', plain);
      if (html) data.setData('text/html', html);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    }, { html, plain });
    return body.locator('.loop-note-formula').evaluateAll(els => els.map(el => el.dataset.raw));
  };
  return { page, board, sidebar, paste };
}

test('网页公式粘贴：两处同名 KaTeX 与正文逐个对应，保留纯文本空格，整次可撤销', browser, async t => {
  const { page, board, sidebar, paste } = await fixture(t);
  const html = await page.evaluate(() => {
    const eq = katex.renderToString('x^2');
    return `<p>x2 ${eq} 和 ${eq} x2</p>`;
  });
  assert.deepEqual(await paste(board, html, 'x2  x2 和 x2 x2'), ['\\(x^2\\)', '\\(x^2\\)']);
  const body = board.locator('.tiptap');
  await body.press(`${mod}+z`); assert.equal(await body.textContent(), '');
  await body.press(`${mod}+Shift+z`);
  await board.locator('.loop-note-source-toggle').click();
  assert.equal(await board.locator('.loop-note-source-editor').inputValue(), 'x2  \\(x^2\\) 和 \\(x^2\\) x2');
  const double = await page.evaluate(() => {
    const el = document.createElement('div'); document.body.append(el);
    katex.render('x^2', el);
    const selection = getSelection(); selection.selectAllChildren(el);
    const pair = [el.innerHTML, selection.toString()];
    selection.removeAllRanges(); el.remove(); return pair;
  });
  assert.deepEqual(await paste(sidebar, ...double), ['\\(x^2\\)']);
  await sidebar.locator('.loop-note-source-toggle').click();
  assert.equal(await sidebar.locator('.loop-note-source-editor').inputValue(), '\\(x^2\\)');
});

test('侧记：仅 HTML 的块级 MathML 还原原注释，不引入样式、脚本、图片、链接或网络请求', browser, async t => {
  const { page, sidebar, paste } = await fixture(t);
  const tex = '\\frac{a}{b}';
  const math = await page.evaluate(tex => katex.renderToString(tex, { displayMode: true, output: 'mathml' }), tex);
  const html = '<p><strong>例子</strong><script>window.pasted=true</script><img src="https://example.invalid/x" onerror="window.pasted=true">' +
    '<a href="https://example.invalid/">：</a>' + math + '<span hidden>不应出现</span></p>';
  assert.deepEqual(await paste(sidebar, html), ['\\[\\frac{a}{b}\\]']);
  // ProseMirror inserts its own src-less separator at the end of a math atom.
  assert.deepEqual(await sidebar.locator('.tiptap :is(strong,a,img[src],script,[onerror])').evaluateAll(all => all.map(el => el.outerHTML)), []);
  assert.equal(await page.evaluate(() => window.pasted), undefined);
  await sidebar.locator('.loop-note-source-toggle').click();
  assert.equal(await sidebar.locator('.loop-note-source-editor').inputValue(), '例子：\\[\\frac{a}{b}\\]');
});

const math = '<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>';
test('HTML 备用层不能吞掉正文，数字紧跟货币符不转；仅 HTML 的公式段落保留分隔', browser, async t => {
  const { board, sidebar, paste } = await fixture(t);
  const fake = `<span class="katex">${math}<span class="katex-html">额外正文</span></span>`;
  assert.deepEqual(await paste(board, fake, 'x额外正文'), []);
  const money = '$' + math.replaceAll('mi>', 'mn>').replaceAll('>x<', '>5<');
  assert.deepEqual(await paste(board, money, '$5'), []);
  assert.equal(await board.locator('.tiptap').textContent(), 'x额外正文$5');
  assert.deepEqual(await paste(sidebar, `<p>${math}</p><p>下一行</p>`), ['\\(x\\)']);
  await sidebar.locator('.loop-note-source-toggle').click();
  assert.match(await sidebar.locator('.loop-note-source-editor').inputValue(), /^\\\(x\\\)\n+下一行$/);
});
test('原生 MathML 可核对；选文不符、无注释、重复注释和伪造的 TeX 一律保留原选文', browser, async t => {
  const { board, sidebar, paste } = await fixture(t);
  assert.deepEqual(await paste(sidebar, '求' + math, '求𝑥'), ['\\(x\\)']);
  const cases = [
    [math, '不相符'], ['普通' + math, 'x'], [math.replace('>x</annotation>', '>y</annotation>'), 'x'],
    [math.replace('</semantics>', '<annotation encoding="application/x-tex">y</annotation></semantics>'), 'x'],
    ['<span class="katex">x</span>', 'x'], ['<code>' + math + '</code>', 'x'],
    ['<b>other</b>', '$5 and $10'], ['<b>HTML</b>', '纯文本'],
  ];
  for (const [html, plain] of cases) assert.deepEqual(await paste(board, html, plain), []);
  assert.equal(await board.locator('.tiptap').textContent(), cases.map(row => row[1]).join(''));
});

test('代码块粘贴渲染公式保留纯文本，正常纯文本 LaTeX 仍由公式引擎处理', browser, async t => {
  const { board, sidebar, paste } = await fixture(t);
  const body = board.locator('.tiptap');
  await body.focus(); await body.press(`${mod}+Alt+c`);
  await body.locator('pre').waitFor();
  assert.deepEqual(await paste(board, math, 'x'), []);
  assert.equal(await body.locator('pre').textContent(), 'x');
  assert.deepEqual(await paste(sidebar, math, '$a+b$'), ['$a+b$']);
  const retained = await paste(sidebar, '<pre><code>$x$</code></pre>', '$x$');
  assert.equal(retained.length, 1);
  assert.match(await sidebar.locator('.tiptap').textContent(), /\$x\$$/);
});
