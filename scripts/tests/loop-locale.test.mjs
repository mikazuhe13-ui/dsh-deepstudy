/* DeepStudy · 跟随宿主全局语言（`locale-strings.js` × `runtime.js` × `app.js`）
   ────────────────────────────────────────────────────────────────────────────────
   字典是纯数据，这里直接导入断言键对齐；接线部分按源码契约钉住：
   注册 locale 命名空间、订阅变更、外壳文案全部走 loopT（不再硬编码中文）。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { LOOP_EN, LOOP_ZH, LOOP_LOCALE_NS } from '../../lib/loop/client/locale-strings.js';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const runtime = read('../../lib/loop/client/runtime.js');
const app = read('../../lib/loop/client/app.js');

test('命名空间独立于阅读端', () => {
  assert.equal(LOOP_LOCALE_NS, '@local/deepstudy/loop');
});

test('中英字典键一一对应，英文不留空值', () => {
  assert.deepEqual(Object.keys(LOOP_EN).sort(), Object.keys(LOOP_ZH).sort());
  for (const [key, value] of Object.entries(LOOP_EN)) {
    assert.equal(typeof value, 'string', `${key} 应是字符串`);
    assert.ok(value.trim().length > 0, `${key} 的英文不能为空`);
  }
});

test('八个页签都有自己的键', () => {
  for (const id of ['panorama', 'calendar', 'knowledge', 'favorites', 'today', 'courses', 'notes', 'practice']) {
    assert.ok(LOOP_ZH['tab.' + id], `缺中文页签 ${id}`);
    assert.ok(LOOP_EN['tab.' + id], `缺英文页签 ${id}`);
  }
});

test('导航不超过 8 项，课程在练习前、笔记紧跟日历', () => {
  const block = /const LOOP_VIEWS = \[([\s\S]*?)\];/.exec(read('../../lib/loop/client/app.js'));
  assert.ok(block, '应能从 app.js 读到 LOOP_VIEWS');
  const ids = [...block[1].matchAll(/id: '([a-z-]+)'/g)].map(m => m[1]);
  assert.deepEqual(ids, ['panorama', 'today', 'courses', 'practice', 'calendar', 'notes', 'knowledge', 'favorites']);
  assert.ok(ids.length <= 8, '导航项不能超过 8 个');
});

test('注册、绑定与订阅都接到宿主的 locale 服务', () => {
  assert.match(runtime, /locale\.register\(LOOP_LOCALE_NS, \{ zh: LOOP_ZH, en: LOOP_EN \}\)/);
  assert.match(runtime, /loopLocale\.t = locale\.bind\(LOOP_LOCALE_NS\)/);
  assert.match(runtime, /locale\.subscribe\(notifyLoopLocale\)/);
  assert.match(runtime, /function useLoopLocaleRevision\(\)/);
});

test('没有 locale 服务时回退中文，不显示 key', () => {
  assert.match(runtime, /const text = LOOP_ZH\[key\] \|\| key;/);
});

test('入口注册字典，根组件订阅变更', () => {
  assert.match(app, /registerLoopLocale\(ctx\)/);
  assert.match(app, /useLoopLocaleRevision\(\)/);
});

test('外壳文案全部走 loopT：页签、学习区、刷新、设置', () => {
  assert.match(app, /loopT\('tab\.' \+ item\.id\)/);
  assert.match(app, /loopT\('area\.label'\)/);
  assert.match(app, /loopT\('refresh\.title'\)/);
  assert.match(app, /loopT\('settings\.title'\)/);
  assert.match(app, /loopT\('settings\.heading'\)/);
  assert.doesNotMatch(app, /'aria-label': '刷新当前页'/);
  assert.doesNotMatch(app, /h\('span', \{ className: 'loop-area-picker-label' \}, '学习区'\)/);
});

test('今日页用到的每个键中英都有，页面不再硬编码主文案', () => {
  assertDictionaryCovers('today.js');
  const today = read('../../lib/loop/client/today.js');
  assert.match(today, /loopT\('today\.review\.title'\)/);
  assert.match(today, /loopT\('today\.profile\.title'\)/);
  assert.match(today, /loopT\(expanded \? 'today\.skill\.collapse' : 'today\.skill\.expand'/) ;
  assert.doesNotMatch(today, /'今日回访'/);
  assert.doesNotMatch(today, /'开始今日回访'/);
});

test('全景页用到的每个键中英都有，页面不再硬编码主文案', () => {
  assertDictionaryCovers('panorama.js');
  const pano = read('../../lib/loop/client/panorama.js');
  assert.match(pano, /loopT\('pano\.hero\.kicker'\)/);
  assert.match(pano, /loopT\('pano\.rhythm\.title'\)/);
  assert.match(pano, /loopT\('pano\.map\.title'\)/);
  assert.doesNotMatch(pano, /'学习罗盘'/);
  assert.doesNotMatch(pano, /'学到哪，还记得吗？'/);
});

test('课程页用到的每个键中英都有，页面不再硬编码主文案', () => {
  assertDictionaryCovers('courses.js');
  const courses = read('../../lib/loop/client/courses.js');
  assert.match(courses, /loopT\('course\.unit\.text'\)/);
  assert.match(courses, /loopT\('course\.recall\.title'\)/);
  assert.match(courses, /loopT\('course\.page\.emptyTitle'\)/);
  assert.match(courses, /loopT\('course\.start\.title'\)/);
  assert.doesNotMatch(courses, /'书架还是空的。'/);
  assert.doesNotMatch(courses, /'合上这一节之前'/);
  assert.doesNotMatch(courses, /'先说说你想学什么。'/);
});

test('课程页：状态词、题目层级、列表分隔与时间文案都走字典，配色仍按原始数据值', () => {
  const courses = read('../../lib/loop/client/courses.js');
  // 状态词只在显示时翻译；tone/进度/排序继续读原始标记。
  assert.match(courses, /function courseStatusLabel\(/);
  assert.match(courses, /h\(Pill, \{ tone: statusTone\(status\) \}, courseStatusLabel\(status\)\)/);
  assert.match(courses, /h\(Pill, \{ tone: statusTone\(courseStatus\(node\)\) \}, courseStatusLabel\(courseStatus\(node\)\)\)/, '课程状态在阅读页标题处翻译，不再冒充独立作答证据');
  assert.match(courses, /loopT\('course\.unit\.rightOnly'/, '没有提示记录时也要给出本地化说明');
  assert.match(courses, /courseStatusLabel\(status\)\}`/);
  assert.match(courses, /\$\{plainValue\(item\.title\) \|\| loopT\('pano\.node\.untitled'\)\} · \$\{courseStatusLabel\(status\)\}/);
  assert.doesNotMatch(courses, /, status\)/, '状态胶囊不应直接显示原始数据值');
  assert.match(courses, /if \(\/已学完\|已掌握\|完成\/\.test\(status\)\) return 'jade'/, '配色仍按原始状态值判断');
  // 随堂题层级与前置清单分隔符。
  assert.match(courses, /function quizLevelLabel\(/);
  assert.match(courses, /quizLevelLabel\(quiz\.level\)/);
  assert.match(courses, /join\(loopT\('common\.listSep'\)\)/);
  assert.doesNotMatch(courses, /quiz\.level \? h\('em', null, quiz\.level\)/);
  // 时间文案（复述面板用它显示上次/下次）。
  const runtime = read('../../lib/loop/client/runtime.js');
  for (const key of ['time.today', 'time.tomorrow', 'time.dateTime', 'time.justNow', 'time.minutesAgo', 'time.hoursAgo', 'time.daysAgo', 'time.date', 'time.later']) {
    assert.match(runtime, new RegExp(`loopT\\('${key.replace('.', '\\.')}'`), `runtime.js 应使用 ${key}`);
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  assert.doesNotMatch(runtime, /'分钟前'|'小时前'|'天前'|'今天 ' \+/, '时间文案不应再硬编码中文');
  for (const key of ['common.listSep', 'course.quiz.level1', 'course.quiz.level2']) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
});

test('笔记页用到的每个键中英都有，页面不再硬编码主文案', () => {
  assertDictionaryCovers('notes.js');
  const notes = read('../../lib/loop/client/notes.js');
  assert.match(notes, /loopT\('note\.toolbar\.aria'\)/);
  assert.match(notes, /loopT\('note\.visualMode'\)/);
  assert.match(notes, /loopT\('note\.save'\)/);
  assert.match(notes, /loopT\('note\.delete\.confirm'\)/);
  assert.match(notes, /loopT\('note\.connector\.planned'\)/);
  assert.doesNotMatch(notes, /'写一张新笔记'/);
  assert.doesNotMatch(notes, /'保存笔记'/);
  assert.doesNotMatch(notes, /'移到废纸篓'/);
  assert.doesNotMatch(notes, /'接入笔记软件'/);
  const runtime = read('../../lib/loop/client/runtime.js');
  assert.match(runtime, /loopT\('note\.error\.network'\)/);
  assert.match(runtime, /loopT\('common\.errorFallback'\)/);
  assert.match(runtime, /loopT\('common\.requestFailed', \{ status: response\.status \}\)/);
  assert.doesNotMatch(runtime, /'连接不到本地笔记库，请稍后重试。'/);
  assert.doesNotMatch(runtime, /'操作没有完成，请稍后再试。'/);
  const rich = read('../../lib/loop/client/rich-markdown.js');
  assert.match(rich, /loopT\('note\.imageAlt'\)/);
  assert.doesNotMatch(rich, /\|\| '图片'/);
  for (const key of ['note.error.network', 'note.imageAlt', 'common.errorFallback', 'common.requestFailed']) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
});

test('笔记页：插入菜单与连接器状态在渲染时取字典，模块常量里只存键', () => {
  const notes = read('../../lib/loop/client/notes.js');
  for (const [action, key] of [['image', 'note.insert.image'], ['table', 'note.insert.table'], ['link', 'note.insert.link'], ['codeblock', 'note.insert.codeblock'], ['hr', 'note.insert.hr'], ['quote', 'note.insert.quote']]) {
    assert.ok(notes.includes(`action: '${action}', label: '${key}'`), `插入菜单「${key}」应只存键`);
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  for (const key of ['note.insert.imageAria', 'note.insert.tableAria', 'note.insert.linkAria', 'note.insert.codeblockAria', 'note.insert.hrAria', 'note.insert.quoteAria', 'note.toolbar.insertMenuAria', 'note.toolbar.insertTriggerAria']) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  for (const key of ['note.connector.status.new', 'note.connector.status.update', 'note.connector.status.unchanged', 'note.connector.status.conflict', 'note.connector.status.missingLocal', 'note.connector.status.skipped']) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  assert.match(notes, /loopT\(st\[0\]\)/);
  assert.match(notes, /loopT\(item\.label\)/);
  assert.match(notes, /loopT\(item\.aria\)/);
});

test('笔记编辑器（vendor）文案也走字典：模块常量只存键，中英键齐全', () => {
  const editorDir = new URL('../../lib/loop/client/editor/', import.meta.url);
  const files = ['slash-menu.js', 'block-handle.js', 'find-replace.js', 'outline.js', 'code-block-view.js', 'code-languages.js', 'vendor-entry.js'];
  const keys = new Set();
  for (const file of files) {
    const source = fs.readFileSync(new URL(file, editorDir), 'utf8');
    for (const match of source.matchAll(/noteEditorT\('([A-Za-z0-9.]+)'/g)) keys.add(match[1]);
    for (const match of source.matchAll(/labelKey: '([A-Za-z0-9.]+)'/g)) keys.add(match[1]);
  }
  assert.ok(keys.size >= 50, `编辑器应大量使用字典键（当前 ${keys.size}）`);
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.ok(LOOP_EN[key].trim().length > 0, `${key} 的英文不能为空`);
  }
});

test('笔记编辑器：文案在渲染时解析，语言切换只重标不重建', () => {
  const i18n = read('../../lib/loop/client/editor/i18n.js');
  assert.match(i18n, /const text = LOOP_ZH\[key\] \|\| key;/);
  const slash = read('../../lib/loop/client/editor/slash-menu.js');
  assert.match(slash, /labelKey: 'note\.editor\.slash\.h1'/);
  assert.match(slash, /label\.textContent = slashItemLabel\(item\)/);
  assert.doesNotMatch(slash, /label: '标题 1'/);
  const block = read('../../lib/loop/client/editor/block-handle.js');
  assert.match(block, /labelKey: 'note\.editor\.block\.moveUp'/);
  assert.doesNotMatch(block, /label: '上移'/);
  const code = read('../../lib/loop/client/editor/code-block-view.js');
  assert.match(code, /noteEditorT\('note\.editor\.code\.copied'\)/);
  assert.match(code, /editor\.on\('loopLocaleChange'/);
  assert.doesNotMatch(code, /text: '已复制'/);
  const vendor = read('../../lib/loop/client/editor/vendor-entry.js');
  assert.match(vendor, /const setTranslator = next =>/);
  assert.match(vendor, /editor\.emit\('loopLocaleChange'\)/);
  assert.match(vendor, /setNoteEditorTranslator\(options && options\.t\)/);
  const notes = read('../../lib/loop/client/notes.js');
  assert.match(notes, /t: loopT,/);
  assert.match(notes, /engine\.setTranslator\(loopT\)/);
  assert.match(notes, /useLoopLocaleRevision\(\)/);
});

test('教练弹窗与编辑器占位提示走字典，源码不再硬编码中文', () => {
  const app = read('../../lib/loop/client/app.js');
  for (const key of ['coach.kickerOk', 'coach.kickerFail', 'coach.titleOk', 'coach.titleFail', 'coach.closeAria', 'coach.promptOk', 'coach.promptPlain', 'coach.leadBefore', 'coach.leadTitle', 'coach.leadAfter', 'coach.skillFallback', 'coach.step1', 'coach.step2', 'coach.step3', 'coach.openSession', 'coach.later', 'coach.failReason', 'coach.failLeadAfter', 'coach.copied', 'coach.copyPrompt', 'coach.dismiss']) {
    assert.match(app, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `app.js 应使用 ${key}`);
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  assert.doesNotMatch(app, /'学习教练已经在等你了。'/);
  assert.doesNotMatch(app, /'复制给学习模式的指令'/);
  assert.doesNotMatch(app, /'没有可用的学习模式会话，暂时不能请教练准备专项题。'/);
  assert.doesNotMatch(app, /LOOP_VIEW_COPY/);
  assert.doesNotMatch(app, /COACH_REASON_TEXT/);
  assert.doesNotMatch(app, /label: '全景'/);
  const vendor = read('../../lib/loop/client/editor/vendor-entry.js');
  assert.match(vendor, /setProperty\('--loop-note-placeholder', noteEditorT\('note\.editor\.placeholder'\)\)/);
  const style = read('../../lib/loop/client/style.css');
  assert.match(style, /content: var\(--loop-note-placeholder/);
  assert.doesNotMatch(style, /content: '从哪里开始都可以/);
  assert.ok(LOOP_ZH['note.editor.placeholder']);
  assert.ok(LOOP_EN['note.editor.placeholder']);
});

test('外壳级文案走字典：侧栏、学习区选择、学习模式与运行时提示', () => {
  const zone = read('../../lib/loop/client/zone.js');
  const zoneCss = read('../../lib/loop/client/zone.css');
  const areas = read('../../lib/loop/client/study-areas.js');
  const modes = read('../../lib/loop/client/study-modes.js');
  const runtime = read('../../lib/loop/client/runtime.js');
  const app = read('../../lib/loop/client/app.js');
  const keyed = [
    [zone, ['sidebar.running', 'sidebar.untitled', 'sidebar.areaActions', 'sidebar.empty', 'sidebar.setDefault', 'sidebar.openHint', 'time.short.justNow', 'time.hover.minutes']],
    [areas, ['area.picker.label', 'area.picker.inArea', 'area.picker.search', 'area.picker.empty', 'area.picker.add', 'area.session.createFailed', 'area.heroTitle']],
    [modes, ['mode.triggerAria', 'mode.triggerTitle', 'mode.menuTitle', 'mode.depthLabel', 'mode.foot']],
    [runtime, ['area.fallback', 'common.network.loop', 'common.loading', 'course.error.network', 'course.error.http']],
    [app, ['area.addedSwitch', 'set.retired', 'note.extract.created', 'coach.sessionReady', 'app.title']],
  ];
  for (const [source, keys] of keyed) {
    for (const key of keys) {
      assert.match(source, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `源码应使用 ${key}`);
      assert.ok(LOOP_ZH[key] && LOOP_EN[key], `字典缺 ${key}`);
    }
  }
  for (const text of ['未命名对话', '学习区操作', '正在读取学习对话…', '搜索学习区', '设为默认学习区', '学习模式：', '这一轮回答的思考方式', '当前环境打不开文件夹选择器。', '读取课程时连接失败']) {
    const quoted = `'${text}'`;
    for (const source of [zone, areas, modes, runtime, app]) {
      assert.ok(!source.includes(quoted), `仍有硬编码中文：${text}`);
    }
  }
  assert.match(zone, /useLoopLocaleRevision\(\)/);
  assert.match(zone, /trigger\.textContent = loopT\('area\.label'\)/, '学习区入口文字应随同步刷新');
  assert.match(zone, /sectionLabel/, '学习区入口应按宿主标题实际宽度重新定位');
  assert.match(zone, /offset \+ 16/, '标题与学习区入口之间应保留间距');
  assert.doesNotMatch(zoneCss, /left:\s*77px\s*!important/, '学习区入口的初始位置不能锁死为中文标题宽度');
  assert.match(modes, /useLoopLocaleRevision\(\)/);
  // 侧栏顶部导航项的文字是注册那一刻的字符串，宿主不会自己跟着语言变：必须订阅字典重登记。
  const build = read('../../scripts/build-loop-client.mjs');
  assert.match(build, /subscribeLoopLocale\(syncLabel\)/, '侧栏导航项应订阅字典变更');
  assert.match(build, /label: next \}/, '语言切换后应用新文案重新登记侧栏导航项');
  assert.doesNotMatch(build, /label: loopT\('app\.title'\),/, '侧栏导航项的文字不能在注册时一次性求值');
});

test('日历、收藏、知识中心与复习页文案走字典', () => {
  const cal = read('../../lib/loop/client/calendar.js');
  const fav = read('../../lib/loop/client/favorites.js');
  const know = read('../../lib/loop/client/knowledge.js');
  const review = read('../../lib/loop/client/review.js');
  const keyed = [
    [cal, ['cal.monthYear', 'cal.today', 'cal.prevMonth', 'cal.viewAria', 'cal.reviewCount', 'cal.recallDue']],
    [fav, ['favorites.aria', 'favorites.search', 'favorites.newReport', 'favorites.save', 'favorites.empty']],
    [know, ['knowledge.aria', 'knowledge.lead', 'knowledge.search', 'knowledge.ask', 'knowledge.openCourse']],
    [review, ['review.mode.due.title', 'review.loading', 'review.answer.submit', 'review.flag.title', 'review.exit.confirm', 'review.retry', 'review.retry.note']],
  ];
  for (const [source, keys] of keyed) {
    for (const key of keys) {
      assert.match(source, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `源码应使用 ${key}`);
      assert.ok(LOOP_ZH[key] && LOOP_EN[key], `字典缺 ${key}`);
    }
  }
  assert.match(cal, /loopT\('cal\.weekday\.' \+ day\)/);
  for (let day = 0; day < 7; day += 1) {
    assert.ok(LOOP_ZH['cal.weekday.' + day] && LOOP_EN['cal.weekday.' + day], `字典缺 cal.weekday.${day}`);
  }
  for (const text of ['先找回，再补牢。', '提交这道题', '正在读取学习日历…', '收藏夹', '只读检索', '确认退出练习']) {
    for (const source of [cal, fav, know, review]) {
      assert.ok(!source.includes(`'${text}'`), `仍有硬编码中文：${text}`);
    }
  }
});

test('设置页用到的每个键中英都有，页面不再硬编码主文案', () => {  const app = read('../../lib/loop/client/app.js');
  for (const key of ['settings.heading', 'settings.navAria', 'settings.nav.profile', 'settings.nav.retrieval', 'settings.nav.multimodal', 'settings.notice.profileSaved', 'settings.notice.trapAdded', 'settings.notice.trapResolved', 'settings.notice.trapRemoved', 'settings.notice.trapReopened']) {
    assert.match(app, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `app.js 应使用 ${key}`);
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
  }
  assert.doesNotMatch(app, /'SETTINGS'/);
  assert.doesNotMatch(app, /'学习画像已更新。'/);
  assert.doesNotMatch(app, /'已记下这条卡点，教练讲解时会留意它。'/);
  assert.doesNotMatch(app, /'已删掉这条卡点。'/);
  // 设置里的学习画像编辑器已经整块走字典。
  const today = read('../../lib/loop/client/today.js');
  assert.match(today, /loopT\('today\.profile\.title'\)/);
  assert.match(today, /loopT\('today\.profile\.traps'\)/);
});

function assertDictionaryCovers(file) {
  const source = read('../../lib/loop/client/' + file);
  const used = [...source.matchAll(/loopT\('([a-z0-9.]+)'/g)].map(match => match[1]).filter(key => !key.endsWith('.'));
  assert.ok(used.length >= 30, `${file} 应大量使用字典键`);
  for (const key of used) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}（${file}）`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}（${file}）`);
  }
}

test('品牌字标跟语言走，不再硬编码中文', () => {
  assert.ok(LOOP_ZH['brand.name'] && LOOP_EN['brand.name'], 'brand.name 中英都要有');
  assert.notEqual(LOOP_ZH['brand.name'], LOOP_EN['brand.name']);
  assert.match(runtime, /h\('strong', null, loopT\('brand\.name'\)\)/);
  assert.match(runtime, /loop-rail-word' \}, loopT\('brand\.name'\)/);
  assert.doesNotMatch(runtime, /'学习助手'/);
});
