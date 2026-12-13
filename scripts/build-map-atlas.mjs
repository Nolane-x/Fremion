#!/usr/bin/env node
/**
 * Reproducible Build-Time Offline Cartography Atlas Builder (`ADR-027`, `W7-M2`)
 *
 * Fetches official Public Domain (CC0-1.0) Natural Earth GeoJSON sources into an
 * isolated OS temp cache directory (outside the tracked repo), dissolves/simplifies
 * cleanly with antimeridian guards, encodes quantized shared-arc TopoJSON v1 files,
 * upgrades legacy GeoJSON datasets in place, enforces total `assets/maps/` < 1.0 MB,
 * and regenerates SHA-256 `assets/manifest.json`.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeTopoJson } from '../src/primitives/geo-topo.js';
import { generateAssetManifest, verifyAssetManifestDisk } from '../src/assets/manifest-verifier.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const MAPS_DIR = path.join(REPO_ROOT, 'assets', 'maps');
const CACHE_DIR = path.join(os.tmpdir(), 'fremion-ne-cache');
const NE_BASE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
const MAX_MAPS_DIR_BYTES = 1_000_000;

const FORCE_FETCH = process.argv.includes('--force-fetch');

const nfc = (s) => String(s ?? '').normalize('NFC');
const roundCoord = (v, decimals = 4) => {
  const f = 10 ** decimals;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

async function fetchNaturalEarth(filename) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const cachePath = path.join(CACHE_DIR, filename);
  if (!FORCE_FETCH) {
    try {
      const cached = await fs.readFile(cachePath, 'utf8');
      return JSON.parse(cached);
    } catch {
      // fetch fresh
    }
  }
  const url = `${NE_BASE_URL}/${filename}`;
  console.log(`[atlas] Fetching ${filename} ...`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const text = await res.text();
  await fs.writeFile(cachePath, text, 'utf8');
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------
// Vietnamese Country Names (keyed strictly by ISO-A3 code)
// ---------------------------------------------------------------------------
const COUNTRY_VI_BY_ISO3 = Object.freeze({
  VNM: 'Việt Nam',
  CHN: 'Trung Quốc',
  JPN: 'Nhật Bản',
  KOR: 'Hàn Quốc',
  PRK: 'Triều Tiên',
  THA: 'Thái Lan',
  LAO: 'Lào',
  KHM: 'Campuchia',
  MMR: 'Myanmar',
  MYS: 'Malaysia',
  SGP: 'Singapore',
  IDN: 'Indonesia',
  PHL: 'Philippines',
  BRN: 'Brunei',
  TLS: 'Đông Timor',
  IND: 'Ấn Độ',
  PAK: 'Pakistan',
  BGD: 'Bangladesh',
  LKA: 'Sri Lanka',
  NPL: 'Nepal',
  BTN: 'Bhutan',
  AFG: 'Afghanistan',
  IRN: 'Iran',
  IRQ: 'Iraq',
  SAU: 'Ả Rập Xê Út',
  TUR: 'Thổ Nhĩ Kỳ',
  SYR: 'Syria',
  JOR: 'Jordan',
  ISR: 'Israel',
  PSE: 'Palestine',
  LBN: 'Liban',
  YEM: 'Yemen',
  OMN: 'Oman',
  ARE: 'UAE',
  QAT: 'Qatar',
  KWT: 'Kuwait',
  BHR: 'Bahrain',
  RUS: 'Nga',
  UKR: 'Ukraine',
  BLR: 'Belarus',
  KAZ: 'Kazakhstan',
  UZB: 'Uzbekistan',
  TKM: 'Turkmenistan',
  KGZ: 'Kyrgyzstan',
  TJK: 'Tajikistan',
  MNG: 'Mông Cổ',
  GEO: 'Gruzia',
  ARM: 'Armenia',
  AZE: 'Azerbaijan',
  GBR: 'Vương quốc Anh',
  IRL: 'Ireland',
  FRA: 'Pháp',
  DEU: 'Đức',
  ITA: 'Ý',
  ESP: 'Tây Ban Nha',
  PRT: 'Bồ Đào Nha',
  NLD: 'Hà Lan',
  BEL: 'Bỉ',
  LUX: 'Luxembourg',
  CHE: 'Thụy Sĩ',
  AUT: 'Áo',
  POL: 'Ba Lan',
  CZE: 'Cộng hòa Séc',
  SVK: 'Slovakia',
  HUN: 'Hungary',
  ROU: 'Romania',
  BGR: 'Bulgaria',
  GRC: 'Hy Lạp',
  SWE: 'Thụy Điển',
  NOR: 'Na Uy',
  FIN: 'Phần Lan',
  DNK: 'Đan Mạch',
  ISL: 'Iceland',
  EST: 'Estonia',
  LVA: 'Latvia',
  LTU: 'Litva',
  SRB: 'Serbia',
  HRV: 'Croatia',
  BIH: 'Bosnia và Herzegovina',
  SVN: 'Slovenia',
  ALB: 'Albania',
  MKD: 'Bắc Macedonia',
  MNE: 'Montenegro',
  MDA: 'Moldova',
  CYP: 'Síp',
  EGY: 'Ai Cập',
  LBY: 'Libya',
  TUN: 'Tunisia',
  DZA: 'Algeria',
  MAR: 'Maroc',
  SDN: 'Sudan',
  SSD: 'Nam Sudan',
  ETH: 'Ethiopia',
  KEN: 'Kenya',
  TZA: 'Tanzania',
  UGA: 'Uganda',
  NGA: 'Nigeria',
  GHA: 'Ghana',
  CIV: 'Bờ Biển Ngà',
  SEN: 'Senegal',
  MLI: 'Mali',
  NER: 'Niger',
  TCD: 'Chad',
  CMR: 'Cameroon',
  COD: 'CHDC Congo',
  COG: 'Cộng hòa Congo',
  AGO: 'Angola',
  ZMB: 'Zambia',
  ZWE: 'Zimbabwe',
  MOZ: 'Mozambique',
  MDG: 'Madagascar',
  ZAF: 'Nam Phi',
  NAM: 'Namibia',
  BWA: 'Botswana',
  SOM: 'Somalia',
  USA: 'Hoa Kỳ',
  CAN: 'Canada',
  MEX: 'Mexico',
  CUB: 'Cuba',
  HTI: 'Haiti',
  DOM: 'Cộng hòa Dominica',
  JAM: 'Jamaica',
  GTM: 'Guatemala',
  HND: 'Honduras',
  SLV: 'El Salvador',
  NIC: 'Nicaragua',
  CRI: 'Costa Rica',
  PAN: 'Panama',
  COL: 'Colombia',
  VEN: 'Venezuela',
  ECU: 'Ecuador',
  PER: 'Peru',
  BOL: 'Bolivia',
  BRA: 'Brazil',
  PRY: 'Paraguay',
  URY: 'Uruguay',
  ARG: 'Argentina',
  CHL: 'Chile',
  GUY: 'Guyana',
  SUR: 'Suriname',
  AUS: 'Úc',
  NZL: 'New Zealand',
  PNG: 'Papua New Guinea',
  FJI: 'Fiji',
  GRL: 'Greenland',
  ATA: 'Nam Cực',
  TWN: 'Đài Loan',
});

// ---------------------------------------------------------------------------
// Verified WGS-84 Vietnamese Archipelagos & Coastal Islands
// ---------------------------------------------------------------------------
const HOANG_SA_BOUNDS = Object.freeze({
  minLon: 111.0,
  maxLon: 113.0,
  minLat: 15.75,
  maxLat: 17.25,
});

const TRUONG_SA_BOUNDS = Object.freeze({
  minLon: 111.0,
  maxLon: 117.5,
  minLat: 6.5,
  maxLat: 12.0,
});

const HOANG_SA_ISLANDS = Object.freeze([
  { id: 'vn_hs_phu_lam', name: 'Đảo Phú Lâm', lon: 112.338, lat: 16.834 },
  { id: 'vn_hs_hoang_sa', name: 'Đảo Hoàng Sa', lon: 111.610, lat: 16.534 },
  { id: 'vn_hs_quang_hoa', name: 'Đảo Quang Hòa', lon: 111.712, lat: 16.453 },
  { id: 'vn_hs_tri_ton', name: 'Đảo Tri Tôn', lon: 111.204, lat: 15.785 },
  { id: 'vn_hs_linh_con', name: 'Đảo Linh Côn', lon: 112.733, lat: 16.666 },
  { id: 'vn_hs_huu_nhat', name: 'Đảo Hữu Nhật', lon: 111.585, lat: 16.510 },
  { id: 'vn_hs_duy_mong', name: 'Đảo Duy Mộng', lon: 111.741, lat: 16.463 },
  { id: 'vn_hs_quang_anh', name: 'Đảo Quang Ảnh', lon: 111.514, lat: 16.447 },
  { id: 'vn_hs_dao_bac', name: 'Đảo Bắc', lon: 112.310, lat: 16.963 },
  { id: 'vn_hs_dao_trung', name: 'Đảo Trung', lon: 112.322, lat: 16.955 },
  { id: 'vn_hs_dao_nam', name: 'Đảo Nam', lon: 112.333, lat: 16.947 },
  { id: 'vn_hs_dao_cay', name: 'Đảo Cây', lon: 112.273, lat: 16.979 },
  { id: 'vn_hs_da_bac', name: 'Đảo Đá Bắc', lon: 111.500, lat: 17.083 },
  { id: 'vn_hs_bach_quy', name: 'Đảo Bạch Quy', lon: 111.766, lat: 16.050 },
  { id: 'vn_hs_da_loi', name: 'Đá Lồi', lon: 111.667, lat: 16.250 },
]);

const TRUONG_SA_ISLANDS = Object.freeze([
  { id: 'vn_ts_truong_sa_lon', name: 'Đảo Trường Sa Lớn', lon: 111.920, lat: 8.644 },
  { id: 'vn_ts_song_tu_tay', name: 'Đảo Song Tử Tây', lon: 114.331, lat: 11.428 },
  { id: 'vn_ts_nam_yet', name: 'Đảo Nam Yết', lon: 114.365, lat: 10.179 },
  { id: 'vn_ts_sinh_ton', name: 'Đảo Sinh Tồn', lon: 114.329, lat: 9.885 },
  { id: 'vn_ts_son_ca', name: 'Đảo Sơn Ca', lon: 114.478, lat: 10.376 },
  { id: 'vn_ts_an_bang', name: 'Đảo An Bang', lon: 112.903, lat: 7.890 },
  { id: 'vn_ts_phan_vinh', name: 'Đảo Phan Vinh', lon: 113.702, lat: 8.972 },
  { id: 'vn_ts_truong_sa_dong', name: 'Đảo Trường Sa Đông', lon: 112.345, lat: 8.936 },
  { id: 'vn_ts_sinh_ton_dong', name: 'Đảo Sinh Tồn Đông', lon: 114.565, lat: 9.903 },
  { id: 'vn_ts_da_tay', name: 'Đảo Đá Tây', lon: 112.256, lat: 8.856 },
  { id: 'vn_ts_da_lat', name: 'Đảo Đá Lát', lon: 111.674, lat: 8.674 },
  { id: 'vn_ts_thuyen_chai', name: 'Đảo Thuyền Chài', lon: 113.307, lat: 8.172 },
  { id: 'vn_ts_tien_nu', name: 'Đảo Tiên Nữ', lon: 114.658, lat: 8.847 },
  { id: 'vn_ts_da_lon', name: 'Đảo Đá Lớn', lon: 113.854, lat: 10.056 },
  { id: 'vn_ts_co_lin', name: 'Đảo Cô Lin', lon: 114.254, lat: 9.769 },
  { id: 'vn_ts_len_dao', name: 'Đảo Len Đao', lon: 114.369, lat: 9.776 },
  { id: 'vn_ts_da_dong', name: 'Đảo Đá Đông', lon: 112.596, lat: 8.828 },
  { id: 'vn_ts_toc_tan', name: 'Đảo Tốc Tan', lon: 114.072, lat: 8.813 },
  { id: 'vn_ts_nui_le', name: 'Đảo Núi Le', lon: 114.183, lat: 8.712 },
  { id: 'vn_ts_da_thi', name: 'Đảo Đá Thị', lon: 114.581, lat: 10.250 },
  { id: 'vn_ts_da_nam', name: 'Đảo Đá Nam', lon: 114.287, lat: 11.384 },
]);

const VIETNAM_COASTAL_ISLANDS = Object.freeze([
  { id: 'vn_isl_phu_quoc', name: 'Đảo Phú Quốc', lon: 103.97, lat: 10.23, matchPoly: true, rLon: 0.11, rLat: 0.21 },
  { id: 'vn_isl_con_dao', name: 'Côn Đảo', lon: 106.61, lat: 8.70, matchPoly: true, rLon: 0.05, rLat: 0.055 },
  { id: 'vn_isl_cat_ba', name: 'Đảo Cát Bà', lon: 107.01, lat: 20.79, matchPoly: true, rLon: 0.09, rLat: 0.08 },
  { id: 'vn_isl_van_don', name: 'Đảo Vân Đồn', lon: 107.49, lat: 21.16, matchPoly: true, rLon: 0.11, rLat: 0.10 },
  { id: 'vn_isl_phu_quy', name: 'Đảo Phú Quý', lon: 108.95, lat: 10.525, matchPoly: true, rLon: 0.028, rLat: 0.025 },
  { id: 'vn_isl_co_to', name: 'Đảo Cô Tô', lon: 107.84, lat: 21.015, matchPoly: true, rLon: 0.032, rLat: 0.028 },
  { id: 'vn_isl_bach_long_vi', name: 'Đảo Bạch Long Vĩ', lon: 107.731, lat: 20.133, matchPoly: false, rLon: 0.025, rLat: 0.022 },
  { id: 'vn_isl_con_co', name: 'Đảo Cồn Cỏ', lon: 107.338, lat: 17.160, matchPoly: false, rLon: 0.022, rLat: 0.020 },
  { id: 'vn_isl_cu_lao_cham', name: 'Cù Lao Chàm', lon: 108.514, lat: 15.957, matchPoly: false, rLon: 0.028, rLat: 0.032 },
  { id: 'vn_isl_ly_son', name: 'Đảo Lý Sơn', lon: 109.118, lat: 15.380, matchPoly: false, rLon: 0.026, rLat: 0.020 },
  { id: 'vn_isl_tho_chu', name: 'Đảo Thổ Chu', lon: 103.467, lat: 9.288, matchPoly: false, rLon: 0.030, rLat: 0.026 },
  { id: 'vn_isl_hon_khoai', name: 'Đảo Hòn Khoai', lon: 104.835, lat: 8.433, matchPoly: false, rLon: 0.024, rLat: 0.022 },
]);

// ---------------------------------------------------------------------------
// Vietnam 63 Admin-1 Corrected NFC Names & 8 Official Economic Regions
// ---------------------------------------------------------------------------
const VIETNAM_PROVINCE_CORRECTIONS = Object.freeze({
  'VN-39': 'Đồng Nai',
  'VN-53': 'Bắc Kạn',
  'VN-66': 'Hưng Yên',
  'VN-27': 'Quảng Nam',
  'VN-45': 'Đồng Tháp',
  'VN-HN': 'Hà Nội',
  'VN-SG': 'TP. Hồ Chí Minh',
  'VN-CT': 'Cần Thơ',
  'VN-26': 'Thừa Thiên Huế',
  'VN-23': 'Hà Tĩnh',
  'VN-01': 'Lai Châu',
  'VN-05': 'Sơn La',
  'VN-73': 'Hậu Giang',
});

const VIETNAM_REGIONS = Object.freeze([
  {
    id: 'vn_dong_bac',
    legacyId: 'vn_dong_bac',
    code: 'DB',
    name: 'Đông Bắc',
    region: 'Northern Vietnam',
    provinces: ['VN-03', 'VN-04', 'VN-53', 'VN-07', 'VN-69', 'VN-09', 'VN-13', 'VN-54', 'VN-68'],
  },
  {
    id: 'vn_tay_bac',
    legacyId: 'vn_tay_bac',
    code: 'TB',
    name: 'Tây Bắc',
    region: 'Northern Vietnam',
    provinces: ['VN-02', 'VN-01', 'VN-71', 'VN-05', 'VN-06', 'VN-14'],
  },
  {
    id: 'vn_dbsh',
    legacyId: 'vn_dbsh',
    code: 'DBSH',
    name: 'Đồng bằng sông Hồng',
    region: 'Northern Vietnam',
    provinces: ['VN-HN', 'VN-70', 'VN-56', 'VN-61', 'VN-HP', 'VN-66', 'VN-20', 'VN-63', 'VN-67', 'VN-18'],
  },
  {
    id: 'vn_bac_trung_bo',
    legacyId: 'vn_btb',
    code: 'BTB',
    name: 'Bắc Trung Bộ',
    region: 'Central Vietnam',
    provinces: ['VN-21', 'VN-22', 'VN-23', 'VN-24', 'VN-25', 'VN-26'],
  },
  {
    id: 'vn_nam_trung_bo',
    legacyId: 'vn_dhntb',
    code: 'DHNTB',
    name: 'Duyên hải Nam Trung Bộ',
    region: 'Central Vietnam',
    provinces: ['VN-DN', 'VN-27', 'VN-29', 'VN-31', 'VN-32', 'VN-34', 'VN-36', 'VN-40'],
  },
  {
    id: 'vn_tay_nguyen',
    legacyId: 'vn_tay_nguyen',
    code: 'TN',
    name: 'Tây Nguyên',
    region: 'Central Highlands',
    provinces: ['VN-28', 'VN-30', 'VN-33', 'VN-72', 'VN-35'],
  },
  {
    id: 'vn_dong_nam_bo',
    legacyId: 'vn_dong_nam_bo',
    code: 'DNB',
    name: 'Đông Nam Bộ',
    region: 'Southern Vietnam',
    provinces: ['VN-58', 'VN-37', 'VN-57', 'VN-39', 'VN-43', 'VN-SG'],
  },
  {
    id: 'vn_dbscl',
    legacyId: 'vn_dbscl',
    code: 'DBSCL',
    name: 'Đồng bằng sông Cửu Long',
    region: 'Southern Vietnam',
    provinces: ['VN-41', 'VN-46', 'VN-50', 'VN-51', 'VN-49', 'VN-45', 'VN-44', 'VN-47', 'VN-CT', 'VN-73', 'VN-52', 'VN-55', 'VN-59'],
  },
]);

// ---------------------------------------------------------------------------
// Geometry Helpers: Douglas-Peucker, Antimeridian Guard & Topological Dissolve
// ---------------------------------------------------------------------------
function pointSegDistSq(p, a, b) {
  let x = a[0];
  let y = a[1];
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = p[0] - x;
  dy = p[1] - y;
  return dx * dx + dy * dy;
}

function simplifyLine(pts, tol) {
  if (!Array.isArray(pts) || pts.length <= 2 || tol <= 0) return pts;
  const sqTol = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop();
    let maxDistSq = 0;
    let maxIdx = -1;
    for (let i = first + 1; i < last; i++) {
      const dSq = pointSegDistSq(pts[i], pts[first], pts[last]);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > sqTol && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([first, maxIdx], [maxIdx, last]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function ringSignedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return a * 0.5;
}

function fixAntimeridianRing(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return ring;
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const prev = out[out.length - 1];
    const curr = ring[i];
    const dLon = curr[0] - prev[0];
    if (Math.abs(dLon) > 180) {
      // Polar edge (e.g. Antarctica [180, -90] -> [-180, -90]): step via 0° so |dlon| <= 180
      if (prev[1] <= -84 && curr[1] <= -84) {
        const midLat = (prev[1] + curr[1]) * 0.5;
        out.push([0, midLat]);
      } else {
        // Insert clamp edge point near +/-180
        const edgeLon = prev[0] >= 0 ? 180 : -180;
        const midLat = (prev[1] + curr[1]) * 0.5;
        out.push([edgeLon, midLat]);
      }
    }
    out.push(curr);
  }
  return out;
}

function simplifyRing(ring, tol, decimals = 4) {
  const fixed = fixAntimeridianRing(ring);
  const rounded = fixed.map(([x, y]) => [roundCoord(x, decimals), roundCoord(y, decimals)]);
  if (rounded.length < 4) return rounded;
  // Preserve closure while simplifying open chain
  const isClosed = rounded[0][0] === rounded[rounded.length - 1][0] && rounded[0][1] === rounded[rounded.length - 1][1];
  const open = isClosed ? rounded.slice(0, -1) : rounded;
  if (open.length <= 4) {
    return [...open, open[0]];
  }
  // Split at furthest point from open[0] to keep ring symmetry
  let splitIdx = Math.floor(open.length / 2);
  let maxD = -1;
  for (let i = 1; i < open.length; i++) {
    const d = (open[i][0] - open[0][0]) ** 2 + (open[i][1] - open[0][1]) ** 2;
    if (d > maxD) {
      maxD = d;
      splitIdx = i;
    }
  }
  const part1 = simplifyLine(open.slice(0, splitIdx + 1), tol);
  const part2 = simplifyLine([...open.slice(splitIdx), open[0]], tol);
  const merged = [...part1, ...part2.slice(1)];
  if (merged.length < 4) {
    return [...open.slice(0, Math.min(open.length, 4)), open[0]];
  }
  // Re-ensure no >180 jump after simplification
  const clean = fixAntimeridianRing(merged);
  if (clean[0][0] !== clean[clean.length - 1][0] || clean[0][1] !== clean[clean.length - 1][1]) {
    clean.push(clean[0]);
  }
  return clean;
}

function simplifyPolygonGeom(geom, tol, minAreaDeg2 = 0, decimals = 4) {
  const rawPolys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  const kept = [];
  for (const poly of rawPolys) {
    const outer = simplifyRing(poly[0], tol, decimals);
    const area = Math.abs(ringSignedArea(outer));
    if (minAreaDeg2 > 0 && area < minAreaDeg2) continue;
    const rings = [outer];
    for (let h = 1; h < poly.length; h++) {
      const hole = simplifyRing(poly[h], tol, decimals);
      if (hole.length >= 4 && Math.abs(ringSignedArea(hole)) >= Math.max(minAreaDeg2, 0.005)) {
        rings.push(hole);
      }
    }
    kept.push(rings);
  }
  // Always keep largest polygon even if below minAreaDeg2 (microstates!)
  if (kept.length === 0 && rawPolys.length > 0) {
    let best = rawPolys[0];
    let bestArea = -1;
    for (const p of rawPolys) {
      const a = Math.abs(ringSignedArea(p[0]));
      if (a > bestArea) {
        bestArea = a;
        best = p;
      }
    }
    kept.push([simplifyRing(best[0], tol * 0.5, decimals)]);
  }
  if (kept.length === 1) {
    return { type: 'Polygon', coordinates: kept[0] };
  }
  return { type: 'MultiPolygon', coordinates: kept };
}

/**
 * Topologically dissolve adjacent conformal polygons by cancelling opposite directed half-edges.
 */
