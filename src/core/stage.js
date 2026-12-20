/**
 * High-DPI Dual-Layer Obsidian Stage Renderer (`#fm-stage` + `#fm-math-layer`)
 * - Scene-scoped deterministic ID allocator
 * - 6-step Canvas2D render pass with Mulberry32-seeded film grain
 * - Camera-synchronized `#fm-math-layer` DOM matrix/opacity/visibility/clipPath pass
 * - Safe in Node headless environments when `document` is absent
 */

import { PALETTE, TYPOGRAPHY, LAYOUT } from './palette.js';
import { Node, Group, mulMatrix, invertMatrix, transformPoint, normalizeClipRect, normalizeClipShape, quantizeFrame, quantizeTime } from './node.js';
import { Camera } from './camera.js';
import { isMultiCamera } from './multi-camera.js';
import { createPrng, deriveSeed } from './prng.js';

function traceViewportPath(ctx, rect, borderRadius = 0) {
  const { x, y, width: w, height: h } = rect;
  const r = Math.max(0, Math.min(borderRadius || 0, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (r > 1e-6) {
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  } else {
    ctx.rect(x, y, w, h);
  }
}

function parseCssColorAlpha(color) {
  if (!color || typeof color !== 'string') return 0;
  const s = color.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none') return 0;
  if (s.startsWith('#')) {
    if (s.length === 5) {
      const a = parseInt(s[4] + s[4], 16);
      return Number.isFinite(a) ? Math.max(0, Math.min(1, a / 255)) : 1;
    }
    if (s.length === 9) {
      const a = parseInt(s.slice(7, 9), 16);
      return Number.isFinite(a) ? Math.max(0, Math.min(1, a / 255)) : 1;
    }
    return 1;
  }
  const slashMatch = s.match(/\/\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*\)$/);
  if (slashMatch) {
    const raw = parseFloat(slashMatch[1]);
    if (!Number.isFinite(raw)) return 1;
    return Math.max(0, Math.min(1, slashMatch[2] === '%' ? raw / 100 : raw));
  }
  const commaMatch = s.match(/^(?:rgba?|hsla?)\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*\)$/);
  if (commaMatch) {
    const raw = parseFloat(commaMatch[1]);
    if (!Number.isFinite(raw)) return 1;
    return Math.max(0, Math.min(1, commaMatch[2] === '%' ? raw / 100 : raw));
  }
  return 1;
}

function buildViewportOcclusionMask(rect, occluders) {
  if (!occluders || occluders.length === 0) return '';
  const wStr = fmtClipPx(rect.width);
  const hStr = fmtClipPx(rect.height);
  let holes = '';
  for (let i = 0; i < occluders.length; i++) {
    const occ = occluders[i];
    const alpha = Math.max(0, Math.min(1, occ.bgAlpha ?? 1));
    if (alpha <= 0.001) continue;
    const opaqueBg = alpha >= 0.999;
    const opaqueBorder = occ.borderColor && occ.borderWidth > 0 && parseCssColorAlpha(occ.borderColor) >= 0.999;
    const halfB = opaqueBg && opaqueBorder ? occ.borderWidth * 0.5 : 0;
    const ox = fmtClipPx(occ.rect.x - rect.x - halfB);
    const oy = fmtClipPx(occ.rect.y - rect.y - halfB);
    const ow = fmtClipPx(occ.rect.width + halfB * 2);
    const oh = fmtClipPx(occ.rect.height + halfB * 2);
    const rawR = occ.borderRadius > 0 ? occ.borderRadius + halfB : 0;
    const r = fmtClipPx(Math.max(0, Math.min(rawR, ow * 0.5, oh * 0.5)));
    const opacityAttr = opaqueBg ? '' : ` fill-opacity="${fmtClipPx(alpha)}"`;
    holes += r > 1e-6
      ? `<rect x="${ox}" y="${oy}" width="${ow}" height="${oh}" rx="${r}" ry="${r}" fill="black"${opacityAttr}/>`
      : `<rect x="${ox}" y="${oy}" width="${ow}" height="${oh}" fill="black"${opacityAttr}/>`;
  }
  if (!holes) return '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wStr}" height="${hStr}"><defs><mask id="m"><rect width="${wStr}" height="${hStr}" fill="white"/>${holes}</mask></defs><rect width="${wStr}" height="${hStr}" fill="white" mask="url(#m)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const SVG_URL_REF_ATTRS = [
  'fill',
  'stroke',
  'clip-path',
  'mask',
  'filter',
  'marker-start',
  'marker-mid',
  'marker-end',
  'style',
];
const SVG_URL_STYLE_PROPS = [
  'fill',
  'stroke',
  'clipPath',
  'mask',
  'maskImage',
  'filter',
  'markerStart',
  'markerMid',
  'markerEnd',
];
const XLINK_NS = 'http://www.w3.org/1999/xlink';

function rescopeClonedDomIds(rootEl, prefix) {
  if (!rootEl || typeof rootEl !== 'object') return;
  const idMap = new Map();
  const allEls = [];

  const collectElements = (el) => {
    if (!el || typeof el !== 'object') return;
    allEls.push(el);
    if (typeof el.getAttribute === 'function') {
      const oldId = el.getAttribute('id');
      if (oldId) {
        const nextId = `${prefix}_${oldId}`;
        idMap.set(oldId, nextId);
        el.setAttribute('id', nextId);
      }
    } else if (typeof el.id === 'string' && el.id.length > 0) {
      const nextId = `${prefix}_${el.id}`;
      idMap.set(el.id, nextId);
      el.id = nextId;
    }
    const ch = el.children ?? el.childNodes ?? null;
    if (ch && typeof ch.length === 'number') {
      for (let i = 0; i < ch.length; i++) {
        collectElements(ch[i]);
      }
    }
  };

  collectElements(rootEl);
  if (idMap.size === 0) return;

  const rewriteUrlRefs = (val) => {
    if (typeof val !== 'string' || !val.includes('#')) return val;
    return val.replace(/url\(\s*(["']?)#([^\s"')]+)\1\s*\)/gi, (match, quote, refId) => {
      const mapped = idMap.get(refId);
      return mapped ? `url(${quote}#${mapped}${quote})` : match;
    });
  };

  const rewriteHashRef = (val) => {
    if (typeof val !== 'string' || !val.startsWith('#')) return val;
    const mapped = idMap.get(val.slice(1));
    return mapped ? `#${mapped}` : val;
  };

  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (typeof el.getAttribute === 'function' && typeof el.setAttribute === 'function') {
      for (let a = 0; a < SVG_URL_REF_ATTRS.length; a++) {
        const attr = SVG_URL_REF_ATTRS[a];
        const raw = el.getAttribute(attr);
        if (raw && raw.includes('#')) {
          const updated = rewriteUrlRefs(raw);
          if (updated !== raw) {
            el.setAttribute(attr, updated);
          }
        }
      }
      const href = el.getAttribute('href');
      if (href && href.startsWith('#')) {
        const updated = rewriteHashRef(href);
        if (updated !== href) {
          el.setAttribute('href', updated);
        }
      }
      const hasNsXlink = typeof el.hasAttributeNS === 'function' && el.hasAttributeNS(XLINK_NS, 'href');
      const xlinkHref = hasNsXlink && typeof el.getAttributeNS === 'function'
        ? el.getAttributeNS(XLINK_NS, 'href')
        : el.getAttribute('xlink:href');
      if (xlinkHref && xlinkHref.startsWith('#')) {
        const updated = rewriteHashRef(xlinkHref);
        if (updated !== xlinkHref) {
          if (hasNsXlink && typeof el.setAttributeNS === 'function') {
            el.setAttributeNS(XLINK_NS, 'xlink:href', updated);
          } else {
            el.setAttribute('xlink:href', updated);
          }
        }
      }
    }
    if (el.style && typeof el.style === 'object') {
      for (let p = 0; p < SVG_URL_STYLE_PROPS.length; p++) {
        const prop = SVG_URL_STYLE_PROPS[p];
        const raw = el.style[prop];
        if (typeof raw === 'string' && raw.includes('#')) {
          const updated = rewriteUrlRefs(raw);
          if (updated !== raw) {
            el.style[prop] = updated;
          }
        }
      }
    }
  }
}

function nodePassesFilter(node, filterFn, stopParent = null) {
  if (typeof filterFn !== 'function') return true;
  let curr = node;
  while (curr && curr !== stopParent) {
    if (!filterFn(curr)) return false;
    curr = curr.parent;
  }
  return true;
}

const VALID_Z_INDEX_MODES = new Set(['local', 'global']);

function safeZIndex(node) {
  const z = node?.zIndex;
  return typeof z === 'number' && Number.isFinite(z) ? z : 0;
}

function isStackingContextNode(node) {
  if (!node || typeof node !== 'object') return false;
  const type = node.type || node.constructor?.name || '';
  if (type === 'ShutterMotionBlur' || type === 'ZoomedLens') return true;
  if (node.render !== Node.prototype.render) return true;
  if ((node.opacity ?? 1) < 1 - 1e-6) return true;
  if (node.clipRect != null || node.clipShape != null) return true;
  if (node.blendMode && node.blendMode !== 'source-over') return true;
  if ((node.glowBlur ?? 0) > 0) return true;
  return false;
}

function getRelativeMatrix(node, stopParent) {
  const chain = [];
  let curr = node;
  while (curr && curr !== stopParent) {
    chain.push(curr);
    curr = curr.parent;
  }
  let mat = [1, 0, 0, 1, 0, 0];
  for (let i = chain.length - 1; i >= 0; i--) {
    mat = mulMatrix(mat, chain[i].getLocalMatrix());
  }
  return mat;
}

function applyAncestorTransform(ctx, node, stopParent) {
  if (!node || !node.parent || node.parent === stopParent) return;
  if (typeof ctx.transform === 'function') {
    const pm = getRelativeMatrix(node.parent, stopParent);
    ctx.transform(pm[0], pm[1], pm[2], pm[3], pm[4], pm[5]);
    return;
  }
  const chain = [];
  let curr = node.parent;
  while (curr && curr !== stopParent) {
    chain.push(curr);
    curr = curr.parent;
  }
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = chain[i];
    ctx.translate(a.x, a.y);
    if (a.rotation !== 0) ctx.rotate(a.rotation);
    if (a.scaleX !== 1 || a.scaleY !== 1) ctx.scale(a.scaleX, a.scaleY);
  }
}

function polygonSignedArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % poly.length];
    area += p1.x * p2.y - p2.x * p1.y;
  }
  return area * 0.5;
}

function clipPolygonHalfPlane(poly, a, b) {
  if (poly.length === 0) return [];
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const inside = (p) => abx * (p.y - a.y) - aby * (p.x - a.x) >= -1e-9;
  const intersect = (s, e) => {
    const ds = abx * (s.y - a.y) - aby * (s.x - a.x);
    const de = abx * (e.y - a.y) - aby * (e.x - a.x);
    const denom = ds - de;
    if (Math.abs(denom) < 1e-12) return { x: s.x, y: s.y };
    const t = ds / denom;
    return {
      x: s.x + t * (e.x - s.x),
      y: s.y + t * (e.y - s.y),
    };
  };

  const out = [];
  let prev = poly[poly.length - 1];
  let prevIn = inside(prev);
  for (const curr of poly) {
    const currIn = inside(curr);
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }
  return out;
}

