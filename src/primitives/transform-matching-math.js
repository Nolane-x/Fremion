/**
 * TransformMatchingMath — Manim-Style `#fm-math-layer` Equation Morph Primitive
 *
 * - Owns internal `_sourceExpr` and `_targetExpr` (never pushed to `stage.root`)
 * - Mounts a single unified `<div class="fm-math-node fm-tmath-node">` into `#fm-math-layer`
 * - Token matching precedence: explicit `keyMap` -> canonical/alias ID -> NFC text LCS
 * - Seek-invariant DOM measurement: clears prior-frame span `transform`/`display` before measuring
 * - Closed-form Manim `pathArc` circular chord interpolation + scale + crossfade
 * - Exact enclosing `getLocalBounds()` parity across Browser DOM and Node headless
 */

import katexEsm from '../../assets/katex/katex.mjs';
import { Node, deepClone, invertMatrix, transformPoint } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp, thereAndBack } from '../core/easing.js';
import { MathExpr, fremionKatexTrust, instrumentLatex } from './math-expr.js';
import { CircumscribeRing } from './manim-animations.js';

const AUTO_GROUP_RE = /^(?:fm_g|auto_|iso_)\d+(?:_\d+)?$/;
const NUMERIC_ALIAS_RE = /^\d+$/;
const PART_IDX_ALIAS_RE = /^part_\d+$/;

