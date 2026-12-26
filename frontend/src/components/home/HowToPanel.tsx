import { Bell, ChevronRight, Compass, Play } from "lucide-react";

export function HowToPanel({
  onRunTour,
  onOpenPlaces,
}: {
  onRunTour: () => void;
  onOpenPlaces: () => void;
}) {
  return (
    <div
      id="tour-2d-instructions"
      className="pointer-events-auto absolute inset-x-0 bottom-6 z-20 flex justify-center px-4"
    >
      <div className="max-w-lg w-full rounded-3xl border border-white/25 bg-slate-900/45 backdrop-blur-3xl p-4 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.5),inset_0_1px_0_0_rgba(255,255,255,0.3)] space-y-3">
        <div className="flex items-center justify-between border-b border-white/15 pb-2">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-primary" />
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-foreground">
              How to Use Nimbus
            </h3>
          </div>
          <button
            type="button"
            onClick={() => onRunTour()}
            className="text-[10px] font-mono text-primary hover:underline flex items-center gap-1 px-2 py-0.5 rounded-lg bg-primary/10 border border-primary/20"
          >
            <Play className="h-3 w-3 fill-current" /> Launch Tour
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-muted-foreground">
          <div className="flex items-start gap-2 bg-white/[0.07] p-2.5 rounded-xl border border-white/15 backdrop-blur-xl">
            <span className="text-primary font-bold">1.</span>
            <span>
              Click anywhere on the map to pin a location & inspect its full vertical sounding
              profile.
            </span>
          </div>
          <div className="flex items-start gap-2 bg-white/[0.07] p-2.5 rounded-xl border border-white/15 backdrop-blur-xl">
            <span className="text-primary font-bold">2.</span>
            <span>
              Click &apos;Launch 3D Globe Here&apos; in the pinned analysis to explore it in 3D!
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenPlaces}
          className="flex w-full items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/15 p-3 text-left text-sm font-semibold text-foreground hover:bg-primary/25"
        >
          <Bell className="h-4 w-4 shrink-0 text-primary" />
          <span className="flex-1">Get rainbow and storm alerts for your place</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </div>
    </div>
  );
}
