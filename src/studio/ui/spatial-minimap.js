/**
 * Fremion Browser Studio v3 — SpatialWorld & CameraJourney Minimap
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Displays SpatialWorld zones, CameraJourney Bezier path + numbered waypoints,
 * and active Camera viewport rectangle; clicking a zone or waypoint seeks to arrival/dwell frame.
 */

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function clampInt(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export class SpatialMinimapController {
  constructor(opts = {}) {
    if (!opts.canvas) {
      throw new TypeError('SpatialMinimapController requires a canvas element');
    }
    this.canvas = opts.canvas;
    this.ctx = this.canvas.getContext('2d');
    this.sectionEl = opts.sectionEl ?? null;
    this.toggleBtn = opts.toggleBtn ?? null;

    this.getSpatialData = opts.getSpatialData ?? (() => ({ zones: [], waypoints: [], camera: null, width: 1920, height: 1080, fps: 60, durationInFrames: 1, currentFrame: 0 }));
    this.onSeek = opts.onSeek ?? (() => {});
    this.onSelectWaypoint = opts.onSelectWaypoint ?? (() => {});
    this._t = typeof opts.t === 'function' ? opts.t : null;

    this.selectedWaypointId = null;
    this.collapsed = Boolean(opts.collapsed ?? false);
    this._cssWidth = 260;
    this._cssHeight = 148;
    this._hitTargets = [];
    this._ro = null;

    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    this.toggleBtn?.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
    });

    if (typeof ResizeObserver === 'function' && this.canvas.parentElement) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.canvas.parentElement);
    }

    this._onPointerDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const rect = this.canvas.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const hit = this._hitTestCss(cx, cy);
      if (hit) {
        if (hit.waypoint) {
          this.selectedWaypointId = nfc(hit.waypoint.id);
          this.onSelectWaypoint(hit.waypoint);
        }
        if (Number.isInteger(hit.targetFrame)) {
          this.onSeek(hit.targetFrame);
        }
        this.draw();
      }
    };

    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  _syncToggleButton() {
    if (!this.toggleBtn) return;
    this.toggleBtn.setAttribute('aria-expanded', String(!this.collapsed));
    const key = this.collapsed ? 'inspector.show' : 'inspector.hide';
    const fallback = this.collapsed ? 'Show' : 'Hide';
    this.toggleBtn.textContent = nfc(this._t ? this._t(key) : fallback);
  }

  refreshI18n() {
    this._syncToggleButton();
  }

  setCollapsed(collapsed) {
    this.collapsed = Boolean(collapsed);
    this.canvas.hidden = this.collapsed;
    this._syncToggleButton();
    if (!this.collapsed) {
      this.resize();
    }
  }

  setSelectedWaypoint(waypointId) {
    this.selectedWaypointId = waypointId ? nfc(waypointId) : null;
    this.draw();
  }

  resize() {
    if (this.collapsed) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(120, Math.floor(rect.width || this.canvas.clientWidth || 260));
    const cssH = Math.max(64, Math.floor(rect.height || this.canvas.clientHeight || 148));
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    this._cssWidth = cssW;
    this._cssHeight = cssH;

    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.draw();
  }

  _hitTestCss(cx, cy) {
    // Prefer waypoint circles first
    for (const item of this._hitTargets) {
      if (item.kind === 'waypoint') {
        if (Math.hypot(cx - item.x, cy - item.y) <= (item.radius || 14)) {
          return item;
        }
      }
    }
    for (const item of this._hitTargets) {
      if (item.kind === 'zone') {
        if (cx >= item.x && cx <= item.x + item.width && cy >= item.y && cy <= item.y + item.height) {
          return item;
        }
      }
    }
    return null;
  }

  getHitTargets() {
    return this._hitTargets.map((t) => ({ ...t }));
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx || this.collapsed) return;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (W <= 0 || H <= 0) return;

    const dpr = W / Math.max(1, this._cssWidth);
    const data = this.getSpatialData() || {};
    const zones = Array.isArray(data.zones) ? data.zones : [];
    const waypoints = Array.isArray(data.waypoints) ? data.waypoints : [];
    const camera = data.camera ?? null;
    const sceneW = Number.isFinite(data.width) && data.width > 0 ? data.width : 1920;
    const sceneH = Number.isFinite(data.height) && data.height > 0 ? data.height : 1080;
    const fps = Number.isFinite(data.fps) && data.fps > 0 ? data.fps : 60;
    const maxFrame = Math.max(0, (data.durationInFrames || 1) - 1);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#060608';
    ctx.fillRect(0, 0, W, H);

    // Compute world bounds across zones, waypoints, and camera viewport
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const z of zones) {
      const zw = z.width || sceneW;
      const zh = z.height || sceneH;
      minX = Math.min(minX, z.x - zw * 0.5);
      maxX = Math.max(maxX, z.x + zw * 0.5);
      minY = Math.min(minY, z.y - zh * 0.5);
      maxY = Math.max(maxY, z.y + zh * 0.5);
    }
    for (const wp of waypoints) {
      minX = Math.min(minX, wp.x - sceneW * 0.5);
      maxX = Math.max(maxX, wp.x + sceneW * 0.5);
      minY = Math.min(minY, wp.y - sceneH * 0.5);
      maxY = Math.max(maxY, wp.y + sceneH * 0.5);
    }
    if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.y)) {
      const camZoom = Math.max(0.05, Number.isFinite(camera.zoom) ? camera.zoom : 1);
      const cw = sceneW / camZoom;
      const ch = sceneH / camZoom;
      minX = Math.min(minX, camera.x - cw * 0.5);
      maxX = Math.max(maxX, camera.x + cw * 0.5);
      minY = Math.min(minY, camera.y - ch * 0.5);
      maxY = Math.max(maxY, camera.y + ch * 0.5);
    }

    if (!Number.isFinite(minX) || maxX <= minX) {
      minX = -sceneW * 0.5;
      maxX = sceneW * 0.5;
      minY = -sceneH * 0.5;
      maxY = sceneH * 0.5;
    }

    const pad = 12 * dpr;
    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);
    const scale = Math.min((W - pad * 2) / worldW, (H - pad * 2) / worldH);
    const offsetX = (W - worldW * scale) * 0.5 - minX * scale;
    const offsetY = (H - worldH * scale) * 0.5 - minY * scale;

    const toCanvas = (wx, wy) => ({
      x: wx * scale + offsetX,
      y: wy * scale + offsetY,
    });

    this._hitTargets = [];

    // 1. Draw SpatialWorld zones
    for (const z of zones) {
      const zw = (z.width || sceneW) * scale;
      const zh = (z.height || sceneH) * scale;
      const tl = toCanvas(z.x - (z.width || sceneW) * 0.5, z.y - (z.height || sceneH) * 0.5);

      ctx.save();
      ctx.fillStyle = 'rgba(23, 23, 29, 0.72)';
      ctx.fillRect(tl.x, tl.y, zw, zh);
      ctx.strokeStyle = z.accentColor || '#52525B';
      ctx.lineWidth = Math.max(1, 1.25 * dpr);
      ctx.strokeRect(tl.x, tl.y, zw, zh);

      const label = nfc(z.label || z.id);
      if (label && zw > 24 * dpr) {
        ctx.fillStyle = '#A1A1AA';
        ctx.font = `600 ${Math.max(8, Math.round(9 * dpr))}px "JetBrains Mono", monospace`;
        ctx.fillText(label.slice(0, 14), tl.x + 4 * dpr, tl.y + 11 * dpr);
      }
      ctx.restore();

      const matchingWp = waypoints.find((w) => nfc(w.zoneId) === nfc(z.id))
        ?? waypoints.reduce((best, w) => {
          const d = Math.hypot(w.x - z.x, w.y - z.y);
          if (!best || d < best.d) return { wp: w, d };
          return best;
        }, null)?.wp
        ?? null;
      const targetFrame = matchingWp
        ? clampInt(Math.round((matchingWp.at + (matchingWp.flightDuration || 0)) * fps), 0, maxFrame)
        : 0;

      this._hitTargets.push({
        kind: 'zone',
        id: nfc(z.id),
        x: tl.x / dpr,
        y: tl.y / dpr,
        width: zw / dpr,
        height: zh / dpr,
        waypoint: matchingWp,
        targetFrame,
      });
    }

    // 2. Draw CameraJourney Bezier path connecting waypoints
    if (waypoints.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.75)';
      ctx.lineWidth = Math.max(1.2, 1.5 * dpr);
      ctx.beginPath();
      const p0 = toCanvas(waypoints[0].x, waypoints[0].y);
      ctx.moveTo(p0.x, p0.y);

      for (let i = 1; i < waypoints.length; i++) {
        const prev = waypoints[i - 1];
        const curr = waypoints[i];
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        const dist = Math.hypot(dx, dy);
        const arc = Number.isFinite(curr.pathArc) ? curr.pathArc : 0;
        const pEnd = toCanvas(curr.x, curr.y);
        if (arc !== 0 && dist > 1) {
          const nx = -dy / dist;
          const ny = dx / dist;
          const ctrl = toCanvas((prev.x + curr.x) * 0.5 + arc * nx, (prev.y + curr.y) * 0.5 + arc * ny);
          ctx.quadraticCurveTo(ctrl.x, ctrl.y, pEnd.x, pEnd.y);
        } else {
          ctx.lineTo(pEnd.x, pEnd.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // 3. Draw numbered waypoint nodes
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      const pt = toCanvas(wp.x, wp.y);
      const isSelected = nfc(wp.id) === this.selectedWaypointId;
      const r = (isSelected ? 7.5 : 6) * dpr;

      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#EAB308' : '#60A5FA';
      ctx.fill();
      ctx.strokeStyle = '#060608';
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();

      ctx.fillStyle = '#060608';
      ctx.font = `700 ${Math.max(8, Math.round(9 * dpr))}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), pt.x, pt.y + 0.5 * dpr);
      ctx.restore();

      const arrivalSec = (Number.isFinite(wp.at) ? wp.at : 0) + (Number.isFinite(wp.flightDuration) ? wp.flightDuration : 0);
      const targetFrame = clampInt(Math.round(arrivalSec * fps), 0, maxFrame);

      this._hitTargets.push({
        kind: 'waypoint',
        id: nfc(wp.id),
        x: pt.x / dpr,
        y: pt.y / dpr,
        radius: 14,
        waypoint: wp,
        targetFrame,
      });
    }

    // 4. Draw active Camera viewport rectangle
    if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.y)) {
      const camZoom = Math.max(0.05, Number.isFinite(camera.zoom) ? camera.zoom : 1);
      const vw = (sceneW / camZoom) * scale;
      const vh = (sceneH / camZoom) * scale;
      const center = toCanvas(camera.x, camera.y);
      const rot = Number.isFinite(camera.rotation) ? camera.rotation : 0;

      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate(-rot);
      ctx.strokeStyle = '#EAB308';
      ctx.lineWidth = Math.max(1.5, 2 * dpr);
      ctx.strokeRect(-vw * 0.5, -vh * 0.5, vw, vh);
      ctx.fillStyle = 'rgba(234, 179, 8, 0.08)';
      ctx.fillRect(-vw * 0.5, -vh * 0.5, vw, vh);
      ctx.restore();
    }
  }

  dispose() {
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('resize', this._onResize);
  }
}

export default {
  SpatialMinimapController,
};
