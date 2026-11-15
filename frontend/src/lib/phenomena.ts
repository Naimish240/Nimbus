// Lightning and rainbow, diagnosed from a forecast volume.
//
// Neither is a model field, so both are derived: lightning from convective instability (CAPE of
// the model column), precipitation and mixed-phase cloud; a rainbow from the sun's position, rain
// on the antisolar side of the observer and sunshine on the solar side. The scores are the same
// formulas as backend/utils/pod.py, so a number means the same thing for every source.
//
// No runtime imports from "@/": this file also runs under plain node for checks.

import type { LightningPod, RainbowPod } from "./api-types";
import { solarPosition } from "./sun.ts";
import type { Volume } from "./volume";

// ── Scores (ports of backend/utils/pod.py) ───────────────────────────────────────────────

export function lightningScore(capeJkg: number, precipMmh: number, cloudsPct: number): number {
  const cape =
    capeJkg >= 2000
      ? 1
      : capeJkg >= 1000
        ? 0.75 + (capeJkg - 1000) / 4000
        : capeJkg >= 400
          ? 0.45 + (capeJkg - 400) / 2000
          : capeJkg >= 100
            ? 0.2 + (capeJkg - 100) / 1500
            : 0.05;
  const precip =
    precipMmh >= 5
      ? 1
      : precipMmh >= 1.5
        ? 0.6 + (precipMmh - 1.5) / 8.75
        : precipMmh >= 0.2
          ? 0.25 + (precipMmh - 0.2) / 3.7
          : 0.05;
  const cloud = cloudsPct >= 70 ? 1 : cloudsPct >= 40 ? (cloudsPct - 40) / 30 : 0.05;
  return Math.max(0, Math.min(100, Math.round((0.55 * cape + 0.45 * precip) * cloud * 100)));
}

export function lightningLevel(pod: number): string {
  return pod >= 75
    ? "Severe"
    : pod >= 50
      ? "High"
      : pod >= 25
        ? "Moderate"
        : pod >= 10
          ? "Low"
          : "Minimal";
}

export function rainbowScore(
  precipMmh: number,
  cloudsPct: number,
  rhPct: number,
  sunElevation: number,
): number {
  if (!(sunElevation > 0 && sunElevation <= 42)) return 0;
  const angle =
    sunElevation >= 10 && sunElevation <= 32
      ? 1
      : sunElevation < 10
        ? Math.max(0.15, sunElevation / 10)
        : Math.max(0.05, (42 - sunElevation) / 10);
  const precip =
    precipMmh >= 1 ? 1 : precipMmh >= 0.1 ? 0.5 + precipMmh / 2 : rhPct >= 85 ? 0.25 : 0.05;
  const cloud =
    cloudsPct > 92
      ? 0.05
      : cloudsPct >= 20 && cloudsPct <= 75
        ? 1
        : cloudsPct < 20
          ? Math.max(0.1, cloudsPct / 20)
          : Math.max(0.1, (92 - cloudsPct) / 17);
  return Math.max(0, Math.min(100, Math.round(angle * precip * cloud * 100)));
}

export function rainbowLevel(pod: number): string {
  return pod >= 50 ? "High" : pod >= 25 ? "Moderate" : pod >= 10 ? "Low" : "Minimal";
}

// ── CAPE of a column ─────────────────────────────────────────────────────────────────────

const G = 9.80665;
const RD = 287.04;
const CP = 1004.6;
const LV = 2.501e6;
const EPS = 0.622;

/** Saturation vapour pressure over water (hPa), Bolton 1980. */
const esat = (tC: number) => 6.112 * Math.exp((17.67 * tC) / (tC + 243.5));
/** Saturation mixing ratio (kg/kg). */
const rsat = (tC: number, pHpa: number) => {
  const e = Math.min(esat(tC), pHpa * 0.5);
  return (EPS * e) / (pHpa - e);
};

export interface ColumnSounding {
  /** Heights (m) of the levels, increasing; the first is the surface. */
  z: number[];
  /** Temperature (°C) and relative humidity (%) at those heights. */
  tC: number[];
  rh: number[];
  /** Surface pressure (hPa). */
  psfc: number;
}

