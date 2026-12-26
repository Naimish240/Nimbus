import { describe, expect, it } from "vitest";
import { MAX_PLACES, putPlace, suggestedNames, type SavedPlace } from "./places";

const at = (lat: number, name = "A"): SavedPlace => ({ lat, lon: 77.2, name, alerts: true });

describe("adding and moving a place", () => {
  it("adds, and names a place without a name by its coordinates", () => {
    expect(putPlace([], at(28.6, " "))).toEqual([at(28.6, "28.60°N 77.20°E")]);
  });

  it("moves a place and keeps its name when that was cleared", () => {
    expect(putPlace([at(1, "Home"), at(2, "Work")], at(3, ""), 0)).toEqual([
      at(3, "Home"),
      at(2, "Work"),
    ]);
  });

  it("lets a place stay where it is, but not on top of another", () => {
    const list = [at(1, "Home"), at(2, "Work")];
    expect(putPlace(list, at(1, "House"), 0)).toEqual([at(1, "House"), at(2, "Work")]);
    expect(putPlace(list, at(2.001, "Home"), 0)).toContain("Work");
  });

  it("says so when the list is full, but still moves", () => {
    const full = Array.from({ length: MAX_PLACES }, (_, k) => at(k, `P${k}`));
    expect(putPlace(full, at(50))).toContain(String(MAX_PLACES));
    expect(putPlace(full, at(50, "P0"), 0)).toHaveLength(MAX_PLACES);
  });

  it("offers names that are not taken", () => {
    expect(suggestedNames([])).toEqual(["Home", "Work"]);
    expect(suggestedNames([at(1, "Home")])).toEqual(["Work", "Favourite spot"]);
  });
});
