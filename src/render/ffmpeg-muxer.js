import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function assertExecutableFile(filePath, label) {
  await fs.access(filePath);
  const st = await fs.stat(filePath);
  if (!st.isFile()) {
    throw new Error(`${label} "${filePath}" exists but is not a file`);
  }
  return filePath;
}

async function discoverMediaBinary(name, envKey, explicitPath = null) {
  if (explicitPath) {
    return assertExecutableFile(String(explicitPath).trim(), `options.${name}Path`);
  }

  const envVal = process.env[envKey]?.trim();
  if (envVal) {
    return assertExecutableFile(envVal, envKey);
  }

  const fileNames = process.platform === 'win32' ? [`${name}.exe`, name] : [name];
  const rawPath = process.env.PATH || process.env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const rawDir of rawPath.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const fileName of fileNames) {
      const candidate = path.join(dir, fileName);
      try {
        await assertExecutableFile(candidate, 'PATH');
        return candidate;
      } catch {
        // continue searching PATH
      }
    }
  }

  const userProfile = process.env.USERPROFILE || '';
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programData = process.env.ProgramData || 'C:\\ProgramData';

  const standardCandidates = process.platform === 'win32'
    ? [
      `C:\\ffmpeg\\bin\\${name}.exe`,
      path.join(programFiles, 'ffmpeg', 'bin', `${name}.exe`),
      path.join(programData, 'chocolatey', 'bin', `${name}.exe`),
      userProfile ? path.join(userProfile, 'scoop', 'shims', `${name}.exe`) : '',
      localAppData ? path.join(localAppData, 'Microsoft', 'WinGet', 'Links', `${name}.exe`) : '',
    ]
    : [
      `/usr/local/bin/${name}`,
      `/usr/bin/${name}`,
      `/opt/homebrew/bin/${name}`,
    ];

  for (const candidate of standardCandidates.filter(Boolean)) {
    try {
      await assertExecutableFile(candidate, 'standard install path');
      return candidate;
    } catch {
      // continue searching standard locations
    }
  }

  throw new Error(
    `${name} binary not found via options.${name}Path, ${envKey}, PATH, or standard install paths`,
  );
}

export function discoverFfmpegBinary(explicitPath = null) {
  return discoverMediaBinary('ffmpeg', 'FFMPEG_PATH', explicitPath);
}

export function discoverFfprobeBinary(explicitPath = null) {
  return discoverMediaBinary('ffprobe', 'FFPROBE_PATH', explicitPath);
}

export function validateMuxVideoParams({ width, height, fps }) {
  if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0) {
    throw new RangeError(`Invalid video width: expected positive integer, got ${width}`);
  }
  if (width % 2 !== 0) {
    throw new RangeError(`Invalid video width=${width}: must be an even integer for yuv420p encoding (odd dimensions unsupported)`);
  }
  if (typeof height !== 'number' || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`Invalid video height: expected positive integer, got ${height}`);
  }
  if (height % 2 !== 0) {
    throw new RangeError(`Invalid video height=${height}: must be an even integer for yuv420p encoding (odd dimensions unsupported)`);
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`Invalid fps=${fps}: must be a positive finite number`);
  }
}

function parseFiniteNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' && !val.trim()) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function parseRational(str) {
  if (typeof str !== 'string' || !str.trim()) return null;
  const s = str.trim();
  if (s.includes('/')) {
    const [numStr, denStr] = s.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    const val = num / den;
    return Number.isFinite(val) ? val : null;
  }
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