/**
 * Surface-based CAPE (J/kg): lift the surface parcel dry-adiabatically until it saturates, then
 * pseudo-adiabatically, and integrate its positive buoyancy (virtual temperature) above the
 * condensation level. Pressure aloft comes from the hypsometric equation. With levels 500 m
 * apart this is an estimate, good to the class boundaries the lightning score uses.
 */
export function capeFromSounding(s: ColumnSounding): number {
  const n = s.z.length;
  if (n < 3 || !(s.psfc > 0)) return 0;

  // Environment: pressure and virtual temperature at each level.
  const p = new Array<number>(n);
  const tv = new Array<number>(n);
  p[0] = s.psfc;
  for (let k = 0; k < n; k++) {
    const tK = s.tC[k]! + 273.15;
    if (k > 0) {
      // First guess with the lower level's Tv, then one correction with the layer mean.
      const guess = p[k - 1]! * Math.exp((-G * (s.z[k]! - s.z[k - 1]!)) / (RD * tv[k - 1]!));
      const r = (Math.max(0, Math.min(100, s.rh[k]!)) / 100) * rsat(s.tC[k]!, guess);
      const tvk = tK * (1 + 0.61 * r);
      p[k] = p[k - 1]! * Math.exp((-G * (s.z[k]! - s.z[k - 1]!)) / (RD * 0.5 * (tv[k - 1]! + tvk)));
    }
    const r = (Math.max(0, Math.min(100, s.rh[k]!)) / 100) * rsat(s.tC[k]!, p[k]!);
    tv[k] = tK * (1 + 0.61 * r);
  }

  // Parcel.
  let tP = s.tC[0]! + 273.15;
  const r0 = (Math.max(1, Math.min(100, s.rh[0]!)) / 100) * rsat(s.tC[0]!, p[0]!);
  let saturated = false;
  let cape = 0;
  const DZ = 100;

  for (let k = 0; k < n - 1; k++) {
    const dzLayer = s.z[k + 1]! - s.z[k]!;
    const steps = Math.max(1, Math.round(dzLayer / DZ));
    const dz = dzLayer / steps;
    for (let i = 0; i < steps; i++) {
      const f = (i + 0.5) / steps;
      const pMid = p[k]! * Math.pow(p[k + 1]! / p[k]!, f);
      const tvEnv = tv[k]! + (tv[k + 1]! - tv[k]!) * f;

      let lapse: number;
      if (!saturated) {
        lapse = G / CP;
      } else {
        const rs = rsat(tP - 273.15, pMid);
        lapse = (G * (1 + (LV * rs) / (RD * tP))) / (CP + (LV * LV * rs * EPS) / (RD * tP * tP));
      }
      const tMid = tP - lapse * dz * 0.5;
      tP -= lapse * dz;
      if (!saturated && rsat(tP - 273.15, pMid) <= r0) saturated = true;

      if (saturated) {
        const rP = Math.min(r0, rsat(tMid - 273.15, pMid));
        const tvP = tMid * (1 + 0.61 * rP);
        const b = (G * (tvP - tvEnv)) / tvEnv;
        if (b > 0) cape += b * dz;
      }
    }
  }
  return cape;
}

// ── Reading columns ──────────────────────────────────────────────────────────────────────

interface Fields {
  lat: Float32Array;
  lon: Float32Array;
  terrain: Float32Array | null;
  t2: Float32Array | null;
  rh2: Float32Array | null;
  psfc: Float32Array | null;
  precip: Float32Array | null;
  cover: Float32Array | null;
  temp: Float32Array | null;
  rh: Float32Array | null;
  cloudWater: Float32Array | null;
  cloudIce: Float32Array | null;
  snow: Float32Array | null;
  rain: Float32Array | null;
  refl: Float32Array | null;
}

const fieldCache = new WeakMap<Volume, Fields>();

function fieldsOf(v: Volume): Fields {
  let f = fieldCache.get(v);
  if (!f) {
    const get = (name: string) => v.fields[name]?.toFloat32() ?? null;
    f = {
      lat: get("lat")!,
      lon: get("lon")!,
      terrain: get("terrain"),
      t2: get("t2"),
      rh2: get("rh2"),
      psfc: get("psfc"),
      precip: get("precip_rate"),
      cover: get("cloud_cover"),
      temp: get("temp"),
      rh: get("rh"),
      cloudWater: get("cloud_water"),
      cloudIce: get("cloud_ice"),
      snow: get("snow"),
      rain: get("rain"),
      refl: get("refl"),
    };
    fieldCache.set(v, f);
  }
  return f;
}

