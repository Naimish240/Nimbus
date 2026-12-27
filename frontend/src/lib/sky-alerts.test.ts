import { describe, expect, it } from "vitest";
import { alertNames, alertsUrl, DEFAULT_ALERTS, parseAlertSettings } from "./sky-alerts";

const on = { ...DEFAULT_ALERTS, enabled: true };
const home = { name: "Home", lat: 28.61389, lon: 77.20902, alerts: true };
const hills = { name: "Hills", lat: 30.45, lon: 78.08, alerts: true };

describe("sky alert settings", () => {
  it("falls back to the defaults for missing or damaged storage", () => {
    for (const text of [null, "", "{", "3", "null"])
      expect(parseAlertSettings(text)).toEqual(DEFAULT_ALERTS);
    const odd = parseAlertSettings(
      JSON.stringify({ enabled: true, types: ["sunset", "aurora"], quiet: [25, 7] }),
    );
    expect(odd).toEqual({ enabled: true, types: ["sunset"], quiet: [22, 7] });
  });

  it("round-trips, including no quiet hours", () => {
    const s = { ...on, types: ["rainbow" as const], quiet: null };
    expect(parseAlertSettings(JSON.stringify(s))).toEqual(s);
  });

  it("builds the request, or none when there is nothing to ask for", () => {
    const url = alertsUrl(on, [home, { ...hills, alerts: false }], "https://x");
    expect(url).toBe(
      "https://x/alerts/notifications?places=28.61,77.21&types=rainbow,lightning,sunrise,sunset,valley_fog,cloud_sea&quiet=22-7",
    );
    expect(alertsUrl(on, [home, hills], "https://x")).toContain("places=28.61,77.21;30.45,78.08&");
    expect(alertsUrl({ ...on, quiet: null }, [home], "https://x")).not.toContain("quiet");
    expect(alertsUrl({ ...on, enabled: false }, [home], "https://x")).toBeNull();
    expect(alertsUrl({ ...on, types: [] }, [home], "https://x")).toBeNull();
    expect(alertsUrl(on, [{ ...home, alerts: false }], "https://x")).toBeNull();
  });

  it("names the places with alerts, and never sends the names", () => {
    expect(alertNames([home, { ...hills, alerts: false }])).toEqual(["Home"]);
    expect(alertNames([home, hills])).toEqual(["Home", "Hills"]);
    expect(alertsUrl(on, [home, hills], "https://x")).not.toMatch(/Home|Hills/);
  });
});
