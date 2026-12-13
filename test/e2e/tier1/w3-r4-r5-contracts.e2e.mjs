import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.topojson': 'application/topo+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>Fremion R4-R5 Opaque-Box Harness</title>
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <link rel="stylesheet" href="/assets/katex/katex.min.css">
  <style>
    html, body { margin: 0; padding: 0; background: #060608; overflow: hidden; }
    #fm-stage-wrap { position: relative; width: 1920px; height: 1080px; }
    #fm-stage { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; display: block; }
    #fm-math-layer { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; pointer-events: none; overflow: hidden; }
  </style>
</head>
<body>
  <div id="fm-stage-wrap">
    <canvas id="fm-stage" width="1920" height="1080"></canvas>
    <div id="fm-math-layer"></div>
  </div>
</body>
</html>`;

async function startStaticServer(repoRoot) {
  const rootResolved = path.resolve(repoRoot);
  const requestedPaths = [];
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      requestedPaths.push(urlPath);
      if (urlPath === '/' || urlPath === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(HARNESS_HTML);
        return;
      }
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const full = path.resolve(rootResolved, urlPath.replace(/^\/+/, ''));
      if (!full.startsWith(rootResolved + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'content-type': STATIC_MIME[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requestedPaths,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function extractStaticModuleSpecifiers(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [];
  const re = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    specifiers.push(m[1]);
  }
  return specifiers;
}

async function listFilesRecursive(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort();
}

function computeWindowRms(samples, channels, sampleRate, startSec, endSec) {
  const s0 = Math.max(0, Math.floor(startSec * sampleRate));
  const s1 = Math.min(Math.floor(samples.length / channels), Math.floor(endSec * sampleRate));
  if (s1 <= s0) return 0;
  let sumSq = 0;
  let count = 0;
  for (let frame = s0; frame < s1; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const v = samples[frame * channels + ch];
      sumSq += v * v;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function createMockAudioContext(sampleRate = 48000) {
  const scheduledStarts = [];
  const makeParam = (initial = 1) => ({
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.events.push({ type: 'set', v, t }); },
    linearRampToValueAtTime(v, t) { this.events.push({ type: 'ramp', v, t }); },
    cancelScheduledValues(t) { this.events.push({ type: 'cancel', t }); },
  });
  return {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: { kind: 'destination' },
    scheduledStarts,
    resume: async () => {},
    close: async () => {},
    createGain: () => ({ gain: makeParam(1), connect() {}, disconnect() {} }),
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (ch) => data[ch],
        copyToChannel: (src, ch) => data[ch].set(src),
      };
    },
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null,
        connect() {},
        disconnect() {},
        start(when = 0, offset = 0) {
          scheduledStarts.push({ when, offset, duration: node.buffer?.duration ?? 0 });
        },
        stop() {},
      };
      return node;
    },
  };
}

export const tests = [
  {
    id: 't1-r5-01',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'R4 VoiceoverAdapter boundary preserves MockSilent, FileAudio, and HttpTtsAdapter with zero custom TTS model symbols',
    timeoutMs: 60_000,
    async run(ctx) {
      const sdk = await loadSdk(ctx);
      const {
        VoiceoverAdapter,
        MockSilentVoiceAdapter,
        FileAudioVoiceAdapter,
        HttpTtsAdapter,
        assertVoiceoverAdapter,
        assertVoiceoverResult,
      } = sdk;

      assert.equal(typeof VoiceoverAdapter, 'function');
      assert.equal(typeof MockSilentVoiceAdapter, 'function');
      assert.equal(typeof FileAudioVoiceAdapter, 'function');
      assert.equal(typeof HttpTtsAdapter, 'function');
      assert.equal(typeof assertVoiceoverAdapter, 'function');
      assert.equal(typeof assertVoiceoverResult, 'function');

      // R4: verify src/index.js introduces zero custom TTS training/model/vocoder symbols
      const forbiddenExport = Object.keys(sdk).find((k) =>
        /(train.*tts|tts.*model|custom.*tts|vocoder|acoustic.*model|fine.?tune)/i.test(k),
      );
      assert.equal(forbiddenExport, undefined, `Forbidden custom TTS symbol exported: ${forbiddenExport}`);

      // 1. MockSilentVoiceAdapter
      const mockAdapter = new MockSilentVoiceAdapter();
      assertVoiceoverAdapter(mockAdapter);
      const mockVoices = await mockAdapter.listVoices();
      assert.ok(Array.isArray(mockVoices) && mockVoices.length >= 2);
      const mockRes = await mockAdapter.synthesize({
        text: 'Thị trường tài chính và cân bằng cung cầu'.normalize('NFD'),
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'vo-mock'),
      });
      assertVoiceoverResult(mockRes);
      assert.ok(Array.isArray(mockRes.wordTimings) && mockRes.wordTimings.length >= 7);
      ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(mockRes.audioPath), {
        sampleRate: 48000,
        channels: 2,
        nonSilent: false,
        maxClippingCount: 0,
      });

      // 2. FileAudioVoiceAdapter
      const fileWavPath = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'r4_beat_01.wav',
        durationSec: 0.45,
        frequency: 440,
      });
      const fileAdapter = new FileAudioVoiceAdapter({
        manifest: { beat_r4: { audioPath: fileWavPath } },
      });
      assertVoiceoverAdapter(fileAdapter);
      const fileRes = await fileAdapter.synthesize({
        text: 'Dữ liệu lịch sử chuẩn hóa',
        language: 'vi',
        beatId: 'beat_r4',
        outputDir: path.join(ctx.tempDir, 'vo-file'),
      });
      assertVoiceoverResult(fileRes);
      ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(fileRes.audioPath), {
        sampleRate: 48000,
        channels: 2,
        nonSilent: true,
        maxClippingCount: 0,
      });

      // 3. HttpTtsAdapter over ephemeral 127.0.0.1 HTTP server
      const wavBuf = ctx.fixtures.makeWavBuffer({ durationSec: 0.5, frequency: 349.23, amplitude: 0.25 });
      const server = http.createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === '/voices') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify([{ id: 'vi-r4-1', name: 'VI R4', language: 'vi' }]));
          return;
        }
        if (req.method === 'POST' && req.url === '/tts') {
          let body = '';
          for await (const chunk of req) body += chunk;
          const payload = JSON.parse(body);
          const words = String(payload.text).trim().split(/\s+/);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            audioBase64: wavBuf.toString('base64'),
            format: 'wav',
            durationSec: 0.5,
            sampleRate: 48000,
            wordTimings: words.map((w, i) => ({
              word: w,
              start: Number((i * 0.1).toFixed(3)),
              end: Number(((i + 1) * 0.1).toFixed(3)),
            })),
          }));
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      });

      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });

      try {
        const { port } = server.address();
        const httpAdapter = new HttpTtsAdapter({
          endpoint: `http://127.0.0.1:${port}/tts`,
          voicesEndpoint: `http://127.0.0.1:${port}/voices`,
          timeoutMs: 5000,
          maxRetries: 0,
        });
        assertVoiceoverAdapter(httpAdapter);
        const voices = await httpAdapter.listVoices();
        assert.equal(voices[0].id, 'vi-r4-1');

        const httpRes = await httpAdapter.synthesize({
          text: 'Kiểm thử bộ chuyển đổi giọng nói',
          language: 'vi',
          voiceId: 'vi-r4-1',
          outputDir: path.join(ctx.tempDir, 'vo-http'),
        });
        assertVoiceoverResult(httpRes);
        assert.equal(httpRes.wordTimings.length, 7);
        ctx.assert.assertValidWav(await ctx.mediaProbe.parseWav(httpRes.audioPath), {
          sampleRate: 48000,
          channels: 2,
          nonSilent: true,
          maxClippingCount: 0,
        });
      } finally {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    },
  },

  {
    id: 't1-r5-02',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'R5 Gate G2: src/index.js static dependency graph is 100% browser-safe and imports cleanly in Chrome',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const indexPath = path.join(ctx.repoRoot, 'src', 'index.js');
      const visited = new Set();
      const queue = [indexPath];

      while (queue.length > 0) {
        const filePath = queue.shift();
        if (visited.has(filePath)) continue;
        visited.add(filePath);

        const code = await fs.readFile(filePath, 'utf8');
        const rel = path.relative(ctx.repoRoot, filePath).replace(/\\/g, '/');

        assert.equal(/\bMath\.random\s*\(/.test(code), false, `Forbidden Math.random() in ${rel}`);
        assert.equal(/\bGeorgia\b/i.test(code), false, `Forbidden Georgia font reference in ${rel}`);

        for (const spec of extractStaticModuleSpecifiers(code)) {
          assert.equal(spec.startsWith('node:'), false, `Static node:* import "${spec}" in ${rel}`);
          assert.equal(
            /(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec),
            false,
            `Node-only render/studio import "${spec}" in ${rel}`,
          );
          assert.equal(
            /(?:^|\/)(?:three|webgl)(?:\/|$|\.)/i.test(spec),
            false,
            `Forbidden 3D/WebGL import "${spec}" in ${rel}`,
          );
          if (spec.startsWith('./') || spec.startsWith('../')) {
            queue.push(path.resolve(path.dirname(filePath), spec));
          }
        }
      }
      assert.ok(visited.size >= 30, `Expected >= 30 modules in static graph, checked ${visited.size}`);

      const srv = await startStaticServer(ctx.repoRoot);
      try {
        const browserCheck = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer');
          const res = await page.evaluate(async () => {
            const sdk = await import('/src/index.js');
            const stage = new sdk.Stage({ width: 1920, height: 1080, seed: 702 });
            const tl = new sdk.Timeline({ fps: 60, duration: 1 });
            tl.registerRoot(stage.root);
            const label = new sdk.TextNode({
              id: 'g2_label',
              text: 'Kiểm định trình duyệt',
              x: 0,
              y: -80,
              fontSize: 40,
              color: sdk.PALETTE.inkPure,
            });
            const eq = new sdk.MathExpr({
              id: 'g2_math',
              latex: 'E = mc^2',
              x: 0,
              y: 60,
              fontSize: 44,
              color: sdk.PALETTE.inkPure,
            });
            stage.add(label, eq);
            tl.bake();
            tl.evaluateFrame(0);
            await document.fonts.ready;
            stage.renderFrame(document.getElementById('fm-stage').getContext('2d'), 0);

            return {
              exportCount: Object.keys(sdk).length,
              hasStage: typeof sdk.Stage === 'function',
              hasVoiceover: typeof sdk.VoiceoverAdapter === 'function',
              hasAuditor: typeof sdk.auditSceneGeometry === 'function',
              katexNodes: document.querySelectorAll('#fm-math-layer .katex').length,
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return res;
        });

        assert.ok(browserCheck.exportCount >= 100, `Expected >= 100 exports from /src/index.js, got ${browserCheck.exportCount}`);
        assert.equal(browserCheck.hasStage, true);
        assert.equal(browserCheck.hasVoiceover, true);
        assert.equal(browserCheck.hasAuditor, true);
        assert.ok(browserCheck.katexNodes >= 1);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 't1-r5-03',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'Studio serves offline /assets/* fonts, KaTeX, SFX, and optional maps/archival with valid MIME and zero external requests',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        id: 't1-r5-03-studio-assets',
        repoRoot: ctx.repoRoot,
        durationInFrames: 90,
        title: 'Tài nguyên ngoại tuyến',
        latex: '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}',
      });

      const studio = await ctx.cli.startStudio(scenePath);
      try {
        const expectedAssets = [
          { path: '/assets/fonts/fonts.css', mimeRe: /text\/css/i, checkNoGeorgiaAndExternal: true },
          { path: '/assets/katex/katex.min.css', mimeRe: /text\/css/i },
          { path: '/assets/katex/katex.mjs', mimeRe: /javascript/i },
          { path: '/assets/sfx/chime_harmonic.wav', mimeRe: /audio\/wav/i },
          { path: '/assets/sfx/ambient_pad.mp3', mimeRe: /audio\/mpeg/i },
        ];

        for (const item of expectedAssets) {
          const res = await fetch(`${studio.baseUrl}${item.path}`);
          assert.equal(res.status, 200, `Expected HTTP 200 for ${item.path}, got ${res.status}`);
          const ct = res.headers.get('content-type') || '';
          assert.match(ct, item.mimeRe, `Unexpected Content-Type "${ct}" for ${item.path}`);
          const bytes = Buffer.from(await res.arrayBuffer());
          assert.ok(bytes.length > 0, `Asset ${item.path} must be non-empty`);
          if (item.checkNoGeorgiaAndExternal) {
            const text = bytes.toString('utf8');
            assert.equal(/georgia/i.test(text), false, 'fonts.css must never reference Georgia');
            assert.equal(/https?:\/\//i.test(text), false, 'fonts.css must contain zero external URLs');
          }
        }

        // Also validate any bundled Wave 3 assets/maps/ and assets/archival/ files if present
        for (const sub of ['maps', 'archival']) {
          const dirPath = path.join(ctx.repoRoot, 'assets', sub);
          let exists = false;
          try {
            const st = await fs.stat(dirPath);
            exists = st.isDirectory();
          } catch {
            exists = false;
          }
          if (!exists) continue;

          const files = await listFilesRecursive(dirPath);
          assert.ok(files.length > 0, `Expected non-empty bundled files in assets/${sub}`);
          for (const absFile of files) {
            const relPosix = path.relative(path.join(ctx.repoRoot, 'assets'), absFile).split(path.sep).join('/');
            const ext = path.extname(absFile).toLowerCase();
            const res = await fetch(`${studio.baseUrl}/assets/${relPosix}`);
            assert.equal(res.status, 200, `Expected HTTP 200 for /assets/${relPosix}, got ${res.status}`);
            if (STATIC_MIME[ext]) {
              const ct = res.headers.get('content-type') || '';
              const mimePrefix = STATIC_MIME[ext].split(';')[0].trim();
              assert.ok(
                ct.toLowerCase().includes(mimePrefix),
                `Expected Content-Type including "${mimePrefix}" for /assets/${relPosix}, got "${ct}"`,
              );
            }
            const body = Buffer.from(await res.arrayBuffer());
            assert.ok(body.length > 0, `Empty asset response for /assets/${relPosix}`);
          }
        }

        await ctx.browser.withPage(studio.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer .katex');
          await page.waitForSelector('html[data-fm-ready="true"]', { timeoutMs: 15_000 });
          await page.evaluate(() => document.fonts.ready);
          ctx.assert.assertZeroConsoleErrors(page);
        });
      } finally {
        await studio.stop();
      }
    },
  },

  {
    id: 't1-r5-04',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'CLI storyboard / thumbnail / audit contracts and Excalidraw v2 round-trip preserve NFC and VisualAuditor pass',
    timeoutMs: 150_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const {
        Stage,
        Timeline,
        TextNode,
        MathExpr,
        PALETTE,
        sceneToExcalidraw,
        excalidrawToSceneSpec,
        generateSceneModule,
      } = await loadSdk(ctx);

      const stage = new Stage({ width: 1920, height: 1080, seed: 704 });
      const tl = new Timeline({ fps: 60, duration: 2 });
      tl.registerRoot(stage.root);

      const title = new TextNode({
        id: 'r5_title',
        text: 'Tăng trưởng & Cân bằng',
        x: 0,
        y: -140,
        fontSize: 44,
        color: PALETTE.inkPure,
      });
      const math = new MathExpr({
        id: 'r5_eq',
        latex: 'A = P(1 + r)^t',
        x: 0,
        y: 40,
        fontSize: 44,
        color: PALETTE.inkPure,
      });
      stage.add(title, math);
      tl.to(title, { opacity: 1 }, { at: 0, duration: 0.4, ease: 'expo.out' })
        .to(math, { opacity: 1 }, { at: 0.3, duration: 0.5, ease: 'power3.inOut' });
      tl.bake();
      tl.evaluateFrame(30);

      const exported = sceneToExcalidraw(stage, tl, { frame: 30, includeMeta: true });
      assert.equal(exported.type, 'excalidraw');
      assert.equal(exported.version, 2);

      const spec = excalidrawToSceneSpec(exported);
      const codeA = generateSceneModule(spec);
      const codeB = generateSceneModule(spec);
      assert.equal(codeA, codeB, 'generateSceneModule must be deterministic');
      assert.ok(codeA.includes('Tăng trưởng & Cân bằng'), 'NFC Vietnamese text must round-trip cleanly');
      assert.equal(/Math\.random\s*\(/.test(codeA), false);
      assert.equal(/Georgia/i.test(codeA), false);

      // Full CLI pipeline: storyboard -> thumbnail -> audit
      const boardPath = path.join(ctx.tempDir, 'r5-board.excalidraw');
      const scenePath = path.join(ctx.tempDir, 'r5-storyboard-scene.js');
      const thumbPath = path.join(ctx.tempDir, 'r5-thumb.png');
      const reportPath = path.join(ctx.tempDir, 'r5-audit.json');

      await fs.writeFile(
        boardPath,
        JSON.stringify(ctx.fixtures.makeValidExcalidraw({ title: 'Kiểm định Biểu đồ & Đạo hàm' }), null, 2),
        'utf8',
      );

      const sbRes = await ctx.cli.runFremion(['storyboard', boardPath, '--out', scenePath]);
      assert.equal(sbRes.code, 0, `fremion storyboard failed:\n${sbRes.stderr}`);

      const thumbRes = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', '60', '--out', thumbPath]);
      assert.equal(thumbRes.code, 0, `fremion thumbnail failed:\n${thumbRes.stderr}`);
      const analysis = await ctx.mediaProbe.analyzePng(thumbPath);
      assert.equal(analysis.width, 1920);
      assert.equal(analysis.height, 1080);
      ctx.assert.assertNoEdgeBleed(analysis, 4);

      const auditRes = await ctx.cli.runFremion(['audit', scenePath, '--out', reportPath]);
      assert.equal(auditRes.code, 0, `fremion audit failed:\n${auditRes.stderr}`);
      const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
      assert.equal(report.passed, true);
      assert.equal(report.violations.filter((v) => v.severity === 'error').length, 0);
    },
  },

  {
    id: 't1-r5-05',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'OfflineMixer BGM sidechain ducking (duckTo=0.28), WebAudioPlayer parity, and Foley determinism',
    timeoutMs: 120_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['ffmpeg']);
      const {
        MockSilentVoiceAdapter,
        OfflineMixer,
        WebAudioPlayer,
        Timeline,
        generateFoleySamples,
        assertVoiceoverResult,
      } = await loadSdk(ctx);

      const foleyA = generateFoleySamples({ preset: 'chime', sampleRate: 48000, seed: 202, volume: 0.7 });
      const foleyB = generateFoleySamples({ preset: 'chime', sampleRate: 48000, seed: 202, volume: 0.7 });
      assert.deepEqual(foleyA.left, foleyB.left);
      assert.deepEqual(foleyA.right, foleyB.right);

      const voAdapter = new MockSilentVoiceAdapter();
      const voRes = await voAdapter.synthesize({
        text: 'Hôm nay chúng ta phân tích dữ liệu tài chính và đồ thị tăng trưởng dài hạn'.normalize('NFC'),
        language: 'vi',
        outputDir: path.join(ctx.tempDir, 'duck-vo'),
      });
      assertVoiceoverResult(voRes);
      assert.ok(voRes.durationSec >= 1.0, `Expected voiceover duration >= 1.0s, got ${voRes.durationSec}`);

      const bgmPath = path.join(ctx.repoRoot, 'assets', 'sfx', 'ambient_pad.mp3');
      const tl = new Timeline({ fps: 60, seed: 705, duration: 4.0 });
      tl.sfx({ preset: 'chime', volume: 0.45, seed: 77 }, 0.05);
      tl.addVoice({ time: 1.2, adapterResult: voRes, volume: 1.0 });
      tl.addBgm({
        time: 0,
        audioPath: bgmPath,
        volume: 0.55,
        duckTo: 0.28,
        loop: true,
        fadeIn: 0.05,
        fadeOut: 0.05,
      });

      const outWav = path.join(ctx.tempDir, 'r5-ducked.wav');
      const mixer = new OfflineMixer({ sampleRate: 48000 });
      await mixer.mix(tl, { outputPath: outWav });

      const wav = await ctx.mediaProbe.parseWav(outWav);
      ctx.assert.assertValidWav(wav, {
        sampleRate: 48000,
        channels: 2,
        bitsPerSample: 16,
        nonSilent: true,
        maxPeak: 0.985,
        maxClippingCount: 0,
      });

      // Compare unducked BGM window [0.4s..0.9s] vs voiceover-ducked BGM window [1.3s..2.0s]
      const unduckedRms = computeWindowRms(wav.samples, wav.channels, wav.sampleRate, 0.4, 0.9);
      const duckedRms = computeWindowRms(wav.samples, wav.channels, wav.sampleRate, 1.3, 2.0);
      assert.ok(unduckedRms > 0.01, `Expected audible unducked BGM RMS > 0.01, got ${unduckedRms}`);
      assert.ok(
        duckedRms < unduckedRms * 0.55,
        `Expected sidechain ducking RMS reduction (unducked=${unduckedRms.toFixed(4)}, ducked=${duckedRms.toFixed(4)})`,
      );

      // Verify WebAudioPlayer consumes identical AudioEventGraph cleanly
      const mockCtx = createMockAudioContext(48000);
      const player = new WebAudioPlayer({ audioContext: mockCtx, lookaheadSec: 2.0 });
      await player.prepareGraph(tl.toAudioEventGraph());
      player.play(0);
      assert.ok(mockCtx.scheduledStarts.length >= 2, 'WebAudioPlayer must schedule SFX + BGM/voice from shared graph');
      player.dispose();
    },
  },

  {
    id: 't1-r5-06',
    tier: 1,
    feature: 'R4-R5-GATES',
    name: 'R5 Gate G3: integer-frame seek invariance (0 -> 500 -> 120 -> 500) across all 4 Wave 3 domain primitives',
    timeoutMs: 180_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const sdk = await loadSdk(ctx);

      for (const symbol of ['DataSeries', 'GeoMap2D', 'SystemArchitecture', 'StickCharacterRig']) {
        assert.equal(typeof sdk[symbol], 'function', `${symbol} must be exported from src/index.js`);
      }

      const mapsDir = path.join(ctx.repoRoot, 'assets', 'maps');
      const archivalDir = path.join(ctx.repoRoot, 'assets', 'archival');
      const mapFiles = (await fs.readdir(mapsDir)).filter((f) => /\.(geo)?json$|\.svg$/i.test(f)).sort();
      const archivalFiles = (await fs.readdir(archivalDir)).filter((f) => /\.(png|jpe?g|svg)$/i.test(f)).sort();
      assert.ok(mapFiles.length > 0, 'assets/maps/ must contain at least one bundled map file');
      assert.ok(archivalFiles.length > 0, 'assets/archival/ must contain at least one bundled archival file');

      const sdkUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const mapUrl = pathToFileURL(path.join(mapsDir, mapFiles[0])).href;
      const archivalUrl = pathToFileURL(path.join(archivalDir, archivalFiles[0])).href;

      const scenePath = path.join(ctx.tempDir, 'w3-seek-invariance-scene.js');
      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  DataSeries,
  GeoMap2D,
  ArchivalMedia,
  SystemArchitecture,
  StickCharacterRig,
  TimelineRuler,
  arcMove,
} from ${JSON.stringify(sdkUrl)};

