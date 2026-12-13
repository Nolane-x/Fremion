import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const CHROME_SLOT_PORTS = Object.freeze([47911, 47912, 47913]);
export const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 45_000;
export const MIN_CDP_COMMAND_TIMEOUT_MS = 5_000;
export const MAX_CDP_COMMAND_TIMEOUT_MS = 2_147_483_647;

export function validateCdpTimeoutMs(value, name = 'commandTimeoutMs') {
  if (value === undefined) return DEFAULT_CDP_COMMAND_TIMEOUT_MS;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_CDP_COMMAND_TIMEOUT_MS ||
    value > MAX_CDP_COMMAND_TIMEOUT_MS
  ) {
    throw new RangeError(
      `Invalid ${name}=${value}: expected finite integer in [${MIN_CDP_COMMAND_TIMEOUT_MS}, ${MAX_CDP_COMMAND_TIMEOUT_MS}]`,
    );
  }
  return value;
}

const activeBrowserPids = new Set();
let exitHookRegistered = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureProcessExitHook() {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => {
    for (const pid of activeBrowserPids) {
      killPidTreeSync(pid);
    }
    activeBrowserPids.clear();
  });
}

async function assertExecutableFile(filePath, label) {
  await fs.access(filePath);
  const st = await fs.stat(filePath);
  if (!st.isFile()) {
    throw new Error(`${label} "${filePath}" exists but is not a file`);
  }
  return filePath;
}

function getWin32EnvValue(env, key) {
  if (!env || typeof env !== 'object') return '';
  if (Object.prototype.hasOwnProperty.call(env, key) && env[key] !== undefined) {
    return env[key];
  }
  const target = key.toLowerCase();
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === target && env[k] !== undefined) {
      return env[k];
    }
  }
  return '';
}

export function getLinuxCiSandboxFlags(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const platform = safeOpts.platform !== undefined ? safeOpts.platform : process.platform;
  const env = Object.prototype.hasOwnProperty.call(safeOpts, 'env') ? safeOpts.env : process.env;
  const safeEnv = env && typeof env === 'object' ? env : {};
  if (platform === 'linux' && (safeEnv.CI === 'true' || safeEnv.FREMION_CHROME_NO_SANDBOX === '1')) {
    return ['--no-sandbox', '--disable-dev-shm-usage'];
  }
  return [];
}

export function getChromeDiscoveryCandidates(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const platform = safeOpts.platform !== undefined ? safeOpts.platform : process.platform;
  const env = Object.prototype.hasOwnProperty.call(safeOpts, 'env') ? safeOpts.env : process.env;
  const safeEnv = env && typeof env === 'object' ? env : {};
  if (platform === 'win32') {
    const localAppData = String(getWin32EnvValue(safeEnv, 'LOCALAPPDATA') || '').trim().replace(/[\\/]+$/, '');
    return {
      pathNames: ['chrome.exe', 'chrome', 'msedge.exe', 'msedge'],
      standardCandidates: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        localAppData ? `${localAppData}\\Google\\Chrome\\Application\\chrome.exe` : '',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        localAppData ? `${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe` : '',
      ].filter(Boolean),
    };
  }

  const linuxStandard = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
  ];
  const macStandard = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];

  return {
    pathNames: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'],
    standardCandidates: platform === 'darwin'
      ? [...macStandard, ...linuxStandard]
      : [...linuxStandard, ...macStandard],
  };
}

export async function discoverChromeBinary(explicitPath = null) {
  if (explicitPath) {
    return assertExecutableFile(String(explicitPath).trim(), 'options.chromePath');
  }

  for (const envKey of ['FREMION_CHROME_PATH', 'CHROME_PATH']) {
    const val = process.env[envKey]?.trim();
    if (val) {
      return assertExecutableFile(val, envKey);
    }
  }

  const { pathNames: names, standardCandidates } = getChromeDiscoveryCandidates({
    platform: process.platform,
    env: process.env,
  });

  const rawPath = process.env.PATH || process.env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const rawDir of rawPath.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        await assertExecutableFile(candidate, 'PATH');
        return candidate;
      } catch {
        // continue searching PATH
      }
    }
  }

  for (const candidate of standardCandidates) {
    try {
      await assertExecutableFile(candidate, 'standard install path');
      return candidate;
    } catch {
      // continue searching standard locations
    }
  }

  throw new Error(
    'No Chrome or Edge browser binary found via options.chromePath, FREMION_CHROME_PATH, CHROME_PATH, PATH, or standard install paths',
  );
}

export function killPidTreeSync(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
      return;
    } catch {
      // fallback below
    }
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // ignore
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