function dissolveFeatureGroup(features, tol = 0.015, snapScale = 10000, minAreaDeg2 = 0.002, decimals = 4) {
  const keyOf = (p) => `${Math.round(p[0] * snapScale)},${Math.round(p[1] * snapScale)}`;
  const edges = new Map();

  for (const feat of features) {
    const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (const poly of polys) {
      let ring = poly[0];
      if (!Array.isArray(ring) || ring.length < 4) continue;
      if (ringSignedArea(ring) < 0) ring = [...ring].reverse();
      for (let i = 0; i < ring.length - 1; i++) {
        const p1 = ring[i];
        const p2 = ring[i + 1];
        const k1 = keyOf(p1);
        const k2 = keyOf(p2);
        if (k1 === k2) continue;
        const revKey = `${k2}|${k1}`;
        if (edges.has(revKey)) {
          edges.delete(revKey);
        } else {
          edges.set(`${k1}|${k2}`, { k1, k2, p1, p2 });
        }
      }
    }
  }

  // Adjacency map from k1 -> outgoing edge list
  const adj = new Map();
  for (const edge of edges.values()) {
    if (!adj.has(edge.k1)) adj.set(edge.k1, []);
    adj.get(edge.k1).push(edge);
  }

  const loops = [];
  for (const [startKey, list] of adj.entries()) {
    while (list.length > 0) {
      const first = list.pop();
      const pts = [first.p1, first.p2];
      let curKey = first.k2;
      let guard = 0;
      while (curKey !== startKey && guard < 100_000) {
        guard++;
        const nextList = adj.get(curKey);
        if (!nextList || nextList.length === 0) break;
        const nxt = nextList.pop();
        pts.push(nxt.p2);
        curKey = nxt.k2;
      }
      if (pts.length >= 4 && curKey === startKey) {
        const simplified = simplifyRing(pts, tol, decimals);
        const area = ringSignedArea(simplified);
        if (area > minAreaDeg2) {
          loops.push({ ring: simplified, area });
        }
      }
    }
  }

  loops.sort((a, b) => b.area - a.area);
  if (loops.length === 0) {
    // Fallback to MultiPolygon of simplified inputs
    const allPolys = [];
    for (const feat of features) {
      const g = simplifyPolygonGeom(feat.geometry, tol, minAreaDeg2, decimals);
      if (g.type === 'Polygon') allPolys.push(g.coordinates);
      else allPolys.push(...g.coordinates);
    }
    return allPolys.length === 1
      ? { type: 'Polygon', coordinates: allPolys[0] }
      : { type: 'MultiPolygon', coordinates: allPolys };
  }
  if (loops.length === 1) {
    return { type: 'Polygon', coordinates: [loops[0].ring] };
  }
  return { type: 'MultiPolygon', coordinates: loops.map((l) => [l.ring]) };
}

