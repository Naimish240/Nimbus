import { describe, expect, it } from "vitest";
import { parsePlaces, placeFromOldSettings } from "./places";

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
});
