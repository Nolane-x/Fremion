/**
 * CodeBlock — Monochrome-First Obsidian Editorial Code & Patience Diff Primitive
 *
 * - Zero-network deterministic single-pass tokenizers (`js`, `javascript`, `ts`, `typescript`, `py`, `python`, `plain`)
 * - Mandatory `.normalize('NFC')` for Vietnamese comments, strings, and identifiers
 * - `TYPOGRAPHY.mono` strictly (bundled monospace stack)
 * - Obsidian Editorial accent discipline: `<= 1` default syntax hue (`#60A5FA`), reserving 2nd hue for spotlight/diff
 * - Patience Diff (`patienceDiff`) with unique-anchor LIS + recursive gap DP LCS fallback
 * - `morphTo(timeline, nextCode, opts)` animated line transitions & `getLineBounds(lineNum)` annotation compatibility
 */

import { Node, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { normalizeNfc, segmentGraphemes } from './text-node.js';

export const CODE_LANGUAGES = Object.freeze([
  'javascript',
  'js',
  'typescript',
  'ts',
  'python',
  'py',
  'plain',
]);

export const CODE_THEMES = Object.freeze({
  obsidianEditorial: Object.freeze({
    name: 'obsidianEditorial',
    bgColor: PALETTE.bgElevated,
    borderColor: PALETTE.inkFaint,
    lineNumberColor: PALETTE.inkMuted,
    plain: PALETTE.ink,
    operator: PALETTE.ink,
    punctuation: PALETTE.inkMuted,
    comment: PALETTE.inkMuted,
    keyword: PALETTE.accentSlate,
    type: PALETTE.inkPure,
    string: PALETTE.inkPure,
    number: PALETTE.inkPure,
    diffAddColor: PALETTE.accentTeal,
    diffDelColor: PALETTE.accentCoral,
    focusBarColor: PALETTE.accentAmber,
  }),
  obsidianAmber: Object.freeze({
    name: 'obsidianAmber',
    bgColor: PALETTE.bgElevated,
    borderColor: PALETTE.inkFaint,
    lineNumberColor: PALETTE.inkMuted,
    plain: PALETTE.ink,
    operator: PALETTE.ink,
    punctuation: PALETTE.inkMuted,
    comment: PALETTE.inkMuted,
    keyword: PALETTE.accentAmber,
    type: PALETTE.inkPure,
    string: PALETTE.inkPure,
    number: PALETTE.inkPure,
    diffAddColor: PALETTE.accentTeal,
    diffDelColor: PALETTE.accentCoral,
    focusBarColor: PALETTE.accentAmber,
  }),
});

const DIFF_MODES = new Set(['phased', 'simultaneous']);
const DIFF_PHASE_SPLIT = 0.45;

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return null;
  const m = hex.trim().match(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function linearizeSrgbChannel(c255) {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb) {
  return (
    0.2126 * linearizeSrgbChannel(rgb[0])
    + 0.7152 * linearizeSrgbChannel(rgb[1])
    + 0.0722 * linearizeSrgbChannel(rgb[2])
  );
}

function compositeRgbOver(fgRgb, bgRgb, alpha) {
  const a = clamp(alpha, 0, 1);
  return [
    fgRgb[0] * a + bgRgb[0] * (1 - a),
    fgRgb[1] * a + bgRgb[1] * (1 - a),
    fgRgb[2] * a + bgRgb[2] * (1 - a),
  ];
}

export function wcagContrastRatio(fgHex, bgHex, alpha = 1) {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return 21;
  const blended = alpha < 1 ? compositeRgbOver(fg, bg, alpha) : fg;
  const l1 = relativeLuminance(blended);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function minAlphaForContrast(fgHex, bgHex, targetRatio = 4.5) {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return 0.75;
  if (wcagContrastRatio(fgHex, bgHex, 1) < targetRatio) {
    return 0.99;
  }
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    const l1 = relativeLuminance(compositeRgbOver(fg, bg, mid));
    const l2 = relativeLuminance(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    if (ratio >= targetRatio) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return Math.min(0.99, hi);
}

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false',
  'finally', 'for', 'from', 'function', 'if', 'import', 'in', 'instanceof',
  'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while',
  'with', 'yield',
]);

const TS_EXTRA_KEYWORDS = new Set([
  'abstract', 'as', 'asserts', 'declare', 'enum', 'implements', 'infer',
  'interface', 'is', 'keyof', 'module', 'namespace', 'never', 'override',
  'private', 'protected', 'public', 'readonly', 'satisfies', 'type', 'unknown',
]);

const TS_PRIMITIVE_TYPES = new Set([
  'any', 'bigint', 'boolean', 'number', 'object', 'string', 'symbol',
]);

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break',
  'case', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda',
  'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
  'while', 'with', 'yield',
]);

const JS_MULTI_OPS = [
  '>>>=', '===', '!==', '>>>', '<<=', '>>=', '**=', '&&=', '||=', '??=',
  '...', '=>', '??', '?.', '&&', '||', '**', '<<', '>>', '<=', '>=',
  '==', '!=', '++', '--', '+=', '-=', '*=', '/=', '%=',
];

const PY_MULTI_OPS = [
  '//=', '**=', '<<=', '>>=', ':=', '->', '**', '//', '<<', '>>',
  '<=', '>=', '==', '!=', '+=', '-=', '*=', '/=', '%=', '@=',
];

const SINGLE_OPS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^', '~', '?', ':']);
const PUNCTUATION_CHARS = new Set(['(', ')', '{', '}', '[', ']', ',', ';', '.']);
const IDENT_START_RE = /[A-Za-z_$\p{L}]/u;
const IDENT_CONT_RE = /[A-Za-z0-9_$\p{L}\p{M}]/u;
const PASCAL_TYPE_RE = /^[A-Z][A-Za-z0-9_]*$/;
const ZERO_WIDTH_GRAPHEME_RE = /^[\u200B-\u200D\uFEFF]+$/;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function normalizeLanguage(language) {
  const lang = String(language ?? 'js').toLowerCase();
  if (!CODE_LANGUAGES.includes(lang)) {
    throw new RangeError(`Unsupported CodeBlock language "${language}". Expected one of: ${CODE_LANGUAGES.join(', ')}`);
  }
  return lang;
}

