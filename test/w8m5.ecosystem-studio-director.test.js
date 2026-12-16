/**
 * W8-M5 / ADR-035 Verification Suite — Wave 8 Ecosystem Integration:
 * 1. ExcalidrawCodec W8 Round-Trip (ComplexPlane, MatrixNode, Viewport3D + 3D objects,
 *    NumberLine/UnitInterval, MathGraph/DiGraph, SampleSpace, GeometryKit, LinearTransformGrid v2,
 *    FourierEpicycles) -> generateSceneModule -> < 0.05px fidelity + auditSceneGeometry (0 errors).
 * 2. AI Director v5 STEM Manim Archetypes (4 new domain presets + 7 Manim shot archetypes)
 *    validated, compiled to ESM, and passing real Headless Chrome 2-pass runVisualAudit (0 errors).
 * 3. VisualAuditor parity (RiemannGroup wrapper export) + applySidecarsToScene camera3d contract.
 * 4. Real Headless Chrome Studio v6 E2E (ValueTracker Live Inspector, Viewport3D Orbital Gizmo +
 *    Undo/Redo + /api/sidecar persistence, AlwaysRedraw REACTIVE badge & ephemeral child protection).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PALETTE,
  Stage,
  Timeline,
  Composition,
  Signal,
  Computed,
  ValueTracker,
  AlwaysRedraw,
  TextNode,
  MathExpr,
  VectorPath,
  RiemannGroup,
  ComplexPlane,
  COMPLEX_MAPS,
  MatrixNode,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  Vector3D,
  Plane3D,
  TangentPlane3D,
  LinearTransform3D,
  ParametricSurface3D,
  ParametricCurve3D,
  Polyhedron3D,
  NumberLine,
  UnitInterval,
  MathGraph,
  DiGraph,
  SampleSpace,
  Angle,
  RightAngle,
  ArcBetweenPoints,
  Sector,
  Annulus,
  RegularPolygon,
  StarPolygon,
  DashedLine,
  BraceBetweenPoints,
  LinearTransformGrid,
  FourierEpicycles,
  sceneToExcalidraw,
  excalidrawToSceneSpec,
  generateSceneModule,
  ExcalidrawCodecError,
  DOMAIN_PRESETS,
  MANIM_SHOT_ARCHETYPES,
  validateDirectorBrief,
  briefToExcalidraw,
  briefToSceneBlueprint,
  briefToSceneModule,
  DirectorValidationError,
  auditSceneGeometry,
  runVisualAudit,
  applySidecarsToScene,
  moveCamera,
} from '../src/index.js';
import { startStudioServer, validateLayoutSidecar, applyLayoutSidecar } from '../src/studio/server.js';
import { renderSceneThumbnail } from '../src/render/headless-renderer.js';
import { withCdpBrowser } from '../src/render/cdp-client.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_FILE_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function importTempSceneModule(code, label) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `fremion-w8m5-${label}-`));
  const filePath = path.join(dir, 'scene.mjs');
  await fs.writeFile(filePath, code, 'utf8');
  const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
  return {
    dir,
    filePath,
    mod,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}),
  };
}

function collectNodesById(root) {
  const map = new Map();
  const walk = (n) => {
    if (!n) return;
    if (n.id && n.id !== 'stage_root' && n.id !== 'stage_hud') {
      map.set(n.id, n);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch);
    }
  };
  walk(root);
  return map;
}

describe('W8-M5 Part 1 — ExcalidrawCodec Wave 8 Round-Trip', () => {
  it('round-trips all Wave 8 primitives through sceneToExcalidraw -> excalidrawToSceneSpec -> generateSceneModule with < 0.05px fidelity and determinism', async () => {
    const stage = new Stage({ width: 1920, height: 1080, backgroundColor: PALETTE.bg });
    const timeline = new Timeline({ fps: 60, seed: 42, duration: 4 });

    const cplane = new ComplexPlane({
      id: 'w8_cplane',
      x: -560,
      y: -260,
      width: 340,
      height: 240,
      xRange: [-3, 3, 1],
      yRange: [-2, 2, 1],
      complexMapFn: COMPLEX_MAPS.square,
      mapProgress: 0.65,
      showPolarGrid: true,
      imaginarySymbol: 'i',
      xLabel: 'Re(z)',
      yLabel: 'Im(z)',
    });

    const mat = new MatrixNode({
      id: 'w8_matrix',
      x: 0,
      y: -270,
      rows: [[2, -1, 4], [1, 3, 7]],
      bracketType: 'square',
      augmentedCol: 2,
      rowLabels: ['r₁', 'r₂'],
      colLabels: ['x', 'y', 'b'],
      cellWidth: 68,
      cellHeight: 46,
      fontSize: 22,
      color: PALETTE.ink,
      bracketColor: PALETTE.accentAmber,
      precision: 1,
    });

    const cam3d = new Camera3D({
      phi: 1.08,
      theta: -0.62,
      gamma: 0.04,
      distance: 11.5,
      focalLength: 10.5,
      zoom: 1.12,
      scalePx: 54,
      projection: 'perspective',
      target: [0.1, -0.1, 0],
      ambientRotationRate: 0.15,
    });
    const vp3d = new Viewport3D({
      id: 'w8_viewport3d',
      x: 540,
      y: -250,
      width: 360,
      height: 240,
      clipViewport: true,
      camera3d: cam3d,
    });
    vp3d.add3D(new ThreeDAxes({
      xRange: [-2.5, 2.5, 1],
      yRange: [-2.5, 2.5, 1],
      zRange: [-2, 2, 1],
      showAxisLabels: true,
    }));
    vp3d.add3D(new Vector3D({
      start: [0, 0, 0],
      end: [1.5, 1.2, 1.4],
      color: PALETTE.accentAmber,
    }));
    vp3d.add3D(new Plane3D({
      point: [0, 0, -0.4],
      normal: [0, 0, 1],
      uRange: [-2, 2],
      vRange: [-2, 2],
    }));
    vp3d.add3D(new LinearTransform3D({
      matrix: [[1.2, 0.2, 0], [0, 1, 0.1], [0, 0, 0.9]],
      progress: 0.5,
      showBasisVectors: true,
    }));
    vp3d.add3D(new ParametricSurface3D({
      preset: 'saddle',
      uRange: [-1.5, 1.5],
      vRange: [-1.5, 1.5],
      uSegments: 10,
      vSegments: 10,
      colorMode: 'height',
    }));
    vp3d.add3D(new ParametricCurve3D({
      preset: 'helix',
      tRange: [0, 6.28],
      samples: 40,
      stroke: PALETTE.accentSlate,
    }));
    vp3d.add3D(new Polyhedron3D({
      preset: 'icosahedron',
      radius: 1.05,
      center: [0, 0, 0.4],
      fill: PALETTE.accentSlate,
    }));

    const numLine = new NumberLine({
      id: 'w8_numline',
      x: -560,
      y: 20,
      xRange: [-4, 4, 1],
      length: 340,
      angle: 0,
      scale: 'linear',
      includeTicks: true,
      includeNumbers: true,
      includeTip: true,
      decimalPlaces: 1,
    });

    const unitInt = new UnitInterval({
      id: 'w8_unitint',
      x: -560,
      y: 130,
      length: 300,
      decimalPlaces: 2,
    });

    const mGraph = new MathGraph({
      id: 'w8_mathgraph',
      x: -110,
      y: 60,
      vertices: ['A', 'B', 'C', 'D'],
      edges: [['A', 'B', 2], ['B', 'C', 3], ['C', 'D', 1], ['D', 'A', 4]],
      layout: 'circular',
      seed: 101,
      width: 240,
      height: 180,
      showLabels: true,
      showWeights: true,
    });

    const diGraph = new DiGraph({
      id: 'w8_digraph',
      x: 200,
      y: 60,
      vertices: ['S', 'T', 'U'],
      edges: [['S', 'T', 5], ['T', 'U', 2], ['S', 'U', 9]],
      layout: 'spring',
      seed: 202,
      width: 220,
      height: 170,
      showLabels: true,
      showWeights: true,
    });

    const sampleSpace = new SampleSpace({
      id: 'w8_samplespace',
      x: 560,
      y: 60,
      width: 280,
      height: 180,
      title: 'P(A ∩ B)',
      topLabels: ['A', '¬A'],
      leftLabels: ['B|A', '¬B|A'],
      showPercentages: true,
    });
    sampleSpace.divideHorizontally([0.4, 0.6], {
      colors: [PALETTE.accentAmber, PALETTE.accentSlate],
      labels: ['P(A)', 'P(¬A)'],
    });
    sampleSpace.subdivide(0, 'x', [0.7, 0.3], {
      colors: [PALETTE.accentAmber, PALETTE.inkMuted],
      labels: ['P(B|A)', 'P(¬B|A)'],
    });

    const ltGrid = new LinearTransformGrid({
      id: 'w8_ltgrid',
      x: -560,
      y: 300,
      width: 260,
      height: 180,
      matrices: [[1, 0, 0, 1], [1.4, 0.5, -0.2, 1.1]],
      interpolation: 'polar',
      progress: 0.6,
      showEigenvectors: true,
      showDeterminantArea: true,
      showDeterminantLabel: true,
    });

    const fourierPts = [];
    for (let k = 0; k < 32; k++) {
      const a = (Math.PI * 2 * k) / 32;
      const r = 55 + 22 * Math.cos(3 * a);
      fourierPts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }
    const fourier = new FourierEpicycles({
      id: 'w8_fourier',
      x: -240,
      y: 300,
      points: fourierPts,
      maxHarmonics: 12,
      numHarmonics: 8,
      progress: 0.75,
    });

    const geomNodes = [
      new Angle({ id: 'w8_angle', x: -30, y: 290, vertex: [0, 0], p1: [60, 0], p2: [36, -48], radius: 34, label: 'θ' }),
      new RightAngle({ id: 'w8_rangle', x: 90, y: 290, vertex: [0, 0], p1: [52, 0], p2: [0, -52], length: 18 }),
      new ArcBetweenPoints({ id: 'w8_arc', x: 190, y: 290, start: [-30, 15], end: [30, -15], angle: 0.8 }),
      new Sector({ id: 'w8_sector', x: 300, y: 290, outerRadius: 42, startAngle: 0, angle: 1.4 }),
      new Annulus({ id: 'w8_annulus', x: 410, y: 290, innerRadius: 18, outerRadius: 40 }),
      new RegularPolygon({ id: 'w8_regpoly', x: 520, y: 290, n: 6, radius: 38 }),
      new StarPolygon({ id: 'w8_star', x: 630, y: 290, n: 5, outerRadius: 40, innerRadius: 18 }),
      new DashedLine({ id: 'w8_dashed', x: 100, y: 375, start: [-60, 0], end: [60, 0], dashLength: 10, dashedRatio: 0.6 }),
      new BraceBetweenPoints({ id: 'w8_brace', x: 320, y: 375, p1: [-60, 0], p2: [60, 0], label: 'L' }),
    ];

    stage.add(cplane, mat, vp3d, numLine, unitInt, mGraph, diGraph, sampleSpace, ltGrid, fourier, ...geomNodes);

    const exDoc1 = sceneToExcalidraw(stage, timeline, { includeMeta: true });
    const exDoc1Again = sceneToExcalidraw(stage, timeline, { includeMeta: true });
    assert.deepEqual(exDoc1, exDoc1Again, 'sceneToExcalidraw must be strictly deterministic');

    const spec = excalidrawToSceneSpec(exDoc1);
    const code = generateSceneModule(spec, {
      importFrom: INDEX_FILE_URL,
      durationInFrames: 120,
      fps: 60,
    });

    const loaded = await importTempSceneModule(code, 'codec-all-w8');
    try {
      const def = loaded.mod.default ?? loaded.mod;
      const comp = await Composition.fromScene({
        ...def,
        id: 'w8_roundtrip_scene',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 120,
      });
      const ctx = await comp.setup();
      comp.evaluate(30, ctx);

      const rtNodes = collectNodesById(ctx.stage.root);
      const origNodes = collectNodesById(stage.root);

      for (const [id, orig] of origNodes.entries()) {
        const rt = rtNodes.get(id);
        assert.ok(rt, `Missing round-tripped Wave 8 node "${id}"`);
        assert.equal(rt.constructor.name, orig.constructor.name, `Type mismatch for "${id}"`);
        assert.ok(
          Math.abs(rt.x - orig.x) < 0.05,
          `X fidelity > 0.05px for ${id}: orig=${orig.x}, rt=${rt.x}`,
        );
        assert.ok(
          Math.abs(rt.y - orig.y) < 0.05,
          `Y fidelity > 0.05px for ${id}: orig=${orig.y}, rt=${rt.y}`,
        );
      }

      // Spot-check deep Wave 8 properties preserved across round-trip
      const rtCp = rtNodes.get('w8_cplane');
      assert.equal(rtCp.showPolarGrid, true);
      assert.equal(rtCp.mapProgress, 0.65);
      assert.equal(rtCp.xLabel, 'Re(z)');

      const rtMat = rtNodes.get('w8_matrix');
      assert.deepEqual(rtMat.rows, [[2, -1, 4], [1, 3, 7]]);
      assert.equal(rtMat.augmentedCol, 2);
      assert.deepEqual(rtMat.rowLabels, ['r₁', 'r₂']);

      const rtVp = rtNodes.get('w8_viewport3d');
      assert.equal(rtVp.objects3d.length, 7, 'Viewport3D must round-trip all 7 declarative 3D objects');
      assert.ok(Math.abs(rtVp.camera3d.phi - 1.08) < 1e-3);
      assert.ok(Math.abs(rtVp.camera3d.theta - (-0.62)) < 1e-3);
      assert.ok(Math.abs(rtVp.camera3d.zoom - 1.12) < 1e-3);

      const rtNl = rtNodes.get('w8_numline');
      assert.equal(rtNl.axisScale, 'linear');
      assert.equal(rtNl.decimalPlaces, 1);

      const rtMg = rtNodes.get('w8_mathgraph');
      assert.equal(rtMg.vertices.length, 4);
      assert.equal(rtMg.edges.length, 4);

      const rtDg = rtNodes.get('w8_digraph');
      assert.equal(rtDg.vertices.length, 3);
      assert.equal(rtDg.edges.length, 3);

      const rtSs = rtNodes.get('w8_samplespace');
      assert.equal(rtSs.tree.children.length, 2);
      assert.equal(rtSs.tree.children[0].children.length, 2);

      const rtLt = rtNodes.get('w8_ltgrid');
      assert.equal(rtLt.interpolation, 'polar');
      assert.equal(rtLt.showEigenvectors, true);
      assert.equal(rtLt.showDeterminantArea, true);
    } finally {
      await loaded.cleanup();
    }
  });

  it('generated Wave 8 round-trip scene passes auditSceneGeometry with 0 errors', async () => {
    const stage = new Stage({ width: 1920, height: 1080, backgroundColor: PALETTE.bg });
    const timeline = new Timeline({ fps: 60, seed: 99, duration: 3 });

    const title = new TextNode({
      id: 'rt_title',
      text: 'Không gian phức & Ma trận biến đổi',
      x: 0,
      y: -360,
      fontSize: 44,
      fontWeight: 700,
      align: 'center',
      color: PALETTE.inkPure,
    });
    const cp = new ComplexPlane({
      id: 'rt_cp',
      x: -360,
      y: 40,
      width: 520,
      height: 380,
      xRange: [-3, 3, 1],
      yRange: [-2, 2, 1],
      complexMapFn: COMPLEX_MAPS.square,
      mapProgress: 0.7,
    });
    const m = new MatrixNode({
      id: 'rt_mat',
      x: 340,
      y: 40,
      rows: [[1.5, -0.4], [0.3, 1.2]],
      bracketType: 'square',
      color: PALETTE.ink,
      bracketColor: PALETTE.accentAmber,
    });

    stage.add(title, cp, m);
    const exDoc = sceneToExcalidraw(stage, timeline, { includeMeta: true });
    const spec = excalidrawToSceneSpec(exDoc);
    const code = generateSceneModule(spec, {
      importFrom: INDEX_FILE_URL,
      durationInFrames: 120,
      fps: 60,
    });

    const loaded = await importTempSceneModule(code, 'codec-audit');
    try {
      const def = loaded.mod.default ?? loaded.mod;
      const comp = await Composition.fromScene({
        ...def,
        id: 'w8_rt_clean',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 120,
      });
      const ctx = await comp.setup();
      comp.evaluate(30, ctx);
      const geo = auditSceneGeometry(ctx.stage, ctx.timeline, [30]);
      const geoErrors = (geo.violations || []).filter((v) => v.severity === 'error');
      assert.equal(geo.passed, true, `Expected 0 geometry errors, got: ${JSON.stringify(geoErrors)}`);
      assert.equal(geoErrors.length, 0);
    } finally {
      await loaded.cleanup();
    }
  });
});

describe('W8-M5 Part 2 — AI Director v5 STEM Manim Presets & Archetypes (Real Headless Chrome 2-Pass Audit)', () => {
  it('exposes all 4 new STEM Manim domain presets and 7 Manim shot archetypes while validating loudly', () => {
    for (const key of ['linear-algebra-3b1b', 'complex-analysis', 'calculus-3d', 'graph-probability']) {
      assert.ok(DOMAIN_PRESETS[key], `Missing DOMAIN_PRESETS["${key}"]`);
    }
    for (const key of ['stem', 'history', 'finance', 'cs', 'editorial']) {
      assert.ok(DOMAIN_PRESETS[key], `Existing preset "${key}" must remain intact`);
    }
    assert.deepEqual([...MANIM_SHOT_ARCHETYPES], [
      'manim_linear_transform',
      'manim_complex_map',
      'manim_surface_3d',
      'manim_polyhedron_3d',
      'manim_graph_algo',
      'manim_bayes_space',
      'manim_fourier_taylor',
    ]);

    assert.throws(
      () => validateDirectorBrief({
        id: 'bad_arch_brief',
        title: 'Bad Archetype',
        hookParadox: 'Why does a bad archetype fail loudly?',
        fps: 60,
        width: 1920,
        height: 1080,
        domain: 'linear-algebra-3b1b',
        accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
        beats: [{ id: 'b1', start: 0, end: 2, archetype: 'manim_nonexistent_magic', narration: 'Test', sfx: ['whoosh'] }],
      }),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].archetype',
    );

    // Unknown manim.* parameters and contradictory graph flags must throw loudly (Zero Silent Fallbacks)
    const baseBrief = (manim, archetype = 'manim_graph_algo') => ({
      id: 'bad_manim_param',
      title: 'Bad Manim Param',
      hookParadox: 'Why must unknown parameters fail loudly?',
      fps: 60,
      width: 1920,
      height: 1080,
      domain: 'graph-probability',
      accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
      beats: [{ id: 'b1', start: 0, end: 2, archetype, narration: 'Test', sfx: ['tick'], manim }],
    });
    assert.throws(
      () => validateDirectorBrief(baseBrief({ complexMap: 'invalid_map' }, 'manim_complex_map')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.complexMap',
    );
    assert.throws(
      () => validateDirectorBrief(baseBrief({ surfacePreset: 'invalid_surf' }, 'manim_surface_3d')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.surfacePreset',
    );
    assert.throws(
      () => validateDirectorBrief(baseBrief({ polyhedronPreset: 'invalid_poly' }, 'manim_polyhedron_3d')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.polyhedronPreset',
    );
    assert.throws(
      () => validateDirectorBrief(baseBrief({ algo: 'invalid_algo' }, 'manim_graph_algo')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.algo',
    );
    assert.throws(
      () => validateDirectorBrief(baseBrief({ algo: 'mst', directed: true }, 'manim_graph_algo')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.directed',
    );
    assert.throws(
      () => validateDirectorBrief(baseBrief({ algo: 'topo', directed: false }, 'manim_graph_algo')),
      (err) => err instanceof DirectorValidationError && err.field === 'beats[0].manim.directed',
    );

    // ExcalidrawCodec animateTraversal must reject unknown algorithm loudly
    assert.throws(
      () => generateSceneModule({
        id: 'bad_codec_algo',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 60,
        nodes: [{
          id: 'g1',
          nodeType: 'MathGraph',
          x: 0,
          y: 0,
          props: { vertices: ['A', 'B'], edges: [{ from: 'A', to: 'B', weight: 1 }] },
          fremion: { animateTraversal: { algo: 'unknown_algo', start: 'A' } },
        }],
      }, { importFrom: INDEX_FILE_URL }),
      ExcalidrawCodecError,
    );

    // ValueTracker min/max/step bounds validation
    assert.throws(() => new ValueTracker(1, { min: 5, max: 5 }), RangeError);
    assert.throws(() => new ValueTracker(1, { min: 5, max: 2 }), RangeError);
    assert.throws(() => new ValueTracker(1, { step: 0 }), RangeError);
    assert.throws(() => new ValueTracker(1, { step: -0.5 }), RangeError);
    assert.throws(() => new ValueTracker(1, { min: Number.NaN }), RangeError);
    const bounded = new ValueTracker(2, { name: 'bounded_vt', min: 0, max: 10, step: 0.25, meta: { unit: 'rad' } });
    assert.equal(bounded.min, 0);
    assert.equal(bounded.max, 10);
    assert.equal(bounded.step, 0.25);
    assert.deepEqual(bounded.meta, { unit: 'rad' });
  });

  it('compiles manim_graph_algo with undirected MST and greedyColoring cleanly without crashing', async () => {
    for (const algo of ['mst', 'greedyColoring']) {
      const code = briefToSceneModule({
        id: `w8m5_graph_${algo}`,
        title: `Graph ${algo}`,
        hookParadox: 'How does graph traversal highlight structure?',
        fps: 60,
        width: 1920,
        height: 1080,
        domain: 'graph-probability',
        accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
        beats: [{ id: 'b_g', start: 0, end: 3, archetype: 'manim_graph_algo', narration: 'Test', sfx: ['tick'], manim: { algo } }],
      }, { importFrom: INDEX_FILE_URL });
      assert.ok(code.includes('.animateTraversal(timeline,'), `${algo} must emit animateTraversal call`);
      if (algo === 'mst') {
        assert.ok(code.includes('new MathGraph('), 'mst must emit undirected MathGraph');
        assert.ok(code.includes('.runMst()'), 'mst must invoke runMst()');
      } else {
        assert.ok(code.includes('.runGreedyColoring()'), 'greedyColoring must invoke runGreedyColoring()');
      }
      const loaded = await importTempSceneModule(code, `graph-${algo}`);
      try {
        const def = loaded.mod.default ?? loaded.mod;
        const comp = await Composition.fromScene({ ...def });
        const ctx = await comp.setup();
        comp.evaluate(90, ctx);
        const nodes = collectNodesById(ctx.stage.root);
        const gNode = nodes.get('b_g_graph');
        assert.ok(gNode, `Expected graph node for ${algo}`);
        if (algo === 'mst') {
          assert.equal(gNode.directed, false, 'MST graph must be undirected');
        }
      } finally {
        await loaded.cleanup();
      }
    }
  });

  it('compiles all 4 STEM Manim domain presets and all 7 Manim archetypes and passes real Headless Chrome 2-pass runVisualAudit with 0 errors', async () => {
    const briefs = [
      {
        label: 'linear-algebra-3b1b',
        brief: {
          id: 'w8m5_linear_algebra',
          title: 'Biến đổi tuyến tính & Định thức',
          hookParadox: 'Tại sao định thức âm lại lật ngược cả không gian hai chiều?',
          language: 'vi',
          fps: 60,
          width: 1920,
          height: 1080,
          domain: 'linear-algebra-3b1b',
          accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
          beats: [
            {
              id: 'b_lt',
              start: 0,
              end: 3.5,
              archetype: 'manim_linear_transform',
              narration: 'Ma trận A biến đổi lưới tọa độ và giữ phương véctơ riêng.',
              sfx: ['whoosh'],
            },
          ],
        },
      },
      {
        label: 'complex-analysis',
        brief: {
          id: 'w8m5_complex_analysis',
          title: 'Ánh xạ bảo giác trên mặt phẳng phức',
          hookParadox: 'Làm sao hàm bình phương bẻ cong lưới mà vẫn giữ nguyên mọi góc vuông?',
          language: 'vi',
          fps: 60,
          width: 1920,
          height: 1080,
          domain: 'complex-analysis',
          accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
          beats: [
            {
              id: 'b_cm',
              start: 0,
              end: 3.5,
              archetype: 'manim_complex_map',
              narration: 'Mọi góc vuông giữa đường lưới được bảo toàn cục bộ.',
              sfx: ['whoosh'],
              manim: { complexMap: 'square' },
            },
          ],
        },
      },
      {
        label: 'calculus-3d',
        brief: {
          id: 'w8m5_calculus_3d',
          title: 'Giải tích nhiều biến trong không gian 3D',
          hookParadox: 'Tại sao điểm yên ngựa vừa là cực đại vừa là cực tiểu theo hai hướng khác nhau?',
          language: 'vi',
          fps: 60,
          width: 1920,
          height: 1080,
          domain: 'calculus-3d',
          accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
          beats: [
            {
              id: 'b_s3d',
              start: 0,
              end: 3.0,
              archetype: 'manim_surface_3d',
              narration: 'Mặt cong tham số cùng mặt phẳng tiếp tuyến tại gốc tọa độ.',
              sfx: ['whoosh'],
              manim: { surfacePreset: 'saddle' },
            },
            {
              id: 'b_p3d',
              start: 3.0,
              end: 6.0,
              archetype: 'manim_polyhedron_3d',
              narration: 'Hình nhị thập diện đều xoay mượt quanh trục z.',
              sfx: ['chime'],
              manim: { polyhedronPreset: 'icosahedron' },
            },
          ],
        },
      },
      {
        label: 'graph-probability-and-fourier',
        brief: {
          id: 'w8m5_graph_prob_fourier',
          title: 'Đồ thị, Bayes & Chuỗi Fourier',
          hookParadox: 'Ba lĩnh vực rời rạc, xác suất và giải tích liên kết bằng hình học như thế nào?',
          language: 'vi',
          fps: 60,
          width: 1920,
          height: 1080,
          domain: 'graph-probability',
          accentBudget: [PALETTE.accentAmber, PALETTE.accentSlate],
          beats: [
            {
              id: 'b_graph',
              start: 0,
              end: 3.0,
              archetype: 'manim_graph_algo',
              narration: 'Thuật toán Dijkstra đồng bộ trực tiếp với ma trận trọng số.',
              sfx: ['tick'],
            },
            {
              id: 'b_bayes',
              start: 3.0,
              end: 6.0,
              archetype: 'manim_bayes_space',
              narration: 'Chia diện tích hình chữ nhật để thấy ngay định lý Bayes.',
              sfx: ['whoosh'],
            },
            {
              id: 'b_fourier',
              start: 6.0,
              end: 9.0,
              archetype: 'manim_fourier_taylor',
              narration: 'Tổng các điều hòa bậc lẻ tái tạo sóng vuông mượt mà.',
              sfx: ['chime'],
            },
          ],
        },
      },
    ];

    for (const { label, brief } of briefs) {
      const exDoc = briefToExcalidraw(brief);
      assert.ok(exDoc.elements.length > 0, `Expected elements for ${label}`);
      const bp = briefToSceneBlueprint(brief);
      assert.ok(bp.nodes.length > 0, `Expected blueprint nodes for ${label}`);

      const code = briefToSceneModule(brief, {
        importFrom: INDEX_FILE_URL,
      });
      assert.equal(/\bGeorgia\b/i.test(code), false, `${label}: generated ESM must never contain Georgia`);

      const loaded = await importTempSceneModule(code, `dirv5-${label}`);
      try {
        const beatFrames = brief.beats.map((b) => Math.round(((b.start + b.end) * 0.5) * brief.fps));
        const audit = await runVisualAudit(loaded.filePath, {
          frames: beatFrames,
          enablePixelAudit: true,
        });
        const auditErrors = (audit.violations || []).filter((v) => v.severity === 'error');
        assert.equal(
          audit.passed,
          true,
          `Director v5 "${label}" failed 2-pass VisualAudit: ${JSON.stringify(auditErrors, null, 2)}`,
        );
        assert.equal(auditErrors.length, 0);
      } finally {
        await loaded.cleanup();
      }
    }
  });
});

describe('W8-M5 Part 3 — VisualAuditor Parity & applySidecarsToScene camera3d Contract', () => {
  it('supports RiemannGroup in buildSceneObjectWrapperSource (runVisualAudit on scene object)', async () => {
    const sceneObj = {
      id: 'w8m5_riemann_parity',
      width: 1920,
      height: 1080,
      fps: 60,
      durationInFrames: 60,
      setup({ stage }) {
        const rg = new RiemannGroup({ id: 'rg_parity', x: 0, y: 0 });
        rg.add(new TextNode({
          id: 'rg_label',
          text: 'Tổng Riemann chuẩn xác',
          x: 0,
          y: -120,
          fontSize: 42,
          align: 'center',
          color: PALETTE.inkPure,
        }));
        stage.add(rg);
      },
    };
    const audit = await runVisualAudit(sceneObj, {
      frames: [15],
      enablePixelAudit: true,
    });
    assert.equal(audit.passed, true, `RiemannGroup scene object audit failed: ${JSON.stringify(audit.errors)}`);
  });

  it('applySidecarsToScene validates and applies camera3d overrides cleanly', async () => {
    const stage = new Stage({ width: 1920, height: 1080 });
    const timeline = new Timeline({ fps: 60, seed: 7, duration: 2 });
    const vp = new Viewport3D({
      id: 'vp_sidecar_test',
      x: 0,
      y: 0,
      width: 600,
      height: 400,
      camera3d: new Camera3D({ phi: 1.1, theta: -0.7, gamma: 0, zoom: 1, distance: 12 }),
    });
    stage.add(vp);

    applySidecarsToScene(stage, timeline, {
      layout: {
        version: 1,
        nodes: {
          vp_sidecar_test: {
            x: 42,
            camera3d: { phi: 0.85, theta: 0.45, gamma: 0.1, zoom: 1.35, distance: 10.5 },
          },
        },
        waypoints: {},
      },
    });

    assert.equal(vp.x, 42);
    assert.equal(vp.camera3d.phi, 0.85);
    assert.equal(vp.camera3d.theta, 0.45);
    assert.equal(vp.camera3d.gamma, 0.1);
    assert.equal(vp.camera3d.zoom, 1.35);
    assert.equal(vp.camera3d.distance, 10.5);

    assert.throws(
      () => applySidecarsToScene(stage, timeline, {
        layout: {
          version: 1,
          nodes: { vp_sidecar_test: { camera3d: { zoom: -2 } } },
        },
      }),
      RangeError,
    );
  });
});

describe('W8-M5 Part 4 — Browser Studio v6 E2E (ValueTracker + AlwaysRedraw + Viewport3D Orbital Gizmo)', () => {
  it('enforces Studio v6 UI hygiene (zero Math.random, Date.now, Georgia, external URLs)', async () => {
    const uiFiles = [
      'src/studio/ui/index.html',
      'src/studio/ui/studio.css',
      'src/studio/ui/studio.js',
      'src/studio/ui/stage-gizmo.js',
    ];
    for (const rel of uiFiles) {
      const content = await fs.readFile(path.join(REPO_ROOT, rel), 'utf8');
      assert.equal(/\bMath\.random\s*\(/.test(content), false, `${rel} must not use Math.random()`);
      assert.equal(/\bDate\.now\s*\(/.test(content), false, `${rel} must not use Date.now()`);
      assert.equal(/\bGeorgia\b/i.test(content), false, `${rel} must not reference Georgia`);
      assert.equal(/https?:\/\//i.test(content), false, `${rel} must not contain external http(s) URLs`);
    }
  });

  it('drives ValueTracker live inspector, AlwaysRedraw REACTIVE badge, and Viewport3D Orbital Gizmo + Undo/Redo + sidecar persistence in real Headless Chrome CDP', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w8m5-studio-v6-'));
    const scenePath = path.join(tmpDir, 'manim-studio-v6.scene.js');
    const sidecarPath = path.join(tmpDir, 'manim-studio-v6.scene.layout.json');

    const sceneCode = `
import {
  PALETTE,
  ValueTracker,
  AlwaysRedraw,
  TextNode,
  MathExpr,
  VectorPath,
  Camera3D,
  Viewport3D,
  ThreeDAxes,
  ParametricSurface3D,
  Polyhedron3D,
} from ${JSON.stringify(INDEX_FILE_URL)};

export default {
  id: 'w8m5_studio_v6_manim',
  width: 1920,
  height: 1080,
  fps: 60,
  durationInFrames: 180,
  setup({ stage, timeline }) {
    const title = new TextNode({
      id: 'scene_heading',
      text: 'Fremion Studio v6 — Manim Interactive Workbench',
      x: 0,
      y: -410,
      fontSize: 40,
      fontWeight: 700,
      align: 'center',
      color: PALETTE.inkPure,
    });

    const freqTracker = new ValueTracker(1.5, { name: 'freq_k', min: 0.5, max: 5, step: 0.1 });
    const ampTracker = new ValueTracker(60, { name: 'amp_a', min: 20, max: 140, step: 5 });
    stage.registerTracker('freq_k', freqTracker);

    timeline.to(freqTracker, { value: 3.5 }, { at: 0, duration: 2.5, ease: 'power3.inOut' });
    timeline.to(ampTracker, { value: 110 }, { at: 0, duration: 2.5, ease: 'power3.inOut' });

    const liveWave = new AlwaysRedraw({
      id: 'live_wave_readout',
      x: -440,
      y: 20,
      keyFn: () => \`\${freqTracker.getValue().toFixed(2)}|\${ampTracker.getValue().toFixed(1)}\`,
      builder: () => {
        const k = freqTracker.getValue();
        const a = ampTracker.getValue();
        const pts = [];
        for (let i = 0; i <= 48; i++) {
          const u = -240 + (480 * i) / 48;
          const v = -Math.sin((i / 48) * Math.PI * 2 * k) * a;
          pts.push({ x: u, y: v });
        }
        const curve = VectorPath.fromPoints(pts, {
          id: 'ephemeral_wave_curve',
          stroke: PALETTE.accentAmber,
          strokeWidth: 3.5,
        });
        const badge = new MathExpr({
          id: 'ephemeral_wave_math',
          latex: \`y(x) = \${a.toFixed(0)} \\\\sin(\${k.toFixed(2)} x)\`,
          x: 0,
          y: -175,
          fontSize: 30,
          color: PALETTE.inkPure,
        });
        return [curve, badge];
      },
    });

    const vp = new Viewport3D({
      id: 'vp_surface',
      x: 420,
      y: 30,
      width: 680,
      height: 500,
      clipViewport: true,
      camera3d: new Camera3D({
        phi: 1.12,
        theta: -0.78,
        gamma: 0,
        distance: 11.5,
        zoom: 1.05,
        scalePx: 62,
      }),
    });
    vp.add3D(new ThreeDAxes({
      xRange: [-2.6, 2.6, 1],
      yRange: [-2.6, 2.6, 1],
      zRange: [-2, 2, 1],
      showAxisLabels: true,
    }));
    vp.add3D(new ParametricSurface3D({
      preset: 'saddle',
      uRange: [-1.8, 1.8],
      vRange: [-1.8, 1.8],
      uSegments: 16,
      vSegments: 16,
      colorMode: 'height',
      lowColor: PALETTE.accentSlate,
      highColor: PALETTE.accentAmber,
    }));
    vp.add3D(new Polyhedron3D({
      preset: 'icosahedron',
      radius: 0.72,
      center: [0, 0, 1.35],
      fill: PALETTE.accentAmber,
    }));

    stage.add(title, liveWave, vp);
    return { trackers: { freq_k: freqTracker, amp_a: ampTracker } };
  },
};
`;
    await fs.writeFile(scenePath, sceneCode, 'utf8');

    const studio = await startStudioServer(scenePath, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);

        // Wait for Studio v6 ready + tracker panel + reactive badge
        const ready = await (async () => {
          for (let i = 0; i < 80; i++) {
            const snap = await cdp.evaluate(() => {
              if (document.documentElement.dataset.fmReady !== 'true') return null;
              const cards = document.querySelectorAll('#fm-tracker-panel .fm-tracker-card');
              const reactiveRow = document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="live_wave_readout"]');
              const vpRow = document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="vp_surface"]');
              if (cards.length < 2 || !reactiveRow || !vpRow) return null;
              return {
                trackerCount: cards.length,
                trackerNames: [...cards].map((c) => c.dataset.trackerName),
                hasReactiveBadge: Boolean(reactiveRow.querySelector('.fm-badge-reactive')),
                reactiveBadgeText: reactiveRow.querySelector('.fm-badge-reactive')?.textContent || '',
                reactiveMeta: reactiveRow.querySelector('.fm-bound-meta')?.textContent || '',
              };
            });
            if (snap) return snap;
            await sleep(150);
          }
          return null;
        })();

        assert.ok(ready, 'Studio v6 did not become ready with ValueTracker panel & AlwaysRedraw badge');
        assert.equal(ready.trackerCount, 2, `Expected 2 discovered trackers, got ${ready.trackerCount}`);
        assert.ok(ready.trackerNames.includes('freq_k'));
        assert.ok(ready.trackerNames.includes('amp_a'));
        assert.equal(ready.hasReactiveBadge, true, 'AlwaysRedraw row must render .fm-badge-reactive');
        assert.equal(ready.reactiveBadgeText, 'REACTIVE');
        assert.match(ready.reactiveMeta, /children:2/);
        assert.match(ready.reactiveMeta, /key:cached/);

        // 1. Ephemeral child protection: clicking an AlwaysRedraw child routes to AlwaysRedraw parent
        const routed = await cdp.evaluate(async () => {
          const childRow = document.querySelector('#bounds-inspector .fm-bound-row[data-ar-parent="live_wave_readout"]');
          if (!childRow) return { found: false };
          childRow.click();
          await new Promise((r) => setTimeout(r, 120));
          const readout = document.getElementById('gizmo-readout');
          const status = document.getElementById('status-banner');
          return {
            found: true,
            readoutText: readout?.textContent || '',
            readoutHasBadge: Boolean(readout?.querySelector('.fm-badge-reactive')),
            statusText: status?.textContent || '',
          };
        });
        assert.equal(routed.found, true, 'Expected ephemeral child row inside AlwaysRedraw');
        assert.equal(routed.readoutHasBadge, true, 'Gizmo readout must show REACTIVE badge for AlwaysRedraw');
        assert.match(routed.readoutText, /live_wave_readout/);
        assert.match(routed.statusText, /live_wave_readout/);

        // 2. ValueTracker Live Inspector: scrub slider -> verify live math & canvas change -> Reset restores timeline
        const trackerCheck = await cdp.evaluate(async () => {
          const card = document.querySelector('#fm-tracker-panel .fm-tracker-card[data-tracker-name="freq_k"]');
          const slider = card.querySelector('.fm-tracker-slider');
          const valSpan = card.querySelector('.fm-tracker-value');
          const resetBtn = card.querySelector('.fm-tracker-reset');
          const canvas = document.getElementById('fm-stage');
          const mathLayer = document.getElementById('fm-math-layer');

          const beforeVal = valSpan.textContent;
          const beforeMath = mathLayer.textContent;
          const beforeDataUrl = canvas.toDataURL();

          slider.value = '4.2';
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 140));

          const afterOverride = {
            val: valSpan.textContent,
            overridden: card.dataset.overridden,
            mathText: mathLayer.textContent,
            canvasChanged: canvas.toDataURL() !== beforeDataUrl,
            resetDisabled: resetBtn.disabled,
          };

          resetBtn.click();
          await new Promise((r) => setTimeout(r, 140));

          return {
            beforeVal,
            beforeMath,
            afterOverride,
            afterResetVal: valSpan.textContent,
            afterResetOverridden: card.dataset.overridden,
            afterResetMath: mathLayer.textContent,
          };
        });

        assert.equal(trackerCheck.afterOverride.val, '4.2');
        assert.equal(trackerCheck.afterOverride.overridden, 'true');
        assert.equal(trackerCheck.afterOverride.resetDisabled, false);
        assert.ok(trackerCheck.afterOverride.mathText.includes('4.20'), `Expected KaTeX to reflect 4.20, got ${trackerCheck.afterOverride.mathText}`);
        assert.equal(trackerCheck.afterOverride.canvasChanged, true, 'Scrubbing ValueTracker must redraw stage canvas live');
        assert.equal(trackerCheck.afterResetVal, trackerCheck.beforeVal, 'Reset must restore timeline value');
        assert.equal(trackerCheck.afterResetOverridden, 'false');
        assert.equal(trackerCheck.afterResetMath, trackerCheck.beforeMath);

        // 3. Select Viewport3D -> verify Orbital Gizmo renders with X/Y/Z axes + φ/θ/γ/zoom inputs
        const orbitInit = await cdp.evaluate(async () => {
          const vpRow = document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="vp_surface"]');
          vpRow.click();
          await new Promise((r) => setTimeout(r, 150));
          const gizmo = document.getElementById('fm-orbit-gizmo');
          const svg = gizmo.querySelector('.fm-orbit-svg');
          const labels = [...svg.querySelectorAll('text')].map((el) => el.textContent).sort();
          const colors = [...svg.querySelectorAll('line')].map((el) => el.getAttribute('stroke')).sort();
          return {
            hidden: gizmo.hidden,
            viewportId: gizmo.dataset.viewportId,
            labels,
            colors,
            phi: gizmo.querySelector('input[data-orbit-prop="phi"]')?.value,
            theta: gizmo.querySelector('input[data-orbit-prop="theta"]')?.value,
            gamma: gizmo.querySelector('input[data-orbit-prop="gamma"]')?.value,
            zoom: gizmo.querySelector('input[data-orbit-prop="zoom"]')?.value,
            hasReset: Boolean(gizmo.querySelector('[data-orbit-reset]')),
          };
        });

        assert.equal(orbitInit.hidden, false, '#fm-orbit-gizmo must appear when Viewport3D is selected');
        assert.equal(orbitInit.viewportId, 'vp_surface');
        assert.deepEqual(orbitInit.labels, ['X', 'Y', 'Z']);
        assert.deepEqual(orbitInit.colors, ['#60A5FA', '#EAB308', '#FFFFFF']);
        assert.equal(orbitInit.hasReset, true);
        assert.ok(Math.abs(Number(orbitInit.phi) - 1.12) < 0.01);
        assert.ok(Math.abs(Number(orbitInit.theta) - (-0.78)) < 0.01);

        // Optional diagnostic screenshot capture (gated on env var so CI stays clean)
        if (process.env.FREMION_W8M5_DIAG_DIR) {
          await fs.mkdir(process.env.FREMION_W8M5_DIAG_DIR, { recursive: true });
          const pngBuf = await cdp.captureScreenshot();
          await fs.writeFile(
            path.join(process.env.FREMION_W8M5_DIAG_DIR, 'w8m5_studio_v6_manim.png'),
            pngBuf,
          );
        }

        // 4. Drag Orbital Gizmo SVG -> verify live 3D redraw, /api/sidecar write, Undo (Ctrl+Z) & Redo (Ctrl+Y)
        const orbitFlow = await cdp.evaluate(async () => {
          const gizmo = document.getElementById('fm-orbit-gizmo');
          const svg = gizmo.querySelector('.fm-orbit-svg');
          const canvas = document.getElementById('fm-stage');
          const phiInp = gizmo.querySelector('input[data-orbit-prop="phi"]');
          const thetaInp = gizmo.querySelector('input[data-orbit-prop="theta"]');
          const undoBtn = document.getElementById('undo-btn');
          const redoBtn = document.getElementById('redo-btn');

          const beforeImg = canvas.toDataURL();
          const beforePhi = Number(phiInp.value);
          const beforeTheta = Number(thetaInp.value);
          const rect = svg.getBoundingClientRect();
          const cx = rect.left + rect.width * 0.5;
          const cy = rect.top + rect.height * 0.5;

          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy,
          }));
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, button: 0, clientX: cx + 40, clientY: cy + 25,
          }));
          window.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, button: 0, clientX: cx + 40, clientY: cy + 25,
          }));

          // Wait for async POST /api/sidecar commit
          for (let i = 0; i < 30; i++) {
            if (!undoBtn.disabled) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          await new Promise((r) => setTimeout(r, 120));

          const afterDrag = {
            phi: Number(phiInp.value),
            theta: Number(thetaInp.value),
            canvasChanged: canvas.toDataURL() !== beforeImg,
            undoDisabled: undoBtn.disabled,
          };

          // Undo via Ctrl+Z
          document.body.focus();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
          for (let i = 0; i < 30; i++) {
            if (!redoBtn.disabled) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          await new Promise((r) => setTimeout(r, 120));

          const afterUndo = {
            phi: Number(phiInp.value),
            theta: Number(thetaInp.value),
            redoDisabled: redoBtn.disabled,
          };

          // Redo via Ctrl+Y
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
          for (let i = 0; i < 30; i++) {
            if (redoBtn.disabled) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          await new Promise((r) => setTimeout(r, 120));

          const afterRedo = {
            phi: Number(phiInp.value),
            theta: Number(thetaInp.value),
            undoDisabled: undoBtn.disabled,
            redoDisabled: redoBtn.disabled,
          };

          return { beforePhi, beforeTheta, afterDrag, afterUndo, afterRedo };
        });

        assert.equal(orbitFlow.afterDrag.canvasChanged, true, 'Dragging Orbital Gizmo must redraw Viewport3D live');
        assert.notEqual(orbitFlow.afterDrag.theta, orbitFlow.beforeTheta, 'Orbital drag must update theta');
        assert.notEqual(orbitFlow.afterDrag.phi, orbitFlow.beforePhi, 'Orbital drag must update phi');
        assert.equal(orbitFlow.afterDrag.undoDisabled, false, 'Orbital commit must push Undo entry');
        assert.ok(Math.abs(orbitFlow.afterUndo.theta - orbitFlow.beforeTheta) < 1e-3, 'Ctrl+Z must restore theta');
        assert.ok(Math.abs(orbitFlow.afterUndo.phi - orbitFlow.beforePhi) < 1e-3, 'Ctrl+Z must restore phi');
        assert.equal(orbitFlow.afterUndo.redoDisabled, false);
        assert.ok(Math.abs(orbitFlow.afterRedo.theta - orbitFlow.afterDrag.theta) < 1e-3, 'Ctrl+Y must reapply theta');
        assert.ok(Math.abs(orbitFlow.afterRedo.phi - orbitFlow.afterDrag.phi) < 1e-3, 'Ctrl+Y must reapply phi');

        // Verify 0 console errors / exceptions in Chrome
        const consoleErrors = cdp.getConsoleEvents().filter((ev) => ev.type === 'error' || ev.type === 'exception');
        assert.deepEqual(consoleErrors, [], `Expected 0 Studio v6 Chrome console errors, got: ${JSON.stringify(consoleErrors)}`);

        // 5. Verify sidecar persisted on disk and applies cleanly to a fresh headless Composition
        const persistedRaw = await fs.readFile(sidecarPath, 'utf8');
        const persistedLayout = JSON.parse(persistedRaw);
        assert.ok(persistedLayout.nodes?.vp_surface?.camera3d, 'Sidecar must persist vp_surface.camera3d');
        assert.ok(Math.abs(persistedLayout.nodes.vp_surface.camera3d.theta - orbitFlow.afterDrag.theta) < 1e-3);
        assert.ok(Math.abs(persistedLayout.nodes.vp_surface.camera3d.phi - orbitFlow.afterDrag.phi) < 1e-3);

        const freshMod = await import(`${pathToFileURL(scenePath).href}?fresh=${Date.now()}`);
        const freshComp = await Composition.fromScene(freshMod.default);
        const freshCtx = await freshComp.setup();
        applySidecarsToScene(freshCtx.stage, freshCtx.timeline, { layout: persistedLayout });
        freshComp.evaluate(0, freshCtx);
        const freshVp = collectNodesById(freshCtx.stage.root).get('vp_surface');
        assert.ok(Math.abs(freshVp.camera3d.theta - orbitFlow.afterDrag.theta) < 1e-3);
        assert.ok(Math.abs(freshVp.camera3d.phi - orbitFlow.afterDrag.phi) < 1e-3);
      }, { width: 1920, height: 1080 });
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('handles Studio v6 edge cases: non-tweened ValueTracker Reset/Reset All, empty numeric input guard, gamma roll axis projection, and Orbit Reset restoring moveCamera', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w8m5-studio-v6-edge-'));
    const scenePath = path.join(tmpDir, 'edge.scene.js');
    const sidecarPath = path.join(tmpDir, 'edge.scene.layout.json');

    await fs.writeFile(scenePath, `
import { PALETTE, ValueTracker, AlwaysRedraw, VectorPath, Camera3D, Viewport3D, ThreeDAxes, moveCamera } from ${JSON.stringify(INDEX_FILE_URL)};
export default {
  id: 'w8m5_studio_v6_edge',
  width: 1920, height: 1080, fps: 60, durationInFrames: 120,
  setup({ stage, timeline }) {
    const staticVt = new ValueTracker(2.5, { name: 'static_vt', min: 1, max: 5, step: 0.1 });
    const tweenVt = new ValueTracker(1.0, { name: 'tween_vt', min: 0.5, max: 4, step: 0.1 });
    stage.registerTracker('static_vt', staticVt);
    stage.registerTracker('tween_vt', tweenVt);
    timeline.to(tweenVt, { value: 3.0 }, { at: 0, duration: 2 });

    const ar = new AlwaysRedraw({
      id: 'ar_edge',
      x: -320,
      y: 0,
      keyFn: () => \`\${staticVt.getValue().toFixed(2)}\`,
      builder: () => [
        VectorPath.rect(-40 * staticVt.getValue(), -30, 80 * staticVt.getValue(), 60, {
          id: 'ephem_box',
          stroke: PALETTE.accentAmber,
          strokeWidth: 3,
        }),
      ],
    });
    const vp = new Viewport3D({
      id: 'vp_anim',
      x: 320,
      y: 0,
      width: 500,
      height: 360,
      camera3d: new Camera3D({ phi: 1.1, theta: -0.8, gamma: 0, zoom: 1.0, distance: 10 }),
    });
    vp.add3D(new ThreeDAxes());
    moveCamera(timeline, vp, { theta: 0.6 }, { at: 0, duration: 2 });
    stage.add(ar, vp);
  },
};
`, 'utf8');

    const studio = await startStudioServer(scenePath, { port: 0, watch: false });
    try {
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        for (let i = 0; i < 60; i++) {
          const ok = await cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true');
          if (ok) break;
          await sleep(150);
        }

        // 1. Non-tweened ValueTracker scrub + per-tracker Reset + empty numeric input guard + Reset All
        const vtEdge = await cdp.evaluate(async () => {
          const sCard = document.querySelector('.fm-tracker-card[data-tracker-name="static_vt"]');
          const tCard = document.querySelector('.fm-tracker-card[data-tracker-name="tween_vt"]');
          const sSlider = sCard.querySelector('.fm-tracker-slider');
          const sVal = sCard.querySelector('.fm-tracker-value');
          const sReset = sCard.querySelector('.fm-tracker-reset');
          const tNum = tCard.querySelector('.fm-tracker-num');
          const tVal = tCard.querySelector('.fm-tracker-value');
          const resetAll = document.getElementById('tracker-reset-all-btn');

          const beforeStatic = sVal.textContent;
          sSlider.value = '4.4';
          sSlider.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          const scrubbedStatic = sVal.textContent;

          sReset.click();
          await new Promise((r) => setTimeout(r, 80));
          const resetStatic = sVal.textContent;

          // Clearing numeric input to "" must NOT override value to 0
          const beforeEmpty = tVal.textContent;
          tNum.value = '';
          tNum.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          const afterEmpty = tVal.textContent;
          const afterEmptyOverridden = tCard.dataset.overridden;

          // Override both then click Reset All
          sSlider.value = '3.8';
          sSlider.dispatchEvent(new Event('input', { bubbles: true }));
          tNum.value = '2.7';
          tNum.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          const resetAllEnabled = !resetAll.disabled;
          resetAll.click();
          await new Promise((r) => setTimeout(r, 80));

          return {
            beforeStatic,
            scrubbedStatic,
            resetStatic,
            beforeEmpty,
            afterEmpty,
            afterEmptyOverridden,
            resetAllEnabled,
            afterResetAllStatic: sVal.textContent,
            afterResetAllTween: tVal.textContent,
          };
        });

        assert.equal(vtEdge.beforeStatic, '2.5');
        assert.equal(vtEdge.scrubbedStatic, '4.4');
        assert.equal(vtEdge.resetStatic, '2.5', 'Reset must restore non-tweened ValueTracker initial value');
        assert.equal(vtEdge.afterEmpty, vtEdge.beforeEmpty, 'Empty numeric input must not zero tracker');
        assert.equal(vtEdge.afterEmptyOverridden, 'false');
        assert.equal(vtEdge.resetAllEnabled, true);
        assert.equal(vtEdge.afterResetAllStatic, '2.5');
        assert.equal(vtEdge.afterResetAllTween, vtEdge.beforeEmpty);

        // 2. Orbit Gizmo: empty zoom input guard, gamma roll rotates X/Y/Z SVG axes, Reset removes camera3d sidecar and restores moveCamera
        const orbitEdge = await cdp.evaluate(async () => {
          document.querySelector('.fm-bound-row[data-node-id="vp_anim"]').click();
          await new Promise((r) => setTimeout(r, 120));
          const gizmo = document.getElementById('fm-orbit-gizmo');
          const zoomInp = gizmo.querySelector('input[data-orbit-prop="zoom"]');
          const gammaInp = gizmo.querySelector('input[data-orbit-prop="gamma"]');
          const thetaInp = gizmo.querySelector('input[data-orbit-prop="theta"]');
          const resetBtn = gizmo.querySelector('[data-orbit-reset]');
          const readAxes = () => [...gizmo.querySelectorAll('.fm-orbit-svg line')].map((l) => `${l.getAttribute('stroke')}:${l.getAttribute('x2')},${l.getAttribute('y2')}`).sort();

          const axesBeforeGamma = readAxes();
          // Empty zoom input must not clamp zoom to 0.2
          zoomInp.value = '';
          zoomInp.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 60));
          const readoutAfterEmptyZoom = document.getElementById('gizmo-readout').textContent;

          // Non-zero gamma roll must rotate projected SVG axes via Camera3D.getBasis()
          gammaInp.value = '0.9';
          gammaInp.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          const axesAfterGamma = readAxes();

          // Commit zoom=1.6 then click Reset
          zoomInp.value = '1.6';
          zoomInp.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 200));
          resetBtn.click();
          await new Promise((r) => setTimeout(r, 220));

          // Seek to frame 60: moveCamera should animate theta from -0.8 toward 0.6 (~ -0.1)
          const scrubber = document.getElementById('frame-scrubber');
          scrubber.value = '60';
          scrubber.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 140));

          return {
            axesBeforeGamma,
            axesAfterGamma,
            readoutAfterEmptyZoom,
            thetaAtFrame60: Number(thetaInp.value),
          };
        });

        assert.ok(orbitEdge.readoutAfterEmptyZoom.includes('z:1'), `Empty zoom input must preserve z:1, got ${orbitEdge.readoutAfterEmptyZoom}`);
        assert.notDeepEqual(orbitEdge.axesAfterGamma, orbitEdge.axesBeforeGamma, 'Changing gamma must rotate Orbital Gizmo projected axes');
        assert.ok(Math.abs(orbitEdge.thetaAtFrame60 - (-0.8)) > 0.2, `Orbit Reset must restore moveCamera tween at frame 60, got theta=${orbitEdge.thetaAtFrame60}`);

        const persistedRaw = await fs.readFile(sidecarPath, 'utf8');
        const persisted = JSON.parse(persistedRaw);
        assert.equal(persisted.nodes?.vp_anim?.camera3d, undefined, 'Orbit Reset must remove camera3d from layout sidecar');

        const consoleErrors = cdp.getConsoleEvents().filter((ev) => ev.type === 'error' || ev.type === 'exception');
        assert.deepEqual(consoleErrors, [], `Expected 0 console errors in edge test, got: ${JSON.stringify(consoleErrors)}`);
      }, { width: 1920, height: 1080 });
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe('W8-M5 Part 5 — Hostile QA Remediation Regression Suite (HIGH-1..6, MEDIUM-1..7, LOW-1..6)', () => {
  it('HIGH-1 & HIGH-3: camera3d sidecar overrides persist across moveCamera in applySidecarsToScene, applyLayoutSidecar, and real renderSceneThumbnail PNG parity', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w8m5-high1-parity-'));
    const scenePath = path.join(tmpDir, 'move_cam_parity.scene.js');
    const pngWithout = path.join(tmpDir, 'without_sidecar.png');
    const pngWith = path.join(tmpDir, 'with_sidecar.png');

    await fs.writeFile(scenePath, `
import {
  PALETTE, TextNode, Camera3D, Viewport3D, ThreeDAxes,
  ParametricSurface3D, Polyhedron3D, moveCamera,
} from ${JSON.stringify(INDEX_FILE_URL)};

export default {
  id: 'w8m5_high1_parity',
  width: 1280, height: 720, fps: 60, durationInFrames: 120,
  setup({ stage, timeline }) {
    const vp = new Viewport3D({
      id: 'vp_parity',
      x: 0,
      y: 0,
      width: 720,
      height: 520,
      camera3d: new Camera3D({ phi: 1.12, theta: -0.78, gamma: 0, zoom: 1.0, distance: 10, nearClip: 0.5, scalePx: 72 }),
    });
    vp.add3D(new ThreeDAxes({ xRange: [-2.5, 2.5, 1], yRange: [-2.5, 2.5, 1], zRange: [-2, 2, 1] }));
    vp.add3D(new ParametricSurface3D({
      preset: 'saddle', uRange: [-1.8, 1.8], vRange: [-1.8, 1.8], uSegments: 14, vSegments: 14,
      colorMode: 'height', lowColor: PALETTE.accentSlate, highColor: PALETTE.accentAmber,
    }));
    vp.add3D(new Polyhedron3D({ preset: 'cube', radius: 0.9, center: [1.1, 0.8, 1.2], fill: PALETTE.accentAmber }));
    moveCamera(timeline, vp, { theta: 1.15, phi: 0.72 }, { at: 0, duration: 2, ease: 'linear' });

    const pinLbl = new TextNode({
      id: 'pin_lbl',
      text: 'P(1.1, 0.8, 1.2)',
      x: 0,
      y: 0,
      fontSize: 22,
      color: PALETTE.inkPure,
    });
    stage.add(vp, pinLbl);
    vp.pinNodeTo3D(pinLbl, [1.1, 0.8, 1.2], { offset: [0, -14] });
  },
};
`, 'utf8');

    try {
      const sidecarLayout = {
        version: 1,
        nodes: {
          vp_parity: {
            camera3d: { phi: 0.52, theta: 2.25, zoom: 1.38, distance: 9.2 },
          },
        },
        waypoints: {},
      };

      // 1. Node-side applySidecarsToScene preserves camera3d override across moveCamera AND updates pinNodeTo3D
      const modA = await import(`${pathToFileURL(scenePath).href}?a=${Date.now()}`);
      const compA = await Composition.fromScene(modA.default);
      const ctxA = await compA.setup();
      applySidecarsToScene(ctxA.stage, ctxA.timeline, { layout: sidecarLayout });
      compA.evaluate(60, ctxA);
      const nodesA = collectNodesById(ctxA.stage.root);
      const vpA = nodesA.get('vp_parity');
      const lblA = nodesA.get('pin_lbl');
      assert.ok(Math.abs(vpA.camera3d.phi - 0.52) < 1e-6, `applySidecarsToScene phi clobbered by moveCamera: ${vpA.camera3d.phi}`);
      assert.ok(Math.abs(vpA.camera3d.theta - 2.25) < 1e-6, `applySidecarsToScene theta clobbered by moveCamera: ${vpA.camera3d.theta}`);
      assert.ok(Math.abs(vpA.camera3d.zoom - 1.38) < 1e-6);
      assert.ok(Math.abs(vpA.camera3d.distance - 9.2) < 1e-6);
      const expectedPinA = vpA.projectToWorld([1.1, 0.8, 1.2], 60 / 60);
      assert.ok(Math.abs(lblA.x - expectedPinA.x) < 0.5, `pin_lbl.x drift: ${lblA.x} vs ${expectedPinA.x}`);
      assert.ok(Math.abs(lblA.y - (expectedPinA.y - 14)) < 0.5, `pin_lbl.y drift: ${lblA.y} vs ${expectedPinA.y - 14}`);

      // 2. Server applyLayoutSidecar parity on same moveCamera scene
      const modB = await import(`${pathToFileURL(scenePath).href}?b=${Date.now()}`);
      const compB = await Composition.fromScene(modB.default);
      const ctxB = await compB.setup();
      applyLayoutSidecar(ctxB.stage, ctxB.timeline, sidecarLayout);
      compB.evaluate(60, ctxB);
      const vpB = collectNodesById(ctxB.stage.root).get('vp_parity');
      assert.ok(Math.abs(vpB.camera3d.phi - 0.52) < 1e-6);
      assert.ok(Math.abs(vpB.camera3d.theta - 2.25) < 1e-6);

      // 3. Real renderSceneThumbnail with vs without camera3d sidecar produces genuinely different PNG pixels
      await renderSceneThumbnail(scenePath, { outPath: pngWithout, frame: 60, layout: false });
      await renderSceneThumbnail(scenePath, { outPath: pngWith, frame: 60, layout: sidecarLayout });
      const bufWithout = await fs.readFile(pngWithout);
      const bufWith = await fs.readFile(pngWith);
      assert.ok(bufWithout.byteLength > 2000 && bufWith.byteLength > 2000);
      assert.notEqual(
        Buffer.compare(bufWithout, bufWith),
        0,
        'renderSceneThumbnail WITH camera3d sidecar must differ from WITHOUT sidecar on a moveCamera scene',
      );

      // 4. HIGH-3: headless-renderer rejects distance <= nearClip (0.4 <= 0.5) loudly
      await assert.rejects(
        () => renderSceneThumbnail(scenePath, {
          outPath: path.join(tmpDir, 'bad_nearclip.png'),
          frame: 0,
          layout: {
            version: 1,
            nodes: { vp_parity: { camera3d: { distance: 0.4 } } },
            waypoints: {},
          },
        }),
        /nearClip/i,
      );

      // 5. HIGH-1: applyLayoutSidecar on standalone Stage+Timeline registers roots and runs before custom negative-priority pinNodeTo3D
      const st5 = new Stage({ width: 1280, height: 720 });
      const tl5 = new Timeline({ fps: 60, duration: 2 });
      const vp5 = new Viewport3D({
        id: 'vp_neg_prio',
        camera3d: new Camera3D({ phi: 1.1, theta: -0.7, distance: 10 }),
      });
      const lbl5 = new TextNode({ id: 'lbl_neg_prio', text: 'P' });
      st5.add(vp5, lbl5);
      vp5.pinNodeTo3D(lbl5, [1, 1, 1], { priority: -200 });
      moveCamera(tl5, vp5, { theta: 1.2 }, { at: 0, duration: 2 });
      applyLayoutSidecar(st5, tl5, { version: 1, nodes: { vp_neg_prio: { camera3d: { theta: 2.2 } } }, waypoints: {} });
      tl5.evaluate(60);
      const exp5 = vp5.projectToWorld([1, 1, 1], 1);
      assert.ok(Math.hypot(lbl5.x - exp5.x, lbl5.y - exp5.y) < 0.01, 'applyLayoutSidecar must run before custom negative-priority pinNodeTo3D');

      // 6. HIGH-3: custom nearClip < 0.25 round-trips cleanly across POST /api/sidecar -> GET /api/layout -> Studio restart -> renderSceneThumbnail, while rejecting <= custom nearClip and unmatched <= 0.25
      const ncScenePath = path.join(tmpDir, 'small_nearclip.scene.js');
      await fs.writeFile(ncScenePath, `
import { Camera3D, Viewport3D, ThreeDAxes } from ${JSON.stringify(INDEX_FILE_URL)};
export default {
  id: 'w8m5_small_nearclip',
  width: 640, height: 360, fps: 60, durationInFrames: 30,
  setup({ stage }) {
    const vp = new Viewport3D({
      id: 'vp_small_nc',
      width: 400, height: 300,
      camera3d: new Camera3D({ nearClip: 0.05, distance: 0.2 }),
    });
    vp.add3D(new ThreeDAxes());
    stage.add(vp);
  },
};
`, 'utf8');
      const ncStudio1 = await startStudioServer(ncScenePath, { port: 0, watch: false });
      try {
        const ncMeta = await (await fetch(`${ncStudio1.url}/api/scene`)).json();
        const ncHeaders = { 'Content-Type': 'application/json', 'X-Fremion-Token': ncMeta.csrfToken };
        const okSave = await fetch(`${ncStudio1.url}/api/sidecar`, {
          method: 'POST',
          headers: ncHeaders,
          body: JSON.stringify({ layout: { version: 1, nodes: { vp_small_nc: { camera3d: { distance: 0.15 } } }, waypoints: {} } }),
        });
        assert.equal(okSave.status, 200, 'POST /api/sidecar must accept distance=0.15 > custom nearClip=0.05');
        const okGet = await fetch(`${ncStudio1.url}/api/layout`);
        assert.equal(okGet.status, 200, 'GET /api/layout must accept persisted distance=0.15 > custom nearClip=0.05');
        const badSave = await fetch(`${ncStudio1.url}/api/sidecar`, {
          method: 'POST',
          headers: ncHeaders,
          body: JSON.stringify({ layout: { version: 1, nodes: { vp_small_nc: { camera3d: { distance: 0.05 } } }, waypoints: {} } }),
        });
        assert.equal(badSave.status, 400, 'POST /api/sidecar must reject distance=0.05 <= custom nearClip=0.05');
      } finally {
        await ncStudio1.close();
      }
      const ncStudio2 = await startStudioServer(ncScenePath, { port: 0, watch: false });
      await ncStudio2.close();
      const ncThumbPath = path.join(tmpDir, 'small_nc_thumb.png');
      await renderSceneThumbnail(ncScenePath, { outPath: ncThumbPath, frame: 0 });
      const ncThumbBuf = await fs.readFile(ncThumbPath);
      assert.ok(ncThumbBuf.byteLength > 1000, 'renderSceneThumbnail must succeed for custom nearClip=0.05 with persisted distance=0.15');
      await assert.rejects(
        () => renderSceneThumbnail(ncScenePath, {
          outPath: path.join(tmpDir, 'unmatched_bad_nc.png'),
          frame: 0,
          layout: { version: 1, nodes: { unknown_vp: { camera3d: { distance: 0.2 } } }, waypoints: {} },
        }),
        /nearClip/i,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('HIGH-2, HIGH-3, MEDIUM-4 & LOW-5: live HTTP POST /api/sidecar & applySidecarsToScene reject prototype keys, distance <= nearClip, non-plain camera3d, non-finite transforms, and unknown sibling keys', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w8m5-http-guard-'));
    const scenePath = path.join(tmpDir, 'guard.scene.js');

    await fs.writeFile(scenePath, `
import { Camera3D, Viewport3D, ThreeDAxes } from ${JSON.stringify(INDEX_FILE_URL)};
export default {
  id: 'w8m5_http_guard',
  width: 1280, height: 720, fps: 60, durationInFrames: 60,
  setup({ stage }) {
    const vp = new Viewport3D({
      id: 'vp_guard',
      width: 500, height: 360,
      camera3d: new Camera3D({ phi: 1.1, theta: -0.7, distance: 10, nearClip: 0.5 }),
    });
    vp.add3D(new ThreeDAxes());
    stage.add(vp);
  },
};
`, 'utf8');

    const studio = await startStudioServer(scenePath, { port: 0, watch: false });
    try {
      const meta = await (await fetch(`${studio.url}/api/scene`)).json();
      const headers = {
        'Content-Type': 'application/json',
        'X-Fremion-Token': meta.csrfToken,
      };

      // HIGH-2: __proto__, constructor, prototype rejected with HTTP 400 in both nodes & waypoints
      for (const badKey of ['__proto__', 'constructor', 'prototype']) {
        const resNode = await fetch(`${studio.url}/api/sidecar`, {
          method: 'POST',
          headers,
          body: `{"layout":{"version":1,"nodes":{"${badKey}":{"x":10}},"waypoints":{}}}`,
        });
        assert.equal(resNode.status, 400, `Expected 400 for nodes["${badKey}"], got ${resNode.status}`);

        const resWp = await fetch(`${studio.url}/api/sidecar`, {
          method: 'POST',
          headers,
          body: `{"layout":{"version":1,"nodes":{},"waypoints":{"${badKey}":{"x":10}}}}`,
        });
        assert.equal(resWp.status, 400, `Expected 400 for waypoints["${badKey}"], got ${resWp.status}`);
      }

      // HIGH-3: distance <= nearClip (0.5) rejected with HTTP 400; distance > 0.5 accepted with HTTP 200
      for (const badDist of [0.1, 0.25, 0.5]) {
        const resDist = await fetch(`${studio.url}/api/sidecar`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            layout: { version: 1, nodes: { vp_guard: { camera3d: { distance: badDist } } }, waypoints: {} },
          }),
        });
        assert.equal(resDist.status, 400, `Expected 400 for distance=${badDist} (nearClip=0.5), got ${resDist.status}`);
      }
      const resOkDist = await fetch(`${studio.url}/api/sidecar`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          layout: { version: 1, nodes: { vp_guard: { camera3d: { distance: 0.9 } } }, waypoints: {} },
        }),
      });
      assert.equal(resOkDist.status, 200, `Expected 200 for valid distance=0.9 > nearClip=0.5`);

      // LOW-5: unknown sibling top-level field alongside layout rejected with HTTP 400
      const resSibling = await fetch(`${studio.url}/api/sidecar`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          layout: { version: 1, nodes: {}, waypoints: {} },
          unexpectedSibling: 'evil',
        }),
      });
      assert.equal(resSibling.status, 400, `Expected 400 for unknown sibling field alongside layout`);

      // Unit checks: validateLayoutSidecar standalone rejects __proto__ & default nearClip (0.25)
      assert.throws(() => validateLayoutSidecar(JSON.parse('{"version":1,"nodes":{"__proto__":{"x":1}}}')), /Forbidden/i);
      assert.throws(() => validateLayoutSidecar({ version: 1, nodes: { vp: { camera3d: { distance: 0.25 } } } }), /nearClip/i);

      // Unit checks: applySidecarsToScene (HIGH-2, HIGH-3, MEDIUM-4)
      const stage = new Stage({ width: 1280, height: 720 });
      const tl = new Timeline({ fps: 60, duration: 2 });
      const vp = new Viewport3D({
        id: 'vp_unit',
        camera3d: new Camera3D({ distance: 8, nearClip: 0.6 }),
      });
      stage.add(vp);

      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: JSON.parse('{"nodes":{"__proto__":{"x":5}}}') }),
        RangeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { nodes: { constructor: { x: 5 } } } }),
        RangeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { waypoints: { prototype: { x: 5 } } } }),
        RangeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { nodes: { vp_unit: { camera3d: { distance: 0.6 } } } } }),
        RangeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { nodes: { vp_unit: { camera3d: new Date() } } } }),
        TypeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { nodes: { vp_unit: { x: Number.NaN } } } }),
        RangeError,
      );
      assert.throws(
        () => applySidecarsToScene(stage, tl, { layout: { nodes: { vp_unit: { scaleX: Infinity } } } }),
        RangeError,
      );
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('HIGH-4, MEDIUM-1 & LOW-6: ExcalidrawCodec flattens AlwaysRedraw without phantom rect, preserves exact Mobius (a,b,c,d), blocks custom/prototype presets loudly, and preserves FourierEpicycles maxHarmonics > 64', async () => {
    // 1. HIGH-4: AlwaysRedraw emits NO phantom stroked rectangle overlapping its children
    const arStage = new Stage({ width: 1920, height: 1080 });
    const arTl = new Timeline({ fps: 60, duration: 2 });
    const ar = new AlwaysRedraw({
      id: 'ar_transparent',
      x: 100,
      y: -50,
      builder: () => [
        new TextNode({ id: 'ar_txt', text: 'Reactive Child', x: 0, y: 0, fontSize: 28, color: PALETTE.inkPure }),
        VectorPath.circle(0, 80, 24, { id: 'ar_dot', stroke: PALETTE.accentAmber, strokeWidth: 2 }),
      ],
    });
    arStage.add(ar);
    const arDoc = sceneToExcalidraw(arStage, arTl, { includeMeta: true });
    const arIds = arDoc.elements.map((e) => e.id);
    assert.equal(arIds.includes('ar_transparent'), false, `AlwaysRedraw must not emit phantom rectangle element; got ${JSON.stringify(arIds)}`);
    assert.equal(arDoc.elements.length, 2, `Expected exactly 2 flattened child elements, got ${arDoc.elements.length}`);

    // 2. MEDIUM-1: Exact Mobius (a, b, c, d) round-trip + complexMapFn: null + loud throws on custom/prototype fns
    const mStage = new Stage({ width: 1920, height: 1080 });
    const mTl = new Timeline({ fps: 60, duration: 2 });
    const customMobius = COMPLEX_MAPS.mobius(2, 1, 0.4, 3);
    const cpMobius = new ComplexPlane({
      id: 'cp_mobius_exact',
      x: -360,
      y: 0,
      width: 480,
      height: 360,
      complexMapFn: customMobius,
      mapProgress: 0.75,
    });
    const cpNull = new ComplexPlane({
      id: 'cp_null_map',
      x: 360,
      y: 0,
      width: 480,
      height: 360,
      complexMapFn: null,
    });
    // LOW-6: FourierEpicycles with maxHarmonics = 80 (> 64)
    const pts96 = Array.from({ length: 96 }, (_, k) => {
      const a = (Math.PI * 2 * k) / 96;
      return { x: Math.cos(a) * 100 + 25 * Math.cos(5 * a), y: Math.sin(a) * 100 };
    });
    const fourier80 = new FourierEpicycles({
      id: 'fourier_80',
      x: 0,
      y: 260,
      points: pts96,
      maxHarmonics: 80,
      numHarmonics: 72,
      progress: 0.8,
    });
    mStage.add(cpMobius, cpNull, fourier80);

    const exDoc = sceneToExcalidraw(mStage, mTl, { includeMeta: true });
    const spec = excalidrawToSceneSpec(exDoc);
    const code = generateSceneModule(spec, { importFrom: INDEX_FILE_URL, durationInFrames: 60, fps: 60 });
    const loaded = await importTempSceneModule(code, 'medium1-low6');
    try {
      const comp = await Composition.fromScene(loaded.mod.default ?? loaded.mod);
      const ctx = await comp.setup();
      comp.evaluate(0, ctx);
      const nodes = collectNodesById(ctx.stage.root);

      const rtMob = nodes.get('cp_mobius_exact');
      const probeZ = { re: 1.25, im: -0.75 };
      const expectedW = customMobius(probeZ);
      const actualW = rtMob.complexMapFn(probeZ);
      assert.ok(Math.abs(actualW.re - expectedW.re) < 1e-9, `Mobius re mismatch: ${actualW.re} vs ${expectedW.re}`);
      assert.ok(Math.abs(actualW.im - expectedW.im) < 1e-9, `Mobius im mismatch: ${actualW.im} vs ${expectedW.im}`);

      const rtNull = nodes.get('cp_null_map');
      assert.equal(rtNull.complexMapFn, null, 'ComplexPlane with complexMapFn: null must stay null');

      const rtFourier = nodes.get('fourier_80');
      assert.equal(rtFourier.maxHarmonics, 80, `FourierEpicycles maxHarmonics must not be clamped to 64, got ${rtFourier.maxHarmonics}`);
      assert.equal(rtFourier.numHarmonics, 72);
    } finally {
      await loaded.cleanup();
    }

    // Custom non-preset ComplexPlane throws ExcalidrawCodecError (even if stale meta.fremion.props has a preset/prototype string)
    const badCpStage = new Stage({ width: 1920, height: 1080 });
    const badCp = new ComplexPlane({
      id: 'cp_custom_fn',
      complexMapFn: 'square',
      meta: { fremion: { props: { complexMapFn: 'constructor' } } },
    });
    badCp.complexMapFn = (z) => ({ re: z.re + 1, im: z.im });
    badCpStage.add(badCp);
    assert.throws(() => sceneToExcalidraw(badCpStage, new Timeline(), { includeMeta: true }), ExcalidrawCodecError);

    // Custom non-preset ParametricSurface3D throws ExcalidrawCodecError (including when both preset and custom fn are provided)
    const badSurfStage = new Stage({ width: 1920, height: 1080 });
    const badVp1 = new Viewport3D({ id: 'vp_custom_surf' });
    badVp1.add3D(new ParametricSurface3D({ preset: 'saddle', fn: (u, v) => [u, v, u * u + v] }));
    badSurfStage.add(badVp1);
    assert.throws(() => sceneToExcalidraw(badSurfStage, new Timeline()), ExcalidrawCodecError);

    // Custom non-preset TangentPlane3D throws ExcalidrawCodecError
    const badTpStage = new Stage({ width: 1920, height: 1080 });
    const badVp2 = new Viewport3D({ id: 'vp_custom_tp' });
    badVp2.add3D(new TangentPlane3D({ fn: (u, v) => [u, v, u * u - v] }));
    badTpStage.add(badVp2);
    assert.throws(() => sceneToExcalidraw(badTpStage, new Timeline()), ExcalidrawCodecError);

    // Prototype key 'constructor' on TangentPlane3D / ParametricSurface3D / ComplexPlane throws ExcalidrawCodecError in generateSceneModule
    assert.throws(() => generateSceneModule({
      width: 1920,
      height: 1080,
      nodes: [{
        nodeId: 'vp_proto',
        nodeType: 'Viewport3D',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        props: {
          objects3d: [{ type: 'TangentPlane3D', preset: 'constructor' }],
        },
      }],
    }), ExcalidrawCodecError);
    assert.throws(() => generateSceneModule({
      width: 1920,
      height: 1080,
      nodes: [{
        nodeId: 'cp_proto',
        nodeType: 'ComplexPlane',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        props: {
          complexMapFn: 'constructor',
        },
      }],
    }), ExcalidrawCodecError);
  });

  it('HIGH-5, MEDIUM-2, MEDIUM-5 & LOW-3: AI Director v5 normalizes flat/2x2 matrices, honors allowSingular, start/target, [0,1] prior, harmonic bounds, and brief.accentBudget across all 7 Manim archetypes', async () => {
    const baseBrief = {
      fps: 60,
      width: 1920,
      height: 1080,
      hookParadox: 'Vì sao các biến đổi hình học giữ nguyên cấu trúc ẩn?',
    };
    // 1. HIGH-5: flat 4-element matrix -> matrices & displayRows; matrices-only -> final matrix displayRows; singular guard & allowSingular
    const flatBrief = {
      ...baseBrief,
      id: 'dir_flat_mat',
      title: 'Biến đổi tuyến tính',
      domain: 'linear-algebra-3b1b',
      accentBudget: [PALETTE.accentCoral, PALETTE.accentTeal],
      beats: [
        {
          id: 'b_flat',
          start: 0,
          end: 4,
          narration: 'Ma trận phẳng 4 phần tử.',
          sfx: ['chime'],
          archetype: 'manim_linear_transform',
          manim: { matrix: [2, 1, 0, 1.5] },
        },
        {
          id: 'b_seq',
          start: 4,
          end: 8,
          narration: 'Chuỗi hai ma trận.',
          sfx: ['whoosh'],
          archetype: 'manim_linear_transform',
          manim: { matrices: [[[1, 0.5], [0, 1]], [0, -1, 1, 0]] },
        },
        {
          id: 'b_sing',
          start: 8,
          end: 12,
          narration: 'Ma trận suy biến cho phép.',
          sfx: ['thud'],
          archetype: 'manim_linear_transform',
          manim: { matrix: [[1, 2], [2, 4]], allowSingular: true },
        },
      ],
    };
    const flatEx = briefToExcalidraw(flatBrief);
    const ltgFlat = flatEx.elements.find((e) => e.id === 'b_flat_ltg');
    const matFlat = flatEx.elements.find((e) => e.id === 'b_flat_matrix');
    assert.deepEqual(ltgFlat.customData.fremion.props.matrices, [[[2, 1], [0, 1.5]]]);
    assert.deepEqual(matFlat.customData.fremion.props.rows, [[2, 1], [0, 1.5]]);

    const matSeq = flatEx.elements.find((e) => e.id === 'b_seq_matrix');
    assert.deepEqual(matSeq.customData.fremion.props.rows, [[0, -1], [1, 0]]);

    const ltgSing = flatEx.elements.find((e) => e.id === 'b_sing_ltg');
    assert.equal(ltgSing.customData.fremion.props.allowSingular, true);

    // Reject singular matrix when allowSingular is omitted/false, and reject malformed matrix
    assert.throws(() => validateDirectorBrief({
      ...baseBrief,
      id: 'bad_sing',
      title: 'Test',
      accentBudget: [PALETTE.accentAmber],
      beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_linear_transform', manim: { matrix: [[1, 2], [2, 4]] } }],
    }), (err) => err instanceof DirectorValidationError && /singular/i.test(err.message));
    assert.throws(() => validateDirectorBrief({
      ...baseBrief,
      id: 'bad_shape',
      title: 'Test',
      accentBudget: [PALETTE.accentAmber],
      beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_linear_transform', manim: { matrix: [1, 2, 3] } }],
    }), (err) => err instanceof DirectorValidationError && /matrix/i.test(err.message));

    // 2. MEDIUM-5: manim_graph_algo honors start & target and rejects invalid vertices
    const graphBrief = {
      ...baseBrief,
      id: 'dir_graph_st',
      title: 'Dijkstra đường đi ngắn nhất',
      domain: 'graph-probability',
      accentBudget: [PALETTE.accentCoral, PALETTE.accentTeal],
      beats: [{
        id: 'bg',
        start: 0,
        end: 4,
        narration: 'Tìm đường từ B đến E.',
        sfx: ['chime'],
        archetype: 'manim_graph_algo',
        manim: { algo: 'dijkstra', start: 'B', target: 'E' },
      }],
    };
    const graphEx = briefToExcalidraw(graphBrief);
    const graphEl = graphEx.elements.find((e) => e.id === 'bg_graph');
    assert.equal(graphEl.customData.fremion.animateTraversal.start, 'B');
    assert.equal(graphEl.customData.fremion.animateTraversal.target, 'E');
    const graphCode = briefToSceneModule(graphBrief, { importFrom: INDEX_FILE_URL });
    assert.match(graphCode, /runDijkstra\("B",\s*"E"\)/);

    assert.throws(() => validateDirectorBrief({
      ...baseBrief,
      id: 'bad_start',
      title: 'Test',
      accentBudget: [PALETTE.accentAmber],
      beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_graph_algo', manim: { start: 'Z' } }],
    }), (err) => err instanceof DirectorValidationError && /start/i.test(err.message));
    assert.throws(() => validateDirectorBrief({
      ...baseBrief,
      id: 'bad_target',
      title: 'Test',
      accentBudget: [PALETTE.accentAmber],
      beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_graph_algo', manim: { target: 'Q' } }],
    }), (err) => err instanceof DirectorValidationError && /target/i.test(err.message));

    // 3. MEDIUM-2: prior [0, 1] preserved cleanly; invalid prior & harmonics rejected loudly
    const bayesZeroBrief = {
      ...baseBrief,
      id: 'dir_bayes_zero',
      title: 'Bayes biên 0',
      domain: 'graph-probability',
      accentBudget: [PALETTE.accentCoral, PALETTE.accentTeal],
      beats: [{
        id: 'bb',
        start: 0,
        end: 4,
        narration: 'Tiên nghiệm P(H) = 0.',
        sfx: ['chime'],
        archetype: 'manim_bayes_space',
        manim: { prior: [0, 1] },
      }],
    };
    const bayesEx = briefToExcalidraw(bayesZeroBrief);
    const ssEl = bayesEx.elements.find((e) => e.id === 'bb_sample_space');
    assert.deepEqual(ssEl.customData.fremion.props.tree.weights, [0, 1]);

    for (const badPrior of [[-0.2, 1.2], [0, 0], [Number.NaN, 1], [0.5]]) {
      assert.throws(() => validateDirectorBrief({
        ...baseBrief,
        id: 'bad_prior',
        title: 'Test',
        accentBudget: [PALETTE.accentAmber],
        beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_bayes_space', manim: { prior: badPrior } }],
      }), (err) => err instanceof DirectorValidationError && /prior/i.test(err.message));
    }
    for (const badH of [0, -4, 2.5]) {
      assert.throws(() => validateDirectorBrief({
        ...baseBrief,
        id: 'bad_harm',
        title: 'Test',
        accentBudget: [PALETTE.accentAmber],
        beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_fourier_taylor', manim: { maxHarmonics: badH } }],
      }), (err) => err instanceof DirectorValidationError && /maxHarmonics/i.test(err.message));
      assert.throws(() => validateDirectorBrief({
        ...baseBrief,
        id: 'bad_num_harm',
        title: 'Test',
        accentBudget: [PALETTE.accentAmber],
        beats: [{ id: 'b1', start: 0, end: 3, narration: 'x', sfx: ['chime'], archetype: 'manim_fourier_taylor', manim: { numHarmonics: badH } }],
      }), (err) => err instanceof DirectorValidationError && /numHarmonics/i.test(err.message));
    }

    // 4. LOW-3: brief.accentBudget ([#F87171, #14B8A6]) honored across ALL 7 Manim archetypes with 0 hardcoded Amber/Slate
    const all7Brief = {
      ...baseBrief,
      id: 'dir_accent_budget_7',
      title: 'Kiểm tra bảng màu 7 Manim archetypes',
      domain: 'stem',
      accentBudget: [PALETTE.accentCoral, PALETTE.accentTeal],
      beats: MANIM_SHOT_ARCHETYPES.map((arch, idx) => ({
        id: `a7_${idx}`,
        start: idx * 3,
        end: (idx + 1) * 3,
        narration: `Nhịp ${idx + 1}: ${arch}`,
        sfx: ['chime'],
        archetype: arch,
      })),
    };
    const all7Ex = briefToExcalidraw(all7Brief);
    const manimEls = all7Ex.elements.filter((e) => /^a7_\d+_/.test(e.id));
    const serializedManim = JSON.stringify(manimEls);
    assert.equal(serializedManim.includes(PALETTE.accentAmber), false, 'Manim archetypes must not hardcode #EAB308 when accentBudget is Coral/Teal');
    assert.equal(serializedManim.includes(PALETTE.accentSlate), false, 'Manim archetypes must not hardcode #60A5FA when accentBudget is Coral/Teal');
    assert.equal(serializedManim.includes('234, 179, 8'), false, 'Manim archetypes must not hardcode amber rgba');
    assert.equal(serializedManim.includes('96, 165, 250'), false, 'Manim archetypes must not hardcode slate rgba');
    assert.ok(serializedManim.includes(PALETTE.accentCoral), 'Manim archetypes must use primary accent (#F87171)');
    assert.ok(serializedManim.includes(PALETTE.accentTeal), 'Manim archetypes must use secondary accent (#14B8A6)');
  });

  it('MEDIUM-3: Stage.registerTracker rejects non-finite values with RangeError and read-only trackers with TypeError', () => {
    const stage = new Stage({ width: 1280, height: 720 });
    assert.throws(() => stage.registerTracker('nan_vt', { value: Number.NaN }), RangeError);
    assert.throws(() => stage.registerTracker('inf_vt', { value: Infinity }), RangeError);
    assert.throws(() => stage.registerTracker('str_vt', { getValue: () => '5', setValue() {} }), RangeError);
    assert.throws(() => stage.registerTracker('readonly_getter', { get value() { return 5; } }), TypeError);
    assert.throws(() => stage.registerTracker('readonly_computed', new Computed(() => 42)), TypeError);
    assert.throws(() => stage.registerTracker('frozen_obj', Object.freeze({ value: 5 })), TypeError);
    assert.throws(() => stage.registerTracker('getter_only_fn', { getValue: () => 5 }), TypeError);

    // Valid writable trackers succeed
    stage.registerTracker('vt_ok', new ValueTracker(1.5));
    stage.registerTracker('sig_ok', new Signal(2.5));
    stage.registerTracker('plain_ok', { value: 3.5 });
    stage.registerTracker('fn_ok', { getValue: () => 4.5, setValue() {} });
    assert.equal(stage.getTrackers().size, 4);
  });

  it('HIGH-6, MEDIUM-6, MEDIUM-7, LOW-1, LOW-2, LOW-4 & LOW-5: live Headless Chrome Studio v6 E2E proves pinNodeTo3D tracking (< 2px), Escape canceling orbit drag, failed sidecar repaint, one-sided & scaled ValueTracker bounds, nested AlwaysRedraw outermost routing, and scene switch clearing selection', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w8m5-studio-remediation-'));
    const scenePath = path.join(tmpDir, 'remediation.scene.js');

    await fs.writeFile(scenePath, `
import {
  PALETTE, ValueTracker, AlwaysRedraw, VectorPath, TextNode, MathExpr,
  Camera3D, Viewport3D, ThreeDAxes, moveCamera,
} from ${JSON.stringify(INDEX_FILE_URL)};

export default {
  id: 'w8m5_studio_remediation',
  width: 1920, height: 1080, fps: 60, durationInFrames: 120,
  setup({ stage, timeline }) {
    const vtMaxOnly = new ValueTracker(0.5, { name: 'vt_max_only', max: 10 });
    const vtMinUnit = new ValueTracker(0.6, { name: 'vt_min_unit', min: 0.2 });
    const vtMinAbove = new ValueTracker(0.5, { name: 'vt_min_above', min: 20 });
    const vtBig = new ValueTracker(1000, { name: 'vt_big_unbounded' });
    stage.registerTracker('vt_max_only', vtMaxOnly);
    stage.registerTracker('vt_min_unit', vtMinUnit);
    stage.registerTracker('vt_min_above', vtMinAbove);
    stage.registerTracker('vt_big_unbounded', vtBig);

    // Node sharing ID with wave1-physics-math ('bg_dust') to prove LOW-2 clears selection on scene switch
    const bgDust = new TextNode({
      id: 'bg_dust',
      text: 'Shared ID Node',
      x: -560,
      y: -360,
      fontSize: 28,
      color: PALETTE.inkMuted,
    });

    // Nested AlwaysRedraw inside AlwaysRedraw to prove MEDIUM-7 outermost routing
    const outerAr = new AlwaysRedraw({
      id: 'outer_ar',
      x: -440,
      y: 60,
      keyFn: () => \`\${vtMaxOnly.getValue().toFixed(2)}\`,
      builder: () => [
        new AlwaysRedraw({
          id: 'inner_ar',
          x: 0,
          y: 0,
          builder: () => [
            VectorPath.rect(-60, -40, 120, 80, {
              id: 'deep_leaf',
              stroke: PALETTE.accentAmber,
              strokeWidth: 3,
            }),
          ],
        }),
      ],
    });

    // Viewport3D with moveCamera + pinned KaTeX label to prove HIGH-6, LOW-4, LOW-5
    const vp = new Viewport3D({
      id: 'vp_pin',
      x: 340,
      y: 20,
      width: 640,
      height: 460,
      camera3d: new Camera3D({ phi: 1.12, theta: -0.78, gamma: 0, zoom: 1.0, distance: 10, scalePx: 70 }),
    });
    vp.add3D(new ThreeDAxes({ xRange: [-2.5, 2.5, 1], yRange: [-2.5, 2.5, 1], zRange: [-2, 2, 1] }));
    moveCamera(timeline, vp, { theta: 0.9, phi: 0.78 }, { at: 0, duration: 2, ease: 'linear' });

    const pinnedKatex = new MathExpr({
      id: 'pinned_katex',
      latex: '\\\\vec{v}',
      x: 0,
      y: 0,
      fontSize: 28,
      color: PALETTE.accentAmber,
    });

    stage.add(bgDust, outerAr, vp, pinnedKatex);
    vp.pinNodeTo3D(pinnedKatex, [1.4, 0.9, 1.3], { offset: [0, -14] });
  },
};
`, 'utf8');

    const studio = await startStudioServer(scenePath, { port: 0, watch: false });
    try {
      const meta = await (await fetch(`${studio.url}/api/scene`)).json();
      await withCdpBrowser(async (cdp) => {
        await cdp.navigate(studio.url);
        for (let i = 0; i < 80; i++) {
          const ok = await cdp.evaluate(() => document.documentElement.dataset.fmReady === 'true');
          if (ok) break;
          await sleep(150);
        }

        // 1. MEDIUM-6 & LOW-1: One-sided tracker ranges, magnitude-scaled unbounded span, Reset restores slider max
        const vtChecks = await cdp.evaluate(async () => {
          const readCard = (name) => {
            const card = document.querySelector(`.fm-tracker-card[data-tracker-name="${name}"]`);
            const slider = card?.querySelector('.fm-tracker-slider');
            const num = card?.querySelector('.fm-tracker-num');
            const reset = card?.querySelector('.fm-tracker-reset');
            return { card, slider, num, reset, min: Number(slider?.min), max: Number(slider?.max) };
          };
          const maxOnly = readCard('vt_max_only');
          const minUnit = readCard('vt_min_unit');
          const minAbove = readCard('vt_min_above');
          const big = readCard('vt_big_unbounded');
          const bigInitialMin = big.min;
          const bigInitialMax = big.max;

          big.num.value = '5000';
          big.num.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 80));
          const bigExpandedMax = Number(big.slider.max);

          big.reset.click();
          await new Promise((r) => setTimeout(r, 80));
          const bigRestoredMax = Number(big.slider.max);

          return {
            maxOnlyMin: maxOnly.min,
            maxOnlyMax: maxOnly.max,
            minUnitMin: minUnit.min,
            minUnitMax: minUnit.max,
            minAboveMin: minAbove.min,
            minAboveMax: minAbove.max,
            bigInitialMin,
            bigInitialMax,
            bigExpandedMax,
            bigRestoredMax,
          };
        });

        assert.equal(vtChecks.maxOnlyMax, 10, `MEDIUM-6: vt_max_only max must be 10, got ${vtChecks.maxOnlyMax}`);
        assert.ok(vtChecks.maxOnlyMin < vtChecks.maxOnlyMax, 'MEDIUM-6: vt_max_only must not be inverted');
        assert.equal(vtChecks.minUnitMin, 0.2, `MEDIUM-6: vt_min_unit min must be 0.2 (honored even in [0,1]), got ${vtChecks.minUnitMin}`);
        assert.ok(vtChecks.minUnitMax > vtChecks.minUnitMin, 'MEDIUM-6: vt_min_unit must not be inverted');
        assert.ok(vtChecks.minAboveMax > 20, `MEDIUM-6: vt_min_above max (${vtChecks.minAboveMax}) must extend above explicit min=20 (no inverted interval)`);
        assert.ok(vtChecks.minAboveMax > vtChecks.minAboveMin, 'MEDIUM-6: vt_min_above must not be inverted');
        assert.ok(
          vtChecks.bigInitialMax - vtChecks.bigInitialMin >= 200,
          `LOW-1: unbounded vt_big_unbounded span must scale with magnitude 1000, got [${vtChecks.bigInitialMin}, ${vtChecks.bigInitialMax}]`,
        );
        assert.ok(vtChecks.bigExpandedMax >= 5000, `Expected slider.max to expand to >= 5000, got ${vtChecks.bigExpandedMax}`);
        assert.equal(vtChecks.bigRestoredMax, vtChecks.bigInitialMax, `LOW-1: Reset must restore slider.max back to ${vtChecks.bigInitialMax}, got ${vtChecks.bigRestoredMax}`);

        // 2. MEDIUM-7: Nested AlwaysRedraw routes selection & inspector data-ar-parent to outermost 'outer_ar'
        const nestedAr = await cdp.evaluate(async () => {
          const leafRow = document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="deep_leaf"]');
          const arParentAttr = leafRow?.dataset.arParent || '';
          leafRow?.click();
          await new Promise((r) => setTimeout(r, 100));
          const readout = document.getElementById('gizmo-readout')?.textContent || '';
          const status = document.getElementById('status-banner')?.textContent || '';
          return { arParentAttr, readout, status };
        });
        assert.equal(nestedAr.arParentAttr, 'outer_ar', `MEDIUM-7: deep_leaf data-ar-parent must be outermost "outer_ar", got "${nestedAr.arParentAttr}"`);
        assert.match(nestedAr.readout, /outer_ar/, `MEDIUM-7: clicking deep_leaf must select outer_ar, got "${nestedAr.readout}"`);

        // 3. HIGH-6 & LOW-4: Seek to frame 60 (moveCamera active), start #fm-orbit-gizmo drag -> verify pinned_katex tracks within < 2px, then Escape cancels drag cleanly
        const pinAndEscape = await cdp.evaluate(async () => {
          const scrubber = document.getElementById('frame-scrubber');
          scrubber.value = '60';
          scrubber.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 140));

          document.querySelector('.fm-bound-row[data-node-id="vp_pin"]').click();
          await new Promise((r) => setTimeout(r, 140));

          const gizmo = document.getElementById('fm-orbit-gizmo');
          const svg = gizmo.querySelector('.fm-orbit-svg');
          const phiInp = gizmo.querySelector('input[data-orbit-prop="phi"]');
          const thetaInp = gizmo.querySelector('input[data-orbit-prop="theta"]');

          const readPinnedStagePos = () => {
            const el = document.querySelector('#fm-math-layer [data-node-id="pinned_katex"]');
            if (!el) return null;
            const m = /matrix\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)/.exec(el.style.transform || '');
            if (!m) return null;
            return {
              left: parseFloat(m[5]),
              top: parseFloat(m[6]),
            };
          };

          // Compute exact analytical projection matching Camera3D(phi, theta, gamma=0, distance=10, focalLength=12, zoom=1, scalePx=70) on vp(340, 20) + offset(0, -14)
          const expectedStagePos = (phi, theta) => {
            const pt = [1.4, 0.9, 1.3];
            const sp = Math.sin(phi), cp = Math.cos(phi), st = Math.sin(theta), ct = Math.cos(theta);
            const rx = -st, ry = ct, rz = 0;
            const ux = -cp * ct, uy = -cp * st, uz = sp;
            const dx = sp * ct, dy = sp * st, dz = cp;
            const cx = pt[0] * rx + pt[1] * ry + pt[2] * rz;
            const cy = pt[0] * ux + pt[1] * uy + pt[2] * uz;
            const cz = pt[0] * dx + pt[1] * dy + pt[2] * dz;
            const camDist = 10 - cz;
            const scale = (12 / camDist) * 1.0 * 70;
            const localX = cx * scale;
            const localY = -cy * scale;
            return {
              x: 960 + 340 + localX,
              y: 540 + 20 + localY - 14,
            };
          };

          const prePhi = Number(phiInp.value);
          const preTheta = Number(thetaInp.value);
          const preDom = readPinnedStagePos();
          const preExp = expectedStagePos(prePhi, preTheta);

          // Start orbit drag and move pointer (live preview, NO pointerup yet)
          const rect = svg.getBoundingClientRect();
          const cx = rect.left + rect.width * 0.5;
          const cy = rect.top + rect.height * 0.5;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy,
          }));
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, button: 0, clientX: cx + 90, clientY: cy + 55,
          }));
          await new Promise((r) => setTimeout(r, 120));

          const midPhi = Number(phiInp.value);
          const midTheta = Number(thetaInp.value);
          const midDom = readPinnedStagePos();
          const midExp = expectedStagePos(midPhi, midTheta);

          // LOW-4: Press Escape to cancel active orbit drag
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 120));

          // Subsequent pointermove after Escape must NOT change camera (listeners detached!)
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, button: 0, clientX: cx + 220, clientY: cy + 120,
          }));
          await new Promise((r) => setTimeout(r, 80));

          const postEscPhi = Number(phiInp.value);
          const postEscTheta = Number(thetaInp.value);
          const postEscDom = readPinnedStagePos();

          return {
            prePhi, preTheta, preDom, preExp,
            midPhi, midTheta, midDom, midExp,
            postEscPhi, postEscTheta, postEscDom,
          };
        });

        assert.ok(pinAndEscape.preDom && pinAndEscape.midDom, 'pinned_katex DOM element must exist in #fm-math-layer');
        const preErr = Math.hypot(pinAndEscape.preDom.left - pinAndEscape.preExp.x, pinAndEscape.preDom.top - pinAndEscape.preExp.y);
        const midErr = Math.hypot(pinAndEscape.midDom.left - pinAndEscape.midExp.x, pinAndEscape.midDom.top - pinAndEscape.midExp.y);
        const domDelta = Math.hypot(pinAndEscape.midDom.left - pinAndEscape.preDom.left, pinAndEscape.midDom.top - pinAndEscape.preDom.top);
        assert.ok(domDelta > 20, `Orbit drag must visibly move pinned_katex (> 20px), moved ${domDelta.toFixed(2)}px`);
        assert.ok(preErr < 2, `HIGH-6: pre-drag pinned_katex drift >= 2px (${preErr.toFixed(2)}px)`);
        assert.ok(midErr < 2, `HIGH-6: live #fm-orbit-gizmo drag pinned_katex drift >= 2px (${midErr.toFixed(2)}px)`);

        assert.ok(Math.abs(pinAndEscape.postEscPhi - pinAndEscape.prePhi) < 1e-3, `LOW-4: Escape must restore phi (${pinAndEscape.postEscPhi} vs ${pinAndEscape.prePhi})`);
        assert.ok(Math.abs(pinAndEscape.postEscTheta - pinAndEscape.preTheta) < 1e-3, `LOW-4: Escape must restore theta (${pinAndEscape.postEscTheta} vs ${pinAndEscape.preTheta})`);
        const postEscErr = Math.hypot(pinAndEscape.postEscDom.left - pinAndEscape.preDom.left, pinAndEscape.postEscDom.top - pinAndEscape.preDom.top);
        assert.ok(postEscErr < 2, `LOW-4: Escape must snap pinned_katex back to pre-drag pos (${postEscErr.toFixed(2)}px)`);

        // 4. LOW-5: Failed POST /api/sidecar in onCommitCamera3D repaints canvas back to saved angles
        const failedCommit = await cdp.evaluate(async () => {
          const gizmo = document.getElementById('fm-orbit-gizmo');
          const svg = gizmo.querySelector('.fm-orbit-svg');
          const canvas = document.getElementById('fm-stage');
          const thetaInp = gizmo.querySelector('input[data-orbit-prop="theta"]');

          const beforeImg = canvas.toDataURL();
          const beforeTheta = Number(thetaInp.value);

          const origFetch = window.fetch;
          window.fetch = async (url, init) => {
            if (typeof url === 'string' && url.includes('/api/sidecar') && init?.method === 'POST') {
              return new Response(JSON.stringify({ ok: false, error: 'Simulated save rejection' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            return origFetch(url, init);
          };
          try {
            const rect = svg.getBoundingClientRect();
            const cx = rect.left + rect.width * 0.5;
            const cy = rect.top + rect.height * 0.5;
            svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }));
            window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, clientX: cx + 70, clientY: cy + 30 }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: cx + 70, clientY: cy + 30 }));
            await new Promise((r) => setTimeout(r, 200));
          } finally {
            window.fetch = origFetch;
          }

          return {
            beforeTheta,
            afterFailTheta: Number(thetaInp.value),
            canvasReverted: canvas.toDataURL() === beforeImg,
          };
        });
        assert.ok(Math.abs(failedCommit.afterFailTheta - failedCommit.beforeTheta) < 1e-3, 'LOW-5: failed sidecar commit must revert displayed camera angle');
        assert.equal(failedCommit.canvasReverted, true, 'LOW-5: failed sidecar commit must repaint canvas back to saved state');

        // 5. LOW-2: Select 'bg_dust' on scene A, switch to scenes/wave1-physics-math/scene.js (which ALSO has 'bg_dust'), verify selection is cleared!
        const beforeSwitch = await cdp.evaluate(async () => {
          document.querySelector('#bounds-inspector .fm-bound-row[data-node-id="bg_dust"]').click();
          await new Promise((r) => setTimeout(r, 100));
          return document.getElementById('gizmo-readout')?.textContent || '';
        });
        assert.match(beforeSwitch, /bg_dust/, 'Expected bg_dust selected before scene switch');

        const switchRes = await fetch(`${studio.url}/api/scene/select`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Fremion-Token': meta.csrfToken,
          },
          body: JSON.stringify({ scenePath: 'scenes/wave1-physics-math/scene.js' }),
        });
        assert.equal(switchRes.status, 200, 'Expected HTTP 200 from /api/scene/select');

        let switchedState = null;
        for (let i = 0; i < 80; i++) {
          const snap = await cdp.evaluate(() => {
            const title = document.getElementById('scene-title')?.textContent || '';
            if (document.documentElement.dataset.fmReady !== 'true') return null;
            if (!title.includes('wave1-derivative-geometry-vi')) return null;
            return {
              title,
              readout: document.getElementById('gizmo-readout')?.textContent || '',
              hasSelectedRow: Boolean(document.querySelector('#bounds-inspector .fm-bound-row.is-selected')),
              gizmoHandles: document.querySelectorAll('#stage-gizmo [data-gizmo-handle]').length,
            };
          });
          if (snap) {
            switchedState = snap;
            break;
          }
          await sleep(150);
        }
        assert.ok(switchedState, 'Studio did not finish switching to wave1-physics-math/scene.js');
        assert.equal(switchedState.readout.includes('bg_dust'), false, `LOW-2: selection leaked onto bg_dust after scene switch: "${switchedState.readout}"`);
        assert.equal(switchedState.hasSelectedRow, false, 'LOW-2: inspector must not keep stale selected row after scene switch');
        assert.equal(switchedState.gizmoHandles, 0, 'LOW-2: stage gizmo must not keep stale handles after scene switch');

        const consoleErrors = cdp.getConsoleEvents().filter((ev) => ev.type === 'error' || ev.type === 'exception');
        assert.deepEqual(consoleErrors, [], `Expected 0 console errors in Studio remediation test, got: ${JSON.stringify(consoleErrors)}`);
      }, { width: 1920, height: 1080 });
    } finally {
      await studio.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
