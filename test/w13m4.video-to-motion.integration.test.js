/**
 * W13-M4 (ADR-070): Real FFmpeg Video-to-Motion Integration Suite
 *
 * CI job: `linux-integration` (uses local FFmpeg & FFprobe; zero Chrome).
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';

import {
  discoverFfmpegBinary,
  discoverFfprobeBinary,
} from '../src/render/ffmpeg-muxer.js';
import {
  extractVideoMotionFeatures,
  extractVideoToMotionSidecar,
} from '../src/render/video-motion-extractor.js';
import { Stage } from '../src/core/stage.js';
import { StickCharacterRig } from '../src/primitives/stick-character-rig.js';
import {
  applyMotionSidecar,
  validateMotionSidecar,
} from '../src/studio/w12/sidecars/motion-sidecar.js';

const execFileAsync = promisify(execFile);

let tmpDir = '';
let ffmpegPath = '';
let ffprobePath = '';
let rightMoveMp4 = '';
let leftMoveMp4 = '';
let darkOnWhiteMp4 = '';
let audioOnlyMp4 = '';
let longMp4 = '';
let zeroByteMp4 = '';
let corruptMp4 = '';

async function synthMovingBarMp4(outPath, {
  width = 160,
  height = 90,
  fps = 30,
  durationSec = 1.2,
  bgColor = '0x060608',
  fgColor = 'white',
  startX = 16,
  travelX = Math.round(width * 0.6),
} = {}) {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'lavfi',
    '-i', `color=c=${bgColor}:s=${width}x${height}:r=${fps}:d=${durationSec}`,
    '-f', 'lavfi',
    '-i', `color=c=${fgColor}:s=16x60:r=${fps}:d=${durationSec}`,
    '-filter_complex', `[0:v][1:v]overlay=x='${startX}+(${travelX})*t/${durationSec}':y=15:shortest=1`,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'ultrafast',
    outPath,
  ];
  await execFileAsync(ffmpegPath, args, { shell: false, windowsHide: true, timeout: 30_000 });
}

before(async () => {
  ffmpegPath = await discoverFfmpegBinary();
  ffprobePath = await discoverFfprobeBinary();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-w13m4-'));
  rightMoveMp4 = path.join(tmpDir, 'moving-right.mp4');
  leftMoveMp4 = path.join(tmpDir, 'moving-left.mp4');
  darkOnWhiteMp4 = path.join(tmpDir, 'dark-on-white.mp4');
  audioOnlyMp4 = path.join(tmpDir, 'audio-only.mp4');
  longMp4 = path.join(tmpDir, 'long-clip.mp4');
  zeroByteMp4 = path.join(tmpDir, 'empty.mp4');
  corruptMp4 = path.join(tmpDir, 'corrupt.mp4');

  await synthMovingBarMp4(rightMoveMp4, { width: 160, height: 90, fps: 30, durationSec: 1.2 });
  await synthMovingBarMp4(leftMoveMp4, { width: 160, height: 90, fps: 30, durationSec: 1.0, startX: 120, travelX: -90 });
  await synthMovingBarMp4(darkOnWhiteMp4, { width: 160, height: 90, fps: 30, durationSec: 1.0, bgColor: 'white', fgColor: 'black', startX: 16, travelX: 90 });
  await execFileAsync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0', '-c:a', 'aac', audioOnlyMp4],
    { shell: false, windowsHide: true, timeout: 30_000 },
  );
  await execFileAsync(
    ffmpegPath,
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=60:duration=6',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
      longMp4,
    ],
    { shell: false, windowsHide: true, timeout: 30_000 },
  );
  await fs.writeFile(zeroByteMp4, Buffer.alloc(0));
  await fs.writeFile(corruptMp4, Buffer.from('not a real mp4 file'));
});

after(async () => {
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

describe('W13-M4 Integration: Real FFmpeg VideoMotionExtractor', () => {
  it('extracts deterministic silhouette centroid drift, velocity peak, and eccentricity from synthetic MP4', async () => {
    const opts = {
      ffmpegPath,
      ffprobePath,
      maxWidth: 160,
      maxHeight: 90,
      targetFps: 30,
      maxFrames: 60,
    };
    const resA = await extractVideoMotionFeatures(rightMoveMp4, opts);
    const resB = await extractVideoMotionFeatures(rightMoveMp4, opts);
    assert.deepEqual(resA, resB, 'Repeated FFmpeg extractions must be bit-identical');

    assert.equal(Object.isFrozen(resA), true);
    assert.equal(Object.isFrozen(resA.frames), true);
    assert.equal(Object.isFrozen(resA.envelope), true);
    assert.equal(resA.width, 160);
    assert.equal(resA.height, 90);
    assert.equal(resA.fps, 30);
    assert.ok(resA.frameCount >= 30 && resA.frameCount <= 37, `Unexpected frameCount=${resA.frameCount}`);

    const first = resA.frames[0];
    const last = resA.frames[resA.frames.length - 1];
    assert.ok(first.centroidX !== null && last.centroidX !== null);
    assert.ok(first.centroidX < 45, `Expected initial bar on left, got centroidX=${first.centroidX}`);
    assert.ok(last.centroidX > 100, `Expected final bar on right, got centroidX=${last.centroidX}`);
    assert.ok(last.centroidX - first.centroidX > 65);

    const meanVx = resA.frames.slice(1).reduce((s, f) => s + f.velocityX, 0) / (resA.frameCount - 1);
    assert.ok(meanVx > 1.0, `Expected positive rightward velocity, got meanVx=${meanVx}`);
    assert.ok(resA.envelope.maxSpeed > 1.0);
    assert.ok(resA.envelope.activeFrames >= resA.frameCount - 4);
    assert.ok(resA.envelope.peakFrame >= 1 && resA.envelope.peakFrame < resA.frameCount);
    assert.ok(first.eccentricity > 0.75, `Expected vertical bar eccentricity > 0.75, got ${first.eccentricity}`);
  });

  it('produces validated fremion.motion/v2 sidecars with <= 512 keyframes and JSON round-trip parity', async () => {
    const sidecar = await extractVideoToMotionSidecar(rightMoveMp4, {
      ffmpegPath,
      ffprobePath,
      rigId: 'hero_vid',
      maxWidth: 160,
      maxHeight: 90,
      targetFps: 30,
      maxFrames: 60,
    });
    const validated = validateMotionSidecar(sidecar);
    assert.equal(validated.schema, 'fremion.motion/v2');
    assert.equal(validated.enabled, true);
    assert.equal(validated.poses.length, 0);
    assert.equal(validated.characters[0].rigId, 'hero_vid');
    assert.equal(validated.characters[0].facing, 1);
    assert.equal(validated.characters[0].retargetSource.kind, 'video-pose');
    assert.equal(validated.characters[0].retargetSource.sourceRef, 'moving-right.mp4');
    const kfs = validated.characters[0].layers[0].keyframes;
    assert.ok(kfs.length >= 2 && kfs.length <= 512);

    const sidecarPath = path.join(tmpDir, 'moving-right.motion.json');
    await fs.writeFile(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf8');
    const parsed = JSON.parse(await fs.readFile(sidecarPath, 'utf8'));
    assert.deepEqual(validateMotionSidecar(parsed), validated);

    // Verify emitted sidecar drives a real StickCharacterRig across multiple frames
    const stage = new Stage({ width: 1920, height: 1080, fps: 60 });
    const rig = new StickCharacterRig({ id: 'hero_vid', x: 960, y: 700 });
    stage.add(rig);
    applyMotionSidecar(stage, validated, 0);
    const hipF0 = rig.pose.hipL;
    applyMotionSidecar(stage, validated, 15);
    const hipF15 = rig.pose.hipL;
    assert.notEqual(hipF0, hipF15, 'Retargeted motion sidecar must drive changing bone angles across frames');

    // Leftward motion & dark-on-white auto border-median extraction
    const leftSidecar = await extractVideoToMotionSidecar(leftMoveMp4, {
      ffmpegPath, ffprobePath, maxFrames: 60,
    });
    assert.equal(validateMotionSidecar(leftSidecar).characters[0].facing, -1);

    const dowFeat = await extractVideoMotionFeatures(darkOnWhiteMp4, {
      ffmpegPath, ffprobePath, maxFrames: 60,
    });
    assert.ok(dowFeat.frames[0].centroidX < 40 && dowFeat.frames.at(-1).centroidX > 95);
    assert.ok(dowFeat.frames[0].eccentricity > 0.75);
  });

  it('enforces maxFrames cap, AbortSignal cancellation, and loud errors on invalid media', async () => {
    const capped = await extractVideoMotionFeatures(longMp4, {
      ffmpegPath,
      ffprobePath,
      maxFrames: 10,
      targetFps: 30,
    });
    assert.equal(capped.frameCount, 10);

    // Pre-aborted AbortSignal
    const preAc = new AbortController();
    preAc.abort(new Error('cancelled before start'));
    await assert.rejects(
      () => extractVideoMotionFeatures(longMp4, { ffmpegPath, ffprobePath, signal: preAc.signal }),
      /cancelled before start/,
    );

    // Abortable ffprobe timeout check
    await assert.rejects(
      () => extractVideoMotionFeatures(longMp4, { ffmpegPath, ffprobePath, probeTimeoutMs: 1 }),
      /timed out/i,
    );

    // Abort-during-probe check (abort immediately after dispatch while ffprobe runs)
    const probeAc = new AbortController();
    const probeTimer = setTimeout(() => probeAc.abort(new Error('cancelled during probe')), 2);
    try {
      await assert.rejects(
        () => extractVideoMotionFeatures(longMp4, { ffmpegPath, ffprobePath, signal: probeAc.signal }),
        /cancelled during probe|AbortError/,
      );
    } finally {
      clearTimeout(probeTimer);
    }

    // Live mid-stream AbortSignal cancellation after FFmpeg starts decoding (6s testsrc2 ~= 1.1s full decode)
    const liveAc = new AbortController();
    const tAbortStart = performance.now();
    const timer = setTimeout(() => liveAc.abort(new Error('cancelled mid-stream')), 250);
    try {
      await assert.rejects(
        () => extractVideoMotionFeatures(longMp4, {
          ffmpegPath,
          ffprobePath,
          maxWidth: 320,
          maxHeight: 180,
          targetFps: 60,
          maxFrames: 360,
          signal: liveAc.signal,
        }),
        /cancelled mid-stream|AbortError/,
      );
      const elapsedMs = performance.now() - tAbortStart;
      assert.ok(elapsedMs < 950, `Expected mid-stream abort to terminate early (< 950ms), took ${Math.round(elapsedMs)}ms`);
    } finally {
      clearTimeout(timer);
    }

    // Invalid files
    await assert.rejects(() => extractVideoMotionFeatures(zeroByteMp4, { ffmpegPath, ffprobePath }));
    await assert.rejects(() => extractVideoMotionFeatures(corruptMp4, { ffmpegPath, ffprobePath }));
    await assert.rejects(() => extractVideoMotionFeatures(audioOnlyMp4, { ffmpegPath, ffprobePath }), /no valid video stream/i);
    await assert.rejects(() => extractVideoMotionFeatures(tmpDir, { ffmpegPath, ffprobePath }));
    await assert.rejects(
      () => extractVideoMotionFeatures(rightMoveMp4, { ffmpegPath, ffprobePath, startSec: 10 }),
      RangeError,
    );

    // Symlink rejection (best-effort if OS allows unprivileged symlinks)
    const symPath = path.join(tmpDir, 'sym-input.mp4');
    let symlinkCreated = false;
    try {
      await fs.symlink(rightMoveMp4, symPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await assert.rejects(
        () => extractVideoMotionFeatures(symPath, { ffmpegPath, ffprobePath }),
        /symlink/i,
      );
    }
  });
});
