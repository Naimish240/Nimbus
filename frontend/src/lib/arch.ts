// A rainbow as an arch standing on the ground, opposite the sun.
//
// The owner's choice: a semicircle people recognise, large and obvious, sized to the view (not to
// the true distance of the rain), never a full ring. These functions only produce geometry and
// colours in local metres; the Cesium layer places them.

export interface ArchFrame {
  /** Metres from the pin to the middle of the arch's base, toward the antisolar point. */
  distanceM: number;
  /** Outer radius of the primary bow, metres. The arch is 2 x radius wide. */
  radiusM: number;
}

/** Size from the camera range: about a third of the range across, standing a little beyond the pin. */
export function archFrame(cameraRangeM: number): ArchFrame {
  const widthM = Math.max(300, cameraRangeM / 3);
  const radiusM = widthM / 2;
  return { distanceM: Math.max(radiusM * 1.3, cameraRangeM * 0.3), radiusM };
}

export interface ArchVertex {
  /** Metres east, north and up from the pin. */
  e: number;
  n: number;
  u: number;
  /** 0 at the inner (violet) edge of a band, 1 at the outer (red) edge. */
  t: number;
  /** 0 at one foot of the arch, 1 at the other (0.5 at the top). */
  s: number;
}

/**
 * Vertices of a half ring (a semicircle) in the vertical plane that faces the pin, centred on the
 * antisolar direction. Rings run from radius `inner` to `outer` (fractions of `frame.radiusM`).
 * The angle sweeps 0..180 degrees only, so the arch can never close into a full circle, and its
 * heights are in metres above the ground (never stretched by the vertical exaggeration).
 */
export function archVertices(
  antisolarAzimuthDeg: number,
  frame: ArchFrame,
  inner: number,
  outer: number,
  rings: number,
  steps: number,
): ArchVertex[] {
  const az = (antisolarAzimuthDeg * Math.PI) / 180;
  // Unit vectors on the ground: toward the antisolar point, and across the arch.
  const toward = [Math.sin(az), Math.cos(az)];
  const across = [Math.cos(az), -Math.sin(az)];
  const base = [toward[0]! * frame.distanceM, toward[1]! * frame.distanceM];
  const out: ArchVertex[] = [];
  for (let j = 0; j < rings; j++) {
    const t = rings > 1 ? j / (rings - 1) : 0;
    const r = frame.radiusM * (inner + (outer - inner) * t);
    for (let k = 0; k < steps; k++) {
      const s = steps > 1 ? k / (steps - 1) : 0;
      const theta = Math.PI * s; // 0 .. pi: a semicircle
      const x = Math.cos(theta) * r;
      out.push({
        e: base[0]! + across[0]! * x,
        n: base[1]! + across[1]! * x,
        u: Math.sin(theta) * r,
        t,
        s,
      });
    }
  }
  return out;
}

const smooth = (x: number) => {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
};

type RGB = [number, number, number];
const SPECTRUM: RGB[] = [
  [138, 43, 226], // violet
  [75, 60, 230], // indigo
  [40, 120, 255], // blue
  [40, 210, 210], // cyan
  [70, 210, 90], // green
  [250, 230, 60], // yellow
  [255, 150, 40], // orange
  [255, 50, 40], // red
];

/** Smooth spectral colour: 0 = violet, 1 = red. */
export function spectrum(t: number): RGB {
  const x = Math.max(0, Math.min(1, t)) * (SPECTRUM.length - 1);
  const i = Math.min(SPECTRUM.length - 2, Math.floor(x));
  const f = x - i;
  const a = SPECTRUM[i]!;
  const b = SPECTRUM[i + 1]!;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** Colour and opacity (0-1) of a vertex of the primary (`reversed` false) or secondary bow: soft
 *  edges across the band, fading toward the ground at both feet. */
export function bowColor(
  v: Pick<ArchVertex, "t" | "s">,
  opacity: number,
  reversed: boolean,
): { rgb: RGB; alpha: number } {
  const edge = Math.pow(Math.sin(Math.PI * Math.min(0.98, Math.max(0.02, v.t))), 0.8);
  const foot = smooth(Math.sin(Math.PI * v.s) * 5); // 0 at the feet, 1 over most of the arch
  return { rgb: spectrum(reversed ? 1 - v.t : v.t), alpha: opacity * edge * (0.12 + 0.88 * foot) };
}

/** Opacity of the slightly brighter sky inside the arc, from the centre (0) to the rim (1). */
export function skyAlpha(rimFraction: number, opacity = 0.12): number {
  return opacity * Math.pow(Math.max(0, Math.min(1, rimFraction)), 2);
}
