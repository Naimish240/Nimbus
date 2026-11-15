import { describe, expect, it } from "vitest";
import {
  FLASH_S,
  flashAlpha,
  flashPeriodS,
  pickStrokes,
  pinStrokes,
  rng,
  stormLevel,
  strokeCount,
  strokePath,
  type StormCell,
} from "@/lib/storm";

const cell = (lon: number, lat: number, pod: number): StormCell => ({
  lon,
  lat,
  pod,
  groundM: 200,
  originM: 6000,
});

describe("strokeCount", () => {
  it("is zero below the threshold and about 6 / 20 at 40 / 80 %", () => {
    expect(strokeCount(0)).toBe(0);
    expect(strokeCount(39)).toBe(0);
    expect(strokeCount(40)).toBe(6);
    expect(strokeCount(80)).toBe(20);
    expect(strokeCount(100)).toBeGreaterThanOrEqual(20);
  });
  it("never falls as the score rises", () => {
    let prev = 0;
    for (let p = 0; p <= 100; p++) {
      const n = strokeCount(p);
      expect(n).toBeGreaterThanOrEqual(prev);
      prev = n;
    }
  });
});

describe("flashPeriodS", () => {
  it("flashes faster as the score rises", () => {
    expect(flashPeriodS(40)).toBeCloseTo(3.5);
    expect(flashPeriodS(100)).toBeCloseTo(1);
    expect(flashPeriodS(70)).toBeLessThan(flashPeriodS(50));
  });
});

describe("pickStrokes", () => {
  const cells = [cell(77, 28, 90), cell(78, 28, 45), cell(80, 25, 30)];

  it("returns the requested number, all inside a stormy cell's area", () => {
    const strokes = pickStrokes(cells, 20, rng(1), 0.25);
    expect(strokes).toHaveLength(20);
    for (const s of strokes) {
      const near = cells
        .filter((c) => c.pod >= 40)
        .some((c) => Math.abs(s.lon - c.lon) <= 0.125 && Math.abs(s.lat - c.lat) <= 0.125);
      expect(near).toBe(true);
    }
  });

  it("never draws in cells below the threshold", () => {
    const strokes = pickStrokes(cells, 200, rng(2));
    expect(strokes.some((s) => Math.abs(s.lon - 80) < 0.2)).toBe(false);
  });

  it("favours the heart of the storm", () => {
    const strokes = pickStrokes(cells, 400, rng(3));
    const hot = strokes.filter((s) => s.lon < 77.5).length;
    expect(hot).toBeGreaterThan(strokes.length - hot);
  });

  it("starts at least 3 km above the ground and is repeatable per seed", () => {
    const low = pickStrokes([{ ...cell(77, 28, 80), originM: 500 }], 5, rng(4));
    expect(low.every((s) => s.originM - s.groundM >= 3000)).toBe(true);
    expect(pickStrokes(cells, 5, rng(9))).toEqual(pickStrokes(cells, 5, rng(9)));
    expect(pickStrokes(cells, 5, rng(9))).not.toEqual(pickStrokes(cells, 5, rng(10)));
  });

  it("gives nothing for an empty or too-calm area", () => {
    expect(pickStrokes([], 5, rng(1))).toEqual([]);
    expect(pickStrokes([cell(0, 0, 20)], 5, rng(1))).toEqual([]);
  });
});

describe("pinStrokes", () => {
  it("scatters inside a disc around the pin", () => {
    const pin = { lat: 28.6, lon: 77.2 };
    for (const s of pinStrokes(pin, 50, 40, rng(5), 0.3)) {
      expect(
        Math.hypot(s.lat - pin.lat, (s.lon - pin.lon) * Math.cos((pin.lat * Math.PI) / 180)),
      ).toBeLessThanOrEqual(0.3001);
    }
  });
});

describe("stormLevel", () => {
  it("is driven by the highest score in the area", () => {
    expect(stormLevel([cell(0, 0, 45), cell(1, 0, 82)])).toEqual({
      pod: 82,
      count: strokeCount(82),
    });
    expect(stormLevel([])).toEqual({ pod: 0, count: 0 });
  });
});

describe("strokePath", () => {
  const stroke = { lon: 77, lat: 28, groundM: 200, originM: 6200, pod: 70, seed: 123 };

  it("runs from the cloud down to the terrain, heights scaled by the exaggeration", () => {
    for (const exag of [1, 8]) {
      const { main } = strokePath(stroke, exag);
      expect(main[2]).toBe(6200 * exag);
      expect(main.at(-1)).toBe(200 * exag);
      const heights = main.filter((_, i) => i % 3 === 2);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(200 * exag);
      expect(heights.length).toBeGreaterThanOrEqual(10);
    }
  });

  it("wanders sideways but stays close to the strike point", () => {
    const { main } = strokePath(stroke, 1);
    const lons = main.filter((_, i) => i % 3 === 0);
    const lats = main.filter((_, i) => i % 3 === 1);
    expect(Math.max(...lons) - Math.min(...lons)).toBeGreaterThan(0);
    expect(Math.max(...lons.map((l) => Math.abs(l - 77)))).toBeLessThan(0.1);
    expect(Math.max(...lats.map((l) => Math.abs(l - 28)))).toBeLessThan(0.1);
  });

  it("has one or two branches that leave the path and end above the ground", () => {
    const { main, branches } = strokePath(stroke, 1);
    expect(branches.length).toBeGreaterThanOrEqual(1);
    expect(branches.length).toBeLessThanOrEqual(2);
    for (const b of branches) {
      expect(b.length).toBeGreaterThanOrEqual(12);
      expect(b.at(-1)!).toBeGreaterThanOrEqual(200);
      const start = [b[0], b[1], b[2]];
      const onMain = Array.from({ length: main.length / 3 }, (_, i) =>
        main.slice(i * 3, i * 3 + 3),
      );
      expect(onMain.some((p) => p[0] === start[0] && p[1] === start[1] && p[2] === start[2])).toBe(
        true,
      );
    }
  });

  it("is the same every time for one seed", () => {
    expect(strokePath(stroke, 1)).toEqual(strokePath(stroke, 1));
  });
});

describe("flashAlpha", () => {
  it("is dark most of the time and bright for a short flash each period", () => {
    const period = 2;
    let lit = 0;
    const steps = 4000;
    for (let i = 0; i < steps; i++)
      if (flashAlpha((i / steps) * period * 10, 0.3, period, 5) > 0) lit++;
    expect(lit / steps).toBeCloseTo(FLASH_S / period, 1);
  });
  it("flashes with a bright or a dim intensity", () => {
    const seen = new Set<number>();
    for (let c = 0; c < 60; c++) seen.add(flashAlpha(c * 2 + 0.05, 0, 2, 11));
    expect([...seen].sort()).toEqual([0.4, 1]);
  });
});
