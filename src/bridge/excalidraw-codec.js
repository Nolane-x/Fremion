/**
 * Bidirectional Excalidraw v2 Codec & Scene Module Codegen (Interface Contract 3)
 * 100% browser-safe ESM — pure deterministic PRNG, strict NFC normalization.
 */

import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { deriveSeed } from '../core/prng.js';
import { serializeSvgPath } from '../primitives/vector-path.js';
import { COMPLEX_MAPS } from '../primitives/complex-plane.js';
import { SURFACE_PRESETS } from '../primitives/surfaces-3d.js';

const VALID_ELEMENT_TYPES = new Set([
  'frame',
  'rectangle',
  'ellipse',
  'diamond',
  'text',
  'line',
  'arrow',
  'freedraw',
  'image',
]);

const CONTAINER_TYPES = new Set(['rectangle', 'ellipse', 'diamond']);

export class ExcalidrawCodecError extends Error {
  constructor(message, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(message, safeOpts.cause ? { cause: safeOpts.cause } : undefined);
    this.name = 'ExcalidrawCodecError';
    if (safeOpts.cause !== undefined) {
      this.cause = safeOpts.cause;
    }
  }
}

function nfc(value) {
  if (value === undefined || value === null) return '';
  return String(value).normalize('NFC');
}

function nfcOptional(value) {
  if (value === undefined || value === null) return undefined;
  return String(value).normalize('NFC');
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundPx(value, decimals = 4) {
  const n = num(value, 0);
  const factor = 10 ** decimals;
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sanitizeId(raw, fallback = 'node') {
  const cleaned = nfc(raw)
    .replace(/[^a-zA-Z0-9_$]/g, '_')
    .replace(/^_+/, '');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `n_${cleaned}` : cleaned;
}

function normalizeFremionMeta(rawCw) {
  if (!rawCw || typeof rawCw !== 'object' || Array.isArray(rawCw)) return undefined;
  const out = {};
  if (rawCw.nodeType != null) out.nodeType = nfc(rawCw.nodeType);
  if (rawCw.nodeId != null) out.nodeId = nfc(rawCw.nodeId);
  if (rawCw.beatId != null) out.beatId = nfc(rawCw.beatId);
  if (rawCw.enterAt !== undefined) out.enterAt = num(rawCw.enterAt, 0);
  if (rawCw.duration !== undefined) out.duration = Math.max(0.0001, num(rawCw.duration, 0.65));
  if (rawCw.exitAt !== undefined) out.exitAt = num(rawCw.exitAt, 0);
  if (rawCw.exitDuration !== undefined) out.exitDuration = Math.max(0.0001, num(rawCw.exitDuration, 0.35));
  if (rawCw.ease != null) out.ease = nfc(rawCw.ease);
  if (rawCw.sfx !== undefined && rawCw.sfx !== null) {
    if (Array.isArray(rawCw.sfx)) {
      out.sfx = rawCw.sfx.map((s) => (typeof s === 'string' ? nfc(s) : { ...s }));
    } else {
      out.sfx = typeof rawCw.sfx === 'string' ? nfc(rawCw.sfx) : { ...rawCw.sfx };
    }
  }
  if (rawCw.latex != null) out.latex = nfc(rawCw.latex);
  if (rawCw.src != null) out.src = nfc(rawCw.src);
  if (rawCw.initialOpacity !== undefined) out.initialOpacity = clamp(num(rawCw.initialOpacity, 1), 0, 1);
  if (rawCw.targetOpacity !== undefined) out.targetOpacity = clamp(num(rawCw.targetOpacity, 1), 0, 1);
  if (rawCw.worldFrame !== undefined) out.worldFrame = Boolean(rawCw.worldFrame);
  if (rawCw.spatialZone != null) out.spatialZone = nfc(rawCw.spatialZone);
  if (rawCw.allowOffscreen !== undefined) out.allowOffscreen = Boolean(rawCw.allowOffscreen);
  if (rawCw.allowOverlap !== undefined) out.allowOverlap = Boolean(rawCw.allowOverlap);
  if (rawCw.allowStaticHold !== undefined) out.allowStaticHold = Boolean(rawCw.allowStaticHold);
  if (rawCw.isBackdrop !== undefined) out.isBackdrop = Boolean(rawCw.isBackdrop);
  if (rawCw.isHud !== undefined) out.isHud = Boolean(rawCw.isHud);
  if (rawCw.simWorld && typeof rawCw.simWorld === 'object' && !Array.isArray(rawCw.simWorld)) {
    out.simWorld = deepNormalizeStrings(rawCw.simWorld);
  }
  if (rawCw.props && typeof rawCw.props === 'object' && !Array.isArray(rawCw.props)) {
    out.props = deepNormalizeStrings(rawCw.props);
  }
  if (rawCw.pinTo3D && typeof rawCw.pinTo3D === 'object' && !Array.isArray(rawCw.pinTo3D)) {
    out.pinTo3D = deepNormalizeStrings(rawCw.pinTo3D);
  }
  if (rawCw.moveCamera && typeof rawCw.moveCamera === 'object' && !Array.isArray(rawCw.moveCamera)) {
    out.moveCamera = deepNormalizeStrings(rawCw.moveCamera);
  }
  if (rawCw.syncMatrixNodeId != null) {
    out.syncMatrixNodeId = nfc(rawCw.syncMatrixNodeId);
  }
  if (rawCw.animateTraversal && typeof rawCw.animateTraversal === 'object' && !Array.isArray(rawCw.animateTraversal)) {
    out.animateTraversal = deepNormalizeStrings(rawCw.animateTraversal);
  }
  if (rawCw.animateProgress && typeof rawCw.animateProgress === 'object' && !Array.isArray(rawCw.animateProgress)) {
    out.animateProgress = deepNormalizeStrings(rawCw.animateProgress);
  }
  return out;
}

function deepNormalizeStrings(val) {
  if (typeof val === 'string') return val.normalize('NFC');
  if (Array.isArray(val)) return val.map(deepNormalizeStrings);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[String(k).normalize('NFC')] = deepNormalizeStrings(v);
    }
    return out;
  }
  return val;
}

function validatePointsArray(points, elementLabel) {
  if (!Array.isArray(points)) {
    throw new ExcalidrawCodecError(`Corrupt Excalidraw element "${elementLabel}": points must be an array`);
  }
  return points.map((pt, idx) => {
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new ExcalidrawCodecError(`Corrupt Excalidraw element "${elementLabel}": points[${idx}] must be [x, y]`);
    }
    const px = pt[0];
    const py = pt[1];
    if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
      throw new ExcalidrawCodecError(`Corrupt Excalidraw element "${elementLabel}": points[${idx}] must contain finite numbers`);
    }
    return [px, py];
  });
}

function validateBinding(binding, label, elId) {
  if (binding === null || binding === undefined) return null;
  if (typeof binding !== 'object' || Array.isArray(binding) || typeof binding.elementId !== 'string') {
    throw new ExcalidrawCodecError(`Corrupt Excalidraw element "${elId}": invalid ${label}`);
  }
  return {
    elementId: nfc(binding.elementId),
    focus: Number.isFinite(binding.focus) ? binding.focus : 0,
    gap: Number.isFinite(binding.gap) ? binding.gap : 4,
  };
}

/**
 * Validate and normalize an Excalidraw v1/v2 document into canonical Excalidraw v2 JSON.
 * - Rejects malformed JSON, non-objects, wrong type, unsupported version, non-array elements, corrupt elements.
 * - Filters `isDeleted === true` elements before validation/conversion.
 * - Normalizes legacy v1 `boundElementIds` -> `boundElements` and `strokeSharpness` -> `roundness`.
 * - Normalizes all strings via `.normalize('NFC')`.
 */
export function normalizeExcalidrawDocument(excalidrawJson) {
  let doc = excalidrawJson;
  if (typeof excalidrawJson === 'string') {
    try {
      doc = JSON.parse(excalidrawJson);
    } catch (err) {
      throw new ExcalidrawCodecError(`Invalid Excalidraw JSON string: ${err.message}`, { cause: err });
    }
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new ExcalidrawCodecError('Invalid Excalidraw document: expected a non-null JSON object');
  }
  if (doc.type !== 'excalidraw') {
    throw new ExcalidrawCodecError(`Invalid Excalidraw document type: expected "excalidraw", got ${JSON.stringify(doc.type)}`);
  }
  if (doc.version !== 2 && doc.version !== 1) {
    throw new ExcalidrawCodecError(`Unsupported Excalidraw version: ${JSON.stringify(doc.version)} (expected 1 or 2)`);
  }
  if (!Array.isArray(doc.elements)) {
    throw new ExcalidrawCodecError('Invalid Excalidraw document: "elements" must be an array');
  }

  // First pass: check structural objects, filter isDeleted === true, map active element types by id
  const rawActive = [];
  const typeById = new Map();
  for (let i = 0; i < doc.elements.length; i++) {
    const el = doc.elements[i];
    if (!el || typeof el !== 'object' || Array.isArray(el)) {
      throw new ExcalidrawCodecError(`Corrupt Excalidraw element at index ${i}: expected an object`);
    }
    if (el.isDeleted === true) continue;
    rawActive.push({ el, idx: i });
    if (typeof el.id === 'string' && typeof el.type === 'string') {
      typeById.set(nfc(el.id), el.type);
    }
  }

  // Second pass: strict element validation + v1 -> v2 normalization
  const elements = [];
  for (const { el, idx } of rawActive) {
    if (typeof el.type !== 'string' || !VALID_ELEMENT_TYPES.has(el.type)) {
      throw new ExcalidrawCodecError(
        `Invalid or corrupt Excalidraw element at index ${idx}: unsupported type ${JSON.stringify(el.type)}`
      );
    }
    const label = typeof el.id === 'string' ? el.id : `${el.type}#${idx}`;
    if (typeof el.x !== 'number' || !Number.isFinite(el.x) || typeof el.y !== 'number' || !Number.isFinite(el.y)) {
      throw new ExcalidrawCodecError(
        `Corrupt Excalidraw element "${label}": x and y must be finite numbers`
      );
    }
    if (el.width !== undefined && (typeof el.width !== 'number' || !Number.isFinite(el.width) || el.width < 0)) {
      throw new ExcalidrawCodecError(
        `Corrupt Excalidraw element "${label}": width must be a finite non-negative number`
      );
    }
    if (el.height !== undefined && (typeof el.height !== 'number' || !Number.isFinite(el.height) || el.height < 0)) {
      throw new ExcalidrawCodecError(
        `Corrupt Excalidraw element "${label}": height must be a finite non-negative number`
      );
    }
    if (el.angle !== undefined && (typeof el.angle !== 'number' || !Number.isFinite(el.angle))) {
      throw new ExcalidrawCodecError(
        `Corrupt Excalidraw element "${label}": angle must be a finite number`
      );
    }
    if (el.opacity !== undefined && (typeof el.opacity !== 'number' || !Number.isFinite(el.opacity))) {
      throw new ExcalidrawCodecError(
        `Corrupt Excalidraw element "${label}": opacity must be a finite number`
      );
    }

    const out = { ...el };
    out.id = typeof el.id === 'string' && el.id.trim().length > 0 ? nfc(el.id) : `el_${idx}_${el.type}`;
    out.isDeleted = false;
    out.angle = el.angle !== undefined ? el.angle : 0;
    out.opacity = el.opacity !== undefined ? clamp(el.opacity, 0, 100) : 100;

    if (el.points !== undefined) {
      out.points = validatePointsArray(el.points, label);
    }
    if (el.width === undefined) {
      out.width = out.points ? computePointsSpan(out.points).width : 0;
    }
    if (el.height === undefined) {
      out.height = out.points ? computePointsSpan(out.points).height : 0;
    }

    // Legacy v1 boundElementIds -> v2 boundElements
    if (Object.hasOwn(out, 'boundElementIds')) {
      if (Array.isArray(out.boundElementIds)) {
        const mapped = out.boundElementIds.map((entry) => {
          if (typeof entry === 'string') {
            const refId = nfc(entry);
            return { id: refId, type: typeById.get(refId) ?? 'arrow' };
          }
          if (entry && typeof entry === 'object' && entry.id != null) {
            const refId = nfc(entry.id);
            return { id: refId, type: nfc(entry.type ?? typeById.get(refId) ?? 'arrow') };
          }
          return null;
        }).filter(Boolean);
        if (Array.isArray(out.boundElements)) {
          const seen = new Set(out.boundElements.map((b) => b.id));
          for (const m of mapped) {
            if (!seen.has(m.id)) {
              out.boundElements.push(m);
              seen.add(m.id);
            }
          }
        } else {
          out.boundElements = mapped;
        }
      } else if (out.boundElements === undefined) {
        out.boundElements = null;
      }
      delete out.boundElementIds;
    } else if (Array.isArray(out.boundElements)) {
      out.boundElements = out.boundElements
        .filter((b) => b && typeof b === 'object' && b.id != null)
        .map((b) => ({ id: nfc(b.id), type: nfc(b.type ?? typeById.get(nfc(b.id)) ?? 'arrow') }));
    }

    // Legacy v1 strokeSharpness -> v2 roundness
    if (Object.hasOwn(out, 'strokeSharpness')) {
      if (out.roundness === undefined) {
        out.roundness = out.strokeSharpness === 'round' ? { type: 3 } : null;
      }
      delete out.strokeSharpness;
    }

    if (out.name !== undefined && out.name !== null) out.name = nfc(out.name);
    if (out.text !== undefined && out.text !== null) out.text = nfc(out.text);
    if (out.originalText !== undefined && out.originalText !== null) out.originalText = nfc(out.originalText);
    if (out.containerId !== undefined && out.containerId !== null) out.containerId = nfc(out.containerId);
    if (out.frameId !== undefined && out.frameId !== null) out.frameId = nfc(out.frameId);
    if (out.fileId !== undefined && out.fileId !== null) out.fileId = nfc(out.fileId);
    if (out.startBinding !== undefined) out.startBinding = validateBinding(out.startBinding, 'startBinding', out.id);
    if (out.endBinding !== undefined) out.endBinding = validateBinding(out.endBinding, 'endBinding', out.id);

    if (out.customData && typeof out.customData === 'object') {
      const nextCustom = { ...out.customData };
      if (nextCustom.fremion) {
        nextCustom.fremion = normalizeFremionMeta(nextCustom.fremion);
      }
      out.customData = nextCustom;
    }

    elements.push(out);
  }

  const rawAppState = doc.appState && typeof doc.appState === 'object' && !Array.isArray(doc.appState)
    ? doc.appState
    : {};
  const appState = {
    ...rawAppState,
    gridSize: rawAppState.gridSize ?? null,
    viewBackgroundColor: typeof rawAppState.viewBackgroundColor === 'string'
      ? rawAppState.viewBackgroundColor
      : PALETTE.bg,
    theme: typeof rawAppState.theme === 'string' ? rawAppState.theme : 'dark',
  };
  if (rawAppState.fremionBrief && typeof rawAppState.fremionBrief === 'object') {
    appState.fremionBrief = deepNormalizeStrings(rawAppState.fremionBrief);
  }
  if (rawAppState.fremionSpatialWorld && typeof rawAppState.fremionSpatialWorld === 'object') {
    appState.fremionSpatialWorld = deepNormalizeStrings(rawAppState.fremionSpatialWorld);
  }

  const files = {};
  if (doc.files && typeof doc.files === 'object' && !Array.isArray(doc.files)) {
    for (const [fid, entry] of Object.entries(doc.files)) {
      if (entry && typeof entry === 'object') {
        files[nfc(fid)] = {
          ...entry,
          id: nfc(entry.id ?? fid),
          mimeType: nfc(entry.mimeType ?? 'image/png'),
          dataURL: entry.dataURL != null ? nfc(entry.dataURL) : '',
        };
      }
    }
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: typeof doc.source === 'string' && doc.source.trim() ? nfc(doc.source) : 'fremion-studio',
    elements,
    appState,
    files,
  };
}

function computePointsSpan(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function isStraightCornerPolygon(localPoints) {
  if (!Array.isArray(localPoints) || localPoints.length < 4) return false;
  const first = localPoints[0];
  const last = localPoints[localPoints.length - 1];
  if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-2) return false;

  const verts = [];
  for (let i = 0; i < localPoints.length - 1; i++) {
    const p = localPoints[i];
    const prev = verts.length > 0 ? verts[verts.length - 1] : null;
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-3) {
      verts.push(p);
    }
  }
  if (verts.length < 3 || verts.length > 6) return false;

  const n = verts.length;
  let maxCosTurn = -1;
  for (let i = 0; i < n; i++) {
    const a = verts[(i - 1 + n) % n];
    const b = verts[i];
    const c = verts[(i + 1) % n];
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = c.x - b.x;
    const vy = c.y - b.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu <= 1e-4 || lv <= 1e-4) return false;
    const cosTurn = (ux * vx + uy * vy) / (lu * lv);
    if (cosTurn > maxCosTurn) maxCosTurn = cosTurn;
  }
  return maxCosTurn <= 0.866;
}

function buildLinearPolygonSegments(localPoints) {
  const segs = [];
  for (let i = 0; i < localPoints.length - 1; i++) {
    const p0 = localPoints[i];
    const p1 = localPoints[i + 1];
    if (Math.hypot(p1.x - p0.x, p1.y - p0.y) <= 1e-6) continue;
    const dx = (p1.x - p0.x) / 3;
    const dy = (p1.y - p0.y) / 3;
    segs.push([
      { x: roundPx(p0.x), y: roundPx(p0.y) },
      { x: roundPx(p0.x + dx), y: roundPx(p0.y + dy) },
      { x: roundPx(p1.x - dx), y: roundPx(p1.y - dy) },
      { x: roundPx(p1.x), y: roundPx(p1.y) },
    ]);
  }
  return segs;
}

function normalizeFremionSegments(rawSegs, pointsSpan) {
  if (!Array.isArray(rawSegs) || rawSegs.length === 0) return null;
  const out = [];
  for (const seg of rawSegs) {
    if (!Array.isArray(seg) || seg.length < 4) return null;
    const cleanSeg = [];
    for (let k = 0; k < 4; k++) {
      const p = seg[k];
      if (!p || typeof p.x !== 'number' || !Number.isFinite(p.x) || typeof p.y !== 'number' || !Number.isFinite(p.y)) {
        return null;
      }
      cleanSeg.push({ x: p.x, y: p.y });
    }
    out.push(cleanSeg);
  }
  const segPts = segmentsToLocalPoints(out);
  if (segPts.length === 0) return null;
  const segSpan = computePointsSpan(segPts.map((p) => [p.x, p.y]));
  const tolW = Math.max(1, pointsSpan.width * 0.02);
  const tolH = Math.max(1, pointsSpan.height * 0.02);
  if (Math.abs(segSpan.width - pointsSpan.width) > tolW || Math.abs(segSpan.height - pointsSpan.height) > tolH) {
    return null;
  }
  return out;
}

function catmullRomToCubicSegments(localPoints) {
  if (!Array.isArray(localPoints) || localPoints.length < 2) return [];
  if (localPoints.length === 2) {
    const [p0, p1] = localPoints;
    const dx = (p1.x - p0.x) / 3;
    const dy = (p1.y - p0.y) / 3;
    return [[
      { x: roundPx(p0.x), y: roundPx(p0.y) },
      { x: roundPx(p0.x + dx), y: roundPx(p0.y + dy) },
      { x: roundPx(p1.x - dx), y: roundPx(p1.y - dy) },
      { x: roundPx(p1.x), y: roundPx(p1.y) },
    ]];
  }
  const segs = [];
  const n = localPoints.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = localPoints[Math.max(0, i - 1)];
    const p1 = localPoints[i];
    const p2 = localPoints[i + 1];
    const p3 = localPoints[Math.min(n - 1, i + 2)];
    const c1 = {
      x: roundPx(p1.x + (p2.x - p0.x) / 6),
      y: roundPx(p1.y + (p2.y - p0.y) / 6),
    };
    const c2 = {
      x: roundPx(p2.x - (p3.x - p1.x) / 6),
      y: roundPx(p2.y - (p3.y - p1.y) / 6),
    };
    segs.push([
      { x: roundPx(p1.x), y: roundPx(p1.y) },
      c1,
      c2,
      { x: roundPx(p2.x), y: roundPx(p2.y) },
    ]);
  }
  return segs;
}

function parseMathText(rawText, cwMeta) {
  const text = nfc(rawText);
  const trimmed = text.trim();
  const isDisplayDollar = trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length >= 4;
  const isInlineDollar = !isDisplayDollar && trimmed.startsWith('$') && trimmed.endsWith('$') && trimmed.length >= 2;
  const isMath = cwMeta?.nodeType === 'MathExpr' || isDisplayDollar || isInlineDollar;
  if (!isMath) return { isMath: false, text };

  let latex = '';
  if (typeof cwMeta?.latex === 'string' && cwMeta.latex.trim().length > 0) {
    latex = nfc(cwMeta.latex);
  } else if (isDisplayDollar) {
    latex = nfc(trimmed.slice(2, -2).trim());
  } else if (isInlineDollar) {
    latex = nfc(trimmed.slice(1, -1).trim());
  } else {
    latex = nfc(trimmed);
  }

  const displayMode = cwMeta?.props?.displayMode !== undefined
    ? Boolean(cwMeta.props.displayMode)
    : (isDisplayDollar || !isInlineDollar);

  return { isMath: true, latex, displayMode };
}

const ATOMIC_COMPOSITE_TYPES = new Set([
  'Axes',
  'NumberPlane',
  'LinearTransformGrid',
  'ComplexPlane',
  'MatrixNode',
  'Viewport3D',
  'NumberLine',
  'UnitInterval',
  'MathGraph',
  'DiGraph',
  'SampleSpace',
  'Angle',
  'RightAngle',
  'ArcBetweenPoints',
  'Sector',
  'Annulus',
  'RegularPolygon',
  'StarPolygon',
  'DashedLine',
  'BraceBetweenPoints',
  'FourierEpicycles',
  'Molecule2D',
  'VectorField2D',
  'WaveOptics',
  'Iso3D',
  'DataSeries',
  'GeoMap2D',
  'SystemArchitecture',
  'StickCharacterRig',
  'CodeBlock',
  'TransformMatchingMath',
  'MorphShape',
  'ZoomedLens',
  'ShowPassingFlash',
  'ImpactFrameFX',
  'ShutterMotionBlur',
  'EditorialCallout',
  'LowerThird',
  'CitationBadge',
  'SourceWatermark',
  'SubtitleTrack',
  'SvgIcon',
  'PhysicsWorld2D',
  'SimWorld',
]);

const WAVE2_WAVE3_ATOMIC_TYPES = new Set([
  'LinearTransformGrid',
  'ComplexPlane',
  'MatrixNode',
  'Viewport3D',
  'NumberLine',
  'UnitInterval',
  'MathGraph',
  'DiGraph',
  'SampleSpace',
  'Angle',
  'RightAngle',
  'ArcBetweenPoints',
  'Sector',
  'Annulus',
  'RegularPolygon',
  'StarPolygon',
  'DashedLine',
  'BraceBetweenPoints',
  'FourierEpicycles',
  'Molecule2D',
  'VectorField2D',
  'WaveOptics',
  'Iso3D',
  'DataSeries',
  'GeoMap2D',
  'SystemArchitecture',
  'StickCharacterRig',
  'CodeBlock',
  'TransformMatchingMath',
  'MorphShape',
  'ZoomedLens',
  'ShowPassingFlash',
  'ImpactFrameFX',
  'ShutterMotionBlur',
  'EditorialCallout',
  'LowerThird',
  'CitationBadge',
  'SourceWatermark',
  'SubtitleTrack',
  'SvgIcon',
  'PhysicsWorld2D',
  'SimWorld',
]);

