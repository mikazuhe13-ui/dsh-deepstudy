/**
 * 笔记 Tiptap 引擎（lib/loop/client/editor/vendor-entry.js）的真实浏览器行为测试。
 *
 * 隔离边界：
 *  - 真实无头 Chrome/Edge；profile 用 os.tmpdir() 下一次性临时目录（结束删除）；
 *  - 页面/脚本只由 127.0.0.1 的临时 HTTP 服务提供；其余请求一律 abort 并记录；
 *  - 不读写用户 profile、真实笔记、系统剪贴板；粘贴用合成 ClipboardEvent + DataTransfer；
 *  - 不写仓库里的 dist / node_modules；构建产物只落在临时目录；
 *  - 依赖可来自 fork 的 node_modules，或 .research/notes-engine-tiptap/node_modules（原型已固定安装）。
 */

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const forkRoot = path.resolve(here, '..', '..');
const repoRoot = path.resolve(forkRoot, '..');
const vendorDir = path.join(forkRoot, 'lib', 'loop', 'client', 'editor');
const vendorEntry = path.join(vendorDir, 'vendor-entry.js');

function resolveDepsRoot() {
  const candidates = [
    process.env.NOTES_TIPTAP_DEPS,
    path.join(forkRoot, 'node_modules'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (
      existsSync(path.join(dir, 'esbuild', 'package.json'))
      && existsSync(path.join(dir, 'playwright-core', 'package.json'))
      && existsSync(path.join(dir, '@tiptap', 'core', 'package.json'))
    ) return dir;
  }
  return null;
}

function findChromeExecutable() {
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.DSH_TEST_CHROME,
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    ...(process.platform === 'win32' ? [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      local ? path.join(local, 'Google/Chrome/Application/chrome.exe') : '',
      local ? path.join(local, 'Microsoft/Edge/Application/msedge.exe') : '',
    ] : []),
    ...(process.platform === 'darwin' ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ] : []),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  return candidates.find(candidate => existsSync(candidate)) || null;
}

