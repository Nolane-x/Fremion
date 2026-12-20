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
import { clamp } from '../core/easing.js';
import { deriveSeed } from '../core/prng.js';
import { Composition, normalizeSceneModule } from '../core/composition.js';
import { excalidrawToSceneSpec, generateSceneModule } from '../bridge/excalidraw-codec.js';
import { auditSceneGeometry, runVisualAudit } from '../qa/visual-auditor.js';
import {
  briefToSpatialWorld,
  directorV2SceneModule,
  directorV4SceneModule,
  runDirectorV2Pipeline,
  runDirectorV4Pipeline,
} from './spatial-world.js';

export {
  SPATIAL_LAYOUT_PRESETS,
  DEFAULT_SPATIAL_OPTIONS,
  SpatialWorld,
  CameraJourney,
  briefToSpatialWorld,
  briefToSpatialExcalidraw,
  directorV2SceneModule,
  directorV4SceneModule,
  runDirectorV2Pipeline,
  runDirectorV4Pipeline,
} from './spatial-world.js';

export const DOMAIN_PRESETS = Object.freeze({
  stem: Object.freeze({
    id: 'stem',
    aliases: Object.freeze(['math', 'physics', 'chemistry', 'stem', 'science', 'calculus']),
    ambientPreset: 'obsidian-drone',
    iconPack: Object.freeze(['sigma', 'atom', 'integral', 'compass-tool']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  history: Object.freeze({
    id: 'history',
    aliases: Object.freeze(['history', 'documentary', 'geography', 'geopolitics', 'cartography']),
    ambientPreset: 'documentary-pulse',
    iconPack: Object.freeze(['compass', 'book-open', 'scroll', 'landmark']),
    primaryEditorialNode: 'LowerThird',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    defaultGeoMapDataset: 'assets/maps/vietnam-sovereignty-hd.topojson',
    fallbackGeoMapDataset: 'assets/maps/world-countries-50m.topojson',
    includeSubtitles: true,
    includeLowerThird: true,
    includeWatermark: true,
    includeGeoMap: true,
  }),
  finance: Object.freeze({
    id: 'finance',
    aliases: Object.freeze(['finance', 'economics', 'macro', 'markets']),
    ambientPreset: 'minimal-clarity',
    iconPack: Object.freeze(['candlestick', 'trending-up', 'balance-scale', 'coins']),
    primaryEditorialNode: 'CitationBadge',
    secondaryEditorialNode: 'LowerThird',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentTeal,
    includeSubtitles: true,
    includeLowerThird: true,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  cs: Object.freeze({
    id: 'cs',
    aliases: Object.freeze(['cs', 'systems', 'software', 'ai', 'algorithms', 'engineering']),
    ambientPreset: 'minimal-clarity',
    iconPack: Object.freeze(['cpu', 'network', 'terminal', 'layers']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'mono',
    accentColor: PALETTE.accentSlate,
    secondaryAccent: PALETTE.accentAmber,
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  editorial: Object.freeze({
    id: 'editorial',
    aliases: Object.freeze(['editorial', 'storytelling', 'essay', 'explainer', 'portrait']),
    ambientPreset: 'kinetic-tension',
    iconPack: Object.freeze(['quote', 'feather', 'book-open', 'sparkles']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'LowerThird',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentCoral,
    includeSubtitles: true,
    includeLowerThird: true,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  'linear-algebra-3b1b': Object.freeze({
    id: 'linear-algebra-3b1b',
    aliases: Object.freeze(['linear-algebra-3b1b', 'linear-algebra', 'eigenvalues', 'eigenvectors', 'determinant', 'matrix-transform', '3b1b']),
    ambientPreset: 'obsidian-drone',
    iconPack: Object.freeze(['sigma', 'compass-tool', 'layers', 'sparkles']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    defaultArchetype: 'manim_linear_transform',
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  'complex-analysis': Object.freeze({
    id: 'complex-analysis',
    aliases: Object.freeze(['complex-analysis', 'conformal', 'conformal-map', 'complex-plane', 'mobius', 'holomorphic']),
    ambientPreset: 'obsidian-drone',
    iconPack: Object.freeze(['sigma', 'integral', 'compass-tool', 'sparkles']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    defaultArchetype: 'manim_complex_map',
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  'calculus-3d': Object.freeze({
    id: 'calculus-3d',
    aliases: Object.freeze(['calculus-3d', 'multivariable', 'surface-3d', 'tangent-plane', 'gradient-3d', 'polyhedron-3d']),
    ambientPreset: 'obsidian-drone',
    iconPack: Object.freeze(['integral', 'compass-tool', 'layers', 'atom']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    defaultArchetype: 'manim_surface_3d',
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
  'graph-probability': Object.freeze({
    id: 'graph-probability',
    aliases: Object.freeze(['graph-probability', 'graph-theory', 'probability', 'bayes', 'markov', 'discrete-math']),
    ambientPreset: 'minimal-clarity',
    iconPack: Object.freeze(['network', 'sigma', 'layers', 'compass-tool']),
    primaryEditorialNode: 'EditorialCallout',
    secondaryEditorialNode: 'CitationBadge',
    titleFontFamily: 'editorialSerif',
    accentColor: PALETTE.accentAmber,
    secondaryAccent: PALETTE.accentSlate,
    defaultArchetype: 'manim_graph_algo',
    includeSubtitles: true,
    includeLowerThird: false,
    includeWatermark: true,
    includeGeoMap: false,
  }),
});

export const MANIM_SHOT_ARCHETYPES = Object.freeze([
  'manim_linear_transform',
  'manim_complex_map',
  'manim_surface_3d',
  'manim_polyhedron_3d',
  'manim_graph_algo',
  'manim_bayes_space',
  'manim_fourier_taylor',
]);

const MANIM_SHOT_ARCHETYPE_SET = new Set(MANIM_SHOT_ARCHETYPES);

export function resolveDomainPreset(domain = null, explicitPreset = null) {
  const candidate = String(explicitPreset ?? domain ?? '').trim().toLowerCase();
  if (!candidate) return DOMAIN_PRESETS.stem;
  if (Object.prototype.hasOwnProperty.call(DOMAIN_PRESETS, candidate)) {
    return DOMAIN_PRESETS[candidate];
  }
  const presets = Object.values(DOMAIN_PRESETS);
  for (const preset of presets) {
    if (candidate === preset.id || preset.aliases.some((alias) => candidate === alias)) {
      return preset;
    }
  }
  for (const preset of presets) {
    if (preset.aliases.some((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(candidate);
    })) {
      return preset;
    }
  }
  for (const preset of presets) {
    if (preset.aliases.some((alias) => alias.length >= 3 && candidate.includes(alias))) {
      return preset;
    }
  }
  return DOMAIN_PRESETS.stem;
}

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
    if (b.spatialZone !== undefined && b.spatialZone !== null) {
      if (typeof b.spatialZone !== 'string' || b.spatialZone.trim().length === 0) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" spatialZone must be a non-empty string`,
          { field: `beats[${i}].spatialZone` },
        );
      }
      normalizedBeat.spatialZone = b.spatialZone.trim().normalize('NFC');
    }
    if (b.allowStaticHold !== undefined && b.allowStaticHold !== null) {
      if (typeof b.allowStaticHold !== 'boolean') {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" allowStaticHold must be a boolean`,
          { field: `beats[${i}].allowStaticHold` },
        );
      }
      normalizedBeat.allowStaticHold = b.allowStaticHold;
    }
    const VALID_BEAT_KINDS = new Set([
      'physics', 'map', 'character', 'editorial', 'math', 'data', 'code', 'auto',
      ...MANIM_SHOT_ARCHETYPES,
    ]);
    const VALID_GEO_PROJECTIONS = new Set(['equirectangular', 'mercator', 'naturalEarth', 'equalEarth', 'orthographic']);
    if (b.kind !== undefined && b.kind !== null) {
      if (typeof b.kind !== 'string' || !b.kind.trim()) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" kind must be a non-empty string`,
          { field: `beats[${i}].kind` },
        );
      }
      const normKind = b.kind.trim().toLowerCase().normalize('NFC');
      if (!VALID_BEAT_KINDS.has(normKind)) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" has unknown kind "${normKind}" (expected one of ${[...VALID_BEAT_KINDS].join(', ')})`,
          { field: `beats[${i}].kind` },
        );
      }
      normalizedBeat.kind = normKind;
    }
    if (b.archetype !== undefined && b.archetype !== null) {
      if (typeof b.archetype !== 'string' || !b.archetype.trim()) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" archetype must be a non-empty string`,
          { field: `beats[${i}].archetype` },
        );
      }
      const normArch = b.archetype.trim().toLowerCase().normalize('NFC');
      if (!MANIM_SHOT_ARCHETYPE_SET.has(normArch)) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" has unknown archetype "${normArch}" (expected one of ${MANIM_SHOT_ARCHETYPES.join(', ')})`,
          { field: `beats[${i}].archetype` },
        );
      }
      normalizedBeat.archetype = normArch;
    }
    if (isPlainObject(b.manim)) {
      normalizedBeat.manim = deepNormalizeStrings(b.manim);
    } else if (isPlainObject(b.params)) {
      normalizedBeat.manim = deepNormalizeStrings(b.params);
    }
    if (normalizedBeat.manim) {
      const m = normalizedBeat.manim;
      const VALID_COMPLEX_MAPS = new Set(['square', 'cube', 'exp', 'reciprocal', 'joukowsky', 'mobius']);
      const VALID_SURFACE_PRESETS = new Set(['saddle', 'paraboloid', 'torus', 'mobius', 'sphere', 'wave']);
      const VALID_POLY_PRESETS = new Set(['tetrahedron', 'cube', 'hexahedron', 'octahedron', 'dodecahedron', 'icosahedron', 'truncatedIcosahedron']);
      const VALID_GRAPH_ALGOS = new Set(['bfs', 'dfs', 'dijkstra', 'mst', 'topo', 'toposort', 'topological', 'coloring', 'greedycoloring', 'greedy_coloring']);
      if (m.complexMap !== undefined && m.complexMap !== null) {
        if (typeof m.complexMap !== 'string' || !VALID_COMPLEX_MAPS.has(m.complexMap)) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" has unknown manim.complexMap "${String(m.complexMap)}" (expected one of ${[...VALID_COMPLEX_MAPS].join(', ')})`,
            { field: `beats[${i}].manim.complexMap` },
          );
        }
      }
      if (m.surfacePreset !== undefined && m.surfacePreset !== null) {
        if (typeof m.surfacePreset !== 'string' || !VALID_SURFACE_PRESETS.has(m.surfacePreset)) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" has unknown manim.surfacePreset "${String(m.surfacePreset)}" (expected one of ${[...VALID_SURFACE_PRESETS].join(', ')})`,
            { field: `beats[${i}].manim.surfacePreset` },
          );
        }
      }
      if (m.polyhedronPreset !== undefined && m.polyhedronPreset !== null) {
        if (typeof m.polyhedronPreset !== 'string' || !VALID_POLY_PRESETS.has(m.polyhedronPreset)) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" has unknown manim.polyhedronPreset "${String(m.polyhedronPreset)}" (expected one of ${[...VALID_POLY_PRESETS].join(', ')})`,
            { field: `beats[${i}].manim.polyhedronPreset` },
          );
        }
      }
      if (m.algo !== undefined && m.algo !== null) {
        if (typeof m.algo !== 'string' || !VALID_GRAPH_ALGOS.has(m.algo.trim().toLowerCase())) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" has unknown manim.algo "${String(m.algo)}" (expected one of bfs, dfs, dijkstra, mst, topo, greedyColoring)`,
            { field: `beats[${i}].manim.algo` },
          );
        }
        const normAlgo = m.algo.trim().toLowerCase();
        if (normAlgo === 'mst' && m.directed === true) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" cannot combine manim.algo "mst" with directed=true`,
            { field: `beats[${i}].manim.directed` },
          );
        }
        if ((normAlgo === 'topo' || normAlgo === 'toposort' || normAlgo === 'topological') && m.directed === false) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" cannot combine manim.algo "${m.algo}" with directed=false`,
            { field: `beats[${i}].manim.directed` },
          );
        }
      }
      if (m.allowSingular !== undefined && typeof m.allowSingular !== 'boolean') {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" manim.allowSingular must be a boolean`,
          { field: `beats[${i}].manim.allowSingular` },
        );
      }
      const allowSingular = m.allowSingular === true;
      if (m.matrix !== undefined && m.matrix !== null) {
        m.matrix = normalizeDirectorMatrix2x2(m.matrix, `beats[${i}].manim.matrix`, beatId, allowSingular);
      }
      if (m.matrices !== undefined && m.matrices !== null) {
        if (!Array.isArray(m.matrices) || m.matrices.length === 0) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" manim.matrices must be a non-empty array of 2x2 matrices`,
            { field: `beats[${i}].manim.matrices` },
          );
        }
        m.matrices = m.matrices.map((mat, mIdx) => normalizeDirectorMatrix2x2(
          mat,
          `beats[${i}].manim.matrices[${mIdx}]`,
          beatId,
          allowSingular,
        ));
      }
      if (m.start !== undefined && m.start !== null || m.target !== undefined && m.target !== null) {
        const verts = Array.isArray(m.vertices) && m.vertices.length >= 2
          ? m.vertices.map((v) => nfc(v))
          : ['A', 'B', 'C', 'D', 'E'];
        const vertSet = new Set(verts);
        if (m.start !== undefined && m.start !== null) {
          if (typeof m.start !== 'string' || !m.start.trim()) {
            throw new DirectorValidationError(
              `Invalid DirectorBrief: beat "${beatId}" manim.start must be a non-empty string`,
              { field: `beats[${i}].manim.start` },
            );
          }
          const normStart = m.start.trim().normalize('NFC');
          if (!vertSet.has(normStart)) {
            throw new DirectorValidationError(
              `Invalid DirectorBrief: beat "${beatId}" manim.start "${normStart}" is not in vertices [${verts.join(', ')}]`,
              { field: `beats[${i}].manim.start` },
            );
          }
          m.start = normStart;
        }
        if (m.target !== undefined && m.target !== null) {
          if (typeof m.target !== 'string' || !m.target.trim()) {
            throw new DirectorValidationError(
              `Invalid DirectorBrief: beat "${beatId}" manim.target must be a non-empty string`,
              { field: `beats[${i}].manim.target` },
            );
          }
          const normTarget = m.target.trim().normalize('NFC');
          if (!vertSet.has(normTarget)) {
            throw new DirectorValidationError(
              `Invalid DirectorBrief: beat "${beatId}" manim.target "${normTarget}" is not in vertices [${verts.join(', ')}]`,
              { field: `beats[${i}].manim.target` },
            );
          }
          m.target = normTarget;
        }
      }
      if (m.prior !== undefined && m.prior !== null) {
        if (
          !Array.isArray(m.prior)
          || m.prior.length !== 2
          || typeof m.prior[0] !== 'number' || !Number.isFinite(m.prior[0]) || m.prior[0] < 0
          || typeof m.prior[1] !== 'number' || !Number.isFinite(m.prior[1]) || m.prior[1] < 0
          || (m.prior[0] + m.prior[1]) <= 0
        ) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" manim.prior must be [p0, p1] of two finite numbers >= 0 with sum > 0`,
            { field: `beats[${i}].manim.prior` },
          );
        }
      }
      if (m.maxHarmonics !== undefined && m.maxHarmonics !== null) {
        if (typeof m.maxHarmonics !== 'number' || !Number.isInteger(m.maxHarmonics) || m.maxHarmonics < 1) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" manim.maxHarmonics must be a positive integer >= 1`,
            { field: `beats[${i}].manim.maxHarmonics` },
          );
        }
      }
      if (m.numHarmonics !== undefined && m.numHarmonics !== null) {
        if (typeof m.numHarmonics !== 'number' || !Number.isInteger(m.numHarmonics) || m.numHarmonics < 1) {
          throw new DirectorValidationError(
            `Invalid DirectorBrief: beat "${beatId}" manim.numHarmonics must be a positive integer >= 1`,
            { field: `beats[${i}].manim.numHarmonics` },
          );
        }
      }
    }
    if (isPlainObject(b.sim)) {
      normalizedBeat.sim = deepNormalizeStrings(b.sim);
    }
    if (isPlainObject(b.character)) {
      normalizedBeat.character = deepNormalizeStrings(b.character);
    } else if (typeof b.character === 'string' && b.character.trim()) {
      normalizedBeat.character = { action: b.character.trim().normalize('NFC') };
    }
    if (typeof b.action === 'string' && b.action.trim()) {
      normalizedBeat.action = b.action.trim().normalize('NFC');
    }
    if (b.geoProjection !== undefined && b.geoProjection !== null) {
      if (typeof b.geoProjection !== 'string' || !b.geoProjection.trim()) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" geoProjection must be a non-empty string`,
          { field: `beats[${i}].geoProjection` },
        );
      }
      const normProj = b.geoProjection.trim().normalize('NFC');
      if (!VALID_GEO_PROJECTIONS.has(normProj)) {
        throw new DirectorValidationError(
          `Invalid DirectorBrief: beat "${beatId}" has unknown geoProjection "${normProj}" (expected one of ${[...VALID_GEO_PROJECTIONS].join(', ')})`,
          { field: `beats[${i}].geoProjection` },
        );
      }
      normalizedBeat.geoProjection = normProj;
    }
    if (typeof b.richText === 'boolean') {
      normalizedBeat.richText = b.richText;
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
  if (raw.spatialZone !== undefined && raw.spatialZone !== null) {
    if (typeof raw.spatialZone !== 'string' || raw.spatialZone.trim().length === 0) {
      throw new DirectorValidationError(
        'Invalid DirectorBrief: "spatialZone" must be a non-empty string',
        { field: 'spatialZone' },
      );
    }
    normalized.spatialZone = raw.spatialZone.trim().normalize('NFC');
  }
  if (raw.allowStaticHold !== undefined && raw.allowStaticHold !== null) {
    if (typeof raw.allowStaticHold !== 'boolean') {
      throw new DirectorValidationError(
        'Invalid DirectorBrief: "allowStaticHold" must be a boolean',
        { field: 'allowStaticHold' },
      );
    }
    normalized.allowStaticHold = raw.allowStaticHold;
  }
  if (typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) && raw.durationSec > 0) {
    normalized.durationSec = raw.durationSec;
  }
  if (isPlainObject(raw.speaker)) {
    normalized.speaker = deepNormalizeStrings(raw.speaker);
  } else if (typeof raw.speaker === 'string' && raw.speaker.trim()) {
    normalized.speaker = { name: raw.speaker.trim().normalize('NFC') };
  }
  if (isPlainObject(raw.citation)) {
    normalized.citation = deepNormalizeStrings(raw.citation);
  } else if (typeof raw.source === 'string' && raw.source.trim()) {
    normalized.citation = { source: raw.source.trim().normalize('NFC') };
  }
  if (typeof raw.watermark === 'string' && raw.watermark.trim()) {
    normalized.watermark = raw.watermark.trim().normalize('NFC');
  }
  if (isPlainObject(raw.geoFocus)) {
    normalized.geoFocus = deepNormalizeStrings(raw.geoFocus);
  }

  return normalized;
}

