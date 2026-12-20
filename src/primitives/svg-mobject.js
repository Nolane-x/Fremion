/**
 * Secure Pure-JS Full SVG Document Parser & Per-Path Animatable Mobject
 * (Wave 9 Milestone 4 / ADR-040)
 *
 * - 100% browser-safe & Node-safe pure JS ESM (ZERO DOMParser, ZERO external XML/SVG deps, ZERO node:*).
 * - Strict XXE/XSS/SSRF/DoS sanitization (`<!DOCTYPE`/`<!ENTITY`, `<script>`/`<foreignObject>`/etc.,
 *   `on*` event handlers, `javascript:`/`vbscript:`/`data:text/html`, remote `http(s)://`/`//` refs,
 *   `<use>` cycle detection, `maxNodes`, `maxUseDepth`, `maxUseExpansions`).
 * - Full SVG 1.1 `<g transform>` & element transforms (`matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`),
 *   `<defs>`/`<use>`, `<linearGradient>`/`<radialGradient>` (with `href` inheritance),
 *   all 7 vector shapes (`path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`),
 *   `viewBox` fitting & centering, and full presentation attribute + inline `style` cascade.
 * - `SvgMobject` extends `Group`, mounting each leaf shape as an individually addressable `VectorPath`
 *   compatible with `Write`, `Create`, `FadeIn`, `LaggedStartMap`, `node.animate`, and `copy()`.
 */

import { Group, deepClone, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import {
  VectorPath,
  parseSvgPath,
  linearGradient,
  radialGradient,
} from './vector-path.js';

const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;
const IDENTITY_MATRIX = Object.freeze([1, 0, 0, 1, 0, 0]);

const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_MAX_NODES = 4000;
const DEFAULT_MAX_DEPTH = 128;
const DEFAULT_MAX_USE_DEPTH = 16;
const DEFAULT_MAX_USE_EXPANSIONS = 1000;

const FORBIDDEN_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'foreignobject',
  'audio',
  'video',
  'applet',
  'base',
  'link',
  'meta',
  'handler',
]);

const IGNORED_SUBTREE_TAGS = new Set([
  'metadata',
  'title',
  'desc',
  'style',
]);

const VALID_LINE_CAPS = new Set(['butt', 'round', 'square']);
const VALID_LINE_JOINS = new Set(['miter', 'round', 'bevel']);
const VALID_FILL_RULES = new Set(['nonzero', 'evenodd']);

// All 148 standard W3C SVG 1.1 / CSS Color 4 named colors (+ Fremion palette aliases)
const NAMED_CSS_COLORS = Object.freeze({
  aliceblue: '#f0f8ff',
  antiquewhite: '#faebd7',
  aqua: '#00ffff',
  aquamarine: '#7fffd4',
  azure: '#f0ffff',
  beige: '#f5f5dc',
  bisque: '#ffe4c4',
  black: '#000000',
  blanchedalmond: '#ffebcd',
  blue: '#0000ff',
  blueviolet: '#8a2be2',
  brown: '#a52a2a',
  burlywood: '#deb887',
  cadetblue: '#5f9ea0',
  chartreuse: '#7fff00',
  chocolate: '#d2691e',
  coral: '#ff7f50',
  cornflowerblue: '#6495ed',
  cornsilk: '#fff8dc',
  crimson: '#dc143c',
  cyan: '#00ffff',
  darkblue: '#00008b',
  darkcyan: '#008b8b',
  darkgoldenrod: '#b8860b',
  darkgray: '#a9a9a9',
  darkgreen: '#006400',
  darkgrey: '#a9a9a9',
  darkkhaki: '#bdb76b',
  darkmagenta: '#8b008b',
  darkolivegreen: '#556b2f',
  darkorange: '#ff8c00',
  darkorchid: '#9932cc',
  darkred: '#8b0000',
  darksalmon: '#e9967a',
  darkseagreen: '#8fbc8f',
  darkslateblue: '#483d8b',
  darkslategray: '#2f4f4f',
  darkslategrey: '#2f4f4f',
  darkturquoise: '#00ced1',
  darkviolet: '#9400d3',
  deeppink: '#ff1493',
  deepskyblue: '#00bfff',
  dimgray: '#696969',
  dimgrey: '#696969',
  dodgerblue: '#1e90ff',
  firebrick: '#b22222',
  floralwhite: '#fffaf0',
  forestgreen: '#228b22',
  fuchsia: '#ff00ff',
  gainsboro: '#dcdcdc',
  ghostwhite: '#f8f8ff',
  gold: '#ffd700',
  goldenrod: '#daa520',
  gray: '#808080',
  green: '#008000',
  greenyellow: '#adff2f',
  grey: '#808080',
  honeydew: '#f0fff0',
  hotpink: '#ff69b4',
  indianred: '#cd5c5c',
  indigo: '#4b0082',
  ivory: '#fffff0',
  khaki: '#f0e68c',
  lavender: '#e6e6fa',
  lavenderblush: '#fff0f5',
  lawngreen: '#7cfc00',
  lemonchiffon: '#fffacd',
  lightblue: '#add8e6',
  lightcoral: '#f08080',
  lightcyan: '#e0ffff',
  lightgoldenrodyellow: '#fafad2',
  lightgray: '#d3d3d3',
  lightgreen: '#90ee90',
  lightgrey: '#d3d3d3',
  lightpink: '#ffb6c1',
  lightsalmon: '#ffa07a',
  lightseagreen: '#20b2aa',
  lightskyblue: '#87cefa',
  lightslategray: '#778899',
  lightslategrey: '#778899',
  lightsteelblue: '#b0c4de',
  lightyellow: '#ffffe0',
  lime: '#00ff00',
  limegreen: '#32cd32',
  linen: '#faf0e6',
  magenta: '#ff00ff',
  maroon: '#800000',
  mediumaquamarine: '#66cdaa',
  mediumblue: '#0000cd',
  mediumorchid: '#ba55d3',
  mediumpurple: '#9370db',
  mediumseagreen: '#3cb371',
  mediumslateblue: '#7b68ee',
  mediumspringgreen: '#00fa9a',
  mediumturquoise: '#48d1cc',
  mediumvioletred: '#c71585',
  midnightblue: '#191970',
  mintcream: '#f5fffa',
  mistyrose: '#ffe4e1',
  moccasin: '#ffe4b5',
  navajowhite: '#ffdead',
  navy: '#000080',
  oldlace: '#fdf5e6',
  olive: '#808000',
  olivedrab: '#6b8e23',
  orange: '#ffa500',
  orangered: '#ff4500',
  orchid: '#da70d6',
  palegoldenrod: '#eee8aa',
  palegreen: '#98fb98',
  paleturquoise: '#afeeee',
  palevioletred: '#db7093',
  papayawhip: '#ffefd5',
  peachpuff: '#ffdab9',
  peru: '#cd853f',
  pink: '#ffc0cb',
  plum: '#dda0dd',
  powderblue: '#b0e0e6',
  purple: '#800080',
  rebeccapurple: '#663399',
  red: '#ff0000',
  rosybrown: '#bc8f8f',
  royalblue: '#4169e1',
  saddlebrown: '#8b4513',
  salmon: '#fa8072',
  sandybrown: '#f4a460',
  seagreen: '#2e8b57',
  seashell: '#fff5ee',
  sienna: '#a0522d',
  silver: '#c0c0c0',
  skyblue: '#87ceeb',
  slateblue: '#6a5acd',
  slategray: '#708090',
  slategrey: '#708090',
  snow: '#fffafa',
  springgreen: '#00ff7f',
  steelblue: '#4682b4',
  tan: '#d2b48c',
  teal: '#008080',
  thistle: '#d8bfd8',
  tomato: '#ff6347',
  turquoise: '#40e0d0',
  violet: '#ee82ee',
  wheat: '#f5deb3',
  white: '#ffffff',
  whitesmoke: '#f5f5f5',
  yellow: '#ffff00',
  yellowgreen: '#9acd32',
  amber: '#eab308',
  slate: '#60a5fa',
  transparent: 'transparent',
});

const SECURITY_NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  tab: '\t',
  newline: '\n',
  lpar: '(',
  rpar: ')',
  sol: '/',
  bsol: '\\',
  semi: ';',
  num: '#',
  equals: '=',
  period: '.',
  comma: ',',
  nbsp: ' ',
});

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function resolvePositiveCap(val, fallback, name) {
  if (val === undefined) return fallback;
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw new RangeError(`${name} must be a positive integer, got ${val}`);
  }
  return val;
}

function decodeBasicXmlEntities(str) {
  if (typeof str !== 'string' || !str.includes('&')) return str;
  return str.replace(/&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = parseInt(ent.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (ent.startsWith('#')) {
      const code = parseInt(ent.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    return match;
  });
}

function decodeSecurityEntities(str) {
  if (typeof str !== 'string' || !str.includes('&')) return str;
  return str.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z]+);?)/g,
    (match, hex, dec, named) => {
      if (hex !== undefined) {
        const code = parseInt(hex, 16);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (dec !== undefined) {
        const code = parseInt(dec, 10);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (named !== undefined) {
        const low = named.toLowerCase();
        if (Object.hasOwn(SECURITY_NAMED_ENTITIES, low)) {
          return SECURITY_NAMED_ENTITIES[low];
        }
      }
      return match;
    },
  );
}

function normalizeCssForSecurity(raw) {
  if (typeof raw !== 'string') return '';
  let s = decodeSecurityEntities(raw);
  for (let pass = 0; pass < 3; pass++) {
    const prev = s;
    s = s.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
    s = s.replace(/\\(?:\r\n|[\r\n\f])/g, '');
    s = s.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ])?/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
      return String.fromCodePoint(code);
    });
    s = s.replace(/\\([^\r\n\f0-9a-fA-F])/g, '$1');
    if (s === prev) break;
  }
  return s;
}

function parseCssHueDegrees(rawNum, unit) {
  const n = Number(rawNum);
  if (!Number.isFinite(n)) return NaN;
  const u = (unit || 'deg').toLowerCase();
  if (u === 'deg') return n;
  if (u === 'rad') return (n * 180) / Math.PI;
  if (u === 'grad') return n * 0.9;
  if (u === 'turn') return n * 360;
  return NaN;
}

function hslToRgb(hDeg, sPct, lPct) {
  const h = ((hDeg % 360) + 360) % 360;
  const s = clamp(sPct / 100, 0, 1);
  const l = clamp(lPct / 100, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c * 0.5;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c; g1 = x; b1 = 0;
  } else if (h < 120) {
    r1 = x; g1 = c; b1 = 0;
  } else if (h < 180) {
    r1 = 0; g1 = c; b1 = x;
  } else if (h < 240) {
    r1 = 0; g1 = x; b1 = c;
  } else if (h < 300) {
    r1 = x; g1 = 0; b1 = c;
  } else {
    r1 = c; g1 = 0; b1 = x;
  }
  return {
    r: clamp((r1 + m) * 255, 0, 255),
    g: clamp((g1 + m) * 255, 0, 255),
    b: clamp((b1 + m) * 255, 0, 255),
  };
}

