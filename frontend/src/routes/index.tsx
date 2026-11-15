import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AppHeader } from "@/components/home/AppHeader";
import { HowToPanel } from "@/components/home/HowToPanel";
import { LayerSheet, type SheetPage } from "@/components/home/LayerSheet";
import { SceneNotice } from "@/components/home/SceneNotice";
import { PinnedProfilePanel, type PinTab } from "@/components/home/PinnedProfilePanel";
import { SettingsModal } from "@/components/SettingsModal";
import type { LayerToggles, WeatherFeature, WeatherGlobeHandle } from "@/components/WeatherGlobe";
import { useTimeline } from "@/hooks/use-timeline";
import { gridQuery, profileQuery, volumeQuery } from "@/lib/api";
import type { ForecastModel, LatLon } from "@/lib/api-types";
import { boxAround, surfaceFromGrid, surfaceFromVolume } from "@/lib/fields";
import { DEFAULT_CAMERA } from "@/components/globe/scene";
import type { SliceAxis } from "@/components/globe/types";
import { formatClock, formatDay } from "@/lib/time";
import { startAppWalkthrough } from "@/lib/walkthrough";

const WeatherGlobe = lazy(() => import("@/components/WeatherGlobe"));
const WeatherMap2D = lazy(() => import("@/components/WeatherMap2D"));

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tour?: boolean | undefined; settings?: boolean | undefined } => ({
    tour: search["tour"] === true || search["tour"] === "true" ? true : undefined,
    settings: search["settings"] === true || search["settings"] === "true" ? true : undefined,
  }),
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nimbus - 3D Atmospheric Weather" },
      {
        name: "description",
        content:
          "Explore high-fidelity 3D atmospheric weather, volumetric clouds, precipitation radar heatmaps, and wind vectors.",
      },
    ],
  }),
  component: AtmosphericFinder,
});

const MODEL_KEY = "nimbus_forecast_model";
const PREFETCH_AHEAD = 2;

function loadModel(): ForecastModel {
  try {
    const saved = localStorage.getItem(MODEL_KEY);
    return saved === "ifs" ? "ifs" : "gfs";
  } catch {
    return "gfs";
  }
}

/** Show a toast while `error` is set, and clear it when the error goes away. */
function useErrorToast(id: string, title: string, error: Error | null) {
  useEffect(() => {
    if (error) toast.error(title, { id, description: error.message, duration: Infinity });
    else toast.dismiss(id);
  }, [id, title, error]);
}

