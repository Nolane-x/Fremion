/**
 * Fremion Studio — Cross-Platform Desktop Installer Core (`W10-M5` / `ADR-047`)
 *
 * Pure Node ESM (`>= 22`), zero external runtime dependencies.
 * Supports sandboxed `--prefix` installs and default OS locations for:
 *   - Windows (`win32`): `<LOCALAPPDATA>\FremionStudio` + `< 200 KB` `fremion-studio.exe` + Start Menu/Desktop `.lnk`
 *   - macOS (`darwin`):  `~/Applications/Fremion Studio.app` bundle (`Info.plist`, executable bash launcher, icons)
 *   - Linux (`linux`):   `~/.local` XDG layout (`bin/fremion-studio`, `.desktop` v1.5, hicolor SVG/PNG icons)
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STUDIO_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ENGINE_ROOT = path.resolve(STUDIO_DIR, '..', '..');

export const APP_ID = 'com.nolane.fremion.studio';
export const APP_NAME = 'Fremion Studio';
export const APP_DESCRIPTION = 'Fremion Studio — Deterministic Educational Video & Human-AI Co-Creation'.normalize('NFC');
export const SUPPORTED_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux']);
export const MAX_STUDIO_EXE_BYTES = 204_800;
const MAX_HASH_FILE_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const WIN_DRIVE_RE = /^[A-Za-z]:[\\/]/;

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Wrap a 512x512 PNG icon into a minimal Apple ICNS container (`icns` + `ic09`).
 */
export function buildIcnsFromPng(pngBuf) {
  const buf = Buffer.isBuffer(pngBuf) ? pngBuf : Buffer.from(pngBuf);
  if (buf.byteLength < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Cannot build ICNS icon: input buffer is not a valid PNG');
  }
  const chunkSize = 8 + buf.byteLength;
  const totalSize = 8 + chunkSize;
  const icns = Buffer.allocUnsafe(totalSize);
  icns.write('icns', 0, 4, 'ascii');
  icns.writeUInt32BE(totalSize, 4);
  icns.write('ic09', 8, 4, 'ascii');
  icns.writeUInt32BE(chunkSize, 12);
  buf.copy(icns, 16);
  return icns;
}

async function sha256File(filePath, { maxBytes = MAX_HASH_FILE_BYTES } = {}) {
  const lst = await fs.lstat(filePath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`Refusing to hash non-regular file or symlink: "${filePath}"`);
  }
  if (lst.size > maxBytes) {
    throw new Error(`Refusing to hash oversized file "${filePath}" (${lst.size} bytes > ${maxBytes})`);
  }
  const openFlags = (fsSync.constants.O_RDONLY || 0)
    | (fsSync.constants.O_NOFOLLOW || 0)
    | (fsSync.constants.O_NONBLOCK || 0);
  const fh = await fs.open(filePath, openFlags);
  try {
    const fst = await fh.stat();
    if (!fst.isFile()) {
      throw new Error(`Refusing to hash non-regular file: "${filePath}"`);
    }
    if (fst.size > maxBytes) {
      throw new Error(`Refusing to hash oversized file "${filePath}" (${fst.size} bytes > ${maxBytes})`);
    }
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, fst.size)));
    let totalRead = 0;
    while (true) {
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
      if (totalRead > maxBytes) {
        throw new Error(`File exceeded maximum hash size while reading: "${filePath}"`);
      }
      hash.update(chunk.subarray(0, bytesRead));
    }
    return { sha256: hash.digest('hex'), sizeBytes: totalRead };
  } finally {
    await fh.close();
  }
}

async function readRegularTextFile(filePath, { maxBytes = MAX_MANIFEST_BYTES } = {}) {
  const lst = await fs.lstat(filePath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    const err = new Error(`Refusing to read non-regular file or symlink: "${filePath}"`);
    err.code = 'FM_NON_REGULAR_FILE';
    throw err;
  }
  if (lst.size > maxBytes) {
    throw new Error(`Refusing to read oversized file "${filePath}" (${lst.size} bytes > ${maxBytes})`);
  }
  const openFlags = (fsSync.constants.O_RDONLY || 0)
    | (fsSync.constants.O_NOFOLLOW || 0)
    | (fsSync.constants.O_NONBLOCK || 0);
  const fh = await fs.open(filePath, openFlags);
  try {
    const fst = await fh.stat();
    if (!fst.isFile()) {
      const err = new Error(`Refusing to read non-regular file: "${filePath}"`);
      err.code = 'FM_NON_REGULAR_FILE';
      throw err;
    }
    if (fst.size > maxBytes) {
      throw new Error(`Refusing to read oversized file "${filePath}" (${fst.size} bytes > ${maxBytes})`);
    }
    const chunks = [];
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, fst.size)));
    let totalRead = 0;
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
      if (totalRead > maxBytes) {
        throw new Error(`File exceeded maximum read size while reading: "${filePath}"`);
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, totalRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

function validatePlatform(rawPlatform) {
  const p = rawPlatform === undefined || rawPlatform === null ? process.platform : String(rawPlatform).trim();
  if (!SUPPORTED_PLATFORMS.includes(p)) {
    throw new RangeError(
      `Unsupported platform "${p}": expected one of ${SUPPORTED_PLATFORMS.join(', ')}`,
    );
  }
  return p;
}

function validatePrefix(rawPrefix, platform = process.platform) {
  if (rawPrefix === undefined || rawPrefix === null) {
    return null;
  }
  if (typeof rawPrefix !== 'string') {
    throw new TypeError(`Invalid prefix: expected non-empty string, got ${typeof rawPrefix}`);
  }
  if (CONTROL_CHAR_RE.test(rawPrefix)) {
    throw new RangeError('Invalid prefix: control characters (including null/CR/LF) are forbidden');
  }
  if (!rawPrefix.trim()) {
    throw new RangeError('Invalid prefix: path cannot be empty');
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPrefix)) {
    throw new RangeError(`Invalid prefix "${rawPrefix}": path traversal ("..") is forbidden`);
  }
  const prefixPathMod = (platform === 'win32' && WIN_DRIVE_RE.test(rawPrefix))
    ? path.win32
    : path;
  const resolved = prefixPathMod.resolve(rawPrefix);
  const parsedRoot = prefixPathMod.parse(resolved).root;
  if (resolved === parsedRoot) {
    throw new RangeError(`Invalid prefix "${rawPrefix}": cannot install directly into filesystem root`);
  }
  return resolved;
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function posixShellSingleQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "'\\''")}'`;
}

export function desktopExecQuote(value) {
  // Desktop Entry Spec two-pass escaping:
  //   Pass 1 (Exec quoting inside double quotes): escape \, ", `, $, and field code %
  //   Pass 2 (GKeyFile string value escaping): double every backslash
  const execEscaped = String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/%/g, '%%');
  const keyFileEscaped = execEscaped.replace(/\\/g, '\\\\');
  return `"${keyFileEscaped}"`;
}

function selectPathMod(platform, usingPrefix, samplePath = '') {
  if (platform === 'win32') {
    if (!usingPrefix) return path.win32;
    if (process.platform === 'win32') return path.win32;
    return WIN_DRIVE_RE.test(String(samplePath ?? '')) ? path.win32 : path.posix;
  }
  if (process.platform === 'win32' && (usingPrefix || WIN_DRIVE_RE.test(String(samplePath ?? '')))) {
    return path.win32;
  }
  return path.posix;
}

