import React, { useState } from "react";

export interface SoundingPoint {
  alt_km: number;
  alt_mi: number;
  pressure_hpa: number | null;
  temp_c: number;
  layer: string;
}

interface Props {
  sounding: SoundingPoint[];
}

export default function SoundingChart({ sounding }: Props) {
  const [activePoint, setActivePoint] = useState<SoundingPoint | null>(null);

  const width = 340;
  const height = 480;
  const margin = { top: 25, right: 42, bottom: 35, left: 38 };

  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  // Temperature X Scale (-100°C to +60°C)
  const minTemp = -100;
  const maxTemp = 60;
  const scaleX = (t: number) => {
    const clamped = Math.max(minTemp, Math.min(maxTemp, t));
    return margin.left + ((clamped - minTemp) / (maxTemp - minTemp)) * innerWidth;
  };

  // LOGARITHMIC Y SCALE:
  // Split into Atmosphere (upper 82% of chart) and Soil (lower 18% of chart)
  const scaleY = (alt_km: number) => {
    const groundY = margin.top + innerHeight * 0.82;
    if (alt_km >= 0) {
      // Logarithmic scaling for atmosphere 0 to 130 km
      const normAtm = Math.log10(alt_km + 0.1) - Math.log10(0.1);
      const maxNormAtm = Math.log10(130 + 0.1) - Math.log10(0.1);
      const ratio = Math.max(0, Math.min(1, normAtm / maxNormAtm));
      return groundY - ratio * (innerHeight * 0.82);
    } else {
      // Logarithmic scaling for soil depths 0 to -0.002 km (-2m)
      const depthM = Math.abs(alt_km) * 1000.0;
      const normSoil = Math.log10(depthM + 0.01) - Math.log10(0.01);
      const maxNormSoil = Math.log10(2.0 + 0.01) - Math.log10(0.01);
      const ratio = Math.max(0, Math.min(1, normSoil / maxNormSoil));
      return groundY + ratio * (innerHeight * 0.18);
    }
  };

  const sortedPoints = [...sounding].sort((a, b) => a.alt_km - b.alt_km);

  const pathD = sortedPoints.reduce((acc, pt, index) => {
    const x = scaleX(pt.temp_c);
    const y = scaleY(pt.alt_km);
    return index === 0 ? `M ${x} ${y}` : `${acc} L ${x} ${y}`;
  }, "");

  // Y-axis ticks for logarithmic altitude & pressure levels
  const yTicks = [
    { alt_km: 130, labelLeft: "130km", labelRight: "1 hPa" },
    { alt_km: 90, labelLeft: "90km", labelRight: "0.01" },
    { alt_km: 50, labelLeft: "50km", labelRight: "1 hPa" },
    { alt_km: 30, labelLeft: "30km", labelRight: "10 hPa" },
    { alt_km: 16, labelLeft: "16km", labelRight: "100 hPa" },
    { alt_km: 12, labelLeft: "12km", labelRight: "200 hPa" },
    { alt_km: 5.5, labelLeft: "5.5k", labelRight: "500 hPa" },
    { alt_km: 1.5, labelLeft: "1.5k", labelRight: "850 hPa" },
    { alt_km: 0.75, labelLeft: "750m", labelRight: "925 hPa" },
    { alt_km: 0, labelLeft: "0m", labelRight: "1013" },
    { alt_km: -0.00025, labelLeft: "-0.25m", labelRight: "Soil" },
    { alt_km: -0.0015, labelLeft: "-1.5m", labelRight: "Soil" },
  ];

  const xTicks = [-100, -80, -60, -40, -20, 0, 20, 40, 60];

  return (
    <div className="relative w-full h-full flex flex-col flex-1 rounded-2xl bg-black/95 p-3 border border-border/60 shadow-2xl overflow-hidden font-mono select-none">
      <div className="flex items-center justify-between text-[10px] text-muted-foreground font-semibold px-1 mb-1">
        <span>Alt (km)</span>
        <span className="text-primary tracking-widest uppercase font-bold">Log Sounding Profile</span>
        <span>P (hPa)</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible cursor-crosshair"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const mouseY = (e.clientY - rect.top) * (height / rect.height);
          let closest: SoundingPoint | null = null;
          let minDist = Infinity;
          for (const pt of sortedPoints) {
            const py = scaleY(pt.alt_km);
            const dist = Math.abs(py - mouseY);
            if (dist < minDist) {
              minDist = dist;
              closest = pt;
            }
          }
          if (closest) setActivePoint(closest);
        }}
        onMouseLeave={() => setActivePoint(null)}
      >
        <defs>
          <linearGradient id="skyGradient" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#1f140a" /> {/* Deep Soil */}
            <stop offset="18%" stopColor="#311e10" /> {/* Topsoil */}
            <stop offset="20%" stopColor="#0c2d48" opacity="0.9" /> {/* Troposphere */}
            <stop offset="45%" stopColor="#06192d" /> {/* Tropopause */}
            <stop offset="70%" stopColor="#020a14" /> {/* Stratosphere */}
            <stop offset="100%" stopColor="#000205" /> {/* Mesosphere / Space */}
          </linearGradient>

          <filter id="yellowGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Background Rect */}
        <rect
          x={margin.left}
          y={margin.top}
          width={innerWidth}
          height={innerHeight}
          fill="url(#skyGradient)"
          rx="6"
        />

        {/* Surface Ground Baseline */}
        <line
          x1={margin.left}
          y1={scaleY(0)}
          x2={width - margin.right}
          y2={scaleY(0)}
          stroke="#e2e8f0"
          strokeWidth="1.5"
          opacity="0.8"
        />
        <text x={margin.left + 6} y={scaleY(0) - 4} fill="#e2e8f0" fontSize="8" fontWeight="bold">
          Ground Level (0m)
        </text>

        {/* Atmospheric Layer Band Labels */}
        {/* Tropopause ~11-14km */}
        <rect
          x={margin.left}
          y={scaleY(14)}
          width={innerWidth}
          height={Math.max(2, scaleY(11) - scaleY(14))}
          fill="#38bdf8"
          opacity="0.16"
        />
        <text x={margin.left + 8} y={scaleY(12.5) + 3} fill="#7dd3fc" fontSize="9" fontWeight="bold">
          Tropopause
        </text>

        {/* Stratopause ~47-52km */}
        <rect
          x={margin.left}
          y={scaleY(52)}
          width={innerWidth}
          height={Math.max(2, scaleY(47) - scaleY(52))}
          fill="#cbd5e1"
          opacity="0.14"
        />
        <text x={margin.left + 8} y={scaleY(49.5) + 3} fill="#e2e8f0" fontSize="9" fontWeight="bold">
          Stratopause
        </text>

        {/* Mesopause ~83-88km */}
        <rect
          x={margin.left}
          y={scaleY(88)}
          width={innerWidth}
          height={Math.max(2, scaleY(83) - scaleY(88))}
          fill="#cbd5e1"
          opacity="0.14"
        />
        <text x={margin.left + 8} y={scaleY(85.5) + 3} fill="#e2e8f0" fontSize="9" fontWeight="bold">
          Mesopause
        </text>

        {/* Atmospheric Layer Labels */}
        <text x={width / 2 + 10} y={scaleY(4)} fill="#38bdf8" fontSize="10" fontWeight="bold" textAnchor="middle" opacity="0.7">
          Troposphere
        </text>
        <text x={width / 2 + 10} y={scaleY(28)} fill="#38bdf8" fontSize="10" fontWeight="bold" textAnchor="middle" opacity="0.7">
          Stratosphere
        </text>
        <text x={width / 2 + 10} y={scaleY(68)} fill="#38bdf8" fontSize="10" fontWeight="bold" textAnchor="middle" opacity="0.7">
          Mesosphere
        </text>
        <text x={width / 2 + 10} y={scaleY(115)} fill="#38bdf8" fontSize="10" fontWeight="bold" textAnchor="middle" opacity="0.7">
          Thermosphere
        </text>

        {/* Y Gridlines & Labels */}
        {yTicks.map((tick, idx) => (
          <g key={`y-${idx}`}>
            <line
              x1={margin.left}
              y1={scaleY(tick.alt_km)}
              x2={width - margin.right}
              y2={scaleY(tick.alt_km)}
              stroke="#334155"
              strokeWidth="0.8"
              strokeDasharray={tick.alt_km === 0 ? "none" : "2 3"}
              opacity={tick.alt_km === 0 ? "0.8" : "0.35"}
            />
            {/* Left label: alt */}
            <text x={margin.left - 4} y={scaleY(tick.alt_km) + 3} fill="#94a3b8" fontSize="8" textAnchor="end">
              {tick.labelLeft}
            </text>
            {/* Right label: hPa / Soil */}
            <text x={width - margin.right + 4} y={scaleY(tick.alt_km) + 3} fill="#94a3b8" fontSize="8" textAnchor="start">
              {tick.labelRight}
            </text>
          </g>
        ))}

        {/* X Gridlines */}
        {xTicks.map((t) => (
          <g key={`x-${t}`}>
            <line
              x1={scaleX(t)}
              y1={margin.top}
              x2={scaleX(t)}
              y2={height - margin.bottom}
              stroke="#334155"
              strokeWidth="0.8"
              strokeDasharray="2 3"
              opacity="0.3"
            />
            <text x={scaleX(t)} y={height - margin.bottom + 14} fill="#94a3b8" fontSize="8" textAnchor="middle">
              {t}
            </text>
          </g>
        ))}

        {/* Sounding Curve Line */}
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke="#facc15"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#yellowGlow)"
          />
        )}

        {/* Sounding Data Point Markers */}
        {sortedPoints.map((pt, idx) => {
          const cx = scaleX(pt.temp_c);
          const cy = scaleY(pt.alt_km);
          const isSelected = activePoint === pt;
          return (
            <g key={idx}>
              <circle
                cx={cx}
                cy={cy}
                r={isSelected ? 6 : 3.5}
                fill={pt.alt_km < 0 ? "#f97316" : "#facc15"}
                stroke="#000"
                strokeWidth={isSelected ? 2 : 1.5}
                className="transition-all"
              />
              <circle cx={cx} cy={cy} r="14" fill="transparent" />
            </g>
          );
        })}

        {/* Crosshair Overlay on Hover */}
        {activePoint && (
          <g>
            <line
              x1={margin.left}
              y1={scaleY(activePoint.alt_km)}
              x2={width - margin.right}
              y2={scaleY(activePoint.alt_km)}
              stroke="#facc15"
              strokeWidth="1.0"
              strokeDasharray="3 3"
            />
            <line
              x1={scaleX(activePoint.temp_c)}
              y1={margin.top}
              x2={scaleX(activePoint.temp_c)}
              y2={height - margin.bottom}
              stroke="#facc15"
              strokeWidth="1.0"
              strokeDasharray="3 3"
            />
          </g>
        )}

        {/* X-axis title */}
        <text x={width / 2} y={height - 5} fill="#e2e8f0" fontSize="9" fontWeight="bold" textAnchor="middle">
          Temperature °C
        </text>
      </svg>

      {/* Hover Detail Card */}
      {activePoint ? (
        <div className="mt-2 rounded-xl bg-foreground/10 p-2.5 backdrop-blur-md border border-primary/50 text-[11px] flex justify-between items-center transition-all animate-in fade-in duration-150">
          <div>
            <div className="flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${activePoint.alt_km < 0 ? "bg-orange-500" : "bg-yellow-400"}`} />
              <span className="text-primary font-bold">{activePoint.layer}</span>
            </div>
            <div className="text-muted-foreground text-[9.5px] mt-0.5">
              {activePoint.alt_km >= 0
                ? `${activePoint.alt_km} km (${activePoint.alt_mi} mi)`
                : `Soil Depth ${Math.abs(Math.round(activePoint.alt_km * 1000))} m`}
              {activePoint.pressure_hpa && ` · ${Math.round(activePoint.pressure_hpa)} hPa`}
            </div>
          </div>
          <div className="text-right">
            <span className="text-xl font-bold font-mono text-foreground">{activePoint.temp_c}°C</span>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-center text-[10px] text-muted-foreground py-1">
          Hover along graph points to inspect soil & atmospheric levels
        </div>
      )}
    </div>
  );
}