const FIXTURE_JS = String.raw`
(function () {
  'use strict';
  var V = window.NoteEditorVendor;
  var mount = document.getElementById('mount');
  var linkInput = document.getElementById('link-url');
  var fx = window.__fx = {
    engine: null,
    changes: [],
    states: [],
    saves: 0,
    lastCommand: null,
    lastPaste: null,
    keyLog: [],
    clicks: [],
  };

  // 隔离剪贴板：绝不写系统剪贴板。测试可设置 ok / fail / missing 三种模式。
  fx.clipboard = { calls: [], mode: 'ok' };
  fx.fakeClipboard = {
    writeText: function (text) {
      fx.clipboard.calls.push(String(text));
      if (fx.clipboard.mode === 'fail') return Promise.reject(new Error('clipboard denied'));
      return Promise.resolve();
    },
  };
  fx.setClipboard = function (mode) {
    fx.clipboard.mode = mode || 'ok';
    fx.clipboard.calls = [];
    return fx.clipboardInstallError || '';
  };
  try {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      get: function () { return fx.clipboard.mode === 'missing' ? undefined : fx.fakeClipboard; },
    });
  } catch (error) {
    fx.clipboardInstallError = String((error && error.message) || error);
  }

  fx.fresh = function (markdown, options) {
    if (fx.engine) { try { fx.engine.destroy(); } catch (e) {} fx.engine = null; }
    mount.innerHTML = '';
    fx.changes = []; fx.states = []; fx.saves = 0; fx.lastCommand = null; fx.lastPaste = null; fx.keyLog = []; fx.clicks = [];
    fx.clipboard.mode = 'ok'; fx.clipboard.calls = [];
    var opts = options || {};
    var engine = V.createNoteEngine({
      element: mount,
      markdown: markdown == null ? '' : String(markdown),
      onChange: function (md) { fx.changes.push(md); },
      onState: function (s) { fx.states.push(s); },
      onSave: function () { fx.saves += 1; },
      editable: opts.editable === false ? false : true,
      assets: opts.assets || undefined,
    });
    fx.engine = engine;
    return true;
  };

  fx.tryFresh = function (markdown, options) {
    try { return { ok: true, value: fx.fresh(markdown, options) }; }
    catch (error) {
      return { ok: false, name: error && error.name, message: String((error && error.message) || error), reasons: (error && error.reasons) ? error.reasons.slice() : null };
    }
  };

  fx.command = function (action, arg) {
    try {
      var ret = fx.engine.command(action, arg);
      fx.lastCommand = { action: action, ret: ret };
      return ret;
    } catch (error) {
      fx.lastCommand = { action: action, threw: String((error && error.message) || error) };
      return 'THREW:' + String((error && error.message) || error);
    }
  };
  fx.md = function () { return fx.engine.getMarkdown(); };
  fx.images = function () {
    return Array.prototype.map.call(mount.querySelectorAll('img.loop-note-image'), function (img) {
      return { src: img.getAttribute('src') || '', alt: img.getAttribute('alt') || '', cls: img.className };
    });
  };
  fx.probe = function (source) { return V.probeNoteMarkdown(source); };
  fx.inspect = function (source) { return V.inspectNoteMarkdown(source); };
  fx.roundTrip = function (source) { return fx.engine.roundTrip(source); };
  fx.setEditable = function (value) { return fx.engine.setEditable(value); };
  fx.setTranslator = function (fn) { return fx.engine.setTranslator(fn); };
  fx.placeholder = function () {
    return { variable: mount.style.getPropertyValue('--loop-note-placeholder') };
  };
  fx.destroy = function () { return fx.engine.destroy(); };

  fx.paste = function (text, html) {
    var dt = new DataTransfer();
    if (text != null) dt.setData('text/plain', text);
    if (html != null) dt.setData('text/html', html);
    var ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    var root = mount.querySelector('.tiptap');
    var target = root && root.contains(document.activeElement) ? document.activeElement : root;
    if (!target) return { error: 'no root', defaultPrevented: false };
    target.dispatchEvent(ev);
    fx.lastPaste = { defaultPrevented: ev.defaultPrevented };
    return fx.lastPaste;
  };

  fx.snapshot = function () {
    var root = mount.querySelector('.tiptap');
    var sel = window.getSelection();
    var cells = root ? Array.prototype.slice.call(root.querySelectorAll('th,td')) : [];
    var anchorNode = sel && sel.rangeCount ? sel.anchorNode : null;
    var anchorEl = anchorNode ? (anchorNode.nodeType === 3 ? anchorNode.parentElement : anchorNode) : null;
    var inRoot = !!(root && anchorEl && root.contains(anchorEl));
    var anchorCell = inRoot && anchorEl.closest ? anchorEl.closest('th,td') : null;
    var lastState = fx.states.length ? fx.states[fx.states.length - 1] : null;
    return {
      exists: !!root,
      rootClass: root ? root.className : '',
      editableAttr: root ? root.getAttribute('contenteditable') : null,
      md: fx.engine ? fx.engine.getMarkdown() : null,
      changes: fx.changes.slice(),
      state: lastState,
      stateCount: fx.states.length,
      saves: fx.saves,
      keyLog: fx.keyLog.slice(),
      lastCommand: fx.lastCommand,
      lastPaste: fx.lastPaste,
      activeTag: document.activeElement ? document.activeElement.tagName : '',
      activeInRoot: !!(root && root.contains(document.activeElement)),
      anchorInRoot: inRoot,
      anchorOffset: sel && sel.rangeCount ? sel.anchorOffset : -1,
      focusOffset: sel && sel.rangeCount ? sel.focusOffset : -1,
      anchorInCode: !!(inRoot && anchorEl && anchorEl.closest && anchorEl.closest('.loop-note-code-block')),
      anchorInCodeContent: !!(inRoot && anchorEl && anchorEl.closest && anchorEl.closest('[data-codeblock-code]')),
      anchorCellIndex: anchorCell ? cells.indexOf(anchorCell) : -1,
      anchorCellTag: anchorCell ? anchorCell.tagName : '',
      selectionText: inRoot && sel ? sel.toString() : '',
      selectionCollapsed: sel ? sel.isCollapsed : null,
      rows: root ? Array.prototype.slice.call(root.querySelectorAll('tr')).map(function (tr) { return Array.prototype.slice.call(tr.children).map(function (c) { return c.tagName + ':' + c.textContent; }); }) : [],
      cells: cells.map(function (c) { return c.textContent; }),
      cellTags: cells.map(function (c) { return c.tagName; }),
      cellHtmls: cells.map(function (c) { return c.innerHTML; }),
      tables: root ? root.querySelectorAll('table').length : 0,
      images: root ? root.querySelectorAll('img.loop-note-image').length : 0,
      strongs: root ? root.querySelectorAll('strong,b').length : 0,
      links: root ? Array.prototype.slice.call(root.querySelectorAll('a')).map(function (a) { return { href: a.getAttribute('href'), text: a.textContent }; }) : [],
      codeBlocks: root ? root.querySelectorAll('.loop-note-code-block').length : 0,
      html: root ? root.innerHTML : '',
    };
  };

  fx.codeblock = function (index) {
    var root = mount.querySelector('.tiptap');
    var blocks = root ? Array.prototype.slice.call(root.querySelectorAll('.loop-note-code-block')) : [];
    var el = blocks[index == null ? 0 : index];
    if (!el) return null;
    var q = function (sel) { return el.querySelector(sel); };
    var trigger = q('[data-codeblock-language-trigger]');
    var label = q('[data-codeblock-language-label]');
    var popover = q('[data-codeblock-language-popover]');
    var search = q('[data-codeblock-language-search]');
    var list = q('[data-codeblock-language-list]');
    var options = list ? Array.prototype.slice.call(list.querySelectorAll('[data-codeblock-language-option]')) : [];
    var wrapBtn = q('[data-codeblock-wrap]');
    var copyBtn = q('[data-codeblock-copy]');
    var deleteBtn = q('[data-codeblock-delete]');
    var status = q('[data-codeblock-status]');
    var empty = q('[data-codeblock-language-empty]');
    var code = q('[data-codeblock-code]');
    var pre = q('pre');
    var toolbar = q('[data-codeblock-toolbar]');
    var active = document.activeElement;
    var activeOpt = options.filter(function (o) { return o.classList.contains('is-active'); })[0] || null;
    var activeRole = '';
    if (active && active.getAttribute) {
      if (active.getAttribute('data-codeblock-language-trigger') !== null) activeRole = 'language-trigger';
      else if (active.getAttribute('data-codeblock-wrap') !== null) activeRole = 'wrap';
      else if (active.getAttribute('data-codeblock-copy') !== null) activeRole = 'copy';
      else if (active.getAttribute('data-codeblock-delete') !== null) activeRole = 'delete';
      else if (active.getAttribute('data-codeblock-language-option') !== null) activeRole = 'option';
    }
    return {
      count: blocks.length,
      language: el.getAttribute('data-language'),
      wrap: el.getAttribute('data-wrap'),
      wrapped: el.classList.contains('is-wrapped'),
      readonly: el.classList.contains('is-readonly'),
      triggerLabel: label ? label.textContent.trim() : '',
      triggerText: trigger ? trigger.textContent.trim() : '',
      triggerAriaLabel: trigger ? trigger.getAttribute('aria-label') : null,
      triggerExpanded: trigger ? trigger.getAttribute('aria-expanded') : null,
      triggerAriaDisabled: trigger ? trigger.getAttribute('aria-disabled') : null,
      triggerDisabledClass: !!(trigger && trigger.classList.contains('is-disabled')),
      triggerHasDisabledAttr: !!(trigger && trigger.disabled),
      triggerControls: trigger ? trigger.getAttribute('aria-controls') : null,
      popoverExists: !!popover,
      popoverHidden: popover ? popover.hidden : null,
      searchValue: search ? search.value : null,
      searchRole: search ? search.getAttribute('role') : null,
      searchAriaLabel: search ? search.getAttribute('aria-label') : null,
      searchControls: search ? search.getAttribute('aria-controls') : null,
      activeDescendant: search ? search.getAttribute('aria-activedescendant') : null,
      options: options.map(function (o) {
        return {
          value: o.getAttribute('data-codeblock-language-option'),
          label: o.textContent.trim(),
          selected: o.getAttribute('aria-selected'),
          active: o.classList.contains('is-active'),
          id: o.id,
          role: o.getAttribute('role'),
          tag: o.tagName,
        };
      }),
      activeOption: activeOpt ? {
        value: activeOpt.getAttribute('data-codeblock-language-option'),
        label: activeOpt.textContent.trim(),
        id: activeOpt.id,
      } : null,
      emptyHidden: empty ? empty.hidden : null,
      emptyText: empty ? empty.textContent.trim() : null,
      wrapPressed: wrapBtn ? wrapBtn.getAttribute('aria-pressed') : null,
      wrapAriaLabel: wrapBtn ? wrapBtn.getAttribute('aria-label') : null,
      wrapAriaDisabled: wrapBtn ? wrapBtn.getAttribute('aria-disabled') : null,
      copyAriaLabel: copyBtn ? copyBtn.getAttribute('aria-label') : null,
      copyAriaDisabled: copyBtn ? copyBtn.getAttribute('aria-disabled') : null,
      deleteAriaLabel: deleteBtn ? deleteBtn.getAttribute('aria-label') : null,
      deleteAriaDisabled: deleteBtn ? deleteBtn.getAttribute('aria-disabled') : null,
      deleteDisabledClass: !!(deleteBtn && deleteBtn.classList.contains('is-disabled')),
      deleteHasDisabledAttr: !!(deleteBtn && deleteBtn.disabled),
      statusText: status ? status.textContent.trim() : '',
      statusState: status ? status.getAttribute('data-state') : null,
      statusRole: status ? status.getAttribute('role') : null,
      statusLive: status ? status.getAttribute('aria-live') : null,
      text: code ? code.textContent : '',
      preWhiteSpace: pre ? getComputedStyle(pre).whiteSpace : null,
      preOverflowX: pre ? getComputedStyle(pre).overflowX : null,
      toolbarContentEditable: toolbar ? toolbar.getAttribute('contenteditable') : null,
      focusOnTrigger: active === trigger,
      focusOnSearch: active === search,
      focusInToolbar: !!(active && toolbar && toolbar.contains(active)),
      focusInEditor: !!(root && active && root.contains(active)),
      activeTag: active ? active.tagName : '',
      activeRole: activeRole,
    };
  };

  // 斜杠命令浮层：只读 DOM 状态，不主动触发任何事务。
  fx.slash = function () {
    var el = document.querySelector('[data-slash-menu]');
    if (!el) return { exists: false };
    var items = Array.prototype.slice.call(el.querySelectorAll('[data-slash-id]'));
    var active = items.filter(function (b) { return b.classList.contains('is-active'); })[0] || null;
    var empty = el.querySelector('[data-slash-empty]');
    var rect = el.getBoundingClientRect();
    return {
      exists: true,
      hidden: el.hidden,
      inBody: el.parentNode === document.body,
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      itemCount: items.length,
      itemIds: items.map(function (b) { return b.getAttribute('data-slash-id'); }),
      activeId: active ? active.getAttribute('data-slash-id') : null,
      items: items.map(function (b) {
        var label = b.querySelector('.loop-note-slash-label');
        return {
          id: b.getAttribute('data-slash-id'),
          action: b.getAttribute('data-slash-action'),
          label: label ? label.textContent : b.textContent,
          active: b.classList.contains('is-active'),
          selected: b.getAttribute('aria-selected'),
        };
      }),
      emptyHidden: empty ? empty.hidden : null,
      role: el.getAttribute('role'),
    };
  };

  fx.slashClick = function (id) {
    var el = document.querySelector('[data-slash-menu]');
    var btn = el ? el.querySelector('[data-slash-id="' + id + '"]') : null;
    if (!btn) return false;
    btn.click();
    return true;
  };

  // 块手柄/块菜单：只读 DOM 状态。
  fx.block = function () {
    var handle = document.querySelector('[data-block-handle]');
    var menu = document.querySelector('[data-block-menu]');
    if (!handle) return { handleExists: false };
    var rect = handle.getBoundingClientRect();
    var items = menu ? Array.prototype.slice.call(menu.querySelectorAll('[data-block-action]')) : [];
    return {
      handleExists: true,
      handleHidden: handle.hidden,
      handleInBody: handle.parentNode === document.body,
      expanded: handle.getAttribute('aria-expanded'),
      handleLabel: handle.getAttribute('aria-label'),
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      menuExists: !!menu,
      menuHidden: menu ? menu.hidden : null,
      focusInMenu: !!(menu && menu.contains(document.activeElement)),
      items: items.map(function (b) {
        return {
          action: b.getAttribute('data-block-action'),
          label: b.textContent,
          disabled: b.disabled,
        };
      }),
    };
  };

  fx.blockHandleClick = function () {
    var handle = document.querySelector('[data-block-handle]');
    if (!handle) return false;
    handle.click();
    return true;
  };

  fx.blockClick = function (action) {
    var menu = document.querySelector('[data-block-menu]');
    var btn = menu ? menu.querySelector('[data-block-action="' + action + '"]') : null;
    if (!btn) return false;
    if (btn.disabled) return 'disabled';
    btn.click();
    return true;
  };

  // 查找替换浮层：只读 DOM 状态；输入用合成 input 事件，等价于用户键入。
  fx.find = function () {
    var bar = document.querySelector('[data-find-bar]');
    if (!bar) return { exists: false };
    var hits = Array.prototype.slice.call(mount.querySelectorAll('.loop-note-find-hit'));
    var activeHit = hits.filter(function (h) { return h.classList.contains('is-active'); })[0] || null;
    var q = function (sel) { return bar.querySelector(sel); };
    var input = q('[data-find-input]');
    var replaceInput = q('[data-find-replace]');
    var prev = q('[data-find-prev]');
    var next = q('[data-find-next]');
    var caseBtn = q('[data-find-case]');
    var replaceBtn = q('[data-find-replace-one]');
    var replaceAllBtn = q('[data-find-replace-all]');
    var counter = q('[data-find-count]');
    return {
      exists: true,
      hidden: bar.hidden,
      inBody: bar.parentNode === document.body,
      role: bar.getAttribute('role'),
      query: input ? input.value : null,
      replacement: replaceInput ? replaceInput.value : null,
      queryFocused: document.activeElement === input,
      count: counter ? counter.textContent : null,
      casePressed: caseBtn ? caseBtn.getAttribute('aria-pressed') : null,
      prevDisabled: prev ? prev.disabled : null,
      nextDisabled: next ? next.disabled : null,
      replaceDisabled: replaceBtn ? replaceBtn.disabled : null,
      replaceAllDisabled: replaceAllBtn ? replaceAllBtn.disabled : null,
      replaceInputDisabled: replaceInput ? replaceInput.disabled : null,
      hitCount: hits.length,
      hitTexts: hits.map(function (h) { return h.textContent; }),
      activeHitText: activeHit ? activeHit.textContent : null,
    };
  };

  fx.findType = function (part, value) {
    var bar = document.querySelector('[data-find-bar]');
    var input = bar ? bar.querySelector(part === 'replace' ? '[data-find-replace]' : '[data-find-input]') : null;
    if (!input) return false;
    input.value = value == null ? '' : String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };

  fx.findClick = function (which) {
    var bar = document.querySelector('[data-find-bar]');
    if (!bar) return false;
    var map = {
      prev: '[data-find-prev]', next: '[data-find-next]', case: '[data-find-case]',
      replace: '[data-find-replace-one]', 'replace-all': '[data-find-replace-all]', close: '[data-find-close]',
    };
    var btn = bar.querySelector(map[which] || '');
    if (!btn) return false;
    if (btn.disabled) return 'disabled';
    btn.click();
    return true;
  };

  // 大纲浮层：只读 DOM 状态。
  fx.outline = function () {
    var panel = document.querySelector('[data-outline-panel]');
    if (!panel) return { exists: false };
    var items = Array.prototype.slice.call(panel.querySelectorAll('[data-outline-item]'));
    var empty = panel.querySelector('[data-outline-empty]');
    return {
      exists: true,
      hidden: panel.hidden,
      inBody: panel.parentNode === document.body,
      role: panel.getAttribute('role'),
      label: panel.getAttribute('aria-label'),
      itemCount: items.length,
      items: items.map(function (b) {
        return {
          text: b.textContent,
          level: b.getAttribute('data-outline-level'),
          active: b.classList.contains('is-active'),
          current: b.getAttribute('aria-current'),
        };
      }),
      emptyHidden: empty ? empty.hidden : null,
    };
  };

  fx.outlineClick = function (index) {
    var panel = document.querySelector('[data-outline-panel]');
    var btn = panel ? panel.querySelector('[data-outline-item][data-outline-index="' + index + '"]') : null;
    if (!btn) return false;
    btn.click();
    return true;
  };

  // 当前光标所在的块（用于验证大纲跳转确实落在目标标题上）。
  fx.caret = function () {
    var root = mount.querySelector('.tiptap');
    var sel = window.getSelection();
    if (!root || !sel || !sel.rangeCount) return { inRoot: false };
    var node = sel.anchorNode;
    var el = node && node.nodeType === 3 ? node.parentElement : node;
    var block = el && el.closest ? el.closest('h1,h2,h3,h4,h5,h6,p,li,td,th') : null;
    return {
      inRoot: !!(el && root.contains(el)),
      tag: block ? block.tagName : '',
      text: block ? block.textContent : '',
      focused: !!(document.activeElement && root.contains(document.activeElement)),
    };
  };

  Array.prototype.forEach.call(document.querySelectorAll('[data-tool]'), function (btn) {
    btn.addEventListener('mousedown', function (event) { event.preventDefault(); });
    btn.addEventListener('click', function () {
      var action = btn.getAttribute('data-tool');
      var raw = btn.getAttribute('data-arg');
      var arg;
      if (raw !== null && raw !== undefined && raw !== '') arg = isNaN(Number(raw)) ? raw : Number(raw);
      if (action === 'link') arg = linkInput ? linkInput.value : undefined;
      fx.clicks.push(action);
      fx.command(action, arg);
    });
  });
  window.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 's') {
      fx.keyLog.push({ key: event.key, defaultPrevented: event.defaultPrevented, target: event.target && event.target.tagName });
    }
  }, false);
})();
`;

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Notes Tiptap engine fixture</title>
<style>
  body { margin: 16px; font-family: sans-serif; }
  #toolbar { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
  #toolbar button { padding: 3px 8px; font-size: 12px; }
  #mount { min-height: 360px; border: 1px solid #888; padding: 10px; }
  #mount .tiptap { min-height: 320px; outline: none; white-space: pre-wrap; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #888; min-width: 60px; height: 24px; padding: 4px; vertical-align: top; }
  ul[data-type="taskList"] { list-style: none; padding-left: 0; }
  .loop-note-code-block { margin: 8px 0; border: 1px solid #888; border-radius: 8px; background: #fff; }
  .loop-note-code-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 6px; border-bottom: 1px solid #ccc; }
  .loop-note-code-language { position: relative; }
  .loop-note-code-languages { position: absolute; z-index: 10; top: 100%; left: 0; min-width: 190px; padding: 5px; border: 1px solid #888; background: #fff; }
  .loop-note-code-languages[hidden] { display: none; }
  .loop-note-code-lang-list { display: flex; flex-direction: column; max-height: 220px; overflow-y: auto; }
  .loop-note-code-lang-option { padding: 3px 6px; text-align: left; }
  .loop-note-code-lang-option.is-active { background: #dde6ff; }
  .loop-note-code-pre { margin: 0; padding: 8px; white-space: pre; overflow-x: auto; }
  .loop-note-code-content { display: block; min-height: 1.4em; white-space: inherit; }
  .loop-note-code-block.is-wrapped .loop-note-code-pre { white-space: pre-wrap; overflow-wrap: anywhere; overflow-x: hidden; }
  .loop-note-code-status { font-size: 12px; }
</style>
</head>
<body>
<div id="toolbar">
  <button type="button" data-tool="undo">undo</button><button type="button" data-tool="redo">redo</button>
  <button type="button" data-tool="bold">bold</button><button type="button" data-tool="italic">italic</button>
  <button type="button" data-tool="underline">underline</button><button type="button" data-tool="strike">strike</button>
  <button type="button" data-tool="highlight">highlight</button><button type="button" data-tool="code">code</button>
  <button type="button" data-tool="heading" data-arg="0">body</button>
  <button type="button" data-tool="heading" data-arg="1">h1</button>
  <button type="button" data-tool="heading" data-arg="2">h2</button>
  <button type="button" data-tool="heading" data-arg="3">h3</button>
  <button type="button" data-tool="quote">quote</button>
  <button type="button" data-tool="ul">ul</button><button type="button" data-tool="ol">ol</button>
  <button type="button" data-tool="task">task</button><button type="button" data-tool="codeblock">codeblock</button>
  <button type="button" data-tool="hr">hr</button><button type="button" data-tool="indent">indent</button>
  <button type="button" data-tool="outdent">outdent</button><button type="button" data-tool="link">link</button>
  <input id="link-url" type="text" value="https://example.org/p" />
  <button type="button" data-tool="table">table</button>
  <button type="button" data-tool="row-add">row-add</button><button type="button" data-tool="row-delete">row-delete</button>
  <button type="button" data-tool="column-add">column-add</button><button type="button" data-tool="column-delete">column-delete</button>
  <button type="button" data-tool="table-delete">table-delete</button>
  <button type="button" data-tool="find">find</button><button type="button" data-tool="outline">outline</button>
</div>
<div id="mount"></div>
<script src="/app.js"></script>
<script src="/fixture.js"></script>
</body>
</html>`;

const depsRoot = resolveDepsRoot();
// 依赖（esbuild / playwright-core / @tiptap）由 package.json+lock 锁定后经 npm ci 安装：
// 缺依赖必须显式失败，不能静默 skip；只有缺少浏览器可执行文件时才 skip。
if (!depsRoot) {
  throw new Error('缺少测试依赖：请在 dsh-deepstudy 执行 npm ci（esbuild 0.28.2、playwright-core 1.66.1、@tiptap 3.35.3）；本地临时运行可设 NOTES_TIPTAP_DEPS 指向已安装的 node_modules。');
}
const chromePath = findChromeExecutable();
let skipReason = chromePath ? '' : '未找到 Chrome/Edge；可设置 CHROME_PATH';

let browserContext = null;
let page = null;
let server = null;
let workRoot = null;
let profileDir = null;
const externalRequests = [];
const pageErrors = [];
const consoleErrors = [];

async function waitFor(n) {
  await new Promise(resolve => setTimeout(resolve, n));
}

async function setupBrowser() {
  const require = createRequire(path.join(depsRoot, 'package.json'));
  const { build } = require('esbuild');
  const { chromium } = require('playwright-core');

  workRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-tiptap-engine-'));
  profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-tiptap-profile-'));

  const buildResult = await build({
    entryPoints: [vendorEntry],
    bundle: true,
    format: 'iife',
    globalName: 'NoteEditorVendor',
    platform: 'browser',
    target: ['chrome124'],
    write: false,
    nodePaths: [depsRoot],
    legalComments: 'none',
    logLevel: 'silent',
  });
  await fs.writeFile(path.join(workRoot, 'app.js'), buildResult.outputFiles[0].text, 'utf8');
  await fs.writeFile(path.join(workRoot, 'fixture.js'), FIXTURE_JS, 'utf8');
  await fs.writeFile(path.join(workRoot, 'index.html'), FIXTURE_HTML, 'utf8');

  server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    const map = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/fixture.js': 'fixture.js' };
    const file = map[urlPath];
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    fs.readFile(path.join(workRoot, file)).then(body => {
      res.writeHead(200, {
        'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(body);
    }).catch(error => {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(error));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  browserContext = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromePath,
    headless: true,
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
    args: [
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--no-first-run',
      '--disable-sync',
      '--disable-features=Translate,OptimizationHints,MediaRouter',
    ],
  });
  await browserContext.route('**/*', route => {
    const request = route.request();
    let url;
    try { url = new URL(request.url()); } catch { return route.abort('blockedbyclient'); }
    const isLocal = url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:';
    if (isLocal) return route.continue();
    externalRequests.push({ url: url.href, resourceType: request.resourceType() });
    return route.abort('blockedbyclient');
  });
  page = browserContext.pages()[0] || await browserContext.newPage();
  page.on('pageerror', error => pageErrors.push(String(error?.stack || error)));
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.goto(`${origin}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!(window.__fx && window.NoteEditorVendor && window.NoteEditorVendor.createNoteEngine));
  await waitFor(30);
  return { origin, port };
}

let setupInfo = null;
if (!skipReason) {
  setupInfo = await setupBrowser();
}

after(async () => {
  try { if (browserContext) await browserContext.close(); } catch { /* ignore */ }
  try { if (server) await new Promise(resolve => server.close(resolve)); } catch { /* ignore */ }
  for (const dir of [workRoot, profileDir]) {
    if (dir) { try { await fs.rm(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
});

function browserTest(name, fn) {
  test(name, { timeout: 120000, ...(skipReason ? { skip: skipReason } : {}) }, async t => {
    if (skipReason) return;
    await fn(t);
  });
}

/* ── 页面操作助手 ─────────────────────────────────────────────── */

async function fresh(markdown, options = {}) {
  await page.evaluate(([md, opts]) => window.__fx.fresh(md, opts), [markdown, options]);
  await waitFor(30);
}

async function snapshot() {
  return page.evaluate(() => window.__fx.snapshot());
}

async function placeholder() {
  return page.evaluate(() => window.__fx.placeholder());
}

async function cmd(action, arg) {
  return page.evaluate(([a, b]) => window.__fx.command(a, b), [action, arg]);
}

async function probe(source) {
  return page.evaluate(value => window.__fx.probe(value), source);
}

async function inspect(source) {
  return page.evaluate(value => window.__fx.inspect(value), source);
}

async function paste(text, html) {
  const result = await page.evaluate(([plain, rich]) => window.__fx.paste(plain, rich), [text, html === undefined ? null : html]);
  await waitFor(40);
  return result;
}

async function clickTool(action, arg) {
  const selector = arg === undefined
    ? `#toolbar [data-tool="${action}"]`
    : `#toolbar [data-tool="${action}"][data-arg="${arg}"]`;
  await page.locator(selector).click();
  await waitFor(50);
}

async function clickCell(index, atEnd = false) {
  const cells = page.locator('#mount .tiptap th, #mount .tiptap td');
  await cells.nth(index).click();
  await waitFor(40);
  if (atEnd) {
    await page.keyboard.press('End');
    await waitFor(20);
  }
}

async function focusEditorAtEnd() {
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  await page.keyboard.press('Control+End');
  await waitFor(20);
}

async function selectAllInEditor() {
  await page.locator('#mount .tiptap').click();
  await waitFor(25);
  await page.keyboard.press('Control+A');
  await waitFor(60);
}

async function typeText(text) {
  await page.keyboard.type(text);
  await waitFor(40);
}

async function stateNow() {
  return page.evaluate(() => {
    const states = window.__fx.states;
    return states.length ? states[states.length - 1] : null;
  });
}

async function slashState() {
  return page.evaluate(() => window.__fx.slash());
}

async function blockState() {
  return page.evaluate(() => window.__fx.block());
}

async function findState() {
  return page.evaluate(() => window.__fx.find());
}

async function outlineState() {
  return page.evaluate(() => window.__fx.outline());
}

/* ── 静态边界（不需要浏览器） ─────────────────────────────────── */

test('静态边界：vendor 仅依赖约定官方包，无 React/CSS 资源/图片扩展/网络/用户数据读写', async () => {
  const files = (await fs.readdir(vendorDir)).filter(name => name.endsWith('.js'));
  assert.ok(files.includes('vendor-entry.js'));
  const all = await Promise.all(files.map(async name => ({ name, text: await fs.readFile(path.join(vendorDir, name), 'utf8') })));
  const entry = all.find(f => f.name === 'vendor-entry.js').text;

  for (const exportName of ['createNoteEngine', 'probeNoteMarkdown', 'inspectNoteMarkdown']) {
    assert.match(entry, new RegExp(`export function ${exportName}\\b`), `vendor-entry 应具名导出 ${exportName}`);
  }
  const allowedPackages = new Set([
    '@tiptap/core', '@tiptap/starter-kit', '@tiptap/extension-table', '@tiptap/markdown',
    '@tiptap/extension-highlight', '@tiptap/extension-list', '@tiptap/pm',
  ]);
  const allowedPmSubpaths = new Set(['@tiptap/pm/state', '@tiptap/pm/tables', '@tiptap/pm/history', '@tiptap/pm/view', '@tiptap/pm/model']);
  for (const file of all) {
    const specifiers = [...file.text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]).filter(s => !s.startsWith('.'));
    for (const spec of specifiers) {
      assert.ok(allowedPackages.has(spec) || allowedPmSubpaths.has(spec), `${file.name} 不应直接依赖 ${spec}`);
    }
    assert.doesNotMatch(file.text, /\b(?:react|react-dom)\b/, `${file.name} 不应引用 React`);
    assert.doesNotMatch(file.text, /\.css['"]/, `${file.name} 不应 import CSS 文件`);
    assert.doesNotMatch(file.text, /@tiptap\/extension-image/, `${file.name} 不应安装官方 Image 扩展（图片节点由 image-node.js 自持）`);
    assert.doesNotMatch(file.text, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/, `${file.name} 不应发起网络请求`);
    assert.doesNotMatch(file.text, /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\.cookie/, `${file.name} 不应读写浏览器存储`);
    assert.doesNotMatch(file.text, /\beval\s*\(|new\s+Function\s*\(/, `${file.name} 不应执行字符串代码`);
  }
  const tsv = all.find(f => f.name === 'tsv.js').text;
  assert.match(tsv, /closeHistory\s*\(tr\)/, 'TSV 单次粘贴应使用 closeHistory 封口 undo 分组');
  assert.match(tsv, /rows\.length\s*<\s*2/, 'TSV 应要求至少 2 行');
  assert.match(tsv, /unterminated/i, 'TSV 应显式拒绝未闭合引号');
  // 代码块工具：仅扩展 StarterKit 内同一个 CodeBlock 的 addNodeView；不直接依赖
  // @tiptap/extension-code-block，也不重复声明 codeBlock schema。
  const codeBlockView = all.find(f => f.name === 'code-block-view.js');
  const codeLanguages = all.find(f => f.name === 'code-languages.js');
  assert.ok(codeBlockView, '应存在 code-block-view.js（节点视图）');
  assert.ok(codeLanguages, '应存在 code-languages.js（语言目录/搜索）');
  assert.match(codeBlockView.text, /addNodeView\s*\(\s*\)/, '应通过 addNodeView 挂载节点视图');
  assert.match(codeBlockView.text, /extension\.name\s*!==\s*'codeBlock'/, '应从 StarterKit 展开列表复用同一 codeBlock 扩展');
  assert.doesNotMatch(codeBlockView.text, /Node\.create\s*\(/, '不得重复声明 codeBlock schema');
  assert.doesNotMatch(codeBlockView.text, /@tiptap\/extension-code-block/, '不得直接 import extension-code-block');
});

/* ── 浏览器行为测试 ───────────────────────────────────────────── */

browserTest('入口与初始状态：空串合法、根节点挂载、初始 onState 一次、onChange 不因初始化触发', async () => {
  await fresh('');
  const snap = await snapshot();
  assert.equal(snap.exists, true, '应在挂载点内创建 .tiptap 根');
  assert.match(snap.rootClass, /\btiptap\b/);
  assert.match(snap.rootClass, /\bloop-note-prosemirror\b/);
  assert.equal(snap.editableAttr, 'true');
  assert.equal(snap.md, '');
  assert.deepEqual(snap.changes, [], '初始化不得触发 onChange');
  assert.ok(snap.stateCount >= 1, '创建后应补发初始 onState');
  assert.equal(snap.state.inTable, false);
  assert.equal(snap.state.tableHeader, false);
  assert.equal(snap.state.canUndo, false);
  assert.equal(snap.state.canRedo, false);
  assert.equal(snap.state.canDeleteRow, false);
  assert.equal(snap.state.editable, true);
  assert.equal(snap.state.commands.table, true);
  assert.equal(snap.state.commands.undo, false);
  assert.equal(snap.state.commands.image, true, '可编辑且不在代码块内时，插图可用（受控资源引用）');
  assert.equal(snap.state.commands.formula, true);
  assert.equal(snap.state.commands.painter, true);
  assert.equal(snap.state.commands['clear-format'], false);
  assert.equal(snap.state.commands['row-add'], false);

  await fresh('普通段落');
  const plain = await snapshot();
  assert.equal(plain.md, '普通段落');
  assert.deepEqual(plain.changes, [], '载入既有正文不得触发 onChange');
  assert.equal(plain.state.editable, true);
  assert.equal(plain.state.canUndo, false);
});

browserTest('空文档占位提示：默认中文，setTranslator 后就地切换且不改文档', async () => {
  await fresh('');
  const zh = await placeholder();
  assert.match(String(zh.variable), /输入 \/.*公式/, '空白笔记提示斜杠命令和公式入口');
  assert.equal(await page.evaluate(() => window.__fx.setTranslator(function (key) {
    return key === 'note.editor.placeholder' ? 'Start anywhere EN' : key;
  })), true);
  const en = await placeholder();
  assert.match(String(en.variable), /Start anywhere EN/, '切换翻译函数后占位文案应就地更新');
  assert.equal((await snapshot()).md, '');
});

browserTest('工具栏行内格式：真实按钮点击包裹/取消选中文字；undo/redo 只通过真实 docChanged 回调', async () => {
  await fresh('学习进程与线程');
  await selectAllInEditor();
  assert.equal((await snapshot()).selectionText, '学习进程与线程', '前置条件：Ctrl+A 应选中全文');
  await clickTool('bold');
  let snap = await snapshot();
  assert.equal(snap.md, '**学习进程与线程**');
  assert.equal(snap.changes.length, 1);
  assert.equal(snap.state.canUndo, true);
  assert.equal(snap.activeInRoot, true, '按钮点击后编辑器应仍持有键盘焦点');
  assert.equal(await probe(snap.md), snap.md, 'Bold 结果应为 probe 严格定点');

  await clickTool('bold');
  snap = await snapshot();
  assert.equal(snap.md, '学习进程与线程', '同一选区再点粗体应取消');
  assert.equal(snap.changes.length, 2);

  await clickTool('undo');
  snap = await snapshot();
  assert.equal(snap.md, '**学习进程与线程**', '撤销应回到加粗状态');
  assert.equal(snap.state.canRedo, true);
  await clickTool('redo');
  snap = await snapshot();
  assert.equal(snap.md, '学习进程与线程', '重做应回到取消加粗状态');

  const cases = [
    ['italic', '文字', '*文字*'],
    ['underline', '文字', '<u>文字</u>'],
    ['strike', '文字', '~~文字~~'],
    ['highlight', '文字', '==文字=='],
    ['code', '文字', '`文字`'],
  ];
  for (const [action, source, expected] of cases) {
    await fresh(source);
    await selectAllInEditor();
    await clickTool(action);
    const s = await snapshot();
    assert.equal(s.md, expected, `${action} 输出`);
    assert.equal(s.changes.length, 1, `${action} 应触发一次 onChange`);
    assert.equal(await probe(s.md), s.md, `${action} 结果应为严格定点`);
  }
});

browserTest('块级工具栏：标题/正文/引用/列表/待办/代码块/分隔线（真实按钮）', async () => {
  await fresh('标题');
  await selectAllInEditor();
  await clickTool('heading', 2);
  let snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '## 标题');
  assert.equal(snap.state.commands.heading, true);
  await clickTool('heading', 2);
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '标题', '再次点击 H2 应切回正文');
  await clickTool('heading', 1);
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '# 标题');
  await clickTool('heading', 0);
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '标题', '正文按钮应去掉标题');
  assert.equal(await probe(snap.md), snap.md);

  await fresh('引用文字');
  await selectAllInEditor();
  await clickTool('quote');
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '> 引用文字');
  await clickTool('quote');
  assert.equal((await snapshot()).md.trimEnd(), '引用文字', '再次点击引用应取消');

  for (const [action, expected] of [['ul', '- 甲'], ['ol', '1. 甲'], ['task', '- [ ] 甲']]) {
    await fresh('甲');
    await selectAllInEditor();
    await clickTool(action);
    const s = await snapshot();
    assert.equal(s.md.trimEnd(), expected, `${action} 输出`);
    assert.equal(await probe(s.md), s.md, `${action} 结果应为严格定点`);
    await clickTool(action);
    const off = await snapshot();
    assert.equal(off.md.trimEnd(), '甲', `${action} 再点应取消列表`);
  }

  await fresh('代码');
  await selectAllInEditor();
  await clickTool('codeblock');
  snap = await snapshot();
  assert.match(snap.md, /^```\n代码\n```/m, 'codeblock 应生成围栏代码块');
  assert.equal(await probe(snap.md), snap.md);
  await selectAllInEditor();
  snap = await snapshot();
  assert.equal(snap.state.commands.codeblock, true, '代码块内“代码块”按钮应保持可用（用于退出）');
  await clickTool('codeblock');
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '代码', '再次点击代码块应退出代码块');
  assert.equal(await probe(snap.md), snap.md);

  await fresh('前文');
  await focusEditorAtEnd();
  await clickTool('hr');
  snap = await snapshot();
  assert.match(snap.md, /前文/);
  assert.match(snap.md, /(?:^|\n)(?:---|\*\*\*|___)(?:\n|$)/, 'hr 应生成分隔线');
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('缩进/反缩进：列表与待办项嵌套、恢复；块级列表以外返回 false', async () => {
  // 无序列表：点第二项文字，End，缩进。
  await fresh('- 一\n- 二');
  await page.locator('#mount .tiptap li', { hasText: '二' }).click();
  await waitFor(40);
  await page.keyboard.press('End');
  await waitFor(20);
  assert.equal(await cmd('indent'), true);
  let snap = await snapshot();
  assert.match(snap.md, /- 一\n  - 二/, '无序列表第二项应缩进为其子项');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal(await cmd('outdent'), true);
  snap = await snapshot();
  assert.match(snap.md, /^- 一\n- 二/m, '反缩进应恢复平级');

  // 待办列表：同样可缩进/反缩进。
  await fresh('- [ ] 一\n- [ ] 二');
  await page.locator('#mount .tiptap li', { hasText: '二' }).click();
  await waitFor(40);
  await page.keyboard.press('End');
  await waitFor(20);
  assert.equal((await stateNow()).commands.indent, true);
  assert.equal(await cmd('indent'), true);
  snap = await snapshot();
  assert.match(snap.md, /- \[ \] 一\n  - \[ \] 二/, '待办项应可缩进');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal(await cmd('outdent'), true);
  assert.match((await snapshot()).md, /^- \[ \] 一\n- \[ \] 二/m);

  // 普通段落不是列表：缩进/反缩进不能生效。
  await fresh('普通段落');
  await focusEditorAtEnd();
  assert.equal(await cmd('indent'), false);
  assert.equal(await cmd('outdent'), false);
  assert.equal((await snapshot()).md, '普通段落');
});

browserTest('链接：选中文字加链接、空选区插入“链接文字”、非法/不安全 URL 拒绝、image 显式不支持', async () => {
  await fresh('学习进程与线程');
  await selectAllInEditor();
  assert.equal(await cmd('link', 'https://example.org/p'), true);
  let snap = await snapshot();
  assert.equal(snap.md, '[学习进程与线程](https://example.org/p)');
  assert.deepEqual(snap.links, [{ href: 'https://example.org/p', text: '学习进程与线程' }]);
  assert.match(snap.html, /rel="noopener noreferrer nofollow"/);
  assert.equal(snap.activeInRoot, true, 'link 命令成功后应回到编辑器焦点');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);
  assert.equal((await inspect(snap.md)).byteIdentical, true);

  await fresh('');
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  assert.equal(await cmd('link', 'https://example.org/a'), true);
  snap = await snapshot();
  assert.equal(snap.md, '[链接文字](https://example.org/a)');
  assert.deepEqual(snap.links, [{ href: 'https://example.org/a', text: '链接文字' }]);
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.state.commands.link, true);
  assert.equal(await probe(snap.md), snap.md);

  // 光标已在链接内：更新整段链接 href。
  await fresh('[旧](https://example.org/old)');
  await selectAllInEditor();
  assert.equal(await cmd('link', 'https://example.org/new'), true);
  snap = await snapshot();
  assert.equal(snap.md, '[旧](https://example.org/new)');
  assert.deepEqual(snap.links, [{ href: 'https://example.org/new', text: '旧' }]);

  // 括号 URL 会被规范化（百分号编码），保证 markdown 链接语法稳定。
  await fresh('文字');
  await selectAllInEditor();
  assert.equal(await cmd('link', 'https://example.org/a(b)'), true);
  snap = await snapshot();
  assert.equal(snap.md, '[文字](https://example.org/a%28b%29)');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);

  // 非法/不安全 URL：一律 false、不改文档、不生成 anchor。
  const badUrls = ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'https://', 'not a url', '', 123, null];
  await fresh('文字');
  await selectAllInEditor();
  for (const value of badUrls) {
    const label = String(value);
    assert.equal(await cmd('link', value), false, `非法 URL 应拒绝：${label}`);
    const s = await snapshot();
    assert.equal(s.md, '文字', `拒绝后文档不变：${label}`);
    assert.equal(s.links.length, 0);
    assert.deepEqual(s.changes, []);
  }

  // image：只接受笔记库受控引用或 data URL；外链/裸串仍然拒绝，未知 action 不抛错。
  assert.equal(await cmd('image', 'https://example.org/x.png'), false);
  assert.equal(await cmd('not-a-real-action'), false);
  assert.equal(await cmd('link'), false);
  snap = await snapshot();
  assert.equal(snap.md, '文字');
  assert.equal(snap.images, 0);
  assert.deepEqual(snap.changes, []);
});

browserTest('图片：受控资源引用严格定点往返、仅显示时用 data URL、外链仍回退原文', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const REF = '![示意图](deepstudy-asset:r-abc)';

  // 1) 存储态往返：短引用逐字不变。
  assert.equal(await probe(REF), REF);
  const info = await inspect(REF);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 2) 载入：DOM 里画的是 data URL，getMarkdown 仍是短引用（不把 base64 写进 .md）。
  await fresh(REF, { assets: { 'r-abc': PNG } });
  let imgs = await page.evaluate(() => window.__fx.images());
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].src, PNG);
  assert.equal(imgs[0].alt, '示意图');
  assert.match(imgs[0].cls, /loop-note-image/);
  assert.equal((await snapshot()).md, REF);
  assert.deepEqual((await snapshot()).changes, [], '载入不应触发 onChange');

  // 3) 插入：命令拿短引用，保存形态仍是原来的短引用。
  await fresh('', { assets: { 'r-abc': PNG } });
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  assert.equal(await cmd('image', 'deepstudy-asset:r-abc'), true);
  let snap = await snapshot();
  assert.equal(snap.images, 1);
  assert.equal(snap.md, '![](deepstudy-asset:r-abc)', '没有 alt 时序列化为空 alt，不臆造文字');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);

  // 4) 资源表里没有的引用不插（避免破图），非法 id / 外链 / 裸串也不插。
  await fresh('', { assets: {} });
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  assert.equal(await cmd('image', 'deepstudy-asset:r-missing'), false);
  assert.equal(await cmd('image', 'deepstudy-asset:R-ABC'), false);
  assert.equal(await cmd('image', 'https://example.org/a.png'), false);
  assert.equal(await cmd('image', 'a.png'), false);
  snap = await snapshot();
  assert.equal(snap.md, '');
  assert.equal(snap.images, 0);

  // 5) 外链图片仍判不稳：界面会回退原文，不静默丢 URL。
  const external = await inspect('![图](https://example.org/a.png)');
  assert.equal(external.stable, false);
  assert.ok(external.reasons.includes('image'));
  assert.equal(await page.evaluate(() => window.__fx.tryFresh('![图](https://example.org/a.png)').ok), false);
});

