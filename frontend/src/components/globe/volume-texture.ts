import type { Volume } from "@/lib/volume";

/** Terrain range packed into the atlas's extra tile (8 bits, ~35 m steps). Must match the
 *  shader in layers/volumetric.ts, which imports these. */
export const TERRAIN_MIN = -500;
export const TERRAIN_MAX = 8500;

/** Hydrometeors packed into a 2D atlas for the ray-marching shader.
 *
 *  One tile per height level, `cols` tiles per atlas row, each tile padded by one replicated
 *  pixel so bilinear filtering never bleeds into the neighbouring level. Channels hold the
 *  R cloud water + ice and B rain + snow, sqrt-encoded like the volume (0-254 over 0-10 g/kg),
 *  and G cloud fraction (0-254 over 0-1). Fraction matters because GFS condensate is a 25 km
 *  grid-box mean: a half-covered box has a small mean but looks half cloudy from above.
 *  Alpha is always 255 because canvases premultiply alpha. After the last level comes one more
 *  tile holding the model terrain, which the shader uses to stop rays at the ground.
 *
 *  `pixels` is uploaded as raw bytes with row 0 at the bottom of the texture (v = 0): grid row 0
 *  (south) is the lowest texture row of each tile. Raw bytes rather than a canvas: Cesium 1.121's
 *  npm build left canvas-sourced post-process textures empty. */
export interface VolumeAtlas {
  pixels: Uint8Array;
  width: number;
  height: number;
  tileW: number;
  tileH: number;
  cols: number;
  nx: number;
  ny: number;
  nz: number;
  /** Grid points skipped per stored point (1 = full resolution). */
  stride: number;
}

const SQRT10 = Math.sqrt(10);

function codeOf(gPerKg: number): number {
  if (!(gPerKg > 0)) return 0;
  return Math.min(254, Math.round((Math.sqrt(gPerKg) / SQRT10) * 254));
}

/** Pick a stride so the stored grid has at most `maxColumns` columns. */
export function strideFor(nx: number, ny: number, maxColumns: number): number {
  let s = 1;
  while (Math.ceil(nx / s) * Math.ceil(ny / s) > maxColumns) s++;
  return s;
}

export function buildVolumeAtlas(v: Volume, maxColumns = 1 << 14): VolumeAtlas | null {
  const water = v.fields["cloud_water"];
  const ice = v.fields["cloud_ice"];
  const rain = v.fields["rain"];
  const snow = v.fields["snow"];
  const fraction = v.fields["cloud_fraction"];
  if (!water || !ice || !rain) return null;

  const stride = strideFor(v.nx, v.ny, maxColumns);
  const nx = Math.floor((v.nx - 1) / stride) + 1;
  const ny = Math.floor((v.ny - 1) / stride) + 1;
  const nz = v.nz;
  const tileW = nx + 2;
  const tileH = ny + 2;
  // One tile per level plus one for the model terrain.
  const tiles = nz + 1;
  const cols = Math.ceil(Math.sqrt(tiles));
  const rows = Math.ceil(tiles / cols);
  const width = cols * tileW;
  const height = rows * tileH;

  const px = new Uint8Array(width * height * 4);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;

  for (let k = 0; k < nz; k++) {
    const col = k % cols;
    const row = Math.floor(k / cols);
    for (let ty = 0; ty < tileH; ty++) {
      const j = Math.min(ny - 1, Math.max(0, ty - 1)) * stride;
      const texY = row * tileH + ty; // from the bottom
      const rowY = texY;
      for (let tx = 0; tx < tileW; tx++) {
        const i = Math.min(nx - 1, Math.max(0, tx - 1)) * stride;
        const idx = v.index3(k, j, i);
        const o = (rowY * width + col * tileW + tx) * 4;
        px[o] = codeOf((water.value(idx) || 0) + (ice.value(idx) || 0));
        const cf = fraction ? fraction.value(idx) : NaN;
        px[o + 1] = cf > 0 ? Math.min(254, Math.round(cf * 254)) : 0;
        const precip = (rain.value(idx) || 0) + (snow ? snow.value(idx) || 0 : 0);
        px[o + 2] = codeOf(precip);
      }
    }
  }
  // Terrain tile: R = model terrain (linear over TERRAIN_MIN..TERRAIN_MAX), where the shader stops
  // rays; G = 2 m relative humidity (0-254 over 0-100 %), which decides where ground fog forms.
  const terrain = v.fields["terrain"];
  const rh2 = v.fields["rh2"];
  if (!terrain) return null;
  {
    const col = nz % cols;
    const row = Math.floor(nz / cols);
    for (let ty = 0; ty < tileH; ty++) {
      const j = Math.min(ny - 1, Math.max(0, ty - 1)) * stride;
      const rowY = row * tileH + ty;
      for (let tx = 0; tx < tileW; tx++) {
        const i = Math.min(nx - 1, Math.max(0, tx - 1)) * stride;
        const h = terrain.value(v.index2(j, i));
        const code = Math.round(
          (((Number.isFinite(h) ? h : 0) - TERRAIN_MIN) / (TERRAIN_MAX - TERRAIN_MIN)) * 255,
        );
        const o = (rowY * width + col * tileW + tx) * 4;
        px[o] = Math.min(255, Math.max(0, code));
        const rh = rh2 ? rh2.value(v.index2(j, i)) : NaN;
        px[o + 1] = Number.isFinite(rh)
          ? Math.round((Math.min(100, Math.max(0, rh)) / 100) * 254)
          : 0;
      }
    }
  }
  return { pixels: px, width, height, tileW, tileH, cols, nx, ny, nz, stride };
}

