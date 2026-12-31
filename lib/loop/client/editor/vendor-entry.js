/**
 * DeepStudy 笔记所见即所得引擎（vanilla Tiptap 3.35.3，生产入口）。
 *
 * 对外导出（构建侧打进 factory 作用域的 NoteEditorVendor）：
 *   createNoteEngine({ element, markdown, onChange, onState, onSave }) -> engine
 *   probeNoteMarkdown(source) -> string
 *   inspectNoteMarkdown(source) -> { ok, stable, markdown, byteIdentical, idempotent, reasons }
 *
 * engine = { getMarkdown(), roundTrip(markdown), command(action, arg),
 *            setEditable(bool), setTranslator(fn), destroy() }
 *
 * 依赖：@tiptap/core、@tiptap/starter-kit、@tiptap/extension-table、
 * @tiptap/markdown、@tiptap/extension-highlight、@tiptap/extension-list、
 * @tiptap/pm。无 React、无 CSS/静态资源、无外网请求、无用户数据存储。
 *
 * 额外说明见同目录 README.md。
 */

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit, createTable } from '@tiptap/extension-table';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { Highlight } from '@tiptap/extension-highlight';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { undoDepth, redoDepth } from '@tiptap/pm/history';
import { AllSelection, TextSelection } from '@tiptap/pm/state';

import { splitFrontmatter } from './frontmatter.js';
import {
  normalizeSafeHref,
  sanitizeLinkJson,
  collectUnsafeLinkReasons,
  collectTokenRisks,
  isNoteAssetHref,
} from './link-safety.js';
import {
  getTableContext,
  selectMatrixCell,
  exitTableToParagraph,
} from './table-context.js';
import { NotePaste } from './note-extensions.js';
import { NoteFormula, canInsertFormula, formulaSession, matchNoteFormula } from './formula.js';
import { NoteFormatPainter, noteFormatState, runNoteFormat } from './format-painter.js';
export { matchNoteFormula };
import { NoteSlashMenu, noteSlashMenuOpen } from './slash-menu.js';
import { NoteBlockHandle } from './block-handle.js';
import { NoteFindReplace, NOTE_FIND_ACTIONS, noteFindOpen, runFindAction } from './find-replace.js';
import { NoteOutline, NOTE_OUTLINE_ACTIONS, runOutlineAction } from './outline.js';
import { NoteImage, normalizeNoteImageSrc, noteAssetId, NOTE_ASSET_SCHEME } from './image-node.js';
import { extendStarterKitWithCodeBlock } from './code-block-view.js';
import { setNoteEditorTranslator, noteEditorT } from './i18n.js';

/** 所有可派发的 action 名（`image` 只接受笔记库受控引用或 data URL，见 image-node.js）。 */
export const NOTE_ENGINE_ACTIONS = Object.freeze([
  'undo', 'redo',
  'bold', 'italic', 'underline', 'strike', 'highlight', 'code',
  'heading', 'quote', 'ul', 'ol', 'indent', 'outdent', 'codeblock', 'hr',
  'table', 'task', 'link', 'unlink',
  'row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete', 'table-align',
  'image', 'formula', 'painter', 'clear-format',
  'find', 'find-next', 'find-prev', 'find-replace', 'find-replace-all', 'find-close',
  'outline', 'outline-close',
]);

/** 只改视图/选区、不改文档的动作：只读（保存中）也允许；替换在内部再校验可编辑。 */
const VIEW_ONLY_ACTIONS = new Set([...NOTE_FIND_ACTIONS, ...NOTE_OUTLINE_ACTIONS]);

const TABLE_BLOCKED_ACTIONS = new Set([
  'heading', 'quote', 'ul', 'ol', 'task', 'indent', 'outdent', 'codeblock', 'hr', 'table',
]);

const PROBE_EDITOR_OPTIONS = Object.freeze({
  injectCSS: false,
  autofocus: false,
  enableInputRules: false,
  enablePasteRules: false,
});

// 在 StarterKit 展开后的同一个 codeBlock 扩展实例上仅扩展 addNodeView：
// 保持 StarterKit 的 CodeBlock schema、Markdown parse/render、命令与快捷键不变，
// 不直接依赖 @tiptap/extension-code-block，也不重复注册第二个 codeBlock 节点。
const NoteStarterKit = extendStarterKitWithCodeBlock(StarterKit);

function buildNoteExtensions(hooks = {}, assetsById, formula = {}) {
  const slash = hooks && typeof hooks === 'object' ? hooks : {};
  return [
    NoteStarterKit.configure({
      // 不使用 TrailingNode：它会在“首次点击已有表格/列表”这类纯选区事务上
      // 追加空段落（appendTransaction → docChanged），把用户的第一次点击误报成
      // onChange，并让严格定点的旧稿在点击后被改写尾随空行。表后段落改由
      // “插入表格/在表内按 Escape”显式补齐，行为更可控。
      trailingNode: false,
      link: {
        openOnClick: false,
        // 不自动把裸 URL/邮箱变成链接：marked 的裸 URL tokenizer 在解析侧也
        // 已禁用，两侧一致才能保证“键入 URL 原样保存、再次解析仍是同一文本”，
        // 也避免旧稿里的裸 URL 被强制改写成 [url](url) 而只能回退原文。
        autolink: false,
        linkOnPaste: false,
        enableClickSelection: false,
        protocols: ['http', 'https'],
        isAllowedUri: url => normalizeSafeHref(url) !== null,
        shouldAutoLink: url => normalizeSafeHref(url) !== null,
      },
    }),
    Highlight,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit,
    assetsById ? NoteImage.configure({ resolveAsset: id => assetsById.get(id) }) : NoteImage,
    NoteFormula.configure(formula),
    NoteFormatPainter,
    Markdown.configure({ marked: createSafeMarkedInstance() }),
    NotePaste,
    NoteSlashMenu.configure({
      run: typeof slash.run === 'function' ? slash.run : null,
      resolve: typeof slash.resolve === 'function' ? slash.resolve : null,
    }),
    NoteBlockHandle,
    NoteFindReplace,
    NoteOutline,
  ];
}

