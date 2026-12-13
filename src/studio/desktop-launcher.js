import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  discoverChromeBinary,
  getLinuxCiSandboxFlags,
  killPidTreeAsync,
  killPidTreeSync,
} from '../render/cdp-client.js';
export { getLinuxCiSandboxFlags };
import { startStudioServer } from './server.js';

const execFileAsync = promisify(execFile);

const STUDIO_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(STUDIO_DIR, '..', '..');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DESKTOP_TOKEN_RE = /^[A-Za-z0-9._-]{8,256}$/;

const activeDesktopPids = new Set();
let desktopExitHookRegistered = false;

function ensureDesktopExitHook() {
  if (desktopExitHookRegistered) return;
  desktopExitHookRegistered = true;
  process.once('exit', () => {
    for (const pid of activeDesktopPids) {
      killPidTreeSync(pid);
    }
    activeDesktopPids.clear();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeDirWithRetries(dirPath) {
  if (!dirPath) return;
  const maxAttempts = 8;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
      return;
    } catch (err) {
      const retryable = err && ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) throw err;
      await sleep(150 * (attempt + 1));
    }
  }
}

async function waitForProfileSubprocessesGoneWindows(profileDir, timeoutMs = 15_000) {
  if (process.platform !== 'win32' || !profileDir) return;
  const psScript = [
    '$dir = $env:_FM_PROFILE_DIR',
    '$deadline = [DateTime]::UtcNow.AddMilliseconds([int]$env:_FM_TIMEOUT_MS)',
    'function Get-ProfileProcs {',
    '  @(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\'" -Property ProcessId,CommandLine -ErrorAction SilentlyContinue |',
    '    Where-Object { $_.ProcessId -gt 0 -and $_.CommandLine -and $_.CommandLine.IndexOf($dir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })',
    '}',
    'while ([DateTime]::UtcNow -lt $deadline) {',
    '  $procs = @(Get-ProfileProcs)',
    '  if ($procs.Count -eq 0) { break }',
    '  foreach ($p in $procs) {',
    '    & taskkill.exe /PID ([int]$p.ProcessId) /T /F 2>$null | Out-Null',
    '    Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue',
    '  }',
    '  Start-Sleep -Milliseconds 150',
    '}',
  ].join('\n');

  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: {
          ...process.env,
          _FM_PROFILE_DIR: profileDir,
          _FM_TIMEOUT_MS: String(timeoutMs),
        },
        timeout: timeoutMs + 10_000,
        windowsHide: true,
      },
    );
  } catch {
    // Ignore PowerShell probe failure; removeDirWithRetries will surface persistent locks
  }
}

async function assertExecutableFile(filePath, label) {
  await fs.access(filePath);
  const st = await fs.stat(filePath);
  if (!st.isFile()) {
    throw new Error(`${label} "${filePath}" exists but is not a file`);
  }
  return filePath;
}

/**
 * Discover system Edge or Chrome binary for `--app=` desktop hosting without bundling a browser.
 */
export async function discoverDesktopBrowserBinary(explicitPath = null) {
  if (explicitPath) {
    return assertExecutableFile(String(explicitPath).trim(), 'browserBin');
  }

  const envDesktop = process.env.FREMION_DESKTOP_BROWSER?.trim();
  if (envDesktop) {
    return assertExecutableFile(envDesktop, 'FREMION_DESKTOP_BROWSER');
  }

  return discoverChromeBinary(null);
}

/**
 * Cross-platform zero-dependency native OS Open File dialog helper for `--desktop` Studio mode.
 */
