/**
 * Fremion Browser Studio v3 — Interactive Stage Gizmo Overlay
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Renders an SVG overlay aligned in logical stage coordinates (e.g. 1920x1080) independent of
 * CSS viewport scaling or canvas proxy resolution.
 */

import { mulMatrix, invertMatrix, transformPoint } from '/src/index.js';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function roundTo(val, digits = 3) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function createSvgEl(svgRoot, tag, attrs = {}) {
  const ns = svgRoot?.namespaceURI;
  const el = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

const CONTAINER_SKIP_TYPES = new Set(['Group', 'RiemannGroup', 'ShutterMotionBlur', 'Stack', 'FlexRow', 'FlexCol']);
const IK_HANDLE_LIMBS = Object.freeze([
  ['handL', 'shoulderL', 'HL'],
  ['handR', 'shoulderR', 'HR'],
  ['footL', 'hipL', 'FL'],
  ['footR', 'hipR', 'FR'],
]);

function isCharacterRigNode(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'StickCharacterRig'
    || node.constructor?.name === 'StickCharacterRig'
    || typeof node.setIkTarget === 'function'
  );
}

function isAlwaysRedrawNode(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'AlwaysRedraw'
    || node.constructor?.name === 'AlwaysRedraw'
    || (typeof node.rebuild === 'function' && (typeof node._builderFn === 'function' || typeof node.builderFn === 'function'))
  );
}

function findEnclosingAlwaysRedraw(node) {
  let cur = node?.parent ?? null;
  let guard = 0;
  let outermost = null;
  while (cur && guard < 32) {
    if (isAlwaysRedrawNode(cur)) outermost = cur;
    cur = cur.parent ?? null;
    guard += 1;
  }
  return outermost;
}

function isViewport3DNode(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'Viewport3D'
    || node.constructor?.name === 'Viewport3D'
    || (node.camera3d && typeof node.camera3d === 'object' && typeof node.camera3d.project === 'function')
  );
}

function readCamera3dState(node) {
  const cam = node?.camera3d;
  if (!cam || typeof cam !== 'object') return null;
  return {
    phi: roundTo(Number.isFinite(cam.phi) ? cam.phi : 1.134, 4),
    theta: roundTo(Number.isFinite(cam.theta) ? cam.theta : -0.7854, 4),
    gamma: roundTo(Number.isFinite(cam.gamma) ? cam.gamma : 0, 4),
    zoom: roundTo(Number.isFinite(cam.zoom) ? cam.zoom : 1, 3),
    distance: roundTo(Number.isFinite(cam.distance) ? cam.distance : 12, 3),
  };
}

function projectOrbitAxis(cam, ax, ay, az, radius = 38, t = 0) {
  if (cam && typeof cam.getBasis === 'function') {
    const basis = cam.getBasis(t);
    const r = basis?.right;
    const u = basis?.up;
    const d = basis?.camDir ?? basis?.forward;
    if (r && u && d) {
      const px = ax * r[0] + ay * r[1] + az * r[2];
      const py = ax * u[0] + ay * u[1] + az * u[2];
      const depth = ax * d[0] + ay * d[1] + az * d[2];
      return { x: 56 + px * radius, y: 56 - py * radius, depth };
    }
  }
  const phi = Number.isFinite(cam?.phi) ? cam.phi : 1.134;
  const theta = Number.isFinite(cam?.theta) ? cam.theta : -0.7854;
  const gamma = Number.isFinite(cam?.gamma) ? cam.gamma : 0;
  const sp = Math.sin(phi);
  const cp = Math.cos(phi);
  const st = Math.sin(theta);
  const ct = Math.cos(theta);
  const r0x = -st;
  const r0y = ct;
  const r0z = 0;
  const u0x = -cp * ct;
  const u0y = -cp * st;
  const u0z = sp;
  const cg = Math.cos(gamma);
  const sg = Math.sin(gamma);
  const rx = cg * r0x + sg * u0x;
  const ry = cg * r0y + sg * u0y;
  const rz = cg * r0z + sg * u0z;
  const ux = -sg * r0x + cg * u0x;
  const uy = -sg * r0y + cg * u0y;
  const uz = -sg * r0z + cg * u0z;
  const dx = sp * ct;
  const dy = sp * st;
  const dz = cp;
  const px = ax * rx + ay * ry + az * rz;
  const py = ax * ux + ay * uy + az * uz;
  const depth = ax * dx + ay * dy + az * dz;
  return { x: 56 + px * radius, y: 56 - py * radius, depth };
}

function cloneIkTargets(ik) {
  const src = ik && typeof ik === 'object' ? ik : {};
  const clonePt = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  return {
    handL: clonePt(src.handL),
    handR: clonePt(src.handR),
    footL: clonePt(src.footL),
    footR: clonePt(src.footR),
  };
}

export class StageGizmoController {
  constructor(opts = {}) {
    if (!opts.svg) {
      throw new TypeError('StageGizmoController requires an SVG overlay element');
    }
    this.svg = opts.svg;
    this.readoutEl = opts.readoutEl ?? null;
    this.snapBtn = opts.snapBtn ?? null;
    this.resetBtn = opts.resetBtn ?? null;
    this.orbitOverlayEl = opts.orbitOverlayEl ?? null;
    this.getStageContext = opts.getStageContext ?? (() => ({}));
    this.getEmptyHint = opts.getEmptyHint ?? (() => 'Click a stage node or waypoint');
    this.getBaseCamera3d = opts.getBaseCamera3d ?? (() => null);
    this.onPreviewTransform = opts.onPreviewTransform ?? (() => {});
    this.onCommitTransform = opts.onCommitTransform ?? (async () => {});
    this.onPreviewCharacterIk = opts.onPreviewCharacterIk ?? (() => {});
    this.onCommitCharacterIk = opts.onCommitCharacterIk ?? (async () => {});
    this.onPreviewCamera3D = opts.onPreviewCamera3D ?? (() => {});
    this.onCommitCamera3D = opts.onCommitCamera3D ?? (async () => {});
    this.onSelectTarget = opts.onSelectTarget ?? (() => {});
    this.canDragNode = typeof opts.canDragNode === 'function' ? opts.canDragNode : (() => true);
    this.onLockedDrag = typeof opts.onLockedDrag === 'function' ? opts.onLockedDrag : (() => {});

    this.snapEnabled = Boolean(opts.snapEnabled ?? false);
    this.snapGridPx = Number.isFinite(opts.snapGridPx) && opts.snapGridPx > 0 ? opts.snapGridPx : 10;
    this.selected = null; // { kind: 'node' | 'waypoint', id: string }
    this._drag = null;
    this._activeDragCleanup = null;
    this._orbitDragCleanup = null;
    this._orbitCancelFn = null;
    this._orbitUiNodeId = null;
    this._orbitDragging = false;
    this._ac = new AbortController();

    this._bindEvents();
    this.render();
  }

