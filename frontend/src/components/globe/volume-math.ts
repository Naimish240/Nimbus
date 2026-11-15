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

/** Longitude/latitude of grid column (x, y); GFS volumes are regular in lat/lon. */
export function columnLonLat(v: Volume, x: number, y: number): [number, number] {
  const [w, s, e, n] = v.header.grid.bbox;
  const fx = v.nx > 1 ? x / (v.nx - 1) : 0;
  const fy = v.ny > 1 ? y / (v.ny - 1) : 0;
  return [w + (e - w) * fx, s + (n - s) * fy];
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
