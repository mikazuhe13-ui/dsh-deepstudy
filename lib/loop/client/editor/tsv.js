/**
 * 表格内 TSV 网格粘贴（生产实现，源自已通过的 Tiptap 隔离原型并收紧边界）。
 *
 * 规则：
 *  - 只接管 text/plain 中含 tab 的**矩形** TSV，且必须至少 2 行 × 2 列
 *    （单行带 tab 的文本仍按普通纯文本粘贴）；仅在普通文本光标位于表格
 *    单元格内时生效。表外、非矩形、普通文本、超限、多格 CellSelection
 *    全部回退到纯文本原生粘贴（由 note-extensions.js 处理）。
 *  - 支持引号字段、"" 转义、字段内嵌 tab/换行、CRLF/CR、BOM；末尾单个
 *    换行视为记录结束符。**未闭合的引号视为非法输入**（抛错→回退纯文本），
 *    不会静默吞掉剩余文本。
 *  - 覆盖从当前格开始的矩形；不足时扩行/扩列，未覆盖的旧格原样保留。
 *   表头行保持 tableHeader，新行一律 tableCell，新列表头格为 tableHeader。
 *  - 整个“重建表格 + 定位到右下角”在一次 replaceWith 事务中完成，并用
 *    closeHistory(tr) 封口，故一次 undo 只还原这次粘贴，不会连带吃掉同一
 *    表格里紧邻的先前键入。
 *  - 尺寸上限：粘贴 ≤100 行 × 50 列、结果表 ≤200 行 × 50 列、文本 ≤200000
 *    字符；超出则拒绝并回退纯文本粘贴。
 */

import { TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { getTableContext, cellPosition } from './table-context.js';

export const MAX_TSV_ROWS = 100;
export const MAX_TSV_COLS = 50;
export const MAX_TABLE_ROWS = 200;
export const MAX_TABLE_COLS = 50;
export const MAX_TSV_CHARS = 200000;

/**
 * 把 TSV/CSV-like 文本解析为行×列字符串数组。空输入返回 []。
 * @param {string} text
 * @returns {string[][]}
 */
export function parseTsv(text) {
  if (typeof text !== 'string') throw new TypeError('parseTsv expects a string');
  let src = text.replace(/\r\n?/g, '\n');
  if (src.startsWith('\uFEFF')) src = src.slice(1);
  if (src === '') return [];

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === '\t') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  rows.push(row);

  // 未闭合的引号是非法 TSV/CSV：显式拒绝，由调用方回退原生纯文本粘贴，
  // 不把后面的内容悄悄当成一个字段（也避免丢失引号后续文本）。
  if (inQuotes) throw new SyntaxError('unterminated quoted field in TSV');

  // 末尾单个换行是记录终止符，不是额外空行。
  if (src.endsWith('\n')) {
    const last = rows[rows.length - 1];
    if (last.length === 1 && last[0] === '') rows.pop();
  }
  return rows;
}

/**
 * 判断一段纯文本是否是可接管的矩形 TSV；不是则返回 null（调用方回退原生）。
 * @param {unknown} text
 * @returns {{ rows: string[][], rowCount: number, colCount: number } | null}
 */
export function analyzeTsv(text) {
  if (typeof text !== 'string') return null;
  if (text.length === 0 || text.length > MAX_TSV_CHARS) return null;
  if (!text.includes('\t')) return null;
  let rows;
  try {
    rows = parseTsv(text);
  } catch {
    return null;
  }
  if (rows.length === 0 || rows.length > MAX_TSV_ROWS) return null;
  const colCount = rows[0].length;
  if (colCount < 2 || colCount > MAX_TSV_COLS) return null;
  // 规格要求“多行多列”：单行带 tab 的文本暂不接管，按普通纯文本粘贴。
  if (rows.length < 2) return null;
  for (const row of rows) {
    if (row.length !== colCount) return null;
    for (const cell of row) {
      if (typeof cell !== 'string') return null;
    }
  }
  return { rows, rowCount: rows.length, colCount };
}

function normalizeCellText(text) {
  // 单元格内嵌 tab 在 GFM 里无法保留（序列化会把空白折叠成空格）；
  // 统一成空格，保证“粘贴后的模型文本”与“保存后重开”一致。
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
}

function makeCellParagraph(schema, text) {
  const lines = normalizeCellText(text).split('\n');
  const nodes = [];
  lines.forEach((line, index) => {
    if (index > 0) nodes.push(schema.nodes.hardBreak.create());
    if (line.length > 0) nodes.push(schema.text(line));
  });
  return schema.nodes.paragraph.create(null, nodes);
}

