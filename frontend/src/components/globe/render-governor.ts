// Fewer pixels when a phone cannot keep up, more again when it has time to spare.

export const SCALE_STEP = 0.125;
export const SCALE_FLOOR = 0.75;
/** Frames judged together: their median ignores the odd hitch. */
export const WINDOW = 30;
const SLOW_MS = 40;
/** Under this every frame fits in one screen refresh; between the two, stay put. */
const FAST_MS = 22;
/** Longer than this is a stall (tab switch, tile upload), not a frame. */
const HITCH_MS = 500;
/** Ignore frames just after a change: new buffers are being made. */
const COOLDOWN_MS = 2000;
/** Good windows in a row before trying more pixels. */
const GOOD_WINDOWS = 3;
/** A size that proved too slow is not tried again for this long, doubling each time. */
const BAN_MS = 30_000;

export interface Governor {
  readonly scale: number;
  /** Take one frame time; returns the new resolution scale when it should change. */
  sample(ms: number, now: number): number | null;
}

export function createGovernor(start: number, ceiling: number, floor = SCALE_FLOOR): Governor {
  let scale = Math.min(ceiling, Math.max(floor, start));
  let times: number[] = [];
  let good = 0;
  let holdUntil = 0;
  let banned = Infinity;
  let banUntil = 0;
  let banMs = BAN_MS;

  const change = (next: number, now: number) => {
    scale = next;
    good = 0;
    holdUntil = now + COOLDOWN_MS;
    return next;
  };

  return {
    get scale() {
      return scale;
    },
    sample(ms, now) {
      if (ms > HITCH_MS || now < holdUntil) return null;
      times.push(ms);
      if (times.length < WINDOW) return null;
      const median = times.sort((a, b) => a - b)[WINDOW >> 1]!;
      times = [];
      if (median > SLOW_MS) {
        good = 0;
        if (scale <= floor) return null;
        banned = scale;
        banUntil = now + banMs;
        banMs *= 2;
        return change(Math.max(floor, scale - SCALE_STEP), now);
      }
      if (median >= FAST_MS) {
        good = 0;
        return null;
      }
      if (++good < GOOD_WINDOWS) return null;
      const next = Math.min(ceiling, scale + SCALE_STEP);
      if (next <= scale || (next >= banned && now < banUntil)) return null;
      return change(next, now);
    },
  };
}
