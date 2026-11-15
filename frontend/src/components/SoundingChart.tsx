import React, { useState } from "react";
import { Wind, Droplets } from "lucide-react";

export interface SoundingPoint {
  alt_km: number;
  alt_mi: number;
  pressure_hpa: number | null;
  temp_c: number;
  rh?: number | null;
  wind_speed_kmh?: number | null;
  wind_dir_deg?: number | null;
  layer: string;
}

export interface PodMetrics {
  lightning?: { pod: number; level: string };
  rainbow?: { pod: number; level: string };
}

interface Props {
  sounding: SoundingPoint[];
  pod?: PodMetrics;
}

export default function SoundingChart({ sounding, pod }: Props) {
  const [activePoint, setActivePoint] = useState<SoundingPoint | null>(null);

  const width = 360;
  const height = 460;
  const margin = { top: 25, right: 46, bottom: 35, left: 42 };

  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  // Temperature X Scale (-100°C to +60°C)
  const minTemp = -100;
  const maxTemp = 60;
  const scaleX = (t: number) => {
    const clamped = Math.max(minTemp, Math.min(maxTemp, t));
    return margin.left + ((clamped - minTemp) / (maxTemp - minTemp)) * innerWidth;
  };

  // Logarithmic altitude scale: Atmosphere (0 to 130 km) + Soil (0 to -2m)
  const scaleY = (alt_km: number) => {
    const groundY = margin.top + innerHeight * 0.82;
    if (alt_km >= 0) {
      const normAtm = Math.log10(alt_km + 0.1) - Math.log10(0.1);
      const maxNormAtm = Math.log10(130 + 0.1) - Math.log10(0.1);
      const ratio = Math.max(0, Math.min(1, normAtm / maxNormAtm));
      return groundY - ratio * (innerHeight * 0.82);
    } else {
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

  // Y-axis ticks for altitude & standard atmospheric pressure levels
  const yTicks = [
    { alt_km: 130, labelLeft: "130km", labelRight: "0.001" },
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

  const handlePointerCoord = (clientX: number, clientY: number, svg: SVGSVGElement) => {
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const svgP = pt.matrixTransform(ctm.inverse());
      const mouseY = svgP.y;
      let closest: SoundingPoint | null = null;
      let minDist = Infinity;
      for (const p of sortedPoints) {
        const py = scaleY(p.alt_km);
        const dist = Math.abs(py - mouseY);
        if (dist < minDist) {
          minDist = dist;
          closest = p;
        }
      }
      if (closest) setActivePoint(closest);
    }
  };

  return (
    <div className="relative w-full h-full flex flex-col rounded-2xl bg-slate-900/40 backdrop-blur-3xl p-3 sm:p-4 border border-white/20 shadow-2xl overflow-hidden font-mono select-none min-h-0 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]">
      {/* PoD Metrics Ribbon inside Sounding Chart */}
      {pod && (pod.lightning || pod.rainbow) && (
        <div className="shrink-0 flex items-center justify-between gap-2 p-2 rounded-xl bg-white/[0.07] border border-white/15 mb-2 font-mono text-[10.5px]">
          {pod.lightning && (
            <div className="flex items-center gap-1.5">
              <span className="text-yellow-400">⚡</span>
              <span className="text-muted-foreground font-semibold hidden sm:inline">
                Lightning PoD:
              </span>
              <span className="text-muted-foreground font-semibold sm:hidden">Ltng:</span>
              <span
                className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold ${
                  pod.lightning.pod >= 50
                    ? "bg-red-500/30 text-red-300 border border-red-500/40"
                    : pod.lightning.pod >= 25
                      ? "bg-yellow-500/30 text-yellow-300 border border-yellow-500/40"
                      : "bg-white/10 text-white/70"
                }`}
              >
                {pod.lightning.pod}% · {pod.lightning.level}
              </span>
            </div>
          )}

          {pod.rainbow && (
            <div className="flex items-center gap-1.5">
              <span className="text-pink-400">🌈</span>
              <span className="text-muted-foreground font-semibold hidden sm:inline">
                Rainbow PoD:
              </span>
              <span className="text-muted-foreground font-semibold sm:hidden">Rainb:</span>
              <span
                className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold ${
                  pod.rainbow.pod >= 50
                    ? "bg-emerald-500/30 text-emerald-300 border border-emerald-500/40"
                    : pod.rainbow.pod >= 25
                      ? "bg-cyan-500/30 text-cyan-300 border border-cyan-500/40"
                      : "bg-white/10 text-white/70"
                }`}
              >
                {pod.rainbow.pod}% · {pod.rainbow.level}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Axis Units Header */}
      <div className="shrink-0 flex items-center justify-between text-[10px] text-muted-foreground font-semibold px-1 mb-1">
        <span>Alt (km)</span>
        <span className="text-muted-foreground tracking-wider uppercase text-[9px]">
          Logarithmic Height vs Temp
        </span>
        <span>Pressure</span>
      </div>

      {/* Main SVG Sounding Graph Container */}
      <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden my-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
          className="w-full h-full max-h-full overflow-visible cursor-crosshair touch-none"
          onMouseMove={(e) => handlePointerCoord(e.clientX, e.clientY, e.currentTarget)}
          onMouseLeave={() => setActivePoint(null)}
          onTouchStart={(e) => {
            const touch = e.touches[0];
            if (touch) handlePointerCoord(touch.clientX, touch.clientY, e.currentTarget);
          }}
          onTouchMove={(e) => {
            const touch = e.touches[0];
            if (touch) handlePointerCoord(touch.clientX, touch.clientY, e.currentTarget);
          }}
        >
          {/* Full transparent touch hitbox to capture pointer events anywhere on canvas */}
          <rect x="0" y="0" width={width} height={height} fill="transparent" />
          <defs>
            <linearGradient id="skyGradient" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0%" stopColor="#1f140a" />
              <stop offset="18%" stopColor="#311e10" />
              <stop offset="20%" stopColor="#0c2d48" opacity="0.9" />
              <stop offset="45%" stopColor="#06192d" />
              <stop offset="70%" stopColor="#020a14" />
              <stop offset="100%" stopColor="#000205" />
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
            rx="8"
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

          {/* 0°C Freezing Isotherm (Vertical Dashed Cyan Line) */}
          <line
            x1={scaleX(0)}
            y1={margin.top}
            x2={scaleX(0)}
            y2={height - margin.bottom}
            stroke="#38bdf8"
            strokeWidth="1.2"
            strokeDasharray="3 3"
            opacity="0.5"
          />
          <text
            x={scaleX(0) + 3}
            y={margin.top + 10}
            fill="#38bdf8"
            fontSize="7.5"
            fontWeight="bold"
          >
            0°C Freezing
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
          <text
            x={margin.left + 8}
            y={scaleY(12.5) + 3}
            fill="#7dd3fc"
            fontSize="9"
            fontWeight="bold"
          >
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
          <text
            x={margin.left + 8}
            y={scaleY(49.5) + 3}
            fill="#e2e8f0"
            fontSize="9"
            fontWeight="bold"
          >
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
          <text
            x={margin.left + 8}
            y={scaleY(85.5) + 3}
            fill="#e2e8f0"
            fontSize="9"
            fontWeight="bold"
          >
            Mesopause
          </text>

          {/* Atmospheric Layer Labels */}
          <text
            x={width / 2 + 10}
            y={scaleY(4)}
            fill="#38bdf8"
            fontSize="10"
            fontWeight="bold"
            textAnchor="middle"
            opacity="0.7"
          >
            Troposphere
          </text>
          <text
            x={width / 2 + 10}
            y={scaleY(28)}
            fill="#38bdf8"
            fontSize="10"
            fontWeight="bold"
            textAnchor="middle"
            opacity="0.7"
          >
            Stratosphere
          </text>
          <text
            x={width / 2 + 10}
            y={scaleY(68)}
            fill="#38bdf8"
            fontSize="10"
            fontWeight="bold"
            textAnchor="middle"
            opacity="0.7"
          >
            Mesosphere
          </text>
          <text
            x={width / 2 + 10}
            y={scaleY(115)}
            fill="#38bdf8"
            fontSize="10"
            fontWeight="bold"
            textAnchor="middle"
            opacity="0.7"
          >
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
              <text
                x={margin.left - 4}
                y={scaleY(tick.alt_km) + 3}
                fill="#94a3b8"
                fontSize="8"
                textAnchor="end"
              >
                {tick.labelLeft}
              </text>
              <text
                x={width - margin.right + 4}
                y={scaleY(tick.alt_km) + 3}
                fill="#94a3b8"
                fontSize="8"
                textAnchor="start"
              >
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
              <text
                x={scaleX(t)}
                y={height - margin.bottom + 14}
                fill="#94a3b8"
                fontSize="8"
                textAnchor="middle"
              >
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
          <text
            x={width / 2}
            y={height - 5}
            fill="#e2e8f0"
            fontSize="9"
            fontWeight="bold"
            textAnchor="middle"
          >
            Temperature °C
          </text>
        </svg>
      </div>

      {/* Detail Card with Multi-Parameter Sounding Metrics */}
      {activePoint ? (
        <div className="shrink-0 mt-2 sm:mt-3 rounded-xl bg-white/[0.08] p-2.5 sm:p-3 backdrop-blur-xl border border-white/20 text-[11px] space-y-2 transition-all animate-in fade-in duration-150 shadow-lg">
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-1.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${activePoint.alt_km < 0 ? "bg-orange-500" : "bg-yellow-400"}`}
              />
              <span className="text-primary font-bold text-xs">{activePoint.layer}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-lg sm:text-xl font-bold font-mono text-foreground">
                {activePoint.temp_c}°C
              </span>
              <button
                type="button"
                onClick={() => setActivePoint(null)}
                className="text-muted-foreground hover:text-foreground text-xs p-1 rounded hover:bg-foreground/10 leading-none"
                title="Dismiss details"
                aria-label="Dismiss details"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[10px] text-muted-foreground pt-1 border-t border-border/40">
            <div>
              <span className="block text-[8.5px] uppercase tracking-wider">Altitude / Depth</span>
              <span className="text-foreground font-semibold">
                {activePoint.alt_km >= 0
                  ? `${activePoint.alt_km} km (${activePoint.alt_mi} mi)`
                  : `Soil ${Math.abs(Math.round(activePoint.alt_km * 1000))} m`}
              </span>
            </div>
            <div>
              <span className="block text-[8.5px] uppercase tracking-wider">
                Atmospheric Pressure
              </span>
              <span className="text-foreground font-semibold">
                {activePoint.pressure_hpa
                  ? `${Math.round(activePoint.pressure_hpa)} hPa`
                  : "Subsurface Ground"}
              </span>
            </div>
            {activePoint.rh !== undefined && activePoint.rh !== null && (
              <div className="flex items-center gap-1">
                <Droplets className="h-3 w-3 text-cyan-400 shrink-0" />
                <span>
                  RH: <strong className="text-foreground">{activePoint.rh}%</strong>
                </span>
              </div>
            )}
            {activePoint.wind_speed_kmh !== undefined && activePoint.wind_speed_kmh !== null && (
              <div className="flex items-center gap-1">
                <Wind className="h-3 w-3 text-emerald-400 shrink-0" />
                <span>
                  Wind:{" "}
                  <strong className="text-foreground">
                    {activePoint.wind_speed_kmh} km/h {activePoint.wind_dir_deg}°
                  </strong>
                </span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="shrink-0 mt-2 sm:mt-3 text-center text-[10px] text-muted-foreground py-1">
          <span className="hidden sm:inline">Hover along</span>
          <span className="sm:hidden">Tap or drag across</span> graph points to inspect temperature,
          pressure, humidity & wind
        </div>
      )}
    </div>
  );
}