const INTRINSIC_SIZED_ATOMIC_TYPES = new Set([
  'SvgIcon',
  'LowerThird',
  'CitationBadge',
  'SourceWatermark',
  'SubtitleTrack',
  'MatrixNode',
  'NumberLine',
  'UnitInterval',
  'Angle',
  'RightAngle',
  'ArcBetweenPoints',
  'Sector',
  'Annulus',
  'RegularPolygon',
  'StarPolygon',
  'DashedLine',
  'BraceBetweenPoints',
  'FourierEpicycles',
]);

const WAVE8_OFFCENTER_BOUNDS_TYPES = new Set([
  'LinearTransformGrid',
  'ComplexPlane',
  'MatrixNode',
  'Viewport3D',
  'NumberLine',
  'UnitInterval',
  'MathGraph',
  'DiGraph',
  'SampleSpace',
  'Angle',
  'RightAngle',
  'ArcBetweenPoints',
  'Sector',
  'Annulus',
  'RegularPolygon',
  'StarPolygon',
  'DashedLine',
  'BraceBetweenPoints',
  'FourierEpicycles',
]);

/**
 * Convert a validated Excalidraw v2 JSON document/string into a Fremion SceneBlueprint.
 */
export function excalidrawToSceneSpec(excalidrawJson, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const doc = normalizeExcalidrawDocument(excalidrawJson);

  const stageWidth = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : LAYOUT.width;
  const stageHeight = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : LAYOUT.height;
  const fps = Number.isFinite(opts.fps) && opts.fps > 0 ? opts.fps : LAYOUT.fps;

  const elementById = new Map();
  const frameById = new Map();
  for (const el of doc.elements) {
    elementById.set(el.id, el);
    if (el.type === 'frame') {
      frameById.set(el.id, el);
    }
  }

  const frames = [];
  const nodes = [];
  let maxTimeSec = 0;

  for (const el of doc.elements) {
    const cw = el.customData?.fremion ?? {};
    const nodeId = nfc(cw.nodeId ?? el.id);
    const opacity = roundPx(clamp(num(el.opacity, 100) / 100, 0, 1), 6);
    const rotation = roundPx(num(el.angle, 0), 6);

    const enclosingFrame = el.frameId ? frameById.get(el.frameId) : null;
    const shotOriginX = enclosingFrame
      ? enclosingFrame.x + (enclosingFrame.width ?? stageWidth) * 0.5
      : stageWidth * 0.5;
    const shotOriginY = enclosingFrame
      ? enclosingFrame.y + (enclosingFrame.height ?? stageHeight) * 0.5
      : stageHeight * 0.5;

    const exBox = {
      id: el.id,
      type: el.type,
      x: el.x,
      y: el.y,
      width: el.width ?? 0,
      height: el.height ?? 0,
      ...(el.angle ? { angle: el.angle } : {}),
      ...(el.frameId ? { frameId: el.frameId } : {}),
      ...(el.containerId ? { containerId: el.containerId } : {}),
      ...(el.boundElements ? { boundElements: el.boundElements } : {}),
      ...(el.roundness !== undefined ? { roundness: el.roundness } : {}),
      ...(el.startBinding ? { startBinding: el.startBinding } : {}),
      ...(el.endBinding ? { endBinding: el.endBinding } : {}),
      ...(el.fontFamily !== undefined ? { fontFamily: el.fontFamily } : {}),
      ...(el.fileId ? { fileId: el.fileId } : {}),
      ...(el.points ? { points: el.points } : {}),
      ...(el.name ? { name: el.name } : {}),
    };

    if (cw.enterAt !== undefined || cw.duration !== undefined) {
      const endAt = num(cw.enterAt, 0) + num(cw.duration, 0.65);
      if (endAt > maxTimeSec) maxTimeSec = endAt;
    }
    if (cw.exitAt !== undefined) {
      const exitEnd = num(cw.exitAt, 0) + num(cw.exitDuration, 0.35);
      if (exitEnd > maxTimeSec) maxTimeSec = exitEnd;
    }

    if (el.type === 'frame') {
      const fw = el.width ?? stageWidth;
      const fh = el.height ?? stageHeight;
      const cx = roundPx(el.x + fw * 0.5 - stageWidth * 0.5);
      const cy = roundPx(el.y + fh * 0.5 - stageHeight * 0.5);
      const isWorldFrame = cw.worldFrame === true;
      const spatialZone = cw.spatialZone != null
        ? nfc(cw.spatialZone)
        : (isWorldFrame ? nfc(nodeId) : null);
      const frameEntry = {
        id: el.id,
        nodeId,
        name: nfc(el.name ?? el.id),
        x: el.x,
        y: el.y,
        width: fw,
        height: fh,
        shotOriginX: el.x + fw * 0.5,
        shotOriginY: el.y + fh * 0.5,
      };
      frames.push(frameEntry);
      const groupMeta = {};
      if (spatialZone != null) groupMeta.spatialZone = spatialZone;
      if (cw.allowOffscreen !== undefined) groupMeta.allowOffscreen = Boolean(cw.allowOffscreen);
      nodes.push({
        id: nodeId,
        nodeId,
        excalidrawId: el.id,
        nodeType: 'Group',
        x: isWorldFrame ? cx : 0,
        y: isWorldFrame ? cy : 0,
        width: fw,
        height: fh,
        rotation: 0,
        opacity,
        frameId: null,
        ...(Object.keys(groupMeta).length > 0 ? { meta: groupMeta } : {}),
        props: {
          name: frameEntry.name,
          stageOffsetX: cx,
          stageOffsetY: cy,
          ...(rotation !== 0 ? { frameRotation: rotation } : {}),
        },
        fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'Group', nodeId } : null,
        excalidraw: exBox,
      });
      continue;
    }

    // Standard box center
    let cx = roundPx(el.x + (el.width ?? 0) * 0.5 - shotOriginX);
    let cy = roundPx(el.y + (el.height ?? 0) * 0.5 - shotOriginY);
    const w = num(el.width, 0);
    const h = num(el.height, 0);

    if (el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond') {
      if (WAVE2_WAVE3_ATOMIC_TYPES.has(cw.nodeType) || cw.nodeType === 'InkStroke') {
        const resolvedNodeType = cw.nodeType === 'SimWorld' ? 'PhysicsWorld2D' : cw.nodeType;
        const atomicProps = {
          ...(cw.simWorld && typeof cw.simWorld === 'object' ? deepNormalizeStrings(cw.simWorld) : {}),
          ...(cw.props && typeof cw.props === 'object' ? deepNormalizeStrings(cw.props) : {}),
        };
        if (resolvedNodeType === 'PhysicsWorld2D') {
          const lbc = cw.simWorld?.localBoundsCenter;
          if (lbc && Number.isFinite(Number(lbc.x)) && Number.isFinite(Number(lbc.y))) {
            const lx = Number(lbc.x);
            const ly = Number(lbc.y);
            const cosR = rotation !== 0 ? Math.cos(rotation) : 1;
            const sinR = rotation !== 0 ? Math.sin(rotation) : 0;
            cx = roundPx(cx - (lx * cosR - ly * sinR));
            cy = roundPx(cy - (lx * sinR + ly * cosR));
          }
          delete atomicProps.kind;
          delete atomicProps.localBoundsCenter;
          delete atomicProps.hasBounds;
          const explicitlyUnbounded = cw.simWorld?.hasBounds === false || atomicProps.bounds === null;
          if (!explicitlyUnbounded && !atomicProps.bounds && atomicProps.width === undefined && w > 0) atomicProps.width = w;
          if (!explicitlyUnbounded && !atomicProps.bounds && atomicProps.height === undefined && h > 0) atomicProps.height = h;
          if (atomicProps.bounds === null) delete atomicProps.bounds;
        } else {
          const lbc = atomicProps._localBoundsCenter;
          if (lbc && Number.isFinite(Number(lbc.x)) && Number.isFinite(Number(lbc.y))) {
            const lx = Number(lbc.x);
            const ly = Number(lbc.y);
            const cosR = rotation !== 0 ? Math.cos(rotation) : 1;
            const sinR = rotation !== 0 ? Math.sin(rotation) : 0;
            cx = roundPx(cx - (lx * cosR - ly * sinR));
            cy = roundPx(cy - (lx * sinR + ly * cosR));
          }
          delete atomicProps._localBoundsCenter;
          if (!INTRINSIC_SIZED_ATOMIC_TYPES.has(resolvedNodeType)) {
            if (atomicProps.width === undefined && w > 0) atomicProps.width = w;
            if (resolvedNodeType !== 'EditorialCallout' && atomicProps.height === undefined && h > 0) {
              atomicProps.height = h;
            }
          }
        }
        if (resolvedNodeType === 'SvgIcon' && atomicProps.size === undefined && w > 0) {
          const sw = num(atomicProps.strokeWidth, 2);
          atomicProps.size = Math.max(1, roundPx(Math.min(w, h > 0 ? h : w) - sw));
        }
        const defaultW = resolvedNodeType === 'SubtitleTrack' ? 0 : 400;
        const defaultH = resolvedNodeType === 'SubtitleTrack' ? 0 : 260;
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: resolvedNodeType,
          x: cx,
          y: cy,
          width: resolvedNodeType === 'SubtitleTrack' ? w : (w || num(atomicProps.size, num(atomicProps.width, defaultW))),
          height: resolvedNodeType === 'SubtitleTrack' ? h : (h || num(atomicProps.size, num(atomicProps.height, defaultH))),
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          props: atomicProps,
          fremion: { ...cw, nodeType: resolvedNodeType, nodeId, props: atomicProps },
          excalidraw: exBox,
        });
        continue;
      }

      const strokeColor = typeof el.strokeColor === 'string' ? el.strokeColor : PALETTE.ink;
      const fillColor = el.backgroundColor && el.backgroundColor !== 'transparent' ? el.backgroundColor : null;
      const isHighlight = strokeColor.toLowerCase() === PALETTE.accentAmber.toLowerCase()
        || cw.nodeType === 'HighlightBox';

      if (isHighlight) {
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'HighlightBox',
          x: cx,
          y: cy,
          width: w,
          height: h,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          props: {
            width: w,
            height: h,
            color: strokeColor,
            strokeWidth: num(el.strokeWidth, 1.5),
            fill: fillColor,
            fillOpacity: fillColor ? 0.12 : 0,
            radius: el.roundness ? 4 : 0,
            ...(cw.props ?? {}),
          },
          meta: { allowOverlap: true },
          fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'HighlightBox', nodeId } : { nodeType: 'HighlightBox', nodeId },
          excalidraw: exBox,
        });
      } else {
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'VectorPath',
          shape: el.type,
          x: cx,
          y: cy,
          width: w,
          height: h,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          props: {
            shape: el.type,
            width: w,
            height: h,
            rx: el.roundness ? 12 : 0,
            stroke: strokeColor,
            strokeWidth: num(el.strokeWidth, 2),
            fill: fillColor,
            fillOpacity: fillColor ? 1 : 0,
            ...(cw.props ?? {}),
          },
          fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'VectorPath', nodeId } : null,
          excalidraw: exBox,
        });
      }
      continue;
    }

    if (el.type === 'text') {
      const container = el.containerId ? elementById.get(el.containerId) : null;
      if (container && w === 0 && h === 0) {
        cx = roundPx(container.x + (container.width ?? 0) * 0.5 - shotOriginX);
        cy = roundPx(container.y + (container.height ?? 0) * 0.5 - shotOriginY);
      }

      const rawText = nfc(el.text ?? el.originalText ?? '');
      const mathInfo = parseMathText(rawText, cw);
      const color = typeof el.strokeColor === 'string' && el.strokeColor !== 'transparent'
        ? el.strokeColor
        : PALETTE.inkPure;

      if (mathInfo.isMath) {
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'MathExpr',
          x: cx,
          y: cy,
          width: w,
          height: h,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          containerId: el.containerId ?? null,
          latex: mathInfo.latex,
          props: {
            latex: mathInfo.latex,
            displayMode: mathInfo.displayMode,
            fontSize: num(el.fontSize, 36),
            color,
            throwOnError: false,
            ...(cw.props ?? {}),
          },
          fremion: Object.keys(cw).length > 0
            ? { ...cw, nodeType: 'MathExpr', nodeId, latex: mathInfo.latex }
            : { nodeType: 'MathExpr', nodeId, latex: mathInfo.latex },
          excalidraw: exBox,
        });
      } else {
        const fontFamily = el.fontFamily === 3 ? 'mono' : 'sans';
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'TextNode',
          x: cx,
          y: cy,
          width: w,
          height: h,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          containerId: el.containerId ?? null,
          text: mathInfo.text,
          props: {
            text: mathInfo.text,
            fontSize: num(el.fontSize, 36),
            fontFamily,
            color,
            align: nfc(el.textAlign ?? 'center'),
            verticalAlign: nfc(el.verticalAlign ?? 'middle'),
            ...(cw.props ?? {}),
          },
          fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'TextNode', nodeId } : null,
          excalidraw: exBox,
        });
      }
      continue;
    }

    if (el.type === 'line' || el.type === 'arrow') {
      const pts = Array.isArray(el.points) && el.points.length >= 2
        ? el.points
        : [[0, 0], [w || 100, h]];
      const span = computePointsSpan(pts);
      const midPx = (span.minX + span.maxX) * 0.5;
      const midPy = (span.minY + span.maxY) * 0.5;
      cx = roundPx(el.x + midPx - shotOriginX);
      cy = roundPx(el.y + midPy - shotOriginY);

      const localPoints = pts.map(([px, py]) => ({
        x: roundPx(px - midPx),
        y: roundPx(py - midPy),
      }));
      const strokeColor = typeof el.strokeColor === 'string' ? el.strokeColor : PALETTE.ink;
      const isArrow = el.type === 'arrow' || cw.nodeType === 'VectorArrow';

      if (isArrow) {
        const from = localPoints[0];
        const to = localPoints[localPoints.length - 1];
        const controlPoint = localPoints.length >= 3
          ? localPoints[Math.floor(localPoints.length / 2)]
          : null;
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'VectorArrow',
          x: cx,
          y: cy,
          width: span.width,
          height: span.height,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          startBinding: el.startBinding ?? null,
          endBinding: el.endBinding ?? null,
          props: {
            from,
            to,
            ...(controlPoint ? { controlPoint } : {}),
            color: strokeColor,
            strokeWidth: num(el.strokeWidth, 2),
            ...(cw.props ?? {}),
          },
          fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'VectorArrow', nodeId } : null,
          excalidraw: exBox,
        });
      } else {
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'VectorPath',
          shape: 'line',
          x: cx,
          y: cy,
          width: span.width,
          height: span.height,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          props: {
            shape: 'line',
            points: localPoints,
            stroke: strokeColor,
            strokeWidth: num(el.strokeWidth, 2),
            closed: false,
            ...(cw.props ?? {}),
          },
          fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'VectorPath', nodeId } : null,
          excalidraw: exBox,
        });
      }
      continue;
    }

    if (el.type === 'freedraw') {
      const rawPts = Array.isArray(el.points) && el.points.length >= 1
        ? el.points
        : [[0, 0], [w, h]];
      const pts = rawPts.length === 1 ? [rawPts[0], rawPts[0]] : rawPts;
      const span = computePointsSpan(pts);
      const midPx = (span.minX + span.maxX) * 0.5;
      const midPy = (span.minY + span.maxY) * 0.5;
      cx = roundPx(el.x + midPx - shotOriginX);
      cy = roundPx(el.y + midPy - shotOriginY);
      const localPoints = pts.map(([px, py]) => ({
        x: roundPx(px - midPx),
        y: roundPx(py - midPy),
      }));
      const strokeColor = typeof el.strokeColor === 'string' ? el.strokeColor : PALETTE.ink;

      if (cw.nodeType === 'InkStroke') {
        const rawPressures = Array.isArray(cw.props?.pressures) ? cw.props.pressures : null;
        const inkPoints = localPoints.map((pt, idx) => {
          const pr = rawPressures && rawPressures.length === localPoints.length ? rawPressures[idx] : null;
          return pr !== null && pr !== undefined && Number.isFinite(Number(pr))
            ? { x: pt.x, y: pt.y, pressure: clamp(Number(pr), 0, 1) }
            : { x: pt.x, y: pt.y };
        });
        const extraProps = cw.props ? deepNormalizeStrings(cw.props) : {};
        delete extraProps.pressures;
        const inkProps = {
          mode: extraProps.mode ?? 'ink',
          color: extraProps.color ?? strokeColor,
          size: extraProps.size ?? num(el.strokeWidth, 10),
          ...extraProps,
          points: inkPoints,
        };
        nodes.push({
          id: nodeId,
          nodeId,
          excalidrawId: el.id,
          nodeType: 'InkStroke',
          shape: 'freedraw',
          x: cx,
          y: cy,
          width: span.width,
          height: span.height,
          rotation,
          opacity,
          frameId: el.frameId ?? null,
          props: inkProps,
          fremion: { ...cw, nodeType: 'InkStroke', nodeId, props: inkProps },
          excalidraw: exBox,
        });
        continue;
      }

      const preservedSegs = normalizeFremionSegments(cw.props?.segments, span);
      const isPoly = !preservedSegs && isStraightCornerPolygon(localPoints);
      const segments = preservedSegs
        ?? (isPoly ? buildLinearPolygonSegments(localPoints) : catmullRomToCubicSegments(localPoints));
      const closed = preservedSegs
        ? Boolean(cw.props?.closed ?? (Array.isArray(cw.props?.closedSubpaths) && cw.props.closedSubpaths.every(Boolean)))
        : isPoly;
      const extraProps = cw.props ? { ...cw.props } : {};
      if (!preservedSegs) {
        delete extraProps.segments;
        delete extraProps.subpathBreaks;
        delete extraProps.closedSubpaths;
        delete extraProps.closed;
      }

      nodes.push({
        id: nodeId,
        nodeId,
        excalidrawId: el.id,
        nodeType: 'VectorPath',
        shape: 'freedraw',
        x: cx,
        y: cy,
        width: span.width,
        height: span.height,
        rotation,
        opacity,
        frameId: el.frameId ?? null,
        props: {
          shape: 'freedraw',
          ...extraProps,
          segments,
          points: localPoints,
          stroke: strokeColor,
          strokeWidth: num(el.strokeWidth, 2),
          closed,
          ...(isPoly && !preservedSegs ? { closedSubpaths: [true], subpathBreaks: [0] } : {}),
        },
        fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'VectorPath', nodeId } : null,
        excalidraw: exBox,
      });
      continue;
    }

    if (el.type === 'image') {
      const fileEntry = el.fileId ? doc.files?.[el.fileId] : null;
      const src = nfc(fileEntry?.dataURL ?? cw.src ?? '');
      nodes.push({
        id: nodeId,
        nodeId,
        excalidrawId: el.id,
        nodeType: 'ArchivalMedia',
        x: cx,
        y: cy,
        width: w || 640,
        height: h || 480,
        rotation,
        opacity,
        frameId: el.frameId ?? null,
        fileId: el.fileId ?? null,
        src,
        props: {
          src,
          width: w || 640,
          height: h || 480,
          grayscale: cw.props?.grayscale ?? true,
          vignette: cw.props?.vignette ?? true,
          ...(cw.props ?? {}),
        },
        fremion: Object.keys(cw).length > 0 ? { ...cw, nodeType: 'ArchivalMedia', nodeId } : { nodeType: 'ArchivalMedia', nodeId },
        excalidraw: exBox,
      });
    }
  }

  const frameZoneByExId = new Map();
  for (const n of nodes) {
    if (n.nodeType === 'Group' && n.excalidrawId) {
      const z = n.meta?.spatialZone ?? n.fremion?.spatialZone ?? (n.fremion?.worldFrame === true ? n.nodeId : null);
      if (z != null) frameZoneByExId.set(n.excalidrawId, nfc(z));
    }
  }
  for (const n of nodes) {
    if (n.nodeType === 'Group') continue;
    const cwMeta = n.fremion;
    const parentZone = n.frameId ? frameZoneByExId.get(n.frameId) : null;
    const z = cwMeta?.spatialZone != null ? nfc(cwMeta.spatialZone) : parentZone;
    if (
      z != null
      || cwMeta?.allowOffscreen !== undefined
      || cwMeta?.allowOverlap !== undefined
      || cwMeta?.allowStaticHold !== undefined
      || cwMeta?.isBackdrop !== undefined
    ) {
      n.meta = {
        ...(n.meta ?? {}),
        ...(z != null ? { spatialZone: z } : {}),
        ...(cwMeta?.allowOffscreen !== undefined ? { allowOffscreen: Boolean(cwMeta.allowOffscreen) } : {}),
        ...(cwMeta?.allowOverlap !== undefined ? { allowOverlap: Boolean(cwMeta.allowOverlap) } : {}),
        ...(cwMeta?.allowStaticHold !== undefined ? { allowStaticHold: Boolean(cwMeta.allowStaticHold) } : {}),
        ...(cwMeta?.isBackdrop !== undefined ? { isBackdrop: Boolean(cwMeta.isBackdrop) } : {}),
      };
    }
  }

  const brief = doc.appState?.fremionBrief ?? null;
  if (brief && Array.isArray(brief.beats)) {
    for (const b of brief.beats) {
      if (b && Number.isFinite(b.end) && b.end > maxTimeSec) {
        maxTimeSec = b.end;
      }
    }
  }
  if (brief && Number.isFinite(brief.durationSec) && brief.durationSec > maxTimeSec) {
    maxTimeSec = brief.durationSec;
  }

  const spatialWorld = doc.appState?.fremionSpatialWorld && typeof doc.appState.fremionSpatialWorld === 'object'
    ? deepNormalizeStrings(doc.appState.fremionSpatialWorld)
    : null;
  if (spatialWorld && Array.isArray(spatialWorld.waypoints)) {
    for (const wp of spatialWorld.waypoints) {
      if (!wp) continue;
      const wpEnd = num(wp.at, 0) + num(wp.flightDuration, 0) + num(wp.dwellDuration, 0);
      if (wpEnd > maxTimeSec) maxTimeSec = wpEnd;
    }
  }

  const durationSec = Math.max(1.0, maxTimeSec);
  const durationInFrames = Math.max(1, Math.round(durationSec * fps));
  const id = nfc(opts.id ?? brief?.id ?? 'excalidraw_scene');

  return {
    id,
    width: stageWidth,
    height: stageHeight,
    fps,
    durationInFrames,
    durationSec,
    backgroundColor: doc.appState?.viewBackgroundColor ?? PALETTE.bg,
    frames,
    nodes,
    files: doc.files,
    ...(brief ? { brief } : {}),
    ...(spatialWorld ? { spatialWorld } : {}),
  };
}

function getNodeClassName(node) {
  return node?.constructor?.name || node?.type || 'Node';
}

function buildTimelineTweenMap(timeline) {
  const tweenMap = new Map();
  if (!timeline) return tweenMap;

  if (Array.isArray(timeline.tweens)) {
    for (const tw of timeline.tweens) {
      if (!tw || !tw.target) continue;
      if (!tweenMap.has(tw.target)) {
        tweenMap.set(tw.target, {
          enterAt: tw.start,
          duration: tw.duration,
          ease: tw.easeName && tw.easeName !== 'custom' ? tw.easeName : 'power3.inOut',
        });
      }
    }
  }

  if (Array.isArray(timeline.sfxEvents)) {
    for (const [target, info] of tweenMap.entries()) {
      const tid = target?.id;
      const match = timeline.sfxEvents.find(
        (ev) =>
          (tid && ev.label === tid) ||
          (Math.abs((ev.time ?? -999) - info.enterAt) < 1e-4 && (!ev.label || ev.label === tid))
      );
      if (match) {
        info.sfx = match.preset && match.preset !== 'sample' ? match.preset : (match.id ?? match.sampleId);
      }
    }
  }

  return tweenMap;
}

