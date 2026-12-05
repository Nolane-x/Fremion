import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

function makeDefectiveTextElement(id, text, x, y, width, height, opts = {}) {
  return {
    id,
    type: 'text',
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: opts.color ?? '#F5F5F7',
    backgroundColor: opts.backgroundColor ?? 'transparent',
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
        exitAt: opts.exitAt ?? 1.25,
        exitDuration: 0.15,
      },
    },
  };
}

function buildWorkflowBrief(ctx) {
  return ctx.fixtures.makeDirectorBrief({
    id: 't4-s9-self-repair-brief',
    title: 'Định Lý Động Lượng & Tự Sửa Bố Cục'.normalize('NFC'),
    language: 'vi',
    hookParadox: 'Khi hai vật va chạm, xung lực biến thiên nhưng tổng động lượng vẫn bất biến.'.normalize('NFC'),
    accentBudget: ['#EAB308', '#60A5FA'],
    chapters: [
      { id: 'ch_01', title: 'VA CHẠM ĐÀN HỒI'.normalize('NFC'), startSec: 0.0 },
      { id: 'ch_02', title: 'BẢO TOÀN ĐỘNG LƯỢNG'.normalize('NFC'), startSec: 1.3 },
    ],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0.0,
        end: 1.3,
        narration: 'Xét hai vật chuyển động ngược chiều trước va chạm.'.normalize('NFC'),
        visualIntent: 'Show momentum equation p = mv with #EAB308 focus highlight',
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'beat_01_focal' },
        nodes: ['beat_01_focal'],
        sfx: ['subDrop'],
      },
      {
        id: 'beat_02',
        chapter: 'ch_02',
        start: 1.3,
        end: 2.5,
        narration: 'Tổng động lượng trước và sau va chạm luôn bảo toàn.'.normalize('NFC'),
        visualIntent: 'Show conservation formula p_1 + p_2 = const with #60A5FA accent',
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'beat_02_focal' },
        nodes: ['beat_02_focal'],
        sfx: ['chime'],
      },
    ],
  });
}

