import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import {
  APP_ID,
  APP_NAME,
  MAX_STUDIO_EXE_BYTES,
  buildIcnsFromPng,
  desktopExecQuote,
  getStudioInstallStatus,
  installStudio,
  resolveInstallLayout,
  uninstallStudio,
} from '../src/studio/installer.js';
import {
  createDeterministicTarBuffer,
  packageStudioRelease,
  splitTarPath,
} from '../scripts/package-studio-release.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FREMION_BIN = path.join(REPO_ROOT, 'bin', 'fremion.js');
const DEFAULT_EXE_PATH = path.join(REPO_ROOT, 'dist', 'fremion-studio.exe');
const INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'index.js')).href;
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 120 });
  }
}

async function fileExists(p) {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function parsePngHeader(buf) {
  assert.ok(buf.byteLength >= 24, 'PNG buffer too short');
  assert.equal(buf.subarray(0, 8).equals(PNG_SIG), true, 'Invalid PNG magic signature');
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', 'First PNG chunk must be IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

function parseUstarTarEntries(tarBuf) {
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tarBuf.byteLength) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const mode = Number.parseInt(header.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim(), 8);
    const size = Number.parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);
    const mtime = Number.parseInt(header.subarray(136, 148).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);
    const typeflag = String.fromCharCode(header[156]);
    const magic = header.subarray(257, 263).toString('ascii');
    assert.equal(magic, 'ustar\0', `Expected POSIX ustar magic for entry "${fullName}"`);

    const storedChk = Number.parseInt(header.subarray(148, 156).toString('ascii').replace(/[\0 ]+$/, '').trim(), 8);
    let computedChk = 0;
    for (let i = 0; i < 512; i++) {
      computedChk += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    assert.equal(storedChk, computedChk, `Invalid ustar header checksum for "${fullName}"`);

    offset += 512;
    const data = size > 0 ? tarBuf.subarray(offset, offset + size) : Buffer.alloc(0);
    offset += Math.ceil(size / 512) * 512;
    entries.push({ name: fullName, mode, size, mtime, typeflag, data });
  }
  return entries;
}

function readWindowsLnkUnicode(lnkPath) {
  const ps = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$cs = @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Runtime.InteropServices.ComTypes;',
    'using System.Text;',
    'namespace FremionShortcutTestRead {',
    '    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] internal class ShellLink {}',
    '    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]',
    '    internal interface IShellLinkW {',
    '        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);',
    '        void GetIDList(out IntPtr ppidl); void SetIDList(IntPtr pidl);',
    '        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);',
    '        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);',
    '        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);',
    '        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);',
    '        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);',
    '        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);',
    '        void GetHotkey(out short pwHotkey); void SetHotkey(short wHotkey);',
    '        void GetShowCmd(out int piShowCmd); void SetShowCmd(int iShowCmd);',
    '        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);',
    '        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);',
    '        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);',
    '        void Resolve(IntPtr hwnd, uint fFlags);',
    '        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);',
    '    }',
    '    public static class Reader {',
    '        public static string[] Read(string p) {',
    '            var l = (IShellLinkW)new ShellLink();',
    '            try {',
    '                ((IPersistFile)l).Load(p, 0);',
    '                var target = new StringBuilder(1024); l.GetPath(target, target.Capacity, IntPtr.Zero, 0);',
    '                var args = new StringBuilder(1024); l.GetArguments(args, args.Capacity);',
    '                var wd = new StringBuilder(1024); l.GetWorkingDirectory(wd, wd.Capacity);',
    '                var desc = new StringBuilder(1024); l.GetDescription(desc, desc.Capacity);',
    '                var icon = new StringBuilder(1024); int ii; l.GetIconLocation(icon, icon.Capacity, out ii);',
    '                return new[] { target.ToString(), args.ToString(), wd.ToString(), desc.ToString(), icon.ToString(), ii.ToString() };',
    '            } finally { Marshal.FinalReleaseComObject(l); }',
    '        }',
    '    }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $cs -Language CSharp',
    '$vals = [FremionShortcutTestRead.Reader]::Read($env:FM_LNK_PATH)',
    '@{ target=$vals[0]; args=$vals[1]; workDir=$vals[2]; desc=$vals[3]; iconPath=$vals[4]; iconIdx=[int]$vals[5] } | ConvertTo-Json -Compress',
  ].join('\n');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    env: { ...process.env, FM_LNK_PATH: lnkPath },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  return JSON.parse(out.trim());
}

function makeMinimalSceneSource() {
  return `import { PALETTE, TextNode } from ${JSON.stringify(INDEX_URL)};
export const id = 'w10m5_pwa_test';
export const width = 1920;
export const height = 1080;
export const fps = 60;
export const durationInFrames = 60;
export async function setup(ctx) {
  ctx.stage.add(new TextNode({
    id: 'title',
    text: 'Fremion Studio PWA'.normalize('NFC'),
    x: 0,
    y: 0,
    fontSize: 40,
    color: PALETTE.inkPure,
    opacity: 1,
  }));
}
export default { id, width, height, fps, durationInFrames, setup };
`;
}

