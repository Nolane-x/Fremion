/**
 * Zero-Dependency Browser-Safe TopoJSON v1 Decoder (`ADR-027`, `W7-M2`)
 *
 * Pure JS ESM:
 * - 100% browser-safe & deterministic (zero Node builtins, zero nondeterministic RNG/clock APIs).
 * - Decodes TopoJSON v1 (`type: "Topology"`) with quantized delta-encoded `transform`
 *   (`{ scale, translate }`) and unquantized arcs into RFC 7946 GeoJSON `FeatureCollection`.
 * - Supports negative arc reversal (`~idx`), stitched endpoint deduplication,
 *   `Point`/`MultiPoint`/`LineString`/`MultiLineString`/`Polygon`/`MultiPolygon`/`GeometryCollection`,
 *   `id`/`properties`/top-level metadata preservation, and strict prototype-pollution & bounds rejection.
 */

const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));
const TOPOLOGY_STRUCTURAL_KEYS = Object.freeze(new Set(['type', 'arcs', 'objects', 'transform']));

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function assertSafeObjectKeys(obj, label = 'object') {
  if (!obj || typeof obj !== 'object') return;
  for (const key of FORBIDDEN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new TypeError(`TopoJSON ${label} contains forbidden key "${key}"`);
    }
  }
}

function safeCloneValue(val, label = 'value', depth = 0) {
  if (depth > 32) {
    throw new RangeError(`TopoJSON ${label} exceeds maximum nesting depth`);
  }
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'string' || t === 'number' || t === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.map((item, idx) => safeCloneValue(item, `${label}[${idx}]`, depth + 1));
  }
  if (typeof val === 'object') {
    assertSafeObjectKeys(val, label);
    const out = {};
    for (const key of Object.keys(val)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new TypeError(`TopoJSON ${label} contains forbidden key "${key}"`);
      }
      out[key] = safeCloneValue(val[key], `${label}.${key}`, depth + 1);
    }
    return out;
  }
  throw new TypeError(`TopoJSON ${label} contains unsupported value type "${t}"`);
}

function normZero(v) {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function parseTransform(rawTransform) {
  if (rawTransform === undefined || rawTransform === null) return null;
  if (!isPlainObject(rawTransform)) {
    throw new TypeError('TopoJSON transform must be a plain object { scale, translate }');
  }
  assertSafeObjectKeys(rawTransform, 'transform');
  const { scale, translate } = rawTransform;
  if (
    !Array.isArray(scale) || scale.length < 2
    || typeof scale[0] !== 'number' || !Number.isFinite(scale[0])
    || typeof scale[1] !== 'number' || !Number.isFinite(scale[1])
  ) {
    throw new RangeError('TopoJSON transform.scale must be [sx, sy] of finite numbers');
  }
  if (
    !Array.isArray(translate) || translate.length < 2
    || typeof translate[0] !== 'number' || !Number.isFinite(translate[0])
    || typeof translate[1] !== 'number' || !Number.isFinite(translate[1])
  ) {
    throw new RangeError('TopoJSON transform.translate must be [tx, ty] of finite numbers');
  }
  return {
    sx: scale[0],
    sy: scale[1],
    tx: translate[0],
    ty: translate[1],
  };
}

function validateCoordPair(pt, label) {
  if (
    !Array.isArray(pt) || pt.length < 2
    || typeof pt[0] !== 'number' || !Number.isFinite(pt[0])
    || typeof pt[1] !== 'number' || !Number.isFinite(pt[1])
  ) {
    throw new RangeError(`TopoJSON invalid coordinate in ${label}`);
  }
  if (pt.length > 2) {
    for (let i = 2; i < pt.length; i++) {
      if (typeof pt[i] !== 'number' || !Number.isFinite(pt[i])) {
        throw new RangeError(`TopoJSON invalid extra coordinate dimension in ${label}`);
      }
    }
  }
}

function transformPoint(pt, transform, label) {
  validateCoordPair(pt, label);
  if (!transform) {
    return pt.length === 2
      ? [normZero(pt[0]), normZero(pt[1])]
      : pt.map(normZero);
  }
  const lon = normZero(pt[0] * transform.sx + transform.tx);
  const lat = normZero(pt[1] * transform.sy + transform.ty);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new RangeError(`TopoJSON transformed coordinate overflow in ${label}`);
  }
  if (pt.length === 2) return [lon, lat];
  return [lon, lat, ...pt.slice(2).map(normZero)];
}

