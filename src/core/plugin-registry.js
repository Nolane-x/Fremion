/**
 * Extensible Plugin Registry Architecture (Wave 9 Milestone 6 / ADR-042)
 *
 * 100% browser-safe ESM, deterministic registration-order hook execution,
 * transactional rollback on failed `setup()`, and isolated child registries.
 */

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertNonEmptyName(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a non-empty string, got ${val === null ? 'null' : typeof val}`);
  }
  const normalized = val.normalize('NFC').trim();
  if (!normalized) {
    throw new RangeError(`${label} must be a non-empty string`);
  }
  return normalized;
}

function assertSemver(val, label) {
  if (typeof val !== 'string') {
    throw new TypeError(`${label} must be a semver string, got ${val === null ? 'null' : typeof val}`);
  }
  const trimmed = val.trim();
  if (!SEMVER_RE.test(trimmed)) {
    throw new RangeError(`${label} must be a valid semver string (e.g. "1.0.0"), got "${val}"`);
  }
  return trimmed;
}

function assertCallable(fn, label) {
  if (typeof fn !== 'function') {
    throw new TypeError(`${label} must be a class or function, got ${fn === null ? 'null' : typeof fn}`);
  }
  return fn;
}

function cloneMapOfEntries(map) {
  const out = new Map();
  for (const [k, v] of map.entries()) {
    out.set(k, { ...v });
  }
  return out;
}

function cloneHooksMap(map) {
  const out = new Map();
  for (const [eventName, list] of map.entries()) {
    out.set(eventName, list.map((entry) => ({ ...entry })));
  }
  return out;
}

function clonePluginsMap(map) {
  const out = new Map();
  for (const [name, rec] of map.entries()) {
    out.set(name, {
      name: rec.name,
      version: rec.version,
      primitives: [...rec.primitives],
      animations: [...rec.animations],
      easings: [...rec.easings],
      cameras: [...rec.cameras],
      hooks: rec.hooks.map((h) => ({ ...h })),
    });
  }
  return out;
}

export class PluginRegistry {
  constructor(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('PluginRegistry options must be a plain object');
    }
    const parent = opts?.parent ?? null;
    if (parent !== null && !(parent instanceof PluginRegistry)) {
      throw new TypeError('PluginRegistry parent must be a PluginRegistry instance or null');
    }
    this._parent = parent;
    this._plugins = new Map();
    this._primitives = new Map();
    this._animations = new Map();
    this._easings = new Map();
    this._cameras = new Map();
    this._hooks = new Map();
  }

  _captureState() {
    return {
      plugins: clonePluginsMap(this._plugins),
      primitives: cloneMapOfEntries(this._primitives),
      animations: cloneMapOfEntries(this._animations),
      easings: cloneMapOfEntries(this._easings),
      cameras: cloneMapOfEntries(this._cameras),
      hooks: cloneHooksMap(this._hooks),
    };
  }

  _restoreState(state) {
    this._plugins = state.plugins;
    this._primitives = state.primitives;
    this._animations = state.animations;
    this._easings = state.easings;
    this._cameras = state.cameras;
    this._hooks = state.hooks;
  }

  _detachEntryFromPluginRecord(pluginName, categoryLabel, key) {
    if (!pluginName) return;
    const rec = this._plugins.get(pluginName);
    if (!rec) return;
    const fieldMap = {
      primitive: 'primitives',
      animation: 'animations',
      easing: 'easings',
      camera: 'cameras',
    };
    const field = fieldMap[categoryLabel];
    if (!field || !Array.isArray(rec[field])) return;
    const idx = rec[field].indexOf(key);
    if (idx !== -1) rec[field].splice(idx, 1);
  }

  _registerTypedEntry(store, categoryLabel, name, value, opts = {}, ownerPlugin = null) {
    const key = assertNonEmptyName(name, `PluginRegistry.${categoryLabel} name`);
    assertCallable(value, `PluginRegistry.${categoryLabel} "${key}"`);
    const overwrite = Boolean(opts?.overwrite);
    const existing = store.get(key);
    if (existing && !overwrite) {
      const ownerNote = existing.plugin ? ` (owned by plugin "${existing.plugin}")` : '';
      throw new Error(`${categoryLabel} "${key}" is already registered${ownerNote}`);
    }
    if (existing && existing.plugin && existing.plugin !== ownerPlugin) {
      this._detachEntryFromPluginRecord(existing.plugin, categoryLabel, key);
    }
    store.set(key, { value, plugin: ownerPlugin });
    return key;
  }

  registerPrimitive(name, ctor, opts = {}) {
    this._registerTypedEntry(this._primitives, 'primitive', name, ctor, opts, null);
    return this;
  }

  registerAnimation(name, ctor, opts = {}) {
    this._registerTypedEntry(this._animations, 'animation', name, ctor, opts, null);
    return this;
  }

  registerEasing(name, fn, opts = {}) {
    this._registerTypedEntry(this._easings, 'easing', name, fn, opts, null);
    return this;
  }

  registerCamera(name, ctor, opts = {}) {
    this._registerTypedEntry(this._cameras, 'camera', name, ctor, opts, null);
    return this;
  }

  registerHook(eventName, fn, _opts = {}) {
    const key = assertNonEmptyName(eventName, 'PluginRegistry.registerHook eventName');
    assertCallable(fn, `PluginRegistry.registerHook "${key}"`);
    let list = this._hooks.get(key);
    if (!list) {
      list = [];
      this._hooks.set(key, list);
    }
    list.push({ fn, plugin: null });
    return this;
  }

  register(plugin, opts = {}) {
    if (!isPlainObject(plugin)) {
      throw new TypeError(`PluginRegistry.register expects a plain plugin object, got ${plugin === null ? 'null' : typeof plugin}`);
    }
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('PluginRegistry.register options must be a plain object');
    }

    const overwrite = Boolean(opts?.overwrite);
    const name = assertNonEmptyName(plugin.name, 'plugin.name');
    const version = assertSemver(plugin.version, `plugin "${name}" version`);

    if (this._plugins.has(name) && !overwrite) {
      throw new Error(`Plugin "${name}" is already registered`);
    }

    if (plugin.setup !== undefined && typeof plugin.setup !== 'function') {
      throw new TypeError(`plugin "${name}" setup must be a function, got ${typeof plugin.setup}`);
    }

    const validateEntryMap = (raw, fieldName) => {
      if (raw === undefined || raw === null) return [];
      if (!isPlainObject(raw)) {
        throw new TypeError(`plugin "${name}".${fieldName} must be a plain object`);
      }
      const entries = [];
      for (const [k, v] of Object.entries(raw)) {
        const key = assertNonEmptyName(k, `plugin "${name}".${fieldName} key`);
        assertCallable(v, `plugin "${name}".${fieldName}["${key}"]`);
        entries.push([key, v]);
      }
      return entries;
    };

    const validateHooksMap = (raw) => {
      if (raw === undefined || raw === null) return [];
      if (!isPlainObject(raw)) {
        throw new TypeError(`plugin "${name}".hooks must be a plain object`);
      }
      const entries = [];
      for (const [ev, handlerOrList] of Object.entries(raw)) {
        const eventKey = assertNonEmptyName(ev, `plugin "${name}".hooks eventName`);
        if (Array.isArray(handlerOrList)) {
          for (let i = 0; i < handlerOrList.length; i++) {
            assertCallable(handlerOrList[i], `plugin "${name}".hooks["${eventKey}"][${i}]`);
            entries.push([eventKey, handlerOrList[i]]);
          }
        } else {
          assertCallable(handlerOrList, `plugin "${name}".hooks["${eventKey}"]`);
          entries.push([eventKey, handlerOrList]);
        }
      }
      return entries;
    };

    const primEntries = validateEntryMap(plugin.primitives, 'primitives');
    const animEntries = validateEntryMap(plugin.animations, 'animations');
    const easeEntries = validateEntryMap(plugin.easings, 'easings');
    const camEntries = validateEntryMap(plugin.cameras, 'cameras');
    const hookEntries = validateHooksMap(plugin.hooks);

    const prevState = this._captureState();

    try {
      if (this._plugins.has(name) && overwrite) {
        this._removePluginOwnedEntries(name);
      }

      const record = {
        name,
        version,
        primitives: [],
        animations: [],
        easings: [],
        cameras: [],
        hooks: [],
      };
      this._plugins.set(name, record);

      const addUnique = (arr, item) => {
        if (!arr.includes(item)) arr.push(item);
      };

      for (const [k, v] of primEntries) {
        const key = this._registerTypedEntry(this._primitives, 'primitive', k, v, { overwrite }, name);
        addUnique(record.primitives, key);
      }
      for (const [k, v] of animEntries) {
        const key = this._registerTypedEntry(this._animations, 'animation', k, v, { overwrite }, name);
        addUnique(record.animations, key);
      }
      for (const [k, v] of easeEntries) {
        const key = this._registerTypedEntry(this._easings, 'easing', k, v, { overwrite }, name);
        addUnique(record.easings, key);
      }
      for (const [k, v] of camEntries) {
        const key = this._registerTypedEntry(this._cameras, 'camera', k, v, { overwrite }, name);
        addUnique(record.cameras, key);
      }
      for (const [ev, fn] of hookEntries) {
        let list = this._hooks.get(ev);
        if (!list) {
          list = [];
          this._hooks.set(ev, list);
        }
        list.push({ fn, plugin: name });
        record.hooks.push({ eventName: ev, fn });
      }

      if (plugin.setup) {
        const self = this;
        const scopedApi = {
          registerPrimitive(k, ctor, o = {}) {
            const key = self._registerTypedEntry(self._primitives, 'primitive', k, ctor, { overwrite: o?.overwrite ?? overwrite }, name);
            addUnique(record.primitives, key);
            return scopedApi;
          },
          registerAnimation(k, ctor, o = {}) {
            const key = self._registerTypedEntry(self._animations, 'animation', k, ctor, { overwrite: o?.overwrite ?? overwrite }, name);
            addUnique(record.animations, key);
            return scopedApi;
          },
          registerEasing(k, fn, o = {}) {
            const key = self._registerTypedEntry(self._easings, 'easing', k, fn, { overwrite: o?.overwrite ?? overwrite }, name);
            addUnique(record.easings, key);
            return scopedApi;
          },
          registerCamera(k, ctor, o = {}) {
            const key = self._registerTypedEntry(self._cameras, 'camera', k, ctor, { overwrite: o?.overwrite ?? overwrite }, name);
            addUnique(record.cameras, key);
            return scopedApi;
          },
          registerHook(ev, fn) {
            const eventKey = assertNonEmptyName(ev, 'PluginRegistry.registerHook eventName');
            assertCallable(fn, `PluginRegistry.registerHook "${eventKey}"`);
            let list = self._hooks.get(eventKey);
            if (!list) {
              list = [];
              self._hooks.set(eventKey, list);
            }
            list.push({ fn, plugin: name });
            record.hooks.push({ eventName: eventKey, fn });
            return scopedApi;
          },
          has: (n) => self.has(n),
          get: (n) => self.get(n),
          list: () => self.list(),
          getPrimitive: (n) => self.getPrimitive(n),
          getAnimation: (n) => self.getAnimation(n),
          getEasing: (n) => self.getEasing(n),
          getCamera: (n) => self.getCamera(n),
          listPrimitives: () => self.listPrimitives(),
          listAnimations: () => self.listAnimations(),
          listEasings: () => self.listEasings(),
          listCameras: () => self.listCameras(),
          runHooks: (ev, payload) => self.runHooks(ev, payload),
          snapshot: () => self.snapshot(),
        };
        const setupResult = plugin.setup(scopedApi);
        if (setupResult && typeof setupResult.then === 'function') {
          if (typeof setupResult.catch === 'function') {
            setupResult.catch(() => {});
          }
          throw new TypeError(`plugin "${name}" setup() must be synchronous`);
        }
      }

      return this;
    } catch (err) {
      this._restoreState(prevState);
      throw err;
    }
  }

  _removePluginOwnedEntries(pluginName) {
    for (const store of [this._primitives, this._animations, this._easings, this._cameras]) {
      for (const [k, entry] of store.entries()) {
        if (entry.plugin === pluginName) {
          store.delete(k);
        }
      }
    }
    for (const [ev, list] of this._hooks.entries()) {
      const remaining = list.filter((entry) => entry.plugin !== pluginName);
      if (remaining.length === 0) {
        this._hooks.delete(ev);
      } else {
        this._hooks.set(ev, remaining);
      }
    }
    this._plugins.delete(pluginName);
  }

  unregister(pluginName) {
    const key = assertNonEmptyName(pluginName, 'PluginRegistry.unregister pluginName');
    if (!this._plugins.has(key)) {
      return false;
    }
    this._removePluginOwnedEntries(key);
    return true;
  }

  has(name) {
    if (typeof name !== 'string') return false;
    const key = name.normalize('NFC').trim();
    if (this._plugins.has(key)) return true;
    return this._parent ? this._parent.has(key) : false;
  }

  get(name) {
    if (typeof name !== 'string') return undefined;
    const key = name.normalize('NFC').trim();
    const rec = this._plugins.get(key);
    if (rec) {
      return Object.freeze({
        name: rec.name,
        version: rec.version,
        primitives: Object.freeze([...rec.primitives]),
        animations: Object.freeze([...rec.animations]),
        easings: Object.freeze([...rec.easings]),
        cameras: Object.freeze([...rec.cameras]),
        hooks: Object.freeze(rec.hooks.map((h) => h.eventName)),
      });
    }
    return this._parent ? this._parent.get(key) : undefined;
  }

  list() {
    const seen = new Set();
    const out = [];
    if (this._parent) {
      for (const item of this._parent.list()) {
        if (!this._plugins.has(item.name)) {
          seen.add(item.name);
          out.push(item);
        }
      }
    }
    for (const name of this._plugins.keys()) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push(this.get(name));
      }
    }
    return out;
  }

  _getTypedEntry(storeGetter, key, shadowedPlugins = new Set()) {
    const store = storeGetter(this);
    if (store.has(key)) {
      const entry = store.get(key);
      if (!entry.plugin || !shadowedPlugins.has(entry.plugin)) {
        return entry;
      }
    }
    if (!this._parent) return undefined;
    const nextShadowed = new Set(shadowedPlugins);
    for (const pluginName of this._plugins.keys()) {
      nextShadowed.add(pluginName);
    }
    return this._parent._getTypedEntry(storeGetter, key, nextShadowed);
  }

  getPrimitive(name) {
    if (typeof name !== 'string') return undefined;
    const key = name.normalize('NFC').trim();
    return this._getTypedEntry((r) => r._primitives, key)?.value;
  }

  getAnimation(name) {
    if (typeof name !== 'string') return undefined;
    const key = name.normalize('NFC').trim();
    return this._getTypedEntry((r) => r._animations, key)?.value;
  }

  getEasing(name) {
    if (typeof name !== 'string') return undefined;
    const key = name.normalize('NFC').trim();
    return this._getTypedEntry((r) => r._easings, key)?.value;
  }

  getCamera(name) {
    if (typeof name !== 'string') return undefined;
    const key = name.normalize('NFC').trim();
    return this._getTypedEntry((r) => r._cameras, key)?.value;
  }

  _collectKeys(storeGetter, shadowedPlugins = new Set()) {
    const keys = [];
    const seen = new Set();
    if (this._parent) {
      const nextShadowed = new Set(shadowedPlugins);
      for (const pluginName of this._plugins.keys()) {
        nextShadowed.add(pluginName);
      }
      for (const k of this._parent._collectKeys(storeGetter, nextShadowed)) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    for (const [k, entry] of storeGetter(this).entries()) {
      if (entry.plugin && shadowedPlugins.has(entry.plugin)) continue;
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
    return keys;
  }

  listPrimitives() {
    return this._collectKeys((r) => r._primitives);
  }

  listAnimations() {
    return this._collectKeys((r) => r._animations);
  }

  listEasings() {
    return this._collectKeys((r) => r._easings);
  }

  listCameras() {
    return this._collectKeys((r) => r._cameras);
  }

  _collectHookEntries(eventKey, shadowedPlugins = new Set()) {
    const ownEntries = this._hooks.get(eventKey) ?? [];
    const visibleOwn = shadowedPlugins.size === 0
      ? ownEntries
      : ownEntries.filter((entry) => !entry.plugin || !shadowedPlugins.has(entry.plugin));
    if (!this._parent) return [...visibleOwn];
    const nextShadowed = new Set(shadowedPlugins);
    for (const pluginName of this._plugins.keys()) {
      nextShadowed.add(pluginName);
    }
    const parentEntries = this._parent._collectHookEntries(eventKey, nextShadowed);
    return [...parentEntries, ...visibleOwn];
  }

  runHooks(eventName, payload) {
    const key = assertNonEmptyName(eventName, 'PluginRegistry.runHooks eventName');
    const entries = this._collectHookEntries(key);
    const results = [];
    for (const entry of entries) {
      if (entry.plugin && !this.has(entry.plugin)) continue;
      results.push(entry.fn(payload, { eventName: key, plugin: entry.plugin, registry: this }));
    }
    return results;
  }

  clear() {
    this._plugins.clear();
    this._primitives.clear();
    this._animations.clear();
    this._easings.clear();
    this._cameras.clear();
    this._hooks.clear();
    return this;
  }

  snapshot() {
    const hookSummary = {};
    const eventNames = new Set();
    let cur = this;
    while (cur) {
      for (const ev of cur._hooks.keys()) eventNames.add(ev);
      cur = cur._parent;
    }
    for (const ev of eventNames) {
      const count = this._collectHookEntries(ev).length;
      if (count > 0) {
        hookSummary[ev] = count;
      }
    }
    return Object.freeze({
      plugins: Object.freeze(this.list()),
      primitives: Object.freeze(this.listPrimitives()),
      animations: Object.freeze(this.listAnimations()),
      easings: Object.freeze(this.listEasings()),
      cameras: Object.freeze(this.listCameras()),
      hooks: Object.freeze(hookSummary),
    });
  }

  createChild() {
    return new PluginRegistry({ parent: this });
  }
}

export const defaultPluginRegistry = new PluginRegistry();
