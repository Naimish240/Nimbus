import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { loadCesium } from "@/lib/cesium-loader";
import type { GridPoint, ProfileResponse, WindLevelGrid } from "@/lib/api-types";
import { GlobeTooltip, type GlobeTooltipHandle } from "@/components/globe/GlobeTooltip";
import { createLayers } from "@/components/globe/layers";
import { createViewer, MAX_ZOOM_M, MIN_ZOOM_M } from "@/components/globe/scene";
import {
  sameTooltip,
  tooltipFromGridPoint,
  tooltipFromProfile,
  type TooltipData,
} from "@/components/globe/tooltip-data";
import {
  defaultLayerToggles,
  type CesiumViewer,
  type LayerContext,
  type LayerToggles,
  type LiveWeather,
  type WeatherFeature,
} from "@/components/globe/types";

export type { LayerToggles, WeatherFeature };

type Props = {
  hour: number;
  visibility: boolean;
  entry?: { lon: number; lat: number };
  layerToggles?: LayerToggles;
  heatmapIntensity?: number;
  onFeature: (feature: WeatherFeature | null) => void;
  onLocation: (coordinates: { lon: number; lat: number }) => void;
  onCameraMove?: (altitude: number, azimuth: number, tilt: number) => void;
  forecastData?: GridPoint[] | null;
  windLevels?: WindLevelGrid[];
  gridLats?: number[];
  gridLons?: number[];
  pointWeather?: ProfileResponse | null | undefined;
  currentTime?: Date;
  onOpenSounding?: () => void;
};

export type NavigationAction = "forward" | "back" | "left" | "right" | "up" | "down";
export type WeatherGlobeHandle = {
  setNavigation: (action: NavigationAction, active: boolean) => void;
  nudge: (action: NavigationAction) => void;
  setAltitude: (meters: number) => void;
  setAzimuth: (degrees: number) => void;
  setTilt: (degrees: number) => void;
  recenter: () => void;
};

const CENTER = { lon: 78.96, lat: 20.59 };

