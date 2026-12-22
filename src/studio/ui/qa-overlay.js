/**
 * Fremion Browser Studio v2 — Live VisualAuditor Overlay & Inspector Summary
 *
 * Uses browser-safe `auditSceneGeometry(stage, { frame })` + `auditCanvasPixels(canvas, frameGeo)`
 * from `/src/index.js`. Zero external URLs, zero legacy system serif fallbacks, zero Math.random/Date.now.
 */

import {
  auditSceneGeometry,
  auditCanvasPixels,
  LAYOUT,
} from '/src/index.js';

function nfc(val) {
  if (val === undefined || val === null) return '';
  return String(val).normalize('NFC');
}

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

/**
 * Execute Pass 1 geometry + Pass 2 browser pixel audit on the live evaluated stage & canvas.
 */
export function runLiveQaAudit(stage, canvas, frame) {
  const geo = auditSceneGeometry(stage, { frame });
  const frameGeo = geo.geometryPerFrame[0] ?? null;

  let pixel = null;
  let pixelStatus = 'ok';
  try {
    pixel = auditCanvasPixels(canvas, frameGeo, { frame });
  } catch (err) {
    if (err?.name === 'SecurityError' || /tainted|cross-origin/i.test(String(err?.message))) {
      pixelStatus = 'unavailable';
      pixel = {
        passed: true,
        edgeBleed: null,
        minContrast: null,
        violations: [],
        unavailableReason: err.name || 'SecurityError',
      };
    } else {
      throw err;
    }
  }

  const violations = [...geo.violations, ...(pixel?.violations ?? [])];
  const passed = violations.every((v) => v.severity !== 'error');

  return {
    passed,
    frame,
    geo,
    frameGeo,
    pixel,
    pixelStatus,
    violations,
    metrics: geo.metrics,
  };
}

function findNodeBounds(frameGeo, nodeId) {
  if (!frameGeo || !Array.isArray(frameGeo.nodes) || !nodeId) return null;
  const match = frameGeo.nodes.find((n) => n.id === nodeId);
  return match?.screenBounds ?? null;
}

/**
 * Render live safe-margin bounds, violation boxes, pairwise overlap fills, and contrast labels
 * onto `#qa-overlay` (1920x1080 canvas stacked inside `#stage-scale-box`).
 */
export function drawVisualAuditOverlay(overlayCanvas, auditResult) {
  if (!overlayCanvas) return;
  const ctx = overlayCanvas.getContext('2d');
  if (!ctx) return;

  const W = overlayCanvas.width || LAYOUT.width;
  const H = overlayCanvas.height || LAYOUT.height;
  ctx.clearRect(0, 0, W, H);
  if (!auditResult) return;

  const frameGeo = auditResult.frameGeo;
  const safeX = LAYOUT.safeX;
  const safeY = LAYOUT.safeY;
  const maxBottom = frameGeo?.hasTimelineRuler ? H - LAYOUT.rulerHeight : H - safeY;

  // 1. Safe-margin guide box (#EAB308 dashed)
  ctx.save();
  ctx.strokeStyle = 'rgba(234, 179, 8, 0.72)';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 8]);
  ctx.strokeRect(safeX, safeY, W - safeX * 2, maxBottom - safeY);
  ctx.restore();

  // 2. Violation overlays
  for (const v of auditResult.violations || []) {
    const isErr = v.severity === 'error';
    const color = isErr ? '#F87171' : '#EAB308';
    const fill = isErr ? 'rgba(248, 113, 113, 0.22)' : 'rgba(234, 179, 8, 0.16)';

    if (v.rule === 'overlap' && v.details?.boxA && v.details?.boxB) {
      const a = v.details.boxA;
      const b = v.details.boxB;
      const ix1 = Math.max(a.x, b.x);
      const iy1 = Math.max(a.y, b.y);
      const ix2 = Math.min(a.x + a.width, b.x + b.width);
      const iy2 = Math.min(a.y + a.height, b.y + b.height);
      if (ix2 > ix1 && iy2 > iy1) {
        ctx.save();
        ctx.fillStyle = 'rgba(248, 113, 113, 0.34)';
        ctx.fillRect(ix1, iy1, ix2 - ix1, iy2 - iy1);
        ctx.strokeStyle = '#F87171';
        ctx.lineWidth = 3;
        ctx.strokeRect(ix1, iy1, ix2 - ix1, iy2 - iy1);
        ctx.restore();
      }
      drawViolationLabel(ctx, ix1, Math.max(24, iy1 - 6), `OVERLAP: ${(v.nodeIds || []).join(' × ')}`, '#F87171');
      continue;
    }

    const box = v.details?.bounds ?? findNodeBounds(frameGeo, v.nodeIds?.[0]);
    if (box && Number.isFinite(box.x) && Number.isFinite(box.y) && box.width > 0 && box.height > 0) {
      ctx.save();
      ctx.fillStyle = fill;
      ctx.fillRect(box.x, box.y, box.width, box.height);
      ctx.strokeStyle = color;
      ctx.lineWidth = isErr ? 3 : 2;
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.restore();

      const labelText = v.rule === 'contrast' && Number.isFinite(v.details?.ratio)
        ? `CONTRAST ${v.details.ratio.toFixed(2)}:1 < ${v.details.minRequired}`
        : `${v.rule.toUpperCase()} (${(v.nodeIds || []).join(', ')})`;
      drawViolationLabel(ctx, clamp(box.x, 8, W - 260), clamp(box.y - 6, 22, H - 8), labelText, color);
    }
  }
}