describe('W10-M5 / ADR-047 — Cross-Platform Installer Validation & Layout', () => {
  it('rejects unsupported platforms, empty/traversal prefixes, and missing exe loudly', async () => {
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'solaris', prefix: os.tmpdir() }),
      /Unsupported platform/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'linux', prefix: '' }),
      /cannot be empty/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'darwin', prefix: '   ' }),
      /cannot be empty/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'win32', prefix: `${os.tmpdir()}${path.sep}..${path.sep}escape` }),
      /path traversal/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'linux', prefix: '../escape' }),
      /path traversal/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'linux', prefix: 'foo\0bar' }),
      /control characters/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'linux', prefix: 'foo\nbar' }),
      /control characters/i,
    );
    await assert.rejects(
      async () => resolveInstallLayout({ platform: 'linux', prefix: 'foo\rbar' }),
      /control characters/i,
    );

    // Preserve trailing space in valid prefix instead of silently trimming it
    const spacedPrefix = path.join(os.tmpdir(), 'fremion-trailing-space ');
    const spacedLayout = resolveInstallLayout({ platform: 'linux', prefix: spacedPrefix });
    assert.equal(spacedLayout.prefix.endsWith(' '), true, 'Valid trailing space in prefix must be preserved');

    // Consistent path separators for win32 layout across POSIX homeDir and Windows localAppData
    const winFromPosixHome = resolveInstallLayout({ platform: 'win32', homeDir: '/var/tmp/mock-runner', localAppData: '', appData: '' });
    assert.equal(winFromPosixHome.installDir.includes('/'), false, 'win32 layout must not mix / and \\');
    assert.match(winFromPosixHome.launcherPath, /\\FremionStudio\\fremion-studio\.exe$/);
    const mockWinLocalAppData = path.win32.join('C:', 'Profiles', 'MockAccount', 'AppData', 'Local');
    const mockWinAppData = path.win32.join('C:', 'Profiles', 'MockAccount', 'AppData', 'Roaming');
    const winFromLocalAppData = resolveInstallLayout({
      platform: 'win32',
      localAppData: mockWinLocalAppData,
      appData: mockWinAppData,
    });
    assert.equal(winFromLocalAppData.installDir, path.win32.join(mockWinLocalAppData, 'FremionStudio'));
    assert.equal(winFromLocalAppData.installDir.includes('/'), false, 'win32 layout must not mix / and \\');

    // Linux XDG_DATA_HOME honored when absolute & !usingPrefix
    if (process.platform !== 'win32') {
      const xdgLayout = resolveInstallLayout({
        platform: 'linux',
        homeDir: '/var/tmp/mock-account',
        xdgDataHome: '/custom/xdg-share',
      });
      assert.equal(xdgLayout.desktopEntryPath, '/custom/xdg-share/applications/fremion-studio.desktop');
      assert.equal(xdgLayout.manifestPath, '/custom/xdg-share/fremion-studio/manifest.json');
    } else {
      const xdgLayoutWin = resolveInstallLayout({
        platform: 'linux',
        homeDir: path.win32.join('C:', 'Profiles', 'MockAccount'),
        xdgDataHome: 'C:\\custom\\xdg-share',
      });
      assert.equal(xdgLayoutWin.desktopEntryPath, 'C:\\custom\\xdg-share\\applications\\fremion-studio.desktop');
      assert.equal(xdgLayoutWin.manifestPath, 'C:\\custom\\xdg-share\\fremion-studio\\manifest.json');
    }

    // Desktop Entry Spec two-pass escaping for Exec=
    assert.equal(
      desktopExecQuote('a\\b"c`d$e%f'),
      '"a\\\\\\\\b\\\\"c\\\\`d\\\\$e%%f"',
    );

    await withTempDir('fremion-w10m5-missing-exe-', async (tmp) => {
      const missingExe = path.join(tmp, 'does-not-exist.exe');
      await assert.rejects(
        () => installStudio({
          platform: 'win32',
          prefix: path.join(tmp, 'prefix'),
          engineRoot: REPO_ROOT,
          exeSourcePath: missingExe,
          shortcuts: false,
        }),
        /Missing required Windows launcher/i,
      );

      // Non-MZ exe must be rejected loudly
      const nonMzExe = path.join(tmp, 'fake.exe');
      await fs.writeFile(nonMzExe, Buffer.from('NOPE-NOT-A-PE-BINARY'));
      await assert.rejects(
        () => installStudio({
          platform: 'win32',
          prefix: path.join(tmp, 'prefix-nomz'),
          engineRoot: REPO_ROOT,
          exeSourcePath: nonMzExe,
          shortcuts: false,
        }),
        /missing valid MZ/i,
      );

      // Oversized exe (>= 204,800 bytes) must be rejected loudly
      const bigExe = path.join(tmp, 'oversized.exe');
      await fs.writeFile(bigExe, Buffer.alloc(MAX_STUDIO_EXE_BYTES, 0x41));
      await assert.rejects(
        () => installStudio({
          platform: 'win32',
          prefix: path.join(tmp, 'prefix-big'),
          engineRoot: REPO_ROOT,
          exeSourcePath: bigExe,
          shortcuts: false,
        }),
        /exceeds maximum budget/i,
      );
    });
  });

  it('installs, verifies, detects tampering, and safely uninstalls on win32 (real .exe + .lnk on Windows)', async () => {
    await withTempDir('fremion-w10m5-win32-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const siblingFile = path.join(prefix, 'user-scene.js');
      await fs.mkdir(prefix, { recursive: true });
      await fs.writeFile(siblingFile, '// preserve user data\n', 'utf8');

      const exeSourcePath = path.join(tmp, 'fremion-studio.exe');
      if (process.platform === 'win32') {
        const { buildStudioExe } = await import('../scripts/build-studio-exe.mjs');
        const built = await buildStudioExe({ repoRoot: REPO_ROOT, outPath: exeSourcePath });
        assert.ok(built.sizeBytes > 0 && built.sizeBytes < MAX_STUDIO_EXE_BYTES, `Expected exe < 200 KB, got ${built.sizeBytes}`);
      } else {
        // Cross-OS CI fallback for sandboxed win32 contract verification
        await fs.writeFile(exeSourcePath, Buffer.from('MZ-CROSS-OS-WIN32-TEST-STUB'));
      }

      const installed = await installStudio({
        platform: 'win32',
        prefix,
        engineRoot: REPO_ROOT,
        exeSourcePath,
        shortcuts: true,
        nowIso: '2026-12-22T00:00:00.000Z',
      });
      assert.equal(installed.ok, true);
      assert.equal(installed.installed, true);
      assert.equal(installed.platform, 'win32');
      assert.ok(installed.sizeBytes > 0 && installed.sizeBytes < MAX_STUDIO_EXE_BYTES);
      assert.equal(installed.shortcuts.length, 2);

      // Verify real .lnk binaries on Windows, deterministic .lnk.json descriptors cross-OS
      for (const sc of installed.shortcuts) {
        const scBuf = await fs.readFile(sc.path);
        assert.ok(scBuf.byteLength > 0);
        if (process.platform === 'win32') {
          assert.equal(sc.kind, 'lnk');
          assert.ok(sc.path.endsWith('.lnk'));
          // MS-SHLLINK HeaderSize = 0x0000004C
          assert.equal(scBuf.readUInt32LE(0), 0x4c, `Expected valid Windows .lnk header at ${sc.path}`);
        } else {
          assert.equal(sc.kind, 'descriptor');
          assert.ok(sc.path.endsWith('.lnk.json'));
        }
      }

      // Duplicate install without force must throw loudly
      await assert.rejects(
        () => installStudio({
          platform: 'win32',
          prefix,
          engineRoot: REPO_ROOT,
          exeSourcePath,
          shortcuts: false,
        }),
        /already installed/i,
      );

      // Status healthy + hash OK
      const statusOk = await getStudioInstallStatus({ platform: 'win32', prefix, verifyHash: true });
      assert.equal(statusOk.installed, true);
      assert.equal(statusOk.healthy, true);
      assert.equal(statusOk.hashOk, true);
      assert.deepEqual(statusOk.issues, []);

      // Tamper with installed exe -> hashOk === false, healthy === false
      await fs.appendFile(installed.launcherPath, Buffer.from([0x00]));
      const statusBad = await getStudioInstallStatus({ platform: 'win32', prefix, verifyHash: true });
      assert.equal(statusBad.installed, true);
      assert.equal(statusBad.healthy, false);
      assert.equal(statusBad.hashOk, false);
      assert.ok(statusBad.issues.some((i) => /SHA-256 mismatch/i.test(i)));

      // Dry run uninstall leaves files intact and orders manifest.json strictly last
      const dry = await uninstallStudio({ platform: 'win32', prefix, dryRun: true });
      assert.equal(dry.dryRun, true);
      assert.ok(dry.wouldRemove.length >= 4);
      const dryFiles = dry.wouldRemove.filter((p) => p !== installed.installDir);
      assert.equal(dryFiles[dryFiles.length - 1], installed.manifestPath, 'manifest.json must be removed strictly last');
      assert.equal(await fileExists(installed.launcherPath), true);

      // Force reinstall with shortcuts: false must remove orphaned prior shortcuts
      const reinstalled = await installStudio({
        platform: 'win32',
        prefix,
        engineRoot: REPO_ROOT,
        exeSourcePath,
        shortcuts: false,
        force: true,
        nowIso: '2026-12-22T01:00:00.000Z',
      });
      assert.equal(reinstalled.shortcuts.length, 0);
      for (const sc of installed.shortcuts) {
        assert.equal(await fileExists(sc.path), false, `Orphaned shortcut must be removed on force reinstall: ${sc.path}`);
      }

      // Real uninstall removes recorded files & preserves sibling user file
      const un = await uninstallStudio({ platform: 'win32', prefix });
      assert.equal(un.uninstalled, true);
      assert.equal(await fileExists(installed.launcherPath), false);
      assert.equal(await fileExists(installed.manifestPath), false);
      assert.equal(await fileExists(siblingFile), true, 'Uninstall must never touch unrelated sibling files');

      const statusAfter = await getStudioInstallStatus({ platform: 'win32', prefix });
      assert.equal(statusAfter.installed, false);
    });
  });

  it('creates and reads back Windows .lnk shortcuts with Vietnamese NFC and shell metacharacters', async (t) => {
    if (process.platform !== 'win32') {
      t.skip('Windows IShellLinkW .lnk readback requires win32');
      return;
    }
    await withTempDir('fremion-w10m5-win32-unicode-', async (tmp) => {
      const tempExe = path.join(tmp, 'fremion-studio.exe');
      const { buildStudioExe } = await import('../scripts/build-studio-exe.mjs');
      await buildStudioExe({ repoRoot: REPO_ROOT, outPath: tempExe });

      const prefix = path.join(tmp, "H\u1ecdc T\u1eadp O'Reilly $var `id` 100% A&B a,b".normalize('NFC'));
      const installed = await installStudio({
        platform: 'win32',
        prefix,
        engineRoot: REPO_ROOT,
        exeSourcePath: tempExe,
        shortcuts: true,
        nowIso: '2026-12-22T00:00:00.000Z',
      });
      assert.equal(installed.shortcuts.length, 2);
      for (const sc of installed.shortcuts) {
        const info = readWindowsLnkUnicode(sc.path);
        // IShellLinkW.GetPath() expands Windows 8.3 short paths (e.g., RUNNER~1 -> runneradmin).
        const normWinPath = (p) => fsSync.realpathSync.native(p).normalize('NFC');
        assert.equal(normWinPath(info.target), normWinPath(installed.launcherPath));
        assert.equal(info.args, sc.args);
        assert.equal(normWinPath(info.workDir), normWinPath(REPO_ROOT));
        assert.equal(info.desc, 'Fremion Studio \u2014 Deterministic Educational Video & Human-AI Co-Creation'.normalize('NFC'));
        assert.equal(normWinPath(info.iconPath), normWinPath(installed.launcherPath));
        assert.equal(info.iconIdx, 0);
      }
      const un = await uninstallStudio({ platform: 'win32', prefix });
      assert.equal(un.uninstalled, true);
    });
  });

  it('installs, verifies, detects tampering, and safely uninstalls macOS .app bundle', async () => {
    await withTempDir('fremion-w10m5-darwin-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const res = await installStudio({
        platform: 'darwin',
        prefix,
        engineRoot: REPO_ROOT,
        nowIso: '2026-12-22T00:00:00.000Z',
      });
      assert.equal(res.installed, true);
      assert.equal(res.platform, 'darwin');
      assert.ok(res.installDir.endsWith(path.join('Applications', `${APP_NAME}.app`)));

      const plist = await fs.readFile(res.infoPlistPath, 'utf8');
      assert.match(plist, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
      assert.match(plist, new RegExp(`<string>${APP_ID}</string>`));
      assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>fremion-studio<\/string>/);
      assert.match(plist, /<key>CFBundlePackageType<\/key>\s*<string>APPL<\/string>/);
      assert.match(plist, /<key>NSHighResolutionCapable<\/key>\s*<true\/>/);

      const launcher = await fs.readFile(res.launcherPath, 'utf8');
      assert.equal(launcher.includes('\r\n'), false, 'macOS launcher must use LF line endings');
      assert.match(launcher, /^#!\/usr\/bin\/env bash\n/);
      assert.match(launcher, /command -v node/);
      if (process.platform !== 'win32') {
        assert.equal((res.launcherMode & 0o111) !== 0, true, 'macOS launcher must be executable (0o755)');
      }

      const layout = resolveInstallLayout({ platform: 'darwin', prefix });
      const pngInfo = parsePngHeader(await fs.readFile(layout.pngIconPath));
      assert.equal(pngInfo.width, 512);
      assert.equal(pngInfo.height, 512);
      assert.equal(await fileExists(layout.svgIconPath), true);
      const icnsBuf = await fs.readFile(layout.icnsIconPath);
      assert.equal(icnsBuf.subarray(0, 4).toString('ascii'), 'icns');
      assert.equal(icnsBuf.readUInt32BE(4), icnsBuf.byteLength);
      assert.equal(icnsBuf.subarray(8, 12).toString('ascii'), 'ic09');
      assert.equal(icnsBuf.readUInt32BE(12), icnsBuf.byteLength - 8);
      assert.throws(() => buildIcnsFromPng(Buffer.from('not-a-png')), /not a valid PNG/i);

      const status = await getStudioInstallStatus({ platform: 'darwin', prefix });
      assert.equal(status.installed, true);
      assert.equal(status.healthy, true);
      assert.equal(status.hashOk, true);

      await fs.appendFile(res.infoPlistPath, '\n<!-- tamper -->\n');
      const tampered = await getStudioInstallStatus({ platform: 'darwin', prefix });
      assert.equal(tampered.healthy, false);
      assert.equal(tampered.hashOk, false);

      const un = await uninstallStudio({ platform: 'darwin', prefix });
      assert.equal(un.uninstalled, true);
      assert.equal((await getStudioInstallStatus({ platform: 'darwin', prefix })).installed, false);
      assert.equal(await fileExists(res.infoPlistPath), false);
    });
  });

  it('installs, verifies, and safely uninstalls Linux XDG layout', async () => {
    await withTempDir('fremion-w10m5-linux-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const res = await installStudio({
        platform: 'linux',
        prefix,
        engineRoot: REPO_ROOT,
        nowIso: '2026-12-22T00:00:00.000Z',
      });
      assert.equal(res.installed, true);
      assert.equal(res.platform, 'linux');

      const launcher = await fs.readFile(res.launcherPath, 'utf8');
      assert.equal(launcher.includes('\r\n'), false, 'Linux launcher must use LF line endings');
      assert.match(launcher, /^#!\/usr\/bin\/env bash\n/);
      assert.match(launcher, /studio --desktop/);
      if (process.platform !== 'win32') {
        assert.equal((res.launcherMode & 0o111) !== 0, true, 'Linux launcher must be executable (0o755)');
      }

      const desktop = await fs.readFile(res.desktopEntryPath, 'utf8');
      assert.equal(desktop.includes('\r\n'), false, '.desktop must use LF line endings');
      assert.match(desktop, /^\[Desktop Entry\]/m);
      assert.match(desktop, /^Type=Application$/m);
      assert.match(desktop, /^Name=Fremion Studio$/m);
      assert.match(desktop, /^Icon=fremion-studio$/m);
      assert.match(desktop, /^Categories=AudioVideo;Video;Graphics;Development;$/m);
      assert.match(desktop, /^Terminal=false$/m);
      assert.match(desktop, /^StartupNotify=true$/m);

      const layout = resolveInstallLayout({ platform: 'linux', prefix });
      const pngInfo = parsePngHeader(await fs.readFile(layout.pngIconPath));
      assert.equal(pngInfo.width, 512);
      assert.equal(pngInfo.height, 512);
      assert.equal(await fileExists(layout.svgIconPath), true);

      const status = await getStudioInstallStatus({ platform: 'linux', prefix });
      assert.equal(status.installed, true);
      assert.equal(status.healthy, true);
      assert.equal(status.hashOk, true);

      const un = await uninstallStudio({ platform: 'linux', prefix });
      assert.equal(un.uninstalled, true);
      assert.equal((await getStudioInstallStatus({ platform: 'linux', prefix })).installed, false);
    });
  });

  it('refuses to uninstall paths escaping prefix containment', async () => {
    await withTempDir('fremion-w10m5-contain-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const outside = path.join(tmp, 'do-not-delete.txt');
      await fs.writeFile(outside, 'safe', 'utf8');

      const layout = resolveInstallLayout({ platform: 'linux', prefix });
      await fs.mkdir(path.dirname(layout.manifestPath), { recursive: true });
      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'linux',
          files: [{ role: 'evil', path: outside, sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );

      await assert.rejects(
        () => uninstallStudio({ platform: 'linux', prefix }),
        /outside allowed installation containment/i,
      );
      assert.equal(await fileExists(outside), true, 'Outside file must survive refused uninstall');

      // Relative path in manifest when cwd === prefix must be rejected loudly
      const relVictim = path.join(prefix, 'keep-me.txt');
      await fs.writeFile(relVictim, 'safe', 'utf8');
      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'linux',
          files: [{ role: 'evil', path: 'keep-me.txt', sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );
      const origCwd = process.cwd();
      process.chdir(prefix);
      try {
        await assert.rejects(
          () => uninstallStudio({ platform: 'linux', prefix }),
          /outside allowed installation containment/i,
        );
      } finally {
        process.chdir(origCwd);
      }
      assert.equal(await fileExists(relVictim), true);

      // Linux default install (~/.local) must never delete unrelated ~/.local/bin/* tools
      const fakeHome = path.join(tmp, 'home');
      const otherTool = path.join(fakeHome, '.local', 'bin', 'other-tool');
      const defaultLinux = resolveInstallLayout({ platform: 'linux', homeDir: fakeHome });
      await fs.mkdir(path.dirname(otherTool), { recursive: true });
      await fs.mkdir(path.dirname(defaultLinux.manifestPath), { recursive: true });
      await fs.writeFile(otherTool, '#!/bin/sh\necho keep\n', 'utf8');
      await fs.writeFile(
        defaultLinux.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'linux',
          files: [{ role: 'evil', path: otherTool, sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );
      await assert.rejects(
        () => uninstallStudio({ platform: 'linux', homeDir: fakeHome }),
        /outside allowed installation containment/i,
      );
      assert.equal(await fileExists(otherTool), true);

      // Symlink/junction escape on macOS default install (!usingPrefix) must be blocked
      const outsideDir = path.join(tmp, 'outside-dir');
      const outsideSecret = path.join(outsideDir, 'fremion-studio');
      await fs.mkdir(outsideDir, { recursive: true });
      await fs.writeFile(outsideSecret, 'secret', 'utf8');
      const fakeMacHome = path.join(tmp, 'mac-home');
      const macLayout = resolveInstallLayout({ platform: 'darwin', homeDir: fakeMacHome });
      await fs.mkdir(macLayout.contentsDir, { recursive: true });
      await fs.mkdir(macLayout.resourcesDir, { recursive: true });
      await fs.symlink(outsideDir, macLayout.macOsDir, process.platform === 'win32' ? 'junction' : 'dir');
      await fs.writeFile(
        macLayout.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'darwin',
          files: [{ role: 'launcher', path: macLayout.launcherPath, sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );
      await assert.rejects(
        () => uninstallStudio({ platform: 'darwin', homeDir: fakeMacHome }),
        /real parent escapes installDir/i,
      );
      assert.equal(await fileExists(outsideSecret), true);

      // Exact owned-path enforcement: refuse sibling file inside --prefix AND default win32 installDir
      const prefixSibling = path.join(prefix, 'keep-sibling.txt');
      await fs.writeFile(prefixSibling, 'keep', 'utf8');
      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({ appId: APP_ID, platform: 'linux', files: [{ role: 'evil', path: prefixSibling }], shortcuts: [] }),
        'utf8',
      );
      await assert.rejects(() => uninstallStudio({ platform: 'linux', prefix }), /outside allowed installation containment/i);
      assert.equal(await fileExists(prefixSibling), true);

      if (process.platform === 'win32') {
        const fakeLocal = path.join(tmp, 'fake-local');
        const fakeAppData = path.join(tmp, 'fake-roaming');
        const fakeWinHome = path.join(tmp, 'fake-win-home');
        const winDefault = resolveInstallLayout({
          platform: 'win32',
          homeDir: fakeWinHome,
          localAppData: fakeLocal,
          appData: fakeAppData,
        });
        const winSibling = path.join(winDefault.installDir, 'user-data.txt');
        await fs.mkdir(winDefault.installDir, { recursive: true });
        await fs.writeFile(winSibling, 'keep', 'utf8');
        await fs.writeFile(
          winDefault.manifestPath,
          JSON.stringify({ appId: APP_ID, platform: 'win32', files: [{ role: 'evil', path: winSibling }], shortcuts: [] }),
          'utf8',
        );
        await assert.rejects(
          () => uninstallStudio({ platform: 'win32', homeDir: fakeWinHome, localAppData: fakeLocal, appData: fakeAppData }),
          /outside allowed installation containment/i,
        );
        assert.equal(await fileExists(winSibling), true);

        // Junction at win32 Desktop shortcut parent dir must be refused (external .lnk NOT deleted)
        const realDesktopTarget = path.join(tmp, 'real-desktop-target');
        const externalLnk = path.join(realDesktopTarget, `${APP_NAME}.lnk`);
        await fs.mkdir(realDesktopTarget, { recursive: true });
        await fs.writeFile(externalLnk, 'do-not-delete', 'utf8');
        await fs.mkdir(fakeWinHome, { recursive: true });
        await fs.symlink(realDesktopTarget, winDefault.desktopDir, 'junction');
        await fs.writeFile(
          winDefault.manifestPath,
          JSON.stringify({
            appId: APP_ID,
            platform: 'win32',
            files: [],
            shortcuts: [{ name: 'desktop', path: path.join(winDefault.desktopDir, `${APP_NAME}.lnk`) }],
          }),
          'utf8',
        );
        await assert.rejects(
          () => uninstallStudio({ platform: 'win32', homeDir: fakeWinHome, localAppData: fakeLocal, appData: fakeAppData }),
          /symlink\/junction/i,
        );
        assert.equal(await fileExists(externalLnk), true);

        // Symlink at win32 launcherPath must NOT be followed/overwritten by installStudio()
        const symPrefix = path.join(tmp, 'win-sym-prefix');
        const symLayout = resolveInstallLayout({ platform: 'win32', prefix: symPrefix });
        const symVictim = path.join(tmp, 'sym-victim.exe');
        const symStubExe = path.join(tmp, 'sym-src.exe');
        await fs.writeFile(symVictim, 'ORIGINAL-VICTIM', 'utf8');
        await fs.writeFile(symStubExe, Buffer.from('MZ-NEW-EXE'));
        await fs.mkdir(symLayout.installDir, { recursive: true });
        let symlinkCreated = false;
        try {
          await fs.symlink(symVictim, symLayout.launcherPath, 'file');
          symlinkCreated = true;
        } catch (err) {
          if (err?.code !== 'EPERM') throw err;
        }
        if (symlinkCreated) {
          await assert.rejects(
            () => installStudio({
              platform: 'win32',
              prefix: symPrefix,
              engineRoot: REPO_ROOT,
              exeSourcePath: symStubExe,
              shortcuts: false,
            }),
            /symlink/i,
          );
          assert.equal(await fs.readFile(symVictim, 'utf8'), 'ORIGINAL-VICTIM');
        }

        // Force reinstall with shortcuts: false must NOT overwrite launcherPath when prior shortcut dir is a junction
        const atomPrefix = path.join(tmp, 'win-atom-prefix');
        const atomLayout = resolveInstallLayout({ platform: 'win32', prefix: atomPrefix });
        const atomOldExe = path.join(tmp, 'atom-old.exe');
        const atomNewExe = path.join(tmp, 'atom-new.exe');
        await fs.writeFile(atomOldExe, Buffer.from('MZ-OLD-LAUNCHER'));
        await fs.writeFile(atomNewExe, Buffer.from('MZ-NEW-LAUNCHER'));
        await fs.mkdir(atomLayout.installDir, { recursive: true });
        await fs.writeFile(atomLayout.launcherPath, Buffer.from('MZ-OLD-LAUNCHER'));
        const atomDesktopTarget = path.join(tmp, 'atom-desktop-outside');
        await fs.mkdir(atomDesktopTarget, { recursive: true });
        await fs.symlink(atomDesktopTarget, atomLayout.desktopDir, 'junction');
        await fs.writeFile(
          atomLayout.manifestPath,
          JSON.stringify({
            appId: APP_ID,
            platform: 'win32',
            files: [{ role: 'launcher', path: atomLayout.launcherPath, sha256: sha256Hex(Buffer.from('MZ-OLD-LAUNCHER')), sizeBytes: 15 }],
            shortcuts: [{ name: 'desktop', path: path.join(atomLayout.desktopDir, `${APP_NAME}.lnk`) }],
          }),
          'utf8',
        );
        await assert.rejects(
          () => installStudio({
            platform: 'win32',
            prefix: atomPrefix,
            engineRoot: REPO_ROOT,
            exeSourcePath: atomNewExe,
            shortcuts: false,
            force: true,
          }),
          /symlink\/junction/i,
        );
        assert.equal(
          (await fs.readFile(atomLayout.launcherPath)).toString('utf8'),
          'MZ-OLD-LAUNCHER',
          'installStudio must not mutate launcherPath when orphan shortcut pre-validation fails',
        );

        // Force reinstall with shortcuts: true must refuse creating shortcuts through a junctioned desktopDir
        await assert.rejects(
          () => installStudio({
            platform: 'win32',
            prefix: atomPrefix,
            engineRoot: REPO_ROOT,
            exeSourcePath: atomNewExe,
            shortcuts: true,
            force: true,
          }),
          /symlink\/junction/i,
        );
        assert.equal(
          (await fs.readFile(atomLayout.launcherPath)).toString('utf8'),
          'MZ-OLD-LAUNCHER',
          'installStudio must not mutate launcherPath when new shortcut parent dir is a junction',
        );
      }

      // Linux default layout must refuse symlinked/junctioned ~/.local (installDir) AND XDG_DATA_HOME (shareDir)
      const xdgOutside = path.join(tmp, 'xdg-outside');
      const xdgApps = path.join(xdgOutside, 'applications');
      const xdgManifestDir = path.join(xdgOutside, 'fremion-studio');
      await fs.mkdir(xdgApps, { recursive: true });
      await fs.mkdir(xdgManifestDir, { recursive: true });
      const xdgFakeHome = path.join(tmp, 'xdg-home');
      const xdgLink = path.join(tmp, 'xdg-link');
      await fs.mkdir(xdgFakeHome, { recursive: true });
      await fs.symlink(xdgOutside, xdgLink, process.platform === 'win32' ? 'junction' : 'dir');
      const xdgLayout = resolveInstallLayout({ platform: 'linux', homeDir: xdgFakeHome, xdgDataHome: xdgLink });
      const xdgDesktopVictim = path.join(xdgApps, 'fremion-studio.desktop');
      await fs.writeFile(xdgDesktopVictim, 'keep-xdg', 'utf8');
      await fs.writeFile(
        xdgLayout.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'linux',
          files: [{ role: 'desktopEntry', path: xdgLayout.desktopEntryPath, sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );
      await assert.rejects(
        () => uninstallStudio({ platform: 'linux', homeDir: xdgFakeHome, xdgDataHome: xdgLink }),
        /base directory is a symlink\/junction/i,
      );
      assert.equal(await fileExists(xdgDesktopVictim), true);

      const localOutside = path.join(tmp, 'local-outside');
      const localBin = path.join(localOutside, 'bin');
      await fs.mkdir(localBin, { recursive: true });
      const localFakeHome = path.join(tmp, 'local-home');
      const localLink = path.join(localFakeHome, '.local');
      await fs.mkdir(localFakeHome, { recursive: true });
      await fs.symlink(localOutside, localLink, process.platform === 'win32' ? 'junction' : 'dir');
      const localLayout = resolveInstallLayout({ platform: 'linux', homeDir: localFakeHome, xdgDataHome: '' });
      const localLauncherVictim = path.join(localBin, 'fremion-studio');
      await fs.mkdir(localLayout.manifestDir, { recursive: true });
      await fs.writeFile(localLauncherVictim, 'keep-local', 'utf8');
      await fs.writeFile(
        localLayout.manifestPath,
        JSON.stringify({
          appId: APP_ID,
          platform: 'linux',
          files: [{ role: 'launcher', path: localLayout.launcherPath, sha256: '0'.repeat(64) }],
          shortcuts: [],
        }),
        'utf8',
      );
      await assert.rejects(
        () => uninstallStudio({ platform: 'linux', homeDir: localFakeHome, xdgDataHome: '' }),
        /base directory is a symlink\/junction/i,
      );
      assert.equal(await fileExists(localLauncherVictim), true);

      // Oversized manifest.json (> 1 MiB) must be refused loudly by status and uninstall
      const bigManifestPrefix = path.join(tmp, 'big-manifest-prefix');
      const bigManifestLayout = resolveInstallLayout({ platform: 'linux', prefix: bigManifestPrefix });
      await fs.mkdir(path.dirname(bigManifestLayout.manifestPath), { recursive: true });
      await fs.writeFile(bigManifestLayout.manifestPath, Buffer.alloc(1024 * 1024 + 16, 0x7b));
      await assert.rejects(
        () => getStudioInstallStatus({ platform: 'linux', prefix: bigManifestPrefix }),
        /oversized file/i,
      );
      await assert.rejects(
        () => uninstallStudio({ platform: 'linux', prefix: bigManifestPrefix }),
        /oversized file/i,
      );

      // Non-array manifest.files must be rejected loudly by uninstallStudio
      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({ appId: APP_ID, platform: 'linux', files: 'not-an-array', shortcuts: [] }),
        'utf8',
      );
      await assert.rejects(() => uninstallStudio({ platform: 'linux', prefix }), /must be arrays/i);

      // Wrong appId, platform mismatch, and corrupted JSON must be rejected loudly
      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({ appId: 'com.other.app', platform: 'linux', files: [], shortcuts: [] }),
        'utf8',
      );
      await assert.rejects(() => uninstallStudio({ platform: 'linux', prefix }), /unexpected appId/i);

      await fs.writeFile(
        layout.manifestPath,
        JSON.stringify({ appId: APP_ID, platform: 'darwin', files: [], shortcuts: [] }),
        'utf8',
      );
      await assert.rejects(() => uninstallStudio({ platform: 'linux', prefix }), /platform mismatch/i);

      await fs.writeFile(layout.manifestPath, '{corrupt', 'utf8');
      await assert.rejects(() => uninstallStudio({ platform: 'linux', prefix }), /Corrupted manifest\.json/i);
    });
  });

  it('flags missing sha256 digests, platform/appId/size mismatches, decoy paths, and bad shortcuts in getStudioInstallStatus', async () => {
    await withTempDir('fremion-w10m5-status-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const inst = await installStudio({
        platform: 'linux',
        prefix,
        engineRoot: REPO_ROOT,
        nowIso: '2026-12-22T00:00:00.000Z',
      });
      const manifest = JSON.parse(await fs.readFile(inst.manifestPath, 'utf8'));
      manifest.appId = 'com.wrong.app';
      delete manifest.files[0].sha256;
      manifest.files[0].sizeBytes = 999999;
      manifest.platform = 'darwin';
      manifest.shortcuts = [{ name: 'bad', path: 12345 }];
      await fs.writeFile(inst.manifestPath, JSON.stringify(manifest), 'utf8');

      const st = await getStudioInstallStatus({ platform: 'linux', prefix, verifyHash: true });
      assert.equal(st.healthy, false);
      assert.equal(st.hashOk, false);
      assert.ok(st.issues.some((i) => /Unexpected appId/i.test(i)));
      assert.ok(st.issues.some((i) => /Size mismatch/i.test(i)));
      assert.ok(st.issues.some((i) => /Missing or invalid SHA-256/i.test(i)));
      assert.ok(st.issues.some((i) => /Platform mismatch/i.test(i)));
      assert.ok(st.issues.some((i) => /invalid shortcut entry/i.test(i)));

      // Decoy external file when launcher is deleted must fail containment & missing launcher check
      const decoyPath = path.join(tmp, 'decoy.bin');
      await fs.writeFile(decoyPath, 'decoy', 'utf8');
      await fs.unlink(inst.launcherPath);
      const decoyManifest = {
        appId: APP_ID,
        platform: 'linux',
        files: [{ role: 'launcher', path: decoyPath, sha256: sha256Hex(Buffer.from('decoy')), sizeBytes: 5 }],
        shortcuts: [],
      };
      await fs.writeFile(inst.manifestPath, JSON.stringify(decoyManifest), 'utf8');
      const stDecoy = await getStudioInstallStatus({ platform: 'linux', prefix, verifyHash: true });
      assert.equal(stDecoy.healthy, false);
      assert.equal(stDecoy.hashOk, false);
      assert.ok(stDecoy.issues.some((i) => /outside allowed containment/i.test(i)));
      assert.ok(stDecoy.issues.some((i) => /does not record required launcher path/i.test(i)));
    });
  });

  it('supports CLI fremion studio install --build on Windows into a temp prefix', async (t) => {
    if (process.platform !== 'win32') {
      t.skip('Windows --build test requires win32 csc.exe');
      return;
    }
    await withTempDir('fremion-w10m5-cli-build-', async (tmp) => {
      const tempExe = path.join(tmp, 'built-studio.exe');
      const prefix = path.join(tmp, 'prefix');
      const inst = JSON.parse(
        execFileSync(
          process.execPath,
          [FREMION_BIN, 'studio', 'install', '--platform', 'win32', '--prefix', prefix, '--build', '--exe', tempExe, '--no-shortcuts', '--json'],
          { cwd: REPO_ROOT, encoding: 'utf8' },
        ),
      );
      assert.equal(inst.installed, true);
      assert.ok(inst.sizeBytes > 0 && inst.sizeBytes < MAX_STUDIO_EXE_BYTES);
      assert.equal(await fileExists(tempExe), true);
      const un = await uninstallStudio({ platform: 'win32', prefix });
      assert.equal(un.uninstalled, true);
    });
  });

  it('runs CLI fremion studio status/install/uninstall --prefix <temp> --json cleanly', async () => {
    await withTempDir('fremion-w10m5-cli-', async (tmp) => {
      const prefix = path.join(tmp, 'prefix');
      const runCli = (args) => JSON.parse(
        execFileSync(process.execPath, [FREMION_BIN, ...args], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        }),
      );

      const s0 = runCli(['studio', 'status', '--platform', 'linux', '--prefix', prefix, '--json']);
      assert.equal(s0.installed, false);

      const inst = runCli(['studio', 'install', '--platform', 'linux', '--prefix', prefix, '--json']);
      assert.equal(inst.installed, true);

      const s1 = runCli(['studio', 'status', '--platform', 'linux', '--prefix', prefix, '--json']);
      assert.equal(s1.installed, true);
      assert.equal(s1.healthy, true);
      assert.equal(s1.hashOk, true);

      // Tamper launcher -> studio status must exit non-zero (1) when installed && !healthy
      await fs.appendFile(inst.launcherPath, '\n# tamper\n');
      let unhealthyExit = 0;
      let unhealthyStdout = '';
      try {
        execFileSync(process.execPath, [FREMION_BIN, 'studio', 'status', '--platform', 'linux', '--prefix', prefix, '--json'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        unhealthyExit = err.status;
        unhealthyStdout = String(err.stdout || '');
      }
      assert.equal(unhealthyExit, 1, 'studio status must exit 1 when installed && !healthy');
      const sTampered = JSON.parse(unhealthyStdout);
      assert.equal(sTampered.installed, true);
      assert.equal(sTampered.healthy, false);

      const un = runCli(['studio', 'uninstall', '--platform', 'linux', '--prefix', prefix, '--json']);
      assert.equal(un.uninstalled, true);

      const s2 = runCli(['studio', 'status', '--platform', 'linux', '--prefix', prefix, '--json']);
      assert.equal(s2.installed, false);
    });
  });
});

