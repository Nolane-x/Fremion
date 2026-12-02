import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as assertE2e from './lib/assert-e2e.mjs';
import { createBrowserClient } from './lib/cdp-browser.mjs';
import { createCli, createWorkspace, removeWorkspace } from './lib/cli.mjs';
import * as fixtures from './lib/fixtures.mjs';
import { createMediaProbe } from './lib/media-probe.mjs';
import { resolveToolchain } from './lib/toolchain.mjs';

const DEFAULT_E2E_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(DEFAULT_E2E_ROOT, '..', '..');

export function formatHelp() {
  return [
    'Usage: node test/e2e/run-e2e.mjs [options]',
    '',
    'Options:',
    '  --tier <1|2|3|4|all>   Select tier(s) to run (comma-separated allowed, default: all)',
    '  --filter <text>        Case-insensitive substring filter over id, feature, name, file',
    '  --scene <path>         Target scene path (default: scenes/wave1-physics-math/scene.js)',
    '  --report <jsonPath>    Write JSON execution report to path',
    '  --keep-artifacts       Preserve per-run temp directory in os.tmpdir()',
    '  --list                 List matching tests and exit 0 without executing them',
    '  --help, -h             Show this help message and exit 0',
  ].join('\n');
}

function parseTierSpec(raw) {
  if (!raw || typeof raw !== 'string') {
    throw new Error('Missing value for --tier');
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'all') {
    return [1, 2, 3, 4];
  }
  const parts = normalized.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid --tier value "${raw}"`);
  }
  const tiers = [];
  for (const part of parts) {
    if (!['1', '2', '3', '4'].includes(part)) {
      throw new Error(`Invalid tier "${part}" in --tier "${raw}". Expected 1, 2, 3, 4, or all.`);
    }
    const num = Number(part);
    if (!tiers.includes(num)) tiers.push(num);
  }
  tiers.sort((a, b) => a - b);
  return tiers;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    tiers: [1, 2, 3, 4],
    filter: null,
    scene: null,
    report: null,
    keepArtifacts: false,
    list: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--keep-artifacts') {
      opts.keepArtifacts = true;
    } else if (arg === '--tier' || arg.startsWith('--tier=')) {
      const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (val === undefined) throw new Error('Missing value for --tier');
      opts.tiers = parseTierSpec(val);
    } else if (arg === '--filter' || arg.startsWith('--filter=')) {
      const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (val === undefined) throw new Error('Missing value for --filter');
      opts.filter = val;
    } else if (arg === '--scene' || arg.startsWith('--scene=')) {
      const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (val === undefined) throw new Error('Missing value for --scene');
      opts.scene = val;
    } else if (arg === '--report' || arg.startsWith('--report=')) {
      const val = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (val === undefined) throw new Error('Missing value for --report');
      opts.report = val;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return opts;
}

function sanitizeSegment(str) {
  return String(str).replace(/[^a-zA-Z0-9._-]+/g, '_');
}

function shortHash(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex').slice(0, 8);
}

export async function discoverTests(e2eRoot = DEFAULT_E2E_ROOT, { tiers = [1, 2, 3, 4] } = {}) {
  const discovered = [];
  const seenIds = new Set();

  for (const dirTier of tiers) {
    const tierDir = path.join(e2eRoot, `tier${dirTier}`);
    let entries;
    try {
      entries = await fs.readdir(tierDir, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      throw err;
    }

    const files = entries
      .filter((e) => e.isFile() && e.name.endsWith('.e2e.mjs'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of files) {
      const fullPath = path.join(tierDir, fileName);
      const mod = await import(pathToFileURL(fullPath).href);
      if (!Array.isArray(mod.tests)) {
        throw new Error(`Test module "${fullPath}" must export an array named "tests"`);
      }

      for (let idx = 0; idx < mod.tests.length; idx++) {
        const t = mod.tests[idx];
        if (!t || typeof t !== 'object') {
          throw new Error(`Invalid test entry at index ${idx} in "${fullPath}"`);
        }
        if (typeof t.id !== 'string' || !t.id.trim()) {
          throw new Error(`Missing test.id at index ${idx} in "${fullPath}"`);
        }
        if (t.tier !== dirTier) {
          throw new Error(
            `Test "${t.id}" in "${fullPath}" has tier=${t.tier}, expected tier=${dirTier}`,
          );
        }
        if (typeof t.feature !== 'string' || !t.feature.trim()) {
          throw new Error(`Missing test.feature for "${t.id}" in "${fullPath}"`);
        }
        if (typeof t.name !== 'string' || !t.name.trim()) {
          throw new Error(`Missing test.name for "${t.id}" in "${fullPath}"`);
        }
        if (typeof t.run !== 'function') {
          throw new Error(`Missing run(ctx) function for "${t.id}" in "${fullPath}"`);
        }
        if (seenIds.has(t.id)) {
          throw new Error(`Duplicate E2E test id "${t.id}" found in "${fullPath}"`);
        }
        seenIds.add(t.id);

        discovered.push({
          id: t.id,
          tier: t.tier,
          feature: t.feature,
          name: t.name,
          timeoutMs: t.timeoutMs ?? 60_000,
          file: fullPath,
          run: t.run,
        });
      }
    }
  }

  return discovered;
}

function filterTests(tests, filterText) {
  if (!filterText) return tests;
  const needle = filterText.toLowerCase();
  return tests.filter((t) =>
    `${t.id} ${t.feature} ${t.name} ${t.file}`.toLowerCase().includes(needle),
  );
}

async function runWithTimeout(fn, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Test "${label}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runSuite(options = {}) {
  const e2eRoot = options.e2eRoot ?? DEFAULT_E2E_ROOT;
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const tiers = options.tiers ?? [1, 2, 3, 4];
  const filter = options.filter ?? null;
  const keepArtifacts = Boolean(options.keepArtifacts);
  const reportPath = options.report ? path.resolve(process.cwd(), options.report) : null;
  const targetScenePath = options.scene
    ? path.resolve(process.cwd(), options.scene)
    : path.resolve(repoRoot, 'scenes', 'wave1-physics-math', 'scene.js');
  const stdoutWrite = options.stdout ?? ((line) => console.log(line));
  const stderrWrite = options.stderr ?? ((line) => console.error(line));

  const allDiscovered = await discoverTests(e2eRoot, { tiers });
  const selectedTests = filterTests(allDiscovered, filter);

  const startedAt = new Date().toISOString();
  const suiteStartMs = Date.now();
  const toolchain = await resolveToolchain();

  const results = [];
  let passed = 0;
  let failed = 0;
  let runTempDir = null;

  if (selectedTests.length === 0) {
    const finishedAt = new Date().toISOString();
    const report = {
      startedAt,
      finishedAt,
      durationMs: Date.now() - suiteStartMs,
      toolchain,
      summary: { total: 0, passed: 0, failed: 0 },
      results: [],
      error: 'Zero E2E tests matched selection; failing loudly.',
    };
    if (reportPath) {
      await fs.mkdir(path.dirname(reportPath), { recursive: true });
      await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    }
    stderrWrite(
      `[e2e] FAIL: 0 tests matched (tiers=${tiers.join(',')}${filter ? `, filter="${filter}"` : ''}, e2eRoot="${e2eRoot}").`,
    );
    return { exitCode: 1, report };
  }

  const cli = createCli(repoRoot);
  const mediaProbe = createMediaProbe(toolchain);
  const browser = createBrowserClient(toolchain);

  runTempDir = await createWorkspace('fremion-e2e-');

  try {
    for (let idx = 0; idx < selectedTests.length; idx++) {
      const testCase = selectedTests[idx];
      const dirName = `${String(idx).padStart(3, '0')}-${sanitizeSegment(testCase.id)}-${shortHash(testCase.id)}`;
      const testTempDir = path.join(runTempDir, dirName);
      await fs.mkdir(testTempDir, { recursive: true });

      const ctx = {
        repoRoot,
        tempDir: testTempDir,
        runTempDir,
        toolchain,
        cli,
        mediaProbe,
        browser,
        fixtures,
        assert: assertE2e,
        targetScenePath,
        keepArtifacts,
      };

      const testStart = Date.now();
      try {
        await runWithTimeout(() => testCase.run(ctx), testCase.timeoutMs, testCase.id);
        const durationMs = Date.now() - testStart;
        passed += 1;
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          feature: testCase.feature,
          name: testCase.name,
          status: 'passed',
          durationMs,
        });
        stdoutWrite(`[PASS] [T${testCase.tier}][${testCase.feature}] ${testCase.id} — ${testCase.name} (${durationMs}ms)`);
      } catch (err) {
        const durationMs = Date.now() - testStart;
        failed += 1;
        const message = err instanceof Error ? err.stack || err.message : String(err);
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          feature: testCase.feature,
          name: testCase.name,
          status: 'failed',
          durationMs,
          error: err instanceof Error ? err.message : String(err),
        });
        stderrWrite(`[FAIL] [T${testCase.tier}][${testCase.feature}] ${testCase.id} — ${testCase.name} (${durationMs}ms)\n${message}`);
      }
    }
  } finally {
    if (runTempDir && !keepArtifacts) {
      try {
        await removeWorkspace(runTempDir);
      } catch (cleanupErr) {
        stderrWrite(
          `[e2e] WARN: failed to remove temp workspace "${runTempDir}": ${cleanupErr?.message || cleanupErr}`,
        );
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const report = {
    startedAt,
    finishedAt,
    durationMs: Date.now() - suiteStartMs,
    toolchain,
    summary: {
      total: selectedTests.length,
      passed,
      failed,
    },
    results,
    ...(keepArtifacts && runTempDir ? { tempDir: runTempDir } : {}),
  };

  if (reportPath) {
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  }

  stdoutWrite(
    `[e2e] Summary: ${passed}/${selectedTests.length} passed, ${failed} failed (${report.durationMs}ms).`,
  );
  if (keepArtifacts && runTempDir) {
    stdoutWrite(`[e2e] Preserved artifacts at: ${runTempDir}`);
  }

  return {
    exitCode: failed === 0 && selectedTests.length > 0 ? 0 : 1,
    report,
  };
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const stdoutWrite = opts.stdout ?? ((line) => console.log(line));
  const stderrWrite = opts.stderr ?? ((line) => console.error(line));

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    stderrWrite(`[e2e] ${err instanceof Error ? err.message : String(err)}`);
    stderrWrite(formatHelp());
    return 2;
  }

  if (parsed.help) {
    stdoutWrite(formatHelp());
    return 0;
  }

  if (parsed.list) {
    const e2eRoot = opts.e2eRoot ?? DEFAULT_E2E_ROOT;
    const allDiscovered = await discoverTests(e2eRoot, { tiers: parsed.tiers });
    const matched = filterTests(allDiscovered, parsed.filter);
    for (const t of matched) {
      stdoutWrite(`[T${t.tier}][${t.feature}] ${t.id} — ${t.name}`);
    }
    stdoutWrite(`[e2e] Listed ${matched.length} test(s).`);
    return 0;
  }

  const { exitCode } = await runSuite({
    ...parsed,
    ...opts,
  });
  return exitCode;
}

const isMain = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;

if (isMain && !process.env.NODE_TEST_CONTEXT) {
  const code = await main();
  process.exitCode = code;
}
