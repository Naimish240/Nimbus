/** A colour per WRF run, so several runs on the map (and their rows in the Runs list) can be
 *  told apart. Chosen to read on light map tiles and on the dark UI. */
export const RUN_PALETTE = [
  "#0ea5e9", // sky
  "#f59e0b", // amber
  "#d946ef", // fuchsia
  "#10b981", // emerald
  "#f43f5e", // rose
  "#8b5cf6", // violet
  "#f97316", // orange
  "#65a30d", // lime
] as const;

/** FNV-1a: a small, stable string hash. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

interface RunLike {
  id: string;
  created?: string | null;
  init_time?: string | null;
}

/** Colour for each run. Every run has a preferred colour from its id; runs are placed oldest
 *  first, and a run whose colour is taken takes the next free one. So a run keeps its colour when
 *  newer runs appear, and runs shown together differ (up to the palette's size). */
export function assignRunColors(runs: RunLike[]): Map<string, string> {
  const order = [...runs].sort(
    (a, b) =>
      (a.created ?? a.init_time ?? "").localeCompare(b.created ?? b.init_time ?? "") ||
      a.id.localeCompare(b.id),
  );
  const n = RUN_PALETTE.length;
  const used = new Set<number>();
  const out = new Map<string, string>();
  for (const r of order) {
    let k = hash(r.id) % n;
    if (used.size < n) {
      while (used.has(k)) k = (k + 1) % n;
    }
    used.add(k);
    out.set(r.id, RUN_PALETTE[k]!);
  }
  return out;
}
