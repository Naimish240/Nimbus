import { Pause, Play } from "lucide-react";
import { StepSlider } from "@/components/home/StepSlider";
import { stepLabel } from "@/lib/time";

/** The play / scrub card shown in the pinned-profile overview. */
export function TimelineCard({
  index,
  count,
  offsets,
  isPlaying,
  timeText,
  dateText,
  onChange,
  onTogglePlay,
}: {
  index: number;
  count: number;
  /** Minutes from the first step to each step. */
  offsets: number[];
  isPlaying: boolean;
  timeText: string;
  dateText: string;
  onChange: (index: number) => void;
  onTogglePlay: () => void;
}) {
  return (
    <div className="rounded-2xl border border-white/15 bg-white/[0.07] backdrop-blur-xl shadow-lg p-3 sm:p-4 font-mono text-xs shrink-0 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onTogglePlay}
            className="h-8 w-8 rounded-xl bg-primary/20 hover:bg-primary/30 border border-primary/40 flex items-center justify-center text-primary transition-all active:scale-95 shadow-sm"
            title={isPlaying ? "Pause automatic playback" : "Play forecast timeline"}
          >
            {isPlaying ? (
              <Pause className="h-4 w-4 fill-primary" />
            ) : (
              <Play className="h-4 w-4 fill-primary ml-0.5" />
            )}
          </button>
          <span className="font-bold text-foreground text-xs sm:text-sm">
            {stepLabel(index, offsets)} Forecast
          </span>
        </div>
        <span className="text-[11px] sm:text-xs text-muted-foreground">
          {timeText}, {dateText}
        </span>
      </div>
      <StepSlider
        variant="panel"
        index={index}
        count={count}
        offsets={offsets}
        onChange={onChange}
      />
    </div>
  );
}
