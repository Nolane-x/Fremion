import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  createBeginFrameController,
  launchCdpBrowser,
} from '../src/render/cdp-client.js';
import { verifyMuxedMp4 } from '../src/render/ffmpeg-muxer.js';
import {
  computeProxyDimensions,
  computeSceneCacheKey,
  renderSceneToMp4,
  validateProxyScale,
} from '../src/render/headless-renderer.js';

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'fremion.js');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempWorkspace(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
}

describe('W5-M2 Hyper-Render v2 (beginFrame + --proxy)', () => {
  it('createBeginFrameController probes HeadlessExperimental.beginFrame, steps deterministically, and falls back cleanly on unavailability or runtime failure', async () => {
    assert.throws(() => createBeginFrameController(null, () => {}), TypeError);
    assert.throws(() => createBeginFrameController(() => {}, null), TypeError);

    // 1. Supported path: probe succeeds, beginFrame returns deterministic compositor frame
    const calls = [];
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6]);
    const fallbackBuf = Buffer.from('FALLBACK_SHOT');
    let fallbackCalls = 0;

    const supportedCtrl = createBeginFrameController(
      async (method, params) => {
        calls.push({ method, params });
        if (method === 'HeadlessExperimental.enable') return {};
        if (method === 'HeadlessExperimental.beginFrame') {
          if (params.noDisplayUpdates) return { hasDamage: false };
          const isJpg = params.screenshot?.format === 'jpeg';
          return {
            hasDamage: true,
            screenshotData: (isJpg ? fakeJpg : fakePng).toString('base64'),
          };
        }
        throw new Error(`Unexpected method ${method}`);
      },
      async () => {
        fallbackCalls++;
        return fallbackBuf;
      },
    );

    const probe1 = await supportedCtrl.probe();
    assert.deepEqual(probe1, { supported: true, reason: null });
    assert.equal(supportedCtrl.getState().supported, true);

    // Cached probe does not re-send CDP commands unless force: true
    const beforeCached = calls.length;
    const probeCached = await supportedCtrl.probe();
    assert.equal(probeCached.supported, true);
    assert.equal(calls.length, beforeCached);

    const f0 = await supportedCtrl.beginFrame({
      frameTimeTicks: 0,
      interval: 1000 / 60,
      format: 'png',
    });
    assert.equal(f0.usedBeginFrame, true);
    assert.equal(f0.hasDamage, true);
    assert.equal(f0.fallbackReason, null);
    assert.deepEqual(f0.buffer, fakePng);

    const f1 = await supportedCtrl.beginFrame({
      frameTimeTicks: 1000 / 60,
      interval: 1000 / 60,
      format: 'jpeg',
      quality: 92,
    });
    assert.equal(f1.usedBeginFrame, true);
    assert.deepEqual(f1.buffer, fakeJpg);
    assert.equal(fallbackCalls, 0);

    // Loud parameter validation
    await assert.rejects(() => supportedCtrl.beginFrame({ format: 'webp' }), RangeError);
    await assert.rejects(() => supportedCtrl.beginFrame({ format: 'jpeg', quality: 0 }), RangeError);
    await assert.rejects(() => supportedCtrl.beginFrame({ format: 'png', quality: 90 }), RangeError);
    await assert.rejects(() => supportedCtrl.beginFrame({ frameTimeTicks: -1 }), RangeError);
    await assert.rejects(() => supportedCtrl.beginFrame({ interval: 0 }), RangeError);

    // 2. Unsupported probe (-32601) -> clean automatic fallback (and loud throw when fallback: false)
    let unsupFallbackCalls = 0;
    const unsupportedCtrl = createBeginFrameController(
      async (method) => {
        throw new Error(`CDP ${method} failed (-32601): '${method}' wasn't found`);
      },
      async (shotOpts) => {
        unsupFallbackCalls++;
        return Buffer.from(`FALLBACK:${shotOpts.format}`);
      },
    );

    const probeUnsup = await unsupportedCtrl.probe();
    assert.equal(probeUnsup.supported, false);
    assert.match(probeUnsup.reason, /-32601|wasn't found/);

    await assert.rejects(
      () => unsupportedCtrl.beginFrame({ fallback: false }),
      /HeadlessExperimental\.beginFrame unavailable/,
    );

    const fb = await unsupportedCtrl.beginFrame({ format: 'jpeg', quality: 90, fallback: true });
    assert.equal(fb.usedBeginFrame, false);
    assert.equal(fb.buffer.toString('utf8'), 'FALLBACK:jpeg');
    assert.equal(unsupFallbackCalls, 1);

    // 3. Mid-stream runtime failure -> latches unsupported & falls back cleanly
    let bfCount = 0;
    let midFallbackCount = 0;
    const midFailCtrl = createBeginFrameController(
      async (method, params) => {
        if (method === 'HeadlessExperimental.enable') return {};
        if (method === 'HeadlessExperimental.beginFrame') {
          if (params.noDisplayUpdates) return { hasDamage: false };
          bfCount++;
          if (bfCount === 1) {
            return { hasDamage: true, screenshotData: fakePng.toString('base64') };
          }
          throw new Error('CDP HeadlessExperimental.beginFrame failed (-32000): Compositor detached');
        }
        throw new Error(`Unexpected ${method}`);
      },
      async () => {
        midFallbackCount++;
        return fallbackBuf;
      },
    );

    const okStep = await midFailCtrl.beginFrame({ format: 'png' });
    assert.equal(okStep.usedBeginFrame, true);
    const failStep = await midFailCtrl.beginFrame({ format: 'png', fallback: true });
    assert.equal(failStep.usedBeginFrame, false);
    assert.match(failStep.fallbackReason, /Compositor detached/);
    assert.deepEqual(failStep.buffer, fallbackBuf);
    assert.equal(midFailCtrl.getState().supported, false);
    assert.equal(midFallbackCount, 1);
  });

  it('real Chrome CDP probeBeginFrame + beginFrame({ fallback: true }) and DPR=0.5 logical geometry preservation operate cleanly with zero leaks', async () => {
    const cdp = await launchCdpBrowser({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    try {
      assert.equal(cdp.deviceScaleFactor, 1);
      const probe = await cdp.probeBeginFrame();
      assert.equal(typeof probe.supported, 'boolean');

      // Verify logical DOM geometry is bit-identical between DPR=1 and DPR=0.5
      await cdp.evaluate(() => {
        document.body.style.margin = '0';
        document.body.style.width = '1920px';
        document.body.style.height = '1080px';
        const el = document.createElement('div');
        el.id = 'probe-rect';
        el.style.position = 'absolute';
        el.style.left = '120px';
        el.style.top = '80px';
        el.style.width = '640px';
        el.style.height = '220px';
        document.body.appendChild(el);
      });
      const readMetrics = () => cdp.evaluate(() => {
        const r = document.getElementById('probe-rect').getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          dpr: window.devicePixelRatio,
          rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        };
      });
      const fullMetrics = await readMetrics();
      await cdp.setViewport(1920, 1080, 0.5);
      assert.equal(cdp.deviceScaleFactor, 0.5);
      const halfMetrics = await readMetrics();

      assert.equal(fullMetrics.innerWidth, 1920);
      assert.equal(fullMetrics.innerHeight, 1080);
      assert.equal(halfMetrics.innerWidth, 1920);
      assert.equal(halfMetrics.innerHeight, 1080);
      assert.equal(halfMetrics.dpr, 0.5);
      assert.deepEqual(halfMetrics.rect, fullMetrics.rect);

      const step = await cdp.beginFrame({
        frameTimeTicks: 0,
        interval: 1000 / 60,
        format: 'png',
        fallback: true,
      });
      assert.ok(Buffer.isBuffer(step.buffer));
      assert.equal(step.buffer[0], 0x89);
      assert.equal(step.buffer[1], 0x50);
    } finally {
      await cdp.close();
    }
  });

  it('validates proxy scale bounds, computes even scaled dimensions, and differentiates computeSceneCacheKey', async () => {
    assert.equal(validateProxyScale(undefined), 1);
    assert.equal(validateProxyScale(null), 1);
    assert.equal(validateProxyScale(1), 1);
    assert.equal(validateProxyScale(0.5), 0.5);
    assert.equal(validateProxyScale(0.25), 0.25);
    assert.equal(validateProxyScale(0.1), 0.1);

    for (const bad of [0, -0.5, 0.09, 1.01, NaN, Infinity, -Infinity, '0.5', {}]) {
      assert.throws(() => validateProxyScale(bad), RangeError, `Expected RangeError for proxy=${String(bad)}`);
    }

    const half = computeProxyDimensions(1920, 1080, 0.5);
    assert.equal(half.width, 960);
    assert.equal(half.height, 540);
    assert.equal(half.deviceScaleFactor, 0.5);
    assert.equal(half.needsExactScaleFilter, false);

    const quarter = computeProxyDimensions(1920, 1080, 0.25);
    assert.equal(quarter.width, 480);
    assert.equal(quarter.height, 270);
    assert.equal(quarter.deviceScaleFactor, 0.25);
    assert.equal(quarter.needsExactScaleFilter, false);

    const oddScale = computeProxyDimensions(1920, 1080, 0.33);
    assert.equal(oddScale.width, 634);
    assert.equal(oddScale.height, 356);
    assert.equal(oddScale.width % 2, 0);
    assert.equal(oddScale.height % 2, 0);
    assert.equal(oddScale.needsExactScaleFilter, true);

    await withTempWorkspace('fremion-proxy-cache-', async (dir) => {
      const paletteUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'palette.js')).href;
      const scenePath = path.join(dir, 'cache-proxy.mjs');
      await fs.writeFile(
        scenePath,
        `import { PALETTE } from ${JSON.stringify(paletteUrl)};
export const id = 'ProxyCacheTest';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 10;
export function setup() { return PALETTE.inkPure; }
`,
        'utf8',
      );

      const sceneDef = {
        id: 'ProxyCacheTest',
        width: 1920,
        height: 1080,
        fps: 60,
        durationInFrames: 10,
        scenePath,
        sceneDir: dir,
      };
      const baseParams = {
        crf: 18,
        preset: 'fast',
        imageFormat: 'jpeg',
        jpegQuality: 94,
        dedupStaticFrames: true,
        dedupGrain: false,
        mastering: false,
        reverb: null,
      };

      const keyFull = await computeSceneCacheKey(sceneDef, { ...baseParams, proxy: 1 }, {});
      const keyHalf = await computeSceneCacheKey(sceneDef, { ...baseParams, proxy: 0.5 }, {});
      const keyQuarter = await computeSceneCacheKey(sceneDef, { ...baseParams, proxy: 0.25 }, {});
      const keyHalfRepeat = await computeSceneCacheKey(sceneDef, { ...baseParams, proxy: 0.5 }, {});

      assert.equal(keyHalf, keyHalfRepeat);
      assert.notEqual(keyFull, keyHalf, 'proxy=0.5 cache key must differ from full-res proxy=1');
      assert.notEqual(keyHalf, keyQuarter, 'proxy=0.5 cache key must differ from proxy=0.25');
      assert.notEqual(keyFull, keyQuarter, 'proxy=0.25 cache key must differ from full-res proxy=1');
    });
  });

  it('CLI render --help documents --proxy and rejects invalid --proxy scales loudly', async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, '--help'], {
      windowsHide: true,
      timeout: 10_000,
    });
    assert.match(stdout, /--proxy/);

    await withTempWorkspace('fremion-cli-proxy-err-', async (dir) => {
      const dummy = path.join(dir, 'scene.mjs');
      await fs.writeFile(
        dummy,
        `export const id = 'Dummy'; export const width = 640; export const height = 360; export const fps = 30; export const durationInFrames = 4; export function setup() {}`,
        'utf8',
      );
      const out = path.join(dir, 'out.mp4');

      for (const bad of ['0', '0.05', '1.5', '-0.2', 'abc']) {
        await assert.rejects(
          () => execFileAsync(process.execPath, [CLI_PATH, 'render', dummy, '--out', out, '--proxy', bad], {
            windowsHide: true,
            timeout: 15_000,
          }),
          (err) => {
            assert.notEqual(err.code, 0);
            assert.match(String(err.stderr || err.message), /--proxy/i);
            return true;
          },
          `Expected CLI render --proxy ${bad} to fail loudly`,
        );
      }
    });
  });

  it('real Chrome --proxy 0.5 render produces 960x540 MP4 while preserving exact 1920x1080 logical stage geometry and never falsely deduping W5-M2 sim nodes', async () => {
    await withTempWorkspace('fremion-proxy-render-', async (dir) => {
      const scenePath = path.join(dir, 'proxy-scene.mjs');
      await fs.writeFile(
        scenePath,
        `import {
  PALETTE,
  TextNode,
  MathExpr,
  createNewtonsCradle,
} from ${JSON.stringify(INDEX_URL)};

export const id = 'ProxyVerify1080p';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 6;

export async function setup(ctx) {
  const title = new TextNode({
    id: 'proxy_title',
    text: 'Động lực học chuẩn 1080p',
    x: 0,
    y: -300,
    fontSize: 44,
    color: PALETTE.inkPure,
    renderGate: ctx.renderGate,
  });
  const formula = new MathExpr({
    id: 'proxy_formula',
    latex: 'E = \\\\frac{1}{2}mv^2',
    x: 0,
    y: 260,
    fontSize: 40,
    color: PALETTE.accentAmber,
    renderGate: ctx.renderGate,
  });
  const cradle = createNewtonsCradle({
    id: 'proxy_cradle',
    x: 0,
    y: -20,
    count: 4,
    radius: 18,
    length: 140,
    anchorY: -90,
    durationInFrames,
    fps,
    seed: 42,
  });
  cradle.bake(durationInFrames);
  ctx.stage.add(title, cradle, formula);
}
`,
        'utf8',
      );

      // 1. Direct API render at proxy = 0.5 (1920x1080 -> 960x540)
      const outHalf = path.join(dir, 'out-half.mp4');
      const resHalf = await renderSceneToMp4(scenePath, {
        outPath: outHalf,
        proxy: 0.5,
        dedupStaticFrames: true,
        beginFrame: 'auto',
      });

      assert.equal(resHalf.width, 960);
      assert.equal(resHalf.height, 540);
      assert.equal(resHalf.logicalWidth, 1920);
      assert.equal(resHalf.logicalHeight, 1080);
      assert.equal(resHalf.proxy, 0.5);
      assert.equal(resHalf.durationInFrames, 6);
      assert.equal(resHalf.probe.width, 960);
      assert.equal(resHalf.probe.height, 540);
      assert.equal(resHalf.probe.nbFrames, 6);
      assert.ok(Math.abs(resHalf.probe.videoDuration - 6 / 60) < 0.05);
      // PhysicsWorld2D has isTimeDependent=true -> must NOT be falsely deduplicated!
      assert.equal(resHalf.stats.capturedFrames, 6);
      assert.equal(resHalf.stats.reusedFrames, 0);
      assert.equal(resHalf.stats.beginFrame.mode, 'auto');

      // 2. Non-divisor proxy = 0.33 (1920x1080 -> 634x356 even MP4 via exact scale filter)
      const outOdd = path.join(dir, 'out-33.mp4');
      const resOdd = await renderSceneToMp4(scenePath, {
        outPath: outOdd,
        proxy: 0.33,
        range: { start: 0, end: 1 },
      });
      assert.equal(resOdd.width, 634);
      assert.equal(resOdd.height, 356);
      assert.equal(resOdd.probe.width, 634);
      assert.equal(resOdd.probe.height, 356);
      assert.equal(resOdd.probe.nbFrames, 2);

      // 3. CLI render --proxy 0.5
      const outCli = path.join(dir, 'out-cli-half.mp4');
      const { stdout } = await execFileAsync(
        process.execPath,
        [CLI_PATH, 'render', scenePath, '--out', outCli, '--proxy', '0.5', '--range', '0:1'],
        { windowsHide: true, timeout: 120_000 },
      );
      assert.match(stdout, /960x540/);
      assert.match(stdout, /proxy=0\.5/);
      const cliProbe = await verifyMuxedMp4(outCli, { width: 960, height: 540, fps: 60 });
      assert.equal(cliProbe.width, 960);
      assert.equal(cliProbe.height, 540);
      assert.equal(cliProbe.nbFrames, 2);
    });
  });

  it('createBeginFrameController enforces strictly monotonic frameTimeTicks across probe() and subsequent beginFrame() calls', async () => {
    const sentTicks = [];
    let strictLastTick = -1;
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 8, 9]);

    const ctrl = createBeginFrameController(
      async (method, params) => {
        if (method === 'HeadlessExperimental.enable') return {};
        if (method === 'HeadlessExperimental.beginFrame') {
          if (params.frameTimeTicks <= strictLastTick) {
            throw new Error(`Non-monotonic frameTimeTicks: ${params.frameTimeTicks} <= ${strictLastTick}`);
          }
          strictLastTick = params.frameTimeTicks;
          sentTicks.push(params.frameTimeTicks);
          if (params.noDisplayUpdates) return { hasDamage: false };
          return { hasDamage: true, screenshotData: fakePng.toString('base64') };
        }
        throw new Error(`Unexpected method ${method}`);
      },
      async () => Buffer.from('FALLBACK'),
    );

    const probe = await ctrl.probe();
    assert.equal(probe.supported, true);

    // Frame 0 passing frameTimeTicks: 0 after probe() must still step strictly > probe's tick
    const f0 = await ctrl.beginFrame({ frameTimeTicks: 0, interval: 1000 / 60, format: 'png' });
    assert.equal(f0.usedBeginFrame, true);

    // Repeated 0 or smaller tick must also be shifted strictly monotonic
    const f1 = await ctrl.beginFrame({ frameTimeTicks: 0, interval: 1000 / 60, format: 'png' });
    assert.equal(f1.usedBeginFrame, true);

    // Explicit monotonic tick continues cleanly
    const f2 = await ctrl.beginFrame({ frameTimeTicks: 100, interval: 1000 / 60, format: 'png' });
    assert.equal(f2.usedBeginFrame, true);

    // Omitted frameTimeTicks advances by interval from lastFrameTimeTicks
    const f3 = await ctrl.beginFrame({ interval: 1000 / 60, format: 'png' });
    assert.equal(f3.usedBeginFrame, true);

    assert.equal(sentTicks.length, 5); // 1 probe + 4 frames
    for (let i = 1; i < sentTicks.length; i++) {
      assert.ok(
        sentTicks[i] > sentTicks[i - 1],
        `Expected strictly monotonic sentTicks[${i}] (${sentTicks[i]}) > sentTicks[${i - 1}] (${sentTicks[i - 1]})`,
      );
    }
    assert.equal(ctrl.getState().lastFrameTimeTicks, sentTicks[sentTicks.length - 1]);

    // Calling beginFrame({ frameTimeTicks: 0 }) directly without prior probe() auto-probes then steps strictly monotonic
    const autoTicks = [];
    let autoLastTick = -1;
    const autoCtrl = createBeginFrameController(
      async (method, params) => {
        if (method === 'HeadlessExperimental.enable') return {};
        if (method === 'HeadlessExperimental.beginFrame') {
          if (params.frameTimeTicks <= autoLastTick) {
            throw new Error(`Non-monotonic auto frameTimeTicks: ${params.frameTimeTicks} <= ${autoLastTick}`);
          }
          autoLastTick = params.frameTimeTicks;
          autoTicks.push(params.frameTimeTicks);
          if (params.noDisplayUpdates) return { hasDamage: false };
          return { hasDamage: true, screenshotData: fakePng.toString('base64') };
        }
        throw new Error(`Unexpected method ${method}`);
      },
      async () => Buffer.from('FALLBACK'),
    );
    const auto0 = await autoCtrl.beginFrame({ frameTimeTicks: 0, interval: 1000 / 60, format: 'png' });
    const auto1 = await autoCtrl.beginFrame({ frameTimeTicks: 1000 / 60, interval: 1000 / 60, format: 'png' });
    assert.equal(auto0.usedBeginFrame, true);
    assert.equal(auto1.usedBeginFrame, true);
    assert.equal(autoTicks.length, 3); // auto-probe + 2 frames
    assert.ok(autoTicks[1] > autoTicks[0] && autoTicks[2] > autoTicks[1]);
  });
});
