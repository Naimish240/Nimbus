import { describe, expect, it } from "vitest";
import { groundHeight } from "./ground-height";

const rectangle = (west: number, east: number) => ({
  west,
  east,
  south: 0,
  north: 1,
  width: east - west,
});
const tile = (west: number, east: number, height?: number, exaggeration = 1) => ({
  rectangle: rectangle(west, east),
  parent: undefined as unknown,
  _southwestChild: undefined as unknown,
  data: {
    renderedMesh: { encoding: { exaggeration, exaggerationRelativeHeight: 0 } },
    terrainData:
      height === undefined
        ? undefined
        : { _width: 2, interpolateHeight: (): number | undefined => height },
  },
});
const globe = (root: unknown) => ({ _surface: { _levelZeroTiles: [root] } });
const at = { longitude: 0.25, latitude: 0.5 };

describe("ground height", () => {
  it("reads the finest tile there, stretched as it is drawn", () => {
    const root = tile(0, 1, 100);
    root._southwestChild = Object.assign(tile(0, 0.5, 200, 8), { parent: root });
    expect(groundHeight(globe(root), at)).toBe(1600);
    expect(groundHeight(globe(root), { longitude: 2, latitude: 0.5 })).toBeUndefined();
  });

  it("asks the parent for a tile without heights of its own", () => {
    const root = tile(0, 1, 100);
    root._southwestChild = Object.assign(tile(0, 0.5), { parent: root });
    expect(groundHeight(globe(root), at)).toBe(100);
  });

  it("has no answer, and no error, without Cesium's insides", () => {
    expect(groundHeight(undefined, at)).toBeUndefined();
    expect(groundHeight({}, at)).toBeUndefined();
    expect(groundHeight({ _surface: { _levelZeroTiles: [{}] } }, at)).toBeUndefined();
  });
});
