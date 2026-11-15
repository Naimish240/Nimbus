/** "Now" for the first step, "+6h" for later ones. */
export function stepLabel(index: number, stepHours: number): string {
  return index === 0 ? "Now" : `+${index * stepHours}h`;
}

export function formatClock(d: Date): string {
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDay(d: Date): string {
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

/** "00Z 15 Nov" for a cycle's init time. */
export function formatCycle(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${hh}Z ${d.getUTCDate()} ${d.toLocaleString("en", { month: "short", timeZone: "UTC" })}`;
}