browserTest('公式中的不等式不被当作 HTML，公式外危险内容继续拒绝', async () => {
  const valid = '若 $0<x>1$，则 $x>1$';
  assert.equal((await inspect(valid)).stable, true);
  await fresh(valid);
  assert.equal(await page.locator('#mount .loop-note-formula').count(), 2);
  assert.equal((await snapshot()).md, valid);
  for (const suffix of ['<img src="https://example.org/a">', '[x](javascript:alert(1))', '<iframe></iframe>']) {
    assert.equal((await inspect(valid + suffix)).stable, false, suffix);
  }
});

browserTest('保存前对照当前编辑器的公式内容和排列方式，字面可重开不等于数学节点相同', async () => {
  await fresh('前 $x$ 后');
  const check = source => page.evaluate(value => window.__fx.engine.inspectNoteMarkdown(value), source);
  assert.equal((await check('前 $x$ 后')).stable, true);
  for (const changed of ['前 x 后', '前 $y$ 后', '前 $$x$$ 后', '前 $x$ 后 $x$']) {
    assert.equal((await inspect(changed)).stable, true);
    assert.equal((await check(changed)).stable, false, changed);
  }
});

browserTest('样式状态由选区决定，单次格式刷可切为连续，清除后一次撤销恢复', async () => {
  await fresh('**平衡条件**');
  await page.locator('#mount .tiptap').focus();
  await page.keyboard.press('Control+a');
  assert.equal((await snapshot()).state.active.bold, true);
  assert.equal(await cmd('painter', 'once'), true);
  assert.equal((await snapshot()).state.painter, 'once');
  assert.equal(await cmd('painter', 'locked'), true);
  assert.equal((await snapshot()).state.painter, 'locked');
  await page.keyboard.press('Escape');
  assert.equal((await snapshot()).state.painter, '');
  assert.equal(await cmd('clear-format'), true);
  assert.equal((await snapshot()).md, '平衡条件');
  assert.equal(await cmd('undo'), true);
  assert.equal((await snapshot()).md, '**平衡条件**');
});

browserTest('同一张图的不同资源 ID 分别保留，编辑文字和再插图不串引用', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const original = '![甲](deepstudy-asset:ref-a) 和 ![乙](deepstudy-asset:ref-b)';
  await fresh(original, { assets: { 'ref-a': png, 'ref-b': png } });
  assert.deepEqual((await page.evaluate(() => window.__fx.images())).map(img => img.src), [png,png]);
  assert.equal((await snapshot()).md, original);
  await page.locator('#mount .tiptap').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('正文');
  assert.equal(await cmd('image', 'deepstudy-asset:ref-a'), true);
  const snap = await snapshot();
  assert.equal(snap.md, original + '正文![](deepstudy-asset:ref-a)');
  assert.equal(snap.changes.at(-1), snap.md);
});

browserTest('表格列对齐：整列写入 GFM 对齐标记并可定点往返；表内 Shift+Enter 不制造硬换行', async () => {
  await fresh('');
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  assert.equal(await cmd('table'), true);
  await waitFor(40);

  // 光标落在表头首格：整列居中 → 分隔行写成 :---:
  assert.equal(await cmd('table-align', 'center'), true);
  let snap = await snapshot();
  assert.match(snap.md, /\|\s*:-+:\s*\|\s*-+\s*\|/, '第一列应写成 :---:');
  let info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 第二列右对齐 → ---:
  await clickCell(1);
  assert.equal(await cmd('table-align', 'right'), true);
  snap = await snapshot();
  assert.match(snap.md, /\|\s*:-+:\s*\|\s*-+:\s*\|/, '第二列应写成 ---:');
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 清除对齐只影响光标所在列：第二列回到 ---，第一列仍是 :---:
  assert.equal(await cmd('table-align', ''), true);
  snap = await snapshot();
  assert.match(snap.md, /\|\s*:-+:\s*\|\s*-+\s*\|/, '清除只作用于当前列');
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 表内 Shift+Enter：hardBreak 会写成「两空格+换行」，直接劈开 GFM 表格行，必须拦住。
  const before = (await snapshot()).md;
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await waitFor(30);
  assert.equal((await snapshot()).md, before, '表内 Shift+Enter 不得产生硬换行');
});

browserTest('只读模式：setEditable(false) 后键盘与所有 JS 命令都不能改文档；恢复后可用；标题/选区命令可用性随状态更新', async () => {
  await fresh('只读正文');
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  await page.keyboard.press('End');
  await typeText('甲');
  let snap = await snapshot();
  assert.equal(snap.md, '只读正文甲');
  assert.equal(snap.state.canUndo, true);

  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.editableAttr, 'false');
  assert.equal(snap.state.editable, false);
  assert.equal(snap.state.canUndo, false, '只读时 canUndo 应为 false');
  assert.equal(snap.state.canRedo, false);
  for (const action of ['undo', 'redo', 'bold', 'italic', 'underline', 'strike', 'highlight', 'code', 'heading', 'quote', 'ul', 'ol', 'indent', 'outdent', 'codeblock', 'hr', 'table', 'task', 'link', 'row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete', 'image']) {
    const arg = action === 'heading' ? 1 : action === 'link' ? 'https://example.org/x' : undefined;
    assert.equal(await cmd(action, arg), false, `只读时 ${action} 应返回 false`);
  }
  const beforeChanges = snap.changes.length;
  await page.keyboard.type('乙');
  await page.keyboard.press('Control+B');
  await page.keyboard.press('Control+Z');
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.md, '只读正文甲', '只读时键盘输入/快捷键不能改文档');
  assert.equal(snap.changes.length, beforeChanges);
  assert.equal(snap.state.editable, false);

  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.editableAttr, 'true');
  assert.equal(snap.state.editable, true);
  assert.equal(snap.state.commands.bold, true);
  await page.locator('#mount .tiptap').click();
  await page.keyboard.press('End');
  await typeText('丙');
  snap = await snapshot();
  assert.equal(snap.md, '只读正文甲丙');
  assert.ok(snap.changes.length > beforeChanges);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('只读模式：待办复选框点击不能改 Markdown；恢复可编辑后可勾选', async () => {
  await fresh('- [ ] 待办');
  const checkbox = page.locator('#mount .tiptap input[type="checkbox"]');
  assert.equal(await checkbox.count(), 1);
  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(30);
  const before = await snapshot();
  await checkbox.click();
  await waitFor(50);
  let snap = await snapshot();
  assert.equal(snap.md, before.md, '只读时勾选复选框不得改变正文');
  assert.equal(snap.changes.length, 0);
  assert.equal(await checkbox.isChecked(), false);

  await page.evaluate(() => window.__fx.setEditable(true));
  await waitFor(40);
  await checkbox.click();
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.md, '- [x] 待办');
  assert.equal(snap.changes.length, 1);
  assert.equal(await checkbox.isChecked(), true);
  assert.equal(await probe(snap.md), snap.md);
});

/* ── 表格核心 ─────────────────────────────────────────────────── */

const EMPTY_TABLE_MD = '\n|     |     |\n| --- | --- |\n|     |     |\n\n\n';

browserTest('表格：工具栏插入 2×2 空表（带表头、无预填文字、首格可输入、表后继续写、保存重开严格定点）', async () => {
  await fresh('');
  await clickTool('table');
  let snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2, '应插入 2 行');
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD'], '首行应为表头，其余为表体');
  assert.deepEqual(snap.cells, ['', '', '', ''], '四个单元格必须全空，不预填任何文字');
  for (const html of snap.cellHtmls) {
    assert.match(html, /^<p>(?:<br class="ProseMirror-trailingBreak">)?<\/p>$/, '空单元格只能有 ProseMirror 的光标占位 br，不得有预填文本');
  }
  assert.deepEqual(snap.cells, ['', '', '', ''], '单元格 textContent 必须为空');
  assert.equal(snap.anchorCellIndex, 0, '插入后选区/光标应在首格');
  assert.equal(snap.anchorCellTag, 'TH');
  assert.equal(snap.activeInRoot, true, '插入后编辑器应持有键盘焦点');
  assert.equal(snap.md, EMPTY_TABLE_MD, '空表 Markdown 形状');
  assert.equal(snap.changes.length, 1);
  assert.equal(snap.state.inTable, true);
  assert.equal(snap.state.tableHeader, true);
  assert.equal(snap.state.canDeleteRow, false, '表头行不能删');
  assert.equal(snap.state.commands['row-add'], true);
  assert.equal(snap.state.commands['row-delete'], false);
  assert.equal(snap.state.commands['column-add'], true);
  assert.equal(snap.state.commands['column-delete'], true);
  assert.equal(snap.state.commands['table-delete'], true);
  assert.equal(await probe(snap.md), snap.md, '空表产物必须是 probe 严格定点');
  let info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true, '新空表应可严格入场');
  assert.deepEqual(info.reasons, []);

  // 不点击任何单元格，直接键入应落到首格。
  await typeText('A1首格');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['A1首格', '', '', ''], '直接键入只落到首格，其他格保持空');
  assert.equal(snap.anchorCellIndex, 0);
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2, '键入不应把空表撑成 3 行');
  assert.equal(await probe(snap.md), snap.md, '键入后仍应严格定点');
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 表后继续写：点表格后的段落（TrailingNode 自动补的那个），不改动表格。
  const trailing = page.locator('#mount .tiptap > p').last();
  await trailing.click();
  await waitFor(30);
  await typeText('表后继续写');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['A1首格', '', '', ''], '表后输入不得改动表格');
  assert.equal(snap.rows.length, 2);
  assert.ok(snap.md.endsWith('表后继续写'), 'Markdown 应以表后段落结尾');
  assert.equal(snap.state.inTable, false, '光标在表后段落，inTable 应为 false');
  assert.equal(await probe(snap.md), snap.md);

  // 保存 → 重开：严格定点，仍是 2×2 空表 + 首格内容。
  const saved = snap.md;
  await fresh(saved);
  snap = await snapshot();
  assert.equal(snap.md, saved, '重开后 getMarkdown 应逐字等于保存值');
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.deepEqual(snap.cells, ['A1首格', '', '', '']);
  assert.equal((await inspect(saved)).stable, true);
  assert.equal((await inspect(saved)).byteIdentical, true);
  await clickCell(0, true);
  await typeText('续写');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['A1首格续写', '', '', '']);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('表格：标题里插表放到标题之后（不劈开标题）；列表/待办/代码块内插表安全返回 false', async () => {
  await fresh('# 标题\n\n正文');
  await page.locator('#mount .tiptap h1').click();
  await page.keyboard.press('End');
  await waitFor(20);
  assert.equal(await cmd('table'), true);
  let snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(await page.locator('#mount .tiptap h1').count(), 1, '标题不应被拆成两个');
  assert.equal(await page.locator('#mount .tiptap h1').first().textContent(), '标题');
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(snap.anchorCellIndex, 0);
  assert.ok(snap.md.startsWith('# 标题'), '标题应原样保留在表格前');
  assert.equal(await probe(snap.md), snap.md);

  for (const [source, selector] of [
    ['- 列表项', '#mount .tiptap li'],
    ['- [ ] 待办项', '#mount .tiptap li'],
    ['```\nconst a = 1;\n```', '#mount .tiptap pre'],
  ]) {
    await fresh(source);
    await page.locator(selector).first().click();
    await waitFor(30);
    const before = await snapshot();
    assert.equal(await cmd('table'), false, `容器内插表应返回 false：${source.slice(0, 10)}`);
    const after = await snapshot();
    assert.equal(after.tables, 0);
    assert.equal(after.md, before.md);
    assert.deepEqual(after.changes, []);
  }
});

