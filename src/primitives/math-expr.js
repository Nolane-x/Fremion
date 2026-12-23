/**
 * Bundled KaTeX Dual-Layer MathExpr Primitive
 * - Strictly uses local `assets/katex/katex.mjs` (zero CDN, strict allowlist `fremionKatexTrust`, strict: false)
 * - Mandatory `.normalize('NFC')` before KaTeX parsing & instrumentation
 * - Supports `\htmlId`, `\htmlData`, Manim-style `{{ ... }}` brace groups, and `opts.parts`
 * - Center-origin `_domElement` (`fm-math-node`) compatible with `Stage._syncMathLayer`
 * - Inner `_contentElement` owns `revealProgress` clipPath so `Stage` never clobbers it
 * - Exact DOM `getPart(tokenId)` in browser + deterministic `__renderToHTMLTree` fallback in Node
 * - `RenderGate` font readiness integration
 */

import katexEsm from '../../assets/katex/katex.mjs';
import { Node, deepClone, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';
import { isGradientDescriptor } from './vector-path.js';

const GRAPHEME_SEGMENTER = new Intl.Segmenter('vi', { granularity: 'grapheme' });

const KATEX_SIZE_SCALES = {
  size1: 0.5,
  size2: 0.6,
  size3: 0.7,
  size4: 0.8,
  size5: 0.9,
  size6: 1.0,
  size7: 1.2,
  size8: 1.44,
  size9: 1.728,
  size10: 2.074,
};

function matchVerbSpan(str, idx) {
  if (str[idx] !== '\\' || !str.startsWith('\\verb', idx)) return -1;
  const afterVerb = idx + 5;
  if (afterVerb < str.length && /[a-zA-Z]/.test(str[afterVerb])) return -1;
  let delimIdx = afterVerb;
  if (delimIdx < str.length && str[delimIdx] === '*') {
    delimIdx++;
  }
  if (delimIdx >= str.length) return -1;
  const delim = str[delimIdx];
  if (delim === '\n' || delim === '\r') return -1;
  for (let k = delimIdx + 1; k < str.length; k++) {
    if (str[k] === '\n' || str[k] === '\r') return k - 1;
    if (str[k] === delim) return k;
  }
  return str.length - 1;
}

function findMatchingBrace(str, openIdx, { skipComments = true } = {}) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\') {
      const verbEnd = matchVerbSpan(str, i);
      if (verbEnd !== -1) {
        i = verbEnd;
        continue;
      }
      i++; // skip escaped char
      continue;
    }
    if (skipComments && ch === '%') {
      while (i < str.length && str[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseEm(val) {
  if (typeof val === 'number') return val;
  if (typeof val !== 'string') return 0;
  const m = val.trim().match(/^(-?(?:\d*\.\d+|\d+\.?))em$/i);
  return m ? Number(m[1]) : 0;
}

function splitDataAttrs(attrStr) {
  const entries = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < attrStr.length; i++) {
    const ch = attrStr[i];
    if (ch === '\\') {
      cur += ch + (attrStr[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      entries.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) entries.push(cur.trim());

  const out = {};
  for (const item of entries) {
    const eq = item.indexOf('=');
    if (eq > 0) {
      const k = item.slice(0, eq).trim();
      const v = item.slice(eq + 1).trim();
      out[k] = v;
    }
  }
  return out;
}

function registerAlias(registry, key, target) {
  if (!key || typeof key !== 'string') return;
  if (!registry.has(key)) {
    registry.set(key, target);
  }
}

function normZero(v) {
  return v === 0 ? 0 : v;
}

function isEscapedAt(str, idx) {
  let bs = 0;
  for (let p = idx - 1; p >= 0 && str[p] === '\\'; p--) {
    bs++;
  }
  return (bs & 1) === 1;
}

function findMatchingBraceBackward(str, closeIdx) {
  const closeChar = str[closeIdx];
  const openChar = closeChar === ']' ? '[' : '{';
  let depth = 0;
  for (let i = closeIdx; i >= 0; i--) {
    const ch = str[i];
    if (isEscapedAt(str, i)) continue;
    if (ch === closeChar) {
      depth++;
    } else if (ch === openChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const MULTI_ARG_CMD_ARITY = {
  frac: 2,
  dfrac: 2,
  tfrac: 2,
  cfrac: 2,
  binom: 2,
  dbinom: 2,
  tbinom: 2,
  overset: 2,
  underset: 2,
  stackrel: 2,
  textcolor: 2,
  colorbox: 2,
  htmlId: 2,
  htmlData: 2,
  htmlClass: 2,
  htmlStyle: 2,
  href: 2,
  raisebox: 2,
  rule: 2,
  fcolorbox: 3,
  mathchoice: 4,
  genfrac: 6,
};

const ARG_TAKING_CMDS = new Set([
  ...Object.keys(MULTI_ARG_CMD_ARITY),
  'sqrt',
  'text',
  'textrm',
  'textbf',
  'textit',
  'textsf',
  'texttt',
  'mathrm',
  'mathbf',
  'mathit',
  'mathbb',
  'mathcal',
  'mathsf',
  'mathtt',
  'mathfrak',
  'mathscr',
  'operatorname',
  'operatornamewithlimits',
  'substack',
  'smash',
  'llap',
  'rlap',
  'mathllap',
  'mathrlap',
  'mathclap',
  'clap',
  'phase',
  'overgroup',
  'undergroup',
  'overlinesegment',
  'underlinesegment',
  'utilde',
  'widecheck',
  'overleftrightarrow',
  'underrightarrow',
  'underleftarrow',
  'underleftrightarrow',
  'overleftharpoon',
  'overrightharpoon',
  'hat',
  'bar',
  'vec',
  'tilde',
  'dot',
  'ddot',
  'acute',
  'grave',
  'breve',
  'check',
  'mathring',
  'widehat',
  'widetilde',
  'overline',
  'underline',
  'overbrace',
  'underbrace',
  'overrightarrow',
  'overleftarrow',
  'xrightarrow',
  'xleftarrow',
  'color',
  'begin',
  'end',
  'url',
  'hspace',
  'vspace',
  'phantom',
  'hphantom',
  'vphantom',
  'cancel',
  'bcancel',
  'xcancel',
  'boxed',
  'boldsymbol',
  'bm',
  'pmb',
  'fbox',
  'pmod',
  'pod',
  'tag',
  'textnormal',
  'textup',
  'textmd',
  'textsl',
  'textsc',
  'mathord',
  'mathbin',
  'mathrel',
  'mathop',
  'mathopen',
  'mathclose',
  'mathpunct',
  'mathinner',
]);

const STARRED_ARG_TAKING_CMDS = new Set([
  'operatorname',
  'tag',
  'hspace',
  'vspace',
]);

const DELIMITER_TAKING_CMDS = new Set([
  'left',
  'right',
  'middle',
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'bigm',
  'Bigl',
  'Bigr',
  'Bigm',
  'biggl',
  'biggr',
  'biggm',
  'Biggl',
  'Biggr',
  'Biggm',
]);

const OPTIONAL_ARG_TAKING_CMDS = new Set([
  'sqrt',
  'xleftarrow',
  'xrightarrow',
  'xLeftarrow',
  'xRightarrow',
  'xleftrightarrow',
  'xLeftrightarrow',
  'xhookleftarrow',
  'xhookrightarrow',
  'xtwoheadleftarrow',
  'xtwoheadrightarrow',
  'xleftharpoonup',
  'xleftharpoondown',
  'xrightharpoonup',
  'xrightharpoondown',
  'xleftrightharpoons',
  'xrightleftharpoons',
  'xmapsto',
  'xlongequal',
  'xtofrom',
  'smash',
  'raisebox',
  'rule',
  'includegraphics',
]);

const INFIX_CMDS = new Set([
  'over',
  'choose',
  'atop',
  'above',
  'overwithdelims',
  'atopwithdelims',
  'abovewithdelims',
]);

const NON_ARG_DELIM_CHARS = new Set(['^', '_', '{', '}', '[', ']', '&', '\\', '%', '#', '$']);

function isSingleArgSymbolChar(ch) {
  return Boolean(ch) && !/\s/.test(ch) && !/[a-zA-Z0-9]/.test(ch) && !NON_ARG_DELIM_CHARS.has(ch);
}

function isAttachedToCmdOrScript(str, braceIdx) {
  let k = braceIdx - 1;
  while (k >= 0 && /\s/.test(str[k])) k--;
  if (k < 0) return false;
  if ((str[k] === '^' || str[k] === '_') && !isEscapedAt(str, k)) {
    return true;
  }

  let argCount = 0;
  let lastGroupClose = '';
  let p = k;
  let steps = 0;
  while (p >= 0 && steps < 12) {
    if ((str[p] === '}' || str[p] === ']') && !isEscapedAt(str, p)) {
      if (!lastGroupClose) lastGroupClose = str[p];
      const openIdx = findMatchingBraceBackward(str, p);
      if (openIdx === -1) return false;
      if (str[p] === '}') argCount++;
      p = openIdx - 1;
      while (p >= 0 && /\s/.test(str[p])) p--;
      steps++;
      continue;
    }

    if (str[p] === '*' && !isEscapedAt(str, p)) {
      let q = p - 1;
      while (q >= 0 && /\s/.test(str[q])) q--;
      if (q >= 0 && /[a-zA-Z]/.test(str[q])) {
        let cmdStart = q;
        while (cmdStart > 0 && /[a-zA-Z]/.test(str[cmdStart - 1])) cmdStart--;
        const slashIdx = cmdStart - 1;
        if (slashIdx >= 0 && str[slashIdx] === '\\' && !isEscapedAt(str, slashIdx)) {
          const cmdName = str.slice(cmdStart, q + 1);
          if (STARRED_ARG_TAKING_CMDS.has(cmdName)) {
            p = q;
            continue;
          }
        }
      }
    }

    if (/[a-zA-Z]/.test(str[p])) {
      let cmdStart = p;
      while (cmdStart > 0 && /[a-zA-Z]/.test(str[cmdStart - 1])) cmdStart--;
      const slashIdx = cmdStart - 1;
      if (slashIdx >= 0 && str[slashIdx] === '\\' && !isEscapedAt(str, slashIdx)) {
        const cmdName = str.slice(cmdStart, p + 1);
        if (steps === 0 && ARG_TAKING_CMDS.has(cmdName)) return true;
        if (!ARG_TAKING_CMDS.has(cmdName)) {
          // A non-arg-taking \cmdName (e.g. \alpha in \frac \alpha {{ \beta }} or \mathchoice \alpha \beta \gamma {{ \delta }})
          // may be an unbraced single-token arg to a preceding MULTI_ARG_CMD_ARITY macro.
          argCount++;
          p = slashIdx - 1;
          while (p >= 0 && /\s/.test(str[p])) p--;
          steps++;
          continue;
        }
        if (lastGroupClose === ']' && argCount === 0 && ARG_TAKING_CMDS.has(cmdName)) {
          return true;
        }
        const arity = MULTI_ARG_CMD_ARITY[cmdName];
        return Boolean(arity && arity > argCount);
      }

      // Unbraced single-letter token (e.g. 'n' in \binom n {{ k }}, 'a' in \overset a {{ b }})
      if (cmdStart === p && !isEscapedAt(str, p)) {
        argCount++;
        p--;
        while (p >= 0 && /\s/.test(str[p])) p--;
        steps++;
        continue;
      }
      return false;
    }

    if (/[0-9]/.test(str[p]) && !isEscapedAt(str, p)) {
      // Unbraced single-digit token (e.g. '1' in \frac 1 {{ 2 }})
      argCount++;
      p--;
      while (p >= 0 && /\s/.test(str[p])) p--;
      steps++;
      continue;
    }

    if (isSingleArgSymbolChar(str[p]) && !isEscapedAt(str, p)) {
      // Unbraced single non-alphanumeric symbol/delimiter token (e.g. '*' in \overset * {{ = }}, '(' / ')' in \genfrac)
      argCount++;
      p--;
      while (p >= 0 && /\s/.test(str[p])) p--;
      steps++;
      continue;
    }

    if (p >= 1 && str[p - 1] === '\\' && !isEscapedAt(str, p - 1) && str[p] !== '\\' && !/\s/.test(str[p])) {
      // Escaped single-char symbol token (e.g. \{, \}, \|, \%), excluding line break \\
      argCount++;
      p -= 2;
      while (p >= 0 && /\s/.test(str[p])) p--;
      steps++;
      continue;
    }

    break;
  }

  return false;
}

const BLOCKED_CMD_RULES = {
  begin: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]), arrayColSpec: true },
  end: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  color: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  pagecolor: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  textcolor: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  colorbox: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  fcolorbox: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1, 2]) },
  htmlId: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  htmlData: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  htmlClass: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  htmlStyle: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  href: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  url: { allowStar: false, blockOptional: false, blockBraceArgs: new Set([1]) },
  includegraphics: { allowStar: false, blockOptional: true, blockBraceArgs: new Set([1]) },
  hspace: { allowStar: true, blockOptional: false, blockBraceArgs: new Set([1]) },
  vspace: { allowStar: true, blockOptional: false, blockBraceArgs: new Set([1]) },
  raisebox: { allowStar: false, blockOptional: true, blockBraceArgs: new Set([1]) },
  rule: { allowStar: false, blockOptional: true, blockBraceArgs: new Set([1, 2]) },
};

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

function analyzeLatexContext(latex) {
  const n = latex.length;
  const cmdId = new Int32Array(n).fill(-1);
  const escaped = new Uint8Array(n);
  const inBlockedArg = new Uint8Array(n);
  const depth = new Int32Array(n + 1);

  let nextCmdId = 1;
  let braceDepth = 0;
  let i = 0;

  const markSpanDepth = (startIdx, endIdx, baseDepth) => {
    let d = baseDepth;
    for (let k = startIdx; k <= endIdx; k++) {
      depth[k] = d;
      inBlockedArg[k] = 1;
      if (latex[k] === '\\') {
        escaped[k] = 1;
        if (k + 1 <= endIdx) {
          k++;
          depth[k] = d;
          escaped[k] = 1;
          inBlockedArg[k] = 1;
        }
        continue;
      }
      if (latex[k] === '{') d++;
      else if (latex[k] === '}') d = Math.max(0, d - 1);
    }
    return d;
  };

  while (i < n) {
    depth[i] = braceDepth;
    const ch = latex[i];

    if (ch === '\\') {
      const verbEnd = matchVerbSpan(latex, i);
      if (verbEnd !== -1) {
        const id = nextCmdId++;
        for (let k = i; k <= verbEnd; k++) {
          depth[k] = braceDepth;
          inBlockedArg[k] = 1;
          if (k < i + 5) cmdId[k] = id;
        }
        i = verbEnd + 1;
        continue;
      }

      if (i + 1 < n && /[a-zA-Z]/.test(latex[i + 1])) {
        const id = nextCmdId++;
        const start = i;
        cmdId[i] = id;
        i++;
        while (i < n && /[a-zA-Z]/.test(latex[i])) {
          depth[i] = braceDepth;
          cmdId[i] = id;
          i++;
        }
        const cmdName = latex.slice(start + 1, i);
        const rule = BLOCKED_CMD_RULES[cmdName];
        if (rule) {
          if (rule.allowStar && i < n && latex[i] === '*') {
            depth[i] = braceDepth;
            inBlockedArg[i] = 1;
            i++;
          }
          const maxBlockArg = Math.max(...rule.blockBraceArgs);
          let argNum = 0;
          let firstEnvName = '';
          const skipArgComments = cmdName !== 'href' && cmdName !== 'url' && cmdName !== 'htmlStyle';
          while (argNum < maxBlockArg) {
            while (i < n && /\s/.test(latex[i])) {
              depth[i] = braceDepth;
              i++;
            }
            if (i < n && latex[i] === '[') {
              const closeBr = findMatchingBracket(latex, i);
              if (closeBr !== -1) {
                if (rule.blockOptional) {
                  braceDepth = markSpanDepth(i, closeBr, braceDepth);
                } else {
                  for (let k = i; k <= closeBr; k++) depth[k] = braceDepth;
                }
                i = closeBr + 1;
                continue;
              }
            }
            if (i < n && latex[i] === '{') {
              const closeB = findMatchingBrace(latex, i, { skipComments: skipArgComments });
              if (closeB !== -1) {
                argNum++;
                if (argNum === 1 && rule.arrayColSpec) {
                  firstEnvName = latex.slice(i + 1, closeB).trim();
                }
                if (rule.blockBraceArgs.has(argNum)) {
                  braceDepth = markSpanDepth(i, closeB, braceDepth);
                } else {
                  break;
                }
                i = closeB + 1;
                continue;
              }
            }
            break;
          }
          const isArrayEnv = firstEnvName === 'array' || firstEnvName === 'subarray' || firstEnvName === 'darray';
          const isAlignAtEnv = firstEnvName === 'alignedat' || firstEnvName === 'alignat' || firstEnvName === 'alignat*';
          if (rule.arrayColSpec && (isArrayEnv || isAlignAtEnv)) {
            while (i < n && /\s/.test(latex[i])) {
              depth[i] = braceDepth;
              i++;
            }
            if (isArrayEnv && i < n && latex[i] === '[') {
              const closeBr = findMatchingBracket(latex, i);
              if (closeBr !== -1) {
                braceDepth = markSpanDepth(i, closeBr, braceDepth);
                i = closeBr + 1;
                while (i < n && /\s/.test(latex[i])) {
                  depth[i] = braceDepth;
                  i++;
                }
              }
            }
            if (i < n && latex[i] === '{') {
              const closeB = findMatchingBrace(latex, i);
              if (closeB !== -1) {
                braceDepth = markSpanDepth(i, closeB, braceDepth);
                i = closeB + 1;
              }
            }
          }
        } else if (OPTIONAL_ARG_TAKING_CMDS.has(cmdName)) {
          let optIdx = i;
          while (optIdx < n && /\s/.test(latex[optIdx])) optIdx++;
          if (optIdx < n && latex[optIdx] === '[') {
            const closeBr = findMatchingBracket(latex, optIdx);
            if (closeBr !== -1) {
              if (cmdName === 'smash') {
                for (let k = optIdx; k <= closeBr; k++) inBlockedArg[k] = 1;
              } else {
                inBlockedArg[optIdx] = 1;
                inBlockedArg[closeBr] = 1;
              }
            }
          }
        }
      } else {
        const isLineBreak = i + 1 < n && latex[i + 1] === '\\';
        escaped[i] = 1;
        i++;
        if (i < n) {
          depth[i] = braceDepth;
          escaped[i] = 1;
          i++;
        }
        if (isLineBreak) {
          let optIdx = i;
          while (optIdx < n && /\s/.test(latex[optIdx])) optIdx++;
          if (optIdx < n && latex[optIdx] === '*') {
            inBlockedArg[optIdx] = 1;
            optIdx++;
            while (optIdx < n && /\s/.test(latex[optIdx])) optIdx++;
          }
          if (optIdx < n && latex[optIdx] === '[') {
            const closeBr = findMatchingBracket(latex, optIdx);
            if (closeBr !== -1) {
              for (let k = optIdx; k <= closeBr; k++) inBlockedArg[k] = 1;
            }
          }
        }
      }
      continue;
    }

    if (ch === '%') {
      while (i < n && latex[i] !== '\n') {
        depth[i] = braceDepth;
        inBlockedArg[i] = 1;
        i++;
      }
      continue;
    }

    if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    }
    i++;
  }
  depth[n] = braceDepth;
  return { cmdId, escaped, inBlockedArg, depth };
}

function isUnbracedCmdArgPosition(latex, k, ctx) {
  if (k < 0) return false;
  if (latex[k] === '^' || latex[k] === '_') return !ctx.escaped[k];

  // Handle single-token unbraced args of multi-arg commands (e.g. \frac12, \frac \alpha \beta,
  // \mathchoice \alpha \beta \gamma \delta, \overset * =, \genfrac ( ) {0pt} {} a b, \sqrt[3]2)
  let p = k;
  let bracedGroups = 0;
  let lastGroupClose = '';
  let steps = 0;
  while (p >= 0 && steps < 12) {
    if ((latex[p] === '}' || latex[p] === ']') && !ctx.escaped[p]) {
      if (!lastGroupClose) lastGroupClose = latex[p];
      const openIdx = findMatchingBraceBackward(latex, p);
      if (openIdx === -1) break;
      if (latex[p] === '}') bracedGroups++;
      p = openIdx - 1;
      while (p >= 0 && /\s/.test(latex[p])) p--;
      steps++;
      continue;
    }
    if (latex[p] === '*' && !ctx.escaped[p]) {
      let q = p - 1;
      while (q >= 0 && /\s/.test(latex[q])) q--;
      if (q >= 0 && ctx.cmdId[q] !== -1) {
        let start = q;
        const id = ctx.cmdId[q];
        while (start > 0 && ctx.cmdId[start - 1] === id) start--;
        const cmdName = latex.slice(start + 1, q + 1);
        if (STARRED_ARG_TAKING_CMDS.has(cmdName)) {
          p = q;
          continue;
        }
      }
    }
    if (ctx.cmdId[p] !== -1) {
      let start = p;
      const id = ctx.cmdId[p];
      while (start > 0 && ctx.cmdId[start - 1] === id) start--;
      const cmdName = latex.slice(start + 1, p + 1);
      if (ARG_TAKING_CMDS.has(cmdName)) {
        if (steps === 0) return true;
        if (lastGroupClose === ']' && bracedGroups === 0) return true;
        const arity = MULTI_ARG_CMD_ARITY[cmdName];
        return Boolean(arity && arity > bracedGroups);
      }
      bracedGroups++;
      p = start - 1;
      while (p >= 0 && /\s/.test(latex[p])) p--;
      steps++;
      continue;
    }
    if (/[0-9a-zA-Z]/.test(latex[p]) && ctx.cmdId[p] === -1 && !ctx.escaped[p]) {
      // Single unbraced alphanumeric token (like '1' in \frac12 or 'a' in \genfrac ( ) {0pt} {} a b)
      bracedGroups++;
      p--;
      while (p >= 0 && /\s/.test(latex[p])) p--;
      steps++;
      continue;
    }
    if (isSingleArgSymbolChar(latex[p]) && ctx.cmdId[p] === -1 && !ctx.escaped[p]) {
      // Single unbraced non-alphanumeric symbol/delimiter token (e.g. '*' in \overset * =, '(' / ')' in \genfrac)
      bracedGroups++;
      p--;
      while (p >= 0 && /\s/.test(latex[p])) p--;
      steps++;
      continue;
    }
    if (ctx.escaped[p] === 1 && p > 0 && latex[p - 1] === '\\' && latex[p] !== '\\' && !/\s/.test(latex[p])) {
      // Escaped single-char symbol token (e.g. \{, \}, \|, \%), excluding line break \\
      bracedGroups++;
      p -= 2;
      while (p >= 0 && /\s/.test(latex[p])) p--;
      steps++;
      continue;
    }
    break;
  }

  if (p >= 0 && ctx.cmdId[p] !== -1) {
    let start = p;
    const id = ctx.cmdId[p];
    while (start > 0 && ctx.cmdId[start - 1] === id) start--;
    const cmdName = latex.slice(start + 1, p + 1);
    if (lastGroupClose === ']' && bracedGroups === 0 && ARG_TAKING_CMDS.has(cmdName)) return true;
    const arity = MULTI_ARG_CMD_ARITY[cmdName];
    return Boolean(arity && arity > bracedGroups);
  }

  return false;
}

function isSingleTexArgument(sub) {
  const s = sub.trim();
  if (!s) return false;
  if (s.length === 1) return s !== '{' && s !== '}' && s !== '\\';
  if (s[0] === '{') {
    return findMatchingBrace(s, 0) === s.length - 1;
  }
  if (s[0] === '\\') {
    if (s.length === 2) return s[1] !== '\\' && !/\s/.test(s[1]);
    if (/^\\[a-zA-Z]+$/.test(s)) {
      const cmdName = s.slice(1);
      return !ARG_TAKING_CMDS.has(cmdName) && !DELIMITER_TAKING_CMDS.has(cmdName);
    }
    return false;
  }
  return false;
}

function isUnsafeIsolationSubstring(sub) {
  if (!sub || typeof sub !== 'string') return true;
  if (/^\s*[\^_]/.test(sub)) return true;
  if (/^\s*\\(?:limits|nolimits|displaylimits)(?![a-zA-Z])/.test(sub)) return true;
  const trimmedEnd = sub.trimEnd();
  if (!trimmedEnd) return true;
  const lastCh = trimmedEnd[trimmedEnd.length - 1];
  if ((lastCh === '^' || lastCh === '_') && !isEscapedAt(trimmedEnd, trimmedEnd.length - 1)) {
    return true;
  }

  let leftCount = 0;
  let rightCount = 0;
  for (let i = 0; i < sub.length; ) {
    const ch = sub[i];
    if (ch === '\\') {
      const verbEnd = matchVerbSpan(sub, i);
      if (verbEnd !== -1) {
        i = verbEnd + 1;
        continue;
      }
      if (i + 1 < sub.length && sub[i + 1] === '\\') {
        // Unescaped line break `\\` cannot be safely isolated inside `\htmlData`
        return true;
      }
      if (i + 1 < sub.length && /[a-zA-Z]/.test(sub[i + 1])) {
        let j = i + 1;
        while (j < sub.length && /[a-zA-Z]/.test(sub[j])) j++;
        const cmdName = sub.slice(i + 1, j);
        if (INFIX_CMDS.has(cmdName)) return true;
        if (cmdName === 'left') {
          leftCount++;
        } else if (cmdName === 'right') {
          rightCount++;
          if (rightCount > leftCount) return true;
        } else if (cmdName === 'middle' && leftCount <= rightCount) {
          return true;
        }
        i = j;
        continue;
      }
      // Single-char escaped symbol (e.g. \&, \{, \_, \%)
      i += 2;
      continue;
    }
    if (ch === '&') return true;
    i++;
  }

  if (leftCount !== rightCount) return true;

  // Reject substrings ending in a bare arg-taking or delimiter-taking command (incl. starred variants)
  let endPos = trimmedEnd.length - 1;
  let sawTrailingStar = false;
  if (trimmedEnd[endPos] === '*' && !isEscapedAt(trimmedEnd, endPos)) {
    sawTrailingStar = true;
    endPos--;
    while (endPos >= 0 && /\s/.test(trimmedEnd[endPos])) endPos--;
  }
  if (endPos >= 0 && /[a-zA-Z]/.test(trimmedEnd[endPos])) {
    let cmdStart = endPos;
    while (cmdStart > 0 && /[a-zA-Z]/.test(trimmedEnd[cmdStart - 1])) cmdStart--;
    const slashIdx = cmdStart - 1;
    if (slashIdx >= 0 && trimmedEnd[slashIdx] === '\\' && !isEscapedAt(trimmedEnd, slashIdx)) {
      const endCmd = trimmedEnd.slice(cmdStart, endPos + 1);
      if (sawTrailingStar) {
        if (STARRED_ARG_TAKING_CMDS.has(endCmd)) return true;
      } else if (ARG_TAKING_CMDS.has(endCmd) || DELIMITER_TAKING_CMDS.has(endCmd)) {
        return true;
      }
    }
  }

  return false;
}

function findSafeMatch(latex, sub, startPos = 0, precomputedCtx = null) {
  if (isUnsafeIsolationSubstring(sub)) return null;
  const ctx = precomputedCtx ?? analyzeLatexContext(latex);
  const n = latex.length;
  const startsWithBracket = sub.trimStart().startsWith('[');
  let pos = Math.max(0, startPos);

  while (pos <= n - sub.length) {
    const idx = latex.indexOf(sub, pos);
    if (idx === -1) return null;
    const endIdx = idx + sub.length;

    // Must not start mid-command or mid-escape
    const startsMidCmd = ctx.cmdId[idx] !== -1 && latex[idx] !== '\\';
    const endsMidCmd = endIdx < n && ctx.cmdId[endIdx] !== -1 && ctx.cmdId[endIdx] === ctx.cmdId[endIdx - 1];
    const startsMidEsc = ctx.escaped[idx] === 1 && (idx > 0 && ctx.escaped[idx - 1] === 1 && latex[idx - 1] === '\\');
    const endsMidEsc = endIdx < n && ctx.escaped[endIdx] === 1 && latex[endIdx - 1] === '\\' && ctx.escaped[endIdx - 1] === 1;

    let valid = !startsMidCmd && !endsMidCmd && !startsMidEsc && !endsMidEsc;

    if (valid) {
      const baseDepth = ctx.depth[idx];
      if (ctx.depth[endIdx] !== baseDepth) {
        valid = false;
      } else {
        for (let k = idx; k < endIdx; k++) {
          if (ctx.inBlockedArg[k] || ctx.depth[k + 1] < baseDepth) {
            valid = false;
            break;
          }
        }
      }
    }

    if (valid) {
      let prevK = idx - 1;
      while (prevK >= 0 && /\s/.test(latex[prevK])) prevK--;

      if (prevK >= 0 && ctx.cmdId[prevK] !== -1) {
        let prevStart = prevK;
        const prevId = ctx.cmdId[prevK];
        while (prevStart > 0 && ctx.cmdId[prevStart - 1] === prevId) prevStart--;
        const prevCmdName = latex.slice(prevStart + 1, prevK + 1);
        if (DELIMITER_TAKING_CMDS.has(prevCmdName)) {
          valid = false;
        } else if (startsWithBracket && OPTIONAL_ARG_TAKING_CMDS.has(prevCmdName)) {
          valid = false;
        }
      } else if (
        startsWithBracket
        && prevK >= 1
        && latex[prevK] === '\\'
        && latex[prevK - 1] === '\\'
        && !isEscapedAt(latex, prevK - 1)
      ) {
        valid = false;
      }

      if (valid) {
        let nextK = endIdx;
        while (nextK < n && /\s/.test(latex[nextK])) nextK++;
        if (nextK < n && /^\\(?:limits|nolimits|displaylimits)(?![a-zA-Z])/.test(latex.slice(nextK))) {
          valid = false;
        }
      }

      if (valid) {
        // Reject substrings that end inside an incomplete arg-taking command (e.g. `\frac{1}` in `\frac{1}{2}`)
        let lastNonWs = endIdx - 1;
        while (lastNonWs >= idx && /\s/.test(latex[lastNonWs])) lastNonWs--;
        if (lastNonWs >= idx && isUnbracedCmdArgPosition(latex, lastNonWs, ctx)) {
          valid = false;
        }
      }

      if (valid) {
        const needsOuterBraces = isUnbracedCmdArgPosition(latex, prevK, ctx);
        if (needsOuterBraces && !isSingleTexArgument(sub)) {
          valid = false;
        } else {
          return { idx, endIdx, needsOuterBraces };
        }
      }
    }

    pos = idx + 1;
  }
  return null;
}

function collectExistingHtmlWrapperRanges(str) {
  const ranges = [];
  let i = 0;
  while (i < str.length) {
    if (str[i] === '\\') {
      const isData = str.startsWith('\\htmlData', i) && !/[a-zA-Z]/.test(str[i + 9] ?? '');
      const isId = !isData && str.startsWith('\\htmlId', i) && !/[a-zA-Z]/.test(str[i + 7] ?? '');
      if (isData || isId) {
        let j = i + (isData ? 9 : 7);
        while (j < str.length && /\s/.test(str[j])) j++;
        if (str[j] === '{') {
          const closeAttr = findMatchingBrace(str, j, { skipComments: false });
          if (closeAttr !== -1) {
            let k = closeAttr + 1;
            while (k < str.length && /\s/.test(str[k])) k++;
            if (str[k] === '{') {
              const closeBody = findMatchingBrace(str, k);
              if (closeBody !== -1) {
                ranges.push([i, closeBody + 1]);
                i = closeBody + 1;
                continue;
              }
            }
          }
        }
      }
      i += 2;
      continue;
    }
    i++;
  }
  return ranges;
}

function matchVerbatimFirstArgCmdEnd(str, idx) {
  for (const cmd of ['\\href', '\\url', '\\htmlStyle']) {
    if (str.startsWith(cmd, idx) && !/[a-zA-Z]/.test(str[idx + cmd.length] ?? '')) {
      let j = idx + cmd.length;
      while (j < str.length && /\s/.test(str[j])) j++;
      if (j < str.length && str[j] === '{') {
        const closeB = findMatchingBrace(str, j, { skipComments: false });
        if (closeB !== -1) return closeB;
      }
    }
  }
  return -1;
}

export function scopeHtmlIdsInLatex(str, prevOwnerId, nextOwnerId, { onlyOwned = false } = {}) {
  if (typeof str !== 'string' || !str.includes('\\htmlId')) {
    return { latex: str, changed: false };
  }
  const prevPrefix = prevOwnerId ? `fm_tok_${prevOwnerId}_` : null;
  let out = '';
  let changed = false;
  let i = 0;
  while (i < str.length) {
    if (str[i] === '\\') {
      const verbEnd = matchVerbSpan(str, i);
      if (verbEnd !== -1) {
        out += str.slice(i, verbEnd + 1);
        i = verbEnd + 1;
        continue;
      }
      const verbatimArgEnd = matchVerbatimFirstArgCmdEnd(str, i);
      if (verbatimArgEnd !== -1) {
        out += str.slice(i, verbatimArgEnd + 1);
        i = verbatimArgEnd + 1;
        continue;
      }
      if (str.startsWith('\\htmlId', i) && !/[a-zA-Z]/.test(str[i + 7] ?? '')) {
        let j = i + 7;
        while (j < str.length && /\s/.test(str[j])) j++;
        if (str[j] === '{') {
          const closeId = findMatchingBrace(str, j, { skipComments: false });
          if (closeId !== -1) {
            const rawId = str.slice(j + 1, closeId).trim();
            if (rawId) {
              const hasOwnedPrefix = Boolean(prevPrefix && rawId.startsWith(prevPrefix) && rawId.length > prevPrefix.length);
              if (!onlyOwned || hasOwnedPrefix) {
                const logicalId = hasOwnedPrefix ? rawId.slice(prevPrefix.length) : rawId;
                const nextId = `fm_tok_${nextOwnerId}_${logicalId}`;
                out += `${str.slice(i, j + 1)}${nextId}}`;
                if (nextId !== rawId) changed = true;
                i = closeId + 1;
                continue;
              }
            }
            out += str.slice(i, closeId + 1);
            i = closeId + 1;
            continue;
          }
        }
      }
      out += str.slice(i, Math.min(str.length, i + 2));
      i += 2;
      continue;
    }
    if (str[i] === '%') {
      const start = i;
      while (i < str.length && str[i] !== '\n') i++;
      if (i < str.length && str[i] === '\n') i++;
      out += str.slice(start, i);
      continue;
    }
    out += str[i];
    i++;
  }
  return { latex: out, changed };
}

function gradientDescriptorToCss(grad) {
  const stopList = grad.stops
    .map((s) => {
      const pct = clamp(Number.isFinite(s.offset) ? s.offset : 0, 0, 1) * 100;
      const pctStr = Number(pct.toFixed(2));
      return `${s.color} ${pctStr}%`;
    })
    .join(', ');
  if (grad.__fmGradient === 'radial') {
    if (grad.units === 'userSpaceOnUse') {
      return `radial-gradient(circle, ${stopList})`;
    }
    const cx = Number((clamp(Number.isFinite(grad.x1) ? grad.x1 : 0.5, 0, 1) * 100).toFixed(2));
    const cy = Number((clamp(Number.isFinite(grad.y1) ? grad.y1 : 0.5, 0, 1) * 100).toFixed(2));
    return `radial-gradient(circle at ${cx}% ${cy}%, ${stopList})`;
  }
  const dx = (Number.isFinite(grad.x1) ? grad.x1 : 1) - (Number.isFinite(grad.x0) ? grad.x0 : 0);
  const dy = (Number.isFinite(grad.y1) ? grad.y1 : 0) - (Number.isFinite(grad.y0) ? grad.y0 : 0);
  const deg = (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12)
    ? 90
    : ((Math.atan2(dy, dx) * 180) / Math.PI) + 90;
  const normDeg = Number((((deg % 360) + 360) % 360).toFixed(4));
  return `linear-gradient(${normDeg}deg, ${stopList})`;
}

/**
 * Normalize LaTeX to NFC and instrument `{{ ... }}` brace groups, `\htmlId`, `\htmlData`,
 * and `opts.parts` into unified queryable token selectors.
 */
export function instrumentLatex(rawLatex, nodeId = 'math', opts = {}) {
  const nfc = String(rawLatex ?? '').normalize('NFC');
  const registry = new Map(); // alias -> { type: 'id' | 'part', attrVal: string, canonicalId: string }
  const aliasLists = new Map(); // alias -> canonicalId[]
  const orderedParts = [];
  const seenCanonical = new Set();
  const groupState = { nextIdx: 0 };

  const registerAliasList = (alias, canonicalId) => {
    if (!alias || typeof alias !== 'string') return;
    let list = aliasLists.get(alias);
    if (!list) {
      list = [];
      aliasLists.set(alias, list);
    }
    if (!list.includes(canonicalId)) list.push(canonicalId);
  };

  const addCanonical = (canonicalId, target) => {
    if (!seenCanonical.has(canonicalId)) {
      seenCanonical.add(canonicalId);
      orderedParts.push(canonicalId);
    }
    registerAlias(registry, canonicalId, target);
    registerAliasList(canonicalId, canonicalId);
  };

  function transformDoubleBraces(str) {
    let out = '';
    let i = 0;
    while (i < str.length) {
      if (str[i] === '\\') {
        const verbEnd = matchVerbSpan(str, i);
        if (verbEnd !== -1) {
          out += str.slice(i, verbEnd + 1);
          i = verbEnd + 1;
          continue;
        }
        const verbatimArgEnd = matchVerbatimFirstArgCmdEnd(str, i);
        if (verbatimArgEnd !== -1) {
          out += str.slice(i, verbatimArgEnd + 1);
          i = verbatimArgEnd + 1;
          continue;
        }
        out += str[i] + (str[i + 1] ?? '');
        i += 2;
        continue;
      }

      if (str[i] === '%') {
        let j = i + 1;
        while (j < str.length && str[j] !== '\n') j++;
        if (j < str.length && str[j] === '\n') j++;
        out += str.slice(i, j);
        i = j;
        continue;
      }

      if (str[i] === '{' && str[i + 1] === '{') {
        const attachedToCmdOrScript = isAttachedToCmdOrScript(str, i);
        if (!attachedToCmdOrScript) {
          const outerClose = findMatchingBrace(str, i);
          const innerClose = findMatchingBrace(str, i + 1);
          if (outerClose !== -1 && innerClose !== -1 && innerClose === outerClose - 1) {
            const myIdx = groupState.nextIdx++;
            const rawInner = str.slice(i + 2, innerClose);
            const transformedInner = transformDoubleBraces(rawInner);
            const partId = `fm_g${myIdx}`;
            const target = { type: 'part', attrVal: partId, canonicalId: partId };

            registerAlias(registry, partId, target);
            registerAlias(registry, String(myIdx), target);
            registerAlias(registry, `part_${myIdx}`, target);
            const trimmedKey = rawInner.trim();
            if (trimmedKey) {
              registerAlias(registry, trimmedKey, target);
            }

            out += `\\htmlData{part=${partId}}{${transformedInner}}`;
            i = outerClose + 1;
            continue;
          }
        }
      }

      out += str[i];
      i++;
    }
    return out;
  }

  let prepared = transformDoubleBraces(nfc);

  // Scan explicit \htmlId{id}{...} and \htmlData{attrs}{...} in left-to-right pre-order
  const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nodePrefixRe = new RegExp(`^fm_tok_${escapeRe(nodeId)}_(.+)$`);
  const ownerPrefixRe = opts.scopedOwnerId && opts.scopedOwnerId !== nodeId
    ? new RegExp(`^fm_tok_${escapeRe(opts.scopedOwnerId)}_(.+)$`)
    : null;

  function scanExistingTags(str) {
    let i = 0;
    while (i < str.length) {
      if (str[i] === '\\') {
        const verbEnd = matchVerbSpan(str, i);
        if (verbEnd !== -1) {
          i = verbEnd + 1;
          continue;
        }
        const verbatimArgEnd = matchVerbatimFirstArgCmdEnd(str, i);
        if (verbatimArgEnd !== -1) {
          i = verbatimArgEnd + 1;
          continue;
        }
        if (str.startsWith('\\htmlId', i) && !/[a-zA-Z]/.test(str[i + 7] ?? '')) {
          let j = i + 7;
          while (j < str.length && /\s/.test(str[j])) j++;
          if (str[j] === '{') {
            const closeId = findMatchingBrace(str, j, { skipComments: false });
            if (closeId !== -1) {
              const idVal = str.slice(j + 1, closeId).trim();
              const target = { type: 'id', attrVal: idVal, canonicalId: idVal };
              addCanonical(idVal, target);
              const mNode = idVal.match(nodePrefixRe) || (ownerPrefixRe ? idVal.match(ownerPrefixRe) : null);
              if (mNode) {
                registerAlias(registry, mNode[1], target);
                registerAliasList(mNode[1], idVal);
              }
              i = closeId + 1;
              continue;
            }
          }
        }
        if (str.startsWith('\\htmlData', i) && !/[a-zA-Z]/.test(str[i + 9] ?? '')) {
          let j = i + 9;
          while (j < str.length && /\s/.test(str[j])) j++;
          if (str[j] === '{') {
            const closeData = findMatchingBrace(str, j, { skipComments: false });
            if (closeData !== -1) {
              const attrs = splitDataAttrs(str.slice(j + 1, closeData));
              if (attrs.part) {
                const target = { type: 'part', attrVal: attrs.part, canonicalId: attrs.part };
                addCanonical(attrs.part, target);
              }
              i = closeData + 1;
              continue;
            }
          }
        }
        i += 2;
        continue;
      }
      if (str[i] === '%') {
        while (i < str.length && str[i] !== '\n') i++;
        if (i < str.length && str[i] === '\n') i++;
        continue;
      }
      i++;
    }
  }

  scanExistingTags(prepared);

  // Optional opts.parts auto-wrapping { partId: substring }
  if (opts.parts && typeof opts.parts === 'object') {
    let insertedAny = false;
    for (const [partId, rawSub] of Object.entries(opts.parts)) {
      if (!partId || typeof rawSub !== 'string' || !rawSub) continue;
      if (registry.has(partId)) continue;
      const subNfc = rawSub.normalize('NFC');
      const match = findSafeMatch(prepared, subNfc);
      if (match) {
        const target = { type: 'part', attrVal: partId, canonicalId: partId };
        addCanonical(partId, target);
        const wrapped = match.needsOuterBraces
          ? `{\\htmlData{part=${partId}}{${subNfc}}}`
          : `\\htmlData{part=${partId}}{${subNfc}}`;
        prepared =
          prepared.slice(0, match.idx)
          + wrapped
          + prepared.slice(match.idx + subNfc.length);
        insertedAny = true;
      }
    }
      if (insertedAny) {
      orderedParts.length = 0;
      seenCanonical.clear();
      scanExistingTags(prepared);
    }
  }

  // Optional opts.substringsToIsolate auto-wrapping (longest-first non-overlapping right-to-left splice)
  if (Array.isArray(opts.substringsToIsolate) && opts.substringsToIsolate.length > 0) {
    const normalizedSubs = [];
    const seenSub = new Set();
    for (let i = 0; i < opts.substringsToIsolate.length; i++) {
      const raw = opts.substringsToIsolate[i];
      if (typeof raw !== 'string') continue;
      const subNfc = raw.normalize('NFC');
      if (!subNfc || seenSub.has(subNfc)) continue;
      seenSub.add(subNfc);
      normalizedSubs.push({ sub: subNfc, origIdx: i });
    }
    // Longest substrings first so compound expressions (e.g. \text{Đạo hàm}, x^2) beat single chars
    normalizedSubs.sort((a, b) => (b.sub.length - a.sub.length) || (a.origIdx - b.origIdx));

    const existingRanges = collectExistingHtmlWrapperRanges(prepared);
    const ctx = analyzeLatexContext(prepared);
    const chosenMatches = [];

    const overlapsAny = (start, end) => {
      for (const [rs, re] of existingRanges) {
        if (start < re && end > rs) return true;
      }
      for (const m of chosenMatches) {
        if (start < m.endIdx && end > m.idx) return true;
      }
      return false;
    };

    for (const item of normalizedSubs) {
      let searchPos = 0;
      let occ = 0;
      while (searchPos <= prepared.length - item.sub.length) {
        const m = findSafeMatch(prepared, item.sub, searchPos, ctx);
        if (!m) break;
        if (!overlapsAny(m.idx, m.endIdx)) {
          const partId = occ === 0 ? `iso_${item.origIdx}` : `iso_${item.origIdx}_${occ}`;
          chosenMatches.push({
            idx: m.idx,
            endIdx: m.endIdx,
            needsOuterBraces: m.needsOuterBraces,
            sub: item.sub,
            partId,
          });
          occ += 1;
          searchPos = m.endIdx;
        } else {
          searchPos = m.idx + 1;
        }
      }
    }

    if (chosenMatches.length > 0) {
      // Splice right-to-left so indices remain exact
      chosenMatches.sort((a, b) => b.idx - a.idx);
      for (const m of chosenMatches) {
        const wrapped = m.needsOuterBraces
          ? `{\\htmlData{part=${m.partId}}{${m.sub}}}`
          : `\\htmlData{part=${m.partId}}{${m.sub}}`;
        prepared = prepared.slice(0, m.idx) + wrapped + prepared.slice(m.endIdx);
      }

      // Register aliases in left-to-right order
      chosenMatches.sort((a, b) => a.idx - b.idx);
      for (const m of chosenMatches) {
        const target = { type: 'part', attrVal: m.partId, canonicalId: m.partId };
        registerAlias(registry, m.partId, target);
        registerAlias(registry, m.sub, target);
        registerAliasList(m.partId, m.partId);
        registerAliasList(m.sub, m.partId);
      }

      orderedParts.length = 0;
      seenCanonical.clear();
      scanExistingTags(prepared);
    }
  }

  return { nfc, prepared, registry, orderedParts, aliasLists };
}

const RESERVED_KATEX_DOM_ID_RE = /^(?:fm-|scene|board|mode|timeline|collab|inspector|cmd|export|new-scene|undo|redo|play|audio|step|loop|safe|ripple|curve|qa|proxy|dope|stage|status|left-|right-|render-|frame-|scrubber|pin-|gizmo|tracker|character|spatial|markers|bounds|waveform|workspace|open-|lang-|content-|assets-|asset-copy-|panel-|import-|mastering-|outliner-|run-full-audit-btn|tl-|command-palette-|review-|project-hub-|color-|fill-|stroke-)/i;
const SAFE_KATEX_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_KATEX_DATA_VAL_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * Strict KaTeX `trust` allowlist callback preventing XSS, external URLs,
 * arbitrary CSS/class injection, and DOM ID clobbering (even after macro expansion).
 */
export function fremionKatexTrust(ctx) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (ctx.command === '\\htmlData') {
    const attrs = ctx.attributes;
    if (!attrs || typeof attrs !== 'object') return false;
    const keys = Object.keys(attrs);
    if (keys.length === 0) return false;
    for (const k of keys) {
      if (k !== 'data-part') return false;
      const v = attrs[k];
      if (typeof v !== 'string' || !SAFE_KATEX_DATA_VAL_RE.test(v)) return false;
    }
    return true;
  }
  if (ctx.command === '\\htmlId') {
    const id = ctx.id;
    if (typeof id !== 'string' || !SAFE_KATEX_ID_RE.test(id)) return false;
    if (RESERVED_KATEX_DOM_ID_RE.test(id)) return false;
    return true;
  }
  return false;
}

