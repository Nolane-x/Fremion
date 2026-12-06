import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  discoverFfmpegBinary,
  discoverFfprobeBinary,
  probeMedia,
  validateMuxVideoParams,
  validateImageFormat,
} from '../src/render/ffmpeg-muxer.js';
import { SampleBank } from '../src/audio/sample-bank.js';

const SFX_DIR = path.resolve(import.meta.dirname, '../assets/sfx');

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const prev = {};
  for (const k of keys) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (overrides[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = overrides[k];
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
}

test('discoverFfmpegBinary & discoverFfprobeBinary resolve real WinGet FFmpeg without PATH shims', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('WinGet discovery test is Windows-specific');
    return;
  }

  await withEnv(
    {
      FFMPEG_PATH: undefined,
      FFPROBE_PATH: undefined,
      PATH: '',
      Path: '',
    },
    async () => {
      const ffmpegPath = await discoverFfmpegBinary();
      const ffprobePath = await discoverFfprobeBinary();

      assert.ok(ffmpegPath.toLowerCase().endsWith('ffmpeg.exe'), `Unexpected ffmpeg path: ${ffmpegPath}`);
      assert.ok(ffprobePath.toLowerCase().endsWith('ffprobe.exe'), `Unexpected ffprobe path: ${ffprobePath}`);
      const st1 = await fs.stat(ffmpegPath);
      const st2 = await fs.stat(ffprobePath);
      assert.ok(st1.isFile());
      assert.ok(st2.isFile());

      const probe = await probeMedia(path.join(SFX_DIR, 'whoosh_air.mp3'));
      assert.equal(probe.hasAudio, true);
      assert.ok(probe.duration > 0.35);
    },
  );
});

