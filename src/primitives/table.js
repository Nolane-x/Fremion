/**
 * Median-Lab 1px Obsidian Rule Grid Table Primitive
 * - 100% .normalize('NFC') headers & cells
 * - vi-VN locale uppercase header tracking (TYPOGRAPHY.sans/mono)
 * - Cell highlight hooks (#EAB308 accent border + optional fill)
 * - Pure deterministic row stagger support via revealProgress / rowOpacities
 * - Handles empty rows / empty headers cleanly
 */

import { Node, Group, deepClone } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { TextNode, normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';
import { MathExpr } from './math-expr.js';

const VALID_COL_ALIGNS = new Set(['left', 'center', 'right']);

function validateColAligns(colAligns, caller) {
  if (colAligns === undefined || colAligns === null) return null;
  if (!Array.isArray(colAligns)) {
    throw new TypeError(`${caller} colAligns must be an array of 'left' | 'center' | 'right'`);
  }
  return colAligns.map((a, idx) => {
    if (typeof a !== 'string' || !VALID_COL_ALIGNS.has(a)) {
      throw new RangeError(`${caller} colAligns[${idx}] must be 'left', 'center', or 'right', got "${a}"`);
    }
    return a;
  });
}

function normZero(v) {
  return v === 0 ? 0 : v;
}

const ZERO_WIDTH_RE = /^[\u200B-\u200D\uFEFF]+$/;

function estimateTextWidth(str, fontSize, fontFamily, fontWeight = 400, trackingPx = 0) {
  const gs = segmentGraphemes(str);
  if (gs.length === 0) return 0;
  const isMono = /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;

  let width = 0;
  let visible = 0;
  for (const g of gs) {
    if (ZERO_WIDTH_RE.test(g)) continue;
    if (isMono) {
      width += fontSize * 0.6 * weightScale;
    } else {
      const base = g.normalize('NFD')[0] || g[0];
      let factor = 0.54;
      if (g === ' ') factor = 0.28;
      else if ("ilIjtfr.,;:'\"!|()[]".includes(base)) factor = 0.31;
      else if ('mwMW@#%&QOGĐ'.includes(base)) factor = 0.82;
      else if ((base >= 'A' && base <= 'Z') || 'ĐĂÂÊÔƠƯ'.includes(base)) factor = 0.64;
      else if (base >= '0' && base <= '9') factor = 0.56;
      width += fontSize * factor * weightScale;
    }
    if (visible > 0) width += trackingPx;
    visible++;
  }
  return Math.max(0, width);
}

function defaultHighlightFill(color) {
  if (typeof color === 'string') {
    const s = color.trim();
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      let r;
      let g;
      let b;
      if (hex.length === 3) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
      } else if (hex.length === 6) {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
      }
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, 0.12)`;
      }
    }
  }
  return 'rgba(234, 179, 8, 0.12)';
}

function normalizeHighlightMap(raw, defaultColor = PALETTE.accentAmber) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = Number(item.row);
      const c = Number(item.col);
      if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
      const col = item.color ?? item.borderColor ?? defaultColor;
      out[`${r},${c}`] = {
        color: col,
        fill: item.fill ?? defaultHighlightFill(col),
        strokeWidth: item.strokeWidth ?? 1.5,
      };
    }
    return out;
  }
  if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') {
        out[k] = { color: v, fill: defaultHighlightFill(v), strokeWidth: 1.5 };
      } else if (v && typeof v === 'object') {
        const col = v.color ?? v.borderColor ?? defaultColor;
        out[k] = {
          color: col,
          fill: v.fill ?? defaultHighlightFill(col),
          strokeWidth: v.strokeWidth ?? 1.5,
        };
      }
    }
  }
  return out;
}

export class Table extends Node {
  constructor(opts = {}) {
    super({ idPrefix: 'table', ...opts });

    this.headers = Array.isArray(opts.headers)
      ? opts.headers.map((h) => normalizeNfc(h))
      : [];
    this.rows = Array.isArray(opts.rows)
      ? opts.rows.map((row) => (Array.isArray(row) ? row.map((cell) => normalizeNfc(cell)) : []))
      : [];

    this.colWidths = Array.isArray(opts.colWidths) ? opts.colWidths.slice() : null;
    this.minColWidth = Math.max(20, Number(opts.minColWidth ?? 90) || 90);
    this.rowHeight = Math.max(16, Number(opts.rowHeight ?? 44) || 44);
    this.headerHeight = Math.max(16, Number(opts.headerHeight ?? 48) || 48);
    this.cellPaddingX = Math.max(4, Number(opts.cellPaddingX ?? 20) || 20);
    this.cellPaddingY = Math.max(2, Number(opts.cellPaddingY ?? 10) || 10);

    this.fontSize = Math.max(8, Number(opts.fontSize ?? 22) || 22);
    this.headerFontSize = Math.max(8, Number(opts.headerFontSize ?? 18) || 18);
    this.cellFontFamily = resolveFontFamily(opts.cellFontFamily ?? opts.fontFamily ?? 'sans');
    this.headerFontFamily = resolveFontFamily(opts.headerFontFamily ?? opts.fontFamily ?? 'sans');
    this.headerWeight = opts.headerWeight ?? 600;
    this.cellWeight = opts.cellWeight ?? 400;
    this.headerUppercase = opts.headerUppercase ?? true;
    this.headerTracking = Number.isFinite(Number(opts.headerTracking)) ? Number(opts.headerTracking) : 0.16;

    this.color = opts.color ?? opts.textColor ?? PALETTE.ink;
    this.headerColor = opts.headerColor ?? PALETTE.inkPure;
    this.ruleColor = opts.ruleColor ?? opts.borderColor ?? PALETTE.inkFaint;
    this.headerRuleColor = opts.headerRuleColor ?? PALETTE.inkDim;
    this.ruleWidth = Math.max(0.5, Number(opts.ruleWidth ?? 1) || 1);
    this.bgColor = opts.bgColor ?? opts.fill ?? null;
    this.headerBgColor = opts.headerBgColor ?? 'rgba(255, 255, 255, 0.03)';
    this.align = opts.align ?? 'left';
    this.colAligns = validateColAligns(opts.colAligns, 'Table');
    this.includeOuterLines = Boolean(opts.includeOuterLines ?? false);
    this.includeVerticalLines = Boolean(opts.includeVerticalLines ?? false);

    this.highlightCells = normalizeHighlightMap(opts.highlightCells ?? opts.highlights);
    this.revealProgress = Number.isFinite(Number(opts.revealProgress ?? opts.rowReveal))
      ? clamp(Number(opts.revealProgress ?? opts.rowReveal), 0, 1)
      : 1;
    this.rowStagger = Number.isFinite(Number(opts.rowStagger)) ? Math.max(0, Number(opts.rowStagger)) : 0.12;
    this.rowOpacities = Array.isArray(opts.rowOpacities) ? opts.rowOpacities.slice() : null;

    this._measureCtx = opts.measureCtx ?? null;
    this._lazyMeasureCtx = null;
  }

  _resolveColAlign(col) {
    if (Array.isArray(this.colAligns) && this.colAligns[col] !== undefined) {
      return this.colAligns[col];
    }
    return Array.isArray(this.align) ? (this.align[col] ?? 'left') : this.align;
  }

  highlightCell(row, col, spec = {}) {
    if (!Number.isInteger(row) || !Number.isInteger(col)) return this;
    const norm = typeof spec === 'string'
      ? { color: spec, fill: defaultHighlightFill(spec), strokeWidth: 1.5 }
      : {
        color: spec?.color ?? spec?.borderColor ?? PALETTE.accentAmber,
        fill: spec?.fill ?? defaultHighlightFill(spec?.color ?? spec?.borderColor ?? PALETTE.accentAmber),
        strokeWidth: spec?.strokeWidth ?? 1.5,
      };
    this.highlightCells[`${row},${col}`] = norm;
    return this;
  }

  clearHighlight(row, col) {
    if (row === undefined && col === undefined) {
      this.highlightCells = {};
      return this;
    }
    if (!Number.isInteger(row) || !Number.isInteger(col)) {
      throw new RangeError(`Table.clearHighlight requires integer (row, col), got (${row}, ${col})`);
    }
    delete this.highlightCells[`${row},${col}`];
    return this;
  }

  _assertValidRowCol(row, col, layout, caller) {
    if (!Number.isInteger(row) || row < 0 || row >= layout.rows.length) {
      throw new RangeError(`${caller} row out of bounds: ${row} (rows=${layout.rows.length})`);
    }
    if (!Number.isInteger(col) || col < 0 || col >= layout.numCols) {
      throw new RangeError(`${caller} col out of bounds: ${col} (cols=${layout.numCols})`);
    }
  }

  _colOffsetX(computedWidths, col, left) {
    let x = left;
    for (let c = 0; c < col; c++) x += computedWidths[c];
    return x;
  }

  getCell(row, col) {
    const layout = this._computeLayout();
    this._assertValidRowCol(row, col, layout, 'Table.getCell');
    const left = -layout.totalWidth * 0.5;
    const top = -layout.totalHeight * 0.5;
    const x = normZero(this._colOffsetX(layout.computedWidths, col, left));
    const y = normZero(top + (layout.hasHeaders ? this.headerHeight : 0) + row * this.rowHeight);
    const width = normZero(layout.computedWidths[col]);
    const height = normZero(this.rowHeight);
    return {
      row,
      col,
      value: layout.rows[row][col] ?? '',
      x,
      y,
      width,
      height,
      bounds: { x, y, width, height },
      highlight: (spec = {}) => this.highlightCell(row, col, spec),
      clearHighlight: () => this.clearHighlight(row, col),
    };
  }

  getHeaderCell(col) {
    const layout = this._computeLayout();
    if (!layout.hasHeaders) {
      throw new RangeError('Table.getHeaderCell: table has no headers');
    }
    if (!Number.isInteger(col) || col < 0 || col >= layout.numCols) {
      throw new RangeError(`Table.getHeaderCell col out of bounds: ${col} (cols=${layout.numCols})`);
    }
    const left = -layout.totalWidth * 0.5;
    const top = -layout.totalHeight * 0.5;
    const x = normZero(this._colOffsetX(layout.computedWidths, col, left));
    const y = normZero(top);
    const width = normZero(layout.computedWidths[col]);
    const height = normZero(this.headerHeight);
    return {
      row: -1,
      col,
      value: layout.headers[col] ?? '',
      x,
      y,
      width,
      height,
      bounds: { x, y, width, height },
    };
  }

  getRow(row) {
    const layout = this._computeLayout();
    if (!Number.isInteger(row) || row < 0 || row >= layout.rows.length) {
      throw new RangeError(`Table.getRow row out of bounds: ${row} (rows=${layout.rows.length})`);
    }
    const left = normZero(-layout.totalWidth * 0.5);
    const top = -layout.totalHeight * 0.5;
    const y = normZero(top + (layout.hasHeaders ? this.headerHeight : 0) + row * this.rowHeight);
    const cells = [];
    for (let c = 0; c < layout.numCols; c++) {
      cells.push(this.getCell(row, c));
    }
    return {
      row,
      cells,
      bounds: { x: left, y, width: normZero(layout.totalWidth), height: normZero(this.rowHeight) },
      highlight: (spec = {}) => {
        for (let c = 0; c < layout.numCols; c++) this.highlightCell(row, c, spec);
        return this;
      },
      clearHighlight: () => {
        for (let c = 0; c < layout.numCols; c++) this.clearHighlight(row, c);
        return this;
      },
    };
  }

  getCol(col) {
    const layout = this._computeLayout();
    if (!Number.isInteger(col) || col < 0 || col >= layout.numCols) {
      throw new RangeError(`Table.getCol col out of bounds: ${col} (cols=${layout.numCols})`);
    }
    const left = -layout.totalWidth * 0.5;
    const top = normZero(-layout.totalHeight * 0.5);
    const x = normZero(this._colOffsetX(layout.computedWidths, col, left));
    const width = normZero(layout.computedWidths[col]);
    const header = layout.hasHeaders ? this.getHeaderCell(col) : null;
    const cells = [];
    for (let r = 0; r < layout.rows.length; r++) {
      cells.push(this.getCell(r, col));
    }
    return {
      col,
      header,
      cells,
      bounds: { x, y: top, width, height: normZero(layout.totalHeight) },
      highlight: (spec = {}) => {
        for (let r = 0; r < layout.rows.length; r++) this.highlightCell(r, col, spec);
        return this;
      },
      clearHighlight: () => {
        for (let r = 0; r < layout.rows.length; r++) this.clearHighlight(r, col);
        return this;
      },
    };
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const cloned = new Table({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      headers: [...this.headers],
      rows: this.rows.map((r) => [...r]),
      colWidths: this.colWidths ? [...this.colWidths] : null,
      minColWidth: this.minColWidth,
      rowHeight: this.rowHeight,
      headerHeight: this.headerHeight,
      cellPaddingX: this.cellPaddingX,
      cellPaddingY: this.cellPaddingY,
      fontSize: this.fontSize,
      headerFontSize: this.headerFontSize,
      cellFontFamily: this.cellFontFamily,
      headerFontFamily: this.headerFontFamily,
      headerWeight: this.headerWeight,
      cellWeight: this.cellWeight,
      headerUppercase: this.headerUppercase,
      headerTracking: this.headerTracking,
      color: this.color,
      headerColor: this.headerColor,
      ruleColor: this.ruleColor,
      headerRuleColor: this.headerRuleColor,
      ruleWidth: this.ruleWidth,
      bgColor: this.bgColor,
      headerBgColor: this.headerBgColor,
      align: Array.isArray(this.align) ? [...this.align] : this.align,
      colAligns: this.colAligns ? [...this.colAligns] : null,
      includeOuterLines: this.includeOuterLines,
      includeVerticalLines: this.includeVerticalLines,
      highlightCells: deepClone(this.highlightCells),
      revealProgress: this.revealProgress,
      rowStagger: this.rowStagger,
      rowOpacities: this.rowOpacities ? [...this.rowOpacities] : null,
      meta: this.meta ? deepClone(this.meta) : {},
      ...ctorOverrides,
    });
    return this._finalizeCopy(cloned, { deep, copyUpdaters, cloneSignals, id });
  }

  _resolveMeasureCtx(passedCtx) {
    if (passedCtx && typeof passedCtx.measureText === 'function') return passedCtx;
    if (this._measureCtx && typeof this._measureCtx.measureText === 'function') return this._measureCtx;
    if (this._lazyMeasureCtx) return this._lazyMeasureCtx;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') {
        this._lazyMeasureCtx = g;
        return g;
      }
    }
    return null;
  }

  _measureText(str, fontSize, fontFamily, fontWeight, trackingPx, ctx) {
    const nfc = normalizeNfc(str);
    if (!nfc) return 0;
    if (ctx && typeof ctx.measureText === 'function') {
      ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      const m = ctx.measureText(nfc);
      const gs = segmentGraphemes(nfc).filter((g) => !ZERO_WIDTH_RE.test(g));
      const baseW = Number.isFinite(m?.width) ? m.width : 0;
      return Math.max(0, baseW + Math.max(0, gs.length - 1) * trackingPx);
    }
    return estimateTextWidth(nfc, fontSize, fontFamily, fontWeight, trackingPx);
  }

  _computeLayout(passedCtx = null) {
    this.cellFontFamily = resolveFontFamily(this.cellFontFamily);
    this.headerFontFamily = resolveFontFamily(this.headerFontFamily);

    const headers = (Array.isArray(this.headers) ? this.headers : []).map((h) => normalizeNfc(h));
    const rows = (Array.isArray(this.rows) ? this.rows : []).map((r) =>
      Array.isArray(r) ? r.map((c) => normalizeNfc(c)) : []
    );

    let numCols = headers.length;
    for (const r of rows) {
      if (r.length > numCols) numCols = r.length;
    }
    if (Array.isArray(this.colWidths) && this.colWidths.length > numCols && numCols > 0) {
      numCols = this.colWidths.length;
    }

    if (numCols === 0) {
      return {
        numCols: 0,
        headers,
        rows,
        computedWidths: [],
        totalWidth: 0,
        totalHeight: 0,
        hasHeaders: false,
      };
    }

    const measureCtx = this._resolveMeasureCtx(passedCtx);
    const headerTrackingPx = this.headerTracking * this.headerFontSize;
    const computedWidths = new Array(numCols);

    for (let c = 0; c < numCols; c++) {
      if (Array.isArray(this.colWidths) && Number.isFinite(Number(this.colWidths[c])) && Number(this.colWidths[c]) > 0) {
        computedWidths[c] = Number(this.colWidths[c]);
        continue;
      }
      let maxW = 0;
      if (c < headers.length) {
        const hText = this.headerUppercase
          ? headers[c].toLocaleUpperCase('vi-VN').normalize('NFC')
          : headers[c];
        const hw = this._measureText(
          hText,
          this.headerFontSize,
          this.headerFontFamily,
          this.headerWeight,
          headerTrackingPx,
          measureCtx,
        );
        if (hw > maxW) maxW = hw;
      }
      for (let r = 0; r < rows.length; r++) {
        if (c < rows[r].length) {
          const cw = this._measureText(
            rows[r][c],
            this.fontSize,
            this.cellFontFamily,
            this.cellWeight,
            0,
            measureCtx,
          );
          if (cw > maxW) maxW = cw;
        }
      }
      computedWidths[c] = Math.max(this.minColWidth, Math.ceil(maxW + this.cellPaddingX * 2));
    }

    const hasHeaders = headers.length > 0;
    const totalWidth = computedWidths.reduce((acc, w) => acc + w, 0);
    const totalHeight = (hasHeaders ? this.headerHeight : 0) + rows.length * this.rowHeight;

    return {
      numCols,
      headers,
      rows,
      computedWidths,
      totalWidth,
      totalHeight,
      hasHeaders,
      headerTrackingPx,
    };
  }

  getRowOpacity(rowIndex, rowCount) {
    if (Array.isArray(this.rowOpacities) && Number.isFinite(Number(this.rowOpacities[rowIndex]))) {
      return clamp(Number(this.rowOpacities[rowIndex]), 0, 1);
    }
    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (p >= 1) return 1;
    if (p <= 0) return 0;
    if (rowCount <= 1 || this.rowStagger <= 0) return p;
    const step = Math.min(this.rowStagger, 0.7 / (rowCount - 1));
    const span = Math.max(0.15, 1 - step * (rowCount - 1));
    return clamp((p - rowIndex * step) / span, 0, 1);
  }

  getLocalBounds() {
    const layout = this._computeLayout();
    if (layout.numCols === 0 || layout.totalWidth <= 0 || layout.totalHeight <= 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(-layout.totalWidth * 0.5),
      y: normZero(-layout.totalHeight * 0.5),
      width: normZero(layout.totalWidth),
      height: normZero(layout.totalHeight),
    };
  }

  _drawCellText(ctx, text, x, y, w, h, fontSize, fontFamily, fontWeight, color, trackingPx, align) {
    if (!text) return;
    ctx.save();
    ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';

    const hasLetterSpacing = 'letterSpacing' in ctx;
    const cy = y + h * 0.5;
    const innerLeft = x + this.cellPaddingX;
    const innerRight = x + w - this.cellPaddingX;

    if (trackingPx !== 0 && !hasLetterSpacing && typeof ctx.measureText === 'function') {
      const totalW = this._measureText(text, fontSize, fontFamily, fontWeight, trackingPx, ctx);
      let cursorX = align === 'center'
        ? x + (w - totalW) * 0.5
        : align === 'right'
          ? innerRight - totalW
          : innerLeft;
      ctx.textAlign = 'left';
      for (const g of segmentGraphemes(text)) {
        if (ZERO_WIDTH_RE.test(g)) continue;
        if (typeof ctx.fillText === 'function') ctx.fillText(g, cursorX, cy);
        const gw = ctx.measureText(g)?.width ?? estimateTextWidth(g, fontSize, fontFamily, fontWeight, 0);
        cursorX += gw + trackingPx;
      }
    } else {
      if (hasLetterSpacing) ctx.letterSpacing = `${trackingPx}px`;
      let tx;
      if (align === 'center') {
        ctx.textAlign = 'center';
        tx = x + w * 0.5;
      } else if (align === 'right') {
        ctx.textAlign = 'right';
        tx = innerRight;
      } else {
        ctx.textAlign = 'left';
        tx = innerLeft;
      }
      if (typeof ctx.fillText === 'function') {
        ctx.fillText(text, tx, cy);
      }
    }
    ctx.restore();
  }

  draw(ctx) {
    const layout = this._computeLayout(ctx);
    if (layout.numCols === 0 || layout.totalWidth <= 0 || layout.totalHeight <= 0) return;

    const left = -layout.totalWidth * 0.5;
    const top = -layout.totalHeight * 0.5;
    const { computedWidths, headers, rows, hasHeaders, headerTrackingPx } = layout;

    ctx.save();

    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(left, top, layout.totalWidth, layout.totalHeight);
    }

    let curY = top;

    // Header row
    if (hasHeaders) {
      if (this.headerBgColor) {
        ctx.fillStyle = this.headerBgColor;
        ctx.fillRect(left, curY, layout.totalWidth, this.headerHeight);
      }
      let curX = left;
      for (let c = 0; c < layout.numCols; c++) {
        const cw = computedWidths[c];
        const rawH = headers[c] ?? '';
        const hText = this.headerUppercase
          ? rawH.toLocaleUpperCase('vi-VN').normalize('NFC')
          : rawH;
        const colAlign = this._resolveColAlign(c);
        this._drawCellText(
          ctx,
          hText,
          curX,
          curY,
          cw,
          this.headerHeight,
          this.headerFontSize,
          this.headerFontFamily,
          this.headerWeight,
          this.headerColor,
          headerTrackingPx,
          colAlign,
        );
        curX += cw;
      }
      curY += this.headerHeight;
    }

    // Data rows
    for (let r = 0; r < rows.length; r++) {
      const rowAlpha = this.getRowOpacity(r, rows.length);
      if (rowAlpha > 0.001) {
        ctx.save();
        ctx.globalAlpha *= rowAlpha;
        let curX = left;
        for (let c = 0; c < layout.numCols; c++) {
          const cw = computedWidths[c];
          const hl = this.highlightCells[`${r},${c}`];
          if (hl) {
            if (hl.fill) {
              ctx.fillStyle = hl.fill;
              ctx.fillRect(curX + 1, curY + 1, Math.max(0, cw - 2), Math.max(0, this.rowHeight - 2));
            }
            ctx.strokeStyle = hl.color ?? PALETTE.accentAmber;
            ctx.lineWidth = hl.strokeWidth ?? 1.5;
            ctx.strokeRect(curX + 0.75, curY + 0.75, Math.max(0, cw - 1.5), Math.max(0, this.rowHeight - 1.5));
          }
          const cellText = rows[r][c] ?? '';
          const colAlign = this._resolveColAlign(c);
          this._drawCellText(
            ctx,
            cellText,
            curX,
            curY,
            cw,
            this.rowHeight,
            this.fontSize,
            this.cellFontFamily,
            this.cellWeight,
            this.color,
            0,
            colAlign,
          );
          curX += cw;
        }
        ctx.restore();
      }
      curY += this.rowHeight;
    }

    // 1px Obsidian rule grid
    ctx.strokeStyle = this.ruleColor;
    ctx.lineWidth = this.ruleWidth;
    if (this.includeOuterLines) {
      ctx.strokeRect(left, top, layout.totalWidth, layout.totalHeight);
    }

    // Optional vertical column rules
    if (this.includeVerticalLines) {
      let vx = left;
      for (let c = 0; c < layout.numCols - 1; c++) {
        vx += computedWidths[c];
        ctx.beginPath();
        ctx.moveTo(vx, top);
        ctx.lineTo(vx, top + layout.totalHeight);
        ctx.stroke();
      }
    }

    // Horizontal row rules
    let hy = top;
    if (hasHeaders && rows.length > 0) {
      hy += this.headerHeight;
      ctx.save();
      ctx.strokeStyle = this.headerRuleColor;
      ctx.beginPath();
      ctx.moveTo(left, hy);
      ctx.lineTo(left + layout.totalWidth, hy);
      ctx.stroke();
      ctx.restore();
    } else if (hasHeaders) {
      hy += this.headerHeight;
    }
    ctx.strokeStyle = this.ruleColor;
    ctx.lineWidth = this.ruleWidth;
    for (let r = 0; r < rows.length - 1; r++) {
      hy += this.rowHeight;
      ctx.beginPath();
      ctx.moveTo(left, hy);
      ctx.lineTo(left + layout.totalWidth, hy);
      ctx.stroke();
    }

    ctx.restore();
  }
}

// ============================================================================
// True KaTeX MathTable (extends Group — mounts real MathExpr in #fm-math-layer)
// ============================================================================

export class MathTable extends Group {
  constructor(opts = {}) {
    if (opts !== null && opts !== undefined && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('MathTable options must be a plain object');
    }
    const o = opts ?? {};
    const colAligns = validateColAligns(o.colAligns, 'MathTable');

    const rowHeight = o.rowHeight ?? 56;
    const headerHeight = o.headerHeight ?? 56;
    if (typeof rowHeight !== 'number' || !Number.isFinite(rowHeight) || rowHeight <= 0) {
      throw new RangeError(`MathTable rowHeight must be positive finite, got ${rowHeight}`);
    }
    if (typeof headerHeight !== 'number' || !Number.isFinite(headerHeight) || headerHeight <= 0) {
      throw new RangeError(`MathTable headerHeight must be positive finite, got ${headerHeight}`);
    }

    const fontSize = o.fontSize ?? 24;
    const headerFontSize = o.headerFontSize ?? Math.max(16, fontSize - 2);
    if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize <= 0) {
      throw new RangeError(`MathTable fontSize must be positive finite, got ${fontSize}`);
    }
    if (typeof headerFontSize !== 'number' || !Number.isFinite(headerFontSize) || headerFontSize <= 0) {
      throw new RangeError(`MathTable headerFontSize must be positive finite, got ${headerFontSize}`);
    }

    super({ idPrefix: 'math_table', ...o });

    this.rawHeaders = Array.isArray(o.headers) ? o.headers.slice() : [];
    this.rawRows = Array.isArray(o.rows)
      ? o.rows.map((r) => (Array.isArray(r) ? r.slice() : []))
      : [];

    this.colWidths = Array.isArray(o.colWidths) ? o.colWidths.slice() : null;
    this.minColWidth = Math.max(40, Number(o.minColWidth ?? 100) || 100);
    this.rowHeight = rowHeight;
    this.headerHeight = headerHeight;
    this.cellPadding = Math.max(4, Number(o.cellPadding ?? 18) || 18);
    this.cellPaddingX = Math.max(4, Number(o.cellPaddingX ?? this.cellPadding) || this.cellPadding);
    this.cellPaddingY = Math.max(2, Number(o.cellPaddingY ?? 10) || 10);

    this.colAligns = colAligns;
    this.includeOuterLines = Boolean(o.includeOuterLines ?? false);
    this.includeVerticalLines = Boolean(o.includeVerticalLines ?? false);

    this.fontSize = fontSize;
    this.headerFontSize = headerFontSize;
    this.fontFamily = resolveFontFamily(o.fontFamily, TYPOGRAPHY.sans);
    this.color = o.color ?? PALETTE.ink;
    this.headerColor = o.headerColor ?? PALETTE.inkPure;
    this.borderColor = o.borderColor ?? o.ruleColor ?? PALETTE.inkFaint;
    this.headerRuleColor = o.headerRuleColor ?? PALETTE.inkDim;
    this.ruleWidth = Math.max(0.5, Number(o.ruleWidth ?? 1) || 1);
    this.bgColor = o.bgColor ?? null;
    this.headerBgColor = o.headerBgColor ?? 'rgba(255, 255, 255, 0.03)';
    this.highlightColor = o.highlightColor ?? PALETTE.accentAmber;
    this.highlightCells = normalizeHighlightMap(o.highlightCells ?? o.highlights, this.highlightColor);

    this._headerNodes = [];
    this._cellNodes = [];
    this._cellSlots = new Map();
    this._lastPlacedBounds = new Map();
    this._layout = null;

    this._buildCells();
    this._layoutCells();
  }

  _resolveColAlign(col) {
    if (Array.isArray(this.colAligns) && this.colAligns[col] !== undefined) {
      return this.colAligns[col];
    }
    return 'center';
  }

  _buildCellNode(spec, isHeader) {
    if (spec === null || spec === undefined) return null;
    if (spec instanceof MathExpr || spec instanceof TextNode) {
      return spec;
    }
    const fSize = isHeader ? this.headerFontSize : this.fontSize;
    const col = isHeader ? this.headerColor : this.color;

    if (typeof spec === 'object' && !Array.isArray(spec)) {
      if (typeof spec.text === 'string') {
        const txt = normalizeNfc(spec.text);
        if (!txt) return null;
        return new TextNode({
          idPrefix: isHeader ? 'mt_hdr_txt' : 'mt_cell_txt',
          text: txt,
          fontSize: spec.fontSize ?? fSize,
          fontWeight: spec.fontWeight ?? (isHeader ? 600 : 400),
          fontFamily: resolveFontFamily(spec.fontFamily ?? this.fontFamily, TYPOGRAPHY.sans),
          color: spec.color ?? col,
        });
      }
      if (typeof spec.latex === 'string') {
        const tex = normalizeNfc(spec.latex);
        if (!tex) return null;
        return new MathExpr({
          idPrefix: isHeader ? 'mt_hdr_math' : 'mt_cell_math',
          latex: tex,
          displayMode: Boolean(spec.displayMode ?? false),
          fontSize: spec.fontSize ?? fSize,
          color: spec.color ?? col,
        });
      }
      throw new TypeError('MathTable cell object must provide either { latex } or { text }');
    }

    const str = normalizeNfc(String(spec));
    if (!str) return null;
    return new MathExpr({
      idPrefix: isHeader ? 'mt_hdr_math' : 'mt_cell_math',
      latex: str,
      displayMode: false,
      fontSize: fSize,
      color: col,
    });
  }

  _buildCells() {
    let numCols = this.rawHeaders.length;
    for (const r of this.rawRows) {
      if (r.length > numCols) numCols = r.length;
    }
    if (Array.isArray(this.colWidths) && this.colWidths.length > numCols && numCols > 0) {
      numCols = this.colWidths.length;
    }

    this._headerNodes = [];
    if (this.rawHeaders.length > 0) {
      for (let c = 0; c < numCols; c++) {
        const node = this._buildCellNode(this.rawHeaders[c] ?? '', true);
        this._headerNodes.push(node);
        if (node) this.add(node);
      }
    }

    this._cellNodes = [];
    for (let r = 0; r < this.rawRows.length; r++) {
      const rowArr = [];
      for (let c = 0; c < numCols; c++) {
        const node = this._buildCellNode(this.rawRows[r][c] ?? '', false);
        rowArr.push(node);
        if (node) this.add(node);
      }
      this._cellNodes.push(rowArr);
    }
  }

  _measureNodeBounds(node) {
    if (!node) return { x: 0, y: 0, width: 0, height: 0 };
    const b = typeof node.getLocalBounds === 'function'
      ? node.getLocalBounds()
      : (typeof node.getAnalyticalBounds === 'function' ? node.getAnalyticalBounds() : null);
    return {
      x: Number.isFinite(b?.x) ? b.x : 0,
      y: Number.isFinite(b?.y) ? b.y : 0,
      width: Number.isFinite(b?.width) ? b.width : 0,
      height: Number.isFinite(b?.height) ? b.height : 0,
    };
  }

  _measureNodeWidth(node) {
    return this._measureNodeBounds(node).width;
  }

  _placeNodeInSlot(node, slot) {
    if (!node || !slot) return;
    const lb = this._measureNodeBounds(node);
    const nw = lb.width;
    let targetCenterX;
    if (slot.align === 'left') {
      targetCenterX = slot.cellX + this.cellPaddingX + nw * 0.5;
    } else if (slot.align === 'right') {
      targetCenterX = slot.cellX + slot.cellW - this.cellPaddingX - nw * 0.5;
    } else {
      targetCenterX = slot.cellX + slot.cellW * 0.5;
    }
    const targetCenterY = slot.cellY + slot.cellH * 0.5;
    const cxOff = lb.x + lb.width * 0.5;
    const cyOff = lb.y + lb.height * 0.5;
    const nextX = normZero(targetCenterX - cxOff);
    const nextY = normZero(targetCenterY - cyOff);
    if (slot.initialPlacedX === undefined) {
      slot.initialPlacedX = nextX;
      slot.initialPlacedY = nextY;
    }
    slot.lastPlacedX = nextX;
    slot.lastPlacedY = nextY;
    node.x = nextX;
    node.y = nextY;
    this._lastPlacedBounds.set(node, lb);
  }

  _syncSingleCellAlignment(node) {
    const slot = this._cellSlots.get(node);
    if (!slot) return;
    const lb = this._measureNodeBounds(node);
    const prev = this._lastPlacedBounds.get(node);
    const boundsUnchanged = prev
      && Math.abs(prev.x - lb.x) <= 1e-6
      && Math.abs(prev.y - lb.y) <= 1e-6
      && Math.abs(prev.width - lb.width) <= 1e-6
      && Math.abs(prev.height - lb.height) <= 1e-6;
    if (boundsUnchanged) {
      const shiftedFromInitial = Math.abs(slot.lastPlacedX - slot.initialPlacedX) > 1e-6
        || Math.abs(slot.lastPlacedY - slot.initialPlacedY) > 1e-6;
      if (
        shiftedFromInitial
        && Math.abs(node.x - slot.initialPlacedX) <= 1e-6
        && Math.abs(node.y - slot.initialPlacedY) <= 1e-6
      ) {
        node.x = slot.lastPlacedX;
        node.y = slot.lastPlacedY;
      }
      return;
    }
    this._placeNodeInSlot(node, slot);
  }

  _syncChangedCellAlignments() {
    if (!this._cellSlots || this._cellSlots.size === 0) return;
    for (const node of this._cellSlots.keys()) {
      if (node && node.parent === this) {
        this._syncSingleCellAlignment(node);
      }
    }
  }

  relayout() {
    this._layoutCells();
    return this;
  }

  _layoutCells() {
    const hasHeaders = this._headerNodes.length > 0;
    let numCols = this._headerNodes.length;
    for (const r of this._cellNodes) {
      if (r.length > numCols) numCols = r.length;
    }

    this._cellSlots.clear();
    this._lastPlacedBounds.clear();

    if (numCols === 0) {
      this._layout = {
        numCols: 0,
        numRows: 0,
        hasHeaders: false,
        computedWidths: [],
        totalWidth: 0,
        totalHeight: 0,
      };
      return;
    }

    const computedWidths = new Array(numCols);
    for (let c = 0; c < numCols; c++) {
      if (Array.isArray(this.colWidths) && Number.isFinite(Number(this.colWidths[c])) && Number(this.colWidths[c]) > 0) {
        computedWidths[c] = Number(this.colWidths[c]);
        continue;
      }
      let maxW = 0;
      if (hasHeaders && this._headerNodes[c]) {
        maxW = Math.max(maxW, this._measureNodeWidth(this._headerNodes[c]));
      }
      for (let r = 0; r < this._cellNodes.length; r++) {
        const cn = this._cellNodes[r][c];
        if (cn) maxW = Math.max(maxW, this._measureNodeWidth(cn));
      }
      computedWidths[c] = Math.max(this.minColWidth, Math.ceil(maxW + this.cellPaddingX * 2));
    }

    const totalWidth = computedWidths.reduce((a, b) => a + b, 0);
    const totalHeight = (hasHeaders ? this.headerHeight : 0) + this._cellNodes.length * this.rowHeight;
    const left = -totalWidth * 0.5;
    const top = -totalHeight * 0.5;

    const placeNode = (node, cellX, cellY, cellW, cellH, align) => {
      if (!node) return;
      const slot = { cellX, cellY, cellW, cellH, align };
      this._cellSlots.set(node, slot);
      this._placeNodeInSlot(node, slot);
      if (
        node instanceof MathExpr
        && (align === 'left' || align === 'right')
        && (!node._syncDomTransform || node._fmTableSyncOwner === this)
      ) {
        node._fmTableSyncOwner = this;
        node._syncDomTransform = () => {
          if (node.parent === this) {
            this._syncSingleCellAlignment(node);
          }
        };
      }
    };

    let curY = top;
    if (hasHeaders) {
      let curX = left;
      for (let c = 0; c < numCols; c++) {
        placeNode(this._headerNodes[c], curX, curY, computedWidths[c], this.headerHeight, this._resolveColAlign(c));
        curX += computedWidths[c];
      }
      curY += this.headerHeight;
    }

    for (let r = 0; r < this._cellNodes.length; r++) {
      let curX = left;
      for (let c = 0; c < numCols; c++) {
        placeNode(this._cellNodes[r][c], curX, curY, computedWidths[c], this.rowHeight, this._resolveColAlign(c));
        curX += computedWidths[c];
      }
      curY += this.rowHeight;
    }

    this._layout = {
      numCols,
      numRows: this._cellNodes.length,
      hasHeaders,
      computedWidths,
      totalWidth,
      totalHeight,
    };
  }

  _colOffsetX(col, left) {
    let x = left;
    for (let c = 0; c < col; c++) x += this._layout.computedWidths[c];
    return x;
  }

  highlightCell(row, col, spec = {}) {
    if (!Number.isInteger(row) || row < 0 || row >= this._layout.numRows) {
      throw new RangeError(`MathTable.highlightCell row out of bounds: ${row} (rows=${this._layout.numRows})`);
    }
    if (!Number.isInteger(col) || col < 0 || col >= this._layout.numCols) {
      throw new RangeError(`MathTable.highlightCell col out of bounds: ${col} (cols=${this._layout.numCols})`);
    }
    const norm = typeof spec === 'string'
      ? { color: spec, fill: defaultHighlightFill(spec), strokeWidth: 1.5 }
      : {
        color: spec?.color ?? spec?.borderColor ?? this.highlightColor,
        fill: spec?.fill ?? defaultHighlightFill(spec?.color ?? spec?.borderColor ?? this.highlightColor),
        strokeWidth: spec?.strokeWidth ?? 1.5,
      };
    this.highlightCells[`${row},${col}`] = norm;
    return this;
  }

  clearHighlight(row, col) {
    if (row === undefined && col === undefined) {
      this.highlightCells = {};
      return this;
    }
    if (!Number.isInteger(row) || !Number.isInteger(col)) {
      throw new RangeError(`MathTable.clearHighlight requires integer (row, col), got (${row}, ${col})`);
    }
    delete this.highlightCells[`${row},${col}`];
    return this;
  }

  getCell(row, col) {
    const lay = this._layout;
    if (!Number.isInteger(row) || row < 0 || row >= lay.numRows) {
      throw new RangeError(`MathTable.getCell row out of bounds: ${row} (rows=${lay.numRows})`);
    }
    if (!Number.isInteger(col) || col < 0 || col >= lay.numCols) {
      throw new RangeError(`MathTable.getCell col out of bounds: ${col} (cols=${lay.numCols})`);
    }
    const left = -lay.totalWidth * 0.5;
    const top = -lay.totalHeight * 0.5;
    const x = normZero(this._colOffsetX(col, left));
    const y = normZero(top + (lay.hasHeaders ? this.headerHeight : 0) + row * this.rowHeight);
    const width = normZero(lay.computedWidths[col]);
    const height = normZero(this.rowHeight);
    return {
      row,
      col,
      node: this._cellNodes[row][col] ?? null,
      raw: this.rawRows[row]?.[col] ?? null,
      x,
      y,
      width,
      height,
      bounds: { x, y, width, height },
      highlight: (spec = {}) => this.highlightCell(row, col, spec),
      clearHighlight: () => this.clearHighlight(row, col),
    };
  }

  getHeaderCell(col) {
    const lay = this._layout;
    if (!lay.hasHeaders) {
      throw new RangeError('MathTable.getHeaderCell: table has no headers');
    }
    if (!Number.isInteger(col) || col < 0 || col >= lay.numCols) {
      throw new RangeError(`MathTable.getHeaderCell col out of bounds: ${col} (cols=${lay.numCols})`);
    }
    const left = -lay.totalWidth * 0.5;
    const top = -lay.totalHeight * 0.5;
    const x = normZero(this._colOffsetX(col, left));
    const y = normZero(top);
    const width = normZero(lay.computedWidths[col]);
    const height = normZero(this.headerHeight);
    return {
      row: -1,
      col,
      node: this._headerNodes[col] ?? null,
      raw: this.rawHeaders[col] ?? null,
      x,
      y,
      width,
      height,
      bounds: { x, y, width, height },
    };
  }

  getRow(row) {
    const lay = this._layout;
    if (!Number.isInteger(row) || row < 0 || row >= lay.numRows) {
      throw new RangeError(`MathTable.getRow row out of bounds: ${row} (rows=${lay.numRows})`);
    }
    const left = normZero(-lay.totalWidth * 0.5);
    const top = -lay.totalHeight * 0.5;
    const y = normZero(top + (lay.hasHeaders ? this.headerHeight : 0) + row * this.rowHeight);
    const cells = [];
    const nodes = [];
    for (let c = 0; c < lay.numCols; c++) {
      const cell = this.getCell(row, c);
      cells.push(cell);
      if (cell.node) nodes.push(cell.node);
    }
    return {
      row,
      cells,
      nodes,
      bounds: { x: left, y, width: normZero(lay.totalWidth), height: normZero(this.rowHeight) },
      highlight: (spec = {}) => {
        for (let c = 0; c < lay.numCols; c++) this.highlightCell(row, c, spec);
        return this;
      },
      clearHighlight: () => {
        for (let c = 0; c < lay.numCols; c++) this.clearHighlight(row, c);
        return this;
      },
    };
  }

  getCol(col) {
    const lay = this._layout;
    if (!Number.isInteger(col) || col < 0 || col >= lay.numCols) {
      throw new RangeError(`MathTable.getCol col out of bounds: ${col} (cols=${lay.numCols})`);
    }
    const left = -lay.totalWidth * 0.5;
    const top = normZero(-lay.totalHeight * 0.5);
    const x = normZero(this._colOffsetX(col, left));
    const width = normZero(lay.computedWidths[col]);
    const header = lay.hasHeaders ? this.getHeaderCell(col) : null;
    const cells = [];
    const nodes = [];
    if (header?.node) nodes.push(header.node);
    for (let r = 0; r < lay.numRows; r++) {
      const cell = this.getCell(r, col);
      cells.push(cell);
      if (cell.node) nodes.push(cell.node);
    }
    return {
      col,
      header,
      cells,
      nodes,
      bounds: { x, y: top, width, height: normZero(lay.totalHeight) },
      highlight: (spec = {}) => {
        for (let r = 0; r < lay.numRows; r++) this.highlightCell(r, col, spec);
        return this;
      },
      clearHighlight: () => {
        for (let r = 0; r < lay.numRows; r++) this.clearHighlight(r, col);
        return this;
      },
    };
  }

  getEntries() {
    const out = [];
    for (const h of this._headerNodes) {
      if (h) out.push(h);
    }
    for (const row of this._cellNodes) {
      for (const n of row) {
        if (n) out.push(n);
      }
    }
    return out;
  }

  getLocalBounds() {
    const lay = this._layout;
    if (!lay || lay.numCols === 0 || lay.totalWidth <= 0 || lay.totalHeight <= 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(-lay.totalWidth * 0.5),
      y: normZero(-lay.totalHeight * 0.5),
      width: normZero(lay.totalWidth),
      height: normZero(lay.totalHeight),
    };
  }

  draw(ctx) {
    if (!ctx) return;
    this._syncChangedCellAlignments();
    const lay = this._layout;
    if (!lay || lay.numCols === 0 || lay.totalWidth <= 0 || lay.totalHeight <= 0) return;

    const left = -lay.totalWidth * 0.5;
    const top = -lay.totalHeight * 0.5;
    const { computedWidths, hasHeaders, numCols, numRows } = lay;

    ctx.save();

    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(left, top, lay.totalWidth, lay.totalHeight);
    }

    let curY = top;
    if (hasHeaders) {
      if (this.headerBgColor) {
        ctx.fillStyle = this.headerBgColor;
        ctx.fillRect(left, curY, lay.totalWidth, this.headerHeight);
      }
      curY += this.headerHeight;
    }

    // Cell highlight fills & borders
    for (let r = 0; r < numRows; r++) {
      let curX = left;
      for (let c = 0; c < numCols; c++) {
        const cw = computedWidths[c];
        const hl = this.highlightCells[`${r},${c}`];
        if (hl) {
          if (hl.fill) {
            ctx.fillStyle = hl.fill;
            ctx.fillRect(curX + 1, curY + 1, Math.max(0, cw - 2), Math.max(0, this.rowHeight - 2));
          }
          ctx.strokeStyle = hl.color ?? this.highlightColor;
          ctx.lineWidth = hl.strokeWidth ?? 1.5;
          ctx.strokeRect(curX + 0.75, curY + 0.75, Math.max(0, cw - 1.5), Math.max(0, this.rowHeight - 1.5));
        }
        curX += cw;
      }
      curY += this.rowHeight;
    }

    // Rule grid
    ctx.strokeStyle = this.borderColor;
    ctx.lineWidth = this.ruleWidth;

    if (this.includeOuterLines) {
      ctx.strokeRect(left, top, lay.totalWidth, lay.totalHeight);
    }

    if (this.includeVerticalLines) {
      let vx = left;
      for (let c = 0; c < numCols - 1; c++) {
        vx += computedWidths[c];
        ctx.beginPath();
        ctx.moveTo(vx, top);
        ctx.lineTo(vx, top + lay.totalHeight);
        ctx.stroke();
      }
    }

    let hy = top;
    if (hasHeaders && numRows > 0) {
      hy += this.headerHeight;
      ctx.save();
      ctx.strokeStyle = this.headerRuleColor;
      ctx.beginPath();
      ctx.moveTo(left, hy);
      ctx.lineTo(left + lay.totalWidth, hy);
      ctx.stroke();
      ctx.restore();
    } else if (hasHeaders) {
      hy += this.headerHeight;
    }
    ctx.strokeStyle = this.borderColor;
    ctx.lineWidth = this.ruleWidth;
    for (let r = 0; r < numRows - 1; r++) {
      hy += this.rowHeight;
      ctx.beginPath();
      ctx.moveTo(left, hy);
      ctx.lineTo(left + lay.totalWidth, hy);
      ctx.stroke();
    }

    ctx.restore();
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const { deep, copyUpdaters, cloneSignals, id, ...ctorOverrides } = safeOpts;
    const clonedHeaders = this._headerNodes.map((n) => (n ? n.copy() : ''));
    const clonedRows = this._cellNodes.map((row) => row.map((n) => (n ? n.copy() : '')));
    const cloned = new MathTable({
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      headers: clonedHeaders,
      rows: clonedRows,
      colWidths: this.colWidths ? [...this.colWidths] : null,
      minColWidth: this.minColWidth,
      rowHeight: this.rowHeight,
      headerHeight: this.headerHeight,
      cellPadding: this.cellPadding,
      cellPaddingX: this.cellPaddingX,
      cellPaddingY: this.cellPaddingY,
      colAligns: this.colAligns ? [...this.colAligns] : null,
      includeOuterLines: this.includeOuterLines,
      includeVerticalLines: this.includeVerticalLines,
      fontSize: this.fontSize,
      headerFontSize: this.headerFontSize,
      fontFamily: this.fontFamily,
      color: this.color,
      headerColor: this.headerColor,
      borderColor: this.borderColor,
      headerRuleColor: this.headerRuleColor,
      ruleWidth: this.ruleWidth,
      bgColor: this.bgColor,
      headerBgColor: this.headerBgColor,
      highlightColor: this.highlightColor,
      highlightCells: deepClone(this.highlightCells),
      meta: this.meta ? deepClone(this.meta) : {},
      ...ctorOverrides,
    });
    const builtChildren = cloned.children.slice();
    this._finalizeCopy(cloned, { deep: false, copyUpdaters, cloneSignals, id });
    cloned.children = builtChildren;
    return cloned;
  }
}
