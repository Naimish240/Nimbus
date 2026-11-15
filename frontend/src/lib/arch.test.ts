import { describe, expect, it } from "vitest";
import { archFrame, archVertices, bowColor, skyAlpha, spectrum } from "@/lib/arch";

describe("archFrame", () => {
  it("is about a third of the camera range across, and grows with the range", () => {
    const f = archFrame(30_000);
    expect(f.radiusM * 2).toBeCloseTo(10_000);
    expect(archFrame(60_000).radiusM).toBeCloseTo(2 * f.radiusM);
    expect(f.distanceM).toBeGreaterThan(f.radiusM); // stands clear of the pin
  });
});

describe("archVertices", () => {
  const frame = archFrame(30_000);

  it("is a semicircle: it sweeps 180 degrees, apex at the radius, both feet on the ground", () => {
    const v = archVertices(90, frame, 1, 1, 1, 91); // one ring at the outer radius
    expect(v).toHaveLength(91);
    expect(v[0]!.u).toBeCloseTo(0, 6);
    expect(v.at(-1)!.u).toBeCloseTo(0, 6);
    expect(Math.max(...v.map((p) => p.u))).toBeCloseTo(frame.radiusM, 3);
    expect(v.every((p) => p.u >= -1e-6)).toBe(true); // never below the ground
    // chord between the feet is the diameter: not a full ring
    const [a, b] = [v[0]!, v.at(-1)!];
    expect(Math.hypot(a.e - b.e, a.n - b.n)).toBeCloseTo(2 * frame.radiusM, 3);
  });

  it("never closes into a ring, at any ring radius", () => {
    const v = archVertices(200, frame, 0.5, 1, 6, 40);
    expect(v.every((p) => p.u >= -1e-6)).toBe(true);
    const first = v.filter((p) => p.s === 0);
    const last = v.filter((p) => p.s === 1);
    expect(first.every((p, i) => Math.hypot(p.e - last[i]!.e, p.n - last[i]!.n) > 1)).toBe(true);
  });

  it("stands in the direction of the antisolar azimuth", () => {
    for (const az of [0, 45, 90, 180, 270, 333]) {
      const v = archVertices(az, frame, 1, 1, 1, 21);
      const top = v[10]!; // theta = 90 degrees, the middle of the arch
      const bearing = ((Math.atan2(top.e, top.n) * 180) / Math.PI + 360) % 360;
      expect(bearing).toBeCloseTo(az, 4);
      expect(Math.hypot(top.e, top.n)).toBeCloseTo(frame.distanceM, 3);
    }
  });

  it("faces the pin: the arch plane is perpendicular to the antisolar direction", () => {
    const v = archVertices(90, frame, 1, 1, 1, 21);
    const feet = [v[0]!, v.at(-1)!];
    // for azimuth 90 (east) the feet differ in north, not in east
    expect(feet[0]!.e).toBeCloseTo(feet[1]!.e, 3);
    expect(Math.abs(feet[0]!.n - feet[1]!.n)).toBeGreaterThan(frame.radiusM);
  });
});

describe("colours", () => {
  it("runs from violet inside to red outside", () => {
    const [r0, , b0] = spectrum(0);
    const [r1, , b1] = spectrum(1);
    expect(b0).toBeGreaterThan(r0 / 2); // violet is blue-heavy
    expect(r1).toBeGreaterThan(b1 * 3); // red
    // smooth: neighbouring samples are close
    for (let t = 0; t < 1; t += 0.02) {
      const a = spectrum(t);
      const b = spectrum(t + 0.02);
      expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(40);
    }
  });

  it("has soft edges, fades toward the ground, and reverses for the secondary bow", () => {
    const mid = bowColor({ t: 0.5, s: 0.5 }, 1, false).alpha;
    expect(bowColor({ t: 0, s: 0.5 }, 1, false).alpha).toBeLessThan(0.15 * mid);
    expect(bowColor({ t: 1, s: 0.5 }, 1, false).alpha).toBeLessThan(0.15 * mid);
    expect(bowColor({ t: 0.5, s: 0 }, 1, false).alpha).toBeLessThan(0.2 * mid);
    expect(bowColor({ t: 0.9, s: 0.5 }, 1, true).rgb).toEqual(spectrum(0.1));
    expect(bowColor({ t: 0.5, s: 0.5 }, 0.3, false).alpha).toBeCloseTo(0.3 * mid);
  });

  it("brightens the sky inside the arc toward the rim", () => {
    expect(skyAlpha(0)).toBe(0);
    expect(skyAlpha(1)).toBeCloseTo(0.12);
    expect(skyAlpha(0.8)).toBeGreaterThan(skyAlpha(0.4));
  });
});
