/** Bilinear interpolation on a regular lat/lon grid (rows follow `lats`, columns `lons`; lon 0-360). */
export function bilinearInterp(
  grid: number[][],
  lats: number[],
  lons: number[],
  lat: number,
  lon: number,
): number {
  if (!lats.length || !lons.length || !grid.length) return 0;
  const nl = ((lon % 360) + 360) % 360;
  let iLo = Math.max(0, lats.length - 2);
  for (let i = 0; i < lats.length - 1; i++) {
    if (lats[i]! >= lat !== lats[i + 1]! >= lat) {
      iLo = i;
      break;
    }
  }
  let jLo = 0;
  for (let j = 0; j < lons.length - 1; j++) {
    if (lons[j]! <= nl && lons[j + 1]! >= nl) {
      jLo = j;
      break;
    }
  }
  const iHi = Math.min(iLo + 1, lats.length - 1),
    jHi = Math.min(jLo + 1, lons.length - 1);
  const ty = lats[iLo] === lats[iHi] ? 0 : (lat - lats[iLo]!) / (lats[iHi]! - lats[iLo]!);
  const tx = lons[jLo] === lons[jHi] ? 0 : (nl - lons[jLo]!) / (lons[jHi]! - lons[jLo]!);
  return (
    (grid[iLo]?.[jLo] ?? 0) * (1 - ty) * (1 - tx) +
    (grid[iLo]?.[jHi] ?? 0) * (1 - ty) * tx +
    (grid[iHi]?.[jLo] ?? 0) * ty * (1 - tx) +
    (grid[iHi]?.[jHi] ?? 0) * ty * tx
  );
}
