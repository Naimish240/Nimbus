import { describe, expect, it } from "vitest";
import type { WrfLimits } from "@/lib/api-types";
import {
  applyPreset,
  chainText,
  chainTextYours,
  clockTime,
  defaultDraft,
  draftFromDaily,
  draftFromRun,
  fmtDx,
  framingRange,
  hourChoices,
  IFS_SEED_ENABLED,
  LATEST,
  nextDailyRun,
  presetOf,
  readyText,
  recentCycles,
  relativeTime,
  runAreaKm,
  runChainText,
  runName,
  SEED_CHOICES,
  suggestedSizeKm,
  targetDxChoices,
  toDailyOptions,
  toSubmit,
  withTargetDx,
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
  target_dx_m: [1500, 2000, 3000, 6000, 12000, 27000],
  target_size_km: [30, 1500],
  default_target: { dx_m: 2000, size_km: 120 },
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

describe("a draft", () => {
  it("defaults to the server's target (2 km, 120 km), the latest cycle, and tropical physics in the tropics", () => {
    const d = defaultDraft(20.6, 79, limits, NOW);
    expect([d.targetDxM, d.sizeKm, d.hours, d.cycle, d.mode]).toEqual([
      2000,
      120,
      12,
      LATEST,
      "run",
    ]);
    expect(d.physics).toBe("tropical");
    expect(defaultDraft(45, 10, limits, NOW).physics).toBe("CONUS");
  });

  it("preset chips set spacing and area, and are recognised again", () => {
    const d = defaultDraft(28, 77, limits, NOW);
    const q = applyPreset(d, "quick");
    expect([q.targetDxM, q.sizeKm]).toEqual([12000, 600]);
    expect(presetOf(q)).toBe("quick");
    expect(presetOf(applyPreset(d, "regional"))).toBe("regional");
    expect(presetOf(d)).toBe("local");
    expect(presetOf({ targetDxM: 3000, sizeKm: 120 })).toBe("custom");
  });

  it("a new spacing brings a sensible area", () => {
    const d = withTargetDx(defaultDraft(28, 77, limits, NOW), 12000, limits);
    expect([d.targetDxM, d.sizeKm]).toEqual([12000, 600]);
    expect(suggestedSizeKm(1500, limits)).toBe(90);
    expect(suggestedSizeKm(1500, { ...limits, target_size_km: [120, 1500] })).toBe(120);
  });

  it("lists the server's spacings and formats them", () => {
    expect(targetDxChoices(limits)).toEqual([1500, 2000, 3000, 6000, 12000, 27000]);
    expect(fmtDx(1500)).toBe("1.5 km");
    expect(fmtDx(3000)).toBe("3 km");
  });

  it("becomes a request with the target grid, no legacy grid fields, and the latest cycle", () => {
    const d = { ...defaultDraft(28.612, 77.2099, limits, NOW), name: " Delhi " };
    const r = toSubmit(d, limits, NOW);
    expect(r).toMatchObject({
      name: "Delhi",
      projection: "auto",
      seed_model: "gfs",
      target_dx_m: 2000,
      target_size_km: 120,
      center_lat: 28.612,
      center_lon: 77.21,
      start_time: "2026-11-15T06:00:00.000Z",
    });
    expect(r).not.toHaveProperty("grid_dx_m");
    expect(r).not.toHaveProperty("e_we");
    expect(new Date(r.end_time).getTime() - new Date(r.start_time).getTime()).toBe(12 * 3_600_000);
    expect(toSubmit({ ...d, name: "  " }, limits, NOW)).not.toHaveProperty("name");
    expect(toSubmit({ ...d, cycle: "2026-11-14T00:00:00.000Z" }, limits, NOW).start_time).toBe(
      "2026-11-14T00:00:00.000Z",
    );
  });

  it("becomes the daily options with the target and a name prefix", () => {
    const d = { ...defaultDraft(28, 77, limits, NOW, "daily"), name: "Home", hours: 24 };
    expect(toDailyOptions(d)).toEqual({
      hours: 24,
      projection: "auto",
      seed_model: "gfs",
      target_dx_m: 2000,
      target_size_km: 120,
      name_prefix: "Home",
    });
  });

  it("frames a domain with some margin", () => {
    expect(framingRange(900)).toBe(1_260_000);
  });
});

describe("levels text", () => {
  const doms = [
    { dx_m: 18000, size_km: 1080 },
    { dx_m: 6000, size_km: 360 },
    { dx_m: 2000, size_km: 120 },
  ];
  it("chains the levels outermost first", () => {
    expect(chainText(doms)).toBe("18 km · 1080 km → 6 km · 360 km → 2 km · 120 km");
    expect(chainTextYours(doms)).toBe("18 km · 1080 km → 6 km · 360 km → 2 km · 120 km (yours)");
    expect(chainText([])).toBe("");
  });

  it("describes a run from its levels, else its target, else its outermost grid", () => {
    const levels = [
      {
        domain: "d01" as const,
        bbox: [76, 20, 86, 36] as [number, number, number, number],
        dx_m: 18000,
      },
      {
        domain: "d02" as const,
        bbox: [80.5, 26.5, 81.5, 27.5] as [number, number, number, number],
        dx_m: 6000.2,
      },
    ];
    const base = { grid_dx_m: 18000, e_we: 61, target_dx_m: null, target_size_km: null };
    expect(runChainText({ ...base, levels })).toBe("18 km · 980 km → 6 km · 100 km");
    expect(runChainText({ ...base, target_dx_m: 2000, target_size_km: 120 })).toBe("2 km · 120 km");
    expect(
      runChainText({ grid_dx_m: 9000, e_we: 101, target_dx_m: null, target_size_km: null }),
    ).toBe("9 km · 900 km");
    expect(
      runChainText({ grid_dx_m: null, e_we: null, target_dx_m: null, target_size_km: null }),
    ).toBeNull();
  });
});

describe("time to finish", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  it("says the clock time it will be ready", () => {
    expect(clockTime(Date.parse("2026-11-17T13:40:00Z"), "UTC")).toBe("13:40");
    expect(readyText(100, now, 0, "UTC")).toBe("ready about 13:40");
    expect(readyText(0.2, now, 0, "UTC")).toBe("ready about 12:01");
  });
  it("says after the queue when runs are ahead", () => {
    expect(readyText(30, now, 2, "UTC")).toBe("after the queue (2 runs ahead), then about 30 min");
    expect(readyText(30, now, 1, "UTC")).toContain("1 run ahead");
  });
  it("finds the next daily run after the cycle is published", () => {
    expect(nextDailyRun(0, "gfs", new Date("2026-11-17T03:00:00Z"))).toBe(
      "2026-11-17T05:00:00.000Z",
    );
    expect(nextDailyRun(0, "gfs", new Date("2026-11-17T06:00:00Z"))).toBe(
      "2026-11-18T05:00:00.000Z",
    );
  });
});

