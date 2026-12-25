/**
 * Fremion Studio — Wave 12 Design System & Token Evaluator (`W12-M5`, `ADR-059`)
 *
 * 100% browser-safe pure ESM (ZERO `node:*` imports).
 * Shared identically by Browser Studio AND Headless Chrome/FFmpeg renderer
 * for deterministic pixel parity.
 */

import { assertSafeFontFamily, isBannedFontFamily } from '../../content-sidecar.js';

export const DESIGN_SYSTEM_SCHEMA = 'fremion.design-system/v1';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const TOKEN_REF_RE = /^\$(?:palette\.)?([a-zA-Z][a-zA-Z0-9_]{0,63})$/;
const ALLOWED_ALIGN = new Set(['left', 'center', 'right']);
const ALLOWED_BIND_KINDS = new Set(['text', 'shape']);
const ALLOWED_FONT_WEIGHTS = new Set(['300', '400', '500', '600', '700', '800', 'normal', 'bold', 300, 400, 500, 600, 700, 800]);
const MAX_INHERIT_DEPTH = 12;

export const ALLOWED_TOP_KEYS = Object.freeze([
  'schema',
  'seq',
  'name',
  'activeThemeId',
  'palette',
  'themes',
  'textStyles',
  'shapeStyles',
  'styleBindings',
  'spacing',
  'radii',
]);

export const REQUIRED_PALETTE_KEYS = Object.freeze([
  'bg',
  'surface',
  'border',
  'inkPrimary',
  'inkSecondary',
  'inkMuted',
  'accentPrimary',
  'accentSecondary',
  'semanticSuccess',
  'semanticWarning',
  'semanticDanger',
]);

export const BUILTIN_THEMES = Object.freeze([
  Object.freeze({
    id: 'obsidian-editorial',
    name: 'Obsidian Editorial',
    builtIn: true,
    palette: Object.freeze({
      bg: '#060608',
      surface: '#18181F',
      border: '#27272A',
      inkPrimary: '#F5F5F7',
      inkSecondary: '#A1A1AA',
      inkMuted: '#8F8F98',
      accentPrimary: '#EAB308',
      accentSecondary: '#60A5FA',
      semanticSuccess: '#14B8A6',
      semanticWarning: '#EAB308',
      semanticDanger: '#F87171',
    }),
  }),
  Object.freeze({
    id: 'obsidian-cobalt',
    name: 'Obsidian Cobalt',
    builtIn: true,
    palette: Object.freeze({
      bg: '#060608',
      surface: '#131622',
      border: '#262B3D',
      inkPrimary: '#F5F5F7',
      inkSecondary: '#A1A1AA',
      inkMuted: '#8F8F98',
      accentPrimary: '#60A5FA',
      accentSecondary: '#94A3B8',
      semanticSuccess: '#14B8A6',
      semanticWarning: '#EAB308',
      semanticDanger: '#F87171',
    }),
  }),
  Object.freeze({
    id: 'obsidian-emerald',
    name: 'Obsidian Emerald',
    builtIn: true,
    palette: Object.freeze({
      bg: '#060608',
      surface: '#0F1816',
      border: '#22332F',
      inkPrimary: '#F5F5F7',
      inkSecondary: '#A1A1AA',
      inkMuted: '#8F8F98',
      accentPrimary: '#14B8A6',
      accentSecondary: '#EAB308',
      semanticSuccess: '#14B8A6',
      semanticWarning: '#EAB308',
      semanticDanger: '#F87171',
    }),
  }),
]);

export const DEFAULT_TEXT_STYLES = Object.freeze({
  display: Object.freeze({
    id: 'display',
    name: 'Display',
    extends: null,
    fontFamily: 'Newsreader',
    fontSize: 64,
    fontWeight: 600,
    letterSpacing: -0.5,
    lineHeight: 1.1,
    align: 'center',
    colorToken: '$inkPrimary',
  }),
  title: Object.freeze({
    id: 'title',
    name: 'Title',
    extends: null,
    fontFamily: 'Be Vietnam Pro',
    fontSize: 48,
    fontWeight: 700,
    letterSpacing: -0.3,
    lineHeight: 1.18,
    align: 'left',
    colorToken: '$inkPrimary',
  }),
  subtitle: Object.freeze({
    id: 'subtitle',
    name: 'Subtitle',
    extends: 'title',
    fontSize: 32,
    fontWeight: 500,
    letterSpacing: 0,
    lineHeight: 1.25,
    colorToken: '$inkSecondary',
  }),
  body: Object.freeze({
    id: 'body',
    name: 'Body',
    extends: null,
    fontFamily: 'Be Vietnam Pro',
    fontSize: 26,
    fontWeight: 400,
    letterSpacing: 0,
    lineHeight: 1.45,
    align: 'left',
    colorToken: '$inkPrimary',
  }),
  label: Object.freeze({
    id: 'label',
    name: 'Label',
    extends: 'body',
    fontSize: 20,
    fontWeight: 600,
    letterSpacing: 0.8,
    lineHeight: 1.2,
    colorToken: '$inkSecondary',
  }),
  caption: Object.freeze({
    id: 'caption',
    name: 'Caption',
    extends: 'body',
    fontSize: 18,
    fontWeight: 400,
    letterSpacing: 0.2,
    lineHeight: 1.35,
    colorToken: '$inkMuted',
  }),
  metric: Object.freeze({
    id: 'metric',
    name: 'Metric',
    extends: null,
    fontFamily: 'JetBrains Mono',
    fontSize: 56,
    fontWeight: 700,
    letterSpacing: -1,
    lineHeight: 1.05,
    align: 'center',
    colorToken: '$accentPrimary',
  }),
  mono: Object.freeze({
    id: 'mono',
    name: 'Mono',
    extends: null,
    fontFamily: 'JetBrains Mono',
    fontSize: 22,
    fontWeight: 500,
    letterSpacing: 0,
    lineHeight: 1.4,
    align: 'left',
    colorToken: '$inkPrimary',
  }),
});

