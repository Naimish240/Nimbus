import type { Volume } from "@/lib/volume";

/** Physical values of a 3D field as Float32 (NaN = missing / below ground), or null if absent. */
export function field3(v: Volume, name: string): Float32Array | null {
  return v.fields[name]?.toFloat32() ?? null;
}

/** Index of the level nearest to a height in metres. */
export function nearestLevel(levelsM: number[], heightM: number): number {
  let best = 0;
  for (let k = 1; k < levelsM.length; k++) {
    if (Math.abs(levelsM[k]! - heightM) < Math.abs(levelsM[best]! - heightM)) best = k;
  }
  return best;
}

const lonLatCache = new WeakMap<Volume, { lon: Float32Array; lat: Float32Array } | null>();

/** The volume's own lat/lon fields, for grids that are not regular in lat/lon (WRF). */
function lonLatFields(v: Volume) {
  let cached = lonLatCache.get(v);
  if (cached === undefined) {
    const lat = v.fields["lat"];
    const lon = v.fields["lon"];
    cached =
      v.header.grid.projection.type !== "latlon" && lat && lon
        ? { lon: lon.toFloat32(), lat: lat.toFloat32() }
        : null;
    lonLatCache.set(v, cached);
  }
  return cached;
}

/** Longitude/latitude of grid column (x, y). A GFS grid is regular in lat/lon, so this is linear in
 *  the bounding box; a WRF grid is regular in projected space, so its own lat/lon fields are used. */
export function columnLonLat(v: Volume, x: number, y: number): [number, number] {
  const f = lonLatFields(v);
  if (f) return [f.lon[y * v.nx + x]!, f.lat[y * v.nx + x]!];
  const [w, s, e, n] = v.header.grid.bbox;
  const fx = v.nx > 1 ? x / (v.nx - 1) : 0;
  const fy = v.ny > 1 ? y / (v.ny - 1) : 0;
  return [w + (e - w) * fx, s + (n - s) * fy];
}

/** The edge of the grid as a closed ring of [lon, lat] points. */
export function gridOutline(v: Volume): [number, number][] {
  const ring: [number, number][] = [];
  for (let x = 0; x < v.nx; x++) ring.push(columnLonLat(v, x, 0));
  for (let y = 1; y < v.ny; y++) ring.push(columnLonLat(v, v.nx - 1, y));
  for (let x = v.nx - 2; x >= 0; x--) ring.push(columnLonLat(v, x, v.ny - 1));
  for (let y = v.ny - 2; y >= 1; y--) ring.push(columnLonLat(v, 0, y));
  return ring;
}

/** Draw an RGBA cell grid to a canvas, smoothed up for texturing. Row 0 of the input is the
 *  bottom (south or lowest level); the canvas has it at the bottom too. */
export function cellsToCanvas(
  nx: number,
  ny: number,
  rgba: Uint8ClampedArray,
  scale = 8,
): HTMLCanvasElement {
  const small = document.createElement("canvas");
  small.width = nx;
  small.height = ny;
  const sctx = small.getContext("2d")!;
  const img = sctx.createImageData(nx, ny);
  // Flip rows: canvas y grows downward, our rows grow upward.
  for (let y = 0; y < ny; y++) {
    const src = (ny - 1 - y) * nx * 4;
    img.data.set(rgba.subarray(src, src + nx * 4), y * nx * 4);
  }
  sctx.putImageData(img, 0, 0);
  const big = document.createElement("canvas");
  big.width = nx * scale;
  big.height = ny * scale;
  const bctx = big.getContext("2d")!;
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(small, 0, 0, big.width, big.height);
  return big;
}