export async function killPidTreeAsync(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    let ok = false;
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 10_000,
      });
      ok = true;
    } catch {
      // fallback below
    }
    if (!ok) {
      try {
        await execFileAsync('taskkill', ['/PID', String(pid), '/F'], {
          windowsHide: true,
          timeout: 10_000,
        });
      } catch {
        // ignore
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

function tryBindChromeSlotPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((socket) => {
      socket.destroy();
    });
    srv.unref();
    const onError = (err) => {
      srv.removeListener('listening', onListening);
      try { srv.close(); } catch {}
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
        resolve(null);
      } else {
        reject(err);
      }
    };
    const onListening = () => {
      srv.removeListener('error', onError);
      srv.on('error', () => {});
      resolve(srv);
    };
    srv.once('error', onError);
    srv.once('listening', onListening);
    srv.listen({ port, host: '127.0.0.1', exclusive: true });
  });
}

export async function acquireChromeSlot(ports = CHROME_SLOT_PORTS, slotWaitTimeoutMs = 300_000) {
  const portList = Array.isArray(ports) && ports.length > 0 ? ports : CHROME_SLOT_PORTS;
  const timeoutMs = Number.isFinite(slotWaitTimeoutMs) && slotWaitTimeoutMs >= 0 ? slotWaitTimeoutMs : 300_000;
  const deadline = Date.now() + timeoutMs;
  const pid = Number.isInteger(process.pid) ? process.pid : 1;
  const startOffset = Math.abs(pid) % portList.length;
  let attempt = 0;

  while (true) {
    for (let i = 0; i < portList.length; i++) {
      const port = portList[(startOffset + i) % portList.length];
      let srv = null;
      try {
        srv = await tryBindChromeSlotPort(port);
      } catch {
        srv = null;
      }
      if (srv) {
        let released = false;
        return () => {
          if (released) return Promise.resolve();
          released = true;
          return new Promise((resolve) => {
            try {
              srv.close(() => resolve());
            } catch {
              resolve();
            }
          });
        };
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for an available Chrome CDP slot on ports [${portList.join(', ')}]`,
      );
    }

    const jitter = (Math.abs(pid) * 31 + attempt * 73) % 100;
    const sleepMs = Math.min(150 + jitter, Math.max(1, deadline - Date.now()));
    await sleep(sleepMs);
    attempt++;
  }
}

async function ensureUserDataDirClosedWindows(markerDir, options = {}) {
  if (process.platform !== 'win32' || !markerDir) {
    return { ok: true, remainingPids: [], error: null };
  }
  const safeOpts = options && typeof options === 'object' ? options : {};
  const liveKillTimeoutMs = Number.isFinite(safeOpts.liveKillTimeoutMs) && safeOpts.liveKillTimeoutMs >= 0
    ? Math.floor(safeOpts.liveKillTimeoutMs)
    : 30_000;
  const rundownTimeoutMs = Number.isFinite(safeOpts.rundownTimeoutMs) && safeOpts.rundownTimeoutMs >= 0
    ? Math.floor(safeOpts.rundownTimeoutMs)
    : 120_000;

  const psScript = [
    '$dir = $env:_FM_DIR',
    '$liveKillMs = [int]$env:_FM_LIVE_KILL_MS',
    '$rundownMs = [int]$env:_FM_RUNDOWN_MS',
    'function Get-MatchingWin32Rows {',
    '  @(Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\'" -Property ProcessId,CommandLine -ErrorAction Stop |',
    '    Where-Object { $_.ProcessId -gt 0 -and $_.CommandLine -and $_.CommandLine.IndexOf($dir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } |',
    '    ForEach-Object {',
    '      $cmd = [string]$_.CommandLine',
    '      $prio = 2',
    '      if ($cmd.IndexOf("--type=", [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {',
    '        $prio = 0',
    '      } elseif ($cmd.IndexOf("--type=crashpad-handler", [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {',
    '        $prio = 1',
    '      }',
    '      [pscustomobject]@{ Pid = [int]$_.ProcessId; Prio = $prio }',
    '    } |',
    '    Sort-Object Prio, Pid)',
    '}',
    'function Test-PidLive([int]$p) {',
    '  $gp = $null',
    '  try {',
    '    $gp = [System.Diagnostics.Process]::GetProcessById($p)',
    '    return (-not $gp.HasExited)',
    '  } catch [System.ArgumentException], [System.InvalidOperationException] {',
    '    return $false',
    '  } finally {',
    '    if ($null -ne $gp) { $gp.Dispose() }',
    '  }',
    '}',
    '$sw = [System.Diagnostics.Stopwatch]::StartNew()',
    '$backoff = @(500, 700, 980, 1372, 1500)',
    '$backoffIdx = 0',
    '$iter = 0',
    '$rows = @(Get-MatchingWin32Rows)',
    'while ($rows.Count -gt 0) {',
    '  $livePids = @($rows | Where-Object { Test-PidLive $_.Pid } | ForEach-Object { [int]$_.Pid } | Select-Object -Unique)',
    '  $hasLive = ($livePids.Count -gt 0)',
    '  $budgetMs = if ($hasLive) { $liveKillMs } else { $rundownMs }',
    '  if ($sw.ElapsedMilliseconds -ge $budgetMs) {',
    '    break',
    '  }',
    '  if ($hasLive) {',
    '    foreach ($lp in $livePids) {',
    '      Stop-Process -Id $lp -Force -ErrorAction SilentlyContinue',
    '    }',
    '    $liveSw = [System.Diagnostics.Stopwatch]::StartNew()',
    '    $didTaskkill = $false',
    '    while ($liveSw.ElapsedMilliseconds -lt 3000) {',
    '      $stillLive = @($livePids | Where-Object { Test-PidLive $_ })',
    '      if ($stillLive.Count -eq 0) { break }',
    '      if (-not $didTaskkill -and $liveSw.ElapsedMilliseconds -ge 1000) {',
    '        $didTaskkill = $true',
    '        foreach ($sp in $stillLive) {',
    '          & taskkill.exe /PID $sp /T /F 2>$null | Out-Null',
    '          Stop-Process -Id $sp -Force -ErrorAction SilentlyContinue',
    '        }',
    '      }',
    '      Start-Sleep -Milliseconds 120',
    '    }',
    '    $backoffIdx = 0',
    '    $jitter = [int](([int64]$PID * 37 + [int64]$iter * 97) % 200)',
    '    $remLive = $liveKillMs - $sw.ElapsedMilliseconds',
    '    if ($remLive -gt 0) {',
    '      $sleepMs = [Math]::Min(400 + $jitter, [int]$remLive)',
    '      if ($sleepMs -gt 0) { Start-Sleep -Milliseconds $sleepMs }',
    '    }',
    '  } else {',
    '    $baseSleep = $backoff[[Math]::Min($backoffIdx, $backoff.Length - 1)]',
    '    $backoffIdx++',
    '    $jitter = [int](([int64]$PID * 37 + [int64]$iter * 97) % 200)',
    '    $remRundown = $rundownMs - $sw.ElapsedMilliseconds',
    '    if ($remRundown -le 0) { break }',
    '    $sleepMs = [Math]::Min($baseSleep + $jitter, [int]$remRundown)',
    '    if ($sleepMs -gt 0) { Start-Sleep -Milliseconds $sleepMs }',
    '  }',
    '  $rows = @(Get-MatchingWin32Rows)',
    '  $iter++',
    '}',
    '@($rows | ForEach-Object { [int]$_.Pid } | Sort-Object -Unique) -join ","',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: {
          ...process.env,
          _FM_DIR: markerDir,
          _FM_LIVE_KILL_MS: String(liveKillTimeoutMs),
          _FM_RUNDOWN_MS: String(rundownTimeoutMs),
        },
        timeout: Math.max(liveKillTimeoutMs, rundownTimeoutMs) + 30_000,
        windowsHide: true,
      },
    );
    const remainingPids = String(stdout || '')
      .trim()
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s) && Number(s) > 0);
    return {
      ok: remainingPids.length === 0,
      remainingPids,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      remainingPids: [],
      error: err,
    };
  }
}

async function removeDirWithRetries(dirPath) {
  if (!dirPath) return;
  const maxAttempts = 6;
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

function openCdpWebSocket(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let settled = false;
    let onOpen;
    let onError;
    const cleanup = () => {
      if (onOpen) ws.removeEventListener('open', onOpen);
      if (onError) ws.removeEventListener('error', onError);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { ws.close(); } catch {}
      reject(new Error(`CDP WebSocket connection to ${url} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    onOpen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(ws);
    };

    onError = (evt) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error(`CDP WebSocket error for ${url}: ${evt?.message || 'error'}`));
    };

    ws.addEventListener('open', onOpen, { once: true });
    ws.addEventListener('error', onError, { once: true });
  });
}

