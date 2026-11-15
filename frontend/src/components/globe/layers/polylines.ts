import type { Cesium, CesiumEntity, CesiumViewer } from "@/components/globe/types";

export interface Segment {
  /** lon, lat, height triples */
  positions: number[];
  /** r, g, b, a in 0-1 */
  color: [number, number, number, number];
}

/** All segments as one primitive (one draw call), each with its own colour. */
export function addPolylinePrimitive(
  C: Cesium,
  viewer: CesiumViewer,
  segments: Segment[],
  width: number,
): CesiumEntity | null {
  if (segments.length === 0) return null;
  const primitive = new C.Primitive({
    geometryInstances: segments.map(
      (s) =>
        new C.GeometryInstance({
          geometry: new C.PolylineGeometry({
            positions: C.Cartesian3.fromDegreesArrayHeights(s.positions),
            width,
            vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
          }),
          attributes: {
            color: C.ColorGeometryInstanceAttribute.fromColor(new C.Color(...s.color)),
          },
        }),
    ),
    appearance: new C.PolylineColorAppearance({ translucent: true }),
    asynchronous: false,
  });
  viewer.scene.primitives.add(primitive);
  return primitive;
}
