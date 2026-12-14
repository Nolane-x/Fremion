/**
 * W7-M5 / ADR-030 Integration & Determinism Suite
 * Validates «Bản Đồ Thế Giới & Chủ Quyền Việt Nam» (45.0s / 2,700 frames @ 1920x1080, 60fps).
 *
 * Covers:
 * - Constitutional invariants (zero Math.random, Date.now, legacy serif, external URLs, personal paths, NFC)
 * - director-brief.json schema & retention pacing (>= 85)
 * - captions.vtt NFC byte parity & WebVTT cue parsing
 * - Seek-invariance (0 -> 1500 -> 300 -> 2400 -> 300) across GeoMap2D v2 globe/routes/flyTo/clipShape & 60fps rigs
 * - AssetAuditor (incl. Vietnam Sovereignty QA across all 4 GeoMap2D instances)
 * - VisualAuditor across all 4 acts in real Headless Chrome CDP
 * - Broadcast audio mastering (-14.0 LUFS / <= -1.0 dBTP) & AudioAuditor
 * - Rendered output.mp4 ffprobe stream verification (1920x1080, 60fps, ~45s, H.264 + AAC 48kHz stereo, < 45 MB)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  Composition,
  parseVtt,
  validateDirectorBrief,
  scoreRetentionPacing,
  auditAssets,
  auditAudioMix,
  auditSceneGeometry,
  OfflineMixer,
  measureLoudnessLufs,
  measureTruePeak,
  runVisualAudit,
} from '../src/index.js';
import { probeMedia } from '../src/render/ffmpeg-muxer.js';
import * as sceneMod from '../scenes/wave7-vietnam-world-atlas/scene.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCENE_DIR = path.join(REPO_ROOT, 'scenes', 'wave7-vietnam-world-atlas');
const SCENE_PATH = path.join(SCENE_DIR, 'scene.js');
const BRIEF_PATH = path.join(SCENE_DIR, 'director-brief.json');
const VTT_PATH = path.join(SCENE_DIR, 'captions.vtt');
const MP4_PATH = path.join(SCENE_DIR, 'output.mp4');
const BANNED_SERIF = String.fromCharCode(71, 101, 111, 114, 103, 105, 97);

function findNodesById(root) {
  const map = new Map();
  const walk = (n) => {
    if (!n) return;
    if (n.id) map.set(n.id, n);
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(root);
  return map;
}

function snapshotSceneState(nodes, camera) {
  const a1Globe = nodes.get('a1_globe');
  const a1Math = nodes.get('a1_math');
  const a2Map = nodes.get('a2_world_map');
  const a3Map = nodes.get('a3_vn_map');
  const a4Globe = nodes.get('a4_globe_accent');
  const rig2 = nodes.get('rig_act2');
  const rig4 = nodes.get('rig_act4');
  return {
    camera: { x: camera.x, y: camera.y, zoom: camera.zoom },
    a1Globe: {
      centerLon: a1Globe.centerLon,
      centerLat: a1Globe.centerLat,
      roll: a1Globe.roll,
      clipShape: a1Globe.clipShape,
      route0: a1Globe.routes?.[0]?.drawProgress,
      opacity: a1Globe.opacity,
      visible: a1Globe.visible,
    },
    a1Math: {
      clipShape: a1Math.clipShape,
      opacity: a1Math.opacity,
      visible: a1Math.visible,
    },
    a2Map: {
      routes: a2Map.routes.map((r) => r.drawProgress),
      opacity: a2Map.opacity,
      visible: a2Map.visible,
    },
    a3Map: {
      bounds: { ...a3Map.bounds },
      opacity: a3Map.opacity,
      visible: a3Map.visible,
    },
    a4Globe: {
      centerLon: a4Globe.centerLon,
      centerLat: a4Globe.centerLat,
      opacity: a4Globe.opacity,
      visible: a4Globe.visible,
    },
    rig2: {
      x: rig2.x,
      y: rig2.y,
      expression: rig2.expression,
      opacity: rig2.opacity,
      pose: { ...rig2.pose },
    },
    rig4: {
      x: rig4.x,
      y: rig4.y,
      expression: rig4.expression,
      opacity: rig4.opacity,
      pose: { ...rig4.pose },
    },
  };
}

function getWorldFoot(rig, side) {
  const joints = rig.getJointPositions();
  const pt = joints[side === 'left' ? 'footL' : 'footR'];
  const m = rig.getWorldMatrix();
  return {
    x: m[0] * pt.x + m[2] * pt.y + m[4],
    y: m[1] * pt.x + m[3] * pt.y + m[5],
  };
}

test('W7-M5: constitutional hygiene, browser purity, director-brief.json schema, and NFC captions.vtt parity', async () => {
  const sceneSrc = await fs.readFile(SCENE_PATH, 'utf8');
  const briefRaw = await fs.readFile(BRIEF_PATH, 'utf8');
  const vttRaw = await fs.readFile(VTT_PATH, 'utf8');

  // Strict browser-safe imports & determinism invariants
  assert.equal(/^\s*import\s+[^;]*['"]node:/m.test(sceneSrc), false, 'scene.js must not statically import node:*');
  assert.equal(
    /^\s*import\s+[^;]*['"]\.\.\/\.\.\/src\/(?:render|studio)\//m.test(sceneSrc),
    false,
    'scene.js must not import render/* or studio/*',
  );
  assert.equal(/\bMath\.random\s*\(|\bDate\.now\s*\(|\b_nextId\b/.test(sceneSrc), false, 'scene.js must be deterministic');
  assert.equal(/https?:\/\/|wss?:\/\/|ftp:\/\//i.test(sceneSrc), false, 'scene.js must not embed external URLs');

  for (const [label, content] of [
    ['scene.js', sceneSrc],
    ['director-brief.json', briefRaw],
    ['captions.vtt', vttRaw],
  ]) {
    assert.equal(content.toLowerCase().includes(BANNED_SERIF.toLowerCase()), false, `${label} must not reference legacy serif`);
    assert.equal(/(?:[A-Z]:(?:\\|\/)Users(?:\\|\/)|\/(?:Users|home)\/[A-Za-z0-9._-]+\/)/i.test(content), false, `${label} must not leak personal paths`);
    assert.equal(content, content.normalize('NFC'), `${label} must be strictly NFC normalized`);
  }

  // DirectorBrief schema & pacing gates
  const brief = JSON.parse(briefRaw);
  const validated = validateDirectorBrief(brief);
  assert.equal(validated.id, 'wave7-vietnam-world-atlas');
  assert.equal(validated.width, 1920);
  assert.equal(validated.height, 1080);
  assert.equal(validated.fps, 60);
  assert.equal(validated.durationSec, 45);
  assert.equal(validated.chapters.length, 4);
  assert.equal(validated.beats.length, 15);

  const pacing = scoreRetentionPacing(brief);
  assert.ok(pacing.score >= 85, `Expected pacing score >= 85, got ${pacing.score}`);
  assert.ok(pacing.metrics.maxStaticHoldSec <= 8.0, `Expected maxStaticHoldSec <= 8.0, got ${pacing.metrics.maxStaticHoldSec}`);

  // captions.vtt NFC parity with INLINE_VTT
  assert.equal(sceneMod.INLINE_VTT.replace(/\r\n/g, '\n'), vttRaw.replace(/\r\n/g, '\n'));
  const cues = parseVtt(vttRaw);
  assert.equal(cues.length, 15);
  assert.equal(cues[0].start, 0);
  assert.equal(cues[cues.length - 1].end, 45);
  for (const cue of cues) {
    assert.equal(cue.text, cue.text.normalize('NFC'));
  }
});

test('W7-M5: seek-invariance (0 -> 1500 -> 300 -> 2400 -> 300), AssetAuditor (Vietnam Sovereignty QA), and -14 LUFS audio mastering', async () => {
  const comp = await Composition.fromScene(sceneMod);
  assert.equal(comp.id, 'wave7-vietnam-world-atlas');
  assert.equal(comp.width, 1920);
  assert.equal(comp.height, 1080);
  assert.equal(comp.fps, 60);
  assert.equal(comp.durationInFrames, 2700);

  const ctx = await comp.setup();
  await ctx.renderGate.waitForReady();
  const nodes = findNodesById(ctx.stage.root);

  // Verify core Wave 7 flagship primitives are mounted
  assert.equal(nodes.get('a1_globe').projection, 'orthographic');
  assert.equal(nodes.get('a1_globe').clipShape?.type, 'circle');
  assert.equal(nodes.get('a1_math').clipShape?.type, 'circle');
  assert.equal(nodes.get('a1_title').richText, true);
  assert.equal(nodes.get('a2_world_map').projection, 'naturalEarth');
  assert.equal(nodes.get('a2_world_map').centerLon, 108);
  assert.equal(nodes.get('rig_act2').characterFps, 60);
  const a3Insets = nodes.get('a3_vn_map').insets;
  assert.equal(a3Insets.length, 2);
  assert.ok(a3Insets.some((ins) => /Hoàng Sa/i.test(ins.title ?? '')), 'Expected Hoàng Sa inset panel');
  assert.ok(a3Insets.some((ins) => /Trường Sa/i.test(ins.title ?? '')), 'Expected Trường Sa inset panel');
  assert.equal(nodes.get('a4_globe_accent').clipShape?.type, 'circle');
  assert.equal(nodes.get('a4_summary').richText, true);
  assert.equal(nodes.get('rig_act4').characterFps, 60);

  // Verify Act 2 60fps narrator footLock world-pinning (<= 0.01px drift) and grounded floor alignment
  const rig2 = nodes.get('rig_act2');
  const rig4 = nodes.get('rig_act4');
  assert.ok((rig2.footLock?.left?.length ?? 0) >= 1 && (rig2.footLock?.right?.length ?? 0) >= 1, 'Expected active footLock windows on rig_act2');
  for (const side of ['left', 'right']) {
    for (const { t0, t1 } of rig2.footLock[side]) {
      const f0 = Math.ceil(t0 * 60) + 1;
      const f1 = Math.floor(t1 * 60) - 1;
      let firstPos = null;
      let maxDrift = 0;
      for (let f = f0; f <= f1; f++) {
        comp.evaluate(f, ctx);
        const pos = getWorldFoot(rig2, side);
        if (!firstPos) firstPos = pos;
        else maxDrift = Math.max(maxDrift, Math.hypot(pos.x - firstPos.x, pos.y - firstPos.y));
      }
      assert.ok(maxDrift <= 0.01, `footLock ${side} [${t0}, ${t1}] drifted ${maxDrift.toFixed(4)}px (> 0.01px)`);
    }
  }
  comp.evaluate(1140, ctx);
  assert.ok(Math.abs(Math.max(getWorldFoot(rig2, 'left').y, getWorldFoot(rig2, 'right').y) - rig2.groundY) <= 3.0, 'rig_act2 feet must rest cleanly on a2_floor at t=19s');
  for (const f of [2340, 2580]) {
    comp.evaluate(f, ctx);
    assert.ok(Math.abs(Math.max(getWorldFoot(rig4, 'left').y, getWorldFoot(rig4, 'right').y) - rig4.groundY) <= 3.0, `rig_act4 feet must rest cleanly on a4_floor at frame ${f}`);
  }

  // Exact seek-invariance sequence: 0 -> 1500 -> 300 -> 2400 -> 300
  comp.evaluate(0, ctx);
  comp.evaluate(1500, ctx);
  const snap1500 = snapshotSceneState(nodes, ctx.camera);
  assert.equal(snap1500.a3Map.visible, true);

  comp.evaluate(300, ctx);
  const snap300First = snapshotSceneState(nodes, ctx.camera);
  assert.equal(snap300First.a1Globe.visible, true);
  assert.ok(snap300First.a1Globe.centerLon > 26 && snap300First.a1Globe.centerLon < 108, 'Expected globe mid-rotation at frame 300');

  comp.evaluate(2400, ctx);
  const snap2400 = snapshotSceneState(nodes, ctx.camera);
  assert.equal(snap2400.a4Globe.visible, true);
  assert.ok(snap2400.a4Globe.centerLon > 96, 'Expected Act 4 accent globe rotating at frame 2400');

  comp.evaluate(300, ctx);
  const snap300Second = snapshotSceneState(nodes, ctx.camera);
  assert.deepEqual(snap300Second, snap300First, 'Frame 300 state drifted after 0 -> 1500 -> 300 -> 2400 -> 300 seek jump');

  // AssetAuditor (including Vietnam Sovereignty QA)
  const assetAudit = await auditAssets({
    stage: ctx.stage,
    timeline: ctx.timeline,
    rootDir: REPO_ROOT,
    sceneDir: SCENE_DIR,
  });
  assert.equal(assetAudit.passed, true, `AssetAuditor failed: ${JSON.stringify(assetAudit.errors)}`);
  assert.equal((assetAudit.errors ?? []).length, 0);
  assert.ok(
    (assetAudit.metrics?.vietnamMapsAudited ?? 0) >= 4,
    `Expected >= 4 Vietnam-audited GeoMap2D nodes, got ${JSON.stringify(assetAudit.metrics)}`,
  );

  // Broadcast audio mastering (-14.0 LUFS / <= -1.0 dBTP)
  const mixer = new OfflineMixer({ sampleRate: 48000, mastering: true });
  const mixed = await mixer.mix(ctx.timeline, { durationSec: 45 });
  const audioAudit = auditAudioMix(mixed, ctx.timeline.toAudioEventGraph());
  assert.equal(audioAudit.passed, true, `AudioAuditor failed: ${JSON.stringify(audioAudit.errors)}`);
  assert.equal((audioAudit.errors ?? []).length, 0);
  assert.equal((audioAudit.warnings ?? []).length, 0, `AudioAuditor warnings: ${JSON.stringify(audioAudit.warnings)}`);

  // Fast pure-JS dense geometry sweep (step=15 across 0..2699 + explicit f=855) for zero motion overlaps
  const denseFrames = [];
  for (let f = 0; f < comp.durationInFrames; f += 15) denseFrames.push(f);
  if (!denseFrames.includes(855)) denseFrames.push(855);
  denseFrames.sort((a, b) => a - b);
  const denseGeo = auditSceneGeometry(ctx.stage, ctx.timeline, denseFrames, { checkMomentum: false });
  const denseErrors = (denseGeo.violations ?? []).filter((v) => v.severity === 'error');
  assert.equal(denseGeo.passed, true, `Dense auditSceneGeometry failed: ${JSON.stringify(denseErrors.slice(0, 5))}`);
  assert.equal(denseErrors.length, 0, `Expected 0 dense geometry errors, got ${denseErrors.length}`);
  assert.equal(denseGeo.metrics.maxOverlapAreaPx, 0, `Expected maxOverlapAreaPx === 0, got ${denseGeo.metrics.maxOverlapAreaPx}`);

  // Continuity regression guards (MEDIUM-1..4: aperture reveal, globe turn, Act 2 narrator handoffs)
  const a1Math = nodes.get('a1_math');
  const a4Globe = nodes.get('a4_globe_accent');
  for (const f of [0, 23, 24]) {
    comp.evaluate(f, ctx);
    assert.equal(a1Math.opacity, 0, `a1_math must remain opacity=0 at frame ${f} before reveal`);
    assert.equal(a1Math.clipShape?.r, 120, `a1_math clipShape.r must start at 120 without chop at frame ${f}`);
  }
  comp.evaluate(25, ctx);
  assert.ok(a1Math.opacity > 0 && a1Math.opacity < 0.25, `a1_math should fade in smoothly at f=25, got ${a1Math.opacity}`);
  assert.ok(a1Math.clipShape?.r > 120 && a1Math.clipShape?.r < 160, `a1_math aperture should expand smoothly at f=25, got ${a1Math.clipShape?.r}`);
  comp.evaluate(60, ctx);
  assert.equal(a1Math.opacity, 1, 'a1_math should be fully visible by f=60');

  comp.evaluate(2171, ctx);
  const lon2171 = a4Globe.centerLon;
  comp.evaluate(2172, ctx);
  const lon2172 = a4Globe.centerLon;
  comp.evaluate(2175, ctx);
  const lon2175 = a4Globe.centerLon;
  assert.equal(lon2171, 96, `a4_globe_accent must start at centerLon=96 before rotateGlobe (got ${lon2171})`);
  assert.equal(lon2172, 96, `a4_globe_accent must have zero snap at f=2172 (got ${lon2172})`);
  assert.ok(lon2175 > 96, `a4_globe_accent should advance smoothly east after f=2172 (got ${lon2175})`);

  const maxRigJointDelta = (rig, fA, fB) => {
    const sampleWorld = (f) => {
      comp.evaluate(f, ctx);
      const joints = rig.getJointPositions();
      const m = rig.getWorldMatrix();
      const out = {};
      for (const [k, pt] of Object.entries(joints)) {
        out[k] = { x: m[0] * pt.x + m[2] * pt.y + m[4], y: m[1] * pt.x + m[3] * pt.y + m[5] };
      }
      return out;
    };
    const jA = sampleWorld(fA);
    const jB = sampleWorld(fB);
    let maxD = 0;
    for (const k of Object.keys(jA)) {
      maxD = Math.max(maxD, Math.hypot(jB[k].x - jA[k].x, jB[k].y - jA[k].y));
    }
    return maxD;
  };
  const walkStartDelta = maxRigJointDelta(rig2, 683, 684);
  assert.ok(walkStartDelta <= 1.0, `rig_act2 walk-start pop at f=683->684: ${walkStartDelta.toFixed(2)}px (> 1.0px)`);
  const handoffDelta = maxRigJointDelta(rig2, 959, 960);
  assert.ok(handoffDelta <= 1.0, `rig_act2 action-to-poseTrack teleport at f=959->960: ${handoffDelta.toFixed(2)}px (> 1.0px)`);

  const lufs = audioAudit.metrics.integratedLufs;
  const truePeakDb = audioAudit.metrics.truePeakDbtp;
  assert.ok(lufs >= -14.6 && lufs <= -13.4, `Expected integrated loudness within -14.0 ± 0.6 LUFS, got ${lufs}`);
  assert.ok(truePeakDb <= -1.0 + 1e-6, `Expected true peak <= -1.0 dBTP, got ${truePeakDb}`);

  const tpDirect = measureTruePeak(mixed.left, mixed.right);
  assert.ok(tpDirect.truePeakDbtp <= -1.0 + 1e-6, `Direct measureTruePeak exceeded -1.0 dBTP: ${tpDirect.truePeakDbtp}`);
  const lufsDirect = measureLoudnessLufs(mixed, mixed.sampleRate);
  assert.ok(
    lufsDirect.integratedLufs >= -14.6 && lufsDirect.integratedLufs <= -13.4,
    `Direct measureLoudnessLufs out of -14.0 ± 0.6 LUFS range: ${lufsDirect.integratedLufs}`,
  );
});

test('W7-M5: VisualAuditor across all 4 acts in Chrome CDP and output.mp4 ffprobe stream compliance (< 45 MB)', async () => {
  // 1. VisualAuditor across all 4 acts (isolated tmpdir avoids races under CI --test-concurrency=2)
  const isolatedTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'w7m5-iso-'));
  const prevEnv = {
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  let vis;
  try {
    process.env.TMPDIR = isolatedTmp;
    process.env.TEMP = isolatedTmp;
    process.env.TMP = isolatedTmp;

    vis = await runVisualAudit(SCENE_PATH, {
      frames: [180, 960, 1800, 2400],
      checkMomentum: true,
    });
    const errors = (vis.violations ?? []).filter((v) => v.severity === 'error');
    assert.equal(vis.passed, true, `VisualAuditor failed across 4 acts: ${JSON.stringify(errors)}`);
    assert.equal(errors.length, 0);
    assert.equal(vis.metrics.maxOverlapAreaPx, 0);
    assert.ok(vis.metrics.minNegativeSpaceRatio >= 0.60, `Expected negativeSpace >= 0.60, got ${vis.metrics.minNegativeSpaceRatio}`);
    assert.ok(vis.metrics.minContrast >= 4.5, `Expected minContrast >= 4.5, got ${vis.metrics.minContrast}`);

    const leaked = (await fs.readdir(isolatedTmp)).filter((name) => name.startsWith('fremion-'));
    assert.equal(leaked.length, 0, `Leaked fremion-* temp dirs: ${leaked.join(', ')}`);
  } finally {
    for (const key of ['TMPDIR', 'TEMP', 'TMP']) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key];
    }
    await fs.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  // 2. Rendered output.mp4 existence, size (< 45 MB), and ffprobe streams
  const st = await fs.stat(MP4_PATH);
  assert.equal(st.isFile(), true, 'scenes/wave7-vietnam-world-atlas/output.mp4 must exist');
  assert.ok(st.size > 100 * 1024, `output.mp4 suspiciously small: ${st.size} bytes`);
  assert.ok(st.size < 45 * 1024 * 1024, `output.mp4 exceeds 45 MB ceiling: ${(st.size / (1024 * 1024)).toFixed(2)} MB`);

  const probe = await probeMedia(MP4_PATH);
  assert.equal(probe.hasVideo, true);
  assert.equal(probe.hasAudio, true);
  assert.equal(probe.width, 1920);
  assert.equal(probe.height, 1080);
  assert.ok(Math.abs(probe.fps - 60) < 0.05, `Expected 60fps, got ${probe.fps}`);
  assert.equal(probe.videoCodec, 'h264');
  assert.equal(probe.audioCodec, 'aac');
  assert.equal(probe.sampleRate, 48000);
  assert.equal(probe.channels, 2);
  assert.ok(Math.abs(probe.duration - 45) <= 0.35, `Expected ~45s duration, got ${probe.duration}s`);
  assert.ok(probe.avSyncDelta !== null && probe.avSyncDelta <= 0.15, `A/V sync delta too large: ${probe.avSyncDelta}s`);
});
