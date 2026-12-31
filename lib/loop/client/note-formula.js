/* Both note editors share this local draft. Only the owner may change the document. */
if (typeof LOOP_ZH !== 'undefined') {
  Object.assign(LOOP_ZH, {
    'note.formula': '公式', 'note.formula.mode': '排列方式',
    'note.formula.inline': '行内', 'note.formula.block': '独立',
    'note.formula.templates': '常用模板', 'note.formula.frac': '分式', 'note.formula.sqrt': '平方根',
    'note.formula.sup': '上标', 'note.formula.sub': '下标', 'note.formula.sum': '求和', 'note.formula.int': '积分',
    'note.formula.input': 'LaTeX 公式', 'note.formula.preview': '预览',
    'note.formula.placeholder': '输入 LaTeX，例如 x^2 + y^2',
    'note.formula.insert': '插入', 'note.formula.update': '应用',
    'note.formula.length': '公式过长，请缩短至 2048 个字符以内。',
    'note.formula.lines': '多行公式请切换到「独立」。',
    'note.formula.blankLine': '公式内不能有空白行，请删除空行或分成两个公式。',
    'note.formula.table': '表格中只能使用单行公式。',
    'note.formula.dollars': '只需输入公式内容，不要加 $ 或 $$。',
    'note.formula.invalid': '无法预览，请检查 LaTeX 命令和括号。',
    'note.formula.failed': '未能应用公式。请复制内容后重新定位插入位置。',
  });
  Object.assign(LOOP_EN, {
    'note.formula': 'Formula', 'note.formula.mode': 'Placement',
    'note.formula.inline': 'Inline', 'note.formula.block': 'Block',
    'note.formula.templates': 'Common templates', 'note.formula.frac': 'Fraction', 'note.formula.sqrt': 'Square root',
    'note.formula.sup': 'Superscript', 'note.formula.sub': 'Subscript', 'note.formula.sum': 'Sum', 'note.formula.int': 'Integral',
    'note.formula.input': 'LaTeX formula', 'note.formula.preview': 'Preview',
    'note.formula.placeholder': 'Enter LaTeX, e.g. x^2 + y^2',
    'note.formula.insert': 'Insert', 'note.formula.update': 'Apply',
    'note.formula.length': 'Shorten the formula to at most 2048 characters.',
    'note.formula.lines': 'Choose Block for a multiline formula.',
    'note.formula.blankLine': 'Remove blank lines or split this into two formulas.',
    'note.formula.table': 'Table cells only support single-line formulas.',
    'note.formula.dollars': 'Enter only the formula, without $ or $$.',
    'note.formula.invalid': 'Preview unavailable. Check your LaTeX commands and braces.',
    'note.formula.failed': 'Could not apply the formula. Copy it and select the insertion point again.',
  });
}

function noteFormulaProblem(tex, display) {
  if (tex.length > 2048) return 'note.formula.length';
  if (/\n[ \t]*\r?\n/.test(tex)) return 'note.formula.blankLine';
  if (!display && /[\r\n]/.test(tex)) return 'note.formula.lines';
  if (/(?:^|[^\\])(?:\\\\)*\$/.test(tex)) return 'note.formula.dollars';
  return '';
}

function noteRenderFormula(tex, display, element) {
  if (!element) return false;
  if (typeof tex === 'string' && !noteFormulaProblem(tex, display) && tex.trim()) {
    try {
      lessonKatex().render(tex, element, { displayMode: Boolean(display), output: 'mathml', trust: false,
        throwOnError: true, maxExpand: 200, maxSize: 8, strict: 'error' });
      return true;
    } catch { /* Keep malformed or unsupported input editable as plain text. */ }
  }
  element.textContent = tex ?? '';
  return false;
}

const NOTE_FORMULA_TEMPLATES = { frac: 'a⁄b', sqrt: '√x', sup: 'x²', sub: 'xᵢ', sum: '∑', int: '∫' };

// Split a template around its first editable field so no sentinel can collide
// with a selection, even when it includes another formula or a dollar escape.
function noteFormulaTemplate(tex, start, end, name) {
  const selected = tex.slice(start, end);
  const left = tex.slice(0, start);
  const wrap = (prefix, field, suffix) => {
    const from = left.length + prefix.length;
    return { tex: left + prefix + field + suffix + tex.slice(end), from, to: from + field.length };
  };
  switch (name) {
    case 'frac': return selected ? wrap(`\\frac{${selected}}{`, 'b', '}') : wrap('\\frac{', 'a', '}{b}');
    case 'sqrt': return selected ? wrap(`\\sqrt{${selected}}`, '', '') : wrap('\\sqrt{', 'x', '}');
    case 'sum': return wrap('\\sum_{i=1}^{', 'n', '} ' + (selected || 'x_i'));
    case 'int': return wrap('\\int_{', 'a', '}^{b} ' + (selected || 'f(x)') + '\\,dx');
    case 'sup':
    case 'sub': {
      const base = selected ? `{${selected}}` : /[\p{L}\p{N})\]}]$/u.test(left) ? '' : 'x';
      return name === 'sup' ? wrap(base + '^{', '2', '}') : wrap(base + '_{', 'i', '}');
    }
  }
}