function getPathModForLayout(layout) {
  return selectPathMod(layout.platform, layout.usingPrefix, layout.prefix || layout.installDir);
}

function assertHostCanMutateLayout(layout) {
  if (process.platform !== 'win32') {
    const dir = String(layout.installDir ?? '');
    if (WIN_DRIVE_RE.test(dir) || (layout.platform === 'win32' && !layout.usingPrefix && dir.includes('\\'))) {
      throw new Error(
        `Cannot access Windows path "${layout.installDir}" on ${process.platform}; pass --prefix <dir>.`,
      );
    }
  }
}

function normalizeComparePath(p, pathMod = path) {
  const resolved = pathMod.resolve(p);
  return pathMod === path.win32 ? resolved.toLowerCase() : resolved;
}

function isPathStrictlyInside(candidate, baseDir, pathMod = path) {
  const baseCmp = normalizeComparePath(baseDir, pathMod);
  const candCmp = normalizeComparePath(candidate, pathMod);
  if (candCmp === baseCmp) return false;
  const rel = pathMod.relative(baseCmp, candCmp);
  return Boolean(rel) && !rel.startsWith('..') && !pathMod.isAbsolute(rel);
}

function buildInfoPlistXml({ version, engineRoot }) {
  const safeVersion = nfc(version || '1.0.0');
  const safeRoot = nfc(engineRoot);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>CFBundleDevelopmentRegion</key>',
    '  <string>en</string>',
    '  <key>CFBundleDisplayName</key>',
    `  <string>${xmlEscape(APP_NAME)}</string>`,
    '  <key>CFBundleExecutable</key>',
    '  <string>fremion-studio</string>',
    '  <key>CFBundleIconFile</key>',
    '  <string>fremion-studio</string>',
    '  <key>CFBundleIdentifier</key>',
    `  <string>${xmlEscape(APP_ID)}</string>`,
    '  <key>CFBundleInfoDictionaryVersion</key>',
    '  <string>6.0</string>',
    '  <key>CFBundleName</key>',
    `  <string>${xmlEscape(APP_NAME)}</string>`,
    '  <key>CFBundlePackageType</key>',
    '  <string>APPL</string>',
    '  <key>CFBundleShortVersionString</key>',
    `  <string>${xmlEscape(safeVersion)}</string>`,
    '  <key>CFBundleVersion</key>',
    `  <string>${xmlEscape(safeVersion)}</string>`,
    '  <key>FremionEngineRoot</key>',
    `  <string>${xmlEscape(safeRoot)}</string>`,
    '  <key>LSMinimumSystemVersion</key>',
    '  <string>12.0</string>',
    '  <key>NSHighResolutionCapable</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function buildPosixLauncherScript(engineRoot) {
  const quotedRoot = posixShellSingleQuote(engineRoot);
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `ENGINE_ROOT=${quotedRoot}`,
    'if ! command -v node >/dev/null 2>&1; then',
    '  echo "Error: Node.js (>= 22) is required to launch Fremion Studio but was not found on PATH." >&2',
    '  exit 1',
    'fi',
    'NODE_BIN="$(command -v node)"',
    'ENTRY="$ENGINE_ROOT/bin/fremion.js"',
    'if [ ! -f "$ENTRY" ]; then',
    '  echo "Error: Fremion entrypoint not found at $ENTRY" >&2',
    '  exit 1',
    'fi',
    'exec "$NODE_BIN" "$ENTRY" studio --desktop "$@"',
    '',
  ].join('\n');
}

function buildLinuxDesktopEntry(launcherPath) {
  const execLine = `${desktopExecQuote(launcherPath)} %F`;
  return [
    '[Desktop Entry]',
    'Version=1.5',
    'Type=Application',
    `Name=${APP_NAME}`,
    `GenericName=Video Engine & AI Co-Creation Studio`,
    `Comment=${APP_DESCRIPTION}`,
    `Exec=${execLine}`,
    'Icon=fremion-studio',
    'Categories=AudioVideo;Video;Graphics;Development;',
    'Terminal=false',
    'StartupNotify=true',
    'StartupWMClass=FremionStudio',
    '',
  ].join('\n');
}

function createWindowsShortcutViaPowerShell({ lnkPath, target, args, workDir, description }) {
  // Uses native Unicode IShellLinkW + IPersistFile COM interfaces so Vietnamese/Unicode
  // paths (not representable in ANSI CP1252) are preserved losslessly.
  // All paths and strings are passed strictly via environment variables (no interpolation).
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$lnkPath = $env:FM_LNK_PATH',
    '$target = $env:FM_TARGET',
    '$lnkArgs = $env:FM_ARGS',
    '$workDir = $env:FM_WORKDIR',
    '$desc = $env:FM_DESC',
    '$parent = Split-Path -Parent $lnkPath',
    'if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }',
    '$cs = @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Runtime.InteropServices.ComTypes;',
    'using System.Text;',
    'namespace FremionShortcut {',
    '    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]',
    '    internal class ShellLink {}',
    '    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]',
    '    internal interface IShellLinkW {',
    '        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);',
    '        void GetIDList(out IntPtr ppidl);',
    '        void SetIDList(IntPtr pidl);',
    '        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);',
    '        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);',
    '        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);',
    '        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);',
    '        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);',
    '        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);',
    '        void GetHotkey(out short pwHotkey);',
    '        void SetHotkey(short wHotkey);',
    '        void GetShowCmd(out int piShowCmd);',
    '        void SetShowCmd(int iShowCmd);',
    '        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);',
    '        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);',
    '        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);',
    '        void Resolve(IntPtr hwnd, uint fFlags);',
    '        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);',
    '    }',
    '    public static class LinkWriter {',
    '        public static void Create(string lnkPath, string target, string args, string workDir, string desc) {',
    '            IShellLinkW link = (IShellLinkW)new ShellLink();',
    '            try {',
    '                link.SetPath(target);',
    '                link.SetArguments(args ?? string.Empty);',
    '                link.SetWorkingDirectory(workDir ?? string.Empty);',
    '                link.SetDescription(desc ?? string.Empty);',
    '                link.SetIconLocation(target, 0);',
    '                ((IPersistFile)link).Save(lnkPath, false);',
    '            } finally {',
    '                Marshal.FinalReleaseComObject(link);',
    '            }',
    '        }',
    '    }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $cs -Language CSharp',
    '[FremionShortcut.LinkWriter]::Create($lnkPath, $target, $lnkArgs, $workDir, $desc)',
  ].join('\n');

  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      env: {
        ...process.env,
        FM_LNK_PATH: lnkPath,
        FM_TARGET: target,
        FM_ARGS: args,
        FM_WORKDIR: workDir,
        FM_DESC: description,
      },
      windowsHide: true,
      timeout: 30_000,
    },
  );
}

async function readPackageVersion(engineRoot) {
  const pkgPath = path.join(engineRoot, 'package.json');
  const raw = await fs.readFile(pkgPath, 'utf8');
  const parsed = JSON.parse(raw);
  return typeof parsed?.version === 'string' && parsed.version.trim()
    ? parsed.version.trim()
    : '1.0.0';
}

