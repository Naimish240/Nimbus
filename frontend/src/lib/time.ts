/** A length of time as "30m", "1h" or "1h30". */
export function formatSpan(minutes: number): string {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest}m`;
  return rest === 0 ? `${h}h` : `${h}h${String(rest).padStart(2, "0")}`;
}

/** Minutes from the first time to each time. */
export const stepOffsets = (times: Date[]): number[] =>
  times.map((t) => Math.round((t.getTime() - times[0]!.getTime()) / 60_000));

/** "Now" for the first step, "+6h" or "+1h30" for later ones. */
export function stepLabel(index: number, offsets: number[]): string {
  return index === 0 ? "Now" : `+${formatSpan(offsets[index] ?? 0)}`;
}

/** Whole hours from the current one, while the server has not said which times exist. */
export function localHours(nowMs: number, hours: number): Date[] {
  const start = new Date(nowMs);
  start.setMinutes(0, 0, 0);
  return Array.from({ length: hours + 1 }, (_, i) => new Date(start.getTime() + i * 3_600_000));
}

/** The distinct times, in order, from the last one not after now (so "Now" is the nearest
 *  published step) to `hours` later. */
export function windowTimes(all: Date[], nowMs: number, hours: number): Date[] {
  const ms = [...new Set(all.map((t) => t.getTime()))].sort((a, b) => a - b);
  const first = ms.filter((t) => t <= nowMs).pop() ?? ms[0];
  if (first === undefined) return [];
  return ms.filter((t) => t >= first && t <= first + hours * 3_600_000).map((t) => new Date(t));
}

/** Index of the time nearest to `ms` (the earlier one on a tie); 0 for an empty list. */
export function nearestIndex(times: Date[], ms: number): number {
  let best = 0;
  times.forEach((t, i) => {
    if (Math.abs(t.getTime() - ms) < Math.abs(times[best]!.getTime() - ms)) best = i;
  });
  return best;
}

export function formatClock(d: Date): string {
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDay(d: Date): string {
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

/** "00Z 15 Nov" for a cycle's init time; "00:30Z 15 Nov" for a valid time between hours. */
export function formatCycle(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, "0")}` : "";
  return `${hh}${mm}Z ${d.getUTCDate()} ${d.toLocaleString("en", { month: "short", timeZone: "UTC" })}`;
}