function measureVirtualKatexTree(katexLib, preparedLatex, opts) {
  const { displayMode, fontSize, throwOnError, macros } = opts;
  let tree;
  try {
    tree = katexLib.__renderToHTMLTree(preparedLatex, {
      displayMode,
      trust: fremionKatexTrust,
      strict: false,
      throwOnError,
      macros,
    });
  } catch (err) {
    if (throwOnError) throw err;
    const estW = Math.max(fontSize, preparedLatex.length * fontSize * 0.5);
    const estH = fontSize * 1.25;
    return {
      bounds: { x: -estW * 0.5, y: -estH * 0.5, width: estW, height: estH },
      partBounds: new Map(),
    };
  }

  const basePx = fontSize * 1.21;
  const partBoxes = new Map(); // canonicalKey -> { minX, minY, maxX, maxY }
  const totalBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

  function includeBox(box, x0, y0, x1, y1) {
    if (x0 < box.minX) box.minX = x0;
    if (y0 < box.minY) box.minY = y0;
    if (x1 > box.maxX) box.maxX = x1;
    if (y1 > box.maxY) box.maxY = y1;
  }

  function resolveChildScale(node, parentScale) {
    let s = parentScale;
    const classes = Array.isArray(node.classes) ? node.classes : [];
    for (const c of classes) {
      if (Object.hasOwn(KATEX_SIZE_SCALES, c)) {
        s = basePx * KATEX_SIZE_SCALES[c];
      }
    }
    if (Number.isFinite(node.maxFontSize) && node.maxFontSize > 0 && node.maxFontSize < 1) {
      s = Math.min(s, basePx * node.maxFontSize);
    }
    return s;
  }

  function walk(node, x, y, scalePx, activeParts) {
    if (!node) return 0;
    const classes = Array.isArray(node.classes) ? node.classes : [];
    if (classes.includes('katex-mathml') || classes.includes('katex-strut')) {
      return 0;
    }

    const nextScale = resolveChildScale(node, scalePx);
    const style = node.style || {};
    const ml = parseEm(style.marginLeft) * nextScale;
    const mr = parseEm(style.marginRight) * nextScale;
    let curX = x + ml;

    // Track if this node represents a tagged part
    const ownId = node.attributes?.id;
    const ownPart = node.attributes?.['data-part'];
    const addedKeys = [];
    if (ownId) addedKeys.push(`id:${ownId}`);
    if (ownPart) addedKeys.push(`part:${ownPart}`);
    const nextParts = addedKeys.length > 0 ? [...activeParts, ...addedKeys] : activeParts;

    // Leaf symbol node
    if (typeof node.text === 'string' && (!Array.isArray(node.children) || node.children.length === 0)) {
      if (node.text === '\u200B') return ml + mr;
      const gCount = Array.from(GRAPHEME_SEGMENTER.segment(node.text)).length || 1;
      let wEm = Number.isFinite(node.width) ? node.width : 0;
      if (gCount > 1) {
        wEm = Math.max(wEm, gCount * 0.52);
      } else if (wEm <= 0 && node.text.trim().length > 0) {
        wEm = 0.52;
      }
      const wPx = wEm * nextScale;
      const hPx = Math.max(0.2, node.height ?? 0.68) * nextScale;
      const dPx = Math.max(0, node.depth ?? 0) * nextScale;

      if (wPx > 0 || hPx > 0) {
        const x0 = curX;
        const x1 = curX + wPx;
        const y0 = y - hPx;
        const y1 = y + dPx;
        includeBox(totalBox, x0, y0, x1, y1);
        for (const key of nextParts) {
          let b = partBoxes.get(key);
          if (!b) {
            b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
            partBoxes.set(key, b);
          }
          includeBox(b, x0, y0, x1, y1);
        }
      }
      return ml + wPx + mr;
    }

    // Vertical stack (`vlist`)
    if (classes.includes('vlist') && Array.isArray(node.children)) {
      let maxRowW = 0;
      for (const row of node.children) {
        if (!row) continue;
        const rStyle = row.style || {};
        let pstrutEm = 0;
        if (Array.isArray(row.children)) {
          const ps = row.children.find((c) => Array.isArray(c?.classes) && c.classes.includes('pstrut'));
          if (ps?.style?.height) pstrutEm = parseEm(ps.style.height);
        }
        const topEm = parseEm(rStyle.top);
        const rowDy = (pstrutEm + topEm) * nextScale;
        const rowW = walk(row, curX, y + rowDy, nextScale, nextParts);
        if (rowW > maxRowW) maxRowW = rowW;
      }
      return ml + maxRowW + mr;
    }

    // Horizontal container
    let advance = 0;
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const cw = walk(child, curX + advance, y, nextScale, nextParts);
        advance += cw;
      }
    }

    // If an enclosing span had non-zero height/depth but zero child width (e.g. empty/strut)
    if (addedKeys.length > 0 && advance === 0 && ((node.height ?? 0) > 0 || (node.depth ?? 0) > 0)) {
      const hPx = (node.height ?? 0.7) * nextScale;
      const dPx = (node.depth ?? 0) * nextScale;
      const wPx = Math.max(4, nextScale * 0.3);
      includeBox(totalBox, curX, y - hPx, curX + wPx, y + dPx);
      for (const key of addedKeys) {
        let b = partBoxes.get(key);
        if (!b) {
          b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
          partBoxes.set(key, b);
        }
        includeBox(b, curX, y - hPx, curX + wPx, y + dPx);
      }
    }

    return ml + advance + mr;
  }

  walk(tree, 0, 0, basePx, []);

  if (!Number.isFinite(totalBox.minX) || totalBox.maxX <= totalBox.minX) {
    const fallbackW = preparedLatex.trim() ? Math.max(fontSize * 0.5, fontSize * 0.6) : 0;
    const fallbackH = preparedLatex.trim() ? fontSize * 1.2 : 0;
    return {
      bounds: {
        x: normZero(-fallbackW * 0.5),
        y: normZero(-fallbackH * 0.5),
        width: normZero(fallbackW),
        height: normZero(fallbackH),
      },
      partBounds: new Map(),
    };
  }

  const totalW = Math.max(1, totalBox.maxX - totalBox.minX);
  const totalH = Math.max(1, totalBox.maxY - totalBox.minY);
  const cx = (totalBox.minX + totalBox.maxX) * 0.5;
  const cy = (totalBox.minY + totalBox.maxY) * 0.5;

  const centeredParts = new Map();
  for (const [k, b] of partBoxes.entries()) {
    if (!Number.isFinite(b.minX)) continue;
    centeredParts.set(k, {
      x: normZero(b.minX - cx),
      y: normZero(b.minY - cy),
      width: normZero(Math.max(1, b.maxX - b.minX)),
      height: normZero(Math.max(1, b.maxY - b.minY)),
    });
  }

  return {
    bounds: {
      x: normZero(-totalW * 0.5),
      y: normZero(-totalH * 0.5),
      width: normZero(totalW),
      height: normZero(totalH),
    },
    partBounds: centeredParts,
  };
}