/**
 * 构造一份“禁用裸 URL/邮箱自动链接”的 marked 实例，供 @tiptap/markdown 的
 * MarkdownManager 使用。显式 `[text](url)` 与 `<https://…>` 仍正常解析；
 * 仅关闭 GFM 风格裸 URL/邮箱 tokenizer（tokenizer.url），避免保存出的纯文本
 * URL 在 probe 重新解析时被改写成链接（否则引擎自产输出不是严格定点）。
 *
 * 不直接 import 'marked'：从 @tiptap/markdown 的 MarkdownManager 默认实例
 * 取得同一版本的 Tokenizer 构造器，再覆盖 url/autolink 方法。
 */
function createSafeMarkedInstance() {
  const marked = new MarkdownManager({ extensions: [] }).instance;
  try {
    const tokenizer = new marked.Tokenizer();
    tokenizer.url = () => undefined;
    marked.setOptions({ tokenizer });
  } catch {
    // 极端情况下退回默认 marked；此时内容仍可编辑，只是裸 URL 可能使严格门控判定不稳定。
  }
  return marked;
}

/** 只读、detached 的探查用 Editor：不插入页面 DOM、不触发业务回调。 */
function createProbeEditor(bodyMarkdown) {
  return new Editor({
    element: null,
    extensions: buildNoteExtensions(),
    content: bodyMarkdown,
    contentType: 'markdown',
    editable: false,
    ...PROBE_EDITOR_OPTIONS,
  });
}

/**
 * 在构造任何编辑器/DOM 之前，先用纯 JS 的 marked lexer 扫描“不支持的原始
 * 结构”：图片、原始 HTML（<u> 除外）、非 http/https 链接。这样原始
 * `<img>/<iframe>/<script>` 等 HTML 根本不会进入 generateJSON/DOMParser，
 * 图片 Markdown 也无需先挂载一个会丢 URL 的编辑器。
 *
 * 只额外注册数学词法器，公式中的不等式（例如 0<x>1）不作为 HTML 标签处理。
 * @param {string} bodyMarkdown
 * @returns {string[]}
 */
function scanMarkdownRisks(bodyMarkdown) {
  try {
    const manager = new MarkdownManager({ extensions: [NoteFormula], marked: createSafeMarkedInstance() });
    const tokens = manager.createLexer().lex(bodyMarkdown) || [];
    return collectTokenRisks(tokens);
  } catch {
    return ['parse-error'];
  }
}

/**
 * 同一生产管线（extensions/schema/MarkdownManager/frontmatter/链接净化）的
 * 探查：解析 → 净化 → 序列化 → 再往返一次。绝不 throw；异常时 stable=false。
 *
 * 注意：`stable` 是保守的“语义可稳定重开”结论（无已知 lossy 结构且二次往返
 * 幂等）；严格逐字入场门控请用 `byteIdentical`（或 probeNoteMarkdown===source）。
 * 表格对齐/空行/末尾换行等会被规范化，因此旧稿 byteIdentical 常为 false。
 *
 * @param {unknown} source
 * @returns {{ ok: boolean, stable: boolean, markdown: string, byteIdentical: boolean, idempotent: boolean, reasons: string[] }}
 */
export function inspectNoteMarkdown(source, liveDoc) {
  const input = typeof source === 'string' ? source : source == null ? '' : String(source);
  let editor = null;
  try {
    const split = splitFrontmatter(input);
    const prefix = split.prefix;
    // 空正文是合法的新笔记（也是绝大多数新笔记的起点），直接给出稳定结论。
    if (split.body === '' && !liveDoc) {
      return {
        ok: true,
        stable: true,
        markdown: prefix,
        byteIdentical: prefix === input,
        idempotent: true,
        reasons: [],
      };
    }

    // 安全闸门：先扫描、后建 DOM。检测到图片/原始 HTML/非白名单链接时，
    // 不解析、不构造 DOM、不序列化，直接保守返回 unstable（markdown 原样
    // 回显，供诊断；绝不可当作可入场/可保存的结论）。调用方须先看 stable。
    const preReasons = scanMarkdownRisks(split.body);
    if (preReasons.length > 0) {
      if (preReasons.includes('parse-error')) {
        return {
          ok: false,
          stable: false,
          markdown: input,
          byteIdentical: true,
          idempotent: false,
          reasons: preReasons,
        };
      }
      return {
        ok: true,
        stable: false,
        markdown: input,
        byteIdentical: true,
        idempotent: false,
        reasons: preReasons,
      };
    }

    editor = createProbeEditor(split.body);
    const manager = editor.markdown;
    const rawJson = editor.getJSON();
    const reasons = new Set();
    // Markdown 字符串即使幂等，公式也可能在重开时变回文本，或在表格中多出 <br>。
    // 仅可视化保存时核对语义；不把分隔符本身的安全切换视为内容变化。
    if (liveDoc) {
      const signature = doc => {
        const math = [];
        const walk = node => {
          if (node.type === 'formula') math.push([node.attrs.tex, node.attrs.display]);
          else node.content?.forEach(walk);
        };
        walk(doc);
        return JSON.stringify(math);
      };
      if (signature(liveDoc) !== signature(rawJson)) reasons.add('formula-changed');
    }

    // 1) token 级：图片（不安装 Image，URL 会丢）/ 原始 HTML。
    let tokens = [];
    try {
      tokens = manager.createLexer().lex(split.body) || [];
    } catch {
      tokens = [];
    }
    for (const reason of collectTokenRisks(tokens)) reasons.add(reason);

    // 2) 文档级：判断 link mark 的 href 是否走白名单；载入时会被净化。
    for (const reason of collectUnsafeLinkReasons(rawJson)) reasons.add(reason);

    // 3) 与实时编辑器相同的净化（移除不安全 link mark；文字保留）。
    const { doc: safeJson, changed } = sanitizeLinkJson(rawJson);
    const bodyMarkdown = manager.serialize(changed ? safeJson : rawJson);

    // 4) 幂等性：第二次解析→序列化必须得到完全相同的正文。
    let secondMarkdown = null;
    try {
      const reparsed = manager.parse(bodyMarkdown);
      const { doc: safeAgain } = sanitizeLinkJson(reparsed);
      secondMarkdown = manager.serialize(safeAgain);
    } catch {
      secondMarkdown = null;
    }
    const idempotent = secondMarkdown !== null && secondMarkdown === bodyMarkdown;
    if (!idempotent) reasons.add('not-idempotent');

    const markdown = prefix + bodyMarkdown;
    return {
      ok: true,
      stable: reasons.size === 0 && idempotent,
      markdown,
      byteIdentical: markdown === input,
      idempotent,
      reasons: [...reasons],
    };
  } catch (error) {
    return {
      ok: false,
      stable: false,
      markdown: input,
      byteIdentical: true,
      idempotent: false,
      reasons: ['parse-error'],
      error: String(error?.message || error),
    };
  } finally {
    if (editor) {
      try {
        editor.destroy();
      } catch {
        /* 探查实例销毁失败不影响结论 */
      }
    }
  }
}

