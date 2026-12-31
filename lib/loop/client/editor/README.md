# 笔记 Tiptap 引擎（vendor-entry）

vanilla Tiptap **3.35.3** 的笔记所见即所得底座。构建入口是
`lib/loop/client/editor/vendor-entry.js`，由 `scripts/build-notes-vendor.mjs`
打成 CJS 并注入 client factory 作用域的 `NoteEditorVendor`；不接 React、不引
CSS/图片/字体静态资源、不读写浏览器存储、不发起网络请求。

依赖（精确固定，见 `package.json` devDependencies）：

- `@tiptap/core`、`@tiptap/pm`（`state` / `tables` / `history` / `view` / `model` 子路径）
- `@tiptap/starter-kit`（含 Link / Underline / UndoRedo / TrailingNode 等；
  本引擎显式关闭 TrailingNode 与裸 URL autolink）
- `@tiptap/extension-table`（TableKit）
- `@tiptap/markdown`
- `@tiptap/extension-highlight`
- `@tiptap/extension-list`（TaskList / TaskItem）
- **不安装** `@tiptap/extension-image`，也不直接依赖 `@tiptap/extension-link`
  （Link 由 StarterKit 配置 + 自写 URL 白名单/净化兜底）
## 导出

`vendor-entry.js` 具名导出（无需要用的 default 对象也一并导出）：

```js
export function createNoteEngine({ element, markdown, onChange, onState, onSave, onHostAction, editable, assets }) // 同步，非 async
export function probeNoteMarkdown(source): string
export function inspectNoteMarkdown(source): {
  ok: boolean, stable: boolean, markdown: string,
  byteIdentical: boolean, idempotent: boolean, reasons: string[],
}
export function noteCommandAvailability(state, editable): { commands, inTable, tableHeader, tableAlign, … }
export const NOTE_ENGINE_ACTIONS // 全部合法 action 名数组
```

### createNoteEngine

- `element`：**必填**的空容器（HTMLElement）。引擎在其中生成根节点
  `<div class="tiptap ProseMirror loop-note-prosemirror" contenteditable="true" role="textbox" aria-multiline="true" aria-label="笔记正文（所见即所得）">`。
  样式由外层 `.loop-note-engine .tiptap` 等 CSS 负责（`injectCSS: false`）。
- `markdown`：完整笔记 Markdown；空串合法。开头 YAML frontmatter 会被逐字节
  保留为前缀（不解析、不改写；当前 NotesView 对 frontmatter 总是回退原文）。
- `editable`（可选，默认 `true`）：初始只读态。
- `assets`（可选）：`{ [资源 id]: dataURL }`。图片节点始终保留原始
  `deepstudy-asset:<id>` 引用，仅渲染到界面时才取 data URL。相同内容的不同资源不会互换 ID。
  未登记的资源保持原样引用，不静默删图。
- `onChange(markdown)`：**只在真实 docChanged（文档内容改变）后**触发；初始化
  载入、纯选区移动、空选区切换 mark、`setEditable`、受阻止的命令、`destroy`
  都不触发。
- `onState(state)`：创建后 microtask 补发一次初始态；此后每次选区/编辑事务、
  以及 `setEditable` 后同步触发。形状：

```js
{
  inTable, tableHeader, canUndo, canRedo, editable,
  canDeleteRow, canDeleteColumn, active, painter,
  commands: {
    undo, redo, bold, italic, underline, strike, highlight, code,
    heading, quote, ul, ol, indent, outdent, codeblock, hr, table, task, link,
    'row-add', 'row-delete', 'column-add', 'column-delete', 'table-delete', image,
    find, outline, formula, painter, 'clear-format', unlink
  }
}
```

  - `tableHeader`：选区/光标涉及表头行；`canDeleteRow`：在表格**正文行**（且
    选区不含表头行）才为 true；`canDeleteColumn`：列数可再减（最后一列不可删）。
  - 只读时 `canUndo/canRedo` 及所有编辑类 `commands` 为 false；`find` / `outline`
    是视图命令，只读（保存中）仍为 true，可用于阅读。
  - `commands` 是当前可用性，真实执行仍可能因结构限制返回 false（见下）。
