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
