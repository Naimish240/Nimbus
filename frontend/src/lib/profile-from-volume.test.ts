import { describe, expect, it } from "vitest";
import { nearestColumn, profileFromVolume } from "@/lib/profile-from-volume";
import { wrfVolume } from "@/test-fixtures/volumes";

describe("profileFromVolume (WRF)", () => {
  const v = wrfVolume();

  it("finds the column nearest to Delhi using the volume's own lat/lon", () => {
    const c = nearestColumn(v, { lat: 28.61, lon: 77.21 });
    expect(Math.abs(c.lat - 28.61)).toBeLessThan(0.1);
    expect(Math.abs(c.lon - 77.21)).toBeLessThan(0.1);
    // the fixture is a 30 x 40 window of the domain, and Delhi sits inside it
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x).toBeLessThan(v.nx);
    expect(c.y).toBeLessThan(v.ny);
  });

  it("returns physical surface values and a sounding going up", () => {
    const p = profileFromVolume(v, { lat: 28.61, lon: 77.21 });
    expect(p.valid_time).toBe(v.header.valid_time);
    expect(p.surface.t2m).toBeGreaterThan(5);
    expect(p.surface.t2m).toBeLessThan(40);
    expect(p.surface.rh).toBeGreaterThanOrEqual(0);
    expect(p.surface.clouds).toBeGreaterThanOrEqual(0);
    expect(p.surface.clouds).toBeLessThanOrEqual(100);
    const alts = p.sounding.map((s) => s.alt_km);
    expect(alts.length).toBeGreaterThan(20);
    expect([...alts].sort((a, b) => a - b)).toEqual(alts);
    // temperature falls through the troposphere
    expect(p.sounding.at(-1)!.temp_c).toBeLessThan(p.sounding[0]!.temp_c);
  });

  it("has no visibility, and any PoD scores it reports are percentages", () => {
    const p = profileFromVolume(v, { lat: 28.61, lon: 77.21 });
    expect(p.surface.visibility_km).toBeUndefined();
    if (p.pod) {
      for (const pod of [p.pod.lightning.pod, p.pod.rainbow.pod]) {
        expect(pod).toBeGreaterThanOrEqual(0);
        expect(pod).toBeLessThanOrEqual(100);
      }
    }
  });
});
