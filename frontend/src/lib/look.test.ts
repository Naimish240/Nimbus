import { describe, expect, it } from "vitest";
import { angles, direction, levelLook, lookFromPhone, project, rotateLook } from "./look";
import { moonPosition } from "./moon";
import { solarPosition } from "./sun";

describe("looking around", () => {
  it("reads where an upright phone points", () => {
    // Upright (beta 90), the back faces north at alpha 0 and west at alpha 90 (alpha runs anticlockwise).
    const north = lookFromPhone(0, 90, 0, 0);
    expect(angles(north.dir).elevation).toBeCloseTo(0);
    expect(north.dir[1]).toBeCloseTo(1);
    expect(north.up[2]).toBeCloseTo(1);
    expect(angles(lookFromPhone(90, 90, 0, 0).dir).azimuth).toBeCloseTo(270);
    // Tipped back it looks up; flat on a table, down.
    expect(angles(lookFromPhone(0, 130, 0, 0).dir).elevation).toBeCloseTo(40);
    expect(lookFromPhone(0, 0, 0, 0).dir[2]).toBeCloseTo(-1);
  });

  it("keeps the horizon level with the phone on its side", () => {
    // Turned anticlockwise onto its left side: gamma -90, and the screen's angle is 90.
    const l = lookFromPhone(0, 0, -90, 90);
    expect(angles(l.dir).elevation).toBeCloseTo(0);
    expect(l.up[2]).toBeCloseTo(1);
  });

  it("turns clockwise", () => {
    expect(angles(rotateLook(levelLook(350, 10), 30).dir)).toEqual({
      azimuth: expect.closeTo(20),
      elevation: expect.closeTo(10),
    });
  });

  it("puts directions on the screen, and says which way to turn", () => {
    const l = levelLook(90, 0);
    expect(project(direction(90, 0), l, 60, 400, 800)).toMatchObject({
      x: expect.closeTo(200),
      y: expect.closeTo(400),
    });
    expect(project(direction(90, 30), l, 60, 400, 800).y).toBeCloseTo(0); // half the long side
    expect(project(direction(95, 0), l, 60, 400, 800)).toMatchObject({ visible: true });
    expect(project(direction(95, 0), l, 60, 400, 800).x).toBeGreaterThan(200);
    expect(project(direction(200, 0), l, 60, 400, 800)).toMatchObject({
      visible: false,
      side: "right",
    });
    expect(project(direction(0, 0), l, 60, 400, 800)).toMatchObject({
      visible: false,
      side: "left",
    });
  });
});

describe("the moon", () => {
  it("covers the sun in the eclipse of 8 April 2024 over Dallas", () => {
    const at = new Date("2024-04-08T18:42:00Z");
    const moon = moonPosition(32.78, -96.8, at);
    const sun = solarPosition(32.78, -96.8, at);
    expect(Math.abs(moon.elevation - sun.elevation)).toBeLessThan(2);
    expect(Math.abs(moon.azimuth - sun.azimuth)).toBeLessThan(4);
    expect(moon.lit).toBeLessThan(0.01);
  });
});
