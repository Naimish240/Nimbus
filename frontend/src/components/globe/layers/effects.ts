import { groundHeight } from "@/components/globe/ground-height";
import type {
  Cesium,
  CesiumEntity,
  CesiumViewer,
  GlobeLayer,
  LayerContext,
} from "@/components/globe/types";
import { bowVertices, type StrikeSite } from "@/lib/phenomena";

// Lightning and the rainbow are drawn in true 3D from the forecast: bolts drop from the charge
// region of the columns the volume scores as thunderstorms (lib/phenomena.ts) to the model
// terrain, and the bow is the 42° cone around the antisolar direction of an observer at the pin,
// placed at the distance of the rain it would appear in. The bow is an angle, not an object, so
// it is not stretched by the vertical exaggeration: it stays a circle, standing on the ground. What to draw is decided by the globe
// component; these layers only draw it.

const M_PER_DEG = 110_574;

/** Small deterministic generator, so a bolt keeps its shape across rebuilds of the same site. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Main channel and two side branches of a bolt as lon/lat/height triples. Heights are scaled by
 *  the exaggeration, and the sideways wander is scaled with them so the bolt keeps its shape. */
export function boltPaths(site: StrikeSite, exaggeration: number): number[][] {
  const rand = rng(site.seed);
  const top = site.originM * exaggeration;
  const bottom = site.groundM * exaggeration;
  const span = Math.max(1, top - bottom);
  const STEPS = 10;
  const wander = (span * 0.05) / M_PER_DEG;
  const cosLat = Math.cos((site.lat * Math.PI) / 180);

  const main: number[] = [];
  const nodes: [number, number, number][] = [];
  let lon = site.lon;
  let lat = site.lat;
  for (let k = 0; k <= STEPS; k++) {
    const h = top - (span * k) / STEPS;
    main.push(lon, lat, h);
    nodes.push([lon, lat, h]);
    lon += ((rand() - 0.5) * 2 * wander) / cosLat;
    lat += (rand() - 0.5) * 2 * wander;
  }

  const paths = [main];
  for (const start of [3, 5]) {
    const [bLon, bLat, bH] = nodes[start]!;
    const branch = [bLon, bLat, bH];
    const dirLon = (rand() - 0.5 > 0 ? 1 : -1) * wander * 1.6;
    const dirLat = (rand() - 0.5) * wander * 2;
    let lo = bLon;
    let la = bLat;
    for (let k = 1; k <= 3; k++) {
      lo += (dirLon * (0.6 + rand() * 0.8)) / cosLat;
      la += dirLat * (0.6 + rand() * 0.8);
      branch.push(lo, la, bH - (span * k * 0.7) / STEPS);
    }
    paths.push(branch);
  }
  return paths;
}

/** Brightness of a site's flash at time `t` (s): a return stroke, a dim gap and a second stroke,
 *  then dark until the next flash. Higher scores flash more often. */
export function flash(site: StrikeSite, t: number): number {
  const period = site.forecast ? Math.max(2.5, 7 - ((site.pod - 40) / 60) * 4.5) : 5;
  const phase = ((site.seed % 1000) / 1000) * period;
  const c = (t + phase) % period;
  if (c < 0.09) return 1;
  if (c < 0.14) return 0.12;
  if (c < 0.22) return 0.75;
  if (c < 0.4) return 0.75 * (1 - (c - 0.22) / 0.18);
  return 0;
}

