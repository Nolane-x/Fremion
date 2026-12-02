/**
 * Fremion Studio — Mode 1 Autonomous AI Director Pipeline
 *
 * 100% browser-safe ESM (zero top-level static `node:*` imports, zero non-deterministic RNG,
 * zero legacy serif fallback fonts, strict `.normalize('NFC')`, deterministic output).
 *
 * Pipeline:
 *   DirectorBrief JSON -> validateDirectorBrief()
 *     -> briefToExcalidraw()       (.excalidraw v2 JSON)
 *     -> excalidrawToSceneSpec()   (SceneBlueprint)
 *     -> generateSceneModule()     (runnable Fremion Composition ESM)
 *     -> auditSceneGeometry() / runVisualAudit() (VisualAuditor gate)
 */

import { PALETTE, LAYOUT } from '../core/palette.js';
import { deriveSeed } from '../core/prng.js';
import { Composition } from '../core/composition.js';
import { excalidrawToSceneSpec, generateSceneModule } from '../bridge/excalidraw-codec.js';
import { auditSceneGeometry, runVisualAudit } from '../qa/visual-auditor.js';

const ALLOWED_ACCENTS = new Map([
  [PALETTE.accentAmber.toLowerCase(), PALETTE.accentAmber],
  [PALETTE.accentSlate.toLowerCase(), PALETTE.accentSlate],
  [PALETTE.accentCoral.toLowerCase(), PALETTE.accentCoral],
  [PALETTE.accentTeal.toLowerCase(), PALETTE.accentTeal],
]);

const R5_DISALLOWED_DOMAIN_RE = /nle|3d-lut|chroma|karaoke|tiktok|slop|card-grid|powerpoint/i;
const SUPPORTED_LANGUAGES = new Set(['vi', 'en']);

export class DirectorValidationError extends Error {
  constructor(message, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    super(message, safeOpts.cause ? { cause: safeOpts.cause } : undefined);
    this.name = 'DirectorValidationError';
    if (safeOpts.field !== undefined) this.field = safeOpts.field;
    if (safeOpts.cause !== undefined) this.cause = safeOpts.cause;
  }
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function roundNum(val, decimals = 6) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function deepNormalizeStrings(val) {
  if (typeof val === 'string') return val.normalize('NFC');
  if (Array.isArray(val)) return val.map(deepNormalizeStrings);
  if (isPlainObject(val)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = deepNormalizeStrings(v);
    }
    return out;
  }
  return val;
}

function wrapTextLines(text, maxCharsPerLine = 44, maxLines = 4) {
  const clean = nfc(text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
      continue;
    }
    if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) {
        // Keep remaining words on last line or soft-wrap cleanly if needed
      }
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    const head = lines.slice(0, maxLines - 1);
    const tail = lines.slice(maxLines - 1).join(' ');
    const clipped = tail.length > maxCharsPerLine + 6
      ? `${tail.slice(0, maxCharsPerLine + 3).trimEnd()}...`
      : tail;
    return [...head, clipped].join('\n').normalize('NFC');
  }

  return lines.join('\n').normalize('NFC');
}

function extractSafeLatex(beat) {
  if (typeof beat.latex === 'string' && beat.latex.trim().length > 0) {
    return nfc(beat.latex.trim());
  }
  const intent = nfc(beat.visualIntent ?? '');
  const narration = nfc(beat.narration ?? '');
  const combined = `${intent} ${narration}`;

  if (/\blim\b/i.test(combined) && /(?:Δs\/Δt|ds\/dt|0\/0|h\s*->\s*0)/i.test(combined)) {
    return "v(t) = \\lim_{\\Delta t \\to 0} \\frac{\\Delta s}{\\Delta t}";
  }
  if (/f'\(x\)\s*=\s*0\/0/i.test(combined)) {
    return "f'(x) = \\frac{0}{0}";
  }
  if (/v\s*=\s*Δs\/Δt\s*=\s*0\/0/i.test(combined)) {
    return "v = \\frac{\\Delta s}{\\Delta t} = \\frac{0}{0}";
  }
  if (/0\/0/.test(combined)) {
    return "\\frac{\\Delta s}{\\Delta t} \\longrightarrow \\frac{0}{0}";
  }
  if (/s\(t\)\s*=\s*t\^2/i.test(combined)) {
    return "s(t) = t^2, \\quad \\frac{s(t+\\Delta t)-s(t)}{\\Delta t}";
  }
  if (/y\s*=\s*x\^2/i.test(combined)) {
    return "y = x^2, \\quad m_{\\mathrm{sec}} = \\frac{(x+h)^2 - x^2}{h}";
  }
  if (/f'\(x\)/.test(combined)) {
    return "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}";
  }
  return null;
}