const STRUCTURAL_2ARG_CMDS = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'overset', 'underset', 'stackrel',
]);
const STRUCTURAL_1ARG_CMDS = new Set([
  'sqrt', 'boxed', 'smash', 'cancel', 'bcancel', 'xcancel', 'phase', 'substack',
  'mathord', 'mathbin', 'mathrel', 'mathop', 'mathopen', 'mathclose', 'mathpunct', 'mathinner',
]);
const VERBATIM_1ARG_CMDS = new Set(['phantom', 'hphantom', 'vphantom', 'hspace', 'vspace']);
const COLOR_2ARG_CMDS = new Set(['textcolor', 'colorbox', 'htmlStyle', 'htmlClass', 'href']);
const COLOR_3ARG_CMDS = new Set(['fcolorbox']);
const COLOR_1ARG_CMDS = new Set(['color', 'pagecolor']);
const ATOMIC_1ARG_CMDS = new Set([
  'vec', 'hat', 'bar', 'tilde', 'dot', 'ddot', 'acute', 'grave', 'breve', 'check', 'mathring',
  'widehat', 'widetilde', 'overline', 'underline', 'overbrace', 'underbrace',
  'overrightarrow', 'overleftarrow', 'xrightarrow', 'xleftarrow',
  'mathcal', 'mathbb', 'mathbf', 'mathrm', 'mathit', 'mathsf', 'mathtt', 'mathfrak', 'mathscr',
  'boldsymbol', 'bm', 'pmb', 'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt',
  'textnormal', 'textup', 'textmd', 'textsl', 'textsc', 'operatorname', 'operatornamewithlimits',
]);
const BIG_OP_CMDS = new Set([
  'lim', 'limsup', 'liminf', 'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint',
  'max', 'min', 'sup', 'inf', 'arg', 'det', 'Pr', 'gcd',
  'bigcup', 'bigcap', 'bigsqcup', 'bigvee', 'bigwedge', 'bigoplus', 'bigotimes', 'bigodot', 'biguplus',
]);
const DELIM_SIZING_CMDS = new Set([
  'left', 'right', 'middle', 'big', 'Big', 'bigg', 'Bigg',
  'bigl', 'Bigl', 'biggl', 'Biggl', 'bigr', 'Bigr', 'biggr', 'Biggr',
  'bigm', 'Bigm', 'biggm', 'Biggm',
]);
const SPACING_VERBATIM_CMDS = new Set([
  'quad', 'qquad', 'enspace', 'thickspace', 'medspace', 'thinspace',
  'negthinspace', 'negmedspace', 'negthickspace', 'smallskip', 'medskip', 'bigskip',
  'limits', 'nolimits', 'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle',
  'hline', 'hdashline',
]);
const ESCAPED_SPACING_CHARS = new Set([',', ':', ';', '!', ' ']);
const AUTO_LEAF_CHAR_RE = /^[a-zA-Z0-9+\-=*/<>()[\]|,.:;!?'`\p{L}]$/u;

function normZero(v) {
  return v === 0 ? 0 : v;
}

function isAutoGroupId(id) {
  return AUTO_GROUP_RE.test(String(id ?? ''));
}

function isSyntheticAlias(alias) {
  return AUTO_GROUP_RE.test(alias) || NUMERIC_ALIAS_RE.test(alias) || PART_IDX_ALIAS_RE.test(alias);
}

function findMatchingBrace(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingBracket(str, openIdx) {
  let braceDepth = 0;
  for (let i = openIdx + 1; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === ']' && braceDepth === 0) return i;
  }
  return -1;
}

/**
 * Deterministically instrument untagged LaTeX leaf tokens in `\htmlData{part=auto_k}{...}`
 * while preserving structural LaTeX commands (`\frac`, `\sqrt`, `\left`/`\right`, `\begin`/`\end`, scripts).
 * Returns NFC-normalized LaTeX unchanged if explicit `\htmlId`, `\htmlData`, or `{{...}}` tags already exist.
 */
export function autoInstrumentLatex(latex, exprId = 'math') {
  if (latex == null) return '';
  if (typeof latex !== 'string') {
    throw new TypeError(`autoInstrumentLatex expects a string, got ${typeof latex}`);
  }
  const nfc = latex.normalize('NFC');
  if (!nfc.trim()) return nfc;

  // Preserve explicit user tags untouched
  if (instrumentLatex(nfc, String(exprId || 'math')).orderedParts.length > 0) {
    return nfc;
  }

  let autoIdx = 0;
  const wrap = (tok) => `\\htmlData{part=auto_${autoIdx++}}{${tok}}`;

  const readArg = (str, pos) => {
    let j = pos;
    while (j < str.length && /\s/.test(str[j])) j++;
    if (j >= str.length) return null;
    if (str[j] === '{') {
      const close = findMatchingBrace(str, j);
      if (close !== -1) {
        return { braced: true, raw: str.slice(j, close + 1), inner: str.slice(j + 1, close), end: close + 1 };
      }
    }
    if (str[j] === '\\') {
      if (j + 1 < str.length && /[a-zA-Z]/.test(str[j + 1])) {
        let k = j + 2;
        while (k < str.length && /[a-zA-Z]/.test(str[k])) k++;
        return { braced: false, raw: str.slice(j, k), inner: str.slice(j, k), end: k };
      }
      const end = Math.min(str.length, j + 2);
      return { braced: false, raw: str.slice(j, end), inner: str.slice(j, end), end };
    }
    return { braced: false, raw: str[j], inner: str[j], end: j + 1 };
  };

  const process = (str) => {
    let out = '';
    let i = 0;
    const n = str.length;
    while (i < n) {
      const ch = str[i];
      if (/\s/.test(ch)) {
        let j = i + 1;
        while (j < n && /\s/.test(str[j])) j++;
        out += str.slice(i, j);
        i = j;
        continue;
      }
      if (ch === '%') {
        let j = i + 1;
        while (j < n && str[j] !== '\n') j++;
        if (j < n && str[j] === '\n') j++;
        out += str.slice(i, j);
        i = j;
        continue;
      }
      if (ch === '&') {
        out += ch;
        i++;
        continue;
      }
      if (ch === '^' || ch === '_') {
        let j = i + 1;
        while (j < n && /\s/.test(str[j])) j++;
        const arg = readArg(str, j);
        if (arg) {
          out += `${ch}{${process(arg.inner)}}`;
          i = arg.end;
          continue;
        }
        out += ch;
        i++;
        continue;
      }
      if (ch === '{') {
        const close = findMatchingBrace(str, i);
        if (close !== -1) {
          out += `{${process(str.slice(i + 1, close))}}`;
          i = close + 1;
          continue;
        }
        out += ch;
        i++;
        continue;
      }
      if (ch === '}') {
        out += ch;
        i++;
        continue;
      }
      if (ch === '\\') {
        if (i + 1 >= n) {
          out += ch;
          i++;
          continue;
        }
        const nextCh = str[i + 1];
        if (nextCh === '\\') {
          let j = i + 2;
          while (j < n && /\s/.test(str[j])) j++;
          if (j < n && str[j] === '[') {
            const cb = findMatchingBracket(str, j);
            if (cb !== -1) {
              out += str.slice(i, cb + 1);
              i = cb + 1;
              continue;
            }
          }
          out += '\\\\';
          i += 2;
          continue;
        }
        if (!/[a-zA-Z]/.test(nextCh)) {
          const esc = str.slice(i, i + 2);
          out += ESCAPED_SPACING_CHARS.has(nextCh) ? esc : wrap(esc);
          i += 2;
          continue;
        }

        let cmdEnd = i + 2;
        while (cmdEnd < n && /[a-zA-Z]/.test(str[cmdEnd])) cmdEnd++;
        const cmdName = str.slice(i + 1, cmdEnd);
        let j = cmdEnd;

        if (cmdName === 'begin' || cmdName === 'end') {
          const envArg = readArg(str, j);
          if (envArg) {
            let endPos = envArg.end;
            const envName = envArg.inner.trim();
            if (
              cmdName === 'begin'
              && (envName === 'array' || envName === 'subarray' || envName === 'darray'
                || envName === 'alignedat' || envName === 'alignat' || envName === 'alignat*')
            ) {
              let k = endPos;
              while (k < n && /\s/.test(str[k])) k++;
              if (k < n && str[k] === '[') {
                const cb = findMatchingBracket(str, k);
                if (cb !== -1) {
                  endPos = cb + 1;
                  k = endPos;
                  while (k < n && /\s/.test(str[k])) k++;
                }
              }
              if (k < n && str[k] === '{') {
                const cb2 = findMatchingBrace(str, k);
                if (cb2 !== -1) endPos = cb2 + 1;
              }
            }
            out += str.slice(i, endPos);
            i = endPos;
            continue;
          }
        }

        if (DELIM_SIZING_CMDS.has(cmdName)) {
          while (j < n && /\s/.test(str[j])) j++;
          const dArg = readArg(str, j);
          if (dArg) {
            out += str.slice(i, dArg.end);
            i = dArg.end;
            continue;
          }
          out += str.slice(i, cmdEnd);
          i = cmdEnd;
          continue;
        }

        if (SPACING_VERBATIM_CMDS.has(cmdName)) {
          out += str.slice(i, cmdEnd);
          i = cmdEnd;
          continue;
        }

        if (COLOR_1ARG_CMDS.has(cmdName)) {
          const cArg = readArg(str, j);
          if (cArg) {
            out += str.slice(i, cArg.end);
            i = cArg.end;
            continue;
          }
        }
        if (COLOR_2ARG_CMDS.has(cmdName)) {
          const cArg = readArg(str, j);
          const bodyArg = cArg ? readArg(str, cArg.end) : null;
          if (cArg && bodyArg) {
            out += `${str.slice(i, cArg.end)}{${process(bodyArg.inner)}}`;
            i = bodyArg.end;
            continue;
          }
        }
        if (COLOR_3ARG_CMDS.has(cmdName)) {
          const c1 = readArg(str, j);
          const c2 = c1 ? readArg(str, c1.end) : null;
          const body = c2 ? readArg(str, c2.end) : null;
          if (c1 && c2 && body) {
            out += `${str.slice(i, c2.end)}{${process(body.inner)}}`;
            i = body.end;
            continue;
          }
        }
        if (VERBATIM_1ARG_CMDS.has(cmdName)) {
          if (j < n && str[j] === '*') j++;
          const a = readArg(str, j);
          if (a) {
            out += str.slice(i, a.end);
            i = a.end;
            continue;
          }
        }
        if (cmdName === 'rule') {
          let k = j;
          while (k < n && /\s/.test(str[k])) k++;
          if (k < n && str[k] === '[') {
            const cb = findMatchingBracket(str, k);
            if (cb !== -1) j = cb + 1;
          }
          const a1 = readArg(str, j);
          const a2 = a1 ? readArg(str, a1.end) : null;
          if (a1 && a2) {
            out += str.slice(i, a2.end);
            i = a2.end;
            continue;
          }
        }
        if (cmdName === 'raisebox') {
          const a1 = readArg(str, j);
          let k = a1 ? a1.end : j;
          for (let optPass = 0; optPass < 2 && a1; optPass++) {
            while (k < n && /\s/.test(str[k])) k++;
            if (k < n && str[k] === '[') {
              const cb = findMatchingBracket(str, k);
              if (cb !== -1) k = cb + 1;
              else break;
            } else {
              break;
            }
          }
          const body = a1 ? readArg(str, k) : null;
          if (a1 && body) {
            out += `${str.slice(i, k)}{${process(body.inner)}}`;
            i = body.end;
            continue;
          }
        }
        if (STRUCTURAL_2ARG_CMDS.has(cmdName)) {
          const a1 = readArg(str, j);
          const a2 = a1 ? readArg(str, a1.end) : null;
          if (a1 && a2) {
            out += `\\${cmdName}{${process(a1.inner)}}{${process(a2.inner)}}`;
            i = a2.end;
            continue;
          }
        }
        if (STRUCTURAL_1ARG_CMDS.has(cmdName)) {
          let optStr = '';
          let k = j;
          while (k < n && /\s/.test(str[k])) k++;
          if (cmdName === 'sqrt' && k < n && str[k] === '[') {
            const cb = findMatchingBracket(str, k);
            if (cb !== -1) {
              optStr = `[${process(str.slice(k + 1, cb))}]`;
              j = cb + 1;
            }
          }
          const a1 = readArg(str, j);
          if (a1) {
            out += `\\${cmdName}${optStr}{${process(a1.inner)}}`;
            i = a1.end;
            continue;
          }
        }
        if (ATOMIC_1ARG_CMDS.has(cmdName)) {
          const isStarred = j < n && str[j] === '*';
          if (isStarred) j++;
          let k = j;
          while (k < n && /\s/.test(str[k])) k++;
          if ((cmdName === 'xrightarrow' || cmdName === 'xleftarrow') && k < n && str[k] === '[') {
            const cb = findMatchingBracket(str, k);
            if (cb !== -1) j = cb + 1;
          }
          const a1 = readArg(str, j);
          if (a1) {
            const hasOpLimits = (cmdName === 'operatornamewithlimits' || (cmdName === 'operatorname' && isStarred));
            if (hasOpLimits) {
              let m = a1.end;
              while (m < n && /\s/.test(str[m])) m++;
              if (str[m] === '_' || str[m] === '^' || str.startsWith('\\limits', m) || str.startsWith('\\nolimits', m)) {
                out += str.slice(i, a1.end);
                i = a1.end;
                continue;
              }
            }
            out += wrap(str.slice(i, a1.end));
            i = a1.end;
            continue;
          }
        }
        if (cmdName === 'not') {
          const a1 = readArg(str, j);
          if (a1) {
            out += wrap(str.slice(i, a1.end));
            i = a1.end;
            continue;
          }
        }
        if (BIG_OP_CMDS.has(cmdName)) {
          let k = cmdEnd;
          while (k < n && /\s/.test(str[k])) k++;
          if (str[k] === '_' || str[k] === '^' || str.startsWith('\\limits', k) || str.startsWith('\\nolimits', k)) {
            out += str.slice(i, cmdEnd);
            i = cmdEnd;
            continue;
          }
        }

        out += wrap(str.slice(i, cmdEnd));
        i = cmdEnd;
        continue;
      }

      if (AUTO_LEAF_CHAR_RE.test(ch)) {
        out += wrap(ch);
      } else {
        out += ch;
      }
      i++;
    }
    return out;
  };

  return process(nfc);
}

/**
 * Strip nested `\htmlData{...}{...}` and `\htmlId{...}{...}` wrappers while keeping their inner LaTeX.
 */
function stripTagWrappers(str) {
  let out = '';
  let i = 0;
  while (i < str.length) {
    if (
      (str.startsWith('\\htmlData', i) && !/[a-zA-Z]/.test(str[i + 9] ?? ''))
      || (str.startsWith('\\htmlId', i) && !/[a-zA-Z]/.test(str[i + 7] ?? ''))
    ) {
      const cmdLen = str.startsWith('\\htmlData', i) ? 9 : 7;
      let j = i + cmdLen;
      while (j < str.length && /\s/.test(str[j])) j++;
      if (str[j] === '{') {
        const closeAttr = findMatchingBrace(str, j);
        if (closeAttr !== -1) {
          let k = closeAttr + 1;
          while (k < str.length && /\s/.test(str[k])) k++;
          if (str[k] === '{') {
            const closeContent = findMatchingBrace(str, k);
            if (closeContent !== -1) {
              out += stripTagWrappers(str.slice(k + 1, closeContent));
              i = closeContent + 1;
              continue;
            }
          }
        }
      }
    }
    out += str[i];
    i++;
  }
  return out;
}

/**
 * Extract normalized NFC inner text for each canonical part ID from `_preparedLatex`.
 */
function extractPreparedPartTexts(preparedLatex) {
  const map = new Map();
  if (typeof preparedLatex !== 'string' || !preparedLatex) return map;

  let i = 0;
  while (i < preparedLatex.length) {
    if (preparedLatex[i] !== '\\') {
      i++;
      continue;
    }
    const isHtmlData = preparedLatex.startsWith('\\htmlData', i) && !/[a-zA-Z]/.test(preparedLatex[i + 9] ?? '');
    const isHtmlId = !isHtmlData && preparedLatex.startsWith('\\htmlId', i) && !/[a-zA-Z]/.test(preparedLatex[i + 7] ?? '');
    if (!isHtmlData && !isHtmlId) {
      i += 2;
      continue;
    }

    let j = i + (isHtmlData ? 9 : 7);
    while (j < preparedLatex.length && /\s/.test(preparedLatex[j])) j++;
    if (preparedLatex[j] !== '{') {
      i++;
      continue;
    }
    const closeAttr = findMatchingBrace(preparedLatex, j);
    if (closeAttr === -1) {
      i++;
      continue;
    }
    const attrStr = preparedLatex.slice(j + 1, closeAttr);
    let k = closeAttr + 1;
    while (k < preparedLatex.length && /\s/.test(preparedLatex[k])) k++;
    if (preparedLatex[k] !== '{') {
      i = closeAttr + 1;
      continue;
    }
    const closeContent = findMatchingBrace(preparedLatex, k);
    if (closeContent === -1) {
      i = k + 1;
      continue;
    }

    let canonicalId = '';
    if (isHtmlId) {
      canonicalId = attrStr.trim();
    } else {
      const m = attrStr.match(/(?:^|,)\s*part\s*=\s*([^,]+)/);
      if (m) canonicalId = m[1].trim();
    }

    if (canonicalId && !map.has(canonicalId)) {
      const rawInner = preparedLatex.slice(k + 1, closeContent);
      const cleaned = stripTagWrappers(rawInner).normalize('NFC').replace(/\s+/g, ' ').trim();
      map.set(canonicalId, cleaned);
    }

    // Step into content so nested tagged groups are also extracted
    i = k + 1;
  }

  return map;
}

function getExprTokenTextMap(expr, ids) {
  const preparedTexts = extractPreparedPartTexts(expr._preparedLatex);
  const out = new Map();
  for (const id of ids) {
    let txt = preparedTexts.get(id);
    if (txt == null) {
      const part = expr.getPart(id);
      if (part?.element && typeof part.element.textContent === 'string') {
        txt = part.element.textContent.normalize('NFC').replace(/\s+/g, ' ').trim();
      }
    }
    out.set(id, (txt ?? '').normalize('NFC').trim());
  }
  return out;
}

function resolveCanonicalId(expr, keyOrId) {
  if (!keyOrId || typeof keyOrId !== 'string') return null;
  const info = expr._partRegistry?.get?.(keyOrId);
  if (info?.canonicalId) return info.canonicalId;
  const part = expr.getPart(keyOrId);
  return part?.canonicalId ?? null;
}

function getExplicitAliasesForCanonical(expr) {
  const map = new Map(); // canonicalId -> string[]
  if (!(expr._partRegistry instanceof Map)) return map;
  for (const [alias, info] of expr._partRegistry.entries()) {
    const cid = info?.canonicalId;
    if (!cid || alias === cid || isSyntheticAlias(alias)) continue;
    // Skip raw inner latex alias registered automatically for `{{ ... }}` groups
    if (isAutoGroupId(cid)) continue;
    let list = map.get(cid);
    if (!list) {
      list = [];
      map.set(cid, list);
    }
    list.push(alias);
  }
  return map;
}

function computeTextLcsPairs(srcIds, dstIds, srcTextMap, dstTextMap) {
  const m = srcIds.length;
  const n = dstIds.length;
  if (m === 0 || n === 0) return [];

  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const sTxt = srcTextMap.get(srcIds[i]) ?? '';
    for (let j = n - 1; j >= 0; j--) {
      const dTxt = dstTextMap.get(dstIds[j]) ?? '';
      if (sTxt !== '' && sTxt === dTxt) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const sTxt = srcTextMap.get(srcIds[i]) ?? '';
    const dTxt = dstTextMap.get(dstIds[j]) ?? '';
    if (sTxt !== '' && sTxt === dTxt && dp[i][j] === 1 + dp[i + 1][j + 1]) {
      pairs.push([srcIds[i], dstIds[j]]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/**
 * Match tagged tokens between `sourceExpr` and `targetExpr`.
 * Precedence:
 * 1. Explicit `opts.keyMap`
 * 2. Canonical / explicit alias ID match (excluding auto-generated `fm_g*` unless `matchAutoGroupsById: true`)
 * 3. NFC text LCS fallback (`matchByText !== false`)
 * 4. Optional 1:1 residual pairing when `transformMismatches === true`
 */
export function matchMathTokens(sourceExpr, targetExpr, opts = {}) {
  if (!sourceExpr || typeof sourceExpr.getPartIds !== 'function' || typeof sourceExpr.getPart !== 'function') {
    throw new TypeError('matchMathTokens requires a valid source MathExpr instance');
  }
  if (!targetExpr || typeof targetExpr.getPartIds !== 'function' || typeof targetExpr.getPart !== 'function') {
    throw new TypeError('matchMathTokens requires a valid target MathExpr instance');
  }

  const srcIds = sourceExpr.getPartIds();
  const dstIds = targetExpr.getPartIds();
  const dstSet = new Set(dstIds);

  const matchedSrc = new Set();
  const matchedDst = new Set();
  const pairs = [];

  const addPair = (srcId, dstId) => {
    if (!srcId || !dstId) return false;
    if (matchedSrc.has(srcId) || matchedDst.has(dstId)) return false;
    if (!dstSet.has(dstId)) return false;
    matchedSrc.add(srcId);
    matchedDst.add(dstId);
    pairs.push({ srcId, dstId });
    return true;
  };

  // 1. Explicit keyMap
  const keyMap = opts.keyMap && typeof opts.keyMap === 'object' ? opts.keyMap : null;
  if (keyMap) {
    for (const [rawSrcKey, rawDstKey] of Object.entries(keyMap)) {
      if (typeof rawDstKey !== 'string' || !rawDstKey) continue;
      const srcCan = resolveCanonicalId(sourceExpr, rawSrcKey);
      const dstCan = resolveCanonicalId(targetExpr, rawDstKey);
      if (srcCan && dstCan) {
        addPair(srcCan, dstCan);
      }
    }
  }

  // 2. Canonical / explicit alias ID match
  const matchAutoById = Boolean(opts.matchAutoGroupsById ?? (opts.matchAutoGroupsByText === false));
  const srcAliasesByCan = getExplicitAliasesForCanonical(sourceExpr);
  const dstCanByExplicitAlias = new Map();
  for (const [cid, aliases] of getExplicitAliasesForCanonical(targetExpr).entries()) {
    for (const alias of aliases) {
      if (!dstCanByExplicitAlias.has(alias)) dstCanByExplicitAlias.set(alias, cid);
    }
  }

  for (const srcId of srcIds) {
    if (matchedSrc.has(srcId)) continue;
    const isAuto = isAutoGroupId(srcId);
    if (!isAuto || matchAutoById) {
      if (dstSet.has(srcId) && !matchedDst.has(srcId)) {
        addPair(srcId, srcId);
        continue;
      }
    }
    if (!isAuto) {
      const aliases = srcAliasesByCan.get(srcId);
      if (aliases) {
        for (const alias of aliases) {
          const targetCan = dstCanByExplicitAlias.get(alias) ?? (dstSet.has(alias) ? alias : null);
          if (targetCan && addPair(srcId, targetCan)) {
            break;
          }
        }
      }
    }
  }

  // 3. NFC text LCS fallback
  if (opts.matchByText !== false) {
    const remSrc = srcIds.filter((id) => !matchedSrc.has(id));
    const remDst = dstIds.filter((id) => !matchedDst.has(id));
    if (remSrc.length > 0 && remDst.length > 0) {
      const srcTexts = getExprTokenTextMap(sourceExpr, remSrc);
      const dstTexts = getExprTokenTextMap(targetExpr, remDst);
      const lcsPairs = computeTextLcsPairs(remSrc, remDst, srcTexts, dstTexts);
      for (const [sId, dId] of lcsPairs) {
        addPair(sId, dId);
      }
    }
  }

  // 4. Optional residual 1:1 pairing
  if (opts.transformMismatches) {
    const remSrc = srcIds.filter((id) => !matchedSrc.has(id));
    const remDst = dstIds.filter((id) => !matchedDst.has(id));
    const count = Math.min(remSrc.length, remDst.length);
    for (let i = 0; i < count; i++) {
      addPair(remSrc[i], remDst[i]);
    }
  }

  const srcOrder = new Map(srcIds.map((id, idx) => [id, idx]));
  pairs.sort((a, b) => (srcOrder.get(a.srcId) ?? 0) - (srcOrder.get(b.srcId) ?? 0));

  const matched = pairs.map(({ srcId, dstId }) => ({
    srcId,
    dstId,
    srcPart: sourceExpr.getPart(srcId),
    dstPart: targetExpr.getPart(dstId),
  }));

  const exit = srcIds
    .filter((id) => !matchedSrc.has(id))
    .map((srcId) => ({ srcId, srcPart: sourceExpr.getPart(srcId) }));

  const enter = dstIds
    .filter((id) => !matchedDst.has(id))
    .map((dstId) => ({ dstId, dstPart: targetExpr.getPart(dstId) }));

  return { matched, exit, enter };
}

/**
 * Evaluate Manim-style closed-form circular chord arc between `(x0, y0)` and `(x1, y1)`.
 */
function evalPathArcPoint(x0, y0, x1, y1, p, pathArc) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const distSq = dx * dx + dy * dy;
  const halfAngle = pathArc * 0.5;

  if (distSq < 1e-12 || Math.abs(Math.sin(halfAngle)) < 1e-4) {
    return {
      x: lerp(x0, x1, p),
      y: lerp(y0, y1, p),
    };
  }

  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const cotHalf = Math.cos(halfAngle) / Math.sin(halfAngle);
  const ox = mx - 0.5 * dy * cotHalf;
  const oy = my + 0.5 * dx * cotHalf;

  const theta = p * pathArc;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const vx = x0 - ox;
  const vy = y0 - oy;

  return {
    x: ox + vx * cosT - vy * sinT,
    y: oy + vx * sinT + vy * cosT,
  };
}

function offsetBounds(bounds, dx, dy) {
  return {
    x: normZero((bounds?.x ?? 0) + dx),
    y: normZero((bounds?.y ?? 0) + dy),
    width: normZero(bounds?.width ?? 0),
    height: normZero(bounds?.height ?? 0),
  };
}

const KATEX_IGNORED_STRUCTURAL_CLS_RE = /\b(?:katex-display|katex|katex-html|katex-base|katex-strut|pstrut|vlist-s|nulldelimiter)\b/;

function getElementClassStr(el) {
  if (!el || typeof el !== 'object') return '';
  if (typeof el.className === 'string') return el.className;
  if (typeof el.getAttribute === 'function') return String(el.getAttribute('class') || '');
  return '';
}

function classifyStructuralElement(el) {
  const cls = getElementClassStr(el);
  if (/\bfrac-line\b/.test(cls)) return 'frac-line';
  if (/\b(?:sqrt-sign|hide-tail)\b/.test(cls)) return 'sqrt-sign';
  if (/\b(?:delimsizing|delim-size\d|mopen|mclose)\b/.test(cls)) {
    const txt = String(el?.textContent || '').normalize('NFC').trim();
    return `delim:${txt || 'generic'}`;
  }
  if (/\b(?:overline-line|underline-line|hline)\b/.test(cls)) return 'bar-line';
  if (/\baccent-body\b/.test(cls)) return 'accent-body';
  return 'other';
}

function withClearedAncestorTransforms(el, fn) {
  const saved = [];
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.id === 'fm-math-layer') break;
    if (typeof document !== 'undefined' && (cur === document.body || cur === document.documentElement)) break;
    if (cur.style && (cur === el || (cur.style.transform && cur.style.transform !== 'none'))) {
      saved.push([cur, cur.style.transform]);
      cur.style.transform = 'none';
    }
    cur = cur.parentNode;
  }
  try {
    return fn();
  } finally {
    for (let i = saved.length - 1; i >= 0; i--) {
      saved[i][0].style.transform = saved[i][1];
    }
  }
}

function measureStructuralElementBox(expr, el) {
  const rootEl = expr?._domElement;
  if (!rootEl || !el || !rootEl.isConnected || rootEl.offsetWidth <= 0 || rootEl.offsetHeight <= 0) {
    return null;
  }
  if (typeof rootEl.getBoundingClientRect !== 'function' || typeof el.getBoundingClientRect !== 'function') {
    return null;
  }
  return withClearedAncestorTransforms(rootEl, () => {
    const elRect = rootEl.getBoundingClientRect();
    const partRect = el.getBoundingClientRect();
    if (elRect.width <= 0 || elRect.height <= 0 || (partRect.width <= 0 && partRect.height <= 0)) {
      return null;
    }
    const scaleX = elRect.width / rootEl.offsetWidth;
    const scaleY = elRect.height / rootEl.offsetHeight;
    const w = rootEl.offsetWidth;
    const h = rootEl.offsetHeight;
    return {
      x: normZero((partRect.left - elRect.left) / scaleX - w * 0.5 + (expr.x ?? 0)),
      y: normZero((partRect.top - elRect.top) / scaleY - h * 0.5 + (expr.y ?? 0)),
      width: normZero(Math.max(1, partRect.width / scaleX)),
      height: normZero(Math.max(1, partRect.height / scaleY)),
    };
  });
}

export function matchStructuralElements(srcExpr, dstExpr) {
  const srcEls = collectUntaggedStructuralElements(srcExpr);
  const dstEls = collectUntaggedStructuralElements(dstExpr);

  const srcItems = srcEls.map((el, idx) => ({
    idx,
    el,
    kind: classifyStructuralElement(el),
    box: measureStructuralElementBox(srcExpr, el),
  }));
  const dstItems = dstEls.map((el, idx) => ({
    idx,
    el,
    kind: classifyStructuralElement(el),
    box: measureStructuralElementBox(dstExpr, el),
  }));

  const usedSrc = new Set();
  const usedDst = new Set();
  const matched = [];

  // Group by structural kind (excluding generic 'other' which still fades cleanly)
  const candidates = [];
  for (const s of srcItems) {
    if (s.kind === 'other') continue;
    for (const d of dstItems) {
      if (d.kind !== s.kind) continue;
      let dist = Math.abs(s.idx - d.idx) * 10;
      if (s.box && d.box) {
        const scx = s.box.x + s.box.width * 0.5;
        const scy = s.box.y + s.box.height * 0.5;
        const dcx = d.box.x + d.box.width * 0.5;
        const dcy = d.box.y + d.box.height * 0.5;
        dist = Math.hypot(dcx - scx, dcy - scy);
      }
      candidates.push({ s, d, dist });
    }
  }
  candidates.sort((a, b) => (a.dist - b.dist) || (a.s.idx - b.s.idx) || (a.d.idx - b.d.idx));

  for (const cand of candidates) {
    if (usedSrc.has(cand.s.idx) || usedDst.has(cand.d.idx)) continue;
    usedSrc.add(cand.s.idx);
    usedDst.add(cand.d.idx);
    matched.push({
      kind: cand.s.kind,
      srcEl: cand.s.el,
      dstEl: cand.d.el,
      srcBox: cand.s.box,
      dstBox: cand.d.box,
    });
  }

  const exit = srcItems.filter((s) => !usedSrc.has(s.idx)).map((s) => s.el);
  const enter = dstItems.filter((d) => !usedDst.has(d.idx)).map((d) => d.el);
  return { matched, exit, enter };
}

function collectUntaggedStructuralElements(expr) {
  const root = expr?._contentElement;
  if (!root || !root.children || root.children.length === 0) return [];

  const partSet = new Set();
  if (typeof root.querySelectorAll === 'function') {
    for (const el of root.querySelectorAll('[data-part]')) partSet.add(el);
    for (const el of root.querySelectorAll('[id]')) partSet.add(el);
  }
  if (expr?._partElements instanceof Map) {
    for (const el of expr._partElements.values()) {
      if (el) partSet.add(el);
    }
  }

  const structural = [];
  const visit = (node, insideKatexHtml) => {
    if (!node || typeof node !== 'object' || node.nodeType === 3) return false;
    const isTagged = partSet.has(node)
      || Boolean(node.attributes?.['data-part'] || node.dataset?.part || node.id);
    if (isTagged) return true;

    const cls = getElementClassStr(node);
    const nextInHtml = insideKatexHtml || /\bkatex-html\b/.test(cls);
    const isPriorityStruct = nextInHtml
      && !KATEX_IGNORED_STRUCTURAL_CLS_RE.test(cls)
      && /\b(?:frac-line|hide-tail|sqrt-sign|delimsizing|delim-size\d|overline-line|underline-line|hline)\b/.test(cls);

    if (isPriorityStruct) {
      structural.push(node);
      return false;
    }

    const children = node.children ? Array.from(node.children) : [];
    let hasTaggedChild = false;
    for (const ch of children) {
      if (visit(ch, nextInHtml)) {
        hasTaggedChild = true;
      }
    }
    if (hasTaggedChild) return true;

    if (nextInHtml && !KATEX_IGNORED_STRUCTURAL_CLS_RE.test(cls)) {
      const isStructuralClass = /\b(?:mop|accent-body|mopen|mclose)\b/.test(cls);
      const hasSvgOrText = Boolean(node.textContent && node.textContent.trim())
        || children.some((c) => String(c?.tagName || '').toLowerCase() === 'svg');
      if (isStructuralClass || hasSvgOrText) {
        structural.push(node);
      }
    }
    return false;
  };

  visit(root, false);
  return structural;
}

function collectExprSpanElements(expr) {
  const els = new Set();
  const root = expr?._contentElement;
  if (root && typeof root.querySelectorAll === 'function') {
    for (const el of root.querySelectorAll('[data-part]')) els.add(el);
    for (const el of root.querySelectorAll('[id]')) els.add(el);
  }
  if (expr?._partElements instanceof Map) {
    for (const el of expr._partElements.values()) {
      if (el) els.add(el);
    }
  }
  for (const el of collectUntaggedStructuralElements(expr)) {
    els.add(el);
  }
  return Array.from(els);
}

function snapshotSpanStyles(elements) {
  return elements.map((el) => ({
    el,
    transform: el?.style?.transform ?? '',
    display: el?.style?.display ?? '',
    transformOrigin: el?.style?.transformOrigin ?? '',
    opacity: el?.style?.opacity ?? '',
  }));
}

function restoreSpanStyles(snapshots) {
  for (const snap of snapshots) {
    if (!snap.el?.style) continue;
    snap.el.style.transform = snap.transform;
    snap.el.style.display = snap.display;
    snap.el.style.transformOrigin = snap.transformOrigin;
    snap.el.style.opacity = snap.opacity;
  }
}

function clearSpanInlineOverrides(elements) {
  for (const el of elements) {
    if (!el?.style) continue;
    el.style.transform = '';
    el.style.display = '';
    el.style.transformOrigin = '';
    el.style.opacity = '';
  }
}

function getPartStyleMotionProps(expr, partId) {
  const res = { scale: 1, opacity: 1, offsetX: 0, offsetY: 0 };
  if (!expr || !expr.partStyles || typeof expr.partStyles !== 'object') return res;
  const targetEl = expr._partElements?.get?.(partId);
  for (const [key, st] of Object.entries(expr.partStyles)) {
    if (!st || typeof st !== 'object') continue;
    const cids = typeof expr._resolveCanonicalIdsForKey === 'function'
      ? expr._resolveCanonicalIdsForKey(key)
      : [key];
    const matches = cids.includes(partId)
      || (targetEl && cids.some((cid) => expr._partElements?.get?.(cid) === targetEl));
    if (!matches) continue;
    if (typeof st.opacity === 'number' && Number.isFinite(st.opacity)) {
      res.opacity = clamp(st.opacity, 0, 1);
    }
    const hasScale = typeof st.scale === 'number' && Number.isFinite(st.scale) && Math.abs(st.scale - 1) > 1e-6;
    const hasOff = (typeof st.offsetX === 'number' && Math.abs(st.offsetX) > 1e-6)
      || (typeof st.offsetY === 'number' && Math.abs(st.offsetY) > 1e-6);
    if (hasScale || hasOff) {
      res.offsetX = Number.isFinite(st.offsetX) ? st.offsetX : 0;
      res.offsetY = Number.isFinite(st.offsetY) ? st.offsetY : 0;
      res.scale = Number.isFinite(st.scale) ? st.scale : 1;
    }
  }
  return res;
}

export class TransformMatchingMath extends Node {
  constructor(opts = {}) {
    const rawSource = opts.source ?? opts.from;
    const rawTarget = opts.target ?? opts.to;
    if (rawSource == null || rawTarget == null) {
      throw new TypeError('TransformMatchingMath requires both "source" and "target"');
    }
    const isSrcValid = typeof rawSource === 'string' || rawSource instanceof MathExpr;
    const isDstValid = typeof rawTarget === 'string' || rawTarget instanceof MathExpr;
    if (!isSrcValid || !isDstValid) {
      throw new TypeError('TransformMatchingMath "source" and "target" must be MathExpr instances or LaTeX strings');
    }

    super({ idPrefix: 'tmath', ...opts });

    this.progress = clamp(Number(opts.progress ?? 0), 0, 1);
    this.pathArc = Number(opts.pathArc ?? 0);
    if (!Number.isFinite(this.pathArc)) {
      throw new RangeError(`TransformMatchingMath pathArc must be finite, got ${opts.pathArc}`);
    }
    this.transformMismatches = Boolean(opts.transformMismatches ?? false);
    this.fadeScale = Number(opts.fadeScale ?? 0.82);
    this.matchByText = opts.matchByText !== false;
    this.matchAutoGroupsById = opts.matchAutoGroupsById ?? false;
    this.autoTokenize = opts.autoTokenize !== false;
    this.keyMap = opts.keyMap && typeof opts.keyMap === 'object' ? { ...opts.keyMap } : {};

    this.fontSize = opts.fontSize ?? (rawSource instanceof MathExpr ? rawSource.fontSize : 42);
    this._hasExplicitColor = opts.color !== undefined;
    this.color = opts.color ?? (rawSource instanceof MathExpr ? rawSource.color : PALETTE.inkPure);
    this.displayMode = opts.displayMode ?? (rawSource instanceof MathExpr ? rawSource.displayMode : true);
    this.throwOnError = opts.throwOnError ?? (rawSource instanceof MathExpr ? rawSource.throwOnError : true);
    this.macros = opts.macros
      ? { ...opts.macros }
      : (rawSource instanceof MathExpr ? { ...rawSource.macros } : {});

    this._renderGate = opts.renderGate ?? null;
    this._katex = opts.katex ?? (rawSource instanceof MathExpr ? rawSource._katex : null) ?? undefined;

    const srcX = opts.sourceOffset?.x ?? (opts.x === undefined && rawSource instanceof MathExpr ? rawSource.x : 0);
    const srcY = opts.sourceOffset?.y ?? (opts.y === undefined && rawSource instanceof MathExpr ? rawSource.y : 0);
    const dstX = opts.targetOffset?.x ?? (opts.x === undefined && rawTarget instanceof MathExpr ? rawTarget.x : 0);
    const dstY = opts.targetOffset?.y ?? (opts.y === undefined && rawTarget instanceof MathExpr ? rawTarget.y : 0);

    this._sourceExpr = this._buildInternalExpr(rawSource, `${this.id}_src`, srcX, srcY);
    this._targetExpr = this._buildInternalExpr(rawTarget, `${this.id}_dst`, dstX, dstY);

    this._domElement = null;
    this._sourceHost = null;
    this._targetHost = null;
    this._matchCacheKey = '';
    this._matchResult = null;
    this._lastStructuralMatches = [];
  }

  getStructuralMatches() {
    return [...this._lastStructuralMatches];
  }

  _maybeAutoInstrument(rawLatex, fallbackId, displayMode, throwOnError, macros) {
    const nfc = String(rawLatex).normalize('NFC');
    if (!this.autoTokenize) return nfc;
    if (instrumentLatex(nfc, fallbackId).orderedParts.length > 0) return nfc;
    const candidate = autoInstrumentLatex(nfc, fallbackId);
    const katexLib = this._katex ?? globalThis.katex ?? katexEsm;
    if (katexLib && typeof katexLib.__renderToHTMLTree === 'function') {
      try {
        katexLib.__renderToHTMLTree(candidate, {
          displayMode,
          trust: fremionKatexTrust,
          strict: false,
          throwOnError: true,
          macros,
        });
      } catch {
        return nfc;
      }
    }
    return candidate;
  }

  _buildInternalExpr(input, fallbackId, offsetX, offsetY) {
    if (input instanceof MathExpr) {
      const dm = input.displayMode ?? this.displayMode;
      const toe = input.throwOnError ?? this.throwOnError;
      const mac = { ...this.macros, ...(input.macros || {}) };
      const subs = Array.isArray(input.substringsToIsolate) && input.substringsToIsolate.length > 0
        ? [...input.substringsToIsolate]
        : null;
      const shouldAuto = this.autoTokenize && input.getPartIds().length === 0 && !input.parts && !subs;
      const latex = shouldAuto
        ? this._maybeAutoInstrument(input.latex, fallbackId, dm, toe, mac)
        : input.latex;
      const exprColor = this._hasExplicitColor ? this.color : (input.color ?? this.color);
      const exprPartColors = input.partColors && typeof input.partColors === 'object' && Object.keys(input.partColors).length > 0
        ? { ...input.partColors }
        : undefined;
      const exprPartStyles = input.partStyles && typeof input.partStyles === 'object' && Object.keys(input.partStyles).length > 0
        ? Object.fromEntries(
            Object.entries(input.partStyles).map(([k, v]) => [k, v && typeof v === 'object' ? { ...v } : v]),
          )
        : undefined;
      const built = new MathExpr({
        id: input._explicitId ? input.id : fallbackId,
        latex,
        fontSize: this.fontSize,
        color: exprColor,
        displayMode: dm,
        throwOnError: toe,
        macros: mac,
        parts: input.parts,
        ...(subs ? { substringsToIsolate: subs } : {}),
        ...(exprPartColors ? { partColors: exprPartColors } : {}),
        ...(exprPartStyles ? { partStyles: exprPartStyles } : {}),
        x: offsetX,
        y: offsetY,
        katex: this._katex ?? input._katex,
        renderGate: this._renderGate,
      });
      if (input._scopedHtmlIdOwner) {
        built._scopedHtmlIdOwner = input._scopedHtmlIdOwner;
        built._renderedSignature = '';
        built._ensurePrepared();
      }
      return built;
    }
    const latex = this._maybeAutoInstrument(
      String(input),
      fallbackId,
      this.displayMode,
      this.throwOnError,
      this.macros,
    );
    return new MathExpr({
      id: fallbackId,
      latex,
      fontSize: this.fontSize,
      color: this.color,
      displayMode: this.displayMode,
      throwOnError: this.throwOnError,
      macros: this.macros,
      x: offsetX,
      y: offsetY,
      katex: this._katex,
      renderGate: this._renderGate,
    });
  }

  _getMatchPlan() {
    this._sourceExpr._ensurePrepared();
    this._targetExpr._ensurePrepared();
    const key = JSON.stringify([
      this._sourceExpr._preparedLatex,
      this._targetExpr._preparedLatex,
      this._sourceExpr.macros || {},
      this._targetExpr.macros || {},
      Boolean(this.matchByText),
      Boolean(this.matchAutoGroupsById),
      Boolean(this.transformMismatches),
      this.keyMap || {},
    ]);

    if (this._matchCacheKey !== key || !this._matchResult) {
      this._matchResult = matchMathTokens(this._sourceExpr, this._targetExpr, {
        keyMap: this.keyMap,
        matchByText: this.matchByText,
        matchAutoGroupsById: this.matchAutoGroupsById,
        transformMismatches: this.transformMismatches,
      });
      this._matchCacheKey = key;
    }
    return this._matchResult;
  }

  _ensureDomRendered() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }

    const srcDom = this._sourceExpr.getDomElement();
    const dstDom = this._targetExpr.getDomElement();

    if (!this._domElement) {
      this._domElement = document.createElement('div');
      this._domElement.className = 'fm-math-node fm-tmath-node';
      if (this._domElement.dataset) {
        this._domElement.dataset.nodeId = this.id;
      }
      this._domElement.style.position = 'relative';
      this._domElement.style.display = 'inline-block';
      this._domElement.style.pointerEvents = 'none';
      this._domElement.style.lineHeight = 'normal';

      this._sourceHost = document.createElement('div');
      this._sourceHost.className = 'fm-tmath-host fm-tmath-source';
      this._sourceHost.style.position = 'absolute';
      this._sourceHost.style.left = '50%';
      this._sourceHost.style.top = '50%';
      this._sourceHost.style.pointerEvents = 'none';

      this._targetHost = document.createElement('div');
      this._targetHost.className = 'fm-tmath-host fm-tmath-target';
      this._targetHost.style.position = 'absolute';
      this._targetHost.style.left = '50%';
      this._targetHost.style.top = '50%';
      this._targetHost.style.pointerEvents = 'none';

      if (srcDom) this._sourceHost.appendChild(srcDom);
      if (dstDom) this._targetHost.appendChild(dstDom);
      this._domElement.appendChild(this._sourceHost);
      this._domElement.appendChild(this._targetHost);
    }

    return this._domElement;
  }

  _clearAllPartOverrides() {
    const srcSpans = collectExprSpanElements(this._sourceExpr);
    const dstSpans = collectExprSpanElements(this._targetExpr);
    clearSpanInlineOverrides(srcSpans);
    clearSpanInlineOverrides(dstSpans);
  }

  _computeBoundsUnstyled(p) {
    const prevSrcSuspend = this._sourceExpr._suspendPartStyleTransforms;
    const prevDstSuspend = this._targetExpr._suspendPartStyleTransforms;
    this._sourceExpr._suspendPartStyleTransforms = true;
    this._targetExpr._suspendPartStyleTransforms = true;
    const savedAncestors = [];
    if (this._domElement && this._domElement.isConnected) {
      let cur = this._domElement;
      while (cur && cur.nodeType === 1) {
        if (cur.id === 'fm-math-layer') break;
        if (typeof document !== 'undefined' && (cur === document.body || cur === document.documentElement)) break;
        if (cur.style && cur.style.transform && cur.style.transform !== 'none') {
          savedAncestors.push([cur, cur.style.transform]);
          cur.style.transform = 'none';
        }
        cur = cur.parentNode;
      }
    }
    try {
      if (p <= 1e-6) {
        return offsetBounds(this._sourceExpr.getLocalBounds(), this._sourceExpr.x, this._sourceExpr.y);
      }
      if (p >= 1 - 1e-6) {
        return offsetBounds(this._targetExpr.getLocalBounds(), this._targetExpr.x, this._targetExpr.y);
      }

      const plan = this._getMatchPlan();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      const include = (x, y, w, h) => {
        if (!(w > 0 || h > 0)) return;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + w > maxX) maxX = x + w;
        if (y + h > maxY) maxY = y + h;
      };

      const srcTexts = getExprTokenTextMap(this._sourceExpr, plan.matched.map((m) => m.srcId));
      const dstTexts = getExprTokenTextMap(this._targetExpr, plan.matched.map((m) => m.dstId));

      const matchedPairs = [];
      for (const pair of plan.matched) {
        const sp = this._sourceExpr.getPart(pair.srcId);
        const dp = this._targetExpr.getPart(pair.dstId);
        if (!sp || !dp) continue;
        const sb = offsetBounds(sp.localBounds, this._sourceExpr.x, this._sourceExpr.y);
        const db = offsetBounds(dp.localBounds, this._targetExpr.x, this._targetExpr.y);
        const srcStyle = getPartStyleMotionProps(this._sourceExpr, pair.srcId);
        const dstStyle = getPartStyleMotionProps(this._targetExpr, pair.dstId);
        const srcCx = sb.x + sb.width * 0.5;
        const srcCy = sb.y + sb.height * 0.5;
        const dstCx = db.x + db.width * 0.5;
        const dstCy = db.y + db.height * 0.5;
        const srcEffCx = srcCx + srcStyle.offsetX;
        const srcEffCy = srcCy + srcStyle.offsetY;
        const dstEffCx = dstCx + dstStyle.offsetX;
        const dstEffCy = dstCy + dstStyle.offsetY;
        const curCenter = evalPathArcPoint(srcEffCx, srcEffCy, dstEffCx, dstEffCy, p, this.pathArc);
        const curW = lerp(sb.width * srcStyle.scale, db.width * dstStyle.scale, p);
        const curH = lerp(sb.height * srcStyle.scale, db.height * dstStyle.scale, p);
        include(curCenter.x - curW * 0.5, curCenter.y - curH * 0.5, curW, curH);
        matchedPairs.push({
          pair,
          sp,
          dp,
          sb,
          db,
          srcStyle,
          dstStyle,
          srcCx,
          srcCy,
          dstCx,
          dstCy,
          curCenter,
          srcText: srcTexts.get(pair.srcId) ?? '',
          dstText: dstTexts.get(pair.dstId) ?? '',
        });
      }

      const exitItems = [];
      const exitScale = lerp(1, this.fadeScale, p);
      for (const ex of plan.exit) {
        const sp = this._sourceExpr.getPart(ex.srcId);
        if (!sp) continue;
        const sb = offsetBounds(sp.localBounds, this._sourceExpr.x, this._sourceExpr.y);
        const srcStyle = getPartStyleMotionProps(this._sourceExpr, ex.srcId);
        const cx = sb.x + sb.width * 0.5 + srcStyle.offsetX;
        const cy = sb.y + sb.height * 0.5 + srcStyle.offsetY;
        const effScale = srcStyle.scale * exitScale;
        const w = sb.width * effScale;
        const h = sb.height * effScale;
        include(cx - w * 0.5, cy - h * 0.5, w, h);
        exitItems.push({ el: sp.element, srcStyle });
      }

      const enterItems = [];
      const enterScale = lerp(this.fadeScale, 1, p);
      for (const en of plan.enter) {
        const dp = this._targetExpr.getPart(en.dstId);
        if (!dp) continue;
        const db = offsetBounds(dp.localBounds, this._targetExpr.x, this._targetExpr.y);
        const dstStyle = getPartStyleMotionProps(this._targetExpr, en.dstId);
        const cx = db.x + db.width * 0.5 + dstStyle.offsetX;
        const cy = db.y + db.height * 0.5 + dstStyle.offsetY;
        const effScale = dstStyle.scale * enterScale;
        const w = db.width * effScale;
        const h = db.height * effScale;
        include(cx - w * 0.5, cy - h * 0.5, w, h);
        enterItems.push({ el: dp.element, dstStyle });
      }

      if (!Number.isFinite(minX)) {
        const sb = offsetBounds(this._sourceExpr.getLocalBounds(), this._sourceExpr.x, this._sourceExpr.y);
        const db = offsetBounds(this._targetExpr.getLocalBounds(), this._targetExpr.x, this._targetExpr.y);
        include(sb.x, sb.y, sb.width, sb.height);
        include(db.x, db.y, db.width, db.height);
      }

      const bounds = Number.isFinite(minX)
        ? {
            x: normZero(minX),
            y: normZero(minY),
            width: normZero(Math.max(0, maxX - minX)),
            height: normZero(Math.max(0, maxY - minY)),
          }
        : { x: 0, y: 0, width: 0, height: 0 };

      return { bounds, matchedPairs, exitItems, enterItems, plan };
    } finally {
      for (let i = savedAncestors.length - 1; i >= 0; i--) {
        savedAncestors[i][0].style.transform = savedAncestors[i][1];
      }
      this._sourceExpr._suspendPartStyleTransforms = prevSrcSuspend;
      this._targetExpr._suspendPartStyleTransforms = prevDstSuspend;
    }
  }

  _syncDomTransform(rawProgress = this.progress) {
    const p = clamp(Number(rawProgress ?? 0), 0, 1);
    const el = this._ensureDomRendered();
    if (!el || !this._sourceHost || !this._targetHost) return null;

    if (this._domElement.dataset) {
      this._domElement.dataset.nodeId = this.id;
    }

    // Seek-invariance: always clear prior-frame span overrides BEFORE measuring parts
    this._clearAllPartOverrides();

    this._sourceHost.style.transform = `translate(calc(-50% + ${normZero(this._sourceExpr.x)}px), calc(-50% + ${normZero(this._sourceExpr.y)}px))`;
    this._targetHost.style.transform = `translate(calc(-50% + ${normZero(this._targetExpr.x)}px), calc(-50% + ${normZero(this._targetExpr.y)}px))`;

    if (p <= 1e-6) {
      this._lastStructuralMatches = [];
      const b = offsetBounds(this._sourceExpr.getLocalBounds(), this._sourceExpr.x, this._sourceExpr.y);
      el.style.width = `${Math.max(1, b.width)}px`;
      el.style.height = `${Math.max(1, b.height)}px`;
      this._sourceHost.style.visibility = 'visible';
      this._sourceHost.style.opacity = '1';
      this._targetHost.style.visibility = 'hidden';
      this._targetHost.style.opacity = '0';
      return el;
    }

    if (p >= 1 - 1e-6) {
      this._lastStructuralMatches = [];
      const b = offsetBounds(this._targetExpr.getLocalBounds(), this._targetExpr.x, this._targetExpr.y);
      el.style.width = `${Math.max(1, b.width)}px`;
      el.style.height = `${Math.max(1, b.height)}px`;
      this._sourceHost.style.visibility = 'hidden';
      this._sourceHost.style.opacity = '0';
      this._targetHost.style.visibility = 'visible';
      this._targetHost.style.opacity = '1';
      return el;
    }

    const { bounds, matchedPairs, exitItems, enterItems } = this._computeBoundsUnstyled(p);
    el.style.width = `${Math.max(1, bounds.width)}px`;
    el.style.height = `${Math.max(1, bounds.height)}px`;

    this._sourceHost.style.visibility = 'visible';
    this._sourceHost.style.opacity = '1';
    this._targetHost.style.visibility = 'visible';
    this._targetHost.style.opacity = '1';

    for (const m of matchedPairs) {
      const srcEl = m.sp.element;
      const dstEl = m.dp.element;
      const sSc = m.srcStyle?.scale ?? 1;
      const dSc = m.dstStyle?.scale ?? 1;
      const sOp = m.srcStyle?.opacity ?? 1;
      const dOp = m.dstStyle?.opacity ?? 1;
      const styleOpacity = lerp(sOp, dOp, p);
      const targetSx = m.sb.width > 1e-6 ? (m.db.width * dSc) / m.sb.width : dSc;
      const targetSy = m.sb.height > 1e-6 ? (m.db.height * dSc) / m.sb.height : dSc;
      const invSx = m.db.width > 1e-6 ? (m.sb.width * sSc) / m.db.width : sSc;
      const invSy = m.db.height > 1e-6 ? (m.sb.height * sSc) / m.db.height : sSc;
      const isIdentical = m.srcText === m.dstText;
      const srcOpacity = (isIdentical
        ? (p < 0.5 ? 1 : 0)
        : clamp(Math.cos(p * Math.PI * 0.5) * 1.15, 0, 1)) * styleOpacity;
      const dstOpacity = (isIdentical
        ? (p < 0.5 ? 0 : 1)
        : clamp(Math.sin(p * Math.PI * 0.5) * 1.15, 0, 1)) * styleOpacity;

      if (srcEl?.style) {
        const dx = m.curCenter.x - m.srcCx;
        const dy = m.curCenter.y - m.srcCy;
        const sx = lerp(sSc, targetSx, p);
        const sy = lerp(sSc, targetSy, p);
        srcEl.style.display = 'inline-block';
        srcEl.style.transformOrigin = 'center center';
        srcEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        srcEl.style.opacity = String(normZero(srcOpacity));
      }
      if (dstEl?.style) {
        const dx = m.curCenter.x - m.dstCx;
        const dy = m.curCenter.y - m.dstCy;
        const sx = lerp(invSx, dSc, p);
        const sy = lerp(invSy, dSc, p);
        dstEl.style.display = 'inline-block';
        dstEl.style.transformOrigin = 'center center';
        dstEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        dstEl.style.opacity = String(normZero(dstOpacity));
      }
    }

    const exitScale = lerp(1, this.fadeScale, p);
    const exitOpacity = normZero(1 - p);
    for (const item of exitItems) {
      const srcEl = item.el;
      if (srcEl?.style) {
        const sSc = item.srcStyle?.scale ?? 1;
        const sOp = item.srcStyle?.opacity ?? 1;
        const sOx = item.srcStyle?.offsetX ?? 0;
        const sOy = item.srcStyle?.offsetY ?? 0;
        const effScale = sSc * exitScale;
        const hasOff = Math.abs(sOx) > 1e-6 || Math.abs(sOy) > 1e-6;
        srcEl.style.display = 'inline-block';
        srcEl.style.transformOrigin = 'center center';
        srcEl.style.transform = hasOff
          ? `translate(${sOx.toFixed(4)}px, ${sOy.toFixed(4)}px) scale(${effScale.toFixed(4)})`
          : `scale(${effScale.toFixed(4)})`;
        srcEl.style.opacity = String(normZero(sOp * (1 - p)));
      }
    }

    const enterScale = lerp(this.fadeScale, 1, p);
    const enterOpacity = normZero(p);
    for (const item of enterItems) {
      const dstEl = item.el;
      if (dstEl?.style) {
        const dSc = item.dstStyle?.scale ?? 1;
        const dOp = item.dstStyle?.opacity ?? 1;
        const dOx = item.dstStyle?.offsetX ?? 0;
        const dOy = item.dstStyle?.offsetY ?? 0;
        const effScale = dSc * enterScale;
        const hasOff = Math.abs(dOx) > 1e-6 || Math.abs(dOy) > 1e-6;
        dstEl.style.display = 'inline-block';
        dstEl.style.transformOrigin = 'center center';
        dstEl.style.transform = hasOff
          ? `translate(${dOx.toFixed(4)}px, ${dOy.toFixed(4)}px) scale(${effScale.toFixed(4)})`
          : `scale(${effScale.toFixed(4)})`;
        dstEl.style.opacity = String(normZero(dOp * p));
      }
    }

    const structPlan = matchStructuralElements(this._sourceExpr, this._targetExpr);
    this._lastStructuralMatches = structPlan.matched.map((m) => ({
      kind: m.kind,
      srcBox: m.srcBox,
      dstBox: m.dstBox,
    }));

    const structSrcOpacity = exitOpacity;
    const structDstOpacity = enterOpacity;
    for (const pair of structPlan.matched) {
      if (pair.srcBox && pair.dstBox) {
        const srcCx = pair.srcBox.x + pair.srcBox.width * 0.5;
        const srcCy = pair.srcBox.y + pair.srcBox.height * 0.5;
        const dstCx = pair.dstBox.x + pair.dstBox.width * 0.5;
        const dstCy = pair.dstBox.y + pair.dstBox.height * 0.5;
        const curCenter = evalPathArcPoint(srcCx, srcCy, dstCx, dstCy, p, this.pathArc);
        const targetSx = pair.srcBox.width > 1e-6 ? pair.dstBox.width / pair.srcBox.width : 1;
        const targetSy = pair.srcBox.height > 1e-6 ? pair.dstBox.height / pair.srcBox.height : 1;
        const invSx = pair.dstBox.width > 1e-6 ? pair.srcBox.width / pair.dstBox.width : 1;
        const invSy = pair.dstBox.height > 1e-6 ? pair.srcBox.height / pair.dstBox.height : 1;

        if (pair.srcEl?.style) {
          const dx = curCenter.x - srcCx;
          const dy = curCenter.y - srcCy;
          pair.srcEl.style.display = 'inline-block';
          pair.srcEl.style.transformOrigin = 'center center';
          pair.srcEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${lerp(1, targetSx, p).toFixed(4)}, ${lerp(1, targetSy, p).toFixed(4)})`;
          pair.srcEl.style.opacity = String(normZero(structSrcOpacity));
        }
        if (pair.dstEl?.style) {
          const dx = curCenter.x - dstCx;
          const dy = curCenter.y - dstCy;
          pair.dstEl.style.display = 'inline-block';
          pair.dstEl.style.transformOrigin = 'center center';
          pair.dstEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${lerp(invSx, 1, p).toFixed(4)}, ${lerp(invSy, 1, p).toFixed(4)})`;
          pair.dstEl.style.opacity = String(normZero(structDstOpacity));
        }
      } else {
        if (pair.srcEl?.style) pair.srcEl.style.opacity = String(normZero(structSrcOpacity));
        if (pair.dstEl?.style) pair.dstEl.style.opacity = String(normZero(structDstOpacity));
      }
    }

    for (const structEl of structPlan.exit) {
      if (structEl?.style) {
        structEl.style.opacity = String(exitOpacity);
      }
    }
    for (const structEl of structPlan.enter) {
      if (structEl?.style) {
        structEl.style.opacity = String(enterOpacity);
      }
    }

    return el;
  }

  getDomElement() {
    if (typeof document === 'undefined') return null;
    return this._syncDomTransform(this.progress);
  }

  getLocalBounds() {
    const p = clamp(Number(this.progress ?? 0), 0, 1);

    if (typeof document !== 'undefined') {
      if (!this._domElement) {
        this._ensureDomRendered();
      }
      const spans = [
        ...collectExprSpanElements(this._sourceExpr),
        ...collectExprSpanElements(this._targetExpr),
      ];
      const snap = snapshotSpanStyles(spans);
      const prevSrcSuspend = this._sourceExpr._suspendPartStyleTransforms;
      const prevDstSuspend = this._targetExpr._suspendPartStyleTransforms;
      this._sourceExpr._suspendPartStyleTransforms = true;
      this._targetExpr._suspendPartStyleTransforms = true;
      try {
        this._ensureDomRendered();
        const latestSpans = [
          ...collectExprSpanElements(this._sourceExpr),
          ...collectExprSpanElements(this._targetExpr),
        ];
        clearSpanInlineOverrides(latestSpans);
        if (p <= 1e-6 || p >= 1 - 1e-6) {
          return this._computeBoundsUnstyled(p);
        }
        return this._computeBoundsUnstyled(p).bounds;
      } finally {
        this._sourceExpr._suspendPartStyleTransforms = prevSrcSuspend;
        this._targetExpr._suspendPartStyleTransforms = prevDstSuspend;
        restoreSpanStyles(snap);
      }
    }

    this._sourceExpr._ensureNodeMetrics();
    this._targetExpr._ensureNodeMetrics();
    if (p <= 1e-6 || p >= 1 - 1e-6) {
      return this._computeBoundsUnstyled(p);
    }
    return this._computeBoundsUnstyled(p).bounds;
  }

  getAnalyticalBounds() {
    const p = clamp(Number(this.progress ?? 0), 0, 1);
    const srcMetrics = this._sourceExpr._ensureNodeMetrics();
    const dstMetrics = this._targetExpr._ensureNodeMetrics();
    if (p <= 1e-6) {
      return offsetBounds(srcMetrics.bounds, this._sourceExpr.x, this._sourceExpr.y);
    }
    if (p >= 1 - 1e-6) {
      return offsetBounds(dstMetrics.bounds, this._targetExpr.x, this._targetExpr.y);
    }

    const plan = this._getMatchPlan();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x, y, w, h) => {
      if (!(w > 0 || h > 0)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    };

    const getAnalyticalPartBounds = (expr, metrics, tokenId) => {
      const target = expr._partRegistry?.get?.(String(tokenId));
      if (!target) return metrics.bounds;
      const b = metrics.partBounds.get(`${target.type}:${target.attrVal}`);
      return b ? { ...b } : { ...metrics.bounds };
    };

    for (const pair of plan.matched) {
      const sb = offsetBounds(
        getAnalyticalPartBounds(this._sourceExpr, srcMetrics, pair.srcId),
        this._sourceExpr.x,
        this._sourceExpr.y,
      );
      const db = offsetBounds(
        getAnalyticalPartBounds(this._targetExpr, dstMetrics, pair.dstId),
        this._targetExpr.x,
        this._targetExpr.y,
      );
      const curCenter = evalPathArcPoint(
        sb.x + sb.width * 0.5,
        sb.y + sb.height * 0.5,
        db.x + db.width * 0.5,
        db.y + db.height * 0.5,
        p,
        this.pathArc,
      );
      const curW = lerp(sb.width, db.width, p);
      const curH = lerp(sb.height, db.height, p);
      include(curCenter.x - curW * 0.5, curCenter.y - curH * 0.5, curW, curH);
    }

    const exitScale = lerp(1, this.fadeScale, p);
    for (const ex of plan.exit) {
      const sb = offsetBounds(
        getAnalyticalPartBounds(this._sourceExpr, srcMetrics, ex.srcId),
        this._sourceExpr.x,
        this._sourceExpr.y,
      );
      const w = sb.width * exitScale;
      const h = sb.height * exitScale;
      include(sb.x + sb.width * 0.5 - w * 0.5, sb.y + sb.height * 0.5 - h * 0.5, w, h);
    }

    const enterScale = lerp(this.fadeScale, 1, p);
    for (const en of plan.enter) {
      const db = offsetBounds(
        getAnalyticalPartBounds(this._targetExpr, dstMetrics, en.dstId),
        this._targetExpr.x,
        this._targetExpr.y,
      );
      const w = db.width * enterScale;
      const h = db.height * enterScale;
      include(db.x + db.width * 0.5 - w * 0.5, db.y + db.height * 0.5 - h * 0.5, w, h);
    }

    if (!Number.isFinite(minX)) {
      const sb = offsetBounds(srcMetrics.bounds, this._sourceExpr.x, this._sourceExpr.y);
      const db = offsetBounds(dstMetrics.bounds, this._targetExpr.x, this._targetExpr.y);
      include(sb.x, sb.y, sb.width, sb.height);
      include(db.x, db.y, db.width, db.height);
    }

    return Number.isFinite(minX)
      ? {
          x: normZero(minX),
          y: normZero(minY),
          width: normZero(Math.max(0, maxX - minX)),
          height: normZero(Math.max(0, maxY - minY)),
        }
      : { x: 0, y: 0, width: 0, height: 0 };
  }

  draw(_ctx, _t, _stage) {
    if (typeof document !== 'undefined') {
      this._syncDomTransform(this.progress);
    } else {
      this._sourceExpr._ensureNodeMetrics();
      this._targetExpr._ensureNodeMetrics();
    }
  }

  _resyncInternalIds() {
    if (this._sourceExpr) {
      this._sourceExpr.id = `${this.id}_src`;
      this._sourceExpr._explicitId = true;
      this._sourceExpr._ensurePrepared();
    }
    if (this._targetExpr) {
      this._targetExpr.id = `${this.id}_dst`;
      this._targetExpr._explicitId = true;
      this._targetExpr._ensurePrepared();
    }
    this._matchCacheKey = '';
    this._matchResult = null;
  }

  _attachStage(stage) {
    const prevId = this.id;
    super._attachStage(stage);
    if (this.id !== prevId) {
      this._resyncInternalIds();
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const nextId = safeOpts.id != null
      ? String(safeOpts.id)
      : (this.id === this._idPrefix ? `${this._idPrefix}_copy` : this._idPrefix);
    const cloned = new TransformMatchingMath({
      ...(safeOpts.id != null ? { id: safeOpts.id } : {}),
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
      source: this._sourceExpr.copy({ id: `${nextId}_src` }),
      target: this._targetExpr.copy({ id: `${nextId}_dst` }),
      sourceOffset: { x: this._sourceExpr.x, y: this._sourceExpr.y },
      targetOffset: { x: this._targetExpr.x, y: this._targetExpr.y },
      progress: this.progress,
      pathArc: this.pathArc,
      transformMismatches: this.transformMismatches,
      fadeScale: this.fadeScale,
      matchByText: this.matchByText,
      matchAutoGroupsById: this.matchAutoGroupsById,
      autoTokenize: this.autoTokenize,
      keyMap: deepClone(this.keyMap),
      fontSize: this.fontSize,
      ...(this._hasExplicitColor ? { color: clonePaint(this.color) } : {}),
      displayMode: this.displayMode,
      throwOnError: this.throwOnError,
      macros: this.macros ? deepClone(this.macros) : {},
      katex: this._katex,
    });
    this._finalizeCopy(cloned, safeOpts);
    cloned._resyncInternalIds();
    cloned._domElement = null;
    cloned._sourceHost = null;
    cloned._targetHost = null;
    cloned._renderGate = null;
    cloned._matchCacheKey = '';
    cloned._matchResult = null;
    cloned._lastStructuralMatches = [];
    return cloned;
  }
}