export const DEFAULT_SHAPE_STYLES = Object.freeze({
  card: Object.freeze({
    id: 'card',
    name: 'Editorial Card',
    extends: null,
    fillToken: '$surface',
    strokeToken: '$border',
    strokeWidth: 1.5,
    opacity: 1,
    borderRadius: 0,
    shadow: false,
  }),
  highlightBox: Object.freeze({
    id: 'highlightBox',
    name: 'Highlight Box',
    extends: 'card',
    fillToken: '$surface',
    strokeToken: '$accentPrimary',
    strokeWidth: 2,
    opacity: 0.96,
    borderRadius: 0,
    shadow: false,
  }),
  pillBadge: Object.freeze({
    id: 'pillBadge',
    name: 'Pill Badge',
    extends: 'card',
    fillToken: '$surface',
    strokeToken: '$accentSecondary',
    strokeWidth: 1.5,
    opacity: 1,
    borderRadius: 999,
    shadow: false,
  }),
  callout: Object.freeze({
    id: 'callout',
    name: 'Callout Frame',
    extends: 'card',
    fillToken: '$bg',
    strokeToken: '$accentPrimary',
    strokeWidth: 2.5,
    opacity: 1,
    borderRadius: 0,
    shadow: false,
  }),
  accentStroke: Object.freeze({
    id: 'accentStroke',
    name: 'Accent Stroke',
    extends: null,
    fillToken: null,
    strokeToken: '$accentPrimary',
    strokeWidth: 3,
    opacity: 1,
    borderRadius: 0,
    shadow: false,
  }),
  divider: Object.freeze({
    id: 'divider',
    name: 'Hairline Divider',
    extends: null,
    fillToken: null,
    strokeToken: '$border',
    strokeWidth: 1,
    opacity: 0.9,
    borderRadius: 0,
    shadow: false,
  }),
});

function nfc(v) {
  return v === undefined || v === null ? '' : String(v).normalize('NFC');
}

function makeError(statusCode, message) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeKeys(obj, label) {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
  }
}

