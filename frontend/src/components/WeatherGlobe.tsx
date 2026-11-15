import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { loadCesium } from "@/lib/cesium-loader";
import type { ProfileResponse } from "@/lib/api-types";
import { GlobeTooltip, type GlobeTooltipHandle } from "@/components/globe/GlobeTooltip";
import { createLayers } from "@/components/globe/layers";
import { createViewer, DEFAULT_CAMERA, MAX_ZOOM_M, MIN_ZOOM_M } from "@/components/globe/scene";
import { tooltipFromProfile, type TooltipData } from "@/components/globe/tooltip-data";
import {
  defaultLayerToggles,
  type CesiumViewer,
  type LayerContext,
  type LayerToggles,
  type PointWeather,
  type SceneData,
  type SliceAxis,
  type WeatherFeature,
} from "@/components/globe/types";

export type { LayerToggles, WeatherFeature };

type Props = {
  entry?: { lon: number; lat: number };
  layerToggles?: LayerToggles;
  heatmapIntensity?: number;
  /** Vertical exaggeration of terrain and of every layer's heights. */
  exaggeration?: number;
  sliceAxis?: SliceAxis;
  /** Outline the data domain (for WRF runs). */
  showDomain?: boolean;
  /** Fit the camera to this distance when `nonce` changes (a new WRF domain). */
  frame?: { range: number; nonce: number } | null;
  /** 3D volume and surface fields to draw; layers that need data that is missing draw nothing. */
  data: SceneData;
  pointWeather?: ProfileResponse | null | undefined;
  currentTime?: Date;
  onFeature: (feature: WeatherFeature | null) => void;
  onLocation: (coordinates: { lon: number; lat: number }) => void;
  onCameraMove?: (altitude: number, azimuth: number, tilt: number) => void;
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

function pointFromProfile(p: ProfileResponse | null | undefined): PointWeather | null {
  if (!p?.pod) return null;
  return {
    thunder: false,
    lightningPoD: p.pod.lightning?.pod ?? 0,
    rainbowPoD: p.pod.rainbow?.pod ?? 0,
    antisolarAzimuth: p.pod.rainbow?.antisolar_azimuth_deg ?? 270,
    sunElevation: p.pod.rainbow?.sun_elevation_deg ?? 15,
  };
}

const WeatherGlobe = forwardRef<WeatherGlobeHandle, Props>(function WeatherGlobe(
  {
    entry,
    layerToggles = defaultLayerToggles,
    heatmapIntensity = 0.6,
    exaggeration = 8,
    sliceAxis = "we",
    showDomain = false,
    frame = null,
    data,
    pointWeather,
    currentTime,
    onFeature,
    onLocation,
    onCameraMove,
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

  const point = pointFromProfile(pointWeather);
  const lightningActive =
    userLightning !== null ? userLightning : Boolean((point?.lightningPoD ?? 0) >= 40);
  const rainbowActive =
    userRainbow !== null ? userRainbow : Boolean((point?.rainbowPoD ?? 0) >= 40);

  // Latest props for code that runs outside React's render (Cesium callbacks).
  const latest = useRef({
    toggles: layerToggles,
    data,
    point,
    heatmapIntensity,
    exaggeration,
    sliceAxis,
    showDomain,
    showLightning: lightningActive,
    showRainbow: rainbowActive,
    onFeature,
    onLocation,
    onCameraMove,
  });
  latest.current = {
    toggles: layerToggles,
    data,
    point,
    heatmapIntensity,
    exaggeration,
    sliceAxis,
    showDomain,
    showLightning: lightningActive,
    showRainbow: rainbowActive,
    onFeature,
    onLocation,
    onCameraMove,
  };

  const cameraState = useRef({ ...DEFAULT_CAMERA });

  const updateCameraLock = useCallback(() => {
    const viewer = viewerRef.current;
    const C = cesiumRef.current;
    if (!viewer || !C || viewer.isDestroyed?.()) return;
    const { lon, lat } = entryRef.current;
    // Aim at the (exaggerated) ground under the pin, not at sea level.
    const ground = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(lon, lat)) ?? 0;
    const target = C.Cartesian3.fromDegrees(lon, lat, ground * latest.current.exaggeration);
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
      data: l.data,
      point: l.point,
      heatmapIntensity: l.heatmapIntensity,
      exaggeration: l.exaggeration,
      sliceAxis: l.sliceAxis,
      showDomain: l.showDomain,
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
      cameraState.current = { ...DEFAULT_CAMERA };
      updateCameraLock();
    },
  }));

  useEffect(() => {
    setTooltipData(pointWeather ? tooltipFromProfile(pointWeather) : null);
  }, [pointWeather]);

  // Vertical exaggeration applies to terrain through Cesium and to layers through their heights.
  useEffect(() => {
    const v = viewerRef.current;
    if (v && !v.isDestroyed?.()) v.scene.verticalExaggeration = exaggeration;
    updateCameraLock();
  }, [exaggeration, updateCameraLock]);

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
    data,
    exaggeration,
    sliceAxis,
    showDomain,
  ]);

  useEffect(() => {
    if (!frame) return;
    cameraState.current.range = Math.max(MIN_ZOOM_M, Math.min(MAX_ZOOM_M, frame.range));
    updateCameraLock();
  }, [frame, updateCameraLock]);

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
        viewer.scene.verticalExaggeration = latest.current.exaggeration;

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
          // At regional scale one pixel is kilometres, so "same spot" is about 5 km.
          if (Math.hypot(newLon - entryRef.current.lon, newLat - entryRef.current.lat) < 0.05) {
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

        // Frame loop: project the marker for the tooltip and track the camera.
        const animate = () => {
          if (disposed || viewer.isDestroyed?.()) return;
          const here = entryRef.current;
          const canvasPos = C.SceneTransforms.worldToWindowCoordinates(
            viewer.scene,
            C.Cartesian3.fromDegrees(here.lon, here.lat, 20),
          );
          if (canvasPos) tooltipRef.current?.setPosition(canvasPos.x, canvasPos.y, true);
          else tooltipRef.current?.setPosition(0, 0, false);

          const target = C.Cartesian3.fromDegrees(here.lon, here.lat, 0);
          cameraState.current.headingDeg = Math.round(
            (C.Math.toDegrees(viewer.camera.heading) + 360) % 360,
          );
          cameraState.current.pitchDeg = Math.round(C.Math.toDegrees(viewer.camera.pitch));
          cameraState.current.range = Math.round(
            C.Cartesian3.distance(target, viewer.camera.positionWC),
          );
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

  // Sun position follows the timeline.
  useEffect(() => {
    const v = viewerRef.current;
    const C = cesiumRef.current;
    if (!v || !C || v.isDestroyed?.()) return;
    v.clock.shouldAnimate = false;
    v.clock.currentTime = C.JulianDate.fromDate(currentTime ?? new Date());
    v.scene.light = new C.SunLight();
    v.scene.globe.enableLighting = true;
  }, [currentTime]);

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