browserTest('表格插入位置：段中/段尾插表不丢前后文字，仍为 2×2 空表、首格可输入、严格定点', async () => {
  // 段中：光标在“前面文字”和“后面”之间插表，两侧文字保留。
  await fresh('前面文字后面');
  await page.locator('#mount .tiptap p').click();
  await waitFor(30);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await waitFor(30);
  assert.equal(await cmd('table'), true);
  let snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(snap.anchorCellIndex, 0);
  assert.ok(snap.md.includes('前面文字'), '光标前文字应保留');
  assert.ok(snap.md.includes('后面'), '光标后文字应保留');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);
  await typeText('A1');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['A1', '', '', '']);
  assert.equal(await probe(snap.md), snap.md);

  // 段尾：文档末尾的普通段落后插表；表格落末位时自动补表后段落，Escape 可直接写。
  await fresh('只有前面');
  await page.locator('#mount .tiptap p').click();
  await waitFor(30);
  await page.keyboard.press('End');
  await waitFor(20);
  assert.equal(await cmd('table'), true);
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(snap.anchorCellIndex, 0);
  assert.ok(snap.md.includes('只有前面'), '段尾插表不得删掉原段落');
  assert.equal(await probe(snap.md), snap.md);
  assert.ok((await page.locator('#mount .tiptap > p').count()) >= 2, '表格后应有可点击的段落');
  await page.keyboard.press('Escape');
  await waitFor(40);
  await typeText('表后');
  snap = await snapshot();
  assert.ok(snap.md.endsWith('表后'));
  assert.ok(snap.md.includes('只有前面'));
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('Ctrl+A 全选后插表：保留全部原文并在文末安全插入 2×2 空表；文末为列表/代码块/表格/标题也安全', async () => {
  // 普通两段：AllSelection 的 to=doc.content.size 不能被 TextSelection.create 使用；
  // 必须保留两段原文，把表放在文末，光标落新表首格。
  await fresh('第一段\n\n第二段');
  await selectAllInEditor();
  const beforeAll = await snapshot();
  assert.ok(beforeAll.selectionText.includes('第一段') && beforeAll.selectionText.includes('第二段'));
  await clickTool('table');
  let snap = await snapshot();
  assert.equal(snap.tables, 1, '全选后应插入 1 张表（不能抛错/静默失败）');
  assert.deepEqual(snap.cells, ['', '', '', ''], '新表必须全空');
  assert.equal(snap.anchorCellIndex, 0, '光标应落新表首格');
  assert.equal(snap.activeInRoot, true);
  assert.ok(snap.md.includes('第一段') && snap.md.includes('第二段'), '全选原文必须完整保留');
  assert.ok(snap.md.indexOf('第一段') < snap.md.indexOf('|'), '原文应保留在表格前');
  assert.ok(snap.md.indexOf('第二段') < snap.md.indexOf('|'), '第二段也应保留在表格前');
  assert.equal(snap.changes.length, 1, '全选 + 插表只应有插入表这一次真实 docChanged');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).byteIdentical, true);
  await typeText('末尾新表');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['末尾新表', '', '', '']);
  assert.equal(await probe(snap.md), snap.md);

  // 文末是列表：不能把表塞进列表/删掉列表；插到文档末尾，列表原文保留。
  await fresh('- 一\n- 二');
  await selectAllInEditor();
  await clickTool('table');
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(snap.anchorCellIndex, 0);
  assert.ok(snap.md.includes('- 一') && snap.md.includes('- 二'), '列表原文必须保留');
  assert.ok(snap.md.indexOf('- 二') < snap.md.indexOf('|'), '表应位于列表之后');
  assert.ok((await page.locator('#mount .tiptap li').count()) >= 2, '列表项仍应存在');
  assert.equal(await probe(snap.md), snap.md);

  // 文末是代码块：不把表塞进代码块，不删代码内容。
  await fresh('```\nconst a = 1;\n```');
  await selectAllInEditor();
  await clickTool('table');
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.ok(snap.md.includes('const a = 1;'), '代码内容必须保留');
  assert.ok(snap.md.indexOf('const a = 1;') < snap.md.indexOf('|'), '表应位于代码块之后');
  assert.equal(await page.locator('#mount .tiptap pre').count(), 1);
  assert.equal(await probe(snap.md), snap.md);

  // 文末已是表格：不放两个相邻表（Tiptap 序列化会非定点/空段落会变 &nbsp;）——
  // 明确拒绝插入，原表与原文完全不变；随后可在表格前/段落处安全插入。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await selectAllInEditor();
  await clickTool('table');
  snap = await snapshot();
  assert.equal(snap.tables, 1, '文末是表格时不追加相邻表');
  assert.deepEqual(snap.cells, ['H1', 'H2', 'A', 'B'], '旧表单元格必须原样保留');
  assert.deepEqual(snap.changes, [], '被拒绝的插表不应改变文档/触发 onChange');
  assert.equal(snap.lastCommand.action, 'table');
  assert.equal(snap.lastCommand.ret, false, '应明确返回 false 而不是生成非定点表');
  assert.equal(await probe(snap.md), snap.md, '原表仍是严格定点');
  assert.equal((await inspect(snap.md)).byteIdentical, true);

  // 光标在普通段落末尾、其后还有段落再接旧表：新表与旧表之间隔着“后文”，不相邻，安全。
  await fresh('前文\n\n后文\n\n| H1 | H2 |\n| --- | --- |\n| A | B |');
  await page.locator('#mount .tiptap > p').first().click();
  await page.keyboard.press('End');
  await waitFor(30);
  assert.equal(await cmd('table'), true, '新表与旧表之间隔着后文段落，应正常插入');
  snap = await snapshot();
  assert.equal(snap.tables, 2);
  assert.deepEqual(snap.cells.slice(0, 4), ['', '', '', ''], '新表 2×2 全空');
  assert.deepEqual(snap.cells.slice(4, 8), ['H1', 'H2', 'A', 'B'], '旧表保留');
  assert.ok(
    snap.md.indexOf('前文') < snap.md.indexOf('|     |')
    && snap.md.indexOf('|     |') < snap.md.indexOf('后文')
    && snap.md.indexOf('后文') < snap.md.indexOf('| H1'),
    '新表应位于前文与后文之间，与旧表隔着后文，不相邻',
  );
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).byteIdentical, true);

  // 文末是标题：全选后表应放到标题之后，不删除/不劈开标题。
  await fresh('# 标题');
  await selectAllInEditor();
  await clickTool('table');
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(await page.locator('#mount .tiptap h1').count(), 1);
  assert.equal(await page.locator('#mount .tiptap h1').textContent(), '标题');
  assert.ok(snap.md.indexOf('# 标题') < snap.md.indexOf('|'), '标题应保留在表格前');
  assert.deepEqual(snap.cells, ['', '', '', '']);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('表格键盘：末格 Tab 原生新增正文行并落在新行首格；Escape 跳到表后段落（不困住用户）', async () => {
  await fresh('');
  await clickTool('table');
  await clickCell(3); // 右下角末格
  assert.equal((await snapshot()).anchorCellIndex, 3);
  await page.keyboard.press('Tab');
  await waitFor(60);
  let snap = await snapshot();
  assert.equal(snap.rows.length, 3, '末格 Tab 应新增一行');
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD', 'TD', 'TD'], '新增行必须是正文行（td）');
  assert.equal(snap.anchorCellIndex, 4, '光标应落到新行首格');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.state.inTable, true);
  assert.equal(snap.state.tableHeader, false);
  assert.equal(snap.state.canDeleteRow, true);
  assert.equal(snap.state.commands['row-delete'], true);
  await typeText('新行');
  snap = await snapshot();
  assert.deepEqual(snap.cells, ['', '', '', '', '新行', '']);
  assert.equal(await probe(snap.md), snap.md);

  // 从表内 Escape：光标移到表后段落，可继续写，表格不动。
  await page.keyboard.press('Escape');
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.anchorCellIndex, -1, 'Escape 后光标应离开表格');
  assert.equal(snap.anchorInRoot, true);
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.state.inTable, false);
  assert.equal(snap.state.commands['row-add'], false);
  await typeText('表后继续');
  snap = await snapshot();
  assert.ok(snap.md.endsWith('表后继续'), 'Escape 后可直接在表后段落输入');
  assert.equal(snap.rows.length, 3, 'Escape + 表后输入不得改动表格行数');
  assert.deepEqual(snap.cells, ['', '', '', '', '新行', '']);
  assert.equal(await probe(snap.md), snap.md);

  // 表后有既有段落时，Escape 也应落到该段开头。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |\n\n后文');
  await clickCell(2);
  await page.keyboard.press('Escape');
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.anchorCellIndex, -1);
  assert.equal(snap.anchorInRoot, true);
  await typeText('前插');
  snap = await snapshot();
  assert.ok(snap.md.includes('前插后文'), 'Escape 应把光标放到表后既有段落的开头');
  assert.equal(snap.tables, 1);
  assert.deepEqual(snap.cells, ['H1', 'H2', 'A', 'B']);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('表格行操作：表头行禁止删除（保 GFM）；加行落在当前行后并可直接输入；正文行可删到仅表头且稳定重开', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0); // 表头 H1
  let snap = await snapshot();
  assert.equal(snap.state.inTable, true);
  assert.equal(snap.state.tableHeader, true);
  assert.equal(snap.state.canDeleteRow, false);
  assert.equal(snap.state.commands['row-delete'], false);
  const beforeHeaderDelete = snap.md;
  const changesBefore = snap.changes.length;
  assert.equal(await cmd('row-delete'), false, '在表头行调用 row-delete 必须返回 false');
  await clickTool('row-delete'); // 真实按钮路径：引擎也拒绝
  snap = await snapshot();
  assert.equal(snap.md, beforeHeaderDelete, '表头行禁止删除，Markdown 必须原样');
  assert.equal(snap.changes.length, changesBefore, '被阻止的删除不应触发 onChange');
  assert.deepEqual(snap.rows, [['TH:H1', 'TH:H2'], ['TD:A', 'TD:B']]);
  assert.equal(snap.tables, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 表头行加行：新行在表头之后，正文类型，光标落到新行首格。
  assert.equal(await cmd('row-add'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.rows.length, 3);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD', 'TD', 'TD']);
  assert.equal(snap.anchorCellIndex, 2, '加行后光标应在新行首格');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.state.tableHeader, false);
  assert.equal(snap.state.canDeleteRow, true);
  assert.equal(await probe(snap.md), snap.md);
  await typeText('新行');
  snap = await snapshot();
  assert.deepEqual(snap.rows, [['TH:H1', 'TH:H2'], ['TD:新行', 'TD:'], ['TD:A', 'TD:B']]);

  // 新行上删行：只删当前正文行；随后表恢复 2 行。
  assert.equal(await cmd('row-delete'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.deepEqual(snap.rows, [['TH:H1', 'TH:H2'], ['TD:A', 'TD:B']]);
  assert.equal(await probe(snap.md), snap.md);

  // 删掉唯一正文行 → 仅表头表；仍是 GFM 定点，可重开。
  await clickCell(2); // A（正文行）
  assert.equal(await cmd('row-delete'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.rows.length, 1, '正文行可被删，仅剩表头行');
  assert.deepEqual(snap.cellTags, ['TH', 'TH']);
  assert.equal(snap.state.tableHeader, true);
  assert.equal(snap.state.canDeleteRow, false);
  assert.equal(await probe(snap.md), snap.md, '仅表头表必须是定点（不能重开长高）');
  const headerOnly = snap.md;
  assert.equal(await cmd('row-delete'), false, '仅表头行时再次删行仍应拒绝');
  assert.equal((await snapshot()).md, headerOnly);
  await fresh(headerOnly);
  snap = await snapshot();
  assert.equal(snap.rows.length, 1, '仅表头表重开仍为 1 行，不补空表体');
  assert.deepEqual(snap.cells, ['H1', 'H2']);
  assert.equal(snap.md, headerOnly);
});

browserTest('表格列操作：加列在当前列右侧并可直接输入；删列不允许删最后一列；删表及撤销恢复', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0);
  assert.equal(await cmd('column-add'), true);
  await waitFor(40);
  let snap = await snapshot();
  assert.equal(snap.rows[0].length, 3);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TH', 'TD', 'TD', 'TD']);
  assert.equal(snap.anchorCellIndex, 1, '加列后光标应在新列当前行格');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.state.tableHeader, true);
  assert.equal(snap.state.canDeleteColumn, true);
  assert.equal(await probe(snap.md), snap.md);
  await typeText('新列');
  snap = await snapshot();
  assert.deepEqual(snap.rows[0], ['TH:H1', 'TH:新列', 'TH:H2']);
  assert.deepEqual(snap.rows[1], ['TD:A', 'TD:', 'TD:B']);

  // 当前在新列（中间列）：删列只删中间列，列数回到 2。
  assert.equal(await cmd('column-delete'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.deepEqual(snap.rows, [['TH:H1', 'TH:H2'], ['TD:A', 'TD:B']]);
  assert.equal(await probe(snap.md), snap.md);

  // 只有 1 列时：column-delete 必须返回 false（不能删掉所有列），undo 仍可用。
  await fresh('| H1 |\n| --- |\n| A |');
  await clickCell(0);
  snap = await snapshot();
  assert.equal(snap.state.canDeleteColumn, false);
  assert.equal(snap.state.commands['column-delete'], false);
  const oneCol = snap.md;
  assert.equal(await cmd('column-delete'), false);
  snap = await snapshot();
  assert.equal(snap.md, oneCol);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.rows[0].length, 1);
  assert.equal(snap.changes.length, 0);

  // 2 列：连续删两次，第一次成功变 1 列，第二次拒绝。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(1);
  assert.equal(await cmd('column-delete'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.rows[0].length, 1);
  assert.deepEqual(snap.cells, ['H1', 'A']);
  assert.equal(snap.state.canDeleteColumn, false);
  assert.equal(await cmd('column-delete'), false);
  assert.equal((await snapshot()).rows[0].length, 1);

  // 删除整张表：前后段落保留；一次 undo 恢复 2×2 表；此时表外表格命令全部 false。
  await fresh('前文\n\n| H1 | H2 |\n| --- | --- |\n| A | B |\n\n后文');
  await clickCell(2);
  assert.equal(await cmd('table-delete'), true);
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.tables, 0);
  assert.equal(snap.rows.length, 0);
  assert.equal(snap.md, '前文\n\n后文');
  assert.equal(snap.state.inTable, false);
  assert.equal(snap.state.commands['row-add'], false);
  assert.equal(snap.state.commands['table-delete'], false);
  assert.equal(await probe(snap.md), snap.md);
  for (const action of ['row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete']) {
    assert.equal(await cmd(action), false, `表外 ${action} 必须安全返回 false`);
  }
  assert.equal((await snapshot()).md, '前文\n\n后文');
  assert.equal(await cmd('undo'), true);
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.tables, 1, 'undo 应恢复整张表');
  assert.deepEqual(snap.cells, ['H1', 'H2', 'A', 'B']);
  assert.ok(snap.md.includes('前文') && snap.md.includes('后文'));
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('表格单元格只允许行内格式：块级格式在表内返回 false；行内粗体/链接可用；表外表格命令安全 false', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2);
  const before = await snapshot();
  for (const [action, arg] of [['heading', 2], ['quote'], ['ul'], ['ol'], ['task'], ['codeblock'], ['hr'], ['table'], ['indent'], ['outdent']]) {
    assert.equal(await cmd(action, arg), false, `表内 ${action} 应被阻止`);
  }
  let snap = await snapshot();
  assert.equal(snap.md, before.md, '被阻止的块级格式不得改动表格');
  assert.equal(snap.changes.length, 0);
  assert.equal(snap.state.commands.heading, false);
  assert.equal(snap.state.commands.quote, false);
  assert.equal(snap.state.commands.ul, false);
  assert.equal(snap.state.commands.ol, false);
  assert.equal(snap.state.commands.task, false);
  assert.equal(snap.state.commands.codeblock, false);
  assert.equal(snap.state.commands.hr, false);
  assert.equal(snap.state.commands.table, false);
  assert.equal(snap.state.commands.bold, true);
  assert.equal(snap.state.commands.link, true);
  assert.equal(snap.state.commands['row-add'], true);

  // 行内粗体：真实选中单元格里的 A 再点工具栏 B。
  await clickCell(2, true);
  await page.keyboard.press('Shift+Home');
  await waitFor(30);
  await clickTool('bold');
  snap = await snapshot();
  assert.match(snap.cells[2], /^A$/, '单元格文本仍是 A');
  assert.ok(snap.html.includes('<strong>A</strong>') || snap.html.includes('<b>A</b>'), '单元格内应有粗体标记');
  assert.ok(snap.md.includes('**A**'), '单元格 Markdown 应包含 **A**');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md, '带行内格式的表仍是严格定点');
  assert.equal(snap.state.inTable, true);

  // 行内链接也可用；仍在表格内。
  await clickCell(2, true);
  await page.keyboard.press('Shift+Home');
  await waitFor(30);
  assert.equal(await cmd('link', 'https://example.org/cell'), true);
  snap = await snapshot();
  assert.ok(snap.cells[2] === 'A');
  assert.deepEqual(snap.links, [{ href: 'https://example.org/cell', text: 'A' }]);
  assert.ok(snap.md.includes('https://example.org/cell'), '单元格 Markdown 应包含链接地址');
  assert.match(snap.md, /\[(?:\*\*)?A(?:\*\*)?\]\(https:\/\/example\.org\/cell\)/, '单元格 Markdown 应含带链接的 A（粗体与链接可嵌套）');
  assert.equal(await probe(snap.md), snap.md);

  // 表外：所有表格命令 false 且不抛错、不改文档。
  await fresh('普通文字');
  await focusEditorAtEnd();
  const plainBefore = await snapshot();
  for (const action of ['row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete']) {
    assert.equal(await cmd(action), false, `${action} 表外应返回 false`);
  }
  snap = await snapshot();
  assert.equal(snap.md, plainBefore.md);
  assert.equal(snap.changes.length, 0);
  assert.equal(snap.state.inTable, false);
  assert.equal(snap.state.commands['row-add'], false);
  assert.equal(snap.state.commands['row-delete'], false);
  assert.equal(snap.state.commands['column-add'], false);
  assert.equal(snap.state.commands['column-delete'], false);
  assert.equal(snap.state.commands['table-delete'], false);
});

/* ── TSV 网格粘贴 ─────────────────────────────────────────────── */

function gridFromRows(rows) {
  return rows.map(row => row.map(cell => {
    const index = cell.indexOf(':');
    return index >= 0 ? cell.slice(index + 1) : cell;
  }));
}

browserTest('TSV：2×2 矩形粘贴覆盖四格、表头/表体类型保留、单次 undo 整步还原、redo 恢复', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0);
  const before = await snapshot();
  const beforeCells = before.cells;
  const pasteResult = await paste('X1\tX2\nY1\tY2');
  assert.equal(pasteResult.defaultPrevented, true, 'TSV paste 应被引擎接管');
  let snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [['X1', 'X2'], ['Y1', 'Y2']], '2×2 TSV 应覆盖 2×2 表');
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD'], '表头/表体类型保留');
  assert.equal(snap.anchorCellIndex, 3, '粘贴后光标应落在右下角目标格');
  assert.equal(snap.tables, 1);
  assert.equal(snap.changes.length, 1, '整次粘贴应只触发一次 onChange');
  assert.equal(snap.changes[0], snap.md);
  assert.equal(await probe(snap.md), snap.md, 'TSV 结果应为严格定点');
  assert.equal((await inspect(snap.md)).stable, true);
  const pastedMd = snap.md;

  // closeHistory 保证一次 undo 只还原整次粘贴（不是逐格，也不吞别的）。
  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.deepEqual(snap.cells, beforeCells, '一次 undo 应完整还原 2×2 粘贴');
  assert.equal(snap.tables, 1);
  assert.equal(await cmd('redo'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.md, pastedMd, 'redo 应恢复整次粘贴结果');
  assert.deepEqual(gridFromRows(snap.rows), [['X1', 'X2'], ['Y1', 'Y2']]);
});

browserTest('TSV：3×3 引号/转义/多行扩表，新列表头为 TH、新行为 TD、未覆盖旧格保留', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0);
  const tsv = '1\t"two words"\t3\n4\t"quote ""x"""\t6\n7\t8\t9';
  const pasteResult = await paste(tsv);
  assert.equal(pasteResult.defaultPrevented, true);
  const snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [
    ['1', 'two words', '3'],
    ['4', 'quote "x"', '6'],
    ['7', '8', '9'],
  ]);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TH', 'TD', 'TD', 'TD', 'TD', 'TD', 'TD'], '新列表头格应为 TH，新增行应为 TD');
  assert.equal(snap.anchorCellIndex, 8, '光标应在右下角 9');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);
  assert.equal((await inspect(snap.md)).byteIdentical, true);

  // 重开仍是 3×3，单元格文本不变；单次 undo 回到初始 2×2。
  const saved = snap.md;
  await fresh(saved);
  let reopened = await snapshot();
  assert.deepEqual(gridFromRows(reopened.rows), [
    ['1', 'two words', '3'],
    ['4', 'quote "x"', '6'],
    ['7', '8', '9'],
  ]);
  assert.equal(reopened.md, saved, '重开 getMarkdown 应与保存值逐字相同');

  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0);
  await paste(tsv);
  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  reopened = await snapshot();
  assert.deepEqual(gridFromRows(reopened.rows), [['H1', 'H2'], ['A', 'B']], '3×3 扩表粘贴应可一次 undo 还原');
  assert.equal(reopened.tables, 1);
});

browserTest('TSV：从右下角中间起贴会同时向右下扩表，未覆盖旧格保留，新格补空', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(3); // B（右下角）
  const before = await snapshot();
  const pasteResult = await paste('M1\tM2\nN1\tN2');
  assert.equal(pasteResult.defaultPrevented, true);
  const snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [
    ['H1', 'H2', ''],
    ['A', 'M1', 'M2'],
    ['', 'N1', 'N2'],
  ]);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TH', 'TD', 'TD', 'TD', 'TD', 'TD', 'TD']);
  assert.equal(snap.anchorCellIndex, 8, '光标应落在 N2');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);
  assert.equal((await inspect(snap.md)).byteIdentical, true);
  assert.notEqual(snap.md, before.md);
  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  assert.deepEqual(gridFromRows((await snapshot()).rows), [['H1', 'H2'], ['A', 'B']]);
});

browserTest('TSV：保留已有列对齐（left/right），重开仍是严格定点', async () => {
  await fresh('| H1 | H2 |\n| :--- | ---: |\n| A | B |');
  await clickCell(0);
  await paste('X1\tX2\nY1\tY2');
  const snap = await snapshot();
  assert.match(snap.md, /\| :--- \| ---: \|/, '对齐分隔行应保留 left/right 对齐');
  assert.equal(await probe(snap.md), snap.md);
  assert.equal((await inspect(snap.md)).stable, true);
  assert.equal((await inspect(snap.md)).byteIdentical, true);
  const saved = snap.md;
  await fresh(saved);
  const reopened = await snapshot();
  assert.equal(reopened.md, saved);
  assert.match(reopened.html, /text-align:\s*left/i);
  assert.match(reopened.html, /text-align:\s*right/i);
});

