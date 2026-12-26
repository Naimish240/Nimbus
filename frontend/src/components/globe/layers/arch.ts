import { groundHeight } from "@/components/globe/ground-height";
import { archFrame, archVertices, bowColor, skyAlpha, type ArchVertex } from "@/lib/arch";
import type {
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";

const M_PER_DEG = 110_574;
const STEPS = 64;
/** Primary bow band and secondary bow band, as fractions of the arch's outer radius. */
const PRIMARY: [number, number] = [0.8, 1];
const SECONDARY: [number, number] = [1.14, 1.3];

/**
 * A rainbow you cannot miss: a semicircular arch standing on the ground opposite the sun, about a
 * third of the camera range across (re-sized when the camera zooms), with a smooth red-to-violet
 * gradient (red outside), soft edges, a fading foot, a fainter secondary bow, and a slightly
 * brighter sky inside. Its heights are never stretched by the vertical exaggeration.
 */
export function createArchLayer(): GlobeLayer {
  let primitive: CesiumEntity = null;
  let removeTick: (() => void) | null = null;
  let current: LayerContext | null = null;
  let builtBucket = 0;

  const removePrimitive = (viewer: CesiumViewer) => {
    if (!primitive) return;
    try {
      viewer.scene.primitives.remove(primitive);
    } catch {
      /* viewer already torn down */
    }
    primitive = null;
  };

  const clear = (viewer: CesiumViewer) => {
    removeTick?.();
    removeTick = null;
    removePrimitive(viewer);
    current = null;
  };

  const cameraRange = (ctx: LayerContext, groundM: number) => {
    const { C, viewer, center, exaggeration } = ctx;
    const pin = C.Cartesian3.fromDegrees(center.lon, center.lat, groundM * exaggeration);
    return C.Cartesian3.distance(viewer.camera.positionWC, pin);
  };
  const bucketOf = (range: number) => Math.round(Math.log(Math.max(1, range)) / Math.log(1.25));

  /** A triangle mesh over a grid of rings x steps vertices, with a colour and opacity per vertex. */
  const mesh = (
    ctx: LayerContext,
    verts: ArchVertex[],
    rings: number,
    colorOf: (v: ArchVertex, ring: number) => { rgb: [number, number, number]; alpha: number },
    groundM: number,
  ) => {
    const { C, center, exaggeration } = ctx;
    const cosLat = Math.cos((center.lat * Math.PI) / 180);
    const positions = new Float64Array(verts.length * 3);
    const colors = new Uint8Array(verts.length * 4);
    const scratch = new C.Cartesian3();
    verts.forEach((v, i) => {
      C.Cartesian3.fromDegrees(
        center.lon + v.e / (111_320 * cosLat),
        center.lat + v.n / M_PER_DEG,
        groundM * exaggeration + v.u, // metres above the (exaggerated) ground, not exaggerated itself
        undefined,
        scratch,
      );
      positions.set([scratch.x, scratch.y, scratch.z], i * 3);
      const { rgb, alpha } = colorOf(v, Math.floor(i / STEPS));
      colors.set([rgb[0], rgb[1], rgb[2], Math.round(255 * alpha)], i * 4);
    });
    const indices = new Uint16Array((rings - 1) * (STEPS - 1) * 6);
    let n = 0;
    for (let j = 0; j < rings - 1; j++) {
      for (let s = 0; s < STEPS - 1; s++) {
        const a = j * STEPS + s;
        const b = a + STEPS;
        indices.set([a, b, a + 1, a + 1, b, b + 1], n);
        n += 6;
      }
    }
    return new C.GeometryInstance({
      geometry: new C.Geometry({
        attributes: {
          position: new C.GeometryAttribute({
            componentDatatype: C.ComponentDatatype.DOUBLE,
            componentsPerAttribute: 3,
            values: positions,
          }),
          color: new C.GeometryAttribute({
            componentDatatype: C.ComponentDatatype.UNSIGNED_BYTE,
            componentsPerAttribute: 4,
            normalize: true,
            values: colors,
          }),
        },
        indices,
        primitiveType: C.PrimitiveType.TRIANGLES,
        boundingSphere: C.BoundingSphere.fromVertices(Array.from(positions)),
      }),
    });
  };

  const rebuild = (ctx: LayerContext) => {
    const { C, viewer } = ctx;
    removePrimitive(viewer);
    const bow = ctx.rainbow;
    if (!bow) return;
    const groundM =
      groundHeight(
        viewer.scene.globe,
        C.Cartographic.fromDegrees(ctx.center.lon, ctx.center.lat),
      ) ?? 0;
    const range = cameraRange(ctx, groundM);
    builtBucket = bucketOf(range);
    const frame = archFrame(range);
    const strength = bow.forecast ? 1 : 0.7; // a preview the forecast does not support is fainter

    const band = (b: [number, number], rings: number, opacity: number, reversed: boolean) =>
      mesh(
        ctx,
        archVertices(bow.antisolarAzimuth, frame, b[0], b[1], rings, STEPS),
        rings,
        (v) => bowColor(v, opacity * strength, reversed),
        groundM,
      );
    // The sky inside the arc: a half disc, a little brighter toward the rim.
    const skyRings = 6;
    const sky = mesh(
      ctx,
      archVertices(bow.antisolarAzimuth, frame, 0.02, PRIMARY[0], skyRings, STEPS),
      skyRings,
      (v) => ({ rgb: [255, 255, 255], alpha: skyAlpha(v.t) * strength }),
      groundM,
    );

    primitive = viewer.scene.primitives.add(
      new C.Primitive({
        geometryInstances: [sky, band(PRIMARY, 9, 0.9, false), band(SECONDARY, 7, 0.28, true)],
        appearance: new C.PerInstanceColorAppearance({
          flat: true,
          translucent: true,
          closed: false,
        }),
        asynchronous: false,
      }),
    );
  };

  /** Re-size when the camera has moved enough to change the arch's size noticeably. */
  const tick = () => {
    const ctx = current;
    if (!ctx || !primitive) return;
    const groundM =
      groundHeight(
        ctx.viewer.scene.globe,
        ctx.C.Cartographic.fromDegrees(ctx.center.lon, ctx.center.lat),
      ) ?? 0;
    if (bucketOf(cameraRange(ctx, groundM)) !== builtBucket) rebuild(ctx);
  };

  const build = (ctx: LayerContext) => {
    current = ctx;
    if (!ctx.rainbow) {
      clear(ctx.viewer);
      return;
    }
    rebuild(ctx);
    if (!removeTick) removeTick = ctx.viewer.scene.preRender.addEventListener(tick);
  };

  return { build, update: build, dispose: clear };
}
