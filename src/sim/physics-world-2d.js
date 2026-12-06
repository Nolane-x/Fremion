/**
 * Pre-Baked Deterministic 2D Rigid-Body & XPBD Physics Simulation (`PhysicsWorld2D`)
 *
 * - Extends `Node` with `isTimeDependent = true` and non-enumerable `get trace()`.
 * - Pre-bakes fixed-substep XPBD constraints + sequential-impulse SAT collisions
 *   strictly keyed by integer frames into an immutable `SimTrace`.
 * - Node-vs-Chrome collider invariance: `addColliderFromNode(node)` reads strictly
 *   `node.getAnalyticalBounds()` + `node.getWorldMatrix()` (never DOM `getBoundingClientRect()`).
 * - 100% browser-safe pure JS ESM: zero `node:*`, zero unseeded RNG, zero timers.
 * - Obsidian Editorial Canvas2D renderer (`#060608` palette, monochrome bodies + <= 2 accents).
 */

import { Node, mulMatrix, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { createPrng, deriveSeed } from '../core/prng.js';
import { SimTrace, DEFAULT_EVENT_PRESET_MAP } from './sim-trace.js';
import { computeSpatialPan, DEFAULT_MAX_AUTO_PAN } from '../audio/spatial.js';

const PHYSICS_CHANNELS = Object.freeze(['x', 'y', 'angle', 'vx', 'vy', 'omega']);
const VALID_SHAPES = new Set(['circle', 'box']);
const VALID_CONSTRAINTS = new Set(['distance', 'pin', 'spring']);
const CONTACT_SLOP = 0.01;
const CONTACT_PROXIMITY = 1e-4;
const POSITION_CORRECTION_PERCENT = 0.8;
const SOLVER_VELOCITY_ITERS = 16;
const XPBD_SUBSTEP_ITERS = 4;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normNfc(str) {
  return String(str).normalize('NFC');
}

function assertPlainObject(val, fnName, argName = 'opts') {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new TypeError(`${fnName} expects an options object for "${argName}"`);
  }
}

