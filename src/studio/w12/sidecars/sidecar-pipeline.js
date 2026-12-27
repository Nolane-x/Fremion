/**
 * Fremion Studio — Unified Browser-Safe Sidecar Evaluation Pipeline (`W13-M1`, `ADR-067`)
 *
 * Canonical deterministic evaluation order shared across:
 * - Headless Chrome/FFmpeg renderer (`src/render/headless-renderer.js`)
 * - Offline audio mixers (`mixSceneAudioToWav`, `src/studio/server.js` `mixSceneSegmentPcm`)
 * - VisualAuditor (`src/qa/visual-auditor.js`)
 * - CLI audit (`bin/fremion.js`)
 * - Browser Studio UI (`src/studio/ui/studio.js`) (partial migration in `W13-M8`: `renderCurrentFrame()` for `graph`/`compositor` [3 sites] & `applyTimelineMetaUpdate()` [1 site]; `_loadActiveSceneImpl()` & Undo/Redo retain direct `applyContentSidecar()` [10 call sites] & `applyLayoutToStage()` [44 call sites])
 *
 * Order:
 *   timings -> content -> designSystem -> layout -> workspace -> motion -> graph -> camera -> compositor
 *   (when `camera` samples historical frames for `follow` tracking, `afterRestore` re-applies
 *   `motion` followed by optional `graph` so dynamic rigs and graphs stay exact at `frame`).
 *
 * 100% browser-safe pure JS ESM (ZERO `node:*`, zero unseeded RNG, zero wall-clock timers).
 */

import {
  applyContentSidecar,
  validateContentSidecar,
} from '../../content-sidecar.js';
import {
  applyWorkspaceSidecar,
  validateWorkspaceSidecar,
} from './layout-guides-eval.js';
import {
  applyDesignSystemSidecar,
  validateDesignSystemDoc,
} from './design-tokens-eval.js';
import {
  applyMotionSidecar,
  validateMotionSidecar,
} from './motion-sidecar.js';
import {
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  validateCameraSidecar,
} from './camera-sidecar.js';

export const SIDECAR_EVAL_ORDER = Object.freeze([
  'timings',
  'content',
  'designSystem',
  'layout',
  'workspace',
  'motion',
  'graph',
  'camera',
  'compositor',
]);

export const SIDECAR_CAMERA3D_UPDATER_ID = '__fm_sidecar_camera3d';

const ALLOWED_CAMERA3D_SIDECAR_KEYS = new Set(['phi', 'theta', 'gamma', 'zoom', 'distance']);
const ALLOWED_NODE_TRANSFORM_KEYS = new Set(['x', 'y', 'scaleX', 'scaleY', 'rotation']);
const ALLOWED_WAYPOINT_KEYS = new Set(['x', 'y', 'zoom', 'rotation']);
const FORBIDDEN_SIDECAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function nfcStr(val) {
  return val === undefined || val === null ? '' : String(val).normalize('NFC');
}

function isPlainSidecarObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Collect stage nodes (including `MultiPlaneMedia._planeNodes`) keyed by NFC `id`
 * and `meta.fremion.nodeId`.
 */
export function collectSidecarStageNodesById(stage) {
  const byId = new Map();
  if (!stage) return byId;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const id1 = nfcStr(node.id).trim();
    const id2 = nfcStr(node.meta?.fremion?.nodeId).trim();
    if (id1 && !byId.has(id1)) byId.set(id1, node);
    if (id2 && !byId.has(id2)) byId.set(id2, node);
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return byId;
}

function assertNoForbiddenOwnKeys(obj, label) {
  for (const rawKey of Object.getOwnPropertyNames(obj)) {
    const normKey = nfcStr(rawKey).trim();
    if (FORBIDDEN_SIDECAR_KEYS.has(rawKey) || FORBIDDEN_SIDECAR_KEYS.has(normKey)) {
      throw new RangeError(`Forbidden ${label} "${rawKey}"`);
    }
    if (!Object.prototype.propertyIsEnumerable.call(obj, rawKey)) {
      throw new RangeError(`Non-enumerable ${label} "${rawKey}" is not allowed`);
    }
  }
}