function assertSafeKeysDeep(val, label, depth = 0) {
  if (depth > MAX_INHERIT_DEPTH) {
    throw makeError(400, `Maximum nesting depth exceeded in ${label}`);
  }
  if (!val || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      assertSafeKeysDeep(val[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden key "${key}" in ${label}`);
    }
    assertSafeKeysDeep(val[key], `${label}.${key}`, depth + 1);
  }
}

export function cloneValue(val) {
  if (Array.isArray(val)) return val.map(cloneValue);
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = cloneValue(v);
    }
    return out;
  }
  return val;
}

export function normalizeHexColor(raw, label = 'color') {
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a hex color string`);
  }
  const s = nfc(raw).trim();
  if (!HEX_COLOR_RE.test(s)) {
    throw makeError(400, `Invalid hex color "${s}" in ${label}`);
  }
  if (s.length === 4) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  }
  if (s.length === 5) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}${s[4]}${s[4]}`.toUpperCase();
  }
  return s.toUpperCase();
}

export function parseHexColor(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!HEX_COLOR_RE.test(s)) return null;
  let hex = s.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = hex.split('').map((c) => c + c).join('');
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

function channelToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function computeRelativeLuminance(raw) {
  const rgb = parseHexColor(raw);
  if (!rgb) return null;
  return 0.2126 * channelToLinear(rgb.r) + 0.7152 * channelToLinear(rgb.g) + 0.0722 * channelToLinear(rgb.b);
}

export function computeContrastRatio(fg, bg) {
  const l1 = computeRelativeLuminance(fg);
  const l2 = computeRelativeLuminance(bg);
  if (l1 === null || l2 === null) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export function wcagBadge(ratio) {
  if (!Number.isFinite(ratio)) return 'N/A';
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA-Large';
  return 'FAIL';
}

export function isChromaticColor(raw) {
  const rgb = parseHexColor(raw);
  if (!rgb || rgb.a <= 0.05) return false;
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);
  return (max - min) >= 24;
}

export function colorHueBucket(raw) {
  const rgb = parseHexColor(raw);
  if (!rgb || !isChromaticColor(raw)) return null;
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = Math.round(h * 60);
  if (h < 0) h += 360;
  // Quantize into 24-deg editorial hue buckets so near-identical amber/blue variants group cleanly
  return Math.floor(h / 24) * 24;
}

export function createDefaultDesignSystem(seq = 0) {
  const defaultTheme = BUILTIN_THEMES[0];
  return {
    schema: DESIGN_SYSTEM_SCHEMA,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
    name: 'Obsidian Editorial',
    activeThemeId: defaultTheme.id,
    palette: cloneValue(defaultTheme.palette),
    themes: BUILTIN_THEMES.map((t) => cloneValue(t)),
    textStyles: cloneValue(DEFAULT_TEXT_STYLES),
    shapeStyles: cloneValue(DEFAULT_SHAPE_STYLES),
    styleBindings: {},
    spacing: { xs: 8, sm: 16, md: 24, lg: 40, xl: 64 },
    radii: { none: 0, sm: 4, md: 8, pill: 999 },
  };
}

function validatePalette(rawPalette, label = 'palette') {
  if (!isPlainObject(rawPalette)) {
    throw makeError(400, `${label} must be an object`);
  }
  assertSafeKeys(rawPalette, label);
  const out = {};
  for (const key of REQUIRED_PALETTE_KEYS) {
    const val = Object.hasOwn(rawPalette, key) ? rawPalette[key] : BUILTIN_THEMES[0].palette[key];
    out[key] = normalizeHexColor(val, `${label}.${key}`);
  }
  for (const [k, v] of Object.entries(rawPalette)) {
    if (!Object.hasOwn(out, k)) {
      if (!SAFE_ID_RE.test(k)) {
        throw makeError(400, `Invalid palette token key "${k}"`);
      }
      out[k] = normalizeHexColor(v, `${label}.${k}`);
    }
  }
  return out;
}

function validateColorOrToken(raw, label, { allowNull = false } = {}) {
  if (raw === null && allowNull) return null;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw makeError(400, `${label} must be a token reference or hex color`);
  }
  const s = nfc(raw).trim();
  if (allowNull && (s === '' || s === 'none' || s === 'transparent')) return null;
  if (TOKEN_REF_RE.test(s)) return s;
  if (HEX_COLOR_RE.test(s)) return normalizeHexColor(s, label);
  throw makeError(400, `Invalid color/token "${s}" in ${label}`);
}

function validateTextStyleEntry(id, raw, label) {
  if (!SAFE_ID_RE.test(id)) {
    throw makeError(400, `Invalid text style id "${id}"`);
  }
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be an object`);
  }
  assertSafeKeys(raw, label);
  const out = {
    id,
    name: nfc(raw.name || id).trim().slice(0, 80) || id,
    extends: raw.extends === null || raw.extends === undefined || raw.extends === '' ? null : String(raw.extends).trim(),
  };
  if (out.extends !== null && !SAFE_ID_RE.test(out.extends)) {
    throw makeError(400, `Invalid extends target "${out.extends}" in ${label}`);
  }
  if (raw.fontFamily !== undefined) {
    if (isBannedFontFamily(raw.fontFamily)) {
      throw makeError(400, `${label}.fontFamily rejected: banned font missing Vietnamese diacritics`);
    }
    out.fontFamily = assertSafeFontFamily(raw.fontFamily, `${label}.fontFamily`);
  }
  if (raw.fontSize !== undefined) {
    const fs = Number(raw.fontSize);
    if (!Number.isFinite(fs) || fs < 8 || fs > 320) {
      throw makeError(400, `${label}.fontSize must be between 8 and 320`);
    }
    out.fontSize = Math.round(fs * 100) / 100;
  }
  if (raw.fontWeight !== undefined) {
    if (!ALLOWED_FONT_WEIGHTS.has(raw.fontWeight)) {
      throw makeError(400, `${label}.fontWeight "${raw.fontWeight}" is invalid`);
    }
    out.fontWeight = raw.fontWeight;
  }
  if (raw.letterSpacing !== undefined) {
    const ls = Number(raw.letterSpacing);
    if (!Number.isFinite(ls) || ls < -10 || ls > 40) {
      throw makeError(400, `${label}.letterSpacing must be between -10 and 40`);
    }
    out.letterSpacing = Math.round(ls * 100) / 100;
  }
  if (raw.lineHeight !== undefined) {
    const lh = Number(raw.lineHeight);
    if (!Number.isFinite(lh) || lh < 0.7 || lh > 4) {
      throw makeError(400, `${label}.lineHeight must be between 0.7 and 4`);
    }
    out.lineHeight = Math.round(lh * 1000) / 1000;
  }
  if (raw.align !== undefined) {
    if (!ALLOWED_ALIGN.has(raw.align)) {
      throw makeError(400, `${label}.align must be left, center, or right`);
    }
    out.align = raw.align;
  }
  if (raw.colorToken !== undefined) {
    out.colorToken = validateColorOrToken(raw.colorToken, `${label}.colorToken`);
  }
  return out;
}

