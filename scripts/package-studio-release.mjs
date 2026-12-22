/**
 * Fremion Studio — Cross-Platform Release Packager (`W10-M5` / `ADR-047`)
 *
 * Pure Node ESM (`>= 22`) using built-in `node:zlib` with a deterministic POSIX ustar `.tar.gz` writer.
 * Generates untracked release artifacts under `--out <dir>` (default `dist/release`):
 *   - `fremion-studio-win-x64.exe`    (< 204,800 bytes)
 *   - `fremion-studio-macos-app.tar.gz` (`Fremion Studio.app/`, `install.sh`, `README-MACOS.txt`)
 *   - `fremion-studio-linux-xdg.tar.gz` (`bin/`, `share/applications/`, `share/icons/`, `install.sh`, `README-LINUX.txt`)
 *   - `SHA256SUMS.txt`                 (sorted lowercase `<sha256>  <filename>\n`)
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

import {
  APP_DESCRIPTION,
  APP_ID,
  APP_NAME,
  MAX_STUDIO_EXE_BYTES,
  buildIcnsFromPng,
} from '../src/studio/installer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

function compareCodeUnits(a, b) {
  const sa = String(a);
  const sb = String(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function writeOctalField(buf, offset, length, value) {
  const oct = value.toString(8);
  const maxDigits = length - 1;
  if (oct.length > maxDigits) {
    throw new RangeError(`Tar octal field overflow: value=${value} exceeds ${maxDigits} digits`);
  }
  const padded = oct.padStart(maxDigits, '0');
  buf.write(padded, offset, maxDigits, 'ascii');
  buf[offset + maxDigits] = 0;
}

export function splitTarPath(rawName) {
  const normalized = String(rawName ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0') || /(?:^|\/)\.\.(?:\/|$)/.test(normalized)) {
    throw new RangeError(`Invalid tar entry path: "${rawName}"`);
  }
  const isDir = normalized.endsWith('/');
  const trimmed = isDir ? normalized.replace(/\/+$/, '') : normalized;
  if (!trimmed) {
    throw new RangeError(`Invalid tar entry path: "${rawName}"`);
  }
  const full = isDir ? `${trimmed}/` : trimmed;
  if (Buffer.byteLength(full, 'utf8') <= 100) {
    return { name: full, prefix: '' };
  }
  const parts = trimmed.split('/');
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('/');
    const nameBase = parts.slice(i).join('/');
    const name = isDir ? `${nameBase}/` : nameBase;
    if (
      Buffer.byteLength(name, 'utf8') > 0
      && Buffer.byteLength(name, 'utf8') <= 100
      && Buffer.byteLength(prefix, 'utf8') <= 155
    ) {
      return { name, prefix };
    }
  }
  throw new RangeError(`Tar entry path exceeds ustar name+prefix limits: "${full}"`);
}

function makeUstarHeader({ name, mode = 0o644, size = 0, typeflag = '0' }) {
  const header = Buffer.alloc(512, 0);
  const { name: shortName, prefix } = splitTarPath(name);

  header.write(shortName, 0, 100, 'utf8');
  writeOctalField(header, 100, 8, mode & 0o7777);
  writeOctalField(header, 108, 8, 0); // uid
  writeOctalField(header, 116, 8, 0); // gid
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0); // deterministic mtime = 0
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('root', 265, 32, 'ascii');
  header.write('root', 297, 32, 'ascii');
  writeOctalField(header, 329, 8, 0); // devmajor
  writeOctalField(header, 337, 8, 0); // devminor
  if (prefix) {
    header.write(prefix, 345, 155, 'utf8');
  }

  let checksum = 0;
  for (let i = 0; i < 512; i++) {
    checksum += header[i];
  }
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/**
 * Create a deterministic POSIX ustar `.tar` archive buffer sorted by normalized entry path.
 *
 * @param {Array<{ name: string, data?: Buffer|Uint8Array|string, mode?: number, type?: 'file'|'dir' }>} entries
 */
