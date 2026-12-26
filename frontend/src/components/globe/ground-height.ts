// The height of the terrain on screen, read from its own height grid. Cesium's globe.getHeight
// ray-tests every triangle of the tile instead: with dense terrain, tens to hundreds of ms a call.

// Cesium's private tile tree (as of 1.121): nothing here is promised by its API.
interface Tile {
  rectangle: { west: number; south: number; east: number; north: number; width: number };
  parent?: Tile | undefined;
  data?:
    | {
        renderedMesh?: {
          encoding?: { exaggeration?: number; exaggerationRelativeHeight?: number };
        };
        terrainData?: {
          /** Only a height grid has one, and only that can be read without searching. */
          _width?: number;
          interpolateHeight: (r: unknown, lon: number, lat: number) => number | undefined;
        };
      }
    | undefined;
  _southwestChild?: Tile | undefined;
  _southeastChild?: Tile | undefined;
  _northwestChild?: Tile | undefined;
  _northeastChild?: Tile | undefined;
}

const holds = (t: Tile | undefined, lon: number, lat: number): t is Tile => {
  if (!t) return false;
  const { west, south, east, north } = t.rectangle;
  return lat >= south && lat <= north && lon >= west && lon <= east;
};

/**
 * What globe.getHeight would answer (so vertical exaggeration is in it), to within the grid's
 * interpolation; undefined while no terrain is there, or if Cesium's insides have changed.
 * `at` is in radians, as a Cartographic.
 */
export function groundHeight(
  globe: unknown,
  at: { longitude: number; latitude: number },
): number | undefined {
  const { longitude: lon, latitude: lat } = at;
  try {
    const roots = (globe as { _surface?: { _levelZeroTiles?: Tile[] } } | undefined)?._surface
      ?._levelZeroTiles;
    let tile = roots?.find((t) => holds(t, lon, lat));
    // Down to the finest tile with a mesh, the way getHeight goes (without creating children).
    let finest = tile;
    while (tile) {
      tile =
        [tile._southwestChild, tile._southeastChild, tile._northwestChild].find((c) =>
          holds(c, lon, lat),
        ) ?? tile._northeastChild;
      if (tile?.data?.renderedMesh) finest = tile;
    }
    const encoding = finest?.data?.renderedMesh?.encoding;
    if (!encoding) return undefined;
    // A tile drawn without data of its own (a filler, or still on its way) asks its parents.
    for (let t = finest; t; t = t.parent) {
      const data = t.data?.terrainData;
      if (!data?._width) continue;
      const height = data.interpolateHeight(t.rectangle, lon, lat);
      if (height === undefined || !Number.isFinite(height)) continue;
      const from = encoding.exaggerationRelativeHeight ?? 0;
      return (height - from) * (encoding.exaggeration ?? 1) + from;
    }
  } catch {
    // Cesium has changed: do without.
  }
  return undefined;
}

/**
 * Cesium asks globe.getHeight itself on every move of the camera, and ray-tests tiles again for it
 * as finer ones arrive. Both are answered from the grid instead, or not at all: nothing here clamps
 * anything to the ground, which is all the second is otherwise for.
 */
export function cheapHeights(scene: {
  globe: { getHeight: (at: { longitude: number; latitude: number }) => number | undefined };
  updateHeight?: unknown;
}) {
  const { globe } = scene;
  globe.getHeight = (at) => groundHeight(globe, at);
  scene.updateHeight = () => () => undefined;
}
