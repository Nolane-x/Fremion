import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const STANDARD_WINDOWS_BROWSERS = [
  { kind: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { kind: 'chrome', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  {
    kind: 'chrome',
    envKey: 'LOCALAPPDATA',
    rel: ['Google', 'Chrome', 'Application', 'chrome.exe'],
  },
  { kind: 'edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
  { kind: 'edge', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
  {
    kind: 'edge',
    envKey: 'LOCALAPPDATA',
    rel: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  },
];

const STANDARD_POSIX_BROWSERS = [
  { kind: 'chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
  { kind: 'edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
  { kind: 'chrome', path: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
  { kind: 'chrome', path: '/usr/bin/google-chrome' },
  { kind: 'chrome', path: '/usr/bin/google-chrome-stable' },
  { kind: 'chrome', path: '/usr/bin/chromium' },
  { kind: 'chrome', path: '/usr/bin/chromium-browser' },
  { kind: 'edge', path: '/usr/bin/microsoft-edge' },
  { kind: 'chrome', path: '/snap/bin/chromium' },
];

async function pathExists(accessFn, filePath) {
  if (!filePath) return false;
  try {
    await accessFn(filePath);
    return true;
  } catch {
    return false;
  }
}

function inferBrowserKind(exePath, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const base = pathMod.basename(String(exePath || '')).toLowerCase();
  return base.includes('edge') || base.includes('msedge') ? 'edge' : 'chrome';
}

function getEnvValue(env, key, platform) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(env, key) && env[key] !== undefined) {
    return env[key];
  }
  if (platform === 'win32') {
    const target = key.toLowerCase();
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === target && env[k] !== undefined) {
        return env[k];
      }
    }
  }
  return undefined;
}

async function getAdjacentWindowsVersion(exePath) {
  try {
    const dir = path.win32.dirname(exePath);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const versions = entries
      .filter((e) => e.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < 4; i++) {
          if (pb[i] !== pa[i]) return pb[i] - pa[i];
        }
        return 0;
      });
    return versions[0] ?? null;
  } catch {
    return null;
  }
}

export async function getWindowsFileVersion(exePath, { execFn = execFileAsync, env = process.env } = {}) {
  if (!exePath) return null;
  if (execFn === execFileAsync) {
    const fastVer = await getAdjacentWindowsVersion(exePath);
    if (fastVer) return fastVer;
  }
  try {
    const { stdout } = await execFn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-Item -LiteralPath $env:_FM_EXE).VersionInfo.ProductVersion',
      ],
      {
        env: { ...env, _FM_EXE: exePath },
        timeout: 15_000,
        windowsHide: true,
      },
    );
    const trimmed = String(stdout || '').trim();
    if (trimmed) return trimmed;
  } catch {
    // Ignore version probe failure
  }
  return null;
}