  _bindEvents() {
    const sig = this._ac.signal;
    this.snapBtn?.addEventListener('click', () => {
      this.snapEnabled = !this.snapEnabled;
      this.snapBtn.setAttribute('aria-pressed', String(this.snapEnabled));
    }, { signal: sig });

    this.resetBtn?.addEventListener('click', () => {
      this.clearSelection();
    }, { signal: sig });

    this._onSvgPointerDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const ctx = this.getStageContext();
      if (!ctx?.stage) return;

      const handleEl = e.target?.closest?.('[data-gizmo-handle]');
      if (handleEl) {
        e.preventDefault();
        e.stopPropagation();
        const handleType = handleEl.getAttribute('data-gizmo-handle');
        const wpId = handleEl.getAttribute('data-gizmo-waypoint');
        if (handleType === 'waypoint-move' && wpId) {
          this.selected = { kind: 'waypoint', id: nfc(wpId) };
          this._startDrag(e, 'waypoint-move');
        } else if (handleType === 'orbit-3d' && this.selected?.kind === 'node') {
          this._startOrbitDrag(e, this.selected.id);
        } else if (this.selected) {
          this._startDrag(e, handleType);
        }
        return;
      }

      const pt = this._clientToStage(e.clientX, e.clientY, ctx);
      const hit = this._hitTestStage(pt.x, pt.y, ctx);
      if (hit) {
        e.preventDefault();
        this.selected = hit;
        this.onSelectTarget(hit);
        this.render();
        this._startDrag(e, hit.kind === 'waypoint' ? 'waypoint-move' : 'move', { requireThreshold: true });
      } else if (this.selected) {
        this.selected = null;
        this.onSelectTarget(null);
        this.render();
      }
    };

