import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { notesFidelityMode, notesFidelityBody, notesApplySourceEdit } from '../../lib/loop/client/notes-fidelity.js';

const UNSTABLE = { ok: false, reason: 'unstable-markdown' };

// ── 入口判定：notesFidelityMode(source, roundTrip) ─────────────────────────────

test('保真模式：非空原稿只在 roundTrip 逐字返回同一字符串时进入 visual', () => {
  const samples = [
    '# 标题\n\n正文。',
    '# 标题\r\n\r\n正文。\r\n',
    '\uFEFF# 带 BOM 的标题\n',
    '  段首空格  \n\n',
    '一\u00A0二\u200B',
    '|  |  |\n| --- | --- |\n|  |  |',
    '<u>下划线</u> 和 ==高亮==',
  ];
  for (const source of samples) {
    const seen = [];
    const mode = notesFidelityMode(source, value => { seen.push(value); return value; });
    assert.equal(mode, 'visual', JSON.stringify(source));
    assert.deepEqual(seen, [source], '原稿必须原样、一次地交给 roundTrip');
  }
});

test('保真模式：trim、去 BOM、CRLF 归一、增删尾换行或任何改写都回退 source', () => {
  const rewrites = [
    ['首尾 trim', '  标题  ', value => value.trim()],
    ['去 BOM', '\uFEFF标题', value => value.replace(/^\uFEFF/, '')],
    ['CRLF 归一为 LF', '一\r\n二', value => value.replace(/\r\n/g, '\n')],
    ['CR 单独归一为 LF', '一\r二', value => value.replace(/\r/g, '\n')],
    ['去掉尾换行', '一\n', value => value.replace(/\n+$/, '')],
    ['补一个尾换行', '一', value => value + '\n'],
    ['尾换行从两个减为一个', '一\n\n', value => value.replace(/\n+$/, '\n')],
    ['加段首空格', '一', value => ' ' + value],
    ['NBSP 改成普通空格', '一\u00A0二', value => value.replace(/\u00A0/g, ' ')],
    ['去掉零宽字符', '一\u200B二', value => value.replace(/\u200B/g, '')],
    ['无标记变加粗', '粗体', value => '**' + value + '**'],
    ['段落间加空行', '一\n二', value => '一\n\n二'],
  ];
  for (const [label, source, rewrite] of rewrites) {
    const seen = [];
    const mode = notesFidelityMode(source, value => { seen.push(value); return rewrite(value); });
    assert.equal(mode, 'source', label);
    assert.deepEqual(seen, [source], label + '：roundTrip 收到的必须是未归一的原稿');
  }
});

test('保真模式：空串仅在 roundTrip(\'\') === \'\' 时默认 visual', () => {
  const seen = [];
  const mode = notesFidelityMode('', value => { seen.push(value); return ''; });
  assert.equal(mode, 'visual');
  assert.deepEqual(seen, ['']);

  const notEmpty = [
    ['换行', () => '\n'],
    ['空格', () => ' '],
    ['BOM', () => '\uFEFF'],
    ['null', () => null],
    ['undefined', () => undefined],
    ['空字符串对象', () => new String('')],
    ['回抛', () => { throw new Error('引擎不可用'); }],
  ];
  for (const [label, roundTrip] of notEmpty) {
    assert.equal(notesFidelityMode('', roundTrip), 'source', label);
  }
  assert.equal(notesFidelityMode('', null), 'source', '缺少 roundTrip 不能默认 visual');
  assert.equal(notesFidelityMode('', undefined), 'source');
});

test('保真模式：只有真正的空串走默认，空白原稿仍要求严格相等', () => {
  assert.equal(notesFidelityMode(' ', () => ''), 'source');
  assert.equal(notesFidelityMode('\n', value => value.trim()), 'source');
  assert.equal(notesFidelityMode(' ', value => value), 'visual');
  assert.equal(notesFidelityMode('\r\n', value => value), 'visual');
  assert.equal(notesFidelityMode('\uFEFF', value => value), 'visual');
});

