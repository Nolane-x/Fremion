/**
 * Fremion Studio — Local Session Auto-Discovery Registry (`W10-M1`, `ADR-043`)
 *
 * Manages `~/.fremion/studio-sessions.json` (overridable via `opts.registryPath`
 * or `process.env.FREMION_SESSION_REGISTRY`) so external MCP agents (`fremion mcp`)
 * can discover live local Studio instances securely with atomic `0o600` POSIX writes
 * and automatic dead-PID pruning.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const REGISTRY_VERSION = 1;
const registryQueues = new Map();

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function normalizePathKey(p) {
  if (!p) return '';
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isUnderDir(candidatePath, baseDir) {
  if (!candidatePath || !baseDir) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const cmpCand = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  if (cmpCand === cmpBase) return false;
  const rel = path.relative(cmpBase, cmpCand);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveRegistryPath(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const explicit = options.registryPath ?? process.env.FREMION_SESSION_REGISTRY;
  if (typeof explicit === 'string' && explicit.trim()) {
    return path.resolve(explicit.trim());
  }
  return path.join(os.homedir(), '.fremion', 'studio-sessions.json');
}

export function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function renameWithRetry(srcPath, dstPath, maxAttempts = 8) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(srcPath, dstPath);
      return;
    } catch (err) {
      const transient = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
      if (!transient || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 15 * (attempt + 1));
        t.unref?.();
      });
    }
  }
}

async function withRegistryLock(registryPath, fn) {
  const key = normalizePathKey(registryPath);
  const prev = registryQueues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => fn());
  registryQueues.set(key, run);
  try {
    return await run;
  } finally {
    if (registryQueues.get(key) === run) {
      registryQueues.delete(key);
    }
  }
}

async function readRegistryRaw(registryPath) {
  let raw;
  try {
    raw = await fs.readFile(registryPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sessions)) {
      return [];
    }
    return parsed.sessions.filter((s) => s && typeof s === 'object' && !Array.isArray(s));
  } catch {
    return [];
  }
}

async function writeRegistryAtomic(registryPath, sessions) {
  if (sessions.length === 0) {
    await fs.rm(registryPath, { force: true }).catch(() => {});
    return;
  }
  const dir = path.dirname(registryPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await fs.chmod(dir, 0o700).catch(() => {});
  }
  const tmpPath = path.join(dir, `.${path.basename(registryPath)}.tmp.${process.pid}.${process.hrtime.bigint()}`);
  const payload = `${JSON.stringify({ version: REGISTRY_VERSION, sessions }, null, 2)}\n`;
  try {
    await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      await fs.chmod(tmpPath, 0o600).catch(() => {});
    }
    await renameWithRetry(tmpPath, registryPath);
    if (process.platform !== 'win32') {
      await fs.chmod(registryPath, 0o600).catch(() => {});
    }
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function sanitizeSessionEntry(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('Studio session entry must be an object');
  }
  const pid = input.pid ?? process.pid;
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new RangeError(`Invalid session pid "${pid}"`);
  }
  if (typeof input.url !== 'string' || !input.url.trim()) {
    throw new TypeError('Studio session requires a non-empty url');
  }
  const parsedUrl = new URL(input.url);
  const host = typeof input.host === 'string' && input.host.trim()
    ? input.host.trim()
    : parsedUrl.hostname;
  const port = Number.isInteger(input.port)
    ? input.port
    : Number(parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80));

  return {
    pid,
    url: parsedUrl.origin,
    host,
    port,
    workspaceRoot: input.workspaceRoot ? path.resolve(String(input.workspaceRoot)) : null,
    scenePath: input.scenePath ? path.resolve(String(input.scenePath)) : null,
    desktopMode: Boolean(input.desktopMode),
    agentToken: typeof input.agentToken === 'string' && input.agentToken ? input.agentToken : null,
    csrfToken: typeof input.csrfToken === 'string' && input.csrfToken ? input.csrfToken : null,
    startedAt: typeof input.startedAt === 'number' && Number.isFinite(input.startedAt)
      ? input.startedAt
      : Date.now(),
  };
}

export async function registerStudioSession(sessionInput, opts = {}) {
  const registryPath = resolveRegistryPath(opts);
  const entry = sanitizeSessionEntry(sessionInput);

  return await withRegistryLock(registryPath, async () => {
    const existing = await readRegistryRaw(registryPath);
    const alive = existing.filter((s) => {
      if (!isPidAlive(s.pid)) return false;
      if (s.pid === entry.pid && s.url === entry.url) return false;
      if (s.url === entry.url) return false;
      return true;
    });
    alive.push(entry);
    await writeRegistryAtomic(registryPath, alive);
    return { ...entry };
  });
}

export async function unregisterStudioSession(pidOrUrl, opts = {}) {
  const registryPath = resolveRegistryPath(opts);
  return await withRegistryLock(registryPath, async () => {
    const existing = await readRegistryRaw(registryPath);
    if (existing.length === 0) {
      await fs.rm(registryPath, { force: true }).catch(() => {});
      return false;
    }
    const targetPid = typeof pidOrUrl === 'number' ? pidOrUrl : null;
    const targetUrl = typeof pidOrUrl === 'string' ? pidOrUrl.replace(/\/+$/, '') : null;

    let removed = false;
    const next = existing.filter((s) => {
      const matchPid = targetPid !== null && s.pid === targetPid;
      const matchUrl = targetUrl !== null && String(s.url || '').replace(/\/+$/, '') === targetUrl;
      if (matchPid || matchUrl) {
        removed = true;
        return false;
      }
      return isPidAlive(s.pid);
    });

    await writeRegistryAtomic(registryPath, next);
    return removed;
  });
}

export async function listStudioSessions(opts = {}) {
  const registryPath = resolveRegistryPath(opts);
  return await withRegistryLock(registryPath, async () => {
    const existing = await readRegistryRaw(registryPath);
    if (existing.length === 0) return [];
    const alive = existing.filter((s) => isPidAlive(s.pid) && typeof s.url === 'string' && s.url.trim());
    if (alive.length !== existing.length) {
      await writeRegistryAtomic(registryPath, alive);
    }
    return alive.map((s) => ({
      ...s,
      workspaceRoot: s.workspaceRoot ? nfc(s.workspaceRoot) : null,
      scenePath: s.scenePath ? nfc(s.scenePath) : null,
    }));
  });
}

export async function discoverStudioSession(query = {}, opts = {}) {
  const q = query && typeof query === 'object' ? query : {};
  const sessions = await listStudioSessions(opts);
  if (sessions.length === 0) return null;

  if (typeof q.url === 'string' && q.url.trim()) {
    const wantedUrl = q.url.trim().replace(/\/+$/, '');
    return sessions.find((s) => String(s.url || '').replace(/\/+$/, '') === wantedUrl) ?? null;
  }

  const wantedScene = q.scenePath ? normalizePathKey(q.scenePath) : null;
  const wantedWorkspace = q.workspaceRoot ? normalizePathKey(q.workspaceRoot) : null;

  let best = null;
  let bestScore = -1;

  for (const s of sessions) {
    let score = 0;
    const sScene = s.scenePath ? normalizePathKey(s.scenePath) : '';
    const sWorkspace = s.workspaceRoot ? normalizePathKey(s.workspaceRoot) : '';

    if (wantedScene && sScene === wantedScene) {
      score += 1000;
    } else if (wantedScene && sWorkspace && isUnderDir(q.scenePath, s.workspaceRoot)) {
      score += 200;
    }

    if (wantedWorkspace && sWorkspace === wantedWorkspace) {
      score += 500;
    } else if (wantedWorkspace && s.scenePath && isUnderDir(s.scenePath, q.workspaceRoot)) {
      score += 150;
    }

    const started = Number.isFinite(s.startedAt) ? s.startedAt : 0;
    if (score > bestScore || (score === bestScore && started > (best?.startedAt ?? -1))) {
      bestScore = score;
      best = s;
    }
  }

  return best;
}

export default {
  resolveRegistryPath,
  isPidAlive,
  registerStudioSession,
  unregisterStudioSession,
  listStudioSessions,
  discoverStudioSession,
};
