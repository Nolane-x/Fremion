import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireToolchain } from '../lib/toolchain.mjs';

async function loadSdk(ctx) {
  return import(pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href);
}

async function assertFremionBinPresent(ctx) {
  await fs.access(path.join(ctx.repoRoot, 'bin', 'fremion.js'));
}

function extractStaticModuleSpecifiers(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [];
  const staticImportExportRe = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = staticImportExportRe.exec(stripped)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function stripCommentsAndRegexes(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/(?:\\.|[^/\\\n])+\/[gimsuy]*/g, '""');
}

async function startEphemeralServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function rawHttpGet(baseUrl, rawPath) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        method: 'GET',
        path: rawPath,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const HARNESS_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <title>Fremion R4/R5 Bounds Harness</title>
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

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.topojson': 'application/topo+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function startRepoStaticServer(repoRoot) {
  const rootResolved = path.resolve(repoRoot);
  return startEphemeralServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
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
      const rel = urlPath.replace(/^\/+/, '');
      const full = path.resolve(rootResolved, rel);
      if (!full.startsWith(rootResolved + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'content-type': STATIC_MIME_TYPES[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
}

export const tests = [
  {
    id: 'T2-R5-01',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'VoiceoverAdapterError on invalid request, missing file / unknown beatId, and HTTP 500 / malformed JSON / invalid protocol',
    async run(ctx) {
      const {
        VoiceoverAdapterError,
        MockSilentVoiceAdapter,
        FileAudioVoiceAdapter,
        HttpTtsAdapter,
      } = await loadSdk(ctx);

      const voDir = path.join(ctx.tempDir, 'vo-bounds');
      const silentAdapter = new MockSilentVoiceAdapter();

      for (const badReq of [
        { text: 'Xin chào', language: 'vi', speed: 0, outputDir: voDir },
        { text: 'Xin chào', language: 'vi', speed: -1.5, outputDir: voDir },
        { text: 'Xin chào', language: 'vi', speed: 1.0, outputDir: '' },
      ]) {
        await assert.rejects(
          () => silentAdapter.synthesize(badReq),
          (err) => err instanceof VoiceoverAdapterError,
          `Expected VoiceoverAdapterError for invalid request ${JSON.stringify(badReq)}`,
        );
      }

      const validWav = await ctx.fixtures.writeTempWav(ctx.tempDir, {
        fileName: 'valid-vo.wav',
        durationSec: 0.4,
      });

      const fileAdapter = new FileAudioVoiceAdapter({
        manifest: {
          beat_ok: validWav,
          beat_missing_file: path.join(ctx.tempDir, 'nonexistent-audio.wav'),
        },
      });

      const okRes = await fileAdapter.synthesize({
        beatId: 'beat_ok',
        text: 'Xin chào',
        language: 'vi',
        outputDir: voDir,
      });
      assert.equal(okRes.audioPath, path.resolve(validWav));

      await assert.rejects(
        () =>
          fileAdapter.synthesize({
            beatId: 'beat_unknown',
            text: 'Không có trong manifest',
            language: 'vi',
            outputDir: voDir,
          }),
        VoiceoverAdapterError,
      );

      await assert.rejects(
        () =>
          fileAdapter.synthesize({
            beatId: 'beat_missing_file',
            text: 'Tệp bị thiếu',
            language: 'vi',
            outputDir: voDir,
          }),
        VoiceoverAdapterError,
      );

      assert.throws(
        () => new HttpTtsAdapter({ endpoint: 'ftp://127.0.0.1/tts' }),
        RangeError,
      );

      const srv = await startEphemeralServer((req, res) => {
        const reqPath = (req.url || '/').split('?')[0];
        if (reqPath === '/500') {
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Internal TTS failure');
          return;
        }
        if (reqPath === '/bad-json') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end('{ broken_json:');
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      });

      try {
        const http500 = new HttpTtsAdapter({
          endpoint: `${srv.baseUrl}/500`,
          maxRetries: 1,
          retryDelayMs: 5,
          timeoutMs: 2000,
        });
        await assert.rejects(
          () => http500.synthesize({ text: 'Xin chào', language: 'vi', outputDir: voDir }),
          (err) => err instanceof VoiceoverAdapterError && err.status === 500,
        );

        const httpBadJson = new HttpTtsAdapter({
          endpoint: `${srv.baseUrl}/bad-json`,
          maxRetries: 0,
          timeoutMs: 2000,
        });
        await assert.rejects(
          () => httpBadJson.synthesize({ text: 'Xin chào', language: 'vi', outputDir: voDir }),
          (err) => err instanceof VoiceoverAdapterError && err.retryable === false,
        );
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-R5-02',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'src/index.js static graph scan and live browser import contain zero node:*, render/studio, three/webgl, Math.random, Date.now, or Georgia',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);

      const srcRoot = path.join(ctx.repoRoot, 'src');
      const indexPath = path.join(srcRoot, 'index.js');
      const visited = new Set();
      const queue = [indexPath];

      while (queue.length > 0) {
        const filePath = queue.shift();
        if (visited.has(filePath)) continue;
        visited.add(filePath);

        const code = await fs.readFile(filePath, 'utf8');
        const rel = path.relative(ctx.repoRoot, filePath).replace(/\\/g, '/');

        assert.equal(
          /\bMath\.random\s*\(/.test(code),
          false,
          `Static graph module "${rel}" must not invoke Math.random()`,
        );

        const isDeterminismSensitive =
          rel === 'src/index.js' ||
          rel.startsWith('src/core/') ||
          rel.startsWith('src/primitives/') ||
          rel.startsWith('src/bridge/') ||
          rel.startsWith('src/director/') ||
          rel === 'src/audio/foley.js' ||
          rel === 'src/audio/wav-encoder.js' ||
          rel === 'src/audio/offline-mixer.js' ||
          rel === 'src/audio/webaudio-player.js';

        if (isDeterminismSensitive) {
          assert.equal(
            /\bDate\.now\s*\(/.test(code),
            false,
            `Deterministic module "${rel}" must not invoke Date.now()`,
          );
        }

        const sanitized = stripCommentsAndRegexes(code);
        assert.equal(
          /\bGeorgia\b/i.test(sanitized),
          false,
          `Module "${rel}" must not reference Georgia in code or strings`,
        );
        assert.equal(
          /\b(?:three|WebGLRenderingContext|WebGL2RenderingContext|getContext\s*\(\s*['"]webgl)/i.test(sanitized),
          false,
          `Module "${rel}" must not reference Three.js or WebGL`,
        );

        const specifiers = extractStaticModuleSpecifiers(code);
        for (const spec of specifiers) {
          assert.equal(
            spec.startsWith('node:'),
            false,
            `Browser-safe graph violation: "${rel}" statically imports "${spec}"`,
          );
          assert.equal(
            /(?:^|\/)(?:render|studio)(?:\/|$)/.test(spec),
            false,
            `Browser-safe graph violation: "${rel}" statically imports "${spec}"`,
          );
          assert.equal(
            /(?:^|\/)three(?:\/|$)/i.test(spec),
            false,
            `Zero-bloat violation: "${rel}" statically imports "${spec}"`,
          );
          if (spec.startsWith('./') || spec.startsWith('../')) {
            queue.push(path.resolve(path.dirname(filePath), spec));
          }
        }
      }

      assert.ok(visited.size >= 30, `Expected >= 30 modules in static graph, checked ${visited.size}`);

      const srv = await startRepoStaticServer(ctx.repoRoot);
      try {
        const exportCheck = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          const res = await page.evaluate(async () => {
            const sdk = await import('/src/index.js');
            const keys = Object.keys(sdk);
            return {
              count: keys.length,
              hasStage: typeof sdk.Stage === 'function',
              hasTimeline: typeof sdk.Timeline === 'function',
              hasTextNode: typeof sdk.TextNode === 'function',
              hasMathExpr: typeof sdk.MathExpr === 'function',
              hasVoiceoverAdapter: typeof sdk.VoiceoverAdapter === 'function',
              hasGeorgiaInTypography: /georgia/i.test(JSON.stringify(sdk.TYPOGRAPHY)),
            };
          });
          ctx.assert.assertZeroConsoleErrors(page);
          return res;
        });

        assert.ok(exportCheck.count >= 120, `Expected >= 120 barrel exports in Chrome, got ${exportCheck.count}`);
        assert.equal(exportCheck.hasStage, true);
        assert.equal(exportCheck.hasTimeline, true);
        assert.equal(exportCheck.hasTextNode, true);
        assert.equal(exportCheck.hasMathExpr, true);
        assert.equal(exportCheck.hasVoiceoverAdapter, true);
        assert.equal(exportCheck.hasGeorgiaInTypography, false);
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-R5-03',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'NFC Vietnamese normalization without Georgia (TYPOGRAPHY, resolveFontFamily, TextNode, MathExpr) with bit-identical NFD vs NFC Chrome renders',
    timeoutMs: 90_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      const { TYPOGRAPHY, resolveFontFamily, TextNode, MathExpr } = await loadSdk(ctx);

      assert.equal(/georgia/i.test(JSON.stringify(TYPOGRAPHY)), false);
      assert.equal(/georgia/i.test(resolveFontFamily('Georgia, "Be Vietnam Pro", serif')), false);

      const rawText = 'Đạo hàm & Tích phân — Ắ Ằ Ẳ Ẵ Ặ Ơ Ư Đ Tiếng Việt';
      const nfcText = rawText.normalize('NFC');
      const nfdText = rawText.normalize('NFD');
      assert.notEqual(nfcText, nfdText, 'Test fixture must distinguish NFD from NFC');

      const rawLatex = '\\text{Ước lượng Đạo hàm } f\'(x)';
      const nfcLatex = rawLatex.normalize('NFC');
      const nfdLatex = rawLatex.normalize('NFD');

      const tn = new TextNode({ text: nfdText });
      const me = new MathExpr({ latex: nfdLatex });
      assert.equal(tn.text, nfcText);
      assert.equal(me.latex, nfcLatex);

      const srv = await startRepoStaticServer(ctx.repoRoot);
      try {
        const { fontChecks, shotNfc, shotNfd } = await ctx.browser.withPage(srv.baseUrl, async (page) => {
          await page.waitForSelector('#fm-stage');
          await page.waitForSelector('#fm-math-layer');

          const renderCase = (useNfd) =>
            page.evaluate(
              async ({ textIn, latexIn }) => {
                const { Stage, PALETTE, TextNode: TN, MathExpr: ME } = await import('/src/index.js');
                const mathLayer = document.getElementById('fm-math-layer');
                mathLayer.innerHTML = '';

                await document.fonts.load('44px "Be Vietnam Pro"', textIn);
                await document.fonts.load('32px "JetBrains Mono"', '0123456789');
                await document.fonts.load('40px "KaTeX_Main"', 'fx012=+-');
                await document.fonts.load('italic 40px "KaTeX_Math"', 'fx');
                await document.fonts.ready;

                const stage = new Stage({ width: 1920, height: 1080, seed: 503 });
                stage.add(
                  new TN({ id: 'vn_txt', text: textIn, x: 0, y: -120, fontSize: 44, color: PALETTE.inkPure }),
                  new ME({ id: 'vn_eq', latex: latexIn, x: 0, y: 80, fontSize: 40, color: PALETTE.inkPure }),
                );
                const ctx2d = document.getElementById('fm-stage').getContext('2d');
                stage.renderFrame(ctx2d, 0);
                await document.fonts.ready;
                await new Promise((r) => requestAnimationFrame(r));
                stage.renderFrame(ctx2d, 0);

                return {
                  hasBeVietnam: document.fonts.check('44px "Be Vietnam Pro"', textIn),
                  hasKatexMain: document.fonts.check('16px "KaTeX_Main"'),
                  hasMono: document.fonts.check('32px "JetBrains Mono"', '0123456789'),
                  mathNodes: mathLayer.querySelectorAll('.fm-math-node .katex').length,
                };
              },
              { textIn: useNfd ? nfdText : nfcText, latexIn: useNfd ? nfdLatex : nfcLatex },
            );

          const checksNfc = await renderCase(false);
          const bufA = await page.screenshot();
          const checksNfd = await renderCase(true);
          const bufB = await page.screenshot();
          ctx.assert.assertZeroConsoleErrors(page);
          return { fontChecks: { checksNfc, checksNfd }, shotNfc: bufA, shotNfd: bufB };
        });

        assert.equal(fontChecks.checksNfc.hasBeVietnam, true);
        assert.equal(fontChecks.checksNfc.hasKatexMain, true);
        assert.equal(fontChecks.checksNfc.hasMono, true);
        assert.equal(fontChecks.checksNfc.mathNodes, 1);
        assert.equal(fontChecks.checksNfd.mathNodes, 1);
        ctx.assert.assertBufferEqualDeterministic(shotNfc, shotNfd, 'NFD vs NFC #fm-stage + #fm-math-layer parity');
      } finally {
        await srv.close();
      }
    },
  },

  {
    id: 'T2-R5-04',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'Deterministic seek invariance (0 -> 500 -> 120 -> 500 -> 120) on 600-frame Axes+Table+MathExpr+motion-fx scene and zero Math.random/Date.now during evaluate',
    timeoutMs: 180_000,
    async run(ctx) {
      requireToolchain(ctx.toolchain, ['browser']);
      await assertFremionBinPresent(ctx);

      const {
        Composition,
        Axes,
        Table,
        MathExpr,
        squashStretch,
        arcMove,
        PALETTE,
      } = await loadSdk(ctx);

      // Verify zero Math.random / Date.now calls inside Composition.evaluate
      const comp = new Composition({ id: 't2-r5-04-eval-guard', durationInFrames: 600, fps: 60 });
      const evalCtx = await comp.setup(
        {},
        {
          setup(c) {
            const axes = new Axes({ id: 'g_axes', x: -260, y: 60, width: 520, height: 280, xRange: [-2, 2, 1], yRange: [-1, 4, 1] });
            axes.plot((x) => x * x, { stroke: PALETTE.accentSlate });
            const tbl = new Table({ id: 'g_tbl', x: 320, y: 60, headers: ['x', 'x²'], rows: [['0', '0'], ['2', '4']] });
            const eq = new MathExpr({ id: 'g_eq', latex: 'f(x) = x^2', x: 0, y: -240, color: PALETTE.inkPure });
            c.stage.add(axes, tbl, eq);
            arcMove(c.timeline, eq, { x: -120, y: -240 }, { x: 120, y: -240 }, 40, { at: 0, duration: 5.0 });
            squashStretch(tbl, 1.15, { at: 1.0, duration: 1.0, timeline: c.timeline });
          },
        },
      );

      const origRandom = Math.random;
      const origNow = Date.now;
      Math.random = () => {
        throw new Error('Math.random() called during deterministic evaluate()');
      };
      Date.now = () => {
        throw new Error('Date.now() called during deterministic evaluate()');
      };
      try {
        for (const f of [0, 500, 120, 500, 120]) {
          comp.evaluate(f, evalCtx);
        }
      } finally {
        Math.random = origRandom;
        Date.now = origNow;
      }

      const importUrl = pathToFileURL(path.join(ctx.repoRoot, 'src', 'index.js')).href;
      const scenePath = path.join(ctx.tempDir, 't2-r5-04-seek-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE, Axes, Table, MathExpr, squashStretch, arcMove, followThrough } from ${JSON.stringify(importUrl)};

export const id = 't2-r5-04-seek-600';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 600;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const axes = new Axes({
    id: 'seek_axes',
    x: -320,
    y: 80,
    width: 600,
    height: 320,
    xRange: [-2, 2, 1],
    yRange: [-1, 4, 1],
  });
  axes.plot((x) => x * x, { stroke: PALETTE.accentSlate, strokeWidth: 2.5 });

  const table = new Table({
    id: 'seek_table',
    x: 340,
    y: 80,
    headers: ['t', 'f(t)'],
    rows: [['0', '0'], ['1', '1'], ['2', '4']],
    highlightCells: { '2,1': { color: PALETTE.accentAmber } },
  });

  const eq = new MathExpr({
    id: 'seek_math',
    latex: 'f(t) = t^2',
    x: 0,
    y: -250,
    fontSize: 44,
    color: PALETTE.inkPure,
  });

  stage.add(axes, table, eq);
  arcMove(timeline, eq, { x: -160, y: -250 }, { x: 160, y: -250 }, 50, { at: 0, duration: 9.0 });
  squashStretch(table, 1.12, { at: 1.5, duration: 1.2, timeline });
  followThrough(axes, eq, { at: 0, duration: 9.0, timeline, lagFrames: 9, offsetX: -320, offsetY: 330 });
}

export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );

      const sequence = [
        [0, 'f0.png'],
        [500, 'f500_a.png'],
        [120, 'f120_a.png'],
        [500, 'f500_b.png'],
        [120, 'f120_b.png'],
      ];

      const buffers = new Map();
      for (const [frame, outName] of sequence) {
        const outPath = path.join(ctx.tempDir, outName);
        const res = await ctx.cli.runFremion(['thumbnail', scenePath, '--frame', String(frame), '--out', outPath]);
        assert.equal(res.code, 0, `thumbnail frame ${frame} failed:\n${res.stderr}`);
        buffers.set(outName, await fs.readFile(outPath));
      }

      ctx.assert.assertBufferEqualDeterministic(buffers.get('f500_a.png'), buffers.get('f500_b.png'), 'Seek 0->500->120->500 frame 500');
      ctx.assert.assertBufferEqualDeterministic(buffers.get('f120_a.png'), buffers.get('f120_b.png'), 'Seek 120 pass 1 vs pass 2');
      assert.notEqual(
        Buffer.compare(buffers.get('f500_a.png'), buffers.get('f120_a.png')),
        0,
        'Expected frame 500 and frame 120 renders to differ under arcMove/followThrough',
      );
    },
  },

  {
    id: 'T2-R5-05',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'R5 G6 anti-slop / non-goal rejection and Law 2 loud failures (DirectorBrief, resolveEasing, Composition.evaluate, VisualAuditor >2 accents)',
    async run(ctx) {
      const {
        validateDirectorBrief,
        DirectorValidationError,
        resolveEasing,
        Composition,
        Stage,
        Timeline,
        TextNode,
        PALETTE,
        auditSceneGeometry,
      } = await loadSdk(ctx);

      const baseBrief = ctx.fixtures.makeDirectorBrief({ language: 'vi' });

      for (const disallowedDomain of ['nle', '3d-lut', 'karaoke', 'tiktok', 'slop', 'card-grid', 'powerpoint']) {
        assert.throws(
          () => validateDirectorBrief({ ...baseBrief, domain: disallowedDomain }),
          (err) => err instanceof DirectorValidationError,
          `Expected DirectorValidationError for disallowed domain "${disallowedDomain}"`,
        );
      }

      assert.throws(
        () => validateDirectorBrief({ ...baseBrief, accentBudget: ['#EAB308', '#60A5FA', '#F87171'] }),
        (err) => err instanceof DirectorValidationError,
      );

      assert.throws(
        () =>
          validateDirectorBrief({
            ...baseBrief,
            beats: [
              {
                id: 'beat_too_long',
                start: 0,
                end: 8.5,
                narration: 'Tĩnh quá lâu',
                sfx: ['chime'],
              },
            ],
          }),
        (err) => err instanceof DirectorValidationError,
      );

      assert.throws(() => resolveEasing('elastic.typo'), /Unknown easing preset/i);

      const comp = new Composition({ id: 't2-r5-05-comp', durationInFrames: 10, fps: 60 });
      const compCtx = await comp.setup();
      assert.throws(() => comp.evaluate(1.5, compCtx), TypeError);

      // VisualAuditor catches >2 chromatic accents
      const stage = new Stage({ width: 1920, height: 1080 });
      const tl = new Timeline({ fps: 60, duration: 1 });
      tl.registerRoot(stage.root);
      stage.add(
        new TextNode({ id: 'a1', text: 'Một', x: -400, y: 0, fontSize: 36, color: PALETTE.accentAmber }),
        new TextNode({ id: 'a2', text: 'Hai', x: 0, y: 0, fontSize: 36, color: PALETTE.accentSlate }),
        new TextNode({ id: 'a3', text: 'Ba', x: 400, y: 0, fontSize: 36, color: PALETTE.accentCoral }),
      );
      const geoReport = auditSceneGeometry(stage, tl, [0]);
      assert.equal(geoReport.passed, false);
      assert.ok(
        geoReport.violations.some((v) => v.rule === 'accent-budget' && v.severity === 'error'),
        `Expected accent-budget error violation, got ${JSON.stringify(geoReport.violations)}`,
      );
    },
  },

  {
    id: 'T2-R5-06',
    tier: 2,
    feature: 'R4-R5-GATES',
    name: 'Studio /assets/* path traversal containment (/../package.json, /%2e%2e/src/index.js, nonexistent asset -> 403/404 with zero server crash)',
    timeoutMs: 90_000,
    async run(ctx) {
      await assertFremionBinPresent(ctx);
      const scenePath = await ctx.fixtures.writeFremionScene(ctx.tempDir, {
        repoRoot: ctx.repoRoot,
        durationInFrames: 60,
      });

      const studio = await ctx.cli.startStudio(scenePath, { timeoutMs: 25_000 });
      try {
        // Use raw TCP/HTTP path without client-side dot-segment normalization
        const traversalAssets = await rawHttpGet(studio.baseUrl, '/assets/../package.json');
        assert.ok(
          traversalAssets.status === 403 || traversalAssets.status === 404,
          `Expected 403/404 for /assets/../package.json, got ${traversalAssets.status}`,
        );
        assert.equal(traversalAssets.body.includes('"name"'), false, 'Traversal leaked package.json contents');

        const traversalRoot = await rawHttpGet(studio.baseUrl, '/../package.json');
        assert.equal(traversalRoot.status, 403, `Expected 403 for /../package.json, got ${traversalRoot.status}`);

        const encodedTraversal = await rawHttpGet(studio.baseUrl, '/%2e%2e/src/index.js');
        assert.equal(encodedTraversal.status, 403, `Expected 403 for /%2e%2e/src/index.js, got ${encodedTraversal.status}`);

        const encodedAssetsTraversal = await rawHttpGet(studio.baseUrl, '/assets/%2e%2e/src/index.js');
        assert.equal(
          encodedAssetsTraversal.status,
          403,
          `Expected 403 for /assets/%2e%2e/src/index.js, got ${encodedAssetsTraversal.status}`,
        );

        const missingAsset = await rawHttpGet(studio.baseUrl, '/assets/maps/nonexistent.json');
        assert.equal(missingAsset.status, 404, `Expected 404 for /assets/maps/nonexistent.json, got ${missingAsset.status}`);

        // Verify Studio remains healthy after traversal attempts
        const healthRes = await fetch(`${studio.baseUrl}/api/scene`);
        assert.equal(healthRes.status, 200, `Expected Studio /api/scene 200 after traversal checks, got ${healthRes.status}`);
      } finally {
        await studio.stop();
      }
    },
  },
];