function pushToken(tokens, type, text) {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    tokens.push({ type, text });
  }
}

function scanQuotedString(line, startIdx, quoteChar) {
  let i = startIdx + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quoteChar) {
      return i + 1;
    }
    i++;
  }
  return line.length;
}

function scanNumber(line, startIdx) {
  const n = line.length;
  let i = startIdx;
  if (line[i] === '0' && i + 1 < n) {
    const nx = line[i + 1];
    if (nx === 'x' || nx === 'X') {
      i += 2;
      while (i < n && /[0-9a-fA-F_]/.test(line[i])) i++;
      if (i < n && line[i] === 'n') i++;
      return i;
    }
    if (nx === 'b' || nx === 'B') {
      i += 2;
      while (i < n && /[01_]/.test(line[i])) i++;
      if (i < n && line[i] === 'n') i++;
      return i;
    }
    if (nx === 'o' || nx === 'O') {
      i += 2;
      while (i < n && /[0-7_]/.test(line[i])) i++;
      if (i < n && line[i] === 'n') i++;
      return i;
    }
  }

  while (i < n && /[0-9_]/.test(line[i])) i++;
  if (i < n && line[i] === '.' && i + 1 < n && /[0-9]/.test(line[i + 1])) {
    i++;
    while (i < n && /[0-9_]/.test(line[i])) i++;
  }
  if (i < n && (line[i] === 'e' || line[i] === 'E')) {
    let eIdx = i + 1;
    if (eIdx < n && (line[eIdx] === '+' || line[eIdx] === '-')) eIdx++;
    if (eIdx < n && /[0-9]/.test(line[eIdx])) {
      i = eIdx;
      while (i < n && /[0-9_]/.test(line[i])) i++;
    }
  }
  if (i < n && (line[i] === 'n' || line[i] === 'j' || line[i] === 'J')) {
    i++;
  }
  return i;
}

function matchPrefixOp(line, idx, ops) {
  for (const op of ops) {
    if (line.startsWith(op, idx)) return op;
  }
  return null;
}

function tokenizeJsTsLine(line, isTs, state) {
  const tokens = [];
  const n = line.length;
  let i = 0;

  while (i < n) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i));
        return tokens;
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2));
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    if (state.inTemplate) {
      let j = i;
      while (j < n) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '`') {
          j++;
          state.inTemplate = false;
          break;
        }
        j++;
      }
      pushToken(tokens, 'string', line.slice(i, j));
      i = j;
      continue;
    }

    const ch = line[i];

    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(line[j])) j++;
      pushToken(tokens, 'plain', line.slice(i, j));
      i = j;
      continue;
    }

    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, 'comment', line.slice(i));
      return tokens;
    }

    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i));
        state.inBlockComment = true;
        return tokens;
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = scanQuotedString(line, i, ch);
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '`') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '`') {
          j++;
          closed = true;
          break;
        }
        j++;
      }
      pushToken(tokens, 'string', line.slice(i, j));
      state.inTemplate = !closed;
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(line[i + 1]))) {
      const end = scanNumber(line, i);
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }

    if (IDENT_START_RE.test(ch)) {
      let j = i + 1;
      while (j < n && IDENT_CONT_RE.test(line[j])) j++;
      const word = line.slice(i, j);
      let type = 'plain';
      if (JS_KEYWORDS.has(word) || (isTs && TS_EXTRA_KEYWORDS.has(word))) {
        type = 'keyword';
      } else if (isTs && (TS_PRIMITIVE_TYPES.has(word) || PASCAL_TYPE_RE.test(word))) {
        type = 'type';
      } else if (PASCAL_TYPE_RE.test(word)) {
        type = 'type';
      }
      pushToken(tokens, type, word);
      i = j;
      continue;
    }

    const multi = matchPrefixOp(line, i, JS_MULTI_OPS);
    if (multi) {
      pushToken(tokens, multi === '...' ? 'punctuation' : 'operator', multi);
      i += multi.length;
      continue;
    }

    if (SINGLE_OPS.has(ch)) {
      pushToken(tokens, 'operator', ch);
      i++;
      continue;
    }

    if (PUNCTUATION_CHARS.has(ch)) {
      pushToken(tokens, 'punctuation', ch);
      i++;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i++;
  }

  return tokens;
}

function matchPyStringPrefix(line, idx) {
  const one = line[idx];
  const two = line.slice(idx, idx + 2);
  if (/^(fr|rf|br|rb)$/i.test(two) && (line[idx + 2] === '"' || line[idx + 2] === "'")) {
    return 2;
  }
  if (/^[frbu]$/i.test(one) && (line[idx + 1] === '"' || line[idx + 1] === "'")) {
    return 1;
  }
  return 0;
}