function resolveMimeFromDataUrl(dataUrl) {
  const match = /^data:([^;,]+)/i.exec(String(dataUrl ?? ''));
  return match ? match[1].toLowerCase() : 'image/png';
}

function decomposeWorldMatrix(m, node) {
  const nz = (v) => (v === 0 ? 0 : v);
  const a = nz(m[0]);
  const b = nz(m[1]);
  const c = nz(m[2]);
  const d = nz(m[3]);
  const tx = nz(m[4]);
  const ty = nz(m[5]);
  const sx = Math.hypot(a, b);
  const sy = Math.hypot(c, d);
  const det = a * d - b * c;

  let signX = 1;
  let signY = 1;
  for (let curr = node; curr; curr = curr.parent) {
    if (num(curr.scaleX, 1) < 0) signX *= -1;
    if (num(curr.scaleY, 1) < 0) signY *= -1;
  }

  let rotation;
  if (sx > 1e-12) {
    if (det < 0) {
      const flipX = signX < 0 && signY > 0;
      rotation = flipX ? Math.atan2(nz(-b), nz(-a)) : Math.atan2(b, a);
    } else {
      rotation = Math.atan2(b, a);
    }
  } else if (sy > 1e-12) {
    rotation = signY < 0 ? Math.atan2(c, nz(-d)) : Math.atan2(nz(-c), d);
  } else {
    let totalRot = 0;
    for (let curr = node; curr; curr = curr.parent) {
      totalRot += num(curr.rotation, 0);
    }
    rotation = totalRot;
  }

  return { sx, sy, rotation: nz(rotation), tx, ty };
}

function getNodeWorldMatrix(node) {
  if (typeof node.getWorldMatrix === 'function') {
    return node.getWorldMatrix();
  }
  const r = num(node.rotation, 0);
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const lsx = num(node.scaleX, 1);
  const lsy = num(node.scaleY, 1);
  return [lsx * cos, lsx * sin, -lsy * sin, lsy * cos, num(node.x, 0), num(node.y, 0)];
}

function centerExMetaPoints(exPoints, minLen = 1) {
  if (!Array.isArray(exPoints) || exPoints.length < minLen) return null;
  const srcPts = exPoints.length === 1 ? [exPoints[0], exPoints[0]] : exPoints;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of srcPts) {
    const px = num(pt?.[0], 0);
    const py = num(pt?.[1], 0);
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  return srcPts.map((pt) => ({
    x: num(pt?.[0], 0) - midX,
    y: num(pt?.[1], 0) - midY,
  }));
}

function transformLocalPointsToExcalidraw(rawLocalPts, worldMat, angle, tx, ty, stageWidth, stageHeight, frameOffset) {
  const a = num(worldMat[0], 1);
  const b = num(worldMat[1], 0);
  const c = num(worldMat[2], 0);
  const d = num(worldMat[3], 1);
  const theta = roundPx(angle, 6);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  const unrotated = [];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;

  for (const pt of rawLocalPts) {
    const lx = num(pt?.x, 0);
    const ly = num(pt?.y, 0);
    const dwx = a * lx + c * ly;
    const dwy = b * lx + d * ly;
    const u = dwx * cos + dwy * sin;
    const v = -dwx * sin + dwy * cos;
    unrotated.push([u, v]);
    if (u < minU) minU = u;
    if (v < minV) minV = v;
    if (u > maxU) maxU = u;
    if (v > maxV) maxV = v;
  }

  const wEl = Math.max(0, maxU - minU);
  const hEl = Math.max(0, maxV - minV);
  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;

  const points = unrotated.map(([u, v]) => [
    roundPx(u - minU),
    roundPx(v - minV),
  ]);

  const cWorldX = tx + (midU * cos - midV * sin);
  const cWorldY = ty + (midU * sin + midV * cos);
  const dx = frameOffset?.dx ?? 0;
  const dy = frameOffset?.dy ?? 0;

  return {
    points,
    midU,
    midV,
    box: {
      x: roundPx(cWorldX + stageWidth * 0.5 + dx - wEl * 0.5),
      y: roundPx(cWorldY + stageHeight * 0.5 + dy - hEl * 0.5),
      width: roundPx(wEl),
      height: roundPx(hEl),
      angle: theta,
    },
  };
}

function transformLocalSegmentsToExcalidraw(segments, worldMat, angle, midU, midV) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const a = num(worldMat[0], 1);
  const b = num(worldMat[1], 0);
  const c = num(worldMat[2], 0);
  const d = num(worldMat[3], 1);
  const theta = roundPx(angle, 6);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  const mapPt = (pt) => {
    const lx = num(pt?.x, 0);
    const ly = num(pt?.y, 0);
    const dwx = a * lx + c * ly;
    const dwy = b * lx + d * ly;
    const u = dwx * cos + dwy * sin;
    const v = -dwx * sin + dwy * cos;
    return {
      x: roundPx(u - midU),
      y: roundPx(v - midV),
    };
  };

  const out = [];
  for (const seg of segments) {
    if (!Array.isArray(seg) || seg.length < 4) continue;
    out.push([mapPt(seg[0]), mapPt(seg[1]), mapPt(seg[2]), mapPt(seg[3])]);
  }
  return out;
}

function computeNodeCanvasBox(node, stageWidth, stageHeight, frameOffset) {
  const exMeta = node.meta?.excalidraw;
  const worldMat = getNodeWorldMatrix(node);

  const { sx, sy, rotation, tx, ty } = decomposeWorldMatrix(worldMat, node);
  const lb = typeof node.getLocalBounds === 'function'
    ? node.getLocalBounds()
    : { x: 0, y: 0, width: num(node.width, 0), height: num(node.height, 0) };

  let boxW;
  let boxH;
  let cx;
  let cy;

  const className = getNodeClassName(node);
  const useExBoxDims = exMeta
    && Number.isFinite(exMeta.width)
    && Number.isFinite(exMeta.height)
    && (className === 'TextNode' || className === 'MathExpr' || className === 'VectorArrow' || exMeta.type === 'freedraw' || exMeta.type === 'line');

  if (useExBoxDims) {
    boxW = exMeta.width * sx;
    boxH = exMeta.height * sy;
    cx = tx;
    cy = ty;
  } else if (Number.isFinite(node.width) && Number.isFinite(node.height) && (className === 'HighlightBox' || className === 'ArchivalMedia')) {
    boxW = node.width * sx;
    boxH = node.height * sy;
    cx = tx;
    cy = ty;
  } else {
    boxW = Math.max(0, num(lb.width, 0) * sx);
    boxH = Math.max(0, num(lb.height, 0) * sy);
    const lcX = num(lb.x, 0) + num(lb.width, 0) * 0.5;
    const lcY = num(lb.y, 0) + num(lb.height, 0) * 0.5;
    cx = worldMat[0] * lcX + worldMat[2] * lcY + worldMat[4];
    cy = worldMat[1] * lcX + worldMat[3] * lcY + worldMat[5];
  }

  const dx = frameOffset?.dx ?? 0;
  const dy = frameOffset?.dy ?? 0;
  const x = roundPx(cx + stageWidth * 0.5 + dx - boxW * 0.5);
  const y = roundPx(cy + stageHeight * 0.5 + dy - boxH * 0.5);

  return {
    x,
    y,
    width: roundPx(boxW),
    height: roundPx(boxH),
    angle: roundPx(rotation, 6),
  };
}

/**
 * Serialize a Fremion Stage + Timeline at a given frame into canonical Excalidraw v2 JSON.
 */