async function validateEngineRoot(rawEngineRoot) {
  const engineRoot = path.resolve(rawEngineRoot || DEFAULT_ENGINE_ROOT);
  const binPath = path.join(engineRoot, 'bin', 'fremion.js');
  const pkgPath = path.join(engineRoot, 'package.json');
  try {
    await fs.access(binPath);
    await fs.access(pkgPath);
  } catch (err) {
    throw new Error(
      `Invalid engineRoot "${engineRoot}": expected bin/fremion.js and package.json (${err?.code || 'ENOENT'})`,
      { cause: err },
    );
  }
  return engineRoot;
}

async function readBundledIcons(engineRoot) {
  const svgPath = path.join(engineRoot, 'src', 'studio', 'ui', 'icon.svg');
  const pngPath = path.join(engineRoot, 'src', 'studio', 'ui', 'app-icon-512.png');
  try {
    const [svgBuf, pngBuf] = await Promise.all([
      fs.readFile(svgPath),
      fs.readFile(pngPath),
    ]);
    return { svgBuf, pngBuf, svgPath, pngPath };
  } catch (err) {
    throw new Error(
      `Missing bundled Studio icons under "${path.join(engineRoot, 'src', 'studio', 'ui')}": ${err?.message || err}`,
      { cause: err },
    );
  }
}

