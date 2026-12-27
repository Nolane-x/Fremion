/**
 * Fremion Studio — Automated 2-Pass Visual QA (Interface Contract 4)
 *
 * 100% browser-safe top-level exports (zero static Node builtin imports, deterministic).
 * - Pass 1 (`auditSceneGeometry`): World/Screen/#fm-math-layer geometry rules
 *   (clipping, safe-margin, overlap, negative-space, accent-budget).
 * - Pass 2 (`auditRenderedFrames`): Pure-JS PNG RGBA pixel audit
 *   (WCAG 2.1 contrast >= 4.5 text/math & >= 3.0 strokes/diagrams + 4px edge-bleed).
 * - End-to-End (`runVisualAudit`): Launches local Headless Chrome CDP (`--headless=new`),
 *   runs Pass 1 in real Chrome DOM (`#fm-stage` + `#fm-math-layer` + `RenderGate.waitForReady()`),
 *   captures keyframe PNGs (or extracts from `mp4Path` via ffmpeg), runs Pass 2, and guarantees
 *   zero Chrome process or temp-dir leaks.
 */

import { PALETTE, LAYOUT } from '../core/palette.js';
import { mulMatrix, transformPoint } from '../core/node.js';
import { isMultiCamera } from '../core/multi-camera.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const MONOCHROME_HEX = new Set([
  '#000000',
  '#020203',
  '#060608',
  '#101014',
  '#17171d',
  '#27272a',
  '#52525b',
  '#a1a1aa',
  '#f5f5f7',
  '#ffffff',
]);

const TEXT_CONTRAST_TYPES = new Set([
  'TextNode',
  'Text',
  'MathExpr',
  'Tex',
  'MathTex',
  'TransformMatchingMath',
  'MathDerivation',
  'DecimalNumber',
  'Variable',
  'Odometer',
  'CodeBlock',
  'Table',
  'MathTable',
  'Callout',
  'Underbrace',
  'AgentSim2D',
  'AlgoTrace',
  'NeuralNetViz',
  'LiveHistogram',
  'KdePlot',
  'StackedAreaSeries',
  'EditorialCallout',
  'LowerThird',
  'CitationBadge',
  'SourceWatermark',
  'SubtitleTrack',
  'MatrixNode',
  'NumberLine',
  'UnitInterval',
  'Angle',
  'BraceBetweenPoints',
  'MathGraph',
  'DiGraph',
  'SampleSpace',
  'SecantSlopeGroup',
]);

const SAFE_MARGIN_ERROR_TYPES = new Set([
  'TextNode',
  'Text',
  'MathExpr',
  'Tex',
  'MathTex',
  'TransformMatchingMath',
  'MathDerivation',
  'DecimalNumber',
  'Variable',
  'Odometer',
  'CodeBlock',
  'Axes',
  'NumberPlane',
  'PolarPlane',
  'LinearTransformGrid',
  'ComplexPlane',
  'MatrixNode',
  'Viewport3D',
  'Table',
  'MathTable',
  'Callout',
  'Underbrace',
  'PhysicsWorld2D',
  'AgentSim2D',
  'AlgoTrace',
  'NeuralNetViz',
  'LiveHistogram',
  'KdePlot',
  'StackedAreaSeries',
  'SpringRibbon',
  'MultiPlaneMedia',
  'EditorialCallout',
  'LowerThird',
  'CitationBadge',
  'SourceWatermark',
  'SubtitleTrack',
  'SvgIcon',
  'NumberLine',
  'UnitInterval',
  'MathGraph',
  'DiGraph',
  'FourierEpicycles',
  'SampleSpace',
  'BraceBetweenPoints',
  'Angle',
  'RightAngle',
  'Sector',
  'Annulus',
  'RegularPolygon',
  'StarPolygon',
  'DashedLine',
  'ArcBetweenPoints',
  'Polygon',
  'ConvexHull',
  'Circumcircle',
  'Incircle',
  'DistributionPlot',
  'BoxPlot',
  'ViolinPlot',
  'SecantSlopeGroup',
  'TaylorApproximation',
]);

const CONTAINER_ONLY_TYPES = new Set([
  'Group',
  'VGroup',
  'MarkupText',
  'BulletedList',
  'Title',
  'Paragraph',
  'RiemannGroup',
  'ShutterMotionBlur',
  'Stack',
  'FlexRow',
  'FlexCol',
  'AlwaysRedraw',
  'SvgMobject',
  'DistributionPlot',
  'BoxPlot',
  'ViolinPlot',
]);

const DOM_MATH_TYPES = new Set([
  'MathExpr',
  'Tex',
  'MathTex',
  'TransformMatchingMath',
  'MathDerivation',
]);

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function getNodeZlibSync() {
  if (!isNodeRuntime()) return null;
  if (typeof process.getBuiltinModule === 'function') {
    return process.getBuiltinModule('node:zlib') || null;
  }
  return null;
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError('Expected a Buffer, Uint8Array, or ArrayBuffer');
}

