/**
 * Fremion Studio — Collaboration Helpers (`W10-M1`, `ADR-043`)
 *
 * - Curated Obsidian project templates (5 templates)
 * - Safe workspace asset/template scanner (`GET /api/assets`)
 * - Geometry defect -> Layout Proposal generator (`POST /api/collab/auto-repair`)
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { LAYOUT, PALETTE } from '../core/palette.js';
import { FOLEY_CATEGORIES, FOLEY_PRESETS } from '../audio/foley.js';
import { auditSceneGeometry } from '../qa/visual-auditor.js';

export const PROJECT_TEMPLATES = Object.freeze([
  'blank',
  'manim_proof',
  'calculus_riemann',
  'multi_camera',
  'mesh_3d',
]);

export const PROJECT_TEMPLATE_META = Object.freeze([
  {
    id: 'blank',
    name: 'Obsidian Blank Scene',
    description: 'Clean 1080p60 Scene subclass with Obsidian palette, NFC title, and TimelineRuler.',
  },
  {
    id: 'manim_proof',
    name: 'Manim Geometric Proof',
    description: 'Geometric squares, KaTeX equation reveal, and deterministic Foley cues.',
  },
  {
    id: 'calculus_riemann',
    name: 'Calculus & Riemann Integral',
    description: 'Axes parabola plot with Riemann rectangles and KaTeX integral formula.',
  },
  {
    id: 'multi_camera',
    name: 'Multi-Camera Split Viewport',
    description: 'Dual split-screen MovingCamera + StaticCamera scene with synchronized math.',
  },
  {
    id: 'mesh_3d',
    name: 'Pure Canvas2D 3D Mesh',
    description: 'Viewport3D, Camera3D, ThreeDAxes, and Lambertian-shaded Mesh3D sphere.',
  },
]);

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac']);
const DATA_EXTS = new Set(['.json', '.geojson', '.topojson', '.srt', '.vtt']);

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function isUnderDir(candidatePath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const cmpCand = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  if (cmpCand === cmpBase) return false;
  const rel = path.relative(cmpBase, cmpCand);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function toPosixRel(baseDir, targetPath) {
  return path.relative(path.resolve(baseDir), path.resolve(targetPath)).split(path.sep).join('/');
}

async function listDirFilesSafe(dirPath, realBaseDir, exts = null, maxDepth = 2) {
  const out = [];
  const visited = new Set();

  async function walk(curDir, depth) {
    if (depth > maxDepth) return;
    let realCur;
    try {
      realCur = await fs.realpath(curDir);
    } catch {
      return;
    }
    const key = process.platform === 'win32' ? realCur.toLowerCase() : realCur;
    if (visited.has(key)) return;
    const realBaseKey = process.platform === 'win32' ? realBaseDir.toLowerCase() : realBaseDir;
    if (key !== realBaseKey && !isUnderDir(realCur, realBaseDir)) return;
    visited.add(key);

    let entries;
    try {
      entries = await fs.readdir(realCur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(realCur, entry.name);
      let realEntry;
      try {
        realEntry = await fs.realpath(full);
      } catch {
        continue;
      }
      if (!isUnderDir(realEntry, realBaseDir)) continue;
      const st = await fs.stat(realEntry).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) {
        await walk(realEntry, depth + 1);
      } else if (st.isFile()) {
        const ext = path.extname(realEntry).toLowerCase();
        if (!exts || exts.has(ext)) {
          out.push({ realPath: realEntry, relPath: nfc(toPosixRel(realBaseDir, realEntry)), size: st.size });
        }
      }
    }
  }

  await walk(dirPath, 0);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

export function buildTemplateSceneSource({
  template = 'blank',
  id = 'fremion_scene',
  title = null,
  importFrom = '../../src/index.js',
} = {}) {
  const safeTemplate = nfc(template).trim();
  if (!PROJECT_TEMPLATES.includes(safeTemplate)) {
    throw new RangeError(`Unknown template "${template}"; expected one of ${PROJECT_TEMPLATES.join(', ')}`);
  }

  const safeId = nfc(id).trim() || 'fremion_scene';
  const sceneTitle = nfc(title || `Fremion — ${safeId}`).trim();
  const className = 'GeneratedFremionScene';
  const importSpec = JSON.stringify(importFrom);

  if (safeTemplate === 'blank') {
    return `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Text,
  FadeIn,
  TimelineRuler,
} from ${importSpec};

export class ${className} extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.22;

    const heading = new Title(${JSON.stringify(sceneTitle)}.normalize('NFC'), {
      id: 'heading',
      y: -140,
      fontSize: 46,
      color: PALETTE.inkPure,
    });

    const subtitle = new Text('Nền Obsidian xác định 60fps'.normalize('NFC'), {
      id: 'subtitle',
      x: 0,
      y: -20,
      fontSize: 28,
      color: PALETTE.inkMuted,
    });

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 3.0,
      chapters: [{ title: 'MỞ ĐẦU'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);

    this.timeline.sfx('chime', { at: 0.05, gain: 0.24, seed: 101 });
    this.play(
      new FadeIn(heading, { runTime: 0.6 }),
      new FadeIn(subtitle, { runTime: 0.7 }),
    );
    this.wait(2.3);
  }
}

export default defineScene(${className}, {
  id: ${JSON.stringify(safeId)},
  fps: ${LAYOUT.fps},
});
`.normalize('NFC');
  }

  if (safeTemplate === 'manim_proof') {
    return `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Square,
  MathExpr,
  Create,
  FadeIn,
  Write,
  TimelineRuler,
} from ${importSpec};

export class ${className} extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.24;

    const heading = new Title(${JSON.stringify(sceneTitle)}.normalize('NFC'), {
      id: 'heading',
      y: -360,
      fontSize: 40,
      color: PALETTE.inkPure,
    });

    const square = new Square({
      id: 'proof_square',
      sideLength: 180,
      color: PALETTE.accentAmber,
      fillOpacity: 0.14,
      strokeWidth: 3.5,
      x: -260,
      y: 0,
    });

    const equation = new MathExpr({
      id: 'proof_equation',
      latex: 'a^2 + b^2 = c^2',
      displayMode: true,
      x: 200,
      y: 0,
      fontSize: 44,
      color: PALETTE.inkPure,
    });

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 3.2,
      chapters: [{ title: 'CHỨNG MINH'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);

    this.timeline.sfx('whoosh', { at: 0.1, gain: 0.24, seed: 201 });
    this.play(
      new FadeIn(heading, { runTime: 0.45 }),
      new Create(square, { runTime: 0.8 }),
    );
    this.timeline.sfx('chime', { at: this.time, gain: 0.24, seed: 202 });
    this.play(new Write(equation, { runTime: 0.9 }));
    this.wait(1.5);
  }
}

export default defineScene(${className}, {
  id: ${JSON.stringify(safeId)},
  fps: ${LAYOUT.fps},
});
`.normalize('NFC');
  }

  if (safeTemplate === 'calculus_riemann') {
    return `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Axes,
  MathExpr,
  FadeIn,
  Write,
  TimelineRuler,
} from ${importSpec};

export class ${className} extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.24;

    const heading = new Title(${JSON.stringify(sceneTitle)}.normalize('NFC'), {
      id: 'heading',
      y: -365,
      fontSize: 38,
      color: PALETTE.inkPure,
    });

    const axes = new Axes({
      id: 'calc_axes',
      x: -160,
      y: 20,
      width: 660,
      height: 380,
      xRange: [0, 4, 1],
      yRange: [0, 10, 2],
    });
    axes.plot((x) => 0.55 * x * x, {
      id: 'calc_curve',
      stroke: PALETTE.accentSlate,
      strokeWidth: 3,
    });
    axes.getRiemannRectangles((x) => 0.55 * x * x, {
      id: 'calc_riemann',
      xRange: [0.5, 3.5],
      dx: 0.5,
      fill: PALETTE.accentAmber,
      fillOpacity: 0.32,
      stroke: PALETTE.accentAmber,
    });

    const equation = new MathExpr({
      id: 'calc_integral',
      latex: '\\\\int_{a}^{b} f(x)\\\\,dx',
      displayMode: true,
      x: 410,
      y: -20,
      fontSize: 40,
      color: PALETTE.inkPure,
    });

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 3.0,
      chapters: [{ title: 'TÍCH PHÂN RIEMANN'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);

    this.add(axes);
    this.timeline.sfx('chime', { at: 0.1, gain: 0.24, seed: 301 });
    this.play(
      new FadeIn(heading, { runTime: 0.5 }),
      new Write(equation, { runTime: 0.8 }),
    );
    this.wait(2.2);
  }
}

export default defineScene(${className}, {
  id: ${JSON.stringify(safeId)},
  fps: ${LAYOUT.fps},
});
`.normalize('NFC');
  }

  if (safeTemplate === 'multi_camera') {
    return `import {
  PALETTE,
  Scene,
  defineScene,
  MovingCamera,
  StaticCamera,
  MultiCamera,
  Title,
  Circle,
  Square,
  FadeIn,
  Create,
  TimelineRuler,
} from ${importSpec};

export class ${className} extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.22;

    const camLeft = new MovingCamera({ id: 'cam_left', zoom: 1.0 });
    const camRight = new StaticCamera({ id: 'cam_right', x: 240, y: 0, zoom: 1.15 });
    const multiCam = MultiCamera.splitHorizontal(camLeft, camRight, {
      id: 'split_cam',
      leftLabel: 'Toàn cảnh'.normalize('NFC'),
      rightLabel: 'Cận cảnh'.normalize('NFC'),
    });
    this.setCamera(multiCam);

    const heading = new Title(${JSON.stringify(sceneTitle)}.normalize('NFC'), {
      id: 'heading',
      y: -360,
      fontSize: 34,
      color: PALETTE.inkPure,
    });
    this.stage.addHud(heading);

    const circle = new Circle({
      id: 'mc_circle',
      radius: 90,
      color: PALETTE.accentSlate,
      fillOpacity: 0.14,
      strokeWidth: 3.5,
      x: -220,
      y: 0,
    });

    const square = new Square({
      id: 'mc_square',
      sideLength: 160,
      color: PALETTE.accentAmber,
      fillOpacity: 0.14,
      strokeWidth: 3.5,
      x: 240,
      y: 0,
    });

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 3.0,
      chapters: [{ title: 'ĐA GÓC QUAY'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);

    this.add(circle, square);
    this.timeline.sfx('whoosh', { at: 0.1, gain: 0.24, seed: 401 });
    this.play(
      new FadeIn(heading, { runTime: 0.45 }),
      new Create(circle, { runTime: 0.75 }),
      new Create(square, { runTime: 0.75 }),
    );
    this.wait(2.2);
  }
}

export default defineScene(${className}, {
  id: ${JSON.stringify(safeId)},
  fps: ${LAYOUT.fps},
});
`.normalize('NFC');
  }

  // mesh_3d
  return `import {
  PALETTE,
  Scene,
  defineScene,
  Title,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  createSphereMesh,
  Material3D,
  FadeIn,
  TimelineRuler,
} from ${importSpec};

export class ${className} extends Scene {
  construct() {
    this.stage.grainOpacity = 0;
    this.stage.vignette = 0.24;

    const heading = new Title(${JSON.stringify(sceneTitle)}.normalize('NFC'), {
      id: 'heading',
      y: -365,
      fontSize: 38,
      color: PALETTE.inkPure,
    });

    const cam3d = new Camera3D({
      phi: 1.05,
      theta: -0.75,
      distance: 9,
      scalePx: 95,
    });
    cam3d.lookAt([0, 0, 0]);
    cam3d.beginAmbientCameraRotation({ rate: 0.32, axis: 'theta' });

    const vp = new Viewport3D({
      id: 'mesh_viewport',
      x: 0,
      y: 0,
      width: 780,
      height: 480,
      camera3d: cam3d,
    });

    const axes3d = new ThreeDAxes({
      id: 'axes_3d',
      xRange: [-2.5, 2.5, 1],
      yRange: [-2.5, 2.5, 1],
      zRange: [-2, 2, 1],
      color: PALETTE.inkMuted,
    });

    const sphere = createSphereMesh({
      id: 'mesh_sphere',
      radius: 1.35,
      widthSegments: 20,
      heightSegments: 14,
      material: new Material3D({
        shader: 'lambert',
        color: PALETTE.accentSlate,
        edgeColor: PALETTE.inkPure,
      }),
    });

    vp.add3D(axes3d, sphere);
    this.add(vp);

    const ruler = new TimelineRuler({
      id: 'scene_ruler',
      timeline: this.timeline,
      durationSec: 3.0,
      chapters: [{ title: 'HÌNH HỌC 3D'.normalize('NFC'), time: 0 }],
    });
    this.stage.addHud(ruler);

    this.timeline.sfx('chime', { at: 0.1, gain: 0.24, seed: 501 });
    this.play(new FadeIn(heading, { runTime: 0.5 }));
    this.wait(2.5);
  }
}

export default defineScene(${className}, {
  id: ${JSON.stringify(safeId)},
  fps: ${LAYOUT.fps},
});
`.normalize('NFC');
}

export async function scanWorkspaceAssets({ repoRoot, sceneDir = null } = {}) {
  const realRepo = await fs.realpath(repoRoot);
  const assetsRoot = path.join(realRepo, 'assets');
  const scenesRoot = path.join(realRepo, 'scenes');

  const fontsCssPath = path.join(assetsRoot, 'fonts', 'fonts.css');
  let fontFamilies = [];
  try {
    const css = await fs.readFile(fontsCssPath, 'utf8');
    const seen = new Set();
    const re = /font-family:\s*['"]?([^'";\n]+)['"]?/gi;
    let m;
    while ((m = re.exec(css)) !== null) {
      const fam = nfc(m[1]).trim();
      if (fam && !seen.has(fam)) {
        seen.add(fam);
        fontFamilies.push(fam);
      }
    }
  } catch {
    fontFamilies = [];
  }

  const fontFiles = await listDirFilesSafe(path.join(assetsRoot, 'fonts', 'files'), assetsRoot, new Set(['.woff2', '.woff', '.ttf', '.otf']), 1);
  const katexFonts = await listDirFilesSafe(path.join(assetsRoot, 'katex', 'fonts'), assetsRoot, new Set(['.woff2', '.woff', '.ttf']), 1);
  const sfxFiles = await listDirFilesSafe(path.join(assetsRoot, 'sfx'), assetsRoot, AUDIO_EXTS, 1);

  const poseFiles = await listDirFilesSafe(path.join(assetsRoot, 'poses'), assetsRoot, new Set(['.json']), 1);
  const actionFiles = await listDirFilesSafe(path.join(assetsRoot, 'actions'), assetsRoot, new Set(['.json']), 1);

  const poses = [];
  for (const pf of poseFiles) {
    try {
      const raw = JSON.parse(await fs.readFile(pf.realPath, 'utf8'));
      poses.push({
        id: nfc(raw.id || path.basename(pf.relPath, '.json')),
        name: nfc(raw.name || raw.id || path.basename(pf.relPath, '.json')),
        category: nfc(raw.category || 'general'),
        relPath: `assets/${pf.relPath}`,
      });
    } catch {
      poses.push({
        id: nfc(path.basename(pf.relPath, '.json')),
        name: nfc(path.basename(pf.relPath, '.json')),
        category: 'general',
        relPath: `assets/${pf.relPath}`,
      });
    }
  }

  const actions = [];
  for (const af of actionFiles) {
    try {
      const raw = JSON.parse(await fs.readFile(af.realPath, 'utf8'));
      actions.push({
        id: nfc(raw.id || path.basename(af.relPath, '.json')),
        name: nfc(raw.name || raw.id || path.basename(af.relPath, '.json')),
        category: nfc(raw.category || 'action'),
        durationSec: Number.isFinite(raw.durationSec) ? raw.durationSec : null,
        relPath: `assets/${af.relPath}`,
      });
    } catch {
      actions.push({
        id: nfc(path.basename(af.relPath, '.json')),
        name: nfc(path.basename(af.relPath, '.json')),
        category: 'action',
        durationSec: null,
        relPath: `assets/${af.relPath}`,
      });
    }
  }

  const mapFiles = await listDirFilesSafe(path.join(assetsRoot, 'maps'), assetsRoot, DATA_EXTS, 1);
  const archivalFiles = await listDirFilesSafe(path.join(assetsRoot, 'archival'), assetsRoot, IMAGE_EXTS, 1);
  const iconFiles = await listDirFilesSafe(path.join(assetsRoot, 'icons'), assetsRoot, IMAGE_EXTS, 1);

  let sceneFiles = [];
  if (sceneDir) {
    try {
      const realSceneDir = await fs.realpath(sceneDir);
      const allowedExts = new Set([...IMAGE_EXTS, ...AUDIO_EXTS, ...DATA_EXTS]);
      const rawSceneFiles = await listDirFilesSafe(realSceneDir, realSceneDir, allowedExts, 2);
      sceneFiles = rawSceneFiles.map((f) => ({
        relPath: f.relPath,
        size: f.size,
      }));
    } catch {
      sceneFiles = [];
    }
  }

  const manimDir = path.join(scenesRoot, 'examples', 'manim');
  const tutorialFiles = await listDirFilesSafe(manimDir, realRepo, new Set(['.js', '.mjs']), 1);

  return {
    fonts: {
      families: fontFamilies,
      woff2Files: fontFiles.map((f) => `assets/${f.relPath}`),
      katexFontCount: katexFonts.length,
    },
    foleyPresets: {
      presets: FOLEY_PRESETS.slice(),
      categories: Object.fromEntries(
        Object.entries(FOLEY_CATEGORIES).map(([k, list]) => [k, list.slice()]),
      ),
      audioFiles: sfxFiles.map((f) => ({
        id: nfc(path.basename(f.relPath, path.extname(f.relPath))),
        relPath: `assets/${f.relPath}`,
        size: f.size,
      })),
    },
    characterAssets: {
      poses,
      actions,
    },
    workspaceFiles: {
      maps: mapFiles.map((f) => `assets/${f.relPath}`),
      archival: archivalFiles.map((f) => `assets/${f.relPath}`),
      icons: iconFiles.map((f) => `assets/${f.relPath}`),
      sceneFiles,
    },
    templates: {
      projectTemplates: PROJECT_TEMPLATE_META.map((t) => ({ ...t })),
      manimTutorials: tutorialFiles.map((f) => ({
        id: nfc(path.basename(f.relPath, path.extname(f.relPath))),
        relPath: f.relPath,
      })),
    },
  };
}

function collectEditableNodes(stage) {
  const map = new Map();
  if (!stage) return map;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const id = nfc(node.id || node.meta?.fremion?.nodeId || '').trim();
    if (id && id !== 'stage_root' && id !== 'stage_hud' && !map.has(id)) {
      map.set(id, node);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return map;
}

export function generateGeometryRepairProposals({
  stage,
  timeline,
  comp,
  compCtx,
  currentLayout = null,
  frames = null,
} = {}) {
  const totalFrames = Math.max(1, Math.round((timeline?.getDuration?.() ?? 1) * (stage?.fps ?? 60)));
  const sampledFrames = Array.isArray(frames) && frames.length > 0
    ? frames
    : [...new Set([0, Math.floor((totalFrames - 1) * 0.5), Math.max(0, totalFrames - 1)])];

  const auditReport = auditSceneGeometry(stage, timeline, sampledFrames, {
    evaluateFrame: comp ? (f) => comp.evaluate(f, compCtx) : undefined,
    includeSpatialPan: true,
  });

  const violations = Array.isArray(auditReport.violations) ? auditReport.violations : [];
  const actionable = violations.filter((v) => (
    v && (v.rule === 'overlap' || v.rule === 'clipping' || v.rule === 'safe-margin')
  ));

  const W = stage.width || LAYOUT.width;
  const H = stage.height || LAYOUT.height;
  const hasRuler = Boolean(stage.hud?.children?.some((n) => (n?.type || n?.constructor?.name) === 'TimelineRuler' && n.visible !== false));
  const safeBox = {
    left: LAYOUT.safeX,
    top: LAYOUT.safeY,
    right: W - LAYOUT.safeX,
    bottom: H - LAYOUT.safeY - (hasRuler ? LAYOUT.rulerHeight : 0),
  };

  const nodeMap = collectEditableNodes(stage);
  const camZoom = Number.isFinite(stage.camera?.zoom) && stage.camera.zoom > 0 ? stage.camera.zoom : 1;
  const existingNodes = currentLayout?.nodes && typeof currentLayout.nodes === 'object' ? currentLayout.nodes : {};
  const workingPos = new Map();

  for (const [id, node] of nodeMap.entries()) {
    const base = Object.hasOwn(existingNodes, id) ? existingNodes[id] : {};
    workingPos.set(id, {
      x: Number.isFinite(base.x) ? base.x : (Number.isFinite(node.x) ? node.x : 0),
      y: Number.isFinite(base.y) ? base.y : (Number.isFinite(node.y) ? node.y : 0),
    });
  }

  const proposals = [];
  const handledSingleNodes = new Set();
  const handledOverlapPairs = new Set();

  for (const v of actionable) {
    if (proposals.length >= 12) break;

    if ((v.rule === 'clipping' || v.rule === 'safe-margin') && Array.isArray(v.nodeIds) && v.nodeIds.length >= 1) {
      const targetId = nfc(v.nodeIds[0]).trim();
      if (!targetId || handledSingleNodes.has(targetId)) continue;
      const node = nodeMap.get(targetId);
      const box = v.details?.bounds;
      if (!node || !box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) continue;

      let dx = 0;
      let dy = 0;
      const boxSafe = v.details?.safeBox ?? safeBox;
      if (box.x < boxSafe.left) {
        dx = boxSafe.left - box.x + 8;
      } else if (box.x + box.width > boxSafe.right) {
        dx = (boxSafe.right - box.width) - box.x - 8;
      }
      if (box.y < boxSafe.top) {
        dy = boxSafe.top - box.y + 8;
      } else if (box.y + box.height > boxSafe.bottom) {
        dy = (boxSafe.bottom - box.height) - box.y - 8;
      }

      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const cur = workingPos.get(targetId) ?? { x: node.x ?? 0, y: node.y ?? 0 };
      const nextX = Number((cur.x + dx / camZoom).toFixed(2));
      const nextY = Number((cur.y + dy / camZoom).toFixed(2));
      workingPos.set(targetId, { x: nextX, y: nextY });
      handledSingleNodes.add(targetId);

      proposals.push({
        title: nfc(`Fix ${v.rule} on "${targetId}"`),
        rationale: nfc(`Frame ${v.frame}: node "${targetId}" violated ${v.rule}; shifting by (${(dx / camZoom).toFixed(1)}, ${(dy / camZoom).toFixed(1)}) keeps bounds inside safe margins.`),
        target: 'layout',
        patch: {
          version: 1,
          nodes: {
            [targetId]: { x: nextX, y: nextY },
          },
          waypoints: {},
        },
        previewSummary: nfc(`Move "${targetId}" -> (${nextX}, ${nextY})`),
      });
      continue;
    }

    if (v.rule === 'overlap' && Array.isArray(v.nodeIds) && v.nodeIds.length >= 2) {
      const idA = nfc(v.nodeIds[0]).trim();
      const idB = nfc(v.nodeIds[1]).trim();
      const pairKey = [idA, idB].sort().join('::');
      if (!idA || !idB || handledOverlapPairs.has(pairKey)) continue;

      const boxA = v.details?.boxA;
      const boxB = v.details?.boxB;
      const nodeB = nodeMap.get(idB);
      const nodeA = nodeMap.get(idA);
      if (!boxA || !boxB || (!nodeB && !nodeA)) continue;

      const targetId = nodeB ? idB : idA;
      const targetNode = nodeB ?? nodeA;
      const movingBox = nodeB ? boxB : boxA;
      const fixedBox = nodeB ? boxA : boxB;

      const ox = Math.min(fixedBox.x + fixedBox.width, movingBox.x + movingBox.width) - Math.max(fixedBox.x, movingBox.x);
      const oy = Math.min(fixedBox.y + fixedBox.height, movingBox.y + fixedBox.height) - Math.max(fixedBox.y, movingBox.y);
      if (ox <= 0 || oy <= 0) continue;

      const fCx = fixedBox.x + fixedBox.width * 0.5;
      const fCy = fixedBox.y + fixedBox.height * 0.5;
      const mCx = movingBox.x + movingBox.width * 0.5;
      const mCy = movingBox.y + movingBox.height * 0.5;

      let dx = 0;
      let dy = 0;
      if (oy <= ox) {
        const dir = mCy >= fCy ? 1 : -1;
        dy = dir * (oy + 24);
        if (movingBox.y + dy < safeBox.top || movingBox.y + movingBox.height + dy > safeBox.bottom) {
          dy = -dir * (oy + 24);
        }
      } else {
        const dir = mCx >= fCx ? 1 : -1;
        dx = dir * (ox + 24);
        if (movingBox.x + dx < safeBox.left || movingBox.x + movingBox.width + dx > safeBox.right) {
          dx = -dir * (ox + 24);
        }
      }

      const cur = workingPos.get(targetId) ?? { x: targetNode.x ?? 0, y: targetNode.y ?? 0 };
      const nextX = Number((cur.x + dx / camZoom).toFixed(2));
      const nextY = Number((cur.y + dy / camZoom).toFixed(2));
      workingPos.set(targetId, { x: nextX, y: nextY });
      handledOverlapPairs.add(pairKey);

      proposals.push({
        title: nfc(`Resolve overlap between "${idA}" and "${idB}"`),
        rationale: nfc(`Frame ${v.frame}: overlap of ${v.details?.areaPx ?? '?'} px²; offsetting "${targetId}" by (${(dx / camZoom).toFixed(1)}, ${(dy / camZoom).toFixed(1)}).`),
        target: 'layout',
        patch: {
          version: 1,
          nodes: {
            [targetId]: { x: nextX, y: nextY },
          },
          waypoints: {},
        },
        previewSummary: nfc(`Move "${targetId}" -> (${nextX}, ${nextY})`),
      });
    }
  }

  return {
    auditSummary: {
      passed: Boolean(auditReport.passed),
      violationCount: violations.length,
      actionableCount: actionable.length,
      sampledFrames: auditReport.sampledFrames ?? sampledFrames,
      metrics: auditReport.metrics ?? {},
    },
    proposals,
  };
}

export default {
  PROJECT_TEMPLATES,
  PROJECT_TEMPLATE_META,
  buildTemplateSceneSource,
  scanWorkspaceAssets,
  generateGeometryRepairProposals,
};