test('保真模式：roundTrip 回抛或返回非字符串都 fail-closed 到 source，不向上抛出', () => {
  const source = '# 标题\n';
  const nonStrings = [undefined, null, 0, 42, true, false, { markdown: source }, [source], new String(source), Promise.resolve(source)];
  for (const result of nonStrings) {
    assert.doesNotThrow(() => {
      assert.equal(notesFidelityMode(source, () => result), 'source', Object.prototype.toString.call(result));
    });
  }
  assert.equal(notesFidelityMode(source, () => { throw new Error('boom'); }), 'source');
  assert.equal(notesFidelityMode(source, () => { throw 'boom'; }), 'source');
  assert.equal(notesFidelityMode(source, null), 'source');
  assert.equal(notesFidelityMode(source, undefined), 'source');
  assert.equal(notesFidelityMode(source, {}), 'source');
  assert.equal(notesFidelityMode(source, 'not a function'), 'source');
});

test('保真模式：非字符串原稿 fail-closed 到 source，且不把它交给 roundTrip', () => {
  const sources = [undefined, null, 0, 42, true, {}, [], new String('标题'), { toString: () => '标题' }];
  for (const source of sources) {
    let calls = 0;
    const mode = notesFidelityMode(source, value => { calls++; return value; });
    assert.equal(mode, 'source', String(source));
    assert.equal(calls, 0);
  }
});

// ── 保存门控：notesFidelityBody({ original, draft, edited, mode }, roundTrip) ──

test('保存门控：未编辑正文永远用原文，标题-only 保存不落盘编辑器规范化后的 draft', () => {
  const original = '# 标题\n\n正文。\n';
  const normalized = '# 标题\n\n正文。';
  for (const mode of ['source', 'visual']) {
    let calls = 0;
    const result = notesFidelityBody(
      { original, draft: normalized, edited: false, mode },
      () => { calls++; throw new Error('未编辑路径不应调用 roundTrip'); },
    );
    assert.deepEqual(result, { ok: true, markdown: original }, mode);
    assert.equal(calls, 0, mode);
  }
  // 即使 draft 完全被改坏，只要正文未编辑，仍然保存原文
  const titleOnly = notesFidelityBody(
    { original, draft: '# 被误改的正文', edited: false, mode: 'visual' },
    value => value,
  );
  assert.deepEqual(titleOnly, { ok: true, markdown: original });
});

test('保存门控：edited 不为严格 true 时不采用 draft；缺失 draft/mode/roundTrip 也原样返回原文', () => {
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '', edited: false, mode: 'visual' }, () => { throw new Error('x'); }),
    { ok: true, markdown: '' },
  );
  assert.deepEqual(notesFidelityBody({ original: '', edited: false, mode: 'source' }), { ok: true, markdown: '' });
  assert.deepEqual(
    notesFidelityBody({ original: '原文\r\n', draft: '\uFEFF改写', edited: false, mode: 'source' }, null),
    { ok: true, markdown: '原文\r\n' },
  );
  // 只有严格的 edited === true 才进入草稿保存判定；缺省或其它值按未编辑处理，绝不拿 draft 顶替原文
  assert.deepEqual(
    notesFidelityBody({ original: '原文', draft: '改写', edited: undefined, mode: 'source' }),
    { ok: true, markdown: '原文' },
  );
  assert.deepEqual(
    notesFidelityBody({ original: '原文', draft: '改写', mode: 'source' }),
    { ok: true, markdown: '原文' },
  );
  assert.deepEqual(
    notesFidelityBody({ original: '原文', draft: '改写', edited: 'true', mode: 'source' }),
    { ok: true, markdown: '原文' },
  );
});

