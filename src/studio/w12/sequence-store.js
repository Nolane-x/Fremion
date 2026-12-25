/**
 * Fremion Studio — Wave 12 Sequence & Shot Manager Store (`W12-M3`, `ADR-057`)
 *
 * Manages multi-shot film/episode sequences persisted at `projects/<slug>/sequence.json`
 * with schema `'fremion.sequence/v1'`:
 * - Ordered Chapters / Acts (`chapters[]`) with Obsidian color allowlist
 * - Ordered Shots (`shots[]`) with in/out trim, fps, transitions, workflow status, tags, goals
 * - Scene scaffolding via `PROJECT_TEMPLATES` / `buildTemplateSceneSource` with clean rollback
 * - Batch operations (status, transition, chapter, tagsAdd/tagsRemove, applyTemplate)
 * - Continuity Auditor (`auditSequenceContinuity`) detecting 9 structural/media issues
 * - Render Plan Builder (`buildSequenceRenderPlan`) computing monotonic global frame offsets
 * - Standalone read-only synthesized fallback for legacy scenes outside `projects/`
 *
 * Zero external runtime dependencies, zero unseeded RNG, zero wall-clock calls.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { canonicalizePath } from '../board-store.js';
import {
  PROJECT_TEMPLATES,
  buildTemplateSceneSource,
} from '../collab-helpers.js';
import {
  PROJECT_MANIFEST_FILE,
  assertValidRelPath,
  assertValidSlug,
  normalizeSlug,
  parseSafeJson,
} from './project-store.js';

export const SEQUENCE_SCHEMA = 'fremion.sequence/v1';
export const SEQUENCE_FILE = 'sequence.json';

export const CHAPTER_COLORS = Object.freeze([
  '#EAB308',
  '#60A5FA',
  '#F87171',
  '#14B8A6',
  '#A1A1AA',
  '#F5F5F7',
]);

export const TRANSITION_TYPES = Object.freeze([
  'cut',
  'fade',
  'dipToBlack',
  'wipe',
]);

export const SHOT_STATUSES = Object.freeze([
  'idea',
  'draft',
  'animating',
  'review',
  'approved',
  'rendered',
]);

export const SUGGESTED_SEQ_FPS = Object.freeze([24, 30, 45, 60]);

export const ALLOWED_SEQUENCE_TOP_KEYS = Object.freeze([
  'schema',
  'seq',
  'projectId',
  'title',
  'fps',
  'nextIdNum',
  'chapters',
  'shots',
]);

const ALLOWED_SEQUENCE_TOP_KEY_SET = new Set(ALLOWED_SEQUENCE_TOP_KEYS);
const ALLOWED_CHAPTER_KEYS = new Set(['id', 'title', 'color', 'order', 'collapsed', 'notes']);
const ALLOWED_SHOT_KEYS = new Set([
  'id',
  'title',
  'sceneRelPath',
  'chapterId',
  'order',
  'durationFrames',
  'inFrame',
  'outFrame',
  'fps',
  'transitionIn',
  'status',
  'tags',
  'notes',
  'goal',
  'thumbnailHint',
  'templateUsed',
]);
const ALLOWED_TRANSITION_KEYS = new Set(['type', 'durationFrames']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const EXCLUDED_SCAN_DIRS = new Set(['.fremion', 'node_modules', 'dist', '.git', 'assets']);
const FORBIDDEN_SCENE_SEGMENTS = new Set(['.fremion', 'fremion.project.json', 'sequence.json']);
const ALLOWED_BATCH_KEYS = new Set([
  'shotIds',
  'status',
  'transitionIn',
  'chapterId',
  'tagsAdd',
  'tagsRemove',
  'applyTemplate',
]);
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 48;
const MAX_TITLE_LENGTH = 160;
const MAX_NOTES_LENGTH = 2000;
const MAX_GOAL_LENGTH = 400;
const MAX_HINT_LENGTH = 160;
const MAX_SHOTS = 500;
const MAX_CHAPTERS = 100;
const DEFAULT_SHOT_DURATION = 300;
const DEFAULT_FPS = 60;

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function makeError(statusCode, message, code = null) {
  const err = new Error(nfc(message));
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertPlainObject(val, label) {
  if (!isPlainObject(val)) {
    throw makeError(400, `${label} must be a plain JSON object`);
  }
  for (const key of Object.keys(val)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeError(400, `Forbidden prototype key "${key}" in ${label}`);
    }
  }
}

function assertAllowedKeys(obj, allowSet, label) {
  assertPlainObject(obj, label);
  for (const key of Object.keys(obj)) {
    if (!allowSet.has(key)) {
      throw makeError(400, `Unknown key "${key}" in ${label}`);
    }
  }
}

function isUnderDir(candidatePath, baseDir, { allowEqual = false } = {}) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCand = path.resolve(candidatePath);
  const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const cmpCand = process.platform === 'win32' ? resolvedCand.toLowerCase() : resolvedCand;
  if (cmpCand === cmpBase) return allowEqual;
  const rel = path.relative(cmpBase, cmpCand);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

function compareAscii(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeId(raw, label = 'id') {
  const s = nfc(raw).trim().toLowerCase();
  if (!s || !ID_RE.test(s) || s.includes('..') || s.includes('/') || s.includes('\\')) {
    throw makeError(400, `Invalid ${label} "${raw}": must match ${ID_RE}`);
  }
  return s;
}

function normalizeColor(raw) {
  const s = nfc(raw || CHAPTER_COLORS[0]).trim().toUpperCase();
  if (!CHAPTER_COLORS.includes(s)) {
    throw makeError(400, `Invalid chapter color "${raw}"; expected one of ${CHAPTER_COLORS.join(', ')}`);
  }
  return s;
}

function normalizeFps(raw, fallback = DEFAULT_FPS) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 240) {
    throw makeError(400, `Invalid fps "${raw}"; expected a positive finite number in (0, 240]`);
  }
  return n;
}

function normalizeTags(raw) {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : null;
  if (!arr) {
    throw makeError(400, 'tags must be an array of strings or comma-separated string');
  }
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = nfc(item).trim().slice(0, MAX_TAG_LENGTH);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function normalizeTransition(raw, label = 'transitionIn') {
  if (raw === undefined || raw === null) {
    return { type: 'cut', durationFrames: 0 };
  }
  assertAllowedKeys(raw, ALLOWED_TRANSITION_KEYS, label);
  const type = nfc(raw.type || 'cut').trim();
  if (!TRANSITION_TYPES.includes(type)) {
    throw makeError(400, `Invalid ${label}.type "${type}"; expected one of ${TRANSITION_TYPES.join(', ')}`);
  }
  const dur = raw.durationFrames === undefined ? 0 : Number(raw.durationFrames);
  if (!Number.isInteger(dur) || dur < 0) {
    throw makeError(400, `${label}.durationFrames must be an integer >= 0`);
  }
  if (type === 'cut' && dur > 0) {
    return { type: 'cut', durationFrames: 0 };
  }
  return { type, durationFrames: dur };
}

function normalizeStatus(raw, fallback = 'draft') {
  const s = nfc(raw === undefined || raw === null ? fallback : raw).trim();
  if (!SHOT_STATUSES.includes(s)) {
    throw makeError(400, `Invalid shot status "${s}"; expected one of ${SHOT_STATUSES.join(', ')}`);
  }
  return s;
}

function normalizeSceneRelPath(rawRel, label = 'sceneRelPath') {
  const rel = assertValidRelPath(rawRel, label);
  const segs = rel.split('/');
  for (const seg of segs) {
    if (FORBIDDEN_SCENE_SEGMENTS.has(seg.toLowerCase())) {
      throw makeError(403, `${label} cannot reference protected path segment "${seg}"`);
    }
  }
  if (!/\.(?:js|mjs)$/i.test(rel)) {
    throw makeError(400, `${label} must point to a .js or .mjs scene file`);
  }
  return toPosix(rel);
}

function normalizeChapter(raw, index, label = 'chapter') {
  assertAllowedKeys(raw, ALLOWED_CHAPTER_KEYS, label);
  const id = normalizeId(raw.id, `${label}.id`);
  const title = nfc(raw.title || id).trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) throw makeError(400, `${label}.title must be non-empty`);
  const order = raw.order === undefined ? index : Number(raw.order);
  if (!Number.isInteger(order) || order < 0) {
    throw makeError(400, `${label}.order must be an integer >= 0`);
  }
  return {
    id,
    title,
    color: normalizeColor(raw.color),
    order,
    collapsed: Boolean(raw.collapsed),
    notes: nfc(raw.notes || '').slice(0, MAX_NOTES_LENGTH),
  };
}

function normalizeShot(raw, index, { defaultFps = DEFAULT_FPS, allowInvalidRange = false } = {}, label = 'shot') {
  assertAllowedKeys(raw, ALLOWED_SHOT_KEYS, label);
  const id = normalizeId(raw.id, `${label}.id`);
  const title = nfc(raw.title || id).trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) throw makeError(400, `${label}.title must be non-empty`);
  const sceneRelPath = normalizeSceneRelPath(raw.sceneRelPath, `${label}.sceneRelPath`);
  const chapterId = (raw.chapterId === undefined || raw.chapterId === null || raw.chapterId === '')
    ? null
    : normalizeId(raw.chapterId, `${label}.chapterId`);
  const order = raw.order === undefined ? index : Number(raw.order);
  if (!Number.isInteger(order) || order < 0) {
    throw makeError(400, `${label}.order must be an integer >= 0`);
  }
  const durationFrames = raw.durationFrames === undefined ? DEFAULT_SHOT_DURATION : Number(raw.durationFrames);
  if (!Number.isInteger(durationFrames) || durationFrames < 1) {
    throw makeError(400, `${label}.durationFrames must be an integer >= 1`);
  }
  const inFrame = raw.inFrame === undefined ? 0 : Number(raw.inFrame);
  const outFrame = raw.outFrame === undefined ? durationFrames : Number(raw.outFrame);
  if (!Number.isInteger(inFrame) || inFrame < 0) {
    throw makeError(400, `${label}.inFrame must be an integer >= 0`);
  }
  if (!Number.isInteger(outFrame) || (!allowInvalidRange && (outFrame <= inFrame || outFrame > durationFrames))) {
    throw makeError(400, `${label}.outFrame (${outFrame}) must be an integer in (inFrame=${inFrame}, durationFrames=${durationFrames}]`);
  }
  const fps = normalizeFps(raw.fps, defaultFps);
  const transitionIn = normalizeTransition(raw.transitionIn, `${label}.transitionIn`);
  const status = normalizeStatus(raw.status, 'draft');
  const tags = normalizeTags(raw.tags);
  const notes = nfc(raw.notes || '').slice(0, MAX_NOTES_LENGTH);
  const goal = nfc(raw.goal || '').slice(0, MAX_GOAL_LENGTH);
  const thumbnailHint = nfc(raw.thumbnailHint || '').slice(0, MAX_HINT_LENGTH);
  const templateUsed = raw.templateUsed === null || raw.templateUsed === undefined || raw.templateUsed === ''
    ? null
    : nfc(raw.templateUsed).trim().slice(0, 64);

  return {
    id,
    title,
    sceneRelPath,
    chapterId,
    order,
    durationFrames,
    inFrame,
    outFrame,
    fps,
    transitionIn,
    status,
    tags,
    notes,
    goal,
    thumbnailHint,
    templateUsed,
  };
}

export function validateSequence(raw, { expectedProjectId = null, allowInvalidRange = false } = {}) {
  assertAllowedKeys(raw, ALLOWED_SEQUENCE_TOP_KEY_SET, SEQUENCE_FILE);
  if (raw.schema !== SEQUENCE_SCHEMA) {
    throw makeError(400, `Invalid sequence schema "${raw.schema}"; expected "${SEQUENCE_SCHEMA}"`);
  }
  const seq = Number(raw.seq);
  if (!Number.isInteger(seq) || seq < 0) {
    throw makeError(400, 'sequence.seq must be a non-negative integer');
  }
  const projectId = assertValidSlug(raw.projectId, 'projectId');
  if (expectedProjectId && projectId !== expectedProjectId) {
    throw makeError(400, `Sequence projectId "${projectId}" does not match "${expectedProjectId}"`);
  }
  const title = nfc(raw.title || projectId).trim().slice(0, MAX_TITLE_LENGTH);
  if (!title) throw makeError(400, 'sequence.title must be non-empty');
  const fps = normalizeFps(raw.fps, DEFAULT_FPS);
  const nextIdNum = raw.nextIdNum === undefined ? 1 : Number(raw.nextIdNum);
  if (!Number.isInteger(nextIdNum) || nextIdNum < 1) {
    throw makeError(400, 'sequence.nextIdNum must be an integer >= 1');
  }

  if (!Array.isArray(raw.chapters)) {
    throw makeError(400, 'sequence.chapters must be an array');
  }
  if (raw.chapters.length > MAX_CHAPTERS) {
    throw makeError(400, `sequence.chapters exceeds maximum of ${MAX_CHAPTERS}`);
  }
  const chapters = [];
  const chapterIds = new Set();
  for (let i = 0; i < raw.chapters.length; i++) {
    const ch = normalizeChapter(raw.chapters[i], i, `chapters[${i}]`);
    if (chapterIds.has(ch.id)) {
      throw makeError(400, `Duplicate chapter id "${ch.id}"`);
    }
    chapterIds.add(ch.id);
    chapters.push(ch);
  }
  chapters.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
  chapters.forEach((ch, idx) => { ch.order = idx; });

  if (!Array.isArray(raw.shots)) {
    throw makeError(400, 'sequence.shots must be an array');
  }
  if (raw.shots.length > MAX_SHOTS) {
    throw makeError(400, `sequence.shots exceeds maximum of ${MAX_SHOTS}`);
  }
  const shots = [];
  const shotIds = new Set();
  for (let i = 0; i < raw.shots.length; i++) {
    const sh = normalizeShot(raw.shots[i], i, { defaultFps: fps, allowInvalidRange }, `shots[${i}]`);
    if (shotIds.has(sh.id)) {
      throw makeError(400, `Duplicate shot id "${sh.id}"`);
    }
    if (sh.chapterId && !chapterIds.has(sh.chapterId)) {
      throw makeError(400, `Shot "${sh.id}" references unknown chapterId "${sh.chapterId}"`);
    }
    shotIds.add(sh.id);
    shots.push(sh);
  }
  shots.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
  shots.forEach((sh, idx) => { sh.order = idx; });

  return {
    schema: SEQUENCE_SCHEMA,
    seq,
    projectId,
    title,
    fps,
    nextIdNum,
    chapters,
    shots,
  };
}

export function computeSequenceRenderPlan(sequence) {
  const fps = normalizeFps(sequence?.fps, DEFAULT_FPS);
  const chapters = Array.isArray(sequence?.chapters)
    ? [...sequence.chapters].sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id))
    : [];
  const sortedShots = Array.isArray(sequence?.shots)
    ? [...sequence.shots].sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id))
    : [];

  const plannedShots = [];
  let cursor = 0;
  let prevTrimLength = 0;
  let prevStartFrame = 0;
  let totalDurationSecAccum = 0;
  let hasMixedFps = false;

  for (let i = 0; i < sortedShots.length; i++) {
    const shot = sortedShots[i];
    const shotFps = (shot.fps === undefined || shot.fps === null || shot.fps === '')
      ? fps
      : normalizeFps(shot.fps, fps);
    if (shotFps !== fps) hasMixedFps = true;
    const trimLength = Math.max(0, Number(shot.outFrame) - Number(shot.inFrame));
    const trans = shot.transitionIn || { type: 'cut', durationFrames: 0 };
    const rawOverlap = trans.type === 'cut' ? 0 : Math.max(0, Number(trans.durationFrames) || 0);
    // For global timeline packing, overlap cannot pull startFrame before 0 or before prev shot start
    const overlapFrames = i === 0 ? 0 : Math.min(rawOverlap, prevTrimLength, trimLength);
    const startFrame = i === 0 ? 0 : Math.max(prevStartFrame, cursor - overlapFrames);
    const endFrame = Math.max(startFrame, startFrame + trimLength);
    const effectiveAdvance = i === 0 ? trimLength : Math.max(0, endFrame - cursor);
    const durationSec = trimLength / shotFps;
    totalDurationSecAccum += effectiveAdvance / shotFps;

    plannedShots.push({
      id: shot.id,
      title: shot.title,
      sceneRelPath: shot.sceneRelPath,
      chapterId: shot.chapterId ?? null,
      order: i,
      status: shot.status,
      fps: shotFps,
      inFrame: Number(shot.inFrame),
      outFrame: Number(shot.outFrame),
      trimLength,
      transitionIn: { type: trans.type, durationFrames: Number(trans.durationFrames) || 0 },
      overlapFrames: i === 0 ? 0 : Math.max(0, cursor - startFrame),
      startFrame,
      endFrame,
      durationSec: Number(durationSec.toFixed(4)),
    });

    cursor = Math.max(cursor, endFrame);
    prevStartFrame = startFrame;
    prevTrimLength = trimLength;
  }

  const chapterSpans = chapters.map((ch) => {
    const memberShots = plannedShots.filter((s) => s.chapterId === ch.id);
    const startFrame = memberShots.length > 0 ? Math.min(...memberShots.map((s) => s.startFrame)) : null;
    const endFrame = memberShots.length > 0 ? Math.max(...memberShots.map((s) => s.endFrame)) : null;
    return {
      id: ch.id,
      title: ch.title,
      color: ch.color,
      order: ch.order,
      collapsed: Boolean(ch.collapsed),
      shotCount: memberShots.length,
      startFrame,
      endFrame,
      durationFrames: (startFrame !== null && endFrame !== null) ? (endFrame - startFrame) : 0,
    };
  });

  const totalFrames = cursor;
  const totalDurationSec = Number((hasMixedFps ? totalDurationSecAccum : (totalFrames / fps)).toFixed(4));

  return {
    schema: SEQUENCE_SCHEMA,
    projectId: sequence?.projectId ?? null,
    title: nfc(sequence?.title || ''),
    fps,
    totalFrames,
    totalDurationSec,
    shotCount: plannedShots.length,
    chapters: chapterSpans,
    shots: plannedShots,
  };
}

async function sleepMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeFileAtomic(filePath, content, seqHint = 0) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${seqHint}`;
  const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  await fs.writeFile(tempPath, data);
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tempPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
        await sleepMs(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  await fs.unlink(tempPath).catch(() => {});
  throw lastErr;
}

async function assertNoSymlinkOrHardlink(baseDir, relPath, { allowMissingLeaf = false, allowDir = false } = {}) {
  const realBase = canonicalizePath(baseDir);
  const safeRel = assertValidRelPath(relPath, 'path');
  const segs = safeRel.split('/');
  let cur = realBase;
  for (let i = 0; i < segs.length; i++) {
    const isLeaf = i === segs.length - 1;
    cur = path.join(cur, segs[i]);
    let st;
    try {
      st = await fs.lstat(cur);
    } catch (err) {
      if (err?.code === 'ENOENT' && allowMissingLeaf) {
        const missingFull = path.join(realBase, ...segs);
        if (!isUnderDir(missingFull, realBase)) {
          throw makeError(403, `Path escapes project root: "${safeRel}"`);
        }
        return { absPath: missingFull, relPath: safeRel, exists: false, stat: null };
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symbolic link rejected at "${safeRel}"`);
    }
    if (!isLeaf && !st.isDirectory()) {
      throw makeError(400, `Intermediate segment is not a directory: "${safeRel}"`);
    }
    if (isLeaf) {
      if (st.isDirectory() && !allowDir) {
        throw makeError(400, `Expected regular file, got directory: "${safeRel}"`);
      }
      if (!st.isDirectory() && !st.isFile()) {
        throw makeError(403, `Special file rejected at "${safeRel}"`);
      }
      if (st.isFile() && st.nlink > 1) {
        throw makeError(403, `Hardlink rejected (nlink=${st.nlink}) at "${safeRel}"`);
      }
    }
    const realCur = canonicalizePath(cur);
    if (!isUnderDir(realCur, realBase)) {
      throw makeError(403, `Canonical path escapes project root: "${safeRel}"`);
    }
  }
  return { absPath: cur, relPath: safeRel, exists: true, stat: await fs.lstat(cur) };
}

function stripJsCommentsPreserveStrings(sourceText) {
  let out = '';
  let i = 0;
  const len = sourceText.length;
  while (i < len) {
    const ch = sourceText[i];
    const next = sourceText[i + 1];
    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && sourceText[i] !== '\n') i += 1;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sourceText[i] === '*' && sourceText[i + 1] === '/')) {
        if (sourceText[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    // String / template literals
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = sourceText[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += sourceText[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractRelativeAssetRefs(sourceText) {
  const refs = new Set();
  if (typeof sourceText !== 'string' || !sourceText) return [];
  const stripped = stripJsCommentsPreserveStrings(sourceText);
  // Detect quoted relative asset paths: './foo.png', '../assets/bar.svg', 'assets/x.wav'
  const re = /['"`]((?:\.\.?\/|assets\/)[^'"`\s?#]+\.(?:png|jpg|jpeg|webp|svg|gif|wav|mp3|ogg|m4a|json|geojson|topojson|vtt|srt))['"`]/gi;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    refs.add(nfc(m[1]));
  }
  return [...refs];
}

function hasDraftBoardElements(boardJson) {
  if (!boardJson || !Array.isArray(boardJson.elements)) return false;
  return boardJson.elements.some((elem) => {
    if (!elem || elem.isDeleted === true) return false;
    return elem.customData?.fremionBoard?.draft === true;
  });
}

export class SequenceStore {
  constructor({
    workspaceRoot,
    projectsRoot = null,
    assetsRoot = null,
    queues = null,
  } = {}) {
    if (!workspaceRoot) throw new TypeError('SequenceStore requires workspaceRoot');
    this.workspaceRoot = canonicalizePath(workspaceRoot);
    this.projectsRoot = canonicalizePath(projectsRoot ?? path.join(this.workspaceRoot, 'projects'));
    this.assetsRoot = canonicalizePath(assetsRoot ?? path.join(this.workspaceRoot, 'assets'));
    this._queues = queues instanceof Map ? queues : new Map();
  }

  _enqueue(key, fn) {
    const k = String(key);
    const prev = this._queues.get(k) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this._queues.set(k, tail);
    tail.finally(() => {
      if (this._queues.get(k) === tail) {
        this._queues.delete(k);
      }
    });
    return next;
  }

  async _getProjectDir(projectId) {
    const slug = assertValidSlug(projectId, 'projectId');
    const rootStat = await fs.lstat(this.projectsRoot).catch(() => null);
    if (!rootStat || !rootStat.isDirectory()) {
      throw makeError(404, `Project "${slug}" not found`, 'ENOENT');
    }
    const realRoot = canonicalizePath(this.projectsRoot);
    const dir = path.join(realRoot, slug);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st) {
      throw makeError(404, `Project "${slug}" not found`, 'ENOENT');
    }
    if (st.isSymbolicLink()) {
      throw makeError(403, `Symbolic link project directory rejected: "${slug}"`);
    }
    if (!st.isDirectory()) {
      throw makeError(400, `Project path is not a directory: "${slug}"`);
    }
    const realDir = canonicalizePath(dir);
    if (!isUnderDir(realDir, realRoot)) {
      throw makeError(403, `Project path escapes projects root: "${slug}"`);
    }
    return { slug, dir: realDir };
  }

  async _readProjectManifest(dir) {
    const checked = await assertNoSymlinkOrHardlink(dir, PROJECT_MANIFEST_FILE, { allowMissingLeaf: true });
    if (!checked.exists) return null;
    try {
      const raw = await fs.readFile(checked.absPath, 'utf8');
      return parseSafeJson(raw, PROJECT_MANIFEST_FILE);
    } catch {
      return null;
    }
  }

  async _discoverProjectScenes(dir) {
    const found = [];
    const walk = async (curDir, relPrefix) => {
      const entries = await fs.readdir(curDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const name = entry.name;
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        const full = path.join(curDir, name);
        if (entry.isDirectory()) {
          if (EXCLUDED_SCAN_DIRS.has(name.toLowerCase()) || name.startsWith('.')) continue;
          await walk(full, rel);
        } else if (entry.isFile() && /\.(?:js|mjs)$/i.test(name)) {
          const st = await fs.lstat(full).catch(() => null);
          if (!st || st.isSymbolicLink() || st.nlink > 1) continue;
          const isScene = name === 'scene.js'
            || rel.startsWith('scenes/')
            || await fs.readFile(full, 'utf8').then((src) => /defineScene\s*\(/.test(src)).catch(() => false);
          if (isScene) {
            found.push(toPosix(rel));
          }
        }
      }
    };
    await walk(dir, '');
    found.sort(compareAscii);
    return found;
  }

  _defaultSequence(slug, manifest, discoveredScenes) {
    const fps = normalizeFps(manifest?.settings?.fps, DEFAULT_FPS);
    const title = nfc(manifest?.title || slug);
    const defaultScene = manifest?.defaultScene
      ? toPosix(manifest.defaultScene)
      : (discoveredScenes[0] || null);

    const shots = [];
    if (defaultScene && discoveredScenes.includes(defaultScene)) {
      shots.push({
        id: 'shot-1',
        title: nfc(title),
        sceneRelPath: defaultScene,
        chapterId: null,
        order: 0,
        durationFrames: DEFAULT_SHOT_DURATION,
        inFrame: 0,
        outFrame: DEFAULT_SHOT_DURATION,
        fps,
        transitionIn: { type: 'cut', durationFrames: 0 },
        status: 'draft',
        tags: [],
        notes: '',
        goal: '',
        thumbnailHint: '',
        templateUsed: manifest?.template || null,
      });
    }

    return {
      schema: SEQUENCE_SCHEMA,
      seq: 0,
      projectId: slug,
      title,
      fps,
      nextIdNum: shots.length + 1,
      chapters: [],
      shots,
    };
  }

  async _loadSequenceInternal(slug, dir, { allowInvalidRange = false } = {}) {
    const checked = await assertNoSymlinkOrHardlink(dir, SEQUENCE_FILE, { allowMissingLeaf: true });
    const manifest = await this._readProjectManifest(dir);
    const discoveredScenes = await this._discoverProjectScenes(dir);
    if (!checked.exists) {
      const def = this._defaultSequence(slug, manifest, discoveredScenes);
      return { sequence: def, existsOnDisk: false, manifest, discoveredScenes };
    }
    const rawText = await fs.readFile(checked.absPath, 'utf8');
    const parsed = parseSafeJson(rawText, SEQUENCE_FILE);
    const sequence = validateSequence(parsed, { expectedProjectId: slug, allowInvalidRange });
    return { sequence, existsOnDisk: true, manifest, discoveredScenes };
  }

  async _saveSequenceInternal(dir, sequence) {
    const checked = await assertNoSymlinkOrHardlink(dir, SEQUENCE_FILE, { allowMissingLeaf: true });
    const json = `${JSON.stringify(sequence, null, 2)}\n`;
    await writeFileAtomic(checked.absPath, json, sequence.seq);
  }

  _buildResponseEnvelope(sequence, discoveredScenes) {
    const usedSet = new Set(sequence.shots.map((s) => s.sceneRelPath.toLowerCase()));
    const unassignedScenes = discoveredScenes.filter((rel) => !usedSet.has(rel.toLowerCase()));
    const renderPlan = computeSequenceRenderPlan(sequence);
    return {
      ...sequence,
      readOnly: false,
      unassignedScenes,
      discoveredScenes,
      renderPlan,
    };
  }

  _allocId(sequence, prefix) {
    let n = Math.max(1, Number(sequence.nextIdNum) || 1);
    const existing = new Set([
      ...sequence.shots.map((s) => s.id),
      ...sequence.chapters.map((c) => c.id),
    ]);
    let candidate = `${prefix}-${n}`;
    while (existing.has(candidate)) {
      n += 1;
      candidate = `${prefix}-${n}`;
    }
    sequence.nextIdNum = n + 1;
    return candidate;
  }

  async getSequence(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
    return this._buildResponseEnvelope(sequence, discoveredScenes);
  }

  async saveSequence(projectId, nextSeqPayload, { expectedSeq = undefined } = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertPlainObject(nextSeqPayload, SEQUENCE_FILE);
      if (nextSeqPayload.schema !== SEQUENCE_SCHEMA) {
        throw makeError(400, `Invalid sequence schema "${nextSeqPayload.schema}"; expected "${SEQUENCE_SCHEMA}"`);
      }
      if (nextSeqPayload.projectId !== slug) {
        throw makeError(400, `Sequence projectId "${nextSeqPayload.projectId}" does not match "${slug}"`);
      }
      const incomingSeq = nextSeqPayload.seq;
      if (typeof incomingSeq !== 'number' || !Number.isInteger(incomingSeq) || incomingSeq < 0) {
        throw makeError(400, 'sequence.seq must be a non-negative integer');
      }
      const incomingNextIdNum = nextSeqPayload.nextIdNum;
      if (typeof incomingNextIdNum !== 'number' || !Number.isInteger(incomingNextIdNum) || incomingNextIdNum < 1) {
        throw makeError(400, 'sequence.nextIdNum must be an integer >= 1');
      }
      const { sequence: current, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      if (expectedSeq !== undefined && expectedSeq !== null) {
        if (!Number.isInteger(expectedSeq) || expectedSeq < 0) {
          throw makeError(400, 'expectedSeq must be a non-negative integer');
        }
        if (current.seq !== expectedSeq) {
          throw makeError(409, `Sequence conflict: expected seq=${expectedSeq}, current seq=${current.seq}`, 'CONFLICT');
        }
      }
      const merged = {
        ...nextSeqPayload,
        schema: SEQUENCE_SCHEMA,
        projectId: slug,
        seq: current.seq + 1,
        nextIdNum: Math.max(current.nextIdNum || 1, incomingNextIdNum),
      };
      const validated = validateSequence(merged, { expectedProjectId: slug });
      // Ensure every shot's sceneRelPath stays strictly inside project dir & rejects symlinks/hardlinks
      for (const sh of validated.shots) {
        await assertNoSymlinkOrHardlink(dir, sh.sceneRelPath, { allowMissingLeaf: true });
      }
      await this._saveSequenceInternal(dir, validated);
      return this._buildResponseEnvelope(validated, discoveredScenes);
    });
  }

  async addShot(projectId, opts = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertPlainObject(opts, 'addShot payload');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      if (sequence.shots.length >= MAX_SHOTS) {
        throw makeError(400, `Sequence shot limit (${MAX_SHOTS}) reached`);
      }

      const id = opts.id ? normalizeId(opts.id, 'shot.id') : this._allocId(sequence, 'shot');
      if (sequence.shots.some((s) => s.id === id) || sequence.chapters.some((c) => c.id === id)) {
        throw makeError(409, `Id "${id}" already exists in sequence`);
      }

      const title = nfc(opts.title || id).trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) throw makeError(400, 'Shot title must be non-empty');

      const chapterId = opts.chapterId ? normalizeId(opts.chapterId, 'shot.chapterId') : null;
      if (chapterId && !sequence.chapters.some((c) => c.id === chapterId)) {
        throw makeError(400, `Unknown chapterId "${chapterId}"`);
      }

      let scaffoldedAbsPath = null;
      let sceneRelPath = null;
      let templateUsed = opts.templateUsed ? nfc(opts.templateUsed).trim().slice(0, 64) : null;

      try {
        if (opts.scaffoldTemplate) {
          const tpl = nfc(opts.scaffoldTemplate).trim();
          if (!PROJECT_TEMPLATES.includes(tpl)) {
            throw makeError(400, `Unknown scaffoldTemplate "${tpl}"; expected one of ${PROJECT_TEMPLATES.join(', ')}`);
          }
          const rawShotSlug = opts.shotSlug || normalizeSlug(title || id);
          const shotSlug = assertValidSlug(rawShotSlug, 'shotSlug');
          sceneRelPath = `scenes/${shotSlug}.js`;
          const checked = await assertNoSymlinkOrHardlink(dir, sceneRelPath, { allowMissingLeaf: true });
          if (checked.exists) {
            throw makeError(409, `Scene file "${sceneRelPath}" already exists`);
          }
          const importTarget = isUnderDir(this.projectsRoot, this.workspaceRoot)
            ? path.join(this.workspaceRoot, 'src', 'index.js')
            : path.join(path.dirname(this.projectsRoot), 'src', 'index.js');
          const canonicalImportTarget = canonicalizePath(importTarget);
          let relImport = toPosix(path.relative(path.dirname(checked.absPath), canonicalImportTarget));
          if (path.isAbsolute(relImport) || /^[A-Za-z]:/.test(relImport)) {
            relImport = '../../../src/index.js';
          } else if (!relImport.startsWith('.')) {
            relImport = `./${relImport}`;
          }
          const source = buildTemplateSceneSource({
            template: tpl,
            id: `${slug}_${shotSlug}`,
            title,
            importFrom: relImport,
          });
          await fs.mkdir(path.dirname(checked.absPath), { recursive: true });
          await writeFileAtomic(checked.absPath, source, sequence.seq + 1);
          scaffoldedAbsPath = checked.absPath;
          templateUsed = tpl;
        } else {
          if (!opts.sceneRelPath) {
            throw makeError(400, 'Either sceneRelPath or scaffoldTemplate is required');
          }
          sceneRelPath = normalizeSceneRelPath(opts.sceneRelPath, 'sceneRelPath');
          await assertNoSymlinkOrHardlink(dir, sceneRelPath, { allowMissingLeaf: true });
        }

        const durationFrames = opts.durationFrames === undefined ? DEFAULT_SHOT_DURATION : Number(opts.durationFrames);
        const shot = normalizeShot({
          id,
          title,
          sceneRelPath,
          chapterId,
          order: opts.order !== undefined ? opts.order : sequence.shots.length,
          durationFrames,
          inFrame: opts.inFrame ?? 0,
          outFrame: opts.outFrame ?? durationFrames,
          fps: opts.fps ?? sequence.fps,
          transitionIn: opts.transitionIn ?? { type: 'cut', durationFrames: 0 },
          status: opts.status ?? 'draft',
          tags: opts.tags ?? [],
          notes: opts.notes ?? '',
          goal: opts.goal ?? '',
          thumbnailHint: opts.thumbnailHint ?? '',
          templateUsed,
        }, sequence.shots.length, { defaultFps: sequence.fps }, 'shot');

        sequence.shots.push(shot);
        sequence.shots.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
        sequence.shots.forEach((s, idx) => { s.order = idx; });
        sequence.seq += 1;

        const validated = validateSequence(sequence, { expectedProjectId: slug });
        await this._saveSequenceInternal(dir, validated);

        const nextDiscovered = scaffoldedAbsPath
          ? [...new Set([...discoveredScenes, sceneRelPath])].sort(compareAscii)
          : discoveredScenes;
        return {
          shot,
          sequence: this._buildResponseEnvelope(validated, nextDiscovered),
        };
      } catch (err) {
        if (scaffoldedAbsPath) {
          await fs.unlink(scaffoldedAbsPath).catch(() => {});
        }
        throw err;
      }
    });
  }

  async updateShot(projectId, shotId, patch = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertPlainObject(patch, 'updateShot patch');
      const targetId = normalizeId(shotId, 'shotId');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const idx = sequence.shots.findIndex((s) => s.id === targetId);
      if (idx < 0) {
        throw makeError(404, `Shot "${targetId}" not found`, 'ENOENT');
      }
      const prev = sequence.shots[idx];
      const nextRaw = { ...prev };
      for (const key of Object.keys(patch)) {
        if (key === 'id') continue;
        if (!ALLOWED_SHOT_KEYS.has(key)) {
          throw makeError(400, `Unknown shot field "${key}"`);
        }
        nextRaw[key] = patch[key];
      }
      if (nextRaw.sceneRelPath !== prev.sceneRelPath) {
        nextRaw.sceneRelPath = normalizeSceneRelPath(nextRaw.sceneRelPath, 'sceneRelPath');
        await assertNoSymlinkOrHardlink(dir, nextRaw.sceneRelPath, { allowMissingLeaf: true });
      }
      if (nextRaw.chapterId && !sequence.chapters.some((c) => c.id === nextRaw.chapterId)) {
        throw makeError(400, `Unknown chapterId "${nextRaw.chapterId}"`);
      }
      const updated = normalizeShot(nextRaw, idx, { defaultFps: sequence.fps }, 'shot');
      sequence.shots[idx] = updated;
      sequence.shots.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
      sequence.shots.forEach((s, i) => { s.order = i; });
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return {
        shot: updated,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async duplicateShot(projectId, shotId, opts = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      const safeOpts = opts === undefined || opts === null ? {} : opts;
      assertPlainObject(safeOpts, 'duplicateShot options');
      const targetId = normalizeId(shotId, 'shotId');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const idx = sequence.shots.findIndex((s) => s.id === targetId);
      if (idx < 0) {
        throw makeError(404, `Shot "${targetId}" not found`, 'ENOENT');
      }
      const source = sequence.shots[idx];
      const newId = this._allocId(sequence, 'shot');
      const copyTitle = nfc(safeOpts.title || `${source.title} (Copy)`).trim().slice(0, MAX_TITLE_LENGTH);
      const copy = {
        ...source,
        id: newId,
        title: copyTitle,
        transitionIn: { ...source.transitionIn },
        tags: [...source.tags],
        order: idx + 1,
      };
      sequence.shots.splice(idx + 1, 0, copy);
      sequence.shots.forEach((s, i) => { s.order = i; });
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return {
        shot: copy,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async reorderShots(projectId, shotIds) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      if (!Array.isArray(shotIds) || shotIds.length === 0) {
        throw makeError(400, 'shotIds must be a non-empty array');
      }
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const byId = new Map(sequence.shots.map((s) => [s.id, s]));
      const seen = new Set();
      const ordered = [];
      for (const rawId of shotIds) {
        const sid = normalizeId(rawId, 'shotId');
        if (seen.has(sid)) {
          throw makeError(400, `Duplicate shotId "${sid}" in reorder list`);
        }
        const shot = byId.get(sid);
        if (!shot) {
          throw makeError(404, `Shot "${sid}" not found in sequence`, 'ENOENT');
        }
        seen.add(sid);
        ordered.push(shot);
      }
      // Append any remaining shots not mentioned in shotIds in their existing relative order
      for (const shot of sequence.shots) {
        if (!seen.has(shot.id)) {
          ordered.push(shot);
        }
      }
      ordered.forEach((s, i) => { s.order = i; });
      sequence.shots = ordered;
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return this._buildResponseEnvelope(validated, discoveredScenes);
    });
  }

  async deleteShot(projectId, shotId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      const targetId = normalizeId(shotId, 'shotId');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const idx = sequence.shots.findIndex((s) => s.id === targetId);
      if (idx < 0) {
        throw makeError(404, `Shot "${targetId}" not found`, 'ENOENT');
      }
      const [removed] = sequence.shots.splice(idx, 1);
      sequence.shots.forEach((s, i) => { s.order = i; });
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug, allowInvalidRange: true });
      await this._saveSequenceInternal(dir, validated);
      return {
        deletedShotId: removed.id,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async addChapter(projectId, opts = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertPlainObject(opts, 'addChapter payload');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      if (sequence.chapters.length >= MAX_CHAPTERS) {
        throw makeError(400, `Sequence chapter limit (${MAX_CHAPTERS}) reached`);
      }
      const id = opts.id ? normalizeId(opts.id, 'chapter.id') : this._allocId(sequence, 'ch');
      if (sequence.chapters.some((c) => c.id === id) || sequence.shots.some((s) => s.id === id)) {
        throw makeError(409, `Id "${id}" already exists in sequence`);
      }
      const chapter = normalizeChapter({
        id,
        title: opts.title || id,
        color: opts.color || CHAPTER_COLORS[sequence.chapters.length % CHAPTER_COLORS.length],
        order: opts.order !== undefined ? opts.order : sequence.chapters.length,
        collapsed: Boolean(opts.collapsed),
        notes: opts.notes || '',
      }, sequence.chapters.length, 'chapter');
      sequence.chapters.push(chapter);
      sequence.chapters.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
      sequence.chapters.forEach((c, i) => { c.order = i; });
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return {
        chapter,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async updateChapter(projectId, chapterId, patch = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertPlainObject(patch, 'updateChapter patch');
      const targetId = normalizeId(chapterId, 'chapterId');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const idx = sequence.chapters.findIndex((c) => c.id === targetId);
      if (idx < 0) {
        throw makeError(404, `Chapter "${targetId}" not found`, 'ENOENT');
      }
      const nextRaw = { ...sequence.chapters[idx] };
      for (const key of Object.keys(patch)) {
        if (key === 'id') continue;
        if (!ALLOWED_CHAPTER_KEYS.has(key)) {
          throw makeError(400, `Unknown chapter field "${key}"`);
        }
        nextRaw[key] = patch[key];
      }
      const updated = normalizeChapter(nextRaw, idx, 'chapter');
      sequence.chapters[idx] = updated;
      sequence.chapters.sort((a, b) => (a.order - b.order) || compareAscii(a.id, b.id));
      sequence.chapters.forEach((c, i) => { c.order = i; });
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return {
        chapter: updated,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async deleteChapter(projectId, chapterId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      const targetId = normalizeId(chapterId, 'chapterId');
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const idx = sequence.chapters.findIndex((c) => c.id === targetId);
      if (idx < 0) {
        throw makeError(404, `Chapter "${targetId}" not found`, 'ENOENT');
      }
      const [removed] = sequence.chapters.splice(idx, 1);
      sequence.chapters.forEach((c, i) => { c.order = i; });
      let unassignedCount = 0;
      for (const shot of sequence.shots) {
        if (shot.chapterId === removed.id) {
          shot.chapterId = null;
          unassignedCount += 1;
        }
      }
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug, allowInvalidRange: true });
      await this._saveSequenceInternal(dir, validated);
      return {
        deletedChapterId: removed.id,
        unassignedCount,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async applyBatchToShots(projectId, payload = {}) {
    const { slug, dir } = await this._getProjectDir(projectId);
    return this._enqueue(slug, async () => {
      assertAllowedKeys(payload, ALLOWED_BATCH_KEYS, 'batch payload');
      if (!Array.isArray(payload.shotIds) || payload.shotIds.length === 0) {
        throw makeError(400, 'shotIds must be a non-empty array');
      }
      const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
      const targetIds = new Set(payload.shotIds.map((id) => normalizeId(id, 'shotId')));
      const existingShotIds = new Set(sequence.shots.map((s) => s.id));
      for (const tid of targetIds) {
        if (!existingShotIds.has(tid)) {
          throw makeError(404, `Shot "${tid}" not found in sequence`, 'ENOENT');
        }
      }
      const nextStatus = payload.status !== undefined ? normalizeStatus(payload.status) : undefined;
      const nextTransition = payload.transitionIn !== undefined ? normalizeTransition(payload.transitionIn, 'transitionIn') : undefined;
      let nextChapterId = undefined;
      if (Object.hasOwn(payload, 'chapterId')) {
        if (payload.chapterId === null || payload.chapterId === '') {
          nextChapterId = null;
        } else {
          nextChapterId = normalizeId(payload.chapterId, 'chapterId');
          if (!sequence.chapters.some((c) => c.id === nextChapterId)) {
            throw makeError(400, `Unknown chapterId "${nextChapterId}"`);
          }
        }
      }
      const tagsAdd = payload.tagsAdd !== undefined ? normalizeTags(payload.tagsAdd) : [];
      const tagsRemove = payload.tagsRemove !== undefined ? new Set(normalizeTags(payload.tagsRemove).map((t) => t.toLowerCase())) : null;
      const applyTemplate = payload.applyTemplate !== undefined ? nfc(payload.applyTemplate).trim() : null;
      if (applyTemplate && !PROJECT_TEMPLATES.includes(applyTemplate)) {
        throw makeError(400, `Unknown applyTemplate "${applyTemplate}"; expected one of ${PROJECT_TEMPLATES.join(', ')}`);
      }

      let updatedCount = 0;
      for (const shot of sequence.shots) {
        if (!targetIds.has(shot.id)) continue;
        if (nextStatus !== undefined) shot.status = nextStatus;
        if (nextTransition !== undefined) shot.transitionIn = { ...nextTransition };
        if (nextChapterId !== undefined) shot.chapterId = nextChapterId;
        if (tagsAdd.length > 0 || (tagsRemove && tagsRemove.size > 0)) {
          const existing = shot.tags.filter((t) => !(tagsRemove && tagsRemove.has(t.toLowerCase())));
          const seen = new Set(existing.map((t) => t.toLowerCase()));
          for (const t of tagsAdd) {
            if (!seen.has(t.toLowerCase())) {
              seen.add(t.toLowerCase());
              existing.push(t);
            }
          }
          shot.tags = existing.slice(0, MAX_TAGS);
        }
        if (applyTemplate) {
          shot.templateUsed = applyTemplate;
        }
        updatedCount += 1;
      }

      if (updatedCount === 0) {
        throw makeError(404, 'None of the specified shotIds were found in sequence', 'ENOENT');
      }
      sequence.seq += 1;
      const validated = validateSequence(sequence, { expectedProjectId: slug });
      await this._saveSequenceInternal(dir, validated);
      return {
        updatedCount,
        sequence: this._buildResponseEnvelope(validated, discoveredScenes),
      };
    });
  }

  async auditSequenceContinuity(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const { sequence, discoveredScenes } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
    const issues = [];
    const penalties = { error: 20, warning: 10, info: 4 };

    const pushIssue = (type, severity, message, extra = {}) => {
      issues.push({
        type,
        severity,
        message: nfc(message),
        shotId: extra.shotId ?? null,
        sceneRelPath: extra.sceneRelPath ?? null,
        detail: extra.detail ?? null,
      });
    };

    if (sequence.shots.length === 0) {
      pushIssue('empty-sequence', 'error', 'Sequence contains no shots');
    }

    const usedScenes = new Set();
    let prevTrimLength = 0;

    for (let i = 0; i < sequence.shots.length; i++) {
      const shot = sequence.shots[i];
      usedScenes.add(shot.sceneRelPath.toLowerCase());
      const trimLength = Number(shot.outFrame) - Number(shot.inFrame);

      if (shot.inFrame < 0 || shot.outFrame <= shot.inFrame || shot.durationFrames < 1 || shot.outFrame > shot.durationFrames) {
        pushIssue('invalid-frame-range', 'error', `Shot "${shot.title}" has invalid frame range [${shot.inFrame}, ${shot.outFrame}] (duration=${shot.durationFrames})`, {
          shotId: shot.id,
          sceneRelPath: shot.sceneRelPath,
          detail: { inFrame: shot.inFrame, outFrame: shot.outFrame, durationFrames: shot.durationFrames },
        });
      }

      if (Number(shot.fps) !== Number(sequence.fps)) {
        pushIssue('fps-mismatch', 'warning', `Shot "${shot.title}" fps (${shot.fps}) differs from sequence fps (${sequence.fps})`, {
          shotId: shot.id,
          sceneRelPath: shot.sceneRelPath,
          detail: { shotFps: shot.fps, sequenceFps: sequence.fps },
        });
      }

      const trans = shot.transitionIn || { type: 'cut', durationFrames: 0 };
      if (trans.type !== 'cut' && trans.durationFrames > 0) {
        if (trimLength > 0 && trans.durationFrames > trimLength) {
          pushIssue('transition-exceeds-shot', 'error', `Transition (${trans.durationFrames}f) exceeds shot "${shot.title}" length (${trimLength}f)`, {
            shotId: shot.id,
            sceneRelPath: shot.sceneRelPath,
            detail: { transitionFrames: trans.durationFrames, shotFrames: trimLength },
          });
        }
        if (i > 0 && prevTrimLength > 0 && trans.durationFrames > prevTrimLength) {
          pushIssue('transition-overlap-exceeds-prev', 'warning', `Transition (${trans.durationFrames}f) exceeds previous shot length (${prevTrimLength}f)`, {
            shotId: shot.id,
            sceneRelPath: shot.sceneRelPath,
            detail: { transitionFrames: trans.durationFrames, prevShotFrames: prevTrimLength },
          });
        }
      }

      // Check scene file existence & static asset refs
      let sceneCheck;
      try {
        sceneCheck = await assertNoSymlinkOrHardlink(dir, shot.sceneRelPath, { allowMissingLeaf: true });
      } catch (err) {
        pushIssue('missing-scene', 'error', `Scene "${shot.sceneRelPath}" rejected: ${err?.message || 'invalid path'}`, {
          shotId: shot.id,
          sceneRelPath: shot.sceneRelPath,
        });
        prevTrimLength = Math.max(0, trimLength);
        continue;
      }

      if (!sceneCheck.exists) {
        pushIssue('missing-scene', 'error', `Missing scene file "${shot.sceneRelPath}" for shot "${shot.title}"`, {
          shotId: shot.id,
          sceneRelPath: shot.sceneRelPath,
        });
      } else {
        const sceneDir = path.dirname(sceneCheck.absPath);
        const source = await fs.readFile(sceneCheck.absPath, 'utf8').catch(() => '');
        const assetRefs = extractRelativeAssetRefs(source);
        for (const ref of assetRefs) {
          let baseDir = null;
          let relFromBase = null;
          if (ref.startsWith('assets/')) {
            baseDir = this.assetsRoot;
            relFromBase = ref.slice('assets/'.length);
          } else {
            const cand = path.resolve(sceneDir, ref);
            if (isUnderDir(cand, dir)) {
              baseDir = dir;
              relFromBase = toPosix(path.relative(dir, cand));
            } else if (isUnderDir(cand, this.assetsRoot)) {
              baseDir = this.assetsRoot;
              relFromBase = toPosix(path.relative(this.assetsRoot, cand));
            }
          }
          if (!baseDir || !relFromBase) {
            pushIssue('broken-asset-ref', 'warning', `Asset ref "${ref}" escapes project/assets root`, {
              shotId: shot.id,
              sceneRelPath: shot.sceneRelPath,
              detail: { ref },
            });
            continue;
          }
          let assetCheck;
          try {
            assetCheck = await assertNoSymlinkOrHardlink(baseDir, relFromBase, { allowMissingLeaf: true });
          } catch (err) {
            pushIssue('broken-asset-ref', 'warning', `Asset ref "${ref}" rejected: ${err?.message || 'unsafe path'}`, {
              shotId: shot.id,
              sceneRelPath: shot.sceneRelPath,
              detail: { ref },
            });
            continue;
          }
          if (!assetCheck.exists) {
            pushIssue('broken-asset-ref', 'warning', `Missing asset "${ref}" referenced by "${shot.sceneRelPath}"`, {
              shotId: shot.id,
              sceneRelPath: shot.sceneRelPath,
              detail: { ref },
            });
          }
        }

        // Check sibling board.excalidraw for uncompiled AI draft elements (canonical, no symlink/hardlink)
        const boardRelPath = toPosix(path.relative(dir, path.join(sceneDir, 'board.excalidraw')));
        let boardCheck = null;
        try {
          boardCheck = await assertNoSymlinkOrHardlink(dir, boardRelPath, { allowMissingLeaf: true });
        } catch {
          boardCheck = null;
        }
        if (boardCheck?.exists && boardCheck.stat?.isFile()) {
          const rawBoard = await fs.readFile(boardCheck.absPath, 'utf8').catch(() => '');
          if (rawBoard) {
            try {
              const boardJson = parseSafeJson(rawBoard, 'board.excalidraw');
              if (hasDraftBoardElements(boardJson)) {
                pushIssue('uncompiled-board-draft', 'info', `Sibling board.excalidraw has uncompiled draft elements for "${shot.title}"`, {
                  shotId: shot.id,
                  sceneRelPath: shot.sceneRelPath,
                });
              }
            } catch {
              // ignore malformed board here — BoardStore reports corruption
            }
          }
        }
      }

      prevTrimLength = Math.max(0, trimLength);
    }

    for (const rel of discoveredScenes) {
      if (!usedScenes.has(rel.toLowerCase())) {
        pushIssue('orphan-scene', 'info', `Scene "${rel}" inside project is not assigned to any shot`, {
          sceneRelPath: rel,
        });
      }
    }

    let penaltySum = 0;
    for (const iss of issues) {
      penaltySum += penalties[iss.severity] || 5;
    }
    const score = Math.max(0, Math.min(100, 100 - penaltySum));
    const hasErrors = issues.some((iss) => iss.severity === 'error');

    return {
      ok: !hasErrors,
      projectId: slug,
      score,
      issueCount: issues.length,
      errorCount: issues.filter((i) => i.severity === 'error').length,
      warningCount: issues.filter((i) => i.severity === 'warning').length,
      infoCount: issues.filter((i) => i.severity === 'info').length,
      issues,
    };
  }

  async buildSequenceRenderPlan(projectId) {
    const { slug, dir } = await this._getProjectDir(projectId);
    const { sequence } = await this._loadSequenceInternal(slug, dir, { allowInvalidRange: true });
    return computeSequenceRenderPlan(sequence);
  }

  async getActiveSequence({ activeScenePath = null, activeSceneMeta = null } = {}) {
    if (activeScenePath) {
      let resolvedScene = null;
      let realProjects = null;
      try {
        resolvedScene = canonicalizePath(activeScenePath);
        realProjects = canonicalizePath(this.projectsRoot);
      } catch {
        resolvedScene = null;
      }
      if (resolvedScene && realProjects && isUnderDir(resolvedScene, realProjects)) {
        const relFromProjects = toPosix(path.relative(realProjects, resolvedScene));
        const slug = relFromProjects.split('/')[0];
        if (slug && ID_RE.test(slug)) {
          try {
            return await this.getSequence(slug);
          } catch {
            // Fall through to synthesized standalone sequence
          }
        }
      }
    }

    const fps = normalizeFps(activeSceneMeta?.fps, DEFAULT_FPS);
    const dur = Math.max(1, Number(activeSceneMeta?.durationInFrames) || DEFAULT_SHOT_DURATION);
    const sceneTitle = nfc(activeSceneMeta?.id || 'Active Scene');
    const sceneRel = activeSceneMeta?.relPath ? toPosix(activeSceneMeta.relPath) : 'scene.js';
    const synth = {
      schema: SEQUENCE_SCHEMA,
      seq: 0,
      projectId: null,
      title: sceneTitle,
      fps,
      nextIdNum: 2,
      chapters: [],
      shots: [
        {
          id: 'standalone-shot',
          title: sceneTitle,
          sceneRelPath: sceneRel,
          chapterId: null,
          order: 0,
          durationFrames: dur,
          inFrame: 0,
          outFrame: dur,
          fps,
          transitionIn: { type: 'cut', durationFrames: 0 },
          status: 'draft',
          tags: [],
          notes: '',
          goal: '',
          thumbnailHint: '',
          templateUsed: null,
        },
      ],
    };
    return {
      ...synth,
      readOnly: true,
      unassignedScenes: [],
      discoveredScenes: [sceneRel],
      renderPlan: computeSequenceRenderPlan(synth),
    };
  }
}

export default {
  SEQUENCE_SCHEMA,
  SEQUENCE_FILE,
  CHAPTER_COLORS,
  TRANSITION_TYPES,
  SHOT_STATUSES,
  SUGGESTED_SEQ_FPS,
  validateSequence,
  computeSequenceRenderPlan,
  SequenceStore,
};