- `onSave()`：编辑器内 `Ctrl/Cmd+S` keydown 时调用并 `preventDefault`；未传时
  不拦截浏览器默认行为。外层不要再给同一编辑器绑第二个保存快捷键。
- `onHostAction(action, arg)`：打开图片选择器、链接或公式编辑面板；返回 true 表示宿主已接手。
- `renderFormula(tex, display, element)`：通过宿主工厂内置 KaTeX 绘制 MathML，返回 false 时仅显示原文；不从网络加载字体或脚本。

返回对象：

| 方法 | 行为 |
| --- | --- |
| `getMarkdown()` | 返回当前完整 Markdown（含 frontmatter 前缀）。destroy 后返回最后值。 |
| `inspectNoteMarkdown(source)` | 保存时对照当前文档与重新解析结果的公式序列（内容与行内/独立），不一致则报告 `formula-changed`。 |
| `linkHref()` | 当前链接地址，不处于链接内则为空。 |
| `roundTrip(markdown)` | **返回 string**：与 `probeNoteMarkdown` 完全同管线（detached 解析→序列化，不改当前 doc/undo/回调）。不传参数时对当前 `getMarkdown()` 做复验。 |
| `command(action, arg)` | 同步返回 boolean；`false` = 未知/只读/不可用/被约束阻止/无操作。绝不抛错。成功（true）后同步把 DOM 焦点收回 `.tiptap`。 |
| `setEditable(bool)` | 同步切换 contenteditable，返回当前布尔；不触发 onChange；只读时键盘与所有 JS 命令都不能改文档。 |
| `registerAssets(map)` | 追加图片资源映射（新图先落库再登记），返回登记成功条数；不需要重建编辑器。 |
| `destroy()` | 幂等；移除 DOM/监听，之后不再回调；`command` 返回 false，`getMarkdown` 返回最后值。 |

#### command action 兼容表

与 `notes.js` NoteToolbar 完全同名：

`undo` `redo` `bold` `italic` `underline` `strike` `highlight` `code`
`heading`(arg 0..3：0=正文，1..3 切换) `quote` `ul` `ol` `indent` `outdent`
`codeblock` `hr` `table` `task` `link`(arg=http/https URL) `image`(arg=裸 src 或 `{src,alt,title}`)

- `formula` 无参数时用当前选区打开面板，确认时携带 `{tex, display, token}` 写回。预览不写文档，过期的会话标识无法覆盖新稿。表内只允许新建单行行内公式。`matchNoteFormula` 为阅读和编辑提供定界符识别。
- `painter` 接受 `once`、`locked`、`cancel`；`clear-format` 只清除文本样式，`unlink` 单独移除链接。`active` 跟踪选区样式，工具栏不从 DOM 猜测。
`find` `outline`（视图命令，见下两节；`find-next` / `find-prev` / `find-replace` /
`find-replace-all` / `find-close` / `outline-close` 也可直接派发）

表格扩展：`row-add`（当前行下方加正文行并落新行首格）、`row-delete`（仅正文
行；表头行/含表头选区返回 false）、`column-add`（当前列右侧加列并落新列格）、
`column-delete`（最后一列/选中全部列返回 false）、`table-delete`。

行为约定：

