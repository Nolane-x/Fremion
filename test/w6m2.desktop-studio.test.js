import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildStudioExe,
  discoverCscCompiler,
  generateObsidianIcoBuffer,
  MAX_STUDIO_EXE_BYTES,
} from '../scripts/build-studio-exe.mjs';
import { launchDesktopStudio } from '../src/studio/desktop-launcher.js';
import { startStudioServer } from '../src/studio/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FREMION_BIN = path.join(REPO_ROOT, 'bin', 'fremion.js');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 120 });
  }
}

function makeTestSceneSource({ id = 'w6m2-scene', title = 'Kiểm thử Desktop Studio'.normalize('NFC') } = {}) {
  return `import { PALETTE, TextNode, TimelineRuler } from ${JSON.stringify(INDEX_URL)};

export const id = ${JSON.stringify(id)};
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 90;

export async function setup(ctx) {
  const { stage, timeline } = ctx;
  const heading = new TextNode({
    id: 'heading',
    text: ${JSON.stringify(title)}.normalize('NFC'),
    x: 0,
    y: -60,
    fontSize: 44,
    color: PALETTE.inkPure,
    opacity: 1,
  });
  const ruler = new TimelineRuler({
    id: 'ruler',
    timeline,
    durationSec: durationInFrames / fps,
    chapters: [{ title: 'CHƯƠNG 1'.normalize('NFC'), time: 0 }],
  });
  stage.add(heading);
  stage.addHud(ruler);
  timeline.to(heading, { y: -80 }, { at: 0, duration: 0.4, ease: 'expo.out' });
}

export default { id, width, height, fps, durationInFrames, setup };
`;
}