function decodeAllArcs(rawArcs, transform) {
  const decoded = new Array(rawArcs.length);
  for (let i = 0; i < rawArcs.length; i++) {
    const rawArc = rawArcs[i];
    if (!Array.isArray(rawArc) || rawArc.length === 0) {
      throw new RangeError(`TopoJSON arcs[${i}] must be a non-empty coordinate array`);
    }
    const pts = new Array(rawArc.length);
    if (transform) {
      let accX = 0;
      let accY = 0;
      for (let j = 0; j < rawArc.length; j++) {
        const pt = rawArc[j];
        validateCoordPair(pt, `arcs[${i}][${j}]`);
        accX += pt[0];
        accY += pt[1];
        const lon = normZero(accX * transform.sx + transform.tx);
        const lat = normZero(accY * transform.sy + transform.ty);
        if (!Number.isFinite(accX) || !Number.isFinite(accY) || !Number.isFinite(lon) || !Number.isFinite(lat)) {
          throw new RangeError(`TopoJSON transformed arc coordinate overflow in arcs[${i}][${j}]`);
        }
        pts[j] = pt.length === 2 ? [lon, lat] : [lon, lat, ...pt.slice(2).map(normZero)];
      }
    } else {
      for (let j = 0; j < rawArc.length; j++) {
        const pt = rawArc[j];
        validateCoordPair(pt, `arcs[${i}][${j}]`);
        pts[j] = pt.length === 2 ? [normZero(pt[0]), normZero(pt[1])] : pt.map(normZero);
      }
    }
    decoded[i] = pts;
  }
  return decoded;
}

function resolveArcPoints(decodedArcs, rawIndex, label) {
  if (typeof rawIndex !== 'number' || !Number.isSafeInteger(rawIndex)) {
    throw new RangeError(`TopoJSON ${label} contains non-safe-integer arc index: ${String(rawIndex)}`);
  }
  const reversed = rawIndex < 0;
  const realIdx = reversed ? (-rawIndex - 1) : rawIndex;
  if (realIdx < 0 || realIdx >= decodedArcs.length) {
    throw new RangeError(
      `TopoJSON ${label} arc index ${rawIndex} (resolved ${realIdx}) out of range [0, ${decodedArcs.length - 1}]`,
    );
  }
  const arc = decodedArcs[realIdx];
  if (!reversed) return arc;
  const rev = new Array(arc.length);
  for (let i = 0; i < arc.length; i++) {
    rev[i] = arc[arc.length - 1 - i];
  }
  return rev;
}

function coordsNearlyEqual(a, b) {
  return Math.abs(a[0] - b[0]) <= 1e-12 && Math.abs(a[1] - b[1]) <= 1e-12;
}

function stitchArcIndices(decodedArcs, arcIndices, label) {
  if (!Array.isArray(arcIndices) || arcIndices.length === 0) {
    throw new RangeError(`TopoJSON ${label} arc index list must be a non-empty array`);
  }
  const out = [];
  for (let i = 0; i < arcIndices.length; i++) {
    const pts = resolveArcPoints(decodedArcs, arcIndices[i], `${label}[${i}]`);
    const startIdx = (i > 0 && out.length > 0 && pts.length > 0 && coordsNearlyEqual(out[out.length - 1], pts[0]))
      ? 1
      : 0;
    for (let j = startIdx; j < pts.length; j++) {
      out.push(pts[j].slice());
    }
  }
  return out;
}

