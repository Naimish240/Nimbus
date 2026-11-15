import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Sparkles, Thermometer, X } from "lucide-react";
import { fmt, type TooltipData } from "@/components/globe/tooltip-data";

export type GlobeTooltipHandle = {
  /** Move the tooltip to a screen position without re-rendering (called every animation frame). */
  setPosition: (x: number, y: number, visible: boolean) => void;
};

/** The floating "Focal Pin" card that follows the target marker. */
export const GlobeTooltip = forwardRef<
  GlobeTooltipHandle,
  {
    data: TooltipData | null;
    minimized: boolean;
    onMinimizedChange: (minimized: boolean) => void;
    lightningActive: boolean;
    rainbowActive: boolean;
    /** What the forecast says about each in the scene, shown under the scores. */
    lightningNote: string;
    rainbowNote: string;
    onToggleLightning: () => void;
    onToggleRainbow: () => void;
    onOpenSounding?: (() => void) | undefined;
  }
>(function GlobeTooltip(
  {
    data,
    minimized,
    onMinimizedChange,
    lightningActive,
    rainbowActive,
    lightningNote,
    rainbowNote,
    onToggleLightning,
    onToggleRainbow,
    onOpenSounding,
  },
  ref,
) {
  const elRef = useRef<HTMLDivElement>(null);
  // Only flips when the marker crosses the threshold, so it does not re-render per frame.
  const [placeBelow, setPlaceBelow] = useState(false);

  useImperativeHandle(ref, () => ({
    setPosition(x, y, visible) {
      const el = elRef.current;
      if (!el) return;
      const below = y < 230;
      el.style.visibility = visible ? "visible" : "hidden";
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, ${below ? "12px" : "-105%"})`;
      setPlaceBelow(below);
    },
  }));

  return (
    <div
      ref={elRef}
      className="pointer-events-none absolute left-0 top-0 z-30"
      style={{ visibility: "hidden", willChange: "transform" }}
    >
      {data ? (
        <>
          {minimized ? (
            <div className="flex flex-col items-center">
              {placeBelow && (
                <div className="mb-1 h-2 w-2 rotate-45 border-l border-t border-white/20 bg-panel/85 backdrop-blur-2xl" />
              )}
              <button
                type="button"
                onClick={() => onMinimizedChange(false)}
                className="pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-panel/80 backdrop-blur-xl shadow-xl hover:bg-panel/95 transition-all hover:scale-110 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]"
                aria-label="Restore tooltip"
              >
                <div className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
              </button>
              {!placeBelow && (
                <div className="mt-1 h-2 w-2 rotate-45 border-r border-b border-white/25 bg-slate-900/45 backdrop-blur-3xl" />
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center">
              {placeBelow && (
                <div className="mx-auto -mb-1.5 h-2.5 w-2.5 rotate-45 border-l border-t border-white/25 bg-slate-900/45 backdrop-blur-3xl z-10" />
              )}
              <div className="pointer-events-auto rounded-2xl border border-white/25 bg-slate-900/45 p-2.5 sm:p-3 shadow-2xl backdrop-blur-3xl text-slate-100 min-w-[215px] max-w-[270px] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)]">
                <div className="flex items-center justify-between border-b border-white/10 pb-1.5 mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                    <span className="font-mono text-[11px] font-semibold tracking-wide text-white/90 uppercase">
                      Focal Pin
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onMinimizedChange(true)}
                    className="text-white/50 hover:text-white p-0.5 rounded-md transition-colors"
                    aria-label="Minimize tooltip"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Comprehensive Weather Variables - Compact 2 Column Grid */}
                <div className="grid grid-cols-2 gap-x-2.5 gap-y-1 font-mono text-[10.5px]">
                  <div className="flex justify-between items-center text-slate-300">
                    <span>🌡️ Temp</span>
                    <span className="font-bold text-amber-300">{fmt(data.temp, "°C")}</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-300">
                    <span>☁️ Clouds</span>
                    <span className="font-bold text-slate-100">{fmt(data.clouds, "%")}</span>
                  </div>

                  <div className="flex justify-between items-center text-slate-300">
                    <span>💧 Humid</span>
                    <span className="font-bold text-cyan-300">{fmt(data.humidity, "%")}</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-300">
                    <span>👁️ Vis</span>
                    <span className="font-bold text-slate-100">{fmt(data.vis, "km")}</span>
                  </div>

                  <div className="flex justify-between items-center text-slate-300">
                    <span>🌧️ Rain</span>
                    <span className="font-bold text-blue-400">{fmt(data.rain, "mm")}</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-300">
                    <span>💨 Wind</span>
                    <span className="font-bold text-emerald-400">
                      {data.windSpd === null ? "--" : `${data.windSpd}k ${data.windDir}`}
                    </span>
                  </div>
                </div>

                {/* Probability of Detection (PoD) Section */}
                <div className="mt-2 pt-1.5 border-t border-white/10 grid grid-cols-2 gap-1.5 font-mono text-[10px]">
                  <div className="flex items-center justify-between p-1 rounded-lg bg-white/5 border border-white/10">
                    <span className="text-yellow-300 font-medium flex items-center gap-0.5">
                      ⚡ Ltng
                    </span>
                    <span
                      className={`px-1 py-0.2 rounded text-[9.5px] font-bold ${
                        (data.lightningPoD ?? 0) >= 50
                          ? "bg-red-500/30 text-red-300 border border-red-500/40"
                          : (data.lightningPoD ?? 0) >= 25
                            ? "bg-yellow-500/30 text-yellow-300 border border-yellow-500/40"
                            : "bg-white/10 text-white/70"
                      }`}
                    >
                      {fmt(data.lightningPoD, "%")}
                    </span>
                  </div>

                  <div className="flex items-center justify-between p-1 rounded-lg bg-white/5 border border-white/10">
                    <span className="text-pink-300 font-medium flex items-center gap-0.5">
                      🌈 Rainb
                    </span>
                    <span
                      className={`px-1 py-0.2 rounded text-[9.5px] font-bold ${
                        (data.rainbowPoD ?? 0) >= 50
                          ? "bg-emerald-500/30 text-emerald-300 border border-emerald-500/40"
                          : (data.rainbowPoD ?? 0) >= 25
                            ? "bg-cyan-500/30 text-cyan-300 border border-cyan-500/40"
                            : "bg-white/10 text-white/70"
                      }`}
                      title={`Antisolar: ${data.rainbowDirection}`}
                    >
                      {fmt(data.rainbowPoD, "%")}
                    </span>
                  </div>
                </div>

                {/* What the 3D bolts and bow are drawn from */}
                <div className="mt-2 space-y-0.5 font-mono text-[9px] leading-tight text-white/60">
                  <p>⚡ {lightningNote}</p>
                  <p>🌈 {rainbowNote}</p>
                </div>
                <div className="mt-2 pt-1.5 border-t border-white/10 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onToggleLightning()}
                    className={`flex-1 py-1 px-1.5 rounded-lg text-[9.5px] font-bold border transition-colors flex items-center justify-center gap-1 ${
                      lightningActive
                        ? "bg-yellow-500/30 border-yellow-400 text-yellow-200"
                        : "bg-white/5 border-white/15 text-white/70 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <span>⚡</span>
                    {lightningActive ? "Hide Bolts" : "3D Bolts"}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleRainbow()}
                    className={`flex-1 py-1 px-1.5 rounded-lg text-[9.5px] font-bold border transition-colors flex items-center justify-center gap-1 ${
                      rainbowActive
                        ? "bg-pink-500/30 border-pink-400 text-pink-200"
                        : "bg-white/5 border-white/15 text-white/70 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <Sparkles className="h-3 w-3 text-pink-400" />
                    {rainbowActive ? "Hide Arc" : "3D Rainbow"}
                  </button>
                </div>

                {onOpenSounding && (
                  <div className="mt-1.5 pt-1 border-t border-white/10">
                    <button
                      type="button"
                      onClick={onOpenSounding}
                      className="w-full py-1 px-2 rounded-lg text-[10px] font-bold border border-primary/40 bg-primary/20 text-primary hover:bg-primary/30 transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                    >
                      <Thermometer className="h-3.5 w-3.5" />
                      <span>Vertical Sounding Profile</span>
                    </button>
                  </div>
                )}
              </div>
              {!placeBelow && (
                <div className="mx-auto -mt-1.5 h-2.5 w-2.5 rotate-45 border-r border-b border-white/25 bg-slate-900/45 backdrop-blur-3xl z-10" />
              )}
            </div>
          )}
        </>
      ) : (
        <div className="pointer-events-auto -translate-y-2 rounded-xl border border-white/25 bg-slate-900/45 px-3 py-2 font-mono text-[10.5px] text-slate-300 backdrop-blur-3xl">
          Loading forecast…
        </div>
      )}
    </div>
  );
});
