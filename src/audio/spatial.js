/**
 * Deterministic Auto-Spatial Stereo Panning
 * Projects Node bounds/world coordinates or { x, y } points through Camera.worldToScreen()
 * and maps horizontal screen position into [-maxPan, maxPan].
 * Pure-JS browser-safe ESM: zero node:* imports, zero randomness.
 */

import { clamp } from '../core/easing.js';
import { LAYOUT } from '../core/palette.js';

export const DEFAULT_MAX_AUTO_PAN = 0.85;

function validateSpatialOpts(opts) {
  if (opts !== undefined && opts !== null && typeof opts !== 'object') {
    throw new TypeError(`Spatial panning options must be an object, got ${typeof opts}`);
  }
  const o = opts ?? {};
  const width = o.width ?? LAYOUT.width;
  const height = o.height ?? LAYOUT.height;
  const t = o.t ?? 0;
  const maxPan = o.maxPan ?? DEFAULT_MAX_AUTO_PAN;

  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
    throw new RangeError(`computeSpatialPan requires finite positive width, got ${width}`);
  }
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(`computeSpatialPan requires finite positive height, got ${height}`);
  }
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`computeSpatialPan requires finite timestamp t, got ${t}`);
  }
  if (typeof maxPan !== 'number' || !Number.isFinite(maxPan) || maxPan <= 0 || maxPan > 1) {
    throw new RangeError(`computeSpatialPan requires maxPan in (0, 1], got ${maxPan}`);
  }

  return { width, height, t, maxPan, target: o.target };
}

/**
 * Project a Node or { x, y } point through Camera.worldToScreen() / getScreenBounds()
 * and map horizontal screen position to stereo pan in [-maxPan, maxPan].
 */
export function computeSpatialPan(target, camera = null, opts = {}) {
  const { width, height, t, maxPan } = validateSpatialOpts(opts);
  if (target == null || typeof target !== 'object') {
    return 0;
  }

  let screenX = null;

  if (typeof target.getScreenBounds === 'function') {
    const b = target.getScreenBounds(camera, width, height, t);
    if (b && Number.isFinite(b.x) && Number.isFinite(b.width) && (b.width > 0 || b.height > 0)) {
      screenX = b.x + b.width * 0.5;
    }
  }

  if (screenX === null && typeof target.getWorldPosition === 'function') {
    const wp = target.getWorldPosition();
    if (wp && Number.isFinite(wp.x) && Number.isFinite(wp.y)) {
      const parallax = typeof target.getEffectiveParallax === 'function'
        ? target.getEffectiveParallax()
        : (target.parallax ?? 1);
      screenX = camera
        ? camera.worldToScreen(wp.x, wp.y, width, height, t, parallax).x
        : width * 0.5 + wp.x;
    }
  }

  if (screenX === null && Number.isFinite(target.x)) {
    const wy = Number.isFinite(target.y) ? target.y : 0;
    const parallax = target.parallax ?? 1;
    screenX = camera
      ? camera.worldToScreen(target.x, wy, width, height, t, parallax).x
      : width * 0.5 + target.x;
  }

  if (screenX === null || !Number.isFinite(screenX)) {
    return 0;
  }

  const halfW = width * 0.5;
  const pan = clamp((screenX - halfW) / halfW, -maxPan, maxPan);
  return Number.isFinite(pan) ? pan : 0;
}

/**
 * Resolve effective pan for an SFX event, honoring explicit numeric `pan` overrides.
 */
export function resolveEventSpatialPan(ev, camera = null, opts = {}) {
  const validated = validateSpatialOpts(opts);
  if (!ev || typeof ev !== 'object') {
    return 0;
  }

  if (ev._explicitPan === true) {
    return clamp(Number.isFinite(ev.pan) ? ev.pan : 0, -1, 1);
  }
  if (ev._explicitPan === undefined && Number.isFinite(ev.pan)) {
    return clamp(ev.pan, -1, 1);
  }
  if (ev._autoPan === false || ev.autoPan === false) {
    return clamp(Number.isFinite(ev.pan) ? ev.pan : 0, -1, 1);
  }

  const target = ev._spatialTarget ?? ev.target ?? validated.target ?? null;
  if (!target) {
    return clamp(Number.isFinite(ev.pan) ? ev.pan : 0, -1, 1);
  }

  const eventTime = opts?.t ?? (Number.isFinite(ev.time) ? ev.time : 0);
  return computeSpatialPan(target, camera, {
    width: validated.width,
    height: validated.height,
    t: eventTime,
    maxPan: validated.maxPan,
  });
}