function readAscii(bytes, start, end) {
  let s = '';
  for (let i = start; i < end; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure-JS PNG RGBA decoder (supports 8-bit colorType 2 RGB and colorType 6 RGBA,
 * scanline filters 0..4 including Paeth, multi-IDAT chunks).
 */
export function parsePngBuffer(input, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const bytes = toUint8Array(input);
  if (bytes.length < 8) {
    throw new Error('Invalid PNG signature: buffer too short');
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature');
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let ihdr = null;
  const idatChunks = [];
  let totalIdatLen = 0;
  let sawIend = false;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = readAscii(bytes, offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    const chunkData = bytes.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (ihdr !== null || offset !== 8 || length !== 13) {
        throw new Error(`Invalid IHDR chunk at offset ${offset} (length=${length})`);
      }
      const chunkView = new DataView(chunkData.buffer, chunkData.byteOffset, chunkData.byteLength);
      ihdr = {
        width: chunkView.getUint32(0, false),
        height: chunkView.getUint32(4, false),
        bitDepth: chunkData[8],
        colorType: chunkData[9],
        compression: chunkData[10],
        filter: chunkData[11],
        interlace: chunkData[12],
      };
    } else if (type === 'IDAT') {
      if (!ihdr) {
        throw new Error('IDAT appeared before IHDR');
      }
      idatChunks.push(chunkData);
      totalIdatLen += chunkData.length;
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!ihdr) throw new Error('PNG missing IHDR chunk');
  if (!sawIend) throw new Error('PNG missing IEND chunk');
  if (ihdr.width === 0 || ihdr.height === 0) {
    throw new Error(`Invalid PNG dimensions: ${ihdr.width}x${ihdr.height}`);
  }
  if (ihdr.bitDepth !== 8) {
    throw new Error(`Unsupported PNG bitDepth=${ihdr.bitDepth} (expected 8)`);
  }
  if (ihdr.colorType !== 2 && ihdr.colorType !== 6) {
    throw new Error(`Unsupported PNG colorType=${ihdr.colorType} (expected 2 RGB or 6 RGBA)`);
  }
  if (ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) {
    throw new Error(
      `Unsupported PNG encoding flags (compression=${ihdr.compression}, filter=${ihdr.filter}, interlace=${ihdr.interlace})`,
    );
  }
  if (idatChunks.length === 0) {
    throw new Error('PNG missing IDAT image data');
  }

  const compressed = new Uint8Array(totalIdatLen);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }

  const inflateSync = opts.inflateSync || getNodeZlibSync()?.inflateSync;
  if (typeof inflateSync !== 'function') {
    throw new Error('zlib.inflateSync is unavailable in this environment; use async auditRenderedFrames');
  }
  const inflatedRaw = inflateSync(compressed);
  const inflated = inflatedRaw instanceof Uint8Array ? inflatedRaw : new Uint8Array(inflatedRaw);

  const { width, height, bitDepth, colorType } = ihdr;
  const bpp = colorType === 6 ? 4 : 3;
  const rowStride = width * bpp;
  const expectedMinLen = height * (1 + rowStride);
  if (inflated.length < expectedMinLen) {
    throw new Error(`Inflated PNG payload too short: got ${inflated.length}, expected >= ${expectedMinLen}`);
  }

  const rawBytes = new Uint8Array(height * rowStride);
  for (let y = 0; y < height; y++) {
    const srcRowStart = y * (1 + rowStride);
    const filterType = inflated[srcRowStart];
    const dstRowStart = y * rowStride;
    const prevRowStart = (y - 1) * rowStride;

    for (let i = 0; i < rowStride; i++) {
      const x = inflated[srcRowStart + 1 + i];
      const left = i >= bpp ? rawBytes[dstRowStart + i - bpp] : 0;
      const up = y > 0 ? rawBytes[prevRowStart + i] : 0;
      const upLeft = y > 0 && i >= bpp ? rawBytes[prevRowStart + i - bpp] : 0;

      let recon;
      if (filterType === 0) recon = x;
      else if (filterType === 1) recon = (x + left) & 0xff;
      else if (filterType === 2) recon = (x + up) & 0xff;
      else if (filterType === 3) recon = (x + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) recon = (x + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter type ${filterType} at row ${y}`);

      rawBytes[dstRowStart + i] = recon;
    }
  }

  let rgbaBuffer;
  if (colorType === 6) {
    rgbaBuffer = typeof Buffer !== 'undefined' ? Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength) : rawBytes;
  } else {
    const out = typeof Buffer !== 'undefined' ? Buffer.allocUnsafe(width * height * 4) : new Uint8Array(width * height * 4);
    const totalPixels = width * height;
    for (let p = 0; p < totalPixels; p++) {
      const s = p * 3;
      const d = p * 4;
      out[d] = rawBytes[s];
      out[d + 1] = rawBytes[s + 1];
      out[d + 2] = rawBytes[s + 2];
      out[d + 3] = 255;
    }
    rgbaBuffer = out;
  }

  return { width, height, bitDepth, colorType, rgbaBuffer };
}

function parseColorToRgba(color) {
  if (Array.isArray(color)) {
    return [
      Number(color[0] ?? 0),
      Number(color[1] ?? 0),
      Number(color[2] ?? 0),
      color.length >= 4 ? Number(color[3]) : 255,
    ];
  }
  if (color && typeof color === 'object' && 'r' in color && 'g' in color && 'b' in color) {
    return [
      Number(color.r),
      Number(color.g),
      Number(color.b),
      color.a !== undefined ? Number(color.a) : 255,
    ];
  }
  if (typeof color === 'string') {
    const s = color.trim();
    if (s.toLowerCase() === 'transparent') return [0, 0, 0, 0];
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
          return [r, g, b, a];
        }
      }
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
          return [r, g, b, a];
        }
      }
    }
    const rgbMatch = s.match(/^rgba?\(\s*([^)]+)\s*\)$/i);
    if (rgbMatch) {
      const parts = rgbMatch[1].split(',').map((p) => Number(p.trim()));
      if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
        const alpha = parts.length >= 4 && Number.isFinite(parts[3])
          ? (parts[3] <= 1 ? Math.round(parts[3] * 255) : parts[3])
          : 255;
        return [parts[0], parts[1], parts[2], alpha];
      }
    }
  }
  return null;
}

function normalizeRgbaOrThrow(color) {
  const parsed = parseColorToRgba(color);
  if (!parsed) {
    throw new TypeError(`Unsupported color format: ${JSON.stringify(color)}`);
  }
  return parsed;
}

function compositeOver(fg, bg) {
  const af = clamp(fg[3] / 255, 0, 1);
  return [
    fg[0] * af + bg[0] * (1 - af),
    fg[1] * af + bg[1] * (1 - af),
    fg[2] * af + bg[2] * (1 - af),
    255,
  ];
}

function srgbChannelToLinear(c255) {
  const s = clamp(c255 / 255, 0, 1);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb) {
  const r = srgbChannelToLinear(rgb[0]);
  const g = srgbChannelToLinear(rgb[1]);
  const b = srgbChannelToLinear(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2.1 contrast ratio between foreground and background RGBA colors.
 */
export function computeContrastRatio(fgRgba, bgRgba) {
  const rawBg = normalizeRgbaOrThrow(fgRgba === undefined ? null : bgRgba);
  const rawFg = normalizeRgbaOrThrow(fgRgba);

  const bgOpaque = rawBg[3] < 255 ? compositeOver(rawBg, [0, 0, 0, 255]) : rawBg;
  const fgEffective = rawFg[3] < 255 ? compositeOver(rawFg, bgOpaque) : rawFg;

  const l1 = relativeLuminance(fgEffective);
  const l2 = relativeLuminance(bgOpaque);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function toHex6(r, g, b) {
  const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Normalize a color string to chromatic `#rrggbb` or return null if monochrome/transparent.
 */
function normalizeChromaticColor(color) {
  if (!color || typeof color !== 'string') return null;
  const rgba = parseColorToRgba(color);
  if (!rgba) return null;
  const [r, g, b, a] = rgba;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || a <= 12) {
    return null;
  }
  const hex = toHex6(r, g, b);
  if (MONOCHROME_HEX.has(hex)) return null;
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread <= 16) return null;
  return hex;
}

function collectNodeChromaticColors(node) {
  const colors = new Set();
  const add = (c) => {
    if (
      c
      && typeof c === 'object'
      && !Array.isArray(c)
      && (c.__fmGradient === 'linear' || c.__fmGradient === 'radial')
      && Array.isArray(c.stops)
    ) {
      for (const stop of c.stops) {
        if (stop && typeof stop === 'object') {
          add(stop.color);
        }
      }
      return;
    }
    const norm = normalizeChromaticColor(c);
    if (norm) colors.add(norm);
  };

  const type = node.type || node.constructor?.name || 'Node';

  if (type === 'TextNode' || type === 'Text') {
    if ((node.fillOpacity ?? 1) > 0) add(node.fill ?? node.color);
    if ((node.strokeWidth ?? 0) > 0 && (node.strokeOpacity ?? 1) > 0) add(node.strokeColor ?? node.stroke);
    const resolvedSpans = typeof node.getResolvedSpans === 'function'
      ? node.getResolvedSpans()
      : (Array.isArray(node.spans) ? node.spans : null);
    if (Array.isArray(resolvedSpans)) {
      for (const sp of resolvedSpans) {
        if (!sp || typeof sp !== 'object') continue;
        if (typeof sp.text === 'string' && sp.text.length === 0) continue;
        add(sp.color);
        add(sp.bg);
      }
    }
  } else if (type === 'MathExpr' || type === 'Tex' || type === 'MathTex') {
    add(node.color);
    if (node.partColors && typeof node.partColors === 'object') {
      for (const c of Object.values(node.partColors)) {
        add(c);
      }
    }
    if (node.partStyles && typeof node.partStyles === 'object') {
      for (const st of Object.values(node.partStyles)) {
        if (st && typeof st === 'object') {
          add(st.color);
          add(st.backgroundColor);
        }
      }
    }
  } else if (
    type === 'CircumscribeRing'
    || type === 'FlashBurst'
    || type === 'FocusRing'
    || type === 'BroadcastRipple'
  ) {
    add(node.color);
  } else if (
    type === 'VectorPath'
    || type === 'VMobject'
    || type === 'Circle'
    || type === 'Square'
    || type === 'Rectangle'
    || type === 'RoundedRectangle'
    || type === 'Dot'
    || type === 'Line'
    || type === 'Arrow'
    || type === 'DoubleArrow'
  ) {
    if ((node.strokeWidth ?? 1) > 0 && (node.strokeOpacity ?? 1) > 0.05) add(node.stroke);
    if (node.fill && (node.fillOpacity ?? 1) > 0.05) add(node.fill);
  } else if (type === 'HighlightBox') {
    add(node.color ?? node.strokeColor);
    if (node.fill && (node.fillOpacity ?? 1) > 0) add(node.fill);
    if (node.glowColor) add(node.glowColor);
  } else if (type === 'Underbrace') {
    add(node.color ?? node.strokeColor);
    if (node.labelColor) add(node.labelColor);
  } else if (type === 'VectorArrow') {
    add(node.color ?? node.strokeColor);
    if (node.labelColor) add(node.labelColor);
  } else if (type === 'CrossOut') {
    add(node.color ?? node.strokeColor);
  } else if (type === 'Callout') {
    add(node.color);
    add(node.lineColor);
    if ((node.dotRadius ?? 0) > 0) add(node.dotColor);
  } else if (type === 'Axes' || type === 'NumberPlane' || type === 'ComplexPlane') {
    add(node.axisColor);
    add(node.tickColor);
    add(node.labelColor);
    const hasWarp = type === 'ComplexPlane' && node.complexMapFn != null && Math.abs(node.mapProgress ?? 0) > 1e-9;
    const gridActive = hasWarp ? (node.showBackgroundGrid ?? true) : node.showGrid;
    if (gridActive) {
      add(node.gridColor);
      add(node.minorGridColor);
    }
    if (type === 'ComplexPlane') {
      if (node.showPolarGrid) add(node.polarGridColor);
      if (hasWarp) {
        add(node.transformedGridColor);
        if (node.transformedImagGridColor) add(node.transformedImagGridColor);
      }
    }
  } else if (type === 'Viewport3D') {
    add(node.backgroundColor);
    if ((node.borderWidth ?? 0) > 0) add(node.borderColor);
    if (Array.isArray(node.objects3d)) {
      for (const obj of node.objects3d) {
        if (!obj || obj.visible === false || (obj.opacity ?? 1) <= 0.05) continue;
        const oType = obj.constructor?.name || obj.type || '';
        if (oType === 'ThreeDAxes') {
          add(obj.axisColor);
          if (obj.showGridXY) add(obj.gridColor);
          if (obj.showAxisLabels) add(obj.labelColor);
        } else if (oType === 'Vector3D' || oType === 'Arrow3D') {
          if ((obj.progress ?? 1) > 1e-4) {
            add(obj.color);
            if (obj.label) add(obj.labelColor ?? obj.color);
          }
        } else if (oType === 'Plane3D') {
          add(obj.fill);
          if ((obj.strokeWidth ?? 0) > 0) add(obj.stroke);
          if (obj.showNormal) add(obj.normalColor);
        } else if (oType === 'TangentPlane3D') {
          add(obj.fill);
          if ((obj.strokeWidth ?? 0) > 0) add(obj.stroke);
          if (obj.showNormal) add(obj.normalColor);
          if (obj.showContactDot) add(obj.dotColor);
        } else if (oType === 'LinearTransform3D') {
          if (obj.showBasisVectors !== false) {
            add(obj.basisIColor);
            add(obj.basisJColor);
            add(obj.basisKColor);
          }
          if (obj.showUnitCube !== false) {
            const det = typeof obj.getDeterminant === 'function' ? obj.getDeterminant() : 1;
            if (det >= 0) {
              add(obj.cubePositiveFill);
              add(obj.cubePositiveStroke);
            } else {
              add(obj.cubeNegativeFill);
              add(obj.cubeNegativeStroke);
            }
          }
          if (obj.showReferenceCube !== false) add(obj.referenceCubeColor);
          if (obj.showGridLattice !== false) add(obj.latticeColor);
          if (Array.isArray(obj.vectors)) {
            for (const v of obj.vectors) add(v?.color);
          }
        } else if (oType === 'ParametricSurface3D') {
          if ((obj.progress ?? 1) > 1e-4) {
            if (obj.shading !== 'wireframe' && (obj.fillOpacity ?? 0.78) > 0.05) {
              if (obj.colorMode === 'height') {
                add(obj.lowColor);
                add(obj.midColor);
                add(obj.highColor);
              } else if (obj.colorMode === 'solid') {
                add(obj.color);
              }
            }
            if (obj.shading === 'wireframe') {
              if (obj.colorMode === 'solid') {
                add(obj.color);
              }
            } else if (obj.showWireframe && (obj.wireframeWidth ?? 0.75) > 0) {
              add(obj.wireframeColor);
            }
          }
        } else if (oType === 'ParametricCurve3D') {
          if ((obj.progress ?? 1) > 1e-4 && (obj.strokeWidth ?? 3) > 0) {
            add(obj.stroke);
          }
        } else if (oType === 'Polyhedron3D') {
          if ((obj.fillOpacity ?? 0.85) > 0.05) {
            const hasPent = Boolean(obj.pentagonFill)
              && (typeof obj.hasPentagonFaces !== 'function' || obj.hasPentagonFaces());
            const hasNonPent = typeof obj.hasNonPentagonFaces === 'function'
              ? obj.hasNonPentagonFaces()
              : (Array.isArray(obj._faces) ? obj._faces.some((f) => f.length !== 5) : true);
            if (!obj.pentagonFill || hasNonPent) {
              add(obj.fill);
            }
            if (hasPent) {
              add(obj.pentagonFill);
            }
          }
          if ((obj.strokeWidth ?? 1.4) > 0) add(obj.stroke);
          if (obj.showVertices) add(obj.vertexColor);
        } else if (oType === 'Mesh3D') {
          const mat = obj.material;
          const combinedOp = (obj.opacity ?? 1) * (mat?.opacity ?? 1);
          if (mat && typeof mat === 'object' && combinedOp > 0.05) {
            if (mat.shader === 'wireframe') {
              if ((mat.wireframeWidth ?? 1) > 0) add(mat.wireframeColor);
            } else {
              add(mat.color);
              if (mat.texture) add(mat.secondaryColor);
              if (mat.emissive) add(mat.emissive);
              if (mat.shader === 'fresnel') add(mat.fresnelColor);
              if (mat.showEdges && (mat.edgeWidth ?? 0.8) > 0) {
                add(mat.edgeColor ?? mat.wireframeColor);
              }
            }
          }
        } else if (oType === 'CharacterRig3D') {
          add(obj.stroke);
          const normFill = typeof obj.fill === 'string' ? obj.fill.trim().toLowerCase() : '';
          if (normFill && normFill !== 'none' && normFill !== 'transparent') add(obj.fill);
          if (obj.showAccentBand) add(obj.accentColor);
          if (obj.showExpression !== false && obj.expressionColor) add(obj.expressionColor);
        } else {
          for (const key of ['color', 'stroke', 'fill', 'normalColor']) {
            if (typeof obj[key] === 'string') add(obj[key]);
          }
        }
      }
    }
  } else if (type === 'Iso3D') {
    if ((node.strokeWidth ?? 1.75) > 0 || node.shadingMode === 'wireframe') {
      add(node.stroke);
      add(node.rimColor);
    }
    if (node.fill && node.shadingMode !== 'wireframe') add(node.fill);
    if (node.showSlice) {
      if (node.showSlicePlane !== false && (node.sliceWidth ?? 2.2) > 0) {
        add(node.sliceColor);
      }
      if (node.sliceFill) add(node.sliceFill);
      if ((node.sliceCurveWidth ?? 2.6) > 0) {
        add(node.sliceCurveColor);
      }
    }
    if (Array.isArray(node.slicePlanes)) {
      for (const sp of node.slicePlanes) {
        if (!sp || sp.visible === false) continue;
        const showPlane = sp.showSlicePlane ?? sp.showPlane ?? true;
        const planeW = sp.sliceWidth ?? sp.lineWidth ?? node.sliceWidth ?? 2.2;
        const curveW = sp.sliceCurveWidth ?? node.sliceCurveWidth ?? 2.6;
        if (showPlane && planeW > 0) {
          add(sp.sliceColor);
          add(sp.color);
        }
        if (showPlane || curveW > 0) {
          add(sp.sliceFill);
          add(sp.fill);
        }
        if (curveW > 0) {
          add(sp.sliceCurveColor);
          add(sp.curveColor);
        }
      }
    }
    if (Array.isArray(node.intersections)) {
      for (const ix of node.intersections) {
        if (!ix || ix.visible === false) continue;
        const sw = ix.strokeWidth ?? node.sliceCurveWidth ?? 2.6;
        if (sw > 0) {
          add(ix.color);
          if (ix.depthOcclude !== false && (ix.hiddenOpacity ?? 0.28) > 0.05) {
            add(ix.hiddenColor);
          }
        }
      }
    }
    if (typeof node.getResolvedVectors === 'function') {
      for (const vec of node.getResolvedVectors()) {
        add(vec?.color);
        add(vec?.labelColor);
      }
    }
  } else if (type === 'Molecule2D') {
    add(node.color);
    add(node.bondColor);
    if (node.depthShading) {
      add(node.depthHighlightColor);
      add(node.depthBaseColor);
    }
    if (Array.isArray(node.orbitals) && node.orbitals.length > 0) {
      add(node.orbitalColor);
      add(node.orbitalNegColor);
      for (const orb of node.orbitals) {
        if (!orb) continue;
        add(orb.color);
        add(orb.positiveColor);
        add(orb.negativeColor);
      }
    }
    const arrows = Array.isArray(node.electronArrows) && node.electronArrows.length > 0
      ? node.electronArrows
      : (Array.isArray(node.curvedArrows) ? node.curvedArrows : null);
    if (arrows && arrows.length > 0) {
      add(node.arrowColor);
      for (const arr of arrows) {
        if (arr) add(arr.color);
      }
    }
    if (Array.isArray(node.resonanceBrackets) && node.resonanceBrackets.length > 0) {
      add(node.resonanceBracketColor);
      if (node.showResonanceArrows !== false) add(node.resonanceArrowColor);
      for (const br of node.resonanceBrackets) {
        if (!br) continue;
        add(br.color);
        add(br.arrowColor);
      }
    }
    if (Array.isArray(node.atoms)) {
      for (const atom of node.atoms) {
        if (!atom) continue;
        add(atom.color);
        if (atom.charge) add(node.chargeColor);
      }
    }
    if (Array.isArray(node.bonds)) {
      for (const bond of node.bonds) {
        if (bond) add(bond.color);
      }
    }
  } else if (type === 'VectorField2D') {
    add(node.color);
    if (node.showArrows !== false && (node.arrowStrokeWidth ?? 1.6) > 0) {
      add(node.arrowColor);
    }
    if (node.showStreamlines !== false && (node.streamStrokeWidth ?? 1.8) > 0) {
      add(node.streamColor);
    }
    if (node.backdropMode && node.backdropMode !== 'none' && !node.monochromeBackdrop) {
      add(node.positiveColor);
      add(node.negativeColor);
    }
    if (node.showParticleRibbons && (node.particleStrokeWidth ?? 1.6) > 0) {
      add(node.particleColor);
    }
    if (node.showEigenmodes && (node.eigenStrokeWidth ?? 2.2) > 0) {
      if (typeof node.computeEigenmodes === 'function') {
        const eig = node.computeEigenmodes();
        if (eig) {
          const vecs = Array.isArray(eig.eigenvectors) ? eig.eigenvectors : [];
          if (vecs.length === 0) {
            add(node.eigenNeutralColor);
          } else {
            for (const ev of vecs) {
              if (ev?.stability === 'unstable') add(node.eigenPosColor);
              else if (ev?.stability === 'stable') add(node.eigenNegColor);
              else add(node.eigenNeutralColor);
            }
          }
        }
      } else {
        add(node.eigenPosColor);
        add(node.eigenNegColor);
        add(node.eigenNeutralColor);
      }
    }
    if (node.showBorder) add(node.borderColor);
  } else if (type === 'WaveOptics') {
    add(node.waveColor);
    if (node.showWavefronts) add(node.envelopeColor);
    if (node.showIntensityPlot !== false) add(node.intensityColor);
    if (node.showPhasorClock !== false) {
      add(node.phasorResultColor);
      add(node.phasorPrimaryColor);
      add(node.phasorSecondaryColor);
    }
  } else if (type === 'DataSeries') {
    add(node.accentColor);
    add(node.secondaryColor);
    if (node.mode === 'candlestick' || node.mode === 'ohlc') {
      add(node.bullColor);
      add(node.bearColor);
    }
    if (node.mode === 'supply-demand') {
      add(node.negativeColor);
    }
    add(node.curveColor);
  } else if (type === 'GeoMap2D') {
    add(node.landStroke);
    add(node.borderColor);
    add(node.labelColor);
    const isCurvedProj = (
      node.projection === 'orthographic'
      || node.projection === 'naturalEarth'
      || node.projection === 'equalEarth'
    );
    if (isCurvedProj) {
      add(node.oceanFill);
      if ((node.rimWidth ?? 1.25) > 0) {
        add(node.rimColor);
      }
    }
    if (node.showScaleBar && typeof node.showScaleBar === 'object') {
      add(node.showScaleBar.color);
      add(node.showScaleBar.bgColor);
    }
    if (node.showCompassRose && typeof node.showCompassRose === 'object') {
      add(node.showCompassRose.color);
    }
    if (node.showGraticuleLabels && typeof node.showGraticuleLabels === 'object') {
      add(node.showGraticuleLabels.color);
    }
    const layerSet = Array.isArray(node.layers) && node.layers.length > 0
      ? new Set(node.layers.map((l) => String(l ?? '').normalize('NFC').toLowerCase()))
      : null;
    const rawFeatures = Array.isArray(node._features) ? node._features : [];
    const activeFeatures = layerSet
      ? rawFeatures.filter((f) => f && layerSet.has(String(f.layer ?? '').normalize('NFC').toLowerCase()))
      : rawFeatures.filter(Boolean);
    const hlSet = Array.isArray(node.highlightRegions) && node.highlightRegions.length > 0
      ? new Set(node.highlightRegions.map((s) => String(s ?? '').normalize('NFC').toLowerCase()))
      : null;
    const featLayer = (f) => String(f?.layer ?? '').normalize('NFC').toLowerCase();
    const isArchipelagoOrIsland = (f) => {
      const l = featLayer(f);
      return l === 'archipelago' || l === 'island';
    };
    const isHighlightedFeat = (f) => {
      if (!hlSet || !f) return false;
      const l = featLayer(f);
      const isSovereigntyChild = l === 'island' || l === 'archipelago';
      return Boolean(
        (f.id && hlSet.has(String(f.id).normalize('NFC').toLowerCase()))
        || (f.code && hlSet.has(String(f.code).normalize('NFC').toLowerCase()))
        || (f.name && hlSet.has(String(f.name).normalize('NFC').toLowerCase()))
        || (f.nameVi && hlSet.has(String(f.nameVi).normalize('NFC').toLowerCase()))
        || (isSovereigntyChild && f.parentCode && hlSet.has(String(f.parentCode).normalize('NFC').toLowerCase()))
        || (f.archipelago && hlSet.has(String(f.archipelago).normalize('NFC').toLowerCase()))
      );
    };
    let hasHighlightedArchipelago = false;
    let hasUnhighlightedArchipelago = false;
    for (const f of activeFeatures) {
      if (featLayer(f) === 'archipelago') {
        if (isHighlightedFeat(f)) hasHighlightedArchipelago = true;
        else hasUnhighlightedArchipelago = true;
      }
      if ((!layerSet || layerSet.has('archipelago')) && Array.isArray(f.archipelagos)) {
        const parentHl = isHighlightedFeat(f);
        for (const arch of f.archipelagos) {
          if (!arch) continue;
          const archHl = parentHl || isHighlightedFeat({
            id: arch.archipelago,
            code: arch.parentCode,
            parentCode: arch.parentCode,
            name: arch.name,
            nameVi: arch.nameVi,
            archipelago: arch.archipelago,
            layer: 'archipelago',
          });
          if (archHl) hasHighlightedArchipelago = true;
          else hasUnhighlightedArchipelago = true;
        }
      }
    }
    if (hlSet && (rawFeatures.length === 0 || activeFeatures.some((f) => isHighlightedFeat(f)) || hasHighlightedArchipelago)) {
      add(node.highlightStroke);
      add(node.highlightFill);
    }
    if (hasUnhighlightedArchipelago) {
      add(node.archipelagoStroke ?? node.landStroke);
    }
    if (activeFeatures.some((f) => !isArchipelagoOrIsland(f) && (f.lines || f.geometryType === 'LineString' || f.geometryType === 'MultiLineString') && !isHighlightedFeat(f))) {
      add(node.riverStroke);
    }
    if (activeFeatures.some((f) => !isArchipelagoOrIsland(f) && (f.points || f.geometryType === 'Point' || f.geometryType === 'MultiPoint') && !isHighlightedFeat(f))) {
      add(node.cityColor);
    }
    if (Array.isArray(node.routes)) {
      for (const r of node.routes) {
        add(r?.color ?? (r?.variant === 'secondary' ? node.secondaryRouteColor : node.routeColor));
      }
    }
    if (Array.isArray(node.markers)) {
      for (const m of node.markers) {
        if (!m) continue;
        add(m.color);
        if (m.highlight === true) {
          add(m.ringColor ?? PALETTE.accentAmber);
        }
      }
    }
    if (node.featureStyles && typeof node.featureStyles === 'object' && !Array.isArray(node.featureStyles)) {
      const featureKeySet = new Set();
      for (const f of activeFeatures) {
        if (f.id) featureKeySet.add(String(f.id).normalize('NFC').toLowerCase());
        if (f.code) featureKeySet.add(String(f.code).normalize('NFC').toLowerCase());
        if (f.name) featureKeySet.add(String(f.name).normalize('NFC').toLowerCase());
        if (f.nameVi) featureKeySet.add(String(f.nameVi).normalize('NFC').toLowerCase());
        if (f.archipelago) featureKeySet.add(String(f.archipelago).normalize('NFC').toLowerCase());
      }
      for (const [key, style] of Object.entries(node.featureStyles)) {
        if (!style || typeof style !== 'object') continue;
        if (style.opacity !== undefined && Number(style.opacity) <= 0.05) continue;
        const normKey = String(key).normalize('NFC').toLowerCase();
        if (rawFeatures.length === 0 || featureKeySet.has(normKey)) {
          add(style.fill);
          if (style.strokeWidth === undefined || Number(style.strokeWidth) !== 0) {
            add(style.stroke);
          }
        }
      }
    }
    if (Array.isArray(node.insets)) {
      for (const inset of node.insets) {
        if (!inset || typeof inset !== 'object' || inset.visible === false) continue;
        if ((inset.borderWidth ?? 1.2) > 0) {
          add(inset.borderColor);
        }
        if (inset.title) {
          add(inset.titleColor);
        }
        add(inset.bgColor);
        add(inset.archipelagoStroke);
        if (inset.connector && typeof inset.connector === 'object') {
          add(inset.connector.color);
        }
        if (inset.highlightStroke) {
          const insetHlList = Array.isArray(inset.highlightRegions) ? inset.highlightRegions : node.highlightRegions;
          const insetHlSet = Array.isArray(insetHlList) && insetHlList.length > 0
            ? new Set(insetHlList.map((s) => String(s ?? '').normalize('NFC').toLowerCase()))
            : null;
          const insetLayerSet = Array.isArray(inset.layers) && inset.layers.length > 0
            ? new Set(inset.layers.map((l) => String(l ?? '').normalize('NFC').toLowerCase()))
            : null;
          const insetSource = insetLayerSet
            ? rawFeatures.filter((f) => f && insetLayerSet.has(featLayer(f)))
            : activeFeatures;
          const hasInsetHighlight = Boolean(insetHlSet) && (
            rawFeatures.length === 0
            || insetSource.some((f) => {
              const l = featLayer(f);
              const isChild = l === 'island' || l === 'archipelago';
              return Boolean(
                (f.id && insetHlSet.has(String(f.id).normalize('NFC').toLowerCase()))
                || (f.code && insetHlSet.has(String(f.code).normalize('NFC').toLowerCase()))
                || (f.name && insetHlSet.has(String(f.name).normalize('NFC').toLowerCase()))
                || (f.nameVi && insetHlSet.has(String(f.nameVi).normalize('NFC').toLowerCase()))
                || (isChild && f.parentCode && insetHlSet.has(String(f.parentCode).normalize('NFC').toLowerCase()))
                || (f.archipelago && insetHlSet.has(String(f.archipelago).normalize('NFC').toLowerCase()))
              );
            })
          );
          const usedAsBorderFallback = !inset.borderColor && (inset.borderWidth ?? 1.2) > 0;
          const usedAsConnFallback = Boolean(inset.connector) && !inset.borderColor
            && !(typeof inset.connector === 'object' && inset.connector.color);
          if (hasInsetHighlight || usedAsBorderFallback || usedAsConnFallback) {
            add(inset.highlightStroke);
          }
        }
      }
    }
  } else if (type === 'SystemArchitecture') {
    add(node.activeColor);
    add(node.pulseColor);
    add(node.secondaryColor);
    if (node.mode === 'tape') add(node.headColor);
    if (Array.isArray(node.edges)) {
      for (const e of node.edges) {
        if (e) add(e.color);
      }
    }
    if (Array.isArray(node.packets)) {
      for (const p of node.packets) {
        if (p) add(p.color);
      }
    }
  } else if (type === 'StickCharacterRig') {
    add(node.stroke);
    if (node.showAccentBand) add(node.accentColor);
    if (node.showExpression !== false && node.expressionColor) add(node.expressionColor);
    if ((node.swingSmearConfig && node.swingSmearConfig.enabled !== false) || node.smearColor) {
      add(node.smearColor ?? node.swingSmearConfig?.color);
    }
  } else if (type === 'SpringRibbon') {
    add(node.color);
    if ((node.strokeWidth ?? 0) > 0) add(node.strokeColor);
  } else if (type === 'SwingSmear' || type === 'SmearWedge') {
    add(node.color);
    if ((node.strokeWidth ?? 0) > 0) add(node.strokeColor);
  } else if (type === 'FeatheredHalo') {
    add(node.color);
  } else if (type === 'MultiPlaneMedia') {
    const collectPlaneSubtree = (subNode, inheritedOpacity, seen = new WeakSet()) => {
      if (!subNode || subNode.visible === false || seen.has(subNode)) return;
      seen.add(subNode);
      const effOpacity = inheritedOpacity * clamp(subNode.opacity ?? 1, 0, 1);
      if (effOpacity <= 0.15) return;
      for (const hex of collectNodeChromaticColors(subNode)) {
        colors.add(hex);
      }
      if (Array.isArray(subNode.children)) {
        for (const ch of subNode.children) {
          collectPlaneSubtree(ch, effOpacity, seen);
        }
      }
    };
    if ((node.borderWidth ?? 0) > 0 && node.showBorder !== false) {
      add(node.borderColor);
    }
    if (Array.isArray(node.planes)) {
      for (const p of node.planes) {
        if (!p || p.visible === false) continue;
        const pOpacity = clamp(p.opacity ?? 1, 0, 1);
        if (pOpacity <= 0.15) continue;
        if ((p.borderWidth ?? 0) > 0) add(p.borderColor);
        const pNode = node._planeNodes && typeof node._planeNodes.get === 'function'
          ? node._planeNodes.get(p.id)
          : null;
        if (pNode) {
          collectPlaneSubtree(pNode, pOpacity);
        }
      }
    } else if (node._planeNodes && typeof node._planeNodes.values === 'function') {
      for (const pNode of node._planeNodes.values()) {
        collectPlaneSubtree(pNode, 1);
      }
    }
  } else if (type === 'Table' || type === 'MathTable') {
    add(node.color);
    add(node.headerColor);
    add(node.ruleColor ?? node.borderColor);
    add(node.headerRuleColor);
    if (node.bgColor) add(node.bgColor);
    if (node.headerBgColor) add(node.headerBgColor);
    if (node.highlightCells && typeof node.highlightCells === 'object') {
      for (const spec of Object.values(node.highlightCells)) {
        if (!spec || typeof spec !== 'object') continue;
        add(spec.color);
        add(spec.fill);
      }
    }
  } else if (type === 'TimelineRuler') {
    add(node.accentColor);
    add(node.ruleColor);
    add(node.tickColor);
    add(node.labelColor);
    add(node.mutedColor);
  } else if (type === 'InkStroke') {
    if (node.color && (node.fillOpacity ?? 1) > 0.001) add(node.color);
    if (node.strokeColor && (node.strokeWidth ?? 0) > 0) add(node.strokeColor);
  } else if (type === 'TransformMatchingMath' || type === 'MathDerivation') {
    const addMathExprColors = (expr) => {
      if (!expr) return;
      add(expr.color);
      if (expr.partColors && typeof expr.partColors === 'object') {
        for (const c of Object.values(expr.partColors)) {
          add(c);
        }
      }
      if (expr.partStyles && typeof expr.partStyles === 'object') {
        for (const st of Object.values(expr.partStyles)) {
          if (st && typeof st === 'object') {
            add(st.color);
            add(st.backgroundColor);
          }
        }
      }
    };
    const collectTransitionColors = (tm, rawP = tm?.progress) => {
      if (!tm || (!tm._sourceExpr && !tm._targetExpr)) return false;
      const rawNum = Number(rawP ?? 0);
      const p = Number.isFinite(rawNum) ? clamp(rawNum, 0, 1) : 0;
      if (p < 1 - 1e-6 && tm._sourceExpr) addMathExprColors(tm._sourceExpr);
      if (p > 1e-6 && tm._targetExpr) addMathExprColors(tm._targetExpr);
      return true;
    };
    let collected = false;
    if (type === 'TransformMatchingMath') {
      collected = collectTransitionColors(node, node.progress);
    } else if (typeof node.getStepProgress === 'function' && Array.isArray(node._transitions) && node._transitions.length > 0) {
      const info = node.getStepProgress();
      const activeTrans = node._transitions[info.transitionIndex] ?? node._transitions[0];
      collected = collectTransitionColors(activeTrans, info.localProgress);
    }
    if (!collected) {
      add(node.color);
    }
  } else if (type === 'DecimalNumber') {
    add(node.color);
    if (node.prefixColor) add(node.prefixColor);
    if (node.suffixColor) add(node.suffixColor);
    if (node.unitColor) add(node.unitColor);
  } else if (type === 'Variable') {
    add(node.labelColor);
    add(node.separatorColor);
    add(node.valueColor);
    add(node.unitColor);
  } else if (type === 'Odometer') {
    add(node.color);
    add(node.signColor);
    add(node.decimalColor);
  } else if (type === 'TracedPath') {
    if ((node.strokeWidth ?? 1) > 0) add(node.stroke);
  } else if (type === 'GridWarp') {
    add(node.gridColor);
    add(node.accentColor);
  } else if (type === 'PolarPlane') {
    if (node.showGrid !== false) add(node.gridColor);
    add(node.axisColor);
    if (node.showRadialLabels !== false || node.showAngleLabels !== false) {
      add(node.labelColor);
    }
  } else if (type === 'LinearTransformGrid') {
    if (node.showBackgroundGrid !== false) add(node.backgroundGridColor);
    add(node.transformedGridColor);
    if (node.showAxes !== false) add(node.axisColor);
    if (node.showBasisVectors !== false) {
      add(node.basisIColor);
      add(node.basisJColor);
    }
    if (node.showEigenvectors) add(node.eigenColor);
    if (node.showEigenlines) add(node.eigenLineColor);
    if (node.showDeterminantArea) {
      const det = typeof node.getDeterminant === 'function' ? node.getDeterminant() : 1;
      if (det >= 0) {
        add(node.detPositiveFill);
        add(node.detPositiveStroke);
      } else {
        add(node.detNegativeFill);
        add(node.detNegativeStroke);
      }
    }
    if (Array.isArray(node.vectors)) {
      for (const v of node.vectors) add(v?.color);
    }
    if (Array.isArray(node.regions)) {
      for (const r of node.regions) {
        add(r?.fill);
        if ((r?.strokeWidth ?? 2) > 0) add(r?.stroke);
      }
    }
  } else if (type === 'NumberLine' || type === 'UnitInterval') {
    add(node.color);
    if (node.includeTicks !== false) add(node.tickColor);
    if (node.includeNumbers !== false) add(node.labelColor);
  } else if (type === 'Angle') {
    if ((node.strokeWidth ?? 2) > 0 || (node.dot && (node.dotRadius ?? 3.5) > 0)) {
      add(node.stroke ?? PALETTE.accentAmber);
    }
    if (node.fill && (node.fillOpacity ?? 0.2) > 0.001) add(node.fill);
    if (node.label) add(node.labelColor);
  } else if (
    type === 'RightAngle'
    || type === 'ArcBetweenPoints'
    || type === 'Sector'
    || type === 'Annulus'
    || type === 'RegularPolygon'
    || type === 'StarPolygon'
    || type === 'DashedLine'
    || type === 'Polygon'
    || type === 'ConvexHull'
    || type === 'Circumcircle'
    || type === 'Incircle'
  ) {
    if ((node.strokeWidth ?? 1) > 0) add(node.stroke);
    if (node.fill && (node.fillOpacity ?? 1) > 0.001) add(node.fill);
  } else if (type === 'BraceBetweenPoints') {
    if ((node.strokeWidth ?? 2) > 0) add(node.stroke);
    if (node.label) add(node.labelColor);
  } else if (type === 'MathGraph' || type === 'DiGraph') {
    add(node.vertexFill);
    add(node.vertexStroke);
    add(node.edgeColor);
    if (node.showLabels !== false) add(node.labelColor);
    if (node.showWeights || (Array.isArray(node.edges) && node.edges.some((e) => e && e.label))) {
      add(node.weightColor);
    }
    const hasActive = (Array.isArray(node.activeEdges) && node.activeEdges.length > 0)
      || Object.values(node.vertexStates || {}).some((s) => s === 'active' || s === 'path')
      || Object.values(node.edgeStates || {}).some((s) => s === 'active' || s === 'path');
    const hasVisited = (Array.isArray(node.highlightedEdges) && node.highlightedEdges.length > 0)
      || Object.values(node.vertexStates || {}).some((s) => s === 'visited')
      || Object.values(node.edgeStates || {}).some((s) => s === 'visited');
    if (hasActive) add(node.activeColor);
    if (hasVisited) add(node.visitedColor);
    if (node.vertexColors && typeof node.vertexColors === 'object') {
      for (const vc of Object.values(node.vertexColors)) add(vc);
    }
    if (Array.isArray(node.edges)) {
      for (const e of node.edges) {
        if (e && e.color) add(e.color);
      }
    }
  } else if (type === 'FourierEpicycles') {
    if (node.showCircles && (node.circleWidth ?? 1.1) > 0) add(node.circleColor);
    if (node.showArms && (node.armWidth ?? 1.5) > 0) add(node.armColor);
    if (node.showTrace && (node.progress ?? 0) > 1e-6 && (node.traceWidth ?? 2.6) > 0) add(node.traceColor);
    if ((node.tipRadius ?? 4.5) > 0) add(node.tipColor);
  } else if (type === 'SecantSlopeGroup') {
    if ((node.strokeWidth ?? 2.6) > 0 || node.showEndpoints) add(node.secantColor);
    if ((node.showDeltaTriangle || node.showEndpoints) && Math.abs(node.dx ?? 0) > 1e-4) add(node.deltaColor);
    if (node.showSlopeLabel) add(node.labelColor);
  } else if (type === 'TaylorApproximation') {
    if ((node.strokeWidth ?? 3) > 0) add(node.stroke);
  } else if (type === 'SampleSpace') {
    add(node.fill);
    if ((node.strokeWidth ?? 1.5) > 0) add(node.stroke);
    if ((node.innerStrokeWidth ?? 1.5) > 0) add(node.strokeInner);
    add(node.labelColor);
    if (node.topLabels || node.leftLabels) add(node.mutedLabelColor);
    const divP = Number.isFinite(node.divisionProgress) ? node.divisionProgress : 1;
    const leaves = typeof node.getParts === 'function' ? node.getParts() : [];
    for (const part of leaves) {
      if (divP > 0.001 && part && part.color && (part.fillOpacity ?? 1) > 0.001) add(part.color);
      if (divP > 0.25 && part && part.textColor) add(part.textColor);
    }
  } else if (type === 'MatrixNode') {
    add(node.color);
    if (node.bracketType !== 'none') add(node.bracketColor);
    if (node.augmentedCol != null) add(node.augmentedLineColor);
    if (node.rowLabels || node.colLabels) add(node.labelColor);
    const iterHighlightItems = (raw) => {
      if (Array.isArray(raw)) return raw;
      if (raw instanceof Map) return [...raw.values()];
      if (raw && typeof raw === 'object') return Object.values(raw);
      return [];
    };
    const highlightSpecs = [
      [node.cellHighlights, PALETTE.accentAmber],
      [node.rowHighlights, PALETTE.accentAmber],
      [node.colHighlights, PALETTE.accentSlate],
    ];
    for (const [list, fallbackColor] of highlightSpecs) {
      for (const h of iterHighlightItems(list)) {
        if (!h || typeof h !== 'object') continue;
        const col = h.color ?? fallbackColor;
        add(col);
        add(h.stroke ?? col);
      }
    }
  } else if (type === 'CodeBlock') {
    const theme = node.theme || {};
    add(theme.bgColor);
    add(theme.borderColor);
    add(theme.lineNumberColor);
    const p = node.nextCode != null ? clamp(Number(node.diffProgress ?? 0), 0, 1) : 0;
    if (Array.isArray(node.focusLines) && node.focusLines.length > 0) {
      add(node.focusBarColor ?? theme.focusBarColor);
    }
    const analysis = typeof node._ensureAnalyzed === 'function' ? node._ensureAnalyzed() : null;
    if (analysis) {
      const addTokensColors = (lineToksList) => {
        if (!Array.isArray(lineToksList)) return;
        for (const lineToks of lineToksList) {
          if (!Array.isArray(lineToks)) continue;
          for (const tok of lineToks) {
            add(theme[tok.type] ?? theme.plain);
          }
        }
      };
      if (node.nextCode == null || p <= 1e-6) {
        addTokensColors(analysis.tokensA);
      } else if (p >= 1 - 1e-6 && analysis.tokensB) {
        addTokensColors(analysis.tokensB);
      } else {
        addTokensColors(analysis.tokensA);
        addTokensColors(analysis.tokensB);
        const diffPulse = Math.sin(p * Math.PI);
        if (diffPulse > 0.01 && Array.isArray(analysis.diffOps)) {
          for (const op of analysis.diffOps) {
            if (op.op === 'insert') add(theme.diffAddColor);
            else if (op.op === 'delete') add(theme.diffDelColor);
          }
        }
      }
    } else {
      add(theme.keyword);
    }
  } else if (type === 'MorphShape') {
    const vp = typeof node.toVectorPath === 'function' ? node.toVectorPath(node.morphProgress) : node;
    if ((vp.strokeWidth ?? 1) > 0) add(vp.stroke);
    if (vp.fill && (vp.fillOpacity ?? 1) > 0) add(vp.fill);
  } else if (type === 'ImpactFrameFX') {
    add(node.invertFlashColor);
    add(node.darkFlashColor);
  } else if (type === 'ZoomedLens') {
    if ((node.borderWidth ?? 2) > 0) add(node.borderColor);
    add(node.fillBg);
    if (node.showReticle || node.showTether) add(node.reticleColor);
  } else if (type === 'ShowPassingFlash') {
    add(node.color);
  } else if (type === 'PhysicsWorld2D') {
    add(node.bodyColor);
    add(node.strokeColor);
    add(node.constraintColor);
    if (node.showColliders !== false) add(node.colliderColor);
    if (node.showVelocities) add(node.vectorColor);
    if (node.showImpacts !== false) add(node.impactColor);
    const bodies = Array.isArray(node._bodies) ? node._bodies : node.bodies;
    if (Array.isArray(bodies)) {
      for (const b of bodies) {
        if (!b) continue;
        add(b.color);
        add(b.stroke);
      }
    }
    const colliders = Array.isArray(node._colliders) ? node._colliders : node.colliders;
    if (node.showColliders !== false && Array.isArray(colliders)) {
      for (const col of colliders) {
        if (col && !col.hidden) {
          add(col.color);
          add(col.stroke);
        }
      }
    }
  } else if (type === 'AgentSim2D') {
    add(node.bgColor);
    add(node.borderColor);
    add(node.gridColor);
    add(node.primaryColor);
    add(node.mutedColor);
    add(node.labelColor);
    if (Array.isArray(node.stateColors) && node.stateColors.length > 0) {
      for (const sc of node.stateColors) add(sc);
    } else {
      add(node.accentColor);
      add(node.secondaryAccentColor);
    }
  } else if (type === 'AlgoTrace') {
    add(node.accentColor);
    add(node.secondaryColor);
  } else if (type === 'NeuralNetViz') {
    add(node.positiveColor);
    add(node.negativeColor);
  } else if (type === 'LiveHistogram') {
    add(node.bgColor);
    add(node.borderColor);
    add(node.gridColor);
    add(node.axisColor);
    add(node.labelColor);
    add(node.barColor);
    if (node.highlightPeak) add(node.highlightColor);
    if (node.showMean) add(node.meanColor);
    if (node.showMedian) add(node.medianColor);
  } else if (type === 'KdePlot') {
    add(node.bgColor);
    add(node.borderColor);
    add(node.gridColor);
    add(node.axisColor);
    add(node.labelColor);
    add(node.curveColor);
    if ((node.fillOpacity ?? 0) > 0.001) add(node.fillColor);
    if (node.showMean) add(node.meanColor);
  } else if (type === 'StackedAreaSeries') {
    add(node.bgColor);
    add(node.borderColor);
    add(node.gridColor);
    add(node.axisColor);
    add(node.labelColor);
    if (node.showPlayhead) add(node.playheadColor);
    if (Array.isArray(node.colors)) {
      for (const sc of node.colors) add(sc);
    }
  } else if (type === 'EditorialCallout') {
    if ((node.accentWidth ?? 0) > 0 || Boolean(node._iconNode || node.icon)) add(node.accentColor);
    add(node.bgColor);
    add(node.borderColor);
    add(node.dividerColor);
    add(node.kickerColor);
    add(node.titleColor);
    add(node.textColor);
  } else if (type === 'LowerThird') {
    if ((node.accentWidth ?? 0) > 0 || Boolean(node._iconNode || node.icon)) add(node.accentColor);
    add(node.bgColor);
    add(node.borderColor);
    add(node.dividerColor);
    add(node.nameColor);
    add(node.roleColor);
  } else if (type === 'CitationBadge') {
    add(node.accentColor);
    add(node.textColor);
    add(node.mutedColor);
    add(node.bgColor);
    add(node.borderColor);
  } else if (type === 'SourceWatermark') {
    add(node.color);
  } else if (type === 'SvgIcon') {
    add(node.color);
    if (node.fill) add(node.fill);
  } else if (type === 'SvgMobject') {
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        if (!ch || ch.visible === false || (ch.opacity ?? 1) <= 0.15) continue;
        for (const hex of collectNodeChromaticColors(ch)) {
          colors.add(hex);
        }
      }
    }
  } else if (type === 'SubtitleTrack') {
    add(node.color);
    if (node.highlightActiveWord) {
      add(node.activeWordColor);
      add(node.inactiveWordColor);
    }
    add(node.bgColor);
    if ((node.borderWidth ?? 0) > 0) add(node.borderColor);
  } else {
    for (const key of ['color', 'strokeColor', 'stroke', 'fill', 'accentColor', 'dotColor', 'lineColor']) {
      if (node[key] != null) add(node[key]);
    }
  }

  return [...colors];
}

function isAncestor(a, b) {
  let curr = b?.parent;
  while (curr) {
    if (curr === a) return true;
    curr = curr.parent;
  }
  return false;
}

function findAxesAncestor(node) {
  let curr = node?.parent;
  while (curr) {
    const t = curr.type || curr.constructor?.name;
    if (
      t === 'Axes'
      || t === 'NumberPlane'
      || t === 'ComplexPlane'
      || t === 'PolarPlane'
      || t === 'NumberLine'
      || t === 'UnitInterval'
      || t === 'DistributionPlot'
      || t === 'BoxPlot'
      || t === 'ViolinPlot'
    ) return curr;
    curr = curr.parent;
  }
  return null;
}

function findSvgMobjectAncestor(node) {
  let curr = node?.parent;
  while (curr) {
    const t = curr.type || curr.constructor?.name;
    if (t === 'SvgMobject') return curr;
    curr = curr.parent;
  }
  return null;
}

function intersectionArea(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const w = x2 - x1;
  const h = y2 - y1;
  if (w <= 0 || h <= 0) return 0;
  return w * h;
}

/**
 * Exact sweep-line rectangle-union area for boxes clipped to [0, W] x [0, H].
 */
function computeRectUnionArea(boxes, W, H) {
  const clipped = [];
  const xsSet = new Set();

  for (const b of boxes) {
    const x1 = clamp(b.x, 0, W);
    const y1 = clamp(b.y, 0, H);
    const x2 = clamp(b.x + b.width, 0, W);
    const y2 = clamp(b.y + b.height, 0, H);
    if (x2 > x1 + 1e-6 && y2 > y1 + 1e-6) {
      clipped.push({ x1, y1, x2, y2 });
      xsSet.add(x1);
      xsSet.add(x2);
    }
  }

  if (clipped.length === 0) return 0;

  const xs = [...xsSet].sort((a, b) => a - b);
  let totalArea = 0;

  for (let i = 0; i < xs.length - 1; i++) {
    const sx1 = xs[i];
    const sx2 = xs[i + 1];
    const dx = sx2 - sx1;
    if (dx <= 1e-9) continue;

    const intervals = [];
    for (const r of clipped) {
      if (r.x1 <= sx1 + 1e-9 && r.x2 >= sx2 - 1e-9) {
        intervals.push([r.y1, r.y2]);
      }
    }
    if (intervals.length === 0) continue;

    intervals.sort((a, b) => a[0] - b[0]);
    let coveredY = 0;
    let curStart = intervals[0][0];
    let curEnd = intervals[0][1];
    for (let j = 1; j < intervals.length; j++) {
      const [y1, y2] = intervals[j];
      if (y1 <= curEnd) {
        if (y2 > curEnd) curEnd = y2;
      } else {
        coveredY += curEnd - curStart;
        curStart = y1;
        curEnd = y2;
      }
    }
    coveredY += curEnd - curStart;
    totalArea += dx * coveredY;
  }

  return totalArea;
}

function normalizeFramesInput(frames) {
  if (frames === undefined || frames === null) return [0];
  if (!Array.isArray(frames)) {
    throw new TypeError('frames must be an array of non-negative integers');
  }
  if (frames.length === 0) return [0];
  for (const f of frames) {
    if (!Number.isInteger(f) || f < 0) {
      throw new RangeError(`Every frame index must be a non-negative integer, got ${f}`);
    }
  }
  return [...new Set(frames)].sort((a, b) => a - b);
}

export const DEFAULT_MOMENTUM_OPTIONS = Object.freeze({
  warnHoldSec: 4.0,
  errorHoldSec: 8.0,
  sampleIntervalSec: 0.5,
  minPropEpsilon: 1e-4,
  minCameraDeltaPx: 1.5,
  minZoomDelta: 0.004,
  minRotDelta: 0.002,
});

const CONTINUOUS_MOMENTUM_TYPES = new Set([
  'VectorField2D',
  'WaveOptics',
  'Particles',
  'PhysicsWorld2D',
  'AgentSim2D',
  'AlgoTrace',
  'NeuralNetViz',
  'LiveHistogram',
  'KdePlot',
  'StackedAreaSeries',
  'SpringRibbon',
]);

const TRACKED_NUMERIC_PROPS = [
  'x',
  'y',
  'wx',
  'wy',
  'scaleX',
  'scaleY',
  'rotation',
  'opacity',
  'drawProgress',
  'revealProgress',
  'morphProgress',
  'progress',
  'mapProgress',
  'diffProgress',
  'streamProgress',
  'streamPhase',
  'routeProgress',
  'headIndex',
  'sliceY',
  'yaw',
  'pitch',
  'phi',
  'theta',
  'gamma',
  'explode',
  'zoom',
  'distance',
  'targetX',
  'targetY',
  'targetZ',
  'focalLength',
  'scalePx',
  'dx',
  'x0',
  'angle',
  'order',
  'numHarmonics',
  'divisionProgress',
];

const TRACKED_VALUE_PROPS = ['color', 'fill', 'text', 'latex'];

function isCompletelyOffscreen(bounds, W, H) {
  if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    return false;
  }
  return (
    bounds.x + bounds.width <= 0
    || bounds.y + bounds.height <= 0
    || bounds.x >= W
    || bounds.y >= H
  );
}

function captureCameraMomentumState(camera, stageWidth = LAYOUT.width, stageHeight = LAYOUT.height) {
  if (!camera) {
    return { x: 0, y: 0, zoom: 1, rotation: 0, shakeTrauma: 0, driftActive: false, viewports: null };
  }
  const singleState = (c) => {
    const src = typeof c?.getEffectivePose === 'function' ? c.getEffectivePose() : c;
    const driftAmp = Number(src?.driftAmp ?? 0);
    const driftSpeed = Number(src?.driftSpeed ?? 0);
    return {
      x: Number.isFinite(src?.x) ? Number(src.x) : 0,
      y: Number.isFinite(src?.y) ? Number(src.y) : 0,
      zoom: Number.isFinite(src?.zoom) ? Number(src.zoom) : 1,
      rotation: Number.isFinite(src?.rotation) ? Number(src.rotation) : 0,
      shakeTrauma: Number.isFinite(src?.shakeTrauma) ? Number(src.shakeTrauma) : 0,
      driftActive: driftAmp > 0.5 && driftSpeed > 0,
    };
  };
  if (isMultiCamera(camera)) {
    const active = singleState(camera.getActiveCamera?.() ?? camera);
    const viewports = camera.getOrderedViewports()
      .filter((vp) => vp && vp.visible !== false)
      .map((vp) => {
        const rect = typeof vp.resolveRect === 'function'
          ? vp.resolveRect(stageWidth, stageHeight)
          : {
              x: Number.isFinite(vp.x) ? Number(vp.x) : 0,
              y: Number.isFinite(vp.y) ? Number(vp.y) : 0,
              width: Number.isFinite(vp.width) ? Number(vp.width) : stageWidth,
              height: Number.isFinite(vp.height) ? Number(vp.height) : stageHeight,
            };
        return {
          id: vp.id,
          ...singleState(vp.camera),
          rect: {
            x: Number.isFinite(rect?.x) ? Number(rect.x) : 0,
            y: Number.isFinite(rect?.y) ? Number(rect.y) : 0,
            width: Number.isFinite(rect?.width) ? Number(rect.width) : 0,
            height: Number.isFinite(rect?.height) ? Number(rect.height) : 0,
          },
        };
      });
    return { ...active, viewports };
  }
  return { ...singleState(camera), viewports: null };
}

function syncPreRenderTree(rootNode, t, stage) {
  if (!rootNode) return;
  const seen = new WeakSet();
  const walk = (n) => {
    if (!n || typeof n !== 'object' || seen.has(n)) return;
    seen.add(n);
    if (typeof n.onBeforeRender === 'function') {
      n.onBeforeRender(t, stage);
    }
    if (n._planeNodes instanceof Map) {
      for (const pNode of n._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch);
    }
  };
  walk(rootNode);
}

function captureForegroundSignatures(stage, brief, tSample) {
  syncPreRenderTree(stage?.root, tSample, stage);
  syncPreRenderTree(stage?.hud, tSample, stage);

  const nodes = new Map();
  let hasContinuousMomentum = false;
  const visitedNodes = new WeakSet();

  const visit = (node, parentVisible, parentOpacity, parentAllowStatic) => {
    if (!node || visitedNodes.has(node)) return;
    visitedNodes.add(node);
    const effectiveVisible = parentVisible && node.visible !== false;
    const effectiveOpacity = parentOpacity * clamp(node.opacity ?? 1, 0, 1);
    if (!effectiveVisible || effectiveOpacity <= 0.01) return;

    const nodeType = node.type || node.constructor?.name || 'Node';
    if (nodeType === 'TimelineRuler') return;

    let isContinuous = node.isTimeDependent === true || CONTINUOUS_MOMENTUM_TYPES.has(nodeType);
    if (nodeType === 'Viewport3D') {
      const cam3d = node.camera3d;
      const rate = Number(cam3d?.ambientRotationRate ?? 0);
      const startT = Number(cam3d?.ambientStartTime ?? 0);
      const endT = cam3d?.ambientEndTime;
      const ambientActive = Number.isFinite(rate)
        && Math.abs(rate) > 1e-9
        && tSample >= startT - 1e-6
        && (endT === null || endT === undefined || tSample <= Number(endT) + 1e-6);

      const illRate = Number(cam3d?.illusionRotationRate ?? 0);
      const illStartT = Number(cam3d?.illusionStartTime ?? 0);
      const illEndT = cam3d?.illusionEndTime;
      const illAmpPhi = Number(cam3d?.illusionAmplitudePhi ?? 0);
      const illAmpTheta = Number(cam3d?.illusionAmplitudeTheta ?? 0);
      const illusionActive = Number.isFinite(illRate)
        && Math.abs(illRate) > 1e-9
        && tSample >= illStartT - 1e-6
        && (illEndT === null || illEndT === undefined || tSample <= Number(illEndT) + 1e-6)
        && (
          (Number.isFinite(illAmpPhi) && Math.abs(illAmpPhi) > 1e-9)
          || (Number.isFinite(illAmpTheta) && Math.abs(illAmpTheta) > 1e-9)
        );

      isContinuous = ambientActive || illusionActive;
    }
    if (isContinuous) {
      hasContinuousMomentum = true;
    }

    const allowStatic = parentAllowStatic || node.meta?.allowStaticHold === true;
    const isContainerOnly = CONTAINER_ONLY_TYPES.has(nodeType) || node.id === 'stage_root' || node.id === 'stage_hud';
    const isBackdrop = Boolean(node.meta?.isBackdrop);
    const isJointSubNode = nodeType === 'Node' && node.meta?.jointName != null;

    if (!isContainerOnly && !isJointSubNode && (!isBackdrop || isContinuous)) {
      const worldPos = typeof node.getWorldPosition === 'function'
        ? node.getWorldPosition()
        : { x: Number(node.x ?? 0), y: Number(node.y ?? 0) };
      const props = {
        x: Number(node.x ?? 0),
        y: Number(node.y ?? 0),
        wx: Number(worldPos.x ?? 0),
        wy: Number(worldPos.y ?? 0),
        scaleX: Number(node.scaleX ?? 1),
        scaleY: Number(node.scaleY ?? 1),
        rotation: Number(node.rotation ?? 0),
        opacity: effectiveOpacity,
      };
      for (const k of TRACKED_NUMERIC_PROPS) {
        if (k in props) continue;
        if (typeof node[k] === 'number' && Number.isFinite(node[k])) {
          props[k] = node[k];
        }
      }
      for (const k of TRACKED_VALUE_PROPS) {
        if (node[k] !== undefined && node[k] !== null) {
          props[k] = String(node[k]);
        }
      }
      let joints = null;
      if (nodeType === 'StickCharacterRig' || (node.joints && typeof node.joints === 'object')) {
        joints = [];
        for (const [jName, jNode] of Object.entries(node.joints)) {
          if (!jNode || typeof jNode !== 'object') continue;
          joints.push([
            jName,
            Number.isFinite(jNode.x) ? Number(jNode.x) : 0,
            Number.isFinite(jNode.y) ? Number(jNode.y) : 0,
            Number.isFinite(jNode.rotation) ? Number(jNode.rotation) : 0,
          ]);
        }
      }
      let objects3dState = null;
      if (nodeType === 'Viewport3D' && Array.isArray(node.objects3d)) {
        objects3dState = [];
        for (let oi = 0; oi < node.objects3d.length; oi++) {
          const obj = node.objects3d[oi];
          if (!obj || typeof obj !== 'object') continue;
          let vertChecksum = 0;
          if (obj._vertices instanceof Float64Array && obj._vertices.length > 0) {
            const verts = obj._vertices;
            const len = verts.length;
            const stride = Math.max(1, Math.floor(len / 96));
            for (let vi = 0; vi < len; vi += stride) {
              vertChecksum += verts[vi] * ((vi % 7) + 1);
            }
          }
          objects3dState.push([
            oi,
            obj.visible === false ? 0 : 1,
            Number.isFinite(obj.opacity) ? Number(obj.opacity) : 1,
            Number.isFinite(obj.progress) ? Number(obj.progress) : 0,
            Number.isFinite(obj.explode) ? Number(obj.explode) : 0,
            Number.isFinite(obj.u0) ? Number(obj.u0) : 0,
            Number.isFinite(obj.v0) ? Number(obj.v0) : 0,
            Number.isFinite(obj.radius) ? Number(obj.radius) : 0,
            Number.isFinite(obj.size) ? Number(obj.size) : 0,
            Number.isFinite(obj.normalLength) ? Number(obj.normalLength) : 0,
            Array.isArray(obj.rotation) && Number.isFinite(obj.rotation[0]) ? Number(obj.rotation[0]) : 0,
            Array.isArray(obj.rotation) && Number.isFinite(obj.rotation[1]) ? Number(obj.rotation[1]) : 0,
            Array.isArray(obj.rotation) && Number.isFinite(obj.rotation[2]) ? Number(obj.rotation[2]) : 0,
            Array.isArray(obj.center) && Number.isFinite(obj.center[0]) ? Number(obj.center[0]) : 0,
            Array.isArray(obj.center) && Number.isFinite(obj.center[1]) ? Number(obj.center[1]) : 0,
            Array.isArray(obj.center) && Number.isFinite(obj.center[2]) ? Number(obj.center[2]) : 0,
            Array.isArray(obj.start) && Number.isFinite(obj.start[0]) ? Number(obj.start[0]) : 0,
            Array.isArray(obj.start) && Number.isFinite(obj.start[1]) ? Number(obj.start[1]) : 0,
            Array.isArray(obj.start) && Number.isFinite(obj.start[2]) ? Number(obj.start[2]) : 0,
            Array.isArray(obj.end) && Number.isFinite(obj.end[0]) ? Number(obj.end[0]) : 0,
            Array.isArray(obj.end) && Number.isFinite(obj.end[1]) ? Number(obj.end[1]) : 0,
            Array.isArray(obj.end) && Number.isFinite(obj.end[2]) ? Number(obj.end[2]) : 0,
            Array.isArray(obj.point) && Number.isFinite(obj.point[0]) ? Number(obj.point[0]) : 0,
            Array.isArray(obj.point) && Number.isFinite(obj.point[1]) ? Number(obj.point[1]) : 0,
            Array.isArray(obj.point) && Number.isFinite(obj.point[2]) ? Number(obj.point[2]) : 0,
            Array.isArray(obj.position) && Number.isFinite(obj.position[0]) ? Number(obj.position[0]) : 0,
            Array.isArray(obj.position) && Number.isFinite(obj.position[1]) ? Number(obj.position[1]) : 0,
            Array.isArray(obj.position) && Number.isFinite(obj.position[2]) ? Number(obj.position[2]) : 0,
            Array.isArray(obj.scale) && Number.isFinite(obj.scale[0]) ? Number(obj.scale[0]) : 1,
            Array.isArray(obj.scale) && Number.isFinite(obj.scale[1]) ? Number(obj.scale[1]) : 1,
            Array.isArray(obj.scale) && Number.isFinite(obj.scale[2]) ? Number(obj.scale[2]) : 1,
            obj._vertices instanceof Float64Array ? obj._vertices.length : 0,
            Number.isFinite(vertChecksum) ? Number(vertChecksum.toFixed(4)) : 0,
          ]);
          if (obj.type === 'CharacterRig3D') {
            const rigEntry = objects3dState[objects3dState.length - 1];
            const strHash = (val) => {
              const s = String(val ?? '');
              let h = 0;
              for (let si = 0; si < s.length; si++) {
                h = (h * 31 + s.charCodeAt(si)) % 1000003;
              }
              return h;
            };
            let skelChecksum = 0;
            let evalSpaceBlend = Number.isFinite(obj.spaceBlend) ? Number(obj.spaceBlend) : 1;
            let evalExpr = obj.expression ?? '';
            let evalFacing = obj.facing === -1 ? -1 : 1;
            if (typeof obj.solveSkeleton === 'function') {
              const skel = obj.solveSkeleton(tSample, stage?.fps ?? LAYOUT.fps ?? 60);
              if (skel && Number.isFinite(skel.spaceBlend)) evalSpaceBlend = skel.spaceBlend;
              if (skel && typeof skel.expression === 'string') evalExpr = skel.expression;
              if (skel && (skel.facing === -1 || skel.facing === 1)) evalFacing = skel.facing;
              const jMap = skel?.joints;
              if (jMap && typeof jMap === 'object') {
                let jIdx = 1;
                for (const key of Object.keys(jMap)) {
                  const jp = jMap[key];
                  if (Array.isArray(jp)) {
                    skelChecksum += (Number(jp[0]) || 0) * (jIdx * 1.13)
                      + (Number(jp[1]) || 0) * (jIdx * 1.37)
                      + (Number(jp[2]) || 0) * (jIdx * 1.71);
                  }
                  jIdx += 1;
                }
              }
              const headFwd = skel?._headAxes?.forward;
              if (Array.isArray(headFwd)) {
                skelChecksum += (Number(headFwd[0]) || 0) * 19.31
                  + (Number(headFwd[1]) || 0) * 23.47
                  + (Number(headFwd[2]) || 0) * 29.63;
              }
              const p3d = skel?.pose3d;
              if (p3d && typeof p3d === 'object' && evalSpaceBlend > 0) {
                let bIdx = 1;
                for (const key of Object.keys(p3d)) {
                  const ch = p3d[key];
                  if (ch && typeof ch === 'object') {
                    skelChecksum += ((Number(ch.abduction) || 0) * (bIdx * 0.73)
                      + (Number(ch.twist) || 0) * (bIdx * 0.97)) * evalSpaceBlend;
                  }
                  bIdx += 1;
                }
              }
            }
            rigEntry.push(
              evalSpaceBlend,
              evalFacing,
              obj.showAccentBand ? 1 : 0,
              obj.showExpression !== false ? 1 : 0,
              obj.showShadow ? 1 : 0,
              obj.groundZ !== null && obj.groundZ !== undefined ? 1 : 0,
              Number.isFinite(obj.groundZ) ? Number(obj.groundZ) : 0,
              strHash(evalExpr),
              strHash(obj.headShading),
              Number.isFinite(skelChecksum) ? Number(skelChecksum.toFixed(4)) : 0,
            );
          }
        }
      }
      nodes.set(node.id, { id: node.id, props, joints, objects3dState, allowStatic });
    }

    if (node._planeNodes instanceof Map) {
      const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
      for (const [pId, pNode] of node._planeNodes.entries()) {
        if (!pNode || visitedNodes.has(pNode)) continue;
        const planeSpec = planeMap?.get(pId);
        if (planeSpec && (planeSpec.visible === false || (planeSpec.opacity ?? 1) <= 0.01)) continue;
        visit(pNode, effectiveVisible, effectiveOpacity * clamp(planeSpec?.opacity ?? 1, 0, 1), allowStatic);
      }
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, effectiveVisible, effectiveOpacity, allowStatic);
      }
    }
  };

  visit(stage.root, true, 1, false);
  if (stage.hud) {
    visit(stage.hud, true, 1, false);
  }

  let beatAllowsStatic = false;
  if (Array.isArray(brief?.beats)) {
    const coveringBeats = brief.beats.filter(
      (b) => b && Number.isFinite(b.start) && Number.isFinite(b.end) && tSample >= b.start - 1e-6 && tSample <= b.end + 1e-6,
    );
    if (coveringBeats.length > 0 && coveringBeats.every((b) => b.allowStaticHold === true)) {
      beatAllowsStatic = true;
    }
  }

  const allNodesAllowStatic = nodes.size > 0 && [...nodes.values()].every((entry) => entry.allowStatic);
  const idsKey = [...nodes.keys()].sort().join('\0');

  return {
    t: tSample,
    cam: captureCameraMomentumState(stage.camera, stage?.width ?? LAYOUT.width, stage?.height ?? LAYOUT.height),
    nodes,
    idsKey,
    continuousActive: hasContinuousMomentum,
    allowStaticHold: beatAllowsStatic || allNodesAllowStatic,
  };
}