function assertSafeLayoutOwnKeys(rawLayout) {
  if (!isPlainSidecarObject(rawLayout)) return;
  assertNoForbiddenOwnKeys(rawLayout, 'layout sidecar key');
  if (isPlainSidecarObject(rawLayout.nodes)) {
    assertNoForbiddenOwnKeys(rawLayout.nodes, 'sidecar node id');
    for (const [rawNodeId, patch] of Object.entries(rawLayout.nodes)) {
      if (!isPlainSidecarObject(patch)) continue;
      assertNoForbiddenOwnKeys(patch, `sidecar transform field on "${nfcStr(rawNodeId).trim()}"`);
      if (isPlainSidecarObject(patch.camera3d)) {
        assertNoForbiddenOwnKeys(patch.camera3d, `camera3d sidecar field on "${nfcStr(rawNodeId).trim()}"`);
      }
    }
  }
  if (isPlainSidecarObject(rawLayout.waypoints)) {
    assertNoForbiddenOwnKeys(rawLayout.waypoints, 'sidecar waypoint id');
    for (const [rawWpId, patch] of Object.entries(rawLayout.waypoints)) {
      if (!isPlainSidecarObject(patch)) continue;
      assertNoForbiddenOwnKeys(patch, `sidecar waypoint field on "${nfcStr(rawWpId).trim()}"`);
    }
  }
}

function buildNormalizedPatchMap(rawMap) {
  const norm = new Map();
  if (!rawMap || typeof rawMap !== 'object') return norm;
  for (const [rawKey, val] of Object.entries(rawMap)) {
    const key = nfcStr(rawKey).trim();
    if (!key || FORBIDDEN_SIDECAR_KEYS.has(rawKey) || FORBIDDEN_SIDECAR_KEYS.has(key)) continue;
    norm.set(key, val);
  }
  return norm;
}

function lookupNormalizedPatch(normMap, candidates) {
  for (const key of candidates) {
    if (normMap.has(key)) return normMap.get(key);
  }
  return null;
}

function validatePlainObjectSidecar(raw, label, validator, validate) {
  if (raw === null || raw === undefined) return null;
  if (!isPlainSidecarObject(raw)) {
    if (validate) {
      throw new TypeError(`${label} sidecar must be a plain object`);
    }
    return null;
  }
  return validate ? validator(raw) : raw;
}

function collectSidecarMaxNearClipById(stage) {
  const maxNear = new Map();
  if (!stage) return maxNear;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const nc = node.camera3d && typeof node.camera3d === 'object' && Number.isFinite(node.camera3d.nearClip)
      ? node.camera3d.nearClip
      : null;
    if (nc !== null) {
      for (const id of [nfcStr(node.id).trim(), nfcStr(node.meta?.fremion?.nodeId).trim()]) {
        if (!id) continue;
        const prev = maxNear.get(id);
        if (prev === undefined || nc > prev) maxNear.set(id, nc);
      }
    }
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return maxNear;
}

/**
 * Browser-safe strict layout sidecar validator preserving exact `TypeError`/`RangeError`
 * contracts across `VisualAuditor` and `HeadlessRenderer`.
 */