test('保存门控：source 模式且 edited 保存精确 draft，CRLF、尾换行、BOM、扩展语法都不归一', () => {
  const drafts = [
    '# 新标题\r\n\r\n正文。\r\n',
    '\uFEFF# 带 BOM 的稿子\n',
    '<u>下划线</u> 和 ==高亮==  \n硬换行',
    '末尾有三个换行\n\n\n',
    '  前后空格  ',
    '',
  ];
  for (const draft of drafts) {
    let calls = 0;
    const result = notesFidelityBody(
      { original: '原稿\r\n', draft, edited: true, mode: 'source' },
      () => { calls++; throw new Error('source 模式不应调用 roundTrip'); },
    );
    assert.deepEqual(result, { ok: true, markdown: draft }, JSON.stringify(draft));
    assert.equal(result.markdown, draft, '必须逐字严格相等');
    assert.equal(calls, 0);
  }
  assert.deepEqual(
    notesFidelityBody({ original: '原文', draft: '精确草稿\r\n', edited: true, mode: 'source' }, null),
    { ok: true, markdown: '精确草稿\r\n' },
    'source 路径不依赖 roundTrip',
  );
});

test('保存门控：visual 模式且 edited 时，draft 必须严格通过第二次往返才原样保存', () => {
  const original = '# 标题\n\n正文。';
  const drafts = [
    '# 新标题\n\n正文。',
    '# 标题\r\n\r\n正文。\r\n',
    '\uFEFF标题',
    '纯文本',
    '  尾随空格 \n',
    '',
  ];
  for (const draft of drafts) {
    const seen = [];
    const result = notesFidelityBody(
      { original, draft, edited: true, mode: 'visual' },
      value => { seen.push(value); return value; },
    );
    assert.deepEqual(result, { ok: true, markdown: draft }, JSON.stringify(draft));
    assert.deepEqual(seen, [draft], '只对 draft 做一次严格往返校验');
  }
});

test('保存门控：visual 编辑后的 draft 被归一化、扩写或丢扩展时一律拒绝（unstable-markdown）', () => {
  const original = '# 标题\n\n正文。';
  const cases = [
    ['去尾换行', '一\n', value => value.replace(/\n+$/, '')],
    ['补尾换行', '一', value => value.replace(/\n*$/, '\n')],
    ['CRLF 归一为 LF', '一\r\n二', value => value.replace(/\r\n/g, '\n')],
    ['去 BOM', '\uFEFF标题', value => value.replace(/^\uFEFF/, '')],
    ['首尾 trim', '  标题  ', value => value.trim()],
    ['丢下划线', '<u>下划线</u> 和 ==高亮==', value => value.replace(/<\/?u>/g, '').replace(/==/g, '')],
    ['丢高亮', '==重点==', value => value.replace(/==/g, '')],
    ['表格对齐被改写', '| A | B |\n| :--- | ---: |\n| 1 | 2 |', () => '| A | B |\n| --- | --- |\n| 1 | 2 |'],
    ['加粗标记被替换', '**粗体**', () => '__粗体__'],
    ['段落空行被压缩', '一\n\n二', () => '一\n二'],
  ];
  for (const [label, draft, roundTrip] of cases) {
    assert.deepEqual(
      notesFidelityBody({ original, draft, edited: true, mode: 'visual' }, roundTrip),
      UNSTABLE,
      label,
    );
  }
  // 规范化结果自身是定点（再往返不变），但与 draft 不严格相等，同样拒绝
  const canonicalize = value => value.trimEnd() + '\n';
  const draft = '一\n\n';
  assert.equal(canonicalize(canonicalize(draft)), canonicalize(draft));
  assert.notEqual(canonicalize(draft), draft);
  assert.deepEqual(notesFidelityBody({ original, draft, edited: true, mode: 'visual' }, canonicalize), UNSTABLE);
  // 即使原稿可往返、draft 只多一个尾随空格，也不接受归一化后的结果
  assert.deepEqual(
    notesFidelityBody({ original, draft: original + ' ', edited: true, mode: 'visual' }, value => value.trimEnd()),
    UNSTABLE,
  );
});

