/**
 * Bundled KaTeX Dual-Layer MathExpr Primitive
 * - Strictly uses local `assets/katex/katex.mjs` (zero CDN, trust: true, strict: false)
 * - Mandatory `.normalize('NFC')` before KaTeX parsing & instrumentation
 * - Supports `\htmlId`, `\htmlData`, Manim-style `{{ ... }}` brace groups, and `opts.parts`
 * - Center-origin `_domElement` (`fm-math-node`) compatible with `Stage._syncMathLayer`
 * - Inner `_contentElement` owns `revealProgress` clipPath so `Stage` never clobbers it
 * - Exact DOM `getPart(tokenId)` in browser + deterministic `__renderToHTMLTree` fallback in Node
 * - `RenderGate` font readiness integration
 */

import katexEsm from '../../assets/katex/katex.mjs';
import { Node, mulMatrix, transformPoint } from '../core/node.js';
import { PALETTE, TYPOGRAPHY, LAYOUT } from '../core/palette.js';
import { clamp } from '../core/easing.js';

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
        }
      } else {
        escaped[i] = 1;
        i++;
        if (i < n) {
          depth[i] = braceDepth;
          escaped[i] = 1;
          i++;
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

function findSafeMatch(latex, sub) {
  if (!sub || /^\s*[\^_]/.test(sub)) return null;
  const ctx = analyzeLatexContext(latex);
  const n = latex.length;
  let pos = 0;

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
      const needsOuterBraces = isUnbracedCmdArgPosition(latex, prevK, ctx);
      return { idx, needsOuterBraces };
    }

    pos = idx + 1;
  }
  return null;
}

/**
 * Normalize LaTeX to NFC and instrument `{{ ... }}` brace groups, `\htmlId`, `\htmlData`,
 * and `opts.parts` into unified queryable token selectors.
 */
export function instrumentLatex(rawLatex, nodeId = 'math', opts = {}) {
  const nfc = String(rawLatex ?? '').normalize('NFC');
  const registry = new Map(); // alias -> { type: 'id' | 'part', attrVal: string, canonicalId: string }
  const orderedParts = [];
  const seenCanonical = new Set();
  const groupState = { nextIdx: 0 };

  const addCanonical = (canonicalId, target) => {
    if (!seenCanonical.has(canonicalId)) {
      seenCanonical.add(canonicalId);
      orderedParts.push(canonicalId);
    }
    registerAlias(registry, canonicalId, target);
  };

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
  const escapedNodeId = String(nodeId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nodePrefixRe = new RegExp(`^fm_tok_${escapedNodeId}_(.+)$`);
  const anyTokPrefixRe = /^fm_tok_[^_]+_(.+)$/;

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
              const mNode = idVal.match(nodePrefixRe);
              const mAny = idVal.match(anyTokPrefixRe);
              if (mNode) registerAlias(registry, mNode[1], target);
              else if (mAny) registerAlias(registry, mAny[1], target);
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

  return { nfc, prepared, registry, orderedParts };
}

function measureVirtualKatexTree(katexLib, preparedLatex, opts) {
  const { displayMode, fontSize, throwOnError, macros } = opts;
  let tree;
  try {
    tree = katexLib.__renderToHTMLTree(preparedLatex, {
      displayMode,
      trust: true,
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
    this.color = opts.color ?? PALETTE.inkPure;
    this.revealProgress = opts.revealProgress ?? 1;
    this.revealMode = opts.revealMode ?? 'wipe'; // 'wipe' | 'tokens'
    this.throwOnError = opts.throwOnError ?? true;
    this.macros = opts.macros ? { ...opts.macros } : {};
    this.parts = opts.parts ? { ...opts.parts } : null;

    this._katex = opts.katex ?? globalThis.katex ?? katexEsm;
    this._renderGate = opts.renderGate ?? null;
    this._domElement = null;
    this._contentElement = null;
    this._partElements = new Map();
    this._partRegistry = new Map();
    this._orderedParts = [];
    this._preparedLatex = '';
    this._partLocalBounds = new Map();
    this._localBounds = null;
    this._nodeMetrics = null;
    this._renderedSignature = '';
    this._domSignature = '';
    this._fontReadyAttached = false;

    this._ensurePrepared();
    if (typeof document !== 'undefined') {
      this._ensureDomRendered();
    } else {
      this._ensureNodeMetrics();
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
    return [
      norm,
      this.displayMode ? '1' : '0',
      this.throwOnError ? '1' : '0',
      JSON.stringify(this.macros || {}),
      JSON.stringify(this.parts || null),
      this.id,
    ].join('|');
  }

  _ensurePrepared() {
    const sig = this._getContentSignature();
    if (this._renderedSignature === sig) return sig;

    const info = instrumentLatex(this.latex, this.id, { parts: this.parts });
    this._preparedLatex = info.prepared;
    this._partRegistry = info.registry;
    this._orderedParts = info.orderedParts;
    this._renderedSignature = sig;
    this.invalidateBounds();
    return sig;
  }

  _ensureNodeMetrics() {
    const sig = this._ensurePrepared();
    const mSig = `${sig}|fs=${this.fontSize}`;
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

    const sig = this._ensurePrepared();
    if (this._domSignature !== sig) {
      this._katex.render(this._preparedLatex, this._contentElement, {
        displayMode: this.displayMode,
        trust: true,
        strict: false,
        throwOnError: this.throwOnError,
        macros: this.macros,
      });
      this._domSignature = sig;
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
    this._domElement.style.color = this.color;

    const p = clamp(Number(this.revealProgress ?? 1), 0, 1);
    if (this.revealMode === 'tokens' && this._orderedParts.length > 0) {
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
        if (el?.style && el.style.opacity !== '') el.style.opacity = '';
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
        const prevTransform = el.style.transform;
        try {
          el.style.transform = 'none';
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
          el.style.transform = prevTransform;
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

  draw(_ctx, _t, _stage) {
    if (typeof document !== 'undefined') {
      this._ensureDomRendered();
    } else {
      this._ensureNodeMetrics();
    }
  }
}