function drawViolationLabel(ctx, x, y, text, accentColor) {
  ctx.save();
  ctx.font = '600 16px "JetBrains Mono", Consolas, monospace';
  const padX = 8;
  const metrics = ctx.measureText(text);
  const w = Math.min(520, metrics.width + padX * 2);
  const h = 24;
  ctx.fillStyle = 'rgba(6, 6, 8, 0.9)';
  ctx.fillRect(x, y - h + 4, w, h);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y - h + 4, w, h);
  ctx.fillStyle = accentColor;
  ctx.fillText(text, x + padX, y - 2);
  ctx.restore();
}

/**
 * Render `#qa-summary` inspector panel (PASS/FAIL badge, negative space %, active accents, violations).
 */
export function renderQaSummary(container, auditResult, enabled, opts = {}) {
  if (!container) return;
  container.textContent = '';

  if (!enabled || !auditResult) {
    const idle = document.createElement('div');
    idle.className = 'fm-qa-idle';
    idle.textContent = String(opts.offLabel || 'QA Audit off').normalize('NFC');
    container.appendChild(idle);
    return;
  }

  const headerRow = document.createElement('div');
  headerRow.className = 'fm-qa-header-row';

  const badge = document.createElement('span');
  badge.className = `fm-qa-badge ${auditResult.passed ? 'is-pass' : 'is-fail'}`;
  badge.textContent = auditResult.passed ? 'PASS' : 'FAIL';
  headerRow.appendChild(badge);

  const negRatio = auditResult.frameGeo?.negativeSpaceRatio ?? auditResult.metrics?.minNegativeSpaceRatio ?? 1;
  const negSpan = document.createElement('span');
  negSpan.className = 'fm-qa-metric';
  negSpan.textContent = `Neg space: ${(negRatio * 100).toFixed(1)}%`;
  headerRow.appendChild(negSpan);

  container.appendChild(headerRow);

  // Accent swatches row
  const accents = auditResult.frameGeo?.accents ?? [];
  const accentRow = document.createElement('div');
  accentRow.className = 'fm-qa-accent-row';
  const accentLabel = document.createElement('span');
  accentLabel.textContent = `Accents: ${accents.length}/2`;
  accentRow.appendChild(accentLabel);
  for (const hex of accents) {
    const sw = document.createElement('span');
    sw.className = 'fm-qa-swatch';
    sw.style.backgroundColor = hex;
    sw.title = hex;
    accentRow.appendChild(sw);
  }
  container.appendChild(accentRow);

  // Pixel audit & contrast readout
  const pxRow = document.createElement('div');
  pxRow.className = 'fm-qa-pixel-row';
  if (auditResult.pixelStatus === 'unavailable') {
    pxRow.textContent = 'pixelAudit: unavailable';
  } else {
    const minC = auditResult.pixel?.minContrast;
    const cStr = Number.isFinite(minC) ? `${minC.toFixed(2)}:1` : 'n/a';
    pxRow.textContent = `Min contrast: ${cStr} · Violations: ${auditResult.violations.length}`;
  }
  container.appendChild(pxRow);

  // Violation list
  if (auditResult.violations.length > 0) {
    const list = document.createElement('div');
    list.className = 'fm-qa-violations';
    for (const v of auditResult.violations.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = `fm-qa-violation is-${v.severity}`;
      const nodes = (v.nodeIds || []).map((id) => nfc(id)).join(', ');
      row.textContent = `[${v.severity}] ${v.rule}${nodes ? `: ${nodes}` : ''}`;
      list.appendChild(row);
    }
    container.appendChild(list);
  }
}

