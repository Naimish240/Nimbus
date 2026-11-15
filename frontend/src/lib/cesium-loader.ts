/* eslint-disable @typescript-eslint/no-explicit-any -- Cesium is loaded from a CDN at runtime and has no bundled types */
const CESIUM_VERSION = "1.121";
const BASE = `https://cesium.com/downloads/cesiumjs/releases/${CESIUM_VERSION}/Build/Cesium/`;

let promise: Promise<any> | null = null;

/** Loads CesiumJS from the official CDN on the client only. */
export function loadCesium(): Promise<any> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Cesium can only load in the browser"));
  }
  const w = window as any;
  if (w.Cesium) return Promise.resolve(w.Cesium);
  if (promise) return promise;

  promise = new Promise((resolve, reject) => {
    w.CESIUM_BASE_URL = BASE;

    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${BASE}Widgets/widgets.css`;
    document.head.appendChild(css);

    const script = document.createElement("script");
    script.src = `${BASE}Cesium.js`;
    script.async = true;
    script.onload = () => resolve(w.Cesium);
    script.onerror = () => reject(new Error("Failed to load CesiumJS"));
    document.head.appendChild(script);
  });

  return promise;
}
