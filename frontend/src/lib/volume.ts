// Decoder for the Nimbus volume format, version 1.
// Spec: backend/volume/FORMAT.md. Reference implementation: backend/volume/format.py.

export type VolumeDtype = "float32" | "uint8" | "uint16";

export interface VolumeEncoding {
  transform: "linear" | "sqrt";
  offset: number;
  scale: number;
  missing: number;
}

export interface VolumeFieldMeta {
  name: string;
  long_name: string;
  units: string;
  dims: ["z", "y", "x"] | ["y", "x"];
  dtype: VolumeDtype;
  encoding?: VolumeEncoding;
  offset: number;
  length: number;
}

export interface VolumeHeader {
  format: "nimbus-volume";
  version: 1;
  source: "gfs" | "wrf";
  run_id?: string;
  init_time: string;
  valid_time: string;
  grid: {
    nx: number;
    ny: number;
    bbox: [number, number, number, number]; // west, south, east, north
    projection: Record<string, unknown> & { type: string };
  };
  levels_m: number[];
  level_reference: "msl";
  fields: VolumeFieldMeta[];
}

export interface VolumeField {
  meta: VolumeFieldMeta;
  /** Raw stored values (quantized codes, or floats for float32 fields). */
  raw: Float32Array | Uint8Array | Uint16Array;
  /** Physical value at flat index; NaN when missing. */
  value(index: number): number;
  /** All values in physical units (allocates). NaN = missing. */
  toFloat32(): Float32Array;
}

export interface Volume {
  header: VolumeHeader;
  fields: Record<string, VolumeField>;
  nx: number;
  ny: number;
  nz: number;
  /** Flat index of (z, y, x) in a 3D field; y=0 is the southern row. */
  index3(z: number, y: number, x: number): number;
  /** Flat index of (y, x) in a 2D field. */
  index2(y: number, x: number): number;
}

const MAGIC = 0x4c4f564e; // "NVOL" read as little-endian uint32

function makeField(meta: VolumeFieldMeta, raw: VolumeField["raw"]): VolumeField {
  const e = meta.encoding;
  const value = (i: number): number => {
    const q = raw[i] as number;
    if (!e) return q;
    if (q === e.missing) return NaN;
    const s = e.offset + e.scale * q;
    return e.transform === "sqrt" ? s * s : s;
  };
  return {
    meta,
    raw,
    value,
    toFloat32() {
      const out = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = value(i);
      return out;
    },
  };
}

/**
 * Decode an uncompressed volume. When the file is served with `Content-Encoding: gzip` the
 * browser has already inflated it; for a raw `.nvol.gz` use `decodeVolumeGzip`.
 */
export function decodeVolume(buffer: ArrayBuffer): Volume {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) throw new Error("not a Nimbus volume (bad magic)");
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 8, headerLength)),
  ) as VolumeHeader;
  if (header.version !== 1) throw new Error(`unsupported volume version ${header.version}`);

  let dataStart = 8 + headerLength;
  dataStart += (8 - (dataStart % 8)) % 8;
  const nx = header.grid.nx;
  const ny = header.grid.ny;
  const nz = header.levels_m.length;

  const fields: Record<string, VolumeField> = {};
  for (const meta of header.fields) {
    const count = meta.dims.length === 3 ? nz * ny * nx : ny * nx;
    const at = dataStart + meta.offset; // every blob is 8-byte aligned, so typed views are safe
    const raw =
      meta.dtype === "float32"
        ? new Float32Array(buffer, at, count)
        : meta.dtype === "uint16"
          ? new Uint16Array(buffer, at, count)
          : new Uint8Array(buffer, at, count);
    fields[meta.name] = makeField(meta, raw);
  }

  return {
    header,
    fields,
    nx,
    ny,
    nz,
    index3: (z, y, x) => (z * ny + y) * nx + x,
    index2: (y, x) => y * nx + x,
  };
}

/** Inflate a gzip-compressed `.nvol.gz` (DecompressionStream is in all current browsers). */
export async function decodeVolumeGzip(buffer: ArrayBuffer): Promise<Volume> {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return decodeVolume(buffer);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return decodeVolume(await new Response(stream).arrayBuffer());
}
