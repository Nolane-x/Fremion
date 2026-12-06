import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  PALETTE,
  Group,
  Stage,
  Timeline,
  Composition,
  RenderGate,
  TextNode,
  VectorPath,
  StickCharacterRig,
  SpringRibbon,
  SwingSmear,
  SmearWedge,
  FeatheredHalo,
  VectorField2D,
  computeLinearEigenmodes,
  Molecule2D,
  Iso3D,
  MultiPlaneMedia,
  auditSceneGeometry,
  runVisualAudit,
} from '../src/index.js';
import { loadSceneDefinition, renderSceneToMp4, startRenderHarnessServer } from '../src/render/headless-renderer.js';
import { launchCdpBrowser } from '../src/render/cdp-client.js';

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withIsolatedTempWorkspace(prefix, fn) {
  const baseTmp = os.tmpdir();
  const prevTemp = process.env.TEMP;
  const prevTmp = process.env.TMP;
  const prevTmpDir = process.env.TMPDIR;
  const isolatedTmp = await fs.mkdtemp(path.join(baseTmp, prefix));
  const marker = path.basename(isolatedTmp);
  const workDir = await fs.mkdtemp(path.join(isolatedTmp, 'work-'));
  process.env.TEMP = isolatedTmp;
  process.env.TMP = isolatedTmp;
  process.env.TMPDIR = isolatedTmp;
  try {
    return await fn(workDir, isolatedTmp, marker);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP;
    else process.env.TEMP = prevTemp;
    if (prevTmp === undefined) delete process.env.TMP;
    else process.env.TMP = prevTmp;
    if (prevTmpDir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmpDir;
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

async function findChromeProcsByMarker(marker) {
  if (process.platform !== 'win32' || !marker) return [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '@(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:_FM_MARKER, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId }) -join ","',
      ],
      {
        env: { ...process.env, _FM_MARKER: marker },
        windowsHide: true,
        timeout: 10_000,
      },
    );
    return String(stdout || '').trim().split(',').filter(Boolean);
  } catch {
    return [];
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertAllFinite(obj, label = 'value') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `Expected finite number at ${label}, got ${obj}`);
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertAllFinite(obj[i], `${label}[${i}]`);
    }
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'number' || (v && typeof v === 'object')) {
        assertAllFinite(v, `${label}.${k}`);
      }
    }
  }
}

