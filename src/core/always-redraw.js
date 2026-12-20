/**
 * Deterministic Reactive AlwaysRedraw Container (Manim `always_redraw` parity)
 *
 * Constitutional Law 1 Determinism Safeguards:
 * - Resets `_localChildSeq = 0` and deterministically stamps rebuilt child subtrees
 *   with `${this.id}__c${i}` and `_explicitId = true` BEFORE attaching `_stage`,
 *   bypassing `stage.allocateId()` completely so chaos seeks (`0 -> 500 -> 120 -> 500`)
 *   produce bit-identical node IDs, bounds, and geometry.
 * - Eagerly builds its initial child (`ensureBuilt()`) so `RenderGate` and `VisualAuditor`
 *   `walkSetupNodes()` detect nested `MathExpr` / font-using nodes before frame 0.
 * - Optional `keyFn(t, frame, node)` memoization skips redundant rebuilds cleanly.
 */

import { Node, deepClone, transformPoint } from './node.js';

function normZero(v) {
  return v === 0 ? 0 : v;
}

function keysEqual(a, b, seen = new WeakMap()) {
  const na = normZero(a);
  const nb = normZero(b);
  if (Object.is(na, nb)) return true;
  if (na === null || nb === null || typeof na !== 'object' || typeof nb !== 'object') {
    return false;
  }
  let seenForA = seen.get(na);
  if (seenForA) {
    if (seenForA.has(nb)) return true;
  } else {
    seenForA = new WeakSet();
    seen.set(na, seenForA);
  }
  seenForA.add(nb);

  if (Array.isArray(na) || Array.isArray(nb)) {
    if (!Array.isArray(na) || !Array.isArray(nb) || na.length !== nb.length) return false;
    for (let i = 0; i < na.length; i++) {
      if (!keysEqual(na[i], nb[i], seen)) return false;
    }
    return true;
  }
  const protoA = Object.getPrototypeOf(na);
  const protoB = Object.getPrototypeOf(nb);
  if ((protoA === Object.prototype || protoA === null) && (protoB === Object.prototype || protoB === null)) {
    const ka = Object.keys(na);
    const kb = Object.keys(nb);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.hasOwn(nb, k) || !keysEqual(na[k], nb[k], seen)) return false;
    }
    return true;
  }
  return false;
}

function stampSubtreeDeterministicIds(nodes, prefix, restampAuto = false) {
  let seq = 0;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (!n._explicitId || (restampAuto && n._alwaysRedrawStamped === true)) {
      n.id = `${prefix}__c${seq++}`;
      n._explicitId = true;
      n._alwaysRedrawStamped = true;
    }
    if (n instanceof AlwaysRedraw) {
      if (Array.isArray(n.children) && n.children.length > 0) {
        stampSubtreeDeterministicIds(n.children, n.id, restampAuto);
      }
      return;
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) {
        walk(ch);
      }
    }
  };
  for (const root of nodes) {
    walk(root);
  }
}

function collectSubtreeNodes(nodes, outSet = new Set()) {
  const walk = (n) => {
    if (!n || typeof n !== 'object' || outSet.has(n)) return;
    outSet.add(n);
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch);
    }
  };
  for (const root of nodes) walk(root);
  return outSet;
}