- **table**：插入 2×2 全空、首行 `tableHeader`、其余 `tableCell` 的表格，光标
  落首格；无预填文字（DOM 里只有 ProseMirror 的空段落/光标占位 br）。插入表格
  在文档末尾时会显式补一个表后空段落；在标题/引用中会把表放到该块之后（不劈
  开块）；在表格/列表/待办/代码块内返回 false。
  非空选区（含 `Ctrl+A` 的 AllSelection）先经 `TextSelection.near(..., -1)`
  收到安全文本位置再插表，**保留全部选中原文**，不会删除选区；选区结束在列表/
  代码块等受保护块内时把表安全放到文档末尾。若插入会与已有表格**直接相邻**（如
  文末已是表、光标段落后紧跟表、标题后紧跟表——Tiptap 对相邻表的空白序列化不是
  严格定点），命令明确返回 false、不改文档。
- 表格单元格只允许**行内**格式（粗/斜/下划线/删除线/高亮/行内代码/链接）；
  `heading` `quote` `ul` `ol` `task` `indent` `outdent` `codeblock` `hr`
  `table` 在表内返回 false（GFM 单元格不能承载这些块级节点）。
- **Tab**：原生行为——末格 Tab 新增一行（正文 `td`）并落新行首格；Shift+Tab
  原生回退。**Escape**：在表格内时把光标移到表后第一个文本块（没有则补空段落），
  不困住用户；表内只产生选区事务/必要时补一个空段落。
- **link**：只接受 http/https（`normalizeSafeHref`）。空选区且不在链接内时插入
  “链接文字”并带链接；有选区时给选中文字加/更新链接；已在链接内更新整段
  href。非法/不安全 URL（javascript:、data:、相对路径、mailto: 等）返回
  false 且不改文档。URL 中会破坏 Markdown 链接语法的括号/引号/空白/反斜杠
  会被百分号编码（如 `(`→`%28`），保证保存往返仍是严格定点。
- **image**：只接受笔记库受控引用 `deepstudy-asset:<id>`（用本次引擎的 `assets`
  确认资源已登记）或 `data:image/(png|jpeg|webp);base64,…`；外链/相对路径
  返回 false，不加载远图。落盘形态永远是短引用，见下一节「图片资源」。
- **codeblock**：已在代码块内时再次点击可退出代码块（命令可用性保持 true）。
- 选区移动/空选区切换 mark 不改文档，不触发 onChange。

#### 斜杠命令（slash-menu.js）

空段落行首输入 `/` 唤起块选择浮层，继续输入即筛选（中文名与 `h1`/`ul`/`todo`/
`code`/`table` 等别名都命中），`↑`/`↓` 选择、`Enter`/`Tab` 执行、`Esc` 只关菜单。

- 只列 Markdown 能稳定表达的块：正文、标题 1–3、无序/有序列表、待办、引用、
  代码块、表格、分隔线、图片、链接和公式（`/math`）；不提供合并单元格、分栏等 GFM 没有语法的结构。
- `/query` 一律先当普通文本键入；执行时先用一次删除事务清掉它，再走与工具栏
  完全相同的 `command(action, arg)`，所以保存出的 Markdown 与点工具栏一致。
- 菜单项可用性来自同一个 `noteCommandAvailability`（表格单元格里可插入图片、链接和行内公式）；
  没有匹配项时不弹空面板、也不改写正文；打开期间 `Esc` 优先归菜单（表格内不再
  触发“退出表格”）。图片/链接需要宿主参与，走 `onHostAction`。
- 浮层是 `document.body` 上的 `position: fixed` 元素（`.loop-note-slash`），
  不属于文档结构、不参与序列化；只读（`setEditable(false)`）时立即收起。

#### 块手柄（block-handle.js）

悬停任一**顶层块**时左侧出现手柄（`.loop-note-block-handle`），点击打开块菜单：
上移 / 下移 / 复制一块 / 删除块 / 转为正文 / 标题 1–3 / 无序 / 有序 / 待办 / 引用。

- 每个操作都是一次真实事务并用 `closeHistory` 封口：一次 undo 只退这一步，
  不吞掉紧邻的键入；只改顶层块的类型或顺序，不引入 Markdown 无法表达的节点。
