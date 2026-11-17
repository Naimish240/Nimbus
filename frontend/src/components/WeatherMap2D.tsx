import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
// Bundled, so the map renders without reaching a CDN (the Android app may be offline).
import "leaflet/dist/leaflet.css";

export type LatLon = { lat: number; lon: number };

/** A WRF domain being planned: centre and size. Drawn as a box with a draggable centre. */
export type DomainBox = { lat: number; lon: number; widthKm: number; heightKm: number };

/** A completed WRF run's area (and its nest) drawn as thin outlines with a small name label. */
export type RunOutline = {
  id: string;
  name: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  nest?: [number, number, number, number] | undefined;
};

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
  const rectRef = useRef<Leaflet.Rectangle | null>(null);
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

  // The WRF domain box and its drag handle.
  useEffect(() => {
    import("leaflet").then((mod) => {
      const L = ("default" in mod ? mod.default : mod) as typeof Leaflet;
      const map = mapRef.current;
      if (!map) return;
      rectRef.current?.remove();
      handleRef.current?.remove();
      rectRef.current = handleRef.current = null;
      if (!domain) return;

      const bounds = (lat: number, lon: number): Leaflet.LatLngBoundsExpression => {
        const dLat = domain.heightKm / 2 / 110.574;
        const dLon = domain.widthKm / 2 / (111.32 * Math.cos((lat * Math.PI) / 180));
        return [
          [lat - dLat, lon - dLon],
          [lat + dLat, lon + dLon],
        ];
      };
      const rect = L.rectangle(bounds(domain.lat, domain.lon), {
        color: "#fbbf24",
        weight: 2,
        fillColor: "#fbbf24",
        fillOpacity: 0.1,
        interactive: false,
      }).addTo(map);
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
        rect.setBounds(bounds(p.lat, p.lng) as Leaflet.LatLngBoundsLiteral);
      });
      handle.on("dragend", () => {
        const p = handle.getLatLng();
        domainRef.current.move?.({ lat: p.lat, lon: p.lng });
      });
      rectRef.current = rect;
      handleRef.current = handle;
    });
  }, [domain?.lat, domain?.lon, domain?.widthKm, domain?.heightKm, Boolean(domain)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Outlines of completed runs: thin and subtle; the nest is dashed. Never intercept clicks.
  const runsKey = (runs ?? [])
    .map((r) => `${r.id}|${r.name}|${r.bbox.join(",")}|${r.nest?.join(",") ?? ""}`)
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
        const rect = L.rectangle(box(r.bbox), {
          color: "#7dd3fc",
          weight: 1,
          opacity: 0.7,
          fill: false,
          interactive: false,
        }).addTo(layer);
        rect.bindTooltip(r.name, {
          permanent: true,
          direction: "bottom",
          className:
            "!pointer-events-none !border-0 !bg-transparent !p-0 !font-mono !text-[10px] !text-sky-200/80 !shadow-none before:!hidden",
        });
        if (r.nest) {
          L.rectangle(box(r.nest), {
            color: "#7dd3fc",
            weight: 1,
            opacity: 0.6,
            dashArray: "4 4",
            fill: false,
            interactive: false,
          }).addTo(layer);
        }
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
