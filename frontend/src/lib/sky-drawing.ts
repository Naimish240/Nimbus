// Draws the sky's markers over the 3D view: the sun, the moon with its phase, and the star chart.

import { isLite, isPhone } from "@/lib/device-tier";
import { angles, projector, type Look, type Spot, type Vec3 } from "@/lib/look";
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

/** Shades of faintness: stars and lines of one shade are drawn together. */
const SHADES = 40;
const shade = (alpha: number) => Math.max(1, Math.round(alpha * SHADES)) / SHADES;
const byAlpha = (a: { alpha: number }, b: { alpha: number }) => a.alpha - b.alpha;

interface Standing {
  horizon: Float32Array;
  hills: number;
  lines: NightSky["lines"];
  stars: NightSky["stars"];
  names: { dir: Vec3; label: string; alpha: number }[];
}
const standing = new WeakMap<NightSky, Standing>();

/**
 * What of a chart stands above the hills. It does not depend on where one looks, so it is worked out
 * once per chart and shape of the hills (`hills` counts the changes to `horizon`).
 */
export function aboveTheHills(chart: NightSky, horizon: Float32Array, hills: number): Standing {
  const had = standing.get(chart);
  if (had && had.horizon === horizon && had.hills === hills) return had;
  const up = (v: Vec3) => aboveHills(v, horizon);
  const now: Standing = {
    horizon,
    hills,
    lines: chart.lines.filter((l) => up(l.from) && up(l.to)).sort(byAlpha),
    stars: chart.stars.filter((s) => up(s.dir)).sort(byAlpha),
    names: chart.names
      .filter((n) => up(n.dir))
      .map((n) => ({ dir: n.dir, label: n.name.toUpperCase(), alpha: n.alpha })),
  };
  standing.set(chart, now);
  return now;
}

interface Label {
  image: HTMLCanvasElement;
  /** From the image's top left to the point the text is centred on, on its baseline. */
  x: number;
  y: number;
  w: number;
  h: number;
}
interface LabelStyle {
  size: number;
  weight: number;
  color: string;
  blur: number;
}
const STAR_LABEL: LabelStyle = { size: 10, weight: 500, color: "#ffffff", blur: 3 };
const NAME_LABEL: LabelStyle = { size: 12, weight: 600, color: "#c7d8ff", blur: 4 };

// A blurred shadow is very slow in Android's WebView: each label is drawn with it once and kept.
const labels = new Map<string, Label | null>();

/** Forget the drawn labels, after the browser has thrown canvases away. */
export const forgetLabels = () => labels.clear();

function label(text: string, style: LabelStyle, scale: number): Label | null {
  const key = `${scale} ${style.size} ${text}`;
  let made = labels.get(key);
  if (made !== undefined) return made;
  const image = document.createElement("canvas");
  const g = image.getContext("2d");
  made = null;
  if (g) {
    const font = `${style.weight} ${style.size}px system-ui, sans-serif`;
    g.font = font;
    const pad = style.blur + 2;
    const pw = Math.ceil((g.measureText(text).width + 2 * pad) * scale);
    const ph = Math.ceil((style.size * 1.5 + 2 * pad) * scale);
    image.width = pw; // this also resets the context
    image.height = ph;
    const x = pw / 2 / scale;
    const y = pad + style.size;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.font = font;
    g.textAlign = "center";
    g.fillStyle = style.color;
    g.shadowColor = "rgba(2, 6, 23, 0.9)";
    g.shadowBlur = style.blur;
    g.fillText(text, x, y);
    made = { image, x, y, w: pw / scale, h: ph / scale };
  }
  labels.set(key, made);
  return made;
}

/** Device pixels per CSS pixel to draw with: fewer on phones, which have them to spare. */
export const pixelRatio = () =>
  Math.min(window.devicePixelRatio || 1, isLite() ? 1.25 : isPhone() ? 1.5 : 2);

