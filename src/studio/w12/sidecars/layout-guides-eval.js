/**
 * Fremion Studio — Wave 12 Pure Geometry & Workspace Sidecar Evaluator (`W12-M4`, `ADR-058`)
 *
 * 100% browser-safe pure ESM (zero node:* imports, zero unseeded RNG, zero wall-clock timers).
 * Shared identically between browser Studio UI (`object-workspace.js`, `composition-guides.js`)
 * and Node backend (`workspace-sidecar-store.js`).
 */

export const WORKSPACE_SCHEMA = 'fremion.workspace/v1';

export const ALLOWED_WORKSPACE_TOP_KEYS = Object.freeze([
  'schema',
  'seq',
  'groups',
  'nodeStates',
  'selectionSets',
  'guides',
  'layoutGrid',
  'safeZones',
]);

export const LAYOUT_GRID_PRESETS = Object.freeze([
  'none',
  'thirds',
  'golden',
  'columns12',
  'split50',
  'split6040',
  'mathStage',
]);

export const ASPECT_CROP_PRESETS = Object.freeze([
  'none',
  '16:9',
  '9:16',
  '1:1',
  '4:5',
]);

export const PIVOT_PRESETS = Object.freeze([
  'TL', 'TC', 'TR',
  'ML', 'MC', 'MR',
  'BL', 'BC', 'BR',
]);

export const GUIDE_UNITS = Object.freeze(['px', '%']);

export const ALIGN_OPS = Object.freeze(['left', 'centerH', 'right', 'top', 'middleV', 'bottom']);
export const ALIGN_TARGET_MODES = Object.freeze(['canvas', 'selection', 'keyObject']);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_NODE_IDS = new Set(['stage_root', 'stage_hud']);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ALLOWED_TOP_SET = new Set(ALLOWED_WORKSPACE_TOP_KEYS);
const ALLOWED_GROUP_KEYS = new Set(['id', 'name', 'parentGroupId', 'memberNodeIds', 'collapsed', 'locked', 'hidden', 'order']);
const ALLOWED_NODE_STATE_KEYS = new Set(['locked', 'hidden', 'zOrder', 'label', 'pivot']);
const ALLOWED_PIVOT_KEYS = new Set(['x', 'y', 'preset']);
const ALLOWED_SET_KEYS = new Set(['id', 'name', 'nodeIds']);
const ALLOWED_GUIDES_KEYS = new Set(['unit', 'locked', 'items']);
const ALLOWED_GUIDE_ITEM_KEYS = new Set(['id', 'axis', 'pos']);
const ALLOWED_LAYOUT_GRID_KEYS = new Set(['preset', 'visible', 'snapToGrid', 'snapToGuides', 'snapToObjects', 'gridStep']);
const ALLOWED_SAFE_ZONES_KEYS = new Set(['editorial', 'titleSafe', 'actionSafe', 'rulerReserve', 'aspectCrop']);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

const MAX_GROUPS = 256;
const MAX_NODE_STATES = 2000;
const MAX_SELECTION_SETS = 100;
const MAX_GUIDES = 200;
const MAX_MEMBERS_PER_GROUP = 1000;
const MAX_NAME_LEN = 120;

const PHI = 1.618033988749895;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function roundTo(val, digits = 3) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function isPlainObj(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function makeValidationError(message) {
  const err = new Error(nfc(message));
  err.statusCode = 400;
  return err;
}

function assertSafeKeys(obj, allowedSet, label) {
  if (!isPlainObj(obj)) {
    throw makeValidationError(`${label} must be a plain JSON object`);
  }
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeValidationError(`Forbidden prototype key "${key}" in ${label}`);
    }
    if (allowedSet && !allowedSet.has(key)) {
      throw makeValidationError(`Unknown key "${key}" in ${label}`);
    }
  }
}

function cleanString(val, label, maxLen = MAX_NAME_LEN, allowEmpty = false) {
  if (typeof val !== 'string') {
    throw makeValidationError(`${label} must be a string`);
  }
  const norm = nfc(val).trim();
  if (!allowEmpty && !norm) {
    throw makeValidationError(`${label} must not be empty`);
  }
  if (norm.includes('\0')) {
    throw makeValidationError(`${label} must not contain null bytes`);
  }
  if (norm.length > maxLen) {
    throw makeValidationError(`${label} exceeds maximum length ${maxLen}`);
  }
  return norm;
}

function cleanId(val, label) {
  const norm = cleanString(val, label, 120, false);
  if (!ID_RE.test(norm)) {
    throw makeValidationError(`${label} contains invalid characters: "${norm}"`);
  }
  return norm;
}

function cleanFinite(val, label, min = -1_000_000, max = 1_000_000) {
  const n = Number(val);
  if (typeof val !== 'number' || !Number.isFinite(n)) {
    throw makeValidationError(`${label} must be a finite number`);
  }
  if (n < min || n > max) {
    throw makeValidationError(`${label} must be within [${min}, ${max}]`);
  }
  return roundTo(n, 4);
}

function cleanBool(val, label) {
  if (typeof val !== 'boolean') {
    throw makeValidationError(`${label} must be a boolean`);
  }
  return val;
}