export const id = 'w3-r5-seek-invariance';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 600;

export async function setup({ stage, timeline, renderGate }) {
  const series = new DataSeries({
    id: 'seek_fin',
    mode: 'compounding',
    x: -480,
    y: -180,
    width: 420,
    height: 220,
    drawProgress: 0,
    data: {
      principal: 100,
      rate: 0.12,
      years: 8,
      compoundingsPerPeriod: Infinity,
      showLinearBaseline: true,
    },
    secondaryColor: PALETTE.accentAmber,
  });

  const map = new GeoMap2D({
    id: 'seek_map',
    src: ${JSON.stringify(mapUrl)},
    projection: 'equirectangular',
    x: 420,
    y: -180,
    width: 440,
    height: 240,
    landStroke: PALETTE.inkMuted,
    routeProgress: 0,
    routes: [{ id: 'r1', points: [{ lon: -10, lat: 10 }, { lon: 40, lat: 35 }], color: PALETTE.accentSlate }],
    renderGate,
  });

  const media = new ArchivalMedia({
    id: 'seek_media',
    src: ${JSON.stringify(archivalUrl)},
    grayscale: true,
    vignette: true,
    x: -520,
    y: 160,
    width: 220,
    height: 180,
    renderGate,
  });

  const sys = new SystemArchitecture({
    id: 'seek_cs',
    mode: 'architecture',
    x: 0,
    y: 160,
    width: 460,
    height: 220,
    drawProgress: 0,
    nodes: [{ id: 'a', label: 'A', x: -120, y: 0 }, { id: 'b', label: 'B', x: 120, y: 0 }],
    edges: [{ id: 'e_ab', from: 'a', to: 'b' }],
    packets: [{ id: 'p1', edgeId: 'e_ab', tStart: 0, duration: 8, repeat: false }],
  });

  const rig = new StickCharacterRig({
    id: 'seek_rig',
    x: 460,
    y: 160,
    height: 180,
  });

  const ruler = new TimelineRuler({
    id: 'seek_ruler',
    timeline,
    durationSec: 10,
    chapters: [
      { title: 'KHỞI ĐỘNG', time: 0 },
      { title: 'HỘI TỤ', time: 5 },
    ],
  });

  stage.add(series, map, media, sys, rig);
  stage.addHud(ruler);

  timeline.to(series, { drawProgress: 1 }, { at: 0, duration: 8, ease: 'linear' });
  timeline.to(map, { routeProgress: 1 }, { at: 0, duration: 8, ease: 'linear' });
  timeline.to(sys, { drawProgress: 1 }, { at: 0, duration: 8, ease: 'linear' });
  arcMove(timeline, rig, { x: 420, y: 180 }, { x: 520, y: 150 }, 50, { at: 1, duration: 6 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const frameOrder = [0, 500, 120, 500];
      const shots = [];
      for (let i = 0; i < frameOrder.length; i++) {
        const frame = frameOrder[i];
        const outPng = path.join(ctx.tempDir, `seek-${i}-f${frame}.png`);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frame), '--out', outPng]);
        assert.equal(res.code, 0, `fremion thumbnail frame ${frame} failed:\n${res.stderr}`);
        shots.push(await fs.readFile(outPng));
      }

      ctx.assert.assertBufferEqualDeterministic(shots[1], shots[3], 'wave3-seek-0-500-120-500');
      assert.notEqual(
        Buffer.compare(shots[2], shots[1]),
        0,
        'Expected frame 120 and frame 500 renders to differ under Wave 3 animations',
      );
      const analysis = ctx.mediaProbe.analyzePngBuffer(shots[3]);
      ctx.assert.assertNoEdgeBleed(analysis, 4);
    },
  },
];
