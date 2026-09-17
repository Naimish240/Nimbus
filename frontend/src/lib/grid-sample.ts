export type ForecastGrid = {
  model: string;
  region: string;
  bbox: [number, number, number, number];
  lats: number[];
  lons: number[];
  times: string[];
  /** [timeIndex][pointIndex] — point index = row * cols + col */
  temperature_2m: number[][];
  wind_speed_10m: number[][];
  wind_direction_10m: number[][];
  precipitation: number[][];
  cloud_cover: number[][];
  fetchedAt: string;
};

export type Field = { lats: number[]; lons: number[]; values: number[] };

export function fieldAt(grid: ForecastGrid, key: keyof ForecastGrid, t: number): Field {
  const frames = grid[key] as number[][];
  const values = frames[Math.min(Math.max(t, 0), frames.length - 1)] ?? [];
  return { lats: grid.lats, lons: grid.lons, values };
}

/** Bilinear sample of a regular lat/lon field. Returns NaN outside the grid. */
export function sampleField(field: Field, lon: number, lat: number): number {
  const { lats, lons, values } = field;
  const nx = lons.length;
  const ny = lats.length;
  if (nx < 2 || ny < 2) return Number.NaN;

  const x0 = lons[0]!;
  const dx = (lons[nx - 1]! - x0) / (nx - 1);
  const y0 = lats[0]!;
  const dy = (lats[ny - 1]! - y0) / (ny - 1);

  const fx = (lon - x0) / dx;
  const fy = (lat - y0) / dy;
  if (fx < 0 || fy < 0 || fx > nx - 1 || fy > ny - 1) return Number.NaN;

  const i = Math.min(Math.floor(fx), nx - 2);
  const j = Math.min(Math.floor(fy), ny - 2);
  const tx = fx - i;
  const ty = fy - j;

  const v = (jj: number, ii: number) => values[jj * nx + ii] ?? Number.NaN;
  const a = v(j, i);
  const b = v(j, i + 1);
  const c = v(j + 1, i);
  const d = v(j + 1, i + 1);
  if ([a, b, c, d].some((n) => !Number.isFinite(n))) {
    return Number.isFinite(a) ? a : Number.NaN;
  }
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}

/** Circular-safe sampling for wind direction (degrees, meteorological). */
export function sampleDirection(field: Field, lon: number, lat: number): number {
  const nx = field.lons.length;
  const x0 = field.lons[0]!;
  const dx = (field.lons[nx - 1]! - x0) / (nx - 1);
  const ny = field.lats.length;
  const y0 = field.lats[0]!;
  const dy = (field.lats[ny - 1]! - y0) / (ny - 1);
  const i = Math.round((lon - x0) / dx);
  const j = Math.round((lat - y0) / dy);
  if (i < 0 || j < 0 || i > nx - 1 || j > ny - 1) return Number.NaN;
  return field.values[j * nx + i] ?? Number.NaN;
}

export function nearestIndex(grid: ForecastGrid, lon: number, lat: number): number | null {
  const nx = grid.lons.length;
  const ny = grid.lats.length;
  const x0 = grid.lons[0]!;
  const dx = (grid.lons[nx - 1]! - x0) / (nx - 1);
  const y0 = grid.lats[0]!;
  const dy = (grid.lats[ny - 1]! - y0) / (ny - 1);
  const i = Math.round((lon - x0) / dx);
  const j = Math.round((lat - y0) / dy);
  if (i < 0 || j < 0 || i > nx - 1 || j > ny - 1) return null;
  return j * nx + i;
}
