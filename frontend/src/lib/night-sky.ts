// The star chart in "Stand here": where the bright stars stand for a place and time, and which of
// them someone there could see through twilight, moonlight, haze near the horizon and cloud.

import { angles, type Vec3 } from "@/lib/look";
import { moonPosition } from "@/lib/moon";
import { CONSTELLATIONS, STARS, type StarId } from "@/lib/star-catalog";
import { solarPosition } from "@/lib/sun";

const RAD = Math.PI / 180;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export interface NightSky {
  /** Directions are east, north, up. `alpha` 0-1: how plainly each can be seen. */
  stars: { dir: Vec3; mag: number; name?: string; alpha: number }[];
  lines: { from: Vec3; to: Vec3; alpha: number }[];
  names: { dir: Vec3; name: string; alpha: number }[];
  /** Mean share of the light of the stars above 15° that gets through cloud and fog, 0-1. */
  clear: number;
}

/** East, north, up direction of every star in the catalogue. The slow drift of the sky since 2000 (a
 *  third of a degree) is left out, as in the photographed stars that Cesium draws behind the chart. */
export function starDirections(lat: number, lon: number, date: Date): Map<StarId, Vec3> {
  const days = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86_400_000;
  const sidereal = ((280.46062 + 360.98564737 * days + lon) % 360) * RAD;
  const [sl, cl] = [Math.sin(lat * RAD), Math.cos(lat * RAD)];
  const [st, ct] = [Math.sin(sidereal), Math.cos(sidereal)];
  const out = new Map<StarId, Vec3>();
  for (const id of Object.keys(STARS) as StarId[]) {
    const [ra, dec] = STARS[id];
    const [a, d] = [ra * 15 * RAD, dec * RAD];
    const [x, y, z] = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
    const south = x * ct + y * st; // towards the meridian on the equator
    out.set(id, [y * ct - x * st, z * cl - south * sl, z * sl + south * cl]);
  }
  return out;
}

/** The faintest magnitude the eye picks out overhead, from the sun's and moon's heights (degrees)
 *  and the lit share of the moon. No lights of towns: the forecast knows nothing of them. */
export function faintestMagnitude(sunEl: number, moonEl: number, moonLit: number): number {
  const steps = [
    [-3, -3],
    [-6, 0.5],
    [-9, 2.5],
    [-12, 4.2],
    [-15, 5.4],
    [-18, 6],
  ] as const;
  let dark = -3;
  if (sunEl <= -18) dark = 6;
  else
    for (let i = 1; i < steps.length; i++) {
      const [a, ma] = steps[i - 1]!;
      const [b, mb] = steps[i]!;
      if (sunEl <= a && sunEl >= b) dark = ma + ((mb - ma) * (a - sunEl)) / (a - b);
    }
  return dark - 2 * moonLit * Math.sqrt(Math.max(0, Math.sin(moonEl * RAD)));
}

/** Haze near the horizon, in magnitudes: 0.25 per thickness of the atmosphere beyond the first. */
const haze = (el: number) =>
  0.25 * (1 / (Math.sin(Math.max(el, 0) * RAD) + 0.025 * Math.exp(-11 * Math.sin(el * RAD))) - 1);

/** What a share of light getting through cloud leaves to see: nothing below a quarter or so. */
export const seenThrough = (transmission: number) => clamp01((transmission - 0.25) / 0.5);

/**
 * The chart, or null while it is too light for any star. `transmission` says how much of the light
 * from a direction gets through cloud, rain and fog.
 */
export function nightSky(
  lat: number,
  lon: number,
  date: Date,
  transmission: (dir: Vec3) => number,
): NightSky | null {
  const sun = solarPosition(lat, lon, date);
  if (sun.elevation > -3) return null;
  const moon = moonPosition(lat, lon, date);
  const limit = faintestMagnitude(sun.elevation, moon.elevation, moon.lit);
  const dirs = starDirections(lat, lon, date);
  const alpha = new Map<StarId, number>();
  const stars: NightSky["stars"] = [];
  let through = 0;
  let high = 0;
  for (const [id, dir] of dirs) {
    const [, , mag, name] = STARS[id] as readonly [number, number, number, string?];
    const el = angles(dir).elevation;
    if (el <= 0) {
      alpha.set(id, 0);
      continue;
    }
    const t = transmission(dir);
    if (el > 15) {
      through += t;
      high++;
    }
    const a = clamp01(limit - mag - haze(el) + 0.5) * seenThrough(t);
    alpha.set(id, a);
    if (a > 0.02) stars.push({ dir, mag, alpha: a, ...(name ? { name } : {}) });
  }
  const lines: NightSky["lines"] = [];
  const names: NightSky["names"] = [];
  for (const c of CONSTELLATIONS) {
    for (const chain of c.lines)
      for (let i = 1; i < chain.length; i++) {
        const a = Math.min(alpha.get(chain[i - 1]!)!, alpha.get(chain[i]!)!);
        if (a > 0.02)
          lines.push({ from: dirs.get(chain[i - 1]!)!, to: dirs.get(chain[i]!)!, alpha: a });
      }
    const ids = [...new Set(c.lines.flat())];
    const a = ids.reduce((s, id) => s + alpha.get(id)!, 0) / ids.length;
    if (a < 0.4) continue;
    const m = [0, 1, 2].map((k) => ids.reduce((s, id) => s + dirs.get(id)![k]!, 0));
    const n = Math.hypot(...m);
    names.push({ dir: m.map((x) => x / n) as Vec3, name: c.name, alpha: a });
  }
  return { stars, lines, names, clear: high ? through / high : 1 };
}