function attachCdpClient(ws, commandTimeoutMs = 45_000) {
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  const rejectAll = (err) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      pending.delete(id);
    }
  };

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(typeof evt.data === 'string' ? evt.data : evt.data.toString());
    } catch {
      return;
    }
    if (msg.id != null) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(`CDP ${entry.method} failed (${msg.error.code}): ${msg.error.message}`));
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }
    if (msg.method) {
      const set = listeners.get(msg.method);
      if (set) {
        for (const fn of set) {
          fn(msg.params ?? {});
        }
      }
    }
  });

  ws.addEventListener('close', () => {
    rejectAll(new Error('CDP WebSocket closed'));
    listeners.clear();
  });
  ws.addEventListener('error', (evt) => {
    rejectAll(new Error(`CDP WebSocket errored: ${evt?.message || 'socket error'}`));
  });

  const send = (method, params = {}) => {
    if (ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open for ${method}`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${commandTimeoutMs}ms`));
      }, commandTimeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  };

  const on = (method, fn) => {
    let set = listeners.get(method);
    if (!set) {
      set = new Set();
      listeners.set(method, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  };

  return { send, on };
}

async function discoverCdpEndpoint(userDataDir, launchTimeoutMs, getStderr, hasExited, getExitInfo, getSpawnError = () => null) {
  const stderrRegex = /DevTools listening on (ws:\/\/[^\s\r\n]+)/;
  const activePortPath = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + launchTimeoutMs;

  while (Date.now() < deadline) {
    const stderrText = getStderr();
    const match = stderrText.match(stderrRegex);
    if (match) {
      const browserWsUrl = match[1];
      return { port: Number(new URL(browserWsUrl).port), browserWsUrl };
    }
    try {
      const raw = await fs.readFile(activePortPath, 'utf8');
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length >= 2) {
        const port = Number(lines[0]);
        const wsPath = lines[1];
        if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/')) {
          return { port, browserWsUrl: `ws://127.0.0.1:${port}${wsPath}` };
        }
      }
    } catch {
      // DevToolsActivePort not ready yet
    }

    if (hasExited()) {
      const info = getExitInfo();
      const spawnErr = getSpawnError();
      const msg = spawnErr
        ? `Headless Chrome failed to spawn (${spawnErr.code || 'ERR'}: ${spawnErr.message})`
        : `Headless Chrome exited prematurely during launch (code=${info.code}, signal=${info.signal}):\n${stderrText}`;
      throw new Error(msg, spawnErr ? { cause: spawnErr } : undefined);
    }
    await sleep(50);
  }

  throw new Error(`Timed out waiting ${launchTimeoutMs}ms for Chrome DevTools endpoint:\n${getStderr()}`);
}