let glowImage: HTMLCanvasElement | null = null;
function glowCanvas(): HTMLCanvasElement {
  if (!glowImage) {
    glowImage = document.createElement("canvas");
    glowImage.width = glowImage.height = 64;
    const g = glowImage.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(214,232,255,0.55)");
    grad.addColorStop(1, "rgba(180,210,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return glowImage;
}

export function createLightningLayer(): GlobeLayer {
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

    for (const site of ctx.lightning) {
      const now = () => flash(site, performance.now() / 1000);
      const paths = boltPaths(site, ctx.exaggeration);
      paths.forEach((positions, index) => {
        const strength = index === 0 ? 1 : 0.6;
        entities.push(
          viewer.entities.add({
            polyline: {
              positions: C.Cartesian3.fromDegreesArrayHeights(positions),
              width: index === 0 ? 7 : 4,
              material: new C.PolylineGlowMaterialProperty({
                glowPower: 0.28,
                color: new C.CallbackProperty(
                  () => C.Color.fromCssColorString("#eaf4ff").withAlpha(now() * strength),
                  false,
                ),
              }),
            },
          }),
        );
      });

      // The discharge lights the cloud around its origin.
      const size = Math.max(4000, (site.originM - site.groundM) * ctx.exaggeration * 0.9);
      entities.push(
        viewer.entities.add({
          position: C.Cartesian3.fromDegrees(site.lon, site.lat, site.originM * ctx.exaggeration),
          billboard: {
            image: glowCanvas(),
            sizeInMeters: true,
            width: size,
            height: size,
            color: new C.CallbackProperty(() => C.Color.WHITE.withAlpha(now() * 0.8), false),
          },
        }),
      );
    }
  };

  return { build, update: build, dispose: removeAll, animates: () => entities.length > 0 };
}

/** Drawn band of the primary bow, degrees from the antisolar point. A real bow spans 40.6°–42.4°;
 *  the inner edge is widened so the colours stay distinguishable at regional zoom. */
const PRIMARY: [number, number] = [36, 42.5];
/** The secondary bow (51°–54°), fainter and with its colours reversed. */
const SECONDARY: [number, number] = [50.5, 55];
const RINGS = 9;
const STEPS = 72;

/** One bow as a translucent ribbon with a colour per vertex. */
function bowGeometry(
  C: Cesium,
  ctx: LayerContext,
  band: [number, number],
  groundM: number,
  opacity: number,
  reversed: boolean,
) {
  const bow = ctx.rainbow!;
  const verts = bowVertices(
    bow.antisolarAzimuth,
    bow.sunElevation,
    bow.rangeM,
    band[0],
    band[1],
    RINGS,
    STEPS,
  );
  const cosLat = Math.cos((ctx.center.lat * Math.PI) / 180);
  const positions = new Float64Array(verts.length * 3);
  const colors = new Uint8Array(verts.length * 4);
  const scratch = new C.Cartesian3();
  const color = new C.Color();
  verts.forEach((p, i) => {
    C.Cartesian3.fromDegrees(
      ctx.center.lon + p.e / (111_320 * cosLat),
      ctx.center.lat + p.n / M_PER_DEG,
      groundM * ctx.exaggeration + p.u,
      undefined,
      scratch,
    );
    positions[i * 3] = scratch.x;
    positions[i * 3 + 1] = scratch.y;
    positions[i * 3 + 2] = scratch.z;
    // Violet inside, red outside (reversed for the secondary bow); soft at both edges and where
    // the bow meets the ground.
    const t = reversed ? 1 - p.t : p.t;
    C.Color.fromHsl((275 * (1 - t)) / 360, 1, 0.56, 1, color);
    const edge = Math.pow(Math.sin(Math.PI * Math.min(0.97, Math.max(0.03, p.t))), 0.7);
    const foot = Math.min(1, p.u / (0.06 * bow.rangeM));
    colors[i * 4] = Math.round(color.red * 255);
    colors[i * 4 + 1] = Math.round(color.green * 255);
    colors[i * 4 + 2] = Math.round(color.blue * 255);
    colors[i * 4 + 3] = Math.round(255 * opacity * edge * (0.25 + 0.75 * foot));
  });

  const indices = new Uint16Array((RINGS - 1) * (STEPS - 1) * 6);
  let n = 0;
  for (let j = 0; j < RINGS - 1; j++) {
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
}

export function createRainbowLayer(): GlobeLayer {
  let primitive: CesiumEntity = null;

  const remove = (viewer: CesiumViewer) => {
    if (!primitive) return;
    try {
      viewer.scene.primitives.remove(primitive);
    } catch {
      /* viewer already torn down */
    }
    primitive = null;
  };

  const build = (ctx: LayerContext) => {
    const { C, viewer } = ctx;
    remove(viewer);
    const bow = ctx.rainbow;
    if (!bow) return;

    const groundM =
      groundHeight(
        viewer.scene.globe,
        C.Cartographic.fromDegrees(ctx.center.lon, ctx.center.lat),
      ) ?? 0;
    const instances = [bowGeometry(C, ctx, PRIMARY, groundM, bow.forecast ? 0.85 : 0.6, false)];
    // A secondary bow only shows beside a bright primary, and needs the sun below about 50°.
    if (bow.forecast) instances.push(bowGeometry(C, ctx, SECONDARY, groundM, 0.3, true));

    primitive = viewer.scene.primitives.add(
      new C.Primitive({
        geometryInstances: instances,
        appearance: new C.PerInstanceColorAppearance({
          flat: true,
          translucent: true,
          closed: false,
        }),
        asynchronous: false,
      }),
    );
  };

  return { build, update: build, dispose: remove };
}