/**
 * Strictly validate and normalize a DirectorBrief JSON object or JSON string.
 * Enforces M1/AI_DIRECTOR_GUIDE schema, R5 domain scope, Median-Lab accent budget,
 * chronological non-overlapping beats, <= 8.0s static hold cap, SFX presence, and NFC strings.
 */
export function validateDirectorBrief(briefOrJson) {
  let raw = briefOrJson;
  if (typeof briefOrJson === 'string') {
    try {
      raw = JSON.parse(briefOrJson);
    } catch (err) {
      throw new DirectorValidationError(`Invalid DirectorBrief JSON syntax: ${err.message}`, {
        field: 'json',
        cause: err,
      });
    }
  }

  if (!isPlainObject(raw)) {
    throw new DirectorValidationError('Invalid DirectorBrief: expected a non-null JSON object', {
      field: 'root',
    });
  }

  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    throw new DirectorValidationError('Invalid DirectorBrief: "id" must be a non-empty string', {
      field: 'id',
    });
  }
  const id = raw.id.trim().normalize('NFC');

  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
    throw new DirectorValidationError('Invalid DirectorBrief: "title" must be a non-empty string', {
      field: 'title',
    });
  }
  const title = raw.title.trim().normalize('NFC');

  if (typeof raw.hookParadox !== 'string' || raw.hookParadox.trim().length === 0) {
    throw new DirectorValidationError(
      'Invalid DirectorBrief: "hookParadox" must be a non-empty 0-10s hook string',
      { field: 'hookParadox' },
    );
  }
  const hookParadox = raw.hookParadox.trim().normalize('NFC');

  let language = 'vi';
  if (raw.language !== undefined) {
    if (typeof raw.language !== 'string') {
      throw new DirectorValidationError('Invalid DirectorBrief: "language" must be "vi" or "en"', {
        field: 'language',
      });
    }
    const langNorm = raw.language.trim().toLowerCase();
    if (!SUPPORTED_LANGUAGES.has(langNorm)) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: unsupported language "${raw.language}" (expected "vi" or "en")`,
        { field: 'language' },
      );
    }
    language = langNorm;
  }

  if (raw.fps !== LAYOUT.fps) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: fps must be strictly ${LAYOUT.fps}, got ${JSON.stringify(raw.fps)}`,
      { field: 'fps' },
    );
  }
  if (raw.width !== LAYOUT.width || raw.height !== LAYOUT.height) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: dimensions must be strictly ${LAYOUT.width}x${LAYOUT.height}, got ${JSON.stringify(raw.width)}x${JSON.stringify(raw.height)}`,
      { field: 'dimensions' },
    );
  }

  let domain;
  if (raw.domain !== undefined && raw.domain !== null) {
    if (typeof raw.domain !== 'string') {
      throw new DirectorValidationError('Invalid DirectorBrief: "domain" must be a string', {
        field: 'domain',
      });
    }
    domain = raw.domain.trim().normalize('NFC');
    if (R5_DISALLOWED_DOMAIN_RE.test(domain)) {
      throw new DirectorValidationError(
        `DirectorBrief domain "${domain}" violates R5 scope and anti-slop guard`,
        { field: 'domain' },
      );
    }
  }

  if (!Array.isArray(raw.accentBudget)) {
    throw new DirectorValidationError(
      'Invalid DirectorBrief: "accentBudget" must be an array (may be [] for monochrome)',
      { field: 'accentBudget' },
    );
  }
  if (raw.accentBudget.length > 2) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: accentBudget length ${raw.accentBudget.length} exceeds maximum of 2 accents`,
      { field: 'accentBudget' },
    );
  }
  const accentBudget = raw.accentBudget.map((color, idx) => {
    if (typeof color !== 'string') {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: accentBudget[${idx}] must be a hex color string`,
        { field: 'accentBudget' },
      );
    }
    const canonical = ALLOWED_ACCENTS.get(color.trim().toLowerCase());
    if (!canonical) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: accentBudget[${idx}] color "${color}" is not in the frozen Median-Lab palette (#EAB308, #60A5FA, #F87171, #14B8A6)`,
        { field: 'accentBudget' },
      );
    }
    return canonical;
  });

  if (!Array.isArray(raw.beats) || raw.beats.length < 1) {
    throw new DirectorValidationError('Invalid DirectorBrief: "beats" must be a non-empty array', {
      field: 'beats',
    });
  }

  const beats = [];
  let prevEnd = 0;
  for (let i = 0; i < raw.beats.length; i++) {
    const b = raw.beats[i];
    if (!isPlainObject(b)) {
      throw new DirectorValidationError(`Invalid DirectorBrief: beats[${i}] must be an object`, {
        field: `beats[${i}]`,
      });
    }
    if (typeof b.id !== 'string' || b.id.trim().length === 0) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beats[${i}].id must be a non-empty string`,
        { field: `beats[${i}].id` },
      );
    }
    const beatId = b.id.trim().normalize('NFC');

    const rawNarration = b.narration !== undefined && b.narration !== null ? b.narration : b.text;
    if (typeof rawNarration !== 'string' || rawNarration.trim().length === 0) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" requires non-empty narration`,
        { field: `beats[${i}].narration` },
      );
    }
    const narration = rawNarration.trim().normalize('NFC');

    if (typeof b.start !== 'number' || !Number.isFinite(b.start) || b.start < 0) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" start must be a finite number >= 0, got ${b.start}`,
        { field: `beats[${i}].start` },
      );
    }
    if (typeof b.end !== 'number' || !Number.isFinite(b.end) || b.end <= b.start) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" end (${b.end}) must be > start (${b.start})`,
        { field: `beats[${i}].end` },
      );
    }
    if (i === 0 && b.start > 10.0) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: first beat "${beatId}" start (${b.start}s) violates 0-10s paradox hook rule`,
        { field: 'beats[0].start' },
      );
    }
    if (i > 0 && b.start < prevEnd - 1e-9) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" start (${b.start}) overlaps previous beat end (${prevEnd})`,
        { field: `beats[${i}].start` },
      );
    }
    const beatDuration = b.end - b.start;
    if (beatDuration > 8.0 + 1e-9) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" duration (${beatDuration.toFixed(2)}s) exceeds 8.0s static hold cap`,
        { field: `beats[${i}].end` },
      );
    }
    if (!Array.isArray(b.sfx) || b.sfx.length < 1) {
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" requires >= 1 motion-coupled sfx cue`,
        { field: `beats[${i}].sfx` },
      );
    }

    const sfx = b.sfx.map((cue, sIdx) => {
      if (typeof cue === 'string') {
        const trimmed = cue.trim().normalize('NFC');
        if (!trimmed) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" sfx[${sIdx}] must be non-empty`,
            { field: `beats[${i}].sfx` },
          );
        }
        return trimmed;
      }
      if (isPlainObject(cue) && (typeof cue.id === 'string' || typeof cue.preset === 'string')) {
        return deepNormalizeStrings(cue);
      }
      throw new DirectorValidationError(
        `Invalid DirectorBrief: beat "${beatId}" sfx[${sIdx}] is invalid`,
        { field: `beats[${i}].sfx` },
      );
    });

    prevEnd = b.end;

    const normalizedBeat = {
      id: beatId,
      start: b.start,
      end: b.end,
      narration,
      sfx,
    };
    if (b.chapter !== undefined && b.chapter !== null) {
      normalizedBeat.chapter = nfc(b.chapter).trim();
    }
    if (b.visualIntent !== undefined && b.visualIntent !== null) {
      normalizedBeat.visualIntent = nfc(b.visualIntent).trim();
    }
    if (Array.isArray(b.nodes)) {
      normalizedBeat.nodes = b.nodes.map((n) => nfc(n));
    }
    if (isPlainObject(b.camera)) {
      normalizedBeat.camera = deepNormalizeStrings(b.camera);
    }
    if (typeof b.latex === 'string' && b.latex.trim().length > 0) {
      normalizedBeat.latex = b.latex.trim().normalize('NFC');
    }
    beats.push(normalizedBeat);
  }

  let chapters = [];
  if (raw.chapters !== undefined) {
    if (!Array.isArray(raw.chapters)) {
      throw new DirectorValidationError('Invalid DirectorBrief: "chapters" must be an array', {
        field: 'chapters',
      });
    }
    chapters = raw.chapters.map((ch, idx) => {
      if (!isPlainObject(ch)) {
        throw new DirectorValidationError(`Invalid DirectorBrief: chapters[${idx}] must be an object`, {
          field: `chapters[${idx}]`,
        });
      }
      if (typeof ch.title !== 'string' || ch.title.trim().length === 0) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: chapters[${idx}].title must be a non-empty string`,
          { field: `chapters[${idx}].title` },
        );
      }
      if (typeof ch.startSec !== 'number' || !Number.isFinite(ch.startSec) || ch.startSec < 0) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: chapters[${idx}].startSec must be a finite number >= 0`,
          { field: `chapters[${idx}].startSec` },
        );
      }
      return {
        id: typeof ch.id === 'string' && ch.id.trim() ? ch.id.trim().normalize('NFC') : `ch_${String(idx + 1).padStart(2, '0')}`,
        title: ch.title.trim().normalize('NFC'),
        startSec: ch.startSec,
      };
    });
  }

  const normalized = {
    id,
    title,
    language,
    fps: LAYOUT.fps,
    width: LAYOUT.width,
    height: LAYOUT.height,
    hookParadox,
    accentBudget,
    chapters,
    beats,
  };
  if (domain !== undefined) normalized.domain = domain;
  if (typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) && raw.durationSec > 0) {
    normalized.durationSec = raw.durationSec;
  }

  return normalized;
}

