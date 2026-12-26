import { afterEach, describe, expect, it, vi } from "vitest";
import { changeGate, direction, levelLook } from "./look";
import { nightSky } from "./night-sky";
import { aboveHills, aboveTheHills, drawSky, hills, HORIZON_STEPS } from "./sky-drawing";

const chart = nightSky(28.61, 77.21, new Date("2026-12-10T18:30:00Z"), () => 1)!;

describe("horizon masking", () => {
  it("keeps what aboveHills keeps, and is redone only when the hills change", () => {
    const ridge = new Float32Array(HORIZON_STEPS).map((_, i) => 25 + 20 * Math.sin(i / 7));
    const up = aboveTheHills(chart, ridge, 1);
    expect(new Set(up.stars)).toEqual(new Set(chart.stars.filter((s) => aboveHills(s.dir, ridge))));
    expect(new Set(up.lines)).toEqual(
      new Set(chart.lines.filter((l) => aboveHills(l.from, ridge) && aboveHills(l.to, ridge))),
    );
    expect(up.names.map((n) => n.label)).toEqual(
      chart.names.filter((n) => aboveHills(n.dir, ridge)).map((n) => n.name.toUpperCase()),
    );
    expect(up.stars.length).toBeLessThan(chart.stars.length);
    expect(aboveTheHills(chart, ridge, 1)).toBe(up);
    ridge.fill(90);
    expect(aboveTheHills(chart, ridge, 2).stars).toHaveLength(0);
  });
});

describe("redrawing", () => {
  it("is skipped while nothing changes and done when something does", () => {
    const stale = changeGate();
    const look = levelLook(10, 12);
    expect(stale(look, 65, chart)).toBe(true);
    expect(stale(levelLook(10, 12), 65, chart)).toBe(false);
    expect(stale(look, 60, chart)).toBe(true);
    expect(stale(look, 60, null)).toBe(true);
    expect(stale(levelLook(11, 12), 60, null)).toBe(true);
    expect(stale(levelLook(11, 12), 60, null)).toBe(false);
  });

  it("lets a slow pan add up, without sticking or drifting", () => {
    const stale = changeGate();
    stale(levelLook(0, 0));
    let shown = 0;
    let redraws = 0;
    for (let i = 1; i <= 1000; i++) {
      const azimuth = i * 0.005; // a quarter of what can be seen, each frame
      if (stale(levelLook(azimuth, 0))) {
        shown = azimuth;
        redraws++;
      }
      expect(azimuth - shown).toBeLessThanOrEqual(0.0201);
    }
    expect(redraws).toBeGreaterThan(190);
    expect(redraws).toBeLessThan(260);
  });
});

describe("looking for hills", () => {
  const settle = () => new Promise((r) => setTimeout(r));

  it("hides nothing until the heights and the ground are known, then asks once", async () => {
    let t = 0;
    let asked = 0;
    const around = hills(
      async (points) => (asked++, points.map(() => 1000)),
      () => t,
    );
    const before = around.step(28, 77, NaN, "terrain", 1);
    expect(around.horizon.every((h) => h === 0)).toBe(true);
    await settle();
    expect(around.step(28, 77, NaN, "terrain", 1)).toBe(before);
    const after = around.step(28, 77, 500, "terrain", 1);
    expect(after).toBeGreaterThan(before);
    expect(around.horizon.every((h) => h > 50)).toBe(true); // 500 m up, 300 m off
    for (let i = 0; i < 100; i++, t += 1000)
      expect(around.step(28, 77, 500.5, "terrain", 1)).toBe(after);
    expect(asked).toBe(1);
    around.step(28, 77, 1008, "terrain", 1); // the eye above it all
    expect(around.horizon.every((h) => h === 0)).toBe(true);
    around.step(29, 77, 500, "terrain", 1);
    around.step(29, 77, 500, "better terrain", 1);
    expect(asked).toBe(3);
  });

  it("tries again later when no heights come", async () => {
    let t = 0;
    let asked = 0;
    const around = hills(
      async () => {
        asked++;
        throw new Error("offline");
      },
      () => t,
    );
    around.step(28, 77, 500, "terrain", 1);
    await settle();
    around.step(28, 77, 500, "terrain", 1);
    t = 6000;
    around.step(28, 77, 500, "terrain", 1);
    expect(asked).toBe(2);
  });
});

describe("drawing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws each label once, and no shadows after that", () => {
    let texts = 0;
    let images = 0;
    let dots = 0;
    const context = new Proxy({} as Record<string, unknown>, {
      get: (kept, key: string) =>
        key in kept
          ? kept[key]
          : key === "fillText"
            ? () => texts++
            : key === "drawImage"
              ? () => images++
              : key === "arc"
                ? () => dots++
                : key === "measureText"
                  ? () => ({ width: 40 })
                  : () => undefined,
      set: (kept, key: string, value) => ((kept[key] = value), true),
    });
    const canvas = () =>
      ({ width: 0, height: 0, getContext: () => context }) as unknown as HTMLCanvasElement;
    vi.stubGlobal("window", { devicePixelRatio: 2, screen: { width: 1920, height: 1080 } });
    vi.stubGlobal("document", { createElement: canvas });
    const away = { dir: direction(180, -40), clear: 1 };
    const sky = {
      chart,
      sun: away,
      moon: { ...away, lit: 0.5 },
      horizon: new Float32Array(HORIZON_STEPS),
      hills: 0,
    };
    const screen = canvas();
    drawSky(screen, 400, 800, levelLook(180, 45), 65, sky);
    expect(screen.width).toBe(800);
    expect(dots).toBeGreaterThan(5);
    const first = texts;
    expect(first).toBeGreaterThan(0);
    expect(images).toBe(first);
    drawSky(screen, 400, 800, levelLook(180, 45), 65, sky);
    expect(texts).toBe(first);
    expect(images).toBe(2 * first);
  });
});