function validateShapeStyleEntry(id, raw, label) {
  if (!SAFE_ID_RE.test(id)) {
    throw makeError(400, `Invalid shape style id "${id}"`);
  }
  if (!isPlainObject(raw)) {
    throw makeError(400, `${label} must be an object`);
  }
  assertSafeKeys(raw, label);
  const out = {
    id,
    name: nfc(raw.name || id).trim().slice(0, 80) || id,
    extends: raw.extends === null || raw.extends === undefined || raw.extends === '' ? null : String(raw.extends).trim(),
  };
  if (out.extends !== null && !SAFE_ID_RE.test(out.extends)) {
    throw makeError(400, `Invalid extends target "${out.extends}" in ${label}`);
  }
  if (Object.hasOwn(raw, 'fillToken')) {
    out.fillToken = validateColorOrToken(raw.fillToken, `${label}.fillToken`, { allowNull: true });
  }
  if (Object.hasOwn(raw, 'strokeToken')) {
    out.strokeToken = validateColorOrToken(raw.strokeToken, `${label}.strokeToken`, { allowNull: true });
  }
  if (raw.strokeWidth !== undefined) {
    const sw = Number(raw.strokeWidth);
    if (!Number.isFinite(sw) || sw < 0 || sw > 64) {
      throw makeError(400, `${label}.strokeWidth must be between 0 and 64`);
    }
    out.strokeWidth = Math.round(sw * 100) / 100;
  }
  if (raw.opacity !== undefined) {
    const op = Number(raw.opacity);
    if (!Number.isFinite(op) || op < 0 || op > 1) {
      throw makeError(400, `${label}.opacity must be between 0 and 1`);
    }
    out.opacity = Math.round(op * 1000) / 1000;
  }
  if (raw.borderRadius !== undefined) {
    const br = Number(raw.borderRadius);
    if (!Number.isFinite(br) || br < 0 || br > 1000) {
      throw makeError(400, `${label}.borderRadius must be between 0 and 1000`);
    }
    out.borderRadius = Math.round(br * 100) / 100;
  }
  if (raw.shadow !== undefined) {
    out.shadow = Boolean(raw.shadow);
  }
  return out;
}

function assertNoInheritanceCycles(styleMap, label) {
  for (const styleId of Object.keys(styleMap)) {
    const visited = new Set();
    let cur = styleId;
    let depth = 0;
    while (cur) {
      if (visited.has(cur)) {
        throw makeError(400, `Circular style inheritance detected in ${label}: "${cur}"`);
      }
      if (depth > MAX_INHERIT_DEPTH) {
        throw makeError(400, `Style inheritance depth exceeded in ${label} at "${cur}"`);
      }
      visited.add(cur);
      const entry = styleMap[cur];
      if (!entry) break;
      const parentId = entry.extends;
      if (parentId && !Object.hasOwn(styleMap, parentId)) {
        throw makeError(400, `Style "${cur}" in ${label} extends unknown parent "${parentId}"`);
      }
      cur = parentId || null;
      depth += 1;
    }
  }
}