function cleanNodeIdList(arr, label, maxLen = MAX_MEMBERS_PER_GROUP) {
  if (!Array.isArray(arr)) {
    throw makeValidationError(`${label} must be an array`);
  }
  if (arr.length > maxLen) {
    throw makeValidationError(`${label} exceeds maximum length ${maxLen}`);
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const id = cleanString(arr[i], `${label}[${i}]`, 200, false);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function createDefaultWorkspaceSidecar(seq = 0) {
  return {
    schema: WORKSPACE_SCHEMA,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : 0,
    groups: [],
    nodeStates: Object.create(null),
    selectionSets: [],
    guides: {
      unit: 'px',
      locked: false,
      items: [],
    },
    layoutGrid: {
      preset: 'none',
      visible: false,
      snapToGrid: false,
      snapToGuides: true,
      snapToObjects: true,
      gridStep: 20,
    },
    safeZones: {
      editorial: false,
      titleSafe: false,
      actionSafe: false,
      rulerReserve: false,
      aspectCrop: 'none',
    },
  };
}

/**
 * Returns a plain JSON-serializable object copy of a workspace sidecar
 * without null-prototype issues in callers checking Object.prototype.
 */
export function cloneWorkspaceSidecar(ws) {
  const nodeStates = {};
  if (ws?.nodeStates && typeof ws.nodeStates === 'object') {
    for (const [k, v] of Object.entries(ws.nodeStates)) {
      if (FORBIDDEN_KEYS.has(k) || !isPlainObj(v)) continue;
      nodeStates[k] = {
        ...v,
        ...(isPlainObj(v.pivot) ? { pivot: { ...v.pivot } } : {}),
      };
    }
  }
  return {
    schema: WORKSPACE_SCHEMA,
    seq: Number.isInteger(ws?.seq) && ws.seq >= 0 ? ws.seq : 0,
    groups: Array.isArray(ws?.groups)
      ? ws.groups.map((g) => ({
          ...g,
          memberNodeIds: Array.isArray(g.memberNodeIds) ? [...g.memberNodeIds] : [],
        }))
      : [],
    nodeStates,
    selectionSets: Array.isArray(ws?.selectionSets)
      ? ws.selectionSets.map((s) => ({
          ...s,
          nodeIds: Array.isArray(s.nodeIds) ? [...s.nodeIds] : [],
        }))
      : [],
    guides: {
      unit: ws?.guides?.unit === '%' ? '%' : 'px',
      locked: Boolean(ws?.guides?.locked),
      items: Array.isArray(ws?.guides?.items) ? ws.guides.items.map((it) => ({ ...it })) : [],
    },
    layoutGrid: {
      preset: LAYOUT_GRID_PRESETS.includes(ws?.layoutGrid?.preset) ? ws.layoutGrid.preset : 'none',
      visible: Boolean(ws?.layoutGrid?.visible),
      snapToGrid: Boolean(ws?.layoutGrid?.snapToGrid),
      snapToGuides: ws?.layoutGrid?.snapToGuides !== false,
      snapToObjects: ws?.layoutGrid?.snapToObjects !== false,
      gridStep: Number.isFinite(ws?.layoutGrid?.gridStep) ? Math.max(8, Math.min(400, Math.round(ws.layoutGrid.gridStep))) : 20,
    },
    safeZones: {
      editorial: Boolean(ws?.safeZones?.editorial),
      titleSafe: Boolean(ws?.safeZones?.titleSafe),
      actionSafe: Boolean(ws?.safeZones?.actionSafe),
      rulerReserve: Boolean(ws?.safeZones?.rulerReserve),
      aspectCrop: ASPECT_CROP_PRESETS.includes(ws?.safeZones?.aspectCrop) ? ws.safeZones.aspectCrop : 'none',
    },
  };
}

/**
 * Iterative DFS cycle detector for nested group hierarchies.
 * Returns `true` if any group forms a cycle (including self-parenting).
 */
export function hasGroupCycle(groups) {
  if (!Array.isArray(groups) || groups.length === 0) return false;
  const parentMap = new Map();
  for (const g of groups) {
    if (!g || typeof g.id !== 'string') continue;
    const pid = typeof g.parentGroupId === 'string' && g.parentGroupId ? g.parentGroupId : null;
    parentMap.set(g.id, pid);
  }
  for (const id of parentMap.keys()) {
    const visited = new Set([id]);
    let cur = parentMap.get(id);
    while (cur !== null && cur !== undefined) {
      if (visited.has(cur)) return true;
      visited.add(cur);
      if (!parentMap.has(cur)) break;
      cur = parentMap.get(cur);
    }
  }
  return false;
}

function validateGroups(rawGroups) {
  if (!Array.isArray(rawGroups)) {
    throw makeValidationError('groups must be an array');
  }
  if (rawGroups.length > MAX_GROUPS) {
    throw makeValidationError(`groups exceeds maximum count ${MAX_GROUPS}`);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawGroups.length; i += 1) {
    const g = rawGroups[i];
    assertSafeKeys(g, ALLOWED_GROUP_KEYS, `groups[${i}]`);
    const id = cleanId(g.id, `groups[${i}].id`);
    if (seen.has(id)) {
      throw makeValidationError(`Duplicate group id "${id}"`);
    }
    seen.add(id);
    const parentGroupId = g.parentGroupId === null || g.parentGroupId === undefined || g.parentGroupId === ''
      ? null
      : cleanId(g.parentGroupId, `groups[${i}].parentGroupId`);
    out.push({
      id,
      name: cleanString(g.name ?? id, `groups[${i}].name`, MAX_NAME_LEN, false),
      parentGroupId,
      memberNodeIds: g.memberNodeIds === undefined ? [] : cleanNodeIdList(g.memberNodeIds, `groups[${i}].memberNodeIds`),
      collapsed: g.collapsed === undefined ? false : cleanBool(g.collapsed, `groups[${i}].collapsed`),
      locked: g.locked === undefined ? false : cleanBool(g.locked, `groups[${i}].locked`),
      hidden: g.hidden === undefined ? false : cleanBool(g.hidden, `groups[${i}].hidden`),
      order: g.order === undefined ? i : cleanFinite(g.order, `groups[${i}].order`, -100_000, 100_000),
    });
  }
  if (hasGroupCycle(out)) {
    throw makeValidationError('groups contains a cyclic parentGroupId hierarchy');
  }
  for (const g of out) {
    if (g.parentGroupId !== null && !seen.has(g.parentGroupId)) {
      throw makeValidationError(`Group "${g.id}" references missing parentGroupId "${g.parentGroupId}"`);
    }
  }
  return out;
}

function validateNodeStates(rawNodeStates) {
  assertSafeKeys(rawNodeStates, null, 'nodeStates');
  const keys = Object.keys(rawNodeStates);
  if (keys.length > MAX_NODE_STATES) {
    throw makeValidationError(`nodeStates exceeds maximum entries ${MAX_NODE_STATES}`);
  }
  const out = {};
  for (const nodeId of keys) {
    if (FORBIDDEN_KEYS.has(nodeId)) {
      throw makeValidationError(`Forbidden prototype key "${nodeId}" in nodeStates`);
    }
    if (CONTROL_CHAR_RE.test(nodeId)) {
      throw makeValidationError(`nodeStates key must not contain control characters`);
    }
    const cleanNodeId = cleanString(nodeId, 'nodeStates key', 200, false);
    if (RESERVED_NODE_IDS.has(cleanNodeId)) {
      throw makeValidationError(`Reserved stage id "${cleanNodeId}" is forbidden in nodeStates`);
    }
    const entry = rawNodeStates[nodeId];
    assertSafeKeys(entry, ALLOWED_NODE_STATE_KEYS, `nodeStates.${cleanNodeId}`);
    const clean = {};
    if (entry.locked !== undefined) clean.locked = cleanBool(entry.locked, `nodeStates.${cleanNodeId}.locked`);
    if (entry.hidden !== undefined) clean.hidden = cleanBool(entry.hidden, `nodeStates.${cleanNodeId}.hidden`);
    if (entry.zOrder !== undefined) clean.zOrder = cleanFinite(entry.zOrder, `nodeStates.${cleanNodeId}.zOrder`, -100_000, 100_000);
    if (entry.label !== undefined) clean.label = cleanString(entry.label, `nodeStates.${cleanNodeId}.label`, MAX_NAME_LEN, true);
    if (entry.pivot !== undefined) {
      if (entry.pivot === null) {
        clean.pivot = null;
      } else {
        assertSafeKeys(entry.pivot, ALLOWED_PIVOT_KEYS, `nodeStates.${cleanNodeId}.pivot`);
        const preset = entry.pivot.preset === undefined
          ? 'MC'
          : cleanString(entry.pivot.preset, `nodeStates.${cleanNodeId}.pivot.preset`, 16, false);
        if (!PIVOT_PRESETS.includes(preset) && preset !== 'custom' && preset !== 'center') {
          throw makeValidationError(`Invalid pivot preset "${preset}"`);
        }
        clean.pivot = {
          x: entry.pivot.x === undefined ? 0.5 : cleanFinite(entry.pivot.x, `nodeStates.${cleanNodeId}.pivot.x`, -10, 10),
          y: entry.pivot.y === undefined ? 0.5 : cleanFinite(entry.pivot.y, `nodeStates.${cleanNodeId}.pivot.y`, -10, 10),
          preset: preset === 'center' ? 'MC' : preset,
        };
      }
    }
    if (Object.keys(clean).length > 0) {
      out[cleanNodeId] = clean;
    }
  }
  return out;
}

function validateSelectionSets(rawSets) {
  if (!Array.isArray(rawSets)) {
    throw makeValidationError('selectionSets must be an array');
  }
  if (rawSets.length > MAX_SELECTION_SETS) {
    throw makeValidationError(`selectionSets exceeds maximum count ${MAX_SELECTION_SETS}`);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawSets.length; i += 1) {
    const s = rawSets[i];
    assertSafeKeys(s, ALLOWED_SET_KEYS, `selectionSets[${i}]`);
    const id = cleanId(s.id, `selectionSets[${i}].id`);
    if (seen.has(id)) {
      throw makeValidationError(`Duplicate selection set id "${id}"`);
    }
    seen.add(id);
    out.push({
      id,
      name: cleanString(s.name ?? id, `selectionSets[${i}].name`, MAX_NAME_LEN, false),
      nodeIds: cleanNodeIdList(s.nodeIds ?? [], `selectionSets[${i}].nodeIds`),
    });
  }
  return out;
}

function validateGuides(rawGuides) {
  assertSafeKeys(rawGuides, ALLOWED_GUIDES_KEYS, 'guides');
  const unit = rawGuides.unit === undefined ? 'px' : cleanString(rawGuides.unit, 'guides.unit', 4, false);
  if (!GUIDE_UNITS.includes(unit)) {
    throw makeValidationError(`guides.unit must be "px" or "%", got "${unit}"`);
  }
  const locked = rawGuides.locked === undefined ? false : cleanBool(rawGuides.locked, 'guides.locked');
  const rawItems = rawGuides.items === undefined ? [] : rawGuides.items;
  if (!Array.isArray(rawItems)) {
    throw makeValidationError('guides.items must be an array');
  }
  if (rawItems.length > MAX_GUIDES) {
    throw makeValidationError(`guides.items exceeds maximum count ${MAX_GUIDES}`);
  }
  const seen = new Set();
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    assertSafeKeys(it, ALLOWED_GUIDE_ITEM_KEYS, `guides.items[${i}]`);
    const id = cleanId(it.id, `guides.items[${i}].id`);
    if (seen.has(id)) {
      throw makeValidationError(`Duplicate guide id "${id}"`);
    }
    seen.add(id);
    if (it.axis !== 'x' && it.axis !== 'y') {
      throw makeValidationError(`guides.items[${i}].axis must be "x" or "y"`);
    }
    const pos = cleanFinite(it.pos, `guides.items[${i}].pos`, -10_000, 20_000);
    items.push({ id, axis: it.axis, pos });
  }
  return { unit, locked, items };
}

function validateLayoutGrid(rawGrid) {
  assertSafeKeys(rawGrid, ALLOWED_LAYOUT_GRID_KEYS, 'layoutGrid');
  const preset = rawGrid.preset === undefined ? 'none' : cleanString(rawGrid.preset, 'layoutGrid.preset', 32, false);
  if (!LAYOUT_GRID_PRESETS.includes(preset)) {
    throw makeValidationError(`Invalid layoutGrid.preset "${preset}"`);
  }
  const gridStep = rawGrid.gridStep === undefined ? 20 : cleanFinite(rawGrid.gridStep, 'layoutGrid.gridStep', 8, 400);
  return {
    preset,
    visible: rawGrid.visible === undefined ? false : cleanBool(rawGrid.visible, 'layoutGrid.visible'),
    snapToGrid: rawGrid.snapToGrid === undefined ? false : cleanBool(rawGrid.snapToGrid, 'layoutGrid.snapToGrid'),
    snapToGuides: rawGrid.snapToGuides === undefined ? true : cleanBool(rawGrid.snapToGuides, 'layoutGrid.snapToGuides'),
    snapToObjects: rawGrid.snapToObjects === undefined ? true : cleanBool(rawGrid.snapToObjects, 'layoutGrid.snapToObjects'),
    gridStep: Math.round(gridStep),
  };
}

function validateSafeZones(rawZones) {
  assertSafeKeys(rawZones, ALLOWED_SAFE_ZONES_KEYS, 'safeZones');
  const aspectCrop = rawZones.aspectCrop === undefined ? 'none' : cleanString(rawZones.aspectCrop, 'safeZones.aspectCrop', 16, false);
  if (!ASPECT_CROP_PRESETS.includes(aspectCrop)) {
    throw makeValidationError(`Invalid safeZones.aspectCrop "${aspectCrop}"`);
  }
  return {
    editorial: rawZones.editorial === undefined ? false : cleanBool(rawZones.editorial, 'safeZones.editorial'),
    titleSafe: rawZones.titleSafe === undefined ? false : cleanBool(rawZones.titleSafe, 'safeZones.titleSafe'),
    actionSafe: rawZones.actionSafe === undefined ? false : cleanBool(rawZones.actionSafe, 'safeZones.actionSafe'),
    rulerReserve: rawZones.rulerReserve === undefined ? false : cleanBool(rawZones.rulerReserve, 'safeZones.rulerReserve'),
    aspectCrop,
  };
}

export function validateWorkspaceSidecar(raw) {
  assertSafeKeys(raw, ALLOWED_TOP_SET, 'workspace sidecar');
  if (raw.schema !== undefined && raw.schema !== WORKSPACE_SCHEMA) {
    throw makeValidationError(`Unsupported workspace schema "${raw.schema}", expected "${WORKSPACE_SCHEMA}"`);
  }
  let seq = 0;
  if (raw.seq !== undefined) {
    if (!Number.isInteger(raw.seq) || raw.seq < 0) {
      throw makeValidationError('seq must be a non-negative integer');
    }
    seq = raw.seq;
  }
  const base = createDefaultWorkspaceSidecar(seq);
  return {
    schema: WORKSPACE_SCHEMA,
    seq,
    groups: raw.groups === undefined ? base.groups : validateGroups(raw.groups),
    nodeStates: raw.nodeStates === undefined ? {} : validateNodeStates(raw.nodeStates),
    selectionSets: raw.selectionSets === undefined ? base.selectionSets : validateSelectionSets(raw.selectionSets),
    guides: raw.guides === undefined ? base.guides : validateGuides(raw.guides),
    layoutGrid: raw.layoutGrid === undefined ? base.layoutGrid : validateLayoutGrid(raw.layoutGrid),
    safeZones: raw.safeZones === undefined ? base.safeZones : validateSafeZones(raw.safeZones),
  };
}

/**
 * Deterministic partial merge for `PATCH /api/workspace`.
 * Validates every touched section and enforces cycle/prototype invariants.
 */
export function mergeWorkspacePatch(current, patch) {
  const base = cloneWorkspaceSidecar(validateWorkspaceSidecar(current ?? createDefaultWorkspaceSidecar(0)));
  assertSafeKeys(patch, ALLOWED_TOP_SET, 'workspace patch');
  if (patch.schema !== undefined && patch.schema !== WORKSPACE_SCHEMA) {
    throw makeValidationError(`Unsupported workspace schema "${patch.schema}"`);
  }
  const next = cloneWorkspaceSidecar(base);
  if (patch.groups !== undefined) {
    next.groups = validateGroups(patch.groups);
  }
  if (patch.nodeStates !== undefined) {
    assertSafeKeys(patch.nodeStates, null, 'patch.nodeStates');
    for (const [k, v] of Object.entries(patch.nodeStates)) {
      if (FORBIDDEN_KEYS.has(k)) {
        throw makeValidationError(`Forbidden prototype key "${k}" in patch.nodeStates`);
      }
      if (v === null) {
        delete next.nodeStates[k];
      } else {
        assertSafeKeys(v, ALLOWED_NODE_STATE_KEYS, `patch.nodeStates.${k}`);
        const prev = isPlainObj(next.nodeStates[k]) ? next.nodeStates[k] : {};
        next.nodeStates[k] = { ...prev, ...v };
        if (v.pivot === null) delete next.nodeStates[k].pivot;
      }
    }
    next.nodeStates = validateNodeStates(next.nodeStates);
  }
  if (patch.selectionSets !== undefined) {
    next.selectionSets = validateSelectionSets(patch.selectionSets);
  }
  if (patch.guides !== undefined) {
    assertSafeKeys(patch.guides, ALLOWED_GUIDES_KEYS, 'patch.guides');
    next.guides = validateGuides({ ...next.guides, ...patch.guides });
  }
  if (patch.layoutGrid !== undefined) {
    assertSafeKeys(patch.layoutGrid, ALLOWED_LAYOUT_GRID_KEYS, 'patch.layoutGrid');
    next.layoutGrid = validateLayoutGrid({ ...next.layoutGrid, ...patch.layoutGrid });
  }
  if (patch.safeZones !== undefined) {
    assertSafeKeys(patch.safeZones, ALLOWED_SAFE_ZONES_KEYS, 'patch.safeZones');
    next.safeZones = validateSafeZones({ ...next.safeZones, ...patch.safeZones });
  }
  next.schema = WORKSPACE_SCHEMA;
  next.seq = base.seq + 1;
  return next;
}

/* ============================================================================
 * Pure Deterministic Composition & Layout Geometry Solvers
 * ============================================================================ */

function normCanvas(canvasDims) {
  const width = Number.isFinite(canvasDims?.width) && canvasDims.width > 0 ? canvasDims.width : 1920;
  const height = Number.isFinite(canvasDims?.height) && canvasDims.height > 0 ? canvasDims.height : 1080;
  return { width, height };
}

function normNodeBounds(node) {
  const b = node?.bounds ?? node ?? {};
  const x = Number.isFinite(b.x) ? b.x : 0;
  const y = Number.isFinite(b.y) ? b.y : 0;
  const width = Number.isFinite(b.width) ? Math.max(0, b.width) : 0;
  const height = Number.isFinite(b.height) ? Math.max(0, b.height) : 0;
  return {
    id: nfc(node?.id ?? ''),
    x,
    y,
    width,
    height,
    right: x + width,
    bottom: y + height,
    cx: x + width * 0.5,
    cy: y + height * 0.5,
  };
}

export function computeBoundsUnion(nodes) {
  const list = Array.isArray(nodes) ? nodes.map(normNodeBounds) : [];
  if (list.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.right > maxX) maxX = b.right;
    if (b.bottom > maxY) maxY = b.bottom;
  }
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  return {
    x: roundTo(minX, 3),
    y: roundTo(minY, 3),
    width: roundTo(width, 3),
    height: roundTo(height, 3),
    right: roundTo(maxX, 3),
    bottom: roundTo(maxY, 3),
    cx: roundTo(minX + width * 0.5, 3),
    cy: roundTo(minY + height * 0.5, 3),
  };
}