function ensureGlobalKatexStyle() {
  if (typeof document === 'undefined' || !document.head) return;
  if (typeof document.getElementById === 'function' && document.getElementById('fm-katex-style')) {
    return;
  }
  const style = document.createElement('style');
  style.id = 'fm-katex-style';
  style.textContent = [
    '.fm-math-node { display: inline-block; width: max-content; white-space: nowrap; pointer-events: none; line-height: normal; margin: 0; padding: 0; }',
    '.fm-math-node .katex-display { margin: 0 !important; }',
    `.fm-math-node .katex .text, .fm-math-node .katex .textrm { font-family: ${TYPOGRAPHY.math}; }`,
  ].join('\n');
  document.head.appendChild(style);
}

export class MathExpr extends Node {
  constructor(opts = {}) {
    if (opts.latex != null && typeof opts.latex !== 'string') {
      throw new TypeError(`MathExpr "latex" must be a string, got ${typeof opts.latex}`);
    }
    super({ idPrefix: 'math', ...opts });

    this.latex = String(opts.latex ?? '').normalize('NFC');
    this.displayMode = opts.displayMode ?? true;
    this.fontSize = opts.fontSize ?? 42;
    this.color = opts.color !== undefined && opts.color !== null
      ? (isGradientDescriptor(opts.color) ? deepClone(opts.color) : opts.color)
      : PALETTE.inkPure;
    this.revealProgress = opts.revealProgress ?? 1;
    this.revealMode = opts.revealMode ?? 'wipe'; // 'wipe' | 'tokens' | 'write'
    this.throwOnError = opts.throwOnError ?? true;
    this.macros = opts.macros ? { ...opts.macros } : {};
    this.parts = opts.parts ? { ...opts.parts } : null;

    if (opts.substringsToIsolate !== undefined && opts.substringsToIsolate !== null && !Array.isArray(opts.substringsToIsolate)) {
      throw new TypeError(`MathExpr "substringsToIsolate" must be an Array of strings, got ${typeof opts.substringsToIsolate}`);
    }
    this.substringsToIsolate = Array.isArray(opts.substringsToIsolate)
      ? opts.substringsToIsolate.map((s) => {
          if (typeof s !== 'string') {
            throw new TypeError(`MathExpr substringsToIsolate entries must be strings, got ${typeof s}`);
          }
          return s.normalize('NFC');
        })
      : null;

    if (opts.partColors !== undefined && opts.partColors !== null && (typeof opts.partColors !== 'object' || Array.isArray(opts.partColors))) {
      throw new TypeError('MathExpr "partColors" must be a plain object');
    }
    this.partColors = {};
    if (opts.partColors) {
      for (const [k, v] of Object.entries(opts.partColors)) {
        this.partColors[String(k).normalize('NFC')] = v;
      }
    }

    if (opts.partStyles !== undefined && opts.partStyles !== null && (typeof opts.partStyles !== 'object' || Array.isArray(opts.partStyles))) {
      throw new TypeError('MathExpr "partStyles" must be a plain object');
    }
    this.partStyles = {};
    if (opts.partStyles) {
      for (const [k, v] of Object.entries(opts.partStyles)) {
        this.partStyles[String(k).normalize('NFC')] = deepClone(v);
      }
    }

    this._katex = opts.katex ?? globalThis.katex ?? katexEsm;
    this._renderGate = opts.renderGate ?? null;
    this._domElement = null;
    this._contentElement = null;
    this._partElements = new Map();
    this._partRegistry = new Map();
    this._partAliasLists = new Map();
    this._orderedParts = [];
    this._preparedLatex = '';
    this._partLocalBounds = new Map();
    this._localBounds = null;
    this._nodeMetrics = null;
    this._renderedSignature = '';
    this._domSignature = '';
    this._fontReadyAttached = false;
    this._styledPartEls = new Set();
    this._gradBorderEls = new Set();
    this._gradSvgEls = new Map();
    this._writeLeafEls = [];
    this._suspendPartStyleTransforms = false;
    this._scopedHtmlIdOwner = null;

    this._ensurePrepared();
    if (!opts._deferDom) {
      if (typeof document !== 'undefined') {
        this._ensureDomRendered();
      } else {
        this._ensureNodeMetrics();
      }
    }

    if (this._renderGate) {
      this.registerWithRenderGate(this._renderGate);
    }
  }