export function sceneToExcalidraw(stage, timeline = null, options = {}) {
  if (!stage || typeof stage !== 'object' || !stage.root) {
    throw new TypeError('sceneToExcalidraw requires a valid Stage instance');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const frame = opts.frame ?? 0;
  if (typeof frame !== 'number' || !Number.isFinite(frame)) {
    throw new TypeError(`sceneToExcalidraw options.frame must be a finite number, got ${frame}`);
  }
  const includeMeta = opts.includeMeta !== false;
  const includeHud = Boolean(opts.includeHud);

  if (timeline && typeof timeline.evaluateFrame === 'function') {
    timeline.evaluateFrame(Math.round(frame));
  }

  const stageWidth = num(stage.width, LAYOUT.width);
  const stageHeight = num(stage.height, LAYOUT.height);
  const tweenMap = buildTimelineTweenMap(timeline);

  const elements = [];
  const files = {};
  const seenIds = new Set();

  const allocId = (preferred) => {
    const base = nfc(preferred || 'el');
    if (!seenIds.has(base)) {
      seenIds.add(base);
      return base;
    }
    let idx = 2;
    while (seenIds.has(`${base}_${idx}`)) idx++;
    const next = `${base}_${idx}`;
    seenIds.add(next);
    return next;
  };

  const convertNode = (node, frameOffset = null, isHud = false) => {
    if (!node) return;
    const className = getNodeClassName(node);
    const exMeta = node.meta?.excalidraw;
    const cwMeta = node.meta?.fremion;
    const twInfo = tweenMap.get(node);

    // Transparent reactive container: flatten current evaluated children without emitting a phantom rectangle
    if (className === 'AlwaysRedraw') {
      if (typeof node.ensureBuilt === 'function') {
        node.ensureBuilt();
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          convertNode(child, frameOffset, isHud);
        }
      }
      return;
    }

    // Handle frame Groups vs plain container Groups
    if (className === 'Group') {
      const isWorldFrame = cwMeta?.worldFrame === true;
      if (exMeta?.type === 'frame' || isWorldFrame) {
        const fw = num(exMeta?.width, stageWidth);
        const fh = num(exMeta?.height, stageHeight);
        const fx = isWorldFrame
          ? num(node.x, 0) + stageWidth * 0.5 - fw * 0.5
          : num(exMeta?.x, 0);
        const fy = isWorldFrame
          ? num(node.y, 0) + stageHeight * 0.5 - fh * 0.5
          : num(exMeta?.y, 0);
        const exId = allocId(exMeta?.id ?? node.id);
        const frameMat = getNodeWorldMatrix(node);
        const { rotation: frameWorldRot } = decomposeWorldMatrix(frameMat, node);
        const frameAngle = Math.abs(frameWorldRot) > 1e-9
          ? roundPx(frameWorldRot, 6)
          : roundPx(num(exMeta?.angle, 0), 6);
        const frameEl = {
          id: exId,
          type: 'frame',
          x: roundPx(fx),
          y: roundPx(fy),
          width: roundPx(fw),
          height: roundPx(fh),
          angle: frameAngle,
          strokeColor: PALETTE.inkFaint,
          backgroundColor: 'transparent',
          opacity: Math.round(clamp(num(node.opacity, 1), 0, 1) * 100),
          name: nfc(exMeta?.name ?? node.id),
          seed: deriveSeed(1337, exId) & 0x7fffffff,
          version: 1,
          isDeleted: false,
        };
        if (includeMeta) {
          frameEl.customData = {
            fremion: normalizeFremionMeta({
              ...(cwMeta ?? {}),
              ...(node.meta?.spatialZone != null && cwMeta?.spatialZone == null ? { spatialZone: node.meta.spatialZone } : {}),
              ...(node.meta?.allowOffscreen !== undefined && cwMeta?.allowOffscreen === undefined ? { allowOffscreen: Boolean(node.meta.allowOffscreen) } : {}),
              nodeType: 'Group',
              nodeId: nfc(cwMeta?.nodeId ?? node.id),
              ...(twInfo ? { enterAt: twInfo.enterAt, duration: twInfo.duration, ease: twInfo.ease } : {}),
            }),
          };
        }
        elements.push(frameEl);

        const nextOffset = isWorldFrame
          ? { frameId: exId, dx: 0, dy: 0 }
          : {
              frameId: exId,
              dx: (fx + fw * 0.5) - stageWidth * 0.5,
              dy: (fy + fh * 0.5) - stageHeight * 0.5,
            };
        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            convertNode(child, nextOffset);
          }
        }
        return;
      }

      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          convertNode(child, frameOffset);
        }
      }
      return;
    }

    const exId = allocId(exMeta?.id ?? node.id);
    const nodeId = nfc(cwMeta?.nodeId ?? node.id);
    let box;
    let restoredSubtitleState = null;
    if (className === 'SubtitleTrack' && typeof node.getLocalBounds === 'function') {
      const prevEvalTime = Number.isFinite(node._lastEvalTime)
        ? node._lastEvalTime
        : (Math.round(frame) / Math.max(1, num(timeline?.fps, LAYOUT.fps)));
      const curBounds = node.getLocalBounds(prevEvalTime);
      if (
        (curBounds.width <= 0 || curBounds.height <= 0)
        && opts.previewActiveSubtitle !== false
        && Array.isArray(node.cues)
        && node.cues.length > 0
      ) {
        const firstCue = node.cues[0];
        const previewT = Math.min(firstCue.end - 1e-4, firstCue.start + Math.min(0.05, (firstCue.end - firstCue.start) * 0.25));
        node.onTimelineEvaluate?.(previewT);
        restoredSubtitleState = prevEvalTime;
      }
      box = computeNodeCanvasBox(node, stageWidth, stageHeight, frameOffset);
    } else {
      box = computeNodeCanvasBox(node, stageWidth, stageHeight, frameOffset);
    }
    const opacity = Math.round(clamp(num(node.opacity, 1), 0, 1) * 100);
    const seed = deriveSeed(1337, exId) & 0x7fffffff;

    const baseEl = {
      id: exId,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      angle: box.angle,
      opacity,
      seed,
      version: 1,
      isDeleted: false,
      boundElements: Array.isArray(exMeta?.boundElements) ? exMeta.boundElements.map((b) => ({ ...b })) : null,
      ...(frameOffset?.frameId || exMeta?.frameId ? { frameId: frameOffset?.frameId ?? exMeta.frameId } : {}),
    };

    const cwOut = {
      ...(cwMeta ?? {}),
      nodeType: className,
      nodeId,
    };
    if (isHud && cwOut.isHud === undefined) cwOut.isHud = true;
    if (node.meta?.spatialZone != null && cwOut.spatialZone == null) cwOut.spatialZone = nfc(node.meta.spatialZone);
    if (node.meta?.allowOffscreen !== undefined && cwOut.allowOffscreen === undefined) cwOut.allowOffscreen = Boolean(node.meta.allowOffscreen);
    if (node.meta?.allowStaticHold !== undefined && cwOut.allowStaticHold === undefined) cwOut.allowStaticHold = Boolean(node.meta.allowStaticHold);
    if (node.meta?.isBackdrop !== undefined && cwOut.isBackdrop === undefined) cwOut.isBackdrop = Boolean(node.meta.isBackdrop);
    if (twInfo) {
      if (cwOut.enterAt === undefined) cwOut.enterAt = roundPx(twInfo.enterAt, 6);
      if (cwOut.duration === undefined) cwOut.duration = roundPx(twInfo.duration, 6);
      if (!cwOut.ease) cwOut.ease = twInfo.ease;
      if (!cwOut.sfx && twInfo.sfx) cwOut.sfx = twInfo.sfx;
    }

    let builtEl = null;

    if (className === 'MathExpr') {
      const latex = nfc(node.latex ?? cwMeta?.latex ?? '');
      const displayMode = node.displayMode !== undefined ? Boolean(node.displayMode) : true;
      const text = displayMode ? `$$${latex}$$` : `$${latex}$`;
      builtEl = {
        ...baseEl,
        type: 'text',
        strokeColor: nfc(node.color ?? PALETTE.inkPure),
        backgroundColor: 'transparent',
        text,
        originalText: text,
        fontSize: num(node.fontSize, 36),
        fontFamily: 3,
        textAlign: 'center',
        verticalAlign: 'middle',
        containerId: exMeta?.containerId ?? null,
      };
      cwOut.latex = latex;
      cwOut.props = { displayMode, ...(cwOut.props ?? {}) };
    } else if (className === 'TextNode') {
      const rawText = nfc(node.text ?? '');
      const text = rawText.length > 0
        ? rawText
        : (Array.isArray(node.spans)
          ? nfc(node.spans.map((s) => (typeof s === 'string' ? s : (s?.text ?? ''))).join(''))
          : '');
      builtEl = {
        ...baseEl,
        type: 'text',
        strokeColor: nfc(node.color ?? PALETTE.inkPure),
        backgroundColor: 'transparent',
        text,
        originalText: text,
        fontSize: num(node.fontSize, 36),
        fontFamily: exMeta?.fontFamily ?? (String(node.fontFamily ?? '').includes('Mono') ? 3 : 1),
        textAlign: nfc(node.align ?? 'center'),
        verticalAlign: nfc(node.verticalAlign ?? 'middle'),
        containerId: exMeta?.containerId ?? null,
      };
      if (node.richText || Array.isArray(node.spans)) {
        cwOut.props = {
          ...(cwOut.props ?? {}),
          ...(node.richText ? { richText: true } : {}),
          ...(Array.isArray(node.spans) ? { spans: deepNormalizeStrings(node.spans) } : {}),
        };
      }
    } else if (className === 'HighlightBox') {
      builtEl = {
        ...baseEl,
        type: exMeta?.type ?? 'rectangle',
        strokeColor: nfc(node.color ?? PALETTE.accentAmber),
        backgroundColor: node.fill ? nfc(node.fill) : 'transparent',
        fillStyle: 'solid',
        strokeWidth: num(node.strokeWidth, 1.5),
        strokeStyle: 'solid',
        roughness: 0,
        roundness: exMeta?.roundness !== undefined ? exMeta.roundness : (num(node.radius, 0) > 0 ? { type: 3 } : null),
      };
    } else if (className === 'VectorArrow') {
      let rawLocalPts = centerExMetaPoints(exMeta?.points, 2);
      if (!rawLocalPts) {
        const p0 = { x: num(node.from?.x, -60), y: num(node.from?.y, 0) };
        const p1 = { x: num(node.to?.x, 60), y: num(node.to?.y, 0) };
        let q = null;
        if (node.controlPoint && Number.isFinite(Number(node.controlPoint.x)) && Number.isFinite(Number(node.controlPoint.y))) {
          q = { x: num(node.controlPoint.x, 0), y: num(node.controlPoint.y, 0) };
        } else if (Math.abs(num(node.curvature, 0)) > 1e-6) {
          const adx = p1.x - p0.x;
          const ady = p1.y - p0.y;
          const alen = Math.hypot(adx, ady);
          if (alen > 1e-6) {
            const nx = -ady / alen;
            const ny = adx / alen;
            const curv = num(node.curvature, 0);
            q = {
              x: (p0.x + p1.x) * 0.5 + 2 * curv * nx,
              y: (p0.y + p1.y) * 0.5 + 2 * curv * ny,
            };
          }
        }
        rawLocalPts = q ? [p0, q, p1] : [p0, p1];
      }
      const worldMat = getNodeWorldMatrix(node);
      const { rotation, tx, ty } = decomposeWorldMatrix(worldMat, node);
      const transformed = transformLocalPointsToExcalidraw(
        rawLocalPts,
        worldMat,
        rotation,
        tx,
        ty,
        stageWidth,
        stageHeight,
        frameOffset,
      );
      builtEl = {
        ...baseEl,
        ...transformed.box,
        type: 'arrow',
        points: transformed.points,
        strokeColor: nfc(node.color ?? PALETTE.ink),
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: num(node.strokeWidth, 2),
        strokeStyle: 'solid',
        roughness: 0,
        startBinding: exMeta?.startBinding ? { ...exMeta.startBinding } : null,
        endBinding: exMeta?.endBinding ? { ...exMeta.endBinding } : null,
      };
    } else if (className === 'VectorPath') {
      const shapeType = exMeta?.type ?? 'freedraw';
      if (shapeType === 'freedraw' || shapeType === 'line') {
        let rawLocalPts = centerExMetaPoints(exMeta?.points, 1);
        if (!rawLocalPts) {
          const segPts = segmentsToLocalPoints(node.segments);
          rawLocalPts = segPts.length === 1 ? [segPts[0], segPts[0]] : segPts;
        }
        if (rawLocalPts.length >= 2) {
          const worldMat = getNodeWorldMatrix(node);
          const { rotation, tx, ty } = decomposeWorldMatrix(worldMat, node);
          const transformed = transformLocalPointsToExcalidraw(
            rawLocalPts,
            worldMat,
            rotation,
            tx,
            ty,
            stageWidth,
            stageHeight,
            frameOffset,
          );
          if (shapeType === 'freedraw' && Array.isArray(node.segments) && node.segments.length > 0) {
            const transformedSegs = transformLocalSegmentsToExcalidraw(
              node.segments,
              worldMat,
              rotation,
              transformed.midU,
              transformed.midV,
            );
            if (transformedSegs.length > 0) {
              cwOut.props = {
                ...(cwOut.props ?? {}),
                segments: transformedSegs,
                subpathBreaks: Array.isArray(node.subpathBreaks) ? [...node.subpathBreaks] : [0],
                closedSubpaths: Array.isArray(node.closedSubpaths) ? [...node.closedSubpaths] : [Boolean(node.closed)],
                closed: Boolean(node.closed),
              };
              if (node.fill) {
                cwOut.props.fill = nfc(node.fill);
                cwOut.props.fillOpacity = roundPx(num(node.fillOpacity, 1), 4);
              }
            }
          }
          builtEl = {
            ...baseEl,
            ...transformed.box,
            type: shapeType,
            points: transformed.points,
            strokeColor: nfc(node.stroke ?? PALETTE.ink),
            backgroundColor: shapeType === 'freedraw' && node.fill && num(node.fillOpacity, 1) > 0 ? nfc(node.fill) : 'transparent',
            fillStyle: 'solid',
            strokeWidth: num(node.strokeWidth, 2),
            strokeStyle: 'solid',
            roughness: 0,
          };
        } else {
          builtEl = {
            ...baseEl,
            type: shapeType,
            points: [[0, 0], [box.width, box.height]],
            strokeColor: nfc(node.stroke ?? PALETTE.ink),
            backgroundColor: 'transparent',
            fillStyle: 'solid',
            strokeWidth: num(node.strokeWidth, 2),
            strokeStyle: 'solid',
            roughness: 0,
          };
        }
      } else {
        builtEl = {
          ...baseEl,
          type: shapeType,
          strokeColor: nfc(node.stroke ?? PALETTE.ink),
          backgroundColor: node.fill && num(node.fillOpacity, 1) > 0 ? nfc(node.fill) : 'transparent',
          fillStyle: 'solid',
          strokeWidth: num(node.strokeWidth, 2),
          strokeStyle: 'solid',
          roughness: 0,
          roundness: exMeta?.roundness !== undefined ? exMeta.roundness : null,
        };
      }
    } else if (className === 'InkStroke') {
      const rawLocalPts = Array.isArray(node.points) ? node.points : [];
      const inkMetaProps = {
        ...(cwMeta?.props && typeof cwMeta.props === 'object' ? deepNormalizeStrings(cwMeta.props) : {}),
        mode: node.mode ?? 'ink',
        color: nfc(node.color ?? PALETTE.inkPure),
        ...(node.strokeColor ? { strokeColor: nfc(node.strokeColor) } : {}),
        strokeWidth: num(node.strokeWidth, 0),
        fillOpacity: roundPx(num(node.fillOpacity, 1), 4),
        size: num(node.size, 10),
        thinning: num(node.thinning, 0.55),
        smoothing: num(node.smoothing, 0.5),
        streamline: num(node.streamline, 0.5),
        taperStart: node.taperStart,
        taperEnd: node.taperEnd,
        capStart: Boolean(node.capStart),
        capEnd: Boolean(node.capEnd),
        wobble: num(node.wobble, 0),
        wobbleFreq: num(node.wobbleFreq, 0.08),
        seed: num(node.seed, 1337),
        drawProgress: num(node.drawProgress, 1),
      };
      if (rawLocalPts.some((p) => p && p.pressure !== undefined)) {
        inkMetaProps.pressures = rawLocalPts.map((p) => (p?.pressure !== undefined ? roundPx(num(p.pressure, 0.5), 4) : null));
      }
      cwOut.props = inkMetaProps;

      if (rawLocalPts.length >= 2) {
        const worldMat = getNodeWorldMatrix(node);
        const { rotation, tx, ty } = decomposeWorldMatrix(worldMat, node);
        const transformed = transformLocalPointsToExcalidraw(
          rawLocalPts,
          worldMat,
          rotation,
          tx,
          ty,
          stageWidth,
          stageHeight,
          frameOffset,
        );
        builtEl = {
          ...baseEl,
          ...transformed.box,
          type: 'freedraw',
          points: transformed.points,
          strokeColor: nfc(node.color ?? PALETTE.inkPure),
          backgroundColor: 'transparent',
          fillStyle: 'solid',
          strokeWidth: num(node.size, 10),
          strokeStyle: 'solid',
          roughness: 0,
        };
      } else {
        builtEl = {
          ...baseEl,
          type: 'freedraw',
          points: [[0, 0], [box.width, box.height]],
          strokeColor: nfc(node.color ?? PALETTE.inkPure),
          backgroundColor: 'transparent',
          fillStyle: 'solid',
          strokeWidth: num(node.size, 10),
          strokeStyle: 'solid',
          roughness: 0,
        };
      }
    } else if (className === 'ArchivalMedia') {
      const fileId = nfc(exMeta?.fileId ?? `file_${exId}`);
      const src = nfc(node.src ?? '');
      if (src.startsWith('data:')) {
        files[fileId] = {
          id: fileId,
          mimeType: resolveMimeFromDataUrl(src),
          dataURL: src,
        };
      } else if (src) {
        cwOut.src = src;
      }
      builtEl = {
        ...baseEl,
        type: 'image',
        fileId,
        strokeColor: 'transparent',
        backgroundColor: 'transparent',
      };
    } else if (WAVE2_WAVE3_ATOMIC_TYPES.has(className)) {
      let atomicProps = cwMeta?.props && typeof cwMeta.props === 'object'
        ? deepNormalizeStrings(cwMeta.props)
        : {};
      if (className === 'Iso3D') {
        const ts = node.torqueSpec;
        atomicProps = {
          shape: node.shape ?? 'cube',
          ...(node.conicPreset ? { conicPreset: node.conicPreset } : {}),
          width: num(node.width, 180),
          height: num(node.height, 240),
          depth: num(node.depth, 180),
          showSlice: Boolean(node.showSlice),
          stroke: nfc(node.stroke ?? PALETTE.inkPure),
          sliceColor: nfc(node.sliceColor ?? PALETTE.accentSlate),
          sliceY: num(node.sliceY, 0),
          sliceTilt: num(node.sliceTilt, 0),
          ...(ts
            ? {
                torqueSpec: {
                  r: [ts.r.x, ts.r.y, ts.r.z],
                  F: [ts.F.x, ts.F.y, ts.F.z],
                  ...(ts.L ? { L: [ts.L.x, ts.L.y, ts.L.z] } : {}),
                  rColor: nfc(ts.rColor),
                  fColor: nfc(ts.fColor),
                  torqueColor: nfc(ts.torqueColor),
                  lColor: nfc(ts.lColor),
                  showSpinArc: Boolean(ts.showSpinArc),
                },
              }
            : {}),
          ...atomicProps,
        };
      } else if (className === 'Molecule2D') {
        atomicProps = {
          atoms: deepNormalizeStrings(node.atoms ?? []),
          bonds: deepNormalizeStrings(node.bonds ?? []),
          orbitals: deepNormalizeStrings(node.orbitals ?? []),
          electronArrows: deepNormalizeStrings(node.electronArrows ?? []),
          color: nfc(node.color ?? PALETTE.inkPure),
          bondColor: nfc(node.bondColor ?? PALETTE.ink),
          orbitalColor: nfc(node.orbitalColor ?? PALETTE.accentSlate),
          arrowColor: nfc(node.arrowColor ?? PALETTE.accentAmber),
          drawProgress: num(node.drawProgress, 1),
          electronProgress: num(node.electronProgress, 1),
          ...atomicProps,
        };
      } else if (className === 'VectorField2D') {
        atomicProps = {
          width: num(node.width, 840),
          height: num(node.height, 520),
          xRange: [...(node.xRange ?? [-4, 4])],
          yRange: [...(node.yRange ?? [-2.5, 2.5])],
          cols: num(node.cols, 17),
          rows: num(node.rows, 11),
          streamGridCols: num(node.streamGridCols, 9),
          streamGridRows: num(node.streamGridRows, 7),
          arrowColor: nfc(node.arrowColor ?? PALETTE.ink),
          streamColor: nfc(node.streamColor ?? PALETTE.accentSlate),
          backdropMode: node.backdropMode && node.backdropMode !== 'potential' ? node.backdropMode : 'none',
          monochromeBackdrop: Boolean(node.monochromeBackdrop),
          ...atomicProps,
        };
      } else if (className === 'WaveOptics') {
        atomicProps = {
          width: num(node.width, 960),
          height: num(node.height, 480),
          slitCount: num(node.slitCount, 2),
          wavelength: num(node.wavelength, 1.0),
          slitWidth: num(node.slitWidth, 0.45),
          slitSeparation: num(node.slitSeparation, 2.2),
          screenDistance: num(node.screenDistance, 10),
          yRange: [...(node.yRange ?? [-12, 12])],
          intensityColor: nfc(node.intensityColor ?? PALETTE.accentSlate),
          envelopeColor: nfc(node.envelopeColor ?? PALETTE.accentSlate),
          phasorResultColor: nfc(node.phasorResultColor ?? PALETTE.accentAmber),
          showWavefronts: Boolean(node.showWavefronts),
          showPhasorClock: Boolean(node.showPhasorClock),
          ...atomicProps,
        };
      } else if (className === 'DataSeries') {
        const serData = Array.isArray(node.data)
          ? deepNormalizeStrings(node.data)
          : [];
        atomicProps = {
          mode: node.mode ?? 'candlestick',
          width: num(node.axes?.width, 640),
          height: num(node.axes?.height, 360),
          data: serData,
          bullColor: nfc(node.bullColor ?? PALETTE.inkPure),
          bearColor: nfc(node.bearColor ?? PALETTE.accentCoral),
          accentColor: nfc(node.accentColor ?? PALETTE.accentAmber),
          secondaryColor: nfc(node.secondaryColor ?? PALETTE.accentAmber),
          negativeColor: nfc(node.negativeColor ?? PALETTE.accentCoral),
          ...atomicProps,
        };
      } else if (className === 'GeoMap2D') {
        atomicProps = {
          ...(node.src ? { src: nfc(node.src) } : { data: { type: 'FeatureCollection', features: [] } }),
          projection: node.projection ?? 'equirectangular',
          width: num(node.width, 800),
          height: num(node.height, 440),
          landStroke: nfc(node.landStroke ?? PALETTE.inkMuted),
          borderColor: nfc(node.borderColor ?? PALETTE.inkFaint),
          riverStroke: nfc(node.riverStroke ?? PALETTE.accentSlate),
          riverWidth: num(node.riverWidth, 1.6),
          cityColor: nfc(node.cityColor ?? PALETTE.inkPure),
          cityRadius: num(node.cityRadius, 3.5),
          showFeatureLabels: Boolean(node.showFeatureLabels ?? false),
          ...(Array.isArray(node.layers) ? { layers: node.layers.map((l) => nfc(String(l))) } : {}),
          autoFitBounds: Boolean(node.autoFitBounds ?? false),
          ...(node.bounds && typeof node.bounds === 'object'
            ? {
                bounds: {
                  minLon: num(node.bounds.minLon, -180),
                  maxLon: num(node.bounds.maxLon, 180),
                  minLat: num(node.bounds.minLat, -85),
                  maxLat: num(node.bounds.maxLat, 85),
                },
              }
            : {}),
          highlightRegions: deepNormalizeStrings(node.highlightRegions ?? []),
          highlightStroke: nfc(node.highlightStroke ?? PALETTE.accentAmber),
          routes: deepNormalizeStrings(node.routes ?? []),
          markers: deepNormalizeStrings(node.markers ?? []),
          routeProgress: num(node.routeProgress, 1),
          ...atomicProps,
        };
      } else if (className === 'SystemArchitecture') {
        const mode = node.mode ?? 'architecture';
        atomicProps = {
          mode,
          width: num(node.width, 640),
          height: num(node.height, 260),
          activeColor: nfc(node.activeColor ?? PALETTE.accentAmber),
          pulseColor: nfc(node.pulseColor ?? PALETTE.accentAmber),
          secondaryColor: nfc(node.secondaryColor ?? PALETTE.inkMuted),
          ...(mode === 'tape'
            ? {
                cells: deepNormalizeStrings(node.cells ?? []),
                headIndex: num(node.headIndex, 0),
                headState: nfc(node.headState ?? 'q0'),
                headColor: nfc(node.headColor ?? PALETTE.accentAmber),
              }
            : {}),
          ...(mode === 'architecture' || mode === 'fsm'
            ? {
                nodes: deepNormalizeStrings(node.nodes ?? []),
                edges: deepNormalizeStrings(node.edges ?? []),
                packets: deepNormalizeStrings(node.packets ?? []),
              }
            : {}),
          ...(mode === 'big-o'
            ? {
                xRange: [...(node.xRange ?? [1, 16, 3])],
                yRange: [...(node.yRange ?? [0, 100, 20])],
                highlightCurve: node.highlightCurve ?? null,
              }
            : {}),
          ...atomicProps,
        };
      } else if (className === 'StickCharacterRig') {
        atomicProps = {
          height: num(node.height, 180),
          stroke: nfc(node.stroke ?? PALETTE.inkPure),
          strokeWidth: num(node.strokeWidth, 3.5),
          showAccentBand: Boolean(node.showAccentBand),
          accentColor: nfc(node.accentColor ?? PALETTE.accentAmber),
          ...atomicProps,
        };
      } else if (className === 'CodeBlock') {
        const themeVal = node.theme && typeof node.theme === 'object'
          ? (node.theme.name === 'obsidianEditorial' || node.theme.name === 'obsidianAmber'
            ? node.theme.name
            : deepNormalizeStrings(node.theme))
          : 'obsidianEditorial';
        atomicProps = {
          ...atomicProps,
          code: nfc(node.code ?? ''),
          ...(node.nextCode != null ? { nextCode: nfc(node.nextCode) } : {}),
          diffProgress: num(node.diffProgress, 0),
          language: nfc(node.language ?? 'js'),
          theme: themeVal,
          fontSize: num(node.fontSize, 24),
          lineHeight: num(node.lineHeight, 1.5),
          padding: num(node.padding, 28),
          ...(node.width != null ? { width: num(node.width, 600) } : {}),
          showLineNumbers: node.showLineNumbers !== false,
          startLine: num(node.startLine, 1),
          ...(Array.isArray(node.focusLines) ? { focusLines: [...node.focusLines] } : {}),
          dimOpacity: num(node.dimOpacity, 0.28),
          focusBarColor: nfc(node.focusBarColor ?? PALETTE.accentAmber),
          borderRadius: num(node.borderRadius, 10),
          revealProgress: num(node.revealProgress, 1),
        };
      } else if (className === 'TransformMatchingMath') {
        const srcExpr = node._sourceExpr;
        const dstExpr = node._targetExpr;
        const hasNonEmptyObj = (obj) => Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
        const srcSubs = Array.isArray(srcExpr?.substringsToIsolate) && srcExpr.substringsToIsolate.length > 0
          ? srcExpr.substringsToIsolate.map((s) => nfc(s))
          : null;
        const dstSubs = Array.isArray(dstExpr?.substringsToIsolate) && dstExpr.substringsToIsolate.length > 0
          ? dstExpr.substringsToIsolate.map((s) => nfc(s))
          : null;
        const baseColor = nfc(node.color ?? PALETTE.inkPure);
        const srcColor = srcExpr?.color ? nfc(srcExpr.color) : null;
        const dstColor = dstExpr?.color ? nfc(dstExpr.color) : null;
        const hasDistinctColors = Boolean((srcColor && srcColor !== baseColor) || (dstColor && dstColor !== baseColor));
        const mergedMacros = {
          ...(hasNonEmptyObj(node.macros) ? node.macros : {}),
          ...(hasNonEmptyObj(srcExpr?.macros) ? srcExpr.macros : {}),
          ...(hasNonEmptyObj(dstExpr?.macros) ? dstExpr.macros : {}),
        };
        atomicProps = {
          ...atomicProps,
          source: nfc(srcExpr?.latex ?? atomicProps.source ?? ''),
          target: nfc(dstExpr?.latex ?? atomicProps.target ?? ''),
          progress: num(node.progress, 0),
          pathArc: num(node.pathArc, 0),
          transformMismatches: Boolean(node.transformMismatches),
          fadeScale: num(node.fadeScale, 0.82),
          matchByText: node.matchByText !== false,
          matchAutoGroupsById: Boolean(node.matchAutoGroupsById),
          ...(node.autoTokenize === false ? { autoTokenize: false } : {}),
          keyMap: deepNormalizeStrings(node.keyMap ?? {}),
          ...(hasNonEmptyObj(mergedMacros) ? { macros: deepNormalizeStrings(mergedMacros) } : {}),
          fontSize: num(node.fontSize, 42),
          color: baseColor,
          displayMode: node.displayMode !== undefined ? Boolean(node.displayMode) : true,
          throwOnError: node.throwOnError !== undefined ? Boolean(node.throwOnError) : false,
          ...(srcExpr && (srcExpr.x !== 0 || srcExpr.y !== 0)
            ? { sourceOffset: { x: num(srcExpr.x, 0), y: num(srcExpr.y, 0) } }
            : {}),
          ...(dstExpr && (dstExpr.x !== 0 || dstExpr.y !== 0)
            ? { targetOffset: { x: num(dstExpr.x, 0), y: num(dstExpr.y, 0) } }
            : {}),
          ...(srcSubs ? { sourceSubstringsToIsolate: srcSubs } : {}),
          ...(dstSubs ? { targetSubstringsToIsolate: dstSubs } : {}),
          ...(hasDistinctColors && srcColor ? { sourceColor: srcColor } : {}),
          ...(hasDistinctColors && dstColor ? { targetColor: dstColor } : {}),
          ...(hasNonEmptyObj(srcExpr?.partColors) ? { sourcePartColors: deepNormalizeStrings(srcExpr.partColors) } : {}),
          ...(hasNonEmptyObj(dstExpr?.partColors) ? { targetPartColors: deepNormalizeStrings(dstExpr.partColors) } : {}),
          ...(hasNonEmptyObj(srcExpr?.partStyles) ? { sourcePartStyles: deepNormalizeStrings(srcExpr.partStyles) } : {}),
          ...(hasNonEmptyObj(dstExpr?.partStyles) ? { targetPartStyles: deepNormalizeStrings(dstExpr.partStyles) } : {}),
        };
      } else if (className === 'MorphShape') {
        const serializeMorphInput = (inp) => {
          if (inp == null) return null;
          if (typeof inp === 'string') return nfc(inp);
          if (Array.isArray(inp)) return deepNormalizeStrings(inp);
          if (Array.isArray(inp.segments)) {
            return {
              segments: inp.segments.map((seg) => seg.map((p) => ({ x: roundPx(p.x), y: roundPx(p.y) }))),
              subpathBreaks: Array.isArray(inp.subpathBreaks) ? [...inp.subpathBreaks] : [0],
              closedSubpaths: Array.isArray(inp.closedSubpaths) ? [...inp.closedSubpaths] : [Boolean(inp.closed)],
            };
          }
          return null;
        };
        const fromSerialized = serializeMorphInput(node._initialFromInput);
        const toSerialized = serializeMorphInput(node._currentToInput);
        atomicProps = {
          ...atomicProps,
          ...(fromSerialized != null ? { from: fromSerialized } : {}),
          ...(toSerialized != null ? { to: toSerialized } : {}),
          samples: num(node.samples, 128),
          samplesPerSegment: num(node.samplesPerSegment, 12),
          smooth: Boolean(node.smooth),
          normalizeWinding: node.normalizeWinding !== false,
          stroke: node.stroke != null ? nfc(node.stroke) : null,
          fill: node.fill != null ? nfc(node.fill) : null,
          fillRule: nfc(node.fillRule ?? 'nonzero'),
          fillOpacity: roundPx(num(node.fillOpacity, 1), 4),
          strokeWidth: num(node.strokeWidth, 2),
          lineCap: nfc(node.lineCap ?? 'round'),
          lineJoin: nfc(node.lineJoin ?? 'round'),
          morphProgress: num(node.morphProgress, 0),
          drawProgress: num(node.drawProgress, 1),
        };
      } else if (className === 'ZoomedLens') {
        atomicProps = {
          ...atomicProps,
          sourceX: num(node.sourceX, 0),
          sourceY: num(node.sourceY, 0),
          width: num(node.width, 360),
          height: num(node.height, 240),
          shape: nfc(node.shape ?? 'rounded'),
          borderRadius: num(node.borderRadius, 16),
          magnification: num(node.magnification, 2.5),
          borderColor: nfc(node.borderColor ?? PALETTE.accentAmber),
          borderWidth: num(node.borderWidth, 2),
          fillBg: nfc(node.fillBg ?? PALETTE.bg),
          showReticle: node.showReticle !== false,
          reticleColor: nfc(node.reticleColor ?? PALETTE.accentAmber),
          showTether: node.showTether !== false,
          parallax: num(node.parallax, 0),
        };
      } else if (className === 'ShowPassingFlash') {
        const tp = node._targetPath;
        atomicProps = {
          ...atomicProps,
          ...(tp && Array.isArray(tp.segments)
            ? {
                segments: tp.segments.map((seg) => seg.map((p) => ({ x: roundPx(p.x), y: roundPx(p.y) }))),
              }
            : {}),
          progress: num(node.progress, 0),
          flashWidth: num(node.flashWidth, 0.22),
          color: nfc(node.color ?? PALETTE.accentAmber),
          strokeWidth: num(node.strokeWidth, 4.5),
          glowBlur: num(node.glowBlur, 12),
          byArcLength: node.byArcLength !== false,
          lineCap: nfc(node.lineCap ?? 'round'),
          lineJoin: nfc(node.lineJoin ?? 'round'),
        };
      } else if (className === 'ImpactFrameFX') {
        atomicProps = {
          ...atomicProps,
          startFrame: num(node.startFrame, 0),
          durationFrames: num(node.durationFrames, 2),
          origin: { x: num(node.origin?.x, 0), y: num(node.origin?.y, 0) },
          rayCount: num(node.rayCount, 36),
          innerRadius: num(node.innerRadius, 90),
          outerRadius: num(node.outerRadius, 1200),
          width: num(node.width, LAYOUT.width),
          height: num(node.height, LAYOUT.height),
          insetMargin: num(node.insetMargin, 6),
          invertFlashColor: nfc(node.invertFlashColor ?? PALETTE.inkPure),
          darkFlashColor: nfc(node.darkFlashColor ?? PALETTE.bg),
          seed: num(node.seed, 1337),
          parallax: num(node.parallax, 0),
        };
      } else if (className === 'ShutterMotionBlur') {
        atomicProps = {
          ...atomicProps,
          shutterAngle: num(node.shutterAngle, 180),
          samples: num(node.samples, 7),
          shutterPhase: nfc(node.shutterPhase ?? 'center'),
          mode: nfc(node.mode ?? 'accumulation'),
          enabled: node.enabled !== false,
          ...(node.velocity ? { velocity: { x: num(node.velocity.x, 0), y: num(node.velocity.y, 0) } } : {}),
        };
      } else if (className === 'EditorialCallout') {
        const iconOpt = typeof node.icon === 'string' && node.icon.trim()
          ? nfc(node.icon)
          : (node._iconNode ? nfc(node._iconNode.icon ?? node._iconNode.src ?? '') : null);
        atomicProps = {
          ...atomicProps,
          kicker: nfc(node.kicker ?? ''),
          title: nfc(node.title ?? ''),
          body: nfc(node.body ?? ''),
          width: num(node.width, 560),
          padding: num(node.padding, 24),
          accentWidth: num(node.accentWidth, 3),
          accentColor: nfc(node.accentColor ?? PALETTE.accentAmber),
          bgColor: nfc(node.bgColor ?? PALETTE.bgElevated),
          borderColor: nfc(node.borderColor ?? PALETTE.inkFaint),
          dividerColor: nfc(node.dividerColor ?? PALETTE.inkDim),
          kickerColor: nfc(node.kickerColor ?? PALETTE.inkMuted),
          titleColor: nfc(node.titleColor ?? PALETTE.inkPure),
          textColor: nfc(node.textColor ?? PALETTE.ink),
          kickerFontFamily: nfc(node.kickerFontFamily ?? 'mono'),
          titleFontFamily: nfc(node.titleFontFamily ?? 'editorialSerif'),
          bodyFontFamily: nfc(node.bodyFontFamily ?? 'sans'),
          kickerFontSize: num(node.kickerFontSize, 15),
          titleFontSize: num(node.titleFontSize, 30),
          bodyFontSize: num(node.bodyFontSize, 20),
          align: nfc(node.align ?? 'left'),
          revealProgress: num(node.revealProgress, 1),
          ...(iconOpt ? { icon: iconOpt } : {}),
        };
      } else if (className === 'LowerThird') {
        const iconOpt = typeof node.icon === 'string' && node.icon.trim()
          ? nfc(node.icon)
          : (node._iconNode ? nfc(node._iconNode.icon ?? node._iconNode.src ?? '') : null);
        atomicProps = {
          ...atomicProps,
          name: nfc(node.name ?? ''),
          role: nfc(node.role ?? ''),
          organization: nfc(node.organization ?? ''),
          accentColor: nfc(node.accentColor ?? PALETTE.accentAmber),
          bgColor: nfc(node.bgColor ?? 'rgba(16, 16, 20, 0.92)'),
          borderColor: nfc(node.borderColor ?? PALETTE.inkFaint),
          dividerColor: nfc(node.dividerColor ?? PALETTE.inkDim),
          nameColor: nfc(node.nameColor ?? PALETTE.inkPure),
          roleColor: nfc(node.roleColor ?? PALETTE.inkMuted),
          nameFontFamily: nfc(node.nameFontFamily ?? 'editorialSerif'),
          roleFontFamily: nfc(node.roleFontFamily ?? 'sans'),
          nameFontSize: num(node.nameFontSize, 32),
          roleFontSize: num(node.roleFontSize, 18),
          paddingX: num(node.paddingX, 24),
          paddingY: num(node.paddingY, 16),
          minWidth: num(node.minWidth, 340),
          maxWidth: num(node.maxWidth, 760),
          accentWidth: num(node.accentWidth, 3),
          revealProgress: num(node.revealProgress, 1),
          anchorSafe: Boolean(node.anchorSafe ?? true),
          hasTimelineRuler: Boolean(node.hasTimelineRuler ?? true),
          ...(iconOpt ? { icon: iconOpt } : {}),
        };
      } else if (className === 'CitationBadge') {
        const iconOpt = node.icon === null
          ? null
          : (typeof node.icon === 'string' && node.icon.trim()
              ? nfc(node.icon)
              : (node._iconNode ? nfc(node._iconNode.icon ?? node._iconNode.src ?? '') : 'book-open'));
        atomicProps = {
          ...atomicProps,
          source: nfc(node.source ?? ''),
          year: nfc(node.year ?? ''),
          detail: nfc(node.detail ?? ''),
          prefix: nfc(node.prefix ?? 'NGUỒN'),
          accentColor: nfc(node.accentColor ?? PALETTE.accentAmber),
          textColor: nfc(node.textColor ?? PALETTE.ink),
          mutedColor: nfc(node.mutedColor ?? PALETTE.inkMuted),
          bgColor: nfc(node.bgColor ?? PALETTE.bgElevated),
          borderColor: nfc(node.borderColor ?? PALETTE.inkFaint),
          fontSize: num(node.fontSize, 16),
          fontFamily: nfc(node.fontFamily ?? 'sans'),
          prefixFontFamily: nfc(node.prefixFontFamily ?? 'mono'),
          maxWidth: num(node.maxWidth, 640),
          paddingX: num(node.paddingX, 16),
          paddingY: num(node.paddingY, 10),
          borderRadius: num(node.borderRadius, 6),
          revealProgress: num(node.revealProgress, 1),
          icon: iconOpt,
        };
      } else if (className === 'SourceWatermark') {
        atomicProps = {
          ...atomicProps,
          text: nfc(node.text ?? ''),
          prefix: nfc(node.prefix ?? ''),
          fontSize: num(node.fontSize, 15),
          fontFamily: nfc(node.fontFamily ?? 'mono'),
          color: nfc(node.color ?? PALETTE.inkMuted),
          align: nfc(node.align ?? 'right'),
          corner: nfc(node.corner ?? 'top-right'),
          hasTimelineRuler: Boolean(node.hasTimelineRuler ?? true),
        };
      } else if (className === 'SubtitleTrack') {
        atomicProps = {
          ...atomicProps,
          fps: num(node.fps, LAYOUT.fps),
          cues: deepNormalizeStrings(Array.isArray(node.cues) ? node.cues.map((c) => ({
            ...(c.id !== undefined ? { id: c.id } : {}),
            start: num(c.start, 0),
            end: num(c.end, 0.1),
            text: nfc(c.text ?? ''),
            ...(Array.isArray(c.words) ? { words: c.words } : {}),
          })) : []),
          fontSize: num(node.fontSize, 32),
          fontFamily: nfc(node.fontFamily ?? 'sans'),
          fontWeight: num(node.fontWeight, 500),
          lineHeight: num(node.lineHeight, 1.32),
          color: nfc(node.color ?? PALETTE.ink),
          activeWordColor: nfc(node.activeWordColor ?? PALETTE.inkPure),
          inactiveWordColor: nfc(node.inactiveWordColor ?? PALETTE.inkMuted),
          highlightActiveWord: Boolean(node.highlightActiveWord ?? true),
          bgColor: nfc(node.bgColor ?? 'rgba(6, 6, 8, 0.84)'),
          borderColor: nfc(node.borderColor ?? PALETTE.inkFaint),
          borderWidth: num(node.borderWidth, 1),
          borderRadius: num(node.borderRadius, 6),
          maxWidth: num(node.maxWidth, 1280),
          paddingX: num(node.paddingX, 24),
          paddingY: num(node.paddingY, 12),
          hasTimelineRuler: Boolean(node.hasTimelineRuler ?? true),
          stageWidth: num(node.stageWidth, LAYOUT.width),
          stageHeight: num(node.stageHeight, LAYOUT.height),
          safeY: num(node.safeY, LAYOUT.safeY),
          rulerHeight: num(node.rulerHeight, LAYOUT.rulerHeight),
          autoAnchorY: !node._hasExplicitY,
          _exportedY: roundPx(num(node.y, 0), 4),
        };
        if (restoredSubtitleState !== null && typeof node.onTimelineEvaluate === 'function') {
          node.onTimelineEvaluate(restoredSubtitleState);
        }
      } else if (className === 'SvgIcon') {
        const rawSrc = typeof node.src === 'string' ? node.src.trim() : '';
        const iconName = typeof node.icon === 'string' && node.icon.trim() ? nfc(node.icon.trim()) : null;
        let sourceProps = {};
        if (rawSrc.startsWith('<')) {
          sourceProps = { svg: nfc(rawSrc) };
        } else if (iconName) {
          sourceProps = { icon: iconName };
          if (rawSrc && rawSrc !== iconName && (rawSrc.includes('/') || rawSrc.endsWith('.svg') || rawSrc.startsWith('data:'))) {
            sourceProps.src = nfc(rawSrc);
          }
        } else if (rawSrc) {
          if (rawSrc.includes('/') || rawSrc.endsWith('.svg') || rawSrc.startsWith('data:') || rawSrc.startsWith('file:')) {
            sourceProps = { src: nfc(rawSrc) };
          } else {
            sourceProps = { d: nfc(rawSrc) };
          }
        } else if (Array.isArray(node._parsedIcon?.paths) && node._parsedIcon.paths.length > 0) {
          const iconSize = num(node._parsedIcon.size, num(node.size, 24));
          const half = iconSize * 0.5;
          const escAttr = (val) => String(val).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
          const pathElems = [];
          for (const p of node._parsedIcon.paths) {
            if (!p) continue;
            const dStr = Array.isArray(p.segments) && p.segments.length > 0
              ? serializeSvgPath(p.segments, {
                  subpathBreaks: p.subpathBreaks,
                  closedSubpaths: p.closedSubpaths,
                })
              : (typeof p.d === 'string' ? p.d.trim() : '');
            if (!dStr) continue;
            const attrs = [`d="${escAttr(dStr)}"`];
            attrs.push(`fill="${p.fill ? escAttr(p.fill) : 'none'}"`);
            attrs.push(`stroke="${p.stroke ? escAttr(p.stroke) : 'none'}"`);
            if (p.strokeWidth !== undefined && p.strokeWidth !== null) {
              attrs.push(`stroke-width="${num(p.strokeWidth, 1.5)}"`);
            }
            pathElems.push(`<path ${attrs.join(' ')}/>`);
          }
          if (pathElems.length > 0) {
            sourceProps = {
              svg: `<svg viewBox="${roundPx(-half, 4)} ${roundPx(-half, 4)} ${roundPx(iconSize, 4)} ${roundPx(iconSize, 4)}">${pathElems.join('')}</svg>`,
            };
          }
        }
        atomicProps = {
          ...atomicProps,
          ...sourceProps,
          size: num(node.size, 32),
          drawProgress: num(node.drawProgress, 1),
          ...(node.strokeWidth !== null && node.strokeWidth !== undefined ? { strokeWidth: num(node.strokeWidth, 2) } : {}),
          color: nfc(node.color ?? PALETTE.inkPure),
          ...(node.fill ? { fill: nfc(node.fill) } : {}),
          ...(node.label ? { label: nfc(node.label) } : {}),
        };
      } else if (className === 'PhysicsWorld2D') {
        const rawBodies = Array.isArray(node._bodies) ? node._bodies : (Array.isArray(node.bodies) ? node.bodies : []);
        const serializedBodies = rawBodies.map((b) => {
          const isStatic = Boolean(b.isStatic);
          return {
            id: nfc(b.id ?? 'body'),
            shape: nfc(b.shape ?? 'circle'),
            x: roundPx(num(b.x, 0), 4),
            y: roundPx(num(b.y, 0), 4),
            vx: roundPx(num(b.vx, 0), 4),
            vy: roundPx(num(b.vy, 0), 4),
            angle: roundPx(num(b.angle, 0), 6),
            omega: roundPx(num(b.omega, 0), 6),
            ...(isStatic ? { isStatic: true } : { mass: roundPx(num(b.mass, 1), 6) }),
            ...(b.shape === 'circle'
              ? { radius: roundPx(num(b.radius, 20), 4) }
              : { width: roundPx(num(b.width, 40), 4), height: roundPx(num(b.height, 40), 4) }),
            restitution: roundPx(num(b.restitution, 0.8), 6),
            friction: roundPx(num(b.friction, 0.2), 6),
            fixedRotation: Boolean(b.fixedRotation),
            ...(b.color != null ? { color: nfc(b.color) } : {}),
            ...(b.stroke != null ? { stroke: nfc(b.stroke) } : {}),
            ...(typeof b.label === 'string' && b.label.length > 0 ? { label: nfc(b.label) } : {}),
            ...(b.collisionGroup !== undefined ? { collisionGroup: num(b.collisionGroup, 0) } : {}),
            ...(b.collideGroupSelf !== undefined ? { collideGroupSelf: Boolean(b.collideGroupSelf) } : {}),
          };
        });
        const rawColliders = Array.isArray(node._colliders) ? node._colliders : (Array.isArray(node.colliders) ? node.colliders : []);
        const serializedColliders = rawColliders
          .filter((c) => !(node.arenaWalls && typeof c?.id === 'string' && c.id.startsWith('__arena_') && c.id.endsWith('__')))
          .map((c) => ({
            id: nfc(c.id ?? 'collider'),
            shape: nfc(c.shape ?? 'box'),
            x: roundPx(num(c.x, 0), 4),
            y: roundPx(num(c.y, 0), 4),
            angle: roundPx(num(c.angle, 0), 6),
            ...(c.shape === 'circle'
              ? { radius: roundPx(num(c.radius, 20), 4) }
              : { width: roundPx(num(c.width, 100), 4), height: roundPx(num(c.height, 20), 4) }),
            restitution: roundPx(num(c.restitution, 0.8), 6),
            friction: roundPx(num(c.friction, 0.2), 6),
            ...(c.color != null ? { color: nfc(c.color) } : {}),
            ...(c.stroke != null ? { stroke: nfc(c.stroke) } : {}),
            ...(c.hidden ? { hidden: true } : {}),
          }));
        const rawConstraints = Array.isArray(node._constraints) ? node._constraints : (Array.isArray(node.constraints) ? node.constraints : []);
        const serializedConstraints = rawConstraints.map((cn) => ({
          id: nfc(cn.id ?? 'constraint'),
          type: nfc(cn.type ?? 'distance'),
          bodyA: cn.bodyA,
          ...(cn.bodyB !== undefined && cn.bodyB !== null ? { bodyB: cn.bodyB } : {}),
          ...(cn.anchorB ? { anchorB: { x: roundPx(num(cn.anchorB.x, 0), 4), y: roundPx(num(cn.anchorB.y, 0), 4) } } : {}),
          ...(cn.localAnchorA ? { localAnchorA: { x: roundPx(num(cn.localAnchorA.x, 0), 4), y: roundPx(num(cn.localAnchorA.y, 0), 4) } } : {}),
          ...(cn.localAnchorB ? { localAnchorB: { x: roundPx(num(cn.localAnchorB.x, 0), 4), y: roundPx(num(cn.localAnchorB.y, 0), 4) } } : {}),
          ...(cn.length !== undefined ? { length: roundPx(num(cn.length, 0), 4) } : {}),
          ...(cn.compliance !== undefined ? { compliance: num(cn.compliance, 0) } : {}),
          ...(cn.stiffness !== undefined ? { stiffness: roundPx(num(cn.stiffness, 100), 4) } : {}),
          ...(cn.damping !== undefined ? { damping: roundPx(num(cn.damping, 2), 4) } : {}),
          ...(cn.restLength !== undefined ? { restLength: roundPx(num(cn.restLength, 0), 4) } : {}),
          ...(cn.collideConnected !== undefined ? { collideConnected: Boolean(cn.collideConnected) } : {}),
        }));
        const grav = node.gravity && typeof node.gravity === 'object'
          ? { x: roundPx(num(node.gravity.x, 0), 4), y: roundPx(num(node.gravity.y, 980), 4) }
          : { x: 0, y: 980 };
        atomicProps = {
          ...atomicProps,
          fps: num(node.fps, LAYOUT.fps),
          durationInFrames: Math.max(1, Math.round(num(node.durationInFrames, 300))),
          substeps: Math.max(4, Math.round(num(node.substeps, 8))),
          seed: num(node.seed, 1337) >>> 0,
          gravity: grav,
          damping: roundPx(num(node.damping, 0), 6),
          angularDamping: roundPx(num(node.angularDamping, 0), 6),
          minImpulse: roundPx(num(node.minImpulse, 12), 4),
          ...(node.bounds && typeof node.bounds === 'object'
            ? {
                bounds: {
                  x: roundPx(num(node.bounds.x, -300), 4),
                  y: roundPx(num(node.bounds.y, -200), 4),
                  width: roundPx(num(node.bounds.width, 600), 4),
                  height: roundPx(num(node.bounds.height, 400), 4),
                },
              }
            : {}),
          arenaWalls: Boolean(node.arenaWalls),
          wallRestitution: roundPx(num(node.wallRestitution, 0.85), 6),
          wallFriction: roundPx(num(node.wallFriction, 0.2), 6),
          bodyColor: nfc(node.bodyColor ?? PALETTE.bgElevated),
          strokeColor: nfc(node.strokeColor ?? PALETTE.ink),
          constraintColor: nfc(node.constraintColor ?? PALETTE.inkMuted),
          colliderColor: nfc(node.colliderColor ?? PALETTE.inkDim),
          vectorColor: nfc(node.vectorColor ?? PALETTE.accentSlate),
          impactColor: nfc(node.impactColor ?? PALETTE.accentAmber),
          showVelocities: Boolean(node.showVelocities),
          showImpacts: node.showImpacts !== false,
          showConstraints: node.showConstraints !== false,
          showColliders: node.showColliders !== false,
          showBounds: Boolean(node.showBounds),
          velocityScale: roundPx(num(node.velocityScale, 0.14), 6),
          bodies: serializedBodies,
          colliders: serializedColliders,
          constraints: serializedConstraints,
          autoBake: true,
        };
        const simLb = typeof node.getLocalBounds === 'function'
          ? node.getLocalBounds()
          : { x: 0, y: 0, width: 0, height: 0 };
        const hasBounds = Boolean(node.bounds && typeof node.bounds === 'object');
        cwOut.simWorld = {
          kind: 'PhysicsWorld2D',
          gravity: grav,
          substeps: atomicProps.substeps,
          seed: atomicProps.seed,
          fps: atomicProps.fps,
          durationInFrames: atomicProps.durationInFrames,
          hasBounds,
          localBoundsCenter: {
            x: roundPx(num(simLb.x, 0) + num(simLb.width, 0) * 0.5, 6),
            y: roundPx(num(simLb.y, 0) + num(simLb.height, 0) * 0.5, 6),
          },
        };
      } else if (className === 'ComplexPlane') {
        let mapPreset = null;
        let mobiusParams = null;
        if (typeof node.complexMapFn === 'function') {
          for (const [k, fn] of Object.entries(COMPLEX_MAPS)) {
            if (k !== 'mobius' && fn === node.complexMapFn) {
              mapPreset = k;
              break;
            }
          }
          if (!mapPreset && node.complexMapFn._mobiusParams && typeof node.complexMapFn._mobiusParams === 'object') {
            mapPreset = 'mobius';
            const mp = node.complexMapFn._mobiusParams;
            mobiusParams = {
              a: { re: mp.a.re, im: mp.a.im },
              b: { re: mp.b.re, im: mp.b.im },
              c: { re: mp.c.re, im: mp.c.im },
              d: { re: mp.d.re, im: mp.d.im },
            };
          }
          if (!mapPreset) {
            throw new ExcalidrawCodecError(
              `Cannot serialize ComplexPlane "${nfc(node.id)}" with custom non-preset complexMapFn; use a COMPLEX_MAPS preset or COMPLEX_MAPS.mobius(a, b, c, d)`,
            );
          }
        } else if (node.complexMapFn === null || node.complexMapFn === undefined) {
          mapPreset = null;
        }
        atomicProps = {
          ...atomicProps,
          width: num(node.width, 720),
          height: num(node.height, 480),
          xRange: [...(node.xRange ?? [-4, 4, 1])],
          yRange: [...(node.yRange ?? [-3, 3, 1])],
          ...(mapPreset ? { complexMapFn: nfc(mapPreset) } : { complexMapFn: null }),
          ...(mobiusParams ? { mobiusParams } : {}),
          mapProgress: roundPx(num(node.mapProgress, 0), 6),
          showPolarGrid: Boolean(node.showPolarGrid),
          polarRadiusStep: num(node.polarRadiusStep, 1),
          polarAngleStepDeg: num(node.polarAngleStepDeg, 45),
          polarGridColor: nfc(node.polarGridColor ?? 'rgba(82, 82, 91, 0.35)'),
          imaginarySymbol: nfc(node.imaginarySymbol ?? 'i'),
          xLabel: nfc(node.xLabel ?? 'Re'),
          yLabel: nfc(node.yLabel ?? 'Im'),
          showGrid: node.showGrid !== false,
          showBackgroundGrid: node.showBackgroundGrid !== false,
          transformedGridColor: nfc(node.transformedGridColor ?? 'rgba(96, 165, 250, 0.45)'),
          ...(node.transformedImagGridColor ? { transformedImagGridColor: nfc(node.transformedImagGridColor) } : {}),
          gridSubdivisions: num(node.gridSubdivisions, 48),
          axisColor: nfc(node.axisColor ?? PALETTE.inkMuted),
          gridColor: nfc(node.gridColor ?? PALETTE.inkFaint),
          labelColor: nfc(node.labelColor ?? PALETTE.ink),
        };
      } else if (className === 'MatrixNode') {
        atomicProps = {
          ...atomicProps,
          rows: deepNormalizeStrings(node.rows ?? [[1, 0], [0, 1]]),
          bracketType: nfc(node.bracketType ?? 'square'),
          ...(node.augmentedCol !== null && node.augmentedCol !== undefined ? { augmentedCol: node.augmentedCol } : {}),
          ...(Array.isArray(node.rowLabels) ? { rowLabels: deepNormalizeStrings(node.rowLabels) } : {}),
          ...(Array.isArray(node.colLabels) ? { colLabels: deepNormalizeStrings(node.colLabels) } : {}),
          ...(node.cellWidth !== null && node.cellWidth !== undefined ? { cellWidth: num(node.cellWidth, 48) } : {}),
          cellHeight: num(node.cellHeight, 44),
          hGap: num(node.hGap, 16),
          vGap: num(node.vGap, 10),
          paddingX: num(node.paddingX, 22),
          paddingY: num(node.paddingY, 14),
          fontSize: num(node.fontSize, 24),
          color: nfc(node.color ?? PALETTE.ink),
          bracketColor: nfc(node.bracketColor ?? PALETTE.inkMuted),
          bracketWidth: num(node.bracketWidth, 2.2),
          augmentedLineColor: nfc(node.augmentedLineColor ?? PALETTE.inkDim),
          precision: num(node.precision, 2),
          labelColor: nfc(node.labelColor ?? PALETTE.inkMuted),
          labelFontSize: num(node.labelFontSize, Math.round(num(node.fontSize, 24) * 0.72)),
          labelGap: num(node.labelGap, 18),
        };
      } else if (className === 'Viewport3D') {
        const cam = node.camera3d;
        const serializedCam = cam
          ? {
              phi: roundPx(num(cam.phi, (70 * Math.PI) / 180), 6),
              theta: roundPx(num(cam.theta, (-45 * Math.PI) / 180), 6),
              gamma: roundPx(num(cam.gamma, 0), 6),
              distance: roundPx(num(cam.distance, 8), 6),
              focalLength: roundPx(num(cam.focalLength, 12), 6),
              nearClip: roundPx(num(cam.nearClip, 0.25), 6),
              zoom: roundPx(num(cam.zoom, 1), 6),
              scalePx: roundPx(num(cam.scalePx, 85), 6),
              projection: nfc(cam.projection ?? 'perspective'),
              target: Array.isArray(cam.target) ? cam.target.map((v) => roundPx(num(v, 0), 6)) : [0, 0, 0],
              ambientRotationRate: roundPx(num(cam.ambientRotationRate, 0), 6),
              ambientAxis: nfc(cam.ambientAxis ?? 'theta'),
              ambientStartTime: roundPx(num(cam.ambientStartTime, 0), 6),
              ...(cam.ambientEndTime !== null && cam.ambientEndTime !== undefined
                ? { ambientEndTime: roundPx(num(cam.ambientEndTime, 0), 6) }
                : {}),
            }
          : null;
        const serializeObj3d = (obj) => {
          if (!obj || typeof obj !== 'object') return null;
          const oType = obj.constructor?.name || obj.type || '';
          const common3d = {
            visible: obj.visible !== false,
            opacity: roundPx(num(obj.opacity, 1), 6),
            layerBias: roundPx(num(obj.layerBias, 0), 6),
          };
          if (oType === 'ThreeDAxes') {
            return {
              type: 'ThreeDAxes',
              xRange: [...(obj.xRange ?? [-3, 3, 1])],
              yRange: [...(obj.yRange ?? [-3, 3, 1])],
              zRange: [...(obj.zRange ?? [-2.5, 2.5, 1])],
              xLength: num(obj.xLength, 6),
              yLength: num(obj.yLength, 6),
              zLength: num(obj.zLength, 5),
              axisSubdivisions: num(obj.axisSubdivisions, 16),
              showGridXY: obj.showGridXY !== false,
              showTicks: obj.showTicks !== false,
              tickSize: num(obj.tickSize, 0.12),
              showArrows: obj.showArrows !== false,
              showAxisLabels: obj.showAxisLabels !== false,
              xLabel: nfc(obj.xLabel ?? 'x'),
              yLabel: nfc(obj.yLabel ?? 'y'),
              zLabel: nfc(obj.zLabel ?? 'z'),
              axisColor: nfc(obj.axisColor ?? PALETTE.inkMuted),
              gridColor: nfc(obj.gridColor ?? PALETTE.inkFaint),
              labelColor: nfc(obj.labelColor ?? PALETTE.ink),
              axisWidth: num(obj.axisWidth, 1.8),
              gridWidth: num(obj.gridWidth, 1.0),
              labelFontSize: num(obj.labelFontSize, 16),
              ...common3d,
            };
          }
          if (oType === 'Vector3D' || oType === 'Arrow3D') {
            return {
              type: oType,
              start: [...(obj.start ?? [0, 0, 0])],
              end: [...(obj.end ?? [1, 1, 1])],
              shaftSubdivisions: num(obj.shaftSubdivisions, 20),
              color: nfc(obj.color ?? PALETTE.accentAmber),
              strokeWidth: num(obj.strokeWidth, 3),
              headLength: num(obj.headLength, 0.28),
              headRadius: num(obj.headRadius, 0.11),
              headSegments: num(obj.headSegments, 8),
              progress: roundPx(num(obj.progress, 1), 6),
              ...(obj.label != null ? { label: nfc(obj.label) } : {}),
              ...(obj.labelColor != null ? { labelColor: nfc(obj.labelColor) } : {}),
              labelOffset: [...(obj.labelOffset ?? [0, -16])],
              labelFontSize: num(obj.labelFontSize, 16),
              ...common3d,
            };
          }
          if (oType === 'Plane3D') {
            return {
              type: 'Plane3D',
              point: [...(obj.point ?? [0, 0, 0])],
              normal: [...(obj.normal ?? [0, 0, 1])],
              uVec: [...(obj.uVec ?? [1, 0, 0])],
              vVec: [...(obj.vVec ?? [0, 1, 0])],
              uRange: [...(obj.uRange ?? [-2, 2])],
              vRange: [...(obj.vRange ?? [-2, 2])],
              uSegments: num(obj.uSegments, 8),
              vSegments: num(obj.vSegments, 8),
              fill: obj.fill != null ? nfc(obj.fill) : null,
              stroke: obj.stroke != null ? nfc(obj.stroke) : null,
              strokeWidth: num(obj.strokeWidth, 1),
              showNormal: Boolean(obj.showNormal),
              normalColor: nfc(obj.normalColor ?? PALETTE.accentAmber),
              normalLength: num(obj.normalLength, 1.2),
              ...common3d,
            };
          }
          if (oType === 'TangentPlane3D') {
            let surfPreset = (
              typeof obj.preset === 'string'
              && Object.hasOwn(SURFACE_PRESETS, obj.preset)
              && (typeof obj.fn !== 'function' || SURFACE_PRESETS[obj.preset].fn === obj.fn)
            )
              ? obj.preset
              : null;
            if (!surfPreset && typeof obj.fn === 'function') {
              for (const [k, spec] of Object.entries(SURFACE_PRESETS)) {
                if (spec.fn === obj.fn) {
                  surfPreset = k;
                  break;
                }
              }
            }
            if (!surfPreset) {
              throw new ExcalidrawCodecError(
                `Cannot serialize TangentPlane3D inside Viewport3D "${nfc(node.id)}" with custom non-preset surface function; use a SURFACE_PRESETS preset`,
              );
            }
            return {
              type: 'TangentPlane3D',
              preset: nfc(surfPreset),
              u0: roundPx(num(obj.u0, 0), 6),
              v0: roundPx(num(obj.v0, 0), 6),
              size: roundPx(num(obj.size, 1.6), 6),
              segments: num(obj.segments, 6),
              eps: num(obj.eps, 1e-4),
              showNormal: obj.showNormal !== false,
              showContactDot: obj.showContactDot !== false,
              fill: obj.fill != null ? nfc(obj.fill) : null,
              stroke: obj.stroke != null ? nfc(obj.stroke) : null,
              strokeWidth: num(obj.strokeWidth, 1.2),
              normalColor: nfc(obj.normalColor ?? PALETTE.accentAmber),
              normalLength: num(obj.normalLength, 1.25),
              dotColor: nfc(obj.dotColor ?? PALETTE.inkPure),
              dotRadius: num(obj.dotRadius, 4.5),
              ...common3d,
            };
          }
          if (oType === 'LinearTransform3D') {
            return {
              type: 'LinearTransform3D',
              ...(Array.isArray(obj.matrices)
                ? { matrices: deepNormalizeStrings(obj.matrices) }
                : { matrix: deepNormalizeStrings(obj.matrix ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) }),
              progress: roundPx(num(obj.progress, 1), 6),
              interpolation: nfc(obj.interpolation ?? 'polar'),
              allowSingular: Boolean(obj.allowSingular),
              showBasisVectors: obj.showBasisVectors !== false,
              showBasisLabels: obj.showBasisLabels !== false,
              basisIColor: nfc(obj.basisIColor ?? PALETTE.accentAmber),
              basisJColor: nfc(obj.basisJColor ?? PALETTE.accentSlate),
              basisKColor: nfc(obj.basisKColor ?? PALETTE.ink),
              showUnitCube: obj.showUnitCube !== false,
              cubePositiveFill: nfc(obj.cubePositiveFill ?? 'rgba(234, 179, 8, 0.16)'),
              cubePositiveStroke: nfc(obj.cubePositiveStroke ?? 'rgba(234, 179, 8, 0.78)'),
              cubeNegativeFill: nfc(obj.cubeNegativeFill ?? 'rgba(96, 165, 250, 0.16)'),
              cubeNegativeStroke: nfc(obj.cubeNegativeStroke ?? 'rgba(96, 165, 250, 0.78)'),
              showReferenceCube: obj.showReferenceCube !== false,
              referenceCubeColor: nfc(obj.referenceCubeColor ?? PALETTE.inkDim),
              showGridLattice: obj.showGridLattice !== false,
              latticeRange: [...(obj.latticeRange ?? [-1, 1])],
              latticeSubdivisions: num(obj.latticeSubdivisions, 4),
              latticeColor: nfc(obj.latticeColor ?? 'rgba(161, 161, 170, 0.28)'),
              vectors: deepNormalizeStrings(obj.vectors ?? []),
              ...common3d,
            };
          }
          if (oType === 'ParametricSurface3D') {
            let surfPreset = (
              typeof obj.preset === 'string'
              && Object.hasOwn(SURFACE_PRESETS, obj.preset)
              && (typeof obj.fn !== 'function' || SURFACE_PRESETS[obj.preset].fn === obj.fn)
            )
              ? obj.preset
              : null;
            if (!surfPreset && typeof obj.fn === 'function') {
              for (const [k, spec] of Object.entries(SURFACE_PRESETS)) {
                if (spec.fn === obj.fn) {
                  surfPreset = k;
                  break;
                }
              }
            }
            if (!surfPreset) {
              throw new ExcalidrawCodecError(
                `Cannot serialize ParametricSurface3D inside Viewport3D "${nfc(node.id)}" with custom non-preset surface function; use a SURFACE_PRESETS preset`,
              );
            }
            return {
              type: 'ParametricSurface3D',
              preset: nfc(surfPreset),
              uRange: [...(obj.uRange ?? [-2, 2])],
              vRange: [...(obj.vRange ?? [-2, 2])],
              uSegments: num(obj.uSegments, 28),
              vSegments: num(obj.vSegments, 28),
              progress: roundPx(num(obj.progress, 1), 6),
              shading: nfc(obj.shading ?? 'shaded'),
              colorMode: nfc(obj.colorMode ?? 'height'),
              color: nfc(obj.color ?? PALETTE.accentSlate),
              lowColor: nfc(obj.lowColor ?? PALETTE.accentSlate),
              midColor: nfc(obj.midColor ?? PALETTE.inkMuted),
              highColor: nfc(obj.highColor ?? PALETTE.accentAmber),
              fillOpacity: roundPx(num(obj.fillOpacity, 0.78), 4),
              showWireframe: obj.showWireframe !== false,
              wireframeColor: nfc(obj.wireframeColor ?? 'rgba(245, 245, 247, 0.22)'),
              wireframeWidth: num(obj.wireframeWidth, 0.75),
              ...common3d,
            };
          }
          if (oType === 'ParametricCurve3D') {
            return {
              type: 'ParametricCurve3D',
              ...(obj.preset
                ? { preset: nfc(obj.preset) }
                : { points: typeof obj.getSampledPoints === 'function' ? obj.getSampledPoints().map((p) => (p ? p.map((v) => roundPx(v, 5)) : null)) : [] }),
              tRange: [...(obj.tRange ?? [0, 1])],
              samples: num(obj.samples, 240),
              progress: roundPx(num(obj.progress, 1), 6),
              stroke: nfc(obj.stroke ?? PALETTE.accentAmber),
              strokeWidth: num(obj.strokeWidth, 3),
              depthFade: obj.depthFade !== false,
              ...common3d,
            };
          }
          if (oType === 'Polyhedron3D') {
            return {
              type: 'Polyhedron3D',
              ...(obj.preset
                ? { preset: nfc(obj.preset) }
                : {
                    vertices: Array.isArray(obj._baseVertices) ? obj._baseVertices.map((v) => [...v]) : [],
                    faces: Array.isArray(obj._faces) ? obj._faces.map((f) => [...f]) : [],
                  }),
              radius: roundPx(num(obj.radius, 1.5), 6),
              center: [...(obj.center ?? [0, 0, 0])],
              rotation: [...(obj.rotation ?? [0, 0, 0])],
              explode: roundPx(num(obj.explode, 0), 6),
              fill: obj.fill != null ? nfc(obj.fill) : null,
              ...(obj.pentagonFill != null ? { pentagonFill: nfc(obj.pentagonFill) } : {}),
              stroke: obj.stroke != null ? nfc(obj.stroke) : null,
              strokeWidth: num(obj.strokeWidth, 1.4),
              fillOpacity: roundPx(num(obj.fillOpacity, 0.85), 4),
              backfaceCull: obj.backfaceCull !== false,
              showVertices: Boolean(obj.showVertices),
              vertexColor: nfc(obj.vertexColor ?? PALETTE.accentAmber),
              vertexRadius: num(obj.vertexRadius, 3.5),
              ...common3d,
            };
          }
          return null;
        };
        const serializedObjects3d = Array.isArray(node.objects3d)
          ? node.objects3d.map(serializeObj3d).filter(Boolean)
          : [];
        atomicProps = {
          ...atomicProps,
          width: num(node.width, 920),
          height: num(node.height, 640),
          clipViewport: node.clipViewport !== false,
          ...(node.backgroundColor != null ? { backgroundColor: nfc(node.backgroundColor) } : {}),
          ...(node.borderColor != null ? { borderColor: nfc(node.borderColor) } : {}),
          borderWidth: num(node.borderWidth, 0),
          lightDir: Array.isArray(node.lightDir) ? node.lightDir.map((v) => roundPx(num(v, 0), 6)) : [0.45, -0.55, 0.72],
          ambientLight: roundPx(num(node.ambientLight, 0.4), 4),
          specularStrength: roundPx(num(node.specularStrength, 0.22), 4),
          ...(serializedCam ? { camera3d: serializedCam } : {}),
          objects3d: serializedObjects3d,
        };
      } else if (className === 'NumberLine' || className === 'UnitInterval') {
        atomicProps = {
          ...atomicProps,
          xRange: [...(node.xRange ?? (className === 'UnitInterval' ? [0, 1, 0.2] : [-5, 5, 1]))],
          length: num(node.length, className === 'UnitInterval' ? 600 : 760),
          angle: roundPx(num(node.angle, 0), 6),
          axisScale: nfc(node.axisScale ?? 'linear'),
          logBase: num(node.logBase, 10),
          includeTicks: node.includeTicks !== false,
          includeNumbers: node.includeNumbers !== false,
          includeTip: Boolean(node.includeTip),
          decimalPlaces: node.decimalPlaces !== undefined ? node.decimalPlaces : (className === 'UnitInterval' ? 1 : 0),
          labelDirection: nfc(node.labelDirection ?? 'below'),
          labelBuff: num(node.labelBuff, 10),
          tickSize: num(node.tickSize, 12),
          longerTickMultiple: num(node.longerTickMultiple, 1.6),
          numbersToExclude: [...(node.numbersToExclude ?? [])],
          ...(Array.isArray(node.numbersToInclude) ? { numbersToInclude: [...node.numbersToInclude] } : {}),
          numbersWithElongatedTicks: [...(node.numbersWithElongatedTicks ?? [0])],
          color: nfc(node.color ?? PALETTE.inkMuted),
          tickColor: nfc(node.tickColor ?? PALETTE.inkMuted),
          labelColor: nfc(node.labelColor ?? PALETTE.ink),
          strokeWidth: num(node.strokeWidth, 2),
          tipLength: num(node.tipLength, 12),
          tipWidth: num(node.tipWidth, 8),
          fontSize: num(node.fontSize, 18),
        };
      } else if (className === 'MathGraph' || className === 'DiGraph') {
        const serializedEdges = Array.isArray(node.edges)
          ? node.edges.map((e) => ({
              from: nfc(e.from),
              to: nfc(e.to),
              ...(e.weight !== undefined && e.weight !== 1 ? { weight: num(e.weight, 1) } : (node.showWeights ? { weight: num(e.weight, 1) } : {})),
              ...(e.label != null ? { label: nfc(e.label) } : {}),
            }))
          : [];
        const serializedPos = {};
        if (node.positions && typeof node.positions === 'object') {
          for (const [k, p] of Object.entries(node.positions)) {
            if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
              serializedPos[nfc(k)] = { x: roundPx(p.x, 4), y: roundPx(p.y, 4) };
            }
          }
        }
        atomicProps = {
          ...atomicProps,
          vertices: deepNormalizeStrings(node.vertices ?? []),
          edges: serializedEdges,
          layout: nfc(node.layout ?? 'spring'),
          seed: num(node.seed, 42),
          width: num(node.width, 560),
          height: num(node.height, 400),
          vertexPositions: serializedPos,
          showLabels: node.showLabels !== false,
          showWeights: Boolean(node.showWeights),
          ...(node.root != null ? { root: nfc(node.root) } : {}),
          ...(node.partitions != null ? { partitions: deepNormalizeStrings(node.partitions) } : {}),
          vertexRadius: num(node.vertexRadius, 22),
          vertexFill: nfc(node.vertexFill ?? '#17171D'),
          vertexStroke: nfc(node.vertexStroke ?? PALETTE.inkMuted),
          vertexStrokeWidth: num(node.vertexStrokeWidth, 2),
          edgeColor: nfc(node.edgeColor ?? PALETTE.inkMuted),
          edgeWidth: num(node.edgeWidth, 2),
          activeColor: nfc(node.activeColor ?? PALETTE.accentAmber),
          visitedColor: nfc(node.visitedColor ?? PALETTE.accentSlate),
          labelColor: nfc(node.labelColor ?? PALETTE.inkPure),
          weightColor: nfc(node.weightColor ?? PALETTE.ink),
          fontSize: num(node.fontSize, 16),
          arrowSize: num(node.arrowSize, 11),
          curveOffset: num(node.curveOffset, 22),
        };
      } else if (className === 'SampleSpace') {
        atomicProps = {
          ...atomicProps,
          width: num(node.width, 420),
          height: num(node.height, 420),
          title: nfc(node.title ?? ''),
          showTitle: Boolean(node.showTitle),
          ...(Array.isArray(node.topLabels) ? { topLabels: deepNormalizeStrings(node.topLabels) } : {}),
          ...(Array.isArray(node.leftLabels) ? { leftLabels: deepNormalizeStrings(node.leftLabels) } : {}),
          showPercentages: Boolean(node.showPercentages),
          percentPrecision: num(node.percentPrecision, 1),
          divisionProgress: roundPx(num(node.divisionProgress, 1), 6),
          fill: nfc(node.fill ?? '#121216'),
          stroke: nfc(node.stroke ?? PALETTE.inkMuted),
          strokeWidth: num(node.strokeWidth, 1.5),
          strokeInner: nfc(node.strokeInner ?? '#3F3F46'),
          innerStrokeWidth: num(node.innerStrokeWidth, 1.5),
          labelColor: nfc(node.labelColor ?? PALETTE.inkPure),
          mutedLabelColor: nfc(node.mutedLabelColor ?? PALETTE.inkMuted),
          fontSize: num(node.fontSize, 18),
          tree: deepNormalizeStrings(node.tree ?? null),
        };
      } else if (className === 'Angle') {
        atomicProps = {
          ...atomicProps,
          vertex: { x: roundPx(num(node.vertex?.x, 0), 4), y: roundPx(num(node.vertex?.y, 0), 4) },
          p1: { x: roundPx(num(node.p1?.x, 80), 4), y: roundPx(num(node.p1?.y, 0), 4) },
          p2: { x: roundPx(num(node.p2?.x, 0), 4), y: roundPx(num(node.p2?.y, -80), 4) },
          radius: num(node.radius, 42),
          otherAngle: Boolean(node.otherAngle),
          dot: Boolean(node.dot),
          dotRadius: num(node.dotRadius, 3.5),
          ...(node.label != null ? { label: nfc(node.label) } : {}),
          labelRadius: num(node.labelRadius, num(node.radius, 42) + 22),
          labelColor: nfc(node.labelColor ?? PALETTE.ink),
          fontSize: num(node.fontSize, 18),
          stroke: node.stroke != null ? nfc(node.stroke) : null,
          strokeWidth: num(node.strokeWidth, 2),
          ...(node.fill != null ? { fill: nfc(node.fill) } : {}),
          fillOpacity: roundPx(num(node.fillOpacity, 0.2), 4),
          samples: num(node.samples, 36),
        };
      } else if (className === 'RightAngle') {
        atomicProps = {
          ...atomicProps,
          vertex: node.meta?.vertex ? { x: roundPx(num(node.meta.vertex.x, 0), 4), y: roundPx(num(node.meta.vertex.y, 0), 4) } : { x: 0, y: 0 },
          p1: node.meta?.p1 ? { x: roundPx(num(node.meta.p1.x, 80), 4), y: roundPx(num(node.meta.p1.y, 0), 4) } : { x: 80, y: 0 },
          p2: node.meta?.p2 ? { x: roundPx(num(node.meta.p2.x, 0), 4), y: roundPx(num(node.meta.p2.y, -80), 4) } : { x: 0, y: -80 },
          length: num(node.meta?.length, 22),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.accentAmber,
          strokeWidth: num(node.strokeWidth, 2),
          ...(node.fill != null ? { fill: nfc(node.fill) } : {}),
        };
      } else if (className === 'ArcBetweenPoints') {
        atomicProps = {
          ...atomicProps,
          start: node.meta?.start ? { x: roundPx(num(node.meta.start.x, -80), 4), y: roundPx(num(node.meta.start.y, 0), 4) } : { x: -80, y: 0 },
          end: node.meta?.end ? { x: roundPx(num(node.meta.end.x, 80), 4), y: roundPx(num(node.meta.end.y, 0), 4) } : { x: 80, y: 0 },
          angle: roundPx(num(node.meta?.angle, Math.PI / 3), 6),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.inkPure,
          strokeWidth: num(node.strokeWidth, 2.2),
          ...(node.fill != null ? { fill: nfc(node.fill) } : {}),
        };
      } else if (className === 'Sector') {
        atomicProps = {
          ...atomicProps,
          outerRadius: num(node.meta?.outerRadius, 100),
          innerRadius: num(node.meta?.innerRadius, 0),
          startAngle: roundPx(num(node.meta?.startAngle, 0), 6),
          angle: roundPx(num(node.meta?.angle, Math.PI / 2), 6),
          fill: node.fill != null ? nfc(node.fill) : null,
          fillOpacity: roundPx(num(node.fillOpacity, 0.55), 4),
          stroke: node.stroke != null ? nfc(node.stroke) : null,
          strokeWidth: num(node.strokeWidth, 2),
        };
      } else if (className === 'Annulus') {
        atomicProps = {
          ...atomicProps,
          innerRadius: num(node.innerRadius ?? node.meta?.innerRadius, 50),
          outerRadius: num(node.outerRadius ?? node.meta?.outerRadius, 100),
          fill: node.fill != null ? nfc(node.fill) : null,
          fillOpacity: roundPx(num(node.fillOpacity, 0.35), 4),
          stroke: node.stroke != null ? nfc(node.stroke) : null,
          strokeWidth: num(node.strokeWidth, 2),
        };
      } else if (className === 'RegularPolygon') {
        atomicProps = {
          ...atomicProps,
          n: num(node.n ?? node.meta?.n, 6),
          radius: num(node.radius ?? node.meta?.radius, 90),
          startAngle: roundPx(num(node.startAngle ?? node.meta?.startAngle, -Math.PI / 2), 6),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.inkPure,
          strokeWidth: num(node.strokeWidth, 2.2),
          ...(node.fill != null ? { fill: nfc(node.fill) } : {}),
          fillOpacity: roundPx(num(node.fillOpacity, 1), 4),
        };
      } else if (className === 'StarPolygon') {
        atomicProps = {
          ...atomicProps,
          n: num(node.n ?? node.meta?.n, 5),
          outerRadius: num(node.outerRadius ?? node.meta?.outerRadius, 100),
          innerRadius: num(node.innerRadius ?? node.meta?.innerRadius, 45),
          startAngle: roundPx(num(node.startAngle ?? node.meta?.startAngle, -Math.PI / 2), 6),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.accentAmber,
          strokeWidth: num(node.strokeWidth, 2.2),
          ...(node.fill != null ? { fill: nfc(node.fill) } : {}),
          fillOpacity: roundPx(num(node.fillOpacity, 1), 4),
        };
      } else if (className === 'DashedLine') {
        atomicProps = {
          ...atomicProps,
          start: node.meta?.start ? { x: roundPx(num(node.meta.start.x, -80), 4), y: roundPx(num(node.meta.start.y, 0), 4) } : { x: -80, y: 0 },
          end: node.meta?.end ? { x: roundPx(num(node.meta.end.x, 80), 4), y: roundPx(num(node.meta.end.y, 0), 4) } : { x: 80, y: 0 },
          dashLength: num(node.meta?.dashLength, 14),
          dashedRatio: roundPx(num(node.meta?.dashedRatio, 0.5), 4),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.inkMuted,
          strokeWidth: num(node.strokeWidth, 2),
        };
      } else if (className === 'BraceBetweenPoints') {
        atomicProps = {
          ...atomicProps,
          p1: { x: roundPx(num(node.p1?.x, -100), 4), y: roundPx(num(node.p1?.y, 0), 4) },
          p2: { x: roundPx(num(node.p2?.x, 100), 4), y: roundPx(num(node.p2?.y, 0), 4) },
          buff: num(node.buff, 10),
          direction: node.direction === -1 ? -1 : 1,
          sharpness: num(node.sharpness, 1.4),
          depth: num(node.depth, 18),
          ...(node.label != null ? { label: nfc(node.label) } : {}),
          labelBuff: num(node.labelBuff, 14),
          stroke: node.stroke != null ? nfc(node.stroke) : PALETTE.inkMuted,
          strokeWidth: num(node.strokeWidth, 2),
          labelColor: nfc(node.labelColor ?? PALETTE.ink),
          fontSize: num(node.fontSize, 20),
        };
      } else if (className === 'LinearTransformGrid') {
        atomicProps = {
          ...atomicProps,
          width: num(node.width, 760),
          height: num(node.height, 560),
          xRange: [...(node.xRange ?? [-4, 4, 1])],
          yRange: [...(node.yRange ?? [-3, 3, 1])],
          ...(Array.isArray(node.matrices)
            ? { matrices: deepNormalizeStrings(node.matrices) }
            : { matrix: [...(node.matrix ?? [1, 0, 0, 1])] }),
          interpolation: nfc(node.interpolation ?? 'linear'),
          allowSingular: Boolean(node.allowSingular),
          progress: roundPx(num(node.progress, 1), 6),
          showBackgroundGrid: node.showBackgroundGrid !== false,
          showAxes: node.showAxes !== false,
          showBasisVectors: node.showBasisVectors !== false,
          showBasisLabels: node.showBasisLabels !== false,
          clipGrid: node.clipGrid !== false,
          showEigenvectors: Boolean(node.showEigenvectors),
          showEigenlines: Boolean(node.showEigenlines),
          eigenColor: nfc(node.eigenColor ?? PALETTE.ink),
          eigenLineColor: nfc(node.eigenLineColor ?? 'rgba(161, 161, 170, 0.55)'),
          showDeterminantArea: Boolean(node.showDeterminantArea),
          showDeterminantLabel: Boolean(node.showDeterminantLabel),
          detPositiveFill: nfc(node.detPositiveFill ?? 'rgba(234, 179, 8, 0.20)'),
          detPositiveStroke: nfc(node.detPositiveStroke ?? PALETTE.accentAmber),
          detNegativeFill: nfc(node.detNegativeFill ?? 'rgba(96, 165, 250, 0.20)'),
          detNegativeStroke: nfc(node.detNegativeStroke ?? PALETTE.accentSlate),
          vectors: deepNormalizeStrings(node.vectors ?? []),
          regions: deepNormalizeStrings(node.regions ?? []),
          backgroundGridColor: nfc(node.backgroundGridColor ?? 'rgba(39, 39, 42, 0.55)'),
          transformedGridColor: nfc(node.transformedGridColor ?? 'rgba(96, 165, 250, 0.45)'),
          axisColor: nfc(node.axisColor ?? PALETTE.inkMuted),
          basisIColor: nfc(node.basisIColor ?? PALETTE.accentAmber),
          basisJColor: nfc(node.basisJColor ?? PALETTE.accentSlate),
          fontSize: num(node.fontSize, 18),
        };
      } else if (className === 'FourierEpicycles') {
        let serPoints = Array.isArray(atomicProps.points) ? atomicProps.points : null;
        if (!serPoints && typeof node.getTipPosition === 'function') {
          const nPts = Math.max(64, Math.ceil(num(node.maxHarmonics, 32)));
          serPoints = [];
          for (let i = 0; i < nPts; i++) {
            const tp = node.getTipPosition(i / nPts, node.maxHarmonics);
            serPoints.push({ x: roundPx(tp.x, 4), y: roundPx(tp.y, 4) });
          }
        }
        atomicProps = {
          ...atomicProps,
          points: serPoints ?? [{ x: 100, y: 0 }, { x: 0, y: 100 }, { x: -100, y: 0 }, { x: 0, y: -100 }],
          maxHarmonics: num(node.maxHarmonics, 32),
          numHarmonics: num(node.numHarmonics, 16),
          progress: roundPx(num(node.progress, 0.85), 6),
          showCircles: node.showCircles !== false,
          showArms: node.showArms !== false,
          showTrace: node.showTrace !== false,
          traceSamples: num(node.traceSamples, 240),
          circleColor: nfc(node.circleColor ?? 'rgba(96, 165, 250, 0.35)'),
          armColor: nfc(node.armColor ?? PALETTE.inkMuted),
          traceColor: nfc(node.traceColor ?? PALETTE.accentAmber),
          tipColor: nfc(node.tipColor ?? PALETTE.accentAmber),
          circleWidth: num(node.circleWidth, 1.1),
          armWidth: num(node.armWidth, 1.5),
          traceWidth: num(node.traceWidth, 2.6),
          tipRadius: num(node.tipRadius, 4.5),
        };
      }
      if (WAVE8_OFFCENTER_BOUNDS_TYPES.has(className)) {
        const w8Lb = typeof node.getLocalBounds === 'function'
          ? node.getLocalBounds()
          : { x: 0, y: 0, width: 0, height: 0 };
        const w8Mat = getNodeWorldMatrix(node);
        const { sx: w8Sx, sy: w8Sy } = decomposeWorldMatrix(w8Mat, node);
        const lbcX = roundPx((num(w8Lb.x, 0) + num(w8Lb.width, 0) * 0.5) * w8Sx, 6);
        const lbcY = roundPx((num(w8Lb.y, 0) + num(w8Lb.height, 0) * 0.5) * w8Sy, 6);
        if (Math.abs(lbcX) > 1e-6 || Math.abs(lbcY) > 1e-6) {
          atomicProps._localBoundsCenter = { x: lbcX, y: lbcY };
        }
      }
      cwOut.props = atomicProps;
      builtEl = {
        ...baseEl,
        type: 'rectangle',
        strokeColor: nfc(node.color ?? node.stroke ?? node.accentColor ?? PALETTE.ink),
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 1.5,
        strokeStyle: 'solid',
        roughness: 0,
        roundness: null,
      };
    } else {
      builtEl = {
        ...baseEl,
        type: 'rectangle',
        strokeColor: nfc(node.color ?? node.stroke ?? PALETTE.ink),
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 1.5,
        strokeStyle: 'solid',
        roughness: 0,
        roundness: null,
      };
    }

    if (includeMeta) {
      builtEl.customData = {
        fremion: normalizeFremionMeta(cwOut),
      };
    }

    elements.push(builtEl);

    if (Array.isArray(node.children) && node.children.length > 0 && !ATOMIC_COMPOSITE_TYPES.has(className)) {
      for (const child of node.children) {
        convertNode(child, frameOffset);
      }
    }
  };

  if (Array.isArray(stage.root.children)) {
    for (const child of stage.root.children) {
      convertNode(child, null);
    }
  }
  if (includeHud && stage.hud && Array.isArray(stage.hud.children)) {
    for (const child of stage.hud.children) {
      convertNode(child, null, true);
    }
  }

  const appState = {
    gridSize: null,
    viewBackgroundColor: stage.bg ?? PALETTE.bg,
    theme: 'dark',
  };
  if (includeMeta && stage.meta?.fremionBrief) {
    appState.fremionBrief = deepNormalizeStrings(stage.meta.fremionBrief);
  }
  if (includeMeta && stage.meta?.fremionSpatialWorld) {
    appState.fremionSpatialWorld = deepNormalizeStrings(stage.meta.fremionSpatialWorld);
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements,
    appState,
    files,
  };
}