export class AlwaysRedraw extends Node {
  constructor(builderFnOrOpts, maybeOpts = {}) {
    let builderFn = null;
    let safeOpts = {};

    if (typeof builderFnOrOpts === 'function') {
      builderFn = builderFnOrOpts;
      safeOpts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    } else if (builderFnOrOpts && typeof builderFnOrOpts === 'object') {
      safeOpts = builderFnOrOpts;
      builderFn = safeOpts.builderFn ?? safeOpts.builder ?? safeOpts.fn ?? null;
    }

    if (typeof builderFn !== 'function') {
      throw new TypeError('AlwaysRedraw requires a builder function builderFn(t, frame, node)');
    }
    if (safeOpts.keyFn !== undefined && safeOpts.keyFn !== null && typeof safeOpts.keyFn !== 'function') {
      throw new TypeError(`AlwaysRedraw keyFn must be a function or null, got ${typeof safeOpts.keyFn}`);
    }

    super({
      idPrefix: 'always_redraw',
      ...safeOpts,
      isTimeDependent: true,
    });

    this._builderFn = builderFn;
    this._keyFn = safeOpts.keyFn ?? null;
    this._eager = safeOpts.eager !== false;
    this._currentChild = null;
    this._hasBuiltOnce = false;
    this._hasKey = false;
    this._lastKey = undefined;
    this._rebuilding = false;
    this._lastTime = 0;
    this._lastFrame = 0;
    this._rebuildCount = 0;
    this._protectedChildren = null;

    if (this._eager) {
      this.ensureBuilt(0, 0);
    }
  }

  get currentChild() {
    return this._currentChild;
  }

  get rebuildCount() {
    return this._rebuildCount;
  }

  _attachStage(stage) {
    if (!stage) return;
    const prevId = this.id;
    const stageChanged = this._stage !== stage;
    if (stageChanged) {
      this._stage = stage;
      if (!this._explicitId && typeof stage.allocateId === 'function') {
        this.id = stage.allocateId(this._idPrefix);
      }
      if (Array.isArray(this._updaters) && this._updaters.length > 0 && typeof stage.allocateUpdaterOrder === 'function') {
        for (const u of this._updaters) {
          if (u.regOrder === null) {
            u.regOrder = stage.allocateUpdaterOrder();
          }
        }
      }
    }

    if (!this._hasBuiltOnce && this._eager) {
      this.ensureBuilt(this._lastTime, this._lastFrame);
      return;
    }

    // Re-stamp auto-generated child IDs if this.id changed upon stage attachment,
    // BEFORE attaching `_stage` so `stage.allocateId()` is never called for rebuilt children.
    if (this.children.length > 0) {
      if (this.id !== prevId) {
        stampSubtreeDeterministicIds(this.children, this.id, true);
      }
      for (const child of this.children) {
        child._attachStage(stage);
      }
    }
  }

  _clearCurrentChildren({ dispose = true, exclude = null } = {}) {
    if (this.children.length === 0) return;
    const isProtectedOrExcluded = (n) => Boolean(this._protectedChildren?.has(n) || exclude?.has(n));
    const disposeSubtree = (n) => {
      if (!n || isProtectedOrExcluded(n)) return;
      if (typeof n.dispose === 'function') {
        if (n instanceof AlwaysRedraw && exclude && exclude.size > 0) {
          n._clearCurrentChildren({ dispose: true, exclude });
        }
        n.dispose();
        return;
      }
      if (Array.isArray(n.children)) {
        for (const sub of n.children) {
          disposeSubtree(sub);
        }
      }
    };
    for (const ch of this.children) {
      if (!ch) continue;
      if (!exclude?.has(ch)) {
        ch.parent = null;
      }
      if (dispose) {
        disposeSubtree(ch);
      }
    }
    this.children.length = 0;
    this._currentChild = null;
  }

