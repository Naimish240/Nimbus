import { queryOptions, keepPreviousData } from "@tanstack/react-query";
import { getApiBaseUrl } from "@/lib/config";
import { decodeVolumeGzip, type Volume } from "@/lib/volume";
import type {
  ForecastModel,
  GridResponse,
  LatLon,
  ProfileResponse,
  TimesResponse,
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
