/**
 * MatrixNode & Linear Algebra Matrix Operations / RREF Animations (ADR-032 / W8-M2)
 * - Pure validated numeric helpers: `matrixMultiply`, `matrixDeterminant`, `matrixTranspose`,
 *   `matrixTrace`, `computeRrefSteps` (deterministic Gauss-Jordan partial pivoting)
 * - Pure Canvas2D editorial `MatrixNode extends Node` (100% browser-safe, zero DOM leaks)
 *   supporting `square`, `round`, `pipes`, `double-pipes`, `curly`, `none` brackets,
 *   augmented vertical dividers, NFC row/col labels, live cell/row/col highlights, and row swap offsets
 * - Seek-invariant animations: `animateMatrixDotProduct`, `animateMatrixMultiply`, `animateRowOperation`
 *   (composable across chained sequential RREF steps with zero mutation drift across random seeks)
 */

import { Node, deepClone, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { resolveFontFamily } from './text-node.js';

const VALID_BRACKET_TYPES = new Set(['square', 'round', 'pipes', 'double-pipes', 'curly', 'none']);

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function formatCleanNumber(v, precision = 2, eps = 1e-9) {
  if (!Number.isFinite(v) || Math.abs(v) < eps) return '0';
  const fixed = v.toFixed(precision);
  const stripped = precision > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
  if (stripped === '-0' || stripped === '') return '0';
  return stripped;
}

function validateNumericMatrix(M, fnName) {
  if (!Array.isArray(M)) {
    throw new TypeError(`${fnName} expects a 2D numeric array`);
  }
  if (M.length === 0) {
    throw new RangeError(`${fnName} matrix must have at least 1 row`);
  }
  let cols = -1;
  const out = new Array(M.length);
  for (let r = 0; r < M.length; r++) {
    const row = M[r];
    if (!Array.isArray(row)) {
      throw new TypeError(`${fnName} row ${r} must be an array`);
    }
    if (row.length === 0) {
      throw new RangeError(`${fnName} row ${r} must have at least 1 column`);
    }
    if (cols === -1) cols = row.length;
    else if (row.length !== cols) {
      throw new RangeError(`${fnName} matrix must be rectangular (row 0 has ${cols} cols, row ${r} has ${row.length})`);
    }
    const cleanRow = new Array(cols);
    for (let c = 0; c < cols; c++) {
      const val = row[c];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new RangeError(`${fnName} entry [${r}][${c}] must be a finite number, got ${val}`);
      }
      cleanRow[c] = normZero(val);
    }
    out[r] = cleanRow;
  }
  return out;
}

function cloneNumericMatrix(M) {
  return M.map((row) => row.map((v) => normZero(v)));
}

/**
 * Exact matrix product A (m x k) * B (k x n) -> C (m x n), with `-0 -> 0`.
 */
export function matrixMultiply(A, B) {
  const mA = validateNumericMatrix(A, 'matrixMultiply(A)');
  const mB = validateNumericMatrix(B, 'matrixMultiply(B)');
  const rowsA = mA.length;
  const colsA = mA[0].length;
  const rowsB = mB.length;
  const colsB = mB[0].length;
  if (colsA !== rowsB) {
    throw new RangeError(`matrixMultiply dimension mismatch: (${rowsA}x${colsA}) cannot multiply (${rowsB}x${colsB})`);
  }
  const out = Array.from({ length: rowsA }, () => new Array(colsB).fill(0));
  for (let i = 0; i < rowsA; i++) {
    for (let j = 0; j < colsB; j++) {
      let sum = 0;
      for (let k = 0; k < colsA; k++) {
        sum += mA[i][k] * mB[k][j];
      }
      out[i][j] = normZero(sum);
    }
  }
  return out;
}

/**
 * Exact n x n matrix determinant via Gaussian elimination with partial pivoting (`-0 -> 0`).
 */
export function matrixDeterminant(M) {
  const mat = validateNumericMatrix(M, 'matrixDeterminant');
  const n = mat.length;
  if (mat[0].length !== n) {
    throw new RangeError(`matrixDeterminant requires a square matrix, got ${n}x${mat[0].length}`);
  }
  if (n === 1) return normZero(mat[0][0]);
  if (n === 2) return normZero(mat[0][0] * mat[1][1] - mat[0][1] * mat[1][0]);

  const work = cloneNumericMatrix(mat);
  const colScale = new Array(n).fill(0);
  for (let c = 0; c < n; c++) {
    let maxC = 0;
    for (let r = 0; r < n; r++) {
      const a = Math.abs(work[r][c]);
      if (a > maxC) maxC = a;
    }
    colScale[c] = maxC;
  }
  let sign = 1;
  let det = 1;

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(work[col][col]);
    for (let r = col + 1; r < n; r++) {
      const cand = Math.abs(work[r][col]);
      if (cand > maxAbs) {
        maxAbs = cand;
        pivotRow = r;
      }
    }
    if (maxAbs === 0 || (colScale[col] > 0 && maxAbs < 1e-15 * colScale[col])) {
      return 0;
    }
    if (pivotRow !== col) {
      const tmp = work[col];
      work[col] = work[pivotRow];
      work[pivotRow] = tmp;
      sign = -sign;
    }
    const pivot = work[col][col];
    det *= pivot;
    for (let r = col + 1; r < n; r++) {
      const factor = work[r][col] / pivot;
      work[r][col] = 0;
      for (let c = col + 1; c < n; c++) {
        work[r][c] -= factor * work[col][c];
      }
    }
  }
  return normZero(sign * det);
}

/**
 * Transpose an m x n numeric matrix into an n x m numeric matrix.
 */
export function matrixTranspose(M) {
  const mat = validateNumericMatrix(M, 'matrixTranspose');
  const rows = mat.length;
  const cols = mat[0].length;
  const out = Array.from({ length: cols }, () => new Array(rows));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out[c][r] = normZero(mat[r][c]);
    }
  }
  return out;
}

/**
 * Trace of a square n x n numeric matrix.
 */
