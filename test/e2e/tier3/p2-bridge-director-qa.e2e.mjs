import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { requireToolchain } from '../lib/toolchain.mjs';

const execFileAsync = promisify(execFile);

const MONOCHROME_HEX = new Set([
  '#060608', '#020203', '#101014', '#17171d',
  '#ffffff', '#f5f5f7', '#a1a1aa', '#52525b', '#27272a',
  '#000000', '#1e1e1e',
]);

function isChromaticHex(color) {
  if (typeof color !== 'string') return false;
  const c = color.trim().toLowerCase();
  if (!c.startsWith('#') || (c.length !== 7 && c.length !== 4)) return false;
  if (MONOCHROME_HEX.has(c)) return false;
  const full = c.length === 4
    ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`
    : c;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  return Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) > 16;
}

async function ensureEntrypointsExist(repoRoot) {
  await fs.access(path.join(repoRoot, 'bin', 'fremion.js'));
  await fs.access(path.join(repoRoot, 'src', 'index.js'));
}

async function runNodeSyntaxCheck(filePath) {
  await execFileAsync(process.execPath, ['--check', filePath], {
    shell: false,
    windowsHide: true,
    timeout: 15_000,
  });
}

export const tests = [
  {
    id: 'T3-P2-01',
    tier: 3,
    feature: 'F3+F6',
    name: 'Bidirectional .excalidraw v2 round-trip preserving Vietnamese NFC, KaTeX MathExpr, deleted/legacy cleanup, and customData.fremion',
    timeoutMs: 90_000,
    async run(ctx) {
      await ensureEntrypointsExist(ctx.repoRoot);

      const nfdTitle = 'Đạo hàm & Tích phân — Ơ Ư Ả Ạ'.normalize('NFD');
      const nfcTitle = nfdTitle.normalize('NFC');
      const inputJson = ctx.fixtures.makeValidExcalidraw({
        title: nfdTitle,
        latex: '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
        includeDeleted: true,
        includeLegacy: true,
      });

      // Preserve NFD inside input file to prove codec normalizes NFD -> NFC on import/export
      const titleElInput = inputJson.elements.find((e) => e.id === 'txt_title_vi');
      assert.ok(titleElInput, 'Fixture missing txt_title_vi');
      titleElInput.text = nfdTitle;

      const inputExcalidrawPath = path.join(ctx.tempDir, 'input.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'scene.js');
      const roundtripPath = path.join(ctx.tempDir, 'roundtrip.excalidraw');
      await fs.writeFile(inputExcalidrawPath, JSON.stringify(inputJson, null, 2), 'utf8');

      const toSceneRes = await ctx.cli.runFremion(
        ['storyboard', inputExcalidrawPath, '--out', scenePath],
        { timeoutMs: 60_000 },
      );
      assert.equal(toSceneRes.code, 0, `storyboard -> scene.js failed:\n${toSceneRes.stderr}\n${toSceneRes.stdout}`);
      await runNodeSyntaxCheck(scenePath);

      const toExcalidrawRes = await ctx.cli.runFremion(
        ['storyboard', scenePath, '--out', roundtripPath],
        { timeoutMs: 60_000 },
      );
      assert.equal(toExcalidrawRes.code, 0, `storyboard -> roundtrip.excalidraw failed:\n${toExcalidrawRes.stderr}\n${toExcalidrawRes.stdout}`);

      const rt = JSON.parse(await fs.readFile(roundtripPath, 'utf8'));
      assert.equal(rt.type, 'excalidraw');
      assert.equal(rt.version, 2);
      assert.ok(Array.isArray(rt.elements) && rt.elements.length > 0);

      assert.equal(
        rt.elements.some((e) => e.id === 'deleted_ghost' || e.isDeleted === true),
        false,
        'Expected deleted_ghost / isDeleted: true elements to be stripped',
      );

      const legacyRect = rt.elements.find((e) => e.id === 'legacy_rect' || e.customData?.fremion?.nodeId === 'legacy_rect');
      assert.ok(legacyRect, 'Expected legacy_rect to survive round-trip');
      assert.equal(legacyRect.boundElementIds, undefined, 'Expected legacy boundElementIds normalized away');
      assert.equal(legacyRect.strokeSharpness, undefined, 'Expected legacy strokeSharpness normalized away');
      assert.ok(Array.isArray(legacyRect.boundElements) || legacyRect.roundness != null, 'Expected normalized v2 boundElements/roundness');

      const rtTitle = rt.elements.find((e) => e.id === 'txt_title_vi' || e.customData?.fremion?.nodeId === 'txt_title_vi');
      assert.ok(rtTitle, 'Expected txt_title_vi in roundtrip.excalidraw');
      assert.equal(rtTitle.text, nfcTitle, 'Expected NFD Vietnamese text normalized to NFC');
      assert.ok(Math.abs(rtTitle.x - titleElInput.x) <= 2, `Expected title x within 2px (${rtTitle.x} vs ${titleElInput.x})`);
      assert.ok(Math.abs(rtTitle.y - titleElInput.y) <= 2, `Expected title y within 2px (${rtTitle.y} vs ${titleElInput.y})`);
      assert.ok(rtTitle.opacity >= 0 && rtTitle.opacity <= 100);

      const rtEq = rt.elements.find((e) => e.id === 'eq_integral' || e.customData?.fremion?.nodeId === 'eq_integral');
      assert.ok(rtEq, 'Expected eq_integral in roundtrip.excalidraw');
      const cw = rtEq.customData?.fremion;
      assert.ok(cw, 'Expected customData.fremion preserved on eq_integral');
      assert.equal(cw.nodeType, 'MathExpr');
      assert.ok(typeof cw.latex === 'string' && cw.latex.includes('\\int_0^1'));
      assert.equal(cw.enterAt, 0.5);
      assert.equal(cw.duration, 0.65);
      assert.equal(cw.ease, 'power3.inOut');
      assert.equal(cw.sfx, 'chime');

      // Negative validation: malformed Excalidraw MUST exit non-zero
      const malformedPath = path.join(ctx.tempDir, 'malformed.excalidraw');
      await fs.writeFile(malformedPath, JSON.stringify(ctx.fixtures.makeMalformedExcalidraw('wrong-type')), 'utf8');
      const badRes = await ctx.cli.runFremion(
        ['storyboard', malformedPath, '--out', path.join(ctx.tempDir, 'bad-scene.js')],
        { timeoutMs: 60_000 },
      );
      assert.notEqual(badRes.code, 0, 'Expected fremion storyboard to reject malformed Excalidraw (wrong-type)');
    },
  },

  {
    id: 'T3-P2-02',
    tier: 3,
    feature: 'F6+F7',
    name: 'AI Director Pipeline (DirectorBrief -> .excalidraw v2 Storyboard -> generated Scene ESM Composition)',
    timeoutMs: 90_000,
    async run(ctx) {
      await ensureEntrypointsExist(ctx.repoRoot);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const briefPath = path.join(ctx.tempDir, 'director-brief.json');
      const storyboardPath = path.join(ctx.tempDir, 'storyboard.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'director-scene.js');
      await fs.writeFile(briefPath, JSON.stringify(brief, null, 2), 'utf8');

      const r1 = await ctx.cli.runFremion(['storyboard', briefPath, '--out', storyboardPath], { timeoutMs: 60_000 });
      assert.equal(r1.code, 0, `storyboard brief->excalidraw failed:\n${r1.stderr}\n${r1.stdout}`);

      const board = JSON.parse(await fs.readFile(storyboardPath, 'utf8'));
      assert.equal(board.type, 'excalidraw');
      assert.equal(board.version, 2);
      assert.ok(Array.isArray(board.elements) && board.elements.length > 0, 'Expected non-empty storyboard elements');
      assert.equal(board.elements.some((e) => e.isDeleted === true), false, 'Expected zero deleted elements');

      const accents = new Set();
      let hasCwMeta = false;
      for (const el of board.elements) {
        if (typeof el.text === 'string') {
          assert.equal(el.text, el.text.normalize('NFC'), 'Expected NFC Vietnamese text in storyboard');
        }
        if (isChromaticHex(el.strokeColor)) accents.add(el.strokeColor.toLowerCase());
        if (isChromaticHex(el.backgroundColor)) accents.add(el.backgroundColor.toLowerCase());
        if (el.customData?.fremion?.beatId || el.customData?.fremion?.sfx) hasCwMeta = true;
      }
      assert.ok(accents.size <= 2, `Expected <= 2 chromatic accents in storyboard, got ${[...accents].join(', ')}`);
      assert.ok(hasCwMeta, 'Expected customData.fremion beat/sfx metadata in storyboard');

      const r2 = await ctx.cli.runFremion(['storyboard', storyboardPath, '--out', scenePath], { timeoutMs: 60_000 });
      assert.equal(r2.code, 0, `storyboard excalidraw->scene.js failed:\n${r2.stderr}\n${r2.stdout}`);
      await runNodeSyntaxCheck(scenePath);

      const { Composition } = await import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
      const sceneMod = await import(pathToFileURL(scenePath).href);
      const sceneDef = sceneMod.default ?? sceneMod;
      const comp = new Composition(sceneDef);
      assert.ok(comp.durationInFrames >= 360, `Expected durationInFrames >= 360 for 6s brief, got ${comp.durationInFrames}`);

      const compCtx = await comp.setup();
      comp.evaluate(0, compCtx);
      comp.evaluate(180, compCtx);

      const ch1Count = compCtx.timeline.chapters.filter((c) => c.title === 'NGHỊCH LÝ 0/0').length;
      const ch2Count = compCtx.timeline.chapters.filter((c) => c.title === 'CÁT TUYẾN HỘI TỤ').length;
      assert.equal(ch1Count, 1, `Expected chapter "NGHỊCH LÝ 0/0" registered once, got ${ch1Count}`);
      assert.equal(ch2Count, 1, `Expected chapter "CÁT TUYẾN HỘI TỤ" registered once, got ${ch2Count}`);
      assert.ok(compCtx.timeline.sfxEvents.length >= 3, `Expected >= 3 sfxEvents, got ${compCtx.timeline.sfxEvents.length}`);
    },
  },

  {
    id: 'T3-P2-03',
    tier: 3,
    feature: 'F6+F9',
    name: 'Excalidraw-derived Scene audited by VisualAuditor and rendered to ffprobe-verified 1080p60 MP4',
    timeoutMs: 360_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const boardPath = path.join(ctx.tempDir, 'board.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'board-scene.js');
      const preAuditPath = path.join(ctx.tempDir, 'pre-audit.json');
      const outMp4 = path.join(ctx.tempDir, 'board-out.mp4');
      const mp4AuditPath = path.join(ctx.tempDir, 'mp4-audit.json');

      await fs.writeFile(boardPath, JSON.stringify(ctx.fixtures.makeValidExcalidraw(), null, 2), 'utf8');

      const rStory = await ctx.cli.runFremion(['storyboard', boardPath, '--out', scenePath], { timeoutMs: 60_000 });
      assert.equal(rStory.code, 0, `storyboard failed:\n${rStory.stderr}\n${rStory.stdout}`);

      const rPreAudit = await ctx.cli.runFremion(['audit', scenePath, '--out', preAuditPath], { timeoutMs: 90_000 });
      assert.equal(rPreAudit.code, 0, `pre-audit failed:\n${rPreAudit.stderr}\n${rPreAudit.stdout}`);
      const preReport = JSON.parse(await fs.readFile(preAuditPath, 'utf8'));
      assert.equal(preReport.passed, true, `Expected pre-audit passed=true, got ${JSON.stringify(preReport.violations)}`);
      assert.ok(preReport.metrics.minNegativeSpaceRatio >= 0.60, `Expected minNegativeSpaceRatio >= 0.60, got ${preReport.metrics.minNegativeSpaceRatio}`);
      assert.ok(preReport.metrics.maxOverlapAreaPx <= 4, `Expected maxOverlapAreaPx <= 4, got ${preReport.metrics.maxOverlapAreaPx}`);

      const rRender = await ctx.cli.runFremion(['render', scenePath, '--out', outMp4], { timeoutMs: 300_000 });
      assert.equal(rRender.code, 0, `render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const rMp4Audit = await ctx.cli.runFremion(['audit', scenePath, '--mp4', outMp4, '--out', mp4AuditPath], { timeoutMs: 90_000 });
      assert.equal(rMp4Audit.code, 0, `mp4 audit failed:\n${rMp4Audit.stderr}\n${rMp4Audit.stdout}`);
      const mp4Report = JSON.parse(await fs.readFile(mp4AuditPath, 'utf8'));
      assert.equal(mp4Report.passed, true, `Expected mp4-audit passed=true, got ${JSON.stringify(mp4Report.violations)}`);
      assert.ok(mp4Report.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${mp4Report.metrics.minContrast}`);

      const probe = await ctx.mediaProbe.probeMp4(outMp4);
      ctx.assert.assertValidMp4(probe, {
        width: 1920,
        height: 1080,
        fps: 60,
        videoCodec: 'h264',
        audioCodec: 'aac',
        sampleRate: 48000,
        channels: 2,
        maxAvSyncDeltaSec: 0.1,
      });
    },
  },

  {
    id: 'T3-P2-04',
    tier: 3,
    feature: 'F7+F9',
    name: 'AI Director self-audit gate rejects contrast/bleed/overlap defects and passes clean Director render',
    timeoutMs: 900_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe', 'browser']);
      // Anti-Fake-Pass Precondition: entrypoints MUST exist before negative exit checks
      await ensureEntrypointsExist(ctx.repoRoot);

      const defectSpecs = [
        { violation: 'contrast', expectedRule: 'contrast' },
        { violation: 'bleed', expectedRule: 'clipping' },
        { violation: 'overlap', expectedRule: 'overlap' },
      ];

      for (const spec of defectSpecs) {
        const defectScene = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
          fileName: `defect-${spec.violation}.js`,
          id: `defect-${spec.violation}`,
          durationInFrames: 90,
          violation: spec.violation,
          repoRoot: ctx.repoRoot,
          withDelayRender: true,
        });
        const reportPath = path.join(ctx.tempDir, `defect-${spec.violation}-report.json`);
        const res = await ctx.cli.runFremion(['audit', defectScene, '--out', reportPath], { timeoutMs: 90_000 });
        assert.notEqual(res.code, 0, `Expected fremion audit to fail non-zero on ${spec.violation} defect`);

        const rep = JSON.parse(await fs.readFile(reportPath, 'utf8'));
        assert.equal(rep.passed, false, `Expected report.passed=false on ${spec.violation} defect`);
        assert.ok(
          Array.isArray(rep.violations) &&
            rep.violations.some((v) => v.severity === 'error' && v.rule === spec.expectedRule),
          `Expected error violation rule="${spec.expectedRule}" for ${spec.violation}, got ${JSON.stringify(rep.violations)}`,
        );
      }

      // Clean AI Director brief -> storyboard -> render -> audit --mp4
      const briefPath = path.join(ctx.tempDir, 'clean-brief.json');
      const cleanScene = path.join(ctx.tempDir, 'clean-director-scene.js');
      const cleanMp4 = path.join(ctx.tempDir, 'clean-director.mp4');
      const cleanReportPath = path.join(ctx.tempDir, 'clean-audit.json');

      await fs.writeFile(briefPath, JSON.stringify(ctx.fixtures.makeDirectorBrief({ language: 'vi' }), null, 2), 'utf8');

      const rStory = await ctx.cli.runFremion(['storyboard', briefPath, '--out', cleanScene], { timeoutMs: 60_000 });
      assert.equal(rStory.code, 0, `clean director storyboard failed:\n${rStory.stderr}\n${rStory.stdout}`);

      const rRender = await ctx.cli.runFremion(['render', cleanScene, '--out', cleanMp4], { timeoutMs: 720_000 });
      assert.equal(rRender.code, 0, `clean director render failed:\n${rRender.stderr}\n${rRender.stdout}`);

      const rAudit = await ctx.cli.runFremion(['audit', cleanScene, '--mp4', cleanMp4, '--out', cleanReportPath], { timeoutMs: 90_000 });
      assert.equal(rAudit.code, 0, `clean director audit failed:\n${rAudit.stderr}\n${rAudit.stdout}`);

      const cleanReport = JSON.parse(await fs.readFile(cleanReportPath, 'utf8'));
      assert.equal(cleanReport.passed, true, `Expected clean Director audit passed=true, got ${JSON.stringify(cleanReport.violations)}`);

      const probe = await ctx.mediaProbe.probeMp4(cleanMp4);
      ctx.assert.assertValidMp4(probe, { width: 1920, height: 1080, fps: 60, maxAvSyncDeltaSec: 0.1 });

      const kfDir = path.join(ctx.tempDir, 'clean-keyframes');
      const [kf90] = await ctx.mediaProbe.extractKeyframes(cleanMp4, { frames: [90] }, kfDir);
      ctx.assert.assertNoEdgeBleed(await ctx.mediaProbe.analyzePng(kf90), 4);
    },
  },

  {
    id: 'T3-P2-05',
    tier: 3,
    feature: 'F5+F7',
    name: 'AI Director Vietnamese beat pacing coupled with pluggable VoiceoverAdapter, Timeline.loadBeats, and BGM sidechain ducking',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg', 'ffprobe']);
      await ensureEntrypointsExist(ctx.repoRoot);

      const brief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });
      const adapterPath = await ctx.fixtures.writeVoiceoverAdapter(ctx.tempDir, { fileName: 'director-vo-adapter.mjs' });
      const adapterMod = await import(pathToFileURL(adapterPath).href);

      const { Timeline, OfflineMixer, assertVoiceoverAdapter } = await import(
        pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href
      );

      assertVoiceoverAdapter(adapterMod);

      const timeline = new Timeline({ fps: 60, seed: 2026 });
      timeline.loadBeats(brief);

      assert.equal(timeline.chapters.length, 2, `Expected 2 chapters, got ${timeline.chapters.length}`);
      assert.equal(timeline.chapters[0].title, 'NGHỊCH LÝ 0/0');
      assert.equal(timeline.chapters[1].title, 'CÁT TUYẾN HỘI TỤ');

      const voDir = path.join(ctx.tempDir, 'director-vo');
      for (const beat of brief.beats) {
        const voRes = await adapterMod.synthesize({
          text: beat.narration,
          language: brief.language,
          outputDir: voDir,
        });
        assert.ok(voRes.durationSec > 0, `Expected durationSec > 0 for ${beat.id}`);
        assert.equal(voRes.sampleRate, 48000);
        assert.ok(Array.isArray(voRes.wordTimings) && voRes.wordTimings.length > 0);
        for (const wt of voRes.wordTimings) {
          assert.equal(wt.word, wt.word.normalize('NFC'), `Expected NFC wordTiming "${wt.word}"`);
        }

        timeline.addVoice({ time: beat.start, adapterResult: voRes, volume: 1.0 });
        for (const cue of beat.sfx || []) {
          timeline.sfx(cue, beat.start);
        }
      }

      const ambientPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');
      timeline.addBgm({ time: 0, audioPath: ambientPath, volume: 0.14, duckTo: 0.28, loop: true });

      const mixedWavPath = path.join(ctx.tempDir, 'director-mix.wav');
      const mixer = new OfflineMixer({ baseDir: ctx.repoRoot });
      await mixer.mix(timeline, { outputPath: mixedWavPath });

      const wav = await ctx.mediaProbe.parseWav(mixedWavPath);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        minDurationSec: 5.5,
        nonSilent: true,
        maxClippingCount: 0,
      });
    },
  },
];