- 移动/复制后会与相邻同类块合并（表格、列表、引用）或让表格落成文末唯一块的
  位置**直接禁用**，避免保存出非定点 Markdown；表内行内格式不受影响。
- 只读（保存中）不显示手柄；文档一旦变化手柄立即收起，等下一次悬停重新定位，
  不会残留指向旧位置的浮层。菜单支持 `↑`/`↓`/`Home`/`End` 与 `Esc`。
- 不提供自由拖拽排序：拖动落点很容易生成相邻同类块，因此改用上移/下移两步
  可控操作（键盘可达、结果严格定点）。

#### 查找替换（find-replace.js）

`Ctrl/⌘+F` 或工具栏「查找」唤出浮层：输入查询即高亮全部命中并滚到第一个，
`Enter` / `Shift+Enter`（或 ↑/↓ 按钮）循环跳转，`Esc` 关闭并把焦点还给编辑器。

- 高亮是 ProseMirror `Decoration`（`.loop-note-find-hit`，当前命中 `.is-active`），
  只改视图、不改 doc：查找、大小写切换、跳转都不触发 onChange，也不写任何标记。
- 「替换」与「全部替换」各是一次真实事务；全部替换把所有命中倒序写进同一个事务
  并用 `closeHistory` 封口，一次 undo 完整还原，不吞紧邻的键入。替换文本按纯文本
  插入，特殊字符由序列化器转义，结果是严格定点。
- 查询按文本节点扫描，不会跨块/跨单元格；代码块与表格单元格里的文字同样能查。
- 只读（`setEditable(false)`）时查找/跳转/大小写仍可用，替换输入框与两个替换按钮
  禁用，`find-replace*` 命令返回 false。
- 查找面板挂到当前编辑器的 `.loop-note-rich-wrap`，只在提交查询时产生选区
  事务，`command` 走视图命令分支、不抢查找框焦点。

#### 文档大纲（outline.js）

工具栏「大纲」唤出右侧目录浮层：按顶层 `heading` 生成 `H1–H6` 层级列表（按级别
缩进），点击把光标送到该标题并滚进视野、焦点回编辑器；`Esc` 或 × 关闭。

- 只读 `editor.state.doc`，纯视图：打开/跳转/关闭都不改文档、不触发 onChange。
- 文档变化才重排列表；纯光标移动只更新「当前所在标题」的 `.is-active` /
  `aria-current`。没有标题时显示空态提示，不弹空白面板。
- 只读（保存中）仍可打开与跳转：大纲是阅读辅助，不是编辑命令。
- 面板挂到当前编辑器的 `.loop-note-rich-wrap`，不属于文档结构、不参与序列化。

#### 代码块节点工具（node view）

沿用 StarterKit 内同一个 `CodeBlock` 扩展（`vendor-entry.js` 通过
`extendStarterKitWithCodeBlock` 在 StarterKit 展开后的扩展列表里找到它，仅
`extend({ addNodeView })` 挂上视图；不 import `@tiptap/extension-code-block`，
不重复声明 schema/Markdown parser/render）。节点名、`language` 属性、
`parseMarkdown` / `renderMarkdown`、`setCodeBlock` / `toggleCodeBlock` 命令与
`Mod-Alt-c` 快捷键全部不变。实现位于 `code-block-view.js` + `code-languages.js`。

每块 DOM / 可访问命名契约（lead CSS 见 `style.css` 的 `.loop-note-code-*`）：