function buildShowcaseSceneSource() {
  return `import {
  PALETTE,
  TextNode,
  VectorPath,
  StickCharacterRig,
  SpringRibbon,
  SwingSmear,
  FeatheredHalo,
  VectorField2D,
  Molecule2D,
  Iso3D,
  MultiPlaneMedia,
} from ${JSON.stringify(INDEX_URL)};

export const id = 'W5M3CraftShowcase';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 150;

export async function setup(ctx) {
  const { stage, timeline, renderGate } = ctx;
  const totalFrames = durationInFrames;

  const title = new TextNode({
    id: 'w5m3_title',
    text: 'Động lực học & Trường véc-tơ',
    x: 0,
    y: -415,
    fontSize: 32,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    renderGate,
  });

  // 1. Top-Left: MultiPlaneMedia (archival plate + VectorPath cutout in _planeNodes)
  const cutoutFrame = new VectorPath({
    id: 'mpm_cutout_frame',
    points: [
      { x: -165, y: -105 },
      { x: 165, y: -105 },
      { x: 165, y: 105 },
      { x: -165, y: 105 },
    ],
    closed: true,
    stroke: PALETTE.accentSlate,
    strokeWidth: 2,
  });

  const mediaStack = new MultiPlaneMedia({
    id: 'w5m3_media',
    x: -540,
    y: -175,
    width: 380,
    height: 240,
    strictAsset: true,
    showBorder: true,
    borderColor: PALETTE.inkMuted,
    borderWidth: 1.5,
    renderGate,
    planes: [
      {
        id: 'scholar',
        src: '/assets/archival/portrait-scholar-01.png',
        depth: 1.5,
        width: 340,
        height: 210,
        blurPx: 1.5,
        grayscale: true,
        vignette: true,
      },
      {
        id: 'frame_cutout',
        node: cutoutFrame,
        depth: -0.5,
        animateDepth: (t) => -0.5 + 0.8 * Math.sin(t * Math.PI),
      },
    ],
  });

  // 2. Top-Right: VectorField2D (LIC + advected particle ribbons + linear eigenmodes)
  const vfield = new VectorField2D({
    id: 'w5m3_vfield',
    fn: (x, y) => ({ vx: 0.9 * x + 0.3 * y, vy: -0.2 * x - 1.1 * y }),
    x: 420,
    y: -175,
    width: 420,
    height: 250,
    xRange: [-2.5, 2.5],
    yRange: [-1.5, 1.5],
    cols: 11,
    rows: 7,
    showStreamlines: true,
    streamGridCols: 5,
    streamGridRows: 4,
    streamColor: PALETTE.accentSlate,
    showLic: true,
    licResolution: [48, 30],
    licKernelLength: 11,
    licOpacity: 0.22,
    showParticleRibbons: true,
    particleCount: 28,
    ribbonLength: 8,
    particleColor: PALETTE.inkPure,
    showEigenmodes: true,
    jacobianMatrix: [[0.9, 0.3], [-0.2, -1.1]],
    eigenPosColor: PALETTE.accentAmber,
    eigenNegColor: PALETTE.accentSlate,
    borderColor: PALETTE.inkMuted,
  });

  // 3. Bottom-Left: StickCharacterRig + poseLayers + headLookAt + attachProp + SpringRibbon + SwingSmear + FeatheredHalo
  const rig = new StickCharacterRig({
    id: 'w5m3_rig',
    x: -590,
    y: 230,
    height: 175,
    stroke: PALETTE.inkPure,
    showAccentBand: true,
    accentColor: PALETTE.accentAmber,
    pose: 'idle',
    poseLayers: [
      { id: 'point_upper', pose: 'point', mode: 'override', mask: 'armR', weight: 0.85 },
    ],
  });

  const pointerWand = new VectorPath({
    id: 'w5m3_wand',
    points: [{ x: 0, y: 0 }, { x: 34, y: 0 }],
    stroke: PALETTE.accentAmber,
    strokeWidth: 3,
    meta: { allowOverlap: true },
  });
  rig.attachProp('handR', pointerWand, { inheritRotation: true });

  const halo = new FeatheredHalo({
    id: 'w5m3_halo',
    x: -590,
    y: 195,
    radius: 84,
    color: PALETTE.accentAmber,
    opacity: 0.24,
    pulseAmp: 0.12,
    pulseFreq: 0.8,
  });

  const smear = new SwingSmear({
    id: 'w5m3_smear',
    rig,
    limb: 'handR',
    timeline,
    color: PALETTE.inkPure,
    opacity: 0.48,
    lookbackFrames: 3,
    fps,
  });

  const scarf = new SpringRibbon({
    id: 'w5m3_scarf',
    anchor: { rig, socket: 'neck' },
    segments: 8,
    segmentLength: 10,
    durationInFrames: totalFrames,
    fps,
    wind: { x: -160, y: 20 },
    gravity: { x: 0, y: 260 },
    color: PALETTE.accentAmber,
    startWidth: 8,
    endWidth: 2,
    autoBake: false,
    meta: { allowOverlap: true },
  });

  // 4. Bottom-Center: Molecule2D (2.5D depth shading + resonance brackets + animated curvedArrow)
  const molecule = new Molecule2D({
    id: 'w5m3_molecule',
    x: -40,
    y: 235,
    bondLength: 74,
    depthShading: true,
    depthHighlightColor: PALETTE.inkPure,
    depthBaseColor: PALETTE.bgElevated,
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    arrowColor: PALETTE.accentAmber,
    resonanceBracketColor: PALETTE.inkMuted,
    resonanceArrowColor: PALETTE.inkPure,
    atoms: [
      { id: 'O1', element: 'O', x: -75, y: -32, charge: '-' },
      { id: 'C1', element: 'C', x: 0, y: 0 },
      { id: 'O2', element: 'O', x: 75, y: -32 },
      { id: 'C2', element: 'C', x: 0, y: 74 },
    ],
    bonds: [
      { id: 'b1', from: 'O1', to: 'C1', type: 'single' },
      { id: 'b2', from: 'C1', to: 'O2', type: 'double' },
      { id: 'b3', from: 'C1', to: 'C2', type: 'single' },
    ],
    curvedArrows: [
      { id: 'ca1', from: { atomId: 'O1' }, to: { bondId: 'b1' }, curvature: 24, drawProgress: 0.1 },
    ],
    resonanceBrackets: [
      { id: 'res1', atomIds: ['O1', 'C1', 'O2', 'C2'], padding: 26 },
    ],
  });

  rig.headLookAt(molecule, { weight: 0.8 });

  // 5. Bottom-Right: Iso3D (smooth shading + slicePlanes + analytic intersections)
  const iso = new Iso3D({
    id: 'w5m3_iso',
    shape: 'sphere',
    x: 495,
    y: 235,
    width: 170,
    height: 170,
    depth: 170,
    segments: 20,
    yaw: 0.55,
    pitch: 0.42,
    shadingMode: 'smooth',
    stroke: PALETTE.ink,
    rimColor: PALETTE.inkPure,
    slicePlanes: [
      { id: 'sp1', sliceY: 18, sliceTilt: 0.25, sliceColor: PALETTE.accentSlate, sliceCurveColor: PALETTE.accentAmber },
    ],
    intersections: [
      {
        id: 'ix1',
        kind: 'plane-sphere',
        plane: { normal: [0, 1, 0.3], d: 18 },
        color: PALETTE.accentAmber,
        hiddenColor: PALETTE.inkMuted,
        hiddenOpacity: 0.28,
        depthOcclude: true,
      },
    ],
  });

  stage.add(title, mediaStack, vfield, halo, smear, rig, pointerWand, scarf, molecule, iso);

  // Schedule deterministic motion on Timeline
  const walkCurve = [
    { x: -640, y: 315 },
    { x: -530, y: 315 },
  ];
  rig.walkAlong(timeline, walkCurve, { at: 0, duration: 2.2, autoFacing: false });
  timeline.action(
    (p) => {
      rig.setPoseLayer('point_upper', { weight: 0.35 + 0.65 * Math.sin(p * Math.PI) });
      molecule.curvedArrows[0].drawProgress = 0.15 + 0.85 * p;
      iso.yaw = 0.55 + p * 0.9;
    },
    { at: 0, duration: 2.5, target: molecule, meta: { targets: [rig, iso] } },
  );

  timeline.bake();
  scarf.bake(totalFrames, { timeline });

  globalThis.__w5m3ScarfHash = scarf.trace.computeHash();
}
`;
}