async function runGeometryAudit(sdk, sceneSource, frames = [15, 100]) {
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
    id: 'T4-S9-director-self-repair-workflow',
    tier: 4,
    feature: 'W2-DIRECTOR',
    name: 'AI Director Autonomous Self-Repair Workflow (violations -> repair -> MP4 render + audit --mp4 + escalation)',
    timeoutMs: 600_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);

      const sdk = await import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
      assert.equal(typeof sdk.DirectorPipeline, 'function', 'DirectorPipeline must be exported from src/index.js');
      assert.equal(typeof sdk.runDirectorPipeline, 'function', 'runDirectorPipeline must be exported from src/index.js');
      assert.equal(typeof sdk.repairSceneBlueprint, 'function', 'repairSceneBlueprint must be exported from src/index.js');
      assert.ok(sdk.DEFAULT_REPAIR_OPTIONS && typeof sdk.DEFAULT_REPAIR_OPTIONS === 'object');
      assert.ok(
        sdk.DEFAULT_REPAIR_OPTIONS.dimOpacity <= 0.15,
        `DEFAULT_REPAIR_OPTIONS.dimOpacity must be <= 0.15, got ${sdk.DEFAULT_REPAIR_OPTIONS.dimOpacity}`,
      );

      const brief = buildWorkflowBrief(ctx);

      // 1. Storyboard -> Deliberate Layout Violations -> repairSceneBlueprint Closed Loop
      const defectiveBoard = sdk.briefToExcalidraw(brief);
      const focal = defectiveBoard.elements.find((e) => e.id === 'beat_01_focal');
      assert.ok(focal, 'Expected beat_01_focal in generated storyboard');

      // Inject overlap, clipping, safe-margin, and low-contrast defects into Excalidraw storyboard
      defectiveBoard.elements.push(
        makeDefectiveTextElement(
          'defect_overlap_clip',
          'Nhãn chồng lấn & tràn viền'.normalize('NFC'),
          focal.x + 15,
          focal.y + 8,
          focal.width,
          focal.height,
          { color: '#101014', fontSize: 34 },
        ),
        makeDefectiveTextElement(
          'defect_margin_clip',
          'Nhãn ngoài vùng an toàn 1920x1080'.normalize('NFC'),
          1780,
          960,
          480,
          90,
          { color: '#0E0E12', fontSize: 36 },
        ),
      );

      let bp = sdk.excalidrawToSceneSpec(defectiveBoard);
      let src = sdk.generateSceneModule(bp);
      let geoReport = await runGeometryAudit(sdk, src, [15, 100]);
      assert.equal(geoReport.passed, false, 'Expected defective storyboard to fail initial VisualAuditor gate');
      assert.ok(
        geoReport.violations.some((v) => ['overlap', 'clipping', 'safe-margin', 'contrast'].includes(v.rule)),
        `Expected layout/contrast violations, got: ${JSON.stringify(geoReport.violations)}`,
      );

      for (let i = 0; i < 6 && !geoReport.passed; i++) {
        bp = sdk.repairSceneBlueprint(bp, geoReport, { dimOpacity: 0.12 });
        src = sdk.generateSceneModule(bp);
        geoReport = await runGeometryAudit(sdk, src, [15, 100]);
      }
      assert.equal(
        geoReport.passed,
        true,
        `Expected repairSceneBlueprint closed loop to resolve injected storyboard violations: ${JSON.stringify(geoReport.violations)}`,
      );

      // 2. Full DirectorPipeline Autonomous Self-Repair across all 5 violation types
      const pipeline = new sdk.DirectorPipeline({
        selfRepair: true,
        maxIterations: 5,
        dimOpacity: 0.12,
        auditMode: 'geometry',
      });

      const repairedResult = await pipeline.run(brief, {
        auditFn: async (evalCtx) => {
          if (evalCtx.iteration === 0) {
            const n1 = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_focal') ?? evalCtx.blueprint.nodes[0];
            const n2 = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_01_narration') ?? evalCtx.blueprint.nodes[1] ?? n1;
            const n3 = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_02_focal') ?? n2;
            const n4 = evalCtx.blueprint.nodes.find((n) => n.id === 'beat_02_narration') ?? n3;
            return {
              passed: false,
              sampledFrames: [15, 100],
              violations: [
                {
                  frame: 15,
                  severity: 'error',
                  rule: 'overlap',
                  nodeIds: [n1.id, n2.id],
                  details: {
                    areaPx: 14000,
                    boxA: { x: 560, y: 330, width: 800, height: 120 },
                    boxB: { x: 560, y: 350, width: 800, height: 120 },
                  },
                },
                {
                  frame: 15,
                  severity: 'error',
                  rule: 'clipping',
                  nodeIds: [n3.id],
                  details: { bounds: { x: 1620, y: 240, width: 460, height: 90 } },
                },
                {
                  frame: 100,
                  severity: 'error',
                  rule: 'safe-margin',
                  nodeIds: [n4.id],
                  details: { bounds: { x: 40, y: 920, width: 520, height: 80 } },
                },
                {
                  frame: 100,
                  severity: 'error',
                  rule: 'contrast',
                  nodeIds: [n2.id],
                  details: { ratio: 1.4, minRatio: 4.5, bounds: { x: 420, y: 660, width: 640, height: 80 } },
                },
                {
                  frame: 100,
                  severity: 'error',
                  rule: 'negative-space',
                  nodeIds: [n3.id, n4.id],
                  details: { negativeSpaceRatio: 0.48, minRatio: 0.60 },
                },
              ],
              metrics: { minContrast: 1.4, minNegativeSpaceRatio: 0.48, maxOverlapAreaPx: 14000 },
              geometryPerFrame: [],
            };
          }
          return runGeometryAudit(sdk, evalCtx.sceneSource, [15, 100]);
        },
      });

      assert.equal(
        repairedResult.passed,
        true,
        `Expected DirectorPipeline self-repair to pass: ${JSON.stringify(repairedResult.auditReport?.violations)}`,
      );
      assert.equal(repairedResult.escalated, false, 'Expected escalated === false after successful self-repair');
      assert.equal(repairedResult.escalationReport, null, 'Expected escalationReport === null on pass');
      assert.ok(
        Array.isArray(repairedResult.repairHistory) && repairedResult.repairHistory.length >= 1,
        'Expected at least 1 repairHistory entry',
      );
      assert.equal(repairedResult.auditReport.passed, true);

      // 3. Write Repaired Scene -> Syntax Check -> CLI Audit -> 1080p60 MP4 Render -> Post-Audit & Keyframes
      const repairedScenePath = path.join(ctx.tempDir, 's9-repaired-scene.mjs');
      const preAuditPath = path.join(ctx.tempDir, 's9-pre-audit.json');
      const postAuditPath = path.join(ctx.tempDir, 's9-post-audit.json');
      const repairedMp4Path = path.join(ctx.tempDir, 's9-repaired.mp4');
      const kfDir = path.join(ctx.tempDir, 's9-keyframes');

      await fs.writeFile(repairedScenePath, repairedResult.sceneSource, 'utf8');
      await execFileAsync(process.execPath, ['--check', repairedScenePath], { windowsHide: true });

      const preAuditRes = await ctx.cli.runFremion(
        ['audit', repairedScenePath, '--out', preAuditPath],
        { timeoutMs: 120_000 },
      );
      assert.equal(preAuditRes.code, 0, `s9 pre-audit failed:\n${preAuditRes.stderr}\n${preAuditRes.stdout}`);
      const preAudit = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preAudit.passed, true, `s9 pre-audit failed: ${JSON.stringify(preAudit.violations)}`);

      const renderRes = await ctx.cli.runFremion(
        ['render', repairedScenePath, '--out', repairedMp4Path, '--fps', '60', '--width', '1920', '--height', '1080'],
        { timeoutMs: 360_000 },
      );
      assert.equal(renderRes.code, 0, `s9 render failed:\n${renderRes.stderr}\n${renderRes.stdout}`);

      const probe = await ctx.mediaProbe.probeMp4(repairedMp4Path);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        hasVideo: true,
        hasAudio: true,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        expectedDurationSec: 2.5,
        durationToleranceSec: 0.4,
        maxAvSyncDeltaSec: 0.1,
      });

      const postAuditRes = await ctx.cli.runFremion(
        ['audit', repairedScenePath, '--mp4', repairedMp4Path, '--out', postAuditPath],
        { timeoutMs: 120_000 },
      );
      assert.equal(postAuditRes.code, 0, `s9 post-audit failed:\n${postAuditRes.stderr}\n${postAuditRes.stdout}`);
      const postAudit = JSON.parse(await fs.readFile(postAuditPath, 'utf8'));
      assert.equal(postAudit.passed, true, `s9 post-audit failed: ${JSON.stringify(postAudit.violations)}`);

      const kfPaths = await ctx.mediaProbe.extractKeyframes(
        repairedMp4Path,
        { frames: [15, 95, 135] },
        kfDir,
      );
      assert.equal(kfPaths.length, 3);
      const analyses = [];
      for (const kfPath of kfPaths) {
        const analysis = await ctx.mediaProbe.analyzePng(kfPath);
        ctx.assert.assertNoEdgeBleed(analysis, 4);
        analyses.push(analysis);
      }
      assert.notEqual(
        Buffer.compare(analyses[0].rgbaBuffer, analyses[2].rgbaBuffer),
        0,
        'Expected repaired scene beat 1 and beat 2 keyframes to show visual progression',
      );

      // 4. Clean Escalation Path on Impossible / Budget-Exhausted Layout (maxIterations: 1)
      const escalationResult = await sdk.runDirectorPipeline(brief, {
        selfRepair: true,
        maxIterations: 1,
        dimOpacity: 0.12,
        auditFn: async (evalCtx) => {
          const n1 = evalCtx.blueprint.nodes[0];
          const n2 = evalCtx.blueprint.nodes[1] ?? n1;
          return {
            passed: false,
            sampledFrames: [0],
            violations: [
              {
                frame: 0,
                severity: 'error',
                rule: 'overlap',
                nodeIds: [n1.id, n2.id],
                details: { areaPx: 64000 },
              },
            ],
            metrics: { minContrast: 16, minNegativeSpaceRatio: 0.65, maxOverlapAreaPx: 64000 },
            geometryPerFrame: [],
          };
        },
      });

      assert.equal(escalationResult.passed, false, 'Expected escalation result passed === false');
      assert.equal(escalationResult.escalated, true, 'Expected escalation result escalated === true');
      assert.ok(
        escalationResult.escalationReport && typeof escalationResult.escalationReport === 'object',
        'Expected structured escalationReport on maxIterations exhaustion',
      );
      assert.equal(escalationResult.escalationReport.iterationsRun, 1);
      assert.ok(
        Array.isArray(escalationResult.escalationReport.remainingViolations) &&
          escalationResult.escalationReport.remainingViolations.length >= 1,
        'Expected remainingViolations in escalationReport',
      );
    },
  },
];