function normalizeDerivationStep(step, idx) {
  if (typeof step === 'string') {
    return {
      latex: step.normalize('NFC'),
      keyMap: null,
      pathArc: undefined,
      pauseSec: undefined,
      morphDurationSec: undefined,
      label: null,
      expr: null,
    };
  }
  if (step instanceof MathExpr) {
    return {
      latex: step.latex,
      keyMap: null,
      pathArc: undefined,
      pauseSec: undefined,
      morphDurationSec: undefined,
      label: null,
      expr: step,
    };
  }
  if (step && typeof step === 'object' && typeof step.latex === 'string') {
    if (step.pathArc !== undefined && !Number.isFinite(Number(step.pathArc))) {
      throw new RangeError(`MathDerivation step[${idx}].pathArc must be finite, got ${step.pathArc}`);
    }
    if (step.pauseSec !== undefined && (!Number.isFinite(Number(step.pauseSec)) || Number(step.pauseSec) < 0)) {
      throw new RangeError(`MathDerivation step[${idx}].pauseSec must be >= 0, got ${step.pauseSec}`);
    }
    if (
      step.morphDurationSec !== undefined
      && (!Number.isFinite(Number(step.morphDurationSec)) || Number(step.morphDurationSec) <= 0)
    ) {
      throw new RangeError(
        `MathDerivation step[${idx}].morphDurationSec must be > 0, got ${step.morphDurationSec}`,
      );
    }
    return {
      latex: step.latex.normalize('NFC'),
      keyMap: step.keyMap && typeof step.keyMap === 'object' ? { ...step.keyMap } : null,
      pathArc: step.pathArc !== undefined ? Number(step.pathArc) : undefined,
      pauseSec: step.pauseSec !== undefined ? Number(step.pauseSec) : undefined,
      morphDurationSec: step.morphDurationSec !== undefined ? Number(step.morphDurationSec) : undefined,
      label: step.label != null ? String(step.label) : null,
      expr: null,
    };
  }
  throw new TypeError(`MathDerivation step[${idx}] must be a LaTeX string, MathExpr, or { latex } object`);
}