export function validateLayoutPatchForStage(rawLayout, stage = null, opts = {}) {
  if (!isPlainSidecarObject(rawLayout)) {
    throw new TypeError('Layout sidecar must be a plain object');
  }
  assertSafeLayoutOwnKeys(rawLayout);
  if (opts.strictTopLevel !== false) {
    const allowedTop = new Set(['version', 'nodes', 'waypoints']);
    for (const key of Object.getOwnPropertyNames(rawLayout)) {
      if (!allowedTop.has(key)) {
        throw new RangeError(`Unknown top-level field in layout sidecar: "${key}"`);
      }
    }
    if (rawLayout.version !== undefined && rawLayout.version !== 1) {
      throw new RangeError(`Layout sidecar version must be 1, got ${rawLayout.version}`);
    }
  }
  if (rawLayout.nodes !== undefined && !isPlainSidecarObject(rawLayout.nodes)) {
    throw new TypeError('Layout sidecar "nodes" must be a plain object');
  }
  if (rawLayout.waypoints !== undefined && !isPlainSidecarObject(rawLayout.waypoints)) {
    throw new TypeError('Layout sidecar "waypoints" must be a plain object');
  }

  const nodesMap = rawLayout.nodes ?? {};
  const wpMap = rawLayout.waypoints ?? {};
  assertNoForbiddenOwnKeys(nodesMap, 'sidecar node id');
  assertNoForbiddenOwnKeys(wpMap, 'sidecar waypoint id');

  const maxNearClipById = collectSidecarMaxNearClipById(stage);
  const deferNearClip = !stage && opts.deferNearClip === true;

  for (const [rawNodeId, patch] of Object.entries(nodesMap)) {
    const nodeId = nfcStr(rawNodeId).trim();
    if (FORBIDDEN_SIDECAR_KEYS.has(rawNodeId) || FORBIDDEN_SIDECAR_KEYS.has(nodeId)) {
      throw new RangeError(`Forbidden sidecar node id "${rawNodeId}"`);
    }
    if (!nodeId || !isPlainSidecarObject(patch)) {
      throw new TypeError(`Sidecar node "${rawNodeId}" must be a plain object`);
    }
    assertNoForbiddenOwnKeys(patch, `sidecar transform field on "${nodeId}"`);
    for (const [prop, val] of Object.entries(patch)) {
      if (prop === 'camera3d') continue;
      if (!ALLOWED_NODE_TRANSFORM_KEYS.has(prop)) {
        throw new RangeError(`Unknown sidecar transform field "${prop}" on "${nodeId}"`);
      }
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new RangeError(`Sidecar "${nodeId}".${prop} must be a finite number`);
      }
    }
    if (patch.camera3d !== undefined) {
      if (!isPlainSidecarObject(patch.camera3d)) {
        throw new TypeError(`Sidecar node "${nodeId}".camera3d must be a plain object`);
      }
      assertNoForbiddenOwnKeys(patch.camera3d, `camera3d sidecar field on "${nodeId}"`);
      const nearClip = maxNearClipById.has(nodeId) ? maxNearClipById.get(nodeId) : 0.25;
      for (const [k, v] of Object.entries(patch.camera3d)) {
        if (!ALLOWED_CAMERA3D_SIDECAR_KEYS.has(k)) {
          throw new RangeError(`Unknown camera3d sidecar field "${k}" on "${nodeId}"`);
        }
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new RangeError(`Sidecar "${nodeId}".camera3d.${k} must be a finite number`);
        }
        if (k === 'zoom' && v <= 0) {
          throw new RangeError(`Sidecar "${nodeId}".camera3d.zoom must be > 0, got ${v}`);
        }
        if (k === 'distance') {
          if (deferNearClip) {
            if (v <= 0) {
              throw new RangeError(`Sidecar "${nodeId}".camera3d.distance must be > 0, got ${v}`);
            }
          } else if (v <= nearClip) {
            throw new RangeError(`Sidecar "${nodeId}".camera3d.distance (${v}) must be > nearClip (${nearClip})`);
          }
        }
      }
    }
  }

  for (const [rawWpId, patch] of Object.entries(wpMap)) {
    const wpId = nfcStr(rawWpId).trim();
    if (FORBIDDEN_SIDECAR_KEYS.has(rawWpId) || FORBIDDEN_SIDECAR_KEYS.has(wpId)) {
      throw new RangeError(`Forbidden sidecar waypoint id "${rawWpId}"`);
    }
    if (!wpId || !isPlainSidecarObject(patch)) {
      throw new TypeError(`Sidecar waypoint "${rawWpId}" must be a plain object`);
    }
    assertNoForbiddenOwnKeys(patch, `sidecar waypoint field on "${wpId}"`);
    for (const [prop, val] of Object.entries(patch)) {
      if (!ALLOWED_WAYPOINT_KEYS.has(prop)) {
        throw new RangeError(`Unknown sidecar waypoint field "${prop}" on "${wpId}"`);
      }
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new RangeError(`Sidecar waypoint "${wpId}".${prop} must be a finite number`);
      }
      if (prop === 'zoom' && (val <= 0.05 || val > 10)) {
        throw new RangeError(`Sidecar waypoint "${wpId}".zoom must be in (0.05, 10], got ${val}`);
      }
    }
  }

  return rawLayout;
}

/**
 * Apply a layout sidecar patch onto `stage` (including `MultiPlaneMedia._planeNodes` and
 * `Viewport3D.camera3d` updaters) and `timeline` waypoints, then re-bake `timeline`.
 */