function makeSeed(id) {
  return deriveSeed(1337, id) & 0x7fffffff;
}

function resolveBeatManimArchetype(brief, beat, beatIndex) {
  if (beat?.archetype && MANIM_SHOT_ARCHETYPE_SET.has(beat.archetype)) {
    return beat.archetype;
  }
  if (beat?.kind && MANIM_SHOT_ARCHETYPE_SET.has(beat.kind)) {
    return beat.kind;
  }
  const preset = brief?.domain ? resolveDomainPreset(brief.domain) : null;
  if (!preset?.defaultArchetype) return null;
  const combined = `${beat?.visualIntent ?? ''} ${beat?.narration ?? ''}`.toLowerCase();
  if (preset.id === 'graph-probability') {
    if (/bayes|xác suất|prob|sample|không gian mẫu|unit.?interval/i.test(combined)) {
      return 'manim_bayes_space';
    }
    if (/graph|đồ thị|bfs|dfs|dijkstra|mst|topo|adjacency|ma trận kề/i.test(combined)) {
      return 'manim_graph_algo';
    }
    return beatIndex % 2 === 1 ? 'manim_bayes_space' : 'manim_graph_algo';
  }
  if (preset.id === 'calculus-3d') {
    if (/polyhedr|đa diện|euler|icosahedr|dodecahedr|tetrahedr|octahedr/i.test(combined)) {
      return 'manim_polyhedron_3d';
    }
    return 'manim_surface_3d';
  }
  return preset.defaultArchetype;
}

function buildManimAtomicEl({ id, cx, cy, width, height, nodeType, timingBase, props, extraFremion = {}, strokeColor = PALETTE.ink }) {
  return {
    id,
    type: 'rectangle',
    x: Math.round(cx - width * 0.5),
    y: Math.round(cy - height * 0.5),
    width,
    height,
    angle: 0,
    strokeColor,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1.5,
    strokeStyle: 'solid',
    roughness: 0,
    roundness: null,
    opacity: 100,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: makeSeed(id),
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        ...timingBase,
        nodeType,
        nodeId: id,
        ...extraFremion,
        props,
      },
    },
  };
}

