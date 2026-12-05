import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

async function loadSdk(ctx) {
  return import(srcUrl(ctx.repoRoot, 'src/index.js'));
}

async function assertEntrypointsPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(ctx.repoRoot, 'src', 'index.js'));
}

function assertFiniteBounds(bounds, label) {
  assert.ok(bounds && typeof bounds === 'object', `${label}: expected bounds object`);
  for (const k of ['x', 'y', 'width', 'height']) {
    assert.ok(Number.isFinite(bounds[k]), `${label}: bounds.${k} must be finite, got ${bounds[k]}`);
  }
  assert.ok(bounds.width >= 0 && bounds.height >= 0, `${label}: width/height must be >= 0`);
}

function extractStaticModuleSpecifiers(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [];
  const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = re.exec(stripped)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function stripCommentsAndRegexes(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/(?:\\.|[^/\\\n])+\/[gimsuy]*/g, '""');
}

function moduleExportsSymbol(code, symbolName) {
  const esc = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const directRe = new RegExp(`export\\s+(?:async\\s+)?(?:class|function|const|let|var)\\s+${esc}\\b`);
  if (directRe.test(code)) return true;
  const namedRe = new RegExp(`export\\s*\\{[^}]*\\b${esc}\\b[^}]*\\}(?!\\s*from\\b)`);
  return namedRe.test(code);
}