export function applyLayoutPatchToStage(stage, timeline, layout) {
  if (!layout || typeof layout !== 'object') return;
  const nodesMap = layout.nodes && typeof layout.nodes === 'object' ? layout.nodes : {};
  const wpMap = layout.waypoints && typeof layout.waypoints === 'object' ? layout.waypoints : {};
  const normNodesMap = buildNormalizedPatchMap(nodesMap);
  const normWpMap = buildNormalizedPatchMap(wpMap);

  if (stage) {
    // Validate all camera3d fields against strictest matching trimmed Viewport3D nearClip before mutating anything.
    const maxNearClipById = collectSidecarMaxNearClipById(stage);
    for (const [rawNodeId, rawPatch] of Object.entries(nodesMap)) {
      if (!rawPatch || typeof rawPatch !== 'object' || !rawPatch.camera3d || typeof rawPatch.camera3d !== 'object') {
        continue;
      }
      const nid = nfcStr(rawNodeId).trim();
      const nearClip = maxNearClipById.has(nid) ? maxNearClipById.get(nid) : 0.25;
      for (const cProp of ALLOWED_CAMERA3D_SIDECAR_KEYS) {
        if (rawPatch.camera3d[cProp] === undefined) continue;
        const cVal = rawPatch.camera3d[cProp];
        if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
          throw new RangeError(`Sidecar "${nid}".camera3d.${cProp} must be a finite number`);
        }
        if (cProp === 'zoom' && cVal <= 0) {
          throw new RangeError(`Sidecar "${nid}".camera3d.zoom must be > 0, got ${cVal}`);
        }
        if (cProp === 'distance' && cVal <= nearClip) {
          throw new RangeError(`Sidecar "${nid}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
        }
      }
    }

    const visited = new WeakSet();
    const walkAndApply = (node) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      const candidates = [nfcStr(node.id).trim(), nfcStr(node.meta?.fremion?.nodeId).trim()].filter(Boolean);
      const patch = lookupNormalizedPatch(normNodesMap, candidates);
      if (patch && typeof patch === 'object') {
        for (const prop of ALLOWED_NODE_TRANSFORM_KEYS) {
          if (Number.isFinite(patch[prop])) {
            node[prop] = patch[prop];
            if (node._initialState && typeof node._initialState === 'object') {
              node._initialState[prop] = patch[prop];
            }
          }
        }
        if (node.camera3d && typeof node.camera3d === 'object') {
          if (patch.camera3d && typeof patch.camera3d === 'object') {
            const nearClip = Number.isFinite(node.camera3d.nearClip) ? node.camera3d.nearClip : 0.25;
            const camEntries = [];
            for (const cProp of ALLOWED_CAMERA3D_SIDECAR_KEYS) {
              if (patch.camera3d[cProp] !== undefined) {
                const cVal = patch.camera3d[cProp];
                if (typeof cVal !== 'number' || !Number.isFinite(cVal)) {
                  throw new RangeError(`Sidecar "${node.id}".camera3d.${cProp} must be a finite number`);
                }
                if (cProp === 'zoom' && cVal <= 0) {
                  throw new RangeError(`Sidecar "${node.id}".camera3d.zoom must be > 0, got ${cVal}`);
                }
                if (cProp === 'distance' && cVal <= nearClip) {
                  throw new RangeError(`Sidecar "${node.id}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
                }
                node.camera3d[cProp] = cVal;
                if (node.camera3d._initialState && typeof node.camera3d._initialState === 'object') {
                  node.camera3d._initialState[cProp] = cVal;
                }
                if (node._initialCamera3d && typeof node._initialCamera3d === 'object') {
                  node._initialCamera3d[cProp] = cVal;
                }
                if (node._initialState && typeof node._initialState === 'object') {
                  node._initialState[cProp] = cVal;
                }
                camEntries.push([cProp, cVal]);
              }
            }
            if (camEntries.length > 0 && typeof node.addUpdater === 'function') {
              node.addUpdater((n) => {
                if (!n?.camera3d) return;
                for (let i = 0; i < camEntries.length; i++) {
                  n.camera3d[camEntries[i][0]] = camEntries[i][1];
                }
              }, { priority: -1e9, id: SIDECAR_CAMERA3D_UPDATER_ID });
            } else if (typeof node.removeUpdater === 'function') {
              node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
            }
          } else if (typeof node.removeUpdater === 'function') {
            node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
          }
        }
        if (typeof node.invalidateBounds === 'function') {
          node.invalidateBounds();
        }
      } else if (node.camera3d && typeof node.removeUpdater === 'function') {
        node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
      }
      if (node._planeNodes instanceof Map) {
        for (const pNode of node._planeNodes.values()) walkAndApply(pNode);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walkAndApply(ch);
      }
    };

    walkAndApply(stage.root);
    walkAndApply(stage.hud);
    if (timeline && typeof timeline.registerRoot === 'function') {
      if (stage.root && !timeline._rootNodes?.has(stage.root)) {
        timeline.registerRoot(stage.root);
      }
      if (stage.hud && !timeline._rootNodes?.has(stage.hud)) {
        timeline.registerRoot(stage.hud);
      }
    }
  }

  const wpLists = [
    stage?.meta?.cameraJourney?.waypoints,
    stage?.meta?.fremionSpatialWorld?.waypoints,
    stage?.meta?.spatialWorld?.waypoints,
  ];
  for (const list of wpLists) {
    if (!Array.isArray(list)) continue;
    for (const wp of list) {
      if (!wp || !wp.id) continue;
      const wpKey = nfcStr(wp.id).trim();
      const patch = lookupNormalizedPatch(normWpMap, [wpKey]);
      if (!patch || typeof patch !== 'object') continue;
      if (Number.isFinite(patch.x)) wp.x = patch.x;
      if (Number.isFinite(patch.y)) wp.y = patch.y;
      if (Number.isFinite(patch.zoom) && patch.zoom > 0.05 && patch.zoom <= 10) wp.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation)) wp.rotation = patch.rotation;
    }
  }
  if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
    const camTweens = timeline.tweens.filter((tw) => tw.target === stage.camera);
    camTweens.forEach((tw, idx) => {
      const key = nfcStr(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`).trim();
      const patch = lookupNormalizedPatch(normWpMap, [key]);
      if (!patch || typeof patch !== 'object') return;
      if (Number.isFinite(patch.x) && tw.props.x !== undefined) tw.props.x = patch.x;
      if (Number.isFinite(patch.y) && tw.props.y !== undefined) tw.props.y = patch.y;
      if (Number.isFinite(patch.zoom) && tw.props.zoom !== undefined) tw.props.zoom = patch.zoom;
      if (Number.isFinite(patch.rotation) && tw.props.rotation !== undefined) tw.props.rotation = patch.rotation;
    });
  }
  timeline?.bake?.();
}

/**
 * Evaluate dynamic per-frame sidecars in canonical order:
 *   motion -> graph (optional hook) -> camera (afterRestore re-applies motion + graph) -> compositor (optional hook)
 */
export function evaluateSidecarsAtFrame(stage, timeline, sidecars = {}, frame = 0, opts = {}) {
  const sc = sidecars && typeof sidecars === 'object' ? sidecars : {};
  const f = Number.isFinite(frame) ? frame : (Number.isFinite(opts.frame) ? opts.frame : (Number.isFinite(sc.frame) ? sc.frame : 0));
  const sceneFps = Number.isFinite(opts.sceneFps) ? opts.sceneFps : (stage?.fps ?? 60);
  const comp = opts.comp ?? null;
  const compCtx = opts.compCtx ?? null;
  const validate = opts.validate !== false;
  const applyGraph = typeof opts.applyGraph === 'function'
    ? opts.applyGraph
    : (typeof sc.applyGraph === 'function' ? sc.applyGraph : null);
  const applyCompositor = typeof opts.applyCompositor === 'function'
    ? opts.applyCompositor
    : (typeof sc.applyCompositor === 'function' ? sc.applyCompositor : null);

  const rawMotion = sc.motionSidecar ?? sc.motion ?? null;
  const rawGraph = sc.graphSidecar ?? sc.graph ?? null;
  const rawCamera = sc.cameraSidecar ?? sc.camera ?? null;
  const rawCompositor = sc.compositorSidecar ?? sc.compositor ?? null;

  const order = [];

  const appliedMotion = validatePlainObjectSidecar(rawMotion, 'Motion', validateMotionSidecar, validate);
  if (appliedMotion) {
    if (stage) {
      applyMotionSidecar(stage, appliedMotion, f, { sceneFps });
    }
    order.push('motion');
  }

  let appliedGraph = null;
  if (rawGraph !== null && rawGraph !== undefined) {
    if (!applyGraph) {
      throw new Error('Graph sidecar provided without an applyGraph hook in sidecar-pipeline.js');
    }
    appliedGraph = applyGraph(stage, rawGraph, f, { sceneFps, timeline, comp, compCtx });
    order.push('graph');
  }

  const appliedCamera = validatePlainObjectSidecar(rawCamera, 'Camera', validateCameraSidecar, validate);
  if (appliedCamera) {
    if (stage) {
      const afterRestore = () => {
        if (appliedMotion) {
          applyMotionSidecar(stage, appliedMotion, f, { sceneFps });
        }
        if (rawGraph !== null && rawGraph !== undefined && applyGraph) {
          applyGraph(stage, rawGraph, f, { sceneFps, timeline, comp, compCtx });
        }
      };
      if (comp && compCtx) {
        applyCameraSidecarWithSampling(stage, appliedCamera, f, comp, compCtx, { afterRestore });
      } else {
        applyCameraSidecar(stage, appliedCamera, f);
      }
    }
    order.push('camera');
  }

  let appliedCompositor = null;
  if (rawCompositor !== null && rawCompositor !== undefined) {
    if (!applyCompositor) {
      throw new Error('Compositor sidecar provided without an applyCompositor hook in sidecar-pipeline.js');
    }
    appliedCompositor = applyCompositor(stage, rawCompositor, f, { sceneFps, timeline, comp, compCtx });
    order.push('compositor');
  }

  return {
    motion: appliedMotion,
    graph: appliedGraph,
    camera: appliedCamera,
    compositor: appliedCompositor,
    order,
  };
}

/**
 * Apply ALL active sidecars to an evaluated Stage & Timeline in canonical `SIDECAR_EVAL_ORDER`:
 *   timings -> content -> designSystem -> layout -> workspace -> motion -> graph -> camera -> compositor
 */
export function applyAllSidecarsToScene(stage, timeline, sidecars = {}, opts = {}) {
  const sc = sidecars && typeof sidecars === 'object' ? sidecars : {};
  const frame = Number.isFinite(opts.frame) ? opts.frame : (Number.isFinite(sc.frame) ? sc.frame : 0);
  const sceneFps = Number.isFinite(opts.sceneFps) ? opts.sceneFps : (stage?.fps ?? 60);
  const svgXmlBySrc = opts.svgXmlBySrc ?? sc.contentSvgXmlBySrc ?? sc.svgXmlBySrc ?? {};
  const renderGate = opts.renderGate ?? sc.renderGate ?? undefined;
  const validate = opts.validate !== false;
  const deferNearClip = opts.deferNearClip !== undefined
    ? opts.deferNearClip === true
    : sc.deferNearClip === true;
  const skipDynamic = opts.skipDynamic === true || sc.skipDynamic === true;
  const validateTimings = typeof opts.validateTimings === 'function' ? opts.validateTimings : null;
  const validateLayout = typeof opts.validateLayout === 'function' ? opts.validateLayout : null;

  const rawTimings = opts.timingsSidecar ?? opts.timings ?? sc.timingsSidecar ?? sc.timings ?? null;
  const rawContent = opts.contentSidecar ?? opts.content ?? sc.contentSidecar ?? sc.content ?? null;
  const rawDesignSystem = opts.designSystemSidecar ?? opts.designSystem ?? sc.designSystemSidecar ?? sc.designSystem ?? null;
  const rawLayout = opts.layoutSidecar ?? opts.layout ?? sc.layoutSidecar ?? sc.layout ?? ((sc.nodes || sc.waypoints) ? sc : null);
  const rawWorkspace = opts.workspaceSidecar ?? opts.workspace ?? sc.workspaceSidecar ?? sc.workspace ?? null;
  const rawMotion = opts.motionSidecar ?? opts.motion ?? sc.motionSidecar ?? sc.motion ?? null;
  const rawGraph = opts.graphSidecar ?? opts.graph ?? sc.graphSidecar ?? sc.graph ?? null;
  const rawCamera = opts.cameraSidecar ?? opts.camera ?? sc.cameraSidecar ?? sc.camera ?? null;
  const rawCompositor = opts.compositorSidecar ?? opts.compositor ?? sc.compositorSidecar ?? sc.compositor ?? null;

  const order = [];

  const appliedTimings = validatePlainObjectSidecar(
    rawTimings,
    'Timings',
    (v) => (validateTimings ? validateTimings(v) : v),
    validate,
  );
  if (appliedTimings) {
    if (timeline && typeof timeline.loadTimings === 'function') {
      timeline.loadTimings(appliedTimings);
    }
    order.push('timings');
  }

  const appliedContent = validatePlainObjectSidecar(rawContent, 'Content', validateContentSidecar, validate);
  if (appliedContent) {
    if (stage) {
      const contentOpts = renderGate ? { renderGate, svgXmlBySrc } : { svgXmlBySrc };
      applyContentSidecar(stage, timeline, appliedContent, contentOpts);
    }
    order.push('content');
  }

  const appliedDesignSystem = validatePlainObjectSidecar(rawDesignSystem, 'Design system', validateDesignSystemDoc, validate);
  if (appliedDesignSystem) {
    if (stage) {
      applyDesignSystemSidecar(stage, appliedDesignSystem);
    }
    order.push('designSystem');
  }

  let appliedLayout = null;
  if (rawLayout !== null && rawLayout !== undefined) {
    if (validate) {
      assertSafeLayoutOwnKeys(rawLayout);
      appliedLayout = validateLayout
        ? validateLayout(rawLayout, { stage, ...(deferNearClip ? { deferNearClip: true } : {}) })
        : validateLayoutPatchForStage(rawLayout, stage, {
          deferNearClip,
          strictTopLevel: opts.strictTopLevel !== false,
        });
      applyLayoutPatchToStage(stage, timeline, appliedLayout);
      order.push('layout');
    } else if (isPlainSidecarObject(rawLayout)) {
      appliedLayout = rawLayout;
      applyLayoutPatchToStage(stage, timeline, appliedLayout);
      order.push('layout');
    }
  }

  const appliedWorkspace = validatePlainObjectSidecar(rawWorkspace, 'Workspace', validateWorkspaceSidecar, validate);
  if (appliedWorkspace) {
    if (stage) {
      applyWorkspaceSidecar(stage, appliedWorkspace);
    }
    order.push('workspace');
  }

  const dynamicRes = skipDynamic
    ? { motion: null, graph: null, camera: null, compositor: null, order: [] }
    : evaluateSidecarsAtFrame(
      stage,
      timeline,
      {
        motion: rawMotion,
        graph: rawGraph,
        camera: rawCamera,
        compositor: rawCompositor,
        applyGraph: sc.applyGraph,
        applyCompositor: sc.applyCompositor,
      },
      frame,
      {
        sceneFps,
        comp: opts.comp ?? null,
        compCtx: opts.compCtx ?? null,
        validate,
        applyGraph: opts.applyGraph,
        applyCompositor: opts.applyCompositor,
      },
    );
  order.push(...dynamicRes.order);

  return {
    timings: appliedTimings,
    content: appliedContent,
    designSystem: appliedDesignSystem,
    layout: appliedLayout,
    workspace: appliedWorkspace,
    motion: dynamicRes.motion,
    graph: dynamicRes.graph,
    camera: dynamicRes.camera,
    compositor: dynamicRes.compositor,
    order,
  };
}

export {
  applyContentSidecar,
  validateContentSidecar,
  applyWorkspaceSidecar,
  validateWorkspaceSidecar,
  applyDesignSystemSidecar,
  validateDesignSystemDoc,
  applyMotionSidecar,
  validateMotionSidecar,
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  validateCameraSidecar,
};

export default {
  SIDECAR_EVAL_ORDER,
  SIDECAR_CAMERA3D_UPDATER_ID,
  collectSidecarStageNodesById,
  validateLayoutPatchForStage,
  applyLayoutPatchToStage,
  evaluateSidecarsAtFrame,
  applyAllSidecarsToScene,
  applyContentSidecar,
  validateContentSidecar,
  applyWorkspaceSidecar,
  validateWorkspaceSidecar,
  applyDesignSystemSidecar,
  validateDesignSystemDoc,
  applyMotionSidecar,
  validateMotionSidecar,
  applyCameraSidecar,
  applyCameraSidecarWithSampling,
  validateCameraSidecar,
};