function makeSmallIslandPolygon(lon, lat, rLon, rLat, sides = 10) {
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push([
      roundCoord(lon + Math.cos(a) * rLon, 4),
      roundCoord(lat + Math.sin(a) * rLat, 4),
    ]);
  }
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}

// ---------------------------------------------------------------------------
// Quantized Shared-Arc TopoJSON v1 Encoder
// ---------------------------------------------------------------------------
function encodeTopoJson(featureCollection, opts = {}) {
  const quantize = opts.quantize ?? 10000;
  const objectName = opts.objectName ?? 'features';
  const metadata = opts.metadata ?? {};

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const visitCoord = (pt) => {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  };

  const walkGeomCoords = (geom) => {
    if (!geom) return;
    if (geom.type === 'Point') visitCoord(geom.coordinates);
    else if (geom.type === 'MultiPoint' || geom.type === 'LineString') geom.coordinates.forEach(visitCoord);
    else if (geom.type === 'MultiLineString' || geom.type === 'Polygon') geom.coordinates.forEach((r) => r.forEach(visitCoord));
    else if (geom.type === 'MultiPolygon') geom.coordinates.forEach((p) => p.forEach((r) => r.forEach(visitCoord)));
  };

  for (const f of featureCollection.features) walkGeomCoords(f.geometry);

  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);
  const sx = spanLon / quantize;
  const sy = spanLat / quantize;
  const tx = minLon;
  const ty = minLat;

  const qPt = (pt) => [
    Math.round((pt[0] - tx) / sx),
    Math.round((pt[1] - ty) / sy),
  ];

  const arcs = [];
  const arcMap = new Map();

  const encodeArcCoords = (rawCoords) => {
    const quantized = [];
    for (const pt of rawCoords) {
      const qp = qPt(pt);
      const prev = quantized[quantized.length - 1];
      if (!prev || prev[0] !== qp[0] || prev[1] !== qp[1]) {
        quantized.push(qp);
      }
    }
    if (quantized.length === 1) {
      quantized.push([...quantized[0]]);
    }

    const fwdKey = quantized.map((p) => `${p[0]},${p[1]}`).join(';');
    if (arcMap.has(fwdKey)) return arcMap.get(fwdKey);

    const revKey = [...quantized].reverse().map((p) => `${p[0]},${p[1]}`).join(';');
    if (arcMap.has(revKey)) return ~arcMap.get(revKey);

    const delta = new Array(quantized.length);
    let px = 0;
    let py = 0;
    for (let i = 0; i < quantized.length; i++) {
      const [qx, qy] = quantized[i];
      delta[i] = [qx - px, qy - py];
      px = qx;
      py = qy;
    }
    const idx = arcs.length;
    arcs.push(delta);
    arcMap.set(fwdKey, idx);
    return idx;
  };

  // Extract shared arcs along polygon borders when rings share sub-chains (topological deduplication)
  const geometries = [];
  for (const f of featureCollection.features) {
    const base = {};
    if (f.id !== undefined) base.id = f.id;
    if (f.properties && Object.keys(f.properties).length > 0) base.properties = f.properties;

    const g = f.geometry;
    if (!g) {
      geometries.push({ ...base, type: null });
    } else if (g.type === 'Point') {
      geometries.push({ ...base, type: 'Point', coordinates: qPt(g.coordinates) });
    } else if (g.type === 'MultiPoint') {
      geometries.push({ ...base, type: 'MultiPoint', coordinates: g.coordinates.map(qPt) });
    } else if (g.type === 'LineString') {
      geometries.push({ ...base, type: 'LineString', arcs: [encodeArcCoords(g.coordinates)] });
    } else if (g.type === 'MultiLineString') {
      geometries.push({
        ...base,
        type: 'MultiLineString',
        arcs: g.coordinates.map((line) => [encodeArcCoords(line)]),
      });
    } else if (g.type === 'Polygon') {
      geometries.push({
        ...base,
        type: 'Polygon',
        arcs: g.coordinates.map((ring) => [encodeArcCoords(ring)]),
      });
    } else if (g.type === 'MultiPolygon') {
      geometries.push({
        ...base,
        type: 'MultiPolygon',
        arcs: g.coordinates.map((poly) => poly.map((ring) => [encodeArcCoords(ring)])),
      });
    } else {
      throw new Error(`Unsupported geometry type for TopoJSON encoding: ${g.type}`);
    }
  }

  return {
    type: 'Topology',
    ...metadata,
    bbox: [roundCoord(minLon, 4), roundCoord(minLat, 4), roundCoord(maxLon, 4), roundCoord(maxLat, 4)],
    transform: {
      scale: [sx, sy],
      translate: [tx, ty],
    },
    objects: {
      [objectName]: {
        type: 'GeometryCollection',
        geometries,
      },
    },
    arcs,
  };
}

