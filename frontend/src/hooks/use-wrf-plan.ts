import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { wrfLimitsQuery, wrfPlanQuery, type WrfPlanRequest } from "@/lib/api";
import type { WrfPlan } from "@/lib/api-types";
import { resolveCycle, type WrfDraft } from "@/lib/wrf";

const DEBOUNCE_MS = 300;

/** What the server says a draft would run (GET /wrf/plan), asked 300 ms after the last change.
 *  The previous plan stays while a new one loads, so the map boxes do not flicker. */
export function useWrfPlan(draft: WrfDraft | null): {
  plan: WrfPlan | undefined;
  loading: boolean;
  error: Error | null;
} {
  const limits = useQuery(wrfLimitsQuery()).data;
  const request = useMemo<WrfPlanRequest | null>(() => {
    if (!draft || !limits) return null;
    return {
      targetDxM: draft.targetDxM,
      sizeKm: draft.sizeKm,
      hours: draft.hours,
      lat: draft.lat,
      lon: draft.lon,
      projection: draft.projection,
      seed: draft.seed,
      // The daily run starts from the server's own cycle; a one-off from the chosen one.
      start: draft.mode === "run" ? resolveCycle(draft, limits) : undefined,
    };
    // `LATEST` resolves to the same cycle for hours, so depend on the fields, not the object.
  }, [draft, limits]);

  const [debounced, setDebounced] = useState<WrfPlanRequest | null>(request);
  const key = request ? JSON.stringify(request) : "";
  useEffect(() => {
    if (!request) return;
    const id = setTimeout(() => setDebounced(request), DEBOUNCE_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const q = useQuery({
    ...wrfPlanQuery(
      debounced ?? {
        targetDxM: 2000,
        sizeKm: 120,
        hours: 6,
        lat: 0,
        lon: 0,
        projection: "auto",
        seed: "gfs",
      },
    ),
    enabled: debounced !== null,
  });
  const settled = key === (debounced ? JSON.stringify(debounced) : "");
  return { plan: q.data, loading: q.isFetching || !settled, error: q.error };
}
