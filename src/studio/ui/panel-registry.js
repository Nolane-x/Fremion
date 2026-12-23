/**
 * Fremion Browser Studio — Declarative Panel & Section Registry
 *
 * Pure browser ESM, zero dependencies, zero external URLs, zero Math.random/Date.now,
 * zero unsafe DOM sinks.
 *
 * Provides structured extension slots (`left-rail`, `right-dock`, `inspector-section`,
 * `stage-overlay`, `workspace-mode`) so future Studio milestones plug in cleanly without
 * cluttering the default workspace.
 */

export const VALID_PANEL_SLOTS = Object.freeze([
  'left-rail',
  'right-dock',
  'inspector-section',
  'stage-overlay',
  'workspace-mode',
]);

const VALID_SLOT_SET = new Set(VALID_PANEL_SLOTS);

function normalizeId(raw) {
  return String(raw ?? '').normalize('NFC').trim();
}

export class StudioPanelRegistry {
  constructor() {
    this._entries = new Map();
  }

  /**
   * Register a panel, tab, inspector section, or stage overlay descriptor.
   */
  register(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new TypeError('StudioPanelRegistry.register requires a descriptor object');
    }
    const id = normalizeId(descriptor.id);
    if (!id) {
      throw new TypeError('StudioPanelRegistry.register requires a non-empty string id');
    }
    if (this._entries.has(id)) {
      throw new Error(`StudioPanelRegistry: duplicate panel id "${id}"`);
    }
    const slot = normalizeId(descriptor.slot);
    if (!VALID_SLOT_SET.has(slot)) {
      throw new RangeError(
        `StudioPanelRegistry: invalid slot "${slot}"; expected one of ${VALID_PANEL_SLOTS.join(', ')}`,
      );
    }

    const order = Number.isFinite(Number(descriptor.order)) ? Number(descriptor.order) : 0;
    const collapsible = Boolean(descriptor.collapsible);
    const defaultCollapsed = Boolean(descriptor.defaultCollapsed);
    const shouldExpand = typeof descriptor.shouldExpand === 'function' ? descriptor.shouldExpand : null;

    const entry = {
      id,
      slot,
      labelKey: descriptor.labelKey ? normalizeId(descriptor.labelKey) : '',
      order,
      element: descriptor.element ?? null,
      tabButton: descriptor.tabButton ?? null,
      collapsible,
      defaultCollapsed,
      shouldExpand,
      collapsed: collapsible ? defaultCollapsed : false,
      userOverride: null,
      _lastAutoExpand: null,
    };

    this._entries.set(id, entry);
    if (entry.collapsible) {
      this._applyCollapsedDom(entry);
    }
    return entry;
  }

  unregister(id) {
    const key = normalizeId(id);
    return this._entries.delete(key);
  }

  get(id) {
    const key = normalizeId(id);
    return this._entries.get(key) ?? null;
  }

  listBySlot(slot) {
    const normSlot = normalizeId(slot);
    if (!VALID_SLOT_SET.has(normSlot)) {
      throw new RangeError(
        `StudioPanelRegistry: invalid slot "${normSlot}"; expected one of ${VALID_PANEL_SLOTS.join(', ')}`,
      );
    }
    const items = [];
    for (const entry of this._entries.values()) {
      if (entry.slot === normSlot) {
        items.push(entry);
      }
    }
    items.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
    return items;
  }

  _applyCollapsedDom(entry) {
    const el = entry?.element;
    if (!el) return;
    const collapsed = Boolean(entry.collapsed);
    el.classList?.toggle?.('is-collapsed', collapsed);
    el.dataset.collapsed = String(collapsed);
    const body = el.querySelector?.('[data-section-body]');
    if (body) {
      body.hidden = collapsed;
    }
    const toggleBtn = el.querySelector?.('[data-section-toggle]');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }
  }

  setSectionCollapsed(id, collapsed, { isUserOverride = false } = {}) {
    const entry = this.get(id);
    if (!entry || !entry.collapsible) return false;
    const next = Boolean(collapsed);
    entry.collapsed = next;
    if (isUserOverride) {
      entry.userOverride = next;
    }
    this._applyCollapsedDom(entry);
    return entry.collapsed;
  }

  toggleSection(id) {
    const entry = this.get(id);
    if (!entry || !entry.collapsible) return false;
    return this.setSectionCollapsed(id, !entry.collapsed, { isUserOverride: true });
  }

  isSectionCollapsed(id) {
    const entry = this.get(id);
    return entry ? Boolean(entry.collapsed) : false;
  }

  /**
   * Re-evaluate `shouldExpand(ctx)` for collapsible sections.
   * Respects manual user override while the context decision remains unchanged;
   * resets override when the decision flips (e.g. switching between 0-rig and rig scenes)
   * or when `resetOverrides: true` is passed.
   */
  syncContextualVisibility(ctx = {}, { resetOverrides = false } = {}) {
    const changed = [];
    for (const entry of this._entries.values()) {
      if (!entry.collapsible || !entry.shouldExpand) continue;
      const shouldExpand = Boolean(entry.shouldExpand(ctx));
      if (resetOverrides || entry._lastAutoExpand !== shouldExpand) {
        entry.userOverride = null;
        entry._lastAutoExpand = shouldExpand;
      }
      const targetCollapsed = entry.userOverride !== null ? entry.userOverride : !shouldExpand;
      if (entry.collapsed !== targetCollapsed) {
        entry.collapsed = targetCollapsed;
        this._applyCollapsedDom(entry);
        changed.push({ id: entry.id, collapsed: targetCollapsed });
      } else {
        this._applyCollapsedDom(entry);
      }
    }
    return changed;
  }
}

export function createStudioPanelRegistry() {
  return new StudioPanelRegistry();
}

export default {
  VALID_PANEL_SLOTS,
  StudioPanelRegistry,
  createStudioPanelRegistry,
};
