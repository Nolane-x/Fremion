/**
 * Browser-Safe Obsidian Editorial Kit & MIT SVG Icon Primitives
 * - EditorialCallout, LowerThird, CitationBadge, SourceWatermark, SvgIcon, EditorialKit
 * - 100% Pure-JS ESM: zero static node:* imports, zero unseeded randomness, zero wall-clock timers, zero banned serif fallbacks
 * - First-class Vietnamese NFC normalization & grapheme-safe wrapping
 * - Center-origin getLocalBounds(), getAnalyticalBounds(), and world-space getAuditSubBounds()
 */

import { Node, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { VectorPath, parseSvgPath } from './vector-path.js';
import { normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';

const KAPPA = 4 * (Math.SQRT2 - 1) / 3;
const ZERO_WIDTH_RE = /^[\u200B-\u200D\uFEFF]+$/;

const EDITORIAL_SERIF_FALLBACK = '"Newsreader", "Times New Roman", "Be Vietnam Pro", "Segoe UI", serif';
const SKETCH_FALLBACK = '"Playpen Sans", "Be Vietnam Pro", "Segoe UI", cursive, sans-serif';

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function isRemoteUrl(src) {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  return /^(?:https?|wss?|ftp):\/\//i.test(s) || s.startsWith('//');
}

function assertSafeLocalRef(ref, label = 'SVG icon source') {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const s = ref.trim();
  if (isRemoteUrl(s)) {
    throw new Error(`${label} forbids remote URLs: ${s.slice(0, 120)}`);
  }
  if (s.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s)) {
    throw new Error(`${label} forbids path traversal: ${s.slice(0, 120)}`);
  }
  return s;
}

function resolveEditorialFont(fontFamily = 'sans') {
  if (!fontFamily || typeof fontFamily !== 'string') return TYPOGRAPHY.sans;
  const trimmed = fontFamily.trim();
  if (trimmed === 'editorialSerif' || trimmed === 'editorial' || trimmed === 'serif') {
    return TYPOGRAPHY.editorialSerif ?? EDITORIAL_SERIF_FALLBACK;
  }
  if (trimmed === 'sketch' || trimmed === 'hand') {
    return TYPOGRAPHY.sketch ?? SKETCH_FALLBACK;
  }
  return resolveFontFamily(trimmed);
}

function isMonoStack(fontFamily) {
  return /JetBrains Mono|Cascadia Code|Consolas|Courier New|\bmonospace\b/i.test(fontFamily);
}

function estimateGraphemeWidth(grapheme, fontSize, fontFamily, fontWeight) {
  if (!grapheme || ZERO_WIDTH_RE.test(grapheme)) return 0;
  const weightScale = (typeof fontWeight === 'number' ? fontWeight >= 600 : /bold|[6-9]00/i.test(String(fontWeight)))
    ? 1.04
    : 1.0;

  if (isMonoStack(fontFamily)) {
    return fontSize * 0.6 * weightScale;
  }

  const base = grapheme.normalize('NFD')[0] || grapheme[0];
  let factor;
  if (grapheme === ' ') {
    factor = 0.28;
  } else if (grapheme === '\t') {
    factor = 1.12;
  } else if ("ilIjtfr.,;:'\"!|()[]".includes(base)) {
    factor = 0.31;
  } else if ('mwMW@#%&QOGĐ'.includes(base)) {
    factor = 0.82;
  } else if (
    (base >= 'A' && base <= 'Z')
    || base === 'Đ' || base === 'Ă' || base === 'Â'
    || base === 'Ê' || base === 'Ô' || base === 'Ơ' || base === 'Ư'
  ) {
    factor = 0.64;
  } else if (base >= '0' && base <= '9') {
    factor = 0.56;
  } else {
    factor = 0.54;
  }
  return fontSize * factor * weightScale;
}

function getMeasureCtx(passedCtx = null) {
  if (passedCtx && typeof passedCtx.measureText === 'function') return passedCtx;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    const g = c?.getContext?.('2d');
    if (g && typeof g.measureText === 'function') return g;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const c = new OffscreenCanvas(1, 1);
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') return g;
    } catch {
      // Ignore OffscreenCanvas unavailability
    }
  }
  return null;
}

