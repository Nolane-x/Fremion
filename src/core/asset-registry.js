/**
 * Browser-Safe Offline AssetRegistry & Manifest Validator (W5-M4 Track 4A)
 * - 100% browser-safe pure ESM (ZERO static `node:*` imports)
 * - Strict zero-network guarantee (loudly rejects http/https/ws/wss/ftp/// URLs)
 * - Strict path traversal & NFC Unicode normalization guards
 * - Integrates with Composition & RenderGate (`registerWithRenderGate`)
 */

export const ASSET_CATEGORIES = Object.freeze(['font', 'icon', 'archival', 'map', 'sfx', 'katex', 'pose', 'action']);
const CATEGORY_SET = new Set(ASSET_CATEGORIES);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c/i;
const UNC_PATH_RE = /^\\\\|^\/\/[^/]/;
const FILE_URL_RE = /^file:/i;

function normalizeNfc(str) {
  return String(str ?? '').normalize('NFC');
}

function isRemoteUrl(src) {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  return /^(?:https?|wss?|ftp):\/\//i.test(s) || s.startsWith('//');
}

function assertNoForbiddenProtoKeys(obj, label = 'object') {
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  for (const k of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) {
      throw new TypeError(`${label} contains forbidden prototype key "${k}"`);
    }
  }
}

function assertSafeManifestLocation(loc, label = 'manifestPath') {
  if (typeof loc !== 'string' || !loc.trim()) {
    throw new TypeError(`AssetRegistry ${label} must be a non-empty string`);
  }
  const normalized = normalizeNfc(loc.trim());
  if (normalized.includes('\0')) {
    throw new Error(`AssetRegistry ${label} contains null byte`);
  }
  if (FILE_URL_RE.test(normalized)) {
    throw new Error(`AssetRegistry forbids file: URLs in ${label}: "${normalized}"`);
  }
  if (isRemoteUrl(normalized)) {
    throw new Error(`AssetRegistry forbids remote network URLs in ${label}: "${normalized}"`);
  }
  if (UNC_PATH_RE.test(normalized)) {
    throw new Error(`AssetRegistry forbids UNC network paths in ${label}: "${normalized}"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(normalized)) {
    throw new Error(`AssetRegistry forbids encoded path traversal in ${label}: "${normalized}"`);
  }
  const posix = normalized.replace(/\\/g, '/');
  if (/(?:^|\/)\.\.(?:\/|$)/.test(posix)) {
    throw new Error(`AssetRegistry ${label} forbids path traversal (".."): "${normalized}"`);
  }
  return normalized;
}

function assertValidAssetRelPath(rawPath, label = 'path') {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new RangeError(`AssetRegistry entry ${label} must be a non-empty string`);
  }
  const s = normalizeNfc(rawPath.trim());
  if (s.includes('\0')) {
    throw new Error(`AssetRegistry entry ${label} contains null byte`);
  }
  if (FILE_URL_RE.test(s)) {
    throw new Error(`AssetRegistry entry ${label} forbids file: URLs: "${s}"`);
  }
  if (isRemoteUrl(s)) {
    throw new Error(`AssetRegistry entry ${label} forbids remote URLs: "${s}"`);
  }
  if (UNC_PATH_RE.test(s) || s.includes('\\')) {
    throw new RangeError(`AssetRegistry entry ${label} must use POSIX forward slashes: "${s}"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(s)) {
    throw new Error(`AssetRegistry entry ${label} forbids encoded path traversal: "${s}"`);
  }
  if (/^[a-zA-Z]:/.test(s) || s.startsWith('/')) {
    throw new RangeError(`AssetRegistry entry ${label} must be relative under assets/: "${s}"`);
  }
  if (/(?:^|\/)\.\.(?:\/|$)/.test(s)) {
    throw new Error(`AssetRegistry entry ${label} forbids path traversal (".."): "${s}"`);
  }
  if (!s.startsWith('assets/')) {
    throw new RangeError(`AssetRegistry entry ${label} must reside under "assets/", got "${s}"`);
  }
  return s;
}

function assertValidAssetId(rawId) {
  if (typeof rawId !== 'string' || !rawId.trim()) {
    throw new RangeError('AssetRegistry entry "id" must be a non-empty string');
  }
  const id = normalizeNfc(rawId.trim());
  if (id.includes('\0') || id.includes('\\') || UNC_PATH_RE.test(id)) {
    throw new RangeError(`AssetRegistry entry "id" contains illegal characters: "${id}"`);
  }
  if (FILE_URL_RE.test(id) || isRemoteUrl(id)) {
    throw new Error(`AssetRegistry entry "id" cannot be a remote or file: URL: "${id}"`);
  }
  if (ENCODED_TRAVERSAL_RE.test(id)) {
    throw new Error(`AssetRegistry entry "id" forbids encoded path traversal: "${id}"`);
  }
  if (/(?:^|\/)\.\.(?:\/|$)/.test(id)) {
    throw new Error(`AssetRegistry entry "id" forbids path traversal: "${id}"`);
  }
  return id;
}

function normalizeMetadataValue(val) {
  if (typeof val === 'string') return normalizeNfc(val);
  if (Array.isArray(val)) return Object.freeze(val.map((item) => normalizeMetadataValue(item)));
  if (val && typeof val === 'object') {
    assertNoForbiddenProtoKeys(val, 'Asset manifest metadata');
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[normalizeNfc(k)] = normalizeMetadataValue(v);
    }
    return Object.freeze(out);
  }
  return val;
}