function tokenizePythonLine(line, state) {
  const tokens = [];
  const n = line.length;
  let i = 0;

  while (i < n) {
    if (state.tripleQuote) {
      const q3 = state.tripleQuote;
      let j = i;
      let closed = false;
      while (j < n) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line.startsWith(q3, j)) {
          j += 3;
          closed = true;
          break;
        }
        j++;
      }
      pushToken(tokens, 'string', line.slice(i, j));
      if (closed) state.tripleQuote = null;
      i = j;
      continue;
    }

    const ch = line[i];

    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(line[j])) j++;
      pushToken(tokens, 'plain', line.slice(i, j));
      i = j;
      continue;
    }

    if (ch === '#') {
      pushToken(tokens, 'comment', line.slice(i));
      return tokens;
    }

    const prefixLen = matchPyStringPrefix(line, i);
    const qStart = i + prefixLen;
    if (prefixLen > 0 || ch === '"' || ch === "'") {
      const q = line[qStart];
      const q3 = q + q + q;
      if (line.startsWith(q3, qStart)) {
        let j = qStart + 3;
        let closed = false;
        while (j < n) {
          if (line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line.startsWith(q3, j)) {
            j += 3;
            closed = true;
            break;
          }
          j++;
        }
        pushToken(tokens, 'string', line.slice(i, j));
        if (!closed) state.tripleQuote = q3;
        i = j;
        continue;
      }
      const end = scanQuotedString(line, qStart, q);
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '@') {
      const multiAt = matchPrefixOp(line, i, PY_MULTI_OPS);
      if (multiAt) {
        pushToken(tokens, 'operator', multiAt);
        i += multiAt.length;
        continue;
      }
      if (i + 1 < n && IDENT_START_RE.test(line[i + 1])) {
        let j = i + 1;
        while (j < n && (IDENT_CONT_RE.test(line[j]) || line[j] === '.')) j++;
        pushToken(tokens, 'type', line.slice(i, j));
        i = j;
        continue;
      }
      pushToken(tokens, 'operator', '@');
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(line[i + 1]))) {
      const end = scanNumber(line, i);
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }

    if (IDENT_START_RE.test(ch)) {
      let j = i + 1;
      while (j < n && IDENT_CONT_RE.test(line[j])) j++;
      const word = line.slice(i, j);
      let type = 'plain';
      if (PY_KEYWORDS.has(word)) {
        type = 'keyword';
      } else if (PASCAL_TYPE_RE.test(word)) {
        type = 'type';
      }
      pushToken(tokens, type, word);
      i = j;
      continue;
    }

    const multi = matchPrefixOp(line, i, PY_MULTI_OPS);
    if (multi) {
      pushToken(tokens, 'operator', multi);
      i += multi.length;
      continue;
    }

    if (SINGLE_OPS.has(ch)) {
      pushToken(tokens, 'operator', ch);
      i++;
      continue;
    }

    if (PUNCTUATION_CHARS.has(ch)) {
      pushToken(tokens, 'punctuation', ch);
      i++;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i++;
  }

  return tokens;
}

/**
 * Deterministic single-pass offline syntax tokenizer with NFC normalization.
 * Returns `Array<Array<{ type, text }>>` per line.
 */
export function tokenizeCode(code, language = 'js') {
  if (typeof code !== 'string') {
    throw new TypeError(`tokenizeCode expects a string, got ${typeof code}`);
  }
  const lang = normalizeLanguage(language);
  const lines = code.normalize('NFC').split(/\r?\n/);

  if (lang === 'plain') {
    return lines.map((line) => (line ? [{ type: 'plain', text: line }] : []));
  }

  if (lang === 'python' || lang === 'py') {
    const state = { tripleQuote: null };
    return lines.map((line) => tokenizePythonLine(line, state));
  }

  const isTs = lang === 'typescript' || lang === 'ts';
  const state = { inBlockComment: false, inTemplate: false };
  return lines.map((line) => tokenizeJsTsLine(line, isTs, state));
}

function longestIncreasingAnchors(matches) {
  const n = matches.length;
  if (n === 0) return [];
  const tails = []; // indices into matches
  const prev = new Int32Array(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const bIdx = matches[i].bIdx;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (matches[tails[mid]].bIdx < bIdx) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }

  const anchors = [];
  let k = tails[tails.length - 1];
  while (k !== -1) {
    anchors.push(matches[k]);
    k = prev[k];
  }
  anchors.reverse();
  return anchors;
}