export function resolvePivotCoords(bounds, pivot = 'MC') {
  const b = normNodeBounds(bounds);
  if (pivot && typeof pivot === 'object' && Number.isFinite(pivot.x) && Number.isFinite(pivot.y)) {
    return { x: pivot.x, y: pivot.y };
  }
  const key = typeof pivot === 'string' ? pivot : 'MC';
  const fx = key.endsWith('L') ? 0 : key.endsWith('R') ? 1 : 0.5;
  const fy = key.startsWith('T') ? 0 : key.startsWith('B') ? 1 : 0.5;
  return {
    x: roundTo(b.x + b.width * fx, 3),
    y: roundTo(b.y + b.height * fy, 3),
  };
}

/**
 * Compute per-node `{ id, dx, dy }` deltas for alignment operations.
 * @param {Array<{id:string, bounds?:object, x?:number, y?:number, width?:number, height?:number}>} nodes
 * @param {'left'|'centerH'|'right'|'top'|'middleV'|'bottom'} op
 * @param {'canvas'|'selection'|'keyObject'} targetMode
 * @param {string|null} keyNodeId
 * @param {{width?:number, height?:number}} canvasDims
 */
export function computeAlignDeltas(nodes, op, targetMode = 'selection', keyNodeId = null, canvasDims = { width: 1920, height: 1080 }) {
  if (!ALIGN_OPS.includes(op)) {
    throw new RangeError(`Unsupported align op "${op}"`);
  }
  const mode = ALIGN_TARGET_MODES.includes(targetMode) ? targetMode : 'selection';
  const items = Array.isArray(nodes) ? nodes.map(normNodeBounds) : [];
  if (items.length === 0) return [];

  const { width: W, height: H } = normCanvas(canvasDims);
  let refBounds;
  if (mode === 'canvas') {
    refBounds = { x: 0, y: 0, width: W, height: H, right: W, bottom: H, cx: W * 0.5, cy: H * 0.5 };
  } else if (mode === 'keyObject') {
    const keyNorm = nfc(keyNodeId);
    const keyItem = items.find((it) => it.id === keyNorm) ?? items[0];
    refBounds = keyItem;
  } else {
    refBounds = computeBoundsUnion(items);
  }

  return items.map((it) => {
    let dx = 0;
    let dy = 0;
    if (op === 'left') dx = refBounds.x - it.x;
    else if (op === 'centerH') dx = refBounds.cx - it.cx;
    else if (op === 'right') dx = refBounds.right - it.right;
    else if (op === 'top') dy = refBounds.y - it.y;
    else if (op === 'middleV') dy = refBounds.cy - it.cy;
    else if (op === 'bottom') dy = refBounds.bottom - it.bottom;
    return { id: it.id, dx: roundTo(dx, 3), dy: roundTo(dy, 3) };
  });
}