export async function pickSceneFileNative({ initialDir = null, exePath = null } = {}) {
  const startDir = initialDir ? path.resolve(initialDir) : REPO_ROOT;

  if (process.platform === 'win32') {
    const candidateExe = path.resolve(exePath || path.join(REPO_ROOT, 'dist', 'fremion-studio.exe'));
    let hasExe = false;
    try {
      const st = await fs.stat(candidateExe);
      hasExe = st.isFile();
    } catch {
      hasExe = false;
    }

    if (hasExe) {
      const args = ['--pick-scene', '--root', startDir];
      const { stdout } = await execFileAsync(candidateExe, args, {
        windowsHide: false,
        timeout: 300_000,
      });
      const parsed = JSON.parse(String(stdout || '').trim());
      return parsed;
    }

    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.ShowInTaskbar = $false',
      '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
      '$owner.Size = New-Object System.Drawing.Size(1, 1)',
      '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
      '$owner.TopMost = $true',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
      '$dlg.Title = "Open Fremion Scene"',
      '$dlg.Filter = "Fremion Scenes (*.js;*.mjs)|*.js;*.mjs|All Files (*.*)|*.*"',
      '$dlg.CheckFileExists = $true',
      '$dlg.Multiselect = $false',
      'if ($env:_FM_INIT_DIR -and (Test-Path -LiteralPath $env:_FM_INIT_DIR)) { $dlg.InitialDirectory = $env:_FM_INIT_DIR }',
      'try {',
      '  $res = $dlg.ShowDialog($owner)',
      '  if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.FileName) {',
      '    @{ ok = $true; cancelled = $false; scenePath = $dlg.FileName } | ConvertTo-Json -Compress',
      '  } else {',
      '    @{ ok = $true; cancelled = $true } | ConvertTo-Json -Compress',
      '  }',
      '} finally {',
      '  $dlg.Dispose()',
      '  $owner.Dispose()',
      '}',
    ].join('\n');

    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      {
        env: { ...process.env, _FM_INIT_DIR: startDir },
        windowsHide: true,
        timeout: 300_000,
      },
    );
    return JSON.parse(String(stdout || '').trim());
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose file with prompt "Open Fremion Scene" of type {"js", "mjs", "public.javascript-source"})'],
        { timeout: 300_000 },
      );
      const picked = String(stdout || '').trim();
      if (!picked) return { ok: true, cancelled: true };
      return { ok: true, cancelled: false, scenePath: picked };
    } catch (err) {
      if (/User canceled|-128/i.test(String(err?.stderr || err?.message || ''))) {
        return { ok: true, cancelled: true };
      }
      throw err;
    }
  }

  // Linux fallback via zenity / kdialog
  try {
    const { stdout } = await execFileAsync(
      'zenity',
      ['--file-selection', '--title=Open Fremion Scene', '--file-filter=Fremion Scenes | *.js *.mjs'],
      { timeout: 300_000 },
    );
    const picked = String(stdout || '').trim();
    return picked ? { ok: true, cancelled: false, scenePath: picked } : { ok: true, cancelled: true };
  } catch (err) {
    if (err?.code === 1) {
      return { ok: true, cancelled: true };
    }
    if (err?.code === 'ENOENT') {
      try {
        const { stdout } = await execFileAsync(
          'kdialog',
          ['--getopenfilename', startDir, '*.js *.mjs | Fremion Scenes'],
          { timeout: 300_000 },
        );
        const picked = String(stdout || '').trim();
        return picked ? { ok: true, cancelled: false, scenePath: picked } : { ok: true, cancelled: true };
      } catch (kErr) {
        if (kErr?.code === 1) return { ok: true, cancelled: true };
        throw kErr;
      }
    }
    throw err;
  }
}

async function waitForHealthEndpoint(url, timeoutMs = 15_000, shouldAbort = null) {
  const healthUrl = `${url.replace(/\/$/, '')}/api/health`;
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    const abortReason = typeof shouldAbort === 'function' ? shouldAbort() : null;
    if (abortReason) {
      throw new Error(abortReason);
    }
    try {
      const res = await fetch(healthUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.ok === true) {
          return payload;
        }
      }
    } catch (err) {
      lastError = err;
    }
    await sleep(60);
  }
  throw new Error(
    `Timed out waiting ${timeoutMs}ms for Studio /api/health at ${healthUrl}${lastError ? `: ${lastError.message}` : ''}`,
  );
}

/**
 * Launch Fremion Studio in isolated `--desktop` `--app=` mode with deterministic zero-orphan cleanup.
 */