export function validateDesignSystemDoc(raw) {
  if (!isPlainObject(raw)) {
    throw makeError(400, 'Design system document must be a JSON object');
  }
  assertSafeKeys(raw, 'design system');
  const allowedSet = new Set(ALLOWED_TOP_KEYS);
  for (const key of Object.keys(raw)) {
    if (!allowedSet.has(key)) {
      throw makeError(400, `Unknown top-level key "${key}" in design system`);
    }
  }
  if (raw.schema !== undefined && raw.schema !== DESIGN_SYSTEM_SCHEMA) {
    throw makeError(400, `Unsupported design system schema "${raw.schema}"; expected "${DESIGN_SYSTEM_SCHEMA}"`);
  }
  const seq = raw.seq === undefined ? 0 : raw.seq;
  if (!Number.isInteger(seq) || seq < 0) {
    throw makeError(400, 'design system seq must be a non-negative integer');
  }

  const name = nfc(raw.name || 'Obsidian Editorial').trim().slice(0, 80) || 'Obsidian Editorial';
  const palette = validatePalette(raw.palette ?? BUILTIN_THEMES[0].palette, 'palette');

  const themes = [];
  const seenThemeIds = new Set();
  const rawThemes = Array.isArray(raw.themes) ? raw.themes : BUILTIN_THEMES;
  for (const th of rawThemes) {
    if (!isPlainObject(th)) {
      throw makeError(400, 'Each theme entry must be an object');
    }
    assertSafeKeys(th, 'theme');
    const tid = String(th.id || '').trim();
    if (!SAFE_ID_RE.test(tid)) {
      throw makeError(400, `Invalid theme id "${tid}"`);
    }
    if (seenThemeIds.has(tid)) {
      throw makeError(400, `Duplicate theme id "${tid}"`);
    }
    seenThemeIds.add(tid);
    themes.push({
      id: tid,
      name: nfc(th.name || tid).trim().slice(0, 80) || tid,
      builtIn: Boolean(th.builtIn),
      palette: validatePalette(th.palette ?? palette, `themes.${tid}.palette`),
    });
  }
  if (themes.length === 0) {
    themes.push(cloneValue(BUILTIN_THEMES[0]));
    seenThemeIds.add(BUILTIN_THEMES[0].id);
  }

  const activeThemeId = raw.activeThemeId && seenThemeIds.has(String(raw.activeThemeId))
    ? String(raw.activeThemeId)
    : themes[0].id;

  const textStyles = {};
  const rawTextStyles = raw.textStyles === undefined ? DEFAULT_TEXT_STYLES : raw.textStyles;
  if (!isPlainObject(rawTextStyles)) {
    throw makeError(400, 'textStyles must be an object');
  }
  assertSafeKeys(rawTextStyles, 'textStyles');
  for (const [id, entry] of Object.entries(rawTextStyles)) {
    textStyles[id] = validateTextStyleEntry(id, entry, `textStyles.${id}`);
  }
  assertNoInheritanceCycles(textStyles, 'textStyles');

  const shapeStyles = {};
  const rawShapeStyles = raw.shapeStyles === undefined ? DEFAULT_SHAPE_STYLES : raw.shapeStyles;
  if (!isPlainObject(rawShapeStyles)) {
    throw makeError(400, 'shapeStyles must be an object');
  }
  assertSafeKeys(rawShapeStyles, 'shapeStyles');
  for (const [id, entry] of Object.entries(rawShapeStyles)) {
    shapeStyles[id] = validateShapeStyleEntry(id, entry, `shapeStyles.${id}`);
  }
  assertNoInheritanceCycles(shapeStyles, 'shapeStyles');

  const styleBindings = {};
  if (raw.styleBindings !== undefined) {
    if (!isPlainObject(raw.styleBindings)) {
      throw makeError(400, 'styleBindings must be an object');
    }
    assertSafeKeys(raw.styleBindings, 'styleBindings');
    for (const [nodeId, binding] of Object.entries(raw.styleBindings)) {
      const cleanNodeId = nfc(nodeId).trim();
      if (!cleanNodeId || cleanNodeId.length > 160 || FORBIDDEN_KEYS.has(cleanNodeId)) {
        throw makeError(400, `Invalid nodeId "${nodeId}" in styleBindings`);
      }
      if (!isPlainObject(binding)) {
        throw makeError(400, `styleBindings.${cleanNodeId} must be an object`);
      }
      assertSafeKeys(binding, `styleBindings.${cleanNodeId}`);
      const kind = ALLOWED_BIND_KINDS.has(binding.kind) ? binding.kind : 'text';
      const styleId = String(binding.styleId || '').trim();
      if (!SAFE_ID_RE.test(styleId)) {
        throw makeError(400, `Invalid styleId "${styleId}" in styleBindings.${cleanNodeId}`);
      }
      const targetStyleMap = kind === 'shape' ? shapeStyles : textStyles;
      if (!Object.hasOwn(targetStyleMap, styleId)) {
        throw makeError(400, `Dangling styleId "${styleId}" in styleBindings.${cleanNodeId} (${kind}Styles)`);
      }
      const localOverrides = {};
      if (isPlainObject(binding.localOverrides)) {
        assertSafeKeysDeep(binding.localOverrides, `styleBindings.${cleanNodeId}.localOverrides`);
        for (const [ok, ov] of Object.entries(binding.localOverrides)) {
          if (ok === 'fontFamily') {
            if (isBannedFontFamily(ov)) {
              throw makeError(400, `styleBindings.${cleanNodeId}.localOverrides.fontFamily rejected`);
            }
            localOverrides.fontFamily = assertSafeFontFamily(ov, `styleBindings.${cleanNodeId}.localOverrides.fontFamily`);
          } else if (ok === 'colorToken' || ok === 'color') {
            localOverrides[ok] = validateColorOrToken(ov, `styleBindings.${cleanNodeId}.localOverrides.${ok}`, { allowNull: false });
          } else if (ok === 'fillToken' || ok === 'fill' || ok === 'strokeToken' || ok === 'stroke') {
            localOverrides[ok] = validateColorOrToken(ov, `styleBindings.${cleanNodeId}.localOverrides.${ok}`, { allowNull: true });
          } else if (ok === 'fontSize') {
            const fsVal = Number(ov);
            if (!Number.isFinite(fsVal) || fsVal < 8 || fsVal > 320) {
              throw makeError(400, `styleBindings.${cleanNodeId}.localOverrides.fontSize must be between 8 and 320`);
            }
            localOverrides.fontSize = Math.round(fsVal * 100) / 100;
          } else if (ok === 'strokeWidth') {
            const swVal = Number(ov);
            if (!Number.isFinite(swVal) || swVal < 0 || swVal > 64) {
              throw makeError(400, `styleBindings.${cleanNodeId}.localOverrides.strokeWidth must be between 0 and 64`);
            }
            localOverrides.strokeWidth = Math.round(swVal * 100) / 100;
          } else if (ok === 'opacity') {
            const opVal = Number(ov);
            if (!Number.isFinite(opVal) || opVal < 0 || opVal > 1) {
              throw makeError(400, `styleBindings.${cleanNodeId}.localOverrides.opacity must be between 0 and 1`);
            }
            localOverrides.opacity = Math.round(opVal * 1000) / 1000;
          } else if (ok === 'borderRadius') {
            const brVal = Number(ov);
            if (!Number.isFinite(brVal) || brVal < 0 || brVal > 1000) {
              throw makeError(400, `styleBindings.${cleanNodeId}.localOverrides.borderRadius must be between 0 and 1000`);
            }
            localOverrides.borderRadius = Math.round(brVal * 100) / 100;
          } else {
            localOverrides[ok] = cloneValue(ov);
          }
        }
      }
      styleBindings[cleanNodeId] = { styleId, kind, localOverrides };
    }
  }

  const spacing = isPlainObject(raw.spacing)
    ? (() => {
      assertSafeKeys(raw.spacing, 'spacing');
      const s = {};
      for (const [k, v] of Object.entries(raw.spacing)) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0 && n <= 400) s[k] = n;
      }
      return Object.keys(s).length > 0 ? s : { xs: 8, sm: 16, md: 24, lg: 40, xl: 64 };
    })()
    : { xs: 8, sm: 16, md: 24, lg: 40, xl: 64 };

  const radii = isPlainObject(raw.radii)
    ? (() => {
      assertSafeKeys(raw.radii, 'radii');
      const r = {};
      for (const [k, v] of Object.entries(raw.radii)) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0 && n <= 2000) r[k] = n;
      }
      return Object.keys(r).length > 0 ? r : { none: 0, sm: 4, md: 8, pill: 999 };
    })()
    : { none: 0, sm: 4, md: 8, pill: 999 };

  return {
    schema: DESIGN_SYSTEM_SCHEMA,
    seq,
    name,
    activeThemeId,
    palette,
    themes,
    textStyles,
    shapeStyles,
    styleBindings,
    spacing,
    radii,
  };
}

