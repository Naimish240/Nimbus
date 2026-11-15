import { AlertTriangle } from "lucide-react";
import { formatCycle } from "@/lib/time";

/** Says which model run and valid time the numbers on screen came from, or why there are none. */
export function DataStamp({
  model,
  initTime,
  validTime,
  error,
  className = "",
}: {
  model: string;
  initTime?: string | null | undefined;
  validTime?: string | null | undefined;
  error?: Error | null | undefined;
  className?: string;
}) {
  if (error) {
    return (
      <span className={`flex items-center gap-1 font-mono text-[10px] text-red-300 ${className}`}>
        <AlertTriangle className="h-3 w-3 shrink-0" /> {error.message}
      </span>
    );
  }
  if (!initTime && !validTime) return null;
  return (
    <span className={`font-mono text-[10px] text-muted-foreground ${className}`}>
      {model.toUpperCase()}
      {initTime ? ` run ${formatCycle(initTime)}` : ""}
      {validTime ? ` · valid ${formatCycle(validTime)}` : ""}
    </span>
  );
}
