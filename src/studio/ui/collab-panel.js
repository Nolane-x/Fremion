/**
 * Fremion Browser Studio v7 — Human + AI Co-Creation Panel (`W10-M3`, `ADR-045`)
 *
 * Pure browser ESM, zero external URLs, deterministic monotonic timing, bundled fonts only,
 * zero unsafe DOM sinks (strictly `document.createElement` + `textContent`).
 *
 * Features:
 * - Live Presence Strip (synced with top-bar `#collab-presence-pill`) & Jump-to-Frame
 * - Debounced human presence updates via `performance.now()` + `requestAnimationFrame`
 * - 1-Click Copy MCP Config button with accessible copyable `<pre>` fallback popover
 * - 4 Accessible Sub-Tabs (`Proposals`, `Pins`, `Thread`, `History`)
 * - Structured Before -> After Property Diff Table + Live Stage Preview / Approve / Reject
 * - Interactive Canvas Review Pin Overlay (`#pin-overlay`, `P` mode) & Timeline Pin Dots
 * - Shared Human <-> AI Thread (`Ctrl+Enter` send) & Server History Drawer
 */

import { mulMatrix, transformPoint } from '/src/index.js';

const PIN_NEARBY_WINDOW = 15;
const PRESENCE_DEBOUNCE_MS = 220;
const PIN_CATEGORIES = Object.freeze(['layout', 'timing', 'math', 'audio', 'style', 'general']);
const SUB_TAB_IDS = Object.freeze(['proposals', 'pins', 'thread', 'history']);
const CONTAINER_SKIP_TYPES = new Set([
  'Group',
  'RiemannGroup',
  'ShutterMotionBlur',
  'Stack',
  'FlexRow',
  'FlexCol',
  'TimelineRuler',
]);
const PROPOSAL_STATUS_SET = new Set(['pending', 'approved', 'rejected', 'superseded']);
const PROPOSAL_TARGET_SET = new Set(['layout', 'timings', 'annotation']);
const ANNOTATION_STATUS_SET = new Set(['open', 'in_progress', 'resolved']);
const PIN_CATEGORY_SET = new Set(PIN_CATEGORIES);
const PRESENCE_STATUS_SET = new Set(['idle', 'inspecting', 'proposing', 'editing', 'rendering']);
const ROLE_SET = new Set(['human', 'agent', 'system']);
const FORBIDDEN_PATCH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && !FORBIDDEN_PATCH_KEYS.has(key) && Object.hasOwn(obj, key)
    ? obj[key]
    : undefined;
}

function safeProposalStatus(val) {
  const s = nfc(val).trim();
  return PROPOSAL_STATUS_SET.has(s) ? s : 'pending';
}

function safeProposalTarget(val) {
  const s = nfc(val).trim();
  return PROPOSAL_TARGET_SET.has(s) ? s : 'layout';
}

function safeAnnotationStatus(val) {
  const s = nfc(val).trim();
  return ANNOTATION_STATUS_SET.has(s) ? s : 'open';
}

function safePinCategory(val) {
  const s = nfc(val).trim();
  return PIN_CATEGORY_SET.has(s) ? s : 'general';
}

function safePresenceStatus(val) {
  const s = nfc(val).trim();
  return PRESENCE_STATUS_SET.has(s) ? s : 'idle';
}

function safeRole(val) {
  const s = nfc(val).trim();
  return ROLE_SET.has(s) ? s : 'human';
}

function isNodeHudAnchored(node, stage) {
  if (!node) return false;
  if (node._isHud === true) return true;
  if (stage?.hud && node.parent === stage.hud) return true;
  let cur = node;
  let guard = 0;
  while (cur && guard++ < 64) {
    if (cur === stage?.hud || cur._isHud === true) return true;
    cur = cur.parent ?? null;
  }
  if (typeof node.getEffectiveParallax === 'function' && node.getEffectiveParallax() === 0) {
    return true;
  }
  return false;
}

const MCP_CONFIG_SNIPPET = `${JSON.stringify({
  mcpServers: {
    'fremion-studio': {
      command: 'node',
      args: ['bin/fremion-mcp.js'],
    },
  },
}, null, 2)}`;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function fmtNum(val, digits = 2) {
  if (val === undefined || val === null) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    const factor = 10 ** digits;
    const rounded = Math.round(val * factor) / factor;
    return String(Object.is(rounded, -0) ? 0 : rounded);
  }
  return nfc(String(val));
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function getOrCreateTabSessionId() {
  const key = 'fremion.studio.humanId';
  try {
    const existing = window.sessionStorage?.getItem(key);
    if (existing && /^[a-zA-Z0-9._-]+$/.test(existing)) {
      return existing;
    }
  } catch {
    // ignore storage errors
  }
  let suffix = 'local';
  try {
    if (typeof window.crypto?.getRandomValues === 'function') {
      const buf = new Uint8Array(4);
      window.crypto.getRandomValues(buf);
      suffix = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    suffix = 'local';
  }
  const id = `human-studio-${suffix}`;
  try {
    window.sessionStorage?.setItem(key, id);
  } catch {
    // ignore storage errors
  }
  return id;
}

function collectNodesById(stage) {
  const map = new Map();
  if (!stage) return map;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const id1 = nfc(node.id).trim();
    const id2 = nfc(node.meta?.fremion?.nodeId).trim();
    if (id1 && !map.has(id1)) map.set(id1, node);
    if (id2 && !map.has(id2)) map.set(id2, node);
    if (node._planeNodes instanceof Map) {
      for (const pn of node._planeNodes.values()) walk(pn);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return map;
}

function findHitNodeInfo(stage, sx, sy, width, height, t) {
  if (!stage || !stage.root) return null;
  const camera = stage.camera;
  const hits = [];
  const visited = new WeakSet();
  let paintOrder = 0;

  const walk = (node, hostMatrix, hostParallax) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    if (node.visible === false || (Number.isFinite(node.opacity) && node.opacity <= 0.01)) {
      return;
    }

    const isRoot = node === stage.root || node === stage.hud;
    const nodeMat = typeof node.getWorldMatrix === 'function'
      ? (hostMatrix ? mulMatrix(hostMatrix, node.getWorldMatrix()) : node.getWorldMatrix())
      : (hostMatrix || [1, 0, 0, 1, node.x ?? 0, node.y ?? 0]);

    const effParallax = Number.isFinite(hostParallax)
      ? hostParallax
      : (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
    const isHud = effParallax === 0 || node.parent === stage.hud || node._isHud === true;

    const typeName = node.constructor?.name || node.type || 'Node';
    const isContainerSkip = CONTAINER_SKIP_TYPES.has(typeName);
    const id = nfc(node.meta?.fremion?.nodeId || node.id || '').trim();
    if (!isRoot && !isContainerSkip && id && typeof node.getLocalBounds === 'function') {
      const parallax = isHud ? 0 : effParallax;
      const camMat = camera && typeof camera.getTransformMatrix === 'function'
        ? camera.getTransformMatrix(width, height, t, parallax)
        : [1, 0, 0, 1, width * 0.5, height * 0.5];
      const screenMat = mulMatrix(camMat, nodeMat);
      let lb = null;
      try {
        lb = node.getLocalBounds(t, camera ? { camera } : null);
      } catch {
        lb = null;
      }
      if (lb && Number.isFinite(lb.width) && Number.isFinite(lb.height) && lb.width > 0 && lb.height > 0) {
        const p1 = transformPoint(screenMat, lb.x, lb.y);
        const p2 = transformPoint(screenMat, lb.x + lb.width, lb.y);
        const p3 = transformPoint(screenMat, lb.x + lb.width, lb.y + lb.height);
        const p4 = transformPoint(screenMat, lb.x, lb.y + lb.height);
        const minX = Math.min(p1.x, p2.x, p3.x, p4.x) - 6;
        const maxX = Math.max(p1.x, p2.x, p3.x, p4.x) + 6;
        const minY = Math.min(p1.y, p2.y, p3.y, p4.y) - 6;
        const maxY = Math.max(p1.y, p2.y, p3.y, p4.y) + 6;
        paintOrder += 1;
        if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
          hits.push({
            id,
            isHud,
            parallax: isHud ? 0 : effParallax,
            area: Math.max(1, (maxX - minX) * (maxY - minY)),
            order: paintOrder,
          });
        }
      }
    }

    if (node._planeNodes instanceof Map) {
      if (Array.isArray(node.planes) && node.planes.length > 0) {
        const sortedPlanes = node.planes
          .slice()
          .sort((a, b) => ((b?.depth ?? 0) - (a?.depth ?? 0)) || ((a?.order ?? 0) - (b?.order ?? 0)));
        for (const planeSpec of sortedPlanes) {
          if (!planeSpec || planeSpec.visible === false || (planeSpec.opacity ?? 1) <= 0.001) continue;
          const pNode = node._planeNodes.get(planeSpec.id);
          if (!pNode) continue;
          let dx = 0;
          let dy = 0;
          if (typeof node._computePlaneParallaxOffset === 'function') {
            const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
            dx = Number.isFinite(off?.dx) ? off.dx : 0;
            dy = Number.isFinite(off?.dy) ? off.dy : 0;
          }
          const px = (Number.isFinite(planeSpec.x) ? planeSpec.x : 0) + dx;
          const py = (Number.isFinite(planeSpec.y) ? planeSpec.y : 0) + dy;
          const nextHostMat = mulMatrix(nodeMat, [1, 0, 0, 1, px, py]);
          walk(pNode, nextHostMat, effParallax);
        }
      } else {
        for (const pNode of node._planeNodes.values()) {
          walk(pNode, nodeMat, effParallax);
        }
      }
    }

    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        walk(ch, hostMatrix, isHud ? 0 : hostParallax);
      }
    }
  };

  walk(stage.root, null, null);
  walk(stage.hud, null, 0);
  if (hits.length === 0) return null;
  // Prefer HUD overlay hits over world hits, then smallest tight box, tie-break by latest paint order
  hits.sort((a, b) => (Number(b.isHud) - Number(a.isHud)) || (a.area - b.area) || (b.order - a.order));
  return hits[0];
}

export function findHitNodeId(stage, sx, sy, width, height, t) {
  return findHitNodeInfo(stage, sx, sy, width, height, t)?.id ?? null;
}

function findWaypointById(sceneCtx, wpId) {
  const id = nfc(wpId).trim();
  const lists = [
    sceneCtx?.spatialWorld?.waypoints,
    sceneCtx?.stage?.meta?.cameraJourney?.waypoints,
    sceneCtx?.stage?.meta?.fremionSpatialWorld?.waypoints,
    sceneCtx?.stage?.meta?.spatialWorld?.waypoints,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const hit = list.find((w) => w && nfc(w.id).trim() === id);
    if (hit) return hit;
  }
  return null;
}

function lookupTimelineMarkerTime(timeline, name) {
  if (!timeline) return undefined;
  const target = nfc(name).trim();
  const markers = timeline.markers;
  if (markers instanceof Map) {
    const val = markers.get(target);
    return typeof val === 'number' ? val : (Number.isFinite(val?.time) ? val.time : undefined);
  }
  if (Array.isArray(markers)) {
    const hit = markers.find((m) => m && nfc(m.name).trim() === target);
    return Number.isFinite(hit?.time) ? hit.time : undefined;
  }
  if (markers && typeof markers === 'object' && Object.hasOwn(markers, target)) {
    const val = markers[target];
    return typeof val === 'number' ? val : (Number.isFinite(val?.time) ? val.time : undefined);
  }
  return undefined;
}