test('保存门控：visual edited 遇到 roundTrip 回抛、非字符串结果或缺失时拒绝且不向上抛出', () => {
  const original = '# 标题';
  const draft = '# 新标题';
  const badRoundTrips = [
    ['Error', () => { throw new Error('boom'); }],
    ['字符串异常', () => { throw 'boom'; }],
    ['undefined', () => undefined],
    ['null', () => null],
    ['数字', () => 42],
    ['布尔', () => true],
    ['对象', () => ({ markdown: draft })],
    ['数组', () => [draft]],
    ['String 对象', () => new String(draft)],
    ['Promise', () => Promise.resolve(draft)],
  ];
  for (const [label, roundTrip] of badRoundTrips) {
    let result;
    assert.doesNotThrow(() => {
      result = notesFidelityBody({ original, draft, edited: true, mode: 'visual' }, roundTrip);
    }, label);
    assert.deepEqual(result, UNSTABLE, label);
  }
  assert.deepEqual(notesFidelityBody({ original, draft, edited: true, mode: 'visual' }, null), UNSTABLE);
  assert.deepEqual(notesFidelityBody({ original, draft, edited: true, mode: 'visual' }, undefined), UNSTABLE);
  assert.deepEqual(notesFidelityBody({ original, draft, edited: true, mode: 'visual' }), UNSTABLE);
});

test('保存门控：空原稿默认 visual 后编辑出的 draft 同样要严格往返；不稳定则拒绝', () => {
  // 入口：roundTrip('') === '' 才默认 visual
  const preservesEmptyButNormalizesCrlf = value => value === '' ? '' : value.replace(/\r\n/g, '\n');
  assert.equal(notesFidelityMode('', preservesEmptyButNormalizesCrlf), 'visual');
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '', edited: true, mode: 'visual' }, preservesEmptyButNormalizesCrlf),
    { ok: true, markdown: '' },
  );
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '新正文', edited: true, mode: 'visual' }, preservesEmptyButNormalizesCrlf),
    { ok: true, markdown: '新正文' },
  );
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '新正文\r\n', edited: true, mode: 'visual' }, preservesEmptyButNormalizesCrlf),
    UNSTABLE,
  );
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '新正文', edited: true, mode: 'visual' }, () => '\n'),
    UNSTABLE,
  );

  // 入口：roundTrip('') !== '' → source；继续源文编辑按精确 draft 保存
  const alwaysAddsNewline = value => value + '\n';
  assert.equal(notesFidelityMode('', alwaysAddsNewline), 'source');
  assert.deepEqual(
    notesFidelityBody({ original: '', draft: '第一行\r\n\r\n', edited: true, mode: 'source' }, alwaysAddsNewline),
    { ok: true, markdown: '第一行\r\n\r\n' },
  );
});

test('入口判定到保存门控：可保真的原稿走视觉编辑，稳定 draft 才保存，未编辑仍是原文', () => {
  const roundTrip = value => value.replace(/\r\n/g, '\n').replace(/<\/?u>/g, '').replace(/==/g, '').replace(/\n+$/, '');
  const original = '# 标题\n\n正文';
  assert.equal(notesFidelityMode(original, roundTrip), 'visual');

  // 只改标题（正文未编辑）：不采用可能被规范化过的 draft，返回原文
  assert.deepEqual(
    notesFidelityBody({ original, draft: '# 标题\n\n正文', edited: false, mode: 'visual' }, roundTrip),
    { ok: true, markdown: original },
  );

  // 视觉编辑后 draft 可严格往返：保存 draft
  const editedDraft = '# 新标题\n\n正文\n\n新增段落';
  assert.equal(roundTrip(editedDraft), editedDraft);
  assert.deepEqual(
    notesFidelityBody({ original, draft: editedDraft, edited: true, mode: 'visual' }, roundTrip),
    { ok: true, markdown: editedDraft },
  );

  // 视觉编辑器若给 draft 添了尾换行或 CRLF，第二次往返严格比较失败：拒绝
  assert.deepEqual(
    notesFidelityBody({ original, draft: editedDraft + '\n', edited: true, mode: 'visual' }, roundTrip),
    UNSTABLE,
  );
  assert.deepEqual(
    notesFidelityBody({ original, draft: '# 新标题\r\n\r\n正文', edited: true, mode: 'visual' }, roundTrip),
    UNSTABLE,
  );
});