describe('W10-M5 / ADR-047 — Web PWA Manifest, Offline Icons & HTTP Headers', () => {
  it('validates manifest.webmanifest, icon.svg, app-icon-192.png, and app-icon-512.png', async () => {
    const uiDir = path.join(REPO_ROOT, 'src', 'studio', 'ui');
    const [manifestRaw, svgRaw, png192, png512, indexHtml] = await Promise.all([
      fs.readFile(path.join(uiDir, 'manifest.webmanifest'), 'utf8'),
      fs.readFile(path.join(uiDir, 'icon.svg'), 'utf8'),
      fs.readFile(path.join(uiDir, 'app-icon-192.png')),
      fs.readFile(path.join(uiDir, 'app-icon-512.png')),
      fs.readFile(path.join(uiDir, 'index.html'), 'utf8'),
    ]);

    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.name, 'Fremion Studio');
    assert.equal(manifest.short_name, 'Fremion');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.background_color, '#060608');
    assert.equal(manifest.theme_color, '#060608');
    assert.equal(manifest.lang, 'en');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length === 3);
    for (const icon of manifest.icons) {
      assert.equal(icon.purpose, 'any', `Expected purpose="any" on ${icon.src} to avoid maskable safe-zone clipping`);
    }

    for (const iconSrc of ['./icon.svg', './app-icon-192.png', './app-icon-512.png']) {
      assert.ok(manifest.icons.some((i) => i.src === iconSrc), `manifest missing icon ${iconSrc}`);
    }

    // SVG must be valid Obsidian monogram with zero external URLs (only standard W3C xmlns allowed)
    assert.match(svgRaw, /#060608/i);
    assert.match(svgRaw, /#EAB308/i);
    assert.match(svgRaw, /#F5F5F7/i);
    const svgWithoutXmlns = svgRaw.replace('xmlns="http://www.w3.org/2000/svg"', '');
    assert.equal(/https?:\/\//i.test(svgWithoutXmlns), false, 'icon.svg must not contain external URLs');
    assert.equal(/<script|onload=|onerror=|foreignObject/i.test(svgRaw), false, 'icon.svg must be static and script-free');

    // PNG magic bytes and exact dimensions
    const info192 = parsePngHeader(png192);
    assert.equal(info192.width, 192);
    assert.equal(info192.height, 192);
    assert.equal(info192.colorType, 6);

    const info512 = parsePngHeader(png512);
    assert.equal(info512.width, 512);
    assert.equal(info512.height, 512);
    assert.equal(info512.colorType, 6);

    // index.html links manifest, theme-color, and icons
    assert.match(indexHtml, /<meta\s+name="theme-color"\s+content="#060608">/);
    assert.match(indexHtml, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest">/);
    assert.match(indexHtml, /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/icon\.svg">/);
    assert.match(indexHtml, /<link\s+rel="apple-touch-icon"\s+sizes="192x192"\s+href="\/app-icon-192\.png">/);
  });

  it('serves PWA manifest and icons with proper MIME types, nosniff, and no-store headers', async () => {
    await withTempDir('fremion-w10m5-http-', async (tmp) => {
      const scenePath = path.join(tmp, 'scene.js');
      await fs.writeFile(scenePath, makeMinimalSceneSource(), 'utf8');

      const serverMod = await import('../src/studio/server.js');
      const launchStudio = serverMod.startStudioServer;
      const studio = await launchStudio(scenePath, { port: 0, watch: false });
      try {
        const expectations = [
          ['/manifest.webmanifest', /application\/manifest\+json/i],
          ['/icon.svg', /image\/svg\+xml/i],
          ['/app-icon-192.png', /image\/png/i],
          ['/app-icon-512.png', /image\/png/i],
        ];
        for (const [route, mimeRe] of expectations) {
          const res = await fetch(`${studio.url}${route}`);
          assert.equal(res.status, 200, `Expected 200 for ${route}`);
          assert.match(res.headers.get('content-type') || '', mimeRe);
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(res.headers.get('cache-control'), 'no-store');
          const buf = Buffer.from(await res.arrayBuffer());
          assert.ok(buf.byteLength > 0);
        }
      } finally {
        await studio.close();
      }
    });
  });
});

describe('W10-M5 / ADR-047 — Cross-Platform Release Packager & Hygiene', () => {
  it('produces deterministic ustar archives and exact SHA256SUMS.txt', async () => {
    const sampleA = createDeterministicTarBuffer([
      { name: 'b.txt', data: 'beta' },
      { name: 'Z.txt', data: 'upper' },
      { name: 'a.txt', data: 'alpha' },
    ]);
    const sampleB = createDeterministicTarBuffer([
      { name: 'a.txt', data: 'alpha' },
      { name: 'b.txt', data: 'beta' },
      { name: 'Z.txt', data: 'upper' },
    ]);
    assert.equal(sampleA.equals(sampleB), true, 'Tar buffer must be order-independent and deterministic');
    // Code-unit order places uppercase 'Z.txt' before lowercase 'a.txt'
    const sampleEntries = parseUstarTarEntries(sampleA).map((e) => e.name);
    assert.deepEqual(sampleEntries, ['Z.txt', 'a.txt', 'b.txt']);

    // devmajor/devminor must be deterministic '0000000\0'
    const firstHeader = sampleA.subarray(0, 512);
    assert.equal(firstHeader.subarray(329, 337).toString('ascii'), '0000000\0');
    assert.equal(firstHeader.subarray(337, 345).toString('ascii'), '0000000\0');

    // splitTarPath() on >100-byte directory ending in '/' must never yield empty name
    const longDir = `${'a'.repeat(60)}/${'b'.repeat(50)}/`;
    const splitDir = splitTarPath(longDir);
    assert.ok(splitDir.name.length > 0, 'Long dir tar name must be non-empty');
    assert.equal(splitDir.name, `${'b'.repeat(50)}/`);
    assert.equal(splitDir.prefix, 'a'.repeat(60));

    // Backslash vs slash sort order must normalize before sorting
    const normTar = createDeterministicTarBuffer([
      { name: 'a\\z.txt', data: 'az' },
      { name: 'a/b.txt', data: 'ab' },
    ]);
    assert.deepEqual(parseUstarTarEntries(normTar).map((e) => e.name), ['a/b.txt', 'a/z.txt']);

    // Duplicate normalized tar entry paths must be rejected loudly
    assert.throws(
      () => createDeterministicTarBuffer([
        { name: 'a\\b.txt', data: '1' },
        { name: 'a/b.txt', data: '2' },
      ]),
      /Duplicate tar entry path/i,
    );

    // Packager CLI --help must exit 0 and reject missing/empty --out/--exe values
    const packagerBin = path.join(REPO_ROOT, 'scripts', 'package-studio-release.mjs');
    const cliEnv = { ...process.env };
    delete cliEnv.NODE_TEST_CONTEXT;
    const helpOut = execFileSync(process.execPath, [packagerBin, '--help'], { cwd: REPO_ROOT, env: cliEnv, encoding: 'utf8' });
    assert.match(helpOut, /Usage:/i);
    for (const badArgs of [['--out'], ['--out='], ['--exe'], ['--exe=']]) {
      assert.throws(
        () => execFileSync(process.execPath, [packagerBin, ...badArgs], { cwd: REPO_ROOT, env: cliEnv, stdio: 'pipe' }),
        /Missing value/i,
      );
    }

    await withTempDir('fremion-w10m5-release-', async (tmp) => {
      const outDir = path.join(tmp, 'release');
      // Verify allowMissingExe removes stale fremion-studio-win-x64.exe from outDir
      const staleExe = path.join(outDir, 'fremion-studio-win-x64.exe');
      await fs.mkdir(outDir, { recursive: true });
      await fs.writeFile(staleExe, Buffer.from('MZ-STALE'));
      const resNoExe = await packageStudioRelease({
        repoRoot: REPO_ROOT,
        outDir,
        exePath: path.join(tmp, 'missing.exe'),
        allowMissingExe: true,
      });
      assert.equal(resNoExe.ok, true);
      assert.equal(await fileExists(staleExe), false, 'allowMissingExe must remove stale fremion-studio-win-x64.exe');

      const hasRealExe = await fileExists(DEFAULT_EXE_PATH);
      const res = await packageStudioRelease({
        repoRoot: REPO_ROOT,
        outDir,
        allowMissingExe: !hasRealExe,
      });
      assert.equal(res.ok, true);

      if (hasRealExe) {
        const exeEntry = res.artifacts.find((a) => a.name === 'fremion-studio-win-x64.exe');
        assert.ok(exeEntry, 'Expected Windows exe release artifact');
        assert.ok(exeEntry.sizeBytes > 0 && exeEntry.sizeBytes < MAX_STUDIO_EXE_BYTES);
      }

      // Inspect macOS tarball
      const macGz = await fs.readFile(path.join(outDir, 'fremion-studio-macos-app.tar.gz'));
      const macEntries = parseUstarTarEntries(gunzipSync(macGz));
      const macNames = macEntries.map((e) => e.name);
      assert.ok(macNames.includes('Fremion Studio.app/Contents/Info.plist'));
      assert.ok(macNames.includes('Fremion Studio.app/Contents/MacOS/fremion-studio'));
      assert.ok(macNames.includes('Fremion Studio.app/Contents/Resources/fremion-studio.svg'));
      assert.ok(macNames.includes('Fremion Studio.app/Contents/Resources/app-icon-512.png'));
      assert.ok(macNames.includes('Fremion Studio.app/Contents/Resources/fremion-studio.icns'));
      const tarIcns = macEntries.find((e) => e.name === 'Fremion Studio.app/Contents/Resources/fremion-studio.icns').data;
      assert.equal(tarIcns.subarray(0, 4).toString('ascii'), 'icns');
      assert.equal(tarIcns.subarray(8, 12).toString('ascii'), 'ic09');
      assert.ok(macNames.includes('install.sh'));
      assert.ok(macNames.includes('README-MACOS.txt'));
      assert.ok(macNames.indexOf('README-MACOS.txt') < macNames.indexOf('install.sh'), 'Tar entries must use ASCII code-unit sort');
      assert.equal(macEntries.find((e) => e.name === 'Fremion Studio.app/Contents/MacOS/fremion-studio').mode, 0o755);

      // Inspect Linux tarball
      const linuxGz = await fs.readFile(path.join(outDir, 'fremion-studio-linux-xdg.tar.gz'));
      const linuxEntries = parseUstarTarEntries(gunzipSync(linuxGz));
      const linuxNames = linuxEntries.map((e) => e.name);
      assert.ok(linuxNames.includes('bin/fremion-studio'));
      assert.ok(linuxNames.includes('share/applications/fremion-studio.desktop'));
      assert.ok(linuxNames.includes('share/icons/hicolor/scalable/apps/fremion-studio.svg'));
      assert.ok(linuxNames.includes('share/icons/hicolor/512x512/apps/fremion-studio.png'));
      assert.ok(linuxNames.includes('install.sh'));
      assert.ok(linuxNames.includes('README-LINUX.txt'));
      assert.equal(linuxEntries.find((e) => e.name === 'bin/fremion-studio').mode, 0o755);

      // Verify SHA256SUMS.txt matches every generated artifact verbatim and is code-unit sorted
      const sumsText = await fs.readFile(res.sha256SumsPath, 'utf8');
      const lines = sumsText.trim().split('\n');
      assert.equal(lines.length, res.artifacts.length);
      const sumNames = [];
      for (const line of lines) {
        const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
        assert.ok(match, `Invalid SHA256SUMS line: ${line}`);
        const [, expectedHash, fileName] = match;
        sumNames.push(fileName);
        const actualHash = sha256Hex(await fs.readFile(path.join(outDir, fileName)));
        assert.equal(actualHash, expectedHash, `Checksum mismatch for ${fileName}`);
      }
      const expectedSortedNames = [...sumNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      assert.deepEqual(sumNames, expectedSortedNames);
    });
  });

  it('keeps docs/STUDIO_GUIDE.md and new source files strictly NFC and free of personal paths', async () => {
    const filesToCheck = [
      path.join(REPO_ROOT, 'docs', 'STUDIO_GUIDE.md'),
      path.join(REPO_ROOT, 'docs', 'adr', '047-wave10-cross-platform-installer-pwa.md'),
      path.join(REPO_ROOT, 'src', 'studio', 'installer.js'),
      path.join(REPO_ROOT, 'src', 'studio', 'ui', 'manifest.webmanifest'),
      path.join(REPO_ROOT, 'src', 'studio', 'ui', 'icon.svg'),
      path.join(REPO_ROOT, 'scripts', 'package-studio-release.mjs'),
    ];
    const winLeakRe = /[A-Z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[A-Za-z0-9._-]+/i;
    const posixLeakRe = /(?<![A-Za-z0-9._-])\/(?:Users|home)\/[A-Za-z0-9._-]+\//;

    for (const file of filesToCheck) {
      const content = await fs.readFile(file, 'utf8');
      assert.equal(content.normalize('NFC'), content, `${path.basename(file)} must be NFC normalized`);
      assert.equal(winLeakRe.test(content), false, `${path.basename(file)} leaked Windows user path`);
      assert.equal(posixLeakRe.test(content), false, `${path.basename(file)} leaked POSIX home path`);
      if (!file.endsWith('.md')) {
        assert.equal(/\bMath\.random\s*\(/.test(content), false, `${path.basename(file)} must not use Math.random()`);
        assert.equal(/\bDate\.now\s*\(/.test(content), false, `${path.basename(file)} must not use Date.now()`);
        assert.equal(/\bGeorgia\b/i.test(content), false, `${path.basename(file)} must not reference Georgia`);
      }
    }

    const guide = await fs.readFile(path.join(REPO_ROOT, 'docs', 'STUDIO_GUIDE.md'), 'utf8');
    for (const term of ['Antigravity', 'Claude Desktop', 'Cursor', 'Codex', 'fremion mcp', 'manifest.webmanifest', 'Ctrl+K', 'blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d']) {
      assert.ok(guide.includes(term), `docs/STUDIO_GUIDE.md missing expected section/term "${term}"`);
    }
  });
});