```html
<div class="loop-note-code-block" data-codeblock data-language="python" data-wrap="off">
  <div class="loop-note-code-bar" data-codeblock-toolbar contenteditable="false">
    <div class="loop-note-code-language" data-codeblock-language>
      <button type="button" class="loop-note-code-lang-trigger" data-codeblock-language-trigger
              aria-haspopup="listbox" aria-expanded="false" aria-controls="loop-note-code-N-langs"
              aria-label="代码语言：Python">
        <span class="loop-note-code-lang-label" data-codeblock-language-label>Python</span>
        <span class="loop-note-code-lang-caret" aria-hidden="true">▾</span>
      </button>
      <div class="loop-note-code-languages" data-codeblock-language-popover hidden>
        <input type="search" class="loop-note-code-lang-search" data-codeblock-language-search
               role="combobox" aria-label="搜索代码语言" aria-autocomplete="list"
               aria-controls="loop-note-code-N-langs" aria-activedescendant="…" placeholder="搜索语言…">
        <div class="loop-note-code-lang-list" id="loop-note-code-N-langs" role="listbox" data-codeblock-language-list>
          <button type="button" class="loop-note-code-lang-option" role="option"
                  data-codeblock-language-option="python" aria-selected="true" tabindex="-1">Python</button>
        </div>
        <p class="loop-note-code-lang-empty" data-codeblock-language-empty hidden>没有匹配的语言</p>
      </div>
    </div>
    <div class="loop-note-code-actions">
      <button type="button" class="loop-note-code-btn loop-note-code-wrap" data-codeblock-wrap
              aria-pressed="false" aria-label="自动换行">换行</button>
      <button type="button" class="loop-note-code-btn loop-note-code-copy" data-codeblock-copy
              aria-label="复制代码">复制</button>
      <button type="button" class="loop-note-code-btn loop-note-code-delete" data-codeblock-delete
              aria-label="删除代码块">删除</button>
      <span class="loop-note-code-status" data-codeblock-status role="status" aria-live="polite"></span>
    </div>
  </div>
  <pre class="loop-note-code-pre"><code class="loop-note-code-content" data-codeblock-code>…</code></pre>
</div>
```

