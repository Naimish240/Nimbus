import { groundHeight } from "@/components/globe/ground-height";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { loadCesium } from "@/lib/cesium-loader";
import type { ProfileResponse } from "@/lib/api-types";
import { StandHereView, type SkyMark } from "@/components/StandHereView";
import { sightlines } from "@/components/globe/sightline";
import { direction } from "@/lib/look";
import { moonPosition } from "@/lib/moon";
import { nightSky, seenThrough } from "@/lib/night-sky";
import { solarPosition } from "@/lib/sun";
import { GlobeTooltip, type GlobeTooltipHandle } from "@/components/globe/GlobeTooltip";
import { createLayers } from "@/components/globe/layers";
import {
  createViewer,
  DEFAULT_CAMERA,
  MAX_ZOOM_M,
  maxPhoneScale,
  MIN_ZOOM_M,
} from "@/components/globe/scene";
import { changed, createRenderDriver, type RenderDriver } from "@/components/globe/render-driver";
import { createGovernor } from "@/components/globe/render-governor";
import { isLite, isPhone } from "@/lib/device-tier";
import { tooltipFromProfile, type TooltipData } from "@/components/globe/tooltip-data";
import {
  defaultLayerToggles,
  type CesiumViewer,
  type LayerContext,
  type LayerToggles,
  type RainbowDraw,
  type StormInput,
  type SceneData,
  type SliceAxis,
  type WeatherFeature,
} from "@/components/globe/types";
import { diagnoseRainbow, previewSite, STRIKE_POD, stormCells, strikeSites } from "@/lib/phenomena";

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
  forceLightning?: boolean | null;
  forceRainbow?: boolean | null;
  precipIntensity?: number | null;
  isSnow?: boolean;
  fogDensity?: number | null;
  /** Look around from the ground at the pin, facing this way (degrees from north) at first. */
  stand?: { heading: number } | null;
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

/** Distance a rainbow is drawn at when no rain fixes it, and the range it is kept within so it
 *  stays readable at regional zoom. */