function formatRemoteArgs(args = []) {
  return args
    .map((arg) => {
      if (arg.value !== undefined) return String(arg.value);
      if (arg.description !== undefined) return String(arg.description);
      return `[${arg.type || 'object'}]`;
    })
    .join(' ');
}

function validateViewportDimension(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${value}`);
  }
  return Math.round(value);
}

function validateDeviceScaleFactor(value) {
  if (value === undefined || value === null) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`deviceScaleFactor must be a positive finite number, got ${value}`);
  }
  return value;
}

function validateCaptureFormatAndQuality(opts = {}, caller = 'captureScreenshot') {
  const format = opts.format ?? 'png';
  if (format !== 'png' && format !== 'jpeg') {
    throw new RangeError(`${caller} format must be 'png' or 'jpeg', got ${String(format)}`);
  }
  let quality;
  if (format === 'jpeg') {
    quality = opts.quality ?? 94;
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
      throw new RangeError(`${caller} JPEG quality must be an integer in [1, 100], got ${String(quality)}`);
    }
  } else if (opts.quality !== undefined) {
    throw new RangeError(`${caller} quality is only valid when format is "jpeg"`);
  }
  return { format, quality };
}

/**
 * Deterministic `HeadlessExperimental.beginFrame` capability probe & compositor controller
 * with automatic fallback to `Page.captureScreenshot` when unsupported or unavailable.
 */
export function createBeginFrameController(sendFn, fallbackCaptureFn, opts = {}) {
  if (typeof sendFn !== 'function') {
    throw new TypeError('createBeginFrameController requires a sendFn(method, params) function');
  }
  if (typeof fallbackCaptureFn !== 'function') {
    throw new TypeError('createBeginFrameController requires a fallbackCaptureFn(shotOpts) function');
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const defaultInterval = Number.isFinite(options.interval) && options.interval > 0
    ? options.interval
    : 1000 / 60;

  let probed = false;
  let supported = false;
  let reason = null;
  let lastFrameTimeTicks = null;
  let tickBaselineOffset = null;

  const probe = async (probeOpts = {}) => {
    const pOpts = probeOpts && typeof probeOpts === 'object' ? probeOpts : {};
    if (probed && !pOpts.force) {
      return { supported, reason };
    }
    const probeInterval = pOpts.interval ?? defaultInterval;
    if (typeof probeInterval !== 'number' || !Number.isFinite(probeInterval) || probeInterval <= 0) {
      throw new RangeError(`probe interval must be a positive finite number, got ${probeInterval}`);
    }
    const requestedTicks = pOpts.frameTimeTicks;
    if (
      requestedTicks !== undefined &&
      (typeof requestedTicks !== 'number' || !Number.isFinite(requestedTicks) || requestedTicks < 0)
    ) {
      throw new RangeError(`probe frameTimeTicks must be a finite number >= 0, got ${requestedTicks}`);
    }
    let probeTicks = requestedTicks ?? (lastFrameTimeTicks === null ? 0 : lastFrameTimeTicks + probeInterval);
    if (lastFrameTimeTicks !== null && probeTicks <= lastFrameTimeTicks) {
      probeTicks = lastFrameTimeTicks + probeInterval;
    }

    try {
      await sendFn('HeadlessExperimental.enable', {}).catch((enableErr) => {
        if (/timed out after/i.test(String(enableErr?.message ?? ''))) {
          throw enableErr;
        }
      });
      await sendFn('HeadlessExperimental.beginFrame', {
        frameTimeTicks: probeTicks,
        interval: probeInterval,
        noDisplayUpdates: true,
      });
      lastFrameTimeTicks = probeTicks;
      tickBaselineOffset = null;
      probed = true;
      supported = true;
      reason = null;
      return { supported: true, reason: null };
    } catch (err) {
      if (/timed out after/i.test(String(err?.message ?? ''))) {
        throw err;
      }
      probed = true;
      supported = false;
      reason = err?.message || String(err);
      return { supported: false, reason };
    }
  };

  const beginFrame = async (frameOpts = {}) => {
    const fOpts = frameOpts && typeof frameOpts === 'object' ? frameOpts : {};
    const { format, quality } = validateCaptureFormatAndQuality(fOpts, 'beginFrame');
    const noDisplayUpdates = Boolean(fOpts.noDisplayUpdates);
    const wantScreenshot = fOpts.captureScreenshot !== undefined
      ? Boolean(fOpts.captureScreenshot)
      : !noDisplayUpdates;
    const fallback = fOpts.fallback !== false;
    const optimizeForSpeed = fOpts.optimizeForSpeed !== false;

    const frameTimeTicks = fOpts.frameTimeTicks;
    if (
      frameTimeTicks !== undefined &&
      (typeof frameTimeTicks !== 'number' || !Number.isFinite(frameTimeTicks) || frameTimeTicks < 0)
    ) {
      throw new RangeError(`beginFrame frameTimeTicks must be a finite number >= 0, got ${frameTimeTicks}`);
    }

    const interval = fOpts.interval ?? defaultInterval;
    if (typeof interval !== 'number' || !Number.isFinite(interval) || interval <= 0) {
      throw new RangeError(`beginFrame interval must be a positive finite number, got ${interval}`);
    }

    if (!probed) {
      await probe({ interval });
    }

    const shotOpts = format === 'jpeg'
      ? { format: 'jpeg', quality, optimizeForSpeed }
      : { format: 'png', optimizeForSpeed };

    if (supported) {
      let effectiveTicks;
      if (frameTimeTicks === undefined) {
        effectiveTicks = lastFrameTimeTicks === null ? 0 : lastFrameTimeTicks + interval;
      } else {
        if (tickBaselineOffset === null) {
          tickBaselineOffset = (lastFrameTimeTicks !== null && frameTimeTicks <= lastFrameTimeTicks)
            ? (lastFrameTimeTicks - frameTimeTicks) + interval
            : 0;
        }
        let candidate = frameTimeTicks + tickBaselineOffset;
        if (lastFrameTimeTicks !== null && candidate <= lastFrameTimeTicks) {
          tickBaselineOffset = (lastFrameTimeTicks - frameTimeTicks) + interval;
          candidate = frameTimeTicks + tickBaselineOffset;
        }
        effectiveTicks = candidate;
      }

      const params = {
        interval,
        noDisplayUpdates,
        frameTimeTicks: effectiveTicks,
        ...(wantScreenshot && !noDisplayUpdates
          ? {
              screenshot: {
                format,
                ...(format === 'jpeg' ? { quality } : {}),
                optimizeForSpeed,
              },
            }
          : {}),
      };

      lastFrameTimeTicks = effectiveTicks;
      try {
        const res = await sendFn('HeadlessExperimental.beginFrame', params);
        const hasDamage = Boolean(res?.hasDamage);
        if (!wantScreenshot || noDisplayUpdates) {
          return {
            hasDamage,
            buffer: null,
            usedBeginFrame: true,
            fallbackReason: null,
          };
        }
        if (typeof res?.screenshotData === 'string' && res.screenshotData.length > 0) {
          return {
            hasDamage,
            buffer: Buffer.from(res.screenshotData, 'base64'),
            usedBeginFrame: true,
            fallbackReason: null,
          };
        }
        if (!fallback) {
          throw new Error('HeadlessExperimental.beginFrame returned no screenshotData');
        }
        const buffer = await fallbackCaptureFn(shotOpts);
        return {
          hasDamage,
          buffer,
          usedBeginFrame: false,
          fallbackReason: 'HeadlessExperimental.beginFrame returned empty screenshotData',
        };
      } catch (err) {
        if (/timed out after/i.test(String(err?.message ?? ''))) {
          throw err;
        }
        supported = false;
        reason = err?.message || String(err);
        if (!fallback) {
          throw err;
        }
      }
    }

    if (!fallback) {
      throw new Error(`HeadlessExperimental.beginFrame unavailable: ${reason || 'unsupported'}`);
    }

    const buffer = wantScreenshot && !noDisplayUpdates
      ? await fallbackCaptureFn(shotOpts)
      : null;

    return {
      hasDamage: true,
      buffer,
      usedBeginFrame: false,
      fallbackReason: reason || 'HeadlessExperimental.beginFrame unsupported',
    };
  };

  const getState = () => ({ probed, supported, reason, lastFrameTimeTicks });

  return { probe, beginFrame, getState };
}

export function createPageNavigator(cdp, defaultTimeoutMs = DEFAULT_CDP_COMMAND_TIMEOUT_MS) {
  if (!cdp || typeof cdp.send !== 'function' || typeof cdp.on !== 'function') {
    throw new TypeError('createPageNavigator requires a CDP client with send() and on()');
  }
  return async (url, navOpts = {}) => {
    if (typeof url !== 'string' || !url.trim()) {
      throw new TypeError('navigate(url) requires a non-empty URL string');
    }
    const opts = navOpts && typeof navOpts === 'object' ? navOpts : {};
    const timeoutMs = opts.timeoutMs !== undefined ? opts.timeoutMs : (defaultTimeoutMs ?? 25_000);
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError(`navigate timeoutMs must be a positive finite number, got ${timeoutMs}`);
    }
    const targetIsBlank = url.trim().toLowerCase().startsWith('about:blank');
    let frameCommitted = false;
    let loadResolve;
    let loadReject;
    const loadPromise = new Promise((resolve, reject) => {
      loadResolve = resolve;
      loadReject = reject;
    });
    loadPromise.catch(() => {});

    const offFrameNav = cdp.on('Page.frameNavigated', (params) => {
      const f = params?.frame;
      if (f && !f.parentId && (targetIsBlank || String(f.url || '') !== 'about:blank')) {
        frameCommitted = true;
      }
    });
    const offLoad = cdp.on('Page.loadEventFired', () => {
      if (frameCommitted) {
        loadResolve();
      }
    });

    const timer = setTimeout(() => {
      loadReject(new Error(`Navigation to "${url}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const navRes = await cdp.send('Page.navigate', { url });
      if (navRes?.errorText) {
        throw new Error(`Navigation to "${url}" failed: ${navRes.errorText}`);
      }
      await loadPromise;
    } finally {
      clearTimeout(timer);
      offFrameNav();
      offLoad();
    }
  };
}

