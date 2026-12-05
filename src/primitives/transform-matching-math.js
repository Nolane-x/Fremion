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

import { Node } from '../core/node.js';
import { PALETTE } from '../core/palette.js';
import { clamp, lerp } from '../core/easing.js';
import { MathExpr } from './math-expr.js';

const AUTO_GROUP_RE = /^fm_g\d+$/;
const NUMERIC_ALIAS_RE = /^\d+$/;
const PART_IDX_ALIAS_RE = /^part_\d+$/;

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
    this.keyMap = opts.keyMap && typeof opts.keyMap === 'object' ? { ...opts.keyMap } : {};

    this.fontSize = opts.fontSize ?? (rawSource instanceof MathExpr ? rawSource.fontSize : 42);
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
  }

  _buildInternalExpr(input, fallbackId, offsetX, offsetY) {
    if (input instanceof MathExpr) {
      return new MathExpr({
        id: input._explicitId ? input.id : fallbackId,
        latex: input.latex,
        fontSize: this.fontSize,
        color: this.color,
        displayMode: input.displayMode ?? this.displayMode,
        throwOnError: input.throwOnError ?? this.throwOnError,
        macros: { ...this.macros, ...(input.macros || {}) },
        parts: input.parts,
        x: offsetX,
        y: offsetY,
        katex: this._katex ?? input._katex,
        renderGate: this._renderGate,
      });
    }
    return new MathExpr({
      id: fallbackId,
      latex: String(input).normalize('NFC'),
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
    const key = [
      this._sourceExpr.latex,
      this._targetExpr.latex,
      this.matchByText ? '1' : '0',
      this.matchAutoGroupsById ? '1' : '0',
      this.transformMismatches ? '1' : '0',
      JSON.stringify(this.keyMap || {}),
    ].join('|');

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

    const matchedPairs = [];
    for (const pair of plan.matched) {
      const sp = this._sourceExpr.getPart(pair.srcId);
      const dp = this._targetExpr.getPart(pair.dstId);
      if (!sp || !dp) continue;
      const sb = offsetBounds(sp.localBounds, this._sourceExpr.x, this._sourceExpr.y);
      const db = offsetBounds(dp.localBounds, this._targetExpr.x, this._targetExpr.y);
      const srcCx = sb.x + sb.width * 0.5;
      const srcCy = sb.y + sb.height * 0.5;
      const dstCx = db.x + db.width * 0.5;
      const dstCy = db.y + db.height * 0.5;
      const curCenter = evalPathArcPoint(srcCx, srcCy, dstCx, dstCy, p, this.pathArc);
      const curW = lerp(sb.width, db.width, p);
      const curH = lerp(sb.height, db.height, p);
      include(curCenter.x - curW * 0.5, curCenter.y - curH * 0.5, curW, curH);
      matchedPairs.push({
        pair,
        sp,
        dp,
        sb,
        db,
        srcCx,
        srcCy,
        dstCx,
        dstCy,
        curCenter,
      });
    }

    const exitItems = [];
    const exitScale = lerp(1, this.fadeScale, p);
    for (const ex of plan.exit) {
      const sp = this._sourceExpr.getPart(ex.srcId);
      if (!sp) continue;
      const sb = offsetBounds(sp.localBounds, this._sourceExpr.x, this._sourceExpr.y);
      const cx = sb.x + sb.width * 0.5;
      const cy = sb.y + sb.height * 0.5;
      const w = sb.width * exitScale;
      const h = sb.height * exitScale;
      include(cx - w * 0.5, cy - h * 0.5, w, h);
      exitItems.push({ el: sp.element });
    }

    const enterItems = [];
    const enterScale = lerp(this.fadeScale, 1, p);
    for (const en of plan.enter) {
      const dp = this._targetExpr.getPart(en.dstId);
      if (!dp) continue;
      const db = offsetBounds(dp.localBounds, this._targetExpr.x, this._targetExpr.y);
      const cx = db.x + db.width * 0.5;
      const cy = db.y + db.height * 0.5;
      const w = db.width * enterScale;
      const h = db.height * enterScale;
      include(cx - w * 0.5, cy - h * 0.5, w, h);
      enterItems.push({ el: dp.element });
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
    this._sourceHost.style.opacity = String(normZero(1 - p));
    this._targetHost.style.visibility = 'visible';
    this._targetHost.style.opacity = String(normZero(p));

    for (const m of matchedPairs) {
      const srcEl = m.sp.element;
      const dstEl = m.dp.element;
      const targetSx = m.sb.width > 1e-6 ? m.db.width / m.sb.width : 1;
      const targetSy = m.sb.height > 1e-6 ? m.db.height / m.sb.height : 1;
      const invSx = m.db.width > 1e-6 ? m.sb.width / m.db.width : 1;
      const invSy = m.db.height > 1e-6 ? m.sb.height / m.db.height : 1;

      if (srcEl?.style) {
        const dx = m.curCenter.x - m.srcCx;
        const dy = m.curCenter.y - m.srcCy;
        const sx = lerp(1, targetSx, p);
        const sy = lerp(1, targetSy, p);
        srcEl.style.display = 'inline-block';
        srcEl.style.transformOrigin = 'center center';
        srcEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (dstEl?.style) {
        const dx = m.curCenter.x - m.dstCx;
        const dy = m.curCenter.y - m.dstCy;
        const sx = lerp(invSx, 1, p);
        const sy = lerp(invSy, 1, p);
        dstEl.style.display = 'inline-block';
        dstEl.style.transformOrigin = 'center center';
        dstEl.style.transform = `translate(${dx.toFixed(4)}px, ${dy.toFixed(4)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
    }

    const exitScale = lerp(1, this.fadeScale, p);
    for (const item of exitItems) {
      const srcEl = item.el;
      if (srcEl?.style) {
        srcEl.style.display = 'inline-block';
        srcEl.style.transformOrigin = 'center center';
        srcEl.style.transform = `scale(${exitScale.toFixed(4)})`;
      }
    }

    const enterScale = lerp(this.fadeScale, 1, p);
    for (const item of enterItems) {
      const dstEl = item.el;
      if (dstEl?.style) {
        dstEl.style.display = 'inline-block';
        dstEl.style.transformOrigin = 'center center';
        dstEl.style.transform = `scale(${enterScale.toFixed(4)})`;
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
      this._ensureDomRendered();
      const spans = [
        ...collectExprSpanElements(this._sourceExpr),
        ...collectExprSpanElements(this._targetExpr),
      ];
      const snap = snapshotSpanStyles(spans);
      try {
        clearSpanInlineOverrides(spans);
        if (p <= 1e-6 || p >= 1 - 1e-6) {
          return this._computeBoundsUnstyled(p);
        }
        return this._computeBoundsUnstyled(p).bounds;
      } finally {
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

  draw(_ctx, _t, _stage) {
    if (typeof document !== 'undefined') {
      this._syncDomTransform(this.progress);
    } else {
      this._sourceExpr._ensureNodeMetrics();
      this._targetExpr._ensureNodeMetrics();
    }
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
