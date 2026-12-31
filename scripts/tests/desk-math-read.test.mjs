import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createDeskNotes } from '../../lib/loop/client/desk-notes.js';
import { matchNoteFormula } from '../../lib/loop/client/editor/formula.js';

const client = new URL('../../lib/loop/client/', import.meta.url);
const read = name => readFileSync(new URL(name, client), 'utf8');
const courses = read('courses.js');
const desk = read('desk.js').replace(/^export /gm, '');
const katex = vm.runInNewContext(`(function(){const module = {exports:{}}; const exports=module.exports;\n${read('../../katex/katex.min.js')}\nreturn module.exports; })()`);

function reader(NoteEditorVendor) {
  const api = vm.createContext({
    NoteEditorVendor, loopT: key => key, useMemo: fn => fn(),
    h: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) }),
    // Run the same KaTeX parser and options without browser layout.
    lessonKatex: () => ({ render(tex, el, options) { el.math = katex.renderToString(tex, options); } }),
  });
  vm.runInContext(courses, api);
  return source => api.MarkdownView({ source, allowRemoteImages: false });
}
function nodes(el) { return el?.tag ? [el, ...el.children.flatMap(nodes)] : []; }
function formulas(el) { return nodes(el).filter(n => n.props.className?.startsWith('loop-equation')); }
const text = el => typeof el === 'string' ? el : el?.children?.map(text).join('') || '';
function mount(node) {
  const el = { dataset: {} };
  node.props.ref(el);
  return el;
}

for (const [name, engine] of [['独立阅读', undefined], ['编辑器协议', { matchNoteFormula }]]) {
  const render = reader(engine);
  test(`${name}：侧记摘录原文不改写；引用内的多行公式和前后文都可读`, () => {
    const book = createDeskNotes(assert.fail, () => 'n');
    const scope = { area: 'A' };
    const raw = '$$\n\\frac{a}{b}\n$$';
    book.seed(scope, { nonce: 1, text: `前文 $x$\r\n${raw}\n后文 \\(y\\)` });
    const md = book.draft(scope).resource.markdown;
    assert.equal(md, '> 前文 $x$\n> $$\n> \\frac{a}{b}\n> $$\n> 后文 \\(y\\)');
    const quote = nodes(render(md)).find(n => n.tag === 'blockquote');
    const eqs = formulas(quote);
    assert.deepEqual(eqs.map(n => n.props['data-raw']), ['$x$', raw, '\\(y\\)']);
    assert.match(mount(eqs[1]).math, /<mfrac>/);
    assert.match(text(quote), /前文.*后文/s);
  });
  test(`${name}：列表、任务、段落支持四种定界，强调和代码不互相打断`, () => {
    const tree = render('**结论 $x_i$** 与 \\(42\\)\n\n- [x] 证明\n  \\[\n  a+b\n  \\]\n- $$c^2$$\n\n> ```tex\n> $no$\n> ```\n\n``$no$ ` `` 和 `$no$`\n\n~~~\n$$x$$\n~~~');
    assert.deepEqual(formulas(tree).map(n => n.props['data-raw']), ['$x_i$', '\\(42\\)', '\\[\na+b\n\\]', '$$c^2$$']);
    assert.equal(formulas(nodes(tree).find(n => n.tag === 'strong')).length, 1);
    assert.equal(nodes(tree).filter(n => n.tag === 'li').length, 2);
    assert.equal(nodes(tree).filter(n => n.tag === 'input' && n.props.checked).length, 1);
    assert.ok(formulas(tree).every(n => mount(n).math?.includes('<math')));
  });
  test(`${name}：金额、转义美元、跨行单美元与链接目标不误判，合法算式保留`, () => {
    const tree = render('预算 $5.99$、$5 到 $10，折后 $2+3$，\\$x\\$\n\n$跨行\n不能配对$\n\n[站点](https://example.com/$price$)');
    assert.deepEqual(formulas(tree).map(n => n.props['data-raw']), ['$2+3$']);
    assert.equal(nodes(tree).find(n => n.tag === 'a')?.props.href, 'https://example.com/$price$');
    assert.ok(text(tree).includes('$5.99$、$5 到 $10'));
  });
  test(`${name}：KaTeX 出错保留定界符和换行，不执行不可信命令`, () => {
    const inline = '\\(\\unknown{x}\\)', display = '$$\n\\frac{1}{\n$$';
    const invalid = formulas(render(`${inline}\n\n${display}`));
    assert.deepEqual(invalid.map(n => mount(n).textContent), [inline, display]);
    const link = formulas(render('$\\href{https://example.org}{x}$'))[0];
    assert.doesNotMatch(mount(link).math || '', /<a\b|\shref=/);
  });
  test(`${name}：带说明的摘录不拆断多行块公式，转义图片和长围栏仍为字面`, () => {
    const tree = render('> 结论：$$a\n> +b$$ 成立\n\n\\[image\\](https://example.org)\n\n````tex\n$x$\n````\n\n$z$');
    assert.deepEqual(formulas(tree).map(n => n.props['data-raw']), ['$$a\n+b$$', '$z$']);
    assert.match(text(tree), /\[image\]\(https:\/\/example.org\)/);
  });
}