/**
 * Compute per-node `{ id, dx, dy }` deltas to distribute evenly across axis
 * or enforce exact fixed-gap spacing (`spacingPx !== null`).
 */
export function computeDistributeDeltas(nodes, axis = 'h', spacingPx = null) {
  const isHoriz = axis === 'h' || axis === 'H' || axis === 'x' || axis === 'horizontal';
  const items = Array.isArray(nodes) ? nodes.map(normNodeBounds) : [];
  if (items.length < 2) return items.map((it) => ({ id: it.id, dx: 0, dy: 0 }));

  const sorted = [...items].sort((a, b) => (isHoriz ? a.x - b.x : a.y - b.y) || a.id.localeCompare(b.id));
  const deltaMap = new Map();

  if (spacingPx !== null && spacingPx !== undefined && spacingPx !== '' && Number.isFinite(Number(spacingPx))) {
    const gap = Number(spacingPx);
    let cursor = isHoriz ? sorted[0].x : sorted[0].y;
    for (const it of sorted) {
      const dx = isHoriz ? cursor - it.x : 0;
      const dy = isHoriz ? 0 : cursor - it.y;
      deltaMap.set(it.id, { dx: roundTo(dx, 3), dy: roundTo(dy, 3) });
      cursor += (isHoriz ? it.width : it.height) + gap;
    }
  } else {
    if (sorted.length < 3) {
      return items.map((it) => ({ id: it.id, dx: 0, dy: 0 }));
    }
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalSize = sorted.reduce((acc, it) => acc + (isHoriz ? it.width : it.height), 0);
    const span = isHoriz ? (last.right - first.x) : (last.bottom - first.y);
    const gap = (span - totalSize) / (sorted.length - 1);
    let cursor = isHoriz ? first.x : first.y;
    for (const it of sorted) {
      const dx = isHoriz ? cursor - it.x : 0;
      const dy = isHoriz ? 0 : cursor - it.y;
      deltaMap.set(it.id, { dx: roundTo(dx, 3), dy: roundTo(dy, 3) });
      cursor += (isHoriz ? it.width : it.height) + gap;
    }
  }

  return items.map((it) => {
    const d = deltaMap.get(it.id) || { dx: 0, dy: 0 };
    return { id: it.id, dx: d.dx, dy: d.dy };
  });
}