function didNodeSignatureChange(prevEntry, currEntry, minPropEpsilon) {
  const prevProps = prevEntry.props;
  const currProps = currEntry.props;
  for (const k of TRACKED_NUMERIC_PROPS) {
    const a = prevProps[k];
    const b = currProps[k];
    if (a === undefined && b === undefined) continue;
    if (typeof a !== typeof b) return true;
    if (Math.abs(a - b) > minPropEpsilon) return true;
  }
  for (const k of TRACKED_VALUE_PROPS) {
    if (prevProps[k] !== currProps[k]) return true;
  }
  const jA = prevEntry.joints;
  const jB = currEntry.joints;
  if (jA || jB) {
    if (!jA || !jB || jA.length !== jB.length) return true;
    for (let i = 0; i < jA.length; i++) {
      if (jA[i][0] !== jB[i][0]) return true;
      if (
        Math.abs(jA[i][1] - jB[i][1]) > minPropEpsilon
        || Math.abs(jA[i][2] - jB[i][2]) > minPropEpsilon
        || Math.abs(jA[i][3] - jB[i][3]) > minPropEpsilon
      ) {
        return true;
      }
    }
  }
  const oA = prevEntry.objects3dState;
  const oB = currEntry.objects3dState;
  if (oA || oB) {
    if (!oA || !oB || oA.length !== oB.length) return true;
    for (let i = 0; i < oA.length; i++) {
      if (oA[i].length !== oB[i].length) return true;
      for (let k = 0; k < oA[i].length; k++) {
        if (Math.abs(oA[i][k] - oB[i][k]) > minPropEpsilon) return true;
      }
    }
  }
  return false;
}

function isExemptMomentumAction(op) {
  if (!op || typeof op !== 'object') return true;
  if (op.meta?.staticHold === true || op.meta?.isTimelineRuler === true) return true;
  const targetType = op.target?.type || op.target?.constructor?.name || '';
  if (targetType === 'TimelineRuler') return true;
  return false;
}

function hasActiveMomentumAction(timeline, tPrev, tCurr) {
  const actions = Array.isArray(timeline?.actions) ? timeline.actions : [];
  for (const op of actions) {
    if (isExemptMomentumAction(op)) continue;
    const s = Number(op.start ?? 0);
    const e = Number(op.end ?? s);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    if (Math.min(e, tCurr) - Math.max(s, tPrev) > 1e-6) {
      return true;
    }
  }
  return false;
}

/**
 * Detect monotonous un-justified static holds across a Stage + Timeline.
 */
export function auditVisualMomentum(stage, timeline, options = {}) {
  if (!stage || typeof stage !== 'object' || !stage.root) {
    throw new TypeError('auditVisualMomentum requires a valid Stage instance');
  }
  if (!timeline || typeof timeline !== 'object' || typeof timeline.evaluateFrame !== 'function') {
    throw new TypeError('auditVisualMomentum requires a valid Timeline instance');
  }

  const opts = options && typeof options === 'object' ? options : {};
  const warnHoldSec = Number.isFinite(opts.warnHoldSec) && opts.warnHoldSec > 0
    ? opts.warnHoldSec
    : DEFAULT_MOMENTUM_OPTIONS.warnHoldSec;
  const errorHoldSec = Number.isFinite(opts.errorHoldSec) && opts.errorHoldSec >= warnHoldSec
    ? opts.errorHoldSec
    : Math.max(warnHoldSec, DEFAULT_MOMENTUM_OPTIONS.errorHoldSec);
  const sampleIntervalSec = Number.isFinite(opts.sampleIntervalSec) && opts.sampleIntervalSec > 0
    ? opts.sampleIntervalSec
    : DEFAULT_MOMENTUM_OPTIONS.sampleIntervalSec;
  const minPropEpsilon = Number.isFinite(opts.minPropEpsilon) && opts.minPropEpsilon >= 0
    ? opts.minPropEpsilon
    : DEFAULT_MOMENTUM_OPTIONS.minPropEpsilon;
  const minCameraDeltaPx = Number.isFinite(opts.minCameraDeltaPx) && opts.minCameraDeltaPx >= 0
    ? opts.minCameraDeltaPx
    : DEFAULT_MOMENTUM_OPTIONS.minCameraDeltaPx;
  const minZoomDelta = Number.isFinite(opts.minZoomDelta) && opts.minZoomDelta >= 0
    ? opts.minZoomDelta
    : DEFAULT_MOMENTUM_OPTIONS.minZoomDelta;
  const minRotDelta = Number.isFinite(opts.minRotDelta) && opts.minRotDelta >= 0
    ? opts.minRotDelta
    : DEFAULT_MOMENTUM_OPTIONS.minRotDelta;

  const durationSec = Math.max(0, Number(opts.durationSec ?? timeline.getDuration?.() ?? 0));
  const fps = stage.fps || timeline.fps || LAYOUT.fps || 60;

  if (durationSec <= warnHoldSec) {
    return {
      passed: true,
      maxStaticHoldSec: Number(durationSec.toFixed(4)),
      staticIntervals: [],
      violations: [],
    };
  }

  if (!timeline._baked && typeof timeline.bake === 'function') {
    timeline.bake();
  }

  const restoreFrame = Number.isFinite(opts.restoreFrame) ? Math.max(0, Math.round(opts.restoreFrame)) : 0;
  const brief = opts.brief ?? stage.meta?.fremionBrief ?? null;

  const sampleTimes = [0];
  for (let t = sampleIntervalSec; t < durationSec - 1e-6; t += sampleIntervalSec) {
    sampleTimes.push(Number(t.toFixed(6)));
  }
  if (durationSec > sampleTimes[sampleTimes.length - 1] + 1e-6) {
    sampleTimes.push(Number(durationSec.toFixed(6)));
  }

  const samples = [];
  let primaryErr = null;
  try {
    for (const tSample of sampleTimes) {
      const f = Math.round(tSample * fps);
      timeline.evaluateFrame(f);
      if (typeof opts.evaluateFrame === 'function') {
        opts.evaluateFrame(f);
      }
      samples.push(captureForegroundSignatures(stage, brief, tSample));
    }
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    try {
      timeline.evaluateFrame(restoreFrame);
      if (typeof opts.evaluateFrame === 'function') {
        opts.evaluateFrame(restoreFrame);
      }
    } catch (restoreErr) {
      if (!primaryErr) throw restoreErr;
    }
  }

  const staticIntervals = [];
  let currentStatic = null;

  const flushStatic = () => {
    if (!currentStatic) return;
    const holdSec = Number((currentStatic.endSec - currentStatic.startSec).toFixed(4));
    staticIntervals.push({
      startSec: currentStatic.startSec,
      endSec: currentStatic.endSec,
      holdSec,
      nodeIds: [...currentStatic.nodeIds],
    });
    currentStatic = null;
  };

  for (let k = 1; k < samples.length; k++) {
    const prev = samples[k - 1];
    const curr = samples[k];

    let cameraMoved = (
      Math.abs(curr.cam.x - prev.cam.x) >= minCameraDeltaPx
      || Math.abs(curr.cam.y - prev.cam.y) >= minCameraDeltaPx
      || Math.abs(curr.cam.zoom - prev.cam.zoom) >= minZoomDelta
      || Math.abs(curr.cam.rotation - prev.cam.rotation) >= minRotDelta
      || curr.cam.shakeTrauma > 0.01
      || prev.cam.shakeTrauma > 0.01
      || curr.cam.driftActive
    );
    if (!cameraMoved && (curr.cam.viewports || prev.cam.viewports)) {
      const aVps = prev.cam.viewports || [];
      const bVps = curr.cam.viewports || [];
      if (aVps.length !== bVps.length) {
        cameraMoved = true;
      } else {
        for (let vi = 0; vi < bVps.length; vi++) {
          const av = aVps[vi];
          const bv = bVps[vi];
          if (
            av.id !== bv.id
            || Math.abs(bv.x - av.x) >= minCameraDeltaPx
            || Math.abs(bv.y - av.y) >= minCameraDeltaPx
            || Math.abs(bv.zoom - av.zoom) >= minZoomDelta
            || Math.abs(bv.rotation - av.rotation) >= minRotDelta
            || bv.shakeTrauma > 0.01
            || av.shakeTrauma > 0.01
            || bv.driftActive
            || (av.rect && bv.rect && (
              Math.abs(bv.rect.x - av.rect.x) >= minCameraDeltaPx
              || Math.abs(bv.rect.y - av.rect.y) >= minCameraDeltaPx
              || Math.abs(bv.rect.width - av.rect.width) >= minCameraDeltaPx
              || Math.abs(bv.rect.height - av.rect.height) >= minCameraDeltaPx
            ))
          ) {
            cameraMoved = true;
            break;
          }
        }
      }
    }

    let propsChanged = prev.idsKey !== curr.idsKey;
    if (!propsChanged) {
      for (const [id, currEntry] of curr.nodes.entries()) {
        const prevEntry = prev.nodes.get(id);
        if (!prevEntry || didNodeSignatureChange(prevEntry, currEntry, minPropEpsilon)) {
          propsChanged = true;
          break;
        }
      }
    }

    const actionActive = hasActiveMomentumAction(timeline, prev.t, curr.t);
    const continuousActive = Boolean(curr.continuousActive || prev.continuousActive);
    const hasMomentum = cameraMoved || propsChanged || actionActive || continuousActive;
    const justified = curr.allowStaticHold;

    if (!hasMomentum && !justified) {
      if (!currentStatic) {
        currentStatic = {
          startSec: prev.t,
          endSec: curr.t,
          nodeIds: new Set(curr.nodes.keys()),
        };
      } else {
        currentStatic.endSec = curr.t;
        for (const id of curr.nodes.keys()) {
          currentStatic.nodeIds.add(id);
        }
      }
    } else {
      flushStatic();
    }
  }
  flushStatic();

  const violations = [];
  let maxStaticHoldSec = 0;

  for (const interval of staticIntervals) {
    if (interval.holdSec > maxStaticHoldSec) {
      maxStaticHoldSec = interval.holdSec;
    }
    if (interval.holdSec > errorHoldSec) {
      violations.push({
        frame: Math.round(interval.startSec * fps),
        severity: 'error',
        rule: 'visual-momentum',
        nodeIds: interval.nodeIds,
        details: {
          startSec: interval.startSec,
          endSec: interval.endSec,
          holdSec: interval.holdSec,
          thresholdWarn: warnHoldSec,
          thresholdError: errorHoldSec,
        },
      });
    } else if (interval.holdSec > warnHoldSec) {
      violations.push({
        frame: Math.round(interval.startSec * fps),
        severity: 'warning',
        rule: 'visual-momentum',
        nodeIds: interval.nodeIds,
        details: {
          startSec: interval.startSec,
          endSec: interval.endSec,
          holdSec: interval.holdSec,
          thresholdWarn: warnHoldSec,
          thresholdError: errorHoldSec,
        },
      });
    }
  }

  return {
    passed: violations.every((v) => v.severity !== 'error'),
    maxStaticHoldSec: Number(maxStaticHoldSec.toFixed(4)),
    staticIntervals,
    violations,
  };
}

const COMPOUND_OVERLAP_EXEMPT_TYPES = new Set([
  'AgentSim2D',
  'PhysicsWorld2D',
  'SpringRibbon',
  'LiveHistogram',
  'KdePlot',
  'StackedAreaSeries',
  'AlgoTrace',
  'MultiPlaneMedia',
]);

const STRUCTURAL_SUBBOUND_KINDS = new Set([
  'ribbon-segment',
  'body',
  'collider',
  'media-plane',
  'atom-charge',
  'curved-arrow',
  'resonance-bracket',
  'resonance-arrow',
  'domain',
  'smear-wedge',
  'halo',
  'container',
  'frame',
  'border',
]);

const OVERLAP_CHECKED_SUBBOUND_KINDS = new Set([
  'text',
  'label',
  'icon',
  'panel',
  'card',
  'atom-label',
  'eigen-label',
]);

const OUTER_CONTAINMENT_SUBBOUND_KINDS = new Set([
  'domain',
  'panel',
  'card',
  'container',
  'frame',
  'border',
  'backdrop',
]);

const SAFE_MARGIN_SUBBOUND_KINDS = new Set([
  'text',
  'label',
  'card',
  'panel',
  'atom-label',
  'eigen-label',
]);

const NEURAL_NET_PANEL_IDS = new Set([
  'heatmap',
  'topology',
  'loss-curve',
]);

function mapWorldSubBoundToScreen(sb, camMat) {
  const sx = sb.x;
  const sy = sb.y;
  const sw = sb.width;
  const sh = sb.height;
  const p1x = camMat[0] * sx + camMat[2] * sy + camMat[4];
  const p1y = camMat[1] * sx + camMat[3] * sy + camMat[5];
  const p2x = camMat[0] * (sx + sw) + camMat[2] * sy + camMat[4];
  const p2y = camMat[1] * (sx + sw) + camMat[3] * sy + camMat[5];
  const p3x = camMat[0] * (sx + sw) + camMat[2] * (sy + sh) + camMat[4];
  const p3y = camMat[1] * (sx + sw) + camMat[3] * (sy + sh) + camMat[5];
  const p4x = camMat[0] * sx + camMat[2] * (sy + sh) + camMat[4];
  const p4y = camMat[1] * sx + camMat[3] * (sy + sh) + camMat[5];
  const minX = Math.min(p1x, p2x, p3x, p4x);
  const minY = Math.min(p1y, p2y, p3y, p4y);
  const maxX = Math.max(p1x, p2x, p3x, p4x);
  const maxY = Math.max(p1y, p2y, p3y, p4y);
  return {
    id: sb.id,
    ...(sb.kind !== undefined ? { kind: sb.kind } : {}),
    ...(sb.label !== undefined ? { label: sb.label } : {}),
    ...(sb.text !== undefined ? { text: sb.text } : {}),
    ...(sb.allowOverlap !== undefined ? { allowOverlap: sb.allowOverlap } : {}),
    ...(sb.clipExempt !== undefined ? { clipExempt: sb.clipExempt } : {}),
    ...(sb.allowSafeMargin !== undefined ? { allowSafeMargin: sb.allowSafeMargin } : {}),
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function isValidSubBoundBox(sb) {
  return Boolean(
    sb
    && typeof sb === 'object'
    && Number.isFinite(sb.x)
    && Number.isFinite(sb.y)
    && Number.isFinite(sb.width)
    && Number.isFinite(sb.height)
    && sb.width >= 0
    && sb.height >= 0,
  );
}

function boxContainsWithEps(outer, inner, eps = 1) {
  return (
    outer.x <= inner.x + eps
    && outer.y <= inner.y + eps
    && outer.x + outer.width >= inner.x + inner.width - eps
    && outer.y + outer.height >= inner.y + inner.height - eps
  );
}

/**
 * Audit compound primitive/sim sub-bounds (`getAuditSubBounds(frame, options)`)
 * for geometry validity, clipping, safe margins, and non-intentional intra-component collisions.
 */
export function auditCompoundSubBounds(nodesAtFrame, frame = 0, options = {}) {
  if (!Array.isArray(nodesAtFrame)) {
    throw new TypeError('auditCompoundSubBounds requires an array of nodes or node entries');
  }
  if (!Number.isInteger(frame) || frame < 0) {
    throw new RangeError(`auditCompoundSubBounds frame must be a non-negative integer, got ${frame}`);
  }
  if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
    throw new TypeError('auditCompoundSubBounds options must be a plain object');
  }
  const opts = options ?? {};

  const W = opts.width ?? LAYOUT.width;
  const H = opts.height ?? LAYOUT.height;
  const safeX = opts.safeX ?? LAYOUT.safeX;
  const safeY = opts.safeY ?? LAYOUT.safeY;
  const rulerHeight = opts.rulerHeight ?? LAYOUT.rulerHeight;
  const fps = opts.fps ?? LAYOUT.fps;

  if (typeof W !== 'number' || !Number.isFinite(W) || W <= 0 || typeof H !== 'number' || !Number.isFinite(H) || H <= 0) {
    throw new RangeError(`auditCompoundSubBounds dimensions must be finite positive numbers, got ${W}x${H}`);
  }
  if (typeof safeX !== 'number' || !Number.isFinite(safeX) || safeX < 0 || typeof safeY !== 'number' || !Number.isFinite(safeY) || safeY < 0) {
    throw new RangeError('auditCompoundSubBounds safeX and safeY must be finite >= 0');
  }
  if (typeof rulerHeight !== 'number' || !Number.isFinite(rulerHeight) || rulerHeight < 0) {
    throw new RangeError(`auditCompoundSubBounds rulerHeight must be finite >= 0, got ${rulerHeight}`);
  }
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`auditCompoundSubBounds fps must be finite > 0, got ${fps}`);
  }

  const hasVisibleRuler = Boolean(opts.hasTimelineRuler);
  const maxBottom = hasVisibleRuler ? H - rulerHeight : H - safeY;
  const t = Number.isFinite(opts.t) ? opts.t : frame / fps;
  const camera = opts.camera ?? null;
  const inFlightWindow = Boolean(opts.inFlightWindow);

  const violations = [];
  let nodesWithSubBounds = 0;
  let totalSubBoundsChecked = 0;
  let intraOverlapCount = 0;

  for (let idx = 0; idx < nodesAtFrame.length; idx++) {
    const entry = nodesAtFrame[idx];
    if (!entry || typeof entry !== 'object') continue;
    const node = entry.node ?? entry;
    const nodeId = String(entry.id ?? node.id ?? `node_${idx}`).normalize('NFC');
    const nodeType = entry.type ?? node.type ?? node.constructor?.name ?? 'Node';
    const effectiveVisible = entry.visible !== false && node.visible !== false;
    const effectiveOpacity = clamp(entry.opacity ?? node.opacity ?? 1, 0, 1);
    if (!effectiveVisible || effectiveOpacity <= 0.15) continue;

    let rawSubs = null;
    let alreadyScreenSpace = false;

    if (Array.isArray(entry.rawAuditSubBounds)) {
      rawSubs = entry.rawAuditSubBounds;
      if (Array.isArray(entry.auditSubBounds) && opts.coordinateSpace === 'screen') {
        alreadyScreenSpace = true;
      }
    } else if (Array.isArray(entry.auditSubBounds)) {
      rawSubs = entry.auditSubBounds;
      alreadyScreenSpace = opts.coordinateSpace !== 'world';
    } else if (typeof node.getAuditSubBounds === 'function') {
      rawSubs = node.getAuditSubBounds(frame, opts);
      alreadyScreenSpace = opts.coordinateSpace === 'screen';
    }

    if (!Array.isArray(rawSubs) || rawSubs.length === 0) continue;
    nodesWithSubBounds += 1;

    const effectiveParallax = entry.isHud
      ? 0
      : (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
    const camMat = camera && typeof camera.getTransformMatrix === 'function'
      ? camera.getTransformMatrix(W, H, t, effectiveParallax)
      : [1, 0, 0, 1, W * 0.5, H * 0.5];

    const screenSubs = [];
    if (alreadyScreenSpace && Array.isArray(entry.auditSubBounds) && Array.isArray(entry.rawAuditSubBounds)) {
      // Validate raw sub-bounds first so NaN/negative dims are never silently dropped
      for (let s = 0; s < entry.rawAuditSubBounds.length; s++) {
        const rawSb = entry.rawAuditSubBounds[s];
        if (!isValidSubBoundBox(rawSb)) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'subbound-invalid-geometry',
            nodeIds: [nodeId],
            details: {
              nodeType,
              subBoundId: String(rawSb?.id ?? `${nodeId}_sub_${s}`).normalize('NFC'),
              bounds: rawSb ?? null,
            },
          });
        }
      }
      for (const sb of entry.auditSubBounds) {
        if (isValidSubBoundBox(sb)) screenSubs.push(sb);
      }
    } else {
      for (let s = 0; s < rawSubs.length; s++) {
        const rawSb = rawSubs[s];
        if (!isValidSubBoundBox(rawSb)) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'subbound-invalid-geometry',
            nodeIds: [nodeId],
            details: {
              nodeType,
              subBoundId: String(rawSb?.id ?? `${nodeId}_sub_${s}`).normalize('NFC'),
              bounds: rawSb ?? null,
            },
          });
          continue;
        }
        const mapped = alreadyScreenSpace
          ? {
            ...rawSb,
            id: rawSb.id ?? `${nodeId}_sub_${s}`,
          }
          : mapWorldSubBoundToScreen(
            { ...rawSb, id: rawSb.id ?? `${nodeId}_sub_${s}` },
            camMat,
          );
        screenSubs.push(mapped);
      }
    }

    totalSubBoundsChecked += screenSubs.length;
    if (screenSubs.length === 0) continue;

    const nodeMeta = entry.meta ?? node.meta ?? {};
    const skipClip = Boolean(opts.skipClippingCheck || nodeMeta.clipExempt === true || inFlightWindow);
    const skipSafe = Boolean(
      opts.skipSafeMarginCheck
      || nodeType === 'TimelineRuler'
      || nodeMeta.allowSafeMargin === true
      || inFlightWindow,
    );

    // 2. Viewport clipping & 3. Safe-margin containment on sub-bounds
    for (const sb of screenSubs) {
      if (sb.width <= 0 && sb.height <= 0) continue;
      const sbR = sb.x + sb.width;
      const sbB = sb.y + sb.height;

      if (!skipClip && sb.clipExempt !== true) {
        if (sb.x < -0.5 || sb.y < -0.5 || sbR > W + 0.5 || sbB > H + 0.5) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'clipping',
            nodeIds: [nodeId],
            details: {
              nodeType,
              subBoundId: sb.id,
              kind: sb.kind ?? null,
              bounds: sb,
              stageWidth: W,
              stageHeight: H,
              edges: {
                left: sb.x < -0.5,
                top: sb.y < -0.5,
                right: sbR > W + 0.5,
                bottom: sbB > H + 0.5,
              },
            },
          });
        }
      }

      if (!skipSafe && sb.allowSafeMargin !== true) {
        const appliesSafeMargin = (
          SAFE_MARGIN_SUBBOUND_KINDS.has(sb.kind)
          || SAFE_MARGIN_ERROR_TYPES.has(nodeType)
        );
        if (appliesSafeMargin) {
          if (sb.x < safeX - 0.5 || sbR > W - safeX + 0.5 || sb.y < safeY - 0.5 || sbB > maxBottom + 0.5) {
            const isErr = SAFE_MARGIN_ERROR_TYPES.has(nodeType) || SAFE_MARGIN_SUBBOUND_KINDS.has(sb.kind);
            violations.push({
              frame,
              severity: isErr ? 'error' : 'warning',
              rule: 'safe-margin',
              nodeIds: [nodeId],
              details: {
                nodeType,
                subBoundId: sb.id,
                kind: sb.kind ?? null,
                bounds: sb,
                safeBox: { left: safeX, top: safeY, right: W - safeX, bottom: maxBottom },
                hasTimelineRuler: hasVisibleRuler,
              },
            });
          }
        }
      }
    }

    // 4. Intentional Intra-Component Overlap Whitelist + Collision Detection
    const nodeOverlapExempt = (
      COMPOUND_OVERLAP_EXEMPT_TYPES.has(nodeType)
      || entry.allowOverlap === true
      || nodeMeta.allowOverlap === true
    );
    if (nodeOverlapExempt || screenSubs.length < 2) continue;

    for (let i = 0; i < screenSubs.length; i++) {
      const a = screenSubs[i];
      if (a.width <= 0 || a.height <= 0 || a.allowOverlap === true) continue;
      if (STRUCTURAL_SUBBOUND_KINDS.has(a.kind)) continue;

      for (let j = i + 1; j < screenSubs.length; j++) {
        const b = screenSubs[j];
        if (b.width <= 0 || b.height <= 0 || b.allowOverlap === true) continue;
        if (STRUCTURAL_SUBBOUND_KINDS.has(b.kind)) continue;

        const aIsCheckedKind = (
          OVERLAP_CHECKED_SUBBOUND_KINDS.has(a.kind)
          || (nodeType === 'NeuralNetViz' && NEURAL_NET_PANEL_IDS.has(a.id))
          || (!a.kind && !b.kind)
        );
        const bIsCheckedKind = (
          OVERLAP_CHECKED_SUBBOUND_KINDS.has(b.kind)
          || (nodeType === 'NeuralNetViz' && NEURAL_NET_PANEL_IDS.has(b.id))
          || (!a.kind && !b.kind)
        );
        if (!aIsCheckedKind || !bIsCheckedKind) continue;

        if (
          (OUTER_CONTAINMENT_SUBBOUND_KINDS.has(a.kind) && boxContainsWithEps(a, b))
          || (OUTER_CONTAINMENT_SUBBOUND_KINDS.has(b.kind) && boxContainsWithEps(b, a))
        ) {
          continue;
        }

        const ox1 = Math.max(a.x, b.x);
        const oy1 = Math.max(a.y, b.y);
        const ox2 = Math.min(a.x + a.width, b.x + b.width);
        const oy2 = Math.min(a.y + a.height, b.y + b.height);
        const overlapW = ox2 - ox1;
        const overlapH = oy2 - oy1;
        const area = overlapW > 0 && overlapH > 0 ? overlapW * overlapH : 0;

        if (area > 4 && Math.min(overlapW, overlapH) > 2) {
          intraOverlapCount += 1;
          violations.push({
            frame,
            severity: 'error',
            rule: 'compound-subbound-overlap',
            nodeIds: [nodeId],
            details: {
              nodeType,
              subBoundIds: [a.id, b.id],
              kinds: [a.kind ?? null, b.kind ?? null],
              areaPx: Number(area.toFixed(2)),
              overlapW: Number(overlapW.toFixed(2)),
              overlapH: Number(overlapH.toFixed(2)),
              boxA: a,
              boxB: b,
            },
          });
        }
      }
    }
  }

  const errors = violations.filter((v) => v.severity === 'error');
  const warnings = violations.filter((v) => v.severity === 'warning');

  return {
    auditor: 'visual',
    passed: errors.length === 0,
    frame,
    errors,
    warnings,
    violations,
    metrics: {
      nodesWithSubBounds,
      totalSubBoundsChecked,
      intraOverlapCount,
    },
  };
}

function buildWindowsFromWaypoints(waypoints) {
  const sorted = waypoints
    .filter((wp) => wp && typeof wp === 'object' && Number.isFinite(wp.at))
    .slice()
    .sort((a, b) => a.at - b.at);
  const windows = [];

  for (let i = 0; i < sorted.length; i++) {
    const wp = sorted[i];
    const next = sorted[i + 1] ?? null;
    const wpId = String(wp.id ?? `wp_${String(i + 1).padStart(2, '0')}`).normalize('NFC');
    const zoneId = wp.zoneId != null ? String(wp.zoneId).normalize('NFC') : null;
    const at = Math.max(0, Number(wp.at));
    const flightDuration = Math.max(0, Number(wp.flightDuration ?? 0));
    const flightEnd = at + flightDuration;
    const dwellEnd = next
      ? Math.max(flightEnd, Number(next.at))
      : flightEnd + Math.max(0, Number(wp.dwellDuration ?? 0));

    if (flightDuration > 1e-4) {
      windows.push({
        kind: 'flight',
        waypointId: wpId,
        zoneId,
        startSec: at,
        endSec: flightEnd,
        x: Number(wp.x ?? 0),
        y: Number(wp.y ?? 0),
        zoom: Number(wp.zoom ?? 1),
      });
    }

    if (dwellEnd >= flightEnd - 1e-6) {
      windows.push({
        kind: 'dwell',
        waypointId: wpId,
        zoneId,
        startSec: flightEnd,
        endSec: dwellEnd,
        landingSec: flightEnd,
        x: Number(wp.x ?? 0),
        y: Number(wp.y ?? 0),
        zoom: Number(wp.zoom ?? 1),
      });
    }
  }
  return windows;
}

function discoverSpatialPanWindows(stage, journeyOrTimeline = null, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const journeyObj = (
    opts.journey && Array.isArray(opts.journey.waypoints) ? opts.journey
      : (journeyOrTimeline && Array.isArray(journeyOrTimeline.waypoints) ? journeyOrTimeline
        : (stage?.meta?.cameraJourney && Array.isArray(stage.meta.cameraJourney.waypoints) ? stage.meta.cameraJourney
          : (stage?.meta?.fremionSpatialWorld?.journey && Array.isArray(stage.meta.fremionSpatialWorld.journey.waypoints)
            ? stage.meta.fremionSpatialWorld.journey
            : null)))
  );

  let rawWaypoints = journeyObj?.waypoints ?? null;
  if (!rawWaypoints && Array.isArray(stage?.meta?.fremionSpatialWorld?.waypoints)) {
    rawWaypoints = stage.meta.fremionSpatialWorld.waypoints;
  }

  if (Array.isArray(rawWaypoints) && rawWaypoints.length > 0) {
    const windows = buildWindowsFromWaypoints(rawWaypoints);
    return {
      active: windows.length > 0,
      source: journeyObj ? 'journey' : 'stage.meta',
      journey: journeyObj,
      windows,
    };
  }

  const timeline = (
    opts.timeline && Array.isArray(opts.timeline.actions) ? opts.timeline
      : (journeyOrTimeline && Array.isArray(journeyOrTimeline.actions) ? journeyOrTimeline : null)
  );
  if (timeline && Array.isArray(timeline.actions)) {
    const isCameraTarget = (target) => Boolean(
      target
      && typeof target === 'object'
      && (
        (stage?.camera && target === stage.camera)
        || target.type === 'Camera'
        || target.constructor?.name === 'Camera'
      ),
    );

    const sfxLabelByStart = new Map();
    if (Array.isArray(timeline.sfxEvents)) {
      for (const sfx of timeline.sfxEvents) {
        if (!sfx || typeof sfx.label !== 'string') continue;
        const m = sfx.label.match(/^(.*)_(flight|dwell)$/);
        if (m && Number.isFinite(sfx.time)) {
          sfxLabelByStart.set(Math.round(sfx.time * 1000), { wpId: m[1].normalize('NFC'), kind: m[2] });
        }
      }
    }

    const windows = [];
    const camRef = stage?.camera ?? timeline._cameras?.values().next().value ?? null;
    const savedCam = camRef ? {
      x: camRef.x,
      y: camRef.y,
      zoom: camRef.zoom,
      rotation: camRef.rotation,
      driftAmp: camRef.driftAmp,
      driftSpeed: camRef.driftSpeed,
    } : null;

    let hasFlight = false;
    let hasLabeledJourneyWindow = false;
    try {
      let wpSeq = 0;
      for (const act of timeline.actions) {
        if (!act || !isCameraTarget(act.target)) continue;
        const startSec = Number(act.start ?? 0);
        const duration = Number(act.duration ?? 0);
        const endSec = Number.isFinite(act.end) ? act.end : startSec + Math.max(0, duration);
        if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec < startSec) continue;

        const rawLabel = typeof act.label === 'string'
          ? act.label
          : (typeof act.meta?.label === 'string' ? act.meta.label : null);
        const labelMatch = rawLabel ? rawLabel.match(/^(.*)_(flight|dwell)$/) : null;
        const sfxMatch = sfxLabelByStart.get(Math.round(startSec * 1000)) ?? null;

        let kind = labelMatch?.[2] ?? sfxMatch?.kind ?? null;
        let wpId = labelMatch?.[1]?.normalize('NFC') ?? sfxMatch?.wpId ?? null;
        if (labelMatch || sfxMatch) {
          hasLabeledJourneyWindow = true;
        }

        if (!kind && typeof act.fn === 'function' && camRef && endSec - startSec > 1e-4) {
          act.fn(0.01, startSec + (endSec - startSec) * 0.01);
          const x0 = Number(camRef.x ?? 0);
          const y0 = Number(camRef.y ?? 0);
          const z0 = Math.max(0.05, Number(camRef.zoom ?? 1));
          const r0 = Number(camRef.rotation ?? 0);
          act.fn(0.99, startSec + (endSec - startSec) * 0.99);
          const x1 = Number(camRef.x ?? 0);
          const y1 = Number(camRef.y ?? 0);
          const z1 = Math.max(0.05, Number(camRef.zoom ?? 1));
          const r1 = Number(camRef.rotation ?? 0);
          const moved = (
            Math.hypot(x1 - x0, y1 - y0) > 10
            || Math.abs(Math.log(z1 / z0)) > 0.05
            || Math.abs(r1 - r0) > 0.02
          );
          kind = moved ? 'flight' : 'dwell';
        }

        if (!kind) continue;
        if (kind === 'flight') {
          if (endSec - startSec <= 1e-4) continue;
          hasFlight = true;
        }
        if (!wpId) {
          wpSeq += 1;
          wpId = `wp_${String(wpSeq).padStart(2, '0')}`;
        }
        windows.push({
          kind,
          waypointId: wpId,
          zoneId: null,
          startSec,
          endSec,
          ...(kind === 'dwell' ? { landingSec: startSec } : {}),
        });
      }
    } finally {
      if (savedCam && camRef) {
        camRef.x = savedCam.x;
        camRef.y = savedCam.y;
        camRef.zoom = savedCam.zoom;
        camRef.rotation = savedCam.rotation;
        camRef.driftAmp = savedCam.driftAmp;
        camRef.driftSpeed = savedCam.driftSpeed;
      }
    }

    if (Array.isArray(timeline.tweens)) {
      const camTweens = timeline.tweens.filter(
        (tw) => tw && isCameraTarget(tw.target) && tw.props && (
          'x' in tw.props || 'y' in tw.props || 'zoom' in tw.props || 'rotation' in tw.props
        ),
      );
      for (let i = 0; i < camTweens.length; i++) {
        const tw = camTweens[i];
        const startSec = Number(tw.start ?? 0);
        const endSec = Number(tw.end ?? startSec + Number(tw.duration ?? 0));
        if (endSec - startSec > 1e-4) {
          hasFlight = true;
          windows.push({
            kind: 'flight',
            waypointId: `cam_tween_${i + 1}`,
            zoneId: null,
            startSec,
            endSec,
          });
        }
      }
    }

    windows.sort((a, b) => (a.startSec - b.startSec) || (a.kind === 'flight' ? -1 : 1));
    if ((hasFlight || hasLabeledJourneyWindow) && windows.length > 0) {
      return {
        active: true,
        source: 'timeline.actions',
        journey: null,
        windows,
      };
    }
  }

  return {
    active: false,
    source: null,
    journey: null,
    windows: [],
  };
}

