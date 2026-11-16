import type { PointHour } from "@/lib/api-types";

/** What a weather app shows for an hour: a condition word and an icon key. */
export type ConditionKey =
  | "clear"
  | "mostly-clear"
  | "partly-cloudy"
  | "mostly-cloudy"
  | "overcast"
  | "fog"
  | "haze"
  | "drizzle"
  | "rain"
  | "heavy-rain"
  | "snow"
  | "thunder";

export interface Condition {
  key: ConditionKey;
  text: string;
  night: boolean;
}

/** Sun elevation in degrees (NOAA approximation, good to ~0.5 deg). */
export function sunElevation(timeMs: number, lat: number, lon: number): number {
  const d = new Date(timeMs);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const doy = Math.floor((timeMs - start) / 86_400_000);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const g = ((2 * Math.PI) / 365) * (doy + (hour - 12) / 24);
  const decl =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);
  const eqt =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g));
  const solarMin = hour * 60 + eqt + 4 * lon;
  const ha = ((solarMin / 4 - 180) * Math.PI) / 180;
  const phi = (lat * Math.PI) / 180;
  const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  return 90 - (Math.acos(Math.max(-1, Math.min(1, cosZ))) * 180) / Math.PI;
}

/** The condition of one hour, from what the models give (no "weather code" is forecast, so it
 *  is diagnosed like most apps do: precipitation first, then visibility, then cloud cover). */
export function conditionOf(h: PointHour, lat: number, lon: number): Condition {
  const night = sunElevation(Date.parse(h.time), lat, lon) < -0.833;
  const p = h.precip ?? 0;
  const t = h.t2 ?? 10;
  const cloud = h.cloud ?? 0;
  const vis = h.vis ?? 50_000;
  const rh = h.rh2 ?? 50;
  const cape = h.cape ?? 0;
  const c = (key: ConditionKey, text: string): Condition => ({ key, text, night });

  if (p >= 0.1) {
    if (cape >= 800 && p >= 1) return c("thunder", "Thunderstorms");
    if (t <= 1) return c("snow", p >= 2 ? "Heavy snow" : "Snow");
    if (p >= 4) return c("heavy-rain", "Heavy rain");
    if (p < 0.5) return c("drizzle", "Light rain");
    return c("rain", "Rain");
  }
  if (vis < 1000) return rh >= 85 ? c("fog", "Fog") : c("haze", "Haze");
  if (vis < 5000) return rh >= 85 ? c("fog", "Mist") : c("haze", "Haze");
  if (cloud < 15) return c("clear", night ? "Clear" : "Sunny");
  if (cloud < 40) return c("mostly-clear", night ? "Mostly clear" : "Mostly sunny");
  if (cloud < 70) return c("partly-cloudy", "Partly cloudy");
  if (cloud < 90) return c("mostly-cloudy", "Mostly cloudy");
  return c("overcast", "Overcast");
}

/** Apparent temperature (heat index above 27 degC, wind chill below 10 degC), degC. */
export function feelsLike(t: number, rh: number, windMs: number): number {
  if (t >= 27 && rh >= 40) {
    const f = (t * 9) / 5 + 32;
    const hi =
      -42.379 +
      2.04901523 * f +
      10.14333127 * rh -
      0.22475541 * f * rh -
      0.00683783 * f * f -
      0.05481717 * rh * rh +
      0.00122874 * f * f * rh +
      0.00085282 * f * rh * rh -
      0.00000199 * f * f * rh * rh;
    return ((hi - 32) * 5) / 9;
  }
  const kmh = windMs * 3.6;
  if (t <= 10 && kmh > 4.8) {
    const v = Math.pow(kmh, 0.16);
    return 13.12 + 0.6215 * t - 11.37 * v + 0.3965 * t * v;
  }
  return t;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

export interface DaySummary {
  /** Local calendar day key, YYYY-MM-DD. */
  day: string;
  label: string;
  hi: number | null;
  lo: number | null;
  /** Total precipitation, mm (sum of hourly rates over the hours covered). */
  precip: number;
  maxWind: number | null;
  /** The condition shown for the day: the most significant daytime one. */
  condition: Condition;
  hours: number;
}

const SEVERITY: ConditionKey[] = [
  "clear",
  "mostly-clear",
  "partly-cloudy",
  "mostly-cloudy",
  "overcast",
  "haze",
  "fog",
  "drizzle",
  "rain",
  "snow",
  "heavy-rain",
  "thunder",
];

const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Group hours into local days (the viewer's time zone), as weather apps' daily rows. */
export function dailySummaries(
  hours: PointHour[],
  lat: number,
  lon: number,
  nowMs: number,
): DaySummary[] {
  const today = localDay(nowMs);
  const tomorrow = localDay(nowMs + 86_400_000);
  const byDay = new Map<string, PointHour[]>();
  for (const h of hours) {
    const k = localDay(Date.parse(h.time));
    if (k < today) continue;
    byDay.set(k, [...(byDay.get(k) ?? []), h]);
  }
  const out: DaySummary[] = [];
  for (const [day, hs] of byDay) {
    const temps = hs.map((h) => h.t2).filter((v): v is number => v !== null);
    const winds = hs.map((h) => h.wind_speed).filter((v): v is number => v !== null);
    const conds = hs.map((h) => conditionOf(h, lat, lon));
    const daytime = conds.filter((c) => !c.night);
    const pool = daytime.length ? daytime : conds;
    // Precip and cloud: the worst condition that lasts at least two hours (one wet hour should
    // not make a dry day "Rain"), else the most common one.
    const counts = new Map<ConditionKey, number>();
    for (const c of pool) counts.set(c.key, (counts.get(c.key) ?? 0) + 1);
    const lasting = [...counts].filter(([, n]) => n >= 2).map(([k]) => k);
    const worst = lasting.sort((a, b) => SEVERITY.indexOf(b) - SEVERITY.indexOf(a))[0];
    const key = worst ?? pool[0]?.key ?? "clear";
    const condition: Condition = {
      key,
      text: pool.find((c) => c.key === key)?.text ?? "",
      night: false,
    };
    const label =
      day === today
        ? "Today"
        : day === tomorrow
          ? "Tomorrow"
          : new Date(Date.parse(hs[0]?.time ?? day)).toLocaleDateString(undefined, {
              weekday: "long",
            });
    out.push({
      day,
      label,
      hi: temps.length ? Math.max(...temps) : null,
      lo: temps.length ? Math.min(...temps) : null,
      precip: hs.reduce((s, h) => s + (h.precip ?? 0), 0),
      maxWind: winds.length ? Math.max(...winds) : null,
      condition,
      hours: hs.length,
    });
  }
  return out;
}

/** The hour to show as "now": the latest one that has started, else the first. */
export function currentIndex(hours: PointHour[], nowMs: number): number {
  let idx = 0;
  hours.forEach((h, i) => {
    if (Date.parse(h.time) <= nowMs) idx = i;
  });
  return idx;
}
