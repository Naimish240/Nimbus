import { queryOptions, keepPreviousData } from "@tanstack/react-query";
import { getApiBaseUrl } from "@/lib/config";
import { decodeVolumeGzip, type Volume } from "@/lib/volume";
import type {
  NearbyResponse,
  WrfJob,
  WrfLimits,
  WrfPlan,
  WrfRun,
  WrfSubmit,
  ForecastModel,
  GridResponse,
  LatLon,
  ProfileResponse,
  TimesResponse,
  WrfDaily,
  WrfProjection,
  WrfSeed,
  ServerStatus,
  PointForecast,
} from "@/lib/api-types";

/** An API failure with the backend's `detail` message when it sent one. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}${path}`, signal ? { signal } : undefined);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(`Cannot reach the Nimbus server at ${getApiBaseUrl()}`, 0);
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* keep the status line */
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}

const MINUTE = 60_000;

/** Retry network failures and server errors, not "no data for that time" (4xx). */
const retry = (failures: number, error: Error) =>
  failures < 2 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500);

export const timesQuery = (model: ForecastModel) =>
  queryOptions({
    queryKey: ["times", model] as const,
    queryFn: ({ signal }) => getJson<TimesResponse>(`/forecasts/${model}/times`, signal),
    staleTime: 5 * MINUTE,
    retry,
    refetchInterval: 15 * MINUTE,
  });

export const profileQuery = (model: ForecastModel, point: LatLon, time: string) =>
  queryOptions({
    // Rounded so a drag of a few metres does not defeat the cache.
    queryKey: ["profile", model, point.lat.toFixed(3), point.lon.toFixed(3), time] as const,
    queryFn: ({ signal }) =>
      getJson<ProfileResponse>(
        `/forecasts/${model}/profile?lat=${point.lat}&lon=${point.lon}&target_time=${encodeURIComponent(time)}`,
        signal,
      ),
    staleTime: 10 * MINUTE,
    retry,
    placeholderData: keepPreviousData,
  });

/** Where within 50 km a sky event is likelier than at the point, in the next 24 hours. */
export const nearbyQuery = (point: LatLon) =>
  queryOptions({
    queryKey: ["nearby", point.lat.toFixed(2), point.lon.toFixed(2)] as const,
    queryFn: ({ signal }) =>
      getJson<NearbyResponse>(
        `/alerts/nearby?lat=${point.lat.toFixed(3)}&lon=${point.lon.toFixed(3)}`,
        signal,
      ),
    staleTime: 10 * MINUTE,
    retry,
  });

export type Bbox = [number, number, number, number]; // west, south, east, north

/** Surface grid for a box (0.25 deg points). Omit the box for the coarse global overview. */
export const gridQuery = (model: ForecastModel, time: string, bbox?: Bbox) =>
  queryOptions({
    queryKey: ["grid", model, time, bbox ?? null] as const,
    queryFn: ({ signal }) => {
      const box = bbox
        ? `&min_lon=${bbox[0]}&min_lat=${bbox[1]}&max_lon=${bbox[2]}&max_lat=${bbox[3]}&zoom=8`
        : "";
      return getJson<GridResponse>(
        `/forecasts/${model}/global?target_time=${encodeURIComponent(time)}${box}`,
        signal,
      );
    },
    staleTime: 10 * MINUTE,
    retry,
    placeholderData: keepPreviousData,
  });

/** A decoded 3D volume (see backend/volume/FORMAT.md) for a box and valid time. */
export const volumeQuery = (source: ForecastModel, time: string, bbox: Bbox) =>
  queryOptions({
    queryKey: ["volume", source, time, bbox] as const,
    queryFn: async ({ signal }): Promise<Volume> => {
      let res: Response;
      try {
        res = await fetch(
          `${getApiBaseUrl()}/volume/${source}?time=${encodeURIComponent(time)}&bbox=${bbox.join(",")}`,
          { signal },
        );
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e;
        throw new ApiError(`Cannot reach the Nimbus server at ${getApiBaseUrl()}`, 0);
      }
      if (!res.ok) {
        let detail = `${res.status} ${res.statusText}`;
        try {
          const body = (await res.json()) as { detail?: unknown };
          if (typeof body.detail === "string") detail = body.detail;
        } catch {
          /* keep the status line */
        }
        throw new ApiError(detail, res.status);
      }
      return decodeVolumeGzip(await res.arrayBuffer());
    },
    staleTime: 30 * MINUTE,
    gcTime: 10 * MINUTE,
    retry,
    placeholderData: keepPreviousData,
  });

// ── WRF ─────────────────────────────────────────────────────────────────────

export const wrfLimitsQuery = () =>
  queryOptions({
    queryKey: ["wrf", "limits"] as const,
    queryFn: ({ signal }) => getJson<WrfLimits>("/wrf/limits", signal),
    staleTime: 60 * MINUTE,
    retry,
  });

export interface WrfPlanRequest {
  targetDxM: number;
  sizeKm: number;
  hours: number;
  lat: number;
  lon: number;
  projection: WrfProjection;
  seed: WrfSeed;
  /** ISO start of the run; omitted for the server's default cycle. */
  start?: string | undefined;
}