export class MathDerivation extends Node {
  constructor(opts = {}) {
    if (!Array.isArray(opts.steps) || opts.steps.length === 0) {
      throw new TypeError('MathDerivation requires a non-empty "steps" array');
    }
    super({ idPrefix: 'math_deriv', ...opts });

    this.steps = opts.steps.map((s, idx) => normalizeDerivationStep(s, idx));

    const pathArc = Number(opts.pathArc ?? 0);
    if (!Number.isFinite(pathArc)) {
      throw new RangeError(`MathDerivation pathArc must be finite, got ${opts.pathArc}`);
    }
    this.pathArc = pathArc;

    this.fontSize = opts.fontSize ?? 42;
    this._hasExplicitColor = opts.color !== undefined;
    this.color = opts.color ?? (this.steps[0]?.expr instanceof MathExpr ? this.steps[0].expr.color : PALETTE.inkPure);
    this.displayMode = opts.displayMode ?? true;
    this.throwOnError = opts.throwOnError ?? true;
    this.macros = opts.macros ? { ...opts.macros } : {};
    this.autoTokenize = opts.autoTokenize !== false;
    this.transformMismatches = Boolean(opts.transformMismatches ?? false);
    this.fadeScale = Number(opts.fadeScale ?? 0.82);
    this.matchByText = opts.matchByText !== false;
    this.matchAutoGroupsById = opts.matchAutoGroupsById ?? false;

    this._renderGate = opts.renderGate ?? null;
    this._katex = opts.katex ?? undefined;

    const maxIdx = Math.max(0, this.steps.length - 1);
    if (opts.stepIndex !== undefined && opts.progress === undefined) {
      const si = Number(opts.stepIndex);
      if (!Number.isFinite(si)) {
        throw new RangeError(`MathDerivation stepIndex must be finite, got ${opts.stepIndex}`);
      }
      this.stepIndex = clamp(si, 0, maxIdx);
      this.progress = maxIdx > 0 ? this.stepIndex / maxIdx : 0;
    } else {
      const p = Number(opts.progress ?? 0);
      if (!Number.isFinite(p)) {
        throw new RangeError(`MathDerivation progress must be finite, got ${opts.progress}`);
      }
      this.progress = clamp(p, 0, 1);
      this.stepIndex = maxIdx > 0 ? this.progress * maxIdx : 0;
    }
    this._lastSyncedProgress = this.progress;
    this._lastSyncedStepIndex = this.stepIndex;

    this._transitions = [];
    if (this.steps.length === 1) {
      const s0 = this.steps[0];
      this._transitions.push(
        new TransformMatchingMath({
          id: `${this.id}_t0`,
          source: s0.expr ?? s0.latex,
          target: s0.expr ?? s0.latex,
          fontSize: this.fontSize,
          ...(this._hasExplicitColor ? { color: this.color } : {}),
          displayMode: this.displayMode,
          throwOnError: this.throwOnError,
          macros: this.macros,
          autoTokenize: this.autoTokenize,
          pathArc: s0.pathArc ?? this.pathArc,
          transformMismatches: this.transformMismatches,
          fadeScale: this.fadeScale,
          matchByText: this.matchByText,
          matchAutoGroupsById: this.matchAutoGroupsById,
          renderGate: this._renderGate,
          katex: this._katex,
          progress: 0,
        }),
      );
    } else {
      for (let k = 0; k < this.steps.length - 1; k++) {
        const cur = this.steps[k];
        const nxt = this.steps[k + 1];
        this._transitions.push(
          new TransformMatchingMath({
            id: `${this.id}_t${k}`,
            source: cur.expr ?? cur.latex,
            target: nxt.expr ?? nxt.latex,
            keyMap: nxt.keyMap ?? cur.keyMap ?? {},
            pathArc: nxt.pathArc ?? cur.pathArc ?? this.pathArc,
            fontSize: this.fontSize,
            ...(this._hasExplicitColor ? { color: this.color } : {}),
            displayMode: this.displayMode,
            throwOnError: this.throwOnError,
            macros: this.macros,
            autoTokenize: this.autoTokenize,
            transformMismatches: this.transformMismatches,
            fadeScale: this.fadeScale,
            matchByText: this.matchByText,
            matchAutoGroupsById: this.matchAutoGroupsById,
            renderGate: this._renderGate,
            katex: this._katex,
            progress: 0,
          }),
        );
      }
    }

    this._domElement = null;
  }