function hexToRgba(hex, alpha) {
  const s = typeof hex === 'string' ? hex.trim() : '';
  const m = /^#([0-9a-f]{6})$/i.exec(s);
  if (!m) return `rgba(161, 161, 170, ${alpha})`;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function normalizeDirectorMatrix2x2(raw, fieldPath, beatId, allowSingular = false) {
  if (!Array.isArray(raw)) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: beat "${beatId}" ${fieldPath} must be a 2x2 array [[a,b],[c,d]] or 4-element flat array [a,b,c,d]`,
      { field: fieldPath },
    );
  }
  let a;
  let b;
  let c;
  let d;
  if (raw.length === 4 && !raw.some((el) => Array.isArray(el))) {
    [a, b, c, d] = raw;
  } else if (raw.length === 2 && Array.isArray(raw[0]) && Array.isArray(raw[1]) && raw[0].length === 2 && raw[1].length === 2) {
    [[a, b], [c, d]] = raw;
  } else {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: beat "${beatId}" ${fieldPath} must be a 2x2 array [[a,b],[c,d]] or 4-element flat array [a,b,c,d]`,
      { field: fieldPath },
    );
  }
  if (
    typeof a !== 'number' || !Number.isFinite(a)
    || typeof b !== 'number' || !Number.isFinite(b)
    || typeof c !== 'number' || !Number.isFinite(c)
    || typeof d !== 'number' || !Number.isFinite(d)
  ) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: beat "${beatId}" ${fieldPath} entries must all be finite numbers`,
      { field: fieldPath },
    );
  }
  const det = a * d - b * c;
  if (!allowSingular && Math.abs(det) < 1e-9) {
    throw new DirectorValidationError(
      `Invalid DirectorBrief: beat "${beatId}" ${fieldPath} is singular (det=${det}); set manim.allowSingular=true to allow singular matrices`,
      { field: fieldPath },
    );
  }
  return [[a, b], [c, d]];
}

function buildManimMathEl({ id, cx, cy, width, height, latex, fontSize = 36, color = PALETTE.inkPure, timingBase, extraFremion = {} }) {
  const cleanLatex = nfc(latex);
  const mathText = `$$${cleanLatex}$$`;
  return {
    id,
    type: 'text',
    x: Math.round(cx - width * 0.5),
    y: Math.round(cy - height * 0.5),
    width,
    height,
    angle: 0,
    strokeColor: color,
    backgroundColor: 'transparent',
    opacity: 100,
    text: mathText,
    originalText: mathText,
    fontSize,
    fontFamily: 3,
    textAlign: 'center',
    verticalAlign: 'middle',
    containerId: null,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: makeSeed(id),
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        ...timingBase,
        nodeType: 'MathExpr',
        nodeId: id,
        latex: cleanLatex,
        ...extraFremion,
        props: { displayMode: true, fontSize, color },
      },
    },
  };
}

function emitManimArchetypeBeatElements(elements, { brief, beat, beatIndex, W, timingBase, chapterTitleById }) {
  const archetype = resolveBeatManimArchetype(brief, beat, beatIndex);
  if (!archetype) return false;

  const beatDur = beat.end - beat.start;
  const enterAt = timingBase.enterAt;
  const animDur = roundNum(Math.max(0.45, beatDur * 0.62), 4);
  const params = isPlainObject(beat.manim) ? beat.manim : {};
  const budget = Array.isArray(brief?.accentBudget)
    ? brief.accentBudget
    : [PALETTE.accentAmber, PALETTE.accentSlate];
  const primaryAccent = budget.length > 0 ? budget[0] : PALETTE.inkPure;
  const secondaryAccent = budget.length > 1 ? budget[1] : PALETTE.inkMuted;
  const singleOrSecondaryAccent = budget.length >= 2 ? secondaryAccent : primaryAccent;

  // 1. Compact beat tag at y = 200
  const chapterLabel = beat.chapter
    ? (chapterTitleById.get(beat.chapter) ?? beat.chapter)
    : beat.id.toUpperCase();
  const tagText = `${String(beatIndex + 1).padStart(2, '0')} · ${chapterLabel}`.normalize('NFC');
  const tagW = 720;
  const tagH = 30;
  elements.push({
    id: `${beat.id}_tag`,
    type: 'text',
    x: Math.round(W * 0.5 - tagW * 0.5),
    y: Math.round(200 - tagH * 0.5),
    width: tagW,
    height: tagH,
    angle: 0,
    strokeColor: PALETTE.inkMuted,
    backgroundColor: 'transparent',
    opacity: 100,
    text: tagText,
    originalText: tagText,
    fontSize: 18,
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

  // 2. Archetype-specific STEM Manim primitives in y = 250..740
  if (archetype === 'manim_linear_transform') {
    const allowSingular = Boolean(params.allowSingular);
    const hasCustomMatrix = params.matrix !== undefined && params.matrix !== null;
    const hasCustomMatrices = Array.isArray(params.matrices) && params.matrices.length > 0;
    const normSingleMatrix = hasCustomMatrix
      ? normalizeDirectorMatrix2x2(params.matrix, 'manim.matrix', beat.id, allowSingular)
      : null;
    const matrices = hasCustomMatrices
      ? params.matrices.map((m, mIdx) => normalizeDirectorMatrix2x2(m, `manim.matrices[${mIdx}]`, beat.id, allowSingular))
      : (normSingleMatrix ? [normSingleMatrix] : [[[1, 0.5], [0, 1]], [[0.866, -0.5], [0.5, 0.866]]]);
    const displayRows = normSingleMatrix
      ? normSingleMatrix
      : (hasCustomMatrices ? matrices[matrices.length - 1] : [[1, 0.5], [0, 1]]);
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_ltg`,
      cx: 620,
      cy: 500,
      width: 520,
      height: 390,
      nodeType: 'LinearTransformGrid',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        animateProgress: { prop: 'progress', from: 0, to: 1, at: roundNum(enterAt + 0.08, 4), duration: animDur, ease: 'power2.inOut' },
      },
      props: {
        width: 520,
        height: 390,
        xRange: [-3, 3, 1],
        yRange: [-2.5, 2.5, 1],
        matrices,
        allowSingular,
        interpolation: params.interpolation === 'linear' ? 'linear' : 'polar',
        progress: 0,
        showBackgroundGrid: true,
        showAxes: true,
        showBasisVectors: true,
        showBasisLabels: true,
        showEigenvectors: true,
        showEigenlines: true,
        showDeterminantArea: true,
        showDeterminantLabel: true,
        basisIColor: primaryAccent,
        basisJColor: secondaryAccent,
        detPositiveFill: hexToRgba(primaryAccent, 0.20),
        detPositiveStroke: primaryAccent,
        detNegativeFill: hexToRgba(secondaryAccent, 0.20),
        detNegativeStroke: secondaryAccent,
        transformedGridColor: hexToRgba(singleOrSecondaryAccent, 0.45),
        fontSize: 16,
      },
    }));
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_matrix`,
      cx: 1320,
      cy: 410,
      width: 220,
      height: 130,
      nodeType: 'MatrixNode',
      timingBase,
      props: {
        rows: displayRows,
        bracketType: params.bracketType ?? 'square',
        cellHeight: 46,
        fontSize: 28,
        color: PALETTE.inkPure,
        bracketColor: primaryAccent,
        precision: 2,
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1320,
      cy: 585,
      width: 460,
      height: 90,
      latex: beat.latex || '\\det(A) = ad - bc',
      fontSize: 34,
      color: PALETTE.inkPure,
      timingBase,
    }));
  } else if (archetype === 'manim_complex_map') {
    const validMaps = new Set(['square', 'cube', 'exp', 'reciprocal', 'joukowsky', 'mobius']);
    const mapPreset = typeof params.complexMap === 'string' && validMaps.has(params.complexMap)
      ? params.complexMap
      : 'square';
    const defaultLatexByMap = {
      square: 'w = f(z) = z^2',
      cube: 'w = f(z) = z^3',
      exp: 'w = f(z) = e^{z}',
      reciprocal: 'w = f(z) = \\frac{1}{z}',
      joukowsky: 'w = z + \\frac{1}{z}',
      mobius: 'w = \\frac{z}{0.35z + 1}',
    };
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_cplane`,
      cx: 640,
      cy: 500,
      width: 540,
      height: 390,
      nodeType: 'ComplexPlane',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        animateProgress: { prop: 'mapProgress', from: 0, to: 0.85, at: roundNum(enterAt + 0.08, 4), duration: animDur, ease: 'power2.inOut' },
      },
      props: {
        width: 540,
        height: 390,
        xRange: [-3, 3, 1],
        yRange: [-2, 2, 1],
        complexMapFn: mapPreset,
        mapProgress: 0,
        showPolarGrid: true,
        imaginarySymbol: 'i',
        xLabel: 'Re',
        yLabel: 'Im',
        transformedGridColor: hexToRgba(singleOrSecondaryAccent, 0.48),
        axisColor: PALETTE.inkMuted,
        labelColor: PALETTE.ink,
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1360,
      cy: 500,
      width: 460,
      height: 100,
      latex: beat.latex || defaultLatexByMap[mapPreset],
      fontSize: 38,
      color: PALETTE.inkPure,
      timingBase,
    }));
  } else if (archetype === 'manim_surface_3d') {
    const validSurfaces = new Set(['saddle', 'paraboloid', 'torus', 'mobius', 'sphere', 'wave']);
    const surfPreset = typeof params.surfacePreset === 'string' && validSurfaces.has(params.surfacePreset)
      ? params.surfacePreset
      : 'saddle';
    const vpId = `${beat.id}_vp3d`;
    elements.push(buildManimAtomicEl({
      id: vpId,
      cx: 650,
      cy: 500,
      width: 580,
      height: 390,
      nodeType: 'Viewport3D',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        moveCamera: {
          targets: { theta: -0.25, phi: 1.02 },
          at: roundNum(enterAt + 0.08, 4),
          duration: animDur,
          ease: 'power2.inOut',
        },
      },
      props: {
        width: 580,
        height: 390,
        clipViewport: true,
        camera3d: {
          phi: 1.12,
          theta: -0.78,
          gamma: 0,
          distance: 7.4,
          focalLength: 11,
          zoom: 1.0,
          scalePx: 68,
          projection: 'perspective',
          target: [0, 0, 0],
          ambientRotationRate: 0.18,
        },
        objects3d: [
          {
            type: 'ThreeDAxes',
            xRange: [-2.5, 2.5, 1],
            yRange: [-2.5, 2.5, 1],
            zRange: [-2, 2, 1],
            axisColor: PALETTE.inkMuted,
            gridColor: PALETTE.inkFaint,
            labelColor: PALETTE.ink,
          },
          {
            type: 'ParametricSurface3D',
            preset: surfPreset,
            uSegments: 22,
            vSegments: 22,
            shading: 'shaded',
            colorMode: 'height',
            lowColor: secondaryAccent,
            midColor: PALETTE.inkMuted,
            highColor: primaryAccent,
            fillOpacity: 0.78,
          },
          {
            type: 'TangentPlane3D',
            preset: surfPreset,
            u0: 0.65,
            v0: -0.45,
            size: 1.35,
            segments: 6,
            showNormal: true,
            normalLength: 1.75,
            showContactDot: true,
            fill: hexToRgba(primaryAccent, 0.22),
            stroke: primaryAccent,
            normalColor: primaryAccent,
          },
        ],
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_pin_katex`,
      cx: 650,
      cy: 340,
      width: 140,
      height: 44,
      latex: '\\hat{n}',
      fontSize: 22,
      color: primaryAccent,
      timingBase,
      extraFremion: {
        allowOverlap: true,
        pinTo3D: { viewportId: vpId, point: [0.0, 0.0, 2.15], offset: [0, -16] },
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1380,
      cy: 500,
      width: 500,
      height: 100,
      latex: beat.latex || 'z = f(x,y), \\; dz = f_x\\,dx + f_y\\,dy',
      fontSize: 30,
      color: PALETTE.inkPure,
      timingBase,
    }));
  } else if (archetype === 'manim_polyhedron_3d') {
    const validPolys = new Set(['tetrahedron', 'cube', 'hexahedron', 'octahedron', 'dodecahedron', 'icosahedron', 'truncatedIcosahedron']);
    const polyPreset = typeof params.polyhedronPreset === 'string' && validPolys.has(params.polyhedronPreset)
      ? params.polyhedronPreset
      : 'truncatedIcosahedron';
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_poly_vp3d`,
      cx: 660,
      cy: 500,
      width: 540,
      height: 390,
      nodeType: 'Viewport3D',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        moveCamera: {
          targets: { theta: 0.35, phi: 0.98 },
          at: roundNum(enterAt + 0.08, 4),
          duration: animDur,
          ease: 'power2.inOut',
        },
      },
      props: {
        width: 540,
        height: 390,
        clipViewport: true,
        camera3d: {
          phi: 1.15,
          theta: -0.65,
          gamma: 0,
          distance: 6.8,
          focalLength: 11,
          zoom: 1.0,
          scalePx: 78,
          projection: 'perspective',
          target: [0, 0, 0],
          ambientRotationRate: 0.32,
        },
        objects3d: [
          {
            type: 'Polyhedron3D',
            preset: polyPreset,
            radius: 1.65,
            fill: secondaryAccent,
            pentagonFill: primaryAccent,
            stroke: PALETTE.inkPure,
            strokeWidth: 1.4,
            fillOpacity: 0.88,
          },
        ],
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1350,
      cy: 500,
      width: 440,
      height: 100,
      latex: beat.latex || 'V - E + F = 2',
      fontSize: 40,
      color: PALETTE.inkPure,
      timingBase,
    }));
  } else if (archetype === 'manim_graph_algo') {
    const verts = Array.isArray(params.vertices) && params.vertices.length >= 2
      ? params.vertices.map((v) => nfc(v))
      : ['A', 'B', 'C', 'D', 'E'];
    const edges = Array.isArray(params.edges) && params.edges.length > 0
      ? params.edges
      : [
          { from: 'A', to: 'B', weight: 2 },
          { from: 'A', to: 'C', weight: 4 },
          { from: 'B', to: 'D', weight: 3 },
          { from: 'C', to: 'D', weight: 1 },
          { from: 'D', to: 'E', weight: 2 },
          { from: 'B', to: 'E', weight: 6 },
        ];
    const algoRaw = typeof params.algo === 'string' ? params.algo.trim() : 'dijkstra';
    const algoNorm = algoRaw.toLowerCase();
    const isUndirected = algoNorm === 'mst' || params.directed === false;
    const vIdx = new Map(verts.map((v, i) => [v, i]));
    const adjRows = Array.from({ length: verts.length }, () => Array(verts.length).fill(0));
    for (const e of edges) {
      const fr = Array.isArray(e) ? nfc(e[0]) : nfc(e.from);
      const to = Array.isArray(e) ? nfc(e[1]) : nfc(e.to);
      const rawWt = Array.isArray(e) ? e[2] : e.weight;
      const wt = Number.isFinite(Number(rawWt)) ? Number(rawWt) : 1;
      if (vIdx.has(fr) && vIdx.has(to)) {
        adjRows[vIdx.get(fr)][vIdx.get(to)] = wt;
        if (isUndirected) {
          adjRows[vIdx.get(to)][vIdx.get(fr)] = wt;
        }
      }
    }
    const startVertex = typeof params.start === 'string' && params.start.trim() && vIdx.has(nfc(params.start.trim()))
      ? nfc(params.start.trim())
      : verts[0];
    const targetVertex = typeof params.target === 'string' && params.target.trim() && vIdx.has(nfc(params.target.trim()))
      ? nfc(params.target.trim())
      : undefined;
    const matrixId = `${beat.id}_adj_matrix`;
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_graph`,
      cx: 600,
      cy: 500,
      width: 460,
      height: 360,
      nodeType: isUndirected ? 'MathGraph' : 'DiGraph',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        syncMatrixNodeId: matrixId,
        animateTraversal: {
          algo: algoRaw,
          start: startVertex,
          ...(targetVertex !== undefined ? { target: targetVertex } : {}),
          at: roundNum(enterAt + 0.1, 4),
          duration: animDur,
        },
      },
      props: {
        vertices: verts,
        edges,
        layout: params.layout ?? 'circular',
        width: 460,
        height: 360,
        showLabels: true,
        showWeights: true,
        activeColor: primaryAccent,
        visitedColor: secondaryAccent,
        labelColor: PALETTE.inkPure,
        weightColor: PALETTE.ink,
      },
    }));
    elements.push(buildManimAtomicEl({
      id: matrixId,
      cx: 1330,
      cy: 500,
      width: 340,
      height: 290,
      nodeType: 'MatrixNode',
      timingBase,
      props: {
        rows: adjRows,
        bracketType: 'square',
        rowLabels: verts,
        colLabels: verts,
        cellWidth: 42,
        cellHeight: 38,
        fontSize: 20,
        color: PALETTE.inkPure,
        bracketColor: primaryAccent,
        precision: 0,
      },
    }));
  } else if (archetype === 'manim_bayes_space') {
    const rawPrior = Array.isArray(params.prior) && params.prior.length === 2 ? params.prior : [0.3, 0.7];
    const p0 = typeof rawPrior[0] === 'number' && Number.isFinite(rawPrior[0]) && rawPrior[0] >= 0 ? rawPrior[0] : 0.3;
    const p1 = typeof rawPrior[1] === 'number' && Number.isFinite(rawPrior[1]) && rawPrior[1] >= 0 ? rawPrior[1] : 0.7;
    const pSum = p0 + p1;
    const pH = pSum > 0 ? p0 / pSum : 0.3;
    const pNotH = 1 - pH;
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_sample_space`,
      cx: 600,
      cy: 515,
      width: 310,
      height: 310,
      nodeType: 'SampleSpace',
      timingBase,
      extraFremion: { sfx: beat.sfx },
      props: {
        width: 310,
        height: 310,
        title: 'Không gian mẫu Bayes'.normalize('NFC'),
        showTitle: true,
        topLabels: ['P(H)', 'P(¬H)'],
        showPercentages: true,
        fill: '#121216',
        stroke: PALETTE.inkMuted,
        labelColor: PALETTE.inkPure,
        fontSize: 16,
        tree: {
          id: 'root',
          label: '',
          color: null,
          fillOpacity: 1,
          textColor: null,
          axis: 'x',
          weights: [roundNum(pH, 4), roundNum(pNotH, 4)],
          children: [
            {
              id: 'H',
              label: 'H',
              color: null,
              fillOpacity: 1,
              textColor: null,
              axis: 'y',
              weights: [0.85, 0.15],
              children: [
                { id: 'H_pos', label: 'H ∩ E', color: primaryAccent, fillOpacity: 0.28, textColor: PALETTE.inkPure, axis: null, weights: null, children: null },
                { id: 'H_neg', label: 'H ∩ ¬E', color: '#18181F', fillOpacity: 0.85, textColor: PALETTE.ink, axis: null, weights: null, children: null },
              ],
            },
            {
              id: 'notH',
              label: '¬H',
              color: null,
              fillOpacity: 1,
              textColor: null,
              axis: 'y',
              weights: [0.2, 0.8],
              children: [
                { id: 'notH_pos', label: '¬H ∩ E', color: secondaryAccent, fillOpacity: 0.24, textColor: PALETTE.inkPure, axis: null, weights: null, children: null },
                { id: 'notH_neg', label: '¬H ∩ ¬E', color: '#14141A', fillOpacity: 0.85, textColor: PALETTE.inkMuted, axis: null, weights: null, children: null },
              ],
            },
          ],
        },
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1320,
      cy: 415,
      width: 480,
      height: 96,
      latex: beat.latex || 'P(H\\mid E) = \\frac{P(E\\mid H)\\,P(H)}{P(E)}',
      fontSize: 32,
      color: PALETTE.inkPure,
      timingBase,
    }));
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_unit_interval`,
      cx: 1320,
      cy: 585,
      width: 420,
      height: 60,
      nodeType: 'UnitInterval',
      timingBase,
      props: {
        length: 400,
        xRange: [0, 1, 0.2],
        decimalPlaces: 1,
        includeTicks: true,
        includeNumbers: true,
        includeTip: false,
        color: PALETTE.inkMuted,
        labelColor: PALETTE.inkPure,
        fontSize: 18,
      },
    }));
  } else if (archetype === 'manim_fourier_taylor') {
    const maxHarmonics = Number.isInteger(params.maxHarmonics) && params.maxHarmonics >= 1 ? params.maxHarmonics : 16;
    const numHarmonics = Number.isInteger(params.numHarmonics) && params.numHarmonics >= 1 ? params.numHarmonics : Math.min(12, maxHarmonics);
    const pts = [];
    const nPts = Math.max(64, maxHarmonics);
    for (let k = 0; k < nPts; k++) {
      const a = (Math.PI * 2 * k) / nPts;
      const r = 115 + 32 * Math.cos(3 * a);
      pts.push({ x: roundNum(Math.cos(a) * r, 3), y: roundNum(Math.sin(a) * r, 3) });
    }
    elements.push(buildManimAtomicEl({
      id: `${beat.id}_fourier`,
      cx: 630,
      cy: 500,
      width: 340,
      height: 340,
      nodeType: 'FourierEpicycles',
      timingBase,
      extraFremion: {
        sfx: beat.sfx,
        animateProgress: { prop: 'progress', from: 0.2, to: 0.96, at: roundNum(enterAt + 0.08, 4), duration: animDur, ease: 'linear' },
      },
      props: {
        points: pts,
        maxHarmonics,
        numHarmonics,
        progress: 0.2,
        showCircles: true,
        showArms: true,
        showTrace: true,
        circleColor: hexToRgba(singleOrSecondaryAccent, 0.42),
        armColor: PALETTE.inkMuted,
        traceColor: primaryAccent,
        tipColor: primaryAccent,
      },
    }));
    elements.push(buildManimMathEl({
      id: `${beat.id}_focal`,
      cx: 1330,
      cy: 500,
      width: 480,
      height: 100,
      latex: beat.latex || 'f(t) = \\sum_{k=-N}^{N} c_k\\,e^{i k \\omega t}',
      fontSize: 34,
      color: PALETTE.inkPure,
      timingBase,
    }));
  }

  // 3. Beat narration subtitle cleanly above TimelineRuler (y = 842, well above 948)
  const wrappedNarration = wrapTextLines(beat.narration, 56, 2);
  const narLines = wrappedNarration.split('\n').length;
  const narH = Math.max(40, Math.round(narLines * 26 * 1.32));
  const narW = 1120;
  elements.push({
    id: `${beat.id}_narration`,
    type: 'text',
    x: Math.round(W * 0.5 - narW * 0.5),
    y: Math.round(842 - narH * 0.5),
    width: narW,
    height: narH,
    angle: 0,
    strokeColor: PALETTE.ink,
    backgroundColor: 'transparent',
    opacity: 100,
    text: wrappedNarration,
    originalText: wrappedNarration,
    fontSize: 26,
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

  return true;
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

    // Wave 8 AI Director v5: STEM Manim archetype beats emit domain-native primitives
    if (emitManimArchetypeBeatElements(elements, { brief, beat, beatIndex: i, W, timingBase, chapterTitleById })) {
      continue;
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

export const DEFAULT_REPAIR_OPTIONS = Object.freeze({
  selfRepair: true,
  maxIterations: 4,
  minFontSize: 18,
  dimOpacity: 0.12,
  minNodeGap: 16,
  safeX: LAYOUT.safeX,
  safeY: LAYOUT.safeY,
  rulerHeight: LAYOUT.rulerHeight,
  minCameraZoom: 0.35,
  maxCameraZoom: 1.0,
});

const MONO_INK_COLORS = new Set([
  PALETTE.inkPure.toLowerCase(),
  PALETTE.ink.toLowerCase(),
  PALETTE.inkMuted.toLowerCase(),
  PALETTE.inkDim.toLowerCase(),
  PALETTE.inkFaint.toLowerCase(),
  PALETTE.bg.toLowerCase(),
  PALETTE.bgDeep.toLowerCase(),
  PALETTE.bgElevated.toLowerCase(),
  PALETTE.bgSubtle.toLowerCase(),
  'transparent',
  'none',
]);

function deepCloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJson).join(',')}]`;
  }
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

