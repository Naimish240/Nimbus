import type { WrfJob, WrfLimits, WrfProjection, WrfSeed, WrfSubmit } from "@/lib/api-types";

/** The settings of a run being planned in the WRF panel. */
export interface WrfDraft {
  lat: number;
  lon: number;
  dxKm: number;
  points: number;
  hours: number;
  /** ISO time of the GFS cycle the run starts from */
  cycle: string;
  physics: "CONUS" | "tropical";
  /** Optional run name (shown in lists and on forecast badges). */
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

export const DX_CHOICES_KM = [3, 5, 9, 12, 15, 27];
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

/** Largest grid side allowed: the per-side limit, and the total-points limit. */
export function maxSide(limits: WrfLimits): number {
  return Math.min(limits.points_per_side[1], Math.floor(Math.sqrt(limits.max_points)));
}

export function dxChoices(limits: WrfLimits): number[] {
  return DX_CHOICES_KM.filter((d) => d * 1000 >= limits.dx_m[0] && d * 1000 <= limits.dx_m[1]);
}

export function defaultDraft(
  lat: number,
  lon: number,
  limits: WrfLimits,
  now = new Date(),
): WrfDraft {
  return {
    lat,
    lon,
    dxKm: 9,
    points: Math.min(100, maxSide(limits)),
    hours: Math.min(6, limits.max_hours),
    cycle: recentCycles(limits, now, "gfs")[0] ?? now.toISOString(),
    physics: Math.abs(lat) < 25 ? "tropical" : "CONUS",
    name: "",
    projection: "auto",
    seed: "gfs",
  };
}

/** Side of the domain in km. */
export const extentKm = (d: WrfDraft) => d.dxKm * d.points;

export function toSubmit(d: WrfDraft): WrfSubmit {
  const start = new Date(d.cycle);
  const end = new Date(start.getTime() + d.hours * 3_600_000);
  return {
    ...(d.name.trim() ? { name: d.name.trim() } : {}),
    projection: d.projection,
    seed_model: d.seed,
    physics_suite: d.physics,
    center_lat: Number(d.lat.toFixed(3)),
    center_lon: Number(d.lon.toFixed(3)),
    grid_dx_m: d.dxKm * 1000,
    e_we: d.points,
    e_sn: d.points,
    start_time: start.toISOString(),
    end_time: end.toISOString(),
  };
}

/** Camera distance that frames a domain of the given side (km) with some margin. */
export const framingRange = (sideKm: number) => Math.round(sideKm * 1000 * 1.4);