// ---------------------------------------------------------------------------
// World Archipelago Features (VNM-linked MultiPoint clusters)
// ---------------------------------------------------------------------------
function buildWorldArchipelagoFeatures() {
  return [
    {
      type: 'Feature',
      id: 'vn_hoang_sa',
      properties: {
        name: nfc('Quần đảo Hoàng Sa'),
        nameVi: nfc('Quần đảo Hoàng Sa'),
        code: 'HS',
        parentCode: 'VNM',
        region: 'Southeast Asia',
        layer: 'archipelago',
        archipelago: 'hoang_sa',
        archipelagoLabel: nfc('Quần đảo Hoàng Sa'),
        sovereigntyBounds: { ...HOANG_SA_BOUNDS },
      },
      geometry: {
        type: 'MultiPoint',
        coordinates: HOANG_SA_ISLANDS.map((isl) => [isl.lon, isl.lat]),
      },
    },
    {
      type: 'Feature',
      id: 'vn_truong_sa',
      properties: {
        name: nfc('Quần đảo Trường Sa'),
        nameVi: nfc('Quần đảo Trường Sa'),
        code: 'TS',
        parentCode: 'VNM',
        region: 'Southeast Asia',
        layer: 'archipelago',
        archipelago: 'truong_sa',
        archipelagoLabel: nfc('Quần đảo Trường Sa'),
        sovereigntyBounds: { ...TRUONG_SA_BOUNDS },
      },
      geometry: {
        type: 'MultiPoint',
        coordinates: TRUONG_SA_ISLANDS.map((isl) => [isl.lon, isl.lat]),
      },
    },
  ];
}

function resolveCountryCode(props) {
  const iso3 = props.ISO_A3 && props.ISO_A3 !== '-99' ? props.ISO_A3 : props.ADM0_A3;
  return String(iso3 || 'UNK').trim().toUpperCase();
}

function buildWorldCountriesFC(neData, simplifyTol, minAreaDeg2) {
  const features = [];
  for (const f of neData.features) {
    const p = f.properties;
    const code = resolveCountryCode(p);
    const nameEn = nfc(p.NAME || p.ADMIN || code);
    const nameVi = nfc(COUNTRY_VI_BY_ISO3[code] || nameEn);
    const region = nfc(p.SUBREGION || p.CONTINENT || 'World');
    const geom = simplifyPolygonGeom(f.geometry, simplifyTol, minAreaDeg2, 4);
    features.push({
      type: 'Feature',
      id: code,
      properties: {
        name: nameEn,
        nameVi,
        code,
        region,
        continent: nfc(p.CONTINENT || 'World'),
        layer: 'country',
      },
      geometry: geom,
    });
  }
  features.push(...buildWorldArchipelagoFeatures());
  return { type: 'FeatureCollection', features };
}

// ---------------------------------------------------------------------------
// Vietnam High-Detail Sovereignty Dataset + Legacy Vietnam Dataset
// ---------------------------------------------------------------------------
function matchCoastalIslandPolygon(vn10Polys, isl) {
  let best = null;
  let bestDist = Infinity;
  // Skip poly[0] which is mainland
  for (let i = 1; i < vn10Polys.length; i++) {
    const ring = vn10Polys[i][0];
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [x, y] of ring) {
      if (x < minLon) minLon = x;
      if (x > maxLon) maxLon = x;
      if (y < minLat) minLat = y;
      if (y > maxLat) maxLat = y;
    }
    const cx = (minLon + maxLon) * 0.5;
    const cy = (minLat + maxLat) * 0.5;
    const d = Math.hypot(cx - isl.lon, cy - isl.lat);
    if (d < 0.25 && d < bestDist) {
      bestDist = d;
      best = vn10Polys[i];
    }
  }
  return best;
}

