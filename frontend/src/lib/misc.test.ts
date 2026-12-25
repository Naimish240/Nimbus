import { describe, expect, it } from "vitest";
import { isWrf, parseSource, wrfRunId, wrfSource } from "@/lib/sources";
import {
  formatCycle,
  formatSpan,
  nearestIndex,
  stepLabel,
  stepOffsets,
  windowTimes,
} from "@/lib/time";

describe("sources", () => {
  it("tells a WRF run from a global model", () => {
    expect(isWrf("gfs")).toBe(false);
    expect(isWrf(wrfSource("abc-123"))).toBe(true);
    expect(wrfRunId("wrf:abc-123")).toBe("abc-123");
  });
  it("only restores a stored global model; new users get auto", () => {
    expect(parseSource("gfs")).toBe("gfs");
    expect(parseSource("ifs")).toBe("ifs");
    expect(parseSource("wrf:x")).toBe("auto");
    expect(parseSource(null)).toBe("auto");
  });
});

describe("time labels", () => {
  const at = (...min: number[]) => min.map((m) => new Date(Date.UTC(2026, 10, 15, 0, m)));
  it("labels steps by their time from now, evenly spaced or not", () => {
    const off = stepOffsets(at(0, 15, 30, 60, 90, 180));
    expect(off.map((_, i) => stepLabel(i, off))).toEqual([
      "Now",
      "+15m",
      "+30m",
      "+1h",
      "+1h30",
      "+3h",
    ]);
    expect(formatSpan(65)).toBe("1h05");
  });
  it("merges GFS hours with a run's half hours, from the last step that has started", () => {
    const gfs = at(0, 60, 120, 180, 240);
    const wrf = at(0, 30, 60, 90, 120);
    const now = Date.UTC(2026, 10, 15, 0, 40);
    expect(windowTimes([...gfs, ...wrf], now, 2)).toEqual(at(30, 60, 90, 120));
    expect(windowTimes([], now, 2)).toEqual([]);
  });
  it("finds the GFS hour for a step between hours", () => {
    const gfs = at(0, 60, 120);
    expect(nearestIndex(gfs, at(75)[0]!.getTime())).toBe(1);
    expect(nearestIndex(gfs, at(105)[0]!.getTime())).toBe(2);
    expect(nearestIndex(gfs, at(90)[0]!.getTime())).toBe(1); // a tie takes the earlier hour
  });
  it("shows the minutes of a valid time between hours", () => {
    expect(formatCycle("2026-11-15T06:30:00Z")).toBe("06:30Z 15 Nov");
  });
  it("formats a cycle in UTC", () => {
    expect(formatCycle("2026-11-15T06:00:00Z")).toBe("06Z 15 Nov");
  });
});
