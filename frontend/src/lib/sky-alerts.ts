import { registerPlugin } from "@capacitor/core";
import { getApiBaseUrl } from "@/lib/config";
import { loadPlaces, type SavedPlace } from "@/lib/places";

// Notifications for sky events at the saved places (lib/places.ts). The server plans them, and the native side
// (SkyAlerts.java, SkyAlertsPlugin.swift) fetches the plan twice a day and schedules it on the phone.

export const ALERT_TYPES = [
  "rainbow",
  "lightning",
  "sunrise",
  "sunset",
  "valley_fog",
  "cloud_sea",
  "stars",
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_LABELS: Record<AlertType, string> = {
  rainbow: "🌈 Rainbows",
  lightning: "⚡ Lightning",
  sunrise: "🌅 Vivid sunrises",
  sunset: "🌇 Vivid sunsets",
  valley_fog: "🌫️ Valley fog",
  cloud_sea: "☁️ Seas of cloud",
  stars: "✨ Clear nights for stars",
};

export interface AlertSettings {
  enabled: boolean;
  types: AlertType[];
  /** Local hours without notifications, [from, to]; null: none. */
  quiet: [number, number] | null;
}

export interface PlannedAlert {
  id: string;
  type: AlertType;
  title: string;
  body: string;
  at_ms: number;
  until_ms: number;
  lat: number;
  lon: number;
  time_ms: number;
  /** Which way to look, degrees from north; null or missing: no particular way. */
  look_deg?: number | null;
}

/** A tap on the widget's card with the weather of a place. */
export interface OpenedForecast {
  type: "forecast";
  lat: number;
  lon: number;
}

export interface AlertStatus {
  url: string | null;
  fetchedMs: number;
  nextFetchMs: number;
  covered: boolean;
  error: string | null;
  /** Android only: the names it has, and whether it has the weather for the widget. */
  names?: string[];
  forecast?: boolean;
  notifications: PlannedAlert[];
}

type Permission = { notifications: "granted" | "denied" | "prompt" | "prompt-with-rationale" };

interface SkyAlertsPlugin {
  configure(options: { url: string | null; names: string[] }): Promise<AlertStatus>;
  refresh(): Promise<AlertStatus>;
  status(): Promise<AlertStatus>;
  checkPermissions(): Promise<Permission>;
  requestPermissions(): Promise<Permission>;
  addListener(
    event: "alertOpened",
    listener: (alert: PlannedAlert | OpenedForecast) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export const SkyAlerts = registerPlugin<SkyAlertsPlugin>("SkyAlerts");

const KEY = "nimbus_sky_alerts";
const REFRESH_ON_OPEN_MS = 60 * 60_000;

export const DEFAULT_ALERTS: AlertSettings = {
  enabled: false,
  // Clear nights can come in long rows, so stars are for those who ask.
  types: ALERT_TYPES.filter((t) => t !== "stars"),
  quiet: [22, 7],
};

const isHour = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 23;

/** Stored settings, with anything missing or damaged replaced by the default. */
export function parseAlertSettings(text: string | null): AlertSettings {
  let raw: Partial<AlertSettings> | null = null;
  try {
    raw = JSON.parse(text ?? "null") as Partial<AlertSettings> | null;
  } catch {
    /* damaged: use the defaults */
  }
  if (!raw || typeof raw !== "object") return DEFAULT_ALERTS;
  const q = raw.quiet;
  return {
    enabled: raw.enabled === true,
    types: Array.isArray(raw.types)
      ? ALERT_TYPES.filter((t) => raw.types?.includes(t))
      : DEFAULT_ALERTS.types,
    quiet: q === null ? null : Array.isArray(q) && q.every(isHour) ? q : DEFAULT_ALERTS.quiet,
  };
}

export function loadAlertSettings(): AlertSettings {
  try {
    return parseAlertSettings(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_ALERTS;
  }
}

/** The request the phone repeats (it adds its time zone); null when there is nothing to ask for. */
export function alertsUrl(s: AlertSettings, places: SavedPlace[], base: string): string | null {
  const on = places.filter((p) => p.alerts);
  if (!s.enabled || on.length === 0 || s.types.length === 0) return null;
  // About 1 km: as fine as the forecast, and no finer than needed. Names are never sent.
  const at = on.map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`).join(";");
  return `${base}/alerts/notifications?places=${at}&types=${s.types.join(",")}${s.quiet ? `&quiet=${s.quiet.join("-")}` : ""}`;
}

/** The names the phone shows, in the order of the request. They never leave it. */
export function alertNames(places: SavedPlace[]): string[] {
  return places.filter((p) => p.alerts).map((p) => p.name);
}

const request = (s: AlertSettings) => ({
  url: alertsUrl(s, loadPlaces(), getApiBaseUrl()),
  names: alertNames(loadPlaces()),
});

/** Store the settings and hand them to the phone, with the places as they are saved now. */
export async function applyAlertSettings(s: AlertSettings): Promise<AlertStatus> {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: they last until the app closes */
  }
  return SkyAlerts.configure(request(s));
}

/** After a place was saved: ask to notify if needed, turn alerts on (`wanted`) and pass on the places.
 *  Returns what went wrong, in words, or null. */
export async function enableAlerts(wanted: boolean): Promise<string | null> {
  const s = loadAlertSettings();
  try {
    if (wanted && !s.enabled) {
      const answer = await SkyAlerts.requestPermissions();
      if (answer.notifications !== "granted") return BLOCKED;
    }
    await applyAlertSettings({ ...s, enabled: s.enabled || wanted });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export const BLOCKED =
  "Notifications are blocked. Allow them for Nimbus in the phone's settings, then turn alerts on here.";

/** On opening the app: pass on a changed server address, and fetch if the last time was a while ago. */
export async function syncAlerts(): Promise<void> {
  const next = request(loadAlertSettings());
  const status = await SkyAlerts.status();
  const renamed = status.names && status.names.join("\n") !== next.names.join("\n");
  if (status.url !== next.url || (next.url && renamed)) await SkyAlerts.configure(next);
  else if (
    next.url &&
    (status.forecast === false || Date.now() - status.fetchedMs > REFRESH_ON_OPEN_MS)
  )
    await SkyAlerts.refresh();
}