/** Map projection used by the shader to turn longitude/latitude into a projected (x, y), plus
 *  the affine map from (x, y) to fractional grid indices (i, j), fitted to the volume's own
 *  lat/lon fields. Mode 0: lat/lon degrees, 1: Lambert conformal, 2: Mercator, 3: polar
 *  stereographic (n = +1 north, -1 south). */
export interface GridMapping {
  mode: number;
  n: number;
  lon0: number; // radians
  F: number;
  affI: [number, number, number];
  affJ: [number, number, number];
  /** Largest fit error over all grid points, in grid cells. */
  maxError: number;
}

const D2R = Math.PI / 180;

function wrapPi(a: number): number {
  return ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
}

/** Projected coordinates, matching the GLSL in volumetric.ts exactly. */
export function project(
  m: Pick<GridMapping, "mode" | "n" | "lon0" | "F">,
  lonDeg: number,
  latDeg: number,
): [number, number] {
  if (m.mode === 0) return [lonDeg, latDeg];
  const lat = latDeg * D2R;
  const dl = wrapPi(lonDeg * D2R - m.lon0);
  if (m.mode === 1) {
    const rho = m.F / Math.pow(Math.tan(Math.PI / 4 + lat / 2), m.n);
    const th = m.n * dl;
    return [rho * Math.sin(th), -rho * Math.cos(th)];
  }
  if (m.mode === 3) {
    // Polar stereographic about the pole of hemisphere n; WRF's scale (true latitude) and the
    // grid's rotation are absorbed by the affine fit.
    const rho = Math.tan(Math.PI / 4 - (m.n * lat) / 2);
    return [rho * Math.sin(dl), -m.n * rho * Math.cos(dl)];
  }
  return [dl, Math.log(Math.tan(Math.PI / 4 + lat / 2))];
}

function lambertConstants(t1Deg: number, t2Deg: number): { n: number; F: number } {
  const t1 = t1Deg * D2R;
  const t2 = t2Deg * D2R;
  const tq = (p: number) => Math.tan(Math.PI / 4 + p / 2);
  const n =
    Math.abs(t1 - t2) < 1e-6
      ? Math.sin(t1)
      : Math.log(Math.cos(t1) / Math.cos(t2)) / Math.log(tq(t2) / tq(t1));
  const F = (Math.cos(t1) * Math.pow(tq(t1), n)) / n;
  return { n, F };
}

/** Solve the 3x3 system A x = b (Gaussian elimination with partial pivoting). */
function solve3(A: number[][], b: number[]): [number, number, number] | null {
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-30) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k < 4; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return [M[0]![3]! / M[0]![0]!, M[1]![3]! / M[1]![1]!, M[2]![3]! / M[2]![2]!];
}

/** Fit the mapping from the volume's lat/lon fields. Returns null for projections the shader
 *  does not handle or when the fit is off by more than a tenth of a cell. */
export function fitGridMapping(v: Volume, stride = 1): GridMapping | null {
  const proj = v.header.grid.projection;
  const lat = v.fields["lat"];
  const lon = v.fields["lon"];
  if (!lat || !lon) return null;

  let base: Pick<GridMapping, "mode" | "n" | "lon0" | "F">;
  if (proj.type === "latlon") base = { mode: 0, n: 0, lon0: 0, F: 0 };
  else if (proj.type === "lambert") {
    const { n, F } = lambertConstants(Number(proj["truelat1"]), Number(proj["truelat2"]));
    base = { mode: 1, n, lon0: Number(proj["stand_lon"]) * D2R, F };
  } else if (proj.type === "mercator")
    base = { mode: 2, n: 0, lon0: Number(proj["stand_lon"]) * D2R, F: 0 };
  else if (proj.type === "polar")
    base = {
      mode: 3,
      n: Number(proj["truelat1"]) < 0 ? -1 : 1,
      lon0: Number(proj["stand_lon"]) * D2R,
      F: 0,
    };
  else return null;

  // Least squares: i = a0 + a1 x + a2 y, j = b0 + b1 x + b2 y (indices in stored, strided units).
  const AtA = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const Ati = [0, 0, 0];
  const Atj = [0, 0, 0];
  const pts: [number, number, number, number][] = [];
  for (let y = 0; y < v.ny; y++) {
    for (let x = 0; x < v.nx; x++) {
      const idx = v.index2(y, x);
      const [px, py] = project(base, lon.value(idx), lat.value(idx));
      const r = [1, px, py];
      const fi = x / stride;
      const fj = y / stride;
      pts.push([px, py, fi, fj]);
      for (let a = 0; a < 3; a++) {
        Ati[a]! += r[a]! * fi;
        Atj[a]! += r[a]! * fj;
        for (let b = 0; b < 3; b++) AtA[a]![b]! += r[a]! * r[b]!;
      }
    }
  }
  const affI = solve3(AtA, Ati);
  const affJ = solve3(AtA, Atj);
  if (!affI || !affJ) return null;
  let maxError = 0;
  for (const [px, py, fi, fj] of pts) {
    const ei = affI[0] + affI[1] * px + affI[2] * py - fi;
    const ej = affJ[0] + affJ[1] * px + affJ[2] * py - fj;
    maxError = Math.max(maxError, Math.hypot(ei, ej));
  }
  if (maxError > 0.1) return null;
  return { ...base, affI, affJ, maxError };
}

/** Level spacing, if the levels are evenly spaced (the shader assumes it). */
export function uniformLevels(levels: number[]): { z0: number; dz: number } | null {
  if (levels.length < 2) return null;
  const dz = levels[1]! - levels[0]!;
  if (!(dz > 0)) return null;
  for (let k = 1; k < levels.length; k++) {
    if (Math.abs(levels[k]! - levels[0]! - k * dz) > 1) return null;
  }
  return { z0: levels[0]!, dz };
}