function parseColorRgbaLocal(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();
  const low = s.toLowerCase();
  if (low === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (Object.hasOwn(NAMED_CSS_COLORS, low)) {
    const mapped = NAMED_CSS_COLORS[low];
    if (mapped === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    return parseColorRgbaLocal(mapped);
  }
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }
  // rgb()/rgba(): comma-separated legacy OR CSS Color 4 space-separated (with optional `/ alpha`)
  const rgbComma = s.match(
    /^rgba?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)(?:\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?))?\s*\)$/i,
  );
  const rgbSpace = rgbComma || s.match(
    /^rgba?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))(%?)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?))?\s*\)$/i,
  );
  if (rgbSpace) {
    const ch = (v, isPct) => {
      const n = Number(v);
      return clamp(isPct ? (n / 100) * 255 : n, 0, 255);
    };
    const r = ch(rgbSpace[1], rgbSpace[2] === '%');
    const g = ch(rgbSpace[3], rgbSpace[4] === '%');
    const b = ch(rgbSpace[5], rgbSpace[6] === '%');
    let a = 1;
    if (rgbSpace[7] !== undefined) {
      const rawA = Number(rgbSpace[7]);
      a = clamp(rgbSpace[8] === '%' ? rawA / 100 : rawA, 0, 1);
    }
    if ([r, g, b, a].some(Number.isNaN)) return null;
    return { r, g, b, a };
  }
  // hsl()/hsla(): comma-separated legacy OR CSS Color 4 space-separated (with optional `/ alpha`)
  const hslComma = s.match(
    /^hsla?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))%\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))%(?:\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?))?\s*\)$/i,
  );
  const hslSpace = hslComma || s.match(
    /^hsla?\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?\s+([+-]?(?:\d+\.?\d*|\.\d+))%\s+([+-]?(?:\d+\.?\d*|\.\d+))%(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?))?\s*\)$/i,
  );
  if (hslSpace) {
    const hDeg = parseCssHueDegrees(hslSpace[1], hslSpace[2]);
    const sPct = Number(hslSpace[3]);
    const lPct = Number(hslSpace[4]);
    let a = 1;
    if (hslSpace[5] !== undefined) {
      const rawA = Number(hslSpace[5]);
      a = clamp(hslSpace[6] === '%' ? rawA / 100 : rawA, 0, 1);
    }
    if ([hDeg, sPct, lPct, a].some(Number.isNaN)) return null;
    const { r, g, b } = hslToRgb(hDeg, sPct, lPct);
    return { r, g, b, a };
  }
  return null;
}

function normalizeSvgColorString(raw, currentColor = PALETTE.ink, opacityMult = 1) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const low = trimmed.toLowerCase();
  if (low === 'none') return null;
  if (low === 'currentcolor') {
    return normalizeSvgColorString(currentColor, PALETTE.ink, opacityMult);
  }
  const parsed = parseColorRgbaLocal(trimmed);
  if (!parsed) return trimmed;
  const a = clamp(parsed.a * clamp(opacityMult, 0, 1), 0, 1);
  const ri = Math.round(clamp(parsed.r, 0, 255));
  const gi = Math.round(clamp(parsed.g, 0, 255));
  const bi = Math.round(clamp(parsed.b, 0, 255));
  if (a >= 0.9999) {
    const h = (n) => n.toString(16).padStart(2, '0');
    return `#${h(ri)}${h(gi)}${h(bi)}`;
  }
  return `rgba(${ri}, ${gi}, ${bi}, ${Number(a.toFixed(4))})`;
}

// ============================================================================
// Security Sanitizer (XXE / XSS / Remote URL / Dangerous URI Rejection)
// ============================================================================

function assertNoDangerousScheme(rawVal, contextLabel, allowRemoteHttp = false) {
  if (typeof rawVal !== 'string') return;
  const decoded = decodeSecurityEntities(rawVal);
  const stripped = decoded.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    stripped.startsWith('javascript:')
    || stripped.startsWith('vbscript:')
    || stripped.startsWith('data:text/')
    || stripped.startsWith('data:application/')
    || stripped.startsWith('data:image/svg')
    || stripped.startsWith('data:,')
    || stripped.startsWith('data:;')
    || stripped === 'data:'
    || stripped.includes('javascript:')
    || stripped.includes('vbscript:')
    || stripped.includes('data:text/')
    || stripped.includes('data:application/')
    || stripped.includes('data:image/svg')
  ) {
    throw new Error(`SVG security violation: forbidden script/executable URI in ${contextLabel}`);
  }
  if (!allowRemoteHttp && /^(?:https?:|ftp:|wss?:|file:|\/\/|\\\\|\/\\|\\\/)/i.test(stripped)) {
    throw new Error(`SVG security violation: remote external URL "${rawVal.slice(0, 80)}" is forbidden in ${contextLabel}`);
  }
}

function assertSafeUriValue(rawVal, contextLabel) {
  assertNoDangerousScheme(rawVal, contextLabel, false);
}

/**
 * Strict, non-backtracking, quote-aware scanner for CSS/SVG `url(...)` functions.
 * Rejects malformed/unclosed `url(` and any target other than a local `#fragment`.
 */
function assertSafeUrlFunctions(rawVal, contextLabel) {
  if (typeof rawVal !== 'string' || !rawVal) return;
  const str = rawVal;
  const len = str.length;
  let i = 0;

  while (i < len) {
    const c0 = str.charCodeAt(i);
    if (
      (c0 === 117 || c0 === 85) // u / U
      && i + 2 < len
      && (str.charCodeAt(i + 1) === 114 || str.charCodeAt(i + 1) === 82) // r / R
      && (str.charCodeAt(i + 2) === 108 || str.charCodeAt(i + 2) === 76) // l / L
    ) {
      const prevOk = i === 0 || !/[a-zA-Z0-9_-]/.test(str[i - 1]);
      if (prevOk) {
        let p = i + 3;
        while (p < len && /\s/.test(str[p])) p++;
        if (p < len && str[p] === '(') {
          p++; // skip '('
          while (p < len && /\s/.test(str[p])) p++;
          if (p >= len) {
            throw new Error(`SVG security violation: unclosed url( in ${contextLabel}`);
          }
          let inner;
          if (str[p] === '"' || str[p] === "'") {
            const q = str[p++];
            const start = p;
            while (p < len && str[p] !== q) p++;
            if (p >= len) {
              throw new Error(`SVG security violation: unclosed quoted url( in ${contextLabel}`);
            }
            inner = str.slice(start, p).trim();
            p++; // skip closing quote
            while (p < len && /\s/.test(str[p])) p++;
            if (p >= len || str[p] !== ')') {
              throw new Error(`SVG security violation: malformed url(...) in ${contextLabel}`);
            }
            p++; // skip ')'
          } else {
            const start = p;
            while (p < len && str[p] !== ')' && !/\s/.test(str[p])) {
              if (str[p] === '"' || str[p] === "'") {
                throw new Error(`SVG security violation: stray quote in unquoted url(...) in ${contextLabel}`);
              }
              p++;
            }
            inner = str.slice(start, p).trim();
            while (p < len && /\s/.test(str[p])) p++;
            if (p >= len || str[p] !== ')') {
              throw new Error(`SVG security violation: malformed or unclosed url(...) in ${contextLabel}`);
            }
            p++; // skip ')'
          }

          if (inner.length === 0) {
            throw new Error(`SVG security violation: empty url() is forbidden in ${contextLabel}`);
          }
          assertSafeUriValue(inner, `${contextLabel} url(...)`);
          if (!inner.startsWith('#') || inner.length < 2) {
            throw new Error(`SVG security violation: non-local url("${inner.slice(0, 80)}") is forbidden in ${contextLabel}`);
          }
          i = p;
          continue;
        }
      }
    }
    i++;
  }
}