export function createDeterministicTarBuffer(entries) {
  const normalized = entries.map((entry) => {
    const raw = String(entry?.name ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const isDir = entry.type === 'dir' || raw.endsWith('/');
    const base = isDir ? raw.replace(/\/+$/, '') : raw;
    const normName = isDir ? `${base}/` : base;
    if (!base || normName.includes('\0') || /(?:^|\/)\.\.(?:\/|$)/.test(normName)) {
      throw new RangeError(`Invalid tar entry path: "${entry?.name}"`);
    }
    return { entry, isDir, normName };
  });

  normalized.sort((a, b) => compareCodeUnits(a.normName, b.normName));

  const seen = new Set();
  for (const item of normalized) {
    if (seen.has(item.normName)) {
      throw new Error(`Duplicate tar entry path: "${item.normName}"`);
    }
    seen.add(item.normName);
  }

  const chunks = [];

  for (const { entry, isDir, normName } of normalized) {
    if (isDir) {
      chunks.push(makeUstarHeader({ name: normName, mode: entry.mode ?? 0o755, size: 0, typeflag: '5' }));
      continue;
    }
    const dataBuf = Buffer.isBuffer(entry.data)
      ? entry.data
      : entry.data instanceof Uint8Array
        ? Buffer.from(entry.data)
        : Buffer.from(String(entry.data ?? ''), 'utf8');
    chunks.push(makeUstarHeader({
      name: normName,
      mode: entry.mode ?? 0o644,
      size: dataBuf.byteLength,
      typeflag: '0',
    }));
    if (dataBuf.byteLength > 0) {
      chunks.push(dataBuf);
      const pad = (512 - (dataBuf.byteLength % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }

  // Two 512-byte zero EOF blocks
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

function buildMacosInfoPlist(version) {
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
    `  <string>${xmlEscape(version)}</string>`,
    '  <key>CFBundleVersion</key>',
    `  <string>${xmlEscape(version)}</string>`,
    '  <key>LSMinimumSystemVersion</key>',
    '  <string>12.0</string>',
    '  <key>NSHighResolutionCapable</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function buildReleasePosixLauncher() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    '[ -n "${HOME:-}" ] || { echo "Error: HOME is unset" >&2; exit 1; }',
    'ENGINE_ROOT="${FREMION_ENGINE_ROOT:-}"',
    'if [ -z "$ENGINE_ROOT" ]; then',
    '  SELF_DIR="$(CDPATH=\'\' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    '  if [ -f "$SELF_DIR/../Resources/engine-root.txt" ]; then',
    '    ENGINE_ROOT="$(tr -d \'\\r\' < "$SELF_DIR/../Resources/engine-root.txt")"',
    '  elif [ -f "$HOME/.config/fremion/engine-root" ]; then',
    '    ENGINE_ROOT="$(tr -d \'\\r\' < "$HOME/.config/fremion/engine-root")"',
    '  fi',
    'fi',
    'if [ -z "$ENGINE_ROOT" ] || [ ! -f "$ENGINE_ROOT/bin/fremion.js" ]; then',
    '  echo "Error: Set FREMION_ENGINE_ROOT to your Fremion repository path or install via: node bin/fremion.js studio install" >&2',
    '  exit 1',
    'fi',
    'if ! command -v node >/dev/null 2>&1; then',
    '  echo "Error: Node.js (>= 22) is required but was not found on PATH." >&2',
    '  exit 1',
    'fi',
    'exec node "$ENGINE_ROOT/bin/fremion.js" studio --desktop "$@"',
    '',
  ].join('\n');
}

function buildMacosInstallScript() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '[ -n "${HOME:-}" ] || { echo "Error: HOME is unset" >&2; exit 1; }',
    'SCRIPT_DIR="$(CDPATH=\'\' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    'EXPLICIT_ROOT=0',
    'if [ "$#" -ge 1 ]; then',
    '  EXPLICIT_ROOT=1',
    '  ENGINE_ROOT="$1"',
    'else',
    '  ENGINE_ROOT="${FREMION_ENGINE_ROOT:-}"',
    'fi',
    'if [ "$EXPLICIT_ROOT" -eq 1 ] || [ -n "$ENGINE_ROOT" ]; then',
    '  if [ -z "$ENGINE_ROOT" ] || [ ! -f "$ENGINE_ROOT/bin/fremion.js" ]; then',
    '    echo "Error: Fremion repository entrypoint not found at ${ENGINE_ROOT}/bin/fremion.js" >&2',
    '    exit 1',
    '  fi',
    '  if ! command -v node >/dev/null 2>&1; then',
    '    echo "Error: Node.js (>= 22) is required but was not found on PATH." >&2',
    '    exit 1',
    '  fi',
    '  exec node "$ENGINE_ROOT/bin/fremion.js" studio install --platform darwin --force',
    'fi',
    'DEST="$HOME/Applications/Fremion Studio.app"',
    'mkdir -p "$HOME/Applications"',
    'rm -rf "$DEST"',
    'cp -R "$SCRIPT_DIR/Fremion Studio.app" "$DEST"',
    'chmod +x "$DEST/Contents/MacOS/fremion-studio"',
    'echo "Installed $DEST. Set FREMION_ENGINE_ROOT or run: node <repo-root>/bin/fremion.js studio install"',
    '',
  ].join('\n');
}

function buildMacosReadme(version) {
  return [
    `Fremion Studio v${version} — macOS Application Bundle`,
    '====================================================',
    '',
    'Recommended installation (binds directly to your local Fremion repository):',
    '  node <repo-root>/bin/fremion.js studio install',
    '',
    'Offline archive installation:',
    '  1. Extract this archive.',
    '  2. Run: ./install.sh /path/to/fremion-repo',
    '     (or copy "Fremion Studio.app" into ~/Applications/ and export FREMION_ENGINE_ROOT).',
    '',
    'Requires Node.js >= 22 and Google Chrome, Microsoft Edge, or Chromium.',
    '',
  ].join('\n');
}

function buildLinuxDesktopEntry() {
  return [
    '[Desktop Entry]',
    'Version=1.5',
    'Type=Application',
    `Name=${APP_NAME}`,
    'GenericName=Video Engine & AI Co-Creation Studio',
    `Comment=${APP_DESCRIPTION}`,
    'Exec=fremion-studio %F',
    'Icon=fremion-studio',
    'Categories=AudioVideo;Video;Graphics;Development;',
    'Terminal=false',
    'StartupNotify=true',
    'StartupWMClass=FremionStudio',
    '',
  ].join('\n');
}

function buildLinuxInstallScript() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '[ -n "${HOME:-}" ] || { echo "Error: HOME is unset" >&2; exit 1; }',
    'if [ -n "${XDG_DATA_HOME:-}" ]; then',
    '  case "$XDG_DATA_HOME" in',
    '    /*) ;;',
    '    *) echo "Error: XDG_DATA_HOME must be an absolute path" >&2; exit 1 ;;',
    '  esac',
    'fi',
    'SCRIPT_DIR="$(CDPATH=\'\' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    'EXPLICIT_ROOT=0',
    'if [ "$#" -ge 1 ]; then',
    '  EXPLICIT_ROOT=1',
    '  ENGINE_ROOT="$1"',
    'else',
    '  ENGINE_ROOT="${FREMION_ENGINE_ROOT:-}"',
    'fi',
    'if [ "$EXPLICIT_ROOT" -eq 1 ] || [ -n "$ENGINE_ROOT" ]; then',
    '  if [ -z "$ENGINE_ROOT" ] || [ ! -f "$ENGINE_ROOT/bin/fremion.js" ]; then',
    '    echo "Error: Fremion repository entrypoint not found at ${ENGINE_ROOT}/bin/fremion.js" >&2',
    '    exit 1',
    '  fi',
    '  if ! command -v node >/dev/null 2>&1; then',
    '    echo "Error: Node.js (>= 22) is required but was not found on PATH." >&2',
    '    exit 1',
    '  fi',
    '  exec node "$ENGINE_ROOT/bin/fremion.js" studio install --platform linux --force',
    'fi',
    'PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}"',
    'BIN_DIR="$HOME/.local/bin"',
    'mkdir -p "$BIN_DIR" "$PREFIX/applications" "$PREFIX/icons/hicolor/scalable/apps" "$PREFIX/icons/hicolor/512x512/apps"',
    'install -m 0755 "$SCRIPT_DIR/bin/fremion-studio" "$BIN_DIR/fremion-studio"',
    'install -m 0644 "$SCRIPT_DIR/share/applications/fremion-studio.desktop" "$PREFIX/applications/fremion-studio.desktop"',
    'install -m 0644 "$SCRIPT_DIR/share/icons/hicolor/scalable/apps/fremion-studio.svg" "$PREFIX/icons/hicolor/scalable/apps/fremion-studio.svg"',
    'install -m 0644 "$SCRIPT_DIR/share/icons/hicolor/512x512/apps/fremion-studio.png" "$PREFIX/icons/hicolor/512x512/apps/fremion-studio.png"',
    'echo "Installed Fremion Studio into $BIN_DIR and $PREFIX. Set FREMION_ENGINE_ROOT or run: node <repo-root>/bin/fremion.js studio install"',
    '',
  ].join('\n');
}

