import { useEffect, useRef, useState } from "react";
import type * as Leaflet from "leaflet";
import "leaflet/dist/leaflet.css";
import { Capacitor } from "@capacitor/core";
import { Bell, Loader2, Minus, Plus, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { LatLon } from "@/lib/api-types";
import { enableAlerts } from "@/lib/sky-alerts";
import {
  loadPlaces,
  MAX_NAME,
  placeText,
  putPlace,
  savePlaces,
  suggestedNames,
  usePlaces,
} from "@/lib/places";
import { insideBbox } from "@/lib/sources";

type Bbox = [number, number, number, number];

/** What the screen was opened for: a new place near `at`, or saved place number `edit`. */
export interface PlaceDraft {
  at: LatLon;
  edit?: number | undefined;
  /** How close to start: further out when nobody has chosen `at` yet. */
  zoom?: number | undefined;
}

/** Closer than this, the pin is within a kilometre or two of where the finger meant it. */
const EXACT_ZOOM = 9;

/** Choose a place by moving the map under a pin that stays in the middle, and name it. */
export function AddPlace({
  draft,
  covered,
  onClose,
  onSaved,
}: {
  draft: PlaceDraft;
  /** Areas with a detailed forecast, which is where alerts come from; undefined while unknown. */
  covered: Bbox[] | undefined;
  onClose: () => void;
  /** `problem`: the place is saved, but its alerts could not be turned on. */
  onSaved: (problem: string | null) => void;
}) {
  const places = usePlaces();
  const editing = draft.edit === undefined ? undefined : places[draft.edit];
  const native = Capacitor.isPluginAvailable("SkyAlerts");
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Leaflet.Map | null>(null);
  const [at, setAt] = useState<LatLon>(draft.at);
  const [zoom, setZoom] = useState(draft.zoom ?? 12);
  const [moving, setMoving] = useState(false);
  const [ready, setReady] = useState(false);
  const names = suggestedNames(places);
  const [name, setName] = useState(editing?.name ?? names[0] ?? "");
  const [alerts, setAlerts] = useState(editing?.alerts ?? true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    void import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      if (disposed || !boxRef.current) return;
      const map = L.map(boxRef.current, {
        center: [draft.at.lat, draft.at.lon],
        zoom: draft.zoom ?? 12,
        minZoom: 2,
        zoomControl: false,
        worldCopyJump: true,
        // Zoom about the pin, not the fingers: pinching must not carry it off its place.
        touchZoom: "center",
        scrollWheelZoom: "center",
        doubleClickZoom: "center",
      });
      mapRef.current = map;
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        detectRetina: true,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);
      map.attributionControl.setPosition("topright");
      map.on("move", () => {
        const c = map.getCenter().wrap();
        setAt({ lat: c.lat, lon: c.lng });
      });
      map.on("zoomend", () => setZoom(map.getZoom()));
      map.on("movestart", () => setMoving(true));
      map.on("moveend", () => setMoving(false));
      // A tap brings that point under the pin.
      map.on("click", (e: Leaflet.LeafletMouseEvent) => map.panTo(e.latlng));
      setReady(true);
    });
    return () => {
      disposed = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // The map is made once; `draft` only says where it starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation(); // not the dialog underneath as well
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const exact = zoom >= EXACT_ZOOM;
  const inside = covered?.some((b) => insideBbox(b, at));

  const save = async () => {
    const next = putPlace(loadPlaces(), { ...at, name, alerts }, draft.edit);
    if (typeof next === "string") return setProblem(next);
    savePlaces(next);
    if (!native) return onSaved(null);
    setBusy(true);
    onSaved(await enableAlerts(alerts));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={editing ? `Move ${editing.name}` : "Add a place"}
      className="fixed inset-0 z-[60] flex flex-col bg-background text-foreground"
    >
      <div className="relative min-h-0 flex-1">
        <div
          ref={boxRef}
          className="absolute inset-0 z-0"
          aria-label="Map. Move it to place the pin"
        />
        {/* The pin: its tip is the middle of the map. It lifts while the map moves. */}
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-10" aria-hidden="true">
          <span className="absolute -left-1.5 -top-1 h-2 w-3 rounded-full bg-black/40 blur-[2px]" />
          <svg
            viewBox="0 0 40 52"
            className={`absolute -left-5 -top-[52px] h-[52px] w-10 transition-transform duration-150 ${moving ? "-translate-y-2.5" : ""}`}
          >
            <path
              d="M20 51C20 51 37 31.5 37 19A17 17 0 0 0 3 19C3 31.5 20 51 20 51Z"
              fill="#0ea5e9"
              stroke="#fff"
              strokeWidth="2.5"
            />
            <circle cx="20" cy="19" r="6.5" fill="#fff" />
          </svg>
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel"
            className="pointer-events-auto grid h-11 w-11 shrink-0 place-items-center rounded-full bg-slate-900/90 text-white shadow-lg"
          >
            <X className="h-5 w-5" />
          </button>
          <p className="rounded-2xl bg-slate-900/90 px-4 py-3 text-sm font-medium text-white shadow-lg">
            Move the map until the pin is on your place
          </p>
        </div>

        <div className="absolute bottom-4 right-3 z-10 flex flex-col overflow-hidden rounded-2xl bg-slate-900/90 text-white shadow-lg">
          {(
            [
              ["Zoom in", Plus, 1],
              ["Zoom out", Minus, -1],
            ] as const
          ).map(([label, Icon, by]) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              onClick={() => mapRef.current?.setZoom(mapRef.current.getZoom() + by)}
              className="grid h-12 w-12 place-items-center active:bg-white/20"
            >
              <Icon className="h-5 w-5" />
            </button>
          ))}
        </div>
      </div>

      <div className="z-10 shrink-0 space-y-3 rounded-t-3xl border-t border-white/15 bg-slate-900 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-xl space-y-3">
          <div className="flex flex-wrap gap-2">
            {names.map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={name === n}
                onClick={() => setName(n)}
                className={`rounded-full border px-4 py-2 text-sm ${name === n ? "border-primary/60 bg-primary/20 text-primary" : "border-white/20 bg-white/10"}`}
              >
                {n}
              </button>
            ))}
            <input
              aria-label="Name of this place"
              placeholder="Or type a name"
              value={names.includes(name) ? "" : name}
              maxLength={MAX_NAME}
              onChange={(e) => setName(e.target.value)}
              className="min-w-[8rem] flex-1 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-base placeholder:text-muted-foreground"
            />
          </div>

          {native && (
            <label className="flex items-center justify-between gap-3 text-sm">
              <span className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-primary" /> Sky alerts for this place
              </span>
              <Switch checked={alerts} onCheckedChange={setAlerts} aria-label="Sky alerts here" />
            </label>
          )}

          <p className="min-h-[2lh] text-xs text-muted-foreground" aria-live="polite">
            <span className="font-mono">{placeText(at)}</span>
            {exact && inside === true && " · Sky alerts work here."}
            {exact && inside === false && (
              <span className="text-amber-300">
                {" "}
                · No detailed forecast covers this spot now, so sky alerts will not come. You can
                still save it.
              </span>
            )}
          </p>
          {problem && (
            <p role="alert" className="text-xs text-rose-300">
              {problem}
            </p>
          )}

          <button
            type="button"
            disabled={!ready || busy || moving}
            onClick={() =>
              exact ? void save() : mapRef.current?.setZoom(Math.min(zoom + 3, EXACT_ZOOM + 2))
            }
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-3.5 text-base font-semibold text-primary-foreground disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {!exact ? "Zoom in closer" : native && alerts ? "Alert me here" : "Save this place"}
          </button>
        </div>
      </div>
    </div>
  );
}