  resetToInitialState() {
    super.resetToInitialState();
    this._lastSyncedProgress = this.progress;
    this._lastSyncedStepIndex = this.stepIndex;
  }

  _syncCursor() {
    const maxIdx = Math.max(0, this.steps.length - 1);
    if (this.stepIndex !== this._lastSyncedStepIndex) {
      const clampedStep = clamp(Number(this.stepIndex ?? 0), 0, maxIdx);
      this.stepIndex = clampedStep;
      this.progress = maxIdx > 0 ? clampedStep / maxIdx : 0;
      this._lastSyncedProgress = this.progress;
      this._lastSyncedStepIndex = this.stepIndex;
    } else if (this.progress !== this._lastSyncedProgress) {
      const clampedP = clamp(Number(this.progress ?? 0), 0, 1);
      this.progress = clampedP;
      this.stepIndex = maxIdx > 0 ? clampedP * maxIdx : 0;
      this._lastSyncedProgress = this.progress;
      this._lastSyncedStepIndex = this.stepIndex;
    }
    return this.stepIndex;
  }

  getStepCount() {
    return this.steps.length;
  }

  getStepProgress() {
    const pos = this._syncCursor();
    const n = this.steps.length;
    if (n <= 1) {
      return {
        stepIndex: 0,
        fromIndex: 0,
        toIndex: 0,
        transitionIndex: 0,
        localProgress: 0,
        progress: 0,
      };
    }
    const maxIdx = n - 1;
    const transitionIndex = pos >= maxIdx ? maxIdx - 1 : Math.floor(pos);
    const localProgress = pos >= maxIdx ? 1 : clamp(pos - transitionIndex, 0, 1);
    const activeStep = localProgress >= 1 - 1e-6 ? transitionIndex + 1 : transitionIndex;
    return {
      stepIndex: activeStep,
      fromIndex: transitionIndex,
      toIndex: transitionIndex + 1,
      transitionIndex,
      localProgress,
      progress: this.progress,
    };
  }

