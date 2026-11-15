import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { decodeVolume, type Volume, type VolumeField } from "@/lib/volume";

function load(name: string): Volume {
  const buf = gunzipSync(readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url))));
  return decodeVolume(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
  );
}

/** A real GFS volume: 28 x 33 points over 69.25-76 E, 26-34 N, 31 levels, valid 2026-11-15 04Z. */
export const gfsVolume = () => load("gfs_f004.nvol.gz");
/** A real WRF volume (Delhi, 100 x 100 at 9 km, Lambert), valid 2026-11-15 03Z. */
export const wrfVolume = () => load("wrf_03z.nvol.gz");

function field(name: string, values: Float32Array): VolumeField {
  return {
    meta: { name } as VolumeField["meta"],
    raw: values,
    value: (i) => values[i]!,
    toFloat32: () => values,
  };
}

/** A small hand-made latlon volume, to put a known value at a known place. */
export function syntheticVolume(
  nx: number,
  ny: number,
  levelsM: number[],
  fields: Record<string, Float32Array>,
  bbox: [number, number, number, number] = [10, 20, 10 + (nx - 1) * 0.25, 20 + (ny - 1) * 0.25],
): Volume {
  const nz = levelsM.length;
  return {
    header: {
      format: "nimbus-volume",
      version: 1,
      source: "gfs",
      init_time: "2026-11-15T00:00:00Z",
      valid_time: "2026-11-15T03:00:00Z",
      grid: { nx, ny, bbox, projection: { type: "latlon" } },
      levels_m: levelsM,
      level_reference: "msl",
      fields: [],
    },
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, field(k, v)])),
    nx,
    ny,
    nz,
    index3: (z, y, x) => (z * ny + y) * nx + x,
    index2: (y, x) => y * nx + x,
  };
}

export const zeros3 = (nx: number, ny: number, nz: number) => new Float32Array(nx * ny * nz);