function segmentsToLocalPoints(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const raw = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!Array.isArray(seg) || seg.length < 4) continue;
    const p0 = seg[0];
    const c1 = seg[1];
    const c2 = seg[2];
    const p1 = seg[3];
    if (!p0 || !p1) continue;
    const x0 = num(p0.x, 0);
    const y0 = num(p0.y, 0);
    const x1 = num(p1.x, 0);
    const y1 = num(p1.y, 0);
    const prev = raw.length > 0 ? raw[raw.length - 1] : null;
    if (!prev || Math.hypot(x0 - prev.x, y0 - prev.y) > 1e-4) {
      raw.push({ x: x0, y: y0 });
    }
    if (c1 && c2) {
      const cx1 = num(c1.x, x0);
      const cy1 = num(c1.y, y0);
      const cx2 = num(c2.x, x1);
      const cy2 = num(c2.y, y1);
      const mx = (x0 + 3 * cx1 + 3 * cx2 + x1) / 8;
      const my = (y0 + 3 * cy1 + 3 * cy2 + y1) / 8;
      const lx = (x0 + x1) * 0.5;
      const ly = (y0 + y1) * 0.5;
      if (Math.hypot(mx - lx, my - ly) > 1e-2) {
        raw.push({ x: mx, y: my });
      }
    }
    raw.push({ x: x1, y: y1 });
  }
  return raw;
}