const WeatherGlobe = forwardRef<WeatherGlobeHandle, Props>(function WeatherGlobe(
  {
    hour,
    entry,
    layerToggles = defaultLayerToggles,
    heatmapIntensity = 0.6,
    onFeature,
    onLocation,
    onCameraMove,
    forecastData,
    windLevels,
    gridLats,
    gridLons,
    pointWeather,
    currentTime,
    onOpenSounding,
  },
  ref,
) {
  const entryRef = useRef(entry ?? CENTER);
  useEffect(() => {
    entryRef.current = entry ?? CENTER;
  }, [entry]);

  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<CesiumViewer>(null);
  const cesiumRef = useRef<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const cesiumReadyRef = useRef(false);
  const tooltipRef = useRef<GlobeTooltipHandle>(null);
  const setRoadsVisibleRef = useRef<(visible: boolean) => void>(() => {});
  const markerRef = useRef<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any

  const [layers] = useState(createLayers);

  const [tooltipMinimized, setTooltipMinimized] = useState(false);
  const [userRainbow, setUserRainbow] = useState<boolean | null>(null);
  const [userLightning, setUserLightning] = useState<boolean | null>(null);
  const [tooltipData, setTooltipData] = useState<TooltipData | null>(() =>
    pointWeather ? tooltipFromProfile(pointWeather) : null,
  );

  // Live atmospheric values the layers read when they build.
  const lw = useRef<LiveWeather>({
    lon: (entry ?? CENTER).lon,
    lat: (entry ?? CENTER).lat,
    alt: 6200,
    azimuth: 20,
    tilt: -25,
    temp: pointWeather?.surface?.t2m ?? 18.5,
    humidity: pointWeather?.surface?.rh ?? 65,
    precip: pointWeather?.surface?.precip ?? 0.2,
    clouds: pointWeather?.surface?.clouds ?? 68,
    vis: pointWeather?.surface?.visibility_km ?? 12.4,
    u10: pointWeather?.surface?.u10 ?? 5,
    v10: pointWeather?.surface?.v10 ?? 4,
    thunder: false,
    lightningPoD: pointWeather?.pod?.lightning?.pod ?? 15,
    rainbowPoD: pointWeather?.pod?.rainbow?.pod ?? 35,
    antisolarAzimuth: pointWeather?.pod?.rainbow?.antisolar_azimuth_deg ?? 270,
    sunElevation: pointWeather?.pod?.rainbow?.sun_elevation_deg ?? 15,
    phase: 0,
  });

  const lightningActive =
    userLightning !== null
      ? userLightning
      : Boolean((tooltipData?.lightningPoD ?? 0) >= 40 || lw.current.thunder);
  const rainbowActive =
    userRainbow !== null ? userRainbow : Boolean((tooltipData?.rainbowPoD ?? 0) >= 40);

  // Latest props for code that runs outside React's render (Cesium callbacks, animation frames).
  const latest = useRef({
    toggles: layerToggles,
    forecast: {
      data: forecastData ?? null,
      windLevels: windLevels ?? [],
      lats: gridLats ?? [],
      lons: gridLons ?? [],
    },
    heatmapIntensity,
    showLightning: lightningActive,
    showRainbow: rainbowActive,
    onFeature,
    onLocation,
    onCameraMove,
    pointWeather,
  });
  latest.current = {
    toggles: layerToggles,
    forecast: {
      data: forecastData ?? null,
      windLevels: windLevels ?? [],
      lats: gridLats ?? [],
      lons: gridLons ?? [],
    },
    heatmapIntensity,
    showLightning: lightningActive,
    showRainbow: rainbowActive,
    onFeature,
    onLocation,
    onCameraMove,
    pointWeather,
  };

  const cameraState = useRef({ headingDeg: 20, pitchDeg: -25, range: 6200 });

  const updateCameraLock = useCallback(() => {
    const viewer = viewerRef.current;
    const C = cesiumRef.current;
    if (!viewer || !C || viewer.isDestroyed?.()) return;
    const target = C.Cartesian3.fromDegrees(entryRef.current.lon, entryRef.current.lat, 0);
    const { headingDeg, pitchDeg, range } = cameraState.current;
    viewer.camera.lookAt(
      target,
      new C.HeadingPitchRange(C.Math.toRadians(headingDeg), C.Math.toRadians(pitchDeg), range),
    );
    latest.current.onCameraMove?.(range, headingDeg, pitchDeg);
  }, []);

  /** (Re)build every layer from the latest data. */
  const buildLayers = useCallback(() => {
    const C = cesiumRef.current;
    const viewer = viewerRef.current;
    if (!cesiumReadyRef.current || !C || !viewer || viewer.isDestroyed?.()) return;
    const l = latest.current;
    const ctx: LayerContext = {
      C,
      viewer,
      center: entryRef.current,
      toggles: l.toggles,
      live: lw.current,
      forecast: l.forecast,
      heatmapIntensity: l.heatmapIntensity,
      showLightning: l.showLightning,
      showRainbow: l.showRainbow,
    };
    for (const layer of layers.all) layer.update(ctx);
    setRoadsVisibleRef.current(Boolean(l.toggles.roads));
  }, [layers]);

  useImperativeHandle(ref, () => ({
    setNavigation: () => {},
    nudge: () => {},
    setAltitude: (meters) => {
      cameraState.current.range = Math.max(MIN_ZOOM_M, Math.min(MAX_ZOOM_M, meters));
      updateCameraLock();
    },
    setAzimuth: (degrees) => {
      cameraState.current.headingDeg = ((degrees % 360) + 360) % 360;
      updateCameraLock();
    },
    setTilt: (degrees) => {
      cameraState.current.pitchDeg = Math.max(-88, Math.min(-5, degrees));
      updateCameraLock();
    },
    recenter: () => {
      cameraState.current = { headingDeg: 20, pitchDeg: -25, range: 6200 };
      updateCameraLock();
    },
  }));

  // Exact point profile -> live values and tooltip.
  useEffect(() => {
    if (!pointWeather?.surface) return;
    const s = pointWeather.surface;
    const p = pointWeather.pod;
    const live = lw.current;
    live.precip = s.precip ?? 0;
    live.temp = s.t2m ?? 0;
    live.humidity = Math.round(s.rh ?? 0);
    live.clouds = Math.round(s.clouds ?? 0);
    live.vis = s.visibility_km ?? 12.4;
    live.u10 = s.u10 ?? 0;
    live.v10 = s.v10 ?? 0;
    live.lightningPoD = p?.lightning?.pod ?? 0;
    live.rainbowPoD = p?.rainbow?.pod ?? 0;
    live.antisolarAzimuth = Math.round(p?.rainbow?.antisolar_azimuth_deg ?? live.antisolarAzimuth);
    live.sunElevation = p?.rainbow?.sun_elevation_deg ?? live.sunElevation;
    setTooltipData(tooltipFromProfile(pointWeather));
  }, [pointWeather]);

  // Nearest grid point stands in for the profile until one has loaded.
  useEffect(() => {
    if (pointWeather?.surface || !forecastData || forecastData.length === 0) return;
    let best: GridPoint | null = null;
    let minD = Infinity;
    for (const pt of forecastData) {
      const d = Math.hypot(pt.lon - entryRef.current.lon, pt.lat - entryRef.current.lat);
      if (d < minD) {
        minD = d;
        best = pt;
      }
    }
    if (!best || minD >= 6.0) return;
    const live = lw.current;
    live.precip = best.precip;
    live.temp = best.t2m;
    live.humidity = Math.round(best.rh);
    live.clouds = best.clouds;
    live.vis = best.visibility_km;
    live.u10 = best.u10;
    live.v10 = best.v10;
    live.thunder = best.thunder;
    live.lightningPoD = best.pod_lightning;
    live.rainbowPoD = best.pod_rainbow;
    live.antisolarAzimuth = best.antisolar_azimuth;
    live.sunElevation = best.sun_elevation;
    const next = tooltipFromGridPoint(best);
    setTooltipData((prev) => (sameTooltip(prev, next) ? prev : next));
    buildLayers();
  }, [forecastData, entry, pointWeather, buildLayers]);

  // Rebuild layers when anything they draw changes.
  useEffect(() => {
    buildLayers();
  }, [
    buildLayers,
    layerToggles,
    entry,
    userRainbow,
    userLightning,
    pointWeather,
    forecastData,
    windLevels,
    gridLats,
    gridLons,
  ]);

  useEffect(() => {
    layers.heatmap.setAlpha(heatmapIntensity);
  }, [layers, heatmapIntensity]);

  // ── Create the Cesium viewer once ─────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    let animFrame = 0;
    let handler: any; // eslint-disable-line @typescript-eslint/no-explicit-any

    loadCesium()
      .then((C) => {
        if (disposed || !containerRef.current || viewerRef.current) return;
        cesiumRef.current = C;
        const { viewer, setRoadsVisible } = createViewer(
          C,
          containerRef.current,
          Boolean(latest.current.toggles.roads),
        );
        viewerRef.current = viewer;
        setRoadsVisibleRef.current = setRoadsVisible;

        const s = entryRef.current;
        markerRef.current = viewer.entities.add({
          id: "target-fpv-marker",
          position: C.Cartesian3.fromDegrees(s.lon, s.lat, 10),
          point: {
            pixelSize: 12,
            color: C.Color.fromCssColorString("#ffffff"),
            outlineColor: C.Color.fromCssColorString("#a3a3a3"),
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          ellipse: {
            semiMajorAxis: 350,
            semiMinorAxis: 350,
            material: C.Color.fromCssColorString("#ffffff").withAlpha(0.15),
            heightReference: C.HeightReference.CLAMP_TO_GROUND,
          },
        });

        updateCameraLock();

        handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
        handler.setInputAction((click: { position: unknown }) => {
          const picked = viewer.scene.pick(click.position);
          if (picked && picked.id && picked.id.id === "target-fpv-marker") {
            setTooltipMinimized(false);
            return;
          }
          const ray = viewer.camera.getPickRay(click.position);
          const cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
          if (!cart) return;
          const pt = C.Cartographic.fromCartesian(cart);
          const newLon = C.Math.toDegrees(pt.longitude);
          const newLat = C.Math.toDegrees(pt.latitude);
          if (Math.hypot(newLon - entryRef.current.lon, newLat - entryRef.current.lat) < 0.01) {
            setTooltipMinimized(false);
            return;
          }
          entryRef.current = { lon: newLon, lat: newLat };
          if (markerRef.current) markerRef.current.position = cart;
          setTooltipMinimized(false);
          latest.current.onFeature(null);
          latest.current.onLocation({ lon: newLon, lat: newLat });
          updateCameraLock();
        }, C.ScreenSpaceEventType.LEFT_CLICK);

        cesiumReadyRef.current = true;
        buildLayers();

        // Frame loop: project the marker for the tooltip, track the camera, set fog.
        let prev = performance.now();
        const animate = () => {
          if (disposed || viewer.isDestroyed?.()) return;
          const now = performance.now();
          const dt = Math.min((now - prev) / 1000, 0.05);
          prev = now;
          lw.current.phase += dt * 2.0;

          const point = entryRef.current;
          const canvasPos = C.SceneTransforms.worldToWindowCoordinates(
            viewer.scene,
            C.Cartesian3.fromDegrees(point.lon, point.lat, 20),
          );
          if (canvasPos) tooltipRef.current?.setPosition(canvasPos.x, canvasPos.y, true);
          else tooltipRef.current?.setPosition(0, 0, false);

          const target = C.Cartesian3.fromDegrees(point.lon, point.lat, 0);
          cameraState.current.headingDeg = Math.round(
            (C.Math.toDegrees(viewer.camera.heading) + 360) % 360,
          );
          cameraState.current.pitchDeg = Math.round(C.Math.toDegrees(viewer.camera.pitch));
          cameraState.current.range = Math.round(
            C.Cartesian3.distance(target, viewer.camera.positionWC),
          );

          viewer.scene.fog.density = latest.current.toggles.visibility
            ? Math.min(0.0028, 0.00012 + 0.002 / Math.max(0.5, lw.current.vis))
            : 0.00008;

          animFrame = requestAnimationFrame(animate);
        };
        animFrame = requestAnimationFrame(animate);
      })
      .catch((e: unknown) => console.error("Cesium init failed", e));

    return () => {
      disposed = true;
      cesiumReadyRef.current = false;
      cancelAnimationFrame(animFrame);
      handler?.destroy?.();
      const v = viewerRef.current;
      if (v && !v.isDestroyed?.()) for (const layer of layers.all) layer.dispose(v);
      v?.destroy?.();
      viewerRef.current = null;
    };
  }, [layers, buildLayers, updateCameraLock]);

  // Sun position and sky brightness follow the timeline.
  useEffect(() => {
    const v = viewerRef.current;
    const C = cesiumRef.current;
    if (!v || !C || v.isDestroyed?.()) return;
    const dateToUse = currentTime ?? new Date(Date.now() + hour * 3_600_000);
    v.clock.shouldAnimate = false;
    v.clock.currentTime = C.JulianDate.fromDate(dateToUse);
    v.scene.light = new C.SunLight();
    v.scene.globe.enableLighting = true;
    v.scene.skyAtmosphere.brightnessShift =
      -0.35 + Math.max(0, Math.sin(((hour - 6) / 24) * Math.PI * 2)) * 0.35;
  }, [hour, currentTime]);

  return (
    <div className="absolute inset-0 select-none">
      <div
        ref={containerRef}
        className="absolute inset-0"
        aria-label="Interactive atmospheric 3D map"
      />
      <GlobeTooltip
        ref={tooltipRef}
        data={tooltipData}
        minimized={tooltipMinimized}
        onMinimizedChange={setTooltipMinimized}
        lightningActive={lightningActive}
        rainbowActive={rainbowActive}
        onToggleLightning={() => setUserLightning(!lightningActive)}
        onToggleRainbow={() => setUserRainbow(!rainbowActive)}
        onOpenSounding={onOpenSounding}
      />
    </div>
  );
});

WeatherGlobe.displayName = "WeatherGlobe";
export default WeatherGlobe;