function decodeGeometry(geom, decodedArcs, transform, label, depth = 0) {
  if (depth > 32) {
    throw new RangeError(`TopoJSON ${label} exceeds maximum geometry nesting depth`);
  }
  if (geom === null) return null;
  if (!isPlainObject(geom)) {
    throw new TypeError(`TopoJSON ${label} must be a geometry object or null`);
  }
  assertSafeObjectKeys(geom, label);

  const gType = geom.type;
  if (gType === null || gType === undefined) {
    return null;
  }

  switch (gType) {
    case 'Point':
      return {
        type: 'Point',
        coordinates: transformPoint(geom.coordinates, transform, `${label}.coordinates`),
      };

    case 'MultiPoint': {
      if (!Array.isArray(geom.coordinates)) {
        throw new TypeError(`TopoJSON ${label} MultiPoint.coordinates must be an array`);
      }
      return {
        type: 'MultiPoint',
        coordinates: geom.coordinates.map((pt, idx) => transformPoint(pt, transform, `${label}.coordinates[${idx}]`)),
      };
    }

    case 'LineString':
      return {
        type: 'LineString',
        coordinates: stitchArcIndices(decodedArcs, geom.arcs, `${label}.arcs`),
      };

    case 'MultiLineString': {
      if (!Array.isArray(geom.arcs)) {
        throw new TypeError(`TopoJSON ${label} MultiLineString.arcs must be an array`);
      }
      return {
        type: 'MultiLineString',
        coordinates: geom.arcs.map((lineArcs, idx) => stitchArcIndices(decodedArcs, lineArcs, `${label}.arcs[${idx}]`)),
      };
    }

    case 'Polygon': {
      if (!Array.isArray(geom.arcs)) {
        throw new TypeError(`TopoJSON ${label} Polygon.arcs must be an array`);
      }
      return {
        type: 'Polygon',
        coordinates: geom.arcs.map((ringArcs, idx) => stitchArcIndices(decodedArcs, ringArcs, `${label}.arcs[${idx}]`)),
      };
    }

    case 'MultiPolygon': {
      if (!Array.isArray(geom.arcs)) {
        throw new TypeError(`TopoJSON ${label} MultiPolygon.arcs must be an array`);
      }
      return {
        type: 'MultiPolygon',
        coordinates: geom.arcs.map((polyArcs, pIdx) => {
          if (!Array.isArray(polyArcs)) {
            throw new TypeError(`TopoJSON ${label}.arcs[${pIdx}] must be an array of rings`);
          }
          return polyArcs.map((ringArcs, rIdx) => (
            stitchArcIndices(decodedArcs, ringArcs, `${label}.arcs[${pIdx}][${rIdx}]`)
          ));
        }),
      };
    }

    case 'GeometryCollection': {
      if (!Array.isArray(geom.geometries)) {
        throw new TypeError(`TopoJSON ${label} GeometryCollection.geometries must be an array`);
      }
      return {
        type: 'GeometryCollection',
        geometries: geom.geometries.map((sub, idx) => (
          decodeGeometry(sub, decodedArcs, transform, `${label}.geometries[${idx}]`, depth + 1)
        )),
      };
    }

    default:
      throw new RangeError(`TopoJSON ${label} has unsupported geometry type "${String(gType)}"`);
  }
}

function buildFeature(geomObj, decodedArcs, transform, label) {
  if (!isPlainObject(geomObj)) {
    throw new TypeError(`TopoJSON ${label} must be an object`);
  }
  assertSafeObjectKeys(geomObj, label);

  if (geomObj.properties !== undefined && geomObj.properties !== null && !isPlainObject(geomObj.properties)) {
    throw new TypeError(`TopoJSON ${label}.properties must be a plain object or null`);
  }
  if (
    geomObj.id !== undefined
    && typeof geomObj.id !== 'string'
    && !(typeof geomObj.id === 'number' && Number.isFinite(geomObj.id))
  ) {
    throw new TypeError(`TopoJSON ${label}.id must be a string or finite number`);
  }

  const feature = {
    type: 'Feature',
    properties: geomObj.properties !== undefined && geomObj.properties !== null
      ? safeCloneValue(geomObj.properties, `${label}.properties`)
      : {},
    geometry: decodeGeometry(geomObj, decodedArcs, transform, label, 0),
  };
  if (geomObj.id !== undefined) {
    feature.id = geomObj.id;
  }
  if (Array.isArray(geomObj.bbox)) {
    feature.bbox = safeCloneValue(geomObj.bbox, `${label}.bbox`);
  }
  return feature;
}