browserTest('TSV：引号内嵌换行 → 单元格 hardBreak（<br>），保存/重开严格定点', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2);
  const pasteResult = await paste('a\t"line1\nline2"\nb\tc');
  assert.equal(pasteResult.defaultPrevented, true);
  const snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [
    ['H1', 'H2'],
    ['a', 'line1line2'],
    ['b', 'c'],
  ]);
  assert.equal(snap.anchorCellIndex, 5, '光标应落在最后一行最后一列');
  assert.match(snap.cellHtmls[3], /line1<br\s*\/?>line2/, '单元格内应是 hardBreak，而不是裸换行/多段落');
  assert.match(snap.md, /<br\s*\/?>/, 'Markdown 表格内以 <br> 表达单元格内换行');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md, '含 <br> 的粘贴结果应为严格定点');
  const info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  assert.deepEqual(info.reasons, []);
  const saved = snap.md;
  await fresh(saved);
  const reopened = await snapshot();
  assert.equal(reopened.md, saved, '硬换行表格重开逐字相同');
  assert.match(reopened.cellHtmls[3], /line1<br\s*\/?>line2/);
});

browserTest('TSV 回退：单行带 tab / 非矩形 / 未闭合引号 / 超限都不扩表，按纯文本原生粘贴；不抛错', async () => {
  // 单行带 tab：规格要求 ≥2 行 × 2 列，单行保持普通纯文本粘贴（不填充表格）。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  let r = await paste('single\trow');
  assert.equal(r.defaultPrevented, true);
  let snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2, '单行 tab 不得扩表/改写结构');
  assert.equal(snap.rows[0].length, 2);
  assert.ok(snap.cells[2].includes('single') && snap.cells[2].includes('row'), '单行 tab 按纯文本进入当前格');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 非矩形（第二行少一列）→ 回退纯文本粘贴，不扩表。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  r = await paste('1\t2\n3');
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.rows[0].length, 2);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.deepEqual(snap.cells.slice(0, 2), ['H1', 'H2'], '未覆盖的表头不受回退粘贴影响');
  assert.ok(snap.cells[2].includes('1') && snap.cells[2].includes('2') && snap.cells[2].includes('3'), '非矩形文本按纯文本落入当前格');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 未闭合引号 → 解析抛错 → 回退纯文本，不静默吞掉后续文本、不扩表。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  r = await paste('a\t"unclosed\nb\tc');
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.rows[0].length, 2);
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.ok(snap.cells[2].includes('unclosed'), '未闭合引号内容不得被静默丢弃');
  assert.ok(snap.cells[2].includes('b') && snap.cells[2].includes('c'), '后续行文本保留在当前格');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 超限：101 行 × 2 列（超过 100 行上限）→ 回退纯文本，不扩表。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  const tooManyRows = Array.from({ length: 101 }, (_, i) => `r${i}\ta${i}`).join('\n');
  r = await paste(tooManyRows);
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2, '超限 TSV 不得扩表');
  assert.ok(snap.cells[2].includes('r100'), '超限文本按纯文本粘贴（内容仍进入当前格）');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 超限：2 行 × 51 列（超过 50 列上限）→ 回退纯文本，不扩表。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  const tooManyCols = Array.from({ length: 2 }, (_, row) => Array.from({ length: 51 }, (_, col) => `c${row}-${col}`).join('\t')).join('\n');
  r = await paste(tooManyCols);
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.equal(snap.tables, 1);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.rows[0].length, 2, '超列数 TSV 不得扩列');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('TSV closeHistory：同表先键入再粘贴，undo 一次只回退粘贴、保留先前键入；继续 undo 才回退键入', async () => {
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(2, true);
  await typeText(' typed');
  let typed = await snapshot();
  assert.ok(typed.cells[2].includes('typed'));
  assert.ok(typed.md.includes('typed'));
  const typedMd = typed.md;

  // 紧邻键入之后立刻粘贴 TSV（同一表格、同一撤销时间窗内）。
  // 光标在正文第 2 行第 1 列（A）：粘贴 2×2 会覆盖 A/B 所在行并新增一行，表头行保留。
  const r = await paste('X1\tX2\nY1\tY2');
  assert.equal(r.defaultPrevented, true);
  let snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [['H1', 'H2'], ['X1', 'X2'], ['Y1', 'Y2']]);

  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.ok(snap.cells[2].includes('typed'), '一次 undo 后先前键入的 typed 必须仍在（closeHistory 生效）');
  assert.deepEqual(snap.cellTags, ['TH', 'TH', 'TD', 'TD']);
  assert.equal(snap.rows.length, 2);
  assert.ok(!snap.cells.some(text => text.includes('X1')), '粘贴内容应被撤销');
  assert.equal(snap.md, typedMd, '撤销粘贴后应精确回到键入完成时的 Markdown');

  // 再 undo 若干次应能回到键入前的表格（验证历史没有被粘贴合并吞掉）。
  for (let i = 0; i < 6; i += 1) {
    if (gridFromRows(snap.rows)[1]?.[0] === 'A') break;
    const undone = await cmd('undo');
    await waitFor(30);
    if (!undone) break;
    snap = await snapshot();
  }
  assert.equal(snap.rows.length, 2);
  assert.deepEqual(gridFromRows(snap.rows), [['H1', 'H2'], ['A', 'B']]);
});

/* ── 粘贴安全（HTML 降级 / 无图片 / 无脚本 / 无外网） ─────────── */

browserTest('粘贴安全：普通粘贴与 TSV 粘贴都忽略 HTML（不插入 b/img/a/script），HTML-only 降级纯文本，无外网', async () => {
  // 带 text/plain 的富 HTML：只用纯文本。
  await fresh('正文');
  await focusEditorAtEnd();
  let r = await paste(
    '粘贴文本',
    '<b>粘贴文本</b><img src="https://example.org/evil.png"><a href="javascript:alert(1)">x</a><script>window.__xss=1</script>',
  );
  assert.equal(r.defaultPrevented, true);
  let snap = await snapshot();
  assert.equal(snap.md, '正文粘贴文本', 'HTML 必须被忽略，只粘贴 text/plain');
  assert.equal(snap.strongs, 0);
  assert.equal(snap.images, 0);
  assert.equal(snap.links.length, 0);
  assert.equal(await page.evaluate(() => window.__xss === undefined), true, '不得执行粘贴 HTML 的脚本');
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 只有 HTML（无 text/plain）：用 inert template 抽取纯文本，降级粘贴。
  await fresh('正文');
  await focusEditorAtEnd();
  r = await paste('', '<b>粗体</b><script>window.__xss=2</script><img src="https://example.org/evil.png" alt="x"><a href="javascript:alert(1)">危险</a>');
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.equal(snap.md, '正文粗体危险', 'HTML-only 应只保留纯文本（img 无文本、script 丢弃）');
  assert.equal(snap.strongs, 0);
  assert.equal(snap.images, 0);
  assert.equal(snap.links.length, 0);
  assert.equal(await page.evaluate(() => window.__xss === undefined), true);
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);

  // 剪贴板同时带 text/plain TSV + 含 <img> 的 text/html：优先 TSV 纯文本，绝不插入 HTML/img。
  await fresh('| H1 | H2 |\n| --- | --- |\n| A | B |');
  await clickCell(0);
  r = await paste('X1\tX2\nY1\tY2', '<table><tr><td><img src="https://example.org/evil.png">X1</td><td>X2</td></tr></table><script>window.__xss=3</script>');
  assert.equal(r.defaultPrevented, true);
  snap = await snapshot();
  assert.deepEqual(gridFromRows(snap.rows), [['X1', 'X2'], ['Y1', 'Y2']]);
  assert.equal(snap.images, 0);
  assert.equal(await page.evaluate(() => window.__xss === undefined), true);
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
  assert.equal(externalRequests.length, 0, '粘贴 HTML 不得触发任何外网请求');
});

/* ── probe / inspect / roundTrip ──────────────────────────────── */

browserTest('probe/inspect：空串与规范正文稳定；frontmatter 前缀保留；表格旧稿仅规范化不算 byteIdentical；probe 不挂 DOM/不触发回调', async () => {
  const empty = await inspect('');
  assert.deepEqual(empty, { ok: true, stable: true, markdown: '', byteIdentical: true, idempotent: true, reasons: [] });
  assert.equal(await probe(''), '');

  const plain = await inspect('普通段落');
  assert.equal(plain.ok, true);
  assert.equal(plain.stable, true);
  assert.equal(plain.byteIdentical, true);
  assert.equal(plain.idempotent, true);
  assert.deepEqual(plain.reasons, []);
  assert.equal(await probe('普通段落'), '普通段落');

  // 语义等价的常见富文本（<u>、==高亮==、任务列表）可严格往返。
  for (const source of [
    '<u>下划线</u> 和 ==高亮==',
    '- [x] 已完成\n- [ ] 待办',
    '**粗** *斜* ~~删~~ `代码`',
    '> 引用\n\n1. 第一\n2. 第二',
    '```js\nconst a = 1;\n```',
  ]) {
    const info = await inspect(source);
    assert.equal(info.stable, true, `应稳定：${source}`);
    assert.equal(info.byteIdentical, true, `应逐字往返：${source}`);
    assert.equal(info.idempotent, true);
    assert.equal(await probe(source), source, `probe 应等于原文：${source}`);
  }

  // 旧格式表格：解析后规范对齐/列宽，stable 但 byteIdentical=false（严格入场走原文）。
  const oldTable = '| a | b |\n| --- | --- |\n| 1 | 2 |';
  const tableInfo = await inspect(oldTable);
  assert.equal(tableInfo.stable, true);
  assert.equal(tableInfo.idempotent, true);
  assert.equal(tableInfo.byteIdentical, false, '未对齐的旧表格会被规范化，不能当逐字往返');
  assert.deepEqual(tableInfo.reasons, []);
  assert.equal(tableInfo.markdown, '\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n');
  assert.equal(await probe(tableInfo.markdown), tableInfo.markdown, '规范化后的表格是严格定点');
  assert.equal(await probe(oldTable), tableInfo.markdown);

  // 裸 URL / 字面量图片语法（视觉键入后的产物）应保持文本、逐字定点。
  assert.equal(await probe('https://example.org/x'), 'https://example.org/x');
  assert.equal((await inspect('https://example.org/x')).byteIdentical, true);
  assert.equal(await probe('!\\[x\\](https://example.org/a.png)'), '!\\[x\\](https://example.org/a.png)');
  assert.equal((await inspect('!\\[x\\](https://example.org/a.png)')).byteIdentical, true);

  // frontmatter：前缀逐字节保留，正文规范序列化（外层会因 frontmatter 直接回退原文）。
  const fmSource = '---\ntopic: 操作系统\n---\n\n# 标题\n';
  const fm = await inspect(fmSource);
  assert.equal(fm.stable, true);
  assert.equal(fm.byteIdentical, false, '末尾换行会被规范化');
  assert.ok(fm.markdown.startsWith('---\ntopic: 操作系统\n---\n\n'), 'frontmatter 前缀必须逐字节保留');
  assert.ok(fm.markdown.endsWith('# 标题'));
  await fresh(fmSource);
  assert.ok((await snapshot()).md.startsWith('---\ntopic: 操作系统\n---\n\n'));
  const fmSaved = (await snapshot()).md;
  assert.equal(await probe(fmSaved), fmSaved, '带前缀的产物也是严格定点');

  // probe/inspect 不挂载 DOM、不碰当前实例、不触发任何回调。
  await fresh('当前正文');
  const before = await snapshot();
  const domBefore = await page.locator('#mount .tiptap').count();
  assert.equal(domBefore, 1);
  await probe('# 别的\n\n- 列表');
  await inspect('| x | y |\n| --- | --- |\n| 1 | 2 |');
  await inspect('<img src="https://example.org/x.png">');
  const after = await snapshot();
  assert.equal(await page.locator('#mount .tiptap').count(), 1, 'probe/inspect 不得额外挂载 .tiptap');
  assert.equal(after.md, before.md, 'probe/inspect 不得改动当前文档');
  assert.equal(after.changes.length, before.changes.length, 'probe/inspect 不得触发 onChange');
  assert.equal(after.stateCount, before.stateCount, 'probe/inspect 不得触发 onState');
  assert.equal(externalRequests.length, 0, 'probe/inspect 不加载任何远程图片/资源');
});

browserTest('安全判定：图片/原始 HTML/非白名单链接 inspect 早退 stable=false、不建 DOM；代码里的同字符串不误报', async () => {
  await fresh(''); // 共享浏览器页面，清掉上个测试合法挂载的图片。
  const cases = [
    ['![图例](https://example.org/example.png)', ['image']],
    ['![图例][ref]\n\n[ref]: https://example.org/example.png', ['image']],
    ['<img src="https://example.org/example.png" alt="x">', ['image', 'raw-html']],
    ['<iframe src="https://example.org/x"></iframe>', ['raw-html']],
    ['<b>粗体</b>', ['raw-html']],
    ['<details><summary>标题</summary>内容</details>', ['raw-html']],
    ['<script>window.__xss = 1</script>\n\n正文', ['raw-html']],
    ['[危险](javascript:alert(1))', ['unsafe-link']],
    ['[数据](data:text/html,<b>x</b>)', ['unsafe-link']],
    ['[相对](/notes/1)', ['unsafe-link']],
    ['[邮件](mailto:a@b.c)', ['unsafe-link']],
    ['<a href="javascript:alert(1)">x</a>', ['raw-html', 'unsafe-link']],
  ];
  const domBefore = await page.locator('#mount .tiptap').count();
  for (const [source, expectedReasons] of cases) {
    const info = await inspect(source);
    assert.equal(info.ok, true, `inspect 不抛错：${source}`);
    assert.equal(info.stable, false, `应判不稳定：${source}`);
    assert.equal(info.markdown, source, '早退时 markdown 原样回显，不解析/不丢 URL');
    assert.equal(info.byteIdentical, true);
    assert.equal(info.idempotent, false);
    for (const reason of expectedReasons) {
      assert.ok(info.reasons.includes(reason), `${source} 的 reasons 应含 ${reason}，实际 ${JSON.stringify(info.reasons)}`);
    }
    assert.equal(await probe(source), source, 'probe 对不支持 source 不解析、原样返回');
    assert.equal(await page.locator('#mount .tiptap').count(), domBefore, 'inspect/probe 不得创建编辑器 DOM');
    assert.equal(await page.evaluate(() => window.__xss === undefined), true, '不得执行原始 HTML/脚本');
  }
  assert.equal(await page.locator('#mount img').count(), 0, '不得挂载任何图片');
  assert.equal(externalRequests.length, 0, '不得发起任何外部请求（含 img/iframe）');

  // <br> 是受支持的硬换行（TSV 单元格内嵌换行也序列化为 <br>），不算原始 HTML 风险；
  // 但段落里的裸 <br> 会规范化为“两空格+换行”，不是逐字往返，严格入场仍会回退原文。
  const brInfo = await inspect('第一行<br>第二行');
  assert.equal(brInfo.stable, true);
  assert.equal(brInfo.byteIdentical, false, '段落的 <br> 会规范化为 Markdown 硬换行，不能逐字入场');
  assert.equal(brInfo.markdown, '第一行  \n第二行');
  assert.deepEqual(brInfo.reasons, []);
  assert.equal(await probe('第一行<br>第二行'), '第一行  \n第二行');
  const tableBr = '\n| a   | b              |\n| --- | -------------- |\n| 1   | line1<br>line2 |\n';
  const tableBrInfo = await inspect(tableBr);
  assert.equal(tableBrInfo.stable, true, '表格单元格内的 <br> 是生产序列化形态，应稳定');
  assert.equal(tableBrInfo.byteIdentical, true);

  // 代码块/行内代码里的同样字符串是字面文本，不应误报。
  for (const source of ['`<img src=x>`', '```html\n<img src="https://example.org/x.png">\n<script>alert(1)</script>\n```', '`![x](https://example.org/a.png)`']) {
    const info = await inspect(source);
    assert.equal(info.stable, true, `代码里的字符串不应误报：${source}`);
    assert.equal(info.byteIdentical, true, `代码块应逐字往返：${source}`);
    assert.deepEqual(info.reasons, []);
  }
});

browserTest('安全载入：createNoteEngine 对图片/原始 HTML/不安全链接抛错且不建 DOM；正常文档可用；直接调用不产生副作用', async () => {
  for (const [source, expectedReasons] of [
    ['<img src="https://example.org/e.png" alt="x">', ['image', 'raw-html']],
    ['<iframe src="https://example.org/x"></iframe>', ['raw-html']],
    ['<b>粗</b>', ['raw-html']],
    ['![a](https://example.org/a.png)', ['image']],
    ['[x](javascript:alert(1))', ['unsafe-link']],
  ]) {
    const result = await page.evaluate(value => window.__fx.tryFresh(value), source);
    assert.equal(result.ok, false, `createNoteEngine 应拒绝：${source}`);
    assert.equal(result.name, 'NoteEngineUnsupportedSourceError');
    for (const reason of expectedReasons) {
      assert.ok(result.reasons.includes(reason), `${source} 应携带 reason ${reason}，实际 ${JSON.stringify(result.reasons)}`);
    }
    const snap = await snapshot();
    assert.equal(snap.exists, false, '拒绝载入时不得创建 .tiptap');
    assert.equal(snap.images, 0);
    assert.deepEqual(snap.changes, []);
    assert.equal(snap.stateCount, 0);
  }
  assert.equal(await page.evaluate(() => window.__xss === undefined), true);
  assert.equal(externalRequests.length, 0, '拒绝载入不得触发外网请求');

  // 安全的 <u> / 高亮 / 任务列表仍能正常挂载。
  await fresh('<u>下划线</u> 和 ==高亮==\n\n- [x] 已完成\n- [ ] 待办');
  const snap = await snapshot();
  assert.equal(snap.exists, true);
  assert.equal(snap.md, '<u>下划线</u> 和 ==高亮==\n\n- [x] 已完成\n- [ ] 待办');
  assert.equal(snap.images, 0);
  assert.equal(await page.locator('#mount .tiptap ul[data-type="taskList"]').count(), 1);
  assert.equal(await page.locator('#mount .tiptap input[type="checkbox"]').count(), 2);
});

browserTest('roundTrip：返回 string（与 probe 相同）、detached 不改当前 document/undo/回调；保存复验：自产输出均逐字稳定', async () => {
  await fresh('当前正文');
  await page.locator('#mount .tiptap').click();
  await page.keyboard.press('End');
  await typeText('甲');
  const before = await snapshot();
  assert.equal(before.md, '当前正文甲');
  assert.equal(before.state.canUndo, true);

  const other = '\n| x   | y   |\n| --- | --- |\n| 1   | 2   |\n';
  const r = await page.evaluate(value => window.__fx.roundTrip(value), other);
  assert.equal(typeof r, 'string', 'roundTrip 必须返回字符串');
  assert.equal(r, other);
  assert.equal(r, await probe(other), 'roundTrip 与 probeNoteMarkdown 同管线同结果');

  const after = await snapshot();
  assert.equal(after.md, before.md, 'roundTrip 不得改动当前文档');
  assert.equal(after.changes.length, before.changes.length, 'roundTrip 不得触发 onChange');
  assert.equal(after.stateCount, before.stateCount, 'roundTrip 不得触发 onState');
  assert.equal(after.state.canUndo, before.state.canUndo, 'roundTrip 不得改动撤销栈');
  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  assert.equal((await snapshot()).md, '当前正文', '原有 undo 仍能撤掉刚才的键入');

  // 自产输出（键入/空表/加行/TSV 后）保存复验：roundTrip(saved) === saved 且 inspect byteIdentical/stable。
  await fresh('');
  await clickTool('table');
  await typeText('甲');
  await page.keyboard.press('Tab');
  await waitFor(40);
  await typeText('乙');
  const saved = (await snapshot()).md;
  const rt = await page.evaluate(value => window.__fx.roundTrip(value), saved);
  assert.equal(rt, saved, '新表编辑后的 getMarkdown 必须是 roundTrip 的严格定点');
  const info = await inspect(saved);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  assert.equal(info.markdown, saved);
});

/* ── 回调语义 / 保存快捷键 / 生命周期 ─────────────────────────── */

