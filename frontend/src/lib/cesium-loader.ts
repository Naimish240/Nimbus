/* eslint-disable @typescript-eslint/no-explicit-any -- Cesium ships types, but the layers treat it as an untyped namespace */

let promise: Promise<any> | null = null;

/**
 * Loads CesiumJS from the npm package (version pinned in package.json), on the client only. Its
 * workers, textures and widget images are served from `public/cesium`, copied there by
 * `scripts/copy-cesium.mjs`, so nothing is fetched from a CDN and the Android app works offline.
 * The returned namespace is also set on `window.Cesium`, as the old CDN build did.
 */
export function loadCesium(): Promise<any> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Cesium can only load in the browser"));
  }
  if (promise) return promise;
  const w = window as any;
  // Must be set before Cesium is imported: it reads it once to locate its workers and assets.
  w.CESIUM_BASE_URL = `${import.meta.env.BASE_URL}cesium/`;
  promise = Promise.all([import("cesium"), import("cesium/Build/Cesium/Widgets/widgets.css")]).then(
    ([Cesium]) => {
      w.Cesium = Cesium;
      return Cesium as any;
    },
  );
  promise.catch(() => {
    promise = null; // let a later call retry
  });
  return promise;
}