function measureLineWidth(str, fontSize, fontFamily, fontWeight = 400, fontStyle = 'normal', passedCtx = null) {
  const nfc = normalizeNfc(str);
  if (!nfc) return 0;
  const resolvedFamily = resolveEditorialFont(fontFamily);
  const mctx = getMeasureCtx(passedCtx);
  if (mctx) {
    mctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${resolvedFamily}`;
    if ('letterSpacing' in mctx) mctx.letterSpacing = '0px';
    const w = mctx.measureText(nfc)?.width;
    if (Number.isFinite(w)) return Math.max(0, w);
  }
  let total = 0;
  for (const g of segmentGraphemes(nfc)) {
    total += estimateGraphemeWidth(g, fontSize, resolvedFamily, fontWeight);
  }
  return Math.max(0, total);
}

function wrapTextLines(text, maxWidth, fontSize, fontFamily, fontWeight = 400, fontStyle = 'normal', passedCtx = null) {
  const nfc = normalizeNfc(text);
  if (!nfc) return [];
  const paragraphs = nfc.split(/\r\n|\r|\n/);
  const maxW = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Infinity;
  const lines = [];

  for (const para of paragraphs) {
    if (!para) {
      lines.push({ text: '', width: 0 });
      continue;
    }
    if (!Number.isFinite(maxW)) {
      lines.push({
        text: para,
        width: measureLineWidth(para, fontSize, fontFamily, fontWeight, fontStyle, passedCtx),
      });
      continue;
    }

    const tokens = [];
    for (const m of para.matchAll(/(\s+|\S+)/g)) {
      tokens.push(m[0]);
    }
    let current = '';

    const pushLine = (str) => {
      const trimmed = str.replace(/\s+$/, '');
      lines.push({
        text: trimmed,
        width: measureLineWidth(trimmed, fontSize, fontFamily, fontWeight, fontStyle, passedCtx),
      });
    };

    for (const tok of tokens) {
      const isWs = /^\s+$/.test(tok);
      if (current === '' && isWs) continue;
      const cand = current + tok;
      const candW = measureLineWidth(cand.replace(/\s+$/, ''), fontSize, fontFamily, fontWeight, fontStyle, passedCtx);
      if (candW <= maxW + 1e-6) {
        current = cand;
        continue;
      }
      if (current !== '') {
        pushLine(current);
        current = '';
        if (isWs) continue;
      }
      const tokW = measureLineWidth(tok, fontSize, fontFamily, fontWeight, fontStyle, passedCtx);
      if (tokW <= maxW + 1e-6) {
        current = tok;
      } else {
        let chunk = '';
        for (const g of segmentGraphemes(tok)) {
          const next = chunk + g;
          const nextW = measureLineWidth(next, fontSize, fontFamily, fontWeight, fontStyle, passedCtx);
          if (chunk !== '' && nextW > maxW + 1e-6) {
            pushLine(chunk);
            chunk = g;
          } else {
            chunk = next;
          }
        }
        current = chunk;
      }
    }
    if (current !== '') {
      pushLine(current);
    }
  }
  return lines;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = clamp(r, 0, Math.min(w, h) * 0.5);
  ctx.beginPath();
  if (rad <= 0.5) {
    ctx.rect(x, y, w, h);
    return;
  }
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

function transformBoxToWorld(box, worldMat) {
  const p1 = transformPoint(worldMat, box.x, box.y);
  const p2 = transformPoint(worldMat, box.x + box.width, box.y);
  const p3 = transformPoint(worldMat, box.x + box.width, box.y + box.height);
  const p4 = transformPoint(worldMat, box.x, box.y + box.height);
  const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
  const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
  const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
  const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
  return {
    x: normZero(minX),
    y: normZero(minY),
    width: normZero(Math.max(0, maxX - minX)),
    height: normZero(Math.max(0, maxY - minY)),
  };
}

// ---------------------------------------------------------------------------
// SVG Icon Parsing, Offline Loading & SvgIcon Node Primitive
// ---------------------------------------------------------------------------

function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function parsePointsList(raw) {
  const nums = String(raw ?? '')
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) {
      pts.push({ x: nums[i], y: nums[i + 1] });
    }
  }
  return pts;
}

function buildEllipseSegments(cx, cy, rx, ry) {
  if (!(rx > 0) || !(ry > 0)) return [];
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    [{ x: cx + rx, y: cy }, { x: cx + rx, y: cy + ky }, { x: cx + kx, y: cy + ry }, { x: cx, y: cy + ry }],
    [{ x: cx, y: cy + ry }, { x: cx - kx, y: cy + ry }, { x: cx - rx, y: cy + ky }, { x: cx - rx, y: cy }],
    [{ x: cx - rx, y: cy }, { x: cx - rx, y: cy - ky }, { x: cx - kx, y: cy - ry }, { x: cx, y: cy - ry }],
    [{ x: cx, y: cy - ry }, { x: cx + kx, y: cy - ry }, { x: cx + rx, y: cy - ky }, { x: cx + rx, y: cy }],
  ];
}

function transformSegmentsToCenteredSize(segments, viewBox, targetSize) {
  const scale = targetSize / Math.max(viewBox.width, viewBox.height);
  const cx = viewBox.minX + viewBox.width * 0.5;
  const cy = viewBox.minY + viewBox.height * 0.5;
  const mapPt = (p) => ({
    x: normZero((p.x - cx) * scale),
    y: normZero((p.y - cy) * scale),
  });
  return segments.map((seg) => [mapPt(seg[0]), mapPt(seg[1]), mapPt(seg[2]), mapPt(seg[3])]);
}

function decodeDataSvgUrl(src) {
  const comma = src.indexOf(',');
  if (comma === -1) {
    throw new SyntaxError('Invalid data:image/svg+xml URL');
  }
  const header = src.slice(0, comma).toLowerCase();
  const payload = src.slice(comma + 1);
  if (header.includes(';base64')) {
    if (typeof globalThis.Buffer === 'function') {
      return globalThis.Buffer.from(payload, 'base64').toString('utf8');
    }
    if (typeof atob === 'function') {
      const bin = atob(payload);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(u8);
    }
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

function resolveNodeIconCandidatePaths(iconOrPath) {
  const pathMod = process.getBuiltinModule?.('node:path');
  const urlMod = process.getBuiltinModule?.('node:url');
  const trimmed = String(iconOrPath).trim();
  const candidates = [];

  if (pathMod?.isAbsolute?.(trimmed)) {
    candidates.push(trimmed);
  }

  const clean = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const relPath = clean.endsWith('.svg') ? clean : `assets/icons/${clean}.svg`;

  if (pathMod?.resolve) {
    candidates.push(pathMod.resolve(process.cwd(), relPath));
  }
  if (urlMod?.fileURLToPath) {
    try {
      candidates.push(urlMod.fileURLToPath(new URL(`../../${relPath}`, import.meta.url)));
    } catch {
      // ignore invalid URL resolution
    }
  }
  candidates.push(relPath);
  return [...new Set(candidates)];
}

/**
 * Parse an SVG markup string or raw SVG `d` path string into centered VectorPath geometry.
 */
export function parseSvgIcon(svgOrPathString, opts = {}) {
  if (typeof svgOrPathString !== 'string' || svgOrPathString.trim().length === 0) {
    throw new TypeError('parseSvgIcon requires a non-empty SVG string or path d string');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const size = safeOpts.size ?? 24;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    throw new RangeError(`parseSvgIcon size must be > 0, got ${size}`);
  }

  const trimmed = svgOrPathString.trim();
  if (/<\s*(script|foreignObject|image)\b/i.test(trimmed)) {
    throw new Error('parseSvgIcon forbids <script>, <foreignObject>, and <image> elements');
  }
  if (/\b(?:xlink:)?href\s*=\s*(['"])\s*(?:https?:|wss?:|ftp:|\/\/)/i.test(trimmed)) {
    throw new Error('parseSvgIcon forbids external href URLs');
  }

  // Raw path `d` string shorthand
  if (!trimmed.startsWith('<')) {
    const parsed = parseSvgPath(trimmed);
    const viewBox = { minX: 0, minY: 0, width: 24, height: 24 };
    return {
      viewBox,
      strokeWidth: 1.5,
      size,
      paths: parsed.segments.length > 0
        ? [{
            segments: transformSegmentsToCenteredSize(parsed.segments, viewBox, size),
            subpathBreaks: parsed.subpathBreaks,
            closedSubpaths: parsed.closedSubpaths,
            fill: null,
            stroke: 'currentColor',
            strokeWidth: 1.5,
          }]
        : [],
    };
  }

  const svgTagMatch = trimmed.match(/<svg\b([^>]*)>/i);
  if (!svgTagMatch) {
    throw new SyntaxError('parseSvgIcon expected an <svg> root element');
  }
  const svgAttrs = parseXmlAttrs(svgTagMatch[1]);

  let viewBox = { minX: 0, minY: 0, width: 24, height: 24 };
  if (svgAttrs.viewbox) {
    const parts = svgAttrs.viewbox.trim().split(/[\s,]+/).map(Number);
    if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) {
      throw new SyntaxError(`Invalid SVG viewBox "${svgAttrs.viewbox}"`);
    }
    viewBox = { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] };
  } else if (svgAttrs.width && svgAttrs.height) {
    const w = parseFloat(svgAttrs.width);
    const h = parseFloat(svgAttrs.height);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      viewBox = { minX: 0, minY: 0, width: w, height: h };
    }
  }

  const rootStrokeWidth = Number.isFinite(Number(svgAttrs['stroke-width']))
    ? Math.max(0, Number(svgAttrs['stroke-width']))
    : 1.5;
  const rootFill = svgAttrs.fill && svgAttrs.fill !== 'none' ? svgAttrs.fill : null;
  const rootStroke = svgAttrs.stroke === 'none' ? null : (svgAttrs.stroke ?? 'currentColor');

  const elemRe = /<(path|circle|ellipse|rect|line|polyline|polygon)\b([^>]*)\/?>/gi;
  const paths = [];
  let match;
  while ((match = elemRe.exec(trimmed)) !== null) {
    const tag = match[1].toLowerCase();
    const attrs = parseXmlAttrs(match[2]);
    let segs = [];
    let subpathBreaks = [];
    let closedSubpaths = [];

    if (tag === 'path' && attrs.d) {
      const parsed = parseSvgPath(attrs.d);
      segs = parsed.segments;
      subpathBreaks = parsed.subpathBreaks;
      closedSubpaths = parsed.closedSubpaths;
    } else if (tag === 'circle') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const r = Number(attrs.r ?? 0);
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r) && r > 0) {
        const vp = VectorPath.circle(cx, cy, r);
        segs = vp.segments;
        subpathBreaks = vp.subpathBreaks;
        closedSubpaths = vp.closedSubpaths;
      }
    } else if (tag === 'ellipse') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const rx = Number(attrs.rx ?? 0);
      const ry = Number(attrs.ry ?? 0);
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(rx) && Number.isFinite(ry)) {
        segs = buildEllipseSegments(cx, cy, rx, ry);
        if (segs.length > 0) {
          subpathBreaks = [0];
          closedSubpaths = [true];
        }
      }
    } else if (tag === 'rect') {
      const x = Number(attrs.x ?? 0);
      const y = Number(attrs.y ?? 0);
      const w = Number(attrs.width ?? 0);
      const h = Number(attrs.height ?? 0);
      const rx = Number(attrs.rx ?? attrs.ry ?? 0);
      if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) {
        const vp = VectorPath.rect(x, y, w, h, { rx: Number.isFinite(rx) ? rx : 0 });
        segs = vp.segments;
        subpathBreaks = vp.subpathBreaks;
        closedSubpaths = vp.closedSubpaths;
      }
    } else if (tag === 'line') {
      const x1 = Number(attrs.x1 ?? 0);
      const y1 = Number(attrs.y1 ?? 0);
      const x2 = Number(attrs.x2 ?? 0);
      const y2 = Number(attrs.y2 ?? 0);
      if ([x1, y1, x2, y2].every(Number.isFinite)) {
        const vp = VectorPath.line(x1, y1, x2, y2);
        segs = vp.segments;
        subpathBreaks = vp.subpathBreaks;
        closedSubpaths = vp.closedSubpaths;
      }
    } else if (tag === 'polyline' || tag === 'polygon') {
      const pts = parsePointsList(attrs.points);
      if (pts.length >= 2) {
        const vp = VectorPath.fromPoints(pts, { closed: tag === 'polygon' });
        segs = vp.segments;
        subpathBreaks = vp.subpathBreaks;
        closedSubpaths = vp.closedSubpaths;
      }
    }

    if (segs.length === 0) continue;

    const elemFill = attrs.fill !== undefined
      ? (attrs.fill === 'none' ? null : attrs.fill)
      : rootFill;
    const elemStroke = attrs.stroke !== undefined
      ? (attrs.stroke === 'none' ? null : attrs.stroke)
      : rootStroke;
    const elemStrokeWidth = attrs['stroke-width'] !== undefined && Number.isFinite(Number(attrs['stroke-width']))
      ? Math.max(0, Number(attrs['stroke-width']))
      : rootStrokeWidth;

    paths.push({
      segments: transformSegmentsToCenteredSize(segs, viewBox, size),
      subpathBreaks,
      closedSubpaths,
      fill: elemFill,
      stroke: elemStroke,
      strokeWidth: elemStrokeWidth,
    });
  }

  return {
    viewBox,
    strokeWidth: rootStrokeWidth,
    size,
    paths,
  };
}

/**
 * Load and parse an offline SVG icon from AssetRegistry, local assets/icons/*.svg, data: URL, or inline markup.
 * Strictly rejects remote URLs and missing files.
 */
export async function loadSvgIcon(iconOrPath, opts = {}) {
  const ref = assertSafeLocalRef(iconOrPath, 'loadSvgIcon source');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};

  if (ref.startsWith('<')) {
    return parseSvgIcon(ref, safeOpts);
  }
  if (ref.startsWith('data:image/svg+xml')) {
    return parseSvgIcon(decodeDataSvgUrl(ref), safeOpts);
  }

  let resolvedRef = ref;
  const registry = safeOpts.registry ?? null;
  if (registry && typeof registry.resolve === 'function') {
    if (!registry.manifest && typeof registry.load === 'function') {
      await registry.load();
    }
    const idCandidate = ref.startsWith('icon/') ? ref : `icon/${ref.replace(/^assets\/icons\//, '').replace(/\.svg$/i, '')}`;
    if (typeof registry.has === 'function' && registry.has(idCandidate)) {
      resolvedRef = registry.resolve(idCandidate);
    } else if (typeof registry.has === 'function' && registry.has(ref)) {
      resolvedRef = registry.resolve(ref);
    }
  }
  assertSafeLocalRef(resolvedRef, 'loadSvgIcon resolved path');

  const fsPromises = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs/promises') : null;
  if (fsPromises && typeof fsPromises.readFile === 'function') {
    const candidates = resolveNodeIconCandidatePaths(resolvedRef);
    for (const filePath of candidates) {
      try {
        const svgText = await fsPromises.readFile(filePath, 'utf8');
        return parseSvgIcon(svgText, safeOpts);
      } catch (err) {
        if (err?.code === 'ENOENT') continue;
        throw err;
      }
    }
    throw new Error(`Missing local SVG icon file: ${resolvedRef}`);
  }

  const fetchFn = safeOpts.fetchFn ?? globalThis.fetch?.bind(globalThis);
  if (typeof fetchFn !== 'function') {
    throw new Error(`loadSvgIcon requires fetch or Node fs to load "${resolvedRef}"`);
  }
  const url = resolvedRef.startsWith('/') ? resolvedRef : (resolvedRef.endsWith('.svg') ? `/${resolvedRef}` : `/assets/icons/${resolvedRef}.svg`);
  const res = await fetchFn(url);
  if (!res || !res.ok) {
    throw new Error(`Failed loading SVG icon "${url}" (status ${res?.status ?? 'unknown'})`);
  }
  const svgText = await res.text();
  return parseSvgIcon(svgText, safeOpts);
}

/**
 * SvgIcon Primitive extending Node with VectorPath conversion & drawProgress stroke-reveal support.
 */
export class SvgIcon extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'svg_icon', ...safeOpts });

    const size = safeOpts.size ?? 32;
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      throw new RangeError(`SvgIcon size must be a finite number > 0, got ${size}`);
    }
    this.size = size;

    const drawProgress = safeOpts.drawProgress ?? 1;
    if (typeof drawProgress !== 'number' || !Number.isFinite(drawProgress) || drawProgress < 0 || drawProgress > 1) {
      throw new RangeError(`SvgIcon drawProgress must be in [0, 1], got ${drawProgress}`);
    }
    this.drawProgress = drawProgress;

    if (safeOpts.strokeWidth !== undefined && safeOpts.strokeWidth !== null) {
      if (typeof safeOpts.strokeWidth !== 'number' || !Number.isFinite(safeOpts.strokeWidth) || safeOpts.strokeWidth < 0) {
        throw new RangeError(`SvgIcon strokeWidth must be null or >= 0, got ${safeOpts.strokeWidth}`);
      }
    }
    this.strokeWidth = safeOpts.strokeWidth ?? null;
    this.color = safeOpts.color ?? PALETTE.inkPure;
    this.fill = safeOpts.fill ?? null;
    this.label = normalizeNfc(safeOpts.label ?? '');
    this._registry = safeOpts.registry ?? null;
    this._fetchFn = safeOpts.fetchFn ?? null;

    const rawSource = safeOpts.svg ?? safeOpts.src ?? safeOpts.icon ?? safeOpts.name ?? safeOpts.d ?? null;
    this.icon = typeof safeOpts.icon === 'string' ? normalizeNfc(safeOpts.icon) : (typeof safeOpts.name === 'string' ? normalizeNfc(safeOpts.name) : null);
    this.src = typeof safeOpts.src === 'string' ? safeOpts.src : (typeof rawSource === 'string' ? rawSource : '');

    this._parsedIcon = null;
    this._ready = false;
    this._loadError = null;
    this._readyPromise = Promise.resolve(this);
    this._renderGate = safeOpts.renderGate ?? null;

    if (rawSource !== null && rawSource !== undefined) {
      if (typeof rawSource !== 'string' || rawSource.trim().length === 0) {
        throw new TypeError('SvgIcon icon/src must be a non-empty string when provided');
      }
      assertSafeLocalRef(rawSource, 'SvgIcon source');
      this._initSource(rawSource.trim(), Boolean(safeOpts.d && !safeOpts.svg && !safeOpts.src && !safeOpts.icon && !safeOpts.name));
    } else {
      this._ready = true;
    }

    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  _initSource(ref, isRawD = false) {
    if (isRawD || ref.startsWith('<')) {
      this._parsedIcon = parseSvgIcon(ref, { size: this.size });
      this._ready = true;
      return;
    }
    if (ref.startsWith('data:image/svg+xml')) {
      this._parsedIcon = parseSvgIcon(decodeDataSvgUrl(ref), { size: this.size });
      this._ready = true;
      return;
    }

    // Synchronous Node fs attempt when running in Node (allows immediate bounds/draw)
    const fsSync = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs') : null;
    if (fsSync && typeof fsSync.readFileSync === 'function') {
      let resolvedRef = ref;
      if (this._registry?.manifest && typeof this._registry.resolve === 'function') {
        const idCandidate = ref.startsWith('icon/') ? ref : `icon/${ref.replace(/^assets\/icons\//, '').replace(/\.svg$/i, '')}`;
        if (this._registry.has(idCandidate)) {
          resolvedRef = this._registry.resolve(idCandidate);
        } else if (this._registry.has(ref)) {
          resolvedRef = this._registry.resolve(ref);
        }
      }
      const candidates = resolveNodeIconCandidatePaths(resolvedRef);
      for (const filePath of candidates) {
        try {
          const svgText = fsSync.readFileSync(filePath, 'utf8');
          this._parsedIcon = parseSvgIcon(svgText, { size: this.size });
          this._ready = true;
          return;
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          this._loadError = err;
          this._readyPromise = Promise.reject(err);
          this._readyPromise.catch(() => {});
          return;
        }
      }
    }

    // Async fallback (Browser fetch, deferred AssetRegistry.load(), or missing file -> loud RenderGate error)
    this._readyPromise = loadSvgIcon(ref, {
      size: this.size,
      registry: this._registry,
      fetchFn: this._fetchFn,
    }).then(
      (parsed) => {
        this._parsedIcon = parsed;
        this._ready = true;
        return this;
      },
      (err) => {
        this._loadError = err;
        throw err;
      }
    );
    this._readyPromise.catch(() => {});
  }

  whenReady() {
    return this._readyPromise;
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    if (this._ready && !this._loadError) return this;
    const handle = renderGate.delayRender(`svg_icon_${this.id}`);
    this._readyPromise.then(
      () => renderGate.continueRender(handle),
      (err) => renderGate.cancelRender(err)
    );
    return this;
  }

  _effectiveStrokeWidth() {
    if (this.strokeWidth !== null && this.strokeWidth !== undefined) {
      return this.strokeWidth;
    }
    const base = this._parsedIcon?.strokeWidth ?? 1.5;
    const vbMax = this._parsedIcon
      ? Math.max(this._parsedIcon.viewBox.width, this._parsedIcon.viewBox.height)
      : 24;
    return base * (this.size / Math.max(1, vbMax));
  }

  toVectorPaths() {
    if (!this._parsedIcon || this._parsedIcon.paths.length === 0) return [];
    const scaleFactor = this.size / Math.max(1e-6, this._parsedIcon.size);
    const defaultSw = this._effectiveStrokeWidth();
    const prog = clamp(Number(this.drawProgress ?? 1), 0, 1);

    return this._parsedIcon.paths.map((p) => {
      const segs = scaleFactor === 1
        ? p.segments
        : p.segments.map((seg) => seg.map((pt) => ({ x: pt.x * scaleFactor, y: pt.y * scaleFactor })));
      const stroke = p.stroke === null ? null : (p.stroke === 'currentColor' ? this.color : (this.color ?? p.stroke));
      const fill = this.fill !== null ? this.fill : (p.fill === 'currentColor' ? this.color : p.fill);
      return new VectorPath({
        segments: segs,
        subpathBreaks: p.subpathBreaks,
        closedSubpaths: p.closedSubpaths,
        stroke,
        strokeWidth: this.strokeWidth !== null ? this.strokeWidth : defaultSw,
        fill,
        drawProgress: prog,
        lineCap: 'round',
        lineJoin: 'round',
      });
    });
  }

  getLocalBounds() {
    const pad = this._effectiveStrokeWidth() * 0.5;
    const span = this.size + pad * 2;
    return {
      x: normZero(-this.size * 0.5 - pad),
      y: normZero(-this.size * 0.5 - pad),
      width: normZero(span),
      height: normZero(span),
    };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const lb = this.getLocalBounds();
    const wb = transformBoxToWorld(lb, this.getWorldMatrix());
    return [{
      id: `${this.id}_icon`,
      kind: 'icon',
      ...(this.label ? { label: this.label } : {}),
      ...wb,
    }];
  }

  draw(ctx) {
    const paths = this.toVectorPaths();
    for (const vp of paths) {
      vp.draw(ctx);
    }
  }
}