async function assertFilePure(filePath, label) {
  const src = await fs.readFile(filePath, 'utf8');
  const sanitized = stripCommentsAndRegexes(src);
  assert.equal(/from\s+['"]node:/i.test(sanitized) || /import\s*\(\s*['"]node:/i.test(sanitized), false, `${label}: forbidden node:* import`);
  assert.equal(/\b(?:render|studio)\b/.test(
    extractStaticModuleSpecifiers(src).filter((s) => /(?:^|\/)(?:render|studio)(?:\/|$)/.test(s)).join(' '),
  ), false, `${label}: forbidden render/studio import`);
  assert.equal(/\bMath\.random\s*\(/.test(sanitized), false, `${label}: forbidden Math.random()`);
  assert.equal(/\bDate\.now\s*\(/.test(sanitized), false, `${label}: forbidden Date.now()`);
  assert.equal(/\bGeorgia\b/i.test(sanitized), false, `${label}: forbidden Georgia font reference`);
  assert.equal(/\b(?:three|WebGLRenderingContext|WebGL2RenderingContext|getContext\s*\(\s*['"]webgl)/i.test(sanitized), false, `${label}: forbidden WebGL/Three.js dependency`);
}

async function assertExportedSymbolPure(ctx, symbolName) {
  const sdk = await loadSdk(ctx);
  assert.ok(symbolName in sdk && sdk[symbolName] !== undefined, `${symbolName} must be exported from src/index.js`);

  const indexPath = path.join(ctx.repoRoot, 'src', 'index.js');
  const barrelVisited = new Set();
  const barrelQueue = [indexPath];
  const definingFiles = [];

  while (barrelQueue.length > 0) {
    const filePath = barrelQueue.shift();
    if (barrelVisited.has(filePath)) continue;
    barrelVisited.add(filePath);
    const code = await fs.readFile(filePath, 'utf8');
    if (moduleExportsSymbol(code, symbolName)) {
      definingFiles.push(filePath);
    }
    for (const spec of extractStaticModuleSpecifiers(code)) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        barrelQueue.push(path.resolve(path.dirname(filePath), spec));
      }
    }
  }

  assert.ok(definingFiles.length >= 1, `Expected defining module for "${symbolName}" reachable from src/index.js`);

  const visited = new Set();
  const queue = [...definingFiles];
  while (queue.length > 0) {
    const filePath = queue.shift();
    if (visited.has(filePath)) continue;
    visited.add(filePath);
    const rel = path.relative(ctx.repoRoot, filePath).replace(/\\/g, '/');
    await assertFilePure(filePath, `${symbolName} -> ${rel}`);
    const code = await fs.readFile(filePath, 'utf8');
    for (const spec of extractStaticModuleSpecifiers(code)) {
      assert.equal(spec.startsWith('node:'), false, `${rel}: forbidden node:* import "${spec}"`);
      assert.equal(/(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec), false, `${rel}: forbidden render/studio import "${spec}"`);
      if (spec.startsWith('./') || spec.startsWith('../')) {
        queue.push(path.resolve(path.dirname(filePath), spec));
      }
    }
  }
}

export const tests = [
  // =========================================================================
  // W2-CHEM Bounds & Failure Modes (T2-W2-01 .. T2-W2-05)
  // =========================================================================
  {
    id: 'T2-W2-01',
    tier: 2,
    feature: 'W2-CHEM',
    name: 'Molecule2D rejects invalid bond types, unknown orbital types, dangling atom references, and NaN coordinates loudly',
    async run(ctx) {
      await assertEntrypointsPresent(ctx);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }, { id: 'B', element: 'C', x: 80, y: 0 }],
          bonds: [{ from: 'A', to: 'B', type: 'quadruple' }],
        }),
        /Error|RangeError|TypeError/,
        'Unknown bond type "quadruple" must throw loudly',
      );

      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
          bonds: [{ from: 'A', to: 'MISSING_ATOM', type: 'single' }],
        }),
        /Error|RangeError|TypeError/,
        'Dangling bond atom reference must throw loudly',
      );

      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: NaN, y: 0 }],
        }),
        /Error|RangeError|TypeError/,
        'NaN atom coordinate must throw loudly',
      );

      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
          orbitals: [{ atomId: 'A', type: 'sp4d' }],
        }),
        /Error|RangeError|TypeError/,
        'Unknown orbital type "sp4d" must throw loudly',
      );

      assert.throws(() => new sdk.Molecule2D({ atoms: 'not-an-array' }), TypeError);
      assert.throws(() => new sdk.Molecule2D({ bondLength: 0 }), RangeError);
      assert.throws(() => new sdk.Molecule2D({ dashCount: 1 }), RangeError);
      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }],
          bonds: [{ from: 'A', to: 'A', type: 'single' }],
        }),
        Error,
        'Self-bond must throw loudly',
      );
      assert.throws(
        () => new sdk.Molecule2D({
          atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }, { id: 'B', element: 'O', x: 80, y: 0 }],
          electronArrows: [{ from: { atomId: 'A' }, to: { atomId: 'B' }, electrons: 3 }],
        }),
        RangeError,
      );
      const validMol = new sdk.Molecule2D({ atoms: [{ id: 'A', element: 'C', x: 0, y: 0 }] });
      assert.throws(
        () => validMol.animateMechanism(new sdk.Timeline({ fps: 60 }), { ease: 'nonexistent.ease' }),
        Error,
      );
      assert.throws(
        () => sdk.createReactionCoordinatePlot({ peakCoord: 0.99 }),
        RangeError,
      );
      assert.throws(
        () => sdk.createReactionCoordinatePlot({ reactantEnergy: 2.0, activationEnergy: 1.0, productEnergy: 0 }),
        RangeError,
      );
      assert.throws(
        () => sdk.syncStoichiometry(new sdk.Timeline({ fps: 60 }), {}, []),
        TypeError,
      );
    },
  },

  {
    id: 'T2-W2-02',
    tier: 2,
    feature: 'W2-CHEM',
    name: 'Molecule2D handles empty atom list, single isolated atom, and NFD Vietnamese normalization safely',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      const cam = new sdk.Camera();
      const emptyMol = new sdk.Molecule2D({ id: 'mol_empty', atoms: [], bonds: [] });
      assertFiniteBounds(emptyMol.getLocalBounds(), 'empty Molecule2D localBounds');
      assertFiniteBounds(emptyMol.getWorldBounds(), 'empty Molecule2D worldBounds');
      assertFiniteBounds(emptyMol.getScreenBounds(cam, 1920, 1080, 0), 'empty Molecule2D screenBounds');

      const nfdElement = 'Hiđro'.normalize('NFD');
      const nfdCharge = 'âm một'.normalize('NFD');
      const nfdLabel = 'Phân tử hiđro cô lập'.normalize('NFD');
      const singleAtom = new sdk.Molecule2D({
        id: 'mol_single',
        atoms: [{ id: 'H1', element: nfdElement, charge: nfdCharge, x: 0, y: 0, lonePairs: 1 }],
        bonds: [],
      });
      assertFiniteBounds(singleAtom.getLocalBounds(), 'single-atom Molecule2D localBounds');
      const serialized = JSON.stringify(singleAtom.atoms);
      assert.equal(serialized, serialized.normalize('NFC'), 'Molecule2D atom element & charge must normalize to NFC');

      const rxn = sdk.createReactionCoordinatePlot({
        reactantLabel: nfdLabel,
        productLabel: 'Sản phẩm'.normalize('NFD'),
        transitionLabel: 'Trạng thái chuyển tiếp ‡'.normalize('NFD'),
        xLabel: 'Tiến trình phản ứng'.normalize('NFD'),
        yLabel: 'Năng lượng'.normalize('NFD'),
      });
      assert.equal(rxn.axes.xLabel, 'Tiến trình phản ứng'.normalize('NFC'));
      assert.equal(rxn.axes.yLabel, 'Năng lượng'.normalize('NFC'));
    },
  },

  {
    id: 'T2-W2-03',
    tier: 2,
    feature: 'W2-CHEM',
    name: 'Molecule2D electron-pushing arrow handles degenerate zero-length endpoints and out-of-range subcurve progress',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      for (const electronProgress of [-0.5, 0, 1.5]) {
        const mol = new sdk.Molecule2D({
          id: `mol_degen_arrow_${electronProgress}`,
          atoms: [
            { id: 'A1', element: 'O', x: 0, y: 0, lonePairs: 2 },
            { id: 'A2', element: 'C', x: 0, y: 0 },
          ],
          electronArrows: [
            { from: { atomId: 'A1' }, to: { atomId: 'A2' }, electrons: 2, color: sdk.PALETTE.accentAmber },
            { from: { atomId: 'A1' }, to: { atomId: 'A2' }, electrons: 1, color: sdk.PALETTE.accentSlate },
          ],
          electronProgress,
        });
        assertFiniteBounds(mol.getLocalBounds(), `degenerate electron-arrow (${electronProgress}) localBounds`);
        assertFiniteBounds(mol.getWorldBounds(), `degenerate electron-arrow (${electronProgress}) worldBounds`);
        const subNeg = mol.getElectronArrowSubcurve(0, -0.5);
        const subOver = mol.getElectronArrowSubcurve(0, 1.5);
        assert.ok(subNeg instanceof sdk.VectorPath);
        assert.ok(subOver instanceof sdk.VectorPath);
        assertFiniteBounds(subNeg.getLocalBounds(), 'clamped subcurve(-0.5) bounds');
        assertFiniteBounds(subOver.getLocalBounds(), 'clamped subcurve(1.5) bounds');
      }
    },
  },

  {
    id: 'T2-W2-04',
    tier: 2,
    feature: 'W2-CHEM',
    name: 'Molecule2D satisfies R5 G3 0->500->120->500 non-linear frame seek invariance via headless thumbnail',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'mol-seek-500.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Molecule2D, MathExpr } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-04-mol-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 520;
export async function setup(ctx) {
  const mol = new Molecule2D({
    id: 'mol_sn2',
    y: -60,
    atoms: [
      { id: 'Nu', element: 'O', x: -240, y: 0, charge: -1, lonePairs: 3 },
      { id: 'C1', element: 'C', x: 0, y: 0 },
      { id: 'Br', element: 'Br', x: 240, y: 0, lonePairs: 3 },
    ],
    bonds: [{ from: 'C1', to: 'Br', type: 'single' }],
    electronArrows: [{ from: { atomId: 'Nu' }, to: { atomId: 'C1' }, electrons: 2, color: PALETTE.accentAmber }],
    electronProgress: 0,
    color: PALETTE.inkPure,
    bondColor: PALETTE.ink,
    arrowColor: PALETTE.accentAmber,
  });
  const eq = new MathExpr({
    id: 'sn2_eq',
    y: 220,
    fontSize: 40,
    latex: '\\\\text{Phản ứng thế } S_N2'.normalize('NFD'),
    color: PALETTE.inkPure,
  });
  ctx.stage.add(mol, eq);
  ctx.timeline.registerRoot(mol);
  ctx.timeline.action((p) => {
    mol.electronProgress = p;
    mol.rotation = p * 0.25;
  }, { at: 0, duration: 8.5, persist: true });
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const f0 = path.join(ctx.tempDir, 'mol-0.png');
      const f500a = path.join(ctx.tempDir, 'mol-500a.png');
      const f120 = path.join(ctx.tempDir, 'mol-120.png');
      const f500b = path.join(ctx.tempDir, 'mol-500b.png');
      for (const [fr, out] of [[0, f0], [500, f500a], [120, f120], [500, f500b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(fr), '--out', out]);
        assert.equal(res.code, 0, `thumbnail frame ${fr} failed:\n${res.stderr}`);
      }
      const b500a = await fs.readFile(f500a);
      const b120 = await fs.readFile(f120);
      const b500b = await fs.readFile(f500b);
      assert.notEqual(Buffer.compare(b500a, b120), 0, 'Frame 120 and frame 500 must differ');
      ctx.assert.assertBufferEqualDeterministic(b500a, b500b, 'Molecule2D seek 0->500->120->500');
    },
  },

  {
    id: 'T2-W2-05',
    tier: 2,
    feature: 'W2-CHEM',
    name: 'Molecule2D enforces R5 G2/G4: zero forbidden imports/PRNG/Georgia and flags > 2 chromatic accents in VisualAuditor',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Molecule2D, 'function', 'Molecule2D must be exported from src/index.js');

      await assertExportedSymbolPure(ctx, 'Molecule2D');
      await assertExportedSymbolPure(ctx, 'createReactionCoordinatePlot');
      await assertExportedSymbolPure(ctx, 'syncStoichiometry');

      const stage = new sdk.Stage({ width: 1920, height: 1080, seed: 305 });
      const tl = new sdk.Timeline({ fps: 60 });
      const mol = new sdk.Molecule2D({
        id: 'mol_3_accents',
        atoms: [
          { id: 'A', element: 'C', x: -100, y: 0 },
          { id: 'B', element: 'O', x: 100, y: 0 },
        ],
        bonds: [{ from: 'A', to: 'B', type: 'double' }],
        color: sdk.PALETTE.inkPure,
        bondColor: sdk.PALETTE.accentAmber,
      });
      const b1 = new sdk.HighlightBox({ x: -200, y: -150, width: 120, height: 60, color: sdk.PALETTE.accentSlate });
      const b2 = new sdk.HighlightBox({ x: 200, y: -150, width: 120, height: 60, color: sdk.PALETTE.accentCoral });
      stage.add(mol, b1, b2);

      const rep = sdk.auditSceneGeometry(stage, tl, [0]);
      assert.equal(rep.passed, false, 'Expected > 2 chromatic accents to fail auditSceneGeometry');
      assert.ok(
        rep.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
        `Expected accent-budget error, got ${JSON.stringify(rep.violations)}`,
      );
    },
  },

  // =========================================================================
  // W2-FIELD Bounds & Failure Modes (T2-W2-06 .. T2-W2-10)
  // =========================================================================
  {
    id: 'T2-W2-06',
    tier: 2,
    feature: 'W2-FIELD',
    name: 'VectorField2D rejects missing/non-function fn and inverted/zero-area domain ranges loudly',
    async run(ctx) {
      await assertEntrypointsPresent(ctx);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      assert.throws(() => new sdk.VectorField2D({ fn: null }), TypeError);
      assert.throws(() => new sdk.VectorField2D({ fn: () => ({ vx: 1, vy: 0 }), xRange: [2, 2] }), RangeError);
      assert.throws(() => new sdk.VectorField2D({ fn: () => ({ vx: 1, vy: 0 }), yRange: [4, -4] }), RangeError);
      assert.throws(() => new sdk.VectorField2D({ fn: () => ({ vx: 1, vy: 0 }), width: 0 }), RangeError);
    },
  },

  {
    id: 'T2-W2-07',
    tier: 2,
    feature: 'W2-FIELD',
    name: 'VectorField2D terminates RK4 streamlines cleanly at singularities (1/r^2 poles) and NaN/Infinity field returns',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const poleField = new sdk.VectorField2D({
        id: 'vf_pole',
        width: 800,
        height: 480,
        xRange: [-2, 2],
        yRange: [-2, 2],
        fn: (x, y) => {
          const r2 = x * x + y * y;
          if (r2 < 1e-12) return { vx: Infinity, vy: NaN };
          const r3 = Math.pow(r2, 1.5);
          return { vx: x / r3, vy: y / r3 };
        },
        showStreamlines: true,
        streamSeeds: [[0, 0], [0.01, 0], [-0.01, 0.01], [0.5, 0.5]],
        singularities: [{ x: 0, y: 0, radius: 0.1 }],
      });
      const streamlines = poleField.computeStreamlines(0);
      assert.ok(Array.isArray(streamlines) && streamlines.length >= 1);
      for (const line of streamlines) {
        for (const pt of line) {
          assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.px) && Number.isFinite(pt.py),
            `Expected finite streamline point, got ${JSON.stringify(pt)}`);
        }
      }
      assertFiniteBounds(poleField.getLocalBounds(), 'pole VectorField2D localBounds');
      assertFiniteBounds(poleField.getWorldBounds(), 'pole VectorField2D worldBounds');

      const nanField = new sdk.VectorField2D({
        id: 'vf_nan',
        width: 600,
        height: 400,
        xRange: [-1, 1],
        yRange: [-1, 1],
        fn: () => ({ vx: NaN, vy: Infinity }),
        showArrows: true,
        showStreamlines: true,
      });
      assertFiniteBounds(nanField.getLocalBounds(), 'NaN VectorField2D localBounds');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'vf-pole-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, VectorField2D } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-07-vf-pole';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  ctx.stage.add(new VectorField2D({
    id: 'vf_dipole',
    width: 820,
    height: 480,
    xRange: [-2, 2],
    yRange: [-2, 2],
    fn: (x, y) => {
      const r2 = x * x + y * y;
      if (r2 < 1e-12) return { vx: Infinity, vy: NaN };
      const r3 = Math.pow(r2, 1.5);
      return { vx: x / r3, vy: y / r3 };
    },
    showStreamlines: true,
    streamSeeds: [[0, 0], [0.05, 0], [-0.05, 0.05], [0.6, 0.6]],
    singularities: [{ x: 0, y: 0, radius: 0.05 }],
    streamColor: PALETTE.accentSlate,
    arrowColor: PALETTE.inkPure,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      const outPng = path.join(ctx.tempDir, 'vf-pole.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `pole thumbnail failed:\n${res.stderr}`);
      ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(outPng), 4);
    },
  },

  {
    id: 'T2-W2-08',
    tier: 2,
    feature: 'W2-FIELD',
    name: 'VectorField2D handles zero-magnitude null field (0, 0) and extreme magnitude (1e6, 1e6) without NaN or domain escape',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const nullField = new sdk.VectorField2D({
        id: 'vf_zero',
        width: 720,
        height: 420,
        xRange: [-2, 2],
        yRange: [-2, 2],
        fn: () => ({ vx: 0, vy: 0 }),
        showArrows: true,
        showStreamlines: true,
      });
      const bZero = nullField.getLocalBounds();
      assertFiniteBounds(bZero, 'zero-field localBounds');

      const hugeField = new sdk.VectorField2D({
        id: 'vf_huge',
        width: 720,
        height: 420,
        xRange: [-2, 2],
        yRange: [-2, 2],
        fn: () => ({ vx: 1e6, vy: 1e6 }),
        showArrows: true,
        showStreamlines: true,
      });
      const bHuge = hugeField.getLocalBounds();
      assertFiniteBounds(bHuge, 'huge-field localBounds');
      assert.ok(bHuge.width <= 760 && bHuge.height <= 460,
        `VectorField2D arrows/streamlines must remain bounded near domain (got ${JSON.stringify(bHuge)})`);
    },
  },

  {
    id: 'T2-W2-09',
    tier: 2,
    feature: 'W2-FIELD',
    name: 'VectorField2D satisfies R5 G3 0->500->120->500 non-linear frame seek invariance via headless thumbnail',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'vf-seek-500.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, VectorField2D } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-09-vf-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 520;
export async function setup(ctx) {
  ctx.stage.add(new VectorField2D({
    id: 'vf_500',
    width: 860,
    height: 500,
    xRange: [-3, 3],
    yRange: [-2, 2],
    fn: (x, y, t) => ({ vx: -y * Math.cos(t), vy: x * Math.sin(t + 0.5) }),
    showArrows: true,
    showStreamlines: true,
    arrowColor: PALETTE.inkPure,
    streamColor: PALETTE.accentSlate,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const f500a = path.join(ctx.tempDir, 'vf500a.png');
      const f120 = path.join(ctx.tempDir, 'vf120.png');
      const f500b = path.join(ctx.tempDir, 'vf500b.png');
      for (const [fr, out] of [[0, path.join(ctx.tempDir, 'vf0.png')], [500, f500a], [120, f120], [500, f500b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(fr), '--out', out]);
        assert.equal(res.code, 0, `thumbnail frame ${fr} failed:\n${res.stderr}`);
      }
      const b500a = await fs.readFile(f500a);
      const b120 = await fs.readFile(f120);
      const b500b = await fs.readFile(f500b);
      assert.notEqual(Buffer.compare(b500a, b120), 0, 'Frame 120 and 500 must differ for time-varying field');
      ctx.assert.assertBufferEqualDeterministic(b500a, b500b, 'VectorField2D seek 0->500->120->500');
    },
  },

  {
    id: 'T2-W2-10',
    tier: 2,
    feature: 'W2-FIELD',
    name: 'VectorField2D rejects unknown backdrop mode or missing potentialFn, enforces R5 G2 purity, and triggers VisualAuditor safe-margin error',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.VectorField2D, 'function', 'VectorField2D must be exported from src/index.js');

      await assertExportedSymbolPure(ctx, 'VectorField2D');
      await assertExportedSymbolPure(ctx, 'integrateStreamlineRK4');
      await assertExportedSymbolPure(ctx, 'sampleScalarOperator');

      assert.throws(
        () => new sdk.VectorField2D({
          fn: (x, y) => ({ vx: -y, vy: x }),
          backdropMode: 'rainbow-heatmap',
        }),
        RangeError,
        'Unknown backdropMode must throw RangeError',
      );
      assert.throws(
        () => new sdk.VectorField2D({
          fn: (x, y) => ({ vx: -y, vy: x }),
          backdropMode: 'potential',
        }),
        RangeError,
        'backdropMode="potential" without potentialFn must throw RangeError',
      );

      const stage = new sdk.Stage({ width: 1920, height: 1080, seed: 310 });
      const tl = new sdk.Timeline({ fps: 60 });
      const oversized = new sdk.VectorField2D({
        id: 'vf_oversized',
        width: 1900,
        height: 1040,
        xRange: [-3, 3],
        yRange: [-2, 2],
        fn: (x, y) => ({ vx: -y, vy: x }),
      });
      stage.add(oversized);
      const rep = sdk.auditSceneGeometry(stage, tl, [0]);
      assert.equal(rep.passed, false, 'Oversized VectorField2D violating safe-margin/negative-space must fail audit');
    },
  },

  // =========================================================================
  // W2-OPTICS Bounds & Failure Modes (T2-W2-11 .. T2-W2-15)
  // =========================================================================
  {
    id: 'T2-W2-11',
    tier: 2,
    feature: 'W2-OPTICS',
    name: 'WaveOptics exact sinc(0) = 1 limit and near-zero coordinate (1e-12) produce finite NaN-free intensity',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');
      assert.equal(typeof sdk.sinc, 'function', 'sinc must be exported from src/index.js');
      assert.equal(sdk.sinc(0), 1);
      assert.ok(Math.abs(sdk.sinc(1e-12) - 1.0) < 1e-12);

      const wo = new sdk.WaveOptics({
        id: 'wo_sinc0',
        width: 900,
        height: 440,
        wavelength: 550e-9,
        slitWidth: 25e-6,
        slitSeparation: 100e-6,
        screenDistance: 1.0,
        yRange: [-0.04, 0.04],
      });
      assertFiniteBounds(wo.getLocalBounds(), 'WaveOptics sinc(0) localBounds');
      for (const y of [0, 1e-12, -1e-12]) {
        const res = wo.evaluateIntensity(y);
        assert.ok(res && Number.isFinite(res.intensity) && Math.abs(res.intensity - 1.0) < 1e-6,
          `Expected evaluateIntensity(${y}).intensity ~= 1.0 without 0/0 NaN, got ${JSON.stringify(res)}`);
      }
    },
  },

  {
    id: 'T2-W2-12',
    tier: 2,
    feature: 'W2-OPTICS',
    name: 'WaveOptics treats slitWidth === 0 as valid diffraction=1 and rejects slitWidth < 0, non-positive wavelength/screenDistance, and invalid params',
    async run(ctx) {
      await assertEntrypointsPresent(ctx);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const pointSlit = new sdk.WaveOptics({
        id: 'wo_point_slit',
        slitCount: 1,
        wavelength: 500e-9,
        slitWidth: 0,
        screenDistance: 1,
        yRange: [-0.05, 0.05],
      });
      assert.equal(pointSlit.evaluateIntensity(0.02).diffraction, 1, 'slitWidth: 0 must yield ideal diffraction === 1');

      const badConfigs = [
        { wavelength: 0, slitWidth: 20e-6, screenDistance: 1 },
        { wavelength: -500e-9, slitWidth: 20e-6, screenDistance: 1 },
        { wavelength: 500e-9, slitWidth: -1e-6, screenDistance: 1 },
        { wavelength: 500e-9, slitWidth: 20e-6, screenDistance: 0 },
        { wavelength: 500e-9, slitWidth: 20e-6, slitSeparation: 0, slitCount: 2, screenDistance: 1 },
        { wavelength: 500e-9, slitWidth: 20e-6, slitSeparation: -1e-5, screenDistance: 1 },
      ];
      for (const cfg of badConfigs) {
        assert.throws(() => new sdk.WaveOptics(cfg), RangeError, `Expected RangeError for ${JSON.stringify(cfg)}`);
      }
      const badTypeConfigs = [
        { wavelength: NaN, slitWidth: 20e-6, screenDistance: 1 },
        { wavelength: Infinity, slitWidth: 20e-6, screenDistance: 1 },
      ];
      for (const cfg of badTypeConfigs) {
        assert.throws(() => new sdk.WaveOptics(cfg), TypeError, `Expected TypeError for ${JSON.stringify(cfg)}`);
      }
      assert.throws(
        () => pointSlit.animateScreenScan(new sdk.Timeline({ fps: 60 }), -0.02, 0.02, { ease: 'bad.ease' }),
        Error,
      );
    },
  },

  {
    id: 'T2-W2-13',
    tier: 2,
    feature: 'W2-OPTICS',
    name: 'WaveOptics handles extreme slit/wavelength ratios (a << lambda isotropic & a >> lambda narrow lobe) without NaN',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const isotropic = new sdk.WaveOptics({
        id: 'wo_iso',
        width: 800,
        height: 400,
        wavelength: 1000e-9,
        slitWidth: 50e-9,
        slitSeparation: 0,
        screenDistance: 1.0,
        yRange: [-0.05, 0.05],
        slitCount: 1,
      });
      const narrow = new sdk.WaveOptics({
        id: 'wo_narrow',
        width: 800,
        height: 400,
        wavelength: 400e-9,
        slitWidth: 40e-6,
        slitSeparation: 0,
        screenDistance: 1.0,
        yRange: [-0.05, 0.05],
        slitCount: 1,
      });
      assertFiniteBounds(isotropic.getLocalBounds(), 'WaveOptics isotropic bounds');
      assertFiniteBounds(narrow.getLocalBounds(), 'WaveOptics narrow bounds');
      assert.ok(isotropic.evaluateIntensity(0.02).diffraction > narrow.evaluateIntensity(0.02).diffraction);
    },
  },

  {
    id: 'T2-W2-14',
    tier: 2,
    feature: 'W2-OPTICS',
    name: 'WaveOptics Signal/Computed phasors and traveling wave pass R5 G3 0->500->120->500 seek invariance',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'optics-seek-500.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, WaveOptics, Signal, Computed } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-14-optics-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 520;
export async function setup(ctx) {
  const phase = new Signal(0, { name: 'phase' });
  const envAmp = new Computed(() => 0.5 + 0.5 * Math.cos(phase.value), { name: 'envAmp' });
  const wo = new WaveOptics({
    id: 'wo_500',
    width: 880,
    height: 460,
    wavelength: 550e-9,
    slitWidth: 20e-6,
    slitSeparation: 100e-6,
    screenDistance: 1.0,
    yRange: [-0.04, 0.04],
    showWavefronts: true,
    showPhasorClock: true,
    phase,
    intensityColor: PALETTE.accentSlate,
    phasorPrimaryColor: PALETTE.inkPure,
  });
  ctx.stage.add(wo);
  ctx.timeline.registerRoot(wo);
  ctx.timeline.to(phase, { value: Math.PI * 4 }, { at: 0, duration: 8.5, ease: 'linear' });
  ctx.timeline.action(() => {
    wo.opacity = 0.6 + 0.4 * envAmp.value;
  }, { at: 0, duration: 8.5, persist: true });
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const f500a = path.join(ctx.tempDir, 'wo500a.png');
      const f120 = path.join(ctx.tempDir, 'wo120.png');
      const f500b = path.join(ctx.tempDir, 'wo500b.png');
      for (const [fr, out] of [[0, path.join(ctx.tempDir, 'wo0.png')], [500, f500a], [120, f120], [500, f500b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(fr), '--out', out]);
        assert.equal(res.code, 0, `thumbnail frame ${fr} failed:\n${res.stderr}`);
      }
      const b500a = await fs.readFile(f500a);
      const b120 = await fs.readFile(f120);
      const b500b = await fs.readFile(f500b);
      assert.notEqual(Buffer.compare(b500a, b120), 0, 'WaveOptics frame 120 and 500 must differ');
      ctx.assert.assertBufferEqualDeterministic(b500a, b500b, 'WaveOptics seek 0->500->120->500');
      ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(f500a), 4);
    },
  },

  {
    id: 'T2-W2-15',
    tier: 2,
    feature: 'W2-OPTICS',
    name: 'WaveOptics enforces R5 G2/G5 purity (zero node:*/Math.random/Date.now/Georgia/WebGL) and tracks Camera bounds cleanly',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.WaveOptics, 'function', 'WaveOptics must be exported from src/index.js');

      await assertExportedSymbolPure(ctx, 'WaveOptics');
      await assertExportedSymbolPure(ctx, 'sinc');
      await assertExportedSymbolPure(ctx, 'computeFraunhoferIntensity');
      await assertExportedSymbolPure(ctx, 'computePhasorVectors');

      const cam = new sdk.Camera({ x: 0, y: 0, zoom: 1.0 });
      const wo = new sdk.WaveOptics({
        id: 'wo_offscreen',
        x: 1700,
        y: 0,
        width: 600,
        height: 360,
        wavelength: 550e-9,
        slitWidth: 20e-6,
        slitSeparation: 100e-6,
        screenDistance: 1.0,
        yRange: [-0.04, 0.04],
      });
      const sb = wo.getScreenBounds(cam, 1920, 1080, 0);
      assert.ok(sb.x + sb.width > 1920, 'Off-canvas WaveOptics must report out-of-viewport screenBounds');

      const stage = new sdk.Stage({ width: 1920, height: 1080, seed: 315 });
      const tl = new sdk.Timeline({ fps: 60 });
      stage.add(wo);
      const rep = sdk.auditSceneGeometry(stage, tl, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.rule === 'clipping' && v.severity === 'error'));
    },
  },

  // =========================================================================
  // W2-ISO3D Bounds & Failure Modes (T2-W2-16 .. T2-W2-20)
  // =========================================================================
  {
    id: 'T2-W2-16',
    tier: 2,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D handles degenerate conic cutting planes through cone apex (point, line, intersecting lines) safely',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const cam = new sdk.Camera();
      for (const conicPreset of ['ellipse', 'parabola', 'hyperbola']) {
        const iso = new sdk.Iso3D({
          id: `iso_apex_${conicPreset}`,
          shape: 'double-cone',
          conicPreset,
          width: 220,
          height: 340,
          depth: 220,
          showSlice: true,
          sliceY: 0, // directly through double-cone apex
          sliceColor: sdk.PALETTE.accentSlate,
        });
        const conic = iso.getConicSection();
        assert.ok(conic && typeof conic.kind === 'string', 'Expected non-null degenerate conic section at apex');
        assert.ok(conic.kind.startsWith('degenerate-') || ['ellipse', 'parabola', 'hyperbola'].includes(conic.kind));
        assertFiniteBounds(iso.getLocalBounds(), `apex ${conicPreset} localBounds`);
        assertFiniteBounds(iso.getWorldBounds(), `apex ${conicPreset} worldBounds`);
        assertFiniteBounds(iso.getScreenBounds(cam, 1920, 1080, 0), `apex ${conicPreset} screenBounds`);
      }
    },
  },

  {
    id: 'T2-W2-17',
    tier: 2,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D handles cutting planes outside cone bounds, 0x0x0 degenerate dims, and gimbal poles (±pi/2)',
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const cam = new sdk.Camera();
      for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
        const isoZero = new sdk.Iso3D({
          shape: 'double-cone',
          width: 0,
          height: 0,
          depth: 0,
          pitch,
          showSlice: true,
          sliceY: 999,
        });
        assertFiniteBounds(isoZero.getLocalBounds(), `0x0x0 pitch=${pitch} localBounds`);
        assertFiniteBounds(isoZero.getScreenBounds(cam, 1920, 1080, 0), `0x0x0 pitch=${pitch} screenBounds`);

        const isoFar = new sdk.Iso3D({
          shape: 'double-cone',
          conicPreset: 'ellipse',
          width: 200,
          height: 300,
          depth: 200,
          pitch,
          showSlice: true,
          sliceY: 5000,
        });
        const farConic = isoFar.getConicSection();
        assert.ok(farConic && Array.isArray(farConic.branches) && Array.isArray(farConic.planeCorners),
          'Expanded Iso3D must expose finite getConicSection()');
        assertFiniteBounds(isoFar.getLocalBounds(), `far slice pitch=${pitch} localBounds`);
      }
    },
  },

  {
    id: 'T2-W2-18',
    tier: 2,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D handles zero/collinear torque (r x F = 0) and zero angular momentum L without 0/0 NaN arrowheads',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');
      assert.equal(typeof sdk.computeTorque, 'function', 'computeTorque must be exported from src/index.js');

      const collinearTau = sdk.computeTorque([100, 0, 0], [200, 0, 0]);
      assert.equal(collinearTau.magnitude, 0, 'Collinear r || F must produce torque magnitude === 0');

      const iso = new sdk.Iso3D({
        id: 'iso_zero_torque',
        shape: 'cylinder',
        width: 160,
        height: 160,
        depth: 160,
        torqueSpec: {
          r: [100, 0, 0],
          F: [200, 0, 0], // collinear => r x F = [0, 0, 0]
          L: [0, 0, 0],
          torqueColor: sdk.PALETTE.accentAmber,
        },
        vectors: [{ label: 'τ', from: [0, 0, 0], to: [0, 0, 0], color: sdk.PALETTE.accentAmber }],
      });
      assert.ok(Array.isArray(iso.getResolvedVectors()) && iso.getResolvedVectors().length >= 1);
      assertFiniteBounds(iso.getLocalBounds(), 'zero-torque Iso3D localBounds');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'iso-zero-torque.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Iso3D } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-18-iso-zero-torque';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export async function setup(ctx) {
  ctx.stage.add(new Iso3D({
    id: 'iso_zero_t',
    shape: 'cylinder',
    width: 160,
    height: 160,
    depth: 160,
    stroke: PALETTE.inkPure,
    torqueSpec: {
      r: [100, 0, 0],
      F: [200, 0, 0],
      L: [0, 0, 0],
      torqueColor: PALETTE.accentAmber,
    },
    vectors: [{ label: 'τ', from: [0, 0, 0], to: [0, 0, 0], color: PALETTE.accentAmber }],
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      const outPng = path.join(ctx.tempDir, 'iso-zero-torque.png');
      const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '0', '--out', outPng]);
      assert.equal(res.code, 0, `zero-torque Iso3D thumbnail failed:\n${res.stderr}`);
      ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(outPng), 4);
    },
  },

  {
    id: 'T2-W2-19',
    tier: 2,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D animated conic tilt + rotating torque vector satisfies R5 G3 0->500->120->500 seek invariance',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');

      const probe = new sdk.Iso3D({ shape: 'double-cone', conicPreset: 'hyperbola', showSlice: true });
      assert.equal(probe.getConicSection()?.kind, 'hyperbola', 'Expanded Iso3D must support conicPreset="hyperbola"');

      const importUrl = srcUrl(ctx.repoRoot, 'src/index.js');
      const scenePath = path.join(ctx.tempDir, 'iso-seek-500.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Iso3D } from ${JSON.stringify(importUrl)};
export const id = 't2-w2-19-iso-seek';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 520;
export async function setup(ctx) {
  const iso = new Iso3D({
    id: 'iso_500',
    shape: 'double-cone',
    width: 240,
    height: 360,
    depth: 240,
    showSlice: true,
    sliceY: 40,
    sliceTilt: 0.15,
    stroke: PALETTE.inkPure,
    sliceColor: PALETTE.accentSlate,
    torqueSpec: {
      r: [80, 0, 0],
      F: [0, 0, 100],
      L: [0, 130, 0],
      torqueColor: PALETTE.accentAmber,
    },
  });
  ctx.stage.add(iso);
  ctx.timeline.registerRoot(iso);
  ctx.timeline.to(iso, { yaw: Math.PI * 1.4, sliceTilt: 1.35 }, { at: 0, duration: 8.5, ease: 'linear' });
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const f500a = path.join(ctx.tempDir, 'iso500a.png');
      const f120 = path.join(ctx.tempDir, 'iso120.png');
      const f500b = path.join(ctx.tempDir, 'iso500b.png');
      for (const [fr, out] of [[0, path.join(ctx.tempDir, 'iso0.png')], [500, f500a], [120, f120], [500, f500b]]) {
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(fr), '--out', out]);
        assert.equal(res.code, 0, `thumbnail frame ${fr} failed:\n${res.stderr}`);
      }
      const b500a = await fs.readFile(f500a);
      const b120 = await fs.readFile(f120);
      const b500b = await fs.readFile(f500b);
      assert.notEqual(Buffer.compare(b500a, b120), 0, 'Iso3D frame 120 and 500 must differ');
      ctx.assert.assertBufferEqualDeterministic(b500a, b500b, 'Iso3D seek 0->500->120->500');
    },
  },

  {
    id: 'T2-W2-20',
    tier: 2,
    feature: 'W2-ISO3D',
    name: 'Expanded Iso3D enforces pure 2.5D Canvas2D (zero WebGL/Math.random/Date.now) and rejects invalid conic/vector specs loudly',
    async run(ctx) {
      await assertEntrypointsPresent(ctx);
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.Iso3D, 'function', 'Iso3D must be exported from src/index.js');
      assert.ok(Array.isArray(sdk.CONIC_PRESETS) && sdk.CONIC_PRESETS.includes('hyperbola'));

      await assertExportedSymbolPure(ctx, 'Iso3D');
      await assertExportedSymbolPure(ctx, 'computeTorque');
      await assertExportedSymbolPure(ctx, 'CONIC_PRESETS');

      assert.throws(
        () => new sdk.Iso3D({ shape: 'double-cone', conicPreset: 'invalid-conic-shape', showSlice: true }),
        RangeError,
        'Unknown conicPreset must throw RangeError',
      );
      assert.throws(() => new sdk.Iso3D({ shape: 'double-cone', sliceSamples: 4 }), RangeError);
      assert.throws(() => new sdk.Iso3D({ shape: 'double-cone', sliceNormal: [0, 0, 0] }), RangeError);
      assert.throws(() => new sdk.Iso3D({ vectors: 'bad' }), TypeError);
      assert.throws(() => new sdk.Iso3D({ torqueSpec: { r: [1, 0, 0] } }), TypeError);
    },
  },
];
