import type { GridResponse } from "@/lib/api-types";
import type { Volume } from "@/lib/volume";

export type SurfaceKey = "temp" | "humidity" | "rain";

/** A regular lat/lon scalar field. Row 0 is the southern row; values are NaN where missing. */
export interface Field2D {
  nx: number;
  ny: number;
  /** west, south, east, north in degrees, the extent of the sample points */
  bbox: [number, number, number, number];
  values: Float32Array;
}

export type SurfaceFields = Record<SurfaceKey, Field2D>;

const VOLUME_FIELD: Record<SurfaceKey, string> = {
  temp: "t2",
  humidity: "rh2",
  rain: "precip_rate",
};

/** Surface fields straight from a decoded volume (GFS only). */
export function surfaceFromVolume(v: Volume): SurfaceFields {
  const field = (key: SurfaceKey): Field2D => {
    const f = v.fields[VOLUME_FIELD[key]];
    if (!f) throw new Error(`volume lacks ${VOLUME_FIELD[key]}`);
    return { nx: v.nx, ny: v.ny, bbox: v.header.grid.bbox, values: f.toFloat32() };
  };
  return { temp: field("temp"), humidity: field("humidity"), rain: field("rain") };
}

/** Surface fields from a bbox grid response (used where there is no volume, e.g. IFS). */
export function surfaceFromGrid(g: GridResponse): SurfaceFields | null {
  const lats = g.lats;
  const lons = g.lons;
  if (lats.length < 2 || lons.length < 2 || g.data.length === 0) return null;
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const west = lons[0]!;
  const east = lons[lons.length - 1]!;
  const ny = lats.length;
  const nx = lons.length;
  const dlat = (north - south) / (ny - 1);
  const dlon = (east - west) / (nx - 1);
  const make = (): Float32Array => new Float32Array(nx * ny).fill(NaN);
  const out = { temp: make(), humidity: make(), rain: make() };
  for (const p of g.data) {
    const j = Math.round((p.lat - south) / dlat);
    const i = Math.round((p.lon - west) / dlon);
    if (i < 0 || i >= nx || j < 0 || j >= ny) continue;
    out.temp[j * nx + i] = p.t2m;
    out.humidity[j * nx + i] = p.rh;
    out.rain[j * nx + i] = p.precip;
  }
  const bbox: [number, number, number, number] = [west, south, east, north];
  return {
    temp: { nx, ny, bbox, values: out.temp },
    humidity: { nx, ny, bbox, values: out.humidity },
    rain: { nx, ny, bbox, values: out.rain },
  };
}

/** The 8-degree box (aligned to 2 degrees, so neighbouring pins share cache entries) around a point. */
export function boxAround(lat: number, lon: number): [number, number, number, number] {
  const w = Math.floor((lon - 4) / 2) * 2;
  const s = Math.floor((lat - 4) / 2) * 2;
  return [w, s, w + 8, s + 8];
}
