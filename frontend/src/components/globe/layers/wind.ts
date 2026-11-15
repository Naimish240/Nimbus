import { bilinearInterp } from "@/lib/interp";
import type {
  CesiumViewer,
  GlobeLayer,
  LayerContext,
  CesiumEntity,
} from "@/components/globe/types";

export function createWindLayer(): GlobeLayer {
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
    if (!ctx.toggles.wind) return;

    const center = ctx.center;
    const gridDim = 16;
    const span = 0.45;

    for (let i = 0; i < gridDim; i++) {
      for (let j = 0; j < gridDim; j++) {
        const originLon = center.lon - span / 2 + (i / (gridDim - 1)) * span;
        const originLat = center.lat - span / 2 + (j / (gridDim - 1)) * span;

        let u = ctx.live.u10;
        let v = ctx.live.v10;
        if (ctx.forecast.windLevels.length > 0) {
          const lvl =
            ctx.forecast.windLevels.find((l) => l.hpa === 850) ?? ctx.forecast.windLevels[0];
          if (lvl) {
            u = bilinearInterp(lvl.u, ctx.forecast.lats, ctx.forecast.lons, originLat, originLon);
            v = bilinearInterp(lvl.v, ctx.forecast.lats, ctx.forecast.lons, originLat, originLon);
          }
        }

        const speed = Math.hypot(u, v);
        if (speed < 0.4) continue;

        const dirRad = Math.atan2(v, u);
        const seed = (i * 13 + j * 29) * 0.08;

        const originCarto = C.Cartographic.fromDegrees(originLon, originLat);
        const originGroundH = viewer.scene.globe.getHeight(originCarto) ?? 0;

        let colorHex = "#34d399";
        if (speed > 15) colorHex = "#f43f5e";
        else if (speed > 10) colorHex = "#facc15";
        else if (speed > 5) colorHex = "#38bdf8";

        const strokeLen = Math.max(0.025, Math.min(0.06, speed * 0.004));

        const arrowEntity = viewer.entities.add({
          polyline: {
            positions: new C.CallbackProperty(() => {
              const t = ((performance.now() / 1000) * (0.18 + speed * 0.025) + seed) % 1.0;
              const headLon = originLon + Math.cos(dirRad) * strokeLen * (t - 0.5);
              const headLat = originLat + Math.sin(dirRad) * strokeLen * (t - 0.5);
              const tailLon = headLon - Math.cos(dirRad) * (strokeLen * 0.6);
              const tailLat = headLat - Math.sin(dirRad) * (strokeLen * 0.6);
              const h = originGroundH + 180;

              return C.Cartesian3.fromDegreesArrayHeights([
                tailLon,
                tailLat,
                h,
                headLon,
                headLat,
                h,
              ]);
            }, false),
            width: 7.0,
            material: new C.PolylineArrowMaterialProperty(
              new C.CallbackProperty(() => {
                const t = ((performance.now() / 1000) * (0.18 + speed * 0.025) + seed) % 1.0;
                const alpha = Math.sin(t * Math.PI) * 0.9;
                return C.Color.fromCssColorString(colorHex).withAlpha(Math.max(0.15, alpha));
              }, false),
            ),
          },
        });
        entities.push(arrowEntity);
      }
    }
  };

  return { build, update: build, dispose: removeAll };
}
