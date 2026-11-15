import type { GridPoint, ProfileResponse } from "@/lib/api-types";

export interface TooltipData {
  rain: number;
  temp: number;
  humidity: number;
  clouds: number;
  vis: number | null;
  windSpd: number;
  windDir: string;
  lightningPoD: number;
  rainbowPoD: number;
  antisolarAzimuth: number;
  rainbowDirection: string;
}

function wind(u: number, v: number) {
  return {
    windSpd: Math.round(Math.hypot(u, v) * 3.6),
    windDir: `${Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360)}°`,
  };
}

/** Tooltip numbers from the exact point profile. Missing fields stay at 0, as before. */
export function tooltipFromProfile(p: ProfileResponse): TooltipData | null {
  const s = p.surface;
  if (!s) return null;
  const w = wind(s.u10 ?? 0, s.v10 ?? 0);
  const asAz = Math.round(p.pod?.rainbow?.antisolar_azimuth_deg ?? parseInt(w.windDir, 10));
  return {
    rain: Number((s.precip ?? 0).toFixed(1)),
    temp: Number((s.t2m ?? 0).toFixed(1)),
    humidity: Math.round(s.rh ?? 0),
    clouds: Math.round(s.clouds ?? 0),
    vis: s.visibility_km === undefined ? null : Number(s.visibility_km.toFixed(1)),
    ...w,
    lightningPoD: p.pod?.lightning?.pod ?? 0,
    rainbowPoD: p.pod?.rainbow?.pod ?? 0,
    antisolarAzimuth: asAz,
    rainbowDirection: p.pod?.rainbow?.direction_label ?? `${asAz}°`,
  };
}

/** Tooltip numbers from the nearest grid point (used while no profile has loaded). */
export function tooltipFromGridPoint(g: GridPoint): TooltipData {
  const asAz = Math.round(g.antisolar_azimuth);
  return {
    rain: Number(g.precip.toFixed(1)),
    temp: Number(g.t2m.toFixed(1)),
    humidity: Math.round(g.rh),
    clouds: Math.round(g.clouds),
    vis: Number(g.visibility_km.toFixed(1)),
    ...wind(g.u10, g.v10),
    lightningPoD: g.pod_lightning,
    rainbowPoD: g.pod_rainbow,
    antisolarAzimuth: asAz,
    rainbowDirection: `${asAz}°`,
  };
}

export function sameTooltip(a: TooltipData | null, b: TooltipData | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (Object.keys(a) as (keyof TooltipData)[]).every((k) => a[k] === b[k]);
}
