/**
 * Fremion Studio — Shared Pure-Canvas2D Storyboard Board Renderer (`W11-M1`, `ADR-049`)
 *
 * 100% browser-safe ESM module shared between:
 * - Browser Studio interactive Storyboard Canvas (`W11-M2`)
 * - Headless Chrome CDP PNG capture (`GET /api/board/capture.png`)
 *
 * Zero Node built-in imports, zero unseeded RNG, zero wall-clock calls, zero unsafe DOM sinks,
 * zero external URLs, strictly bundled offline fonts, strict `.normalize('NFC')` text rendering.
 */

export const BOARD_THEME = Object.freeze({
  bg: '#060608',
  gridDot: 'rgba(161, 161, 170, 0.16)',
  frameFill: '#0E0E12',
  frameBorder: '#27272A',
  frameBorderStrong: '#3F3F46',
  frameSafeMargin: 'rgba(161, 161, 170, 0.24)',
  frameBadgeBg: '#17171D',
  frameBadgeBorder: '#3F3F46',
  frameBadgeText: '#EAB308',
  frameTitleText: '#F5F5F7',
  ink: '#F5F5F7',
  inkPure: '#FFFFFF',
  inkMuted: '#A1A1AA',
  inkDim: '#52525B',
  draftStroke: '#60A5FA',
  draftAltStroke: '#EAB308',
  draftBadgeBg: '#0B1628',
  draftBadgeText: '#60A5FA',
  selectStroke: '#EAB308',
  hoverStroke: 'rgba(234, 179, 8, 0.55)',
  handleFill: '#060608',
  handleStroke: '#EAB308',
  imagePlaceholderBg: '#101014',
  imagePlaceholderBorder: '#3F3F46',
  sansFont: '"Be Vietnam Pro", "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
  monoFont: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
});

