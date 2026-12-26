import { useSyncExternalStore } from "react";
import type { LatLon } from "@/lib/api-types";

// The user's saved places. They stay on this device; only rounded coordinates go to the server, and
// only for places with alerts on.

export interface SavedPlace extends LatLon {
  name: string;
  /** Sky alerts for this place. */
  alerts: boolean;
}

/** As many as the server plans for in one request (MAX_PLACES in backend/routes/alerts.py). */
export const MAX_PLACES = 8;
export const MAX_NAME = 24;
const KEY = "nimbus_places";
const ALERTS_KEY = "nimbus_sky_alerts";

export const placeText = (p: LatLon, digits = 2) =>
  `${Math.abs(p.lat).toFixed(digits)}°${p.lat >= 0 ? "N" : "S"} ${Math.abs(p.lon).toFixed(digits)}°${p.lon >= 0 ? "E" : "W"}`;
/** The same point as far as the forecast goes (about 1 km). */
export const samePlace = (a: LatLon, b: LatLon) => placeText(a) === placeText(b);

export function parsePlaces(text: string | null): SavedPlace[] {
  let raw: unknown = null;
  try {
    raw = JSON.parse(text ?? "null");
  } catch {
    /* damaged: none */
  }
  if (!Array.isArray(raw)) return [];
  return (raw as (Partial<SavedPlace> | null)[])
    .filter(
      (p): p is Partial<SavedPlace> & LatLon =>
        Number.isFinite(p?.lat) && Number.isFinite(p?.lon) && Math.abs(p!.lat!) <= 90,
    )
    .slice(0, MAX_PLACES)
    .map((p) => ({
      lat: p.lat,
      lon: p.lon,
      name: (typeof p.name === "string" && p.name.trim().slice(0, MAX_NAME)) || placeText(p),
      alerts: p.alerts !== false,
    }));
}

/** The single place that alert settings held before there were several. */
export function placeFromOldSettings(text: string | null): SavedPlace[] {
  try {
    const p = (JSON.parse(text ?? "null") as { place?: LatLon } | null)?.place;
    return p ? parsePlaces(JSON.stringify([{ lat: p.lat, lon: p.lon, name: "Home" }])) : [];
  } catch {
    return [];
  }
}

let cache: SavedPlace[] | null = null;
const listeners = new Set<() => void>();

export function loadPlaces(): SavedPlace[] {
  if (cache) return cache;
  try {
    const text = localStorage.getItem(KEY);
    cache =
      text === null ? placeFromOldSettings(localStorage.getItem(ALERTS_KEY)) : parsePlaces(text);
  } catch {
    cache = [];
  }
  return cache;
}

export function savePlaces(places: SavedPlace[]): SavedPlace[] {
  cache = parsePlaces(JSON.stringify(places));
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* storage unavailable: they last until the app closes */
  }
  listeners.forEach((l) => l());
  return cache;
}

/** Save a new place, or change place number `edit`. Returns why not, in words, when it cannot. */
export function putPlace(
  places: SavedPlace[],
  p: SavedPlace,
  edit?: number,
): SavedPlace[] | string {
  const same = places.find((x, k) => k !== edit && samePlace(x, p));
  if (same) return `This spot is saved already, as ${same.name}.`;
  if (edit !== undefined && places[edit])
    return places.map((x, k) => (k === edit ? named(p, x) : x));
  if (places.length >= MAX_PLACES)
    return `You can save ${MAX_PLACES} places. Remove one to add another.`;
  return [...places, named(p)];
}

const named = (p: SavedPlace, old?: SavedPlace): SavedPlace => ({
  ...p,
  name: p.name.trim() || old?.name || placeText(p),
});

/** Names offered for a new place: the usual ones that are not taken. */
export const suggestedNames = (places: SavedPlace[]): string[] =>
  ["Home", "Work", "Favourite spot"].filter((n) => !places.some((p) => p.name === n)).slice(0, 2);

export function usePlaces(): SavedPlace[] {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, loadPlaces);
}
