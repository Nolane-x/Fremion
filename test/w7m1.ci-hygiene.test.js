import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  getLinuxCiSandboxFlags as getCdpSandboxFlags,
  getChromeDiscoveryCandidates as getCdpDiscoveryCandidates,
} from '../src/render/cdp-client.js';
import {
  getLinuxCiSandboxFlags as getAuditorSandboxFlags,
  getChromeDiscoveryCandidates as getAuditorDiscoveryCandidates,
} from '../src/qa/visual-auditor.js';
import { getLinuxCiSandboxFlags as getDesktopSandboxFlags } from '../src/studio/desktop-launcher.js';
import { getLinuxCiSandboxFlags as getE2eSandboxFlags } from './e2e/lib/cdp-browser.mjs';
import { resolveToolchain } from './e2e/lib/toolchain.mjs';
import {
  verifyAssetManifestDisk,
  verifyFontVietnameseNfcCoverage,
} from '../src/assets/manifest-verifier.js';
import { createDefaultAssetRegistry } from '../src/core/asset-registry.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function extractWorkflowTestFiles(ciYaml, stepMarker) {
  const lines = ciYaml.split(/\r?\n/);
  const startLineIdx = lines.findIndex((line) => line.includes(stepMarker));
  assert.ok(startLineIdx !== -1, `Could not locate CI step "${stepMarker}"`);

  const stepLine = lines[startLineIdx];
  const stepIndent = (stepLine.match(/^(\s*)/)?.[1] ?? '').length;
  const collected = [stepLine];

  for (let i = startLineIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      collected.push(line);
      continue;
    }
    const indent = (line.match(/^(\s*)/)?.[1] ?? '').length;
    // Stop when reaching the next step at the same/shallower indent or a new job header
    if (indent <= stepIndent && /^\s*(?:-\s+name:|[A-Za-z0-9_-]+:\s*$)/.test(line)) {
      break;
    }
    collected.push(line);
  }

  const block = collected.join('\n');
  const matches = block.match(/test\/[A-Za-z0-9._-]+\.test\.js/g) ?? [];
  return [...new Set(matches)];
}

function extractNodeHeredocBlocks(ciYaml) {
  const blocks = [];
  const lines = ciYaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/node\s+--input-type=module\s+-\s+<<'EOF'/.test(lines[i])) {
      const baseIndent = (lines[i].match(/^(\s*)/)?.[1] ?? '').length;
      const body = [];
      let closed = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j] === ' '.repeat(baseIndent) + 'EOF') {
          i = j;
          closed = true;
          break;
        }
        body.push(lines[j].startsWith(' '.repeat(baseIndent)) ? lines[j].slice(baseIndent) : lines[j]);
      }
      assert.equal(closed, true, 'Unclosed node heredoc block in .github/workflows/ci.yml');
      blocks.push(body.join('\n'));
    }
  }
  return blocks;
}

test('W7-M1: .gitattributes enforces LF text policy and binary overrides after assets/**', async () => {
  const gitattrsPath = path.join(REPO_ROOT, '.gitattributes');
  const raw = await fs.readFile(gitattrsPath, 'utf8');

  assert.equal(raw.includes('\r\n'), false, '.gitattributes itself must use LF line endings');

  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assert.ok(lines.includes('* text=auto eol=lf'), 'Must enforce * text=auto eol=lf');

  const assetsIdx = lines.indexOf('assets/** text=auto eol=lf');
  assert.ok(assetsIdx !== -1, 'Must explicitly enforce assets/** text=auto eol=lf');

  const requiredTextExts = [
    '*.js', '*.mjs', '*.cjs', '*.json', '*.geojson', '*.topojson',
    '*.svg', '*.css', '*.html', '*.md', '*.yml', '*.yaml', '*.cs', '*.sh', '*.vtt',
  ];
  for (const ext of requiredTextExts) {
    assert.ok(lines.includes(`${ext} text eol=lf`), `Missing LF text rule for ${ext}`);
  }

  const requiredBinaryExts = [
    '*.woff2', '*.woff', '*.ttf', '*.png', '*.jpg', '*.jpeg',
    '*.webp', '*.wav', '*.mp3', '*.ogg', '*.mp4', '*.ico', '*.exe',
  ];
  for (const ext of requiredBinaryExts) {
    const idx = lines.indexOf(`${ext} binary`);
    assert.ok(idx !== -1, `Missing binary rule for ${ext}`);
    assert.ok(
      idx > assetsIdx,
      `Binary rule "${ext} binary" (line ${idx}) must appear after "assets/** text=auto eol=lf" (line ${assetsIdx})`,
    );
  }
});