function fmtNum(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(roundPx(n, 6));
}

/**
 * Generate a deterministic, browser-safe ESM Scene module implementing Interface Contract 1
 * from a SceneBlueprint returned by `excalidrawToSceneSpec()`.
 */
export function generateSceneModule(blueprint, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) {
    throw new ExcalidrawCodecError('generateSceneModule requires a valid SceneBlueprint object');
  }
  if (!Array.isArray(blueprint.nodes)) {
    throw new ExcalidrawCodecError('generateSceneModule requires blueprint.nodes to be an array');
  }

  const id = nfc(blueprint.id || 'excalidraw_scene');
  const width = Math.max(1, Math.round(num(blueprint.width, LAYOUT.width)));
  const height = Math.max(1, Math.round(num(blueprint.height, LAYOUT.height)));
  const fps = Math.max(1, Math.round(num(blueprint.fps, LAYOUT.fps)));
  const durationInFrames = Math.max(1, Math.round(num(blueprint.durationInFrames, fps)));
  const durationSec = roundPx(durationInFrames / fps, 6);

  const explicitImport = opts.importFrom ?? opts.sdkImportPath ?? null;
  const hasSpatialWorld = Boolean(blueprint.spatialWorld && typeof blueprint.spatialWorld === 'object');
  const hasSpatialJourney = Boolean(
    hasSpatialWorld && Array.isArray(blueprint.spatialWorld.waypoints) && blueprint.spatialWorld.waypoints.length > 0
  );

  const lines = [];
  if (explicitImport) {
    const journeyImport = hasSpatialJourney ? ', CameraJourney' : '';
    lines.push(
      `import { PALETTE, LAYOUT, Group, TextNode, MathExpr, VectorPath, HighlightBox, Underbrace, VectorArrow, CrossOut, Callout, ArchivalMedia, TimelineRuler, LinearTransformGrid, ComplexPlane, COMPLEX_MAPS, MatrixNode, Camera3D, Viewport3D, moveCamera, ThreeDAxes, Vector3D, Arrow3D, Plane3D, TangentPlane3D, LinearTransform3D, SURFACE_PRESETS, ParametricSurface3D, ParametricCurve3D, Polyhedron3D, NumberLine, UnitInterval, Angle, RightAngle, ArcBetweenPoints, Sector, Annulus, RegularPolygon, StarPolygon, DashedLine, BraceBetweenPoints, MathGraph, DiGraph, FourierEpicycles, SampleSpace, Molecule2D, VectorField2D, WaveOptics, Iso3D, DataSeries, GeoMap2D, SystemArchitecture, StickCharacterRig, InkStroke, TransformMatchingMath, CodeBlock, MorphShape, ImpactFrameFX, ShutterMotionBlur, ZoomedLens, ShowPassingFlash, EditorialCallout, LowerThird, CitationBadge, SourceWatermark, SvgIcon, SubtitleTrack, PhysicsWorld2D${journeyImport} } from ${JSON.stringify(explicitImport)};`
    );
  } else {
    const paletteUrl = new URL('../core/palette.js', import.meta.url).href;
    const nodeUrl = new URL('../core/node.js', import.meta.url).href;
    const textUrl = new URL('../primitives/text-node.js', import.meta.url).href;
    const mathUrl = new URL('../primitives/math-expr.js', import.meta.url).href;
    const pathUrl = new URL('../primitives/vector-path.js', import.meta.url).href;
    const annUrl = new URL('../primitives/annotations.js', import.meta.url).href;
    const mediaUrl = new URL('../primitives/archival-media.js', import.meta.url).href;
    const rulerUrl = new URL('../primitives/timeline-ruler.js', import.meta.url).href;
    const axesUrl = new URL('../primitives/axes.js', import.meta.url).href;
    const complexUrl = new URL('../primitives/complex-plane.js', import.meta.url).href;
    const matrixUrl = new URL('../primitives/matrix-node.js', import.meta.url).href;
    const cam3dUrl = new URL('../primitives/camera-3d.js', import.meta.url).href;
    const axes3dUrl = new URL('../primitives/three-d-axes.js', import.meta.url).href;
    const surf3dUrl = new URL('../primitives/surfaces-3d.js', import.meta.url).href;
    const numLineUrl = new URL('../primitives/number-line.js', import.meta.url).href;
    const geomKitUrl = new URL('../primitives/geometry-kit.js', import.meta.url).href;
    const graphUrl = new URL('../primitives/math-graph.js', import.meta.url).href;
    const calcKitUrl = new URL('../primitives/calculus-kit.js', import.meta.url).href;
    const sampleSpaceUrl = new URL('../primitives/sample-space.js', import.meta.url).href;
    const molUrl = new URL('../primitives/molecule-2d.js', import.meta.url).href;
    const vfUrl = new URL('../primitives/vector-field-2d.js', import.meta.url).href;
    const woUrl = new URL('../primitives/wave-optics.js', import.meta.url).href;
    const isoUrl = new URL('../primitives/iso3d.js', import.meta.url).href;
    const dsUrl = new URL('../primitives/data-series.js', import.meta.url).href;
    const geoUrl = new URL('../primitives/geo-map-2d.js', import.meta.url).href;
    const sysUrl = new URL('../primitives/system-architecture.js', import.meta.url).href;
    const rigUrl = new URL('../primitives/stick-character-rig.js', import.meta.url).href;
    const inkUrl = new URL('../primitives/ink-stroke.js', import.meta.url).href;
    const tmathUrl = new URL('../primitives/transform-matching-math.js', import.meta.url).href;
    const codeUrl = new URL('../primitives/code-block.js', import.meta.url).href;
    const morphUrl = new URL('../primitives/contour-morph.js', import.meta.url).href;
    const opticsUrl = new URL('../primitives/cinema-optics.js', import.meta.url).href;
    const editorialUrl = new URL('../primitives/editorial-kit.js', import.meta.url).href;
    const subtitleUrl = new URL('../primitives/subtitle-track.js', import.meta.url).href;
    const physicsUrl = new URL('../sim/physics-world-2d.js', import.meta.url).href;

    lines.push(`import { PALETTE, LAYOUT } from ${JSON.stringify(paletteUrl)};`);
    lines.push(`import { Group } from ${JSON.stringify(nodeUrl)};`);
    lines.push(`import { TextNode } from ${JSON.stringify(textUrl)};`);
    lines.push(`import { MathExpr } from ${JSON.stringify(mathUrl)};`);
    lines.push(`import { VectorPath } from ${JSON.stringify(pathUrl)};`);
    lines.push(`import { HighlightBox, Underbrace, VectorArrow, CrossOut, Callout } from ${JSON.stringify(annUrl)};`);
    lines.push(`import { ArchivalMedia } from ${JSON.stringify(mediaUrl)};`);
    lines.push(`import { TimelineRuler } from ${JSON.stringify(rulerUrl)};`);
    lines.push(`import { LinearTransformGrid } from ${JSON.stringify(axesUrl)};`);
    lines.push(`import { ComplexPlane, COMPLEX_MAPS } from ${JSON.stringify(complexUrl)};`);
    lines.push(`import { MatrixNode } from ${JSON.stringify(matrixUrl)};`);
    lines.push(`import { Camera3D, Viewport3D, moveCamera } from ${JSON.stringify(cam3dUrl)};`);
    lines.push(`import { ThreeDAxes, Vector3D, Arrow3D, Plane3D, TangentPlane3D, LinearTransform3D } from ${JSON.stringify(axes3dUrl)};`);
    lines.push(`import { SURFACE_PRESETS, ParametricSurface3D, ParametricCurve3D, Polyhedron3D } from ${JSON.stringify(surf3dUrl)};`);
    lines.push(`import { NumberLine, UnitInterval } from ${JSON.stringify(numLineUrl)};`);
    lines.push(`import { Angle, RightAngle, ArcBetweenPoints, Sector, Annulus, RegularPolygon, StarPolygon, DashedLine, BraceBetweenPoints } from ${JSON.stringify(geomKitUrl)};`);
    lines.push(`import { MathGraph, DiGraph } from ${JSON.stringify(graphUrl)};`);
    lines.push(`import { FourierEpicycles } from ${JSON.stringify(calcKitUrl)};`);
    lines.push(`import { SampleSpace } from ${JSON.stringify(sampleSpaceUrl)};`);
    lines.push(`import { Molecule2D } from ${JSON.stringify(molUrl)};`);
    lines.push(`import { VectorField2D } from ${JSON.stringify(vfUrl)};`);
    lines.push(`import { WaveOptics } from ${JSON.stringify(woUrl)};`);
    lines.push(`import { Iso3D } from ${JSON.stringify(isoUrl)};`);
    lines.push(`import { DataSeries } from ${JSON.stringify(dsUrl)};`);
    lines.push(`import { GeoMap2D } from ${JSON.stringify(geoUrl)};`);
    lines.push(`import { SystemArchitecture } from ${JSON.stringify(sysUrl)};`);
    lines.push(`import { StickCharacterRig } from ${JSON.stringify(rigUrl)};`);
    lines.push(`import { InkStroke } from ${JSON.stringify(inkUrl)};`);
    lines.push(`import { TransformMatchingMath } from ${JSON.stringify(tmathUrl)};`);
    lines.push(`import { CodeBlock } from ${JSON.stringify(codeUrl)};`);
    lines.push(`import { MorphShape } from ${JSON.stringify(morphUrl)};`);
    lines.push(`import { ImpactFrameFX, ShutterMotionBlur, ZoomedLens, ShowPassingFlash } from ${JSON.stringify(opticsUrl)};`);
    lines.push(`import { EditorialCallout, LowerThird, CitationBadge, SourceWatermark, SvgIcon } from ${JSON.stringify(editorialUrl)};`);
    lines.push(`import { SubtitleTrack } from ${JSON.stringify(subtitleUrl)};`);
    lines.push(`import { PhysicsWorld2D } from ${JSON.stringify(physicsUrl)};`);
    if (hasSpatialJourney) {
      const spatialWorldUrl = new URL('../director/spatial-world.js', import.meta.url).href;
      lines.push(`import { CameraJourney } from ${JSON.stringify(spatialWorldUrl)};`);
    }
  }

  lines.push('');
  lines.push(`export const id = ${JSON.stringify(id)};`);
  lines.push(`export const width = ${width};`);
  lines.push(`export const height = ${height};`);
  lines.push(`export const fps = ${fps};`);
  lines.push(`export const durationInFrames = ${durationInFrames};`);
  lines.push('export const defaultProps = {};');
  lines.push('');
  lines.push('export async function setup(ctx) {');
  lines.push('  const { stage, camera, timeline, renderGate } = ctx;');
  if (blueprint.backgroundColor && blueprint.backgroundColor !== PALETTE.bg) {
    lines.push(`  stage.bg = ${JSON.stringify(nfc(blueprint.backgroundColor))};`);
  }

  const emittedBeatSfx = new Set();
  const hasBrief = Boolean(blueprint.brief && typeof blueprint.brief === 'object');
  if (hasBrief) {
    const cleanBrief = deepNormalizeStrings(blueprint.brief);
    lines.push(`  const brief = ${JSON.stringify(cleanBrief)};`);
    lines.push('  stage.meta = { ...(stage.meta || {}), fremionBrief: brief };');
    lines.push('  timeline.loadBeats(brief);');
  }

  const usedVars = new Set(['stage', 'camera', 'timeline', 'renderGate', 'brief', 'ruler', 'spatialWorld', 'cameraJourney']);
  const allocVar = (prefix, rawId) => {
    let candidate = `${prefix}_${sanitizeId(rawId, 'item')}`;
    if (!usedVars.has(candidate)) {
      usedVars.add(candidate);
      return candidate;
    }
    let idx = 2;
    while (usedVars.has(`${candidate}_${idx}`)) idx++;
    candidate = `${candidate}_${idx}`;
    usedVars.add(candidate);
    return candidate;
  };

  const frameVarByExId = new Map();
  const frameZoneByExId = new Map();
  const nodeVarById = new Map();
  const deferredBindings = [];
  // Emit frame Groups first so child nodes can attach if needed
  for (const node of blueprint.nodes) {
    if (node.nodeType !== 'Group') continue;
    const varName = allocVar('grp', node.id);
    if (node.excalidrawId) frameVarByExId.set(node.excalidrawId, varName);
    const zoneId = node.meta?.spatialZone ?? node.fremion?.spatialZone ?? (node.fremion?.worldFrame ? node.id : null);
    if (node.excalidrawId && zoneId != null) {
      frameZoneByExId.set(node.excalidrawId, nfc(zoneId));
    }
    const metaObj = {
      ...(node.meta ?? {}),
      ...(zoneId != null ? { spatialZone: nfc(zoneId) } : {}),
      ...(node.fremion ? { fremion: node.fremion } : {}),
      ...(node.excalidraw ? { excalidraw: node.excalidraw } : {}),
    };
    lines.push(
      `  const ${varName} = new Group(${JSON.stringify({
        id: nfc(node.id),
        x: num(node.x, 0),
        y: num(node.y, 0),
        rotation: num(node.rotation, 0),
        opacity: num(node.opacity, 1),
        meta: metaObj,
      })});`
    );
    lines.push(`  stage.add(${varName});`);
  }

  for (const node of blueprint.nodes) {
    if (node.nodeType === 'Group') continue;
    const varName = allocVar('node', node.id);
    const cw = node.fremion ?? null;
    const initialOpacity = cw?.initialOpacity !== undefined
      ? clamp(num(cw.initialOpacity, 1), 0, 1)
      : clamp(num(node.opacity, 1), 0, 1);

    const inheritedZone = node.meta?.spatialZone ?? cw?.spatialZone ?? (node.frameId ? frameZoneByExId.get(node.frameId) : null);
    const metaObj = {
      ...(node.meta ?? {}),
      ...(inheritedZone != null ? { spatialZone: nfc(inheritedZone) } : {}),
      ...(cw ? { fremion: cw } : {}),
      ...(node.excalidraw ? { excalidraw: node.excalidraw } : {}),
    };

    const common = {
      id: nfc(node.id),
      x: roundPx(num(node.x, 0)),
      y: roundPx(num(node.y, 0)),
      rotation: roundPx(num(node.rotation, 0), 6),
      opacity: roundPx(initialOpacity, 6),
      meta: metaObj,
    };

    if (node.nodeType === 'HighlightBox') {
      const opts = {
        ...common,
        width: roundPx(num(node.props?.width ?? node.width, 160)),
        height: roundPx(num(node.props?.height ?? node.height, 60)),
        color: nfc(node.props?.color ?? PALETTE.accentAmber),
        strokeWidth: roundPx(num(node.props?.strokeWidth, 1.5)),
        fill: node.props?.fill ? nfc(node.props.fill) : null,
        fillOpacity: roundPx(num(node.props?.fillOpacity, 0.12), 4),
        radius: roundPx(num(node.props?.radius, 4)),
      };
      lines.push(`  const ${varName} = new HighlightBox(${JSON.stringify(opts)});`);
    } else if (node.nodeType === 'MathExpr') {
      const opts = {
        ...common,
        latex: nfc(node.props?.latex ?? node.latex ?? ''),
        displayMode: node.props?.displayMode !== undefined ? Boolean(node.props.displayMode) : true,
        fontSize: roundPx(num(node.props?.fontSize, 36)),
        color: nfc(node.props?.color ?? PALETTE.inkPure),
        throwOnError: false,
      };
      lines.push(`  const ${varName} = new MathExpr({ ...${JSON.stringify(opts)}, renderGate });`);
    } else if (node.nodeType === 'TextNode') {
      const opts = {
        ...common,
        text: nfc(node.props?.text ?? node.text ?? ''),
        ...(node.props?.richText ? { richText: true } : {}),
        ...(Array.isArray(node.props?.spans) ? { spans: deepNormalizeStrings(node.props.spans) } : {}),
        fontSize: roundPx(num(node.props?.fontSize, 36)),
        fontFamily: nfc(node.props?.fontFamily ?? 'sans'),
        color: nfc(node.props?.color ?? PALETTE.inkPure),
        align: nfc(node.props?.align ?? 'center'),
        verticalAlign: nfc(node.props?.verticalAlign ?? 'middle'),
      };
      lines.push(`  const ${varName} = new TextNode({ ...${JSON.stringify(opts)}, renderGate });`);
    } else if (node.nodeType === 'VectorArrow') {
      const opts = {
        ...common,
        from: node.props?.from ?? { x: -60, y: 0 },
        to: node.props?.to ?? { x: 60, y: 0 },
        ...(node.props?.controlPoint ? { controlPoint: node.props.controlPoint } : {}),
        color: nfc(node.props?.color ?? PALETTE.ink),
        strokeWidth: roundPx(num(node.props?.strokeWidth, 2)),
      };
      lines.push(`  const ${varName} = new VectorArrow(${JSON.stringify(opts)});`);
    } else if (node.nodeType === 'ArchivalMedia') {
      const opts = {
        ...common,
        src: nfc(node.props?.src ?? node.src ?? ''),
        width: roundPx(num(node.props?.width ?? node.width, 640)),
        height: roundPx(num(node.props?.height ?? node.height, 480)),
        grayscale: node.props?.grayscale !== undefined ? Boolean(node.props.grayscale) : true,
        vignette: node.props?.vignette !== undefined ? Boolean(node.props.vignette) : true,
      };
      lines.push(`  const ${varName} = new ArchivalMedia({ ...${JSON.stringify(opts)}, renderGate });`);
    } else if (node.nodeType === 'VectorPath') {
      const shape = node.props?.shape ?? node.shape ?? 'rectangle';
      const w = roundPx(num(node.props?.width ?? node.width, 100));
      const h = roundPx(num(node.props?.height ?? node.height, 100));
      const styleOpts = {
        ...common,
        stroke: nfc(node.props?.stroke ?? PALETTE.ink),
        strokeWidth: roundPx(num(node.props?.strokeWidth, 2)),
        fill: node.props?.fill ? nfc(node.props.fill) : null,
        fillOpacity: roundPx(num(node.props?.fillOpacity, 0), 4),
      };

      if (shape === 'rectangle') {
        const rectOpts = { ...styleOpts, rx: roundPx(num(node.props?.rx, 0)) };
        lines.push(`  const ${varName} = VectorPath.rect(${fmtNum(-w * 0.5)}, ${fmtNum(-h * 0.5)}, ${fmtNum(w)}, ${fmtNum(h)}, ${JSON.stringify(rectOpts)});`);
      } else if (shape === 'ellipse') {
        const rx = w * 0.5;
        const ry = h * 0.5;
        const k = 0.5522847498;
        // Clean 4-quadrant ellipse cubics:
        const ellipseSegs = [
          [{ x: roundPx(rx), y: 0 }, { x: roundPx(rx), y: roundPx(ry * k) }, { x: roundPx(rx * k), y: roundPx(ry) }, { x: 0, y: roundPx(ry) }],
          [{ x: 0, y: roundPx(ry) }, { x: roundPx(-rx * k), y: roundPx(ry) }, { x: roundPx(-rx), y: roundPx(ry * k) }, { x: roundPx(-rx), y: 0 }],
          [{ x: roundPx(-rx), y: 0 }, { x: roundPx(-rx), y: roundPx(-ry * k) }, { x: roundPx(-rx * k), y: roundPx(-ry) }, { x: 0, y: roundPx(-ry) }],
          [{ x: 0, y: roundPx(-ry) }, { x: roundPx(rx * k), y: roundPx(-ry) }, { x: roundPx(rx), y: roundPx(-ry * k) }, { x: roundPx(rx), y: 0 }],
        ];
        lines.push(`  const ${varName} = new VectorPath({ ...${JSON.stringify(styleOpts)}, segments: ${JSON.stringify(ellipseSegs)}, subpathBreaks: [0], closedSubpaths: [true] });`);
      } else if (shape === 'diamond') {
        const pts = [
          { x: 0, y: roundPx(-h * 0.5) },
          { x: roundPx(w * 0.5), y: 0 },
          { x: 0, y: roundPx(h * 0.5) },
          { x: roundPx(-w * 0.5), y: 0 },
        ];
        lines.push(`  const ${varName} = VectorPath.fromPoints(${JSON.stringify(pts)}, { ...${JSON.stringify(styleOpts)}, closed: true });`);
      } else if (shape === 'line') {
        const pts = node.props?.points ?? [{ x: -50, y: 0 }, { x: 50, y: 0 }];
        const isClosed = Boolean(node.props?.closed);
        lines.push(`  const ${varName} = VectorPath.fromPoints(${JSON.stringify(pts)}, { ...${JSON.stringify(styleOpts)}, closed: ${isClosed} });`);
      } else {
        // freedraw
        const segs = node.props?.segments ?? [];
        const breaks = Array.isArray(node.props?.subpathBreaks)
          ? node.props.subpathBreaks
          : (segs.length > 0 ? [0] : []);
        const closedSubs = Array.isArray(node.props?.closedSubpaths)
          ? node.props.closedSubpaths
          : (segs.length > 0 ? [Boolean(node.props?.closed)] : []);
        lines.push(`  const ${varName} = new VectorPath({ ...${JSON.stringify(styleOpts)}, segments: ${JSON.stringify(segs)}, subpathBreaks: ${JSON.stringify(breaks)}, closedSubpaths: ${JSON.stringify(closedSubs)} });`);
      }
    } else if (node.nodeType === 'Molecule2D') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new Molecule2D(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'VectorField2D') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new VectorField2D({ fn: (x, y) => ({ vx: -y, vy: x }), ...${JSON.stringify(atomicOpts)} });`);
    } else if (node.nodeType === 'WaveOptics') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new WaveOptics(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'Iso3D') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new Iso3D(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'DataSeries') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new DataSeries(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'GeoMap2D') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new GeoMap2D({ ...${JSON.stringify(atomicOpts)}, renderGate });`);
    } else if (node.nodeType === 'SystemArchitecture') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new SystemArchitecture(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'StickCharacterRig') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new StickCharacterRig(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'InkStroke') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new InkStroke(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'CodeBlock') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new CodeBlock(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'TransformMatchingMath') {
      const rawProps = node.props ?? {};
      const {
        source: rawSourceProp,
        target: rawTargetProp,
        sourceSubstringsToIsolate,
        targetSubstringsToIsolate,
        sourceColor,
        targetColor,
        sourcePartColors,
        targetPartColors,
        sourcePartStyles,
        targetPartStyles,
        ...restProps
      } = rawProps;
      const baseColor = restProps.color ?? PALETTE.inkPure;
      const hasDistinctColors = Boolean(
        (sourceColor && sourceColor !== baseColor)
        || (targetColor && targetColor !== baseColor)
        || (sourceColor && targetColor && sourceColor !== targetColor)
      );
      const hasNonEmptyObj = (obj) => Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
      const hasRichSource = hasDistinctColors
        || (Array.isArray(sourceSubstringsToIsolate) && sourceSubstringsToIsolate.length > 0)
        || hasNonEmptyObj(sourcePartColors)
        || hasNonEmptyObj(sourcePartStyles);
      const hasRichTarget = hasDistinctColors
        || (Array.isArray(targetSubstringsToIsolate) && targetSubstringsToIsolate.length > 0)
        || hasNonEmptyObj(targetPartColors)
        || hasNonEmptyObj(targetPartStyles);

      const atomicOpts = {
        ...restProps,
        ...common,
      };
      if (hasDistinctColors) {
        delete atomicOpts.color;
      }

      if (hasRichSource || hasRichTarget) {
        const buildExprCode = (latexVal, exprColor, subs, pColors, pStyles) => {
          const exprOpts = {
            latex: nfc(latexVal ?? ''),
            fontSize: num(restProps.fontSize, 42),
            color: nfc(exprColor ?? baseColor),
            displayMode: restProps.displayMode !== undefined ? Boolean(restProps.displayMode) : true,
            throwOnError: restProps.throwOnError !== undefined ? Boolean(restProps.throwOnError) : false,
            ...(hasNonEmptyObj(restProps.macros) ? { macros: deepNormalizeStrings(restProps.macros) } : {}),
            ...(Array.isArray(subs) && subs.length > 0 ? { substringsToIsolate: subs.map((s) => nfc(s)) } : {}),
            ...(hasNonEmptyObj(pColors) ? { partColors: deepNormalizeStrings(pColors) } : {}),
            ...(hasNonEmptyObj(pStyles) ? { partStyles: deepNormalizeStrings(pStyles) } : {}),
          };
          return `new MathExpr({ ...${JSON.stringify(exprOpts)}, renderGate })`;
        };
        const srcExprCode = hasRichSource
          ? buildExprCode(rawSourceProp, sourceColor, sourceSubstringsToIsolate, sourcePartColors, sourcePartStyles)
          : JSON.stringify(nfc(rawSourceProp ?? ''));
        const dstExprCode = hasRichTarget
          ? buildExprCode(rawTargetProp, targetColor, targetSubstringsToIsolate, targetPartColors, targetPartStyles)
          : JSON.stringify(nfc(rawTargetProp ?? ''));
        lines.push(
          `  const ${varName} = new TransformMatchingMath({ ...${JSON.stringify(atomicOpts)}, source: ${srcExprCode}, target: ${dstExprCode}, renderGate });`,
        );
      } else {
        const plainOpts = {
          source: rawSourceProp ?? '',
          target: rawTargetProp ?? '',
          ...atomicOpts,
        };
        lines.push(`  const ${varName} = new TransformMatchingMath({ ...${JSON.stringify(plainOpts)}, renderGate });`);
      }
    } else if (node.nodeType === 'MorphShape') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new MorphShape(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'ZoomedLens') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ZoomedLens(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'ShowPassingFlash') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ShowPassingFlash(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'ImpactFrameFX') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ImpactFrameFX(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'ShutterMotionBlur') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ShutterMotionBlur({ ...${JSON.stringify(atomicOpts)}, timeline });`);
    } else if (node.nodeType === 'EditorialCallout') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new EditorialCallout({ ...${JSON.stringify(atomicOpts)}, renderGate });`);
    } else if (node.nodeType === 'LowerThird') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new LowerThird({ ...${JSON.stringify(atomicOpts)}, renderGate });`);
    } else if (node.nodeType === 'CitationBadge') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new CitationBadge({ ...${JSON.stringify(atomicOpts)}, renderGate });`);
    } else if (node.nodeType === 'SourceWatermark') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new SourceWatermark(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'SvgIcon') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new SvgIcon({ ...${JSON.stringify(atomicOpts)}, renderGate });`);
    } else if (node.nodeType === 'SubtitleTrack') {
      const { autoAnchorY, _exportedY, ...restProps } = (node.props ?? {});
      const atomicOpts = { ...restProps, ...common };
      if (autoAnchorY === true && (_exportedY === undefined || Math.abs(num(node.y, 0) - num(_exportedY, 0)) < 0.05)) {
        delete atomicOpts.y;
      }
      lines.push(`  const ${varName} = new SubtitleTrack(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'PhysicsWorld2D') {
      const atomicOpts = { ...(node.props ?? {}), ...common, autoBake: true };
      lines.push(`  const ${varName} = new PhysicsWorld2D(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'LinearTransformGrid') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new LinearTransformGrid(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'ComplexPlane') {
      const rawCp = { ...(node.props ?? {}), ...common };
      const mapSpec = rawCp.complexMapFn;
      const mobiusParams = rawCp.mobiusParams;
      delete rawCp.mobiusParams;
      if (mapSpec === 'mobius') {
        delete rawCp.complexMapFn;
        const mp = mobiusParams && typeof mobiusParams === 'object'
          ? mobiusParams
          : { a: 1, b: 0, c: 0.35, d: 1 };
        lines.push(
          `  const ${varName} = new ComplexPlane({ ...${JSON.stringify(rawCp)}, complexMapFn: COMPLEX_MAPS.mobius(${JSON.stringify(mp.a)}, ${JSON.stringify(mp.b)}, ${JSON.stringify(mp.c)}, ${JSON.stringify(mp.d)}) });`,
        );
      } else {
        if (mapSpec !== null && mapSpec !== undefined) {
          if (typeof mapSpec !== 'string' || !Object.hasOwn(COMPLEX_MAPS, mapSpec)) {
            throw new ExcalidrawCodecError(
              `Unknown ComplexPlane map preset "${String(mapSpec)}"`,
            );
          }
        }
        lines.push(`  const ${varName} = new ComplexPlane(${JSON.stringify(rawCp)});`);
      }
    } else if (node.nodeType === 'MatrixNode') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new MatrixNode(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'Viewport3D') {
      const { camera3d, objects3d, ...restVp } = (node.props ?? {});
      const vpBase = { ...restVp, ...common };
      const camExpr = camera3d && typeof camera3d === 'object'
        ? `new Camera3D(${JSON.stringify(camera3d)})`
        : 'new Camera3D()';
      const objExprs = [];
      if (Array.isArray(objects3d)) {
        for (const desc of objects3d) {
          if (!desc || typeof desc !== 'object') continue;
          const { type: dType, ...dProps } = desc;
          if (dType === 'ThreeDAxes') {
            objExprs.push(`new ThreeDAxes(${JSON.stringify(dProps)})`);
          } else if (dType === 'Vector3D') {
            objExprs.push(`new Vector3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'Arrow3D') {
            objExprs.push(`new Arrow3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'Plane3D') {
            objExprs.push(`new Plane3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'TangentPlane3D') {
            const { preset: tpPreset, ...tpRest } = dProps;
            if (typeof tpPreset !== 'string' || !Object.hasOwn(SURFACE_PRESETS, tpPreset)) {
              throw new ExcalidrawCodecError(
                `Unknown TangentPlane3D surface preset "${String(tpPreset)}"`,
              );
            }
            objExprs.push(`new TangentPlane3D({ ...${JSON.stringify(tpRest)}, fn: SURFACE_PRESETS[${JSON.stringify(tpPreset)}].fn })`);
          } else if (dType === 'LinearTransform3D') {
            objExprs.push(`new LinearTransform3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'ParametricSurface3D') {
            if (typeof dProps.preset !== 'string' || !Object.hasOwn(SURFACE_PRESETS, dProps.preset)) {
              throw new ExcalidrawCodecError(
                `Unknown ParametricSurface3D surface preset "${String(dProps.preset)}"`,
              );
            }
            objExprs.push(`new ParametricSurface3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'ParametricCurve3D') {
            objExprs.push(`new ParametricCurve3D(${JSON.stringify(dProps)})`);
          } else if (dType === 'Polyhedron3D') {
            objExprs.push(`new Polyhedron3D(${JSON.stringify(dProps)})`);
          }
        }
      }
      lines.push(`  const ${varName} = new Viewport3D({ ...${JSON.stringify(vpBase)}, camera3d: ${camExpr}, objects3d: [${objExprs.join(', ')}] });`);
    } else if (node.nodeType === 'NumberLine' || node.nodeType === 'UnitInterval') {
      const { axisScale, ...restNl } = (node.props ?? {});
      const nlOpts = {
        ...restNl,
        ...(axisScale ? { scale: axisScale } : {}),
        ...common,
      };
      lines.push(`  const ${varName} = new ${node.nodeType}(${JSON.stringify(nlOpts)});`);
    } else if (node.nodeType === 'MathGraph' || node.nodeType === 'DiGraph') {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ${node.nodeType}(${JSON.stringify(atomicOpts)});`);
    } else if (node.nodeType === 'SampleSpace') {
      const { tree, ...restSs } = (node.props ?? {});
      const ssOpts = { ...restSs, ...common };
      lines.push(`  const ${varName} = new SampleSpace(${JSON.stringify(ssOpts)});`);
      if (tree && typeof tree === 'object') {
        lines.push(`  ${varName}.tree = ${JSON.stringify(tree)};`);
      }
    } else if (
      node.nodeType === 'Angle'
      || node.nodeType === 'RightAngle'
      || node.nodeType === 'ArcBetweenPoints'
      || node.nodeType === 'Sector'
      || node.nodeType === 'Annulus'
      || node.nodeType === 'RegularPolygon'
      || node.nodeType === 'StarPolygon'
      || node.nodeType === 'DashedLine'
      || node.nodeType === 'BraceBetweenPoints'
      || node.nodeType === 'FourierEpicycles'
    ) {
      const atomicOpts = { ...(node.props ?? {}), ...common };
      lines.push(`  const ${varName} = new ${node.nodeType}(${JSON.stringify(atomicOpts)});`);
    } else {
      lines.push(`  const ${varName} = new Group(${JSON.stringify(common)});`);
    }

    nodeVarById.set(nfc(node.id), varName);
    if (cw?.moveCamera && node.nodeType === 'Viewport3D') {
      deferredBindings.push({ kind: 'moveCamera', varName, spec: cw.moveCamera });
    }
    if (cw?.pinTo3D) {
      deferredBindings.push({ kind: 'pinTo3D', varName, spec: cw.pinTo3D });
    }
    if (cw?.syncMatrixNodeId && (node.nodeType === 'MathGraph' || node.nodeType === 'DiGraph')) {
      deferredBindings.push({ kind: 'syncMatrix', varName, matrixId: nfc(cw.syncMatrixNodeId) });
    }
    if (cw?.animateTraversal && (node.nodeType === 'MathGraph' || node.nodeType === 'DiGraph')) {
      deferredBindings.push({ kind: 'animateTraversal', varName, spec: cw.animateTraversal });
    }
    if (cw?.animateProgress) {
      deferredBindings.push({ kind: 'animateProgress', varName, spec: cw.animateProgress });
    }

    const parentGroupVar = node.frameId ? frameVarByExId.get(node.frameId) : null;
    if (parentGroupVar) {
      lines.push(`  ${parentGroupVar}.add(${varName});`);
    } else if (cw?.isHud === true) {
      lines.push(`  stage.addHud(${varName});`);
    } else {
      lines.push(`  stage.add(${varName});`);
    }

    if (cw && (cw.enterAt !== undefined || cw.duration !== undefined || cw.ease || cw.sfx)) {
      const targetOpacity = cw.targetOpacity !== undefined
        ? clamp(num(cw.targetOpacity, 1), 0, 1)
        : (initialOpacity === 0 ? 1 : initialOpacity);
      const tweenOpts = {
        at: roundPx(num(cw.enterAt, 0), 6),
        duration: roundPx(Math.max(0.0001, num(cw.duration, 0.65)), 6),
        ease: nfc(cw.ease ?? 'power3.inOut'),
      };
      if (cw.sfx !== undefined && cw.sfx !== null) {
        tweenOpts.sfx = cw.sfx;
        if (cw.beatId) {
          const sfxList = Array.isArray(cw.sfx) ? cw.sfx : [cw.sfx];
          for (const s of sfxList) {
            const key = `${cw.beatId}:${typeof s === 'string' ? s : (s?.id ?? s?.preset ?? '')}`;
            emittedBeatSfx.add(key);
          }
        }
      }
      lines.push(`  timeline.to(${varName}, { opacity: ${fmtNum(targetOpacity)} }, ${JSON.stringify(tweenOpts)});`);
    }

    if (cw && cw.exitAt !== undefined) {
      const exitOpts = {
        at: roundPx(num(cw.exitAt, 0), 6),
        duration: roundPx(Math.max(0.0001, num(cw.exitDuration, 0.3)), 6),
        ease: 'power2.inOut',
      };
      lines.push(`  timeline.to(${varName}, { opacity: 0 }, ${JSON.stringify(exitOpts)});`);
    }
  }

  for (const bind of deferredBindings) {
    if (bind.kind === 'moveCamera' && bind.spec?.targets) {
      const { targets, ...mOpts } = bind.spec;
      lines.push(`  moveCamera(timeline, ${bind.varName}, ${JSON.stringify(targets)}, ${JSON.stringify(mOpts)});`);
    } else if (bind.kind === 'pinTo3D' && bind.spec?.viewportId) {
      const vpVar = nodeVarById.get(nfc(bind.spec.viewportId));
      if (vpVar) {
        const pt = Array.isArray(bind.spec.point) ? bind.spec.point : [0, 0, 0];
        const pinOpts = {};
        if (Array.isArray(bind.spec.offset)) pinOpts.offset = bind.spec.offset;
        if (bind.spec.scaleWithDepth !== undefined) pinOpts.scaleWithDepth = Boolean(bind.spec.scaleWithDepth);
        lines.push(`  ${vpVar}.pinNodeTo3D(${bind.varName}, ${JSON.stringify(pt)}, ${JSON.stringify(pinOpts)});`);
      }
    } else if (bind.kind === 'syncMatrix') {
      const matVar = nodeVarById.get(bind.matrixId);
      if (matVar) {
        lines.push(`  ${bind.varName}.bindAdjacencyMatrix(${matVar});`);
      }
    } else if (bind.kind === 'animateTraversal' && bind.spec?.algo) {
      const { algo, start, target, ...tOpts } = bind.spec;
      const algoNorm = String(algo).trim().toLowerCase();
      let runExpr = null;
      if (algoNorm === 'bfs') {
        runExpr = `${bind.varName}.runBfs(${JSON.stringify(start)})`;
      } else if (algoNorm === 'dfs') {
        runExpr = `${bind.varName}.runDfs(${JSON.stringify(start)})`;
      } else if (algoNorm === 'dijkstra') {
        runExpr = target !== undefined
          ? `${bind.varName}.runDijkstra(${JSON.stringify(start)}, ${JSON.stringify(target)})`
          : `${bind.varName}.runDijkstra(${JSON.stringify(start)})`;
      } else if (algoNorm === 'mst') {
        runExpr = `${bind.varName}.runMst()`;
      } else if (algoNorm === 'topo' || algoNorm === 'toposort' || algoNorm === 'topological') {
        runExpr = `${bind.varName}.runTopoSort()`;
      } else if (algoNorm === 'coloring' || algoNorm === 'greedycoloring' || algoNorm === 'greedy_coloring') {
        runExpr = `${bind.varName}.runGreedyColoring()`;
      } else {
        throw new ExcalidrawCodecError(
          `Unknown animateTraversal algorithm "${algo}" (expected one of bfs, dfs, dijkstra, mst, topo, greedyColoring)`,
        );
      }
      lines.push(`  ${bind.varName}.animateTraversal(timeline, ${runExpr}, ${JSON.stringify(tOpts)});`);
    } else if (bind.kind === 'animateProgress' && bind.spec) {
      const propName = typeof bind.spec.prop === 'string' ? bind.spec.prop : 'progress';
      const toVal = Number.isFinite(bind.spec.to) ? bind.spec.to : 1;
      const tOpts = {
        at: roundPx(num(bind.spec.at, 0), 6),
        duration: roundPx(Math.max(0.05, num(bind.spec.duration, 1.2)), 6),
        ease: nfc(bind.spec.ease ?? 'power2.inOut'),
      };
      if (bind.spec.from !== undefined) tOpts.from = { [propName]: bind.spec.from };
      lines.push(`  timeline.to(${bind.varName}, { ${JSON.stringify(propName)}: ${fmtNum(toVal)} }, ${JSON.stringify(tOpts)});`);
    }
  }

  if (hasBrief && Array.isArray(blueprint.brief.beats)) {
    for (const b of blueprint.brief.beats) {
      if (!b || !Array.isArray(b.sfx)) continue;
      const bId = nfc(b.id ?? '');
      for (const cue of b.sfx) {
        const cueId = typeof cue === 'string' ? nfc(cue) : nfc(cue?.id ?? cue?.preset ?? '');
        const key = `${bId}:${cueId}`;
        if (!emittedBeatSfx.has(key)) {
          emittedBeatSfx.add(key);
          lines.push(`  timeline.sfx(${JSON.stringify(typeof cue === 'string' ? cueId : cue)}, ${fmtNum(num(b.start, 0))});`);
        }
      }
    }
    lines.push(`  const ruler = new TimelineRuler({ id: 'director_ruler', timeline, durationSec: ${fmtNum(durationSec)}, chapters: timeline.chapters });`);
    lines.push('  stage.addHud(ruler);');
  }

  if (blueprint.camera && typeof blueprint.camera === 'object') {
    const cam = blueprint.camera;
    const fb = cam.focusBounds;
    if (
      fb
      && typeof fb === 'object'
      && Number.isFinite(fb.x)
      && Number.isFinite(fb.y)
      && Number.isFinite(fb.width)
      && Number.isFinite(fb.height)
    ) {
      const focusOpts = {
        padding: Math.max(1, num(cam.padding, Math.max(LAYOUT.safeX, LAYOUT.rulerHeight))),
        minZoom: Math.max(0.05, num(cam.minZoom, 0.35)),
        maxZoom: Math.max(0.1, num(cam.maxZoom, 1.0)),
        width,
        height,
      };
      lines.push(`  camera.focusOn(${JSON.stringify({ x: roundPx(fb.x), y: roundPx(fb.y), width: roundPx(fb.width), height: roundPx(fb.height) })}, ${JSON.stringify(focusOpts)});`);
    } else {
      if (Number.isFinite(cam.x)) lines.push(`  camera.x = ${fmtNum(cam.x)};`);
      if (Number.isFinite(cam.y)) lines.push(`  camera.y = ${fmtNum(cam.y)};`);
      if (Number.isFinite(cam.zoom)) lines.push(`  camera.zoom = ${fmtNum(Math.max(0.05, cam.zoom))};`);
    }
  }

  if (hasSpatialWorld) {
    const cleanSpatialWorld = deepNormalizeStrings(blueprint.spatialWorld);
    lines.push(`  const spatialWorld = ${JSON.stringify(cleanSpatialWorld)};`);
    lines.push('  stage.meta = { ...(stage.meta || {}), fremionSpatialWorld: spatialWorld };');
    if (hasSpatialJourney) {
      lines.push('  const cameraJourney = new CameraJourney();');
      lines.push('  for (const wp of spatialWorld.waypoints) cameraJourney.addWaypoint(wp);');
      lines.push('  spatialWorld.waypoints = cameraJourney.waypoints;');
      lines.push('  stage.meta = { ...(stage.meta || {}), cameraJourney, fremionSpatialWorld: spatialWorld };');
      lines.push('  cameraJourney.schedule(timeline, camera);');
    }
  }

  lines.push('}');
  lines.push('');
  lines.push('export function evaluate(_frame, _ctx) {}');
  lines.push('');
  lines.push('export default {');
  lines.push('  id,');
  lines.push('  width,');
  lines.push('  height,');
  lines.push('  fps,');
  lines.push('  durationInFrames,');
  lines.push('  defaultProps,');
  lines.push('  setup,');
  lines.push('  evaluate,');
  lines.push('};');
  lines.push('');

  return lines.join('\n').normalize('NFC');
}
