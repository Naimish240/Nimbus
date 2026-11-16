import { describe, expect, it } from "vitest";
import { insideBbox, pickDailyRun } from "./sources";

const delhiRun = {
  id: "d1",
  label: "daily",
  bbox: [74.1, 25.9, 80.3, 31.3] as [number, number, number, number],
  valid_times: ["2026-11-16T00:00:00Z", "2026-11-16T01:00:00Z"],
};
const t01 = Date.parse("2026-11-16T01:00:00Z");

describe("pickDailyRun: WRF where the daily run covers the pin, GFS everywhere else", () => {
  it("uses the daily run inside its area at its times", () => {
    expect(pickDailyRun("gfs", [delhiRun], { lat: 28.6, lon: 77.2 }, t01)?.id).toBe("d1");
  });

  it("falls back to GFS for another user's pin far away", () => {
    expect(pickDailyRun("gfs", [delhiRun], { lat: 51.5, lon: -0.1 }, t01)).toBeUndefined();
  });

  it("falls back to GFS outside the run's hours", () => {
    expect(
      pickDailyRun("gfs", [delhiRun], { lat: 28.6, lon: 77.2 }, Date.parse("2026-11-16T09:00:00Z")),
    ).toBeUndefined();
  });

  it("ignores one-off runs and explicit sources", () => {
    expect(
      pickDailyRun("gfs", [{ ...delhiRun, label: "my test" }], { lat: 28.6, lon: 77.2 }, t01),
    ).toBeUndefined();
    expect(pickDailyRun("ifs", [delhiRun], { lat: 28.6, lon: 77.2 }, t01)).toBeUndefined();
  });

  it("insideBbox includes the edges", () => {
    expect(insideBbox([0, 0, 1, 1], { lon: 1, lat: 0 })).toBe(true);
    expect(insideBbox([0, 0, 1, 1], { lon: 1.01, lat: 0 })).toBe(false);
  });
});
