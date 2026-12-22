/**
 * Fremion Browser Studio v7 — Keyboard-First Command Palette (Ctrl+K / Cmd+K)
 *
 * Pure browser ESM, zero external URLs, zero Math.random/Date.now, zero legacy serif fonts.
 * Accessible dialog with focus trap, roving arrow selection, and
 * Vietnamese-diacritic-insensitive fuzzy/substring matching.
 */

import { t, tIn, normalizeNfc } from '/i18n.js';

export function foldVietnamese(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, (ch) => (ch === 'đ' ? 'd' : 'D'))
    .toLowerCase();
}

export function scoreFuzzyMatch(queryRaw, targetRaw) {
  const q = foldVietnamese(queryRaw).trim();
  if (!q) return 1;
  const target = foldVietnamese(targetRaw);
  if (!target) return 0;

  if (target === q) return 1000;
  if (target.startsWith(q)) return 800 - Math.min(200, target.length - q.length);

  const subIdx = target.indexOf(q);
  if (subIdx !== -1) {
    const atWordBoundary = subIdx === 0 || /[\s·:/_-]/.test(target[subIdx - 1]);
    return (atWordBoundary ? 600 : 420) - Math.min(180, subIdx);
  }

  // Multi-token check: every whitespace-separated token must be a contiguous substring
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    let tokenScore = 0;
    let searchFrom = 0;
    for (const tok of tokens) {
      const idx = target.indexOf(tok, searchFrom);
      const anyIdx = idx !== -1 ? idx : target.indexOf(tok);
      if (anyIdx === -1) return 0;
      const atBoundary = anyIdx === 0 || /[\s·:/_-]/.test(target[anyIdx - 1]);
      tokenScore += atBoundary ? 160 : 100;
      if (idx !== -1) {
        tokenScore += 40;
        searchFrom = idx + tok.length;
      }
    }
    return Math.min(580, 180 + tokenScore - Math.min(120, target.length));
  }

  // Single-token fallback: strict acronym / word-start subsequence only
  // (prevents sparse false positives like "xuat" matching unrelated multi-word labels)
  const words = target.split(/[\s·:/_-]+/).filter(Boolean);
  let qi = 0;
  let wi = 0;
  let matchedAtStart = 0;
  while (wi < words.length && qi < q.length) {
    if (words[wi][0] === q[qi]) {
      qi += 1;
      matchedAtStart += 1;
    }
    wi += 1;
  }
  if (qi === q.length && q.length >= 2 && matchedAtStart === q.length) {
    return Math.max(120, 260 - Math.min(120, target.length));
  }
  return 0;
}

export class CommandPaletteController {
  constructor(opts = {}) {
    this.getCommands = opts.getCommands ?? (() => []);
    this.onExecute = opts.onExecute ?? (() => {});
    this.onError = typeof opts.onError === 'function' ? opts.onError : null;
    this.isOpen = false;
    this._activeIndex = 0;
    this._filtered = [];
    this._prevFocus = null;
    this._ac = new AbortController();

    this._buildDom();
    this._bindEvents();
  }