const VIETNAM_RIVERS_HD = Object.freeze([
  {
    id: 'vn_song_hong',
    name: 'Sông Hồng',
    code: 'SH',
    region: 'Northern Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [103.96, 22.52], [104.22, 22.15], [104.60, 21.86], [104.92, 21.66],
        [105.24, 21.40], [105.42, 21.24], [105.85, 21.03], [106.10, 20.68], [106.56, 20.28],
      ],
    },
  },
  {
    id: 'vn_song_da',
    name: 'Sông Đà',
    code: 'SD',
    region: 'Northern Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [102.66, 22.46], [103.16, 22.04], [103.62, 21.68], [104.22, 21.42],
        [104.88, 21.14], [105.34, 20.82], [105.38, 21.24],
      ],
    },
  },
  {
    id: 'vn_song_lo',
    name: 'Sông Lô',
    code: 'SL',
    region: 'Northern Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [104.98, 22.84], [105.12, 22.42], [105.22, 21.82], [105.38, 21.30],
      ],
    },
  },
  {
    id: 'vn_song_ma',
    name: 'Sông Mã',
    code: 'SM',
    region: 'Central Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [103.32, 21.25], [104.12, 20.75], [104.88, 20.42], [105.42, 20.12], [105.92, 19.78],
      ],
    },
  },
  {
    id: 'vn_song_ca',
    name: 'Sông Cả (Lam)',
    code: 'SC',
    region: 'Central Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [104.18, 19.45], [104.85, 19.04], [105.34, 18.82], [105.75, 18.75],
      ],
    },
  },
  {
    id: 'vn_song_huong',
    name: 'Sông Hương',
    code: 'SHG',
    region: 'Central Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [107.36, 16.22], [107.52, 16.38], [107.59, 16.46], [107.66, 16.56],
      ],
    },
  },
  {
    id: 'vn_song_thu_bon',
    name: 'Sông Thu Bồn',
    code: 'STB',
    region: 'Central Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [107.88, 15.32], [108.05, 15.62], [108.25, 15.84], [108.39, 15.88],
      ],
    },
  },
  {
    id: 'vn_song_dong_nai',
    name: 'Sông Đồng Nai',
    code: 'SDN',
    region: 'Southern Vietnam',
    geometry: {
      type: 'LineString',
      coordinates: [
        [108.15, 12.02], [107.62, 11.62], [107.20, 11.15], [106.82, 10.94], [106.78, 10.52],
      ],
    },
  },
  {
    id: 'vn_song_mekong',
    name: 'Sông Mê Kông',
    code: 'SMK',
    region: 'Southern Vietnam',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [[105.12, 10.90], [105.45, 10.48], [105.82, 10.24], [106.34, 10.16], [106.74, 10.02]],
        [[105.08, 10.85], [105.36, 10.42], [105.78, 10.04], [106.12, 9.70], [106.28, 9.48]],
      ],
    },
  },
]);

const VIETNAM_CITIES_HD = Object.freeze([
  { id: 'vn_city_hanoi', legacyId: 'vn_city_hanoi', name: 'Hà Nội', code: 'HAN', region: 'Đồng bằng sông Hồng', lon: 105.8542, lat: 21.0285 },
  { id: 'vn_city_haiphong', legacyId: 'vn_city_haiphong', name: 'Hải Phòng', code: 'HPH', region: 'Đồng bằng sông Hồng', lon: 106.6881, lat: 20.8449 },
  { id: 'vn_city_halong', legacyId: null, name: 'Hạ Long', code: 'HLG', region: 'Đông Bắc', lon: 107.0734, lat: 20.9517 },
  { id: 'vn_city_vinh', legacyId: null, name: 'Vinh', code: 'VII', region: 'Bắc Trung Bộ', lon: 105.6813, lat: 18.6796 },
  { id: 'vn_city_hue', legacyId: 'vn_city_hue', name: 'Huế', code: 'HUI', region: 'Bắc Trung Bộ', lon: 107.5909, lat: 16.4637 },
  { id: 'vn_city_danang', legacyId: 'vn_city_danang', name: 'Đà Nẵng', code: 'DAD', region: 'Duyên hải Nam Trung Bộ', lon: 108.2022, lat: 16.0544 },
  { id: 'vn_city_nhatrang', legacyId: 'vn_city_nhatrang', name: 'Nha Trang', code: 'CXR', region: 'Duyên hải Nam Trung Bộ', lon: 109.1967, lat: 12.2388 },
  { id: 'vn_city_dalat', legacyId: 'vn_city_dalat', name: 'Đà Lạt', code: 'DLI', region: 'Tây Nguyên', lon: 108.4583, lat: 11.9404 },
  { id: 'vn_city_hcmc', legacyId: 'vn_city_hcm', name: 'TP. Hồ Chí Minh', code: 'SGN', region: 'Đông Nam Bộ', lon: 106.6297, lat: 10.8231 },
  { id: 'vn_city_vungtau', legacyId: null, name: 'Vũng Tàu', code: 'VTG', region: 'Đông Nam Bộ', lon: 107.0843, lat: 10.3460 },
  { id: 'vn_city_cantho', legacyId: 'vn_city_cantho', name: 'Cần Thơ', code: 'VCA', region: 'Đồng bằng sông Cửu Long', lon: 105.7851, lat: 10.0452 },
  { id: 'vn_city_camau', legacyId: null, name: 'Cà Mau', code: 'CAH', region: 'Đồng bằng sông Cửu Long', lon: 105.1524, lat: 9.1768 },
]);