function classifyTimeAgainstWindows(t, windows) {
  let activeFlight = null;
  let activeDwell = null;
  for (const w of windows) {
    if (w.kind === 'flight' && t > w.startSec + 1e-4 && t < w.endSec - 1e-4) {
      activeFlight = w;
      break;
    }
  }
  if (!activeFlight) {
    for (const w of windows) {
      if (w.kind === 'dwell' && t >= w.startSec - 1e-4 && t <= w.endSec + 1e-4) {
        activeDwell = w;
        break;
      }
    }
  }
  return { activeFlight, activeDwell };
}

/**
 * Audit `CameraJourney` spatial pan & dwell/landing windows across a Stage.
 * Distinguishes transient mid-flight edge crossings from stationary landing/dangling label violations.
 */
export function auditSpatialPanWindows(stage, journeyOrTimeline = null, frames = null, options = {}) {
  if (!stage || typeof stage !== 'object' || !stage.root || !Number.isFinite(stage.width) || !Number.isFinite(stage.height)) {
    throw new TypeError('auditSpatialPanWindows requires a valid Stage instance');
  }
  if (
    journeyOrTimeline !== null
    && journeyOrTimeline !== undefined
    && (typeof journeyOrTimeline !== 'object' || Array.isArray(journeyOrTimeline))
  ) {
    throw new TypeError('auditSpatialPanWindows journeyOrTimeline must be a CameraJourney, Timeline, or null');
  }
  if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
    throw new TypeError('auditSpatialPanWindows options must be a plain object');
  }
  const opts = options ?? {};

  const timeline = (
    opts.timeline && typeof opts.timeline.evaluateFrame === 'function' ? opts.timeline
      : (journeyOrTimeline && typeof journeyOrTimeline.evaluateFrame === 'function' ? journeyOrTimeline : null)
  );

  const panInfo = discoverSpatialPanWindows(stage, journeyOrTimeline, opts);
  if (!panInfo.active) {
    return {
      auditor: 'visual',
      passed: true,
      active: false,
      windows: [],
      errors: [],
      warnings: [],
      violations: [],
      sampledFrames: [],
      metrics: {
        windowCount: 0,
        flightCount: 0,
        dwellCount: 0,
        suppressedFlightCrossings: 0,
      },
    };
  }

  const fps = stage.fps || timeline?.fps || LAYOUT.fps || 60;
  const W = stage.width;
  const H = stage.height;
  const safeX = opts.safeX ?? LAYOUT.safeX;
  const safeY = opts.safeY ?? LAYOUT.safeY;
  const rulerHeight = opts.rulerHeight ?? LAYOUT.rulerHeight;

  let sampledFrames;
  if (frames !== null && frames !== undefined) {
    sampledFrames = normalizeFramesInput(frames);
  } else {
    const resolvedDurationInFrames = Number.isInteger(opts.durationInFrames) && opts.durationInFrames > 0
      ? opts.durationInFrames
      : (Number.isInteger(stage.durationInFrames) && stage.durationInFrames > 0
        ? stage.durationInFrames
        : (timeline && typeof timeline.getDuration === 'function' && Number.isFinite(timeline.getDuration()) && timeline.getDuration() > 0
          ? Math.max(1, Math.round(timeline.getDuration() * fps))
          : null));
    const maxSampleFrame = resolvedDurationInFrames !== null ? Math.max(0, resolvedDurationInFrames - 1) : Infinity;
    const clampSampleFrame = (fr) => Math.min(maxSampleFrame, Math.max(0, fr));
    const auto = new Set();
    for (const w of panInfo.windows) {
      if (w.kind === 'flight') {
        auto.add(clampSampleFrame(Math.round(((w.startSec + w.endSec) * 0.5) * fps)));
      } else {
        auto.add(clampSampleFrame(Math.round(w.startSec * fps)));
        auto.add(clampSampleFrame(Math.round(((w.startSec + w.endSec) * 0.5) * fps)));
        auto.add(clampSampleFrame(Math.round(w.endSec * fps)));
      }
    }
    sampledFrames = [...auto].sort((a, b) => a - b);
    if (sampledFrames.length === 0) sampledFrames = [0];
  }

  const violations = [];
  let suppressedFlightCrossings = 0;

  const savedCamera = stage.camera ? {
    x: stage.camera.x,
    y: stage.camera.y,
    zoom: stage.camera.zoom,
    rotation: stage.camera.rotation,
    driftAmp: stage.camera.driftAmp,
    driftSpeed: stage.camera.driftSpeed,
  } : null;

  try {
    for (const frame of sampledFrames) {
      const t = frame / fps;
      if (timeline) {
        if (!timeline._baked && typeof timeline.bake === 'function') timeline.bake();
        timeline.evaluateFrame(frame);
      } else if (panInfo.journey && typeof panInfo.journey.evaluateAt === 'function' && stage.camera) {
        const camState = panInfo.journey.evaluateAt(t);
        stage.camera.x = camState.x;
        stage.camera.y = camState.y;
        stage.camera.zoom = camState.zoom;
        stage.camera.rotation = camState.rotation;
        stage.camera.driftAmp = camState.driftAmp;
        stage.camera.driftSpeed = camState.driftSpeed;
      }
      if (typeof opts.evaluateFrame === 'function') {
        opts.evaluateFrame(frame);
      }
      if (typeof stage._syncMathLayer === 'function') {
        stage._syncMathLayer(t);
      }
      syncPreRenderTree(stage.root, t, stage);
      syncPreRenderTree(stage.hud, t, stage);

      let hasVisibleRuler = Boolean(opts.hasTimelineRuler);
      if (!hasVisibleRuler && stage.hud) {
        const seenHud = new WeakSet();
        const scanHud = (n) => {
          if (!n || seenHud.has(n)) return;
          seenHud.add(n);
          const nt = n.type || n.constructor?.name;
          if (nt === 'TimelineRuler' && n.visible !== false && (n.opacity ?? 1) > 0.15) {
            hasVisibleRuler = true;
          }
          if (n._planeNodes instanceof Map) {
            for (const pNode of n._planeNodes.values()) scanHud(pNode);
          }
          if (Array.isArray(n.children)) {
            for (const c of n.children) scanHud(c);
          }
        };
        scanHud(stage.hud);
      }
      const maxBottom = hasVisibleRuler ? H - rulerHeight : H - safeY;

      const { activeFlight, activeDwell } = classifyTimeAgainstWindows(t, panInfo.windows);

      const computeHostedScreenBounds = (node, hostMat, hostParallax, hostClipBounds = null) => {
        let bounds;
        if (!hostMat) {
          bounds = typeof node.getScreenBounds === 'function'
            ? node.getScreenBounds(stage.camera, W, H, t)
            : null;
        } else {
          const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
          const camMat = stage.camera
            ? stage.camera.getTransformMatrix(W, H, t, effParallax)
            : [1, 0, 0, 1, W * 0.5, H * 0.5];
          const worldMat = typeof node.getWorldMatrix === 'function'
            ? mulMatrix(hostMat, node.getWorldMatrix())
            : hostMat;
          const screenMat = mulMatrix(camMat, worldMat);
          const lb = typeof node.getLocalBounds === 'function'
            ? node.getLocalBounds(t, stage)
            : { x: 0, y: 0, width: 0, height: 0 };
          const lx = lb?.x ?? 0;
          const ly = lb?.y ?? 0;
          const lw = lb?.width ?? 0;
          const lh = lb?.height ?? 0;
          const p1 = transformPoint(screenMat, lx, ly);
          const p2 = transformPoint(screenMat, lx + lw, ly);
          const p3 = transformPoint(screenMat, lx + lw, ly + lh);
          const p4 = transformPoint(screenMat, lx, ly + lh);
          const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
          const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
          const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
          const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
          bounds = { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
        }
        if (bounds && hostClipBounds) {
          const x0 = Math.max(bounds.x, hostClipBounds.x);
          const y0 = Math.max(bounds.y, hostClipBounds.y);
          const x1 = Math.min(bounds.x + bounds.width, hostClipBounds.x + hostClipBounds.width);
          const y1 = Math.min(bounds.y + bounds.height, hostClipBounds.y + hostClipBounds.height);
          bounds = { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
        }
        return bounds;
      };

      const worldNodes = [];
      const visitedWorld = new WeakSet();
      const collectWorld = (
        node,
        parentVisible,
        parentOpacity,
        parentZone = null,
        hostMat = null,
        hostParallax = null,
        mpmHost = null,
        hostClipBounds = null,
      ) => {
        if (!node || visitedWorld.has(node)) return;
        visitedWorld.add(node);
        const effectiveVisible = parentVisible && node.visible !== false;
        const effectiveOpacity = parentOpacity * clamp(node.opacity ?? 1, 0, 1);
        if (!effectiveVisible || effectiveOpacity <= 0.15) return;

        const nodeType = node.type || node.constructor?.name || 'Node';
        const isContainerOnly = CONTAINER_ONLY_TYPES.has(nodeType) || node.id === 'stage_root' || node.id === 'stage_hud';
        const isBackdrop = Boolean(node.meta?.isBackdrop);
        const zone = node.meta?.spatialZone ?? parentZone;

        let nodeBounds = null;
        if (!isContainerOnly && !isBackdrop && nodeType !== 'TimelineRuler') {
          nodeBounds = computeHostedScreenBounds(node, hostMat, hostParallax, hostClipBounds);
          if (nodeBounds && Number.isFinite(nodeBounds.x) && Number.isFinite(nodeBounds.y) && (nodeBounds.width > 0 || nodeBounds.height > 0)) {
            if (!isCompletelyOffscreen(nodeBounds, W, H)) {
              worldNodes.push({
                node,
                id: node.id,
                type: nodeType,
                bounds: nodeBounds,
                allowOverlap: Boolean(node.meta?.allowOverlap),
                allowSafeMargin: Boolean(node.meta?.allowSafeMargin),
                axesAncestor: findAxesAncestor(node),
                svgAncestor: findSvgMobjectAncestor(node),
                spatialZone: zone,
                mpmHost,
              });
            }
          }
        }
        if (node._planeNodes instanceof Map) {
          const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
          const mpmMat = typeof node.getWorldMatrix === 'function'
            ? node.getWorldMatrix()
            : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
          const baseHostMat = hostMat ? mulMatrix(hostMat, mpmMat) : mpmMat;
          const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
          const nextClip = node.clipToBounds ? (nodeBounds ?? hostClipBounds) : hostClipBounds;
          const sortedEntries = [...node._planeNodes.entries()].sort((ea, eb) => {
            const pa = planeMap?.get(ea[0]);
            const pb = planeMap?.get(eb[0]);
            return ((pb?.depth ?? 0) - (pa?.depth ?? 0)) || ((pa?.order ?? 0) - (pb?.order ?? 0));
          });
          for (const [pId, pNode] of sortedEntries) {
            const planeSpec = planeMap?.get(pId);
            if (planeSpec && (planeSpec.visible === false || (planeSpec.opacity ?? 1) <= 0.15)) continue;
            let dx = 0;
            let dy = 0;
            if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
              const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
              dx = Number.isFinite(off?.dx) ? off.dx : 0;
              dy = Number.isFinite(off?.dy) ? off.dy : 0;
            }
            const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
            const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
            const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
            const planeOpacity = effectiveOpacity * clamp(planeSpec?.opacity ?? 1, 0, 1);
            collectWorld(pNode, effectiveVisible, planeOpacity, zone, nextHostMat, effParallax, mpmHost ?? node, nextClip);
          }
        }
        if (Array.isArray(node.children)) {
          const isRoot = node === stage.root;
          const ordered = isRoot
            ? node.children.slice().sort((ca, cb) => {
                const oa = ca?.overlay === true ? 1 : 0;
                const ob = cb?.overlay === true ? 1 : 0;
                if (oa !== ob) return oa - ob;
                if (oa === 0) {
                  const pa = typeof ca?.getEffectiveParallax === 'function' ? ca.getEffectiveParallax() : (ca?.parallax ?? 1);
                  const pb = typeof cb?.getEffectiveParallax === 'function' ? cb.getEffectiveParallax() : (cb?.parallax ?? 1);
                  if (pa !== pb) return pa - pb;
                }
                return (ca?.zIndex ?? 0) - (cb?.zIndex ?? 0);
              })
            : node.children.slice().sort((ca, cb) => (ca?.zIndex ?? 0) - (cb?.zIndex ?? 0));
          for (const ch of ordered) {
            collectWorld(ch, effectiveVisible, effectiveOpacity, zone, hostMat, hostParallax, mpmHost, hostClipBounds);
          }
        }
      };
      collectWorld(stage.root, true, 1, null);

      if (activeFlight) {
        for (let i = 0; i < worldNodes.length; i++) {
          const a = worldNodes[i];
          const b = a.bounds;
          const crossesBorder = (
            b.x < safeX - 0.5
            || b.x + b.width > W - safeX + 0.5
            || b.y < safeY - 0.5
            || b.y + b.height > maxBottom + 0.5
          );
          if (crossesBorder) {
            suppressedFlightCrossings += 1;
          }

          // Text occluded mid-canvas behind an unintended foreground box during flight is still flagged
          if (TEXT_CONTRAST_TYPES.has(a.type) && !a.allowOverlap) {
            const insideSafe = (
              b.x >= safeX - 0.5
              && b.x + b.width <= W - safeX + 0.5
              && b.y >= safeY - 0.5
              && b.y + b.height <= maxBottom + 0.5
            );
            if (!insideSafe) continue;

            for (let j = i + 1; j < worldNodes.length; j++) {
              const other = worldNodes[j];
              if (other.allowOverlap || isAncestor(a.node, other.node) || isAncestor(other.node, a.node)) continue;
              if (a.mpmHost && (a.mpmHost === other.node || a.mpmHost === other.mpmHost)) continue;
              if (other.mpmHost && other.mpmHost === a.node) continue;
              if (a.axesAncestor && a.axesAncestor === other.axesAncestor) continue;
              if (a.svgAncestor && a.svgAncestor === other.svgAncestor) continue;
              const area = intersectionArea(b, other.bounds);
              if (area > 4) {
                violations.push({
                  frame,
                  severity: 'error',
                  rule: 'spatial-pan-midflight-occlusion',
                  nodeIds: [a.id, other.id],
                  details: {
                    waypointId: activeFlight.waypointId,
                    areaPx: Number(area.toFixed(2)),
                    textBounds: b,
                    occluderBounds: other.bounds,
                  },
                });
              }
            }
          }
        }
      } else {
        // Stationary dwell / landing frame
        const wpId = activeDwell?.waypointId ?? null;
        for (const entry of worldNodes) {
          if (entry.allowSafeMargin) continue;
          if (!SAFE_MARGIN_ERROR_TYPES.has(entry.type) && !TEXT_CONTRAST_TYPES.has(entry.type)) continue;
          const b = entry.bounds;
          const right = b.x + b.width;
          const bottom = b.y + b.height;

          if (b.x < -0.5 || b.y < -0.5 || right > W + 0.5 || bottom > H + 0.5) {
            violations.push({
              frame,
              severity: 'error',
              rule: 'spatial-pan-landing-clip',
              nodeIds: [entry.id],
              details: {
                waypointId: wpId,
                nodeType: entry.type,
                spatialZone: entry.spatialZone,
                bounds: b,
                stageWidth: W,
                stageHeight: H,
              },
            });
          } else if (b.x < safeX - 0.5 || right > W - safeX + 0.5 || b.y < safeY - 0.5 || bottom > maxBottom + 0.5) {
            violations.push({
              frame,
              severity: 'error',
              rule: 'spatial-pan-dangling-label',
              nodeIds: [entry.id],
              details: {
                waypointId: wpId,
                nodeType: entry.type,
                spatialZone: entry.spatialZone,
                bounds: b,
                safeBox: { left: safeX, top: safeY, right: W - safeX, bottom: maxBottom },
              },
            });
          }
        }
      }
    }
  } finally {
    if (savedCamera && stage.camera) {
      stage.camera.x = savedCamera.x;
      stage.camera.y = savedCamera.y;
      stage.camera.zoom = savedCamera.zoom;
      stage.camera.rotation = savedCamera.rotation;
      stage.camera.driftAmp = savedCamera.driftAmp;
      stage.camera.driftSpeed = savedCamera.driftSpeed;
    }
  }

  const errors = violations.filter((v) => v.severity === 'error');
  const warnings = violations.filter((v) => v.severity === 'warning');
  const flightCount = panInfo.windows.filter((w) => w.kind === 'flight').length;
  const dwellCount = panInfo.windows.filter((w) => w.kind === 'dwell').length;

  return {
    auditor: 'visual',
    passed: errors.length === 0,
    active: true,
    windows: panInfo.windows,
    errors,
    warnings,
    violations,
    sampledFrames,
    metrics: {
      windowCount: panInfo.windows.length,
      flightCount,
      dwellCount,
      suppressedFlightCrossings,
    },
  };
}

/**
 * Pass 1 — Geometry Audit (World + Screen + #fm-math-layer Bounds).
 */