function tableHasColumnSpan(tableNode) {
  let spans = false;
  let cols = 0;
  tableNode.forEach(row => {
    cols = Math.max(cols, row.childCount);
    row.forEach(cell => {
      if ((cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1) spans = true;
    });
  });
  return { spans, cols };
}

/**
 * 把已解析的矩形 TSV 应用到当前文本光标所在表格。
 * 只在单次事务中派发；失败时不改动文档。
 * @param {import('@tiptap/pm/view').EditorView} view
 * @param {{ rows: string[][], rowCount: number, colCount: number }} grid
 * @returns {{ ok: boolean, reason?: string, startRow?: number, startCol?: number, tableRows?: number, tableCols?: number }}
 */
export function applyTsvToSelection(view, grid) {
  if (!view || !view.editable) return { ok: false, reason: 'read-only' };
  if (!grid || !Array.isArray(grid.rows) || grid.rows.length === 0) return { ok: false, reason: 'empty' };
  const { state } = view;
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return { ok: false, reason: 'selection' };

  const ctx = getTableContext(state);
  if (!ctx.inTable || ctx.selectionKind !== 'text' || ctx.rowIndex == null || ctx.colIndex == null) {
    return { ok: false, reason: 'not-in-table' };
  }
  // 单元格内若处于代码块（本引擎不会创建，但防御外部文档）不接管。
  for (let d = selection.$from.depth; d > 0; d -= 1) {
    if (selection.$from.node(d).type.name === 'codeBlock') return { ok: false, reason: 'code' };
  }

  const tableNode = ctx.tableNode;
  const tablePos = ctx.tablePos;
  const { spans, cols: baseCols } = tableHasColumnSpan(tableNode);
  if (spans) return { ok: false, reason: 'spans' };
  if (baseCols === 0) return { ok: false, reason: 'empty-table' };
  const baseRows = tableNode.childCount;
  const startRow = ctx.rowIndex;
  const startCol = ctx.colIndex;
  const newRows = Math.max(baseRows, startRow + grid.rowCount);
  const newCols = Math.max(baseCols, startCol + grid.colCount);
  if (newRows > MAX_TABLE_ROWS || newCols > MAX_TABLE_COLS) return { ok: false, reason: 'too-large' };

  const schema = state.schema;
  if (!schema.nodes.tableCell || !schema.nodes.tableHeader || !schema.nodes.tableRow) {
    return { ok: false, reason: 'schema' };
  }

  // 列对齐是整列约定：新列/新格沿用该列已有单元格的 align。
  const columnAlign = Array.from({ length: newCols }, (_, col) => {
    for (let r = 0; r < baseRows; r += 1) {
      const existing = tableNode.child(r).maybeChild(col);
      if (existing?.attrs?.align) return existing.attrs.align;
    }
    return null;
  });

  const newTableRows = [];
  for (let r = 0; r < newRows; r += 1) {
    const oldRow = r < baseRows ? tableNode.child(r) : null;
    const isHeaderRow = oldRow ? oldRow.firstChild?.type.name === 'tableHeader' : false;
    const cells = [];
    for (let c = 0; c < newCols; c += 1) {
      const oldCell = oldRow && c < oldRow.childCount ? oldRow.child(c) : null;
      const isPasted = r >= startRow && r < startRow + grid.rowCount && c >= startCol && c < startCol + grid.colCount;
      const cellType = oldCell
        ? oldCell.type
        : isHeaderRow
          ? schema.nodes.tableHeader
          : schema.nodes.tableCell;
      const attrs = oldCell
        ? oldCell.attrs
        : { colspan: 1, rowspan: 1, colwidth: null, align: columnAlign[c] ?? null };
      if (isPasted) {
        cells.push(cellType.create(attrs, makeCellParagraph(schema, grid.rows[r - startRow][c - startCol])));
      } else {
        cells.push(oldCell ?? cellType.create(attrs, makeCellParagraph(schema, '')));
      }
    }
    const rowType = oldRow ? oldRow.type : schema.nodes.tableRow;
    newTableRows.push(rowType.create(oldRow?.attrs ?? null, cells));
  }

  let newTable;
  try {
    newTable = tableNode.type.create(tableNode.attrs, newTableRows, tableNode.marks);
  } catch {
    return { ok: false, reason: 'invalid-table' };
  }

  try {
    const tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, newTable);
    const lastRow = startRow + grid.rowCount - 1;
    const lastCol = startCol + grid.colCount - 1;
    const target = cellPosition(tablePos, newTable, lastRow, lastCol);
    if (target) {
      const paragraph = target.cellNode.firstChild;
      const targetPos = target.textPos + (paragraph?.content.size ?? 0);
      tr.setSelection(TextSelection.create(tr.doc, targetPos));
    }
    // 封口历史：粘贴是独立可撤销事务，不能与紧邻的键入合并成一组。
    closeHistory(tr);
    tr.scrollIntoView();
    view.dispatch(tr);
  } catch {
    return { ok: false, reason: 'dispatch-failed' };
  }

  return {
    ok: true,
    startRow,
    startCol,
    tableRows: newRows,
    tableCols: newCols,
  };
}
