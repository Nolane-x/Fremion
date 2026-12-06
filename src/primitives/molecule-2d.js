/**
 * Wave 2 STEM Primitive: Molecule2D
 * 2D Chemistry, Hybrid Orbitals, Curved Electron-Pushing Arrows,
 * Reaction Coordinate Energy Plots, and Stoichiometric Choreography.
 *
 * Strictly browser-safe Pure JS ESM atop Wave 1 core contracts.
 */

import { Node, Group, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp, resolveEasing } from '../core/easing.js';
import {
  VectorPath,
  cubicTangentAt,
  cubicBounds,
  cubicLength,
} from './vector-path.js';
import { Axes } from './axes.js';
import { HighlightBox, VectorArrow } from './annotations.js';
import { TextNode, normalizeNfc, resolveFontFamily, segmentGraphemes } from './text-node.js';
import { squashStretch } from './motion-fx.js';

export const BOND_TYPES = Object.freeze(['single', 'double', 'triple', 'wedge', 'dash']);
export const ORBITAL_TYPES = Object.freeze(['s', 'p', 'sp', 'sp2', 'sp3']);

const LABEL_MODES = new Set(['all', 'heteroatoms', 'skeletal']);
const BOND_TYPE_SET = new Set(BOND_TYPES);
const ORBITAL_TYPE_SET = new Set(ORBITAL_TYPES);
const EPS = 1e-6;
const ARROW_WING_ANGLE = (26 * Math.PI) / 180;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function assertFiniteNumber(val, name) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${name} must be a finite number, got ${val}`);
  }
  return val;
}

function assertPositiveNumber(val, name) {
  assertFiniteNumber(val, name);
  if (val <= 0) {
    throw new RangeError(`${name} must be > 0, got ${val}`);
  }
  return val;
}

function assertNonNegativeNumber(val, name) {
  assertFiniteNumber(val, name);
  if (val < 0) {
    throw new RangeError(`${name} must be >= 0, got ${val}`);
  }
  return val;
}

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function parseColorRgb(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b };
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b };
      }
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) {
    return {
      r: clamp(Number(m[1]), 0, 255),
      g: clamp(Number(m[2]), 0, 255),
      b: clamp(Number(m[3]), 0, 255),
    };
  }
  return null;
}

function blendColorRgb(cBase, cTop, t) {
  const alpha = clamp(t, 0, 1);
  const pA = parseColorRgb(cBase) ?? { r: 16, g: 16, b: 20 };
  const pB = parseColorRgb(cTop) ?? { r: 255, g: 255, b: 255 };
  const r = Math.round(lerp(pA.r, pB.r, alpha));
  const g = Math.round(lerp(pA.g, pB.g, alpha));
  const b = Math.round(lerp(pA.b, pB.b, alpha));
  return `rgb(${r}, ${g}, ${b})`;
}

function normalizePoint2D(pt, name) {
  if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
    throw new TypeError(`${name} must be an { x, y } object`);
  }
  return {
    x: assertFiniteNumber(pt.x, `${name}.x`),
    y: assertFiniteNumber(pt.y, `${name}.y`),
  };
}

function formatCharge(charge) {
  if (charge === undefined || charge === null || charge === '') return '';
  if (typeof charge === 'string') return normalizeNfc(charge);
  if (typeof charge === 'number') {
    if (!Number.isFinite(charge)) {
      throw new RangeError(`Atom charge must be finite, got ${charge}`);
    }
    if (charge === 0) return '';
    const abs = Math.abs(charge);
    const sign = charge > 0 ? '+' : '-';
    return abs === 1 ? sign : `${abs}${sign}`;
  }
  throw new TypeError(`Invalid atom charge type: ${typeof charge}`);
}

function normalizeAtomSpec(raw, index, seenIds) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`Atom at index ${index} must be an object`);
  }
  if (raw.id === undefined || raw.id === null || String(raw.id).trim() === '') {
    throw new TypeError(`Atom at index ${index} requires a non-empty id`);
  }
  const id = normalizeNfc(String(raw.id));
  if (seenIds.has(id)) {
    throw new Error(`Duplicate atom id "${id}"`);
  }
  seenIds.add(id);

  const x = assertFiniteNumber(raw.x, `Atom "${id}".x`);
  const y = assertFiniteNumber(raw.y, `Atom "${id}".y`);
  const element = normalizeNfc(raw.element ?? '');
  const charge = formatCharge(raw.charge);

  let lonePairs = raw.lonePairs ?? 0;
  if (!Number.isInteger(lonePairs) || lonePairs < 0 || lonePairs > 4) {
    throw new RangeError(`Atom "${id}".lonePairs must be an integer in [0, 4], got ${lonePairs}`);
  }

  let hybridization = raw.hybridization ?? null;
  if (hybridization !== null) {
    if (typeof hybridization !== 'string' || !ORBITAL_TYPE_SET.has(hybridization)) {
      throw new RangeError(
        `Atom "${id}".hybridization must be one of ${ORBITAL_TYPES.join(', ')}, got ${hybridization}`,
      );
    }
  }

  const orbitalAngle = raw.orbitalAngle !== undefined
    ? assertFiniteNumber(raw.orbitalAngle, `Atom "${id}".orbitalAngle`)
    : 0;
  const orbitalPhase = raw.orbitalPhase !== undefined
    ? assertFiniteNumber(raw.orbitalPhase, `Atom "${id}".orbitalPhase`)
    : 1;

  return {
    id,
    element,
    x,
    y,
    charge,
    lonePairs,
    hybridization,
    orbitalAngle,
    orbitalPhase,
    showSymbol: Boolean(raw.showSymbol ?? false),
    alwaysShow: Boolean(raw.alwaysShow ?? false),
    color: raw.color ?? null,
  };
}

function normalizeBondSpec(raw, index, atomMap, seenBondIds) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`Bond at index ${index} must be an object`);
  }
  if (raw.from === undefined || raw.from === null || raw.to === undefined || raw.to === null) {
    throw new TypeError(`Bond at index ${index} requires "from" and "to" atom ids`);
  }
  const from = normalizeNfc(String(raw.from));
  const to = normalizeNfc(String(raw.to));
  if (!atomMap.has(from)) {
    throw new Error(`Bond at index ${index} references unknown atom "from": "${from}"`);
  }
  if (!atomMap.has(to)) {
    throw new Error(`Bond at index ${index} references unknown atom "to": "${to}"`);
  }
  if (from === to) {
    throw new Error(`Self-bond is not allowed on atom "${from}"`);
  }

  let type = raw.type;
  if (type === undefined || type === null) {
    if (raw.order === 2) type = 'double';
    else if (raw.order === 3) type = 'triple';
    else if (raw.order === 1 || raw.order === undefined) type = 'single';
    else {
      throw new RangeError(`Bond order must be 1, 2, or 3, got ${raw.order}`);
    }
  }
  if (typeof type !== 'string' || !BOND_TYPE_SET.has(type)) {
    throw new RangeError(`Invalid bond type "${type}"; expected one of ${BOND_TYPES.join(', ')}`);
  }

  let id;
  if (raw.id !== undefined && raw.id !== null && String(raw.id) !== '') {
    id = normalizeNfc(String(raw.id));
    if (seenBondIds.has(id)) {
      throw new Error(`Duplicate bond id "${id}"`);
    }
  } else {
    let seq = index;
    id = `bond_${seq}`;
    while (seenBondIds.has(id)) {
      seq++;
      id = `bond_${seq}`;
    }
  }
  seenBondIds.add(id);

  let strokeWidth = raw.strokeWidth ?? null;
  if (strokeWidth !== null) {
    strokeWidth = assertNonNegativeNumber(strokeWidth, `Bond "${id}".strokeWidth`);
  }

  return {
    id,
    from,
    to,
    type,
    color: raw.color ?? null,
    strokeWidth,
    aromatic: Boolean(raw.aromatic ?? false),
  };
}

function normalizeOrbitalSpec(raw, index, atomMap) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`Orbital at index ${index} must be an object`);
  }
  if (raw.atomId === undefined || raw.atomId === null) {
    throw new TypeError(`Orbital at index ${index} requires atomId`);
  }
  const atomId = normalizeNfc(String(raw.atomId));
  if (!atomMap.has(atomId)) {
    throw new Error(`Orbital at index ${index} references unknown atomId "${atomId}"`);
  }
  const type = raw.type;
  if (typeof type !== 'string' || !ORBITAL_TYPE_SET.has(type)) {
    throw new RangeError(`Invalid orbital type "${type}"; expected one of ${ORBITAL_TYPES.join(', ')}`);
  }

  const angle = raw.angle !== undefined ? assertFiniteNumber(raw.angle, `Orbital.angle`) : 0;
  const phase = raw.phase !== undefined ? assertFiniteNumber(raw.phase, `Orbital.phase`) : 1;
  const length = raw.length !== undefined ? assertPositiveNumber(raw.length, `Orbital.length`) : null;
  const width = raw.width !== undefined ? assertPositiveNumber(raw.width, `Orbital.width`) : null;
  const fillOpacity = raw.fillOpacity !== undefined
    ? clamp(assertFiniteNumber(raw.fillOpacity, `Orbital.fillOpacity`), 0, 1)
    : 0.24;
  const opacity = raw.opacity !== undefined
    ? clamp(assertFiniteNumber(raw.opacity, `Orbital.opacity`), 0, 1)
    : 1;

  return {
    atomId,
    type,
    angle,
    phase,
    length,
    width,
    positiveColor: raw.positiveColor ?? null,
    negativeColor: raw.negativeColor ?? null,
    fillOpacity,
    opacity,
  };
}

function validateEndpointSpec(ep, role, index, atomMap, bondMap) {
  if (!ep || typeof ep !== 'object') {
    throw new TypeError(`Electron arrow at index ${index} "${role}" must be an object`);
  }
  if (ep.atomId !== undefined && ep.atomId !== null) {
    const atomId = normalizeNfc(String(ep.atomId));
    if (!atomMap.has(atomId)) {
      throw new Error(`Electron arrow at index ${index} "${role}" references unknown atomId "${atomId}"`);
    }
    return { atomId };
  }
  if (ep.bondId !== undefined && ep.bondId !== null) {
    const bondId = normalizeNfc(String(ep.bondId));
    if (!bondMap.has(bondId)) {
      throw new Error(`Electron arrow at index ${index} "${role}" references unknown bondId "${bondId}"`);
    }
    return { bondId };
  }
  if (ep.x !== undefined || ep.y !== undefined) {
    const x = assertFiniteNumber(ep.x, `Electron arrow "${role}".x`);
    const y = assertFiniteNumber(ep.y, `Electron arrow "${role}".y`);
    return { x, y };
  }
  throw new TypeError(
    `Electron arrow at index ${index} "${role}" must specify { atomId }, { bondId }, or { x, y }`,
  );
}

function normalizeArrowSpec(raw, index, atomMap, bondMap, seenIds) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`Electron arrow at index ${index} must be an object`);
  }
  if (raw.barbs !== undefined && raw.barbs !== null && raw.barbs !== 1 && raw.barbs !== 2) {
    throw new RangeError(`Electron arrow barbs must be 1 or 2, got ${raw.barbs}`);
  }
  const electrons = raw.electrons ?? raw.barbs ?? 2;
  if (electrons !== 1 && electrons !== 2) {
    throw new RangeError(`Electron arrow electrons must be 1 or 2, got ${electrons}`);
  }
  if (raw.barbs !== undefined && raw.barbs !== null && raw.electrons !== undefined && raw.barbs !== raw.electrons) {
    throw new RangeError(`Electron arrow barbs (${raw.barbs}) conflicts with electrons (${raw.electrons})`);
  }
  const headType = raw.headType ?? (electrons === 1 ? 'fishhook' : 'full');
  if (headType !== 'fishhook' && headType !== 'full') {
    throw new RangeError(`Electron arrow headType must be 'fishhook' or 'full', got ${headType}`);
  }

  let drawProgress = null;
  if (raw.drawProgress !== undefined && raw.drawProgress !== null) {
    drawProgress = clamp(assertFiniteNumber(raw.drawProgress, `Electron arrow.drawProgress`), 0, 1);
  }

  let controlPoint = null;
  if (raw.controlPoint !== undefined && raw.controlPoint !== null) {
    controlPoint = normalizePoint2D(raw.controlPoint, `Electron arrow[${index}].controlPoint`);
  }

  let controlPoints = null;
  if (raw.controlPoints !== undefined && raw.controlPoints !== null) {
    if (!Array.isArray(raw.controlPoints) || raw.controlPoints.length < 1 || raw.controlPoints.length > 2) {
      throw new RangeError(`Electron arrow[${index}].controlPoints must be an array of 1 or 2 { x, y } points`);
    }
    controlPoints = raw.controlPoints.map((cp, cpIdx) =>
      normalizePoint2D(cp, `Electron arrow[${index}].controlPoints[${cpIdx}]`),
    );
  }

  const from = validateEndpointSpec(raw.from, 'from', index, atomMap, bondMap);
  const to = validateEndpointSpec(raw.to, 'to', index, atomMap, bondMap);
  const curvature = raw.curvature !== undefined
    ? assertFiniteNumber(raw.curvature, `Electron arrow.curvature`)
    : 28;
  const strokeWidth = raw.strokeWidth !== undefined
    ? assertNonNegativeNumber(raw.strokeWidth, `Electron arrow.strokeWidth`)
    : 2.2;
  const headSize = raw.headSize !== undefined
    ? assertNonNegativeNumber(raw.headSize, `Electron arrow.headSize`)
    : 11;

  let id;
  if (raw.id !== undefined && raw.id !== null && String(raw.id) !== '') {
    id = normalizeNfc(String(raw.id));
    if (seenIds.has(id)) {
      throw new Error(`Duplicate electron arrow id "${id}"`);
    }
  } else {
    let seq = index;
    id = `arrow_${seq}`;
    while (seenIds.has(id)) {
      seq++;
      id = `arrow_${seq}`;
    }
  }
  seenIds.add(id);

  return {
    id,
    from,
    to,
    electrons,
    barbs: electrons,
    headType,
    drawProgress,
    controlPoint,
    controlPoints,
    curvature,
    color: raw.color ?? null,
    strokeWidth,
    headSize,
  };
}

function normalizeResonanceBracketSpec(raw, index, atomMap, seenIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`Resonance bracket at index ${index} must be an object`);
  }

  const hasAtomIds = raw.atomIds !== undefined && raw.atomIds !== null;
  const hasBounds = raw.bounds !== undefined && raw.bounds !== null;
  if (!hasAtomIds && !hasBounds) {
    throw new RangeError(`Resonance bracket at index ${index} requires either atomIds or bounds`);
  }

  let atomIds = null;
  if (hasAtomIds) {
    if (!Array.isArray(raw.atomIds)) {
      throw new TypeError(`Resonance bracket[${index}].atomIds must be an array`);
    }
    if (raw.atomIds.length === 0) {
      throw new RangeError(`Resonance bracket[${index}].atomIds must not be empty`);
    }
    atomIds = raw.atomIds.map((aid) => {
      const idNorm = normalizeNfc(String(aid));
      if (!atomMap.has(idNorm)) {
        throw new RangeError(`Resonance bracket[${index}] references unknown atomId "${idNorm}"`);
      }
      return idNorm;
    });
  }

  let bounds = null;
  if (hasBounds) {
    if (!raw.bounds || typeof raw.bounds !== 'object' || Array.isArray(raw.bounds)) {
      throw new TypeError(`Resonance bracket[${index}].bounds must be an object`);
    }
    bounds = {
      x: assertFiniteNumber(raw.bounds.x, `Resonance bracket[${index}].bounds.x`),
      y: assertFiniteNumber(raw.bounds.y, `Resonance bracket[${index}].bounds.y`),
      width: assertNonNegativeNumber(raw.bounds.width, `Resonance bracket[${index}].bounds.width`),
      height: assertNonNegativeNumber(raw.bounds.height, `Resonance bracket[${index}].bounds.height`),
    };
  }

  let id;
  if (raw.id !== undefined && raw.id !== null && String(raw.id) !== '') {
    id = normalizeNfc(String(raw.id));
    if (seenIds.has(id)) {
      throw new Error(`Duplicate resonance bracket id "${id}"`);
    }
  } else {
    let seq = index;
    id = `bracket_${seq}`;
    while (seenIds.has(id)) {
      seq++;
      id = `bracket_${seq}`;
    }
  }
  seenIds.add(id);

  const padding = assertNonNegativeNumber(
    raw.padding !== undefined ? raw.padding : (hasBounds && !hasAtomIds ? 0 : 22),
    `Resonance bracket[${index}].padding`,
  );
  const lipLength = assertNonNegativeNumber(
    raw.lipLength ?? 12,
    `Resonance bracket[${index}].lipLength`,
  );

  let arrowTo = null;
  if (raw.arrowTo !== undefined && raw.arrowTo !== null) {
    if (typeof raw.arrowTo === 'string') {
      arrowTo = normalizeNfc(raw.arrowTo);
    } else if (typeof raw.arrowTo === 'number') {
      if (!Number.isInteger(raw.arrowTo) || raw.arrowTo < 0) {
        throw new RangeError(`Resonance bracket[${index}].arrowTo index must be >= 0 integer`);
      }
      arrowTo = raw.arrowTo;
    } else if (typeof raw.arrowTo === 'object' && !Array.isArray(raw.arrowTo)) {
      arrowTo = normalizePoint2D(raw.arrowTo, `Resonance bracket[${index}].arrowTo`);
    } else {
      throw new TypeError(`Resonance bracket[${index}].arrowTo must be string, integer index, or { x, y }`);
    }
  }

  return {
    id,
    atomIds,
    bounds,
    padding,
    lipLength,
    color: raw.color ?? null,
    arrowTo,
    arrowColor: raw.arrowColor ?? null,
    label: raw.label !== undefined && raw.label !== null ? normalizeNfc(String(raw.label)) : '',
  };
}

function buildLobePath(cx, cy, angle, length, halfWidth, color, fillOpacity) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rot = (lx, ly) => ({
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  });

  const p0 = rot(0, 0);
  const u1 = rot(0.35 * length, halfWidth);
  const u2 = rot(length, 0.72 * halfWidth);
  const pEnd = rot(length, 0);
  const l1 = rot(length, -0.72 * halfWidth);
  const l2 = rot(0.35 * length, -halfWidth);

  return new VectorPath({
    segments: [
      [p0, u1, u2, pEnd],
      [pEnd, l1, l2, p0],
    ],
    subpathBreaks: [0],
    closedSubpaths: [true],
    stroke: color,
    fill: color,
    fillOpacity,
    strokeWidth: 1.4,
    lineCap: 'round',
    lineJoin: 'round',
  });
}

function expandBoundsWithPoint(bounds, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (x < bounds.minX) bounds.minX = x;
  if (y < bounds.minY) bounds.minY = y;
  if (x > bounds.maxX) bounds.maxX = x;
  if (y > bounds.maxY) bounds.maxY = y;
}

function expandBoundsWithCubic(bounds, seg) {
  const cb = cubicBounds(seg);
  if (cb.minX < bounds.minX) bounds.minX = cb.minX;
  if (cb.minY < bounds.minY) bounds.minY = cb.minY;
  if (cb.maxX > bounds.maxX) bounds.maxX = cb.maxX;
  if (cb.maxY > bounds.maxY) bounds.maxY = cb.maxY;
}

export class Molecule2D extends Node {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError(
        `Molecule2D options must be an object, got ${Array.isArray(opts) ? 'array' : typeof opts}`,
      );
    }
    const safeOpts = opts ?? {};
    super({ idPrefix: 'molecule', ...safeOpts });

    if (safeOpts.atoms !== undefined && !Array.isArray(safeOpts.atoms)) {
      throw new TypeError('Molecule2D atoms must be an array');
    }
    if (safeOpts.bonds !== undefined && !Array.isArray(safeOpts.bonds)) {
      throw new TypeError('Molecule2D bonds must be an array');
    }
    if (safeOpts.orbitals !== undefined && !Array.isArray(safeOpts.orbitals)) {
      throw new TypeError('Molecule2D orbitals must be an array');
    }
    if (safeOpts.electronArrows !== undefined && !Array.isArray(safeOpts.electronArrows)) {
      throw new TypeError('Molecule2D electronArrows must be an array');
    }
    if (safeOpts.curvedArrows !== undefined && !Array.isArray(safeOpts.curvedArrows)) {
      throw new TypeError('Molecule2D curvedArrows must be an array');
    }
    if (safeOpts.resonanceBrackets !== undefined && !Array.isArray(safeOpts.resonanceBrackets)) {
      throw new TypeError('Molecule2D resonanceBrackets must be an array');
    }

    this.bondLength = assertPositiveNumber(safeOpts.bondLength ?? 84, 'bondLength');
    this.bondSpacing = assertNonNegativeNumber(safeOpts.bondSpacing ?? 7, 'bondSpacing');
    this.wedgeWidth = assertPositiveNumber(safeOpts.wedgeWidth ?? 7, 'wedgeWidth');

    const dashCount = safeOpts.dashCount ?? 6;
    if (!Number.isInteger(dashCount) || dashCount < 2) {
      throw new RangeError(`dashCount must be an integer >= 2, got ${dashCount}`);
    }
    this.dashCount = dashCount;

    this.atomRadius = assertNonNegativeNumber(safeOpts.atomRadius ?? 18, 'atomRadius');
    this.fontSize = assertPositiveNumber(safeOpts.fontSize ?? 24, 'fontSize');
    this.fontFamily = resolveFontFamily(safeOpts.fontFamily ?? 'sans');
    this.fontWeight = safeOpts.fontWeight ?? 600;
    this.lonePairRadius = assertNonNegativeNumber(safeOpts.lonePairRadius ?? 22, 'lonePairRadius');
    this.lonePairDotRadius = assertNonNegativeNumber(safeOpts.lonePairDotRadius ?? 2.5, 'lonePairDotRadius');
    this.lonePairSpread = assertNonNegativeNumber(safeOpts.lonePairSpread ?? 7.5, 'lonePairSpread');
    this.bondStrokeWidth = assertNonNegativeNumber(safeOpts.bondStrokeWidth ?? 2.2, 'bondStrokeWidth');

    const labelMode = safeOpts.labelMode ?? 'heteroatoms';
    if (typeof labelMode !== 'string' || !LABEL_MODES.has(labelMode)) {
      throw new RangeError(
        `Invalid labelMode "${labelMode}"; expected 'all', 'heteroatoms', or 'skeletal'`,
      );
    }
    this.labelMode = labelMode;
    this.showHydrogens = Boolean(safeOpts.showHydrogens ?? true);

    this.color = safeOpts.color ?? PALETTE.inkPure;
    this.bondColor = safeOpts.bondColor ?? PALETTE.ink;
    this.orbitalColor = safeOpts.orbitalColor ?? PALETTE.accentSlate;
    this.orbitalNegColor = safeOpts.orbitalNegColor ?? PALETTE.inkDim;
    this.arrowColor = safeOpts.arrowColor ?? PALETTE.accentAmber;
    this.chargeColor = safeOpts.chargeColor ?? PALETTE.accentAmber;

    this.drawProgress = clamp(
      assertFiniteNumber(safeOpts.drawProgress ?? 1, 'drawProgress'),
      0,
      1,
    );
    this.electronProgress = clamp(
      assertFiniteNumber(safeOpts.electronProgress ?? 1, 'electronProgress'),
      0,
      1,
    );
    this.orbitalOpacity = clamp(
      assertFiniteNumber(safeOpts.orbitalOpacity ?? 1, 'orbitalOpacity'),
      0,
      1,
    );

    // W5-M3 Track 3B: 2.5D radial depth shading & resonance brackets
    this.depthShading = Boolean(safeOpts.depthShading ?? false);
    this.depthHighlightOpacity = clamp(
      assertFiniteNumber(safeOpts.depthHighlightOpacity ?? 0.24, 'depthHighlightOpacity'),
      0,
      0.5,
    );
    this.depthHighlightColor = safeOpts.depthHighlightColor ?? PALETTE.inkPure;
    this.depthBaseColor = safeOpts.depthBaseColor ?? PALETTE.bgElevated;
    this.depthSphereRadius = (safeOpts.depthSphereRadius !== undefined && safeOpts.depthSphereRadius !== null)
      ? assertPositiveNumber(safeOpts.depthSphereRadius, 'depthSphereRadius')
      : null;
    this.depthShadeSkeletal = Boolean(safeOpts.depthShadeSkeletal ?? false);

    this.resonanceBracketColor = safeOpts.resonanceBracketColor ?? PALETTE.inkMuted;
    this.resonanceArrowColor = safeOpts.resonanceArrowColor ?? PALETTE.inkPure;
    this.resonanceBracketWidth = assertNonNegativeNumber(
      safeOpts.resonanceBracketWidth ?? 2.0,
      'resonanceBracketWidth',
    );
    this.showResonanceArrows = Boolean(safeOpts.showResonanceArrows ?? true);

    const seenAtomIds = new Set();
    const rawAtoms = safeOpts.atoms ?? [];
    this.atoms = rawAtoms.map((a, idx) => normalizeAtomSpec(a, idx, seenAtomIds));
    const initAtomMap = new Map(this.atoms.map((a) => [a.id, a]));

    const seenBondIds = new Set();
    const rawBonds = safeOpts.bonds ?? [];
    this.bonds = rawBonds.map((b, idx) => normalizeBondSpec(b, idx, initAtomMap, seenBondIds));
    const initBondMap = new Map(this.bonds.map((b) => [b.id, b]));

    const rawOrbitals = safeOpts.orbitals ?? [];
    const normalizedOrbitals = rawOrbitals.map((o, idx) => normalizeOrbitalSpec(o, idx, initAtomMap));
    const explicitOrbitalAtoms = new Set(normalizedOrbitals.map((o) => o.atomId));
    for (const atom of this.atoms) {
      if (atom.hybridization && !explicitOrbitalAtoms.has(atom.id)) {
        normalizedOrbitals.push({
          atomId: atom.id,
          type: atom.hybridization,
          angle: atom.orbitalAngle ?? 0,
          phase: atom.orbitalPhase ?? 1,
          length: null,
          width: null,
          positiveColor: null,
          negativeColor: null,
          fillOpacity: 0.24,
          opacity: 1,
        });
      }
    }
    this.orbitals = normalizedOrbitals;

    const seenArrowIds = new Set();
    let rawArrows = [];
    if (safeOpts.curvedArrows !== undefined && safeOpts.electronArrows !== undefined) {
      if (!Array.isArray(safeOpts.curvedArrows) || !Array.isArray(safeOpts.electronArrows)) {
        throw new TypeError('Molecule2D curvedArrows and electronArrows must be arrays');
      }
      rawArrows =
        safeOpts.curvedArrows === safeOpts.electronArrows
          ? safeOpts.curvedArrows
          : [...safeOpts.electronArrows, ...safeOpts.curvedArrows];
    } else {
      rawArrows = safeOpts.curvedArrows ?? safeOpts.electronArrows ?? [];
      if (!Array.isArray(rawArrows)) {
        throw new TypeError('Molecule2D electronArrows/curvedArrows must be an array');
      }
    }
    this.electronArrows = rawArrows.map((ar, idx) =>
      normalizeArrowSpec(ar, idx, initAtomMap, initBondMap, seenArrowIds),
    );

    const seenBracketIds = new Set();
    const rawBrackets = safeOpts.resonanceBrackets ?? [];
    this.resonanceBrackets = rawBrackets.map((br, idx) =>
      normalizeResonanceBracketSpec(br, idx, initAtomMap, seenBracketIds),
    );

    // Derived internal caches ONLY (_-prefixed, never snapshotted)
    this._lastDigest = '';
    this._atomsRef = null;
    this._bondsRef = null;
    this._orbitalsRef = null;
    this._arrowsRef = null;
    this._bracketsRef = null;
    this._atomMap = new Map();
    this._bondMap = new Map();
    this._bondCountByAtom = new Map();
    this._bondAnglesByAtom = new Map();
    this._cachedOrbitals = [];
    this._cachedLonePairs = [];
    this._cachedArrows = [];

    this._ensureCache();
  }

  get curvedArrows() {
    return this.electronArrows;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastDigest = '';
    this._atomsRef = null;
    this._bondsRef = null;
    this._orbitalsRef = null;
    this._arrowsRef = null;
    this._bracketsRef = null;
  }

  _computeDigest() {
    return JSON.stringify({
      atoms: this.atoms,
      bonds: this.bonds,
      orbitals: this.orbitals,
      electronArrows: this.electronArrows,
      resonanceBrackets: this.resonanceBrackets,
      bondLength: this.bondLength,
      bondSpacing: this.bondSpacing,
      wedgeWidth: this.wedgeWidth,
      dashCount: this.dashCount,
      atomRadius: this.atomRadius,
      lonePairRadius: this.lonePairRadius,
      lonePairSpread: this.lonePairSpread,
      labelMode: this.labelMode,
      showHydrogens: this.showHydrogens,
      color: this.color,
      orbitalColor: this.orbitalColor,
      orbitalNegColor: this.orbitalNegColor,
      arrowColor: this.arrowColor,
      depthShading: this.depthShading,
      depthHighlightOpacity: this.depthHighlightOpacity,
      depthHighlightColor: this.depthHighlightColor,
      depthBaseColor: this.depthBaseColor,
      depthSphereRadius: this.depthSphereRadius,
      depthShadeSkeletal: this.depthShadeSkeletal,
      resonanceBracketColor: this.resonanceBracketColor,
      resonanceArrowColor: this.resonanceArrowColor,
      resonanceBracketWidth: this.resonanceBracketWidth,
      showResonanceArrows: this.showResonanceArrows,
    });
  }

  _ensureCache() {
    const digest = this._computeDigest();
    if (
      digest === this._lastDigest
      && this._atomsRef === this.atoms
      && this._bondsRef === this.bonds
      && this._orbitalsRef === this.orbitals
      && this._arrowsRef === this.electronArrows
      && this._bracketsRef === this.resonanceBrackets
    ) {
      return;
    }
    this._lastDigest = digest;
    this._atomsRef = this.atoms;
    this._bondsRef = this.bonds;
    this._orbitalsRef = this.orbitals;
    this._arrowsRef = this.electronArrows;
    this._bracketsRef = this.resonanceBrackets;

    const atomMap = new Map();
    const bondCountByAtom = new Map();
    const bondAnglesByAtom = new Map();
    for (const atom of this.atoms) {
      atom.element = normalizeNfc(atom.element ?? '');
      if (typeof atom.charge === 'string') atom.charge = normalizeNfc(atom.charge);
      atomMap.set(atom.id, atom);
      bondCountByAtom.set(atom.id, 0);
      bondAnglesByAtom.set(atom.id, []);
    }

    const bondMap = new Map();
    for (const bond of this.bonds) {
      bondMap.set(bond.id, bond);
      const a = atomMap.get(bond.from);
      const b = atomMap.get(bond.to);
      if (a && b) {
        bondCountByAtom.set(a.id, (bondCountByAtom.get(a.id) ?? 0) + 1);
        bondCountByAtom.set(b.id, (bondCountByAtom.get(b.id) ?? 0) + 1);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.hypot(dx, dy) > EPS) {
          bondAnglesByAtom.get(a.id).push(Math.atan2(dy, dx));
          bondAnglesByAtom.get(b.id).push(Math.atan2(-dy, -dx));
        }
      }
    }

    this._atomMap = atomMap;
    this._bondMap = bondMap;
    this._bondCountByAtom = bondCountByAtom;
    this._bondAnglesByAtom = bondAnglesByAtom;

    // Build deterministic orbital lobes
    const cachedOrbitals = [];
    for (const orb of this.orbitals) {
      const atom = atomMap.get(orb.atomId);
      if (!atom) continue;
      const len = orb.length ?? this.bondLength * 0.68;
      const halfW = orb.width ?? 0.38 * len;
      const baseAngle = orb.angle ?? 0;
      const phaseFlip = (orb.phase ?? 1) < 0;
      const posColor = phaseFlip
        ? (orb.negativeColor ?? this.orbitalNegColor)
        : (orb.positiveColor ?? this.orbitalColor);
      const negColor = phaseFlip
        ? (orb.positiveColor ?? this.orbitalColor)
        : (orb.negativeColor ?? this.orbitalNegColor);
      const fillOp = orb.fillOpacity ?? 0.24;
      const orbOp = orb.opacity ?? 1;

      const lobes = [];
      if (orb.type === 's') {
        lobes.push(
          VectorPath.circle(atom.x, atom.y, 0.55 * len, {
            stroke: posColor,
            fill: posColor,
            fillOpacity: fillOp,
            strokeWidth: 1.4,
          }),
        );
      } else if (orb.type === 'p') {
        lobes.push(buildLobePath(atom.x, atom.y, baseAngle, len, halfW, posColor, fillOp));
        lobes.push(buildLobePath(atom.x, atom.y, baseAngle + Math.PI, len, halfW, negColor, fillOp));
      } else if (orb.type === 'sp') {
        lobes.push(buildLobePath(atom.x, atom.y, baseAngle, len, halfW, posColor, fillOp));
        lobes.push(
          buildLobePath(atom.x, atom.y, baseAngle + Math.PI, 0.42 * len, 0.42 * halfW, negColor, fillOp),
        );
      } else if (orb.type === 'sp2') {
        for (let k = 0; k < 3; k++) {
          const theta = baseAngle + (k * 2 * Math.PI) / 3;
          lobes.push(buildLobePath(atom.x, atom.y, theta, len, halfW, posColor, fillOp));
          lobes.push(
            buildLobePath(atom.x, atom.y, theta + Math.PI, 0.32 * len, 0.32 * halfW, negColor, fillOp),
          );
        }
      } else if (orb.type === 'sp3') {
        const offsets = [0, (2 * Math.PI) / 3, (-2 * Math.PI) / 3, Math.PI / 3];
        const scales = [1.0, 0.92, 0.92, 0.72];
        for (let k = 0; k < 4; k++) {
          const theta = baseAngle + offsets[k];
          const sc = scales[k];
          lobes.push(buildLobePath(atom.x, atom.y, theta, len * sc, halfW * sc, posColor, fillOp));
          lobes.push(
            buildLobePath(
              atom.x,
              atom.y,
              theta + Math.PI,
              0.28 * len * sc,
              0.28 * halfW * sc,
              negColor,
              fillOp,
            ),
          );
        }
      }

      cachedOrbitals.push({
        spec: orb,
        opacity: orbOp,
        lobes,
      });
    }
    this._cachedOrbitals = cachedOrbitals;

    // Build deterministic Lewis lone-pair dot pairs
    const cachedLonePairs = [];
    for (const atom of this.atoms) {
      if (!atom.lonePairs || atom.lonePairs <= 0) continue;
      const bondAngles = bondAnglesByAtom.get(atom.id) ?? [];
      let baseTheta = 0;
      if (bondAngles.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const a of bondAngles) {
          sx += Math.cos(a);
          sy += Math.sin(a);
        }
        if (Math.hypot(sx, sy) > EPS) {
          baseTheta = Math.atan2(-sy, -sx);
        } else {
          baseTheta = bondAngles[0] + Math.PI * 0.5;
        }
      }

      const candidates = [];
      for (let k = 0; k < 4; k++) {
        const theta = baseTheta + k * (Math.PI * 0.5);
        let minDist = Math.PI;
        for (const ba of bondAngles) {
          const d = Math.abs(wrapAngle(theta - ba));
          if (d < minDist) minDist = d;
        }
        candidates.push({ k, theta, minDist });
      }
      candidates.sort((a, b) => {
        const diff = b.minDist - a.minDist;
        if (Math.abs(diff) > 1e-9) return diff;
        return a.k - b.k;
      });

      const count = Math.min(4, atom.lonePairs);
      for (let i = 0; i < count; i++) {
        const theta = candidates[i].theta;
        const cx = atom.x + this.lonePairRadius * Math.cos(theta);
        const cy = atom.y + this.lonePairRadius * Math.sin(theta);
        const tx = -Math.sin(theta);
        const ty = Math.cos(theta);
        const halfSpread = 0.5 * this.lonePairSpread;
        cachedLonePairs.push({
          atomId: atom.id,
          color: atom.color ?? this.color,
          dots: [
            { x: cx - halfSpread * tx, y: cy - halfSpread * ty },
            { x: cx + halfSpread * tx, y: cy + halfSpread * ty },
          ],
        });
      }
    }
    this._cachedLonePairs = cachedLonePairs;

    // Build electron arrow paths
    this._cachedArrows = this.electronArrows.map((spec) => ({
      spec,
      path: this.buildElectronArrowPath(spec),
    }));
  }

  _isLabelVisible(atom) {
    if (!atom) return false;
    if (atom.showSymbol || atom.alwaysShow) return true;
    const elem = normalizeNfc(atom.element ?? '');
    if (!elem) return false;
    if (elem === 'H') {
      if ((!this.showHydrogens || this.labelMode === 'skeletal') && !atom.charge) {
        return false;
      }
      return true;
    }
    if (elem === 'C') {
      if (this.labelMode === 'skeletal') return false;
      const bondCount = this._bondCountByAtom.get(atom.id) ?? 0;
      if (this.labelMode === 'heteroatoms' && bondCount >= 2 && !atom.charge && !(atom.lonePairs > 0)) {
        return false;
      }
      return true;
    }
    return true;
  }

  getAtomPosition(atomId) {
    this._ensureCache();
    if (atomId === undefined || atomId === null) return null;
    const atom = this._atomMap.get(normalizeNfc(String(atomId)));
    return atom ? { x: atom.x, y: atom.y } : null;
  }

  getBondMidpoint(bondIdOrPair) {
    this._ensureCache();
    let bond = null;
    if (typeof bondIdOrPair === 'string') {
      bond = this._bondMap.get(normalizeNfc(bondIdOrPair)) ?? null;
    } else if (bondIdOrPair && typeof bondIdOrPair === 'object') {
      if (bondIdOrPair.id != null) {
        bond = this._bondMap.get(normalizeNfc(String(bondIdOrPair.id))) ?? null;
      }
      if (!bond && bondIdOrPair.from != null && bondIdOrPair.to != null) {
        const f = normalizeNfc(String(bondIdOrPair.from));
        const t = normalizeNfc(String(bondIdOrPair.to));
        bond = this.bonds.find(
          (b) => (b.from === f && b.to === t) || (b.from === t && b.to === f),
        ) ?? null;
      }
    }
    if (!bond) return null;
    const a = this._atomMap.get(bond.from);
    const b = this._atomMap.get(bond.to);
    if (!a || !b) return null;
    return {
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5,
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  }

  _resolveEndpointPos(ep) {
    if (!ep || typeof ep !== 'object') return null;
    if (ep.atomId != null) return this.getAtomPosition(ep.atomId);
    if (ep.bondId != null) {
      const m = this.getBondMidpoint(ep.bondId);
      return m ? { x: m.x, y: m.y } : null;
    }
    if (Number.isFinite(ep.x) && Number.isFinite(ep.y)) {
      return { x: ep.x, y: ep.y };
    }
    return null;
  }

  buildElectronArrowPath(arrowSpec) {
    this._ensureCache();
    if (!arrowSpec || typeof arrowSpec !== 'object') {
      throw new TypeError('buildElectronArrowPath requires an arrow specification object');
    }
    const p0 = this._resolveEndpointPos(arrowSpec.from);
    const p1 = this._resolveEndpointPos(arrowSpec.to);
    if (!p0 || !p1) {
      throw new Error('Unable to resolve electron arrow endpoints');
    }

    const stroke = arrowSpec.color ?? this.arrowColor;
    const strokeWidth = arrowSpec.strokeWidth ?? 2.2;
    if (Array.isArray(arrowSpec.controlPoints) && arrowSpec.controlPoints.length === 2) {
      return new VectorPath({
        segments: [[p0, arrowSpec.controlPoints[0], arrowSpec.controlPoints[1], p1]],
        stroke,
        strokeWidth,
        lineCap: 'round',
        lineJoin: 'round',
      });
    }
    const explicitQ = arrowSpec.controlPoint
      ?? (Array.isArray(arrowSpec.controlPoints) && arrowSpec.controlPoints.length === 1
        ? arrowSpec.controlPoints[0]
        : null);
    if (explicitQ) {
      const c1 = { x: lerp(p0.x, explicitQ.x, 2 / 3), y: lerp(p0.y, explicitQ.y, 2 / 3) };
      const c2 = { x: lerp(p1.x, explicitQ.x, 2 / 3), y: lerp(p1.y, explicitQ.y, 2 / 3) };
      return new VectorPath({
        segments: [[p0, c1, c2, p1]],
        stroke,
        strokeWidth,
        lineCap: 'round',
        lineJoin: 'round',
      });
    }

    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) {
      return new VectorPath({
        segments: [],
        stroke,
        strokeWidth,
        lineCap: 'round',
        lineJoin: 'round',
      });
    }

    const nx = -dy / len;
    const ny = dx / len;
    const kappa = arrowSpec.curvature ?? 28;
    const q = {
      x: (p0.x + p1.x) * 0.5 + 2 * kappa * nx,
      y: (p0.y + p1.y) * 0.5 + 2 * kappa * ny,
    };
    const c1 = { x: lerp(p0.x, q.x, 2 / 3), y: lerp(p0.y, q.y, 2 / 3) };
    const c2 = { x: lerp(p1.x, q.x, 2 / 3), y: lerp(p1.y, q.y, 2 / 3) };

    return new VectorPath({
      segments: [[p0, c1, c2, p1]],
      stroke,
      strokeWidth,
      lineCap: 'round',
      lineJoin: 'round',
    });
  }

  getElectronArrowSubcurve(indexOrId, progress = undefined) {
    this._ensureCache();
    let entry = null;
    if (typeof indexOrId === 'number') {
      if (!Number.isInteger(indexOrId) || indexOrId < 0 || indexOrId >= this._cachedArrows.length) {
        throw new Error(`Electron arrow index out of range: ${indexOrId}`);
      }
      entry = this._cachedArrows[indexOrId];
    } else if (typeof indexOrId === 'string') {
      const targetId = normalizeNfc(indexOrId);
      entry = this._cachedArrows.find((item) => item.spec.id === targetId) ?? null;
      if (!entry) {
        throw new Error(`Unknown electron arrow id "${indexOrId}"`);
      }
    } else {
      throw new TypeError('getElectronArrowSubcurve expects an arrow index or string id');
    }

    const rawProg = progress !== undefined ? progress : (entry.spec.drawProgress ?? this.electronProgress);
    const p = clamp(Number.isFinite(rawProg) ? rawProg : 0, 0, 1);
    return entry.path.subcurve(0, p);
  }

  _computeBondGeometry(bond, drawProg) {
    const a = this._atomMap.get(bond.from);
    const b = this._atomMap.get(bond.to);
    if (!a || !b) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) return null;

    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;

    const rA = this._isLabelVisible(a) ? Math.min(this.atomRadius, 0.38 * len) : 0;
    const rB = this._isLabelVisible(b) ? Math.min(this.atomRadius, 0.38 * len) : 0;
    const pA = { x: a.x + rA * ux, y: a.y + rA * uy };
    const pB = { x: b.x - rB * ux, y: b.y - rB * uy };
    const trimLen = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    if (trimLen < EPS) return null;

    const p = clamp(drawProg, 0, 1);
    const pEnd = { x: lerp(pA.x, pB.x, p), y: lerp(pA.y, pB.y, p) };

    return { bond, pA, pB, pEnd, ux, uy, nx, ny, trimLen, p };
  }

  _computeArrowHeadGeometry(entry, defaultProgress) {
    const rawProg = entry.spec.drawProgress !== null && entry.spec.drawProgress !== undefined
      ? entry.spec.drawProgress
      : defaultProgress;
    const p = clamp(Number.isFinite(rawProg) ? rawProg : 0, 0, 1);
    if (p <= EPS || entry.path.segments.length === 0) return null;

    const sub = entry.path.subcurve(0, p);
    if (sub.segments.length === 0) return null;

    const fullSeg = entry.path.segments[0];
    const chordLen = Math.hypot(fullSeg[3].x - fullSeg[0].x, fullSeg[3].y - fullSeg[0].y);
    const curveLen = cubicLength(fullSeg, 16);
    const effectiveLen = Math.max(chordLen, curveLen);
    const lastSeg = sub.segments[sub.segments.length - 1];
    const tip = lastSeg[3];
    const tan = cubicTangentAt(lastSeg, 1);
    const fallbackDx = lastSeg[3].x - lastSeg[0].x;
    const fallbackDy = lastSeg[3].y - lastSeg[0].y;
    const ang = Math.hypot(tan.x, tan.y) > 1e-9
      ? Math.atan2(tan.y, tan.x)
      : Math.atan2(fallbackDy, fallbackDx);

    const headLen = Math.min(entry.spec.headSize, effectiveLen * p * 0.45);
    if (headLen <= 0.5) {
      return { sub, tip, ang, headLen: 0, wings: [] };
    }

    const isFishhook = entry.spec.headType === 'fishhook'
      || (entry.spec.headType == null && entry.spec.electrons === 1);
    if (isFishhook) {
      const side = Math.sign(entry.spec.curvature) || 1;
      const a1 = ang + side * ARROW_WING_ANGLE;
      const w = {
        x: tip.x - headLen * Math.cos(a1),
        y: tip.y - headLen * Math.sin(a1),
      };
      return { sub, tip, ang, headLen, wings: [w], electrons: 1, headType: 'fishhook' };
    }

    const a1 = ang - ARROW_WING_ANGLE;
    const a2 = ang + ARROW_WING_ANGLE;
    const w1 = { x: tip.x - headLen * Math.cos(a1), y: tip.y - headLen * Math.sin(a1) };
    const w2 = { x: tip.x - headLen * Math.cos(a2), y: tip.y - headLen * Math.sin(a2) };
    return { sub, tip, ang, headLen, wings: [w1, w2], electrons: 2, headType: 'full' };
  }

  _resolveResonanceGeometry() {
    if (!Array.isArray(this.resonanceBrackets) || this.resonanceBrackets.length === 0) {
      return { brackets: [], arrows: [] };
    }
    const brackets = [];
    const byId = new Map();

    for (let i = 0; i < this.resonanceBrackets.length; i++) {
      const spec = this.resonanceBrackets[i];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      if (spec.bounds) {
        minX = spec.bounds.x;
        minY = spec.bounds.y;
        maxX = spec.bounds.x + spec.bounds.width;
        maxY = spec.bounds.y + spec.bounds.height;
      } else if (Array.isArray(spec.atomIds)) {
        for (const aid of spec.atomIds) {
          const atom = this._atomMap.get(normalizeNfc(String(aid)));
          if (!atom) continue;
          const labelVis = this._isLabelVisible(atom);
          const padR = labelVis
            ? Math.max(this.atomRadius, this.fontSize * 0.55)
            : Math.max(8, this.atomRadius * 0.45);
          const elem = labelVis ? normalizeNfc(atom.element ?? '') : '';
          const charCount = elem ? segmentGraphemes(elem).length : 0;
          const padX = labelVis ? Math.max(padR, charCount * this.fontSize * 0.38) : padR;
          minX = Math.min(minX, atom.x - padX);
          minY = Math.min(minY, atom.y - padR);
          maxX = Math.max(maxX, atom.x + padX);
          maxY = Math.max(maxY, atom.y + padR);
          if (atom.charge) {
            const cx = atom.x + (labelVis ? this.fontSize * 0.56 : this.fontSize * 0.32);
            const cy = atom.y - (labelVis ? this.fontSize * 0.42 : this.fontSize * 0.32);
            minX = Math.min(minX, cx - 8);
            minY = Math.min(minY, cy - 8);
            maxX = Math.max(maxX, cx + 8);
            maxY = Math.max(maxY, cy + 8);
          }
        }
      }

      if (!Number.isFinite(minX)) continue;
      const pad = spec.padding ?? 22;
      const x0 = minX - pad;
      const y0 = minY - pad;
      const x1 = maxX + pad;
      const y1 = maxY + pad;
      const lip = Math.min(spec.lipLength ?? 12, Math.max(0, (x1 - x0) * 0.35));

      const rec = {
        index: i,
        id: spec.id ?? `bracket_${i}`,
        x0,
        y0,
        x1,
        y1,
        cx: (x0 + x1) * 0.5,
        cy: (y0 + y1) * 0.5,
        lip,
        color: spec.color ?? this.resonanceBracketColor,
        arrowTo: spec.arrowTo ?? null,
        arrowColor: spec.arrowColor ?? this.resonanceArrowColor,
        label: spec.label ? normalizeNfc(spec.label) : '',
      };
      brackets.push(rec);
      byId.set(rec.id, rec);
    }

    const arrows = [];
    const buildDoubleArrow = (pA, pB, color, idx) => {
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const len = Math.hypot(dx, dy);
      if (len < 6) return;
      const ang = Math.atan2(dy, dx);
      const headLen = Math.min(9, len * 0.28);
      const wingAng = ARROW_WING_ANGLE;
      arrows.push({
        id: `res_arrow_${idx}`,
        from: pA,
        to: pB,
        color,
        headLen,
        aWings: [
          { x: pA.x + headLen * Math.cos(ang - wingAng), y: pA.y + headLen * Math.sin(ang - wingAng) },
          { x: pA.x + headLen * Math.cos(ang + wingAng), y: pA.y + headLen * Math.sin(ang + wingAng) },
        ],
        bWings: [
          { x: pB.x - headLen * Math.cos(ang - wingAng), y: pB.y - headLen * Math.sin(ang - wingAng) },
          { x: pB.x - headLen * Math.cos(ang + wingAng), y: pB.y - headLen * Math.sin(ang + wingAng) },
        ],
      });
    };

    const hasExplicitArrows = brackets.some((b) => b.arrowTo !== null && b.arrowTo !== undefined);
    const arrowEndpointsBetween = (bSrc, bDst) => {
      const leftToRight = bDst.cx >= bSrc.cx;
      const gap = leftToRight ? (bDst.x0 - bSrc.x1) : (bSrc.x0 - bDst.x1);
      if (gap < 6) return null;
      const margin = gap > 26 ? 10 : Math.max(2, gap * 0.2);
      const pA = leftToRight ? { x: bSrc.x1 + margin, y: bSrc.cy } : { x: bSrc.x0 - margin, y: bSrc.cy };
      const pB = leftToRight ? { x: bDst.x0 - margin, y: bDst.cy } : { x: bDst.x1 + margin, y: bDst.cy };
      return { pA, pB };
    };
    for (let i = 0; i < brackets.length; i++) {
      const b1 = brackets[i];
      if (b1.arrowTo !== null && b1.arrowTo !== undefined) {
        if (typeof b1.arrowTo === 'object' && Number.isFinite(b1.arrowTo.x) && Number.isFinite(b1.arrowTo.y)) {
          const sx = b1.arrowTo.x >= b1.cx ? b1.x1 + 10 : b1.x0 - 10;
          buildDoubleArrow({ x: sx, y: b1.cy }, b1.arrowTo, b1.arrowColor, arrows.length);
        } else {
          const target = typeof b1.arrowTo === 'number'
            ? brackets[b1.arrowTo]
            : byId.get(normalizeNfc(String(b1.arrowTo)));
          if (target && target !== b1) {
            const pair = arrowEndpointsBetween(b1, target);
            if (pair) buildDoubleArrow(pair.pA, pair.pB, b1.arrowColor, arrows.length);
          }
        }
      } else if (!hasExplicitArrows && this.showResonanceArrows && i < brackets.length - 1) {
        const b2 = brackets[i + 1];
        const pair = arrowEndpointsBetween(b1, b2);
        if (pair) buildDoubleArrow(pair.pA, pair.pB, b1.arrowColor, arrows.length);
      }
    }

    return { brackets, arrows };
  }

  getLocalBounds() {
    this._ensureCache();
    const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

    const drawP = clamp(Number.isFinite(this.drawProgress) ? this.drawProgress : 1, 0, 1);
    const elecP = clamp(Number.isFinite(this.electronProgress) ? this.electronProgress : 1, 0, 1);
    const orbOp = clamp(Number.isFinite(this.orbitalOpacity) ? this.orbitalOpacity : 1, 0, 1);

    // 1. Orbital lobes
    if (orbOp > 0.001) {
      for (const orb of this._cachedOrbitals) {
        if (orb.opacity <= 0.001) continue;
        for (const lobe of orb.lobes) {
          for (const seg of lobe.segments) {
            expandBoundsWithCubic(bounds, seg);
          }
        }
      }
    }

    // 2. Bonds
    if (drawP > EPS) {
      for (const bond of this.bonds) {
        const bg = this._computeBondGeometry(bond, drawP);
        if (!bg) continue;
        if (bond.type === 'single') {
          expandBoundsWithPoint(bounds, bg.pA.x, bg.pA.y);
          expandBoundsWithPoint(bounds, bg.pEnd.x, bg.pEnd.y);
          if (bond.aromatic) {
            const off = this.bondSpacing * 0.7;
            expandBoundsWithPoint(bounds, bg.pA.x + bg.nx * off, bg.pA.y + bg.ny * off);
            expandBoundsWithPoint(bounds, bg.pEnd.x + bg.nx * off, bg.pEnd.y + bg.ny * off);
          }
        } else if (bond.type === 'double') {
          const half = this.bondSpacing * 0.5;
          for (const s of [-1, 1]) {
            expandBoundsWithPoint(bounds, bg.pA.x + s * half * bg.nx, bg.pA.y + s * half * bg.ny);
            expandBoundsWithPoint(bounds, bg.pEnd.x + s * half * bg.nx, bg.pEnd.y + s * half * bg.ny);
          }
        } else if (bond.type === 'triple') {
          for (const s of [-1, 0, 1]) {
            const off = s * this.bondSpacing;
            expandBoundsWithPoint(bounds, bg.pA.x + off * bg.nx, bg.pA.y + off * bg.ny);
            expandBoundsWithPoint(bounds, bg.pEnd.x + off * bg.nx, bg.pEnd.y + off * bg.ny);
          }
        } else if (bond.type === 'wedge') {
          const wp = lerp(1.2, this.wedgeWidth, bg.p);
          expandBoundsWithPoint(bounds, bg.pA.x + 1.2 * bg.nx, bg.pA.y + 1.2 * bg.ny);
          expandBoundsWithPoint(bounds, bg.pA.x - 1.2 * bg.nx, bg.pA.y - 1.2 * bg.ny);
          expandBoundsWithPoint(bounds, bg.pEnd.x + wp * bg.nx, bg.pEnd.y + wp * bg.ny);
          expandBoundsWithPoint(bounds, bg.pEnd.x - wp * bg.nx, bg.pEnd.y - wp * bg.ny);
        } else if (bond.type === 'dash') {
          const n = this.dashCount;
          for (let k = 0; k < n; k++) {
            const uk = k / (n - 1);
            if (uk > bg.p + 1e-9) break;
            const cx = lerp(bg.pA.x, bg.pB.x, uk);
            const cy = lerp(bg.pA.y, bg.pB.y, uk);
            const wk = lerp(1.2, this.wedgeWidth, uk);
            expandBoundsWithPoint(bounds, cx + wk * bg.nx, cy + wk * bg.ny);
            expandBoundsWithPoint(bounds, cx - wk * bg.nx, cy - wk * bg.ny);
          }
        }
      }
    }

    // 3. Visible atom labels, depth spheres & formal charges
    for (const atom of this.atoms) {
      const labelVisible = this._isLabelVisible(atom);
      if (this.depthShading && drawP > EPS && (labelVisible || this.depthShadeSkeletal)) {
        const baseR = this.depthSphereRadius ?? Math.max(12, this.atomRadius * 0.85);
        const r = (labelVisible ? baseR : baseR * 0.38) * drawP;
        if (r > 0.5) {
          expandBoundsWithPoint(bounds, atom.x - r, atom.y - r);
          expandBoundsWithPoint(bounds, atom.x + r, atom.y + r);
        }
      }
      if (labelVisible) {
        const elem = normalizeNfc(atom.element ?? '');
        const charCount = elem ? segmentGraphemes(elem).length : 0;
        const rY = Math.max(this.atomRadius, this.fontSize * 0.55);
        const rX = Math.max(rY, charCount * this.fontSize * 0.38);
        expandBoundsWithPoint(bounds, atom.x - rX, atom.y - rY);
        expandBoundsWithPoint(bounds, atom.x + rX, atom.y + rY);
      }
      if (atom.charge) {
        const chargeText = normalizeNfc(String(atom.charge));
        const chargeFontSize = Math.max(11, Math.round(this.fontSize * 0.62));
        const chargeChars = Math.max(1, segmentGraphemes(chargeText).length);
        const cx = atom.x + (labelVisible ? this.fontSize * 0.56 : this.fontSize * 0.32);
        const cy = atom.y - (labelVisible ? this.fontSize * 0.42 : this.fontSize * 0.32);
        const crY = Math.max(6, this.fontSize * 0.35, chargeFontSize * 0.55);
        const crX = Math.max(crY, chargeChars * chargeFontSize * 0.38);
        expandBoundsWithPoint(bounds, cx - crX, cy - crY);
        expandBoundsWithPoint(bounds, cx + crX, cy + crY);
      }
    }

    // 4. Lone-pair dots
    if (drawP > EPS) {
      const rDot = this.lonePairDotRadius * drawP;
      for (const lp of this._cachedLonePairs) {
        for (const d of lp.dots) {
          expandBoundsWithPoint(bounds, d.x - rDot, d.y - rDot);
          expandBoundsWithPoint(bounds, d.x + rDot, d.y + rDot);
        }
      }
    }

    // 5. Curved electron-pushing arrows (honoring per-arrow drawProgress)
    for (const entry of this._cachedArrows) {
      const head = this._computeArrowHeadGeometry(entry, elecP);
      if (!head) continue;
      for (const seg of head.sub.segments) {
        expandBoundsWithCubic(bounds, seg);
      }
      expandBoundsWithPoint(bounds, head.tip.x, head.tip.y);
      for (const w of head.wings) {
        expandBoundsWithPoint(bounds, w.x, w.y);
      }
    }

    // 6. Resonance brackets & <-> arrows
    const resGeom = this._resolveResonanceGeometry();
    for (const br of resGeom.brackets) {
      const padW = this.resonanceBracketWidth * 0.5;
      expandBoundsWithPoint(bounds, br.x0 - padW, br.y0 - padW);
      expandBoundsWithPoint(bounds, br.x1 + padW, br.y1 + padW);
      if (br.label) {
        const lblFs = Math.max(12, Math.round(this.fontSize * 0.58));
        const lblW = Math.max(16, segmentGraphemes(br.label).length * lblFs * 0.56);
        expandBoundsWithPoint(bounds, br.cx - lblW * 0.5, br.y1 + 6);
        expandBoundsWithPoint(bounds, br.cx + lblW * 0.5, br.y1 + 8 + lblFs);
      }
    }
    for (const ra of resGeom.arrows) {
      expandBoundsWithPoint(bounds, ra.from.x, ra.from.y);
      expandBoundsWithPoint(bounds, ra.to.x, ra.to.y);
      for (const w of ra.aWings) expandBoundsWithPoint(bounds, w.x, w.y);
      for (const w of ra.bWings) expandBoundsWithPoint(bounds, w.x, w.y);
    }

    if (!Number.isFinite(bounds.minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    const w = Math.max(0, bounds.maxX - bounds.minX);
    const h = Math.max(0, bounds.maxY - bounds.minY);
    return {
      x: normZero(bounds.minX),
      y: normZero(bounds.minY),
      width: normZero(w),
      height: normZero(h),
    };
  }

  getAuditSubBounds(_frame = 0) {
    this._ensureCache();
    const m = this.getWorldMatrix();
    const toWorldBox = (minX, minY, maxX, maxY) => {
      const p1 = transformPoint(m, minX, minY);
      const p2 = transformPoint(m, maxX, minY);
      const p3 = transformPoint(m, maxX, maxY);
      const p4 = transformPoint(m, minX, maxY);
      const wx0 = Math.min(p1.x, p2.x, p3.x, p4.x);
      const wy0 = Math.min(p1.y, p2.y, p3.y, p4.y);
      const wx1 = Math.max(p1.x, p2.x, p3.x, p4.x);
      const wy1 = Math.max(p1.y, p2.y, p3.y, p4.y);
      return {
        x: normZero(wx0),
        y: normZero(wy0),
        width: normZero(Math.max(0, wx1 - wx0)),
        height: normZero(Math.max(0, wy1 - wy0)),
      };
    };

    const subs = [];
    const elecP = clamp(Number.isFinite(this.electronProgress) ? this.electronProgress : 1, 0, 1);

    for (const atom of this.atoms) {
      const labelVisible = this._isLabelVisible(atom);
      if (labelVisible) {
        const elem = normalizeNfc(atom.element ?? '');
        const charCount = elem ? segmentGraphemes(elem).length : 0;
        const rY = Math.max(this.atomRadius, this.fontSize * 0.55);
        const rX = Math.max(rY, charCount * this.fontSize * 0.38);
        subs.push({
          id: `${this.id}_atom_${atom.id}`,
          kind: 'atom-label',
          label: elem,
          ...toWorldBox(atom.x - rX, atom.y - rY, atom.x + rX, atom.y + rY),
        });
      }
      if (atom.charge) {
        const chargeText = normalizeNfc(String(atom.charge));
        const chargeFontSize = Math.max(11, Math.round(this.fontSize * 0.62));
        const chargeChars = Math.max(1, segmentGraphemes(chargeText).length);
        const cx = atom.x + (labelVisible ? this.fontSize * 0.56 : this.fontSize * 0.32);
        const cy = atom.y - (labelVisible ? this.fontSize * 0.42 : this.fontSize * 0.32);
        const crY = Math.max(6, this.fontSize * 0.35, chargeFontSize * 0.55);
        const crX = Math.max(crY, chargeChars * chargeFontSize * 0.38);
        subs.push({
          id: `${this.id}_charge_${atom.id}`,
          kind: 'atom-charge',
          label: chargeText,
          ...toWorldBox(cx - crX, cy - crY, cx + crX, cy + crY),
        });
      }
    }

    for (const entry of this._cachedArrows) {
      const head = this._computeArrowHeadGeometry(entry, elecP);
      if (!head) continue;
      const ab = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const seg of head.sub.segments) expandBoundsWithCubic(ab, seg);
      expandBoundsWithPoint(ab, head.tip.x, head.tip.y);
      for (const w of head.wings) expandBoundsWithPoint(ab, w.x, w.y);
      if (Number.isFinite(ab.minX)) {
        subs.push({
          id: `${this.id}_arrow_${entry.spec.id}`,
          kind: 'curved-arrow',
          ...toWorldBox(ab.minX, ab.minY, ab.maxX, ab.maxY),
        });
      }
    }

    const resGeom = this._resolveResonanceGeometry();
    for (const br of resGeom.brackets) {
      const padW = this.resonanceBracketWidth * 0.5;
      let maxY = br.y1 + padW;
      if (br.label) {
        const lblFs = Math.max(12, Math.round(this.fontSize * 0.58));
        maxY = Math.max(maxY, br.y1 + 8 + lblFs);
      }
      subs.push({
        id: `${this.id}_bracket_${br.id}`,
        kind: 'resonance-bracket',
        ...(br.label ? { label: br.label } : {}),
        ...toWorldBox(br.x0 - padW, br.y0 - padW, br.x1 + padW, maxY),
      });
    }
    for (const ra of resGeom.arrows) {
      const ab = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      expandBoundsWithPoint(ab, ra.from.x, ra.from.y);
      expandBoundsWithPoint(ab, ra.to.x, ra.to.y);
      for (const w of ra.aWings) expandBoundsWithPoint(ab, w.x, w.y);
      for (const w of ra.bWings) expandBoundsWithPoint(ab, w.x, w.y);
      if (Number.isFinite(ab.minX)) {
        subs.push({
          id: `${this.id}_${ra.id}`,
          kind: 'resonance-arrow',
          ...toWorldBox(ab.minX, ab.minY, ab.maxX, ab.maxY),
        });
      }
    }

    return subs;
  }

  animateMechanism(timeline, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('animateMechanism requires a Timeline instance');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError(
        `animateMechanism opts must be an object, got ${Array.isArray(opts) ? 'array' : typeof opts}`,
      );
    }
    const safeOpts = opts ?? {};
    const ease = safeOpts.ease ?? 'power3.inOut';
    resolveEasing(ease);

    const rawStart = safeOpts.at !== undefined ? safeOpts.at : safeOpts.start;
    const startName = safeOpts.at !== undefined ? 'opts.at' : 'opts.start';
    const start = rawStart !== undefined
      ? assertNonNegativeNumber(rawStart, startName)
      : assertNonNegativeNumber(timeline.cursor ?? 0, 'timeline.cursor');
    const bondDuration = assertPositiveNumber(safeOpts.bondDuration ?? 0.8, 'opts.bondDuration');
    const arrowDuration = assertPositiveNumber(safeOpts.arrowDuration ?? 0.6, 'opts.arrowDuration');
    const arrowDelay = assertNonNegativeNumber(safeOpts.arrowDelay ?? 0.1, 'opts.arrowDelay');
    const bondSfx = safeOpts.bondSfx !== undefined ? safeOpts.bondSfx : 'pen';
    const arrowSfx = safeOpts.arrowSfx !== undefined ? safeOpts.arrowSfx : 'whoosh';
    const completeSfx = safeOpts.completeSfx !== undefined ? safeOpts.completeSfx : 'chime';

    const hasArrows = this.electronArrows.length > 0;
    const hasPriorTween = timeline.tweens.some(
      (tw) => tw.target === this && ('drawProgress' in tw.props || 'electronProgress' in tw.props),
    );
    if (!hasPriorTween && safeOpts.fromZero !== false) {
      this.drawProgress = 0;
      if (hasArrows) this.electronProgress = 0;
    }

    timeline.registerTarget(this);

    timeline.to(
      this,
      { drawProgress: 1 },
      {
        at: start,
        from: { drawProgress: 0 },
        duration: bondDuration,
        ease,
        sfx: bondSfx || undefined,
        advance: false,
      },
    );

    if (hasArrows) {
      timeline.to(
        this,
        { electronProgress: 1 },
        {
          at: start + bondDuration + arrowDelay,
          from: { electronProgress: 0 },
          duration: arrowDuration,
          ease,
          sfx: arrowSfx || undefined,
          advance: false,
        },
      );
    }

    const endAt = start + bondDuration + (hasArrows ? arrowDelay + arrowDuration : 0);
    if (completeSfx) {
      timeline.sfx(completeSfx, endAt);
    }

    const shouldAdvance = safeOpts.advance !== undefined ? safeOpts.advance : safeOpts.at === undefined;
    if (shouldAdvance) {
      timeline.cursor = Math.max(timeline.cursor, endAt);
    }
    return timeline;
  }

  draw(ctx) {
    if (!ctx) return;
    this._ensureCache();

    const drawP = clamp(Number.isFinite(this.drawProgress) ? this.drawProgress : 1, 0, 1);
    const elecP = clamp(Number.isFinite(this.electronProgress) ? this.electronProgress : 1, 0, 1);
    const orbOp = clamp(Number.isFinite(this.orbitalOpacity) ? this.orbitalOpacity : 1, 0, 1);

    // 1. Hybrid orbital lobes
    if (orbOp > 0.001 && this._cachedOrbitals.length > 0) {
      for (const orb of this._cachedOrbitals) {
        const effOp = orbOp * orb.opacity;
        if (effOp <= 0.001) continue;
        ctx.save();
        ctx.globalAlpha *= effOp;
        for (const lobe of orb.lobes) {
          lobe.draw(ctx);
        }
        ctx.restore();
      }
    }

    // 2. Skeletal & stereochemical bonds
    if (drawP > EPS && this.bonds.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const bond of this.bonds) {
        const bg = this._computeBondGeometry(bond, drawP);
        if (!bg) continue;
        const bColor = bond.color ?? this.bondColor;
        const bWidth = bond.strokeWidth ?? this.bondStrokeWidth;
        ctx.strokeStyle = bColor;
        ctx.fillStyle = bColor;
        ctx.lineWidth = bWidth;

        if (bond.type === 'single') {
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(bg.pA.x, bg.pA.y);
          ctx.lineTo(bg.pEnd.x, bg.pEnd.y);
          ctx.stroke();

          if (bond.aromatic) {
            const off = this.bondSpacing * 0.7;
            ctx.save();
            ctx.lineWidth = bWidth * 0.8;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(bg.pA.x + bg.nx * off, bg.pA.y + bg.ny * off);
            ctx.lineTo(bg.pEnd.x + bg.nx * off, bg.pEnd.y + bg.ny * off);
            ctx.stroke();
            ctx.restore();
          }
        } else if (bond.type === 'double') {
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
          const half = this.bondSpacing * 0.5;
          for (const s of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(bg.pA.x + s * half * bg.nx, bg.pA.y + s * half * bg.ny);
            ctx.lineTo(bg.pEnd.x + s * half * bg.nx, bg.pEnd.y + s * half * bg.ny);
            ctx.stroke();
          }
        } else if (bond.type === 'triple') {
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
          for (const s of [-1, 0, 1]) {
            const off = s * this.bondSpacing;
            ctx.beginPath();
            ctx.moveTo(bg.pA.x + off * bg.nx, bg.pA.y + off * bg.ny);
            ctx.lineTo(bg.pEnd.x + off * bg.nx, bg.pEnd.y + off * bg.ny);
            ctx.stroke();
          }
        } else if (bond.type === 'wedge') {
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
          const wp = lerp(1.2, this.wedgeWidth, bg.p);
          ctx.beginPath();
          ctx.moveTo(bg.pA.x + 1.2 * bg.nx, bg.pA.y + 1.2 * bg.ny);
          ctx.lineTo(bg.pA.x - 1.2 * bg.nx, bg.pA.y - 1.2 * bg.ny);
          ctx.lineTo(bg.pEnd.x - wp * bg.nx, bg.pEnd.y - wp * bg.ny);
          ctx.lineTo(bg.pEnd.x + wp * bg.nx, bg.pEnd.y + wp * bg.ny);
          ctx.closePath();
          ctx.fill();
        } else if (bond.type === 'dash') {
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
          const n = this.dashCount;
          ctx.lineWidth = Math.max(1.5, bWidth * 0.9);
          for (let k = 0; k < n; k++) {
            const uk = k / (n - 1);
            if (uk > bg.p + 1e-9) break;
            const cx = lerp(bg.pA.x, bg.pB.x, uk);
            const cy = lerp(bg.pA.y, bg.pB.y, uk);
            const wk = lerp(1.2, this.wedgeWidth, uk);
            ctx.beginPath();
            ctx.moveTo(cx - wk * bg.nx, cy - wk * bg.ny);
            ctx.lineTo(cx + wk * bg.nx, cy + wk * bg.ny);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // 2.5. Subtle 2.5D radial depth shading discs behind atom labels
    if (this.depthShading && drawP > EPS) {
      const baseR = this.depthSphereRadius ?? Math.max(12, this.atomRadius * 0.85);
      const hiColor = blendColorRgb(this.depthBaseColor, this.depthHighlightColor, this.depthHighlightOpacity);
      ctx.save();
      for (const atom of this.atoms) {
        const labelVis = this._isLabelVisible(atom);
        if (!labelVis && !this.depthShadeSkeletal) continue;
        const r = (labelVis ? baseR : baseR * 0.38) * drawP;
        if (r <= 0.5) continue;
        if (typeof ctx.createRadialGradient === 'function') {
          const grad = ctx.createRadialGradient(
            atom.x - 0.3 * r,
            atom.y - 0.3 * r,
            0.08 * r,
            atom.x,
            atom.y,
            r,
          );
          grad.addColorStop(0, hiColor);
          grad.addColorStop(0.65, this.depthBaseColor);
          grad.addColorStop(1, PALETTE.bg);
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = this.depthBaseColor;
        }
        ctx.beginPath();
        if (typeof ctx.arc === 'function') {
          ctx.arc(atom.x, atom.y, r, 0, Math.PI * 2);
        } else {
          ctx.moveTo(atom.x - r, atom.y);
          ctx.lineTo(atom.x, atom.y - r);
          ctx.lineTo(atom.x + r, atom.y);
          ctx.lineTo(atom.x, atom.y + r);
          ctx.closePath();
        }
        ctx.fill();
      }
      ctx.restore();
    }

    // 3. Atom labels & formal charges
    const fontFamily = resolveFontFamily(this.fontFamily);
    this.fontFamily = fontFamily;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chargeFontSize = Math.max(11, Math.round(this.fontSize * 0.62));

    for (const atom of this.atoms) {
      const labelVisible = this._isLabelVisible(atom);
      if (labelVisible) {
        const elem = normalizeNfc(atom.element);
        if (elem) {
          ctx.font = `normal ${this.fontWeight} ${this.fontSize}px ${fontFamily}`;
          ctx.fillStyle = atom.color ?? this.color;
          ctx.fillText(elem, atom.x, atom.y);
        }
      }
      if (atom.charge) {
        const chargeText = normalizeNfc(String(atom.charge));
        const cx = atom.x + (labelVisible ? this.fontSize * 0.56 : this.fontSize * 0.32);
        const cy = atom.y - (labelVisible ? this.fontSize * 0.42 : this.fontSize * 0.32);
        ctx.font = `normal 600 ${chargeFontSize}px ${fontFamily}`;
        ctx.fillStyle = this.chargeColor;
        ctx.fillText(chargeText, cx, cy);
      }
    }
    ctx.restore();

    // 4. Lewis lone-pair dots
    if (drawP > EPS && this._cachedLonePairs.length > 0 && this.lonePairDotRadius > 0) {
      const rDot = this.lonePairDotRadius * drawP;
      ctx.save();
      for (const lp of this._cachedLonePairs) {
        ctx.fillStyle = lp.color;
        for (const d of lp.dots) {
          ctx.beginPath();
          ctx.arc(d.x, d.y, rDot, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 5. Curved electron-pushing arrows (honoring per-arrow drawProgress)
    if (this._cachedArrows.length > 0) {
      for (const entry of this._cachedArrows) {
        const head = this._computeArrowHeadGeometry(entry, elecP);
        if (!head) continue;
        head.sub.draw(ctx);

        if (head.headLen > 0.5 && head.wings.length > 0) {
          const arrowColor = entry.spec.color ?? this.arrowColor;
          ctx.save();
          ctx.strokeStyle = arrowColor;
          ctx.fillStyle = arrowColor;
          ctx.lineWidth = entry.spec.strokeWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

          if (head.headType === 'fishhook' || head.electrons === 1) {
            ctx.beginPath();
            ctx.moveTo(head.tip.x, head.tip.y);
            ctx.lineTo(head.wings[0].x, head.wings[0].y);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.moveTo(head.tip.x, head.tip.y);
            ctx.lineTo(head.wings[0].x, head.wings[0].y);
            ctx.lineTo(head.wings[1].x, head.wings[1].y);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    // 6. Resonance contributor brackets [ ... ] & <-> arrows
    const resGeom = this._resolveResonanceGeometry();
    if (resGeom.brackets.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);

      for (const br of resGeom.brackets) {
        if (this.resonanceBracketWidth > 0) {
          ctx.strokeStyle = br.color;
          ctx.lineWidth = this.resonanceBracketWidth;
          // Left bracket
          ctx.beginPath();
          ctx.moveTo(br.x0 + br.lip, br.y0);
          ctx.lineTo(br.x0, br.y0);
          ctx.lineTo(br.x0, br.y1);
          ctx.lineTo(br.x0 + br.lip, br.y1);
          // Right bracket
          ctx.moveTo(br.x1 - br.lip, br.y0);
          ctx.lineTo(br.x1, br.y0);
          ctx.lineTo(br.x1, br.y1);
          ctx.lineTo(br.x1 - br.lip, br.y1);
          ctx.stroke();
        }

        if (br.label && typeof ctx.fillText === 'function') {
          const lblFs = Math.max(12, Math.round(this.fontSize * 0.58));
          ctx.font = `normal 500 ${lblFs}px ${fontFamily}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = br.color;
          ctx.fillText(br.label, br.cx, br.y1 + 6);
        }
      }

      for (const ra of resGeom.arrows) {
        ctx.strokeStyle = ra.color;
        ctx.fillStyle = ra.color;
        ctx.lineWidth = Math.max(1.5, this.resonanceBracketWidth);
        ctx.beginPath();
        ctx.moveTo(ra.from.x, ra.from.y);
        ctx.lineTo(ra.to.x, ra.to.y);
        ctx.stroke();

        for (const [tip, wings] of [[ra.from, ra.aWings], [ra.to, ra.bWings]]) {
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          ctx.lineTo(wings[0].x, wings[0].y);
          ctx.lineTo(wings[1].x, wings[1].y);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }
}

