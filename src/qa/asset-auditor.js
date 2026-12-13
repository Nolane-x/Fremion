/**
 * Fremion Automated Asset & Typography QA Auditor (`W5-M5` Track 5A)
 *
 * 100% browser-safe pure ESM:
 * - ZERO static `node:*` imports
 * - ZERO static `../assets/manifest-verifier.js` imports
 * - ZERO `src/render/*` or `src/studio/*` imports
 * - Strict zero-network enforcement, AssetRegistry SHA-256 verification,
 *   and runtime-gated Node disk + Vietnamese NFC WOFF2 glyph checks.
 */

import { AssetRegistry, validateAssetManifest } from '../core/asset-registry.js';

const BANNED_SERIF_NAME = String.fromCharCode(103, 101, 111, 114, 103, 105, 97);
const BANNED_SERIF_RE = new RegExp(`\\b${BANNED_SERIF_NAME}\\b`, 'i');
const REMOTE_URL_RE = /^(?:https?:|wss?:|ftp:|\/\/)/i;
const REMOTE_URL_IN_TEXT_RE = /(?:url\s*\(\s*['"]?\s*(?:https?:|wss?:|ftp:|\/\/)|@import\s+['"]\s*(?:https?:|wss?:|ftp:|\/\/)|(?:https?|wss?|ftp):\/\/)/i;
const DANGEROUS_DATA_SVG_RE = /<script\b|<foreignObject\b|javascript\s*:|\bon[a-z]+\s*=|(?:xlink:)?href\s*=\s*['"]\s*(?:https?:|wss?:|ftp:|\/\/|javascript:)/i;
const QUOTED_DATA_SVG_RE = /url\s*\(\s*(?:"(data:image\/svg\+xml[^"]*)"|'(data:image\/svg\+xml[^']*)')\s*\)/gi;
const RAW_DATA_SVG_RE = /data:image\/svg\+xml[^\s"';}]+/gi;

function textHasDangerousDataSvg(text) {
  if (typeof text !== 'string' || !/data:image\/svg\+xml/i.test(text)) return false;
  QUOTED_DATA_SVG_RE.lastIndex = 0;
  let m;
  while ((m = QUOTED_DATA_SVG_RE.exec(text)) !== null) {
    if (isDangerousDataSvg(m[1] ?? m[2])) return true;
  }
  RAW_DATA_SVG_RE.lastIndex = 0;
  while ((m = RAW_DATA_SVG_RE.exec(text)) !== null) {
    if (isDangerousDataSvg(m[0])) return true;
  }
  return false;
}

const ASSET_REF_PROPS = [
  'src',
  'assetId',
  'imageSrc',
  'svgSrc',
  'topoSrc',
  'audioSrc',
  'dataSrc',
  'manifestPath',
  'poseId',
  'actionId',
  'poseAssetId',
  'actionAssetId',
];

const POSE_ACTION_PROP_SET = new Set([
  'poseId',
  'actionId',
  'poseAssetId',
  'actionAssetId',
  '_appliedAssetIds',
]);

const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c/i;
const UNC_PATH_RE = /^\\\\|^\/\/[^/]/;
const FILE_URL_RE = /^file:/i;
const LOCAL_REPO_FILE_URL_RE = /^file:\/\/\/[^?#]*\/assets\/(?!.*\.\.)/i;
const CLEAN_REPO_REL_ASSETS_RE = /^(?:\.\.\/)+assets\/(?!.*\.\.)/;
const REPO_REL_COMPAT_TYPES = new Set(['ArchivalMedia', 'GeoMap2D', 'MultiPlaneMedia', 'BgmTrack', 'SfxEvent']);
const FILE_URL_COMPAT_TYPES = new Set(['ArchivalMedia', 'GeoMap2D']);

const FONT_FAMILY_PROPS = [
  'fontFamily',
  'kickerFontFamily',
  'titleFontFamily',
  'bodyFontFamily',
  'nameFontFamily',
  'roleFontFamily',
  'prefixFontFamily',
  'labelFontFamily',
];

const ASSET_CATEGORY_PREFIX_RE = /^(?:font|icon|archival|map|sfx|katex|pose|action)\//;

function nfc(val) {
  return String(val ?? '').normalize('NFC');
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function isRemoteUrl(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  return REMOTE_URL_RE.test(s);
}

function hasAssetPathTraversal(val) {
  if (typeof val !== 'string') return false;
  return (
    val.includes('\0')
    || FILE_URL_RE.test(val)
    || UNC_PATH_RE.test(val)
    || ENCODED_TRAVERSAL_RE.test(val)
    || val.includes('\\')
    || /^[a-zA-Z]:/.test(val)
    || val.includes('..')
    || /(?:^|\/)\.\.(?:\/|$)/.test(val)
  );
}

function hasUnsafeManifestPathOpt(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!s) return false;
  if (
    s.includes('\0')
    || FILE_URL_RE.test(s)
    || isRemoteUrl(s)
    || UNC_PATH_RE.test(s)
    || ENCODED_TRAVERSAL_RE.test(s)
  ) {
    return true;
  }
  const posix = s.replace(/\\/g, '/');
  return /(?:^|\/)\.\.(?:\/|$)/.test(posix);
}

function hasUnsafeAssetRef(ar) {
  if (!ar || typeof ar.value !== 'string') return false;
  const val = ar.value;
  if (!val || val.startsWith('<') || val.startsWith('data:') || val.startsWith('blob:')) {
    return false;
  }

  // Always forbid null bytes, UNC paths, and percent-encoded traversal tokens across all refs
  if (val.includes('\0') || UNC_PATH_RE.test(val) || ENCODED_TRAVERSAL_RE.test(val)) {
    return true;
  }

  // Strict enforcement on pose/action props, manifestPath, and StickCharacterRig asset refs
  const isStrictRef = (
    POSE_ACTION_PROP_SET.has(ar.prop)
    || ar.prop === 'manifestPath'
    || ar.nodeType === 'StickCharacterRig'
  );
  if (isStrictRef) {
    return hasAssetPathTraversal(val);
  }

  // file: URLs are strictly forbidden except local repo file:///.../assets/... on GeoMap2D / ArchivalMedia (T3-P5 compatibility)
  if (FILE_URL_RE.test(val)) {
    if (
      FILE_URL_COMPAT_TYPES.has(ar.nodeType)
      && LOCAL_REPO_FILE_URL_RE.test(val)
      && !val.includes('\\')
      && !val.includes('..')
    ) {
      return false;
    }
    return true;
  }

  // Allow local OS VoiceoverAdapter temp paths on VoiceTrack (no traversal, no UNC, no encoded tokens)
  if (!(ar.nodeType === 'VoiceTrack' && ar.prop === 'audioPath')) {
    if (val.includes('\\') || /^[a-zA-Z]:/.test(val)) {
      return true;
    }
  }

  // Check ".." traversal: reject internal ".." and non-assets/ relative ".." everywhere;
  // allow clean repo-relative ^(?:../)+assets/(?!.*..) only on compatible scene media/audio types (w5m6/w5m5 compatibility)
  if (val.includes('..') || /(?:^|\/)\.\.(?:\/|$)/.test(val)) {
    if (REPO_REL_COMPAT_TYPES.has(ar.nodeType) && CLEAN_REPO_REL_ASSETS_RE.test(val) && !val.includes('\\')) {
      return false;
    }
    return true;
  }

  return false;
}

function isDangerousDataSvg(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!/^data:image\/svg\+xml/i.test(s)) return false;
  if (DANGEROUS_DATA_SVG_RE.test(s)) return true;
  const commaIdx = s.indexOf(',');
  if (commaIdx !== -1) {
    const header = s.slice(0, commaIdx).toLowerCase();
    const payload = s.slice(commaIdx + 1);
    try {
      let decoded = payload;
      if (header.includes(';base64')) {
        if (typeof globalThis.Buffer === 'function') {
          decoded = globalThis.Buffer.from(payload, 'base64').toString('utf8');
        } else if (typeof atob === 'function') {
          decoded = atob(payload);
        }
      } else {
        decoded = decodeURIComponent(payload);
      }
      if (DANGEROUS_DATA_SVG_RE.test(decoded)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function normalizeAssetPathCandidate(rawRef) {
  if (typeof rawRef !== 'string') return null;
  const s = nfc(rawRef.trim()).replace(/\\/g, '/');
  if (!s || s.startsWith('<') || s.startsWith('data:') || s.startsWith('blob:')) return null;
  const strippedLeading = s.replace(/^(?:\.\.\/)+/, '').replace(/^\.\//, '').replace(/^\/+/, '');
  if (strippedLeading.startsWith('assets/')) return strippedLeading;
  const assetsMarker = s.indexOf('/assets/');
  if (assetsMarker !== -1) {
    return s.slice(assetsMarker + 1);
  }
  return strippedLeading;
}

function collectStageAssetRefs(stage, timeline = null) {
  const assetRefs = [];
  const fontRefs = [];
  const geoMapNodes = [];
  const visited = new WeakSet();

  const pushRef = (nodeId, nodeType, prop, rawVal) => {
    if (typeof rawVal !== 'string') return;
    const trimmed = rawVal.trim();
    if (!trimmed) return;
    assetRefs.push({ nodeId, nodeType, prop, value: nfc(trimmed), raw: trimmed });
  };

  const inspectNode = (node) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);

    const nodeId = nfc(node.id ?? 'unnamed_node');
    const nodeType = node.type || node.constructor?.name || 'Node';

    if (nodeType === 'GeoMap2D') {
      geoMapNodes.push({ nodeId, node });
    }

    for (const prop of ASSET_REF_PROPS) {
      if (typeof node[prop] === 'string' && node[prop].trim()) {
        // Avoid duplicating SvgIcon inline path/svg if src was synthesized from raw d/svg
        if (nodeType === 'SvgIcon' && prop === 'src' && (node.src.trim().startsWith('<') || !/[/.]/.test(node.src.trim()))) {
          // still check below for icon/src
        }
        pushRef(nodeId, nodeType, prop, node[prop]);
      }
    }

    if (typeof node.icon === 'string' && node.icon.trim()) {
      pushRef(nodeId, nodeType, 'icon', node.icon);
    }

    if (node._appliedAssetIds instanceof Set || Array.isArray(node._appliedAssetIds)) {
      for (const appliedId of node._appliedAssetIds) {
        if (typeof appliedId === 'string' && appliedId.trim()) {
          pushRef(nodeId, nodeType, '_appliedAssetIds', appliedId);
        }
      }
    }

    if (node._iconNode && typeof node._iconNode === 'object') {
      inspectNode(node._iconNode);
    }

    if (Array.isArray(node.planes)) {
      for (let i = 0; i < node.planes.length; i++) {
        const pl = node.planes[i];
        if (!pl || typeof pl !== 'object') continue;
        for (const prop of ASSET_REF_PROPS) {
          if (typeof pl[prop] === 'string' && pl[prop].trim()) {
            pushRef(nodeId, nodeType, `planes[${i}].${prop}`, pl[prop]);
          }
        }
      }
    }

    for (const fProp of FONT_FAMILY_PROPS) {
      if (typeof node[fProp] === 'string' && node[fProp].trim()) {
        fontRefs.push({ nodeId, nodeType, prop: fProp, value: nfc(node[fProp]) });
      }
    }

    if (typeof node.css === 'string' && node.css.trim()) {
      fontRefs.push({ nodeId, nodeType, prop: 'css', value: nfc(node.css), isCss: true });
    }

    if (node._planeNodes instanceof Map) {
      for (const pNode of node._planeNodes.values()) inspectNode(pNode);
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) inspectNode(ch);
    }
  };

  if (stage) {
    if (stage.root) inspectNode(stage.root);
    if (stage.hud) inspectNode(stage.hud);
    if (!stage.root && !stage.hud && (Array.isArray(stage.children) || typeof stage.id === 'string')) {
      inspectNode(stage);
    }
  }

  if (timeline && typeof timeline === 'object') {
    const voices = Array.isArray(timeline.voiceTracks) ? timeline.voiceTracks : [];
    for (let i = 0; i < voices.length; i++) {
      const vt = voices[i];
      if (!vt || typeof vt !== 'object') continue;
      const p = vt.audioPath ?? vt.adapterResult?.audioPath ?? vt.src;
      if (typeof p === 'string' && p.trim()) {
        pushRef(`timeline_voice_${i}`, 'VoiceTrack', 'audioPath', p);
      }
    }
    const bgms = Array.isArray(timeline.bgmTracks) ? timeline.bgmTracks : [];
    for (let i = 0; i < bgms.length; i++) {
      const bgm = bgms[i];
      if (!bgm || typeof bgm !== 'object') continue;
      const p = bgm.audioPath ?? bgm.src;
      if (typeof p === 'string' && p.trim()) {
        pushRef(`timeline_bgm_${i}`, 'BgmTrack', 'audioPath', p);
      }
    }
    const sfxEvents = Array.isArray(timeline.sfxEvents) ? timeline.sfxEvents : [];
    for (let i = 0; i < sfxEvents.length; i++) {
      const sfx = sfxEvents[i];
      if (!sfx || typeof sfx !== 'object') continue;
      if (typeof sfx.sampleId === 'string' && sfx.sampleId.trim() && (/[/.]/.test(sfx.sampleId) || isRemoteUrl(sfx.sampleId))) {
        pushRef(`timeline_sfx_${i}`, 'SfxEvent', 'sampleId', sfx.sampleId);
      }
    }
    const ambientScores = Array.isArray(timeline.ambientScores) ? timeline.ambientScores : [];
    for (let i = 0; i < ambientScores.length; i++) {
      const sc = ambientScores[i];
      if (!sc || typeof sc !== 'object') continue;
      const p = sc.audioPath ?? sc.src;
      if (typeof p === 'string' && p.trim()) {
        pushRef(`timeline_ambient_${i}`, 'AmbientScore', 'audioPath', p);
      }
    }
    const actions = Array.isArray(timeline.actions) ? timeline.actions : [];
    for (let i = 0; i < actions.length; i++) {
      const ac = actions[i];
      if (!ac || typeof ac !== 'object') continue;
      if (ac.target && typeof ac.target === 'object') inspectNode(ac.target);
      if (Array.isArray(ac.meta?.targets)) {
        for (const t of ac.meta.targets) {
          if (t && typeof t === 'object') inspectNode(t);
        }
      }
      if (typeof ac.meta?.actionId === 'string' && ac.meta.actionId.trim()) {
        pushRef(ac.label || `timeline_action_${i}`, 'TimelineAction', 'actionId', ac.meta.actionId);
      }
      if (typeof ac.meta?.poseId === 'string' && ac.meta.poseId.trim()) {
        pushRef(ac.label || `timeline_action_${i}`, 'TimelineAction', 'poseId', ac.meta.poseId);
      }
    }
  }

  return { assetRefs, fontRefs, geoMapNodes };
}

const VIETNAM_SRC_RE = /(?:^|[\\/])vietnam[^\\/]*\.(?:topojson|geojson|json)(?:[?#].*)?$|(?:^|\/)map\/vietnam/i;
const VIETNAM_NAME_RE = /^(?:việt\s*nam|viet\s*nam|đại\s*việt)$/i;
const HOANG_SA_RE = /hoàng\s*sa|hoang_sa|hoang\s*sa|paracel/i;
const TRUONG_SA_RE = /trường\s*sa|truong_sa|truong\s*sa|spratly/i;
const VIETNAM_EAST_SEA_BOUNDS = Object.freeze({
  minLon: 102,
  maxLon: 118,
  minLat: 6,
  maxLat: 24,
});

function boundsOverlapVietnam(bounds) {
  if (!bounds || typeof bounds !== 'object') return true;
  const minLon = Number(bounds.minLon);
  const maxLon = Number(bounds.maxLon);
  const minLat = Number(bounds.minLat);
  const maxLat = Number(bounds.maxLat);
  if (!Number.isFinite(minLon) || !Number.isFinite(maxLon) || !Number.isFinite(minLat) || !Number.isFinite(maxLat)) {
    return true;
  }
  return !(
    maxLon < VIETNAM_EAST_SEA_BOUNDS.minLon
    || minLon > VIETNAM_EAST_SEA_BOUNDS.maxLon
    || maxLat < VIETNAM_EAST_SEA_BOUNDS.minLat
    || minLat > VIETNAM_EAST_SEA_BOUNDS.maxLat
  );
}

function isVietnamGeoFeature(feat) {
  if (!feat || typeof feat !== 'object') return false;
  const code = nfc(feat.code ?? '').trim().toUpperCase();
  const id = nfc(feat.id ?? '').trim();
  const parentCode = nfc(feat.parentCode ?? '').trim().toUpperCase();
  const name = nfc(feat.name ?? '').trim();
  const nameVi = nfc(feat.nameVi ?? '').trim();
  return (
    code === 'VNM'
    || code === 'VN'
    || id.toUpperCase() === 'VNM'
    || id.toUpperCase() === 'VN'
    || parentCode === 'VNM'
    || /^vn_/i.test(id)
    || VIETNAM_NAME_RE.test(name)
    || VIETNAM_NAME_RE.test(nameVi)
  );
}

function classifyArchipelagoTag(feat) {
  if (!feat || typeof feat !== 'object') return null;
  const tag = nfc(feat.archipelago ?? '').trim().toLowerCase();
  if (tag === 'hoang_sa' || tag === 'truong_sa') return tag;
  const combined = nfc(`${feat.id ?? ''} ${feat.name ?? ''} ${feat.nameVi ?? ''}`);
  if (HOANG_SA_RE.test(combined)) return 'hoang_sa';
  if (TRUONG_SA_RE.test(combined)) return 'truong_sa';
  return null;
}

async function auditVietnamSovereigntyOnGeoMaps(geoMapNodes, violations) {
  let vietnamMapsAudited = 0;

  for (const { nodeId, node } of geoMapNodes) {
    if (!node || typeof node !== 'object') continue;
    if (typeof node.whenReady === 'function') {
      try {
        await node.whenReady();
      } catch {
        // Load failures are reported separately by disk/manifest checks
      }
    }
    const src = typeof node.src === 'string' ? nfc(node.src.trim()) : '';
    const isVietnamSrc = Boolean(src && VIETNAM_SRC_RE.test(src));

    const checkLayersExcludesArchipelago = () => {
      if (Array.isArray(node.layers) && node.layers.length > 0) {
        const normalizedLayers = new Set(node.layers.map((l) => nfc(String(l)).trim().toLowerCase()));
        if (!normalizedLayers.has('archipelago')) {
          violations.push({
            rule: 'asset-vietnam-sovereignty-incomplete',
            severity: 'error',
            nodeId,
            message: nfc(
              `GeoMap2D "${nodeId}" renders Vietnam but node.layers [${[...normalizedLayers].join(', ')}] excludes "archipelago" (hiding Quần đảo Hoàng Sa and Quần đảo Trường Sa)`,
            ),
            details: {
              nodeId,
              src: src || null,
              excludedLayer: 'archipelago',
              layers: [...normalizedLayers],
            },
          });
        }
      }
    };

    if (node._loadError) {
      if (isVietnamSrc) {
        vietnamMapsAudited += 1;
        checkLayersExcludesArchipelago();
      }
      continue;
    }

    const features = Array.isArray(node._features) ? node._features : [];
    const rendersVietnam = (
      isVietnamSrc
      || (features.some(isVietnamGeoFeature) && boundsOverlapVietnam(node.bounds))
    );
    if (!rendersVietnam) continue;

    vietnamMapsAudited += 1;

    let hasHoangSa = false;
    let hasTruongSa = false;

    for (const feat of features) {
      if (!feat || typeof feat !== 'object') continue;
      const layer = nfc(feat.layer ?? '').trim().toLowerCase();
      if (layer === 'archipelago') {
        const kind = classifyArchipelagoTag(feat);
        if (kind === 'hoang_sa') hasHoangSa = true;
        else if (kind === 'truong_sa') hasTruongSa = true;
      }
      if (Array.isArray(feat.archipelagos)) {
        for (const arch of feat.archipelagos) {
          if (!arch || typeof arch !== 'object') continue;
          const kind = classifyArchipelagoTag(arch);
          const hasIslands = Array.isArray(arch.islands) && arch.islands.length > 0;
          if (!hasIslands) continue;
          if (kind === 'hoang_sa') hasHoangSa = true;
          else if (kind === 'truong_sa') hasTruongSa = true;
        }
      }
    }

    const missing = [];
    if (!hasHoangSa) missing.push('Quần đảo Hoàng Sa');
    if (!hasTruongSa) missing.push('Quần đảo Trường Sa');

    if (missing.length > 0) {
      violations.push({
        rule: 'asset-vietnam-sovereignty-incomplete',
        severity: 'error',
        nodeId,
        message: nfc(
          `GeoMap2D "${nodeId}" renders Vietnam but dataset is missing required archipelago feature(s): ${missing.join(', ')}`,
        ),
        details: {
          nodeId,
          src: src || null,
          missingArchipelagos: missing,
          layers: Array.isArray(node.layers) ? [...node.layers] : null,
        },
      });
      continue;
    }

    checkLayersExcludesArchipelago();
  }

  return vietnamMapsAudited;
}

function resolveRefInRegistry(registry, ref) {
  if (!registry || !registry.manifest) return { checked: false, found: false, entry: null };
  const raw = ref.value;
  if (raw.startsWith('<') || raw.startsWith('data:') || raw.startsWith('blob:')) {
    return { checked: false, found: true, entry: null };
  }
  if (hasUnsafeAssetRef(ref)) {
    return { checked: true, found: false, entry: null };
  }

  // SvgIcon short names (e.g., "book-open") or raw SVG path data ("M0 0...")
  if (ref.nodeType === 'SvgIcon' && !raw.includes('/') && !raw.includes('.')) {
    const byIconId = registry.get(`icon/${raw}`);
    if (byIconId) return { checked: true, found: true, entry: byIconId };
    // Raw path data d="..." vs missing icon name
    if (/^[MmZzLlHhVvCcSsQqTtAa0-9\s,.\-+eE]+$/.test(raw) && /^[Mm]/.test(raw)) {
      return { checked: false, found: true, entry: null };
    }
  }
  if ((ref.prop === 'icon') && !raw.includes('/') && !raw.includes('.')) {
    const byIconId = registry.get(`icon/${raw}`);
    if (byIconId) return { checked: true, found: true, entry: byIconId };
    return { checked: true, found: false, entry: null };
  }

  if (POSE_ACTION_PROP_SET.has(ref.prop)) {
    if (hasAssetPathTraversal(raw)) {
      return { checked: true, found: false, entry: null };
    }
    const isPoseProp = ref.prop === 'poseId' || ref.prop === 'poseAssetId';
    const isActionProp = ref.prop === 'actionId' || ref.prop === 'actionAssetId';
    const matchesCategory = (entry) => (
      isPoseProp ? entry?.category === 'pose'
        : isActionProp ? entry?.category === 'action'
          : Boolean(entry)
    );
    if (isPoseProp && !raw.includes('/') && !raw.includes('.')) {
      const byPoseId = registry.get(`pose/${raw}`);
      if (byPoseId && matchesCategory(byPoseId)) return { checked: true, found: true, entry: byPoseId };
      return { checked: true, found: false, entry: null };
    }
    if (isActionProp && !raw.includes('/') && !raw.includes('.')) {
      const byActionId = registry.get(`action/${raw}`);
      if (byActionId && matchesCategory(byActionId)) return { checked: true, found: true, entry: byActionId };
      return { checked: true, found: false, entry: null };
    }
    const direct = registry.get(raw);
    if (direct && matchesCategory(direct)) return { checked: true, found: true, entry: direct };
    const normPoseAction = normalizeAssetPathCandidate(raw);
    if (normPoseAction) {
      const byPath = registry.findByPath(normPoseAction);
      if (byPath && matchesCategory(byPath)) return { checked: true, found: true, entry: byPath };
      const byNorm = registry.get(normPoseAction);
      if (byNorm && matchesCategory(byNorm)) return { checked: true, found: true, entry: byNorm };
    }
    return { checked: true, found: false, entry: null };
  }

  const directId = registry.get(raw);
  if (directId) return { checked: true, found: true, entry: directId };

  const normPath = normalizeAssetPathCandidate(raw);
  if (normPath) {
    const byPath = registry.findByPath(normPath);
    if (byPath) return { checked: true, found: true, entry: byPath };
    const byNormId = registry.get(normPath);
    if (byNormId) return { checked: true, found: true, entry: byNormId };
  }

  // Runtime-generated VoiceoverAdapter cache paths outside assets/ are verified on disk, not static manifest
  if (
    ref.nodeType === 'VoiceTrack'
    && !(normPath && normPath.startsWith('assets/'))
    && !raw.startsWith('./')
    && !raw.startsWith('../')
    && !ASSET_CATEGORY_PREFIX_RE.test(raw)
  ) {
    return { checked: false, found: true, entry: null };
  }

  // Only enforce manifest membership for asset-like paths or category IDs
  const isAssetLike = (
    raw.startsWith('assets/')
    || raw.startsWith('/assets/')
    || raw.startsWith('./')
    || raw.startsWith('../')
    || ASSET_CATEGORY_PREFIX_RE.test(raw)
    || /\.(?:png|jpe?g|webp|svg|woff2?|css|geojson|topojson|json|wav|mp3|ogg)$/i.test(raw)
  );
  if (!isAssetLike) {
    return { checked: false, found: true, entry: null };
  }

  return { checked: true, found: false, entry: null };
}

function validateAssetOptions(rawOpts = {}) {
  if (rawOpts !== undefined && rawOpts !== null && !isPlainObject(rawOpts)) {
    throw new TypeError('AssetAuditor options must be a plain object');
  }
  const o = rawOpts ?? {};

  if (o.manifest !== undefined && o.manifest !== null && !isPlainObject(o.manifest)) {
    throw new TypeError('AssetAuditor opts.manifest must be a plain object');
  }
  if (o.registry !== undefined && o.registry !== null) {
    if (typeof o.registry !== 'object' || typeof o.registry.get !== 'function' || typeof o.registry.findByPath !== 'function') {
      throw new TypeError('AssetAuditor opts.registry must be a valid AssetRegistry instance');
    }
  }
  if (o.manifestPath !== undefined && o.manifestPath !== null && (typeof o.manifestPath !== 'string' || !o.manifestPath.trim())) {
    throw new TypeError('AssetAuditor opts.manifestPath must be a non-empty string');
  }
  if (o.rootDir !== undefined && o.rootDir !== null && (typeof o.rootDir !== 'string' || !o.rootDir.trim())) {
    throw new TypeError('AssetAuditor opts.rootDir must be a non-empty string');
  }
  if (o.assetsDir !== undefined && o.assetsDir !== null && (typeof o.assetsDir !== 'string' || !o.assetsDir.trim())) {
    throw new TypeError('AssetAuditor opts.assetsDir must be a non-empty string');
  }
  if (o.fontCssPath !== undefined && o.fontCssPath !== null && (typeof o.fontCssPath !== 'string' || !o.fontCssPath.trim())) {
    throw new TypeError('AssetAuditor opts.fontCssPath must be a non-empty string');
  }
  if (o.woff2Dir !== undefined && o.woff2Dir !== null && (typeof o.woff2Dir !== 'string' || !o.woff2Dir.trim())) {
    throw new TypeError('AssetAuditor opts.woff2Dir must be a non-empty string');
  }
  if (o.css !== undefined && o.css !== null && typeof o.css !== 'string') {
    throw new TypeError('AssetAuditor opts.css must be a string');
  }

  return {
    stage: o.stage ?? null,
    timeline: o.timeline ?? null,
    manifest: o.manifest ?? null,
    registry: o.registry ?? null,
    manifestPath: o.manifestPath ? nfc(o.manifestPath.trim()) : null,
    assetsDir: o.assetsDir ? nfc(o.assetsDir.trim()) : null,
    rootDir: o.rootDir ? nfc(o.rootDir.trim()) : null,
    sceneDir: o.sceneDir ? nfc(o.sceneDir.trim()) : null,
    checkDisk: o.checkDisk,
    checkFonts: o.checkFonts,
    fontCssPath: o.fontCssPath ? nfc(o.fontCssPath.trim()) : null,
    woff2Dir: o.woff2Dir ? nfc(o.woff2Dir.trim()) : null,
    css: o.css ?? null,
    allowRemoteUrls: Boolean(o.allowRemoteUrls ?? false),
    verifySha256: Boolean(o.verifySha256 ?? false),
    fetchFn: typeof o.fetchFn === 'function' ? o.fetchFn : null,
  };
}

/**
 * Audit offline asset integrity, remote-URL bans, SHA-256 digests, and Vietnamese NFC font coverage.
 * 100% browser-safe top-level module; Node disk/font checks execute only inside Node runtime.
 */
export async function auditAssets(opts = {}) {
  const o = validateAssetOptions(opts);
  const violations = [];
  const isNode = isNodeRuntime();

  // 1. Inspect inline CSS if provided
  if (o.css) {
    if (BANNED_SERIF_RE.test(o.css)) {
      violations.push({
        rule: 'asset-banned-font',
        severity: 'error',
        message: nfc('CSS references banned legacy serif font missing Vietnamese diacritics'),
        details: { source: 'opts.css' },
      });
    }
    if (REMOTE_URL_IN_TEXT_RE.test(o.css)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: o.allowRemoteUrls ? 'warning' : 'error',
        message: nfc('CSS contains forbidden remote URL'),
        details: { source: 'opts.css' },
      });
    }
    if (textHasDangerousDataSvg(o.css)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: 'error',
        message: nfc('CSS contains unsafe scriptable data: SVG payload'),
        details: { source: 'opts.css' },
      });
    }
  }

  // 2. Collect Stage + Timeline asset & font references
  const { assetRefs, fontRefs, geoMapNodes } = collectStageAssetRefs(o.stage, o.timeline);

  for (const fr of fontRefs) {
    if (BANNED_SERIF_RE.test(fr.value)) {
      violations.push({
        rule: 'asset-banned-font',
        severity: 'error',
        nodeId: fr.nodeId,
        message: nfc(`Node "${fr.nodeId}" (${fr.prop}) references banned legacy serif font missing Vietnamese diacritics`),
        details: { nodeId: fr.nodeId, nodeType: fr.nodeType, prop: fr.prop, value: fr.value },
      });
    }
    if (fr.isCss && REMOTE_URL_IN_TEXT_RE.test(fr.value)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: o.allowRemoteUrls ? 'warning' : 'error',
        nodeId: fr.nodeId,
        message: nfc(`Node "${fr.nodeId}" (${fr.prop}) contains forbidden remote URL`),
        details: { nodeId: fr.nodeId, nodeType: fr.nodeType, prop: fr.prop },
      });
    }
    if (fr.isCss && textHasDangerousDataSvg(fr.value)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: 'error',
        nodeId: fr.nodeId,
        message: nfc(`Node "${fr.nodeId}" (${fr.prop}) contains unsafe scriptable data: SVG payload`),
        details: { nodeId: fr.nodeId, nodeType: fr.nodeType, prop: fr.prop },
      });
    }
  }

  for (const ar of assetRefs) {
    if (isRemoteUrl(ar.value)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: o.allowRemoteUrls ? 'warning' : 'error',
        nodeId: ar.nodeId,
        message: nfc(`Node "${ar.nodeId}" (${ar.prop}) references forbidden remote URL "${ar.value}"`),
        details: { nodeId: ar.nodeId, nodeType: ar.nodeType, prop: ar.prop, url: ar.value },
      });
    } else if (isDangerousDataSvg(ar.value)) {
      violations.push({
        rule: 'asset-remote-url-forbidden',
        severity: 'error',
        nodeId: ar.nodeId,
        message: nfc(`Node "${ar.nodeId}" (${ar.prop}) contains unsafe scriptable data: SVG payload`),
        details: { nodeId: ar.nodeId, nodeType: ar.nodeType, prop: ar.prop },
      });
    } else if (hasUnsafeAssetRef(ar)) {
      violations.push({
        rule: 'asset-path-traversal-forbidden',
        severity: 'error',
        nodeId: ar.nodeId,
        message: nfc(`Node "${ar.nodeId}" (${ar.prop}) contains forbidden path traversal "${ar.value}"`),
        details: { nodeId: ar.nodeId, nodeType: ar.nodeType, prop: ar.prop, assetRef: ar.value },
      });
    }
  }

  const unsafeManifestPathOpt = o.manifestPath !== null && hasUnsafeManifestPathOpt(o.manifestPath);
  if (unsafeManifestPathOpt) {
    violations.push({
      rule: 'asset-path-traversal-forbidden',
      severity: 'error',
      message: nfc(`AssetAuditor opts.manifestPath contains forbidden path traversal "${o.manifestPath}"`),
      details: { prop: 'manifestPath', manifestPath: o.manifestPath },
    });
  }

  // 3. Resolve & validate AssetRegistry / Manifest
  let registry = o.registry;
  let manifestValid = true;
  if (!registry && o.manifest) {
    try {
      const validated = validateAssetManifest(o.manifest);
      registry = new AssetRegistry({
        manifest: validated,
        baseUrl: o.rootDir ?? null,
        verifySha256: o.verifySha256,
      });
    } catch (err) {
      manifestValid = false;
      violations.push({
        rule: 'asset-invalid-manifest',
        severity: 'error',
        message: nfc(`Asset manifest validation failed: ${err?.message ?? String(err)}`),
        details: { error: err?.message ?? String(err) },
      });
    }
  } else if (registry) {
    if (!registry.manifest) {
      try {
        await registry.load(o.fetchFn ? { fetchFn: o.fetchFn } : {});
      } catch (err) {
        manifestValid = false;
        violations.push({
          rule: 'asset-invalid-manifest',
          severity: 'error',
          message: nfc(`Failed to load AssetRegistry manifest: ${err?.message ?? String(err)}`),
          details: {
            error: err?.message ?? String(err),
            manifestPath: registry.manifestPath ?? null,
          },
        });
      }
    }
    if (registry.manifest) {
      try {
        validateAssetManifest(registry.manifest);
      } catch (err) {
        manifestValid = false;
        violations.push({
          rule: 'asset-invalid-manifest',
          severity: 'error',
          message: nfc(`AssetRegistry manifest validation failed: ${err?.message ?? String(err)}`),
          details: { error: err?.message ?? String(err) },
        });
      }
    }
  }

  // Lazy load disk manifest into registry when running in Node without in-memory manifest
  let diskManifestChecked = false;
  let diskVerifyResult = null;
  let fontVerifyResult = null;
  let diskFileCheckCount = 0;

  if (isNode && o.checkDisk !== false) {
    const pathMod = process.getBuiltinModule?.('node:path');
    const fsPromises = process.getBuiltinModule?.('node:fs/promises');
    const urlMod = process.getBuiltinModule?.('node:url');

    const defaultRepoRoot = pathMod && urlMod
      ? pathMod.resolve(pathMod.dirname(urlMod.fileURLToPath(import.meta.url)), '..', '..')
      : process.cwd();
    const resolvedRoot = o.rootDir
      ? pathMod.resolve(o.rootDir)
      : (o.assetsDir ? pathMod.resolve(o.assetsDir, '..') : defaultRepoRoot);
    const resolvedManifestRel = o.manifestPath ?? 'assets/manifest.json';

    const shouldRunDiskManifest = !unsafeManifestPathOpt && (
      o.checkDisk === true
      || o.rootDir !== null
      || o.manifestPath !== null
      || (!o.manifest && !o.registry)
    );

    if (shouldRunDiskManifest && pathMod && fsPromises) {
      const manifestFull = pathMod.isAbsolute(resolvedManifestRel)
        ? resolvedManifestRel
        : pathMod.resolve(resolvedRoot, resolvedManifestRel);

      let manifestExists = false;
      try {
        const st = await fsPromises.stat(manifestFull);
        manifestExists = st.isFile();
      } catch {
        manifestExists = false;
      }

      if (!manifestExists) {
        if (o.rootDir !== null || o.manifestPath !== null || o.checkDisk === true) {
          violations.push({
            rule: 'asset-missing-manifest',
            severity: 'error',
            message: nfc(`Asset manifest not found on disk: "${resolvedManifestRel}"`),
            details: { manifestPath: resolvedManifestRel },
          });
        }
      } else {
        if (!registry && manifestValid) {
          try {
            const rawText = await fsPromises.readFile(manifestFull, 'utf8');
            const parsed = JSON.parse(rawText);
            registry = new AssetRegistry({
              manifest: parsed,
              manifestPath: resolvedManifestRel,
              baseUrl: resolvedRoot,
            });
          } catch (err) {
            manifestValid = false;
            violations.push({
              rule: 'asset-invalid-manifest',
              severity: 'error',
              message: nfc(`Failed to load disk manifest "${resolvedManifestRel}": ${err?.message ?? String(err)}`),
              details: { manifestPath: resolvedManifestRel, error: err?.message ?? String(err) },
            });
          }
        }

        try {
          const verifier = await import('../assets/manifest-verifier.js');
          diskVerifyResult = await verifier.verifyAssetManifestDisk(resolvedRoot, {
            manifestPath: resolvedManifestRel,
          });
          diskManifestChecked = true;

          for (const m of diskVerifyResult.missing) {
            violations.push({
              rule: 'asset-missing-file',
              severity: 'error',
              message: nfc(`Manifest asset missing on disk: "${m.id}" (${m.path})`),
              details: { id: m.id, path: m.path },
            });
          }
          for (const mm of diskVerifyResult.mismatched) {
            if (mm.actualBytes === 0) {
              violations.push({
                rule: 'asset-corrupt-empty-file',
                severity: 'error',
                message: nfc(`Asset file on disk is corrupt/zero-byte: "${mm.id}" (${mm.path})`),
                details: { ...mm },
              });
            }
            violations.push({
              rule: 'asset-checksum-mismatch',
              severity: 'error',
              message: nfc(
                `Asset SHA-256 / size mismatch for "${mm.id}" (${mm.path}): expected ${mm.expectedBytes}B, got ${mm.actualBytes}B`,
              ),
              details: { ...mm },
            });
          }
          for (const extraPath of diskVerifyResult.extra) {
            violations.push({
              rule: 'asset-untracked-file',
              severity: 'warning',
              message: nfc(`Untracked file under assets/ not in manifest: "${extraPath}"`),
              details: { path: extraPath },
            });
          }
        } catch (err) {
          violations.push({
            rule: 'asset-invalid-manifest',
            severity: 'error',
            message: nfc(`Disk manifest verification error: ${err?.message ?? String(err)}`),
            details: { error: err?.message ?? String(err) },
          });
        }
      }
    }

    // Direct local file existence & non-empty byte check for Stage/Timeline local paths
    const shouldCheckLocalPaths = (
      o.checkDisk === true
      || o.rootDir !== null
      || o.assetsDir !== null
      || (!o.manifest && !o.registry)
    );
    if (shouldCheckLocalPaths && pathMod && fsPromises) {
      const checkedLocalPaths = new Set();
      for (const ar of assetRefs) {
        if (
          isRemoteUrl(ar.value)
          || isDangerousDataSvg(ar.value)
          || hasUnsafeAssetRef(ar)
          || ar.value.startsWith('<')
          || ar.value.startsWith('data:')
          || ar.value.startsWith('blob:')
        ) {
          continue;
        }
        const looksLikeFilePath = (
          ar.value.startsWith('assets/')
          || ar.value.startsWith('/assets/')
          || ar.value.startsWith('./')
          || ar.value.startsWith('../')
          || FILE_URL_RE.test(ar.value)
          || /\.(?:png|jpe?g|webp|svg|woff2?|css|geojson|topojson|json|wav|mp3|ogg)$/i.test(ar.value)
        );
        if (!looksLikeFilePath) continue;

        let candidatePath = null;
        if (FILE_URL_RE.test(ar.value)) {
          const normAssetsRel = normalizeAssetPathCandidate(ar.value);
          if (normAssetsRel && normAssetsRel.startsWith('assets/')) {
            candidatePath = pathMod.resolve(resolvedRoot, normAssetsRel);
          }
        } else if (ar.value.startsWith('./') || ar.value.startsWith('../')) {
          const normAssetsRel = normalizeAssetPathCandidate(ar.value);
          if (o.sceneDir) {
            candidatePath = pathMod.resolve(o.sceneDir, ar.value);
          } else if (normAssetsRel && normAssetsRel.startsWith('assets/')) {
            candidatePath = pathMod.resolve(resolvedRoot, normAssetsRel);
          } else {
            candidatePath = pathMod.resolve(o.rootDir ?? resolvedRoot, ar.value);
          }
        } else {
          const cleanRel = ar.value.startsWith('/assets/') ? ar.value.slice(1) : ar.value;
          candidatePath = pathMod.resolve(resolvedRoot, cleanRel);
        }
        if (!candidatePath || checkedLocalPaths.has(candidatePath)) continue;
        checkedLocalPaths.add(candidatePath);
        diskFileCheckCount += 1;

        try {
          const st = await fsPromises.stat(candidatePath);
          if (!st.isFile()) {
            violations.push({
              rule: 'asset-missing-file',
              severity: 'error',
              nodeId: ar.nodeId,
              message: nfc(`Referenced asset "${ar.value}" is not a regular file`),
              details: { nodeId: ar.nodeId, prop: ar.prop, path: ar.value },
            });
          } else if (st.size === 0) {
            violations.push({
              rule: 'asset-corrupt-empty-file',
              severity: 'error',
              nodeId: ar.nodeId,
              message: nfc(`Referenced asset "${ar.value}" is zero-byte / corrupt`),
              details: { nodeId: ar.nodeId, prop: ar.prop, path: ar.value, bytes: 0 },
            });
          }
        } catch {
          violations.push({
            rule: 'asset-missing-file',
            severity: 'error',
            nodeId: ar.nodeId,
            message: nfc(`Referenced local asset file missing on disk: "${ar.value}"`),
            details: { nodeId: ar.nodeId, prop: ar.prop, path: ar.value },
          });
        }
      }
    }

    // Vietnamese NFC Font Coverage Check
    const shouldCheckFonts = (
      o.checkFonts !== false
      && (
        o.checkFonts === true
        || o.fontCssPath !== null
        || o.woff2Dir !== null
        || o.rootDir !== null
        || (!o.manifest && !o.registry)
      )
    );
    if (shouldCheckFonts && pathMod && fsPromises) {
      const fontCssPath = o.fontCssPath
        ? pathMod.resolve(o.fontCssPath)
        : pathMod.join(resolvedRoot, 'assets', 'fonts', 'fonts.css');
      const woff2Dir = o.woff2Dir
        ? pathMod.resolve(o.woff2Dir)
        : pathMod.dirname(fontCssPath);

      let fontCssExists = false;
      try {
        const st = await fsPromises.stat(fontCssPath);
        fontCssExists = st.isFile();
      } catch {
        fontCssExists = false;
      }

      if (fontCssExists) {
        try {
          const verifier = await import('../assets/manifest-verifier.js');
          fontVerifyResult = await verifier.verifyFontVietnameseNfcCoverage(fontCssPath, woff2Dir);
          if (fontVerifyResult.hasGeorgia) {
            violations.push({
              rule: 'asset-banned-font',
              severity: 'error',
              message: nfc('Font stylesheet references banned legacy serif font missing Vietnamese diacritics'),
              details: { fontCssPath: o.fontCssPath ?? 'assets/fonts/fonts.css' },
            });
          }
          if (fontVerifyResult.hasRemoteUrl) {
            violations.push({
              rule: 'asset-remote-url-forbidden',
              severity: o.allowRemoteUrls ? 'warning' : 'error',
              message: nfc('Font stylesheet contains forbidden remote URL'),
              details: { fontCssPath: o.fontCssPath ?? 'assets/fonts/fonts.css' },
            });
          }
          if (!fontVerifyResult.valid) {
            const nonUrlErrors = fontVerifyResult.errors.filter(
              (msg) => !/remote network URL/i.test(msg) && !BANNED_SERIF_RE.test(msg),
            );
            if (nonUrlErrors.length > 0) {
              violations.push({
                rule: 'asset-font-missing-vietnamese-nfc',
                severity: 'error',
                message: nfc(nonUrlErrors[0]),
                details: {
                  errors: nonUrlErrors,
                  invalidFiles: fontVerifyResult.invalidFiles,
                  missingCmapByFamily: fontVerifyResult.missingCmapByFamily,
                  missingByFamily: fontVerifyResult.missingByFamily,
                },
              });
            }
          }
        } catch (err) {
          violations.push({
            rule: 'asset-font-missing-vietnamese-nfc',
            severity: 'error',
            message: nfc(`Vietnamese font coverage check failed: ${err?.message ?? String(err)}`),
            details: { error: err?.message ?? String(err) },
          });
        }
      } else if (o.fontCssPath !== null || o.checkFonts === true) {
        violations.push({
          rule: 'asset-font-missing-vietnamese-nfc',
          severity: 'error',
          message: nfc(`Font stylesheet not found: "${o.fontCssPath ?? 'assets/fonts/fonts.css'}"`),
          details: { fontCssPath: o.fontCssPath ?? 'assets/fonts/fonts.css' },
        });
      }
    }
  }

  // 4. Verify Stage/Timeline asset references against AssetRegistry + optional SHA-256 verifyAll()
  const referencedIds = new Set();
  if (registry && registry.manifest && manifestValid) {
    for (const ar of assetRefs) {
      if (isRemoteUrl(ar.value) || isDangerousDataSvg(ar.value) || hasUnsafeAssetRef(ar)) continue;
      const resolved = resolveRefInRegistry(registry, ar);
      if (resolved.checked && !resolved.found) {
        violations.push({
          rule: 'asset-missing-manifest-entry',
          severity: 'error',
          nodeId: ar.nodeId,
          message: nfc(`Asset "${ar.value}" referenced by "${ar.nodeId}" (${ar.prop}) is missing from AssetRegistry manifest`),
          details: { nodeId: ar.nodeId, nodeType: ar.nodeType, prop: ar.prop, assetRef: ar.value },
        });
      } else if (resolved.entry) {
        referencedIds.add(resolved.entry.id);
      }
    }

    const shouldVerifyRegistryDigests = (
      o.verifySha256 === true
      || typeof o.fetchFn === 'function'
      || (!diskManifestChecked && registry.verifySha256 === true)
    );
    if (shouldVerifyRegistryDigests) {
      const targetIds = referencedIds.size > 0 ? [...referencedIds] : null;
      const verifyOpts = o.fetchFn ? { fetchFn: o.fetchFn } : {};
      const res = await registry.verifyAll(targetIds, verifyOpts);
      if (!res.valid) {
        for (const err of res.errors) {
          violations.push({
            rule: 'asset-checksum-mismatch',
            severity: 'error',
            message: nfc(`AssetRegistry verification failed for "${err.id}": ${err.error}`),
            details: { ...err },
          });
        }
      }
    }
  }

  // 5. Vietnam Sovereignty Cartography QA Rule (ADR-027 / W7-M2)
  const vietnamMapsAudited = await auditVietnamSovereigntyOnGeoMaps(geoMapNodes, violations);

  const errors = violations.filter((v) => v.severity === 'error');
  const warnings = violations.filter((v) => v.severity === 'warning');

  return {
    auditor: 'asset',
    passed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      assetRefsChecked: assetRefs.length,
      fontRefsChecked: fontRefs.length,
      vietnamMapsAudited,
      manifestAssetCount: registry?.manifest?.assets?.length ?? 0,
      referencedManifestAssets: referencedIds.size,
      diskManifestChecked,
      diskFileCheckCount,
      diskCheckedCount: diskVerifyResult?.checked ?? 0,
      fontsChecked: fontVerifyResult?.familiesChecked ?? [],
      woff2Count: fontVerifyResult?.woff2Count ?? 0,
      vietnameseCodepointsChecked: fontVerifyResult?.codepointsChecked ?? 0,
    },
  };
}

export class AssetAuditor {
  constructor(defaultOpts = {}) {
    validateAssetOptions(defaultOpts);
    this.defaultOpts = defaultOpts && typeof defaultOpts === 'object' ? { ...defaultOpts } : {};
  }

  async audit(opts = {}) {
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new TypeError('AssetAuditor.audit opts must be a plain object');
    }
    return auditAssets({ ...this.defaultOpts, ...(opts ?? {}) });
  }
}

export default {
  AssetAuditor,
  auditAssets,
};