browserTest('onChange 只在真实 docChanged：纯选区移动/空选区切换 mark 不触发；onState 在选区变化时通知；onSave 绑定 Ctrl/Cmd+S', async () => {
  await fresh('abc');
  await page.locator('#mount .tiptap').click();
  await waitFor(25);
  await page.keyboard.press('End');
  await waitFor(25);
  let snap = await snapshot();
  assert.deepEqual(snap.changes, [], '点击/定位光标不得触发 onChange');
  const stateCountAtEnd = snap.stateCount;

  await page.keyboard.press('ArrowLeft');
  await waitFor(50);
  snap = await snapshot();
  assert.deepEqual(snap.changes, [], '纯选区移动不得触发 onChange');
  assert.ok(snap.stateCount > stateCountAtEnd, '选区变化应触发 onState');
  assert.equal(snap.state.inTable, false);

  // 空选区切换粗体：只设置 stored mark，不改文档 → 不应 onChange。
  await clickTool('bold');
  snap = await snapshot();
  assert.deepEqual(snap.changes, [], '空选区切换 mark 未改文档，不应触发 onChange');
  assert.equal(snap.md, 'abc');

  await typeText('X');
  snap = await snapshot();
  assert.equal(snap.md, 'ab**X**c', '键入应应用 stored bold 并落到光标处');
  assert.equal(snap.changes.length, 1, '真实文档修改才触发 onChange');
  assert.equal(snap.changes[0], snap.md);
  assert.equal(snap.state.canUndo, true, '编辑后 onState 应更新 canUndo');
  assert.equal(await probe(snap.md), snap.md);

  assert.equal(await cmd('undo'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.md, 'abc');
  assert.equal(snap.changes.length, 2);
  assert.equal(snap.state.canRedo, true);
  assert.equal(await cmd('redo'), true);
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.md, 'ab**X**c');
  assert.equal(snap.state.canRedo, false);

  // onSave：编辑器内 Ctrl+S → preventDefault + 回调一次；不再触发 onChange。
  await fresh('保存正文');
  await page.locator('#mount .tiptap').click();
  await waitFor(25);
  const changesBeforeSave = (await snapshot()).changes.length;
  await page.keyboard.press('Control+S');
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.saves, 1, 'Ctrl+S 应调用 onSave 一次');
  assert.ok(snap.keyLog.length >= 1);
  assert.equal(snap.keyLog[snap.keyLog.length - 1].defaultPrevented, true, '引擎应 preventDefault 浏览器保存对话框');
  assert.equal(snap.changes.length, changesBeforeSave, '保存快捷键不应触发 onChange');
  await typeText('甲');
  await page.keyboard.press('Control+S');
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.saves, 2, '再次 Ctrl+S 应再次调用 onSave');
  assert.equal(snap.md, '保存正文甲');
});

browserTest('destroy：幂等、移除 DOM、之后不再回调、getMarkdown 返回最后值、command 返回 false；engine.roundTrip 仍为纯函数', async () => {
  await fresh('销毁前');
  await page.locator('#mount .tiptap').click();
  await page.keyboard.press('End');
  await typeText('甲');
  let snap = await snapshot();
  assert.equal(snap.md, '销毁前甲');
  const changes = snap.changes.length;
  const states = snap.stateCount;
  assert.equal(await page.evaluate(() => {
    window.__fx.destroy();
    window.__fx.destroy(); // 幂等
    return true;
  }), true);
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.exists, false, 'destroy 后 .tiptap 应移除');
  assert.equal(snap.md, '销毁前甲', 'destroy 后 getMarkdown 应返回最后值');
  assert.equal(await cmd('bold'), false);
  assert.equal(await cmd('table'), false);
  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), false);
  await waitFor(80);
  snap = await snapshot();
  assert.equal(snap.changes.length, changes, 'destroy 后不应再触发 onChange');
  assert.equal(snap.stateCount, states, 'destroy 后不应再触发 onState');
  const rt = await page.evaluate(() => window.__fx.roundTrip('**粗**'));
  assert.equal(rt, '**粗**', 'destroy 后 roundTrip 仍是无状态纯函数');
});

/* ── 代码块节点工具（语言 / 换行 / 复制 / 删除） ─────────────── */

async function codeBlock(index = 0) {
  return page.evaluate(i => window.__fx.codeblock(i), index);
}

async function setClipboard(mode = 'ok') {
  const error = await page.evaluate(m => window.__fx.setClipboard(m), mode);
  assert.equal(error || '', '', '测试夹具应能隔离替换 navigator.clipboard');
  await waitFor(10);
}

async function openLanguage(index = 0) {
  await page.locator('.loop-note-code-block').nth(index).locator('[data-codeblock-language-trigger]').click();
  await waitFor(60);
}

async function clickCodeControl(selector, index = 0) {
  await page.locator('.loop-note-code-block').nth(index).locator(selector).click();
  await waitFor(60);
}

async function clickOption(value) {
  await page.locator('.loop-note-code-block').first().locator(`[data-codeblock-language-option="${value}"]`).click();
  await waitFor(70);
}

async function typeSearch(text) {
  await page.keyboard.type(text);
  await waitFor(60);
}

browserTest('代码块节点视图：默认纯文本、空块直接输入、原 codeblock 退出、既有围栏/未知语言重开保真', async () => {
  await fresh('');
  await clickTool('codeblock');
  let snap = await snapshot();
  assert.equal(snap.codeBlocks, 1, '应渲染一个代码块节点视图');
  assert.equal(snap.md, '```\n\n```', '空代码块 Markdown 形状');
  assert.equal(snap.activeInRoot, true, '插入后编辑器应持有焦点');
  assert.equal(snap.anchorInCodeContent, true, '光标应直接在代码内容区');
  assert.equal(snap.changes.length, 1);
  let block = await codeBlock(0);
  assert.equal(block.language, '');
  assert.equal(block.triggerLabel, '纯文本', '默认语言显示纯文本');
  assert.equal(block.triggerAriaLabel, '代码语言：纯文本');
  assert.equal(block.wrap, 'off');
  assert.equal(block.wrapped, false);
  assert.equal(block.wrapPressed, 'false');
  assert.equal(block.popoverExists, true);
  assert.equal(block.popoverHidden, true);
  assert.equal(block.toolbarContentEditable, 'false');
  assert.equal(block.text, '');
  assert.equal(block.focusInEditor, true);

  // 不点击任何东西，直接键入：首字符进入空代码块。
  await typeText('const a = 1;');
  snap = await snapshot();
  assert.equal(snap.md, '```\nconst a = 1;\n```');
  assert.ok(snap.changes.length > 1, '键入应触发 onChange');
  block = await codeBlock(0);
  assert.equal(block.text, 'const a = 1;');
  assert.equal(snap.anchorInCodeContent, true);
  await page.keyboard.press('Enter');
  await typeText('console.log(a);');
  snap = await snapshot();
  assert.equal(snap.md, '```\nconst a = 1;\nconsole.log(a);\n```');
  assert.equal((await codeBlock(0)).text, 'const a = 1;\nconsole.log(a);');
  assert.equal(await probe(snap.md), snap.md);

  // 原主工具栏 codeblock 仍可退出代码格式（同 name/schema 的 toggle 行为）。
  await fresh('代码');
  await selectAllInEditor();
  await clickTool('codeblock');
  assert.equal((await snapshot()).codeBlocks, 1);
  await selectAllInEditor();
  assert.equal((await stateNow()).commands.codeblock, true, '代码块内 codeblock 命令仍应可用（用于退出）');
  await clickTool('codeblock');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0, '再次点击 codeblock 应退出代码块');
  assert.equal(snap.md.trimEnd(), '代码');
  assert.equal(await probe(snap.md), snap.md);

  // 既有围栏重开：显示节点视图，语言不变，不触发 onChange；点击代码末尾可继续写。
  await fresh('```python\nprint("hi")\n```');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 1);
  assert.equal(snap.md, '```python\nprint("hi")\n```');
  assert.deepEqual(snap.changes, [], '重开既有代码块不得触发 onChange');
  block = await codeBlock(0);
  assert.equal(block.language, 'python');
  assert.equal(block.triggerLabel, 'Python');
  assert.equal(block.text, 'print("hi")');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await typeText('!');
  snap = await snapshot();
  assert.equal(snap.md, '```python\nprint("hi")!\n```');
  assert.equal(await probe(snap.md), snap.md);

  // 未知语言原样显示/保留；打开浮层与搜索不写正文、不改围栏。
  await fresh('```zig\nconst x = 1;\n```');
  snap = await snapshot();
  block = await codeBlock(0);
  assert.equal(block.language, 'zig');
  assert.equal(block.triggerLabel, 'zig', '未知已有语言应原样显示');
  assert.equal(block.triggerAriaLabel, '代码语言：zig');
  assert.equal(snap.md, '```zig\nconst x = 1;\n```');
  await openLanguage();
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, false);
  assert.equal(block.language, 'zig');
  assert.equal(block.options.filter(o => o.selected === 'true').length, 1, '当前未知语言应作为当前项保留在列表首位');
  assert.equal(block.options[0].value, 'zig');
  assert.equal(block.options[0].selected, 'true');
  await typeSearch('pyth');
  block = await codeBlock(0);
  assert.equal(block.language, 'zig');
  assert.equal((await snapshot()).md, '```zig\nconst x = 1;\n```', '搜索输入不得改动正文/围栏');
  assert.deepEqual((await snapshot()).changes, []);
  await page.keyboard.press('Escape');
  await waitFor(50);
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, true);
  assert.equal(block.language, 'zig');
  assert.equal(block.triggerLabel, 'zig');
  assert.equal((await snapshot()).md, '```zig\nconst x = 1;\n```', '仅打开/搜索/Escape 不得改写未知语言');
});

browserTest('代码块语言选择：可搜索常用语言、键盘/鼠标写围栏、搜索不落正文、Escape 焦点与撤销', async () => {
  await fresh('```\nconst a = 1;\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await waitFor(30);
  await openLanguage();
  let block = await codeBlock(0);
  assert.equal(block.popoverHidden, false, '点击语言触发应打开可搜索浮层');
  assert.equal(block.triggerExpanded, 'true');
  assert.equal(block.focusOnSearch, true, '打开后焦点应在搜索输入');
  assert.equal(block.searchRole, 'combobox');
  assert.equal(block.searchAriaLabel, '搜索代码语言');
  assert.equal(block.triggerAriaLabel, '代码语言：纯文本');
  const labels = block.options.map(o => o.label);
  for (const required of ['纯文本', 'Bash', 'C', 'CMake', 'C++', 'Python', 'JavaScript', 'TypeScript']) {
    assert.ok(labels.includes(required), `语言列表应包含常用语言 ${required}，实际 ${JSON.stringify(labels)}`);
  }
  const values = block.options.map(o => o.value);
  for (const required of ['', 'bash', 'c', 'cmake', 'cpp', 'python', 'javascript', 'typescript']) {
    assert.ok(values.includes(required), `语言选项值应包含 ${required}`);
  }
  assert.equal(block.options.find(o => o.selected === 'true').value, '', '默认选中纯文本');
  const changesBeforeSearch = (await snapshot()).changes.length;

  // 搜索 'pyth'：只过滤，不发文档事务、不把搜索词写进正文。
  await typeSearch('pyth');
  block = await codeBlock(0);
  assert.equal(block.searchValue, 'pyth');
  assert.deepEqual(block.options.map(o => o.label), ['Python'], '搜索 pyth 应只命中 Python');
  assert.equal(block.activeOption.value, 'python');
  assert.equal(block.activeDescendant, block.activeOption.id, 'aria-activedescendant 应指向高亮项');
  let snap = await snapshot();
  assert.equal(snap.md, '```\nconst a = 1;\n```', '搜索输入不得进入正文/Markdown');
  assert.equal(snap.changes.length, changesBeforeSearch, '搜索输入不得触发 onChange');
  assert.equal((await codeBlock(0)).text, 'const a = 1;');
  await page.keyboard.press('Enter');
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```python\nconst a = 1;\n```', '键盘 Enter 选中 Python 应写围栏语言');
  assert.equal(snap.changes.length, changesBeforeSearch + 1);
  assert.equal(snap.activeInRoot, true, '选中后焦点应回到编辑器');
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, true);
  assert.equal(block.triggerExpanded, 'false');
  assert.equal(block.triggerLabel, 'Python');
  assert.equal(block.triggerAriaLabel, '代码语言：Python');
  assert.equal(block.language, 'python');
  assert.equal(await probe(snap.md), snap.md);

  // 搜索 'js' 命中 JavaScript；Esc 关闭并把焦点还给 trigger；再 Esc 回编辑器。
  await openLanguage();
  await typeSearch('js');
  block = await codeBlock(0);
  assert.equal(block.options[0].label, 'JavaScript', '搜索 js 时 JavaScript 应排第一');
  await page.keyboard.press('Escape');
  await waitFor(60);
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, true);
  assert.equal(block.triggerExpanded, 'false');
  assert.equal(block.focusOnTrigger, true, 'Escape 关闭浮层后焦点应回到语言触发按钮');
  assert.equal(block.triggerLabel, 'Python');
  assert.equal((await snapshot()).md, '```python\nconst a = 1;\n```', 'Escape 不应改动语言');
  await page.keyboard.press('Escape');
  await waitFor(60);
  block = await codeBlock(0);
  assert.equal(block.focusInEditor, true, 'trigger 上再按 Escape 应回到编辑器');
  await typeText('X');
  snap = await snapshot();
  assert.equal((await codeBlock(0)).text, 'const a = 1;X', 'Escape 返回编辑器后光标应仍在原位置');

  // 鼠标点击选项：搜索 cmake → 选 CMake。
  await openLanguage();
  await typeSearch('cmake');
  await clickOption('cmake');
  snap = await snapshot();
  assert.equal(snap.md, '```cmake\nconst a = 1;X\n```');
  assert.equal((await codeBlock(0)).triggerLabel, 'CMake');
  assert.equal(snap.activeInRoot, true);

  // 搜索 c++ → 选 C++。
  await openLanguage();
  await typeSearch('c++');
  block = await codeBlock(0);
  assert.deepEqual(block.options.map(o => o.label), ['C++'], '搜索 c++ 应命中 C++');
  await clickOption('cpp');
  snap = await snapshot();
  assert.equal(snap.md, '```cpp\nconst a = 1;X\n```');
  assert.equal((await codeBlock(0)).triggerLabel, 'C++');

  // 搜索 c：多结果，ArrowDown 移动高亮，Enter 选中高亮项。
  await openLanguage();
  await typeSearch('c');
  block = await codeBlock(0);
  assert.ok(block.options.length >= 2, '搜索 c 应有多个候选');
  assert.equal(block.options[0].value, 'c', '精确命中的 C 应排第一');
  const currentIndex = block.options.findIndex(o => o.active);
  assert.equal(block.options[currentIndex].value, 'cpp', '搜索过滤后当前语言 C++ 应保持高亮');
  await page.keyboard.press('ArrowDown');
  await waitFor(40);
  const moved = await codeBlock(0);
  const nextIndex = (currentIndex + 1) % block.options.length;
  assert.equal(moved.activeOption.value, block.options[nextIndex].value, 'ArrowDown 应移动高亮到下一项');
  assert.equal(moved.activeDescendant, moved.activeOption.id);
  assert.equal(moved.focusOnSearch, true, '方向键移动高亮时焦点留在搜索框');
  await page.keyboard.press('ArrowUp');
  await waitFor(40);
  assert.equal((await codeBlock(0)).activeOption.value, 'cpp', 'ArrowUp 应回到当前语言');
  await page.keyboard.press('ArrowDown');
  await waitFor(30);
  await page.keyboard.press('Enter');
  await waitFor(70);
  snap = await snapshot();
  const chosenValue = block.options[nextIndex].value;
  assert.notEqual(chosenValue, 'cpp', '前置条件：选中的高亮项应不同于当前语言');
  assert.equal((await codeBlock(0)).language, chosenValue, 'Enter 应选中高亮项');
  assert.match(snap.md, new RegExp('^```' + chosenValue + '\\nconst a = 1;X\\n```'));

  // 无匹配：空提示、Enter 无操作、Escape 关闭并回 trigger。
  await openLanguage();
  await typeSearch('zzzz-no-such-lang');
  block = await codeBlock(0);
  assert.deepEqual(block.options, []);
  assert.equal(block.emptyHidden, false);
  assert.equal(block.emptyText, '没有匹配的语言');
  assert.equal(block.activeOption, null);
  const mdBeforeEmptyEnter = (await snapshot()).md;
  await page.keyboard.press('Enter');
  await waitFor(50);
  assert.equal((await snapshot()).md, mdBeforeEmptyEnter, '无匹配时 Enter 不得改动文档');
  await page.keyboard.press('Escape');
  await waitFor(50);
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, true);
  assert.equal(block.focusOnTrigger, true);

  // 撤销：语言切换可撤销并同步节点视图显示。
  assert.equal((await codeBlock(0)).language, chosenValue);
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal((await codeBlock(0)).language, 'cpp', '撤销应把语言回到 C++');
  assert.match(snap.md, /^```cpp\nconst a = 1;X\n```/);
  assert.equal((await codeBlock(0)).triggerLabel, 'C++', '撤销后 trigger 显示应同步更新');
});