/** Flat index of the grid column nearest to a point, or -1 when the point is outside the grid. */
export function columnAt(v: Volume, lat: number, lon: number): number {
  const f = fieldsOf(v);
  const [w, s, e, n] = v.header.grid.bbox;
  if (lon < w || lon > e || lat < s || lat > n) return -1;
  if (v.header.grid.projection.type === "latlon") {
    const x = Math.round(((lon - w) / Math.max(1e-9, e - w)) * (v.nx - 1));
    const y = Math.round(((lat - s) / Math.max(1e-9, n - s)) * (v.ny - 1));
    return y * v.nx + x;
  }
  const cos = Math.cos((lat * Math.PI) / 180);
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < f.lat.length; i++) {
    const d = (f.lat[i]! - lat) ** 2 + ((f.lon[i]! - lon) * cos) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function soundingAt(v: Volume, f: Fields, i: number): ColumnSounding | null {
  if (!f.temp || !f.rh || !f.psfc || !f.t2 || !f.rh2) return null;
  const ground = f.terrain?.[i] ?? 0;
  const t2 = f.t2[i]!;
  const rh2 = f.rh2[i]!;
  const psfc = f.psfc[i]!;
  if (Number.isNaN(t2) || Number.isNaN(rh2) || Number.isNaN(psfc)) return null;
  const per = v.nx * v.ny;
  const z = [ground];
  const tC = [t2];
  const rh = [rh2];
  for (let k = 0; k < v.nz; k++) {
    const h = v.header.levels_m[k]!;
    if (h <= ground + 50) continue;
    const t = f.temp[k * per + i]!;
    const q = f.rh[k * per + i]!;
    if (Number.isNaN(t) || Number.isNaN(q)) continue;
    z.push(h);
    tC.push(t);
    rh.push(q);
  }
  return { z, tC, rh, psfc };
}

/** Cloud or precipitation ice counts as cloud here; 0.01 g/kg is the visible-cloud threshold. */
const CONDENSATE_G_KG = 0.01;

interface ColumnStorm {
  pod: number;
  cape: number;
  precip: number;
  cloudsPct: number;
  /** Height (m MSL) the discharge starts from: the cloudy level nearest −15 °C. */
  originM: number;
  groundM: number;
}

function stormAt(v: Volume, f: Fields, i: number): ColumnStorm {
  const per = v.nx * v.ny;
  const ground = f.terrain?.[i] ?? 0;
  const precip = f.precip?.[i] ?? 0;
  const cloudsPct = (f.cover?.[i] ?? 0) * 100;
  const none = { pod: 0, cape: 0, precip, cloudsPct, originM: ground, groundM: ground };

  // Charge separation needs cloud where it is cold enough for ice and supercooled water to
  // coexist. Without cloud at −10 °C or colder there is no thunderstorm, whatever the CAPE.
  let origin = -1;
  let originDist = Infinity;
  let coldRefl = -Infinity;
  if (f.temp) {
    for (let k = 0; k < v.nz; k++) {
      const j = k * per + i;
      const t = f.temp[j]!;
      if (Number.isNaN(t) || t > -10) continue;
      const q = (f.cloudWater?.[j] ?? 0) + (f.cloudIce?.[j] ?? 0) + (f.snow?.[j] ?? 0);
      if (!(q >= CONDENSATE_G_KG)) continue;
      const d = Math.abs(t + 15);
      if (d < originDist) {
        originDist = d;
        origin = k;
      }
      const z = f.refl?.[j];
      if (z !== undefined && z > coldRefl) coldRefl = z;
    }
  }
  if (origin < 0) return none;

  const s = soundingAt(v, f, i);
  const cape = s ? capeFromSounding(s) : 0;
  let pod = lightningScore(cape, precip, cloudsPct);
  // Radar rule of thumb: 35–40 dBZ at the −10 °C level or above precedes lightning.
  if (coldRefl >= 40) pod = Math.max(pod, 70);
  else if (coldRefl >= 35) pod = Math.max(pod, 50);
  return {
    pod,
    cape,
    precip,
    cloudsPct,
    originM: Math.max(v.header.levels_m[origin]!, ground + 1500),
    groundM: ground,
  };
}

// ── Lightning ────────────────────────────────────────────────────────────────────────────

export interface StrikeSite {
  lon: number;
  lat: number;
  /** Model terrain height and the height the bolt starts from, m MSL. */
  groundM: number;
  originM: number;
  /** Lightning score of the column, 0–100. */
  pod: number;
  /** Stable per site and time, so a bolt keeps its shape between redraws. */
  seed: number;
  /** False for a preview site that the forecast does not support. */
  forecast: boolean;
}

/** Columns at or above this score get a bolt. Same threshold the pin's score uses. */
export const STRIKE_POD = 40;
const MAX_SITES = 16;

/** Where the volume supports lightning: the highest-scoring columns, at least two cells apart. */
export function strikeSites(v: Volume): StrikeSite[] {
  const f = fieldsOf(v);
  const stride = Math.max(1, Math.ceil(Math.sqrt((v.nx * v.ny) / 12_000)));
  const found: (StrikeSite & { x: number; y: number })[] = [];
  const t = Date.parse(v.header.valid_time) / 3_600_000;
  for (let y = 0; y < v.ny; y += stride) {
    for (let x = 0; x < v.nx; x += stride) {
      const i = y * v.nx + x;
      // Cheap reject before the parcel ascent: the score cannot reach the threshold without
      // either rain or near-overcast cloud.
      if ((f.cover?.[i] ?? 0) < 0.4) continue;
      const storm = stormAt(v, f, i);
      if (storm.pod < STRIKE_POD) continue;
      found.push({
        x,
        y,
        lon: f.lon[i]!,
        lat: f.lat[i]!,
        groundM: storm.groundM,
        originM: storm.originM,
        pod: storm.pod,
        seed: (i * 2654435761 + Math.round(t) * 40503) >>> 0,
        forecast: true,
      });
    }
  }
  found.sort((a, b) => b.pod - a.pod);
  const kept: typeof found = [];
  for (const s of found) {
    if (kept.length >= MAX_SITES) break;
    if (kept.some((k) => Math.abs(k.x - s.x) <= 2 * stride && Math.abs(k.y - s.y) <= 2 * stride))
      continue;
    kept.push(s);
  }
  return kept.map(({ x: _x, y: _y, ...site }) => site);
}

/** Every column that scores a thunderstorm (at or above STRIKE_POD), for scattering strokes over
 *  the whole stormy area. Unlike `strikeSites` it keeps all of them, not the best few. */
export function stormCells(
  v: Volume,
): { lon: number; lat: number; pod: number; groundM: number; originM: number }[] {
  const f = fieldsOf(v);
  const stride = Math.max(1, Math.ceil(Math.sqrt((v.nx * v.ny) / 12_000)));
  const out: { lon: number; lat: number; pod: number; groundM: number; originM: number }[] = [];
  for (let y = 0; y < v.ny; y += stride) {
    for (let x = 0; x < v.nx; x += stride) {
      const i = y * v.nx + x;
      if ((f.cover?.[i] ?? 0) < 0.4) continue; // same cheap reject as strikeSites
      const storm = stormAt(v, f, i);
      if (storm.pod < STRIKE_POD) continue;
      out.push({
        lon: f.lon[i]!,
        lat: f.lat[i]!,
        pod: storm.pod,
        groundM: storm.groundM,
        originM: storm.originM,
      });
    }
  }
  return out;
}

/** A bolt at a point the forecast does not support, for when the user asks to see one anyway.
 *  It starts from the cloud above the point when there is one. */
export function previewSite(
  v: Volume | null,
  lat: number,
  lon: number,
  pod = 0,
  forecast = false,
): StrikeSite {
  let groundM = 0;
  let originM = 4500;
  if (v) {
    const f = fieldsOf(v);
    const i = columnAt(v, lat, lon);
    if (i >= 0) {
      groundM = f.terrain?.[i] ?? 0;
      originM = groundM + 4500;
      const per = v.nx * v.ny;
      for (let k = 0; k < v.nz; k++) {
        const j = k * per + i;
        const q = (f.cloudWater?.[j] ?? 0) + (f.cloudIce?.[j] ?? 0) + (f.snow?.[j] ?? 0);
        if (q >= CONDENSATE_G_KG && v.header.levels_m[k]! > groundM + 1000) {
          originM = v.header.levels_m[k]!;
          break;
        }
      }
    }
  }
  return {
    lat,
    lon,
    groundM,
    originM,
    pod,
    seed: (Math.round(lat * 1000) * 73856093) ^ (Math.round(lon * 1000) * 19349663),
    forecast,
  };
}

// ── Rainbow ──────────────────────────────────────────────────────────────────────────────

export interface RainbowDiagnosis {
  /** True when the forecast supports a bow for an observer at the point. */
  forecast: boolean;
  sunElevation: number;
  antisolarAzimuth: number;
  /** Distance (m) to the rain the bow would appear in, when rain was found. */
  rainDistanceM: number | null;
  /** Short reason, for the tooltip. */
  note: string;
}

const M_PER_DEG = 110_574;

function offset(lat: number, lon: number, azimuthDeg: number, distM: number): [number, number] {
  const a = (azimuthDeg * Math.PI) / 180;
  return [
    lat + (Math.cos(a) * distM) / M_PER_DEG,
    lon + (Math.sin(a) * distM) / (111_320 * Math.cos((lat * Math.PI) / 180)),
  ];
}

const RAIN_MM_H = 0.1;
const RAIN_G_KG = 0.02;

function rainingAt(v: Volume, f: Fields, i: number): boolean {
  if ((f.precip?.[i] ?? 0) >= RAIN_MM_H) return true;
  if (!f.rain) return false;
  const per = v.nx * v.ny;
  for (let k = 0; k < v.nz; k++) if (f.rain[k * per + i]! >= RAIN_G_KG) return true;
  return false;
}

/**
 * Would an observer at the point see a rainbow at `time`? A primary bow needs the sun up but no
 * higher than 42°, rain in the direction opposite the sun, and the sun not blocked by overcast
 * on its own side. Rain is searched up to 80 km out, within ±25° of the antisolar direction.
 */
export function diagnoseRainbow(
  v: Volume | null,
  lat: number,
  lon: number,
  time: Date,
): RainbowDiagnosis {
  const sun = solarPosition(lat, lon, time);
  const base = {
    sunElevation: sun.elevation,
    antisolarAzimuth: sun.antisolarAzimuth,
    rainDistanceM: null,
  };
  if (sun.elevation <= 0) return { ...base, forecast: false, note: "sun is down" };
  if (sun.elevation > 42)
    return { ...base, forecast: false, note: `sun too high (${Math.round(sun.elevation)}°)` };
  if (!v) return { ...base, forecast: false, note: "no 3D data here" };

  const f = fieldsOf(v);
  let rainDistanceM: number | null = null;
  search: for (let d = 5_000; d <= 80_000; d += 5_000) {
    for (const da of [0, -12.5, 12.5, -25, 25]) {
      const [la, lo] = offset(lat, lon, sun.antisolarAzimuth + da, d);
      const i = columnAt(v, la, lo);
      if (i >= 0 && rainingAt(v, f, i)) {
        rainDistanceM = d;
        break search;
      }
    }
  }
  if (rainDistanceM === null) {
    const here = columnAt(v, lat, lon);
    // Rain at the observer with none found beyond it still gives a bow in the nearby drops.
    if (here >= 0 && rainingAt(v, f, here)) rainDistanceM = 5_000;
    else return { ...base, forecast: false, note: "no rain opposite the sun" };
  }

  // The sun has to reach the rain: mean cloud cover from the observer toward the sun.
  let cover = 0;
  let count = 0;
  for (let d = 0; d <= 40_000; d += 10_000) {
    const [la, lo] = offset(lat, lon, sun.azimuth, d);
    const i = columnAt(v, la, lo);
    if (i < 0 || !f.cover) continue;
    cover += f.cover[i]!;
    count++;
  }
  if (count > 0 && cover / count > 0.85)
    return { ...base, rainDistanceM, forecast: false, note: "sun behind overcast" };
  return {
    ...base,
    rainDistanceM,
    forecast: true,
    note: `rain ${Math.round(rainDistanceM / 1000)} km away`,
  };
}

// ── Point scores for sources the backend does not score (WRF runs) ───────────────────────

/** Lightning and rainbow scores at a point of a volume, in the shape of the profile route's. */
export function podFromVolume(
  v: Volume,
  lat: number,
  lon: number,
): { lightning: LightningPod; rainbow: RainbowPod } | undefined {
  const f = fieldsOf(v);
  const i = columnAt(v, lat, lon);
  if (i < 0) return undefined;
  const storm = stormAt(v, f, i);
  // Outside deep cloud `stormAt` scores 0; the card still reports the column's own CAPE.
  const sounding = soundingAt(v, f, i);
  const cape = storm.cape || (sounding ? capeFromSounding(sounding) : 0);

  const sun = solarPosition(lat, lon, new Date(v.header.valid_time));
  const rh = f.rh2?.[i] ?? 0;
  const rainbow = rainbowScore(storm.precip, storm.cloudsPct, rh, sun.elevation);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    lightning: {
      pod: storm.pod,
      level: lightningLevel(storm.pod),
      cape_jkg: r1(cape),
      precip_mmh: Math.round(storm.precip * 100) / 100,
      clouds_pct: r1(storm.cloudsPct),
    },
    rainbow: {
      pod: rainbow,
      level: sun.elevation > 0 && sun.elevation <= 42 ? rainbowLevel(rainbow) : "None",
      sun_elevation_deg: Math.round(sun.elevation * 100) / 100,
      sun_azimuth_deg: Math.round(sun.azimuth * 100) / 100,
      antisolar_azimuth_deg: r1(sun.antisolarAzimuth),
      direction_label: `${Math.round(sun.antisolarAzimuth)}°`,
    },
  };
}