  /**
   * Deterministically rebuild children for `(t, frame)`.
   * Respects `keyFn` memoization unless `force === true`.
   */
  rebuild(t = this._lastTime, frame = this._lastFrame, { force = false } = {}) {
    if (this._rebuilding) return this._currentChild;
    const tEval = Number.isFinite(t) ? t : 0;
    const fEval = Number.isFinite(frame) ? Math.round(frame) : Math.round(tEval * (this._stage?.fps ?? 60));

    let hasComputedKey = false;
    let computedKey;
    if (!force && this._keyFn && this._hasBuiltOnce) {
      computedKey = this._keyFn(tEval, fEval, this);
      hasComputedKey = true;
      if (this._hasKey && keysEqual(this._lastKey, computedKey)) {
        this._lastTime = tEval;
        this._lastFrame = fEval;
        return this._currentChild;
      }
    } else if (this._keyFn) {
      computedKey = this._keyFn(tEval, fEval, this);
      hasComputedKey = true;
    }

    this._rebuilding = true;
    try {
      this._localChildSeq = 0;

      const built = this._builderFn(tEval, fEval, this);
      let nextNodes = [];
      if (built === null || built === undefined) {
        nextNodes = [];
      } else if (built instanceof Node) {
        nextNodes = [built];
      } else if (Array.isArray(built)) {
        for (let i = 0; i < built.length; i++) {
          const item = built[i];
          if (item === null || item === undefined) continue;
          if (!(item instanceof Node)) {
            throw new TypeError(`AlwaysRedraw builder array[${i}] must be a Node instance, got ${typeof item}`);
          }
          nextNodes.push(item);
        }
      } else {
        throw new TypeError(`AlwaysRedraw builder must return a Node, Array<Node>, or null, got ${typeof built}`);
      }

      // Detach old children cleanly before mounting new ones, excluding reused/cached subtrees
      const excludeSet = collectSubtreeNodes(nextNodes);
      this._clearCurrentChildren({ dispose: true, exclude: excludeSet });

      // Law 1 Determinism Safeguard: stamp deterministic IDs BEFORE stage attachment
      // Pass restampAuto=true so nested AlwaysRedraw eagerly-built children never keep unattached IDs.
      stampSubtreeDeterministicIds(nextNodes, this.id, true);

      for (const child of nextNodes) {
        if (child.parent && child.parent !== this) {
          child.parent.remove(child);
        }
        child.parent = this;
        this.children.push(child);
        if (this._stage) {
          child._attachStage(this._stage);
        }
      }

      this._lastTime = tEval;
      this._lastFrame = fEval;
      if (hasComputedKey) {
        this._lastKey = computedKey;
        this._hasKey = true;
      }
      this._currentChild = nextNodes.length === 1
        ? nextNodes[0]
        : (nextNodes.length > 0 ? nextNodes : null);
      this._hasBuiltOnce = true;
      this._rebuildCount += 1;
      return this._currentChild;
    } finally {
      this._rebuilding = false;
    }
  }

  ensureBuilt(t = this._lastTime, frame = this._lastFrame) {
    if (!this._hasBuiltOnce) {
      return this.rebuild(t, frame, { force: true });
    }
    return this._currentChild;
  }

  onTimelineEvaluate(t, timeline) {
    if (this._updatersSuspended) {
      return;
    }
    const fps = timeline?.fps ?? this._stage?.fps ?? 60;
    if (this._animUpdatersSuspended) {
      if (typeof this._suspendedAtTime === 'number' && Number.isFinite(this._suspendedAtTime)) {
        const frozenT = this._suspendedAtTime;
        this.rebuild(frozenT, Math.round(frozenT * fps));
      }
      return;
    }
    const evalT = (typeof this._animWarpedTime === 'number' && Number.isFinite(this._animWarpedTime))
      ? this._animWarpedTime
      : t;
    const frame = Math.round(evalT * fps);
    this.rebuild(evalT, frame);
  }

  _captureRedrawSnapshot() {
    const prevProtected = this._protectedChildren;
    const nextProtected = new Set(prevProtected || []);
    for (const ch of this.children) {
      if (ch) nextProtected.add(ch);
    }
    this._protectedChildren = nextProtected;
    return {
      children: [...this.children],
      currentChild: this._currentChild,
      hasBuiltOnce: this._hasBuiltOnce,
      hasKey: this._hasKey,
      lastKey: this._lastKey,
      lastTime: this._lastTime,
      lastFrame: this._lastFrame,
      rebuildCount: this._rebuildCount,
      prevProtected,
    };
  }

