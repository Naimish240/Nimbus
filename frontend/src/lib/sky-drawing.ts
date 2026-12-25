// Draws the sky's markers over the 3D view: the sun, the moon with its phase, and the star chart.

import { angles, project, type Look, type Vec3 } from "@/lib/look";
import type { NightSky } from "@/lib/night-sky";

/** Directions, evenly spaced clockwise from north, for which the height of the hills is kept. */
export const HORIZON_STEPS = 120;

export interface SkyDisc {
  dir: Vec3;
  /** How plainly it can be seen through cloud and fog, 0-1. */
  clear: number;
}

const MOON_R = 15;
const SUN_R = 13;

/** Is a direction above the hills (heights in degrees)? */
export function aboveHills(dir: Vec3, horizon: Float32Array): boolean {
  const a = angles(dir);
  const x = (a.azimuth / 360) * horizon.length;
  const i = Math.floor(x) % horizon.length;
  const j = (i + 1) % horizon.length;
  return a.elevation > horizon[i]! + (horizon[j]! - horizon[i]!) * (x - Math.floor(x));
}

/** The moon's face with its lit side to the right (turn the canvas to face the sun). */
function drawMoon(g: CanvasRenderingContext2D, r: number, lit: number) {
  g.fillStyle = "#273246";
  g.beginPath();
  g.arc(0, 0, r, 0, 2 * Math.PI);
  g.fill();
  g.fillStyle = "#fdf6df";
  g.beginPath();
  g.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  // The edge of the shadow: it bends towards the sun in a crescent, away from it past half.
  g.ellipse(0, 0, r * Math.abs(1 - 2 * lit), r, 0, Math.PI / 2, -Math.PI / 2, lit < 0.5);
  g.fill();
  g.fillStyle = "rgba(120, 110, 90, 0.22)"; // a few seas
  for (const [x, y, s] of [
    [-0.3, -0.35, 0.24],
    [0.25, -0.3, 0.17],
    [0.38, 0.12, 0.2],
    [-0.12, 0.42, 0.14],
  ] as const) {
    g.beginPath();
    g.arc(x * r, y * r, s * r, 0, 2 * Math.PI);
    g.fill();
  }
  g.strokeStyle = "rgba(253, 246, 223, 0.55)";
  g.lineWidth = 1;
  g.beginPath();
  g.arc(0, 0, r, 0, 2 * Math.PI);
  g.stroke();
}

function drawSun(g: CanvasRenderingContext2D, r: number) {
  g.strokeStyle = "#ffd35c";
  g.fillStyle = "rgba(255, 211, 92, 0.35)";
  g.lineWidth = 2;
  g.lineCap = "round";
  g.beginPath();
  g.arc(0, 0, r, 0, 2 * Math.PI);
  g.fill();
  g.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    g.beginPath();
    g.moveTo(Math.cos(a) * (r + 4), Math.sin(a) * (r + 4));
    g.lineTo(Math.cos(a) * (r + 9), Math.sin(a) * (r + 9));
    g.stroke();
  }
}

export function drawSky(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  look: Look,
  fov: number,
  sky: {
    chart: NightSky | null;
    sun: SkyDisc;
    moon: SkyDisc & { lit: number };
    horizon: Float32Array;
  },
) {
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const [cw, ch] = [Math.round(w * scale), Math.round(h * scale)];
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, w, h);
  const put = (v: Vec3) => project(v, look, fov, w, h);
  const ahead = (v: Vec3) =>
    v[0] * look.dir[0] + v[1] * look.dir[1] + v[2] * look.dir[2] > 0.15 &&
    aboveHills(v, sky.horizon);

  if (sky.chart) {
    g.lineWidth = 1;
    g.strokeStyle = "#a9c4ff";
    for (const l of sky.chart.lines) {
      if (!ahead(l.from) || !ahead(l.to)) continue;
      const [a, b] = [put(l.from), put(l.to)];
      if (!a.visible && !b.visible) continue;
      g.globalAlpha = 0.45 * l.alpha;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.textAlign = "center";
    g.shadowColor = "rgba(2, 6, 23, 0.9)";
    for (const s of sky.chart.stars) {
      if (!ahead(s.dir)) continue;
      const p = put(s.dir);
      if (!p.visible) continue;
      g.globalAlpha = s.alpha;
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.arc(p.x, p.y, Math.max(0.9, 3 - 0.55 * s.mag), 0, 2 * Math.PI);
      g.fill();
      if (s.name) {
        g.globalAlpha = 0.8 * s.alpha;
        g.font = "500 10px system-ui, sans-serif";
        g.shadowBlur = 3;
        g.fillText(s.name, p.x, p.y + 15);
        g.shadowBlur = 0;
      }
    }
    g.fillStyle = "#c7d8ff";
    g.font = "600 12px system-ui, sans-serif";
    g.shadowBlur = 4;
    for (const n of sky.chart.names) {
      if (!ahead(n.dir)) continue;
      const p = put(n.dir);
      if (!p.visible) continue;
      // Clear of a star's own name (in a figure of two stars they would land on each other).
      const close = sky.chart.stars.some((t) => {
        const q = t.name && ahead(t.dir) ? put(t.dir) : null;
        return q && Math.abs(q.x - p.x) < 70 && p.y - q.y > -8 && p.y - q.y < 28;
      });
      if (close) p.y -= 32;
      const m = put(sky.moon.dir); // the moon and its label have their own words there
      if (m.visible && Math.abs(p.x - m.x) < 100 && p.y > m.y - 25 && p.y < m.y + 60)
        p.y = m.y - 28;
      g.globalAlpha = 0.85 * n.alpha;
      g.fillText(n.name.toUpperCase(), p.x, p.y);
    }
    g.shadowBlur = 0;
  }

  // Behind cloud the sun and moon stay as faint marks: they show where to look.
  const { sun, moon } = sky;
  if (ahead(sun.dir) && put(sun.dir).visible) {
    const p = put(sun.dir);
    g.save();
    g.globalAlpha = 0.35 + 0.65 * sun.clear;
    g.translate(p.x, p.y);
    drawSun(g, SUN_R);
    g.restore();
  }
  if (ahead(moon.dir) && put(moon.dir).visible) {
    const p = put(moon.dir);
    // The lit side faces the sun along the great circle between them.
    const k = moon.dir[0] * sun.dir[0] + moon.dir[1] * sun.dir[1] + moon.dir[2] * sun.dir[2];
    const near = moon.dir.map((m, i) => m + 0.02 * (sun.dir[i]! - k * m)) as Vec3;
    const q = put(near);
    g.save();
    g.globalAlpha = 0.35 + 0.65 * moon.clear;
    g.translate(p.x, p.y);
    g.rotate(Math.atan2(q.y - p.y, q.x - p.x));
    drawMoon(g, MOON_R, moon.lit);
    g.restore();
  }
  g.globalAlpha = 1;
}
