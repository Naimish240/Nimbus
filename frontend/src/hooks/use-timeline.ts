import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { timesQuery } from "@/lib/api";
import type { WrfRun } from "@/lib/api-types";
import { globalModelOf, isWrf, type Source } from "@/lib/sources";
import { localHours, windowTimes } from "@/lib/time";

const WINDOW_HOURS = 24;

export interface Timeline {
  /** Valid times from now to now + 24 h: the global model's own, plus (on Auto) those of the WRF
   *  runs that cover the place. A selected run has exactly its own times. */
  times: Date[];
  /** The global model's valid times, for its own data at a step between two of them. */
  globalTimes: Date[];
  /** True while the list is the local "now + 25 h" stand-in because /times has not answered. */
  isFallback: boolean;
  /** Cycle the times belong to, when known. */
  initTime: string | null;
  /** Valid times (as `Date.toISOString()`) that have 3D volume data. */
  volumeTimes: ReadonlySet<string>;
  error: Error | null;
}

const NO_TIMES: string[] = [];

/** The timeline for a source: its real valid times, which need not be evenly spaced (WRF writes
 *  every 15 to 60 minutes, GFS every hour, IFS every 3 hours). `extraTimes`: valid times of the
 *  WRF runs Auto may show here. */
export function useTimeline(
  model: Source,
  run?: WrfRun,
  extraTimes: string[] = NO_TIMES,
): Timeline {
  // A WRF run has no /times endpoint (its list of valid times arrives with /wrf/runs), and every
  // time in it has a volume. The global models are never queried with "wrf:..." as their name.
  const q = useQuery({ ...timesQuery(globalModelOf(model)), enabled: !isWrf(model) });
  const runTimes = run?.valid_times;
  return useMemo(() => {
    if (isWrf(model)) {
      const times = (runTimes ?? []).map((t) => new Date(t));
      return {
        times: times.length ? times : localHours(Date.now(), WINDOW_HOURS),
        globalTimes: [],
        isFallback: times.length === 0,
        initTime: run?.start_time ?? null,
        volumeTimes: new Set(times.map((t) => t.toISOString())),
        error: null,
      };
    }
    const globalTimes = (q.data?.valid_times ?? []).map((t) => new Date(t));
    if (globalTimes.length === 0) {
      return {
        times: localHours(Date.now(), WINDOW_HOURS),
        globalTimes,
        isFallback: true,
        initTime: null,
        volumeTimes: new Set<string>(),
        error: q.error,
      };
    }
    return {
      times: windowTimes(
        [...globalTimes, ...extraTimes.map((t) => new Date(t))],
        Date.now(),
        WINDOW_HOURS,
      ),
      globalTimes,
      isFallback: false,
      initTime: q.data?.init_time ?? null,
      volumeTimes: new Set(
        (q.data?.volume_valid_times ?? []).map((t) => new Date(t).toISOString()),
      ),
      error: q.error,
    };
  }, [model, runTimes, run?.start_time, extraTimes, q.data, q.error]);
}