  registerWithRenderGate(renderGate) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;
    if (typeof document !== 'undefined' && document.fonts) {
      const handle = renderGate.delayRender(`math_${this.id}`);
      const tasks = [];

      if (typeof document.fonts[Symbol.iterator] === 'function') {
        for (const face of document.fonts) {
          const fam = String(face?.family ?? '').replace(/^["']|["']$/g, '');
          if (/^KaTeX_/i.test(fam) && face.status !== 'loaded' && typeof face.load === 'function') {
            tasks.push(Promise.resolve(face.load()).catch(() => {}));
          }
        }
      }

      if (typeof document.fonts.load === 'function') {
        const fs = `${this.fontSize}px`;
        const sample = this.latex || '0';
        tasks.push(
          Promise.resolve(document.fonts.load(`${fs} "KaTeX_Main"`, '123+x=0')).catch(() => {}),
          Promise.resolve(document.fonts.load(`italic ${fs} "KaTeX_Math"`, 'xyzabc')).catch(() => {}),
        );
        if (/\\text|\\textrm|\\textbf|\\textit|[^\x00-\x7F]/.test(sample)) {
          const vnSample = `${sample} Tiếng Việt Đạo hàm 0/0`;
          tasks.push(
            Promise.resolve(document.fonts.load(`${fs} "Be Vietnam Pro"`, vnSample)).catch(() => {}),
            Promise.resolve(document.fonts.load(`700 ${fs} "Be Vietnam Pro"`, vnSample)).catch(() => {}),
          );
        }
      }

      Promise.all(tasks)
        .then(() => document.fonts.ready)
        .then(
          () => {
            this.invalidateBounds();
            if (this._domElement) this._syncDynamicDomStyles();
            renderGate.continueRender(handle);
          },
          (err) => renderGate.cancelRender(err)
        );
    }
    return this;
  }

  invalidateBounds() {
    this._localBounds = null;
    this._partLocalBounds.clear();
    this._nodeMetrics = null;
    return this;
  }

  _getContentSignature() {
    const norm = String(this.latex ?? '').normalize('NFC');
    if (this.latex !== norm) this.latex = norm;
    const partColorKeys = this.partColors && typeof this.partColors === 'object'
      ? Object.keys(this.partColors).map((k) => String(k).normalize('NFC')).sort()
      : [];
    const partStyleKeys = this.partStyles && typeof this.partStyles === 'object'
      ? Object.keys(this.partStyles).map((k) => String(k).normalize('NFC')).sort()
      : [];
    return [
      norm,
      this.displayMode ? '1' : '0',
      this.throwOnError ? '1' : '0',
      JSON.stringify(this.macros || {}),
      JSON.stringify(this.parts || null),
      JSON.stringify(this.substringsToIsolate || null),
      JSON.stringify(partColorKeys),
      JSON.stringify(partStyleKeys),
      this.id,
    ].join('|');
  }

  _syncScopedHtmlIdOwner() {
    if (this._scopedHtmlIdOwner && this.id !== this._scopedHtmlIdOwner) {
      const res = scopeHtmlIdsInLatex(this.latex, this._scopedHtmlIdOwner, this.id, { onlyOwned: true });
      this.latex = res.latex;
      this._scopedHtmlIdOwner = this.id;
      this._renderedSignature = '';
      this._domSignature = '';
    }
  }

  _ensurePrepared() {
    this._syncScopedHtmlIdOwner();
    const sig = this._getContentSignature();
    if (this._renderedSignature === sig) return sig;

    let info = instrumentLatex(this.latex, this.id, {
      parts: this.parts,
      substringsToIsolate: this.substringsToIsolate,
      scopedOwnerId: this._scopedHtmlIdOwner,
    });

    // Auto-isolate any unregistered keys declared in partColors/partStyles (e.g. constructor options
    // or post-construction direct mutation) without mutating `this.substringsToIsolate`.
    const extraIso = [];
    const seenExtra = new Set(Array.isArray(this.substringsToIsolate) ? this.substringsToIsolate : []);
    const collectExtra = (mapObj) => {
      if (!mapObj || typeof mapObj !== 'object') return;
      for (const rawKey of Object.keys(mapObj)) {
        const key = String(rawKey).normalize('NFC');
        if (!key || seenExtra.has(key) || info.registry.has(key)) continue;
        seenExtra.add(key);
        extraIso.push(key);
      }
    };
    collectExtra(this.partColors);
    collectExtra(this.partStyles);

    if (extraIso.length > 0) {
      const mergedIso = Array.isArray(this.substringsToIsolate)
        ? [...this.substringsToIsolate, ...extraIso]
        : extraIso;
      info = instrumentLatex(this.latex, this.id, {
        parts: this.parts,
        substringsToIsolate: mergedIso,
        scopedOwnerId: this._scopedHtmlIdOwner,
      });
    }

    const prevPrepared = this._preparedLatex;
    this._preparedLatex = info.prepared;
    this._partRegistry = info.registry;
    this._partAliasLists = info.aliasLists;
    this._orderedParts = info.orderedParts;
    this._renderedSignature = sig;
    if (prevPrepared !== this._preparedLatex) {
      this.invalidateBounds();
    }
    return sig;
  }

  _ensureNodeMetrics() {
    this._ensurePrepared();
    const mSig = [
      this._preparedLatex,
      this.displayMode ? '1' : '0',
      this.throwOnError ? '1' : '0',
      JSON.stringify(this.macros || {}),
      `fs=${this.fontSize}`,
    ].join('|');
    if (this._nodeMetrics && this._nodeMetrics.sig === mSig) {
      return this._nodeMetrics;
    }
    const measured = measureVirtualKatexTree(this._katex, this._preparedLatex, {
      displayMode: this.displayMode,
      fontSize: this.fontSize,
      throwOnError: this.throwOnError,
      macros: this.macros,
    });
    this._nodeMetrics = { sig: mSig, ...measured };
    return this._nodeMetrics;
  }

  _ensureDomRendered() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    ensureGlobalKatexStyle();

    if (!this._domElement) {
      this._domElement = document.createElement('div');
      this._domElement.className = 'fm-math-node';
      if (this._domElement.dataset) {
        this._domElement.dataset.nodeId = this.id;
      }
      this._domElement.style.display = 'inline-block';
      this._domElement.style.width = 'max-content';
      this._domElement.style.whiteSpace = 'nowrap';
      this._domElement.style.pointerEvents = 'none';
      this._domElement.style.lineHeight = 'normal';

      this._contentElement = document.createElement('div');
      this._contentElement.className = 'fm-math-content';
      this._domElement.appendChild(this._contentElement);

      if (!this._fontReadyAttached && document.fonts?.ready) {
        this._fontReadyAttached = true;
        Promise.resolve(document.fonts.ready).then(() => {
          this.invalidateBounds();
        }, () => {});
      }
    }

    this._ensurePrepared();
    const domSig = [
      this._preparedLatex,
      this.displayMode ? '1' : '0',
      this.throwOnError ? '1' : '0',
      JSON.stringify(this.macros || {}),
      this.id,
    ].join('|');
    if (this._domSignature !== domSig) {
      this._katex.render(this._preparedLatex, this._contentElement, {
        displayMode: this.displayMode,
        trust: fremionKatexTrust,
        strict: false,
        throwOnError: this.throwOnError,
        macros: this.macros,
      });
      this._domSignature = domSig;
      this.invalidateBounds();

      // Normalize .katex-display margin inline as defense-in-depth
      if (typeof this._contentElement.querySelectorAll === 'function') {
        for (const kd of this._contentElement.querySelectorAll('.katex-display')) {
          if (kd.style) kd.style.margin = '0';
        }
      }
      this._indexDomPartElements();
    }

    this._syncDynamicDomStyles();
    return this._domElement;
  }