// ---------------------------------------------------------------------------
// EditorialCallout
// ---------------------------------------------------------------------------

export class EditorialCallout extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'ed_callout', ...safeOpts });

    this.kicker = normalizeNfc(safeOpts.kicker ?? '');
    this.title = normalizeNfc(safeOpts.title ?? '');
    this.body = normalizeNfc(safeOpts.body ?? '');

    const width = safeOpts.width ?? 560;
    const padding = safeOpts.padding ?? 24;
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw new RangeError(`EditorialCallout width must be > 0, got ${width}`);
    }
    if (typeof padding !== 'number' || !Number.isFinite(padding) || padding < 0) {
      throw new RangeError(`EditorialCallout padding must be >= 0, got ${padding}`);
    }
    this.width = width;
    this.padding = padding;
    this.accentWidth = Number.isFinite(Number(safeOpts.accentWidth)) ? Math.max(0, Number(safeOpts.accentWidth)) : 3;

    this.accentColor = safeOpts.accentColor ?? PALETTE.accentAmber;
    this.bgColor = safeOpts.bgColor ?? PALETTE.bgElevated;
    this.borderColor = safeOpts.borderColor ?? PALETTE.inkFaint;
    this.dividerColor = safeOpts.dividerColor ?? PALETTE.inkDim;
    this.kickerColor = safeOpts.kickerColor ?? PALETTE.inkMuted;
    this.titleColor = safeOpts.titleColor ?? PALETTE.inkPure;
    this.textColor = safeOpts.textColor ?? PALETTE.ink;

    this.kickerFontFamily = safeOpts.kickerFontFamily ?? 'mono';
    this.titleFontFamily = safeOpts.titleFontFamily ?? 'editorialSerif';
    this.bodyFontFamily = safeOpts.bodyFontFamily ?? 'sans';

    this.kickerFontSize = Number.isFinite(Number(safeOpts.kickerFontSize)) ? Math.max(8, Number(safeOpts.kickerFontSize)) : 15;
    this.titleFontSize = Number.isFinite(Number(safeOpts.titleFontSize)) ? Math.max(10, Number(safeOpts.titleFontSize)) : 30;
    this.bodyFontSize = Number.isFinite(Number(safeOpts.bodyFontSize)) ? Math.max(10, Number(safeOpts.bodyFontSize)) : 20;
    this.align = safeOpts.align === 'center' || safeOpts.align === 'right' ? safeOpts.align : 'left';
    this.revealProgress = Number.isFinite(Number(safeOpts.revealProgress)) ? clamp(Number(safeOpts.revealProgress), 0, 1) : 1;

    this._registry = safeOpts.registry ?? null;
    this._renderGate = safeOpts.renderGate ?? null;
    this.icon = safeOpts.icon ?? null;
    this._iconNode = null;
    if (this.icon instanceof SvgIcon) {
      this._iconNode = this.icon;
    } else if (typeof this.icon === 'string' && this.icon.trim()) {
      this._iconNode = new SvgIcon({
        icon: this.icon,
        registry: this._registry,
        size: Math.max(16, Math.round(this.kickerFontSize * 1.2)),
        color: this.accentColor,
        renderGate: this._renderGate,
      });
    }
  }

  _computeLayout(passedCtx = null) {
    const pad = this.padding;
    const accentPad = this.accentWidth > 0 ? this.accentWidth + 12 : 0;
    const innerLeftOffset = pad + accentPad;
    const innerW = Math.max(40, this.width - innerLeftOffset - pad);

    const iconSize = this._iconNode ? this._iconNode.size : 0;
    const iconGap = this._iconNode ? 8 : 0;

    const kickerDisplay = this.kicker ? this.kicker.toLocaleUpperCase('vi-VN').normalize('NFC') : '';
    const kickerLines = kickerDisplay
      ? wrapTextLines(kickerDisplay, innerW - iconSize - iconGap, this.kickerFontSize, this.kickerFontFamily, 600, 'normal', passedCtx)
      : [];
    const kickerLineH = this.kickerFontSize * 1.25;

    const titleLines = this.title
      ? wrapTextLines(this.title, innerW, this.titleFontSize, this.titleFontFamily, 600, 'normal', passedCtx)
      : [];
    const titleLineH = this.titleFontSize * 1.25;

    const bodyLines = this.body
      ? wrapTextLines(this.body, innerW, this.bodyFontSize, this.bodyFontFamily, 400, 'normal', passedCtx)
      : [];
    const bodyLineH = this.bodyFontSize * 1.42;

    const hasHeader = kickerLines.length > 0 || Boolean(this._iconNode);
    const headerH = hasHeader ? Math.max(iconSize, kickerLines.length * kickerLineH) : 0;
    const titleH = titleLines.length * titleLineH;
    const hasDivider = (hasHeader || titleLines.length > 0) && bodyLines.length > 0;
    const bodyH = bodyLines.length * bodyLineH;

    let contentH = 0;
    if (hasHeader) contentH += headerH;
    if (titleH > 0) contentH += (contentH > 0 ? 8 : 0) + titleH;
    if (hasDivider) contentH += 12;
    if (bodyH > 0) contentH += (hasDivider ? 10 : (contentH > 0 ? 8 : 0)) + bodyH;

    const totalW = this.width;
    const totalH = Math.max(pad * 2 + 24, pad * 2 + contentH);
    const left = -totalW * 0.5;
    const top = -totalH * 0.5;
    const contentLeft = left + innerLeftOffset;

    const alignBoxX = (areaLeft, areaW, boxW) => {
      if (this.align === 'center') return areaLeft + Math.max(0, (areaW - boxW) * 0.5);
      if (this.align === 'right') return areaLeft + Math.max(0, areaW - boxW);
      return areaLeft;
    };

    let curY = top + pad;
    let iconBox = null;
    let kickerBox = null;
    if (hasHeader) {
      if (this._iconNode) {
        iconBox = {
          x: contentLeft,
          y: curY + (headerH - iconSize) * 0.5,
          width: iconSize,
          height: iconSize,
        };
      }
      if (kickerLines.length > 0) {
        const kw = kickerLines.reduce((m, l) => Math.max(m, l.width), 0);
        const kickerAreaLeft = contentLeft + (this._iconNode ? iconSize + iconGap : 0);
        const kickerAreaW = Math.max(0, innerW - (this._iconNode ? iconSize + iconGap : 0));
        kickerBox = {
          x: alignBoxX(kickerAreaLeft, kickerAreaW, kw),
          y: curY,
          width: kw,
          height: kickerLines.length * kickerLineH,
        };
      }
      curY += headerH;
    }

    let titleBox = null;
    if (titleLines.length > 0) {
      if (hasHeader) curY += 8;
      const tw = titleLines.reduce((m, l) => Math.max(m, l.width), 0);
      titleBox = {
        x: alignBoxX(contentLeft, innerW, tw),
        y: curY,
        width: tw,
        height: titleH,
      };
      curY += titleH;
    }

    let dividerY = null;
    if (hasDivider) {
      curY += 12;
      dividerY = curY;
      curY += 10;
    } else if (bodyLines.length > 0 && (hasHeader || titleLines.length > 0)) {
      curY += 8;
    }

    let bodyBox = null;
    if (bodyLines.length > 0) {
      const bw = bodyLines.reduce((m, l) => Math.max(m, l.width), 0);
      bodyBox = {
        x: alignBoxX(contentLeft, innerW, bw),
        y: curY,
        width: bw,
        height: bodyH,
      };
    }

    return {
      totalW,
      totalH,
      left,
      top,
      contentLeft,
      innerW,
      kickerDisplay,
      kickerLines,
      kickerLineH,
      kickerBox,
      iconBox,
      titleLines,
      titleLineH,
      titleBox,
      dividerY,
      bodyLines,
      bodyLineH,
      bodyBox,
    };
  }

  getLocalBounds() {
    const layout = this._computeLayout();
    return {
      x: normZero(-layout.totalW * 0.5),
      y: normZero(-layout.totalH * 0.5),
      width: normZero(layout.totalW),
      height: normZero(layout.totalH),
    };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001 || this.revealProgress <= 0.001) return [];
    const layout = this._computeLayout();
    const wm = this.getWorldMatrix();
    const out = [];
    if (layout.iconBox) {
      out.push({ id: `${this.id}_icon`, kind: 'icon', ...transformBoxToWorld(layout.iconBox, wm) });
    }
    if (layout.kickerBox) {
      out.push({ id: `${this.id}_kicker`, kind: 'text', label: layout.kickerDisplay, ...transformBoxToWorld(layout.kickerBox, wm) });
    }
    if (layout.titleBox) {
      out.push({ id: `${this.id}_title`, kind: 'text', label: this.title, ...transformBoxToWorld(layout.titleBox, wm) });
    }
    if (layout.bodyBox) {
      out.push({ id: `${this.id}_body`, kind: 'text', label: this.body, ...transformBoxToWorld(layout.bodyBox, wm) });
    }
    return out;
  }

  draw(ctx) {
    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (p <= 0.001) return;

    const layout = this._computeLayout(ctx);
    const { totalW, totalH, left, top, contentLeft, innerW } = layout;

    ctx.save();
    if (p < 1) {
      ctx.globalAlpha *= p;
      ctx.beginPath();
      ctx.rect(left, top, totalW, totalH * p);
      ctx.clip();
    }

    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(left, top, totalW, totalH);
    }

    if (this.borderColor) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, totalW - 1), Math.max(0, totalH - 1));
    }

    if (this.accentWidth > 0 && this.accentColor) {
      ctx.fillStyle = this.accentColor;
      ctx.fillRect(left, top, this.accentWidth, totalH);
    }

    if (this._iconNode && layout.iconBox) {
      ctx.save();
      ctx.translate(
        layout.iconBox.x + layout.iconBox.width * 0.5,
        layout.iconBox.y + layout.iconBox.height * 0.5
      );
      this._iconNode.draw(ctx);
      ctx.restore();
    }

    const drawLines = (lines, box, lineH, fontSize, fontFamily, fontWeight, color) => {
      if (!box || lines.length === 0 || typeof ctx.fillText !== 'function') return;
      ctx.font = `normal ${fontWeight} ${fontSize}px ${resolveEditorialFont(fontFamily)}`;
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      ctx.textAlign = this.align;
      const anchorX = this.align === 'center'
        ? box.x + box.width * 0.5
        : this.align === 'right'
          ? box.x + box.width
          : box.x;
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].text) continue;
        const cy = box.y + i * lineH + lineH * 0.5;
        ctx.fillText(lines[i].text, anchorX, cy);
      }
    };

    drawLines(
      layout.kickerLines,
      layout.kickerBox,
      layout.kickerLineH,
      this.kickerFontSize,
      this.kickerFontFamily,
      600,
      this.kickerColor
    );
    drawLines(
      layout.titleLines,
      layout.titleBox,
      layout.titleLineH,
      this.titleFontSize,
      this.titleFontFamily,
      600,
      this.titleColor
    );

    if (layout.dividerY !== null && this.dividerColor) {
      ctx.strokeStyle = this.dividerColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(contentLeft, layout.dividerY);
      ctx.lineTo(contentLeft + innerW, layout.dividerY);
      ctx.stroke();
    }

    drawLines(
      layout.bodyLines,
      layout.bodyBox,
      layout.bodyLineH,
      this.bodyFontSize,
      this.bodyFontFamily,
      400,
      this.textColor
    );

    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// LowerThird