// Used again every frame, so that drawing makes no garbage.
const one: Spot = { x: 0, y: 0, visible: false, side: "right" };
const two: Spot = { x: 0, y: 0, visible: false, side: "right" };
const named: number[] = []; // x, y of the named stars of this frame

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
    /** Counts the changes to `horizon`. */
    hills: number;
  },
) {
  const scale = pixelRatio();
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale);
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, w, h);
  const put = projector(look, fov, w, h);
  const [dx, dy, dz] = look.dir;
  const depth = (v: Vec3) => v[0] * dx + v[1] * dy + v[2] * dz;
  // Nothing further from the middle than this can touch the screen. The margin keeps the stars just
  // off it, whose names a constellation's name still makes way for.
  const f = Math.max(w, h) / 2 / Math.tan((fov * Math.PI) / 360);
  const least = Math.max(0.15, f / Math.hypot(f, w / 2 + 70, h / 2 + 40));
  const ahead = (v: Vec3) => depth(v) > 0.15 && aboveHills(v, sky.horizon);
  // On whole device pixels, or the text comes out soft.
  const stamp = (l: Label, x: number, y: number) =>
    g.drawImage(
      l.image,
      Math.round((x - l.x) * scale) / scale,
      Math.round((y - l.y) * scale) / scale,
      l.w,
      l.h,
    );

  if (sky.chart) {
    const up = aboveTheHills(sky.chart, sky.horizon, sky.hills);
    g.lineWidth = 1;
    g.strokeStyle = "#a9c4ff";
    let path = 0; // the shade of the path being gathered, 0 for none
    for (const l of up.lines) {
      const da = depth(l.from);
      const db = depth(l.to);
      if (da <= 0.15 || db <= 0.15 || (da < least && db < least)) continue;
      const a = put(l.from, one);
      const b = put(l.to, two);
      if (!a.visible && !b.visible) continue;
      const s = shade(l.alpha);
      if (s !== path) {
        if (path) g.stroke();
        path = s;
        g.globalAlpha = 0.45 * s;
        g.beginPath();
      }
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
    }
    if (path) g.stroke();

    g.fillStyle = "#ffffff";
    path = 0;
    named.length = 0;
    for (const star of up.stars) {
      if (depth(star.dir) < least) continue;
      const p = put(star.dir, one);
      if (star.name) named.push(p.x, p.y);
      if (!p.visible) continue;
      const s = shade(star.alpha);
      if (s !== path) {
        if (path) g.fill();
        path = s;
        g.globalAlpha = s;
        g.beginPath();
      }
      const r = Math.max(0.9, 3 - 0.55 * star.mag);
      g.moveTo(p.x + r, p.y); // or the circles are joined up
      g.arc(p.x, p.y, r, 0, 2 * Math.PI);
    }
    if (path) g.fill();
    for (const star of up.stars) {
      if (!star.name || depth(star.dir) < least) continue;
      const p = put(star.dir, one);
      const text = p.visible ? label(star.name, STAR_LABEL, scale) : null;
      if (!text) continue;
      g.globalAlpha = 0.8 * star.alpha;
      stamp(text, p.x, p.y + 15);
    }

    const m = put(sky.moon.dir, two); // the moon and its label have their own words there
    for (const n of up.names) {
      if (depth(n.dir) < least) continue;
      const p = put(n.dir, one);
      if (!p.visible) continue;
      // Clear of a star's own name (in a figure of two stars they would land on each other).
      let close = false;
      for (let i = 0; i < named.length && !close; i += 2) {
        const below = p.y - named[i + 1]!;
        close = Math.abs(named[i]! - p.x) < 70 && below > -8 && below < 28;
      }
      let y = close ? p.y - 32 : p.y;
      if (m.visible && Math.abs(p.x - m.x) < 100 && y > m.y - 25 && y < m.y + 60) y = m.y - 28;
      const text = label(n.label, NAME_LABEL, scale);
      if (!text) continue;
      g.globalAlpha = 0.85 * n.alpha;
      stamp(text, p.x, y);
    }
  }

  // Behind cloud the sun and moon stay as faint marks: they show where to look.
  const { sun, moon } = sky;
  const atSun = ahead(sun.dir) ? put(sun.dir, one) : null;
  if (atSun?.visible) {
    const p = atSun;
    g.save();
    g.globalAlpha = 0.35 + 0.65 * sun.clear;
    g.translate(p.x, p.y);
    drawSun(g, SUN_R);
    g.restore();
  }
  const atMoon = ahead(moon.dir) ? put(moon.dir, one) : null;
  if (atMoon?.visible) {
    const p = atMoon;
    // The lit side faces the sun along the great circle between them.
    const k = moon.dir[0] * sun.dir[0] + moon.dir[1] * sun.dir[1] + moon.dir[2] * sun.dir[2];
    const near = moon.dir.map((m, i) => m + 0.02 * (sun.dir[i]! - k * m)) as Vec3;
    const q = put(near, two);
    g.save();
    g.globalAlpha = 0.35 + 0.65 * moon.clear;
    g.translate(p.x, p.y);
    g.rotate(Math.atan2(q.y - p.y, q.x - p.x));
    drawMoon(g, MOON_R, moon.lit);
    g.restore();
  }
  g.globalAlpha = 1;
}