  _indexDomPartElements() {
    this._partElements.clear();
    this._writeLeafEls = [];
    if (!this._contentElement || typeof this._contentElement.querySelectorAll !== 'function') return;

    const idMap = new Map();
    const partMap = new Map();
    for (const el of this._contentElement.querySelectorAll('[id]')) {
      if (el.id) idMap.set(el.id, el);
    }
    for (const el of this._contentElement.querySelectorAll('[data-part]')) {
      const pVal = el.getAttribute?.('data-part') ?? el.dataset?.part;
      if (pVal) partMap.set(pVal, el);
    }

    for (const [alias, info] of this._partRegistry.entries()) {
      const found = info.type === 'id' ? idMap.get(info.attrVal) : partMap.get(info.attrVal);
      if (found) {
        this._partElements.set(alias, found);
      }
    }

    // Collect visual leaf spans inside .katex-html for progressive `revealMode: 'write'`
    const katexHtml = typeof this._contentElement.querySelector === 'function'
      ? this._contentElement.querySelector('.katex-html')
      : null;
    if (katexHtml) {
      const leaves = [];
      const SKIP_CLS = /\b(?:katex-mathml|katex-strut|pstrut|vlist-s|nulldelimiter)\b/;
      const STRUCT_LEAF_CLS = /\b(?:frac-line|sqrt-sign|hide-tail|overline-line|underline-line|hline)\b/;
      const walkLeaves = (el) => {
        if (!el || el.nodeType === 3) return;
        const cls = typeof el.className === 'string'
          ? el.className
          : (typeof el.getAttribute === 'function' ? String(el.getAttribute('class') || '') : '');
        if (SKIP_CLS.test(cls)) return;
        const tag = String(el.tagName || '').toLowerCase();
        if (tag === 'svg') {
          leaves.push(el);
          return;
        }
        if (STRUCT_LEAF_CLS.test(cls)) {
          leaves.push(el);
          return;
        }
        const children = Array.from(el.children || []);
        if (children.length === 0) {
          const txt = typeof el.textContent === 'string' ? el.textContent.replace(/\u200B/g, '').trim() : '';
          if (txt.length > 0) {
            leaves.push(el);
          }
          return;
        }
        for (const ch of children) walkLeaves(ch);
      };
      walkLeaves(katexHtml);
      this._writeLeafEls = leaves;
    }
  }

