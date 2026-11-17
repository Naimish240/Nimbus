import type {
  WrfDailyLocation,
  WrfJob,
  WrfLimits,
  WrfPlanDomain,
  WrfProjection,
  WrfRun,
  WrfSeed,
  WrfSubmit,
} from "@/lib/api-types";
import type { DailyOptions } from "@/lib/api";

/** "run": plan a one-off run. "daily": set the standing daily run (no cycle, name = prefix). */
export type WrfFlowMode = "run" | "daily";

/** `WrfDraft.cycle` value meaning "the newest cycle available when the run is submitted". */
export const LATEST = "latest";

/** The settings of a run being planned in the WRF panel. */
export interface WrfDraft {
  mode: WrfFlowMode;
  lat: number;
  lon: number;
  /** The grid the owner wants (m); the server adds coarser domains around it. */
  targetDxM: number;
  /** Side of that grid's area, km. */
  sizeKm: number;
  hours: number;
  /** ISO time of the cycle the run starts from, or LATEST */
  cycle: string;
  physics: "CONUS" | "tropical";
  /** Optional run name (or, for the daily run, its name prefix). */
  name: string;
  projection: WrfProjection;
  seed: WrfSeed;
}

/** The API accepts seed_model "ifs"; the seed pickers enable it. */
export const IFS_SEED_ENABLED = true;

export const SEED_CHOICES: { id: WrfSeed; label: string; enabled: boolean }[] = [
  { id: "gfs", label: "GFS 0.25°", enabled: true },
  { id: "ifs", label: "IFS 0.25°", enabled: IFS_SEED_ENABLED },
];

export const PROJECTION_CHOICES: { id: WrfProjection; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Picked from the latitude of the centre." },
  { id: "lambert", label: "Lambert", hint: "Best in the mid-latitudes." },
  { id: "mercator", label: "Mercator", hint: "Best in the tropics (within 60° of the equator)." },
  { id: "polar", label: "Polar", hint: "Best at high latitudes (beyond 30°)." },
];

export const projectionHint = (p: WrfProjection) =>
  PROJECTION_CHOICES.find((c) => c.id === p)?.hint ?? "";

/** 3, 6, ... max_hours: the run lengths a run may have. */
export function hourChoices(limits: WrfLimits): number[] {
  return Array.from(
    { length: Math.floor(limits.max_hours / limits.interval_hours) },
    (_, i) => (i + 1) * limits.interval_hours,
  );
}

/** What to call a run: its name, else a short id. */
export const runName = (r: { id: string; name?: string | null }): string =>
  r.name?.trim() || `Run ${r.id.slice(0, 6)}`;

/** "100 × 100 km around 28.61°N, 77.21°E" pieces for a run. */
export function runAreaKm(r: Pick<WrfJob, "grid_dx_m" | "e_we" | "e_sn">): string | null {
  if (!r.grid_dx_m || !r.e_we || !r.e_sn) return null;
  const w = Math.round((r.grid_dx_m * r.e_we) / 1000);
  const h = Math.round((r.grid_dx_m * r.e_sn) / 1000);
  return `${w} × ${h} km`;
}

export const fmtLatLon = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;

/** Compact "in 3 h" / "5 min ago" text for an ISO time relative to now. Null when unknown. */
export function relativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  const diff = t - now;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const text =
    abs < 45_000
      ? "now"
      : m < 60
        ? `${m} min`
        : m < 48 * 60
          ? `${Math.round(m / 60)} h`
          : `${Math.round(m / 1440)} d`;
  if (text === "now") return "just now";
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** An ISO time in the viewer's timezone, short. */
export function localTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const PHYSICS_CHOICES: { id: WrfDraft["physics"]; label: string }[] = [
  { id: "CONUS", label: "CONUS (mid-latitudes)" },
  { id: "tropical", label: "Tropical" },
];
/** A cycle is published about four hours (GFS) or eight hours (IFS) after its nominal time. */
const PUBLISH_DELAY_H: Record<WrfSeed, number> = { gfs: 5, ifs: 9 };
const SEED_NAME: Record<WrfSeed, string> = { gfs: "GFS", ifs: "IFS" };
export const seedName = (seed: WrfSeed) => SEED_NAME[seed];

