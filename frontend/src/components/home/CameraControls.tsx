export function CameraControls({
  altitude,
  azimuth,
  tilt,
  onAltitude,
  onAzimuth,
  onTilt,
}: {
  altitude: number;
  azimuth: number;
  tilt: number;
  onAltitude: (meters: number) => void;
  onAzimuth: (degrees: number) => void;
  onTilt: (degrees: number) => void;
}) {
  return (
    <div className="flex flex-col gap-4 w-full px-2">
      {/* Pan Slider */}
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
          <span>Pan (Azimuth)</span>
          <span className="text-foreground font-bold">{Math.round(azimuth)}°</span>
        </div>
        <input
          type="range"
          min="0"
          max="360"
          step="1"
          value={Math.round(azimuth)}
          onChange={(e) => {
            onAzimuth(Number(e.target.value));
          }}
          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
        />
      </div>

      {/* Tilt Slider */}
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
          <span>Tilt</span>
          <span className="text-foreground font-bold">{Math.round(tilt)}°</span>
        </div>
        <input
          type="range"
          min="-88"
          max="-5"
          step="1"
          value={Math.round(tilt)}
          onChange={(e) => {
            onTilt(Number(e.target.value));
          }}
          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
        />
      </div>

      {/* Zoom Slider */}
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between items-center text-[10px] text-muted-foreground uppercase font-mono tracking-widest">
          <span>Zoom (Altitude)</span>
          <span className="text-foreground font-bold">{Math.round(altitude)}m</span>
        </div>
        <input
          type="range"
          min="300"
          max="10000"
          step="100"
          value={Math.round(altitude)}
          onChange={(e) => {
            onAltitude(Number(e.target.value));
          }}
          className="w-full accent-primary cursor-pointer h-2 rounded-lg bg-foreground/10"
        />
      </div>
    </div>
  );
}
