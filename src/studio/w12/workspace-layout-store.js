/**
 * Fremion Studio — Wave 12 System 6: Workspace Customization Store (`W12-M8`, `ADR-062`)
 *
 * Schema: `'fremion.workspace-layouts/v1'`
 * - Per-user store: `<workspaceRoot>/.fremion-library/workspace-layouts.json`
 * - Per-project override store: `<projectDir>/workspace-layouts.json`
 *
 * Pure Node ESM, zero new dependencies, zero Math.random/Date.now/performance.now,
 * zero module-global mutable counters. Strict validation & path-guard containment.
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  assertNoSymlinkOrHardlink,
  canonicalizePath,
  isUnderDir,
  normalizePathKey,
  walkRejectSymlinksBelow,
} from './path-guard.js';

export const WORKSPACE_LAYOUT_SCHEMA = 'fremion.workspace-layouts/v1';
export const WORKSPACE_LAYOUT_FILE = 'workspace-layouts.json';
export const USER_LIBRARY_DIR = '.fremion-library';
export const MAX_CUSTOM_LAYOUT_PRESETS = 48;

export const ALLOWED_WORKSPACE_MODES = Object.freeze(['stage', 'board', 'preview']);
export const ALLOWED_LEFT_TABS = Object.freeze(['scenes', 'outliner', 'assets', 'tools']);
export const ALLOWED_RIGHT_TABS = Object.freeze(['inspector', 'collab', 'qa']);
export const ALLOWED_LAYOUT_SCOPES = Object.freeze(['user', 'project']);

const MODE_SET = new Set(ALLOWED_WORKSPACE_MODES);
const LEFT_TAB_SET = new Set(ALLOWED_LEFT_TABS);
const RIGHT_TAB_SET = new Set(ALLOWED_RIGHT_TABS);
const SCOPE_SET = new Set(ALLOWED_LAYOUT_SCOPES);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const LAYOUT_KEYS = new Set([
  'workspaceMode', 'panes', 'collapsed', 'pinned', 'floating', 'activeTabs', 'rightTabOrder', 'guides',
]);
const PANES_KEYS = new Set(['leftWidth', 'rightWidth', 'timelineHeight']);
const COLLAPSED_KEYS = new Set(['leftDrawer', 'rightDock', 'timeline']);
const PINNED_KEYS = new Set(['leftDrawer', 'rightDock']);
const FLOATING_KEYS = new Set(['rightDock', 'x', 'y', 'width', 'height']);
const ACTIVE_TABS_KEYS = new Set(['leftTab', 'rightTab']);
const GUIDES_KEYS = new Set(['showGrid', 'showSafeMargins', 'expandCharacterDirector']);

const DEFAULT_LAYOUT_BODY = Object.freeze({
  workspaceMode: 'stage',
  panes: Object.freeze({ leftWidth: 248, rightWidth: 304, timelineHeight: 200 }),
  collapsed: Object.freeze({ leftDrawer: true, rightDock: false, timeline: false }),
  pinned: Object.freeze({ leftDrawer: false, rightDock: true }),
  floating: Object.freeze({ rightDock: false, x: 48, y: 72, width: 340, height: 520 }),
  activeTabs: Object.freeze({ leftTab: 'scenes', rightTab: 'inspector' }),
  rightTabOrder: Object.freeze(['inspector', 'collab', 'qa']),
  guides: Object.freeze({ showGrid: false, showSafeMargins: false, expandCharacterDirector: false }),
});

function freezePreset(def) {
  return Object.freeze({
    id: def.id,
    name: def.name,
    labelKey: def.labelKey,
    builtIn: true,
    scope: 'user',
    workspaceMode: def.workspaceMode ?? DEFAULT_LAYOUT_BODY.workspaceMode,
    panes: Object.freeze({ ...DEFAULT_LAYOUT_BODY.panes, ...(def.panes || {}) }),
    collapsed: Object.freeze({ ...DEFAULT_LAYOUT_BODY.collapsed, ...(def.collapsed || {}) }),
    pinned: Object.freeze({ ...DEFAULT_LAYOUT_BODY.pinned, ...(def.pinned || {}) }),
    floating: Object.freeze({ ...DEFAULT_LAYOUT_BODY.floating, ...(def.floating || {}) }),
    activeTabs: Object.freeze({ ...DEFAULT_LAYOUT_BODY.activeTabs, ...(def.activeTabs || {}) }),
    rightTabOrder: Object.freeze([...(def.rightTabOrder || DEFAULT_LAYOUT_BODY.rightTabOrder)]),
    guides: Object.freeze({ ...DEFAULT_LAYOUT_BODY.guides, ...(def.guides || {}) }),
  });
}

export const BUILTIN_LAYOUT_PRESETS = Object.freeze([
  freezePreset({
    id: 'default',
    name: 'Authoring / Default',
    labelKey: 'w12.ws.preset.default',
    workspaceMode: 'stage',
    panes: { leftWidth: 248, rightWidth: 304, timelineHeight: 200 },
    collapsed: { leftDrawer: true, rightDock: false, timeline: false },
    pinned: { leftDrawer: false, rightDock: true },
    activeTabs: { leftTab: 'scenes', rightTab: 'inspector' },
    rightTabOrder: ['inspector', 'collab', 'qa'],
    guides: { showGrid: false, showSafeMargins: false, expandCharacterDirector: false },
  }),
  freezePreset({
    id: 'storyboard',
    name: 'Storyboard',
    labelKey: 'w12.ws.preset.storyboard',
    workspaceMode: 'board',
    panes: { leftWidth: 240, rightWidth: 280, timelineHeight: 150 },
    collapsed: { leftDrawer: true, rightDock: true, timeline: true },
    pinned: { leftDrawer: false, rightDock: false },
    activeTabs: { leftTab: 'scenes', rightTab: 'inspector' },
    rightTabOrder: ['inspector', 'collab', 'qa'],
    guides: { showGrid: true, showSafeMargins: false, expandCharacterDirector: false },
  }),
  freezePreset({
    id: 'character-animation',
    name: 'Character Animation',
    labelKey: 'w12.ws.preset.character-animation',
    workspaceMode: 'stage',
    panes: { leftWidth: 240, rightWidth: 380, timelineHeight: 260 },
    collapsed: { leftDrawer: true, rightDock: false, timeline: false },
    pinned: { leftDrawer: false, rightDock: true },
    activeTabs: { leftTab: 'outliner', rightTab: 'inspector' },
    rightTabOrder: ['inspector', 'qa', 'collab'],
    guides: { showGrid: false, showSafeMargins: false, expandCharacterDirector: true },
  }),
  freezePreset({
    id: 'camera-layout',
    name: 'Camera & Layout',
    labelKey: 'w12.ws.preset.camera-layout',
    workspaceMode: 'stage',
    panes: { leftWidth: 260, rightWidth: 340, timelineHeight: 180 },
    collapsed: { leftDrawer: false, rightDock: false, timeline: false },
    pinned: { leftDrawer: true, rightDock: true },
    activeTabs: { leftTab: 'outliner', rightTab: 'inspector' },
    rightTabOrder: ['inspector', 'collab', 'qa'],
    guides: { showGrid: true, showSafeMargins: true, expandCharacterDirector: false },
  }),
  freezePreset({
    id: 'preview-review',
    name: 'Preview & Review',
    labelKey: 'w12.ws.preset.preview-review',
    workspaceMode: 'preview',
    panes: { leftWidth: 220, rightWidth: 340, timelineHeight: 140 },
    collapsed: { leftDrawer: true, rightDock: false, timeline: true },
    pinned: { leftDrawer: false, rightDock: true },
    activeTabs: { leftTab: 'scenes', rightTab: 'collab' },
    rightTabOrder: ['collab', 'qa', 'inspector'],
    guides: { showGrid: false, showSafeMargins: true, expandCharacterDirector: false },
  }),
  freezePreset({
    id: 'production',
    name: 'Production',
    labelKey: 'w12.ws.preset.production',
    workspaceMode: 'stage',
    panes: { leftWidth: 260, rightWidth: 380, timelineHeight: 220 },
    collapsed: { leftDrawer: false, rightDock: false, timeline: false },
    pinned: { leftDrawer: true, rightDock: true },
    activeTabs: { leftTab: 'scenes', rightTab: 'qa' },
    rightTabOrder: ['qa', 'inspector', 'collab'],
    guides: { showGrid: false, showSafeMargins: true, expandCharacterDirector: false },
  }),
]);

const BUILTIN_MAP = new Map(BUILTIN_LAYOUT_PRESETS.map((p) => [p.id, p]));

function nfc(v) {
  return String(v ?? '').normalize('NFC');
}

function makeError(statusCode, message, extra = {}) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  Object.assign(err, extra);
  return err;
}

function isPlainObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(obj, allowed, label) {
  if (!isPlainObject(obj)) throw makeError(400, `${label} must be a plain object`);
  for (const k of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(k) || FORBIDDEN_KEYS.has(nfc(k))) {
      throw makeError(400, `Forbidden key "${k}" in ${label}`);
    }
    if (!allowed.has(k)) {
      throw makeError(400, `Unknown field "${k}" in ${label}`);
    }
  }
}

function assertNoForbiddenDeep(v, label = 'payload', depth = 0) {
  if (depth > 16) throw makeError(400, `${label} exceeds max depth`);
  if (v === null || v === undefined || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i += 1) assertNoForbiddenDeep(v[i], `${label}[${i}]`, depth + 1);
    return;
  }
  if (!isPlainObject(v)) throw makeError(400, `${label} must contain only plain objects and arrays`);
  for (const k of Object.getOwnPropertyNames(v)) {
    if (FORBIDDEN_KEYS.has(k) || FORBIDDEN_KEYS.has(nfc(k))) {
      throw makeError(400, `Forbidden key "${k}" in ${label}`);
    }
    assertNoForbiddenDeep(v[k], `${label}.${k}`, depth + 1);
  }
}

function checkIntRange(val, min, max, label) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw makeError(400, `${label} must be an integer in [${min}, ${max}]`);
  }
  return val;
}

function checkBool(val, label) {
  if (typeof val !== 'boolean') {
    throw makeError(400, `${label} must be a boolean`);
  }
  return val;
}

function validateRightTabOrder(raw) {
  if (!Array.isArray(raw) || raw.length !== ALLOWED_RIGHT_TABS.length) {
    throw makeError(400, `rightTabOrder must be a permutation of ${ALLOWED_RIGHT_TABS.join(', ')}`);
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = nfc(item).trim();
    if (!RIGHT_TAB_SET.has(clean) || seen.has(clean)) {
      throw makeError(400, `rightTabOrder must be a unique permutation of ${ALLOWED_RIGHT_TABS.join(', ')}`);
    }
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function validateLayoutPatch(raw, { allowPartial = true } = {}) {
  assertAllowedKeys(raw, LAYOUT_KEYS, 'workspace layout');
  const out = {};

  if (Object.hasOwn(raw, 'workspaceMode')) {
    const mode = nfc(raw.workspaceMode).trim();
    if (!MODE_SET.has(mode)) throw makeError(400, `Invalid workspaceMode "${mode}"`);
    out.workspaceMode = mode;
  } else if (!allowPartial) {
    out.workspaceMode = DEFAULT_LAYOUT_BODY.workspaceMode;
  }

  if (Object.hasOwn(raw, 'panes')) {
    assertAllowedKeys(raw.panes, PANES_KEYS, 'layout.panes');
    const panes = {};
    if (Object.hasOwn(raw.panes, 'leftWidth')) panes.leftWidth = checkIntRange(raw.panes.leftWidth, 200, 440, 'panes.leftWidth');
    if (Object.hasOwn(raw.panes, 'rightWidth')) panes.rightWidth = checkIntRange(raw.panes.rightWidth, 240, 520, 'panes.rightWidth');
    if (Object.hasOwn(raw.panes, 'timelineHeight')) panes.timelineHeight = checkIntRange(raw.panes.timelineHeight, 120, 420, 'panes.timelineHeight');
    out.panes = allowPartial ? panes : { ...DEFAULT_LAYOUT_BODY.panes, ...panes };
  } else if (!allowPartial) {
    out.panes = { ...DEFAULT_LAYOUT_BODY.panes };
  }

  if (Object.hasOwn(raw, 'collapsed')) {
    assertAllowedKeys(raw.collapsed, COLLAPSED_KEYS, 'layout.collapsed');
    const col = {};
    if (Object.hasOwn(raw.collapsed, 'leftDrawer')) col.leftDrawer = checkBool(raw.collapsed.leftDrawer, 'collapsed.leftDrawer');
    if (Object.hasOwn(raw.collapsed, 'rightDock')) col.rightDock = checkBool(raw.collapsed.rightDock, 'collapsed.rightDock');
    if (Object.hasOwn(raw.collapsed, 'timeline')) col.timeline = checkBool(raw.collapsed.timeline, 'collapsed.timeline');
    out.collapsed = allowPartial ? col : { ...DEFAULT_LAYOUT_BODY.collapsed, ...col };
  } else if (!allowPartial) {
    out.collapsed = { ...DEFAULT_LAYOUT_BODY.collapsed };
  }

  if (Object.hasOwn(raw, 'pinned')) {
    assertAllowedKeys(raw.pinned, PINNED_KEYS, 'layout.pinned');
    const pin = {};
    if (Object.hasOwn(raw.pinned, 'leftDrawer')) pin.leftDrawer = checkBool(raw.pinned.leftDrawer, 'pinned.leftDrawer');
    if (Object.hasOwn(raw.pinned, 'rightDock')) pin.rightDock = checkBool(raw.pinned.rightDock, 'pinned.rightDock');
    out.pinned = allowPartial ? pin : { ...DEFAULT_LAYOUT_BODY.pinned, ...pin };
  } else if (!allowPartial) {
    out.pinned = { ...DEFAULT_LAYOUT_BODY.pinned };
  }

  if (Object.hasOwn(raw, 'floating')) {
    assertAllowedKeys(raw.floating, FLOATING_KEYS, 'layout.floating');
    const fl = {};
    if (Object.hasOwn(raw.floating, 'rightDock')) fl.rightDock = checkBool(raw.floating.rightDock, 'floating.rightDock');
    if (Object.hasOwn(raw.floating, 'x')) fl.x = checkIntRange(raw.floating.x, 0, 3840, 'floating.x');
    if (Object.hasOwn(raw.floating, 'y')) fl.y = checkIntRange(raw.floating.y, 0, 2160, 'floating.y');
    if (Object.hasOwn(raw.floating, 'width')) fl.width = checkIntRange(raw.floating.width, 260, 640, 'floating.width');
    if (Object.hasOwn(raw.floating, 'height')) fl.height = checkIntRange(raw.floating.height, 260, 1440, 'floating.height');
    out.floating = allowPartial ? fl : { ...DEFAULT_LAYOUT_BODY.floating, ...fl };
  } else if (!allowPartial) {
    out.floating = { ...DEFAULT_LAYOUT_BODY.floating };
  }

  if (Object.hasOwn(raw, 'activeTabs')) {
    assertAllowedKeys(raw.activeTabs, ACTIVE_TABS_KEYS, 'layout.activeTabs');
    const tabs = {};
    if (Object.hasOwn(raw.activeTabs, 'leftTab')) {
      const lt = nfc(raw.activeTabs.leftTab).trim();
      if (!LEFT_TAB_SET.has(lt)) throw makeError(400, `Invalid leftTab "${lt}"`);
      tabs.leftTab = lt;
    }
    if (Object.hasOwn(raw.activeTabs, 'rightTab')) {
      const rt = nfc(raw.activeTabs.rightTab).trim();
      if (!RIGHT_TAB_SET.has(rt)) throw makeError(400, `Invalid rightTab "${rt}"`);
      tabs.rightTab = rt;
    }
    out.activeTabs = allowPartial ? tabs : { ...DEFAULT_LAYOUT_BODY.activeTabs, ...tabs };
  } else if (!allowPartial) {
    out.activeTabs = { ...DEFAULT_LAYOUT_BODY.activeTabs };
  }

  if (Object.hasOwn(raw, 'rightTabOrder')) {
    out.rightTabOrder = validateRightTabOrder(raw.rightTabOrder);
  } else if (!allowPartial) {
    out.rightTabOrder = [...DEFAULT_LAYOUT_BODY.rightTabOrder];
  }

  if (Object.hasOwn(raw, 'guides')) {
    assertAllowedKeys(raw.guides, GUIDES_KEYS, 'layout.guides');
    const gd = {};
    if (Object.hasOwn(raw.guides, 'showGrid')) gd.showGrid = checkBool(raw.guides.showGrid, 'guides.showGrid');
    if (Object.hasOwn(raw.guides, 'showSafeMargins')) gd.showSafeMargins = checkBool(raw.guides.showSafeMargins, 'guides.showSafeMargins');
    if (Object.hasOwn(raw.guides, 'expandCharacterDirector')) gd.expandCharacterDirector = checkBool(raw.guides.expandCharacterDirector, 'guides.expandCharacterDirector');
    out.guides = allowPartial ? gd : { ...DEFAULT_LAYOUT_BODY.guides, ...gd };
  } else if (!allowPartial) {
    out.guides = { ...DEFAULT_LAYOUT_BODY.guides };
  }

  return out;
}

function mergeLayout(base, patch) {
  const b = base || DEFAULT_LAYOUT_BODY;
  const p = patch || {};
  return {
    workspaceMode: p.workspaceMode ?? b.workspaceMode ?? DEFAULT_LAYOUT_BODY.workspaceMode,
    panes: { ...DEFAULT_LAYOUT_BODY.panes, ...(b.panes || {}), ...(p.panes || {}) },
    collapsed: { ...DEFAULT_LAYOUT_BODY.collapsed, ...(b.collapsed || {}), ...(p.collapsed || {}) },
    pinned: { ...DEFAULT_LAYOUT_BODY.pinned, ...(b.pinned || {}), ...(p.pinned || {}) },
    floating: { ...DEFAULT_LAYOUT_BODY.floating, ...(b.floating || {}), ...(p.floating || {}) },
    activeTabs: { ...DEFAULT_LAYOUT_BODY.activeTabs, ...(b.activeTabs || {}), ...(p.activeTabs || {}) },
    rightTabOrder: Array.isArray(p.rightTabOrder)
      ? [...p.rightTabOrder]
      : (Array.isArray(b.rightTabOrder) ? [...b.rightTabOrder] : [...DEFAULT_LAYOUT_BODY.rightTabOrder]),
    guides: { ...DEFAULT_LAYOUT_BODY.guides, ...(b.guides || {}), ...(p.guides || {}) },
  };
}

function clonePreset(p) {
  return {
    id: p.id,
    name: p.name,
    labelKey: p.labelKey || null,
    builtIn: Boolean(p.builtIn),
    scope: p.scope || 'user',
    ...mergeLayout(DEFAULT_LAYOUT_BODY, p),
  };
}

function createEmptyDoc() {
  return {
    schema: WORKSPACE_LAYOUT_SCHEMA,
    seq: 0,
    nextPresetSeq: 1,
    activeLayoutId: 'default',
    presets: [],
    liveOverrides: null,
  };
}

function normalizeDoc(raw, scope) {
  if (!isPlainObject(raw)) throw makeError(400, 'Workspace layout store must be a JSON object');
  if (raw.schema !== WORKSPACE_LAYOUT_SCHEMA) {
    throw makeError(400, `Unsupported workspace layout schema "${raw.schema}"`);
  }
  const doc = createEmptyDoc();
  doc.seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
  doc.nextPresetSeq = Number.isInteger(raw.nextPresetSeq) && raw.nextPresetSeq >= 1 ? raw.nextPresetSeq : 1;
  doc.activeLayoutId = typeof raw.activeLayoutId === 'string' && raw.activeLayoutId.trim()
    ? nfc(raw.activeLayoutId).trim()
    : 'default';
  if (Array.isArray(raw.presets)) {
    const seen = new Set();
    for (const p of raw.presets) {
      if (!isPlainObject(p) || typeof p.id !== 'string' || BUILTIN_MAP.has(p.id) || seen.has(p.id)) continue;
      if (!SAFE_ID_RE.test(p.id)) continue;
      try {
        const { id, name, builtIn: _b, scope: _s, labelKey: _l, ...body } = p;
        const cleanBody = validateLayoutPatch(body, { allowPartial: false });
        const cleanName = nfc(name || id).trim().slice(0, 64);
        if (!cleanName) continue;
        seen.add(id);
        doc.presets.push({ id, name: cleanName, labelKey: null, builtIn: false, scope, ...cleanBody });
      } catch {
        // ignore invalid legacy preset entry safely
      }
    }
  }
  if (raw.liveOverrides && isPlainObject(raw.liveOverrides)) {
    try {
      doc.liveOverrides = validateLayoutPatch(raw.liveOverrides, { allowPartial: true });
    } catch {
      doc.liveOverrides = null;
    }
  }
  return doc;
}

function checkExpectedSeq(doc, expectedSeq) {
  if (expectedSeq === undefined || expectedSeq === null) return;
  if (!Number.isInteger(expectedSeq) || expectedSeq < 0) {
    throw makeError(400, 'expectedSeq must be a non-negative integer');
  }
  if (doc.seq !== expectedSeq) {
    throw makeError(
      409,
      `Workspace layout conflict: expected seq ${expectedSeq}, current seq is ${doc.seq}`,
      { currentSeq: doc.seq },
    );
  }
}

export class WorkspaceLayoutStore {
  constructor({
    workspaceRoot,
    projectsRoot = null,
    queues = null,
  } = {}) {
    if (!workspaceRoot || typeof workspaceRoot !== 'string') {
      throw new TypeError('WorkspaceLayoutStore requires workspaceRoot');
    }
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.projectsRoot = projectsRoot ? path.resolve(projectsRoot) : null;
    this.queues = queues instanceof Map ? queues : new Map();
    this._writeSeq = 0;
  }

  _resolveUserStorePath() {
    const realRoot = canonicalizePath(this.workspaceRoot);
    const dir = path.join(realRoot, USER_LIBRARY_DIR);
    const filePath = path.join(dir, WORKSPACE_LAYOUT_FILE);
    walkRejectSymlinksBelow(dir, realRoot, 'user workspace layout dir', { includeLeaf: true });
    assertNoSymlinkOrHardlink(filePath, realRoot, 'user workspace-layouts.json');
    return { rootDir: realRoot, dir, filePath };
  }

  _resolveProjectStorePath(projectId) {
    if (!projectId || !this.projectsRoot) return null;
    const cleanSlug = nfc(projectId).trim();
    if (!SAFE_ID_RE.test(cleanSlug)) {
      throw makeError(400, 'Invalid projectId');
    }
    const realProjects = canonicalizePath(this.projectsRoot);
    const dir = path.join(realProjects, cleanSlug);
    if (!isUnderDir(dir, realProjects) || normalizePathKey(dir) === normalizePathKey(realProjects)) {
      throw makeError(403, 'Project directory escapes projectsRoot');
    }
    walkRejectSymlinksBelow(dir, realProjects, 'project workspace layout dir', { includeLeaf: true });
    if (!fsSync.existsSync(path.join(dir, 'fremion.project.json'))) {
      throw makeError(404, `Project "${cleanSlug}" not found`);
    }
    const filePath = path.join(dir, WORKSPACE_LAYOUT_FILE);
    assertNoSymlinkOrHardlink(filePath, realProjects, 'project workspace-layouts.json');
    return { rootDir: realProjects, dir, filePath, projectId: cleanSlug };
  }

  async _enqueue(filePath, fn) {
    const key = `workspace-layouts:${normalizePathKey(filePath)}`;
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.queues.set(key, next);
    try {
      return await next;
    } finally {
      if (this.queues.get(key) === next) this.queues.delete(key);
    }
  }

  async _readDoc(info, scope) {
    assertNoSymlinkOrHardlink(info.filePath, info.rootDir, 'workspace-layouts.json');
    let raw;
    try {
      raw = await fs.readFile(info.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw makeError(500, `Corrupted workspace-layouts.json: ${err.message}`);
    }
    try {
      assertNoForbiddenDeep(parsed, 'workspace-layouts.json');
      return normalizeDoc(parsed, scope);
    } catch (err) {
      throw makeError(500, `Corrupted workspace-layouts.json: ${err.message}`);
    }
  }

  async _writeDoc(info, doc) {
    walkRejectSymlinksBelow(info.dir, info.rootDir, 'workspace layout dir', { includeLeaf: true });
    assertNoSymlinkOrHardlink(info.filePath, info.rootDir, 'workspace-layouts.json');
    await fs.mkdir(info.dir, { recursive: true });
    const tmpPath = path.join(info.dir, `.${WORKSPACE_LAYOUT_FILE}.${process.pid}.${++this._writeSeq}.tmp`);
    const text = `${JSON.stringify(doc, null, 2).normalize('NFC')}\n`;
    try {
      await fs.writeFile(tmpPath, text, 'utf8');
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await fs.rename(tmpPath, info.filePath);
          break;
        } catch (err) {
          const transient = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
          if (!transient || attempt === 7) throw err;
          await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        }
      }
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  _resolveScopeTarget(scope, projectId) {
    const targetScope = scope ? nfc(scope).trim() : 'user';
    if (!SCOPE_SET.has(targetScope)) {
      throw makeError(400, `Invalid scope "${targetScope}"; expected "user" or "project"`);
    }
    if (targetScope === 'project') {
      if (!projectId) {
        throw makeError(400, 'Project layout scope requires an active managed project');
      }
      return { scope: 'project', info: this._resolveProjectStorePath(projectId) };
    }
    return { scope: 'user', info: this._resolveUserStorePath() };
  }

  _buildMergedPayload(userDoc, projDoc, projectId) {
    const uDoc = userDoc || createEmptyDoc();
    const presets = [
      ...BUILTIN_LAYOUT_PRESETS.map(clonePreset),
      ...uDoc.presets.map(clonePreset),
      ...(projDoc ? projDoc.presets.map(clonePreset) : []),
    ];
    const presetMap = new Map(presets.map((p) => [p.id, p]));
    const activeScope = projDoc ? 'project' : 'user';
    const rawActiveId = projDoc ? projDoc.activeLayoutId : uDoc.activeLayoutId;
    const activeLayoutId = presetMap.has(rawActiveId) ? rawActiveId : 'default';
    const basePreset = presetMap.get(activeLayoutId) || BUILTIN_LAYOUT_PRESETS[0];
    const liveOverrides = projDoc ? (projDoc.liveOverrides || null) : (uDoc.liveOverrides || null);
    const effectiveLayout = mergeLayout(basePreset, liveOverrides);

    return {
      schema: WORKSPACE_LAYOUT_SCHEMA,
      seq: activeScope === 'project' ? (projDoc?.seq ?? 0) : uDoc.seq,
      userSeq: uDoc.seq,
      projectSeq: projDoc ? projDoc.seq : 0,
      hasProjectOverride: Boolean(projDoc),
      projectId: projectId || null,
      activeScope,
      activeLayoutId,
      presets,
      liveOverrides,
      effectiveLayout,
    };
  }

  async load({ projectId = null } = {}) {
    const userInfo = this._resolveUserStorePath();
    const projInfo = projectId ? this._resolveProjectStorePath(projectId) : null;
    const userDoc = await this._enqueue(userInfo.filePath, () => this._readDoc(userInfo, 'user'));
    const projDoc = projInfo
      ? await this._enqueue(projInfo.filePath, () => this._readDoc(projInfo, 'project'))
      : null;
    return this._buildMergedPayload(userDoc, projDoc, projInfo?.projectId || null);
  }

  async applyPreset({ presetId, scope = null, projectId = null, expectedSeq = undefined } = {}) {
    const cleanId = nfc(presetId ?? '').trim();
    if (!cleanId || !SAFE_ID_RE.test(cleanId)) throw makeError(400, 'Invalid presetId');
    const userInfo = this._resolveUserStorePath();
    const projInfo = projectId ? this._resolveProjectStorePath(projectId) : null;

    const userDocSnap = await this._enqueue(userInfo.filePath, () => this._readDoc(userInfo, 'user'));
    const projDocSnap = projInfo ? await this._enqueue(projInfo.filePath, () => this._readDoc(projInfo, 'project')) : null;
    const chosenScope = scope || (projDocSnap ? 'project' : 'user');
    const { scope: targetScope, info } = this._resolveScopeTarget(chosenScope, projectId);
    const allIds = new Set([
      ...BUILTIN_MAP.keys(),
      ...((userDocSnap?.presets) || []).map((p) => p.id),
      ...((projDocSnap?.presets) || []).map((p) => p.id),
    ]);
    if (!allIds.has(cleanId)) {
      throw makeError(404, `Layout preset "${cleanId}" not found`);
    }

    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      doc.activeLayoutId = cleanId;
      doc.liveOverrides = null;
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });

    return this.load({ projectId });
  }

  async saveLiveOverrides({ patch = {}, scope = null, projectId = null, expectedSeq = undefined } = {}) {
    const cleanPatch = validateLayoutPatch(patch, { allowPartial: true });
    let chosenScope = scope;
    if (!chosenScope && projectId) {
      const projInfo = this._resolveProjectStorePath(projectId);
      const projDocSnap = await this._enqueue(projInfo.filePath, () => this._readDoc(projInfo, 'project'));
      chosenScope = projDocSnap ? 'project' : 'user';
    }
    const { scope: targetScope, info } = this._resolveScopeTarget(chosenScope || 'user', projectId);

    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      const merged = doc.liveOverrides ? { ...doc.liveOverrides } : {};
      for (const [k, v] of Object.entries(cleanPatch)) {
        if (k === 'panes' || k === 'collapsed' || k === 'pinned' || k === 'floating' || k === 'activeTabs' || k === 'guides') {
          merged[k] = { ...(merged[k] || {}), ...v };
        } else if (k === 'rightTabOrder') {
          merged.rightTabOrder = [...v];
        } else {
          merged[k] = v;
        }
      }
      doc.liveOverrides = merged;
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });

    return this.load({ projectId });
  }

  async savePreset({ name, layout = {}, scope = 'user', projectId = null, expectedSeq = undefined, activate = true } = {}) {
    const cleanName = nfc(name ?? '').trim();
    if (!cleanName || cleanName.length > 64) {
      throw makeError(400, 'Preset name must be 1..64 characters');
    }
    const cleanBody = validateLayoutPatch(layout, { allowPartial: false });
    const { scope: targetScope, info } = this._resolveScopeTarget(scope, projectId);

    let created = null;
    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      if (doc.presets.length >= MAX_CUSTOM_LAYOUT_PRESETS) {
        throw makeError(400, `Maximum ${MAX_CUSTOM_LAYOUT_PRESETS} custom layout presets reached`);
      }
      const seqNum = doc.nextPresetSeq;
      doc.nextPresetSeq += 1;
      const prefix = targetScope === 'project' ? 'proj_layout' : 'layout';
      const id = `${prefix}_${String(seqNum).padStart(4, '0')}`;
      created = {
        id,
        name: cleanName,
        labelKey: null,
        builtIn: false,
        scope: targetScope,
        ...cleanBody,
      };
      doc.presets.push(created);
      if (activate !== false) {
        doc.activeLayoutId = id;
        doc.liveOverrides = null;
      }
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });

    if (activate !== false && targetScope === 'user' && projectId && created) {
      const projInfo = this._resolveProjectStorePath(projectId);
      await this._enqueue(projInfo.filePath, async () => {
        const projDoc = await this._readDoc(projInfo, 'project');
        if (projDoc) {
          projDoc.activeLayoutId = created.id;
          projDoc.liveOverrides = null;
          projDoc.seq += 1;
          await this._writeDoc(projInfo, projDoc);
        }
      });
    }

    const workspaceLayouts = await this.load({ projectId });
    return { preset: created, workspaceLayouts };
  }

  async updatePreset(presetId, { name, layout, scope = 'user', projectId = null, expectedSeq = undefined } = {}) {
    const cleanId = nfc(presetId ?? '').trim();
    if (!SAFE_ID_RE.test(cleanId)) throw makeError(400, 'Invalid presetId');
    if (BUILTIN_MAP.has(cleanId)) {
      throw makeError(403, `Cannot modify built-in layout preset "${cleanId}"`);
    }
    const { scope: targetScope, info } = this._resolveScopeTarget(scope, projectId);

    let updated = null;
    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      const idx = doc.presets.findIndex((p) => p.id === cleanId);
      if (idx === -1) throw makeError(404, `Custom preset "${cleanId}" not found in ${targetScope} scope`);
      const cur = doc.presets[idx];
      const nextName = name !== undefined ? nfc(name).trim() : cur.name;
      if (!nextName || nextName.length > 64) {
        throw makeError(400, 'Preset name must be 1..64 characters');
      }
      const nextBody = layout !== undefined
        ? mergeLayout(cur, validateLayoutPatch(layout, { allowPartial: true }))
        : mergeLayout(DEFAULT_LAYOUT_BODY, cur);
      updated = {
        id: cur.id,
        name: nextName,
        labelKey: null,
        builtIn: false,
        scope: targetScope,
        ...nextBody,
      };
      doc.presets[idx] = updated;
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });

    const workspaceLayouts = await this.load({ projectId });
    return { preset: updated, workspaceLayouts };
  }

  async duplicatePreset(presetId, { name = null, scope = 'user', projectId = null, expectedSeq = undefined } = {}) {
    const cleanId = nfc(presetId ?? '').trim();
    if (!SAFE_ID_RE.test(cleanId)) throw makeError(400, 'Invalid presetId');
    const merged = await this.load({ projectId });
    const src = merged.presets.find((p) => p.id === cleanId);
    if (!src) throw makeError(404, `Layout preset "${cleanId}" not found`);
    const nextName = nfc(name || `${src.name} (Copy)`).trim().slice(0, 64);
    const { id: _i, name: _n, labelKey: _l, builtIn: _b, scope: _s, ...body } = src;
    return this.savePreset({ name: nextName, layout: body, scope, projectId, expectedSeq });
  }

  async deletePreset(presetId, { scope = 'user', projectId = null, expectedSeq = undefined } = {}) {
    const cleanId = nfc(presetId ?? '').trim();
    if (!SAFE_ID_RE.test(cleanId)) throw makeError(400, 'Invalid presetId');
    if (BUILTIN_MAP.has(cleanId)) {
      throw makeError(403, `Cannot delete built-in layout preset "${cleanId}"`);
    }
    const { scope: targetScope, info } = this._resolveScopeTarget(scope, projectId);

    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      const idx = doc.presets.findIndex((p) => p.id === cleanId);
      if (idx === -1) throw makeError(404, `Custom preset "${cleanId}" not found in ${targetScope} scope`);
      doc.presets.splice(idx, 1);
      if (doc.activeLayoutId === cleanId) {
        doc.activeLayoutId = 'default';
        doc.liveOverrides = null;
      }
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });

    if (targetScope === 'user' && projectId) {
      const projInfo = this._resolveProjectStorePath(projectId);
      await this._enqueue(projInfo.filePath, async () => {
        const projDoc = await this._readDoc(projInfo, 'project');
        if (projDoc && projDoc.activeLayoutId === cleanId) {
          projDoc.activeLayoutId = 'default';
          projDoc.liveOverrides = null;
          projDoc.seq += 1;
          await this._writeDoc(projInfo, projDoc);
        }
      });
    }

    return this.load({ projectId });
  }

  async resetToDefault({ scope = 'user', clearProjectOverride = false, projectId = null, expectedSeq = undefined } = {}) {
    if (clearProjectOverride && projectId) {
      const projInfo = this._resolveProjectStorePath(projectId);
      let hadProjDoc = false;
      await this._enqueue(projInfo.filePath, async () => {
        const doc = await this._readDoc(projInfo, 'project');
        if (doc) {
          hadProjDoc = true;
          checkExpectedSeq(doc, expectedSeq);
          await fs.unlink(projInfo.filePath).catch((err) => {
            if (err?.code !== 'ENOENT') throw err;
          });
        }
      });
      const userInfo = this._resolveUserStorePath();
      await this._enqueue(userInfo.filePath, async () => {
        const uDoc = (await this._readDoc(userInfo, 'user')) || createEmptyDoc();
        if (!hadProjDoc) checkExpectedSeq(uDoc, expectedSeq);
        uDoc.activeLayoutId = 'default';
        uDoc.liveOverrides = null;
        uDoc.seq += 1;
        await this._writeDoc(userInfo, uDoc);
      });
      return this.load({ projectId });
    }

    const { scope: targetScope, info } = this._resolveScopeTarget(scope, projectId);
    await this._enqueue(info.filePath, async () => {
      const doc = (await this._readDoc(info, targetScope)) || createEmptyDoc();
      checkExpectedSeq(doc, expectedSeq);
      doc.activeLayoutId = 'default';
      doc.liveOverrides = null;
      doc.seq += 1;
      await this._writeDoc(info, doc);
    });
    return this.load({ projectId });
  }
}

export default {
  WORKSPACE_LAYOUT_SCHEMA,
  WORKSPACE_LAYOUT_FILE,
  USER_LIBRARY_DIR,
  BUILTIN_LAYOUT_PRESETS,
  ALLOWED_WORKSPACE_MODES,
  ALLOWED_LEFT_TABS,
  ALLOWED_RIGHT_TABS,
  ALLOWED_LAYOUT_SCOPES,
  validateLayoutPatch,
  WorkspaceLayoutStore,
};
