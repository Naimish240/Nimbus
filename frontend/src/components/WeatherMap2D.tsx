import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
// Bundled, so the map renders without reaching a CDN (the Android app may be offline).
import "leaflet/dist/leaflet.css";

export type LatLon = { lat: number; lon: number };

/** A WRF run being planned: its centre and every level (outermost first), all centred on it.
 *  Drawn as nested boxes with a label each and one draggable centre handle. */
export type DomainBox = {
  lat: number;
  lon: number;
  levels: { sizeKm: number; label: string }[];
};

/** A completed WRF run's area and inner levels drawn as bold outlines with a name label. */
export type RunOutline = {
  id: string;
  name: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  /** The run's colour (lib/run-colors.ts); every run on the map has its own. */
  color?: string | undefined;
  /** Inner levels' areas, outermost first (e.g. the 6 km and 2 km domains of an 18/6/2 km run). */
  inner?: [number, number, number, number][] | undefined;
};

const RUN_LINE = "#0ea5e9"; // sky-500, for a run without its own colour
const RUN_CASING = "#0f172a"; // slate-900
const runLabelStyle = (color: string) =>
  [
    "display:inline-flex",
    "align-items:center",
    "gap:5px",
    "white-space:nowrap",
    "max-width:60vw",
    "overflow:hidden",
    "text-overflow:ellipsis",
    "padding:2px 7px",
    "border-radius:6px",
    `border:2px solid ${color}`,
    "background:rgba(15,23,42,0.88)",
    "color:#f8fafc",
    "font:600 12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace",
    "box-shadow:0 1px 4px rgba(0,0,0,0.45)",
    "pointer-events:none",
  ].join(";");
const swatch = (color: string) =>
  `<span style="flex:none;width:9px;height:9px;border-radius:2px;background:${color}"></span>`;

const escapeHtml = (t: string) =>
  t.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

type Props = {
  center: LatLon;
  runs?: RunOutline[];
  /** When set, a click or a drag of the centre handle moves the domain instead of pinning a point. */
  domain?: DomainBox | null;
  onDomainMove?: (centre: LatLon) => void;
  selectedProfile?: LatLon | null;
  onDropPoint: (point: LatLon) => void;
  onMapClick: (point: LatLon) => void;
  registerResolver?: (resolve: ((x: number, y: number) => LatLon) | null) => void;
  onBoundsChange?: (
    bounds: { min_lat: number; max_lat: number; min_lon: number; max_lon: number } | null,
    zoom: number,
  ) => void;
};

const OSM_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