function computeBlueprintFingerprint(blueprint) {
  return deriveSeed(1337, canonicalJson(blueprint));
}

function validateRepairOptions(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const maxIterations = safeOpts.maxIterations ?? DEFAULT_REPAIR_OPTIONS.maxIterations;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new RangeError(`maxIterations must be a finite integer >= 1, got ${maxIterations}`);
  }
  const minFontSize = safeOpts.minFontSize ?? DEFAULT_REPAIR_OPTIONS.minFontSize;
  if (typeof minFontSize !== 'number' || !Number.isFinite(minFontSize) || minFontSize <= 0) {
    throw new RangeError(`minFontSize must be a positive finite number, got ${minFontSize}`);
  }
  const dimOpacity = safeOpts.dimOpacity ?? DEFAULT_REPAIR_OPTIONS.dimOpacity;
  if (typeof dimOpacity !== 'number' || !Number.isFinite(dimOpacity) || dimOpacity < 0 || dimOpacity > 0.15) {
    throw new RangeError(
      `dimOpacity must be between 0 and 0.15 (VisualAuditor foreground cutoff), got ${dimOpacity}`,
    );
  }
  const minNodeGap = safeOpts.minNodeGap ?? DEFAULT_REPAIR_OPTIONS.minNodeGap;
  if (typeof minNodeGap !== 'number' || !Number.isFinite(minNodeGap) || minNodeGap < 0) {
    throw new RangeError(`minNodeGap must be a non-negative finite number, got ${minNodeGap}`);
  }
  const safeX = safeOpts.safeX ?? DEFAULT_REPAIR_OPTIONS.safeX;
  const safeY = safeOpts.safeY ?? DEFAULT_REPAIR_OPTIONS.safeY;
  const rulerHeight = safeOpts.rulerHeight ?? DEFAULT_REPAIR_OPTIONS.rulerHeight;
  const minCameraZoom = safeOpts.minCameraZoom ?? DEFAULT_REPAIR_OPTIONS.minCameraZoom;
  const maxCameraZoom = safeOpts.maxCameraZoom ?? DEFAULT_REPAIR_OPTIONS.maxCameraZoom;
  if (safeOpts.auditFn !== undefined && safeOpts.auditFn !== null && typeof safeOpts.auditFn !== 'function') {
    throw new TypeError(`auditFn must be a function when provided, got ${typeof safeOpts.auditFn}`);
  }
  if (
    safeOpts.onRepairIteration !== undefined
    && safeOpts.onRepairIteration !== null
    && typeof safeOpts.onRepairIteration !== 'function'
  ) {
    throw new TypeError(`onRepairIteration must be a function when provided`);
  }

  return {
    selfRepair: safeOpts.selfRepair !== false,
    maxIterations,
    minFontSize,
    dimOpacity,
    minNodeGap,
    safeX: Number.isFinite(safeX) && safeX >= 0 ? safeX : DEFAULT_REPAIR_OPTIONS.safeX,
    safeY: Number.isFinite(safeY) && safeY >= 0 ? safeY : DEFAULT_REPAIR_OPTIONS.safeY,
    rulerHeight: Number.isFinite(rulerHeight) && rulerHeight >= 0 ? rulerHeight : DEFAULT_REPAIR_OPTIONS.rulerHeight,
    minCameraZoom: Number.isFinite(minCameraZoom) && minCameraZoom > 0 ? minCameraZoom : DEFAULT_REPAIR_OPTIONS.minCameraZoom,
    maxCameraZoom: Number.isFinite(maxCameraZoom) && maxCameraZoom >= 0.1 ? maxCameraZoom : DEFAULT_REPAIR_OPTIONS.maxCameraZoom,
  };
}

function isChromaticHex(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim().toLowerCase();
  if (!trimmed || MONO_INK_COLORS.has(trimmed)) return false;
  if (!trimmed.startsWith('#')) return false;
  const hex = trimmed.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    const r = parseInt(hex[0] + hex[0], 16);
    const g = parseInt(hex[1] + hex[1], 16);
    const b = parseInt(hex[2] + hex[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return Math.max(r, g, b) - Math.min(r, g, b) >= 20;
    }
  } else if (hex.length === 6 || hex.length === 8) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return Math.max(r, g, b) - Math.min(r, g, b) >= 20;
    }
  }
  return true;
}

function buildNodeLookup(nodes) {
  const byId = new Map();
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.id) byId.set(node.id, node);
    if (node.nodeId && !byId.has(node.nodeId)) byId.set(node.nodeId, node);
    if (node.excalidrawId && !byId.has(node.excalidrawId)) byId.set(node.excalidrawId, node);
  }
  return byId;
}

function screenBoxToCenterOrigin(box, W, H) {
  const width = Math.max(0, Number(box.width) || 0);
  const height = Math.max(0, Number(box.height) || 0);
  const cx = (Number(box.x) || 0) - W * 0.5 + width * 0.5;
  const cy = (Number(box.y) || 0) - H * 0.5 + height * 0.5;
  return { cx, cy, width, height };
}

