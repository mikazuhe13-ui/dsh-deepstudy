/**
 * 表格选区上下文与键盘退出辅助。
 *
 * 只处理本引擎创建的普通 GFM 表格（无合并单元格）；所有表格状态都从
 * ProseMirror 的真实 selection / doc 推导，不依赖 DOM。
 */

import { CellSelection } from '@tiptap/pm/tables';
import { TextSelection } from '@tiptap/pm/state';

function maxRowCols(tableNode) {
  let cols = 0;
  tableNode.forEach(row => {
    cols = Math.max(cols, row.childCount);
  });
  return cols;
}

function rowHasHeader(tableNode, rowIndex) {
  const row = tableNode.maybeChild(rowIndex);
  if (!row || row.childCount === 0) return false;
  return row.firstChild?.type.name === 'tableHeader';
}

/**
 * @param {import('@tiptap/pm/state').EditorState} state
 */
export function getTableContext(state) {
  const selection = state.selection;
  const empty = {
    inTable: false,
    tableHeader: false,
    tablePos: null,
    tableNode: null,
    rowIndex: null,
    colIndex: null,
    rowCount: 0,
    colCount: 0,
    selectedRows: null,
    selectedCols: null,
    selectionKind: 'other',
  };

  // NodeSelection on the table itself (TableKit allowTableNodeSelection=false by
  // default, but keep the helper defensive if a future option enables it).
  if (selection?.node && selection.node.type.name === 'table') {
    const tableNode = selection.node;
    return {
      ...empty,
      inTable: true,
      tablePos: selection.from,
      tableNode,
      rowCount: tableNode.childCount,
      colCount: maxRowCols(tableNode),
      selectionKind: 'node',
    };
  }

  if (selection instanceof CellSelection && selection.$anchorCell) {
    const $a = selection.$anchorCell;
    const $h = selection.$headCell;
    const tableNode = $a.node(-1);
    if (!tableNode || tableNode.type.name !== 'table') return empty;
    const tablePos = $a.start(-1) - 1;
    const rowIndex = $a.index(-1);
    const colIndex = $a.index();
    const headRow = $h.index(-1);
    const headCol = $h.index();
    return {
      ...empty,
      inTable: true,
      tablePos,
      tableNode,
      rowIndex,
      colIndex,
      rowCount: tableNode.childCount,
      colCount: maxRowCols(tableNode),
      selectedRows: [Math.min(rowIndex, headRow), Math.max(rowIndex, headRow)],
      selectedCols: [Math.min(colIndex, headCol), Math.max(colIndex, headCol)],
      selectionKind: 'cells',
    };
  }

  const $from = selection.$from;
  let depth = -1;
  for (let d = $from.depth; d > 0; d -= 1) {
    if ($from.node(d).type.name === 'table') {
      depth = d;
      break;
    }
  }
  if (depth < 0) return empty;

  const tableNode = $from.node(depth);
  const tablePos = $from.before(depth);
  const rowIndex = $from.index(depth);
  const colIndex = $from.index(depth + 1);
  return {
    ...empty,
    inTable: true,
    tablePos,
    tableNode,
    rowIndex,
    colIndex,
    rowCount: tableNode.childCount,
    colCount: maxRowCols(tableNode),
    selectedRows: [rowIndex, rowIndex],
    selectedCols: [colIndex, colIndex],
    selectionKind: 'text',
    tableHeader: rowHasHeader(tableNode, rowIndex),
  };
}

/**
 * 计算某个单元格在文档中的位置。`textPos` 是首段 paragraph 的内容起点。
 * @param {number} tablePos
 * @param {import('@tiptap/pm/model').Node} tableNode
 * @param {number} row
 * @param {number} col
 */
export function cellPosition(tablePos, tableNode, row, col) {
  let rowPos = tablePos + 1;
  for (let r = 0; r < row; r += 1) rowPos += tableNode.child(r).nodeSize;
  const rowNode = tableNode.maybeChild(row);
  if (!rowNode) return null;
  let cellPos = rowPos + 1;
  for (let c = 0; c < col; c += 1) cellPos += rowNode.child(c).nodeSize;
  const cellNode = rowNode.maybeChild(col);
  if (!cellNode) return null;
  return { cellPos, cellNode, textPos: cellPos + 2 };
}

/**
 * 在编辑器里选中某个单元格的段首（用于 row-add / column-add 之后让用户
 * 直接键入或继续 Tab）。返回是否成功派发。
 * @param {import('@tiptap/core').Editor} editor
 * @param {number} tablePos
 * @param {number} row
 * @param {number} col
 */
export function selectMatrixCell(editor, tablePos, row, col) {
  if (!editor || editor.isDestroyed) return false;
  const { state } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== 'table') return false;
  const pos = cellPosition(tablePos, tableNode, row, col);
  if (!pos) return false;
  try {
    const tr = state.tr;
    const selection = TextSelection.near(tr.doc.resolve(pos.cellPos + 1), 1);
    if (!selection) return false;
    tr.setSelection(selection).scrollIntoView();
    editor.view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/**
 * 表格内按 Escape：把光标移到表格之后的第一个文本块（没有则补一个空段落）。
 * 只有确实在表格内才返回 true；只产生 selection 事务，不改文档（除非表后
 * 真的什么都不存在，此时补一个空段落以便用户能继续写）。
 * @param {import('@tiptap/pm/view').EditorView} view
 * @returns {boolean}
 */
export function exitTableToParagraph(view) {
  if (!view || !view.editable) return false;
  const { state } = view;
  const selection = state.selection;
  let tablePos = null;
  let tableNode = null;

  if (selection?.node && selection.node.type.name === 'table') {
    tablePos = selection.from;
    tableNode = selection.node;
  } else if (selection instanceof CellSelection) {
    const $a = selection.$anchorCell;
    tableNode = $a?.node(-1) ?? null;
    if (tableNode?.type.name === 'table') tablePos = $a.start(-1) - 1;
  } else {
    const $from = selection.$from;
    for (let d = $from.depth; d > 0; d -= 1) {
      if ($from.node(d).type.name === 'table') {
        tableNode = $from.node(d);
        tablePos = $from.before(d);
        break;
      }
    }
  }
  if (tablePos == null || !tableNode) return false;

  const after = tablePos + tableNode.nodeSize;
  try {
    const tr = state.tr;
    if (!tr.doc.resolve(after).nodeAfter) {
      tr.insert(after, state.schema.nodes.paragraph.create());
    }
    const selectionAfter = TextSelection.near(tr.doc.resolve(after), 1);
    if (!selectionAfter) return false;
    tr.setSelection(selectionAfter).scrollIntoView();
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}