function rawHttpGet({ port, pathname, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function rawHttpPost({ port, pathname, headers = {}, body = '{}' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function runCliSync(args, { cwd = REPO_ROOT, timeout = 20_000 } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [FREMION_BIN, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout,
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: err?.status ?? 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || err?.message || ''),
    };
  }
}

describe('W6-M2: Obsidian .ico synthesis & Windows Desktop Studio .exe build', () => {
  it('generates a deterministic multi-resolution Obsidian .ico (16, 32, 48 DIB + 256 PNG)', () => {
    const icoA = generateObsidianIcoBuffer();
    const icoB = generateObsidianIcoBuffer();
    assert.equal(Buffer.compare(icoA, icoB), 0, 'ICO generation must be deterministic');

    // ICONDIR header: Reserved=0, Type=1, Count=4
    assert.equal(icoA.readUInt16LE(0), 0);
    assert.equal(icoA.readUInt16LE(2), 1);
    assert.equal(icoA.readUInt16LE(4), 4);

    const expectedSizes = [16, 32, 48, 0]; // 0 denotes 256 in ICO spec
    for (let i = 0; i < expectedSizes.length; i++) {
      const entryOff = 6 + i * 16;
      assert.equal(icoA[entryOff], expectedSizes[i]);
      assert.equal(icoA[entryOff + 1], expectedSizes[i]);
      assert.equal(icoA.readUInt16LE(entryOff + 4), 1);
      assert.equal(icoA.readUInt16LE(entryOff + 6), 32);

      const bytesInRes = icoA.readUInt32LE(entryOff + 8);
      const imageOffset = icoA.readUInt32LE(entryOff + 12);
      assert.ok(bytesInRes > 40);
      assert.ok(imageOffset + bytesInRes <= icoA.length);

      if (i === 3) {
        // 256x256 PNG signature
        assert.deepEqual(
          Array.from(icoA.subarray(imageOffset, imageOffset + 8)),
          [137, 80, 78, 71, 13, 10, 26, 10],
        );
      } else {
        // BITMAPINFOHEADER size = 40
        assert.equal(icoA.readUInt32LE(imageOffset), 40);
      }
    }
  });

  it('discoverCscCompiler fails loudly on non-Windows or missing override path', () => {
    assert.throws(() => discoverCscCompiler({ platform: 'linux' }), /win32|csc\.exe/i);
    assert.throws(
      () => discoverCscCompiler({
        platform: 'win32',
        env: { FREMION_CSC_PATH: 'C:\\nonexistent\\csc.exe' },
        existsSync: () => false,
      }),
      /missing csc\.exe/i,
    );
  });

  if (process.platform === 'win32') {
    it('compiles dist/fremion-studio.exe < 200 KB and verifies --help, --version, and invalid-host rejection', () => {
      const exePath = path.join(REPO_ROOT, 'dist', 'fremion-studio.exe');
      return buildStudioExe({ outPath: exePath }).then((buildRes) => {
        assert.equal(buildRes.ok, true);
        assert.ok(buildRes.sizeBytes > 4096, `Unexpected tiny exe size: ${buildRes.sizeBytes}`);
        assert.ok(
          buildRes.sizeBytes < MAX_STUDIO_EXE_BYTES,
          `Expected < ${MAX_STUDIO_EXE_BYTES} bytes, got ${buildRes.sizeBytes}`,
        );

        const helpOut = execFileSync(exePath, ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
        const helpJson = JSON.parse(helpOut.trim());
        assert.equal(helpJson.ok, true);
        assert.equal(helpJson.name, 'fremion-studio');
        assert.match(helpJson.usage, /--pick-scene/);

        const verOut = execFileSync(exePath, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
        const verJson = JSON.parse(verOut.trim());
        assert.equal(verJson.ok, true);
        assert.equal(verJson.runtime, 'net4x');

        assert.throws(
          () => execFileSync(exePath, ['--host', '0.0.0.0'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 15_000,
            env: { ...process.env, FREMION_DESKTOP_NO_UI: '1' },
          }),
          /loopback|status 1/i,
        );
      });
    });

    it('executes full dist/fremion-studio.exe RunDesktopStudio lifecycle with --host ::1, trailing-backslash --root, and zero-orphan cleanup', async () => {
      await withTempDir('fm-w6m2-exe-run-', async (dir) => {
        const beforeTemp = new Set((await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-')));
        const exePath = path.join(REPO_ROOT, 'dist', 'fremion-studio.exe');
        await buildStudioExe({ outPath: exePath });

        const scenePath = path.join(dir, 'exe scene.js');
        await fs.writeFile(scenePath, makeTestSceneSource({ id: 'exe-lifecycle-scene' }), 'utf8');

        const receiptPath = path.join(dir, 'receipt.json');
        const mockCs = path.join(dir, 'MockBrowser.cs');
        const mockExe = path.join(dir, 'mock-browser.exe');
        await fs.writeFile(
          mockCs,
          `using System;
using System.IO;
using System.Net;
using System.Text;

class MockBrowser {
  static int Main(string[] args) {
    string appUrl = "";
    string userDataDir = "";
    foreach (string a in args) {
      if (a.StartsWith("--app=")) appUrl = a.Substring(6);
      if (a.StartsWith("--user-data-dir=")) userDataDir = a.Substring(16);
    }
    if (string.IsNullOrEmpty(appUrl) || string.IsNullOrEmpty(userDataDir) || !Directory.Exists(userDataDir)) {
      return 2;
    }
    string baseUrl = appUrl.Split('?')[0].TrimEnd('/');
    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/health");
    req.Method = "GET";
    req.Timeout = 5000;
    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
    using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) {
      string body = sr.ReadToEnd();
      File.WriteAllText(${JSON.stringify(receiptPath)}, appUrl + "\\n" + userDataDir + "\\n" + body, new UTF8Encoding(false));
    }
    return 0;
  }
}
`,
          'utf8',
        );

        const cscPath = discoverCscCompiler();
        execFileSync(cscPath, ['/nologo', '/target:exe', `/out:${mockExe}`, mockCs], {
          cwd: dir,
          windowsHide: true,
          timeout: 30_000,
        });

        const rootWithTrailingSlash = `${REPO_ROOT}\\`;
        execFileSync(
          exePath,
          [scenePath, '--root', rootWithTrailingSlash, '--host', '::1'],
          {
            cwd: dir,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 30_000,
            env: {
              ...process.env,
              FREMION_DESKTOP_NO_UI: '1',
              FREMION_DESKTOP_BROWSER: mockExe,
            },
          },
        );

        const receiptRaw = await fs.readFile(receiptPath, 'utf8');
        const [appUrlLine, profileDirLine, healthLine] = receiptRaw.trim().split(/\r?\n/);
        assert.match(appUrlLine, /^http:\/\/\[::1\]:\d+\/\?desktop=1$/);
        assert.match(path.basename(profileDirLine), /^fremion-desktop-/);
        const health = JSON.parse(healthLine);
        assert.equal(health.ok, true);
        assert.equal(health.mode, 'desktop');
        assert.equal(health.sceneId, 'exe-lifecycle-scene');

        // Profile dir created by exe must be completely removed on exit
        await assert.rejects(() => fs.access(profileDirLine), { code: 'ENOENT' });

        const afterTemp = (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-'));
        const leaked = afterTemp.filter((n) => !beforeTemp.has(n));
        assert.deepEqual(leaked, [], `Leaked fremion-desktop-* temp dirs: ${leaked.join(', ')}`);
      });
    });
  }
});

describe('W6-M2: Studio Desktop Server Security & Endpoints', () => {
  it('exposes /api/health & /api/desktop/health and blocks desktop mutations when desktopMode is false', async () => {
    await withTempDir('fm-w6m2-browser-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource({ id: 'browser-mode-scene' }), 'utf8');

      const studio = await startStudioServer(scenePath, { port: 0 });
      try {
        const h1 = await fetch(`${studio.url}/api/health`);
        assert.equal(h1.status, 200);
        const j1 = await h1.json();
        assert.equal(j1.ok, true);
        assert.equal(j1.mode, 'browser');
        assert.equal(j1.desktopEnabled, false);
        assert.equal(j1.sceneId, 'browser-mode-scene');

        const h2 = await fetch(`${studio.url}/api/desktop/health`);
        assert.equal(h2.status, 200);
        assert.deepEqual(await h2.json(), j1);

        const html = await (await fetch(`${studio.url}/`)).text();
        assert.doesNotMatch(html, /name="fremion-desktop-token"/);

        const rOpen = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scenePath }),
        });
        assert.equal(rOpen.status, 403);

        const rShut = await fetch(`${studio.url}/api/desktop/shutdown`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        assert.equal(rShut.status, 403);
      } finally {
        await studio.close();
      }
    });
  });

  it('enforces timing-safe desktop token, loopback Host/Origin, scene validation, picker cancel, and clean shutdown', async () => {
    await withTempDir('fm-w6m2-desktop-', async (dir) => {
      const sceneA = path.join(dir, 'scene-a.js');
      const sceneB = path.join(dir, 'scene-b.mjs');
      const badSyntax = path.join(dir, 'broken.js');
      const nonJs = path.join(dir, 'notes.txt');
      await fs.writeFile(sceneA, makeTestSceneSource({ id: 'scene-alpha', title: 'Cảnh Một'.normalize('NFC') }), 'utf8');
      await fs.writeFile(sceneB, makeTestSceneSource({ id: 'scene-beta', title: 'Cảnh Hai'.normalize('NFC') }), 'utf8');
      await fs.writeFile(badSyntax, 'export const bad = ;\n', 'utf8');
      await fs.writeFile(nonJs, 'not javascript\n', 'utf8');

      let pickerMode = 'cancel';
      let shutdownHookCalled = 0;
      const desktopToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

      const studio = await startStudioServer(null, {
        port: 0,
        desktopMode: true,
        desktopToken,
        openScenePicker: async () => {
          if (pickerMode === 'cancel') return { ok: true, cancelled: true };
          return { ok: true, cancelled: false, scenePath: sceneB };
        },
        onShutdown: () => {
          shutdownHookCalled += 1;
        },
      });

      try {
        // Optional scenePath in desktopMode boots cleanly on default scene
        const healthRes = await fetch(`${studio.url}/api/health`);
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.equal(health.ok, true);
        assert.equal(health.mode, 'desktop');
        assert.equal(health.desktopEnabled, true);
        assert.ok(health.scenePath && health.sceneId);
        assert.equal(JSON.stringify(health).includes(desktopToken), false);

        // /api/scene must NOT expose desktopToken
        const scenePayload = await (await fetch(`${studio.url}/api/scene`)).json();
        assert.equal(scenePayload.desktopMode, true);
        assert.equal(JSON.stringify(scenePayload).includes(desktopToken), false);

        // HTML bootstrap injects fremion-desktop-token meta only in desktopMode
        const html = await (await fetch(`${studio.url}/`)).text();
        assert.match(html, new RegExp(`meta name="fremion-desktop-token" content="${desktopToken}"`));

        // 403 checks: missing token, wrong token, different-length token, bad Origin, bad Host
        for (const [label, hdrs] of [
          ['missing-token', {}],
          ['wrong-token-same-len', { 'x-fremion-desktop-token': '0'.repeat(desktopToken.length) }],
          ['wrong-token-short', { 'x-fremion-desktop-token': 'short' }],
          ['bad-origin', { 'x-fremion-desktop-token': desktopToken, Origin: 'http://evil.example:8080' }],
          ['bad-host', { 'x-fremion-desktop-token': desktopToken, Host: 'evil.example' }],
        ]) {
          const r1 = await rawHttpPost({
            port: studio.port,
            pathname: '/api/desktop/open-scene',
            headers: hdrs,
            body: JSON.stringify({ scenePath: sceneA }),
          });
          assert.equal(r1.status, 403, `${label}: expected 403 on open-scene, got ${r1.status}`);

          const r2 = await rawHttpPost({
            port: studio.port,
            pathname: '/api/desktop/shutdown',
            headers: hdrs,
            body: '{}',
          });
          assert.equal(r2.status, 403, `${label}: expected 403 on shutdown, got ${r2.status}`);
        }

        // Open explicit sceneA
        const openA = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: JSON.stringify({ scenePath: sceneA }),
        });
        assert.equal(openA.status, 200);
        const openAJson = await openA.json();
        assert.equal(openAJson.ok, true);
        assert.equal(openAJson.cancelled, false);
        assert.equal(openAJson.id, 'scene-alpha');

        // Reject invalid / traversal / non-.js / missing scenes without clobbering active scene
        for (const [badPath, expectedStatuses] of [
          ['../outside.js', [403]],
          ['bad\0scene.js', [403]],
          [nonJs, [400]],
          [path.join(dir, 'does-not-exist.js'), [404]],
          [badSyntax, [422]],
        ]) {
          const rBad = await fetch(`${studio.url}/api/desktop/open-scene`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-fremion-desktop-token': desktopToken,
            },
            body: JSON.stringify({ scenePath: badPath }),
          });
          assert.ok(
            expectedStatuses.includes(rBad.status),
            `Expected ${expectedStatuses.join('/')} for "${badPath}", got ${rBad.status}`,
          );
        }

        // Active scene must still be scene-alpha
        const stillAlpha = await (await fetch(`${studio.url}/api/health`)).json();
        assert.equal(stillAlpha.sceneId, 'scene-alpha');

        // Cancelled picker returns { ok: true, cancelled: true } and preserves scene-alpha
        pickerMode = 'cancel';
        const rCancel = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: '{}',
        });
        assert.equal(rCancel.status, 200);
        assert.deepEqual(await rCancel.json(), { ok: true, cancelled: true });

        // Confirmed picker swaps to scene-beta
        pickerMode = 'pick';
        const rPick = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: '{}',
        });
        assert.equal(rPick.status, 200);
        const pickJson = await rPick.json();
        assert.equal(pickJson.ok, true);
        assert.equal(pickJson.id, 'scene-beta');

        // Graceful shutdown via /api/desktop/shutdown
        const rShut = await fetch(`${studio.url}/api/desktop/shutdown`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: '{}',
        });
        assert.equal(rShut.status, 200);
        assert.deepEqual(await rShut.json(), { ok: true, shuttingDown: true });

        await new Promise((r) => setTimeout(r, 100));
        assert.equal(shutdownHookCalled, 1);
      } finally {
        await studio.close();
      }
    });
  });
});