async function lookupOnPath(names, { platform, accessFn, env }) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const rawPath = getEnvValue(env, 'PATH', platform);
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return null;
  }

  const sep = platform === 'win32' ? ';' : ':';
  const pathDirs = rawPath
    .split(sep)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (pathDirs.length === 0) {
    return null;
  }

  let pathextList = [];
  if (platform === 'win32') {
    const rawPathext = getEnvValue(env, 'PATHEXT', platform);
    const extSource =
      typeof rawPathext === 'string' && rawPathext.trim() ? rawPathext : '.COM;.EXE;.BAT;.CMD';
    const exts = extSource
      .split(';')
      .map((ext) => ext.trim())
      .filter(Boolean)
      .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`));
    const ordered = [];
    for (const ext of exts) ordered.push(ext.toLowerCase());
    for (const ext of exts) ordered.push(ext);
    pathextList = [...new Set(ordered)];
  }

  for (const name of names) {
    const hasExt = pathMod.extname(name).length > 0;
    const fileNames =
      platform === 'win32' && !hasExt
        ? pathextList.map((ext) => `${name}${ext}`)
        : [name];

    for (const dir of pathDirs) {
      for (const fileName of fileNames) {
        const candidate = pathMod.join(dir, fileName);
        if (await pathExists(accessFn, candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

async function getCliFirstLineVersion(binPath, args, { execFn, env }) {
  try {
    const { stdout, stderr } = await execFn(binPath, args, {
      env,
      timeout: 15_000,
      windowsHide: true,
    });
    const combined = `${stdout || ''}\n${stderr || ''}`.trim();
    if (!combined) return null;
    return combined.split(/\r?\n/)[0].trim() || null;
  } catch {
    return null;
  }
}

async function probeMediaBinary({
  name,
  envKey,
  env,
  platform,
  accessFn,
  execFn,
  usingHostFs = false,
}) {
  const rawEnv = getEnvValue(env, envKey, platform);
  const envValue = typeof rawEnv === 'string' ? rawEnv.trim() : '';
  if (envValue) {
    if (!(await pathExists(accessFn, envValue))) {
      return {
        ok: false,
        path: envValue,
        version: null,
        source: 'env',
        error: `${envKey} is set to "${envValue}", but the binary does not exist, is not a file, or is not accessible.`,
      };
    }
    const version = await getCliFirstLineVersion(envValue, ['-version'], { execFn, env });
    return {
      ok: true,
      path: envValue,
      version,
      source: 'env',
    };
  }

  const names = platform === 'win32' ? [`${name}.exe`, name] : [name];
  let foundPath = await lookupOnPath(names, { platform, accessFn, env });
  let source = foundPath ? 'path' : null;

  if (!foundPath && usingHostFs && platform === 'win32' && env === process.env) {
    try {
      const muxerMod = await import('../../../src/render/ffmpeg-muxer.js');
      const discoverFn = name === 'ffprobe' ? muxerMod.discoverFfprobeBinary : muxerMod.discoverFfmpegBinary;
      if (typeof discoverFn === 'function') {
        const candidate = await discoverFn(null);
        if (candidate && (await pathExists(accessFn, candidate))) {
          foundPath = candidate;
          source = 'standard-path';
        }
      }
    } catch {
      // Fall through to missing error below
    }
  }

  if (!foundPath) {
    return {
      ok: false,
      path: null,
      version: null,
      source: null,
      error: `${name} was not found on PATH and ${envKey} is not set.`,
    };
  }

  const version = await getCliFirstLineVersion(foundPath, ['-version'], { execFn, env });
  return {
    ok: true,
    path: foundPath,
    version,
    source,
  };
}

async function probeBrowser({ env, platform, accessFn, execFn }) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  for (const envKey of ['FREMION_CHROME_PATH', 'CHROME_PATH']) {
    const rawVal = getEnvValue(env, envKey, platform);
    const raw = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (raw) {
      if (!(await pathExists(accessFn, raw))) {
        return {
          ok: false,
          kind: inferBrowserKind(raw, platform),
          path: raw,
          version: null,
          source: `env:${envKey}`,
          error: `${envKey} is set to "${raw}", but the browser binary does not exist, is not a file, or is not accessible.`,
        };
      }
      const version =
        platform === 'win32'
          ? await getWindowsFileVersion(raw, { execFn, env })
          : await getCliFirstLineVersion(raw, ['--version'], { execFn, env });
      return {
        ok: true,
        kind: inferBrowserKind(raw, platform),
        path: raw,
        version,
        source: `env:${envKey}`,
      };
    }
  }

  const pathNames =
    platform === 'win32'
      ? ['chrome.exe', 'chrome', 'msedge.exe', 'msedge']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  const fromPath = await lookupOnPath(pathNames, { platform, accessFn, env });
  if (fromPath) {
    const version =
      platform === 'win32'
        ? await getWindowsFileVersion(fromPath, { execFn, env })
        : await getCliFirstLineVersion(fromPath, ['--version'], { execFn, env });
    return {
      ok: true,
      kind: inferBrowserKind(fromPath, platform),
      path: fromPath,
      version,
      source: 'path',
    };
  }

  const candidates = platform === 'win32' ? STANDARD_WINDOWS_BROWSERS : STANDARD_POSIX_BROWSERS;
  for (const entry of candidates) {
    let candidatePath = entry.path || null;
    if (!candidatePath && entry.envKey && entry.rel) {
      const rawBase = getEnvValue(env, entry.envKey, platform);
      const baseDir = typeof rawBase === 'string' ? rawBase.trim() : '';
      if (baseDir) {
        candidatePath = pathMod.join(baseDir, ...entry.rel);
      }
    }
    if (candidatePath && (await pathExists(accessFn, candidatePath))) {
      const version =
        platform === 'win32'
          ? await getWindowsFileVersion(candidatePath, { execFn, env })
          : await getCliFirstLineVersion(candidatePath, ['--version'], { execFn, env });
      return {
        ok: true,
        kind: entry.kind,
        path: candidatePath,
        version,
        source: 'standard-path',
      };
    }
  }

  return {
    ok: false,
    kind: null,
    path: null,
    version: null,
    source: null,
    error: 'No Chrome or Edge browser binary found via FREMION_CHROME_PATH, CHROME_PATH, PATH, or standard install locations.',
  };
}

export async function resolveToolchain(opts = {}) {
  const env = opts.env ?? process.env;
  const accessFn =
    opts.accessFn ??
    (async (p) => {
      await fs.access(p);
      const stat = await fs.stat(p);
      if (!stat.isFile()) {
        const err = new Error(`Path is not a file: ${p}`);
        err.code = 'EISDIR';
        throw err;
      }
    });
  const execFn = opts.execFn ?? execFileAsync;
  const platform = opts.platform ?? process.platform;

  const nodeVersion = process.version;
  const nodeMajor = Number(nodeVersion.replace(/^v/i, '').split('.')[0]);
  const node = {
    ok: Number.isFinite(nodeMajor) && nodeMajor >= 22,
    path: process.execPath,
    version: nodeVersion,
    major: nodeMajor,
    source: 'runtime',
  };
  if (!node.ok) {
    node.error = `Node.js >= 22 is required, found ${nodeVersion}`;
  }

  const [ffmpeg, ffprobe, browser] = await Promise.all([
    probeMediaBinary({ name: 'ffmpeg', envKey: 'FFMPEG_PATH', env, platform, accessFn, execFn, usingHostFs: !opts.accessFn }),
    probeMediaBinary({ name: 'ffprobe', envKey: 'FFPROBE_PATH', env, platform, accessFn, execFn, usingHostFs: !opts.accessFn }),
    probeBrowser({ env, platform, accessFn, execFn }),
  ]);

  return {
    platform,
    node,
    ffmpeg,
    ffprobe,
    browser,
  };
}

const ENV_HINTS = {
  node: 'Node.js >= 22 on PATH',
  ffmpeg: 'FFMPEG_PATH',
  ffprobe: 'FFPROBE_PATH',
  browser: 'FREMION_CHROME_PATH or CHROME_PATH',
  chrome: 'FREMION_CHROME_PATH or CHROME_PATH',
};

export function requireToolchain(toolchain, keys = ['ffmpeg', 'ffprobe', 'browser']) {
  if (!toolchain || typeof toolchain !== 'object') {
    throw new Error('Toolchain object is required.');
  }

  const missing = [];
  for (const rawKey of keys) {
    const key = rawKey === 'chrome' ? 'browser' : rawKey;
    const entry = toolchain[key];
    if (!entry || !entry.ok || !entry.path) {
      const hint = ENV_HINTS[rawKey] || ENV_HINTS[key] || '';
      const detail = entry?.error ? ` (${entry.error})` : '';
      missing.push(`${rawKey}${hint ? ` [override: ${hint}]` : ''}${detail}`);
    }
  }

  if (missing.length > 0) {
    throw new Error(`Required toolchain binaries missing or invalid: ${missing.join('; ')}`);
  }

  return toolchain;
}