function fallbackLcsDiff(a, b, aStart, aEnd, bStart, bEnd, ops) {
  const m = aEnd - aStart;
  const n = bEnd - bStart;
  if (m === 0) {
    for (let j = bStart; j < bEnd; j++) {
      ops.push({ op: 'insert', oldIndex: null, newIndex: j, text: b[j] });
    }
    return;
  }
  if (n === 0) {
    for (let i = aStart; i < aEnd; i++) {
      ops.push({ op: 'delete', oldIndex: i, newIndex: null, text: a[i] });
    }
    return;
  }

  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[aStart + i] === b[bStart + j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[aStart + i] === b[bStart + j] && dp[i][j] === 1 + dp[i + 1][j + 1]) {
      ops.push({ op: 'equal', oldIndex: aStart + i, newIndex: bStart + j, text: a[aStart + i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'delete', oldIndex: aStart + i, newIndex: null, text: a[aStart + i] });
      i++;
    } else {
      ops.push({ op: 'insert', oldIndex: null, newIndex: bStart + j, text: b[bStart + j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ op: 'delete', oldIndex: aStart + i, newIndex: null, text: a[aStart + i] });
    i++;
  }
  while (j < n) {
    ops.push({ op: 'insert', oldIndex: null, newIndex: bStart + j, text: b[bStart + j] });
    j++;
  }
}

/**
 * Patience Diff over two string arrays with NFC normalization.
 * Uses unique-line anchors + Patience Sorting LIS + recursive gap diff + DP LCS fallback.
 */
export function patienceDiff(linesA, linesB) {
  if (!Array.isArray(linesA) || !Array.isArray(linesB)) {
    throw new TypeError('patienceDiff expects two arrays of strings');
  }

  const a = linesA.map((s) => normalizeNfc(s));
  const b = linesB.map((s) => normalizeNfc(s));
  const ops = [];

  function diffSlice(aStart, aEnd, bStart, bEnd) {
    while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
      ops.push({ op: 'equal', oldIndex: aStart, newIndex: bStart, text: a[aStart] });
      aStart++;
      bStart++;
    }

    const suffixOps = [];
    while (aStart < aEnd && bStart < bEnd && a[aEnd - 1] === b[bEnd - 1]) {
      aEnd--;
      bEnd--;
      suffixOps.push({ op: 'equal', oldIndex: aEnd, newIndex: bEnd, text: a[aEnd] });
    }

    if (aStart === aEnd) {
      for (let j = bStart; j < bEnd; j++) {
        ops.push({ op: 'insert', oldIndex: null, newIndex: j, text: b[j] });
      }
      for (let k = suffixOps.length - 1; k >= 0; k--) ops.push(suffixOps[k]);
      return;
    }

    if (bStart === bEnd) {
      for (let i = aStart; i < aEnd; i++) {
        ops.push({ op: 'delete', oldIndex: i, newIndex: null, text: a[i] });
      }
      for (let k = suffixOps.length - 1; k >= 0; k--) ops.push(suffixOps[k]);
      return;
    }

    const countA = new Map();
    for (let i = aStart; i < aEnd; i++) {
      countA.set(a[i], (countA.get(a[i]) ?? 0) + 1);
    }
    const countB = new Map();
    const posB = new Map();
    for (let j = bStart; j < bEnd; j++) {
      countB.set(b[j], (countB.get(b[j]) ?? 0) + 1);
      posB.set(b[j], j);
    }

    const uniqueMatches = [];
    for (let i = aStart; i < aEnd; i++) {
      const line = a[i];
      if (countA.get(line) === 1 && countB.get(line) === 1) {
        uniqueMatches.push({ aIdx: i, bIdx: posB.get(line) });
      }
    }

    if (uniqueMatches.length > 0) {
      const anchors = longestIncreasingAnchors(uniqueMatches);
      let prevA = aStart;
      let prevB = bStart;
      for (const anchor of anchors) {
        diffSlice(prevA, anchor.aIdx, prevB, anchor.bIdx);
        ops.push({ op: 'equal', oldIndex: anchor.aIdx, newIndex: anchor.bIdx, text: a[anchor.aIdx] });
        prevA = anchor.aIdx + 1;
        prevB = anchor.bIdx + 1;
      }
      diffSlice(prevA, aEnd, prevB, bEnd);
    } else {
      fallbackLcsDiff(a, b, aStart, aEnd, bStart, bEnd, ops);
    }

    for (let k = suffixOps.length - 1; k >= 0; k--) {
      ops.push(suffixOps[k]);
    }
  }

  diffSlice(0, a.length, 0, b.length);
  return ops;
}

function normalizeFocusLines(focusLines) {
  if (focusLines == null) return null;
  const out = [];
  const seen = new Set();
  const pushNum = (v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  };

  if (typeof focusLines === 'number') {
    pushNum(focusLines);
  } else if (focusLines instanceof Set || Array.isArray(focusLines)) {
    for (const item of focusLines) pushNum(item);
  } else if (typeof focusLines === 'object') {
    const start = Number(focusLines.start ?? focusLines.from);
    const end = Number(focusLines.end ?? focusLines.to);
    if (Number.isInteger(start) && Number.isInteger(end) && end >= start) {
      for (let n = start; n <= end; n++) pushNum(n);
    }
  }

  out.sort((a, b) => a - b);
  return out;
}

function resolveTheme(themeOpt) {
  if (!themeOpt) return CODE_THEMES.obsidianEditorial;
  if (typeof themeOpt === 'string') {
    const found = CODE_THEMES[themeOpt];
    if (!found) {
      throw new RangeError(`Unknown CodeBlock theme "${themeOpt}"`);
    }
    return found;
  }
  if (typeof themeOpt === 'object') {
    return { ...CODE_THEMES.obsidianEditorial, ...themeOpt };
  }
  throw new TypeError(`CodeBlock theme must be a string or object, got ${typeof themeOpt}`);
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  if (rad <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function estimateMonoWidth(str, fontSize, fontWeight = 400) {
  if (!str) return 0;
  const weightScale = fontWeight >= 600 ? 1.04 : 1.0;
  const graphemes = segmentGraphemes(str);
  let visible = 0;
  for (const g of graphemes) {
    if (!ZERO_WIDTH_GRAPHEME_RE.test(g)) visible++;
  }
  return visible * fontSize * 0.6 * weightScale;
}

export class CodeBlock extends Node {
  constructor(opts = {}) {
    if (opts.code !== undefined && typeof opts.code !== 'string') {
      throw new TypeError(`CodeBlock "code" must be a string, got ${typeof opts.code}`);
    }
    if (opts.nextCode !== undefined && opts.nextCode !== null && typeof opts.nextCode !== 'string') {
      throw new TypeError(`CodeBlock "nextCode" must be a string or null, got ${typeof opts.nextCode}`);
    }

    super({ idPrefix: 'code_block', ...opts });

    this.code = normalizeNfc(opts.code ?? '');
    this.nextCode = opts.nextCode != null ? normalizeNfc(opts.nextCode) : null;
    this.diffProgress = clamp(Number(opts.diffProgress ?? 0), 0, 1);
    this.language = normalizeLanguage(opts.language ?? 'js');
    this.theme = resolveTheme(opts.theme);

    this.fontSize = Number(opts.fontSize ?? 24);
    if (!Number.isFinite(this.fontSize) || this.fontSize <= 0) {
      throw new RangeError(`CodeBlock fontSize must be > 0, got ${opts.fontSize}`);
    }
    this.lineHeight = Number(opts.lineHeight ?? 1.5);
    if (!Number.isFinite(this.lineHeight) || this.lineHeight <= 0) {
      throw new RangeError(`CodeBlock lineHeight must be > 0, got ${opts.lineHeight}`);
    }

    this.padding = Math.max(0, Number(opts.padding ?? 28));
    this.width = opts.width != null ? Number(opts.width) : null;
    this.showLineNumbers = opts.showLineNumbers ?? true;
    this.startLine = Number(opts.startLine ?? 1);
    if (!Number.isInteger(this.startLine) || this.startLine < 1) {
      throw new RangeError(`CodeBlock startLine must be an integer >= 1, got ${opts.startLine}`);
    }

    this.focusLines = normalizeFocusLines(opts.focusLines ?? null);
    this.dimOpacity = clamp(Number(opts.dimOpacity ?? 0.28), 0, 1);
    this.enforceContrast = opts.enforceContrast !== false;
    const diffMode = opts.diffMode ?? 'phased';
    if (!DIFF_MODES.has(diffMode)) {
      throw new RangeError(`CodeBlock diffMode must be 'phased' or 'simultaneous', got "${diffMode}"`);
    }
    this.diffMode = diffMode;
    this.focusBarColor = opts.focusBarColor ?? this.theme.focusBarColor ?? PALETTE.accentAmber;
    this.borderRadius = Math.max(0, Number(opts.borderRadius ?? 10));
    this.revealProgress = clamp(Number(opts.revealProgress ?? 1), 0, 1);
    this.fontFamily = TYPOGRAPHY.mono;

    this._measureCtx = opts.measureCtx ?? null;
    this._lazyCanvasCtx = null;
    this._analysisCache = null;
    this._analysisKey = '';
    this._lastMorphTarget = this.nextCode;
  }

  setCode(nextCode) {
    if (typeof nextCode !== 'string') {
      throw new TypeError(`CodeBlock.setCode expects a string, got ${typeof nextCode}`);
    }
    this.code = normalizeNfc(nextCode);
    this.nextCode = null;
    this.diffProgress = 0;
    this._lastMorphTarget = null;
    this._analysisCache = null;
    this._analysisKey = '';
    return this;
  }

  focusOnLines(linesOrNull) {
    this.focusLines = normalizeFocusLines(linesOrNull);
    return this;
  }

  morphTo(timeline, nextCode, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('CodeBlock.morphTo requires a Timeline instance');
    }
    if (typeof nextCode !== 'string') {
      throw new TypeError(`CodeBlock.morphTo expects a string nextCode, got ${typeof nextCode}`);
    }

    const nextNfc = normalizeNfc(nextCode);
    const startTime = opts.at !== undefined ? opts.at : timeline.cursor;
    const duration = opts.duration ?? 0.8;
    const ease = opts.ease ?? 'power3.inOut';
    const sfx = opts.sfx !== undefined ? opts.sfx : 'tick';

    timeline.registerTarget(this);

    if (this._lastMorphTarget != null && typeof timeline.set === 'function') {
      const fromCode = this._lastMorphTarget;
      timeline.set(this, { code: fromCode, nextCode: nextNfc, diffProgress: 0 }, { at: startTime });
      this._lastMorphTarget = nextNfc;
      this.code = normalizeNfc(this.code);
      this._ensureAnalyzed();
      const tweenOpts = {
        at: startTime,
        duration,
        ease,
        sfx,
        from: { diffProgress: 0 },
        label: opts.label ?? this.id,
      };
      tweenOpts.advance = opts.advance !== undefined ? opts.advance : opts.at === undefined;
      timeline.to(this, { diffProgress: 1 }, tweenOpts);
      return timeline;
    }

    this.nextCode = nextNfc;
    this.diffProgress = 0;
    this._lastMorphTarget = nextNfc;
    this._analysisCache = null;
    this._analysisKey = '';
    this._ensureAnalyzed();

    const tweenOpts = {
      duration,
      ease,
      sfx,
      label: opts.label ?? this.id,
    };
    if (opts.at !== undefined) tweenOpts.at = opts.at;
    if (opts.advance !== undefined) tweenOpts.advance = opts.advance;

    timeline.to(this, { diffProgress: 1 }, tweenOpts);
    return timeline;
  }

  _resolveMeasureCtx(passedCtx) {
    if (passedCtx && typeof passedCtx.measureText === 'function') return passedCtx;
    if (this._measureCtx && typeof this._measureCtx.measureText === 'function') return this._measureCtx;
    if (this._lazyCanvasCtx) return this._lazyCanvasCtx;

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      const g = c?.getContext?.('2d');
      if (g && typeof g.measureText === 'function') {
        this._lazyCanvasCtx = g;
        return g;
      }
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      try {
        const c = new OffscreenCanvas(1, 1);
        const g = c?.getContext?.('2d');
        if (g && typeof g.measureText === 'function') {
          this._lazyCanvasCtx = g;
          return g;
        }
      } catch {
        // Ignore OffscreenCanvas construction failure
      }
    }
    return null;
  }

  _measureTextWidth(text, measureCtx, fontWeight = 400, fontStyle = 'normal') {
    if (!text) return 0;
    if (measureCtx && typeof measureCtx.measureText === 'function') {
      measureCtx.font = `${fontStyle} ${fontWeight} ${this.fontSize}px ${this.fontFamily}`;
      const m = measureCtx.measureText(text);
      if (Number.isFinite(m?.width)) return m.width;
    }
    return estimateMonoWidth(text, this.fontSize, fontWeight);
  }

  _measureLineTokensWidth(tokens, measureCtx) {
    let w = 0;
    for (const tok of tokens) {
      const fw = (tok.type === 'keyword' || tok.type === 'type') ? 600 : 400;
      const fs = tok.type === 'comment' ? 'italic' : 'normal';
      w += this._measureTextWidth(tok.text, measureCtx, fw, fs);
    }
    return w;
  }

  _ensureAnalyzed(passedCtx = null) {
    const codeNfc = normalizeNfc(this.code);
    if (this.code !== codeNfc) this.code = codeNfc;
    const nextNfc = this.nextCode != null ? normalizeNfc(this.nextCode) : null;
    if (nextNfc !== null && this.nextCode !== nextNfc) this.nextCode = nextNfc;
    this.language = normalizeLanguage(this.language);

    const measureCtx = this._resolveMeasureCtx(passedCtx);
    const hasCtx = Boolean(measureCtx);
    const key = [
      codeNfc,
      nextNfc ?? '',
      this.language,
      this.fontSize,
      this.lineHeight,
      this.padding,
      this.width ?? 'auto',
      this.showLineNumbers ? '1' : '0',
      this.startLine,
      hasCtx ? 'ctx' : 'node',
    ].join('\0');

    if (this._analysisCache && this._analysisKey === key) {
      return this._analysisCache;
    }

    const linesA = codeNfc.split(/\r?\n/);
    const tokensA = tokenizeCode(codeNfc, this.language);
    const linesB = nextNfc != null ? nextNfc.split(/\r?\n/) : null;
    const tokensB = nextNfc != null ? tokenizeCode(nextNfc, this.language) : null;
    const diffOps = linesB != null ? patienceDiff(linesA, linesB) : null;

    const lineHeightPx = this.lineHeight > 4 ? this.lineHeight : this.fontSize * this.lineHeight;
    const maxLineCount = Math.max(linesA.length, linesB ? linesB.length : 0, 1);
    const maxLineNum = this.startLine + maxLineCount - 1;
    const digits = Math.max(2, String(maxLineNum).length);
    const digitW = this._measureTextWidth('0'.repeat(digits), measureCtx, 400, 'normal');
    const gutterGap = this.fontSize * 0.9;
    const gutterWidth = this.showLineNumbers ? digitW + gutterGap : 0;

    let maxCodeWidthA = 0;
    for (const lineToks of tokensA) {
      const lw = this._measureLineTokensWidth(lineToks, measureCtx);
      if (lw > maxCodeWidthA) maxCodeWidthA = lw;
    }

    let maxCodeWidthB = maxCodeWidthA;
    if (tokensB) {
      maxCodeWidthB = 0;
      for (const lineToks of tokensB) {
        const lw = this._measureLineTokensWidth(lineToks, measureCtx);
        if (lw > maxCodeWidthB) maxCodeWidthB = lw;
      }
    }

    const widthA = this.width != null
      ? Math.max(0, this.width)
      : Math.max(this.padding * 2 + 80, gutterWidth + maxCodeWidthA + this.padding * 2);
    const widthB = this.width != null
      ? Math.max(0, this.width)
      : Math.max(this.padding * 2 + 80, gutterWidth + maxCodeWidthB + this.padding * 2);

    const heightA = linesA.length * lineHeightPx + this.padding * 2;
    const heightB = linesB != null ? linesB.length * lineHeightPx + this.padding * 2 : heightA;

    this._analysisKey = key;
    this._analysisCache = {
      linesA,
      tokensA,
      linesB,
      tokensB,
      diffOps,
      lineHeightPx,
      digitW,
      gutterGap,
      gutterWidth,
      widthA,
      widthB,
      heightA,
      heightB,
    };
    return this._analysisCache;
  }

  _getCurrentDimensions(analysis) {
    const p = this.nextCode != null ? clamp(Number(this.diffProgress ?? 0), 0, 1) : 0;
    const t = this.nextCode != null && this.diffMode === 'phased'
      ? (p <= 1e-6 ? 0 : p >= 1 - 1e-6 ? 1 : clamp((p - DIFF_PHASE_SPLIT) / (1 - DIFF_PHASE_SPLIT), 0, 1))
      : p;
    const w = this.nextCode != null ? lerp(analysis.widthA, analysis.widthB, t) : analysis.widthA;
    const h = this.nextCode != null ? lerp(analysis.heightA, analysis.heightB, t) : analysis.heightA;
    return { width: normZero(w), height: normZero(h), p };
  }

  getLocalBounds() {
    const analysis = this._ensureAnalyzed();
    const { width, height } = this._getCurrentDimensions(analysis);
    return {
      x: normZero(-width * 0.5),
      y: normZero(-height * 0.5),
      width,
      height,
    };
  }

  getLineBounds(lineNum, camera = null, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    if (!Number.isInteger(lineNum) || lineNum < this.startLine) return null;

    const analysis = this._ensureAnalyzed();
    const { width: cardW, height: cardH, p } = this._getCurrentDimensions(analysis);
    const settledTarget = this.nextCode != null && p >= 1 - 1e-6;
    const activeLines = settledTarget ? analysis.linesB : analysis.linesA;
    const idx = lineNum - this.startLine;
    if (idx < 0 || idx >= activeLines.length) return null;

    let yOffset = idx * analysis.lineHeightPx;
    if (this.nextCode != null && p > 1e-6 && p < 1 - 1e-6 && analysis.diffOps) {
      const matched = analysis.diffOps.find((op) => op.op === 'equal' && op.oldIndex === idx);
      if (matched) {
        const glideT = this.diffMode === 'phased'
          ? clamp((p - DIFF_PHASE_SPLIT) / (1 - DIFF_PHASE_SPLIT), 0, 1)
          : p;
        yOffset = lerp(matched.oldIndex * analysis.lineHeightPx, matched.newIndex * analysis.lineHeightPx, glideT);
      }
    }

    const localBounds = {
      x: normZero(-cardW * 0.5 + this.padding),
      y: normZero(-cardH * 0.5 + this.padding + yOffset),
      width: normZero(Math.max(0, cardW - this.padding * 2)),
      height: normZero(analysis.lineHeightPx),
    };

    const worldMat = this.getWorldMatrix();
    const wCorners = [
      transformPoint(worldMat, localBounds.x, localBounds.y),
      transformPoint(worldMat, localBounds.x + localBounds.width, localBounds.y),
      transformPoint(worldMat, localBounds.x + localBounds.width, localBounds.y + localBounds.height),
      transformPoint(worldMat, localBounds.x, localBounds.y + localBounds.height),
    ];
    const wMinX = Math.min(...wCorners.map((pt) => pt.x));
    const wMinY = Math.min(...wCorners.map((pt) => pt.y));
    const wMaxX = Math.max(...wCorners.map((pt) => pt.x));
    const wMaxY = Math.max(...wCorners.map((pt) => pt.y));
    const worldBounds = {
      x: wMinX,
      y: wMinY,
      width: wMaxX - wMinX,
      height: wMaxY - wMinY,
    };

    const resolvedCam = camera ?? this._stage?.camera ?? null;
    const effectiveParallax = this.getEffectiveParallax();
    const camMat = resolvedCam
      ? resolvedCam.getTransformMatrix(width, height, t, effectiveParallax)
      : [1, 0, 0, 1, width * 0.5, height * 0.5];
    const screenMat = mulMatrix(camMat, worldMat);

    const sCorners = [
      transformPoint(screenMat, localBounds.x, localBounds.y),
      transformPoint(screenMat, localBounds.x + localBounds.width, localBounds.y),
      transformPoint(screenMat, localBounds.x + localBounds.width, localBounds.y + localBounds.height),
      transformPoint(screenMat, localBounds.x, localBounds.y + localBounds.height),
    ];
    const sMinX = Math.min(...sCorners.map((pt) => pt.x));
    const sMinY = Math.min(...sCorners.map((pt) => pt.y));
    const sMaxX = Math.max(...sCorners.map((pt) => pt.x));
    const sMaxY = Math.max(...sCorners.map((pt) => pt.y));
    const screenBounds = {
      x: sMinX,
      y: sMinY,
      width: sMaxX - sMinX,
      height: sMaxY - sMinY,
    };

    return {
      lineNumber: lineNum,
      x: worldBounds.x,
      y: worldBounds.y,
      width: worldBounds.width,
      height: worldBounds.height,
      localBounds,
      worldBounds,
      screenBounds,
    };
  }

  _drawLine(ctx, lineTokens, lineNumber, lineTopY, dx, lineAlpha, diffKind, diffPulse, analysis, cardW) {
    if (lineAlpha <= 0.001) return;

    const focusSet = this.focusLines && this.focusLines.length > 0 ? new Set(this.focusLines) : null;
    const isFocused = focusSet ? focusSet.has(lineNumber) : true;
    if (!isFocused && this.dimOpacity <= 0.001) return;

    const bgColor = this.theme.bgColor ?? PALETTE.bgElevated;
    const resolveDimFactor = (fgHex) => {
      if (isFocused) return 1;
      if (this.dimOpacity <= 0) return 0;
      if (!this.enforceContrast) return this.dimOpacity;
      if (this.dimOpacity >= 1) return 1;
      const floor = minAlphaForContrast(fgHex, bgColor, 4.5);
      return clamp(Math.max(this.dimOpacity, floor), 0, 0.99);
    };

    const baseLineAlpha = lineAlpha * resolveDimFactor(this.theme.plain ?? PALETTE.ink);
    if (baseLineAlpha <= 0.001) return;

    const leftEdge = -cardW * 0.5;
    const contentLeft = leftEdge + this.padding;
    const lh = analysis.lineHeightPx;
    const baselineY = lineTopY + (lh - this.fontSize) * 0.5 + this.fontSize * 0.8;

    ctx.save();
    const inheritedAlpha = ctx.globalAlpha;
    ctx.globalAlpha = inheritedAlpha * baseLineAlpha;

    if (focusSet && isFocused) {
      ctx.fillStyle = this.focusBarColor;
      if (typeof ctx.fillRect === 'function') {
        ctx.fillRect(leftEdge + 6, lineTopY + lh * 0.12, 3, lh * 0.76);
      }
    }

    if (diffKind && diffPulse > 0.01) {
      const diffColor = diffKind === 'insert'
        ? (this.theme.diffAddColor ?? PALETTE.accentTeal)
        : (this.theme.diffDelColor ?? PALETTE.accentCoral);
      ctx.save();
      ctx.globalAlpha *= 0.16 * diffPulse;
      ctx.fillStyle = diffColor;
      if (typeof ctx.fillRect === 'function') {
        ctx.fillRect(leftEdge + 1, lineTopY, cardW - 2, lh);
      }
      ctx.restore();

      ctx.save();
      ctx.globalAlpha *= diffPulse;
      ctx.fillStyle = diffColor;
      if (typeof ctx.fillRect === 'function') {
        ctx.fillRect(leftEdge + 6, lineTopY + lh * 0.12, 3, lh * 0.76);
      }
      ctx.restore();
    }

    if (this.showLineNumbers) {
      const numColor = this.theme.lineNumberColor ?? PALETTE.inkMuted;
      ctx.font = `normal 400 ${this.fontSize}px ${this.fontFamily}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = numColor;
      ctx.globalAlpha = inheritedAlpha * lineAlpha * resolveDimFactor(numColor);
      if (typeof ctx.fillText === 'function') {
        ctx.fillText(String(lineNumber), contentLeft + analysis.digitW + dx, baselineY);
      }
    }

    let curX = contentLeft + analysis.gutterWidth + dx;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    for (const tok of lineTokens) {
      const fw = (tok.type === 'keyword' || tok.type === 'type') ? 600 : 400;
      const fs = tok.type === 'comment' ? 'italic' : 'normal';
      const color = this.theme[tok.type] ?? this.theme.plain ?? PALETTE.ink;
      ctx.font = `${fs} ${fw} ${this.fontSize}px ${this.fontFamily}`;
      ctx.fillStyle = color;
      ctx.globalAlpha = inheritedAlpha * lineAlpha * resolveDimFactor(color);
      if (typeof ctx.fillText === 'function') {
        ctx.fillText(tok.text, curX, baselineY);
      }
      curX += this._measureTextWidth(tok.text, ctx, fw, fs);
    }

    ctx.restore();
  }

  draw(ctx) {
    const analysis = this._ensureAnalyzed(ctx);
    const { width: cardW, height: cardH, p } = this._getCurrentDimensions(analysis);
    const cardX = -cardW * 0.5;
    const cardY = -cardH * 0.5;

    ctx.save();

    roundedRectPath(ctx, cardX, cardY, cardW, cardH, this.borderRadius);
    ctx.fillStyle = this.theme.bgColor ?? PALETTE.bgElevated;
    if (typeof ctx.fill === 'function') ctx.fill();
    if (this.theme.borderColor) {
      ctx.strokeStyle = this.theme.borderColor;
      ctx.lineWidth = 1;
      if (typeof ctx.stroke === 'function') ctx.stroke();
    }

    if (typeof ctx.clip === 'function') {
      ctx.clip();
    }

    const reveal = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (reveal <= 0.001) {
      ctx.restore();
      return;
    }

    const topY = cardY + this.padding;
    const lh = analysis.lineHeightPx;

    if (this.nextCode == null || p <= 1e-6) {
      const total = analysis.tokensA.length;
      const visibleLimit = reveal * total;
      for (let i = 0; i < total; i++) {
        const lineAlpha = reveal >= 1 - 1e-6 ? 1 : clamp(visibleLimit - i, 0, 1);
        this._drawLine(
          ctx,
          analysis.tokensA[i],
          this.startLine + i,
          topY + i * lh,
          0,
          lineAlpha,
          null,
          0,
          analysis,
          cardW,
        );
      }
      ctx.restore();
      return;
    }

    if (p >= 1 - 1e-6 && analysis.tokensB) {
      const total = analysis.tokensB.length;
      const visibleLimit = reveal * total;
      for (let j = 0; j < total; j++) {
        const lineAlpha = reveal >= 1 - 1e-6 ? 1 : clamp(visibleLimit - j, 0, 1);
        this._drawLine(
          ctx,
          analysis.tokensB[j],
          this.startLine + j,
          topY + j * lh,
          0,
          lineAlpha,
          null,
          0,
          analysis,
          cardW,
        );
      }
      ctx.restore();
      return;
    }

    if (this.diffMode === 'phased') {
      if (p <= DIFF_PHASE_SPLIT) {
        const u1 = clamp(p / DIFF_PHASE_SPLIT, 0, 1);
        const delPulse = Math.sin(u1 * Math.PI);
        for (const op of analysis.diffOps) {
          if (op.op === 'equal') {
            this._drawLine(
              ctx,
              analysis.tokensA[op.oldIndex],
              this.startLine + op.oldIndex,
              topY + op.oldIndex * lh,
              0,
              reveal,
              null,
              0,
              analysis,
              cardW,
            );
          } else if (op.op === 'delete') {
            const alpha = clamp(1 - u1, 0, 1) * reveal;
            const dx = -lerp(0, 18, u1);
            const y = topY + op.oldIndex * lh;
            this._drawLine(
              ctx,
              analysis.tokensA[op.oldIndex],
              this.startLine + op.oldIndex,
              y,
              dx,
              alpha,
              'delete',
              delPulse,
              analysis,
              cardW,
            );
          }
        }
      } else {
        const u2 = clamp((p - DIFF_PHASE_SPLIT) / (1 - DIFF_PHASE_SPLIT), 0, 1);
        const insPulse = Math.sin(u2 * Math.PI);
        for (const op of analysis.diffOps) {
          if (op.op === 'equal') {
            const y = topY + lerp(op.oldIndex * lh, op.newIndex * lh, u2);
            const lineNum = u2 < 0.5 ? this.startLine + op.oldIndex : this.startLine + op.newIndex;
            this._drawLine(
              ctx,
              analysis.tokensA[op.oldIndex],
              lineNum,
              y,
              0,
              reveal,
              null,
              0,
              analysis,
              cardW,
            );
          } else if (op.op === 'insert') {
            const alpha = clamp(u2, 0, 1) * reveal;
            const dx = lerp(18, 0, u2);
            const y = topY + op.newIndex * lh;
            this._drawLine(
              ctx,
              analysis.tokensB[op.newIndex],
              this.startLine + op.newIndex,
              y,
              dx,
              alpha,
              'insert',
              insPulse,
              analysis,
              cardW,
            );
          }
        }
      }
      ctx.restore();
      return;
    }

    const diffPulse = Math.sin(p * Math.PI);
    for (const op of analysis.diffOps) {
      if (op.op === 'equal') {
        const y = topY + lerp(op.oldIndex * lh, op.newIndex * lh, p);
        const lineNum = p < 0.5 ? this.startLine + op.oldIndex : this.startLine + op.newIndex;
        this._drawLine(
          ctx,
          analysis.tokensA[op.oldIndex],
          lineNum,
          y,
          0,
          reveal,
          null,
          0,
          analysis,
          cardW,
        );
      } else if (op.op === 'delete') {
        const alpha = clamp(1 - p, 0, 1) * reveal;
        const dx = -lerp(0, 18, p);
        const y = topY + op.oldIndex * lh;
        this._drawLine(
          ctx,
          analysis.tokensA[op.oldIndex],
          this.startLine + op.oldIndex,
          y,
          dx,
          alpha,
          'delete',
          diffPulse,
          analysis,
          cardW,
        );
      } else if (op.op === 'insert') {
        const alpha = clamp(p, 0, 1) * reveal;
        const dx = lerp(18, 0, p);
        const y = topY + op.newIndex * lh;
        this._drawLine(
          ctx,
          analysis.tokensB[op.newIndex],
          this.startLine + op.newIndex,
          y,
          dx,
          alpha,
          'insert',
          diffPulse,
          analysis,
          cardW,
        );
      }
    }

    ctx.restore();
  }
}
