/**
 * Fremion Studio — Browser-Safe Content Sidecar Core (`W11-M3`, `ADR-051`)
 *
 * Non-destructive `<sceneDir>/<stem>.content.json` schema, validator,
 * editability analyzer, and idempotent seek-safe stage/timeline applier.
 *
 * - 100% browser-safe pure ESM (ZERO `node:*`, zero non-deterministic randomness or wall-clock calls,
 *   ZERO unsafe DOM sinks, ZERO external URLs).
 * - Shared identically by Browser Studio UI, Studio HTTP server, and Headless Chrome render.
 * - Strict `.normalize('NFC')` on ALL strings.
 */

import { clamp, resolveEasing } from '../core/easing.js';
import { PALETTE } from '../core/palette.js';
import { deriveSeed } from '../core/prng.js';
import { FOLEY_PRESETS, resolveFoleyPreset } from '../audio/foley.js';
import { VectorArrow } from '../primitives/annotations.js';
import { ArchivalMedia } from '../primitives/archival-media.js';
import { MathExpr } from '../primitives/math-expr.js';
import {
  CHARACTER_EXPRESSIONS,
  STICK_POSES,
  StickCharacterRig,
  VALID_CHARACTER_FPS,
} from '../primitives/stick-character-rig.js';
import { SvgMobject, sanitizeSvgXml } from '../primitives/svg-mobject.js';
import { TextNode } from '../primitives/text-node.js';
import { VectorPath } from '../primitives/vector-path.js';

export const CONTENT_SIDECAR_VERSION = 1;

export const CONTENT_NODE_KINDS = Object.freeze([
  'text',
  'math',
  'rect',
  'circle',
  'line',
  'arrow',
  'image',
  'svg',
  'character',
]);

const CONTENT_NODE_KIND_SET = new Set(CONTENT_NODE_KINDS);
const FOLEY_PRESET_SET = new Set(FOLEY_PRESETS);
const VALID_CHARACTER_FPS_SET = new Set(VALID_CHARACTER_FPS);
const VALID_EXPRESSION_SET = new Set(CHARACTER_EXPRESSIONS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_NODE_IDS = new Set(['stage_root', 'stage_hud']);

const MAX_ADDED_NODES = 200;
const MAX_SFX_CUES = 200;
const MAX_DELETED_NODE_IDS = 500;
const MAX_NODE_OVERRIDES = 500;
const MAX_ID_LEN = 120;
const MAX_TEXT_LEN = 8000;
const MAX_SVG_XML_LEN = 200_000;
const MAX_SRC_LEN = 1024;
const MAX_COLOR_LEN = 128;
const MAX_DEPTH = 16;

const CONTENT_DELETED_UPDATER_ID = '__fm_content_deleted';
const WORKSPACE_HIDDEN_UPDATER_ID = '__fm_workspace_hidden';
const SIDECAR_CAMERA3D_UPDATER_ID = '__fm_sidecar_camera3d';

const IMPERATIVE_CTOR_NAMES = new Set([
  'AlwaysRedraw',
  'Viewport3D',
  'Mesh3D',
  'ParametricSurface3D',
  'ParametricCurve3D',
  'Polyhedron3D',
  'LinearTransform3D',
  'ThreeDAxes',
  'Vector3D',
  'Arrow3D',
  'Plane3D',
  'TangentPlane3D',
  'Particles',
  'WaveOptics',
  'PhysicsWorld2D',
  'AgentSim2D',
  'AlgoTrace',
  'NeuralNetViz',
  'LiveHistogram',
]);

const ALLOWED_TOP_KEYS = new Set([
  'version',
  'addedNodes',
  'nodeOverrides',
  'deletedNodeIds',
  'sfxCues',
]);

const ALLOWED_COMMON_NODE_KEYS = new Set([
  'id',
  'kind',
  'label',
  'layer',
  'x',
  'y',
  'scale',
  'scaleX',
  'scaleY',
  'rotation',
  'opacity',
  'visible',
  'zIndex',
  'enterAt',
  'enterDuration',
  'exitAt',
  'exitDuration',
  'ease',
  'meta',
]);

const ALLOWED_NODE_KEYS_BY_KIND = Object.freeze({
  text: new Set([...ALLOWED_COMMON_NODE_KEYS, 'text', 'fontSize', 'fontFamily', 'fontWeight', 'color', 'fill', 'align', 'maxWidth', 'lineHeight']),
  math: new Set([...ALLOWED_COMMON_NODE_KEYS, 'latex', 'fontSize', 'color', 'fill', 'displayMode']),
  rect: new Set([...ALLOWED_COMMON_NODE_KEYS, 'width', 'height', 'cornerRadius', 'radius', 'fill', 'stroke', 'strokeWidth']),
  circle: new Set([...ALLOWED_COMMON_NODE_KEYS, 'radius', 'fill', 'stroke', 'strokeWidth']),
  line: new Set([...ALLOWED_COMMON_NODE_KEYS, 'x1', 'y1', 'x2', 'y2', 'stroke', 'color', 'strokeWidth']),
  arrow: new Set([...ALLOWED_COMMON_NODE_KEYS, 'x1', 'y1', 'x2', 'y2', 'stroke', 'color', 'strokeWidth', 'headSize', 'doubleHeaded', 'curvature']),
  image: new Set([...ALLOWED_COMMON_NODE_KEYS, 'src', 'width', 'height', 'grayscale', 'vignette']),
  svg: new Set([...ALLOWED_COMMON_NODE_KEYS, 'svgXml', 'src', 'width', 'height', 'fitWidth', 'fitHeight', 'center']),
  character: new Set([...ALLOWED_COMMON_NODE_KEYS, 'pose', 'expression', 'characterFps', 'height', 'color', 'stroke', 'strokeWidth', 'facing', 'showExpression', 'showAccentBand', 'accentColor']),
});

const ALLOWED_OVERRIDE_KEYS = new Set([
  'text',
  'latex',
  'fill',
  'stroke',
  'strokeWidth',
  'color',
  'opacity',
  'visible',
  'fontSize',
  'scale',
  'scaleX',
  'scaleY',
  'x',
  'y',
  'rotation',
  'enterAt',
  'enterDuration',
  'exitAt',
  'exitDuration',
  'ease',
  'pose',
  'expression',
  'characterFps',
  'zIndex',
]);

const ALLOWED_SFX_KEYS = new Set([
  'id',
  'preset',
  'timeSec',
  'frame',
  'volume',
  'pan',
  'pitch',
  'targetNodeId',
]);

function makeError(statusCode, message) {
  const err = new Error(String(message ?? '').normalize('NFC'));
  err.statusCode = statusCode;
  return err;
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function normZero(n) {
  return Object.is(n, -0) ? 0 : n;
}

function assertNoForbiddenKeysDeep(value, label = 'content sidecar', depth = 0) {
  if (depth > MAX_DEPTH) {
    throw makeError(400, `${label} exceeds maximum nesting depth (${MAX_DEPTH})`);
  }
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeysDeep(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw makeError(400, `${label} must contain only plain objects and arrays`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    assertNoForbiddenKeysDeep(value[key], `${label}.${key}`, depth + 1);
  }
}

function assertAllowedKeys(obj, allowedSet, label) {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(nfc(key))) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown field "${key}" in ${label}`);
    }
  }
}

function validateId(raw, label) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  const clean = nfc(raw).trim();
  if (!clean || clean.length > MAX_ID_LEN) {
    throw makeError(400, `${label} must be 1..${MAX_ID_LEN} characters`);
  }
  if (FORBIDDEN_KEYS.has(clean)) {
    throw makeError(400, `Forbidden ${label} "${clean}"`);
  }
  if (RESERVED_NODE_IDS.has(clean)) {
    throw makeError(400, `Reserved ${label} "${clean}"`);
  }
  if (/[\\/]/.test(clean)) {
    throw makeError(400, `${label} must not contain "/" or "\\"`);
  }
  if (/[\x00-\x1f\x7f]/.test(clean)) {
    throw makeError(400, `${label} must not contain control characters`);
  }
  return clean;
}

function validateFiniteNumber(raw, label, { min = -Infinity, max = Infinity, exclusiveMin = null } = {}) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw makeError(400, `${label} must be a finite number`);
  }
  if (exclusiveMin !== null && raw <= exclusiveMin) {
    throw makeError(400, `${label} must be > ${exclusiveMin}, got ${raw}`);
  }
  if (raw < min || raw > max) {
    throw makeError(400, `${label} must be in [${min}, ${max}], got ${raw}`);
  }
  return normZero(raw);
}

const DISALLOWED_LATEX_CMD_RE = /\\(?:href|url|includegraphics|htmlStyle|htmlClass|def|gdef|edef|xdef|newcommand|renewcommand|providecommand|let|csname)\b/;
const STRICT_CSS_COLOR_RE = /^(?:transparent|currentcolor|[a-zA-Z]{3,32}|#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)%?(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|rgba?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)%?(?:\s+[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*\/\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|hsla?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*,\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\)|hsla?\(\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?(?:\s+[+-]?(?:\d+\.?\d*|\.\d+)%?){2}(?:\s*\/\s*[+-]?(?:\d+\.?\d*|\.\d+)%?)?\s*\))$/i;

function validateOptionalColor(raw, label) {
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a color string or null`);
  }
  const clean = nfc(raw).trim();
  if (!clean || clean.length > MAX_COLOR_LEN) {
    throw makeError(400, `${label} must be a valid color string (1..${MAX_COLOR_LEN} chars)`);
  }
  if (/url\s*\(|javascript:|vbscript:|data:|[\x00-\x1f\x7f<>;{}\\'"]/i.test(clean) || !STRICT_CSS_COLOR_RE.test(clean)) {
    throw makeError(400, `${label} contains disallowed or invalid CSS color syntax`);
  }
  return clean;
}

function validateSafeLatex(raw, label) {
  const clean = validateSafeText(raw, label, { allowEmpty: false });
  if (DISALLOWED_LATEX_CMD_RE.test(clean)) {
    throw makeError(400, `${label} contains disallowed LaTeX command`);
  }
  return clean;
}

function validateEase(raw, label) {
  if (typeof raw !== 'string' && !isPlainObject(raw)) {
    throw makeError(400, `${label} must be an easing preset name or descriptor object`);
  }
  const clean = typeof raw === 'string' ? nfc(raw).trim() : raw;
  if (typeof clean === 'string' && !clean) {
    throw makeError(400, `${label} must not be empty`);
  }
  try {
    resolveEasing(clean);
  } catch (err) {
    throw makeError(400, `Invalid easing in ${label}: ${err?.message || String(raw)}`);
  }
  return clean;
}

function validateSafeText(raw, label, { allowEmpty = true, maxLen = MAX_TEXT_LEN } = {}) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a string`);
  }
  const clean = nfc(raw);
  if (clean.includes('\0')) {
    throw makeError(400, `${label} must not contain null bytes`);
  }
  if (!allowEmpty && clean.trim().length === 0) {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  if (clean.length > maxLen) {
    throw makeError(400, `${label} exceeds maximum length of ${maxLen} characters`);
  }
  return clean;
}

const BANNED_FONT_FAMILY_RE = /\bgeorgia\b/i;

export function isBannedFontFamily(raw) {
  if (typeof raw !== 'string') return false;
  return BANNED_FONT_FAMILY_RE.test(nfc(raw));
}

export function assertSafeFontFamily(raw, label = 'fontFamily') {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a string`);
  }
  const clean = nfc(raw).trim();
  if (!clean || clean.length > MAX_COLOR_LEN) {
    throw makeError(400, `${label} must be a non-empty font token`);
  }
  if (isBannedFontFamily(clean)) {
    throw makeError(400, `${label} must not reference Georgia (missing Vietnamese diacritics)`);
  }
  if (/[\x00-\x1f\x7f;{}()<>]/.test(clean)) {
    throw makeError(400, `${label} contains disallowed characters`);
  }
  return clean;
}