function smoothstep(s) {
  return s * s * (3 - 2 * s);
}

export function createReactionCoordinatePlot(opts = {}) {
  const width = assertPositiveNumber(opts.width ?? 760, 'width');
  const height = assertPositiveNumber(opts.height ?? 420, 'height');
  const reactantEnergy = assertFiniteNumber(opts.reactantEnergy ?? 0, 'reactantEnergy');
  const activationEnergy = assertFiniteNumber(opts.activationEnergy ?? 1.0, 'activationEnergy');
  const productEnergy = assertFiniteNumber(opts.productEnergy ?? -0.35, 'productEnergy');
  const peakCoord = assertFiniteNumber(opts.peakCoord ?? 0.5, 'peakCoord');
  const sigma = assertPositiveNumber(opts.sigma ?? 0.16, 'sigma');

  if (peakCoord <= 0.05 || peakCoord >= 0.95) {
    throw new RangeError(`peakCoord must be strictly inside (0.05, 0.95), got ${peakCoord}`);
  }
  if (activationEnergy < Math.max(reactantEnergy, productEnergy)) {
    throw new RangeError(
      `activationEnergy (${activationEnergy}) must be >= max(reactantEnergy, productEnergy)`,
    );
  }

  const reactantLabel = normalizeNfc(opts.reactantLabel ?? 'Chất phản ứng');
  const productLabel = normalizeNfc(opts.productLabel ?? 'Sản phẩm');
  const transitionLabel = normalizeNfc(opts.transitionLabel ?? 'Trạng thái chuyển tiếp ‡');
  const xLabel = normalizeNfc(opts.xLabel ?? 'Tiến trình phản ứng (ξ)');
  const yLabel = normalizeNfc(opts.yLabel ?? 'Năng lượng tự do (G)');
  const reactionProgress = clamp(
    assertFiniteNumber(opts.reactionProgress ?? 0, 'reactionProgress'),
    0,
    1,
  );
  const curveColor = opts.curveColor ?? PALETTE.inkPure;
  const barrierColor = opts.barrierColor ?? PALETTE.accentAmber;
  const markerColor = opts.markerColor ?? PALETTE.accentAmber;
  const showLabels = opts.showLabels ?? true;

  const gaussian = (xi) => Math.exp(-((xi - peakCoord) * (xi - peakCoord)) / (2 * sigma * sigma));
  const g0 = gaussian(0);
  const g1 = gaussian(1);

  const evaluateEnergy = (xiRaw) => {
    const xi = clamp(xiRaw, 0, 1);
    if (xi <= peakCoord) {
      const denomL = 1 - g0;
      const bL = denomL < 1e-12
        ? smoothstep(clamp(xi / peakCoord, 0, 1))
        : (gaussian(xi) - g0) / denomL;
      return lerp(reactantEnergy, activationEnergy, clamp(bL, 0, 1));
    }
    const denomR = 1 - g1;
    const bR = denomR < 1e-12
      ? smoothstep(clamp((1 - xi) / (1 - peakCoord), 0, 1))
      : (gaussian(xi) - g1) / denomR;
    return lerp(productEnergy, activationEnergy, clamp(bR, 0, 1));
  };

  const minE = Math.min(reactantEnergy, productEnergy);
  const span = Math.max(0.5, activationEnergy - minE);
  const yMin = minE - 0.35 * span;
  const yMax = activationEnergy + 0.35 * span;

  const group = new Group({
    idPrefix: 'reaction_plot',
    id: opts.id,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    scaleX: opts.scaleX ?? opts.scale ?? 1,
    scaleY: opts.scaleY ?? opts.scale ?? 1,
    rotation: opts.rotation ?? 0,
    opacity: opts.opacity ?? 1,
    visible: opts.visible ?? true,
    zIndex: opts.zIndex ?? 0,
    meta: opts.meta,
  });

  const axes = new Axes({
    width,
    height,
    xRange: [0, 1, 0.25],
    yRange: [yMin, yMax],
    xLabel,
    yLabel,
    showGrid: opts.showGrid ?? false,
    showTicks: opts.showTicks ?? true,
    showTickLabels: opts.showTickLabels ?? true,
  });

  const curve = axes.plot(evaluateEnergy, {
    xRange: [0, 1],
    samples: 160,
    stroke: curveColor,
    strokeWidth: 2.8,
  });

  const barrierArrow = new VectorArrow({
    from: axes.c2p(peakCoord, reactantEnergy),
    to: axes.c2p(peakCoord, activationEnergy),
    color: barrierColor,
    label: normalizeNfc('Ea'),
    doubleHeaded: true,
    strokeWidth: 2,
    headSize: 10,
    meta: { allowOverlap: true },
  });

  const enthalpyArrow = new VectorArrow({
    from: axes.c2p(0.86, reactantEnergy),
    to: axes.c2p(0.86, productEnergy),
    color: PALETTE.inkMuted,
    label: normalizeNfc('ΔG'),
    strokeWidth: 1.8,
    headSize: 9,
    meta: { allowOverlap: true },
  });

  const evaluateProgress = (xi) => {
    const clampedXi = clamp(Number.isFinite(xi) ? xi : 0, 0, 1);
    const energy = evaluateEnergy(clampedXi);
    const p = axes.c2p(clampedXi, energy);
    return { xi: clampedXi, energy, px: normZero(p.x), py: normZero(p.y) };
  };

  const initPt = evaluateProgress(reactionProgress);
  const marker = VectorPath.circle(0, 0, 7, {
    x: initPt.px,
    y: initPt.py,
    fill: markerColor,
    fillOpacity: 1,
    stroke: PALETTE.inkPure,
    strokeWidth: 1.5,
    meta: { allowOverlap: true },
  });

  axes.add(barrierArrow, enthalpyArrow, marker);

  if (showLabels) {
    const pR = axes.c2p(0.08, reactantEnergy);
    const pP = axes.c2p(0.92, productEnergy);
    const pTS = axes.c2p(peakCoord, activationEnergy);

    const lblR = new TextNode({
      text: reactantLabel,
      x: clamp(pR.x + 8, -width * 0.44, width * 0.44),
      y: clamp(pR.y - 22, -height * 0.44, height * 0.44),
      fontSize: 15,
      color: PALETTE.inkMuted,
      align: 'left',
      meta: { allowOverlap: true },
    });
    const lblP = new TextNode({
      text: productLabel,
      x: clamp(pP.x - 8, -width * 0.44, width * 0.44),
      y: clamp(pP.y - 22, -height * 0.44, height * 0.44),
      fontSize: 15,
      color: PALETTE.inkMuted,
      align: 'right',
      meta: { allowOverlap: true },
    });
    const lblTS = new TextNode({
      text: transitionLabel,
      x: clamp(pTS.x, -width * 0.44, width * 0.44),
      y: clamp(pTS.y - 24, -height * 0.44, height * 0.44),
      fontSize: 15,
      color: PALETTE.ink,
      align: 'center',
      meta: { allowOverlap: true },
    });
    axes.add(lblR, lblP, lblTS);
  }

  group.add(axes);

  return {
    group,
    axes,
    curve,
    barrierArrow,
    enthalpyArrow,
    marker,
    evaluateProgress,
  };
}

