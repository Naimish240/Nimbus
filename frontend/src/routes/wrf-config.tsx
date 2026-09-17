import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronLeft, Lock, Send, Settings, CheckCircle2, AlertCircle } from "lucide-react";
import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";

export const Route = createFileRoute("/wrf-config")({
  component: WrfConfigPage,
});

function LocationMarker({ position, setPosition }: { position: { lat: number; lon: number }, setPosition: (p: { lat: number; lon: number }) => void }) {
  const map = useMapEvents({
    click(e) {
      setPosition({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
  });

  return position === null ? null : (
    <Marker position={[position.lat, position.lon]} />
  );
}

function WrfConfigPage() {
  const [center, setCenter] = useState({ lat: 40.7128, lon: -74.0060 });
  const [seedModel, setSeedModel] = useState("gfs");
  const [physicsSuite, setPhysicsSuite] = useState("CONUS");
  const [gridDx, setGridDx] = useState(9000);
  const [gridSize, setGridSize] = useState(100);
  
  // Default start to next hour, end to +24 hours
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const nextHour = new Date(now.getTime() + 60 * 60 * 1000);
  const tomorrow = new Date(nextHour.getTime() + 24 * 60 * 60 * 1000);
  
  const toDatetimeLocal = (d: Date) => {
    const tzOffset = (new Date()).getTimezoneOffset() * 60000; 
    return (new Date(d.getTime() - tzOffset)).toISOString().slice(0, 16);
  };

  const [startTime, setStartTime] = useState(toDatetimeLocal(nextHour));
  const [endTime, setEndTime] = useState(toDatetimeLocal(tomorrow));

  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [message, setMessage] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("loading");
    setMessage("");

    try {
      const API_BASE_URL = import.meta.env.VITE_API_URL || "http://192.168.1.4:8000";
      const res = await fetch(`${API_BASE_URL}/wrf/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain_id: `dom_${Date.now()}`,
          center_lat: center.lat,
          center_lon: center.lon,
          seed_model: seedModel,
          physics_suite: physicsSuite,
          grid_dx_m: gridDx,
          e_we: gridSize,
          e_sn: gridSize,
          start_time: new Date(startTime).toISOString(),
          end_time: new Date(endTime).toISOString(),
          password,
        }),
      });

      if (!res.ok) {
        if (res.status === 401) throw new Error("Unauthorized: Invalid password");
        if (res.status === 422) {
           const errData = await res.json();
           throw new Error(`Validation Error: ${JSON.stringify(errData.detail)}`);
        }
        throw new Error("Failed to submit WRF run");
      }

      const data = await res.json();
      setStatus("success");
      setMessage(`WRF run successfully submitted. Job ID: ${data.job_id}`);
    } catch (err: any) {
      setStatus("error");
      setMessage(err.message);
    }
  };

  return (
    <main className="min-h-screen bg-background relative overflow-hidden flex flex-col items-center pt-24 px-4 pb-12">
      <div className="atmosphere-vignette pointer-events-none absolute inset-0 z-0" />
      
      <header className="absolute inset-x-0 top-0 z-20 flex items-start justify-between p-4 pt-[max(1rem,env(safe-area-inset-top))] sm:p-6">
        <Link to="/" className="glass-pill flex items-center gap-2 px-4 py-2 text-sm font-medium text-foreground hover:text-primary transition-colors">
          <ChevronLeft className="h-4 w-4" /> Back to Map
        </Link>
      </header>

      <div className="glass-sheet relative z-10 w-full max-w-4xl rounded-3xl border border-border/60 p-6 sm:p-10 shadow-2xl">
        <div className="flex items-center gap-3 mb-8">
          <Settings className="h-6 w-6 text-foreground/80" />
          <h1 className="text-2xl font-bold tracking-tight text-foreground uppercase tracking-widest font-mono">
            WRF Configuration
          </h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-8">
          
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Domain Selection */}
            <section className="space-y-4 flex flex-col">
              <h2 className="text-sm font-mono uppercase tracking-widest text-muted-foreground border-b border-border/50 pb-2">
                Point of Interest (Map)
              </h2>
              <p className="text-xs text-muted-foreground font-mono">Click the map to select the center of your domain.</p>
              
              <div className="relative flex-grow min-h-[300px] rounded-xl overflow-hidden border border-border/60 shadow-inner">
                <MapContainer center={[center.lat, center.lon]} zoom={4} className="h-full w-full absolute inset-0">
                  <TileLayer
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  />
                  <LocationMarker position={center} setPosition={setCenter} />
                </MapContainer>
              </div>

              <div className="flex justify-between items-center text-xs font-mono text-foreground bg-black/20 p-3 rounded-xl border border-border/50 mt-2 backdrop-blur-sm">
                <span>Lat: {center.lat.toFixed(4)}</span>
                <span>Lon: {center.lon.toFixed(4)}</span>
              </div>
            </section>

            <div className="space-y-6 flex flex-col justify-start">
              {/* Timing */}
              <section className="space-y-4">
                <h2 className="text-sm font-mono uppercase tracking-widest text-muted-foreground border-b border-border/50 pb-2">
                  Simulation Time
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">Start Time</label>
                    <input type="datetime-local" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner" />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">End Time</label>
                    <input type="datetime-local" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner" />
                  </div>
                </div>
              </section>

              {/* Grid Options */}
              <section className="space-y-4">
                <h2 className="text-sm font-mono uppercase tracking-widest text-muted-foreground border-b border-border/50 pb-2">
                  Grid Options
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">Grid Spacing (dx/dy)</label>
                    <select value={gridDx} onChange={(e) => setGridDx(parseInt(e.target.value))} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner">
                      <option value={27000}>27 km</option>
                      <option value={9000}>9 km</option>
                      <option value={3000}>3 km</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">Grid Size (Points)</label>
                    <select value={gridSize} onChange={(e) => setGridSize(parseInt(e.target.value))} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner">
                      <option value={50}>50 x 50</option>
                      <option value={100}>100 x 100</option>
                      <option value={200}>200 x 200</option>
                    </select>
                  </div>
                </div>
              </section>

              {/* Model & Physics */}
              <section className="space-y-4">
                <h2 className="text-sm font-mono uppercase tracking-widest text-muted-foreground border-b border-border/50 pb-2">
                  Model Physics
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">Seed Model</label>
                    <select value={seedModel} onChange={(e) => setSeedModel(e.target.value)} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner">
                      <option value="gfs">GFS - 0.25°</option>
                      <option value="ifs">IFS - 0.4°</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-foreground/70 mb-1.5 block uppercase tracking-wider font-mono">Physics Suite</label>
                    <select value={physicsSuite} onChange={(e) => setPhysicsSuite(e.target.value)} className="w-full bg-black/20 backdrop-blur-md border border-border/60 rounded-xl px-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner">
                      <option value="CONUS">CONUS</option>
                      <option value="tropical">Tropical</option>
                    </select>
                  </div>
                </div>
              </section>
            </div>
          </div>

          {/* Authentication & Submit */}
          <section className="pt-6 border-t border-border/50 flex flex-col sm:flex-row items-center gap-4 justify-between">
            <div className="w-full sm:w-auto relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input 
                type="password" 
                placeholder="Execution Password" 
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full sm:w-64 bg-black/20 backdrop-blur-md border border-border/60 rounded-xl pl-10 pr-4 py-2.5 text-sm text-foreground focus:ring-1 focus:ring-primary focus:outline-none transition-all shadow-inner" 
                required 
              />
            </div>
            <button type="submit" disabled={status === "loading"} className="glass-fab w-full sm:w-auto px-8 py-3 text-xs font-semibold tracking-widest uppercase text-foreground hover:text-primary transition-colors flex justify-center items-center gap-2">
              <Send className="h-4 w-4" /> 
              {status === "loading" ? "Submitting..." : "Initialize WRF"}
            </button>
          </section>
        </form>

        {/* Status Messages */}
        {message && (
          <div className={`mt-6 p-4 rounded-xl border flex items-start gap-3 backdrop-blur-md ${status === "error" ? "bg-destructive/10 border-destructive/30 text-destructive" : "bg-primary/10 border-primary/30 text-primary"}`}>
            {status === "error" ? <AlertCircle className="h-5 w-5 shrink-0" /> : <CheckCircle2 className="h-5 w-5 shrink-0" />}
            <p className="text-sm font-medium font-mono">{message}</p>
          </div>
        )}
      </div>
    </main>
  );
}

