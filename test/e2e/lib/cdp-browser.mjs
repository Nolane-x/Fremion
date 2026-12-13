import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { createWorkspace, killProcessTree, killProcessTreeAsync, removeWorkspace } from './cli.mjs';
import { resolveToolchain } from './toolchain.mjs';

const execFileAsync = promisify(execFile);

const CHROME_SLOT_PORTS = [47911, 47912, 47913];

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

async function acquireChromeSlot(ports = CHROME_SLOT_PORTS, slotWaitTimeoutMs = 300_000) {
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

const activeBrowserPids = new Set();
let browserExitHookRegistered = false;

function ensureBrowserExitHook() {
  if (browserExitHookRegistered) return;
  browserExitHookRegistered = true;
  process.on('exit', () => {
    for (const pid of activeBrowserPids) {
      killProcessTree(pid);
    }
    activeBrowserPids.clear();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWin32CleanupPass(
  userDataDir,
  { liveKillTimeoutMs = 30_000, rundownTimeoutMs = 120_000 } = {},
) {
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

  let stdout;
  try {
    const res = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: {
          ...process.env,
          _FM_DIR: userDataDir,
          _FM_LIVE_KILL_MS: String(liveKillTimeoutMs),
          _FM_RUNDOWN_MS: String(rundownTimeoutMs),
        },
        timeout: Math.max(liveKillTimeoutMs, rundownTimeoutMs) + 30_000,
        windowsHide: true,
      },
    );
    stdout = res.stdout;
  } catch (err) {
    throw new Error(
      `Failed verifying Chrome/Edge process exit for userDataDir "${userDataDir}": ${err?.message || err}`,
      { cause: err },
    );
  }

  return String(stdout || '')
    .trim()
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

async function ensureUserDataDirProcessesExited(
  userDataDir,
  { liveKillTimeoutMs = 30_000, rundownTimeoutMs = 120_000 } = {},
) {
  if (process.platform !== 'win32' || !userDataDir) return;
  const remaining = await runWin32CleanupPass(userDataDir, { liveKillTimeoutMs, rundownTimeoutMs });
  if (remaining.length > 0) {
    throw new Error(
      `Chrome/Edge child processes [${remaining.join(', ')}] matching userDataDir "${userDataDir}" remained alive after close()`,
    );
  }
}

function openWebSocket(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
      reject(new Error(`WebSocket connection to ${url} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.addEventListener(
      'open',
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true },
    );

    ws.addEventListener(
      'error',
      (evt) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`WebSocket connection error for ${url}: ${evt?.message || 'unknown error'}`));
      },
      { once: true },
    );
  });
}

function createCdpClient(ws, commandTimeoutMs = 15_000) {
  let nextId = 1;
  const pending = new Map();
  const eventListeners = new Map();

  const rejectAllPending = (err) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      pending.delete(id);
    }
  };

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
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
      const handlers = eventListeners.get(msg.method);
      if (handlers) {
        for (const handler of handlers) {
          handler(msg.params ?? {});
        }
      }
    }
  });

  ws.addEventListener('close', () => {
    rejectAllPending(new Error('CDP WebSocket closed unexpectedly'));
  });

  ws.addEventListener('error', (evt) => {
    rejectAllPending(new Error(`CDP WebSocket error: ${evt?.message || 'socket error'}`));
  });

  const send = (method, params = {}) => {
    if (ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send CDP command "${method}": WebSocket is not open (state=${ws.readyState})`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command "${method}" timed out after ${commandTimeoutMs}ms`));
      }, commandTimeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const on = (method, handler) => {
    let set = eventListeners.get(method);
    if (!set) {
      set = new Set();
      eventListeners.set(method, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  };

  return { send, on, rejectAllPending };
}

async function discoverDevTools(child, userDataDir, launchTimeoutMs, getStderr, hasExited, getExitInfo, getSpawnError = () => null) {
  const stderrRegex = /DevTools listening on (ws:\/\/[^\s\r\n]+)/;
  const activePortPath = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + launchTimeoutMs;

  while (Date.now() < deadline) {
    const stderrText = getStderr();
    const stderrMatch = stderrText.match(stderrRegex);
    if (stderrMatch) {
      const browserWsUrl = stderrMatch[1];
      const port = Number(new URL(browserWsUrl).port);
      return { port, browserWsUrl };
    }

    try {
      const raw = await fs.readFile(activePortPath, 'utf8');
      const lines = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length >= 2) {
        const port = Number(lines[0]);
        const wsPath = lines[1];
        if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/')) {
          return {
            port,
            browserWsUrl: `ws://127.0.0.1:${port}${wsPath}`,
          };
        }
      }
    } catch {
      // DevToolsActivePort not ready yet
    }

    if (hasExited()) {
      const info = getExitInfo();
      const spawnErr = getSpawnError();
      const msg = spawnErr
        ? `Chrome failed to spawn (${spawnErr.code || 'ERR'}: ${spawnErr.message})`
        : `Chrome exited prematurely during launch (code=${info.code}, signal=${info.signal}).\n` +
          `--- stderr ---\n${stderrText}`;
      throw new Error(msg, spawnErr ? { cause: spawnErr } : undefined);
    }

    await sleep(50);
  }

  throw new Error(
    `Timed out waiting ${launchTimeoutMs}ms for Chrome DevTools endpoint.\n--- stderr ---\n${getStderr()}`,
  );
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

export async function launchBrowser(opts = {}) {
  const width = opts.width ?? 1920;
  const height = opts.height ?? 1080;
  const launchTimeoutMs = opts.launchTimeoutMs ?? 20_000;
  const commandTimeoutMs = opts.commandTimeoutMs ?? 30_000;

  let chromePath = opts.chromePath ?? opts.toolchain?.browser?.path;
  if (!chromePath) {
    const tc = await resolveToolchain();
    if (!tc.browser?.ok || !tc.browser.path) {
      throw new Error(tc.browser?.error || 'No Chrome/Edge binary found for CDP browser');
    }
    chromePath = tc.browser.path;
  }

  ensureBrowserExitHook();
  const releaseChromeSlot = await acquireChromeSlot(CHROME_SLOT_PORTS, opts.slotWaitTimeoutMs ?? 300_000);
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

  const close = async () => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      try {
        try {
          if (pageWs && (pageWs.readyState === WebSocket.OPEN || pageWs.readyState === WebSocket.CONNECTING)) {
            pageWs.close();
          }
        } catch {
          // Ignore WS close error
        }

        if (!exited && browserWsUrl) {
          try {
            const browserWs = await openWebSocket(browserWsUrl, 1500);
            const client = createCdpClient(browserWs, 1500);
            await client.send('Browser.close').catch(() => {});
            try {
              browserWs.close();
            } catch {
              // Ignore
            }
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
            // Fall back to process tree kill below
          }
        }

        if (child?.pid && (!exited || process.platform !== 'win32')) {
          await killProcessTreeAsync(child.pid);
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

        if (child?.pid) {
          activeBrowserPids.delete(child.pid);
        }
        try {
          child?.stderr?.destroy();
        } catch {
          // Ignore stderr destroy error
        }

        if (child && userDataDir) {
          await ensureUserDataDirProcessesExited(userDataDir, {
            liveKillTimeoutMs: 30_000,
            rundownTimeoutMs: 120_000,
          });
        }
      } finally {
        if (child?.pid) {
          activeBrowserPids.delete(child.pid);
        }
        try {
          if (userDataDir) {
            await removeWorkspace(userDataDir);
          }
        } finally {
          await releaseChromeSlot();
        }
      }
    })();
    return closePromise;
  };

  try {
    userDataDir = await createWorkspace('fremion-cdp-');

    const launchArgs = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...(opts.disableGpu ? ['--disable-gpu'] : []),
      ...getLinuxCiSandboxFlags(),
      '--disable-background-networking',
      '--disable-extensions',
      '--mute-audio',
      `--window-size=${width},${height}`,
      '--remote-allow-origins=*',
      'about:blank',
    ];

    child = spawn(chromePath, launchArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    exited = !child.pid;

    if (child.pid) {
      activeBrowserPids.add(child.pid);
    }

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

    const devTools = await discoverDevTools(
      child,
      userDataDir,
      launchTimeoutMs,
      () => stderr,
      () => exited,
      () => ({ code: exitCode, signal: exitSignal }),
      () => spawnErr,
    );

    browserWsUrl = devTools.browserWsUrl;
    const listRes = await fetch(`http://127.0.0.1:${devTools.port}/json/list`, {
      signal: AbortSignal.timeout(Math.max(15_000, launchTimeoutMs)),
    });
    if (!listRes.ok) {
      throw new Error(`Failed to query Chrome /json/list: HTTP ${listRes.status}`);
    }
    const targets = await listRes.json();
    const pageTarget = Array.isArray(targets)
      ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      : null;

    if (!pageTarget) {
      throw new Error(`No page target with webSocketDebuggerUrl found in /json/list: ${JSON.stringify(targets)}`);
    }

    pageWs = await openWebSocket(pageTarget.webSocketDebuggerUrl, Math.min(20_000, launchTimeoutMs));
    const cdp = createCdpClient(pageWs, commandTimeoutMs);

    const consoleMessages = [];
    const consoleErrors = [];
    const consoleWarnings = [];
    const pageErrors = [];
    const requestFailures = [];
    const requestUrls = new Map();

    cdp.on('Runtime.consoleAPICalled', (params) => {
      const text = formatRemoteArgs(params.args);
      const entry = {
        type: params.type,
        text,
        timestamp: params.timestamp ?? Date.now(),
      };
      consoleMessages.push(entry);
      if (params.type === 'error' || params.type === 'assert') {
        consoleErrors.push(entry);
      } else if (params.type === 'warning') {
        consoleWarnings.push(entry);
      }
    });

    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails || {};
      const message = details.exception?.description || details.text || 'Uncaught exception';
      pageErrors.push({
        message,
        url: details.url || null,
        lineNumber: details.lineNumber ?? null,
        columnNumber: details.columnNumber ?? null,
      });
    });

    cdp.on('Network.requestWillBeSent', (params) => {
      if (params.requestId && params.request?.url) {
        requestUrls.set(params.requestId, params.request.url);
      }
    });

    cdp.on('Network.loadingFailed', (params) => {
      requestFailures.push({
        url: requestUrls.get(params.requestId) || null,
        errorText: params.errorText || 'loadingFailed',
        type: params.type || null,
        canceled: Boolean(params.canceled),
      });
    });

    cdp.on('Network.responseReceived', (params) => {
      const status = params.response?.status;
      if (typeof status === 'number' && status >= 400) {
        requestFailures.push({
          url: params.response.url || requestUrls.get(params.requestId) || null,
          status,
          statusText: params.response.statusText || '',
          type: params.type || null,
        });
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const evaluate = async (fnOrExpr, ...args) => {
      const expression =
        typeof fnOrExpr === 'function'
          ? `(${fnOrExpr.toString()})(...${JSON.stringify(args)})`
          : String(fnOrExpr);
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const msg =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception';
        throw new Error(`Page evaluation failed: ${msg}`);
      }
      return res.result?.value;
    };

    const navigate = async (url, navOpts = {}) => {
      const timeoutMs = navOpts.timeoutMs ?? 25_000;
      const targetIsBlank = String(url || '').trim().toLowerCase().startsWith('about:blank');
      let frameCommitted = false;
      let loadResolve;
      let loadReject;
      const loadPromise = new Promise((resolve, reject) => {
        loadResolve = resolve;
        loadReject = reject;
      });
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
        if (navRes.errorText) {
          throw new Error(`Navigation to "${url}" failed: ${navRes.errorText}`);
        }
        await loadPromise;
      } finally {
        clearTimeout(timer);
        offFrameNav();
        offLoad();
      }
    };

    const waitForSelector = async (selector, waitOpts = {}) => {
      const timeoutMs = waitOpts.timeoutMs ?? 10_000;
      const visible = Boolean(waitOpts.visible);
      const pollMs = waitOpts.pollMs ?? 50;
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        const matched = await evaluate(
          (sel, needVisible) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            if (!needVisible) return true;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          },
          selector,
          visible,
        );
        if (matched) return true;
        await sleep(pollMs);
      }

      throw new Error(
        `waitForSelector("${selector}", { visible: ${visible} }) timed out after ${timeoutMs}ms`,
      );
    };

    const click = async (selector, clickOpts = {}) => {
      await waitForSelector(selector, { ...clickOpts, visible: true });
      const coords = await evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const rect = el.getBoundingClientRect();
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
        };
      }, selector);

      if (!coords || coords.width <= 0 || coords.height <= 0) {
        throw new Error(`click("${selector}") could not resolve clickable element bounds`);
      }

      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: coords.x,
        y: coords.y,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: coords.x,
        y: coords.y,
        button: 'left',
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: coords.x,
        y: coords.y,
        button: 'left',
        clickCount: 1,
      });
    };

    const screenshot = async (shotOpts = {}) => {
      const { data } = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        ...shotOpts,
      });
      return Buffer.from(data, 'base64');
    };

    const assertClean = ({ allowWarnings = true } = {}) => {
      const problems = [];
      if (consoleErrors.length > 0) {
        problems.push(`consoleErrors(${consoleErrors.length}): ${JSON.stringify(consoleErrors)}`);
      }
      if (pageErrors.length > 0) {
        problems.push(`pageErrors(${pageErrors.length}): ${JSON.stringify(pageErrors)}`);
      }
      if (requestFailures.length > 0) {
        problems.push(`requestFailures(${requestFailures.length}): ${JSON.stringify(requestFailures)}`);
      }
      if (!allowWarnings && consoleWarnings.length > 0) {
        problems.push(`consoleWarnings(${consoleWarnings.length}): ${JSON.stringify(consoleWarnings)}`);
      }
      if (problems.length > 0) {
        throw new Error(`Browser page errors detected:\n${problems.join('\n')}`);
      }
    };

    const page = {
      pid: child.pid,
      userDataDir,
      consoleMessages,
      consoleErrors,
      consoleWarnings,
      pageErrors,
      requestFailures,
      send: cdp.send,
      on: cdp.on,
      navigate,
      waitForSelector,
      evaluate,
      click,
      screenshot,
      assertClean,
    };

    return {
      pid: child.pid,
      userDataDir,
      port: devTools.port,
      browserWsUrl,
      page,
      close,
    };
  } catch (err) {
    await close().catch(() => {});
    throw err;
  }
}

export async function withPage(url, fn, opts = {}) {
  if (typeof fn !== 'function') {
    throw new TypeError('withPage(url, fn, opts) requires a callback function fn');
  }
  const session = await launchBrowser(opts);
  try {
    if (url) {
      await session.page.navigate(url, opts);
    }
    return await fn(session.page, session);
  } finally {
    await session.close();
  }
}

export function createBrowserClient(toolchain) {
  return {
    launch(opts = {}) {
      return launchBrowser({ toolchain, ...opts });
    },
    withPage(url, fn, opts = {}) {
      return withPage(url, fn, { toolchain, ...opts });
    },
  };
}