export function validateAssetManifest(rawManifest) {
  if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
    throw new TypeError('Asset manifest must be a non-null plain object');
  }
  assertNoForbiddenProtoKeys(rawManifest, 'Asset manifest');
  if (rawManifest.version !== 1) {
    throw new RangeError(`Asset manifest version must be 1, got ${String(rawManifest.version)}`);
  }
  if (!Array.isArray(rawManifest.assets)) {
    throw new TypeError('Asset manifest "assets" must be an array');
  }

  const seenIds = new Set();
  const seenPaths = new Set();
  const normalizedAssets = [];

  for (let i = 0; i < rawManifest.assets.length; i++) {
    const raw = rawManifest.assets[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError(`Asset manifest entry at index ${i} must be an object`);
    }
    assertNoForbiddenProtoKeys(raw, `Asset manifest entry[${i}]`);

    const id = assertValidAssetId(raw.id);
    if (seenIds.has(id)) {
      throw new RangeError(`Duplicate asset id in manifest: "${id}"`);
    }
    seenIds.add(id);

    const category = normalizeNfc(String(raw.category ?? ''));
    if (!CATEGORY_SET.has(category)) {
      throw new RangeError(
        `Invalid asset category "${category}" for "${id}"; expected one of ${ASSET_CATEGORIES.join(', ')}`,
      );
    }

    const assetPath = assertValidAssetRelPath(raw.path, `path for "${id}"`);
    if (seenPaths.has(assetPath)) {
      throw new RangeError(`Duplicate asset path in manifest: "${assetPath}"`);
    }
    seenPaths.add(assetPath);

    const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
    if (!SHA256_HEX_RE.test(sha256)) {
      throw new RangeError(`Invalid sha256 digest for "${id}": expected 64 lowercase hex chars`);
    }

    if (typeof raw.bytes !== 'number' || !Number.isInteger(raw.bytes) || raw.bytes < 0) {
      throw new RangeError(`Invalid byte size for "${id}": expected non-negative integer, got ${raw.bytes}`);
    }

    const entry = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined) continue;
      entry[normalizeNfc(k)] = normalizeMetadataValue(v);
    }
    entry.id = id;
    entry.path = assetPath;
    entry.category = category;
    entry.sha256 = sha256;
    entry.bytes = raw.bytes;
    if (raw.mimeType !== undefined) entry.mimeType = normalizeNfc(String(raw.mimeType));
    if (raw.license !== undefined) entry.license = normalizeNfc(String(raw.license));
    if (Array.isArray(raw.tags)) {
      entry.tags = Object.freeze(raw.tags.map((t) => normalizeNfc(String(t))));
    }

    normalizedAssets.push(Object.freeze(entry));
  }

  return Object.freeze({
    version: 1,
    generatedBy: rawManifest.generatedBy != null ? normalizeNfc(String(rawManifest.generatedBy)) : 'fremion-manifest-v1',
    assets: Object.freeze(normalizedAssets),
  });
}

function isBrowserRuntime() {
  return typeof document !== 'undefined' || typeof window !== 'undefined';
}

