/**
 * Median-Lab 1px Obsidian Rule Grid Table Primitive
 * - 100% .normalize('NFC') headers & cells
 * - vi-VN locale uppercase header tracking (TYPOGRAPHY.sans/mono)
 * - Cell highlight hooks (#EAB308 accent border + optional fill)
 * - Pure deterministic row stagger support via revealProgress / rowOpacities
 * - Handles empty rows / empty headers cleanly
 */

import { Node } from '../core/node.js';
import { PALETTE, TYPOGRAPHY } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';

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

function normalizeHighlightMap(raw) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = Number(item.row);
      const c = Number(item.col);
      if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
      out[`${r},${c}`] = {
        color: item.color ?? item.borderColor ?? PALETTE.accentAmber,
        fill: item.fill ?? 'rgba(234, 179, 8, 0.12)',
        strokeWidth: item.strokeWidth ?? 1.5,
      };
    }
    return out;
  }
  if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') {
        out[k] = { color: v, fill: 'rgba(234, 179, 8, 0.12)', strokeWidth: 1.5 };
      } else if (v && typeof v === 'object') {
        out[k] = {
          color: v.color ?? v.borderColor ?? PALETTE.accentAmber,
          fill: v.fill ?? 'rgba(234, 179, 8, 0.12)',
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
    this.ruleColor = opts.ruleColor ?? PALETTE.inkFaint;
    this.headerRuleColor = opts.headerRuleColor ?? PALETTE.inkDim;
    this.ruleWidth = Math.max(0.5, Number(opts.ruleWidth ?? 1) || 1);
    this.bgColor = opts.bgColor ?? opts.fill ?? null;
    this.headerBgColor = opts.headerBgColor ?? 'rgba(255, 255, 255, 0.03)';
    this.align = opts.align ?? 'left';

    this.highlightCells = normalizeHighlightMap(opts.highlightCells ?? opts.highlights);
    this.revealProgress = Number.isFinite(Number(opts.revealProgress ?? opts.rowReveal))
      ? clamp(Number(opts.revealProgress ?? opts.rowReveal), 0, 1)
      : 1;
    this.rowStagger = Number.isFinite(Number(opts.rowStagger)) ? Math.max(0, Number(opts.rowStagger)) : 0.12;
    this.rowOpacities = Array.isArray(opts.rowOpacities) ? opts.rowOpacities.slice() : null;

    this._measureCtx = opts.measureCtx ?? null;
    this._lazyMeasureCtx = null;
  }

  highlightCell(row, col, spec = {}) {
    if (!Number.isInteger(row) || !Number.isInteger(col)) return this;
    const norm = typeof spec === 'string'
      ? { color: spec, fill: 'rgba(234, 179, 8, 0.12)', strokeWidth: 1.5 }
      : {
        color: spec?.color ?? spec?.borderColor ?? PALETTE.accentAmber,
        fill: spec?.fill ?? 'rgba(234, 179, 8, 0.12)',
        strokeWidth: spec?.strokeWidth ?? 1.5,
      };
    this.highlightCells[`${row},${col}`] = norm;
    return this;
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
        const colAlign = Array.isArray(this.align) ? (this.align[c] ?? 'left') : this.align;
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
          const colAlign = Array.isArray(this.align) ? (this.align[c] ?? 'left') : this.align;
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
    ctx.strokeRect(left, top, layout.totalWidth, layout.totalHeight);

    // Vertical column rules
    let vx = left;
    for (let c = 0; c < layout.numCols - 1; c++) {
      vx += computedWidths[c];
      ctx.beginPath();
      ctx.moveTo(vx, top);
      ctx.lineTo(vx, top + layout.totalHeight);
      ctx.stroke();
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
