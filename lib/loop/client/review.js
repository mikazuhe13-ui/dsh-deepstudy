const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const FLAG_OPTIONS = [
  { value: 'wrong-key', labelKey: 'review.flag.wrongKey.label', hintKey: 'review.flag.wrongKey.hint' },
  { value: 'ambiguous', labelKey: 'review.flag.ambiguous.label', hintKey: 'review.flag.ambiguous.hint' },
  { value: 'out-of-scope', labelKey: 'review.flag.outOfScope.label', hintKey: 'review.flag.outOfScope.hint' },
  { value: 'other', labelKey: 'review.flag.other.label', hintKey: 'review.flag.other.hint' },
];

function optionText(option) {
  if (typeof option === 'string') return option;
  if (option && typeof option === 'object') return String(option.text ?? option.label ?? option.value ?? '');
  return String(option ?? '');
}

function reviewModeCopy(mode, session) {
  if (mode === 'due') return { kicker: loopT('review.mode.due.kicker'), title: loopT('review.mode.due.title'), sub: loopT('review.mode.due.sub') };
  if (mode === 'set') return { kicker: loopT('review.mode.set.kicker'), title: session && session.title ? session.title : loopT('review.mode.set.title'), sub: loopT('review.mode.set.sub') };
  if (mode === 'mixed') return { kicker: loopT('review.mode.mixed.kicker'), title: loopT('review.mode.mixed.title'), sub: loopT('review.mode.mixed.sub') };
  return { kicker: loopT('review.mode.check.kicker'), title: loopT('review.mode.check.title'), sub: loopT('review.mode.check.sub') };
}

function reviewChoiceForKey(key, selected, count) {
  if (/^[1-9]$/.test(key) && Number(key) <= count) return Number(key) - 1;
  if (key === 'ArrowDown' || key === 'ArrowRight') return selected === null ? 0 : (selected + 1) % count;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return selected === null ? count - 1 : (selected + count - 1) % count;
  return null;
}

function ReviewResultBars({ recent }) {
  if (!recent.length) return null;
  return h('span', { className: 'loop-result-tally', style: { maxWidth: '100%', flexWrap: 'wrap', justifyContent: 'center' }, 'aria-label': recent.map(r => r.correct ? loopT('review.result.right') : loopT('review.result.wrong')).join(' ') }, recent.map((r, i) => h('i', { key: i, className: r.correct ? 'ok' : 'miss' })));
}

