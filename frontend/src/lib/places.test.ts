import { describe, expect, it } from "vitest";
import { MAX_PLACES, parsePlaces, placeFromOldSettings, withPlace } from "./places";

describe("saved places", () => {
  it("drops damaged entries and fills in what is missing", () => {
    expect(parsePlaces("{")).toEqual([]);
    expect(
      parsePlaces(JSON.stringify([null, { lat: 1 }, { lat: 28.6, lon: 77.2, name: " " }])),
    ).toEqual([{ lat: 28.6, lon: 77.2, name: "28.60°N 77.20°E", alerts: true }]);
  });

  it("takes over the one place the alert settings used to hold", () => {
    expect(placeFromOldSettings('{"enabled":true,"place":{"lat":28.6,"lon":77.2}}')).toEqual([
      { lat: 28.6, lon: 77.2, name: "Home", alerts: true },
    ]);
    expect(placeFromOldSettings('{"place":null}')).toEqual([]);
  });

  it("adds each place once, up to the limit", () => {
    let list = withPlace([], { lat: 0, lon: 0 });
    expect(withPlace(list, { lat: 0.001, lon: 0 })).toBe(list);
    for (let i = 1; i < 20; i++) list = withPlace(list, { lat: i, lon: 0 });
    expect(list).toHaveLength(MAX_PLACES);
    expect(list.map((p) => p.name).slice(0, 2)).toEqual(["Home", "Place 2"]);
  });
});