  _getActiveTransition() {
    const info = this.getStepProgress();
    const t = this._transitions[info.transitionIndex] ?? this._transitions[0];
    if (t) t.progress = info.localProgress;
    return { transition: t, info };
  }

  _ensureDomRendered() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    if (!this._domElement) {
      this._domElement = document.createElement('div');
      this._domElement.className = 'fm-math-node fm-derivation-node';
      if (this._domElement.dataset) {
        this._domElement.dataset.nodeId = this.id;
      }
      this._domElement.style.position = 'relative';
      this._domElement.style.display = 'inline-block';
      this._domElement.style.pointerEvents = 'none';
      this._domElement.style.lineHeight = 'normal';

      for (const t of this._transitions) {
        const childEl = t.getDomElement();
        if (childEl) {
          childEl.style.position = 'absolute';
          childEl.style.left = '50%';
          childEl.style.top = '50%';
          childEl.style.transform = 'translate(-50%, -50%)';
          childEl.style.visibility = 'hidden';
          childEl.style.opacity = '0';
          this._domElement.appendChild(childEl);
        }
      }
    }

    if (this._domElement.dataset) {
      this._domElement.dataset.nodeId = this.id;
    }

    const { info } = this._getActiveTransition();
    const activeIdx = info.transitionIndex;
    for (let i = 0; i < this._transitions.length; i++) {
      const tr = this._transitions[i];
      const childEl = i === activeIdx ? tr.getDomElement() : (tr._domElement ?? tr.getDomElement());
      if (!childEl || !childEl.style) continue;
      if (i === activeIdx) {
        childEl.style.visibility = 'visible';
        childEl.style.opacity = '1';
        this._domElement.style.width = childEl.style.width || '1px';
        this._domElement.style.height = childEl.style.height || '1px';
      } else {
        childEl.style.visibility = 'hidden';
        childEl.style.opacity = '0';
      }
    }
    return this._domElement;
  }

  getDomElement() {
    if (typeof document === 'undefined') return null;
    return this._ensureDomRendered();
  }

  getLocalBounds() {
    const { transition } = this._getActiveTransition();
    return transition ? transition.getLocalBounds() : { x: 0, y: 0, width: 0, height: 0 };
  }

  getAnalyticalBounds() {
    const { transition } = this._getActiveTransition();
    return transition ? transition.getAnalyticalBounds() : { x: 0, y: 0, width: 0, height: 0 };
  }

  draw(ctx, t, stage) {
    if (typeof document !== 'undefined') {
      this.getDomElement();
    } else {
      const { transition } = this._getActiveTransition();
      if (transition) {
        transition.draw(ctx, t, stage);
      }
    }
  }

  schedule(timeline, opts = {}) {
    if (!timeline || typeof timeline.to !== 'function') {
      throw new TypeError('MathDerivation.schedule requires a Timeline instance');
    }

    const stepDuration = Number(opts.stepDuration ?? 0.85);
    if (!Number.isFinite(stepDuration) || stepDuration <= 0) {
      throw new RangeError(`MathDerivation.schedule stepDuration must be > 0, got ${opts.stepDuration}`);
    }
    const holdDuration = Number(opts.holdDuration ?? 0.35);
    if (!Number.isFinite(holdDuration) || holdDuration < 0) {
      throw new RangeError(`MathDerivation.schedule holdDuration must be >= 0, got ${opts.holdDuration}`);
    }

    const ease = opts.ease ?? 'power3.inOut';
    const sfx = opts.sfx !== undefined ? opts.sfx : 'chime';
    let cursor = opts.at !== undefined ? Math.max(0, Number(opts.at)) : timeline.cursor;

    if (opts.stage && typeof opts.stage.add === 'function' && !this.parent) {
      opts.stage.add(this);
    }

    timeline.registerTarget(this);
    this.progress = 0;
    this.stepIndex = 0;
    this._lastSyncedProgress = 0;
    this._lastSyncedStepIndex = 0;

    const maxIdx = this.steps.length - 1;
    if (maxIdx >= 1) {
      const initialPause = this.steps[0].pauseSec ?? 0;
      if (initialPause > 0) cursor += initialPause;

      for (let k = 0; k < maxIdx; k++) {
        const nextStep = this.steps[k + 1];
        const dur = nextStep.morphDurationSec ?? stepDuration;
        const fromP = k / maxIdx;
        const toP = (k + 1) / maxIdx;
        timeline.to(
          this,
          { progress: toP },
          {
            at: cursor,
            duration: dur,
            ease,
            sfx,
            from: { progress: fromP },
            advance: false,
            label: nextStep.label ?? `${this.id}_step_${k + 1}`,
          },
        );
        cursor += dur;
        if (k < maxIdx - 1) {
          const pause = nextStep.pauseSec ?? holdDuration;
          if (pause > 0) cursor += pause;
        } else if (nextStep.pauseSec && nextStep.pauseSec > 0) {
          cursor += nextStep.pauseSec;
        }
      }
    }

    const shouldAdvance = opts.advance !== undefined ? Boolean(opts.advance) : opts.at === undefined;
    if (shouldAdvance) {
      timeline.cursor = Math.max(timeline.cursor, cursor);
    }

    return timeline;
  }

  _attachStage(stage) {
    const prevId = this.id;
    super._attachStage(stage);
    if (this.id !== prevId && Array.isArray(this._transitions)) {
      for (let k = 0; k < this._transitions.length; k++) {
        const tr = this._transitions[k];
        if (!tr) continue;
        tr.id = `${this.id}_t${k}`;
        tr._explicitId = true;
        if (typeof tr._resyncInternalIds === 'function') {
          tr._resyncInternalIds();
        }
      }
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const clonePaint = (v) => (v && typeof v === 'object' ? deepClone(v) : v);
    const nextId = safeOpts.id != null
      ? String(safeOpts.id)
      : (this.id === this._idPrefix ? `${this._idPrefix}_copy` : this._idPrefix);
    const clonedSteps = this.steps.map((s, idx) => {
      if (s.expr instanceof MathExpr) {
        return s.expr.copy({ id: `${nextId}_s${idx}` });
      }
      return {
        latex: s.latex,
        ...(s.keyMap ? { keyMap: deepClone(s.keyMap) } : {}),
        ...(s.pathArc !== undefined ? { pathArc: s.pathArc } : {}),
        ...(s.pauseSec !== undefined ? { pauseSec: s.pauseSec } : {}),
        ...(s.morphDurationSec !== undefined ? { morphDurationSec: s.morphDurationSec } : {}),
        ...(s.label != null ? { label: s.label } : {}),
      };
    });
    const cloned = new MathDerivation({
      ...(safeOpts.id != null ? { id: safeOpts.id } : {}),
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
      steps: clonedSteps,
      pathArc: this.pathArc,
      fontSize: this.fontSize,
      ...(this._hasExplicitColor ? { color: clonePaint(this.color) } : {}),
      displayMode: this.displayMode,
      throwOnError: this.throwOnError,
      macros: this.macros ? deepClone(this.macros) : {},
      autoTokenize: this.autoTokenize,
      transformMismatches: this.transformMismatches,
      fadeScale: this.fadeScale,
      matchByText: this.matchByText,
      matchAutoGroupsById: this.matchAutoGroupsById,
      katex: this._katex,
      progress: this.progress,
    });
    this._finalizeCopy(cloned, safeOpts);
    for (let k = 0; k < cloned._transitions.length; k++) {
      const tr = cloned._transitions[k];
      if (!tr) continue;
      tr.id = `${cloned.id}_t${k}`;
      tr._explicitId = true;
      if (typeof tr._resyncInternalIds === 'function') {
        tr._resyncInternalIds();
      }
    }
    cloned.stepIndex = this.stepIndex;
    cloned.progress = this.progress;
    cloned._lastSyncedProgress = this._lastSyncedProgress;
    cloned._lastSyncedStepIndex = this._lastSyncedStepIndex;
    cloned._domElement = null;
    cloned._renderGate = null;
    return cloned;
  }
}

