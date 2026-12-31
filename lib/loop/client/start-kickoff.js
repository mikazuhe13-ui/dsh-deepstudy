/* 建课 kickoff：冷启动时喂给学习模式会话的第一段话。
   ────────────────────────────────────────────────────────────────────────────────
   纯函数，只做三件事：把表单里已经答过的写进去、明说「这些别再问」、把盘问口径钉成
   自适应（两问必答，三事边学边补）。规范在 `preset/skills/learning-system/SKILL.md`
   的「新科目盘问」；这里只做运行时提醒，不复述全部规则。

   两条分支共用同一份骨架：有资料时先读资料、保留原章节与出处；没有资料时按学科常识搭框架，
   查不到就标未核验。行内输入一律压成单行：表单是 `<input>`，但粘贴可能带换行——多出来的
   换行会把自己伪装成新的一行指令，所以先归一化再拼。

   文案跟界面语言走：中文给中文指令，英文界面给英文指令；不传语言时默认中文。 */
const KICKOFF_TEXT = {
  zh: {
    materialsSep: '；',
    materials: (name, materials) => `我想学「${name}」，学习区里有现成的资料可用：${materials}`,
    materialsAsk: '请先读这些资料，按原章节抽取知识点并保留出处（章节号、页码或文件名），再按我的基础重排学习顺序；正文要能追溯到原始资料。',
    scratch: name => `我想学「${name}」，这个学习区里还没有它的课程资料。请从零开始：先按你的学习流程建这门科目（科目目录、subject.yaml、curriculum.yaml 的节点与前置顺序），再把框架讲给我听。`,
    goal: value => `我的学习目标：${value}`,
    base: value => `我目前的基础：${value}`,
    examDate: value => `考试日期：${value}`,
    hours: value => `我每周大约能投入 ${value} 小时`,
    approach: value => `这门课的教学偏好：${value}`,
    answered: labels => `上面这些我已经答过（${labels.join('、')}），别再重复问。`,
    adaptive: '盘问按自适应口径：目的和程度是必答；前置基础、配套项目、实验载体可以边学边补，缺的先按默认值开工，别为了凑满问题来回盘问。',
    planWithMaterials: '先把框架给我看（每节一行：编号、标题、学完能做什么），等我确认后再讲第一节；现在不要出题，也不要一次讲完整门课。',
    plan: '先把框架给我看，等我确认后再讲第一节；现在不要出题，也不要一次讲完整门课。',
    labels: { goal: '学习目标', base: '现有基础', examDate: '考试日期', hours: '每周可用时间' },
  },
  en: {
    materialsSep: '; ',
    materials: (name, materials) => `I want to study "${name}". This study area already has source material: ${materials}`,
    materialsAsk: 'Read that material first: pull the knowledge points out of the original chapters and keep the citations (chapter, page or file name), then reorder the learning sequence for my current level. The lesson text must stay traceable to the source.',
    scratch: name => `I want to study "${name}", and this study area has no course material for it yet. Start from scratch: run your learning flow to scaffold the subject (subject directory, subject.yaml, nodes and prerequisites in curriculum.yaml), then walk me through the outline.`,
    goal: value => `My learning goal: ${value}`,
    base: value => `My current level: ${value}`,
    examDate: value => `Exam date: ${value}`,
    hours: value => `I can study about ${value} hours a week`,
    approach: value => `Teaching preference for this course: ${value}`,
    answered: labels => `I already answered these (${labels.join(', ')}), so don't ask again.`,
    adaptive: 'Ask adaptively: the goal and my current level are required; prior basics, side projects and lab fixtures can be filled in as we go. Start from sensible defaults instead of interviewing me until every field is covered.',
    planWithMaterials: 'Show me the outline first (one line per lesson: number, title, what I can do afterwards). Wait for my confirmation before teaching lesson one; no quizzes yet, and do not cover the whole course in one go.',
    plan: 'Show me the outline first and wait for my confirmation before teaching lesson one; no quizzes yet, and do not cover the whole course in one go.',
    labels: { goal: 'learning goal', base: 'current level', examDate: 'exam date', hours: 'weekly study time' },
  },
};

export function buildStartKickoff(input, lang = 'zh') {
  const text = KICKOFF_TEXT[lang === 'en' ? 'en' : 'zh'];
  const read = key => String(input && input[key] || '').trim().replace(/[\r\n]+/g, ' ');
  // 资料说明允许换行（是 textarea），压成「；」分隔的一行，避免伪装成新指令。
  const readBlock = key => String(input && input[key] || '').trim().split(/[\r\n]+/).map(line => line.trim()).filter(Boolean).join(text.materialsSep);
  const name = read('name');
  const goal = read('goal');
  const base = read('base');
  const examDate = read('examDate');
  const hours = read('hours');
  const materials = readBlock('materials');
  const hasMaterials = String(input && input.source || '') === 'material' && materials !== '';

  const lines = [];
  if (hasMaterials) {
    lines.push(text.materials(name, materials));
    lines.push(text.materialsAsk);
  } else {
    lines.push(text.scratch(name));
  }
  const answered = [];
  if (goal) { lines.push(text.goal(goal)); answered.push(text.labels.goal); }
  if (base) { lines.push(text.base(base)); answered.push(text.labels.base); }
  if (examDate) { lines.push(text.examDate(examDate)); answered.push(text.labels.examDate); }
  if (hours) { lines.push(text.hours(hours)); answered.push(text.labels.hours); }
  const approach = read('approach');
  if (approach) lines.push(text.approach(approach));
  if (answered.length > 0) lines.push(text.answered(answered));
  lines.push(text.adaptive);
  lines.push(hasMaterials ? text.planWithMaterials : text.plan);
  return lines.join('\n');
}

// 学习区画像只在用户明确选择且 DSH 会话启动成功后更新。
export async function startCourseSession(call, input, titlePrefix, area, timezone) {
  const kickoff = buildStartKickoff(input, typeof loopLang === 'function' ? loopLang() : 'zh');
  const data = await call('session', {
    op: 'start', preset: 'learning', mode: 'course-design', subject: input.name,
    titlePrefix, area, kickoff,
  });
  let profileFailed = false;
  if (data?.sessionId && data.started && input.sync && (input.goal || input.examDate)) {
    const patch = { area };
    if (input.goal) patch.goal = input.goal;
    if (input.examDate) patch.examDate = input.examDate;
    if (timezone) patch.timezone = timezone;
    try { await call('profile', patch); } catch { profileFailed = true; }
  }
  return { data, profileFailed };
}
