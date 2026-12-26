// Looking around from one spot: directions, what the phone's sensors say about where it points, and
// where a direction in the sky lands on the screen. Vectors are east, north, up.

export type Vec3 = [number, number, number];
export interface Look {
  dir: Vec3;
  up: Vec3;
}

const RAD = Math.PI / 180;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(...a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** The unit vector towards an azimuth (clockwise from north) and elevation, in degrees. */
export const direction = (azimuth: number, elevation: number): Vec3 => [
  Math.sin(azimuth * RAD) * Math.cos(elevation * RAD),
  Math.cos(azimuth * RAD) * Math.cos(elevation * RAD),
  Math.sin(elevation * RAD),
];

/** A level camera. */
export const levelLook = (azimuth: number, elevation: number): Look => ({
  dir: direction(azimuth, elevation),
  up: direction(azimuth, elevation + 90),
});

/** Azimuth (0-360) and elevation of a direction, in degrees. */
export const angles = (v: Vec3) => ({
  azimuth: (Math.atan2(v[0], v[1]) / RAD + 360) % 360,
  elevation: Math.asin(Math.max(-1, Math.min(1, v[2]))) / RAD,
});

/** Where the back of a phone points, from a deviceorientation event (alpha counted from north) and
 *  the screen's rotation (screen.orientation.angle). */
export function lookFromPhone(alpha: number, beta: number, gamma: number, screen: number): Look {
  const [a, b, g, s] = [alpha * RAD, beta * RAD, gamma * RAD, screen * RAD];
  // W3C: rotate about z by alpha, then x by beta, then y by gamma.
  const turn = ([x, y, z]: Vec3): Vec3 => {
    const x1 = x * Math.cos(g) + z * Math.sin(g);
    const z1 = -x * Math.sin(g) + z * Math.cos(g);
    const y2 = y * Math.cos(b) - z1 * Math.sin(b);
    const z2 = y * Math.sin(b) + z1 * Math.cos(b);
    return [x1 * Math.cos(a) - y2 * Math.sin(a), x1 * Math.sin(a) + y2 * Math.cos(a), z2];
  };
  return { dir: turn([0, 0, -1]), up: turn([Math.sin(s), Math.cos(s), 0]) };
}

/** Turn a look clockwise about the vertical. */
export function rotateLook(l: Look, degrees: number): Look {
  const [c, s] = [Math.cos(degrees * RAD), Math.sin(degrees * RAD)];
  const r = ([e, n, u]: Vec3): Vec3 => [e * c + n * s, n * c - e * s, u];
  return { dir: r(l.dir), up: r(l.up) };
}

/** Move part of the way towards a new look: steadies shaky sensors. */
export function blendLook(from: Look, to: Look, share: number): Look {
  const mix = (a: Vec3, b: Vec3): Vec3 =>
    unit([0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * share) as Vec3);
  const dir = mix(from.dir, to.dir);
  const up = mix(from.up, to.up);
  const k = dot(up, dir); // keep them square to each other
  return { dir, up: unit([up[0] - k * dir[0], up[1] - k * dir[1], up[2] - k * dir[2]]) };
}

export interface Spot {
  x: number;
  y: number;
  visible: boolean;
  /** Which way to turn for it. */
  side: "left" | "right";
}

/** `project` for many directions of one view: the camera's part is worked out once, and the answer
 *  can be written into a spot that is used again. */
export function projector(l: Look, fov: number, width: number, height: number) {
  const right = cross(l.dir, l.up);
  const f = Math.max(width, height) / 2 / Math.tan((fov / 2) * RAD);
  return (v: Vec3, out: Spot = { x: 0, y: 0, visible: false, side: "right" }): Spot => {
    const depth = dot(v, l.dir);
    const across = dot(v, right);
    const x = width / 2 + (f * across) / Math.max(depth, 1e-6);
    const y = height / 2 - (f * dot(v, l.up)) / Math.max(depth, 1e-6);
    out.x = x;
    out.y = y;
    out.visible = depth > 0 && x >= 0 && x <= width && y >= 0 && y <= height;
    out.side = across >= 0 ? "right" : "left";
    return out;
  };
}

/** Pixels from the top left where a direction shows, and whether it is in view. `fov`: degrees across
 *  the longer side, as in Cesium. */
export const project = (v: Vec3, l: Look, fov: number, width: number, height: number) =>
  projector(l, fov, width, height)(v);

/** A turn smaller than this cannot be seen: about a quarter of a pixel. */
const STILL = 0.02 * RAD;

/**
 * Says whether something drawn from a look and some values has to be drawn again. It compares with
 * what it last said yes to, not with the frame before, so that a slow pan adds up and is never lost.
 */
export function changeGate() {
  let seen: unknown[] | null = null;
  let dir: Vec3 = [0, 0, 0];
  let up: Vec3 = [0, 0, 0];
  const moved = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > STILL;
  return (look: Look, ...values: unknown[]): boolean => {
    if (
      seen &&
      values.length === seen.length &&
      values.every((v, i) => Object.is(v, seen![i])) &&
      !moved(look.dir, dir) &&
      !moved(look.up, up)
    )
      return false;
    seen = values;
    dir = [...look.dir];
    up = [...look.up];
    return true;
  };
}
