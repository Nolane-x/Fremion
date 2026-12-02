import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const activePids = new Set();
let exitHookRegistered = false;

function ensureExitHook() {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.on('exit', () => {
    for (const pid of activePids) {
      killProcessTree(pid);
    }
    activePids.clear();
  });
}

export function killProcessTree(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    let treeOk = false;
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
      treeOk = true;
    } catch {
      // /T tree walk can fail with ERROR 128 if a child already exited; fall back to root kill
    }
    if (!treeOk) {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 5000,
        });
      } catch {
        // Process may have already exited
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process may have already exited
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
      // Process may have already exited
    }
  }
}

export async function killProcessTreeAsync(pid, { timeoutMs = 5000 } = {}) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    let treeOk = false;
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: timeoutMs,
      });
      treeOk = true;
    } catch {
      // /T tree walk can fail with ERROR 128 if a child already exited; fall back to root kill
    }
    if (!treeOk) {
      try {
        await execFileAsync('taskkill', ['/PID', String(pid), '/F'], {
          windowsHide: true,
          timeout: timeoutMs,
        });
      } catch {
        // Process may have already exited
      }
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process may have already exited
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
      // Process may have already exited
    }
  }
}

export async function killProcessTrees(pids, { timeoutMs = 5000 } = {}) {
  if (!Array.isArray(pids) || pids.length === 0) return;
  const uniquePids = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  await Promise.all(uniquePids.map((pid) => killProcessTreeAsync(pid, { timeoutMs })));
}

export async function createWorkspace(prefix = 'fremion-e2e-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeWorkspace(dirPath) {
  if (!dirPath) return;
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rm(dirPath, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 150,
      });
      return;
    } catch (err) {
      const retryable = err && ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
      await sleep(250 * (attempt + 1));
    }
  }
}

export async function withWorkspace(fn, { prefix = 'fremion-e2e-', keepArtifacts = false } = {}) {
  const dir = await createWorkspace(prefix);
  try {
    return await fn(dir);
  } finally {
    if (!keepArtifacts) {
      await removeWorkspace(dir);
    }
  }
}

export async function getFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

function tailText(str, maxChars = 2048) {
  if (!str || str.length <= maxChars) return str || '';
  return str.slice(str.length - maxChars);
}

export async function runFremion(args = [], opts = {}) {
  const repoRoot = opts.repoRoot ?? process.cwd();
  const cwd = opts.cwd ?? repoRoot;
  const env = opts.env ?? process.env;
  const timeoutMs = opts.timeoutMs ?? 360_000;
  const fremionBin = opts.fremionBin ?? path.join(repoRoot, 'bin', 'fremion.js');

  ensureExitHook();
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fremionBin, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    if (child.pid) {
      activePids.add(child.pid);
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (child.pid) {
        killProcessTree(child.pid);
      }
      settled = true;
      if (child.pid) {
        activePids.delete(child.pid);
      }
      const durationMs = Date.now() - startedAt;
      reject(
        new Error(
          `fremion timed out after ${timeoutMs}ms (${durationMs}ms elapsed). Args: ${JSON.stringify(args)}\n` +
            `--- stdout (tail) ---\n${tailText(stdout)}\n--- stderr (tail) ---\n${tailText(stderr)}`,
        ),
      );
    }, timeoutMs);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid) {
        activePids.delete(child.pid);
      }
      reject(err);
    });

    child.once('close', (code) => {
      if (child.pid) {
        activePids.delete(child.pid);
      }
      if (settled || timedOut) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startStudio(scenePath, opts = {}) {
  const repoRoot = opts.repoRoot ?? process.cwd();
  const cwd = opts.cwd ?? repoRoot;
  const host = opts.host ?? '127.0.0.1';
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const env = opts.env ?? process.env;
  const fremionBin = opts.fremionBin ?? path.join(repoRoot, 'bin', 'fremion.js');
  const requestedPort = opts.port && opts.port > 0 ? opts.port : await getFreePort(host);

  ensureExitHook();

  const args = ['studio'];
  if (scenePath) {
    args.push(scenePath);
  }
  args.push('--port', String(requestedPort));
  if (Array.isArray(opts.extraArgs) && opts.extraArgs.length > 0) {
    args.push(...opts.extraArgs);
  }

  const child = spawn(process.execPath, [fremionBin, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });

  if (child.pid) {
    activePids.add(child.pid);
  }

  let stdout = '';
  let stderr = '';
  let activePort = requestedPort;
  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  let spawnError = null;

  const portPattern = /https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/;

  const onOutput = (isErr, chunk) => {
    const text = chunk.toString('utf8');
    if (isErr) stderr += text;
    else stdout += text;
    const match = text.match(portPattern);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isInteger(parsed) && parsed > 0) {
        activePort = parsed;
      }
    }
  };

  child.stdout?.on('data', (chunk) => onOutput(false, chunk));
  child.stderr?.on('data', (chunk) => onOutput(true, chunk));

  const exitPromise = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      exited = true;
      if (child.pid) activePids.delete(child.pid);
      resolve();
    });
    child.once('exit', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      if (child.pid) activePids.delete(child.pid);
      resolve();
    });
  });

  let stopPromise = null;
  const stop = async () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (!exited && child.pid) {
        await killProcessTreeAsync(child.pid);
        await Promise.race([exitPromise, sleep(5000)]);
      }
      if (child.pid) {
        activePids.delete(child.pid);
      }
    })();
    return stopPromise;
  };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError) {
      throw spawnError;
    }
    if (exited) {
      throw new Error(
        `fremion studio exited before HTTP readiness (code=${exitCode}, signal=${exitSignal}).\n` +
          `--- stdout ---\n${tailText(stdout)}\n--- stderr ---\n${tailText(stderr)}`,
      );
    }

    try {
      const res = await fetch(`http://${host}:${activePort}/`, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.status < 500) {
        await res.arrayBuffer().catch(() => {});
        return {
          port: activePort,
          host,
          baseUrl: `http://${host}:${activePort}`,
          pid: child.pid,
          getLogs: () => ({ stdout, stderr }),
          stop,
        };
      }
    } catch {
      // Server not ready yet
    }

    await sleep(100);
  }

  await stop();
  throw new Error(
    `fremion studio did not become ready on http://${host}:${activePort}/ within ${timeoutMs}ms.\n` +
      `--- stdout ---\n${tailText(stdout)}\n--- stderr ---\n${tailText(stderr)}`,
  );
}

export function createCli(repoRoot, defaultOpts = {}) {
  return {
    runFremion(args, opts = {}) {
      return runFremion(args, { repoRoot, ...defaultOpts, ...opts });
    },
    startStudio(scenePath, opts = {}) {
      return startStudio(scenePath, { repoRoot, ...defaultOpts, ...opts });
    },
    createWorkspace,
    removeWorkspace,
    withWorkspace,
    killProcessTree,
    killProcessTreeAsync,
    killProcessTrees,
  };
}