/** The domains, time estimate and problems of a run before it is submitted. */
export const wrfPlanQuery = (r: WrfPlanRequest) => {
  const q = new URLSearchParams({
    target_dx_m: String(r.targetDxM),
    target_size_km: String(r.sizeKm),
    hours: String(r.hours),
    center_lat: r.lat.toFixed(2),
    center_lon: r.lon.toFixed(2),
    projection: r.projection,
    seed_model: r.seed,
  });
  if (r.start) q.set("start_time", r.start);
  const qs = q.toString();
  return queryOptions({
    queryKey: ["wrf", "plan", qs] as const,
    queryFn: ({ signal }) => getJson<WrfPlan>(`/wrf/plan?${qs}`, signal),
    staleTime: 5 * MINUTE,
    placeholderData: keepPreviousData,
    retry,
  });
};

/** Jobs poll quickly while any is queued or running, slowly otherwise. */
export const wrfJobsQuery = () =>
  queryOptions({
    queryKey: ["wrf", "jobs"] as const,
    queryFn: ({ signal }) => getJson<WrfJob[]>("/wrf/jobs", signal),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === "QUEUED" || j.status === "RUNNING") ? 5_000 : 30_000,
    retry,
  });

export const wrfRunsQuery = () =>
  queryOptions({
    queryKey: ["wrf", "runs"] as const,
    queryFn: ({ signal }) => getJson<WrfRun[]>("/wrf/runs", signal),
    refetchInterval: 30_000,
    retry,
  });

/** The standing location of the daily WRF run and its recent runs. */
export const wrfDailyQuery = () =>
  queryOptions({
    queryKey: ["wrf", "daily"] as const,
    queryFn: ({ signal }) => getJson<WrfDaily>("/wrf/daily", signal),
    refetchInterval: 30_000,
    retry,
  });

/** The hourly forecast at a place (WRF where the daily run covers it, GFS elsewhere). The place
 *  is rounded to ~1 km so that small pin moves share a cache entry. */
export const pointForecastQuery = (point: LatLon, source: string = "auto") => {
  const lat = Math.round(point.lat * 100) / 100;
  const lon = Math.round(point.lon * 100) / 100;
  return queryOptions({
    queryKey: ["point", lat, lon, source] as const,
    queryFn: ({ signal }) =>
      getJson<PointForecast>(
        `/forecasts/point?lat=${lat}&lon=${lon}&source=${encodeURIComponent(source)}`,
        signal,
      ),
    staleTime: 10 * MINUTE,
    refetchInterval: 30 * MINUTE,
    placeholderData: keepPreviousData,
    retry,
  });
};

export const wrfLogsQuery = (jobId: string, active: boolean) =>
  queryOptions({
    queryKey: ["wrf", "logs", jobId] as const,
    queryFn: ({ signal }) =>
      getJson<{ lines: string[] }>(`/wrf/jobs/${jobId}/logs?tail=60`, signal),
    refetchInterval: active ? 4_000 : false,
    retry,
  });

async function postWrf<T>(path: string, password: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}${path}`, {
      method: "POST",
      // The password goes in a header, never in the URL (URLs end up in access logs).
      headers: { "Content-Type": "application/json", "X-WRF-Password": password },
      body: body === undefined ? null : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(`Cannot reach the Nimbus server at ${getApiBaseUrl()}`, 0);
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const j = (await res.json()) as { detail?: unknown };
      if (typeof j.detail === "string") detail = j.detail;
    } catch {
      /* keep the status line */
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}

export const submitWrfRun = (password: string, req: WrfSubmit) =>
  postWrf<{ job_id: string; estimated_minutes: number }>("/wrf/submit", password, req);

/** Set where the daily WRF run goes (needs the WRF password); a run for today is queued. */
export interface DailyOptions {
  hours?: number;
  projection?: WrfProjection;
  seed_model?: WrfSeed;
  name_prefix?: string;
  target_dx_m?: number;
  target_size_km?: number;
}

export const setDailyLocation = (
  password: string,
  lat: number,
  lon: number,
  options: DailyOptions = {},
) =>
  postWrf<{ location: WrfDaily["location"]; job_id: string | null }>(
    "/wrf/daily/location",
    password,
    { center_lat: lat, center_lon: lon, ...options },
  );

/** Turn the daily WRF run off; a queued one is cancelled, one in progress finishes. */
export const stopDailyRun = (password: string) =>
  postWrf<{ location: null; cancelled: string[] }>("/wrf/daily/stop", password);

/** What the server is doing: GFS download, IFS, terrain data, WRF queue. Refreshes every 30 s. */
export const serverStatusQuery = () =>
  queryOptions({
    queryKey: ["status"] as const,
    queryFn: ({ signal }) => getJson<ServerStatus>("/status", signal),
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry,
  });

export const cancelWrfJob = (password: string, jobId: string) =>
  postWrf<{ status: string }>(`/wrf/jobs/${jobId}/cancel`, password);

/** A completed run's volume at a valid time: one domain: the outermost (d01) or a nest (d02, d03). */
export const wrfVolumeQuery = (
  runId: string,
  time: string,
  domain: "d01" | "d02" | "d03" = "d01",
) =>
  queryOptions({
    queryKey: ["volume", "wrf", runId, time, domain] as const,
    queryFn: async ({ signal }): Promise<Volume> => {
      let res: Response;
      try {
        res = await fetch(
          `${getApiBaseUrl()}/volume/wrf?run_id=${encodeURIComponent(runId)}&time=${encodeURIComponent(time)}&domain=${domain}`,
          { signal },
        );
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e;
        throw new ApiError(`Cannot reach the Nimbus server at ${getApiBaseUrl()}`, 0);
      }
      if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`, res.status);
      return decodeVolumeGzip(await res.arrayBuffer());
    },
    staleTime: 60 * MINUTE,
    gcTime: 10 * MINUTE,
    retry,
    placeholderData: keepPreviousData,
  });