function validateSafeFontFamily(raw, label) {
  return assertSafeFontFamily(raw, label);
}

/**
 * Validate a local workspace media path (`/assets/...` or `/__scene_dir/...`).
 * Strictly rejects remote URLs, executable schemes, data URIs, `..` traversal,
 * backslashes, drive prefixes, and null bytes.
 */
export function validateSafeLocalMediaSrc(raw, { requireSvgExt = false, requireImageExt = false, label = 'src' } = {}) {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a non-empty string`);
  }
  const clean = nfc(raw).trim();
  if (!clean || clean.length > MAX_SRC_LEN) {
    throw makeError(400, `${label} must be 1..${MAX_SRC_LEN} characters`);
  }
  if (clean.includes('\0') || /%00/i.test(clean)) {
    throw makeError(400, `${label} must not contain null bytes`);
  }
  if (clean.includes('\\') || /%5c/i.test(clean)) {
    throw makeError(400, `${label} must not contain backslashes`);
  }
  if (/^(?:https?:|javascript:|vbscript:|data:|blob:|file:|ftp:|wss?:|\/\/)/i.test(clean)) {
    throw makeError(400, `${label} must be a safe workspace-relative path under /assets/ or /__scene_dir/`);
  }
  if (/^[a-zA-Z]:/.test(clean)) {
    throw makeError(400, `${label} must not be an absolute drive path`);
  }
  if (clean.includes('//')) {
    throw makeError(400, `${label} must not contain repeated slashes`);
  }
  if (/%(?:2e|2f)/i.test(clean) || /(?:^|\/)\.\.(?:\/|$)/.test(clean) || /(?:^|\/)\.(?:\/|$)/.test(clean)) {
    throw makeError(400, `${label} must not contain path traversal segments`);
  }
  if (/[\x00-\x1f\x7f?#]/.test(clean)) {
    throw makeError(400, `${label} must not contain control characters, query strings, or fragments`);
  }
  if (!clean.startsWith('/assets/') && !clean.startsWith('/__scene_dir/')) {
    throw makeError(400, `${label} must start with "/assets/" or "/__scene_dir/"`);
  }
  let decoded = clean;
  for (let pass = 0; pass < 4; pass++) {
    let next;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      throw makeError(400, `${label} contains malformed URI encoding`);
    }
    if (
      next.includes('\0')
      || next.includes('\\')
      || next.includes('//')
      || /%(?:2e|2f|5c|00)/i.test(next)
      || /(?:^|\/)\.\.(?:\/|$)/.test(next)
      || /(?:^|\/)\.(?:\/|$)/.test(next)
    ) {
      throw makeError(400, `${label} contains forbidden traversal after decoding`);
    }
    if (next === decoded) break;
    decoded = next;
  }
  const rest = clean.startsWith('/assets/')
    ? clean.slice('/assets/'.length)
    : clean.slice('/__scene_dir/'.length);
  if (!rest || clean.endsWith('/')) {
    throw makeError(400, `${label} must point to a file path`);
  }
  if (requireSvgExt && !/\.svg$/i.test(clean)) {
    throw makeError(400, `${label} for svg node must end with ".svg"`);
  }
  if (requireImageExt && !/\.(png|jpe?g|webp|gif|svg)$/i.test(clean)) {
    throw makeError(400, `${label} for image node must end with a valid image extension (.png, .jpg, .jpeg, .webp, .gif, .svg)`);
  }
  return clean;
}

function validatePose(raw, label) {
  if (typeof raw === 'string') {
    const key = nfc(raw).trim();
    if (!Object.hasOwn(STICK_POSES, key)) {
      throw makeError(400, `Unknown character pose "${key}" in ${label}`);
    }
    return key;
  }
  if (isPlainObject(raw)) {
    const allowedBones = new Set(Object.keys(STICK_POSES.idle));
    const clean = {};
    for (const [k, v] of Object.entries(raw)) {
      const bk = nfc(k).trim();
      if (!allowedBones.has(bk)) {
        throw makeError(400, `Unknown pose bone "${bk}" in ${label}`);
      }
      clean[bk] = validateFiniteNumber(v, `${label}.${bk}`, { min: -Math.PI * 4, max: Math.PI * 4 });
    }
    return clean;
  }
  throw makeError(400, `${label} must be a pose preset name or bone-angle object`);
}

function validateCharacterFps(raw, label) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || !VALID_CHARACTER_FPS_SET.has(raw)) {
    throw makeError(400, `${label} must be one of ${VALID_CHARACTER_FPS.join(', ')}, got ${raw}`);
  }
  return raw;
}

function validateTimingFields(src, out, label) {
  if (src.enterAt !== undefined && src.enterAt !== null) {
    out.enterAt = validateFiniteNumber(src.enterAt, `${label}.enterAt`, { min: 0 });
  }
  if (src.enterDuration !== undefined && src.enterDuration !== null) {
    out.enterDuration = validateFiniteNumber(src.enterDuration, `${label}.enterDuration`, { min: 0 });
  }
  if (src.exitAt !== undefined && src.exitAt !== null) {
    out.exitAt = validateFiniteNumber(src.exitAt, `${label}.exitAt`, { min: 0 });
  }
  if (src.exitDuration !== undefined && src.exitDuration !== null) {
    out.exitDuration = validateFiniteNumber(src.exitDuration, `${label}.exitDuration`, { min: 0 });
  }
  if (src.ease !== undefined && src.ease !== null) {
    out.ease = validateEase(src.ease, `${label}.ease`);
  }
  if (out.enterAt !== undefined && out.exitAt !== undefined && out.exitAt < out.enterAt) {
    throw makeError(400, `${label}.exitAt (${out.exitAt}) must be >= enterAt (${out.enterAt})`);
  }
}

function validateAddedNode(raw, index) {
  const label = `addedNodes[${index}]`;
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be a plain object`);
  }
  const id = validateId(raw.id, `${label}.id`);
  const kind = nfc(raw.kind).trim();
  if (!CONTENT_NODE_KIND_SET.has(kind)) {
    throw makeError(400, `Unknown addedNodes kind "${kind}" in ${label}; expected one of ${CONTENT_NODE_KINDS.join(', ')}`);
  }
  assertAllowedKeys(raw, ALLOWED_NODE_KEYS_BY_KIND[kind], `${label} (${kind})`);

  const out = { id, kind };
  if (raw.label !== undefined && raw.label !== null) {
    out.label = validateSafeText(raw.label, `${label}.label`, { allowEmpty: true, maxLen: MAX_ID_LEN });
  }
  if (raw.layer !== undefined) {
    const layer = nfc(raw.layer).trim();
    if (layer !== 'world' && layer !== 'hud') {
      throw makeError(400, `${label}.layer must be "world" or "hud", got "${layer}"`);
    }
    out.layer = layer;
  } else {
    out.layer = 'world';
  }
  if (raw.x !== undefined) out.x = validateFiniteNumber(raw.x, `${label}.x`);
  if (raw.y !== undefined) out.y = validateFiniteNumber(raw.y, `${label}.y`);
  if (raw.scale !== undefined) out.scale = validateFiniteNumber(raw.scale, `${label}.scale`, { exclusiveMin: 0 });
  if (raw.scaleX !== undefined) out.scaleX = validateFiniteNumber(raw.scaleX, `${label}.scaleX`);
  if (raw.scaleY !== undefined) out.scaleY = validateFiniteNumber(raw.scaleY, `${label}.scaleY`);
  if (raw.rotation !== undefined) out.rotation = validateFiniteNumber(raw.rotation, `${label}.rotation`);
  if (raw.opacity !== undefined) out.opacity = validateFiniteNumber(raw.opacity, `${label}.opacity`, { min: 0, max: 1 });
  if (raw.visible !== undefined) {
    if (typeof raw.visible !== 'boolean') throw makeError(400, `${label}.visible must be a boolean`);
    out.visible = raw.visible;
  }
  if (raw.zIndex !== undefined) out.zIndex = validateFiniteNumber(raw.zIndex, `${label}.zIndex`);
  validateTimingFields(raw, out, label);

  if (raw.meta !== undefined && raw.meta !== null) {
    if (!isPlainObject(raw.meta)) {
      throw makeError(400, `${label}.meta must be a plain object`);
    }
    assertAllowedKeys(raw.meta, new Set(['componentRef']), `${label}.meta`);
    const metaOut = {};
    if (raw.meta.componentRef !== undefined && raw.meta.componentRef !== null) {
      if (!isPlainObject(raw.meta.componentRef)) {
        throw makeError(400, `${label}.meta.componentRef must be a plain object`);
      }
      assertAllowedKeys(
        raw.meta.componentRef,
        new Set(['componentId', 'version', 'variantId', 'localOverrides']),
        `${label}.meta.componentRef`,
      );
      const refId = validateId(raw.meta.componentRef.componentId, `${label}.meta.componentRef.componentId`);
      if (raw.meta.componentRef.version !== undefined) {
        if (!Number.isInteger(raw.meta.componentRef.version) || raw.meta.componentRef.version < 1) {
          throw makeError(400, `${label}.meta.componentRef.version must be a positive integer`);
        }
      }
      const refVer = raw.meta.componentRef.version ?? 1;
      const refVar = raw.meta.componentRef.variantId === null || raw.meta.componentRef.variantId === undefined
        ? null
        : validateId(raw.meta.componentRef.variantId, `${label}.meta.componentRef.variantId`);
      const localOverrides = {};
      if (raw.meta.componentRef.localOverrides !== undefined && raw.meta.componentRef.localOverrides !== null) {
        if (!isPlainObject(raw.meta.componentRef.localOverrides)) {
          throw makeError(400, `${label}.meta.componentRef.localOverrides must be a plain object`);
        }
        const allowedForKind = new Set([...ALLOWED_NODE_KEYS_BY_KIND[kind]].filter((k) => k !== 'id' && k !== 'meta' && k !== 'kind'));
        for (const [ok, ov] of Object.entries(raw.meta.componentRef.localOverrides)) {
          if (FORBIDDEN_KEYS.has(ok)) {
            throw makeError(400, `Forbidden key "${ok}" in ${label}.meta.componentRef.localOverrides`);
          }
          if (!allowedForKind.has(ok)) {
            throw makeError(400, `Disallowed override key "${ok}" for kind "${kind}" in ${label}.meta.componentRef.localOverrides`);
          }
          if (ov === undefined) continue;
          localOverrides[ok] = ov;
        }
        // Reuse full field-level validation for every override key against the node's own kind
        if (Object.keys(localOverrides).length > 0) {
          const synthetic = { ...raw, ...localOverrides };
          delete synthetic.meta;
          validateAddedNode(synthetic, index);
        }
      }
      metaOut.componentRef = { componentId: refId, version: refVer, variantId: refVar, localOverrides };
    }
    if (Object.keys(metaOut).length > 0) {
      out.meta = metaOut;
    }
  }

  if (kind === 'text') {
    out.text = validateSafeText(raw.text, `${label}.text`, { allowEmpty: true });
    if (raw.fontSize !== undefined) out.fontSize = validateFiniteNumber(raw.fontSize, `${label}.fontSize`, { exclusiveMin: 0, max: 1000 });
    if (raw.fontFamily !== undefined) out.fontFamily = validateSafeFontFamily(raw.fontFamily, `${label}.fontFamily`);
    if (raw.fontWeight !== undefined) {
      if (typeof raw.fontWeight === 'number') {
        out.fontWeight = validateFiniteNumber(raw.fontWeight, `${label}.fontWeight`, { min: 100, max: 900 });
      } else {
        out.fontWeight = validateSafeText(raw.fontWeight, `${label}.fontWeight`, { allowEmpty: false, maxLen: 32 }).trim();
      }
    }
    if (raw.color !== undefined) out.color = validateOptionalColor(raw.color, `${label}.color`);
    if (raw.fill !== undefined) out.fill = validateOptionalColor(raw.fill, `${label}.fill`);
    if (raw.align !== undefined) {
      const align = nfc(raw.align).trim();
      if (!['left', 'center', 'right'].includes(align)) {
        throw makeError(400, `${label}.align must be left, center, or right`);
      }
      out.align = align;
    }
    if (raw.maxWidth !== undefined && raw.maxWidth !== null) {
      out.maxWidth = validateFiniteNumber(raw.maxWidth, `${label}.maxWidth`, { exclusiveMin: 0 });
    }
    if (raw.lineHeight !== undefined) {
      out.lineHeight = validateFiniteNumber(raw.lineHeight, `${label}.lineHeight`, { exclusiveMin: 0, max: 10 });
    }
  } else if (kind === 'math') {
    out.latex = validateSafeLatex(raw.latex, `${label}.latex`);
    if (raw.fontSize !== undefined) out.fontSize = validateFiniteNumber(raw.fontSize, `${label}.fontSize`, { exclusiveMin: 0, max: 1000 });
    if (raw.color !== undefined) out.color = validateOptionalColor(raw.color, `${label}.color`);
    if (raw.fill !== undefined) out.fill = validateOptionalColor(raw.fill, `${label}.fill`);
    if (raw.displayMode !== undefined) {
      if (typeof raw.displayMode !== 'boolean') throw makeError(400, `${label}.displayMode must be a boolean`);
      out.displayMode = raw.displayMode;
    }
  } else if (kind === 'rect') {
    out.width = validateFiniteNumber(raw.width, `${label}.width`, { exclusiveMin: 0 });
    out.height = validateFiniteNumber(raw.height, `${label}.height`, { exclusiveMin: 0 });
    if (raw.cornerRadius !== undefined) {
      out.cornerRadius = validateFiniteNumber(raw.cornerRadius, `${label}.cornerRadius`, { min: 0 });
    }
    if (raw.radius !== undefined) {
      out.radius = validateFiniteNumber(raw.radius, `${label}.radius`, { min: 0 });
    }
    if (raw.fill !== undefined) out.fill = validateOptionalColor(raw.fill, `${label}.fill`);
    if (raw.stroke !== undefined) out.stroke = validateOptionalColor(raw.stroke, `${label}.stroke`);
    if (raw.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(raw.strokeWidth, `${label}.strokeWidth`, { min: 0 });
  } else if (kind === 'circle') {
    out.radius = validateFiniteNumber(raw.radius, `${label}.radius`, { exclusiveMin: 0 });
    if (raw.fill !== undefined) out.fill = validateOptionalColor(raw.fill, `${label}.fill`);
    if (raw.stroke !== undefined) out.stroke = validateOptionalColor(raw.stroke, `${label}.stroke`);
    if (raw.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(raw.strokeWidth, `${label}.strokeWidth`, { min: 0 });
  } else if (kind === 'line') {
    out.x1 = validateFiniteNumber(raw.x1, `${label}.x1`);
    out.y1 = validateFiniteNumber(raw.y1, `${label}.y1`);
    out.x2 = validateFiniteNumber(raw.x2, `${label}.x2`);
    out.y2 = validateFiniteNumber(raw.y2, `${label}.y2`);
    if (raw.stroke !== undefined) out.stroke = validateOptionalColor(raw.stroke, `${label}.stroke`);
    if (raw.color !== undefined) out.color = validateOptionalColor(raw.color, `${label}.color`);
    if (raw.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(raw.strokeWidth, `${label}.strokeWidth`, { min: 0 });
  } else if (kind === 'arrow') {
    out.x1 = validateFiniteNumber(raw.x1, `${label}.x1`);
    out.y1 = validateFiniteNumber(raw.y1, `${label}.y1`);
    out.x2 = validateFiniteNumber(raw.x2, `${label}.x2`);
    out.y2 = validateFiniteNumber(raw.y2, `${label}.y2`);
    if (raw.stroke !== undefined) out.stroke = validateOptionalColor(raw.stroke, `${label}.stroke`);
    if (raw.color !== undefined) out.color = validateOptionalColor(raw.color, `${label}.color`);
    if (raw.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(raw.strokeWidth, `${label}.strokeWidth`, { min: 0 });
    if (raw.headSize !== undefined) out.headSize = validateFiniteNumber(raw.headSize, `${label}.headSize`, { min: 0 });
    if (raw.curvature !== undefined) out.curvature = validateFiniteNumber(raw.curvature, `${label}.curvature`);
    if (raw.doubleHeaded !== undefined) {
      if (typeof raw.doubleHeaded !== 'boolean') throw makeError(400, `${label}.doubleHeaded must be a boolean`);
      out.doubleHeaded = raw.doubleHeaded;
    }
  } else if (kind === 'image') {
    out.src = validateSafeLocalMediaSrc(raw.src, { requireImageExt: true, label: `${label}.src` });
    if (raw.width !== undefined) out.width = validateFiniteNumber(raw.width, `${label}.width`, { exclusiveMin: 0 });
    if (raw.height !== undefined) out.height = validateFiniteNumber(raw.height, `${label}.height`, { exclusiveMin: 0 });
    if (raw.grayscale !== undefined) out.grayscale = validateFiniteNumber(raw.grayscale, `${label}.grayscale`, { min: 0, max: 1 });
    if (raw.vignette !== undefined) out.vignette = validateFiniteNumber(raw.vignette, `${label}.vignette`, { min: 0, max: 1 });
  } else if (kind === 'svg') {
    const hasXml = raw.svgXml !== undefined && raw.svgXml !== null;
    const hasSrc = raw.src !== undefined && raw.src !== null;
    if (!hasXml && !hasSrc) {
      throw makeError(400, `${label} (svg) requires either "svgXml" or safe local "src"`);
    }
    if (hasXml) {
      const xmlStr = validateSafeText(raw.svgXml, `${label}.svgXml`, { allowEmpty: false, maxLen: MAX_SVG_XML_LEN });
      try {
        out.svgXml = sanitizeSvgXml(xmlStr, { maxBytes: MAX_SVG_XML_LEN });
      } catch (err) {
        throw makeError(400, `${label}.svgXml rejected: ${err?.message || String(err)}`);
      }
    }
    if (hasSrc) {
      out.src = validateSafeLocalMediaSrc(raw.src, { requireSvgExt: true, label: `${label}.src` });
    }
    if (raw.width !== undefined) out.width = validateFiniteNumber(raw.width, `${label}.width`, { exclusiveMin: 0 });
    if (raw.height !== undefined) out.height = validateFiniteNumber(raw.height, `${label}.height`, { exclusiveMin: 0 });
    if (raw.fitWidth !== undefined) out.fitWidth = validateFiniteNumber(raw.fitWidth, `${label}.fitWidth`, { exclusiveMin: 0 });
    if (raw.fitHeight !== undefined) out.fitHeight = validateFiniteNumber(raw.fitHeight, `${label}.fitHeight`, { exclusiveMin: 0 });
    if (raw.center !== undefined) {
      if (typeof raw.center !== 'boolean') throw makeError(400, `${label}.center must be a boolean`);
      out.center = raw.center;
    }
  } else if (kind === 'character') {
    if (raw.pose !== undefined) out.pose = validatePose(raw.pose, `${label}.pose`);
    if (raw.expression !== undefined) {
      const expr = nfc(raw.expression).trim();
      if (!VALID_EXPRESSION_SET.has(expr)) {
        throw makeError(400, `Unknown character expression "${expr}" in ${label}`);
      }
      out.expression = expr;
    }
    if (raw.characterFps !== undefined) out.characterFps = validateCharacterFps(raw.characterFps, `${label}.characterFps`);
    if (raw.height !== undefined) out.height = validateFiniteNumber(raw.height, `${label}.height`, { exclusiveMin: 0 });
    if (raw.color !== undefined) out.color = validateOptionalColor(raw.color, `${label}.color`);
    if (raw.stroke !== undefined) out.stroke = validateOptionalColor(raw.stroke, `${label}.stroke`);
    if (raw.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(raw.strokeWidth, `${label}.strokeWidth`, { min: 0 });
    if (raw.facing !== undefined) {
      if (raw.facing !== 1 && raw.facing !== -1) {
        throw makeError(400, `${label}.facing must be 1 or -1`);
      }
      out.facing = raw.facing;
    }
    if (raw.showExpression !== undefined) {
      if (typeof raw.showExpression !== 'boolean') throw makeError(400, `${label}.showExpression must be a boolean`);
      out.showExpression = raw.showExpression;
    }
    if (raw.showAccentBand !== undefined) {
      if (typeof raw.showAccentBand !== 'boolean') throw makeError(400, `${label}.showAccentBand must be a boolean`);
      out.showAccentBand = raw.showAccentBand;
    }
    if (raw.accentColor !== undefined) out.accentColor = validateOptionalColor(raw.accentColor, `${label}.accentColor`);
  }

  return out;
}

function validateNodeOverride(rawId, rawVal) {
  const id = validateId(rawId, 'nodeOverrides key');
  const label = `nodeOverrides["${id}"]`;
  if (!isPlainObject(rawVal)) {
    throw makeError(400, `${label} must be a plain object`);
  }
  assertAllowedKeys(rawVal, ALLOWED_OVERRIDE_KEYS, label);

  const out = {};
  if (rawVal.text !== undefined) out.text = validateSafeText(rawVal.text, `${label}.text`, { allowEmpty: true });
  if (rawVal.latex !== undefined) out.latex = validateSafeLatex(rawVal.latex, `${label}.latex`);
  if (rawVal.fill !== undefined) out.fill = validateOptionalColor(rawVal.fill, `${label}.fill`);
  if (rawVal.stroke !== undefined) out.stroke = validateOptionalColor(rawVal.stroke, `${label}.stroke`);
  if (rawVal.color !== undefined) out.color = validateOptionalColor(rawVal.color, `${label}.color`);
  if (rawVal.strokeWidth !== undefined) out.strokeWidth = validateFiniteNumber(rawVal.strokeWidth, `${label}.strokeWidth`, { min: 0 });
  if (rawVal.opacity !== undefined) out.opacity = validateFiniteNumber(rawVal.opacity, `${label}.opacity`, { min: 0, max: 1 });
  if (rawVal.visible !== undefined) {
    if (typeof rawVal.visible !== 'boolean') throw makeError(400, `${label}.visible must be a boolean`);
    out.visible = rawVal.visible;
  }
  if (rawVal.fontSize !== undefined) out.fontSize = validateFiniteNumber(rawVal.fontSize, `${label}.fontSize`, { exclusiveMin: 0, max: 1000 });
  if (rawVal.scale !== undefined) out.scale = validateFiniteNumber(rawVal.scale, `${label}.scale`, { exclusiveMin: 0 });
  if (rawVal.scaleX !== undefined) out.scaleX = validateFiniteNumber(rawVal.scaleX, `${label}.scaleX`);
  if (rawVal.scaleY !== undefined) out.scaleY = validateFiniteNumber(rawVal.scaleY, `${label}.scaleY`);
  if (rawVal.x !== undefined) out.x = validateFiniteNumber(rawVal.x, `${label}.x`);
  if (rawVal.y !== undefined) out.y = validateFiniteNumber(rawVal.y, `${label}.y`);
  if (rawVal.rotation !== undefined) out.rotation = validateFiniteNumber(rawVal.rotation, `${label}.rotation`);
  if (rawVal.zIndex !== undefined) out.zIndex = validateFiniteNumber(rawVal.zIndex, `${label}.zIndex`);
  validateTimingFields(rawVal, out, label);
  if (rawVal.pose !== undefined) out.pose = validatePose(rawVal.pose, `${label}.pose`);
  if (rawVal.expression !== undefined) {
    const expr = nfc(rawVal.expression).trim();
    if (!VALID_EXPRESSION_SET.has(expr)) {
      throw makeError(400, `Unknown character expression "${expr}" in ${label}`);
    }
    out.expression = expr;
  }
  if (rawVal.characterFps !== undefined) out.characterFps = validateCharacterFps(rawVal.characterFps, `${label}.characterFps`);
  return { id, override: out };
}

function validateSfxCue(raw, index) {
  const label = `sfxCues[${index}]`;
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be a plain object`);
  }
  assertAllowedKeys(raw, ALLOWED_SFX_KEYS, label);
  const id = validateId(raw.id, `${label}.id`);
  if (typeof raw.preset !== 'string') {
    throw makeError(400, `${label}.preset must be a string`);
  }
  const presetKey = nfc(raw.preset).trim();
  const canonicalPreset = resolveFoleyPreset(presetKey);
  if (!canonicalPreset || !FOLEY_PRESET_SET.has(canonicalPreset)) {
    throw makeError(400, `Unknown Foley preset "${presetKey}" in ${label}`);
  }
  const hasTimeSec = raw.timeSec !== undefined && raw.timeSec !== null;
  const hasFrame = raw.frame !== undefined && raw.frame !== null;
  if (!hasTimeSec && !hasFrame) {
    throw makeError(400, `${label} requires either "timeSec" or "frame"`);
  }
  const out = { id, preset: canonicalPreset };
  if (hasTimeSec) {
    out.timeSec = validateFiniteNumber(raw.timeSec, `${label}.timeSec`, { min: 0 });
  }
  if (hasFrame) {
    if (typeof raw.frame !== 'number' || !Number.isInteger(raw.frame) || raw.frame < 0) {
      throw makeError(400, `${label}.frame must be an integer >= 0`);
    }
    out.frame = normZero(raw.frame);
  }
  out.volume = raw.volume !== undefined
    ? validateFiniteNumber(raw.volume, `${label}.volume`, { min: 0, max: 4 })
    : 0.75;
  out.pan = raw.pan !== undefined
    ? validateFiniteNumber(raw.pan, `${label}.pan`, { min: -1, max: 1 })
    : 0;
  if (raw.pitch !== undefined) {
    out.pitch = validateFiniteNumber(raw.pitch, `${label}.pitch`, { exclusiveMin: 0, max: 8 });
  }
  if (raw.targetNodeId !== undefined && raw.targetNodeId !== null) {
    out.targetNodeId = validateId(raw.targetNodeId, `${label}.targetNodeId`);
  }
  return out;
}

export function createEmptyContentSidecar() {
  return {
    version: CONTENT_SIDECAR_VERSION,
    addedNodes: [],
    nodeOverrides: {},
    deletedNodeIds: [],
    sfxCues: [],
  };
}

export function validateContentSidecar(raw, _opts = {}) {
  if (!isPlainObject(raw)) {
    throw makeError(400, 'Content sidecar must be a plain JSON object');
  }
  assertNoForbiddenKeysDeep(raw, 'content sidecar');
  assertAllowedKeys(raw, ALLOWED_TOP_KEYS, 'content sidecar');

  if (raw.version !== undefined && raw.version !== CONTENT_SIDECAR_VERSION) {
    throw makeError(400, `Content sidecar version must be ${CONTENT_SIDECAR_VERSION}, got ${raw.version}`);
  }

  const addedNodes = [];
  const seenNodeIds = new Set();
  if (raw.addedNodes !== undefined) {
    if (!Array.isArray(raw.addedNodes)) {
      throw makeError(400, 'Content sidecar "addedNodes" must be an array');
    }
    if (raw.addedNodes.length > MAX_ADDED_NODES) {
      throw makeError(400, `Content sidecar "addedNodes" exceeds maximum of ${MAX_ADDED_NODES}`);
    }
    for (let i = 0; i < raw.addedNodes.length; i++) {
      const node = validateAddedNode(raw.addedNodes[i], i);
      if (seenNodeIds.has(node.id)) {
        throw makeError(400, `Duplicate addedNodes id "${node.id}"`);
      }
      seenNodeIds.add(node.id);
      addedNodes.push(node);
    }
  }

  const nodeOverrides = {};
  if (raw.nodeOverrides !== undefined) {
    if (!isPlainObject(raw.nodeOverrides)) {
      throw makeError(400, 'Content sidecar "nodeOverrides" must be a plain object');
    }
    const entries = Object.entries(raw.nodeOverrides);
    if (entries.length > MAX_NODE_OVERRIDES) {
      throw makeError(400, `Content sidecar "nodeOverrides" exceeds maximum of ${MAX_NODE_OVERRIDES}`);
    }
    for (const [k, v] of entries) {
      const { id, override } = validateNodeOverride(k, v);
      nodeOverrides[id] = override;
    }
  }

  const deletedNodeIds = [];
  const seenDeleted = new Set();
  if (raw.deletedNodeIds !== undefined) {
    if (!Array.isArray(raw.deletedNodeIds)) {
      throw makeError(400, 'Content sidecar "deletedNodeIds" must be an array');
    }
    if (raw.deletedNodeIds.length > MAX_DELETED_NODE_IDS) {
      throw makeError(400, `Content sidecar "deletedNodeIds" exceeds maximum of ${MAX_DELETED_NODE_IDS}`);
    }
    for (let i = 0; i < raw.deletedNodeIds.length; i++) {
      const id = validateId(raw.deletedNodeIds[i], `deletedNodeIds[${i}]`);
      if (!seenDeleted.has(id)) {
        seenDeleted.add(id);
        deletedNodeIds.push(id);
      }
    }
  }

  const sfxCues = [];
  const seenSfxIds = new Set();
  if (raw.sfxCues !== undefined) {
    if (!Array.isArray(raw.sfxCues)) {
      throw makeError(400, 'Content sidecar "sfxCues" must be an array');
    }
    if (raw.sfxCues.length > MAX_SFX_CUES) {
      throw makeError(400, `Content sidecar "sfxCues" exceeds maximum of ${MAX_SFX_CUES}`);
    }
    for (let i = 0; i < raw.sfxCues.length; i++) {
      const cue = validateSfxCue(raw.sfxCues[i], i);
      if (seenSfxIds.has(cue.id)) {
        throw makeError(400, `Duplicate sfxCues id "${cue.id}"`);
      }
      seenSfxIds.add(cue.id);
      sfxCues.push(cue);
    }
  }

  // Cross-validate merged timing for studio-added nodes that also have nodeOverrides
  for (const spec of addedNodes) {
    if (Object.hasOwn(nodeOverrides, spec.id)) {
      const ov = nodeOverrides[spec.id];
      const mergedEnter = ov.enterAt !== undefined ? ov.enterAt : spec.enterAt;
      const mergedExit = ov.exitAt !== undefined ? ov.exitAt : spec.exitAt;
      if (mergedEnter !== undefined && mergedExit !== undefined && mergedExit < mergedEnter) {
        throw makeError(400, `Merged timing for node "${spec.id}": exitAt (${mergedExit}) must be >= enterAt (${mergedEnter})`);
      }
    }
  }

  return {
    version: CONTENT_SIDECAR_VERSION,
    addedNodes,
    nodeOverrides,
    deletedNodeIds,
    sfxCues,
  };
}

function getNodeIdCandidates(node) {
  const out = [];
  if (!node) return out;
  const id1 = nfc(node.id).trim();
  const id2 = nfc(node.meta?.fremion?.nodeId).trim();
  const id3 = nfc(node.meta?.contentNodeId).trim();
  if (id1) out.push(id1);
  if (id2 && !out.includes(id2)) out.push(id2);
  if (id3 && !out.includes(id3)) out.push(id3);
  return out;
}

function collectStageNodes(stage) {
  const byId = new Map();
  const all = [];
  if (!stage) return { byId, all };
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    all.push(node);
    for (const key of getNodeIdCandidates(node)) {
      if (!byId.has(key)) byId.set(key, []);
      byId.get(key).push(node);
    }
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return { byId, all };
}

function isSignalLike(val) {
  return Boolean(
    val
    && typeof val === 'object'
    && typeof val.peek === 'function'
    && (
      typeof val.subscribe === 'function'
      || 'value' in val
      || typeof val.getValue === 'function'
      || typeof val.compute === 'function'
    ),
  );
}

function hasCustomProceduralUpdater(node) {
  if (!Array.isArray(node?._updaters) || node._updaters.length === 0) return false;
  return node._updaters.some((u) => {
    const uid = typeof u?.id === 'string' ? u.id : '';
    return uid !== SIDECAR_CAMERA3D_UPDATER_ID && uid !== CONTENT_DELETED_UPDATER_ID && uid !== WORKSPACE_HIDDEN_UPDATER_ID;
  });
}

function buildEditableFieldsForNode(node, isStudioAdded) {
  const fields = ['fill', 'stroke', 'strokeWidth', 'color', 'opacity', 'visible', 'enterAt', 'enterDuration', 'exitAt', 'exitDuration', 'ease'];
  if (isStudioAdded) {
    fields.push('x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'zIndex');
  }
  if (typeof node?.text === 'string' || node?.constructor?.name === 'TextNode' || node?.meta?.contentKind === 'text') {
    fields.push('text', 'fontSize');
  }
  if (typeof node?.latex === 'string' || node?.constructor?.name === 'MathExpr' || node?.meta?.contentKind === 'math') {
    fields.push('latex', 'fontSize');
  }
  if (node?.constructor?.name === 'StickCharacterRig' || node?.meta?.contentKind === 'character') {
    fields.push('pose', 'expression', 'characterFps');
  }
  return [...new Set(fields)];
}

/**
 * Classify how safely a scene node can be edited via `.content.json`.
 * Tiers: `'studio-added'` | `'sidecar-editable'` | `'imperative-guarded'`.
 */
export function analyzeNodeEditability(node, contentSidecar = null) {
  if (!node || typeof node !== 'object') {
    return {
      tier: 'imperative-guarded',
      editableFields: [],
      blockedFields: ['*'],
      warningKey: 'content.imperativeWarning',
    };
  }

  const isStudioAdded = node.meta?.studioAdded === true;
  if (isStudioAdded) {
    return {
      tier: 'studio-added',
      editableFields: buildEditableFieldsForNode(node, true),
      blockedFields: [],
      warningKey: null,
    };
  }

  const ctorName = node.constructor?.name || node.type || '';
  const blockedFields = [];

  if (ctorName === 'AlwaysRedraw' || node.isAlwaysRedraw === true || typeof node._builder === 'function') {
    blockedFields.push('text', 'latex', 'fill', 'stroke', 'strokeWidth', 'color', 'pose', 'expression', 'geometry', 'builder');
  } else if (IMPERATIVE_CTOR_NAMES.has(ctorName)) {
    blockedFields.push('text', 'latex', 'fill', 'stroke', 'strokeWidth', 'color', 'geometry');
  }

  if (hasCustomProceduralUpdater(node)) {
    for (const f of ['x', 'y', 'text', 'latex', 'fill', 'stroke', 'geometry']) {
      if (!blockedFields.includes(f)) blockedFields.push(f);
    }
  }

  if (node._valueSignal != null || node.meta?.signalBound === true) {
    for (const f of ['text', 'latex', 'value']) {
      if (!blockedFields.includes(f)) blockedFields.push(f);
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('_')) continue;
    if (isSignalLike(v) && !blockedFields.includes(k)) {
      blockedFields.push(k);
    }
  }

  if (blockedFields.length > 0) {
    return {
      tier: 'imperative-guarded',
      editableFields: ['visible', 'opacity'],
      blockedFields: [...new Set(blockedFields)],
      warningKey: 'content.imperativeWarning',
    };
  }

  return {
    tier: 'sidecar-editable',
    editableFields: buildEditableFieldsForNode(node, false),
    blockedFields: [],
    warningKey: null,
  };
}

function getBackupStore(stage) {
  if (!stage._fmContentBackup) {
    Object.defineProperty(stage, '_fmContentBackup', {
      value: new Map(),
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }
  return stage._fmContentBackup;
}

function backupNodeProps(backupMap, node, propNames) {
  let rec = backupMap.get(node);
  if (!rec) {
    rec = {
      props: new Map(),
      initial: new Map(),
      hadInitialState: Boolean(node._initialState && typeof node._initialState === 'object'),
      hadDeletedUpdater: false,
    };
    backupMap.set(node, rec);
  }
  for (const prop of propNames) {
    if (!rec.props.has(prop)) {
      rec.props.set(prop, node[prop]);
    }
    if (prop === 'pose' && !rec.hasIkBackup) {
      rec.hasIkBackup = true;
      rec.ikTargets = node.ikTargets !== undefined ? structuredClone(node.ikTargets) : undefined;
      rec.ikBendOverrides = node.ikBendOverrides !== undefined ? structuredClone(node.ikBendOverrides) : undefined;
    }
    if (node._initialState && typeof node._initialState === 'object' && !rec.initial.has(prop)) {
      rec.initial.set(prop, {
        existed: Object.hasOwn(node._initialState, prop),
        value: node._initialState[prop],
      });
    }
  }
  return rec;
}

function restoreAndClearPreviousContent(stage, timeline) {
  if (stage?._fmContentBackup instanceof Map) {
    for (const [node, rec] of stage._fmContentBackup.entries()) {
      for (const [prop, val] of rec.props.entries()) {
        try {
          if (prop === 'pose' && typeof node.setPose === 'function' && val) {
            if (rec.hasIkBackup) {
              if (rec.ikTargets !== undefined) node.ikTargets = structuredClone(rec.ikTargets);
              if (rec.ikBendOverrides !== undefined) node.ikBendOverrides = structuredClone(rec.ikBendOverrides);
              node.setPose(val, { preserveIk: true });
            } else {
              node.setPose(val);
            }
          } else {
            node[prop] = val;
          }
        } catch {
          // ignore read-only getter restoration failure
        }
      }
      if (node._initialState && typeof node._initialState === 'object') {
        for (const [prop, entry] of rec.initial.entries()) {
          if (entry.existed) node._initialState[prop] = entry.value;
          else delete node._initialState[prop];
        }
        // If timeline.bake() created _initialState after backup was recorded, restore backed-up props onto it too
        for (const [prop, val] of rec.props.entries()) {
          if (!rec.initial.has(prop)) {
            node._initialState[prop] = val;
          }
        }
      }
      if (typeof node.removeUpdater === 'function') {
        node.removeUpdater(CONTENT_DELETED_UPDATER_ID);
      }
      if ('_domSignature' in node) node._domSignature = '';
      if ('_renderedSignature' in node) node._renderedSignature = '';
      if ('_layoutSignature' in node) node._layoutSignature = '';
      if (typeof node.invalidateBounds === 'function') {
        node.invalidateBounds();
      }
    }
    stage._fmContentBackup.clear();
  }

  const detachedNodes = new Set();
  const detachStudioAdded = (container) => {
    if (!container || !Array.isArray(container.children)) return;
    for (let i = container.children.length - 1; i >= 0; i--) {
      const ch = container.children[i];
      if (ch?.meta?.studioAdded === true) {
        if (ch._domElement?.parentNode) {
          ch._domElement.parentNode.removeChild(ch._domElement);
        }
        container.children.splice(i, 1);
        ch.parent = null;
        detachedNodes.add(ch);
      } else {
        detachStudioAdded(ch);
      }
    }
  };
  detachStudioAdded(stage?.root);
  detachStudioAdded(stage?.hud);

  if (timeline) {
    if (Array.isArray(timeline.tweens)) {
      timeline.tweens = timeline.tweens.filter((tw) => !tw?._fmContentSidecar && !detachedNodes.has(tw?.target));
    }
    if (Array.isArray(timeline.actions)) {
      timeline.actions = timeline.actions.filter((ac) => !ac?._fmContentSidecar && !detachedNodes.has(ac?.target));
    }
    if (Array.isArray(timeline.sfxEvents)) {
      timeline.sfxEvents = timeline.sfxEvents.filter((ev) => !ev?._fmContentSidecar);
    }
    if (timeline._targets instanceof Set) {
      for (const n of detachedNodes) {
        timeline._targets.delete(n);
      }
    }
    timeline._baked = false;
  }
}

function createNodeFromSpec(spec, opts = {}) {
  const renderGate = opts.renderGate ?? opts.stage?._renderGate ?? null;
  const baseOpts = {
    id: spec.id,
    x: spec.x ?? 0,
    y: spec.y ?? 0,
    rotation: spec.rotation ?? 0,
    opacity: spec.opacity ?? 1,
    visible: spec.visible !== false,
    ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
    ...(spec.scaleX !== undefined ? { scaleX: spec.scaleX } : {}),
    ...(spec.scaleY !== undefined ? { scaleY: spec.scaleY } : {}),
    ...(spec.zIndex !== undefined ? { zIndex: spec.zIndex } : {}),
  };

  let node;
  if (spec.kind === 'text') {
    node = new TextNode({
      ...baseOpts,
      text: nfc(spec.text ?? ''),
      fontSize: spec.fontSize ?? 36,
      fontFamily: spec.fontFamily ?? 'sans',
      fontWeight: spec.fontWeight ?? 500,
      color: spec.color ?? spec.fill ?? PALETTE.inkPure,
      align: spec.align ?? 'center',
      ...(spec.maxWidth !== undefined ? { maxWidth: spec.maxWidth } : {}),
      ...(spec.lineHeight !== undefined ? { lineHeight: spec.lineHeight } : {}),
      renderGate,
    });
  } else if (spec.kind === 'math') {
    node = new MathExpr({
      ...baseOpts,
      latex: nfc(spec.latex),
      displayMode: spec.displayMode ?? true,
      fontSize: spec.fontSize ?? 42,
      color: spec.color ?? spec.fill ?? PALETTE.inkPure,
      renderGate,
    });
  } else if (spec.kind === 'rect') {
    const w = spec.width;
    const h = spec.height;
    node = VectorPath.rect(-w * 0.5, -h * 0.5, w, h, {
      ...baseOpts,
      radius: spec.cornerRadius ?? spec.radius ?? 0,
      fill: spec.fill !== undefined ? spec.fill : 'transparent',
      stroke: spec.stroke !== undefined ? spec.stroke : PALETTE.inkPure,
      strokeWidth: spec.strokeWidth ?? 2,
    });
  } else if (spec.kind === 'circle') {
    node = VectorPath.circle(0, 0, spec.radius, {
      ...baseOpts,
      fill: spec.fill !== undefined ? spec.fill : 'transparent',
      stroke: spec.stroke !== undefined ? spec.stroke : PALETTE.inkPure,
      strokeWidth: spec.strokeWidth ?? 2,
    });
  } else if (spec.kind === 'line') {
    node = VectorPath.line(spec.x1, spec.y1, spec.x2, spec.y2, {
      ...baseOpts,
      fill: null,
      stroke: spec.stroke ?? spec.color ?? PALETTE.inkPure,
      strokeWidth: spec.strokeWidth ?? 2,
    });
  } else if (spec.kind === 'arrow') {
    node = new VectorArrow({
      ...baseOpts,
      from: { x: spec.x1, y: spec.y1 },
      to: { x: spec.x2, y: spec.y2 },
      stroke: spec.stroke ?? spec.color ?? PALETTE.accentAmber,
      strokeWidth: spec.strokeWidth ?? 2.5,
      ...(spec.headSize !== undefined ? { headSize: spec.headSize } : {}),
      ...(spec.curvature !== undefined ? { curvature: spec.curvature } : {}),
      ...(spec.doubleHeaded !== undefined ? { doubleHeaded: spec.doubleHeaded } : {}),
      ...(spec.label !== undefined ? { label: nfc(spec.label) } : {}),
    });
  } else if (spec.kind === 'image') {
    node = new ArchivalMedia({
      ...baseOpts,
      src: spec.src,
      strictOffline: true,
      ...(spec.width !== undefined ? { width: spec.width } : {}),
      ...(spec.height !== undefined ? { height: spec.height } : {}),
      ...(spec.grayscale !== undefined ? { grayscale: spec.grayscale > 0, desaturate: spec.grayscale } : {}),
      ...(spec.vignette !== undefined ? { vignette: spec.vignette > 0, vignetteStrength: spec.vignette } : {}),
      renderGate,
    });
  } else if (spec.kind === 'svg') {
    let xml = spec.svgXml ?? null;
    if (!xml && spec.src) {
      const map = opts.svgXmlBySrc;
      if (map instanceof Map && map.has(spec.src)) {
        xml = map.get(spec.src);
      } else if (map && typeof map === 'object' && Object.hasOwn(map, spec.src)) {
        xml = map[spec.src];
      } else if (typeof opts.resolveSvgXml === 'function') {
        xml = opts.resolveSvgXml(spec.src);
      }
    }
    if (xml) {
      const safeXml = sanitizeSvgXml(String(xml), { maxBytes: MAX_SVG_XML_LEN });
      const { scale: _omitSvgScale, ...svgBaseOpts } = baseOpts;
      node = new SvgMobject(safeXml, {
        ...svgBaseOpts,
        ...(spec.fitWidth !== undefined ? { fitWidth: spec.fitWidth } : {}),
        ...(spec.fitHeight !== undefined ? { fitHeight: spec.fitHeight } : {}),
        ...(spec.width !== undefined ? { width: spec.width } : {}),
        ...(spec.height !== undefined ? { height: spec.height } : {}),
        center: spec.center ?? true,
      });
      if (spec.scale !== undefined) {
        node.scaleX = spec.scaleX ?? spec.scale;
        node.scaleY = spec.scaleY ?? spec.scale;
      }
    } else if (spec.src) {
      // Fallback only if SVG XML bytes were not preloaded yet: still strict offline local path
      node = new ArchivalMedia({
        ...baseOpts,
        src: spec.src,
        strictOffline: true,
        ...(spec.width !== undefined ? { width: spec.width } : {}),
        ...(spec.height !== undefined ? { height: spec.height } : {}),
        renderGate,
      });
    } else {
      throw makeError(400, `SVG node "${spec.id}" has neither svgXml nor resolvable src`);
    }
  } else if (spec.kind === 'character') {
    node = new StickCharacterRig({
      ...baseOpts,
      pose: spec.pose ?? 'idle',
      expression: spec.expression ?? 'neutral',
      characterFps: spec.characterFps ?? 60,
      height: spec.height ?? 180,
      stroke: spec.stroke ?? spec.color ?? PALETTE.inkPure,
      strokeWidth: spec.strokeWidth ?? 3.5,
      facing: spec.facing ?? 1,
      showExpression: spec.showExpression ?? true,
      showAccentBand: spec.showAccentBand ?? false,
      ...(spec.accentColor !== undefined ? { accentColor: spec.accentColor } : {}),
    });
  } else {
    throw makeError(400, `Unsupported content node kind "${spec.kind}"`);
  }

  node._explicitId = true;
  node.meta = {
    ...(node.meta && typeof node.meta === 'object' ? node.meta : {}),
    studioAdded: true,
    contentKind: spec.kind,
    contentNodeId: spec.id,
    fremion: {
      ...(node.meta?.fremion && typeof node.meta.fremion === 'object' ? node.meta.fremion : {}),
      nodeId: spec.id,
    },
  };
  return node;
}

function wireNodeTiming(timeline, node, spec, targetOpacity) {
  if (!timeline) return;
  const hasEnter = spec.enterAt !== undefined && spec.enterAt !== null;
  const hasExit = spec.exitAt !== undefined && spec.exitAt !== null;
  if (!hasEnter && !hasExit) return;

  const ease = spec.ease ?? 'power3.out';
  const prevTweenLen = timeline.tweens.length;

  if (hasEnter) {
    const enterDur = spec.enterDuration ?? 0;
    if (spec.enterAt > 0 || enterDur > 0) {
      node.opacity = 0;
      if (node._initialState && typeof node._initialState === 'object') {
        node._initialState.opacity = 0;
      }
      if (enterDur > 0) {
        timeline.to(node, { opacity: clamp(targetOpacity, 0, 1) }, {
          at: spec.enterAt,
          duration: enterDur,
          ease,
          advance: false,
          label: `content:enter:${node.id}`,
        });
      } else {
        timeline.set(node, { opacity: clamp(targetOpacity, 0, 1) }, {
          at: spec.enterAt,
          label: `content:enter:${node.id}`,
        });
      }
    }
  }

  if (hasExit) {
    const exitDur = spec.exitDuration ?? 0;
    if (exitDur > 0) {
      timeline.to(node, { opacity: 0 }, {
        at: spec.exitAt,
        duration: exitDur,
        ease,
        advance: false,
        label: `content:exit:${node.id}`,
      });
    } else {
      timeline.set(node, { opacity: 0 }, {
        at: spec.exitAt,
        label: `content:exit:${node.id}`,
      });
    }
  }

  for (let i = prevTweenLen; i < timeline.tweens.length; i++) {
    timeline.tweens[i]._fmContentSidecar = true;
  }
}

export function isOverrideKeyBlocked(key, blockedSet, node = null) {
  if (!blockedSet || blockedSet.size === 0) return false;
  if (blockedSet.has('*') || blockedSet.has(key)) return true;
  if (key === 'color') {
    const fillBlocked = blockedSet.has('fill');
    const strokeBlocked = blockedSet.has('stroke');
    if (fillBlocked && strokeBlocked) return true;
    if (fillBlocked && node && Object.hasOwn(node, 'fill')) return true;
    if (strokeBlocked && node?.constructor?.name === 'StickCharacterRig') return true;
  } else if (key === 'scale') {
    if (blockedSet.has('scaleX') || blockedSet.has('scaleY')) return true;
  } else if (key === 'characterFps') {
    if (blockedSet.has('fpsStep')) return true;
  }
  return false;
}

function applySingleNodeOverride(node, ov, backupMap, timeline, opts = {}) {
  const { skipTiming = false, skipOpacity = false, blockedSet = null } = opts;
  const isBlocked = (k) => isOverrideKeyBlocked(k, blockedSet, node);
  if (isBlocked('*')) return;

  const effectiveOv = {};
  for (const [k, v] of Object.entries(ov)) {
    if (isBlocked(k)) continue;
    effectiveOv[k] = v;
  }
  if (Object.keys(effectiveOv).length === 0) return;

  const propKeys = [];
  for (const k of Object.keys(effectiveOv)) {
    if (k === 'enterAt' || k === 'enterDuration' || k === 'exitAt' || k === 'exitDuration' || k === 'ease') continue;
    if (skipOpacity && k === 'opacity') continue;
    propKeys.push(k);
    if (k === 'scale') {
      if (!isBlocked('scaleX')) propKeys.push('scaleX');
      if (!isBlocked('scaleY')) propKeys.push('scaleY');
    } else if (k === 'color') {
      if (!isBlocked('fill')) propKeys.push('fill');
      if (!isBlocked('stroke')) propKeys.push('stroke');
    } else if (k === 'characterFps') {
      if (!isBlocked('fpsStep')) propKeys.push('fpsStep');
    }
  }
  const baseBackup = [];
  if (!skipOpacity && !isBlocked('opacity')) baseBackup.push('opacity');
  if (!isBlocked('visible')) baseBackup.push('visible');
  backupNodeProps(backupMap, node, [...new Set([...propKeys, ...baseBackup])]);

  const setProp = (prop, val) => {
    node[prop] = val;
    if (node._initialState && typeof node._initialState === 'object') {
      node._initialState[prop] = val;
    }
  };

  if (effectiveOv.text !== undefined && typeof node.text === 'string') {
    setProp('text', nfc(effectiveOv.text));
    if ('_layoutSignature' in node) node._layoutSignature = '';
  }
  if (effectiveOv.latex !== undefined && typeof node.latex === 'string') {
    setProp('latex', nfc(effectiveOv.latex));
    if ('_domSignature' in node) node._domSignature = '';
    if ('_renderedSignature' in node) node._renderedSignature = '';
  }
  if (effectiveOv.fill !== undefined) setProp('fill', effectiveOv.fill);
  if (effectiveOv.stroke !== undefined) setProp('stroke', effectiveOv.stroke);
  if (effectiveOv.color !== undefined) {
    setProp('color', effectiveOv.color);
    if (Object.hasOwn(node, 'fill') && effectiveOv.fill === undefined && !isBlocked('fill')) {
      setProp('fill', effectiveOv.color);
    }
    if (Object.hasOwn(node, 'stroke') && effectiveOv.stroke === undefined && !isBlocked('stroke') && node.constructor?.name === 'StickCharacterRig') {
      setProp('stroke', effectiveOv.color);
    }
  }
  if (effectiveOv.strokeWidth !== undefined) setProp('strokeWidth', effectiveOv.strokeWidth);
  if (effectiveOv.fontSize !== undefined) {
    setProp('fontSize', effectiveOv.fontSize);
    if ('_domSignature' in node) node._domSignature = '';
    if ('_renderedSignature' in node) node._renderedSignature = '';
    if ('_layoutSignature' in node) node._layoutSignature = '';
  }
  if (effectiveOv.x !== undefined) setProp('x', effectiveOv.x);
  if (effectiveOv.y !== undefined) setProp('y', effectiveOv.y);
  if (effectiveOv.rotation !== undefined) setProp('rotation', effectiveOv.rotation);
  if (effectiveOv.scale !== undefined) {
    setProp('scaleX', effectiveOv.scale);
    setProp('scaleY', effectiveOv.scale);
  }
  if (effectiveOv.scaleX !== undefined) setProp('scaleX', effectiveOv.scaleX);
  if (effectiveOv.scaleY !== undefined) setProp('scaleY', effectiveOv.scaleY);
  if (effectiveOv.zIndex !== undefined) setProp('zIndex', effectiveOv.zIndex);
  if (effectiveOv.opacity !== undefined && !skipOpacity) setProp('opacity', effectiveOv.opacity);
  if (effectiveOv.visible !== undefined) setProp('visible', effectiveOv.visible);
  if (effectiveOv.pose !== undefined && typeof node.setPose === 'function') {
    node.setPose(effectiveOv.pose);
    if (node._initialState && typeof node._initialState === 'object') {
      node._initialState.pose = node.pose;
    }
  }
  if (effectiveOv.expression !== undefined) {
    setProp('expression', effectiveOv.expression);
    if (Object.hasOwn(node, 'showExpression')) setProp('showExpression', true);
  }
  if (effectiveOv.characterFps !== undefined) {
    setProp('characterFps', effectiveOv.characterFps);
    setProp('fpsStep', effectiveOv.characterFps);
  }

  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }

  if (!skipTiming) {
    const targetOpacity = effectiveOv.opacity !== undefined
      ? effectiveOv.opacity
      : (Number.isFinite(node.opacity) ? node.opacity : 1);
    wireNodeTiming(timeline, node, effectiveOv, targetOpacity);
  }
}

/**
 * Idempotently & seek-safely apply a `.content.json` sidecar to `stage` and `timeline`.
 * Re-applying or applying `null`/empty cleanly restores prior state with zero duplicate nodes or tweens.
 */
export function applyContentSidecar(stage, timeline, sidecar, opts = {}) {
  if (!stage) {
    return { sidecar: createEmptyContentSidecar(), createdNodes: [], overriddenIds: [], deletedIds: [], sfxCount: 0 };
  }
  const validated = sidecar == null
    ? createEmptyContentSidecar()
    : validateContentSidecar(sidecar, opts);

  restoreAndClearPreviousContent(stage, timeline);
  const backupMap = getBackupStore(stage);

  // 1. Mount studio-added nodes (merge any nodeOverrides timing/opacity BEFORE wiring timing once)
  const createdNodes = [];
  const studioAddedDelayedEnter = new Map();
  for (const spec of validated.addedNodes) {
    const node = createNodeFromSpec(spec, { ...opts, stage });
    if (spec.layer === 'hud' && typeof stage.addHud === 'function') {
      stage.addHud(node);
    } else if (typeof stage.add === 'function') {
      stage.add(node);
    } else if (stage.root?.children) {
      stage.root.children.push(node);
      node.parent = stage.root;
    }
    if (timeline && typeof timeline.registerTarget === 'function') {
      timeline.registerTarget(node);
    }
    const ov = Object.hasOwn(validated.nodeOverrides, spec.id) ? validated.nodeOverrides[spec.id] : null;
    const mergedTiming = ov
      ? {
          enterAt: ov.enterAt !== undefined ? ov.enterAt : spec.enterAt,
          enterDuration: ov.enterDuration !== undefined ? ov.enterDuration : spec.enterDuration,
          exitAt: ov.exitAt !== undefined ? ov.exitAt : spec.exitAt,
          exitDuration: ov.exitDuration !== undefined ? ov.exitDuration : spec.exitDuration,
          ease: ov.ease !== undefined ? ov.ease : spec.ease,
        }
      : spec;
    const targetOpacity = ov?.opacity !== undefined ? ov.opacity : (spec.opacity ?? 1);
    const hasEnter = mergedTiming.enterAt !== undefined && mergedTiming.enterAt !== null;
    const enterDur = mergedTiming.enterDuration ?? 0;
    const hasDelayedEnter = hasEnter && (mergedTiming.enterAt > 0 || enterDur > 0);
    wireNodeTiming(timeline, node, mergedTiming, targetOpacity);
    studioAddedDelayedEnter.set(node, hasDelayedEnter);
    createdNodes.push(node);
  }

  // 2. Apply nodeOverrides (works on both original scene nodes & studio-added nodes)
  const { byId } = collectStageNodes(stage);
  const overriddenIds = [];
  for (const [nodeId, ov] of Object.entries(validated.nodeOverrides)) {
    const targets = byId.get(nodeId) ?? [];
    if (targets.length === 0) continue;
    for (const node of targets) {
      const isStudioAdded = studioAddedDelayedEnter.has(node);
      const editability = isStudioAdded ? null : analyzeNodeEditability(node, validated);
      const blockedSet = editability?.tier === 'imperative-guarded'
        ? new Set(editability.blockedFields || [])
        : null;
      applySingleNodeOverride(node, ov, backupMap, timeline, {
        skipTiming: isStudioAdded,
        skipOpacity: isStudioAdded && studioAddedDelayedEnter.get(node) === true,
        blockedSet,
      });
    }
    overriddenIds.push(nodeId);
  }

  // 3. Apply non-destructive deletedNodeIds (hides without deleting hand-written references)
  const deletedIds = [];
  for (const delId of validated.deletedNodeIds) {
    const targets = byId.get(delId) ?? [];
    if (targets.length === 0) continue;
    for (const node of targets) {
      backupNodeProps(backupMap, node, ['visible', 'opacity']);
      node.visible = false;
      node.opacity = 0;
      if (node._initialState && typeof node._initialState === 'object') {
        node._initialState.visible = false;
        node._initialState.opacity = 0;
      }
      if (typeof node.addUpdater === 'function') {
        node.addUpdater((n) => {
          n.visible = false;
          n.opacity = 0;
        }, { priority: 1e9, id: CONTENT_DELETED_UPDATER_ID });
      }
      if (node._domElement?.style) {
        node._domElement.style.display = 'none';
      }
      if (typeof node.invalidateBounds === 'function') {
        node.invalidateBounds();
      }
    }
    deletedIds.push(delId);
  }

  // 4. Wire deterministic Foley SFX cues
  let sfxCount = 0;
  if (timeline && typeof timeline.sfx === 'function') {
    const fps = Number.isFinite(timeline.fps) && timeline.fps > 0 ? timeline.fps : 60;
    const baseSeed = timeline.seed ?? 1337;
    for (const cue of validated.sfxCues) {
      const timeSec = cue.timeSec !== undefined ? cue.timeSec : cue.frame / fps;
      const targetNode = cue.targetNodeId ? (byId.get(cue.targetNodeId)?.[0] ?? null) : null;
      const seed = deriveSeed(baseSeed, `content_sfx_${cue.id}`);
      const prevLen = timeline.sfxEvents.length;
      timeline.sfx(
        {
          id: cue.id,
          preset: cue.preset,
          volume: cue.volume,
          pan: cue.pan,
          ...(cue.pitch !== undefined ? { pitch: cue.pitch } : {}),
          seed,
          label: `content:${cue.id}`,
        },
        Math.max(0, timeSec),
        {
          autoPan: false,
          ...(targetNode ? { target: targetNode } : {}),
        },
      );
      for (let i = prevLen; i < timeline.sfxEvents.length; i++) {
        timeline.sfxEvents[i]._fmContentSidecar = true;
      }
      sfxCount += 1;
    }
  }

  if (timeline && opts.bake !== false && typeof timeline.bake === 'function') {
    timeline.bake();
  }

  return {
    sidecar: validated,
    createdNodes,
    overriddenIds,
    deletedIds,
    sfxCount,
  };
}

export default {
  CONTENT_SIDECAR_VERSION,
  CONTENT_NODE_KINDS,
  createEmptyContentSidecar,
  validateSafeLocalMediaSrc,
  validateContentSidecar,
  analyzeNodeEditability,
  applyContentSidecar,
};
