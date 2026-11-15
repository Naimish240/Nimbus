import type {
  CesiumViewer,
  GlobeLayer,
  LayerContext,
  CesiumEntity,
} from "@/components/globe/types";

export function createRainLayer(): GlobeLayer {
  let entities: CesiumEntity[] = [];

  const removeAll = (viewer: CesiumViewer) => {
    for (const e of entities) {
      try {
        viewer.entities.remove(e);
      } catch {
        /* viewer already torn down */
      }
    }
    entities = [];
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer } = ctx;
    removeAll(viewer);

    if (!ctx.toggles.rain) return;

    const center = ctx.center;
    const avgPrecip = ctx.live.precip ?? 0;
    const count = avgPrecip < 0.5 ? 0 : Math.round(Math.min(220, avgPrecip * 40));

    for (let n = 0; n < count; n++) {
      const angle = n * 2.399;
      const r = Math.sqrt((n + 1) / Math.max(1, count)) * 0.22;
      const streakLon = center.lon + Math.cos(angle) * r;
      const streakLat = center.lat + Math.sin(angle) * r;
      const seed = (n % 31) / 31;
      const fallSpeed = 0.6 + (n % 7) * 0.15;
      const heavy = n % 3 === 0;

      const streakEntity = viewer.entities.add({
        polyline: {
          positions: new C.CallbackProperty(() => {
            const t = ((performance.now() / 1000) * fallSpeed + seed) % 1.0;
            const topH = 2200;
            const yTop = topH * (1 - t);
            const streakLen = heavy ? 140 : 85;
            const yBot = Math.max(10, yTop - streakLen);
            const slantU = (ctx.live.u10 ?? 4) * 6e-6 * (1 - t);
            const slantV = (ctx.live.v10 ?? 3) * 5e-6 * (1 - t);

            return C.Cartesian3.fromDegreesArrayHeights([
              streakLon + slantU,
              streakLat + slantV,
              yTop,
              streakLon + slantU,
              streakLat + slantV,
              yBot,
            ]);
          }, false),
          width: heavy ? 2.6 : 1.6,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const rate = Math.max(0.6, ctx.live.precip ?? 0.6);
              const alpha = heavy
                ? Math.min(0.9, 0.5 + rate * 0.08)
                : Math.min(0.7, 0.3 + rate * 0.05);
              return C.Color.fromCssColorString(heavy ? "#ffffff" : "#bae6fd").withAlpha(alpha);
            }, false),
          ),
        },
      });
      entities.push(streakEntity);
    }
  };

  return { build, update: build, dispose: removeAll };
}