browserTest('代码块语言选择不污染正文光标/选区：保留光标与范围选区、搜索词不落正文、语言切换独立可撤销', async () => {
  // 光标位置保留：在 print(1|23) 中间切语言，之后键入仍落在原处。
  await fresh('```\nprint(123)\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await waitFor(40);
  let snap = await snapshot();
  assert.equal(snap.selectionCollapsed, true);
  assert.equal(snap.anchorInCodeContent, true);
  const caretOffset = snap.anchorOffset;
  await openLanguage();
  await typeSearch('pyth');
  snap = await snapshot();
  assert.equal(snap.md, '```\nprint(123)\n```', '搜索过程中不得改动正文');
  assert.equal((await codeBlock(0)).text, 'print(123)');
  await clickOption('python');
  snap = await snapshot();
  assert.equal(snap.md, '```python\nprint(123)\n```');
  assert.equal(snap.activeInRoot, true, '选中语言后焦点应回到编辑器');
  assert.equal(snap.anchorInCodeContent, true);
  assert.equal(snap.selectionCollapsed, true, '语言选择后仍为原光标');
  assert.equal(snap.anchorOffset, caretOffset, '语言选择不得移动正文光标');
  await typeText('X');
  snap = await snapshot();
  assert.equal(snap.md, '```python\nprint(1X23)\n```', '切入语言后键入应落在原光标位置');
  assert.equal((await codeBlock(0)).text, 'print(1X23)');

  // 范围选区保留：选中 hello world，切语言后仍选中同一范围，键入替换该范围。
  await fresh('```\nhello world\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  for (let i = 0; i < 'hello world'.length; i += 1) await page.keyboard.press('Shift+ArrowLeft');
  await waitFor(40);
  snap = await snapshot();
  assert.equal(snap.selectionText, 'hello world');
  assert.equal(snap.selectionCollapsed, false);
  await openLanguage();
  await typeSearch('javas');
  await clickOption('javascript');
  snap = await snapshot();
  assert.equal(snap.md, '```javascript\nhello world\n```');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.anchorInCodeContent, true);
  assert.equal(snap.selectionText, 'hello world', '语言选择不得破坏正文范围选区');
  assert.equal(snap.selectionCollapsed, false);
  await typeText('X');
  snap = await snapshot();
  assert.equal(snap.md, '```javascript\nX\n```', '选区保留后键入应替换原选区');
  assert.equal((await codeBlock(0)).text, 'X');
  assert.equal(await probe(snap.md), snap.md);

  // 语言切换是独立撤销步：先撤销语言、保留刚键入的文本；再撤销才回到键入前。
  await fresh('```js\nlet a = 1;\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await typeText('2');
  assert.equal((await codeBlock(0)).text, 'let a = 1;2');
  await openLanguage();
  await typeSearch('pyth');
  await page.keyboard.press('Enter');
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```python\nlet a = 1;2\n```');
  assert.equal((await codeBlock(0)).triggerLabel, 'Python');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```js\nlet a = 1;2\n```', '一次 undo 只撤销语言，保留刚键入文本');
  assert.equal((await codeBlock(0)).triggerLabel, 'js', '撤销语言后未知语言显示应恢复');
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```js\nlet a = 1;\n```', '再次 undo 才撤销刚才的键入');
  assert.equal((await codeBlock(0)).triggerLabel, 'js');
});

browserTest('代码块换行开关：按块仅改视图，不发事务/不改 Markdown/不移动光标；重开默认关闭', async () => {
  await fresh('```\nconst message = "a long long line";\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await waitFor(40);
  let before = await snapshot();
  let block = await codeBlock(0);
  assert.equal(block.wrap, 'off');
  assert.equal(block.wrapped, false);
  assert.equal(block.wrapPressed, 'false');
  assert.equal(block.preWhiteSpace, 'pre', '默认不换行（横向滚动）');
  assert.equal(before.anchorInCodeContent, true);

  await clickCodeControl('[data-codeblock-wrap]');
  let after = await snapshot();
  block = await codeBlock(0);
  assert.equal(block.wrap, 'on');
  assert.equal(block.wrapped, true);
  assert.equal(block.wrapPressed, 'true');
  assert.equal(block.preWhiteSpace, 'pre-wrap', '开启后只改变换行展示');
  assert.equal(after.md, before.md, '换行开关不得改动 Markdown');
  assert.deepEqual(after.changes, [], '换行开关不得触发 onChange');
  assert.equal(after.stateCount, before.stateCount, '换行开关不得发送任何事务（onState 次数不变）');
  assert.equal(after.anchorOffset, before.anchorOffset, '换行开关不得移动正文光标');
  assert.equal(after.anchorInCodeContent, true);
  assert.equal(after.activeInRoot, true, '点击换行按钮不应把键盘焦点从编辑器抢走');
  assert.equal(await probe(after.md), after.md);

  // 再次点击切回；依然零事务。
  await clickCodeControl('[data-codeblock-wrap]');
  after = await snapshot();
  block = await codeBlock(0);
  assert.equal(block.wrap, 'off');
  assert.equal(block.wrapped, false);
  assert.equal(block.wrapPressed, 'false');
  assert.equal(block.preWhiteSpace, 'pre');
  assert.equal(after.stateCount, before.stateCount, '切回也不得发送事务');
  assert.deepEqual(after.changes, []);
  assert.equal(after.anchorOffset, before.anchorOffset);

  // 按块：两个代码块，只切换第一块，第二块保持原状。
  await fresh('```\nfirst\n```\n\n```\nsecond\n```');
  assert.equal((await snapshot()).codeBlocks, 2);
  await clickCodeControl('[data-codeblock-wrap]', 0);
  let first = await codeBlock(0);
  let second = await codeBlock(1);
  assert.equal(first.wrapped, true);
  assert.equal(second.wrapped, false, '换行状态应按块独立');
  assert.equal(second.wrap, 'off');
  assert.equal(second.preWhiteSpace, 'pre');
  assert.equal((await snapshot()).md, '```\nfirst\n```\n\n```\nsecond\n```');
  await clickCodeControl('[data-codeblock-wrap]', 1);
  first = await codeBlock(0);
  second = await codeBlock(1);
  assert.equal(first.wrapped, true);
  assert.equal(second.wrapped, true);

  // 保存重开：视图状态不落 Markdown；重开后默认关闭。
  await fresh('```\nfirst\n```');
  assert.equal((await codeBlock(0)).wrapped, false, '重开后换行视图状态默认关闭');
});

browserTest('代码块复制：只复制 node.textContent 精确文本；成功/失败 aria-live 提示；不改文档/选区；只读仍可复制', async () => {
  await setClipboard('ok');
  await fresh('```html\n<div>复制</div>\n<span>按钮文字不是正文</span>\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await waitFor(30);
  let before = await snapshot();
  const expected = '<div>复制</div>\n<span>按钮文字不是正文</span>';
  assert.equal((await codeBlock(0)).text, expected);
  await clickCodeControl('[data-codeblock-copy]');
  await waitFor(80);
  let calls = await page.evaluate(() => window.__fx.clipboard.calls.slice());
  assert.deepEqual(calls, [expected], '复制内容必须严格等于 node.textContent（不含围栏/按钮文字）');
  let block = await codeBlock(0);
  assert.equal(block.statusState, 'copied');
  assert.equal(block.statusText, '已复制');
  assert.equal(block.statusRole, 'status');
  assert.equal(block.statusLive, 'polite');
  let after = await snapshot();
  assert.equal(after.md, before.md, '复制不得改文档');
  assert.deepEqual(after.changes, [], '复制不得触发 onChange');
  assert.equal(after.anchorOffset, before.anchorOffset, '复制不得移动正文光标');
  assert.equal(after.activeInRoot, true, '鼠标点击复制不应抢走编辑器焦点');
  assert.equal(after.stateCount, before.stateCount, '复制不得发送事务');

  // 剪贴板拒绝：给出失败提示，不改文档，不抛错。
  await setClipboard('fail');
  await clickCodeControl('[data-codeblock-copy]');
  await waitFor(90);
  calls = await page.evaluate(() => window.__fx.clipboard.calls.slice());
  assert.deepEqual(calls, [expected], '失败重试仍只提交一次 node.textContent');
  block = await codeBlock(0);
  assert.equal(block.statusState, 'failed');
  assert.match(block.statusText, /复制失败/);
  assert.match(block.statusText, /手动/, '失败提示应告知用户可手动复制');
  assert.equal(block.statusRole, 'status');
  assert.equal((await snapshot()).md, before.md);
  assert.deepEqual((await snapshot()).changes, []);

  // Clipboard API 缺失：同样给失败提示，不抛错。
  await setClipboard('missing');
  await clickCodeControl('[data-codeblock-copy]');
  await waitFor(80);
  calls = await page.evaluate(() => window.__fx.clipboard.calls.slice());
  assert.deepEqual(calls, [], 'API 缺失时不应调用其它剪贴板通道');
  block = await codeBlock(0);
  assert.equal(block.statusState, 'failed');
  assert.match(block.statusText, /复制失败/);
  assert.equal((await snapshot()).md, before.md);
  await setClipboard('ok');

  // 只读（saving）时复制仍可用，且仍只复制 node.textContent。
  await page.evaluate(() => window.__fx.setEditable(false));
  await waitFor(40);
  await clickCodeControl('[data-codeblock-copy]');
  await waitFor(80);
  calls = await page.evaluate(() => window.__fx.clipboard.calls.slice());
  assert.deepEqual(calls, [expected]);
  block = await codeBlock(0);
  assert.equal(block.statusState, 'copied');
  assert.equal((await snapshot()).md, before.md);
});

browserTest('代码块删除：可撤销恢复；前后文保留且立即可写；删唯一块留下可输入空段；只读禁止语言/删除但换行/复制可用', async () => {
  // 有前后文：删除后保留前后文，光标落前一个文本块末尾，立即键入。
  await fresh('前文\n\n```js\nconst a = 1;\n```\n\n后文');
  await clickCodeControl('[data-codeblock-delete]');
  let snap = await snapshot();
  assert.equal(snap.codeBlocks, 0, '删除后节点视图应移除');
  assert.equal(snap.md, '前文\n\n后文');
  assert.equal(snap.changes.length, 1, '删除应是一次真实 docChanged');
  assert.equal(snap.activeInRoot, true, '删除后焦点应回到编辑器');
  assert.equal(snap.anchorInRoot, true);
  assert.equal(await probe(snap.md), snap.md);
  await typeText('X');
  snap = await snapshot();
  assert.equal(snap.md, '前文X\n\n后文', '删除后可直接键入，落在前一个文本块末尾');
  assert.equal(snap.codeBlocks, 0);

  // 删除后立即 undo：一次撤销恢复整块（含语言/内容）。
  const original = '前文\n\n```js\nconst a = 1;\n```\n\n后文';
  await fresh(original);
  await clickCodeControl('[data-codeblock-delete]');
  assert.equal((await snapshot()).md, '前文\n\n后文');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, original, '一次 undo 应恢复块及语言/内容');
  assert.equal(snap.codeBlocks, 1);
  let block = await codeBlock(0);
  assert.equal(block.language, 'js');
  assert.equal(block.triggerLabel, 'js');
  assert.equal(block.text, 'const a = 1;');
  assert.equal(await probe(snap.md), snap.md);

  // 删除唯一块：原地留下可输入空段落，焦点在内，可直接键入；undo 先退键入、再恢复代码块。
  const sole = '```python\nprint(1)\n```';
  await fresh(sole);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(snap.md, '', '唯一块删除后应留下空文档（可继续输入）');
  assert.equal(await page.locator('#mount .tiptap p').count(), 1, '唯一位应替换成空段落');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.anchorInRoot, true);
  assert.equal(snap.changes.length, 1);
  assert.equal(snap.state.canUndo, true);
  await typeText('继续写');
  snap = await snapshot();
  assert.equal(snap.md, '继续写', '删除唯一块后无需点击即可继续输入');
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await page.locator('#mount .tiptap p').first().textContent(), '继续写');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '', '第一次 undo 先撤销删除后的键入');
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, sole, '第二次 undo 恢复唯一代码块（含语言/内容）');
  assert.equal(snap.codeBlocks, 1);
  block = await codeBlock(0);
  assert.equal(block.triggerLabel, 'Python');
  assert.equal(block.text, 'print(1)');
  assert.equal(await probe(snap.md), snap.md);

  // 只读（saving）：语言/删除禁止；打开中的浮层被关闭；换行/复制仍可用；恢复后可操作。
  await fresh('```python\nprint(1)\n```');
  await openLanguage();
  let before = await snapshot();
  assert.equal((await codeBlock(0)).popoverHidden, false);
  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(70);
  block = await codeBlock(0);
  assert.equal(block.readonly, true);
  assert.equal(block.popoverHidden, true, '进入只读应关闭已打开的语言浮层');
  assert.equal(block.triggerExpanded, 'false');
  assert.equal(block.triggerAriaDisabled, 'true');
  assert.equal(block.triggerDisabledClass, true);
  assert.equal(block.triggerHasDisabledAttr, false, '只读用 aria-disabled，不挂原生 disabled');
  assert.equal(block.deleteAriaDisabled, 'true');
  assert.equal(block.deleteDisabledClass, true);
  assert.equal(block.deleteHasDisabledAttr, false);
  // 只读点击语言触发 / 删除：安全 no-op，不抛错、不改文档。
  // Playwright 把 aria-disabled 当作不可点击；force click 仍会派发真实 click，验证引擎侧 no-op。
  await page.locator('.loop-note-code-block [data-codeblock-language-trigger]').click({ force: true });
  await waitFor(60);
  block = await codeBlock(0);
  assert.equal(block.popoverHidden, true, '只读时点击语言不应打开浮层');
  await page.locator('.loop-note-code-block [data-codeblock-delete]').click({ force: true });
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 1, '只读时删除按钮不得删除代码块');
  assert.equal(snap.md, before.md, '只读时语言/删除不得改动文档');
  assert.deepEqual(snap.changes, [], '只读时语言/删除不得触发 onChange');
  // 只读时换行/复制仍可用；换行依旧零事务。
  const beforeWrap = await snapshot();
  await page.locator('.loop-note-code-block [data-codeblock-wrap]').click();
  await waitFor(50);
  block = await codeBlock(0);
  assert.equal(block.wrapped, true, '只读时仍可切换视觉换行');
  assert.equal((await snapshot()).md, before.md);
  assert.equal((await snapshot()).stateCount, beforeWrap.stateCount, '只读换行也不能发事务');
  await page.locator('.loop-note-code-block [data-codeblock-copy]').click();
  await waitFor(80);
  assert.deepEqual(await page.evaluate(() => window.__fx.clipboard.calls.slice()), ['print(1)'], '只读时复制仍可用且只复制代码');
  assert.equal((await codeBlock(0)).statusState, 'copied');

  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
  await waitFor(50);
  block = await codeBlock(0);
  assert.equal(block.readonly, false);
  assert.equal(block.triggerAriaDisabled, 'false');
  assert.equal(block.deleteAriaDisabled, 'false');
  assert.equal(block.triggerDisabledClass, false);
  assert.equal(block.deleteDisabledClass, false);
  // 恢复可编辑：语言可选、删除可用。
  await openLanguage();
  await typeSearch('typescript');
  await page.keyboard.press('Enter');
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```typescript\nprint(1)\n```');
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0, '恢复可编辑后删除应生效');
  assert.equal(snap.md, '');
});

browserTest('代码块语言浮层：点击外部关闭不改语言；多块按块独立切换/撤销；初始只读立即禁用语言/删除', async () => {
  await fresh('```js\nconst first = 1;\n```\n\n```\nsecond\n```');
  // 第二块：打开搜索、输入，然后点击第一块正文（浮层外部）关闭。
  await page.locator('.loop-note-code-block').nth(1).locator('[data-codeblock-code]').click();
  await page.keyboard.press('End');
  await page.locator('.loop-note-code-block').nth(1).locator('[data-codeblock-language-trigger]').click();
  await waitFor(60);
  let second = await codeBlock(1);
  assert.equal(second.popoverHidden, false);
  assert.equal(second.focusOnSearch, true);
  await typeSearch('python');
  second = await codeBlock(1);
  assert.ok(second.options.some(o => o.value === 'python'));
  await page.locator('.loop-note-code-block').nth(0).locator('[data-codeblock-code]').click();
  await waitFor(70);
  second = await codeBlock(1);
  assert.equal(second.popoverHidden, true, '点击浮层外部应关闭语言浮层');
  assert.equal(second.language, '', '关闭浮层不得改写语言');
  let snap = await snapshot();
  assert.equal(snap.md, '```js\nconst first = 1;\n```\n\n```\nsecond\n```');
  assert.deepEqual(snap.changes, [], '打开/搜索/点击外部关闭均不得改文档');
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal(snap.anchorInCode, true, '点击外部后光标应落在被点击的那一块');

  // 第二块选 Python，只改第二块；第一块保持 js（按块独立）。
  await openLanguage(1);
  await typeSearch('python');
  await page.keyboard.press('Enter');
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```js\nconst first = 1;\n```\n\n```python\nsecond\n```');
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal((await codeBlock(1)).language, 'python');
  assert.equal((await codeBlock(0)).triggerLabel, 'js');
  assert.equal((await codeBlock(1)).triggerLabel, 'Python');
  // 撤销只恢复第二块，第一块不变。
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, '```js\nconst first = 1;\n```\n\n```\nsecond\n```');
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal((await codeBlock(1)).triggerLabel, '纯文本');

  // 未知语言打开浮层直接 Enter：选中当前未知项，不改写；再选回纯文本写无语言围栏。
  await fresh('```zig\nconst z = 1;\n```');
  await openLanguage();
  let unknownBlock = await codeBlock(0);
  assert.equal(unknownBlock.options[0].value, 'zig');
  assert.equal(unknownBlock.options[0].selected, 'true');
  await page.keyboard.press('Enter');
  await waitFor(60);
  unknownBlock = await codeBlock(0);
  assert.equal(unknownBlock.popoverHidden, true);
  assert.equal(unknownBlock.language, 'zig', '未知语言浮层直接 Enter 不得改写');
  assert.equal((await snapshot()).md, '```zig\nconst z = 1;\n```');
  assert.deepEqual((await snapshot()).changes, [], '选择当前未知项不应产生内容事务');
  await openLanguage();
  await typeSearch('plain');
  const plainOptions = (await codeBlock(0)).options.map(o => o.value);
  assert.ok(plainOptions.includes(''), '搜索 plain 应命中纯文本');
  await page.keyboard.press('Enter');
  await waitFor(60);
  const plainSnap = await snapshot();
  assert.equal(plainSnap.md, '```\nconst z = 1;\n```', '选回纯文本应写无语言围栏');
  assert.equal((await codeBlock(0)).language, '');
  assert.equal((await codeBlock(0)).triggerLabel, '纯文本');

  // 初始只读创建（如保存中打开）：视图立即只读；语言/删除 no-op；恢复后可编辑。
  await fresh('```python\nprint(1)\n```', { editable: false });
  await waitFor(40);
  let block = await codeBlock(0);
  assert.equal(block.readonly, true);
  assert.equal(block.triggerAriaDisabled, 'true');
  assert.equal(block.deleteAriaDisabled, 'true');
  await page.locator('.loop-note-code-block [data-codeblock-language-trigger]').click({ force: true });
  await page.locator('.loop-note-code-block [data-codeblock-delete]').click({ force: true });
  await waitFor(60);
  snap = await snapshot();
  assert.equal(snap.md, '```python\nprint(1)\n```');
  assert.equal(snap.codeBlocks, 1);
  assert.deepEqual(snap.changes, []);
  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
  await waitFor(50);
  block = await codeBlock(0);
  assert.equal(block.readonly, false);
  assert.equal(block.triggerAriaDisabled, 'false');
  assert.equal(block.deleteAriaDisabled, 'false');
});

browserTest('代码块语言切换后立刻键入：键入独立成撤销步，一次 undo 只去键入仍保留新语言，再次 undo 才还原语言', async () => {
  await fresh('```js\nlet a = 1;\n```');
  await page.locator('.loop-note-code-block [data-codeblock-code]').click();
  await page.keyboard.press('End');
  await openLanguage();
  await typeSearch('pyth');
  await page.keyboard.press('Enter');
  await waitFor(20);
  // 切语言后立刻键入（远小于 500ms 的历史合并窗口）。
  await page.keyboard.type('X');
  await waitFor(40);
  let snap = await snapshot();
  assert.equal(snap.md, '```python\nlet a = 1;X\n```');
  assert.equal((await codeBlock(0)).triggerLabel, 'Python');
  assert.deepEqual(snap.changes, [
    '```python\nlet a = 1;\n```',
    '```python\nlet a = 1;X\n```',
  ], '切语言与紧随的键入应是两次独立 onChange');

  // 一次 undo：只撤销 X，语言仍是 Python。
  assert.equal(await cmd('undo'), true);
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.md, '```python\nlet a = 1;\n```', '一次 undo 只去键入，仍保留 Python');
  assert.equal((await codeBlock(0)).language, 'python');
  assert.equal((await codeBlock(0)).triggerLabel, 'Python');

  // 第二次 undo：才还原切语言前的 js（未知既有语言原样显示）。
  assert.equal(await cmd('undo'), true);
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.md, '```js\nlet a = 1;\n```', '第二次 undo 才还原原语言');
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal((await codeBlock(0)).triggerLabel, 'js');
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('代码块删除（引用）：仅含代码块的引用一并移除并保持严格定点可保存；保留非空兄弟；嵌套引用；删后顶层补 P 可输入；undo 完整恢复', async () => {
  const blockquoteCount = () => page.locator('#mount .tiptap blockquote').count();

  // 1) 引用内仅代码块，引用前后有正文：删除后空引用消失，前后文保留，结果严格定点。
  const quoted = '前文\n\n> ```js\n> const a = 1;\n> ```\n\n后文';
  await fresh(quoted);
  let snap = await snapshot();
  assert.equal(snap.md, quoted, '前置：引用内仅代码块应原样解析/序列化');
  assert.equal(await blockquoteCount(), 1);
  assert.equal((await codeBlock(0)).language, 'js');
  let info = await inspect(quoted);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await blockquoteCount(), 0, '仅含被删代码块的空引用应一并移除');
  assert.equal(snap.md, '前文\n\n后文', '删除后不得留下空引用 `>` 或空段落');
  assert.equal(await probe(snap.md), snap.md, '删除结果应为 probe 严格定点');
  info = await inspect(snap.md);
  assert.equal(info.stable, true, '删除后 inspect 应稳定');
  assert.equal(info.byteIdentical, true, '删除后应逐字严格定点（可保存）');
  assert.deepEqual(info.reasons, []);
  assert.equal(snap.changes.length, 1);
  assert.equal(snap.activeInRoot, true);
  await typeText('续');
  snap = await snapshot();
  assert.equal(snap.md, '前文续\n\n后文', '删除后可直接输入，且不会重新落入空引用');
  // 删除已封口：第一次 undo 撤键入，第二次 undo 恢复整段引用+代码块。
  assert.equal(await cmd('undo'), true);
  await waitFor(50);
  snap = await snapshot();
  assert.equal(snap.md, '前文\n\n后文');
  assert.equal(await blockquoteCount(), 0);
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, quoted, 'undo 应恢复引用与代码块（含语言/内容）');
  assert.equal(await blockquoteCount(), 1);
  assert.equal(snap.codeBlocks, 1);
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal((await codeBlock(0)).text, 'const a = 1;');
  assert.equal(await probe(snap.md), snap.md);

  // 2) 引用是全文唯一内容：移除引用后顶层补空段落，焦点在内可直接输入；undo 先退键入再恢复引用。
  const onlyQuote = '> ```js\n> const a = 1;\n> ```';
  await fresh(onlyQuote);
  assert.equal((await snapshot()).md, onlyQuote);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await blockquoteCount(), 0, '全文仅剩的空引用必须移除');
  assert.equal(snap.md, '', '删除后文档为空（顶层空段落）');
  assert.equal(await page.locator('#mount .tiptap > p').count(), 1, '必要时顶层补一个空段落');
  assert.equal(snap.activeInRoot, true);
  assert.equal(snap.anchorInRoot, true);
  assert.equal(snap.changes.length, 1);
  assert.equal(await probe(snap.md), snap.md);
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  await typeText('继续写');
  snap = await snapshot();
  assert.equal(snap.md, '继续写', '删掉唯一引用代码块后可直接在顶层段落输入');
  assert.equal(await blockquoteCount(), 0);
  assert.equal(await cmd('undo'), true);
  await waitFor(60);
  assert.equal((await snapshot()).md, '', '第一次 undo 先撤删除后的键入');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, onlyQuote, '第二次 undo 恢复引用+代码块');
  assert.equal(await blockquoteCount(), 1);
  assert.equal(snap.codeBlocks, 1);
  assert.equal((await codeBlock(0)).language, 'js');
  assert.equal((await codeBlock(0)).text, 'const a = 1;');
  assert.equal(await probe(snap.md), snap.md);
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 3) 引用内还有非空兄弟：只删代码块，引用与兄弟保留，结果严格定点。
  const withSiblingAfter = '> ```js\n> const a = 1;\n> ```\n>\n> 引用后续';
  await fresh(withSiblingAfter);
  assert.equal((await snapshot()).md, withSiblingAfter);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await blockquoteCount(), 1, '引用内仍有非空兄弟时应保留引用');
  assert.equal((await page.locator('#mount .tiptap blockquote').textContent()).trim(), '引用后续');
  assert.equal(snap.md, '> 引用后续');
  assert.equal(await probe(snap.md), snap.md);
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  assert.equal((await snapshot()).md, withSiblingAfter, 'undo 恢复引用内代码块与兄弟');
  assert.equal(await blockquoteCount(), 1);

  const withSiblingBefore = '> 引用前文\n>\n> ```js\n> const a = 1;\n> ```';
  await fresh(withSiblingBefore);
  assert.equal((await snapshot()).md, withSiblingBefore);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await blockquoteCount(), 1, '引用内非空前文兄弟应保留');
  assert.equal(snap.md, '> 引用前文');
  assert.equal(await probe(snap.md), snap.md);
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);

  // 4) 嵌套引用内仅代码块：空引用祖先链全部移除；顶层补 P；undo 恢复两层引用。
  const nested = '> > ```js\n> > const a = 1;\n> > ```';
  await fresh(nested);
  assert.equal((await snapshot()).md, nested);
  assert.equal(await blockquoteCount(), 2);
  await clickCodeControl('[data-codeblock-delete]');
  snap = await snapshot();
  assert.equal(snap.codeBlocks, 0);
  assert.equal(await blockquoteCount(), 0, '嵌套的空引用祖先应全部移除');
  assert.equal(snap.md, '');
  assert.equal(await page.locator('#mount .tiptap > p').count(), 1);
  assert.equal(snap.activeInRoot, true);
  assert.equal(await probe(snap.md), snap.md);
  info = await inspect(snap.md);
  assert.equal(info.stable, true);
  assert.equal(info.byteIdentical, true);
  await typeText('甲');
  assert.equal((await snapshot()).md, '甲', '嵌套引用删除后可直接在顶层输入');
  assert.equal(await cmd('undo'), true);
  await waitFor(60);
  assert.equal((await snapshot()).md, '');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  snap = await snapshot();
  assert.equal(snap.md, nested, 'undo 应恢复两层引用+代码块');
  assert.equal(await blockquoteCount(), 2);
  assert.equal(snap.codeBlocks, 1);
  assert.equal((await codeBlock(0)).triggerLabel, 'js');
  assert.equal(await probe(snap.md), snap.md);
});

