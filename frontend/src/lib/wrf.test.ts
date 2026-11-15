import { describe, expect, it } from "vitest";
import type { WrfLimits } from "@/lib/api-types";
import {
  defaultDraft,
  dxChoices,
  extentKm,
  framingRange,
  maxSide,
  recentCycles,
  toSubmit,
} from "@/lib/wrf";

const limits: WrfLimits = {
  max_hours: 24,
  interval_hours: 3,
  dx_m: [3000, 27000],
  points_per_side: [30, 200],
  max_points: 22500,
  max_active: 5,
  cycle_hours: [0, 6, 12, 18],
  max_age_days: 9,
};
const NOW = new Date("2026-11-15T12:30:00Z");

describe("recentCycles", () => {
  it("lists only published cycles (5 h after nominal), newest first, on the 6 h grid", () => {
    const c = recentCycles(limits, NOW);
    expect(c[0]).toBe("2026-11-15T06:00:00.000Z"); // 12z is not published until about 17z
    expect(c.every((t) => new Date(t).getUTCHours() % 6 === 0)).toBe(true);
    expect(c[0]! > c[1]!).toBe(true);
  });

  it("does not reach back further than the retention", () => {
    const c = recentCycles(limits, NOW);
    expect(new Date(c.at(-1)!).getTime()).toBeGreaterThanOrEqual(
      NOW.getTime() - 8 * 86_400_000 - 6 * 3_600_000,
    );
  });
});

describe("limits helpers", () => {
  it("caps the grid side by the total-points limit", () => {
    expect(maxSide(limits)).toBe(150);
    expect(maxSide({ ...limits, max_points: 1_000_000 })).toBe(200);
  });
  it("offers only spacings the server accepts", () => {
    expect(dxChoices({ ...limits, dx_m: [5000, 12000] })).toEqual([5, 9, 12]);
  });
});

describe("a draft", () => {
  it("defaults to the 9 km, 100 point, 6 h Delhi-style run and picks tropical physics in the tropics", () => {
    const d = defaultDraft(20.6, 79, limits, NOW);
    expect([d.dxKm, d.points, d.hours]).toEqual([9, 100, 6]);
    expect(d.physics).toBe("tropical");
    expect(defaultDraft(45, 10, limits, NOW).physics).toBe("CONUS");
  });

  it("becomes a request with SI units and an end time", () => {
    const d = { ...defaultDraft(28.612, 77.2099, limits, NOW), label: " Delhi " };
    const r = toSubmit(d);
    expect(r).toMatchObject({
      label: "Delhi",
      grid_dx_m: 9000,
      e_we: 100,
      e_sn: 100,
      center_lat: 28.612,
      center_lon: 77.21,
    });
    expect(new Date(r.end_time).getTime() - new Date(r.start_time).getTime()).toBe(6 * 3_600_000);
    expect(toSubmit({ ...d, label: "  " })).not.toHaveProperty("label");
  });

  it("frames a domain with some margin", () => {
    expect(extentKm({ dxKm: 9, points: 100 } as never)).toBe(900);
    expect(framingRange(900)).toBe(1_260_000);
  });
});
