import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function srcUrl(repoRoot, relPath) {
  return pathToFileURL(path.join(repoRoot, relPath)).href;
}

async function loadSdk(ctx) {
  return import(srcUrl(ctx.repoRoot, 'src/index.js'));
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

export const tests = [
  {
    id: 'T2-W2-DIR-01',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'Self-repair loop validates maxIterations, minFontSize, dimOpacity (<= 0.15), auditFn, and blueprint with RangeError/TypeError',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      assert.equal(typeof sdk.runDirectorPipeline, 'function', 'runDirectorPipeline must be exported');
      assert.equal(typeof sdk.repairSceneBlueprint, 'function', 'repairSceneBlueprint must be exported');

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });

      for (const maxIterations of [0, -1, 1.5, Infinity, NaN]) {
        await assert.rejects(
          () => sdk.runDirectorPipeline(brief, { maxIterations, auditMode: 'geometry' }),
          RangeError,
          `Expected RangeError for maxIterations=${maxIterations}`,
        );
      }

      for (const minFontSize of [0, -4, NaN]) {
        await assert.rejects(
          () => sdk.runDirectorPipeline(brief, { minFontSize, auditMode: 'geometry' }),
          RangeError,
          `Expected RangeError for minFontSize=${minFontSize}`,
        );
      }

      // VisualAuditor excludes nodes iff effectiveOpacity <= 0.15, so dimOpacity > 0.15 (e.g. 0.16 / 0.18) must throw RangeError
      for (const dimOpacity of [-0.01, 0.16, 0.18, NaN]) {
        await assert.rejects(
          () => sdk.runDirectorPipeline(brief, { dimOpacity, auditMode: 'geometry' }),
          RangeError,
          `Expected RangeError for dimOpacity=${dimOpacity}`,
        );
      }

      await assert.rejects(
        () => sdk.runDirectorPipeline(brief, { auditFn: 'not-a-function', auditMode: 'geometry' }),
        TypeError,
        'Expected TypeError for non-function auditFn',
      );

      assert.throws(() => sdk.repairSceneBlueprint(null, {}), TypeError);
      assert.throws(() => sdk.repairSceneBlueprint('invalid', {}), TypeError);
    },
  },

  {
    id: 'T2-W2-DIR-02',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline escalates cleanly without throwing when maxIterations is exhausted',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });

      let callCount = 0;
      const persistentAuditFn = async (evalCtx) => {
        callCount += 1;
        const focal = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
        const nar = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_narration');
        return {
          passed: false,
          sampledFrames: [0],
          violations: [
            {
              frame: 0,
              severity: 'error',
              rule: 'overlap',
              nodeIds: [focal.id, nar.id],
              details: {
                areaPx: 8000,
                boxA: { x: 560, y: 335, width: 800, height: 120 },
                boxB: { x: 560, y: 390, width: 800, height: 120 },
              },
            },
          ],
          metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 8000 },
          geometryPerFrame: [],
        };
      };

      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 2,
        auditMode: 'geometry',
        auditFn: persistentAuditFn,
      });

      assert.equal(callCount, 2, `Expected auditFn invoked 2 times, got ${callCount}`);
      assert.equal(result.passed, false);
      assert.equal(result.escalated, true);
      assert.equal(result.iterations, 2);
      assert.ok(Array.isArray(result.repairHistory) && result.repairHistory.length >= 1);
      assert.ok(result.escalationReport && typeof result.escalationReport === 'object');
      assert.equal(result.escalationReport.reason, 'max-iterations-exceeded');
      assert.equal(result.escalationReport.iterationsRun, 2);
      assert.equal(result.escalationReport.maxIterations, 2);
      assert.ok(Array.isArray(result.escalationReport.remainingViolations) && result.escalationReport.remainingViolations.length >= 1);
      assert.ok(Array.isArray(result.escalationReport.recommendedActions) && result.escalationReport.recommendedActions.length >= 1);
    },
  },

  {
    id: 'T2-W2-DIR-03',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline anti-stall deriveSeed fingerprint guard terminates early with no-op-repair-stalled',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });

      let callCount = 0;
      const unrepairableAuditFn = async () => {
        callCount += 1;
        return {
          passed: false,
          sampledFrames: [0],
          violations: [
            {
              frame: 0,
              severity: 'error',
              rule: 'clipping',
              nodeIds: ['nonexistent_custom_node_999'],
              details: {
                bounds: { x: 1850, y: 100, width: 300, height: 100 },
                stageWidth: 1920,
                stageHeight: 1080,
              },
            },
          ],
          metrics: { minContrast: 18, minNegativeSpaceRatio: 0.75, maxOverlapAreaPx: 0 },
          geometryPerFrame: [],
        };
      };

      const result = await sdk.runDirectorPipeline(brief, {
        maxIterations: 5,
        auditMode: 'geometry',
        auditFn: unrepairableAuditFn,
      });

      assert.equal(result.passed, false);
      assert.equal(result.escalated, true);
      assert.ok(result.iterations >= 1 && result.iterations < 5,
        `Expected anti-stall early exit before maxIterations=5, got iterations=${result.iterations}`);
      assert.equal(callCount, result.iterations);
      assert.ok(result.escalationReport && result.escalationReport.reason === 'no-op-repair-stalled',
        `Expected escalationReport.reason='no-op-repair-stalled', got ${JSON.stringify(result.escalationReport)}`);
    },
  },

  {
    id: 'T2-W2-DIR-04',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'DirectorPipeline preserves Wave 1 single-pass contracts for selfRepair: false and audit: false',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });

      let failingCalls = 0;
      const singlePassRes = await sdk.runDirectorPipeline(brief, {
        selfRepair: false,
        maxIterations: 4,
        auditMode: 'geometry',
        auditFn: async (evalCtx) => {
          failingCalls += 1;
          const focal = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
          return {
            passed: false,
            sampledFrames: [0],
            violations: [
              {
                frame: 0,
                severity: 'error',
                rule: 'contrast',
                nodeIds: [focal.id],
                details: { ratio: 1.2, minRequired: 4.5 },
              },
            ],
            metrics: { minContrast: 1.2, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
            geometryPerFrame: [],
          };
        },
      });

      assert.equal(failingCalls, 1, 'selfRepair: false must evaluate audit exactly once');
      assert.equal(singlePassRes.iterations, 1);
      assert.deepEqual(singlePassRes.repairHistory, []);
      assert.equal(singlePassRes.passed, false);
      assert.equal(singlePassRes.escalated, false);
      assert.equal(singlePassRes.escalationReport, null);

      const noAuditRes = await sdk.runDirectorPipeline(brief, { audit: false });
      assert.equal(noAuditRes.auditReport, null);
      assert.equal(noAuditRes.passed, true);
      assert.equal(noAuditRes.escalated, false);
      assert.deepEqual(noAuditRes.repairHistory, []);
      assert.equal(noAuditRes.escalationReport, null);
      assert.equal(typeof noAuditRes.sceneSource, 'string');
    },
  },

  {
    id: 'T2-W2-DIR-05',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'repairSceneBlueprint enforces precedence, bounds/screenBounds, camera.focusOn codegen, immutability, and determinism',
    timeoutMs: 90_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308', '#60A5FA'] });
      const board = sdk.briefToExcalidraw(brief);

      // Add extra nodes so we can trigger accent-budget, contrast, clipping/safe-margin (bounds + screenBounds),
      // camera.focusBounds fallback, overlap, and negative-space dimOpacity <= 0.15 simultaneously
      board.elements.push(
        {
          id: 'extra_accent_coral',
          type: 'rectangle',
          x: 150,
          y: 260,
          width: 240,
          height: 120,
          angle: 0,
          strokeColor: '#F87171',
          backgroundColor: 'transparent',
          opacity: 100,
          frameId: 'frame_shot_1',
          boundElements: null,
          seed: 701,
          version: 1,
          isDeleted: false,
          customData: { fremion: { nodeType: 'VectorPath', nodeId: 'extra_accent_coral', beatId: 'beat_01', enterAt: 0, duration: 0.25 } },
        },
        {
          id: 'extra_offbeat_panel',
          type: 'rectangle',
          x: 1460,
          y: 220,
          width: 340,
          height: 620,
          angle: 0,
          strokeColor: '#F5F5F7',
          backgroundColor: '#101014',
          opacity: 100,
          frameId: 'frame_shot_1',
          boundElements: null,
          seed: 702,
          version: 1,
          isDeleted: false,
          customData: { fremion: { nodeType: 'VectorPath', nodeId: 'extra_offbeat_panel', beatId: 'beat_02', enterAt: 0, duration: 0.25 } },
        },
        {
          id: 'oversized_wide_label',
          type: 'text',
          x: 20,
          y: 950,
          width: 1880,
          height: 140,
          angle: 0,
          strokeColor: '#121216',
          backgroundColor: 'transparent',
          opacity: 100,
          text: 'Nhãn quá khổ cần thu phóng camera'.normalize('NFC'),
          originalText: 'Nhãn quá khổ cần thu phóng camera'.normalize('NFC'),
          fontSize: 18, // already at minFontSize so wide width triggers camera.focusOn fallback
          fontFamily: 1,
          textAlign: 'center',
          verticalAlign: 'middle',
          frameId: 'frame_shot_1',
          boundElements: null,
          seed: 703,
          version: 1,
          isDeleted: false,
          customData: { fremion: { nodeType: 'TextNode', nodeId: 'oversized_wide_label', beatId: 'beat_01', enterAt: 0, duration: 0.25 } },
        },
      );

      const bp = sdk.excalidrawToSceneSpec(board);
      const beforeSnapshot = JSON.stringify(bp);

      const auditReport = {
        passed: false,
        sampledFrames: [0],
        violations: [
          {
            frame: 0,
            severity: 'error',
            rule: 'negative-space',
            nodeIds: ['beat_01_focal', 'extra_offbeat_panel', 'oversized_wide_label'],
            details: { negativeSpaceRatio: 0.45, minRequired: 0.60, errorThreshold: 0.55 },
          },
          {
            frame: 0,
            severity: 'error',
            rule: 'overlap',
            nodeIds: ['beat_01_focal', 'beat_01_narration'],
            details: { areaPx: 4200, boxA: { x: 560, y: 335, width: 800, height: 120 }, boxB: { x: 560, y: 390, width: 800, height: 120 } },
          },
          {
            frame: 0,
            severity: 'error',
            rule: 'clipping',
            nodeIds: ['oversized_wide_label'],
            details: { bounds: { x: 20, y: 950, width: 1880, height: 140 }, stageWidth: 1920, stageHeight: 1080 },
          },
          {
            frame: 0,
            severity: 'error',
            rule: 'safe-margin',
            nodeIds: ['extra_accent_coral'],
            details: { screenBounds: { x: 40, y: 260, width: 240, height: 120 }, hasTimelineRuler: true },
          },
          {
            frame: 0,
            severity: 'error',
            rule: 'contrast',
            nodeIds: ['oversized_wide_label'],
            details: { nodeType: 'TextNode', ratio: 1.1, minRequired: 4.5 },
          },
          {
            frame: 0,
            severity: 'error',
            rule: 'accent-budget',
            nodeIds: ['beat_01_highlight', 'extra_accent_coral'],
            details: { accents: ['#eab308', '#60a5fa', '#f87171'], count: 3, maxAllowed: 2 },
          },
        ],
        metrics: { minContrast: 1.1, minNegativeSpaceRatio: 0.45, maxOverlapAreaPx: 4200 },
      };

      const repairedA = sdk.repairSceneBlueprint(bp, auditReport, { dimOpacity: 0.12 });
      const repairedB = sdk.repairSceneBlueprint(bp, auditReport, { dimOpacity: 0.12 });

      // 1. Input blueprint immutability
      assert.equal(JSON.stringify(bp), beforeSnapshot, 'repairSceneBlueprint must NOT mutate input blueprint');

      // 2. Determinism
      assert.equal(JSON.stringify(repairedA), JSON.stringify(repairedB), 'repairSceneBlueprint must be deterministic');

      // 3. Accent budget stripped
      const coralNode = repairedA.nodes.find((n) => n.id === 'extra_accent_coral');
      assert.ok(coralNode && coralNode.props?.stroke?.toLowerCase() !== '#f87171',
        'Excess 3rd accent #F87171 must be reassigned to monochrome ink');

      // 4. Contrast restored
      const wideNode = repairedA.nodes.find((n) => n.id === 'oversized_wide_label');
      assert.ok(wideNode && wideNode.props?.color?.toLowerCase() === sdk.PALETTE.inkPure.toLowerCase(),
        `Low-contrast node must be restored to PALETTE.inkPure, got ${wideNode?.props?.color}`);

      // 5. Off-beat panel dimmed <= 0.15
      const offbeatNode = repairedA.nodes.find((n) => n.id === 'extra_offbeat_panel');
      assert.ok(offbeatNode && (offbeatNode.opacity ?? 1) <= 0.15,
        `Off-beat panel must be dimmed to <= 0.15, got ${offbeatNode?.opacity}`);

      // 6. Camera focusBounds + generateSceneModule ctx.camera.focusOn(...) + node --check
      assert.ok(repairedA.camera && (repairedA.camera.focusBounds || Number.isFinite(repairedA.camera.zoom)),
        'Oversized unshrinkable node must populate repaired.camera');
      const generatedSource = sdk.generateSceneModule(repairedA);
      assert.match(generatedSource, /camera\.focusOn\(/, 'generateSceneModule must emit ctx.camera.focusOn(...) for focusBounds');

      const outPath = path.join(ctx.tempDir, 'repaired-camera-focus.mjs');
      await fs.writeFile(outPath, generatedSource, 'utf8');
      await execFileAsync(process.execPath, ['--check', outPath], { windowsHide: true });
    },
  },

  {
    id: 'T2-W2-DIR-06',
    tier: 2,
    feature: 'W2-DIRECTOR',
    name: 'DEFAULT_REPAIR_OPTIONS, DirectorPipeline option forwarding, onRepairIteration hook, and DirectorBrief boundary validation',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const defs = sdk.DEFAULT_REPAIR_OPTIONS;
      assert.ok(defs && Object.isFrozen(defs), 'DEFAULT_REPAIR_OPTIONS must be exported and frozen');
      assert.equal(defs.selfRepair, true);
      assert.equal(defs.maxIterations, 4);
      assert.equal(defs.minFontSize, 18);
      assert.ok(defs.dimOpacity <= 0.15 && defs.dimOpacity === 0.12, `Expected dimOpacity=0.12 <= 0.15, got ${defs.dimOpacity}`);
      assert.equal(defs.safeX, 120);
      assert.equal(defs.safeY, 80);
      assert.equal(defs.rulerHeight, 132);

      // DirectorPipeline option forwarding + onRepairIteration hook
      const hookEntries = [];
      const pipeline = new sdk.DirectorPipeline({
        maxIterations: 3,
        dimOpacity: 0.10,
        auditMode: 'geometry',
        onRepairIteration: (entry) => hookEntries.push(entry),
      });

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi', accentBudget: ['#EAB308'] });
      const res = await pipeline.run(brief, {
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const target = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal');
            return {
              passed: false,
              sampledFrames: [0],
              violations: [
                {
                  frame: 0,
                  severity: 'error',
                  rule: 'clipping',
                  nodeIds: [target.id],
                  details: { bounds: { x: 1700, y: 335, width: 400, height: 120 }, stageWidth: 1920, stageHeight: 1080 },
                },
              ],
              metrics: { minContrast: 18, minNegativeSpaceRatio: 0.72, maxOverlapAreaPx: 0 },
              geometryPerFrame: [],
            };
          }
          return runRealGeometryAudit(sdk, evalCtx.sceneSource, [0]);
        },
      });

      assert.equal(res.passed, true);
      assert.equal(res.escalated, false);
      assert.equal(res.iterations, 2);
      assert.ok(hookEntries.length >= 1, 'Expected onRepairIteration callback to fire');
      for (const entry of hookEntries) {
        assert.equal(typeof entry.iteration, 'number');
        assert.ok(Array.isArray(entry.violationsBefore));
        assert.ok(Array.isArray(entry.adjustments));
        assert.equal(typeof entry.passedAfter, 'boolean');
        assert.ok(entry.fingerprint !== undefined && entry.fingerprint !== null);
      }

      // DirectorBrief boundary validation (DirectorValidationError with .field)
      const invalidCases = [
        ['fps', (b) => { b.fps = 30; }, 'fps'],
        ['width', (b) => { b.width = 1280; }, 'dimensions'],
        ['accentBudget', (b) => { b.accentBudget = ['#EAB308', '#60A5FA', '#F87171']; }, 'accentBudget'],
        ['beat-duration-gt-8s', (b) => { b.beats[0].end = 8.1; b.beats[1].start = 8.1; b.beats[1].end = 10.0; }, 'beats'],
        ['beat-overlap', (b) => { b.beats[1].start = b.beats[0].end - 0.1; }, 'beats'],
        ['beat0-start-gt-10', (b) => { b.beats[0].start = 10.1; b.beats[0].end = 12.0; b.beats[1].start = 12.0; b.beats[1].end = 14.0; }, 'beats'],
        ['empty-sfx', (b) => { b.beats[0].sfx = []; }, 'beats'],
        ['r5-domain', (b) => { b.domain = 'nle-karaoke-tiktok'; }, 'domain'],
        ['language', (b) => { b.language = 'fr'; }, 'language'],
      ];
      for (const [label, mutate, expectedField] of invalidCases) {
        const badBrief = ctx.fixtures.makeDirectorBrief();
        mutate(badBrief);
        let caught = null;
        try {
          sdk.validateDirectorBrief(badBrief);
        } catch (err) {
          caught = err;
        }
        assert.ok(caught instanceof sdk.DirectorValidationError, `${label}: expected DirectorValidationError`);
        assert.ok(typeof caught.field === 'string' && caught.field.includes(expectedField),
          `${label}: expected caught.field to include "${expectedField}", got "${caught.field}"`);
      }
    },
  },
];