export function buildProposalDiffRows(proposal, { layoutSidecar, baseLayout, stage, timeline, spatialWorld, annotations, t } = {}) {
  const rows = [];
  if (!proposal || typeof proposal !== 'object') return rows;
  const tr = typeof t === 'function' ? t : (k, vars) => {
    if (k === 'collab.diffCurrent') return 'current';
    if (k === 'collab.diffCount') return `${vars?.count ?? 0} items`;
    return k;
  };
  const patch = proposal.patch && typeof proposal.patch === 'object' ? proposal.patch : {};

  if (proposal.target === 'layout') {
    const nodesMap = collectNodesById(stage);
    const refLayout = layoutSidecar && typeof layoutSidecar === 'object' ? layoutSidecar : { nodes: {}, waypoints: {} };
    const patchNodes = patch.nodes && typeof patch.nodes === 'object' ? patch.nodes : {};

    for (const [rawNodeId, props] of Object.entries(patchNodes)) {
      const nodeId = nfc(rawNodeId).trim();
      if (!nodeId || FORBIDDEN_PATCH_KEYS.has(nodeId) || !props || typeof props !== 'object') continue;
      const liveNode = nodesMap.get(nodeId) ?? null;
      const savedNode = ownProp(refLayout.nodes, nodeId) ?? null;
      const baseNode = ownProp(baseLayout?.nodes, nodeId) ?? null;

      for (const [prop, afterVal] of Object.entries(props)) {
        if (FORBIDDEN_PATCH_KEYS.has(prop)) continue;
        if (prop === 'camera3d' && afterVal && typeof afterVal === 'object') {
          for (const [cProp, cAfter] of Object.entries(afterVal)) {
            if (FORBIDDEN_PATCH_KEYS.has(cProp)) continue;
            let beforeVal = ownProp(savedNode?.camera3d, cProp);
            if (beforeVal === undefined) beforeVal = ownProp(liveNode?.camera3d, cProp);
            if (beforeVal === undefined) beforeVal = ownProp(baseNode?.camera3d, cProp);
            rows.push({
              prop: `${nodeId}.camera3d.${cProp}`,
              before: fmtNum(beforeVal),
              after: fmtNum(cAfter),
              changed: !Number.isFinite(beforeVal) || !Number.isFinite(cAfter) || Math.abs(Number(cAfter) - Number(beforeVal)) > 1e-6,
            });
          }
          continue;
        }
        let beforeVal = ownProp(savedNode, prop);
        if (beforeVal === undefined) beforeVal = ownProp(liveNode, prop);
        if (beforeVal === undefined) beforeVal = ownProp(baseNode, prop);
        rows.push({
          prop: `${nodeId}.${prop}`,
          before: fmtNum(beforeVal),
          after: fmtNum(afterVal),
          changed: !Number.isFinite(beforeVal) || !Number.isFinite(afterVal) || Math.abs(Number(afterVal) - Number(beforeVal)) > 1e-6,
        });
      }
    }

    const patchWaypoints = patch.waypoints && typeof patch.waypoints === 'object' ? patch.waypoints : {};
    for (const [rawWpId, props] of Object.entries(patchWaypoints)) {
      const wpId = nfc(rawWpId).trim();
      if (!wpId || FORBIDDEN_PATCH_KEYS.has(wpId) || !props || typeof props !== 'object') continue;
      const liveWp = findWaypointById({ stage, spatialWorld }, wpId);
      const savedWp = ownProp(refLayout.waypoints, wpId) ?? null;
      const baseWp = ownProp(baseLayout?.waypoints, wpId) ?? null;

      for (const [prop, afterVal] of Object.entries(props)) {
        if (FORBIDDEN_PATCH_KEYS.has(prop)) continue;
        let beforeVal = ownProp(savedWp, prop);
        if (beforeVal === undefined) beforeVal = ownProp(liveWp, prop);
        if (beforeVal === undefined) beforeVal = ownProp(baseWp, prop);
        rows.push({
          prop: `wp:${wpId}.${prop}`,
          before: fmtNum(beforeVal),
          after: fmtNum(afterVal),
          changed: !Number.isFinite(beforeVal) || !Number.isFinite(afterVal) || Math.abs(Number(afterVal) - Number(beforeVal)) > 1e-6,
        });
      }
    }
    return rows;
  }

  if (proposal.target === 'timings') {
    const curFps = Number.isFinite(timeline?.fps) ? timeline.fps : (Number.isFinite(stage?.fps) ? stage.fps : undefined);
    if (patch.fps !== undefined) {
      rows.push({
        prop: 'fps',
        before: fmtNum(curFps),
        after: fmtNum(patch.fps),
        changed: !Number.isFinite(curFps) || Math.abs(Number(patch.fps) - Number(curFps)) > 1e-6,
      });
    }
    if (patch.markers !== undefined) {
      const entries = Array.isArray(patch.markers)
        ? patch.markers.map((m) => [nfc(m?.name).trim(), Number(m?.time)])
        : Object.entries(patch.markers || {}).map(([k, v]) => [nfc(k).trim(), typeof v === 'number' ? v : Number(v?.time)]);
      for (const [mName, afterTime] of entries) {
        if (!mName) continue;
        const beforeTime = lookupTimelineMarkerTime(timeline, mName);
        rows.push({
          prop: `marker:${mName}`,
          before: Number.isFinite(beforeTime) ? `${fmtNum(beforeTime, 2)}s` : '—',
          after: Number.isFinite(afterTime) ? `${fmtNum(afterTime, 2)}s` : '—',
          changed: !Number.isFinite(beforeTime) || !Number.isFinite(afterTime) || Math.abs(afterTime - beforeTime) > 1e-6,
        });
      }
    }
    const listFields = [
      ['beats', timeline?.beats],
      ['chapters', timeline?.chapters],
      ['tweens', timeline?.tweens],
      ['voiceTracks', timeline?.voiceTracks],
    ];
    for (const [field, existing] of listFields) {
      if (patch[field] === undefined) continue;
      const afterList = Array.isArray(patch[field]) ? patch[field] : [];
      const beforeList = existing instanceof Map
        ? Array.from(existing.values())
        : (Array.isArray(existing) ? existing : null);
      const afterLen = afterList.length;
      const beforeLen = beforeList !== null ? beforeList.length : null;
      let changed = beforeLen === null || beforeLen !== afterLen;
      if (!changed) {
        try {
          changed = JSON.stringify(beforeList) !== JSON.stringify(afterList);
        } catch {
          changed = true;
        }
      }
      rows.push({
        prop: field,
        before: beforeLen !== null ? tr('collab.diffCount', { count: beforeLen }) : tr('collab.diffCurrent'),
        after: tr('collab.diffCount', { count: afterLen }),
        changed,
      });
    }
    return rows;
  }

  if (proposal.target === 'annotation') {
    const targetId = nfc(patch.annotationId || proposal.annotationId || '').trim();
    const existingAnn = targetId && Array.isArray(annotations)
      ? (annotations.find((a) => a && a.id === targetId) ?? null)
      : null;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'action' || k === 'annotationId') {
        rows.push({
          prop: nfc(k),
          before: '—',
          after: nfc(String(v ?? '')),
          changed: true,
        });
        continue;
      }
      const rawBefore = ownProp(existingAnn, k);
      const beforeStr = rawBefore === undefined || rawBefore === null
        ? '—'
        : (typeof rawBefore === 'number' ? fmtNum(rawBefore) : nfc(String(rawBefore)));
      const afterStr = v === undefined || v === null
        ? '—'
        : (typeof v === 'number' ? fmtNum(v) : nfc(String(v)));
      rows.push({
        prop: nfc(k),
        before: beforeStr,
        after: afterStr,
        changed: beforeStr !== afterStr,
      });
    }
  }
  return rows;
}

export class CollabPanelController {
  constructor(opts = {}) {
    this.rootEl = opts.rootEl ?? null;
    this.presencePillEl = opts.presencePillEl ?? null;
    this.presenceTextEl = opts.presenceTextEl ?? null;
    this.badgeEl = opts.badgeEl ?? null;
    this.pinOverlayEl = opts.pinOverlayEl ?? null;
    this.timelinePinTrackEl = opts.timelinePinTrackEl ?? null;
    this.panelRegistry = opts.panelRegistry ?? null;

    this.t = typeof opts.t === 'function' ? opts.t : (k) => k;
    this.buildHeaders = typeof opts.buildHeaders === 'function' ? opts.buildHeaders : () => ({ 'Content-Type': 'application/json' });
    this.getSceneContext = typeof opts.getSceneContext === 'function' ? opts.getSceneContext : () => ({});

    this.onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : () => {};
    this.onSelectNode = typeof opts.onSelectNode === 'function' ? opts.onSelectNode : () => {};
    this.onPreviewLayout = typeof opts.onPreviewLayout === 'function' ? opts.onPreviewLayout : () => {};
    this.onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    this.onOpenCollabTab = typeof opts.onOpenCollabTab === 'function' ? opts.onOpenCollabTab : () => {};
    this.onSyncHistoryUi = typeof opts.onSyncHistoryUi === 'function' ? opts.onSyncHistoryUi : () => {};
    this.onServerHistoryApplied = typeof opts.onServerHistoryApplied === 'function' ? opts.onServerHistoryApplied : () => {};
    this.onPinModeChanged = typeof opts.onPinModeChanged === 'function' ? opts.onPinModeChanged : () => {};

    this.selfId = getOrCreateTabSessionId();
    this.collabState = null;
    this.activeSubTab = 'proposals';
    this.proposalFilter = 'all';
    this.pinFilter = 'all';
    this.pinMode = false;
    this.previewingProposalId = null;
    this._pendingApprovedLayoutId = null;
    this.focusedPinId = null;
    this._composerState = null;
    this._rejectNotes = new Map();
    this._replyDrafts = new Map();
    this._previewDiffCache = new Map();
    this._sliceSigs = { presence: '', proposals: '', annotations: '', messages: '', history: '' };
    this._lastCanvasPinsSig = '';
    this._stateReqSeq = 0;
    this._presenceSeq = 0;
    this._submittingComposer = false;
    this._submittingThread = false;
    this._pendingProposalActions = new Set();
    this._pendingAnnotationActions = new Set();
    this._pendingHistoryAction = false;
    this._isComposing = false;
    this._dirtyRenderSlices = new Set();
    this._composerEl = null;
    this._composerAnchorEl = null;
    this._pinMarkersLayer = null;
    this._mcpPopoverOpen = false;
    this._mcpPrevFocused = null;
    this._disposed = false;

    this._pendingPresenceRaf = null;
    this._lastPresenceReqMs = 0;
    this._pendingPresenceStatus = 'idle';
    this._pendingPresenceNodeId = null;

    this._dom = {};
    this._ac = new AbortController();

    this._buildDockDom();
    this._buildMcpPopover();
    this._bindOverlayEvents();
    this._registerPanels();
    this.render();
  }

  _registerPanels() {
    if (!this.panelRegistry || typeof this.panelRegistry.register !== 'function') return;
    if (this.rootEl && !this.panelRegistry.get('collab-panel')) {
      this.panelRegistry.register({
        id: 'collab-panel',
        slot: 'right-dock',
        labelKey: 'dock.collab',
        order: 25,
        element: this.rootEl,
      });
    }
    if (this.pinOverlayEl && !this.panelRegistry.get('stage-pin-overlay')) {
      this.panelRegistry.register({
        id: 'stage-pin-overlay',
        slot: 'stage-overlay',
        labelKey: 'aria.pinOverlay',
        order: 20,
        element: this.pinOverlayEl,
      });
    }
  }

  _buildDockDom() {
    if (!this.rootEl) return;
    this.rootEl.textContent = '';

    // 1. Header + compact actions
    const topSection = document.createElement('div');
    topSection.className = 'fm-collab-top';

    const headRow = document.createElement('div');
    headRow.className = 'fm-panel-heading-row';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'fm-panel-heading';
    titleSpan.textContent = this.t('collab.title');

    const headBtns = document.createElement('div');
    headBtns.className = 'fm-collab-head-btns';

    const copyMcpBtn = document.createElement('button');
    copyMcpBtn.id = 'collab-copy-mcp-btn';
    copyMcpBtn.type = 'button';
    copyMcpBtn.className = 'fm-btn fm-btn-xs';
    copyMcpBtn.textContent = this.t('collab.copyMcp');

    const refreshBtn = document.createElement('button');
    refreshBtn.id = 'collab-refresh-btn';
    refreshBtn.type = 'button';
    refreshBtn.className = 'fm-btn fm-btn-xs';
    refreshBtn.textContent = this.t('collab.refresh');

    headBtns.appendChild(copyMcpBtn);
    headBtns.appendChild(refreshBtn);
    headRow.appendChild(titleSpan);
    headRow.appendChild(headBtns);

    // Action row: Pin mode + Auto-Fix QA
    const actionRow = document.createElement('div');
    actionRow.className = 'fm-collab-action-grid';

    const pinModeBtn = document.createElement('button');
    pinModeBtn.id = 'review-pin-mode-btn';
    pinModeBtn.type = 'button';
    pinModeBtn.className = 'fm-btn fm-btn-xs';
    pinModeBtn.setAttribute('aria-pressed', 'false');
    pinModeBtn.textContent = this.t('collab.pinModeShort');

    const autoRepairBtn = document.createElement('button');
    autoRepairBtn.id = 'collab-auto-repair-btn';
    autoRepairBtn.type = 'button';
    autoRepairBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
    autoRepairBtn.textContent = this.t('collab.autoRepair');

    actionRow.appendChild(pinModeBtn);
    actionRow.appendChild(autoRepairBtn);

    // Live presence strip
    const presenceList = document.createElement('div');
    presenceList.id = 'collab-presence-list';
    presenceList.className = 'fm-collab-presence-strip';

    // Hidden compact counts row preserved for layout/inspection parity
    const countsRow = document.createElement('div');
    countsRow.id = 'collab-counts-row';
    countsRow.className = 'fm-collab-counts-mini';
    countsRow.hidden = true;

    // Preview banner (shown only while previewing a pending layout proposal)
    const previewBanner = document.createElement('div');
    previewBanner.id = 'collab-preview-banner';
    previewBanner.className = 'fm-collab-preview-banner';
    previewBanner.hidden = true;
    const previewText = document.createElement('span');
    previewText.className = 'fm-collab-preview-text';
    const previewStopBtn = document.createElement('button');
    previewStopBtn.type = 'button';
    previewStopBtn.className = 'fm-btn fm-btn-xs';
    previewStopBtn.textContent = this.t('collab.previewStopBtn');
    previewBanner.appendChild(previewText);
    previewBanner.appendChild(previewStopBtn);

    topSection.appendChild(headRow);
    topSection.appendChild(actionRow);
    topSection.appendChild(presenceList);
    topSection.appendChild(countsRow);
    topSection.appendChild(previewBanner);

    // 2. Sub-tab bar (accessible role=tablist)
    const subTabList = document.createElement('div');
    subTabList.className = 'fm-collab-subtabs';
    subTabList.setAttribute('role', 'tablist');
    subTabList.setAttribute('aria-label', this.t('collab.subtabsAria'));

    const subTabBtns = {};
    const subTabCounts = {};
    for (const id of SUB_TAB_IDS) {
      const btn = document.createElement('button');
      btn.id = `collab-subtab-${id}`;
      btn.type = 'button';
      btn.className = `fm-collab-subtab${id === this.activeSubTab ? ' is-active' : ''}`;
      btn.dataset.collabSubtab = id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === this.activeSubTab));
      btn.setAttribute('aria-controls', `collab-subpanel-${id}`);
      btn.setAttribute('tabindex', id === this.activeSubTab ? '0' : '-1');