export function resolveTokenRef(doc, refOrValue) {
  if (refOrValue === null || refOrValue === undefined) return refOrValue;
  if (typeof refOrValue !== 'string') return refOrValue;
  const trimmed = refOrValue.trim();
  const m = TOKEN_REF_RE.exec(trimmed);
  if (m) {
    const tokenKey = m[1];
    const palette = doc?.palette;
    if (palette && Object.hasOwn(palette, tokenKey)) {
      return palette[tokenKey];
    }
    return null;
  }
  return trimmed;
}

export function resolveStyle(doc, styleId, kind = 'text') {
  const map = kind === 'shape' ? doc?.shapeStyles : doc?.textStyles;
  if (!map || !Object.hasOwn(map, styleId)) return null;

  const chain = [];
  const visited = new Set();
  let cur = styleId;
  while (cur) {
    if (visited.has(cur)) {
      throw makeError(400, `Circular style inheritance detected: "${cur}"`);
    }
    visited.add(cur);
    const entry = Object.hasOwn(map, cur) ? map[cur] : null;
    if (!entry) break;
    chain.push(entry);
    cur = entry.extends || null;
  }
  chain.reverse();

  const merged = {};
  for (const layer of chain) {
    for (const [k, v] of Object.entries(layer)) {
      if (k === 'extends') continue;
      if (v !== undefined) merged[k] = v;
    }
  }
  merged.id = styleId;

  if (kind === 'text') {
    if (merged.colorToken !== undefined) {
      merged.color = resolveTokenRef(doc, merged.colorToken);
    }
  } else {
    if (Object.hasOwn(merged, 'fillToken')) {
      merged.fill = merged.fillToken === null ? null : resolveTokenRef(doc, merged.fillToken);
    }
    if (Object.hasOwn(merged, 'strokeToken')) {
      merged.stroke = merged.strokeToken === null ? null : resolveTokenRef(doc, merged.strokeToken);
    }
  }
  return merged;
}

const NON_ACCENT_PALETTE_KEYS = new Set([
  'bg',
  'surface',
  'border',
  'inkPrimary',
  'inkSecondary',
  'inkMuted',
  'semanticSuccess',
  'semanticWarning',
  'semanticDanger',
]);

export function auditPaletteRestraint(doc) {
  const palette = doc?.palette || BUILTIN_THEMES[0].palette;
  const warnings = [];
  const accentBuckets = new Set();
  for (const [key, val] of Object.entries(palette)) {
    if (NON_ACCENT_PALETTE_KEYS.has(key)) continue;
    const bucket = colorHueBucket(val);
    if (bucket !== null) accentBuckets.add(bucket);
  }
  if (accentBuckets.size > 2) {
    warnings.push({
      code: 'too-many-accents',
      severity: 'warning',
      message: `Palette contains ${accentBuckets.size} distinct chromatic accent hues (Obsidian limit <= 2).`,
    });
  }

  const contrastChecks = [
    { id: 'inkPrimary-on-bg', fg: palette.inkPrimary, bg: palette.bg },
    { id: 'inkSecondary-on-bg', fg: palette.inkSecondary, bg: palette.bg },
    { id: 'inkMuted-on-surface', fg: palette.inkMuted, bg: palette.surface },
    { id: 'accentPrimary-on-bg', fg: palette.accentPrimary, bg: palette.bg },
    { id: 'accentSecondary-on-bg', fg: palette.accentSecondary, bg: palette.bg },
  ].map((c) => {
    const ratio = computeContrastRatio(c.fg, c.bg);
    const badge = wcagBadge(ratio);
    if (ratio !== null && ratio < 4.5) {
      warnings.push({
        code: 'low-contrast',
        severity: 'warning',
        pair: c.id,
        ratio,
        badge,
        message: `Contrast ${c.id} is ${ratio}:1 (WCAG AA requires >= 4.5:1).`,
      });
    }
    return { ...c, ratio, badge };
  });

  return {
    ok: warnings.length === 0,
    accentHueCount: accentBuckets.size,
    contrastChecks,
    warnings,
  };
}

function collectAllStageNodes(stage) {
  const out = [];
  const seen = new WeakSet();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    out.push(node);
    if (node._planeNodes instanceof Map) {
      for (const ch of node._planeNodes.values()) visit(ch);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) visit(ch);
    }
    if (Array.isArray(node.nodes)) {
      for (const ch of node.nodes) visit(ch);
    }
  };
  if (stage?.root) visit(stage.root);
  else if (Array.isArray(stage?.nodes)) {
    for (const n of stage.nodes) visit(n);
  }
  if (stage?.hud) visit(stage.hud);
  return out;
}

function getNodeId(node) {
  const id1 = nfc(node?.id);
  if (id1) return id1;
  return nfc(node?.meta?.fremion?.nodeId);
}