function assertSafeCssValue(rawCss, contextLabel, rejectAnyRemoteUrl = false) {
  if (typeof rawCss !== 'string' || !rawCss) return;
  const decoded = decodeSecurityEntities(rawCss);
  const normalized = normalizeCssForSecurity(rawCss);

  // Check raw/entity-decoded AND CSS-unescaped forms
  for (const candidate of [decoded, normalized]) {
    const stripped = candidate.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
    if (
      stripped.includes('javascript:')
      || stripped.includes('vbscript:')
      || stripped.includes('data:text/')
      || stripped.includes('data:application/')
      || stripped.includes('data:image/svg')
      || stripped.includes('data:,')
      || stripped.includes('data:;')
      || stripped === 'data:'
    ) {
      throw new Error(`SVG security violation: forbidden script/executable URI in ${contextLabel}`);
    }
    if (/@import\b/i.test(candidate)) {
      throw new Error(`SVG security violation: CSS @import is forbidden in ${contextLabel}`);
    }
    if (/\b(?:image-set|-webkit-image-set|src)\s*\(/i.test(candidate)) {
      throw new Error(`SVG security violation: CSS image-set()/src() is forbidden in ${contextLabel}`);
    }
    if (/\bexpression\s*\(/i.test(candidate)) {
      throw new Error(`SVG security violation: CSS expression() is forbidden in ${contextLabel}`);
    }
    if (/(?:-moz-binding|behavior)\s*:/i.test(candidate)) {
      throw new Error(`SVG security violation: CSS binding/behavior is forbidden in ${contextLabel}`);
    }
    if (
      rejectAnyRemoteUrl
      && (/(?:https?:|ftp:|wss?:|file:)\/\//i.test(stripped) || /^(?:\/\/|\\\\|\/\\|\\\/)/.test(stripped))
    ) {
      throw new Error(`SVG security violation: remote external URL is forbidden in ${contextLabel}`);
    }
    assertSafeUrlFunctions(candidate, contextLabel);
  }
}

function validateSvgAttribute(tagName, attrNameRaw, attrVal) {
  const attrName = attrNameRaw.toLowerCase();
  const localAttrName = attrName.includes(':') ? attrName.split(':').pop() : attrName;

  if (/^on[a-z0-9_-]+$/.test(localAttrName)) {
    throw new Error(`SVG security violation: inline event handler "${attrName}" on <${tagName}> is forbidden (XSS protection)`);
  }

  const isXmlnsAttr = attrName === 'xmlns' || attrName.startsWith('xmlns:');
  if (isXmlnsAttr) {
    // Still reject script/executable schemes even on xmlns/xmlns:* attributes
    assertNoDangerousScheme(attrVal, `<${tagName} ${attrName}>`, true);
    return;
  }

  if (localAttrName === 'attributename') {
    const decTarget = decodeSecurityEntities(attrVal).trim();
    if (/^(?:on|(?:[a-zA-Z_][\w.-]*:)?(?:href|src))/i.test(decTarget)) {
      throw new Error(`SVG security violation: forbidden SMIL attributeName "${attrVal}" on <${tagName}>`);
    }
  }

  if (localAttrName === 'values') {
    const parts = attrVal.split(';');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (!part) continue;
      assertSafeUriValue(part, `<${tagName} ${attrName}>`);
      assertSafeCssValue(part, `<${tagName} ${attrName}>`, false);
    }
    return;
  }

  if (localAttrName === 'ping') {
    assertSafeUriValue(attrVal, `<${tagName} ${attrName}>`);
    const parts = attrVal.trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      assertSafeUriValue(parts[i], `<${tagName} ${attrName}>`);
    }
    return;
  }

  if (
    localAttrName === 'href'
    || localAttrName === 'src'
    || localAttrName === 'action'
    || localAttrName === 'data'
    || localAttrName === 'poster'
    || localAttrName === 'formaction'
    || localAttrName === 'to'
    || localAttrName === 'from'
  ) {
    assertSafeUriValue(attrVal, `<${tagName} ${attrName}>`);
    assertSafeCssValue(attrVal, `<${tagName} ${attrName}>`, false);
    return;
  }

  assertSafeCssValue(attrVal, `<${tagName} ${attrName}>`, true);
}

function findStyleCloseTag(str, startIdx) {
  const len = str.length;
  let i = startIdx;
  while (i < len) {
    const lt = str.indexOf('<', i);
    if (lt === -1) return null;
    if (str.startsWith('<![CDATA[', lt)) {
      const endCd = str.indexOf(']]>', lt + 9);
      if (endCd === -1) {
        throw new SyntaxError('Malformed SVG XML: unclosed CDATA section inside <style>');
      }
      i = endCd + 3;
      continue;
    }
    const m = /^<\s*\/\s*(?:[a-zA-Z_][\w.-]*:)?style\s*>/i.exec(str.slice(lt));
    if (m) {
      return { index: lt, length: m[0].length };
    }
    i = lt + 1;
  }
  return null;
}

/**
 * Strictly sanitize & validate an SVG XML string against XXE, XSS, remote URLs, and forbidden tags.
 * Strips XML declarations & comments and throws loudly on any security violation.
 */
export function sanitizeSvgXml(svgString, opts = {}) {
  if (typeof svgString !== 'string' || svgString.trim().length === 0) {
    throw new TypeError('sanitizeSvgXml requires a non-empty SVG XML string');
  }
  const o = opts && typeof opts === 'object' ? opts : {};
  const maxBytes = resolvePositiveCap(o.maxBytes, DEFAULT_MAX_BYTES, 'maxBytes');
  if (svgString.length > maxBytes) {
    throw new RangeError(`SVG input size (${svgString.length}) exceeds maxBytes (${maxBytes})`);
  }

  // 1. Reject XXE / DTD / ENTITY and ALL non-<?xml ...?> processing instructions BEFORE stripping comments
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(svgString)) {
    throw new Error('SVG security violation: <!DOCTYPE> and <!ENTITY> declarations are forbidden (XXE protection)');
  }
  if (/<\?(?!xml(?:\s|\?>))/i.test(svgString)) {
    throw new Error('SVG security violation: non-XML processing instructions (<?...?>) are forbidden (XSLT/SSRF protection)');
  }

  // 2. Strip harmless XML declarations (only version/encoding/standalone) and comments
  const cleaned = svgString
    .replace(/<\?xml(?:\s+(?:version|encoding|standalone)\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  // 3. Reject any remaining <? processing instructions or <! DTD declarations
  if (/<\?/.test(cleaned)) {
    throw new Error('SVG security violation: unclosed or disallowed XML processing instruction');
  }
  if (/<!\s*(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(cleaned)) {
    throw new Error('SVG security violation: XML DTD declarations are forbidden');
  }

  // 4. Reject forbidden executable/embedded tags (including namespace-prefixed forms like <svg:script>)
  const forbiddenTagRe = /<\s*\/?\s*(?:[a-zA-Z_][\w.-]*:)?(script|iframe|object|embed|foreignObject|audio|video|applet|base|link|meta|handler)\b/i;
  const tagHit = cleaned.match(forbiddenTagRe);
  if (tagHit) {
    throw new Error(`SVG security violation: forbidden element <${tagHit[1]}> is disallowed`);
  }

  // 5. Strict character-by-character tag, attribute & <style> body security tokenizer
  const len = cleaned.length;
  let i = 0;

  while (i < len) {
    const lt = cleaned.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    // CDATA section
    if (cleaned.startsWith('<![CDATA[', i)) {
      const endCd = cleaned.indexOf(']]>', i + 9);
      if (endCd === -1) {
        throw new SyntaxError('Malformed SVG XML: unclosed CDATA section');
      }
      i = endCd + 3;
      continue;
    }

    // Closing tag </tag>
    if (cleaned[i + 1] === '/') {
      const gt = cleaned.indexOf('>', i + 2);
      if (gt === -1) {
        throw new SyntaxError('Malformed SVG XML: unclosed closing tag');
      }
      const closeInner = cleaned.slice(i + 2, gt);
      if (!/^\s*[a-zA-Z_][a-zA-Z0-9_.:-]*\s*$/.test(closeInner)) {
        throw new Error(`SVG security violation: malformed closing tag "</${closeInner.slice(0, 40)}>"`);
      }
      const closeLower = closeInner.trim().toLowerCase();
      const closeLocal = closeLower.includes(':') ? closeLower.split(':').pop() : closeLower;
      if (FORBIDDEN_TAGS.has(closeLocal)) {
        throw new Error(`SVG security violation: forbidden element <${closeLocal}> is disallowed`);
      }
      i = gt + 1;
      continue;
    }

    // Any remaining <! declaration
    if (cleaned[i + 1] === '!') {
      throw new Error('SVG security violation: disallowed XML declaration');
    }

    // Opening tag name
    let p = i + 1;
    if (p >= len || !/[a-zA-Z_]/.test(cleaned[p])) {
      throw new SyntaxError(`Malformed SVG XML: invalid tag near "${cleaned.slice(i, i + 24)}"`);
    }
    const nameStart = p;
    while (p < len && /[a-zA-Z0-9_.:-]/.test(cleaned[p])) p++;
    const tagName = cleaned.slice(nameStart, p);
    const tagLower = tagName.toLowerCase();
    const localTag = tagLower.includes(':') ? tagLower.split(':').pop() : tagLower;
    if (FORBIDDEN_TAGS.has(localTag)) {
      throw new Error(`SVG security violation: forbidden element <${localTag}> is disallowed`);
    }

    let selfClosing = false;
    while (p < len) {
      while (p < len && /\s/.test(cleaned[p])) p++;
      if (p >= len) {
        throw new SyntaxError(`Malformed SVG XML: unclosed start tag <${tagName}>`);
      }
      if (cleaned[p] === '>') {
        p++;
        break;
      }
      if (cleaned[p] === '/') {
        if (p + 1 < len && cleaned[p + 1] === '>') {
          selfClosing = true;
          p += 2;
          break;
        }
        throw new Error(`SVG security violation: malformed slash in tag <${tagName}>`);
      }
      if (cleaned[p] === '"' || cleaned[p] === "'") {
        throw new Error(`SVG security violation: stray quote in tag <${tagName}> attributes`);
      }

      // Attribute name
      if (!/[a-zA-Z_:]/.test(cleaned[p])) {
        throw new Error(`SVG security violation: invalid attribute syntax in <${tagName}>`);
      }
      const attrStart = p;
      while (p < len && /[a-zA-Z0-9_.:-]/.test(cleaned[p])) p++;
      const attrName = cleaned.slice(attrStart, p);

      while (p < len && /\s/.test(cleaned[p])) p++;

      let attrVal = '';
      if (p < len && cleaned[p] === '=') {
        p++; // skip '='
        while (p < len && /\s/.test(cleaned[p])) p++;
        if (p >= len) {
          throw new SyntaxError(`Malformed SVG XML: unexpected EOF after attribute "${attrName}"`);
        }
        if (cleaned[p] === '"' || cleaned[p] === "'") {
          const q = cleaned[p++];
          const valStart = p;
          while (p < len && cleaned[p] !== q) p++;
          if (p >= len) {
            throw new SyntaxError(`Malformed SVG XML: unclosed quoted attribute "${attrName}" on <${tagName}>`);
          }
          attrVal = cleaned.slice(valStart, p);
          p++; // skip closing quote
        } else {
          // Unquoted attribute value: strictly reject stray quotes or tag-smuggling chars
          const valStart = p;
          while (p < len && !/\s/.test(cleaned[p]) && cleaned[p] !== '>') {
            if (cleaned[p] === '/' && p + 1 < len && cleaned[p + 1] === '>') break;
            if (cleaned[p] === '"' || cleaned[p] === "'" || cleaned[p] === '<' || cleaned[p] === '`' || cleaned[p] === '=') {
              throw new Error(
                `SVG security violation: stray quote or forbidden character in unquoted attribute "${attrName}" on <${tagName}>`,
              );
            }
            p++;
          }
          attrVal = cleaned.slice(valStart, p);
        }
      }

      validateSvgAttribute(tagName, attrName, attrVal);
    }

    // Validate <style> element bodies against CSS attacks (@import, image-set, expression, remote url, CSS escapes)
    if (localTag === 'style' && !selfClosing) {
      const closeHit = findStyleCloseTag(cleaned, p);
      if (!closeHit) {
        throw new SyntaxError('Malformed SVG XML: unclosed <style> element');
      }
      const rawBody = cleaned.slice(p, closeHit.index)
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
      assertSafeCssValue(rawBody, '<style>', true);
      p = closeHit.index + closeHit.length;
    }

    i = p;
  }

  return cleaned;
}

// ============================================================================
// Pure-JS XML Tree Parser (Zero DOMParser)
// ============================================================================

function parseXmlTagAttrs(attrStr) {
  const attrs = {};
  const len = attrStr.length;
  let p = 0;
  while (p < len) {
    while (p < len && /\s/.test(attrStr[p])) p++;
    if (p >= len) break;
    const nameStart = p;
    while (p < len && /[a-zA-Z0-9_.:-]/.test(attrStr[p])) p++;
    const key = attrStr.slice(nameStart, p).toLowerCase();
    if (!key) {
      p++;
      continue;
    }
    while (p < len && /\s/.test(attrStr[p])) p++;
    if (p < len && attrStr[p] === '=') {
      p++;
      while (p < len && /\s/.test(attrStr[p])) p++;
      let rawVal = '';
      if (p < len && (attrStr[p] === '"' || attrStr[p] === "'")) {
        const q = attrStr[p++];
        const valStart = p;
        while (p < len && attrStr[p] !== q) p++;
        rawVal = attrStr.slice(valStart, p);
        if (p < len) p++;
      } else {
        const valStart = p;
        while (p < len && !/\s/.test(attrStr[p])) p++;
        rawVal = attrStr.slice(valStart, p);
      }
      attrs[key] = decodeBasicXmlEntities(rawVal);
    }
  }
  return attrs;
}

function parseXmlTree(xml, maxNodes = DEFAULT_MAX_NODES, maxDepth = DEFAULT_MAX_DEPTH) {
  const root = { tag: '#document', attrs: {}, children: [] };
  const stack = [root];
  let nodeCount = 0;

  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    // Closing tag </tag>
    if (xml[i + 1] === '/') {
      const gt = xml.indexOf('>', i + 2);
      if (gt === -1) {
        throw new SyntaxError('Malformed SVG XML: unclosed closing tag');
      }
      const closeTagRaw = xml.slice(i + 2, gt).trim().toLowerCase();
      const closeTag = closeTagRaw.includes(':') ? closeTagRaw.split(':').pop() : closeTagRaw;
      if (stack.length <= 1) {
        throw new SyntaxError(`Malformed SVG XML: unexpected trailing closing tag </${closeTag}>`);
      }
      const top = stack[stack.length - 1];
      if (top.tag !== closeTag) {
        throw new SyntaxError(`Malformed SVG XML: mismatched closing tag </${closeTag}>, expected </${top.tag}>`);
      }
      stack.pop();
      i = gt + 1;
      continue;
    }

    // Skip CDATA if present
    if (xml.startsWith('<![CDATA[', i)) {
      const endCd = xml.indexOf(']]>', i + 9);
      if (endCd === -1) throw new SyntaxError('Malformed SVG XML: unclosed CDATA section');
      i = endCd + 3;
      continue;
    }

    // Opening or self-closing tag
    let j = i + 1;
    while (j < len && /[a-zA-Z0-9_.:-]/.test(xml[j])) j++;
    const tagRaw = xml.slice(i + 1, j);
    if (!tagRaw) {
      throw new SyntaxError(`Malformed SVG XML: unexpected "<" near "${xml.slice(i, i + 20)}"`);
    }
    const tagFull = tagRaw.toLowerCase();
    const tag = tagFull.includes(':') ? tagFull.split(':').pop() : tagFull;
    if (FORBIDDEN_TAGS.has(tag)) {
      throw new Error(`SVG security violation: forbidden element <${tag}> is disallowed`);
    }

    // Scan until '>' respecting single & double quotes
    let quote = null;
    let k = j;
    while (k < len) {
      const ch = xml[k];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      k++;
    }
    if (k >= len || xml[k] !== '>') {
      throw new SyntaxError(`Malformed SVG XML: unclosed start tag <${tagRaw}>`);
    }

    let attrRegion = xml.slice(j, k);
    let selfClosing = false;
    if (attrRegion.trimEnd().endsWith('/')) {
      selfClosing = true;
      attrRegion = attrRegion.trimEnd().slice(0, -1);
    }

    nodeCount += 1;
    if (nodeCount > maxNodes) {
      throw new RangeError(`SVG document exceeds maxNodes limit (${maxNodes})`);
    }
    // Depth of this element (root <svg> is depth 1)
    if (stack.length > maxDepth) {
      throw new RangeError(`SVG document exceeds maxDepth limit (${maxDepth})`);
    }

    const attrs = parseXmlTagAttrs(attrRegion);
    const elem = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(elem);

    if (!selfClosing) {
      if (tag === 'style') {
        const closeHit = findStyleCloseTag(xml, k + 1);
        if (!closeHit) {
          throw new SyntaxError('Malformed SVG XML: unclosed <style> tag');
        }
        i = closeHit.index + closeHit.length;
        continue;
      }
      stack.push(elem);
    }
    i = k + 1;
  }

  if (stack.length > 1) {
    throw new SyntaxError(`Malformed SVG XML: unclosed tag <${stack[stack.length - 1].tag}>`);
  }

  return root;
}

// ============================================================================
// SVG 1.1 Transform List Parser
// ============================================================================

function parseSvgNumberList(raw, strict = false) {
  const src = String(raw ?? '').trim();
  if (!src) return [];
  const nums = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let lastIndex = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (strict) {
      const gap = src.slice(lastIndex, m.index);
      if (/[^\s,]/.test(gap)) {
        throw new RangeError(`Non-finite numeric argument in SVG value "${src.slice(0, 40)}"`);
      }
    }
    const n = Number(m[0]);
    if (!Number.isFinite(n)) {
      if (strict) throw new RangeError(`Non-finite numeric argument "${m[0]}"`);
      continue;
    }
    nums.push(normZero(n));
    lastIndex = re.lastIndex;
  }
  if (strict && /[^\s,]/.test(src.slice(lastIndex))) {
    throw new RangeError(`Non-finite numeric argument in SVG value "${src.slice(0, 40)}"`);
  }
  return nums;
}

/**
 * Parse an SVG 1.1 `transform="..."` attribute into a 6-element affine matrix `[a, b, c, d, e, f]`.
 * Supports matrix, translate, scale, rotate(deg[,cx,cy]), skewX, skewY.
 */
export function parseSvgTransform(transformStr) {
  if (transformStr === null || transformStr === undefined) {
    return [...IDENTITY_MATRIX];
  }
  if (typeof transformStr !== 'string') {
    throw new TypeError(`parseSvgTransform requires a string, got ${typeof transformStr}`);
  }
  const src = transformStr.trim();
  if (!src) return [...IDENTITY_MATRIX];

  let mat = [...IDENTITY_MATRIX];
  let idx = 0;
  const len = src.length;

  while (idx < len) {
    while (idx < len && /[\s,]/.test(src[idx])) idx++;
    if (idx >= len) break;

    const rest = src.slice(idx);
    const fnMatch = /^([a-zA-Z]+)\s*\(([^)]*)\)/.exec(rest);
    if (!fnMatch) {
      throw new SyntaxError(`Invalid SVG transform syntax near "${rest.slice(0, 32)}"`);
    }
    const fnName = fnMatch[1];
    const argsRaw = fnMatch[2].trim();
    const nums = parseSvgNumberList(argsRaw, true);

    if (nums.some((n) => !Number.isFinite(n))) {
      throw new RangeError(`Non-finite numeric argument in SVG transform "${fnMatch[0]}"`);
    }

    let tMat;
    if (fnName === 'matrix') {
      if (nums.length !== 6) {
        throw new RangeError(`SVG transform matrix() requires 6 arguments, got ${nums.length}`);
      }
      tMat = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fnName === 'translate') {
      if (nums.length < 1 || nums.length > 2) {
        throw new RangeError(`SVG transform translate() requires 1 or 2 arguments, got ${nums.length}`);
      }
      tMat = [1, 0, 0, 1, nums[0], nums.length === 2 ? nums[1] : 0];
    } else if (fnName === 'scale') {
      if (nums.length < 1 || nums.length > 2) {
        throw new RangeError(`SVG transform scale() requires 1 or 2 arguments, got ${nums.length}`);
      }
      const sx = nums[0];
      const sy = nums.length === 2 ? nums[1] : sx;
      tMat = [sx, 0, 0, sy, 0, 0];
    } else if (fnName === 'rotate') {
      if (nums.length !== 1 && nums.length !== 3) {
        throw new RangeError(`SVG transform rotate() requires 1 or 3 arguments, got ${nums.length}`);
      }
      const rad = (nums[0] * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      if (nums.length === 3) {
        const cx = nums[1];
        const cy = nums[2];
        const toOrigin = [1, 0, 0, 1, -cx, -cy];
        const rot = [c, s, -s, c, 0, 0];
        const back = [1, 0, 0, 1, cx, cy];
        tMat = mulMatrix(mulMatrix(back, rot), toOrigin);
      } else {
        tMat = [c, s, -s, c, 0, 0];
      }
    } else if (fnName === 'skewX') {
      if (nums.length !== 1) {
        throw new RangeError(`SVG transform skewX() requires 1 argument, got ${nums.length}`);
      }
      const t = Math.tan((nums[0] * Math.PI) / 180);
      if (!Number.isFinite(t)) throw new RangeError(`SVG transform skewX(${nums[0]}) is singular`);
      tMat = [1, 0, t, 1, 0, 0];
    } else if (fnName === 'skewY') {
      if (nums.length !== 1) {
        throw new RangeError(`SVG transform skewY() requires 1 argument, got ${nums.length}`);
      }
      const t = Math.tan((nums[0] * Math.PI) / 180);
      if (!Number.isFinite(t)) throw new RangeError(`SVG transform skewY(${nums[0]}) is singular`);
      tMat = [1, t, 0, 1, 0, 0];
    } else {
      throw new SyntaxError(`Unsupported SVG transform function "${fnName}"`);
    }

    mat = mulMatrix(mat, tMat);
    idx += fnMatch[0].length;
  }

  return mat.map(normZero);
}

// ============================================================================
// Inline Style, Presentation Cascade, Gradient & Shape Converters
// ============================================================================

function parseInlineStyle(styleStr) {
  const out = {};
  if (typeof styleStr !== 'string' || !styleStr.trim()) return out;
  const decls = styleStr.split(';');
  for (let i = 0; i < decls.length; i++) {
    const part = decls[i].trim();
    if (!part) continue;
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim();
    if (prop && val) out[prop] = val;
  }
  return out;
}

function getEffectiveAttr(attrs, styleMap, name) {
  if (styleMap && Object.hasOwn(styleMap, name)) return styleMap[name];
  if (attrs && Object.hasOwn(attrs, name)) return attrs[name];
  return undefined;
}

const CSS_UNIT_TO_PX = Object.freeze({
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
});

function parseSvgLength(raw, fallback = 0, percentBasis = null) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim();
  if (!s) return fallback;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(px|pt|pc|in|cm|mm|%)?$/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return fallback;
    const unit = (m[2] || '').toLowerCase();
    if (unit === '%') {
      if (percentBasis === null || percentBasis === undefined) return fallback;
      return normZero((n / 100) * percentBasis);
    }
    const mult = unit ? (CSS_UNIT_TO_PX[unit] ?? 1) : 1;
    return normZero(n * mult);
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? normZero(n) : fallback;
}