export function matrixTrace(M) {
  const mat = validateNumericMatrix(M, 'matrixTrace');
  const n = mat.length;
  if (mat[0].length !== n) {
    throw new RangeError(`matrixTrace requires a square matrix, got ${n}x${mat[0].length}`);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += mat[i][i];
  return normZero(sum);
}

/**
 * Deterministic Gauss-Jordan elimination (RREF) with partial pivoting.
 * Returns `{ rref, steps, rank, pivots }` where each step is
 * `{ type: 'swap' | 'scale' | 'add', ..., before, after, label }`.
 */
export function computeRrefSteps(matrix, opts = {}) {
  const cur = validateNumericMatrix(matrix, 'computeRrefSteps');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const eps = safeOpts.eps ?? 1e-10;
  if (typeof eps !== 'number' || !Number.isFinite(eps) || eps <= 0) {
    throw new RangeError(`computeRrefSteps eps must be finite > 0, got ${eps}`);
  }
  const m = cur.length;
  const n = cur[0].length;
  let maxPivotCol = n;
  if (safeOpts.augmentedCol !== undefined && safeOpts.augmentedCol !== null) {
    if (typeof safeOpts.augmentedCol !== 'number' || !Number.isInteger(safeOpts.augmentedCol)) {
      throw new TypeError(`computeRrefSteps augmentedCol must be null or an integer, got ${safeOpts.augmentedCol}`);
    }
    if (safeOpts.augmentedCol < 1 || safeOpts.augmentedCol > n) {
      throw new RangeError(`computeRrefSteps augmentedCol must be in [1, ${n}], got ${safeOpts.augmentedCol}`);
    }
    maxPivotCol = safeOpts.augmentedCol;
  }

  const steps = [];
  const pivots = [];
  let pivotRow = 0;

  const snap = (v) => (Math.abs(v) <= eps ? 0 : normZero(v));

  for (let col = 0; col < maxPivotCol && pivotRow < m; col++) {
    let maxRow = pivotRow;
    let maxAbs = Math.abs(cur[pivotRow][col]);
    for (let r = pivotRow + 1; r < m; r++) {
      const a = Math.abs(cur[r][col]);
      if (a > maxAbs + 1e-15) {
        maxAbs = a;
        maxRow = r;
      }
    }
    if (maxAbs <= eps) continue;

    if (maxRow !== pivotRow) {
      const before = cloneNumericMatrix(cur);
      const tmp = cur[pivotRow];
      cur[pivotRow] = cur[maxRow];
      cur[maxRow] = tmp;
      steps.push({
        type: 'swap',
        r1: pivotRow,
        r2: maxRow,
        before,
        after: cloneNumericMatrix(cur),
        label: `R${pivotRow + 1} ↔ R${maxRow + 1}`.normalize('NFC'),
      });
    }

    const pivotVal = cur[pivotRow][col];
    if (Math.abs(pivotVal - 1) > eps) {
      const before = cloneNumericMatrix(cur);
      const factor = 1 / pivotVal;
      for (let c = 0; c < n; c++) {
        cur[pivotRow][c] = snap(cur[pivotRow][c] * factor);
      }
      cur[pivotRow][col] = 1;
      const fStr = formatCleanNumber(factor, 3);
      steps.push({
        type: 'scale',
        row: pivotRow,
        factor: normZero(factor),
        before,
        after: cloneNumericMatrix(cur),
        label: `R${pivotRow + 1} ← ${fStr}·R${pivotRow + 1}`.normalize('NFC'),
      });
    } else {
      cur[pivotRow][col] = 1;
    }

    for (let r = 0; r < m; r++) {
      if (r === pivotRow) continue;
      const v = cur[r][col];
      if (Math.abs(v) > eps) {
        const before = cloneNumericMatrix(cur);
        const factor = normZero(-v);
        for (let c = 0; c < n; c++) {
          cur[r][c] = snap(cur[r][c] + factor * cur[pivotRow][c]);
        }
        cur[r][col] = 0;
        const absF = Math.abs(factor);
        const opSign = factor >= 0 ? '+' : '−';
        const coeffStr = Math.abs(absF - 1) <= 1e-9 ? '' : `${formatCleanNumber(absF, 3)}·`;
        steps.push({
          type: 'add',
          srcRow: pivotRow,
          dstRow: r,
          factor,
          before,
          after: cloneNumericMatrix(cur),
          label: `R${r + 1} ← R${r + 1} ${opSign} ${coeffStr}R${pivotRow + 1}`.normalize('NFC'),
        });
      }
    }

    pivots.push({ row: pivotRow, col });
    pivotRow++;
  }

  for (let r = 0; r < m; r++) {
    for (let c = 0; c < n; c++) {
      cur[r][c] = snap(cur[r][c]);
    }
  }

  return {
    rref: cloneNumericMatrix(cur),
    steps,
    rank: pivots.length,
    pivots,
  };
}

function validateDisplayRows(rows) {
  if (!Array.isArray(rows)) {
    throw new TypeError('MatrixNode rows must be a non-empty 2D array of numbers or strings');
  }
  if (rows.length === 0) {
    throw new RangeError('MatrixNode rows must have at least 1 row');
  }
  let cols = -1;
  const out = new Array(rows.length);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) {
      throw new TypeError(`MatrixNode rows[${r}] must be an array`);
    }
    if (row.length === 0) {
      throw new RangeError(`MatrixNode rows[${r}] must have at least 1 column`);
    }
    if (cols === -1) cols = row.length;
    else if (row.length !== cols) {
      throw new RangeError(`MatrixNode rows must be rectangular (expected ${cols} cols, got ${row.length} at row ${r})`);
    }
    const clean = new Array(cols);
    for (let c = 0; c < cols; c++) {
      const val = row[c];
      if (typeof val === 'number') {
        if (!Number.isFinite(val)) {
          throw new RangeError(`MatrixNode rows[${r}][${c}] number must be finite, got ${val}`);
        }
        clean[c] = normZero(val);
      } else if (typeof val === 'string') {
        clean[c] = val.normalize('NFC');
      } else {
        throw new TypeError(`MatrixNode rows[${r}][${c}] must be a finite number or string, got ${typeof val}`);
      }
    }
    out[r] = clean;
  }
  return out;
}

function normalizeCellHighlights(raw) {
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw)) {
    return raw.filter((h) => h && typeof h === 'object').map((h) => ({ ...h }));
  }
  const parseKey = (key, val) => {
    const entry = val && typeof val === 'object' ? { ...val } : {};
    if (!Number.isInteger(entry.row) || !Number.isInteger(entry.col)) {
      const m = String(key).match(/^\s*(\d+)\s*[,:]\s*(\d+)\s*$/);
      if (m) {
        entry.row = Number(m[1]);
        entry.col = Number(m[2]);
      }
    }
    return entry;
  };
  if (raw instanceof Map) {
    const out = [];
    for (const [k, v] of raw.entries()) {
      out.push(parseKey(k, v));
    }
    return out;
  }
  if (typeof raw === 'object') {
    const out = [];
    for (const [k, v] of Object.entries(raw)) {
      out.push(parseKey(k, v));
    }
    return out;
  }
  throw new TypeError(`MatrixNode cellHighlights must be an Array, Map, plain object, or null; got ${typeof raw}`);
}