      const lbl = document.createElement('span');
      lbl.textContent = this.t(`collab.subtab.${id}`);
      const cnt = document.createElement('span');
      cnt.className = 'fm-collab-subtab-count';
      cnt.hidden = true;
      cnt.textContent = '0';

      btn.appendChild(lbl);
      btn.appendChild(cnt);
      subTabList.appendChild(btn);
      subTabBtns[id] = { btn, lbl, cnt };
      subTabCounts[id] = cnt;
    }

    // 3. Sub-tab panels container
    const panelsWrap = document.createElement('div');
    panelsWrap.className = 'fm-collab-subpanels';

    // Panel A: Proposals
    const proposalsPanel = document.createElement('div');
    proposalsPanel.id = 'collab-subpanel-proposals';
    proposalsPanel.className = 'fm-collab-subpanel';
    proposalsPanel.setAttribute('role', 'tabpanel');
    proposalsPanel.setAttribute('aria-labelledby', 'collab-subtab-proposals');

    const proposalFilterRow = document.createElement('div');
    proposalFilterRow.className = 'fm-collab-filters';
    const propFilterBtns = {};
    for (const fId of ['all', 'pending', 'decided']) {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = `fm-collab-filter-chip${fId === this.proposalFilter ? ' is-active' : ''}`;
      fBtn.dataset.propFilter = fId;
      fBtn.setAttribute('aria-pressed', String(fId === this.proposalFilter));
      fBtn.textContent = this.t(`collab.filter.${fId}`);
      proposalFilterRow.appendChild(fBtn);
      propFilterBtns[fId] = fBtn;
    }

    const proposalsList = document.createElement('div');
    proposalsList.id = 'collab-proposals-list';
    proposalsList.className = 'fm-collab-list';
    proposalsPanel.appendChild(proposalFilterRow);
    proposalsPanel.appendChild(proposalsList);

    // Panel B: Review Pins
    const pinsPanel = document.createElement('div');
    pinsPanel.id = 'collab-subpanel-pins';
    pinsPanel.className = 'fm-collab-subpanel';
    pinsPanel.setAttribute('role', 'tabpanel');
    pinsPanel.setAttribute('aria-labelledby', 'collab-subtab-pins');
    pinsPanel.hidden = true;

    const pinFilterRow = document.createElement('div');
    pinFilterRow.className = 'fm-collab-filters';
    const pinFilterBtns = {};
    for (const fId of ['all', 'open', 'resolved']) {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = `fm-collab-filter-chip${fId === this.pinFilter ? ' is-active' : ''}`;
      fBtn.dataset.pinFilter = fId;
      fBtn.setAttribute('aria-pressed', String(fId === this.pinFilter));
      fBtn.textContent = this.t(`collab.filter.${fId}`);
      pinFilterRow.appendChild(fBtn);
      pinFilterBtns[fId] = fBtn;
    }

    const pinsList = document.createElement('div');
    pinsList.id = 'collab-pins-list';
    pinsList.className = 'fm-collab-list';
    pinsPanel.appendChild(pinFilterRow);
    pinsPanel.appendChild(pinsList);

    // Panel C: Shared Thread
    const threadPanel = document.createElement('div');
    threadPanel.id = 'collab-subpanel-thread';
    threadPanel.className = 'fm-collab-subpanel fm-collab-thread-panel';
    threadPanel.setAttribute('role', 'tabpanel');
    threadPanel.setAttribute('aria-labelledby', 'collab-subtab-thread');
    threadPanel.hidden = true;

    const messagesList = document.createElement('div');
    messagesList.id = 'collab-messages-list';
    messagesList.className = 'fm-collab-list fm-collab-thread-scroll';

    const threadForm = document.createElement('form');
    threadForm.id = 'collab-thread-form';
    threadForm.className = 'fm-collab-thread-form';

    const threadInput = document.createElement('textarea');
    threadInput.id = 'collab-thread-input';
    threadInput.className = 'fm-collab-textarea';
    threadInput.rows = 2;
    threadInput.placeholder = this.t('collab.threadPlaceholder');
    threadInput.setAttribute('aria-label', this.t('collab.subtab.thread'));

    const threadSendRow = document.createElement('div');
    threadSendRow.className = 'fm-collab-thread-send-row';
    const threadSendBtn = document.createElement('button');
    threadSendBtn.id = 'collab-thread-send-btn';
    threadSendBtn.type = 'submit';
    threadSendBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
    threadSendBtn.textContent = this.t('collab.threadSendBtn');
    threadSendRow.appendChild(threadSendBtn);

    threadForm.appendChild(threadInput);
    threadForm.appendChild(threadSendRow);
    threadPanel.appendChild(messagesList);
    threadPanel.appendChild(threadForm);

    // Panel D: History
    const historyPanel = document.createElement('div');
    historyPanel.id = 'collab-subpanel-history';
    historyPanel.className = 'fm-collab-subpanel';
    historyPanel.setAttribute('role', 'tabpanel');
    historyPanel.setAttribute('aria-labelledby', 'collab-subtab-history');
    historyPanel.hidden = true;

    const historyToolbar = document.createElement('div');
    historyToolbar.className = 'fm-collab-history-bar';

    const histUndoBtn = document.createElement('button');
    histUndoBtn.id = 'collab-undo-btn';
    histUndoBtn.type = 'button';
    histUndoBtn.className = 'fm-btn fm-btn-xs';
    histUndoBtn.disabled = true;
    histUndoBtn.textContent = this.t('collab.historyUndo');

    const histRedoBtn = document.createElement('button');
    histRedoBtn.id = 'collab-redo-btn';
    histRedoBtn.type = 'button';
    histRedoBtn.className = 'fm-btn fm-btn-xs';
    histRedoBtn.disabled = true;
    histRedoBtn.textContent = this.t('collab.historyRedo');

    const histCursor = document.createElement('span');
    histCursor.id = 'collab-history-cursor';
    histCursor.className = 'fm-collab-history-cursor';
    histCursor.textContent = '0 / 0';

    historyToolbar.appendChild(histUndoBtn);
    historyToolbar.appendChild(histRedoBtn);
    historyToolbar.appendChild(histCursor);

    const historyList = document.createElement('div');
    historyList.id = 'collab-history-list';
    historyList.className = 'fm-collab-list';
    historyPanel.appendChild(historyToolbar);
    historyPanel.appendChild(historyList);

    panelsWrap.appendChild(proposalsPanel);
    panelsWrap.appendChild(pinsPanel);
    panelsWrap.appendChild(threadPanel);
    panelsWrap.appendChild(historyPanel);

    this.rootEl.appendChild(topSection);
    this.rootEl.appendChild(subTabList);
    this.rootEl.appendChild(panelsWrap);

    this._dom = {
      titleSpan,
      copyMcpBtn,
      refreshBtn,
      pinModeBtn,
      autoRepairBtn,
      presenceList,
      countsRow,
      previewBanner,
      previewText,
      previewStopBtn,
      subTabList,
      subTabBtns,
      subTabCounts,
      panels: {
        proposals: proposalsPanel,
        pins: pinsPanel,
        thread: threadPanel,
        history: historyPanel,
      },
      propFilterBtns,
      pinFilterBtns,
      proposalsList,
      pinsList,
      messagesList,
      threadForm,
      threadInput,
      threadSendBtn,
      histUndoBtn,
      histRedoBtn,
      histCursor,
      historyList,
    };

    const sig = { signal: this._ac.signal };

    copyMcpBtn.addEventListener('click', () => {
      this.copyMcpConfig().catch(() => {});
    }, sig);

    refreshBtn.addEventListener('click', () => {
      this.refreshState().catch(() => {});
    }, sig);

    pinModeBtn.addEventListener('click', () => {
      this.togglePinMode();
    }, sig);

    autoRepairBtn.addEventListener('click', () => {
      this.requestAutoRepair().catch(() => {});
    }, sig);

    previewStopBtn.addEventListener('click', () => {
      this.clearPreview();
    }, sig);

    subTabList.addEventListener('click', (ev) => {
      const tabBtn = ev.target?.closest?.('[data-collab-subtab]');
      if (tabBtn) this.setSubTab(tabBtn.dataset.collabSubtab);
    }, sig);

    subTabList.addEventListener('keydown', (ev) => {
      const curIdx = SUB_TAB_IDS.indexOf(this.activeSubTab);
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % SUB_TAB_IDS.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + SUB_TAB_IDS.length) % SUB_TAB_IDS.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = SUB_TAB_IDS.length - 1;
      else return;
      ev.preventDefault();
      ev.stopPropagation();
      const nextId = SUB_TAB_IDS[nextIdx];
      this.setSubTab(nextId);
      this._dom.subTabBtns[nextId]?.btn?.focus();
    }, sig);

    proposalFilterRow.addEventListener('click', (ev) => {
      const fBtn = ev.target?.closest?.('[data-prop-filter]');
      if (!fBtn) return;
      this.proposalFilter = fBtn.dataset.propFilter;
      for (const [k, el] of Object.entries(propFilterBtns)) {
        const act = k === this.proposalFilter;
        el.classList.toggle('is-active', act);
        el.setAttribute('aria-pressed', String(act));
      }
      this._renderProposals();
    }, sig);

    pinFilterRow.addEventListener('click', (ev) => {
      const fBtn = ev.target?.closest?.('[data-pin-filter]');
      if (!fBtn) return;
      this.pinFilter = fBtn.dataset.pinFilter;
      for (const [k, el] of Object.entries(pinFilterBtns)) {
        const act = k === this.pinFilter;
        el.classList.toggle('is-active', act);
        el.setAttribute('aria-pressed', String(act));
      }
      this._renderPins();
    }, sig);

    threadForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this._submitThreadMessage().catch(() => {});
    }, sig);

    threadInput.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        this._submitThreadMessage().catch(() => {});
      }
    }, sig);

    histUndoBtn.addEventListener('click', () => {
      this.performServerUndo().catch(() => {});
    }, sig);

    histRedoBtn.addEventListener('click', () => {
      this.performServerRedo().catch(() => {});
    }, sig);

    this.rootEl.addEventListener('compositionstart', () => {
      this._isComposing = true;
    }, sig);

    this.rootEl.addEventListener('compositionend', () => {
      this._isComposing = false;
      queueMicrotask(() => this._flushDirtySlicesIfIdle());
    }, sig);

    this.rootEl.addEventListener('focusout', () => {
      queueMicrotask(() => this._flushDirtySlicesIfIdle());
    }, sig);
  }

  _isInputActiveIn(containerEl) {
    if (!containerEl) return false;
    const ae = document.activeElement;
    if (!ae || !containerEl.contains(ae)) return false;
    const tag = (ae.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(ae.isContentEditable);
  }

  _flushDirtySlicesIfIdle() {
    if (this._disposed || this._isComposing) return;
    if (this._dirtyRenderSlices.size === 0) return;
    if (this._dirtyRenderSlices.has('proposals') && !this._isInputActiveIn(this._dom.proposalsList)) {
      this._dirtyRenderSlices.delete('proposals');
      this._renderProposals();
    }
    if (this._dirtyRenderSlices.has('pins') && !this._isInputActiveIn(this._dom.pinsList)) {
      this._dirtyRenderSlices.delete('pins');
      this._renderPins();
    }
    if (this._dirtyRenderSlices.has('messages') && !this._isInputActiveIn(this._dom.threadForm)) {
      this._dirtyRenderSlices.delete('messages');
      this._renderThread();
    }
    if (this._dirtyRenderSlices.has('history')) {
      this._dirtyRenderSlices.delete('history');
      this._renderHistory();
    }
  }

  _buildMcpPopover() {
    const backdrop = document.createElement('div');
    backdrop.id = 'collab-mcp-popover';
    backdrop.className = 'fm-mcp-backdrop';
    backdrop.hidden = true;

    const card = document.createElement('div');
    card.className = 'fm-mcp-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', this.t('collab.mcpTitle'));

    const head = document.createElement('div');
    head.className = 'fm-popover-header';
    const title = document.createElement('span');
    title.className = 'fm-panel-heading';
    title.textContent = this.t('collab.mcpTitle');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'fm-btn fm-btn-xs';
    closeBtn.textContent = this.t('collab.mcpClose');
    head.appendChild(title);
    head.appendChild(closeBtn);

    const hint = document.createElement('p');
    hint.className = 'fm-drawer-hint';
    hint.textContent = this.t('collab.mcpHint');

    const entryPathEl = document.createElement('div');
    entryPathEl.id = 'collab-mcp-entry-path';
    entryPathEl.className = 'fm-mcp-entry-path';
    entryPathEl.hidden = true;

    const pre = document.createElement('pre');
    pre.id = 'collab-mcp-pre';
    pre.className = 'fm-mcp-pre';
    pre.setAttribute('tabindex', '0');
    pre.textContent = MCP_CONFIG_SNIPPET;

    const foot = document.createElement('div');
    foot.className = 'fm-mcp-foot';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
    copyBtn.textContent = this.t('collab.mcpCopyAgain');
    foot.appendChild(copyBtn);

    card.appendChild(head);
    card.appendChild(hint);
    card.appendChild(entryPathEl);
    card.appendChild(pre);
    card.appendChild(foot);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const sig = { signal: this._ac.signal };
    closeBtn.addEventListener('click', () => this.closeMcpPopover(), sig);
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) this.closeMcpPopover();
    }, sig);
    backdrop.addEventListener('keydown', (ev) => {
      if (!this._mcpPopoverOpen) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeMcpPopover();
        return;
      }
      if (ev.key !== 'Tab') return;
      const focusables = Array.from(card.querySelectorAll('button:not([disabled]), pre[tabindex="0"], [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey) {
        if (active === first || !card.contains(active)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (active === last || !card.contains(active)) {
        ev.preventDefault();
        first.focus();
      }
    }, sig);
    copyBtn.addEventListener('click', async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(MCP_CONFIG_SNIPPET);
          this.onStatus(this.t('collab.mcpCopied'), false);
          return;
        }
      } catch {
        // select text for manual copy fallback
      }
      this._selectPreText(pre);
      this.onStatus(this.t('collab.mcpSelectHint'), false);
    }, sig);

    this._mcpDom = { backdrop, card, title, closeBtn, hint, entryPathEl, pre, copyBtn };
  }

  _selectPreText(pre) {
    try {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      // ignore selection failures
    }
  }

  _bindOverlayEvents() {
    if (!this.pinOverlayEl) return;
    const sig = { signal: this._ac.signal };
    this.pinOverlayEl.dataset.pinMode = 'false';

    this.pinOverlayEl.addEventListener('compositionstart', () => {
      this._isComposing = true;
    }, sig);

    this.pinOverlayEl.addEventListener('compositionend', () => {
      this._isComposing = false;
      queueMicrotask(() => this._flushDirtySlicesIfIdle());
    }, sig);

    this.pinOverlayEl.addEventListener('click', (ev) => {
      if (!this.pinMode) return;
      if (ev.target !== this.pinOverlayEl) return;
      ev.preventDefault();
      ev.stopPropagation();

      const rect = this.pinOverlayEl.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;

      const ctx = this.getSceneContext();
      const width = ctx.width > 0 ? ctx.width : 1920;
      const height = ctx.height > 0 ? ctx.height : 1080;
      const fps = ctx.fps > 0 ? ctx.fps : 60;
      const frame = Number.isInteger(ctx.currentFrame) ? ctx.currentFrame : 0;
      const t = frame / fps;

      const u = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
      const v = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
      const sx = u * width;
      const sy = v * height;

      const hitInfo = findHitNodeInfo(ctx.stage, sx, sy, width, height, t);
      const isHudHit = Boolean(hitInfo?.isHud);
      const cam = ctx.stage?.camera;
      const world = isHudHit
        ? { x: sx - width * 0.5, y: sy - height * 0.5 }
        : (cam && typeof cam.screenToWorld === 'function'
            ? cam.screenToWorld(sx, sy, width, height, t)
            : { x: sx - width * 0.5, y: sy - height * 0.5 });

      this._composerState = {
        frame,
        timeSec: Number((frame / fps).toFixed(4)),
        worldX: Number(world.x.toFixed(1)),
        worldY: Number(world.y.toFixed(1)),
        pctX: u * 100,
        pctY: v * 100,
        nodeId: hitInfo?.id ?? null,
        parallax: isHudHit ? 0 : (hitInfo?.parallax ?? 1),
        draftCategory: 'layout',
        draftText: '',
      };
      this._lastCanvasPinsSig = '';
      this._destroyComposerDom();
      this.renderCanvasPins();
    }, sig);
  }

  get isMcpPopoverOpen() {
    return Boolean(this._mcpPopoverOpen);
  }

  get isComposerOpen() {
    return Boolean(this._composerState);
  }

  getMcpConfigSnippet() {
    return MCP_CONFIG_SNIPPET;
  }

  async copyMcpConfig() {
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(MCP_CONFIG_SNIPPET);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (copied) {
      this.onStatus(this.t('collab.mcpCopied'), false);
    } else {
      this.openMcpPopover();
    }
    return { copied, snippet: MCP_CONFIG_SNIPPET };
  }

  openMcpPopover() {
    if (!this._mcpDom) return;
    this._mcpPrevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this._mcpPopoverOpen = true;
    const ctx = this.getSceneContext();
    const mcpEntryPath = nfc(this.collabState?.mcpEntryPath || ctx?.mcpEntryPath || '').trim();
    if (this._mcpDom.entryPathEl) {
      this._mcpDom.entryPathEl.textContent = mcpEntryPath;
      this._mcpDom.entryPathEl.hidden = !mcpEntryPath;
    }
    this._mcpDom.backdrop.hidden = false;
    this._mcpDom.pre.focus?.();
    this._selectPreText(this._mcpDom.pre);
  }

  closeMcpPopover() {
    if (!this._mcpDom) return;
    const wasOpen = this._mcpPopoverOpen;
    this._mcpPopoverOpen = false;
    this._mcpDom.backdrop.hidden = true;
    if (wasOpen) {
      const prev = this._mcpPrevFocused;
      this._mcpPrevFocused = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }

  handleEscape() {
    if (this._mcpPopoverOpen) {
      this.closeMcpPopover();
      return true;
    }
    if (this._composerState) {
      this._closeComposer();
      return true;
    }
    if (this.pinMode) {
      this.setPinMode(false);
      return true;
    }
    return false;
  }

  _destroyComposerDom() {
    this._composerEl?.remove();
    this._composerEl = null;
    this._composerAnchorEl?.remove();
    this._composerAnchorEl = null;
  }

  _closeComposer() {
    this._composerState = null;
    this._lastCanvasPinsSig = '';
    this._destroyComposerDom();
    this.renderCanvasPins();
  }

  resetSceneState() {
    if (this.previewingProposalId) {
      this.clearPreview({ silent: true });
    }
    this._stateReqSeq += 1;
    this._presenceSeq += 1;
    this._pendingApprovedLayoutId = null;
    this._submittingComposer = false;
    this._submittingThread = false;
    this._pendingProposalActions.clear();
    this._pendingAnnotationActions.clear();
    this._pendingHistoryAction = false;
    this._isComposing = false;
    this._dirtyRenderSlices.clear();
    this.focusedPinId = null;
    this._composerState = null;
    this._destroyComposerDom();
    this._rejectNotes.clear();
    this._replyDrafts.clear();
    this._previewDiffCache.clear();
    this._pendingPresenceNodeId = null;
    this._pendingPresenceStatus = 'idle';
    this._sliceSigs = { presence: '', proposals: '', annotations: '', messages: '', history: '' };
    this._lastCanvasPinsSig = '';
    if (this.pinMode) {
      this.setPinMode(false);
    }
  }

  setPresence(activePresence) {
    if (!Array.isArray(activePresence)) return;
    this._presenceSeq += 1;
    if (!this.collabState || typeof this.collabState !== 'object') {
      this.collabState = { presence: activePresence, annotations: [], proposals: [], messages: [], history: { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] } };
    } else {
      this.collabState = { ...this.collabState, presence: activePresence };
    }
    const sig = JSON.stringify(activePresence);
    if (sig === this._sliceSigs.presence) return;
    this._sliceSigs.presence = sig;
    this._renderPresencePillAndStrip(activePresence);
  }

  setPinMode(active) {
    const next = Boolean(active);
    this.pinMode = next;
    if (!next) {
      this._composerState = null;
      this._destroyComposerDom();
    }
    if (this._dom.pinModeBtn) {
      this._dom.pinModeBtn.setAttribute('aria-pressed', String(next));
      this._dom.pinModeBtn.classList.toggle('is-active', next);
    }
    if (this.pinOverlayEl) {
      this.pinOverlayEl.dataset.pinMode = next ? 'true' : 'false';
      this.pinOverlayEl.hidden = !next && this._getAnnotations().length === 0;
    }
    this.renderCanvasPins();
    this.onPinModeChanged(next);
  }

  togglePinMode() {
    this.setPinMode(!this.pinMode);
  }

  setSubTab(tabId) {
    const next = SUB_TAB_IDS.includes(tabId) ? tabId : 'proposals';
    this.activeSubTab = next;
    for (const id of SUB_TAB_IDS) {
      const active = id === next;
      const entry = this._dom.subTabBtns?.[id];
      if (entry?.btn) {
        entry.btn.classList.toggle('is-active', active);
        entry.btn.setAttribute('aria-selected', String(active));
        entry.btn.setAttribute('tabindex', active ? '0' : '-1');
      }
      if (this._dom.panels?.[id]) {
        this._dom.panels[id].hidden = !active;
      }
    }
    if (next === 'thread' && this._dom.messagesList) {
      this._dom.messagesList.scrollTop = this._dom.messagesList.scrollHeight;
    }
  }

  setState(nextState) {
    this.collabState = nextState && typeof nextState === 'object' ? nextState : null;
    // Clear preview if the previewed proposal is no longer pending.
    // Only clear silently when we just locally approved that exact layout proposal (sidecar restore imminent);
    // remote reject/supersede/delete/missing MUST restore live Stage nodes!
    if (this.previewingProposalId) {
      const found = this._getProposals().find((p) => p.id === this.previewingProposalId);
      if (!found || found.status !== 'pending') {
        const silent = found?.status === 'approved'
          && found.target === 'layout'
          && this._pendingApprovedLayoutId === found.id;
        this.clearPreview({ silent });
      }
    }
    this.render({ incremental: true });
    this.onSyncHistoryUi(this.getHistory());
  }

  getHistory() {
    const h = this.collabState?.history;
    if (!h || typeof h !== 'object') {
      return { cursor: 0, total: 0, canUndo: false, canRedo: false, entries: [] };
    }
    return h;
  }

  _getAnnotations() {
    return Array.isArray(this.collabState?.annotations) ? this.collabState.annotations : [];
  }

  _getProposals() {
    return Array.isArray(this.collabState?.proposals) ? this.collabState.proposals : [];
  }

  _getMessages() {
    return Array.isArray(this.collabState?.messages) ? this.collabState.messages : [];
  }

  _getPresence() {
    return Array.isArray(this.collabState?.presence) ? this.collabState.presence : [];
  }

  async refreshState() {
    const seq = ++this._stateReqSeq;
    const presenceSeqAtStart = this._presenceSeq;
    try {
      const res = await fetch('/api/collab/state', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      if (this._disposed || seq !== this._stateReqSeq) return null;
      const nextData = (this._presenceSeq > presenceSeqAtStart && Array.isArray(this.collabState?.presence))
        ? { ...data, presence: this.collabState.presence }
        : data;
      this.setState(nextData);
      return nextData;
    } catch {
      return null;
    }
  }

  scheduleHumanPresence({ status = 'idle', activeNodeId = undefined, immediate = false } = {}) {
    if (this._disposed) return;
    this._pendingPresenceStatus = status;
    if (activeNodeId !== undefined) {
      this._pendingPresenceNodeId = activeNodeId;
    }

    if (immediate) {
      if (this._pendingPresenceRaf !== null) {
        cancelAnimationFrame(this._pendingPresenceRaf);
        this._pendingPresenceRaf = null;
      }
      this._sendHumanPresenceNow().catch(() => {});
      return;
    }

    this._lastPresenceReqMs = typeof performance !== 'undefined' ? performance.now() : 0;
    if (this._pendingPresenceRaf !== null) return;

    const tick = () => {
      if (this._disposed) {
        this._pendingPresenceRaf = null;
        return;
      }
      const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
      if (nowMs - this._lastPresenceReqMs >= PRESENCE_DEBOUNCE_MS) {
        this._pendingPresenceRaf = null;
        this._sendHumanPresenceNow().catch(() => {});
        return;
      }
      this._pendingPresenceRaf = requestAnimationFrame(tick);
    };
    this._pendingPresenceRaf = requestAnimationFrame(tick);
  }

  async _sendHumanPresenceNow() {
    if (this._disposed) return;
    const ctx = this.getSceneContext();
    const frame = Number.isInteger(ctx.currentFrame) && ctx.currentFrame >= 0 ? ctx.currentFrame : 0;
    const nodeId = this._pendingPresenceNodeId ?? ctx.selectedNodeId ?? null;
    try {
      await fetch('/api/collab/presence', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          id: this.selfId,
          role: 'human',
          name: 'Studio User',
          activeFrame: frame,
          activeNodeId: nodeId ? nfc(nodeId) : null,
          status: this._pendingPresenceStatus || 'idle',
        }),
      });
    } catch {
      // ignore transient network errors
    }
  }

  onFrameChanged(_frame, { emitPresence = true, renderPins = true } = {}) {
    if (renderPins) {
      this.renderCanvasPins();
    }
    if (emitPresence) {
      this.scheduleHumanPresence({ status: 'inspecting' });
    }
  }

  onSelectionChanged(nodeId) {
    this.scheduleHumanPresence({ status: nodeId ? 'editing' : 'idle', activeNodeId: nodeId || null, immediate: true });
  }

  clearPreview({ silent = false } = {}) {
    if (!this.previewingProposalId) return;
    this._previewDiffCache.delete(this.previewingProposalId);
    if (this._pendingApprovedLayoutId === this.previewingProposalId) {
      this._pendingApprovedLayoutId = null;
    }
    this.previewingProposalId = null;
    this._updatePreviewBanner(null);
    if (!silent) {
      this.onPreviewLayout(null);
    }
    if (this._isComposing || this._isInputActiveIn(this._dom.proposalsList)) {
      this._dirtyRenderSlices.add('proposals');
    } else {
      this._renderProposals();
    }
  }

  togglePreviewProposal(proposal) {
    if (!proposal || proposal.target !== 'layout' || proposal.status !== 'pending') return;
    if (this.previewingProposalId === proposal.id) {
      this.clearPreview();
      return;
    }
    // Capture clean before->after diff rows BEFORE temporarily mutating live stage nodes
    if (this.previewingProposalId) {
      this._previewDiffCache.delete(this.previewingProposalId);
      this.onPreviewLayout(null);
    }
    const ctx = this.getSceneContext();
    this._previewDiffCache.set(proposal.id, buildProposalDiffRows(proposal, {
      layoutSidecar: ctx.layoutSidecar,
      baseLayout: ctx.baseLayoutDefaults,
      stage: ctx.stage,
      timeline: ctx.timeline,
      spatialWorld: ctx.spatialWorld,
      annotations: this._getAnnotations(),
      t: this.t,
    }));
    this.previewingProposalId = proposal.id;
    this._updatePreviewBanner(proposal);
    this.onPreviewLayout(proposal);
    this._renderProposals();
  }

  _updatePreviewBanner(proposal) {
    if (!this._dom.previewBanner) return;
    if (!proposal) {
      this._dom.previewBanner.hidden = true;
      return;
    }
    const textEl = this._dom.previewBanner.querySelector('.fm-collab-preview-text');
    if (textEl) {
      textEl.textContent = this.t('collab.previewBanner', { title: nfc(proposal.title || proposal.id) });
    }
    this._dom.previewBanner.hidden = false;
  }

  async requestAutoRepair() {
    const btn = this._dom.autoRepairBtn;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/collab/auto-repair', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('status.autoRepairFailed', { error: data.error || res.status }), true);
        return;
      }
      await this.refreshState();
      const count = Array.isArray(data.proposals) ? data.proposals.length : 0;
      if (count > 0) this.setSubTab('proposals');
      this.onStatus(this.t('status.autoRepairDone', { count }), false);
    } catch (err) {
      this.onStatus(this.t('status.autoRepairFailed', { error: err?.message || 'error' }), true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  _setProposalCardButtonsDisabled(propId, disabled) {
    const cards = this._dom.proposalsList?.querySelectorAll?.('[data-proposal-id]') || [];
    for (const card of cards) {
      if (card.dataset?.proposalId === propId) {
        for (const btn of card.querySelectorAll('button[data-action="approve-proposal"], button[data-action="reject-proposal"]')) {
          btn.disabled = disabled;
        }
      }
    }
  }

  async _approveProposal(proposal) {
    if (!proposal?.id || this._pendingProposalActions.has(proposal.id)) return;
    this._pendingProposalActions.add(proposal.id);
    this._setProposalCardButtonsDisabled(proposal.id, true);
    try {
      if (proposal.target === 'layout' && this.previewingProposalId === proposal.id) {
        this._pendingApprovedLayoutId = proposal.id;
      }
      const res = await fetch(`/api/collab/proposals/${encodeURIComponent(proposal.id)}/approve`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ decidedBy: { role: 'human', name: 'studio-user' } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (this._pendingApprovedLayoutId === proposal.id) this._pendingApprovedLayoutId = null;
        this.onStatus(this.t('collab.proposalFailed', { error: data.error || res.status }), true);
        return;
      }
      if (this.previewingProposalId === proposal.id) {
        this.clearPreview({ silent: proposal.target === 'layout' });
      }
      this._rejectNotes.delete(proposal.id);
      this._dirtyRenderSlices.delete('proposals');
      await this.refreshState();
      this.onStatus(this.t('collab.proposalApproved', { title: nfc(proposal.title || proposal.id) }), false);
    } catch (err) {
      if (this._pendingApprovedLayoutId === proposal.id) this._pendingApprovedLayoutId = null;
      this.onStatus(this.t('collab.proposalFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._pendingProposalActions.delete(proposal.id);
      this._setProposalCardButtonsDisabled(proposal.id, false);
    }
  }

  async _rejectProposal(proposal, note) {
    if (!proposal?.id || this._pendingProposalActions.has(proposal.id)) return;
    this._pendingProposalActions.add(proposal.id);
    this._setProposalCardButtonsDisabled(proposal.id, true);
    try {
      const payload = { decidedBy: { role: 'human', name: 'studio-user' } };
      const cleanNote = nfc(note || '').trim();
      if (cleanNote) payload.note = cleanNote;

      const res = await fetch(`/api/collab/proposals/${encodeURIComponent(proposal.id)}/reject`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.proposalFailed', { error: data.error || res.status }), true);
        return;
      }
      if (this.previewingProposalId === proposal.id) {
        this.clearPreview();
      }
      this._rejectNotes.delete(proposal.id);
      this._dirtyRenderSlices.delete('proposals');
      await this.refreshState();
      this.onStatus(this.t('collab.proposalRejected', { title: nfc(proposal.title || proposal.id) }), false);
    } catch (err) {
      this.onStatus(this.t('collab.proposalFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._pendingProposalActions.delete(proposal.id);
      this._setProposalCardButtonsDisabled(proposal.id, false);
    }
  }

  async _submitComposerPin(category, text) {
    if (this._submittingComposer) return;
    const comp = this._composerState;
    if (!comp) return;
    const cleanText = nfc(text || '').trim();
    if (!cleanText) return;
    this._submittingComposer = true;
    const saveBtn = this._composerEl?.querySelector('#pin-composer-save-btn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const res = await fetch('/api/collab/annotations', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          author: { role: 'human', name: 'Studio User' },
          frame: comp.frame,
          timeSec: comp.timeSec,
          worldX: comp.worldX,
          worldY: comp.worldY,
          nodeId: comp.nodeId || null,
          category: safePinCategory(category),
          text: cleanText,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.pinSaveFailed', { error: data.error || res.status }), true);
        return;
      }
      this._composerState = null;
      this._lastCanvasPinsSig = '';
      this._destroyComposerDom();
      this.focusedPinId = data.annotation?.id ?? null;
      this.setPinMode(false);
      await this.refreshState();
      const pinNum = this._getPinNumber(data.annotation?.id);
      this.onOpenCollabTab();
      this.setSubTab('pins');
      this.onStatus(this.t('collab.pinSaved', { num: pinNum || '?', frame: comp.frame }), false);
    } catch (err) {
      this.onStatus(this.t('collab.pinSaveFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._submittingComposer = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async _replyAnnotation(annId, rawText, inputEl = null) {
    const replyKey = `${annId}:reply`;
    if (this._pendingAnnotationActions.has(replyKey)) return false;
    const submittedRaw = rawText ?? '';
    const cleanText = nfc(submittedRaw).trim();
    if (!cleanText) return false;
    this._pendingAnnotationActions.add(replyKey);
    try {
      const res = await fetch(`/api/collab/annotations/${encodeURIComponent(annId)}/reply`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          author: { role: 'human', name: 'Studio User' },
          text: cleanText,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.pinSaveFailed', { error: data.error || res.status }), true);
        return false;
      }
      // Clear draft ONLY if user has not modified the input while request was in flight
      const curDraft = this._replyDrafts.get(annId);
      const curInputVal = inputEl?.isConnected ? inputEl.value : curDraft;
      if (curInputVal === submittedRaw || (curDraft === undefined && curInputVal === submittedRaw)) {
        this._replyDrafts.delete(annId);
        if (inputEl?.isConnected) inputEl.value = '';
      }
      this._dirtyRenderSlices.delete('pins');
      await this.refreshState();
      return true;
    } catch (err) {
      this.onStatus(this.t('collab.pinSaveFailed', { error: err?.message || 'error' }), true);
      return false;
    } finally {
      this._pendingAnnotationActions.delete(replyKey);
    }
  }

  async _toggleAnnotationStatus(ann) {
    const key = `${ann.id}:status`;
    if (this._pendingAnnotationActions.has(key)) return;
    this._pendingAnnotationActions.add(key);
    this._setPinCardActionDisabled(ann.id, 'toggle-pin-status', true);
    const nextStatus = ann.status === 'resolved' ? 'open' : 'resolved';
    try {
      const res = await fetch(`/api/collab/annotations/${encodeURIComponent(ann.id)}`, {
        method: 'PATCH',
        headers: this.buildHeaders(),
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        this.onStatus(this.t('collab.pinSaveFailed', { error: data.error || res.status }), true);
        return;
      }
      this._dirtyRenderSlices.delete('pins');
      await this.refreshState();
    } catch (err) {
      this.onStatus(this.t('collab.pinSaveFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._pendingAnnotationActions.delete(key);
      this._setPinCardActionDisabled(ann.id, 'toggle-pin-status', false);
    }
  }

  async _deleteAnnotation(annId) {
    const key = `${annId}:delete`;
    if (this._pendingAnnotationActions.has(key)) return;
    this._pendingAnnotationActions.add(key);
    this._setPinCardActionDisabled(annId, 'delete-pin', true);
    try {
      const res = await fetch(`/api/collab/annotations/${encodeURIComponent(annId)}`, {
        method: 'DELETE',
        headers: this.buildHeaders(),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        this.onStatus(this.t('collab.pinSaveFailed', { error: data.error || res.status }), true);
        return;
      }
      if (this.focusedPinId === annId) this.focusedPinId = null;
      this._replyDrafts.delete(annId);
      this._dirtyRenderSlices.delete('pins');
      await this.refreshState();
    } catch (err) {
      this.onStatus(this.t('collab.pinSaveFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._pendingAnnotationActions.delete(key);
      this._setPinCardActionDisabled(annId, 'delete-pin', false);
    }
  }

  _setPinCardActionDisabled(annId, action, disabled) {
    const cards = this._dom.pinsList?.querySelectorAll?.('[data-annotation-id]') || [];
    for (const card of cards) {
      if (card.dataset?.annotationId === annId) {
        const btn = card.querySelector(`button[data-action="${action}"]`);
        if (btn) btn.disabled = disabled;
      }
    }
  }

  async _submitThreadMessage() {
    if (this._submittingThread) return;
    const input = this._dom.threadInput;
    const submittedRaw = input?.value ?? '';
    const text = nfc(submittedRaw).trim();
    if (!text) return;
    const ctx = this.getSceneContext();
    const refs = {};
    if (Number.isInteger(ctx.currentFrame)) refs.frame = ctx.currentFrame;
    if (ctx.selectedNodeId) refs.nodeId = nfc(ctx.selectedNodeId);

    this._submittingThread = true;
    if (this._dom.threadSendBtn) this._dom.threadSendBtn.disabled = true;
    try {
      const res = await fetch('/api/collab/messages', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          author: { role: 'human', name: 'Studio User' },
          kind: 'chat',
          text,
          refs: Object.keys(refs).length > 0 ? refs : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.threadSendFailed', { error: data.error || res.status }), true);
        return;
      }
      if (input && input.value === submittedRaw) {
        input.value = '';
      }
      this._dirtyRenderSlices.delete('messages');
      await this.refreshState();
      if (this._dom.messagesList) {
        this._dom.messagesList.scrollTop = this._dom.messagesList.scrollHeight;
      }
    } catch (err) {
      this.onStatus(this.t('collab.threadSendFailed', { error: err?.message || 'error' }), true);
    } finally {
      this._submittingThread = false;
      if (this._dom.threadSendBtn) this._dom.threadSendBtn.disabled = false;
    }
  }

  async performServerUndo(opts = {}) {
    if (this._pendingHistoryAction || !this.getHistory().canUndo) return false;
    this._pendingHistoryAction = true;
    this._renderHistoryButtons();
    try {
      const res = await fetch('/api/collab/undo', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.historyFailed', { error: data.error || res.status }), true);
        return false;
      }
      if (this.previewingProposalId) {
        this.clearPreview({ silent: data.entry?.target === 'layout' });
      }
      const historyOpts = { ...opts };
      if (Object.hasOwn(data, 'timingsSidecar')) historyOpts.timingsSidecar = data.timingsSidecar;
      if (Object.hasOwn(data, 'layoutSidecar')) historyOpts.layoutSidecar = data.layoutSidecar;
      if (Object.hasOwn(data, 'contentSidecar')) historyOpts.contentSidecar = data.contentSidecar;
      this.onServerHistoryApplied('undo', data.entry, historyOpts);
      await this.refreshState();
      this.onStatus(this.t('collab.historyUndone', { summary: nfc(data.entry?.summary || '') }), false);
      return true;
    } catch (err) {
      this.onStatus(this.t('collab.historyFailed', { error: err?.message || 'error' }), true);
      return false;
    } finally {
      this._pendingHistoryAction = false;
      this._renderHistoryButtons();
    }
  }

  async performServerRedo(opts = {}) {
    if (this._pendingHistoryAction || !this.getHistory().canRedo) return false;
    this._pendingHistoryAction = true;
    this._renderHistoryButtons();
    try {
      const res = await fetch('/api/collab/redo', {
        method: 'POST',
        headers: this.buildHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.onStatus(this.t('collab.historyFailed', { error: data.error || res.status }), true);
        return false;
      }
      if (this.previewingProposalId) {
        this.clearPreview({ silent: data.entry?.target === 'layout' });
      }
      const historyOpts = { ...opts };
      if (Object.hasOwn(data, 'timingsSidecar')) historyOpts.timingsSidecar = data.timingsSidecar;
      if (Object.hasOwn(data, 'layoutSidecar')) historyOpts.layoutSidecar = data.layoutSidecar;
      if (Object.hasOwn(data, 'contentSidecar')) historyOpts.contentSidecar = data.contentSidecar;
      this.onServerHistoryApplied('redo', data.entry, historyOpts);
      await this.refreshState();
      this.onStatus(this.t('collab.historyRedone', { summary: nfc(data.entry?.summary || '') }), false);
      return true;
    } catch (err) {
      this.onStatus(this.t('collab.historyFailed', { error: err?.message || 'error' }), true);
      return false;
    } finally {
      this._pendingHistoryAction = false;
      this._renderHistoryButtons();
    }
  }

  _renderHistoryButtons() {
    const h = this.getHistory();
    if (this._dom.histUndoBtn) this._dom.histUndoBtn.disabled = this._pendingHistoryAction || !h.canUndo;
    if (this._dom.histRedoBtn) this._dom.histRedoBtn.disabled = this._pendingHistoryAction || !h.canRedo;
  }

  _getPinNumber(annId) {
    const anns = this._getAnnotations();
    const idx = anns.findIndex((a) => a.id === annId);
    return idx >= 0 ? idx + 1 : 0;
  }

  refreshI18n() {
    if (this._dom.titleSpan) this._dom.titleSpan.textContent = this.t('collab.title');
    if (this._dom.copyMcpBtn) this._dom.copyMcpBtn.textContent = this.t('collab.copyMcp');
    if (this._dom.refreshBtn) this._dom.refreshBtn.textContent = this.t('collab.refresh');
    if (this._dom.pinModeBtn) this._dom.pinModeBtn.textContent = this.t('collab.pinModeShort');
    if (this._dom.autoRepairBtn) this._dom.autoRepairBtn.textContent = this.t('collab.autoRepair');
    if (this._dom.previewStopBtn) this._dom.previewStopBtn.textContent = this.t('collab.previewStopBtn');
    if (this._dom.subTabList) this._dom.subTabList.setAttribute('aria-label', this.t('collab.subtabsAria'));
    for (const id of SUB_TAB_IDS) {
      const entry = this._dom.subTabBtns?.[id];
      if (entry?.lbl) entry.lbl.textContent = this.t(`collab.subtab.${id}`);
    }
    for (const [k, el] of Object.entries(this._dom.propFilterBtns || {})) {
      el.textContent = this.t(`collab.filter.${k}`);
    }
    for (const [k, el] of Object.entries(this._dom.pinFilterBtns || {})) {
      el.textContent = this.t(`collab.filter.${k}`);
    }
    if (this._dom.threadInput) {
      this._dom.threadInput.placeholder = this.t('collab.threadPlaceholder');
      this._dom.threadInput.setAttribute('aria-label', this.t('collab.subtab.thread'));
    }
    if (this._dom.threadSendBtn) this._dom.threadSendBtn.textContent = this.t('collab.threadSendBtn');
    if (this._dom.histUndoBtn) this._dom.histUndoBtn.textContent = this.t('collab.historyUndo');
    if (this._dom.histRedoBtn) this._dom.histRedoBtn.textContent = this.t('collab.historyRedo');
    if (this._mcpDom) {
      this._mcpDom.card.setAttribute('aria-label', this.t('collab.mcpTitle'));
      this._mcpDom.title.textContent = this.t('collab.mcpTitle');
      this._mcpDom.closeBtn.textContent = this.t('collab.mcpClose');
      this._mcpDom.hint.textContent = this.t('collab.mcpHint');
      this._mcpDom.copyBtn.textContent = this.t('collab.mcpCopyAgain');
    }
    if (this.previewingProposalId) {
      const prop = this._getProposals().find((p) => p.id === this.previewingProposalId);
      if (prop) this._updatePreviewBanner(prop);
    }
    if (this._composerEl) {
      this._destroyComposerDom();
    }
    this.render({ incremental: false });
  }

  _renderPresencePillAndStrip(presence) {
    // Top-bar presence pill: count remote humans (exclude selfId so solo + 1 AI reads "1 AI")
    if (this.presencePillEl && this.presenceTextEl) {
      const agents = presence.filter((p) => p.role === 'agent').length;
      const otherHumans = presence.filter((p) => p.role === 'human' && p.id !== this.selfId).length;
      let pState = 'solo';
      let label = this.t('presence.solo');
      if (agents > 0) {
        pState = 'agent';
        label = otherHumans > 0
          ? `${otherHumans} ${this.t('presence.human')} · ${agents} ${this.t('presence.ai')}`
          : `${agents} ${this.t('presence.ai')}`;
      } else if (otherHumans > 0) {
        pState = 'active';
        label = `${otherHumans} ${this.t('presence.human')} · ${this.t('presence.online')}`;
      }
      this.presencePillEl.dataset.collabState = pState;
      this.presenceTextEl.textContent = nfc(label);
      this.presencePillEl.title = pState === 'solo'
        ? this.t('presence.idle')
        : nfc(`${label} · ${this.t('dock.collab')}`);
    }
    this._renderPresenceStrip(presence);
  }

  render({ incremental = false } = {}) {
    const presence = this._getPresence();
    const annotations = this._getAnnotations();
    const proposals = this._getProposals();
    const messages = this._getMessages();
    const history = this.getHistory();

    const openPins = annotations.filter((a) => a.status !== 'resolved').length;
    const pendingProps = proposals.filter((p) => p.status === 'pending').length;
    const attentionCount = openPins + pendingProps;

    const presSig = JSON.stringify(presence);
    const propSig = JSON.stringify(proposals);
    const annSig = JSON.stringify(annotations);
    const msgSig = JSON.stringify(messages);
    const histSig = JSON.stringify(history);

    if (!incremental || presSig !== this._sliceSigs.presence) {
      this._sliceSigs.presence = presSig;
      this._renderPresencePillAndStrip(presence);
    }

    if (this.badgeEl) {
      this.badgeEl.textContent = String(attentionCount);
      this.badgeEl.hidden = attentionCount === 0;
    }

    // Sub-tab count badges
    const setCountBadge = (id, count) => {
      const el = this._dom.subTabCounts?.[id];
      if (!el) return;
      el.textContent = String(count);
      el.hidden = count === 0;
    };
    setCountBadge('proposals', pendingProps);
    setCountBadge('pins', openPins);
    setCountBadge('thread', messages.length);
    setCountBadge('history', history.total || 0);

    if (!incremental || propSig !== this._sliceSigs.proposals) {
      this._sliceSigs.proposals = propSig;
      if (incremental && (this._isComposing || this._isInputActiveIn(this._dom.proposalsList))) {
        this._dirtyRenderSlices.add('proposals');
      } else {
        this._dirtyRenderSlices.delete('proposals');
        this._renderProposals();
      }
    }
    if (!incremental || annSig !== this._sliceSigs.annotations) {
      this._sliceSigs.annotations = annSig;
      if (incremental && (this._isComposing || this._isInputActiveIn(this._dom.pinsList))) {
        this._dirtyRenderSlices.add('pins');
      } else {
        this._dirtyRenderSlices.delete('pins');
        this._renderPins();
      }
      this._lastCanvasPinsSig = '';
      this.renderCanvasPins();
      this.renderTimelinePins();
    }
    if (!incremental || msgSig !== this._sliceSigs.messages) {
      this._sliceSigs.messages = msgSig;
      if (incremental && this._isComposing && this._isInputActiveIn(this._dom.threadForm)) {
        this._dirtyRenderSlices.add('messages');
      } else {
        this._dirtyRenderSlices.delete('messages');
        this._renderThread();
      }
    }
    if (!incremental || histSig !== this._sliceSigs.history) {
      this._sliceSigs.history = histSig;
      this._dirtyRenderSlices.delete('history');
      this._renderHistory();
    }
  }

  _renderPresenceStrip(presence) {
    const el = this._dom.presenceList;
    if (!el) return;
    el.textContent = '';

    if (presence.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-collab-presence-empty';
      empty.textContent = this.t('collab.noPresence');
      el.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const p of presence) {
      const isAgent = p.role === 'agent';
      const isSelf = p.id === this.selfId;
      const frame = Number.isInteger(p.activeFrame) && p.activeFrame >= 0 ? p.activeFrame : 0;

      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `fm-presence-chip is-${isAgent ? 'agent' : 'human'}${isSelf ? ' is-self' : ''}`;
      chip.dataset.presenceId = nfc(p.id);
      chip.dataset.presenceRole = isAgent ? 'agent' : 'human';
      chip.dataset.presenceFrame = String(frame);
      chip.title = this.t('collab.presenceJump', { frame });

      const dot = document.createElement('span');
      dot.className = 'fm-presence-chip-dot';
      dot.setAttribute('aria-hidden', 'true');

      const name = document.createElement('span');
      name.className = 'fm-presence-chip-name';
      name.textContent = isSelf ? `${nfc(p.name)} (${this.t('collab.presenceYou')})` : nfc(p.name);

      const status = document.createElement('span');
      status.className = 'fm-presence-chip-status';
      status.textContent = this.t(`collab.presenceStatus.${safePresenceStatus(p.status)}`);

      const fBadge = document.createElement('span');
      fBadge.className = 'fm-presence-chip-frame';
      fBadge.textContent = `f${frame}`;

      chip.appendChild(dot);
      chip.appendChild(name);
      chip.appendChild(status);
      chip.appendChild(fBadge);

      if (p.activeNodeId) {
        const nodeTag = document.createElement('span');
        nodeTag.className = 'fm-presence-chip-node';
        nodeTag.textContent = nfc(p.activeNodeId);
        chip.appendChild(nodeTag);
      }

      chip.addEventListener('click', () => {
        this.onSeek(frame);
        if (p.activeNodeId) {
          this.onSelectNode(nfc(p.activeNodeId));
        }
      });

      frag.appendChild(chip);
    }
    el.appendChild(frag);
  }

  _renderProposals() {
    const list = this._dom.proposalsList;
    if (!list) return;
    const prevActive = document.activeElement;
    let restoreNotePropId = null;
    let restoreSelStart = null;
    let restoreSelEnd = null;
    if (prevActive && list.contains(prevActive) && prevActive.classList?.contains('fm-proposal-note-input')) {
      restoreNotePropId = prevActive.closest?.('[data-proposal-id]')?.dataset?.proposalId ?? null;
      restoreSelStart = prevActive.selectionStart;
      restoreSelEnd = prevActive.selectionEnd;
    }
    list.textContent = '';

    const all = this._getProposals();
    if (all.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.noProposals');
      list.appendChild(empty);
      return;
    }

    const filtered = all.filter((p) => {
      if (this.proposalFilter === 'pending') return p.status === 'pending';
      if (this.proposalFilter === 'decided') return p.status !== 'pending';
      return true;
    }).slice().reverse();

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.noProposalsFiltered');
      list.appendChild(empty);
      return;
    }

    const ctx = this.getSceneContext();
    const frag = document.createDocumentFragment();
    for (const prop of filtered) {
      const propStatus = safeProposalStatus(prop.status);
      const propTarget = safeProposalTarget(prop.target);
      const isPending = propStatus === 'pending';
      const isActionBusy = this._pendingProposalActions.has(prop.id);
      const isPreviewing = this.previewingProposalId === prop.id;
      const isAgent = prop.author?.role === 'agent';

      const card = document.createElement('article');
      card.className = `fm-collab-card fm-proposal-card is-${propStatus}${isPreviewing ? ' is-previewing' : ''}`;
      card.dataset.proposalId = nfc(prop.id);
      card.dataset.proposalStatus = propStatus;

      const head = document.createElement('div');
      head.className = 'fm-collab-card-head';

      const badges = document.createElement('div');
      badges.className = 'fm-collab-badges';

      const roleBadge = document.createElement('span');
      roleBadge.className = `fm-collab-role is-${isAgent ? 'agent' : 'human'}`;
      roleBadge.textContent = isAgent ? this.t('presence.ai') : this.t('presence.human');

      const targetBadge = document.createElement('span');
      targetBadge.className = 'fm-collab-tag';
      targetBadge.textContent = this.t(`collab.target.${propTarget}`);

      badges.appendChild(roleBadge);
      badges.appendChild(targetBadge);

      const statusBadge = document.createElement('span');
      statusBadge.className = `fm-collab-status is-${propStatus}`;
      statusBadge.textContent = this.t(`collab.status.${propStatus}`);

      head.appendChild(badges);
      head.appendChild(statusBadge);
      card.appendChild(head);

      const title = document.createElement('div');
      title.className = 'fm-proposal-title';
      title.textContent = nfc(prop.title || prop.id);
      card.appendChild(title);

      if (prop.rationale) {
        const rationale = document.createElement('div');
        rationale.className = 'fm-proposal-rationale';
        rationale.textContent = nfc(prop.rationale);
        card.appendChild(rationale);
      }

      // Structured Before -> After Diff Table (use cached pre-preview rows while previewing)
      const diffRows = (isPreviewing && this._previewDiffCache.has(prop.id))
        ? this._previewDiffCache.get(prop.id)
        : buildProposalDiffRows(prop, {
            layoutSidecar: ctx.layoutSidecar,
            baseLayout: ctx.baseLayoutDefaults,
            stage: ctx.stage,
            timeline: ctx.timeline,
            spatialWorld: ctx.spatialWorld,
            annotations: this._getAnnotations(),
            t: this.t,
          });
      if (diffRows.length > 0) {
        const table = document.createElement('table');
        table.className = 'fm-diff-table';
        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (const key of ['collab.diffProp', 'collab.diffBefore', 'collab.diffAfter']) {
          const th = document.createElement('th');
          th.textContent = this.t(key);
          htr.appendChild(th);
        }
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const row of diffRows) {
          const tr = document.createElement('tr');
          const tdProp = document.createElement('td');
          tdProp.className = 'fm-diff-prop';
          tdProp.textContent = row.prop;
          const tdBefore = document.createElement('td');
          tdBefore.className = 'fm-diff-before';
          tdBefore.textContent = row.before;
          const tdAfter = document.createElement('td');
          tdAfter.className = `fm-diff-after${row.changed ? ' is-changed' : ''}`;
          tdAfter.textContent = row.after;
          tr.appendChild(tdProp);
          tr.appendChild(tdBefore);
          tr.appendChild(tdAfter);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        card.appendChild(table);
      }

      if (isPending) {
        const noteInput = document.createElement('input');
        noteInput.type = 'text';
        noteInput.className = 'fm-collab-input fm-proposal-note-input';
        noteInput.placeholder = this.t('collab.rejectNotePlaceholder');
        noteInput.setAttribute('aria-label', this.t('collab.rejectNotePlaceholder'));
        noteInput.value = this._rejectNotes.get(prop.id) || '';
        noteInput.addEventListener('input', () => {
          this._rejectNotes.set(prop.id, noteInput.value);
        });
        card.appendChild(noteInput);

        const actions = document.createElement('div');
        actions.className = 'fm-proposal-actions';

        if (prop.target === 'layout') {
          const prevBtn = document.createElement('button');
          prevBtn.type = 'button';
          prevBtn.className = `fm-btn fm-btn-xs${isPreviewing ? ' is-active' : ''}`;
          prevBtn.dataset.action = 'preview-proposal';
          prevBtn.setAttribute('aria-pressed', String(isPreviewing));
          prevBtn.textContent = isPreviewing ? this.t('collab.previewStopBtn') : this.t('collab.previewBtn');
          prevBtn.addEventListener('click', () => this.togglePreviewProposal(prop));
          actions.appendChild(prevBtn);
        }

        const appBtn = document.createElement('button');
        appBtn.type = 'button';
        appBtn.className = 'fm-btn fm-btn-xs fm-btn-approve';
        appBtn.dataset.action = 'approve-proposal';
        appBtn.disabled = isActionBusy;
        appBtn.textContent = this.t('collab.approveBtn');
        appBtn.addEventListener('click', () => this._approveProposal(prop));

        const rejBtn = document.createElement('button');
        rejBtn.type = 'button';
        rejBtn.className = 'fm-btn fm-btn-xs fm-btn-reject';
        rejBtn.dataset.action = 'reject-proposal';
        rejBtn.disabled = isActionBusy;
        rejBtn.textContent = this.t('collab.rejectBtn');
        rejBtn.addEventListener('click', () => this._rejectProposal(prop, noteInput.value));

        actions.appendChild(appBtn);
        actions.appendChild(rejBtn);
        card.appendChild(actions);
      } else if (prop.decisionNote) {
        const noteEl = document.createElement('div');
        noteEl.className = 'fm-proposal-decision-note';
        noteEl.textContent = nfc(prop.decisionNote);
        card.appendChild(noteEl);
      }

      frag.appendChild(card);
    }

    list.appendChild(frag);
    if (restoreNotePropId) {
      for (const card of list.children) {
        if (card.dataset?.proposalId === restoreNotePropId) {
          const inp = card.querySelector('.fm-proposal-note-input');
          if (inp) {
            inp.focus();
            if (Number.isInteger(restoreSelStart) && Number.isInteger(restoreSelEnd)) {
              inp.setSelectionRange?.(restoreSelStart, restoreSelEnd);
            }
          }
          break;
        }
      }
    }
  }

  _renderPins() {
    const list = this._dom.pinsList;
    if (!list) return;
    const prevActive = document.activeElement;
    let restoreReplyAnnId = null;
    let restoreSelStart = null;
    let restoreSelEnd = null;
    if (prevActive && list.contains(prevActive) && prevActive.dataset?.replyForPin) {
      restoreReplyAnnId = prevActive.dataset.replyForPin;
      restoreSelStart = prevActive.selectionStart;
      restoreSelEnd = prevActive.selectionEnd;
    }
    list.textContent = '';

    const all = this._getAnnotations();
    if (all.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.noPins');
      list.appendChild(empty);
      return;
    }

    const withNumbers = all.map((ann, idx) => ({ ann, num: idx + 1 }));
    const filtered = withNumbers.filter(({ ann }) => {
      if (this.pinFilter === 'open') return ann.status !== 'resolved';
      if (this.pinFilter === 'resolved') return ann.status === 'resolved';
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.noPinsFiltered');
      list.appendChild(empty);
      return;
    }

    const ctx = this.getSceneContext();
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const frag = document.createDocumentFragment();

    for (const { ann, num } of filtered) {
      const annStatus = safeAnnotationStatus(ann.status);
      const annCat = safePinCategory(ann.category);
      const isResolved = annStatus === 'resolved';
      const isAgent = ann.author?.role === 'agent';
      const card = document.createElement('article');
      card.className = `fm-collab-card fm-pin-card is-${annStatus}${this.focusedPinId === ann.id ? ' is-focused' : ''}`;
      card.dataset.annotationId = nfc(ann.id);
      card.dataset.pinNum = String(num);

      const head = document.createElement('div');
      head.className = 'fm-collab-card-head';

      const leftMeta = document.createElement('div');
      leftMeta.className = 'fm-collab-badges';

      const numBadge = document.createElement('span');
      numBadge.className = `fm-pin-num-badge is-${isAgent ? 'agent' : 'human'}${isResolved ? ' is-resolved' : ''}`;
      numBadge.textContent = `#${num}`;

      const catBadge = document.createElement('span');
      catBadge.className = 'fm-collab-tag';
      catBadge.textContent = this.t(`collab.cat.${annCat}`);

      const roleBadge = document.createElement('span');
      roleBadge.className = `fm-collab-role is-${isAgent ? 'agent' : 'human'}`;
      roleBadge.textContent = nfc(ann.author?.name || (isAgent ? this.t('presence.ai') : this.t('presence.human')));

      leftMeta.appendChild(numBadge);
      leftMeta.appendChild(catBadge);
      leftMeta.appendChild(roleBadge);

      const frameSec = Number.isFinite(ann.timeSec) ? ann.timeSec : (ann.frame / fps);
      const frameBtn = document.createElement('button');
      frameBtn.type = 'button';
      frameBtn.className = 'fm-collab-frame-btn';
      frameBtn.textContent = `f${ann.frame} · ${fmtNum(frameSec, 2)}s`;
      frameBtn.addEventListener('click', () => this.onSeek(ann.frame));

      head.appendChild(leftMeta);
      head.appendChild(frameBtn);
      card.appendChild(head);

      if (ann.nodeId) {
        const nodeBtn = document.createElement('button');
        nodeBtn.type = 'button';
        nodeBtn.className = 'fm-collab-node-tag';
        nodeBtn.textContent = this.t('collab.pinNodeLabel', { nodeId: nfc(ann.nodeId) });
        nodeBtn.addEventListener('click', () => this.onSelectNode(nfc(ann.nodeId)));
        card.appendChild(nodeBtn);
      }

      const body = document.createElement('div');
      body.className = 'fm-pin-text';
      body.textContent = nfc(ann.text || '');
      card.appendChild(body);

      if (Array.isArray(ann.replies) && ann.replies.length > 0) {
        const repliesBox = document.createElement('div');
        repliesBox.className = 'fm-pin-replies';
        for (const r of ann.replies) {
          const rRow = document.createElement('div');
          rRow.className = `fm-pin-reply is-${r.author?.role === 'agent' ? 'agent' : 'human'}`;
          const rWho = document.createElement('span');
          rWho.className = 'fm-pin-reply-author';
          rWho.textContent = `${nfc(r.author?.name || r.author?.role || 'user')}: `;
          const rTxt = document.createElement('span');
          rTxt.textContent = nfc(r.text || '');
          rRow.appendChild(rWho);
          rRow.appendChild(rTxt);
          repliesBox.appendChild(rRow);
        }
        card.appendChild(repliesBox);
      }

      const replyForm = document.createElement('form');
      replyForm.className = 'fm-pin-reply-form';
      const replyInput = document.createElement('input');
      replyInput.type = 'text';
      replyInput.className = 'fm-collab-input';
      replyInput.dataset.replyForPin = nfc(ann.id);
      replyInput.placeholder = this.t('collab.pinReplyPlaceholder');
      replyInput.setAttribute('aria-label', this.t('collab.pinReplyPlaceholder'));
      replyInput.value = this._replyDrafts.get(ann.id) || '';
      replyInput.addEventListener('input', () => {
        this._replyDrafts.set(ann.id, replyInput.value);
      });
      const replyBtn = document.createElement('button');
      replyBtn.type = 'submit';
      replyBtn.className = 'fm-btn fm-btn-xs';
      replyBtn.disabled = this._pendingAnnotationActions.has(`${ann.id}:reply`);
      replyBtn.textContent = this.t('collab.pinReplyBtn');
      replyForm.appendChild(replyInput);
      replyForm.appendChild(replyBtn);
      replyForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (this._pendingAnnotationActions.has(`${ann.id}:reply`)) return;
        const val = replyInput.value;
        replyBtn.disabled = true;
        this._replyAnnotation(ann.id, val, replyInput)
          .finally(() => {
            if (replyBtn.isConnected) replyBtn.disabled = false;
          });
      });
      card.appendChild(replyForm);

      const foot = document.createElement('div');
      foot.className = 'fm-pin-actions';
      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'fm-btn fm-btn-xs';
      resolveBtn.dataset.action = 'toggle-pin-status';
      resolveBtn.disabled = this._pendingAnnotationActions.has(`${ann.id}:status`);
      resolveBtn.textContent = isResolved ? this.t('collab.pinReopenBtn') : this.t('collab.pinResolveBtn');
      resolveBtn.addEventListener('click', () => this._toggleAnnotationStatus(ann));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'fm-btn fm-btn-xs fm-btn-reject';
      delBtn.dataset.action = 'delete-pin';
      delBtn.disabled = this._pendingAnnotationActions.has(`${ann.id}:delete`);
      delBtn.textContent = this.t('collab.pinDeleteBtn');
      delBtn.addEventListener('click', () => this._deleteAnnotation(ann.id));

      foot.appendChild(resolveBtn);
      foot.appendChild(delBtn);
      card.appendChild(foot);

      frag.appendChild(card);
    }

    list.appendChild(frag);
    if (restoreReplyAnnId) {
      for (const card of list.children) {
        if (card.dataset?.annotationId === restoreReplyAnnId) {
          const inp = card.querySelector('[data-reply-for-pin]');
          if (inp) {
            inp.focus();
            if (Number.isInteger(restoreSelStart) && Number.isInteger(restoreSelEnd)) {
              inp.setSelectionRange?.(restoreSelStart, restoreSelEnd);
            }
          }
          break;
        }
      }
    }
    if (this.focusedPinId) {
      for (const card of list.children) {
        if (card.dataset?.annotationId === this.focusedPinId) {
          card.scrollIntoView?.({ block: 'nearest' });
          break;
        }
      }
    }
  }

  _renderThread() {
    const list = this._dom.messagesList;
    if (!list) return;
    list.textContent = '';

    const messages = this._getMessages();
    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.noMessages');
      list.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const msg of messages) {
      const role = safeRole(msg.author?.role);
      const card = document.createElement('div');
      card.className = `fm-collab-card fm-thread-msg is-${role}`;
      card.dataset.messageId = nfc(msg.id);

      const head = document.createElement('div');
      head.className = 'fm-collab-card-head';
      const who = document.createElement('span');
      who.className = `fm-collab-role is-${role}`;
      who.textContent = nfc(msg.author?.name || this.t(`collab.role.${role}`));
      head.appendChild(who);

      const rTag = document.createElement('span');
      rTag.className = 'fm-collab-tag';
      rTag.textContent = this.t(`collab.role.${role}`);
      head.appendChild(rTag);
      card.appendChild(head);

      const body = document.createElement('div');
      body.className = 'fm-thread-text';
      body.textContent = nfc(msg.text || '');
      card.appendChild(body);

      if (msg.refs && typeof msg.refs === 'object') {
        const refRow = document.createElement('div');
        refRow.className = 'fm-thread-refs';
        if (Number.isInteger(msg.refs.frame) && msg.refs.frame >= 0) {
          const fBtn = document.createElement('button');
          fBtn.type = 'button';
          fBtn.className = 'fm-collab-frame-btn';
          fBtn.textContent = `f${msg.refs.frame}`;
          fBtn.addEventListener('click', () => this.onSeek(msg.refs.frame));
          refRow.appendChild(fBtn);
        }
        if (msg.refs.nodeId) {
          const nBtn = document.createElement('button');
          nBtn.type = 'button';
          nBtn.className = 'fm-collab-node-tag';
          nBtn.textContent = nfc(msg.refs.nodeId);
          nBtn.addEventListener('click', () => this.onSelectNode(nfc(msg.refs.nodeId)));
          refRow.appendChild(nBtn);
        }
        if (refRow.childNodes.length > 0) card.appendChild(refRow);
      }

      frag.appendChild(card);
    }

    list.appendChild(frag);
    if (this.activeSubTab === 'thread') {
      list.scrollTop = list.scrollHeight;
    }
  }

  _renderHistory() {
    const h = this.getHistory();
    this._renderHistoryButtons();
    if (this._dom.histCursor) {
      this._dom.histCursor.textContent = this.t('collab.historyCursor', { cursor: h.cursor || 0, total: h.total || 0 });
    }

    const list = this._dom.historyList;
    if (!list) return;
    list.textContent = '';

    const entries = Array.isArray(h.entries) ? h.entries : [];
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-char-empty';
      empty.textContent = this.t('collab.historyEmpty');
      list.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      const isCurrent = i === (h.cursor - 1);
      const isUndone = i >= h.cursor;
      const role = safeRole(entry.actor?.role);

      const card = document.createElement('div');
      card.className = `fm-collab-card fm-history-entry${isCurrent ? ' is-current' : ''}${isUndone ? ' is-undone' : ''}`;
      card.dataset.historyId = nfc(entry.id);

      const head = document.createElement('div');
      head.className = 'fm-collab-card-head';

      const left = document.createElement('div');
      left.className = 'fm-collab-badges';
      const actorBadge = document.createElement('span');
      actorBadge.className = `fm-collab-role is-${role}`;
      actorBadge.textContent = nfc(entry.actor?.name || this.t(`collab.role.${role}`));
      const targetBadge = document.createElement('span');
      targetBadge.className = 'fm-collab-tag';
      const targetKey = entry.target ? `collab.target.${entry.target}` : null;
      const targetLabel = targetKey ? this.t(targetKey) : 'edit';
      targetBadge.textContent = targetLabel && targetLabel !== targetKey ? targetLabel : nfc(entry.target || 'edit');
      left.appendChild(actorBadge);
      left.appendChild(targetBadge);
      head.appendChild(left);

      if (isCurrent) {
        const curBadge = document.createElement('span');
        curBadge.className = 'fm-history-current-badge';
        curBadge.textContent = this.t('collab.historyCurrent');
        head.appendChild(curBadge);
      }

      const summary = document.createElement('div');
      summary.className = 'fm-history-summary';
      summary.textContent = nfc(entry.summary || entry.id);

      card.appendChild(head);
      card.appendChild(summary);
      frag.appendChild(card);
    }

    list.appendChild(frag);
  }

  renderCanvasPins() {
    const overlay = this.pinOverlayEl;
    if (!overlay) return;

    const anns = this._getAnnotations();
    const shouldShow = this.pinMode || anns.length > 0 || Boolean(this._composerState);
    overlay.hidden = !shouldShow;
    overlay.dataset.pinMode = this.pinMode ? 'true' : 'false';
    if (!shouldShow) {
      this._lastCanvasPinsSig = '';
      this._destroyComposerDom();
      if (this._pinMarkersLayer) this._pinMarkersLayer.textContent = '';
      return;
    }

    const ctx = this.getSceneContext();
    const width = ctx.width > 0 ? ctx.width : 1920;
    const height = ctx.height > 0 ? ctx.height : 1080;
    const fps = ctx.fps > 0 ? ctx.fps : 60;
    const curFrame = Number.isInteger(ctx.currentFrame) ? ctx.currentFrame : 0;
    const t = curFrame / fps;
    const cam = ctx.stage?.camera;
    let camSig = '';
    if (cam && typeof cam.getTransformMatrix === 'function') {
      const m = cam.getTransformMatrix(width, height, t, 1);
      camSig = Array.isArray(m) ? m.map((v) => (Number.isFinite(v) ? v.toFixed(3) : '0')).join(',') : '';
    }
    const compKey = this._composerState
      ? `${this._composerState.frame}:${this._composerState.pctX.toFixed(2)}:${this._composerState.pctY.toFixed(2)}:${this._composerState.nodeId || ''}`
      : '';
    const annSig = this._sliceSigs.annotations || '';
    const canvasSig = `${curFrame}|${width}x${height}|${fps}|${camSig}|${this.pinMode ? 1 : 0}|${this.focusedPinId || ''}|${compKey}|${annSig}`;
    const composerMounted = !this._composerState || (this._composerEl && this._composerEl.parentElement === overlay);
    if (
      canvasSig === this._lastCanvasPinsSig
      && this._pinMarkersLayer?.parentElement === overlay
      && composerMounted
    ) {
      return;
    }
    this._lastCanvasPinsSig = canvasSig;

    if (!this._pinMarkersLayer || this._pinMarkersLayer.parentElement !== overlay) {
      this._pinMarkersLayer = document.createElement('div');
      this._pinMarkersLayer.className = 'fm-pin-markers-layer';
      overlay.prepend(this._pinMarkersLayer);
    }
    this._pinMarkersLayer.textContent = '';

    const nodesById = collectNodesById(ctx.stage);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < anns.length; i++) {
      const ann = anns[i];
      const delta = Math.abs((ann.frame ?? 0) - curFrame);
      if (delta > PIN_NEARBY_WINDOW) continue;

      const wx = Number.isFinite(ann.worldX) ? ann.worldX : 0;
      const wy = Number.isFinite(ann.worldY) ? ann.worldY : 0;
      const anchoredNode = ann.nodeId ? nodesById.get(nfc(ann.nodeId).trim()) : null;
      const isHudPin = ann.parallax === 0 || ann.isHud === true || isNodeHudAnchored(anchoredNode, ctx.stage);
      const pt = (!isHudPin && cam && typeof cam.worldToScreen === 'function')
        ? cam.worldToScreen(wx, wy, width, height, t)
        : { x: width * 0.5 + wx, y: height * 0.5 + wy };

      const pctX = clamp((pt.x / width) * 100, 2, 98);
      const pctY = clamp((pt.y / height) * 100, 3, 97);

      const isExact = delta === 0;
      const isAgent = ann.author?.role === 'agent';
      const isResolved = ann.status === 'resolved';

      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = `fm-canvas-pin is-${isAgent ? 'agent' : 'human'}${isExact ? ' is-exact' : ' is-nearby'}${isResolved ? ' is-resolved' : ''}${this.focusedPinId === ann.id ? ' is-focused' : ''}`;
      marker.dataset.annotationId = nfc(ann.id);
      marker.dataset.pinNum = String(i + 1);
      if (isHudPin) marker.dataset.parallax = '0';
      marker.style.left = `${pctX}%`;
      marker.style.top = `${pctY}%`;
      marker.title = `#${i + 1} · f${ann.frame} · ${nfc(ann.text || '')}`;
      marker.setAttribute('aria-label', `#${i + 1} f${ann.frame}: ${nfc(ann.text || '')}`);
      marker.textContent = String(i + 1);

      marker.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.focusedPinId = ann.id;
        this.onOpenCollabTab();
        this.setSubTab('pins');
        this._renderPins();
        this.renderCanvasPins();
      });
      frag.appendChild(marker);
    }
    this._pinMarkersLayer.appendChild(frag);

    // Inline Obsidian Pin Composer Popover (kept mounted across SSE updates so typing/focus never resets)
    if (!this._composerState) {
      this._destroyComposerDom();
      return;
    }
    if (this._composerEl && this._composerEl.parentElement === overlay) {
      return;
    }

    const c = this._composerState;
    const pop = document.createElement('div');
    pop.id = 'pin-composer-popover';
    pop.className = 'fm-pin-composer';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', this.t('collab.pinComposerTitle', { frame: c.frame }));
    const leftPct = clamp(c.pctX, 6, 70);
    const topPct = clamp(c.pctY, 6, 62);
    pop.style.left = `${leftPct}%`;
    pop.style.top = `${topPct}%`;

    pop.addEventListener('click', (ev) => ev.stopPropagation());
    pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());

    const head = document.createElement('div');
    head.className = 'fm-pin-composer-head';
    const title = document.createElement('span');
    title.textContent = this.t('collab.pinComposerTitle', { frame: c.frame });
    head.appendChild(title);
    if (c.nodeId) {
      const nt = document.createElement('span');
      nt.className = 'fm-collab-tag';
      nt.textContent = nfc(c.nodeId);
      head.appendChild(nt);
    }

    const catSelect = document.createElement('select');
    catSelect.id = 'pin-composer-category';
    catSelect.className = 'fm-select fm-pin-composer-select';
    catSelect.setAttribute('aria-label', this.t('collab.pinComposerCategory'));
    for (const cat of PIN_CATEGORIES) {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = this.t(`collab.cat.${cat}`);
      catSelect.appendChild(opt);
    }
    catSelect.value = PIN_CATEGORIES.includes(c.draftCategory) ? c.draftCategory : 'layout';
    catSelect.addEventListener('change', () => {
      if (this._composerState) this._composerState.draftCategory = catSelect.value;
    });

    const textarea = document.createElement('textarea');
    textarea.id = 'pin-composer-text';
    textarea.className = 'fm-collab-textarea';
    textarea.rows = 3;
    textarea.placeholder = this.t('collab.pinComposerPlaceholder');
    textarea.setAttribute('aria-label', this.t('collab.pinComposerTitle', { frame: c.frame }));
    textarea.value = c.draftText || '';
    textarea.addEventListener('input', () => {
      if (this._composerState) this._composerState.draftText = textarea.value;
    });

    const btns = document.createElement('div');
    btns.className = 'fm-pin-composer-actions';
    const saveBtn = document.createElement('button');
    saveBtn.id = 'pin-composer-save-btn';
    saveBtn.type = 'button';
    saveBtn.className = 'fm-btn fm-btn-xs fm-btn-primary';
    saveBtn.textContent = this.t('collab.pinSaveBtn');

    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'pin-composer-cancel-btn';
    cancelBtn.type = 'button';
    cancelBtn.className = 'fm-btn fm-btn-xs';
    cancelBtn.textContent = this.t('collab.pinCancelBtn');

    btns.appendChild(cancelBtn);
    btns.appendChild(saveBtn);

    const submit = () => this._submitComposerPin(catSelect.value, textarea.value);
    saveBtn.addEventListener('click', () => { submit().catch(() => {}); });
    cancelBtn.addEventListener('click', () => this._closeComposer());
    textarea.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this._closeComposer();
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        submit().catch(() => {});
      }
    });

    pop.appendChild(head);
    pop.appendChild(catSelect);
    pop.appendChild(textarea);
    pop.appendChild(btns);

    // Anchor crosshair dot at click location
    const anchor = document.createElement('span');
    anchor.className = 'fm-pin-composer-anchor';
    anchor.style.left = `${clamp(c.pctX, 1, 99)}%`;
    anchor.style.top = `${clamp(c.pctY, 1, 99)}%`;

    overlay.appendChild(anchor);
    overlay.appendChild(pop);
    this._composerEl = pop;
    this._composerAnchorEl = anchor;
    textarea.focus();
  }

  renderTimelinePins() {
    const track = this.timelinePinTrackEl;
    if (!track) return;
    for (const old of track.querySelectorAll('.fm-wf-review-pin')) {
      old.remove();
    }

    const anns = this._getAnnotations();
    if (anns.length === 0) return;

    const ctx = this.getSceneContext();
    const maxFrame = Math.max(1, (ctx.durationInFrames || 1) - 1);
    const trackWidth = track.getBoundingClientRect?.().width || 0;
    const items = anns.map((ann, i) => ({
      i,
      ann,
      frame: Number.isInteger(ann.frame) ? ann.frame : 0,
      pct: clamp(((ann.frame || 0) / maxFrame) * 100, 0, 100),
    })).sort((a, b) => (a.pct - b.pct) || (a.i - b.i));

    // Cluster pins whose horizontal spacing would overlap (< 10px when track width is known, or < 1.2% fallback)
    const clusters = [];
    for (const item of items) {
      const prevCluster = clusters[clusters.length - 1];
      const shouldJoin = prevCluster && (() => {
        const last = prevCluster[prevCluster.length - 1];
        const deltaPct = Math.abs(item.pct - last.pct);
        return trackWidth > 0 ? ((deltaPct / 100) * trackWidth) < 10 : deltaPct < 1.2;
      })();
      if (shouldJoin) {
        prevCluster.push(item);
      } else {
        clusters.push([item]);
      }
    }

    const frag = document.createDocumentFragment();
    for (const cluster of clusters) {
      const groupLen = cluster.length;
      const meanPct = cluster.reduce((sum, it) => sum + it.pct, 0) / groupLen;
      for (let slot = 0; slot < groupLen; slot++) {
        const { i, ann } = cluster[slot];
        const offsetPx = groupLen > 1 ? (slot - (groupLen - 1) * 0.5) * 10 : 0;
        const isAgent = ann.author?.role === 'agent';
        const isResolved = ann.status === 'resolved';

        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = `fm-wf-review-pin is-${isAgent ? 'agent' : 'human'}${isResolved ? ' is-resolved' : ''}`;
        dot.dataset.annotationId = nfc(ann.id);
        dot.dataset.pinNum = String(i + 1);
        dot.style.left = offsetPx === 0
          ? `${meanPct}%`
          : `clamp(4px, calc(${meanPct}% + ${offsetPx}px), calc(100% - 4px))`;
        dot.title = `#${i + 1} · f${ann.frame} · ${nfc(ann.text || '')}`;
        dot.setAttribute('aria-label', `#${i + 1} f${ann.frame}`);
        dot.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this.focusedPinId = ann.id;
          this.onSeek(ann.frame);
          this.onOpenCollabTab();
          this.setSubTab('pins');
          this._renderPins();
          this.renderCanvasPins();
        });
        frag.appendChild(dot);
      }
    }

    track.appendChild(frag);
  }

  dispose() {
    this._disposed = true;
    if (this._pendingPresenceRaf !== null) {
      cancelAnimationFrame(this._pendingPresenceRaf);
      this._pendingPresenceRaf = null;
    }
    this._ac.abort();
    this._mcpDom?.backdrop?.remove();
    this._mcpDom = null;
  }
}

export default CollabPanelController;
