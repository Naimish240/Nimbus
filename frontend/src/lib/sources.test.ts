import { describe, expect, it } from "vitest";
import {
  finestLevelAt,
  globalModelOf,
  insideBbox,
  parseSource,
  pickAutoRun,
  runDxAt,
  validRuns,
} from "./sources";

const delhiRun = {
  id: "d1",
  init_time: "2026-11-16T00:00:00Z",
  grid_dx_m: 6000,
  bbox: [74.1, 25.9, 80.3, 31.3] as [number, number, number, number],
  valid_times: ["2026-11-16T00:00:00Z", "2026-11-16T01:00:00Z"],
};
const t01 = Date.parse("2026-11-16T01:00:00Z");
const pin = { lat: 28.6, lon: 77.2 };

describe("pickAutoRun: WRF where a completed run covers the pin, GFS everywhere else", () => {
  it("uses a run inside its area at its times", () => {
    expect(pickAutoRun("auto", [delhiRun], pin, t01)?.id).toBe("d1");
  });

  it("falls back to GFS for another user's pin far away", () => {
    expect(pickAutoRun("auto", [delhiRun], { lat: 51.5, lon: -0.1 }, t01)).toBeUndefined();
  });

  it("falls back to GFS outside the run's hours", () => {
    expect(
      pickAutoRun("auto", [delhiRun], pin, Date.parse("2026-11-16T09:00:00Z")),
    ).toBeUndefined();
  });

  it("also uses one-off runs, but not when a source is chosen explicitly", () => {
    expect(pickAutoRun("auto", [{ ...delhiRun, id: "x" }], pin, t01)?.id).toBe("x");
    expect(pickAutoRun("gfs", [delhiRun], pin, t01)).toBeUndefined();
    expect(pickAutoRun("ifs", [delhiRun], pin, t01)).toBeUndefined();
    expect(pickAutoRun("wrf:d1", [delhiRun], pin, t01)).toBeUndefined();
  });

  it("prefers the finest grid, a nest counting as finer where it covers the pin", () => {
    const fine = { ...delhiRun, id: "fine", grid_dx_m: 3000, init_time: "2026-11-15T00:00:00Z" };
    const nested = {
      ...delhiRun,
      id: "nested",
      init_time: "2026-11-14T00:00:00Z",
      nest: { bbox: [76.5, 28, 77.9, 29.2] as [number, number, number, number], dx_m: 2000 },
    };
    expect(pickAutoRun("auto", [delhiRun, fine], pin, t01)?.id).toBe("fine");
    expect(pickAutoRun("auto", [delhiRun, fine, nested], pin, t01)?.id).toBe("nested");
    // Pin inside the parent but outside the nest: the nest does not count.
    expect(pickAutoRun("auto", [delhiRun, nested], { lat: 26.5, lon: 75 }, t01)?.id).toBe("d1");
  });

  it("breaks ties with the newest init", () => {
    const newer = { ...delhiRun, id: "newer", init_time: "2026-11-16T12:00:00Z" };
    expect(pickAutoRun("auto", [delhiRun, newer], pin, t01)?.id).toBe("newer");
  });

  it("insideBbox includes the edges", () => {
    expect(insideBbox([0, 0, 1, 1], { lon: 1, lat: 0 })).toBe(true);
    expect(insideBbox([0, 0, 1, 1], { lon: 1.01, lat: 0 })).toBe(false);
  });
});

describe("the source choice", () => {
  it("defaults new users to auto and keeps a stored gfs or ifs", () => {
    expect(parseSource(null)).toBe("auto");
    expect(parseSource("gfs")).toBe("gfs");
    expect(parseSource("ifs")).toBe("ifs");
    expect(parseSource("nonsense")).toBe("auto");
  });

  it("maps a source to its global model", () => {
    expect(globalModelOf("auto")).toBe("gfs");
    expect(globalModelOf("ifs")).toBe("ifs");
    expect(globalModelOf("wrf:abc")).toBe("gfs");
  });

  it("drops runs whose last valid time is in the past", () => {
    const now = Date.parse("2026-11-16T00:30:00Z");
    expect(validRuns([delhiRun], now)).toHaveLength(1);
    expect(validRuns([delhiRun], Date.parse("2026-11-16T01:30:00Z"))).toHaveLength(0);
    expect(validRuns([{ valid_times: [] }], now)).toHaveLength(0);
  });
});

describe("finest level at a place", () => {
  const run = {
    id: "r",
    grid_dx_m: 18000,
    bbox: [70, 15, 90, 40] as [number, number, number, number],
    levels: [
      { domain: "d01", bbox: [70, 15, 90, 40] as [number, number, number, number], dx_m: 18000 },
      { domain: "d02", bbox: [75, 25, 80, 30] as [number, number, number, number], dx_m: 6000 },
      { domain: "d03", bbox: [77, 28, 78, 29] as [number, number, number, number], dx_m: 2000 },
    ],
  };
  it("is d03 > d02 > d01 where they cover", () => {
    expect(finestLevelAt(run, { lon: 77.5, lat: 28.5 })).toEqual({ domain: "d03", dx_m: 2000 });
    expect(finestLevelAt(run, { lon: 76, lat: 26 })).toEqual({ domain: "d02", dx_m: 6000 });
    expect(finestLevelAt(run, { lon: 71, lat: 16 })).toEqual({ domain: "d01", dx_m: 18000 });
  });
  it("still understands runs with only a nest", () => {
    const { levels: _l, ...old } = run;
    expect(
      runDxAt({ ...old, nest: { bbox: [75, 25, 80, 30], dx_m: 2000 } }, { lon: 76, lat: 26 }),
    ).toBe(2000);
  });
});