function optFinite(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Compute per-node `{ id, dx, dy }` deltas for auto-arranging nodes into a row, column, or grid.
 */
export function computeGridArrangeDeltas(nodes, opts = {}) {
  const items = Array.isArray(nodes) ? nodes.map(normNodeBounds) : [];
  if (items.length === 0) return [];
  const mode = opts.mode === 'column' || opts.mode === 'grid' ? opts.mode : 'row';
  const gapX = optFinite(opts.gapX, 32);
  const gapY = optFinite(opts.gapY, 32);
  const union = computeBoundsUnion(items);
  const originX = optFinite(opts.originX, union.x);
  const originY = optFinite(opts.originY, union.y);
  const cols = mode === 'row'
    ? items.length
    : mode === 'column'
      ? 1
      : Math.max(1, Math.min(items.length, Math.round(optFinite(opts.columns, Math.ceil(Math.sqrt(items.length))))));

  const rowCount = Math.ceil(items.length / cols);
  const colWidths = new Array(cols).fill(0);
  const rowHeights = new Array(rowCount).fill(0);

  for (let i = 0; i < items.length; i += 1) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    if (items[i].width > colWidths[c]) colWidths[c] = items[i].width;
    if (items[i].height > rowHeights[r]) rowHeights[r] = items[i].height;
  }

  const colOffsets = [originX];
  for (let c = 1; c < cols; c += 1) {
    colOffsets[c] = colOffsets[c - 1] + colWidths[c - 1] + gapX;
  }
  const rowOffsets = [originY];
  for (let r = 1; r < rowCount; r += 1) {
    rowOffsets[r] = rowOffsets[r - 1] + rowHeights[r - 1] + gapY;
  }

  return items.map((it, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const targetX = colOffsets[c] + (colWidths[c] - it.width) * 0.5;
    const targetY = rowOffsets[r] + (rowHeights[r] - it.height) * 0.5;
    return {
      id: it.id,
      dx: roundTo(targetX - it.x, 3),
      dy: roundTo(targetY - it.y, 3),
    };
  });
}

/**
 * Proportional multi-node transform around a shared pivot.
 * Each item accepts `{ id, x, y, scaleX, scaleY, rotation, bounds? }`.
 * Returns `{ id, x, y, dx, dy, scaleX, scaleY, rotation }` for every node.
 */