// ---------------------------------------------------------------------------

export class LowerThird extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'lower_third', ...safeOpts });

    this.name = normalizeNfc(safeOpts.name ?? '');
    this.role = normalizeNfc(safeOpts.role ?? '');
    this.organization = normalizeNfc(safeOpts.organization ?? '');

    this.accentColor = safeOpts.accentColor ?? PALETTE.accentAmber;
    this.bgColor = safeOpts.bgColor ?? 'rgba(16, 16, 20, 0.92)';
    this.borderColor = safeOpts.borderColor ?? PALETTE.inkFaint;
    this.dividerColor = safeOpts.dividerColor ?? PALETTE.inkDim;
    this.nameColor = safeOpts.nameColor ?? PALETTE.inkPure;
    this.roleColor = safeOpts.roleColor ?? PALETTE.inkMuted;

    this.nameFontFamily = safeOpts.nameFontFamily ?? 'editorialSerif';
    this.roleFontFamily = safeOpts.roleFontFamily ?? 'sans';
    this.nameFontSize = Math.max(12, Number(safeOpts.nameFontSize ?? 32));
    this.roleFontSize = Math.max(10, Number(safeOpts.roleFontSize ?? 18));

    this.paddingX = Math.max(0, Number(safeOpts.paddingX ?? 24));
    this.paddingY = Math.max(0, Number(safeOpts.paddingY ?? 16));
    this.minWidth = Math.max(80, Number(safeOpts.minWidth ?? 340));
    this.maxWidth = Math.max(this.minWidth, Number(safeOpts.maxWidth ?? 760));
    this.accentWidth = Math.max(0, Number(safeOpts.accentWidth ?? 3));

    this.revealProgress = clamp(Number(safeOpts.revealProgress ?? 1), 0, 1);
    this.anchorSafe = Boolean(safeOpts.anchorSafe ?? true);
    this.hasTimelineRuler = Boolean(safeOpts.hasTimelineRuler ?? true);

    this._registry = safeOpts.registry ?? null;
    this._renderGate = safeOpts.renderGate ?? null;
    this.icon = safeOpts.icon ?? null;
    this._iconNode = null;
    if (this.icon instanceof SvgIcon) {
      this._iconNode = this.icon;
    } else if (typeof this.icon === 'string' && this.icon.trim()) {
      this._iconNode = new SvgIcon({
        icon: this.icon,
        registry: this._registry,
        size: Math.max(18, Math.round(this.nameFontSize * 0.78)),
        color: this.accentColor,
        renderGate: this._renderGate,
      });
    }

    this._autoCorner = Boolean(this.anchorSafe && safeOpts.x === undefined && safeOpts.y === undefined);
    if (this._autoCorner) {
      this.placeInSafeCorner();
    }
  }

  onTimelineEvaluate() {
    if (this._autoCorner) {
      this.placeInSafeCorner(this._stage ?? {});
    }
  }

  onBeforeRender(_t, stage) {
    if (this._autoCorner) {
      this.placeInSafeCorner(stage ?? this._stage ?? {});
    }
  }

  _getRoleDisplay() {
    if (this.role && this.organization) return `${this.role} · ${this.organization}`;
    return this.role || this.organization || '';
  }

  _computeLayout(passedCtx = null) {
    const roleText = this._getRoleDisplay();
    const iconSize = this._iconNode ? this._iconNode.size : 0;
    const iconGap = this._iconNode ? 14 : 0;
    const accentPad = this.accentWidth > 0 ? this.accentWidth + 14 : 0;

    const availMaxW = Math.max(60, this.maxWidth - this.paddingX * 2 - accentPad - iconSize - iconGap);
    const nameLines = this.name
      ? wrapTextLines(this.name, availMaxW, this.nameFontSize, this.nameFontFamily, 600, 'normal', passedCtx)
      : [];
    const roleLines = roleText
      ? wrapTextLines(roleText, availMaxW, this.roleFontSize, this.roleFontFamily, 400, 'normal', passedCtx)
      : [];

    const nameMaxLineW = nameLines.reduce((m, l) => Math.max(m, l.width), 0);
    const roleMaxLineW = roleLines.reduce((m, l) => Math.max(m, l.width), 0);
    const textW = Math.max(nameMaxLineW, roleMaxLineW);
    const totalW = clamp(
      Math.ceil(textW + this.paddingX * 2 + accentPad + iconSize + iconGap),
      this.minWidth,
      this.maxWidth
    );

    const nameLineH = this.nameFontSize * 1.22;
    const roleLineH = this.roleFontSize * 1.32;
    const hasDivider = nameLines.length > 0 && roleLines.length > 0;
    const textH =
      nameLines.length * nameLineH
      + (hasDivider ? 10 : 0)
      + roleLines.length * roleLineH;
    const contentH = Math.max(iconSize, textH, 24);
    const totalH = Math.ceil(this.paddingY * 2 + contentH);

    const left = -totalW * 0.5;
    const top = -totalH * 0.5;
    const contentLeft = left + accentPad + this.paddingX * 0.65;

    let iconBox = null;
    if (this._iconNode) {
      iconBox = {
        x: contentLeft,
        y: top + (totalH - iconSize) * 0.5,
        width: iconSize,
        height: iconSize,
      };
    }

    const textLeft = contentLeft + iconSize + iconGap;
    let curY = top + (totalH - textH) * 0.5;

    let nameBox = null;
    if (nameLines.length > 0) {
      nameBox = {
        x: textLeft,
        y: curY,
        width: nameMaxLineW,
        height: nameLines.length * nameLineH,
      };
      curY += nameLines.length * nameLineH;
    }

    let dividerY = null;
    if (hasDivider) {
      curY += 5;
      dividerY = curY;
      curY += 5;
    }

    let roleBox = null;
    if (roleLines.length > 0) {
      roleBox = {
        x: textLeft,
        y: curY,
        width: roleMaxLineW,
        height: roleLines.length * roleLineH,
      };
    }

    return {
      totalW,
      totalH,
      left,
      top,
      textLeft,
      availTextW: left + totalW - this.paddingX - textLeft,
      iconBox,
      nameLines,
      nameLineH,
      nameBox,
      dividerY,
      roleText,
      roleLines,
      roleLineH,
      roleBox,
    };
  }

  placeInSafeCorner(stageOrOpts = {}, opts = {}) {
    const safeStage = stageOrOpts && typeof stageOrOpts === 'object' ? stageOrOpts : {};
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const W = safeOpts.width ?? safeStage.width ?? this._stage?.width ?? LAYOUT.width;
    const H = safeOpts.height ?? safeStage.height ?? this._stage?.height ?? LAYOUT.height;
    const safeX = safeOpts.safeX ?? LAYOUT.safeX;
    const safeY = safeOpts.safeY ?? LAYOUT.safeY;
    const rulerHeight = safeOpts.rulerHeight ?? LAYOUT.rulerHeight;
    const hasTimelineRuler = safeOpts.hasTimelineRuler ?? safeStage.hasTimelineRuler ?? this.hasTimelineRuler;

    const lb = this.getLocalBounds();
    const bottomMargin = hasTimelineRuler ? Math.max(safeY, rulerHeight + 20) : safeY;
    this.x = normZero(-W * 0.5 + safeX + lb.width * 0.5);
    this.y = normZero(H * 0.5 - bottomMargin - lb.height * 0.5);
    return this;
  }

  getLocalBounds() {
    const layout = this._computeLayout();
    return {
      x: normZero(-layout.totalW * 0.5),
      y: normZero(-layout.totalH * 0.5),
      width: normZero(layout.totalW),
      height: normZero(layout.totalH),
    };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001 || this.revealProgress <= 0.001) return [];
    const layout = this._computeLayout();
    const wm = this.getWorldMatrix();
    const out = [];
    if (layout.iconBox) {
      out.push({ id: `${this.id}_icon`, kind: 'icon', ...transformBoxToWorld(layout.iconBox, wm) });
    }
    if (layout.nameBox) {
      out.push({ id: `${this.id}_name`, kind: 'text', label: this.name, ...transformBoxToWorld(layout.nameBox, wm) });
    }
    if (layout.roleBox) {
      out.push({ id: `${this.id}_role`, kind: 'text', label: layout.roleText, ...transformBoxToWorld(layout.roleBox, wm) });
    }
    return out;
  }

  draw(ctx) {
    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (p <= 0.001) return;

    const layout = this._computeLayout(ctx);
    const { totalW, totalH, left, top } = layout;

    ctx.save();
    if (p < 1) {
      ctx.globalAlpha *= p;
      ctx.beginPath();
      ctx.rect(left, top, totalW * p, totalH);
      ctx.clip();
    }

    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fillRect(left, top, totalW, totalH);
    }

    if (this.borderColor) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, totalW - 1), Math.max(0, totalH - 1));
    }

    if (this.accentWidth > 0 && this.accentColor) {
      ctx.fillStyle = this.accentColor;
      ctx.fillRect(left, top, this.accentWidth, totalH);
    }

    if (this._iconNode && layout.iconBox) {
      ctx.save();
      ctx.translate(
        layout.iconBox.x + layout.iconBox.width * 0.5,
        layout.iconBox.y + layout.iconBox.height * 0.5
      );
      this._iconNode.draw(ctx);
      ctx.restore();
    }

    if (layout.nameBox && layout.nameLines.length > 0 && typeof ctx.fillText === 'function') {
      ctx.font = `normal 600 ${this.nameFontSize}px ${resolveEditorialFont(this.nameFontFamily)}`;
      ctx.fillStyle = this.nameColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < layout.nameLines.length; i++) {
        if (!layout.nameLines[i].text) continue;
        ctx.fillText(layout.nameLines[i].text, layout.nameBox.x, layout.nameBox.y + i * layout.nameLineH + layout.nameLineH * 0.5);
      }
    }

    if (layout.dividerY !== null && this.dividerColor) {
      ctx.strokeStyle = this.dividerColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(layout.textLeft, layout.dividerY);
      ctx.lineTo(layout.textLeft + Math.max(40, layout.availTextW), layout.dividerY);
      ctx.stroke();
    }

    if (layout.roleBox && layout.roleLines.length > 0 && typeof ctx.fillText === 'function') {
      ctx.font = `normal 400 ${this.roleFontSize}px ${resolveEditorialFont(this.roleFontFamily)}`;
      ctx.fillStyle = this.roleColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < layout.roleLines.length; i++) {
        if (!layout.roleLines[i].text) continue;
        ctx.fillText(layout.roleLines[i].text, layout.roleBox.x, layout.roleBox.y + i * layout.roleLineH + layout.roleLineH * 0.5);
      }
    }

    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// CitationBadge