/** Where the hills are felt for: along each direction of the horizon, out to where they sink below
 *  it. Near ones are asked for in finer terrain. */
export const HILL_REACH: readonly number[] = Array.from({ length: 11 }, (_, i) => 300 * 1.7 ** i);
export const NEAR_M = 5000;

export interface Point {
  lon: number;
  lat: number;
  near: boolean;
}

export function hillPoints(lat: number, lon: number): Point[] {
  const east = 1 / (111_200 * Math.cos((lat * Math.PI) / 180));
  return Array.from({ length: HORIZON_STEPS }, (_, i) => {
    const az = (i / HORIZON_STEPS) * 2 * Math.PI;
    return HILL_REACH.map((d) => ({
      lon: lon + d * Math.sin(az) * east,
      lat: lat + (d * Math.cos(az)) / 111_200,
      near: d < NEAR_M,
    }));
  }).flat();
}

/** How high the hills stand, degrees, from the heights at `hillPoints`, seen from `eye` metres. */
export function hillHorizon(
  heights: readonly (number | undefined)[],
  eye: number,
  exaggeration: number,
  horizon: Float32Array,
) {
  for (let i = 0; i < horizon.length; i++) {
    let top = 0;
    HILL_REACH.forEach((d, j) => {
      const h = heights[i * HILL_REACH.length + j];
      if (h !== undefined) top = Math.max(top, (h * exaggeration - eye - (d * d) / 14_600_000) / d);
    });
    horizon[i] = (Math.atan(top) * 180) / Math.PI;
  }
}

const RETRY_MS = 5000;

/**
 * How high the hills stand all round, so that stars set behind them. The heights are fetched once
 * for a place and terrain, whatever is on screen; until they are in, nothing is hidden.
 */
export function hills(
  sample: (points: Point[]) => Promise<(number | undefined)[]>,
  now: () => number = () => performance.now(),
) {
  const horizon = new Float32Array(HORIZON_STEPS);
  let changes = 0;
  let at = { lat: NaN, lon: NaN, terrain: undefined as unknown };
  let heights: (number | undefined)[] | null = null;
  let retry = Infinity;
  let asked = 0; // only the last question's answer counts
  let used = { eye: NaN, exaggeration: NaN, heights: null as unknown };

  const ask = () => {
    const mine = ++asked;
    retry = Infinity;
    const failed = () => {
      if (mine === asked) retry = now() + RETRY_MS;
    };
    sample(hillPoints(at.lat, at.lon)).then((got) => {
      if (mine !== asked) return;
      if (got.some((h) => h !== undefined)) heights = got;
      else failed();
    }, failed);
  };

  return {
    horizon,
    /** Call every frame, with the eye's height above the sea (NaN while unknown). Returns how often
     *  the horizon has changed. */
    step(lat: number, lon: number, eye: number, terrain: unknown, exaggeration: number): number {
      if (lat !== at.lat || lon !== at.lon || terrain !== at.terrain) {
        if (lat !== at.lat || lon !== at.lon) {
          horizon.fill(0);
          heights = null;
          used.heights = null;
          changes++;
        }
        at = { lat, lon, terrain };
        ask();
      } else if (retry !== Infinity && now() >= retry) ask();
      if (
        heights &&
        Number.isFinite(eye) &&
        (heights !== used.heights ||
          exaggeration !== used.exaggeration ||
          Math.abs(eye - used.eye) > 1)
      ) {
        used = { eye, exaggeration, heights };
        hillHorizon(heights, eye, exaggeration, horizon);
        changes++;
      }
      return changes;
    },
  };
}