function makeSeed(id) {
  return deriveSeed(1337, id) & 0x7fffffff;
}

/**
 * Convert a validated DirectorBrief into a deterministic Excalidraw v2 storyboard JSON.
 */
export function briefToExcalidraw(briefOrJson, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const brief = validateDirectorBrief(briefOrJson);
  const W = brief.width;
  const H = brief.height;

  const chapterTitleById = new Map();
  for (const ch of brief.chapters) {
    chapterTitleById.set(ch.id, ch.title);
  }

  const hasAmberBudget = brief.accentBudget.some((c) => c.toLowerCase() === PALETTE.accentAmber.toLowerCase());
  const elements = [];

  // 1. Canonical 1920x1080 shot frame container
  elements.push({
    id: 'frame_shot_1',
    type: 'frame',
    x: 0,
    y: 0,
    width: W,
    height: H,
    angle: 0,
    strokeColor: PALETTE.inkFaint,
    backgroundColor: 'transparent',
    opacity: 100,
    name: brief.title,
    seed: makeSeed('frame_shot_1'),
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        nodeType: 'Group',
        nodeId: 'shot_main',
        beatId: brief.beats[0].id,
        enterAt: 0,
        duration: 0.3,
        ease: 'expo.out',
      },
    },
  });

  // 2. Persistent top header title inside safe zone (y = 92..188, centered at y = 140)
  const wrappedTitle = wrapTextLines(brief.title, 48, 2);
  const titleLinesCount = wrappedTitle.split('\n').length;
  const titleBoxH = Math.max(46, Math.round(titleLinesCount * 32 * 1.35));
  const titleBoxW = 1200;
  elements.push({
    id: 'txt_director_title',
    type: 'text',
    x: Math.round(W * 0.5 - titleBoxW * 0.5),
    y: Math.round(140 - titleBoxH * 0.5),
    width: titleBoxW,
    height: titleBoxH,
    angle: 0,
    strokeColor: PALETTE.inkPure,
    backgroundColor: 'transparent',
    opacity: 100,
    text: wrappedTitle,
    originalText: wrappedTitle,
    fontSize: 32,
    fontFamily: 1,
    textAlign: 'center',
    verticalAlign: 'middle',
    containerId: null,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: makeSeed('txt_director_title'),
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        nodeType: 'TextNode',
        nodeId: 'director_title',
        beatId: brief.beats[0].id,
        enterAt: 0,
        duration: 0.3,
        ease: 'expo.out',
        initialOpacity: 1,
        targetOpacity: 1,
      },
    },
  });

  // 3. Per-beat sequential staging (each beat enters cleanly & exits before next beat)
  for (let i = 0; i < brief.beats.length; i++) {
    const beat = brief.beats[i];
    const beatDur = beat.end - beat.start;
    const isFirst = i === 0;
    const isLast = i === brief.beats.length - 1;

    const enterAt = roundNum(beat.start);
    const enterDur = roundNum(Math.min(0.26, Math.max(0.05, beatDur * 0.22)));
    const initialOpacity = isFirst && beat.start === 0 ? 1 : 0;

    let exitAt;
    let exitDuration;
    if (!isLast) {
      if (beatDur >= 0.25) {
        exitDuration = roundNum(Math.min(0.22, Math.max(0.05, beatDur * 0.2)));
        exitAt = roundNum(Math.max(enterAt + enterDur * 0.6, beat.end - exitDuration - 0.02));
      } else {
        exitDuration = roundNum(Math.max(0.02, beatDur * 0.25));
        exitAt = roundNum(beat.start + beatDur * 0.7);
      }
    }

    const timingBase = {
      beatId: beat.id,
      enterAt,
      duration: enterDur,
      ease: 'expo.out',
      initialOpacity,
      targetOpacity: 1,
      ...(exitAt !== undefined ? { exitAt, exitDuration } : {}),
    };

    // Accent selection respecting <= 2 accents total (including TimelineRuler's #EAB308)
    let beatAccent = null;
    if (brief.accentBudget.length > 0) {
      if (hasAmberBudget || brief.accentBudget.length === 1) {
        beatAccent = brief.accentBudget[i % brief.accentBudget.length];
      } else {
        // Both accents are non-amber while TimelineRuler uses #EAB308; use 1 per beat so frame total <= 2
        beatAccent = brief.accentBudget[i % brief.accentBudget.length];
      }
    }

    // 3a. Chapter / Beat indicator tag (centered at y = 248)
    const chapterLabel = beat.chapter
      ? (chapterTitleById.get(beat.chapter) ?? beat.chapter)
      : beat.id.toUpperCase();
    const tagText = `${String(i + 1).padStart(2, '0')} · ${chapterLabel}`.normalize('NFC');
    const tagW = 720;
    const tagH = 34;
    elements.push({
      id: `${beat.id}_tag`,
      type: 'text',
      x: Math.round(W * 0.5 - tagW * 0.5),
      y: Math.round(248 - tagH * 0.5),
      width: tagW,
      height: tagH,
      angle: 0,
      strokeColor: PALETTE.inkMuted,
      backgroundColor: 'transparent',
      opacity: 100,
      text: tagText,
      originalText: tagText,
      fontSize: 20,
      fontFamily: 3,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: null,
      frameId: 'frame_shot_1',
      boundElements: null,
      seed: makeSeed(`${beat.id}_tag`),
      version: 1,
      isDeleted: false,
      customData: {
        fremion: {
          ...timingBase,
          nodeType: 'TextNode',
          nodeId: `${beat.id}_tag`,
        },
      },
    });

    // 3b. Focal element (MathExpr if safe LaTeX available, else hookParadox / visual focus TextNode)
    const latex = extractSafeLatex(beat);
    const focalCenterY = 395;
    const boxId = `${beat.id}_highlight`;

    if (beatAccent) {
      const boxW = 860;
      const boxH = 180;
      elements.push({
        id: boxId,
        type: 'rectangle',
        x: Math.round(W * 0.5 - boxW * 0.5),
        y: Math.round(focalCenterY - boxH * 0.5),
        width: boxW,
        height: boxH,
        angle: 0,
        strokeColor: beatAccent,
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 1.5,
        strokeStyle: 'solid',
        roughness: 0,
        roundness: { type: 3 },
        opacity: 100,
        frameId: 'frame_shot_1',
        boundElements: null,
        seed: makeSeed(boxId),
        version: 1,
        isDeleted: false,
        customData: {
          fremion: {
            ...timingBase,
            nodeType: 'HighlightBox',
            nodeId: boxId,
          },
        },
      });
    }

    const focalId = `${beat.id}_focal`;
    if (latex) {
      const focalW = 760;
      const focalH = 120;
      const mathText = `$$${latex}$$`;
      elements.push({
        id: focalId,
        type: 'text',
        x: Math.round(W * 0.5 - focalW * 0.5),
        y: Math.round(focalCenterY - focalH * 0.5),
        width: focalW,
        height: focalH,
        angle: 0,
        strokeColor: PALETTE.inkPure,
        backgroundColor: 'transparent',
        opacity: 100,
        text: mathText,
        originalText: mathText,
        fontSize: 42,
        fontFamily: 3,
        textAlign: 'center',
        verticalAlign: 'middle',
        containerId: beatAccent ? boxId : null,
        frameId: 'frame_shot_1',
        boundElements: null,
        seed: makeSeed(focalId),
        version: 1,
        isDeleted: false,
        customData: {
          fremion: {
            ...timingBase,
            nodeType: 'MathExpr',
            nodeId: focalId,
            latex,
            sfx: beat.sfx,
            props: { displayMode: true },
          },
        },
      });
    } else {
      const focalRaw = isFirst ? brief.hookParadox : (beat.visualIntent || beat.narration);
      const focalText = wrapTextLines(focalRaw, 40, 3);
      const focalLines = focalText.split('\n').length;
      const focalW = 800;
      const focalH = Math.max(48, Math.round(focalLines * 32 * 1.35));
      elements.push({
        id: focalId,
        type: 'text',
        x: Math.round(W * 0.5 - focalW * 0.5),
        y: Math.round(focalCenterY - focalH * 0.5),
        width: focalW,
        height: focalH,
        angle: 0,
        strokeColor: PALETTE.inkPure,
        backgroundColor: 'transparent',
        opacity: 100,
        text: focalText,
        originalText: focalText,
        fontSize: 32,
        fontFamily: 1,
        textAlign: 'center',
        verticalAlign: 'middle',
        containerId: beatAccent ? boxId : null,
        frameId: 'frame_shot_1',
        boundElements: null,
        seed: makeSeed(focalId),
        version: 1,
        isDeleted: false,
        customData: {
          fremion: {
            ...timingBase,
            nodeType: 'TextNode',
            nodeId: focalId,
            sfx: beat.sfx,
          },
        },
      });
    }

    // 3c. Minimalist 2px obsidian divider rule (contrast >= 3.0 via inkMuted or beatAccent)
    const ruleW = 320;
    const ruleH = 2;
    elements.push({
      id: `${beat.id}_rule`,
      type: 'line',
      x: Math.round(W * 0.5 - ruleW * 0.5),
      y: 528,
      width: ruleW,
      height: ruleH,
      angle: 0,
      points: [[0, 0], [ruleW, 0]],
      strokeColor: beatAccent ?? PALETTE.inkMuted,
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      frameId: 'frame_shot_1',
      boundElements: null,
      seed: makeSeed(`${beat.id}_rule`),
      version: 1,
      isDeleted: false,
      customData: {
        fremion: {
          ...timingBase,
          nodeType: 'VectorPath',
          nodeId: `${beat.id}_rule`,
        },
      },
    });

    // 3d. Beat narration subtitle inside safe zone (centered at y = 665, well above y = 948)
    const wrappedNarration = wrapTextLines(beat.narration, 46, 4);
    const narLines = wrappedNarration.split('\n').length;
    const narH = Math.max(46, Math.round(narLines * 30 * 1.35));
    const narW = 920;
    elements.push({
      id: `${beat.id}_narration`,
      type: 'text',
      x: Math.round(W * 0.5 - narW * 0.5),
      y: Math.round(665 - narH * 0.5),
      width: narW,
      height: narH,
      angle: 0,
      strokeColor: PALETTE.ink,
      backgroundColor: 'transparent',
      opacity: 100,
      text: wrappedNarration,
      originalText: wrappedNarration,
      fontSize: 30,
      fontFamily: 1,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: null,
      frameId: 'frame_shot_1',
      boundElements: null,
      seed: makeSeed(`${beat.id}_narration`),
      version: 1,
      isDeleted: false,
      customData: {
        fremion: {
          ...timingBase,
          nodeType: 'TextNode',
          nodeId: `${beat.id}_narration`,
        },
      },
    });
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: 'fremion-studio',
    elements,
    appState: {
      gridSize: null,
      viewBackgroundColor: opts.viewBackgroundColor ?? PALETTE.bg,
      theme: 'dark',
      fremionBrief: deepNormalizeStrings(brief),
    },
    files: {},
  };
}

