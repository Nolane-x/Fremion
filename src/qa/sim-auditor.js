/**
 * Fremion Automated Simulation QA Auditor (`W5-M5` Track 5A)
 *
 * 100% browser-safe pure ESM (zero static `node:*`, `render/*`, `studio/*` imports).
 * Discovers simulation/trace-backed nodes across Stage or iterables and audits:
 * 1. Numeric integrity (`SimTrace.validate()`, non-finite events & metadata)
 * 2. Physical, probability, population & custom channel bounds
 * 3. Conservation laws (`AgentSim2D` market wealth, `conserveChannels`, `auditConservation()`)
 * 4. Deterministic `0 -> N -> M -> N` seek-invariance & `SimTrace.computeHash()` stability
 */

import { SimTrace } from '../sim/sim-trace.js';

const BUILTIN_SIM_TYPES = new Set([
  'PhysicsWorld2D',
  'AgentSim2D',
  'AlgoTrace',
  'NeuralNetViz',
  'SpringRibbon',
]);

const COORD_CHANNELS = new Set(['x', 'y', 'z', 'px', 'py', 'pz']);
const PROB_CHANNEL_NAMES = new Set(['accuracy', 'prob', 'probability', 'normalized', 'ratio']);
const PROB_CHANNEL_RE = /^(?:prob(?:ability)?_?\d*|p_\d+)$/i;

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function assertFiniteNumber(val, name, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${name} must be a finite number, got ${val}`);
  }
  if (exclusiveMin ? val <= min : val < min) {
    throw new RangeError(`${name} must be ${exclusiveMin ? '>' : '>='} ${min}, got ${val}`);
  }
  if (val > max) {
    throw new RangeError(`${name} must be <= ${max}, got ${val}`);
  }
  return val;
}

function validateSimOptions(rawOpts = {}) {
  if (rawOpts !== undefined && rawOpts !== null && !isPlainObject(rawOpts)) {
    throw new TypeError('SimAuditor options must be a plain object');
  }
  const o = rawOpts ?? {};

  const maxCoord = assertFiniteNumber(o.maxCoord ?? 1e5, 'maxCoord', { min: 0, exclusiveMin: true });
  const tolerance = assertFiniteNumber(o.tolerance ?? 1e-4, 'tolerance', { min: 0 });
  const conservationTolerance = assertFiniteNumber(
    o.conservationTolerance ?? 1e-4,
    'conservationTolerance',
    { min: 0 },
  );

  let channelBounds = null;
  if (o.channelBounds !== undefined && o.channelBounds !== null) {
    if (!isPlainObject(o.channelBounds)) {
      throw new TypeError('SimAuditor opts.channelBounds must be a plain object mapping channel -> [min, max]');
    }
    channelBounds = new Map();
    for (const [rawKey, rawRange] of Object.entries(o.channelBounds)) {
      if (!Array.isArray(rawRange) || rawRange.length !== 2) {
        throw new RangeError(`SimAuditor channelBounds["${rawKey}"] must be [min, max]`);
      }
      const [lo, hi] = rawRange;
      if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
        throw new RangeError(`SimAuditor channelBounds["${rawKey}"] must be finite [min, max] with min <= max`);
      }
      channelBounds.set(nfc(rawKey).trim(), [lo, hi]);
    }
  }

  let conserveChannels = [];
  if (o.conserveChannels !== undefined && o.conserveChannels !== null) {
    if (!Array.isArray(o.conserveChannels)) {
      throw new TypeError('SimAuditor opts.conserveChannels must be an array of channel names');
    }
    conserveChannels = o.conserveChannels.map((c, idx) => {
      if (typeof c !== 'string' || !c.trim()) {
        throw new TypeError(`SimAuditor opts.conserveChannels[${idx}] must be a non-empty string`);
      }
      return nfc(c).trim();
    });
  }

  return {
    maxCoord,
    tolerance,
    conservationTolerance,
    channelBounds,
    conserveChannels,
    requireSimNodes: Boolean(o.requireSimNodes ?? false),
    verifyRebake: Boolean(o.verifyRebake ?? false),
    autoBake: o.autoBake !== false,
  };
}

function isSimTraceCompatible(trace) {
  if (!trace || typeof trace !== 'object') return false;
  if (trace instanceof SimTrace) return true;
  return (
    Number.isInteger(trace.frameCount)
    && trace.frameCount >= 1
    && Number.isInteger(trace.entityCount)
    && trace.entityCount >= 0
    && Number.isInteger(trace.stride)
    && trace.stride >= 1
    && Array.isArray(trace.channels)
    && trace.data instanceof Float32Array
    && typeof trace.validate === 'function'
    && typeof trace.sampleAtFrame === 'function'
    && typeof trace.computeHash === 'function'
  );
}

function getNodeType(node) {
  return node?.type || node?.constructor?.name || 'Node';
}

function isSimCandidateNode(node) {
  if (!node || typeof node !== 'object') return false;
  const t = getNodeType(node);
  if (BUILTIN_SIM_TYPES.has(t)) return true;
  if (typeof node.getTrace === 'function') return true;
  if (node.trace !== undefined && node.trace !== null) return true;
  return false;
}

function discoverSimNodes(stageOrNodes) {
  if (stageOrNodes === null || stageOrNodes === undefined || typeof stageOrNodes !== 'object') {
    throw new TypeError('auditSimulations requires a Stage instance, Node, or iterable of Nodes');
  }

  const discovered = [];
  const visited = new WeakSet();

  const walk = (node) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);

    if (isSimCandidateNode(node)) {
      discovered.push(node);
    }

    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) {
        walk(pNode);
      }
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        walk(ch);
      }
    }
  };

  if (stageOrNodes.root && typeof stageOrNodes.root === 'object') {
    walk(stageOrNodes.root);
    if (stageOrNodes.hud && typeof stageOrNodes.hud === 'object') {
      walk(stageOrNodes.hud);
    }
    return discovered;
  }

  if (Array.isArray(stageOrNodes) || typeof stageOrNodes[Symbol.iterator] === 'function') {
    for (const item of stageOrNodes) {
      if (item && typeof item === 'object') {
        walk(item);
      } else if (item !== null && item !== undefined) {
        throw new TypeError('auditSimulations iterable must contain Node objects');
      }
    }
    return discovered;
  }

  if (isSimCandidateNode(stageOrNodes) || Array.isArray(stageOrNodes.children)) {
    walk(stageOrNodes);
    return discovered;
  }

  throw new TypeError('auditSimulations requires a valid Stage instance, Node, or iterable of Nodes');
}

function resolveNodeTrace(node, autoBake) {
  let trace = typeof node.getTrace === 'function' ? node.getTrace() : node.trace;
  if (!trace && autoBake) {
    if (typeof node._ensureTrace === 'function') {
      trace = node._ensureTrace();
    } else if (typeof node._ensureBaked === 'function') {
      trace = node._ensureBaked();
    } else if (typeof node.bake === 'function') {
      trace = node.bake();
    }
  }
  return trace ?? null;
}

function getChannelDescriptorBounds(node, trace, chName, chIdx) {
  const ranges = [];
  const metaRange = trace.channelRanges?.[chName] ?? node.channelRanges?.[chName] ?? null;
  if (Array.isArray(metaRange) && metaRange.length === 2 && Number.isFinite(metaRange[0]) && Number.isFinite(metaRange[1])) {
    ranges.push({ min: metaRange[0], max: metaRange[1], source: 'channelRanges' });
  }
  const desc = Array.isArray(trace.channelDescriptors) ? trace.channelDescriptors[chIdx] : null;
  if (desc && Array.isArray(desc.range) && desc.range.length === 2 && Number.isFinite(desc.range[0]) && Number.isFinite(desc.range[1])) {
    ranges.push({ min: desc.range[0], max: desc.range[1], source: 'descriptor' });
  }
  return ranges;
}

function auditSingleSimNode(node, opts) {
  const violations = [];
  const nodeId = nfc(node.id ?? 'unnamed_sim');
  const nodeType = getNodeType(node);

  const trace = resolveNodeTrace(node, opts.autoBake);
  if (!isSimTraceCompatible(trace)) {
    violations.push({
      rule: 'sim-missing-trace',
      severity: 'error',
      nodeId,
      nodeType,
      message: nfc(`Simulation node "${nodeId}" (${nodeType}) has no valid SimTrace`),
      details: { nodeId, nodeType },
    });
    return {
      violations,
      summary: { id: nodeId, type: nodeType, frameCount: 0, entityCount: 0, eventCount: 0, hash: null },
    };
  }

  // 1. Numeric Integrity (`trace.validate()`)
  const valRes = trace.validate();
  if (!valRes || !valRes.valid || valRes.nonFiniteCount > 0) {
    violations.push({
      rule: 'sim-non-finite-trace',
      severity: 'error',
      nodeId,
      nodeType,
      message: nfc(
        `Simulation "${nodeId}" contains ${valRes?.nonFiniteCount ?? 'unknown'} non-finite trace value(s)`,
      ),
      details: {
        nonFiniteCount: valRes?.nonFiniteCount ?? null,
        firstNonFinite: valRes?.firstNonFinite ?? null,
      },
    });
  }

  // Validate trace events for non-finite numeric fields
  if (Array.isArray(trace.events)) {
    const numFields = ['frame', 'time', 'x', 'y', 'vx', 'vy', 'magnitude', 'impulse', 'speed', 'intensity', 'value', 'pitch', 'pitchValue', 'volume', 'pan', 'duration', 'reverb'];
    for (let i = 0; i < trace.events.length; i++) {
      const ev = trace.events[i];
      if (!ev || typeof ev !== 'object') continue;
      for (const f of numFields) {
        if (ev[f] !== undefined && ev[f] !== null && (typeof ev[f] !== 'number' || !Number.isFinite(ev[f]))) {
          violations.push({
            rule: 'sim-non-finite-event',
            severity: 'error',
            nodeId,
            nodeType,
            message: nfc(`Simulation "${nodeId}" event[${i}].${f} is non-finite (${String(ev[f])})`),
            details: { eventIndex: i, field: f, value: String(ev[f]) },
          });
          break;
        }
      }
    }
  }

  // Validate physics body / collider metadata when present
  if (nodeType === 'PhysicsWorld2D') {
    const bodies = Array.isArray(node._bodies) ? node._bodies : (Array.isArray(node.bodies) ? node.bodies : []);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b) continue;
      if (b.mass !== undefined && (typeof b.mass !== 'number' || !Number.isFinite(b.mass) || b.mass < 0)) {
        violations.push({
          rule: 'sim-invalid-metadata',
          severity: 'error',
          nodeId,
          nodeType,
          message: nfc(`PhysicsWorld2D "${nodeId}" body[${i}] has invalid mass ${String(b.mass)}`),
          details: { bodyId: b.id ?? i, field: 'mass', value: b.mass },
        });
      }
      if (b.shape === 'circle' || (b.shape !== 'box' && b.radius !== undefined)) {
        if (b.radius !== undefined && (typeof b.radius !== 'number' || !Number.isFinite(b.radius) || b.radius <= 0)) {
          violations.push({
            rule: 'sim-invalid-metadata',
            severity: 'error',
            nodeId,
            nodeType,
            message: nfc(`PhysicsWorld2D "${nodeId}" body[${i}] has invalid radius ${String(b.radius)}`),
            details: { bodyId: b.id ?? i, field: 'radius', value: b.radius },
          });
        }
      }
      if (b.shape === 'box') {
        if (b.width !== undefined && (typeof b.width !== 'number' || !Number.isFinite(b.width) || b.width <= 0)) {
          violations.push({
            rule: 'sim-invalid-metadata',
            severity: 'error',
            nodeId,
            nodeType,
            message: nfc(`PhysicsWorld2D "${nodeId}" body[${i}] has invalid width ${String(b.width)}`),
            details: { bodyId: b.id ?? i, field: 'width', value: b.width },
          });
        }
        if (b.height !== undefined && (typeof b.height !== 'number' || !Number.isFinite(b.height) || b.height <= 0)) {
          violations.push({
            rule: 'sim-invalid-metadata',
            severity: 'error',
            nodeId,
            nodeType,
            message: nfc(`PhysicsWorld2D "${nodeId}" body[${i}] has invalid height ${String(b.height)}`),
            details: { bodyId: b.id ?? i, field: 'height', value: b.height },
          });
        }
      }
    }
  }

  // 2. Physical, Probability & Channel Bounds across all frames
  const { frameCount, entityCount, stride, channels, data } = trace;
  const frameStride = entityCount * stride;

  // Precompute bounds rules per channel index
  const channelRules = new Array(stride);
  for (let c = 0; c < stride; c++) {
    const chName = nfc(channels[c] ?? `ch${c}`);
    const chLower = chName.toLowerCase();
    const rules = [];

    if (COORD_CHANNELS.has(chLower)) {
      rules.push({ kind: 'coord', min: -opts.maxCoord, max: opts.maxCoord, tol: 0 });
    }

    if (opts.channelBounds && opts.channelBounds.has(chName)) {
      const [lo, hi] = opts.channelBounds.get(chName);
      rules.push({ kind: 'bound', min: lo, max: hi, tol: opts.tolerance });
    } else {
      const descRanges = getChannelDescriptorBounds(node, trace, chName, c);
      for (const r of descRanges) {
        rules.push({ kind: 'bound', min: r.min, max: r.max, tol: opts.tolerance });
      }
      if (descRanges.length === 0) {
        if (PROB_CHANNEL_NAMES.has(chLower) || (nodeType !== 'NeuralNetViz' && PROB_CHANNEL_RE.test(chName))) {
          rules.push({ kind: 'bound', min: 0, max: 1, tol: opts.tolerance });
        } else if (nodeType === 'NeuralNetViz' && chLower === 'loss') {
          rules.push({ kind: 'bound', min: 0, max: Infinity, tol: opts.tolerance });
        } else if (nodeType === 'AlgoTrace') {
          if (node.category === 'graph' && chName === 'state') {
            rules.push({ kind: 'bound', min: 0, max: 4, tol: 0 });
          } else if (node.category === 'graph' && (chName === 'gCost' || chName === 'fCost')) {
            rules.push({ kind: 'algo-cost' });
          } else if (node.category === 'data-structure' && chName === 'present') {
            rules.push({ kind: 'binary' });
          } else if (node.category === 'sort' && chName === 'height') {
            rules.push({ kind: 'bound', min: 0, max: Infinity, tol: opts.tolerance });
          }
        }
      }
    }

    channelRules[c] = { chName, rules };
  }

  const coordErrorChannels = new Set();
  const boundErrorChannels = new Set();

  if (entityCount > 0 && stride > 0) {
    for (let f = 0; f < frameCount; f++) {
      const fBase = f * frameStride;
      for (let e = 0; e < entityCount; e++) {
        const eBase = fBase + e * stride;
        for (let c = 0; c < stride; c++) {
          const { chName, rules } = channelRules[c];
          if (rules.length === 0) continue;
          const v = data[eBase + c];
          if (!Number.isFinite(v)) continue; // Already flagged by sim-non-finite-trace

          for (const rule of rules) {
            if (rule.kind === 'coord') {
              if (!coordErrorChannels.has(chName) && (v < rule.min || v > rule.max)) {
                coordErrorChannels.add(chName);
                violations.push({
                  rule: 'sim-coord-out-of-bounds',
                  severity: 'error',
                  nodeId,
                  nodeType,
                  message: nfc(
                    `Simulation "${nodeId}" coordinate "${chName}"=${v} exceeds +/-${opts.maxCoord} at frame ${f}, entity ${e}`,
                  ),
                  details: { frame: f, entity: e, channel: chName, value: v, maxCoord: opts.maxCoord },
                });
              }
            } else if (rule.kind === 'bound') {
              if (!boundErrorChannels.has(chName) && (v < rule.min - rule.tol || v > rule.max + rule.tol)) {
                boundErrorChannels.add(chName);
                violations.push({
                  rule: 'sim-channel-out-of-bounds',
                  severity: 'error',
                  nodeId,
                  nodeType,
                  message: nfc(
                    `Simulation "${nodeId}" channel "${chName}"=${v} out of range [${rule.min}, ${rule.max}] at frame ${f}, entity ${e}`,
                  ),
                  details: {
                    frame: f,
                    entity: e,
                    channel: chName,
                    value: v,
                    range: [rule.min, rule.max],
                    tolerance: rule.tol,
                  },
                });
              }
            } else if (rule.kind === 'algo-cost') {
              if (!boundErrorChannels.has(chName) && v < 0 && Math.abs(v + 1) > 1e-4) {
                boundErrorChannels.add(chName);
                violations.push({
                  rule: 'sim-channel-out-of-bounds',
                  severity: 'error',
                  nodeId,
                  nodeType,
                  message: nfc(
                    `AlgoTrace "${nodeId}" channel "${chName}"=${v} invalid (expected -1 sentinel or >= 0) at frame ${f}, entity ${e}`,
                  ),
                  details: { frame: f, entity: e, channel: chName, value: v },
                });
              }
            } else if (rule.kind === 'binary') {
              if (!boundErrorChannels.has(chName) && Math.abs(v) > 1e-4 && Math.abs(v - 1) > 1e-4) {
                boundErrorChannels.add(chName);
                violations.push({
                  rule: 'sim-channel-out-of-bounds',
                  severity: 'error',
                  nodeId,
                  nodeType,
                  message: nfc(
                    `AlgoTrace "${nodeId}" binary channel "${chName}"=${v} not in {0, 1} at frame ${f}, entity ${e}`,
                  ),
                  details: { frame: f, entity: e, channel: chName, value: v },
                });
              }
            }
          }
        }
      }
    }
  }

  // AgentSim2D population ratio sum check (SIR / Evolution)
  if (
    nodeType === 'AgentSim2D'
    && (node.mode === 'sir' || node.mode === 'epidemic' || node.mode === 'evolution')
    && typeof node.getStateCountsAtFrame === 'function'
  ) {
    let popErr = false;
    for (let f = 0; f < frameCount && !popErr; f++) {
      const sc = node.getStateCountsAtFrame(f);
      if (sc && Array.isArray(sc.ratios) && sc.ratios.length > 0) {
        let sum = 0;
        for (const r of sc.ratios) {
          if (!Number.isFinite(r) || r < -opts.tolerance || r > 1 + opts.tolerance) {
            popErr = true;
            violations.push({
              rule: 'sim-channel-out-of-bounds',
              severity: 'error',
              nodeId,
              nodeType,
              message: nfc(`AgentSim2D "${nodeId}" population ratio ${r} out of [0, 1] at frame ${f}`),
              details: { frame: f, ratios: sc.ratios },
            });
            break;
          }
          sum += r;
        }
        if (!popErr && Math.abs(sum - 1) > Math.max(1e-3, opts.tolerance * 10)) {
          popErr = true;
          violations.push({
            rule: 'sim-conservation-violation',
            severity: 'error',
            nodeId,
            nodeType,
            message: nfc(`AgentSim2D "${nodeId}" population ratios sum to ${sum} (expected 1.0) at frame ${f}`),
            details: { frame: f, sum, expected: 1.0 },
          });
        }
      }
    }
  }

  // 3. Conservation Laws
  const conservedChannelList = new Set(opts.conserveChannels);
  if (nodeType === 'AgentSim2D' && node.mode === 'market') {
    conservedChannelList.add('value');
  }

  for (const chName of conservedChannelList) {
    const chIdx = channels.indexOf(chName);
    if (chIdx === -1 || entityCount <= 0) continue;

    let initialSum = 0;
    for (let e = 0; e < entityCount; e++) {
      const v = data[e * stride + chIdx];
      if (Number.isFinite(v)) initialSum += v;
    }
    const tol = Math.max(1e-3, Math.abs(initialSum) * opts.conservationTolerance);

    for (let f = 1; f < frameCount; f++) {
      let frameSum = 0;
      const fBase = f * frameStride;
      for (let e = 0; e < entityCount; e++) {
        const v = data[fBase + e * stride + chIdx];
        if (Number.isFinite(v)) frameSum += v;
      }
      const delta = Math.abs(frameSum - initialSum);
      if (delta > tol) {
        violations.push({
          rule: 'sim-conservation-violation',
          severity: 'error',
          nodeId,
          nodeType,
          message: nfc(
            `Simulation "${nodeId}" channel "${chName}" violates conservation at frame ${f}: sum=${frameSum.toFixed(4)} vs initial=${initialSum.toFixed(4)} (delta=${delta.toFixed(4)} > tol=${tol.toFixed(4)})`,
          ),
          details: {
            channel: chName,
            frame: f,
            initialSum,
            frameSum,
            delta,
            tolerance: tol,
          },
        });
        break;
      }
    }
  }

  if (typeof node.auditConservation === 'function') {
    const hookRes = node.auditConservation({ tolerance: opts.conservationTolerance });
    const hookOk = hookRes === true || (hookRes && typeof hookRes === 'object' && hookRes.valid !== false && hookRes.passed !== false);
    if (!hookOk) {
      violations.push({
        rule: 'sim-conservation-violation',
        severity: 'error',
        nodeId,
        nodeType,
        message: nfc(`Simulation "${nodeId}" failed custom auditConservation() invariant`),
        details: { result: hookRes ?? false },
      });
    }
  }

  // 4. Deterministic Seek-Invariance (0 -> N -> M -> N) & computeHash()
  const hashBefore = trace.computeHash();
  const nFrame = Math.floor(frameCount * 0.25);
  const mFrame = Math.min(frameCount - 1, Math.floor(frameCount * 0.85));

  const s0 = trace.sampleAtFrame(0);
  const sN1 = trace.sampleAtFrame(nFrame);
  const sM = trace.sampleAtFrame(mFrame);
  const sN2 = trace.sampleAtFrame(nFrame);
  void s0;
  void sM;

  let seekMismatch = false;
  let mismatchInfo = null;
  if (!sN1?.values || !sN2?.values || typeof sN1.values.length !== 'number' || typeof sN2.values.length !== 'number') {
    seekMismatch = true;
    mismatchInfo = { reason: 'missing-readout-values' };
  } else if (sN1.values.length !== sN2.values.length) {
    seekMismatch = true;
    mismatchInfo = { reason: 'length-mismatch', lenA: sN1.values.length, lenB: sN2.values.length };
  } else {
    for (let i = 0; i < sN1.values.length; i++) {
      if (!Object.is(sN1.values[i], sN2.values[i])) {
        seekMismatch = true;
        mismatchInfo = {
          reason: 'value-mismatch',
          frameN: nFrame,
          frameM: mFrame,
          flatIndex: i,
          first: sN1.values[i],
          second: sN2.values[i],
        };
        break;
      }
    }
  }

  const hashAfter = trace.computeHash();
  if (hashAfter !== hashBefore) {
    seekMismatch = true;
    mismatchInfo = mismatchInfo ?? {
      reason: 'hash-mismatch',
      hashBefore,
      hashAfter,
    };
  }

  if (seekMismatch) {
    violations.push({
      rule: 'sim-seek-non-deterministic',
      severity: 'error',
      nodeId,
      nodeType,
      message: nfc(`Simulation "${nodeId}" failed deterministic 0 -> ${nFrame} -> ${mFrame} -> ${nFrame} seek-invariance`),
      details: {
        frameN: nFrame,
        frameM: mFrame,
        hashBefore,
        hashAfter,
        ...mismatchInfo,
      },
    });
  }

  if (opts.verifyRebake && typeof node.bake === 'function') {
    const rebaked = node.bake();
    const rebakeTrace = isSimTraceCompatible(rebaked) ? rebaked : resolveNodeTrace(node, false);
    const rebakeHash = isSimTraceCompatible(rebakeTrace) ? rebakeTrace.computeHash() : null;
    if (rebakeHash !== hashBefore) {
      violations.push({
        rule: 'sim-rebake-non-deterministic',
        severity: 'error',
        nodeId,
        nodeType,
        message: nfc(`Simulation "${nodeId}" re-bake hash ${rebakeHash} differs from initial hash ${hashBefore}`),
        details: { hashBefore, rebakeHash },
      });
    }
  }

  return {
    violations,
    summary: {
      id: nodeId,
      type: nodeType,
      frameCount,
      entityCount,
      eventCount: Array.isArray(trace.events) ? trace.events.length : 0,
      hash: hashBefore,
    },
  };
}

/**
 * Audit all simulation/trace-backed nodes across a Stage or Node iterable.
 */
export function auditSimulations(stageOrNodes, opts = {}) {
  const validOpts = validateSimOptions(opts);
  const simNodes = discoverSimNodes(stageOrNodes);

  const violations = [];
  const nodeSummaries = [];
  let totalFramesChecked = 0;
  let totalEntitiesChecked = 0;
  let totalEventsChecked = 0;

  if (simNodes.length === 0 && validOpts.requireSimNodes) {
    violations.push({
      rule: 'sim-no-nodes',
      severity: 'error',
      message: nfc('No simulation or SimTrace-backed nodes found to audit'),
      details: { simNodeCount: 0 },
    });
  }

  for (const node of simNodes) {
    const { violations: nodeViolations, summary } = auditSingleSimNode(node, validOpts);
    violations.push(...nodeViolations);
    nodeSummaries.push(summary);
    totalFramesChecked += summary.frameCount;
    totalEntitiesChecked += summary.entityCount;
    totalEventsChecked += summary.eventCount;
  }

  const errors = violations.filter((v) => v.severity === 'error');
  const warnings = violations.filter((v) => v.severity === 'warning');

  return {
    auditor: 'sim',
    passed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      simNodeCount: simNodes.length,
      totalFramesChecked,
      totalEntitiesChecked,
      totalEventsChecked,
      nodeSummaries,
    },
  };
}

export class SimAuditor {
  constructor(defaultOpts = {}) {
    this.defaultOpts = validateSimOptions(defaultOpts);
  }

  audit(stageOrNodes, opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('SimAuditor.audit opts must be a plain object');
    }
    return auditSimulations(stageOrNodes, { ...this.defaultOpts, ...(opts ?? {}) });
  }
}

export default {
  SimAuditor,
  auditSimulations,
};