export function auditSceneGeometry(stage, timelineOrOpts, frames = [0], options = {}) {
  if (!stage || typeof stage !== 'object' || !stage.root || !Number.isFinite(stage.width) || !Number.isFinite(stage.height) || stage.width <= 0 || stage.height <= 0) {
    throw new TypeError('auditSceneGeometry requires a valid Stage instance');
  }

  const isTimeline = Boolean(
    timelineOrOpts
    && typeof timelineOrOpts === 'object'
    && typeof timelineOrOpts.evaluateFrame === 'function',
  );
  const isFrameOptsObj = Boolean(
    !isTimeline
    && timelineOrOpts
    && typeof timelineOrOpts === 'object'
    && !Array.isArray(timelineOrOpts)
    && ('frame' in timelineOrOpts || 'frames' in timelineOrOpts || 'timeline' in timelineOrOpts),
  );

  if (!isTimeline && !isFrameOptsObj) {
    throw new TypeError('auditSceneGeometry requires a valid Timeline instance');
  }

  let timeline = null;
  let framesArg = frames;
  let opts = options && typeof options === 'object' ? options : {};

  if (isTimeline) {
    timeline = timelineOrOpts;
  } else {
    if (timelineOrOpts.timeline !== undefined && timelineOrOpts.timeline !== null) {
      if (typeof timelineOrOpts.timeline !== 'object' || typeof timelineOrOpts.timeline.evaluateFrame !== 'function') {
        throw new TypeError('auditSceneGeometry options.timeline must be a valid Timeline instance');
      }
      timeline = timelineOrOpts.timeline;
    }

    if (timelineOrOpts.frames !== undefined) {
      framesArg = timelineOrOpts.frames;
    } else if (timelineOrOpts.frame !== undefined) {
      framesArg = [timelineOrOpts.frame];
    }

    const extraOpts = (!Array.isArray(frames) && frames && typeof frames === 'object') ? frames : null;
    opts = { ...timelineOrOpts, ...extraOpts, ...opts };
  }

  if (isFrameOptsObj && timelineOrOpts.frame !== undefined && timelineOrOpts.frames !== undefined) {
    normalizeFramesInput([timelineOrOpts.frame]);
  }

  const sampledFrames = normalizeFramesInput(framesArg);
  const W = stage.width;
  const H = stage.height;
  const fps = stage.fps || timeline?.fps || LAYOUT.fps || 60;
  const safeX = opts.safeX ?? LAYOUT.safeX;
  const safeY = opts.safeY ?? LAYOUT.safeY;
  const rulerHeight = opts.rulerHeight ?? LAYOUT.rulerHeight;

  const violations = [];
  const geometryPerFrame = [];
  let minNegativeSpaceRatio = 1;
  let maxOverlapAreaPx = 0;

  const panInfo = opts.checkSpatialPan !== false
    ? discoverSpatialPanWindows(stage, timeline, opts)
    : { active: false, windows: [] };

  for (const frame of sampledFrames) {
    if (timeline) {
      timeline.evaluateFrame(frame);
    }
    if (typeof opts.evaluateFrame === 'function') {
      opts.evaluateFrame(frame);
    }
    const t = frame / fps;
    if (typeof stage._syncMathLayer === 'function') {
      stage._syncMathLayer(t);
    }
    syncPreRenderTree(stage.root, t, stage);
    syncPreRenderTree(stage.hud, t, stage);

    const { activeFlight } = panInfo.active
      ? classifyTimeAgainstWindows(t, panInfo.windows)
      : { activeFlight: null };
    const inFlightWindow = Boolean(activeFlight);

    const activeNodes = [];
    let hasVisibleRuler = Boolean(opts.hasTimelineRuler);
    const multiCam = isMultiCamera(stage.camera);

    const clipBoundsToRect = (bounds, clipRect) => {
      if (!bounds || !clipRect) return bounds;
      const x0 = Math.max(bounds.x, clipRect.x);
      const y0 = Math.max(bounds.y, clipRect.y);
      const x1 = Math.min(bounds.x + bounds.width, clipRect.x + clipRect.width);
      const y1 = Math.min(bounds.y + bounds.height, clipRect.y + clipRect.height);
      return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
    };

    const runGeoPass = (pass) => {
      const visitedGeoNodes = new WeakSet();
      const passCam = pass.camera;
      const passRect = pass.rect;
      const passW = passRect.width;
      const passH = passRect.height;
      const passOffX = passRect.x;
      const passOffY = passRect.y;
      const filterFn = pass.filterFn;

      const computeGeoScreenBounds = (node, hostMat, hostParallax, hostClipBounds = null) => {
        let bounds;
        if (!hostMat) {
          bounds = typeof node.getScreenBounds === 'function'
            ? node.getScreenBounds(passCam, passW, passH, t)
            : { x: 0, y: 0, width: 0, height: 0 };
        } else {
          const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
          const camMat = passCam
            ? passCam.getTransformMatrix(passW, passH, t, effParallax)
            : [1, 0, 0, 1, passW * 0.5, passH * 0.5];
          const worldMat = typeof node.getWorldMatrix === 'function'
            ? mulMatrix(hostMat, node.getWorldMatrix())
            : hostMat;
          const screenMat = mulMatrix(camMat, worldMat);
          const lb = typeof node.getLocalBounds === 'function'
            ? node.getLocalBounds(t, stage)
            : { x: 0, y: 0, width: 0, height: 0 };
          const lx = lb?.x ?? 0;
          const ly = lb?.y ?? 0;
          const lw = lb?.width ?? 0;
          const lh = lb?.height ?? 0;
          const p1 = transformPoint(screenMat, lx, ly);
          const p2 = transformPoint(screenMat, lx + lw, ly);
          const p3 = transformPoint(screenMat, lx + lw, ly + lh);
          const p4 = transformPoint(screenMat, lx, ly + lh);
          const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
          const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
          const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
          const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
          bounds = { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
        }
        if (bounds && (passOffX !== 0 || passOffY !== 0)) {
          bounds = {
            x: bounds.x + passOffX,
            y: bounds.y + passOffY,
            width: bounds.width,
            height: bounds.height,
          };
        }
        if (bounds && hostClipBounds) {
          bounds = clipBoundsToRect(bounds, hostClipBounds);
        }
        return bounds;
      };

      const visit = (
        node,
        parentVisible,
        parentOpacity,
        isHud,
        parentSpatialZone = null,
        parentAllowOffscreen = true,
        hostMat = null,
        hostParallax = null,
        mpmHost = null,
        hostClipBounds = null,
      ) => {
        if (!node || visitedGeoNodes.has(node)) return;
        visitedGeoNodes.add(node);
        const isRootContainer = node.id === 'stage_root' || node.id === 'stage_hud';
        if (filterFn && !isRootContainer && !filterFn(node)) return;
        const effectiveVisible = parentVisible && node.visible !== false;
        const effectiveOpacity = parentOpacity * clamp(node.opacity ?? 1, 0, 1);
        const nodeType = node.type || node.constructor?.name || 'Node';
        const isBackdrop = Boolean(node.meta?.isBackdrop);
        const isContainerOnly = CONTAINER_ONLY_TYPES.has(nodeType) || isRootContainer;
        const resolvedSpatialZone = node.meta?.spatialZone != null ? node.meta.spatialZone : parentSpatialZone;
        const resolvedAllowOffscreen = node.meta?.allowOffscreen === false ? false : parentAllowOffscreen;

        if (nodeType === 'TimelineRuler' && effectiveVisible && effectiveOpacity > 0.15) {
          hasVisibleRuler = true;
        }

        let nodeScreenBounds = null;
        if (!isContainerOnly && !isBackdrop && effectiveVisible && effectiveOpacity > 0.15) {
          const screenBounds = computeGeoScreenBounds(node, hostMat, hostParallax, hostClipBounds);
          nodeScreenBounds = screenBounds;

          const localBoundsForCull = {
            x: screenBounds.x - passOffX,
            y: screenBounds.y - passOffY,
            width: screenBounds.width,
            height: screenBounds.height,
          };
          const completelyOutsidePass = isCompletelyOffscreen(localBoundsForCull, passW, passH);
          const spatialOffscreenEligible = (resolvedSpatialZone != null && resolvedAllowOffscreen !== false)
            || opts.spatialWorld === true
            || panInfo.active;

          const buildEntry = () => {
            const entryMeta = node.meta ? { ...node.meta } : {};
            if (resolvedSpatialZone != null && entryMeta.spatialZone == null) {
              entryMeta.spatialZone = resolvedSpatialZone;
            }
            if (resolvedAllowOffscreen === false && entryMeta.allowOffscreen === undefined) {
              entryMeta.allowOffscreen = false;
            }
            let auditSubBounds = null;
            let rawAuditSubBounds = null;
            if (typeof node.getAuditSubBounds === 'function') {
              const rawSubs = node.getAuditSubBounds(frame, opts);
              if (Array.isArray(rawSubs) && rawSubs.length > 0) {
                rawAuditSubBounds = rawSubs;
                const effectiveParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function'
                  ? node.getEffectiveParallax()
                  : 1);
                const camMat = passCam
                  ? passCam.getTransformMatrix(passW, passH, t, effectiveParallax)
                  : [1, 0, 0, 1, passW * 0.5, passH * 0.5];
                const subScreenMat = hostMat ? mulMatrix(camMat, hostMat) : camMat;
                const mapped = [];
                for (const sb of rawSubs) {
                  if (!isValidSubBoundBox(sb)) {
                    continue;
                  }
                  let mappedSb = mapWorldSubBoundToScreen(
                    { ...sb, id: sb.id ?? `${node.id}_sub` },
                    subScreenMat,
                  );
                  if (passOffX !== 0 || passOffY !== 0) {
                    mappedSb = {
                      ...mappedSb,
                      x: mappedSb.x + passOffX,
                      y: mappedSb.y + passOffY,
                    };
                  }
                  if (hostClipBounds) {
                    const clipped = clipBoundsToRect(mappedSb, hostClipBounds);
                    mappedSb = { ...mappedSb, ...clipped };
                  }
                  mapped.push(mappedSb);
                }
                if (mapped.length > 0) {
                  auditSubBounds = mapped;
                }
              }
            }
            let domMathColors = null;
            if (nodeType === 'TransformMatchingMath' || nodeType === 'MathDerivation') {
              const colors = [];
              const pushFg = (c) => {
                if (typeof c === 'string' && c && !colors.includes(c)) colors.push(c);
              };
              const collectTransFg = (tm, rawP = tm?.progress) => {
                if (!tm || (!tm._sourceExpr && !tm._targetExpr)) return;
                const rawNum = Number(rawP ?? 0);
                const p = Number.isFinite(rawNum) ? clamp(rawNum, 0, 1) : 0;
                if (p < 1 - 1e-6 && tm._sourceExpr) pushFg(tm._sourceExpr.color ?? tm.color ?? PALETTE.inkPure);
                if (p > 1e-6 && tm._targetExpr) pushFg(tm._targetExpr.color ?? tm.color ?? PALETTE.inkPure);
              };
              if (nodeType === 'TransformMatchingMath') {
                collectTransFg(node, node.progress);
              } else if (typeof node.getStepProgress === 'function' && Array.isArray(node._transitions) && node._transitions.length > 0) {
                const info = node.getStepProgress();
                const activeTrans = node._transitions[info.transitionIndex] ?? node._transitions[0];
                collectTransFg(activeTrans, info.localProgress);
              }
              if (colors.length > 0) domMathColors = colors;
            }
            const vpSafeX = pass.viewportId !== null ? Math.min(safeX, passW * (safeX / W)) : safeX;
            const vpSafeY = pass.viewportId !== null ? Math.min(safeY, passH * (safeY / H)) : safeY;
            return {
              node,
              id: node.id,
              type: nodeType,
              isHud,
              isBackdrop,
              allowOverlap: Boolean(node.meta?.allowOverlap),
              visible: effectiveVisible,
              opacity: effectiveOpacity,
              screenBounds,
              clippedScreenBounds: pass.viewportId !== null ? clipBoundsToRect(screenBounds, passRect) : screenBounds,
              viewportId: pass.viewportId,
              viewportRect: passRect,
              viewportBg: pass.viewportBg,
              viewportSafeX: vpSafeX,
              viewportSafeY: vpSafeY,
              auditSubBounds,
              rawAuditSubBounds,
              axesAncestor: findAxesAncestor(node),
              svgAncestor: findSvgMobjectAncestor(node),
              mpmHost,
              chromaticColors: collectNodeChromaticColors(node),
              color: node.color ?? node.stroke ?? node.axisColor ?? null,
              ...(domMathColors ? { domMathColors } : {}),
              strokeColor: node.strokeColor ?? node.stroke ?? null,
              fill: node.fill ?? null,
              ...(nodeType === 'Angle' ? { hasLabel: Boolean(node.label) } : {}),
              meta: entryMeta,
            };
          };

          if (pass.viewportId !== null) {
            if (!completelyOutsidePass) {
              pass.visibleNodes.add(node);
              activeNodes.push(buildEntry());
            } else if (!spatialOffscreenEligible && !pass.offscreenCandidates.has(node)) {
              pass.offscreenCandidates.set(node, buildEntry());
            }
          } else if (!(spatialOffscreenEligible && completelyOutsidePass)) {
            activeNodes.push(buildEntry());
          }
        }

        if (node._planeNodes instanceof Map) {
          const planeMap = Array.isArray(node.planes) ? new Map(node.planes.map((p) => [p?.id, p])) : null;
          const mpmMat = typeof node.getWorldMatrix === 'function'
            ? node.getWorldMatrix()
            : [1, 0, 0, 1, node.x ?? 0, node.y ?? 0];
          const baseHostMat = hostMat ? mulMatrix(hostMat, mpmMat) : mpmMat;
          const effParallax = hostParallax ?? (typeof node.getEffectiveParallax === 'function' ? node.getEffectiveParallax() : 1);
          const nextClip = node.clipToBounds ? (nodeScreenBounds ?? hostClipBounds) : hostClipBounds;
          for (const [pId, pNode] of node._planeNodes.entries()) {
            const planeSpec = planeMap?.get(pId);
            if (planeSpec && (planeSpec.visible === false || (planeSpec.opacity ?? 1) <= 0.15)) continue;
            let dx = 0;
            let dy = 0;
            if (planeSpec && typeof node._computePlaneParallaxOffset === 'function') {
              const off = node._computePlaneParallaxOffset(planeSpec, stage, t);
              dx = Number.isFinite(off?.dx) ? off.dx : 0;
              dy = Number.isFinite(off?.dy) ? off.dy : 0;
            }
            const px = (Number.isFinite(planeSpec?.x) ? planeSpec.x : 0) + dx;
            const py = (Number.isFinite(planeSpec?.y) ? planeSpec.y : 0) + dy;
            const nextHostMat = mulMatrix(baseHostMat, [1, 0, 0, 1, px, py]);
            const planeOpacity = effectiveOpacity * clamp(planeSpec?.opacity ?? 1, 0, 1);
            visit(
              pNode,
              effectiveVisible,
              planeOpacity,
              isHud,
              resolvedSpatialZone,
              resolvedAllowOffscreen,
              nextHostMat,
              effParallax,
              mpmHost ?? node,
              nextClip,
            );
          }
        }

        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            visit(
              child,
              effectiveVisible,
              effectiveOpacity,
              isHud,
              resolvedSpatialZone,
              resolvedAllowOffscreen,
              hostMat,
              hostParallax,
              mpmHost,
              hostClipBounds,
            );
          }
        }
      };

      if (pass.includeWorld) {
        visit(stage.root, true, 1, false);
      }
      if (pass.includeHud && stage.hud) {
        visit(stage.hud, true, 1, true);
      }
    };

    if (multiCam) {
      const orderedVps = stage.camera.getOrderedViewports()
        .filter((vp) => vp && vp.visible !== false)
        .map((vp) => ({ vp, rect: vp.resolveRect(W, H) }))
        .filter(({ rect }) => rect && rect.width > 0 && rect.height > 0 && Number.isFinite(rect.x) && Number.isFinite(rect.y));

      const visibleNodes = new Set();
      const offscreenCandidates = new Map();

      for (const { vp, rect } of orderedVps) {
        runGeoPass({
          viewportId: vp.id,
          rect,
          camera: vp.camera,
          viewportBg: vp.bg ?? null,
          filterFn: typeof vp.nodeFilter === 'function' ? vp.nodeFilter : null,
          includeWorld: true,
          includeHud: vp.includeHud === true,
          visibleNodes,
          offscreenCandidates,
        });
      }

      const allIncludeHud = orderedVps.length > 0 && orderedVps.every(({ vp }) => vp.includeHud === true);
      if (!allIncludeHud && stage.hud) {
        runGeoPass({
          viewportId: null,
          rect: { x: 0, y: 0, width: W, height: H },
          camera: stage.camera,
          viewportBg: null,
          filterFn: null,
          includeWorld: false,
          includeHud: true,
          visibleNodes,
          offscreenCandidates,
        });
      }

      for (const [node, fallbackEntry] of offscreenCandidates.entries()) {
        if (!visibleNodes.has(node)) {
          activeNodes.push(fallbackEntry);
        }
      }
    } else {
      runGeoPass({
        viewportId: null,
        rect: { x: 0, y: 0, width: W, height: H },
        camera: stage.camera,
        viewportBg: null,
        filterFn: null,
        includeWorld: true,
        includeHud: Boolean(stage.hud),
        visibleNodes: new Set(),
        offscreenCandidates: new Map(),
      });
    }

    const maxBottom = hasVisibleRuler ? H - rulerHeight : H - safeY;

    const unclippedMultiNodes = new Set();
    const safeOkMultiNodes = new Set();
    if (multiCam) {
      for (const entry of activeNodes) {
        const b = entry.screenBounds;
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) {
          continue;
        }
        if (b.width <= 0 && b.height <= 0) continue;
        const r = entry.viewportRect ?? { x: 0, y: 0, width: W, height: H };
        const rx = r.x;
        const ry = r.y;
        const rRight = rx + r.width;
        const rBottom = ry + r.height;
        const right = b.x + b.width;
        const bottom = b.y + b.height;
        const clipped = b.x < rx - 0.5 || b.y < ry - 0.5 || right > rRight + 0.5 || bottom > rBottom + 0.5;
        let subClipped = false;
        if (!clipped && Array.isArray(entry.auditSubBounds) && entry.auditSubBounds.length > 0) {
          for (const sb of entry.auditSubBounds) {
            if (sb.width <= 0 && sb.height <= 0) continue;
            const sbR = sb.x + sb.width;
            const sbB = sb.y + sb.height;
            if (sb.x < rx - 0.5 || sb.y < ry - 0.5 || sbR > rRight + 0.5 || sbB > rBottom + 0.5) {
              subClipped = true;
              break;
            }
          }
        }
        if (!clipped && !subClipped) {
          unclippedMultiNodes.add(entry.node);
          const vpSafeX = entry.viewportSafeX ?? safeX;
          const vpSafeY = entry.viewportSafeY ?? safeY;
          const vpMaxBottom = (hasVisibleRuler && !entry.isHud && rBottom > H - rulerHeight)
            ? Math.min(rBottom - vpSafeY, H - rulerHeight)
            : (rBottom - vpSafeY);
          const safeLeft = rx + vpSafeX;
          const safeTop = ry + vpSafeY;
          const safeRight = rRight - vpSafeX;
          let safeBad = b.x < safeLeft - 0.5
            || right > safeRight + 0.5
            || b.y < safeTop - 0.5
            || bottom > vpMaxBottom + 0.5;
          if (!safeBad && Array.isArray(entry.auditSubBounds) && entry.auditSubBounds.length > 0) {
            for (const sb of entry.auditSubBounds) {
              if (sb.width <= 0 && sb.height <= 0) continue;
              const sbR = sb.x + sb.width;
              const sbB = sb.y + sb.height;
              if (sb.x < safeLeft - 0.5 || sbR > safeRight + 0.5 || sb.y < safeTop - 0.5 || sbB > vpMaxBottom + 0.5) {
                safeBad = true;
                break;
              }
            }
          }
          if (!safeBad) {
            safeOkMultiNodes.add(entry.node);
          }
        }
      }
    }

    // 1. Clipping & 2. Safe-Margin
    for (const entry of activeNodes) {
      const b = entry.screenBounds;
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) {
        continue;
      }
      if (b.width <= 0 && b.height <= 0) continue;

      const r = entry.viewportRect ?? { x: 0, y: 0, width: W, height: H };
      const rx = r.x;
      const ry = r.y;
      const rRight = rx + r.width;
      const rBottom = ry + r.height;
      const vpSafeX = entry.viewportSafeX ?? safeX;
      const vpSafeY = entry.viewportSafeY ?? safeY;
      const vpMaxBottom = entry.viewportId !== null
        ? ((hasVisibleRuler && !entry.isHud && rBottom > H - rulerHeight)
            ? Math.min(rBottom - vpSafeY, H - rulerHeight)
            : (rBottom - vpSafeY))
        : maxBottom;
      const vpDetails = entry.viewportId !== null ? { viewportId: entry.viewportId, viewportRect: r } : {};

      const suppressFlightMargins = inFlightWindow && !entry.isHud && entry.meta?.allowOffscreen !== false;
      const suppressSecondaryClip = multiCam && entry.viewportId !== null && unclippedMultiNodes.has(entry.node);
      const suppressSecondarySafe = multiCam && entry.viewportId !== null && safeOkMultiNodes.has(entry.node);
      const right = b.x + b.width;
      const bottom = b.y + b.height;
      let emittedClip = false;

      if (!suppressFlightMargins && !suppressSecondaryClip && (b.x < rx - 0.5 || b.y < ry - 0.5 || right > rRight + 0.5 || bottom > rBottom + 0.5)) {
        emittedClip = true;
        violations.push({
          frame,
          severity: 'error',
          rule: 'clipping',
          nodeIds: [entry.id],
          details: {
            ...vpDetails,
            bounds: b,
            stageWidth: W,
            stageHeight: H,
            edges: {
              left: b.x < rx - 0.5,
              top: b.y < ry - 0.5,
              right: right > rRight + 0.5,
              bottom: bottom > rBottom + 0.5,
            },
          },
        });
      } else if (!suppressFlightMargins && !suppressSecondaryClip && Array.isArray(entry.auditSubBounds) && entry.auditSubBounds.length > 0) {
        let firstClipped = null;
        let clippedCount = 0;
        for (const sb of entry.auditSubBounds) {
          if (sb.width <= 0 && sb.height <= 0) continue;
          const sbR = sb.x + sb.width;
          const sbB = sb.y + sb.height;
          if (sb.x < rx - 0.5 || sb.y < ry - 0.5 || sbR > rRight + 0.5 || sbB > rBottom + 0.5) {
            clippedCount += 1;
            if (!firstClipped) {
              firstClipped = {
                subBoundId: sb.id,
                bounds: sb,
                edges: {
                  left: sb.x < rx - 0.5,
                  top: sb.y < ry - 0.5,
                  right: sbR > rRight + 0.5,
                  bottom: sbB > rBottom + 0.5,
                },
              };
            }
          }
        }
        if (firstClipped) {
          emittedClip = true;
          violations.push({
            frame,
            severity: 'error',
            rule: 'clipping',
            nodeIds: [entry.id],
            details: {
              ...vpDetails,
              subBoundId: firstClipped.subBoundId,
              clippedCount,
              bounds: firstClipped.bounds,
              stageWidth: W,
              stageHeight: H,
              edges: firstClipped.edges,
            },
          });
        }
      }

      if (entry.type === 'TimelineRuler' || entry.meta?.allowSafeMargin || suppressFlightMargins || suppressSecondarySafe) continue;

      const safeLeft = rx + vpSafeX;
      const safeTop = ry + vpSafeY;
      const safeRight = rRight - vpSafeX;
      const violatesSafeX = b.x < safeLeft - 0.5 || right > safeRight + 0.5;
      const violatesSafeTop = b.y < safeTop - 0.5;
      const violatesSafeBottom = bottom > vpMaxBottom + 0.5;
      if (violatesSafeX || violatesSafeTop || violatesSafeBottom) {
        const isErrorType = SAFE_MARGIN_ERROR_TYPES.has(entry.type);
        violations.push({
          frame,
          severity: isErrorType ? 'error' : 'warning',
          rule: 'safe-margin',
          nodeIds: [entry.id],
          details: {
            ...vpDetails,
            nodeType: entry.type,
            bounds: b,
            safeBox: { left: safeLeft, top: safeTop, right: safeRight, bottom: vpMaxBottom },
            hasTimelineRuler: hasVisibleRuler,
          },
        });
      } else if (!emittedClip && Array.isArray(entry.auditSubBounds) && entry.auditSubBounds.length > 0) {
        let firstSubViolation = null;
        let subViolationCount = 0;
        for (const sb of entry.auditSubBounds) {
          if (sb.width <= 0 && sb.height <= 0) continue;
          const sbR = sb.x + sb.width;
          const sbB = sb.y + sb.height;
          if (sb.x < safeLeft - 0.5 || sbR > safeRight + 0.5 || sb.y < safeTop - 0.5 || sbB > vpMaxBottom + 0.5) {
            subViolationCount += 1;
            if (!firstSubViolation) firstSubViolation = sb;
          }
        }
        if (firstSubViolation) {
          const isErrorType = SAFE_MARGIN_ERROR_TYPES.has(entry.type);
          violations.push({
            frame,
            severity: isErrorType ? 'error' : 'warning',
            rule: 'safe-margin',
            nodeIds: [entry.id],
            details: {
              ...vpDetails,
              nodeType: entry.type,
              subBoundId: firstSubViolation.id,
              subViolationCount,
              bounds: firstSubViolation,
              safeBox: { left: safeLeft, top: safeTop, right: safeRight, bottom: vpMaxBottom },
              hasTimelineRuler: hasVisibleRuler,
            },
          });
        }
      }
    }

    // 2.5 Compound Sub-Bounds Validity & Intra-Component Overlap
    if (opts.checkCompoundSubBounds !== false) {
      const subRes = auditCompoundSubBounds(activeNodes, frame, {
        width: W,
        height: H,
        safeX,
        safeY,
        rulerHeight,
        hasTimelineRuler: hasVisibleRuler,
        fps,
        t,
        camera: stage.camera,
        coordinateSpace: 'screen',
        inFlightWindow,
        skipClippingCheck: true,
        skipSafeMarginCheck: true,
      });
      if (subRes.violations.length > 0) {
        violations.push(...subRes.violations);
      }
    }

    // 3. Pairwise Overlap
    let frameMaxOverlap = 0;
    for (let i = 0; i < activeNodes.length; i++) {
      const a = activeNodes[i];
      if (a.allowOverlap || a.isBackdrop) continue;
      const aBox = a.clippedScreenBounds ?? a.screenBounds;
      if (!aBox || aBox.width <= 0 || aBox.height <= 0) continue;

      for (let j = i + 1; j < activeNodes.length; j++) {
        const b = activeNodes[j];
        if (b.allowOverlap || b.isBackdrop) continue;
        if (a.node === b.node) continue;
        if (multiCam && a.viewportId !== null && b.viewportId !== null && a.viewportId !== b.viewportId) {
          continue;
        }
        const bBox = b.clippedScreenBounds ?? b.screenBounds;
        if (!bBox || bBox.width <= 0 || bBox.height <= 0) continue;

        // Exempt TimelineRuler HUD vs non-HUD (handled by safe-margin rule)
        if ((a.type === 'TimelineRuler' && !b.isHud) || (b.type === 'TimelineRuler' && !a.isHud)) {
          continue;
        }
        // Exempt ancestor / descendant pairs, MultiPlaneMedia host <-> plane pairs,
        // and Viewport3D <-> nodes pinned to that Viewport3D via pinNodeTo3D()
        if (isAncestor(a.node, b.node) || isAncestor(b.node, a.node)) {
          continue;
        }
        if (a.node?._pinnedViewport === b.node || b.node?._pinnedViewport === a.node) {
          continue;
        }
        if (a.mpmHost && (a.mpmHost === b.node || a.mpmHost === b.mpmHost)) {
          continue;
        }
        if (b.mpmHost && b.mpmHost === a.node) {
          continue;
        }
        // Exempt sibling vector shapes composing the same SvgMobject illustration
        if (a.svgAncestor && a.svgAncestor === b.svgAncestor) {
          continue;
        }
        // Exempt geometric curves/plots sharing the same Axes/NumberPlane coordinate plane,
        // and inline plot labels (contour/point/vector labels) overlapping sibling VectorPath curves
        // while keeping TextNode-vs-TextNode overlap checks intact.
        if (a.axesAncestor && a.axesAncestor === b.axesAncestor) {
          const aIsText = TEXT_CONTRAST_TYPES.has(a.type);
          const bIsText = TEXT_CONTRAST_TYPES.has(b.type);
          if (!aIsText && !bIsText) {
            continue;
          }
          const aIsPlotLabel = a.type === 'TextNode' && Boolean(a.meta?.isPlotLabel);
          const bIsPlotLabel = b.type === 'TextNode' && Boolean(b.meta?.isPlotLabel);
          const isAxesCurve = (t) => t === 'VectorPath' || t === 'TaylorApproximation';
          const isAxesAnnotation = (t) => t === 'SecantSlopeGroup' || t === 'Angle' || t === 'BraceBetweenPoints';
          if ((aIsPlotLabel && isAxesCurve(b.type)) || (bIsPlotLabel && isAxesCurve(a.type))) {
            continue;
          }
          if ((isAxesAnnotation(a.type) && isAxesCurve(b.type)) || (isAxesAnnotation(b.type) && isAxesCurve(a.type))) {
            continue;
          }
        }

        const area = intersectionArea(aBox, bBox);
        if (area > frameMaxOverlap) frameMaxOverlap = area;
        if (area > maxOverlapAreaPx) maxOverlapAreaPx = area;

        if (area > 4) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'overlap',
            nodeIds: [a.id, b.id],
            details: {
              ...(a.viewportId !== null ? { viewportId: a.viewportId } : {}),
              areaPx: Number(area.toFixed(2)),
              boxA: aBox,
              boxB: bBox,
            },
          });
        }
      }
    }

    // 4. Negative Space (exact sweep-line union of active non-backdrop, non-allowOverlap, non-TimelineRuler)
    const fgBoxes = activeNodes
      .filter((n) => {
        const nb = n.clippedScreenBounds ?? n.screenBounds;
        return !n.isBackdrop && !n.allowOverlap && n.type !== 'TimelineRuler' && nb && nb.width > 0 && nb.height > 0;
      })
      .map((n) => n.clippedScreenBounds ?? n.screenBounds);
    const unionArea = computeRectUnionArea(fgBoxes, W, H);
    const negativeSpaceRatio = clamp(1 - unionArea / (W * H), 0, 1);
    if (negativeSpaceRatio < minNegativeSpaceRatio) {
      minNegativeSpaceRatio = negativeSpaceRatio;
    }

    if (negativeSpaceRatio < 0.55) {
      violations.push({
        frame,
        severity: 'error',
        rule: 'negative-space',
        nodeIds: activeNodes.filter((n) => !n.allowOverlap && n.type !== 'TimelineRuler').map((n) => n.id),
        details: {
          negativeSpaceRatio: Number(negativeSpaceRatio.toFixed(4)),
          minRequired: 0.60,
          errorThreshold: 0.55,
          unionAreaPx: Math.round(unionArea),
        },
      });
    } else if (negativeSpaceRatio < 0.60) {
      violations.push({
        frame,
        severity: 'warning',
        rule: 'negative-space',
        nodeIds: activeNodes.filter((n) => !n.allowOverlap && n.type !== 'TimelineRuler').map((n) => n.id),
        details: {
          negativeSpaceRatio: Number(negativeSpaceRatio.toFixed(4)),
          minRequired: 0.60,
          errorThreshold: 0.55,
          unionAreaPx: Math.round(unionArea),
        },
      });
    }

    // 5. Accent Budget (> 2 distinct chromatic colors active in frame -> error)
    const accentContributors = new Map();
    for (const entry of activeNodes) {
      for (const hex of entry.chromaticColors) {
        let list = accentContributors.get(hex);
        if (!list) {
          list = [];
          accentContributors.set(hex, list);
        }
        if (!list.includes(entry.id)) list.push(entry.id);
      }
    }
    const accents = [...accentContributors.keys()].sort();
    if (accents.length > 2) {
      const nodeIds = [];
      for (const ids of accentContributors.values()) {
        for (const id of ids) {
          if (!nodeIds.includes(id)) nodeIds.push(id);
        }
      }
      violations.push({
        frame,
        severity: 'error',
        rule: 'accent-budget',
        nodeIds,
        details: {
          accents,
          count: accents.length,
          maxAllowed: 2,
        },
      });
    }

    // 6. Styled TextNode span contrast checks (spans[].color vs spans[].bg / stage.bg >= 4.5)
    const stageBgRgba = parseColorToRgba(stage.bg ?? PALETTE.bg) ?? [6, 6, 8, 255];
    for (const entry of activeNodes) {
      if ((entry.type !== 'TextNode' && entry.type !== 'Text') || entry.opacity < 0.8) continue;
      const baseBgRgba = (entry.viewportBg ? parseColorToRgba(entry.viewportBg) : null) ?? stageBgRgba;
      const resolvedSpans = typeof entry.node?.getResolvedSpans === 'function'
        ? entry.node.getResolvedSpans()
        : (Array.isArray(entry.node?.spans) ? entry.node.spans : null);
      if (!Array.isArray(resolvedSpans) || resolvedSpans.length === 0) continue;
      for (let sIdx = 0; sIdx < resolvedSpans.length; sIdx++) {
        const sp = resolvedSpans[sIdx];
        if (!sp || typeof sp.text !== 'string' || !sp.text.trim()) continue;
        const fgRgba = parseColorToRgba(sp.color ?? entry.node.color ?? PALETTE.inkPure);
        if (!fgRgba) continue;
        const spanBgRaw = sp.bg ? parseColorToRgba(sp.bg) : null;
        const scaledSpanBg = spanBgRaw
          ? [
              spanBgRaw[0],
              spanBgRaw[1],
              spanBgRaw[2],
              clamp(Math.round(spanBgRaw[3] * entry.opacity), 0, 255),
            ]
          : null;
        const effBg = scaledSpanBg
          ? (scaledSpanBg[3] < 255 ? compositeOver(scaledSpanBg, baseBgRgba) : scaledSpanBg)
          : baseBgRgba;
        const scaledFg = [
          fgRgba[0],
          fgRgba[1],
          fgRgba[2],
          clamp(Math.round(fgRgba[3] * entry.opacity), 0, 255),
        ];
        const ratio = computeContrastRatio(scaledFg, effBg);
        if (ratio < 4.5) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'contrast',
            nodeIds: [entry.id],
            details: {
              nodeType: entry.type,
              spanIndex: sIdx,
              spanText: sp.text.slice(0, 40),
              ratio: Number(ratio.toFixed(3)),
              minRequired: 4.5,
              fgRgba: scaledFg,
              bgRgba: effBg,
              bounds: entry.screenBounds,
            },
          });
        }
      }
    }

    geometryPerFrame.push({
      frame,
      width: W,
      height: H,
      hasTimelineRuler: hasVisibleRuler,
      negativeSpaceRatio: Number(negativeSpaceRatio.toFixed(6)),
      maxOverlapAreaPx: Number(frameMaxOverlap.toFixed(4)),
      accents,
      nodes: activeNodes.map((n) => ({
        id: n.id,
        type: n.type,
        isHud: n.isHud,
        visible: n.visible,
        opacity: n.opacity,
        screenBounds: n.screenBounds,
        ...(n.auditSubBounds ? { auditSubBounds: n.auditSubBounds } : {}),
        color: n.color,
        ...(Array.isArray(n.domMathColors) && n.domMathColors.length > 0 ? { domMathColors: n.domMathColors } : {}),
        strokeColor: n.strokeColor,
        fill: n.fill,
        ...(n.hasLabel !== undefined ? { hasLabel: n.hasLabel } : {}),
        meta: n.meta,
      })),
    });
  }

  let maxStaticHoldSec = 0;
  if (timeline && opts.checkMomentum !== false && opts.skipMomentum !== true) {
    const momentumRes = auditVisualMomentum(stage, timeline, {
      ...opts,
      restoreFrame: sampledFrames[sampledFrames.length - 1] ?? 0,
    });
    maxStaticHoldSec = momentumRes.maxStaticHoldSec;
    if (Array.isArray(momentumRes.violations) && momentumRes.violations.length > 0) {
      violations.push(...momentumRes.violations);
    }
  }

  let voiceoverOverlapCount = 0;
  if (
    timeline
    && Array.isArray(timeline.voiceTracks)
    && timeline.voiceTracks.length > 0
    && opts.checkVoiceover !== false
    && typeof timeline.checkVoiceoverOverlaps === 'function'
  ) {
    const voCheck = timeline.checkVoiceoverOverlaps(opts.voiceoverOptions);
    if (voCheck && !voCheck.valid && Array.isArray(voCheck.overlaps)) {
      voiceoverOverlapCount = voCheck.overlaps.length;
      const voSeverity = opts.strictVoiceover === true ? 'error' : 'warning';
      for (const ov of voCheck.overlaps) {
        violations.push({
          frame: Math.max(0, Math.round((ov.start ?? 0) * fps)),
          severity: voSeverity,
          rule: 'voiceover-overlap',
          nodeIds: [],
          details: { ...ov },
        });
      }
    }
  }

  return {
    passed: violations.every((v) => v.severity !== 'error'),
    sampledFrames,
    violations,
    metrics: {
      minNegativeSpaceRatio: Number(minNegativeSpaceRatio.toFixed(6)),
      maxOverlapAreaPx: Number(maxOverlapAreaPx.toFixed(4)),
      maxStaticHoldSec: Number(maxStaticHoldSec.toFixed(4)),
      voiceoverOverlapCount,
    },
    geometryPerFrame,
  };
}

function estimatePerimeterBgColor(width, height, rgbaBuffer) {
  const buckets = new Map();
  const samplePixel = (x, y) => {
    const idx = (y * width + x) * 4;
    const r = rgbaBuffer[idx];
    const g = rgbaBuffer[idx + 1];
    const b = rgbaBuffer[idx + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let entry = buckets.get(key);
    if (!entry) {
      entry = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    entry.sumR += r;
    entry.sumG += g;
    entry.sumB += b;
  };

  for (let x = 0; x < width; x++) {
    samplePixel(x, 0);
    if (height > 1) samplePixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    samplePixel(0, y);
    if (width > 1) samplePixel(width - 1, y);
  }

  let best = null;
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  if (!best || best.count === 0) return [6, 6, 8, 255];
  return [
    Math.round(best.sumR / best.count),
    Math.round(best.sumG / best.count),
    Math.round(best.sumB / best.count),
    255,
  ];
}

/**
 * Check outer `marginPx` (default 4) border for unexpected high-delta foreground cutoffs.
 */
export function checkEdgeBleed(pngOrParsed, marginPx = 4, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const parsed = pngOrParsed instanceof Uint8Array || pngOrParsed instanceof ArrayBuffer
    ? parsePngBuffer(pngOrParsed, opts)
    : pngOrParsed;

  if (!parsed || !parsed.rgbaBuffer || !parsed.width || !parsed.height) {
    throw new TypeError('checkEdgeBleed requires a parsed PNG object or PNG Buffer');
  }
  if (!Number.isInteger(marginPx) || marginPx < 0) {
    throw new RangeError(`marginPx must be a non-negative integer, got ${marginPx}`);
  }

  const { width, height, rgbaBuffer } = parsed;
  const tolerance = opts.tolerance ?? 32;
  let bgColor = opts.bgColor ? normalizeRgbaOrThrow(opts.bgColor) : estimatePerimeterBgColor(width, height, rgbaBuffer);
  if (!opts.bgColor && relativeLuminance(bgColor) > 0.15) {
    // Perimeter itself is dominated by bright bleed; anchor to obsidian background #060608.
    bgColor = [6, 6, 8, 255];
  }

  const edges = { top: 0, right: 0, bottom: 0, left: 0 };
  if (marginPx === 0) {
    return {
      passed: true,
      bleedCount: 0,
      bleedRatio: 0,
      marginPx,
      tolerance,
      maxDelta: 0,
      edges,
      bgColor,
      firstViolation: null,
    };
  }

  let bleedCount = 0;
  let totalBorderPixels = 0;
  let maxDelta = 0;
  let firstViolation = null;

  for (let y = 0; y < height; y++) {
    const isTop = y < marginPx;
    const isBottom = y >= height - marginPx;
    for (let x = 0; x < width; x++) {
      const isLeft = x < marginPx;
      const isRight = x >= width - marginPx;
      if (!isTop && !isBottom && !isLeft && !isRight) continue;

      totalBorderPixels += 1;
      const idx = (y * width + x) * 4;
      const r = rgbaBuffer[idx];
      const g = rgbaBuffer[idx + 1];
      const b = rgbaBuffer[idx + 2];
      const a = rgbaBuffer[idx + 3];

      const alpha = clamp(a / 255, 0, 1);
      const rComp = r * alpha + bgColor[0] * (1 - alpha);
      const gComp = g * alpha + bgColor[1] * (1 - alpha);
      const bComp = b * alpha + bgColor[2] * (1 - alpha);

      const delta = Math.max(
        Math.abs(rComp - bgColor[0]),
        Math.abs(gComp - bgColor[1]),
        Math.abs(bComp - bgColor[2]),
      );
      if (delta > maxDelta) maxDelta = delta;

      if (delta > tolerance) {
        bleedCount += 1;
        if (isTop) edges.top += 1;
        if (isRight) edges.right += 1;
        if (isBottom) edges.bottom += 1;
        if (isLeft) edges.left += 1;
        if (!firstViolation) {
          firstViolation = { x, y, rgba: [r, g, b, a], delta: Math.round(delta) };
        }
      }
    }
  }

  return {
    passed: bleedCount === 0,
    bleedCount,
    bleedRatio: totalBorderPixels > 0 ? bleedCount / totalBorderPixels : 0,
    marginPx,
    tolerance,
    maxDelta: Math.round(maxDelta),
    edges,
    bgColor,
    firstViolation,
  };
}

function medianChannel(values) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function medianRgba(pixels) {
  const rs = [];
  const gs = [];
  const bs = [];
  const as = [];
  for (const px of pixels) {
    rs.push(px[0]);
    gs.push(px[1]);
    bs.push(px[2]);
    as.push(px[3]);
  }
  return [medianChannel(rs), medianChannel(gs), medianChannel(bs), medianChannel(as)];
}

function sampleBoxRingBackground(parsed, box, opts = {}) {
  const { width, height, rgbaBuffer } = parsed;
  const left = Math.max(0, Math.floor(box.x));
  const top = Math.max(0, Math.floor(box.y));
  const right = Math.min(width, Math.ceil(box.x + box.width));
  const bottom = Math.min(height, Math.ceil(box.y + box.height));
  if (right <= left || bottom <= top) return null;

  const ring = opts.ringPx ?? 4;
  const rLeft = Math.max(0, left - ring);
  const rTop = Math.max(0, top - ring);
  const rRight = Math.min(width, right + ring);
  const rBottom = Math.min(height, bottom + ring);

  const bgPixels = [];
  for (let y = rTop; y < rBottom; y++) {
    for (let x = rLeft; x < rRight; x++) {
      if (x >= left && x < right && y >= top && y < bottom) continue;
      const idx = (y * width + x) * 4;
      bgPixels.push([rgbaBuffer[idx], rgbaBuffer[idx + 1], rgbaBuffer[idx + 2], rgbaBuffer[idx + 3]]);
    }
  }

  const bgRgba = bgPixels.length > 0 ? medianRgba(bgPixels) : (opts.fallbackBg ?? [6, 6, 8, 255]);
  return { bgRgba, left, top, right, bottom };
}

function measureBoxContrast(parsed, box, opts = {}) {
  const sampled = sampleBoxRingBackground(parsed, box, opts);
  if (!sampled) return null;
  const { width, rgbaBuffer } = parsed;
  const { bgRgba, left, top, right, bottom } = sampled;

  const getPx = (x, y) => {
    const idx = (y * width + x) * 4;
    return [rgbaBuffer[idx], rgbaBuffer[idx + 1], rgbaBuffer[idx + 2], rgbaBuffer[idx + 3]];
  };

  const fgMinDistance = opts.fgMinDistance ?? 8;
  const qualifying = [];

  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const px = getPx(x, y);
      const dist = Math.hypot(px[0] - bgRgba[0], px[1] - bgRgba[1], px[2] - bgRgba[2]);
      if (dist >= fgMinDistance) {
        qualifying.push({ px, dist });
      }
    }
  }

  if (qualifying.length === 0) {
    return { ratio: 1, fgRgba: bgRgba, bgRgba, fgSampleCount: 0 };
  }

  qualifying.sort((a, b) => b.dist - a.dist);
  const maxDist = qualifying[0].dist;
  const minStrongDist = Math.max(fgMinDistance, maxDist * 0.5);
  const strong = qualifying.filter((q) => q.dist >= minStrongDist);
  const pool = strong.length > 0 ? strong : qualifying;
  const topCount = Math.max(1, Math.ceil(pool.length * (opts.topFraction ?? 0.15)));
  const topPixels = pool.slice(0, topCount).map((q) => q.px);
  const fgRgba = medianRgba(topPixels);

  return {
    ratio: computeContrastRatio(fgRgba, bgRgba),
    fgRgba,
    bgRgba,
    fgSampleCount: topPixels.length,
  };
}

function resolveCanvasRgbaInput(canvasOrRgba) {
  if (!canvasOrRgba || typeof canvasOrRgba !== 'object') {
    throw new TypeError('auditCanvasPixels requires an HTMLCanvasElement, CanvasRenderingContext2D, or { width, height, rgbaBuffer }');
  }

  let width;
  let height;
  let rgbaBuffer;

  if (typeof canvasOrRgba.getContext === 'function') {
    width = canvasOrRgba.width;
    height = canvasOrRgba.height;
    if (typeof width !== 'number' || typeof height !== 'number') {
      throw new TypeError('Canvas width and height must be numbers');
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new RangeError(`Canvas dimensions must be positive integers, got ${width}x${height}`);
    }
    const ctx = canvasOrRgba.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') {
      throw new TypeError('Canvas 2D rendering context is unavailable');
    }
    const imageData = ctx.getImageData(0, 0, width, height);
    rgbaBuffer = imageData?.data;
  } else if (typeof canvasOrRgba.getImageData === 'function') {
    width = canvasOrRgba.canvas?.width ?? canvasOrRgba.width;
    height = canvasOrRgba.canvas?.height ?? canvasOrRgba.height;
    if (typeof width !== 'number' || typeof height !== 'number') {
      throw new TypeError('CanvasRenderingContext2D canvas dimensions must be numbers');
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new RangeError(`CanvasRenderingContext2D dimensions must be positive integers, got ${width}x${height}`);
    }
    const imageData = canvasOrRgba.getImageData(0, 0, width, height);
    rgbaBuffer = imageData?.data;
  } else if ('rgbaBuffer' in canvasOrRgba) {
    width = canvasOrRgba.width;
    height = canvasOrRgba.height;
    rgbaBuffer = canvasOrRgba.rgbaBuffer;
    if (typeof width !== 'number' || typeof height !== 'number') {
      throw new TypeError('width and height must be numbers');
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new RangeError(`width and height must be positive integers, got ${width}x${height}`);
    }
  } else {
    throw new TypeError('auditCanvasPixels requires an HTMLCanvasElement, CanvasRenderingContext2D, or { width, height, rgbaBuffer }');
  }

  if (!(rgbaBuffer instanceof Uint8Array) && !(rgbaBuffer instanceof Uint8ClampedArray)) {
    throw new TypeError('rgbaBuffer must be a Uint8Array or Uint8ClampedArray');
  }
  const expectedLength = width * height * 4;
  if (rgbaBuffer.length < expectedLength) {
    throw new RangeError(`rgbaBuffer length (${rgbaBuffer.length}) is smaller than width * height * 4 (${expectedLength})`);
  }

  return { width, height, rgbaBuffer };
}

/**
 * Browser-safe Pass 2 pixel audit on a live Canvas, CanvasRenderingContext2D, or RGBA buffer.
 * Zero Node/PNG/zlib dependencies.
 */
export function auditCanvasPixels(canvasOrRgba, geometryFrame = null, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const parsed = resolveCanvasRgbaInput(canvasOrRgba);
  const { width, height, rgbaBuffer } = parsed;

  const geo = geometryFrame && typeof geometryFrame === 'object'
    ? (Array.isArray(geometryFrame.geometryPerFrame) ? (geometryFrame.geometryPerFrame[0] ?? null) : geometryFrame)
    : null;
  const frame = Number.isInteger(opts.frame) ? opts.frame : (Number.isInteger(geo?.frame) ? geo.frame : 0);

  const edgeMarginPx = opts.edgeMarginPx ?? 4;
  const edgeBleed = checkEdgeBleed(parsed, edgeMarginPx, {
    tolerance: opts.edgeBleedTolerance ?? 32,
    bgColor: opts.bgColor,
  });

  const violations = [];
  if (!edgeBleed.passed) {
    const bleedNodeIds = (geo?.nodes || [])
      .filter((n) => n && n.type !== 'TimelineRuler' && !n.meta?.isBackdrop && (n.opacity ?? 1) > 0.15)
      .filter((n) => {
        const b = n.screenBounds;
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) {
          return false;
        }
        return b.x < edgeMarginPx || b.y < edgeMarginPx || b.x + b.width > width - edgeMarginPx || b.y + b.height > height - edgeMarginPx;
      })
      .map((n) => n.id);

    violations.push({
      frame,
      severity: 'error',
      rule: 'clipping',
      nodeIds: bleedNodeIds,
      details: {
        check: 'edge-bleed',
        borderPx: edgeMarginPx,
        bleedCount: edgeBleed.bleedCount,
        maxDelta: edgeBleed.maxDelta,
        edges: edgeBleed.edges,
        firstViolation: edgeBleed.firstViolation,
      },
    });
  }

  const defaultBg = normalizeRgbaOrThrow(opts.bgColor ?? PALETTE.bg);
  let minContrast = Infinity;

  if (geo && Array.isArray(geo.nodes)) {
    const minActiveOpacity = opts.minOpacity ?? 0.15;
    const minCanvasOpacity = opts.minCanvasOpacity ?? opts.minOpacity ?? 0.8;

    for (const node of geo.nodes) {
      if (!node || node.visible === false) continue;
      if (node.meta?.isBackdrop || node.type === 'TimelineRuler' || node.type === 'Particles' || CONTAINER_ONLY_TYPES.has(node.type)) {
        continue;
      }
      const b = node.screenBounds;
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width <= 0 || b.height <= 0) {
        continue;
      }

      const opacity = clamp(node.opacity ?? 1, 0, 1);
      const isDomMath = DOM_MATH_TYPES.has(node.type);
      if (isDomMath ? opacity <= minActiveOpacity : opacity < minCanvasOpacity) {
        continue;
      }

      const minRequired = (TEXT_CONTRAST_TYPES.has(node.type) && !(node.type === 'Angle' && node.hasLabel === false)) ? 4.5 : 3.0;
      let measured = null;

      if (isDomMath) {
        const sampled = sampleBoxRingBackground(parsed, b, {
          ringPx: opts.ringPx ?? 4,
          fallbackBg: defaultBg,
        });
        if (sampled) {
          const ringBgRgba = sampled.bgRgba;
          const bgOpaque = ringBgRgba[3] < 255 ? compositeOver(ringBgRgba, defaultBg) : ringBgRgba;
          const candidateColors = Array.isArray(node.domMathColors) && node.domMathColors.length > 0
            ? node.domMathColors
            : [node.color ?? PALETTE.inkPure];
          let worst = null;
          for (const fgColor of candidateColors) {
            const baseFg = parseColorToRgba(fgColor ?? PALETTE.inkPure) ?? [255, 255, 255, 255];
            const scaledFg = [baseFg[0], baseFg[1], baseFg[2], clamp(Math.round(baseFg[3] * opacity), 0, 255)];
            const alphaPremulColor = scaledFg[3] < 255 ? compositeOver(scaledFg, bgOpaque) : scaledFg;
            const ratio = computeContrastRatio(alphaPremulColor, bgOpaque);
            if (!worst || ratio < worst.ratio) {
              worst = {
                ratio,
                fgRgba: scaledFg,
                bgRgba: ringBgRgba,
              };
            }
          }
          measured = worst;
        }
      } else {
        measured = measureBoxContrast(parsed, b, {
          ringPx: opts.ringPx ?? 4,
          fallbackBg: defaultBg,
        });
      }

      if (!measured) continue;

      if (measured.ratio < minContrast) {
        minContrast = measured.ratio;
      }
      if (measured.ratio < minRequired) {
        violations.push({
          frame,
          severity: 'error',
          rule: 'contrast',
          nodeIds: [node.id],
          details: {
            nodeType: node.type,
            ratio: Number(measured.ratio.toFixed(3)),
            minRequired,
            fgRgba: measured.fgRgba,
            bgRgba: measured.bgRgba,
            bounds: b,
          },
        });
      }
    }
  } else {
    const pad = Math.min(4, Math.floor(Math.min(width, height) / 4));
    const interiorW = Math.max(1, width - pad * 2);
    const interiorH = Math.max(1, height - pad * 2);
    let bg = estimatePerimeterBgColor(width, height, rgbaBuffer);
    if (relativeLuminance(bg) > 0.15) bg = defaultBg;
    const measured = measureBoxContrast(
      parsed,
      { x: pad, y: pad, width: interiorW, height: interiorH },
      { ringPx: pad || 1, fallbackBg: bg },
    );
    if (measured && measured.fgSampleCount > 0) {
      if (measured.ratio < minContrast) minContrast = measured.ratio;
      const minRequired = opts.minContrast ?? 4.5;
      if (measured.ratio < minRequired) {
        violations.push({
          frame,
          severity: 'error',
          rule: 'contrast',
          nodeIds: [],
          details: {
            ratio: Number(measured.ratio.toFixed(3)),
            minRequired,
            fgRgba: measured.fgRgba,
            bgRgba: measured.bgRgba,
          },
        });
      }
    }
  }

  return {
    passed: violations.every((v) => v.severity !== 'error'),
    edgeBleed,
    minContrast: Number.isFinite(minContrast) ? Number(minContrast.toFixed(3)) : 21,
    violations,
  };
}