function isConvexPolygon(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  let sign = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const c = poly[(i + 2) % n];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 1e-9) {
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

function fmtClipPx(n) {
  const rounded = Number(n.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clipShapeToCssSingle(cs, w, h) {
  if (cs.type === 'circle') {
    if (cs.r <= 0) return 'inset(50%)';
    return `circle(${fmtClipPx(cs.r)}px at ${fmtClipPx(w * 0.5 + cs.cx)}px ${fmtClipPx(h * 0.5 + cs.cy)}px)`;
  }
  if (cs.type === 'roundedRect') {
    if (cs.width <= 0 || cs.height <= 0) return 'inset(50%)';
    const top = fmtClipPx(h * 0.5 + cs.y);
    const left = fmtClipPx(w * 0.5 + cs.x);
    const right = fmtClipPx(w * 0.5 - (cs.x + cs.width));
    const bottom = fmtClipPx(h * 0.5 - (cs.y + cs.height));
    const rr = fmtClipPx(Math.min(cs.radius, cs.width * 0.5, cs.height * 0.5));
    return `inset(${top}px ${right}px ${bottom}px ${left}px round ${rr}px)`;
  }
  if (cs.type === 'polygon') {
    const pts = cs.points.map(([px, py]) => `${fmtClipPx(w * 0.5 + px)}px ${fmtClipPx(h * 0.5 + py)}px`);
    return `polygon(${pts.join(', ')})`;
  }
  return '';
}

function approximateClipShapePolygon(cs, relMat) {
  if (cs.type === 'circle') {
    if (cs.r <= 0) return [];
    const steps = 32;
    const poly = [];
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      poly.push(transformPoint(relMat, cs.cx + Math.cos(a) * cs.r, cs.cy + Math.sin(a) * cs.r));
    }
    if (polygonSignedArea(poly) < 0) poly.reverse();
    return poly;
  }
  if (cs.type === 'roundedRect') {
    if (cs.width <= 0 || cs.height <= 0) return [];
    const rr = Math.min(cs.radius, cs.width * 0.5, cs.height * 0.5);
    const { x, y, width, height } = cs;
    const raw = [];
    if (rr <= 1e-6) {
      raw.push([x, y], [x + width, y], [x + width, y + height], [x, y + height]);
    } else {
      const segs = 6;
      const corners = [
        { cx: x + width - rr, cy: y + rr, a0: -Math.PI * 0.5, a1: 0 },
        { cx: x + width - rr, cy: y + height - rr, a0: 0, a1: Math.PI * 0.5 },
        { cx: x + rr, cy: y + height - rr, a0: Math.PI * 0.5, a1: Math.PI },
        { cx: x + rr, cy: y + rr, a0: Math.PI, a1: Math.PI * 1.5 },
      ];
      for (const c of corners) {
        for (let s = 0; s <= segs; s++) {
          const a = c.a0 + ((c.a1 - c.a0) * s) / segs;
          raw.push([c.cx + Math.cos(a) * rr, c.cy + Math.sin(a) * rr]);
        }
      }
    }
    const poly = raw.map(([px, py]) => transformPoint(relMat, px, py));
    if (polygonSignedArea(poly) < 0) poly.reverse();
    return poly;
  }
  if (cs.type === 'polygon') {
    const poly = cs.points.map(([px, py]) => transformPoint(relMat, px, py));
    if (polygonSignedArea(poly) < 0) poly.reverse();
    return poly;
  }
  return [];
}

function computeDomClipPaths(node, el, ancestorClips) {
  const hasOwnRect = !!node.clipRect;
  const hasOwnShape = !!node.clipShape;
  if (ancestorClips.length === 0 && !hasOwnRect && !hasOwnShape) {
    return { clipPaths: [], width: 0, height: 0 };
  }

  const lb = typeof node.getLocalBounds === 'function' ? node.getLocalBounds() : { width: 0, height: 0 };
  const w = el.offsetWidth || lb.width || 0;
  const h = el.offsetHeight || lb.height || 0;

  if (ancestorClips.length === 0 && hasOwnShape && !hasOwnRect) {
    const cs = normalizeClipShape(node.clipShape);
    return { clipPaths: [clipShapeToCssSingle(cs, w, h)], width: w, height: h };
  }

  if (ancestorClips.length === 0 && hasOwnRect && !hasOwnShape) {
    const cr = normalizeClipRect(node.clipRect);
    if (cr.width <= 0 || cr.height <= 0) return { clipPaths: ['inset(50%)'], width: w, height: h };
    const top = h * 0.5 + cr.y;
    const left = w * 0.5 + cr.x;
    const right = w * 0.5 - (cr.x + cr.width);
    const bottom = h * 0.5 - (cr.y + cr.height);
    return { clipPaths: [`inset(${top}px ${right}px ${bottom}px ${left}px)`], width: w, height: h };
  }

  const nodeWorldMat = node.getWorldMatrix();
  const invNodeMat = invertMatrix(nodeWorldMat);
  if (!invNodeMat) return { clipPaths: ['inset(50%)'], width: w, height: h };

  const clips = [...ancestorClips];
  if (hasOwnRect) {
    clips.push({ kind: 'rect', cr: normalizeClipRect(node.clipRect), worldMat: nodeWorldMat });
  }
  if (hasOwnShape) {
    clips.push({ kind: 'shape', cs: normalizeClipShape(node.clipShape), worldMat: nodeWorldMat });
  }

  // Fast exact CSS path for a single clipShape (e.g. inherited from an ancestor Group)
  if (clips.length === 1 && clips[0].kind === 'shape') {
    const c = clips[0];
    const rel = mulMatrix(invNodeMat, c.worldMat);
    const cs = c.cs;
    if (cs.type === 'circle') {
      const sx = Math.hypot(rel[0], rel[1]);
      const sy = Math.hypot(rel[2], rel[3]);
      const dot = rel[0] * rel[2] + rel[1] * rel[3];
      if (Math.abs(sx - sy) < 1e-6 && Math.abs(dot) < 1e-6) {
        const center = transformPoint(rel, cs.cx, cs.cy);
        const effR = cs.r * sx;
        if (effR <= 0) return { clipPaths: ['inset(50%)'], width: w, height: h };
        return {
          clipPaths: [`circle(${fmtClipPx(effR)}px at ${fmtClipPx(w * 0.5 + center.x)}px ${fmtClipPx(h * 0.5 + center.y)}px)`],
          width: w,
          height: h,
        };
      }
      const poly = approximateClipShapePolygon(cs, rel);
      if (poly.length < 3) return { clipPaths: ['inset(50%)'], width: w, height: h };
      return {
        clipPaths: [`polygon(${poly.map((p) => `${fmtClipPx(w * 0.5 + p.x)}px ${fmtClipPx(h * 0.5 + p.y)}px`).join(', ')})`],
        width: w,
        height: h,
      };
    }
    if (cs.type === 'roundedRect') {
      if (cs.width <= 0 || cs.height <= 0) return { clipPaths: ['inset(50%)'], width: w, height: h };
      const axisZeroOffDiag = Math.abs(rel[1]) < 1e-9 && Math.abs(rel[2]) < 1e-9;
      const sx = Math.abs(rel[0]);
      const sy = Math.abs(rel[3]);
      if (axisZeroOffDiag && Math.abs(sx - sy) < 1e-6) {
        const p0 = transformPoint(rel, cs.x, cs.y);
        const p1 = transformPoint(rel, cs.x + cs.width, cs.y + cs.height);
        const minX = Math.min(p0.x, p1.x);
        const maxX = Math.max(p0.x, p1.x);
        const minY = Math.min(p0.y, p1.y);
        const maxY = Math.max(p0.y, p1.y);
        const top = fmtClipPx(h * 0.5 + minY);
        const left = fmtClipPx(w * 0.5 + minX);
        const right = fmtClipPx(w * 0.5 - maxX);
        const bottom = fmtClipPx(h * 0.5 - maxY);
        const rr = fmtClipPx(Math.min(cs.radius * sx, (maxX - minX) * 0.5, (maxY - minY) * 0.5));
        return { clipPaths: [`inset(${top}px ${right}px ${bottom}px ${left}px round ${rr}px)`], width: w, height: h };
      }
      const poly = approximateClipShapePolygon(cs, rel);
      if (poly.length < 3) return { clipPaths: ['inset(50%)'], width: w, height: h };
      return {
        clipPaths: [`polygon(${poly.map((p) => `${fmtClipPx(w * 0.5 + p.x)}px ${fmtClipPx(h * 0.5 + p.y)}px`).join(', ')})`],
        width: w,
        height: h,
      };
    }
    if (cs.type === 'polygon') {
      const pts = cs.points.map(([px, py]) => {
        const tp = transformPoint(rel, px, py);
        return `${fmtClipPx(w * 0.5 + tp.x)}px ${fmtClipPx(h * 0.5 + tp.y)}px`;
      });
      return { clipPaths: [`polygon(${pts.join(', ')})`], width: w, height: h };
    }
  }

  const hasAnyShape = clips.some((c) => c.kind === 'shape');
  const quads = [];
  let allAxisAligned = !hasAnyShape;

  for (const c of clips) {
    const rel = mulMatrix(invNodeMat, c.worldMat);
    if (c.kind === 'shape') {
      const shapePoly = approximateClipShapePolygon(c.cs, rel);
      if (shapePoly.length < 3) return { clipPaths: ['inset(50%)'], width: w, height: h };
      quads.push(shapePoly);
      continue;
    }
    if (c.cr.width <= 0 || c.cr.height <= 0) return { clipPaths: ['inset(50%)'], width: w, height: h };
    const axisZeroOffDiag = Math.abs(rel[1]) < 1e-9 && Math.abs(rel[2]) < 1e-9;
    const axisZeroDiag = Math.abs(rel[0]) < 1e-9 && Math.abs(rel[3]) < 1e-9;
    if (!axisZeroOffDiag && !axisZeroDiag) {
      allAxisAligned = false;
    }

    let quad = [
      transformPoint(rel, c.cr.x, c.cr.y),
      transformPoint(rel, c.cr.x + c.cr.width, c.cr.y),
      transformPoint(rel, c.cr.x + c.cr.width, c.cr.y + c.cr.height),
      transformPoint(rel, c.cr.x, c.cr.y + c.cr.height),
    ];
    if (polygonSignedArea(quad) < 0) {
      quad = [quad[0], quad[3], quad[2], quad[1]];
    }
    quads.push(quad);
  }

  if (allAxisAligned) {
    let minX = -Infinity;
    let minY = -Infinity;
    let maxX = Infinity;
    let maxY = Infinity;
    for (const q of quads) {
      const qMinX = Math.min(q[0].x, q[1].x, q[2].x, q[3].x);
      const qMaxX = Math.max(q[0].x, q[1].x, q[2].x, q[3].x);
      const qMinY = Math.min(q[0].y, q[1].y, q[2].y, q[3].y);
      const qMaxY = Math.max(q[0].y, q[1].y, q[2].y, q[3].y);
      minX = Math.max(minX, qMinX);
      maxX = Math.min(maxX, qMaxX);
      minY = Math.max(minY, qMinY);
      maxY = Math.min(maxY, qMaxY);
    }
    if (maxX <= minX + 1e-9 || maxY <= minY + 1e-9) {
      return { clipPaths: ['inset(50%)'], width: w, height: h };
    }
    const top = fmtClipPx(h * 0.5 + minY);
    const left = fmtClipPx(w * 0.5 + minX);
    const right = fmtClipPx(w * 0.5 - maxX);
    const bottom = fmtClipPx(h * 0.5 - maxY);
    return { clipPaths: [`inset(${top}px ${right}px ${bottom}px ${left}px)`], width: w, height: h };
  }

  // Partition into concave vs convex clip polygons.
  // Sutherland-Hodgman is exact when clipping a single (convex or concave) subject against any number of convex clippers.
  // When >= 2 concave polygons exist, emit one CSS clip-path per concave polygon (after clipping the first against all convex clippers)
  // so nested DOM wrapper divs apply exact pixel-level set intersection without truncating interior concavities.
  const concaveQuads = [];
  const convexQuads = [];
  for (const q of quads) {
    if (isConvexPolygon(q)) convexQuads.push(q);
    else concaveQuads.push(q);
  }

  const formatPolyCss = (poly) => {
    if (!poly || poly.length < 3 || Math.abs(polygonSignedArea(poly)) < 1e-6) {
      return 'inset(50%)';
    }
    const pts = poly.map((p) => `${fmtClipPx(w * 0.5 + p.x)}px ${fmtClipPx(h * 0.5 + p.y)}px`);
    return `polygon(${pts.join(', ')})`;
  };

  let primaryPoly = concaveQuads.length > 0 ? concaveQuads[0] : convexQuads[0];
  const convexClippers = concaveQuads.length > 0 ? convexQuads : convexQuads.slice(1);
  for (let i = 0; i < convexClippers.length; i++) {
    const clipQuad = convexClippers[i];
    for (let e = 0; e < clipQuad.length; e++) {
      const a = clipQuad[e];
      const b = clipQuad[(e + 1) % clipQuad.length];
      primaryPoly = clipPolygonHalfPlane(primaryPoly, a, b);
      if (primaryPoly.length === 0) break;
    }
    if (primaryPoly.length === 0) break;
  }

  const primaryCss = formatPolyCss(primaryPoly);
  if (primaryCss === 'inset(50%)' || concaveQuads.length <= 1) {
    return { clipPaths: [primaryCss], width: w, height: h };
  }

  const clipPaths = [primaryCss];
  for (let cIdx = 1; cIdx < concaveQuads.length; cIdx++) {
    const cCss = formatPolyCss(concaveQuads[cIdx]);
    if (cCss === 'inset(50%)') {
      return { clipPaths: ['inset(50%)'], width: w, height: h };
    }
    clipPaths.push(cCss);
  }
  return { clipPaths, width: w, height: h };
}

export class Stage {
  constructor(opts = {}) {
    this.width = opts.width ?? LAYOUT.width;
    this.height = opts.height ?? LAYOUT.height;
    this.fps = opts.fps ?? LAYOUT.fps;
    this.seed = opts.seed ?? 1337;
    this.bg = opts.bg ?? PALETTE.bg;
    this.vignette = opts.vignette ?? 0.42;
    this.radialGlow = opts.radialGlow ?? 0.08;
    this.grainOpacity = opts.grainOpacity ?? 0.025;
    this.grainSize = opts.grainSize ?? 128;
    const rawGrainFps = opts.grainFps === undefined ? 24 : opts.grainFps;
    if (rawGrainFps !== null && (typeof rawGrainFps !== 'number' || !Number.isFinite(rawGrainFps) || rawGrainFps < 0)) {
      throw new RangeError(`Stage grainFps must be null or a finite number >= 0, got ${rawGrainFps}`);
    }
    this.grainFps = rawGrainFps ?? 0;
    const rawGrainPhase = opts.grainPhase ?? 0;
    if (typeof rawGrainPhase !== 'number' || !Number.isFinite(rawGrainPhase)) {
      throw new RangeError(`Stage grainPhase must be a finite number, got ${rawGrainPhase}`);
    }
    this.grainPhase = rawGrainPhase;
    this._zIndexMode = 'local';
    this.zIndexMode = opts.zIndexMode ?? 'local';
    this.mathLayer = opts.mathLayer ?? null;

    this._idCounters = new Map();
    this._updaterSeq = 0;
    this._managedMathEls = new WeakSet();
    this._vpMathLayers = new Map();
    this._activeNodeFilter = null;
    this.camera = opts.camera || new Camera({ seed: this.seed });
    if (typeof this.camera?._attachStage === 'function') {
      this.camera._attachStage(this);
    }
    this.root = new Group({ id: 'stage_root', stage: this });
    this.hud = new Group({ id: 'stage_hud', parallax: 0, stage: this });

    this._grainTiles = null;
    this._grainPixels = null;
    this._grainCanvas = null;
    this._layoutPasses = [];
    this._trackers = new Map();
  }

  setCamera(camera) {
    if (
      !camera
      || typeof camera !== 'object'
      || Array.isArray(camera)
      || (!isMultiCamera(camera) && typeof camera.applyTransform !== 'function')
    ) {
      throw new TypeError('Stage.setCamera requires a Camera, MovingCamera, StaticCamera, or MultiCamera instance');
    }
    this.camera = camera;
    if (typeof camera._attachStage === 'function') {
      camera._attachStage(this);
    }
    if (!isMultiCamera(camera)) {
      this._cleanupMultiViewportMathLayers(this._resolveMathLayer());
    }
    return this;
  }

  _cleanupMultiViewportMathLayers(layer) {
    if (this._vpMathLayers && this._vpMathLayers.size > 0) {
      for (const vpDiv of this._vpMathLayers.values()) {
        const children = vpDiv?.children ?? vpDiv?.childNodes ?? null;
        if (children && typeof children[Symbol.iterator] === 'function') {
          for (const ch of Array.from(children)) {
            if (!ch || ch._fmVpClone || ch._fmWrappedMathEl?._fmVpClone) continue;
            const targetEl = ch._fmWrappedMathEl ?? ch;
            if (this._managedMathEls.has(targetEl) && layer && typeof layer.appendChild === 'function') {
              if (Array.isArray(targetEl._fmClipWrappers) && targetEl._fmClipWrappers.length > 0) {
                const outer = targetEl._fmClipWrappers[0];
                if (outer) outer._fmWrappedMathEl = null;
                targetEl._fmClipWrappers = null;
              }
              layer.appendChild(targetEl);
            }
          }
        }
        if (vpDiv?.parentNode && typeof vpDiv.parentNode.removeChild === 'function') {
          vpDiv.parentNode.removeChild(vpDiv);
        } else if (typeof vpDiv?.remove === 'function') {
          vpDiv.remove();
        }
      }
      this._vpMathLayers.clear();
    }
    const layerChildren = layer?.children ?? layer?.childNodes ?? null;
    if (layerChildren && typeof layerChildren[Symbol.iterator] === 'function') {
      for (const childEl of Array.from(layerChildren)) {
        if (!childEl || typeof childEl !== 'object') continue;
        if (childEl._fmVpClone === true || childEl._fmWrappedMathEl?._fmVpClone === true || childEl._fmVpContainer === true) {
          if (childEl.parentNode && typeof childEl.parentNode.removeChild === 'function') {
            childEl.parentNode.removeChild(childEl);
          } else if (typeof childEl.remove === 'function') {
            childEl.remove();
          }
        }
      }
    }
  }

  get zIndexMode() {
    return this._zIndexMode;
  }

  set zIndexMode(mode) {
    if (typeof mode !== 'string' || !VALID_Z_INDEX_MODES.has(mode)) {
      throw new RangeError(`Stage zIndexMode must be 'local' or 'global', got "${mode}"`);
    }
    this._zIndexMode = mode;
  }

  registerTracker(name, tracker) {
    if (typeof name !== 'string' || !name.trim()) {
      throw new TypeError('Stage.registerTracker requires a non-empty string name');
    }
    if (!tracker || typeof tracker !== 'object') {
      throw new TypeError(`Stage.registerTracker("${name}") requires a numeric ValueTracker or Signal`);
    }
    const hasGetValue = typeof tracker.getValue === 'function';
    const curVal = hasGetValue ? tracker.getValue() : tracker.value;
    if (typeof curVal !== 'number' || !Number.isFinite(curVal)) {
      throw new RangeError(`Stage.registerTracker("${name}") requires a finite numeric tracker value, got ${curVal}`);
    }
    let writableValue = false;
    if (typeof tracker.setValue === 'function' || typeof tracker.set === 'function') {
      writableValue = true;
    } else {
      let proto = tracker;
      while (proto && proto !== Object.prototype) {
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc) {
          writableValue = ('get' in desc || 'set' in desc)
            ? typeof desc.set === 'function'
            : desc.writable === true;
          break;
        }
        proto = Object.getPrototypeOf(proto);
      }
    }
    if (!writableValue) {
      throw new TypeError(`Stage.registerTracker("${name}") requires a writable ValueTracker or Signal (read-only tracker rejected)`);
    }
    this._trackers.set(name.trim().normalize('NFC'), tracker);
    return this;
  }

  getTrackers() {
    return new Map(this._trackers);
  }

  allocateId(prefix = 'node') {
    const key = String(prefix || 'node');
    const next = (this._idCounters.get(key) ?? 0) + 1;
    this._idCounters.set(key, next);
    return `${key}_${next}`;
  }

  allocateUpdaterOrder() {
    return ++this._updaterSeq;
  }

  add(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n._attachStage(this);
      this.root.add(n);
    }
    return this;
  }

  addHud(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      n.parallax = 0;
      n._attachStage(this);
      this.hud.add(n);
    }
    return this;
  }

  _createGrainCanvas(pixels, size) {
    let canvas = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
    } else if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(size, size);
    }
    if (canvas) {
      const gctx = canvas.getContext('2d');
      if (gctx && typeof gctx.createImageData === 'function') {
        const imgData = gctx.createImageData(size, size);
        imgData.data.set(pixels);
        gctx.putImageData(imgData, 0, 0);
      }
    }
    return canvas;
  }

  _ensureGrainTiles() {
    const size = this.grainSize;
    const total = size * size * 4;
    if (!this._grainTiles || this._grainTiles.length !== 8) {
      const tiles = new Array(8);
      for (let slot = 0; slot < 8; slot++) {
        const pixels = new Uint8ClampedArray(total);
        const prng = createPrng(deriveSeed(this.seed, `stage_grain_${slot}`));
        for (let i = 0; i < total; i += 4) {
          const v = Math.floor(prng.next() * 256);
          pixels[i] = v;
          pixels[i + 1] = v;
          pixels[i + 2] = v;
          pixels[i + 3] = 255;
        }
        tiles[slot] = {
          pixels,
          canvas: this._createGrainCanvas(pixels, size),
        };
      }
      this._grainTiles = tiles;
    } else {
      for (let slot = 0; slot < 8; slot++) {
        if (!this._grainTiles[slot].canvas) {
          this._grainTiles[slot].canvas = this._createGrainCanvas(this._grainTiles[slot].pixels, size);
        }
      }
    }
    this._grainPixels = this._grainTiles[0].pixels;
    this._grainCanvas = this._grainTiles[0].canvas;
  }

  _ensureGrainTile() {
    this._ensureGrainTiles();
  }

  _renderFilmGrain(ctx, W, H, t = 0, frameOpt = null) {
    if (this.grainOpacity <= 0) return;
    this._ensureGrainTiles();

    const frame = Number.isInteger(frameOpt)
      ? frameOpt
      : Math.round((Number.isFinite(t) ? t : 0) * this.fps);

    let tileIdx = 0;
    let dx = 0;
    let dy = 0;
    if (this.grainFps > 0) {
      const bucketFrame = quantizeFrame(frame, this.fps, this.grainFps, this.grainPhase);
      const phase = Math.round(this.grainPhase || 0);
      const bucketIdx = this.grainFps < this.fps
        ? Math.floor((Math.max(0, Math.round(frame) - phase) * this.grainFps) / this.fps)
        : bucketFrame;
      tileIdx = ((bucketIdx % 8) + 8) % 8;
      const offsetPrng = createPrng(deriveSeed(this.seed, `stage_grain_offset_${bucketFrame}`));
      const maxOffset = Math.max(0, this.grainSize - 1);
      dx = maxOffset > 0 ? offsetPrng.int(0, maxOffset) : 0;
      dy = maxOffset > 0 ? offsetPrng.int(0, maxOffset) : 0;
    }

    const tileCanvas = this._grainTiles?.[tileIdx]?.canvas ?? this._grainCanvas;
    if (!tileCanvas) return;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, this.grainOpacity));
    if (typeof ctx.createPattern === 'function') {
      const pattern = ctx.createPattern(tileCanvas, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        if (dx !== 0 || dy !== 0) {
          ctx.translate(-dx, -dy);
          ctx.fillRect(dx, dy, W, H);
        } else {
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();
        return;
      }
    }
    if (typeof ctx.drawImage === 'function') {
      const s = this.grainSize;
      for (let y = -dy; y < H; y += s) {
        for (let x = -dx; x < W; x += s) {
          ctx.drawImage(tileCanvas, x, y);
        }
      }
    }
    ctx.restore();
  }

  registerLayoutPass(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError(`Stage.registerLayoutPass requires a function, got ${typeof fn}`);
    }
    if (!this._layoutPasses.includes(fn)) {
      this._layoutPasses.push(fn);
    }
    return this;
  }

  relayout() {
    const walkBottomUp = (node) => {
      if (!node) return;
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          walkBottomUp(child);
        }
      }
      if (typeof node.relayout === 'function') {
        node.relayout(this);
      }
    };

    walkBottomUp(this.root);
    walkBottomUp(this.hud);

    for (const fn of this._layoutPasses) {
      fn(this);
    }
    return this;
  }

  setMathInvert(active) {
    const layer = this._resolveMathLayer();
    if (!layer || !layer.style) return this;
    layer.style.filter = active ? 'invert(1)' : '';
    return this;
  }

  _shouldInvertMathLayer(t, frameOpt = null) {
    const frame = Number.isInteger(frameOpt)
      ? frameOpt
      : Math.round((Number.isFinite(t) ? t : 0) * this.fps);
    const tEval = Number.isInteger(frameOpt) ? frameOpt / this.fps : t;

    const visit = (node, parentVisible, parentOpacity) => {
      if (!node) return false;
      const effVisible = parentVisible && node.visible !== false;
      const effOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
      if (!effVisible || effOpacity <= 0.001) return false;

      const isImpactFx = node.type === 'ImpactFrameFX' || node.constructor?.name === 'ImpactFrameFX';
      if (isImpactFx && node.invertWorld !== false) {
        if (typeof node.getActiveInvertState === 'function') {
          const st = node.getActiveInvertState(tEval, this);
          if (st && st.active && st.localIdx === 0) return true;
        } else {
          const active = typeof node.isActiveAtTime === 'function'
            ? node.isActiveAtTime(tEval, this)
            : (Number.isFinite(node.startFrame) && frame >= node.startFrame && frame < node.startFrame + (node.durationFrames ?? 1));
          if (active) {
            const localIdx = Number.isFinite(node.localIdx)
              ? node.localIdx
              : (Number.isFinite(node.startFrame) ? frame - node.startFrame : -1);
            if (localIdx === 0) return true;
          }
        }
      }

      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (visit(child, effVisible, effOpacity)) return true;
        }
      }
      return false;
    };

    return visit(this.root, true, 1) || visit(this.hud, true, 1);
  }

  _resolveMathLayer() {
    if (this.mathLayer) return this.mathLayer;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      return document.getElementById('fm-math-layer');
    }
    return null;
  }

  _collectGlobalEntries(t, frameArg) {
    const entries = [];
    let treeOrder = 0;

    const collectFromNode = (node, layerPass, parallax, stopParent) => {
      if (!node || !node.visible || (node.opacity ?? 1) <= 0.001) return;

      const type = node.type || node.constructor?.name || '';
      if (type === 'AlwaysRedraw' && !node._hasBuiltOnce && typeof node.ensureBuilt === 'function') {
        const tEval = Number.isFinite(t) ? t : 0;
        node.ensureBuilt(tEval, frameArg);
      }

      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      if (!hasChildren || isStackingContextNode(node)) {
        entries.push({
          node,
          kind: 'subtree',
          layerPass,
          parallax,
          zIndex: safeZIndex(node),
          treeOrder: treeOrder++,
          stopParent,
        });
        return;
      }

      const hasOwnDom = Boolean(typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement);
      const hasOwnDraw = node.draw !== Node.prototype.draw && type !== 'AlwaysRedraw';
      if (hasOwnDraw || hasOwnDom) {
        entries.push({
          node,
          kind: 'self',
          layerPass,
          parallax,
          zIndex: safeZIndex(node),
          treeOrder: treeOrder++,
          stopParent,
        });
      }

      for (const child of node.children) {
        collectFromNode(child, layerPass, parallax, stopParent);
      }
    };

    for (const node of this.root.children) {
      if (!node || node.overlay === true) continue;
      collectFromNode(node, 0, node.parallax ?? 1, this.root);
    }
    for (const node of this.root.children) {
      if (!node || node.overlay !== true) continue;
      collectFromNode(node, 1, node.parallax ?? 1, this.root);
    }
    for (const node of this.hud.children) {
      if (!node || node.overlay === true) continue;
      collectFromNode(node, 2, 0, this.hud);
    }
    for (const node of this.hud.children) {
      if (!node || node.overlay !== true) continue;
      collectFromNode(node, 3, 0, this.hud);
    }

    entries.sort((a, b) => {
      if (a.layerPass !== b.layerPass) return a.layerPass - b.layerPass;
      if (a.layerPass === 0 && a.parallax !== b.parallax) return a.parallax - b.parallax;
      if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
      return a.treeOrder - b.treeOrder;
    });

    return entries;
  }

  _renderGlobalEntry(ctx, entry, W, H, t, cameraOverride = null, filterFn = null) {
    const { node, kind, parallax, stopParent } = entry;
    if (!node || !node.visible || (node.opacity ?? 1) <= 0.001) return;
    if (filterFn && !nodePassesFilter(node, filterFn, stopParent)) return;

    const cam = cameraOverride || this.camera;
    ctx.save();
    cam.applyTransform(ctx, W, H, t, parallax);
    if (kind === 'subtree') {
      applyAncestorTransform(ctx, node, stopParent);
      if (filterFn) {
        this._renderNodeFiltered(ctx, node, t, filterFn);
      } else {
        node.render(ctx, t, this);
      }
    } else {
      if (typeof ctx.transform === 'function') {
        const rm = getRelativeMatrix(node, stopParent);
        ctx.transform(rm[0], rm[1], rm[2], rm[3], rm[4], rm[5]);
      } else {
        applyAncestorTransform(ctx, node, stopParent);
        ctx.translate(node.x, node.y);
        if (node.rotation !== 0) ctx.rotate(node.rotation);
        if (node.scaleX !== 1 || node.scaleY !== 1) ctx.scale(node.scaleX, node.scaleY);
      }
      ctx.globalAlpha *= Math.max(0, Math.min(1, node.opacity ?? 1));
      const compFps = this.fps ?? LAYOUT.fps;
      const effFpsStep = node.getEffectiveFpsStep();
      const effFpsPhase = node.getEffectiveFpsPhase();
      const tEff = (typeof t === 'number' && Number.isFinite(t))
        ? quantizeTime(t, compFps, effFpsStep, effFpsPhase)
        : t;
      node.draw(ctx, tEff, this);
    }
    ctx.restore();
  }

  _renderNodeFiltered(ctx, node, t, filterFn) {
    if (!node || !node.visible || (node.opacity ?? 1) <= 0.001) return;
    if (!filterFn(node)) return;
    const prevFilter = this._activeNodeFilter;
    this._activeNodeFilter = filterFn;
    try {
      node.render(ctx, t, this);
    } finally {
      this._activeNodeFilter = prevFilter;
    }
  }

  _drawViewportLabel(ctx, rect, vp) {
    const labelText = String(vp.label ?? '').normalize('NFC').trim();
    if (!labelText || typeof ctx.fillText !== 'function') return;

    const fontSize = vp.labelFontSize ?? 14;
    const padX = 10;
    const padY = 5;
    const x0 = rect.x + 12;
    const y0 = rect.y + 12;

    ctx.save();
    ctx.font = `600 ${fontSize}px ${TYPOGRAPHY.sans}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const textW = typeof ctx.measureText === 'function'
      ? Math.max(fontSize * 1.5, ctx.measureText(labelText).width)
      : labelText.length * fontSize * 0.58;
    const boxW = Math.min(rect.width - 24, textW + padX * 2);
    const boxH = fontSize + padY * 2;

    if (boxW > 4 && boxH > 4) {
      traceViewportPath(ctx, { x: x0, y: y0, width: boxW, height: boxH }, 6);
      ctx.fillStyle = 'rgba(6, 6, 8, 0.78)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(82, 82, 91, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = vp.labelColor ?? '#A1A1AA';
      ctx.fillText(labelText, x0 + padX, y0 + boxH * 0.5 + 0.5, Math.max(1, boxW - padX * 2));
    }
    ctx.restore();
  }

  _syncMultiViewportMathLayer(layer, t, frameOpt = null, globalEntries = null) {
    const W = this.width;
    const H = this.height;
    const doc = layer.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const resolvedEntries = this.camera.getOrderedViewports()
      .filter((vp) => vp && vp.visible !== false)
      .map((vp) => ({ vp, rect: vp.resolveRect(W, H) }))
      .filter(({ rect }) => rect && rect.width > 0 && rect.height > 0 && Number.isFinite(rect.x) && Number.isFinite(rect.y));
    const orderedViewports = resolvedEntries.map((entry) => entry.vp);
    const resolvedRects = resolvedEntries.map((entry) => entry.rect);
    const activeVpIds = new Set(orderedViewports.map((vp) => vp.id));

    // Remove stale viewport containers (moving any canonical managed math elements back to layer first)
    for (const [vpId, vpDiv] of [...this._vpMathLayers.entries()]) {
      if (!activeVpIds.has(vpId)) {
        const ch = vpDiv?.children ?? vpDiv?.childNodes ?? null;
        if (ch && typeof ch[Symbol.iterator] === 'function') {
          for (const item of Array.from(ch)) {
            if (!item || item._fmVpClone || item._fmWrappedMathEl?._fmVpClone) continue;
            const targetEl = item._fmWrappedMathEl ?? item;
            if (this._managedMathEls.has(targetEl) && typeof layer.appendChild === 'function') {
              if (Array.isArray(targetEl._fmClipWrappers) && targetEl._fmClipWrappers.length > 0) {
                const outer = targetEl._fmClipWrappers[0];
                if (outer) outer._fmWrappedMathEl = null;
                targetEl._fmClipWrappers = null;
              }
              layer.appendChild(targetEl);
            }
          }
        }
        if (vpDiv?.parentNode && typeof vpDiv.parentNode.removeChild === 'function') {
          vpDiv.parentNode.removeChild(vpDiv);
        } else if (typeof vpDiv?.remove === 'function') {
          vpDiv.remove();
        }
        this._vpMathLayers.delete(vpId);
      }
    }

    const unwrapClipWrappersInto = (el, host) => {
      const wrappers = el._fmClipWrappers;
      if (Array.isArray(wrappers) && wrappers.length > 0) {
        if (host && el.parentNode !== host && typeof host.appendChild === 'function') {
          host.appendChild(el);
        }
        const outer = wrappers[0];
        if (outer) outer._fmWrappedMathEl = null;
        if (outer?.parentNode && typeof outer.parentNode.removeChild === 'function') {
          outer.parentNode.removeChild(outer);
        } else if (typeof outer?.remove === 'function') {
          outer.remove();
        }
        el._fmClipWrappers = null;
      }
    };

    const removeVpClones = (vpDiv) => {
      const ch = vpDiv?.children ?? vpDiv?.childNodes ?? null;
      if (!ch || typeof ch[Symbol.iterator] !== 'function') return;
      for (const item of Array.from(ch)) {
        if (item && (item._fmVpClone === true || item._fmWrappedMathEl?._fmVpClone === true)) {
          if (item.parentNode && typeof item.parentNode.removeChild === 'function') {
            item.parentNode.removeChild(item);
          } else if (typeof item.remove === 'function') {
            item.remove();
          }
        }
      }
    };

    const usedOriginalEls = new Set();
    const visitedOriginalEls = new Set();

    const applyDomPlacement = (el, host, node, cam, viewW, viewH, effectiveOpacity, effectiveParallax, ancestorClips, zOrder, isClone, measureEl) => {
      if (!el.style) {
        if (el.parentNode !== host && typeof host.appendChild === 'function') {
          host.appendChild(el);
        }
        return;
      }
      el.style.position = 'absolute';
      el.style.left = '0px';
      el.style.top = '0px';
      el.style.transformOrigin = '0 0';

      const camMat = cam.getTransformMatrix(viewW, viewH, t, effectiveParallax);
      const m = mulMatrix(camMat, node.getWorldMatrix());
      const transformStr = `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4]}, ${m[5]}) translate(-50%, -50%)`;
      const { clipPaths, width: clipW, height: clipH } = computeDomClipPaths(node, measureEl || el, ancestorClips);
      const canWrap = clipPaths.length > 1 && doc && typeof doc.createElement === 'function';

      if (canWrap) {
        const needed = clipPaths.length - 1;
        let wrappers = !isClone && Array.isArray(el._fmClipWrappers) ? el._fmClipWrappers : null;
        if (!wrappers || wrappers.length !== needed) {
          if (!isClone) unwrapClipWrappersInto(el, host);
          wrappers = [];
          for (let wi = 0; wi < needed; wi++) {
            const div = doc.createElement('div');
            if (div.dataset) div.dataset.fmClipWrapper = String(wi);
            if (isClone) div._fmVpClone = true;
            wrappers.push(div);
          }
          for (let wi = 0; wi < needed - 1; wi++) {
            wrappers[wi].appendChild(wrappers[wi + 1]);
          }
          wrappers[needed - 1].appendChild(el);
          wrappers[0]._fmWrappedMathEl = el;
          if (typeof host.appendChild === 'function') {
            host.appendChild(wrappers[0]);
          }
          if (!isClone) el._fmClipWrappers = wrappers;
        } else {
          wrappers[0]._fmWrappedMathEl = el;
          if (wrappers[0].parentNode !== host && typeof host.appendChild === 'function') {
            host.appendChild(wrappers[0]);
          }
          if (el.parentNode !== wrappers[needed - 1]) {
            wrappers[needed - 1].appendChild(el);
          }
        }

        const outer = wrappers[0];
        outer.style.position = 'absolute';
        outer.style.left = '0px';
        outer.style.top = '0px';
        outer.style.width = `${fmtClipPx(clipW)}px`;
        outer.style.height = `${fmtClipPx(clipH)}px`;
        outer.style.transformOrigin = '0 0';
        outer.style.transform = transformStr;
        outer.style.opacity = String(effectiveOpacity);
        outer.style.visibility = 'visible';
        outer.style.zIndex = String(zOrder);
        outer.style.clipPath = clipPaths[0];

        for (let wi = 1; wi < needed; wi++) {
          const mid = wrappers[wi];
          mid.style.position = 'absolute';
          mid.style.left = '0px';
          mid.style.top = '0px';
          mid.style.width = `${fmtClipPx(clipW)}px`;
          mid.style.height = `${fmtClipPx(clipH)}px`;
          mid.style.clipPath = clipPaths[wi];
        }

        el.style.transform = 'none';
        el.style.opacity = '1';
        el.style.visibility = 'visible';
        el.style.zIndex = '';
        el.style.clipPath = clipPaths[clipPaths.length - 1];
      } else {
        if (!isClone) unwrapClipWrappersInto(el, host);
        if (el.parentNode !== host && typeof host.appendChild === 'function') {
          host.appendChild(el);
        }
        el.style.transform = transformStr;
        el.style.opacity = String(effectiveOpacity);
        el.style.visibility = 'visible';
        el.style.zIndex = String(zOrder);
        el.style.clipPath = clipPaths[0] ?? '';
      }
    };

    const syncViewportMath = (vp, vpIdx, vpDiv, rect) => {
      let zOrder = 1;
      const safeVpTag = `fm_vp_${vpIdx}_${String(vp.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const filterFn = typeof vp.nodeFilter === 'function' ? vp.nodeFilter : null;

      const syncNodeInVp = (node, effectiveOpacity, effectiveVisible, effectiveParallax, ancestorClips) => {
        const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
        if (!el) return;
        this._managedMathEls.add(el);
        visitedOriginalEls.add(el);
        if (!effectiveVisible || effectiveOpacity <= 0.001) return;

        if (!usedOriginalEls.has(el)) {
          usedOriginalEls.add(el);
          const wasConnected = Boolean(el.isConnected);
          if (!wasConnected && el.parentNode !== vpDiv && typeof vpDiv.appendChild === 'function') {
            vpDiv.appendChild(el);
            if (el.isConnected && typeof node._syncDomTransform === 'function') {
              node._syncDomTransform();
            }
          }
          applyDomPlacement(el, vpDiv, node, vp.camera, rect.width, rect.height, effectiveOpacity, effectiveParallax, ancestorClips, zOrder++, false, el);
        } else if (typeof el.cloneNode === 'function') {
          const clone = el.cloneNode(true);
          clone._fmVpClone = true;
          if (clone.dataset) {
            clone.dataset.fmVpClone = '1';
            clone.dataset.viewportId = vp.id;
          }
          rescopeClonedDomIds(clone, safeVpTag);
          if (clone.style) {
            clone.style.transform = '';
            clone.style.clipPath = '';
          }
          applyDomPlacement(clone, vpDiv, node, vp.camera, rect.width, rect.height, effectiveOpacity, effectiveParallax, ancestorClips, zOrder++, true, el);
        }
      };

      const visitVp = (node, parentOpacity, parentVisible, inheritedParallax, ancestorClips = []) => {
        if (!node || typeof node !== 'object') return;
        if (filterFn && !filterFn(node)) return;
        const effectiveVisible = parentVisible && node.visible !== false;
        const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
        syncNodeInVp(node, effectiveOpacity, effectiveVisible, inheritedParallax, ancestorClips);

        if (node.children && node.children.length > 0) {
          let nextClips = ancestorClips;
          if (node.clipRect || node.clipShape) {
            const wm = node.getWorldMatrix();
            nextClips = [...ancestorClips];
            if (node.clipRect) {
              nextClips.push({ kind: 'rect', cr: normalizeClipRect(node.clipRect), worldMat: wm });
            }
            if (node.clipShape) {
              nextClips.push({ kind: 'shape', cs: normalizeClipShape(node.clipShape), worldMat: wm });
            }
          }
          const sortedChildren = node.children.slice().sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const child of sortedChildren) {
            visitVp(child, effectiveOpacity, effectiveVisible, inheritedParallax, nextClips);
          }
        }
      };

      if (this.zIndexMode === 'global') {
        const frameArg = Number.isInteger(frameOpt)
          ? frameOpt
          : Math.round((Number.isFinite(t) ? t : 0) * this.fps);
        const entries = globalEntries ?? this._collectGlobalEntries(t, frameArg);
        for (const entry of entries) {
          const isHudPass = entry.layerPass === 2 || entry.layerPass === 3;
          if (isHudPass && !vp.includeHud) continue;
          if (filterFn && !nodePassesFilter(entry.node, filterFn, entry.stopParent)) continue;
          if (entry.kind === 'subtree') {
            visitVp(entry.node, 1, true, entry.parallax, []);
          } else {
            syncNodeInVp(entry.node, Math.max(0, Math.min(1, entry.node.opacity ?? 1)), entry.node.visible !== false, entry.parallax, []);
          }
        }
      } else {
        const worldNodes = this.root.children
          .filter((n) => !n.overlay)
          .sort((a, b) => {
            const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
            return dp !== 0 ? dp : (safeZIndex(a) - safeZIndex(b));
          });
        for (const node of worldNodes) {
          visitVp(node, 1, true, node.parallax ?? 1);
        }

        const worldOverlayNodes = this.root.children
          .filter((n) => n.overlay === true)
          .sort((a, b) => safeZIndex(a) - safeZIndex(b));
        for (const node of worldOverlayNodes) {
          visitVp(node, 1, true, node.parallax ?? 1);
        }

        if (vp.includeHud && this.hud) {
          const hudNodes = this.hud.children
            .filter((n) => !n.overlay)
            .sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const node of hudNodes) {
            visitVp(node, 1, true, 0);
          }
          const hudOverlayNodes = this.hud.children
            .filter((n) => n.overlay === true)
            .sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const node of hudOverlayNodes) {
            visitVp(node, 1, true, 0);
          }
        }
      }
    };

    for (let vpIdx = 0; vpIdx < orderedViewports.length; vpIdx++) {
      const vp = orderedViewports[vpIdx];
      const rect = resolvedRects[vpIdx];

      let vpDiv = this._vpMathLayers.get(vp.id);
      if (!vpDiv) {
        if (!doc || typeof doc.createElement !== 'function') continue;
        vpDiv = doc.createElement('div');
        vpDiv.className = 'fm-vp-math-layer';
        if (vpDiv.dataset) vpDiv.dataset.viewportId = vp.id;
        vpDiv._fmVpContainer = true;
        this._vpMathLayers.set(vp.id, vpDiv);
      }
      if (vpDiv.parentNode !== layer && typeof layer.appendChild === 'function') {
        layer.appendChild(vpDiv);
      }
      if (vpDiv.style) {
        vpDiv.style.position = 'absolute';
        vpDiv.style.left = `${fmtClipPx(rect.x)}px`;
        vpDiv.style.top = `${fmtClipPx(rect.y)}px`;
        vpDiv.style.width = `${fmtClipPx(rect.width)}px`;
        vpDiv.style.height = `${fmtClipPx(rect.height)}px`;
        vpDiv.style.overflow = 'hidden';
        vpDiv.style.pointerEvents = 'none';
        vpDiv.style.borderRadius = vp.borderRadius > 0 ? `${fmtClipPx(vp.borderRadius)}px` : '';
        vpDiv.style.zIndex = String(vpIdx + 1);

        const occluders = [];
        for (let j = vpIdx + 1; j < orderedViewports.length; j++) {
          const occVp = orderedViewports[j];
          if (!occVp || !occVp.bg) continue;
          const bgAlpha = parseCssColorAlpha(occVp.bg);
          if (bgAlpha <= 0.001) continue;
          const occRect = resolvedRects[j];
          if (!occRect || !(occRect.width > 0 && occRect.height > 0) || !Number.isFinite(occRect.x) || !Number.isFinite(occRect.y)) continue;
          if (
            occRect.x < rect.x + rect.width
            && occRect.x + occRect.width > rect.x
            && occRect.y < rect.y + rect.height
            && occRect.y + occRect.height > rect.y
          ) {
            occluders.push({
              rect: occRect,
              bgAlpha,
              borderRadius: occVp.borderRadius ?? 0,
              borderWidth: occVp.borderWidth ?? 0,
              borderColor: occVp.borderColor ?? null,
            });
          }
        }
        const maskVal = buildViewportOcclusionMask(rect, occluders);
        vpDiv.style.maskImage = maskVal;
        vpDiv.style.webkitMaskImage = maskVal;
        if (maskVal) {
          vpDiv.style.maskRepeat = 'no-repeat';
          vpDiv.style.webkitMaskRepeat = 'no-repeat';
          vpDiv.style.maskSize = '100% 100%';
          vpDiv.style.webkitMaskSize = '100% 100%';
        } else {
          vpDiv.style.maskRepeat = '';
          vpDiv.style.webkitMaskRepeat = '';
          vpDiv.style.maskSize = '';
          vpDiv.style.webkitMaskSize = '';
        }
      }

      removeVpClones(vpDiv);
      syncViewportMath(vp, vpIdx, vpDiv, rect);
    }

    // Stage-level HUD math nodes (when at least one viewport does not embed HUD)
    removeVpClones(layer);
    const allIncludeHud = orderedViewports.length > 0 && orderedViewports.every((vp) => vp.includeHud === true);
    if (!allIncludeHud && this.hud) {
      let hudZ = orderedViewports.length + 10;
      const syncStageHudNode = (node, effectiveOpacity, effectiveVisible, ancestorClips = []) => {
        const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
        if (!el) return;
        this._managedMathEls.add(el);
        visitedOriginalEls.add(el);
        if (!effectiveVisible || effectiveOpacity <= 0.001) return;
        if (!usedOriginalEls.has(el)) {
          usedOriginalEls.add(el);
          const wasConnected = Boolean(el.isConnected);
          if (!wasConnected && el.parentNode !== layer && typeof layer.appendChild === 'function') {
            layer.appendChild(el);
            if (el.isConnected && typeof node._syncDomTransform === 'function') {
              node._syncDomTransform();
            }
          }
          applyDomPlacement(el, layer, node, this.camera, W, H, effectiveOpacity, 0, ancestorClips, hudZ++, false, el);
        } else if (typeof el.cloneNode === 'function') {
          const clone = el.cloneNode(true);
          clone._fmVpClone = true;
          if (clone.dataset) {
            clone.dataset.fmVpClone = '1';
            clone.dataset.viewportId = 'stage_hud';
          }
          rescopeClonedDomIds(clone, 'fm_vp_stage_hud');
          if (clone.style) {
            clone.style.transform = '';
            clone.style.clipPath = '';
          }
          applyDomPlacement(clone, layer, node, this.camera, W, H, effectiveOpacity, 0, ancestorClips, hudZ++, true, el);
        }
      };
      const visitStageHud = (node, parentOpacity, parentVisible, ancestorClips = []) => {
        if (!node || typeof node !== 'object') return;
        const effectiveVisible = parentVisible && node.visible !== false;
        const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
        syncStageHudNode(node, effectiveOpacity, effectiveVisible, ancestorClips);
        if (node.children && node.children.length > 0) {
          let nextClips = ancestorClips;
          if (node.clipRect || node.clipShape) {
            const wm = node.getWorldMatrix();
            nextClips = [...ancestorClips];
            if (node.clipRect) {
              nextClips.push({ kind: 'rect', cr: normalizeClipRect(node.clipRect), worldMat: wm });
            }
            if (node.clipShape) {
              nextClips.push({ kind: 'shape', cs: normalizeClipShape(node.clipShape), worldMat: wm });
            }
          }
          const sortedChildren = node.children.slice().sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const child of sortedChildren) {
            visitStageHud(child, effectiveOpacity, effectiveVisible, nextClips);
          }
        }
      };
      if (this.zIndexMode === 'global') {
        const frameArg = Number.isInteger(frameOpt)
          ? frameOpt
          : Math.round((Number.isFinite(t) ? t : 0) * this.fps);
        const entries = globalEntries ?? this._collectGlobalEntries(t, frameArg);
        for (const entry of entries) {
          if (entry.layerPass !== 2 && entry.layerPass !== 3) continue;
          if (entry.kind === 'subtree') {
            visitStageHud(entry.node, 1, true, []);
          } else {
            syncStageHudNode(
              entry.node,
              Math.max(0, Math.min(1, entry.node.opacity ?? 1)),
              entry.node.visible !== false,
              [],
            );
          }
        }
      } else {
        const hudNodes = this.hud.children
          .filter((n) => !n.overlay)
          .sort((a, b) => safeZIndex(a) - safeZIndex(b));
        for (const node of hudNodes) {
          visitStageHud(node, 1, true, []);
        }
        const hudOverlayNodes = this.hud.children
          .filter((n) => n.overlay === true)
          .sort((a, b) => safeZIndex(a) - safeZIndex(b));
        for (const node of hudOverlayNodes) {
          visitStageHud(node, 1, true, []);
        }
      }
    }

    // Hide any managed math elements in the tree that were NOT rendered in any visible viewport
    const hideUnusedInTree = (node) => {
      if (!node || typeof node !== 'object') return;
      const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
      if (el && !usedOriginalEls.has(el)) {
        visitedOriginalEls.add(el);
        this._managedMathEls.add(el);
        unwrapClipWrappersInto(el, layer);
        if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
        }
        if (el.style) {
          el.style.position = 'absolute';
          el.style.left = '0px';
          el.style.top = '0px';
          el.style.transformOrigin = '0 0';
          el.style.visibility = 'hidden';
          el.style.opacity = '0';
          el.style.transform = '';
          el.style.clipPath = '';
          el.style.zIndex = '';
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) hideUnusedInTree(ch);
      }
    };
    hideUnusedInTree(this.root);
    hideUnusedInTree(this.hud);

    // Prune detached/stale Fremion-managed canonical math elements (clones are already refreshed above)
    const pruneFromHost = (host) => {
      const rawChildren = host?.children ?? host?.childNodes ?? null;
      if (!rawChildren || typeof rawChildren[Symbol.iterator] !== 'function') return;
      for (const childEl of Array.from(rawChildren)) {
        if (!childEl || typeof childEl !== 'object' || childEl._fmVpContainer || childEl._fmVpClone) continue;
        const targetEl = childEl._fmWrappedMathEl ?? childEl;
        if (!this._managedMathEls.has(targetEl) || visitedOriginalEls.has(targetEl)) continue;
        unwrapClipWrappersInto(targetEl, host);
        if (targetEl.parentNode && typeof targetEl.parentNode.removeChild === 'function') {
          targetEl.parentNode.removeChild(targetEl);
        } else if (typeof targetEl.remove === 'function') {
          targetEl.remove();
        }
      }
    };
    pruneFromHost(layer);
    for (const vpDiv of this._vpMathLayers.values()) {
      pruneFromHost(vpDiv);
    }
  }

  _syncMathLayer(t, frameOpt = null, globalEntries = null) {
    const layer = this._resolveMathLayer();
    if (!layer) return;

    this.setMathInvert(this._shouldInvertMathLayer(t, frameOpt));

    if (isMultiCamera(this.camera)) {
      this._syncMultiViewportMathLayer(layer, t, frameOpt, globalEntries);
      return;
    }

    this._cleanupMultiViewportMathLayers(layer);

    const W = this.width;
    const H = this.height;
    let zOrder = 1;
    const visitedEls = new Set();

    const unwrapClipWrappers = (el) => {
      const wrappers = el._fmClipWrappers;
      if (Array.isArray(wrappers) && wrappers.length > 0) {
        if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
        }
        const outer = wrappers[0];
        if (outer) outer._fmWrappedMathEl = null;
        if (outer?.parentNode && typeof outer.parentNode.removeChild === 'function') {
          outer.parentNode.removeChild(outer);
        } else if (typeof outer?.remove === 'function') {
          outer.remove();
        }
        el._fmClipWrappers = null;
      }
    };

    const visit = (node, parentOpacity, parentVisible, inheritedParallax, ancestorClips = []) => {
      const effectiveVisible = parentVisible && node.visible !== false;
      const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, node.opacity ?? 1));
      const effectiveParallax = inheritedParallax;

      const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
      if (el) {
        const wasConnected = Boolean(el.isConnected);
        visitedEls.add(el);
        this._managedMathEls.add(el);
        if (el.style) {
          el.style.position = 'absolute';
          el.style.left = '0px';
          el.style.top = '0px';
          el.style.transformOrigin = '0 0';
          if (!effectiveVisible || effectiveOpacity <= 0.001) {
            unwrapClipWrappers(el);
            if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
              layer.appendChild(el);
            }
            el.style.visibility = 'hidden';
            el.style.opacity = '0';
            el.style.transform = '';
            el.style.clipPath = '';
            el.style.zIndex = '';
          } else {
            if (!wasConnected && el.parentNode !== layer && typeof layer.appendChild === 'function') {
              layer.appendChild(el);
              if (el.isConnected && typeof node._syncDomTransform === 'function') {
                node._syncDomTransform();
              }
            }
            const camMat = this.camera.getTransformMatrix(W, H, t, effectiveParallax);
            const m = mulMatrix(camMat, node.getWorldMatrix());
            const transformStr = `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4]}, ${m[5]}) translate(-50%, -50%)`;
            const { clipPaths, width: clipW, height: clipH } = computeDomClipPaths(node, el, ancestorClips);
            const doc = el.ownerDocument || layer.ownerDocument || (typeof document !== 'undefined' ? document : null);
            const canWrap = clipPaths.length > 1 && doc && typeof doc.createElement === 'function';

            if (canWrap) {
              const needed = clipPaths.length - 1;
              let wrappers = Array.isArray(el._fmClipWrappers) ? el._fmClipWrappers : null;
              if (!wrappers || wrappers.length !== needed) {
                unwrapClipWrappers(el);
                wrappers = [];
                for (let wi = 0; wi < needed; wi++) {
                  const div = doc.createElement('div');
                  div.dataset && (div.dataset.fmClipWrapper = String(wi));
                  wrappers.push(div);
                }
                for (let wi = 0; wi < needed - 1; wi++) {
                  wrappers[wi].appendChild(wrappers[wi + 1]);
                }
                wrappers[needed - 1].appendChild(el);
                wrappers[0]._fmWrappedMathEl = el;
                if (typeof layer.appendChild === 'function') {
                  layer.appendChild(wrappers[0]);
                }
                el._fmClipWrappers = wrappers;
              } else {
                wrappers[0]._fmWrappedMathEl = el;
                if (wrappers[0].parentNode !== layer && typeof layer.appendChild === 'function') {
                  layer.appendChild(wrappers[0]);
                }
                if (el.parentNode !== wrappers[needed - 1]) {
                  wrappers[needed - 1].appendChild(el);
                }
              }

              const outer = wrappers[0];
              outer.style.position = 'absolute';
              outer.style.left = '0px';
              outer.style.top = '0px';
              outer.style.width = `${fmtClipPx(clipW)}px`;
              outer.style.height = `${fmtClipPx(clipH)}px`;
              outer.style.transformOrigin = '0 0';
              outer.style.transform = transformStr;
              outer.style.opacity = String(effectiveOpacity);
              outer.style.visibility = 'visible';
              outer.style.zIndex = String(zOrder++);
              outer.style.clipPath = clipPaths[0];

              for (let wi = 1; wi < needed; wi++) {
                const mid = wrappers[wi];
                mid.style.position = 'absolute';
                mid.style.left = '0px';
                mid.style.top = '0px';
                mid.style.width = `${fmtClipPx(clipW)}px`;
                mid.style.height = `${fmtClipPx(clipH)}px`;
                mid.style.clipPath = clipPaths[wi];
              }

              el.style.transform = 'none';
              el.style.opacity = '1';
              el.style.visibility = 'visible';
              el.style.zIndex = '';
              el.style.clipPath = clipPaths[clipPaths.length - 1];
            } else {
              unwrapClipWrappers(el);
              if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
                layer.appendChild(el);
              }
              el.style.transform = transformStr;
              el.style.opacity = String(effectiveOpacity);
              el.style.visibility = 'visible';
              el.style.zIndex = String(zOrder++);
              el.style.clipPath = clipPaths[0] ?? '';
            }
          }
        } else if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
        }
      }

      if (node.children && node.children.length > 0) {
        let nextClips = ancestorClips;
        if (node.clipRect || node.clipShape) {
          const wm = node.getWorldMatrix();
          nextClips = [...ancestorClips];
          if (node.clipRect) {
            nextClips.push({ kind: 'rect', cr: normalizeClipRect(node.clipRect), worldMat: wm });
          }
          if (node.clipShape) {
            nextClips.push({ kind: 'shape', cs: normalizeClipShape(node.clipShape), worldMat: wm });
          }
        }
        const sortedChildren = node.children.slice().sort((a, b) => safeZIndex(a) - safeZIndex(b));
        for (const child of sortedChildren) {
          visit(child, effectiveOpacity, effectiveVisible, effectiveParallax, nextClips);
        }
      }
    };

    const syncSingleVisibleNode = (node, effectiveParallax) => {
      const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
      if (!el) return;
      const wasConnected = Boolean(el.isConnected);
      visitedEls.add(el);
      this._managedMathEls.add(el);
      if (el.style) {
        el.style.position = 'absolute';
        el.style.left = '0px';
        el.style.top = '0px';
        el.style.transformOrigin = '0 0';
        if (!wasConnected && el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
          if (el.isConnected && typeof node._syncDomTransform === 'function') {
            node._syncDomTransform();
          }
        }
        const camMat = this.camera.getTransformMatrix(W, H, t, effectiveParallax);
        const m = mulMatrix(camMat, node.getWorldMatrix());
        const transformStr = `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4]}, ${m[5]}) translate(-50%, -50%)`;
        unwrapClipWrappers(el);
        if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
          layer.appendChild(el);
        }
        el.style.transform = transformStr;
        el.style.opacity = String(Math.max(0, Math.min(1, node.opacity ?? 1)));
        el.style.visibility = 'visible';
        el.style.zIndex = String(zOrder++);
        el.style.clipPath = '';
      } else if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
        layer.appendChild(el);
      }
    };

    const hideUnvisitedInTree = (node) => {
      if (!node || typeof node !== 'object') return;
      const el = typeof node.getDomElement === 'function' ? node.getDomElement() : node._domElement;
      if (el && !visitedEls.has(el)) {
        visitedEls.add(el);
        this._managedMathEls.add(el);
        if (el.style) {
          unwrapClipWrappers(el);
          if (el.parentNode !== layer && typeof layer.appendChild === 'function') {
            layer.appendChild(el);
          }
          el.style.position = 'absolute';
          el.style.left = '0px';
          el.style.top = '0px';
          el.style.transformOrigin = '0 0';
          el.style.visibility = 'hidden';
          el.style.opacity = '0';
          el.style.transform = '';
          el.style.clipPath = '';
          el.style.zIndex = '';
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          hideUnvisitedInTree(ch);
        }
      }
    };

    if (this.zIndexMode === 'global') {
      const frameArg = Number.isInteger(frameOpt)
        ? frameOpt
        : Math.round((Number.isFinite(t) ? t : 0) * this.fps);
      const entries = globalEntries ?? this._collectGlobalEntries(t, frameArg);
      for (const entry of entries) {
        if (entry.kind === 'subtree') {
          visit(entry.node, 1, true, entry.parallax, []);
        } else {
          syncSingleVisibleNode(entry.node, entry.parallax);
        }
      }
      hideUnvisitedInTree(this.root);
      hideUnvisitedInTree(this.hud);
    } else {
      const worldNodes = this.root.children
        .filter((n) => !n.overlay)
        .sort((a, b) => {
          const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
          return dp !== 0 ? dp : (safeZIndex(a) - safeZIndex(b));
        });
      for (const node of worldNodes) {
        visit(node, 1, true, node.parallax ?? 1);
      }

      const worldOverlayNodes = this.root.children
        .filter((n) => n.overlay === true)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of worldOverlayNodes) {
        visit(node, 1, true, node.parallax ?? 1);
      }

      const hudNodes = this.hud.children
        .filter((n) => !n.overlay)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of hudNodes) {
        visit(node, 1, true, 0);
      }

      const hudOverlayNodes = this.hud.children
        .filter((n) => n.overlay === true)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of hudOverlayNodes) {
        visit(node, 1, true, 0);
      }
    }

    // Prune detached/unvisited Fremion-managed math elements (e.g. replaced by AlwaysRedraw)
    // while never touching foreign DOM elements inside #fm-math-layer.
    const rawLayerChildren = layer.children ?? layer.childNodes ?? null;
    if (rawLayerChildren && typeof rawLayerChildren[Symbol.iterator] === 'function') {
      const snapshot = Array.from(rawLayerChildren);
      for (const childEl of snapshot) {
        if (!childEl || typeof childEl !== 'object') continue;
        if (childEl._fmVpClone === true || childEl._fmWrappedMathEl?._fmVpClone === true || childEl._fmVpContainer === true) {
          if (childEl.parentNode && typeof childEl.parentNode.removeChild === 'function') {
            childEl.parentNode.removeChild(childEl);
          } else if (typeof childEl.remove === 'function') {
            childEl.remove();
          }
          continue;
        }
        const targetEl = childEl._fmWrappedMathEl ?? childEl;
        if (!this._managedMathEls.has(targetEl) || visitedEls.has(targetEl)) continue;
        unwrapClipWrappers(targetEl);
        if (targetEl.parentNode && typeof targetEl.parentNode.removeChild === 'function') {
          targetEl.parentNode.removeChild(targetEl);
        } else if (typeof targetEl.remove === 'function') {
          targetEl.remove();
        }
        if (childEl !== targetEl && childEl.parentNode && typeof childEl.parentNode.removeChild === 'function') {
          childEl.parentNode.removeChild(childEl);
        } else if (childEl !== targetEl && typeof childEl.remove === 'function') {
          childEl.remove();
        }
      }
    }
  }

  /**
   * Render a complete deterministic frame at timestamp `t` (or integer frame via options.frame).
   */
  renderFrame(ctx, t, options = {}) {
    const W = this.width;
    const H = this.height;
    const frameArg = Number.isInteger(options.frame)
      ? options.frame
      : Math.round((Number.isFinite(t) ? t : 0) * this.fps);

    ctx.save();
    // 1. Deep obsidian base fill
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, W, H);

    // 2. Subtle atmospheric center radial bloom
    if (this.radialGlow > 0) {
      const grad = ctx.createRadialGradient(W * 0.5, H * 0.48, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.62);
      grad.addColorStop(0, `rgba(255, 255, 255, ${this.radialGlow})`);
      grad.addColorStop(0.55, `rgba(255, 255, 255, ${this.radialGlow * 0.18})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    const notifyBeforeRender = (node) => {
      if (!node || typeof node !== 'object') return;
      if (typeof node.onBeforeRender === 'function') {
        node.onBeforeRender(t, this);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) notifyBeforeRender(ch);
      }
    };
    notifyBeforeRender(this.root);
    if (this.hud) notifyBeforeRender(this.hud);

    let globalEntries = null;
    if (isMultiCamera(this.camera)) {
      if (this.zIndexMode === 'global') {
        globalEntries = this._collectGlobalEntries(t, frameArg);
      }

      const orderedViewports = this.camera.getOrderedViewports().filter((vp) => vp && vp.visible !== false);

      for (const vp of orderedViewports) {
        const rect = vp.resolveRect(W, H);
        if (!rect || !(rect.width > 0 && rect.height > 0) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) continue;
        const filterFn = typeof vp.nodeFilter === 'function' ? vp.nodeFilter : null;

        ctx.save();
        traceViewportPath(ctx, rect, vp.borderRadius);
        ctx.clip();

        if (vp.bg) {
          ctx.fillStyle = vp.bg;
          ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
        }

        const prevFilter = this._activeNodeFilter;
        this._activeNodeFilter = filterFn;
        ctx.save();
        try {
          ctx.translate(rect.x, rect.y);

          if (this.zIndexMode === 'global') {
            for (const entry of globalEntries) {
              if (entry.layerPass === 0 || entry.layerPass === 1) {
                this._renderGlobalEntry(ctx, entry, rect.width, rect.height, t, vp.camera, filterFn);
              }
            }
            if (vp.includeHud && this.hud) {
              for (const entry of globalEntries) {
                if (entry.layerPass === 2 || entry.layerPass === 3) {
                  this._renderGlobalEntry(ctx, entry, rect.width, rect.height, t, vp.camera, filterFn);
                }
              }
            }
          } else {
            const worldNodes = this.root.children
              .filter((n) => !n.overlay)
              .sort((a, b) => {
                const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
                return dp !== 0 ? dp : (safeZIndex(a) - safeZIndex(b));
              });
            for (const node of worldNodes) {
              if (!node.visible || node.opacity <= 0.001) continue;
              if (filterFn && !filterFn(node)) continue;
              ctx.save();
              vp.camera.applyTransform(ctx, rect.width, rect.height, t, node.parallax ?? 1);
              node.render(ctx, t, this);
              ctx.restore();
            }

            const worldOverlayNodes = this.root.children
              .filter((n) => n.overlay === true)
              .sort((a, b) => safeZIndex(a) - safeZIndex(b));
            for (const node of worldOverlayNodes) {
              if (!node.visible || node.opacity <= 0.001) continue;
              if (filterFn && !filterFn(node)) continue;
              ctx.save();
              vp.camera.applyTransform(ctx, rect.width, rect.height, t, node.parallax ?? 1);
              node.render(ctx, t, this);
              ctx.restore();
            }

            if (vp.includeHud && this.hud) {
              const hudNodes = this.hud.children
                .filter((n) => !n.overlay)
                .sort((a, b) => safeZIndex(a) - safeZIndex(b));
              for (const node of hudNodes) {
                if (!node.visible || node.opacity <= 0.001) continue;
                if (filterFn && !filterFn(node)) continue;
                ctx.save();
                vp.camera.applyTransform(ctx, rect.width, rect.height, t, 0);
                node.render(ctx, t, this);
                ctx.restore();
              }

              const hudOverlayNodes = this.hud.children
                .filter((n) => n.overlay === true)
                .sort((a, b) => safeZIndex(a) - safeZIndex(b));
              for (const node of hudOverlayNodes) {
                if (!node.visible || node.opacity <= 0.001) continue;
                if (filterFn && !filterFn(node)) continue;
                ctx.save();
                vp.camera.applyTransform(ctx, rect.width, rect.height, t, 0);
                node.render(ctx, t, this);
                ctx.restore();
              }
            }
          }
        } finally {
          ctx.restore();
          this._activeNodeFilter = prevFilter;
        }

        if (vp.label) {
          this._drawViewportLabel(ctx, rect, vp);
        }
        ctx.restore();

        if (vp.borderWidth > 0 && vp.borderColor) {
          ctx.save();
          traceViewportPath(ctx, rect, vp.borderRadius);
          ctx.strokeStyle = vp.borderColor;
          ctx.lineWidth = vp.borderWidth;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 4. Subtle cinematic vignette (pre-HUD so TimelineRuler stays crisp)
      if (this.vignette > 0) {
        const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, H * 0.35, W * 0.5, H * 0.5, W * 0.72);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, `rgba(0,0,0,${this.vignette})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, W, H);
      }

      // 5. Stage-level HUD once over full canvas (unless all visible viewports already embed HUD)
      const allIncludeHud = orderedViewports.length > 0 && orderedViewports.every((vp) => vp.includeHud === true);
      if (!allIncludeHud && this.hud) {
        if (this.zIndexMode === 'global') {
          for (const entry of globalEntries) {
            if (entry.layerPass === 2 || entry.layerPass === 3) {
              this._renderGlobalEntry(ctx, entry, W, H, t);
            }
          }
        } else {
          const hudNodes = this.hud.children
            .filter((n) => !n.overlay)
            .sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const node of hudNodes) {
            if (!node.visible || node.opacity <= 0.001) continue;
            ctx.save();
            this.camera.applyTransform(ctx, W, H, t, 0);
            node.render(ctx, t, this);
            ctx.restore();
          }
          const hudOverlayNodes = this.hud.children
            .filter((n) => n.overlay === true)
            .sort((a, b) => safeZIndex(a) - safeZIndex(b));
          for (const node of hudOverlayNodes) {
            if (!node.visible || node.opacity <= 0.001) continue;
            ctx.save();
            this.camera.applyTransform(ctx, W, H, t, 0);
            node.render(ctx, t, this);
            ctx.restore();
          }
        }
      }
    } else if (this.zIndexMode === 'global') {
      globalEntries = this._collectGlobalEntries(t, frameArg);

      // 3. World-space nodes (non-overlay) globally sorted by (parallax, zIndex, treeOrder)
      for (const entry of globalEntries) {
        if (entry.layerPass === 0) {
          this._renderGlobalEntry(ctx, entry, W, H, t);
        }
      }

      // 3.5. World-space overlay pass globally sorted by (zIndex, treeOrder)
      for (const entry of globalEntries) {
        if (entry.layerPass === 1) {
          this._renderGlobalEntry(ctx, entry, W, H, t);
        }
      }

      // 4. Subtle cinematic vignette (pre-HUD so TimelineRuler stays crisp)
      if (this.vignette > 0) {
        const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, H * 0.35, W * 0.5, H * 0.5, W * 0.72);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, `rgba(0,0,0,${this.vignette})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, W, H);
      }

      // 5. Screen-locked HUD layer globally sorted by (zIndex, treeOrder)
      for (const entry of globalEntries) {
        if (entry.layerPass === 2) {
          this._renderGlobalEntry(ctx, entry, W, H, t);
        }
      }

      // 5.5. HUD overlay pass globally sorted by (zIndex, treeOrder)
      for (const entry of globalEntries) {
        if (entry.layerPass === 3) {
          this._renderGlobalEntry(ctx, entry, W, H, t);
        }
      }
    } else {
      // 3. World-space nodes (non-overlay) sorted by (parallax, zIndex)
      const worldNodes = this.root.children
        .filter((n) => !n.overlay)
        .sort((a, b) => {
          const dp = (a.parallax ?? 1) - (b.parallax ?? 1);
          return dp !== 0 ? dp : (safeZIndex(a) - safeZIndex(b));
        });
      for (const node of worldNodes) {
        if (!node.visible || node.opacity <= 0.001) continue;
        ctx.save();
        this.camera.applyTransform(ctx, W, H, t, node.parallax ?? 1);
        node.render(ctx, t, this);
        ctx.restore();
      }

      // 3.5. World-space overlay pass (e.g. ImpactFrameFX) sorted by zIndex — covers all world nodes before HUD
      const worldOverlayNodes = this.root.children
        .filter((n) => n.overlay === true)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of worldOverlayNodes) {
        if (!node.visible || node.opacity <= 0.001) continue;
        ctx.save();
        this.camera.applyTransform(ctx, W, H, t, node.parallax ?? 1);
        node.render(ctx, t, this);
        ctx.restore();
      }

      // 4. Subtle cinematic vignette (pre-HUD so TimelineRuler stays crisp)
      if (this.vignette > 0) {
        const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, H * 0.35, W * 0.5, H * 0.5, W * 0.72);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, `rgba(0,0,0,${this.vignette})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, W, H);
      }

      // 5. Screen-locked HUD layer (non-overlay, e.g. TimelineRuler) unified with Camera parallax=0 transform
      const hudNodes = this.hud.children
        .filter((n) => !n.overlay)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of hudNodes) {
        if (!node.visible || node.opacity <= 0.001) continue;
        ctx.save();
        this.camera.applyTransform(ctx, W, H, t, 0);
        node.render(ctx, t, this);
        ctx.restore();
      }

      // 5.5. HUD overlay pass (hud.children where overlay === true) sorted by zIndex
      const hudOverlayNodes = this.hud.children
        .filter((n) => n.overlay === true)
        .sort((a, b) => safeZIndex(a) - safeZIndex(b));
      for (const node of hudOverlayNodes) {
        if (!node.visible || node.opacity <= 0.001) continue;
        ctx.save();
        this.camera.applyTransform(ctx, W, H, t, 0);
        node.render(ctx, t, this);
        ctx.restore();
      }
    }

    // 6. Deterministic seeded film grain + optional Studio composition grid
    this._renderFilmGrain(ctx, W, H, t, frameArg);

    if (options.showGrid) {
      this._drawCompositionGrid(ctx, W, H);
    }

    ctx.restore();

    // Synchronize dual-layer DOM math overlay
    this._syncMathLayer(t, frameArg, globalEntries);
  }

  _drawCompositionGrid(ctx, W, H) {
    ctx.save();
    ctx.strokeStyle = 'rgba(234, 179, 8, 0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 6]);
    // Safe margin box
    ctx.strokeRect(LAYOUT.safeX, LAYOUT.safeY, W - LAYOUT.safeX * 2, H - LAYOUT.safeY * 2);

    // Bottom TimelineRuler HUD reserve line
    const rulerY = H - LAYOUT.rulerHeight;
    ctx.strokeStyle = 'rgba(234, 179, 8, 0.32)';
    ctx.beginPath();
    ctx.moveTo(0, rulerY);
    ctx.lineTo(W, rulerY);
    ctx.stroke();

    // Rule of thirds
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    for (const f of [1 / 3, 2 / 3]) {
      ctx.beginPath();
      ctx.moveTo(W * f, 0);
      ctx.lineTo(W * f, H);
      ctx.moveTo(0, H * f);
      ctx.lineTo(W, H * f);
      ctx.stroke();
    }

    // Center crosshair
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.28)';
    ctx.beginPath();
    ctx.moveTo(W * 0.5 - 24, H * 0.5);
    ctx.lineTo(W * 0.5 + 24, H * 0.5);
    ctx.moveTo(W * 0.5, H * 0.5 - 24);
    ctx.lineTo(W * 0.5, H * 0.5 + 24);
    ctx.stroke();
    ctx.restore();
  }
}
