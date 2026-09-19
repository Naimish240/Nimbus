import { useEffect, useRef } from "react";

export type LatLon = { lat: number; lon: number };
export type WeatherLayer = "temperature" | "clouds" | "humidity" | "precipitation" | "wind";

type Props = {
  center: LatLon;
  hour?: number;
  forecastData?: any[] | null;
  selectedProfile?: LatLon | null;
  windLevel?: number;
  onWindLevelChange?: (level: number) => void;
  layer?: WeatherLayer;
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
  selectedProfile,
  onMapClick,
  registerResolver,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;

  useEffect(() => {
    let disposed = false;
    let map: any;

    import("leaflet").then((mod) => {
      const L: any = (mod as any).default ?? mod;
      if (disposed || !containerRef.current || mapRef.current) return;

      map = L.map(containerRef.current, {
        center: [center.lat, center.lon],
        zoom: 5,
        zoomControl: false,
        attributionControl: true,
        preferCanvas: true,
      });
      mapRef.current = map;

      // Render OSM tiles with tileSize 512 and zoomOffset -1 to make all OSM label text 2x larger
      L.tileLayer(OSM_URL, {
        maxZoom: 19,
        tileSize: 512,
        zoomOffset: -1,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      map.on("click", (event: any) => {
        clickRef.current({ lat: event.latlng.lat, lon: event.latlng.lng });
      });

      if (registerResolver) {
        registerResolver((x: number, y: number) => {
          const rect = containerRef.current?.getBoundingClientRect();
          const localX = rect ? x - rect.left : x;
          const localY = rect ? y - rect.top : y;
          const point = map.containerPointToLatLng([localX, localY]);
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

  // Update pinned marker on selectedProfile
  useEffect(() => {
    import("leaflet").then((mod) => {
      const L: any = (mod as any).default ?? mod;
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