function AtmosphericFinder() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const searchParams = Route.useSearch() as { tour?: boolean; settings?: boolean };
  const [settingsOpen, setSettingsOpen] = useState(Boolean(searchParams?.settings));
  useEffect(() => {
    if (searchParams?.settings) setSettingsOpen(true);
  }, [searchParams?.settings]);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    if (searchParams?.settings) {
      navigate({ to: "/", search: (prev) => ({ ...prev, settings: undefined }), replace: true });
    }
  }, [navigate, searchParams?.settings]);

  const [index, setIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [, setFeature] = useState<WeatherFeature | null>(null);

  // Mutually exclusive scalar heatmaps: only one of rain, temp, or humidity can be active
  const [layerToggles, setLayerToggles] = useState<LayerToggles>({
    clouds: true,
    rain: true,
    temp: false,
    humidity: false,
    wind: true,
    slice: false,
    roads: false,
  });
  const [heatmapIntensity, setHeatmapIntensity] = useState(0.6);

  const [altitude, setAltitude] = useState(DEFAULT_CAMERA.range);
  const [azimuth, setAzimuth] = useState(DEFAULT_CAMERA.headingDeg);
  const [tilt, setTilt] = useState(DEFAULT_CAMERA.pitchDeg);
  const [exaggeration, setExaggeration] = useState(8);
  const [sliceAxis, setSliceAxis] = useState<SliceAxis>("we");
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [bottomPage, setBottomPage] = useState<SheetPage>(0);

  const [mobilePinTab, setMobilePinTab] = useState<PinTab>("overview");
  const [selectedProfile, setSelectedProfile] = useState<LatLon | null>(null);
  const [location, setLocation] = useState<{ lon: number; lat: number }>({
    lon: 78.96,
    lat: 20.59,
  });
  const [forecastModel, setForecastModel] = useState<ForecastModel>(loadModel);

  const globeRef = useRef<WeatherGlobeHandle>(null);

  // ── Time ─────────────────────────────────────────────────────────────────
  const timeline = useTimeline(forecastModel);
  const count = timeline.times.length;
  const safeIndex = Math.min(index, count - 1);
  useEffect(() => {
    if (index !== safeIndex) setIndex(safeIndex);
  }, [index, safeIndex]);

  const currentTime = useMemo(
    () => timeline.times[safeIndex] ?? timeline.times[0] ?? new Date(),
    [timeline.times, safeIndex],
  );
  const hour = Math.round(
    (currentTime.getTime() - (timeline.times[0]?.getTime() ?? 0)) / 3_600_000,
  );
  const targetISO = currentTime.toISOString();

  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => setIndex((prev) => (prev + 1) % Math.max(1, count)), 1800);
    return () => clearInterval(interval);
  }, [isPlaying, count]);

  // ── Data ─────────────────────────────────────────────────────────────────
  // Active focal coordinate: pinned point in 2D or active focal coordinate in 3D
  const activeCoord = selectedProfile || location;
  // Wait for the real valid times: the local stand-in list would ask for hours that may not exist.
  const ready = !timeline.isFallback;
  const profileQ = useQuery({
    ...profileQuery(forecastModel, activeCoord, targetISO),
    enabled: ready,
  });
  const profile = profileQ.data;

  // 3D data: the volume (GFS, inside the area with 3D data) for clouds, rain, wind and slices.
  // Surface heatmaps come from the volume too, or from a surface grid where there is no volume.
  const box = useMemo(
    () => boxAround(activeCoord.lat, activeCoord.lon),
    [activeCoord.lat, activeCoord.lon],
  );
  const wantVolume = ready && view === "3d" && forecastModel === "gfs";
  const hasVolumeHour = timeline.volumeTimes.has(targetISO);
  const volumeQ = useQuery({
    ...volumeQuery(forecastModel, targetISO, box),
    enabled: wantVolume && hasVolumeHour,
  });
  const volume = wantVolume && hasVolumeHour ? (volumeQ.data ?? null) : null;
  const gridQ = useQuery({
    ...gridQuery(forecastModel, targetISO, box),
    enabled: ready && view === "3d" && !volume && !volumeQ.isPending,
  });
  const surface = useMemo(() => {
    if (volume) return surfaceFromVolume(volume);
    return gridQ.data ? surfaceFromGrid(gridQ.data) : null;
  }, [volume, gridQ.data]);
  const sceneData = useMemo(() => ({ volume, surface }), [volume, surface]);

  const sceneNotice =
    view !== "3d"
      ? null
      : forecastModel !== "gfs"
        ? "3D cloud, rain and wind layers need GFS. Showing surface fields only."
        : !hasVolumeHour
          ? "No 3D data for this hour. Showing surface fields only."
          : volumeQ.error
            ? `${volumeQ.error.message}. Showing surface fields only.`
            : null;

  // Fetch the next steps ahead of the playhead so playback does not stall on every frame.
  useEffect(() => {
    if (!ready) return;
    for (let k = 1; k <= PREFETCH_AHEAD; k++) {
      const t = timeline.times[safeIndex + k];
      if (!t) break;
      const iso = t.toISOString();
      void queryClient.prefetchQuery(profileQuery(forecastModel, activeCoord, iso));
      if (wantVolume && timeline.volumeTimes.has(iso)) {
        void queryClient.prefetchQuery(volumeQuery(forecastModel, iso, box));
      }
    }
  }, [
    queryClient,
    ready,
    timeline.times,
    timeline.volumeTimes,
    safeIndex,
    forecastModel,
    activeCoord,
    wantVolume,
    box,
  ]);

  useErrorToast("times-error", "Forecast times unavailable", timeline.error);
  useErrorToast("profile-error", "Point forecast unavailable", profileQ.error);
  useErrorToast("grid-error", "Surface forecast unavailable", view === "3d" ? gridQ.error : null);

  // ── Tour ─────────────────────────────────────────────────────────────────
  const handleRunTour = useCallback(() => {
    startAppWalkthrough({
      onOpenPin: () => {
        setSelectedProfile({ lat: 20.59, lon: 78.96 });
        setMobilePinTab("overview");
      },
      onShowOverview: () => setMobilePinTab("overview"),
      onShowSoundingChart: () => setMobilePinTab("chart"),
      onLaunch3D: () => {
        setLocation({ lat: 20.59, lon: 78.96 });
        setView("3d");
        setSelectedProfile(null);
      },
      onShowTimeline: () => setBottomPage(0),
      onShowLayers: () => setBottomPage(2),
      onReturnTo2D: () => {
        setView("2d");
        setSelectedProfile(null);
      },
    });
  }, []);

  // Launch walkthrough tour if query param ?tour=true is set
  useEffect(() => {
    if (!searchParams?.tour) return;
    const timer = setTimeout(handleRunTour, 700);
    return () => clearTimeout(timer);
  }, [searchParams, handleRunTour]);

  // ── Layers ───────────────────────────────────────────────────────────────
  const toggleLayer = (key: keyof LayerToggles) => {
    setLayerToggles((prev) => {
      if (key === "rain" || key === "temp" || key === "humidity") {
        const turningOn = !prev[key];
        return {
          ...prev,
          rain: key === "rain" ? turningOn : turningOn ? false : prev.rain,
          temp: key === "temp" ? turningOn : turningOn ? false : prev.temp,
          humidity: key === "humidity" ? turningOn : turningOn ? false : prev.humidity,
        };
      }
      return { ...prev, [key]: !prev[key] };
    });
  };

  const handleModelChange = (model: ForecastModel) => {
    setForecastModel(model);
    try {
      localStorage.setItem(MODEL_KEY, model);
    } catch {
      /* storage unavailable */
    }
  };

  const timeText = useMemo(() => formatClock(currentTime), [currentTime]);
  const dateText = useMemo(() => formatDay(currentTime), [currentTime]);
  const dataError = volumeQ.error ?? gridQ.error ?? profileQ.error;

  return (
    <main className="relative h-[100dvh] w-screen overflow-hidden bg-background font-sans text-foreground select-none">
      <Suspense fallback={<div className="absolute inset-0 bg-background" />}>
        {view === "2d" ? (
          <div id="tour-2d-map" className="h-full w-full">
            <WeatherMap2D
              center={location}
              selectedProfile={selectedProfile}
              onDropPoint={(pt) => {
                setLocation(pt);
                setView("3d");
              }}
              onMapClick={(point) => {
                setLocation(point);
                setSelectedProfile(point);
              }}
            />
          </div>
        ) : (
          <WeatherGlobe
            ref={globeRef}
            currentTime={currentTime}
            pointWeather={profile}
            layerToggles={layerToggles}
            heatmapIntensity={heatmapIntensity}
            exaggeration={exaggeration}
            sliceAxis={sliceAxis}
            entry={location}
            data={sceneData}
            onFeature={setFeature}
            onLocation={setLocation}
            onOpenSounding={() => setSelectedProfile({ lat: location.lat, lon: location.lon })}
            onCameraMove={(alt, az, t) => {
              setAltitude(alt);
              setAzimuth(az);
              setTilt(t);
            }}
          />
        )}
      </Suspense>

      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />

      <AppHeader
        location={location}
        view={view}
        onReturnTo2D={() => setView("2d")}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <SceneNotice message={sceneNotice} />

      {view === "2d" && !selectedProfile && <HowToPanel onRunTour={handleRunTour} />}

      {selectedProfile && (
        <PinnedProfilePanel
          point={selectedProfile}
          view={view}
          profile={profile}
          error={profileQ.error}
          model={forecastModel}
          mobileTab={mobilePinTab}
          index={safeIndex}
          count={count}
          stepHours={timeline.stepHours}
          isPlaying={isPlaying}
          timeText={timeText}
          dateText={dateText}
          onTabChange={setMobilePinTab}
          onIndexChange={setIndex}
          onTogglePlay={() => setIsPlaying(!isPlaying)}
          onLaunch3D={(pt) => {
            setLocation({ lat: pt.lat, lon: pt.lon });
            setView("3d");
            setSelectedProfile(null);
          }}
          onClose={() => setSelectedProfile(null)}
        />
      )}

      {view === "3d" && (
        <LayerSheet
          model={forecastModel}
          onModelChange={handleModelChange}
          index={safeIndex}
          count={count}
          stepHours={timeline.stepHours}
          timeText={timeText}
          dateText={dateText}
          onIndexChange={setIndex}
          initTime={volume?.header.init_time ?? gridQ.data?.init_time ?? profile?.init_time}
          validTime={volume?.header.valid_time ?? gridQ.data?.valid_time ?? profile?.valid_time}
          dataError={dataError}
          exaggeration={exaggeration}
          onExaggeration={(v) => setExaggeration(v)}
          sliceAxis={sliceAxis}
          onSliceAxis={setSliceAxis}
          hasVolume={volume !== null}
          altitude={altitude}
          azimuth={azimuth}
          tilt={tilt}
          onAltitude={(v) => {
            setAltitude(v);
            globeRef.current?.setAltitude(v);
          }}
          onAzimuth={(v) => {
            setAzimuth(v);
            globeRef.current?.setAzimuth(v);
          }}
          onTilt={(v) => {
            setTilt(v);
            globeRef.current?.setTilt(v);
          }}
          layerToggles={layerToggles}
          heatmapIntensity={heatmapIntensity}
          onToggleLayer={toggleLayer}
          onIntensity={setHeatmapIntensity}
          page={bottomPage}
          onPage={setBottomPage}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={handleCloseSettings}
        onStartTour={() => {
          handleCloseSettings();
          handleRunTour();
        }}
        forecastModel={forecastModel}
        onForecastModelChange={(model) => handleModelChange(model as ForecastModel)}
      />
    </main>
  );
}