/**
 * Pass 2 — Pure-JS PNG RGBA Pixel Audit.
 * Accepts PNG file paths (strings) or Buffers/Uint8Arrays.
 */
export async function auditRenderedFrames(framePngPathsOrBuffers, geometryPerFrame = [], options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!Array.isArray(framePngPathsOrBuffers)) {
    throw new TypeError('auditRenderedFrames requires an array of PNG paths or buffers');
  }

  let inflateSync = opts.inflateSync || getNodeZlibSync()?.inflateSync;
  let fsPromises = null;
  if (!inflateSync && isNodeRuntime()) {
    const zlib = await import('node:zlib');
    inflateSync = zlib.inflateSync;
  }
  const hasStringPaths = framePngPathsOrBuffers.some((item) => typeof item === 'string');
  if (hasStringPaths) {
    if (!isNodeRuntime()) {
      throw new Error('Reading PNG file paths in auditRenderedFrames requires a Node.js runtime');
    }
    fsPromises = await import('node:fs/promises');
  }

  const isPass1Result = geometryPerFrame && !Array.isArray(geometryPerFrame) && Array.isArray(geometryPerFrame.geometryPerFrame);
  const geoList = isPass1Result
    ? geometryPerFrame.geometryPerFrame
    : Array.isArray(geometryPerFrame)
      ? geometryPerFrame
      : [];

  const geoByFrame = new Map();
  for (const g of geoList) {
    if (g && Number.isInteger(g.frame)) {
      geoByFrame.set(g.frame, g);
    }
  }

  const violations = isPass1Result && Array.isArray(geometryPerFrame.violations)
    ? geometryPerFrame.violations.map((v) => ({ ...v }))
    : [];

  const sampledFrames = [];
  let minContrast = Infinity;
  let minNegativeSpaceRatio = isPass1Result && Number.isFinite(geometryPerFrame.metrics?.minNegativeSpaceRatio)
    ? geometryPerFrame.metrics.minNegativeSpaceRatio
    : 1;
  let maxOverlapAreaPx = isPass1Result && Number.isFinite(geometryPerFrame.metrics?.maxOverlapAreaPx)
    ? geometryPerFrame.metrics.maxOverlapAreaPx
    : 0;
  const maxStaticHoldSec = isPass1Result && Number.isFinite(geometryPerFrame.metrics?.maxStaticHoldSec)
    ? geometryPerFrame.metrics.maxStaticHoldSec
    : (Number.isFinite(opts.maxStaticHoldSec) ? opts.maxStaticHoldSec : 0);

  if (!isPass1Result && geoList.length > 0) {
    for (const g of geoList) {
      if (Number.isFinite(g?.negativeSpaceRatio) && g.negativeSpaceRatio < minNegativeSpaceRatio) {
        minNegativeSpaceRatio = g.negativeSpaceRatio;
      }
      if (Number.isFinite(g?.maxOverlapAreaPx) && g.maxOverlapAreaPx > maxOverlapAreaPx) {
        maxOverlapAreaPx = g.maxOverlapAreaPx;
      }
    }
  }

  const defaultBg = normalizeRgbaOrThrow(opts.bgColor ?? PALETTE.bg);

  for (let i = 0; i < framePngPathsOrBuffers.length; i++) {
    const item = framePngPathsOrBuffers[i];
    const geo = (Array.isArray(opts.frames) && Number.isInteger(opts.frames[i]) ? geoByFrame.get(opts.frames[i]) : null)
      ?? geoList[i]
      ?? null;
    const frame = Number.isInteger(opts.frames?.[i])
      ? opts.frames[i]
      : Number.isInteger(geo?.frame)
        ? geo.frame
        : i;
    sampledFrames.push(frame);

    const bytes = typeof item === 'string'
      ? await fsPromises.readFile(item)
      : item;
    const parsed = parsePngBuffer(bytes, { inflateSync });

    // 1. 4px Edge-Bleed check -> rule: 'clipping'
    const bleed = checkEdgeBleed(parsed, 4, {
      tolerance: opts.edgeBleedTolerance ?? 32,
      bgColor: opts.bgColor,
    });
    if (!bleed.passed) {
      const bleedNodeIds = (geo?.nodes || [])
        .filter((n) => n.type !== 'TimelineRuler' && !n.meta?.isBackdrop && (n.opacity ?? 1) > 0.15)
        .filter((n) => {
          const b = n.screenBounds;
          if (!b) return false;
          return b.x < 4 || b.y < 4 || b.x + b.width > parsed.width - 4 || b.y + b.height > parsed.height - 4;
        })
        .map((n) => n.id);

      violations.push({
        frame,
        severity: 'error',
        rule: 'clipping',
        nodeIds: bleedNodeIds,
        details: {
          check: 'edge-bleed',
          borderPx: 4,
          bleedCount: bleed.bleedCount,
          maxDelta: bleed.maxDelta,
          edges: bleed.edges,
          firstViolation: bleed.firstViolation,
        },
      });
    }

    // 2. WCAG 2.1 Contrast check
    const activeNodes = (geo?.nodes || []).filter((n) => {
      if (!n || n.visible === false || (n.opacity ?? 1) < 0.8) return false;
      if (n.meta?.isBackdrop || n.type === 'TimelineRuler' || n.type === 'Particles' || CONTAINER_ONLY_TYPES.has(n.type)) {
        return false;
      }
      const b = n.screenBounds;
      return b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.width > 0 && b.height > 0;
    });

    if (activeNodes.length > 0) {
      for (const node of activeNodes) {
        const minRequired = (TEXT_CONTRAST_TYPES.has(node.type) && !(node.type === 'Angle' && node.hasLabel === false)) ? 4.5 : 3.0;
        const measured = measureBoxContrast(parsed, node.screenBounds, {
          ringPx: 4,
          fallbackBg: defaultBg,
        });
        if (!measured) continue;

        if (measured.ratio < minContrast) {
          minContrast = measured.ratio;
        }
        if (measured.ratio < minRequired) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'contrast',
            nodeIds: [node.id],
            details: {
              nodeType: node.type,
              ratio: Number(measured.ratio.toFixed(3)),
              minRequired,
              fgRgba: measured.fgRgba,
              bgRgba: measured.bgRgba,
              bounds: node.screenBounds,
            },
          });
        }
      }
    } else if (!geo || !Array.isArray(geo.nodes)) {
      // Fallback when geometryPerFrame is omitted/empty: scan interior foreground pixels vs perimeter bg
      const pad = Math.min(4, Math.floor(Math.min(parsed.width, parsed.height) / 4));
      const interiorW = Math.max(1, parsed.width - pad * 2);
      const interiorH = Math.max(1, parsed.height - pad * 2);
      let bg = estimatePerimeterBgColor(parsed.width, parsed.height, parsed.rgbaBuffer);
      if (relativeLuminance(bg) > 0.15) bg = defaultBg;
      const measured = measureBoxContrast(
        parsed,
        { x: pad, y: pad, width: interiorW, height: interiorH },
        { ringPx: pad || 1, fallbackBg: bg },
      );
      if (measured && measured.fgSampleCount > 0) {
        if (measured.ratio < minContrast) minContrast = measured.ratio;
        const minRequired = opts.minContrast ?? 4.5;
        if (measured.ratio < minRequired) {
          violations.push({
            frame,
            severity: 'error',
            rule: 'contrast',
            nodeIds: [],
            details: {
              ratio: Number(measured.ratio.toFixed(3)),
              minRequired,
              fgRgba: measured.fgRgba,
              bgRgba: measured.bgRgba,
            },
          });
        }
      }
    }
  }

  const normalizedMinContrast = Number.isFinite(minContrast) ? Number(minContrast.toFixed(3)) : 21;
  const dedupSampledFrames = [...new Set(sampledFrames)].sort((a, b) => a - b);

  return {
    passed: violations.every((v) => v.severity !== 'error'),
    sampledFrames: dedupSampledFrames,
    violations,
    metrics: {
      ...(isPass1Result && geometryPerFrame.metrics && typeof geometryPerFrame.metrics === 'object'
        ? geometryPerFrame.metrics
        : {}),
      minContrast: normalizedMinContrast,
      minNegativeSpaceRatio: Number(minNegativeSpaceRatio.toFixed(6)),
      maxOverlapAreaPx: Number(maxOverlapAreaPx.toFixed(4)),
      maxStaticHoldSec: Number(maxStaticHoldSec.toFixed(4)),
    },
    geometryPerFrame: geoList,
  };
}

// ---------------------------------------------------------------------------
// Node-only End-to-End Orchestrator: Chrome CDP + HTTP Server + FFmpeg
// ---------------------------------------------------------------------------

const activeAuditBrowserPids = new Set();
let auditExitHookRegistered = false;

