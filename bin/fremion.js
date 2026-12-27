#!/usr/bin/env node
/**
 * Fremion Studio CLI (Interface Contract 5)
 *
 * Subcommands:
 *   fremion new <name>
 *   fremion studio [scenePath] [--port 4173] [--host 127.0.0.1] [--desktop] [--desktop-token <hex>] [--browser-bin <path>] [--headless]
 *   fremion render <scenePath> --out <out.mp4> [--fps 60] [--width 1920] [--height 1080] [--proxy <0.1..1.0>] [--format jpeg|png] [--quality 94] [--crf <0..51>] [--chunks] [--chunk-frames 180] [--recycle-every 8] [--cdp-timeout 45000] [--resume] [--cache-dir .fremion-cache] [--concurrency 1] [--range start:end | --start-frame <n> --end-frame <n> | --section <nameOrIndex>] [--no-dedup] [--lufs -14] [--true-peak -1] [--reverb room] [--mastering|--no-mastering] [--timings <path>] [--layout <path>]
 *   fremion audit <scenePath> [--full] [--mp4 <rendered.mp4>] [--mastering|--no-mastering] [--out <report.json>] [--timings <path>] [--layout <path>]
 *   fremion storyboard <input> --out <output>
 *   fremion thumbnail <scenePath> --frame <N> --out <thumb.png>
 *   fremion mcp [--url <url>] [--agent-token <token>] [--workspace <dir>] [--registry <path>]
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { OfflineMixer, createTimelineAudioBridge } from '../src/audio/offline-mixer.js';
import { REVERB_PRESETS } from '../src/audio/reverb.js';
import { SampleBank } from '../src/audio/sample-bank.js';
import { decodeWav } from '../src/audio/wav-encoder.js';
import {
  excalidrawToSceneSpec,
  generateSceneModule,
  sceneToExcalidraw,
} from '../src/bridge/excalidraw-codec.js';
import { createDefaultAssetRegistry } from '../src/core/asset-registry.js';
import { Composition, normalizeSceneModule, resolveSceneMetadata } from '../src/core/composition.js';
import { LAYOUT, PALETTE } from '../src/core/palette.js';
import { Timeline } from '../src/core/timeline.js';
import {
  briefToExcalidraw,
  briefToSceneModule,
  validateDirectorBrief,
} from '../src/director/director-pipeline.js';
import { auditAssets } from '../src/qa/asset-auditor.js';
import { auditAudioGraph, auditAudioMix } from '../src/qa/audio-auditor.js';
import { auditSimulations } from '../src/qa/sim-auditor.js';
import { runVisualAudit } from '../src/qa/visual-auditor.js';
import {
  CHROME_SLOT_PORTS,
  MAX_CDP_COMMAND_TIMEOUT_MS,
  MIN_CDP_COMMAND_TIMEOUT_MS,
} from '../src/render/cdp-client.js';
import {
  discoverFfmpegBinary,
  probeMedia,
  validateImageFormat,
  validateMuxVideoParams,
} from '../src/render/ffmpeg-muxer.js';
import {
  applySidecarsToScene,
  loadSceneDefinition,
  renderSceneThumbnail,
  renderSceneToMp4,
  resolveSceneSidecars,
} from '../src/render/headless-renderer.js';
import { applyCompositorSidecar } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import { applyGraphSidecar } from '../src/studio/w12/sidecars/graph-sidecar.js';
import { evaluateSidecarsAtFrame } from '../src/studio/w12/sidecars/sidecar-pipeline.js';
import { launchDesktopStudio } from '../src/studio/desktop-launcher.js';
import {
  getStudioInstallStatus,
  installStudio,
  uninstallStudio,
} from '../src/studio/installer.js';
import { startStudioServer } from '../src/studio/server.js';
import { runMcpStdioServer } from './fremion-mcp.js';

const execFileAsync = promisify(execFile);

const BIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(BIN_DIR, '..');
const INDEX_FILE_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

const USAGE_TEXT = `Fremion Studio CLI

Usage:
  fremion <command> [options]

Commands:
  new <name>                                                   Scaffold a new Fremion project directory
  studio [scenePath] [--port 4173] [--host 127.0.0.1] [--home] [--desktop] [--desktop-token <hex>] [--browser-bin <path>] [--headless]
                                                               Start local Browser Studio HTTP server, --home launcher, or isolated --desktop app window
  studio install [--prefix <dir>] [--platform win32|darwin|linux] [--no-shortcuts] [--force] [--build] [--exe <path>] [--json]
                                                               Install Fremion Studio desktop launcher, shortcuts/bundle, and manifest
  studio uninstall [--prefix <dir>] [--platform win32|darwin|linux] [--dry-run] [--json]
                                                               Uninstall Fremion Studio files and shortcuts recorded in manifest.json
  studio status [--prefix <dir>] [--platform win32|darwin|linux] [--no-verify-hash] [--json]
                                                               Inspect Fremion Studio desktop installation health and SHA-256 digests
  render <scenePath> --out <out.mp4> [--fps 60] [--width 1920] [--height 1080] [--proxy <0.1..1.0>]
                                     [--format jpeg|png] [--quality 94] [--crf <0..51>] [--chunks]
                                     [--chunk-frames 180] [--recycle-every 8] [--cdp-timeout 45000]
                                     [--resume] [--cache-dir .fremion-cache]
                                     [--concurrency 1..3] [--range <start>:<end>]
                                     [--start-frame <n>] [--end-frame <n>] [--section <nameOrIndex>]
                                     [--no-dedup]
                                     [--lufs <dB>] [--true-peak <dB>] [--reverb <preset>]
                                     [--mastering] [--no-mastering] [--timings <path>]
                                     [--layout <path>]
                                                               Render 1080p60 H.264/AAC MP4 via Headless Chrome + FFmpeg
  audit <scenePath> [--full] [--mp4 <rendered.mp4>] [--mastering] [--no-mastering] [--out <report.json>] [--timings <path>] [--layout <path>]
                                                               Run VisualAuditor QA (or --full 4-auditor suite)
  storyboard <input> --out <output>                            Convert .excalidraw <-> .js/.mjs or DirectorBrief .json -> .excalidraw/.js
  thumbnail <scenePath> --frame <N> --out <thumb.png>          Capture deterministic PNG thumbnail at integer frame N
  mcp [--url <url>] [--agent-token <token>] [--workspace <dir>]
                                                               Start stdio JSON-RPC 2.0 MCP server for AI agents
  help                                                         Show this usage message

Options:
  -h, --help                                                   Show help
`;

class CliUsageError extends Error {
  constructor(message) {
    super(String(message).normalize('NFC'));
    this.name = 'CliUsageError';
  }
}

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function parseStrictInt(raw, flagName) {
  const trimmed = String(raw ?? '').trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": expected an integer`);
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n)) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": integer out of safe range`);
  }
  return n;
}

function parseStrictPositiveNumber(raw, flagName) {
  const trimmed = String(raw ?? '').trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": expected a positive finite number`);
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": expected a positive finite number`);
  }
  return n;
}

function parseStrictNumber(raw, flagName) {
  const trimmed = String(raw ?? '').trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": expected a finite number`);
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) {
    throw new CliUsageError(`Invalid ${flagName} value "${raw}": expected a finite number`);
  }
  return n;
}

function parseSubcommandArgs(cmdName, args, spec) {
  const options = {};
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i];

    if (token === '--help' || token === '-h') {
      return { help: true, options, positionals };
    }

    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const flagName = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
      if (!flagName || !Object.hasOwn(spec.options, flagName)) {
        throw new CliUsageError(`Unknown flag "--${flagName}" for command "${cmdName}". Run "fremion --help" for usage.`);
      }
      const optSpec = spec.options[flagName];
      if (optSpec.type === 'boolean') {
        if (eqIdx === -1) {
          options[flagName] = true;
        } else {
          const rawBool = token.slice(eqIdx + 1).trim().toLowerCase();
          if (rawBool === 'true' || rawBool === '1') options[flagName] = true;
          else if (rawBool === 'false' || rawBool === '0') options[flagName] = false;
          else {
            throw new CliUsageError(`Invalid boolean value for "--${flagName}": expected true or false`);
          }
        }
        continue;
      }
      let value;
      if (eqIdx !== -1) {
        value = token.slice(eqIdx + 1);
        if (value === '') {
          throw new CliUsageError(`Missing value for flag "--${flagName}"`);
        }
      } else {
        if (i + 1 >= args.length || args[i + 1].startsWith('--') || args[i + 1] === '-h') {
          throw new CliUsageError(`Missing value for flag "--${flagName}"`);
        }
        value = args[++i];
      }
      options[flagName] = value;
      continue;
    }

    if (token.startsWith('-') && token.length > 1 && !/^-\d/.test(token)) {
      throw new CliUsageError(`Unknown option "${token}" for command "${cmdName}". Run "fremion --help" for usage.`);
    }

    positionals.push(token);
  }

  const maxPos = spec.positionals.length;
  if (positionals.length > maxPos) {
    throw new CliUsageError(`Unexpected argument "${positionals[maxPos]}" for command "${cmdName}"`);
  }

  const resolvedPos = {};
  for (let idx = 0; idx < spec.positionals.length; idx++) {
    const pSpec = spec.positionals[idx];
    const val = positionals[idx];
    if ((val === undefined || val === '') && pSpec.required) {
      throw new CliUsageError(`Missing required <${pSpec.name}> argument for command "${cmdName}"`);
    }
    resolvedPos[pSpec.name] = val;
  }

  for (const [optName, optSpec] of Object.entries(spec.options)) {
    if (optSpec.required && (options[optName] === undefined || String(options[optName]).trim() === '')) {
      throw new CliUsageError(`Missing required option --${optName} for command "${cmdName}"`);
    }
  }

  return { help: false, options, positionals: resolvedPos };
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

async function writeFileAtomic(outPath, content) {
  const absOut = path.resolve(outPath);
  const dir = path.dirname(absOut);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(absOut)}.${process.pid}.${process.hrtime.bigint()}.tmp`);
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await renameWithRetry(tmpPath, absOut);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  return absOut;
}

async function assertRegularFile(filePath, label) {
  const absPath = path.resolve(filePath);
  let st;
  try {
    st = await fs.stat(absPath);
  } catch (err) {
    throw new Error(`${label} not found (${err.code || 'ENOENT'}): "${absPath}"`, { cause: err });
  }
  if (!st.isFile()) {
    throw new Error(`${label} path "${absPath}" is not a regular file`);
  }
  return absPath;
}

async function loadSceneLoose(scenePath, opts = {}) {
  const absPath = await assertRegularFile(scenePath, 'Scene file');
  const st = await fs.stat(absPath);
  const importUrl = `${pathToFileURL(absPath).href}?mtime=${Math.trunc(st.mtimeMs)}-${st.size}`;
  const mod = await import(importUrl);
  const rawDef = normalizeSceneModule(mod);

  if (!rawDef || typeof rawDef.setup !== 'function') {
    throw new TypeError(`Invalid scene contract: "${absPath}" must export a setup(ctx) function`);
  }

  const fallbackId = path.basename(absPath, path.extname(absPath)) || 'fremion_scene';
  const meta = await resolveSceneMetadata(rawDef, {
    props: opts?.props,
    scenePath: absPath,
    fallbackId,
  });

  return {
    ...rawDef,
    id: nfc(meta.id || fallbackId),
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationInFrames: meta.durationInFrames,
    defaultProps: meta.defaultProps,
    props: meta.props,
    _resolvedProps: meta.props,
    sections: meta.sections ?? [],
    hasDynamicMetadata: meta.hasDynamicMetadata,
    scenePath: absPath,
    sceneDir: path.dirname(absPath),
  };
}

function buildScaffoldBrief(projectId) {
  const brief = {
    id: nfc(`${projectId}_brief`),
    title: nfc(`Fremion Studio — ${projectId}`),
    language: 'vi',
    fps: LAYOUT.fps,
    width: LAYOUT.width,
    height: LAYOUT.height,
    hookParadox: nfc('Tại sao một tỷ số 0/0 lại hội tụ thành đạo hàm tức thời chính xác?'),
    accentBudget: [PALETTE.accentAmber],
    chapters: [
      { id: 'ch_01', title: nfc('KHỞI ĐẦU'), startSec: 0 },
    ],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0,
        end: 3.0,
        narration: nfc('Đạo hàm tức thời bằng giới hạn thương số sai phân khi h tiến về không.'),
        visualIntent: 'Centered KaTeX derivative definition with subtle amber focus frame on #060608',
        latex: "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}",
        camera: { x: 0, y: 0, zoom: 1.0, focusNodeId: 'equation' },
        nodes: ['heading', 'equation', 'subtitle'],
        sfx: ['chime'],
      },
    ],
  };
  return validateDirectorBrief(brief);
}

function buildScaffoldSceneSource(projectId) {
  const safeId = nfc(projectId);
  const titleText = nfc(`Fremion Studio — ${safeId}`);
  const subtitleText = nfc('Chuyển động toán học xác định trên nền Obsidian #060608');
  const chapterTitle = nfc('KHỞI ĐẦU');
  const beatNarration = nfc('Đạo hàm tức thời bằng giới hạn thương số sai phân.');

  return `import {
  PALETTE,
  TextNode,
  MathExpr,
  HighlightBox,
  TimelineRuler,
} from ${JSON.stringify(INDEX_FILE_URL)};

export const id = ${JSON.stringify(safeId)};
export const width = ${LAYOUT.width};
export const height = ${LAYOUT.height};
export const fps = ${LAYOUT.fps};
export const durationInFrames = 180;
export const defaultProps = {
  title: ${JSON.stringify(titleText)}.normalize('NFC'),
  subtitle: ${JSON.stringify(subtitleText)}.normalize('NFC'),
  latex: "f'(x) = \\\\lim_{h \\\\to 0} \\\\frac{f(x+h) - f(x)}{h}",
};

export async function setup(ctx) {
  const { stage, timeline, audio, props, renderGate } = ctx;

  timeline.loadBeats({
    chapters: [{ id: 'ch_01', title: ${JSON.stringify(chapterTitle)}.normalize('NFC'), startSec: 0 }],
    beats: [
      {
        id: 'beat_01',
        chapter: 'ch_01',
        start: 0,
        end: 3.0,
        narration: ${JSON.stringify(beatNarration)}.normalize('NFC'),
      },
    ],
  });

  const heading = new TextNode({
    id: 'heading',
    text: String(props?.title ?? defaultProps.title).normalize('NFC'),
    x: 0,
    y: -200,
    fontSize: 44,
    fontFamily: 'sans',
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate,
  });

  const focusFrame = new HighlightBox({
    id: 'focus_frame',
    x: 0,
    y: -10,
    width: 780,
    height: 150,
    color: PALETTE.accentAmber,
    strokeWidth: 1.5,
    fill: null,
    fillOpacity: 0,
    radius: 4,
    opacity: 1,
  });

  const equation = new MathExpr({
    id: 'equation',
    latex: String(props?.latex ?? defaultProps.latex).normalize('NFC'),
    displayMode: true,
    x: 0,
    y: -10,
    fontSize: 42,
    color: PALETTE.inkPure,
    opacity: 1,
    renderGate,
  });

  const subtitle = new TextNode({
    id: 'subtitle',
    text: String(props?.subtitle ?? defaultProps.subtitle).normalize('NFC'),
    x: 0,
    y: 175,
    fontSize: 28,
    fontFamily: 'sans',
    color: PALETTE.ink,
    opacity: 1,
    renderGate,
  });

  const ruler = new TimelineRuler({
    id: 'scaffold_ruler',
    timeline,
    durationSec: durationInFrames / fps,
    chapters: timeline.chapters,
  });

  stage.add(heading, focusFrame, equation, subtitle);
  stage.addHud(ruler);

  timeline.to(heading, { y: -210 }, { at: 0, duration: 0.6, ease: 'expo.out' });
  timeline.to(equation, { scaleX: 1.03, scaleY: 1.03 }, { at: 0.35, duration: 0.9, ease: 'power3.inOut' });

  if (audio && typeof audio.addSfx === 'function') {
    audio.addSfx({ time: 0.1, preset: 'chime', volume: 0.5, seed: 101 });
  }
}

export function evaluate(_frame, _ctx) {}

export default {
  id,
  width,
  height,
  fps,
  durationInFrames,
  defaultProps,
  setup,
  evaluate,
};
`.normalize('NFC');
}

function validateNewProjectName(rawName) {
  const name = nfc(rawName).trim();
  if (!name) {
    throw new CliUsageError('Invalid project name: <name> cannot be empty');
  }
  if (name === '.' || name === '..' || name.includes('..') || /[<>:"/\\|?*\x00-\x1f]/.test(name)) {
    throw new CliUsageError(
      `Invalid project name "${rawName}": path traversal and special filesystem characters are forbidden`,
    );
  }
  const cwd = path.resolve(process.cwd());
  const targetDir = path.resolve(cwd, name);
  if (path.dirname(targetDir) !== cwd || path.basename(targetDir) !== name) {
    throw new CliUsageError(`Invalid project name "${rawName}": must resolve to a direct subdirectory of cwd`);
  }
  return { name, targetDir };
}

async function cmdNew(args) {
  const parsed = parseSubcommandArgs('new', args, {
    positionals: [{ name: 'name', required: true }],
    options: {},
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const { name, targetDir } = validateNewProjectName(parsed.positionals.name);

  let dirExisted = false;
  try {
    const st = await fs.stat(targetDir);
    if (!st.isDirectory()) {
      throw new Error(`Target "${targetDir}" already exists and is not a directory`);
    }
    const entries = await fs.readdir(targetDir);
    if (entries.length > 0) {
      throw new Error(`Target directory "${targetDir}" already exists and is not empty`);
    }
    dirExisted = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  // Build and validate all 3 artifacts in memory before touching disk
  const brief = buildScaffoldBrief(name);
  const board = briefToExcalidraw(brief);
  const sceneSource = buildScaffoldSceneSource(name);

  const briefJson = `${JSON.stringify(brief, null, 2).normalize('NFC')}\n`;
  const boardJson = `${JSON.stringify(board, null, 2).normalize('NFC')}\n`;

  if (!dirExisted) {
    await fs.mkdir(targetDir, { recursive: true });
  }

  try {
    const scenePath = await writeFileAtomic(path.join(targetDir, 'scene.js'), sceneSource);
    const boardPath = await writeFileAtomic(path.join(targetDir, 'storyboard.excalidraw'), boardJson);
    const briefPath = await writeFileAtomic(path.join(targetDir, 'director-brief.json'), briefJson);

    process.stdout.write(
      `Created Fremion project "${name}" at ${targetDir}\n` +
        `  - ${scenePath}\n` +
        `  - ${boardPath}\n` +
        `  - ${briefPath}\n`,
    );
    return 0;
  } catch (err) {
    if (!dirExisted) {
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
    }
    throw err;
  }
}

async function cmdStudioInstall(args) {
  const parsed = parseSubcommandArgs('studio install', args, {
    positionals: [],
    options: {
      prefix: { required: false },
      platform: { required: false },
      'no-shortcuts': { required: false, type: 'boolean' },
      force: { required: false, type: 'boolean' },
      build: { required: false, type: 'boolean' },
      exe: { required: false },
      json: { required: false, type: 'boolean' },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const res = await installStudio({
    platform: parsed.options.platform,
    prefix: parsed.options.prefix ?? null,
    engineRoot: REPO_ROOT,
    shortcuts: parsed.options['no-shortcuts'] !== true,
    force: parsed.options.force === true,
    buildIfMissing: parsed.options.build === true,
    exeSourcePath: parsed.options.exe ?? null,
  });

  if (parsed.options.json) {
    process.stdout.write(`${JSON.stringify(res, null, 2).normalize('NFC')}\n`);
  } else {
    process.stdout.write(
      nfc(
        `Installed Fremion Studio v${res.version} (${res.platform})\n` +
          `  - Dir: ${res.installDir}\n` +
          `  - Launcher: ${res.launcherPath}\n` +
          `  - Manifest: ${res.manifestPath}\n` +
          `  - Shortcuts: ${res.shortcuts.length}\n`,
      ),
    );
  }
  return 0;
}

async function cmdStudioUninstall(args) {
  const parsed = parseSubcommandArgs('studio uninstall', args, {
    positionals: [],
    options: {
      prefix: { required: false },
      platform: { required: false },
      'dry-run': { required: false, type: 'boolean' },
      json: { required: false, type: 'boolean' },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const res = await uninstallStudio({
    platform: parsed.options.platform,
    prefix: parsed.options.prefix ?? null,
    dryRun: parsed.options['dry-run'] === true,
  });

  if (parsed.options.json) {
    process.stdout.write(`${JSON.stringify(res, null, 2).normalize('NFC')}\n`);
  } else if (res.dryRun) {
    process.stdout.write(
      nfc(
        `Dry run uninstall (${res.platform}): ${res.wouldRemove.length} item(s) would be removed from ${res.installDir}\n`,
      ),
    );
  } else if (res.uninstalled) {
    process.stdout.write(
      nfc(`Uninstalled Fremion Studio (${res.platform}): removed ${res.removed.length} item(s)\n`),
    );
  } else {
    process.stdout.write(nfc(`Fremion Studio is not installed at ${res.installDir}\n`));
  }
  return 0;
}

async function cmdStudioStatus(args) {
  const parsed = parseSubcommandArgs('studio status', args, {
    positionals: [],
    options: {
      prefix: { required: false },
      platform: { required: false },
      'no-verify-hash': { required: false, type: 'boolean' },
      json: { required: false, type: 'boolean' },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const res = await getStudioInstallStatus({
    platform: parsed.options.platform,
    prefix: parsed.options.prefix ?? null,
    verifyHash: parsed.options['no-verify-hash'] !== true,
  });

  if (parsed.options.json) {
    process.stdout.write(`${JSON.stringify(res, null, 2).normalize('NFC')}\n`);
  } else if (!res.installed) {
    process.stdout.write(nfc(`Not installed (${res.platform}): ${res.installDir}\n`));
  } else {
    process.stdout.write(
      nfc(
        `Fremion Studio v${res.version || 'unknown'} (${res.platform})\n` +
          `  - Installed: ${res.installed}\n` +
          `  - Healthy: ${res.healthy}\n` +
          `  - Hash OK: ${res.hashOk}\n` +
          `  - Launcher: ${res.launcherPath}\n` +
          (res.issues.length > 0 ? `  - Issues:\n${res.issues.map((i) => `      * ${i}`).join('\n')}\n` : ''),
      ),
    );
  }
  return res.installed && !res.healthy ? 1 : 0;
}

async function cmdStudio(args) {
  if (args[0] === 'install') return await cmdStudioInstall(args.slice(1));
  if (args[0] === 'uninstall') return await cmdStudioUninstall(args.slice(1));
  if (args[0] === 'status') return await cmdStudioStatus(args.slice(1));

  const parsed = parseSubcommandArgs('studio', args, {
    positionals: [{ name: 'scenePath', required: false }],
    options: {
      port: { required: false },
      host: { required: false },
      home: { required: false, type: 'boolean' },
      desktop: { required: false, type: 'boolean' },
      'desktop-token': { required: false },
      'browser-bin': { required: false },
      headless: { required: false, type: 'boolean' },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const isDesktop = parsed.options.desktop === true;
  const isHome = parsed.options.home === true;
  const rawDesktopToken = parsed.options['desktop-token'];
  const scenePath = parsed.positionals.scenePath;
  const host = parsed.options.host !== undefined ? String(parsed.options.host).trim() : '127.0.0.1';
  const STUDIO_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  if (!STUDIO_LOOPBACK_HOSTS.has(host.toLowerCase())) {
    throw new CliUsageError(`Forbidden non-loopback --host "${host}": only loopback hosts (127.0.0.1, localhost, ::1) are allowed`);
  }

  if (!isDesktop && (parsed.options['browser-bin'] !== undefined || parsed.options.headless === true)) {
    throw new CliUsageError('--browser-bin and --headless require --desktop');
  }
  if (!isDesktop && !isHome && rawDesktopToken === undefined && (!scenePath || !scenePath.trim())) {
    throw new CliUsageError('Missing required <scenePath> argument for command "studio"');
  }
  if (rawDesktopToken !== undefined) {
    const tokStr = String(rawDesktopToken);
    if (!tokStr.trim()) {
      throw new CliUsageError('Invalid --desktop-token value: expected non-empty token');
    }
    if (!/^[A-Za-z0-9._-]{8,256}$/.test(tokStr)) {
      throw new CliUsageError('Invalid --desktop-token value: expected 8..256 characters matching [A-Za-z0-9._-]');
    }
  }

  const defaultPort = isDesktop ? 0 : 4173;
  const port = parsed.options.port !== undefined
    ? parseStrictInt(parsed.options.port, '--port')
    : defaultPort;
  if (port < 0 || port > 65535) {
    throw new RangeError(`Invalid --port=${port}: must be an integer between 0 and 65535`);
  }

  const desktopToken = rawDesktopToken !== undefined ? String(rawDesktopToken) : undefined;

  if (isDesktop) {
    const handle = await launchDesktopStudio({
      scenePath: scenePath ?? null,
      port,
      host,
      desktopToken,
      browserBin: parsed.options['browser-bin'] ?? null,
      headless: parsed.options.headless === true,
    });
    process.stdout.write(`${handle.url}\n`);

    const onSig = () => {
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
      handle.close().catch(() => {});
    };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
    await handle.closedPromise;
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    return 0;
  }

  let triggerShutdown = null;
  const srv = await startStudioServer(scenePath ?? null, {
    port,
    host,
    allowDefaultScene: isHome,
    desktopMode: desktopToken !== undefined,
    desktopToken,
    onShutdown: () => {
      triggerShutdown?.();
    },
  });

  process.stdout.write(`${isHome ? `${srv.url}/?view=home` : srv.url}\n`);

  await new Promise((resolve) => {
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      try {
        await srv.close();
      } catch {
        // ignore close error during shutdown
      }
      resolve();
    };
    triggerShutdown = shutdown;
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

  return 0;
}

function parseRenderRangeFlag(raw) {
  const trimmed = String(raw ?? '').trim();
  const match = /^(\d+):(\d+)$/.exec(trimmed);
  if (!match) {
    throw new CliUsageError(`Invalid --range value "${raw}": expected <start>:<end> with non-negative integers`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    throw new CliUsageError(`Invalid --range value "${raw}": expected end >= start`);
  }
  return { start, end };
}

async function cmdRender(args) {
  const parsed = parseSubcommandArgs('render', args, {
    positionals: [{ name: 'scenePath', required: true }],
    options: {
      out: { required: true },
      fps: { required: false },
      width: { required: false },
      height: { required: false },
      proxy: { required: false },
      format: { required: false },
      quality: { required: false },
      crf: { required: false },
      chunks: { required: false, type: 'boolean' },
      'chunk-frames': { required: false },
      'recycle-every': { required: false },
      'cdp-timeout': { required: false },
      resume: { required: false, type: 'boolean' },
      'cache-dir': { required: false },
      concurrency: { required: false },
      range: { required: false },
      'start-frame': { required: false },
      'end-frame': { required: false },
      section: { required: false },
      'no-dedup': { required: false, type: 'boolean' },
      lufs: { required: false },
      'true-peak': { required: false },
      reverb: { required: false },
      mastering: { required: false, type: 'boolean' },
      'no-mastering': { required: false, type: 'boolean' },
      timings: { required: false },
      layout: { required: false },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const width = parsed.options.width !== undefined
    ? parseStrictInt(parsed.options.width, '--width')
    : undefined;
  const height = parsed.options.height !== undefined
    ? parseStrictInt(parsed.options.height, '--height')
    : undefined;
  const fps = parsed.options.fps !== undefined
    ? parseStrictPositiveNumber(parsed.options.fps, '--fps')
    : undefined;

  if (width !== undefined || height !== undefined || fps !== undefined) {
    validateMuxVideoParams({
      width: width ?? LAYOUT.width,
      height: height ?? LAYOUT.height,
      fps: fps ?? LAYOUT.fps,
    });
  }

  const proxy = parsed.options.proxy !== undefined
    ? parseStrictNumber(parsed.options.proxy, '--proxy')
    : undefined;
  if (proxy !== undefined && (proxy < 0.1 || proxy > 1.0)) {
    throw new RangeError(`Invalid --proxy value "${proxy}": expected finite number in [0.1, 1.0]`);
  }

  const imageFormat = parsed.options.format !== undefined
    ? String(parsed.options.format).trim().toLowerCase()
    : undefined;
  if (imageFormat !== undefined) {
    validateImageFormat(imageFormat);
  }

  const jpegQuality = parsed.options.quality !== undefined
    ? parseStrictInt(parsed.options.quality, '--quality')
    : undefined;
  if (jpegQuality !== undefined) {
    if (imageFormat === 'png') {
      throw new CliUsageError('--quality is only valid when --format is "jpeg"');
    }
    if (jpegQuality < 1 || jpegQuality > 100) {
      throw new CliUsageError(`Invalid --quality value "${jpegQuality}": expected integer in [1, 100]`);
    }
  }

  const crf = parsed.options.crf !== undefined
    ? parseStrictNumber(parsed.options.crf, '--crf')
    : undefined;
  if (crf !== undefined && (crf < 0 || crf > 51)) {
    throw new CliUsageError(`Invalid --crf value "${crf}": expected finite number in [0, 51]`);
  }

  const chunkFrames = parsed.options['chunk-frames'] !== undefined
    ? parseStrictInt(parsed.options['chunk-frames'], '--chunk-frames')
    : undefined;
  if (chunkFrames !== undefined && chunkFrames < 1) {
    throw new CliUsageError(`Invalid --chunk-frames value "${chunkFrames}": expected positive integer`);
  }

  const recycleEvery = parsed.options['recycle-every'] !== undefined
    ? parseStrictInt(parsed.options['recycle-every'], '--recycle-every')
    : undefined;
  if (recycleEvery !== undefined && recycleEvery < 0) {
    throw new CliUsageError(`Invalid --recycle-every value "${recycleEvery}": expected integer >= 0`);
  }

  const cdpTimeoutMs = parsed.options['cdp-timeout'] !== undefined
    ? parseStrictInt(parsed.options['cdp-timeout'], '--cdp-timeout')
    : undefined;
  if (
    cdpTimeoutMs !== undefined &&
    (cdpTimeoutMs < MIN_CDP_COMMAND_TIMEOUT_MS || cdpTimeoutMs > MAX_CDP_COMMAND_TIMEOUT_MS)
  ) {
    throw new CliUsageError(
      `Invalid --cdp-timeout value "${cdpTimeoutMs}": expected integer in [${MIN_CDP_COMMAND_TIMEOUT_MS}, ${MAX_CDP_COMMAND_TIMEOUT_MS}]`,
    );
  }

  const concurrency = parsed.options.concurrency !== undefined
    ? parseStrictInt(parsed.options.concurrency, '--concurrency')
    : undefined;
  if (concurrency !== undefined && (concurrency < 1 || concurrency > CHROME_SLOT_PORTS.length)) {
    throw new CliUsageError(
      `Invalid --concurrency value "${concurrency}": expected integer in [1, ${CHROME_SLOT_PORTS.length}]`,
    );
  }

  const cacheDir = parsed.options['cache-dir'] !== undefined
    ? String(parsed.options['cache-dir']).trim()
    : undefined;
  if (parsed.options['cache-dir'] !== undefined && !cacheDir) {
    throw new CliUsageError('Invalid --cache-dir value: expected non-empty path');
  }

  const range = parsed.options.range !== undefined
    ? parseRenderRangeFlag(parsed.options.range)
    : undefined;

  const startFrame = parsed.options['start-frame'] !== undefined
    ? parseStrictInt(parsed.options['start-frame'], '--start-frame')
    : undefined;
  if (startFrame !== undefined && startFrame < 0) {
    throw new CliUsageError(`Invalid --start-frame value "${startFrame}": expected integer >= 0`);
  }

  const endFrame = parsed.options['end-frame'] !== undefined
    ? parseStrictInt(parsed.options['end-frame'], '--end-frame')
    : undefined;
  if (endFrame !== undefined && endFrame < 0) {
    throw new CliUsageError(`Invalid --end-frame value "${endFrame}": expected integer >= 0`);
  }

  const section = parsed.options.section !== undefined
    ? nfc(parsed.options.section).trim()
    : undefined;
  if (parsed.options.section !== undefined && !section) {
    throw new CliUsageError('Invalid --section value: expected non-empty section name or 0-based index');
  }

  if (section !== undefined && (range !== undefined || startFrame !== undefined || endFrame !== undefined)) {
    throw new CliUsageError('Cannot combine --section with --range, --start-frame, or --end-frame');
  }
  if (range !== undefined && (startFrame !== undefined || endFrame !== undefined)) {
    throw new CliUsageError('Cannot combine --range with --start-frame or --end-frame');
  }
  if (startFrame !== undefined && endFrame !== undefined && startFrame > endFrame) {
    throw new CliUsageError(`Invalid frame range: --start-frame (${startFrame}) cannot exceed --end-frame (${endFrame})`);
  }

  const resume = parsed.options.resume === true;
  const chunks = parsed.options.chunks === true || resume;
  const dedupStaticFrames = parsed.options['no-dedup'] ? false : true;

  const lufs = parsed.options.lufs !== undefined
    ? parseStrictNumber(parsed.options.lufs, '--lufs')
    : undefined;
  if (lufs !== undefined && (lufs > 0 || lufs < -40)) {
    throw new RangeError(`Invalid --lufs value "${lufs}": expected finite number in [-40, 0]`);
  }

  const truePeakDb = parsed.options['true-peak'] !== undefined
    ? parseStrictNumber(parsed.options['true-peak'], '--true-peak')
    : undefined;
  if (truePeakDb !== undefined && (truePeakDb > 0 || truePeakDb < -30)) {
    throw new RangeError(`Invalid --true-peak value "${truePeakDb}": expected finite number in [-30, 0]`);
  }

  const reverb = parsed.options.reverb !== undefined
    ? String(parsed.options.reverb).trim()
    : undefined;
  if (reverb !== undefined && !REVERB_PRESETS.includes(reverb)) {
    throw new RangeError(
      `Invalid --reverb value "${reverb}": expected one of ${REVERB_PRESETS.join(', ')}`,
    );
  }

  const noMastering = parsed.options['no-mastering'] === true;
  const masteringFlag = parsed.options.mastering === true;
  if (noMastering && (masteringFlag || lufs !== undefined || truePeakDb !== undefined)) {
    throw new CliUsageError('Cannot combine --no-mastering with --mastering, --lufs, or --true-peak');
  }

  let mastering = false;
  if (!noMastering) {
    mastering = {
      ...(lufs !== undefined ? { targetLufs: lufs } : {}),
      ...(truePeakDb !== undefined ? { truePeakDb } : {}),
    };
  }

  const emitProgressLines = process.env.FREMION_PROGRESS_LINES === '1';
  let lastProgressPct = -1;
  const onProgress = emitProgressLines
    ? ({ progress }) => {
        if (typeof progress !== 'number' || !Number.isFinite(progress)) return;
        const pct = Math.max(0, Math.min(99, Math.floor(progress * 100)));
        if (pct > lastProgressPct) {
          lastProgressPct = pct;
          process.stdout.write(`FREMION_PROGRESS ${pct}%\n`);
        }
      }
    : undefined;

  const res = await renderSceneToMp4(parsed.positionals.scenePath, {
    outPath: parsed.options.out,
    width,
    height,
    proxy,
    fps,
    imageFormat,
    jpegQuality,
    crf,
    chunks,
    chunkFrames,
    recycleEvery,
    cdpTimeoutMs,
    resume,
    cacheDir,
    concurrency,
    range,
    startFrame,
    endFrame,
    section,
    dedupStaticFrames,
    mastering,
    reverb,
    timingsPath: parsed.options.timings,
    layoutPath: parsed.options.layout,
    onProgress,
  });

  const proxyTag = res.proxy && res.proxy !== 1 ? `, proxy=${res.proxy}` : '';
  const recycleTag = chunks
    ? `, sessions=${res.stats.workerSessions}, recycled=${res.stats.chunksRecycled}`
    : '';
  process.stdout.write(
    `Rendered ${res.outPath} (${res.width}x${res.height} @ ${res.fps}fps, ${res.durationInFrames} frames)\n` +
    `  [format=${res.stats.imageFormat}${proxyTag}, captured=${res.stats.capturedFrames}, reused=${res.stats.reusedFrames}, chunks=${res.stats.chunksCached}/${res.stats.chunksTotal} cached${recycleTag}, ${res.stats.elapsedMs}ms]\n`,
  );
  return 0;
}

class CliSampleBank extends SampleBank {
  constructor({ sampleRate = 48000, baseDir = null, fallbackDirs = [] } = {}) {
    super({ sampleRate, baseDir });
    this.fallbackDirs = Array.isArray(fallbackDirs) ? fallbackDirs.filter(Boolean) : [];
  }

  async _decodeNodeFile(filePath) {
    try {
      return await super._decodeNodeFile(filePath);
    } catch (err) {
      if (
        typeof filePath === 'string'
        && !path.isAbsolute(filePath)
        && !/^file:/i.test(filePath)
        && err?.code === 'ENOENT'
      ) {
        const origBase = this.baseDir;
        try {
          for (const candidateBase of this.fallbackDirs) {
            if (!candidateBase || candidateBase === origBase) continue;
            this.baseDir = candidateBase;
            try {
              return await super._decodeNodeFile(filePath);
            } catch (innerErr) {
              if (innerErr?.code !== 'ENOENT') throw innerErr;
            }
          }
        } finally {
          this.baseDir = origBase;
        }
      }
      throw err;
    }
  }
}

async function extractMp4AudioBuffer(mp4Path, opts = {}) {
  const ffmpegPath = await discoverFfmpegBinary(opts.ffmpegPath ?? null);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-audit-audio-'));
  const wavPath = path.join(tmpDir, 'extracted.wav');
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        mp4Path,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '48000',
        '-f',
        'wav',
        '-acodec',
        'pcm_f32le',
        wavPath,
      ],
      { windowsHide: true, timeout: 60_000 },
    );
    const wavBytes = await fs.readFile(wavPath);
    return decodeWav(wavBytes);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function cmdAudit(args) {
  const parsed = parseSubcommandArgs('audit', args, {
    positionals: [{ name: 'scenePath', required: true }],
    options: {
      full: { required: false, type: 'boolean' },
      mp4: { required: false },
      mastering: { required: false, type: 'boolean' },
      'no-mastering': { required: false, type: 'boolean' },
      out: { required: false },
      timings: { required: false },
      layout: { required: false },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const absScenePath = await assertRegularFile(parsed.positionals.scenePath, 'Scene file');
  const sceneDef = await loadSceneLoose(absScenePath);

  const auditNoMastering = parsed.options['no-mastering'] === true;
  const auditMasteringFlag = parsed.options.mastering === true;
  if (auditNoMastering && auditMasteringFlag) {
    throw new CliUsageError('Cannot combine --no-mastering with --mastering');
  }
  const auditMastering = !auditNoMastering;

  let absMp4Path = null;
  if (parsed.options.mp4 !== undefined) {
    absMp4Path = await assertRegularFile(parsed.options.mp4, 'MP4 file');
  }

  const sidecars = await resolveSceneSidecars(absScenePath, {
    timingsPath: parsed.options.timings,
    layoutPath: parsed.options.layout,
    deferNearClip: true,
  });

  if (!parsed.options.full) {
    const report = await runVisualAudit(absScenePath, {
      ...(absMp4Path ? { mp4Path: absMp4Path } : {}),
      layoutSidecar: sidecars.layout,
      timingsSidecar: sidecars.timings,
      contentSidecar: sidecars.content,
      workspaceSidecar: sidecars.workspace,
      designSystemSidecar: sidecars.designSystem,
      cameraSidecar: sidecars.camera,
      motionSidecar: sidecars.motion,
      contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
      graphSidecar: sidecars.graph,
      compositorSidecar: sidecars.compositor,
    });

    if (parsed.options.out !== undefined) {
      const jsonText = `${JSON.stringify(report, null, 2).normalize('NFC')}\n`;
      await writeFileAtomic(parsed.options.out, jsonText);
    }

    if (report.passed) {
      process.stdout.write(
        `Visual audit PASSED (${report.sampledFrames.length} frames, ` +
          `minContrast=${report.metrics?.minContrast}, ` +
          `minNegativeSpace=${report.metrics?.minNegativeSpaceRatio}, ` +
          `maxOverlapPx=${report.metrics?.maxOverlapAreaPx})\n`,
      );
      return 0;
    }

    const errors = Array.isArray(report.violations)
      ? report.violations.filter((v) => v.severity === 'error')
      : [];
    const rules = [...new Set(errors.map((v) => v.rule))].join(', ') || 'audit';
    const summaryLines = errors.slice(0, 10).map(
      (v) => `  - [frame ${v.frame}] rule=${v.rule} nodes=${JSON.stringify(v.nodeIds)} ${JSON.stringify(v.details || {})}`,
    );
    process.stderr.write(
      `Visual audit FAILED (${errors.length} error violation(s): ${rules})\n${summaryLines.join('\n')}\n`,
    );
    return 1;
  }

  // Full 4-auditor QA Suite v2 (`--full`)
  const expectedDurationSec = sceneDef.durationInFrames / sceneDef.fps;
  const timeline = new Timeline({
    fps: sceneDef.fps,
    seed: 1337,
    duration: expectedDurationSec,
  });
  const audioBridge = createTimelineAudioBridge(timeline);
  let registry = null;
  try {
    registry = createDefaultAssetRegistry({ baseUrl: REPO_ROOT });
    await registry.load();
  } catch {
    registry = null;
  }

  const comp = new Composition(sceneDef);
  const compCtx = await comp.setup(sceneDef.props ?? sceneDef.defaultProps ?? {}, {
    timeline,
    audio: audioBridge,
    assets: registry,
    readyOptions: { checkFonts: false, checkMedia: false },
  });
  applySidecarsToScene(compCtx.stage, compCtx.timeline, {
    layout: sidecars.layout,
    timings: sidecars.timings,
    content: sidecars.content,
    workspace: sidecars.workspace,
    designSystem: sidecars.designSystem,
    camera: sidecars.camera,
    motion: sidecars.motion,
    graph: sidecars.graph,
    compositor: sidecars.compositor,
    contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
    skipDynamic: true,
  });
  comp.evaluate(0, compCtx);
  if (sidecars.motion || sidecars.camera || sidecars.graph || sidecars.compositor) {
    evaluateSidecarsAtFrame(compCtx.stage, compCtx.timeline, sidecars, 0, {
      sceneFps: sceneDef.fps,
      comp,
      compCtx,
      applyGraph: applyGraphSidecar,
      applyCompositor: applyCompositorSidecar,
      validate: false,
    });
  }

  let visual;
  try {
    const visualRaw = await runVisualAudit(absScenePath, {
      ...(absMp4Path ? { mp4Path: absMp4Path } : {}),
      layoutSidecar: sidecars.layout,
      timingsSidecar: sidecars.timings,
      contentSidecar: sidecars.content,
      workspaceSidecar: sidecars.workspace,
      designSystemSidecar: sidecars.designSystem,
      cameraSidecar: sidecars.camera,
      motionSidecar: sidecars.motion,
      graphSidecar: sidecars.graph,
      compositorSidecar: sidecars.compositor,
      contentSvgXmlBySrc: sidecars.contentSvgXmlBySrc,
      includeSpatialPan: true,
    });
    visual = {
      auditor: 'visual',
      ...visualRaw,
      errors: Array.isArray(visualRaw.violations)
        ? visualRaw.violations.filter((v) => v.severity === 'error')
        : [],
      warnings: Array.isArray(visualRaw.violations)
        ? visualRaw.violations.filter((v) => v.severity === 'warning')
        : [],
    };
  } catch (visErr) {
    const errItem = {
      frame: 0,
      severity: 'error',
      rule: 'visual-runtime-error',
      nodeIds: [],
      message: nfc(`VisualAudit failed: ${visErr?.message || visErr}`),
      details: { error: visErr?.message || String(visErr) },
    };
    visual = {
      auditor: 'visual',
      passed: false,
      sampledFrames: [],
      violations: [errItem],
      errors: [errItem],
      warnings: [],
      metrics: {},
    };
  }

  const sim = auditSimulations(compCtx.stage);

  const asset = await auditAssets({
    stage: compCtx.stage,
    timeline: compCtx.timeline,
    registry,
    rootDir: REPO_ROOT,
    sceneDir: sceneDef.sceneDir,
    checkDisk: true,
    checkFonts: true,
  });

  let audio;
  if (absMp4Path) {
    const probe = await probeMedia(absMp4Path);
    if (!probe.hasAudio) {
      const graphOnly = auditAudioGraph(compCtx.timeline);
      const errEntry = {
        rule: 'audio-silent-mix',
        severity: 'error',
        message: nfc(`MP4 "${absMp4Path}" contains no audio stream`),
        details: { mp4Path: absMp4Path },
      };
      audio = {
        ...graphOnly,
        passed: false,
        errors: [...graphOnly.errors, errEntry],
        metrics: {
          ...graphOnly.metrics,
          audioSource: 'mp4',
          probeAvSyncDeltaSec: probe.avSyncDelta ?? null,
        },
      };
    } else {
      const decodedMp4Audio = await extractMp4AudioBuffer(absMp4Path);
      const targetDur = Number.isFinite(probe.videoDuration) && probe.videoDuration > 0
        ? probe.videoDuration
        : expectedDurationSec;
      audio = auditAudioMix(decodedMp4Audio, compCtx.timeline, {
        expectedDurationSec: targetDur,
        strictLoudness: auditMastering,
      });
      if (
        Number.isFinite(probe.avSyncDelta)
        && probe.avSyncDelta > 0.10
        && !audio.errors.some((e) => e.rule === 'audio-av-sync-drift')
      ) {
        const driftErr = {
          rule: 'audio-av-sync-drift',
          severity: 'error',
          message: nfc(
            `MP4 video/audio stream duration delta ${probe.avSyncDelta.toFixed(3)}s exceeds 0.100s`,
          ),
          details: {
            videoDuration: probe.videoDuration,
            audioDuration: probe.audioDuration,
            avSyncDelta: probe.avSyncDelta,
          },
        };
        audio = {
          ...audio,
          passed: false,
          errors: [...audio.errors, driftErr],
        };
      }
      audio.metrics = {
        ...audio.metrics,
        audioSource: 'mp4',
        probeAvSyncDeltaSec: probe.avSyncDelta ?? null,
      };
    }
  } else {
    try {
      const sampleBank = new CliSampleBank({
        sampleRate: 48000,
        baseDir: sceneDef.sceneDir,
        fallbackDirs: [REPO_ROOT, path.join(REPO_ROOT, 'assets', 'sfx')],
      });
      const mixer = new OfflineMixer({
        sampleRate: 48000,
        sampleBank,
      });
      const mixed = await mixer.mix(compCtx.timeline, {
        durationSec: expectedDurationSec,
        mastering: auditMastering,
      });
      audio = auditAudioMix(mixed, compCtx.timeline, {
        expectedDurationSec,
        strictLoudness: auditMastering,
      });
      audio.metrics = {
        ...audio.metrics,
        audioSource: 'offline-mixer',
      };
    } catch (mixErr) {
      const graphOnly = auditAudioGraph(compCtx.timeline);
      const mixErrItem = {
        rule: 'audio-mix-error',
        severity: 'error',
        message: nfc(`OfflineMixer failed: ${mixErr?.message || mixErr}`),
        details: { error: mixErr?.message || String(mixErr) },
      };
      audio = {
        ...graphOnly,
        passed: false,
        errors: [...graphOnly.errors, mixErrItem],
        metrics: {
          ...graphOnly.metrics,
          audioSource: 'offline-mixer',
        },
      };
    }
  }

  const fullReport = {
    passed: Boolean(visual.passed && audio.passed && sim.passed && asset.passed),
    scenePath: absScenePath,
    mp4Path: absMp4Path,
    sidecars: {
      layoutApplied: Boolean(sidecars.layout),
      timingsApplied: Boolean(sidecars.timings),
      contentApplied: Boolean(sidecars.content),
      workspaceApplied: Boolean(sidecars.workspace),
      designSystemApplied: Boolean(sidecars.designSystem),
      cameraApplied: Boolean(sidecars.camera),
      motionApplied: Boolean(sidecars.motion),
      graphApplied: Boolean(sidecars.graph),
      compositorApplied: Boolean(sidecars.compositor),
    },
    visual,
    audio,
    sim,
    asset,
  };

  if (parsed.options.out !== undefined) {
    const jsonText = `${JSON.stringify(fullReport, null, 2).normalize('NFC')}\n`;
    await writeFileAtomic(parsed.options.out, jsonText);
  }

  if (fullReport.passed) {
    process.stdout.write(
      `Full QA audit PASSED (` +
        `visual=${visual.sampledFrames.length}f, ` +
        `audio=${Number.isFinite(audio.metrics?.integratedLufs) ? audio.metrics.integratedLufs.toFixed(2) : audio.metrics?.integratedLufs} LUFS, ` +
        `sim=${sim.metrics?.simNodeCount ?? 0} nodes, ` +
        `asset=${asset.metrics?.assetRefsChecked ?? 0} refs)\n`,
    );
    return 0;
  }

  const allErrs = [
    ...visual.errors.map((e) => `[visual] ${e.rule}`),
    ...audio.errors.map((e) => `[audio] ${e.rule}: ${e.message}`),
    ...sim.errors.map((e) => `[sim] ${e.rule}: ${e.message}`),
    ...asset.errors.map((e) => `[asset] ${e.rule}: ${e.message}`),
  ];
  process.stderr.write(
    `Full QA audit FAILED (${allErrs.length} error(s))\n${allErrs.slice(0, 15).map((l) => `  - ${l}`).join('\n')}\n`,
  );
  return 1;
}

async function cmdStoryboard(args) {
  const parsed = parseSubcommandArgs('storyboard', args, {
    positionals: [{ name: 'input', required: true }],
    options: {
      out: { required: true },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const absInput = await assertRegularFile(parsed.positionals.input, 'Input file');
  const absOutput = path.resolve(parsed.options.out);
  const inExt = path.extname(absInput).toLowerCase();
  const outExt = path.extname(absOutput).toLowerCase();

  let outputContent;

  if (inExt === '.excalidraw' && (outExt === '.js' || outExt === '.mjs')) {
    const raw = await fs.readFile(absInput, 'utf8');
    const spec = excalidrawToSceneSpec(raw);
    outputContent = generateSceneModule(spec, { importFrom: INDEX_FILE_URL });
  } else if (inExt === '.json' && outExt === '.excalidraw') {
    const raw = await fs.readFile(absInput, 'utf8');
    const brief = validateDirectorBrief(raw);
    const board = briefToExcalidraw(brief);
    outputContent = `${JSON.stringify(board, null, 2).normalize('NFC')}\n`;
  } else if (inExt === '.json' && (outExt === '.js' || outExt === '.mjs')) {
    const raw = await fs.readFile(absInput, 'utf8');
    const brief = validateDirectorBrief(raw);
    outputContent = briefToSceneModule(brief, { importFrom: INDEX_FILE_URL });
  } else if ((inExt === '.js' || inExt === '.mjs') && outExt === '.excalidraw') {
    const sceneDef = await loadSceneLoose(absInput);
    const timeline = new Timeline({
      fps: sceneDef.fps,
      seed: 1337,
      duration: sceneDef.durationInFrames / sceneDef.fps,
    });
    const audio = createTimelineAudioBridge(timeline);
    const comp = new Composition(sceneDef);
    const compCtx = await comp.setup(sceneDef.props ?? sceneDef.defaultProps ?? {}, {
      timeline,
      audio,
      readyOptions: { checkFonts: false, checkMedia: false },
    });
    comp.evaluate(0, compCtx);
    const board = sceneToExcalidraw(compCtx.stage, compCtx.timeline, {
      frame: 0,
      includeMeta: true,
    });
    outputContent = `${JSON.stringify(board, null, 2).normalize('NFC')}\n`;
  } else {
    throw new CliUsageError(
      `Unsupported storyboard conversion from "${inExt || '(none)'}" to "${outExt || '(none)'}". ` +
        'Supported pairs: .excalidraw -> .js/.mjs, .json -> .excalidraw, .json -> .js/.mjs, .js/.mjs -> .excalidraw.',
    );
  }

  const writtenPath = await writeFileAtomic(absOutput, outputContent);
  process.stdout.write(`Storyboard converted ${absInput} -> ${writtenPath}\n`);
  return 0;
}

async function cmdThumbnail(args) {
  const parsed = parseSubcommandArgs('thumbnail', args, {
    positionals: [{ name: 'scenePath', required: true }],
    options: {
      frame: { required: true },
      out: { required: true },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const frame = parseStrictInt(parsed.options.frame, '--frame');
  const sceneDef = await loadSceneDefinition(parsed.positionals.scenePath);
  if (frame < 0 || frame >= sceneDef.durationInFrames) {
    throw new RangeError(
      `Frame ${frame} is out of bounds [0, ${sceneDef.durationInFrames - 1}] for scene "${sceneDef.scenePath}"`,
    );
  }

  const res = await renderSceneThumbnail(sceneDef.scenePath, {
    frame,
    outPath: parsed.options.out,
  });

  process.stdout.write(
    `Captured thumbnail frame ${res.frame} (${res.width}x${res.height}) -> ${res.outPath}\n`,
  );
  return 0;
}

async function cmdMcp(args) {
  const parsed = parseSubcommandArgs('mcp', args, {
    positionals: [],
    options: {
      url: { required: false },
      'agent-token': { required: false },
      workspace: { required: false },
      registry: { required: false },
    },
  });
  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const forwarded = [];
  if (parsed.options.url !== undefined) forwarded.push('--url', parsed.options.url);
  if (parsed.options['agent-token'] !== undefined) forwarded.push('--agent-token', parsed.options['agent-token']);
  if (parsed.options.workspace !== undefined) forwarded.push('--workspace', parsed.options.workspace);
  if (parsed.options.registry !== undefined) forwarded.push('--registry', parsed.options.registry);
  return await runMcpStdioServer(forwarded);
}

const SUBCOMMANDS = {
  new: cmdNew,
  studio: cmdStudio,
  render: cmdRender,
  audit: cmdAudit,
  storyboard: cmdStoryboard,
  thumbnail: cmdThumbnail,
  mcp: cmdMcp,
};

async function main() {
  const argv = process.argv.slice(2);

  if (argv.length === 0) {
    process.stderr.write(`No command specified.\n\n${USAGE_TEXT}`);
    return 1;
  }

  const first = argv[0];
  if (first === '--help' || first === '-h') {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }
  if (first === 'help') {
    if (argv.length === 1) {
      process.stdout.write(USAGE_TEXT);
      return 0;
    }
    const targetCmd = argv[1];
    if (Object.hasOwn(SUBCOMMANDS, targetCmd)) {
      process.stdout.write(USAGE_TEXT);
      return 0;
    }
    process.stderr.write(`Unknown command "${targetCmd}". Run "fremion --help" for usage.\n`);
    return 1;
  }

  if (first.startsWith('-')) {
    process.stderr.write(`Unknown option "${first}". Run "fremion --help" for usage.\n`);
    return 1;
  }

  const handler = SUBCOMMANDS[first];
  if (!handler) {
    process.stderr.write(`Unknown command "${first}". Run "fremion --help" for usage.\n`);
    return 1;
  }

  return await handler(argv.slice(1));
}

try {
  const exitCode = await main();
  process.exitCode = Number.isInteger(exitCode) ? exitCode : 0;
} catch (err) {
  const message = err?.message ? String(err.message) : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
}