async function writeFileAtomic(filePath, data, mode = undefined) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  try {
    const existing = await fs.lstat(filePath);
    if (existing.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink target at "${filePath}"`);
    }
    if (existing.isDirectory()) {
      throw new Error(`Refusing to overwrite directory at "${filePath}"`);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const nonce = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${nonce}`);
  try {
    await fs.writeFile(tmpPath, data, mode !== undefined ? { mode, flag: 'wx' } : { flag: 'wx' });
    if (mode !== undefined) {
      try {
        await fs.chmod(tmpPath, mode);
      } catch (err) {
        if (process.platform !== 'win32') throw err;
      }
    }
    const maxAttempts = process.platform === 'win32' ? 5 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
        break;
      } catch (err) {
        const retryable = process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EBUSY');
        if (!retryable || attempt === maxAttempts - 1) throw err;
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
      }
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

function getEffectiveMode(filePath) {
  try {
    return fsSync.statSync(filePath).mode & 0o777;
  } catch {
    return null;
  }
}

/**
 * Resolve deterministic install paths for `win32`, `darwin`, or `linux` without touching disk.
 */
export function resolveInstallLayout({
  platform = process.platform,
  prefix = null,
  homeDir = os.homedir(),
  localAppData = process.env.LOCALAPPDATA,
  appData = process.env.APPDATA,
  xdgDataHome = process.env.XDG_DATA_HOME,
} = {}) {
  const targetPlatform = validatePlatform(platform);
  const resolvedPrefix = validatePrefix(prefix, targetPlatform);
  const usingPrefix = resolvedPrefix !== null;
  const resolvedHome = String(homeDir || os.homedir()).trim() || os.homedir();
  const pathMod = selectPathMod(targetPlatform, usingPrefix, resolvedPrefix || resolvedHome);

  if (targetPlatform === 'win32') {
    const localBase = usingPrefix
      ? resolvedPrefix
      : (localAppData && String(localAppData).trim()) || pathMod.join(resolvedHome, 'AppData', 'Local');
    const installDir = pathMod.join(localBase, 'FremionStudio');
    const launcherPath = pathMod.join(installDir, 'fremion-studio.exe');
    const manifestPath = pathMod.join(installDir, 'manifest.json');
    const startMenuDir = usingPrefix
      ? pathMod.join(resolvedPrefix, 'StartMenu', 'Programs')
      : pathMod.join(
          (appData && String(appData).trim()) || pathMod.join(resolvedHome, 'AppData', 'Roaming'),
          'Microsoft',
          'Windows',
          'Start Menu',
          'Programs',
        );
    const desktopDir = usingPrefix
      ? pathMod.join(resolvedPrefix, 'Desktop')
      : pathMod.join(resolvedHome, 'Desktop');
    const startMenuShortcut = pathMod.join(startMenuDir, `${APP_NAME}.lnk`);
    const desktopShortcut = pathMod.join(desktopDir, `${APP_NAME}.lnk`);

    return {
      platform: 'win32',
      appId: APP_ID,
      appName: APP_NAME,
      prefix: resolvedPrefix,
      usingPrefix,
      installDir,
      launcherPath,
      manifestPath,
      startMenuDir,
      desktopDir,
      shortcuts: [
        { name: 'start-menu', path: startMenuShortcut },
        { name: 'desktop', path: desktopShortcut },
      ],
      removableEmptyDirs: [installDir],
    };
  }

  if (targetPlatform === 'darwin') {
    const appsDir = usingPrefix
      ? pathMod.join(resolvedPrefix, 'Applications')
      : pathMod.join(resolvedHome, 'Applications');
    const installDir = pathMod.join(appsDir, `${APP_NAME}.app`);
    const contentsDir = pathMod.join(installDir, 'Contents');
    const macOsDir = pathMod.join(contentsDir, 'MacOS');
    const resourcesDir = pathMod.join(contentsDir, 'Resources');
    const infoPlistPath = pathMod.join(contentsDir, 'Info.plist');
    const launcherPath = pathMod.join(macOsDir, 'fremion-studio');
    const svgIconPath = pathMod.join(resourcesDir, 'fremion-studio.svg');
    const pngIconPath = pathMod.join(resourcesDir, 'app-icon-512.png');
    const icnsIconPath = pathMod.join(resourcesDir, 'fremion-studio.icns');
    const manifestPath = pathMod.join(resourcesDir, 'manifest.json');

    return {
      platform: 'darwin',
      appId: APP_ID,
      appName: APP_NAME,
      prefix: resolvedPrefix,
      usingPrefix,
      appsDir,
      installDir,
      contentsDir,
      macOsDir,
      resourcesDir,
      infoPlistPath,
      launcherPath,
      svgIconPath,
      pngIconPath,
      icnsIconPath,
      manifestPath,
      shortcuts: [],
      removableEmptyDirs: [macOsDir, resourcesDir, contentsDir, installDir],
    };
  }

  // linux (XDG Base Directory layout)
  const localRoot = usingPrefix
    ? pathMod.join(resolvedPrefix, '.local')
    : pathMod.join(resolvedHome, '.local');
  const rawXdg = typeof xdgDataHome === 'string' && !CONTROL_CHAR_RE.test(xdgDataHome) ? xdgDataHome : '';
  const useXdg = !usingPrefix && rawXdg && pathMod.isAbsolute(rawXdg);
  const shareDir = useXdg ? pathMod.resolve(rawXdg) : pathMod.join(localRoot, 'share');
  const binDir = pathMod.join(localRoot, 'bin');
  const launcherPath = pathMod.join(binDir, 'fremion-studio');
  const desktopEntryDir = pathMod.join(shareDir, 'applications');
  const desktopEntryPath = pathMod.join(desktopEntryDir, 'fremion-studio.desktop');
  const svgIconDir = pathMod.join(shareDir, 'icons', 'hicolor', 'scalable', 'apps');
  const svgIconPath = pathMod.join(svgIconDir, 'fremion-studio.svg');
  const pngIconDir = pathMod.join(shareDir, 'icons', 'hicolor', '512x512', 'apps');
  const pngIconPath = pathMod.join(pngIconDir, 'fremion-studio.png');
  const manifestDir = pathMod.join(shareDir, 'fremion-studio');
  const manifestPath = pathMod.join(manifestDir, 'manifest.json');

  return {
    platform: 'linux',
    appId: APP_ID,
    appName: APP_NAME,
    prefix: resolvedPrefix,
    usingPrefix,
    installDir: localRoot,
    shareDir,
    binDir,
    launcherPath,
    desktopEntryDir,
    desktopEntryPath,
    svgIconDir,
    svgIconPath,
    pngIconDir,
    pngIconPath,
    manifestDir,
    manifestPath,
    shortcuts: [],
    removableEmptyDirs: [manifestDir],
  };
}

/**
 * Install Fremion Studio for `win32`, `darwin`, or `linux` (use `prefix` for sandboxed installs).
 */
export async function installStudio({
  platform = process.platform,
  prefix = null,
  engineRoot = DEFAULT_ENGINE_ROOT,
  shortcuts = true,
  force = false,
  exeSourcePath = null,
  buildIfMissing = false,
  nowIso = null,
  homeDir = os.homedir(),
  localAppData = process.env.LOCALAPPDATA,
  appData = process.env.APPDATA,
  xdgDataHome = process.env.XDG_DATA_HOME,
} = {}) {
  const layout = resolveInstallLayout({ platform, prefix, homeDir, localAppData, appData, xdgDataHome });
  assertHostCanMutateLayout(layout);
  const pathMod = getPathModForLayout(layout);
  const resolvedEngineRoot = await validateEngineRoot(engineRoot);
  const version = await readPackageVersion(resolvedEngineRoot);

  let installedAt;
  if (nowIso !== undefined && nowIso !== null) {
    if (typeof nowIso !== 'string' || !nowIso.trim()) {
      throw new TypeError('nowIso must be a non-empty ISO timestamp string');
    }
    installedAt = nowIso.trim();
  } else {
    installedAt = new Date().toISOString();
  }

  // Refuse overwriting an existing installation without explicit --force,
  // and capture previous manifest shortcuts so force-reinstall cleans up orphans.
  let previousShortcuts = [];
  try {
    const manifestStat = await fs.lstat(layout.manifestPath);
    if (manifestStat.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink manifest at "${layout.manifestPath}"`);
    }
    if (!force) {
      throw new Error(
        `Fremion Studio is already installed at "${layout.installDir}". Pass --force to overwrite or run uninstall first.`,
      );
    }
    if (layout.platform === 'win32') {
      try {
        const prevRaw = await readRegularTextFile(layout.manifestPath);
        const prevManifest = JSON.parse(prevRaw);
        if (
          prevManifest?.appId === APP_ID
          && prevManifest?.platform === layout.platform
          && Array.isArray(prevManifest?.shortcuts)
        ) {
          previousShortcuts = prevManifest.shortcuts;
        }
      } catch {
        // Ignore unreadable/corrupt previous manifest during explicit --force win32 reinstall
        previousShortcuts = [];
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  if (layout.platform === 'win32') {
    const srcExe = path.resolve(
      exeSourcePath || path.join(resolvedEngineRoot, 'dist', 'fremion-studio.exe'),
    );

    let exeExists = false;
    try {
      const st = await fs.lstat(srcExe);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error(`Windows launcher "${srcExe}" is a symlink or non-regular file`);
      }
      exeExists = true;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      exeExists = false;
    }

    if (!exeExists) {
      if (buildIfMissing && process.platform === 'win32') {
        const { buildStudioExe } = await import('../../scripts/build-studio-exe.mjs');
        await buildStudioExe({ repoRoot: resolvedEngineRoot, outPath: srcExe });
      } else {
        throw new Error(
          `Missing required Windows launcher "${srcExe}". Run "npm run build:studio-exe" or pass --build on Windows.`,
        );
      }
    }

    const srcStat = await fs.lstat(srcExe);
    if (srcStat.isSymbolicLink() || !srcStat.isFile() || srcStat.size === 0) {
      throw new Error(`Windows launcher "${srcExe}" is missing, a symlink, or empty`);
    }
    if (srcStat.size >= MAX_STUDIO_EXE_BYTES) {
      throw new Error(
        `Windows launcher "${srcExe}" (${srcStat.size} bytes) exceeds maximum budget ${MAX_STUDIO_EXE_BYTES} bytes (< 200 KB).`,
      );
    }

    const exeBytes = await fs.readFile(srcExe);
    if (exeBytes.byteLength === 0 || exeBytes.byteLength >= MAX_STUDIO_EXE_BYTES) {
      throw new Error(
        `Windows launcher "${srcExe}" (${exeBytes.byteLength} bytes) exceeds maximum budget ${MAX_STUDIO_EXE_BYTES} bytes (< 200 KB).`,
      );
    }
    if (exeBytes.byteLength < 2 || exeBytes[0] !== 0x4d || exeBytes[1] !== 0x5a) {
      throw new Error(`Windows launcher "${srcExe}" is missing valid MZ executable header`);
    }

    // Pre-validate orphan previous shortcuts and new shortcut targets BEFORE mutating disk
    const orphanShortcutsToRemove = [];
    if (force && previousShortcuts.length > 0) {
      const plannedShortcutKeys = new Set();
      if (shortcuts) {
        for (const sc of layout.shortcuts) {
          const plannedPath = process.platform === 'win32' ? sc.path : `${sc.path}.json`;
          plannedShortcutKeys.add(normalizeComparePath(plannedPath, pathMod));
        }
      }
      for (const prevSc of previousShortcuts) {
        if (typeof prevSc?.path !== 'string' || !prevSc.path.trim()) continue;
        if (!isAllowedUninstallTarget(prevSc.path, layout)) continue;
        const prevKey = normalizeComparePath(prevSc.path, pathMod);
        if (plannedShortcutKeys.has(prevKey)) continue;
        const resolvedPrev = pathMod.resolve(prevSc.path);
        const parentCheck = await assertRealParentContained(resolvedPrev, layout);
        if (!parentCheck.exists) continue;
        let lst;
        try {
          lst = await fs.lstat(resolvedPrev);
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          throw err;
        }
        if (lst.isDirectory() && !lst.isSymbolicLink()) {
          throw new Error(`Refusing to unlink directory shortcut entry: "${resolvedPrev}"`);
        }
        if (lst.isSymbolicLink()) {
          const targetStat = await fs.stat(resolvedPrev).catch(() => null);
          if (targetStat?.isDirectory()) {
            throw new Error(`Refusing to unlink directory symlink/junction shortcut entry: "${resolvedPrev}"`);
          }
        }
        orphanShortcutsToRemove.push(resolvedPrev);
      }
    }

    if (shortcuts) {
      for (const sc of layout.shortcuts) {
        const scTargetPath = process.platform === 'win32' ? sc.path : `${sc.path}.json`;
        await assertRealParentContained(scTargetPath, layout);
        if (process.platform === 'win32') {
          try {
            const existingSc = await fs.lstat(scTargetPath);
            if (existingSc.isSymbolicLink() || existingSc.isDirectory()) {
              throw new Error(`Refusing to overwrite symlink or directory shortcut at "${scTargetPath}"`);
            }
          } catch (err) {
            if (err?.code !== 'ENOENT') throw err;
          }
        }
      }
    }

    // Refuse symlink/junction installDir or launcherPath before writing
    try {
      const dirLst = await fs.lstat(layout.installDir);
      if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) {
        throw new Error(`Refusing to install into symlink or non-directory "${layout.installDir}"`);
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      await fs.mkdir(layout.installDir, { recursive: true });
    }
    await writeFileAtomic(layout.launcherPath, exeBytes);
    const launcherDigest = await sha256File(layout.launcherPath);

    const installedShortcuts = [];
    if (shortcuts) {
      // Double-escape trailing backslashes so Windows CommandLineToArgvW preserves closing quote
      const escapedRootArg = resolvedEngineRoot.replace(/\\+$/, (m) => m + m);
      const lnkArgs = `--root "${escapedRootArg}"`;
      for (const sc of layout.shortcuts) {
        if (process.platform === 'win32') {
          createWindowsShortcutViaPowerShell({
            lnkPath: sc.path,
            target: layout.launcherPath,
            args: lnkArgs,
            workDir: resolvedEngineRoot,
            description: APP_DESCRIPTION,
          });
          const scStat = await fs.stat(sc.path);
          if (!scStat.isFile() || scStat.size === 0) {
            throw new Error(`Failed creating Windows shortcut at "${sc.path}"`);
          }
          installedShortcuts.push({
            name: sc.name,
            path: sc.path,
            kind: 'lnk',
            target: layout.launcherPath,
            args: lnkArgs,
            workingDirectory: resolvedEngineRoot,
          });
        } else {
          const descriptorPath = `${sc.path}.json`;
          const descriptor = {
            format: 'fremion-win32-shortcut-descriptor',
            name: sc.name,
            lnkPath: sc.path,
            target: layout.launcherPath,
            args: lnkArgs,
            workingDirectory: resolvedEngineRoot,
            description: APP_DESCRIPTION,
            note: 'Emitted cross-OS; native binary .lnk requires Windows IShellLinkW/IPersistFile.',
          };
          await writeFileAtomic(descriptorPath, `${JSON.stringify(descriptor, null, 2)}\n`);
          installedShortcuts.push({
            name: sc.name,
            path: descriptorPath,
            kind: 'descriptor',
            target: layout.launcherPath,
            args: lnkArgs,
            workingDirectory: resolvedEngineRoot,
          });
        }
      }
    }

    // Remove pre-validated orphaned previously owned shortcuts after new files/shortcuts succeeded
    for (const resolvedPrev of orphanShortcutsToRemove) {
      try {
        await fs.unlink(resolvedPrev);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
    }

    const files = [
      {
        role: 'launcher',
        path: layout.launcherPath,
        sha256: launcherDigest.sha256,
        sizeBytes: launcherDigest.sizeBytes,
      },
    ];

    const manifest = {
      appId: APP_ID,
      appName: APP_NAME,
      version,
      platform: 'win32',
      engineRoot: resolvedEngineRoot,
      installedAt,
      installDir: layout.installDir,
      launcherPath: layout.launcherPath,
      sha256: launcherDigest.sha256,
      sizeBytes: launcherDigest.sizeBytes,
      files,
      shortcuts: installedShortcuts,
    };

    await writeFileAtomic(layout.manifestPath, `${JSON.stringify(manifest, null, 2).normalize('NFC')}\n`);

    return {
      ok: true,
      installed: true,
      platform: 'win32',
      version,
      installDir: layout.installDir,
      manifestPath: layout.manifestPath,
      launcherPath: layout.launcherPath,
      sha256: launcherDigest.sha256,
      sizeBytes: launcherDigest.sizeBytes,
      shortcuts: installedShortcuts,
      manifest,
    };
  }

  // Shared icons for macOS and Linux
  const icons = await readBundledIcons(resolvedEngineRoot);

  if (layout.platform === 'darwin') {
    const infoPlistText = buildInfoPlistXml({ version, engineRoot: resolvedEngineRoot });
    const launcherScript = buildPosixLauncherScript(resolvedEngineRoot);
    const icnsBuf = buildIcnsFromPng(icons.pngBuf);

    await writeFileAtomic(layout.infoPlistPath, infoPlistText, 0o644);
    await writeFileAtomic(layout.launcherPath, launcherScript, 0o755);
    await writeFileAtomic(layout.svgIconPath, icons.svgBuf, 0o644);
    await writeFileAtomic(layout.pngIconPath, icons.pngBuf, 0o644);
    await writeFileAtomic(layout.icnsIconPath, icnsBuf, 0o644);

    const [launcherDigest, plistDigest, svgDigest, pngDigest, icnsDigest] = await Promise.all([
      sha256File(layout.launcherPath),
      sha256File(layout.infoPlistPath),
      sha256File(layout.svgIconPath),
      sha256File(layout.pngIconPath),
      sha256File(layout.icnsIconPath),
    ]);

    const files = [
      { role: 'launcher', path: layout.launcherPath, sha256: launcherDigest.sha256, sizeBytes: launcherDigest.sizeBytes },
      { role: 'infoPlist', path: layout.infoPlistPath, sha256: plistDigest.sha256, sizeBytes: plistDigest.sizeBytes },
      { role: 'iconSvg', path: layout.svgIconPath, sha256: svgDigest.sha256, sizeBytes: svgDigest.sizeBytes },
      { role: 'iconPng', path: layout.pngIconPath, sha256: pngDigest.sha256, sizeBytes: pngDigest.sizeBytes },
      { role: 'iconIcns', path: layout.icnsIconPath, sha256: icnsDigest.sha256, sizeBytes: icnsDigest.sizeBytes },
    ];

    const manifest = {
      appId: APP_ID,
      appName: APP_NAME,
      version,
      platform: 'darwin',
      engineRoot: resolvedEngineRoot,
      installedAt,
      installDir: layout.installDir,
      launcherPath: layout.launcherPath,
      sha256: launcherDigest.sha256,
      sizeBytes: launcherDigest.sizeBytes,
      hashes: {
        launcher: launcherDigest.sha256,
        infoPlist: plistDigest.sha256,
      },
      files,
      shortcuts: [],
    };

    await writeFileAtomic(layout.manifestPath, `${JSON.stringify(manifest, null, 2).normalize('NFC')}\n`, 0o644);

    return {
      ok: true,
      installed: true,
      platform: 'darwin',
      version,
      installDir: layout.installDir,
      manifestPath: layout.manifestPath,
      launcherPath: layout.launcherPath,
      infoPlistPath: layout.infoPlistPath,
      icnsIconPath: layout.icnsIconPath,
      launcherMode: getEffectiveMode(layout.launcherPath),
      sha256: launcherDigest.sha256,
      sizeBytes: launcherDigest.sizeBytes,
      shortcuts: [],
      manifest,
    };
  }

  // Linux XDG
  const launcherScript = buildPosixLauncherScript(resolvedEngineRoot);
  const desktopEntryText = buildLinuxDesktopEntry(layout.launcherPath);

  await writeFileAtomic(layout.launcherPath, launcherScript, 0o755);
  await writeFileAtomic(layout.desktopEntryPath, desktopEntryText, 0o644);
  await writeFileAtomic(layout.svgIconPath, icons.svgBuf, 0o644);
  await writeFileAtomic(layout.pngIconPath, icons.pngBuf, 0o644);

  const [launcherDigest, desktopDigest, svgDigest, pngDigest] = await Promise.all([
    sha256File(layout.launcherPath),
    sha256File(layout.desktopEntryPath),
    sha256File(layout.svgIconPath),
    sha256File(layout.pngIconPath),
  ]);

  const files = [
    { role: 'launcher', path: layout.launcherPath, sha256: launcherDigest.sha256, sizeBytes: launcherDigest.sizeBytes },
    { role: 'desktopEntry', path: layout.desktopEntryPath, sha256: desktopDigest.sha256, sizeBytes: desktopDigest.sizeBytes },
    { role: 'iconSvg', path: layout.svgIconPath, sha256: svgDigest.sha256, sizeBytes: svgDigest.sizeBytes },
    { role: 'iconPng', path: layout.pngIconPath, sha256: pngDigest.sha256, sizeBytes: pngDigest.sizeBytes },
  ];

  const manifest = {
    appId: APP_ID,
    appName: APP_NAME,
    version,
    platform: 'linux',
    engineRoot: resolvedEngineRoot,
    installedAt,
    installDir: layout.installDir,
    launcherPath: layout.launcherPath,
    sha256: launcherDigest.sha256,
    sizeBytes: launcherDigest.sizeBytes,
    hashes: {
      launcher: launcherDigest.sha256,
      desktopEntry: desktopDigest.sha256,
    },
    files,
    shortcuts: [],
  };

  await writeFileAtomic(layout.manifestPath, `${JSON.stringify(manifest, null, 2).normalize('NFC')}\n`, 0o644);

  return {
    ok: true,
    installed: true,
    platform: 'linux',
    version,
    installDir: layout.installDir,
    manifestPath: layout.manifestPath,
    launcherPath: layout.launcherPath,
    desktopEntryPath: layout.desktopEntryPath,
    launcherMode: getEffectiveMode(layout.launcherPath),
    sha256: launcherDigest.sha256,
    sizeBytes: launcherDigest.sizeBytes,
    shortcuts: [],
    manifest,
  };
}

/**
 * Inspect installation health and verify recorded SHA-256 checksums.
 */
export async function getStudioInstallStatus({
  platform = process.platform,
  prefix = null,
  verifyHash = true,
  homeDir = os.homedir(),
  localAppData = process.env.LOCALAPPDATA,
  appData = process.env.APPDATA,
  xdgDataHome = process.env.XDG_DATA_HOME,
} = {}) {
  const layout = resolveInstallLayout({ platform, prefix, homeDir, localAppData, appData, xdgDataHome });
  assertHostCanMutateLayout(layout);
  const pathMod = getPathModForLayout(layout);

  let rawManifest;
  try {
    rawManifest = await readRegularTextFile(layout.manifestPath);
  } catch (err) {
    if (err?.code === 'FM_NON_REGULAR_FILE') {
      return {
        ok: true,
        installed: true,
        healthy: false,
        hashOk: verifyHash ? false : null,
        platform: layout.platform,
        installDir: layout.installDir,
        manifestPath: layout.manifestPath,
        launcherPath: layout.launcherPath,
        shortcuts: [],
        issues: [`Manifest path is a symlink or non-regular file: ${layout.manifestPath}`],
      };
    }
    if (err?.code === 'ENOENT') {
      return {
        ok: true,
        installed: false,
        healthy: false,
        hashOk: null,
        platform: layout.platform,
        installDir: layout.installDir,
        manifestPath: layout.manifestPath,
        launcherPath: layout.launcherPath,
        shortcuts: [],
        issues: [],
      };
    }
    throw err;
  }

  let manifest;
  try {
    manifest = JSON.parse(rawManifest);
  } catch (err) {
    return {
      ok: true,
      installed: true,
      healthy: false,
      hashOk: verifyHash ? false : null,
      platform: layout.platform,
      installDir: layout.installDir,
      manifestPath: layout.manifestPath,
      launcherPath: layout.launcherPath,
      shortcuts: [],
      issues: [`Corrupted manifest.json: ${err?.message || err}`],
    };
  }

  const issues = [];
  let hashOk = verifyHash ? true : null;

  if (manifest?.appId !== APP_ID) {
    issues.push(`Unexpected appId "${manifest?.appId}" in manifest.json`);
    if (verifyHash) hashOk = false;
  }
  if (manifest?.platform !== layout.platform) {
    issues.push(`Platform mismatch in manifest.json: expected "${layout.platform}", got "${manifest?.platform}"`);
    if (verifyHash) hashOk = false;
  }

  // Verify recorded files
  const filesIsArray = Array.isArray(manifest?.files);
  const recordedFiles = filesIsArray ? manifest.files : [];
  if (!filesIsArray) {
    issues.push('Manifest files field must be an array');
    if (verifyHash) hashOk = false;
  } else if (recordedFiles.length === 0) {
    issues.push('Manifest records zero installed files');
    if (verifyHash) hashOk = false;
  }

  const expectedLauncherCmp = normalizeComparePath(layout.launcherPath, pathMod);
  let hasLauncherEntry = false;

  for (const entry of recordedFiles) {
    if (typeof entry?.path !== 'string' || !entry.path.trim()) {
      issues.push('Manifest contains invalid file entry');
      if (verifyHash) hashOk = false;
      continue;
    }
    if (!isAllowedUninstallTarget(entry.path, layout)) {
      issues.push(`Installed file path is outside allowed containment: ${entry.path}`);
      if (verifyHash) hashOk = false;
      continue;
    }
    const entryCmp = normalizeComparePath(entry.path, pathMod);
    if (entryCmp === expectedLauncherCmp) {
      hasLauncherEntry = true;
    }
    let lst;
    try {
      lst = await fs.lstat(entry.path);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        issues.push(`Missing installed file (${entry.role || 'file'}): ${entry.path}`);
      } else {
        issues.push(`Cannot stat installed file (${entry.role || 'file'}): ${entry.path} (${err?.code || err?.message})`);
      }
      if (verifyHash) hashOk = false;
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) {
      issues.push(`Installed path is a symlink or not a regular file: ${entry.path}`);
      if (verifyHash) hashOk = false;
      continue;
    }
    if (entry.sizeBytes !== undefined) {
      if (!Number.isInteger(entry.sizeBytes) || lst.size !== entry.sizeBytes) {
        issues.push(
          `Size mismatch for ${entry.role || pathMod.basename(entry.path)}: expected ${entry.sizeBytes}, got ${lst.size}`,
        );
        if (verifyHash) hashOk = false;
      }
    }
    if (verifyHash) {
      if (lst.size > MAX_HASH_FILE_BYTES) {
        hashOk = false;
        issues.push(`Installed file exceeds maximum hash size (${lst.size} > ${MAX_HASH_FILE_BYTES}): ${entry.path}`);
      } else if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
        hashOk = false;
        issues.push(`Missing or invalid SHA-256 digest for ${entry.role || pathMod.basename(entry.path)}`);
      } else {
        let actual;
        try {
          actual = await sha256File(entry.path);
        } catch (err) {
          hashOk = false;
          issues.push(`Failed hashing ${entry.role || pathMod.basename(entry.path)}: ${err?.message || err}`);
          continue;
        }
        if (actual.sha256 !== entry.sha256.toLowerCase()) {
          hashOk = false;
          issues.push(
            `SHA-256 mismatch for ${entry.role || pathMod.basename(entry.path)}: expected ${entry.sha256}, got ${actual.sha256}`,
          );
        }
      }
    }
  }

  if (!hasLauncherEntry) {
    issues.push(`Manifest does not record required launcher path: ${layout.launcherPath}`);
    if (verifyHash) hashOk = false;
  }

  // Verify recorded shortcuts exist
  const shortcutsIsArray = Array.isArray(manifest?.shortcuts);
  const recordedShortcuts = shortcutsIsArray ? manifest.shortcuts : [];
  if (manifest?.shortcuts !== undefined && !shortcutsIsArray) {
    issues.push('Manifest shortcuts field must be an array');
  }
  for (const sc of recordedShortcuts) {
    if (typeof sc?.path !== 'string' || !sc.path.trim()) {
      issues.push('Manifest contains invalid shortcut entry');
      continue;
    }
    if (!isAllowedUninstallTarget(sc.path, layout)) {
      issues.push(`Shortcut path is outside allowed containment: ${sc.path}`);
      continue;
    }
    try {
      const lst = await fs.lstat(sc.path);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        issues.push(`Shortcut is a symlink or not a regular file: ${sc.path}`);
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        issues.push(`Missing shortcut (${sc.name || 'shortcut'}): ${sc.path}`);
      } else {
        issues.push(`Cannot stat shortcut (${sc.name || 'shortcut'}): ${sc.path} (${err?.code || err?.message})`);
      }
    }
  }

  return {
    ok: true,
    installed: true,
    healthy: issues.length === 0,
    hashOk,
    platform: layout.platform,
    version: manifest?.version ?? null,
    engineRoot: manifest?.engineRoot ?? null,
    installedAt: manifest?.installedAt ?? null,
    installDir: layout.installDir,
    manifestPath: layout.manifestPath,
    launcherPath: manifest?.launcherPath || layout.launcherPath,
    sha256: manifest?.sha256 ?? null,
    sizeBytes: manifest?.sizeBytes ?? null,
    shortcuts: recordedShortcuts,
    issues,
  };
}

function getOwnedExactPaths(layout) {
  const pathMod = getPathModForLayout(layout);
  const owned = new Set([
    normalizeComparePath(layout.manifestPath, pathMod),
    normalizeComparePath(layout.launcherPath, pathMod),
  ]);
  if (layout.platform === 'win32') {
    for (const sc of layout.shortcuts) {
      owned.add(normalizeComparePath(sc.path, pathMod));
      owned.add(normalizeComparePath(`${sc.path}.json`, pathMod));
    }
  } else if (layout.platform === 'darwin') {
    owned.add(normalizeComparePath(layout.infoPlistPath, pathMod));
    owned.add(normalizeComparePath(layout.svgIconPath, pathMod));
    owned.add(normalizeComparePath(layout.pngIconPath, pathMod));
    if (layout.icnsIconPath) {
      owned.add(normalizeComparePath(layout.icnsIconPath, pathMod));
    }
  } else if (layout.platform === 'linux') {
    owned.add(normalizeComparePath(layout.desktopEntryPath, pathMod));
    owned.add(normalizeComparePath(layout.svgIconPath, pathMod));
    owned.add(normalizeComparePath(layout.pngIconPath, pathMod));
  }
  return owned;
}

function isAllowedUninstallTarget(candidatePath, layout) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim() || CONTROL_CHAR_RE.test(candidatePath)) {
    return false;
  }
  const pathMod = getPathModForLayout(layout);
  if (!pathMod.isAbsolute(candidatePath)) {
    return false;
  }
  const absCmp = normalizeComparePath(candidatePath, pathMod);
  return getOwnedExactPaths(layout).has(absCmp);
}

function getExpectedWin32ShortcutDir(targetPath, layout) {
  const pathMod = getPathModForLayout(layout);
  const targetCmp = normalizeComparePath(targetPath, pathMod);
  for (const sc of layout.shortcuts) {
    const scCmp = normalizeComparePath(sc.path, pathMod);
    const descCmp = normalizeComparePath(`${sc.path}.json`, pathMod);
    if (targetCmp === scCmp || targetCmp === descCmp) {
      return sc.name === 'desktop' ? layout.desktopDir : layout.startMenuDir;
    }
  }
  return null;
}

async function assertRealParentContained(targetPath, layout) {
  const pathMod = getPathModForLayout(layout);
  const parentDir = pathMod.dirname(targetPath);

  if (layout.usingPrefix && layout.prefix) {
    let parentLst;
    try {
      parentLst = await fs.lstat(parentDir);
    } catch (err) {
      if (err?.code === 'ENOENT') return { exists: false };
      throw err;
    }
    if (parentLst.isSymbolicLink() || !parentLst.isDirectory()) {
      throw new Error(
        `Refusing to uninstall path whose parent directory is a symlink/junction: "${targetPath}"`,
      );
    }
    const realPrefix = await fs.realpath(layout.prefix);
    const realParent = await fs.realpath(parentDir);
    if (
      normalizeComparePath(realParent, pathMod) !== normalizeComparePath(realPrefix, pathMod)
      && !isPathStrictlyInside(realParent, realPrefix, pathMod)
    ) {
      throw new Error(
        `Refusing to uninstall path whose real parent escapes prefix: "${targetPath}"`,
      );
    }
    return { exists: true };
  }

  if (layout.platform === 'win32') {
    const expectedShortcutDir = getExpectedWin32ShortcutDir(targetPath, layout);
    if (expectedShortcutDir) {
      let dirLst;
      try {
        dirLst = await fs.lstat(expectedShortcutDir);
      } catch (err) {
        if (err?.code === 'ENOENT') return { exists: false };
        throw err;
      }
      if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) {
        throw new Error(
          `Refusing to uninstall shortcut whose parent directory is a symlink/junction: "${expectedShortcutDir}"`,
        );
      }
      const realExpected = await fs.realpath(expectedShortcutDir);
      const realParent = await fs.realpath(parentDir);
      if (normalizeComparePath(realParent, pathMod) !== normalizeComparePath(realExpected, pathMod)) {
        throw new Error(
          `Refusing to uninstall shortcut whose real parent escapes expected directory: "${targetPath}"`,
        );
      }
      return { exists: true };
    }
  }

  // Default install non-shortcut target
  let parentLst;
  try {
    parentLst = await fs.lstat(parentDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false };
    throw err;
  }
  if (parentLst.isSymbolicLink() || !parentLst.isDirectory()) {
    throw new Error(
      `Refusing to uninstall path whose real parent escapes installDir: "${targetPath}"`,
    );
  }

  if (layout.platform === 'win32' || layout.platform === 'darwin') {
    let installDirLst;
    try {
      installDirLst = await fs.lstat(layout.installDir);
    } catch (err) {
      if (err?.code === 'ENOENT') return { exists: false };
      throw err;
    }
    if (installDirLst.isSymbolicLink() || !installDirLst.isDirectory()) {
      throw new Error(
        `Refusing to uninstall path whose installDir is a symlink/junction: "${layout.installDir}"`,
      );
    }
    const realInstallDir = await fs.realpath(layout.installDir);
    const realParent = await fs.realpath(parentDir);
    if (
      normalizeComparePath(realParent, pathMod) !== normalizeComparePath(realInstallDir, pathMod)
      && !isPathStrictlyInside(realParent, realInstallDir, pathMod)
    ) {
      throw new Error(
        `Refusing to uninstall path whose real parent escapes installDir: "${targetPath}"`,
      );
    }
    return { exists: true };
  }

  // Linux default layout: verify neither base dir (installDir or XDG_DATA_HOME shareDir) is a symlink
  const linuxBaseDir = isPathStrictlyInside(targetPath, layout.installDir, pathMod)
    ? layout.installDir
    : (layout.shareDir && isPathStrictlyInside(targetPath, layout.shareDir, pathMod) ? layout.shareDir : null);
  if (linuxBaseDir) {
    let baseLst;
    try {
      baseLst = await fs.lstat(linuxBaseDir);
    } catch (err) {
      if (err?.code === 'ENOENT') return { exists: false };
      throw err;
    }
    if (baseLst.isSymbolicLink() || !baseLst.isDirectory()) {
      throw new Error(
        `Refusing to uninstall path whose base directory is a symlink/junction: "${linuxBaseDir}"`,
      );
    }
    const realBaseDir = await fs.realpath(linuxBaseDir);
    const realParent = await fs.realpath(parentDir);
    if (
      normalizeComparePath(realParent, pathMod) !== normalizeComparePath(realBaseDir, pathMod)
      && !isPathStrictlyInside(realParent, realBaseDir, pathMod)
    ) {
      throw new Error(
        `Refusing to uninstall path whose real parent escapes installDir: "${targetPath}"`,
      );
    }
  }
  return { exists: true };
}

/**
 * Uninstall ONLY files, shortcuts, and empty directories recorded in `manifest.json`.
 * Never deletes parent directories or user files outside the install manifest.
 */
export async function uninstallStudio({
  platform = process.platform,
  prefix = null,
  dryRun = false,
  homeDir = os.homedir(),
  localAppData = process.env.LOCALAPPDATA,
  appData = process.env.APPDATA,
  xdgDataHome = process.env.XDG_DATA_HOME,
} = {}) {
  const layout = resolveInstallLayout({ platform, prefix, homeDir, localAppData, appData, xdgDataHome });
  assertHostCanMutateLayout(layout);
  const pathMod = getPathModForLayout(layout);

  let rawManifest;
  try {
    rawManifest = await readRegularTextFile(layout.manifestPath);
  } catch (err) {
    if (err?.code === 'FM_NON_REGULAR_FILE') {
      throw new Error(`Refusing to uninstall: manifest path is a symlink or non-regular file: "${layout.manifestPath}"`, { cause: err });
    }
    if (err?.code === 'ENOENT') {
      return {
        ok: true,
        uninstalled: false,
        dryRun: Boolean(dryRun),
        platform: layout.platform,
        installDir: layout.installDir,
        removed: [],
        wouldRemove: [],
        missing: [],
      };
    }
    throw err;
  }

  let manifest;
  try {
    manifest = JSON.parse(rawManifest);
  } catch (err) {
    throw new Error(`Corrupted manifest.json at "${layout.manifestPath}": ${err?.message || err}`, { cause: err });
  }

  if (manifest?.appId !== APP_ID) {
    throw new Error(
      `Refusing to uninstall: unexpected appId "${manifest?.appId}" in "${layout.manifestPath}"`,
    );
  }
  if (manifest?.platform !== layout.platform) {
    throw new Error(
      `Refusing to uninstall: platform mismatch (expected "${layout.platform}", got "${manifest?.platform}") in "${layout.manifestPath}"`,
    );
  }
  if (!Array.isArray(manifest?.files) || !Array.isArray(manifest?.shortcuts)) {
    throw new Error(
      `Refusing to uninstall: invalid manifest schema (files and shortcuts must be arrays) in "${layout.manifestPath}"`,
    );
  }

  const manifestKey = normalizeComparePath(layout.manifestPath, pathMod);
  const rawCandidates = [];
  for (const entry of manifest.files) {
    if (typeof entry?.path !== 'string' || !entry.path.trim()) {
      throw new Error(`Refusing to uninstall: invalid file entry path in "${layout.manifestPath}"`);
    }
    rawCandidates.push(entry.path);
  }
  for (const sc of manifest.shortcuts) {
    if (typeof sc?.path !== 'string' || !sc.path.trim()) {
      throw new Error(`Refusing to uninstall: invalid shortcut entry path in "${layout.manifestPath}"`);
    }
    rawCandidates.push(sc.path);
  }

  const uniqueCandidates = [];
  const seen = new Set();
  for (const rawTarget of rawCandidates) {
    if (!isAllowedUninstallTarget(rawTarget, layout)) {
      throw new Error(
        `Refusing to uninstall path outside allowed installation containment: "${rawTarget}"`,
      );
    }
    const resolved = pathMod.resolve(rawTarget);
    const key = normalizeComparePath(resolved, pathMod);
    if (key === manifestKey) continue; // manifest.json is strictly deleted last
    if (!seen.has(key)) {
      seen.add(key);
      uniqueCandidates.push(resolved);
    }
  }
  uniqueCandidates.push(pathMod.resolve(layout.manifestPath));

  // Pass 1: Pre-validate ALL targets before mutating disk
  const targetsToUnlink = [];
  const missing = [];

  for (const target of uniqueCandidates) {
    const parentCheck = await assertRealParentContained(target, layout);
    if (!parentCheck.exists) {
      missing.push(target);
      continue;
    }

    let lst;
    try {
      lst = await fs.lstat(target);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        missing.push(target);
        continue;
      }
      throw err;
    }

    if (lst.isDirectory() && !lst.isSymbolicLink()) {
      throw new Error(`Refusing to unlink directory entry from manifest: "${target}"`);
    }
    if (lst.isSymbolicLink()) {
      const targetStat = await fs.stat(target).catch(() => null);
      if (targetStat?.isDirectory()) {
        throw new Error(`Refusing to unlink directory symlink/junction entry from manifest: "${target}"`);
      }
    }
    targetsToUnlink.push(target);
  }

  // Pass 2: Unlink validated targets (manifest.json is strictly last)
  const removed = [];
  const wouldRemove = [];
  for (const target of targetsToUnlink) {
    if (dryRun) {
      wouldRemove.push(target);
    } else {
      await fs.unlink(target);
      removed.push(target);
    }
  }

  // Clean up only empty install-owned directories (never following symlinks/junctions)
  for (const dirPath of layout.removableEmptyDirs) {
    const absDir = pathMod.resolve(dirPath);
    if (layout.usingPrefix && layout.prefix && !isPathStrictlyInside(absDir, layout.prefix, pathMod)) {
      continue;
    }
    try {
      const dirStat = await fs.lstat(absDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        continue;
      }
      const entries = await fs.readdir(absDir);
      if (entries.length === 0) {
        if (dryRun) {
          wouldRemove.push(absDir);
        } else {
          await fs.rmdir(absDir);
          removed.push(absDir);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTEMPTY') {
        throw err;
      }
    }
  }

  return {
    ok: true,
    uninstalled: !dryRun,
    dryRun: Boolean(dryRun),
    platform: layout.platform,
    installDir: layout.installDir,
    removed,
    wouldRemove,
    missing,
  };
}

export default {
  APP_ID,
  APP_NAME,
  SUPPORTED_PLATFORMS,
  MAX_STUDIO_EXE_BYTES,
  buildIcnsFromPng,
  desktopExecQuote,
  resolveInstallLayout,
  installStudio,
  getStudioInstallStatus,
  uninstallStudio,
};