function selectSampledFrames(durationInFrames, explicitFrames, sampleCount = 5) {
  if (Array.isArray(explicitFrames) && explicitFrames.length > 0) {
    return normalizeFramesInput(explicitFrames).map((f) => clamp(f, 0, Math.max(0, durationInFrames - 1)));
  }
  const total = Math.max(1, Math.floor(durationInFrames || 1));
  if (total <= sampleCount) {
    return Array.from({ length: total }, (_, i) => i);
  }
  const out = [];
  for (let i = 0; i < sampleCount; i++) {
    out.push(Math.round((i / (sampleCount - 1)) * (total - 1)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function getRepoRootSync(pathMod, urlMod) {
  const here = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
  return pathMod.resolve(here, '..', '..');
}

const AUDIT_REWRITE_DATA_EXTS = new Set(['.json', '.geojson', '.topojson', '.srt', '.vtt']);
const AUDIT_REWRITE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);

function splitAuditUrlSuffix(spec) {
  const idx = spec.search(/[?#]/);
  if (idx === -1) return { base: spec, suffix: '' };
  return { base: spec.slice(0, idx), suffix: spec.slice(idx) };
}

function parseAuditJsStringToken(source, startIdx) {
  const quote = source[startIdx];
  let i = startIdx + 1;
  let value = '';
  while (i < source.length) {
    const ch = source[i];
    if (ch === quote) return { endIdx: i + 1, value, closed: true };
    if (ch === '\n' || ch === '\r') return { endIdx: i, value, closed: false };
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === 'b') value += '\b';
      else if (next === 'f') value += '\f';
      else if (next === '0') value += '\0';
      else if (next === 'x' && i + 3 < source.length && /^[0-9a-fA-F]{2}$/.test(source.slice(i + 2, i + 4))) {
        value += String.fromCharCode(parseInt(source.slice(i + 2, i + 4), 16));
        i += 4;
        continue;
      } else if (next === 'u' && i + 5 < source.length && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) {
        value += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      } else {
        value += next;
      }
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
  return { endIdx: i, value, closed: false };
}

function parseAuditJsTemplateToken(source, startIdx) {
  let i = startIdx + 1;
  let value = '';
  let hasInterpolation = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '`') return { endIdx: i + 1, value, closed: true, hasInterpolation };
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else if (next === 'b') value += '\b';
      else if (next === 'f') value += '\f';
      else if (next === '0') value += '\0';
      else value += next;
      i += 2;
      continue;
    }
    if (ch === '$' && source[i + 1] === '{') {
      hasInterpolation = true;
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        const ic = source[i];
        if (ic === '{') depth += 1;
        else if (ic === '}') depth -= 1;
        else if (ic === '"' || ic === "'") {
          i = parseAuditJsStringToken(source, i).endIdx;
          continue;
        } else if (ic === '`') {
          i = parseAuditJsTemplateToken(source, i).endIdx;
          continue;
        } else if (ic === '/' && source[i + 1] === '/') {
          const nl = source.indexOf('\n', i);
          i = nl === -1 ? source.length : nl + 1;
          continue;
        } else if (ic === '/' && source[i + 1] === '*') {
          const end = source.indexOf('*/', i + 2);
          i = end === -1 ? source.length : end + 2;
          continue;
        }
        i += 1;
      }
      continue;
    }
    value += ch;
    i += 1;
  }
  return { endIdx: i, value, closed: false, hasInterpolation };
}

function isAuditEsmSpecifierContext(nonCommentPrefix) {
  const tail = nonCommentPrefix.slice(-512);
  if (/(?:^|[^.\w$])import\s*\(\s*$/.test(tail)) return true;
  if (/(?:^|[;\n\r{}])\s*import\s*$/.test(tail)) return true;
  if (/(?:^|[;\n\r{}])\s*(?:import|export)\b[^;'"`]*?\bfrom\s*$/.test(tail)) return true;
  return false;
}

function rewriteSceneImportsForHttp(source, repoRoot, sceneDir, pathMod) {
  const raw = String(source ?? '');
  const srcRoot = pathMod.join(repoRoot, 'src');
  const assetsRoot = pathMod.join(repoRoot, 'assets');
  const normRepo = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');

  const isInsideDir = (parentDir, targetPath) => {
    if (!parentDir || !targetPath) return false;
    const p = process.platform === 'win32' ? pathMod.resolve(parentDir).toLowerCase() : pathMod.resolve(parentDir);
    const t = process.platform === 'win32' ? pathMod.resolve(targetPath).toLowerCase() : pathMod.resolve(targetPath);
    const rel = pathMod.relative(p, t);
    return Boolean(rel) && !rel.startsWith('..') && !pathMod.isAbsolute(rel);
  };

  const toPosixRel = (baseDir, targetPath) => (
    pathMod.relative(pathMod.resolve(baseDir), pathMod.resolve(targetPath)).replace(/\\/g, '/')
  );

  const mapFsPath = (fsPath, suffix) => {
    if (isInsideDir(srcRoot, fsPath)) return `/src/${toPosixRel(srcRoot, fsPath)}${suffix}`;
    if (isInsideDir(assetsRoot, fsPath)) return `/assets/${toPosixRel(assetsRoot, fsPath)}${suffix}`;
    if (sceneDir && isInsideDir(sceneDir, fsPath)) return `/__scene_dir/${toPosixRel(sceneDir, fsPath)}${suffix}`;
    return null;
  };

  const mapFileUrl = (rawUrl) => {
    const { base, suffix } = splitAuditUrlSuffix(rawUrl);
    try {
      const u = new URL(base);
      if (u.protocol !== 'file:') return null;
      let p = decodeURIComponent(u.pathname);
      if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1);
      const mapped = mapFsPath(pathMod.resolve(p), suffix);
      if (mapped) return mapped;
    } catch {
      // fall through
    }
    const lower = decodeURIComponent(base).toLowerCase();
    const srcMatch = base.match(/file:\/\/\/[^'"`\s)]*\/src\/([^'"`\s)]+)/i);
    if (srcMatch && lower.includes(normRepo.toLowerCase())) return `/src/${srcMatch[1]}${suffix}`;
    const assetMatch = base.match(/file:\/\/\/[^'"`\s)]*\/assets\/([^'"`\s)]+)/i);
    if (assetMatch && lower.includes(normRepo.toLowerCase())) return `/assets/${assetMatch[1]}${suffix}`;
    return null;
  };

  let out = '';
  let nonCommentTail = '';
  let i = 0;

  const appendNonComment = (str) => {
    out += str;
    nonCommentTail = (nonCommentTail + str).slice(-512);
  };

  while (i < raw.length) {
    const ch = raw[i];

    if (ch === '/' && raw[i + 1] === '/') {
      const nl = raw.indexOf('\n', i);
      if (nl === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, nl + 1);
      i = nl + 1;
      continue;
    }

    if (ch === '/' && raw[i + 1] === '*') {
      const end = raw.indexOf('*/', i + 2);
      if (end === -1) {
        out += raw.slice(i);
        break;
      }
      out += raw.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const tok = parseAuditJsStringToken(raw, i);
      if (tok.closed) {
        let rewritten = null;
        if (/^file:\/\/\//i.test(tok.value)) {
          rewritten = mapFileUrl(tok.value);
        } else if (sceneDir && (tok.value.startsWith('./') || tok.value.startsWith('../'))) {
          const { base, suffix } = splitAuditUrlSuffix(tok.value);
          const ext = pathMod.extname(base).toLowerCase();
          if (AUDIT_REWRITE_IMAGE_EXTS.has(ext) || AUDIT_REWRITE_DATA_EXTS.has(ext) || isAuditEsmSpecifierContext(nonCommentTail)) {
            rewritten = mapFsPath(pathMod.resolve(sceneDir, base), suffix);
          }
        }
        if (rewritten !== null) {
          appendNonComment(JSON.stringify(rewritten));
          i = tok.endIdx;
          continue;
        }
      }
      appendNonComment(raw.slice(i, tok.endIdx));
      i = tok.endIdx;
      continue;
    }

    if (ch === '`') {
      const tok = parseAuditJsTemplateToken(raw, i);
      if (tok.closed && !tok.hasInterpolation) {
        let rewritten = null;
        if (/^file:\/\/\//i.test(tok.value)) {
          rewritten = mapFileUrl(tok.value);
        } else if (sceneDir && (tok.value.startsWith('./') || tok.value.startsWith('../'))) {
          const { base, suffix } = splitAuditUrlSuffix(tok.value);
          const ext = pathMod.extname(base).toLowerCase();
          if (AUDIT_REWRITE_IMAGE_EXTS.has(ext) || AUDIT_REWRITE_DATA_EXTS.has(ext) || isAuditEsmSpecifierContext(nonCommentTail)) {
            rewritten = mapFsPath(pathMod.resolve(sceneDir, base), suffix);
          }
        }
        if (rewritten !== null) {
          const safeEscaped = rewritten.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
          appendNonComment(`\`${safeEscaped}\``);
          i = tok.endIdx;
          continue;
        }
      }
      appendNonComment(raw.slice(i, tok.endIdx));
      i = tok.endIdx;
      continue;
    }

    if ((ch === 'f' || ch === 'F') && raw.slice(i, i + 8).toLowerCase() === 'file:///') {
      const match = /^file:\/\/\/[^'"`\s)$]+/i.exec(raw.slice(i));
      if (match) {
        const mapped = mapFileUrl(match[0]);
        appendNonComment(mapped ?? match[0]);
        i += match[0].length;
        continue;
      }
    }

    appendNonComment(ch);
    i += 1;
  }

  return out;
}

function serializeSceneFn(fn, fallbackExpr) {
  if (typeof fn !== 'function') return fallbackExpr;
  const s = fn.toString().trim();
  if (/^(?:async\s+)?function(?:\s|\*|\()/.test(s)) return s;
  if (/^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(s)) return s;
  return `Object.values({ ${s} })[0]`;
}

function buildSceneObjectWrapperSource(sceneObj, opts = {}) {
  const includeSpatialWorld = opts?.hasSpatialWorld !== false;
  return `
import * as CameraMod from '/src/core/camera.js';
import * as ChoreographyMod from '/src/core/choreography.js';
import * as CompositionMod from '/src/core/composition.js';
import * as EasingMod from '/src/core/easing.js';
import * as LayoutMod from '/src/core/layout.js';
import * as NodeMod from '/src/core/node.js';
import * as PaletteMod from '/src/core/palette.js';
import * as PrngMod from '/src/core/prng.js';
import * as SignalMod from '/src/core/signal.js';
import * as StageMod from '/src/core/stage.js';
import * as TimelineMod from '/src/core/timeline.js';
import * as AlwaysRedrawMod from '/src/core/always-redraw.js';
import * as AnnotationsMod from '/src/primitives/annotations.js';
import * as ArchivalMediaMod from '/src/primitives/archival-media.js';
import * as MultiPlaneMediaMod from '/src/primitives/multi-plane-media.js';
import * as AxesMod from '/src/primitives/axes.js';
import * as Iso3DMod from '/src/primitives/iso3d.js';
import * as MathExprMod from '/src/primitives/math-expr.js';
import * as MotionFxMod from '/src/primitives/motion-fx.js';
import * as ParticlesMod from '/src/primitives/particles.js';
import * as TableMod from '/src/primitives/table.js';
import * as TextNodeMod from '/src/primitives/text-node.js';
import * as TimelineRulerMod from '/src/primitives/timeline-ruler.js';
import * as VectorPathMod from '/src/primitives/vector-path.js';
import * as VectorField2DMod from '/src/primitives/vector-field-2d.js';
import * as WaveOpticsMod from '/src/primitives/wave-optics.js';
import * as DataSeriesMod from '/src/primitives/data-series.js';
import * as SystemArchitectureMod from '/src/primitives/system-architecture.js';
import * as Molecule2DMod from '/src/primitives/molecule-2d.js';
import * as StickCharacterRigMod from '/src/primitives/stick-character-rig.js';
import * as StickKinematicsMod from '/src/primitives/stick-kinematics.js';
import * as StickActionLibraryMod from '/src/primitives/stick-action-library.js';
import * as CharacterRig3DMod from '/src/primitives/character-rig-3d.js';
import * as MotionStateMachineMod from '/src/primitives/motion-state-machine.js';
import * as MotionRetargeterMod from '/src/primitives/motion-retargeter.js';
import * as ProceduralLocomotionMod from '/src/primitives/procedural-locomotion.js';
import * as PhysicalInteractionMod from '/src/primitives/physical-interaction.js';
import * as CharacterBehaviorMod from '/src/primitives/character-behavior.js';
import * as CompositorPipelineMod from '/src/primitives/compositor-pipeline.js';
import * as PlanarTrackerMod from '/src/primitives/planar-tracker.js';
import * as ProceduralGraphNodeMod from '/src/primitives/procedural-graph-node.js';
import * as SpringRibbonMod from '/src/primitives/spring-ribbon.js';
import * as InkStrokeMod from '/src/primitives/ink-stroke.js';
import * as TransformMatchingMathMod from '/src/primitives/transform-matching-math.js';
import * as ManimAnimationsMod from '/src/primitives/manim-animations.js';
import * as ComplexPlaneMod from '/src/primitives/complex-plane.js';
import * as MatrixNodeMod from '/src/primitives/matrix-node.js';
import * as Camera3DMod from '/src/primitives/camera-3d.js';
import * as ThreeDAxesMod from '/src/primitives/three-d-axes.js';
import * as Surfaces3DMod from '/src/primitives/surfaces-3d.js';
import * as NumberLineMod from '/src/primitives/number-line.js';
import * as GeometryKitMod from '/src/primitives/geometry-kit.js';
import * as MathGraphMod from '/src/primitives/math-graph.js';
import * as CalculusKitMod from '/src/primitives/calculus-kit.js';
import * as SampleSpaceMod from '/src/primitives/sample-space.js';
import * as StatsPlotsMod from '/src/primitives/stats-plots.js';
import * as CodeBlockMod from '/src/primitives/code-block.js';
import * as ContourMorphMod from '/src/primitives/contour-morph.js';
import * as CinemaOpticsMod from '/src/primitives/cinema-optics.js';
import * as NumericReadoutMod from '/src/primitives/numeric-readout.js';
import * as SpaceWarpMod from '/src/primitives/space-warp.js';
import * as LiveHistogramMod from '/src/primitives/live-histogram.js';
import * as EditorialKitMod from '/src/primitives/editorial-kit.js';
import * as SubtitleTrackMod from '/src/primitives/subtitle-track.js';
import * as GeoTopoMod from '/src/primitives/geo-topo.js';
import * as GeoProjectionsMod from '/src/primitives/geo-projections.js';
import * as GeoMap2DMod from '/src/primitives/geo-map-2d.js';
import * as AssetRegistryMod from '/src/core/asset-registry.js';
import * as ProceduralGraphMod from '/src/core/procedural-graph.js';
import * as AmbientScoreMod from '/src/audio/ambient-score.js';
import * as VoiceoverAdapterMod from '/src/audio/voiceover-adapter.js';
import * as SimTraceMod from '/src/sim/sim-trace.js';
import * as PhysicsWorld2DMod from '/src/sim/physics-world-2d.js';
import * as AgentSim2DMod from '/src/sim/agent-sim-2d.js';
import * as AlgoTraceMod from '/src/sim/algo-trace.js';
import * as NeuralNetVizMod from '/src/sim/neural-net-viz.js';
import * as FluidSim2DMod from '/src/sim/fluid-sim-2d.js';
import * as ClothSoftVoronoiMod from '/src/sim/cloth-soft-voronoi.js';
${includeSpatialWorld ? "import * as SpatialWorldMod from '/src/director/spatial-world.js';" : 'const SpatialWorldMod = {};'}
import * as ChoreographyDirectorMod from '/src/director/choreography-director.js';

const { Camera } = CameraMod;
const { CHOREO_EFFECT, all, chain, sequence, waitFor, waitUntil, runChoreography, animationGroup, laggedStart, laggedStartMap, succession } = ChoreographyMod;
const { Composition, RenderGate, Sequence, Series, TransitionSeries, resolveSceneMetadata } = CompositionMod;
const { resolveEasing, clamp, lerp, cubicBezier, spring, springEasing, describeEasing, evaluateCubicHermite, evaluateCatmullRom, thereAndBack, thereAndBackWithPause, rushInto, rushFrom, runningStart, doubleSmooth, wiggleRate, lingering, notQuiteThere, squishRateFunc } = EasingMod;
const { nextTo, alignTo, arrange, arrangeInGrid, fitIntoSafeArea, fitText, toEdge, toCorner, moveTo, shift, scaleAboutPoint, rotateAboutPoint, reflectNode, Stack, FlexRow, FlexCol } = LayoutMod;
const { Node, Group, reflectPoint2D, normalizeClipShape, quantizeFrame, quantizeTime } = NodeMod;
const { PALETTE, TYPOGRAPHY, LAYOUT } = PaletteMod;
const { createPrng, deriveSeed } = PrngMod;
const { Signal, Computed, ValueTracker, signal, computed, valueTracker } = SignalMod;
const { Stage } = StageMod;
const { Timeline } = TimelineMod;
const { AlwaysRedraw, alwaysRedraw } = AlwaysRedrawMod;
const { HighlightBox, Underbrace, VectorArrow, CrossOut, Callout } = AnnotationsMod;
const { ArchivalMedia } = ArchivalMediaMod;
const { MultiPlaneMedia } = MultiPlaneMediaMod;
const { Axes, NumberPlane, RiemannGroup, PolarPlane, LinearTransformGrid, decomposePolar2x2, interpolateMatrix2x2 } = AxesMod;
const { Iso3D, CONIC_PRESETS, computeTorque } = Iso3DMod;
const { MathExpr } = MathExprMod;
const { squashStretch, arcMove, smearTrail, followThrough, hitStop, SmearWedge, SwingSmear, FeatheredHalo } = MotionFxMod;
const { Particles } = ParticlesMod;
const { Table, MathTable } = TableMod;
const { TextNode, parseRichTextSpans, resolveFontFamily } = TextNodeMod;
const { TimelineRuler } = TimelineRulerMod;
const { VectorPath, linearGradient, radialGradient, isGradientDescriptor, resolveCanvasPaint } = VectorPathMod;
const { VectorField2D, integrateStreamlineRK4, sampleScalarOperator, computeLinearEigenmodes } = VectorField2DMod;
const { WaveOptics, computeFraunhoferIntensity, computePhasorVectors } = WaveOpticsMod;
const { DataSeries, DATA_SERIES_MODES, computeOhlcStats, evaluateCompounding } = DataSeriesMod;
const { SystemArchitecture, SYSTEM_ARCH_MODES, BIG_O_FUNCTIONS, evaluatePacketPulse } = SystemArchitectureMod;
const { Molecule2D, BOND_TYPES, ORBITAL_TYPES, createReactionCoordinatePlot, syncStoichiometry } = Molecule2DMod;
const { StickCharacterRig, STICK_POSE_BONE_KEYS, STICK_BONE_GROUPS, STICK_PROP_SOCKETS, STICK_POSES, normalizeBoneMask, normalizePartialPoseInput, solveTwoBoneIK } = StickCharacterRigMod;
const { VALID_CHARACTER_FPS, CHARACTER_EXPRESSIONS, validateCharacterFps, validateCharacterExpression, quantizeCharacterFrame, quantizeCharacterTime, evaluatePoseTrack, computeVolumePreservingScale, clampGroundY, normalizeFootLockConfig, solveFootLockTargets } = StickKinematicsMod;
const { POSE_SCHEMA_VERSION, ACTION_SCHEMA_VERSION, validatePosePreset, validateActionClip, PoseActionLibrary, loadPosePreset, loadActionClip, applyPosePreset, playCharacterAction, sequenceCharacterActions } = StickActionLibraryMod;
const { RIG_ARCHETYPE_NAMES, RIG_ARCHETYPES, JOINT_CONSTRAINT_RULES_3D, DEFAULT_JOINT_CONSTRAINTS_3D, HARD_JOINT_LIMITS_3D, CHARACTER_RIG_3D_SHADING, rig2DToWorld3D, world3DToRig2D, enforceJointConstraint3D, clampPose3D, solveTwoBoneIK3D, solveFabrikChain3D, CharacterRig3D, createCharacterRig3D } = CharacterRig3DMod;
const { FORBIDDEN_GUARD_IDENTIFIERS, BLEND_TREE_TYPES, STATE_MACHINE_DEFAULTS, parseGuardExpression, evaluateGuardAst, compileGuardExpression, evaluateBlendTree1D, evaluateBlendTree2D, evaluateBlendTree, blendMotionLayers, MotionStateMachine, createMotionStateMachine } = MotionStateMachineMod;
const { RETARGET_MAX_KEYFRAMES, MEDIAPIPE_POSE_33_NAMES, DEFAULT_MEDIAPIPE_BONE_MAPPING, SAVITZKY_GOLAY_KERNELS, RETARGET_HARD_JOINT_LIMITS, RETARGET_DEFAULT_JOINT_CONSTRAINTS, clampPoseToHardLimits, filterOneEuroSeries, applySavitzkyGolay, fillOcclusionGaps, detectFootContactWindows, lockFootContacts, retargetLandmarksToPose, simplifyKeyframesDouglasPeucker, extractSilhouetteFeaturesFromRgba, retargetPoseStreamToMotion, retargetSilhouetteStreamToMotion } = MotionRetargeterMod;
const { COMPOSITOR_BLEND_MODES, MATTE_MODES, MASK_FILL_RULES, GARBAGE_MASK_MODES, DEFAULT_COLOR_GRADE, DEFAULT_HALATION_CONFIG, DEFAULT_GRAIN_CONFIG, boxBlurAlphaFloat32, boxBlurRgbaUint8, rasterizeMaskContour, RotoscopeMask, compositeRgbaLayers, compositeFrameBuffer, gradeBufferLiftGammaGain, applyHalationPass, applyFilmGrainFromStage, renderToCanvasCtx, CompositorPipeline } = CompositorPipelineMod;
const { toGrayscaleFloat32, buildGrayscalePyramid, computeNccScore, trackFeaturePoint, trackPlanarQuad, normalizePointsHartley2D, solveHomographyDLT, invertHomography3x3, projectPointHomography, estimateHomographyRansac, warpImageHomography, computeSubdividedQuadTriangles, warpQuadProjectiveCanvas, decomposeHomographyToCameraHint, exportMatchMoveToCameraSidecar } = PlanarTrackerMod;
const { DEFAULT_GRAPH_OPERATORS, PROCEDURAL_GRAPH_NODE_RESERVED_PREFIX, createDefaultProceduralGraphOperators, ProceduralGraphNode, createProceduralGraphNode } = ProceduralGraphNodeMod;
const { GRAPH_PORT_TYPES, GRAPH_SCHEMA_VERSION, GRAPH_LIMITS, isGraphTypeCompatible, validateProceduralGraphSpec, topologicalSortGraph, validateSubGraphAsset, instantiateSubGraph, ProceduralGraphEngine, createProceduralGraph } = ProceduralGraphMod;
const { FLUID_CHECKPOINT_INTERVAL, FLUID_CHECKPOINT_BUDGET_BYTES, FLUID_DEFAULT_JACOBI_ITERS, FluidSim2D, createFluidSim2D } = FluidSim2DMod;
const { computePolygonSignedArea, computePolygonCentroid, isPolygonConvex, clipPolygonHalfPlane, triangulatePolygonEarClip, ClothMesh2D, createClothMesh2D, SoftBody2D, createSoftBody2D, VoronoiFracture2D, createVoronoiFracture2D } = ClothSoftVoronoiMod;
const { SpringRibbon, createVerletRibbon } = SpringRibbonMod;
const { INK_MODES, computeVariableWidthStroke, InkStroke } = InkStrokeMod;
const { autoInstrumentLatex, matchMathTokens, matchStructuralElements, TransformMatchingMath, MathDerivation, transformMatchingMath, indicatePart, circumscribePart } = TransformMatchingMathMod;
const { CircumscribeRing, FlashBurst, FocusRing, BroadcastRipple, indicate, circumscribe, wiggle, focusOn, flash, broadcast, applyWave, create, uncreate, drawBorderThenFill, growFromCenter, growFromPoint, growFromEdge, growArrow, spinInFromNothing, spiralIn, shrinkToCenter, addTextLetterByLetter, showIncreasingSubsets, replacementTransform, transformFromCopy, fadeTransform, transformMatchingShapes, swap, cyclicReplace, restore, homotopy, complexHomotopy } = ManimAnimationsMod;
const { normalizeComplex, complexAdd, complexSub, complexMul, complexDiv, complexPow, complexExp, complexLog, complexSin, complexCos, complexAbs, complexArg, complexConj, formatComplexLabel, COMPLEX_MAPS, ComplexPlane } = ComplexPlaneMod;
const { matrixMultiply, matrixDeterminant, matrixTranspose, matrixTrace, computeRrefSteps, MatrixNode, animateMatrixDotProduct, animateMatrixMultiply, animateRowOperation } = MatrixNodeMod;
const { normalizeVec3, vec3Add, vec3Sub, vec3Scale, vec3Dot, vec3Cross, vec3Length, vec3Normalize, vec3Lerp, normalizeMatrix3x3, mat3MulVec3, mat3Mul, mat3Determinant, mat3Transpose, mat3Inverse, parseCssColor3D, shadeColor3D, Camera3D, moveCamera, Viewport3D } = Camera3DMod;
const { Vector3D, Arrow3D, ThreeDAxes, Plane3D, TangentPlane3D, decomposePolar3x3, interpolateMatrix3x3, LinearTransform3D } = ThreeDAxesMod;
const { SURFACE_PRESETS, ParametricSurface3D, integrateOde3DRK4, CURVE_3D_PRESETS, ParametricCurve3D, POLYHEDRON_PRESETS, computePolyhedronTopology, Polyhedron3D } = Surfaces3DMod;
const { NumberLine, UnitInterval } = NumberLineMod;
const { computeCircumcircle, computeIncircle, computePerpendicularFoot, computeLineIntersection, polygonSignedArea, pointInPolygon, computeConvexHull, computeCircleLineIntersection, computeCircleCircleIntersection, reflectPoint, Angle, RightAngle, ArcBetweenPoints, Sector, Annulus, RegularPolygon, StarPolygon, DashedLine, BraceBetweenPoints, Polygon, ConvexHull, Circumcircle, Incircle, bindMidpoint, bindPerpendicularFoot, bindCircumcircle, bindIncircle, bindLineIntersection, booleanUnion, booleanIntersection, booleanDifference, booleanExclusion, Cutout } = GeometryKitMod;
const { MathGraph, DiGraph } = MathGraphMod;
const { computeDft2D, FourierEpicycles, SecantSlopeGroup, createSecantSlopeGroup, computeTaylorCoeffs, TaylorApproximation } = CalculusKitMod;
const { SampleSpace } = SampleSpaceMod;
const { logGamma, erf, erfc, regularizedIncompleteGamma, regularizedIncompleteBeta, normalPdf, normalCdf, normalQuantile, studentTPdf, studentTCdf, studentTQuantile, chiSquarePdf, chiSquareCdf, chiSquareQuantile, exponentialPdf, exponentialCdf, exponentialQuantile, betaPdf, betaCdf, betaQuantile, uniformPdf, uniformCdf, uniformQuantile, binomialPmf, binomialCdf, binomialQuantile, poissonPmf, poissonCdf, poissonQuantile, DISTRIBUTION_NAMES, createDistribution, DistributionPlot, computeBoxStats, BoxPlot, ViolinPlot } = StatsPlotsMod;
const { CODE_LANGUAGES, CODE_THEMES, tokenizeCode, patienceDiff, CodeBlock } = CodeBlockMod;
const { flattenPathToPolylines, resampleRing, alignRingRotation, alignContours, morphPaths, MorphShape } = ContourMorphMod;
const { TRANSITION_PRESETS, ImpactFrameFX, ShutterMotionBlur, ZoomedLens, ShowPassingFlash, scheduleImpactFrames, showPassingFlash } = CinemaOpticsMod;
const { DecimalNumber, Variable, Odometer } = NumericReadoutMod;
const { applyPointwiseFunction, TracedPath, GridWarp } = SpaceWarpMod;
const { computeHistogramBins, computeSilvermanBandwidth, evaluateKde, LiveHistogram, KdePlot, StackedAreaSeries } = LiveHistogramMod;
const { parseSvgIcon, loadSvgIcon, SvgIcon, EditorialCallout, LowerThird, CitationBadge, SourceWatermark, EditorialKit } = EditorialKitMod;
const { parseSrt, formatSrt, parseVtt, formatVtt, SubtitleTrack } = SubtitleTrackMod;
const { isTopoJson, decodeTopoJson } = GeoTopoMod;
const { MAP_PROJECTIONS, projectGeoCoord, unprojectGeoCoord, haversineDistanceKm, clipOrthographicPolyline, clipOrthographicRing, getOrthographicRadius, buildProjectionBoundary } = GeoProjectionsMod;
const { GeoMap2D, createVietnamSovereigntyInsets, computePolygonVisualCentroid, greatCircleWaypoints } = GeoMap2DMod;
const { ASSET_CATEGORIES, validateAssetManifest, AssetRegistry, loadAssetManifest, createDefaultAssetRegistry } = AssetRegistryMod;
const { AMBIENT_SCORE_PRESETS, AMBIENT_SCORE_SCALES, AmbientScore, validateAmbientScoreRecipe, generateAmbientScoreSamples } = AmbientScoreMod;
const { VoiceoverAdapter, MockSilentVoiceAdapter, FileAudioVoiceAdapter, HttpTtsAdapter, loadLocalVoiceoverAdapter, estimateVoiceoverDuration, computeVoiceoverWordCues, autoSlackVoiceoverSchedule, alignBeatDurations } = VoiceoverAdapterMod;
const { SIM_EVENT_TYPES, SIM_PITCH_SCALES, DEFAULT_EVENT_PRESET_MAP, shortestAngleDelta, lerpAngle, SimTrace } = SimTraceMod;
const { PhysicsWorld2D, createNewtonsCradle, createPendulum, createInclinedPlane } = PhysicsWorld2DMod;
const { AGENT_SIM_MAX_AGENTS, AGENT_SIM_CHANNELS, AGENT_SIM_MODES, SpatialHashGrid2D, AgentSim2D } = AgentSim2DMod;
const { ALGO_SORT_ALGORITHMS, ALGO_GRAPH_ALGORITHMS, ALGO_DS_ALGORITHMS, ALGO_TRACE_ALGORITHMS, AlgoTrace } = AlgoTraceMod;
const { NN_DATASETS, NN_ACTIVATIONS, NN_OPTIMIZERS, MAX_HEATMAP_ALPHA, NeuralNetViz } = NeuralNetVizMod;
const { SPATIAL_LAYOUT_PRESETS, DEFAULT_SPATIAL_OPTIONS, SpatialWorld, CameraJourney, briefToSpatialWorld, briefToSpatialExcalidraw, directorV2SceneModule, directorV4SceneModule, runDirectorV2Pipeline, runDirectorV4Pipeline } = SpatialWorldMod;

export const id = ${JSON.stringify(sceneObj.id)};
export const width = ${Number(sceneObj.width ?? LAYOUT.width)};
export const height = ${Number(sceneObj.height ?? LAYOUT.height)};
export const fps = ${Number(sceneObj.fps ?? LAYOUT.fps)};
export const durationInFrames = ${Number(sceneObj.durationInFrames ?? 60)};
export const defaultProps = ${JSON.stringify(sceneObj.defaultProps ?? {})};
export const setup = ${serializeSceneFn(sceneObj.setup, 'async function setup() {}')};
export const evaluate = ${serializeSceneFn(sceneObj.evaluate, 'function evaluate() {}')};
export default { id, width, height, fps, durationInFrames, defaultProps, setup, evaluate };
`;
}

async function resolveBinaryExecutable(names, envKeys, explicitPath, fsPromises, pathMod) {
  if (explicitPath) {
    await fsPromises.access(explicitPath);
    return explicitPath;
  }
  for (const key of envKeys) {
    const val = process.env[key]?.trim();
    if (val) {
      await fsPromises.access(val);
      return val;
    }
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    for (const name of names) {
      const candidate = pathMod.join(dir, name);
      try {
        await fsPromises.access(candidate);
        const st = await fsPromises.stat(candidate);
        if (st.isFile()) return candidate;
      } catch {
        // continue
      }
    }
  }
  return null;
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
  const defaultPlatform = typeof process !== 'undefined' && process && typeof process.platform === 'string'
    ? process.platform
    : '';
  const defaultEnv = typeof process !== 'undefined' && process && process.env && typeof process.env === 'object'
    ? process.env
    : {};
  const platform = safeOpts.platform !== undefined ? safeOpts.platform : defaultPlatform;
  const env = Object.prototype.hasOwnProperty.call(safeOpts, 'env') ? safeOpts.env : defaultEnv;
  const safeEnv = env && typeof env === 'object' ? env : {};
  if (platform === 'linux' && (safeEnv.CI === 'true' || safeEnv.FREMION_CHROME_NO_SANDBOX === '1')) {
    return ['--no-sandbox', '--disable-dev-shm-usage'];
  }
  return [];
}

export function getChromeDiscoveryCandidates(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const defaultPlatform = typeof process !== 'undefined' && process && typeof process.platform === 'string'
    ? process.platform
    : '';
  const defaultEnv = typeof process !== 'undefined' && process && process.env && typeof process.env === 'object'
    ? process.env
    : {};
  const platform = safeOpts.platform !== undefined ? safeOpts.platform : defaultPlatform;
  const env = Object.prototype.hasOwnProperty.call(safeOpts, 'env') ? safeOpts.env : defaultEnv;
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

async function discoverChromeBinary(explicitPath, fsPromises, pathMod) {
  const { pathNames: names, standardCandidates } = getChromeDiscoveryCandidates({
    platform: process.platform,
    env: process.env,
  });
  const fromPath = await resolveBinaryExecutable(names, ['FREMION_CHROME_PATH', 'CHROME_PATH'], explicitPath, fsPromises, pathMod);
  if (fromPath) return fromPath;

  for (const candidate of standardCandidates) {
    try {
      await fsPromises.access(candidate);
      const st = await fsPromises.stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // continue
    }
  }

  throw new Error('No Chrome or Edge browser binary found via options.chromePath, FREMION_CHROME_PATH, CHROME_PATH, PATH, or standard install paths');
}

function killPidTreeSync(pid, execFileSync) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      return;
    } catch {
      // fallback below
    }
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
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

async function killPidTreeAsync(pid, execFileAsync) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    let ok = false;
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 });
      ok = true;
    } catch {
      // fallback below
    }
    if (!ok) {
      try {
        await execFileAsync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true, timeout: 10_000 });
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

const CHROME_SLOT_PORTS = [47911, 47912, 47913];

function tryBindChromeSlotPort(netMod, port) {
  return new Promise((resolve, reject) => {
    const srv = netMod.createServer((socket) => {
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

async function acquireChromeSlot(netMod, ports = CHROME_SLOT_PORTS, slotWaitTimeoutMs = 300_000) {
  const portList = Array.isArray(ports) && ports.length > 0 ? ports : CHROME_SLOT_PORTS;
  const timeoutMs = Number.isFinite(slotWaitTimeoutMs) && slotWaitTimeoutMs >= 0 ? slotWaitTimeoutMs : 300_000;
  const deadline = Date.now() + timeoutMs;
  const pid = typeof process !== 'undefined' && Number.isInteger(process.pid) ? process.pid : 1;
  const startOffset = Math.abs(pid) % portList.length;
  let attempt = 0;

  while (true) {
    for (let i = 0; i < portList.length; i++) {
      const port = portList[(startOffset + i) % portList.length];
      let srv = null;
      try {
        srv = await tryBindChromeSlotPort(netMod, port);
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
    await new Promise((r) => setTimeout(r, sleepMs));
    attempt++;
  }
}

async function ensureUserDataDirClosedWindows(userDataDir, execFileAsync, options = {}) {
  if (process.platform !== 'win32' || !userDataDir) {
    return { ok: true, remainingPids: [], error: null };
  }
  const safeOpts = options && typeof options === 'object' ? options : {};
  const liveKillTimeoutMs = Number.isFinite(safeOpts.liveKillTimeoutMs) && safeOpts.liveKillTimeoutMs >= 0
    ? Math.floor(safeOpts.liveKillTimeoutMs)
    : (Number.isFinite(safeOpts.killTimeoutMs) && safeOpts.killTimeoutMs >= 0 ? Math.floor(safeOpts.killTimeoutMs) : 30_000);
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
          _FM_DIR: userDataDir,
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

async function removeDirWithRetries(dirPath, fsPromises, onBusy = null) {
  if (!dirPath) return;
  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fsPromises.rm(dirPath, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
      return;
    } catch (err) {
      const retryable = err && ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(err.code);
      if (!retryable || attempt === maxAttempts - 1) throw err;
      if (typeof onBusy === 'function') {
        await onBusy(attempt, err);
      }
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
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
        for (const fn of set) fn(msg.params ?? {});
      }
    }
  });

  ws.addEventListener('close', () => rejectAll(new Error('CDP WebSocket closed')));
  ws.addEventListener('error', () => rejectAll(new Error('CDP WebSocket errored')));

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
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const on = (method, fn) => {
    let set = listeners.get(method);
    if (!set) {
      set = new Set();
      listeners.set(msgMethodOr(method), set);
    }
    set.add(fn);
    return () => set.delete(fn);
  };

  function msgMethodOr(m) {
    return m;
  }

  return { send, on };
}

async function discoverCdpEndpoint(userDataDir, launchTimeoutMs, getStderr, hasExited, fsPromises, pathMod) {
  const stderrRegex = /DevTools listening on (ws:\/\/[^\s\r\n]+)/;
  const activePortPath = pathMod.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + launchTimeoutMs;

  while (Date.now() < deadline) {
    const stderrText = getStderr();
    const match = stderrText.match(stderrRegex);
    if (match) {
      const browserWsUrl = match[1];
      return { port: Number(new URL(browserWsUrl).port), browserWsUrl };
    }
    try {
      const raw = await fsPromises.readFile(activePortPath, 'utf8');
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length >= 2) {
        const port = Number(lines[0]);
        const wsPath = lines[1];
        if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/')) {
          return { port, browserWsUrl: `ws://127.0.0.1:${port}${wsPath}` };
        }
      }
    } catch {
      // wait
    }
    if (hasExited()) {
      throw new Error(`Headless Chrome exited prematurely during launch:\n${stderrText}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting ${launchTimeoutMs}ms for Chrome DevTools endpoint`);
}

async function extractMp4Frames(mp4Path, frames, outDir, options, childProcessMod, utilMod, fsPromises, pathMod) {
  const execFileAsync = utilMod.promisify(childProcessMod.execFile);
  const ffmpegNames = process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'];
  let ffmpegPath = await resolveBinaryExecutable(ffmpegNames, ['FFMPEG_PATH'], options.ffmpegPath, fsPromises, pathMod);
  if (!ffmpegPath) {
    try {
      const { discoverFfmpegBinary } = await import('../render/ffmpeg-muxer.js');
      ffmpegPath = await discoverFfmpegBinary(options.ffmpegPath ?? null);
    } catch {
      ffmpegPath = null;
    }
  }
  if (!ffmpegPath) {
    throw new Error('ffmpeg binary not found; cannot extract keyframes from mp4Path');
  }

  const uniqueFrames = [...new Set(frames)].sort((a, b) => a - b);
  const expr = uniqueFrames.map((n) => `eq(n\\,${n})`).join('+');
  const pattern = pathMod.join(outDir, 'kf_%06d.png');

  await execFileAsync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4Path, '-vf', `select='${expr}'`, '-fps_mode', 'vfr', pattern],
    { shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: options.timeoutMs ?? 60_000 },
  );

  const files = (await fsPromises.readdir(outDir)).filter((f) => f.endsWith('.png')).sort();
  if (files.length !== uniqueFrames.length) {
    throw new Error(`ffmpeg extracted ${files.length} keyframe(s) from "${mp4Path}", expected ${uniqueFrames.length} ([${uniqueFrames.join(', ')}])`);
  }
  return uniqueFrames.map((_, idx) => pathMod.join(outDir, files[idx]));
}

/**
 * End-to-End 2-Pass Visual Audit Orchestrator.
 * Executes Pass 1 inside real Headless Chrome DOM (#fm-stage + #fm-math-layer)
 * and Pass 2 on captured PNG screenshots (or MP4 keyframes when `options.mp4Path` is provided).
 */
export async function runVisualAudit(sceneOrPath, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!isNodeRuntime()) {
    throw new Error('runVisualAudit requires Node.js runtime to launch Headless Chrome CDP');
  }

  const [fsPromises, httpMod, netMod, osMod, pathMod, urlMod, childProcessMod, utilMod] = await Promise.all([
    import('node:fs/promises'),
    import('node:http'),
    import('node:net'),
    import('node:os'),
    import('node:path'),
    import('node:url'),
    import('node:child_process'),
    import('node:util'),
  ]);

  const execFileAsync = utilMod.promisify(childProcessMod.execFile);
  const repoRoot = getRepoRootSync(pathMod, urlMod);

  const { normalizeSceneModule, resolveSceneMetadata } = await import('../core/composition.js');

  let scenePath = null;
  let sceneDir = null;
  let sceneSource = null;
  let sceneMeta = null;

  if (typeof sceneOrPath === 'string') {
    scenePath = pathMod.resolve(sceneOrPath);
    sceneDir = pathMod.dirname(scenePath);
    const [rawSource, st] = await Promise.all([
      fsPromises.readFile(scenePath, 'utf8'),
      fsPromises.stat(scenePath),
    ]);
    sceneSource = rewriteSceneImportsForHttp(rawSource, repoRoot, sceneDir, pathMod);
    const importUrl = `${urlMod.pathToFileURL(scenePath).href}?mtime=${Math.trunc(st.mtimeMs)}-${st.size}`;
    const imported = await import(importUrl);
    const def = normalizeSceneModule(imported);
    const fallbackId = pathMod.basename(scenePath, pathMod.extname(scenePath)) || 'fremion-scene';
    const resolvedMeta = await resolveSceneMetadata(def, {
      props: opts.inputProps ?? opts.props,
      scenePath,
      fallbackId,
    });
    sceneMeta = {
      id: resolvedMeta.id,
      width: resolvedMeta.width,
      height: resolvedMeta.height,
      fps: resolvedMeta.fps,
      durationInFrames: resolvedMeta.durationInFrames,
      defaultProps: resolvedMeta.defaultProps,
      props: resolvedMeta.props,
    };
  } else if (sceneOrPath && typeof sceneOrPath === 'object') {
    const resolvedMeta = await resolveSceneMetadata(sceneOrPath, {
      props: opts.inputProps ?? opts.props,
      fallbackId: 'qa-scene-object',
    });
    sceneMeta = {
      id: resolvedMeta.id,
      width: resolvedMeta.width,
      height: resolvedMeta.height,
      fps: resolvedMeta.fps,
      durationInFrames: resolvedMeta.durationInFrames,
      defaultProps: resolvedMeta.defaultProps,
      props: resolvedMeta.props,
    };
    const rawSource = opts.sceneSource || sceneOrPath.moduleSource;
    let hasSpatialWorld = true;
    try {
      await fsPromises.access(pathMod.join(repoRoot, 'src', 'director', 'spatial-world.js'));
    } catch {
      hasSpatialWorld = false;
    }
    sceneSource = rawSource
      ? rewriteSceneImportsForHttp(rawSource, repoRoot, null, pathMod)
      : buildSceneObjectWrapperSource({ ...sceneOrPath, ...sceneMeta }, { hasSpatialWorld });
  } else {
    throw new TypeError('runVisualAudit requires a scene module path or scene definition object');
  }

  const stageW = Number.isFinite(sceneMeta.width) && sceneMeta.width > 0 ? sceneMeta.width : LAYOUT.width;
  const stageH = Number.isFinite(sceneMeta.height) && sceneMeta.height > 0 ? sceneMeta.height : LAYOUT.height;
  const sampledFrames = selectSampledFrames(sceneMeta.durationInFrames, opts.frames, opts.sampleCount ?? 5);

  let layoutSidecar = opts.layoutSidecar !== undefined
    ? opts.layoutSidecar
    : (opts.layout !== undefined ? opts.layout : undefined);
  let timingsSidecar = opts.timingsSidecar !== undefined
    ? opts.timingsSidecar
    : (opts.timings !== undefined ? opts.timings : undefined);
  let contentSidecar = opts.contentSidecar !== undefined
    ? opts.contentSidecar
    : (opts.content !== undefined ? opts.content : undefined);
  let workspaceSidecar = opts.workspaceSidecar !== undefined
    ? opts.workspaceSidecar
    : (opts.workspace !== undefined ? opts.workspace : undefined);
  let designSystemSidecar = opts.designSystemSidecar !== undefined
    ? opts.designSystemSidecar
    : (opts.designSystem !== undefined ? opts.designSystem : undefined);
  let cameraSidecar = opts.cameraSidecar !== undefined
    ? opts.cameraSidecar
    : (opts.camera !== undefined ? opts.camera : undefined);
  let motionSidecar = opts.motionSidecar !== undefined
    ? opts.motionSidecar
    : (opts.motion !== undefined ? opts.motion : undefined);
  let graphSidecar = opts.graphSidecar !== undefined
    ? opts.graphSidecar
    : (opts.graph !== undefined ? opts.graph : undefined);
  let compositorSidecar = opts.compositorSidecar !== undefined
    ? opts.compositorSidecar
    : (opts.compositor !== undefined ? opts.compositor : undefined);
  if (opts.contentSvgXmlBySrc !== undefined && opts.contentSvgXmlBySrc !== null && !isPlainSidecarObject(opts.contentSvgXmlBySrc)) {
    throw new TypeError('runVisualAudit option "contentSvgXmlBySrc" must be a plain object');
  }
  const inlineContentSvgXml = opts.contentSvgXmlBySrc ?? {};
  let contentSvgXmlBySrc = { ...inlineContentSvgXml };

  const shouldResolveFromDisk = Boolean(scenePath) && (
    [
      layoutSidecar,
      timingsSidecar,
      contentSidecar,
      workspaceSidecar,
      designSystemSidecar,
      cameraSidecar,
      motionSidecar,
      graphSidecar,
      compositorSidecar,
    ].some((v) => v === undefined || typeof v === 'string' || (v && typeof v === 'object'))
    || Boolean(
      opts.layoutPath
      || opts.timingsPath
      || opts.contentPath
      || opts.workspacePath
      || opts.designSystemPath
      || opts.cameraPath
      || opts.motionPath
      || opts.graphPath
      || opts.compositorPath,
    )
  );

  if (shouldResolveFromDisk) {
    const { resolveSceneSidecars } = await import('../render/headless-renderer.js');
    const resolvedSidecars = await resolveSceneSidecars(scenePath, {
      layout: layoutSidecar,
      layoutPath: opts.layoutPath,
      timings: timingsSidecar,
      timingsPath: opts.timingsPath,
      content: contentSidecar,
      contentPath: opts.contentPath,
      workspace: workspaceSidecar,
      workspacePath: opts.workspacePath,
      designSystem: designSystemSidecar,
      designSystemPath: opts.designSystemPath,
      camera: cameraSidecar,
      cameraPath: opts.cameraPath,
      motion: motionSidecar,
      motionPath: opts.motionPath,
      graph: graphSidecar,
      graphPath: opts.graphPath,
      compositor: compositorSidecar,
      compositorPath: opts.compositorPath,
      deferNearClip: true,
    });
    layoutSidecar = resolvedSidecars.layout;
    timingsSidecar = resolvedSidecars.timings;
    contentSidecar = resolvedSidecars.content;
    workspaceSidecar = resolvedSidecars.workspace;
    designSystemSidecar = resolvedSidecars.designSystem;
    cameraSidecar = resolvedSidecars.camera;
    motionSidecar = resolvedSidecars.motion;
    graphSidecar = resolvedSidecars.graph;
    compositorSidecar = resolvedSidecars.compositor;
    contentSvgXmlBySrc = {
      ...(resolvedSidecars.contentSvgXmlBySrc ?? {}),
      ...inlineContentSvgXml,
    };
  } else {
    for (const [name, val] of [
      ['layout', layoutSidecar],
      ['layoutPath', opts.layoutPath],
      ['timings', timingsSidecar],
      ['timingsPath', opts.timingsPath],
      ['content', contentSidecar],
      ['contentPath', opts.contentPath],
      ['workspace', workspaceSidecar],
      ['workspacePath', opts.workspacePath],
      ['designSystem', designSystemSidecar],
      ['designSystemPath', opts.designSystemPath],
      ['camera', cameraSidecar],
      ['cameraPath', opts.cameraPath],
      ['motion', motionSidecar],
      ['motionPath', opts.motionPath],
      ['graph', graphSidecar],
      ['graphPath', opts.graphPath],
      ['compositor', compositorSidecar],
      ['compositorPath', opts.compositorPath],
    ]) {
      if (typeof val === 'string') {
        throw new TypeError(
          `runVisualAudit option "${name}" path string requires a scenePath (inline scene objects must pass a plain object or false)`,
        );
      }
    }
    const hasInlineLayoutOrTimings = (layoutSidecar && typeof layoutSidecar === 'object')
      || (timingsSidecar && typeof timingsSidecar === 'object');
    const hasInlinePipelineSidecars = [
      contentSidecar,
      workspaceSidecar,
      designSystemSidecar,
      cameraSidecar,
      motionSidecar,
    ].some((v) => v && typeof v === 'object');
    const hasInlineGraph = Boolean(graphSidecar && typeof graphSidecar === 'object');
    const hasInlineCompositor = Boolean(compositorSidecar && typeof compositorSidecar === 'object');
    const serverMod = hasInlineLayoutOrTimings ? await import('../studio/server.js') : null;
    const pipelineMod = hasInlinePipelineSidecars ? await import('../studio/w12/sidecars/sidecar-pipeline.js') : null;
    const graphMod = hasInlineGraph ? await import('../studio/w12/sidecars/graph-sidecar.js') : null;
    const compositorMod = hasInlineCompositor ? await import('../studio/w12/sidecars/compositor-sidecar.js') : null;

    if (layoutSidecar === false || layoutSidecar === undefined || layoutSidecar === null) {
      layoutSidecar = null;
    } else if (typeof layoutSidecar === 'object' && !Array.isArray(layoutSidecar)) {
      layoutSidecar = serverMod.validateLayoutSidecar(layoutSidecar, { deferNearClip: true });
    } else {
      throw new TypeError('runVisualAudit option "layout" must be a plain object, path string, or false');
    }

    if (timingsSidecar === false || timingsSidecar === undefined || timingsSidecar === null) {
      timingsSidecar = null;
    } else if (typeof timingsSidecar === 'object' && !Array.isArray(timingsSidecar)) {
      timingsSidecar = serverMod.validateTimingsSidecar(timingsSidecar);
    } else {
      throw new TypeError('runVisualAudit option "timings" must be a plain object, path string, or false');
    }

    if (contentSidecar === false || contentSidecar === undefined || contentSidecar === null) {
      contentSidecar = null;
    } else if (typeof contentSidecar === 'object' && !Array.isArray(contentSidecar)) {
      contentSidecar = pipelineMod.validateContentSidecar(contentSidecar);
    } else {
      throw new TypeError('runVisualAudit option "content" must be a plain object, path string, or false');
    }

    if (workspaceSidecar === false || workspaceSidecar === undefined || workspaceSidecar === null) {
      workspaceSidecar = null;
    } else if (typeof workspaceSidecar === 'object' && !Array.isArray(workspaceSidecar)) {
      workspaceSidecar = pipelineMod.validateWorkspaceSidecar(workspaceSidecar);
    } else {
      throw new TypeError('runVisualAudit option "workspace" must be a plain object, path string, or false');
    }

    if (designSystemSidecar === false || designSystemSidecar === undefined || designSystemSidecar === null) {
      designSystemSidecar = null;
    } else if (typeof designSystemSidecar === 'object' && !Array.isArray(designSystemSidecar)) {
      designSystemSidecar = pipelineMod.validateDesignSystemDoc(designSystemSidecar);
    } else {
      throw new TypeError('runVisualAudit option "designSystem" must be a plain object, path string, or false');
    }

    if (cameraSidecar === false || cameraSidecar === undefined || cameraSidecar === null) {
      cameraSidecar = null;
    } else if (typeof cameraSidecar === 'object' && !Array.isArray(cameraSidecar)) {
      cameraSidecar = pipelineMod.validateCameraSidecar(cameraSidecar);
    } else {
      throw new TypeError('runVisualAudit option "camera" must be a plain object, path string, or false');
    }

    if (motionSidecar === false || motionSidecar === undefined || motionSidecar === null) {
      motionSidecar = null;
    } else if (typeof motionSidecar === 'object' && !Array.isArray(motionSidecar)) {
      motionSidecar = pipelineMod.validateMotionSidecar(motionSidecar);
    } else {
      throw new TypeError('runVisualAudit option "motion" must be a plain object, path string, or false');
    }

    if (graphSidecar === false || graphSidecar === undefined || graphSidecar === null) {
      graphSidecar = null;
    } else if (typeof graphSidecar === 'object' && !Array.isArray(graphSidecar)) {
      graphSidecar = graphMod.validateGraphSidecar(graphSidecar);
    } else {
      throw new TypeError('runVisualAudit option "graph" must be a plain object, path string, or false');
    }

    if (compositorSidecar === false || compositorSidecar === undefined || compositorSidecar === null) {
      compositorSidecar = null;
    } else if (typeof compositorSidecar === 'object' && !Array.isArray(compositorSidecar)) {
      compositorSidecar = compositorMod.validateCompositorSidecar(compositorSidecar);
    } else {
      throw new TypeError('runVisualAudit option "compositor" must be a plain object, path string, or false');
    }
  }

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
    '.geojson': 'application/geo+json; charset=utf-8',
    '.topojson': 'application/topo+json; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
  };

  if (!auditExitHookRegistered) {
    auditExitHookRegistered = true;
    process.once('exit', () => {
      for (const pid of activeAuditBrowserPids) {
        killPidTreeSync(pid, childProcessMod.execFileSync);
      }
      activeAuditBrowserPids.clear();
    });
  }

  const signal = opts.signal ?? null;
  const makeAbortError = () => {
    const err = new Error(
      typeof signal?.reason === 'string'
        ? signal.reason
        : (signal?.reason?.message || 'Visual audit aborted'),
    );
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    return err;
  };
  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw makeAbortError();
    }
  };
  throwIfAborted();

  let server = null;
  let workspaceDir = null;
  let userDataDir = null;
  let child = null;
  let exited = true;
  let exitPromise = Promise.resolve();
  let pageWs = null;
  let browserWsUrl = null;
  let primaryError = null;
  let releaseChromeSlot = null;

  let abortReject = null;
  let abortListener = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        abortReject = reject;
        abortListener = () => {
          try {
            if (pageWs && (pageWs.readyState === WebSocket.OPEN || pageWs.readyState === WebSocket.CONNECTING)) {
              pageWs.close();
            }
          } catch {
            // ignore
          }
          reject(makeAbortError());
        };
        if (signal.aborted) {
          abortListener();
        } else {
          signal.addEventListener('abort', abortListener, { once: true });
        }
      })
    : null;
  // Prevent unhandledRejection when abort fires outside an active race
  if (abortPromise) abortPromise.catch(() => {});
  const raceAbort = (p) => (abortPromise ? Promise.race([p, abortPromise]) : p);

  try {
    const slotPromise = acquireChromeSlot(netMod, CHROME_SLOT_PORTS, opts.slotWaitTimeoutMs ?? 300_000);
    try {
      releaseChromeSlot = await raceAbort(slotPromise);
    } catch (slotErr) {
      slotPromise.then((rel) => rel?.()).catch(() => {});
      throw slotErr;
    }
    throwIfAborted();
    try {
    server = httpMod.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(reqUrl.pathname);

        if (pathname === '/__audit_harness.html') {
          const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/assets/fonts/fonts.css">
  <link rel="stylesheet" href="/assets/katex/katex.min.css">
  <style>
    html, body { margin: 0; padding: 0; background: #060608; overflow: hidden; width: ${stageW}px; height: ${stageH}px; }
    #stage-wrap { position: relative; width: ${stageW}px; height: ${stageH}px; background: #060608; }
    #fm-stage { position: absolute; left: 0; top: 0; width: ${stageW}px; height: ${stageH}px; }
    #fm-math-layer { position: absolute; left: 0; top: 0; width: ${stageW}px; height: ${stageH}px; pointer-events: none; overflow: hidden; }
  </style>
</head>
<body>
  <div id="stage-wrap">
    <canvas id="fm-stage" width="${stageW}" height="${stageH}"></canvas>
    <div id="fm-math-layer"></div>
  </div>
</body>
</html>`;
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': Buffer.byteLength(html, 'utf8'),
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        }

        if (pathname === '/__audit_scene.js') {
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Content-Length': Buffer.byteLength(sceneSource, 'utf8'),
            'Cache-Control': 'no-store',
          });
          res.end(sceneSource);
          return;
        }

        let baseDir = repoRoot;
        let rel = pathname.replace(/^\/+/, '');
        if (pathname.startsWith('/__scene_dir/') && sceneDir) {
          baseDir = sceneDir;
          rel = pathname.slice('/__scene_dir/'.length);
        }

        const fullPath = pathMod.resolve(baseDir, rel);
        const relCheck = pathMod.relative(baseDir, fullPath);
        if (relCheck.startsWith('..') || pathMod.isAbsolute(relCheck)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        const data = await fsPromises.readFile(fullPath);
        const ext = pathMod.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not Found');
      }
    });
    server.keepAliveTimeout = 60_000;
    server.headersTimeout = 65_000;
    server.requestTimeout = 0;

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    workspaceDir = await fsPromises.mkdtemp(pathMod.join(osMod.tmpdir(), 'fremion-audit-'));
    userDataDir = pathMod.join(workspaceDir, 'chrome-profile');
    await fsPromises.mkdir(userDataDir, { recursive: true });

    const chromePath = await discoverChromeBinary(opts.chromePath, fsPromises, pathMod);
    const disableGpu = opts.disableGpu ?? true;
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
      `--window-size=${stageW},${stageH}`,
      '--remote-allow-origins=*',
      'about:blank',
    ];

    child = childProcessMod.spawn(chromePath, launchArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TEMP: workspaceDir, TMP: workspaceDir, TMPDIR: workspaceDir },
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    if (child.pid) activeAuditBrowserPids.add(child.pid);
    exited = !child.pid;

    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    exitPromise = new Promise((resolve) => {
      child.once('error', () => {
        exited = true;
        if (child.pid) activeAuditBrowserPids.delete(child.pid);
        resolve();
      });
      child.once('exit', () => {
        exited = true;
        if (child.pid) activeAuditBrowserPids.delete(child.pid);
        resolve();
      });
    });

    const launchBudgetMs = Math.max(15_000, opts.launchTimeoutMs ?? 20_000);
    const devTools = await raceAbort(discoverCdpEndpoint(
      userDataDir,
      opts.launchTimeoutMs ?? 20_000,
      () => stderr,
      () => exited || Boolean(signal?.aborted),
      fsPromises,
      pathMod,
    ));
    throwIfAborted();
    browserWsUrl = devTools.browserWsUrl;

    const listFetchSignal = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, AbortSignal.timeout(launchBudgetMs)])
      : AbortSignal.timeout(launchBudgetMs);
    const listRes = await raceAbort(fetch(`http://127.0.0.1:${devTools.port}/json/list`, {
      signal: listFetchSignal,
    }));
    if (!listRes.ok) {
      throw new Error(`Chrome /json/list returned HTTP ${listRes.status}`);
    }
    const targets = await raceAbort(listRes.json());
    const pageTarget = Array.isArray(targets)
      ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      : null;
    if (!pageTarget) {
      throw new Error('No page target found in Chrome DevTools /json/list');
    }

    pageWs = await raceAbort(openCdpWebSocket(pageTarget.webSocketDebuggerUrl, Math.min(20_000, launchBudgetMs)));
    throwIfAborted();
    const cdp = attachCdpClient(pageWs, opts.commandTimeoutMs ?? 45_000);

    const pageErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      const msg = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Page exception';
      pageErrors.push(msg);
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: stageW,
      height: stageH,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Navigate to audit harness
    let navResolve;
    const navLoaded = new Promise((resolve) => { navResolve = resolve; });
    let harnessCommitted = false;
    const offFrameNav = cdp.on('Page.frameNavigated', (params) => {
      const f = params?.frame;
      if (f && !f.parentId && String(f.url || '').startsWith(`${baseUrl}/__audit_harness.html`)) {
        harnessCommitted = true;
      }
    });
    const offLoad = cdp.on('Page.loadEventFired', () => {
      if (harnessCommitted) {
        navResolve();
      }
    });
    let navTimer = null;
    try {
      const navRes = await raceAbort(cdp.send('Page.navigate', { url: `${baseUrl}/__audit_harness.html` }));
      if (navRes?.errorText) {
        throw new Error(`Audit harness navigation failed: ${navRes.errorText}`);
      }
      await raceAbort(Promise.race([
        navLoaded,
        new Promise((_, reject) => {
          navTimer = setTimeout(() => reject(new Error('Audit harness navigation timeout')), 25_000);
        }),
      ]));
    } finally {
      if (navTimer !== null) clearTimeout(navTimer);
      offFrameNav();
      offLoad();
    }

    const evalInPage = async (fn, ...args) => {
      throwIfAborted();
      const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
      const res = await raceAbort(cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      }));
      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate error';
        throw new Error(`Chrome audit evaluation failed: ${msg}`);
      }
      return res.result?.value;
    };

    // Setup Composition inside real Chrome DOM + preload scene-relevant fonts
    await evalInPage(async (inputProps, resolvedMeta, activeSidecarsInput) => {
      const [{ Composition, normalizeSceneModule }, { auditSceneGeometry, auditVisualMomentum, auditSpatialPanWindows }, sidecarPipeline, graphMod, compositorMod, sceneMod] = await Promise.all([
        import('/src/core/composition.js'),
        import('/src/qa/visual-auditor.js'),
        import('/src/studio/w12/sidecars/sidecar-pipeline.js'),
        import('/src/studio/w12/sidecars/graph-sidecar.js'),
        import('/src/studio/w12/sidecars/compositor-sidecar.js'),
        import('/__audit_scene.js'),
      ]);

      const rawDef = normalizeSceneModule(sceneMod);

      const sceneDef = {
        ...rawDef,
        ...(resolvedMeta?.id ? { id: resolvedMeta.id } : {}),
        ...(resolvedMeta?.width ? { width: resolvedMeta.width } : {}),
        ...(resolvedMeta?.height ? { height: resolvedMeta.height } : {}),
        ...(resolvedMeta?.fps ? { fps: resolvedMeta.fps } : {}),
        ...(resolvedMeta?.durationInFrames ? { durationInFrames: resolvedMeta.durationInFrames } : {}),
        ...(resolvedMeta?.defaultProps ? { defaultProps: resolvedMeta.defaultProps } : {}),
        ...(resolvedMeta?.props ? { _resolvedProps: resolvedMeta.props } : {}),
      };

      const comp = new Composition(sceneDef);
      const ctx = await comp.setup(resolvedMeta?.props ?? inputProps ?? {}, {
        mathLayer: document.getElementById('fm-math-layer'),
        audio: {
          addSfx: (e) => comp._lastTimeline?.sfx?.(e),
          addVoiceover: () => {},
        },
        readyOptions: { checkFonts: true, checkMedia: true },
      });

      const activeSidecars = activeSidecarsInput && typeof activeSidecarsInput === 'object'
        ? activeSidecarsInput
        : {};
      const evaluateFrameWithSidecars = (fr) => {
        comp.evaluate(fr, ctx);
        sidecarPipeline.evaluateSidecarsAtFrame(ctx.stage, ctx.timeline, activeSidecars, fr, {
          sceneFps: comp.fps,
          comp,
          compCtx: ctx,
          applyGraph: graphMod.applyGraphSidecar,
          applyCompositor: compositorMod.applyCompositorSidecar,
          validate: false,
        });
      };
      const reapplyPostRelayoutSidecars = (fr = 0, { evaluateDynamic = true } = {}) => {
        if (activeSidecars.layout && ctx.stage) {
          sidecarPipeline.applyLayoutPatchToStage(ctx.stage, ctx.timeline, activeSidecars.layout);
        }
        if (activeSidecars.workspace && ctx.stage) {
          sidecarPipeline.applyWorkspaceSidecar(ctx.stage, activeSidecars.workspace);
        }
        if (evaluateDynamic) {
          sidecarPipeline.evaluateSidecarsAtFrame(ctx.stage, ctx.timeline, activeSidecars, fr, {
            sceneFps: comp.fps,
            comp,
            compCtx: ctx,
            applyGraph: graphMod.applyGraphSidecar,
            applyCompositor: compositorMod.applyCompositorSidecar,
            validate: false,
          });
        }
      };

      sidecarPipeline.applyAllSidecarsToScene(ctx.stage, ctx.timeline, activeSidecars, {
        frame: 0,
        sceneFps: comp.fps,
        comp,
        compCtx: ctx,
        renderGate: ctx.renderGate,
        applyGraph: graphMod.applyGraphSidecar,
        applyCompositor: compositorMod.applyCompositorSidecar,
        svgXmlBySrc: activeSidecars.contentSvgXmlBySrc || {},
        validate: false,
        skipDynamic: true,
      });

      const CANVAS_TEXT_TYPES = new Set([
        'TextNode',
        'Text',
        'MarkupText',
        'BulletedList',
        'Title',
        'Paragraph',
        'CodeBlock',
        'Table',
        'MathTable',
        'DistributionPlot',
        'BoxPlot',
        'ViolinPlot',
        'TimelineRuler',
        'Callout',
        'Underbrace',
        'VectorArrow',
        'DecimalNumber',
        'Variable',
        'Odometer',
        'PolarPlane',
        'LinearTransformGrid',
        'ComplexPlane',
        'MatrixNode',
        'Viewport3D',
        'NumberLine',
        'UnitInterval',
        'BraceBetweenPoints',
        'Angle',
        'MathGraph',
        'DiGraph',
        'SecantSlopeGroup',
        'SampleSpace',
        'AgentSim2D',
        'AlgoTrace',
        'NeuralNetViz',
        'LiveHistogram',
        'KdePlot',
        'StackedAreaSeries',
        'Axes',
        'NumberPlane',
        'DataSeries',
        'GeoMap2D',
        'Iso3D',
        'Molecule2D',
        'SystemArchitecture',
        'VectorField2D',
        'WaveOptics',
        'EditorialCallout',
        'LowerThird',
        'CitationBadge',
        'SourceWatermark',
        'SubtitleTrack',
      ]);
      let hasMathExpr = false;
      let hasCanvasText = false;
      const seenSetupNodes = new WeakSet();
      const walkSetupNodes = (node) => {
        if (!node || typeof node !== 'object' || seenSetupNodes.has(node)) return;
        seenSetupNodes.add(node);
        const type = node.type || node.constructor?.name || '';
        if (type === 'AlwaysRedraw' && typeof node.ensureBuilt === 'function') {
          node.ensureBuilt();
        }
        if (type === 'MathExpr' || type === 'Tex' || type === 'MathTex' || type === 'TransformMatchingMath' || type === 'MathDerivation' || type === 'MathTable') hasMathExpr = true;
        if (CANVAS_TEXT_TYPES.has(type)) hasCanvasText = true;
        if (node._planeNodes instanceof Map) {
          for (const pNode of node._planeNodes.values()) walkSetupNodes(pNode);
        }
        if (Array.isArray(node.children)) {
          for (const ch of node.children) walkSetupNodes(ch);
        }
      };
      walkSetupNodes(ctx.stage?.root);
      walkSetupNodes(ctx.stage?.hud);

      if (typeof document !== 'undefined' && document.fonts) {
        if (hasMathExpr || hasCanvasText) {
          const preloadTasks = [];
          for (const face of document.fonts) {
            if (!face || face.status === 'loaded') continue;
            const fam = String(face.family || '').replace(/^['"]|['"]$/g, '');
            const isKatex = /^KaTeX_/i.test(fam);
            const isSceneCanvasFont = /^(Be Vietnam Pro|Inter|JetBrains Mono|Newsreader|Playpen Sans)$/i.test(fam);
            if ((hasMathExpr && isKatex) || isSceneCanvasFont) {
              preloadTasks.push(Promise.resolve(face.load()).catch(() => {}));
            }
          }
          if (preloadTasks.length > 0) {
            await Promise.all(preloadTasks);
          }
        }
        if (document.fonts.ready) {
          await document.fonts.ready;
        }
        const invSeen = new WeakSet();
        const invWalk = (n) => {
          if (!n || invSeen.has(n)) return;
          invSeen.add(n);
          if (typeof n.invalidateBounds === 'function') n.invalidateBounds();
          if (n._planeNodes instanceof Map) {
            for (const pn of n._planeNodes.values()) invWalk(pn);
          }
          if (Array.isArray(n.children)) {
            for (const ch of n.children) invWalk(ch);
          }
        };
        invWalk(ctx.stage?.root);
        invWalk(ctx.stage?.hud);
        if (typeof ctx.stage?.relayout === 'function') {
          ctx.stage.relayout();
        }
        reapplyPostRelayoutSidecars(0);
      }

      const canvas = document.getElementById('fm-stage');
      const canvasCtx = canvas.getContext('2d');

      window.__cwAudit = {
        comp,
        ctx,
        canvasCtx,
        auditSceneGeometry,
        auditVisualMomentum,
        auditSpatialPanWindows,
        evaluateFrameWithSidecars,
        reapplyPostRelayoutSidecars,
      };
    }, opts.inputProps || opts.props || {}, sceneMeta, {
      layout: layoutSidecar ?? null,
      timings: timingsSidecar ?? null,
      content: contentSidecar ?? null,
      workspace: workspaceSidecar ?? null,
      designSystem: designSystemSidecar ?? null,
      camera: cameraSidecar ?? null,
      motion: motionSidecar ?? null,
      graph: graphSidecar ?? null,
      compositor: compositorSidecar ?? null,
      contentSvgXmlBySrc: contentSvgXmlBySrc ?? {},
    });

    const pass1Combined = {
      passed: true,
      sampledFrames: [],
      violations: [],
      metrics: { minNegativeSpaceRatio: 1, maxOverlapAreaPx: 0, maxStaticHoldSec: 0 },
      geometryPerFrame: [],
    };
    const capturedPngs = [];

    for (const frame of sampledFrames) {
      const frameAudit = await evalInPage(async (f, auditOpts) => {
        const { comp, ctx, canvasCtx, auditSceneGeometry, evaluateFrameWithSidecars, reapplyPostRelayoutSidecars } = window.__cwAudit;
        const countLoadedFonts = () => {
          if (typeof document === 'undefined' || !document.fonts) return 0;
          let count = 0;
          for (const face of document.fonts) {
            if (face && face.status === 'loaded') count++;
          }
          return count;
        };
        const countConnectedMathNodes = () => (
          document.getElementById('fm-math-layer')?.children.length ?? 0
        );
        const invalidateStageFontBounds = (stage) => {
          const visited = new WeakSet();
          const walk = (node) => {
            if (!node || visited.has(node)) return;
            visited.add(node);
            if (typeof node.invalidateBounds === 'function') {
              node.invalidateBounds();
            }
            if (node._planeNodes instanceof Map) {
              for (const pNode of node._planeNodes.values()) walk(pNode);
            }
            if (Array.isArray(node.children)) {
              for (const ch of node.children) walk(ch);
            }
          };
          walk(stage?.root);
          walk(stage?.hud);
        };

        const loadedBefore = countLoadedFonts();
        const connectedBefore = countConnectedMathNodes();

        evaluateFrameWithSidecars(f);
        ctx.stage.renderFrame(canvasCtx, f / comp.fps, { frame: f });

        const mathLayer = document.getElementById('fm-math-layer');
        if (mathLayer) void mathLayer.offsetHeight;

        await new Promise((r) => requestAnimationFrame(r));

        let waitedForFonts = false;
        if (typeof document !== 'undefined' && document.fonts) {
          for (let iter = 0; iter < 5; iter++) {
            const loadingFaces = [];
            for (const face of document.fonts) {
              if (face && face.status === 'loading') {
                loadingFaces.push(Promise.resolve(face.loaded).catch(() => {}));
              }
            }
            if (document.fonts.status !== 'loading' && loadingFaces.length === 0) {
              break;
            }
            waitedForFonts = true;
            if (loadingFaces.length > 0) {
              await Promise.all(loadingFaces);
            }
            if (document.fonts.ready) {
              await document.fonts.ready;
            }
            await new Promise((r) => requestAnimationFrame(r));
          }
        }

        if (
          waitedForFonts
          || countLoadedFonts() !== loadedBefore
          || countConnectedMathNodes() !== connectedBefore
        ) {
          invalidateStageFontBounds(ctx.stage);
          if (typeof ctx.stage?.relayout === 'function') {
            ctx.stage.relayout();
          }
          if (typeof reapplyPostRelayoutSidecars === 'function') {
            reapplyPostRelayoutSidecars(f, { evaluateDynamic: false });
          }
          evaluateFrameWithSidecars(f);
          ctx.stage.renderFrame(canvasCtx, f / comp.fps, { frame: f });
          if (mathLayer) void mathLayer.offsetHeight;
        }

        const res = auditSceneGeometry(ctx.stage, ctx.timeline, [f], {
          ...auditOpts,
          evaluateFrame: (fr) => evaluateFrameWithSidecars(fr),
        });

        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return res;
      }, frame, {
        safeX: opts.safeX,
        safeY: opts.safeY,
        rulerHeight: opts.rulerHeight,
        hasTimelineRuler: opts.hasTimelineRuler,
        spatialWorld: opts.spatialWorld,
        skipMomentum: true,
      });

      pass1Combined.sampledFrames.push(frame);
      pass1Combined.violations.push(...frameAudit.violations);
      pass1Combined.geometryPerFrame.push(...frameAudit.geometryPerFrame);
      if (frameAudit.metrics.minNegativeSpaceRatio < pass1Combined.metrics.minNegativeSpaceRatio) {
        pass1Combined.metrics.minNegativeSpaceRatio = frameAudit.metrics.minNegativeSpaceRatio;
      }
      if (frameAudit.metrics.maxOverlapAreaPx > pass1Combined.metrics.maxOverlapAreaPx) {
        pass1Combined.metrics.maxOverlapAreaPx = frameAudit.metrics.maxOverlapAreaPx;
      }

      if (!opts.mp4Path && !opts.framePngPathsOrBuffers) {
        throwIfAborted();
        const shot = await raceAbort(cdp.send('Page.captureScreenshot', { format: 'png' }));
        capturedPngs.push(Buffer.from(shot.data, 'base64'));
      }
    }

    if (opts.checkMomentum !== false) {
      const momentumRes = await evalInPage((momentumOpts) => {
        const { ctx, auditVisualMomentum, evaluateFrameWithSidecars } = window.__cwAudit;
        if (!ctx?.timeline || typeof auditVisualMomentum !== 'function') {
          return { passed: true, maxStaticHoldSec: 0, staticIntervals: [], violations: [] };
        }
        return auditVisualMomentum(ctx.stage, ctx.timeline, {
          ...momentumOpts,
          restoreFrame: 0,
          evaluateFrame: (fr) => evaluateFrameWithSidecars(fr),
        });
      }, {
        warnHoldSec: opts.warnHoldSec,
        errorHoldSec: opts.errorHoldSec,
        sampleIntervalSec: opts.sampleIntervalSec,
        minPropEpsilon: opts.minPropEpsilon,
        minCameraDeltaPx: opts.minCameraDeltaPx,
        minZoomDelta: opts.minZoomDelta,
        minRotDelta: opts.minRotDelta,
      });
      if (momentumRes) {
        if (Number.isFinite(momentumRes.maxStaticHoldSec)) {
          pass1Combined.metrics.maxStaticHoldSec = momentumRes.maxStaticHoldSec;
        }
        if (Array.isArray(momentumRes.violations) && momentumRes.violations.length > 0) {
          pass1Combined.violations.push(...momentumRes.violations);
        }
      }
    }

    if (opts.includeSpatialPan === true) {
      const panRes = await evalInPage((framesToAudit, panOpts) => {
        const { comp, ctx, auditSpatialPanWindows, evaluateFrameWithSidecars } = window.__cwAudit;
        if (!ctx?.stage || typeof auditSpatialPanWindows !== 'function') {
          return { active: false, passed: true, violations: [], metrics: { windowCount: 0 } };
        }
        return auditSpatialPanWindows(ctx.stage, ctx.timeline, framesToAudit, {
          ...panOpts,
          durationInFrames: comp.durationInFrames,
          evaluateFrame: (fr) => evaluateFrameWithSidecars(fr),
        });
      }, sampledFrames, {
        safeX: opts.safeX,
        safeY: opts.safeY,
        rulerHeight: opts.rulerHeight,
        hasTimelineRuler: opts.hasTimelineRuler,
      });
      if (panRes) {
        pass1Combined.metrics.spatialPanActive = Boolean(panRes.active);
        pass1Combined.metrics.spatialPanWindows = panRes.metrics?.windowCount ?? 0;
        pass1Combined.metrics.suppressedFlightCrossings = panRes.metrics?.suppressedFlightCrossings ?? 0;
        if (Array.isArray(panRes.violations) && panRes.violations.length > 0) {
          pass1Combined.violations.push(...panRes.violations);
        }
      }
    }

    pass1Combined.passed = pass1Combined.violations.every((v) => v.severity !== 'error');

    if (pageErrors.length > 0) {
      throw new Error(`Chrome runtime page errors during audit: ${pageErrors.join(' | ')}`);
    }

    let pngInputs = capturedPngs;
    if (opts.framePngPathsOrBuffers) {
      pngInputs = opts.framePngPathsOrBuffers;
    } else if (opts.mp4Path) {
      const kfDir = pathMod.join(workspaceDir, 'keyframes');
      await fsPromises.mkdir(kfDir, { recursive: true });
      pngInputs = await extractMp4Frames(
        pathMod.resolve(opts.mp4Path),
        sampledFrames,
        kfDir,
        opts,
        childProcessMod,
        utilMod,
        fsPromises,
        pathMod,
      );
    }

    return await auditRenderedFrames(pngInputs, pass1Combined, {
      ...opts,
      frames: sampledFrames,
    });
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    if (server) {
      try {
        server.closeAllConnections?.();
        if (server.listening) {
          await new Promise((resolve) => server.close(() => resolve()));
        } else {
          try { server.close(); } catch {}
        }
      } catch (serverErr) {
        if (primaryError) {
          console.warn('[VisualAuditor] HTTP server close warning:', serverErr?.message || serverErr);
        }
      }
    }

    try {
      if (pageWs && (pageWs.readyState === WebSocket.OPEN || pageWs.readyState === WebSocket.CONNECTING)) {
        pageWs.close();
      }
    } catch {
      // ignore
    }

    if (!exited && browserWsUrl && !signal?.aborted) {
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
        // fallback kill below
      }
    }

    if (child?.pid && (!exited || process.platform !== 'win32')) {
      await killPidTreeAsync(child.pid, execFileAsync);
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
    if (child?.pid) activeAuditBrowserPids.delete(child.pid);
    try { child?.stderr?.destroy(); } catch {}

    const winProcMarker = workspaceDir || userDataDir;
    let winCloseStatus = { ok: true, remainingPids: [], error: null };
    if (process.platform === 'win32' && child && winProcMarker) {
      winCloseStatus = await ensureUserDataDirClosedWindows(winProcMarker, execFileAsync, {
        liveKillTimeoutMs: 30_000,
        rundownTimeoutMs: 120_000,
      });
    }

    if (workspaceDir) {
      let cleanupErr = null;
      try {
        await removeDirWithRetries(workspaceDir, fsPromises);
      } catch (err) {
        cleanupErr = err;
      }

      if (cleanupErr) {
        let stillExists = false;
        try {
          await fsPromises.access(workspaceDir);
          stillExists = true;
        } catch (accessErr) {
          stillExists = accessErr?.code !== 'ENOENT';
        }
        if (stillExists) {
          const procNote = winCloseStatus && !winCloseStatus.ok
            ? ` (remaining Chrome PIDs: [${winCloseStatus.remainingPids.join(', ')}]${winCloseStatus.error ? `, psError: ${winCloseStatus.error.message}` : ''})`
            : '';
          const leakMsg = `VisualAuditor failed to remove workspace "${workspaceDir}"${procNote}: ${cleanupErr.message || cleanupErr}`;
          if (primaryError) {
            console.warn(`[VisualAuditor] ${leakMsg}`);
          } else {
            throw new Error(leakMsg, { cause: cleanupErr });
          }
        }
      }
    }

    if (winCloseStatus && !winCloseStatus.ok) {
      const procLeakMsg = `VisualAuditor Chrome/Edge child processes for "${userDataDir}" did not exit cleanly (remaining PIDs: [${winCloseStatus.remainingPids.join(', ')}]${winCloseStatus.error ? `, psError: ${winCloseStatus.error.message}` : ''})`;
      if (primaryError) {
        console.warn(`[VisualAuditor] ${procLeakMsg}`);
      } else {
        throw new Error(procLeakMsg, winCloseStatus.error ? { cause: winCloseStatus.error } : undefined);
      }
    }
    }
  } finally {
    if (signal && abortListener) {
      signal.removeEventListener('abort', abortListener);
    }
    if (releaseChromeSlot) {
      await releaseChromeSlot();
    }
  }
}

const ALLOWED_CAMERA3D_SIDECAR_KEYS = new Set(['phi', 'theta', 'gamma', 'zoom', 'distance']);
const ALLOWED_NODE_TRANSFORM_KEYS = new Set(['x', 'y', 'scaleX', 'scaleY', 'rotation']);
const ALLOWED_WAYPOINT_KEYS = new Set(['x', 'y', 'zoom', 'rotation']);
const FORBIDDEN_SIDECAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SIDECAR_CAMERA3D_UPDATER_ID = '__fm_sidecar_camera3d';

function isPlainSidecarObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function collectStageMaxNearClipById(stage, nfcStr) {
  const maxNear = new Map();
  if (!stage) return maxNear;
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || visited.has(node)) return;
    visited.add(node);
    const nc = node.camera3d && typeof node.camera3d === 'object' && Number.isFinite(node.camera3d.nearClip)
      ? node.camera3d.nearClip
      : null;
    if (nc !== null) {
      for (const id of [nfcStr(node.id).trim(), nfcStr(node.meta?.fremion?.nodeId).trim()]) {
        if (!id) continue;
        const prev = maxNear.get(id);
        if (prev === undefined || nc > prev) maxNear.set(id, nc);
      }
    }
    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) walk(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) walk(ch);
    }
  };
  walk(stage.root);
  walk(stage.hud);
  return maxNear;
}

