// The lightning and rainbow exactly as committed in c49b061, kept so the new renderer can be compared
// against it (open the app with ?fx=classic). Delete once the owner has approved the new one.
import { groundHeight } from "@/components/globe/ground-height";
import type {
  CesiumViewer,
  GlobeLayer,
  LayerContext,
  CesiumEntity,
} from "@/components/globe/types";

// ILLUSTRATIVE ONLY. The bolts and the rainbow arc are drawn when the point's lightning or rainbow
// score is high (or the user asks for them); they are not model fields and their positions are
// not forecasts. The tooltip labels them as such.

export function createClassicLightningLayer(): GlobeLayer {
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

    if (ctx.lightning.length === 0) return;

    const center = ctx.center;
    const ground =
      (groundHeight(viewer.scene.globe, C.Cartographic.fromDegrees(center.lon, center.lat)) ?? 0) *
      ctx.exaggeration;
    const count = 10;

    for (let i = 0; i < count; i++) {
      const r = Math.sqrt(Math.random()) * 0.35;
      const angle = Math.random() * Math.PI * 2;
      const startLon = center.lon + Math.cos(angle) * r;
      const startLat = center.lat + Math.sin(angle) * r;

      const positions: number[] = [];
      let curAlt = ground + 2600 + Math.random() * 2200;
      let curLat = startLat;
      let curLon = startLon;
      positions.push(curLon, curLat, curAlt);

      while (curAlt > ground) {
        curAlt -= 250 + Math.random() * 350;
        if (curAlt < ground) curAlt = ground;
        curLat += (Math.random() - 0.5) * 0.02;
        curLon += (Math.random() - 0.5) * 0.02;
        positions.push(curLon, curLat, curAlt);
      }

      const flashOffset = Math.random() * 8;

      const streakEntity = viewer.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights(positions),
          width: 3.5,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const t = performance.now() / 1000 + flashOffset;
              const cycle = t % 3.5;
              if (cycle < 0.22) {
                const intensity = Math.random() > 0.35 ? 1.0 : 0.4;
                return C.Color.fromCssColorString("#e0f2fe").withAlpha(intensity);
              }
              return C.Color.TRANSPARENT;
            }, false),
          ),
        },
      });
      entities.push(streakEntity);
    }
  };

  return { build, update: build, dispose: removeAll, animates: () => entities.length > 0 };
}

export function createClassicRainbowLayer(): GlobeLayer {
  let rainbow: CesiumEntity[] = [];

  const removeRainbow = (viewer: CesiumViewer) => {
    for (const e of rainbow) {
      try {
        viewer.entities.remove(e);
      } catch {
        /* viewer already torn down */
      }
    }
    rainbow = [];
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer } = ctx;
    removeRainbow(viewer);

    if (!ctx.rainbow) return;

    const center = ctx.center;
    const antisolarAz = ctx.rainbow.antisolarAzimuth;
    const sunElev = Math.max(0.1, Math.min(42.0, ctx.rainbow.sunElevation));

    // Rainbow distance & physical geometry
    const R = 2200; // meters from observer
    const maxApexAngleDeg = Math.max(2.0, 42.0 - sunElev);
    const maxApexHeight = R * Math.tan((maxApexAngleDeg * Math.PI) / 180);

    const BANDS = [
      { color: "#ef4444", rFrac: 1.0, width: 7.0 }, // Red (outer)
      { color: "#f97316", rFrac: 0.98, width: 6.5 }, // Orange
      { color: "#eab308", rFrac: 0.96, width: 6.5 }, // Yellow
      { color: "#22c55e", rFrac: 0.94, width: 6.5 }, // Green
      { color: "#06b6d4", rFrac: 0.92, width: 6.5 }, // Cyan
      { color: "#3b82f6", rFrac: 0.9, width: 6.5 }, // Blue
      { color: "#8b5cf6", rFrac: 0.88, width: 6.5 }, // Violet (inner)
    ];

    const centerCarto = C.Cartographic.fromDegrees(center.lon, center.lat);
    const groundH = (groundHeight(viewer.scene.globe, centerCarto) ?? 0) * ctx.exaggeration;

    for (const band of BANDS) {
      const positions: number[] = [];
      const numSteps = 36;
      const spanDeg = 38.0;

      for (let s = 0; s <= numSteps; s++) {
        const beta = -spanDeg + (s / numSteps) * (spanDeg * 2);
        const azRad = (antisolarAz + beta) * (Math.PI / 180);

        const latDeg = center.lat + (Math.cos(azRad) * R) / 110574;
        const lonDeg =
          center.lon + (Math.sin(azRad) * R) / (111320 * Math.cos((center.lat * Math.PI) / 180));

        const archRatio = Math.cos((beta / spanDeg) * (Math.PI / 2));
        const alt = groundH + maxApexHeight * archRatio * band.rFrac;

        positions.push(lonDeg, latDeg, Math.max(groundH, alt));
      }

      const entity = viewer.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights(positions),
          width: band.width,
          material: new C.ColorMaterialProperty(
            new C.CallbackProperty(() => {
              const shimmer = 0.55 + Math.sin(performance.now() / 800) * 0.12;
              return C.Color.fromCssColorString(band.color).withAlpha(shimmer);
            }, false),
          ),
        },
      });
      rainbow.push(entity);
    }
  };

  return { build, update: build, dispose: removeRainbow, animates: () => rainbow.length > 0 };
}
