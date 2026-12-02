import assert from 'node:assert/strict';
import crypto from 'node:crypto';

function ensureObject(value, fnName, argLabel) {
  if (typeof value === 'string') {
    throw new TypeError(`${fnName}: expected probed/parsed ${argLabel} object, got string path "${value}". Did you forget to await probe/parse first?`);
  }
  if (!value || typeof value !== 'object') {
    throw new TypeError(`${fnName}: expected ${argLabel} object, got ${value === null ? 'null' : typeof value}`);
  }
}

export function assertValidMp4(probe, expected = {}) {
  ensureObject(probe, 'assertValidMp4', 'probe');

  const {
    width = 1920,
    height = 1080,
    fps = 60,
    fpsTolerance = 0.05,
    hasVideo = true,
    hasAudio = true,
    videoCodec = 'h264',
    audioCodec = 'aac',
    sampleRate = 48000,
    channels = 2,
    maxAvSyncDeltaSec = 0.1,
    minDurationSec,
    maxDurationSec,
    expectedDurationSec,
    durationToleranceSec = 0.25,
  } = expected;

  assert.equal(probe.hasVideo, hasVideo, `Expected hasVideo=${hasVideo}, got ${probe.hasVideo}`);
  if (hasVideo) {
    if (width !== null) {
      assert.equal(probe.width, width, `Expected width=${width}, got ${probe.width}`);
    }
    if (height !== null) {
      assert.equal(probe.height, height, `Expected height=${height}, got ${probe.height}`);
    }
    if (videoCodec !== null) {
      assert.equal(probe.videoCodec, videoCodec, `Expected videoCodec=${videoCodec}, got ${probe.videoCodec}`);
    }
    if (fps !== null) {
      assert.ok(Number.isFinite(probe.fps), `Expected finite fps, got ${probe.fps}`);
      assert.ok(
        Math.abs(probe.fps - fps) <= fpsTolerance,
        `Expected fps=${fps}±${fpsTolerance}, got ${probe.fps}`,
      );
    }
  }

  assert.equal(probe.hasAudio, hasAudio, `Expected hasAudio=${hasAudio}, got ${probe.hasAudio}`);
  if (hasAudio) {
    if (audioCodec !== null) {
      assert.equal(probe.audioCodec, audioCodec, `Expected audioCodec=${audioCodec}, got ${probe.audioCodec}`);
    }
    if (sampleRate !== null) {
      assert.equal(probe.sampleRate, sampleRate, `Expected sampleRate=${sampleRate}, got ${probe.sampleRate}`);
    }
    if (channels !== null) {
      assert.equal(probe.channels, channels, `Expected channels=${channels}, got ${probe.channels}`);
    }
  }

  if (hasVideo && hasAudio && maxAvSyncDeltaSec !== null && probe.avSyncDelta != null) {
    assert.ok(
      probe.avSyncDelta <= maxAvSyncDeltaSec,
      `A/V sync delta ${probe.avSyncDelta}s exceeds max ${maxAvSyncDeltaSec}s (video=${probe.videoDuration}s, audio=${probe.audioDuration}s)`,
    );
  }

  if (minDurationSec !== undefined) {
    assert.ok(
      probe.duration >= minDurationSec,
      `Expected duration >= ${minDurationSec}s, got ${probe.duration}s`,
    );
  }
  if (maxDurationSec !== undefined) {
    assert.ok(
      probe.duration <= maxDurationSec,
      `Expected duration <= ${maxDurationSec}s, got ${probe.duration}s`,
    );
  }
  if (expectedDurationSec !== undefined) {
    assert.ok(
      Math.abs(probe.duration - expectedDurationSec) <= durationToleranceSec,
      `Expected duration=${expectedDurationSec}±${durationToleranceSec}s, got ${probe.duration}s`,
    );
  }
}

export function assertValidWav(wav, expected = {}) {
  ensureObject(wav, 'assertValidWav', 'wav');

  const {
    sampleRate = 48000,
    channels = 2,
    bitsPerSample = 16,
    minDurationSec = 0.01,
    maxDurationSec,
    nonSilent = true,
    minPeak = 1e-4,
    minRms = 1e-5,
    maxClippingCount = 0,
    maxPeak = 1.0,
  } = expected;

  if (sampleRate !== null) {
    assert.equal(wav.sampleRate, sampleRate, `Expected sampleRate=${sampleRate}, got ${wav.sampleRate}`);
  }
  if (channels !== null) {
    assert.equal(wav.channels, channels, `Expected channels=${channels}, got ${wav.channels}`);
  }
  if (bitsPerSample !== null) {
    assert.equal(wav.bitsPerSample, bitsPerSample, `Expected bitsPerSample=${bitsPerSample}, got ${wav.bitsPerSample}`);
  }

  assert.ok(Number.isFinite(wav.durationSec), `Expected finite durationSec, got ${wav.durationSec}`);
  if (minDurationSec !== undefined) {
    assert.ok(
      wav.durationSec >= minDurationSec,
      `Expected WAV duration >= ${minDurationSec}s, got ${wav.durationSec}s`,
    );
  }
  if (maxDurationSec !== undefined) {
    assert.ok(
      wav.durationSec <= maxDurationSec,
      `Expected WAV duration <= ${maxDurationSec}s, got ${wav.durationSec}s`,
    );
  }

  if (nonSilent) {
    assert.ok(
      wav.peak > minPeak && wav.rms > minRms,
      `Expected non-silent WAV (peak > ${minPeak}, rms > ${minRms}), got peak=${wav.peak}, rms=${wav.rms}`,
    );
  }
  if (maxClippingCount !== null && maxClippingCount !== undefined) {
    assert.ok(
      (wav.clippingCount ?? 0) <= maxClippingCount,
      `Expected clippingCount <= ${maxClippingCount}, got ${wav.clippingCount}`,
    );
  }
  if (maxPeak !== null && maxPeak !== undefined) {
    assert.ok(
      wav.peak <= maxPeak,
      `Expected peak <= ${maxPeak}, got ${wav.peak}`,
    );
  }
}