/**
 * Launch an isolated Headless Chrome session over Node 24 native WebSocket CDP.
 * Coordinates concurrency via the shared 3-slot Chrome TCP semaphore [47911, 47912, 47913].
 */
export async function launchCdpBrowser(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  let viewportWidth = validateViewportDimension(options.width ?? 1920, 'width');
  let viewportHeight = validateViewportDimension(options.height ?? 1080, 'height');
  let deviceScaleFactor = validateDeviceScaleFactor(options.deviceScaleFactor);
  const launchTimeoutMs = options.launchTimeoutMs ?? 20_000;
  const commandTimeoutMs = validateCdpTimeoutMs(options.commandTimeoutMs, 'commandTimeoutMs');
  const disableGpu = options.disableGpu ?? true;
  const workspacePrefix = options.workspacePrefix || 'fremion-cdp-';

  const chromePath = await discoverChromeBinary(options.chromePath ?? null);
  ensureProcessExitHook();

  const releaseChromeSlot = await acquireChromeSlot(CHROME_SLOT_PORTS, options.slotWaitTimeoutMs ?? 300_000);
  let workspaceDir = null;
  let userDataDir = null;
  let child = null;
  let stderr = '';
  let exited = true;
  let exitCode = null;
  let exitSignal = null;
  let spawnErr = null;
  let exitPromise = Promise.resolve();
  let pageWs = null;
  let browserWsUrl = null;
  let closePromise = null;
  let primaryError = null;

  const closeInternal = async (preserveError) => {
    let cleanupError = null;
    try {
      try {
        if (pageWs && (pageWs.readyState === WebSocket.OPEN || pageWs.readyState === WebSocket.CONNECTING)) {
          pageWs.close();
        }
      } catch {
        // ignore WebSocket close error
      }

      if (!exited && browserWsUrl) {
        try {
          const browserWs = await openCdpWebSocket(browserWsUrl, 1500);
          const bClient = attachCdpClient(browserWs, 1500);
          await bClient.send('Browser.close').catch(() => {});
          try { browserWs.close(); } catch {}
          let browserExitTimer = null;
          try {
            await Promise.race([
              exitPromise,
              new Promise((r) => { browserExitTimer = setTimeout(r, 1500); }),
            ]);
          } finally {
            if (browserExitTimer !== null) clearTimeout(browserExitTimer);
          }
        } catch {
          // fallback to process tree kill below
        }
      }

      if (child?.pid && (!exited || process.platform !== 'win32')) {
        await killPidTreeAsync(child.pid);
        if (!exited) {
          let exitWaitTimer = null;
          try {
            await Promise.race([
              exitPromise,
              new Promise((r) => { exitWaitTimer = setTimeout(r, 1000); }),
            ]);
          } finally {
            if (exitWaitTimer !== null) clearTimeout(exitWaitTimer);
          }
        }
      }

      if (child?.pid) activeBrowserPids.delete(child.pid);
      try { child?.stderr?.destroy(); } catch {}

      const winProcMarker = workspaceDir || userDataDir;
      let winCloseStatus = { ok: true, remainingPids: [], error: null };
      if (process.platform === 'win32' && child && winProcMarker) {
        winCloseStatus = await ensureUserDataDirClosedWindows(winProcMarker, {
          liveKillTimeoutMs: 30_000,
          rundownTimeoutMs: 120_000,
        });
      }

      if (workspaceDir) {
        let dirErr = null;
        try {
          await removeDirWithRetries(workspaceDir);
        } catch (err) {
          dirErr = err;
        }

        if (dirErr) {
          let stillExists = false;
          try {
            await fs.access(workspaceDir);
            stillExists = true;
          } catch (accessErr) {
            stillExists = accessErr?.code !== 'ENOENT';
          }
          if (stillExists) {
            const procNote = winCloseStatus && !winCloseStatus.ok
              ? ` (remaining Chrome PIDs: [${winCloseStatus.remainingPids.join(', ')}]${winCloseStatus.error ? `, psError: ${winCloseStatus.error.message}` : ''})`
              : '';
            const leakMsg = `CDP client failed to remove workspace "${workspaceDir}"${procNote}: ${dirErr.message || dirErr}`;
            cleanupError = new Error(leakMsg, { cause: dirErr });
          }
        }
      }

      if (!cleanupError && winCloseStatus && !winCloseStatus.ok) {
        const procLeakMsg = `Chrome/Edge child processes for "${userDataDir}" did not exit cleanly (remaining PIDs: [${winCloseStatus.remainingPids.join(', ')}]${winCloseStatus.error ? `, psError: ${winCloseStatus.error.message}` : ''})`;
        cleanupError = new Error(procLeakMsg, winCloseStatus.error ? { cause: winCloseStatus.error } : undefined);
      }

      if (cleanupError) {
        if (preserveError) {
          console.warn(`[cdp-client] ${cleanupError.message}`);
        } else {
          throw cleanupError;
        }
      }
    } finally {
      if (child?.pid) activeBrowserPids.delete(child.pid);
      await releaseChromeSlot();
    }
  };

  const close = () => {
    if (!closePromise) {
      closePromise = closeInternal(Boolean(primaryError));
    }
    return closePromise;
  };

  try {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), workspacePrefix));
    userDataDir = path.join(workspaceDir, 'chrome-profile');
    await fs.mkdir(userDataDir, { recursive: true });

    const launchArgs = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...(disableGpu ? ['--disable-gpu'] : []),
      ...getLinuxCiSandboxFlags(),
      '--disable-background-networking',
      '--disable-extensions',
      '--mute-audio',
      `--window-size=${viewportWidth},${viewportHeight}`,
      '--remote-allow-origins=*',
      'about:blank',
    ];

    child = spawn(chromePath, launchArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TEMP: workspaceDir, TMP: workspaceDir, TMPDIR: workspaceDir },
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    if (child.pid) activeBrowserPids.add(child.pid);
    exited = !child.pid;

    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    exitPromise = new Promise((resolve) => {
      child.once('error', (err) => {
        spawnErr = err;
        exited = true;
        if (child.pid) activeBrowserPids.delete(child.pid);
        resolve();
      });
      child.once('exit', (code, signal) => {
        exited = true;
        exitCode = code;
        exitSignal = signal;
        if (child.pid) activeBrowserPids.delete(child.pid);
        resolve();
      });
    });

    const launchBudgetMs = Math.max(15_000, launchTimeoutMs);
    const devTools = await discoverCdpEndpoint(
      userDataDir,
      launchTimeoutMs,
      () => stderr,
      () => exited,
      () => ({ code: exitCode, signal: exitSignal }),
      () => spawnErr,
    );
    browserWsUrl = devTools.browserWsUrl;

    const listRes = await fetch(`http://127.0.0.1:${devTools.port}/json/list`, {
      signal: AbortSignal.timeout(launchBudgetMs),
    });
    if (!listRes.ok) {
      throw new Error(`Chrome /json/list returned HTTP ${listRes.status}`);
    }
    const targets = await listRes.json();
    const pageTarget = Array.isArray(targets)
      ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      : null;
    if (!pageTarget) {
      throw new Error('No page target with webSocketDebuggerUrl found in Chrome DevTools /json/list');
    }

    pageWs = await openCdpWebSocket(pageTarget.webSocketDebuggerUrl, Math.min(20_000, launchBudgetMs));
    const cdp = attachCdpClient(pageWs, commandTimeoutMs);

    const consoleEvents = [];
    cdp.on('Runtime.consoleAPICalled', (params) => {
      consoleEvents.push({
        kind: 'console',
        type: params.type || 'log',
        text: formatRemoteArgs(params.args),
        timestamp: params.timestamp ?? Date.now(),
      });
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails || {};
      const text = details.exception?.description || details.text || 'Uncaught exception';
      consoleEvents.push({
        kind: 'exception',
        type: 'error',
        text,
        url: details.url || null,
        lineNumber: details.lineNumber ?? null,
        columnNumber: details.columnNumber ?? null,
        timestamp: params.timestamp ?? Date.now(),
      });
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor,
      mobile: false,
    });

    const navigate = createPageNavigator(cdp, commandTimeoutMs);

    const evaluate = async (fnOrExpr, ...args) => {
      const expression = typeof fnOrExpr === 'function'
        ? `(${fnOrExpr.toString()})(...${JSON.stringify(args)})`
        : String(fnOrExpr);
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate error';
        throw new Error(`CDP evaluation failed: ${msg}`);
      }
      return res.result?.value;
    };

    const captureScreenshot = async (shotOpts = {}) => {
      const opts = shotOpts && typeof shotOpts === 'object' ? shotOpts : {};
      const format = opts.format ?? 'png';
      if (format !== 'png' && format !== 'jpeg') {
        throw new RangeError(`captureScreenshot format must be 'png' or 'jpeg', got ${String(format)}`);
      }

      const params = {
        ...opts,
        format,
      };

      if (format === 'jpeg') {
        const quality = opts.quality ?? 94;
        if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
          throw new RangeError(`captureScreenshot JPEG quality must be an integer in [1, 100], got ${String(quality)}`);
        }
        params.quality = quality;
      } else {
        if (opts.quality !== undefined) {
          throw new RangeError('captureScreenshot quality is only valid when format is "jpeg"');
        }
        delete params.quality;
      }

      let res = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          res = await cdp.send('Page.captureScreenshot', params);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          const msg = String(err?.message ?? '');
          const isTransient = msg.includes('-32000') || msg.includes('Unable to capture screenshot');
          if (!isTransient || attempt === 2) {
            throw err;
          }
          await sleep(120 * (attempt + 1));
        }
      }
      if (lastErr) throw lastErr;
      if (!res?.data) {
        throw new Error('Page.captureScreenshot returned empty image data');
      }
      return Buffer.from(res.data, 'base64');
    };

    const setViewport = async (width, height, nextDeviceScaleFactor = deviceScaleFactor) => {
      const w = validateViewportDimension(width, 'width');
      const h = validateViewportDimension(height, 'height');
      const dpr = validateDeviceScaleFactor(nextDeviceScaleFactor);
      viewportWidth = w;
      viewportHeight = h;
      deviceScaleFactor = dpr;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w,
        height: h,
        deviceScaleFactor: dpr,
        mobile: false,
      });
    };

    const beginFrameController = createBeginFrameController(cdp.send, captureScreenshot);
    const probeBeginFrame = (probeOpts = {}) => beginFrameController.probe(probeOpts);
    const beginFrame = (frameOpts = {}) => beginFrameController.beginFrame(frameOpts);
    const getBeginFrameState = () => beginFrameController.getState();

    const getConsoleEvents = () => consoleEvents.map((e) => ({ ...e }));

    return {
      pid: child.pid,
      port: devTools.port,
      workspaceDir,
      userDataDir,
      browserWsUrl,
      commandTimeoutMs,
      get deviceScaleFactor() {
        return deviceScaleFactor;
      },
      send: cdp.send,
      on: cdp.on,
      navigate,
      evaluate,
      captureScreenshot,
      probeBeginFrame,
      beginFrame,
      getBeginFrameState,
      setViewport,
      getConsoleEvents,
      close,
    };
  } catch (err) {
    primaryError = err;
    await close().catch(() => {});
    throw err;
  }
}

export async function withCdpBrowser(fn, opts = {}) {
  if (typeof fn !== 'function') {
    throw new TypeError('withCdpBrowser(fn, opts) requires a callback function');
  }
  const client = await launchCdpBrowser(opts);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}
