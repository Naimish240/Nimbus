import { describe, expect, it } from "vitest";
import type { WrfLimits } from "@/lib/api-types";
import {
  defaultDraft,
  dxChoices,
  extentKm,
  framingRange,
  hourChoices,
  IFS_SEED_ENABLED,
  maxSide,
  recentCycles,
  relativeTime,
  runAreaKm,
  runName,
  SEED_CHOICES,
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

describe("recentCycles by seed", () => {
  const byseed = { ...limits, max_age_days_by_seed: { gfs: 9, ifs: 3 } };
  it("IFS appears about 8 h after its time and reaches back 3 days only", () => {
    const c = recentCycles(byseed, NOW, "ifs");
    expect(c[0]).toBe("2026-11-15T00:00:00.000Z"); // 12z not out until about 20z; 06z not until 14z
    expect(new Date(c.at(-1)!).getTime()).toBeGreaterThanOrEqual(
      NOW.getTime() - 2 * 86_400_000 - 6 * 3_600_000,
    );
    expect(recentCycles(byseed, NOW, "gfs").length).toBeGreaterThan(c.length);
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
    const d = { ...defaultDraft(28.612, 77.2099, limits, NOW), name: " Delhi " };
    const r = toSubmit(d);
    expect(r).toMatchObject({
      name: "Delhi",
      projection: "auto",
      seed_model: "gfs",
      grid_dx_m: 9000,
      e_we: 100,
      e_sn: 100,
      center_lat: 28.612,
      center_lon: 77.21,
    });
    expect(new Date(r.end_time).getTime() - new Date(r.start_time).getTime()).toBe(6 * 3_600_000);
    expect(toSubmit({ ...d, name: "  " })).not.toHaveProperty("name");
  });

  it("frames a domain with some margin", () => {
    expect(extentKm({ dxKm: 9, points: 100 } as never)).toBe(900);
    expect(framingRange(900)).toBe(1_260_000);
  });
});

describe("run options and labels", () => {
  it("offers lengths in 3 h steps up to the limit", () => {
    expect(hourChoices({ ...limits, max_hours: 12, interval_hours: 3 })).toEqual([3, 6, 9, 12]);
  });

  it("enables IFS from one constant", () => {
    expect(IFS_SEED_ENABLED).toBe(true);
    expect(SEED_CHOICES.find((c) => c.id === "ifs")?.label).toBe("IFS 0.25°");
    expect(SEED_CHOICES.find((c) => c.id === "ifs")?.enabled).toBe(IFS_SEED_ENABLED);
    expect(SEED_CHOICES.find((c) => c.id === "gfs")?.enabled).toBe(true);
  });

  it("names a run by its name, else a short id", () => {
    expect(runName({ id: "abcdef123", name: " Delhi " })).toBe("Delhi");
    expect(runName({ id: "abcdef123", name: null })).toBe("Run abcdef");
  });

  it("gives a run's size in km", () => {
    expect(runAreaKm({ grid_dx_m: 6000, e_we: 100, e_sn: 80 })).toBe("600 × 480 km");
    expect(runAreaKm({ grid_dx_m: null, e_we: 100, e_sn: 80 })).toBeNull();
  });

  it("says times relative to now", () => {
    const now = Date.parse("2026-11-17T12:00:00Z");
    expect(relativeTime("2026-11-17T11:55:00Z", now)).toBe("5 min ago");
    expect(relativeTime("2026-11-17T14:00:00Z", now)).toBe("in 2 h");
    expect(relativeTime("2026-11-17T12:00:10Z", now)).toBe("just now");
    expect(relativeTime(null, now)).toBe("never");
  });
});