function ReviewView({ request, onExit, onFinished, onOpenSession, onGoToday }) {
  const mode = request && request.mode || 'due';
  const setId = request && request.setId || '';
  const lesson = request?.lesson;
  const back = loopT(lesson ? 'review.lesson.back' : 'review.backToday');
  const [phase, setPhase] = useState('loading');
  const [session, setSession] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [index, setIndex] = useState(0);
  // 混合复习的「先判断方法」闸门：想好了才展开选项（换题时重置）
  const [methodReady, setMethodReady] = useState(mode !== 'mixed');
  const [selected, setSelected] = useState(null);
  const [confidence, setConfidence] = useState(null);
  // 分层提示：点开一条就记为「用了提示」——仍可判对，但不作为独立完成的证据。
  const [hintsShown, setHintsShown] = useState(0);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(null);
  const [answerError, setAnswerError] = useState(null);

  const [recent, setRecent] = useState([]);
  const stats = {
    answered: recent.length,
    correct: recent.filter(row => row.correct).length,
    independent: recent.filter(row => row.correct && !row.usedHint).length,
    fixed: recent.filter(row => row.fixed).length,
  };
  const [exitAsk, setExitAsk] = useState(false);
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReason, setFlagReason] = useState('');
  const [flagNote, setFlagNote] = useState('');
  const [flagState, setFlagState] = useState('idle');
  const [flagError, setFlagError] = useState('');
  const [flagged, setFlagged] = useState(false);
  const optionRefs = useRef([]);
  const topRef = useRef(null);
  const finishedRef = useRef(false);

  useEffect(() => {
    let stale = false;
    setPhase('loading'); setSession(null); setLoadError(''); setIndex(0); setHintsShown(0); setSelected(null); setConfidence(null); setResult(null); setPending(null); setAnswerError(null); setRecent([]); setExitAsk(false); setFlagOpen(false); setFlagReason(''); setFlagNote(''); setFlagState('idle'); setFlagError(''); setFlagged(false); setMethodReady(mode !== 'mixed'); finishedRef.current = false;
    loopCall('session', { mode, ...(setId ? { setId } : {}), ...lesson }).then(data => {
      if (stale) return;
      setSession(data || {});
      setPhase(data && Array.isArray(data.items) && data.items.length ? 'answering' : 'summary');
    }).catch(error => {
      if (stale) return;
      setLoadError(errorText(error));
      setPhase('load-error');
    });
    return () => { stale = true; };
  }, [mode, setId, lesson, loadAttempt]);

  useEffect(() => {
    if (phase === 'summary' && !finishedRef.current) {
      finishedRef.current = true;
      try { onFinished && onFinished(); } catch { /* refresh is best-effort */ }
    }
  }, [phase, onFinished]);

  useEffect(() => {
    if (!topRef.current || typeof topRef.current.scrollIntoView !== 'function') return;
    try { topRef.current.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* optional */ }
  }, [index, phase]);

  useEffect(() => {
    if (phase === 'summary' || phase === 'loading' || phase === 'load-error') return undefined;
    const guard = event => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [phase]);

  const items = Array.isArray(session && session.items) ? session.items : [];
  const item = items[index] || null;
  const total = items.length;
  const signature = item ? JSON.stringify([item.itemId, item.itemVersion, selected, confidence]) : '';
  const signatureRef = useRef(signature); signatureRef.current = signature;
  const pendingRef = useRef(pending); pendingRef.current = pending;
  const phaseRef = useRef(phase); phaseRef.current = phase;
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const confidenceRef = useRef(confidence); confidenceRef.current = confidence;
  const itemRef = useRef(item); itemRef.current = item;
  const flagOpenRef = useRef(flagOpen); flagOpenRef.current = flagOpen;
  const flaggedRef = useRef(flagged); flaggedRef.current = flagged;

  const scrollTop = useCallback(() => {
    try { topRef.current && topRef.current.scrollIntoView && topRef.current.scrollIntoView({ block: 'start' }); } catch { /* optional */ }
  }, []);

  const advance = useCallback(() => {
    setExitAsk(false);
    setSelected(null); setConfidence(null); setResult(null); setAnswerError(null); setPending(null); setHintsShown(0);
    setFlagOpen(false); setFlagReason(''); setFlagNote(''); setFlagState('idle'); setFlagError(''); setFlagged(false);
    setMethodReady(mode !== 'mixed');
    setIndex(current => {
      const next = current + 1;
      return next >= total ? total : next;
    });
    if (index + 1 >= total) setPhase('summary');
    else setPhase('answering');
    setTimeout(() => { const first = optionRefs.current[0]; if (first && typeof first.focus === 'function') first.focus(); }, 40);
  }, [index, total, mode]);

  // 答错后立即重做：把这一题重新摊开，本场统计与队列位置都不动。
  // 服务端只接受「上一条证据是错、且 10 分钟内」的重做，事件标 retry，不算新证据。
  const retryQuestion = useCallback(() => {
    setSelected(null); setConfidence(null); setResult(null); setAnswerError(null); setPending(null); setHintsShown(0);
    setMethodReady(mode !== 'mixed'); setPhase('answering');
    setTimeout(() => { const first = optionRefs.current[0]; if (first && typeof first.focus === 'function') first.focus(); }, 40);
  }, [mode]);

  const submit = useCallback(async () => {
    const currentItem = itemRef.current;
    const choice = selectedRef.current;
    const sure = confidenceRef.current;
    if (!currentItem || choice === null || !sure || phaseRef.current !== 'answering') return;
    const sig = JSON.stringify([currentItem.itemId, currentItem.itemVersion, choice, sure]);
    let payload;
    if (pendingRef.current && pendingRef.current.signature === sig) payload = pendingRef.current.payload;
    else {
      payload = { operationId: uid(), sessionId: session.sessionId, itemId: currentItem.itemId, itemVersion: currentItem.itemVersion, choice, confidence: sure, usedHint: hintsShown > 0 };
      const nextPending = { signature: sig, payload };
      pendingRef.current = nextPending; setPending(nextPending);
    }
    phaseRef.current = 'submitting';
    setAnswerError(null); setPhase('submitting');
    try {
      const data = await loopCall('answer', lesson ? { ...payload, area: lesson.area } : payload);
      setPending(null); pendingRef.current = null;
      setResult(data); setPhase('feedback');
      // 立即订正只更新原记录的订正状态，避免把一题同时算进分子和分母两次。
      setRecent(list => {
        const row = { id: currentItem.itemId, correct: Boolean(data.correct), usedHint: data.usedHint };
        if (!data.retry) return [...list, row];
        return list.map(entry => entry.id === row.id ? { ...entry, fixed: row.correct } : entry);
      });
      if (mode === 'set') {
        setSession(previous => ({ ...previous, items: adaptPractice(previous.items, index, data) }));
      }
      setTimeout(() => { const el = document.getElementById('loop-feedback-title'); if (el && typeof el.focus === 'function') el.focus(); }, 60);
    } catch (error) {
      setPhase('answering');
      setAnswerError({ message: errorText(error), code: error && error.code || '', status: error && error.status || 0 });
      if (error instanceof LoopClientError && error.status >= 400 && error.status < 500) {
        setPending(null); pendingRef.current = null;
      }
    }
  }, [session, hintsShown, mode, index, lesson]);

  useEffect(() => {
    if (phase !== 'answering' && phase !== 'submitting') return undefined;
    const handler = event => {
      if (!event || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
      const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable);
      if (editable || event.isComposing || exitAsk || !methodReady || flagOpenRef.current || flaggedRef.current) return;
      if (phaseRef.current !== 'answering') return;
      const currentItem = itemRef.current;
      if (!currentItem) return;
      const key = event.key;
      const next = reviewChoiceForKey(key, selectedRef.current, currentItem.options.length);
      if (next !== null) {
        if (pendingRef.current && pendingRef.current.signature !== JSON.stringify([currentItem.itemId, currentItem.itemVersion, next, confidenceRef.current])) return;
        event.preventDefault(); setSelected(next);
        const el = optionRefs.current[next]; if (el && typeof el.focus === 'function') el.focus();
        return;
      }
      if (key === 'Enter' && selectedRef.current !== null && confidenceRef.current && !(target && tag === 'BUTTON')) {
        if (pendingRef.current && pendingRef.current.signature !== signatureRef.current) return;
        event.preventDefault(); submit();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [phase, submit, exitAsk, methodReady]);

  const requestExit = () => {
    if (phase === 'summary' || phase === 'load-error') { onExit(); return; }
    if (phase === 'answering' && selected === null && confidence === null && stats.answered === 0) { onExit(); return; }
    setExitAsk(true);
  };

  const openFlag = () => {
    setFlagOpen(true); setFlagError(''); setFlagState('idle'); setFlagReason(''); setFlagNote('');
  };

  const sendFlag = async () => {
    if (!item || item.kind !== 'variant') return;
    if (!flagReason) { setFlagError(loopT('review.flag.errorPick')); return; }
    const currentPhase = phase;
    if (!flagReasonRef.current) flagReasonRef.current = uid();
    setFlagState('sending'); setFlagError('');
    try {
      await loopCall('flag', { operationId: flagReasonRef.current, itemId: item.itemId, reason: flagReason, note: flagNote.trim(), ...(lesson ? {area: lesson.area} : {}) });
      flagReasonRef.current = null;
      setFlagState('done'); setFlagged(true);
      if (currentPhase === 'feedback') {
        setRecent(list => list.filter(row => row.id !== item.itemId));
      }
    } catch (error) {
      setFlagState('idle'); setFlagError(errorText(error));
      if (error instanceof LoopClientError && error.status >= 400 && error.status < 500) flagReasonRef.current = null;
    }
  };
  const flagReasonRef = useRef(null);

  if (phase === 'loading') return h('div', { className: 'loop-review loop-state-page' }, h(Spinner, { label: loopT('review.loading') }));
  if (phase === 'load-error') return h('div', { className: 'loop-review loop-state-page' },
    h(InlineNotice, { tone: 'error' }, h('strong', null, loopT('review.loadFailed')), h('p', null, loadError)),
    h('div', { className: 'loop-inline-actions' }, h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => setLoadAttempt(n => n + 1) }, loopT('review.retry')), h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onExit }, back)));
  if (phase === 'summary' || !item) {
    const empty = !total;
    const copy = reviewModeCopy(mode, session);
    const rate = stats.answered ? Math.round((stats.correct / stats.answered) * 100) : 0;
    const remaining = Number(session && session.remainingDue) || 0;
    return h('div', { className: 'loop-review loop-review-summary', ref: topRef },
      h('div', { className: 'loop-summary-card' },
        h('div', { className: 'loop-summary-mark' }, h(LoopMark, { size: 50 })),
        h('p', { className: 'loop-kicker' }, empty ? loopT('review.empty.kicker') : loopT('review.done.kicker')),
        h('h1', null, empty ? (mode === 'due' ? loopT('review.empty.due') : loopT('review.empty.other')) : (mode === 'due' ? loopT('review.done.due') : mode === 'check' ? loopT('review.done.check') : mode === 'mixed' ? loopT('guide.mixedDone') : loopT('review.done.set'))),
        h('p', { className: 'loop-summary-lead' }, empty ? (lesson ? loopT('review.lesson.empty') : session?.reason || loopT('review.empty.leadFallback')) : (mode === 'check' ? loopT('review.summary.checkLead') : loopT('review.summary.lead'))),
        empty ? null : h('div', { className: 'loop-summary-stats' },
          h('div', null, h('strong', null, String(stats.answered)), h('span', null, loopT('review.summary.answered'))),
          h('div', null, h('strong', null, String(stats.correct)), h('span', null, loopT('review.summary.correct'))),
          h('div', null, h('strong', null, stats.answered ? rate + '%' : '—'), h('span', null, loopT('review.summary.rate')))),
        empty ? null : h(ReviewResultBars, { recent }),
        stats.answered ? h('p', { className: 'loop-summary-foot' }, loopT('guide.independent', {
          independent: stats.independent, hinted: stats.correct - stats.independent, fixed: stats.fixed,
        })) : null,
        empty ? null : h('p', { className: 'loop-summary-foot' }, mode === 'due' && remaining > 0 ? loopT('review.summary.remaining', { n: remaining }) : loopT('review.summary.calm')),
        h('div', { className: 'loop-summary-actions' },
          lesson || typeof onGoToday !== 'function'
            ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', onClick: onExit }, back, h(Icon, { name: 'arrow', size: 19 }))
            : h(React.Fragment, null,
              h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', onClick: onGoToday }, loopT('review.summary.next'), h(Icon, { name: 'arrow', size: 19 })),
              h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-xl', onClick: onExit }, back)))));
  }
  const copy = reviewModeCopy(mode, session);
  const inFeedback = phase === 'feedback';
  const submitting = phase === 'submitting';
  const locked = submitting || Boolean(pending);
  const progress = total ? Math.round(((index + (inFeedback ? 1 : 0)) / total) * 100) : 0;
  const resultCorrect = inFeedback && result && result.correct;
  const hints = reviewHints(item);
  const verdict = !resultCorrect ? 'guide.wrong' : result.retry ? 'guide.corrected' :
    result.usedHint ? 'guide.hinted' : result.grade === 'hard' ? 'review.grade.hard' : 'review.grade.good';
  const solution = inFeedback ? h(React.Fragment, null,
    h('div', { className: 'loop-feedback-answer' },
      h('p', { className: 'loop-feedback-answer-label' }, h(Icon, { name: 'target', size: 17 }), loopT('review.answerLabel')),
      h('p', { className: 'loop-feedback-answer-text' }, (LETTERS[result.correctChoice] || result.correctChoice + 1) + '. ' + optionText(item.options[result.correctChoice]))),
    h('div', { className: 'loop-feedback-explain' },
      h('p', { className: 'loop-feedback-answer-label' }, loopT('review.why')),
      h('div', { className: 'loop-feedback-explanation' }, result.explanation || loopT('review.noExplanation'))),
    result.errorHint ? h('p', null, result.errorHint) : null,
    result.rationale ? h('div', { className: 'loop-feedback-rationale' },
      h('span', null, loopT('review.rationale')), h('p', null, result.rationale)) : null) : null;
  return h('div', { className: 'loop-review', ref: topRef },
    h('header', { className: 'loop-review-top' },
      h('button', { type: 'button', className: 'loop-review-exit', onClick: requestExit, 'aria-label': lesson ? back : loopT('review.exitAria') }, h(Icon, { name: 'back', size: 19 }), lesson ? back : loopT('review.exit')),
      h('div', { className: 'loop-review-progress-wrap' },
        h('div', { className: 'loop-review-progress-label' }, h('span', null, lesson ? loopT('review.lesson.title') : copy.kicker), h('span', null, loopT('review.progress', { index: Math.min(index + 1, total), total }))),
        h('div', { className: 'loop-progress loop-progress-tall', role: 'progressbar', 'aria-label': loopT('review.progressAria'), 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(index + (inFeedback ? 1 : 0)) }, h('span', { style: { width: progress + '%' } }))),
      h('div', { className: 'loop-review-tally' }, h(ReviewResultBars, { recent: recent.slice(-8) }), h('span', null, loopT('review.answeredCount', { n: stats.answered })))),
    h('div', { className: 'loop-review-stage' },
      h('article', { className: 'loop-question-card' + (inFeedback ? ' is-feedback' : '') },
        h('div', { className: 'loop-question-meta' },
          h('div', { className: 'loop-question-pills' },
            h(Pill, { tone: item.kind === 'variant' ? 'amber' : 'jade' }, item.kind === 'variant' ? (item.sourceLabel || loopT('review.kind.variant')) : loopT('review.kind.original')),
            item.kind === 'variant' && item.difficulty ? h(Pill, { tone: 'quiet' }, loopT('guide.level.' + item.difficulty)) : null,
            item.kind === 'variant' && item.angleLabel ? h(Pill, { tone: 'quiet' }, item.angleLabel) : null,
            h('span', { className: 'loop-question-skill' }, item.skillLabel || [item.subject, item.nodeTitle, item.targetSkill].filter(Boolean).join(' › '))),
          item.kind === 'variant' && !inFeedback ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-flag-open', disabled: locked, onClick: openFlag }, h(Icon, { name: 'flag', size: 16 }), loopT('review.flagOpen')) : null),
        h('button', {
          type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
          onClick: () => void loopSaveFavorite({ kind: 'question', source: item.itemId, version: item.itemVersion, ...(lesson ? {area: lesson.area} : {}) }),
        }, loopT('review.favorite')),
        h('h1', { className: 'loop-question-text', id: 'loop-question-title' }, item.question),
        !inFeedback ? h(React.Fragment, null,
          // 混合复习：先让学生判断方法，再展开选项——「先判断、后计算」
          mode === 'mixed' && !methodReady
            ? h('div', { className: 'loop-method-gate' },
              h('p', { className: 'loop-method-gate-q' }, loopT('review.method.title')),
              h('p', { className: 'loop-method-gate-note' }, loopT('review.method.note', { skill: item.skillLabel || item.targetSkill || loopT('review.method.skillFallback') })),
              h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', autoFocus: true, onClick: () => setMethodReady(true) }, loopT('review.method.ready'), h(Icon, { name: 'arrow', size: 18 })))
            : h(React.Fragment, null,
          h('p', { className: 'loop-question-instruction', id: 'loop-options-label' }, item.card ? h('span', { className: 'loop-card-tag' }, loopT('review.card')) : null, loopT('review.instruction'), h('span', { className: 'loop-kbd-hint' }, h('kbd', null, '1'), '–', h('kbd', null, String(Math.min(9, item.options.length))), loopT('review.instruction.keySuffix'))),
          hints.length
            ? h('div', { className: 'loop-hint' },
              hintsShown === 0
                ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: locked || submitting, onClick: () => setHintsShown(1) }, loopT('review.hint.open'))
                : h(React.Fragment, null,
                  h('ol', { className: 'loop-hint-list' }, hints.slice(0, hintsShown).map((hint, index) => h('li', { key: index }, hint))),
                  hintsShown < hints.length
                    ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: locked || submitting, onClick: () => setHintsShown(count => count + 1) }, loopT('review.hint.more', { n: hintsShown + 1 }))
                    : null,
                  h('p', { className: 'loop-hint-note' }, loopT('review.hint.note'))))
            : null,
          h('div', { className: 'loop-options', role: 'radiogroup', 'aria-labelledby': 'loop-options-label loop-question-title', 'aria-busy': submitting ? 'true' : 'false' },
            item.options.map((opt, i) => h('button', {
              key: i, ref: el => { optionRefs.current[i] = el; }, type: 'button', role: 'radio', 'aria-checked': selected === i, tabIndex: selected === i || (selected === null && i === 0) ? 0 : -1,
              className: 'loop-option' + (selected === i ? ' is-selected' : ''), disabled: locked || submitting,
              onClick: () => setSelected(i), onKeyDown: event => {
                if (event.key === ' ' || event.key === 'Spacebar') { event.preventDefault(); if (!locked) setSelected(i); }
              },
            }, h('span', { className: 'loop-option-letter', 'aria-hidden': 'true' }, LETTERS[i] || String(i + 1)), h('span', { className: 'loop-option-text' }, optionText(opt)), h('span', { className: 'loop-option-mark', 'aria-hidden': 'true' }, selected === i ? h(Icon, { name: 'check', size: 18 }) : null)))),
          h('div', { className: 'loop-confidence', role: 'group', 'aria-labelledby': 'loop-confidence-label' },
            h('div', { className: 'loop-confidence-head' }, h('span', { id: 'loop-confidence-label', className: 'loop-confidence-label' }, loopT('review.conf.question')), h('span', { className: 'loop-confidence-note' }, loopT('review.conf.note'))),
            h('div', { className: 'loop-confidence-options' },
              [{ value: 'sure', label: loopT('review.conf.sure.label'), hint: loopT('review.conf.sure.hint'), icon: 'check' }, { value: 'unsure', label: loopT('review.conf.unsure.label'), hint: loopT('review.conf.unsure.hint'), icon: 'target' }].map(c => h('button', { key: c.value, type: 'button', className: 'loop-confidence-btn' + (confidence === c.value ? ' is-selected' : ''), 'aria-pressed': confidence === c.value, disabled: locked || submitting, onClick: () => setConfidence(c.value) }, h(Icon, { name: c.icon, size: 19 }), h('span', null, h('strong', null, c.label), h('small', null, c.hint)))))),
          answerError ? h('div', { className: 'loop-answer-error', role: 'alert' }, h(Icon, { name: 'alert', size: 19 }), h('div', null, h('strong', null, answerError.status >= 500 || answerError.status === 0 ? loopT('review.error.confirmTitle') : loopT('review.error.notRecorded')), h('p', null, answerError.message), answerError.status >= 500 || answerError.status === 0 ? h('p', { className: 'loop-answer-error-help' }, loopT('review.error.help')) : null)) : null,
          h('div', { className: 'loop-question-actions' },
            h('p', { className: 'loop-question-keyhint' }, confidence && selected !== null ? h(React.Fragment, null, loopT('review.answer.keyBefore'), h('kbd', null, 'Enter'), loopT('review.answer.keyAfter')) : loopT('review.answer.keyhintIdle')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', disabled: selected === null || !confidence || submitting, onClick: submit }, submitting ? h(React.Fragment, null, h('span', { className: 'loop-spinner loop-spinner-small', 'aria-hidden': 'true' }), loopT('review.answer.submitting')) : (pending ? loopT('review.answer.retry') : loopT('review.answer.submit')), !submitting ? h(Icon, { name: 'arrow', size: 19 }) : null))))
        : h('div', { className: 'loop-feedback', 'aria-live': 'polite' },
          h('div', { className: 'loop-feedback-verdict ' + (resultCorrect ? 'is-correct' : 'is-wrong') },
            h('div', { className: 'loop-feedback-icon' }, h(Icon, { name: resultCorrect ? 'check' : 'refresh', size: 26 })),
            h('div', null, h('p', { className: 'loop-kicker' }, resultCorrect ? loopT('review.kicker.correct') : loopT('review.kicker.wrong')),
              h('h2', { id: 'loop-feedback-title', tabIndex: -1 }, loopT(verdict)),
              h('p', null, loopT('guide.chosen', { letter: LETTERS[selected] || selected + 1, text: optionText(item.options[selected]) })))),
          !resultCorrect ? h('details', { className: 'loop-solution', key: item.itemId },
            h('summary', null, loopT('guide.reveal')), solution) : solution,
          h(ReviewGuide, { key: item.itemId, item, selected, result, onOpenSession, lessonArea: lesson?.area }),
          h('div', { className: 'loop-feedback-schedule' },
            h(Icon, { name: 'clock', size: 19 }),
            h('div', null, h('span', null, loopT('review.nextReview')), h('strong', null, dateTimeText(result.dueAt)), h('small', null, result.gradeLabel ? loopT('review.gradeLabel', { label: result.gradeLabel }) : ''))),
          result.retry ? h('p', { className: 'loop-feedback-retry-note' }, h(Icon, { name: 'refresh', size: 16 }), loopT('review.retry.note')) : null,
          flagged ? h('div', { className: 'loop-flag-done', role: 'status' }, h(Icon, { name: 'check', size: 18 }), loopT('review.flaggedDone')) : null,
          h('div', { className: 'loop-feedback-actions' },
            item.kind === 'variant' && !flagged ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-flag-open', onClick: openFlag }, h(Icon, { name: 'flag', size: 17 }), loopT('review.flagOpenShort')) : null,
            !resultCorrect && result.canRetry ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-xl', onClick: retryQuestion }, loopT('review.retry'), h(Icon, { name: 'refresh', size: 18 })) : null,
            h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', onClick: () => advance() }, index + 1 >= total ? (mode === 'due' ? loopT('review.finish.due') : mode === 'mixed' ? loopT('review.finish.mixed') : mode === 'check' ? loopT('review.finish.check') : loopT('review.finish.set')) : loopT('review.next'), h(Icon, { name: 'arrow', size: 19 })))))),
    flagOpen ? h('div', { className: 'loop-flag-overlay', role: 'presentation' },
      h('section', { className: 'loop-flag-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-flag-title' },
        h('div', { className: 'loop-flag-head' }, h('div', null, h('p', { className: 'loop-kicker' }, loopT('review.flag.kicker')), h('h2', { id: 'loop-flag-title' }, flagState === 'done' ? loopT('review.flag.titleDone') : loopT('review.flag.title'))), h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('review.flag.closeAria'), disabled: flagState === 'sending', onClick: () => { if (flagState !== 'done') { setFlagOpen(false); flagReasonRef.current = null; } } }, h(Icon, { name: 'close', size: 20 }))),
        flagState === 'done'
          ? h('div', { className: 'loop-flag-success' }, h(Icon, { name: 'check', size: 24 }), h('p', null, loopT('review.flag.success')), h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: () => advance() }, index + 1 >= total ? loopT('review.flag.finish') : loopT('review.flag.continue')))
          : h(React.Fragment, null,
            h('p', { className: 'loop-flag-lead' }, loopT('review.flag.lead')),
            h('div', { className: 'loop-flag-reasons', role: 'radiogroup', 'aria-label': loopT('review.flag.reasonsAria') }, FLAG_OPTIONS.map(opt => h('button', { key: opt.value, type: 'button', role: 'radio', 'aria-checked': flagReason === opt.value, className: 'loop-flag-reason' + (flagReason === opt.value ? ' is-selected' : ''), disabled: flagState === 'sending', onClick: () => setFlagReason(opt.value) }, h('span', { className: 'loop-flag-radio', 'aria-hidden': 'true' }), h('span', null, h('strong', null, loopT(opt.labelKey)), h('small', null, loopT(opt.hintKey)))))),
            h('label', { className: 'loop-flag-note-label', htmlFor: 'loop-flag-note' }, loopT('review.flag.noteLabel')),
            h('textarea', { id: 'loop-flag-note', className: 'loop-flag-note', rows: 3, maxLength: 300, value: flagNote, disabled: flagState === 'sending', placeholder: loopT('review.flag.notePlaceholder'), onChange: e => setFlagNote(e.target.value) }),
            h('div', { className: 'loop-flag-count' }, `${flagNote.length} / 300`),
            flagError ? h('p', { className: 'loop-flag-error', role: 'alert' }, flagError) : null,
            h('div', { className: 'loop-flag-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: flagState === 'sending', onClick: () => { setFlagOpen(false); flagReasonRef.current = null; setFlagError(''); } }, loopT('review.flag.cancel')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-danger', disabled: flagState === 'sending' || !flagReason, onClick: sendFlag }, flagState === 'sending' ? loopT('review.flag.sending') : loopT('review.flag.submit')))))) : null,
    exitAsk ? h('div', { className: 'loop-flag-overlay', role: 'presentation' },
      h('section', { className: 'loop-flag-panel loop-exit-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-exit-title' },
        h('div', { className: 'loop-flag-head' }, h('div', null, h('p', { className: 'loop-kicker' }, loopT('review.exit.kicker')), h('h2', { id: 'loop-exit-title' }, selected !== null && !inFeedback ? loopT('review.exit.titlePending') : loopT('review.exit.title'))), h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('review.exit.closeAria'), onClick: () => setExitAsk(false) }, h(Icon, { name: 'close', size: 20 }))),
        h('p', { className: 'loop-flag-lead' }, selected !== null && !inFeedback ? loopT('review.exit.leadPending') : loopT('review.exit.lead')),
        h('p', { className: 'loop-exit-progress' }, loopT('review.exit.progress', { n: stats.answered, sub: stats.correct ? loopT('review.exit.correctPart', { n: stats.correct }) : '' })),
        h('div', { className: 'loop-flag-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => setExitAsk(false) }, inFeedback ? loopT('review.exit.keepLooking') : loopT('review.exit.stay')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-ghost-danger', onClick: onExit }, loopT('review.exit.confirm'))))) : null);
}
