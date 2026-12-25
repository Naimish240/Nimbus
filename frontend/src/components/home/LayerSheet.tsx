import { ChevronLeft, ChevronRight } from "lucide-react";
import { CameraControls } from "@/components/home/CameraControls";
import { DataStamp } from "@/components/home/DataStamp";
import { LayerButtons } from "@/components/home/LayerButtons";
import { MapLegend } from "@/components/home/MapLegend";
import { StepSlider } from "@/components/home/StepSlider";
import type { LayerToggles, SliceAxis } from "@/components/globe/types";
import type { WrfRun } from "@/lib/api-types";
import { runName } from "@/lib/wrf";
import { globalModelOf, isWrf, SOURCE_LABELS, wrfSource, type Source } from "@/lib/sources";
import { stepLabel } from "@/lib/time";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const runLabel = (runs: WrfRun[], source: Source) =>
  runName(runs.find((r) => wrfSource(r.id) === source) ?? { id: source.slice(4), name: null });

export type SheetPage = 0 | 1 | 2; // 0 = timeline, 1 = camera, 2 = layers

/** The 3D view's bottom sheet: timeline, camera controls, layer toggles, and the colour legend. */
export function LayerSheet({
  model,
  onModelChange,
  runs,
  index,
  count,
  offsets,
  timeText,
  dateText,
  onIndexChange,
  initTime,
  validTime,
  dataError,
  altitude,
  azimuth,
  tilt,
  exaggeration,
  onAltitude,
  onAzimuth,
  onTilt,
  onExaggeration,
  sliceAxis,
  onSliceAxis,
  hasVolume,
  layerToggles,
  heatmapIntensity,
  onToggleLayer,
  onIntensity,
  page: bottomPage,
  onPage: setBottomPage,
}: {
  model: Source;
  onModelChange: (model: Source) => void;
  /** Completed WRF runs, selectable next to the global models. */
  runs: WrfRun[];
  index: number;
  count: number;
  /** Minutes from the first step to each step. */
  offsets: number[];
  timeText: string;
  dateText: string;
  onIndexChange: (index: number) => void;
  initTime: string | null | undefined;
  validTime: string | null | undefined;
  dataError: Error | null;
  altitude: number;
  azimuth: number;
  tilt: number;
  exaggeration: number;
  onAltitude: (meters: number) => void;
  onAzimuth: (degrees: number) => void;
  onTilt: (degrees: number) => void;
  onExaggeration: (factor: number) => void;
  sliceAxis: SliceAxis;
  onSliceAxis: (axis: SliceAxis) => void;
  hasVolume: boolean;
  layerToggles: LayerToggles;
  heatmapIntensity: number;
  onToggleLayer: (key: keyof LayerToggles) => void;
  onIntensity: (value: number) => void;
  page: SheetPage;
  onPage: (page: SheetPage) => void;
}) {
  return (
    <section className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex flex-col items-center gap-2 sm:gap-3 px-2 sm:px-4">
      <div className="relative w-full max-w-xl sm:max-w-2xl flex items-center gap-1.5 sm:gap-2 pointer-events-none">
        {/* Left Navigation Arrow */}
        <button
          type="button"
          onClick={() => setBottomPage(bottomPage === 0 ? 2 : ((bottomPage - 1) as 0 | 1 | 2))}
          className="pointer-events-auto shrink-0 p-1.5 sm:p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
          aria-label="Previous sheet page"
        >
          <ChevronLeft className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
        </button>

        <div className="glass-sheet pointer-events-auto w-full rounded-3xl border border-border/60 shadow-2xl relative overflow-hidden backdrop-blur-2xl flex-1">
          {/* Page indicator dots */}
          <div className="flex justify-center gap-1.5 pt-3 pb-1">
            <button
              type="button"
              onClick={() => setBottomPage(0)}
              className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 0 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
            />
            <button
              type="button"
              onClick={() => setBottomPage(1)}
              className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 1 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
            />
            <button
              type="button"
              onClick={() => setBottomPage(2)}
              className={`h-1.5 rounded-full transition-all duration-300 ${bottomPage === 2 ? "w-5 bg-primary" : "w-1.5 bg-foreground/20 hover:bg-foreground/40"}`}
            />
          </div>

          {/* Sliding pages container */}
          <div className="relative">
            <div
              className="flex transition-transform duration-400 ease-[cubic-bezier(0.32,0.72,0,1)]"
              style={{ transform: `translateX(-${bottomPage * 100}%)` }}
            >
              <div id="tour-timeline" className="w-full flex-shrink-0 p-5">
                <div className="mb-3 flex items-center justify-between px-1">
                  <div className="flex items-center gap-3">
                    <div>
                      <Select value={model} onValueChange={(v) => onModelChange(v as Source)}>
                        <SelectTrigger className="h-auto border-none bg-transparent p-0 font-mono text-sm font-bold text-foreground focus:ring-0">
                          <SelectValue placeholder="Source">
                            {model === "auto"
                              ? "Auto"
                              : isWrf(model)
                                ? `WRF · ${runLabel(runs, model)}`
                                : SOURCE_LABELS[model]}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent className="bg-panel/90 backdrop-blur-2xl border-border/60 text-foreground">
                          <SelectItem value="auto">{SOURCE_LABELS.auto}</SelectItem>
                          <SelectItem value="gfs">{SOURCE_LABELS.gfs}</SelectItem>
                          <SelectItem value="ifs">{SOURCE_LABELS.ifs}</SelectItem>
                          {runs.map((r) => (
                            <SelectItem key={r.id} value={wrfSource(r.id)}>
                              WRF · {runName(r)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                          Forecast
                        </span>
                        <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-primary/20 text-primary border border-primary/30">
                          {stepLabel(index, offsets)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <span className="block text-[10px] text-muted-foreground uppercase">
                      {dateText}
                    </span>
                    <span className="text-xl font-bold text-foreground">{timeText}</span>
                  </div>
                </div>
                <div className="relative mt-2">
                  <StepSlider
                    variant="sheet"
                    index={index}
                    count={count}
                    offsets={offsets}
                    onChange={onIndexChange}
                  />
                  <DataStamp
                    className="mt-1.5 block px-1"
                    model={isWrf(model) ? "wrf" : globalModelOf(model)}
                    initTime={initTime}
                    validTime={validTime}
                    error={dataError}
                  />
                </div>
              </div>

              {/* PAGE 1: Camera Controls */}
              <div className="w-full flex-shrink-0 p-5">
                <CameraControls
                  exaggeration={exaggeration}
                  onExaggeration={onExaggeration}
                  altitude={altitude}
                  azimuth={azimuth}
                  tilt={tilt}
                  onAltitude={onAltitude}
                  onAzimuth={onAzimuth}
                  onTilt={onTilt}
                />
              </div>

              {/* PAGE 2: 3D Layers & Mutually Exclusive Heatmaps */}
              <div
                id="tour-layer-controls"
                className="w-full flex-shrink-0 p-3 sm:p-5 flex flex-col justify-center gap-2.5 sm:gap-3 overflow-hidden"
              >
                <LayerButtons
                  sliceAxis={sliceAxis}
                  onSliceAxis={onSliceAxis}
                  layerToggles={layerToggles}
                  heatmapIntensity={heatmapIntensity}
                  onToggle={onToggleLayer}
                  onIntensity={onIntensity}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Navigation Arrow */}
        <button
          type="button"
          onClick={() => setBottomPage(bottomPage === 2 ? 0 : ((bottomPage + 1) as 0 | 1 | 2))}
          className="pointer-events-auto shrink-0 p-1.5 sm:p-2 rounded-full glass-pill transition-opacity opacity-100 hover:bg-white/10"
          aria-label="Next sheet page"
        >
          <ChevronRight className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
        </button>
      </div>

      {/* Bottom Dynamic Weather Ramps Legend with Explicit Values & Color Ranges */}
      <MapLegend layerToggles={layerToggles} hasVolume={hasVolume} />
    </section>
  );
}
