import type { WrfLimits, WrfSubmit } from "@/lib/api-types";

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
  label: string;
}

export const DX_CHOICES_KM = [3, 5, 9, 12, 15, 27];
export const PHYSICS_CHOICES: { id: WrfDraft["physics"]; label: string }[] = [
  { id: "CONUS", label: "CONUS (mid-latitudes)" },
  { id: "tropical", label: "Tropical" },
];
/** A cycle is published about four hours after its nominal time. */
const PUBLISH_DELAY_H = 5;

/** GFS cycles (00/06/12/18 UTC) that are already published and still on NOMADS, newest first. */
export function recentCycles(limits: WrfLimits, now: Date = new Date()): string[] {
  const out: string[] = [];
  const newest = new Date(now.getTime() - PUBLISH_DELAY_H * 3_600_000);
  newest.setUTCMinutes(0, 0, 0);
  newest.setUTCHours(Math.floor(newest.getUTCHours() / 6) * 6);
  const oldest = now.getTime() - (limits.max_age_days - 1) * 86_400_000;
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
    cycle: recentCycles(limits, now)[0] ?? now.toISOString(),
    physics: Math.abs(lat) < 25 ? "tropical" : "CONUS",
    label: "",
  };
}

/** Side of the domain in km. */
export const extentKm = (d: WrfDraft) => d.dxKm * d.points;

export function toSubmit(d: WrfDraft): WrfSubmit {
  const start = new Date(d.cycle);
  const end = new Date(start.getTime() + d.hours * 3_600_000);
  return {
    ...(d.label.trim() ? { label: d.label.trim() } : {}),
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
