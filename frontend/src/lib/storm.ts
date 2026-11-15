// Lightning strokes for a storm: how many, where they are scattered, how they flash.
//
// The score decides *whether* and *how much*; placement inside the stormy area is random, and is
// re-rolled every few seconds so strokes move around the storm instead of repeating at fixed spots.
// Pure functions only (no Cesium), so the rules are testable.

/** A column of the forecast that scores a thunderstorm. */
export interface StormCell {
  lon: number;
  lat: number;
  /** Lightning score, 0-100. */
  pod: number;
  /** Terrain height and the height a discharge starts from, m MSL. */
  groundM: number;
  originM: number;
}

export interface Stroke {
  lon: number;
  lat: number;
  groundM: number;
  /** Height the stroke starts from, m MSL (at least 3 km above the ground). */
  originM: number;
  pod: number;
  /** Per-stroke random seed: shape, flash phase and branches. */
  seed: number;
}

/** Strokes appear from this score up. The pin's score uses the same threshold. */
export const STORM_MIN_POD = 40;
/** Seconds between re-rolls of where the strokes are. */
export const REROLL_S = 4;
/** A flash is visible this long, in seconds (the baseline look). */
export const FLASH_S = 0.22;

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Strokes on screen for a score: none below 40 %, about 6 at 40 %, 20 at 80 %, 27 at 100 %. */
export function strokeCount(pod: number): number {
  if (pod < STORM_MIN_POD) return 0;
  return Math.round(6 + (clamp(pod, 40, 100) - 40) * (14 / 40));
}

/** Seconds between one stroke's flashes: 3.5 s at 40 %, down to 1 s at 100 %. */
export function flashPeriodS(pod: number): number {
  return 3.5 - 2.5 * clamp((pod - STORM_MIN_POD) / 60, 0, 1);
}

/** Small seeded generator (mulberry32), so a roll is repeatable in tests and stable per seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function strokeOrigin(groundM: number, originM: number): number {
  return Math.max(originM, groundM + 3000);
}

/**
 * Scatter strokes over the stormy cells: each stroke picks a cell with probability rising with its
 * score (squared, so the heart of a storm gets more) and lands at a random point inside it.
 * `cellDeg` is the grid spacing, the size of the random offset inside a cell.
 */
export function pickStrokes(
  cells: StormCell[],
  count: number,
  rand: () => number,
  cellDeg = 0.25,
): Stroke[] {
  const area = cells.filter((c) => c.pod >= STORM_MIN_POD);
  if (area.length === 0 || count <= 0) return [];
  const weights = area.map((c) => c.pod * c.pod);
  const total = weights.reduce((a, b) => a + b, 0);
  const out: Stroke[] = [];
  for (let i = 0; i < count; i++) {
    let r = rand() * total;
    let k = 0;
    while (k < area.length - 1 && r > weights[k]!) r -= weights[k++]!;
    const c = area[k]!;
    out.push({
      lon: c.lon + (rand() - 0.5) * cellDeg,
      lat: c.lat + (rand() - 0.5) * cellDeg,
      groundM: c.groundM,
      originM: strokeOrigin(c.groundM, c.originM),
      pod: c.pod,
      seed: Math.floor(rand() * 2 ** 32),
    });
  }
  return out;
}

/** Strokes scattered in a disc around the pin, for when there is no storm map (no volume) or the
 *  user switches the effect on. */
export function pinStrokes(
  pin: { lat: number; lon: number },
  pod: number,
  count: number,
  rand: () => number,
  radiusDeg = 0.3,
  groundM = 0,
): Stroke[] {
  const out: Stroke[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.sqrt(rand()) * radiusDeg;
    const a = rand() * Math.PI * 2;
    out.push({
      lon: pin.lon + (Math.cos(a) * r) / Math.max(0.2, Math.cos((pin.lat * Math.PI) / 180)),
      lat: pin.lat + Math.sin(a) * r,
      groundM,
      originM: strokeOrigin(groundM, groundM + 3500 + rand() * 1500),
      pod,
      seed: Math.floor(rand() * 2 ** 32),
    });
  }
  return out;
}

/** How many strokes to show and which score drives them, for an area of cells. */
export function stormLevel(cells: StormCell[]): { pod: number; count: number } {
  const pod = cells.reduce((m, c) => Math.max(m, c.pod), 0);
  return { pod, count: strokeCount(pod) };
}

const M_PER_DEG = 110_574;

/**
 * A jagged cloud-to-ground path as lon/lat/height triples, plus branches that leave it part way
 * down. Heights are multiplied by the vertical exaggeration (like the terrain), and the sideways
 * wander scales with the stroke's length so it reads at any scene scale.
 */
export function strokePath(
  s: Stroke,
  exaggeration: number,
): { main: number[]; branches: number[][] } {
  const rand = rng(s.seed);
  const top = s.originM * exaggeration;
  const bottom = s.groundM * exaggeration;
  const length = top - bottom;
  const segments = 9 + Math.floor(rand() * 4);
  const wanderM = (0.07 * length) / Math.max(1, exaggeration); // metres on the ground, per segment
  const cosLat = Math.max(0.2, Math.cos((s.lat * Math.PI) / 180));
  const step = (m: number): [number, number] => [
    (m * (rand() - 0.5) * 2) / (111_320 * cosLat),
    (m * (rand() - 0.5) * 2) / M_PER_DEG,
  ];

  const main: number[] = [s.lon, s.lat, top];
  const nodes: [number, number, number][] = [[s.lon, s.lat, top]];
  let lon = s.lon;
  let lat = s.lat;
  for (let i = 1; i <= segments; i++) {
    const [dlon, dlat] = step(wanderM);
    lon += dlon;
    lat += dlat;
    const h =
      i === segments
        ? bottom
        : top - (length * i) / segments + (rand() - 0.5) * (length / segments) * 0.4;
    const hh = i === segments ? bottom : Math.max(bottom, h);
    main.push(lon, lat, hh);
    nodes.push([lon, lat, hh]);
  }

  const branches: number[][] = [];
  const nBranches = 1 + (rand() < 0.5 ? 1 : 0);
  for (let b = 0; b < nBranches; b++) {
    const from = nodes[2 + Math.floor(rand() * (segments - 4))]!;
    const heading = rand() < 0.5 ? -1 : 1;
    const path: number[] = [from[0], from[1], from[2]];
    let bl = from[0];
    let bt = from[1];
    let bh = from[2];
    const drop = (from[2] - bottom) * (0.35 + rand() * 0.25);
    const parts = 3 + Math.floor(rand() * 2);
    for (let i = 1; i <= parts; i++) {
      const [dlon, dlat] = step(wanderM * 1.3);
      bl += dlon + (heading * wanderM * 0.8) / (111_320 * cosLat);
      bt += dlat;
      bh = from[2] - (drop * i) / parts;
      path.push(bl, bt, Math.max(bottom, bh));
    }
    branches.push(path);
  }
  return { main, branches };
}

/**
 * Brightness (0-1) of a stroke at time `t` seconds: dark, then a short flash each period, with a
 * random intensity per flash (bright or dim, as in the baseline look). `phase` offsets strokes
 * from each other.
 */
export function flashAlpha(t: number, phase: number, period: number, seed: number): number {
  const x = t + phase;
  const cycle = Math.floor(x / period);
  const into = x - cycle * period;
  if (into >= FLASH_S) return 0;
  return rng(seed + cycle * 7919)() > 0.35 ? 1 : 0.4;
}