/**
 * 用生产管线把 Markdown 规范序列化一次（纯函数式；不挂载页面 DOM、无回调）。
 * 绝大多数情况不抛错；仅在极端解析异常时 throw，调用方应回退原文。
 * @param {unknown} source
 * @returns {string}
 */
export function probeNoteMarkdown(source) {
  const info = inspectNoteMarkdown(source);
  if (!info.ok) throw new Error(noteEditorT('note.editor.parseFailed'));
  return info.markdown;
}

/**
 * 当前选区/只读态下每个 action 的可用性。工具栏（onState.commands）、斜杠菜单
 * （resolve）共用这一份判定，避免两处口径不一致。
 * @param {import('@tiptap/pm/state').EditorState} editorState
 * @param {boolean} editable
 */
export function noteCommandAvailability(editorState, editable) {
  const ctx = getTableContext(editorState);
  const editableFlag = !!editable;
  const inTable = !!ctx.inTable;
  const hasRange = Array.isArray(ctx.selectedRows) && Array.isArray(ctx.selectedCols);
  // 任何选中了表头行的选区都不允许删行（保 GFM 表头）；仅表体行可删。
  const tableHeader = inTable && ctx.selectionKind !== 'node' && hasRange && ctx.selectedRows[0] === 0;
  const canDeleteRow = inTable && ctx.selectionKind !== 'node' && hasRange && ctx.selectedRows[0] > 0;
  const canDeleteColumn = inTable
    && ctx.selectionKind !== 'node'
    && hasRange
    && (ctx.selectedCols[1] - ctx.selectedCols[0] + 1) < ctx.colCount;
  const canUndo = editableFlag && undoDepth(editorState) > 0;
  const canRedo = editableFlag && redoDepth(editorState) > 0;
  // GFM 列对齐存在单元格的 align 属性上（序列化时取该列第一个非空值写进 `:---:`）。
  const activeCell = inTable ? editorState.selection.$from.node(editorState.selection.$from.depth) : null;
  const tableAlign = activeCell && activeCell.type.name !== 'table' && activeCell.type.name !== 'tableRow'
    ? (activeCell.attrs && activeCell.attrs.align ? String(activeCell.attrs.align) : null)
    : null;

  const selection = editorState.selection;
  const $from = selection.$from;
  let inListItem = false;
  let inCodeBlock = false;
  let inBlockquote = false;
  for (let d = $from.depth; d > 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === 'listItem' || name === 'taskItem') inListItem = true;
    if (name === 'codeBlock') inCodeBlock = true;
    if (name === 'blockquote') inBlockquote = true;
  }
  const canBlock = editableFlag && !inTable;
  const canInline = editableFlag && !inCodeBlock;
  const format = noteFormatState(editorState);
  const commands = {
    painter: editableFlag && (format.canPaint || !!format.painter),
    'clear-format': editableFlag && format.canClear,
    undo: canUndo,
    redo: canRedo,
    bold: canInline,
    italic: canInline,
    underline: canInline,
    strike: canInline,
    highlight: canInline,
    code: canInline,
    heading: canBlock && !inCodeBlock,
    quote: canBlock && !inCodeBlock,
    ul: canBlock && !inCodeBlock,
    ol: canBlock && !inCodeBlock,
    indent: canBlock && inListItem,
    outdent: canBlock && inListItem,
    // 已在代码块内时 toggleCodeBlock 就是“退出代码块”，必须保持可用。
    codeblock: canBlock,
    hr: canBlock && !inCodeBlock,
    table: canBlock && !inCodeBlock && !inListItem,
    task: canBlock && !inCodeBlock,
    link: canInline,
    unlink: canInline && format.active.link,
    'row-add': editableFlag && inTable && ctx.selectionKind !== 'node',
    'row-delete': editableFlag && canDeleteRow,
    'column-add': editableFlag && inTable && ctx.selectionKind !== 'node',
    'column-delete': editableFlag && canDeleteColumn,
    'table-delete': editableFlag && inTable,
    'table-align': editableFlag && inTable,
    image: canInline,
    formula: canInline && canInsertFormula(editorState),
    // 视图命令：查找/大纲只改视图与选区（替换自行校验可编辑），只读时也能用于阅读。
    find: true,
    outline: true,
  };
  return {
    inTable,
    tableHeader,
    tableAlign,
    canUndo,
    canRedo,
    editable: editableFlag,
    canDeleteRow,
    canDeleteColumn,
    inBlockquote,
    painter: format.painter,
    active: format.active,
    commands,
  };
}