function resolveNodeCandidates(relOrLocalPath, baseUrl = null) {
  const candidates = [];
  const pathMod = process.getBuiltinModule?.('node:path');
  const urlMod = process.getBuiltinModule?.('node:url');

  const trimmed = relOrLocalPath.trim();
  const normalizedRel = trimmed.startsWith('/assets/') ? trimmed.slice(1) : trimmed;

  if (baseUrl !== null && baseUrl !== undefined && String(baseUrl).trim() !== '') {
    if (pathMod?.resolve && typeof baseUrl === 'string') {
      candidates.push(pathMod.resolve(baseUrl, normalizedRel));
    }
    return [...new Set(candidates)];
  }

  if (pathMod?.resolve) {
    candidates.push(pathMod.resolve(process.cwd(), normalizedRel));
  }

  if (normalizedRel.startsWith('assets/') && urlMod?.fileURLToPath) {
    try {
      candidates.push(urlMod.fileURLToPath(new URL(`../../${normalizedRel}`, import.meta.url)));
    } catch {
      // ignore URL fallback failure
    }
  }

  candidates.push(normalizedRel);
  return [...new Set(candidates)];
}

function toBrowserUrl(relPath, baseUrl = null) {
  const cleanRel = relPath.startsWith('/') ? relPath.slice(1) : relPath;
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    const cleanBase = baseUrl.trim().replace(/\/+$/, '');
    if (cleanBase && !isRemoteUrl(cleanBase)) {
      return `${cleanBase}/${cleanRel}`;
    }
  }
  return `/${cleanRel}`;
}

