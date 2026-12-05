import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

async function loadSdk(ctx) {
  return import(srcUrl(ctx.repoRoot, 'src/index.js'));
}

function assertSelfRepairContract(result, label) {
  assert.ok(result && typeof result === 'object', `${label}: expected result object`);
  assert.equal(typeof result.passed, 'boolean', `${label}: result.passed must be a boolean`);
  assert.equal(typeof result.escalated, 'boolean', `${label}: result.escalated must be a boolean`);
  assert.ok(Number.isInteger(result.iterations) && result.iterations >= 1, `${label}: result.iterations must be >= 1`);
  assert.ok(Array.isArray(result.repairHistory), `${label}: result.repairHistory must be an array`);
  assert.ok(result.auditReport && typeof result.auditReport === 'object', `${label}: result.auditReport missing`);
  assert.equal(typeof result.sceneSource, 'string', `${label}: result.sceneSource missing`);
}

async function runRealGeometryAudit(sdk, sceneSource, frames = [0]) {
  const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(sceneSource)}`;
  const mod = await import(moduleUrl);
  const sceneDef = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
  const comp = new sdk.Composition(sceneDef);
  const compCtx = await comp.setup({});
  return sdk.auditSceneGeometry(compCtx.stage, compCtx.timeline, frames, {
    evaluateFrame: (f) => comp.evaluate(f, compCtx),
  });
}

async function runRealFullAudit(sdk, blueprint, sceneSource, frames = [0]) {
  return sdk.runVisualAudit(
    {
      id: blueprint.id,
      width: blueprint.width,
      height: blueprint.height,
      fps: blueprint.fps,
      durationInFrames: blueprint.durationInFrames,
      moduleSource: sceneSource,
    },
    { sceneSource, frames },
  );
}

function makeTextElement(id, text, x, y, width, height, opts = {}) {
  return {
    id,
    type: 'text',
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: opts.color ?? '#F5F5F7',
    backgroundColor: 'transparent',
    opacity: 100,
    text: text.normalize('NFC'),
    originalText: text.normalize('NFC'),
    fontSize: opts.fontSize ?? 32,
    fontFamily: 1,
    textAlign: 'center',
    verticalAlign: 'middle',
    containerId: null,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: 1337,
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        nodeType: 'TextNode',
        nodeId: id,
        beatId: opts.beatId ?? 'beat_01',
        enterAt: opts.enterAt ?? 0,
        duration: 0.25,
        ease: 'expo.out',
        initialOpacity: 1,
        targetOpacity: 1,
        exitAt: opts.exitAt ?? 2.7,
        exitDuration: 0.2,
      },
    },
  };
}

function makeVectorRectElement(id, x, y, width, height, opts = {}) {
  return {
    id,
    type: 'rectangle',
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: opts.strokeColor ?? '#F5F5F7',
    backgroundColor: opts.backgroundColor ?? '#101014',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 0,
    roundness: { type: 3 },
    opacity: 100,
    frameId: 'frame_shot_1',
    boundElements: null,
    seed: 901,
    version: 1,
    isDeleted: false,
    customData: {
      fremion: {
        nodeType: 'VectorPath',
        nodeId: id,
        beatId: opts.beatId ?? 'beat_01',
        enterAt: opts.enterAt ?? 0,
        duration: 0.25,
        ease: 'expo.out',
        initialOpacity: 1,
        targetOpacity: 1,
        exitAt: opts.exitAt ?? 2.7,
        exitDuration: 0.2,
      },
    },
  };
}

export const tests = [
  {
    id: 't1-w2-dir-01',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves synthetic overlap violation and reaches passed === true',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.runDirectorPipeline, 'function', 'runDirectorPipeline must be exported from src/index.js');
      assert.equal(typeof sdk.repairSceneBlueprint, 'function', 'repairSceneBlueprint must be exported from src/index.js');

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });
      const board = sdk.briefToExcalidraw(brief);
      const focal = board.elements.find((e) => e.id === 'beat_01_focal');
      assert.ok(focal, 'Expected beat_01_focal in storyboard');

      board.elements.push(
        makeTextElement(
          'overlap_intruder',
          'Phần tử chồng lấn trực tiếp'.normalize('NFC'),
          focal.x + 20,
          focal.y + 10,
          focal.width,
          focal.height,
        ),
      );

      // Path A: real Excalidraw -> SceneBlueprint -> VisualAuditor -> repairSceneBlueprint closed loop
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealGeometryAudit(sdk, src, [0]);
      assert.equal(rep.passed, false, 'Expected initial mutated storyboard to fail overlap audit');
      assert.ok(rep.violations.some((v) => v.severity === 'error' && v.rule === 'overlap'));
      for (let iter = 0; iter < 5 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep);
        src = sdk.generateSceneModule(bp);
        rep = await runRealGeometryAudit(sdk, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected repairSceneBlueprint loop to resolve overlap: ${JSON.stringify(rep.violations)}`);

      // Path B: real runDirectorPipeline(brief, { auditFn }) loop
      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 5,
        auditMode: 'geometry',
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const targetA = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
            const targetB = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_narration');
            assert.ok(targetA && targetB);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'overlap',
                  nodeIds: [targetA.id, targetB.id],
                  details: {
                    areaPx: 12000,
                    boxA: { x: 560, y: 335, width: 800, height: 120 },
                    boxB: { x: 560, y: 355, width: 800, height: 120 },
                  },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 12000 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-01');
      assert.equal(result.passed, true, `Expected overlap to be repaired: ${JSON.stringify(result.auditReport.violations)}`);
      assert.equal(result.escalated, false);
      assert.equal(result.escalationReport, null);
      assert.ok(result.repairHistory.length >= 1, 'Expected >= 1 repair step recorded in repairHistory');
      assert.equal(result.auditReport.passed, true);
      assert.equal(
        result.auditReport.violations.some((v) => v.severity === 'error' && v.rule === 'overlap'),
        false,
        'Final auditReport must have zero overlap errors',
      );

      const outPath = path.join(ctx.tempDir, 'repaired-overlap.mjs');
      await fs.writeFile(outPath, result.sceneSource, 'utf8');
      await execFileAsync(process.execPath, ['--check', outPath], { windowsHide: true });
    },
  },

  {
    id: 't1-w2-dir-02',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves clipping violation (off-canvas node) deterministically',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.DirectorPipeline, 'function', 'DirectorPipeline must be exported from src/index.js');

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#60A5FA'] });
      const board = sdk.briefToExcalidraw(brief);
      board.elements.push(
        makeTextElement(
          'clipping_node',
          'Nhãn vượt biên màn hình 1920x1080'.normalize('NFC'),
          1720,
          360,
          540,
          80,
          { fontSize: 40 },
        ),
      );

      // Path A: real Excalidraw clipping detection -> repairSceneBlueprint -> real audit pass
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealGeometryAudit(sdk, src, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.severity === 'error' && v.rule === 'clipping'));
      for (let iter = 0; iter < 5 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep);
        src = sdk.generateSceneModule(bp);
        rep = await runRealGeometryAudit(sdk, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected clipping loop to pass: ${JSON.stringify(rep.violations)}`);

      // Path B: DirectorPipeline.run with canonical details.bounds clipping violation
      const pipeline = new sdk.DirectorPipeline({ maxIterations: 5, auditMode: 'geometry' });
      const result = await pipeline.run(brief, {
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
            assert.ok(target);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'clipping',
                  nodeIds: [target.id],
                  details: {
                    bounds: { x: 1720, y: 360, width: 540, height: 80 },
                    stageWidth: 1920,
                    stageHeight: 1080,
                    edges: { left: false, top: false, right: true, bottom: false },
                  },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-02');
      assert.equal(result.passed, true, `Expected clipping to be repaired: ${JSON.stringify(result.auditReport.violations)}`);
      assert.equal(result.escalated, false);
      assert.equal(result.escalationReport, null);
      assert.ok(result.repairHistory.length >= 1);
      assert.equal(
        result.auditReport.violations.some((v) => v.severity === 'error' && v.rule === 'clipping'),
        false,
        'Final auditReport must have zero clipping errors',
      );
    },
  },

  {
    id: 't1-w2-dir-03',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves safe-margin violation (including TimelineRuler HUD y > 948 zone)',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });
      const board = sdk.briefToExcalidraw(brief);

      board.elements.push(
        makeTextElement(
          'safe_margin_intruder',
          'Chú thích vi phạm vùng an toàn dưới'.normalize('NFC'),
          40,
          960,
          620,
          64,
        ),
      );

      // Path A: real Excalidraw safe-margin violation -> repairSceneBlueprint -> real audit pass
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealGeometryAudit(sdk, src, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.severity === 'error' && v.rule === 'safe-margin'));
      for (let iter = 0; iter < 5 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep);
        src = sdk.generateSceneModule(bp);
        rep = await runRealGeometryAudit(sdk, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected safe-margin loop to pass: ${JSON.stringify(rep.violations)}`);

      // Path B: runDirectorPipeline with canonical details.bounds safe-margin violation
      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 5,
        auditMode: 'geometry',
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_narration');
            assert.ok(target);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'safe-margin',
                  nodeIds: [target.id],
                  details: {
                    nodeType: 'TextNode',
                    bounds: { x: 40, y: 960, width: 620, height: 64 },
                    safeBox: { left: 120, top: 80, right: 1800, bottom: 948 },
                    hasTimelineRuler: true,
                  },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-03');
      assert.equal(result.passed, true, `Expected safe-margin violation repaired: ${JSON.stringify(result.auditReport.violations)}`);
      assert.equal(result.escalated, false);
      assert.ok(result.repairHistory.length >= 1);
      assert.equal(
        result.auditReport.violations.some((v) => v.severity === 'error' && v.rule === 'safe-margin'),
        false,
        'Final auditReport must have zero safe-margin errors',
      );
    },
  },

  {
    id: 't1-w2-dir-04',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves negative-space violation (< 60% unobstructed canvas) with dimOpacity <= 0.15',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.ok(sdk.DEFAULT_REPAIR_OPTIONS && sdk.DEFAULT_REPAIR_OPTIONS.dimOpacity <= 0.15,
        `DEFAULT_REPAIR_OPTIONS.dimOpacity must be <= 0.15, got ${sdk.DEFAULT_REPAIR_OPTIONS?.dimOpacity}`);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: [] });
      const board = sdk.briefToExcalidraw(brief);

      // Inject 3 large non-overlapping VectorPath panels (NOT HighlightBox, which VisualAuditor excludes via allowOverlap)
      // Placed cleanly around beat_01 elements so negative-space drops < 55%
      const blocks = [
        { id: 'crowd_1', x: 125, y: 185, width: 490, height: 750, beatId: 'beat_02' },
        { id: 'crowd_2', x: 1305, y: 185, width: 490, height: 750, beatId: 'beat_02' },
        { id: 'crowd_3', x: 640, y: 725, width: 640, height: 215, beatId: 'beat_02' },
      ];
      for (const blk of blocks) {
        board.elements.push(makeVectorRectElement(blk.id, blk.x, blk.y, blk.width, blk.height, { beatId: blk.beatId }));
      }

      // Path A: real Excalidraw -> negative-space violation -> repairSceneBlueprint dims non-focal nodes <= 0.15
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealGeometryAudit(sdk, src, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.rule === 'negative-space'),
        `Expected negative-space violation, got ${JSON.stringify(rep.violations)}`);
      for (let iter = 0; iter < 5 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep, { dimOpacity: 0.12 });
        src = sdk.generateSceneModule(bp);
        rep = await runRealGeometryAudit(sdk, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected negative-space loop to pass: ${JSON.stringify(rep.violations)}`);
      assert.ok(rep.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected minNegativeSpaceRatio >= 0.60, got ${rep.metrics.minNegativeSpaceRatio}`);
      const dimmedPanels = bp.nodes.filter((n) => n.id.startsWith('crowd_') && (n.opacity ?? 1) <= 0.15);
      assert.ok(dimmedPanels.length >= 1, 'Expected off-beat/non-focal panels to be dimmed to opacity <= 0.15');

      // Path B: runDirectorPipeline with negative-space violation at iteration 0
      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 5,
        dimOpacity: 0.12,
        auditMode: 'geometry',
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const nodeIds = evalCtx.blueprint.nodes.filter((n) => n.nodeType !== 'Group').map((n) => n.id);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'negative-space',
                  nodeIds,
                  details: { negativeSpaceRatio: 0.48, minRequired: 0.60, errorThreshold: 0.55, unionAreaPx: 1080000 },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.48, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-04');
      assert.equal(result.passed, true, `Expected negative-space violation repaired: ${JSON.stringify(result.auditReport.violations)}`);
      assert.equal(result.escalated, false);
      assert.equal(result.escalationReport, null);
      assert.ok(result.iterations >= 1 && result.repairHistory.length >= 1);
      assert.ok(
        result.auditReport.metrics.minNegativeSpaceRatio >= 0.60,
        `Expected minNegativeSpaceRatio >= 0.60, got ${result.auditReport.metrics.minNegativeSpaceRatio}`,
      );
    },
  },

  {
    id: 't1-w2-dir-05',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves low-contrast violation to WCAG >= 4.5 in full Chrome/Pixel audit mode',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });
      const board = sdk.briefToExcalidraw(brief);
      const focal = board.elements.find((e) => e.id === 'beat_01_focal');
      assert.ok(focal, 'Expected beat_01_focal element');
      focal.strokeColor = '#121216'; // deliberately near-black ink on #060608

      // Path A: real full Chrome/Pixel VisualAuditor detects contrast -> repairSceneBlueprint restores WCAG >= 4.5
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealFullAudit(sdk, bp, src, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.severity === 'error' && v.rule === 'contrast'));
      for (let iter = 0; iter < 4 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep);
        src = sdk.generateSceneModule(bp);
        rep = await runRealFullAudit(sdk, bp, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected full contrast repair loop to pass: ${JSON.stringify(rep.violations)}`);
      assert.ok(rep.metrics.minContrast >= 4.5);

      // Path B: runDirectorPipeline in full mode with contrast violation at iteration 0
      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 4,
        auditMode: 'full',
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
            assert.ok(target);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'contrast',
                  nodeIds: [target.id],
                  details: {
                    nodeType: target.nodeType,
                    ratio: 1.15,
                    minRequired: 4.5,
                    bounds: { x: 560, y: 335, width: 800, height: 120 },
                  },
                },
              ],
              metrics: { minContrast: 1.15, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealFullAudit(sdk, evalCtx.blueprint, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-05');
      assert.equal(result.passed, true, `Expected contrast violation repaired: ${JSON.stringify(result.auditReport.violations)}`);
      assert.equal(result.escalated, false);
      assert.ok(result.repairHistory.length >= 1);
      assert.ok(
        result.auditReport.metrics.minContrast >= 4.5,
        `Expected minContrast >= 4.5 after repair, got ${result.auditReport.metrics.minContrast}`,
      );
      assert.equal(
        result.auditReport.violations.some((v) => v.severity === 'error' && v.rule === 'contrast'),
        false,
      );
    },
  },

  {
    id: 't1-w2-dir-06',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repaired Vietnamese scene passes deterministic re-audit and standalone fremion audit CLI',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
      const makeAuditFn = () => async (evalCtx) => {
        if (evalCtx.iteration === 0) {
          const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_narration');
          assert.ok(target);
          return {
            passed: false,
            sampledFrames: [0],
            violations: [
              {
                frame: 0,
                severity: 'error',
                rule: 'safe-margin',
                nodeIds: [target.id],
                details: {
                  nodeType: 'TextNode',
                  bounds: { x: 500, y: 952, width: 920, height: 60 },
                  safeBox: { left: 120, top: 80, right: 1800, bottom: 948 },
                  hasTimelineRuler: true,
                },
              },
            ],
            metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
            geometryPerFrame: [],
          };
        }
        return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
      };

      const pipeline = new sdk.DirectorPipeline({ maxIterations: 5, auditMode: 'geometry' });
      const resA = await pipeline.run(brief, { auditFn: makeAuditFn() });
      const resB = await pipeline.run(brief, { auditFn: makeAuditFn() });

      assertSelfRepairContract(resA, 't1-w2-dir-06 A');
      assert.equal(resA.passed, true);
      assert.equal(resA.sceneSource, resB.sceneSource, 'Self-repair must be deterministic across identical runs');
      assert.deepEqual(resA.repairHistory, resB.repairHistory);

      assert.equal(/Georgia/i.test(resA.sceneSource), false, 'Repaired scene must never reference Georgia');
      assert.equal(resA.sceneSource, resA.sceneSource.normalize('NFC'), 'Repaired scene source must be NFC');

      const scenePath = path.join(ctx.tempDir, 'repaired-cli-scene.js');
      const reportPath = path.join(ctx.tempDir, 'repaired-cli-audit.json');
      await fs.writeFile(scenePath, resA.sceneSource, 'utf8');

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(auditRes.code, 0, `fremion audit on repaired scene failed:\n${auditRes.stderr}\n${auditRes.stdout}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true, `Expected standalone fremion audit passed=true, got ${JSON.stringify(report.violations)}`);
    },
  },

  {
    id: 't1-w2-dir-07',
    tier: 1,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline self-repair resolves accent-budget violation (> 2 chromatic accents) to <= 2 hues cleanly',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
      const board = sdk.briefToExcalidraw(brief);

      // Inject 3rd chromatic hue (#F87171) + 4th (#14B8A6) alongside #EAB308 in beat_01 (TimelineRuler also uses #EAB308)
      board.elements.push(
        makeVectorRectElement('accent_extra_1', 150, 280, 180, 90, { strokeColor: '#60A5FA', backgroundColor: 'transparent' }),
        makeVectorRectElement('accent_extra_2', 150, 420, 180, 90, { strokeColor: '#F87171', backgroundColor: 'transparent' }),
        makeVectorRectElement('accent_extra_3', 1590, 280, 180, 90, { strokeColor: '#14B8A6', backgroundColor: 'transparent' }),
      );

      // Path A: real Excalidraw -> VisualAuditor catches accent-budget -> repairSceneBlueprint strips excess hues
      let bp = sdk.excalidrawToSceneSpec(board);
      let src = sdk.generateSceneModule(bp);
      let rep = await runRealGeometryAudit(sdk, src, [0]);
      assert.equal(rep.passed, false);
      assert.ok(rep.violations.some((v) => v.severity === 'error' && v.rule === 'accent-budget'),
        `Expected accent-budget violation, got ${JSON.stringify(rep.violations)}`);
      for (let iter = 0; iter < 4 && !rep.passed; iter++) {
        bp = sdk.repairSceneBlueprint(bp, rep);
        src = sdk.generateSceneModule(bp);
        rep = await runRealGeometryAudit(sdk, src, [0]);
      }
      assert.equal(rep.passed, true, `Expected accent-budget loop to pass: ${JSON.stringify(rep.violations)}`);
      assert.equal(
        rep.violations.some((v) => v.severity === 'error' && v.rule === 'accent-budget'),
        false,
        'Final audit must have zero accent-budget errors',
      );

      // Path B: runDirectorPipeline with accent-budget violation at iteration 0
      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 4,
        auditMode: 'geometry',
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const targetIds = evalCtx.blueprint.nodes.filter((n) => n.nodeType !== 'Group').map((n) => n.id);
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'accent-budget',
                  nodeIds: targetIds,
                  details: {
                    accents: ['#eab308', '#60a5fa', '#f87171'],
                    count: 3,
                    maxAllowed: 2,
                  },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assertSelfRepairContract(result, 't1-w2-dir-07');
      assert.equal(result.passed, true);
      assert.equal(result.escalated, false);
      assert.ok(result.repairHistory.length >= 1);
      assert.equal(
        result.auditReport.violations.some((v) => v.severity === 'error' && v.rule === 'accent-budget'),
        false,
      );
    },
  },
];
