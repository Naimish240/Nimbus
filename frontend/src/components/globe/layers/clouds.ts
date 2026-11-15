import type {
  GlobeLayer,
  LayerContext,
  CesiumViewer,
  CesiumEntity,
} from "@/components/globe/types";

// ── Build Cloud Canopy Canvas ─────────────────────────────────────────────────
function buildCloudCanopyCanvas(cloudCoverPct: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, 1024, 1024);
  const fraction = Math.max(0, Math.min(1, cloudCoverPct / 100));
  if (fraction < 0.03) return canvas;
  const cloudAlpha = fraction * 0.85;

  const count = Math.round(fraction * 100);

  for (let i = 0; i < count; i++) {
    const x = Math.random() * 1024;
    const y = Math.random() * 1024;
    const rx = 140 + Math.random() * 240;
    const ry = 90 + Math.random() * 150;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.random() * Math.PI);
    ctx.scale(1, ry / rx);

    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, `rgba(255, 255, 255, ${0.8 * cloudAlpha})`);
    g.addColorStop(0.35, `rgba(240, 245, 250, ${0.5 * cloudAlpha})`);
    g.addColorStop(0.75, `rgba(215, 225, 235, ${0.18 * cloudAlpha})`);
    g.addColorStop(1, "rgba(215, 225, 235, 0)");

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  return canvas;
}

export function createCloudsLayer(): GlobeLayer {
  let collection: CesiumEntity = null;
  let canopy: CesiumEntity = null;

  const remove = (viewer: CesiumViewer) => {
    if (collection) {
      try {
        viewer.scene.primitives.remove(collection);
      } catch {
        /* viewer already torn down */
      }
      collection = null;
    }
    if (canopy) {
      try {
        viewer.imageryLayers.remove(canopy, true);
      } catch {
        /* viewer already torn down */
      }
      canopy = null;
    }
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer, center, live } = ctx;
    remove(viewer);
    if (!ctx.toggles.clouds) return;

    const cloudCoverPct = live.clouds ?? 0;
    const fraction = Math.max(0, Math.min(1, cloudCoverPct / 100));

    if (fraction >= 0.03) {
      const canopyCanvas = buildCloudCanopyCanvas(cloudCoverPct);
      const radiusDeg = 0.45;
      const provider = new C.SingleTileImageryProvider({
        url: canopyCanvas.toDataURL("image/png"),
        rectangle: C.Rectangle.fromDegrees(
          center.lon - radiusDeg,
          center.lat - radiusDeg,
          center.lon + radiusDeg,
          center.lat + radiusDeg,
        ),
      });
      canopy = viewer.imageryLayers.addImageryProvider(provider);
      canopy.alpha = Math.min(0.7, fraction * 0.75);
    }

    collection = new C.CloudCollection();
    const count = Math.round(fraction * 45);
    if (count === 0) {
      viewer.scene.primitives.add(collection);
      return;
    }
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const dist = 0.05 + Math.random() * 0.32;
      collection.add({
        position: C.Cartesian3.fromDegrees(
          center.lon + Math.cos(angle) * dist,
          center.lat + Math.sin(angle) * dist,
          900 + (i % 3) * 350 + Math.random() * 300,
        ),
        scale: new C.Cartesian2(4200 + Math.random() * 3800, 2400 + Math.random() * 2000),
        maximumSize: new C.Cartesian3(9000, 5000, 2200),
        slice: -1.0,
        brightness: 0.88 + Math.random() * 0.1,
      });
    }
    viewer.scene.primitives.add(collection);
  };

  return { build, update: build, dispose: remove };
}