test('discoverMediaBinary scans mocked WinGet Packages (descending lex sort, Gyan.FFmpeg priority) + standard paths & fails loudly if missing', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('WinGet mocked tree test is Windows-specific');
    return;
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fm-winget-mock-'));
  try {
    const localAppData = path.join(tmpRoot, 'LocalAppData');
    const pkgBase = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');

    const otherBin = path.join(pkgBase, 'Zzz.Other.ffmpeg_1', 'ffmpeg-9.9.9', 'bin', 'ffmpeg.exe');
    const olderGyan = path.join(
      pkgBase,
      'Gyan.FFmpeg.Shared_Microsoft.Winget.Source_test',
      'ffmpeg-7.0.1-full_build-shared',
      'bin',
      'ffmpeg.exe',
    );
    const newerGyan = path.join(
      pkgBase,
      'Gyan.FFmpeg.Shared_Microsoft.Winget.Source_test',
      'ffmpeg-8.1.2-full_build-shared',
      'bin',
      'ffmpeg.exe',
    );
    const newerProbe = path.join(
      pkgBase,
      'Gyan.FFmpeg.Shared_Microsoft.Winget.Source_test',
      'ffmpeg-8.1.2-full_build-shared',
      'bin',
      'ffprobe.exe',
    );

    for (const p of [otherBin, olderGyan, newerGyan, newerProbe]) {
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, 'stub');
    }

    await withEnv(
      {
        FFMPEG_PATH: undefined,
        FFPROBE_PATH: undefined,
        PATH: '',
        Path: '',
        LOCALAPPDATA: localAppData,
        ProgramFiles: path.join(tmpRoot, 'MissingProgramFiles'),
        ProgramData: path.join(tmpRoot, 'MissingProgramData'),
        USERPROFILE: path.join(tmpRoot, 'MissingUserProfile'),
      },
      async () => {
        const resolvedFfmpeg = await discoverFfmpegBinary();
        const resolvedFfprobe = await discoverFfprobeBinary();
        assert.equal(resolvedFfmpeg, newerGyan);
        assert.equal(resolvedFfprobe, newerProbe);
      },
    );

    // ProgramFiles\Gyan\FFmpeg\bin fallback
    const pfRoot = path.join(tmpRoot, 'PF');
    const pfFfmpeg = path.join(pfRoot, 'Gyan', 'FFmpeg', 'bin', 'ffmpeg.exe');
    await fs.mkdir(path.dirname(pfFfmpeg), { recursive: true });
    await fs.writeFile(pfFfmpeg, 'stub');

    await withEnv(
      {
        FFMPEG_PATH: undefined,
        PATH: '',
        Path: '',
        LOCALAPPDATA: path.join(tmpRoot, 'EmptyLocalAppData'),
        ProgramFiles: pfRoot,
        ProgramData: path.join(tmpRoot, 'MissingProgramData'),
        USERPROFILE: path.join(tmpRoot, 'MissingUserProfile'),
      },
      async () => {
        const resolved = await discoverFfmpegBinary();
        assert.equal(resolved, pfFfmpeg);
      },
    );

    // Chocolatey lib path fallback
    const pdRoot = path.join(tmpRoot, 'PD');
    const chocoFfmpeg = path.join(pdRoot, 'chocolatey', 'lib', 'ffmpeg', 'tools', 'ffmpeg', 'bin', 'ffmpeg.exe');
    await fs.mkdir(path.dirname(chocoFfmpeg), { recursive: true });
    await fs.writeFile(chocoFfmpeg, 'stub');

    await withEnv(
      {
        FFMPEG_PATH: undefined,
        PATH: '',
        Path: '',
        LOCALAPPDATA: path.join(tmpRoot, 'EmptyLocalAppData'),
        ProgramFiles: path.join(tmpRoot, 'MissingProgramFiles'),
        ProgramData: pdRoot,
        USERPROFILE: path.join(tmpRoot, 'MissingUserProfile'),
      },
      async () => {
        const resolved = await discoverFfmpegBinary();
        assert.equal(resolved, chocoFfmpeg);
      },
    );

    // Missing everywhere fails loudly
    await withEnv(
      {
        FFMPEG_PATH: undefined,
        FFPROBE_PATH: undefined,
        PATH: '',
        Path: '',
        LOCALAPPDATA: path.join(tmpRoot, 'EmptyLocalAppData'),
        ProgramFiles: path.join(tmpRoot, 'MissingProgramFiles'),
        ProgramData: path.join(tmpRoot, 'MissingProgramData'),
        USERPROFILE: path.join(tmpRoot, 'MissingUserProfile'),
      },
      async () => {
        // Only check if C:\ffmpeg\bin does not exist on host
        const cDriveFfmpegExists = await fs.stat('C:\\ffmpeg\\bin\\ffmpeg.exe').then(() => true, () => false);
        if (!cDriveFfmpegExists) {
          await assert.rejects(() => discoverFfmpegBinary(), /ffmpeg binary not found/);
          await assert.rejects(() => discoverFfprobeBinary(), /ffprobe binary not found/);
        }
      },
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('SampleBank recovers from bare ffmpeg ENOENT via lazy WinGet discovery without PATH shims and preserves loud failure on explicit bad ffmpegPath', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('WinGet ENOENT recovery test is Windows-specific');
    return;
  }

  // Verify sample-bank.js remains 100% free of top-level static node:* imports
  const bankSrc = await fs.readFile(path.resolve(import.meta.dirname, '../src/audio/sample-bank.js'), 'utf8');
  assert.equal(/^\s*(?:import|export)\s+[^'"]*['"]node:/m.test(bankSrc), false);

  await withEnv(
    {
      FFMPEG_PATH: undefined,
      PATH: '',
      Path: '',
    },
    async () => {
      const bank = new SampleBank({ sampleRate: 48000, baseDir: SFX_DIR });
      const mp3 = await bank.loadSample('whoosh_air.mp3');
      assert.equal(mp3.sampleRate, 48000);
      assert.equal(mp3.channels, 2);
      assert.ok(mp3.left instanceof Float32Array);
      assert.ok(mp3.durationSec > 0.35);

      const badBank = new SampleBank({
        sampleRate: 48000,
        baseDir: SFX_DIR,
        ffmpegPath: path.join(os.tmpdir(), 'definitely-missing-ffmpeg-binary-xyz.exe'),
      });
      await assert.rejects(() => badBank.loadSample('whoosh_air.mp3'), /Failed to spawn ffmpeg/);
    },
  );
});

test('validateMuxVideoParams & validateImageFormat enforce loud validation errors', () => {
  assert.throws(() => validateMuxVideoParams({ width: 1921, height: 1080, fps: 60 }), RangeError);
  assert.throws(() => validateMuxVideoParams({ width: 1920, height: 1079, fps: 60 }), RangeError);
  assert.throws(() => validateMuxVideoParams({ width: 1920, height: 1080, fps: 0 }), RangeError);
  assert.doesNotThrow(() => validateMuxVideoParams({ width: 1920, height: 1080, fps: 60 }));

  assert.equal(validateImageFormat('png'), 'png');
  assert.equal(validateImageFormat('jpeg'), 'mjpeg');
  assert.throws(() => validateImageFormat('webp'), RangeError);
});