/**
 * Render server-side 4-Auditor QA report (`POST /api/audit`) into `#qa-full-report`
 * using strictly XSS-safe DOM APIs (`createElement` + `textContent`).
 */
export function renderFullAuditReport(container, report) {
  if (!container) return;
  container.textContent = '';
  if (!report) return;

  if (report.loading) {
    const loadingEl = document.createElement('div');
    loadingEl.className = 'fm-qa-idle';
    loadingEl.textContent = 'Running 4-Auditor QA (Visual · Audio · Sim · Asset)…';
    container.appendChild(loadingEl);
    return;
  }

  if (report.error) {
    const errEl = document.createElement('div');
    errEl.className = 'fm-qa-violation is-error';
    errEl.textContent = nfc(report.error);
    container.appendChild(errEl);
    return;
  }

  const head = document.createElement('div');
  head.className = 'fm-qa-header-row';
  const badge = document.createElement('span');
  badge.className = `fm-qa-badge ${report.passed ? 'is-pass' : 'is-fail'}`;
  badge.textContent = report.passed ? '4/4 PASS' : 'QA FAIL';
  head.appendChild(badge);

  const counts = document.createElement('span');
  counts.className = 'fm-qa-metric';
  const errs = report.summary?.totalErrors ?? 0;
  const warns = report.summary?.totalWarnings ?? 0;
  counts.textContent = `${errs} err · ${warns} warn`;
  head.appendChild(counts);
  container.appendChild(head);

  const grid = document.createElement('div');
  grid.className = 'fm-qa-auditor-grid';
  const defs = [
    ['visual', 'Visual'],
    ['audio', 'Audio'],
    ['sim', 'Sim'],
    ['asset', 'Asset'],
  ];
  const allIssues = [];
  for (const [key, label] of defs) {
    const aud = report.auditors?.[key];
    const ok = Boolean(aud?.passed);
    const eCnt = aud?.errors?.length ?? 0;
    const wCnt = aud?.warnings?.length ?? 0;
    const pill = document.createElement('div');
    pill.className = `fm-qa-auditor-pill ${ok ? 'is-pass' : 'is-fail'}`;
    pill.dataset.auditor = key;
    pill.dataset.passed = String(ok);
    pill.textContent = `${label}: ${ok ? 'PASS' : `${eCnt}E`}${wCnt > 0 ? ` ${wCnt}W` : ''}`;
    grid.appendChild(pill);

    for (const err of (aud?.errors || []).slice(0, 3)) {
      allIssues.push({
        severity: 'error',
        text: `[${label}] ${nfc(err.rule || 'error')}${err.message ? `: ${nfc(err.message)}` : ''}`,
      });
    }
    for (const warn of (aud?.warnings || []).slice(0, 2)) {
      allIssues.push({
        severity: 'warning',
        text: `[${label}] ${nfc(warn.rule || 'warn')}${warn.message ? `: ${nfc(warn.message)}` : ''}`,
      });
    }
  }
  container.appendChild(grid);

  if (allIssues.length > 0) {
    const list = document.createElement('div');
    list.className = 'fm-qa-violations';
    for (const item of allIssues.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = `fm-qa-violation is-${item.severity}`;
      row.textContent = item.text;
      list.appendChild(row);
    }
    container.appendChild(list);
  }
}

export default {
  runLiveQaAudit,
  drawVisualAuditOverlay,
  renderQaSummary,
  renderFullAuditReport,
};