/** Cycles (00/06/12/18 UTC) of the seed that are already published and still on its server,
 *  newest first. */
export function recentCycles(
  limits: WrfLimits,
  now: Date = new Date(),
  seed: WrfSeed = "gfs",
): string[] {
  const out: string[] = [];
  const newest = new Date(now.getTime() - PUBLISH_DELAY_H[seed] * 3_600_000);
  newest.setUTCMinutes(0, 0, 0);
  newest.setUTCHours(Math.floor(newest.getUTCHours() / 6) * 6);
  const days = limits.max_age_days_by_seed?.[seed] ?? limits.max_age_days;
  const oldest = now.getTime() - (days - 1) * 86_400_000;
  for (let t = newest.getTime(); t >= oldest; t -= 6 * 3_600_000)
    out.push(new Date(t).toISOString());
  return out;
}

/** Spacings offered when the server does not list any. */
const FALLBACK_TARGETS_M = [1500, 2000, 3000, 4000, 5000, 6000, 9000, 12000, 18000, 27000];
const FALLBACK_SIZE_KM: [number, number] = [30, 1500];

export const targetDxChoices = (limits: WrfLimits): number[] =>
  limits.target_dx_m?.length ? limits.target_dx_m : FALLBACK_TARGETS_M;

export const sizeRangeKm = (limits: WrfLimits): [number, number] =>
  limits.target_size_km ?? FALLBACK_SIZE_KM;

/** "2 km", "1.5 km". */
export const fmtDx = (dxM: number): string => `${+(dxM / 1000).toFixed(1)} km`;
export const fmtSize = (km: number): string => `${Math.round(km)} km`;

/** The three quick choices of "How detailed". */
export const PRESETS: { id: string; label: string; dxM: number; sizeKm: number }[] = [
  { id: "quick", label: "Quick look", dxM: 12000, sizeKm: 600 },
  { id: "regional", label: "Regional", dxM: 6000, sizeKm: 300 },
  { id: "local", label: "Local detail", dxM: 2000, sizeKm: 120 },
];

/** A sensible area for a spacing: about 50-60 grid points across. */
const SIZE_BY_DX_M: Record<number, number> = {
  1500: 90,
  2000: 120,
  3000: 150,
  4000: 200,
  5000: 250,
  6000: 300,
  9000: 450,
  12000: 600,
  18000: 900,
  27000: 1350,
};
export function suggestedSizeKm(dxM: number, limits?: WrfLimits): number {
  const [lo, hi] = limits ? sizeRangeKm(limits) : FALLBACK_SIZE_KM;
  const v = SIZE_BY_DX_M[dxM] ?? Math.round((dxM / 1000) * 55);
  return Math.min(hi, Math.max(lo, v));
}

/** Which preset the draft's target matches exactly, else "custom". */
export function presetOf(d: Pick<WrfDraft, "targetDxM" | "sizeKm">): string {
  return PRESETS.find((p) => p.dxM === d.targetDxM && p.sizeKm === d.sizeKm)?.id ?? "custom";
}

/** The draft with a preset's spacing and area. */
export function applyPreset(d: WrfDraft, id: string): WrfDraft {
  const p = PRESETS.find((x) => x.id === id);
  return p ? { ...d, targetDxM: p.dxM, sizeKm: p.sizeKm } : d;
}

/** Another spacing: the area follows with a sensible default for it. */
export function withTargetDx(d: WrfDraft, dxM: number, limits?: WrfLimits): WrfDraft {
  return { ...d, targetDxM: dxM, sizeKm: suggestedSizeKm(dxM, limits) };
}

export function defaultDraft(
  lat: number,
  lon: number,
  limits: WrfLimits,
  _now = new Date(),
  mode: WrfFlowMode = "run",
): WrfDraft {
  const t = limits.default_target ?? { dx_m: 2000, size_km: 120 };
  return {
    mode,
    lat,
    lon,
    targetDxM: t.dx_m,
    sizeKm: t.size_km,
    hours: Math.min(12, limits.max_hours),
    cycle: LATEST,
    physics: Math.abs(lat) < 25 ? "tropical" : "CONUS",
    name: "",
    projection: "auto",
    seed: "gfs",
  };
}