async function renameWithRetry(srcPath, dstPath, maxAttempts = 5) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(srcPath, dstPath);
      return;
    } catch (err) {
      const retryable = err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

function killFfmpegProcess(child) {
  const pid = child?.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
      return;
    } catch {
      // fall through
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
}

/**
 * Probe an MP4/media file via ffprobe JSON output.
 */
export async function probeMedia(mp4Path, opts = {}) {
  if (!mp4Path || typeof mp4Path !== 'string') {
    throw new TypeError('probeMedia requires a non-empty string mp4Path');
  }
  const ffprobePath = await discoverFfprobeBinary(opts.ffprobePath ?? null);

  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4Path],
    {
      shell: false,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: opts.timeoutMs ?? 15_000,
    },
  );

  const json = JSON.parse(stdout);
  const streams = Array.isArray(json.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video') || null;
  const a = streams.find((s) => s.codec_type === 'audio') || null;

  const avgFps = v ? parseRational(v.avg_frame_rate) : null;
  const rFps = v ? parseRational(v.r_frame_rate) : null;
  const fps = avgFps && avgFps > 0 ? avgFps : rFps;

  const width = parseFiniteNumber(v?.width);
  const height = parseFiniteNumber(v?.height);
  const formatDur = parseFiniteNumber(json.format?.duration);
  const vDur = v ? (parseFiniteNumber(v.duration) ?? formatDur) : null;
  const aDur = a ? (parseFiniteNumber(a.duration) ?? formatDur) : null;
  const hasVideo = Boolean(v);
  const hasAudio = Boolean(a);

  return {
    width,
    height,
    resolution: width != null && height != null ? `${width}x${height}` : null,
    fps,
    videoCodec: v?.codec_name ?? null,
    audioCodec: a?.codec_name ?? null,
    pixFmt: v?.pix_fmt ?? null,
    sampleRate: parseFiniteNumber(a?.sample_rate),
    channels: parseFiniteNumber(a?.channels),
    duration: formatDur ?? vDur ?? aDur ?? 0,
    videoDuration: vDur,
    audioDuration: aDur,
    avSyncDelta:
      hasVideo && hasAudio && Number.isFinite(vDur) && Number.isFinite(aDur)
        ? Math.abs(vDur - aDur)
        : null,
    hasVideo,
    hasAudio,
    nbFrames: parseFiniteNumber(v?.nb_frames),
    raw: json,
  };
}

/**
 * Verify a muxed MP4 against Fremion 1080p60 / H.264 / AAC 48kHz stereo invariants.
 */