test('W7-M1: .github/workflows/ci.yml defines 3 cross-OS jobs, modern actions, clean Georgia gate, and pure-Node test list', async () => {
  const ciPath = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
  const ciYaml = await fs.readFile(ciPath, 'utf8');

  // Official Node 24-compatible actions (zero deprecated @v4), least-privilege permissions, and job timeouts
  assert.match(ciYaml, /uses:\s*actions\/checkout@v7\b/);
  assert.match(ciYaml, /uses:\s*actions\/setup-node@v7\b/);
  assert.equal(/actions\/(?:checkout|setup-node)@v[1-4]\b/.test(ciYaml), false, 'Must not pin deprecated Node 20 action versions');
  assert.match(ciYaml, /^permissions:\s*\n\s{2}contents:\s*read\b/m, 'ci.yml must declare top-level permissions: contents: read');
  assert.match(
    ciYaml,
    /^\s{2}unit-matrix:\n(?:\s{4}.*\n)*?\s{4}timeout-minutes:\s*15\b/m,
    'unit-matrix must declare timeout-minutes: 15',
  );
  assert.match(
    ciYaml,
    /^\s{2}linux-integration:\n(?:\s{4}.*\n)*?\s{4}timeout-minutes:\s*25\b/m,
    'linux-integration must declare timeout-minutes: 25',
  );
  assert.match(
    ciYaml,
    /^\s{2}windows-desktop:\n(?:\s{4}.*\n)*?\s{4}timeout-minutes:\s*20\b/m,
    'windows-desktop must declare timeout-minutes: 20',
  );

  // All 3 jobs present with expected OS & Node matrix
  assert.match(ciYaml, /^\s{2}unit-matrix:/m);
  assert.match(ciYaml, /^\s{2}linux-integration:/m);
  assert.match(ciYaml, /^\s{2}windows-desktop:/m);
  assert.match(ciYaml, /os:\s*ubuntu-latest\s*\n\s*node-version:\s*22/);
  assert.match(ciYaml, /os:\s*ubuntu-latest\s*\n\s*node-version:\s*24/);
  assert.match(ciYaml, /os:\s*windows-latest\s*\n\s*node-version:\s*22/);
  assert.match(ciYaml, /os:\s*macos-latest\s*\n\s*node-version:\s*22/);

  // No stale axes.js / text-node.js Georgia exemptions
  assert.equal(ciYaml.includes("endsWith('axes.js')"), false, 'Must remove stale axes.js exemption');
  assert.equal(ciYaml.includes("endsWith('text-node.js')"), false, 'Must remove stale text-node.js exemption');

  // Syntax check covers scripts/ alongside src/, bin/, scenes/, test/
  assert.match(ciYaml, /\['src',\s*'bin',\s*'scenes',\s*'scripts',\s*'test'\]/);

  // Static checks enforce browser-safe src/index.js (with isBuiltin + bare specifier check), allowlisted validators, and zero personal path leaks
  assert.match(ciYaml, /import\s*\{\s*isBuiltin\s*\}\s*from\s*'node:module'/);
  assert.match(ciYaml, /isBuiltin\(spec\)/);
  assert.match(ciYaml, /src\/assets\/manifest-verifier\.js/);
  assert.match(ciYaml, /src\/qa\/asset-auditor\.js/);
  assert.match(ciYaml, /verifyAssetManifestDisk/);
  assert.match(ciYaml, /verifyFontVietnameseNfcCoverage/);
  assert.match(ciYaml, /verifyAll/);

  // Unit-matrix pure-Node test list must exist on disk and contain ZERO Chrome/CDP/FFmpeg/Desktop tests
  const unitTests = extractWorkflowTestFiles(ciYaml, 'Run pure-Node unit tests');
  assert.ok(unitTests.length >= 45, `Expected >= 45 pure-Node unit test files in unit-matrix, found ${unitTests.length}`);
  assert.ok(unitTests.includes('test/w7m1.ci-hygiene.test.js'), 'unit-matrix must run test/w7m1.ci-hygiene.test.js');
  assert.equal(
    unitTests.includes('test/w5m4.assets-cartography.test.js'),
    false,
    'unit-matrix must NOT run Chrome-dependent test/w5m4.assets-cartography.test.js',
  );

  const forbiddenInPureNode = [
    /\bwithPage\b/,
    /\blaunchCdpBrowser\b/,
    /\bwithCdpBrowser\b/,
    /\blaunchBrowser\b/,
    /\brunVisualAudit\s*\(/,
    /\brenderScene(?:ToMp4|Thumbnail|Chunked)?\s*\(/,
    /\bdiscoverFfmpegBinary\b/,
    /\bdiscoverFfprobeBinary\b/,
    /\bprobeMedia\s*\(/,
    /\bnew\s+SampleBank\b/,
    /\bscanSampleDir\s*\(/,
    /\bstartStudioServer\s*\(/,
    /\blaunchDesktopStudio\s*\(/,
    /\bresolveToolchain\s*\(/,
  ];

  for (const relTest of unitTests) {
    const absTest = path.join(REPO_ROOT, relTest);
    const code = await fs.readFile(absTest, 'utf8');
    if (relTest === 'test/w7m1.ci-hygiene.test.js') continue;
    for (const pattern of forbiddenInPureNode) {
      assert.equal(
        pattern.test(code),
        false,
        `Pure-Node CI test ${relTest} must not require Chrome/FFmpeg/Studio (matched ${pattern})`,
      );
    }
  }

  // Linux integration job runs Chrome/FFmpeg integration suites with CI=true, --test-concurrency=2, pipefail-safe version checks, and zero overlap with unit-matrix
  const integrationTests = extractWorkflowTestFiles(ciYaml, 'Run Chrome/FFmpeg integration tests');
  assert.ok(integrationTests.length >= 6, `Expected >= 6 integration test files, found ${integrationTests.length}`);
  for (const requiredInt of [
    'test/w5m4.assets-cartography.test.js',
    'test/w6m1.render-resilience.test.js',
    'test/w6m3.character-kinematics.test.js',
    'test/w6m4.pose-action-library.test.js',
    'test/w6m5.studio-v4.test.js',
    'test/studio.v3.test.js',
  ]) {
    assert.ok(integrationTests.includes(requiredInt), `linux-integration missing ${requiredInt}`);
  }
  assert.equal(
    integrationTests.includes('test/primitives.geo-map-2d.test.js'),
    false,
    'linux-integration must not duplicate pure-Node test/primitives.geo-map-2d.test.js already in unit-matrix',
  );
  const unitSet = new Set(unitTests);
  for (const relTest of integrationTests) {
    await fs.access(path.join(REPO_ROOT, relTest));
    assert.equal(unitSet.has(relTest), false, `Integration test ${relTest} must not be duplicated in unit-matrix`);
  }
  assert.match(ciYaml, /CI:\s*['"]?true['"]?/);
  assert.match(ciYaml, /--test-concurrency=2/);
  assert.match(ciYaml, /DEBIAN_FRONTEND=noninteractive\s+apt-get\s+install\s+-y\s+--no-install-recommends\s+ffmpeg/);
  assert.match(ciYaml, /command\s+-v\s+microsoft-edge/);
  assert.match(ciYaml, /google-chrome-stable_current_amd64\.deb/);
  assert.match(ciYaml, /echo\s+"FREMION_CHROME_PATH=\$CHROME_BIN"\s*>>\s*"\$GITHUB_ENV"/);
  assert.match(ciYaml, /ffmpeg\s+-version\s*\|\s*awk\s+'NR==1'/);
  assert.match(ciYaml, /ffprobe\s+-version\s*\|\s*awk\s+'NR==1'/);
  assert.equal(/\|\s*head\s+-n\s+1\b/.test(ciYaml), false, 'ci.yml must not pipe into head -n 1 under bash -eo pipefail');

  // Windows desktop job builds < 200 KB exe and runs w6m2.desktop-studio.test.js
  assert.match(ciYaml, /npm run build:studio-exe/);
  assert.match(ciYaml, /204800/);
  assert.match(ciYaml, /node --test test\/w6m2\.desktop-studio\.test\.js/);

  // Privacy scan covers root docs/config, assets/manifest.json, and test/
  assert.match(ciYaml, /'README\.md'/);
  assert.match(ciYaml, /'assets\/manifest\.json'/);
  assert.match(ciYaml, /walk\('test'/);

  // Indent-aware extractor must not truncate on step-level env:/with: blocks before run:
  const syntheticYaml = [
    'jobs:',
    '  sample:',
    '    steps:',
    '      - name: Run synthetic tests',
    '        env:',
    '          CI: true',
    '        run: |',
    '          node --test test/alpha.test.js test/beta.test.js',
    '      - name: Next step',
    '        run: node --test test/gamma.test.js',
  ].join('\n');
  assert.deepEqual(
    extractWorkflowTestFiles(syntheticYaml, 'Run synthetic tests'),
    ['test/alpha.test.js', 'test/beta.test.js'],
  );

  // Every embedded Node ESM heredoc in ci.yml must compile cleanly under node --check
  const heredocs = extractNodeHeredocBlocks(ciYaml);
  assert.ok(heredocs.length >= 4, `Expected >= 4 embedded Node ESM heredocs in ci.yml, found ${heredocs.length}`);
  assert.throws(
    () => extractNodeHeredocBlocks([
      '        run: |',
      "          node --input-type=module - <<'EOF'",
      '          console.log(1);',
      '            EOF',
    ].join('\n')),
    /Unclosed node heredoc block/,
    'extractNodeHeredocBlocks must reject misaligned EOF terminator',
  );
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-ci-heredoc-'));
  try {
    for (let idx = 0; idx < heredocs.length; idx++) {
      const scriptPath = path.join(tmpDir, `heredoc-${idx}.mjs`);
      await fs.writeFile(scriptPath, heredocs[idx], 'utf8');
      execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // Test the EXACT FONT_FAMILY_GEORGIA_RE and PERSONAL_WIN_USER_PATH_RE from ci.yml against bypass vectors
  const georgiaReMatch = ciYaml.match(/const FONT_FAMILY_GEORGIA_RE = (\/.+\/[a-z]*);/);
  assert.ok(georgiaReMatch, 'Could not extract FONT_FAMILY_GEORGIA_RE from ci.yml');
  const georgiaReLiteral = georgiaReMatch[1];
  const lastSlashG = georgiaReLiteral.lastIndexOf('/');
  const ciGeorgiaRe = new RegExp(georgiaReLiteral.slice(1, lastSlashG), georgiaReLiteral.slice(lastSlashG + 1));

  for (const bypassSample of [
    "font-family: 'Be Vietnam Pro', Georgia, serif;",
    "font-family:\n  'Be Vietnam Pro',\n  Georgia;",
    "fontFamily: 'Georgia'",
    'fontFamily = "Georgia"',
    "ctx.font = '24px Georgia'",
    "style='font: italic 16px/1.5 Georgia'",
    "'Georgia, Times'",
  ]) {
    assert.equal(
      ciGeorgiaRe.test(bypassSample),
      true,
      `ci.yml FONT_FAMILY_GEORGIA_RE must reject Georgia declaration: ${JSON.stringify(bypassSample)}`,
    );
  }

  // Allowlisted negative validators must pass FONT_FAMILY_GEORGIA_RE cleanly (preserving hasGeorgia contract)
  for (const allowlisted of ['src/assets/manifest-verifier.js', 'src/qa/asset-auditor.js']) {
    const src = await fs.readFile(path.join(REPO_ROOT, allowlisted), 'utf8');
    assert.equal(
      ciGeorgiaRe.test(src),
      false,
      `Allowlisted validator ${allowlisted} must not trigger FONT_FAMILY_GEORGIA_RE`,
    );
  }

  const privacyReMatch = ciYaml.match(/const PERSONAL_WIN_USER_PATH_RE = (\/.+\/[a-z]*);/);
  assert.ok(privacyReMatch, 'Could not extract PERSONAL_WIN_USER_PATH_RE from ci.yml');
  const privacyReLiteral = privacyReMatch[1];
  const lastSlashP = privacyReLiteral.lastIndexOf('/');
  const ciPrivacyRe = new RegExp(privacyReLiteral.slice(1, lastSlashP), privacyReLiteral.slice(lastSlashP + 1));

  for (const leakSample of [
    ['C:', 'Users', 'alice', 'repo'].join('\\'),
    ['C:', 'Users', 'bob', 'repo'].join('/'),
    ['D:', 'Users', 'dev-01'].join('\\\\'),
  ]) {
    assert.equal(ciPrivacyRe.test(leakSample), true, `ci.yml PERSONAL_WIN_USER_PATH_RE must detect ${leakSample}`);
  }

  const posixPrivacyReMatch = ciYaml.match(/const PERSONAL_POSIX_USER_PATH_RE = (\/.+\/[a-z]*);/);
  assert.ok(posixPrivacyReMatch, 'Could not extract PERSONAL_POSIX_USER_PATH_RE from ci.yml');
  const posixPrivacyReLiteral = posixPrivacyReMatch[1];
  const lastSlashPosix = posixPrivacyReLiteral.lastIndexOf('/');
  const ciPosixPrivacyRe = new RegExp(
    posixPrivacyReLiteral.slice(1, lastSlashPosix),
    posixPrivacyReLiteral.slice(lastSlashPosix + 1),
  );
  for (const posixSample of [
    ['', 'Users', 'alice', 'repo'].join('/'),
    ['', 'home', 'bob', 'video-engine'].join('/'),
  ]) {
    assert.equal(ciPosixPrivacyRe.test(posixSample), true, `ci.yml PERSONAL_POSIX_USER_PATH_RE must detect ${posixSample}`);
  }
  assert.equal(
    ciPosixPrivacyRe.test(['https://example.com', 'Users', 'alice', 'profile'].join('/')),
    false,
    'ci.yml PERSONAL_POSIX_USER_PATH_RE must not falsely flag HTTP URL paths',
  );

  // Test the EXACT extractStaticModuleSpecifiers from ci.yml against ESM bypass & false-positive vectors
  const extractorStart = ciYaml.indexOf('const REGEX_PRECEDING_KEYWORDS');
  const extractorEnd = ciYaml.indexOf('function toPosix');
  assert.ok(extractorStart !== -1 && extractorEnd > extractorStart, 'Could not extract static import parser from ci.yml');
  const extractorBody = ciYaml.slice(extractorStart, extractorEnd).replace(/^ {10}/gm, '');
  const ciExtractSpecifiers = new Function('src', `${extractorBody}\nreturn extractStaticModuleSpecifiers(src);`);

  for (const [label, sample, expected] of [
    ['two imports on one line', "import a from './a.js'; import fs from 'node:fs';", ['./a.js', 'node:fs']],
    ['no-space side-effect import', "import'node:fs';", ['node:fs']],
    ['no-space named import', "import{readFileSync}from'node:fs';", ['node:fs']],
    ['no-space export star', "export*from'node:fs';", ['node:fs']],
    ['no-space export named', "export{foo}from'node:fs';", ['node:fs']],
    ['ES2022 string export name', "export { 'default' as foo } from 'node:fs';", ['node:fs']],
    ['if-condition regex with backtick', "if (x) /[`]/g.test(s);\nimport fs from 'node:fs';", ['node:fs']],
    ['while-condition regex with backtick', "while (x) /[`]/g.test(s);\nimport fs from 'node:fs';", ['node:fs']],
    ['multiline string continuation', "const s = 'hello \\\nimport x from \"./nonexistent.js\"';", []],
    ['class field from + string method', "export class A {\n  from\n  'bar'() {}\n}", []],
    ['template literal module snippet', 'const html = `<script type="module">\nimport x from "./fake.js";\n</script>`;', []],
    ['dynamic import allowed', "const fs = await import('node:fs');", []],
    ['import.meta allowed', 'const u = import.meta.url;', []],
  ]) {
    assert.deepEqual(
      ciExtractSpecifiers(sample),
      expected,
      `ci.yml extractStaticModuleSpecifiers failed case "${label}"`,
    );
  }
});

test('W7-M1: All 4 Chrome launchers enforce opt-in Linux CI sandbox flags strictly on Linux CI / FREMION_CHROME_NO_SANDBOX=1', async () => {
  const helpers = [
    { name: 'src/render/cdp-client.js', fn: getCdpSandboxFlags },
    { name: 'src/qa/visual-auditor.js', fn: getAuditorSandboxFlags },
    { name: 'test/e2e/lib/cdp-browser.mjs', fn: getE2eSandboxFlags },
    { name: 'src/studio/desktop-launcher.js', fn: getDesktopSandboxFlags },
  ];

  const expectedFlags = ['--no-sandbox', '--disable-dev-shm-usage'];

  for (const { name, fn } of helpers) {
    assert.equal(typeof fn, 'function', `${name} must export getLinuxCiSandboxFlags`);

    // Enabled cases (Linux only)
    assert.deepEqual(fn({ platform: 'linux', env: { CI: 'true' } }), expectedFlags, `${name}: linux + CI=true`);
    assert.deepEqual(
      fn({ platform: 'linux', env: { FREMION_CHROME_NO_SANDBOX: '1' } }),
      expectedFlags,
      `${name}: linux + FREMION_CHROME_NO_SANDBOX=1`,
    );
    assert.deepEqual(
      fn({ platform: 'linux', env: { CI: 'true', FREMION_CHROME_NO_SANDBOX: '1' } }),
      expectedFlags,
      `${name}: linux + both env vars (no duplicates)`,
    );

    // Disabled cases on Linux (strict matching)
    assert.deepEqual(fn({ platform: 'linux', env: {} }), [], `${name}: linux + empty env`);
    assert.deepEqual(fn({ platform: 'linux', env: { CI: 'false' } }), [], `${name}: linux + CI=false`);
    assert.deepEqual(fn({ platform: 'linux', env: { CI: '1' } }), [], `${name}: linux + CI=1`);
    assert.deepEqual(fn({ platform: 'linux', env: { FREMION_CHROME_NO_SANDBOX: '0' } }), [], `${name}: linux + NO_SANDBOX=0`);
    assert.deepEqual(fn({ platform: 'linux', env: { FREMION_CHROME_NO_SANDBOX: 'true' } }), [], `${name}: linux + NO_SANDBOX=true`);
    assert.deepEqual(fn({ platform: 'linux', env: undefined }), [], `${name}: linux + undefined env`);
    assert.deepEqual(fn({ platform: 'linux', env: null }), [], `${name}: linux + null env`);
    assert.equal(Array.isArray(fn(null)), true, `${name}: null options must not throw`);

    // Disabled on non-Linux platforms even when CI=true and FREMION_CHROME_NO_SANDBOX=1
    for (const platform of ['win32', 'darwin', 'freebsd']) {
      assert.deepEqual(
        fn({ platform, env: { CI: 'true', FREMION_CHROME_NO_SANDBOX: '1' } }),
        [],
        `${name}: ${platform} must never emit Linux sandbox flags`,
      );
    }

    // Verify launcher source actually wires getLinuxCiSandboxFlags() into launchArgs
    const src = await fs.readFile(path.join(REPO_ROOT, name), 'utf8');
    assert.match(
      src,
      /\.\.\.getLinuxCiSandboxFlags\(\)/,
      `${name} must spread ...getLinuxCiSandboxFlags() into launchArgs`,
    );
  }

  // Verify browser-safe visual-auditor helpers survive globalThis.process = null without throwing
  const nullProcessOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      [
        "import { getLinuxCiSandboxFlags, getChromeDiscoveryCandidates } from './src/qa/visual-auditor.js';",
        'globalThis.process = null;',
        'const flags = getLinuxCiSandboxFlags();',
        'const cands = getChromeDiscoveryCandidates();',
        'console.log(JSON.stringify({ flags, hasStd: Array.isArray(cands.standardCandidates) && cands.standardCandidates.length > 0 }));',
      ].join(' '),
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(nullProcessOut.trim()), { flags: [], hasStd: true });
});

test('W7-M1: All 3 browser discovery helpers support google-chrome-stable (Linux) and Edge/Chromium (macOS)', async () => {
  for (const [name, fn] of [
    ['src/render/cdp-client.js', getCdpDiscoveryCandidates],
    ['src/qa/visual-auditor.js', getAuditorDiscoveryCandidates],
  ]) {
    const linux = fn({ platform: 'linux', env: {} });
    assert.ok(linux.pathNames.includes('google-chrome-stable'), `${name}: Linux PATH names missing google-chrome-stable`);
    assert.ok(
      linux.standardCandidates.includes('/usr/bin/google-chrome-stable'),
      `${name}: Linux standard paths missing /usr/bin/google-chrome-stable`,
    );
    assert.ok(
      linux.standardCandidates.includes('/snap/bin/chromium'),
      `${name}: Linux standard paths missing /snap/bin/chromium`,
    );

    const darwin = fn({ platform: 'darwin', env: {} });
    assert.ok(
      darwin.standardCandidates.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      `${name}: macOS missing Google Chrome.app`,
    );
    assert.ok(
      darwin.standardCandidates.includes('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
      `${name}: macOS missing Microsoft Edge.app`,
    );
    assert.ok(
      darwin.standardCandidates.includes('/Applications/Chromium.app/Contents/MacOS/Chromium'),
      `${name}: macOS missing Chromium.app`,
    );
    assert.ok(
      darwin.standardCandidates.indexOf('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
        < darwin.standardCandidates.indexOf('/usr/bin/google-chrome'),
      `${name}: macOS /Applications bundles should precede Linux /usr/bin paths on darwin`,
    );

    const win = fn({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\LocalApp' } });
    assert.ok(win.pathNames.includes('chrome.exe'));
    assert.ok(win.pathNames.includes('msedge.exe'));
    assert.ok(win.standardCandidates.includes('C:\\LocalApp\\Google\\Chrome\\Application\\chrome.exe'));
    assert.ok(win.standardCandidates.includes('C:\\LocalApp\\Microsoft\\Edge\\Application\\msedge.exe'));

    const winCaseVariant = fn({ platform: 'win32', env: { LocalAppData: 'C:\\CaseLocal\\' } });
    assert.ok(
      winCaseVariant.standardCandidates.includes('C:\\CaseLocal\\Google\\Chrome\\Application\\chrome.exe'),
      `${name}: win32 discovery must handle case-variant LocalAppData`,
    );
    assert.ok(
      winCaseVariant.standardCandidates.includes('C:\\CaseLocal\\Microsoft\\Edge\\Application\\msedge.exe'),
      `${name}: win32 discovery must handle case-variant LocalAppData for Edge`,
    );
    assert.ok(Array.isArray(fn(null).standardCandidates), `${name}: null options must not throw`);
  }

  // Test test/e2e/lib/toolchain.mjs resolveToolchain() with mocked fs/exec (zero Chrome spawning)
  const makeMockFs = (existingPaths) => async (p) => {
    if (!existingPaths.has(p)) {
      const err = new Error(`ENOENT: ${p}`);
      err.code = 'ENOENT';
      throw err;
    }
  };
  const mockExec = async (bin) => ({ stdout: `MockBrowser 130.0 (${bin})\n`, stderr: '' });

  // 1. Linux PATH google-chrome-stable
  const tcLinuxPath = await resolveToolchain({
    platform: 'linux',
    env: { PATH: '/opt/browsers:/usr/local/bin' },
    accessFn: makeMockFs(new Set(['/opt/browsers/google-chrome-stable'])),
    execFn: mockExec,
  });
  assert.equal(tcLinuxPath.browser.ok, true);
  assert.equal(tcLinuxPath.browser.path, '/opt/browsers/google-chrome-stable');
  assert.equal(tcLinuxPath.browser.kind, 'chrome');
  assert.equal(tcLinuxPath.browser.source, 'path');

  // 2. Linux standard path /usr/bin/google-chrome-stable
  const tcLinuxStd = await resolveToolchain({
    platform: 'linux',
    env: { PATH: '' },
    accessFn: makeMockFs(new Set(['/usr/bin/google-chrome-stable'])),
    execFn: mockExec,
  });
  assert.equal(tcLinuxStd.browser.ok, true);
  assert.equal(tcLinuxStd.browser.path, '/usr/bin/google-chrome-stable');
  assert.equal(tcLinuxStd.browser.source, 'standard-path');

  // 3. macOS standard path Microsoft Edge.app
  const macEdgePath = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
  const tcMacEdge = await resolveToolchain({
    platform: 'darwin',
    env: { PATH: '' },
    accessFn: makeMockFs(new Set([macEdgePath])),
    execFn: mockExec,
  });
  assert.equal(tcMacEdge.browser.ok, true);
  assert.equal(tcMacEdge.browser.path, macEdgePath);
  assert.equal(tcMacEdge.browser.kind, 'edge');
  assert.equal(tcMacEdge.browser.source, 'standard-path');

  // 4. macOS standard path Chromium.app
  const macChromiumPath = '/Applications/Chromium.app/Contents/MacOS/Chromium';
  const tcMacChromium = await resolveToolchain({
    platform: 'darwin',
    env: { PATH: '' },
    accessFn: makeMockFs(new Set([macChromiumPath])),
    execFn: mockExec,
  });
  assert.equal(tcMacChromium.browser.ok, true);
  assert.equal(tcMacChromium.browser.path, macChromiumPath);
  assert.equal(tcMacChromium.browser.kind, 'chrome');
  assert.equal(tcMacChromium.browser.source, 'standard-path');

  // 5. Linux snap standard path /snap/bin/chromium
  const tcLinuxSnap = await resolveToolchain({
    platform: 'linux',
    env: { PATH: '' },
    accessFn: makeMockFs(new Set(['/snap/bin/chromium'])),
    execFn: mockExec,
  });
  assert.equal(tcLinuxSnap.browser.ok, true);
  assert.equal(tcLinuxSnap.browser.path, '/snap/bin/chromium');
  assert.equal(tcLinuxSnap.browser.kind, 'chrome');
  assert.equal(tcLinuxSnap.browser.source, 'standard-path');
});

test('W7-M1: Offline asset manifest (SHA-256) and Vietnamese WOFF2 coverage pass with hasGeorgia === false', async () => {
  const disk = await verifyAssetManifestDisk(REPO_ROOT);
  assert.equal(disk.valid, true, `Asset manifest mismatch: ${JSON.stringify(disk)}`);
  assert.ok(disk.checked >= 249, `Expected >= 249 tracked assets, got ${disk.checked}`);
  assert.deepEqual(disk.missing, []);
  assert.deepEqual(disk.mismatched, []);
  assert.deepEqual(disk.extra, []);

  const fontCov = await verifyFontVietnameseNfcCoverage();
  assert.equal(fontCov.valid, true, `Vietnamese font coverage errors: ${fontCov.errors.join('; ')}`);
  assert.equal(fontCov.hasGeorgia, false);
  assert.equal(fontCov.hasRemoteUrl, false);
  assert.deepEqual(fontCov.invalidFiles, []);
  assert.deepEqual(fontCov.missingByFamily, {});
  assert.deepEqual(fontCov.missingCmapByFamily, {});

  const registry = createDefaultAssetRegistry();
  const regRes = await registry.verifyAll();
  assert.equal(regRes.valid, true, `AssetRegistry.verifyAll failed: ${JSON.stringify(regRes.errors)}`);
  assert.equal(regRes.checked, disk.checked);
});

test('W7-M1: Documentation (ADR-026, ROADMAP Wave 7, README Wave 6) is synchronized and free of personal path leaks', async () => {
  const [adr26, adrIndex, roadmap, readme] = await Promise.all([
    fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', '026-ci-cross-platform-hardening.md'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'docs', 'adr', 'README.md'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'docs', 'ROADMAP.md'), 'utf8'),
    fs.readFile(path.join(REPO_ROOT, 'README.md'), 'utf8'),
  ]);

  assert.match(adr26, /Status:\*\*\s*Accepted/);
  assert.match(adrIndex, /ADR-026/);
  assert.match(roadmap, /W7-M1/);
  assert.match(roadmap, /W7-M5/);
  assert.match(readme, /66/);
  assert.match(readme, /249/);
  assert.match(readme, /--recycle-every/);
  assert.match(readme, /--cdp-timeout/);
  assert.match(readme, /--desktop/);
  assert.match(readme, /fremion-studio\.exe/);

  const leakRe = /[A-Z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[A-Za-z0-9._-]+/i;
  const posixLeakRe = /(?<![A-Za-z0-9._-])\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
  for (const [label, text] of [
    ['ADR-026', adr26],
    ['ADR README', adrIndex],
    ['ROADMAP', roadmap],
    ['README', readme],
  ]) {
    assert.equal(leakRe.test(text), false, `${label} must not contain personal Windows user paths`);
    assert.equal(posixLeakRe.test(text), false, `${label} must not contain personal POSIX home paths`);
  }
});