function computeNoteState(editorState, editable) {
  const state = noteCommandAvailability(editorState, editable);
  return {
    inTable: state.inTable,
    tableHeader: state.tableHeader,
    tableAlign: state.tableAlign,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    editable: state.editable,
    canDeleteRow: state.canDeleteRow,
    canDeleteColumn: state.canDeleteColumn,
    painter: state.painter,
    active: state.active,
    commands: state.commands,
  };
}

/**
 * 编辑器只在渲染图片节点时按标识取图，不对整篇 Markdown 做字符串替换。
 */
function collectNoteAssets(assets) {
  const byId = new Map();
  if (!assets || typeof assets !== 'object') return byId;
  for (const [id, src] of Object.entries(assets)) {
    if (noteAssetId(NOTE_ASSET_SCHEME + id) !== id) continue;
    const normalized = normalizeNoteImageSrc(src);
    if (normalized) byId.set(id, normalized);
  }
  return byId;
}

/**
 * 创建挂载在 element 上的笔记引擎。
 * @param {{
 *   element: HTMLElement,
 *   markdown?: string,
 *   onChange?: (markdown: string) => void,
 *   onState?: (state: any) => void,
 *   onSave?: () => void,
 *   onHostAction?: (action: string, arg?: any) => boolean,
 *   renderFormula?: (tex: string, display: boolean, element: HTMLElement) => boolean,
 *   editable?: boolean,
 *   assets?: Record<string, string>,
 *   t?: (key: string, params?: Record<string, unknown>) => string,
 * }} options
 */