function snapshotBaseProp(node, prop) {
  if (!node._fmBaseStyleProps || typeof node._fmBaseStyleProps !== 'object') {
    node._fmBaseStyleProps = {};
  }
  if (!Object.hasOwn(node._fmBaseStyleProps, prop)) {
    node._fmBaseStyleProps[prop] = {
      hadOwn: Object.hasOwn(node, prop),
      value: node[prop],
      hadInitial: Boolean(node._initialState && typeof node._initialState === 'object' && Object.hasOwn(node._initialState, prop)),
      initialValue: node._initialState && typeof node._initialState === 'object' ? node._initialState[prop] : undefined,
    };
  }
}

function restoreBaseProps(node) {
  const saved = node?._fmBaseStyleProps;
  if (!saved || typeof saved !== 'object') return;
  for (const [prop, entry] of Object.entries(saved)) {
    if (entry.hadOwn) node[prop] = entry.value;
    else delete node[prop];
    if (node._initialState && typeof node._initialState === 'object') {
      if (entry.hadInitial) node._initialState[prop] = entry.initialValue;
      else delete node._initialState[prop];
    }
  }
  delete node._fmBaseStyleProps;
  delete node._fmAppliedStyle;
  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }
}

function assignNodeProp(node, prop, val) {
  if (val === undefined) return;
  if (prop === 'fontFamily' && isBannedFontFamily(val)) return;
  snapshotBaseProp(node, prop);
  node[prop] = val;
  if (node._initialState && typeof node._initialState === 'object') {
    node._initialState[prop] = val;
  }
  if (typeof node.invalidateBounds === 'function') {
    node.invalidateBounds();
  }
}

export function applyDesignSystemSidecar(stage, designSystemDoc) {
  if (!stage || !designSystemDoc || typeof designSystemDoc !== 'object') {
    return { appliedCount: 0, restoredCount: 0, skippedDeleted: 0, skippedMissing: 0 };
  }
  const doc = designSystemDoc.schema === DESIGN_SYSTEM_SCHEMA
    ? designSystemDoc
    : validateDesignSystemDoc(designSystemDoc);
  const bindings = doc.styleBindings || {};
  const bindingIds = Object.keys(bindings);
  const bindingIdSet = new Set(bindingIds.map((id) => nfc(id)));

  const nodesById = new Map();
  let restoredCount = 0;
  for (const node of collectAllStageNodes(stage)) {
    const id = getNodeId(node);
    if (id && !nodesById.has(id)) nodesById.set(id, node);
    if (node._fmBaseStyleProps && (!id || !bindingIdSet.has(id))) {
      restoreBaseProps(node);
      restoredCount += 1;
    }
  }

  if (bindingIds.length === 0) {
    return { appliedCount: 0, restoredCount, skippedDeleted: 0, skippedMissing: 0 };
  }

  let appliedCount = 0;
  let skippedDeleted = 0;
  let skippedMissing = 0;

  for (const nodeId of bindingIds) {
    const node = nodesById.get(nfc(nodeId));
    if (!node) {
      skippedMissing += 1;
      continue;
    }
    if (node.__fm_content_deleted === true || node.meta?.__fm_content_deleted === true) {
      skippedDeleted += 1;
      continue;
    }
    const binding = bindings[nodeId];
    const resolved = resolveStyle(doc, binding.styleId, binding.kind);
    if (!resolved) {
      skippedMissing += 1;
      continue;
    }
    const overrides = isPlainObject(binding.localOverrides) ? binding.localOverrides : {};
    const effective = { ...resolved };
    for (const [k, v] of Object.entries(overrides)) {
      if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
      if (k === 'colorToken' || k === 'color') {
        effective.color = resolveTokenRef(doc, v);
      } else if (k === 'fillToken' || k === 'fill') {
        effective.fill = v === null ? null : resolveTokenRef(doc, v);
      } else if (k === 'strokeToken' || k === 'stroke') {
        effective.stroke = v === null ? null : resolveTokenRef(doc, v);
      } else {
        effective[k] = v;
      }
    }

    if (binding.kind === 'text') {
      if (effective.fontFamily !== undefined) assignNodeProp(node, 'fontFamily', effective.fontFamily);
      if (effective.fontSize !== undefined) assignNodeProp(node, 'fontSize', effective.fontSize);
      if (effective.fontWeight !== undefined) assignNodeProp(node, 'fontWeight', effective.fontWeight);
      if (effective.letterSpacing !== undefined) assignNodeProp(node, 'letterSpacing', effective.letterSpacing);
      if (effective.lineHeight !== undefined) assignNodeProp(node, 'lineHeight', effective.lineHeight);
      if (effective.align !== undefined) assignNodeProp(node, 'align', effective.align);
      if (effective.color !== undefined && effective.color !== null) {
        assignNodeProp(node, 'color', effective.color);
        if (typeof node.text === 'string' && typeof node.fill === 'string') {
          assignNodeProp(node, 'fill', effective.color);
        }
      }
    } else {
      if (Object.hasOwn(effective, 'fill')) assignNodeProp(node, 'fill', effective.fill);
      if (Object.hasOwn(effective, 'stroke')) assignNodeProp(node, 'stroke', effective.stroke);
      if (effective.strokeWidth !== undefined) assignNodeProp(node, 'strokeWidth', effective.strokeWidth);
      if (effective.opacity !== undefined) assignNodeProp(node, 'opacity', effective.opacity);
      if (effective.borderRadius !== undefined) {
        assignNodeProp(node, 'borderRadius', effective.borderRadius);
        if (Object.hasOwn(node, 'radius') || Object.hasOwn(node, 'cornerRadius')) {
          if (Object.hasOwn(node, 'cornerRadius')) assignNodeProp(node, 'cornerRadius', effective.borderRadius);
        }
      }
    }
    node._fmAppliedStyle = {
      styleId: binding.styleId,
      kind: binding.kind,
      preservedOverrides: Object.keys(overrides),
    };
    appliedCount += 1;
  }

  return { appliedCount, restoredCount, skippedDeleted, skippedMissing };
}

