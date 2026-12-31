/* DeepStudy · 顶栏设置按钮（`app.js` × `runtime.js` × `style.css`）
   ────────────────────────────────────────────────────────────────────────────────
   设置入口只放用户级偏好（学习画像）；学习区与目录仍在顶栏切换，不在设置里重复。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { LOOP_ZH, LOOP_EN } from '../../lib/loop/client/locale-strings.js';

const app = fs.readFileSync(new URL('../../lib/loop/client/app.js', import.meta.url), 'utf8');
const runtime = fs.readFileSync(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
const today = fs.readFileSync(new URL('../../lib/loop/client/today.js', import.meta.url), 'utf8');
const style = fs.readFileSync(new URL('../../lib/loop/client/style.css', import.meta.url), 'utf8');
const settingsCss = fs.readFileSync(new URL('../../lib/loop/client/settings.css', import.meta.url), 'utf8');

test('设置页文案全部走字典：对话框、画像与卡点不再硬编码中文', () => {
  for (const key of ['settings.heading', 'settings.close', 'settings.foot', 'settings.notice.profileSaved', 'settings.notice.trapAdded', 'settings.notice.trapResolved', 'settings.notice.trapRemoved', 'settings.notice.trapReopened']) {
    assert.match(app, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `设置页应使用 ${key}`);
  }
  for (const key of ['today.profile.title', 'today.profile.goal', 'today.profile.trapPh', 'today.profile.save', 'today.profile.removeConfirm', 'today.profile.reopen']) {
    assert.match(today, new RegExp(`loopT\\('${key.replace(/\./g, '\\.')}'`), `学习画像应使用 ${key}`);
  }
  for (const text of ['学习助手偏好', '关闭设置', '编辑画像', '学习目标', '我容易卡住的地方', '正在记下…']) {
    for (const source of [app, today]) {
      assert.ok(!source.includes(`'${text}'`), `仍有硬编码中文：${text}`);
    }
  }
});

test('顶栏有设置按钮：齿轮图标、可访问名称、在刷新之前', () => {
  assert.match(app, /'aria-label': loopT\('settings\.title'\), title: loopT\('settings\.title'\)/);
  assert.match(app, /name: 'settings'/);
  assert.ok(app.indexOf("loopT('settings.title')") < app.indexOf("loopT('refresh.title')"));
});

test('设置对话框复用学习画像，保存/卡点走同一条接口', () => {
  assert.match(app, /function SettingsDialog\(\{ open, profile, busy, onSave, onTrap, onClose, profileFallback, ctx \}\)/);
  assert.match(app, /h\(LearnerProfile, \{ profile, busy: Boolean\(busy\), onSave, onTrap \}\)/);
  assert.match(app, /busy: busy === 'profile', onSave: saveProfile, onTrap: trapProfile/);
});

test('设置不假装能改进度：文案说清只影响讲解与取舍', () => {
  assert.match(app, /loopT\('settings\.foot'\)/);
});

test('图标与样式都在：齿轮有路径，对话框有独立面板', () => {
  assert.match(runtime, /name === 'settings'/);
  assert.match(style, /\.loop-settings-panel \{/);
  assert.match(style, /\.loop-settings-foot \{/);
});

test('设置标题就是「设置」：不再在标题下挂版本副标题', () => {
  assert.equal(LOOP_ZH['settings.heading'], '设置');
  assert.equal(LOOP_EN['settings.heading'], 'Settings');
  assert.match(app, /className: 'loop-settings-title'[^\n]*loopT\('settings\.heading'\)/);
  assert.doesNotMatch(app, /loop-settings-title[\s\S]{0,160}LOOP_RELEASE_NAME/);
});

test('通用设置：启动页与练习默认页签双语齐全，偏好都有真实落盘与消费方', () => {
  const keys = ['settings.nav.general', 'general.startup.title', 'general.startup.hint', 'general.startup.last',
    'general.practice.title', 'general.practice.hint', 'general.reset.title', 'general.reset.hint',
    'general.reset.action', 'general.reset.confirm', 'general.reset.done'];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `zh 缺少 ${key}`);
    assert.ok(LOOP_EN[key], `en 缺少 ${key}`);
  }
  assert.match(app, /function GeneralSettings\(/);
  assert.match(app, /LOOP_VIEWS\.some\(item => item\.id === loopStartupPref\)/, '启动页偏好要决定首次进入的页签');
  assert.match(app, /writePrefs\(\{ startupView: value \}\)/);
  assert.match(app, /writePrefs\(\{ practiceTab: value \}\)/);
  assert.match(app, /deepstudy-practice-tab/);
  const practice = fs.readFileSync(new URL('../../lib/loop/client/practice.js', import.meta.url), 'utf8');
  assert.match(practice, /readPrefs\(\)\.practiceTab/);
  assert.match(practice, /addEventListener\('deepstudy-practice-tab'/);
  assert.match(runtime, /function loopResetPrefs\(\)/);
  // 原生设置风格：侧栏选中态无紫条，标题区不挂版本副标题，正文不再渲染分组标题。
  assert.doesNotMatch(settingsCss, /box-shadow: inset 3px 0 var\(--loop-accent\)/);
  assert.match(settingsCss, /\.loop-settings-panel \.loop-general-row \{/);
  assert.match(settingsCss, /\.loop-settings-panel \.loop-picker \{/);
});

test('原生表单控件颜色方案跟随看板主题，浅色下下拉框和输入框不会发黑', () => {
  // 写死 dark light 会在系统深色时把浅色看板里的控件染黑；跟随 data-loop-theme/宿主即可。
  assert.doesNotMatch(style, /color-scheme:\s*(?:dark light|light dark)/);
  assert.doesNotMatch(settingsCss, /color-scheme:\s*(?:dark light|light dark)/);
  assert.match(style, /\.loop-profile-field input \{[^}]*color-scheme: inherit/);
  assert.match(style, /\.loop-profile-field select \{[^}]*color-scheme: inherit/);
  assert.match(settingsCss, /\.loop-picker \{[^}]*color-scheme: inherit/);
});

test('恢复默认设置：重置后广播事件，已挂载的收藏、日历与外观/阅读立即回落', () => {
  const design = fs.readFileSync(new URL('../../lib/loop/client/design.js', import.meta.url), 'utf8');
  const favorites = fs.readFileSync(new URL('../../lib/loop/client/favorites.js', import.meta.url), 'utf8');
  const calendar = fs.readFileSync(new URL('../../lib/loop/client/calendar.js', import.meta.url), 'utf8');
  assert.match(runtime, /new CustomEvent\('deepstudy-prefs-reset'\)/);
  assert.match(design, /addEventListener\('deepstudy-prefs-reset'/);
  assert.match(design, /loopReadingPending = null;\s+loopDesignRefresh\(\);/);
  assert.match(favorites, /addEventListener\('deepstudy-prefs-reset', reset\)/);
  assert.match(favorites, /const reset = \(\) => setKind\(''\)/);
  assert.match(calendar, /addEventListener\('deepstudy-prefs-reset', reset\)/);
  assert.match(calendar, /const reset = \(\) => \{ setMode\('month'\); setLayers\(new Set\(CAL_DEFAULT_LAYERS\)\); \}/);
  const reset = app.slice(app.indexOf('const reset = () =>'), app.indexOf('const reset = () =>') + 420);
  assert.match(reset, /loopResetPrefs\(\)/);
  assert.doesNotMatch(reset, /loopDesignRefresh\(\)/, '外观刷新统一由事件监听处理，避免重复刷新');
});