export async function verifyMuxedMp4(mp4Path, expected = {}) {
  const opts = expected && typeof expected === 'object' ? expected : {};
  const probe = await probeMedia(mp4Path, {
    ffprobePath: opts.ffprobePath,
    timeoutMs: opts.timeoutMs,
  });

  const failures = [];
  if (!probe.hasVideo) {
    failures.push('missing video stream');
  } else {
    if (probe.videoCodec !== 'h264') {
      failures.push(`expected videoCodec=h264, got ${probe.videoCodec}`);
    }
    if (probe.pixFmt !== 'yuv420p') {
      failures.push(`expected pixFmt=yuv420p, got ${probe.pixFmt}`);
    }
    if (opts.width != null && probe.width !== opts.width) {
      failures.push(`expected width=${opts.width}, got ${probe.width}`);
    }
    if (opts.height != null && probe.height !== opts.height) {
      failures.push(`expected height=${opts.height}, got ${probe.height}`);
    }
    if (opts.fps != null) {
      const tol = opts.fpsTolerance ?? 0.05;
      if (!Number.isFinite(probe.fps) || Math.abs(probe.fps - opts.fps) > tol) {
        failures.push(`expected fps=${opts.fps}±${tol}, got ${probe.fps}`);
      }
    }
  }

  if (!probe.hasAudio) {
    failures.push('missing audio stream');
  } else {
    if (probe.audioCodec !== 'aac') {
      failures.push(`expected audioCodec=aac, got ${probe.audioCodec}`);
    }
    if (probe.sampleRate !== 48000) {
      failures.push(`expected sampleRate=48000, got ${probe.sampleRate}`);
    }
    if (probe.channels !== 2) {
      failures.push(`expected channels=2, got ${probe.channels}`);
    }
  }

  const maxAvSyncDeltaSec = opts.maxAvSyncDeltaSec ?? 0.1;
  if (probe.hasVideo && probe.hasAudio) {
    if (probe.avSyncDelta == null || probe.avSyncDelta > maxAvSyncDeltaSec) {
      failures.push(
        `A/V sync delta ${probe.avSyncDelta}s exceeds max ${maxAvSyncDeltaSec}s (video=${probe.videoDuration}s, audio=${probe.audioDuration}s)`,
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(`MP4 verification failed for "${mp4Path}": ${failures.join('; ')}`);
  }

  return probe;
}

/**
 * Start a streaming FFmpeg PNG+WAV muxer writing to an isolated staging file
 * and atomically replacing `outPath` only after FFmpeg exits 0 and ffprobe passes.
 */
export async function startFfmpegMux({
  outPath,
  fps,
  mixWavPath,
  width,
  height,
  crf = 18,
  preset = 'fast',
  ffmpegPath: explicitFfmpegPath = null,
  ffprobePath: explicitFfprobePath = null,
  maxAvSyncDeltaSec = 0.1,
} = {}) {
  if (!outPath || typeof outPath !== 'string' || !outPath.trim()) {
    throw new TypeError('startFfmpegMux requires a non-empty string outPath');
  }
  if (!mixWavPath || typeof mixWavPath !== 'string' || !mixWavPath.trim()) {
    throw new TypeError('startFfmpegMux requires a non-empty string mixWavPath');
  }

  validateMuxVideoParams({ width, height, fps });

  if (typeof crf !== 'number' || !Number.isFinite(crf) || crf < 0 || crf > 51) {
    throw new RangeError(`Invalid crf=${crf}: expected finite number in [0, 51]`);
  }
  if (!preset || typeof preset !== 'string') {
    throw new TypeError(`Invalid preset=${preset}: expected non-empty string`);
  }

  const resolvedOutPath = path.resolve(outPath);
  const resolvedWavPath = path.resolve(mixWavPath);
  await assertExecutableFile(resolvedWavPath, 'mixWavPath');

  const [ffmpegPath, ffprobePath] = await Promise.all([
    discoverFfmpegBinary(explicitFfmpegPath),
    discoverFfprobeBinary(explicitFfprobePath),
  ]);

  const outDir = path.dirname(resolvedOutPath);
  await fs.mkdir(outDir, { recursive: true });
  const stagingPath = path.join(
    outDir,
    `.${path.basename(resolvedOutPath)}.${process.pid}.${Date.now()}.tmp.mp4`,
  );

  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-i',
    resolvedWavPath,
    '-c:v',
    'libx264',
    '-preset',
    String(preset),
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-shortest',
    '-movflags',
    '+faststart',
    stagingPath,
  ];

  const child = spawn(ffmpegPath, args, {
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
    shell: false,
  });

  let stderr = '';
  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  let spawnError = null;
  let stdinError = null;
  let aborted = false;
  let finished = false;
  let abortPromise = null;
  let finishPromise = null;

  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  child.stdin?.on('error', (err) => {
    if (!stdinError) stdinError = err;
  });

  const closePromise = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      exited = true;
      resolve({ code: null, signal: null, error: err });
    });
    child.once('close', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      resolve({ code, signal, error: null });
    });
  });

  const cleanupStaging = async () => {
    await fs.rm(stagingPath, { force: true }).catch(() => {});
  };

  const abort = async () => {
    if (abortPromise) return abortPromise;
    aborted = true;
    abortPromise = (async () => {
      try {
        try {
          child.stdin?.destroy();
        } catch {
          // ignore
        }
        if (!exited) {
          killFfmpegProcess(child);
          await Promise.race([
            closePromise,
            new Promise((resolve) => setTimeout(resolve, 3000)),
          ]);
        }
      } finally {
        try { child.stderr?.destroy(); } catch {}
        await cleanupStaging();
      }
    })();
    return abortPromise;
  };

  const writeFrame = async (pngBuf) => {
    if (aborted) {
      throw new Error('Cannot write frame: FFmpeg muxer was aborted');
    }
    if (finished) {
      throw new Error('Cannot write frame: FFmpeg muxer already finished');
    }
    if (!Buffer.isBuffer(pngBuf) && !(pngBuf instanceof Uint8Array)) {
      throw new TypeError('writeFrame expects a Buffer or Uint8Array PNG payload');
    }
    if (pngBuf.byteLength === 0) {
      throw new RangeError('writeFrame cannot accept an empty PNG buffer');
    }
    if (spawnError) {
      throw new Error(`FFmpeg failed to spawn: ${spawnError.message}`, { cause: spawnError });
    }
    if (exited) {
      throw new Error(
        `FFmpeg exited prematurely (code=${exitCode}, signal=${exitSignal})${stderr ? `: ${stderr.trim()}` : ''}`,
      );
    }
    if (stdinError) {
      throw new Error(`FFmpeg stdin error: ${stdinError.message}`, { cause: stdinError });
    }

    const buf = Buffer.isBuffer(pngBuf)
      ? pngBuf
      : Buffer.from(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength);

    let canContinue;
    try {
      canContinue = child.stdin.write(buf);
    } catch (err) {
      await abort().catch(() => {});
      throw new Error(`Failed writing PNG frame to FFmpeg stdin: ${err.message}`, { cause: err });
    }

    if (canContinue) {
      return;
    }

    await new Promise((resolve, reject) => {
      const cleanup = () => {
        child.stdin?.off('drain', onDrain);
        child.stdin?.off('error', onStdinErr);
        child.off('close', onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onStdinErr = (err) => {
        cleanup();
        reject(new Error(`FFmpeg stdin error during backpressure: ${err.message}`, { cause: err }));
      };
      const onClose = (code, signal) => {
        cleanup();
        reject(
          new Error(
            `FFmpeg closed while waiting for stdin drain (code=${code}, signal=${signal})${stderr ? `: ${stderr.trim()}` : ''}`,
          ),
        );
      };

      child.stdin.once('drain', onDrain);
      child.stdin.once('error', onStdinErr);
      child.once('close', onClose);
    });
  };

  const finish = async () => {
    if (finishPromise) return finishPromise;
    finishPromise = (async () => {
      if (aborted) {
        await cleanupStaging();
        throw new Error('Cannot finish: FFmpeg muxer was aborted');
      }
      finished = true;

      try {
        await new Promise((resolve) => {
          if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
            resolve();
            return;
          }
          child.stdin.end(() => resolve());
        });

        const exitInfo = await closePromise;
        if (aborted) {
          throw new Error('FFmpeg muxer was aborted during finish');
        }
        if (exitInfo.error) {
          throw new Error(`FFmpeg process error: ${exitInfo.error.message}`, { cause: exitInfo.error });
        }
        if (exitInfo.code !== 0 || exitInfo.signal !== null) {
          throw new Error(
            `FFmpeg mux failed (code=${exitInfo.code}, signal=${exitInfo.signal})${stderr ? `: ${stderr.trim()}` : ''}`,
          );
        }
        if (stdinError && stdinError.code !== 'EPIPE') {
          throw new Error(`FFmpeg stdin error: ${stdinError.message}`, { cause: stdinError });
        }

        const probe = await verifyMuxedMp4(stagingPath, {
          width,
          height,
          fps,
          maxAvSyncDeltaSec,
          ffprobePath,
        });

        await renameWithRetry(stagingPath, resolvedOutPath);
        return {
          ...probe,
          outPath: resolvedOutPath,
        };
      } catch (err) {
        await cleanupStaging();
        throw err;
      } finally {
        try { child.stderr?.destroy(); } catch {}
      }
    })();
    return finishPromise;
  };

  return {
    outPath: resolvedOutPath,
    stagingPath,
    ffmpegPath,
    ffprobePath,
    writeFrame,
    finish,
    abort,
  };
}
