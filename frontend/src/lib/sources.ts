import type { ForecastModel } from "@/lib/api-types";

/** What the model selector picks: a global model, or a completed WRF run. */
export type Source = ForecastModel | `wrf:${string}`;

export const isWrf = (s: Source): s is `wrf:${string}` => s.startsWith("wrf:");
export const wrfRunId = (s: `wrf:${string}`): string => s.slice(4);
export const wrfSource = (runId: string): Source => `wrf:${runId}`;

export function parseSource(raw: string | null | undefined): Source {
  if (raw === "ifs") return "ifs";
  return "gfs";
}

/** A [west, south, east, north] box contains a point. */
export const insideBbox = (b: [number, number, number, number], p: { lon: number; lat: number }) =>
  p.lon >= b[0] && p.lon <= b[2] && p.lat >= b[1] && p.lat <= b[3];

interface RunLike {
  id: string;
  label?: string | null;
  bbox?: [number, number, number, number];
  valid_times?: string[];
}

/** The daily WRF run (the owner's standing location) that covers a pin at a time, when the
 *  default source is in use. Everywhere else, for every user, the app shows GFS. */
export function pickDailyRun<R extends RunLike>(
  source: Source,
  runs: R[],
  pin: { lon: number; lat: number },
  timeMs: number,
): R | undefined {
  if (source !== "gfs") return undefined;
  return runs.find(
    (r) =>
      r.label === "daily" &&
      r.bbox !== undefined &&
      insideBbox(r.bbox, pin) &&
      (r.valid_times ?? []).some((t) => Date.parse(t) === timeMs),
  );
}