/**
 * Create/drive a `TransformMatchingMath` morph on a `Timeline`.
 */
export function transformMatchingMath(timeline, sourceExpr, targetExpr, opts = {}) {
  if (!timeline || typeof timeline.to !== 'function') {
    throw new TypeError('transformMatchingMath requires a Timeline instance');
  }

  let node;
  let resolvedOpts = opts && typeof opts === 'object' ? opts : {};

  if (sourceExpr instanceof TransformMatchingMath) {
    node = sourceExpr;
    if (targetExpr && typeof targetExpr === 'object' && !(targetExpr instanceof MathExpr)) {
      resolvedOpts = targetExpr;
    }
  } else if (resolvedOpts.node instanceof TransformMatchingMath) {
    node = resolvedOpts.node;
  } else {
    node = new TransformMatchingMath({
      source: sourceExpr,
      target: targetExpr,
      ...resolvedOpts,
    });
  }

  if (resolvedOpts.stage && typeof resolvedOpts.stage.add === 'function' && !node.parent) {
    resolvedOpts.stage.add(node);
  }

  timeline.registerTarget(node);
  if (resolvedOpts.fromProgress !== undefined) {
    node.progress = clamp(Number(resolvedOpts.fromProgress), 0, 1);
  } else {
    node.progress = 0;
  }

  const tweenOpts = {
    duration: resolvedOpts.duration ?? 0.85,
    ease: resolvedOpts.ease ?? 'power3.inOut',
    sfx: resolvedOpts.sfx !== undefined ? resolvedOpts.sfx : 'chime',
    label: resolvedOpts.label ?? node.id,
  };
  if (resolvedOpts.at !== undefined) tweenOpts.at = resolvedOpts.at;
  if (resolvedOpts.advance !== undefined) tweenOpts.advance = resolvedOpts.advance;

  timeline.to(node, { progress: clamp(Number(resolvedOpts.toProgress ?? 1), 0, 1) }, tweenOpts);

  return { node, timeline };
}