test('入口判定到保存门控：CRLF/尾换行/扩展语法旧稿落入 source，保留原文并可精确文本回退', () => {
  const roundTrip = value => value.replace(/\r\n/g, '\n').replace(/<\/?u>/g, '').replace(/==/g, '').replace(/\n+$/, '');

  const crlfOriginal = '# 标题\r\n\r\n正文。\r\n';
  assert.equal(notesFidelityMode(crlfOriginal, roundTrip), 'source');
  // 标题-only：draft 即使已被引擎归一化，原文仍逐字保留
  assert.deepEqual(
    notesFidelityBody({ original: crlfOriginal, draft: '# 标题\n\n正文。', edited: false, mode: 'source' }, roundTrip),
    { ok: true, markdown: crlfOriginal },
  );
  // 源文编辑：保存精确 draft（含 CRLF 与尾换行），不调用 roundTrip
  const crlfDraft = '# 改过的标题\r\n\r\n正文。\r\n';
  let calls = 0;
  assert.deepEqual(
    notesFidelityBody(
      { original: crlfOriginal, draft: crlfDraft, edited: true, mode: 'source' },
      value => { calls++; return roundTrip(value); },
    ),
    { ok: true, markdown: crlfDraft },
  );
  assert.equal(calls, 0);

  const extendedOriginal = '<u>下划线</u> 和 ==高亮==';
  assert.equal(notesFidelityMode(extendedOriginal, roundTrip), 'source');
  // 只读不改：原文原样返回，扩展语法不丢
  assert.deepEqual(
    notesFidelityBody({ original: extendedOriginal, draft: '下划线 和 高亮', edited: false, mode: 'source' }, roundTrip),
    { ok: true, markdown: extendedOriginal },
  );
  // 用户明确编辑成纯文本：保存精确 draft
  assert.deepEqual(
    notesFidelityBody({ original: extendedOriginal, draft: '下划线 和 高亮', edited: true, mode: 'source' }, roundTrip),
    { ok: true, markdown: '下划线 和 高亮' },
  );
});

test('保存门控：非法选项、非字符串原文/草稿或未知 mode 一律 fail-closed', () => {
  for (const options of [undefined, null, '原文', 42, []]) {
    assert.deepEqual(notesFidelityBody(options, value => value), UNSTABLE, String(options));
  }
  for (const original of [undefined, null, 42, true, {}, [], new String('原文')]) {
    assert.deepEqual(
      notesFidelityBody({ original, draft: '草稿', edited: false, mode: 'source' }, value => value),
      UNSTABLE,
      'unedited ' + Object.prototype.toString.call(original),
    );
    assert.deepEqual(
      notesFidelityBody({ original, draft: '草稿', edited: true, mode: 'source' }, value => value),
      UNSTABLE,
      'edited ' + Object.prototype.toString.call(original),
    );
  }
  for (const draft of [undefined, null, 42, true, {}, [], new String('草稿')]) {
    assert.deepEqual(
      notesFidelityBody({ original: '原文', draft, edited: true, mode: 'source' }, value => value),
      UNSTABLE,
      'source draft',
    );
    assert.deepEqual(
      notesFidelityBody({ original: '原文', draft, edited: true, mode: 'visual' }, value => value),
      UNSTABLE,
      'visual draft',
    );
  }
  assert.deepEqual(notesFidelityBody({ original: '原文', draft: '草稿', edited: true, mode: 'wysiwyg' }, value => value), UNSTABLE);
  assert.deepEqual(notesFidelityBody({ original: '原文', draft: '草稿', edited: true, mode: undefined }, value => value), UNSTABLE);
  assert.deepEqual(notesFidelityBody({ original: '原文', draft: '草稿', edited: true }, value => value), UNSTABLE);
});