/**
 * Convert a DirectorBrief into a SceneBlueprint by delegating through
 * `briefToExcalidraw` -> `excalidrawToSceneSpec` (preserving round-trip parity).
 */
export function briefToSceneBlueprint(briefOrJson, options = {}) {
  const storyboard = briefToExcalidraw(briefOrJson, options);
  return excalidrawToSceneSpec(storyboard, options);
}

/**
 * Generate a deterministic, browser-safe Fremion ESM Scene module from a DirectorBrief
 * by delegating through `briefToExcalidraw` -> `excalidrawToSceneSpec` -> `generateSceneModule`.
 */
export function briefToSceneModule(briefOrJson, options = {}) {
  const blueprint = briefToSceneBlueprint(briefOrJson, options);
  return generateSceneModule(blueprint, options);
}

export const generateDirectorScene = briefToSceneModule;

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function selectAuditFrames(durationInFrames, explicitFrames, sampleCount = 5) {
  if (Array.isArray(explicitFrames) && explicitFrames.length > 0) {
    return [...new Set(explicitFrames)].sort((a, b) => a - b);
  }
  const total = Math.max(1, Math.floor(durationInFrames || 1));
  if (total <= sampleCount) {
    return Array.from({ length: total }, (_, i) => i);
  }
  const out = [];
  for (let i = 0; i < sampleCount; i++) {
    out.push(Math.round((i / (sampleCount - 1)) * (total - 1)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * Execute the full Mode 1 Autonomous AI Director Pipeline:
 *   validateDirectorBrief -> briefToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule -> VisualAuditor
 */
export async function runDirectorPipeline(briefOrJson, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const brief = validateDirectorBrief(briefOrJson);
  const storyboard = briefToExcalidraw(brief, opts);
  const blueprint = excalidrawToSceneSpec(storyboard, opts);
  const sceneSource = generateSceneModule(blueprint, opts);

  let auditReport = null;
  if (opts.audit !== false) {
    const useGeometryOnly = opts.auditMode === 'geometry' || !isNodeRuntime();
    if (useGeometryOnly) {
      const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(sceneSource)}`;
      const mod = await import(moduleUrl);
      const sceneDef = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
      const comp = new Composition(sceneDef);
      const ctx = await comp.setup(opts.inputProps ?? {});
      const frames = selectAuditFrames(comp.durationInFrames, opts.frames, opts.sampleCount ?? 5);
      auditReport = auditSceneGeometry(ctx.stage, ctx.timeline, frames, {
        evaluateFrame: (f) => comp.evaluate(f, ctx),
        safeX: opts.safeX,
        safeY: opts.safeY,
        rulerHeight: opts.rulerHeight,
      });
    } else {
      const sceneObj = {
        id: blueprint.id,
        width: blueprint.width,
        height: blueprint.height,
        fps: blueprint.fps,
        durationInFrames: blueprint.durationInFrames,
        moduleSource: sceneSource,
      };
      auditReport = await runVisualAudit(sceneObj, {
        ...opts,
        sceneSource,
      });
    }
  }

  return {
    brief,
    storyboard,
    blueprint,
    sceneSource,
    auditReport,
  };
}

/**
 * Class wrapper around the Mode 1 Autonomous AI Director pipeline APIs.
 */
export class DirectorPipeline {
  constructor(defaultOptions = {}) {
    const safeDefaults = defaultOptions && typeof defaultOptions === 'object' ? defaultOptions : {};
    this.defaultOptions = { ...safeDefaults };
  }

  validate(briefOrJson) {
    return validateDirectorBrief(briefOrJson);
  }

  toExcalidraw(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return briefToExcalidraw(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  toSceneBlueprint(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return briefToSceneBlueprint(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  toSceneModule(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return briefToSceneModule(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  generateScene(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return generateDirectorScene(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  async run(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return runDirectorPipeline(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }
}

export default {
  DirectorValidationError,
  DirectorPipeline,
  validateDirectorBrief,
  briefToExcalidraw,
  briefToSceneBlueprint,
  briefToSceneModule,
  generateDirectorScene,
  runDirectorPipeline,
};
