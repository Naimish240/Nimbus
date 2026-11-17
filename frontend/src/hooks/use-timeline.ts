import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { timesQuery } from "@/lib/api";
import type { WrfRun } from "@/lib/api-types";
import { globalModelOf, isWrf, type Source } from "@/lib/sources";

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
export function useTimeline(model: Source, run?: WrfRun): Timeline {
  // A WRF run has no /times endpoint (its list of valid times arrives with /wrf/runs), and every
  // time in it has a volume. The global models are never queried with "wrf:..." as their name.
  const q = useQuery({ ...timesQuery(globalModelOf(model)), enabled: !isWrf(model) });
  const runTimes = run?.valid_times;
  return useMemo(() => {
    if (isWrf(model)) {
      const times = (runTimes ?? []).map((t) => new Date(t));
      const step =
        times.length > 1
          ? Math.max(1, Math.round((times[1]!.getTime() - times[0]!.getTime()) / 3_600_000))
          : 1;
      return {
        times: times.length ? times : localFallback(),
        isFallback: times.length === 0,
        stepHours: step,
        initTime: run?.start_time ?? null,
        volumeTimes: new Set(times.map((t) => t.toISOString())),
        error: null,
      };
    }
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
  }, [model, runTimes, run?.start_time, q.data, q.error]);
}
