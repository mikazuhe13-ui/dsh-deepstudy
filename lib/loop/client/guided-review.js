// 只调整尚未回答的同技能专项。到期队列和混练的交错规则由服务端决定。
export function adaptPractice(items, index, result) {
  if (!result || result.retry || index + 2 >= items.length) return items;
  const current = items[index];
  if (current.kind !== 'variant') return items;
  const desired = !result.correct ? 'gentle' :
    result.usedHint || result.confidence !== 'sure' ? 'standard' : 'stretch';
  const match = items.findIndex((item, position) =>
    position > index && item.skillId === current.skillId && item.difficulty === desired);
  if (match <= index + 1) return items;
  const ordered = items.slice();
  ordered.splice(index + 1, 0, ...ordered.splice(match, 1));
  return ordered;
}

export function guidanceStep(result) {
  if (result.retry) return result.correct ? 'corrected' : 'foundation';
  if (!result.correct) return result.confidence === 'sure' ? 'contrast' : 'foundation';
  if (result.usedHint) return 'unaided';
  return result.confidence === 'sure' ? 'transfer' : 'explain';
}

// 题库没写提示时只给思考方法，避免照搬解析或选项。
function reviewHints(item) {
  if (Array.isArray(item.hint) && item.hint.length) return item.hint;
  return [loopT('guide.hint.conditions'), loopT('guide.hint.rule'), loopT('guide.hint.check')];
}

function ReviewGuide({ item, result, selected, onOpenSession, lessonArea }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [session, setSession] = useState(null);
  const pending = useRef(false);
  const step = guidanceStep(result);
  const prerequisites = result.prerequisites || [];
  const weak = prerequisites.filter(node => node.needsReview);
  const suggested = weak.length ? weak : prerequisites;
  const next = reason ? loopT('guide.follow.' + reason) : loopT('guide.step.' + step);
  const ask = async () => {
    if (busy || session || pending.current) return;
    pending.current = true;
    const context = {
      subject: item.subject, node: item.nodeTitle, nodeId: item.nodeId,
      skillId: item.skillId, skill: item.targetSkill,
      question: item.question.slice(0, 1200), myChoice: optionText(item.options[selected]).slice(0, 400),
      correct: result.correct, confidence: result.confidence, usedHint: result.usedHint,
      retry: result.retry, selfAssessment: reason ? loopT('guide.cause.' + reason) : null,
      prerequisiteTopics: suggested.slice(0, 3).map(node => node.title.slice(0, 80)),
    };
    const kickoff = [loopT('guide.coach'), next, JSON.stringify(context)].join('\n');
    const area = lessonArea || loopGetActiveArea();
    setBusy(true);
    setError('');
    try {
      const data = await loopCall('session', {
        op: 'start', preset: 'coach', mode: 'quiz', subject: item.subject, node: item.nodeTitle,
        nodeId: item.nodeId, subjectSlug:item.subjectSlug, area, kickoff, titlePrefix: loopT('guide.coachTitle'),
      });
      deskRememberSession({area,subjectSlug:item.subjectSlug,nodeId:item.nodeId,subject:item.subject,title:item.nodeTitle},data.sessionId);
      setSession(data);
    } catch (problem) { setError(errorText(problem)); }
    finally { pending.current = false; setBusy(false); }
  };
  return h('section', { className: 'loop-guide', 'aria-label': loopT('guide.title') },
    h('strong', null, loopT(result.correct ? 'guide.next' : 'guide.cause')),
    !result.correct ? h('div', { className: 'loop-guide-choices' },
      ['prerequisite', 'concept', 'method', 'execution'].map(key =>
        h('button', { type: 'button', key, className: 'loop-btn loop-btn-sm',
          disabled: busy || Boolean(session), 'aria-pressed': reason === key,
          onClick: () => setReason(reason === key ? '' : key) }, loopT('guide.cause.' + key)))) : null,
    h('p', { role: 'status' }, next),
    !result.correct && suggested.length && (!reason || reason === 'prerequisite')
      ? h('p', { className: 'loop-guide-prereq' },
        loopT(weak.length ? 'guide.weak' : 'guide.related', { topics: suggested.map(node => node.title).slice(0, 3).join(' · ') })) : null,
    session ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm',
      onClick: () => onOpenSession(session.sessionId) }, loopT('course.receipt.openSession'))
      : h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: busy,
        onClick: ask }, loopT(busy ? 'course.tutor.busy' : result.correct ? 'guide.transfer' : 'guide.diagnose')),
    error ? h('p', { role: 'alert' }, error) : null);
}