/** The ISO start time a draft means now: its cycle, or the newest one available. */
export function resolveCycle(
  d: Pick<WrfDraft, "cycle" | "seed">,
  limits: WrfLimits,
  now = new Date(),
) {
  if (d.cycle !== LATEST) return d.cycle;
  return recentCycles(limits, now, d.seed)[0] ?? now.toISOString();
}

/** Side of the area the owner asked for. The map and the first frame use it before a plan exists. */
export const extentKm = (d: Pick<WrfDraft, "sizeKm">) => d.sizeKm;

export function toSubmit(d: WrfDraft, limits: WrfLimits, now = new Date()): WrfSubmit {
  const start = new Date(resolveCycle(d, limits, now));
  const end = new Date(start.getTime() + d.hours * 3_600_000);
  return {
    ...(d.name.trim() ? { name: d.name.trim() } : {}),
    projection: d.projection,
    seed_model: d.seed,
    physics_suite: d.physics,
    center_lat: Number(d.lat.toFixed(3)),
    center_lon: Number(d.lon.toFixed(3)),
    target_dx_m: d.targetDxM,
    target_size_km: d.sizeKm,
    start_time: start.toISOString(),
    end_time: end.toISOString(),
  };
}

/** The body options of POST /wrf/daily/location for a draft. */
export function toDailyOptions(d: WrfDraft): DailyOptions {
  return {
    hours: d.hours,
    projection: d.projection,
    seed_model: d.seed,
    target_dx_m: d.targetDxM,
    target_size_km: d.sizeKm,
    ...(d.name.trim() ? { name_prefix: d.name.trim() } : {}),
  };
}

/** The levels of a plan as text: "18 km · 1080 km → 6 km · 360 km → 2 km · 120 km". */
export function chainText(domains: Pick<WrfPlanDomain, "dx_m" | "size_km">[]): string {
  return domains.map((d) => `${fmtDx(d.dx_m)} · ${fmtSize(d.size_km)}`).join(" → ");
}

/** Same, with the finest level marked as the owner's own: "... → 2 km · 120 km (yours)". */
export function chainTextYours(domains: Pick<WrfPlanDomain, "dx_m" | "size_km">[]): string {
  return domains.length ? `${chainText(domains)} (yours)` : "";
}

/** "13:40" in the viewer's timezone (or `timeZone`), 24 h. */
export function clockTime(ms: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(ms));
}

/** "ready about 13:40", or, when runs are ahead, that it comes after the queue. */
export function readyText(minutes: number, now: number, ahead = 0, timeZone?: string): string {
  const m = Math.max(1, Math.round(minutes));
  if (ahead > 0) {
    return `after the queue (${ahead} run${ahead === 1 ? "" : "s"} ahead), then about ${m} min`;
  }
  return `ready about ${clockTime(now + m * 60_000, timeZone)}`;
}

/** "about 45 min" / "about 1 h 20 min". */
export function durationText(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `about ${h} h${r ? ` ${r} min` : ""}`;
}

type Bbox = [number, number, number, number];

/** Width in km of a [w, s, e, n] box. */
export function bboxWidthKm(b: Bbox): number {
  const mid = (b[1] + b[3]) / 2;
  return (b[2] - b[0]) * 111.32 * Math.cos((mid * Math.PI) / 180);
}

const round10 = (x: number) => Math.round(x / 10) * 10;
const round100 = (x: number) => Math.round(x / 100) * 100;

/** A run's levels (outermost first) as spacing and side, from the server's `levels` when it has
 *  them, else from the target fields or the outermost grid. Null when nothing is known. */
export function runLevels(
  r: Pick<WrfJob, "grid_dx_m" | "e_we" | "target_dx_m" | "target_size_km"> & {
    levels?: WrfRun["levels"];
  },
): { dx_m: number; size_km: number }[] | null {
  if (r.levels?.length) {
    return r.levels.map((l) => ({
      dx_m: l.dx_m ? round100(l.dx_m) : (r.grid_dx_m ?? 0),
      size_km: round10(bboxWidthKm(l.bbox)),
    }));
  }
  if (r.target_dx_m) return [{ dx_m: r.target_dx_m, size_km: r.target_size_km ?? 0 }];
  if (r.grid_dx_m && r.e_we)
    return [{ dx_m: r.grid_dx_m, size_km: round10((r.grid_dx_m * (r.e_we - 1)) / 1000) }];
  return null;
}