// ── Rainbow geometry ─────────────────────────────────────────────────────────────────────

export interface BowVertex {
  /** Metres east, north and up from the observer. */
  e: number;
  n: number;
  u: number;
  /** 0 at the inner (violet) edge of the band, 1 at the outer (red) edge. */
  t: number;
}

/**
 * Points of a rainbow as the observer sees it: every direction that makes a fixed angle with the
 * antisolar direction (a cone), at distance `rangeM`. Returns `rings` × `steps` vertices, ring by
 * ring from the inner edge; only the part above the horizon is kept (heights clamp at 0).
 *
 * `innerDeg`…`outerDeg` is the band of angles: a real primary bow is 40.6°–42.4°.
 */
export function bowVertices(
  antisolarAzimuthDeg: number,
  sunElevationDeg: number,
  rangeM: number,
  innerDeg: number,
  outerDeg: number,
  rings: number,
  steps: number,
): BowVertex[] {
  const A = (antisolarAzimuthDeg * Math.PI) / 180;
  const el = (sunElevationDeg * Math.PI) / 180;
  // Antisolar direction a (points below the horizon by the sun's elevation), u horizontal and
  // perpendicular to it, v = u × a completing the basis with v pointing up.
  const a = [Math.sin(A) * Math.cos(el), Math.cos(A) * Math.cos(el), -Math.sin(el)];
  const u = [Math.cos(A), -Math.sin(A), 0];
  const w = [Math.sin(el) * Math.sin(A), Math.sin(el) * Math.cos(A), Math.cos(el)];
  const out: BowVertex[] = [];
  for (let j = 0; j < rings; j++) {
    const t = rings > 1 ? j / (rings - 1) : 0;
    const th = ((innerDeg + (outerDeg - innerDeg) * t) * Math.PI) / 180;
    // The ring is above the horizon where sin(phi) > tan(el) / tan(th).
    const ratio = Math.tan(el) / Math.tan(th);
    const phi0 = ratio >= 1 ? Math.PI / 2 : Math.asin(Math.max(0, ratio));
    for (let s = 0; s < steps; s++) {
      const phi = phi0 + ((Math.PI - 2 * phi0) * s) / (steps - 1);
      const c = Math.cos(th);
      const sc = Math.sin(th) * Math.cos(phi);
      const ss = Math.sin(th) * Math.sin(phi);
      out.push({
        e: rangeM * (c * a[0]! + sc * u[0]! + ss * w[0]!),
        n: rangeM * (c * a[1]! + sc * u[1]! + ss * w[1]!),
        u: Math.max(0, rangeM * (c * a[2]! + sc * u[2]! + ss * w[2]!)),
        t,
      });
    }
  }
  return out;
}