// ---------------------------------------------------------------------------

export class CitationBadge extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({ idPrefix: 'citation_badge', ...safeOpts });

    this.source = normalizeNfc(safeOpts.source ?? '');
    this.year = normalizeNfc(safeOpts.year ?? '');
    this.detail = normalizeNfc(safeOpts.detail ?? '');
    this.prefix = normalizeNfc(safeOpts.prefix ?? 'NGUỒN');

    this.accentColor = safeOpts.accentColor ?? PALETTE.accentAmber;
    this.textColor = safeOpts.textColor ?? PALETTE.ink;
    this.mutedColor = safeOpts.mutedColor ?? PALETTE.inkMuted;
    this.bgColor = safeOpts.bgColor ?? PALETTE.bgElevated;
    this.borderColor = safeOpts.borderColor ?? PALETTE.inkFaint;

    this.fontSize = Math.max(10, Number(safeOpts.fontSize ?? 16));
    this.fontFamily = safeOpts.fontFamily ?? 'sans';
    this.prefixFontFamily = safeOpts.prefixFontFamily ?? 'mono';
    this.maxWidth = Math.max(120, Number(safeOpts.maxWidth ?? 640));
    this.paddingX = Math.max(4, Number(safeOpts.paddingX ?? 16));
    this.paddingY = Math.max(4, Number(safeOpts.paddingY ?? 10));
    this.borderRadius = Math.max(0, Number(safeOpts.borderRadius ?? 6));
    this.revealProgress = clamp(Number(safeOpts.revealProgress ?? 1), 0, 1);

    this._registry = safeOpts.registry ?? null;
    this._renderGate = safeOpts.renderGate ?? null;
    this.icon = safeOpts.icon === undefined ? 'book-open' : safeOpts.icon;
    this._iconNode = null;
    if (this.icon instanceof SvgIcon) {
      this._iconNode = this.icon;
    } else if (typeof this.icon === 'string' && this.icon.trim()) {
      this._iconNode = new SvgIcon({
        icon: this.icon,
        registry: this._registry,
        size: 16,
        color: this.accentColor,
        renderGate: this._renderGate,
      });
    }
  }

  _buildSourceDisplay() {
    const parts = [];
    if (this.source) parts.push(this.source);
    if (this.year) parts.push(`(${this.year})`);
    if (this.detail) parts.push(`— ${this.detail}`);
    return parts.join(' ');
  }

  _computeLayout(passedCtx = null) {
    const iconSize = this._iconNode ? this._iconNode.size : 0;
    const iconGap = this._iconNode ? 8 : 0;
    const prefixDisplay = this.prefix ? this.prefix.toLocaleUpperCase('vi-VN').normalize('NFC') : '';
    const prefixFontSize = Math.max(10, this.fontSize - 2);
    const prefixW = prefixDisplay
      ? measureLineWidth(prefixDisplay, prefixFontSize, this.prefixFontFamily, 600, 'normal', passedCtx)
      : 0;
    const prefixGap = prefixW > 0 ? 10 : 0;

    const fixedLeftW = this.paddingX + 3 + 10 + iconSize + iconGap + prefixW + prefixGap;
    const availSourceW = Math.max(60, this.maxWidth - fixedLeftW - this.paddingX);
    const sourceDisplay = this._buildSourceDisplay();
    const sourceLines = sourceDisplay
      ? wrapTextLines(sourceDisplay, availSourceW, this.fontSize, this.fontFamily, 500, 'normal', passedCtx)
      : [];
    const sourceMaxW = sourceLines.reduce((m, l) => Math.max(m, l.width), 0);
    const sourceLineH = this.fontSize * 1.32;

    const totalW = clamp(Math.ceil(fixedLeftW + sourceMaxW + this.paddingX), 100, this.maxWidth);
    const contentH = Math.max(iconSize, prefixFontSize * 1.3, sourceLines.length * sourceLineH, this.fontSize * 1.3);
    const totalH = Math.ceil(this.paddingY * 2 + contentH);

    const left = -totalW * 0.5;
    const top = -totalH * 0.5;
    let cursorX = left + this.paddingX + 8;

    let iconBox = null;
    if (this._iconNode) {
      iconBox = {
        x: cursorX,
        y: top + (totalH - iconSize) * 0.5,
        width: iconSize,
        height: iconSize,
      };
      cursorX += iconSize + iconGap;
    }

    let prefixBox = null;
    if (prefixDisplay) {
      const ph = prefixFontSize * 1.3;
      prefixBox = {
        x: cursorX,
        y: top + (totalH - ph) * 0.5,
        width: prefixW,
        height: ph,
      };
      cursorX += prefixW + prefixGap;
    }

    let sourceBox = null;
    if (sourceLines.length > 0) {
      const sh = sourceLines.length * sourceLineH;
      sourceBox = {
        x: cursorX,
        y: top + (totalH - sh) * 0.5,
        width: sourceMaxW,
        height: sh,
      };
    }

    return {
      totalW,
      totalH,
      left,
      top,
      iconBox,
      prefixDisplay,
      prefixFontSize,
      prefixBox,
      sourceDisplay,
      sourceLines,
      sourceLineH,
      sourceBox,
    };
  }

  getLocalBounds() {
    const layout = this._computeLayout();
    return {
      x: normZero(-layout.totalW * 0.5),
      y: normZero(-layout.totalH * 0.5),
      width: normZero(layout.totalW),
      height: normZero(layout.totalH),
    };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001 || this.revealProgress <= 0.001) return [];
    const layout = this._computeLayout();
    const wm = this.getWorldMatrix();
    const out = [];
    if (layout.iconBox) {
      out.push({ id: `${this.id}_icon`, kind: 'icon', ...transformBoxToWorld(layout.iconBox, wm) });
    }
    if (layout.prefixBox) {
      out.push({ id: `${this.id}_prefix`, kind: 'text', label: layout.prefixDisplay, ...transformBoxToWorld(layout.prefixBox, wm) });
    }
    if (layout.sourceBox) {
      out.push({ id: `${this.id}_source`, kind: 'text', label: layout.sourceDisplay, ...transformBoxToWorld(layout.sourceBox, wm) });
    }
    return out;
  }

  draw(ctx) {
    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (p <= 0.001) return;

    const layout = this._computeLayout(ctx);
    const { totalW, totalH, left, top } = layout;

    ctx.save();
    if (p < 1) {
      ctx.globalAlpha *= p;
    }

    drawRoundedRectPath(ctx, left, top, totalW, totalH, this.borderRadius);
    if (this.bgColor) {
      ctx.fillStyle = this.bgColor;
      ctx.fill();
    }
    if (this.borderColor) {
      ctx.strokeStyle = this.borderColor;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    if (this.accentColor) {
      ctx.fillStyle = this.accentColor;
      ctx.fillRect(left + 1, top + 4, 3, Math.max(0, totalH - 8));
    }

    if (this._iconNode && layout.iconBox) {
      ctx.save();
      ctx.translate(
        layout.iconBox.x + layout.iconBox.width * 0.5,
        layout.iconBox.y + layout.iconBox.height * 0.5
      );
      this._iconNode.draw(ctx);
      ctx.restore();
    }

    if (layout.prefixBox && layout.prefixDisplay && typeof ctx.fillText === 'function') {
      ctx.font = `normal 600 ${layout.prefixFontSize}px ${resolveEditorialFont(this.prefixFontFamily)}`;
      ctx.fillStyle = this.mutedColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(layout.prefixDisplay, layout.prefixBox.x, layout.prefixBox.y + layout.prefixBox.height * 0.5);
    }

    if (layout.sourceBox && layout.sourceLines.length > 0 && typeof ctx.fillText === 'function') {
      ctx.font = `normal 500 ${this.fontSize}px ${resolveEditorialFont(this.fontFamily)}`;
      ctx.fillStyle = this.textColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < layout.sourceLines.length; i++) {
        if (!layout.sourceLines[i].text) continue;
        ctx.fillText(
          layout.sourceLines[i].text,
          layout.sourceBox.x,
          layout.sourceBox.y + i * layout.sourceLineH + layout.sourceLineH * 0.5
        );
      }
    }

    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// SourceWatermark
// ---------------------------------------------------------------------------

export class SourceWatermark extends Node {
  constructor(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super({
      idPrefix: 'source_watermark',
      opacity: safeOpts.opacity ?? 0.85,
      ...safeOpts,
    });

    this.text = normalizeNfc(safeOpts.text ?? '');
    this.prefix = normalizeNfc(safeOpts.prefix ?? '');
    this.fontSize = Math.max(10, Number(safeOpts.fontSize ?? 15));
    this.fontFamily = safeOpts.fontFamily ?? 'mono';
    this.color = safeOpts.color ?? PALETTE.inkMuted;
    this.align = safeOpts.align === 'left' || safeOpts.align === 'center' ? safeOpts.align : 'right';
    this.corner = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(safeOpts.corner)
      ? safeOpts.corner
      : 'top-right';
    this.hasTimelineRuler = Boolean(safeOpts.hasTimelineRuler ?? true);

    this._autoCorner = Boolean(safeOpts.anchorSafe !== false && safeOpts.x === undefined && safeOpts.y === undefined);
    if (this._autoCorner) {
      this.placeInSafeCorner();
    }
  }

  onTimelineEvaluate() {
    if (this._autoCorner) {
      this.placeInSafeCorner(this._stage ?? {});
    }
  }

  onBeforeRender(_t, stage) {
    if (this._autoCorner) {
      this.placeInSafeCorner(stage ?? this._stage ?? {});
    }
  }

  _getDisplayText() {
    if (this.prefix && this.text) return `${this.prefix} ${this.text}`.normalize('NFC');
    return (this.prefix || this.text || '').normalize('NFC');
  }

  _computeLayout(passedCtx = null) {
    const displayText = this._getDisplayText();
    const w = displayText
      ? measureLineWidth(displayText, this.fontSize, this.fontFamily, 500, 'normal', passedCtx)
      : 0;
    const h = displayText ? Math.ceil(this.fontSize * 1.35) : 0;
    return { displayText, width: w, height: h };
  }

  placeInSafeCorner(stageOrOpts = {}, opts = {}) {
    const safeStage = stageOrOpts && typeof stageOrOpts === 'object' ? stageOrOpts : {};
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const W = safeOpts.width ?? safeStage.width ?? this._stage?.width ?? LAYOUT.width;
    const H = safeOpts.height ?? safeStage.height ?? this._stage?.height ?? LAYOUT.height;
    const safeX = safeOpts.safeX ?? LAYOUT.safeX;
    const safeY = safeOpts.safeY ?? LAYOUT.safeY;
    const rulerHeight = safeOpts.rulerHeight ?? LAYOUT.rulerHeight;
    const hasTimelineRuler = safeOpts.hasTimelineRuler ?? safeStage.hasTimelineRuler ?? this.hasTimelineRuler;

    const lb = this.getLocalBounds();
    const bottomMargin = hasTimelineRuler ? Math.max(safeY, rulerHeight + 20) : safeY;
    const isLeft = this.corner.endsWith('left');
    const isTop = this.corner.startsWith('top');

    this.x = normZero(isLeft ? (-W * 0.5 + safeX + lb.width * 0.5) : (W * 0.5 - safeX - lb.width * 0.5));
    this.y = normZero(isTop ? (-H * 0.5 + safeY + lb.height * 0.5) : (H * 0.5 - bottomMargin - lb.height * 0.5));
    return this;
  }

  getLocalBounds() {
    const layout = this._computeLayout();
    return {
      x: normZero(-layout.width * 0.5),
      y: normZero(-layout.height * 0.5),
      width: normZero(layout.width),
      height: normZero(layout.height),
    };
  }

  getAnalyticalBounds() {
    return this.getLocalBounds();
  }

  getAuditSubBounds(_frame = 0) {
    if (!this.visible || this.opacity <= 0.001) return [];
    const layout = this._computeLayout();
    if (!layout.displayText || layout.width <= 0 || layout.height <= 0) return [];
    const lb = this.getLocalBounds();
    const wb = transformBoxToWorld(lb, this.getWorldMatrix());
    return [{
      id: `${this.id}_text`,
      kind: 'text',
      label: layout.displayText,
      ...wb,
    }];
  }

  draw(ctx) {
    const layout = this._computeLayout(ctx);
    if (!layout.displayText || typeof ctx.fillText !== 'function') return;
    ctx.save();
    ctx.font = `normal 500 ${this.fontSize}px ${resolveEditorialFont(this.fontFamily)}`;
    ctx.fillStyle = this.color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = this.align;
    const tx = this.align === 'left'
      ? -layout.width * 0.5
      : this.align === 'right'
        ? layout.width * 0.5
        : 0;
    ctx.fillText(layout.displayText, tx, 0);
    ctx.restore();
  }
}

export const EditorialKit = Object.freeze({
  Callout: EditorialCallout,
  EditorialCallout,
  LowerThird,
  CitationBadge,
  SourceWatermark,
  SvgIcon,
  createCallout: (opts) => new EditorialCallout(opts),
  createLowerThird: (opts) => new LowerThird(opts),
  createCitationBadge: (opts) => new CitationBadge(opts),
  createSourceWatermark: (opts) => new SourceWatermark(opts),
  createSvgIcon: (opts) => new SvgIcon(opts),
});
