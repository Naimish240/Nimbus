// Which phones get the light version of the look: no blurred glass, fewer pixels, calmer animation.

/** What the browser tells about the device; every part can be missing. */
export interface DeviceHints {
  /** A touch screen, or one with a short side under 700 px. */
  phone: boolean;
  /** Rounded-down gigabytes of memory; Chrome reports at most 8. */
  memoryGb?: number | undefined;
  cores?: number | undefined;
}

/** A phone with little memory or few cores. Unknown memory counts as enough: iPhones do not tell. */
export function isLiteDevice({ phone, memoryGb, cores }: DeviceHints): boolean {
  if (!phone) return false;
  return (memoryGb !== undefined && memoryGb <= 4) || (cores !== undefined && cores <= 4);
}

export function isPhone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.matchMedia?.("(pointer: coarse)").matches ?? false) ||
    Math.min(window.screen?.width ?? 1e4, window.screen?.height ?? 1e4) < 700
  );
}

let lite: boolean | undefined;

/** Is this a low-end phone? Decided once per page load. */
export function isLite(): boolean {
  lite ??=
    typeof window !== "undefined" &&
    isLiteDevice({
      phone: isPhone(),
      memoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
      cores: navigator.hardwareConcurrency,
    });
  return lite;
}

/** Tags <html> so styles.css can lighten the look; call before the first render. */
export function markDevice(): void {
  document.documentElement.toggleAttribute("data-phone", isPhone());
  document.documentElement.toggleAttribute("data-lite", isLite());
}