function resolveMathExprPartOrThrow(mathExpr, selector, fnName, autoIsolate = true) {
  if (!(mathExpr instanceof MathExpr)) {
    throw new TypeError(`${fnName} requires a MathExpr instance, got ${mathExpr?.type ?? typeof mathExpr}`);
  }
  if (typeof selector !== 'string' || !selector.trim()) {
    throw new TypeError(`${fnName} requires a non-empty part selector string`);
  }
  const key = selector.normalize('NFC');
  let part = mathExpr.getPart(key);
  if (!part && autoIsolate && typeof mathExpr._ensureIsolatedPattern === 'function') {
    mathExpr._ensureIsolatedPattern(key);
    part = mathExpr.getPart(key);
  }
  if (!part) {
    throw new RangeError(`${fnName}: could not resolve part "${key}" in MathExpr "${mathExpr.id}"`);
  }
  return part;
}

/**
 * Highlight a single isolated part of a `MathExpr` with a smooth `thereAndBack`
 * scale & accent color pulse (seek-invariant via snapshot-safe `MathExpr.partStyles`).
 */
export function indicatePart(timeline, mathExpr, selector, opts = {}) {
  if (!timeline || typeof timeline.action !== 'function') {
    throw new TypeError('indicatePart requires a Timeline instance');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const part = resolveMathExprPartOrThrow(mathExpr, selector, 'indicatePart', safeOpts.autoIsolate !== false);
  const canonicalId = part.canonicalId;

  const duration = Number(safeOpts.duration ?? 0.7);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`indicatePart duration must be > 0, got ${safeOpts.duration}`);
  }
  let start = timeline.cursor;
  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`indicatePart at must be a finite number >= 0, got ${safeOpts.at}`);
    }
    start = safeOpts.at;
  }
  const scaleFactor = Number(safeOpts.scaleFactor ?? 1.22);
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    throw new RangeError(`indicatePart scaleFactor must be > 0, got ${safeOpts.scaleFactor}`);
  }
  const color = safeOpts.color ?? PALETTE.accentAmber;
  const sfx = safeOpts.sfx === false || safeOpts.sfx === null
    ? undefined
    : (safeOpts.sfx !== undefined ? safeOpts.sfx : 'ping');
  const shouldAdvance = safeOpts.advance !== undefined ? Boolean(safeOpts.advance) : safeOpts.at === undefined;

  timeline.registerTarget(mathExpr);

  timeline.action(
    (p) => {
      const env = thereAndBack(clamp(p, 0, 1));
      if (env > 1e-4) {
        if (!mathExpr.partStyles || typeof mathExpr.partStyles !== 'object') {
          mathExpr.partStyles = {};
        }
        const prevStyle = mathExpr.partStyles[canonicalId];
        mathExpr.partStyles[canonicalId] = {
          ...(prevStyle && typeof prevStyle === 'object' ? prevStyle : {}),
          color,
          scale: lerp(1, scaleFactor, env),
          textShadow: `0 0 ${(12 * env).toFixed(2)}px ${color}`,
        };
      }
      if (typeof document !== 'undefined' && mathExpr._domElement) {
        mathExpr._syncDynamicDomStyles();
      }
    },
    {
      target: mathExpr,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: shouldAdvance,
      sfx,
      label: safeOpts.label ?? `indicatePart_${canonicalId}`,
    },
  );

  return { partId: canonicalId, timeline };
}

/**
 * Draw a transient `CircumscribeRing` around an isolated part of a `MathExpr`,
 * dynamically syncing to DOM-measured `part.worldBounds` on every evaluated frame.
 */
export function circumscribePart(timeline, mathExpr, selector, opts = {}) {
  if (!timeline || typeof timeline.action !== 'function') {
    throw new TypeError('circumscribePart requires a Timeline instance');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const part = resolveMathExprPartOrThrow(mathExpr, selector, 'circumscribePart', safeOpts.autoIsolate !== false);
  const canonicalId = part.canonicalId;

  const duration = Number(safeOpts.duration ?? 0.9);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`circumscribePart duration must be > 0, got ${safeOpts.duration}`);
  }
  let start = timeline.cursor;
  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`circumscribePart at must be a finite number >= 0, got ${safeOpts.at}`);
    }
    start = safeOpts.at;
  }
  const sfx = safeOpts.sfx === false || safeOpts.sfx === null
    ? undefined
    : (safeOpts.sfx !== undefined ? safeOpts.sfx : 'highlighter');
  const shouldAdvance = safeOpts.advance !== undefined ? Boolean(safeOpts.advance) : safeOpts.at === undefined;

  const wb = part.worldBounds;
  const ring = new CircumscribeRing({
    x: wb.x + wb.width * 0.5,
    y: wb.y + wb.height * 0.5,
    width: Math.max(12, wb.width),
    height: Math.max(12, wb.height),
    buff: safeOpts.buff ?? 10,
    shape: safeOpts.shape ?? 'rect',
    color: safeOpts.color ?? PALETTE.accentAmber,
    strokeWidth: safeOpts.strokeWidth ?? 2.5,
    cornerRadius: safeOpts.cornerRadius ?? 6,
    fadeOut: safeOpts.fadeOut ?? true,
    opacity: 0,
    visible: false,
    progress: 0,
  });

  const syncRingToWorldBounds = (b) => {
    if (!b) return;
    const cx = b.x + b.width * 0.5;
    const cy = b.y + b.height * 0.5;
    if (ring.parent && typeof ring.parent.getWorldMatrix === 'function') {
      const inv = invertMatrix(ring.parent.getWorldMatrix());
      if (inv) {
        const localCenter = transformPoint(inv, cx, cy);
        const corners = [
          transformPoint(inv, b.x, b.y),
          transformPoint(inv, b.x + b.width, b.y),
          transformPoint(inv, b.x + b.width, b.y + b.height),
          transformPoint(inv, b.x, b.y + b.height),
        ];
        const minX = Math.min(...corners.map((c) => c.x));
        const maxX = Math.max(...corners.map((c) => c.x));
        const minY = Math.min(...corners.map((c) => c.y));
        const maxY = Math.max(...corners.map((c) => c.y));
        ring.x = localCenter.x;
        ring.y = localCenter.y;
        ring.width = Math.max(12, maxX - minX);
        ring.height = Math.max(12, maxY - minY);
        return;
      }
    }
    ring.x = cx;
    ring.y = cy;
    ring.width = Math.max(12, b.width);
    ring.height = Math.max(12, b.height);
  };

  const isHudNode = (n, st) => {
    let cur = n;
    while (cur) {
      if ((st && cur === st.hud) || cur.id === 'stage_hud') return true;
      cur = cur.parent;
    }
    return false;
  };
  const mountOnStage = (st) => {
    if (isHudNode(mathExpr, st) && typeof st.addHud === 'function') {
      st.addHud(ring);
    } else {
      if (typeof mathExpr.getEffectiveParallax === 'function') {
        ring.parallax = mathExpr.getEffectiveParallax();
      }
      st.add(ring);
    }
  };
  if (safeOpts.stage && typeof safeOpts.stage.add === 'function') {
    mountOnStage(safeOpts.stage);
  } else if (safeOpts.parent && typeof safeOpts.parent.add === 'function') {
    safeOpts.parent.add(ring);
  } else if (mathExpr._stage && typeof mathExpr._stage.add === 'function') {
    mountOnStage(mathExpr._stage);
  } else if (mathExpr.parent && typeof mathExpr.parent.add === 'function') {
    mathExpr.parent.add(ring);
  }
  syncRingToWorldBounds(wb);

  timeline.registerTarget(ring);

  timeline.action(
    (p) => {
      const curPart = mathExpr.getPart(canonicalId);
      if (curPart?.worldBounds) {
        syncRingToWorldBounds(curPart.worldBounds);
      }
      const active = ring.fadeOut ? (p > 1e-5 && p < 1 - 1e-5) : (p > 1e-5);
      ring.visible = active;
      ring.opacity = active ? 1 : 0;
      ring.progress = clamp(p, 0, 1);
    },
    {
      target: ring,
      at: start,
      duration,
      ease: safeOpts.ease ?? 'linear',
      persist: true,
      advance: shouldAdvance,
      sfx,
      label: safeOpts.label ?? `circumscribePart_${canonicalId}`,
    },
  );

  return { ring, partId: canonicalId, timeline };
}