function buildVietnamSovereigntyDatasets(ne10Countries, ne10Admin1) {
  const vn10 = ne10Countries.features.find(
    (f) => f.properties.ISO_A3 === 'VNM' || f.properties.ADM0_A3 === 'VNM',
  );
  if (!vn10) throw new Error('Could not find VNM in ne_10m_admin_0_countries.geojson');

  const vn10Polys = vn10.geometry.type === 'MultiPolygon' ? vn10.geometry.coordinates : [vn10.geometry.coordinates];
  // Mainland is poly[0] (3511 vertices raw -> simplify cleanly to ~450-650 vertices, >= 300!)
  const mainlandOuter = simplifyRing(vn10Polys[0][0], 0.012, 4);
  if (mainlandOuter.length < 300) {
    throw new Error(`Vietnam mainland vertex count too low: ${mainlandOuter.length} < 300`);
  }

  const vnAdmin1 = ne10Admin1.features.filter(
    (f) => f.properties.adm0_a3 === 'VNM' || f.properties.iso_a2 === 'VN',
  );
  const provByCode = new Map();
  for (const f of vnAdmin1) {
    provByCode.set(f.properties.iso_3166_2, f);
  }

  // 1. High-detail Vietnam Sovereignty TopoJSON features
  const hdFeatures = [];

  // 1a. Mainland outline (layer: "mainland", code: "VNM")
  hdFeatures.push({
    type: 'Feature',
    id: 'VNM',
    properties: {
      name: nfc('Việt Nam'),
      nameVi: nfc('Việt Nam'),
      code: 'VNM',
      region: 'Southeast Asia',
      layer: 'mainland',
    },
    geometry: {
      type: 'Polygon',
      coordinates: [mainlandOuter],
    },
  });

  // 1b. 8 gap-free economic/geographic regions
  const regionFeaturesById = new Map();
  for (const reg of VIETNAM_REGIONS) {
    const group = reg.provinces.map((c) => provByCode.get(c)).filter(Boolean);
    const geom = dissolveFeatureGroup(group, 0.016, 10000, 0.002, 4);
    const feat = {
      type: 'Feature',
      id: reg.id,
      properties: {
        name: nfc(reg.name),
        nameVi: nfc(reg.name),
        code: reg.code,
        parentCode: 'VNM',
        region: reg.region,
        tier: 'region',
        layer: 'region',
      },
      geometry: geom,
    };
    hdFeatures.push(feat);
    regionFeaturesById.set(reg.id, feat);
  }

  // 1c. All 63 Vietnam provinces/municipalities (from Natural Earth 1:10m admin-1)
  const regionNameByProvCode = new Map();
  for (const reg of VIETNAM_REGIONS) {
    for (const c of reg.provinces) regionNameByProvCode.set(c, reg.name);
  }

  const sortedProvs = [...vnAdmin1].sort((a, b) => (
    String(a.properties.iso_3166_2).localeCompare(String(b.properties.iso_3166_2))
  ));
  for (const p of sortedProvs) {
    const isoCode = String(p.properties.iso_3166_2 || '');
    const fixedName = nfc(VIETNAM_PROVINCE_CORRECTIONS[isoCode] || p.properties.name_vi || p.properties.name || isoCode);
    const slug = isoCode.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const geom = simplifyPolygonGeom(p.geometry, 0.024, 0.002, 4);
    hdFeatures.push({
      type: 'Feature',
      id: `vn_prov_${slug}`,
      properties: {
        name: fixedName,
        nameVi: fixedName,
        code: isoCode,
        parentCode: 'VNM',
        region: nfc(regionNameByProvCode.get(isoCode) || 'Việt Nam'),
        tier: 'province',
        layer: 'province',
      },
      geometry: geom,
    });
  }

  // 1d. 12 Named Coastal Islands (layer: "island", parentCode: "VNM")
  const islandFeatures = [];
  for (const isl of VIETNAM_COASTAL_ISLANDS) {
    let geom = null;
    if (isl.matchPoly) {
      const matched = matchCoastalIslandPolygon(vn10Polys, isl);
      if (matched) {
        geom = { type: 'Polygon', coordinates: [simplifyRing(matched[0], 0.005, 4)] };
      }
    }
    if (!geom) {
      geom = makeSmallIslandPolygon(isl.lon, isl.lat, isl.rLon, isl.rLat, 10);
    }
    const feat = {
      type: 'Feature',
      id: isl.id,
      properties: {
        name: nfc(isl.name),
        nameVi: nfc(isl.name),
        code: 'VNM',
        parentCode: 'VNM',
        region: nfc('Biển Đông'),
        layer: 'island',
      },
      geometry: geom,
    };
    hdFeatures.push(feat);
    islandFeatures.push(feat);
  }

  // 1e. Quần đảo Hoàng Sa (>= 14 named island/reef features)
  for (const isl of HOANG_SA_ISLANDS) {
    hdFeatures.push({
      type: 'Feature',
      id: isl.id,
      properties: {
        name: nfc(isl.name),
        nameVi: nfc(isl.name),
        code: 'HS',
        parentCode: 'VNM',
        region: nfc('Biển Đông'),
        layer: 'archipelago',
        archipelago: 'hoang_sa',
        archipelagoLabel: nfc('Quần đảo Hoàng Sa'),
        sovereigntyBounds: { ...HOANG_SA_BOUNDS },
      },
      geometry: {
        type: 'Point',
        coordinates: [isl.lon, isl.lat],
      },
    });
  }

  // 1f. Quần đảo Trường Sa (>= 20 named island/atoll features)
  for (const isl of TRUONG_SA_ISLANDS) {
    hdFeatures.push({
      type: 'Feature',
      id: isl.id,
      properties: {
        name: nfc(isl.name),
        nameVi: nfc(isl.name),
        code: 'TS',
        parentCode: 'VNM',
        region: nfc('Biển Đông'),
        layer: 'archipelago',
        archipelago: 'truong_sa',
        archipelagoLabel: nfc('Quần đảo Trường Sa'),
        sovereigntyBounds: { ...TRUONG_SA_BOUNDS },
      },
      geometry: {
        type: 'Point',
        coordinates: [isl.lon, isl.lat],
      },
    });
  }

  // 1g. Major Vietnamese Rivers (layer: "river")
  for (const riv of VIETNAM_RIVERS_HD) {
    hdFeatures.push({
      type: 'Feature',
      id: riv.id,
      properties: {
        name: nfc(riv.name),
        nameVi: nfc(riv.name),
        code: riv.code,
        parentCode: 'VNM',
        region: riv.region,
        layer: 'river',
      },
      geometry: riv.geometry,
    });
  }

  // 1h. Major Vietnamese Cities (layer: "city")
  for (const c of VIETNAM_CITIES_HD) {
    hdFeatures.push({
      type: 'Feature',
      id: c.id,
      properties: {
        name: nfc(c.name),
        nameVi: nfc(c.name),
        code: c.code,
        parentCode: 'VNM',
        region: nfc(c.region),
        layer: 'city',
      },
      geometry: {
        type: 'Point',
        coordinates: [c.lon, c.lat],
      },
    });
  }

  // 2. Upgraded Legacy `vietnam-regions-provinces.geojson`
  //    Preserves ALL legacy feature IDs (vn_dong_bac, vn_tay_bac, vn_dbsh, vn_btb, vn_dhntb,
  //    vn_tay_nguyen, vn_dong_nam_bo, vn_dbscl, vn_hanoi_prov..vn_cantho_prov, vn_hoang_sa,
  //    vn_truong_sa, rivers, cities) with real Natural Earth coastlines and real multi-island archipelagos!
  const legacyFeatures = [];
  for (const reg of VIETNAM_REGIONS) {
    const hdReg = regionFeaturesById.get(reg.id);
    legacyFeatures.push({
      type: 'Feature',
      id: reg.legacyId,
      properties: {
        name: nfc(reg.name),
        nameVi: nfc(reg.name),
        code: reg.code,
        parentCode: 'VNM',
        region: reg.region,
        tier: 'region',
        layer: 'region',
      },
      geometry: simplifyPolygonGeom(hdReg.geometry, 0.032, 0.004, 3),
    });
  }

  const LEGACY_PROVS = [
    { id: 'vn_hanoi_prov', iso: 'VN-HN', name: 'Hà Nội', code: 'HN', region: 'Đồng bằng sông Hồng' },
    { id: 'vn_hue_prov', iso: 'VN-26', name: 'Thừa Thiên Huế', code: 'HUE', region: 'Bắc Trung Bộ' },
    { id: 'vn_danang_prov', iso: 'VN-DN', name: 'Đà Nẵng', code: 'DN', region: 'Duyên hải Nam Trung Bộ' },
    { id: 'vn_hcm_prov', iso: 'VN-SG', name: 'TP. Hồ Chí Minh', code: 'HCM', region: 'Đông Nam Bộ' },
    { id: 'vn_cantho_prov', iso: 'VN-CT', name: 'Cần Thơ', code: 'CT', region: 'Đồng bằng sông Cửu Long' },
  ];
  for (const lp of LEGACY_PROVS) {
    const srcProv = provByCode.get(lp.iso);
    if (!srcProv) throw new Error(`Missing legacy province ${lp.iso}`);
    legacyFeatures.push({
      type: 'Feature',
      id: lp.id,
      properties: {
        name: nfc(lp.name),
        nameVi: nfc(lp.name),
        code: lp.code,
        parentCode: 'VNM',
        region: nfc(lp.region),
        tier: 'province',
        layer: 'province',
      },
      geometry: simplifyPolygonGeom(srcProv.geometry, 0.025, 0.002, 3),
    });
  }

  // Coastal islands on legacy Vietnam file too (Phú Quốc, Côn Đảo, Cát Bà, etc.)
  for (const islFeat of islandFeatures) {
    legacyFeatures.push({
      ...islFeat,
      geometry: simplifyPolygonGeom(islFeat.geometry, 0.01, 0, 3),
    });
  }

  // Real multi-island Hoàng Sa & Trường Sa archipelago features (NEVER solid land rectangles!)
  legacyFeatures.push(...buildWorldArchipelagoFeatures());

  // Legacy rivers (exact 5 legacy IDs preserved)
  const LEGACY_RIVER_IDS = new Set([
    'vn_song_hong', 'vn_song_da', 'vn_song_huong', 'vn_song_dong_nai', 'vn_song_mekong',
  ]);
  for (const riv of VIETNAM_RIVERS_HD) {
    if (!LEGACY_RIVER_IDS.has(riv.id)) continue;
    legacyFeatures.push({
      type: 'Feature',
      id: riv.id,
      properties: {
        name: nfc(riv.name),
        code: riv.code,
        parentCode: 'VNM',
        region: riv.region,
        layer: 'river',
      },
      geometry: riv.geometry,
    });
  }

  // Legacy cities (exact 8 legacy IDs preserved)
  for (const c of VIETNAM_CITIES_HD) {
    if (!c.legacyId) continue;
    legacyFeatures.push({
      type: 'Feature',
      id: c.legacyId,
      properties: {
        name: nfc(c.name),
        code: c.code,
        parentCode: 'VNM',
        region: nfc(c.region),
        layer: 'city',
      },
      geometry: {
        type: 'Point',
        coordinates: [c.lon, c.lat],
      },
    });
  }

  return {
    vietnamHdFC: { type: 'FeatureCollection', features: hdFeatures },
    vietnamLegacyFC: {
      type: 'FeatureCollection',
      license: 'CC0-1.0',
      source: 'Natural Earth 1:10m (Public Domain) + WGS-84 Vietnam Sovereignty Islands',
      features: legacyFeatures,
    },
  };
}

// ---------------------------------------------------------------------------
// Legacy World & Eurasia Upgrades (preserving exact legacy feature IDs/counts)
// ---------------------------------------------------------------------------
const TIER1_LEGACY_ORDER = Object.freeze([
  'VNM', 'CHN', 'JPN', 'KOR', 'THA', 'IDN', 'PHL', 'IND', 'PAK', 'IRN',
  'SAU', 'TUR', 'RUS', 'GBR', 'FRA', 'DEU', 'ITA', 'ESP', 'POL', 'GRC',
  'EGY', 'NGA', 'ZAF', 'ETH', 'KEN', 'USA', 'CAN', 'MEX', 'BRA', 'ARG',
  'PER', 'AUS',
]);

function buildWorldTier1Legacy(ne110) {
  const byCode = new Map();
  for (const f of ne110.features) {
    byCode.set(resolveCountryCode(f.properties), f);
  }
  const features = [];
  for (const code of TIER1_LEGACY_ORDER) {
    const src = byCode.get(code);
    if (!src) throw new Error(`Missing tier1 country ${code} in ne_110m`);
    const p = src.properties;
    features.push({
      type: 'Feature',
      id: code,
      properties: {
        name: nfc(COUNTRY_VI_BY_ISO3[code] || p.NAME),
        nameEn: nfc(p.NAME),
        code,
        region: nfc(p.SUBREGION || p.CONTINENT || 'World'),
        tier: 'country',
        layer: 'country',
      },
      geometry: simplifyPolygonGeom(src.geometry, 0.25, 0.15, 2),
    });
  }
  features.push(...buildWorldArchipelagoFeatures());
  return {
    type: 'FeatureCollection',
    license: 'CC0-1.0',
    source: 'Natural Earth 1:110m (Public Domain) + WGS-84 Vietnam Archipelagos',
    features,
  };
}