const BOW_DEFAULT_M = 60_000;
const BOW_MIN_M = 40_000;
const BOW_MAX_M = 100_000;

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
    forceLightning = null,
    forceRainbow = null,
    precipIntensity = null,
    isSnow,
    fogDensity = null,
    stand = null,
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
  const driverRef = useRef<RenderDriver | null>(null);
  /** Frames are only drawn on request: call this after changing anything in the scene. */
  const redraw = useCallback(() => driverRef.current?.invalidate(), []);

  // On phones the focal-pin card starts folded to its pin, so it does not cover the sky.
  const [tooltipMinimized, setTooltipMinimized] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 768,
  );
  const [userRainbow, setUserRainbow] = useState<boolean | null>(null);
  const [userLightning, setUserLightning] = useState<boolean | null>(null);
  const [tooltipData, setTooltipData] = useState<TooltipData | null>(() =>
    pointWeather ? tooltipFromProfile(pointWeather) : null,
  );

  // Lightning and the rainbow come from the volume: where it scores thunderstorms, and whether
  // an observer at the pin has rain opposite a low sun. Without a volume (IFS, or an hour that has
  // none) the pin's own scores stand in. The buttons override: on shows a preview even when the
  // forecast has none, off hides them.
  const pin = entry ?? CENTER;
  const volume = data.volume;
  // Development only: `?storm=80` pretends the pin scores 80 % so strokes can be seen without a real storm.
  const devStorm = import.meta.env.DEV
    ? Number(new URLSearchParams(window.location.search).get("storm") ?? NaN)
    : NaN;
  const pinLightning = Number.isFinite(devStorm)
    ? devStorm
    : (pointWeather?.pod?.lightning.pod ?? 0);
  const pinRainbow = pointWeather?.pod?.rainbow.pod ?? 0;
  const timeMs = currentTime
    ? currentTime.getTime()
    : volume
      ? Date.parse(volume.header.valid_time)
      : 0;

  const forecastSites = useMemo(() => {
    if (volume) return strikeSites(volume);
    return pinLightning >= STRIKE_POD
      ? [previewSite(null, pin.lat, pin.lon, pinLightning, true)]
      : [];
  }, [volume, pin.lat, pin.lon, pinLightning]);
  const bow = useMemo(
    () => diagnoseRainbow(volume, pin.lat, pin.lon, new Date(timeMs || Date.now())),
    [volume, pin.lat, pin.lon, timeMs],
  );
  const sunAllowsBow = bow.sunElevation > 0 && bow.sunElevation <= 42;
  const bowForecast = bow.forecast || (!volume && sunAllowsBow && pinRainbow >= 40);

  const lightningActive =
    forceLightning ?? userLightning ?? (forecastSites.length > 0 || Number.isFinite(devStorm));
  const rainbowActive = forceRainbow ?? userRainbow ?? bowForecast;

  const lightning = useMemo(
    () =>
      !lightningActive
        ? []
        : forecastSites.length > 0
          ? forecastSites
          : [previewSite(volume, pin.lat, pin.lon)],
    [lightningActive, forecastSites, volume, pin.lat, pin.lon],
  );
  // Stormy area for the stroke renderer: every column that scores a thunderstorm.
  const cells = useMemo(() => (volume ? stormCells(volume) : []), [volume]);
  const storm = useMemo<StormInput | null>(
    () =>
      lightningActive ? { cells, pin: { lat: pin.lat, lon: pin.lon }, pinPod: pinLightning } : null,
    [lightningActive, cells, pin.lat, pin.lon, pinLightning],
  );
  const rainbow = useMemo<RainbowDraw | null>(
    () =>
      rainbowActive
        ? {
            antisolarAzimuth: bow.antisolarAzimuth,
            // A preview outside the valid sun angles is drawn as if the sun were just inside them.
            sunElevation: Math.max(0.5, Math.min(41, bow.sunElevation)),
            rangeM: Math.max(BOW_MIN_M, Math.min(BOW_MAX_M, bow.rainDistanceM ?? BOW_DEFAULT_M)),
            forecast: bowForecast,
          }
        : null,
    [rainbowActive, bow, bowForecast],
  );

  // The tooltip says why each effect is on, in a few words.
  const stormPod = Math.max(
    Number.isFinite(devStorm) ? devStorm : 0,
    forecastSites.reduce((m, st) => Math.max(m, st.pod), 0),
    cells.reduce((m, c) => Math.max(m, c.pod), 0),
  );
  const lightningNote =
    stormPod >= STRIKE_POD ? `storm score ${stormPod}%` : "no storm forecast here";
  const rainbowNote = bowForecast
    ? `rain opposite a low sun (${Math.round(bow.sunElevation)}°)`
    : volume || !sunAllowsBow
      ? bow.note
      : "conditions not met";

  // A button press only lasts for the pin and the time it was made at: hiding a storm once must not
  // hide every later one.
  useEffect(() => {
    setUserLightning(null);
    setUserRainbow(null);
  }, [pin.lat, pin.lon, timeMs]);

  // Latest props for code that runs outside React's render (Cesium callbacks).
  const latest = useRef({
    toggles: layerToggles,
    data,
    heatmapIntensity,
    exaggeration,
    sliceAxis,
    showDomain,
    storm,
    lightning,
    rainbow,
    currentTime,
    precipIntensity,
    isSnow,
    fogDensity,
    onFeature,
    onLocation,
    onCameraMove,
  });
  latest.current = {
    toggles: layerToggles,
    data,
    heatmapIntensity,
    exaggeration,
    sliceAxis,
    showDomain,
    storm,
    lightning,
    rainbow,
    currentTime,
    precipIntensity,
    isSnow,
    fogDensity,
    onFeature,
    onLocation,
    onCameraMove,
  };

  // While someone stands at the pin, StandHereView has the camera and the orbit waits as it was.
  const standing = useRef(false);
  standing.current = stand !== null;
  const marks = useMemo<SkyMark[]>(() => {
    if (!stand) return [];
    const at = new Date(timeMs || Date.now());
    const sun = solarPosition(pin.lat, pin.lon, at);
    const moon = moonPosition(pin.lat, pin.lon, at);
    const out: SkyMark[] = [];
    if (sun.elevation > -1) out.push({ key: "sun", label: "☀️ Sun", ...sun });
    if (moon.elevation > 0)
      out.push({ key: "moon", label: `🌙 Moon, ${Math.round(moon.lit * 100)}% lit`, ...moon });
    // The top of the bow stands 42° from the point opposite the sun.
    if (rainbowActive && sunAllowsBow)
      out.push({
        key: "rainbow",
        label: bowForecast ? "🌈 Rainbow" : "🌈 Rainbow (preview)",
        azimuth: sun.antisolarAzimuth,
        elevation: 42 - sun.elevation,
      });
    const cosLat = Math.cos((pin.lat * Math.PI) / 180);
    const storms = cells
      .map((c) => {
        const e = (c.lon - pin.lon) * cosLat * 111.2;
        const n = (c.lat - pin.lat) * 111.2;
        return { pod: c.pod, km: Math.hypot(e, n), az: (Math.atan2(e, n) * 180) / Math.PI };
      })
      .filter((c) => c.pod >= STRIKE_POD && c.km <= 80)
      .sort((a, b) => a.km - b.km);
    if (lightningActive && storms[0])
      out.push({
        key: "storm",
        label: `⚡ Storm, ${Math.max(1, Math.round(storms[0].km))} km`,
        azimuth: (storms[0].az + 360) % 360,
        elevation: 8,
      });
    return out;
  }, [
    stand,
    timeMs,
    pin.lat,
    pin.lon,
    rainbowActive,
    sunAllowsBow,
    bowForecast,
    lightningActive,
    cells,
  ]);

  // What the forecast lets through from each part of the sky; without a volume, its total cloud.
  const clouds = pointWeather?.surface.clouds;
  const isStanding = stand !== null;
  const through = useMemo(() => {
    if (!isStanding) return () => 1;
    const lines = volume && sightlines(volume, pin.lat, pin.lon);
    return lines || (() => 1 - (clouds ?? 0) / 100);
  }, [isStanding, volume, pin.lat, pin.lon, clouds]);
  const heavens = useMemo(() => {
    if (!isStanding) return null;
    const at = new Date(timeMs || Date.now());
    const sun = solarPosition(pin.lat, pin.lon, at);
    const moon = moonPosition(pin.lat, pin.lon, at);
    const disc = (p: { azimuth: number; elevation: number }) => {
      const dir = direction(p.azimuth, p.elevation);
      return { dir, clear: seenThrough(through(dir)) };
    };
    return {
      chart: nightSky(pin.lat, pin.lon, at, through),
      sun: disc(sun),
      moon: { ...disc(moon), lit: moon.lit },
    };
  }, [isStanding, timeMs, pin.lat, pin.lon, through]);

  const cameraState = useRef({ ...DEFAULT_CAMERA });

  const updateCameraLock = useCallback(() => {
    const viewer = viewerRef.current;
    const C = cesiumRef.current;
    if (!viewer || !C || viewer.isDestroyed?.() || standing.current) return;
    const { lon, lat } = entryRef.current;
    // Aim at the (exaggerated) ground under the pin, not at sea level.
    const ground = groundHeight(viewer.scene.globe, C.Cartographic.fromDegrees(lon, lat)) ?? 0;
    const target = C.Cartesian3.fromDegrees(lon, lat, ground * latest.current.exaggeration);
    const { headingDeg, pitchDeg, range } = cameraState.current;
    viewer.camera.lookAt(
      target,
      new C.HeadingPitchRange(C.Math.toRadians(headingDeg), C.Math.toRadians(pitchDeg), range),
    );
    redraw();
    latest.current.onCameraMove?.(range, headingDeg, pitchDeg);
  }, [redraw]);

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
      heatmapIntensity: l.heatmapIntensity,
      exaggeration: l.exaggeration,
      sliceAxis: l.sliceAxis,
      showDomain: l.showDomain,
      storm: l.storm,
      lightning: l.lightning,
      rainbow: l.rainbow,
      time:
        l.currentTime ?? (l.data.volume ? new Date(l.data.volume.header.valid_time) : undefined),
      precipIntensity: l.precipIntensity ?? undefined,
      isSnow: l.isSnow,
      fogDensity: l.fogDensity ?? undefined,
    };
    for (const layer of layers.all) layer.update(ctx);
    setRoadsVisibleRef.current(Boolean(l.toggles.roads));
    redraw();
  }, [layers, redraw]);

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
    updateCameraLock(); // which also redraws
  }, [exaggeration, updateCameraLock]);

  // Rebuild layers when anything they draw changes.
  useEffect(() => {
    buildLayers();
  }, [
    buildLayers,
    layerToggles,
    entry,
    storm,
    lightning,
    rainbow,
    currentTime,
    precipIntensity,
    isSnow,
    fogDensity,
    data,
    exaggeration,
    sliceAxis,
    showDomain,
  ]);

  // Sync Cesium scene fog density
  useEffect(() => {
    const v = viewerRef.current;
    if (!v || v.isDestroyed?.()) return;
    if (fogDensity !== null && fogDensity !== undefined) {
      v.scene.fog.enabled = fogDensity > 0;
      v.scene.fog.density = fogDensity;
    } else {
      // Back to the forecast: the scene's normal distance fog (see globe/scene.ts).
      v.scene.fog.enabled = true;
      v.scene.fog.density = 0.0002;
    }
    redraw();
  }, [fogDensity, redraw]);

  // Sync Cesium scene clock so atmosphere, dynamic sky, and sun lighting follow currentTime
  useEffect(() => {
    const viewer = viewerRef.current;
    const C = cesiumRef.current;
    if (!viewer || !C || viewer.isDestroyed?.() || !currentTime) return;
    viewer.clock.currentTime = C.JulianDate.fromDate(currentTime);
    redraw();
  }, [currentTime, redraw]);

  useEffect(() => {
    if (!frame) return;
    cameraState.current.range = Math.max(MIN_ZOOM_M, Math.min(MAX_ZOOM_M, frame.range));
    updateCameraLock();
  }, [frame, updateCameraLock]);

  useEffect(() => {
    layers.heatmap.setAlpha(heatmapIntensity);
    redraw();
  }, [layers, heatmapIntensity, redraw]);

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
        // The effects that follow the timeline ran before there was a viewer.
        viewer.clock.shouldAnimate = false;
        viewer.clock.currentTime = C.JulianDate.fromDate(latest.current.currentTime ?? new Date());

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
          redraw();
          setTooltipMinimized(false);
          latest.current.onFeature(null);
          latest.current.onLocation({ lon: newLon, lat: newLat });
          updateCameraLock();
        }, C.ScreenSpaceEventType.LEFT_CLICK);

        // Phones trade pixels for smoothness as they go; desktops stay at full resolution.
        const phone = isPhone();
        const governor = phone ? createGovernor(viewer.resolutionScale, maxPhoneScale()) : null;
        driverRef.current = createRenderDriver(viewer, {
          device: isLite() ? "lite" : phone ? "phone" : "desktop",
          animating: () => layers.all.some((layer) => layer.animates?.()),
          onFrameTime: (ms, now) => {
            const scale = governor?.sample(ms, now);
            if (scale) viewer.resolutionScale = scale;
          },
        });

        cesiumReadyRef.current = true;
        buildLayers();

        // Frame loop: project the marker for the tooltip and track the camera. It does nothing while
        // neither the camera nor the pin has moved.
        const seen: number[] = [];
        const animate = () => {
          if (disposed || viewer.isDestroyed?.()) return;
          animFrame = requestAnimationFrame(animate);
          const marker = markerRef.current;
          if (marker && marker.show === standing.current) {
            marker.show = !standing.current;
            redraw();
          }
          if (standing.current) {
            seen.length = 0;
            return;
          }
          const here = entryRef.current;
          const { positionWC: at, directionWC: to } = viewer.camera;
          const { clientWidth, clientHeight } = viewer.scene.canvas;
          const view = [at.x, at.y, at.z, to.x, to.y, to.z, clientWidth, clientHeight];
          view.push(viewer.camera.frustum.fov, here.lon, here.lat);
          if (!changed(seen, view)) return;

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
          cameraState.current.range = Math.round(C.Cartesian3.distance(target, at));
        };
        animFrame = requestAnimationFrame(animate);
      })
      .catch((e: unknown) => console.error("Cesium init failed", e));

    return () => {
      disposed = true;
      cesiumReadyRef.current = false;
      cancelAnimationFrame(animFrame);
      driverRef.current?.destroy();
      driverRef.current = null;
      handler?.destroy?.();
      const v = viewerRef.current;
      if (v && !v.isDestroyed?.()) for (const layer of layers.all) layer.dispose(v);
      v?.destroy?.();
      viewerRef.current = null;
    };
  }, [layers, buildLayers, updateCameraLock, redraw]);

  // Sun position follows the timeline.
  useEffect(() => {
    const v = viewerRef.current;
    const C = cesiumRef.current;
    if (!v || !C || v.isDestroyed?.()) return;
    v.clock.shouldAnimate = false;
    v.clock.currentTime = C.JulianDate.fromDate(currentTime ?? new Date());
    v.scene.light = new C.SunLight();
    v.scene.globe.enableLighting = true;
    redraw();
  }, [currentTime, redraw]);

  return (
    <div className="absolute inset-0 select-none">
      <div
        ref={containerRef}
        className="absolute inset-0"
        aria-label="Interactive atmospheric 3D map"
      />
      {stand && heavens && (
        <StandHereView
          viewerRef={viewerRef}
          cesiumRef={cesiumRef}
          place={pin}
          heading={stand.heading}
          marks={marks}
          chart={heavens.chart}
          sun={heavens.sun}
          moon={heavens.moon}
          onLeave={updateCameraLock}
        />
      )}
      <div className={stand ? "hidden" : "contents"}>
        <GlobeTooltip
          ref={tooltipRef}
          data={tooltipData}
          minimized={tooltipMinimized}
          onMinimizedChange={setTooltipMinimized}
          lightningActive={lightningActive}
          rainbowActive={rainbowActive}
          lightningNote={lightningNote}
          rainbowNote={rainbowNote}
          onToggleLightning={() => setUserLightning(!lightningActive)}
          onToggleRainbow={() => setUserRainbow(!rainbowActive)}
          onOpenSounding={onOpenSounding}
        />
      </div>
    </div>
  );
});

WeatherGlobe.displayName = "WeatherGlobe";
export default WeatherGlobe;