/**
 * Browser-safe synchronous helper applying validated `timings` and `layout`
 * (including `camera3d` orbital overrides) sidecars onto an evaluated Stage & Timeline.
 * Throws loudly if W11/W12/W13 sidecars (`content`, `designSystem`, `workspace`,
 * `motion`, `camera`, `graph`, `compositor`) are passed here; use
 * `applySidecarsToScene` from `src/render/headless-renderer.js` or
 * `applyAllSidecarsToScene` from `src/studio/w12/sidecars/sidecar-pipeline.js`.
 */
export function applySidecarsToScene(stage, timeline, sidecars = {}) {
  const opts = sidecars && typeof sidecars === 'object' ? sidecars : {};
  const unsupportedKeys = [
    ['content', opts.contentSidecar ?? opts.content],
    ['designSystem', opts.designSystemSidecar ?? opts.designSystem],
    ['workspace', opts.workspaceSidecar ?? opts.workspace],
    ['motion', opts.motionSidecar ?? opts.motion],
    ['camera', opts.cameraSidecar ?? opts.camera],
    ['graph', opts.graphSidecar ?? opts.graph],
    ['compositor', opts.compositorSidecar ?? opts.compositor],
  ]
    .filter(([, val]) => val !== null && val !== undefined)
    .map(([name]) => name);
  if (unsupportedKeys.length > 0) {
    throw new Error(
      `visual-auditor.js applySidecarsToScene only supports synchronous "timings" and "layout" sidecars; `
      + `unsupported sidecar(s): ${unsupportedKeys.join(', ')}. `
      + `Use applySidecarsToScene in src/render/headless-renderer.js or applyAllSidecarsToScene in src/studio/w12/sidecars/sidecar-pipeline.js.`,
    );
  }
  const rawTimings = opts.timingsSidecar ?? opts.timings ?? null;
  const rawLayout = opts.layoutSidecar ?? opts.layout ?? (opts.nodes || opts.waypoints ? opts : null);

  let appliedTimings = null;
  if (rawTimings !== null && rawTimings !== undefined) {
    if (!isPlainSidecarObject(rawTimings)) {
      throw new TypeError('Timings sidecar must be a plain object');
    }
    appliedTimings = rawTimings;
    if (timeline && typeof timeline.loadTimings === 'function') {
      timeline.loadTimings(appliedTimings);
    }
  }

  let appliedLayout = null;
  if (rawLayout !== null && rawLayout !== undefined) {
    if (!isPlainSidecarObject(rawLayout)) {
      throw new TypeError('Layout sidecar must be a plain object');
    }
    const nfcStr = (v) => (v === undefined || v === null ? '' : String(v).normalize('NFC'));
    const assertNoForbiddenOwnKeys = (obj, label) => {
      for (const rawKey of Object.getOwnPropertyNames(obj)) {
        const normKey = nfcStr(rawKey).trim();
        if (FORBIDDEN_SIDECAR_KEYS.has(rawKey) || FORBIDDEN_SIDECAR_KEYS.has(normKey)) {
          throw new RangeError(`Forbidden ${label} "${rawKey}"`);
        }
        if (!Object.prototype.propertyIsEnumerable.call(obj, rawKey)) {
          throw new RangeError(`Non-enumerable ${label} "${rawKey}" is not allowed`);
        }
      }
    };
    assertNoForbiddenOwnKeys(rawLayout, 'layout sidecar key');
    if (sidecars.strictTopLevel !== false) {
      const allowedTop = new Set(['version', 'nodes', 'waypoints']);
      for (const key of Object.getOwnPropertyNames(rawLayout)) {
        if (!allowedTop.has(key)) {
          throw new RangeError(`Unknown top-level field in layout sidecar: "${key}"`);
        }
      }
      if (rawLayout.version !== undefined && rawLayout.version !== 1) {
        throw new RangeError(`Layout sidecar version must be 1, got ${rawLayout.version}`);
      }
    }
    if (rawLayout.nodes !== undefined && !isPlainSidecarObject(rawLayout.nodes)) {
      throw new TypeError('Layout sidecar "nodes" must be a plain object');
    }
    if (rawLayout.waypoints !== undefined && !isPlainSidecarObject(rawLayout.waypoints)) {
      throw new TypeError('Layout sidecar "waypoints" must be a plain object');
    }
    const nodesMap = rawLayout.nodes ?? {};
    const wpMap = rawLayout.waypoints ?? {};
    assertNoForbiddenOwnKeys(nodesMap, 'sidecar node id');
    assertNoForbiddenOwnKeys(wpMap, 'sidecar waypoint id');
    const maxNearClipById = collectStageMaxNearClipById(stage, nfcStr);
    const normNodesMap = new Map();
    const normWpMap = new Map();

    // Validate nodes & camera3d entries loudly
    for (const [rawNodeId, patch] of Object.entries(nodesMap)) {
      const nodeId = nfcStr(rawNodeId).trim();
      if (FORBIDDEN_SIDECAR_KEYS.has(rawNodeId) || FORBIDDEN_SIDECAR_KEYS.has(nodeId)) {
        throw new RangeError(`Forbidden sidecar node id "${rawNodeId}"`);
      }
      if (!nodeId || !isPlainSidecarObject(patch)) {
        throw new TypeError(`Sidecar node "${rawNodeId}" must be a plain object`);
      }
      assertNoForbiddenOwnKeys(patch, `sidecar transform field on "${nodeId}"`);
      normNodesMap.set(nodeId, patch);
      for (const [prop, val] of Object.entries(patch)) {
        if (prop === 'camera3d') continue;
        if (!ALLOWED_NODE_TRANSFORM_KEYS.has(prop)) {
          throw new RangeError(`Unknown sidecar transform field "${prop}" on "${nodeId}"`);
        }
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          throw new RangeError(`Sidecar "${nodeId}".${prop} must be a finite number`);
        }
      }
      if (patch.camera3d !== undefined) {
        if (!isPlainSidecarObject(patch.camera3d)) {
          throw new TypeError(`Sidecar node "${nodeId}".camera3d must be a plain object`);
        }
        assertNoForbiddenOwnKeys(patch.camera3d, `camera3d sidecar field on "${nodeId}"`);
        const nearClip = maxNearClipById.has(nodeId) ? maxNearClipById.get(nodeId) : 0.25;
        for (const [k, v] of Object.entries(patch.camera3d)) {
          if (!ALLOWED_CAMERA3D_SIDECAR_KEYS.has(k)) {
            throw new RangeError(`Unknown camera3d sidecar field "${k}" on "${nodeId}"`);
          }
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new RangeError(`Sidecar "${nodeId}".camera3d.${k} must be a finite number`);
          }
          if (k === 'zoom' && v <= 0) {
            throw new RangeError(`Sidecar "${nodeId}".camera3d.zoom must be > 0, got ${v}`);
          }
          if (k === 'distance' && v <= nearClip) {
            throw new RangeError(`Sidecar "${nodeId}".camera3d.distance (${v}) must be > nearClip (${nearClip})`);
          }
        }
      }
    }

    // Validate waypoints entries loudly
    for (const [rawWpId, patch] of Object.entries(wpMap)) {
      const wpId = nfcStr(rawWpId).trim();
      if (FORBIDDEN_SIDECAR_KEYS.has(rawWpId) || FORBIDDEN_SIDECAR_KEYS.has(wpId)) {
        throw new RangeError(`Forbidden sidecar waypoint id "${rawWpId}"`);
      }
      if (!wpId || !isPlainSidecarObject(patch)) {
        throw new TypeError(`Sidecar waypoint "${rawWpId}" must be a plain object`);
      }
      assertNoForbiddenOwnKeys(patch, `sidecar waypoint field on "${wpId}"`);
      normWpMap.set(wpId, patch);
      for (const [prop, val] of Object.entries(patch)) {
        if (!ALLOWED_WAYPOINT_KEYS.has(prop)) {
          throw new RangeError(`Unknown sidecar waypoint field "${prop}" on "${wpId}"`);
        }
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          throw new RangeError(`Sidecar waypoint "${wpId}".${prop} must be a finite number`);
        }
        if (prop === 'zoom' && (val <= 0.05 || val > 10)) {
          throw new RangeError(`Sidecar waypoint "${wpId}".zoom must be in (0.05, 10], got ${val}`);
        }
      }
    }

    appliedLayout = rawLayout;
    const visited = new WeakSet();
    const walkAndApply = (node) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      const candidates = [nfcStr(node.id).trim(), nfcStr(node.meta?.fremion?.nodeId).trim()].filter(Boolean);
      let patch = null;
      for (const key of candidates) {
        if (normNodesMap.has(key)) {
          patch = normNodesMap.get(key);
          break;
        }
      }
      if (patch && typeof patch === 'object') {
        for (const prop of ALLOWED_NODE_TRANSFORM_KEYS) {
          if (Number.isFinite(patch[prop])) {
            node[prop] = patch[prop];
            if (node._initialState && typeof node._initialState === 'object') {
              node._initialState[prop] = patch[prop];
            }
          }
        }
        if (node.camera3d && typeof node.camera3d === 'object') {
          if (patch.camera3d && typeof patch.camera3d === 'object') {
            const nearClip = Number.isFinite(node.camera3d.nearClip) ? node.camera3d.nearClip : 0.25;
            const camEntries = [];
            for (const cProp of ALLOWED_CAMERA3D_SIDECAR_KEYS) {
              if (Number.isFinite(patch.camera3d[cProp])) {
                const cVal = patch.camera3d[cProp];
                if (cProp === 'zoom' && cVal <= 0) {
                  throw new RangeError(`Sidecar "${node.id}".camera3d.zoom must be > 0, got ${cVal}`);
                }
                if (cProp === 'distance' && cVal <= nearClip) {
                  throw new RangeError(`Sidecar "${node.id}".camera3d.distance (${cVal}) must be > nearClip (${nearClip})`);
                }
                node.camera3d[cProp] = cVal;
                if (node.camera3d._initialState && typeof node.camera3d._initialState === 'object') {
                  node.camera3d._initialState[cProp] = cVal;
                }
                if (node._initialCamera3d && typeof node._initialCamera3d === 'object') {
                  node._initialCamera3d[cProp] = cVal;
                }
                if (node._initialState && typeof node._initialState === 'object') {
                  node._initialState[cProp] = cVal;
                }
                camEntries.push([cProp, cVal]);
              }
            }
            if (camEntries.length > 0 && typeof node.addUpdater === 'function') {
              node.addUpdater((n) => {
                if (!n?.camera3d) return;
                for (let i = 0; i < camEntries.length; i++) {
                  n.camera3d[camEntries[i][0]] = camEntries[i][1];
                }
              }, { priority: -1e9, id: SIDECAR_CAMERA3D_UPDATER_ID });
            } else if (typeof node.removeUpdater === 'function') {
              node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
            }
          } else if (typeof node.removeUpdater === 'function') {
            node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
          }
        }
        if (typeof node.invalidateBounds === 'function') {
          node.invalidateBounds();
        }
      } else if (node.camera3d && typeof node.removeUpdater === 'function') {
        node.removeUpdater(SIDECAR_CAMERA3D_UPDATER_ID);
      }
      if (node._planeNodes instanceof Map) {
        for (const pNode of node._planeNodes.values()) walkAndApply(pNode);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walkAndApply(ch);
      }
    };
    if (stage) {
      walkAndApply(stage.root);
      walkAndApply(stage.hud);
      if (timeline && typeof timeline.registerRoot === 'function') {
        if (stage.root && !timeline._rootNodes?.has(stage.root)) {
          timeline.registerRoot(stage.root);
        }
        if (stage.hud && !timeline._rootNodes?.has(stage.hud)) {
          timeline.registerRoot(stage.hud);
        }
      }
    }

    const wpLists = [
      stage?.meta?.cameraJourney?.waypoints,
      stage?.meta?.fremionSpatialWorld?.waypoints,
      stage?.meta?.spatialWorld?.waypoints,
    ];
    for (const list of wpLists) {
      if (!Array.isArray(list)) continue;
      for (const wp of list) {
        if (!wp || !wp.id) continue;
        const wpKey = nfcStr(wp.id).trim();
        const patch = normWpMap.get(wpKey) ?? null;
        if (!patch || typeof patch !== 'object') continue;
        if (Number.isFinite(patch.x)) wp.x = patch.x;
        if (Number.isFinite(patch.y)) wp.y = patch.y;
        if (Number.isFinite(patch.zoom) && patch.zoom > 0.05 && patch.zoom <= 10) wp.zoom = patch.zoom;
        if (Number.isFinite(patch.rotation)) wp.rotation = patch.rotation;
      }
    }
    if (timeline && stage?.camera && Array.isArray(timeline.tweens)) {
      const camTweens = timeline.tweens.filter((tw) => tw.target === stage.camera);
      camTweens.forEach((tw, idx) => {
        const key = nfcStr(tw.label || `wp_${String(idx + 1).padStart(2, '0')}`).trim();
        const patch = normWpMap.get(key) ?? null;
        if (!patch || typeof patch !== 'object') return;
        if (Number.isFinite(patch.x) && tw.props.x !== undefined) tw.props.x = patch.x;
        if (Number.isFinite(patch.y) && tw.props.y !== undefined) tw.props.y = patch.y;
        if (Number.isFinite(patch.zoom) && tw.props.zoom !== undefined) tw.props.zoom = patch.zoom;
        if (Number.isFinite(patch.rotation) && tw.props.rotation !== undefined) tw.props.rotation = patch.rotation;
      });
    }
    timeline?.bake?.();
  }

  return { layout: appliedLayout, timings: appliedTimings };
}

export default {
  DEFAULT_MOMENTUM_OPTIONS,
  auditCompoundSubBounds,
  auditSpatialPanWindows,
  auditVisualMomentum,
  auditSceneGeometry,
  auditCanvasPixels,
  auditRenderedFrames,
  runVisualAudit,
  parsePngBuffer,
  computeContrastRatio,
  checkEdgeBleed,
  applySidecarsToScene,
};