describe('W5-M3 Track 3C Real Chrome CDP & VisualAuditor Integration', () => {
  it('VisualAuditor integrates SAFE_MARGIN_ERROR_TYPES, collectNodeChromaticColors, getAuditSubBounds, and buildSceneObjectWrapperSource for W5-M3 primitives', async () => {
    const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const timeline = new Timeline({ fps: 60, duration: 2 });
    timeline.registerRoot(stage.root);

    const rig = new StickCharacterRig({
      id: 'va_rig',
      x: -540,
      y: 220,
      height: 170,
      stroke: PALETTE.inkPure,
      showAccentBand: true,
      accentColor: PALETTE.accentAmber,
    });
    const scarf = new SpringRibbon({
      id: 'va_scarf',
      anchor: { rig, socket: 'neck' },
      segments: 6,
      segmentLength: 10,
      durationInFrames: 60,
      color: PALETTE.accentAmber,
      meta: { allowOverlap: true },
    });
    const halo = new FeatheredHalo({
      id: 'va_halo',
      x: -540,
      y: 190,
      radius: 75,
      color: PALETTE.accentAmber,
      opacity: 0.25,
    });
    const smear = new SwingSmear({
      id: 'va_smear',
      center: { x: -540, y: 200 },
      radiusInner: 18,
      radiusOuter: 56,
      startAngle: -0.4,
      endAngle: 0.5,
      color: PALETTE.inkPure,
    });
    const vfield = new VectorField2D({
      id: 'va_vfield',
      fn: (x, y) => ({ vx: x, vy: -y }),
      x: -160,
      y: -180,
      width: 340,
      height: 220,
      showLic: true,
      licResolution: [32, 20],
      showParticleRibbons: true,
      particleColor: PALETTE.inkPure,
      showEigenmodes: true,
      jacobianMatrix: [[1, 0], [0, -1]],
      eigenPosColor: PALETTE.accentAmber,
      eigenNegColor: PALETTE.accentSlate,
    });
    const mol = new Molecule2D({
      id: 'va_mol',
      x: 420,
      y: -180,
      depthShading: true,
      depthHighlightColor: PALETTE.inkPure,
      depthBaseColor: PALETTE.bgElevated,
      arrowColor: PALETTE.accentAmber,
      atoms: [
        { id: 'A', element: 'O', x: -50, y: 0 },
        { id: 'B', element: 'C', x: 50, y: 0 },
      ],
      bonds: [{ id: 'b1', from: 'A', to: 'B', type: 'single' }],
      curvedArrows: [{ id: 'c1', from: { atomId: 'A' }, to: { atomId: 'B' }, drawProgress: 0.8 }],
      resonanceBrackets: [{ id: 'rb1', atomIds: ['A', 'B'], padding: 20 }],
    });
    const iso = new Iso3D({
      id: 'va_iso',
      shape: 'sphere',
      x: 420,
      y: 220,
      width: 150,
      height: 150,
      depth: 150,
      shadingMode: 'smooth',
      slicePlanes: [{ sliceY: 10, sliceColor: PALETTE.accentSlate, sliceCurveColor: PALETTE.accentAmber }],
      intersections: [{ kind: 'plane-sphere', plane: { normal: [0, 1, 0], d: 10 }, color: PALETTE.accentAmber }],
    });
    const cutout = new VectorPath({
      id: 'va_cutout',
      points: [{ x: -120, y: -80 }, { x: 120, y: -80 }, { x: 120, y: 80 }, { x: -120, y: 80 }],
      closed: true,
      stroke: PALETTE.accentSlate,
    });
    const mpm = new MultiPlaneMedia({
      id: 'va_mpm',
      x: -540,
      y: -180,
      width: 300,
      height: 200,
      planes: [
        { id: 'plate', width: 260, height: 170, depth: 1 },
        { id: 'cut', node: cutout, depth: -0.5 },
      ],
    });

    stage.add(rig, scarf, halo, smear, vfield, mol, iso, mpm);
    timeline.bake();

    const cleanRes = auditSceneGeometry(stage, timeline, [0, 30]);
    assert.equal(cleanRes.passed, true, `Expected clean geometry audit, got: ${JSON.stringify(cleanRes.violations)}`);
    assert.ok(cleanRes.geometryPerFrame[0].accents.length <= 2);

    // Sub-bounds present on SpringRibbon, Molecule2D, MultiPlaneMedia
    for (const id of ['va_scarf', 'va_mol', 'va_mpm']) {
      const rec = cleanRes.geometryPerFrame[0].nodes.find((n) => n.id === id);
      assert.ok(rec && Array.isArray(rec.auditSubBounds) && rec.auditSubBounds.length > 0, `Expected auditSubBounds on ${id}`);
    }

    // SAFE_MARGIN_ERROR_TYPES check: MultiPlaneMedia & SpringRibbon emit severity='error'
    mpm.x = -800;
    const mpmMargin = auditSceneGeometry(stage, { frame: 0 }).violations.find(
      (v) => v.rule === 'safe-margin' && v.nodeIds.includes('va_mpm'),
    );
    assert.ok(mpmMargin);
    assert.equal(mpmMargin.severity, 'error');
    mpm.x = -540;

    const standaloneRibbon = new SpringRibbon({
      id: 'va_edge_ribbon',
      anchor: { x: -850, y: 0 },
      segments: 4,
      segmentLength: 10,
      durationInFrames: 10,
    });
    stage.add(standaloneRibbon);
    const ribMargin = auditSceneGeometry(stage, { frame: 0 }).violations.find(
      (v) => v.rule === 'safe-margin' && v.nodeIds.includes('va_edge_ribbon'),
    );
    assert.ok(ribMargin);
    assert.equal(ribMargin.severity, 'error');
    stage.root.remove(standaloneRibbon);

    // Non-error kinetic FX types (SwingSmear, FeatheredHalo) emit severity='warning' on safe-margin
    halo.x = -830;
    const haloMargin = auditSceneGeometry(stage, { frame: 0 }).violations.find(
      (v) => v.rule === 'safe-margin' && v.nodeIds.includes('va_halo'),
    );
    assert.ok(haloMargin);
    assert.equal(haloMargin.severity, 'warning');
    halo.x = -540;

    // Unclipped MultiPlaneMedia plane escaping viewport caught by VisualAuditor & getAuditSubBounds
    const clipMpm = new MultiPlaneMedia({
      id: 'va_clip_mpm',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      clipToBounds: false,
      planes: [{ id: 'escaped', width: 100, height: 80, x: 960, y: 0, depth: 0 }],
    });
    assert.ok(clipMpm.getAuditSubBounds(0).some((sb) => sb.id === 'va_clip_mpm_escaped' && sb.x > 800));
    stage.add(clipMpm);
    const clipErr = auditSceneGeometry(stage, { frame: 0 }).violations.find(
      (v) => v.rule === 'clipping' && v.nodeIds.includes('va_clip_mpm'),
    );
    assert.ok(clipErr);
    assert.equal(clipErr.severity, 'error');
    stage.root.remove(clipMpm);

    // 3rd chromatic accent via MultiPlaneMedia._planeNodes triggers accent-budget error
    cutout.stroke = '#ef4444';
    const accentErr = auditSceneGeometry(stage, { frame: 0 }).violations.find((v) => v.rule === 'accent-budget');
    assert.ok(accentErr);
    assert.equal(accentErr.severity, 'error');
    cutout.stroke = PALETTE.accentSlate;

    // 3rd chromatic accent nested inside Group inside MultiPlaneMedia._planeNodes triggers accent-budget,
    // while hidden/dimmed planes are excluded
    const grp = new Group({ id: 'va_mpm_grp' });
    grp.add(new VectorPath({
      id: 'va_mpm_grp_child',
      points: [{ x: -20, y: -20 }, { x: 20, y: 20 }],
      stroke: '#ef4444',
    }));
    const hiddenCutout = new VectorPath({
      id: 'va_mpm_hidden_cutout',
      points: [{ x: -20, y: -20 }, { x: 20, y: 20 }],
      stroke: '#22c55e',
    });
    const mpmNested = new MultiPlaneMedia({
      id: 'va_mpm_nested',
      x: -540,
      y: -180,
      width: 240,
      height: 160,
      planes: [
        { id: 'grp_plane', node: grp, depth: 0 },
        { id: 'hidden_plane', node: hiddenCutout, depth: 1, visible: false },
      ],
    });
    stage.root.remove(mpm);
    stage.add(mpmNested);
    const nestedAccentViol = auditSceneGeometry(stage, { frame: 0 }).violations.find((v) => v.rule === 'accent-budget');
    assert.ok(nestedAccentViol, 'Expected Group child inside MultiPlaneMedia._planeNodes to trigger accent-budget');
    assert.deepEqual(nestedAccentViol.details.accents.includes('#22c55e'), false, 'Hidden plane must not contribute accent');
    mpmNested.getPlane('grp_plane').opacity = 0.1;
    assert.equal(
      auditSceneGeometry(stage, { frame: 0 }).violations.some((v) => v.rule === 'accent-budget'),
      false,
      'Dimmed MultiPlaneMedia plane (opacity <= 0.15) must not contribute accent',
    );
    stage.root.remove(mpmNested);
    stage.add(mpm);

    // 3rd chromatic accent via VectorField2D.particleColor triggers accent-budget error
    vfield.particleColor = '#22c55e';
    const vfAccentErr = auditSceneGeometry(stage, { frame: 0 }).violations.find((v) => v.rule === 'accent-budget');
    assert.ok(vfAccentErr);
    vfield.particleColor = PALETTE.inkPure;

    // Verify buildSceneObjectWrapperSource exposes all W5-M3 Track 3A/3B/3C primitives cleanly in runVisualAudit(sceneObj)
    const objAudit = await runVisualAudit(
      {
        id: 'W5M3WrapperSmoke',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 30,
        setup(ctx) {
          const rigW = new StickCharacterRig({ id: 'w_rig', x: -380, y: 80, height: 160 });
          const scarfW = new SpringRibbon({
            id: 'w_scarf',
            anchor: { rig: rigW, socket: 'neck' },
            segments: 6,
            segmentLength: 10,
            durationInFrames: 30,
            color: PALETTE.accentAmber,
            meta: { allowOverlap: true },
          });
          const haloW = new FeatheredHalo({ id: 'w_halo', x: -380, y: 50, radius: 70, color: PALETTE.accentAmber });
          const wedgeW = new SmearWedge({ id: 'w_wedge', center: { x: -380, y: 70 }, radiusInner: 14, radiusOuter: 48, startAngle: 0, endAngle: 0.7 });
          const vfW = new VectorField2D({
            id: 'w_vf',
            fn: (x, y) => ({ vx: -y, vy: x }),
            x: 0,
            y: 0,
            width: 300,
            height: 220,
            showEigenmodes: true,
            jacobianMatrix: [[0, -1], [1, 0]],
          });
          const mpmW = new MultiPlaneMedia({
            id: 'w_mpm',
            x: 420,
            y: 0,
            width: 260,
            height: 180,
            showBorder: true,
            borderColor: PALETTE.ink,
            planes: [{ id: 'p0', width: 220, height: 140, depth: 0.5 }],
          });
          ctx.stage.add(rigW, scarfW, haloW, wedgeW, vfW, mpmW);
          ctx.timeline.to(rigW, { x: -340 }, { at: 0, duration: 0.5 });
        },
      },
      { frames: [0, 15] },
    );
    assert.equal(objAudit.passed, true, `Expected scene-object wrapper audit pass, got: ${JSON.stringify(objAudit.violations)}`);
  });

  it('guarantees zero NaNs at singularities across VectorField2D, Iso3D, StickCharacterRig, SpringRibbon, and MultiPlaneMedia', () => {
    // 1. Complex, repeated defective, scalar, zero Jacobian eigenmodes + singular 1/(x^2+y^2) VectorField2D
    for (const mat of [
      [[0, -1], [1, 0]],
      [[2, 1], [0, 2]],
      [[3, 0], [0, 3]],
      [[0, 0], [0, 0]],
    ]) {
      const eig = computeLinearEigenmodes(mat);
      assertAllFinite(eig, 'eigenmodes');
    }

    const singularVf = new VectorField2D({
      fn: (x, y) => {
        const r2 = x * x + y * y;
        return r2 < 1e-12 ? { vx: NaN, vy: Infinity } : { vx: -y / r2, vy: x / r2 };
      },
      showLic: true,
      licResolution: [24, 16],
      showParticleRibbons: true,
      particleCount: 16,
      showEigenmodes: true,
      eigenOrigin: [0, 0],
    });
    assertAllFinite(singularVf.getLocalBounds(), 'singularVf.bounds');
    assertAllFinite(singularVf.sampleVector(0, 0, 0), 'singularVf.sample');

    // 2. Iso3D zero dims, gimbal-lock pitch = ±PI/2, perspective singularity
    const degIso = new Iso3D({
      shape: 'sphere',
      width: 0,
      height: 0,
      depth: 0,
      pitch: Math.PI / 2,
      perspective: 100,
      shadingMode: 'smooth',
      slicePlanes: [{ sliceY: 0, sliceNormal: [0, 1, 0] }],
      intersections: [{ kind: 'plane-sphere', plane: { normal: [0, 1, 0], d: 0 } }],
    });
    assertAllFinite(degIso.project(0, 0, 150), 'degIso.project');
    assertAllFinite(degIso.getIntersections(), 'degIso.intersections');
    assertAllFinite(degIso.getLocalBounds(), 'degIso.bounds');

    // 3. StickCharacterRig coincident IK & zero-length walkAlongCurve
    const rig = new StickCharacterRig({
      ikTargets: { handR: { x: 0, y: 0 } },
    });
    rig.headLookAt({ x: rig.x, y: rig.y });
    const walkRes = rig.walkAlongCurve([{ x: 10, y: 20 }, { x: 10, y: 20 }], 0.5);
    assertAllFinite(walkRes, 'rig.walkAlongCurve');
    assertAllFinite(rig.getSocketWorldTransform('handR'), 'rig.socket');

    // 4. SpringRibbon jump singularity
    const ribbon = new SpringRibbon({
      anchor: (f) => ({ x: f > 5 ? 500 : 0, y: 0 }),
      durationInFrames: 20,
    });
    assertAllFinite(ribbon.getPointsAtFrame(10), 'ribbon.points');
    assertAllFinite(ribbon.getLocalBounds(10), 'ribbon.bounds');
  });

  it('verifies chaos-seek pixel-hash invariance (0->120->30->120), RenderGate media loading, HeadlessRenderer dedup, and VisualAuditor pass in real Headless Chrome', async () => {
    await withIsolatedTempWorkspace('fremion-w5m3-e2e-', async (dir, isolatedTmp, marker) => {
      const scenePath = path.join(dir, 'w5m3-showcase.mjs');
      await fs.writeFile(scenePath, buildShowcaseSceneSource(), 'utf8');

      const sceneDef = await loadSceneDefinition(scenePath);
      let harness = null;
      let cdp = null;
      try {
        harness = await startRenderHarnessServer({ sceneDef });
        cdp = await launchCdpBrowser({ width: sceneDef.width, height: sceneDef.height });
        await cdp.navigate(`${harness.baseUrl}/__render_harness.html`);

        const chromeInfo = await cdp.evaluate(async () => {
          const [{ Composition }, { Timeline }, { createTimelineAudioBridge }, { MultiPlaneMedia }, { RenderGate }, sceneMod] = await Promise.all([
            import('/src/core/composition.js'),
            import('/src/core/timeline.js'),
            import('/src/audio/offline-mixer.js'),
            import('/src/primitives/multi-plane-media.js'),
            import('/src/core/composition.js'),
            import('/__render_scene.js'),
          ]);

          const def = sceneMod.default ?? sceneMod;
          const tl = new Timeline({ fps: def.fps, duration: def.durationInFrames / def.fps });
          const comp = new Composition(def);
          const ctx = await comp.setup({}, {
            mathLayer: document.getElementById('fm-math-layer'),
            timeline: tl,
            audio: createTimelineAudioBridge(tl),
            readyOptions: { checkFonts: true, checkMedia: true },
          });
          if (document.fonts?.ready) await document.fonts.ready;

          const canvas = document.getElementById('fm-stage');
          const canvasCtx = canvas.getContext('2d');
          window.__w5m3RenderAt = async (f) => {
            comp.evaluate(f, ctx);
            ctx.stage.renderFrame(canvasCtx, f / comp.fps, { frame: f });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          };

          // Also verify HeadlessRenderer-style dynamic node detection & RenderGate loud failure in real Chrome
          const gateMissing = new RenderGate();
          const badMpm = new MultiPlaneMedia({
            id: 'chrome_bad_mpm',
            width: 200,
            height: 150,
            renderGate: gateMissing,
            planes: [{ id: 'bad', src: '/assets/archival/nonexistent-chrome-404.png', width: 200, height: 150 }],
          });
          let gateFailedLoudly = false;
          try {
            await gateMissing.waitForReady({ checkFonts: false, checkMedia: true });
          } catch {
            gateFailedLoudly = true;
          }

          return {
            scarfHash: globalThis.__w5m3ScarfHash,
            gateFailedLoudly,
            badId: badMpm.id,
          };
        });

        assert.match(chromeInfo.scarfHash, /^[0-9a-f]{16}$/);
        assert.equal(chromeInfo.gateFailedLoudly, true, 'MultiPlaneMedia must cancel RenderGate loudly in Chrome on 404 image');

        const captureAt = async (f) => {
          await cdp.evaluate((frame) => window.__w5m3RenderAt(frame), f);
          return cdp.captureScreenshot({ format: 'png', optimizeForSpeed: true });
        };

        const hash0 = sha256(await captureAt(0));
        const hash120Forward = sha256(await captureAt(120));
        const hash30Back = sha256(await captureAt(30));
        const hash120Return = sha256(await captureAt(120));

        assert.notEqual(hash0, hash120Forward, 'Frame 120 must visibly evolve from frame 0');
        assert.notEqual(hash30Back, hash120Forward, 'Frame 30 must differ from frame 120');
        assert.equal(
          hash120Forward,
          hash120Return,
          'Chaos seek (0 -> 120 -> 30 -> 120) must produce bit-identical SHA-256 pixel hash at frame 120',
        );
      } finally {
        if (cdp) await cdp.close();
        if (harness) await harness.close();
      }

      // Real Chrome VisualAuditor 2-Pass QA on the showcase scene
      const auditReport = await runVisualAudit(scenePath, {
        frames: [0, 60, 120],
      });
      const errorViolations = auditReport.violations.filter((v) => v.severity === 'error');
      assert.equal(
        auditReport.passed,
        true,
        `VisualAuditor must pass cleanly on W5-M3 showcase, got error violations: ${JSON.stringify(errorViolations, null, 2)}`,
      );
      assert.equal(errorViolations.filter((v) => v.rule === 'safe-margin').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'overlap').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'contrast').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'negative-space').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'clipping').length, 0);
      assert.equal(errorViolations.filter((v) => v.rule === 'accent-budget').length, 0);
      assert.ok(
        auditReport.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected negative space >= 0.60, got ${auditReport.metrics.minNegativeSpaceRatio}`,
      );

      const remainingEntries = await fs.readdir(isolatedTmp);
      const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-'));
      const leakedProcs = await findChromeProcsByMarker(marker);
      assert.deepEqual(leakedDirs, [], `Must not leak fremion-* temp directories: ${JSON.stringify(leakedDirs)}`);
      assert.deepEqual(leakedProcs, [], `Must not leak Chrome/Edge processes: ${JSON.stringify(leakedProcs)}`);
    });
  });

  it('verifies HeadlessRenderer isDynamicNode parity (bypasses dedup for dynamic W5-M3 nodes, deduplicates static MultiPlaneMedia)', async () => {
    await withIsolatedTempWorkspace('fremion-w5m3-dedup-', async (dir, isolatedTmp, marker) => {
      const dynPath = path.join(dir, 'w5m3-dynamic.mjs');
      await fs.writeFile(
        dynPath,
        `import { PALETTE, SpringRibbon, VectorField2D, FeatheredHalo, MultiPlaneMedia } from ${JSON.stringify(INDEX_URL)};
export const id = 'W5M3DynamicDedup';
export const width = 320;
export const height = 180;
export const fps = 30;
export const durationInFrames = 4;
export function setup(ctx) {
  ctx.stage.add(
    new SpringRibbon({ id: 'd_rib', anchor: { x: -80, y: -30 }, segments: 4, segmentLength: 8, durationInFrames: 4, color: PALETTE.accentAmber }),
    new VectorField2D({ id: 'd_vf', fn: (x, y) => ({ vx: x, vy: -y }), x: 70, y: 0, width: 100, height: 80, showParticleRibbons: true, particleCount: 8 }),
    new FeatheredHalo({ id: 'd_halo', x: -80, y: 30, radius: 24, pulseAmp: 0.2, pulseFreq: 1.5 }),
    new MultiPlaneMedia({ id: 'd_mpm', x: 0, y: 0, width: 80, height: 60, planes: [{ id: 'kb', width: 60, height: 40, kenBurns: true }] }),
  );
}
`,
        'utf8',
      );
      const dynRes = await renderSceneToMp4(dynPath, {
        outPath: path.join(dir, 'dyn.mp4'),
        dedupStaticFrames: true,
      });
      assert.equal(dynRes.stats.capturedFrames, 4);
      assert.equal(dynRes.stats.reusedFrames, 0);

      const staticPath = path.join(dir, 'w5m3-static.mjs');
      await fs.writeFile(
        staticPath,
        `import { PALETTE, MultiPlaneMedia, SmearWedge, FeatheredHalo } from ${JSON.stringify(INDEX_URL)};
export const id = 'W5M3StaticDedup';
export const width = 320;
export const height = 180;
export const fps = 30;
export const durationInFrames = 4;
export function setup(ctx) {
  ctx.stage.add(
    new MultiPlaneMedia({ id: 's_mpm', x: 0, y: 0, width: 120, height: 80, showBorder: true, borderColor: PALETTE.inkMuted, planes: [{ id: 'p0', width: 100, height: 60, depth: 1 }] }),
    new SmearWedge({ id: 's_wedge', center: { x: -70, y: 0 }, radiusInner: 8, radiusOuter: 20, startAngle: 0, endAngle: 0.6 }),
    new FeatheredHalo({ id: 's_halo', x: 70, y: 0, radius: 22, pulseAmp: 0, pulseFreq: 0 }),
  );
}
`,
        'utf8',
      );
      const staticRes = await renderSceneToMp4(staticPath, {
        outPath: path.join(dir, 'static.mp4'),
        dedupStaticFrames: true,
      });
      assert.equal(staticRes.stats.capturedFrames, 1);
      assert.equal(staticRes.stats.reusedFrames, 3);

      const remainingEntries = await fs.readdir(isolatedTmp);
      const leakedDirs = remainingEntries.filter((e) => e.startsWith('fremion-'));
      const leakedProcs = await findChromeProcsByMarker(marker);
      assert.deepEqual(leakedDirs, [], `Must not leak fremion-* temp directories: ${JSON.stringify(leakedDirs)}`);
      assert.deepEqual(leakedProcs, [], `Must not leak Chrome/Edge processes: ${JSON.stringify(leakedProcs)}`);
    });
  });

  it('verifies end-to-end world-prop sync, MultiPlaneMedia momentum, and CANVAS_TEXT_TYPES setup audit parity', async () => {
    const stage = new Stage({ grainOpacity: 0 });
    const tl = new Timeline({ fps: 60, duration: 4 });
    const sword = new VectorPath({
      id: 'int_sword_before',
      d: 'M 0 0 L 32 0',
      stroke: PALETTE.accentAmber,
      strokeWidth: 4,
      meta: { allowOverlap: true },
    });
    const rig = new StickCharacterRig({ id: 'int_rig_after', x: -450, y: 60 });
    const isoText = new Iso3D({
      id: 'int_iso_inside_mpm',
      shape: 'cylinder',
      size: 60,
      intersections: [
        {
          id: 'ix',
          kind: 'custom',
          samples: 10,
          color: PALETTE.accentAmber,
          sampleFn: (u) => ({ x: 30 * Math.cos(u * Math.PI), y: 15 * u, z: 30 * Math.sin(u * Math.PI) }),
        },
      ],
    });
    const mpm = new MultiPlaneMedia({
      id: 'int_mpm',
      x: 350,
      y: 0,
      width: 420,
      height: 320,
      planes: [{ id: 'iso_plane', node: isoText, depth: 0 }],
    });

    stage.add(sword, rig, mpm);
    rig.attachProp('handR', sword, { space: 'world' });
    const startSwordX = sword.x;
    tl.registerRoot(stage.root);
    tl.to(rig, { x: -50 }, { at: 0, duration: 4, ease: 'linear' });
    tl.to(isoText, { yaw: 1.0 }, { at: 0, duration: 4, ease: 'linear' });
    tl.bake();

    tl.evaluateFrame(120);
    assert.ok(Math.abs((sword.x - startSwordX) - 200) < 1e-3);
    assert.equal(isoText.getIntersections()[0].branches.length, 1);

    const geoRes = auditSceneGeometry(stage, tl, [0, 120, 240]);
    assert.equal(geoRes.passed, true, `Unexpected geometry violations: ${JSON.stringify(geoRes.violations)}`);
  });
});