function parseSvgNumber(raw, fallback = 0) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = parseFloat(String(raw).trim());
  return Number.isFinite(n) ? normZero(n) : fallback;
}

function parseSvgCoord(raw, fallback, isPercentRelative = true, percentBasis = null) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim();
  if (s.endsWith('%')) {
    const n = parseFloat(s.slice(0, -1));
    if (!Number.isFinite(n)) return fallback;
    if (isPercentRelative) return normZero(n / 100);
    if (percentBasis !== null && percentBasis !== undefined) {
      return normZero((n / 100) * percentBasis);
    }
    return normZero(n);
  }
  return parseSvgLength(s, fallback, percentBasis);
}

function parseDashArray(raw) {
  if (raw === undefined || raw === null) return undefined;
  const s = String(raw).trim().toLowerCase();
  if (!s || s === 'none') return [];
  const tokens = s.split(/[\s,]+/).filter(Boolean);
  const nums = tokens.map((t) => parseSvgLength(t, NaN, null));
  if (nums.length === 0 || nums.some((n) => !Number.isFinite(n) || n < 0)) return [];
  return nums;
}

function resolveInheritedStyle(parentStyle, attrs) {
  const styleMap = parseInlineStyle(attrs.style);
  const next = { ...parentStyle };

  const display = getEffectiveAttr(attrs, styleMap, 'display');
  if (display !== undefined && display.toLowerCase() === 'none') {
    next.displayNone = true;
  }

  const vis = getEffectiveAttr(attrs, styleMap, 'visibility');
  if (vis !== undefined) {
    const vLow = vis.toLowerCase();
    if (vLow !== 'inherit') {
      next.visible = !(vLow === 'hidden' || vLow === 'collapse');
    }
  }

  const colorVal = getEffectiveAttr(attrs, styleMap, 'color');
  if (colorVal !== undefined && colorVal.toLowerCase() !== 'inherit') {
    next.color = colorVal;
  }

  const fillVal = getEffectiveAttr(attrs, styleMap, 'fill');
  if (fillVal !== undefined && fillVal.toLowerCase() !== 'inherit') {
    next.fill = fillVal;
  }

  const strokeVal = getEffectiveAttr(attrs, styleMap, 'stroke');
  if (strokeVal !== undefined && strokeVal.toLowerCase() !== 'inherit') {
    next.stroke = strokeVal;
  }

  const swVal = getEffectiveAttr(attrs, styleMap, 'stroke-width');
  if (swVal !== undefined && swVal.toLowerCase() !== 'inherit') {
    const n = parseSvgLength(swVal, next.strokeWidth, null);
    if (n >= 0) next.strokeWidth = n;
  }

  const opVal = getEffectiveAttr(attrs, styleMap, 'opacity');
  if (opVal !== undefined && opVal.toLowerCase() !== 'inherit') {
    const n = parseSvgNumber(opVal, 1);
    next.opacity = clamp(next.opacity * clamp(n, 0, 1), 0, 1);
  }

  const fopVal = getEffectiveAttr(attrs, styleMap, 'fill-opacity');
  if (fopVal !== undefined && fopVal.toLowerCase() !== 'inherit') {
    next.fillOpacity = clamp(parseSvgNumber(fopVal, next.fillOpacity), 0, 1);
  }

  const sopVal = getEffectiveAttr(attrs, styleMap, 'stroke-opacity');
  if (sopVal !== undefined && sopVal.toLowerCase() !== 'inherit') {
    next.strokeOpacity = clamp(parseSvgNumber(sopVal, next.strokeOpacity), 0, 1);
  }

  const capVal = getEffectiveAttr(attrs, styleMap, 'stroke-linecap');
  if (capVal !== undefined && VALID_LINE_CAPS.has(capVal.toLowerCase())) {
    next.lineCap = capVal.toLowerCase();
  }

  const joinVal = getEffectiveAttr(attrs, styleMap, 'stroke-linejoin');
  if (joinVal !== undefined && VALID_LINE_JOINS.has(joinVal.toLowerCase())) {
    next.lineJoin = joinVal.toLowerCase();
  }

  const ruleVal = getEffectiveAttr(attrs, styleMap, 'fill-rule');
  if (ruleVal !== undefined && VALID_FILL_RULES.has(ruleVal.toLowerCase())) {
    next.fillRule = ruleVal.toLowerCase();
  }

  const dashVal = getEffectiveAttr(attrs, styleMap, 'stroke-dasharray');
  if (dashVal !== undefined && dashVal.toLowerCase() !== 'inherit') {
    const parsedDash = parseDashArray(dashVal);
    if (parsedDash !== undefined) next.lineDash = parsedDash;
  }

  const dashOffVal = getEffectiveAttr(attrs, styleMap, 'stroke-dashoffset');
  if (dashOffVal !== undefined && dashOffVal.toLowerCase() !== 'inherit') {
    next.lineDashOffset = parseSvgLength(dashOffVal, next.lineDashOffset, null);
  }

  return next;
}