export function computeGroupTransform(nodes, transform = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) return [];

  const dx = optFinite(transform.dx, 0);
  const dy = optFinite(transform.dy, 0);
  let sx = optFinite(transform.scaleX, 1);
  let sy = optFinite(transform.scaleY, sx);
  if (transform.preserveAspect) {
    const uni = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    sx = uni;
    sy = uni;
  }
  const rotDeg = optFinite(transform.rotationDeg, 0);
  const rotRad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);

  const union = computeBoundsUnion(list.map((n) => (n.bounds ? { id: n.id, bounds: n.bounds } : { id: n.id, x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0 })));
  const pivotPt = resolvePivotCoords(union, transform.pivot ?? 'MC');

  return list.map((n) => {
    const b = n.bounds ? normNodeBounds({ id: n.id, bounds: n.bounds }) : normNodeBounds(n);
    const baseCx = Number.isFinite(n.bounds?.x) ? b.cx : (Number.isFinite(n.x) ? n.x : b.cx);
    const baseCy = Number.isFinite(n.bounds?.y) ? b.cy : (Number.isFinite(n.y) ? n.y : b.cy);
    const rx = (baseCx - pivotPt.x) * sx;
    const ry = (baseCy - pivotPt.y) * sy;
    const rotX = rx * cos - ry * sin;
    const rotY = rx * sin + ry * cos;
    const nextCx = pivotPt.x + rotX + dx;
    const nextCy = pivotPt.y + rotY + dy;
    const nodeDx = roundTo(nextCx - baseCx, 3);
    const nodeDy = roundTo(nextCy - baseCy, 3);
    const curX = Number.isFinite(n.x) ? n.x : baseCx;
    const curY = Number.isFinite(n.y) ? n.y : baseCy;
    const curSx = Number.isFinite(n.scaleX) ? n.scaleX : 1;
    const curSy = Number.isFinite(n.scaleY) ? n.scaleY : 1;
    const curRot = Number.isFinite(n.rotation) ? n.rotation : 0;
    return {
      id: nfc(n.id),
      x: roundTo(curX + nodeDx, 3),
      y: roundTo(curY + nodeDy, 3),
      dx: nodeDx,
      dy: nodeDy,
      scaleX: roundTo(curSx * sx, 4),
      scaleY: roundTo(curSy * sy, 4),
      rotation: roundTo(curRot + rotDeg, 4),
    };
  });
}

/**
 * Compute deterministic smart-guide snap delta and overlay guide lines during drag.
 */
export function computeSmartGuides(movingBounds, siblingBoundsList = [], guides = null, canvasDims = { width: 1920, height: 1080 }, thresholdPx = 6) {
  const m = normNodeBounds(movingBounds);
  const { width: W, height: H } = normCanvas(canvasDims);
  const thresh = Number.isFinite(Number(thresholdPx)) && Number(thresholdPx) >= 0 ? Number(thresholdPx) : 6;

  const safeX = roundTo((120 / 1920) * W, 2);
  const safeY = roundTo((80 / 1080) * H, 2);
  const rulerY = roundTo((948 / 1080) * H, 2);
  const xTargets = [
    { pos: W * 0.5, kind: 'center', label: 'Center X' },
    { pos: safeX, kind: 'safe', label: 'Safe L' },
    { pos: W - safeX, kind: 'safe', label: 'Safe R' },
  ];
  const yTargets = [
    { pos: H * 0.5, kind: 'center', label: 'Center Y' },
    { pos: safeY, kind: 'safe', label: 'Safe T' },
    { pos: H - safeY, kind: 'safe', label: 'Safe B' },
    { pos: rulerY, kind: 'safe', label: 'Ruler' },
  ];

  // Persistent user guides
  if (guides && Array.isArray(guides.items)) {
    const unit = guides.unit === '%' ? '%' : 'px';
    for (const g of guides.items) {
      if (!g || !Number.isFinite(g.pos)) continue;
      if (g.axis === 'x') {
        const px = unit === '%' ? (g.pos / 100) * W : g.pos;
        xTargets.push({ pos: px, kind: 'guide', label: `${roundTo(g.pos, 1)}${unit}` });
      } else if (g.axis === 'y') {
        const px = unit === '%' ? (g.pos / 100) * H : g.pos;
        yTargets.push({ pos: px, kind: 'guide', label: `${roundTo(g.pos, 1)}${unit}` });
      }
    }
  }

  const siblings = Array.isArray(siblingBoundsList) ? siblingBoundsList.map(normNodeBounds) : [];
  for (const s of siblings) {
    xTargets.push({ pos: s.x, kind: 'edge', label: '' });
    xTargets.push({ pos: s.cx, kind: 'center', label: '' });
    xTargets.push({ pos: s.right, kind: 'edge', label: '' });
    yTargets.push({ pos: s.y, kind: 'edge', label: '' });
    yTargets.push({ pos: s.cy, kind: 'center', label: '' });
    yTargets.push({ pos: s.bottom, kind: 'edge', label: '' });
  }

  let bestX = null;
  const mXs = [m.x, m.cx, m.right];
  for (const mx of mXs) {
    for (const tgt of xTargets) {
      const dist = tgt.pos - mx;
      const abs = Math.abs(dist);
      if (abs <= thresh && (!bestX || abs < bestX.abs)) {
        bestX = { dx: dist, abs, pos: tgt.pos, kind: tgt.kind, label: tgt.label };
      }
    }
  }

  let bestY = null;
  const mYs = [m.y, m.cy, m.bottom];
  for (const my of mYs) {
    for (const tgt of yTargets) {
      const dist = tgt.pos - my;
      const abs = Math.abs(dist);
      if (abs <= thresh && (!bestY || abs < bestY.abs)) {
        bestY = { dy: dist, abs, pos: tgt.pos, kind: tgt.kind, label: tgt.label };
      }
    }
  }

  const lines = [];
  if (bestX) {
    lines.push({
      axis: 'x',
      pos: roundTo(bestX.pos, 2),
      kind: bestX.kind,
      label: bestX.label || `${Math.round(bestX.pos)}px`,
    });
  }
  if (bestY) {
    lines.push({
      axis: 'y',
      pos: roundTo(bestY.pos, 2),
      kind: bestY.kind,
      label: bestY.label || `${Math.round(bestY.pos)}px`,
    });
  }

  // Equal spacing detection (horizontal & vertical nearest gaps)
  const dxSnap = bestX ? roundTo(bestX.dx, 3) : 0;
  const dySnap = bestY ? roundTo(bestY.dy, 3) : 0;
  const snappedM = {
    x: m.x + dxSnap,
    right: m.right + dxSnap,
    y: m.y + dySnap,
    bottom: m.bottom + dySnap,
    cy: m.cy + dySnap,
    cx: m.cx + dxSnap,
  };

  let nearestLeft = null;
  let nearestRight = null;
  for (const s of siblings) {
    const vOverlap = Math.min(snappedM.bottom, s.bottom) > Math.max(snappedM.y, s.y);
    if (!vOverlap) continue;
    if (s.right <= snappedM.x) {
      const gap = snappedM.x - s.right;
      if (!nearestLeft || gap < nearestLeft.gap) nearestLeft = { gap, from: s.right, to: snappedM.x, y: snappedM.cy };
    } else if (s.x >= snappedM.right) {
      const gap = s.x - snappedM.right;
      if (!nearestRight || gap < nearestRight.gap) nearestRight = { gap, from: snappedM.right, to: s.x, y: snappedM.cy };
    }
  }
  if (nearestLeft && nearestRight && Math.abs(nearestLeft.gap - nearestRight.gap) <= thresh) {
    const label = `${Math.round(nearestLeft.gap)}px`;
    lines.push({
      axis: 'h-gap',
      pos: roundTo(nearestLeft.y, 2),
      from: roundTo(nearestLeft.from, 2),
      to: roundTo(nearestLeft.to, 2),
      kind: 'spacing',
      label,
    });
    lines.push({
      axis: 'h-gap',
      pos: roundTo(nearestRight.y, 2),
      from: roundTo(nearestRight.from, 2),
      to: roundTo(nearestRight.to, 2),
      kind: 'spacing',
      label,
    });
  }

  let nearestTop = null;
  let nearestBottom = null;
  for (const s of siblings) {
    const hOverlap = Math.min(snappedM.right, s.right) > Math.max(snappedM.x, s.x);
    if (!hOverlap) continue;
    if (s.bottom <= snappedM.y) {
      const gap = snappedM.y - s.bottom;
      if (!nearestTop || gap < nearestTop.gap) nearestTop = { gap, from: s.bottom, to: snappedM.y, x: snappedM.cx };
    } else if (s.y >= snappedM.bottom) {
      const gap = s.y - snappedM.bottom;
      if (!nearestBottom || gap < nearestBottom.gap) nearestBottom = { gap, from: snappedM.bottom, to: s.y, x: snappedM.cx };
    }
  }
  if (nearestTop && nearestBottom && Math.abs(nearestTop.gap - nearestBottom.gap) <= thresh) {
    const label = `${Math.round(nearestTop.gap)}px`;
    lines.push({
      axis: 'v-gap',
      pos: roundTo(nearestTop.x, 2),
      from: roundTo(nearestTop.from, 2),
      to: roundTo(nearestTop.to, 2),
      kind: 'spacing',
      label,
    });
    lines.push({
      axis: 'v-gap',
      pos: roundTo(nearestBottom.x, 2),
      from: roundTo(nearestBottom.from, 2),
      to: roundTo(nearestBottom.to, 2),
      kind: 'spacing',
      label,
    });
  }

  return { dx: dxSnap, dy: dySnap, lines };
}

