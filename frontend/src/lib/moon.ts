// Where the moon stands and how much of it is lit: the main terms of its motion, good to about a
// degree. The same as moon_at in backend/wrf/sky_events.py.

const RAD = Math.PI / 180;

export interface MoonPosition {
  elevation: number;
  /** Degrees clockwise from north. */
  azimuth: number;
  /** Lit share of the disc, 0-1. */
  lit: number;
}

export function moonPosition(lat: number, lon: number, date: Date): MoonPosition {
  const { sin, cos, tan, atan2, asin } = Math;
  const d = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86_400_000;
  const anomaly = (134.963 + 13.064993 * d) * RAD;
  const node = (93.272 + 13.22935 * d) * RAD;
  const sunAnomaly = (357.529 + 0.98560028 * d) * RAD;
  const elong = (297.85 + 12.190749 * d) * RAD;
  const lam =
    (218.316 +
      13.176396 * d +
      6.289 * sin(anomaly) +
      1.274 * sin(2 * elong - anomaly) +
      0.658 * sin(2 * elong) -
      0.186 * sin(sunAnomaly)) *
    RAD;
  const beta = 5.128 * sin(node) * RAD;
  const sunLam = (280.459 + 0.98564736 * d + 1.915 * sin(sunAnomaly)) * RAD;
  const eps = 23.439 * RAD;
  const ra = atan2(sin(lam) * cos(eps) - tan(beta) * sin(eps), cos(lam));
  const dec = asin(sin(beta) * cos(eps) + cos(beta) * sin(eps) * sin(lam));
  const ha = ((280.46062 + 360.98564737 * d + lon) % 360) * RAD - ra;
  const la = lat * RAD;
  const el = asin(sin(la) * sin(dec) + cos(la) * cos(dec) * cos(ha));
  const az = atan2(-cos(dec) * sin(ha), sin(dec) * cos(la) - cos(dec) * cos(ha) * sin(la));
  return {
    elevation: el / RAD,
    azimuth: (az / RAD + 360) % 360,
    lit: (1 - cos(beta) * cos(lam - sunLam)) / 2,
  };
}