test('保存门控：纯同步函数，只调用注入的 roundTrip，不触网也不调用真实笔记 API', () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = (...args) => { fetchCalls.push(args); throw new Error('不得触网'); };
  try {
    const calls = [];
    const roundTrip = value => { calls.push(value); return value; };
    assert.equal(notesFidelityMode('# 标题', roundTrip), 'visual');
    const result = notesFidelityBody({ original: '# 标题', draft: '改稿', edited: true, mode: 'visual' }, roundTrip);
    assert.deepEqual(result, { ok: true, markdown: '改稿' });
    assert.equal(typeof result.then, 'undefined', '返回同步普通对象，不是 Promise');
    assert.deepEqual(calls, ['# 标题', '改稿']);
    assert.deepEqual(fetchCalls, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('拼接兼容：仅末尾一行 ESM export，按构建器规则剥离后可在共享作用域直接使用', async () => {
  const source = await readFile(new URL('../../lib/loop/client/notes-fidelity.js', import.meta.url), 'utf8');
  const exportLines = source.split('\n').filter(line => line.startsWith('export'));
  assert.deepEqual(exportLines, ['export { notesFidelityMode, notesFidelityBody, notesApplySourceEdit };']);
  assert.match(source, /^export\s*\{[^}]*\};\s*$/m);
  const stripped = source.replace(/^export\s*\{[^}]*\};\s*$/m, '/* export stripped for bundle */');
  assert.doesNotMatch(stripped, /^\s*(?:import|export)\b/m);
  const inFactory = new Function("'use strict';\n" + stripped + '\nreturn { notesFidelityMode, notesFidelityBody, notesApplySourceEdit };');
  const api = inFactory();
  assert.equal(typeof api.notesFidelityMode, 'function');
  assert.equal(typeof api.notesFidelityBody, 'function');
  assert.equal(typeof api.notesApplySourceEdit, 'function');
  assert.equal(api.notesFidelityMode('# 标题', value => value), 'visual');
  assert.deepEqual(api.notesFidelityBody({ original: '# 标题', draft: '改稿', edited: true, mode: 'source' }), { ok: true, markdown: '改稿' });
  assert.equal(api.notesApplySourceEdit('甲\r\n乙', '甲\n乙丙'), '甲\r\n乙丙');
});

// ── 原文编辑回写：notesApplySourceEdit(previousRaw, nextTextareaValue) ─────────

test('原文编辑回写：无变化时逐字返回原稿（混合 CRLF/LF、BOM、裸 CR 都不动）', () => {
  const raws = [
    '',
    '普通文本',
    '# 标题\n\n正文。\n',
    '# 标题\r\n\r\n正文。\r\n',
    '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n',
    '一\r二\r\n三\n四',
  ];
  for (const raw of raws) {
    const lfView = raw.replace(/\r\n?/g, '\n');
    assert.equal(notesApplySourceEdit(raw, lfView), raw, JSON.stringify(raw));
    // 即使调用方把原始 raw 原样当作 next 传入（含 CRLF），也按 textarea 的 LF 语义视为无变化
    assert.equal(notesApplySourceEdit(raw, raw), raw, 'raw-as-next ' + JSON.stringify(raw));
  }
});

test('原文编辑回写：末尾编辑保留原始混合 CRLF/LF 与 BOM，未改动区域逐字不变', () => {
  const raw = '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n末尾';
  const view = '\uFEFF# 标题\n\n第一段\n第二段\n末尾';
  assert.equal(notesApplySourceEdit(raw, view + '——补记'), '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n末尾——补记');
  assert.equal(notesApplySourceEdit(raw, view.replace('末尾', '新结尾')), '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n新结尾');
  // 末尾再追加一段：原有 CRLF/LF 均不动；新换行沿用前面最近的行尾（这里是 CRLF）
  assert.equal(notesApplySourceEdit(raw, view + '\n续写'), '\uFEFF# 标题\r\n\r\n第一段\n第二段\r\n末尾\r\n续写');
});

test('原文编辑回写：加一行沿用邻近既有行尾，不改写其它行的混合行尾', () => {
  // 中间插行：前一行行尾是 CRLF → 新行也用 CRLF；其它行保留原来的 LF/CRLF
  const mixed = '甲\r\n乙\n丙\r\n丁';
  assert.equal(
    notesApplySourceEdit(mixed, '甲\n乙\n丙\n新行\n丁'),
    '甲\r\n乙\n丙\r\n新行\r\n丁',
  );
  // 均匀 CRLF：加一行仍为 CRLF
  const crlf = '# 标题\r\n\r\n第一段\r\n第二段\r\n';
  assert.equal(
    notesApplySourceEdit(crlf, '# 标题\n\n第一段\n新插入的一行\n第二段\n'),
    '# 标题\r\n\r\n第一段\r\n新插入的一行\r\n第二段\r\n',
  );
  // 末行没有尾换行，在末尾回车新增一行：沿用前面最近的行尾（这里是 LF）
  const lfTail = '甲\r\n乙\n丙';
  assert.equal(
    notesApplySourceEdit(lfTail, '甲\n乙\n丙\n丁'),
    '甲\r\n乙\n丙\n丁',
  );
  // 文首没有更近的既有行尾 → 用全文第一个既有行尾
  assert.equal(notesApplySourceEdit('甲\r\n乙\n丙', '开场\n甲\n乙\n丙'), '开场\r\n甲\r\n乙\n丙');
  // 原稿完全没有换行 → 默认 LF
  assert.equal(notesApplySourceEdit('甲乙', '开场\n甲乙'), '开场\n甲乙');
});

test('原文编辑回写：删换行只移除改动处的原始行尾，相邻行的混合行尾保持不变', () => {
  const raw = '甲\r\n乙\n丙\r\n丁';
  // 合并乙、丙：中间原来的 LF 被删；甲后 CRLF 与丙后 CRLF 不动
  assert.equal(notesApplySourceEdit(raw, '甲\n乙丙\n丁'), '甲\r\n乙丙\r\n丁');
  // 删掉末尾换行并续写：原 CRLF 被删，前面的 LF 与 CRLF 保留
  const withTail = '甲\r\n乙\n丙\r\n';
  assert.equal(notesApplySourceEdit(withTail, '甲\n乙\n丙续写'), '甲\r\n乙\n丙续写');
  // 删除整行（连同该行行尾）：只影响改动区
  const threeLines = '一\r\n二\n三\r\n四';
  assert.equal(notesApplySourceEdit(threeLines, '一\n三\n四'), '一\r\n三\r\n四');
});

test('原文编辑回写：BOM 按普通字符参与首尾公共段，不被剥离', () => {
  const raw = '\uFEFF# 标题\r\n正文\n';
  // 编辑 BOM 后的标题：前缀含 BOM，原样保留
  assert.equal(notesApplySourceEdit(raw, '\uFEFF# 新标题\n正文\n'), '\uFEFF# 新标题\r\n正文\n');
  // 在 BOM 与标题之间插入一行：BOM 仍保留在最前；新换行沿用右侧既有 CRLF
  assert.equal(notesApplySourceEdit(raw, '\uFEFF先记一笔\n# 标题\n正文\n'), '\uFEFF先记一笔\r\n# 标题\r\n正文\n');
  // 用户明确删除 BOM：只有改动处变化，正文行尾原样
  assert.equal(notesApplySourceEdit(raw, '# 标题\n正文\n'), '# 标题\r\n正文\n');
});

test('原文编辑回写：一次连续替换只覆盖首尾公共段之间的内容，外围行尾保留', () => {
  const raw = '甲\r\n乙\n丙\r\n丁\n戊\r\n';
  // 把「乙\n丙」替换为「乙丙」（删一个换行并合并）→ 外围 CRLF/LF 原样
  assert.equal(notesApplySourceEdit(raw, '甲\n乙丙\n丁\n戊\n'), '甲\r\n乙丙\r\n丁\n戊\r\n');
});

test('原文编辑回写：裸 CR 紧邻 LF 的改动边界不拼成 CRLF 而丢失换行', () => {
  // 删除夹在裸 CR 与 LF 中间的字符：两个换行都要保留
  assert.equal(notesApplySourceEdit(' 字\ra\n', ' 字\n\n'), ' 字\r\r\n');
  assert.equal(notesApplySourceEdit(' 字\ra\n', ' 字\n\n').replace(/\r\n?/g, '\n'), ' 字\n\n');
  // 在裸 CR 与 LF 之间新增两行：换行数不丢失
  assert.equal(notesApplySourceEdit(' 字\ra\n', ' 字\n\n\na\n'), ' 字\r\r\ra\n');
  assert.equal(notesApplySourceEdit(' 字\ra\n', ' 字\n\n\na\n').replace(/\r\n?/g, '\n'), ' 字\n\n\na\n');
  // 混合裸 CR、LF、CRLF 时的插行
  assert.equal(notesApplySourceEdit('字\r字字\n \r', '字\n文\n\n \n'), '字\r文\n\n \r');
});

test('原文编辑回写：连续多次输入每次都基于当前 raw，既有混合行尾始终不被改写', () => {
  let raw = '\uFEFF甲\r\n乙\n丙\r\n';
  let view = raw.replace(/\r\n?/g, '\n');
  assert.equal(view, '\uFEFF甲\n乙\n丙\n');
  // 第一次：在乙后插入「（注）」，只新增字符
  view = view.replace('乙\n', '乙（注）\n');
  raw = notesApplySourceEdit(raw, view);
  assert.equal(raw, '\uFEFF甲\r\n乙（注）\n丙\r\n');
  // 第二次：把丙改成丁，丙所在行的 CRLF 保留
  view = view.replace('丙', '丁');
  raw = notesApplySourceEdit(raw, view);
  assert.equal(raw, '\uFEFF甲\r\n乙（注）\n丁\r\n');
  // 第三次：末尾追加文字（不新增换行）
  view += '戊';
  raw = notesApplySourceEdit(raw, view);
  assert.equal(raw, '\uFEFF甲\r\n乙（注）\n丁\r\n戊');
  // 第四次：末尾回车新增一行：沿用前一行行尾 CRLF，旧行尾（CRLF/LF/CRLF）均不动
  view += '\n己';
  raw = notesApplySourceEdit(raw, view);
  assert.equal(raw, '\uFEFF甲\r\n乙（注）\n丁\r\n戊\r\n己');
  assert.equal(raw.replace(/\r\n?/g, '\n'), view);
});

test('原文编辑回写：空原稿新增、整篇清空与首次换行', () => {
  assert.equal(notesApplySourceEdit('', ''), '');
  assert.equal(notesApplySourceEdit('', '第一行'), '第一行');
  assert.equal(notesApplySourceEdit('', '第一行\n第二行'), '第一行\n第二行');
  assert.equal(notesApplySourceEdit('# 标题\r\n\r\n正文\r\n', ''), '');
  assert.equal(notesApplySourceEdit('只有一行', '只有一行\n'), '只有一行\n');
});

test('原文编辑回写：next 若带 CRLF/裸 CR，按 textarea 的 LF 语义归一后再比较', () => {
  const raw = '甲\r\n乙\n丙';
  assert.equal(notesApplySourceEdit(raw, '甲\r\n乙\n丙'), raw, '带 CRLF 的无变化 next 仍返回完全原稿');
  assert.equal(notesApplySourceEdit(raw, '甲\r\n乙\n丁'), '甲\r\n乙\n丁');
  assert.equal(notesApplySourceEdit(raw, '甲\r乙\n丙'), raw, '带裸 CR 的无变化 next 仍返回完全原稿');
});

test('原文编辑回写：非字符串输入不抛出，fail-closed 保留原稿/返回空串', () => {
  for (const raw of [undefined, null, 42, true, {}, []]) {
    assert.equal(notesApplySourceEdit(raw, '草稿'), '', String(raw));
  }
  assert.equal(notesApplySourceEdit('原稿\r\n', undefined), '原稿\r\n');
  assert.equal(notesApplySourceEdit('原稿\r\n', null), '原稿\r\n');
  assert.equal(notesApplySourceEdit('原稿\r\n', 42), '原稿\r\n');
  assert.equal(notesApplySourceEdit('原稿\r\n', {}), '原稿\r\n');
});
