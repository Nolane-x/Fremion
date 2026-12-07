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

export class StageGizmoController {
  constructor(opts = {}) {
    if (!opts.svg) {
      throw new TypeError('StageGizmoController requires an SVG overlay element');
    }
    this.svg = opts.svg;
    this.readoutEl = opts.readoutEl ?? null;
    this.snapBtn = opts.snapBtn ?? null;
    this.resetBtn = opts.resetBtn ?? null;
    this.getStageContext = opts.getStageContext ?? (() => ({}));
    this.onPreviewTransform = opts.onPreviewTransform ?? (() => {});
    this.onCommitTransform = opts.onCommitTransform ?? (async () => {});
    this.onSelectTarget = opts.onSelectTarget ?? (() => {});

    this.snapEnabled = Boolean(opts.snapEnabled ?? false);
    this.snapGridPx = Number.isFinite(opts.snapGridPx) && opts.snapGridPx > 0 ? opts.snapGridPx : 10;
    this.selected = null; // { kind: 'node' | 'waypoint', id: string }
    this._drag = null;
    this._activeDragCleanup = null;

    this._bindEvents();
    this.render();
  }

  _bindEvents() {
    this.snapBtn?.addEventListener('click', () => {
      this.snapEnabled = !this.snapEnabled;
      this.snapBtn.setAttribute('aria-pressed', String(this.snapEnabled));
    });

    this.resetBtn?.addEventListener('click', () => {
      this.clearSelection();
    });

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
      if (e.key === 'Escape' && this._drag) {
        e.preventDefault();
        this._cancelDrag();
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
    return { kind: 'node', id: nfc(hits[0].node.id) };
  }

  selectNode(nodeId) {
    if (!nodeId) {
      this.clearSelection();
      return;
    }
    this.selected = { kind: 'node', id: nfc(nodeId) };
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
    this.selected = null;
    this.onSelectTarget(null);
    this.render();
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

    if (this.selected.kind === 'node') {
      const entry = this._findNodeEntryById(ctx.stage, this.selected.id, t);
      const node = entry?.node ?? null;
      if (!node) return;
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
      parallax,
      moved: !opts.requireThreshold,
      lastPatch: { ...snapshot },
    };

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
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
        this.onCommitTransform({
          kind: drag.target.kind,
          id: drag.target.id,
          patch: drag.lastPatch,
        });
      }
    };

    this._activeDragCleanup = cleanupListeners;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  _cancelDrag() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    const drag = this._drag;
    this._drag = null;
    if (!drag) return;
    this.onPreviewTransform({
      kind: drag.target.kind,
      id: drag.target.id,
      patch: { ...drag.snapshot },
    });
    this.render();
  }

  _applyDrag(clientX, clientY, dragRef = null) {
    const drag = dragRef || this._drag;
    if (!drag) return;
    const ctx = this.getStageContext();
    const pt = this._clientToStage(clientX, clientY, ctx);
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

        this.svg.appendChild(g);
        const deg = roundTo(((Number.isFinite(node.rotation) ? node.rotation : 0) * 180) / Math.PI, 1);
        this._updateReadout(
          `${nfc(node.id)} · x:${roundTo(node.x, 1)} y:${roundTo(node.y, 1)} scale:${roundTo(node.scaleX ?? 1, 2)},${roundTo(node.scaleY ?? 1, 2)} rot:${deg}°`,
        );
        return;
      }
    }

    this._updateReadout('Click a stage node or waypoint');
  }

  _updateReadout(text) {
    if (this.readoutEl) {
      this.readoutEl.textContent = nfc(text);
    }
  }

  dispose() {
    if (typeof this._activeDragCleanup === 'function') {
      this._activeDragCleanup();
    }
    this._drag = null;
    this.svg.removeEventListener('pointerdown', this._onSvgPointerDown);
    window.removeEventListener('keydown', this._onKeyDown);
  }
}

export default {
  StageGizmoController,
};