export default function WeatherMap2D({
  center,
  runs,
  domain,
  onDomainMove,
  selectedProfile,
  onMapClick,
  registerResolver,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Leaflet.Map | null>(null);
  const markerRef = useRef<Leaflet.Marker | null>(null);
  const rectsRef = useRef<Leaflet.Layer[]>([]);
  const handleRef = useRef<Leaflet.Marker | null>(null);
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;
  const domainRef = useRef({ active: Boolean(domain), move: onDomainMove });
  domainRef.current = { active: Boolean(domain), move: onDomainMove };

  useEffect(() => {
    let disposed = false;
    let map: Leaflet.Map | undefined;

    import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      if (disposed || !containerRef.current || mapRef.current) return;

      map = L.map(containerRef.current, {
        center: [center.lat, center.lon],
        zoom: 5,
        zoomControl: false,
        attributionControl: true,
        preferCanvas: true,
      });
      mapRef.current = map;

      // Render crisp, high-DPI OSM tiles without blur
      L.tileLayer(OSM_URL, {
        maxZoom: 19,
        tileSize: 256,
        zoomOffset: 0,
        detectRetina: true,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      map.on("click", (event: Leaflet.LeafletMouseEvent) => {
        const point = { lat: event.latlng.lat, lon: event.latlng.lng };
        if (domainRef.current.active && domainRef.current.move) domainRef.current.move(point);
        else clickRef.current(point);
      });

      if (registerResolver) {
        registerResolver((x: number, y: number) => {
          const rect = containerRef.current?.getBoundingClientRect();
          const localX = rect ? x - rect.left : x;
          const localY = rect ? y - rect.top : y;
          const point = mapRef.current?.containerPointToLatLng([localX, localY]) ?? {
            lat: 0,
            lng: 0,
          };
          return { lat: point.lat, lon: point.lng };
        });
      }
    });

    return () => {
      disposed = true;
      if (registerResolver) registerResolver(null);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update or pan to center if center changes programmatically
  useEffect(() => {
    if (mapRef.current) {
      mapRef.current.panTo([center.lat, center.lon], { animate: true, duration: 0.6 });
    }
  }, [center.lat, center.lon]);

  // The WRF levels (nested boxes with labels) and their drag handle.
  const domainKey = domain ? domain.levels.map((l) => `${l.sizeKm}|${l.label}`).join(";") : "";
  useEffect(() => {
    import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      const map = mapRef.current;
      if (!map) return;
      rectsRef.current.forEach((l) => l.remove());
      handleRef.current?.remove();
      rectsRef.current = [];
      handleRef.current = null;
      if (!domain) return;

      const half = (sizeKm: number, lat: number) => ({
        dLat: sizeKm / 2 / 110.574,
        dLon: sizeKm / 2 / (111.32 * Math.cos((lat * Math.PI) / 180)),
      });
      const last = domain.levels.length - 1;
      const rects: Leaflet.Rectangle[] = [];
      const labels: Leaflet.Marker[] = [];
      const place = (lat: number, lon: number) =>
        domain.levels.forEach((lv, i) => {
          const { dLat, dLon } = half(lv.sizeKm, lat);
          rects[i]?.setBounds([
            [lat - dLat, lon - dLon],
            [lat + dLat, lon + dLon],
          ]);
          labels[i]?.setLatLng([lat + dLat, lon]);
        });
      domain.levels.forEach((lv, i) => {
        const yours = i === last;
        // Outer levels: thin and solid; inner: dashed; the owner's own level: strong, filled.
        const rect = L.rectangle(
          [
            [domain.lat, domain.lon],
            [domain.lat, domain.lon],
          ],
          {
            color: "#fbbf24",
            weight: yours ? 2.5 : 1.5,
            opacity: yours ? 1 : 0.55 + (0.3 * i) / Math.max(1, last),
            dashArray: i === 0 && last > 0 ? undefined : yours ? undefined : "6 4",
            fillColor: "#fbbf24",
            fillOpacity: yours ? 0.12 : 0,
            interactive: false,
          },
        ).addTo(map);
        const tag = L.marker([domain.lat, domain.lon], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            html: `<div style="transform:translate(-50%,-100%);white-space:nowrap;padding:1px 5px;border-radius:6px;background:rgba(15,23,42,.8);color:#fde68a;font:600 10px ui-monospace,monospace;border:1px solid rgba(251,191,36,.5)">${lv.label}</div>`,
            className: "wrf-domain-label",
            iconSize: [0, 0],
          }),
        }).addTo(map);
        rects.push(rect);
        labels.push(tag);
      });
      place(domain.lat, domain.lon);
      const handle = L.marker([domain.lat, domain.lon], {
        draggable: true,
        icon: L.divIcon({
          html: '<div style="width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:9999px;background:#fbbf24;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);cursor:move"></div>',
          className: "wrf-domain-handle",
          iconSize: [0, 0],
        }),
      }).addTo(map);
      handle.on("drag", () => {
        const p = handle.getLatLng();
        place(p.lat, p.lng);
      });
      handle.on("dragend", () => {
        const p = handle.getLatLng();
        domainRef.current.move?.({ lat: p.lat, lon: p.lng });
      });
      rectsRef.current = [...rects, ...labels];
      handleRef.current = handle;
    });
  }, [domain?.lat, domain?.lon, domainKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Outlines of completed runs (inner levels dashed) with a name label. Never intercept clicks.
  const runsKey = (runs ?? [])
    .map(
      (r) =>
        `${r.id}|${r.name}|${r.bbox.join(",")}|${(r.inner ?? []).map((b) => b.join(",")).join("/")}`,
    )
    .join(";");
  useEffect(() => {
    let layer: Leaflet.LayerGroup | null = null;
    let cancelled = false;
    import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      const map = mapRef.current;
      if (cancelled || !map || !runs?.length) return;
      layer = L.layerGroup().addTo(map);
      for (const r of runs) {
        const box = (b: [number, number, number, number]): Leaflet.LatLngBoundsLiteral => [
          [b[1], b[0]],
          [b[3], b[2]],
        ];
        // A dark casing under a bright line: visible on light land, dark sea and in both themes.
        const line = r.color ?? RUN_LINE;
        const outline = (b: [number, number, number, number], dashed: boolean, w: number) => {
          L.rectangle(box(b), {
            color: RUN_CASING,
            weight: w + 3,
            opacity: 0.55,
            fill: false,
            interactive: false,
          }).addTo(layer!);
          L.rectangle(box(b), {
            color: line,
            weight: w,
            opacity: 1,
            dashArray: dashed ? "6 5" : undefined,
            fill: !dashed,
            fillColor: line,
            fillOpacity: 0.07,
            interactive: false,
          }).addTo(layer!);
        };
        outline(r.bbox, false, 2.5);
        for (const b of r.inner ?? []) outline(b, true, 2);
        // The name as a solid label pinned inside the area's north-west corner.
        L.marker([r.bbox[3], r.bbox[0]], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: "",
            iconSize: undefined,
            iconAnchor: [-4, -4],
            html: `<div style="${runLabelStyle(line)}">${swatch(line)}<span style="overflow:hidden;text-overflow:ellipsis">${escapeHtml(r.name)}</span></div>`,
          }),
        }).addTo(layer);
      }
    });
    return () => {
      cancelled = true;
      layer?.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runsKey]);

  // Update pinned marker on selectedProfile
  useEffect(() => {
    import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      const map = mapRef.current;
      if (!map) return;

      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }

      if (selectedProfile) {
        const pinIcon = L.divIcon({
          html: `<div class="flex items-center justify-center -translate-x-1/2 -translate-y-full cursor-pointer animate-bounce">
            <div class="relative flex items-center justify-center">
              <span class="absolute inline-flex h-8 w-8 animate-ping rounded-full bg-primary/40 opacity-75"></span>
              <div class="relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-primary text-primary-foreground shadow-2xl">
                <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 fill-current" viewBox="0 0 24 24">
                  <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
                </svg>
              </div>
            </div>
          </div>`,
          className: "custom-osm-pin",
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        markerRef.current = L.marker([selectedProfile.lat, selectedProfile.lon], {
          icon: pinIcon,
        }).addTo(map);
      }
    });
  }, [selectedProfile]);

  return (
    <div className="absolute inset-0 z-0 isolate select-none">
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