  _resolveCanonicalIdsForKey(pattern) {
    this._ensurePrepared();
    if (typeof pattern === 'string') {
      const key = pattern.normalize('NFC');
      const list = this._partAliasLists.get(key);
      if (list && list.length > 0) return [...list];
      const reg = this._partRegistry.get(key);
      if (reg?.canonicalId) return [reg.canonicalId];
      // Also check matching by rendered text content of canonical parts
      const matched = [];
      for (const cid of this._orderedParts) {
        const el = this._partElements.get(cid);
        const txt = el?.textContent ? el.textContent.normalize('NFC').trim() : '';
        if (txt && txt === key) matched.push(cid);
      }
      return matched;
    }
    if (pattern instanceof RegExp) {
      const safeRe = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));
      const matched = new Set();
      for (const [alias, info] of this._partRegistry.entries()) {
        if (safeRe.test(alias)) matched.add(info.canonicalId);
      }
      for (const cid of this._orderedParts) {
        const el = this._partElements.get(cid);
        const txt = el?.textContent ? el.textContent.normalize('NFC').trim() : '';
        if (txt && safeRe.test(txt)) matched.add(cid);
      }
      return Array.from(matched);
    }
    return [];
  }

  _ensureIsolatedPattern(strPattern) {
    const key = strPattern.normalize('NFC');
    this._ensurePrepared();
    if (this._partRegistry.has(key)) return;
    const nextIso = Array.isArray(this.substringsToIsolate) ? [...this.substringsToIsolate] : [];
    if (!nextIso.includes(key)) {
      nextIso.push(key);
      this.substringsToIsolate = nextIso;
      this._renderedSignature = '';
      this._ensurePrepared();
      if (typeof document !== 'undefined' && this._domElement) {
        this._ensureDomRendered();
      }
    }
  }

  /**
   * Color all isolated occurrences matching `pattern` (string substring, part ID, or RegExp).
   * Automatically isolates string patterns if not already isolated. Snapshot-safe via `this.partColors`.
   */
  setColorByTex(pattern, color) {
    if (typeof pattern !== 'string' && !(pattern instanceof RegExp)) {
      throw new TypeError(`MathExpr.setColorByTex pattern must be a string or RegExp, got ${typeof pattern}`);
    }
    if (color !== null && typeof color !== 'string') {
      throw new TypeError(`MathExpr.setColorByTex color must be a CSS color string or null, got ${typeof color}`);
    }
    if (!this.partColors || typeof this.partColors !== 'object') {
      this.partColors = {};
    }
    if (typeof pattern === 'string') {
      const key = pattern.normalize('NFC');
      if (!key) throw new TypeError('MathExpr.setColorByTex pattern must be non-empty');
      if (color === null) {
        delete this.partColors[key];
      } else {
        this._ensureIsolatedPattern(key);
        this.partColors[key] = color;
      }
    } else {
      const cids = this._resolveCanonicalIdsForKey(pattern);
      for (const cid of cids) {
        if (color === null) delete this.partColors[cid];
        else this.partColors[cid] = color;
      }
    }
    if (typeof document !== 'undefined' && this._domElement) {
      this._syncDynamicDomStyles();
    }
    return this;
  }

  /**
   * Apply a plain snapshot-safe style object `{ color?, opacity?, scale?, backgroundColor?, fontWeight?, textShadow?, filter?, offsetX?, offsetY? }`
   * to isolated occurrences matching `pattern`.
   */
  setPartStyle(pattern, style) {
    if (typeof pattern !== 'string' && !(pattern instanceof RegExp)) {
      throw new TypeError(`MathExpr.setPartStyle pattern must be a string or RegExp, got ${typeof pattern}`);
    }
    if (style !== null && (typeof style !== 'object' || Array.isArray(style))) {
      throw new TypeError(`MathExpr.setPartStyle style must be a plain object or null, got ${typeof style}`);
    }
    if (!this.partStyles || typeof this.partStyles !== 'object') {
      this.partStyles = {};
    }
    if (typeof pattern === 'string') {
      const key = pattern.normalize('NFC');
      if (!key) throw new TypeError('MathExpr.setPartStyle pattern must be non-empty');
      if (style === null) {
        delete this.partStyles[key];
      } else {
        this._ensureIsolatedPattern(key);
        this.partStyles[key] = deepClone(style);
      }
    } else {
      const cids = this._resolveCanonicalIdsForKey(pattern);
      for (const cid of cids) {
        if (style === null) delete this.partStyles[cid];
        else this.partStyles[cid] = deepClone(style);
      }
    }
    if (typeof document !== 'undefined' && this._domElement) {
      this._syncDynamicDomStyles();
    }
    return this;
  }

  getParts(tokenId, camera = null, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    if (tokenId == null) return [];
    this._ensurePrepared();
    const key = String(tokenId).normalize('NFC');
    const cids = this._resolveCanonicalIdsForKey(key);
    if (cids.length === 0) {
      const single = this.getPart(key, camera, width, height, t);
      return single ? [single] : [];
    }
    return cids.map((cid) => this.getPart(cid, camera, width, height, t)).filter(Boolean);
  }

  getWriteLeafCount() {
    if (typeof document !== 'undefined') {
      this._ensureDomRendered();
      return this._writeLeafEls.length;
    }
    return this._orderedParts.length;
  }

  _applyPartColorsAndStyles() {
    // Clear previously applied styles for full seek-invariance
    for (const el of this._styledPartEls) {
      if (!el?.style) continue;
      el.style.color = '';
      el.style.webkitTextFillColor = '';
      el.style.backgroundColor = '';
      el.style.fontWeight = '';
      el.style.textShadow = '';
      el.style.filter = '';
      el.style.transform = '';
      el.style.display = '';
      el.style.transformOrigin = '';
      el.style.opacity = '';
    }
    this._styledPartEls.clear();

    const suspendTransforms = Boolean(this._suspendPartStyleTransforms);
    const applyToIds = (cids, styleObj) => {
      for (const cid of cids) {
        const el = this._partElements.get(cid);
        if (!el || !el.style) continue;
        this._styledPartEls.add(el);
        if (typeof styleObj.color === 'string') {
          el.style.color = styleObj.color;
          el.style.webkitTextFillColor = styleObj.color;
        }
        if (typeof styleObj.backgroundColor === 'string') el.style.backgroundColor = styleObj.backgroundColor;
        if (styleObj.fontWeight != null) el.style.fontWeight = String(styleObj.fontWeight);
        if (typeof styleObj.textShadow === 'string') el.style.textShadow = styleObj.textShadow;
        if (typeof styleObj.filter === 'string') el.style.filter = styleObj.filter;
        if (!suspendTransforms) {
          if (typeof styleObj.opacity === 'number' && Number.isFinite(styleObj.opacity)) {
            el.style.opacity = String(clamp(styleObj.opacity, 0, 1));
          }
          const hasScale = typeof styleObj.scale === 'number' && Number.isFinite(styleObj.scale) && Math.abs(styleObj.scale - 1) > 1e-6;
          const hasOff = (typeof styleObj.offsetX === 'number' && Math.abs(styleObj.offsetX) > 1e-6)
            || (typeof styleObj.offsetY === 'number' && Math.abs(styleObj.offsetY) > 1e-6);
          if (hasScale || hasOff) {
            const ox = Number.isFinite(styleObj.offsetX) ? styleObj.offsetX : 0;
            const oy = Number.isFinite(styleObj.offsetY) ? styleObj.offsetY : 0;
            const sc = Number.isFinite(styleObj.scale) ? styleObj.scale : 1;
            el.style.display = 'inline-block';
            el.style.transformOrigin = 'center center';
            el.style.transform = `translate(${ox.toFixed(4)}px, ${oy.toFixed(4)}px) scale(${sc.toFixed(4)})`;
          }
        }
      }
    };

    if (this.partColors && typeof this.partColors === 'object') {
      for (const [key, color] of Object.entries(this.partColors)) {
        if (typeof color !== 'string' || !color) continue;
        const cids = this._resolveCanonicalIdsForKey(key);
        applyToIds(cids, { color });
      }
    }

    if (this.partStyles && typeof this.partStyles === 'object') {
      for (const [key, st] of Object.entries(this.partStyles)) {
        if (!st || typeof st !== 'object') continue;
        const cids = this._resolveCanonicalIdsForKey(key);
        applyToIds(cids, st);
      }
    }
  }

  _clearGradientStructuralElements() {
    if (this._gradBorderEls) {
      for (const el of this._gradBorderEls) {
        if (!el?.style) continue;
        el.style.borderImage = '';
        el.style.borderImageSlice = '';
      }
      this._gradBorderEls.clear();
    }
    if (this._gradSvgEls) {
      for (const [svg, defsEl] of this._gradSvgEls.entries()) {
        if (svg?.style) svg.style.fill = '';
        if (defsEl && defsEl.parentNode === svg && typeof svg.removeChild === 'function') {
          svg.removeChild(defsEl);
        }
      }
      this._gradSvgEls.clear();
    }
  }

  _syncGradientStructuralElements(grad, cssGrad) {
    this._clearGradientStructuralElements();
    if (!grad || !this._contentElement || typeof this._contentElement.querySelectorAll !== 'function') {
      return;
    }

    // Paint KaTeX border-drawn rules (.frac-line, .overline-line, .underline-line, .hline, .rule)
    // which otherwise inherit color: transparent from background-clip: text.
    const ruleEls = this._contentElement.querySelectorAll('.frac-line, .overline-line, .underline-line, .hline, .rule');
    for (const el of ruleEls) {
      if (!el?.style) continue;
      el.style.borderImage = `${cssGrad} 1`;
      el.style.borderImageSlice = '1';
      this._gradBorderEls.add(el);
    }

    // Paint KaTeX SVG glyphs (radicals \sqrt, stretchy accents, arrows) via scoped SVG gradient <defs>
    const doc = this._contentElement.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (doc && typeof doc.createElementNS === 'function') {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const svgs = this._contentElement.querySelectorAll('svg');
      const safeOwner = String(this.id || 'math').replace(/[^a-zA-Z0-9_-]/g, '_');
      let svgIdx = 0;
      for (const svg of svgs) {
        if (!svg?.style || typeof svg.insertBefore !== 'function') continue;
        const gradId = `fm_svggrad_${safeOwner}_${svgIdx++}`;
        const defs = doc.createElementNS(SVG_NS, 'defs');
        const gEl = doc.createElementNS(SVG_NS, grad.__fmGradient === 'radial' ? 'radialGradient' : 'linearGradient');
        gEl.setAttribute('id', gradId);
        gEl.setAttribute('gradientUnits', 'objectBoundingBox');
        if (grad.__fmGradient === 'radial') {
          const cx = clamp(Number.isFinite(grad.x1) ? grad.x1 : 0.5, 0, 1);
          const cy = clamp(Number.isFinite(grad.y1) ? grad.y1 : 0.5, 0, 1);
          const fx = clamp(Number.isFinite(grad.x0) ? grad.x0 : cx, 0, 1);
          const fy = clamp(Number.isFinite(grad.y0) ? grad.y0 : cy, 0, 1);
          const r = grad.units === 'userSpaceOnUse'
            ? 0.5
            : Math.max(0.01, Number.isFinite(grad.r1) ? grad.r1 : 0.5);
          gEl.setAttribute('cx', String(cx));
          gEl.setAttribute('cy', String(cy));
          gEl.setAttribute('fx', String(fx));
          gEl.setAttribute('fy', String(fy));
          gEl.setAttribute('r', String(r));
        } else {
          const dx = (Number.isFinite(grad.x1) ? grad.x1 : 1) - (Number.isFinite(grad.x0) ? grad.x0 : 0);
          const dy = (Number.isFinite(grad.y1) ? grad.y1 : 0) - (Number.isFinite(grad.y0) ? grad.y0 : 0);
          if (grad.units === 'userSpaceOnUse') {
            const len = Math.hypot(dx, dy);
            const ux = len > 1e-12 ? dx / len : 1;
            const uy = len > 1e-12 ? dy / len : 0;
            gEl.setAttribute('x1', String(0.5 - 0.5 * ux));
            gEl.setAttribute('y1', String(0.5 - 0.5 * uy));
            gEl.setAttribute('x2', String(0.5 + 0.5 * ux));
            gEl.setAttribute('y2', String(0.5 + 0.5 * uy));
          } else {
            gEl.setAttribute('x1', String(Number.isFinite(grad.x0) ? grad.x0 : 0));
            gEl.setAttribute('y1', String(Number.isFinite(grad.y0) ? grad.y0 : 0));
            gEl.setAttribute('x2', String(Number.isFinite(grad.x1) ? grad.x1 : 1));
            gEl.setAttribute('y2', String(Number.isFinite(grad.y1) ? grad.y1 : 0));
          }
        }
        for (const s of grad.stops) {
          const stopEl = doc.createElementNS(SVG_NS, 'stop');
          stopEl.setAttribute('offset', `${Number((clamp(Number.isFinite(s.offset) ? s.offset : 0, 0, 1) * 100).toFixed(2))}%`);
          stopEl.setAttribute('stop-color', s.color);
          gEl.appendChild(stopEl);
        }
        defs.appendChild(gEl);
        svg.insertBefore(defs, svg.firstChild ?? null);
        svg.style.fill = `url(#${gradId})`;
        this._gradSvgEls.set(svg, defs);
      }
    }
  }

  _syncDynamicDomStyles() {
    if (!this._domElement || !this._contentElement) return;
    if (this._domElement.dataset) {
      this._domElement.dataset.nodeId = this.id;
    }
    const prevFontSize = this._domElement.style.fontSize;
    const nextFontSize = `${this.fontSize}px`;
    if (prevFontSize !== nextFontSize) {
      this._domElement.style.fontSize = nextFontSize;
      this.invalidateBounds();
    }
    if (isGradientDescriptor(this.color)) {
      const cssGrad = gradientDescriptorToCss(this.color);
      this._domElement.style.backgroundImage = '';
      this._domElement.style.backgroundClip = '';
      this._domElement.style.webkitBackgroundClip = '';
      this._domElement.style.webkitTextFillColor = '';
      this._domElement.style.color = 'transparent';
      this._contentElement.style.backgroundImage = cssGrad;
      this._contentElement.style.backgroundClip = 'text';
      this._contentElement.style.webkitBackgroundClip = 'text';
      this._contentElement.style.webkitTextFillColor = 'transparent';
      this._contentElement.style.color = 'transparent';
      this._syncGradientStructuralElements(this.color, cssGrad);
    } else {
      this._clearGradientStructuralElements();
      this._domElement.style.backgroundImage = '';
      this._domElement.style.backgroundClip = '';
      this._domElement.style.webkitBackgroundClip = '';
      this._domElement.style.webkitTextFillColor = '';
      this._domElement.style.color = typeof this.color === 'string' ? this.color : PALETTE.inkPure;
      this._contentElement.style.backgroundImage = '';
      this._contentElement.style.backgroundClip = '';
      this._contentElement.style.webkitBackgroundClip = '';
      this._contentElement.style.webkitTextFillColor = '';
      this._contentElement.style.color = '';
    }

    // Reset write-mode leaf styles cleanly before re-evaluating mode
    for (const leaf of this._writeLeafEls) {
      if (!leaf?.style) continue;
      leaf.style.opacity = '';
      leaf.style.clipPath = '';
      leaf.style.textShadow = '';
    }

    // Apply per-part colors & styles (seek-invariant)
    this._applyPartColorsAndStyles();

    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (this.revealMode === 'write' && this._writeLeafEls.length > 0) {
      this._contentElement.style.clipPath = '';
      const count = this._writeLeafEls.length;
      if (p < 1 - 1e-6) {
        const spanWidth = Math.max(1 / count, Math.min(0.22, 2.2 / count));
        for (let i = 0; i < count; i++) {
          const leaf = this._writeLeafEls[i];
          if (!leaf?.style) continue;
          const start = count > 1 ? (i / (count - 1)) * (1 - spanWidth) : 0;
          const localP = clamp((p - start) / Math.max(1e-6, spanWidth), 0, 1);
          const baseLeafOp = leaf.style.opacity !== '' ? parseFloat(leaf.style.opacity) : 1;
          const effectiveOp = Number.isFinite(baseLeafOp) ? baseLeafOp * localP : localP;
          leaf.style.opacity = String(normZero(effectiveOp));
          if (localP > 0.01 && localP < 0.99) {
            const rightPct = ((1 - localP) * 100).toFixed(2);
            leaf.style.clipPath = `inset(0 ${rightPct}% 0 0)`;
            if (!leaf.style.textShadow) {
              leaf.style.textShadow = '0 0 10px rgba(255, 255, 255, 0.5)';
            }
          } else {
            leaf.style.clipPath = '';
          }
        }
      }
    } else if (this.revealMode === 'tokens' && this._orderedParts.length > 0) {
      this._contentElement.style.clipPath = '';
      const count = this._orderedParts.length;
      for (let i = 0; i < count; i++) {
        const canonical = this._orderedParts[i];
        const partEl = this._partElements.get(canonical);
        if (!partEl || !partEl.style) continue;
        const threshold = (i + 1) / count;
        const prevThreshold = i / count;
        const localP = clamp((p - prevThreshold) / Math.max(1e-6, threshold - prevThreshold), 0, 1);
        partEl.style.opacity = String(localP);
      }
    } else {
      for (const el of this._partElements.values()) {
        if (el?.style && !this._styledPartEls.has(el) && el.style.opacity !== '') {
          el.style.opacity = '';
        }
      }
      if (p >= 1 - 1e-6) {
        this._contentElement.style.clipPath = '';
      } else if (p <= 1e-6) {
        this._contentElement.style.clipPath = 'inset(0 100% 0 0)';
      } else {
        const rightPct = ((1 - p) * 100).toFixed(4);
        this._contentElement.style.clipPath = `inset(0 ${rightPct}% 0 0)`;
      }
    }
  }

  getDomElement() {
    if (typeof document === 'undefined') return null;
    return this._ensureDomRendered();
  }

  _measureDomUnrotated() {
    const el = this.getDomElement();
    if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') {
      return null;
    }
    const ow = el.offsetWidth;
    const oh = el.offsetHeight;
    if (!(ow > 0 && oh > 0)) return null;

    return { width: ow, height: oh };
  }

  getLocalBounds() {
    this._ensurePrepared();
    if (typeof document !== 'undefined') {
      this._ensureDomRendered();
      const domDim = this._measureDomUnrotated();
      if (domDim) {
        this._localBounds = {
          x: normZero(-domDim.width * 0.5),
          y: normZero(-domDim.height * 0.5),
          width: normZero(domDim.width),
          height: normZero(domDim.height),
        };
        return { ...this._localBounds };
      }
    }
    const nm = this._ensureNodeMetrics();
    return { ...nm.bounds };
  }

  getAnalyticalBounds() {
    const nm = this._ensureNodeMetrics();
    return { ...nm.bounds };
  }

  _getPartLocalBounds(tokenId) {
    const key = String(tokenId);
    const target = this._partRegistry.get(key);
    if (!target) return null;

    if (typeof document !== 'undefined') {
      const el = this._ensureDomRendered();
      const partEl = this._partElements.get(key) || this._partElements.get(target.canonicalId);
      if (el && el.isConnected && partEl && el.offsetWidth > 0 && el.offsetHeight > 0 && typeof partEl.getBoundingClientRect === 'function') {
        const savedTransforms = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (cur.id === 'fm-math-layer') break;
          if (cur === document.body || cur === document.documentElement) break;
          if (cur.style && (cur === el || (cur.style.transform && cur.style.transform !== 'none'))) {
            savedTransforms.push([cur, cur.style.transform]);
            cur.style.transform = 'none';
          }
          cur = cur.parentNode;
        }
        try {
          const elRect = el.getBoundingClientRect();
          const partRect = partEl.getBoundingClientRect();
          if (elRect.width > 0 && elRect.height > 0 && partRect.width > 0 && partRect.height > 0) {
            const scaleX = elRect.width / el.offsetWidth;
            const scaleY = elRect.height / el.offsetHeight;
            const w = el.offsetWidth;
            const h = el.offsetHeight;
            return {
              x: normZero((partRect.left - elRect.left) / scaleX - w * 0.5),
              y: normZero((partRect.top - elRect.top) / scaleY - h * 0.5),
              width: normZero(partRect.width / scaleX),
              height: normZero(partRect.height / scaleY),
            };
          }
        } finally {
          for (let i = savedTransforms.length - 1; i >= 0; i--) {
            savedTransforms[i][0].style.transform = savedTransforms[i][1];
          }
        }
      }
    }

    const nm = this._ensureNodeMetrics();
    const lookupKey = `${target.type}:${target.attrVal}`;
    const b = nm.partBounds.get(lookupKey);
    if (b) return { ...b };
    return { ...nm.bounds };
  }

  getPart(tokenId, camera = null, width = LAYOUT.width, height = LAYOUT.height, t = 0) {
    if (tokenId == null) return null;
    this._ensurePrepared();
    const key = String(tokenId);
    const target = this._partRegistry.get(key);
    if (!target) return null;

    const localBounds = this._getPartLocalBounds(key);
    if (!localBounds) return null;

    const worldMat = this.getWorldMatrix();
    const corners = [
      transformPoint(worldMat, localBounds.x, localBounds.y),
      transformPoint(worldMat, localBounds.x + localBounds.width, localBounds.y),
      transformPoint(worldMat, localBounds.x + localBounds.width, localBounds.y + localBounds.height),
      transformPoint(worldMat, localBounds.x, localBounds.y + localBounds.height),
    ];
    const wMinX = Math.min(...corners.map((p) => p.x));
    const wMinY = Math.min(...corners.map((p) => p.y));
    const wMaxX = Math.max(...corners.map((p) => p.x));
    const wMaxY = Math.max(...corners.map((p) => p.y));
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
    const sMinX = Math.min(...sCorners.map((p) => p.x));
    const sMinY = Math.min(...sCorners.map((p) => p.y));
    const sMaxX = Math.max(...sCorners.map((p) => p.x));
    const sMaxY = Math.max(...sCorners.map((p) => p.y));
    const screenBounds = {
      x: sMinX,
      y: sMinY,
      width: sMaxX - sMinX,
      height: sMaxY - sMinY,
    };

    const element = this._partElements.get(key) ?? this._partElements.get(target.canonicalId) ?? null;

    return {
      partId: key,
      canonicalId: target.canonicalId,
      x: worldBounds.x,
      y: worldBounds.y,
      width: worldBounds.width,
      height: worldBounds.height,
      localBounds,
      worldBounds,
      screenBounds,
      element,
    };
  }

  getPartIds() {
    this._ensurePrepared();
    return [...this._orderedParts];
  }

  _attachStage(stage) {
    const prevId = this.id;
    super._attachStage(stage);
    if (this.id !== prevId && this._scopedHtmlIdOwner) {
      const res = scopeHtmlIdsInLatex(this.latex, this._scopedHtmlIdOwner, this.id, { onlyOwned: true });
      this.latex = res.latex;
      this._scopedHtmlIdOwner = this.id;
      this._renderedSignature = '';
      this._domSignature = '';
      this._ensurePrepared();
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new MathExpr({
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
      latex: this.latex,
      displayMode: this.displayMode,
      fontSize: this.fontSize,
      color: this.color && typeof this.color === 'object' ? deepClone(this.color) : this.color,
      revealProgress: this.revealProgress,
      revealMode: this.revealMode,
      throwOnError: this.throwOnError,
      macros: this.macros ? deepClone(this.macros) : {},
      parts: this.parts ? deepClone(this.parts) : null,
      substringsToIsolate: Array.isArray(this.substringsToIsolate) ? [...this.substringsToIsolate] : null,
      partColors: this.partColors ? deepClone(this.partColors) : {},
      partStyles: this.partStyles ? deepClone(this.partStyles) : {},
      katex: this._katex,
      _deferDom: true,
    });
    this._finalizeCopy(cloned, safeOpts);

    // Scope explicit \htmlId{<origId>} tags to fm_tok_${cloned.id}_${origId}
    // so zero duplicate DOM id attributes exist in #fm-math-layer while preserving logical lookup
    const prevOwner = this._scopedHtmlIdOwner ?? this.id;
    const scoped = scopeHtmlIdsInLatex(cloned.latex, prevOwner, cloned.id);
    if (scoped.changed) {
      cloned.latex = scoped.latex;
      cloned._scopedHtmlIdOwner = cloned.id;
    }

    // Guarantee ZERO DOM/cache aliasing with the original MathExpr
    cloned._domElement = null;
    cloned._contentElement = null;
    cloned._partElements = new Map();
    cloned._styledPartEls = new Set();
    cloned._gradBorderEls = new Set();
    cloned._gradSvgEls = new Map();
    cloned._writeLeafEls = [];
    cloned._fmClipWrappers = null;
    cloned._domSignature = '';
    cloned._renderedSignature = '';
    cloned._fontReadyAttached = false;
    cloned._localBounds = null;
    cloned._partLocalBounds = new Map();
    cloned._nodeMetrics = null;
    cloned._renderGate = null;

    cloned._ensurePrepared();
    if (typeof document === 'undefined') {
      cloned._ensureNodeMetrics();
    }
    return cloned;
  }

  draw(_ctx, _t, _stage) {
    if (typeof document !== 'undefined') {
      this._ensureDomRendered();
    } else {
      this._ensureNodeMetrics();
    }
  }
}