function resolveNodeBoxCenterOrigin(node, reportedBox, geometryNodesById, W, H) {
  if (reportedBox && Number.isFinite(reportedBox.x) && Number.isFinite(reportedBox.y)) {
    return screenBoxToCenterOrigin(reportedBox, W, H);
  }
  const geoEntry = geometryNodesById.get(node.id) ?? geometryNodesById.get(node.nodeId);
  if (geoEntry?.screenBounds && Number.isFinite(geoEntry.screenBounds.x)) {
    return screenBoxToCenterOrigin(geoEntry.screenBounds, W, H);
  }
  const width = Math.max(20, Number(node.props?.width ?? node.props?.maxWidth ?? node.width) || 240);
  const height = Math.max(20, Number(node.props?.height ?? node.height) || 64);
  return {
    cx: Number.isFinite(node.x) ? node.x : 0,
    cy: Number.isFinite(node.y) ? node.y : 0,
    width,
    height,
  };
}

function setNodeColorMonochrome(node, allowedSet = null) {
  if (!node.props || typeof node.props !== 'object') node.props = {};
  const shouldStrip = (c) => isChromaticHex(c) && (!allowedSet || !allowedSet.has(c.trim().toLowerCase()));
  if (node.nodeType === 'VectorPath') {
    if (shouldStrip(node.props.stroke)) node.props.stroke = PALETTE.ink;
    if (shouldStrip(node.props.strokeColor)) node.props.strokeColor = PALETTE.ink;
    if (shouldStrip(node.props.color)) node.props.color = PALETTE.ink;
  } else if (node.nodeType === 'GeoMap2D') {
    if (shouldStrip(node.props.riverStroke)) node.props.riverStroke = PALETTE.inkMuted;
    if (shouldStrip(node.props.highlightStroke)) node.props.highlightStroke = PALETTE.inkPure;
    if (shouldStrip(node.props.archipelagoStroke)) node.props.archipelagoStroke = PALETTE.inkDim;
    if (shouldStrip(node.props.cityColor)) node.props.cityColor = PALETTE.inkPure;
    if (shouldStrip(node.props.routeColor)) node.props.routeColor = PALETTE.ink;
    if (shouldStrip(node.props.secondaryRouteColor)) node.props.secondaryRouteColor = PALETTE.inkMuted;
  } else {
    if (shouldStrip(node.props.color)) node.props.color = PALETTE.inkPure;
    if (shouldStrip(node.props.strokeColor)) node.props.strokeColor = PALETTE.ink;
    if (shouldStrip(node.props.stroke)) node.props.stroke = PALETTE.ink;
    if (shouldStrip(node.props.accentColor)) node.props.accentColor = PALETTE.inkPure;
  }
  if (shouldStrip(node.props.fill)) {
    node.props.fill = null;
  }
}

function scaleNodeSize(node, ratio, minFontSize) {
  let changed = false;
  if (!node.props || typeof node.props !== 'object') node.props = {};
  for (const fsKey of ['fontSize', 'nameFontSize', 'roleFontSize', 'titleFontSize', 'bodyFontSize']) {
    if (typeof node.props[fsKey] === 'number' && Number.isFinite(node.props[fsKey])) {
      const floorFs = fsKey === 'fontSize' || fsKey === 'titleFontSize' ? minFontSize : Math.max(10, Math.round(minFontSize * 0.7));
      const nextFs = Math.max(floorFs, Math.floor(node.props[fsKey] * ratio));
      if (nextFs < node.props[fsKey]) {
        node.props[fsKey] = nextFs;
        changed = true;
      }
    }
  }
  if (typeof node.props.maxWidth === 'number' && Number.isFinite(node.props.maxWidth) && node.props.maxWidth > 0) {
    const nextMW = roundNum(Math.max(120, node.props.maxWidth * ratio), 2);
    if (nextMW < node.props.maxWidth) {
      node.props.maxWidth = nextMW;
      changed = true;
    }
  }
  if (typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0) {
    const nextW = roundNum(Math.max(40, node.width * ratio), 2);
    if (nextW < node.width) {
      node.width = nextW;
      changed = true;
    }
  }
  if (typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0) {
    const nextH = roundNum(Math.max(20, node.height * ratio), 2);
    if (nextH < node.height) {
      node.height = nextH;
      changed = true;
    }
  }
  if (typeof node.props.width === 'number' && Number.isFinite(node.props.width) && node.props.width > 0) {
    const nextPW = roundNum(Math.max(40, node.props.width * ratio), 2);
    if (nextPW < node.props.width) {
      node.props.width = nextPW;
      changed = true;
    }
  }
  if (typeof node.props.height === 'number' && Number.isFinite(node.props.height) && node.props.height > 0) {
    const nextPH = roundNum(Math.max(20, node.props.height * ratio), 2);
    if (nextPH < node.props.height) {
      node.props.height = nextPH;
      changed = true;
    }
  }
  return changed;
}

function dimBlueprintNode(node, dimOpacity) {
  let changed = false;
  if ((node.opacity ?? 1) > dimOpacity) {
    node.opacity = dimOpacity;
    changed = true;
  }
  if (node.fremion && typeof node.fremion === 'object') {
    if (node.fremion.initialOpacity === undefined || node.fremion.initialOpacity > dimOpacity) {
      node.fremion.initialOpacity = dimOpacity;
      changed = true;
    }
    if (node.fremion.targetOpacity === undefined || node.fremion.targetOpacity > dimOpacity) {
      node.fremion.targetOpacity = dimOpacity;
      changed = true;
    }
  }
  return changed;
}

function resolveFocalBeatAtFrame(blueprint, frame, fps) {
  const beats = Array.isArray(blueprint.brief?.beats) ? blueprint.brief.beats : [];
  if (beats.length === 0) return null;
  const t = Number.isFinite(frame) ? frame / Math.max(1, fps || 60) : 0;
  return beats.find((b) => t >= b.start && t < b.end) ?? beats[0];
}