export function auditStyleConsistency(stage, designSystemDoc) {
  const doc = designSystemDoc?.schema === DESIGN_SYSTEM_SCHEMA
    ? designSystemDoc
    : validateDesignSystemDoc(designSystemDoc || createDefaultDesignSystem(0));
  const paletteRestraint = auditPaletteRestraint(doc);
  const paletteSet = new Set(Object.values(doc.palette).map((c) => c.toUpperCase()));
  const textScales = new Set(
    Object.keys(doc.textStyles).map((id) => resolveStyle(doc, id, 'text')?.fontSize).filter((n) => Number.isFinite(n)),
  );
  const bindings = doc.styleBindings || {};
  const issues = [];
  const usedChromaticBuckets = new Set();

  for (const node of collectAllStageNodes(stage)) {
    if (!node || node.__fm_content_deleted === true) continue;
    const nodeId = getNodeId(node);
    if (!nodeId || nodeId === 'root' || nodeId === 'stage') continue;
    const isText = typeof node.text === 'string'
      || typeof node.latex === 'string'
      || node.type === 'TextNode'
      || node.constructor?.name === 'TextNode'
      || node.constructor?.name === 'MathExpr';
    const isShape = Boolean(node.fill !== undefined || node.stroke !== undefined);
    if (!isText && !isShape) continue;
    const nodeKind = isText ? 'text' : 'shape';

    if (!Object.hasOwn(bindings, nodeId)) {
      issues.push({
        code: 'unstyled-node',
        severity: 'info',
        nodeId,
        kind: nodeKind,
        suggestedStyleId: isText ? 'body' : 'card',
        message: `Node "${nodeId}" is not bound to a design system style.`,
      });
    }

    for (const colorProp of ['color', 'fill', 'stroke']) {
      const val = node[colorProp];
      if (typeof val !== 'string') continue;
      const rgb = parseHexColor(val);
      if (!rgb) continue;
      const normalized = normalizeHexColor(val);
      const baseHex = normalized.length === 9 ? normalized.slice(0, 7) : normalized;
      if (!paletteSet.has(baseHex)) {
        issues.push({
          code: 'off-palette-color',
          severity: 'warning',
          nodeId,
          kind: nodeKind,
          prop: colorProp,
          value: baseHex,
          suggestedStyleId: isText ? 'body' : 'card',
          message: `Node "${nodeId}".${colorProp} (${baseHex}) is outside active design system palette.`,
        });
      }
      const bucket = colorHueBucket(baseHex);
      if (bucket !== null) usedChromaticBuckets.add(bucket);
      if (isText && colorProp === 'color') {
        const ratio = computeContrastRatio(baseHex, doc.palette.bg);
        if (ratio !== null && ratio < 4.5) {
          issues.push({
            code: 'low-contrast-node',
            severity: 'warning',
            nodeId,
            kind: nodeKind,
            value: baseHex,
            ratio,
            suggestedStyleId: 'body',
            message: `Node "${nodeId}" contrast ${ratio}:1 on bg (${doc.palette.bg}) is below AA 4.5:1.`,
          });
        }
      }
    }

    if (isText && Number.isFinite(node.fontSize) && textScales.size > 0 && !textScales.has(node.fontSize)) {
      issues.push({
        code: 'non-scale-font-size',
        severity: 'info',
        nodeId,
        kind: nodeKind,
        value: node.fontSize,
        suggestedStyleId: node.fontSize >= 40 ? 'title' : (node.fontSize <= 20 ? 'caption' : 'body'),
        message: `Node "${nodeId}" fontSize ${node.fontSize}px is not on the design system scale.`,
      });
    }
  }

  if (usedChromaticBuckets.size > 2) {
    issues.push({
      code: 'scene-accent-overflow',
      severity: 'warning',
      count: usedChromaticBuckets.size,
      message: `Scene uses ${usedChromaticBuckets.size} chromatic accent hues (Obsidian limit <= 2).`,
    });
  }

  return {
    ok: issues.filter((i) => i.severity === 'warning').length === 0 && paletteRestraint.ok,
    accentHueCount: usedChromaticBuckets.size,
    paletteRestraint,
    issues,
  };
}

export default {
  DESIGN_SYSTEM_SCHEMA,
  BUILTIN_THEMES,
  DEFAULT_TEXT_STYLES,
  DEFAULT_SHAPE_STYLES,
  createDefaultDesignSystem,
  validateDesignSystemDoc,
  resolveTokenRef,
  resolveStyle,
  auditPaletteRestraint,
  applyDesignSystemSidecar,
  auditStyleConsistency,
  computeContrastRatio,
  computeRelativeLuminance,
  wcagBadge,
  isChromaticColor,
};