async function computeSha256Hex(bytes) {
  if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
    const cryptoMod = process.getBuiltinModule('node:crypto');
    if (cryptoMod && typeof cryptoMod.createHash === 'function') {
      return cryptoMod.createHash('sha256').update(bytes).digest('hex');
    }
  }
  if (globalThis.crypto?.subtle && typeof globalThis.crypto.subtle.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const arr = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < arr.length; i++) {
      hex += arr[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  throw new Error('AssetRegistry: no SHA-256 digest provider available in this runtime');
}

export class AssetRegistry {
  constructor({
    manifest = null,
    manifestPath = 'assets/manifest.json',
    baseUrl = null,
    verifySha256 = false,
    renderGate = null,
  } = {}) {
    if (baseUrl !== null && baseUrl !== undefined) {
      assertSafeManifestLocation(String(baseUrl), 'baseUrl');
    }
    this.manifestPath = assertSafeManifestLocation(manifestPath, 'manifestPath');
    this.baseUrl = baseUrl != null ? normalizeNfc(String(baseUrl)) : null;
    this.verifySha256 = Boolean(verifySha256);

    this.manifest = null;
    this._byId = new Map();
    this._byPath = new Map();
    this._ready = false;
    this._loadError = null;
    this._readyPromise = null;
    this._renderGate = null;
    this._registeredGates = new WeakSet();

    if (manifest !== null && manifest !== undefined) {
      this._applyManifest(manifest);
      this._readyPromise = Promise.resolve(this);
    }

    if (renderGate) {
      this.registerWithRenderGate(renderGate);
    }
  }

  _applyManifest(rawManifest) {
    const validated = validateAssetManifest(rawManifest);
    this.manifest = validated;
    this._byId.clear();
    this._byPath.clear();
    for (const entry of validated.assets) {
      this._byId.set(entry.id, entry);
      this._byPath.set(entry.path, entry);
    }
    this._ready = true;
    this._loadError = null;
    return this;
  }

  async _readRawBytes(relOrLocalPath, { fetchFn = null } = {}) {
    const safeLoc = assertSafeManifestLocation(relOrLocalPath, 'assetPath');
    const loader = fetchFn ?? (typeof fetch === 'function' ? fetch : null);

    if (!fetchFn && !isBrowserRuntime() && typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
      const fsPromises = process.getBuiltinModule('node:fs/promises');
      if (fsPromises && typeof fsPromises.readFile === 'function') {
        const candidates = resolveNodeCandidates(safeLoc, this.baseUrl);
        let lastErr = null;
        for (const p of candidates) {
          try {
            const buf = await fsPromises.readFile(p);
            return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          } catch (err) {
            lastErr = err;
          }
        }
        throw new Error(`AssetRegistry missing offline file "${safeLoc}": ${lastErr?.message ?? 'not found'}`);
      }
    }

    if (loader) {
      const url = (safeLoc.startsWith('assets/') || safeLoc.startsWith('/assets/'))
        ? toBrowserUrl(safeLoc, this.baseUrl)
        : safeLoc;
      const res = await loader(url);
      if (!res || !res.ok) {
        throw new Error(`AssetRegistry failed to fetch offline asset "${url}" (status ${res?.status ?? 'unknown'})`);
      }
      const ab = await res.arrayBuffer();
      return new Uint8Array(ab);
    }

    throw new Error(`AssetRegistry has no offline loader available for "${safeLoc}"`);
  }

  async load({ manifestPath, fetchFn = null } = {}) {
    const targetPath = manifestPath !== undefined
      ? assertSafeManifestLocation(manifestPath, 'manifestPath')
      : this.manifestPath;

    if (manifestPath === undefined && this.manifest && this._ready) {
      return this;
    }
    if (manifestPath === undefined && this._readyPromise && (!fetchFn || this._ready)) {
      return this._readyPromise;
    }

    this.manifestPath = targetPath;
    this._ready = false;
    this._loadError = null;

    const p = (async () => {
      const rawBytes = await this._readRawBytes(targetPath, { fetchFn });
      const text = typeof TextDecoder === 'function'
        ? new TextDecoder('utf-8').decode(rawBytes)
        : globalThis.Buffer.from(rawBytes).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        throw new Error(`AssetRegistry failed to parse manifest JSON "${targetPath}": ${err.message}`);
      }
      return this._applyManifest(parsed);
    })();

    this._readyPromise = p;
    p.catch((err) => {
      this._loadError = err;
      this._ready = false;
    });
    return p;
  }

  whenReady() {
    if (this._readyPromise) return this._readyPromise;
    return this.load();
  }

  has(id) {
    const key = normalizeNfc(String(id ?? ''));
    return this._byId.has(key);
  }

  get(id) {
    const key = normalizeNfc(String(id ?? ''));
    return this._byId.get(key) ?? null;
  }

  findByPath(assetPath) {
    if (typeof assetPath !== 'string' || !assetPath.trim()) return null;
    const norm = normalizeNfc(assetPath.trim()).replace(/\\/g, '/').replace(/^\/+/, '');
    return this._byPath.get(norm) ?? null;
  }

  list({ category, tag } = {}) {
    if (!this.manifest) return [];
    const catFilter = category !== undefined && category !== null ? normalizeNfc(String(category)) : null;
    if (catFilter !== null && !CATEGORY_SET.has(catFilter)) {
      throw new RangeError(`AssetRegistry.list unknown category "${catFilter}"`);
    }
    const tagFilter = tag !== undefined && tag !== null ? normalizeNfc(String(tag)) : null;

    return this.manifest.assets.filter((entry) => {
      if (catFilter !== null && entry.category !== catFilter) return false;
      if (tagFilter !== null) {
        if (!Array.isArray(entry.tags) || !entry.tags.includes(tagFilter)) return false;
      }
      return true;
    });
  }

  resolve(idOrPath) {
    if (typeof idOrPath !== 'string' || !idOrPath.trim()) {
      throw new RangeError('AssetRegistry.resolve requires a non-empty asset id or path');
    }
    const raw = normalizeNfc(idOrPath.trim());
    if (raw.includes('\0')) {
      throw new Error(`AssetRegistry.resolve path contains null byte: "${raw}"`);
    }
    if (FILE_URL_RE.test(raw)) {
      throw new Error(`AssetRegistry.resolve forbids file: URLs: "${raw}"`);
    }
    if (isRemoteUrl(raw)) {
      throw new Error(`AssetRegistry.resolve forbids remote URLs: "${raw}"`);
    }
    if (UNC_PATH_RE.test(raw) || raw.includes('\\') || /(?:^|\/)\.\.(?:\/|$)/.test(raw)) {
      throw new Error(`AssetRegistry.resolve forbids path traversal: "${raw}"`);
    }
    if (ENCODED_TRAVERSAL_RE.test(raw)) {
      throw new Error(`AssetRegistry.resolve forbids encoded path traversal: "${raw}"`);
    }
    if (/^[a-zA-Z]:/.test(raw)) {
      throw new Error(`AssetRegistry.resolve forbids absolute drive paths: "${raw}"`);
    }

    const byId = this._byId.get(raw);
    if (byId) {
      return isBrowserRuntime() ? toBrowserUrl(byId.path, this.baseUrl) : byId.path;
    }

    const stripped = raw.startsWith('/assets/') ? raw.slice(1) : raw;
    if (stripped.startsWith('assets/')) {
      assertValidAssetRelPath(stripped, 'resolve path');
      return isBrowserRuntime() ? toBrowserUrl(stripped, this.baseUrl) : stripped;
    }

    throw new RangeError(`AssetRegistry.resolve unknown asset id "${raw}"`);
  }

  async verifyAsset(idOrPath, opts = {}) {
    if (!this.manifest) {
      await this.load(opts);
    }
    if (typeof idOrPath !== 'string' || !idOrPath.trim()) {
      throw new RangeError('AssetRegistry.verifyAsset requires a non-empty asset id or path');
    }
    const raw = normalizeNfc(idOrPath.trim());
    if (FILE_URL_RE.test(raw)) {
      throw new Error(`AssetRegistry.verifyAsset forbids file: URLs: "${raw}"`);
    }
    if (isRemoteUrl(raw)) {
      throw new Error(`AssetRegistry.verifyAsset forbids remote URLs: "${raw}"`);
    }
    if (UNC_PATH_RE.test(raw) || ENCODED_TRAVERSAL_RE.test(raw) || raw.includes('\0') || raw.includes('\\') || /^[a-zA-Z]:/.test(raw) || /(?:^|\/)\.\.(?:\/|$)/.test(raw)) {
      throw new Error(`AssetRegistry.verifyAsset forbids path traversal: "${raw}"`);
    }

    const entry = this.get(raw) ?? this.findByPath(raw);
    if (!entry) {
      throw new RangeError(`AssetRegistry.verifyAsset unknown asset "${raw}"`);
    }

    const bytes = await this._readRawBytes(entry.path, opts);
    const actualSha256 = await computeSha256Hex(bytes);

    if (bytes.byteLength !== entry.bytes) {
      throw new Error(
        `AssetRegistry byte count mismatch for "${entry.id}" (${entry.path}): expected ${entry.bytes}, got ${bytes.byteLength}`,
      );
    }
    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `AssetRegistry SHA-256 mismatch for "${entry.id}" (${entry.path}): expected ${entry.sha256}, got ${actualSha256}`,
      );
    }

    const result = {
      id: entry.id,
      path: entry.path,
      ok: true,
      expectedSha256: entry.sha256,
      actualSha256,
      bytes: bytes.byteLength,
    };
    Object.defineProperty(result, '_bytes', { value: bytes, enumerable: false });
    return result;
  }

  async verifyAll(assetIds = null, opts = {}) {
    if (!this.manifest) {
      await this.load(opts);
    }
    const targets = Array.isArray(assetIds)
      ? assetIds
      : this.manifest.assets.map((a) => a.id);

    const errors = [];
    let checked = 0;

    for (const id of targets) {
      checked++;
      try {
        await this.verifyAsset(id, opts);
      } catch (err) {
        const entry = this.get(id) ?? this.findByPath(id);
        errors.push({
          id: entry?.id ?? normalizeNfc(String(id)),
          path: entry?.path ?? null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      valid: errors.length === 0,
      checked,
      errors,
    };
  }

  registerWithRenderGate(renderGate, assetIds = null) {
    if (!renderGate || typeof renderGate.delayRender !== 'function') return this;
    this._renderGate = renderGate;

    const hasExplicitIds = Array.isArray(assetIds) && assetIds.length > 0;
    if (!hasExplicitIds && this._registeredGates.has(renderGate)) {
      return this;
    }
    if (!hasExplicitIds) {
      this._registeredGates.add(renderGate);
    }

    const handle = renderGate.delayRender('asset_registry');

    (async () => {
      if (!this.manifest) {
        await this.load();
      }
      if (this.verifySha256) {
        if (hasExplicitIds) {
          for (const id of assetIds) {
            await this.verifyAsset(id);
          }
        } else {
          const res = await this.verifyAll();
          if (!res.valid) {
            const first = res.errors[0];
            throw new Error(
              `AssetRegistry verification failed (${res.errors.length} error(s)): ${first?.id ?? 'unknown'}: ${first?.error ?? 'mismatch'}`,
            );
          }
        }
      } else if (hasExplicitIds) {
        for (const id of assetIds) {
          this.resolve(id);
        }
      }
    })().then(
      () => renderGate.continueRender(handle),
      (err) => renderGate.cancelRender(err),
    );

    return this;
  }
}

export async function loadAssetManifest(opts = {}) {
  const registry = new AssetRegistry(opts);
  await registry.load();
  return registry;
}

export function createDefaultAssetRegistry(opts = {}) {
  return new AssetRegistry({
    manifestPath: 'assets/manifest.json',
    ...opts,
  });
}