/**
 * Compute toggleable Safe Zone & Aspect Crop overlay rectangles in logical canvas pixels.
 */
export function computeSafeZoneRects(canvasDims = { width: 1920, height: 1080 }, safeZones = {}) {
  const { width: W, height: H } = normCanvas(canvasDims);
  const rects = [];

  if (safeZones?.editorial) {
    const padX = Math.round((120 / 1920) * W);
    const padY = Math.round((80 / 1080) * H);
    rects.push({
      id: 'editorial',
      label: `Editorial ${padX}×${padY}`,
      x: padX,
      y: padY,
      width: Math.max(0, W - padX * 2),
      height: Math.max(0, H - padY * 2),
    });
  }
  if (safeZones?.titleSafe) {
    const w = roundTo(W * 0.9, 2);
    const h = roundTo(H * 0.9, 2);
    rects.push({
      id: 'titleSafe',
      label: 'Title Safe 90%',
      x: roundTo((W - w) * 0.5, 2),
      y: roundTo((H - h) * 0.5, 2),
      width: w,
      height: h,
    });
  }
  if (safeZones?.actionSafe) {
    const w = roundTo(W * 0.93, 2);
    const h = roundTo(H * 0.93, 2);
    rects.push({
      id: 'actionSafe',
      label: 'Action Safe 93%',
      x: roundTo((W - w) * 0.5, 2),
      y: roundTo((H - h) * 0.5, 2),
      width: w,
      height: h,
    });
  }
  if (safeZones?.rulerReserve) {
    const rulerY = roundTo((948 / 1080) * H, 2);
    rects.push({
      id: 'rulerReserve',
      label: `Timeline Ruler y≤${Math.round(rulerY)}`,
      x: 0,
      y: rulerY,
      width: W,
      height: roundTo(Math.max(0, H - rulerY), 2),
      isKeepOut: true,
    });
  }

  let cropMask = null;
  const aspect = ASPECT_CROP_PRESETS.includes(safeZones?.aspectCrop) ? safeZones.aspectCrop : 'none';
  if (aspect !== 'none') {
    const ratios = {
      '16:9': 16 / 9,
      '9:16': 9 / 16,
      '1:1': 1,
      '4:5': 4 / 5,
    };
    const targetRatio = ratios[aspect];
    const canvasRatio = W / H;
    let cw = W;
    let ch = H;
    if (targetRatio < canvasRatio) {
      cw = roundTo(H * targetRatio, 2);
      ch = H;
    } else {
      cw = W;
      ch = roundTo(W / targetRatio, 2);
    }
    cropMask = {
      aspect,
      x: roundTo((W - cw) * 0.5, 2),
      y: roundTo((H - ch) * 0.5, 2),
      width: cw,
      height: ch,
    };
  }

  return { rects, cropMask };
}

/**
 * Compute reusable layout grid guide lines in logical canvas pixels.
 */