const DEFAULT_FRAME_WIDTH = 1920;
const DEFAULT_FRAME_HEIGHT = 1080;
const SAFE_MARGIN_X = 120;
const SAFE_MARGIN_Y = 80;
const MAX_GRID_DOTS = 50_000;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function compareAsciiId(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function truncateTextToWidth(ctx, rawText, maxWidth) {
  const text = nfc(rawText);
  if (!text || !Number.isFinite(maxWidth) || maxWidth <= 0 || typeof ctx.measureText !== 'function') {
    return text;
  }
  const fullW = ctx.measureText(text)?.width ?? 0;
  if (fullW <= maxWidth) return text;
  const ellipsis = '…';
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = `${chars.slice(0, mid).join('')}${ellipsis}`;
    if ((ctx.measureText(candidate)?.width ?? 0) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${chars.slice(0, lo).join('')}${ellipsis}` : ellipsis;
}

function wrapTextLines(ctx, rawText, maxWidth) {
  const text = nfc(rawText);
  const paragraphs = text.split('\n');
  if (!Number.isFinite(maxWidth) || maxWidth <= 0 || typeof ctx.measureText !== 'function') {
    return paragraphs;
  }
  const lines = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    if ((ctx.measureText(para)?.width ?? 0) <= maxWidth) {
      lines.push(para);
      continue;
    }
    const tokens = para.split(/(\s+)/);
    let current = '';
    for (const token of tokens) {
      if (!token) continue;
      const isSpace = /^\s+$/.test(token);
      if (isSpace) {
        if (!current) continue;
        if ((ctx.measureText(current + token)?.width ?? 0) <= maxWidth) {
          current += token;
        } else {
          lines.push(current.trimEnd());
          current = '';
        }
        continue;
      }
      const next = current + token;
      if ((ctx.measureText(next)?.width ?? 0) <= maxWidth) {
        current = next;
      } else {
        if (current.trimEnd()) {
          lines.push(current.trimEnd());
          current = '';
        }
        if ((ctx.measureText(token)?.width ?? 0) <= maxWidth) {
          current = token;
        } else {
          // Break overlong single word by Unicode code points (preserves NFC / surrogate pairs)
          const chars = Array.from(token);
          let chunk = '';
          for (const ch of chars) {
            if (chunk && (ctx.measureText(chunk + ch)?.width ?? 0) > maxWidth) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current || lines.length === 0) {
      lines.push(current.trimEnd());
    }
  }
  return lines;
}

export function getFrameHeaderLayout(zoom = 1) {
  const safeZoom = Math.max(0.25, Math.min(1, finiteOr(zoom, 1) * 1.15));
  const fontSize = clamp(24 / safeZoom, 18, 42);
  const headerH = fontSize * 1.65;
  const gap = 12;
  return { fontSize, headerH, gap, totalReserve: Math.ceil(headerH + gap + 4) };
}

function getElementMetrics(el) {
  const x = finiteOr(el.x, 0);
  const y = finiteOr(el.y, 0);
  let w = Math.max(0, finiteOr(el.width, 0));
  let h = Math.max(0, finiteOr(el.height, 0));

  if ((el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') && Array.isArray(el.points) && el.points.length > 0) {
    let minPx = Infinity;
    let minPy = Infinity;
    let maxPx = -Infinity;
    let maxPy = -Infinity;
    for (const pt of el.points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const wx = x + finiteOr(pt[0], 0);
      const wy = y + finiteOr(pt[1], 0);
      if (wx < minPx) minPx = wx;
      if (wy < minPy) minPy = wy;
      if (wx > maxPx) maxPx = wx;
      if (wy > maxPy) maxPy = wy;
    }
    if (Number.isFinite(minPx)) {
      return {
        x,
        y,
        w: Math.max(0, maxPx - minPx),
        h: Math.max(0, maxPy - minPy),
        cx: (minPx + maxPx) * 0.5,
        cy: (minPy + maxPy) * 0.5,
        hasPoints: true,
      };
    }
  }

  if (el.type === 'text' && (w === 0 || h === 0)) {
    const fontSize = Math.max(8, finiteOr(el.fontSize, 28));
    const lines = nfc(el.text || '').split('\n');
    const maxLen = lines.reduce((acc, line) => Math.max(acc, Array.from(line).length), 1);
    if (w === 0) w = maxLen * fontSize * 0.58;
    if (h === 0) h = Math.max(1, lines.length) * fontSize * Math.max(0.8, finiteOr(el.lineHeight, 1.25));
  }

  return {
    x,
    y,
    w,
    h,
    cx: x + w * 0.5,
    cy: y + h * 0.5,
    hasPoints: false,
  };
}

function finiteOr(val, fallback = 0) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clamp(val, lo, hi) {
  if (!Number.isFinite(val)) return lo;
  return val < lo ? lo : (val > hi ? hi : val);
}

function getActiveElements(doc) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.elements)) return [];
  return doc.elements.filter((el) => el && typeof el === 'object' && el.isDeleted !== true);
}

/**
 * Resolve sorted active `frame` elements with canonical 0-based indices.
 */
export function resolveFrameList(doc) {
  const frames = [];
  for (const el of getActiveElements(doc)) {
    if (el.type !== 'frame') continue;
    frames.push({
      id: nfc(el.id),
      name: nfc(el.name || el.id),
      x: finiteOr(el.x, 0),
      y: finiteOr(el.y, 0),
      width: Math.max(0, finiteOr(el.width, DEFAULT_FRAME_WIDTH)),
      height: Math.max(0, finiteOr(el.height, DEFAULT_FRAME_HEIGHT)),
      angle: finiteOr(el.angle, 0),
      draft: el.customData?.fremionBoard?.draft === true,
      customData: el.customData ?? null,
    });
  }
  frames.sort((a, b) => (a.y - b.y) || (a.x - b.x) || compareAsciiId(a.id, b.id));
  return frames.map((f, index) => ({ ...f, index }));
}

function computeElementAabb(el) {
  const m = getElementMetrics(el);
  const angle = finiteOr(el.angle, 0);

  if (m.hasPoints) {
    const x = m.x;
    const y = m.y;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotCx = m.cx;
    const rotCy = m.cy;
    let minPx = Infinity;
    let minPy = Infinity;
    let maxPx = -Infinity;
    let maxPy = -Infinity;
    for (const pt of el.points) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      let wx = x + finiteOr(pt[0], 0);
      let wy = y + finiteOr(pt[1], 0);
      if (angle !== 0) {
        const dx = wx - rotCx;
        const dy = wy - rotCy;
        wx = rotCx + dx * cos - dy * sin;
        wy = rotCy + dx * sin + dy * cos;
      }
      if (wx < minPx) minPx = wx;
      if (wy < minPy) minPy = wy;
      if (wx > maxPx) maxPx = wx;
      if (wy > maxPy) maxPy = wy;
    }
    if (Number.isFinite(minPx)) {
      return {
        minX: minPx,
        minY: minPy,
        maxX: maxPx,
        maxY: maxPy,
        cx: (minPx + maxPx) * 0.5,
        cy: (minPy + maxPy) * 0.5,
        width: Math.max(0, maxPx - minPx),
        height: Math.max(0, maxPy - minPy),
      };
    }
  }

  const { x, y, w, h, cx, cy } = m;
  if (angle === 0) {
    return {
      minX: x,
      minY: y,
      maxX: x + w,
      maxY: y + h,
      cx,
      cy,
      width: w,
      height: h,
    };
  }
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const rw = w * cos + h * sin;
  const rh = w * sin + h * cos;
  return {
    minX: cx - rw * 0.5,
    minY: cy - rh * 0.5,
    maxX: cx + rw * 0.5,
    maxY: cy + rh * 0.5,
    cx,
    cy,
    width: rw,
    height: rh,
  };
}

/**
 * Compute world-space bounds for a single frame by `id` or 0-based numeric index (number or digit string).
 * Accounts for frame rotation angle. Returns `null` cleanly when no matching frame exists.
 */
export function computeFrameBounds(doc, frameRef) {
  if (frameRef === undefined || frameRef === null || frameRef === '') {
    return null;
  }
  const frames = resolveFrameList(doc);
  let matched = null;
  if (typeof frameRef === 'number') {
    if (Number.isInteger(frameRef) && frameRef >= 0 && frameRef < frames.length) {
      matched = frames[frameRef];
    }
  } else if (typeof frameRef === 'string') {
    const cleanRef = nfc(frameRef).trim();
    if (!cleanRef) return null;
    matched = frames.find((f) => f.id === cleanRef) ?? null;
    if (!matched && /^(?:0|[1-9]\d*)$/.test(cleanRef)) {
      const idx = Number(cleanRef);
      if (Number.isInteger(idx) && idx >= 0 && idx < frames.length) {
        matched = frames[idx];
      }
    }
  }
  if (!matched) return null;
  const aabb = computeElementAabb({
    type: 'frame',
    x: matched.x,
    y: matched.y,
    width: matched.width,
    height: matched.height,
    angle: matched.angle,
  });
  return {
    x: aabb.minX,
    y: aabb.minY,
    width: aabb.width,
    height: aabb.height,
    index: matched.index,
    id: matched.id,
    name: matched.name,
    angle: matched.angle,
    frame: matched,
  };
}

/**
 * Compute tight world-space bounds across all active elements in the board.
 * When empty, returns a default 16:9 viewport box `{ x: 0, y: 0, width: 1920, height: 1080, empty: true }`.
 */
export function computeBoardBounds(doc, options = {}) {
  const els = getActiveElements(doc);
  if (els.length === 0) {
    const fw = Math.max(160, finiteOr(doc?.appState?.fremionBoard?.frameWidth, DEFAULT_FRAME_WIDTH));
    const fh = Math.max(90, finiteOr(doc?.appState?.fremionBoard?.frameHeight, DEFAULT_FRAME_HEIGHT));
    return { x: 0, y: 0, width: fw, height: fh, empty: true };
  }

  const headerReserve = options.headerReserve !== undefined
    ? Math.max(0, finiteOr(options.headerReserve, 0))
    : getFrameHeaderLayout(options.zoom ?? 0.5).totalReserve;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of els) {
    const b = computeElementAabb(el);
    const extraTop = el.type === 'frame' ? headerReserve : 0;
    if (b.minX < minX) minX = b.minX;
    if (b.minY - extraTop < minY) minY = b.minY - extraTop;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
    empty: false,
  };
}

function applyStrokeStyle(ctx, style, strokeWidth) {
  const sw = Math.max(1, strokeWidth);
  if (style === 'dashed') {
    ctx.setLineDash?.([sw * 4, sw * 2.5]);
  } else if (style === 'dotted') {
    ctx.setLineDash?.([sw * 1.1, sw * 2.2]);
  } else {
    ctx.setLineDash?.([]);
  }
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawArrowhead(ctx, x, y, angle, size, kind, strokeColor) {
  if (!kind || kind === 'none') return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.setLineDash?.([]);
  ctx.fillStyle = strokeColor;
  ctx.strokeStyle = strokeColor;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (kind === 'dot') {
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.35, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'bar') {
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.55);
    ctx.lineTo(0, size * 0.55);
    ctx.stroke();
  } else if (kind === 'triangle') {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-size, -size * 0.52);
    ctx.lineTo(-size, size * 0.52);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(-size, -size * 0.48);
    ctx.lineTo(0, 0);
    ctx.lineTo(-size, size * 0.48);
    ctx.stroke();
  }
  ctx.restore();
}

function lookupImage(images, fileId) {
  if (!images || !fileId) return null;
  if (typeof images.get === 'function') {
    return images.get(fileId) ?? null;
  }
  if (typeof images === 'object' && Object.prototype.hasOwnProperty.call(images, fileId)) {
    return images[fileId] ?? null;
  }
  return null;
}

function drawFrameCard(ctx, el, frameIndex, { showSafeMargins = true, zoom = 1 } = {}) {
  const x = finiteOr(el.x, 0);
  const y = finiteOr(el.y, 0);
  const w = Math.max(1, finiteOr(el.width, DEFAULT_FRAME_WIDTH));
  const h = Math.max(1, finiteOr(el.height, DEFAULT_FRAME_HEIGHT));
  const bg = el.backgroundColor && el.backgroundColor !== 'transparent'
    ? el.backgroundColor
    : BOARD_THEME.frameFill;
  const border = el.strokeColor && el.strokeColor.trim()
    ? el.strokeColor
    : BOARD_THEME.frameBorderStrong;
  const sw = Math.max(1, finiteOr(el.strokeWidth, 2));

  // Frame card background + crisp Obsidian border
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, 8);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = sw;
  ctx.strokeStyle = border;
  applyStrokeStyle(ctx, el.strokeStyle || 'solid', sw);
  ctx.stroke();

  // Dashed safe-margin guide scaled proportionally to frame size (120x80 on 1920x1080)
  if (showSafeMargins && w >= 120 && h >= 80) {
    const mx = (SAFE_MARGIN_X / DEFAULT_FRAME_WIDTH) * w;
    const my = (SAFE_MARGIN_Y / DEFAULT_FRAME_HEIGHT) * h;
    ctx.setLineDash?.([10, 8]);
    ctx.lineWidth = Math.max(1, 1.25 / Math.max(0.25, zoom));
    ctx.strokeStyle = BOARD_THEME.frameSafeMargin;
    ctx.strokeRect(x + mx, y + my, Math.max(0, w - mx * 2), Math.max(0, h - my * 2));
  }

  // Header badge `#N` + truncated NFC title above the frame card
  ctx.setLineDash?.([]);
  const headerLayout = getFrameHeaderLayout(zoom);
  const headerFontSize = headerLayout.fontSize;
  const badgeText = `#${frameIndex + 1}`;
  const rawTitleText = nfc(el.name || `Frame ${frameIndex + 1}`);
  const headerH = headerLayout.headerH;
  const headerY = y - headerH - headerLayout.gap;

  ctx.font = `700 ${Math.round(headerFontSize * 0.85)}px ${BOARD_THEME.monoFont}`;
  const badgeTextW = ctx.measureText?.(badgeText)?.width ?? badgeText.length * headerFontSize * 0.55;
  const badgeW = badgeTextW + 24;
  drawRoundedRectPath(ctx, x, headerY, badgeW, headerH, 6);
  ctx.fillStyle = BOARD_THEME.frameBadgeBg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = BOARD_THEME.frameBadgeBorder;
  ctx.stroke();

  ctx.fillStyle = BOARD_THEME.frameBadgeText;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, x + badgeW * 0.5, headerY + headerH * 0.5 + 1);

  ctx.font = `600 ${Math.round(headerFontSize)}px ${BOARD_THEME.sansFont}`;
  ctx.fillStyle = BOARD_THEME.frameTitleText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const maxTitleW = Math.max(40, w - badgeW - 20);
  const titleText = truncateTextToWidth(ctx, rawTitleText, maxTitleW);
  ctx.fillText(titleText, x + badgeW + 14, headerY + headerH * 0.5 + 1);
  ctx.restore();
}

function drawDraftOverlay(ctx, el, zoom = 1) {
  const b = computeElementAabb(el);
  const invZoom = 1 / Math.max(0.15, zoom);
  const pad = Math.max(4, 8 * invZoom);
  const isAmber = el.customData?.fremionBoard?.accent === 'amber'
    || el.strokeColor === '#EAB308'
    || el.strokeColor === '#eab308';
  const stroke = isAmber ? BOARD_THEME.draftAltStroke : BOARD_THEME.draftStroke;

  ctx.save();
  ctx.setLineDash?.([8 * invZoom, 5 * invZoom]);
  ctx.lineWidth = Math.max(1.5, 2 * invZoom);
  ctx.strokeStyle = stroke;
  ctx.strokeRect(b.minX - pad, b.minY - pad, b.width + pad * 2, b.height + pad * 2);

  // Compact `AI` pill badge at top-right corner
  ctx.setLineDash?.([]);
  const fontSize = clamp(11 * invZoom, 10, 26);
  const pillW = fontSize * 2.5;
  const pillH = fontSize * 1.45;
  const px = b.maxX + pad - pillW;
  const py = b.minY - pad - pillH - 2 * invZoom;

  drawRoundedRectPath(ctx, px, py, pillW, pillH, pillH * 0.35);
  ctx.fillStyle = isAmber ? '#241B05' : BOARD_THEME.draftBadgeBg;
  ctx.fill();
  ctx.lineWidth = Math.max(1, 1.2 * invZoom);
  ctx.strokeStyle = stroke;
  ctx.stroke();

  ctx.font = `700 ${Math.round(fontSize)}px ${BOARD_THEME.monoFont}`;
  ctx.fillStyle = stroke;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('AI', px + pillW * 0.5, py + pillH * 0.5 + 0.5);
  ctx.restore();
}

function drawSelectionOverlayBox(ctx, el, { isSelected = false, isHovered = false, zoom = 1 } = {}) {
  const b = computeElementAabb(el);
  const invZoom = 1 / Math.max(0.15, zoom);
  const pad = Math.max(3, 6 * invZoom);
  ctx.save();
  ctx.setLineDash?.(isSelected ? [] : [5 * invZoom, 4 * invZoom]);
  ctx.lineWidth = Math.max(1.5, (isSelected ? 2 : 1.5) * invZoom);
  ctx.strokeStyle = isSelected ? BOARD_THEME.selectStroke : BOARD_THEME.hoverStroke;
  ctx.strokeRect(b.minX - pad, b.minY - pad, b.width + pad * 2, b.height + pad * 2);

  if (isSelected) {
    ctx.setLineDash?.([]);
    const hs = Math.max(6, 9 * invZoom);
    const half = hs * 0.5;
    const corners = [
      [b.minX - pad, b.minY - pad],
      [b.maxX + pad, b.minY - pad],
      [b.maxX + pad, b.maxY + pad],
      [b.minX - pad, b.maxY + pad],
    ];
    for (const [cx, cy] of corners) {
      ctx.fillStyle = BOARD_THEME.handleFill;
      ctx.strokeStyle = BOARD_THEME.handleStroke;
      ctx.lineWidth = Math.max(1.5, 1.75 * invZoom);
      ctx.fillRect(cx - half, cy - half, hs, hs);
      ctx.strokeRect(cx - half, cy - half, hs, hs);
    }
  }
  ctx.restore();
}

function drawElement(ctx, el, { frameIndexMap, showSafeMargins, images, zoom }) {
  const type = el.type;
  const x = finiteOr(el.x, 0);
  const y = finiteOr(el.y, 0);
  const w = Math.max(0, finiteOr(el.width, 0));
  const h = Math.max(0, finiteOr(el.height, 0));
  const angle = finiteOr(el.angle, 0);
  const alpha = clamp(finiteOr(el.opacity, 100) / 100, 0, 1);
  const strokeColor = el.strokeColor || BOARD_THEME.ink;
  const bgColor = el.backgroundColor && el.backgroundColor !== 'transparent' ? el.backgroundColor : null;
  const strokeWidth = Math.max(0, finiteOr(el.strokeWidth, 2));
  const strokeStyle = el.strokeStyle || 'solid';

  ctx.save();
  ctx.globalAlpha *= alpha;

  if (type === 'frame') {
    const fIdx = frameIndexMap.get(nfc(el.id)) ?? 0;
    if (angle !== 0) {
      ctx.translate(x + w * 0.5, y + h * 0.5);
      ctx.rotate(angle);
      ctx.translate(-(x + w * 0.5), -(y + h * 0.5));
    }
    drawFrameCard(ctx, el, fIdx, { showSafeMargins, zoom });
    ctx.restore();
    return;
  }

  // Rotation around shared element pivot (true bbox center for points elements & text)
  const metrics = getElementMetrics(el);
  if (angle !== 0) {
    ctx.translate(metrics.cx, metrics.cy);
    ctx.rotate(angle);
    ctx.translate(-metrics.cx, -metrics.cy);
  }

  if (type === 'rectangle') {
    const round = el.roundness ? Math.min(18, Math.min(w, h) * 0.14) : 0;
    if (round > 0) {
      drawRoundedRectPath(ctx, x, y, w, h, round);
    } else {
      ctx.beginPath();
      ctx.rect(x, y, w, h);
    }
    if (bgColor) {
      ctx.fillStyle = bgColor;
      ctx.fill();
    }
    if (strokeWidth > 0) {
      ctx.lineWidth = strokeWidth;
      ctx.strokeStyle = strokeColor;
      applyStrokeStyle(ctx, strokeStyle, strokeWidth);
      ctx.stroke();
    }
  } else if (type === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(x + w * 0.5, y + h * 0.5, Math.max(0.5, w * 0.5), Math.max(0.5, h * 0.5), 0, 0, Math.PI * 2);
    if (bgColor) {
      ctx.fillStyle = bgColor;
      ctx.fill();
    }
    if (strokeWidth > 0) {
      ctx.lineWidth = strokeWidth;
      ctx.strokeStyle = strokeColor;
      applyStrokeStyle(ctx, strokeStyle, strokeWidth);
      ctx.stroke();
    }
  } else if (type === 'diamond') {
    ctx.beginPath();
    ctx.moveTo(x + w * 0.5, y);
    ctx.lineTo(x + w, y + h * 0.5);
    ctx.lineTo(x + w * 0.5, y + h);
    ctx.lineTo(x, y + h * 0.5);
    ctx.closePath();
    if (bgColor) {
      ctx.fillStyle = bgColor;
      ctx.fill();
    }
    if (strokeWidth > 0) {
      ctx.lineWidth = strokeWidth;
      ctx.strokeStyle = strokeColor;
      applyStrokeStyle(ctx, strokeStyle, strokeWidth);
      ctx.stroke();
    }
  } else if (type === 'text') {
    const text = nfc(el.text ?? '');
    const fontSize = Math.max(8, finiteOr(el.fontSize, 28));
    const lineHeight = Math.max(0.8, finiteOr(el.lineHeight, 1.25));
    const family = el.fontFamily === 3 ? BOARD_THEME.monoFont : BOARD_THEME.sansFont;
    ctx.font = `500 ${fontSize}px ${family}`;
    ctx.fillStyle = strokeColor;
    ctx.textBaseline = 'top';

    const align = el.textAlign === 'center' || el.textAlign === 'right' ? el.textAlign : 'left';
    ctx.textAlign = align;
    const textBoxW = w > 0 ? w : metrics.w;
    const anchorX = align === 'center' ? x + textBoxW * 0.5 : (align === 'right' ? x + textBoxW : x);

    const lines = w > 0 ? wrapTextLines(ctx, text, w) : text.split('\n');
    const stepY = fontSize * lineHeight;
    let startY = y;
    if (el.verticalAlign === 'middle' && h > lines.length * stepY) {
      startY = y + (h - lines.length * stepY) * 0.5;
    } else if (el.verticalAlign === 'bottom' && h > lines.length * stepY) {
      startY = y + h - lines.length * stepY;
    }
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], anchorX, startY + i * stepY);
    }
  } else if (type === 'line' || type === 'arrow') {
    const pts = Array.isArray(el.points) && el.points.length > 0 ? el.points : [[0, 0], [w, h]];
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(x + finiteOr(pts[0][0], 0), y + finiteOr(pts[0][1], 0), Math.max(1.5, strokeWidth * 0.75), 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
    } else if (pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(x + finiteOr(pts[0][0], 0), y + finiteOr(pts[0][1], 0));
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(x + finiteOr(pts[i][0], 0), y + finiteOr(pts[i][1], 0));
      }
      ctx.lineWidth = Math.max(1, strokeWidth);
      ctx.strokeStyle = strokeColor;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      applyStrokeStyle(ctx, strokeStyle, strokeWidth);
      ctx.stroke();

      const headSize = Math.max(10, strokeWidth * 5.2);
      const startHead = el.startArrowhead ?? null;
      const endHead = el.endArrowhead ?? (type === 'arrow' ? 'arrow' : null);
      if (startHead) {
        const dx = finiteOr(pts[0][0], 0) - finiteOr(pts[1][0], 0);
        const dy = finiteOr(pts[0][1], 0) - finiteOr(pts[1][1], 0);
        if (Math.hypot(dx, dy) >= 1e-4) {
          drawArrowhead(ctx, x + finiteOr(pts[0][0], 0), y + finiteOr(pts[0][1], 0), Math.atan2(dy, dx), headSize, startHead, strokeColor);
        }
      }
      if (endHead) {
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const dx = finiteOr(last[0], 0) - finiteOr(prev[0], 0);
        const dy = finiteOr(last[1], 0) - finiteOr(prev[1], 0);
        if (Math.hypot(dx, dy) >= 1e-4) {
          drawArrowhead(ctx, x + finiteOr(last[0], 0), y + finiteOr(last[1], 0), Math.atan2(dy, dx), headSize, endHead, strokeColor);
        }
      }
    }
  } else if (type === 'freedraw') {
    const pts = Array.isArray(el.points) && el.points.length > 0 ? el.points : [];
    const pressures = Array.isArray(el.pressures) ? el.pressures : [];
    if (pts.length === 1) {
      const p0 = pressures.length > 0 ? clamp(finiteOr(pressures[0], 0.5), 0.15, 3) : 1;
      ctx.beginPath();
      ctx.arc(x + finiteOr(pts[0][0], 0), y + finiteOr(pts[0][1], 0), Math.max(1, strokeWidth * 0.6 * p0), 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
    } else if (pts.length >= 2) {
      ctx.strokeStyle = strokeColor;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash?.([]);
      const hasVariablePressure = pressures.length >= 2;
      if (hasVariablePressure) {
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = pts[i];
          const p1 = pts[i + 1];
          const pr0 = clamp(finiteOr(pressures[i], 0.5), 0.15, 2.5);
          const pr1 = clamp(finiteOr(pressures[i + 1], pr0), 0.15, 2.5);
          const avgPr = (pr0 + pr1) * 0.5;
          ctx.beginPath();
          ctx.moveTo(x + finiteOr(p0[0], 0), y + finiteOr(p0[1], 0));
          ctx.lineTo(x + finiteOr(p1[0], 0), y + finiteOr(p1[1], 0));
          ctx.lineWidth = Math.max(0.75, strokeWidth * avgPr * 1.4);
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(x + finiteOr(pts[0][0], 0), y + finiteOr(pts[0][1], 0));
        for (let i = 1; i < pts.length - 1; i++) {
          const pCur = pts[i];
          const pNext = pts[i + 1];
          const midX = x + (finiteOr(pCur[0], 0) + finiteOr(pNext[0], 0)) * 0.5;
          const midY = y + (finiteOr(pCur[1], 0) + finiteOr(pNext[1], 0)) * 0.5;
          ctx.quadraticCurveTo(x + finiteOr(pCur[0], 0), y + finiteOr(pCur[1], 0), midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(x + finiteOr(last[0], 0), y + finiteOr(last[1], 0));
        ctx.lineWidth = Math.max(1, strokeWidth);
        ctx.stroke();
      }
    }
  } else if (type === 'image') {
    const imgObj = lookupImage(images, el.fileId);
    const sx = Array.isArray(el.scale) && Number.isFinite(el.scale[0]) && el.scale[0] !== 0 ? Math.sign(el.scale[0]) : 1;
    const sy = Array.isArray(el.scale) && Number.isFinite(el.scale[1]) && el.scale[1] !== 0 ? Math.sign(el.scale[1]) : 1;
    if (imgObj && typeof ctx.drawImage === 'function') {
      ctx.save();
      if (sx < 0 || sy < 0) {
        ctx.translate(x + w * 0.5, y + h * 0.5);
        ctx.scale(sx, sy);
        ctx.translate(-(x + w * 0.5), -(y + h * 0.5));
      }
      try {
        ctx.drawImage(imgObj, x, y, w, h);
        ctx.restore();
      } catch {
        ctx.restore();
        drawImagePlaceholder(ctx, el, x, y, w, h);
      }
    } else {
      drawImagePlaceholder(ctx, el, x, y, w, h);
    }
  }

  ctx.restore();
}

function drawImagePlaceholder(ctx, el, x, y, w, h) {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, Math.max(1, w), Math.max(1, h), 6);
  ctx.fillStyle = BOARD_THEME.imagePlaceholderBg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = BOARD_THEME.imagePlaceholderBorder;
  ctx.setLineDash?.([6, 4]);
  ctx.stroke();

  // Minimal mountain/sun vector glyph inside placeholder
  if (w >= 40 && h >= 40) {
    ctx.setLineDash?.([]);
    const ix = x + w * 0.25;
    const iy = y + h * 0.28;
    const iw = w * 0.5;
    const ih = h * 0.36;
    ctx.beginPath();
    ctx.moveTo(ix, iy + ih);
    ctx.lineTo(ix + iw * 0.36, iy + ih * 0.35);
    ctx.lineTo(ix + iw * 0.62, iy + ih * 0.72);
    ctx.lineTo(ix + iw * 0.78, iy + ih * 0.5);
    ctx.lineTo(ix + iw, iy + ih);
    ctx.closePath();
    ctx.strokeStyle = BOARD_THEME.inkDim;
    ctx.lineWidth = 2;
    ctx.stroke();

    const rawLabel = nfc(el.name || el.fileId || 'IMAGE');
    const fs = clamp(Math.min(w, h) * 0.11, 11, 20);
    ctx.font = `600 ${Math.round(fs)}px ${BOARD_THEME.monoFont}`;
    ctx.fillStyle = BOARD_THEME.inkMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const label = truncateTextToWidth(ctx, rawLabel, Math.max(20, w - 16));
    ctx.fillText(label, x + w * 0.5, y + h * 0.72);
  }
  ctx.restore();
}

function drawDotGrid(ctx, width, height, viewX, viewY, zoom, gridSize) {
  if (
    !Number.isFinite(width) || !Number.isFinite(height)
    || width <= 0 || height <= 0
    || !Number.isFinite(viewX) || !Number.isFinite(viewY)
    || !Number.isFinite(zoom) || zoom <= 0
  ) {
    return;
  }
  const step = Math.max(8, finiteOr(gridSize, 20));
  let worldStep = step;
  if (!Number.isFinite(worldStep) || worldStep <= 0) return;

  let guard = 0;
  while (worldStep * zoom < 18) {
    worldStep *= 2;
    if (!Number.isFinite(worldStep) || worldStep <= 0 || ++guard > 64) return;
  }
  const screenStep = worldStep * zoom;
  if (!Number.isFinite(screenStep) || screenStep < 10) return;

  let startWorldX = Math.floor((-viewX / zoom) / worldStep) * worldStep;
  let endWorldX = Math.ceil(((width - viewX) / zoom) / worldStep) * worldStep;
  let startWorldY = Math.floor((-viewY / zoom) / worldStep) * worldStep;
  let endWorldY = Math.ceil(((height - viewY) / zoom) / worldStep) * worldStep;

  if (
    !Number.isFinite(startWorldX) || !Number.isFinite(endWorldX)
    || !Number.isFinite(startWorldY) || !Number.isFinite(endWorldY)
  ) {
    return;
  }
  if (startWorldX + worldStep === startWorldX || startWorldY + worldStep === startWorldY) {
    return;
  }

  let countX = Math.floor((endWorldX - startWorldX) / worldStep) + 1;
  let countY = Math.floor((endWorldY - startWorldY) / worldStep) + 1;
  if (!Number.isFinite(countX) || !Number.isFinite(countY) || countX <= 0 || countY <= 0) {
    return;
  }
  if (countX * countY > MAX_GRID_DOTS) {
    const scaleFactor = Math.ceil(Math.sqrt((countX * countY) / MAX_GRID_DOTS));
    worldStep *= scaleFactor;
    if (!Number.isFinite(worldStep) || worldStep <= 0) return;
    startWorldX = Math.floor((-viewX / zoom) / worldStep) * worldStep;
    endWorldX = Math.ceil(((width - viewX) / zoom) / worldStep) * worldStep;
    startWorldY = Math.floor((-viewY / zoom) / worldStep) * worldStep;
    endWorldY = Math.ceil(((height - viewY) / zoom) / worldStep) * worldStep;
    if (startWorldX + worldStep === startWorldX || startWorldY + worldStep === startWorldY) {
      return;
    }
  }

  const r = zoom >= 0.6 ? 1.25 : 1.0;
  ctx.save();
  ctx.fillStyle = BOARD_THEME.gridDot;
  let drawn = 0;
  for (let wx = startWorldX; wx <= endWorldX && drawn < MAX_GRID_DOTS; wx += worldStep) {
    const sx = wx * zoom + viewX;
    for (let wy = startWorldY; wy <= endWorldY && drawn < MAX_GRID_DOTS; wy += worldStep) {
      const sy = wy * zoom + viewY;
      ctx.fillRect(sx - r * 0.5, sy - r * 0.5, r, r);
      drawn += 1;
      if (wy + worldStep === wy) break;
    }
    if (wx + worldStep === wx) break;
  }
  ctx.restore();
}

/**
 * Render an Excalidraw v2 storyboard document onto a Canvas2D context.
 */
export function renderBoardCanvas(ctx, doc, options = {}) {
  if (!ctx || typeof ctx !== 'object') {
    throw new TypeError('renderBoardCanvas requires a valid Canvas2D rendering context');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const width = Math.max(1, Math.round(finiteOr(opts.width, 1280)));
  const height = Math.max(1, Math.round(finiteOr(opts.height, 720)));
  const padding = Math.max(0, finiteOr(opts.padding, 48));
  const showGrid = opts.showGrid !== false;
  const showSafeMargins = opts.showSafeMargins !== false;
  const showDraftBadges = opts.showDraftBadges !== false;
  const showSelectionOverlay = opts.showSelectionOverlay !== false;
  const images = opts.images ?? null;

  const selectedSet = opts.selectedIds instanceof Set
    ? opts.selectedIds
    : (Array.isArray(opts.selectedIds) ? new Set(opts.selectedIds.map((s) => nfc(s))) : new Set());
  const hoverId = typeof opts.hoverId === 'string' && opts.hoverId.trim() ? nfc(opts.hoverId).trim() : null;

  const bg = typeof doc?.appState?.viewBackgroundColor === 'string' && doc.appState.viewBackgroundColor.trim()
    ? doc.appState.viewBackgroundColor
    : BOARD_THEME.bg;

  // Compute viewport transform (explicit override OR fit frameRef/boardBounds)
  let viewX = 0;
  let viewY = 0;
  let zoom = 1;
  let targetBounds = null;
  let targetFrame = null;

  const rawFrameRef = opts.frameRef;
  if (rawFrameRef !== undefined && rawFrameRef !== null && rawFrameRef !== '' && rawFrameRef !== 'all') {
    const fb = computeFrameBounds(doc, rawFrameRef);
    if (!fb) {
      throw new Error(`Storyboard frame not found: "${String(rawFrameRef)}"`);
    }
    targetFrame = fb.frame;
    if (!opts.viewTransform || typeof opts.viewTransform !== 'object') {
      const innerW = Math.max(1, width - padding * 2);
      const innerH = Math.max(1, height - padding * 2);
      let estZoom = Math.max(0.02, Math.min(innerW / Math.max(1, fb.width), innerH / Math.max(1, fb.height)));
      // 2-pass convergence so dynamic frame header badge strictly fits inside viewport
      for (let pass = 0; pass < 2; pass++) {
        const reserve = getFrameHeaderLayout(estZoom).totalReserve;
        targetBounds = { x: fb.x, y: fb.y - reserve, width: fb.width, height: fb.height + reserve };
        estZoom = Math.max(0.02, Math.min(innerW / Math.max(1, targetBounds.width), innerH / Math.max(1, targetBounds.height)));
      }
      zoom = estZoom;
      viewX = width * 0.5 - (targetBounds.x + targetBounds.width * 0.5) * zoom;
      viewY = height * 0.5 - (targetBounds.y + targetBounds.height * 0.5) * zoom;
    }
  }

  if (opts.viewTransform && typeof opts.viewTransform === 'object') {
    viewX = finiteOr(opts.viewTransform.x, 0);
    viewY = finiteOr(opts.viewTransform.y, 0);
    zoom = Math.max(0.02, finiteOr(opts.viewTransform.zoom, 1));
  } else if (!targetFrame) {
    const innerW = Math.max(1, width - padding * 2);
    const innerH = Math.max(1, height - padding * 2);
    let estBounds = computeBoardBounds(doc, { headerReserve: 0 });
    let estZoom = Math.max(0.02, Math.min(innerW / Math.max(1, estBounds.width), innerH / Math.max(1, estBounds.height)));
    for (let pass = 0; pass < 2; pass++) {
      const reserve = getFrameHeaderLayout(estZoom).totalReserve;
      estBounds = computeBoardBounds(doc, { headerReserve: reserve });
      estZoom = Math.max(0.02, Math.min(innerW / Math.max(1, estBounds.width), innerH / Math.max(1, estBounds.height)));
    }
    targetBounds = estBounds;
    zoom = estZoom;
    viewX = width * 0.5 - (targetBounds.x + targetBounds.width * 0.5) * zoom;
    viewY = height * 0.5 - (targetBounds.y + targetBounds.height * 0.5) * zoom;
  }

  // 1. Background
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2. Dot grid in screen space aligned to world coordinates
  if (showGrid && doc?.appState?.gridSize !== null) {
    drawDotGrid(ctx, width, height, viewX, viewY, zoom, doc?.appState?.gridSize ?? 20);
  }

  // 3. Elements in world coordinates (frames first, then foreground elements)
  ctx.save();
  ctx.translate(viewX, viewY);
  ctx.scale(zoom, zoom);

  const elements = getActiveElements(doc);
  const frameList = resolveFrameList(doc);
  const frameIndexMap = new Map(frameList.map((f) => [f.id, f.index]));

  const frameElements = [];
  const otherElements = [];
  const targetFrameId = targetFrame ? nfc(targetFrame.id) : null;
  for (const el of elements) {
    if (el.type === 'frame') {
      if (targetFrameId && nfc(el.id) !== targetFrameId) continue;
      frameElements.push(el);
    } else {
      if (targetFrameId && el.frameId && nfc(el.frameId) !== targetFrameId) continue;
      otherElements.push(el);
    }
  }

  // Draw frame cards (header badge stays outside interior clip!)
  for (const el of frameElements) {
    drawElement(ctx, el, { frameIndexMap, showSafeMargins, images, zoom });
  }

  // Clip foreground elements & overlays to target frame bounds when capturing a single frame
  const hasClip = Boolean(targetFrame && typeof ctx.clip === 'function');
  if (hasClip) {
    ctx.save();
    const fx = targetFrame.x;
    const fy = targetFrame.y;
    const fw = targetFrame.width;
    const fh = targetFrame.height;
    const fa = finiteOr(targetFrame.angle, 0);
    if (fa !== 0) {
      ctx.translate(fx + fw * 0.5, fy + fh * 0.5);
      ctx.rotate(fa);
      ctx.translate(-(fx + fw * 0.5), -(fy + fh * 0.5));
    }
    ctx.beginPath();
    ctx.rect(fx, fy, fw, fh);
    ctx.clip();
  }

  for (const el of otherElements) {
    drawElement(ctx, el, { frameIndexMap, showSafeMargins, images, zoom });
  }

  // 4. Draft highlights & AI pill badges
  if (showDraftBadges) {
    const visibleForOverlays = targetFrameId
      ? otherElements
      : [...frameElements, ...otherElements];
    for (const el of visibleForOverlays) {
      if (el.customData?.fremionBoard?.draft === true) {
        drawDraftOverlay(ctx, el, zoom);
      }
    }
  }

  // 5. Optional selection / hover overlay hook for W11-M2 interactive canvas
  if (showSelectionOverlay && (selectedSet.size > 0 || hoverId)) {
    const visibleForSelect = targetFrameId
      ? [...frameElements, ...otherElements]
      : elements;
    for (const el of visibleForSelect) {
      const elId = nfc(el.id);
      const isSelected = selectedSet.has(elId);
      const isHovered = hoverId !== null && elId === hoverId && !isSelected;
      if (isSelected || isHovered) {
        drawSelectionOverlayBox(ctx, el, { isSelected, isHovered, zoom });
      }
    }
  }

  if (hasClip) {
    ctx.restore();
  }

  // Draw draft badge for the target frame itself outside clip if it is a draft
  if (targetFrameId && showDraftBadges) {
    for (const el of frameElements) {
      if (el.customData?.fremionBoard?.draft === true) {
        drawDraftOverlay(ctx, el, zoom);
      }
    }
  }

  ctx.restore();
  ctx.restore();

  return {
    width,
    height,
    zoom,
    viewX,
    viewY,
    frameCount: frameList.length,
    elementCount: elements.length,
    bounds: targetBounds,
  };
}

export default {
  BOARD_THEME,
  getFrameHeaderLayout,
  resolveFrameList,
  computeFrameBounds,
  computeBoardBounds,
  renderBoardCanvas,
};