function _repairSceneBlueprintWithTrace(blueprint, auditReport, opts = {}) {
  if (!blueprint || typeof blueprint !== 'object' || !Array.isArray(blueprint.nodes)) {
    throw new TypeError('repairSceneBlueprint requires a SceneBlueprint object with a nodes array');
  }
  const cfg = validateRepairOptions(opts);
  const repaired = deepCloneJson(blueprint);
  const adjustments = [];

  const W = Number.isFinite(repaired.width) && repaired.width > 0 ? repaired.width : LAYOUT.width;
  const H = Number.isFinite(repaired.height) && repaired.height > 0 ? repaired.height : LAYOUT.height;
  const fps = Number.isFinite(repaired.fps) && repaired.fps > 0 ? repaired.fps : LAYOUT.fps;

  const rawViolations = Array.isArray(auditReport?.violations) ? auditReport.violations : [];
  const activeViolations = rawViolations.filter(
    (v) => v && (
      v.severity === 'error'
      || v.rule === 'visual-momentum'
      || (v.rule === 'negative-space' && Number(v.details?.negativeSpaceRatio) < 0.60)
    ),
  );
  if (activeViolations.length === 0) {
    return { blueprint: repaired, adjustments };
  }

  const hasTimelineRuler = Boolean(
    repaired.brief?.beats?.length
    || rawViolations.some((v) => v?.details?.hasTimelineRuler)
    || auditReport?.geometryPerFrame?.some((g) => g?.hasTimelineRuler),
  );
  const safeMinX = -W * 0.5 + cfg.safeX;
  const safeMaxX = W * 0.5 - cfg.safeX;
  const safeMinY = -H * 0.5 + cfg.safeY;
  const safeMaxY = H * 0.5 - (hasTimelineRuler ? cfg.rulerHeight : cfg.safeY);
  const safeW = Math.max(100, safeMaxX - safeMinX);
  const safeH = Math.max(100, safeMaxY - safeMinY);

  const byId = buildNodeLookup(repaired.nodes);
  const geometryNodesById = new Map();
  for (const frameGeo of auditReport?.geometryPerFrame || []) {
    for (const n of frameGeo?.nodes || []) {
      if (n?.id && !geometryNodesById.has(n.id)) geometryNodesById.set(n.id, n);
    }
  }

  const byRule = {
    'accent-budget': activeViolations.filter((v) => v.rule === 'accent-budget'),
    contrast: activeViolations.filter((v) => v.rule === 'contrast'),
    clipping: activeViolations.filter((v) => v.rule === 'clipping'),
    'safe-margin': activeViolations.filter((v) => v.rule === 'safe-margin'),
    overlap: activeViolations.filter((v) => v.rule === 'overlap'),
    'negative-space': activeViolations.filter((v) => v.rule === 'negative-space'),
    'visual-momentum': activeViolations.filter((v) => v.rule === 'visual-momentum'),
  };

  // Precedence 1: accent-budget (keep <= 2 chromatic hues including TimelineRuler #EAB308)
  if (byRule['accent-budget'].length > 0) {
    const allowedSet = new Set();
    if (hasTimelineRuler) {
      allowedSet.add(PALETTE.accentAmber.toLowerCase());
    }
    for (const c of repaired.brief?.accentBudget || []) {
      if (allowedSet.size >= 2) break;
      if (typeof c === 'string' && isChromaticHex(c)) allowedSet.add(c.trim().toLowerCase());
    }
    for (const v of byRule['accent-budget']) {
      for (const id of v.nodeIds || []) {
        if (allowedSet.size >= 2) break;
        const n = byId.get(id);
        if (!n) continue;
        const c = n.props?.color ?? n.props?.stroke ?? n.props?.strokeColor ?? n.props?.accentColor ?? n.props?.highlightStroke;
        if (isChromaticHex(c)) allowedSet.add(c.trim().toLowerCase());
      }
    }

    let strippedCount = 0;
    for (const node of repaired.nodes) {
      if (!node || node.nodeType === 'Group') continue;
      const colors = [
        node.props?.color,
        node.props?.stroke,
        node.props?.strokeColor,
        node.props?.fill,
        node.props?.accentColor,
        node.props?.riverStroke,
        node.props?.highlightStroke,
        node.props?.archipelagoStroke,
        node.props?.cityColor,
        node.props?.routeColor,
        node.props?.secondaryRouteColor,
      ]
        .filter((c) => isChromaticHex(c))
        .map((c) => c.trim().toLowerCase());
      if (colors.some((c) => !allowedSet.has(c))) {
        setNodeColorMonochrome(node, allowedSet);
        strippedCount += 1;
      }
    }
    if (strippedCount === 0) {
      // Fallback: demote non-focal chromatic rules/connectors/rivers referenced by the violation to monochrome inkMuted
      for (const v of byRule['accent-budget']) {
        for (const id of v.nodeIds || []) {
          const node = byId.get(id);
          if (!node || node.nodeType === 'Group') continue;
          if (node.nodeType === 'GeoMap2D' && isChromaticHex(node.props?.riverStroke)) {
            node.props.riverStroke = PALETTE.inkMuted;
            strippedCount += 1;
            continue;
          }
          if (node.nodeType === 'GeoMap2D' && isChromaticHex(node.props?.archipelagoStroke)) {
            node.props.archipelagoStroke = PALETTE.inkDim;
            strippedCount += 1;
            continue;
          }
          const isSecondary = id.endsWith('_rule') || (node.nodeType === 'VectorPath' && !id.endsWith('_highlight'));
          if (isSecondary && (isChromaticHex(node.props?.stroke) || isChromaticHex(node.props?.strokeColor) || isChromaticHex(node.props?.color))) {
            setNodeColorMonochrome(node);
            strippedCount += 1;
          }
        }
      }
    }
    if (strippedCount > 0) {
      adjustments.push(`accent-budget: reassigned ${strippedCount} excess chromatic node(s) to monochrome`);
    }
  }

  // Precedence 2: contrast (restore foreground ink & darken bright container fill)
  if (byRule.contrast.length > 0) {
    const seen = new Set();
    for (const v of byRule.contrast) {
      for (const id of v.nodeIds || []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const node = byId.get(id);
        if (!node || node.nodeType === 'Group') continue;
        if (!node.props || typeof node.props !== 'object') node.props = {};
        let changed = false;
        if (node.nodeType === 'VectorPath') {
          if (node.props.stroke !== PALETTE.ink) {
            node.props.stroke = PALETTE.ink;
            changed = true;
          }
        } else if (node.props.color !== PALETTE.inkPure) {
          node.props.color = PALETTE.inkPure;
          changed = true;
        }
        if (node.props.fill && node.props.fill !== 'transparent') {
          if (node.props.fill !== PALETTE.bgElevated) {
            node.props.fill = PALETTE.bgElevated;
            changed = true;
          }
        }
        if (node.containerId) {
          const container = byId.get(node.containerId);
          if (container?.props && (container.props.fill || (container.props.fillOpacity ?? 0) > 0)) {
            container.props.fill = null;
            container.props.fillOpacity = 0;
            changed = true;
          }
        }
        if ((node.opacity ?? 1) < 1) {
          node.opacity = 1;
          changed = true;
        }
        if (node.fremion && typeof node.fremion === 'object') {
          if (node.fremion.targetOpacity !== 1) {
            node.fremion.targetOpacity = 1;
            changed = true;
          }
          if ((node.fremion.enterAt ?? 0) <= 0 && (node.fremion.initialOpacity ?? 1) < 1) {
            node.fremion.initialOpacity = 1;
            changed = true;
          }
        }
        if (!changed) {
          // Thicken stroke / bump glyph size slightly when ink is already pure white to clear thin-glyph anti-aliasing loss
          if (typeof node.props.fontSize === 'number' && Number.isFinite(node.props.fontSize) && node.props.fontSize < 56) {
            node.props.fontSize = Math.min(56, Math.round(node.props.fontSize + 4));
          } else if (typeof node.props.strokeWidth === 'number' && Number.isFinite(node.props.strokeWidth) && node.props.strokeWidth < 4) {
            node.props.strokeWidth = roundNum(node.props.strokeWidth + 0.5, 2);
          }
        }
        adjustments.push(`contrast: restored WCAG contrast on "${node.id}"`);
      }
    }
  }

  // Precedence 3: clipping & safe-margin (scale/clamp inside safe box, fallback to camera.focusOn)
  const boundsViolations = [...byRule.clipping, ...byRule['safe-margin']];
  let needsCameraFocus = false;
  if (boundsViolations.length > 0) {
    const processedBounds = new Set();
    for (const v of boundsViolations) {
      const targetIds = Array.isArray(v.nodeIds) ? v.nodeIds : [];
      for (const id of targetIds) {
        if (processedBounds.has(id)) continue;
        processedBounds.add(id);
        const node = byId.get(id);
        if (!node || node.nodeType === 'Group') continue;

        const reportedBox = v.details?.bounds ?? v.details?.screenBounds ?? null;
        const box = resolveNodeBoxCenterOrigin(node, reportedBox, geometryNodesById, W, H);
        let effW = box.width;
        let effH = box.height;

        if (effW > safeW || effH > safeH) {
          const ratio = Math.min(safeW / Math.max(1, effW), safeH / Math.max(1, effH)) * 0.92;
          const prevFs = node.props?.fontSize;
          const atMinFs = node.nodeType === 'TextNode' && typeof prevFs === 'number' && prevFs <= cfg.minFontSize;
          const shrunk = atMinFs ? false : scaleNodeSize(node, Math.max(0.5, ratio), cfg.minFontSize);
          effW = Math.round(effW * (shrunk ? Math.max(0.5, ratio) : 1));
          effH = Math.round(effH * (shrunk ? Math.max(0.5, ratio) : 1));
          if (!shrunk || atMinFs || effW > safeW || effH > safeH) {
            needsCameraFocus = true;
          }
        }

        const halfW = effW * 0.5;
        const halfH = effH * 0.5;
        let cx = Number.isFinite(node.x) ? node.x : box.cx;
        let cy = Number.isFinite(node.y) ? node.y : box.cy;

        // Apply delta if measured screen bounds differ from stored node center
        const left = box.cx - halfW;
        const right = box.cx + halfW;
        const top = box.cy - halfH;
        const bottom = box.cy + halfH;

        if (effW <= safeW) {
          if (left < safeMinX) cx += (safeMinX - left) + 4;
          else if (right > safeMaxX) cx -= (right - safeMaxX) + 4;
          const minCx = safeMinX + halfW;
          const maxCx = safeMaxX - halfW;
          if (minCx <= maxCx) {
            cx = Math.max(minCx, Math.min(maxCx, cx));
          }
        } else {
          cx = (safeMinX + safeMaxX) * 0.5;
          needsCameraFocus = true;
        }

        if (effH <= safeH) {
          if (top < safeMinY) cy += (safeMinY - top) + 4;
          else if (bottom > safeMaxY) cy -= (bottom - safeMaxY) + 4;
          const minCy = safeMinY + halfH;
          const maxCy = safeMaxY - halfH;
          if (minCy <= maxCy) {
            cy = Math.max(minCy, Math.min(maxCy, cy));
          }
        } else {
          cy = (safeMinY + safeMaxY) * 0.5;
          needsCameraFocus = true;
        }

        node.x = roundNum(cx, 2);
        node.y = roundNum(cy, 2);
        adjustments.push(`bounds: clamped "${node.id}" into safe area (${node.x}, ${node.y})`);
      }
    }

    if (needsCameraFocus || processedBounds.size >= 2) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of repaired.nodes) {
        if (!node || node.nodeType === 'Group' || node.nodeType === 'TimelineRuler') continue;
        if ((node.opacity ?? 1) <= 0.15) continue;
        const box = resolveNodeBoxCenterOrigin(node, null, geometryNodesById, W, H);
        const cx = Number.isFinite(node.x) ? node.x : box.cx;
        const cy = Number.isFinite(node.y) ? node.y : box.cy;
        minX = Math.min(minX, cx - box.width * 0.5);
        minY = Math.min(minY, cy - box.height * 0.5);
        maxX = Math.max(maxX, cx + box.width * 0.5);
        maxY = Math.max(maxY, cy + box.height * 0.5);
      }
      for (const v of boundsViolations) {
        const rb = v.details?.bounds ?? v.details?.screenBounds;
        if (rb && Number.isFinite(rb.x) && Number.isFinite(rb.y)) {
          const cb = screenBoxToCenterOrigin(rb, W, H);
          const matchingNode = (v.nodeIds || []).map((nid) => byId.get(nid)).find(Boolean);
          const ncx = matchingNode && Number.isFinite(matchingNode.x) ? matchingNode.x : cb.cx;
          const ncy = matchingNode && Number.isFinite(matchingNode.y) ? matchingNode.y : cb.cy;
          minX = Math.min(minX, ncx - cb.width * 0.5);
          minY = Math.min(minY, ncy - cb.height * 0.5);
          maxX = Math.max(maxX, ncx + cb.width * 0.5);
          maxY = Math.max(maxY, ncy + cb.height * 0.5);
        }
      }
      if (needsCameraFocus && Number.isFinite(minX) && Number.isFinite(maxX)) {
        repaired.camera = {
          ...(repaired.camera || {}),
          focusBounds: {
            x: roundNum(minX, 2),
            y: roundNum(minY, 2),
            width: roundNum(Math.max(100, maxX - minX), 2),
            height: roundNum(Math.max(60, maxY - minY), 2),
          },
          padding: Math.max(cfg.safeX, cfg.safeY, cfg.rulerHeight),
          minZoom: cfg.minCameraZoom,
          maxZoom: cfg.maxCameraZoom,
        };
        adjustments.push('camera: populated focusBounds for Camera.focusOn(...) framing');
      }
    }
  }

  // Precedence 4: overlap (allowOverlap on decorative overlays, else deterministic separation)
  if (byRule.overlap.length > 0) {
    const handledPairs = new Set();
    for (const v of byRule.overlap) {
      const ids = Array.isArray(v.nodeIds) ? v.nodeIds : [];
      if (ids.length < 2) continue;
      const nodeA = byId.get(ids[0]);
      const nodeB = byId.get(ids[1]);
      if (!nodeA || !nodeB) continue;

      if (nodeA.nodeType === 'HighlightBox' || nodeA.nodeType === 'CrossOut' || nodeA.meta?.isBackdrop) {
        nodeA.meta = { ...(nodeA.meta || {}), allowOverlap: true };
        adjustments.push(`overlap: marked overlay "${nodeA.id}" allowOverlap=true`);
        continue;
      }
      if (nodeB.nodeType === 'HighlightBox' || nodeB.nodeType === 'CrossOut' || nodeB.meta?.isBackdrop) {
        nodeB.meta = { ...(nodeB.meta || {}), allowOverlap: true };
        adjustments.push(`overlap: marked overlay "${nodeB.id}" allowOverlap=true`);
        continue;
      }

      const pairKey = [nodeA.id, nodeB.id].sort().join('::');
      if (handledPairs.has(pairKey)) continue;
      handledPairs.add(pairKey);

      const boxARaw = resolveNodeBoxCenterOrigin(nodeA, v.details?.boxA, geometryNodesById, W, H);
      const boxBRaw = resolveNodeBoxCenterOrigin(nodeB, v.details?.boxB, geometryNodesById, W, H);

      const ordered = [
        { node: nodeA, box: boxARaw },
        { node: nodeB, box: boxBRaw },
      ].sort((p, q) => {
        if (p.node.y !== q.node.y) return p.node.y - q.node.y;
        if (p.node.x !== q.node.x) return p.node.x - q.node.x;
        return String(p.node.id).localeCompare(String(q.node.id));
      });

      const top = ordered[0];
      const bot = ordered[1];
      const topBottom = top.node.y + top.box.height * 0.5;
      const botTop = bot.node.y - bot.box.height * 0.5;
      const overlapH = Math.max(0, topBottom - botTop);
      const reqShift = Math.max(cfg.minNodeGap, overlapH + cfg.minNodeGap) * 0.5;

      const minTopY = safeMinY + top.box.height * 0.5;
      const maxBotY = safeMaxY - bot.box.height * 0.5;

      let nextTopY = top.node.y - reqShift;
      let nextBotY = bot.node.y + reqShift;
      if (nextTopY < minTopY) {
        nextBotY += (minTopY - nextTopY);
        nextTopY = minTopY;
      }
      if (nextBotY > maxBotY) {
        nextTopY = Math.max(minTopY, nextTopY - (nextBotY - maxBotY));
        nextBotY = maxBotY;
      }

      top.node.y = roundNum(nextTopY, 2);
      bot.node.y = roundNum(nextBotY, 2);

      // Check if vertical clamping still left vertical overlap -> fall back to horizontal shift + scale
      const remainingOverlapH = (top.node.y + top.box.height * 0.5) - (bot.node.y - bot.box.height * 0.5);
      if (remainingOverlapH > -2) {
        const leftRight = top.node.x <= bot.node.x ? [top, bot] : [bot, top];
        const reqX = Math.max(cfg.minNodeGap, (leftRight[0].box.width + leftRight[1].box.width) * 0.5 + cfg.minNodeGap - Math.abs(leftRight[1].node.x - leftRight[0].node.x)) * 0.5;
        if (reqX > 0) {
          leftRight[0].node.x = roundNum(Math.max(safeMinX + leftRight[0].box.width * 0.5, leftRight[0].node.x - reqX), 2);
          leftRight[1].node.x = roundNum(Math.min(safeMaxX - leftRight[1].box.width * 0.5, leftRight[1].node.x + reqX), 2);
        }
        scaleNodeSize(top.node, 0.86, cfg.minFontSize);
        scaleNodeSize(bot.node, 0.86, cfg.minFontSize);
      }

      adjustments.push(`overlap: separated "${top.node.id}" and "${bot.node.id}" cleanly`);
    }
  }

  // Precedence 5: negative-space (dim non-focal / off-beat nodes <= 0.15, else scale/zoom out)
  if (byRule['negative-space'].length > 0) {
    let dimmedCount = 0;
    let scaledCount = 0;

    for (const v of byRule['negative-space']) {
      const activeBeat = resolveFocalBeatAtFrame(repaired, v.frame ?? 0, fps);
      const activeBeatId = activeBeat?.id ?? 'beat_01';

      // Candidate off-beat nodes visible at this violation frame
      for (const node of repaired.nodes) {
        if (!node || node.nodeType === 'Group' || node.nodeType === 'TimelineRuler') continue;
        const nodeBeatId = node.fremion?.beatId ?? null;
        const isPrimaryTitle = node.id === 'director_title' || node.excalidrawId === 'txt_director_title';
        const isOffBeat = Boolean(nodeBeatId && nodeBeatId !== activeBeatId && !isPrimaryTitle);
        if (isOffBeat) {
          if (dimBlueprintNode(node, cfg.dimOpacity)) {
            dimmedCount += 1;
          }
        }
      }
    }

    if (dimmedCount > 0) {
      adjustments.push(`negative-space: dimmed ${dimmedCount} off-beat node(s) to opacity ${cfg.dimOpacity}`);
    } else {
      // No off-beat nodes to dim: shrink active non-focal/oversized nodes and zoom camera out cleanly
      for (const node of repaired.nodes) {
        if (!node || node.nodeType === 'Group' || node.nodeType === 'TimelineRuler') continue;
        if ((node.opacity ?? 1) <= 0.15) continue;
        if (scaleNodeSize(node, 0.88, cfg.minFontSize)) {
          scaledCount += 1;
        }
      }
      const nextZoom = roundNum(Math.max(cfg.minCameraZoom, (repaired.camera?.zoom ?? 1) * 0.88), 4);
      repaired.camera = {
        ...(repaired.camera || {}),
        zoom: nextZoom,
      };
      adjustments.push(`negative-space: scaled ${scaledCount} node(s) and zoomed camera to ${nextZoom}`);
    }
  }

  // Precedence 6: visual-momentum (inject subtle Camera dwell breathing or micro-push)
  if (byRule['visual-momentum'].length > 0) {
    const prevAmp = Number(repaired.camera?.driftAmp);
    const prevSpeed = Number(repaired.camera?.driftSpeed);
    const targetAmp = Number.isFinite(prevAmp) && prevAmp >= 5 ? prevAmp : 5;
    const targetSpeed = Number.isFinite(prevSpeed) && prevSpeed > 0 ? prevSpeed : 0.42;
    let cameraUpdated = false;

    if (repaired.camera?.driftAmp !== targetAmp || repaired.camera?.driftSpeed !== targetSpeed) {
      repaired.camera = {
        ...(repaired.camera || {}),
        driftAmp: targetAmp,
        driftSpeed: targetSpeed,
      };
      cameraUpdated = true;
      adjustments.push(`visual-momentum: enabled Camera dwell breathing (driftAmp=${targetAmp}, driftSpeed=${targetSpeed})`);
    } else {
      const prevPush = Number(repaired.camera?.dwellZoomDelta);
      if (!Number.isFinite(prevPush) || prevPush < 0.03) {
        repaired.camera = {
          ...(repaired.camera || {}),
          dwellZoomDelta: 0.03,
        };
        cameraUpdated = true;
        adjustments.push('visual-momentum: added subtle 1.0 -> 1.03 camera micro-push (dwellZoomDelta=0.03)');
      }
    }

    if (repaired.spatialWorld && Array.isArray(repaired.spatialWorld.waypoints)) {
      let wpUpdated = 0;
      for (const wp of repaired.spatialWorld.waypoints) {
        if (!wp || typeof wp !== 'object') continue;
        const wpAmp = Number(wp.driftAmp);
        const wpSpeed = Number(wp.driftSpeed);
        const needDrift = !Number.isFinite(wpAmp) || wpAmp < targetAmp || !Number.isFinite(wpSpeed) || wpSpeed <= 0;
        if (needDrift) {
          wp.driftAmp = targetAmp;
          wp.driftSpeed = targetSpeed;
          wpUpdated++;
        }
        if (repaired.camera?.dwellZoomDelta && (!Number.isFinite(wp.dwellZoomDelta) || wp.dwellZoomDelta < repaired.camera.dwellZoomDelta)) {
          wp.dwellZoomDelta = repaired.camera.dwellZoomDelta;
          wpUpdated++;
        }
      }
      if (wpUpdated > 0 && !cameraUpdated) {
        adjustments.push(`visual-momentum: updated ${wpUpdated} SpatialWorld waypoint(s) with drift/micro-push`);
      }
    }
  }

  return { blueprint: repaired, adjustments };
}

