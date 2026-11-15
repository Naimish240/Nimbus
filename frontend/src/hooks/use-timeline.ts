import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { timesQuery } from "@/lib/api";
import type { ForecastModel } from "@/lib/api-types";

const WINDOW_HOURS = 24;

export interface Timeline {
  /** Valid times from now to now + 24 h, taken from the backend's /times. */
  times: Date[];
  /** True while the list is the local "now + 25 h" stand-in because /times has not answered. */
  isFallback: boolean;
  /** Hours between consecutive steps (1 for GFS, 3 for IFS). */
  stepHours: number;
  /** Cycle the times belong to, when known. */
  initTime: string | null;
  /** Valid times (as `Date.toISOString()`) that have 3D volume data. */
  volumeTimes: ReadonlySet<string>;
  error: Error | null;
}

function localFallback(): Date[] {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  return Array.from(
    { length: WINDOW_HOURS + 1 },
    (_, i) => new Date(start.getTime() + i * 3_600_000),
  );
}

/** The timeline for a model: its real valid times, not a hardcoded "now + 25 h". */
export function useTimeline(model: ForecastModel): Timeline {
  const q = useQuery(timesQuery(model));
  return useMemo(() => {
    const all = (q.data?.valid_times ?? []).map((t) => new Date(t));
    if (all.length === 0) {
      return {
        times: localFallback(),
        isFallback: true,
        stepHours: 1,
        initTime: null,
        volumeTimes: new Set<string>(),
        error: q.error,
      };
    }
    const now = Date.now();
    // Start at the last valid time not after now, so "Now" is the nearest published step.
    let first = 0;
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.getTime() <= now) first = i;
    }
    const end = all[first]!.getTime() + WINDOW_HOURS * 3_600_000;
    const times = all.slice(first).filter((d) => d.getTime() <= end);
    const step =
      times.length > 1 ? Math.round((times[1]!.getTime() - times[0]!.getTime()) / 3_600_000) : 1;
    return {
      times,
      isFallback: false,
      stepHours: Math.max(1, step),
      initTime: q.data?.init_time ?? null,
      volumeTimes: new Set(
        (q.data?.volume_valid_times ?? []).map((t) => new Date(t).toISOString()),
      ),
      error: q.error,
    };
  }, [q.data, q.error]);
}