describe('W6-M2: launchDesktopStudio & CLI --desktop Integration', () => {
  it('validates CLI --desktop & --host flags and preserves required scenePath error when --desktop is omitted', () => {
    const helpRes = runCliSync(['studio', '--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /--desktop/);
    assert.match(helpRes.stdout, /--desktop-token/);
    assert.match(helpRes.stdout, /--host/);

    const missingSceneRes = runCliSync(['studio']);
    assert.notEqual(missingSceneRes.code, 0);
    assert.match(missingSceneRes.stderr, /scenePath|missing/i);

    const badHostRes = runCliSync(['studio', '--desktop', '--host', '0.0.0.0']);
    assert.notEqual(badHostRes.code, 0);
    assert.match(badHostRes.stderr, /loopback/i);

    const headlessWithoutDesktop = runCliSync(['studio', '--headless']);
    assert.notEqual(headlessWithoutDesktop.code, 0);
    assert.match(headlessWithoutDesktop.stderr, /--desktop/i);
  });

  it('supports IPv6 loopback hosts (::1 and [::1]) with bracketed URLs across startStudioServer', async () => {
    await withTempDir('fm-w6m2-ipv6-', async (dir) => {
      const scenePath = path.join(dir, 'ipv6-scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource({ id: 'ipv6-scene' }), 'utf8');

      for (const hostInput of ['::1', '[::1]']) {
        const srv = await startStudioServer(scenePath, { port: 0, host: hostInput, desktopMode: true });
        try {
          assert.match(srv.url, /^http:\/\/\[::1\]:\d+$/);
          const healthRes = await fetch(`${srv.url}/api/health`);
          assert.equal(healthRes.status, 200);
          const health = await healthRes.json();
          assert.equal(health.ok, true);
          assert.equal(health.mode, 'desktop');
          assert.equal(health.sceneId, 'ipv6-scene');
        } finally {
          await srv.close();
        }
      }
    });
  });

  it('launchDesktopStudio fails fast when browser binary exits immediately with error', async () => {
    const beforeTemp = new Set((await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-')));
    const startMs = Date.now();
    await assert.rejects(
      () => launchDesktopStudio({ browserBin: process.execPath, headless: true }),
      /exited (immediately|prematurely)/i,
    );
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs < 2500, `Expected fast fail < 2500ms, took ${elapsedMs}ms`);

    const afterTemp = (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-'));
    const leaked = afterTemp.filter((n) => !beforeTemp.has(n));
    assert.deepEqual(leaked, [], `Leaked fremion-desktop-* temp dirs: ${leaked.join(', ')}`);
  });

  it('launchDesktopStudio rejects non-loopback host, invalid port, and empty token loudly', async () => {
    await assert.rejects(() => launchDesktopStudio({ host: '0.0.0.0' }), /loopback/i);
    await assert.rejects(() => launchDesktopStudio({ port: 70000 }), /port/i);
    await assert.rejects(() => launchDesktopStudio({ desktopToken: '   ' }), /desktopToken/i);
  });

  it('launches isolated headless --app= session, switches scene, shuts down cleanly, and leaves zero temp dir leaks', async () => {
    await withTempDir('fm-w6m2-launcher-', async (dir) => {
      const scene1 = path.join(dir, 's1.js');
      const scene2 = path.join(dir, 's2.js');
      await fs.writeFile(scene1, makeTestSceneSource({ id: 'launcher-s1' }), 'utf8');
      await fs.writeFile(scene2, makeTestSceneSource({ id: 'launcher-s2' }), 'utf8');

      const handle = await launchDesktopStudio({
        scenePath: scene1,
        headless: true,
      });

      const tempDirPath = handle.userDataDir;
      try {
        assert.match(handle.url, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.ok(handle.browserPid > 0);
        assert.equal(handle.health.mode, 'desktop');
        assert.equal(handle.health.sceneId, 'launcher-s1');

        const openRes = await fetch(`${handle.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': handle.desktopToken,
          },
          body: JSON.stringify({ scenePath: scene2 }),
        });
        assert.equal(openRes.status, 200);
        const openJson = await openRes.json();
        assert.equal(openJson.id, 'launcher-s2');

        const shutRes = await fetch(`${handle.url}/api/desktop/shutdown`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': handle.desktopToken,
          },
          body: '{}',
        });
        assert.equal(shutRes.status, 200);
        await handle.closedPromise;
      } finally {
        await handle.close();
      }

      // Temp profile dir must be completely removed
      await assert.rejects(() => fs.access(tempDirPath), { code: 'ENOENT' });
    });
  });

  it('CLI fremion studio --desktop --headless --desktop-token boots without scenePath and exits 0 on /api/desktop/shutdown', async () => {
    const beforeTemp = new Set((await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-')));
    const token = 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100';

    const child = spawn(
      process.execPath,
      [FREMION_BIN, 'studio', '--desktop', '--headless', '--desktop-token', token],
      {
        cwd: REPO_ROOT,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    const exitPromise = new Promise((resolve) => {
      child.once('close', (code) => resolve(code ?? 1));
    });

    try {
      const deadline = Date.now() + 15_000;
      let studioUrl = null;
      while (Date.now() < deadline) {
        const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          studioUrl = m[0];
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(studioUrl, `CLI --desktop did not print URL. stdout=${stdout} stderr=${stderr}`);

      const health = await (await fetch(`${studioUrl}/api/health`)).json();
      assert.equal(health.ok, true);
      assert.equal(health.mode, 'desktop');

      const shut = await fetch(`${studioUrl}/api/desktop/shutdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fremion-desktop-token': token,
        },
        body: '{}',
      });
      assert.equal(shut.status, 200);

      const exitCode = await Promise.race([
        exitPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('CLI --desktop shutdown timed out')), 10_000)),
      ]);
      assert.equal(exitCode, 0, `Expected exit 0, got ${exitCode}\nstderr=${stderr}`);
    } finally {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }

    const afterTemp = (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('fremion-desktop-'));
    const leaked = afterTemp.filter((n) => !beforeTemp.has(n));
    assert.deepEqual(leaked, [], `Leaked fremion-desktop-* temp dirs: ${leaked.join(', ')}`);
  });
});

describe('W6-M2: Security, Race & Process-Tree Hardening Regressions', () => {
  it('blocks DNS rebinding Host, missing port Host, @ userinfo Host/Origin, unsafe desktopToken, and UNC scenePath', async () => {
    await withTempDir('fm-w6m2-hardening-', async (dir) => {
      const scenePath = path.join(dir, 'scene.js');
      await fs.writeFile(scenePath, makeTestSceneSource({ id: 'hardening-scene' }), 'utf8');

      // Unsafe desktopToken values rejected in startStudioServer, launchDesktopStudio, and CLI
      for (const badToken of ['bad"token', '<script>alert(1)</script>', 'short', 'has space token']) {
        await assert.rejects(
          () => startStudioServer(scenePath, { port: 0, desktopMode: true, desktopToken: badToken }),
          /desktopToken/i,
        );
        await assert.rejects(
          () => launchDesktopStudio({ scenePath, desktopToken: badToken, headless: true }),
          /desktopToken/i,
        );
        const cliBadTok = runCliSync(['studio', scenePath, '--desktop', '--headless', '--desktop-token', badToken]);
        assert.notEqual(cliBadTok.code, 0);
        assert.match(cliBadTok.stderr, /desktop-token/i);
      }

      const desktopToken = 'Abcdef_1234567890.Safe-Token';
      const studio = await startStudioServer(scenePath, {
        port: 0,
        desktopMode: true,
        desktopToken,
      });

      try {
        // Host hardening on GET / and GET /api/scene (blocks DNS rebinding & token leakage)
        const badHostCases = [
          ['dns-rebinding', `evil.example:${studio.port}`],
          ['missing-port', '127.0.0.1'],
          ['wrong-port', `127.0.0.1:${studio.port === 65534 ? 65533 : studio.port + 1}`],
          ['userinfo-at', `evil.com@127.0.0.1:${studio.port}`],
        ];
        for (const [label, hostHeader] of badHostCases) {
          const rRoot = await rawHttpGet({ port: studio.port, pathname: '/', headers: { Host: hostHeader } });
          assert.equal(rRoot.status, 403, `${label}: expected 403 on GET /, got ${rRoot.status}`);
          assert.equal(rRoot.text.includes(desktopToken), false, `${label}: GET / must not leak desktopToken`);

          const rScene = await rawHttpGet({ port: studio.port, pathname: '/api/scene', headers: { Host: hostHeader } });
          assert.equal(rScene.status, 403, `${label}: expected 403 on GET /api/scene, got ${rScene.status}`);
        }

        // @ userinfo in Host or Origin rejected on desktop mutations
        const rUserinfoHost = await rawHttpPost({
          port: studio.port,
          pathname: '/api/desktop/shutdown',
          headers: {
            Host: `evil.com@127.0.0.1:${studio.port}`,
            'x-fremion-desktop-token': desktopToken,
          },
        });
        assert.equal(rUserinfoHost.status, 403);

        const rUserinfoOrigin = await rawHttpPost({
          port: studio.port,
          pathname: '/api/desktop/shutdown',
          headers: {
            Host: `127.0.0.1:${studio.port}`,
            Origin: `http://evil.com@127.0.0.1:${studio.port}`,
            'x-fremion-desktop-token': desktopToken,
          },
        });
        assert.equal(rUserinfoOrigin.status, 403);

        // UNC network paths rejected with 400 on /api/desktop/open-scene
        for (const uncPath of ['\\\\server\\share\\scene.js', '//server/share/scene.js']) {
          const rUnc = await fetch(`${studio.url}/api/desktop/open-scene`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-fremion-desktop-token': desktopToken,
            },
            body: JSON.stringify({ scenePath: uncPath }),
          });
          assert.equal(rUnc.status, 400, `Expected 400 for UNC path "${uncPath}", got ${rUnc.status}`);
        }
      } finally {
        await studio.close();
      }
    });
  });

  it('discards stale in-flight reload() when sceneEpoch advances via /api/desktop/open-scene', async () => {
    await withTempDir('fm-w6m2-epoch-', async (dir) => {
      const slowScene = path.join(dir, 'slow.js');
      const nextScene = path.join(dir, 'next.js');
      await fs.writeFile(
        slowScene,
        `import { PALETTE, TextNode, TimelineRuler } from ${JSON.stringify(INDEX_URL)};
export const id = 'slow-scene';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  await new Promise((r) => setTimeout(r, 250));
  const t = new TextNode({ id: 't', text: 'Slow', x: 0, y: 0, fontSize: 40, color: PALETTE.inkPure });
  const r = new TimelineRuler({ id: 'r', timeline: ctx.timeline, durationSec: 1, chapters: [{ title: '1', time: 0 }] });
  ctx.stage.add(t);
  ctx.stage.addHud(r);
}
export default { id, width, height, fps, durationInFrames, setup };
`,
        'utf8',
      );
      await fs.writeFile(nextScene, makeTestSceneSource({ id: 'fast-next-scene' }), 'utf8');

      const desktopToken = 'epoch-test-token-12345678';
      const studio = await startStudioServer(slowScene, {
        port: 0,
        desktopMode: true,
        desktopToken,
      });

      try {
        // Start a slow reload() on slowScene, then switch to nextScene before reload completes
        const reloadPromise = studio.reload({ reason: 'manual' });
        await new Promise((r) => setTimeout(r, 30));

        const openRes = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: JSON.stringify({ scenePath: nextScene }),
        });
        assert.equal(openRes.status, 200);
        const openJson = await openRes.json();
        assert.equal(openJson.id, 'fast-next-scene');

        await reloadPromise;
        const health = await (await fetch(`${studio.url}/api/health`)).json();
        assert.equal(health.sceneId, 'fast-next-scene', 'Stale reload() must not clobber committed open-scene');

        // Overlapping open-scene: slowScene must not overwrite faster subsequent open-scene(nextScene)
        const slowOpenPromise = fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: JSON.stringify({ scenePath: slowScene }),
        });
        await new Promise((r) => setTimeout(r, 30));
        const fastOpenRes = await fetch(`${studio.url}/api/desktop/open-scene`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fremion-desktop-token': desktopToken,
          },
          body: JSON.stringify({ scenePath: nextScene }),
        });
        assert.equal(fastOpenRes.status, 200);
        const slowOpenRes = await slowOpenPromise;
        assert.equal(slowOpenRes.status, 409, 'Superseded open-scene must return 409');
        const healthAfterRace = await (await fetch(`${studio.url}/api/health`)).json();
        assert.equal(healthAfterRace.sceneId, 'fast-next-scene', 'Superseded open-scene must not clobber newer scene');
      } finally {
        await studio.close();
      }
    });
  });

  if (process.platform === 'win32') {
    it('buildStudioExe reports custom iconBytes when iconPath is provided', async () => {
      await withTempDir('fm-w6m2-custom-ico-', async (dir) => {
        const customIco = path.join(dir, 'custom.ico');
        const icoBuf = generateObsidianIcoBuffer();
        await fs.writeFile(customIco, icoBuf);
        const outExe = path.join(dir, 'custom-launcher.exe');
        const res = await buildStudioExe({ outPath: outExe, iconPath: customIco });
        assert.equal(res.ok, true);
        assert.equal(res.iconBytes, icoBuf.length);
      });
    });

    it('Win32 Job Object terminates node.exe and MockBrowser with 0 orphans when .exe is SIGKILLed', async () => {
      await withTempDir('fm-w6m2-jobobj-', async (dir) => {
        const exePath = path.join(REPO_ROOT, 'dist', 'fremion-studio.exe');
        await buildStudioExe({ outPath: exePath });

        const scenePath = path.join(dir, 'job-scene.js');
        await fs.writeFile(scenePath, makeTestSceneSource({ id: 'job-object-scene' }), 'utf8');

        const receiptPath = path.join(dir, 'job-receipt.txt');
        const mockCs = path.join(dir, 'LongMockBrowser.cs');
        const mockExe = path.join(dir, 'long-mock-browser.exe');
        await fs.writeFile(
          mockCs,
          `using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

class LongMockBrowser {
  static int Main(string[] args) {
    string appUrl = "";
    string userDataDir = "";
    foreach (string a in args) {
      if (a.StartsWith("--app=")) appUrl = a.Substring(6);
      if (a.StartsWith("--user-data-dir=")) userDataDir = a.Substring(16);
    }
    File.WriteAllText(
      ${JSON.stringify(receiptPath)},
      Process.GetCurrentProcess().Id + "\\n" + appUrl + "\\n" + userDataDir,
      new UTF8Encoding(false)
    );
    Thread.Sleep(60000);
    return 0;
  }
}
`,
          'utf8',
        );

        const cscPath = discoverCscCompiler();
        execFileSync(cscPath, ['/nologo', '/target:exe', `/out:${mockExe}`, mockCs], {
          cwd: dir,
          windowsHide: true,
          timeout: 30_000,
        });

        const exeProc = spawn(exePath, [scenePath, '--root', REPO_ROOT], {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            FREMION_DESKTOP_NO_UI: '1',
            FREMION_DESKTOP_BROWSER: mockExe,
          },
        });

        let mockPid = 0;
        let baseUrl = '';
        let profileDir = '';
        try {
          const deadline = Date.now() + 20_000;
          while (Date.now() < deadline) {
            try {
              const txt = await fs.readFile(receiptPath, 'utf8');
              const lines = txt.trim().split(/\r?\n/);
              if (lines.length >= 3) {
                mockPid = Number(lines[0]);
                baseUrl = lines[1].split('?')[0].replace(/\/$/, '');
                profileDir = lines[2];
                break;
              }
            } catch {
              // wait for receipt
            }
            if (exeProc.exitCode !== null) {
              throw new Error(`fremion-studio.exe exited early (${exeProc.exitCode})`);
            }
            await new Promise((r) => setTimeout(r, 80));
          }
          assert.ok(mockPid > 0, 'MockBrowser did not start in time');

          const healthRes = await fetch(`${baseUrl}/api/health`);
          assert.equal(healthRes.status, 200);

          // Externally kill ONLY the launcher .exe (no /T tree kill) -> Win32 Job Object must kill children
          const exitPromise = new Promise((resolve) => exeProc.once('close', resolve));
          exeProc.kill('SIGKILL');
          await exitPromise;

          // Poll briefly for OS kernel handle teardown
          const deathDeadline = Date.now() + 5000;
          let mockAlive = true;
          while (Date.now() < deathDeadline) {
            try {
              process.kill(mockPid, 0);
              await new Promise((r) => setTimeout(r, 50));
            } catch {
              mockAlive = false;
              break;
            }
          }
          assert.equal(mockAlive, false, `MockBrowser PID ${mockPid} survived SIGKILL of launcher`);

          // Studio Node server must also be dead
          await assert.rejects(() => fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) }));
        } finally {
          if (exeProc.exitCode === null) {
            try { exeProc.kill('SIGKILL'); } catch { /* ignore */ }
          }
          if (mockPid > 0) {
            try { process.kill(mockPid, 'SIGKILL'); } catch { /* ignore */ }
          }
          if (profileDir) {
            await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
          }
        }
      });
    });

    it('fremion-studio.exe ignores spoofed stdout URLs, omits token on /api/health, fails on bad FREMION_NODE_PATH/browser exit, and handles --pick-scene error without MessageBox', async () => {
      await withTempDir('fm-w6m2-cs-edges-', async (dir) => {
        const exePath = path.join(REPO_ROOT, 'dist', 'fremion-studio.exe');
        await buildStudioExe({ outPath: exePath });

        // 1. Missing FREMION_NODE_PATH fails loudly instead of falling back to PATH
        assert.throws(
          () => execFileSync(exePath, ['--root', REPO_ROOT], {
            cwd: dir,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 15_000,
            env: {
              ...process.env,
              FREMION_DESKTOP_NO_UI: '1',
              FREMION_NODE_PATH: path.join(dir, 'missing-node.exe'),
            },
          }),
          /FREMION_NODE_PATH|missing/i,
        );

        // 2. --pick-scene with unknown flag fails cleanly without MessageBox (even without FREMION_DESKTOP_NO_UI)
        const envWithoutNoUi = { ...process.env };
        delete envWithoutNoUi.FREMION_DESKTOP_NO_UI;
        assert.throws(
          () => execFileSync(exePath, ['--pick-scene', '--not-a-real-flag'], {
            cwd: dir,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 10_000,
            env: envWithoutNoUi,
          }),
          /Unknown option/i,
        );

        // 3. Spoofed stdout URLs before real Studio URL are ignored, /api/health has no desktop token,
        //    --disable-background-mode is passed, and non-zero browser exit propagates as failure
        const mockNodeCs = path.join(dir, 'MockNode.cs');
        const mockNodeExe = path.join(dir, 'mock-node.exe');
        const mockBrowserCs = path.join(dir, 'CheckBrowser.cs');
        const mockBrowserExe = path.join(dir, 'check-browser.exe');
        const nodeLogPath = path.join(dir, 'node-log.txt');
        const browserLogPath = path.join(dir, 'browser-log.txt');

        await fs.writeFile(
          mockNodeCs,
          `using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;

class MockNode {
  static int Main(string[] args) {
    TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    int port = ((IPEndPoint)listener.LocalEndpoint).Port;

    // Emit malicious/invalid URLs BEFORE the real loopback Studio URL
    Console.WriteLine("http://evil.example");
    Console.WriteLine("http://127.0.0.1");
    Console.WriteLine("http://@127.0.0.1:" + port);
    Console.WriteLine("http://evil.com@127.0.0.1:" + port);
    Console.WriteLine("http://127.0.0.1:" + port + "/malicious");
    Console.WriteLine("http://127.0.0.1:" + port);
    Console.Out.Flush();

    bool sawHealth = false;
    bool healthHadToken = false;
    while (true) {
      using (TcpClient client = listener.AcceptTcpClient())
      using (NetworkStream stream = client.GetStream()) {
        byte[] buf = new byte[4096];
        int read = stream.Read(buf, 0, buf.Length);
        string req = Encoding.UTF8.GetString(buf, 0, Math.Max(0, read));
        string lower = req.ToLowerInvariant();
        if (req.StartsWith("GET /api/health")) {
          sawHealth = true;
          if (lower.Contains("x-fremion-desktop-token")) healthHadToken = true;
          string json = "{\\"ok\\":true,\\"mode\\":\\"desktop\\"}";
          string resp = "HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + json.Length + "\\r\\nConnection: close\\r\\n\\r\\n" + json;
          byte[] outBytes = Encoding.UTF8.GetBytes(resp);
          stream.Write(outBytes, 0, outBytes.Length);
        } else if (req.StartsWith("POST /api/desktop/shutdown")) {
          string json = "{\\"ok\\":true,\\"shuttingDown\\":true}";
          string resp = "HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + json.Length + "\\r\\nConnection: close\\r\\n\\r\\n" + json;
          byte[] outBytes = Encoding.UTF8.GetBytes(resp);
          stream.Write(outBytes, 0, outBytes.Length);
          break;
        }
      }
    }
    File.WriteAllText(${JSON.stringify(nodeLogPath)}, port + "|" + sawHealth + "|" + healthHadToken, new UTF8Encoding(false));
    listener.Stop();
    return 0;
  }
}
`,
          'utf8',
        );

        await fs.writeFile(
          mockBrowserCs,
          `using System;
using System.IO;
using System.Text;

class CheckBrowser {
  static int Main(string[] args) {
    string joined = string.Join(" ", args);
    File.WriteAllText(${JSON.stringify(browserLogPath)}, joined, new UTF8Encoding(false));
    string exitCodeEnv = Environment.GetEnvironmentVariable("MOCK_BROWSER_EXIT") ?? "0";
    return int.Parse(exitCodeEnv);
  }
}
`,
          'utf8',
        );

        const cscPath = discoverCscCompiler();
        execFileSync(cscPath, ['/nologo', '/target:exe', `/out:${mockNodeExe}`, mockNodeCs], {
          cwd: dir,
          windowsHide: true,
          timeout: 30_000,
        });
        execFileSync(cscPath, ['/nologo', '/target:exe', `/out:${mockBrowserExe}`, mockBrowserCs], {
          cwd: dir,
          windowsHide: true,
          timeout: 30_000,
        });

        // Happy exit 0 with spoofed stdout lines before real URL
        execFileSync(exePath, ['--root', REPO_ROOT], {
          cwd: dir,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 20_000,
          env: {
            ...process.env,
            FREMION_DESKTOP_NO_UI: '1',
            FREMION_NODE_PATH: mockNodeExe,
            FREMION_DESKTOP_BROWSER: mockBrowserExe,
            MOCK_BROWSER_EXIT: '0',
          },
        });

        const [realPort, sawHealth, healthHadToken] = (await fs.readFile(nodeLogPath, 'utf8')).trim().split('|');
        assert.equal(sawHealth, 'True');
        assert.equal(healthHadToken, 'False', '/api/health must not receive x-fremion-desktop-token');
        const browserArgsText = await fs.readFile(browserLogPath, 'utf8');
        assert.ok(browserArgsText.includes(`--app=http://127.0.0.1:${realPort}/?desktop=1`), `Expected real port URL, got: ${browserArgsText}`);
        assert.ok(browserArgsText.includes('--disable-background-mode'), `Expected --disable-background-mode in: ${browserArgsText}`);

        // Browser non-zero exit must cause launcher to exit non-zero
        assert.throws(
          () => execFileSync(exePath, ['--root', REPO_ROOT], {
            cwd: dir,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 20_000,
            env: {
              ...process.env,
              FREMION_DESKTOP_NO_UI: '1',
              FREMION_NODE_PATH: mockNodeExe,
              FREMION_DESKTOP_BROWSER: mockBrowserExe,
              MOCK_BROWSER_EXIT: '7',
            },
          }),
          /code=7|status 1/i,
        );
      });
    });
  }
});