function buildEllipseBeziers(cx, cy, rx, ry) {
  if (!(rx > 0) || !(ry > 0)) return [];
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    [{ x: cx + rx, y: cy }, { x: cx + rx, y: cy + ky }, { x: cx + kx, y: cy + ry }, { x: cx, y: cy + ry }],
    [{ x: cx, y: cy + ry }, { x: cx - kx, y: cy + ry }, { x: cx - rx, y: cy + ky }, { x: cx - rx, y: cy }],
    [{ x: cx - rx, y: cy }, { x: cx - rx, y: cy - ky }, { x: cx - kx, y: cy - ry }, { x: cx, y: cy - ry }],
    [{ x: cx, y: cy - ry }, { x: cx + kx, y: cy - ry }, { x: cx + rx, y: cy - ky }, { x: cx + rx, y: cy }],
  ];
}

function lineSeg(a, b) {
  return [
    { x: a.x, y: a.y },
    { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
    { x: a.x + (2 * (b.x - a.x)) / 3, y: a.y + (2 * (b.y - a.y)) / 3 },
    { x: b.x, y: b.y },
  ];
}

function buildRectBeziers(x, y, w, h, rxIn, ryIn) {
  if (!(w > 0) || !(h > 0)) return [];
  let rx = rxIn;
  let ry = ryIn;
  if (rx !== undefined && ry === undefined) ry = rx;
  if (ry !== undefined && rx === undefined) rx = ry;
  rx = clamp(rx ?? 0, 0, w * 0.5);
  ry = clamp(ry ?? 0, 0, h * 0.5);

  if (rx <= 1e-7 || ry <= 1e-7) {
    const p0 = { x, y };
    const p1 = { x: x + w, y };
    const p2 = { x: x + w, y: y + h };
    const p3 = { x, y: y + h };
    return [lineSeg(p0, p1), lineSeg(p1, p2), lineSeg(p2, p3), lineSeg(p3, p0)];
  }

  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  const segs = [];

  if (w > 2 * rx + 1e-7) segs.push(lineSeg({ x: x + rx, y }, { x: x + w - rx, y }));
  segs.push([
    { x: x + w - rx, y },
    { x: x + w - rx + kx, y },
    { x: x + w, y: y + ry - ky },
    { x: x + w, y: y + ry },
  ]);
  if (h > 2 * ry + 1e-7) segs.push(lineSeg({ x: x + w, y: y + ry }, { x: x + w, y: y + h - ry }));
  segs.push([
    { x: x + w, y: y + h - ry },
    { x: x + w, y: y + h - ry + ky },
    { x: x + w - rx + kx, y: y + h },
    { x: x + w - rx, y: y + h },
  ]);
  if (w > 2 * rx + 1e-7) segs.push(lineSeg({ x: x + w - rx, y: y + h }, { x: x + rx, y: y + h }));
  segs.push([
    { x: x + rx, y: y + h },
    { x: x + rx - kx, y: y + h },
    { x, y: y + h - ry + ky },
    { x, y: y + h - ry },
  ]);
  if (h > 2 * ry + 1e-7) segs.push(lineSeg({ x, y: y + h - ry }, { x, y: y + ry }));
  segs.push([
    { x, y: y + ry },
    { x, y: y + ry - ky },
    { x: x + rx - kx, y },
    { x: x + rx, y },
  ]);
  return segs;
}

function parsePointsAttr(raw) {
  const nums = parseSvgNumberList(raw, false);
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: normZero(nums[i]), y: normZero(nums[i + 1]) });
  }
  return pts;
}

function shapeElementToGeometry(elem) {
  const { tag, attrs } = elem;
  if (tag === 'path') {
    if (!attrs.d) return null;
    const parsed = parseSvgPath(attrs.d);
    if (parsed.segments.length === 0) return null;
    return parsed;
  }
  if (tag === 'rect') {
    const x = parseSvgLength(attrs.x, 0);
    const y = parseSvgLength(attrs.y, 0);
    const w = parseSvgLength(attrs.width, 0);
    const h = parseSvgLength(attrs.height, 0);
    const hasRx = attrs.rx !== undefined && String(attrs.rx).trim() !== '';
    const hasRy = attrs.ry !== undefined && String(attrs.ry).trim() !== '';
    const rx = hasRx ? parseSvgLength(attrs.rx, 0) : undefined;
    const ry = hasRy ? parseSvgLength(attrs.ry, 0) : undefined;
    const segments = buildRectBeziers(x, y, w, h, rx, ry);
    if (segments.length === 0) return null;
    return { segments, subpathBreaks: [0], closedSubpaths: [true] };
  }
  if (tag === 'circle') {
    const cx = parseSvgLength(attrs.cx, 0);
    const cy = parseSvgLength(attrs.cy, 0);
    const r = parseSvgLength(attrs.r, 0);
    const segments = buildEllipseBeziers(cx, cy, r, r);
    if (segments.length === 0) return null;
    return { segments, subpathBreaks: [0], closedSubpaths: [true] };
  }
  if (tag === 'ellipse') {
    const cx = parseSvgLength(attrs.cx, 0);
    const cy = parseSvgLength(attrs.cy, 0);
    const rx = parseSvgLength(attrs.rx, 0);
    const ry = parseSvgLength(attrs.ry, 0);
    const segments = buildEllipseBeziers(cx, cy, rx, ry);
    if (segments.length === 0) return null;
    return { segments, subpathBreaks: [0], closedSubpaths: [true] };
  }
  if (tag === 'line') {
    const x1 = parseSvgLength(attrs.x1, 0);
    const y1 = parseSvgLength(attrs.y1, 0);
    const x2 = parseSvgLength(attrs.x2, 0);
    const y2 = parseSvgLength(attrs.y2, 0);
    return {
      segments: [lineSeg({ x: x1, y: y1 }, { x: x2, y: y2 })],
      subpathBreaks: [0],
      closedSubpaths: [false],
    };
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const pts = parsePointsAttr(attrs.points);
    if (pts.length < 2) return null;
    const closed = tag === 'polygon' && pts.length >= 3;
    const segments = [];
    for (let i = 0; i < pts.length - 1; i++) {
      segments.push(lineSeg(pts[i], pts[i + 1]));
    }
    if (closed) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-6) {
        segments.push(lineSeg(last, first));
      }
    }
    return { segments, subpathBreaks: [0], closedSubpaths: [closed] };
  }
  return null;
}

function transformSegments(segments, mat) {
  return segments.map(([p0, c1, c2, p1]) => [
    transformPoint(mat, p0.x, p0.y),
    transformPoint(mat, c1.x, c1.y),
    transformPoint(mat, c2.x, c2.y),
    transformPoint(mat, p1.x, p1.y),
  ]);
}

function matrixUniformScale(mat) {
  const det = Math.abs(mat[0] * mat[3] - mat[1] * mat[2]);
  return det > 1e-12 ? Math.sqrt(det) : 1;
}

function hasNonAxisAlignedTransform(mat) {
  return (
    Math.abs(mat[1]) > 1e-9
    || Math.abs(mat[2]) > 1e-9
    || mat[0] < 0
    || mat[3] < 0
  );
}

function evalCubic1D(p0, c1, c2, p1, t) {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * c1 + 3 * mt * t * t * c2 + t * t * t * p1;
}

function cubicExtrema1D(p0, c1, c2, p1) {
  const a = -p0 + 3 * c1 - 3 * c2 + p1;
  const b = 2 * (p0 - 2 * c1 + c2);
  const c = c1 - p0;
  let min = Math.min(p0, p1);
  let max = Math.max(p0, p1);
  const checkT = (t) => {
    if (t > 0 && t < 1) {
      const v = evalCubic1D(p0, c1, c2, p1, t);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  };
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) checkT(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      checkT((-b + sq) / (2 * a));
      checkT((-b - sq) / (2 * a));
    }
  }
  return [min, max];
}

function computeSegmentsBounds(segments) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < segments.length; i++) {
    const [p0, c1, c2, p1] = segments[i];
    const [x0, x1] = cubicExtrema1D(p0.x, c1.x, c2.x, p1.x);
    const [y0, y1] = cubicExtrema1D(p0.y, c1.y, c2.y, p1.y);
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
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

const VALID_PAR_ALIGNS = new Set([
  'none',
  'xMinYMin', 'xMidYMin', 'xMaxYMin',
  'xMinYMid', 'xMidYMid', 'xMaxYMid',
  'xMinYMax', 'xMidYMax', 'xMaxYMax',
]);

function parsePreserveAspectRatio(raw, strict = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { align: 'xMidYMid', meetOrSlice: 'meet' };
  }
  const tokens = String(raw).trim().split(/\s+/).filter(Boolean);
  let idx = 0;
  if (tokens[idx] === 'defer') idx++;
  const align = tokens[idx] ?? 'xMidYMid';
  const meetOrSlice = tokens[idx + 1] ?? 'meet';
  if (
    !VALID_PAR_ALIGNS.has(align)
    || (meetOrSlice !== 'meet' && meetOrSlice !== 'slice')
    || tokens.length > idx + 2
  ) {
    if (strict) {
      throw new RangeError(`Invalid SVG preserveAspectRatio "${raw}"`);
    }
    return { align: 'xMidYMid', meetOrSlice: 'meet' };
  }
  return { align, meetOrSlice };
}