function buildLinuxReadme(version) {
  return [
    `Fremion Studio v${version} — Linux XDG Desktop Package`,
    '====================================================',
    '',
    'Recommended installation (binds directly to your local Fremion repository):',
    '  node <repo-root>/bin/fremion.js studio install',
    '',
    'Offline archive installation:',
    '  1. Extract this archive.',
    '  2. Run: ./install.sh /path/to/fremion-repo',
    '',
    'Requires Node.js >= 22 and Google Chrome, Chromium, or Microsoft Edge.',
    '',
  ].join('\n');
}

function gzipDeterministic(buf) {
  const gz = gzipSync(buf, { level: 9 });
  // Normalize OS byte (header offset 9) to 0x03 (Unix) for cross-OS determinism
  if (gz.byteLength >= 10) {
    gz[9] = 0x03;
  }
  return gz;
}

/**
 * Package Windows `.exe`, macOS `.app.tar.gz`, Linux XDG `.tar.gz`, and `SHA256SUMS.txt`.
 */
export async function packageStudioRelease({
  repoRoot = DEFAULT_REPO_ROOT,
  outDir = null,
  exePath = null,
  buildExe = false,
  allowMissingExe = false,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot || DEFAULT_REPO_ROOT);
  const resolvedOut = path.resolve(outDir || path.join(resolvedRoot, 'dist', 'release'));
  const pkg = JSON.parse(await fs.readFile(path.join(resolvedRoot, 'package.json'), 'utf8'));
  const version = typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.0.0';

  const [svgBuf, png512Buf] = await Promise.all([
    fs.readFile(path.join(resolvedRoot, 'src', 'studio', 'ui', 'icon.svg')),
    fs.readFile(path.join(resolvedRoot, 'src', 'studio', 'ui', 'app-icon-512.png')),
  ]);

  await fs.mkdir(resolvedOut, { recursive: true });
  const artifacts = [];

  // 1. Windows EXE (< 200 KB)
  const srcExe = path.resolve(exePath || path.join(resolvedRoot, 'dist', 'fremion-studio.exe'));
  let hasExe = false;
  try {
    const st = await fs.lstat(srcExe);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Windows launcher "${srcExe}" is a symlink or non-regular file.`);
    }
    hasExe = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    hasExe = false;
  }
  if (!hasExe && buildExe && process.platform === 'win32') {
    const { buildStudioExe } = await import('./build-studio-exe.mjs');
    await buildStudioExe({ repoRoot: resolvedRoot, outPath: srcExe });
    hasExe = true;
  }

  const exeOutName = 'fremion-studio-win-x64.exe';
  const exeOutPath = path.join(resolvedOut, exeOutName);

  if (hasExe) {
    const exeBuf = await fs.readFile(srcExe);
    if (exeBuf.byteLength === 0 || exeBuf.byteLength >= MAX_STUDIO_EXE_BYTES) {
      throw new Error(
        `Windows launcher "${srcExe}" (${exeBuf.byteLength} bytes) violates size budget (0 < size < ${MAX_STUDIO_EXE_BYTES} bytes).`,
      );
    }
    if (exeBuf.byteLength < 2 || exeBuf[0] !== 0x4d || exeBuf[1] !== 0x5a) {
      throw new Error(`Windows launcher "${srcExe}" is missing valid MZ executable header.`);
    }
    await fs.writeFile(exeOutPath, exeBuf);
    artifacts.push({
      name: exeOutName,
      path: exeOutPath,
      sizeBytes: exeBuf.byteLength,
      sha256: sha256Hex(exeBuf),
    });
  } else if (!allowMissingExe) {
    throw new Error(
      `Missing Windows launcher "${srcExe}". Run "npm run build:studio-exe" (or pass --build-exe / --allow-missing-exe).`,
    );
  } else {
    // Ensure no stale binary sits unlisted next to SHA256SUMS.txt
    await fs.rm(exeOutPath, { force: true });
  }

  const releaseLauncher = buildReleasePosixLauncher();
  const icnsBuf = buildIcnsFromPng(png512Buf);

  // 2. macOS .app.tar.gz
  const macTar = createDeterministicTarBuffer([
    { name: 'Fremion Studio.app/', type: 'dir', mode: 0o755 },
    { name: 'Fremion Studio.app/Contents/', type: 'dir', mode: 0o755 },
    { name: 'Fremion Studio.app/Contents/MacOS/', type: 'dir', mode: 0o755 },
    { name: 'Fremion Studio.app/Contents/Resources/', type: 'dir', mode: 0o755 },
    { name: 'Fremion Studio.app/Contents/Info.plist', data: buildMacosInfoPlist(version), mode: 0o644 },
    { name: 'Fremion Studio.app/Contents/MacOS/fremion-studio', data: releaseLauncher, mode: 0o755 },
    { name: 'Fremion Studio.app/Contents/Resources/fremion-studio.svg', data: svgBuf, mode: 0o644 },
    { name: 'Fremion Studio.app/Contents/Resources/app-icon-512.png', data: png512Buf, mode: 0o644 },
    { name: 'Fremion Studio.app/Contents/Resources/fremion-studio.icns', data: icnsBuf, mode: 0o644 },
    { name: 'install.sh', data: buildMacosInstallScript(), mode: 0o755 },
    { name: 'README-MACOS.txt', data: buildMacosReadme(version), mode: 0o644 },
  ]);
  const macGz = gzipDeterministic(macTar);
  const macName = 'fremion-studio-macos-app.tar.gz';
  const macOutPath = path.join(resolvedOut, macName);
  await fs.writeFile(macOutPath, macGz);
  artifacts.push({
    name: macName,
    path: macOutPath,
    sizeBytes: macGz.byteLength,
    sha256: sha256Hex(macGz),
  });

  // 3. Linux XDG .tar.gz
  const linuxTar = createDeterministicTarBuffer([
    { name: 'bin/', type: 'dir', mode: 0o755 },
    { name: 'bin/fremion-studio', data: releaseLauncher, mode: 0o755 },
    { name: 'share/', type: 'dir', mode: 0o755 },
    { name: 'share/applications/', type: 'dir', mode: 0o755 },
    { name: 'share/applications/fremion-studio.desktop', data: buildLinuxDesktopEntry(), mode: 0o644 },
    { name: 'share/icons/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/scalable/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/scalable/apps/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/scalable/apps/fremion-studio.svg', data: svgBuf, mode: 0o644 },
    { name: 'share/icons/hicolor/512x512/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/512x512/apps/', type: 'dir', mode: 0o755 },
    { name: 'share/icons/hicolor/512x512/apps/fremion-studio.png', data: png512Buf, mode: 0o644 },
    { name: 'install.sh', data: buildLinuxInstallScript(), mode: 0o755 },
    { name: 'README-LINUX.txt', data: buildLinuxReadme(version), mode: 0o644 },
  ]);
  const linuxGz = gzipDeterministic(linuxTar);
  const linuxName = 'fremion-studio-linux-xdg.tar.gz';
  const linuxOutPath = path.join(resolvedOut, linuxName);
  await fs.writeFile(linuxOutPath, linuxGz);
  artifacts.push({
    name: linuxName,
    path: linuxOutPath,
    sizeBytes: linuxGz.byteLength,
    sha256: sha256Hex(linuxGz),
  });

  // 4. SHA256SUMS.txt (strict code-unit sorted order for cross-OS reproducibility)
  const sortedArtifacts = [...artifacts].sort((a, b) => compareCodeUnits(a.name, b.name));
  const sumsContent = `${sortedArtifacts.map((a) => `${a.sha256}  ${a.name}`).join('\n')}\n`;
  const sumsPath = path.join(resolvedOut, 'SHA256SUMS.txt');
  await fs.writeFile(sumsPath, sumsContent, 'utf8');

  return {
    ok: true,
    version,
    outDir: resolvedOut,
    artifacts: sortedArtifacts,
    sha256SumsPath: sumsPath,
  };
}

function readRequiredArgValue(argv, i, flagName) {
  const tok = argv[i];
  if (tok.startsWith(`${flagName}=`)) {
    const val = tok.slice(flagName.length + 1);
    if (!val.trim()) {
      throw new Error(`Missing value for ${flagName}`);
    }
    return { value: val, nextIndex: i };
  }
  const next = argv[i + 1];
  if (next === undefined || !next.trim() || next.startsWith('--')) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return { value: next, nextIndex: i + 1 };
}

const USAGE = 'Usage: node scripts/package-studio-release.mjs [--out <dir>] [--exe <path>] [--build-exe] [--allow-missing-exe] [--json] [--help]\n';

function parseCliArgs(argv) {
  const opts = {
    outDir: null,
    exePath: null,
    buildExe: false,
    allowMissingExe: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') {
      opts.help = true;
    } else if (tok === '--out' || tok.startsWith('--out=')) {
      const parsed = readRequiredArgValue(argv, i, '--out');
      opts.outDir = parsed.value;
      i = parsed.nextIndex;
    } else if (tok === '--exe' || tok.startsWith('--exe=')) {
      const parsed = readRequiredArgValue(argv, i, '--exe');
      opts.exePath = parsed.value;
      i = parsed.nextIndex;
    } else if (tok === '--build-exe') {
      opts.buildExe = true;
    } else if (tok === '--allow-missing-exe') {
      opts.allowMissingExe = true;
    } else if (tok === '--json') {
      opts.json = true;
    } else {
      throw new Error(`Unknown argument "${tok}". ${USAGE.trim()}`);
    }
  }
  return opts;
}

const isMain = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;

if (isMain && !process.env.NODE_TEST_CONTEXT) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(USAGE);
    } else {
      const res = await packageStudioRelease(opts);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(`Packaged Fremion Studio v${res.version} into ${res.outDir}\n`);
        for (const a of res.artifacts) {
          process.stdout.write(`  - ${a.name} (${a.sizeBytes} bytes, sha256=${a.sha256.slice(0, 12)}...)\n`);
        }
        process.stdout.write(`  - SHA256SUMS.txt\n`);
      }
    }
  } catch (err) {
    process.stderr.write(`Error: ${err?.message || err}\n`);
    process.exitCode = 1;
  }
}