function validateCellOpacities(raw, numRows, numCols) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length !== numRows) {
    throw new RangeError(`MatrixNode cellOpacities must be a ${numRows}x${numCols} 2D array of finite numbers`);
  }
  return raw.map((row, r) => {
    if (!Array.isArray(row) || row.length !== numCols) {
      throw new RangeError(`MatrixNode cellOpacities[${r}] must have length ${numCols}`);
    }
    return row.map((v, c) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new RangeError(`MatrixNode cellOpacities[${r}][${c}] must be a finite number, got ${v}`);
      }
      return clamp(v, 0, 1);
    });
  });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export class MatrixNode extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rows = validateDisplayRows(safeOpts.rows);
    const numRows = rows.length;
    const numCols = rows[0].length;

    const bracketType = safeOpts.bracketType ?? 'square';
    if (!VALID_BRACKET_TYPES.has(bracketType)) {
      throw new RangeError(
        `MatrixNode unknown bracketType "${bracketType}". Expected one of: ${[...VALID_BRACKET_TYPES].join(', ')}`,
      );
    }

    const augmentedCol = safeOpts.augmentedCol ?? null;
    if (augmentedCol !== null) {
      if (typeof augmentedCol !== 'number' || !Number.isInteger(augmentedCol) || augmentedCol < 1 || augmentedCol >= numCols) {
        throw new RangeError(
          `MatrixNode augmentedCol must be null or integer in [1, ${numCols - 1}], got ${augmentedCol}`,
        );
      }
    }

    const cellWidth = safeOpts.cellWidth ?? null;
    if (cellWidth !== null && (typeof cellWidth !== 'number' || !Number.isFinite(cellWidth) || cellWidth < 24)) {
      throw new RangeError(`MatrixNode cellWidth must be null or finite >= 24, got ${cellWidth}`);
    }

    const cellHeight = safeOpts.cellHeight ?? 44;
    if (typeof cellHeight !== 'number' || !Number.isFinite(cellHeight) || cellHeight <= 0) {
      throw new RangeError(`MatrixNode cellHeight must be positive finite, got ${cellHeight}`);
    }

    const hGap = safeOpts.hGap ?? 16;
    if (typeof hGap !== 'number' || !Number.isFinite(hGap) || hGap < 0) {
      throw new RangeError(`MatrixNode hGap must be finite >= 0, got ${hGap}`);
    }

    const vGap = safeOpts.vGap ?? 10;
    if (typeof vGap !== 'number' || !Number.isFinite(vGap) || vGap < 0) {
      throw new RangeError(`MatrixNode vGap must be finite >= 0, got ${vGap}`);
    }

    const paddingX = safeOpts.paddingX ?? 22;
    if (typeof paddingX !== 'number' || !Number.isFinite(paddingX) || paddingX < 0) {
      throw new RangeError(`MatrixNode paddingX must be finite >= 0, got ${paddingX}`);
    }

    const paddingY = safeOpts.paddingY ?? 14;
    if (typeof paddingY !== 'number' || !Number.isFinite(paddingY) || paddingY < 0) {
      throw new RangeError(`MatrixNode paddingY must be finite >= 0, got ${paddingY}`);
    }

    const fontSize = safeOpts.fontSize ?? 24;
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`MatrixNode fontSize must be positive finite, got ${fontSize}`);
    }

    const bracketWidth = safeOpts.bracketWidth ?? 2.2;
    if (typeof bracketWidth !== 'number' || !Number.isFinite(bracketWidth) || bracketWidth <= 0) {
      throw new RangeError(`MatrixNode bracketWidth must be positive finite, got ${bracketWidth}`);
    }

    const precision = safeOpts.precision ?? 2;
    if (typeof precision !== 'number' || !Number.isInteger(precision) || precision < 0) {
      throw new RangeError(`MatrixNode precision must be an integer >= 0, got ${precision}`);
    }

    let rowLabels = null;
    if (safeOpts.rowLabels != null) {
      if (!Array.isArray(safeOpts.rowLabels) || safeOpts.rowLabels.length !== numRows) {
        throw new RangeError(`MatrixNode rowLabels must have length ${numRows}`);
      }
      rowLabels = safeOpts.rowLabels.map((l) => String(l).normalize('NFC'));
    }

    let colLabels = null;
    if (safeOpts.colLabels != null) {
      if (!Array.isArray(safeOpts.colLabels) || safeOpts.colLabels.length !== numCols) {
        throw new RangeError(`MatrixNode colLabels must have length ${numCols}`);
      }
      colLabels = safeOpts.colLabels.map((l) => String(l).normalize('NFC'));
    }

    super({ idPrefix: 'matrix', ...safeOpts });

    this.rows = rows;
    this.bracketType = bracketType;
    this.augmentedCol = augmentedCol;

    this.cellWidth = cellWidth;
    this.cellHeight = cellHeight;
    this.hGap = hGap;
    this.vGap = vGap;
    this.paddingX = paddingX;
    this.paddingY = paddingY;

    this.fontSize = fontSize;
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily, TYPOGRAPHY.mono);
    this.color = safeOpts.color ?? PALETTE.ink;
    this.bracketColor = safeOpts.bracketColor ?? PALETTE.inkMuted;
    this.bracketWidth = bracketWidth;
    this.augmentedLineColor = safeOpts.augmentedLineColor ?? PALETTE.inkDim;
    this.precision = precision;
    this.formatter = typeof safeOpts.formatter === 'function' ? safeOpts.formatter : null;

    this.rowLabels = rowLabels;
    this.colLabels = colLabels;
    this.labelColor = safeOpts.labelColor ?? PALETTE.inkMuted;
    this.labelFontSize = safeOpts.labelFontSize ?? Math.round(fontSize * 0.72);
    this.labelGap = safeOpts.labelGap ?? 18;

    this.cellHighlights = normalizeCellHighlights(safeOpts.cellHighlights);
    this.rowHighlights = Array.isArray(safeOpts.rowHighlights)
      ? safeOpts.rowHighlights.map((h) => ({ ...h }))
      : [];
    this.colHighlights = Array.isArray(safeOpts.colHighlights)
      ? safeOpts.colHighlights.map((h) => ({ ...h }))
      : [];
    this.rowYOffsets = Array.isArray(safeOpts.rowYOffsets) && safeOpts.rowYOffsets.length === numRows
      ? safeOpts.rowYOffsets.map((v) => Number(v) || 0)
      : new Array(numRows).fill(0);
    this.rowXOffsets = Array.isArray(safeOpts.rowXOffsets) && safeOpts.rowXOffsets.length === numRows
      ? safeOpts.rowXOffsets.map((v) => Number(v) || 0)
      : new Array(numRows).fill(0);
    this.cellOpacities = validateCellOpacities(safeOpts.cellOpacities, numRows, numCols);
    this._minAutoCellWidth = 0;
  }

  get rowCount() {
    return this.rows.length;
  }

  get colCount() {
    return this.rows[0].length;
  }

  _formatEntry(val, r, c) {
    if (this.formatter) {
      return String(this.formatter(val, r, c)).normalize('NFC');
    }
    if (typeof val === 'number') {
      return formatCleanNumber(val, this.precision).normalize('NFC');
    }
    return String(val).normalize('NFC');
  }

  _resolveCellWidth() {
    if (this.cellWidth !== null && Number.isFinite(this.cellWidth)) {
      return this.cellWidth;
    }
    let maxChars = 2;
    for (let r = 0; r < this.rows.length; r++) {
      for (let c = 0; c < this.rows[r].length; c++) {
        const str = this._formatEntry(this.rows[r][c], r, c);
        if (str.length > maxChars) maxChars = str.length;
      }
    }
    if (Array.isArray(this.colLabels)) {
      for (const lbl of this.colLabels) {
        if (lbl.length > maxChars) maxChars = lbl.length;
      }
    }
    return Math.max(40, this._minAutoCellWidth || 0, Math.ceil(maxChars * this.fontSize * 0.64 + 14));
  }

  _getLayoutMetrics() {
    const numRows = this.rows.length;
    const numCols = this.rows[0].length;
    const cw = this._resolveCellWidth();
    const ch = this.cellHeight;
    const augGap = this.augmentedCol != null ? Math.max(14, this.hGap * 0.9) : 0;
    const innerW = numCols * cw + Math.max(0, numCols - 1) * this.hGap + augGap;
    const innerH = numRows * ch + Math.max(0, numRows - 1) * this.vGap;
    const boxW = innerW + 2 * this.paddingX;
    const boxH = innerH + 2 * this.paddingY;
    return { numRows, numCols, cw, ch, augGap, innerW, innerH, boxW, boxH };
  }

  getBracketsBounds() {
    const { boxW, boxH } = this._getLayoutMetrics();
    return {
      x: -boxW * 0.5,
      y: -boxH * 0.5,
      width: boxW,
      height: boxH,
    };
  }

  getLocalBounds() {
    const { numRows, numCols, cw, augGap, innerW } = this._getLayoutMetrics();
    const bb = this.getBracketsBounds();
    let minX = bb.x;
    let minY = bb.y;
    let maxX = bb.x + bb.width;
    let maxY = bb.y + bb.height;

    if (this.bracketType === 'curly') {
      const braceCw = Math.min(14, this.paddingX * 0.65, bb.height / 3.4);
      const pad = braceCw * 0.25 + this.bracketWidth * 0.5;
      minX -= pad;
      maxX += pad;
    }

    if (Array.isArray(this.rowLabels) && this.rowLabels.length > 0) {
      let maxLabelLen = 1;
      for (const l of this.rowLabels) {
        if (l != null && l.length > maxLabelLen) maxLabelLen = l.length;
      }
      const labelW = Math.ceil(maxLabelLen * this.labelFontSize * 0.64) + this.labelGap;
      minX = Math.min(minX, bb.x - labelW);
    }

    if (Array.isArray(this.colLabels) && this.colLabels.length > 0) {
      minY -= this.labelFontSize + this.labelGap;
      const startX = -innerW * 0.5 + cw * 0.5;
      for (let c = 0; c < numCols; c++) {
        const lbl = this.colLabels[c];
        if (lbl == null) continue;
        const cx = startX + c * (cw + this.hGap) + (this.augmentedCol != null && c >= this.augmentedCol ? augGap : 0);
        const halfW = Math.ceil(String(lbl).length * this.labelFontSize * 0.64) * 0.5;
        if (cx - halfW < minX) minX = cx - halfW;
        if (cx + halfW > maxX) maxX = cx + halfW;
      }
    }

    // Union each row's actual shifted bounds (getRowBounds(r) incorporates rowXOffsets[r] / rowYOffsets[r])
    for (let r = 0; r < numRows; r++) {
      const ox = this.rowXOffsets?.[r] ?? 0;
      const oy = this.rowYOffsets?.[r] ?? 0;
      if ((Number.isFinite(ox) && ox !== 0) || (Number.isFinite(oy) && oy !== 0)) {
        const rb = this.getRowBounds(r);
        if (Number.isFinite(rb.x) && Number.isFinite(rb.width)) {
          if (rb.x < minX) minX = rb.x;
          if (rb.x + rb.width > maxX) maxX = rb.x + rb.width;
        }
        if (Number.isFinite(rb.y) && Number.isFinite(rb.height)) {
          if (rb.y < minY) minY = rb.y;
          if (rb.y + rb.height > maxY) maxY = rb.y + rb.height;
        }
      }
    }

    return {
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }

  getCellCenter(r, c) {
    const { numRows, numCols, cw, ch, augGap, innerW, innerH } = this._getLayoutMetrics();
    if (!Number.isInteger(r) || r < 0 || r >= numRows) {
      throw new RangeError(`MatrixNode.getCellCenter row index out of bounds: ${r} (rows=${numRows})`);
    }
    if (!Number.isInteger(c) || c < 0 || c >= numCols) {
      throw new RangeError(`MatrixNode.getCellCenter col index out of bounds: ${c} (cols=${numCols})`);
    }
    const startX = -innerW * 0.5 + cw * 0.5;
    const startY = -innerH * 0.5 + ch * 0.5;
    const ox = this.rowXOffsets?.[r] ?? 0;
    const oy = this.rowYOffsets?.[r] ?? 0;
    const cx = startX + c * (cw + this.hGap) + (this.augmentedCol != null && c >= this.augmentedCol ? augGap : 0) + ox;
    const cy = startY + r * (ch + this.vGap) + oy;
    return { x: normZero(cx), y: normZero(cy) };
  }

  getCellWorldCenter(r, c) {
    const local = this.getCellCenter(r, c);
    return transformPoint(this.getWorldMatrix(), local.x, local.y);
  }

  getEntries() {
    const entries = [];
    for (let r = 0; r < this.rows.length; r++) {
      for (let c = 0; c < this.rows[r].length; c++) {
        const pt = this.getCellCenter(r, c);
        entries.push({ row: r, col: c, value: this.rows[r][c], x: pt.x, y: pt.y });
      }
    }
    return entries;
  }

  getRows() {
    return this.rows.map((row, r) => row.map((value, c) => {
      const pt = this.getCellCenter(r, c);
      return { row: r, col: c, value, x: pt.x, y: pt.y };
    }));
  }

  getColumns() {
    const cols = [];
    const numCols = this.rows[0].length;
    for (let c = 0; c < numCols; c++) {
      const col = [];
      for (let r = 0; r < this.rows.length; r++) {
        const pt = this.getCellCenter(r, c);
        col.push({ row: r, col: c, value: this.rows[r][c], x: pt.x, y: pt.y });
      }
      cols.push(col);
    }
    return cols;
  }

  getRowBounds(r) {
    const { numRows, numCols, cw, ch } = this._getLayoutMetrics();
    if (!Number.isInteger(r) || r < 0 || r >= numRows) {
      throw new RangeError(`MatrixNode.getRowBounds row out of bounds: ${r}`);
    }
    const left = this.getCellCenter(r, 0);
    const right = this.getCellCenter(r, numCols - 1);
    const padX = 6;
    const padY = 2;
    return {
      x: left.x - cw * 0.5 - padX,
      y: left.y - ch * 0.5 - padY,
      width: (right.x - left.x) + cw + padX * 2,
      height: ch + padY * 2,
    };
  }

  getColumnBounds(c) {
    const { numRows, numCols, cw, ch, augGap, innerW, innerH } = this._getLayoutMetrics();
    if (!Number.isInteger(c) || c < 0 || c >= numCols) {
      throw new RangeError(`MatrixNode.getColumnBounds col out of bounds: ${c}`);
    }
    const startX = -innerW * 0.5 + cw * 0.5;
    const startY = -innerH * 0.5 + ch * 0.5;
    const cx = startX + c * (cw + this.hGap) + (this.augmentedCol != null && c >= this.augmentedCol ? augGap : 0);
    const topY = startY;
    const bottomY = startY + (numRows - 1) * (ch + this.vGap);
    const padX = 4;
    const padY = 4;
    return {
      x: normZero(cx - cw * 0.5 - padX),
      y: normZero(topY - ch * 0.5 - padY),
      width: normZero(cw + padX * 2),
      height: normZero((bottomY - topY) + ch + padY * 2),
    };
  }

  getDeterminant() {
    return matrixDeterminant(this.rows);
  }

  cloneEntries() {
    return this.rows.map((row) => [...row]);
  }

  _drawBrackets(ctx, bb) {
    if (this.bracketType === 'none') return;
    const x0 = bb.x;
    const x1 = bb.x + bb.width;
    const y0 = bb.y;
    const y1 = bb.y + bb.height;
    const arm = Math.min(14, this.paddingX * 0.65);

    ctx.strokeStyle = this.bracketColor;
    ctx.lineWidth = this.bracketWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (this.bracketType === 'square') {
      ctx.beginPath();
      ctx.moveTo(x0 + arm, y0);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x0, y1);
      ctx.lineTo(x0 + arm, y1);
      ctx.moveTo(x1 - arm, y0);
      ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1 - arm, y1);
      ctx.stroke();
    } else if (this.bracketType === 'round') {
      const curveW = Math.min(18, Math.max(10, bb.height * 0.09));
      ctx.beginPath();
      ctx.moveTo(x0 + curveW, y0);
      ctx.quadraticCurveTo(x0 - curveW * 0.25, (y0 + y1) * 0.5, x0 + curveW, y1);
      ctx.moveTo(x1 - curveW, y0);
      ctx.quadraticCurveTo(x1 + curveW * 0.25, (y0 + y1) * 0.5, x1 - curveW, y1);
      ctx.stroke();
    } else if (this.bracketType === 'pipes') {
      ctx.beginPath();
      ctx.moveTo(x0 + 4, y0);
      ctx.lineTo(x0 + 4, y1);
      ctx.moveTo(x1 - 4, y0);
      ctx.lineTo(x1 - 4, y1);
      ctx.stroke();
    } else if (this.bracketType === 'double-pipes') {
      const gap = 5;
      ctx.beginPath();
      ctx.moveTo(x0 + 2, y0);
      ctx.lineTo(x0 + 2, y1);
      ctx.moveTo(x0 + 2 + gap, y0);
      ctx.lineTo(x0 + 2 + gap, y1);
      ctx.moveTo(x1 - 2, y0);
      ctx.lineTo(x1 - 2, y1);
      ctx.moveTo(x1 - 2 - gap, y0);
      ctx.lineTo(x1 - 2 - gap, y1);
      ctx.stroke();
    } else if (this.bracketType === 'curly') {
      const midY = (y0 + y1) * 0.5;
      const cw = Math.min(14, this.paddingX * 0.65, (y1 - y0) / 3.4);
      // Left curly brace
      ctx.beginPath();
      ctx.moveTo(x0 + cw, y0);
      ctx.quadraticCurveTo(x0 + cw * 0.3, y0, x0 + cw * 0.3, y0 + cw);
      ctx.lineTo(x0 + cw * 0.3, midY - cw * 0.6);
      ctx.quadraticCurveTo(x0 + cw * 0.3, midY, x0 - cw * 0.25, midY);
      ctx.quadraticCurveTo(x0 + cw * 0.3, midY, x0 + cw * 0.3, midY + cw * 0.6);
      ctx.lineTo(x0 + cw * 0.3, y1 - cw);
      ctx.quadraticCurveTo(x0 + cw * 0.3, y1, x0 + cw, y1);
      // Right curly brace
      ctx.moveTo(x1 - cw, y0);
      ctx.quadraticCurveTo(x1 - cw * 0.3, y0, x1 - cw * 0.3, y0 + cw);
      ctx.lineTo(x1 - cw * 0.3, midY - cw * 0.6);
      ctx.quadraticCurveTo(x1 - cw * 0.3, midY, x1 + cw * 0.25, midY);
      ctx.quadraticCurveTo(x1 - cw * 0.3, midY, x1 - cw * 0.3, midY + cw * 0.6);
      ctx.lineTo(x1 - cw * 0.3, y1 - cw);
      ctx.quadraticCurveTo(x1 - cw * 0.3, y1, x1 - cw, y1);
      ctx.stroke();
    }
  }

  draw(ctx) {
    const metrics = this._getLayoutMetrics();
    const { numRows, numCols, cw, ch, augGap } = metrics;
    const bb = this.getBracketsBounds();
    const baseAlpha = ctx.globalAlpha ?? 1;

    ctx.save();

    const isMovingRow = (r) => (
      Math.abs(this.rowYOffsets?.[r] ?? 0) > 0.5 || Math.abs(this.rowXOffsets?.[r] ?? 0) > 0.5
    );
    const drawRowHighlight = (h, withBgBackdrop = false) => {
      if (!h || !Number.isInteger(h.row) || h.row < 0 || h.row >= numRows) return;
      const rb = this.getRowBounds(h.row);
      const col = h.color ?? PALETTE.accentAmber;
      const fillOp = h.fillOpacity ?? 0.2;
      if (withBgBackdrop) {
        drawRoundedRectPath(ctx, rb.x, rb.y, rb.width, rb.height, 6);
        ctx.globalAlpha = baseAlpha * 0.92;
        ctx.fillStyle = PALETTE.bg;
        ctx.fill();
      }
      drawRoundedRectPath(ctx, rb.x, rb.y, rb.width, rb.height, 6);
      if (fillOp > 0) {
        ctx.globalAlpha = baseAlpha * clamp(fillOp, 0, 1);
        ctx.fillStyle = col;
        ctx.fill();
      }
      ctx.globalAlpha = baseAlpha * 0.85;
      ctx.strokeStyle = h.stroke ?? col;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    // 1. Stationary row highlights
    if (Array.isArray(this.rowHighlights)) {
      for (const h of this.rowHighlights) {
        if (!h || !Number.isInteger(h.row) || isMovingRow(h.row)) continue;
        drawRowHighlight(h, false);
      }
    }

    // 2. Column highlights
    if (Array.isArray(this.colHighlights)) {
      for (const h of this.colHighlights) {
        if (!h || !Number.isInteger(h.col) || h.col < 0 || h.col >= numCols) continue;
        const cb = this.getColumnBounds(h.col);
        const col = h.color ?? PALETTE.accentSlate;
        const fillOp = h.fillOpacity ?? 0.2;
        drawRoundedRectPath(ctx, cb.x, cb.y, cb.width, cb.height, 6);
        if (fillOp > 0) {
          ctx.globalAlpha = baseAlpha * clamp(fillOp, 0, 1);
          ctx.fillStyle = col;
          ctx.fill();
        }
        ctx.globalAlpha = baseAlpha * 0.85;
        ctx.strokeStyle = h.stroke ?? col;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // 3. Cell highlights (supports Array, Map, or plain object map)
    const cellList = Array.isArray(this.cellHighlights)
      ? this.cellHighlights
      : normalizeCellHighlights(this.cellHighlights);
    for (const h of cellList) {
      if (
        !h
        || !Number.isInteger(h.row) || h.row < 0 || h.row >= numRows
        || !Number.isInteger(h.col) || h.col < 0 || h.col >= numCols
      ) {
        continue;
      }
      const pt = this.getCellCenter(h.row, h.col);
      const col = h.color ?? PALETTE.accentAmber;
      const fillOp = h.fillOpacity ?? 0.22;
      drawRoundedRectPath(ctx, pt.x - cw * 0.5 - 3, pt.y - ch * 0.5 - 1, cw + 6, ch + 2, 6);
      if (fillOp > 0) {
        ctx.globalAlpha = baseAlpha * clamp(fillOp, 0, 1);
        ctx.fillStyle = col;
        ctx.fill();
      }
      ctx.globalAlpha = baseAlpha * 0.9;
      ctx.strokeStyle = h.stroke ?? col;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    ctx.globalAlpha = baseAlpha;

    // 4. Brackets
    this._drawBrackets(ctx, bb);

    // 5. Augmented vertical dashed divider
    if (this.augmentedCol != null && this.augmentedCol >= 1 && this.augmentedCol < numCols) {
      const leftC = this.getCellCenter(0, this.augmentedCol - 1);
      const rightC = this.getCellCenter(0, this.augmentedCol);
      const ox0 = this.rowXOffsets?.[0] ?? 0;
      const divX = ((leftC.x - ox0) + cw * 0.5 + (rightC.x - ox0) - cw * 0.5) * 0.5;
      ctx.save();
      ctx.strokeStyle = this.augmentedLineColor;
      ctx.lineWidth = 1.5;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(divX, bb.y + 8);
      ctx.lineTo(divX, bb.y + bb.height - 8);
      ctx.stroke();
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      ctx.restore();
    }

    // 6. Entries (stationary rows first, then moving rows + their highlights on top with crisp bg backdrop)
    this.fontFamily = resolveFontFamily(this.fontFamily, TYPOGRAPHY.mono);
    const drawRowText = (r) => {
      if (typeof ctx.fillText !== 'function') return;
      ctx.font = `500 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.color;
      for (let c = 0; c < numCols; c++) {
        const cellAlpha = this.cellOpacities?.[r]?.[c] ?? 1;
        if (cellAlpha <= 0.001) continue;
        ctx.globalAlpha = baseAlpha * clamp(cellAlpha, 0, 1);
        const pt = this.getCellCenter(r, c);
        const text = this._formatEntry(this.rows[r][c], r, c);
        ctx.fillText(text, pt.x, pt.y);
      }
    };

    for (let r = 0; r < numRows; r++) {
      if (!isMovingRow(r)) drawRowText(r);
    }

    // Draw moving rows' highlight pills (with opaque bg backdrop) and entries cleanly above stationary rows
    for (let r = 0; r < numRows; r++) {
      if (!isMovingRow(r)) continue;
      if (Array.isArray(this.rowHighlights)) {
        for (const h of this.rowHighlights) {
          if (h && h.row === r) drawRowHighlight(h, true);
        }
      }
      drawRowText(r);
    }

    if (typeof ctx.fillText === 'function') {
      // 7. Optional outside row & column labels
      ctx.globalAlpha = baseAlpha;
      ctx.font = `500 ${this.labelFontSize}px ${this.fontFamily}`;
      ctx.fillStyle = this.labelColor;

      if (Array.isArray(this.rowLabels)) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const startY = -metrics.innerH * 0.5 + ch * 0.5;
        for (let r = 0; r < numRows; r++) {
          if (this.rowLabels[r] == null) continue;
          const slotY = startY + r * (ch + this.vGap);
          ctx.fillText(this.rowLabels[r], bb.x - this.labelGap * 0.7, slotY);
        }
      }

      if (Array.isArray(this.colLabels)) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        for (let c = 0; c < numCols; c++) {
          if (this.colLabels[c] == null) continue;
          const startX = -metrics.innerW * 0.5 + cw * 0.5;
          const cx = startX + c * (cw + this.hGap) + (this.augmentedCol != null && c >= this.augmentedCol ? augGap : 0);
          ctx.fillText(this.colLabels[c], cx, bb.y - this.labelGap * 0.55);
        }
      }
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new MatrixNode({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
      rows: deepClone(this.rows),
      bracketType: this.bracketType,
      augmentedCol: this.augmentedCol,
      cellWidth: this.cellWidth,
      cellHeight: this.cellHeight,
      hGap: this.hGap,
      vGap: this.vGap,
      paddingX: this.paddingX,
      paddingY: this.paddingY,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      bracketColor: this.bracketColor,
      bracketWidth: this.bracketWidth,
      augmentedLineColor: this.augmentedLineColor,
      precision: this.precision,
      formatter: this.formatter,
      rowLabels: this.rowLabels ? [...this.rowLabels] : null,
      colLabels: this.colLabels ? [...this.colLabels] : null,
      labelColor: this.labelColor,
      labelFontSize: this.labelFontSize,
      labelGap: this.labelGap,
      cellHighlights: deepClone(this.cellHighlights),
      rowHighlights: deepClone(this.rowHighlights),
      colHighlights: deepClone(this.colHighlights),
      rowYOffsets: [...this.rowYOffsets],
      rowXOffsets: [...this.rowXOffsets],
      cellOpacities: this.cellOpacities ? deepClone(this.cellOpacities) : null,
    });
    cloned._minAutoCellWidth = this._minAutoCellWidth;
    return this._finalizeCopy(cloned, safeOpts);
  }
}

function assertTimeline(timeline, fnName) {
  if (!timeline || typeof timeline.action !== 'function') {
    throw new TypeError(`${fnName} requires a valid Timeline instance`);
  }
}

/**
 * Seek-invariant cell-by-cell matrix multiplication sweep `matOut = matA * matB`.
 * Highlights row `i` of `matA` (amber), col `j` of `matB` (slate), and reveals `matOut[i][j]`.
 */
export function animateMatrixDotProduct(timeline, matA, matB, matOut, opts = {}) {
  assertTimeline(timeline, 'animateMatrixDotProduct');
  if (!(matA instanceof MatrixNode) || !(matB instanceof MatrixNode) || !(matOut instanceof MatrixNode)) {
    throw new TypeError('animateMatrixDotProduct requires MatrixNode instances for matA, matB, matOut');
  }
  const expected = matrixMultiply(matA.rows, matB.rows);
  const m = expected.length;
  const n = expected[0].length;
  if (matOut.rowCount !== m || matOut.colCount !== n) {
    throw new RangeError(
      `animateMatrixDotProduct matOut dimensions (${matOut.rowCount}x${matOut.colCount}) must match product (${m}x${n})`,
    );
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const totalCells = m * n;
  const duration = safeOpts.duration ?? Math.max(1.2, totalCells * 0.35);
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`animateMatrixDotProduct duration must be finite > 0, got ${duration}`);
  }
  const start = safeOpts.at !== undefined ? safeOpts.at : timeline.cursor;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
    throw new RangeError(`animateMatrixDotProduct at must be finite >= 0, got ${start}`);
  }
  const rowColor = safeOpts.rowColor ?? PALETTE.accentAmber;
  const colColor = safeOpts.colColor ?? PALETTE.accentSlate;
  const outColor = safeOpts.outColor ?? PALETTE.accentAmber;
  const hideOutputBefore = safeOpts.hideOutputBefore !== false;
  const keepHighlights = Boolean(safeOpts.keepHighlights ?? false);
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;
  const sfxCue = safeOpts.sfx !== undefined ? safeOpts.sfx : 'tick';

  const hasEarlierDotOp = Array.isArray(timeline.actions) && timeline.actions.some(
    (op) => op && op.target === matOut && op.meta?.isMatrixDotProduct && op.start <= start,
  );
  if (hideOutputBefore && !hasEarlierDotOp) {
    const zeroOpacities = Array.from({ length: m }, () => new Array(n).fill(0));
    matOut.cellOpacities = zeroOpacities.map((r) => [...r]);
    if (start > 0 && typeof timeline.set === 'function') {
      timeline.set(matOut, { cellOpacities: zeroOpacities }, {
        at: 0,
        label: `${safeOpts.label ?? `matrix_dot_${matOut.id}`}_hide`,
      });
    }
  }

  // Stabilize auto cellWidth across initial & final product entries so brackets never jump mid-sweep
  if (matOut.cellWidth === null) {
    let maxChars = 2;
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        const s0 = matOut._formatEntry(matOut.rows[i][j], i, j);
        const s1 = matOut._formatEntry(expected[i][j], i, j);
        if (s0.length > maxChars) maxChars = s0.length;
        if (s1.length > maxChars) maxChars = s1.length;
      }
    }
    const stableW = Math.max(40, Math.ceil(maxChars * matOut.fontSize * 0.64 + 14));
    matOut._minAutoCellWidth = Math.max(matOut._minAutoCellWidth || 0, stableW);
  }

  if (typeof timeline.registerTarget === 'function') {
    timeline.registerTarget(matA);
    timeline.registerTarget(matB);
    timeline.registerTarget(matOut);
  }

  if (sfxCue && typeof timeline.sfx === 'function') {
    for (let k = 0; k < totalCells; k++) {
      const cellTime = start + (k / totalCells) * duration;
      timeline.sfx(sfxCue, cellTime, { target: matOut });
    }
  }

  timeline.action(
    (p, tEff) => {
      const u = clamp(p, 0, 1);
      const completed = tEff !== undefined ? tEff >= start + duration - 1e-9 : u >= 1 - 1e-9;
      const opacities = Array.from({ length: m }, () => new Array(n).fill(hideOutputBefore ? 0 : 1));

      if (completed) {
        for (let i = 0; i < m; i++) {
          for (let j = 0; j < n; j++) {
            matOut.rows[i][j] = expected[i][j];
            opacities[i][j] = 1;
          }
        }
        matOut.cellOpacities = opacities;
        if (!keepHighlights) {
          matA.rowHighlights = [];
          matB.colHighlights = [];
          matOut.cellHighlights = [];
        } else {
          matA.rowHighlights = [{ row: m - 1, color: rowColor, fillOpacity: 0.22 }];
          matB.colHighlights = [{ col: n - 1, color: colColor, fillOpacity: 0.22 }];
          matOut.cellHighlights = [{ row: m - 1, col: n - 1, color: outColor, fillOpacity: 0.25 }];
        }
        return;
      }

      const scaled = u * totalCells;
      const activeIdx = Math.min(totalCells - 1, Math.floor(scaled));
      const localP = scaled - activeIdx;
      const activeRow = Math.floor(activeIdx / n);
      const activeCol = activeIdx % n;

      for (let k = 0; k < activeIdx; k++) {
        const pi = Math.floor(k / n);
        const pj = k % n;
        matOut.rows[pi][pj] = expected[pi][pj];
        opacities[pi][pj] = 1;
      }

      if (u > 1e-9) {
        matOut.rows[activeRow][activeCol] = expected[activeRow][activeCol];
      }
      opacities[activeRow][activeCol] = hideOutputBefore ? clamp(localP * 1.6, 0, 1) : 1;
      matOut.cellOpacities = opacities;

      matA.rowHighlights = [{ row: activeRow, color: rowColor, fillOpacity: 0.22 }];
      matB.colHighlights = [{ col: activeCol, color: colColor, fillOpacity: 0.22 }];
      matOut.cellHighlights = [{ row: activeRow, col: activeCol, color: outColor, fillOpacity: 0.25 }];
    },
    {
      target: matOut,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: shouldAdvance,
      meta: { targets: [matA, matB, matOut], isMatrixDotProduct: true },
      label: safeOpts.label ?? `matrix_dot_${matOut.id}`,
    },
  );

  return timeline;
}

/**
 * Full matrix multiplication animation orchestrator wrapping `animateMatrixDotProduct`.
 */
export function animateMatrixMultiply(timeline, matA, matB, matOut, opts = {}) {
  return animateMatrixDotProduct(timeline, matA, matB, matOut, {
    label: opts?.label ?? `matrix_mul_${matOut?.id ?? 'out'}`,
    ...opts,
  });
}

/**
 * Seek-invariant elementary row operation animation (`swap`, `scale`, `add`).
 * Safe to chain sequentially across all steps of `computeRrefSteps(A)` on the same `MatrixNode`.
 */
export function animateRowOperation(timeline, matrixNode, op, opts = {}) {
  assertTimeline(timeline, 'animateRowOperation');
  if (!(matrixNode instanceof MatrixNode)) {
    throw new TypeError(`animateRowOperation requires a MatrixNode instance, got ${matrixNode?.type ?? typeof matrixNode}`);
  }
  if (!op || typeof op !== 'object') {
    throw new TypeError('animateRowOperation requires an op object { type: "swap" | "scale" | "add", ... }');
  }

  const numRows = matrixNode.rowCount;
  const numCols = matrixNode.colCount;
  const opType = op.type;

  if (opType === 'swap') {
    if (!Number.isInteger(op.r1) || op.r1 < 0 || op.r1 >= numRows) {
      throw new RangeError(`animateRowOperation swap r1 out of bounds: ${op.r1} (rows=${numRows})`);
    }
    if (!Number.isInteger(op.r2) || op.r2 < 0 || op.r2 >= numRows) {
      throw new RangeError(`animateRowOperation swap r2 out of bounds: ${op.r2} (rows=${numRows})`);
    }
  } else if (opType === 'scale') {
    if (!Number.isInteger(op.row) || op.row < 0 || op.row >= numRows) {
      throw new RangeError(`animateRowOperation scale row out of bounds: ${op.row} (rows=${numRows})`);
    }
    if (typeof op.factor !== 'number' || !Number.isFinite(op.factor)) {
      throw new RangeError(`animateRowOperation scale factor must be finite, got ${op.factor}`);
    }
  } else if (opType === 'add') {
    if (!Number.isInteger(op.srcRow) || op.srcRow < 0 || op.srcRow >= numRows) {
      throw new RangeError(`animateRowOperation add srcRow out of bounds: ${op.srcRow} (rows=${numRows})`);
    }
    if (!Number.isInteger(op.dstRow) || op.dstRow < 0 || op.dstRow >= numRows) {
      throw new RangeError(`animateRowOperation add dstRow out of bounds: ${op.dstRow} (rows=${numRows})`);
    }
    if (op.srcRow === op.dstRow) {
      throw new RangeError(`animateRowOperation add requires srcRow !== dstRow, got both ${op.srcRow}`);
    }
    if (typeof op.factor !== 'number' || !Number.isFinite(op.factor)) {
      throw new RangeError(`animateRowOperation add factor must be finite, got ${op.factor}`);
    }
  } else {
    throw new RangeError(`animateRowOperation unknown op.type "${opType}". Expected 'swap', 'scale', or 'add'`);
  }

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const duration = safeOpts.duration ?? 0.75;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`animateRowOperation duration must be finite > 0, got ${duration}`);
  }
  const start = safeOpts.at !== undefined ? safeOpts.at : timeline.cursor;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
    throw new RangeError(`animateRowOperation at must be finite >= 0, got ${start}`);
  }
  const ease = safeOpts.ease ?? 'power2.inOut';
  const primaryColor = safeOpts.color ?? PALETTE.accentAmber;
  const secondaryColor = safeOpts.secondaryColor ?? PALETTE.accentSlate;
  const arcOffset = safeOpts.arcOffset ?? 22;
  const keepHighlight = Boolean(safeOpts.keepHighlight ?? false);
  const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;
  const sfx = safeOpts.sfx !== undefined ? safeOpts.sfx : (opType === 'swap' ? 'whoosh' : 'click');

  if (typeof timeline.registerTarget === 'function') {
    timeline.registerTarget(matrixNode);
  }

  // Stabilize auto cellWidth across numeric scale/add interpolation so brackets never jump mid-tween
  if (matrixNode.cellWidth === null && (opType === 'scale' || opType === 'add')) {
    let maxChars = 2;
    const fracLen = matrixNode.precision > 0 ? 1 + matrixNode.precision : 0;
    const scanMatrix = (mat) => {
      if (!Array.isArray(mat)) return;
      for (let r = 0; r < mat.length; r++) {
        if (!Array.isArray(mat[r])) continue;
        for (let c = 0; c < mat[r].length; c++) {
          const v = mat[r][c];
          const s = matrixNode._formatEntry(v, r, c);
          if (s.length > maxChars) maxChars = s.length;
          if (typeof v === 'number' && Number.isFinite(v)) {
            const peak = opType === 'scale'
              ? Math.max(Math.abs(v), Math.abs(v * op.factor))
              : Math.max(Math.abs(v), Math.abs(v) * (1 + Math.abs(op.factor)));
            const intDigits = Math.max(1, Math.floor(Math.log10(Math.max(1, peak))) + 1);
            const signChar = (v < 0 || op.factor < 0) ? 1 : 0;
            const est = signChar + intDigits + fracLen;
            if (est > maxChars) maxChars = est;
          }
        }
      }
    };
    scanMatrix(matrixNode.rows);
    scanMatrix(op.before);
    scanMatrix(op.after);
    const stableW = Math.max(40, Math.ceil(maxChars * matrixNode.fontSize * 0.64 + 14));
    matrixNode._minAutoCellWidth = Math.max(matrixNode._minAutoCellWidth || 0, stableW);
  }

  const snapZero = (v) => (Math.abs(v) < 1e-11 ? 0 : normZero(v));

  timeline.action(
    (p, tEff) => {
      const rawP = tEff !== undefined ? clamp((tEff - start) / duration, 0, 1) : clamp(p, 0, 1);
      const completed = tEff !== undefined ? tEff >= start + duration - 1e-9 : p >= 1 - 1e-9;

      if (opType === 'swap') {
        const { r1, r2 } = op;
        if (completed) {
          if (r1 !== r2) {
            const tmp = matrixNode.rows[r1];
            matrixNode.rows[r1] = matrixNode.rows[r2];
            matrixNode.rows[r2] = tmp;
          }
          matrixNode.rowYOffsets = new Array(numRows).fill(0);
          matrixNode.rowXOffsets = new Array(numRows).fill(0);
          matrixNode.rowHighlights = keepHighlight
            ? [
                { row: r1, color: primaryColor, fillOpacity: 0.2 },
                { row: r2, color: secondaryColor, fillOpacity: 0.2 },
              ]
            : [];
        } else {
          const dy = (r2 - r1) * (matrixNode.cellHeight + matrixNode.vGap);
          const arcX = arcOffset * Math.sin(rawP * Math.PI);
          const yOff = new Array(numRows).fill(0);
          const xOff = new Array(numRows).fill(0);
          yOff[r1] = dy * p;
          yOff[r2] = -dy * p;
          xOff[r1] = arcX;
          xOff[r2] = -arcX;
          matrixNode.rowYOffsets = yOff;
          matrixNode.rowXOffsets = xOff;
          matrixNode.rowHighlights = [
            { row: r1, color: primaryColor, fillOpacity: 0.22 },
            { row: r2, color: secondaryColor, fillOpacity: 0.22 },
          ];
        }
        return;
      }

      if (opType === 'scale') {
        const { row, factor } = op;
        const frac = completed ? 1 : p;
        for (let c = 0; c < numCols; c++) {
          const val = matrixNode.rows[row][c];
          if (typeof val === 'number') {
            matrixNode.rows[row][c] = snapZero(lerp(val, val * factor, frac));
          }
        }
        matrixNode.rowYOffsets = new Array(numRows).fill(0);
        matrixNode.rowXOffsets = new Array(numRows).fill(0);
        matrixNode.rowHighlights = (completed && !keepHighlight)
          ? []
          : [{ row, color: primaryColor, fillOpacity: 0.22 }];
        return;
      }

      // opType === 'add'
      const { srcRow, dstRow, factor } = op;
      const frac = completed ? 1 : p;
      for (let c = 0; c < numCols; c++) {
        const sVal = matrixNode.rows[srcRow][c];
        const dVal = matrixNode.rows[dstRow][c];
        if (typeof sVal === 'number' && typeof dVal === 'number') {
          matrixNode.rows[dstRow][c] = snapZero(dVal + frac * factor * sVal);
        }
      }
      matrixNode.rowYOffsets = new Array(numRows).fill(0);
      matrixNode.rowXOffsets = new Array(numRows).fill(0);
      matrixNode.rowHighlights = (completed && !keepHighlight)
        ? []
        : [
            { row: srcRow, color: secondaryColor, fillOpacity: 0.18 },
            { row: dstRow, color: primaryColor, fillOpacity: 0.24 },
          ];
    },
    {
      target: matrixNode,
      at: start,
      duration,
      ease,
      persist: true,
      advance: shouldAdvance,
      sfx: sfx || undefined,
      label: safeOpts.label ?? `row_${opType}_${matrixNode.id}`,
    },
  );

  return timeline;
}