const executablePath = [process.env.DSH_TEST_CHROME, process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
async function mathPage(t) {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body></body>');
  await page.addScriptTag({ content: read('../../katex/katex.min.js') });
  await page.addScriptTag({ content: courses + '\n' + desk });
  return page;
}

test('重复选区：按 DOM 位置还原两个相同公式，不误改同名正文、代码或没有注释的片段', { skip: !executablePath }, async t => {
  const page = await mathPage(t);
  const result = await page.evaluate(() => {
    const p = document.createElement('p'); document.body.append(p);
    const s = window.getSelection();
    const excerpt = () => lessonSelectionText(s.toString().trim(), s);
    p.innerHTML = '前面x<span class="loop-note-formula" data-raw="$x$">x</span>x<code>x</code><span class="katex">x</span>x<span class="loop-equation-inline" data-raw="$x$">x</span>x后面';
    const range = document.createRange(); range.setStart(p.firstChild, 2); range.setEnd(p.lastChild, 1); s.addRange(range);
    const mixed = excerpt();
    p.innerHTML = 'x <span></span> x <span></span> x';
    for (const el of p.children) katex.render('x', el, { output: 'mathml', trust: false });
    s.selectAllChildren(p);
    const annotated = excerpt();
    for (const el of p.querySelectorAll('annotation')) el.remove();
    s.selectAllChildren(p);
    return [mixed, annotated, excerpt() === s.toString().trim()];
  });
  assert.deepEqual(result, ['x$x$xxxx$x$x', 'x \\(x\\) x \\(x\\) x', true]);
});

test('真实选区：摘录保留 KaTeX 注释、原始定界和周围文字；无注释或选区不一致则保留宿主选文', { skip: !executablePath }, async t => {
  const page = await mathPage(t);
  const result = await page.evaluate(() => {
    Object.assign(window, { useLoopLocaleRevision() {}, useState: x => [x, () => {}], loopIsLearningId: () => true,
      h: (type, props) => ({ type, props }), Icon() {}, loopT: key => key, uid: () => 'r', loopService: () => null });
    document.body.innerHTML = '<p>先 <span id="f"></span> 后</p><div class="loop-note-formula" data-raw="\\[x\\]">x</div><p>普通 x²</p>';
    katex.render('x^2', document.getElementById('f'), { trust: false });
    let saved;
    const off = deskSubscribe('one', seed => { saved = seed.text; });
    const excerpt = (node, fallback) => {
      const selection = window.getSelection(); selection.selectAllChildren(node);
      DeskExcerpt({ sessionId: 'one', readText: () => fallback || selection.toString(), clearSelection() {}, dismiss() {} }).props.onClick();
      return saved;
    };
    const [line, formula, plain] = document.body.children;
    const result = [excerpt(line), excerpt(formula), excerpt(plain), excerpt(line, '另一处内容')];
    katex.render('a+b', document.getElementById('f'), { displayMode: true, output: 'mathml' });
    result.push(excerpt(document.getElementById('f')));
    document.getElementById('f').querySelector('annotation').remove();
    result.push(excerpt(document.getElementById('f')) === window.getSelection().toString().trim());
    const short = '$x$', long = '$$' + 'x+'.repeat(800) + 'x$$';
    formula.className = 'loop-equation-inline';
    for (const raw of [short, long]) {
      formula.dataset.raw = raw;
      const selection = window.getSelection(); selection.selectAllChildren(formula);
      result.push(typeof lessonSelectionSnapshot === 'function' && lessonSelectionSnapshot(selection)?.noteText === raw);
    }
    off(); return result;
  });
  assert.deepEqual(result, ['先 \\(x^2\\) 后', '\\[x\\]', '普通 x²', '另一处内容', '\\[a+b\\]', true, true, true]);
});
