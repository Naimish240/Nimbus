import { describe, expect, it } from "vitest";
import { assignRunColors, RUN_PALETTE } from "@/lib/run-colors";

const run = (id: string, created: string) => ({ id, created });

describe("run colours", () => {
  it("gives runs shown together different colours", () => {
    const runs = Array.from({ length: 8 }, (_, i) => run(`run-${i}`, `2026-11-17T0${i}:00:00Z`));
    const colours = assignRunColors(runs);
    expect(new Set(colours.values()).size).toBe(8);
    for (const c of colours.values()) expect(RUN_PALETTE).toContain(c);
  });

  it("keeps a run's colour when newer runs appear", () => {
    const a = run("aa49d6-1", "2026-11-17T00:00:00Z");
    const b = run("7eb356-2", "2026-11-17T01:00:00Z");
    const before = assignRunColors([a, b]);
    const after = assignRunColors([a, b, run("c0ffee-3", "2026-11-17T02:00:00Z")]);
    expect(after.get(a.id)).toBe(before.get(a.id));
    expect(after.get(b.id)).toBe(before.get(b.id));
  });

  it("is the same whatever order the list comes in", () => {
    const runs = [
      run("x1", "2026-11-17T00:00:00Z"),
      run("y2", "2026-11-17T01:00:00Z"),
      run("z3", "2026-11-17T02:00:00Z"),
    ];
    expect([...assignRunColors(runs)].sort()).toEqual(
      [...assignRunColors([...runs].reverse())].sort(),
    );
  });

  it("still colours more runs than the palette has", () => {
    const runs = Array.from({ length: 11 }, (_, i) =>
      run(`r${i}`, `2026-11-17T${String(i).padStart(2, "0")}:00:00Z`),
    );
    expect(assignRunColors(runs).size).toBe(11);
  });
});