export function createNoteEngine(options = {}) {
  const {
    element,
    markdown = '',
    onChange,
    onState,
    onSave,
    onHostAction,
  } = options || {};
  // 宿主翻译函数（跟随全局语言）；未注入时 i18n 回退内置中文表。
  setNoteEditorTranslator(options && options.t);
  if (!element || typeof element.appendChild !== 'function') {
    throw new TypeError('createNoteEngine: element 必须是可挂载的 DOM 元素');
  }
  // 空文档占位提示由 CSS 伪元素显示；文案随语言切换，通过自定义属性注入。
  const applyPlaceholder = () => {
    try {
      if (element.style && typeof element.style.setProperty === 'function') {
        element.style.setProperty('--loop-note-placeholder', noteEditorT('note.editor.placeholder'));
      }
    } catch {
      /* 注入失败时占位提示为空，不影响编辑 */
    }
  };
  applyPlaceholder();
  const assetsById = collectNoteAssets(options.assets);
  const formulas = formulaSession(onHostAction);
  const source = typeof markdown === 'string' ? markdown : markdown == null ? '' : String(markdown);
  const split = splitFrontmatter(source);
  const prefix = split.prefix;

  // 防御性安全闸门：即使调用方绕过上层门控，也不把外链图片/原始 HTML/非白名单
  // 链接交给 Tiptap 解析（避免原始 HTML 进入 DOMParser/generateJSON，也避免
  // 外链图片被静默丢弃 URL）。此时抛错，由上层回退原文编辑器。
  const preReasons = scanMarkdownRisks(split.body);
  if (preReasons.length > 0) {
    const error = new Error(
      preReasons.includes('image')
        ? noteEditorT('note.editor.unsupported.image')
        : preReasons.includes('raw-html')
          ? noteEditorT('note.editor.unsupported.html')
          : preReasons.includes('unsafe-link')
            ? noteEditorT('note.editor.unsupported.link')
            : noteEditorT('note.editor.unsupported.unknown'),
    );
    error.name = 'NoteEngineUnsupportedSourceError';
    error.reasons = preReasons;
    throw error;
  }

  let editor = null;
  const lifecycle = {
    ready: false,
    destroyed: false,
    editable: options.editable !== false,
    lastMarkdown: prefix,
  };

  // 斜杠菜单的钩子：菜单在扩展里，动作仍由下面同一个 command() 派发；
  // 图片/链接需要宿主参与（选文件、问 URL），交给 onHostAction。
  const slashHooks = {
    run: (action, arg) => {
      if (action === 'image' || action === 'link') {
        if (typeof onHostAction !== 'function') return false;
        try {
          return onHostAction(action, arg) === true;
        } catch {
          return false;
        }
      }
      return command(action, arg);
    },
    resolve: action => {
      if (!editor || lifecycle.destroyed || editor.isDestroyed) return false;
      if (action === 'formula' && typeof onHostAction !== 'function') return false;
      try {
        return noteCommandAvailability(editor.state, lifecycle.editable).commands[action] === true;
      } catch {
        return false;
      }
    },
  };

  const getMarkdown = () => {
    if (!lifecycle.destroyed && editor && !editor.isDestroyed) {
      try {
        lifecycle.lastMarkdown = prefix + editor.getMarkdown();
      } catch {
        /* 读取失败时返回最后一次已知值 */
      }
    }
    return lifecycle.lastMarkdown;
  };

  const emitState = () => {
    if (!lifecycle.ready || lifecycle.destroyed || !editor || editor.isDestroyed) return;
    if (typeof onState !== 'function') return;
    try {
      onState(computeNoteState(editor.state, lifecycle.editable));
    } catch {
      /* 回调异常不能破坏编辑器状态 */
    }
  };

  const syncFocus = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return;
    try {
      // 同步聚焦（不依赖 Tiptap focus 命令的 requestAnimationFrame），确保工具栏
      // 点击 / prompt 关闭后 command 返回时 DOM 焦点已在 .ProseMirror。
      editor.view.focus();
    } catch {
      /* ignore */
    }
  };

  const run = fn => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed) return false;
    try {
      return !!fn(editor.chain().focus()).run();
    } catch {
      return false;
    }
  };

  const findListType = state => {
    const $from = state.selection.$from;
    for (let d = $from.depth; d > 0; d -= 1) {
      const name = $from.node(d).type.name;
      if (name === 'taskItem') return 'taskItem';
      if (name === 'listItem') return 'listItem';
    }
    return null;
  };

  /**
   * Tiptap 的 toggleWrap / toggleList 在 AllSelection（Ctrl+A 选中整篇）下
   * 无法执行“取消外层块”：isActive 为真但 lift 遇到 AllSelection 返回 false。
   * 第一次点击（包裹）正常；若当前已处于目标块且是 AllSelection，先把选区
   * 规范成覆盖正文文本的 TextSelection，再执行取消，保证再次点击可撤销。
   */
  const normalizeAllSelectionForToggle = activeName => {
    if (!editor || !(editor.state.selection instanceof AllSelection)) return;
    if (!editor.isActive(activeName)) return;
    try {
      const { state } = editor;
      const selection = TextSelection.between(state.doc.resolve(0), state.doc.resolve(state.doc.content.size));
      editor.view.dispatch(state.tr.setSelection(selection));
    } catch {
      /* 规范化失败时保持原选区，后续命令会安全返回 false */
    }
  };

  const selectedTextIsInCodeBlock = state => {
    const $from = state.selection.$from;
    for (let d = $from.depth; d > 0; d -= 1) {
      if ($from.node(d).type.name === 'codeBlock') return true;
    }
    return false;
  };

  const insertNoteTable = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const { state } = editor;
    const selection = state.selection;

    try {
      // 非空选区（含 Ctrl+A 的 AllSelection）：先把“落点”规范为可承载文本的
      // 安全位置，绝不删除选中的任何内容。不能直接 TextSelection.create(doc,
      // selection.to) —— AllSelection 的 to 是 doc.content.size（文档边界），
      // TextSelection 不接受该位置，会抛 RangeError 导致整条命令失败。
      let collapseSelection = null;
      if (!selection.empty) {
        collapseSelection = TextSelection.near(
          state.doc.resolve(Math.min(selection.to, state.doc.content.size)),
          -1,
        );
        if (!collapseSelection) return false;
      }

      const $target = collapseSelection ? collapseSelection.$from : selection.$from;
      const ancestors = [];
      for (let d = 1; d <= $target.depth; d += 1) ancestors.push($target.node(d).type.name);
      const inProtected = ancestors.includes('table')
        || ancestors.includes('listItem')
        || ancestors.includes('taskItem')
        || ancestors.includes('codeBlock');
      // 空光标位于表格/列表/待办/代码块内：明确不允许（旧工具栏行为）。
      if (!collapseSelection && inProtected) return false;
      // 选区结束在受保护块里（例如 Ctrl+A 且文末是表格/列表/代码块）：不把表
      // 塞进这些块，也不删选区，改为安全地插入到整篇文档末尾（顶层）。
      const forceAtEnd = !!collapseSelection && inProtected;

      // 标题/引用里无法承载块级表格：把表格放到该块之后，避免把标题/引用劈成两半。
      let specialDepth = null;
      for (let d = $target.depth; d > 0; d -= 1) {
        const name = $target.node(d).type.name;
        if (name === 'heading' || name === 'blockquote') specialDepth = d;
      }
      const tableNode = createTable(state.schema, 2, 2, true);
      const tr = state.tr;
      let tablePos;
      if (forceAtEnd) {
        tablePos = state.doc.content.size;
        tr.insert(tablePos, tableNode);
      } else if (specialDepth != null) {
        tablePos = $target.after(specialDepth);
        tr.insert(tablePos, tableNode);
      } else {
        if (collapseSelection) tr.setSelection(collapseSelection);
        const collapsedAt = tr.selection.from;
        tr.replaceSelectionWith(tableNode);
        tablePos = collapsedAt;
        // replaceSelectionWith 在空段/段中/段尾/段未闭合处的落点并不等于插入点；
        // 用“预期首格选区”反查刚插入 table 的真实祖先位置，供后续邻接处理使用。
        try {
          const probeSelection = TextSelection.near(
            tr.doc.resolve(Math.min(collapsedAt + 1, tr.doc.content.size)),
            1,
          );
          const $p = probeSelection.$from;
          for (let d = $p.depth; d > 0; d -= 1) {
            if ($p.node(d).type.name === 'table') {
              tablePos = $p.before(d);
              break;
            }
          }
        } catch {
          /* 保留 collapsedAt 作为退路 */
        }
      }
      // GFM 里两个 table 节点直接相邻时，Tiptap 的 table 序列化（每个表自带首尾换行）
      // 会产生非定点空白；而在两表之间插空段落又会序列化成 `&nbsp;` 行（同样非定点）。
      // 因此凡会让新表与已有表相邻的位置（如 Ctrl+A 且文末已是表、光标段落后紧跟表、
      // 标题后紧跟表）一律不插入：丢弃事务、返回 false，原文档完全不变。
      try {
        const beforeNode = tr.doc.resolve(tablePos).nodeBefore;
        const inserted = tr.doc.nodeAt(tablePos);
        const insertedSize = inserted && inserted.type.name === 'table' ? inserted.nodeSize : tableNode.nodeSize;
        const afterPos = tablePos + insertedSize;
        const afterNode = afterPos <= tr.doc.content.size ? tr.doc.resolve(afterPos).nodeAfter : null;
        if ((beforeNode && beforeNode.type.name === 'table') || (afterNode && afterNode.type.name === 'table')) {
          return false;
        }
      } catch {
        /* 邻接检测失败时按无邻接继续；后续定点测试会暴露问题 */
      }
      // 表格落到文档末尾时，显式补一个空段落（等价于旧 TrailingNode 的可见结果），
      // 让用户可以直接点击表后继续写；这也是 2×2 新表保存/重开稳定的规范形态。
      // 直接看新文档最后一个顶层节点是否为 table：replaceSelectionWith 在空段/
      // 段中/段尾的落点位置不同，用 tablePos+nodeSize 估算会漏掉“段尾插表”。
      const lastNode = tr.doc.lastChild;
      if (lastNode && lastNode.type.name === 'table') {
        tr.insert(tr.doc.content.size, state.schema.nodes.paragraph.create());
      }
      const nextSelection = TextSelection.near(tr.doc.resolve(tablePos + 1), 1);
      tr.setSelection(nextSelection).scrollIntoView();
      editor.view.dispatch(tr);
      return true;
    } catch {
      return false;
    }
  };

  const linkAttrs = href => ({
    href,
    target: '_blank',
    rel: 'noopener noreferrer nofollow',
    class: null,
  });

  const insertNoteLink = rawUrl => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const href = normalizeSafeHref(rawUrl);
    if (!href) return false;
    const { state } = editor;
    if (selectedTextIsInCodeBlock(state)) return false;
    const selection = state.selection;
    try {
      if (selection.empty && !editor.isActive('link')) {
        // 空选区：插入占位文字“链接文字”并整体带链接，光标落在其后。
        return run(chain => chain.insertContent([
          {
            type: 'text',
            text: noteEditorT('note.editor.link.text'),
            marks: [{ type: 'link', attrs: linkAttrs(href) }],
          },
        ]));
      }
      // 已有选区/已在链接内：扩展整段链接后替换 href（或给选中文字加链接）。
      return run(chain => chain.extendMarkRange('link').setLink(linkAttrs(href)));
    } catch {
      return false;
    }
  };

  /**
   * 插入图片。arg 可以是 `{ src, alt, title }` 或裸 src 字符串：
   *   · `deepstudy-asset:<id>`：只插入已登记资源，原 ID 随节点保留；
   *   · `data:image/...`：直接插入（编辑期内存态）。
   * 表格单元格内允许（GFM 单元格支持行内图片），代码块内与只读态拒绝。
   */
  const insertNoteImage = arg => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const raw = typeof arg === 'string' ? { src: arg } : arg && typeof arg === 'object' ? arg : null;
    if (!raw) return false;
    const src = normalizeNoteImageSrc(raw.src);
    if (!src) return false;
    const assetId = noteAssetId(src);
    if (assetId && !assetsById.has(assetId)) return false;
    const selectedTextIsCode = selectedTextIsInCodeBlock(editor.state);
    if (selectedTextIsCode) return false;
    return run(chain => chain.setNoteImage({
      src,
      alt: raw.alt == null ? null : String(raw.alt),
      title: raw.title == null ? null : String(raw.title),
    }));
  };

  const addRowCommand = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const before = getTableContext(editor.state);
    if (!before.inTable || before.selectionKind === 'node') return false;
    const targetRow = before.selectedRows[1] + 1;
    if (!run(chain => chain.addRowAfter())) return false;
    const after = getTableContext(editor.state);
    const row = Math.min(targetRow, Math.max(0, after.rowCount - 1));
    if (after.tablePos != null) selectMatrixCell(editor, after.tablePos, row, 0);
    return true;
  };

  const addColumnCommand = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const before = getTableContext(editor.state);
    if (!before.inTable || before.selectionKind === 'node') return false;
    const targetCol = before.selectedCols[1] + 1;
    const targetRow = before.selectedRows[0];
    if (!run(chain => chain.addColumnAfter())) return false;
    const after = getTableContext(editor.state);
    const col = Math.min(targetCol, Math.max(0, after.colCount - 1));
    if (after.tablePos != null) selectMatrixCell(editor, after.tablePos, Math.min(targetRow, after.rowCount - 1), col);
    return true;
  };

  const deleteRowCommand = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const ctx = getTableContext(editor.state);
    if (!ctx.inTable || ctx.selectionKind === 'node') return false;
    // 关键 GFM 约束：首行（表头行）绝不能被单独删除；选中包含首行的多行范围也同样拒绝。
    if (!ctx.selectedRows || ctx.selectedRows[0] === 0) return false;
    return run(chain => chain.deleteRow());
  };

  const deleteColumnCommand = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const ctx = getTableContext(editor.state);
    if (!ctx.inTable || ctx.selectionKind === 'node') return false;
    if (!ctx.selectedCols) return false;
    const selected = ctx.selectedCols[1] - ctx.selectedCols[0] + 1;
    if (selected >= ctx.colCount) return false;
    return run(chain => chain.deleteColumn());
  };

  const deleteTableCommand = () => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const ctx = getTableContext(editor.state);
    if (!ctx.inTable) return false;
    if (ctx.selectionKind === 'node') {
      try {
        const tr = editor.state.tr.delete(ctx.tablePos, ctx.tablePos + ctx.tableNode.nodeSize);
        editor.view.dispatch(tr);
        return true;
      } catch {
        return false;
      }
    }
    return run(chain => chain.deleteTable());
  };

  /**
   * GFM 列对齐：把 align 写到该列每个单元格上（序列化时取该列第一个非空值，
   * 所以表头也会一起改）。arg 只接受 left / center / right，其余（含空）表示清除。
   */
  const setColumnAlignCommand = align => {
    if (!editor || lifecycle.destroyed || editor.isDestroyed || !lifecycle.editable) return false;
    const ctx = getTableContext(editor.state);
    if (!ctx.inTable || !ctx.tableNode || !ctx.selectedCols) return false;
    const next = align === 'left' || align === 'center' || align === 'right' ? align : null;
    const column = ctx.selectedCols[0];
    const tr = editor.state.tr;
    let changed = false;
    ctx.tableNode.forEach((row, rowOffset) => {
      if (row.type.name !== 'tableRow') return;
      row.forEach((cell, cellOffset, cellIndex) => {
        if (cellIndex !== column) return;
        const current = cell.attrs && cell.attrs.align ? String(cell.attrs.align) : null;
        if (current === next) return;
        // tablePos 指向 table 节点起点；+1 进入第一行，再按行/单元格偏移定位。
        const cellPos = ctx.tablePos + 1 + rowOffset + 1 + cellOffset;
        tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, align: next });
        changed = true;
      });
    });
    if (!changed) return false;
    editor.view.dispatch(tr);
    return true;
  };

  /**
   * 派发一个工具栏/表格动作。同步返回 boolean：true=已执行；false=未知/只读/
   * 当前不可用/被约束阻止/无操作。绝不抛错；返回 true 时 DOM 焦点回到编辑器。
   * @param {string} action
   * @param {any} [arg]
   * @returns {boolean}
   */
  const command = (action, arg) => {
    if (lifecycle.destroyed || !editor || editor.isDestroyed) return false;
    if (typeof action !== 'string') return false;
    // 查找/大纲只改视图与选区（替换在模块内部再校验可编辑）：只读时也允许，且
    // 不经过下面的 syncFocus——焦点要留在查找框/大纲里，不能被抢回编辑器。
    if (VIEW_ONLY_ACTIONS.has(action)) {
      return NOTE_FIND_ACTIONS.includes(action)
        ? runFindAction(editor.view, action) === true
        : runOutlineAction(editor.view, action) === true;
    }
    if (!lifecycle.editable) return false;
    const ctx = getTableContext(editor.state);
    const inTable = !!ctx.inTable;

    // 表格单元格在 GFM 里只能承载行内内容：块级格式在表内一律拒绝。
    if (inTable && TABLE_BLOCKED_ACTIONS.has(action)) return false;

    let result = false;
    switch (action) {
      case 'painter':
      case 'clear-format':
        result = runNoteFormat(editor, action, arg);
        break;
      case 'unlink':
        if (!editor.isActive('link')) return false;
        result = run(chain => chain.extendMarkRange('link').unsetLink());
        break;
      case 'undo':
        result = run(chain => chain.undo());
        break;
      case 'redo':
        result = run(chain => chain.redo());
        break;
      case 'bold':
        result = run(chain => chain.toggleBold());
        break;
      case 'italic':
        result = run(chain => chain.toggleItalic());
        break;
      case 'underline':
        result = run(chain => chain.toggleUnderline());
        break;
      case 'strike':
        result = run(chain => chain.toggleStrike());
        break;
      case 'highlight':
        result = run(chain => chain.toggleHighlight());
        break;
      case 'code':
        result = run(chain => chain.toggleCode());
        break;
      case 'heading': {
        const level = typeof arg === 'string' && arg.trim() !== '' ? Number(arg) : arg;
        if (!Number.isInteger(level) || level < 0 || level > 6) return false;
        result = level === 0
          ? run(chain => chain.setParagraph())
          : run(chain => chain.toggleHeading({ level }));
        break;
      }
      case 'quote':
        normalizeAllSelectionForToggle('blockquote');
        result = run(chain => chain.toggleBlockquote());
        break;
      case 'ul':
        normalizeAllSelectionForToggle('bulletList');
        result = run(chain => chain.toggleBulletList());
        break;
      case 'ol':
        normalizeAllSelectionForToggle('orderedList');
        result = run(chain => chain.toggleOrderedList());
        break;
      case 'task':
        normalizeAllSelectionForToggle('taskList');
        result = run(chain => chain.toggleTaskList());
        break;
      case 'indent': {
        const listType = findListType(editor.state);
        if (!listType) return false;
        result = run(chain => chain.sinkListItem(listType));
        break;
      }
      case 'outdent': {
        const listType = findListType(editor.state);
        if (!listType) return false;
        result = run(chain => chain.liftListItem(listType));
        break;
      }
      case 'codeblock':
        result = run(chain => chain.toggleCodeBlock());
        break;
      case 'hr':
        result = run(chain => chain.setHorizontalRule());
        break;
      case 'table':
        result = insertNoteTable();
        break;
      case 'link':
        result = insertNoteLink(arg);
        break;
      case 'image':
        result = insertNoteImage(arg);
        break;
      case 'formula':
        if (arg === undefined) return formulas.open(editor);
        result = formulas.apply(editor, arg);
        break;
      case 'row-add':
        result = addRowCommand();
        break;
      case 'row-delete':
        result = deleteRowCommand();
        break;
      case 'column-add':
        result = addColumnCommand();
        break;
      case 'column-delete':
        result = deleteColumnCommand();
        break;
      case 'table-delete':
        result = deleteTableCommand();
        break;
      case 'table-align':
        result = setColumnAlignCommand(arg);
        break;
      default:
        return false;
    }
    if (result) syncFocus();
    return !!result;
  };

  const setEditable = next => {
    if (lifecycle.destroyed || !editor || editor.isDestroyed) return false;
    const value = !!next;
    if (lifecycle.editable === value) return value;
    lifecycle.editable = value;
    try {
      // Tiptap 的 setEditable(value, emitUpdate=true) 默认会 emit('update')；
      // 这里必须传 false，否则切换只读会被误报成一次 onChange（文档并未改变）。
      editor.setEditable(value, false);
    } catch {
      return false;
    }
    // 通知代码块节点视图同步只读 UI（语言/删除 aria-disabled、关闭浮层）。
    try {
      editor.emit('loopEditableChange', value);
    } catch {
      /* 节点视图订阅失败不影响只读切换本身 */
    }
    emitState();
    return value;
  };

  /**
   * 切换界面语言：更新翻译函数并让常驻 UI（代码块工具条）就地重标；
   * 不重建编辑器，草稿/选区/撤销历史保持不变。
   */
  const setTranslator = next => {
    setNoteEditorTranslator(next);
    applyPlaceholder();
    if (!editor || editor.isDestroyed) return false;
    try {
      editor.view.dom.setAttribute('aria-label', noteEditorT('note.editor.bodyAria'));
    } catch {
      /* 正文 aria 更新失败不影响文案切换 */
    }
    try {
      editor.emit('loopLocaleChange');
    } catch {
      /* 节点视图订阅失败时只影响下次创建的浮层文案 */
    }
    return true;
  };

  const destroy = () => {
    if (lifecycle.destroyed) return;
    lifecycle.destroyed = true;
    lifecycle.ready = false;
    if (editor) {
      try {
        lifecycle.lastMarkdown = prefix + editor.getMarkdown();
      } catch {
        /* keep last known */
      }
      try {
        editor.destroy();
      } catch {
        /* ignore */
      }
      editor = null;
    }
  };

  const roundTrip = markdown => {
    const value = markdown === undefined || markdown === null ? getMarkdown() : markdown;
    return probeNoteMarkdown(value);
  };

  editor = new Editor({
    element,
    extensions: buildNoteExtensions(slashHooks, assetsById, { renderFormula: options.renderFormula, open: formulas.open }),
    content: split.body,
    contentType: 'markdown',
    editable: lifecycle.editable,
    injectCSS: false,
    autofocus: false,
    enableInputRules: true,
    enablePasteRules: false,
    editorProps: {
      attributes: {
        class: 'loop-note-prosemirror',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': noteEditorT('note.editor.bodyAria'),
        spellcheck: 'false',
      },
      handleKeyDown(view, event) {
        if (!event || event.isComposing) return false;
        const key = String(event.key || '');
        if (lifecycle.editable && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key.toLowerCase() === 'k'
          && typeof onHostAction === 'function' && !selectedTextIsInCodeBlock(view.state)) {
          event.preventDefault();
          if (!event.repeat) onHostAction('link');
          return true;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 'f') {
          // 浏览器查找条看不懂 Markdown 结构，统一接管为引擎内查找替换。
          event.preventDefault();
          return runFindAction(view, 'find') === true;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 's') {
          if (typeof onSave === 'function') {
            event.preventDefault();
            try {
              onSave();
            } catch {
              /* 回调异常不能破坏编辑器 */
            }
            return true;
          }
          return false;
        }
        if (key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          // 查找条打开时 Escape 先关查找条；斜杠菜单打开时归菜单（只关菜单、不动光标）；
          // 都没有时才按表格逻辑退出。
          if (noteFindOpen(view.state)) {
            event.preventDefault();
            return runFindAction(view, 'find-close') === true;
          }
          if (!noteSlashMenuOpen(view.state) && exitTableToParagraph(view)) {
            event.preventDefault();
            try {
              view.focus();
            } catch {
              /* ignore */
            }
            return true;
          }
        }
        // 表格单元格里 Shift+Enter 会生成 hardBreak，而 Markdown 把硬换行写成
        // 「两空格 + 换行」，直接劈开 GFM 表格行、破坏定点往返，所以表内禁用。
        if (key === 'Enter' && event.shiftKey && !event.isComposing) {
          const ctx = getTableContext(view.state);
          if (ctx.inTable) {
            event.preventDefault();
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: updated }) => {
      if (!lifecycle.ready || lifecycle.destroyed) return;
      try {
        lifecycle.lastMarkdown = prefix + updated.getMarkdown();
      } catch {
        return;
      }
      if (typeof onChange === 'function') {
        try {
          onChange(lifecycle.lastMarkdown);
        } catch {
          /* 回调异常不能破坏编辑器 */
        }
      }
    },
    onTransaction: () => {
      if (lifecycle.ready && !lifecycle.destroyed) emitState();
    },
  });

  // 载入时净化（防御性）：移除不安全 link mark，保留文字；不进 undo 历史、
  // 不触发 onChange/onState，避免带 javascript: 链接的旧稿在首次渲染时成为
  // 可点击链接，也避免初始化被当成用户编辑。
  try {
    const rawJson = editor.getJSON();
    const { doc: safeJson, changed } = sanitizeLinkJson(rawJson);
    if (changed) {
      const tr = editor.state.tr;
      tr.replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(safeJson).content);
      tr.setMeta('addToHistory', false);
      tr.setMeta('preventUpdate', true);
      editor.view.dispatch(tr);
    }
  } catch {
    /* 净化失败不应阻止编辑器创建；Link 扩展的 isAllowedUri 仍会清空不安全的 href */
  }

  try {
    lifecycle.lastMarkdown = prefix + editor.getMarkdown();
  } catch {
    lifecycle.lastMarkdown = prefix;
  }
  lifecycle.ready = true;
  queueMicrotask(() => {
    if (!lifecycle.destroyed) emitState();
  });

  /**
   * 追加图片资源映射（新插入的图片先落库、再登记到当前引擎，不必重建编辑器）。
   * 只接受合法 id + data URL/受控引用；已存在的 id 以新值为准。返回登记成功的条数。
   */
  const registerAssets = next => {
    if (!next || typeof next !== 'object') return 0;
    let added = 0;
    for (const [id, src] of Object.entries(next)) {
      if (noteAssetId(NOTE_ASSET_SCHEME + id) !== id) continue;
      const normalized = normalizeNoteImageSrc(src);
      if (!normalized) continue;
      assetsById.set(id, normalized);
      added += 1;
    }
    return added;
  };

  return {
    getMarkdown,
    inspectNoteMarkdown: value => inspectNoteMarkdown(value, editor?.getJSON()),
    linkHref: () => editor?.getAttributes('link').href || '',
    roundTrip,
    command,
    setEditable,
    setTranslator,
    registerAssets,
    destroy,
  };
}

export default {
  createNoteEngine,
  probeNoteMarkdown,
  inspectNoteMarkdown,
  matchNoteFormula,
  NOTE_ENGINE_ACTIONS,
};
