/** Tileable 3D noise for cloud shapes, the kind used by real-time volumetric cloud renderers:
 *  Perlin-Worley for the billowy base shape, and Worley at three frequencies for eroding the
 *  edges into wisps. 64³ voxels, packed as 8 x 8 tiles of 66 x 66 texels (one texel of wrapped
 *  padding on each side, so bilinear filtering never seams). RGBA bytes:
 *    R = Perlin-Worley, G/B/A = Worley at 4, 8 and 16 cells per period.
 *  Computed once (about a quarter of a second) and cached. */

export const NOISE_SIZE = 64;
export const NOISE_TILE = NOISE_SIZE + 2;
export const NOISE_TILES_PER_ROW = 8;
export const NOISE_ATLAS = NOISE_TILE * NOISE_TILES_PER_ROW; // 528

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Worley (cellular) noise, periodic: `cells` cells per period, one random point per cell.
 *  Returns 1 - distance to the nearest point (in cell units), so cell centres are bright. */
function makeWorley(cells: number, seed: number) {
  const r = rng(seed);
  const pts = new Float32Array(cells * cells * cells * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = r();
  return (x: number, y: number, z: number) => {
    const px = x * cells;
    const py = y * cells;
    const pz = z * cells;
    const cx = Math.floor(px);
    const cy = Math.floor(py);
    const cz = Math.floor(pz);
    let best = 9;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ix = (((cx + dx) % cells) + cells) % cells;
          const iy = (((cy + dy) % cells) + cells) % cells;
          const iz = (((cz + dz) % cells) + cells) % cells;
          const o = ((iz * cells + iy) * cells + ix) * 3;
          const ddx = cx + dx + pts[o]! - px;
          const ddy = cy + dy + pts[o + 1]! - py;
          const ddz = cz + dz + pts[o + 2]! - pz;
          const d = ddx * ddx + ddy * ddy + ddz * ddz;
          if (d < best) best = d;
        }
      }
    }
    return Math.max(0, 1 - Math.sqrt(best));
  };
}

/** Periodic gradient (Perlin) noise with `period` lattice cells per unit, in [0, 1]. */
function makePerlin(period: number, seed: number) {
  const r = rng(seed);
  const n = period;
  const grads = new Float32Array(n * n * n * 3);
  for (let i = 0; i < n * n * n; i++) {
    const t = r() * Math.PI * 2;
    const u = r() * 2 - 1;
    const s = Math.sqrt(1 - u * u);
    grads[i * 3] = s * Math.cos(t);
    grads[i * 3 + 1] = s * Math.sin(t);
    grads[i * 3 + 2] = u;
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const g = (ix: number, iy: number, iz: number, fx: number, fy: number, fz: number) => {
    const o = ((((iz % n) + n) % n) * n * n + (((iy % n) + n) % n) * n + (((ix % n) + n) % n)) * 3;
    return grads[o]! * fx + grads[o + 1]! * fy + grads[o + 2]! * fz;
  };
  return (x: number, y: number, z: number) => {
    const px = x * n;
    const py = y * n;
    const pz = z * n;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const iz = Math.floor(pz);
    const fx = px - ix;
    const fy = py - iy;
    const fz = pz - iz;
    const u = fade(fx);
    const v = fade(fy);
    const w = fade(fz);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const x00 = lerp(g(ix, iy, iz, fx, fy, fz), g(ix + 1, iy, iz, fx - 1, fy, fz), u);
    const x10 = lerp(
      g(ix, iy + 1, iz, fx, fy - 1, fz),
      g(ix + 1, iy + 1, iz, fx - 1, fy - 1, fz),
      u,
    );
    const x01 = lerp(
      g(ix, iy, iz + 1, fx, fy, fz - 1),
      g(ix + 1, iy, iz + 1, fx - 1, fy, fz - 1),
      u,
    );
    const x11 = lerp(
      g(ix, iy + 1, iz + 1, fx, fy - 1, fz - 1),
      g(ix + 1, iy + 1, iz + 1, fx - 1, fy - 1, fz - 1),
      u,
    );
    return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * 0.5 + 0.5;
  };
}

const remap = (x: number, a: number, b: number, c: number, d: number) =>
  c + ((x - a) / (b - a)) * (d - c);

let cached: Uint8Array | null = null;
let pending: Promise<Uint8Array> | null = null;

/** The noise atlas as RGBA bytes, NOISE_ATLAS x NOISE_ATLAS, row 0 at the bottom (v = 0). */
export function cloudNoiseAtlas(): Uint8Array {
  if (cached) return cached;
  const gen = generator();
  while (!gen.next().done) {
    /* run all slices */
  }
  return cached!;
}

/** The same, computed a few slices at a time so the page stays responsive. */
export function cloudNoiseAtlasAsync(): Promise<Uint8Array> {
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;
  pending = new Promise((resolve) => {
    const gen = generator();
    const step = () => {
      const t0 = performance.now();
      while (performance.now() - t0 < 12) {
        if (gen.next().done) {
          resolve(cached!);
          return;
        }
      }
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  });
  return pending;
}

/** Yields after each z slice; sets `cached` when done. */
function* generator(): Generator<void> {
  const N = NOISE_SIZE;
  const p1 = makePerlin(4, 11);
  const p2 = makePerlin(8, 12);
  const p3 = makePerlin(16, 13);
  const w4 = makeWorley(4, 21);
  const w8 = makeWorley(8, 22);
  const w16 = makeWorley(16, 23);
  const voxels = new Uint8Array(N * N * N * 4);
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const fx = (x + 0.5) / N;
        const fy = (y + 0.5) / N;
        const fz = (z + 0.5) / N;
        const a = w4(fx, fy, fz);
        const b = w8(fx, fy, fz);
        const c = w16(fx, fy, fz);
        const perlin = p1(fx, fy, fz) * 0.625 + p2(fx, fy, fz) * 0.25 + p3(fx, fy, fz) * 0.125;
        const wfbm = a * 0.625 + b * 0.25 + c * 0.125;
        // Perlin-Worley: Perlin's soft hills, carved into round lobes by Worley.
        const pw = Math.min(1, Math.max(0, remap(perlin, wfbm - 1, 1, 0, 1)));
        const o = ((z * N + y) * N + x) * 4;
        voxels[o] = Math.round(pw * 255);
        voxels[o + 1] = Math.round(a * 255);
        voxels[o + 2] = Math.round(b * 255);
        voxels[o + 3] = Math.round(c * 255);
      }
    }
    yield;
  }
  const W = NOISE_ATLAS;
  const out = new Uint8Array(W * W * 4);
  for (let z = 0; z < N; z++) {
    const tx = (z % NOISE_TILES_PER_ROW) * NOISE_TILE;
    const ty = Math.floor(z / NOISE_TILES_PER_ROW) * NOISE_TILE;
    for (let j = 0; j < NOISE_TILE; j++) {
      const y = (j - 1 + N) % N; // wrapped padding
      for (let i = 0; i < NOISE_TILE; i++) {
        const x = (i - 1 + N) % N;
        const src = ((z * N + y) * N + x) * 4;
        const dst = ((ty + j) * W + tx + i) * 4;
        out[dst] = voxels[src]!;
        out[dst + 1] = voxels[src + 1]!;
        out[dst + 2] = voxels[src + 2]!;
        out[dst + 3] = voxels[src + 3]!;
      }
    }
  }
  cached = out;
}