  _restoreRedrawSnapshot(snap) {
    if (!snap) return;
    this._protectedChildren = snap.prevProtected ?? null;
    for (const ch of this.children) {
      if (ch && !snap.children.includes(ch)) {
        ch.parent = null;
        if (typeof ch.dispose === 'function' && !this._protectedChildren?.has(ch)) {
          ch.dispose();
        }
      }
    }
    this.children.length = 0;
    for (const ch of snap.children) {
      if (!ch) continue;
      ch.parent = this;
      this.children.push(ch);
    }
    this._currentChild = snap.currentChild;
    this._hasBuiltOnce = snap.hasBuiltOnce;
    this._hasKey = snap.hasKey;
    this._lastKey = snap.lastKey;
    this._lastTime = snap.lastTime;
    this._lastFrame = snap.lastFrame;
    if (typeof snap.rebuildCount === 'number') {
      this._rebuildCount = snap.rebuildCount;
    }
  }

  _computeChildrenUnionBounds(useAnalytical = false) {
    if (!this._hasBuiltOnce && this._eager) {
      this.ensureBuilt(this._lastTime, this._lastFrame);
    }
    if (!this.children || this.children.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const child of this.children) {
      if (!child || child.visible === false) continue;
      const lb = useAnalytical && typeof child.getAnalyticalBounds === 'function'
        ? child.getAnalyticalBounds()
        : (typeof child.getLocalBounds === 'function' ? child.getLocalBounds() : null);
      if (!lb) continue;
      const lx = lb.x ?? 0;
      const ly = lb.y ?? 0;
      const lw = lb.width ?? 0;
      const lh = lb.height ?? 0;
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lw) || !Number.isFinite(lh)) {
        continue;
      }
      if (lw <= 0 && lh <= 0) continue;

      const m = child.getLocalMatrix();
      const corners = [
        transformPoint(m, lx, ly),
        transformPoint(m, lx + lw, ly),
        transformPoint(m, lx + lw, ly + lh),
        transformPoint(m, lx, ly + lh),
      ];
      for (const p of corners) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }

    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: normZero(minX),
      y: normZero(minY),
      width: normZero(Math.max(0, maxX - minX)),
      height: normZero(Math.max(0, maxY - minY)),
    };
  }

  getLocalBounds() {
    return this._computeChildrenUnionBounds(false);
  }

  getAnalyticalBounds() {
    return this._computeChildrenUnionBounds(true);
  }

  getAuditSubBounds(frame, opts) {
    if (!this._hasBuiltOnce && this._eager) {
      this.ensureBuilt(this._lastTime, this._lastFrame);
    }
    const out = [];
    for (const child of this.children) {
      if (!child || child.visible === false) continue;
      if (typeof child.getAuditSubBounds === 'function') {
        const subs = child.getAuditSubBounds(frame, opts);
        if (Array.isArray(subs)) {
          for (const sb of subs) out.push(sb);
        }
      }
    }
    return out;
  }

  draw(_ctx, t, stage) {
    if (!this._hasBuiltOnce) {
      const fps = stage?.fps ?? this._stage?.fps ?? 60;
      const tEval = Number.isFinite(t) ? t : 0;
      this.ensureBuilt(tEval, Math.round(tEval * fps));
    }
  }

  copy(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const cloned = new AlwaysRedraw(this._builderFn, {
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
      keyFn: this._keyFn,
      eager: false,
    });
    cloned._eager = this._eager;
    cloned._hasBuiltOnce = false;
    cloned._hasKey = false;
    cloned._lastKey = undefined;
    cloned._protectedChildren = null;
    cloned._currentChild = null;
    cloned._rebuildCount = 0;
    cloned._lastTime = 0;
    cloned._lastFrame = 0;
    return this._finalizeCopy(cloned, { ...safeOpts, deep: false });
  }

  dispose() {
    this._clearCurrentChildren({ dispose: true });
    this._hasBuiltOnce = false;
    this._hasKey = false;
    this._lastKey = undefined;
  }
}

export function alwaysRedraw(builderFn, opts = {}) {
  return new AlwaysRedraw(builderFn, opts);
}