function computeAspectRatioMatrix(vbX, vbY, vbW, vbH, dstX, dstY, dstW, dstH, rawPar = 'xMidYMid meet', strict = false) {
  const { align, meetOrSlice } = parsePreserveAspectRatio(rawPar, strict);
  if (align === 'none') {
    const sx = dstW / vbW;
    const sy = dstH / vbH;
    return [
      normZero(sx), 0,
      0, normZero(sy),
      normZero(dstX - vbX * sx),
      normZero(dstY - vbY * sy),
    ];
  }
  const s = meetOrSlice === 'slice'
    ? Math.max(dstW / vbW, dstH / vbH)
    : Math.min(dstW / vbW, dstH / vbH);
  const ax = align.startsWith('xMin') ? 0 : (align.startsWith('xMax') ? 1 : 0.5);
  const ay = align.endsWith('YMin') ? 0 : (align.endsWith('YMax') ? 1 : 0.5);
  const tx = dstX + (dstW - vbW * s) * ax - vbX * s;
  const ty = dstY + (dstH - vbH * s) * ay - vbY * s;
  return [normZero(s), 0, 0, normZero(s), normZero(tx), normZero(ty)];
}

function parseGradientStopsFromElement(gradElem, currentColor) {
  const stops = [];
  for (let i = 0; i < gradElem.children.length; i++) {
    const ch = gradElem.children[i];
    if (ch.tag !== 'stop') continue;
    const st = parseInlineStyle(ch.attrs.style);
    const rawOff = getEffectiveAttr(ch.attrs, st, 'offset');
    const offset = clamp(parseSvgCoord(rawOff, 0, true), 0, 1);
    const rawColor = getEffectiveAttr(ch.attrs, st, 'stop-color') ?? '#000000';
    const rawOp = getEffectiveAttr(ch.attrs, st, 'stop-opacity');
    const stopOp = rawOp !== undefined ? clamp(parseSvgNumber(rawOp, 1), 0, 1) : 1;
    const cssColor = normalizeSvgColorString(rawColor, currentColor, stopOp) ?? '#000000';
    stops.push({ offset, color: cssColor });
  }
  return stops;
}

function resolveRawGradientSpec(gradId, gradientsById, currentColor, viewBox, stack = new Set()) {
  if (stack.has(gradId)) {
    throw new Error(`SVG security violation: cyclic gradient href "#${gradId}"`);
  }
  const elem = gradientsById.get(gradId);
  if (!elem) return null;

  stack.add(gradId);
  const hrefRaw = (elem.attrs.href ?? elem.attrs['xlink:href'] ?? '').trim();
  let parentSpec = null;
  if (hrefRaw) {
    assertSafeUriValue(hrefRaw, `<${elem.tag} href>`);
    if (hrefRaw.startsWith('#')) {
      parentSpec = resolveRawGradientSpec(hrefRaw.slice(1), gradientsById, currentColor, viewBox, stack);
    }
  }
  stack.delete(gradId);

  const ownStops = parseGradientStopsFromElement(elem, currentColor);
  const stops = ownStops.length > 0
    ? ownStops
    : (parentSpec ? parentSpec.stops.map((s) => ({ ...s })) : []);

  const unitsAttr = elem.attrs.gradientunits ?? (parentSpec ? parentSpec.units : 'objectBoundingBox');
  const units = unitsAttr === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'objectBoundingBox';
  const isObb = units === 'objectBoundingBox';
  const gradTransform = elem.attrs.gradienttransform
    ? parseSvgTransform(elem.attrs.gradienttransform)
    : (parentSpec?.gradTransform ? [...parentSpec.gradTransform] : null);

  const vbMinX = viewBox ? viewBox.minX : 0;
  const vbMinY = viewBox ? viewBox.minY : 0;
  const vbW = viewBox && viewBox.width > 0 ? viewBox.width : 100;
  const vbH = viewBox && viewBox.height > 0 ? viewBox.height : 100;
  const vbDiag = Math.hypot(vbW, vbH) / Math.SQRT2;

  if (elem.tag === 'lineargradient') {
    return {
      tag: 'lineargradient',
      units,
      gradTransform,
      stops,
      x0: parseSvgCoord(elem.attrs.x1, parentSpec?.x0 ?? 0, isObb, isObb ? null : vbW),
      y0: parseSvgCoord(elem.attrs.y1, parentSpec?.y0 ?? 0, isObb, isObb ? null : vbH),
      x1: parseSvgCoord(elem.attrs.x2, parentSpec?.x1 ?? (isObb ? 1 : vbW), isObb, isObb ? null : vbW),
      y1: parseSvgCoord(elem.attrs.y2, parentSpec?.y1 ?? 0, isObb, isObb ? null : vbH),
    };
  }

  if (elem.tag === 'radialgradient') {
    const defCx = isObb ? 0.5 : normZero(vbMinX + vbW * 0.5);
    const defCy = isObb ? 0.5 : normZero(vbMinY + vbH * 0.5);
    const defR = isObb ? 0.5 : normZero(vbDiag * 0.5);
    const cx = parseSvgCoord(elem.attrs.cx, parentSpec?.cx ?? defCx, isObb, isObb ? null : vbW);
    const cy = parseSvgCoord(elem.attrs.cy, parentSpec?.cy ?? defCy, isObb, isObb ? null : vbH);
    const r = parseSvgCoord(elem.attrs.r, parentSpec?.r ?? defR, isObb, isObb ? null : vbDiag);
    const hasFx = elem.attrs.fx !== undefined;
    const hasFy = elem.attrs.fy !== undefined;
    const fx = hasFx ? parseSvgCoord(elem.attrs.fx, cx, isObb, isObb ? null : vbW) : (parentSpec?.hasFx ? parentSpec.fx : cx);
    const fy = hasFy ? parseSvgCoord(elem.attrs.fy, cy, isObb, isObb ? null : vbH) : (parentSpec?.hasFy ? parentSpec.fy : cy);
    const fr = parseSvgCoord(elem.attrs.fr, parentSpec?.fr ?? 0, isObb, isObb ? null : vbDiag);
    return {
      tag: 'radialgradient',
      units,
      gradTransform,
      stops,
      cx,
      cy,
      r,
      fx,
      fy,
      fr,
      hasFx: hasFx || Boolean(parentSpec?.hasFx),
      hasFy: hasFy || Boolean(parentSpec?.hasFy),
    };
  }

  return null;
}

function resolveGradientDescriptor(gradId, gradientsById, fullMat, currentColor, localSegments = null, worldMat = null, viewBox = null) {
  const raw = resolveRawGradientSpec(gradId, gradientsById, currentColor, viewBox, new Set());
  if (!raw) return null;

  let stops = raw.stops;
  if (stops.length === 0) return null;
  if (stops.length === 1) {
    stops = [
      { offset: 0, color: stops[0].color },
      { offset: 1, color: stops[0].color },
    ];
  }

  const units = raw.units;
  const isObb = units === 'objectBoundingBox';
  const gradTransform = raw.gradTransform;
  const needsTransformedObb = Boolean(
    isObb && worldMat && localSegments && localSegments.length > 0 && hasNonAxisAlignedTransform(worldMat),
  );

  if (raw.tag === 'lineargradient') {
    let x0 = raw.x0;
    let y0 = raw.y0;
    let x1 = raw.x1;
    let y1 = raw.y1;

    if (!isObb) {
      const m = gradTransform ? mulMatrix(fullMat, gradTransform) : fullMat;
      const p0 = transformPoint(m, x0, y0);
      const p1 = transformPoint(m, x1, y1);
      x0 = normZero(p0.x);
      y0 = normZero(p0.y);
      x1 = normZero(p1.x);
      y1 = normZero(p1.y);
      return linearGradient({ units: 'userSpaceOnUse', x0, y0, x1, y1, stops });
    }

    if (gradTransform) {
      const p0 = transformPoint(gradTransform, x0, y0);
      const p1 = transformPoint(gradTransform, x1, y1);
      x0 = normZero(p0.x);
      y0 = normZero(p0.y);
      x1 = normZero(p1.x);
      y1 = normZero(p1.y);
    }

    if (needsTransformedObb) {
      const lb = computeSegmentsBounds(localSegments);
      if (lb.width > 1e-9 || lb.height > 1e-9) {
        const bw = lb.width > 1e-9 ? lb.width : 1;
        const bh = lb.height > 1e-9 ? lb.height : 1;
        const p0 = transformPoint(fullMat, lb.x + x0 * bw, lb.y + y0 * bh);
        const p1 = transformPoint(fullMat, lb.x + x1 * bw, lb.y + y1 * bh);
        return linearGradient({
          units: 'userSpaceOnUse',
          x0: normZero(p0.x),
          y0: normZero(p0.y),
          x1: normZero(p1.x),
          y1: normZero(p1.y),
          stops,
        });
      }
    }

    return linearGradient({ units: 'objectBoundingBox', x0, y0, x1, y1, stops });
  }

  if (raw.tag === 'radialgradient') {
    let cx = raw.cx;
    let cy = raw.cy;
    let r = raw.r;
    let fx = raw.fx;
    let fy = raw.fy;
    let fr = raw.fr;

    if (!isObb) {
      const m = gradTransform ? mulMatrix(fullMat, gradTransform) : fullMat;
      const s = matrixUniformScale(m);
      const pC = transformPoint(m, cx, cy);
      const pF = transformPoint(m, fx, fy);
      cx = normZero(pC.x);
      cy = normZero(pC.y);
      fx = normZero(pF.x);
      fy = normZero(pF.y);
      r = normZero(Math.max(1e-4, r * s));
      fr = normZero(Math.max(0, fr * s));
      return radialGradient({ units: 'userSpaceOnUse', x0: fx, y0: fy, r0: fr, x1: cx, y1: cy, r1: r, stops });
    }

    if (gradTransform) {
      const s = matrixUniformScale(gradTransform);
      const pC = transformPoint(gradTransform, cx, cy);
      const pF = transformPoint(gradTransform, fx, fy);
      cx = normZero(pC.x);
      cy = normZero(pC.y);
      fx = normZero(pF.x);
      fy = normZero(pF.y);
      r = normZero(r * s);
      fr = normZero(fr * s);
    }

    if (needsTransformedObb) {
      const lb = computeSegmentsBounds(localSegments);
      if (lb.width > 1e-9 || lb.height > 1e-9) {
        const bw = lb.width > 1e-9 ? lb.width : 1;
        const bh = lb.height > 1e-9 ? lb.height : 1;
        const bSize = Math.max(bw, bh);
        const s = matrixUniformScale(fullMat);
        const pC = transformPoint(fullMat, lb.x + cx * bw, lb.y + cy * bh);
        const pF = transformPoint(fullMat, lb.x + fx * bw, lb.y + fy * bh);
        return radialGradient({
          units: 'userSpaceOnUse',
          x0: normZero(pF.x),
          y0: normZero(pF.y),
          r0: normZero(Math.max(0, fr * bSize * s)),
          x1: normZero(pC.x),
          y1: normZero(pC.y),
          r1: normZero(Math.max(1e-4, r * bSize * s)),
          stops,
        });
      }
    }

    r = Math.max(1e-4, r);
    fr = Math.max(0, fr);
    return radialGradient({ units: 'objectBoundingBox', x0: fx, y0: fy, r0: fr, x1: cx, y1: cy, r1: r, stops });
  }

  return null;
}

