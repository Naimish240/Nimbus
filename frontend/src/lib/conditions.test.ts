import { describe, expect, it } from "vitest";
import type { PointHour } from "@/lib/api-types";
import {
  compass,
  conditionOf,
  currentIndex,
  dailySummaries,
  feelsLike,
  sunElevation,
} from "@/lib/conditions";

const hour = (time: string, p: Partial<PointHour> = {}): PointHour => ({
  time,
  source: "gfs",
  run_id: null,
  t2: 20,
  rh2: 50,
  wind_speed: 2,
  wind_dir: 0,
  precip: 0,
  cloud: 0,
  vis: 20000,
  cape: 0,
  ...p,
});
const DELHI = { lat: 28.61, lon: 77.21 };

describe("conditions", () => {
  it("knows day from night", () => {
    expect(sunElevation(Date.parse("2026-11-16T06:30:00Z"), DELHI.lat, DELHI.lon)).toBeGreaterThan(
      40,
    );
    expect(sunElevation(Date.parse("2026-11-16T20:00:00Z"), DELHI.lat, DELHI.lon)).toBeLessThan(
      -30,
    );
  });

  it("puts precipitation before cloud and visibility", () => {
    const noon = "2026-11-16T06:30:00Z";
    expect(conditionOf(hour(noon), DELHI.lat, DELHI.lon).text).toBe("Sunny");
    expect(conditionOf(hour("2026-11-16T20:00:00Z"), DELHI.lat, DELHI.lon).text).toBe("Clear");
    expect(conditionOf(hour(noon, { cloud: 95 }), DELHI.lat, DELHI.lon).key).toBe("overcast");
    expect(conditionOf(hour(noon, { precip: 2, cloud: 100 }), DELHI.lat, DELHI.lon).key).toBe(
      "rain",
    );
    expect(conditionOf(hour(noon, { precip: 2, cape: 1500 }), DELHI.lat, DELHI.lon).key).toBe(
      "thunder",
    );
    expect(conditionOf(hour(noon, { precip: 1, t2: -2 }), DELHI.lat, DELHI.lon).key).toBe("snow");
    expect(conditionOf(hour(noon, { vis: 400, rh2: 98 }), DELHI.lat, DELHI.lon).key).toBe("fog");
    expect(conditionOf(hour(noon, { vis: 2000, rh2: 40 }), DELHI.lat, DELHI.lon).key).toBe("haze");
  });

  it("feels like and compass", () => {
    expect(feelsLike(35, 60, 1)).toBeGreaterThan(40);
    expect(feelsLike(0, 50, 10)).toBeLessThan(-4);
    expect(feelsLike(20, 50, 3)).toBe(20);
    expect(compass(0)).toBe("N");
    expect(compass(225)).toBe("SW");
    expect(compass(359)).toBe("N");
  });

  it("summarises days and ignores a single wet hour", () => {
    const start = Date.parse("2026-11-16T00:00:00Z");
    const hours = Array.from({ length: 48 }, (_, i) =>
      hour(new Date(start + i * 3_600_000).toISOString(), {
        t2: 10 + (i % 24) / 2,
        precip: i === 8 ? 3 : 0,
      }),
    );
    const days = dailySummaries(hours, DELHI.lat, DELHI.lon, start);
    expect(days[0]?.label).toBe("Today");
    const total = days.reduce((s, d) => s + d.precip, 0);
    expect(total).toBeCloseTo(3);
    expect(days.every((d) => d.condition.key !== "rain")).toBe(true);
    expect(currentIndex(hours, start + 5.5 * 3_600_000)).toBe(5);
  });

  it.each([15, 30, 60, 180])("gives the same daily totals from %i minute steps", (step) => {
    const start = new Date(2026, 10, 16).getTime(); // local midnight, as days are local
    const n = (24 * 60) / step;
    const series = Array.from({ length: n }, (_, i) =>
      hour(new Date(start + i * step * 60_000).toISOString(), { precip: 1 }),
    );
    const [day] = dailySummaries(series, DELHI.lat, DELHI.lon, start);
    expect(day?.precip).toBeCloseTo(24);
    expect(day?.hours).toBe(24);
  });

  it("does not call a day rainy for one wet hour of 15 minute steps", () => {
    const start = Date.parse("2026-11-16T03:00:00Z");
    const series = Array.from({ length: 32 }, (_, i) =>
      hour(new Date(start + i * 15 * 60_000).toISOString(), { precip: i >= 8 && i < 12 ? 2 : 0 }),
    );
    const days = dailySummaries(series, DELHI.lat, DELHI.lon, start);
    expect(days.every((d) => d.condition.key !== "rain")).toBe(true);
    expect(days.reduce((s, d) => s + d.precip, 0)).toBeCloseTo(2);
  });
});