/**
 * Returns true if `input` is a structurally plausible TopoJSON v1 Topology object.
 */
export function isTopoJson(input) {
  return (
    Boolean(input)
    && typeof input === 'object'
    && !Array.isArray(input)
    && input.type === 'Topology'
    && Boolean(input.objects)
    && typeof input.objects === 'object'
    && !Array.isArray(input.objects)
    && Array.isArray(input.arcs)
  );
}

/**
 * Decode a TopoJSON v1 `Topology` object into an RFC 7946 GeoJSON `FeatureCollection`.
 *
 * @param {object} topology - TopoJSON v1 Topology object.
 * @param {string|null} [objectName=null] - Optional named object inside `topology.objects`;
 *   when `null`/`undefined`, decodes all objects in `topology.objects` in key order.
 * @returns {object} GeoJSON `FeatureCollection` preserving `id`, `properties`, and top-level metadata.
 */
export function decodeTopoJson(topology, objectName = null) {
  if (!isPlainObject(topology)) {
    throw new TypeError('decodeTopoJson requires a plain TopoJSON Topology object');
  }
  assertSafeObjectKeys(topology, 'topology');
  if (topology.type !== 'Topology') {
    throw new RangeError(`decodeTopoJson expected type="Topology", got "${String(topology.type)}"`);
  }
  if (!isPlainObject(topology.objects)) {
    throw new TypeError('decodeTopoJson requires a plain topology.objects map');
  }
  assertSafeObjectKeys(topology.objects, 'topology.objects');
  if (!Array.isArray(topology.arcs)) {
    throw new TypeError('decodeTopoJson requires topology.arcs to be an array');
  }

  let selectedKeys;
  if (objectName !== null && objectName !== undefined) {
    if (typeof objectName !== 'string' || !objectName.trim()) {
      throw new TypeError('decodeTopoJson objectName must be a non-empty string when provided');
    }
    if (FORBIDDEN_KEYS.has(objectName)) {
      throw new TypeError(`decodeTopoJson forbids objectName "${objectName}"`);
    }
    if (!Object.prototype.hasOwnProperty.call(topology.objects, objectName)) {
      throw new RangeError(`decodeTopoJson object "${objectName}" not found in topology.objects`);
    }
    selectedKeys = [objectName];
  } else {
    selectedKeys = Object.keys(topology.objects);
  }

  const transform = parseTransform(topology.transform);
  const decodedArcs = decodeAllArcs(topology.arcs, transform);
  const features = [];

  for (const key of selectedKeys) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new TypeError(`TopoJSON topology.objects contains forbidden key "${key}"`);
    }
    const obj = topology.objects[key];
    if (!isPlainObject(obj)) {
      throw new TypeError(`TopoJSON topology.objects["${key}"] must be a plain object`);
    }
    assertSafeObjectKeys(obj, `objects.${key}`);

    if (obj.type === 'GeometryCollection') {
      if (!Array.isArray(obj.geometries)) {
        throw new TypeError(`TopoJSON objects.${key}.geometries must be an array`);
      }
      for (let i = 0; i < obj.geometries.length; i++) {
        features.push(buildFeature(obj.geometries[i], decodedArcs, transform, `objects.${key}.geometries[${i}]`));
      }
    } else {
      features.push(buildFeature(obj, decodedArcs, transform, `objects.${key}`));
    }
  }

  const fc = {
    type: 'FeatureCollection',
    features,
  };

  // Preserve top-level metadata (e.g., license, source, attribution, name, bbox, metadata)
  for (const key of Object.keys(topology)) {
    if (TOPOLOGY_STRUCTURAL_KEYS.has(key)) continue;
    if (FORBIDDEN_KEYS.has(key)) {
      throw new TypeError(`TopoJSON topology contains forbidden key "${key}"`);
    }
    fc[key] = safeCloneValue(topology[key], `topology.${key}`);
  }

  return fc;
}