/**
 * Deterministically repair a SceneBlueprint from a VisualAuditor report without mutating input.
 */
export function repairSceneBlueprint(blueprint, auditReport, opts = {}) {
  return _repairSceneBlueprintWithTrace(blueprint, auditReport, opts).blueprint;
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

async function evaluateDirectorAudit(currentBlueprint, sceneSource, storyboard, brief, iteration, opts) {
  if (typeof opts.auditFn === 'function') {
    return opts.auditFn({ blueprint: currentBlueprint, sceneSource, storyboard, brief, iteration, opts });
  }
  const useGeometryOnly = opts.auditMode === 'geometry' || !isNodeRuntime();
  if (useGeometryOnly) {
    const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(sceneSource)}`;
    const mod = await import(moduleUrl);
    const sceneDef = normalizeSceneModule(mod);
    const comp = typeof sceneDef?.calculateMetadata === 'function'
      ? await Composition.fromScene(sceneDef)
      : new Composition(sceneDef);
    const ctx = await comp.setup(opts.inputProps ?? {});
    const frames = selectAuditFrames(comp.durationInFrames, opts.frames, opts.sampleCount ?? 5);
    return auditSceneGeometry(ctx.stage, ctx.timeline, frames, {
      evaluateFrame: (f) => comp.evaluate(f, ctx),
      safeX: opts.safeX,
      safeY: opts.safeY,
      rulerHeight: opts.rulerHeight,
    });
  }
  const sceneObj = {
    id: currentBlueprint.id,
    width: currentBlueprint.width,
    height: currentBlueprint.height,
    fps: currentBlueprint.fps,
    durationInFrames: currentBlueprint.durationInFrames,
    moduleSource: sceneSource,
  };
  return runVisualAudit(sceneObj, {
    ...opts,
    sceneSource,
  });
}

function buildRecommendedActions(violations = []) {
  const actions = [];
  const rules = new Set((violations || []).map((v) => v?.rule).filter(Boolean));
  if (rules.has('overlap')) actions.push('Increase spacing between overlapping beat elements or split across sequential beats.');
  if (rules.has('clipping') || rules.has('safe-margin')) actions.push('Shorten copy length or expand frame padding around oversized elements.');
  if (rules.has('contrast')) actions.push('Use PALETTE.inkPure (#FFFFFF) or PALETTE.ink (#F5F5F7) foreground on #060608 obsidian void.');
  if (rules.has('negative-space')) actions.push('Reduce simultaneous on-screen element footprint below 40% to preserve >= 60% negative space.');
  if (rules.has('accent-budget')) actions.push('Consolidate chromatic hues to at most 2 accents across the entire shot.');
  if (rules.has('visual-momentum')) actions.push('Inject subtle Camera dwell drift (driftAmp=5, driftSpeed=0.42) or micro-push across holds > 4.0s.');
  if (actions.length === 0) actions.push('Inspect scene blueprint geometry and audit report manually.');
  return actions;
}

/**
 * Execute the full Mode 1 Autonomous AI Director Pipeline with closed-loop self-repair:
 *   validateDirectorBrief -> briefToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule
 *   -> VisualAuditor <-> repairSceneBlueprint (up to maxIterations)
 */
export async function runDirectorPipeline(briefOrJson, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const repairCfg = validateRepairOptions(opts);
  const brief = validateDirectorBrief(briefOrJson);
  const storyboard = briefToExcalidraw(brief, opts);
  let currentBlueprint = excalidrawToSceneSpec(storyboard, opts);
  let sceneSource = generateSceneModule(currentBlueprint, opts);

  if (opts.audit === false) {
    return {
      brief,
      storyboard,
      blueprint: currentBlueprint,
      sceneSource,
      auditReport: null,
      passed: true,
      escalated: false,
      iterations: 0,
      repairHistory: [],
      escalationReport: null,
    };
  }

  if (!repairCfg.selfRepair) {
    const auditReport = await evaluateDirectorAudit(currentBlueprint, sceneSource, storyboard, brief, 0, opts);
    return {
      brief,
      storyboard,
      blueprint: currentBlueprint,
      sceneSource,
      auditReport,
      passed: Boolean(auditReport?.passed),
      escalated: false,
      iterations: 1,
      repairHistory: [],
      escalationReport: null,
    };
  }

  const repairHistory = [];
  let auditReport = null;

  for (let iteration = 0; iteration < repairCfg.maxIterations; iteration++) {
    sceneSource = generateSceneModule(currentBlueprint, opts);
    const prevFingerprint = computeBlueprintFingerprint(currentBlueprint);
    auditReport = await evaluateDirectorAudit(currentBlueprint, sceneSource, storyboard, brief, iteration, opts);

    if (repairHistory.length > 0) {
      repairHistory[repairHistory.length - 1].passedAfter = Boolean(auditReport?.passed);
    }

    if (auditReport?.passed) {
      return {
        brief,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: true,
        escalated: false,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: null,
      };
    }

    if (iteration === repairCfg.maxIterations - 1) {
      const remainingViolations = auditReport?.violations ?? [];
      return {
        brief,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: false,
        escalated: true,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: {
          reason: 'max-iterations-exceeded',
          iterationsRun: iteration + 1,
          maxIterations: repairCfg.maxIterations,
          remainingViolations,
          recommendedActions: buildRecommendedActions(remainingViolations),
        },
      };
    }

    const { blueprint: nextBlueprint, adjustments } = _repairSceneBlueprintWithTrace(
      currentBlueprint,
      auditReport,
      repairCfg,
    );
    const nextFingerprint = computeBlueprintFingerprint(nextBlueprint);

    const historyEntry = {
      iteration,
      violationsBefore: auditReport?.violations ?? [],
      adjustments,
      passedAfter: false,
      fingerprint: nextFingerprint,
    };
    repairHistory.push(historyEntry);
    if (opts.onRepairIteration) {
      opts.onRepairIteration(historyEntry);
    }

    if (nextFingerprint === prevFingerprint) {
      const remainingViolations = auditReport?.violations ?? [];
      return {
        brief,
        storyboard,
        blueprint: currentBlueprint,
        sceneSource,
        auditReport,
        passed: false,
        escalated: true,
        iterations: iteration + 1,
        repairHistory,
        escalationReport: {
          reason: 'no-op-repair-stalled',
          iterationsRun: iteration + 1,
          maxIterations: repairCfg.maxIterations,
          remainingViolations,
          recommendedActions: buildRecommendedActions(remainingViolations),
        },
      };
    }

    currentBlueprint = nextBlueprint;
  }

  const remainingViolations = auditReport?.violations ?? [];
  return {
    brief,
    storyboard,
    blueprint: currentBlueprint,
    sceneSource,
    auditReport,
    passed: false,
    escalated: true,
    iterations: repairCfg.maxIterations,
    repairHistory,
    escalationReport: {
      reason: 'max-iterations-exceeded',
      iterationsRun: repairCfg.maxIterations,
      maxIterations: repairCfg.maxIterations,
      remainingViolations,
      recommendedActions: buildRecommendedActions(remainingViolations),
    },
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

  toSpatialWorld(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return briefToSpatialWorld(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  toDirectorV2Scene(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return directorV2SceneModule(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  toDirectorV3Scene(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return directorV2SceneModule(briefOrJson, {
      ...this.defaultOptions,
      ...safeOpts,
      enableDomainSynthesis: true,
      autoSlack: safeOpts.autoSlack !== undefined ? safeOpts.autoSlack : true,
    });
  }

  toDirectorV4Scene(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return directorV4SceneModule(briefOrJson, {
      ...this.defaultOptions,
      ...safeOpts,
    });
  }

  scorePacing(briefOrWorldOrTimeline, options = {}) {
    return scoreRetentionPacing(briefOrWorldOrTimeline, options);
  }

  async runV2(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return runDirectorV2Pipeline(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }

  async runV4(briefOrJson, options = {}) {
    const safeOpts = options && typeof options === 'object' ? options : {};
    return runDirectorV4Pipeline(briefOrJson, { ...this.defaultOptions, ...safeOpts });
  }
}

/**
 * Score retention pacing, hook latency, static holds, beat cadence CV, and climax arc.
 * Works on a DirectorBrief, SpatialWorld result, or Timeline instance.
 */
export function scoreRetentionPacing(briefOrWorldOrTimeline, opts = {}) {
  const safeOpts = isPlainObject(opts) ? opts : {};
  let source = briefOrWorldOrTimeline;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch (err) {
      throw new TypeError(`scoreRetentionPacing invalid JSON string: ${err.message}`);
    }
  }
  if (!source || typeof source !== 'object') {
    throw new TypeError('scoreRetentionPacing requires a DirectorBrief, SpatialWorld synthesis, or Timeline');
  }

  const isSpatialWrapper = Boolean(source.brief && (Array.isArray(source.waypoints) || source.journey || source.world));
  const briefObj = isSpatialWrapper ? source.brief : source;
  const rawBriefBeats = briefObj.beats;
  const rawSourceBeats = source.beats;
  const beatsRaw = Array.isArray(rawBriefBeats)
    ? rawBriefBeats
    : (rawBriefBeats instanceof Map
        ? [...rawBriefBeats.values()]
        : (Array.isArray(rawSourceBeats)
            ? rawSourceBeats
            : (rawSourceBeats instanceof Map ? [...rawSourceBeats.values()] : [])));

  const waypoints = Array.isArray(source.waypoints)
    ? source.waypoints
    : (Array.isArray(source.journey?.waypoints)
        ? source.journey.waypoints
        : (Array.isArray(briefObj.waypoints) ? briefObj.waypoints : null));

  const timelineSfx = Array.isArray(source.sfxEvents)
    ? source.sfxEvents
    : (typeof source.toAudioEventGraph === 'function' ? source.toAudioEventGraph().sfxEvents : null);

  const ambientScores = Array.isArray(source.ambientScores)
    ? source.ambientScores
    : (source.ambientScoreRecipe ? [source.ambientScoreRecipe] : (Array.isArray(safeOpts.ambientScores) ? safeOpts.ambientScores : []));

  const beats = beatsRaw
    .filter((b) => b && typeof b === 'object')
    .map((b, idx) => {
      const start = Number.isFinite(Number(b.start)) ? Math.max(0, Number(b.start)) : 0;
      const end = Number.isFinite(Number(b.end)) ? Math.max(start, Number(b.end)) : start;
      return {
        id: nfc(b.id ?? `beat_${idx + 1}`),
        start,
        end,
        sfx: Array.isArray(b.sfx) ? b.sfx : [],
        allowStaticHold: Boolean(b.allowStaticHold),
      };
    })
    .sort((a, b) => a.start - b.start);

  if (beats.length === 0 && !Array.isArray(timelineSfx) && !waypoints) {
    throw new TypeError('scoreRetentionPacing input must contain beats, waypoints, or sfxEvents');
  }

  const sfxTimes = [];
  if (Array.isArray(timelineSfx)) {
    for (const ev of timelineSfx) {
      if (ev && Number.isFinite(Number(ev.time))) {
        sfxTimes.push(Math.max(0, Number(ev.time)));
      }
    }
  } else {
    for (const b of beats) {
      for (const cue of b.sfx) {
        if (!cue) continue;
        const cueTime = (typeof cue === 'object' && Number.isFinite(Number(cue.time))) ? Number(cue.time) : b.start;
        sfxTimes.push(Math.max(0, cueTime));
      }
    }
  }
  sfxTimes.sort((a, b) => a - b);

  const maxBeatEnd = beats.length > 0 ? Math.max(...beats.map((b) => b.end)) : 0;
  const maxWpEnd = waypoints && waypoints.length > 0
    ? Math.max(...waypoints.map((w) => Number(w.at ?? 0) + Number(w.flightDuration ?? 0) + Number(w.dwellDuration ?? 0)))
    : 0;
  const maxSfxEnd = sfxTimes.length > 0 ? sfxTimes[sfxTimes.length - 1] : 0;
  const rawTlDuration = typeof source.getDuration === 'function' ? Number(source.getDuration()) : 0;
  const durationSec = Math.max(
    0.5,
    Number(source.durationSec ?? briefObj.durationSec ?? 0),
    rawTlDuration,
    maxBeatEnd,
    maxWpEnd,
    maxSfxEnd,
  );

  const hookLatencySec = beats.length > 0
    ? beats[0].start
    : (sfxTimes.length > 0 ? sfxTimes[0] : durationSec);

  const durations = beats.map((b) => Math.max(0, b.end - b.start));
  const meanBeatSec = durations.length > 0
    ? durations.reduce((sum, d) => sum + d, 0) / durations.length
    : durationSec;
  let beatDurationCv = 0;
  if (durations.length >= 2 && meanBeatSec > 1e-6) {
    const variance = durations.reduce((sum, d) => sum + (d - meanBeatSec) ** 2, 0) / durations.length;
    beatDurationCv = Math.sqrt(variance) / meanBeatSec;
  }

  // Static-hold calculation across beat durations (unless allowStaticHold) and activity gaps
  let maxStaticHoldSec = 0;
  const activityPoints = [0, durationSec];
  for (const b of beats) {
    if (!b.allowStaticHold) {
      const bDur = b.end - b.start;
      if (bDur > maxStaticHoldSec) maxStaticHoldSec = bDur;
    }
    activityPoints.push(b.start);
  }
  if (waypoints) {
    for (const wp of waypoints) {
      if (Number.isFinite(Number(wp?.at))) activityPoints.push(clamp(Number(wp.at), 0, durationSec));
    }
  }
  for (const st of sfxTimes) {
    activityPoints.push(clamp(st, 0, durationSec));
  }
  activityPoints.sort((a, b) => a - b);
  for (let i = 1; i < activityPoints.length; i++) {
    const span = activityPoints[i] - activityPoints[i - 1];
    const mid = (activityPoints[i] + activityPoints[i - 1]) * 0.5;
    const heldBeat = beats.find((b) => b.allowStaticHold && mid >= b.start && mid <= b.end);
    if (!heldBeat && span > maxStaticHoldSec) {
      maxStaticHoldSec = span;
    }
  }

  const sfxPerMin = (sfxTimes.length / durationSec) * 60;
  const transitionCount = waypoints
    ? waypoints.filter((w) => Number(w?.flightDuration ?? 0) > 0).length
    : Math.max(0, beats.length - 1);

  const sampleStep = Math.max(0.1, Number(safeOpts.sampleStepSec ?? 0.5));
  const curve = [];
  for (let t = 0; t <= durationSec + 1e-6; t += sampleStep) {
    const clampedT = Math.min(durationSec, t);
    const activeBeat = beats.find((b) => clampedT >= b.start && clampedT <= b.end) ?? null;
    const beatRate = activeBeat ? clamp(2.4 / Math.max(0.8, activeBeat.end - activeBeat.start), 0.12, 0.55) : 0.08;
    let sfxEnergy = 0;
    for (const st of sfxTimes) {
      const dt = Math.abs(clampedT - st);
      if (dt < 3.0) sfxEnergy += Math.exp(-dt / 1.1) * 0.32;
    }
    let camEnergy = 0;
    if (waypoints) {
      for (const wp of waypoints) {
        const at = Number(wp?.at ?? 0);
        const fDur = Math.max(0.1, Number(wp?.flightDuration ?? 0));
        if (clampedT >= at - 0.15 && clampedT <= at + fDur + 0.25) {
          camEnergy = Math.max(camEnergy, 0.28);
        }
      }
    }
    let ambientEnergy = 0;
    const evalTensionCurve = (tc, tSec, totalDur) => {
      if (!tc) return null;
      if (typeof tc === 'function') {
        const v = Number(tc(tSec, totalDur));
        return Number.isFinite(v) ? clamp(v, 0, 1) : null;
      }
      const rawArr = Array.isArray(tc)
        ? tc
        : (Array.isArray(tc.keyframes) ? tc.keyframes : (Array.isArray(tc.points) ? tc.points : null));
      if (!rawArr || rawArr.length === 0) return null;
      if (typeof rawArr[0] === 'number') {
        const nums = rawArr.map((n) => clamp(Number(n) || 0, 0, 1));
        if (nums.length === 1) return nums[0];
        const pos = clamp(tSec / Math.max(1e-6, totalDur), 0, 1) * (nums.length - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(nums.length - 1, lo + 1);
        const frac = pos - lo;
        return clamp(nums[lo] + (nums[hi] - nums[lo]) * frac, 0, 1);
      }
      const pts = rawArr
        .filter((pt) => pt && typeof pt === 'object')
        .map((pt) => ({
          time: Number.isFinite(Number(pt.time ?? pt.t)) ? Math.max(0, Number(pt.time ?? pt.t)) : 0,
          tension: Number.isFinite(Number(pt.tension ?? pt.value ?? pt.v))
            ? clamp(Number(pt.tension ?? pt.value ?? pt.v), 0, 1)
            : 0,
        }))
        .sort((a, b) => a.time - b.time);
      if (pts.length === 0) return null;
      if (tSec <= pts[0].time) return pts[0].tension;
      if (tSec >= pts[pts.length - 1].time) return pts[pts.length - 1].tension;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (tSec >= a.time && tSec <= b.time) {
          const span = b.time - a.time;
          if (span <= 1e-9) return b.tension;
          const u = (tSec - a.time) / span;
          return clamp(a.tension + (b.tension - a.tension) * u, 0, 1);
        }
      }
      return null;
    };
    for (const amb of ambientScores) {
      if (!amb || typeof amb !== 'object') continue;
      let swellEnergy = 0;
      const swells = Array.isArray(amb.swells) ? amb.swells : (Array.isArray(amb.recipe?.swells) ? amb.recipe.swells : []);
      for (const sw of swells) {
        const swT = Number(sw?.time ?? 0);
        const swD = Math.max(0.25, Number(sw?.duration ?? 1.5));
        if (clampedT >= swT - swD && clampedT <= swT + 0.3) {
          swellEnergy = Math.max(swellEnergy, 0.2 * clamp(Number(sw?.intensity ?? 0.7), 0, 1));
        }
      }
      const tVal = evalTensionCurve(amb.tensionCurve ?? amb.recipe?.tensionCurve, clampedT, durationSec);
      const tensionEnergy = tVal !== null ? 0.2 * tVal : 0;
      ambientEnergy = Math.max(ambientEnergy, Math.min(0.35, swellEnergy + tensionEnergy));
    }
    const energy = clamp(beatRate + Math.min(0.45, sfxEnergy) + camEnergy + ambientEnergy, 0, 1);
    curve.push({
      time: Math.round(clampedT * 1000) / 1000,
      energy: Math.round(energy * 10000) / 10000,
    });
  }

  let rawScore = 100;
  const warnings = [];
  const hasHookText = typeof briefObj.hookParadox === 'string' && briefObj.hookParadox.trim().length > 0;
  if ('hookParadox' in briefObj && !hasHookText) {
    rawScore -= 12;
    warnings.push('Missing hookParadox in opening 0-10s window');
  }
  if (hookLatencySec > 10.0 + 1e-6) {
    rawScore -= 20;
    warnings.push(`First beat starts at ${hookLatencySec.toFixed(2)}s (> 10.0s hook window)`);
  } else if (hookLatencySec > 2.0 + 1e-6) {
    rawScore -= 8;
    warnings.push(`First beat latency ${hookLatencySec.toFixed(2)}s exceeds 2.0s quick hook target`);
  }

  if (maxStaticHoldSec > 8.0 + 1e-6) {
    rawScore -= 25;
    warnings.push(`Static hold ${maxStaticHoldSec.toFixed(2)}s exceeds 8.0s hard cap`);
  } else if (maxStaticHoldSec > 4.0 + 1e-6) {
    rawScore -= 8;
    warnings.push(`Static hold ${maxStaticHoldSec.toFixed(2)}s exceeds 4.0s guideline`);
  }

  if (beats.length >= 3 && beatDurationCv < 0.08) {
    rawScore -= 8;
    warnings.push(`Monotonous beat cadence (CV ${beatDurationCv.toFixed(3)} < 0.08)`);
  }

  if (sfxTimes.length === 0) {
    rawScore -= 15;
    warnings.push('Zero motion-coupled SFX cues');
  } else if (sfxPerMin < 6) {
    rawScore -= 6;
    warnings.push(`Low SFX cadence (${sfxPerMin.toFixed(1)} cues/min < 6)`);
  }

  if (curve.length >= 6 && beats.length >= 3) {
    let peak = curve[0];
    for (const pt of curve) {
      if (pt.energy > peak.energy) peak = pt;
    }
    const climaxBand = curve.filter((pt) => pt.time >= durationSec * 0.5 && pt.time <= durationSec * 0.9);
    const earlyBand = curve.filter((pt) => pt.time >= durationSec * 0.1 && pt.time < durationSec * 0.45);
    const meanOf = (arr) => (arr.length > 0 ? arr.reduce((s, p) => s + p.energy, 0) / arr.length : 0);
    if (peak.time < durationSec * 0.3 && meanOf(climaxBand) < meanOf(earlyBand) * 0.72) {
      rawScore -= 6;
      warnings.push('Peak energy drops too early without second-half climax escalation');
    }
  }

  const score = Math.round(clamp(rawScore, 0, 100));
  const grade = score >= 88 ? 'A' : (score >= 75 ? 'B' : (score >= 60 ? 'C' : 'D'));

  return {
    score,
    grade,
    metrics: {
      durationSec: Math.round(durationSec * 10000) / 10000,
      hookLatencySec: Math.round(hookLatencySec * 10000) / 10000,
      meanBeatSec: Math.round(meanBeatSec * 10000) / 10000,
      beatDurationCv: Math.round(beatDurationCv * 10000) / 10000,
      maxStaticHoldSec: Math.round(maxStaticHoldSec * 10000) / 10000,
      sfxPerMin: Math.round(sfxPerMin * 100) / 100,
      transitionCount,
    },
    curve,
    warnings,
  };
}

export default {
  DirectorValidationError,
  DirectorPipeline,
  DEFAULT_REPAIR_OPTIONS,
  DOMAIN_PRESETS,
  resolveDomainPreset,
  scoreRetentionPacing,
  validateDirectorBrief,
  briefToExcalidraw,
  briefToSceneBlueprint,
  briefToSceneModule,
  generateDirectorScene,
  repairSceneBlueprint,
  runDirectorPipeline,
};
