import { Info } from "lucide-react";

/** Tells the user why some 3D layers are missing, instead of silently drawing nothing. */
export function SceneNotice({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-20 z-20 flex justify-center px-4 sm:top-24">
      <div className="glass-pill pointer-events-auto flex max-w-xl items-center gap-2 px-3 py-2 font-mono text-[11px] text-foreground">
        <Info className="h-4 w-4 shrink-0 text-primary" />
        <span>{message}</span>
      </div>
    </div>
  );
}