export function computeLayoutGridLines(canvasDims = { width: 1920, height: 1080 }, preset = 'none', gridStep = 0) {
  const { width: W, height: H } = normCanvas(canvasDims);
  const lines = [];

  if (preset === 'thirds') {
    lines.push({ axis: 'x', pos: roundTo(W / 3, 2), kind: 'thirds' });
    lines.push({ axis: 'x', pos: roundTo((W * 2) / 3, 2), kind: 'thirds' });
    lines.push({ axis: 'y', pos: roundTo(H / 3, 2), kind: 'thirds' });
    lines.push({ axis: 'y', pos: roundTo((H * 2) / 3, 2), kind: 'thirds' });
  } else if (preset === 'golden') {
    const g = 1 / PHI;
    lines.push({ axis: 'x', pos: roundTo(W * (1 - g), 2), kind: 'golden' });
    lines.push({ axis: 'x', pos: roundTo(W * g, 2), kind: 'golden' });
    lines.push({ axis: 'y', pos: roundTo(H * (1 - g), 2), kind: 'golden' });
    lines.push({ axis: 'y', pos: roundTo(H * g, 2), kind: 'golden' });
  } else if (preset === 'columns12') {
    const marginX = roundTo((120 / 1920) * W, 2);
    const usableW = W - marginX * 2;
    const colW = usableW / 12;
    for (let i = 0; i <= 12; i += 1) {
      lines.push({ axis: 'x', pos: roundTo(marginX + colW * i, 2), kind: 'column' });
    }
  } else if (preset === 'split50') {
    lines.push({ axis: 'x', pos: roundTo(W * 0.5, 2), kind: 'split' });
    lines.push({ axis: 'y', pos: roundTo(H * 0.5, 2), kind: 'split' });
  } else if (preset === 'split6040') {
    lines.push({ axis: 'x', pos: roundTo(W * 0.6, 2), kind: 'split' });
    lines.push({ axis: 'y', pos: roundTo(H * 0.5, 2), kind: 'split' });
  } else if (preset === 'mathStage') {
    lines.push({ axis: 'x', pos: roundTo(W * 0.5, 2), kind: 'center' });
    lines.push({ axis: 'x', pos: roundTo((120 / 1920) * W, 2), kind: 'safe' });
    lines.push({ axis: 'x', pos: roundTo(W - (120 / 1920) * W, 2), kind: 'safe' });
    lines.push({ axis: 'y', pos: roundTo((160 / 1080) * H, 2), kind: 'header' });
    lines.push({ axis: 'y', pos: roundTo((948 / 1080) * H, 2), kind: 'ruler' });
  }

  if (Number.isFinite(Number(gridStep)) && Number(gridStep) >= 8) {
    const step = Math.round(Number(gridStep));
    for (let x = step; x < W; x += step) {
      lines.push({ axis: 'x', pos: x, kind: 'grid' });
    }
    for (let y = step; y < H; y += step) {
      lines.push({ axis: 'y', pos: y, kind: 'grid' });
    }
  }

  return lines;
}

/**
 * Pure browser-safe applier syncing persisted `.workspace.json` (`nodeStates` hidden/zOrder
 * and group `hidden` inheritance) onto a Stage deterministically for Studio <-> Headless parity.
 * Zero `node:*` imports, idempotent across repeated invocations.
 */
export function applyWorkspaceSidecar(stage, workspaceDoc) {
  if (!stage || !workspaceDoc || typeof workspaceDoc !== 'object') {
    return { appliedCount: 0, hiddenCount: 0, zOrderCount: 0 };
  }
  const validated = validateWorkspaceSidecar(workspaceDoc);
  const groups = Array.isArray(validated.groups) ? validated.groups : [];
  const nodeStates = validated.nodeStates || {};
  const groupById = new Map();
  for (const g of groups) {
    groupById.set(g.id, g);
  }

  const isAncestorHidden = (parentGroupId) => {
    const seen = new Set();
    let cur = parentGroupId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const grp = groupById.get(cur);
      if (!grp) break;
      if (grp.hidden) return true;
      cur = grp.parentGroupId;
    }
    return false;
  };

  const hiddenByGroupSet = new Set();
  for (const g of groups) {
    if (!g.hidden && !isAncestorHidden(g.parentGroupId)) continue;
    for (const memberId of g.memberNodeIds || []) {
      hiddenByGroupSet.add(nfc(memberId));
    }
  }

  const visited = new WeakSet();
  let appliedCount = 0;
  let hiddenCount = 0;
  let zOrderCount = 0;

  const walk = (node) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    const id = nfc(node.id || node.meta?.fremion?.nodeId).trim();
    if (id && !RESERVED_NODE_IDS.has(id)) {
      if (!Object.hasOwn(node, '_fmWorkspaceBaseVisible')) {
        Object.defineProperty(node, '_fmWorkspaceBaseVisible', {
          value: node.visible !== false,
          writable: true,
          enumerable: false,
          configurable: true,
        });
      }
      const st = Object.hasOwn(nodeStates, id) ? nodeStates[id] : null;
      const hidden = Boolean(st?.hidden) || hiddenByGroupSet.has(id);
      const deletedByContent = Array.isArray(node._updaters) && node._updaters.some((u) => u?.id === '__fm_content_deleted');
      if (deletedByContent) {
        node.visible = false;
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.visible = false;
        }
        if (node._domElement?.style) node._domElement.style.display = 'none';
      } else {
        const nextVisible = hidden ? false : Boolean(node._fmWorkspaceBaseVisible);
        if (node.visible !== nextVisible) {
          node.visible = nextVisible;
        }
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.visible = nextVisible;
        }
        if (hidden) {
          if (typeof node.addUpdater === 'function') {
            node.addUpdater((n) => { n.visible = false; }, { priority: 1e9, id: '__fm_workspace_hidden' });
          }
          if (node._domElement?.style) node._domElement.style.display = 'none';
        } else {
          if (typeof node.removeUpdater === 'function') {
            node.removeUpdater('__fm_workspace_hidden');
          }
          if (node._domElement?.style && node._domElement.style.display === 'none') {
            node._domElement.style.display = '';
          }
        }
      }
      if (!Object.hasOwn(node, '_fmWorkspaceBaseZIndex')) {
        Object.defineProperty(node, '_fmWorkspaceBaseZIndex', {
          value: Number.isFinite(node.zIndex) ? node.zIndex : 0,
          writable: true,
          enumerable: false,
          configurable: true,
        });
      }
      if (hidden) hiddenCount += 1;
      if (st && Number.isFinite(st.zOrder)) {
        node.zIndex = st.zOrder;
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.zIndex = st.zOrder;
        }
        zOrderCount += 1;
      } else {
        const baseZ = Number.isFinite(node._fmWorkspaceBaseZIndex) ? node._fmWorkspaceBaseZIndex : 0;
        node.zIndex = baseZ;
        if (node._initialState && typeof node._initialState === 'object') {
          node._initialState.zIndex = baseZ;
        }
      }
      if (hidden || (st && Number.isFinite(st.zOrder))) {
        appliedCount += 1;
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
  return { appliedCount, hiddenCount, zOrderCount };
}

export default {
  WORKSPACE_SCHEMA,
  ALLOWED_WORKSPACE_TOP_KEYS,
  LAYOUT_GRID_PRESETS,
  ASPECT_CROP_PRESETS,
  PIVOT_PRESETS,
  GUIDE_UNITS,
  ALIGN_OPS,
  ALIGN_TARGET_MODES,
  createDefaultWorkspaceSidecar,
  cloneWorkspaceSidecar,
  hasGroupCycle,
  validateWorkspaceSidecar,
  mergeWorkspacePatch,
  applyWorkspaceSidecar,
  computeBoundsUnion,
  resolvePivotCoords,
  computeAlignDeltas,
  computeDistributeDeltas,
  computeGridArrangeDeltas,
  computeGroupTransform,
  computeSmartGuides,
  computeSafeZoneRects,
  computeLayoutGridLines,
};