function buildWorldSimplifiedLegacy(ne110) {
  const groups = [
    { id: 'NAM', name: 'North America', code: 'NAM', region: 'Americas', match: (p) => p.CONTINENT === 'North America' },
    { id: 'SAM', name: 'South America', code: 'SAM', region: 'Americas', match: (p) => p.CONTINENT === 'South America' },
    { id: 'EUR', name: 'Europe', code: 'EUR', region: 'Eurasia', match: (p) => p.CONTINENT === 'Europe' && resolveCountryCode(p) !== 'RUS' },
    { id: 'AFR', name: 'Africa', code: 'AFR', region: 'Africa', match: (p) => p.CONTINENT === 'Africa' },
    { id: 'ASIA', name: 'Asia', code: 'ASIA', region: 'Eurasia', match: (p) => p.CONTINENT === 'Asia' || resolveCountryCode(p) === 'RUS' },
    { id: 'OCE', name: 'Oceania', code: 'OCE', region: 'Oceania', match: (p) => p.CONTINENT === 'Oceania' },
  ];
  const features = groups.map((g) => {
    const members = ne110.features.filter((f) => g.match(f.properties));
    const geom = dissolveFeatureGroup(members, 0.45, 1000, 0.6, 2);
    return {
      type: 'Feature',
      id: g.id,
      properties: {
        name: g.name,
        code: g.code,
        region: g.region,
      },
      geometry: geom,
    };
  });
  return {
    type: 'FeatureCollection',
    license: 'CC0-1.0',
    source: 'Natural Earth 1:110m (Public Domain)',
    features,
  };
}

function buildEurasiaSilkRoadLegacy(ne110) {
  const byCode = new Map();
  for (const f of ne110.features) {
    byCode.set(resolveCountryCode(f.properties), f);
  }
  const pick = (codes) => codes.map((c) => byCode.get(c)).filter(Boolean);

  const defs = [
    {
      id: 'europe',
      name: 'Châu Âu',
      code: 'EUR',
      region: 'Europe',
      codes: ['PRT', 'ESP', 'FRA', 'GBR', 'IRL', 'BEL', 'NLD', 'LUX', 'DEU', 'CHE', 'AUT', 'ITA', 'POL', 'CZE', 'SVK', 'HUN', 'ROU', 'BGR', 'GRC', 'SRB', 'HRV', 'BIH', 'SVN', 'ALB', 'MKD', 'MNE', 'UKR', 'BLR', 'DNK', 'NOR', 'SWE', 'FIN', 'EST', 'LVA', 'LTU', 'MDA'],
    },
    {
      id: 'mediterranean',
      name: 'Địa Trung Hải',
      code: 'MED',
      region: 'Anatolia & Levant',
      codes: ['TUR', 'SYR', 'LBN', 'ISR', 'PSE', 'JOR', 'CYP', 'GEO', 'ARM', 'AZE'],
    },
    {
      id: 'arabia',
      name: 'Ả Rập',
      code: 'ARB',
      region: 'Arabia',
      codes: ['SAU', 'YEM', 'OMN', 'ARE', 'QAT', 'KWT', 'IRQ'],
    },
    {
      id: 'persia',
      name: 'Ba Tư',
      code: 'PER',
      region: 'Persia',
      codes: ['IRN', 'AFG'],
    },
    {
      id: 'central_asia',
      name: 'Trung Á',
      code: 'CAS',
      region: 'Central Asia',
      codes: ['KAZ', 'UZB', 'TKM', 'KGZ', 'TJK'],
    },
    {
      id: 'india',
      name: 'Ấn Độ',
      code: 'IND',
      region: 'India',
      codes: ['IND', 'PAK', 'BGD', 'NPL', 'BTN', 'LKA'],
    },
    {
      id: 'china',
      name: 'Trung Hoa',
      code: 'CHN',
      region: 'China',
      codes: ['CHN', 'MNG', 'TWN', 'KOR', 'PRK'],
    },
    {
      id: 'vietnam',
      name: 'Đại Việt',
      code: 'VNM',
      region: 'Vietnam',
      codes: ['VNM'],
      embedArchipelagos: true,
    },
    {
      id: 'maritime_sea',
      name: 'Đông Nam Á Hải Đảo',
      code: 'SEA',
      region: 'Maritime SE Asia',
      codes: ['IDN', 'MYS', 'PHL', 'BRN', 'TLS'],
    },
    {
      id: 'japan',
      name: 'Nhật Bản',
      code: 'JPN',
      region: 'Japan',
      codes: ['JPN'],
    },
  ];

  const features = defs.map((d) => {
    const members = pick(d.codes);
    const geom = d.codes.length === 1
      ? simplifyPolygonGeom(members[0].geometry, 0.12, 0.01, 2)
      : dissolveFeatureGroup(members, 0.35, 1000, 0.25, 2);
    const props = {
      name: nfc(d.name),
      code: d.code,
      region: d.region,
    };
    if (d.embedArchipelagos) {
      props.archipelagos = [
        {
          archipelago: 'hoang_sa',
          name: nfc('Quần đảo Hoàng Sa'),
          nameVi: nfc('Quần đảo Hoàng Sa'),
          parentCode: 'VNM',
          sovereigntyBounds: { ...HOANG_SA_BOUNDS },
          islands: HOANG_SA_ISLANDS.map((isl) => [isl.lon, isl.lat]),
        },
        {
          archipelago: 'truong_sa',
          name: nfc('Quần đảo Trường Sa'),
          nameVi: nfc('Quần đảo Trường Sa'),
          parentCode: 'VNM',
          sovereigntyBounds: { ...TRUONG_SA_BOUNDS },
          islands: TRUONG_SA_ISLANDS.map((isl) => [isl.lon, isl.lat]),
        },
      ];
    }
    return {
      type: 'Feature',
      id: d.id,
      properties: props,
      geometry: geom,
    };
  });

  return {
    type: 'FeatureCollection',
    license: 'CC0-1.0',
    source: 'Natural Earth 1:110m (Public Domain) + WGS-84 Vietnam Archipelagos',
    features,
  };
}

function extractRiverLines(neRivers, matchNames, tol = 0.25) {
  const nameSet = new Set(matchNames.map((n) => n.toLowerCase()));
  const lines = [];
  for (const f of neRivers.features) {
    const n1 = String(f.properties?.name || '').toLowerCase();
    const n2 = String(f.properties?.name_en || '').toLowerCase();
    if (!nameSet.has(n1) && !nameSet.has(n2)) continue;
    const g = f.geometry;
    const rawLines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
    for (const line of rawLines) {
      const simp = simplifyLine(line, tol).map(([x, y]) => [roundCoord(x, 2), roundCoord(y, 2)]);
      if (simp.length >= 2) lines.push(simp);
    }
  }
  return lines;
}