  _buildDom() {
    this.backdrop = document.createElement('div');
    this.backdrop.id = 'command-palette-overlay';
    this.backdrop.className = 'fm-palette-backdrop';
    this.backdrop.hidden = true;

    this.dialog = document.createElement('div');
    this.dialog.id = 'command-palette-dialog';
    this.dialog.className = 'fm-palette-dialog';
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', t('palette.ariaLabel'));

    const searchWrap = document.createElement('div');
    searchWrap.className = 'fm-palette-search-wrap';

    const svgNs = document.getElementById('stage-gizmo-overlay')?.namespaceURI
      || document.getElementById('curve-editor-svg')?.namespaceURI
      || null;
    const makeSvgEl = (tag) => (svgNs ? document.createElementNS(svgNs, tag) : document.createElement(tag));

    const icon = makeSvgEl('svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('width', '14');
    icon.setAttribute('height', '14');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('fm-palette-search-icon');
    const circle = makeSvgEl('circle');
    circle.setAttribute('cx', '7');
    circle.setAttribute('cy', '7');
    circle.setAttribute('r', '4.75');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.5');
    const stem = makeSvgEl('line');
    stem.setAttribute('x1', '10.6');
    stem.setAttribute('y1', '10.6');
    stem.setAttribute('x2', '14');
    stem.setAttribute('y2', '14');
    stem.setAttribute('stroke', 'currentColor');
    stem.setAttribute('stroke-width', '1.5');
    stem.setAttribute('stroke-linecap', 'round');
    icon.appendChild(circle);
    icon.appendChild(stem);

    this.input = document.createElement('input');
    this.input.id = 'command-palette-input';
    this.input.type = 'text';
    this.input.className = 'fm-palette-input';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.setAttribute('role', 'combobox');
    this.input.setAttribute('aria-expanded', 'true');
    this.input.setAttribute('aria-controls', 'command-palette-list');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.placeholder = t('palette.placeholder');

    const escKbd = document.createElement('kbd');
    escKbd.className = 'fm-kbd';
    escKbd.textContent = 'Esc';

    searchWrap.appendChild(icon);
    searchWrap.appendChild(this.input);
    searchWrap.appendChild(escKbd);

    this.list = document.createElement('div');
    this.list.id = 'command-palette-list';
    this.list.className = 'fm-palette-list';
    this.list.setAttribute('role', 'listbox');

    this.footer = document.createElement('div');
    this.footer.className = 'fm-palette-footer';
    this.footer.textContent = t('palette.hint');

    this.dialog.appendChild(searchWrap);
    this.dialog.appendChild(this.list);
    this.dialog.appendChild(this.footer);
    this.backdrop.appendChild(this.dialog);
    document.body.appendChild(this.backdrop);
  }

  _bindEvents() {
    const sig = { signal: this._ac.signal };

    this.backdrop.addEventListener('pointerdown', (ev) => {
      if (ev.target === this.backdrop) {
        ev.preventDefault();
        this.close();
      }
    }, sig);

    window.addEventListener('keydown', (ev) => {
      if (!this.isOpen) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close();
      }
    }, sig);

    this.input.addEventListener('input', () => {
      this._activeIndex = 0;
      this.refresh();
    }, sig);

    this.dialog.addEventListener('keydown', (ev) => {
      if (!this.isOpen) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close();
        return;
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        this._moveSelection(1);
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        this._moveSelection(-1);
        return;
      }
      if (ev.key === 'Enter') {
        ev.preventDefault();
        this._executeActive();
        return;
      }
      if (ev.key === 'Tab') {
        // Focus trap inside the palette dialog
        ev.preventDefault();
        this.input.focus();
      }
    }, sig);
  }

  refreshI18n() {
    this.dialog.setAttribute('aria-label', t('palette.ariaLabel'));
    this.input.placeholder = t('palette.placeholder');
    this.footer.textContent = t('palette.hint');
    if (this.isOpen) {
      this.refresh();
    }
  }

  open(initialQuery = '') {
    if (this.isOpen) return;
    const active = document.activeElement;
    this._prevFocus = (active instanceof Element && typeof active.focus === 'function')
      ? active
      : null;
    this.isOpen = true;
    this.backdrop.hidden = false;
    this.input.value = normalizeNfc(initialQuery);
    this._activeIndex = 0;
    this.refreshI18n();
    this.refresh();
    this.input.focus();
    this.input.select?.();
  }

  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdrop.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    const prev = this._prevFocus;
    this._prevFocus = null;

    let restored = false;
    if (restoreFocus && prev && prev.isConnected && typeof prev.focus === 'function') {
      try {
        prev.focus();
        restored = document.activeElement === prev;
      } catch {
        restored = false;
      }
    }
    if (!restored && this.dialog.contains(document.activeElement)) {
      try {
        document.activeElement.blur?.();
      } catch {
        // ignore
      }
    }
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  _moveSelection(delta) {
    if (this._filtered.length === 0) return;
    const len = this._filtered.length;
    this._activeIndex = ((this._activeIndex + delta) % len + len) % len;
    this._syncActiveItem();
  }

  _syncActiveItem() {
    const items = this.list.querySelectorAll('.fm-palette-item');
    let activeId = '';
    items.forEach((el, idx) => {
      const isAct = idx === this._activeIndex;
      el.classList.toggle('is-active', isAct);
      el.setAttribute('aria-selected', String(isAct));
      if (isAct) {
        activeId = el.id;
        el.scrollIntoView?.({ block: 'nearest' });
      }
    });
    if (activeId) {
      this.input.setAttribute('aria-activedescendant', activeId);
    } else {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  _executeActive() {
    const cmd = this._filtered[this._activeIndex];
    if (!cmd) return;
    const prevFocus = this._prevFocus;
    this.close({ restoreFocus: false });
    try {
      const res = cmd.run?.();
      this.onExecute(cmd);
      if (res && typeof res.catch === 'function') {
        res.catch((err) => {
          this.onError?.(cmd, err);
        });
      }
    } catch (err) {
      this.onError?.(cmd, err);
    }
    if (this.dialog.contains(document.activeElement)) {
      try {
        document.activeElement.blur?.();
      } catch {
        // ignore
      }
    }
    if (
      (document.activeElement === document.body || document.activeElement === document.documentElement)
      && prevFocus
      && prevFocus.isConnected
      && typeof prevFocus.focus === 'function'
    ) {
      try {
        prevFocus.focus();
      } catch {
        // ignore unfocusable element
      }
    }
  }

  refresh() {
    const rawList = Array.isArray(this.getCommands()) ? this.getCommands() : [];
    const query = this.input.value || '';
    const scored = [];

    for (let i = 0; i < rawList.length; i++) {
      const cmd = rawList[i];
      if (!cmd || cmd.hidden) continue;
      const label = normalizeNfc(cmd.label || '');
      const groupLabel = normalizeNfc(cmd.groupLabel || '');
      const keywords = normalizeNfc(cmd.keywords || '');
      const shortcut = normalizeNfc(cmd.shortcut || '');

      if (!query.trim()) {
        scored.push({ cmd, score: 1, index: i });
        continue;
      }

      const best = Math.max(
        scoreFuzzyMatch(query, label),
        scoreFuzzyMatch(query, `${label} ${keywords}`),
        scoreFuzzyMatch(query, `${groupLabel} ${label}`),
        shortcut ? scoreFuzzyMatch(query, shortcut) : 0,
      );
      if (best > 0) {
        scored.push({ cmd, score: best, index: i });
      }
    }

    if (query.trim()) {
      scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
    }

    this._filtered = scored.map((s) => s.cmd);
    if (this._activeIndex >= this._filtered.length) {
      this._activeIndex = 0;
    }

    this.list.textContent = '';
    if (this._filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fm-palette-empty';
      empty.textContent = t('palette.empty');
      this.list.appendChild(empty);
      this.input.setAttribute('aria-expanded', 'false');
      this.input.removeAttribute('aria-activedescendant');
      return;
    }
    this.input.setAttribute('aria-expanded', 'true');

    const frag = document.createDocumentFragment();
    let lastGroup = null;
    this._filtered.forEach((cmd, idx) => {
      const groupName = normalizeNfc(cmd.groupLabel || '');
      if (!query.trim() && groupName && groupName !== lastGroup) {
        lastGroup = groupName;
        const gh = document.createElement('div');
        gh.className = 'fm-palette-group';
        gh.textContent = groupName;
        frag.appendChild(gh);
      }

      const row = document.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.id = `fm-pal-opt-${idx}`;
      row.className = 'fm-palette-item';
      row.setAttribute('role', 'option');
      row.dataset.commandId = normalizeNfc(cmd.id || `cmd_${idx}`);
      if (idx === this._activeIndex) {
        row.classList.add('is-active');
        row.setAttribute('aria-selected', 'true');
      } else {
        row.setAttribute('aria-selected', 'false');
      }

      const left = document.createElement('span');
      left.className = 'fm-palette-item-main';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'fm-palette-item-label';
      titleSpan.textContent = normalizeNfc(cmd.label || '');
      left.appendChild(titleSpan);

      if (cmd.badge) {
        const badge = document.createElement('span');
        badge.className = 'fm-palette-item-badge';
        badge.textContent = normalizeNfc(cmd.badge);
        left.appendChild(badge);
      }

      row.appendChild(left);

      if (cmd.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'fm-kbd';
        kbd.textContent = normalizeNfc(cmd.shortcut);
        row.appendChild(kbd);
      }

      row.addEventListener('pointerenter', () => {
        this._activeIndex = idx;
        this._syncActiveItem();
      });

      row.addEventListener('click', () => {
        this._activeIndex = idx;
        this._executeActive();
      });

      frag.appendChild(row);
    });

    this.list.appendChild(frag);
    this._syncActiveItem();
  }

  dispose() {
    this.close({ restoreFocus: false });
    this._ac.abort();
    this.backdrop.remove();
  }
}

export function buildBilingualKeywords(key, extra = '') {
  return `${tIn('vi', key)} ${tIn('en', key)} ${extra}`.trim();
}

export default {
  CommandPaletteController,
  foldVietnamese,
  scoreFuzzyMatch,
  buildBilingualKeywords,
};