function resolvePaintValue(rawPaint, currentColor, gradientsById, fullMat, localSegments = null, worldMat = null, viewBox = null) {
  if (rawPaint === null || rawPaint === undefined) return null;
  const s = String(rawPaint).trim();
  if (!s || s.toLowerCase() === 'none') return null;

  const urlMatch = /^url\(\s*(['"]?)#([^)'"]+)\1\s*\)(?:\s+(.+))?$/i.exec(s);
  if (urlMatch) {
    const gradId = urlMatch[2].trim();
    const resolved = resolveGradientDescriptor(gradId, gradientsById, fullMat, currentColor, localSegments, worldMat, viewBox);
    if (resolved) return resolved;
    const fallback = urlMatch[3] ? urlMatch[3].trim() : '';
    if (!fallback || fallback.toLowerCase() === 'none') return null;
    return normalizeSvgColorString(fallback, currentColor, 1);
  }
  return normalizeSvgColorString(s, currentColor, 1);
}

// ============================================================================
// Full SVG Document Parser
// ============================================================================

/**
 * Parse a complete SVG document string into centered/fitted VectorPath specifications & metadata.
 */
export function parseSvgDocument(svgString, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const maxNodes = resolvePositiveCap(o.maxNodes, DEFAULT_MAX_NODES, 'maxNodes');
  const maxDepth = resolvePositiveCap(o.maxDepth, DEFAULT_MAX_DEPTH, 'maxDepth');
  const maxUseDepth = resolvePositiveCap(o.maxUseDepth, DEFAULT_MAX_USE_DEPTH, 'maxUseDepth');
  const maxUseExpansions = resolvePositiveCap(o.maxUseExpansions, DEFAULT_MAX_USE_EXPANSIONS, 'maxUseExpansions');

  const sanitized = sanitizeSvgXml(svgString, { maxBytes: o.maxBytes });
  const doc = parseXmlTree(sanitized, maxNodes, maxDepth);

  // Locate root <svg> element
  const svgRoot = doc.children.find((ch) => ch.tag === 'svg');
  if (!svgRoot) {
    throw new SyntaxError('parseSvgDocument requires a root <svg> element');
  }

  // Iteratively index all IDs and gradient defs across the entire tree (stack-overflow safe)
  const elementsById = new Map();
  const gradientsById = new Map();
  const idxStack = [svgRoot];
  while (idxStack.length > 0) {
    const el = idxStack.pop();
    if (el.attrs.id) {
      elementsById.set(el.attrs.id, el);
      if (el.tag === 'lineargradient' || el.tag === 'radialgradient') {
        gradientsById.set(el.attrs.id, el);
      }
    }
    for (let i = el.children.length - 1; i >= 0; i--) {
      idxStack.push(el.children[i]);
    }
  }

  // Resolve viewBox / intrinsic size (ignore % on root <svg width/height> when viewBox is absent)
  let viewBox = null;
  if (svgRoot.attrs.viewbox) {
    const parts = svgRoot.attrs.viewbox.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) {
      throw new SyntaxError(`Invalid SVG viewBox "${svgRoot.attrs.viewbox}"`);
    }
    viewBox = { minX: normZero(parts[0]), minY: normZero(parts[1]), width: normZero(parts[2]), height: normZero(parts[3]) };
  } else {
    const wAttr = parseSvgLength(svgRoot.attrs.width, 0, null);
    const hAttr = parseSvgLength(svgRoot.attrs.height, 0, null);
    if (wAttr > 0 && hAttr > 0) {
      viewBox = { minX: 0, minY: 0, width: wAttr, height: hAttr };
    }
  }

  const baseStyle = {
    fill: '#000000',
    stroke: null,
    strokeWidth: 1,
    opacity: 1,
    fillOpacity: 1,
    strokeOpacity: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    fillRule: 'nonzero',
    lineDash: [],
    lineDashOffset: 0,
    color: PALETTE.ink,
    displayNone: false,
    visible: true,
  };

  // First pass: iteratively walk SVG tree collecting raw shapes in SVG coordinate space
  const rawShapes = [];
  let useExpansionCount = 0;

  const walkStack = [{
    el: svgRoot,
    parentMat: [...IDENTITY_MATRIX],
    parentStyle: baseStyle,
    useStack: new Set(),
    inheritedSvgId: null,
    overrideSvgId: null,
    vpW: viewBox ? viewBox.width : null,
    vpH: viewBox ? viewBox.height : null,
  }];

  while (walkStack.length > 0) {
    const frame = walkStack.pop();
    const { el, parentMat, parentStyle, useStack, inheritedSvgId, overrideSvgId, vpW, vpH } = frame;

    if (IGNORED_SUBTREE_TAGS.has(el.tag)) continue;
    if (el.tag === 'defs' || el.tag === 'lineargradient' || el.tag === 'radialgradient' || el.tag === 'symbol') {
      continue;
    }

    const style = resolveInheritedStyle(parentStyle, el.attrs);
    if (style.displayNone) continue;

    const localMat = el.attrs.transform ? parseSvgTransform(el.attrs.transform) : [...IDENTITY_MATRIX];
    let worldMat = mulMatrix(parentMat, localMat);

    if (el.tag === 'use') {
      const href = (el.attrs.href ?? el.attrs['xlink:href'] ?? '').trim();
      if (!href) continue;
      assertSafeUriValue(href, '<use href>');
      if (!href.startsWith('#')) {
        throw new Error(`SVG security violation: <use> must reference a local #id, got "${href.slice(0, 60)}"`);
      }
      const refId = href.slice(1);
      if (useStack.has(refId)) {
        throw new Error(`SVG security violation: cyclic <use> reference detected ("#${refId}")`);
      }
      if (useStack.size >= maxUseDepth) {
        throw new RangeError(`SVG <use> nesting depth exceeds maxUseDepth (${maxUseDepth})`);
      }
      useExpansionCount += 1;
      if (useExpansionCount > maxUseExpansions) {
        throw new RangeError(`SVG <use> expansion count exceeds maxUseExpansions (${maxUseExpansions})`);
      }

      const target = elementsById.get(refId);
      if (!target) continue;

      const ux = parseSvgLength(el.attrs.x, 0, vpW);
      const uy = parseSvgLength(el.attrs.y, 0, vpH);
      if (ux !== 0 || uy !== 0) {
        worldMat = mulMatrix(worldMat, [1, 0, 0, 1, ux, uy]);
      }

      const nextStack = new Set(useStack);
      nextStack.add(refId);
      const outermostId = overrideSvgId ?? el.attrs.id ?? null;
      const useId = outermostId ?? inheritedSvgId ?? refId;

      if (target.tag === 'symbol' || target.tag === 'g' || target.tag === 'svg') {
        const targetStyle = resolveInheritedStyle(style, target.attrs);
        if (targetStyle.displayNone) continue;
        const targetT = target.attrs.transform ? parseSvgTransform(target.attrs.transform) : [...IDENTITY_MATRIX];
        let targetMat = mulMatrix(worldMat, targetT);
        let childVpW = vpW;
        let childVpH = vpH;

        // Apply <symbol> / nested <svg> viewBox + preserveAspectRatio mapping into <use width/height>
        if ((target.tag === 'symbol' || target.tag === 'svg') && target.attrs.viewbox) {
          const vbParts = parseSvgNumberList(target.attrs.viewbox, false);
          if (vbParts.length === 4 && vbParts[2] > 0 && vbParts[3] > 0) {
            const [vbX, vbY, vbW, vbH] = vbParts;
            childVpW = vbW;
            childVpH = vbH;
            const useW = parseSvgLength(el.attrs.width ?? target.attrs.width, 0, vpW);
            const useH = parseSvgLength(el.attrs.height ?? target.attrs.height, 0, vpH);
            if (useW > 0 && useH > 0) {
              const parMat = computeAspectRatioMatrix(
                vbX, vbY, vbW, vbH,
                0, 0, useW, useH,
                target.attrs.preserveaspectratio,
              );
              targetMat = mulMatrix(targetMat, parMat);
            } else if (vbX !== 0 || vbY !== 0) {
              targetMat = mulMatrix(targetMat, [1, 0, 0, 1, -vbX, -vbY]);
            }
          }
        }

        for (let i = target.children.length - 1; i >= 0; i--) {
          walkStack.push({
            el: target.children[i],
            parentMat: targetMat,
            parentStyle: targetStyle,
            useStack: nextStack,
            inheritedSvgId: useId,
            overrideSvgId: null,
            vpW: childVpW,
            vpH: childVpH,
          });
        }
      } else {
        // Direct leaf shape or chained <use>: preserve outermost <use id>
        walkStack.push({
          el: target,
          parentMat: worldMat,
          parentStyle: style,
          useStack: nextStack,
          inheritedSvgId: useId,
          overrideSvgId: outermostId,
          vpW,
          vpH,
        });
      }
      continue;
    }

    if (el.tag === 'svg' || el.tag === 'g' || el.tag === 'a') {
      let nextVpW = vpW;
      let nextVpH = vpH;
      // Apply x, y, width, height, viewBox, preserveAspectRatio viewport mapping on direct nested <svg>
      if (el.tag === 'svg' && el !== svgRoot) {
        const nx = parseSvgLength(el.attrs.x, 0, vpW);
        const ny = parseSvgLength(el.attrs.y, 0, vpH);
        const hasW = el.attrs.width !== undefined && String(el.attrs.width).trim() !== '';
        const hasH = el.attrs.height !== undefined && String(el.attrs.height).trim() !== '';
        const nw = hasW ? parseSvgLength(el.attrs.width, 0, vpW) : (vpW ?? 0);
        const nh = hasH ? parseSvgLength(el.attrs.height, 0, vpH) : (vpH ?? 0);
        if (nw > 0) nextVpW = nw;
        if (nh > 0) nextVpH = nh;
        if (el.attrs.viewbox) {
          const vbParts = parseSvgNumberList(el.attrs.viewbox, false);
          if (vbParts.length === 4 && vbParts[2] > 0 && vbParts[3] > 0) {
            const [vbX, vbY, vbW, vbH] = vbParts;
            nextVpW = vbW;
            nextVpH = vbH;
            if (nw > 0 && nh > 0) {
              const vpMat = computeAspectRatioMatrix(
                vbX, vbY, vbW, vbH,
                nx, ny, nw, nh,
                el.attrs.preserveaspectratio,
              );
              worldMat = mulMatrix(worldMat, vpMat);
            } else if (nx !== 0 || ny !== 0 || vbX !== 0 || vbY !== 0) {
              worldMat = mulMatrix(worldMat, [1, 0, 0, 1, nx - vbX, ny - vbY]);
            }
          } else if (nx !== 0 || ny !== 0) {
            worldMat = mulMatrix(worldMat, [1, 0, 0, 1, nx, ny]);
          }
        } else if (nx !== 0 || ny !== 0) {
          worldMat = mulMatrix(worldMat, [1, 0, 0, 1, nx, ny]);
        }
      }

      const groupId = el.attrs.id ?? inheritedSvgId;
      for (let i = el.children.length - 1; i >= 0; i--) {
        walkStack.push({
          el: el.children[i],
          parentMat: worldMat,
          parentStyle: style,
          useStack,
          inheritedSvgId: groupId,
          overrideSvgId: null,
          vpW: nextVpW,
          vpH: nextVpH,
        });
      }
      continue;
    }

    const geom = shapeElementToGeometry(el);
    if (!geom || geom.segments.length === 0) continue;
    if (!style.visible) continue;

    rawShapes.push({
      tag: el.tag,
      svgId: overrideSvgId ?? el.attrs.id ?? inheritedSvgId ?? null,
      geom,
      worldMat,
      style,
    });
  }

  // If viewBox was absent, derive from raw transformed geometry bounds
  if (!viewBox) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sh of rawShapes) {
      const segs = transformSegments(sh.geom.segments, sh.worldMat);
      for (const seg of segs) {
        for (const p of seg) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(minY) && (maxX > minX || maxY > minY)) {
      const spanW = maxX > minX ? (maxX - minX) : Math.max(1, maxY - minY);
      const spanH = maxY > minY ? (maxY - minY) : Math.max(1, maxX - minX);
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      viewBox = {
        minX: normZero(cx - spanW * 0.5),
        minY: normZero(cy - spanH * 0.5),
        width: normZero(spanW),
        height: normZero(spanH),
      };
    } else {
      viewBox = { minX: 0, minY: 0, width: 100, height: 100 };
    }
  }

  // Compute viewBox fitting & centering matrix (honoring preserveAspectRatio)
  const fitWidth = o.fitWidth ?? o.width ?? null;
  const fitHeight = o.fitHeight ?? o.height ?? null;
  const extraScale = o.scale !== undefined ? Number(o.scale) : 1;
  if (!Number.isFinite(extraScale) || extraScale <= 0) {
    throw new RangeError(`parseSvgDocument scale must be a positive finite number, got ${o.scale}`);
  }
  if (fitWidth !== null && (typeof fitWidth !== 'number' || !Number.isFinite(fitWidth) || fitWidth <= 0)) {
    throw new RangeError(`parseSvgDocument fitWidth must be > 0, got ${fitWidth}`);
  }
  if (fitHeight !== null && (typeof fitHeight !== 'number' || !Number.isFinite(fitHeight) || fitHeight <= 0)) {
    throw new RangeError(`parseSvgDocument fitHeight must be > 0, got ${fitHeight}`);
  }
  const hasExplicitParOpt = o.preserveAspectRatio !== undefined && o.preserveAspectRatio !== null;
  const rawPar = hasExplicitParOpt ? o.preserveAspectRatio : (svgRoot.attrs.preserveaspectratio ?? 'xMidYMid meet');
  // Validate explicit caller option strictly
  if (hasExplicitParOpt) {
    parsePreserveAspectRatio(rawPar, true);
  }

  const center = o.center !== false;
  let viewBoxMat;
  let totalScale;
  if (fitWidth !== null && fitHeight !== null) {
    const dstW = fitWidth * extraScale;
    const dstH = fitHeight * extraScale;
    const dstX = center ? -dstW * 0.5 : 0;
    const dstY = center ? -dstH * 0.5 : 0;
    viewBoxMat = computeAspectRatioMatrix(
      viewBox.minX, viewBox.minY, viewBox.width, viewBox.height,
      dstX, dstY, dstW, dstH,
      rawPar,
      hasExplicitParOpt,
    );
    totalScale = matrixUniformScale(viewBoxMat);
  } else {
    let fitScale = 1;
    if (fitWidth !== null) {
      fitScale = fitWidth / viewBox.width;
    } else if (fitHeight !== null) {
      fitScale = fitHeight / viewBox.height;
    }
    totalScale = fitScale * extraScale;
    const vbCenterX = center ? (viewBox.minX + viewBox.width * 0.5) : 0;
    const vbCenterY = center ? (viewBox.minY + viewBox.height * 0.5) : 0;
    viewBoxMat = [
      totalScale, 0,
      0, totalScale,
      normZero(-vbCenterX * totalScale),
      normZero(-vbCenterY * totalScale),
    ];
  }

  // Second pass: bake composed matrix into cubic Bézier coordinates and resolve gradients & paints
  const paths = rawShapes.map((sh) => {
    const fullMat = mulMatrix(viewBoxMat, sh.worldMat);
    const bakedSegments = transformSegments(sh.geom.segments, fullMat);
    const linScale = matrixUniformScale(fullMat);

    const fill = sh.tag === 'line'
      ? null
      : resolvePaintValue(sh.style.fill, sh.style.color, gradientsById, fullMat, sh.geom.segments, sh.worldMat, viewBox);
    const stroke = resolvePaintValue(sh.style.stroke, sh.style.color, gradientsById, fullMat, sh.geom.segments, sh.worldMat, viewBox);
    const strokeWidth = stroke ? normZero(Math.max(0, sh.style.strokeWidth * linScale)) : 0;
    const lineDash = Array.isArray(sh.style.lineDash) && sh.style.lineDash.length > 0
      ? sh.style.lineDash.map((d) => normZero(d * linScale))
      : [];
    const lineDashOffset = normZero(sh.style.lineDashOffset * linScale);

    return {
      svgId: sh.svgId,
      tag: sh.tag,
      segments: bakedSegments,
      subpathBreaks: [...sh.geom.subpathBreaks],
      closedSubpaths: [...sh.geom.closedSubpaths],
      fill,
      stroke,
      strokeWidth,
      opacity: sh.style.opacity,
      fillOpacity: sh.style.fillOpacity,
      strokeOpacity: sh.style.strokeOpacity,
      fillRule: sh.style.fillRule,
      lineCap: sh.style.lineCap,
      lineJoin: sh.style.lineJoin,
      lineDash,
      lineDashOffset,
    };
  });

  return {
    viewBox,
    scale: totalScale,
    paths,
  };
}

// ============================================================================
// SvgMobject Class (extends Group — Individually Animatable VectorPath Tree)
// ============================================================================

export class SvgMobject extends Group {
  constructor(svgStringOrOpts, maybeOpts = {}) {
    let svgString = null;
    let opts = {};

    if (typeof svgStringOrOpts === 'string') {
      svgString = svgStringOrOpts;
      opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    } else if (svgStringOrOpts && typeof svgStringOrOpts === 'object' && !Array.isArray(svgStringOrOpts)) {
      opts = svgStringOrOpts;
      svgString = opts.svg ?? opts.source ?? null;
    } else {
      throw new TypeError('SvgMobject requires an SVG string or options object { svg, ... }');
    }

    const {
      svg: _svg,
      source: _src,
      fitWidth,
      fitHeight,
      width,
      height,
      scale: svgScale,
      center,
      preserveAspectRatio,
      maxNodes,
      maxDepth,
      maxUseDepth,
      maxUseExpansions,
      maxBytes,
      _skipParse,
      ...nodeOpts
    } = opts;

    super({ idPrefix: 'svg_mobject', ...nodeOpts });

    this._svgSource = typeof svgString === 'string' ? svgString : '';
    this._viewBox = { minX: 0, minY: 0, width: 0, height: 0 };
    this._svgIdMap = new Map();

    if (_skipParse === true) {
      return;
    }

    if (typeof svgString !== 'string' || svgString.trim().length === 0) {
      throw new TypeError('SvgMobject requires a non-empty SVG XML string');
    }

    const parsed = parseSvgDocument(svgString, {
      fitWidth,
      fitHeight,
      width,
      height,
      scale: svgScale,
      center,
      preserveAspectRatio,
      maxNodes,
      maxDepth,
      maxUseDepth,
      maxUseExpansions,
      maxBytes,
    });

    this._viewBox = { ...parsed.viewBox };

    for (let i = 0; i < parsed.paths.length; i++) {
      const spec = parsed.paths[i];
      const vp = new VectorPath({
        segments: spec.segments,
        subpathBreaks: spec.subpathBreaks,
        closedSubpaths: spec.closedSubpaths,
        fill: spec.fill,
        stroke: spec.stroke,
        strokeWidth: spec.strokeWidth,
        opacity: spec.opacity,
        fillOpacity: spec.fillOpacity,
        strokeOpacity: spec.strokeOpacity,
        fillRule: spec.fillRule,
        lineCap: spec.lineCap,
        lineJoin: spec.lineJoin,
        lineDash: spec.lineDash,
        lineDashOffset: spec.lineDashOffset,
        meta: {
          svgId: spec.svgId,
          svgTag: spec.tag,
        },
      });
      vp.svgId = spec.svgId;
      vp.svgTag = spec.tag;
      this.add(vp);
      if (spec.svgId && !this._svgIdMap.has(spec.svgId)) {
        this._svgIdMap.set(spec.svgId, vp);
      }
    }
  }

  _rebuildSvgIdMap() {
    this._svgIdMap = new Map();
    for (let i = 0; i < this.children.length; i++) {
      const ch = this.children[i];
      if (!ch) continue;
      const sid = ch.svgId ?? ch.meta?.svgId ?? null;
      const stag = ch.svgTag ?? ch.meta?.svgTag ?? null;
      ch.svgId = sid;
      ch.svgTag = stag;
      if (sid && !this._svgIdMap.has(sid)) {
        this._svgIdMap.set(sid, ch);
      }
    }
  }

  /**
   * Return all leaf VectorPath children in document paint order.
   */
  getPaths() {
    return this.children.filter((ch) => ch instanceof VectorPath);
  }

  /**
   * Lookup a leaf VectorPath by original SVG `id` string or 0-based numeric index.
   */
  getPath(idOrIndex) {
    if (typeof idOrIndex === 'number') {
      const paths = this.getPaths();
      if (!Number.isInteger(idOrIndex) || idOrIndex < 0 || idOrIndex >= paths.length) {
        return null;
      }
      return paths[idOrIndex] ?? null;
    }
    if (typeof idOrIndex === 'string') {
      if (this._svgIdMap.has(idOrIndex)) {
        return this._svgIdMap.get(idOrIndex);
      }
      for (let i = 0; i < this.children.length; i++) {
        const ch = this.children[i];
        if (ch && (ch.svgId === idOrIndex || ch.meta?.svgId === idOrIndex || ch.id === idOrIndex)) {
          return ch;
        }
      }
      return null;
    }
    return null;
  }

  /**
   * Return a copy of the parsed SVG viewBox `{ minX, minY, width, height }`.
   */
  getViewBox() {
    return { ...this._viewBox };
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new SvgMobject({
      _skipParse: true,
      x: this.x,
      y: this.y,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      rotation: this.rotation,
      opacity: this.opacity,
      visible: this.visible,
      parallax: this.parallax,
      zIndex: this.zIndex,
      overlay: this.overlay,
      fpsStep: this.fpsStep,
      fpsPhase: this.fpsPhase,
      glowColor: this.glowColor,
      glowBlur: this.glowBlur,
      blendMode: this.blendMode,
      clipRect: this.clipRect ? deepClone(this.clipRect) : null,
      clipShape: this.clipShape ? deepClone(this.clipShape) : null,
      meta: this.meta ? deepClone(this.meta) : {},
    });
    cloned._svgSource = this._svgSource;
    cloned._viewBox = this._viewBox ? { ...this._viewBox } : { minX: 0, minY: 0, width: 0, height: 0 };
    this._finalizeCopy(cloned, safeOpts);
    cloned._rebuildSvgIdMap();
    return cloned;
  }
}