function buildWorldRiversCitiesLegacy(neRivers) {
  const riverSpecs = [
    { id: 'river_nile', name: 'Sông Nile', code: 'NILE', region: 'Africa', names: ['Nile'], single: true },
    { id: 'river_tigris_euphrates', name: 'Sông Tigris & Euphrates', code: 'MESO', region: 'Middle East', names: ['Tigris', 'Euphrates'], single: false },
    { id: 'river_indus', name: 'Sông Ấn (Indus)', code: 'INDUS', region: 'South Asia', names: ['Indus'], single: true },
    { id: 'river_ganges', name: 'Sông Hằng (Ganges)', code: 'GANGES', region: 'South Asia', names: ['Ganges'], single: true },
    { id: 'river_yellow', name: 'Hoàng Hà', code: 'HUANGHE', region: 'East Asia', names: ['Huang'], single: true },
    { id: 'river_yangtze', name: 'Trường Giang (Yangtze)', code: 'YANGTZE', region: 'East Asia', names: ['Chang Jiang', 'Yangtze'], single: true },
    { id: 'river_mekong', name: 'Sông Mê Kông', code: 'MEKONG', region: 'Southeast Asia', names: ['Mekong'], single: true },
    { id: 'river_red', name: 'Sông Hồng', code: 'RED', region: 'Southeast Asia', names: ['Hong'], single: true },
    { id: 'river_danube', name: 'Sông Danube', code: 'DANUBE', region: 'Europe', names: ['Danube'], single: true },
    { id: 'river_rhine', name: 'Sông Rhine', code: 'RHINE', region: 'Europe', names: ['Rhine'], single: true },
    { id: 'river_amazon', name: 'Sông Amazon', code: 'AMAZON', region: 'South America', names: ['Amazonas'], single: true },
    { id: 'river_mississippi', name: 'Sông Mississippi', code: 'MISS', region: 'North America', names: ['Mississippi'], single: true },
  ];

  const features = [];
  for (const r of riverSpecs) {
    const lines = extractRiverLines(neRivers, r.names, 0.22);
    if (lines.length === 0) throw new Error(`Could not extract river ${r.id}`);
    // Pick longest segment for single LineString rivers, or MultiLineString when multiple
    let geometry;
    if (r.single) {
      lines.sort((a, b) => b.length - a.length);
      geometry = { type: 'LineString', coordinates: lines[0] };
    } else {
      geometry = { type: 'MultiLineString', coordinates: lines };
    }
    features.push({
      type: 'Feature',
      id: r.id,
      properties: {
        name: nfc(r.name),
        code: r.code,
        region: r.region,
        layer: 'river',
      },
      geometry,
    });
  }

  const cities = [
    { id: 'city_hanoi', name: 'Hà Nội', code: 'HAN', region: 'Southeast Asia', coords: [105.8542, 21.0285] },
    { id: 'city_hcm', name: 'TP. Hồ Chí Minh', code: 'SGN', region: 'Southeast Asia', coords: [106.6297, 10.8231] },
    { id: 'city_changan', name: 'Trường An (Tây An)', code: 'XIAN', region: 'East Asia', coords: [108.9398, 34.3416] },
    { id: 'city_beijing', name: 'Bắc Kinh', code: 'BJS', region: 'East Asia', coords: [116.4074, 39.9042] },
    { id: 'city_tokyo', name: 'Tokyo', code: 'TYO', region: 'East Asia', coords: [139.6917, 35.6895] },
    { id: 'city_samarkand', name: 'Samarkand', code: 'SKD', region: 'Central Asia', coords: [66.9597, 39.6542] },
    { id: 'city_baghdad', name: 'Baghdad', code: 'BGW', region: 'Middle East', coords: [44.3661, 33.3152] },
    { id: 'city_cairo', name: 'Cairo', code: 'CAI', region: 'Africa', coords: [31.2357, 30.0444] },
    { id: 'city_alexandria', name: 'Alexandria', code: 'ALY', region: 'Africa', coords: [29.9187, 31.2001] },
    { id: 'city_athens', name: 'Athens', code: 'ATH', region: 'Europe', coords: [23.7275, 37.9838] },
    { id: 'city_rome', name: 'Rome', code: 'ROM', region: 'Europe', coords: [12.4964, 41.9028] },
    { id: 'city_istanbul', name: 'Constantinople', code: 'IST', region: 'Europe', coords: [28.9784, 41.0082] },
    { id: 'city_paris', name: 'Paris', code: 'PAR', region: 'Europe', coords: [2.3522, 48.8566] },
    { id: 'city_london', name: 'London', code: 'LON', region: 'Europe', coords: [-0.1276, 51.5072] },
    { id: 'city_newyork', name: 'New York', code: 'NYC', region: 'North America', coords: [-74.006, 40.7128] },
    { id: 'city_sanfrancisco', name: 'San Francisco', code: 'SFO', region: 'North America', coords: [-122.4194, 37.7749] },
    { id: 'city_rio', name: 'Rio de Janeiro', code: 'RIO', region: 'South America', coords: [-43.1729, -22.9068] },
    { id: 'city_sydney', name: 'Sydney', code: 'SYD', region: 'Oceania', coords: [151.2093, -33.8688] },
  ];
  for (const c of cities) {
    features.push({
      type: 'Feature',
      id: c.id,
      properties: {
        name: nfc(c.name),
        code: c.code,
        region: c.region,
        layer: 'city',
      },
      geometry: { type: 'Point', coordinates: c.coords },
    });
  }

  return {
    type: 'FeatureCollection',
    license: 'CC0-1.0',
    source: 'Natural Earth 1:50m Rivers (Public Domain)',
    features,
  };
}

async function writeJsonLf(filePath, obj) {
  const json = `${JSON.stringify(obj)}\n`;
  await fs.writeFile(filePath, json, 'utf8');
  return Buffer.byteLength(json, 'utf8');
}

async function main() {
  const [ne110, ne50, ne10, ne10a1, neRivers] = await Promise.all([
    fetchNaturalEarth('ne_110m_admin_0_countries.geojson'),
    fetchNaturalEarth('ne_50m_admin_0_countries.geojson'),
    fetchNaturalEarth('ne_10m_admin_0_countries.geojson'),
    fetchNaturalEarth('ne_10m_admin_1_states_provinces.geojson'),
    fetchNaturalEarth('ne_50m_rivers_lake_centerlines.geojson'),
  ]);

  await fs.mkdir(MAPS_DIR, { recursive: true });

  // 1. world-countries-110m.topojson
  const world110FC = buildWorldCountriesFC(ne110, 0.08, 0.02);
  const world110Topo = encodeTopoJson(world110FC, {
    quantize: 10000,
    objectName: 'countries',
    metadata: {
      name: 'World Countries 1:110m (Natural Earth + Vietnam Archipelagos)',
      license: 'CC0-1.0',
      source: 'Natural Earth 1:110m Admin-0 Countries (Public Domain)',
    },
  });
  decodeTopoJson(world110Topo); // round-trip verify

  // 2. world-countries-50m.topojson
  const world50FC = buildWorldCountriesFC(ne50, 0.05, 0.01);
  const world50Topo = encodeTopoJson(world50FC, {
    quantize: 20000,
    objectName: 'countries',
    metadata: {
      name: 'World Countries 1:50m (Natural Earth + Vietnam Archipelagos)',
      license: 'CC0-1.0',
      source: 'Natural Earth 1:50m Admin-0 Countries (Public Domain)',
    },
  });
  decodeTopoJson(world50Topo); // round-trip verify

  // 3. vietnam-sovereignty-hd.topojson + legacy vietnam-regions-provinces.geojson
  const { vietnamHdFC, vietnamLegacyFC } = buildVietnamSovereigntyDatasets(ne10, ne10a1);
  const vietnamHdTopo = encodeTopoJson(vietnamHdFC, {
    quantize: 20000,
    objectName: 'vietnam',
    metadata: {
      name: nfc('Bản đồ Chủ quyền Việt Nam HD (Đất liền, 63 Tỉnh thành, Đảo ven bờ, Hoàng Sa & Trường Sa)'),
      license: 'CC0-1.0',
      source: 'Natural Earth 1:10m Admin-0/Admin-1 (Public Domain) + WGS-84 Vietnam Archipelagos',
    },
  });
  decodeTopoJson(vietnamHdTopo); // round-trip verify

  // 4. Upgraded legacy GeoJSON files
  const tier1Legacy = buildWorldTier1Legacy(ne110);
  const worldSimpLegacy = buildWorldSimplifiedLegacy(ne110);
  const eurasiaLegacy = buildEurasiaSilkRoadLegacy(ne110);
  const riversCitiesLegacy = buildWorldRiversCitiesLegacy(neRivers);

  const outputs = [
    ['world-countries-110m.topojson', world110Topo],
    ['world-countries-50m.topojson', world50Topo],
    ['vietnam-sovereignty-hd.topojson', vietnamHdTopo],
    ['vietnam-regions-provinces.geojson', vietnamLegacyFC],
    ['world-countries-tier1.geojson', tier1Legacy],
    ['world-simplified.geojson', worldSimpLegacy],
    ['eurasia-silk-road.geojson', eurasiaLegacy],
    ['world-rivers-cities.geojson', riversCitiesLegacy],
  ];

  let totalBytes = 0;
  for (const [filename, payload] of outputs) {
    const outPath = path.join(MAPS_DIR, filename);
    const bytes = await writeJsonLf(outPath, payload);
    totalBytes += bytes;
    const count = payload.type === 'Topology'
      ? decodeTopoJson(payload).features.length
      : payload.features.length;
    console.log(`[atlas] Wrote ${filename.padEnd(36)} ${(bytes / 1024).toFixed(1).padStart(6)} KB  (${count} features)`);
  }

  console.log(`[atlas] Total assets/maps/ size: ${(totalBytes / 1024).toFixed(1)} KB (${totalBytes} B)`);
  if (totalBytes >= MAX_MAPS_DIR_BYTES) {
    throw new Error(`assets/maps/ total size ${totalBytes} B exceeds 1.0 MB (${MAX_MAPS_DIR_BYTES} B) budget!`);
  }

  // Regenerate and verify assets/manifest.json
  const manifest = await generateAssetManifest(REPO_ROOT, { write: true });
  const disk = await verifyAssetManifestDisk(REPO_ROOT);
  if (!disk.valid) {
    throw new Error(`Manifest disk verification failed: ${JSON.stringify(disk)}`);
  }
  console.log(`[atlas] Regenerated assets/manifest.json (${manifest.assets.length} verified SHA-256 assets)`);
}

main().catch((err) => {
  console.error('[atlas] ERROR:', err);
  process.exit(1);
});
