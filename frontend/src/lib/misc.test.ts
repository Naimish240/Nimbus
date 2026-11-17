import { describe, expect, it } from "vitest";
import { isWrf, parseSource, wrfRunId, wrfSource } from "@/lib/sources";
import { formatCycle, stepLabel } from "@/lib/time";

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
  it("labels steps in hours from now", () => {
    expect(stepLabel(0, 3)).toBe("Now");
    expect(stepLabel(2, 3)).toBe("+6h");
  });
  it("formats a cycle in UTC", () => {
    expect(formatCycle("2026-11-15T06:00:00Z")).toBe("06Z 15 Nov");
  });
});