export function assertWcagContrast(ratioOrResult, minRatio = 4.5, label = '') {
  if (typeof ratioOrResult === 'string') {
    throw new TypeError(`assertWcagContrast: expected contrast number or result object, got string "${ratioOrResult}"`);
  }

  let ratio;
  if (typeof ratioOrResult === 'number') {
    ratio = ratioOrResult;
  } else if (ratioOrResult && typeof ratioOrResult === 'object') {
    if (typeof ratioOrResult.ratio === 'number') {
      ratio = ratioOrResult.ratio;
    } else if (ratioOrResult.fg && ratioOrResult.bg) {
      throw new TypeError('assertWcagContrast: pass a numeric contrast ratio or { ratio } from computeContrastRatio/measureContrast');
    }
  }

  assert.ok(
    Number.isFinite(ratio),
    `Expected finite WCAG contrast ratio${label ? ` (${label})` : ''}, got ${ratio}`,
  );
  assert.ok(
    ratio >= minRatio,
    `WCAG contrast ratio ${ratio.toFixed(2)} is below minimum ${minRatio}${label ? ` (${label})` : ''}`,
  );
}

export function assertNoEdgeBleed(pngAnalysisOrBleed, marginPx = 4, opts = {}) {
  ensureObject(pngAnalysisOrBleed, 'assertNoEdgeBleed', 'PNG analysis or edge-bleed result');

  const bleed =
    typeof pngAnalysisOrBleed.checkEdgeBleed === 'function'
      ? pngAnalysisOrBleed.checkEdgeBleed(marginPx, opts)
      : pngAnalysisOrBleed;

  assert.equal(
    bleed.passed,
    true,
    `Edge bleed detected in outer ${bleed.marginPx ?? marginPx}px: bleedCount=${bleed.bleedCount}, maxDelta=${bleed.maxDelta}, edges=${JSON.stringify(bleed.edges)}, firstViolation=${JSON.stringify(bleed.firstViolation)}`,
  );
  assert.equal(
    bleed.bleedCount,
    0,
    `Expected 0 edge-bleed pixels, got ${bleed.bleedCount}`,
  );
}

export function assertZeroConsoleErrors(browserResult, opts = {}) {
  if (typeof browserResult === 'string') {
    throw new TypeError(`assertZeroConsoleErrors: expected browser result object or error array, got string "${browserResult}"`);
  }

  if (Array.isArray(browserResult)) {
    assert.equal(
      browserResult.length,
      0,
      `Expected 0 browser errors, found ${browserResult.length}: ${JSON.stringify(browserResult)}`,
    );
    return;
  }

  ensureObject(browserResult, 'assertZeroConsoleErrors', 'browserResult');

  const consoleErrors = browserResult.consoleErrors ?? [];
  const pageErrors = browserResult.pageErrors ?? [];
  const requestFailures = browserResult.requestFailures ?? [];

  const problems = [];
  if (consoleErrors.length > 0) {
    problems.push(`consoleErrors(${consoleErrors.length}): ${JSON.stringify(consoleErrors)}`);
  }
  if (pageErrors.length > 0) {
    problems.push(`pageErrors(${pageErrors.length}): ${JSON.stringify(pageErrors)}`);
  }
  if (!opts.allowRequestFailures && requestFailures.length > 0) {
    problems.push(`requestFailures(${requestFailures.length}): ${JSON.stringify(requestFailures)}`);
  }

  assert.equal(
    problems.length,
    0,
    `Browser reported runtime/network errors:\n${problems.join('\n')}`,
  );
}

function toByteBuffer(value, label, argLabel) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  assert.fail(`${label}: ${argLabel} argument must be a Buffer or Uint8Array`);
}

export function assertBufferEqualDeterministic(bufA, bufB, label = 'buffer') {
  const a = toByteBuffer(bufA, label, 'first');
  const b = toByteBuffer(bufB, label, 'second');

  if (Buffer.compare(a, b) === 0) {
    return;
  }

  const minLen = Math.min(a.length, b.length);
  let firstDiff = -1;
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1 && a.length !== b.length) {
    firstDiff = minLen;
  }

  const hashA = crypto.createHash('sha256').update(a).digest('hex').slice(0, 16);
  const hashB = crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

  assert.fail(
    `${label} deterministic mismatch: lenA=${a.length} (sha256:${hashA}) vs lenB=${b.length} (sha256:${hashB}), first differing byte offset=${firstDiff}`,
  );
}
