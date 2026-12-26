import { describe, expect, it } from "vitest";
import { changed, frameDue, IDLE_MS, renderIntervalMs } from "./render-driver";
import { createGovernor, SCALE_FLOOR, SCALE_STEP, WINDOW } from "./render-governor";
import { FLASH_S } from "@/lib/storm";

/** Screen refreshes between drawn frames on a 60 Hz screen. */
function framesBetween(intervalMs: number, refresh = 1000 / 60) {
  let n = 0;
  while (!frameDue(n * refresh, refresh, intervalMs)) n++;
  return n + 1;
}

describe("render rate", () => {
  it("rests when all is still", () => {
    for (const d of ["desktop", "phone", "lite"] as const)
      expect(renderIntervalMs(false, d)).toBe(IDLE_MS);
  });

  it("draws every frame on desktop, 30 a second on phones and 20 on cheap ones", () => {
    expect(framesBetween(renderIntervalMs(true, "desktop"))).toBe(1);
    expect(framesBetween(renderIntervalMs(true, "phone"))).toBe(2);
    expect(framesBetween(renderIntervalMs(true, "lite"))).toBe(3);
  });

  it("shows every lightning flash for several frames", () => {
    const slowest = framesBetween(renderIntervalMs(true, "lite")) / 60;
    expect(FLASH_S / slowest).toBeGreaterThan(4);
  });

  it("holds the rate on a fast screen", () => {
    expect(framesBetween(1000 / 30, 1000 / 120)).toBe(4);
  });
});

describe("changed", () => {
  it("is true the first time and after a difference only", () => {
    const last: number[] = [];
    expect(changed(last, [1, 2])).toBe(true);
    expect(changed(last, [1, 2])).toBe(false);
    expect(changed(last, [1, 3])).toBe(true);
    expect(changed(last, [1, 3])).toBe(false);
  });
});

describe("resolution governor", () => {
  /** Feed frames until the scale changes; `clock` keeps running between calls. */
  const clock = { now: 0 };
  const run = (g: ReturnType<typeof createGovernor>, ms: number, frames: number) => {
    const seen: number[] = [];
    for (let i = 0; i < frames; i++) {
      clock.now += ms;
      const next = g.sample(ms, clock.now);
      if (next !== null) seen.push(next);
    }
    return seen;
  };

  it("steps down under slow frames, to the floor and no lower", () => {
    const g = createGovernor(1, 1.5);
    expect(run(g, 60, WINDOW)).toEqual([1 - SCALE_STEP]);
    run(g, 60, 2000);
    expect(g.scale).toBe(SCALE_FLOOR);
  });

  it("ignores hitches, odd slow frames and middling times", () => {
    const g = createGovernor(1, 1.5);
    expect(run(g, 3000, 200)).toEqual([]);
    for (let i = 0; i < 200; i++) run(g, i % 5 === 0 ? 120 : 30, 1);
    expect(g.scale).toBe(1);
  });

  it("climbs back slowly when there is time to spare, up to the ceiling", () => {
    const g = createGovernor(1, 1.25);
    expect(run(g, 16, WINDOW * 2)).toEqual([]);
    run(g, 16, 2000);
    expect(g.scale).toBe(1.25);
  });

  it("does not swing between a size that is fast and the next that is slow", () => {
    const g = createGovernor(1, 1.5);
    let changes = 0;
    // Five minutes on a phone that manages 1.0 easily and nothing above it.
    for (const end = clock.now + 300_000; clock.now < end;)
      changes += run(g, g.scale > 1 ? 60 : 16, 1).length;
    expect(changes).toBeLessThan(10);
  });
});