browserTest('斜杠命令：空段落输入 / 唤出块菜单，筛选后 Enter 插入标题，触发文本不写进 Markdown', async () => {
  await fresh('');
  await page.locator('#mount .tiptap').click();
  await waitFor(20);
  await page.keyboard.type('/');
  await waitFor(60);
  let menu = await slashState();
  assert.equal(menu.exists, true, '应在 body 上创建斜杠菜单');
  assert.equal(menu.hidden, false, '输入 / 后菜单应可见');
  assert.equal(menu.inBody, true, '浮层挂 body，不进入文档结构');
  assert.equal(menu.role, 'listbox');
  assert.ok(menu.itemCount >= 10, `空查询应列出全部块，实际 ${menu.itemCount}`);
  assert.equal(menu.activeId, 'text', '默认选中第一项');
  assert.equal(menu.items.filter(item => item.active).length, 1, '同时只能有一项高亮');
  assert.equal((await snapshot()).md, '/', '斜杠先作为普通文本键入');

  await page.keyboard.type('h2');
  await waitFor(60);
  menu = await slashState();
  assert.deepEqual(menu.itemIds, ['h2'], '输入 h2 应只剩标题 2');
  await page.keyboard.press('Enter');
  await waitFor(80);
  assert.equal((await slashState()).hidden, true, '执行后菜单收起');
  await typeText('小结');
  const snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '## 小结', '触发文本 /h2 不应留在正文');
  assert.equal(await probe(snap.md), snap.md, '斜杠命令结果应为严格定点');
  assert.equal(snap.state.commands.heading, true);
});

browserTest('斜杠命令：Esc 只关菜单且保留 /query，退格删掉斜杠后自动收起，无匹配时不弹空面板', async () => {
  await fresh('');
  await page.locator('#mount .tiptap').click();
  await page.keyboard.type('/');
  await waitFor(60);
  await page.keyboard.press('Escape');
  await waitFor(60);
  assert.equal((await slashState()).hidden, true, 'Esc 应关闭菜单');
  assert.equal((await snapshot()).md, '/', 'Esc 不改文档，斜杠文本保留');

  await page.keyboard.type('zzz');
  await waitFor(60);
  assert.equal((await slashState()).hidden, true, '没有匹配项时不显示空面板');
  assert.equal((await snapshot()).md, '/zzz', '不匹配也不改写正文');

  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Backspace');
    await waitFor(15);
  }
  await page.keyboard.type('你');
  await waitFor(50);
  assert.equal((await snapshot()).md, '你', '删掉斜杠后不再触发菜单，正文照常输入');
});

browserTest('斜杠命令：表格单元格内只保留当前可用的行内项，块级项被过滤', async () => {
  await fresh('');
  assert.equal(await cmd('table'), true);
  await waitFor(80);
  const before = (await snapshot()).md;
  const cells = page.locator('#mount .tiptap th, #mount .tiptap td');
  await cells.nth(0).click();
  await waitFor(40);
  await page.keyboard.type('/');
  await waitFor(70);
  const menu = await slashState();
  assert.equal(menu.hidden, false);
  assert.deepEqual(menu.itemIds, ['image', 'link'], '表内只应剩行内可用的项');
  await page.keyboard.press('Escape');
  await waitFor(60);
  await page.keyboard.press('Backspace');
  await waitFor(60);
  assert.equal((await snapshot()).md, before, '取消后表格应回到原样');
});

browserTest('块手柄：悬停顶层块出现手柄，菜单上移真实改变 Markdown 顺序且可撤销', async () => {
  const source = '第一段\n\n第二段\n\n第三段';
  await fresh(source);
  assert.equal(await page.locator('#mount .tiptap > p').count(), 3);
  await page.locator('#mount .tiptap > p').nth(2).hover();
  await waitFor(90);
  let block = await blockState();
  assert.equal(block.handleExists, true, '悬停后应创建手柄');
  assert.equal(block.handleHidden, false, '悬停块时手柄可见');
  assert.equal(block.handleInBody, true, '手柄挂 body，不进入文档结构');
  assert.equal(block.expanded, 'false');
  assert.match(String(block.handleLabel), /块操作/);

  assert.equal(await page.evaluate(() => window.__fx.blockHandleClick()), true);
  await waitFor(60);
  block = await blockState();
  assert.equal(block.menuHidden, false, '点击手柄应打开菜单');
  assert.equal(block.expanded, 'true');
  assert.equal(block.focusInMenu, true, '打开后焦点进入第一个可用项');
  assert.equal(block.items.find(item => item.action === 'move-up').disabled, false);
  assert.equal(block.items.find(item => item.action === 'move-down').disabled, true, '最后一块不能再下移');
  assert.equal(block.items.find(item => item.action === 'delete').disabled, false);
  assert.equal(block.items.find(item => item.action === 'to-ul').disabled, false);

  assert.equal(await page.evaluate(() => window.__fx.blockClick('move-up')), true);
  await waitFor(90);
  let snap = await snapshot();
  assert.equal(snap.md, '第一段\n\n第三段\n\n第二段', '上移应只交换相邻块');
  assert.equal(await probe(snap.md), snap.md, '移动后应为严格定点');
  assert.equal((await blockState()).handleHidden, true, '操作后手柄收起，避免位置过期');

  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  assert.equal((await snapshot()).md, source, '一次 undo 应恢复原顺序');
});

browserTest('块菜单：复制、转标题、转回正文、转列表、删除都只产生一次可撤销事务且严格定点', async () => {
  await fresh('一段文字');
  const hoverParagraph = async (index = 0) => {
    await page.locator('#mount .tiptap > p').nth(index).hover();
    await waitFor(90);
    assert.equal((await blockState()).handleHidden, false, '悬停后手柄应可见');
    assert.equal(await page.evaluate(() => window.__fx.blockHandleClick()), true);
    await waitFor(50);
  };

  await hoverParagraph(0);
  assert.equal(await page.evaluate(() => window.__fx.blockClick('duplicate')), true);
  await waitFor(90);
  let snap = await snapshot();
  assert.equal(snap.md, '一段文字\n\n一段文字', '复制块应插入一份相同内容');
  assert.equal(snap.changes.length, 1, '复制只应触发一次 onChange');
  assert.equal(await probe(snap.md), snap.md);

  await hoverParagraph(0);
  assert.equal(await page.evaluate(() => window.__fx.blockClick('to-h2')), true);
  await waitFor(90);
  snap = await snapshot();
  assert.equal(snap.md.trimEnd(), '## 一段文字\n\n一段文字', '转标题应只改块类型');
  assert.equal(await probe(snap.md), snap.md);

  await page.locator('#mount .tiptap h2').hover();
  await waitFor(90);
  assert.equal(await page.evaluate(() => window.__fx.blockHandleClick()), true);
  await waitFor(50);
  assert.equal(await page.evaluate(() => window.__fx.blockClick('to-text')), true);
  await waitFor(90);
  snap = await snapshot();
  assert.equal(snap.md, '一段文字\n\n一段文字', '标题应能转回正文');
  assert.equal(await probe(snap.md), snap.md);

  await hoverParagraph(1);
  assert.equal(await page.evaluate(() => window.__fx.blockClick('to-ul')), true);
  await waitFor(90);
  snap = await snapshot();
  assert.equal(snap.md, '一段文字\n\n- 一段文字', '转无序列表');
  assert.equal(await probe(snap.md), snap.md, '转列表后应严格定点');

  await page.locator('#mount .tiptap li').hover();
  await waitFor(90);
  assert.equal(await page.evaluate(() => window.__fx.blockHandleClick()), true);
  await waitFor(50);
  assert.equal(await page.evaluate(() => window.__fx.blockClick('delete')), true);
  await waitFor(90);
  snap = await snapshot();
  assert.equal(snap.md, '一段文字', '删除块应移除整个列表');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  assert.equal((await snapshot()).md, '一段文字\n\n- 一段文字', 'undo 应恢复被删除的列表块');
});

browserTest('只读（保存中）：块手柄不出现，已打开的斜杠菜单立即收起', async () => {
  await fresh('一段文字');
  await page.locator('#mount .tiptap > p').hover();
  await waitFor(90);
  assert.equal((await blockState()).handleHidden, false);

  await page.locator('#mount .tiptap > p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await waitFor(70);
  assert.equal((await slashState()).hidden, false, '前置条件：菜单已打开');

  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(80);
  assert.equal((await slashState()).hidden, true, '切只读后菜单必须收起');
  const block = await blockState();
  assert.ok(!block.handleExists || block.handleHidden === true, '只读时手柄不显示');
  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
});

browserTest('查找替换：Ctrl/⌘+F 打开并高亮全部命中，Enter/Shift+Enter 循环跳转，替换与全部替换各为一次可撤销事务且严格定点', async () => {
  await fresh('流程一\n\n流程二\n\n流程三');
  await page.locator('#mount .tiptap').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+f');
  await waitFor(90);
  let bar = await findState();
  assert.equal(bar.exists, true, 'Ctrl+F 应创建查找浮层');
  assert.equal(bar.hidden, false);
  assert.equal(bar.inBody, true, '浮层挂 body，不进入文档结构');
  assert.equal(bar.role, 'search');
  assert.equal(bar.queryFocused, true, '打开后焦点进入查找框');
  assert.equal(bar.count, '0/0');
  assert.equal(bar.prevDisabled, true);
  assert.equal(bar.nextDisabled, true);
  assert.equal(bar.replaceDisabled, true);

  assert.equal(await page.evaluate(() => window.__fx.findType('query', '流程')), true);
  await waitFor(90);
  bar = await findState();
  assert.equal(bar.count, '1/3', '三处命中，当前是第一个');
  assert.equal(bar.hitCount, 3, '全部命中都要高亮');
  assert.deepEqual(bar.hitTexts, ['流程', '流程', '流程']);
  assert.equal(bar.activeHitText, '流程');
  assert.equal(bar.replaceDisabled, false);
  let snap = await snapshot();
  assert.deepEqual(snap.changes, [], '查找与跳转不得改文档');
  assert.equal(snap.md, '流程一\n\n流程二\n\n流程三');

  await page.keyboard.press('Enter');
  await waitFor(70);
  assert.equal((await findState()).count, '2/3', 'Enter 跳到下一个命中');
  await page.keyboard.press('Enter');
  await waitFor(70);
  assert.equal((await findState()).count, '3/3');
  await page.keyboard.press('Enter');
  await waitFor(70);
  assert.equal((await findState()).count, '1/3', '到末尾后循环回第一个');
  await page.keyboard.press('Shift+Enter');
  await waitFor(70);
  assert.equal((await findState()).count, '3/3', 'Shift+Enter 回到上一个');

  assert.equal(await page.evaluate(() => window.__fx.findType('replace', '步骤')), true);
  await waitFor(60);
  assert.equal(await page.evaluate(() => window.__fx.findClick('replace')), true);
  await waitFor(90);
  snap = await snapshot();
  assert.equal(snap.md, '流程一\n\n流程二\n\n步骤三', '替换只改当前命中');
  assert.equal(snap.changes.length, 1, '替换只触发一次 onChange');
  assert.equal(await probe(snap.md), snap.md, '替换结果应为严格定点');

  assert.equal(await page.evaluate(() => window.__fx.findClick('replace-all')), true);
  await waitFor(110);
  snap = await snapshot();
  assert.equal(snap.md, '步骤一\n\n步骤二\n\n步骤三', '全部替换应覆盖剩余命中');
  assert.equal(snap.changes.length, 2, '全部替换只触发一次 onChange');
  assert.equal(await probe(snap.md), snap.md, '全部替换结果应为严格定点');
  bar = await findState();
  assert.equal(bar.count, '0/0', '替换后没有剩余命中');
  assert.equal(bar.hitCount, 0);

  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  assert.equal((await snapshot()).md, '流程一\n\n流程二\n\n步骤三', '一次 undo 应只退全部替换');
  assert.equal(await cmd('undo'), true);
  await waitFor(70);
  assert.equal((await snapshot()).md, '流程一\n\n流程二\n\n流程三', '再 undo 一次应回到最初');

  assert.equal(await page.evaluate(() => window.__fx.findClick('close')), true);
  await waitFor(80);
  assert.equal((await findState()).hidden, true, '关闭后浮层隐藏');
  assert.equal((await snapshot()).activeInRoot, true, '关闭查找后焦点回到编辑器');
});

browserTest('查找替换只读：查找/跳转仍可用，替换按钮与命令禁用；Esc 关浮层并交还焦点', async () => {
  await fresh('甲甲甲');
  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(50);
  assert.equal(await cmd('find'), true, '只读时也能打开查找');
  await waitFor(70);
  let bar = await findState();
  assert.equal(bar.hidden, false);
  assert.equal(bar.queryFocused, true);
  assert.equal(await page.evaluate(() => window.__fx.findType('query', '甲')), true);
  await waitFor(80);
  bar = await findState();
  assert.equal(bar.count, '1/3');
  assert.equal(bar.hitCount, 3);
  assert.equal(bar.replaceDisabled, true, '只读时「替换」禁用');
  assert.equal(bar.replaceAllDisabled, true, '只读时「全部替换」禁用');
  assert.equal(bar.replaceInputDisabled, true, '只读时替换输入框禁用');
  assert.equal(await cmd('find-replace'), false, '只读时替换命令必须返回 false');
  assert.equal(await cmd('find-replace-all'), false);
  const snap = await snapshot();
  assert.equal(snap.md, '甲甲甲', '只读查找不得改文档');
  assert.deepEqual(snap.changes, []);
  assert.equal(await cmd('find-next'), true, '只读时仍可跳转');

  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
  await waitFor(50);
  await page.keyboard.press('Escape');
  await waitFor(90);
  assert.equal((await findState()).hidden, true, 'Esc 关闭查找浮层');
  assert.equal((await snapshot()).activeInRoot, true, '焦点回到编辑器');
});

browserTest('文档大纲：按标题生成层级目录，点击真实跳转并聚焦，文档变化刷新，只读仍可见', async () => {
  await fresh('没有标题的正文');
  assert.equal(await cmd('outline'), true);
  await waitFor(80);
  let outline = await outlineState();
  assert.equal(outline.exists, true);
  assert.equal(outline.hidden, false);
  assert.equal(outline.inBody, true, '大纲挂 body，不进入文档结构');
  assert.equal(outline.role, 'navigation');
  assert.equal(outline.itemCount, 0);
  assert.equal(outline.emptyHidden, false, '没有标题时给出空态提示');
  assert.equal(await cmd('outline-close'), true);
  await waitFor(60);

  await fresh('# 第一章\n\n正文一\n\n## 第一节\n\n正文二\n\n### 细节\n\n正文三');
  assert.equal(await cmd('outline'), true);
  await waitFor(90);
  outline = await outlineState();
  assert.equal(outline.hidden, false);
  assert.deepEqual(outline.items.map(item => item.text), ['第一章', '第一节', '细节']);
  assert.deepEqual(outline.items.map(item => item.level), ['1', '2', '3']);
  assert.equal(outline.emptyHidden, true);

  assert.equal(await page.evaluate(() => window.__fx.outlineClick(1)), true);
  await waitFor(90);
  let caret = await page.evaluate(() => window.__fx.caret());
  assert.equal(caret.inRoot, true);
  assert.equal(caret.tag, 'H2', '点击目录应把光标送到对应标题');
  assert.equal(caret.text, '第一节');
  assert.equal(caret.focused, true, '跳转后焦点回到编辑器');
  outline = await outlineState();
  assert.equal(outline.items.filter(item => item.active).length, 1, '同时只高亮一个标题');
  assert.equal(outline.items[1].active, true);
  assert.equal(outline.items[1].current, 'true');

  const before = (await snapshot()).md;
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## 第二节');
  await waitFor(140);
  outline = await outlineState();
  assert.deepEqual(outline.items.map(item => item.text), ['第一章', '第一节', '细节', '第二节'], '文档变化后大纲应刷新');
  assert.equal(outline.items[3].level, '2');
  assert.equal(outline.items[3].active, true, '光标所在标题高亮');
  const typed = await snapshot();
  assert.equal(typed.md, before + '\n\n## 第二节', '输入规则生成标题后再序列化仍为标题语法');
  assert.equal(await probe(typed.md), typed.md);

  assert.equal(await cmd('outline'), true);
  await waitFor(70);
  assert.equal((await outlineState()).hidden, true, '再次点击大纲应收起');

  assert.equal(await page.evaluate(() => window.__fx.setEditable(false)), false);
  await waitFor(50);
  assert.equal(await cmd('outline'), true, '只读时大纲仍可打开（阅读辅助）');
  await waitFor(80);
  outline = await outlineState();
  assert.equal(outline.hidden, false);
  assert.equal(await page.evaluate(() => window.__fx.outlineClick(0)), true);
  await waitFor(80);
  caret = await page.evaluate(() => window.__fx.caret());
  assert.equal(caret.tag, 'H1', '只读时点击目录也能定位');
  assert.equal(caret.text, '第一章');
  assert.equal(await page.evaluate(() => window.__fx.setEditable(true)), true);
  await waitFor(50);
  assert.equal(await cmd('outline-close'), true);
  await waitFor(60);
  assert.equal((await outlineState()).hidden, true);
  assert.equal((await snapshot()).md, typed.md, '大纲操作不改文档');
});

browserTest('全程隔离证据：0 个外网请求、0 个页面异常、0 个控制台错误', async () => {
  assert.deepEqual(externalRequests, [], `不应有任何外网请求：${JSON.stringify(externalRequests)}`);
  assert.deepEqual(pageErrors, [], `不应有 pageerror：${pageErrors.join('\n')}`);
  assert.deepEqual(consoleErrors, [], `不应有 console error：${consoleErrors.join('\n')}`);
});