export async function launchDesktopStudio(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const host = String(options.host ?? '127.0.0.1').trim();
  const port = options.port ?? 0;
  const headless = Boolean(options.headless);
  const windowWidth = options.windowWidth ?? 1440;
  const windowHeight = options.windowHeight ?? 900;
  const launchTimeoutMs = options.launchTimeoutMs ?? 15_000;

  if (!LOOPBACK_HOSTS.has(String(host).toLowerCase())) {
    throw new RangeError(`Desktop Studio host must be loopback, got "${host}"`);
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Desktop Studio port must be integer 0..65535, got ${port}`);
  }
  if (!Number.isInteger(windowWidth) || windowWidth <= 0 || !Number.isInteger(windowHeight) || windowHeight <= 0) {
    throw new RangeError(`Desktop Studio window dimensions must be positive integers, got ${windowWidth}x${windowHeight}`);
  }

  let desktopToken;
  if (options.desktopToken !== undefined && options.desktopToken !== null) {
    if (typeof options.desktopToken !== 'string' || !options.desktopToken.trim()) {
      throw new TypeError('desktopToken must be a non-empty string');
    }
    if (!DESKTOP_TOKEN_RE.test(options.desktopToken)) {
      throw new RangeError('Invalid desktopToken: expected 8..256 characters matching [A-Za-z0-9._-]');
    }
    desktopToken = options.desktopToken;
  } else {
    desktopToken = randomBytes(32).toString('hex');
  }

  const browserPath = await discoverDesktopBrowserBinary(options.browserBin ?? options.chromePath ?? null);
  ensureDesktopExitHook();

  let closePromise = null;
  let browserChild = null;
  let browserExited = true;
  let browserExitPromise = Promise.resolve();
  let userDataDir = null;
  let resolveClosed;
  const closedPromise = new Promise((resolve) => {
    resolveClosed = resolve;
  });

  let studio = null;

  const close = ({ fromServer = false } = {}) => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      try {
        try {
          if (browserChild?.pid && !browserExited) {
            await killPidTreeAsync(browserChild.pid);
            await Promise.race([browserExitPromise, sleep(2000)]);
          }
        } catch {
          // ignore browser termination error during cleanup
        }
        if (browserChild?.pid) {
          activeDesktopPids.delete(browserChild.pid);
        }
        try {
          browserChild?.stderr?.destroy();
        } catch {
          // ignore
        }

        if (userDataDir) {
          try {
            try {
              await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 });
            } catch (rmErr) {
              const retryable = rmErr && ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(rmErr.code);
              if (!retryable) throw rmErr;
              await waitForProfileSubprocessesGoneWindows(userDataDir, 15_000);
              await removeDirWithRetries(userDataDir);
            }
          } catch {
            // best-effort temp cleanup; never prevent studio.close()
          }
        }
      } finally {
        try {
          if (studio && !fromServer) {
            await studio.close().catch(() => {});
          }
        } finally {
          if (browserChild?.pid) {
            activeDesktopPids.delete(browserChild.pid);
          }
          resolveClosed();
        }
      }
    })();
    return closePromise;
  };

  try {
    studio = await startStudioServer(options.scenePath ?? null, {
      port,
      host,
      desktopMode: true,
      desktopToken,
      openScenePicker: options.openScenePicker,
      props: options.props,
      watch: options.watch,
      onShutdown: () => {
        close({ fromServer: true }).catch(() => {});
      },
    });

    await waitForHealthEndpoint(studio.url, launchTimeoutMs);

    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fremion-desktop-'));
    const appUrl = `${studio.url}/?desktop=1`;
    const launchArgs = [
      ...(headless
        ? ['--headless=new', '--disable-gpu', '--mute-audio', '--remote-debugging-port=0']
        : []),
      ...getLinuxCiSandboxFlags(),
      `--app=${appUrl}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${windowWidth},${windowHeight}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-mode',
    ];

    browserChild = spawn(browserPath, launchArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TEMP: userDataDir, TMP: userDataDir, TMPDIR: userDataDir },
      windowsHide: headless,
      detached: process.platform !== 'win32',
    });

    let spawnError = null;
    let browserExitInfo = null;
    const browserStderrChunks = [];
    browserChild.stderr?.on('data', (chunk) => {
      if (browserStderrChunks.length < 16) {
        browserStderrChunks.push(chunk.toString('utf8'));
      }
    });
    browserExited = !browserChild.pid;
    browserExitPromise = new Promise((resolve) => {
      browserChild.once('error', (err) => {
        spawnError = err;
        browserExited = true;
        if (browserChild.pid) {
          activeDesktopPids.delete(browserChild.pid);
        }
        resolve();
        close().catch(() => {});
      });
      browserChild.once('exit', (code, signal) => {
        browserExited = true;
        browserExitInfo = { code, signal };
        if (browserChild.pid) {
          activeDesktopPids.delete(browserChild.pid);
        }
        resolve();
        close().catch(() => {});
      });
    });

    if (!browserChild.pid) {
      throw new Error(`Failed to spawn desktop browser "${browserPath}"`);
    }

    activeDesktopPids.add(browserChild.pid);

    // Give browser a brief startup window to detect immediate launch crashes
    await Promise.race([browserExitPromise, sleep(1000)]);
    if (spawnError) {
      throw spawnError;
    }
    if (browserExited) {
      const stderrText = browserStderrChunks.join('').trim();
      throw new Error(
        `Desktop browser exited immediately during launch (code=${browserExitInfo?.code ?? 'null'}, signal=${browserExitInfo?.signal ?? 'null'})`
        + (stderrText ? `: ${stderrText}` : ''),
      );
    }

    const health = await waitForHealthEndpoint(studio.url, 3000, () => {
      if (spawnError) return spawnError.message;
      if (browserExited) {
        return `Desktop browser exited prematurely (code=${browserExitInfo?.code ?? 'null'})`;
      }
      return null;
    });

    return {
      url: studio.url,
      appUrl,
      port: studio.port,
      host,
      desktopToken,
      browserPath,
      browserPid: browserChild.pid,
      userDataDir,
      health,
      studio,
      closedPromise,
      close: () => close({ fromServer: false }),
    };
  } catch (err) {
    await close({ fromServer: false }).catch(() => {});
    throw err;
  }
}

export default {
  discoverDesktopBrowserBinary,
  pickSceneFileNative,
  launchDesktopStudio,
};
