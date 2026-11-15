import type { ProfileResponse } from "@/lib/api-types";

/** Numbers shown in the focal-pin tooltip. `null` means the forecast does not provide the value. */
export interface TooltipData {
  rain: number | null;
  temp: number | null;
  humidity: number | null;
  clouds: number | null;
  vis: number | null;
  windSpd: number | null;
  windDir: string | null;
  /** null when the profile has no scores (point outside the data) */
  lightningPoD: number | null;
  rainbowPoD: number | null;
  antisolarAzimuth: number;
  rainbowDirection: string;
}

const round1 = (n: number | undefined) => (n === undefined ? null : Number(n.toFixed(1)));

export function tooltipFromProfile(p: ProfileResponse): TooltipData | null {
  const s = p.surface;
  if (!s) return null;
  const hasWind = s.u10 !== undefined && s.v10 !== undefined;
  const asAz = Math.round(p.pod?.rainbow?.antisolar_azimuth_deg ?? 0);
  return {
    rain: round1(s.precip),
    temp: round1(s.t2m),
    humidity: s.rh === undefined ? null : Math.round(s.rh),
    clouds: s.clouds === undefined ? null : Math.round(s.clouds),
    vis: round1(s.visibility_km),
    windSpd: hasWind ? Math.round(Math.hypot(s.u10!, s.v10!) * 3.6) : null,
    windDir: hasWind
      ? `${Math.round(((Math.atan2(-s.u10!, -s.v10!) * 180) / Math.PI + 360) % 360)}°`
      : null,
    lightningPoD: p.pod ? p.pod.lightning.pod : null,
    rainbowPoD: p.pod ? p.pod.rainbow.pod : null,
    antisolarAzimuth: asAz,
    rainbowDirection: p.pod?.rainbow?.direction_label ?? `${asAz}°`,
  };
}

/** A value with its unit, or "--" when the forecast has none. */
export function fmt(value: number | string | null, unit = ""): string {
  return value === null ? "--" : `${value}${unit}`;
}