function assertFiniteNumber(val, fnName, argName) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${fnName} "${argName}" must be a finite number, got ${val}`);
  }
  return normZero(val);
}

function assertPositiveFinite(val, fnName, argName) {
  assertFiniteNumber(val, fnName, argName);
  if (val <= 0) {
    throw new RangeError(`${fnName} "${argName}" must be > 0, got ${val}`);
  }
  return normZero(val);
}

function assertNonNegativeFinite(val, fnName, argName) {
  assertFiniteNumber(val, fnName, argName);
  if (val < 0) {
    throw new RangeError(`${fnName} "${argName}" must be >= 0, got ${val}`);
  }
  return normZero(val);
}

function parseGravity(raw) {
  if (raw === undefined || raw === null) {
    return { x: 0, y: 980 };
  }
  if (typeof raw === 'number') {
    return { x: 0, y: assertFiniteNumber(raw, 'PhysicsWorld2D', 'gravity') };
  }
  if (Array.isArray(raw) && raw.length >= 2) {
    return {
      x: assertFiniteNumber(raw[0], 'PhysicsWorld2D', 'gravity[0]'),
      y: assertFiniteNumber(raw[1], 'PhysicsWorld2D', 'gravity[1]'),
    };
  }
  if (typeof raw === 'object') {
    return {
      x: assertFiniteNumber(raw.x ?? 0, 'PhysicsWorld2D', 'gravity.x'),
      y: assertFiniteNumber(raw.y ?? 980, 'PhysicsWorld2D', 'gravity.y'),
    };
  }
  throw new TypeError('PhysicsWorld2D gravity must be a number, [gx, gy], or { x, y }');
}

function parseArenaBounds(opts) {
  if (opts.bounds !== undefined && opts.bounds !== null) {
    assertPlainObject(opts.bounds, 'PhysicsWorld2D', 'bounds');
    const bw = assertPositiveFinite(opts.bounds.width ?? opts.bounds.w, 'PhysicsWorld2D', 'bounds.width');
    const bh = assertPositiveFinite(opts.bounds.height ?? opts.bounds.h, 'PhysicsWorld2D', 'bounds.height');
    const bx = opts.bounds.x !== undefined
      ? assertFiniteNumber(opts.bounds.x, 'PhysicsWorld2D', 'bounds.x')
      : normZero(-bw * 0.5);
    const by = opts.bounds.y !== undefined
      ? assertFiniteNumber(opts.bounds.y, 'PhysicsWorld2D', 'bounds.y')
      : normZero(-bh * 0.5);
    return { x: bx, y: by, width: bw, height: bh };
  }
  if (opts.width !== undefined || opts.height !== undefined) {
    const bw = assertPositiveFinite(opts.width ?? 1200, 'PhysicsWorld2D', 'width');
    const bh = assertPositiveFinite(opts.height ?? 720, 'PhysicsWorld2D', 'height');
    return {
      x: normZero(-bw * 0.5),
      y: normZero(-bh * 0.5),
      width: bw,
      height: bh,
    };
  }
  return null;
}

function rotateVec(x, y, angle) {
  if (angle === 0) return { x, y };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    x: x * c - y * s,
    y: x * s + y * c,
  };
}

function getBoxCorners(x, y, hx, hy, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const ux = c * hx;
  const uy = s * hx;
  const vx = -s * hy;
  const vy = c * hy;
  return [
    { x: x - ux - vx, y: y - uy - vy },
    { x: x + ux - vx, y: y + uy - vy },
    { x: x + ux + vx, y: y + uy + vy },
    { x: x - ux + vx, y: y - uy + vy },
  ];
}

function getBodyLocalAabb(spec, x, y, angle) {
  if (spec.shape === 'circle') {
    const r = spec.radius;
    return {
      x: normZero(x - r),
      y: normZero(y - r),
      width: normZero(r * 2),
      height: normZero(r * 2),
    };
  }
  const hx = spec.width * 0.5;
  const hy = spec.height * 0.5;
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const ex = hx * c + hy * s;
  const ey = hx * s + hy * c;
  return {
    x: normZero(x - ex),
    y: normZero(y - ey),
    width: normZero(ex * 2),
    height: normZero(ey * 2),
  };
}

function transformBoxToWorldAabb(localBounds, mat) {
  const lx = localBounds.x;
  const ly = localBounds.y;
  const lw = localBounds.width;
  const lh = localBounds.height;
  const p1 = transformPoint(mat, lx, ly);
  const p2 = transformPoint(mat, lx + lw, ly);
  const p3 = transformPoint(mat, lx + lw, ly + lh);
  const p4 = transformPoint(mat, lx, ly + lh);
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

function detectCircleCircle(a, b, proximity) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const sumR = a.radius + b.radius;
  const distSq = dx * dx + dy * dy;
  const limit = sumR + proximity;
  if (distSq > limit * limit) return null;

  const dist = Math.sqrt(distSq);
  let nx;
  let ny;
  let penetration;
  if (dist > 1e-9) {
    nx = dx / dist;
    ny = dy / dist;
    penetration = Math.max(0, sumR - dist);
  } else {
    nx = 1;
    ny = 0;
    penetration = sumR;
  }
  const cx = a.x + nx * (a.radius - penetration * 0.5);
  const cy = a.y + ny * (a.radius - penetration * 0.5);
  return {
    nx,
    ny,
    penetration,
    contacts: [{ x: cx, y: cy, penetration }],
  };
}

function detectCircleBox(circle, box, circleIsA, proximity) {
  const dx = circle.x - box.x;
  const dy = circle.y - box.y;
  const cos = Math.cos(box.angle);
  const sin = Math.sin(box.angle);
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;

  const hx = box.width * 0.5;
  const hy = box.height * 0.5;
  const clampedX = clamp(lx, -hx, hx);
  const clampedY = clamp(ly, -hy, hy);

  let diffX = lx - clampedX;
  let diffY = ly - clampedY;
  const distSq = diffX * diffX + diffY * diffY;
  const limit = circle.radius + proximity;

  if (distSq > limit * limit) return null;

  let localNx;
  let localNy;
  let penetration;
  let contactLocalX;
  let contactLocalY;

  if (distSq > 1e-12) {
    const dist = Math.sqrt(distSq);
    localNx = diffX / dist;
    localNy = diffY / dist;
    penetration = Math.max(0, circle.radius - dist);
    contactLocalX = clampedX;
    contactLocalY = clampedY;
  } else {
    // Circle center is inside box: push out along nearest face
    const penX = hx - Math.abs(lx);
    const penY = hy - Math.abs(ly);
    if (penX < penY) {
      localNx = lx >= 0 ? 1 : -1;
      localNy = 0;
      penetration = circle.radius + penX;
      contactLocalX = lx >= 0 ? hx : -hx;
      contactLocalY = ly;
    } else {
      localNx = 0;
      localNy = ly >= 0 ? 1 : -1;
      penetration = circle.radius + penY;
      contactLocalX = lx;
      contactLocalY = ly >= 0 ? hy : -hy;
    }
  }

  // Normal currently points from box -> circle
  let nx = localNx * cos - localNy * sin;
  let ny = localNx * sin + localNy * cos;
  const cx = box.x + (contactLocalX * cos - contactLocalY * sin);
  const cy = box.y + (contactLocalX * sin + contactLocalY * cos);

  // Convention: normal points from A -> B
  if (circleIsA) {
    nx = -nx;
    ny = -ny;
  }

  return {
    nx,
    ny,
    penetration,
    contacts: [{ x: cx, y: cy, penetration }],
  };
}

function projectCornersOnAxis(corners, ax, ay) {
  let min = corners[0].x * ax + corners[0].y * ay;
  let max = min;
  for (let i = 1; i < corners.length; i++) {
    const p = corners[i].x * ax + corners[i].y * ay;
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return { min, max };
}

function clipSegmentToLine(vIn, nx, ny, offset) {
  const out = [];
  if (vIn.length === 0) return out;
  if (vIn.length === 1) {
    const d0 = nx * vIn[0].x + ny * vIn[0].y - offset;
    if (d0 <= 0) out.push(vIn[0]);
    return out;
  }
  const d0 = nx * vIn[0].x + ny * vIn[0].y - offset;
  const d1 = nx * vIn[1].x + ny * vIn[1].y - offset;
  if (d0 <= 0) out.push(vIn[0]);
  if (d1 <= 0) out.push(vIn[1]);
  if (d0 * d1 < 0) {
    const alpha = d0 / (d0 - d1);
    out.push({
      x: vIn[0].x + alpha * (vIn[1].x - vIn[0].x),
      y: vIn[0].y + alpha * (vIn[1].y - vIn[0].y),
    });
  }
  return out;
}

function getBoxAxes(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [
    { x: c, y: s },
    { x: -s, y: c },
  ];
}

function findIncidentEdge(corners, refNormalX, refNormalY) {
  let minDot = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey) || 1;
    // Outward normal for CCW quad (0->1->2->3 in screen Y-down is CW, wait:
    // getBoxCorners: (-u-v), (+u-v), (+u+v), (-u+v):
    // edge 0->1 is +u, right-hand normal in screen coords is (ey, -ex) -> (0, -2hx) -> -v (outward!)
    const enx = ey / len;
    const eny = -ex / len;
    const d = enx * refNormalX + eny * refNormalY;
    if (d < minDot) {
      minDot = d;
      bestIdx = i;
    }
  }
  return [corners[bestIdx], corners[(bestIdx + 1) % 4]];
}

function detectBoxBox(a, b, proximity) {
  const cornersA = getBoxCorners(a.x, a.y, a.width * 0.5, a.height * 0.5, a.angle);
  const cornersB = getBoxCorners(b.x, b.y, b.width * 0.5, b.height * 0.5, b.angle);
  const axesA = getBoxAxes(a.angle);
  const axesB = getBoxAxes(b.angle);

  let minOverlap = Infinity;
  let bestAxis = null;
  let bestSource = 'A';
  let bestAxisIdx = 0;

  const candidates = [
    { axis: axesA[0], source: 'A', idx: 0 },
    { axis: axesA[1], source: 'A', idx: 1 },
    { axis: axesB[0], source: 'B', idx: 0 },
    { axis: axesB[1], source: 'B', idx: 1 },
  ];

  for (const cand of candidates) {
    const { axis } = cand;
    const pA = projectCornersOnAxis(cornersA, axis.x, axis.y);
    const pB = projectCornersOnAxis(cornersB, axis.x, axis.y);
    const overlap = Math.min(pA.max, pB.max) - Math.max(pA.min, pB.min);
    if (overlap < -proximity) {
      return null;
    }
    // Slight preference for existing axis order to stabilize parallel-edge contacts
    if (overlap < minOverlap - 1e-9) {
      minOverlap = overlap;
      bestAxis = axis;
      bestSource = cand.source;
      bestAxisIdx = cand.idx;
    }
  }

  let nx = bestAxis.x;
  let ny = bestAxis.y;
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  if (abx * nx + aby * ny < 0) {
    nx = -nx;
    ny = -ny;
  }

  // Reference box & incident box for 2-point contact manifold clipping
  let refBox = a;
  let incCorners = cornersB;
  let refNormalX = nx;
  let refNormalY = ny;
  let refAxes = axesA;
  let refIdx = bestAxisIdx;

  if (bestSource === 'B') {
    refBox = b;
    incCorners = cornersA;
    refNormalX = -nx;
    refNormalY = -ny;
    refAxes = axesB;
    refIdx = bestAxisIdx;
  }

  const sideIdx = 1 - refIdx;
  const sideAxis = refAxes[sideIdx];
  const refHalfNormal = refIdx === 0 ? refBox.width * 0.5 : refBox.height * 0.5;
  const refHalfSide = sideIdx === 0 ? refBox.width * 0.5 : refBox.height * 0.5;

  const refCenterNormalProj = refBox.x * refNormalX + refBox.y * refNormalY;
  const refFaceOffset = refCenterNormalProj + refHalfNormal;

  const refCenterSideProj = refBox.x * sideAxis.x + refBox.y * sideAxis.y;
  const sidePosOffset = refCenterSideProj + refHalfSide;
  const sideNegOffset = -(refCenterSideProj - refHalfSide);

  let clipped = findIncidentEdge(incCorners, refNormalX, refNormalY);
  clipped = clipSegmentToLine(clipped, sideAxis.x, sideAxis.y, sidePosOffset);
  clipped = clipSegmentToLine(clipped, -sideAxis.x, -sideAxis.y, sideNegOffset);

  const contacts = [];
  for (const pt of clipped) {
    const sep = pt.x * refNormalX + pt.y * refNormalY - refFaceOffset;
    if (sep <= proximity + 1e-4) {
      contacts.push({
        x: pt.x,
        y: pt.y,
        penetration: Math.max(0, -sep),
      });
    }
  }

  if (contacts.length === 0) {
    contacts.push({
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5,
      penetration: Math.max(0, minOverlap),
    });
  }

  return {
    nx,
    ny,
    penetration: Math.max(0, minOverlap),
    contacts,
  };
}

function detectCollision(a, b, proximity = CONTACT_PROXIMITY) {
  if (a.shape === 'circle' && b.shape === 'circle') {
    return detectCircleCircle(a, b, proximity);
  }
  if (a.shape === 'circle' && b.shape === 'box') {
    return detectCircleBox(a, b, true, proximity);
  }
  if (a.shape === 'box' && b.shape === 'circle') {
    return detectCircleBox(b, a, false, proximity);
  }
  if (a.shape === 'box' && b.shape === 'box') {
    return detectBoxBox(a, b, proximity);
  }
  return null;
}

function applyContactNormalImpulse(a, b, cp, nx, ny, jn) {
  if (jn <= 0) return;
  const rax = cp.x - a.x;
  const ray = cp.y - a.y;
  const rbx = cp.x - b.x;
  const rby = cp.y - b.y;
  const raCrossN = rax * ny - ray * nx;
  const rbCrossN = rbx * ny - rby * nx;
  const jnx = jn * nx;
  const jny = jn * ny;
  a.vx -= a.invMass * jnx;
  a.vy -= a.invMass * jny;
  a.omega -= a.invInertia * raCrossN * jn;
  b.vx += b.invMass * jnx;
  b.vy += b.invMass * jny;
  b.omega += b.invInertia * rbCrossN * jn;
}

function applyContactFrictionImpulse(a, b, cp, tx, ty, friction, jn) {
  if (friction <= 0 || jn <= 0) return;
  const rax = cp.x - a.x;
  const ray = cp.y - a.y;
  const rbx = cp.x - b.x;
  const rby = cp.y - b.y;
  const vax = a.vx - a.omega * ray;
  const vay = a.vy + a.omega * rax;
  const vbx = b.vx - b.omega * rby;
  const vby = b.vy + b.omega * rbx;
  const vt = (vbx - vax) * tx + (vby - vay) * ty;
  const raCrossT = rax * ty - ray * tx;
  const rbCrossT = rbx * ty - rby * tx;
  const invMassSumT = a.invMass + b.invMass
    + raCrossT * raCrossT * a.invInertia
    + rbCrossT * rbCrossT * b.invInertia;
  if (invMassSumT <= 1e-12) return;
  let jt = -vt / invMassSumT;
  const maxFriction = friction * jn;
  jt = clamp(jt, -maxFriction, maxFriction);
  const jtx = jt * tx;
  const jty = jt * ty;
  a.vx -= a.invMass * jtx;
  a.vy -= a.invMass * jty;
  a.omega -= a.invInertia * raCrossT * jt;
  b.vx += b.invMass * jtx;
  b.vy += b.invMass * jty;
  b.omega += b.invInertia * rbCrossT * jt;
}

function solveTwoPointLcp(m00, m11, m01, b0, b1) {
  const det = m00 * m11 - m01 * m01;
  if (det > 1e-12) {
    const j0 = (m11 * b0 - m01 * b1) / det;
    const j1 = (m00 * b1 - m01 * b0) / det;
    if (j0 >= 0 && j1 >= 0) {
      return [j0, j1];
    }
  }
  if (m00 > 1e-12) {
    const j0 = b0 / m00;
    if (j0 >= 0 && m01 * j0 >= b1 - 1e-12) {
      return [j0, 0];
    }
  }
  if (m11 > 1e-12) {
    const j1 = b1 / m11;
    if (j1 >= 0 && m01 * j1 >= b0 - 1e-12) {
      return [0, j1];
    }
  }
  return [0, 0];
}

function resolveVelocityContacts(contactList, restitutionThreshold) {
  for (const entry of contactList) {
    entry.maxNormalImpulse = 0;
  }

  for (let iter = 0; iter < SOLVER_VELOCITY_ITERS; iter++) {
    let anyApplied = false;
    for (const entry of contactList) {
      const { a, b, nx, ny, contacts, restitution, friction } = entry;
      const count = contacts.length;
      if (count === 0) continue;

      const tx = -ny;
      const ty = nx;

      if (count === 2) {
        const cp0 = contacts[0];
        const cp1 = contacts[1];
        const r0ax = cp0.x - a.x;
        const r0ay = cp0.y - a.y;
        const r0bx = cp0.x - b.x;
        const r0by = cp0.y - b.y;
        const r1ax = cp1.x - a.x;
        const r1ay = cp1.y - a.y;
        const r1bx = cp1.x - b.x;
        const r1by = cp1.y - b.y;

        const vn0 = ((b.vx - b.omega * r0by) - (a.vx - a.omega * r0ay)) * nx
          + ((b.vy + b.omega * r0bx) - (a.vy + a.omega * r0ax)) * ny;
        const vn1 = ((b.vx - b.omega * r1by) - (a.vx - a.omega * r1ay)) * nx
          + ((b.vy + b.omega * r1bx) - (a.vy + a.omega * r1ax)) * ny;

        if (vn0 < -1e-9 || vn1 < -1e-9) {
          const e0 = (restitution < 0.98 && Math.abs(vn0) < restitutionThreshold) ? 0 : restitution;
          const e1 = (restitution < 0.98 && Math.abs(vn1) < restitutionThreshold) ? 0 : restitution;
          const b0 = vn0 < -1e-9 ? -(1 + e0) * vn0 : -vn0;
          const b1 = vn1 < -1e-9 ? -(1 + e1) * vn1 : -vn1;

          const r0aN = r0ax * ny - r0ay * nx;
          const r0bN = r0bx * ny - r0by * nx;
          const r1aN = r1ax * ny - r1ay * nx;
          const r1bN = r1bx * ny - r1by * nx;

          const invM = a.invMass + b.invMass;
          const m00 = invM + r0aN * r0aN * a.invInertia + r0bN * r0bN * b.invInertia;
          const m11 = invM + r1aN * r1aN * a.invInertia + r1bN * r1bN * b.invInertia;
          const m01 = invM + r0aN * r1aN * a.invInertia + r0bN * r1bN * b.invInertia;

          const [j0, j1] = solveTwoPointLcp(m00, m11, m01, b0, b1);
          if (j0 > 0 || j1 > 0) {
            anyApplied = true;
            if (j0 > 0) applyContactNormalImpulse(a, b, cp0, nx, ny, j0);
            if (j1 > 0) applyContactNormalImpulse(a, b, cp1, nx, ny, j1);
            const totalJn = j0 + j1;
            if (totalJn > entry.maxNormalImpulse) {
              entry.maxNormalImpulse = totalJn;
            }
            if (friction > 0) {
              if (j0 > 0) applyContactFrictionImpulse(a, b, cp0, tx, ty, friction, j0);
              if (j1 > 0) applyContactFrictionImpulse(a, b, cp1, tx, ty, friction, j1);
            }
          }
        }
        continue;
      }

      const invCount = 1 / count;
      for (let k = 0; k < count; k++) {
        const cp = contacts[k];
        const rax = cp.x - a.x;
        const ray = cp.y - a.y;
        const rbx = cp.x - b.x;
        const rby = cp.y - b.y;

        const vax = a.vx - a.omega * ray;
        const vay = a.vy + a.omega * rax;
        const vbx = b.vx - b.omega * rby;
        const vby = b.vy + b.omega * rbx;

        const rvx = vbx - vax;
        const rvy = vby - vay;
        const vn = rvx * nx + rvy * ny;

        if (vn < -1e-9) {
          const effRestitution = (restitution < 0.98 && Math.abs(vn) < restitutionThreshold)
            ? 0
            : restitution;

          const raCrossN = rax * ny - ray * nx;
          const rbCrossN = rbx * ny - rby * nx;
          const invMassSumN = a.invMass + b.invMass
            + raCrossN * raCrossN * a.invInertia
            + rbCrossN * rbCrossN * b.invInertia;

          if (invMassSumN > 1e-12) {
            const jn = (-(1 + effRestitution) * vn / invMassSumN) * invCount;
            if (jn > 0) {
              anyApplied = true;
              applyContactNormalImpulse(a, b, cp, nx, ny, jn);
              if (jn * count > entry.maxNormalImpulse) {
                entry.maxNormalImpulse = jn * count;
              }
              if (friction > 0) {
                applyContactFrictionImpulse(a, b, cp, tx, ty, friction, jn);
              }
            }
          }
        }
      }
    }
    if (!anyApplied) break;
  }
}

function applyPositionalCorrection(entry) {
  const { a, b, nx, ny, penetration } = entry;
  if (penetration <= CONTACT_SLOP) return;
  const invMassSum = a.invMass + b.invMass;
  if (invMassSum <= 1e-12) return;
  const corrMag = ((penetration - CONTACT_SLOP) / invMassSum) * POSITION_CORRECTION_PERCENT;
  const cx = corrMag * nx;
  const cy = corrMag * ny;
  if (a.invMass > 0) {
    a.x -= cx * a.invMass;
    a.y -= cy * a.invMass;
  }
  if (b.invMass > 0) {
    b.x += cx * b.invMass;
    b.y += cy * b.invMass;
  }
}

function solveXpbdDistance(c, bodies, dtSub, lambdas, idx) {
  const a = bodies[c.bodyA];
  const b = c.bodyB !== null ? bodies[c.bodyB] : null;

  const ra = rotateVec(c.localAnchorA.x, c.localAnchorA.y, a.angle);
  const pax = a.x + ra.x;
  const pay = a.y + ra.y;

  let pbx;
  let pby;
  let rb = { x: 0, y: 0 };
  if (b) {
    rb = rotateVec(c.localAnchorB.x, c.localAnchorB.y, b.angle);
    pbx = b.x + rb.x;
    pby = b.y + rb.y;
  } else {
    pbx = c.anchorB.x;
    pby = c.anchorB.y;
  }

  const dx = pbx - pax;
  const dy = pby - pay;
  const dist = Math.hypot(dx, dy);

  const targetLen = c.length;
  const error = dist - targetLen;
  if (Math.abs(error) <= 1e-12 && c.compliance === 0) return;

  const nx = dist > 1e-12 ? dx / dist : 1;
  const ny = dist > 1e-12 ? dy / dist : 0;

  const raCrossN = ra.x * ny - ra.y * nx;
  const rbCrossN = b ? (rb.x * ny - rb.y * nx) : 0;
  const wA = a.invMass + raCrossN * raCrossN * a.invInertia;
  const wB = b ? (b.invMass + rbCrossN * rbCrossN * b.invInertia) : 0;

  const alphaTilde = c.compliance / (dtSub * dtSub);
  const denom = wA + wB + alphaTilde;
  if (denom <= 1e-15) return;

  // C = dist - L0; grad_A(C) = -n, grad_B(C) = +n
  const dLambda = (-error - alphaTilde * lambdas[idx]) / denom;
  lambdas[idx] += dLambda;

  if (a.invMass > 0 || a.invInertia > 0) {
    a.x -= a.invMass * dLambda * nx;
    a.y -= a.invMass * dLambda * ny;
    a.angle -= a.invInertia * raCrossN * dLambda;
  }
  if (b && (b.invMass > 0 || b.invInertia > 0)) {
    b.x += b.invMass * dLambda * nx;
    b.y += b.invMass * dLambda * ny;
    b.angle += b.invInertia * rbCrossN * dLambda;
  }
}

function applySpringConstraintForce(c, bodies, dtSub) {
  const a = bodies[c.bodyA];
  const b = c.bodyB !== null ? bodies[c.bodyB] : null;

  const ra = rotateVec(c.localAnchorA.x, c.localAnchorA.y, a.angle);
  const pax = a.x + ra.x;
  const pay = a.y + ra.y;
  const vax = a.vx - a.omega * ra.y;
  const vay = a.vy + a.omega * ra.x;

  let pbx;
  let pby;
  let vbx = 0;
  let vby = 0;
  let rb = { x: 0, y: 0 };
  if (b) {
    rb = rotateVec(c.localAnchorB.x, c.localAnchorB.y, b.angle);
    pbx = b.x + rb.x;
    pby = b.y + rb.y;
    vbx = b.vx - b.omega * rb.y;
    vby = b.vy + b.omega * rb.x;
  } else {
    pbx = c.anchorB.x;
    pby = c.anchorB.y;
  }

  const dx = pbx - pax;
  const dy = pby - pay;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-9) return;

  const nx = dx / dist;
  const ny = dy / dist;
  const relV = (vbx - vax) * nx + (vby - vay) * ny;
  // Force pulling A toward B is positive when stretched (dist > restLength)
  const fMag = c.stiffness * (dist - c.restLength) + c.damping * relV;
  const fx = fMag * nx;
  const fy = fMag * ny;

  if (a.invMass > 0 || a.invInertia > 0) {
    a.vx += fx * a.invMass * dtSub;
    a.vy += fy * a.invMass * dtSub;
    a.omega += (ra.x * fy - ra.y * fx) * a.invInertia * dtSub;
  }
  if (b && (b.invMass > 0 || b.invInertia > 0)) {
    b.vx -= fx * b.invMass * dtSub;
    b.vy -= fy * b.invMass * dtSub;
    b.omega -= (rb.x * fy - rb.y * fx) * b.invInertia * dtSub;
  }
}

export class PhysicsWorld2D extends Node {
  constructor(opts = {}) {
    assertPlainObject(opts, 'PhysicsWorld2D');
    super({ idPrefix: 'physics', ...opts, isTimeDependent: true });
    this.isTimeDependent = true;

    const fps = opts.fps ?? LAYOUT.fps;
    this.fps = assertPositiveFinite(fps, 'PhysicsWorld2D', 'fps');

    let durationInFrames;
    if (opts.durationInFrames !== undefined && opts.frameCount !== undefined) {
      if (!Number.isInteger(opts.durationInFrames) || opts.durationInFrames < 1) {
        throw new RangeError(`PhysicsWorld2D durationInFrames must be an integer >= 1, got ${opts.durationInFrames}`);
      }
      if (opts.frameCount !== opts.durationInFrames) {
        throw new RangeError(
          `PhysicsWorld2D frameCount (${opts.frameCount}) must equal durationInFrames (${opts.durationInFrames})`,
        );
      }
      durationInFrames = opts.durationInFrames;
    } else if (opts.durationInFrames !== undefined) {
      if (!Number.isInteger(opts.durationInFrames) || opts.durationInFrames < 1) {
        throw new RangeError(`PhysicsWorld2D durationInFrames must be an integer >= 1, got ${opts.durationInFrames}`);
      }
      durationInFrames = opts.durationInFrames;
    } else if (opts.frameCount !== undefined) {
      if (!Number.isInteger(opts.frameCount) || opts.frameCount < 1) {
        throw new RangeError(`PhysicsWorld2D frameCount must be an integer >= 1, got ${opts.frameCount}`);
      }
      durationInFrames = opts.frameCount;
    } else if (opts.duration !== undefined || opts.durationSec !== undefined) {
      const durSec = assertPositiveFinite(opts.duration ?? opts.durationSec, 'PhysicsWorld2D', 'duration');
      durationInFrames = Math.max(1, Math.round(durSec * this.fps));
    } else {
      durationInFrames = 300;
    }
    this.durationInFrames = durationInFrames;

    const substeps = opts.substeps ?? 8;
    if (!Number.isInteger(substeps) || substeps < 4) {
      throw new RangeError(`PhysicsWorld2D substeps must be an integer >= 4, got ${substeps}`);
    }
    this.substeps = substeps;

    const seedRaw = opts.seed ?? 1337;
    if (typeof seedRaw !== 'number' || !Number.isFinite(seedRaw)) {
      throw new TypeError(`PhysicsWorld2D seed must be a finite number, got ${seedRaw}`);
    }
    this.seed = seedRaw >>> 0;

    this.gravity = parseGravity(opts.gravity);
    this.minImpulse = assertNonNegativeFinite(opts.minImpulse ?? 12, 'PhysicsWorld2D', 'minImpulse');
    this.damping = assertNonNegativeFinite(opts.damping ?? 0, 'PhysicsWorld2D', 'damping');
    this.angularDamping = assertNonNegativeFinite(opts.angularDamping ?? 0, 'PhysicsWorld2D', 'angularDamping');
    this.autoBake = opts.autoBake !== false;

    this.bounds = parseArenaBounds(opts);
    this.arenaWalls = Boolean(opts.collideWithBounds === true || opts.arenaWalls === true);
    this.wallRestitution = assertNonNegativeFinite(opts.wallRestitution ?? 0.85, 'PhysicsWorld2D', 'wallRestitution');
    if (this.wallRestitution > 1) {
      throw new RangeError(`PhysicsWorld2D wallRestitution must be in [0, 1], got ${this.wallRestitution}`);
    }
    this.wallFriction = assertNonNegativeFinite(opts.wallFriction ?? 0.2, 'PhysicsWorld2D', 'wallFriction');

    // Obsidian Editorial visual defaults
    this.bodyColor = opts.bodyColor ?? PALETTE.bgElevated;
    this.strokeColor = opts.strokeColor ?? PALETTE.ink;
    this.constraintColor = opts.constraintColor ?? PALETTE.inkMuted;
    this.colliderColor = opts.colliderColor ?? PALETTE.inkDim;
    this.vectorColor = opts.vectorColor ?? PALETTE.accentSlate;
    this.impactColor = opts.impactColor ?? PALETTE.accentAmber;
    this.showVelocities = Boolean(opts.showVelocities ?? false);
    this.showImpacts = opts.showImpacts !== false;
    this.showConstraints = opts.showConstraints !== false;
    this.showColliders = opts.showColliders !== false;
    this.showBounds = Boolean(opts.showBounds ?? false);
    this.velocityScale = assertPositiveFinite(opts.velocityScale ?? 0.14, 'PhysicsWorld2D', 'velocityScale');

    this._bodies = [];
    this._bodyIndexById = new Map();
    this._colliders = [];
    this._colliderIndexById = new Map();
    this._constraints = [];
    this._trace = null;
    this._currentFrame = 0;

    if (this.bounds && this.arenaWalls) {
      this._addArenaWalls(this.bounds);
    }

    if (Array.isArray(opts.bodies)) {
      for (const b of opts.bodies) {
        this.addBody(b);
      }
    }
    if (Array.isArray(opts.colliders)) {
      for (const c of opts.colliders) {
        this.addCollider(c);
      }
    }
    if (Array.isArray(opts.constraints)) {
      for (const c of opts.constraints) {
        this.addConstraint(c);
      }
    }

    if (opts.bake === true || ((this._bodies.length > 0 || this._colliders.length > 0) && this.autoBake)) {
      this.bake(this.durationInFrames);
    }
  }

  get trace() {
    return this._trace;
  }

  get bodies() {
    return this._bodies.slice();
  }

  get colliders() {
    return this._colliders.slice();
  }

  get constraints() {
    return this._constraints.slice();
  }

  _addArenaWalls(b) {
    const t = 40;
    const halfT = t * 0.5;
    // Top, Bottom, Left, Right enclosing static walls
    this.addWall({
      id: '__arena_top__',
      x: b.x + b.width * 0.5,
      y: b.y - halfT,
      width: b.width + t * 2,
      height: t,
      restitution: this.wallRestitution,
      friction: this.wallFriction,
      hidden: true,
    });
    this.addWall({
      id: '__arena_bottom__',
      x: b.x + b.width * 0.5,
      y: b.y + b.height + halfT,
      width: b.width + t * 2,
      height: t,
      restitution: this.wallRestitution,
      friction: this.wallFriction,
      hidden: true,
    });
    this.addWall({
      id: '__arena_left__',
      x: b.x - halfT,
      y: b.y + b.height * 0.5,
      width: t,
      height: b.height + t * 2,
      restitution: this.wallRestitution,
      friction: this.wallFriction,
      hidden: true,
    });
    this.addWall({
      id: '__arena_right__',
      x: b.x + b.width + halfT,
      y: b.y + b.height * 0.5,
      width: t,
      height: b.height + t * 2,
      restitution: this.wallRestitution,
      friction: this.wallFriction,
      hidden: true,
    });
  }

  addBody(spec) {
    assertPlainObject(spec, 'PhysicsWorld2D.addBody', 'spec');

    const shape = spec.shape ?? (spec.radius !== undefined ? 'circle' : 'box');
    if (!VALID_SHAPES.has(shape)) {
      throw new RangeError(`PhysicsWorld2D.addBody unknown shape "${shape}"`);
    }

    const index = this._bodies.length;
    const id = spec.id !== undefined && spec.id !== null
      ? normNfc(spec.id).trim()
      : `body_${index}`;
    if (!id) {
      throw new RangeError('PhysicsWorld2D.addBody id must be non-empty');
    }
    if (this._bodyIndexById.has(id)) {
      throw new RangeError(`PhysicsWorld2D.addBody duplicate body id "${id}"`);
    }

    const isStatic = Boolean(spec.isStatic ?? false);
    const fixedRotation = Boolean(spec.fixedRotation ?? false);
    const x = assertFiniteNumber(spec.x ?? 0, 'PhysicsWorld2D.addBody', 'x');
    const y = assertFiniteNumber(spec.y ?? 0, 'PhysicsWorld2D.addBody', 'y');
    const vx = isStatic ? 0 : assertFiniteNumber(spec.vx ?? 0, 'PhysicsWorld2D.addBody', 'vx');
    const vy = isStatic ? 0 : assertFiniteNumber(spec.vy ?? 0, 'PhysicsWorld2D.addBody', 'vy');
    const angle = assertFiniteNumber(spec.angle ?? spec.rotation ?? 0, 'PhysicsWorld2D.addBody', 'angle');
    const omega = isStatic ? 0 : assertFiniteNumber(spec.omega ?? 0, 'PhysicsWorld2D.addBody', 'omega');

    const restitution = assertNonNegativeFinite(spec.restitution ?? 0.85, 'PhysicsWorld2D.addBody', 'restitution');
    if (restitution > 1) {
      throw new RangeError(`PhysicsWorld2D.addBody restitution must be in [0, 1], got ${restitution}`);
    }
    const friction = assertNonNegativeFinite(spec.friction ?? 0.2, 'PhysicsWorld2D.addBody', 'friction');

    let radius = 0;
    let width = 0;
    let height = 0;
    let mass = 0;
    let invMass = 0;
    let inertia = 0;
    let invInertia = 0;

    if (shape === 'circle') {
      radius = assertPositiveFinite(spec.radius ?? 24, 'PhysicsWorld2D.addBody', 'radius');
    } else {
      width = assertPositiveFinite(spec.width ?? 48, 'PhysicsWorld2D.addBody', 'width');
      height = assertPositiveFinite(spec.height ?? 48, 'PhysicsWorld2D.addBody', 'height');
    }

    if (!isStatic) {
      mass = assertPositiveFinite(spec.mass ?? 1, 'PhysicsWorld2D.addBody', 'mass');
      invMass = 1 / mass;
      if (!fixedRotation) {
        inertia = shape === 'circle'
          ? 0.5 * mass * radius * radius
          : (mass * (width * width + height * height)) / 12;
        invInertia = inertia > 1e-12 ? 1 / inertia : 0;
      }
    }

    const collisionGroup = spec.collisionGroup !== undefined
      ? Math.trunc(assertFiniteNumber(spec.collisionGroup, 'PhysicsWorld2D.addBody', 'collisionGroup'))
      : 0;

    const normalized = {
      index,
      id,
      shape,
      x,
      y,
      vx,
      vy,
      angle,
      omega,
      radius,
      width,
      height,
      mass,
      invMass,
      inertia,
      invInertia,
      restitution,
      friction,
      isStatic,
      fixedRotation,
      collisionGroup,
      collideGroupSelf: spec.collideGroupSelf !== false,
      color: spec.color ?? null,
      stroke: spec.stroke ?? null,
      label: spec.label !== undefined && spec.label !== null ? normNfc(spec.label) : '',
    };

    this._bodies.push(normalized);
    this._bodyIndexById.set(id, index);
    this._trace = null;
    return this;
  }

  addCollider(spec) {
    assertPlainObject(spec, 'PhysicsWorld2D.addCollider', 'spec');
    const shape = spec.shape ?? (spec.radius !== undefined ? 'circle' : 'box');
    if (!VALID_SHAPES.has(shape)) {
      throw new RangeError(`PhysicsWorld2D.addCollider unknown shape "${shape}"`);
    }

    const index = this._colliders.length;
    const id = spec.id !== undefined && spec.id !== null
      ? normNfc(spec.id).trim()
      : `collider_${index}`;
    if (!id) {
      throw new RangeError('PhysicsWorld2D.addCollider id must be non-empty');
    }
    if (this._colliderIndexById.has(id)) {
      throw new RangeError(`PhysicsWorld2D.addCollider duplicate collider id "${id}"`);
    }

    const x = assertFiniteNumber(spec.x ?? 0, 'PhysicsWorld2D.addCollider', 'x');
    const y = assertFiniteNumber(spec.y ?? 0, 'PhysicsWorld2D.addCollider', 'y');
    const angle = assertFiniteNumber(spec.angle ?? spec.rotation ?? 0, 'PhysicsWorld2D.addCollider', 'angle');
    const restitution = assertNonNegativeFinite(spec.restitution ?? this.wallRestitution, 'PhysicsWorld2D.addCollider', 'restitution');
    if (restitution > 1) {
      throw new RangeError(`PhysicsWorld2D.addCollider restitution must be in [0, 1], got ${restitution}`);
    }
    const friction = assertNonNegativeFinite(spec.friction ?? this.wallFriction, 'PhysicsWorld2D.addCollider', 'friction');

    let radius = 0;
    let width = 0;
    let height = 0;
    if (shape === 'circle') {
      radius = assertPositiveFinite(spec.radius, 'PhysicsWorld2D.addCollider', 'radius');
    } else {
      width = assertPositiveFinite(spec.width, 'PhysicsWorld2D.addCollider', 'width');
      height = assertPositiveFinite(spec.height, 'PhysicsWorld2D.addCollider', 'height');
    }

    const collider = {
      index,
      id,
      shape,
      x,
      y,
      angle,
      radius,
      width,
      height,
      restitution,
      friction,
      invMass: 0,
      invInertia: 0,
      vx: 0,
      vy: 0,
      omega: 0,
      isStatic: true,
      hidden: Boolean(spec.hidden ?? false),
      color: spec.color ?? null,
      stroke: spec.stroke ?? null,
    };

    this._colliders.push(collider);
    this._colliderIndexById.set(id, index);
    this._trace = null;
    return this;
  }

  addWall(spec) {
    assertPlainObject(spec, 'PhysicsWorld2D.addWall', 'spec');
    if (
      spec.x1 !== undefined && spec.y1 !== undefined
      && spec.x2 !== undefined && spec.y2 !== undefined
    ) {
      const x1 = assertFiniteNumber(spec.x1, 'PhysicsWorld2D.addWall', 'x1');
      const y1 = assertFiniteNumber(spec.y1, 'PhysicsWorld2D.addWall', 'y1');
      const x2 = assertFiniteNumber(spec.x2, 'PhysicsWorld2D.addWall', 'x2');
      const y2 = assertFiniteNumber(spec.y2, 'PhysicsWorld2D.addWall', 'y2');
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) {
        throw new RangeError('PhysicsWorld2D.addWall segment endpoints must not be identical');
      }
      const thickness = assertPositiveFinite(spec.thickness ?? spec.height ?? 24, 'PhysicsWorld2D.addWall', 'thickness');
      return this.addCollider({
        ...spec,
        shape: 'box',
        x: normZero((x1 + x2) * 0.5),
        y: normZero((y1 + y2) * 0.5),
        width: normZero(len),
        height: thickness,
        angle: normZero(Math.atan2(dy, dx)),
      });
    }
    return this.addCollider({
      ...spec,
      shape: 'box',
    });
  }

  addRamp(spec) {
    assertPlainObject(spec, 'PhysicsWorld2D.addRamp', 'spec');
    const length = assertPositiveFinite(spec.length ?? spec.width ?? 400, 'PhysicsWorld2D.addRamp', 'length');
    const thickness = assertPositiveFinite(spec.thickness ?? spec.height ?? 24, 'PhysicsWorld2D.addRamp', 'thickness');
    let angle;
    if (spec.angle !== undefined) {
      angle = assertFiniteNumber(spec.angle, 'PhysicsWorld2D.addRamp', 'angle');
    } else {
      const angleDeg = assertFiniteNumber(spec.angleDeg ?? 25, 'PhysicsWorld2D.addRamp', 'angleDeg');
      angle = (angleDeg * Math.PI) / 180;
    }
    return this.addCollider({
      ...spec,
      shape: 'box',
      width: length,
      height: thickness,
      angle: normZero(angle),
    });
  }

  /**
   * Derive a static oriented `box` collider strictly from `node.getAnalyticalBounds()`
   * and `node.getWorldMatrix()`. NEVER reads DOM `getBoundingClientRect()`.
   */
  addColliderFromNode(node, opts = {}) {
    if (!node || typeof node !== 'object') {
      throw new TypeError('PhysicsWorld2D.addColliderFromNode requires a Node object');
    }
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('PhysicsWorld2D.addColliderFromNode opts must be an object');
    }
    if (typeof node.getAnalyticalBounds !== 'function') {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode requires node.getAnalyticalBounds()');
    }
    if (typeof node.getWorldMatrix !== 'function') {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode requires node.getWorldMatrix()');
    }

    const ab = node.getAnalyticalBounds();
    if (!ab || typeof ab !== 'object') {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode node.getAnalyticalBounds() returned invalid bounds');
    }
    const ax = assertFiniteNumber(ab.x ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'analyticalBounds.x');
    const ay = assertFiniteNumber(ab.y ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'analyticalBounds.y');
    const aw = assertPositiveFinite(ab.width ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'analyticalBounds.width');
    const ah = assertPositiveFinite(ab.height ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'analyticalBounds.height');

    const nodeMat = node.getWorldMatrix();
    if (!Array.isArray(nodeMat) || nodeMat.length !== 6 || nodeMat.some((v) => !Number.isFinite(v))) {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode node.getWorldMatrix() returned invalid matrix');
    }

    const selfWorldMat = this.getWorldMatrix();
    const invSelf = invertMatrix(selfWorldMat);
    if (!invSelf) {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode world matrix is singular');
    }
    const relMat = mulMatrix(invSelf, nodeMat);

    const o = opts ?? {};
    const padX = assertNonNegativeFinite(o.paddingX ?? o.padding ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'paddingX');
    const padY = assertNonNegativeFinite(o.paddingY ?? o.padding ?? 0, 'PhysicsWorld2D.addColliderFromNode', 'paddingY');

    const lcx = ax + aw * 0.5;
    const lcy = ay + ah * 0.5;
    const center = transformPoint(relMat, lcx, lcy);

    const sx = Math.hypot(relMat[0], relMat[1]);
    const sy = Math.hypot(relMat[2], relMat[3]);
    if (sx <= 1e-9 || sy <= 1e-9) {
      throw new RangeError('PhysicsWorld2D.addColliderFromNode node scale must be non-zero');
    }

    let boxW;
    let boxH;
    let boxAngle;
    if (o.axisAligned === true) {
      const p1 = transformPoint(relMat, ax, ay);
      const p2 = transformPoint(relMat, ax + aw, ay);
      const p3 = transformPoint(relMat, ax + aw, ay + ah);
      const p4 = transformPoint(relMat, ax, ay + ah);
      const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
      const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
      const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
      const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
      boxW = maxX - minX + padX * 2;
      boxH = maxY - minY + padY * 2;
      boxAngle = 0;
    } else {
      boxW = aw * sx + padX * 2;
      boxH = ah * sy + padY * 2;
      boxAngle = Math.atan2(relMat[1], relMat[0]);
    }

    const colliderId = o.id !== undefined && o.id !== null
      ? normNfc(o.id)
      : (node.id ? `node_${normNfc(node.id)}` : `node_collider_${this._colliders.length}`);

    return this.addCollider({
      id: colliderId,
      shape: 'box',
      x: normZero(center.x),
      y: normZero(center.y),
      width: normZero(boxW),
      height: normZero(boxH),
      angle: normZero(boxAngle),
      restitution: o.restitution ?? this.wallRestitution,
      friction: o.friction ?? this.wallFriction,
      hidden: Boolean(o.hidden ?? true),
      color: o.color ?? null,
      stroke: o.stroke ?? null,
    });
  }

  _resolveBodyIndex(ref, fnName) {
    if (typeof ref === 'number') {
      if (!Number.isInteger(ref) || ref < 0 || ref >= this._bodies.length) {
        throw new RangeError(`${fnName} body index ${ref} out of range [0, ${this._bodies.length - 1}]`);
      }
      return ref;
    }
    if (typeof ref === 'string') {
      const idx = this._bodyIndexById.get(normNfc(ref).trim());
      if (idx === undefined) {
        throw new RangeError(`${fnName} unknown body id "${ref}"`);
      }
      return idx;
    }
    throw new TypeError(`${fnName} body reference must be an integer index or string id`);
  }

  addConstraint(spec) {
    assertPlainObject(spec, 'PhysicsWorld2D.addConstraint', 'spec');
    const type = spec.type ?? 'distance';
    if (!VALID_CONSTRAINTS.has(type)) {
      throw new RangeError(`PhysicsWorld2D.addConstraint unknown constraint type "${type}"`);
    }

    const bodyA = this._resolveBodyIndex(spec.bodyA ?? spec.body, 'PhysicsWorld2D.addConstraint');
    const hasBodyB = spec.bodyB !== undefined && spec.bodyB !== null;
    const bodyB = hasBodyB ? this._resolveBodyIndex(spec.bodyB, 'PhysicsWorld2D.addConstraint') : null;
    if (bodyB === bodyA) {
      throw new RangeError('PhysicsWorld2D.addConstraint bodyB cannot equal bodyA');
    }

    const localAnchorA = {
      x: assertFiniteNumber(spec.localAnchorA?.x ?? 0, 'PhysicsWorld2D.addConstraint', 'localAnchorA.x'),
      y: assertFiniteNumber(spec.localAnchorA?.y ?? 0, 'PhysicsWorld2D.addConstraint', 'localAnchorA.y'),
    };
    const localAnchorB = {
      x: assertFiniteNumber(spec.localAnchorB?.x ?? 0, 'PhysicsWorld2D.addConstraint', 'localAnchorB.x'),
      y: assertFiniteNumber(spec.localAnchorB?.y ?? 0, 'PhysicsWorld2D.addConstraint', 'localAnchorB.y'),
    };

    const bA = this._bodies[bodyA];
    const ra = rotateVec(localAnchorA.x, localAnchorA.y, bA.angle);
    const pax = bA.x + ra.x;
    const pay = bA.y + ra.y;

    let anchorB = null;
    let pbx;
    let pby;
    if (bodyB !== null) {
      const bB = this._bodies[bodyB];
      const rb = rotateVec(localAnchorB.x, localAnchorB.y, bB.angle);
      pbx = bB.x + rb.x;
      pby = bB.y + rb.y;
    } else {
      const rawAnchor = spec.anchorB ?? spec.anchor;
      const ax = rawAnchor ? rawAnchor.x : (spec.ax ?? spec.x ?? pax);
      const ay = rawAnchor ? rawAnchor.y : (spec.ay ?? spec.y ?? pay);
      anchorB = {
        x: assertFiniteNumber(ax, 'PhysicsWorld2D.addConstraint', 'anchorB.x'),
        y: assertFiniteNumber(ay, 'PhysicsWorld2D.addConstraint', 'anchorB.y'),
      };
      pbx = anchorB.x;
      pby = anchorB.y;
    }

    const initialDist = Math.hypot(pbx - pax, pby - pay);
    const id = spec.id !== undefined && spec.id !== null
      ? normNfc(spec.id).trim()
      : `constraint_${this._constraints.length}`;
    if (!id) {
      throw new RangeError('PhysicsWorld2D.addConstraint id must be non-empty');
    }

    if (type === 'spring') {
      const stiffness = assertPositiveFinite(spec.stiffness ?? 120, 'PhysicsWorld2D.addConstraint', 'stiffness');
      const damping = assertNonNegativeFinite(spec.damping ?? 4, 'PhysicsWorld2D.addConstraint', 'damping');
      const restLength = assertNonNegativeFinite(
        spec.restLength ?? spec.length ?? initialDist,
        'PhysicsWorld2D.addConstraint',
        'restLength',
      );
      this._constraints.push({
        id,
        type,
        bodyA,
        bodyB,
        localAnchorA,
        localAnchorB,
        anchorB,
        stiffness,
        damping,
        restLength,
        collideConnected: Boolean(spec.collideConnected ?? false),
      });
    } else {
      const defaultLen = type === 'pin' ? 0 : initialDist;
      const length = assertNonNegativeFinite(spec.length ?? defaultLen, 'PhysicsWorld2D.addConstraint', 'length');
      const compliance = assertNonNegativeFinite(spec.compliance ?? 0, 'PhysicsWorld2D.addConstraint', 'compliance');
      this._constraints.push({
        id,
        type,
        bodyA,
        bodyB,
        localAnchorA,
        localAnchorB,
        anchorB,
        length,
        compliance,
        collideConnected: Boolean(spec.collideConnected ?? false),
      });
    }

    this._trace = null;
    return this;
  }

  getBody(idOrIndex) {
    const idx = this._resolveBodyIndex(idOrIndex, 'PhysicsWorld2D.getBody');
    return this._bodies[idx];
  }

  getEntityIndex(idOrIndex) {
    return this._resolveBodyIndex(idOrIndex, 'PhysicsWorld2D.getEntityIndex');
  }

  clear() {
    this._bodies = [];
    this._bodyIndexById.clear();
    this._colliders = [];
    this._colliderIndexById.clear();
    this._constraints = [];
    this._trace = null;
    if (this.bounds && this.arenaWalls) {
      this._addArenaWalls(this.bounds);
    }
    return this;
  }

  _ensureBaked() {
    if (!this._trace) {
      if (this.autoBake === false) {
        throw new Error('PhysicsWorld2D has not been baked yet (call .bake() or enable autoBake)');
      }
      this.bake(this.durationInFrames);
    }
    return this._trace;
  }

  /**
   * Deterministically pre-bake all frames into an immutable `SimTrace`.
   */
  bake(durationInFrames = this.durationInFrames) {
    if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
      throw new RangeError(`PhysicsWorld2D.bake durationInFrames must be an integer >= 1, got ${durationInFrames}`);
    }
    this.durationInFrames = durationInFrames;

    const entityCount = this._bodies.length;
    const stride = PHYSICS_CHANNELS.length; // 6
    const data = new Float32Array(durationInFrames * entityCount * stride);
    const events = [];

    if (entityCount === 0) {
      this._trace = new SimTrace({
        fps: this.fps,
        durationInFrames,
        entityCount: 0,
        channels: PHYSICS_CHANNELS,
        angleChannels: ['angle'],
        data,
        events,
        seed: this.seed,
      });
      return this._trace;
    }

    // Create deterministic PRNG seeded per bake (available for deterministic tie-breaks if needed)
    const _prng = createPrng(deriveSeed(this.seed, 'physics_bake'));
    void _prng;

    // Clone mutable working state for bodies
    const state = this._bodies.map((b) => ({
      index: b.index,
      id: b.id,
      shape: b.shape,
      x: b.x,
      y: b.y,
      vx: b.vx,
      vy: b.vy,
      angle: b.angle,
      omega: b.omega,
      prevX: b.x,
      prevY: b.y,
      prevAngle: b.angle,
      radius: b.radius,
      width: b.width,
      height: b.height,
      invMass: b.invMass,
      invInertia: b.invInertia,
      restitution: b.restitution,
      friction: b.friction,
      isStatic: b.isStatic,
      fixedRotation: b.fixedRotation,
      collisionGroup: b.collisionGroup,
      collideGroupSelf: b.collideGroupSelf,
    }));

    // Build ignored body pairs for constraints with collideConnected === false
    const ignoredPairs = new Set();
    const xpbdConstraints = [];
    const xpbdBodyMask = new Uint8Array(entityCount);
    const springConstraints = [];
    for (const c of this._constraints) {
      if (c.type === 'spring') {
        springConstraints.push(c);
      } else {
        xpbdConstraints.push(c);
        xpbdBodyMask[c.bodyA] = 1;
        if (c.bodyB !== null) {
          xpbdBodyMask[c.bodyB] = 1;
        }
      }
      if (c.bodyB !== null && !c.collideConnected) {
        const lo = Math.min(c.bodyA, c.bodyB);
        const hi = Math.max(c.bodyA, c.bodyB);
        ignoredPairs.add(`${lo}:${hi}`);
      }
    }

    const writeFrame = (frameIdx) => {
      const frameOffset = frameIdx * entityCount * stride;
      for (let i = 0; i < entityCount; i++) {
        const b = state[i];
        const base = frameOffset + i * stride;
        data[base + 0] = normZero(b.x);
        data[base + 1] = normZero(b.y);
        data[base + 2] = normZero(b.angle);
        data[base + 3] = normZero(b.vx);
        data[base + 4] = normZero(b.vy);
        data[base + 5] = normZero(b.omega);
      }
    };

    // Frame 0 captures exact initial state
    writeFrame(0);

    const dtSub = 1 / (this.fps * this.substeps);
    const gx = this.gravity.x;
    const gy = this.gravity.y;
    const gravityMag = Math.hypot(gx, gy);
    const restitutionThreshold = Math.max(4, 2.5 * gravityMag * dtSub);
    const linDampFactor = this.damping > 0 ? Math.max(0, 1 - this.damping * dtSub) : 1;
    const angDampFactor = this.angularDamping > 0 ? Math.max(0, 1 - this.angularDamping * dtSub) : 1;

    const lambdas = new Float64Array(xpbdConstraints.length);

    for (let frame = 1; frame < durationInFrames; frame++) {
      const frameImpacts = new Map();

      for (let sub = 0; sub < this.substeps; sub++) {
        // 1. Apply gravity + spring forces to dynamic bodies
        for (let i = 0; i < entityCount; i++) {
          const b = state[i];
          if (b.isStatic || b.invMass === 0) continue;
          b.vx += gx * dtSub;
          b.vy += gy * dtSub;
        }
        for (let c = 0; c < springConstraints.length; c++) {
          applySpringConstraintForce(springConstraints[c], state, dtSub);
        }
        if (linDampFactor < 1 || angDampFactor < 1) {
          for (let i = 0; i < entityCount; i++) {
            const b = state[i];
            if (b.isStatic) continue;
            b.vx *= linDampFactor;
            b.vy *= linDampFactor;
            b.omega *= angDampFactor;
          }
        }

        // 2. Save prev & predict positions
        for (let i = 0; i < entityCount; i++) {
          const b = state[i];
          if (b.isStatic) continue;
          b.prevX = b.x;
          b.prevY = b.y;
          b.prevAngle = b.angle;
          b.x += b.vx * dtSub;
          b.y += b.vy * dtSub;
          if (!b.fixedRotation) {
            b.angle += b.omega * dtSub;
          }
        }

        // 3. Solve XPBD constraints
        if (xpbdConstraints.length > 0) {
          lambdas.fill(0);
          for (let iter = 0; iter < XPBD_SUBSTEP_ITERS; iter++) {
            for (let c = 0; c < xpbdConstraints.length; c++) {
              solveXpbdDistance(xpbdConstraints[c], state, dtSub, lambdas, c);
            }
          }

          // 4. Derive updated velocities from position projection (only for XPBD-constrained bodies)
          const invDtSub = 1 / dtSub;
          for (let i = 0; i < entityCount; i++) {
            if (!xpbdBodyMask[i]) continue;
            const b = state[i];
            if (b.isStatic) continue;
            b.vx = (b.x - b.prevX) * invDtSub;
            b.vy = (b.y - b.prevY) * invDtSub;
            if (!b.fixedRotation) {
              b.omega = (b.angle - b.prevAngle) * invDtSub;
            }
          }
        }

        // 5. Collision detection (dynamic-dynamic + dynamic-static collider)
        const contactList = [];
        for (let i = 0; i < entityCount; i++) {
          const a = state[i];
          for (let j = i + 1; j < entityCount; j++) {
            const b = state[j];
            if (a.isStatic && b.isStatic) continue;
            if (a.collisionGroup !== 0 && a.collisionGroup === b.collisionGroup && !a.collideGroupSelf) {
              continue;
            }
            if (ignoredPairs.size > 0 && ignoredPairs.has(`${i}:${j}`)) continue;
            const res = detectCollision(a, b, CONTACT_PROXIMITY);
            if (res) {
              contactList.push({
                kind: 'collision',
                pairKey: `bb:${i}:${j}`,
                a,
                b,
                nx: res.nx,
                ny: res.ny,
                penetration: res.penetration,
                contacts: res.contacts,
                restitution: Math.max(a.restitution, b.restitution),
                friction: Math.sqrt(a.friction * b.friction),
                maxNormalImpulse: 0,
              });
            }
          }

          if (a.isStatic || a.invMass === 0) continue;
          for (let c = 0; c < this._colliders.length; c++) {
            const col = this._colliders[c];
            const res = detectCollision(a, col, CONTACT_PROXIMITY);
            if (res) {
              contactList.push({
                kind: 'bounce',
                pairKey: `bc:${i}:${c}`,
                a,
                b: col,
                nx: res.nx,
                ny: res.ny,
                penetration: res.penetration,
                contacts: res.contacts,
                restitution: Math.max(a.restitution, col.restitution),
                friction: Math.sqrt(a.friction * col.friction),
                maxNormalImpulse: 0,
              });
            }
          }
        }

        if (contactList.length > 0) {
          resolveVelocityContacts(contactList, restitutionThreshold);
          for (let k = 0; k < contactList.length; k++) {
            const entry = contactList[k];
            applyPositionalCorrection(entry);

            if (entry.maxNormalImpulse >= this.minImpulse) {
              const prev = frameImpacts.get(entry.pairKey);
              if (!prev || entry.maxNormalImpulse > prev.magnitude) {
                const cp = entry.contacts[0];
                const record = {
                  type: entry.kind,
                  frame,
                  time: frame / this.fps,
                  x: normZero(cp.x),
                  y: normZero(cp.y),
                  magnitude: normZero(entry.maxNormalImpulse),
                  impulse: normZero(entry.maxNormalImpulse),
                  entityA: entry.a.index,
                };
                if (entry.kind === 'collision') {
                  record.entityB = entry.b.index;
                } else {
                  record.entityId = entry.a.index;
                  if (entry.b.id) {
                    record.label = normNfc(entry.b.id);
                  }
                }
                frameImpacts.set(entry.pairKey, record);
              }
            }
          }
        }
      }

      for (const ev of frameImpacts.values()) {
        events.push(ev);
      }

      writeFrame(frame);
    }

    this._trace = new SimTrace({
      fps: this.fps,
      durationInFrames,
      entityCount,
      channels: PHYSICS_CHANNELS,
      angleChannels: ['angle'],
      data,
      events,
      seed: this.seed,
    });

    return this._trace;
  }

  /**
   * Return world-space `{ x, y }` of entity `idOrIndex` at integer `frame`.
   */
  getEntityWorldPosition(idOrIndex, frame = 0) {
    const trace = this._ensureBaked();
    const idx = this._resolveBodyIndex(idOrIndex, 'PhysicsWorld2D.getEntityWorldPosition');
    const sample = trace.sampleAtFrame(frame);
    const lx = sample.get(idx, 'x');
    const ly = sample.get(idx, 'y');
    const wp = transformPoint(this.getWorldMatrix(), lx, ly);
    return { x: normZero(wp.x), y: normZero(wp.y) };
  }

  getLocalBounds() {
    if (this.bounds) {
      return {
        x: normZero(this.bounds.x),
        y: normZero(this.bounds.y),
        width: normZero(this.bounds.width),
        height: normZero(this.bounds.height),
      };
    }

    if (this._bodies.length === 0 && this._colliders.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const expandBox = (b) => {
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.width > maxX) maxX = b.x + b.width;
      if (b.y + b.height > maxY) maxY = b.y + b.height;
    };

    const expandPoint = (px, py) => {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    };

    const trace = this._trace ?? (this.autoBake !== false ? this.bake(this.durationInFrames) : null);
    if (trace && this._bodies.length > 0) {
      for (let f = 0; f < trace.frameCount; f++) {
        const s = trace.sampleAtFrame(f, { view: true });
        for (let i = 0; i < this._bodies.length; i++) {
          const bSpec = this._bodies[i];
          const lb = getBodyLocalAabb(bSpec, s.get(i, 0), s.get(i, 1), s.get(i, 2));
          expandBox(lb);
        }
      }
    } else {
      for (const bSpec of this._bodies) {
        expandBox(getBodyLocalAabb(bSpec, bSpec.x, bSpec.y, bSpec.angle));
      }
    }

    for (const col of this._colliders) {
      if (col.hidden) continue;
      expandBox(getBodyLocalAabb(col, col.x, col.y, col.angle));
    }

    for (const c of this._constraints) {
      if (c.anchorB) {
        expandPoint(c.anchorB.x, c.anchorB.y);
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  /**
   * Return per-body (and optional collider) world-space bounding boxes for VisualAuditor.
   */
  getAuditSubBounds(frame = 0, opts = {}) {
    const trace = this._ensureBaked();
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const includeColliders = safeOpts.includeColliders === true || this._bodies.length === 0;
    const worldMat = this.getWorldMatrix();
    const out = [];

    if (this._bodies.length > 0) {
      const sample = trace.sampleAtFrame(frame);
      for (let i = 0; i < this._bodies.length; i++) {
        const bSpec = this._bodies[i];
        const bx = sample.get(i, 0);
        const by = sample.get(i, 1);
        const bangle = sample.get(i, 2);
        const localBounds = getBodyLocalAabb(bSpec, bx, by, bangle);
        const wb = transformBoxToWorldAabb(localBounds, worldMat);
        out.push({
          id: bSpec.id,
          kind: 'body',
          shape: bSpec.shape,
          x: wb.x,
          y: wb.y,
          width: wb.width,
          height: wb.height,
          localBounds,
        });
      }
    }

    if (includeColliders) {
      for (const col of this._colliders) {
        if (col.hidden) continue;
        const localBounds = getBodyLocalAabb(col, col.x, col.y, col.angle);
        const wb = transformBoxToWorldAabb(localBounds, worldMat);
        out.push({
          id: col.id,
          kind: 'collider',
          shape: col.shape,
          x: wb.x,
          y: wb.y,
          width: wb.width,
          height: wb.height,
          localBounds,
        });
      }
    }

    return out;
  }

  /**
   * Bind physics collision/bounce events onto a Timeline, audio bridge, or AudioEventGraph.
   * Maps events through DEFAULT_EVENT_PRESET_MAP and configures SpatialPan targeting.
   */
  bindSfx(target, opts = {}) {
    const trace = this._ensureBaked();
    if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw new TypeError('PhysicsWorld2D.bindSfx opts must be an object');
    }
    const o = opts ?? {};
    const bindOpts = {
      types: o.types ?? o.eventTypes ?? ['collision', 'bounce'],
      minIntervalSec: o.minIntervalSec ?? 0.04,
      minMagnitude: o.minMagnitude ?? this.minImpulse,
      maxMagnitude: o.maxMagnitude ?? Math.max(this.minImpulse + 1, 600),
      threshold: o.threshold ?? this.minImpulse,
      volumeCurve: o.volumeCurve ?? 'sqrt',
      presetMap: o.presetMap ?? {
        collision: DEFAULT_EVENT_PRESET_MAP.collision,
        bounce: DEFAULT_EVENT_PRESET_MAP.bounce,
      },
      node: o.node ?? this,
      ...o,
    };

    if (target && typeof target.sfx === 'function') {
      return trace.bindSfx(target, bindOpts);
    }

    const width = o.width ?? LAYOUT.width;
    const height = o.height ?? LAYOUT.height;
    const maxPan = o.maxPan ?? DEFAULT_MAX_AUTO_PAN;
    const selfNode = this;
    const getCamera = () => o.camera ?? selfNode._stage?.camera ?? null;

    if (target && typeof target.addSfx === 'function') {
      const bridgeAdapter = {
        width,
        height,
        sfx(cue, t, sfxOpts) {
          const pan = sfxOpts?.pan !== undefined
            ? sfxOpts.pan
            : (sfxOpts?.target
              ? computeSpatialPan(sfxOpts.target, getCamera(), { width, height, t, maxPan })
              : 0);
          target.addSfx({ ...cue, time: t, pan }, t);
        },
      };
      return trace.bindSfx(bridgeAdapter, bindOpts);
    }

    if (target && typeof target === 'object' && Array.isArray(target.sfxEvents)) {
      const selfSeed = this.seed;
      const graphAdapter = {
        width,
        height,
        sfx(cue, t, sfxOpts) {
          const pan = sfxOpts?.pan !== undefined
            ? sfxOpts.pan
            : (sfxOpts?.target
              ? computeSpatialPan(sfxOpts.target, getCamera(), { width, height, t, maxPan })
              : 0);
          const seq = target.sfxEvents.length;
          const evOut = {
            time: t,
            preset: cue.preset,
            volume: cue.volume,
            pitch: cue.pitch,
            pan,
            seed: deriveSeed(selfSeed, `sfx_${seq}`),
          };
          if (cue.sampleId !== undefined) evOut.sampleId = cue.sampleId;
          if (cue.reverb !== undefined) evOut.reverb = cue.reverb;
          if (cue.label !== undefined) evOut.label = cue.label;
          target.sfxEvents.push(evOut);
          target.sfxEvents.sort((a, b) => a.time - b.time);
        },
      };
      return trace.bindSfx(graphAdapter, bindOpts);
    }

    throw new TypeError(
      'PhysicsWorld2D.bindSfx requires a Timeline (with .sfx()), audio bridge (with .addSfx()), or AudioEventGraph (with .sfxEvents)',
    );
  }

  evaluateFrame(frame) {
    const trace = this._ensureBaked();
    const sample = trace.sampleAtFrame(frame);
    this._currentFrame = sample.frame;
    return sample;
  }

  draw(ctx, t = 0) {
    if (!ctx) return;
    const trace = this._ensureBaked();
    const evalTime = typeof t === 'number' && Number.isFinite(t) ? Math.max(0, t) : 0;
    const sample = trace.sampleAtTime(evalTime);
    this._currentFrame = sample.frame;

    ctx.save();

    // 1. Optional arena boundary
    if (this.showBounds && this.bounds) {
      ctx.save();
      ctx.strokeStyle = PALETTE.inkFaint;
      ctx.lineWidth = 1;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([6, 6]);
      ctx.strokeRect(this.bounds.x, this.bounds.y, this.bounds.width, this.bounds.height);
      ctx.restore();
    }

    // 2. Static colliders (monochrome editorial)
    if (this.showColliders) {
      for (const col of this._colliders) {
        if (col.hidden) continue;
        ctx.save();
        ctx.translate(col.x, col.y);
        if (col.angle !== 0) ctx.rotate(col.angle);
        ctx.fillStyle = col.color ?? PALETTE.bgSubtle;
        ctx.strokeStyle = col.stroke ?? this.colliderColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (col.shape === 'circle') {
          ctx.arc(0, 0, col.radius, 0, Math.PI * 2);
        } else {
          ctx.rect(-col.width * 0.5, -col.height * 0.5, col.width, col.height);
        }
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Constraints (rods, pins, springs)
    if (this.showConstraints && this._constraints.length > 0) {
      for (const c of this._constraints) {
        const ax = sample.get(c.bodyA, 0);
        const ay = sample.get(c.bodyA, 1);
        const aAngle = sample.get(c.bodyA, 2);
        const ra = rotateVec(c.localAnchorA.x, c.localAnchorA.y, aAngle);
        const p1x = ax + ra.x;
        const p1y = ay + ra.y;

        let p2x;
        let p2y;
        if (c.bodyB !== null) {
          const bx = sample.get(c.bodyB, 0);
          const by = sample.get(c.bodyB, 1);
          const bAngle = sample.get(c.bodyB, 2);
          const rb = rotateVec(c.localAnchorB.x, c.localAnchorB.y, bAngle);
          p2x = bx + rb.x;
          p2y = by + rb.y;
        } else {
          p2x = c.anchorB.x;
          p2y = c.anchorB.y;
        }

        ctx.save();
        ctx.strokeStyle = this.constraintColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (c.type === 'spring') {
          const dx = p2x - p1x;
          const dy = p2y - p1y;
          const dist = Math.hypot(dx, dy);
          if (dist > 1e-4) {
            const ux = dx / dist;
            const uy = dy / dist;
            const px = -uy;
            const py = ux;
            const coils = 8;
            const amp = 6;
            ctx.moveTo(p1x, p1y);
            for (let k = 1; k < coils; k++) {
              const frac = k / coils;
              const side = k % 2 === 0 ? -amp : amp;
              ctx.lineTo(p1x + dx * frac + px * side, p1y + dy * frac + py * side);
            }
            ctx.lineTo(p2x, p2y);
          } else {
            ctx.moveTo(p1x, p1y);
            ctx.lineTo(p2x, p2y);
          }
        } else {
          ctx.moveTo(p1x, p1y);
          ctx.lineTo(p2x, p2y);
        }
        ctx.stroke();

        // Anchor pivot dot
        if (c.bodyB === null) {
          ctx.fillStyle = PALETTE.ink;
          ctx.beginPath();
          ctx.arc(p2x, p2y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // 4. Dynamic bodies
    for (let i = 0; i < this._bodies.length; i++) {
      const bSpec = this._bodies[i];
      const bx = sample.get(i, 0);
      const by = sample.get(i, 1);
      const bangle = sample.get(i, 2);
      const vx = sample.get(i, 3);
      const vy = sample.get(i, 4);

      ctx.save();
      ctx.translate(bx, by);
      if (bangle !== 0) ctx.rotate(bangle);
      ctx.fillStyle = bSpec.color ?? this.bodyColor;
      ctx.strokeStyle = bSpec.stroke ?? this.strokeColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (bSpec.shape === 'circle') {
        ctx.arc(0, 0, bSpec.radius, 0, Math.PI * 2);
      } else {
        ctx.rect(-bSpec.width * 0.5, -bSpec.height * 0.5, bSpec.width, bSpec.height);
      }
      ctx.fill();
      ctx.stroke();

      // Subtle orientation indicator for circles
      if (bSpec.shape === 'circle' && !bSpec.fixedRotation) {
        ctx.strokeStyle = PALETTE.inkMuted;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(bSpec.radius * 0.68, 0);
        ctx.stroke();
      }
      ctx.restore();

      // Optional velocity vector (accent #1: accentSlate)
      if (this.showVelocities) {
        const speed = Math.hypot(vx, vy);
        if (speed > 5) {
          const ex = bx + vx * this.velocityScale;
          const ey = by + vy * this.velocityScale;
          ctx.save();
          ctx.strokeStyle = this.vectorColor;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // 5. Recent impact pulse rings (accent #2: accentAmber)
    if (this.showImpacts && trace.events.length > 0) {
      const ringWindowSec = 0.18;
      const startWin = Math.max(0, evalTime - ringWindowSec);
      const recent = trace.getEventsInRange(startWin, evalTime, ['collision', 'bounce']);
      for (const ev of recent) {
        if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) continue;
        const age = evalTime - ev.time;
        if (age < -1e-6 || age > ringWindowSec) continue;
        const u = clamp(age / ringWindowSec, 0, 1);
        const r = 8 + u * 20;
        ctx.save();
        ctx.globalAlpha *= (1 - u) * 0.85;
        ctx.strokeStyle = this.impactColor;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.arc(ev.x, ev.y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  }
}

/**
 * Factory: Deterministic Newton's Cradle with energy-conserving elastic collisions.
 */
export function createNewtonsCradle(opts = {}) {
  assertPlainObject(opts, 'createNewtonsCradle');
  const count = opts.count ?? 5;
  if (!Number.isInteger(count) || count < 2) {
    throw new RangeError(`createNewtonsCradle count must be an integer >= 2, got ${count}`);
  }
  const releaseCount = opts.releaseCount ?? 1;
  if (!Number.isInteger(releaseCount) || releaseCount < 1 || releaseCount >= count) {
    throw new RangeError(`createNewtonsCradle releaseCount must be an integer in [1, ${count - 1}], got ${releaseCount}`);
  }

  const radius = assertPositiveFinite(opts.radius ?? 24, 'createNewtonsCradle', 'radius');
  const length = assertPositiveFinite(opts.length ?? 220, 'createNewtonsCradle', 'length');
  const releaseAngle = assertFiniteNumber(opts.releaseAngle ?? 0.55, 'createNewtonsCradle', 'releaseAngle');
  const mass = assertPositiveFinite(opts.mass ?? 1, 'createNewtonsCradle', 'mass');
  const anchorY = assertFiniteNumber(opts.anchorY ?? -140, 'createNewtonsCradle', 'anchorY');
  const centerX = assertFiniteNumber(opts.centerX ?? 0, 'createNewtonsCradle', 'centerX');
  const restitution = assertNonNegativeFinite(opts.restitution ?? 1.0, 'createNewtonsCradle', 'restitution');
  if (restitution > 1) {
    throw new RangeError(`createNewtonsCradle restitution must be in [0, 1], got ${restitution}`);
  }

  const substeps = opts.substeps ?? 12;
  const world = new PhysicsWorld2D({
    idPrefix: 'newtons_cradle',
    ...opts,
    substeps,
    damping: opts.damping ?? 0,
    angularDamping: opts.angularDamping ?? 0,
    autoBake: false,
  });

  const spacing = radius * 2;
  const startX = centerX - ((count - 1) * spacing) * 0.5;

  for (let i = 0; i < count; i++) {
    const ax = normZero(startX + i * spacing);
    const ay = normZero(anchorY);
    const theta = i < releaseCount ? releaseAngle : 0;
    const bx = normZero(ax - length * Math.sin(theta));
    const by = normZero(ay + length * Math.cos(theta));

    world.addBody({
      id: `cradle_ball_${i}`,
      shape: 'circle',
      radius,
      x: bx,
      y: by,
      mass,
      restitution,
      friction: 0,
      fixedRotation: true,
    });

    world.addConstraint({
      id: `cradle_rod_${i}`,
      type: 'distance',
      bodyA: i,
      anchorB: { x: ax, y: ay },
      length,
      compliance: 0,
    });
  }

  world.bake(world.durationInFrames);
  return world;
}

/**
 * Factory: Deterministic Single or Double Pendulum.
 */
export function createPendulum(opts = {}) {
  assertPlainObject(opts, 'createPendulum');
  const count = opts.count ?? 1;
  if (count !== 1 && count !== 2) {
    throw new RangeError(`createPendulum count must be 1 or 2, got ${count}`);
  }

  const defaultLengths = count === 1 ? [opts.length ?? 220] : [170, 150];
  const defaultMasses = count === 1 ? [opts.mass ?? 1] : [1, 1];
  const defaultAngles = count === 1 ? [opts.angle ?? opts.initialAngle ?? 0.5] : [1.4, 2.1];

  const lengths = Array.isArray(opts.lengths) ? opts.lengths : defaultLengths;
  const masses = Array.isArray(opts.masses) ? opts.masses : defaultMasses;
  const angles = Array.isArray(opts.angles) ? opts.angles : defaultAngles;
  const radii = Array.isArray(opts.radii)
    ? opts.radii
    : Array.from({ length: count }, () => opts.radius ?? (count === 1 ? 22 : 16));

  if (lengths.length < count || masses.length < count || angles.length < count || radii.length < count) {
    throw new RangeError(`createPendulum lengths/masses/angles/radii must have at least ${count} entries`);
  }

  const anchorX = assertFiniteNumber(opts.anchor?.x ?? opts.anchorX ?? 0, 'createPendulum', 'anchorX');
  const anchorY = assertFiniteNumber(opts.anchor?.y ?? opts.anchorY ?? -180, 'createPendulum', 'anchorY');

  const world = new PhysicsWorld2D({
    idPrefix: 'pendulum',
    ...opts,
    substeps: opts.substeps ?? 12,
    damping: opts.damping ?? 0,
    angularDamping: opts.angularDamping ?? 0,
    autoBake: false,
  });

  let prevX = anchorX;
  let prevY = anchorY;
  for (let i = 0; i < count; i++) {
    const L = assertPositiveFinite(lengths[i], 'createPendulum', `lengths[${i}]`);
    const m = assertPositiveFinite(masses[i], 'createPendulum', `masses[${i}]`);
    const theta = assertFiniteNumber(angles[i], 'createPendulum', `angles[${i}]`);
    const r = assertPositiveFinite(radii[i], 'createPendulum', `radii[${i}]`);

    const bx = normZero(prevX + L * Math.sin(theta));
    const by = normZero(prevY + L * Math.cos(theta));

    world.addBody({
      id: `pendulum_bob_${i}`,
      shape: 'circle',
      radius: r,
      x: bx,
      y: by,
      mass: m,
      restitution: 1,
      friction: 0,
      fixedRotation: true,
      collisionGroup: count === 2 ? 1 : 0,
      collideGroupSelf: false,
    });

    world.addConstraint({
      id: `pendulum_rod_${i}`,
      type: 'distance',
      bodyA: i,
      ...(i === 0 ? { anchorB: { x: anchorX, y: anchorY } } : { bodyB: i - 1 }),
      length: L,
      compliance: 0,
      collideConnected: false,
    });

    prevX = bx;
    prevY = by;
  }

  world.bake(world.durationInFrames);
  return world;
}

/**
 * Factory: Deterministic Inclined Plane with sliding/rolling body.
 */
export function createInclinedPlane(opts = {}) {
  assertPlainObject(opts, 'createInclinedPlane');
  const angleDeg = assertFiniteNumber(opts.angleDeg ?? 25, 'createInclinedPlane', 'angleDeg');
  if (Math.abs(angleDeg) >= 85) {
    throw new RangeError(`createInclinedPlane angleDeg must be in (-85, 85), got ${angleDeg}`);
  }
  const length = assertPositiveFinite(opts.length ?? 560, 'createInclinedPlane', 'length');
  const thickness = assertPositiveFinite(opts.thickness ?? 24, 'createInclinedPlane', 'thickness');
  const rampX = assertFiniteNumber(opts.rampX ?? 0, 'createInclinedPlane', 'rampX');
  const rampY = assertFiniteNumber(opts.rampY ?? 60, 'createInclinedPlane', 'rampY');
  const rampFriction = assertNonNegativeFinite(opts.rampFriction ?? 0.08, 'createInclinedPlane', 'rampFriction');
  const rampRestitution = assertNonNegativeFinite(opts.rampRestitution ?? 0.0, 'createInclinedPlane', 'rampRestitution');
  if (rampRestitution > 1) {
    throw new RangeError(`createInclinedPlane rampRestitution must be in [0, 1], got ${rampRestitution}`);
  }

  const world = new PhysicsWorld2D({
    idPrefix: 'inclined_plane',
    ...opts,
    substeps: opts.substeps ?? 8,
    autoBake: false,
  });

  const theta = (angleDeg * Math.PI) / 180;
  world.addRamp({
    id: 'inclined_ramp',
    x: rampX,
    y: rampY,
    length,
    thickness,
    angle: theta,
    friction: rampFriction,
    restitution: rampRestitution,
  });

  // Down-slope tangent and upward surface normal
  const tx = Math.cos(theta);
  const ty = Math.sin(theta);
  const nx = Math.sin(theta);
  const ny = -Math.cos(theta);

  if (Array.isArray(opts.bodies)) {
    for (const b of opts.bodies) {
      world.addBody(b);
    }
  } else {
    const boxW = assertPositiveFinite(opts.boxWidth ?? 56, 'createInclinedPlane', 'boxWidth');
    const boxH = assertPositiveFinite(opts.boxHeight ?? 36, 'createInclinedPlane', 'boxHeight');
    const mass = assertPositiveFinite(opts.mass ?? 2, 'createInclinedPlane', 'mass');
    const friction = assertNonNegativeFinite(opts.bodyFriction ?? rampFriction, 'createInclinedPlane', 'bodyFriction');
    const s = angleDeg >= 0 ? -length * 0.35 : length * 0.35;
    const offsetN = thickness * 0.5 + boxH * 0.5;

    world.addBody({
      id: 'slider_box',
      shape: 'box',
      width: boxW,
      height: boxH,
      x: normZero(rampX + s * tx + offsetN * nx),
      y: normZero(rampY + s * ty + offsetN * ny),
      angle: normZero(theta),
      mass,
      friction,
      restitution: 0.0,
    });
  }

  world.bake(world.durationInFrames);
  return world;
}