function NoteFormulaPanel({ initial, onApply, onCancel, onDirty }) {
  const [tex, setTex] = useState(initial.tex || '');
  const [display, setDisplay] = useState(Boolean(initial.display));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const input = useRef(null);
  const preview = useRef(null);
  const selection = useRef(null);
  const errorId = React.useId();
  const empty = !tex.trim();
  const changed = tex !== initial.tex || display !== !!initial.display;
  useEffect(() => {
    if (!changed || !onDirty) return;
    onDirty(true);
    return () => onDirty(false);
  }, [changed, onDirty]);

  React.useLayoutEffect(() => {
    if (selection.current) {
      const { from, to } = selection.current;
      input.current.focus();
      input.current.setSelectionRange(from, to);
      selection.current = null;
    }
    const ok = noteRenderFormula(tex, display, preview.current);
    if (initial.inlineOnly && /[\r\n]/.test(tex)) setError('note.formula.table');
    else setError(ok || !tex.trim() ? '' : noteFormulaProblem(tex, display) || 'note.formula.invalid');
  }, [tex, display, initial.inlineOnly]);

  const insert = name => {
    const field = input.current;
    const next = noteFormulaTemplate(tex, field.selectionStart, field.selectionEnd, name);
    selection.current = next;
    setNotice('');
    setTex(next.tex);
  };
  const apply = () => {
    if (empty || error) { input.current.focus(); return; }
    try { if (onApply({ ...initial, tex, display })) return; }
    catch { /* A stale selection must not discard the user's draft. */ }
    setNotice('note.formula.failed');
    input.current.focus();
  };
  const onKeyDown = event => {
    if (event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); onCancel();
    } else if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      setNotice('note.toolbar.panelPending');
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) apply();
    }
  };

  return h('section', { className: 'loop-note-formula-panel', 'aria-label': loopT('note.formula'), onKeyDown },
    h('div', { className: 'loop-nf-head' },
      h('strong', null, h('span', { 'aria-hidden': true }, 'π'), loopT('note.formula')),
      h('div', { className: 'loop-nf-modes', role: 'group', 'aria-label': loopT('note.formula.mode') },
        [false, true].map(block => h('button', { type: 'button', key: String(block), 'data-display': String(block),
          disabled: block && initial.inlineOnly && !initial.display,
          title: block && initial.inlineOnly ? loopT('note.formula.table') : undefined,
          'aria-pressed': block === display, onClick: () => { setNotice(''); setDisplay(block); } },
        loopT(block ? 'note.formula.block' : 'note.formula.inline'))))),
    h('div', { className: 'loop-nf-templates', role: 'group', 'aria-label': loopT('note.formula.templates') },
      Object.entries(NOTE_FORMULA_TEMPLATES).map(([name, glyph]) => h('button', {
        type: 'button', key: name, 'data-template': name, title: loopT('note.formula.' + name),
        'aria-label': loopT('note.formula.' + name), onClick: () => insert(name),
      }, glyph))),
    h('div', { className: 'loop-nf-edit' },
      h('textarea', { ref: input, autoFocus: true, dir: 'ltr', className: 'loop-note-formula-input', rows: 2,
        spellCheck: false, autoCorrect: 'off', autoCapitalize: 'off', value: tex,
        'aria-label': loopT('note.formula.input'), placeholder: loopT('note.formula.placeholder'),
        'aria-invalid': Boolean(error), 'aria-describedby': error || notice ? errorId : undefined,
        onChange: event => { setNotice(''); setTex(event.target.value); } }),
      h('div', { className: 'loop-note-formula-preview', role: 'region', 'aria-label': loopT('note.formula.preview'),
        dir: 'ltr', tabIndex: 0, 'data-empty': empty, 'data-invalid': Boolean(error), ref: preview })),
    error || notice ? h('div', { className: 'loop-nf-error', id: errorId, role: 'alert' }, loopT(error || notice)) : null,
    h('div', { className: 'loop-nf-actions' },
      h('kbd', { 'aria-hidden': true }, 'Ctrl ↵'),
      h('button', { className: 'loop-note-formula-cancel', type: 'button', onClick: () => onCancel(), 'aria-keyshortcuts': 'Escape' }, loopT('note.cancel')),
      h('button', { className: 'loop-note-formula-apply', type: 'button', disabled: empty || !!error,
        'aria-keyshortcuts': 'Control+Enter Meta+Enter', onClick: apply }, loopT(initial.raw ? 'note.formula.update' : 'note.formula.insert'))));
}