    this._onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (this._orbitDragging) {
          e.preventDefault();
          this._cancelOrbitDrag();
          return;
        }
        if (this._drag) {
          e.preventDefault();
          this._cancelDrag();
        }
      }
    };

    this.svg.addEventListener('pointerdown', this._onSvgPointerDown);
    window.addEventListener('keydown', this._onKeyDown);
  }

  _clientToStage(clientX, clientY, ctx) {
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const rect = this.svg.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: W * 0.5, y: H * 0.5 };
    }
    return {
      x: ((clientX - rect.left) / rect.width) * W,
      y: ((clientY - rect.top) / rect.height) * H,
    };
  }

  _findNodeEntryById(stage, targetId, t = 0) {
    if (!stage || !targetId) return null;
    const norm = nfc(targetId);
    const visited = new WeakSet();
    const search = (node, hostMatrix = null, hostParallax = null) => {
      if (!node || visited.has(node)) return null;
      visited.add(node);
      if (node.id !== 'stage_root' && node.id !== 'stage_hud') {
        const nid = nfc(node.id);
        const fid = nfc(node.meta?.fremion?.nodeId);
        if (nid === norm || (fid && fid === norm)) {
          return { node, hostMatrix, hostParallax };
        }
      }
      if (node._planeNodes instanceof Map) {
        const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
        const mpmMat = typeof node.getWorldMatrix === 'function'
          ? node.getWorldMatrix()
          : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
        const baseHostMat = hostMatrix ? mulMatrix(hostMatrix, mpmMat) : mpmMat;
        const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
        for (const [pId, pNode] of node._planeNodes.entries()) {
          const planeSpec = planeMap?.get(pId);
          let dx = 0;
          let dy = 0;
          if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
            const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
            dx = Number.isFinite(off?.dx) ? off.dx : 0;
            dy = Number.isFinite(off?.dy) ? off.dy : 0;
          }
          const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
          const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
          const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
          const found = search(pNode, nextHostMat, effParallax);
          if (found) return found;
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          const found = search(ch, hostMatrix, hostParallax);
          if (found) return found;
        }
      }
      return null;
    };
    return search(stage.root) || search(stage.hud);
  }

  _findNodeById(stage, targetId, t = 0) {
    return this._findNodeEntryById(stage, targetId, t)?.node ?? null;
  }

  _computeNodeScreenBounds(node, camera, W, H, t, hostMatrix = null, hostParallax = null) {
    if (!hostMatrix) {
      return typeof node.getScreenBounds === 'function'
        ? node.getScreenBounds(camera, W, H, t)
        : { x: 0, y: 0, width: 0, height: 0 };
    }
    const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
    const camMat = camera
      ? camera.getTransformMatrix(W, H, t, effParallax)
      : [1, 0, 0, 1, W * 0.5, H * 0.5];
    const worldMat = typeof node.getWorldMatrix === 'function'
      ? mulMatrix(hostMatrix, node.getWorldMatrix())
      : hostMatrix;
    const screenMat = mulMatrix(camMat, worldMat);
    const lb = typeof node.getLocalBounds === 'function'
      ? node.getLocalBounds(t, camera ? { camera } : null)
      : { x: 0, y: 0, width: 0, height: 0 };
    const lx = lb?.x ?? 0;
    const ly = lb?.y ?? 0;
    const lw = lb?.width ?? 0;
    const lh = lb?.height ?? 0;
    const p1 = transformPoint(screenMat, lx, ly);
    const p2 = transformPoint(screenMat, lx + lw, ly);
    const p3 = transformPoint(screenMat, lx + lw, ly + lh);
    const p4 = transformPoint(screenMat, lx, ly + lh);
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
    const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
    return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
  }

  _collectClickableNodes(stage, camera, W, H, t) {
    const items = [];
    if (!stage) return items;
    const visited = new WeakSet();
    const visit = (node, layer, parentVisible, hostMatrix = null, hostParallax = null) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      const vis = parentVisible && node.visible !== false;
      if (node.id !== 'stage_root' && node.id !== 'stage_hud' && vis) {
        const typeName = node.constructor?.name || node.type || 'Node';
        if (!CONTAINER_SKIP_TYPES.has(typeName) && typeName !== 'TimelineRuler') {
          let bounds = { x: 0, y: 0, width: 0, height: 0 };
          try {
            bounds = this._computeNodeScreenBounds(node, camera, W, H, t, hostMatrix, hostParallax);
          } catch {
            bounds = { x: 0, y: 0, width: 0, height: 0 };
          }
          if (
            Number.isFinite(bounds?.x)
            && Number.isFinite(bounds?.y)
            && Number.isFinite(bounds?.width)
            && Number.isFinite(bounds?.height)
          ) {
            items.push({ node, layer, bounds, area: Math.max(1, bounds.width * bounds.height) });
          }
        }
      }
      if (node._planeNodes instanceof Map) {
        const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
        const mpmMat = typeof node.getWorldMatrix === 'function'
          ? node.getWorldMatrix()
          : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
        const baseHostMat = hostMatrix ? mulMatrix(hostMatrix, mpmMat) : mpmMat;
        const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
        for (const [pId, pNode] of node._planeNodes.entries()) {
          const planeSpec = planeMap?.get(pId);
          if (planeSpec && (planeSpec.visible === false || (planeSpec.opacity ?? 1) <= 0.001)) continue;
          let dx = 0;
          let dy = 0;
          if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
            const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
            dx = Number.isFinite(off?.dx) ? off.dx : 0;
            dy = Number.isFinite(off?.dy) ? off.dy : 0;
          }
          const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
          const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
          const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
          visit(pNode, layer, vis, nextHostMat, effParallax);
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) visit(ch, layer, vis, hostMatrix, hostParallax);
      }
    };
    visit(stage.root, 'world', true);
    visit(stage.hud, 'hud', true);
    return items;
  }

  _hitTestStage(sx, sy, ctx) {
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? ctx.stage?.camera;

    // 1. If a waypoint is currently active, check its handle first
    if (this.selected?.kind === 'waypoint' && camera && Array.isArray(ctx.waypoints)) {
      const wp = ctx.waypoints.find((w) => nfc(w.id) === this.selected.id);
      if (wp) {
        const p = camera.worldToScreen(wp.x, wp.y, W, H, t, 1);
        if (Math.hypot(sx - p.x, sy - p.y) <= 22) {
          return { kind: 'waypoint', id: nfc(wp.id) };
        }
      }
    }

    // 2. Hit test visible leaf nodes (prefer smallest bounding box on overlap)
    const nodes = this._collectClickableNodes(ctx.stage, camera, W, H, t);
    const hits = [];
    for (const item of nodes) {
      const b = item.bounds;
      const pad = Math.max(6, (40 - Math.min(b.width, b.height)) * 0.5);
      const minW = Math.max(b.width, 24);
      const minH = Math.max(b.height, 24);
      const cx = b.x + b.width * 0.5;
      const cy = b.y + b.height * 0.5;
      const x0 = cx - minW * 0.5 - pad * 0.25;
      const y0 = cy - minH * 0.5 - pad * 0.25;
      if (sx >= x0 && sx <= x0 + minW + pad * 0.5 && sy >= y0 && sy <= y0 + minH + pad * 0.5) {
        hits.push(item);
      }
    }
    if (hits.length === 0) return null;
    hits.sort((a, b) => a.area - b.area);
    const topNode = hits[0].node;
    const enclosingAr = findEnclosingAlwaysRedraw(topNode);
    if (enclosingAr && enclosingAr.id) {
      return {
        kind: 'node',
        id: nfc(enclosingAr.id),
        routedFromChildId: nfc(topNode.id),
      };
    }
    return { kind: 'node', id: nfc(topNode.id) };
  }

  selectNode(nodeId) {
    if (!nodeId) {
      this.clearSelection();
      return;
    }
    let resolvedId = nfc(nodeId);
    let routedFromChildId = null;
    const ctx = this.getStageContext();
    if (ctx?.stage) {
      const fps = ctx.fps > 0 ? ctx.fps : 60;
      const t = (ctx.currentFrame || 0) / fps;
      const found = this._findNodeById(ctx.stage, resolvedId, t);
      const enclosingAr = found ? findEnclosingAlwaysRedraw(found) : null;
      if (enclosingAr && enclosingAr.id) {
        routedFromChildId = resolvedId;
        resolvedId = nfc(enclosingAr.id);
      }
    }
    this.selected = routedFromChildId
      ? { kind: 'node', id: resolvedId, routedFromChildId }
      : { kind: 'node', id: resolvedId };
    this.onSelectTarget(this.selected);
    this.render();
  }

  selectWaypoint(waypointId) {
    if (!waypointId) {
      this.clearSelection();
      return;
    }
    this.selected = { kind: 'waypoint', id: nfc(waypointId) };
    this.onSelectTarget(this.selected);
    this.render();
  }

  clearSelection() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    if (typeof this._orbitDragCleanup === 'function') {
      this._orbitDragCleanup();
    }
    this.selected = null;
    this.onSelectTarget(null);
    this.render();
  }

  _computeRigMatrices(node, entry, camera, W, H, t) {
    const effParallax = entry?.hostParallax ?? (
      typeof node.getEffectiveParallax === 'function'
        ? node.getEffectiveParallax()
        : (Number.isFinite(node.parallax) ? node.parallax : 1)
    );
    const camMat = camera && typeof camera.getTransformMatrix === 'function'
      ? camera.getTransformMatrix(W, H, t, effParallax)
      : [1, 0, 0, 1, W * 0.5, H * 0.5];
    const nodeWorld = typeof node.getWorldMatrix === 'function'
      ? node.getWorldMatrix()
      : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
    const rigWorldMat = entry?.hostMatrix ? mulMatrix(entry.hostMatrix, nodeWorld) : nodeWorld;
    const rigScreenMat = mulMatrix(camMat, rigWorldMat);
    return {
      effParallax,
      camMat,
      invCamMat: invertMatrix(camMat),
      rigWorldMat,
      invRigMat: invertMatrix(rigWorldMat),
      rigScreenMat,
    };
  }

  _startDrag(e, mode, opts = {}) {
    const ctx = this.getStageContext();
    if (!ctx?.stage || !this.selected) return;
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? ctx.stage?.camera;
    const startStagePt = this._clientToStage(e.clientX, e.clientY, ctx);

    let snapshot = null;
    let centerStage = { x: W * 0.5, y: H * 0.5 };
    let parentInv = null;
    let parallax = 1;
    let invCamMat = null;
    let invRigMat = null;
    let rigNode = null;
    let ikSnapshot = null;
    let headLookSnapshot = null;

    if (this.selected.kind === 'node') {
      if (!this.canDragNode(this.selected.id)) {
        this.onLockedDrag(this.selected.id);
        return;
      }
      const entry = this._findNodeEntryById(ctx.stage, this.selected.id, t);
      const node = entry?.node ?? null;
      if (!node) return;
      rigNode = node;
      parallax = entry.hostParallax ?? (
        typeof node.getEffectiveParallax === 'function'
          ? node.getEffectiveParallax()
          : (Number.isFinite(node.parallax) ? node.parallax : 1)
      );
      snapshot = {
        x: Number.isFinite(node.x) ? node.x : 0,
        y: Number.isFinite(node.y) ? node.y : 0,
        scaleX: Number.isFinite(node.scaleX) ? node.scaleX : 1,
        scaleY: Number.isFinite(node.scaleY) ? node.scaleY : 1,
        rotation: Number.isFinite(node.rotation) ? node.rotation : 0,
      };
      if (node.parent && node.parent.id !== 'stage_root' && node.parent.id !== 'stage_hud' && typeof node.parent.getWorldMatrix === 'function') {
        const pMat = entry.hostMatrix ? mulMatrix(entry.hostMatrix, node.parent.getWorldMatrix()) : node.parent.getWorldMatrix();
        parentInv = invertMatrix(pMat);
      } else if (entry.hostMatrix) {
        parentInv = invertMatrix(entry.hostMatrix);
      }
      {
        const b = this._computeNodeScreenBounds(node, camera, W, H, t, entry.hostMatrix, entry.hostParallax);
        if (Number.isFinite(b?.x) && Number.isFinite(b?.y)) {
          centerStage = { x: b.x + (b.width || 0) * 0.5, y: b.y + (b.height || 0) * 0.5 };
        }
      }
      if (camera && typeof camera.getTransformMatrix === 'function') {
        invCamMat = invertMatrix(camera.getTransformMatrix(W, H, t, parallax));
      } else {
        invCamMat = invertMatrix([1, 0, 0, 1, W * 0.5, H * 0.5]);
      }
      if (mode.startsWith('ik-')) {
        const mats = this._computeRigMatrices(node, entry, camera, W, H, t);
        invCamMat = mats.invCamMat;
        invRigMat = mats.invRigMat;
        ikSnapshot = cloneIkTargets(node.ikTargets);
        const hCfg = node.headLookConfig;
        headLookSnapshot = hCfg && typeof hCfg === 'object'
          ? {
              ...hCfg,
              point: hCfg.point ? { ...hCfg.point } : null,
              fallbackPoint: hCfg.fallbackPoint ? { ...hCfg.fallbackPoint } : null,
            }
          : null;
      }
    } else if (this.selected.kind === 'waypoint') {
      const wp = (ctx.waypoints || []).find((w) => nfc(w.id) === this.selected.id);
      if (!wp) return;
      snapshot = {
        x: Number.isFinite(wp.x) ? wp.x : 0,
        y: Number.isFinite(wp.y) ? wp.y : 0,
        zoom: Number.isFinite(wp.zoom) ? wp.zoom : 1,
      };
      if (camera && typeof camera.getTransformMatrix === 'function') {
        invCamMat = invertMatrix(camera.getTransformMatrix(W, H, t, 1));
      }
    }

    if (!snapshot) return;

    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }

    this._drag = {
      mode,
      target: { ...this.selected },
      snapshot,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startStagePt,
      centerStage,
      parentInv,
      invCamMat,
      invRigMat,
      rigNode,
      ikSnapshot,
      headLookSnapshot,
      parallax,
      moved: !opts.requireThreshold,
      lastPatch: { ...snapshot },
      lastIkPatch: null,
    };

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (this._activeDragCleanup === cleanupListeners) {
        this._activeDragCleanup = null;
      }
    };

    const onMove = (ev) => {
      if (!this._drag) return;
      const dClient = Math.hypot(ev.clientX - this._drag.startClientX, ev.clientY - this._drag.startClientY);
      if (!this._drag.moved && dClient < 3) return;
      this._drag.moved = true;
      this._applyDrag(ev.clientX, ev.clientY);
    };

    const onUp = (ev) => {
      cleanupListeners();
      const drag = this._drag;
      this._drag = null;
      if (!drag) return;
      if (drag.moved) {
        this._applyDrag(ev.clientX, ev.clientY, drag);
        if (drag.mode.startsWith('ik-')) {
          this.onCommitCharacterIk({
            kind: 'character-ik',
            id: drag.target.id,
            rig: drag.rigNode,
            ...(drag.lastIkPatch || {}),
          });
        } else {
          this.onCommitTransform({
            kind: drag.target.kind,
            id: drag.target.id,
            patch: drag.lastPatch,
          });
        }
      }
    };

    const onCancel = () => {
      this._cancelDrag();
    };

    this._activeDragCleanup = cleanupListeners;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  _cancelDrag() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    const drag = this._drag;
    this._drag = null;
    if (!drag) return;
    if (drag.mode.startsWith('ik-') && drag.rigNode) {
      if (drag.ikSnapshot) {
        for (const limb of ['handL', 'handR', 'footL', 'footR']) {
          drag.rigNode.setIkTarget?.(limb, drag.ikSnapshot[limb] ?? null);
        }
      }
      if (drag.headLookSnapshot) {
        drag.rigNode.headLookConfig = {
          ...drag.headLookSnapshot,
          ...(drag.headLookSnapshot.point ? { point: { ...drag.headLookSnapshot.point } } : {}),
          ...(drag.headLookSnapshot.fallbackPoint ? { fallbackPoint: { ...drag.headLookSnapshot.fallbackPoint } } : {}),
        };
        drag.rigNode._syncJointNodes?.(drag.rigNode._solveJoints?.());
      } else if (typeof drag.rigNode.setHeadLookAt === 'function') {
        drag.rigNode.setHeadLookAt(null);
      } else if (typeof drag.rigNode.headLookAt === 'function') {
        drag.rigNode.headLookAt(null);
      }
      const restorePt = drag.headLookSnapshot?.point ?? drag.headLookSnapshot?.fallbackPoint ?? null;
      this.onPreviewCharacterIk({
        kind: 'character-ik',
        id: drag.target.id,
        rig: drag.rigNode,
        limb: drag.mode === 'ik-headLookAt' ? 'headLookAt' : drag.mode.slice(3),
        ikTargets: cloneIkTargets(drag.ikSnapshot),
        headLookAt: restorePt ? { ...restorePt } : null,
        cancelled: true,
      });
      this.render();
      return;
    }
    this.onPreviewTransform({
      kind: drag.target.kind,
      id: drag.target.id,
      patch: { ...drag.snapshot },
      cancelled: true,
    });
    this.render();
  }

  _applyDrag(clientX, clientY, dragRef = null) {
    const drag = dragRef || this._drag;
    if (!drag) return;
    const ctx = this.getStageContext();
    const pt = this._clientToStage(clientX, clientY, ctx);

    if (drag.mode.startsWith('ik-') && drag.rigNode) {
      const rig = drag.rigNode;
      let worldPt = drag.invCamMat
        ? transformPoint(drag.invCamMat, pt.x, pt.y)
        : { x: pt.x, y: pt.y };

      if (drag.mode === 'ik-headLookAt') {
        if (this.snapEnabled) {
          worldPt = {
            x: Math.round(worldPt.x / this.snapGridPx) * this.snapGridPx,
            y: Math.round(worldPt.y / this.snapGridPx) * this.snapGridPx,
          };
        }
        const snappedWorld = { x: roundTo(worldPt.x, 2), y: roundTo(worldPt.y, 2) };
        if (typeof rig.setHeadLookAt === 'function') {
          rig.setHeadLookAt(snappedWorld);
        } else if (typeof rig.headLookAt === 'function') {
          rig.headLookAt(snappedWorld);
        }
        drag.lastIkPatch = {
          limb: 'headLookAt',
          worldPt: snappedWorld,
          localPt: null,
        };
        this.onPreviewCharacterIk({
          kind: 'character-ik',
          id: drag.target.id,
          rig,
          limb: 'headLookAt',
          worldPt: snappedWorld,
          localPt: null,
        });
        this.render();
        return;
      }

      const limb = drag.mode.slice(3);
      let localPt = drag.invRigMat
        ? transformPoint(drag.invRigMat, worldPt.x, worldPt.y)
        : { x: worldPt.x - (rig.x ?? 0), y: worldPt.y - (rig.y ?? 0) };
      if (this.snapEnabled) {
        localPt = {
          x: Math.round(localPt.x / this.snapGridPx) * this.snapGridPx,
          y: Math.round(localPt.y / this.snapGridPx) * this.snapGridPx,
        };
      }
      const snappedLocal = { x: roundTo(localPt.x, 2), y: roundTo(localPt.y, 2) };
      const cleanWorld = { x: roundTo(worldPt.x, 2), y: roundTo(worldPt.y, 2) };
      rig.setIkTarget?.(limb, snappedLocal);
      drag.lastIkPatch = {
        limb,
        localPt: snappedLocal,
        worldPt: cleanWorld,
      };
      this.onPreviewCharacterIk({
        kind: 'character-ik',
        id: drag.target.id,
        rig,
        limb,
        localPt: snappedLocal,
        worldPt: cleanWorld,
      });
      this.render();
      return;
    }

    const snap = drag.snapshot;
    let patch = { ...snap };

    if (drag.mode === 'move' || drag.mode === 'waypoint-move') {
      const p0 = drag.invCamMat ? transformPoint(drag.invCamMat, drag.startStagePt.x, drag.startStagePt.y) : drag.startStagePt;
      const p1 = drag.invCamMat ? transformPoint(drag.invCamMat, pt.x, pt.y) : pt;
      const l0 = drag.parentInv ? transformPoint(drag.parentInv, p0.x, p0.y) : p0;
      const l1 = drag.parentInv ? transformPoint(drag.parentInv, p1.x, p1.y) : p1;
      let nx = snap.x + (l1.x - l0.x);
      let ny = snap.y + (l1.y - l0.y);
      if (this.snapEnabled) {
        nx = Math.round(nx / this.snapGridPx) * this.snapGridPx;
        ny = Math.round(ny / this.snapGridPx) * this.snapGridPx;
      }
      patch.x = roundTo(nx, 2);
      patch.y = roundTo(ny, 2);
    } else if (drag.mode.startsWith('scale-')) {
      const r0 = Math.max(8, Math.hypot(drag.startStagePt.x - drag.centerStage.x, drag.startStagePt.y - drag.centerStage.y));
      const r1 = Math.max(4, Math.hypot(pt.x - drag.centerStage.x, pt.y - drag.centerStage.y));
      const factor = clamp(r1 / r0, 0.1, 10);
      patch.scaleX = roundTo(snap.scaleX * factor, 3);
      patch.scaleY = roundTo(snap.scaleY * factor, 3);
    } else if (drag.mode === 'rotate') {
      const a0 = Math.atan2(drag.startStagePt.y - drag.centerStage.y, drag.startStagePt.x - drag.centerStage.x);
      const a1 = Math.atan2(pt.y - drag.centerStage.y, pt.x - drag.centerStage.x);
      let rot = snap.rotation + (a1 - a0);
      if (this.snapEnabled) {
        const deg = Math.round((rot * 180) / Math.PI / 5) * 5;
        rot = (deg * Math.PI) / 180;
      }
      patch.rotation = roundTo(rot, 4);
    }

    drag.lastPatch = patch;
    this.onPreviewTransform({
      kind: drag.target.kind,
      id: drag.target.id,
      patch,
    });
    this.render();
  }

  render() {
    const ctx = this.getStageContext();
    const W = ctx.width > 0 ? ctx.width : 1920;
    const H = ctx.height > 0 ? ctx.height : 1080;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.textContent = '';

    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const camera = ctx.camera ?? ctx.stage?.camera;

    // Render unobtrusive waypoint markers when waypoints exist and a waypoint is selected
    if (this.selected?.kind === 'waypoint' && camera && Array.isArray(ctx.waypoints)) {
      const wp = ctx.waypoints.find((w) => nfc(w.id) === this.selected.id);
      if (wp) {
        const p = camera.worldToScreen(wp.x, wp.y, W, H, t, 1);
        const sx = clamp(p.x, 24, W - 24);
        const sy = clamp(p.y, 24, H - 24);
        const g = createSvgEl(this.svg, 'g');
        g.appendChild(createSvgEl(this.svg, 'circle', {
          cx: sx,
          cy: sy,
          r: 18,
          fill: 'rgba(96, 165, 250, 0.20)',
          stroke: '#60A5FA',
          'stroke-width': 2.5,
          'data-gizmo-handle': 'waypoint-move',
          'data-gizmo-waypoint': wp.id,
          style: 'cursor: grab;',
        }));
        g.appendChild(createSvgEl(this.svg, 'line', {
          x1: sx - 12, y1: sy, x2: sx + 12, y2: sy,
          stroke: '#60A5FA', 'stroke-width': 2, 'pointer-events': 'none',
        }));
        g.appendChild(createSvgEl(this.svg, 'line', {
          x1: sx, y1: sy - 12, x2: sx, y2: sy + 12,
          stroke: '#60A5FA', 'stroke-width': 2, 'pointer-events': 'none',
        }));
        const label = createSvgEl(this.svg, 'text', {
          x: sx + 24,
          y: sy + 5,
          fill: '#60A5FA',
          'font-size': 20,
          'font-family': 'JetBrains Mono, monospace',
          'pointer-events': 'none',
        });
        label.textContent = `WP: ${wp.id}`;
        g.appendChild(label);
        this.svg.appendChild(g);
        this._syncOrbitOverlay(null);
        this._updateReadout(`WP ${wp.id} · x:${roundTo(wp.x, 1)} y:${roundTo(wp.y, 1)} zoom:${roundTo(wp.zoom, 2)}`);
        return;
      }
    }

    if (this.selected?.kind === 'node' && ctx.stage) {
      const entry = this._findNodeEntryById(ctx.stage, this.selected.id, t);
      const node = entry?.node ?? null;
      if (node) {
        let b = { x: W * 0.5 - 40, y: H * 0.5 - 40, width: 80, height: 80 };
        try {
          b = this._computeNodeScreenBounds(node, camera, W, H, t, entry.hostMatrix, entry.hostParallax);
        } catch {
          // fallback box
        }
        const rawW = Number.isFinite(b?.width) ? b.width : 0;
        const rawH = Number.isFinite(b?.height) ? b.height : 0;
        const cx = (Number.isFinite(b?.x) ? b.x : W * 0.5) + rawW * 0.5;
        const cy = (Number.isFinite(b?.y) ? b.y : H * 0.5) + rawH * 0.5;
        const bw = Math.max(48, rawW);
        const bh = Math.max(48, rawH);
        const bx = cx - bw * 0.5;
        const by = cy - bh * 0.5;

        const g = createSvgEl(this.svg, 'g');
        g.appendChild(createSvgEl(this.svg, 'rect', {
          x: bx,
          y: by,
          width: bw,
          height: bh,
          fill: 'rgba(234, 179, 8, 0.06)',
          stroke: '#EAB308',
          'stroke-width': 2.5,
          'stroke-dasharray': '8 5',
          'data-gizmo-handle': 'move',
          style: 'cursor: move;',
        }));

        // Rotation stem + handle
        const rotY = Math.max(18, by - 36);
        g.appendChild(createSvgEl(this.svg, 'line', {
          x1: cx, y1: by, x2: cx, y2: rotY,
          stroke: '#60A5FA', 'stroke-width': 2, 'pointer-events': 'none',
        }));
        g.appendChild(createSvgEl(this.svg, 'circle', {
          cx,
          cy: rotY,
          r: 10,
          fill: '#60A5FA',
          stroke: '#060608',
          'stroke-width': 2,
          'data-gizmo-handle': 'rotate',
          style: 'cursor: grab;',
        }));

        // Center move handle
        g.appendChild(createSvgEl(this.svg, 'circle', {
          cx,
          cy,
          r: 11,
          fill: '#EAB308',
          stroke: '#060608',
          'stroke-width': 2,
          'data-gizmo-handle': 'move',
          style: 'cursor: move;',
        }));

        // 4 corner scale handles
        const corners = [
          ['scale-nw', bx, by],
          ['scale-ne', bx + bw, by],
          ['scale-se', bx + bw, by + bh],
          ['scale-sw', bx, by + bh],
        ];
        for (const [hName, hx, hy] of corners) {
          g.appendChild(createSvgEl(this.svg, 'rect', {
            x: hx - 8,
            y: hy - 8,
            width: 16,
            height: 16,
            fill: '#F5F5F7',
            stroke: '#EAB308',
            'stroke-width': 2,
            'data-gizmo-handle': hName,
            style: 'cursor: nwse-resize;',
          }));
        }

        if (isCharacterRigNode(node)) {
          const pts = typeof node.getJointPositions === 'function'
            ? node.getJointPositions()
            : (typeof node._solveJoints === 'function' ? node._solveJoints() : null);
          const mats = this._computeRigMatrices(node, entry, camera, W, H, t);

          for (const [limb, anchorJoint, shortTag] of IK_HANDLE_LIMBS) {
            const targetLocal = node.ikTargets?.[limb] ?? pts?.[limb] ?? null;
            if (!targetLocal || !Number.isFinite(targetLocal.x) || !Number.isFinite(targetLocal.y)) continue;
            const stagePt = transformPoint(mats.rigScreenMat, targetLocal.x, targetLocal.y);
            const sx = clamp(stagePt.x, 12, W - 12);
            const sy = clamp(stagePt.y, 12, H - 12);

            const anchorLocal = pts?.[anchorJoint] ?? null;
            if (anchorLocal && Number.isFinite(anchorLocal.x) && Number.isFinite(anchorLocal.y)) {
              const aStage = transformPoint(mats.rigScreenMat, anchorLocal.x, anchorLocal.y);
              g.appendChild(createSvgEl(this.svg, 'line', {
                x1: aStage.x,
                y1: aStage.y,
                x2: sx,
                y2: sy,
                stroke: '#14B8A6',
                'stroke-width': 1.5,
                'stroke-dasharray': '4 4',
                opacity: 0.75,
                'pointer-events': 'none',
              }));
            }

            g.appendChild(createSvgEl(this.svg, 'circle', {
              cx: sx,
              cy: sy,
              r: 11,
              fill: 'rgba(20, 184, 166, 0.28)',
              stroke: '#14B8A6',
              'stroke-width': 2.5,
              'data-gizmo-handle': `ik-${limb}`,
              style: 'cursor: crosshair;',
            }));
            const lbl = createSvgEl(this.svg, 'text', {
              x: sx + 14,
              y: sy + 4,
              fill: '#14B8A6',
              'font-size': 13,
              'font-family': 'JetBrains Mono, monospace',
              'pointer-events': 'none',
            });
            lbl.textContent = shortTag;
            g.appendChild(lbl);
          }

          const headLocal = pts?.head ?? { x: 0, y: -80 };
          const headStage = transformPoint(mats.rigScreenMat, headLocal.x, headLocal.y);
          let lookStage;
          const hCfg = node.headLookConfig;
          const rawLookPt = hCfg?.point ?? hCfg?.fallbackPoint ?? null;
          if (rawLookPt && Number.isFinite(rawLookPt.x) && Number.isFinite(rawLookPt.y)) {
            lookStage = hCfg?.space === 'local'
              ? transformPoint(mats.rigScreenMat, rawLookPt.x, rawLookPt.y)
              : transformPoint(mats.camMat, rawLookPt.x, rawLookPt.y);
          } else {
            const f = node.facing === -1 ? -1 : 1;
            const hr = Number.isFinite(node.headRadius) ? node.headRadius : 18;
            lookStage = transformPoint(mats.rigScreenMat, headLocal.x + f * (hr + 40), headLocal.y - 6);
          }
          const lx = clamp(lookStage.x, 12, W - 12);
          const ly = clamp(lookStage.y, 12, H - 12);

          g.appendChild(createSvgEl(this.svg, 'line', {
            x1: headStage.x,
            y1: headStage.y,
            x2: lx,
            y2: ly,
            stroke: '#60A5FA',
            'stroke-width': 1.5,
            'stroke-dasharray': '5 4',
            opacity: 0.85,
            'pointer-events': 'none',
          }));
          g.appendChild(createSvgEl(this.svg, 'circle', {
            cx: lx,
            cy: ly,
            r: 10,
            fill: 'rgba(96, 165, 250, 0.28)',
            stroke: '#60A5FA',
            'stroke-width': 2.5,
            'data-gizmo-handle': 'ik-headLookAt',
            style: 'cursor: crosshair;',
          }));
          const lookLbl = createSvgEl(this.svg, 'text', {
            x: lx + 13,
            y: ly + 4,
            fill: '#60A5FA',
            'font-size': 13,
            'font-family': 'JetBrains Mono, monospace',
            'pointer-events': 'none',
          });
          lookLbl.textContent = 'LOOK';
          g.appendChild(lookLbl);
        }

        if (isViewport3DNode(node)) {
          const orbX = clamp(bx + bw - 24, 24, W - 24);
          const orbY = clamp(by + 24, 24, H - 24);
          g.appendChild(createSvgEl(this.svg, 'circle', {
            cx: orbX,
            cy: orbY,
            r: 14,
            fill: 'rgba(234, 179, 8, 0.22)',
            stroke: '#EAB308',
            'stroke-width': 2,
            'data-gizmo-handle': 'orbit-3d',
            style: 'cursor: grab;',
          }));
          const orbLbl = createSvgEl(this.svg, 'text', {
            x: orbX,
            y: orbY + 4,
            fill: '#EAB308',
            'font-size': 11,
            'font-weight': 700,
            'text-anchor': 'middle',
            'font-family': 'JetBrains Mono, monospace',
            'pointer-events': 'none',
          });
          orbLbl.textContent = '3D';
          g.appendChild(orbLbl);
        }

        this.svg.appendChild(g);
        this._syncOrbitOverlay(isViewport3DNode(node) ? node : null, t);
        const deg = roundTo(((Number.isFinite(node.rotation) ? node.rotation : 0) * 180) / Math.PI, 1);
        if (isAlwaysRedrawNode(node)) {
          const childCount = Array.isArray(node.children) ? node.children.length : 0;
          const keyStatus = (typeof node._keyFn === 'function' || typeof node.keyFn === 'function') ? 'key:cached' : 'key:frame';
          const routedNote = this.selected?.routedFromChildId
            ? ` · routed:${this.selected.routedFromChildId}`
            : '';
          this._updateReadout(
            `${nfc(node.id)} · children:${childCount} · ${keyStatus}${routedNote} · x:${roundTo(node.x, 1)} y:${roundTo(node.y, 1)}`,
            { reactive: true },
          );
        } else if (isViewport3DNode(node)) {
          const cam3 = readCamera3dState(node);
          this._updateReadout(
            `${nfc(node.id)} (3D) · φ:${roundTo(cam3?.phi, 2)} θ:${roundTo(cam3?.theta, 2)} γ:${roundTo(cam3?.gamma, 2)} z:${roundTo(cam3?.zoom, 2)}`,
          );
        } else {
          this._updateReadout(
            `${nfc(node.id)} · x:${roundTo(node.x, 1)} y:${roundTo(node.y, 1)} scale:${roundTo(node.scaleX ?? 1, 2)},${roundTo(node.scaleY ?? 1, 2)} rot:${deg}°`,
          );
        }
        return;
      }
    }

    this._syncOrbitOverlay(null);
    this._updateReadout(this.getEmptyHint());
  }

  _syncOrbitOverlay(vpNode, t = 0) {
    const el = this.orbitOverlayEl;
    if (!el) return;
    if (!vpNode || !isViewport3DNode(vpNode)) {
      el.hidden = true;
      el.dataset.viewportId = '';
      this._orbitUiNodeId = null;
      return;
    }
    const nodeId = nfc(vpNode.id);
    const cam = vpNode.camera3d;
    const camState = readCamera3dState(vpNode);
    if (!camState) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.dataset.viewportId = nodeId;

    if (this._orbitUiNodeId !== nodeId || !el.querySelector('.fm-orbit-svg')) {
      this._buildOrbitOverlayDom(el, nodeId);
      this._orbitUiNodeId = nodeId;
    }

    const titleEl = el.querySelector('.fm-orbit-title');
    if (titleEl) titleEl.textContent = `ORBIT · ${nodeId}`;

    // Update projected X (amber), Y (slate), Z (white) orientation axes
    const svg = el.querySelector('.fm-orbit-svg');
    if (svg) {
      svg.textContent = '';
      svg.appendChild(createSvgEl(svg, 'circle', {
        cx: 56, cy: 56, r: 44,
        fill: 'rgba(12, 12, 16, 0.9)',
        stroke: '#27272A',
        'stroke-width': 1.5,
      }));
      svg.appendChild(createSvgEl(svg, 'ellipse', {
        cx: 56, cy: 56, rx: 44, ry: Math.max(4, Math.abs(Math.cos(camState.phi)) * 44),
        fill: 'none',
        stroke: '#27272A',
        'stroke-width': 1,
        'stroke-dasharray': '3 3',
      }));
      const axes = [
        { label: 'X', color: '#EAB308', vec: [1, 0, 0] },
        { label: 'Y', color: '#60A5FA', vec: [0, 1, 0] },
        { label: 'Z', color: '#FFFFFF', vec: [0, 0, 1] },
      ].map((a) => ({ ...a, pt: projectOrbitAxis(cam, a.vec[0], a.vec[1], a.vec[2], 36, t) }));
      axes.sort((a, b) => a.pt.depth - b.pt.depth);
      for (const a of axes) {
        svg.appendChild(createSvgEl(svg, 'line', {
          x1: 56,
          y1: 56,
          x2: roundTo(a.pt.x, 1),
          y2: roundTo(a.pt.y, 1),
          stroke: a.color,
          'stroke-width': 2.2,
          'stroke-linecap': 'round',
        }));
        svg.appendChild(createSvgEl(svg, 'circle', {
          cx: roundTo(a.pt.x, 1),
          cy: roundTo(a.pt.y, 1),
          r: 4,
          fill: a.color,
        }));
        const tx = 56 + (a.pt.x - 56) * 1.24;
        const ty = 56 + (a.pt.y - 56) * 1.24 + 3.5;
        const txt = createSvgEl(svg, 'text', {
          x: roundTo(clamp(tx, 10, 102), 1),
          y: roundTo(clamp(ty, 12, 104), 1),
          fill: a.color,
          'font-size': 10,
          'font-weight': 700,
          'text-anchor': 'middle',
          'font-family': 'JetBrains Mono, monospace',
          'pointer-events': 'none',
        });
        txt.textContent = a.label;
        svg.appendChild(txt);
      }
      svg.appendChild(createSvgEl(svg, 'circle', {
        cx: 56, cy: 56, r: 2.5, fill: '#A1A1AA',
      }));
    }

    const activeEl = document.activeElement;
    for (const [prop, val] of [
      ['phi', camState.phi],
      ['theta', camState.theta],
      ['gamma', camState.gamma],
      ['zoom', camState.zoom],
    ]) {
      const inp = el.querySelector(`input[data-orbit-prop="${prop}"]`);
      if (inp && inp !== activeEl) {
        inp.value = String(val);
      }
    }
  }

  _buildOrbitOverlayDom(el, nodeId) {
    el.textContent = '';

    const header = document.createElement('div');
    header.className = 'fm-orbit-header';
    const title = document.createElement('span');
    title.className = 'fm-orbit-title';
    title.textContent = `ORBIT · ${nodeId}`;
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'fm-btn fm-btn-sm';
    resetBtn.dataset.orbitReset = 'true';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const ctx = this.getStageContext();
      const fps = ctx.fps > 0 ? ctx.fps : 60;
      const t = (ctx.currentFrame || 0) / fps;
      const vp = ctx?.stage ? this._findNodeById(ctx.stage, nodeId, t) : null;
      if (!vp || !isViewport3DNode(vp)) return;
      const base = this.getBaseCamera3d(nodeId)
        || vp._initialCamera3d
        || vp.camera3d?._initialState
        || { phi: 1.134, theta: -0.7854, gamma: 0, zoom: 1, distance: 12 };
      const resetPatch = {
        phi: roundTo(Number.isFinite(base.phi) ? base.phi : 1.134, 4),
        theta: roundTo(Number.isFinite(base.theta) ? base.theta : -0.7854, 4),
        gamma: roundTo(Number.isFinite(base.gamma) ? base.gamma : 0, 4),
        zoom: roundTo(Number.isFinite(base.zoom) ? base.zoom : 1, 3),
        distance: roundTo(Number.isFinite(base.distance) ? base.distance : 12, 3),
      };
      if (!this.canDragNode(nodeId)) {
        this.onLockedDrag(nodeId);
        return;
      }
      this.onCommitCamera3D({ id: nodeId, camera3d: resetPatch, reset: true });
    });
    header.appendChild(title);
    header.appendChild(resetBtn);
    el.appendChild(header);

    const svgWrap = document.createElement('div');
    svgWrap.className = 'fm-orbit-svg-wrap';
    const svg = createSvgEl(this.svg, 'svg', {
      viewBox: '0 0 112 112',
      class: 'fm-orbit-svg',
      'aria-label': 'Drag to orbit 3D viewport',
    });
    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this._startOrbitDrag(e, nodeId, svg);
    });
    svgWrap.appendChild(svg);
    el.appendChild(svgWrap);

    const grid = document.createElement('div');
    grid.className = 'fm-orbit-grid';
    const fields = [
      { prop: 'phi', label: 'φ', min: 0.05, max: 3.09, step: 0.05 },
      { prop: 'theta', label: 'θ', min: -6.283, max: 6.283, step: 0.05 },
      { prop: 'gamma', label: 'γ', min: -3.142, max: 3.142, step: 0.05 },
      { prop: 'zoom', label: 'zoom', min: 0.2, max: 5, step: 0.05 },
    ];
    for (const f of fields) {
      const lbl = document.createElement('label');
      lbl.className = 'fm-orbit-field';
      const span = document.createElement('span');
      span.textContent = f.label;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.min = String(f.min);
      inp.max = String(f.max);
      inp.step = String(f.step);
      inp.dataset.orbitProp = f.prop;
      inp.addEventListener('input', () => {
        if (!this.canDragNode(nodeId)) {
          this.onLockedDrag(nodeId);
          return;
        }
        if (inp.value.trim() === '') return;
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const ctx = this.getStageContext();
        const fps = ctx.fps > 0 ? ctx.fps : 60;
        const t = (ctx.currentFrame || 0) / fps;
        const vp = ctx?.stage ? this._findNodeById(ctx.stage, nodeId, t) : null;
        if (!vp || !isViewport3DNode(vp)) return;
        const cur = readCamera3dState(vp);
        const clamped = clamp(val, f.min, f.max);
        const nextCam = { ...cur, [f.prop]: roundTo(clamped, f.prop === 'zoom' ? 3 : 4) };
        this.onPreviewCamera3D({ id: nodeId, camera3d: nextCam });
      });
      inp.addEventListener('change', () => {
        if (!this.canDragNode(nodeId)) {
          this.onLockedDrag(nodeId);
          return;
        }
        if (inp.value.trim() === '') return;
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const ctx = this.getStageContext();
        const fps = ctx.fps > 0 ? ctx.fps : 60;
        const t = (ctx.currentFrame || 0) / fps;
        const vp = ctx?.stage ? this._findNodeById(ctx.stage, nodeId, t) : null;
        if (!vp || !isViewport3DNode(vp)) return;
        const cur = readCamera3dState(vp);
        const clamped = clamp(val, f.min, f.max);
        const rounded = roundTo(clamped, f.prop === 'zoom' ? 3 : 4);
        inp.value = String(rounded);
        const nextCam = { ...cur, [f.prop]: rounded };
        this.onCommitCamera3D({ id: nodeId, camera3d: nextCam });
      });
      lbl.appendChild(span);
      lbl.appendChild(inp);
      grid.appendChild(lbl);
    }
    el.appendChild(grid);
  }

  _startOrbitDrag(e, nodeId, svgEl = null) {
    if (!this.canDragNode(nodeId)) {
      this.onLockedDrag(nodeId);
      return;
    }
    const ctx = this.getStageContext();
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const t = (ctx.currentFrame || 0) / fps;
    const vp = ctx?.stage ? this._findNodeById(ctx.stage, nodeId, t) : null;
    if (!vp || !isViewport3DNode(vp)) return;
    const startCam = readCamera3dState(vp);
    if (!startCam) return;

    if (typeof this._orbitDragCleanup === 'function') {
      this._orbitDragCleanup();
    }
    const startX = e.clientX;
    const startY = e.clientY;
    let lastCam = { ...startCam };
    let moved = false;
    this._orbitDragging = true;
    svgEl?.classList.add('is-dragging');

    const computeNext = (clientX, clientY) => {
      const dx = clientX - startX;
      const dy = clientY - startY;
      const theta = roundTo(startCam.theta - dx * 0.015, 4);
      const phi = roundTo(clamp(startCam.phi - dy * 0.012, 0.05, Math.PI - 0.05), 4);
      return { ...startCam, phi, theta };
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      this._orbitDragging = false;
      svgEl?.classList.remove('is-dragging');
      if (this._orbitDragCleanup === cleanup) {
        this._orbitDragCleanup = null;
      }
      if (this._orbitCancelFn === onCancel) {
        this._orbitCancelFn = null;
      }
    };

    const onMove = (ev) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 1) {
        moved = true;
      }
      lastCam = computeNext(ev.clientX, ev.clientY);
      this.onPreviewCamera3D({ id: nodeId, camera3d: lastCam });
    };

    const onUp = (ev) => {
      cleanup();
      if (moved || Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 1) {
        lastCam = computeNext(ev.clientX, ev.clientY);
        this.onCommitCamera3D({ id: nodeId, camera3d: lastCam });
      }
    };

    const onCancel = () => {
      cleanup();
      this.onPreviewCamera3D({ id: nodeId, camera3d: startCam, cancelled: true });
    };

    this._orbitDragCleanup = cleanup;
    this._orbitCancelFn = onCancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  _cancelOrbitDrag() {
    if (typeof this._orbitCancelFn === 'function') {
      const cancelFn = this._orbitCancelFn;
      this._orbitCancelFn = null;
      cancelFn();
    } else if (typeof this._orbitDragCleanup === 'function') {
      this._orbitDragCleanup();
    }
  }

  _updateReadout(text, opts = {}) {
    if (!this.readoutEl) return;
    this.readoutEl.textContent = '';
    if (opts.reactive) {
      const badge = document.createElement('span');
      badge.className = 'fm-badge-reactive';
      badge.textContent = 'REACTIVE';
      this.readoutEl.appendChild(badge);
      this.readoutEl.appendChild(document.createTextNode(` ${nfc(text)}`));
    } else {
      this.readoutEl.textContent = nfc(text);
    }
  }

  dispose() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    if (typeof this._orbitDragCleanup === 'function') {
      this._orbitDragCleanup();
    }
    this._orbitCancelFn = null;
    this._drag = null;
    this._ac.abort();
    this.svg.removeEventListener('pointerdown', this._onSvgPointerDown);
    window.removeEventListener('keydown', this._onKeyDown);
  }
}

export default {
  StageGizmoController,
};