export function runChainText(r: Parameters<typeof runLevels>[0]): string | null {
  const lv = runLevels(r);
  if (!lv) return null;
  return lv
    .map((l) => (l.size_km ? `${fmtDx(l.dx_m)} · ${fmtSize(l.size_km)}` : fmtDx(l.dx_m)))
    .join(" → ");
}

const nearest = (v: number, choices: number[]) =>
  choices.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best), choices[0] ?? v);

/** The draft that repeats a run ("Run again" / "Make this daily"): the same place, grid, seed,
 *  projection and length, starting from the newest cycle. */
export function draftFromRun(
  r: Pick<
    WrfJob,
    | "center_lat"
    | "center_lon"
    | "seed_model"
    | "projection"
    | "physics_suite"
    | "duration_h"
    | "grid_dx_m"
    | "e_we"
    | "target_dx_m"
    | "target_size_km"
  > & { levels?: WrfRun["levels"] },
  limits: WrfLimits,
  mode: WrfFlowMode,
  fallback: { lat: number; lon: number },
  now = new Date(),
): WrfDraft {
  const base = defaultDraft(
    r.center_lat ?? fallback.lat,
    r.center_lon ?? fallback.lon,
    limits,
    now,
    mode,
  );
  const lv = runLevels(r);
  const finest = lv?.[lv.length - 1];
  const [lo, hi] = sizeRangeKm(limits);
  const dx = finest?.dx_m ? nearest(finest.dx_m, targetDxChoices(limits)) : base.targetDxM;
  const size = finest?.size_km
    ? Math.min(hi, Math.max(lo, finest.size_km))
    : suggestedSizeKm(dx, limits);
  const seed: WrfSeed = r.seed_model === "ifs" ? "ifs" : "gfs";
  return {
    ...base,
    targetDxM: dx,
    sizeKm: size,
    seed,
    projection: r.projection ?? "auto",
    physics: r.physics_suite === "tropical" ? "tropical" : "CONUS",
    hours: r.duration_h ? Math.min(limits.max_hours, r.duration_h) : base.hours,
  };
}

/** The draft that edits the standing daily run (stored values, defaults filled in). */
export function draftFromDaily(
  loc: WrfDailyLocation | null | undefined,
  dailyHours: number | undefined,
  limits: WrfLimits,
  pinned: { lat: number; lon: number },
  now = new Date(),
): WrfDraft {
  const base = defaultDraft(
    loc?.center_lat ?? pinned.lat,
    loc?.center_lon ?? pinned.lon,
    limits,
    now,
    "daily",
  );
  const dx = loc?.target_dx_m ?? base.targetDxM;
  return {
    ...base,
    targetDxM: dx,
    sizeKm: loc?.target_size_km ?? (loc?.target_dx_m ? suggestedSizeKm(dx, limits) : base.sizeKm),
    hours: loc?.hours ?? dailyHours ?? 24,
    projection: loc?.projection ?? "auto",
    seed: loc?.seed_model ?? "gfs",
    name: loc?.name_prefix ?? "",
  };
}

/** Camera distance that frames a domain of the given side (km) with some margin. */
export const framingRange = (sideKm: number) => Math.round(sideKm * 1000 * 1.4);

/** When the daily run next starts: its cycle hour (UTC) plus the time the cycle needs to be
 *  published. ISO string. */
export function nextDailyRun(
  cycleHour: number,
  seed: WrfSeed = "gfs",
  now: Date = new Date(),
): string {
  const t = new Date(now);
  t.setUTCMinutes(0, 0, 0);
  t.setUTCHours(cycleHour + PUBLISH_DELAY_H[seed]);
  if (t.getTime() <= now.getTime()) t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString();
}

/** "12 Nov 06Z" for a cycle's ISO time. */
export const cycleLabel = (iso: string): string => `${new Date(iso).toUTCString().slice(5, 22)}Z`;
