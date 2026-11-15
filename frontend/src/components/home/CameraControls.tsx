import { sliderToZoom, zoomToSlider } from "@/lib/zoom";
const km = (m: number) =>
  m >= 10_000 ? `${Math.round(m / 1000)} km` : `${(m / 1000).toFixed(1)} km`;

function Row({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
        <span>{label}</span>
        <span className="text-foreground font-bold">{value}</span>
      </div>
      {children}
    </div>
  );
}

const RANGE = "w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10";

export function CameraControls({
  altitude,
  azimuth,
  tilt,
  exaggeration,
  onAltitude,
  onAzimuth,
  onTilt,
  onExaggeration,
}: {
  altitude: number;
  azimuth: number;
  tilt: number;
  exaggeration: number;
  onAltitude: (meters: number) => void;
  onAzimuth: (degrees: number) => void;
  onTilt: (degrees: number) => void;
  onExaggeration: (factor: number) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-3 w-full px-2">
      <Row label="Pan (Azimuth)" value={`${Math.round(azimuth)}°`}>
        <input
          type="range"
          min="0"
          max="360"
          step="1"
          value={Math.round(azimuth)}
          onChange={(e) => onAzimuth(Number(e.target.value))}
          className={RANGE}
        />
      </Row>
      <Row label="Tilt" value={`${Math.round(tilt)}°`}>
        <input
          type="range"
          min="-88"
          max="-5"
          step="1"
          value={Math.round(tilt)}
          onChange={(e) => onTilt(Number(e.target.value))}
          className={RANGE}
        />
      </Row>
      <Row label="Zoom (Distance)" value={km(altitude)}>
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          value={zoomToSlider(altitude)}
          onChange={(e) => onAltitude(sliderToZoom(Number(e.target.value)))}
          className={RANGE}
        />
      </Row>
      <Row label="Vertical exaggeration" value={`×${exaggeration}`}>
        <input
          type="range"
          min="1"
          max="20"
          step="1"
          value={exaggeration}
          onChange={(e) => onExaggeration(Number(e.target.value))}
          className={RANGE}
        />
      </Row>
    </div>
  );
}
