import type { ForecastModel } from "@/lib/api-types";

/** What the model selector picks: "auto" (the best covering WRF run, else GFS), a global model,
 *  or one completed WRF run. */
export type Source = "auto" | ForecastModel | `wrf:${string}`;

export const isWrf = (s: Source): s is `wrf:${string}` => s.startsWith("wrf:");
export const wrfRunId = (s: `wrf:${string}`): string => s.slice(4);
export const wrfSource = (runId: string): Source => `wrf:${runId}`;

/** The persisted choice. New users (nothing stored) get "auto"; a stored "gfs" stays GFS. */
export function parseSource(raw: string | null | undefined): Source {
  if (raw === "ifs") return "ifs";
  if (raw === "gfs") return "gfs";
  return "auto";
}

/** The global model behind a source: auto and WRF runs use GFS for what they do not cover. */
export const globalModelOf = (s: Source): ForecastModel => (s === "ifs" ? "ifs" : "gfs");

/** The `source` query value of /forecasts/point. */
export const pointSourceParam = (s: Source): string => s;

export const SOURCE_LABELS: Record<"auto" | ForecastModel, string> = {
  auto: "Auto (best available)",
  gfs: "GFS 0.25°",
  ifs: "IFS 0.25°",
};

/** Runs still worth offering: completed and with a valid time that is not in the past yet. The
 *  server deletes expired runs every 15 minutes; this hides them before that. */
export function validRuns<R extends { valid_times?: string[] }>(runs: R[], nowMs: number): R[] {
  return runs.filter((r) => {
    const t = r.valid_times ?? [];
    const last = t.length ? Date.parse(t[t.length - 1]!) : NaN;
    return !Number.isNaN(last) && last >= nowMs;
  });
}

/** A [west, south, east, north] box contains a point. */
export const insideBbox = (b: [number, number, number, number], p: { lon: number; lat: number }) =>
  p.lon >= b[0] && p.lon <= b[2] && p.lat >= b[1] && p.lat <= b[3];

type Bbox = [number, number, number, number];

interface RunLike {
  id: string;
  bbox?: Bbox;
  valid_times?: string[];
  init_time?: string;
  grid_dx_m?: number | null;
  nest?: { bbox: Bbox; dx_m?: number };
  /** Every domain, outermost (d01) first. */
  levels?: { domain: string; bbox: Bbox; dx_m?: number | null }[];
}

/** The finest domain of a run that covers a place: its name and grid spacing (m). Runs without
 *  `levels` (older servers) are treated as parent plus the first nest. */
export function finestLevelAt(
  r: RunLike,
  pin: { lon: number; lat: number },
): { domain: string; dx_m: number } {
  const parentDx = r.grid_dx_m ?? 6000;
  const levels = r.levels?.length
    ? r.levels
    : [
        { domain: "d01", bbox: r.bbox ?? ([-180, -90, 180, 90] as Bbox), dx_m: parentDx },
        ...(r.nest
          ? [{ domain: "d02", bbox: r.nest.bbox, dx_m: r.nest.dx_m ?? parentDx / 3 }]
          : []),
      ];
  let best = { domain: "d01", dx_m: parentDx };
  for (const l of levels) {
    if (!insideBbox(l.bbox, pin)) continue;
    const dx = l.dx_m ?? parentDx;
    if (dx <= best.dx_m) best = { domain: l.domain, dx_m: dx };
  }
  return best;
}

/** Grid spacing (m) a run gives at a place: its finest level that covers the place. */
export function runDxAt(r: RunLike, pin: { lon: number; lat: number }): number {
  return finestLevelAt(r, pin).dx_m;
}

const initMs = (r: RunLike) => {
  const t = Date.parse(r.init_time ?? "");
  return Number.isNaN(t) ? 0 : t;
};

/** The WRF run to show at a pin and time when "auto" is the source: any completed run
 *  whose area covers the pin and that has the time; the finest grid there first (a nest counts
 *  as finer), then the newest init. Everywhere else, for every user, the app shows GFS. An explicit choice (GFS, IFS, a run) is never overridden. */
export function pickAutoRun<R extends RunLike>(
  source: Source,
  runs: R[],
  pin: { lon: number; lat: number },
  timeMs: number,
): R | undefined {
  if (source !== "auto") return undefined;
  const fits = runs.filter(
    (r) =>
      r.bbox !== undefined &&
      insideBbox(r.bbox, pin) &&
      (r.valid_times ?? []).some((t) => Date.parse(t) === timeMs),
  );
  fits.sort(
    (a, b) =>
      Math.round(runDxAt(a, pin) / 100) - Math.round(runDxAt(b, pin) / 100) ||
      initMs(b) - initMs(a),
  );
  return fits[0];
}
