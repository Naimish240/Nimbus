import { describe, expect, it } from "vitest";
import { isLiteDevice } from "./device-tier";

describe("isLiteDevice", () => {
  it("never calls a computer low-end", () => {
    expect(isLiteDevice({ phone: false, memoryGb: 2, cores: 2 })).toBe(false);
  });
  it("takes little memory or few cores on a phone", () => {
    expect(isLiteDevice({ phone: true, memoryGb: 4, cores: 8 })).toBe(true);
    expect(isLiteDevice({ phone: true, memoryGb: 8, cores: 4 })).toBe(true);
    expect(isLiteDevice({ phone: true, memoryGb: 2 })).toBe(true);
    expect(isLiteDevice({ phone: true, cores: 4 })).toBe(true);
  });
  it("leaves a strong phone alone", () => {
    expect(isLiteDevice({ phone: true, memoryGb: 8, cores: 8 })).toBe(false);
  });
  it("counts what the browser does not tell as enough", () => {
    expect(isLiteDevice({ phone: true })).toBe(false);
    expect(isLiteDevice({ phone: true, cores: 6 })).toBe(false);
  });
});