export function syncStoichiometry(timeline, mathExpr, mappings, opts = {}) {
  if (!timeline || typeof timeline.to !== 'function') {
    throw new TypeError('syncStoichiometry requires a Timeline instance');
  }
  if (!mathExpr || typeof mathExpr.getPart !== 'function') {
    throw new TypeError('syncStoichiometry requires a MathExpr instance with getPart()');
  }
  if (!Array.isArray(mappings)) {
    throw new TypeError('syncStoichiometry requires mappings to be an array');
  }

  const ease = opts.ease ?? 'back.out';
  resolveEasing(ease);

  const start = opts.start !== undefined
    ? assertFiniteNumber(opts.start, 'opts.start')
    : timeline.cursor;
  const stepDelay = assertNonNegativeNumber(opts.stepDelay ?? 0.28, 'opts.stepDelay');
  const holdDuration = assertPositiveNumber(opts.holdDuration ?? 0.55, 'opts.holdDuration');
  const highlightColor = opts.highlightColor ?? PALETTE.accentAmber;
  const sfx = opts.sfx !== undefined ? opts.sfx : 'tick';
  const sfxPitchStep = assertFiniteNumber(opts.sfxPitchStep ?? 0.04, 'opts.sfxPitchStep');
  const balancedSfx = opts.balancedSfx !== undefined ? opts.balancedSfx : 'chime';
  const stage = opts.stage ?? null;

  const highlights = [];
  let sfxCount = 0;

  mappings.forEach((m, idx) => {
    if (!m || typeof m !== 'object' || m.partId == null) {
      throw new TypeError(`Stoichiometry mapping at index ${idx} requires a partId`);
    }
    const partId = String(m.partId);
    const part = mathExpr.getPart(partId);
    if (!part) {
      throw new Error(`Unknown MathExpr part "${partId}" in syncStoichiometry`);
    }

    const hl = new HighlightBox({
      target: mathExpr,
      partId,
      color: highlightColor,
      fill: PALETTE.accentAmberGlow,
      fillOpacity: 0.14,
      padding: 8,
      drawProgress: 0,
      meta: { allowOverlap: true },
    });

    if (mathExpr.parent && typeof mathExpr.parent.add === 'function') {
      mathExpr.parent.add(hl);
    } else if (stage && typeof stage.add === 'function') {
      stage.add(hl);
    }

    const stepAt = start + idx * stepDelay;
    const revealDur = Math.max(0.05, holdDuration * 0.45);
    let stepSfx;
    if (sfx) {
      stepSfx = typeof sfx === 'string'
        ? { preset: sfx, pitch: 1 + idx * sfxPitchStep }
        : { ...sfx, pitch: (sfx.pitch ?? 1) + idx * sfxPitchStep };
      sfxCount++;
    }

    timeline.to(
      hl,
      { drawProgress: 1 },
      {
        at: stepAt,
        from: { drawProgress: 0 },
        duration: revealDur,
        ease,
        sfx: stepSfx,
        advance: false,
      },
    );

    if (!opts.keepHighlights) {
      timeline.to(
        hl,
        { drawProgress: 0 },
        {
          at: stepAt + holdDuration,
          duration: Math.max(0.05, holdDuration * 0.35),
          ease: 'power2.in',
          advance: false,
        },
      );
    }

    if (m.molecule) {
      squashStretch(m.molecule, m.scalePulse ?? 1.12, {
        timeline,
        at: stepAt,
        duration: holdDuration,
        ease,
        returnToRest: true,
        advance: false,
      });
    }

    highlights.push(hl);
  });

  const endAt = start + Math.max(0, mappings.length - 1) * stepDelay + holdDuration;
  if (balancedSfx) {
    timeline.sfx(balancedSfx, endAt);
    sfxCount++;
  }

  const shouldAdvance = opts.advance !== undefined ? opts.advance : opts.at === undefined;
  if (shouldAdvance) {
    timeline.cursor = Math.max(timeline.cursor, endAt);
  }

  return {
    timeline,
    highlights,
    sfxCount,
  };
}