describe("run again and make daily", () => {
  const pin = { lat: 10, lon: 10 };
  const run = {
    center_lat: 28.61,
    center_lon: 77.21,
    seed_model: "ifs",
    projection: "mercator" as const,
    physics_suite: "tropical",
    duration_h: 36,
    grid_dx_m: 18000,
    e_we: 61,
    target_dx_m: null,
    target_size_km: null,
    levels: [
      {
        domain: "d01" as const,
        bbox: [71, 18, 83, 39] as [number, number, number, number],
        dx_m: 18000,
      },
      {
        domain: "d03" as const,
        bbox: [76.6, 28.0, 77.8, 29.1] as [number, number, number, number],
        dx_m: 2000,
      },
    ],
  };
  it("repeats the place, finest grid, seed, projection and length, from the latest cycle", () => {
    const d = draftFromRun(run, limits, "run", pin, NOW);
    expect(d).toMatchObject({
      mode: "run",
      lat: 28.61,
      lon: 77.21,
      targetDxM: 2000,
      seed: "ifs",
      projection: "mercator",
      physics: "tropical",
      hours: 24, // clamped to the limit
      cycle: LATEST,
      name: "",
    });
    expect(d.sizeKm).toBeGreaterThan(100);
    expect(d.sizeKm).toBeLessThan(140);
    expect(draftFromRun(run, limits, "daily", pin, NOW).mode).toBe("daily");
  });
  it("snaps an unlisted legacy spacing to the nearest offered one", () => {
    const d = draftFromRun(
      { ...run, levels: [], grid_dx_m: 9500, e_we: 100 },
      limits,
      "run",
      pin,
      NOW,
    );
    expect(d.targetDxM).toBe(12000);
    expect(targetDxChoices(limits)).toContain(d.targetDxM);
  });
  it("opens the daily flow filled from the stored location", () => {
    const d = draftFromDaily(
      {
        center_lat: 12,
        center_lon: 77,
        set_at: "x",
        hours: 18,
        seed_model: "ifs",
        name_prefix: "Home",
        target_dx_m: 3000,
        target_size_km: 150,
      },
      24,
      limits,
      pin,
      NOW,
    );
    expect(d).toMatchObject({
      mode: "daily",
      lat: 12,
      targetDxM: 3000,
      sizeKm: 150,
      hours: 18,
      seed: "ifs",
      name: "Home",
    });
    expect(draftFromDaily(null, 24, limits, pin, NOW)).toMatchObject({ lat: 10, hours: 24 });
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