- **默认纯文本**：`language` 为 null → 不写围栏语言（` ``` `），trigger 显示
  `纯文本`。常用语言目录/搜索别名见 `code-languages.js`（Bash、C、CMake、C++、
  C#、CSS、Dockerfile、Go、HTML、Java、JavaScript、JSON、Kotlin、Makefile、
  Markdown、PHP、Python、Ruby、Rust、SQL、Swift、TypeScript、XML、YAML）。
  选中写入 canonical fence 值（如 `python`、`javascript`、`cpp`、`cmake`、`bash`），
  `js` / `ts` / `py` / `sh` / `c++` 等只作为搜索别名。
- **未知既有语言**：不在目录中的原值（如 `zig`、旧稿里的 `js`）在 trigger 上原样
  显示（`aria-label="代码语言：zig"`），打开/搜索/关闭都不改写；搜索空查询时它作为
  列表首项保留，键入新语言并选中才改围栏。
- **语言浮层**：触发按钮打开后焦点进搜索框；输入只过滤选项，不发文档事务、不
  落正文；`↑/↓` 移动 `.is-active` 并更新 `aria-activedescendant`；`Enter` 选中；
  `Escape` 关闭并把焦点还给语言触发按钮（触发按钮关闭态再按 `Escape` 回到编辑
  器）；点击浮层外部或 `Tab` 关闭；选中的语言与当前相同只关闭、不发事务。
- **选区/光标保持**：语言切换只 `setNodeMarkup` 改 `language` 属性，不 `setSelection`、
  不替换节点；关闭后把焦点还给编辑器并同步原 PM 选区/光标（光标位置与文本范围
  选区都不丢）。语言切换用 `closeHistory` 单独成撤销步：一次 undo 只退语言，
  再 undo 才退之前的键入。
- **换行**：每块独立视图状态，只切换根 `.is-wrapped` / `data-wrap="on|off"` 与
  `aria-pressed`；不调用 `editor`、不 dispatch 任何事务（onChange/onState 都不增），
  不改 Markdown、不移动选区；重开默认关闭。
- **复制**：点击只把当前 `node.textContent` 原文交给
  `navigator.clipboard.writeText`（不含围栏/按钮/语言文案）；成功
  `data-state="copied"` 文案 `已复制`，API 缺失或 reject 时
  `data-state="failed"` 文案 `复制失败，请手动选择代码后复制`（`role="status"
  aria-live="polite"`，约 3s 清空）；不改文档/选区，只读时仍可用。
- **删除**：一次真实文档事务删除整块；有前后文时保留它们，光标落前一个文本块
  末尾可直接输入；顶层唯一块（或非引用父容器里仅此一块）原地替换为空段落并
  聚焦，可直接继续输入。**引用内仅此代码块**时，把逐层「只有这一个子节点」的
  `blockquote` 祖先链一并移除（引用里还有非空兄弟则保留引用与兄弟）；若整篇只剩
  这个空引用，顶层补空段落并聚焦。这样不会留下 `>` 空引用（其 Markdown 非严格
  定点，probe/inspect 不稳定会导致无法保存），删除后的 Markdown 必为
  `probe`/`inspect` 严格定点。删除后立即 undo 一次恢复代码块（含语言/内容与
  引用祖先）；删除后的继续键入是独立撤销步（`closeHistory` 封口）。
- **只读（saving → `setEditable(false)`）**：语言 trigger 与删除按钮标
  `aria-disabled="true"` + `.is-disabled`（不用原生 `disabled`，Playwright 会把
  `aria-disabled` 视为 disabled，验证 no-op 用 `click({ force: true })` 或
  `el.click()`），点击安全 no-op；已打开的语言浮层立即关闭；换行/复制仍可用。
  根 `.is-readonly` 供样式使用；`setEditable(true)` 后恢复。
- **鼠标点 `pre` 空白/内边距**：落在代码内容末尾并聚焦，避免点击大块 padding 时
  被误判成节点选择（旧 `codeblock` 命令/表格拦截测试仍走同一路径）。

### probeNoteMarkdown / inspectNoteMarkdown

同一套 extensions/schema/MarkdownManager/frontmatter/链接白名单；用
`element: null` 的 detached 只读 Editor，**不插入页面 DOM、不触发任何回调、
不碰当前实例**。

- `probeNoteMarkdown(source)` → `string`。对不受支持的 source（见安全闸门）
  不解析、原样回显；极端解析异常才 throw。对正常 source 返回规范序列化；
  引擎自产输出（新建/键入/表格/TSV 后）都满足 `probe(getMarkdown()) === getMarkdown()`。
- `inspectNoteMarkdown(source)` → 诊断对象，绝不 throw：
  - `stable`：保守结论 = 无已知 lossy/不安全结构 且 二次往返幂等。
  - `byteIdentical`：`markdown === source`（严格逐字判据；旧稿的表格对齐/
    末尾换行/`<br>` 段落等会被规范化而 false）。
  - `idempotent`：`serialize(parse(markdown)) === markdown`。
  - `reasons`：`image` / `raw-html` / `unsafe-link` / `not-idempotent` /
    `parse-error`。
  - `inspect('')` 精确返回 `{ok:true, stable:true, markdown:'', byteIdentical:true, idempotent:true, reasons:[]}`。

**严格入场/保存门控**（NotesView 当前实现）：要求 `stable === true &&
byteIdentical === true && markdown === source`；本引擎对自产输出保证这一点。

### 安全闸门（先扫描、后建 DOM）

`inspect/probe/createNoteEngine` 在构造任何 Editor/DOM 之前，先用纯 JS 的
marked lexer（不注册扩展、不碰 DOM）扫描：

| 结构 | 处理 |
| --- | --- |
| Markdown 图片 `![alt](https://…)`、`<img>` | 不解析、不挂载；`reasons` 含 `image` |
| 原始 HTML（`<iframe>/<script>/<b>/<details>` 等） | 不解析、不构造 DOM；`reasons` 含 `raw-html` |
| 非 http/https 链接（`javascript:`/`data:`/相对路径/mailto: 等） | `reasons` 含 `unsafe-link` |
| `<u>`（Tiptap Underline 原生）、表格单元格里的 `<br>`（硬换行） | 允许；可逐字稳定往返 |
| 段落里的裸 `<br>` | 允许解析为硬换行但规范化为两空格+换行 → `stable:true, byteIdentical:false` → 严格门控回退原文 |

命中 `image` / `raw-html` / `unsafe-link` 时：

- `inspectNoteMarkdown` / `probeNoteMarkdown` **early return**：`stable:false`，
  `markdown` 原样回显 input，`byteIdentical:true`，`idempotent:false`；
  **绝不构造 Editor/DOM、不加载图片、不发请求**。调用方必须先看 `stable`。
- `createNoteEngine` **抛 `NoteEngineUnsupportedSourceError`**（带 `reasons`
  数组），不创建 `.tiptap`、不挂任何内容；NotesView 捕获后回退原文编辑器。
- 代码块/行内代码里的同样字符串是字面文本，不误报（可逐字往返）。

其他安全边界：

- **不自动链接**：关闭 Tiptap Link autolink 与 marked 裸 URL/邮箱 tokenizer
  （`tokenizer.url`）。键入/粘贴 `https://example.org/x` 原样保存为纯文本，
  重新解析仍是同一文本——这是“自产输出严格定点”的必要条件，也让旧稿里的裸
  URL 不再被强制改写成 `[url](url)`。显式 `[text](url)` 与 `<https://…>` 仍解析
  （后者会规范化为 `[url](url)`，严格门控下旧稿回退原文）。
- **粘贴只收纯文本**：`handlePaste` 忽略 `text/html` 结构；没有 `text/plain`
  时用 inert `<template>` 抽取可见纯文本（不执行脚本、不加载图片/媒体），再走
  ProseMirror 原生纯文本粘贴。剪贴板里的 `<b>/<img>/<a javascript:>/<script>`
  不会进入文档，也不会发包。
- **TSV 网格粘贴**（仅表内 + 普通文本光标 + 矩形 + 2..100 行 × 2..50 列 +
  ≤200000 字符 + 结果表 ≤200 行 × 50 列）：支持带引号字段、`""` 转义、字段内
  嵌 tab/换行（嵌 tab 规范为空格；换行变 hardBreak → `<br>`）、CRLF/CR/BOM；
  覆盖当前格起矩形，不够则向右/下扩表（新列表头格 `tableHeader`、新行
  `tableCell`，未覆盖旧格保留、列对齐沿用）。整个“重建表格+落右下角”是**一次
  事务**并用 `closeHistory(tr)` 封口：一次 undo 只回退这次粘贴，不吞同表紧邻
  的先前键入。单行带 tab、非矩形、未闭合引号（解析抛错）、超限、表外、多格
  CellSelection 一律回退纯文本原生粘贴（不扩表、不丢文本、不抛错）。
- 不发任何外网请求、不引用远程字体/图片/脚本；不读写 localStorage /
  sessionStorage / IndexedDB / cookie；不读用户数据。`injectCSS:false`。

### 已知边界（有意/未覆盖）

- 不安装官方 Image 扩展：图片节点由 `image-node.js` 自持（只认 `deepstudy-asset:<id>`
  与 data URL）；外链图片与原始 HTML 仍由外层回退原文。
  载入（见安全闸门），不会静默丢 URL。
- 不接受富 HTML 粘贴；只接受纯文本（HTML 被忽略/仅抽文本）。外部拖拽未接管，
  由 ProseMirror schema + Link 白名单 + 无 Image 兜底；不保证拖入富文本的格式。
- 不提供合并/拆分单元格、列宽拖拽；带 `rowspan/colspan` 的表格 TSV 粘贴回退
  纯文本。
- 不提供自由拖拽排序（见「块手柄」：用上移/下移代替）。
- 表格是 GFM 规范形态：对齐/列宽/空行/末尾换行会被规范化；旧的非规范表格
  `byteIdentical:false`，由外层严格门控回退原文。
- 正文统一 LF（frontmatter 前缀逐字节保留）；未特别优化超大文档/超大表格；
  未覆盖 IME/移动端/Safari 的专门测试（真实验证在桌面 Chrome/Edge headless）。

## 测试（真实浏览器、隔离数据）

```powershell
cd dsh-deepstudy
npm ci
node --test scripts/tests/notes-tiptap-engine.test.mjs
```

- 测试自行用 esbuild 把 `vendor-entry.js` 打成 IIFE，在临时目录起仅
  `127.0.0.1` 的内部 HTTP 服务，启动真实 headless Chrome/Edge（一次性
  profile，用后删除）；其余请求全部 abort 并断言 0 外网请求；不写系统剪贴板
  （粘贴用合成 `ClipboardEvent` + `DataTransfer`）。
- 依赖来自 `dsh-deepstudy/node_modules`（`npm ci` 按 lock 安装；缺依赖直接
  失败，不静默 skip）；只有找不到浏览器可执行文件时才 skip（可设
  `CHROME_PATH`）。本地临时运行可用 `NOTES_TIPTAP_DEPS` 指向已安装的
  `node_modules`。
- 断言覆盖：导出/静态依赖边界；空串与初始状态；行内/块级/列表/链接命令；
  readonly；2×2 空表与首格/表后/重开；Tab 新增行与 Escape 退出；行/列增删与
  表头保护；表内行内格式；TSV 覆盖/扩表/引号/硬换行/对齐/回退/closeHistory；
  HTML 粘贴安全；probe/inspect/roundTrip 严格定点与早退；直接拒绝不安全源；
  斜杠命令（唤出/筛选/Enter/Esc/表内项过滤/触发文本不落正文）；块手柄与块菜单
  （上移/复制/转标题/转列表/删除 + undo + 只读不出手柄）；查找替换（Ctrl+F
  唤起/高亮/循环跳转/替换与全部替换各一次 undo/只读禁用替换）；文档大纲（层级/
  点击跳转/文档变化刷新/只读可见/不改文档）；
  onChange/onState/onSave；destroy；全程 0 外网/0 pageerror/0 console error。
- 自产输出全定点后，正常视觉输入不会再触发“保存门控失败”；QA 若要验证该
  fail-closed UI 分支，需在 NotesView 测试层注入/模拟 `getMarkdown` 返回非
  定点或 probe 失败；入场门控仍可用非规范旧稿/HTML/frontmatter 等确定性触发。
- 代码块节点工具回归（同一真实浏览器/隔离夹具）：默认纯文本与空块直接输入、
  原 `codeblock` 退出、既有围栏/未知语言重开保真；语言搜索/键盘选择/写围栏/
  选区光标保持/搜索不落正文/撤销；换行零事务（onChange 与 onState 都不增）且按块
  独立；复制仅 `node.textContent`、成功/拒绝/缺失提示；删除撤销、唯一位空段可写、
  前后文保留；引用内仅含代码块时删除空引用祖先、保留非空兄弟、嵌套引用与顶层
  补 P，删除后 inspect/probe 稳定且可撤销；只读时语言/删除 no-op、浮层关闭、
  换行/复制仍可用；点击外部关闭与多块独立。剪贴板在夹具里用
  `navigator.clipboard` stub 捕获，不写系统剪贴板。

设计来源与实测证据：`.research/notes-engine-tiptap/REPORT.md`（隔离原型）；
生产实现见同目录 `vendor-entry.js` 及辅助模块 `frontmatter.js`、
`link-safety.js`、`table-context.js`、`tsv.js`、`note-extensions.js`、
`formula.js`、`format-painter.js`、`slash-menu.js`、`block-handle.js`、`find-replace.js`、`outline.js`。
