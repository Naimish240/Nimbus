import { cheapHeights } from "@/components/globe/ground-height";
import type { Cesium, CesiumEntity, CesiumViewer } from "@/components/globe/types";
import { isLite, isPhone } from "@/lib/device-tier";

const IMAGERY_URL =
  import.meta.env["VITE_IMAGERY_URL"] ||
  "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/GoogleMapsCompatible/{TileMatrix}/{TileRow}/{TileCol}.jpg";
const TERRAIN_URL =
  import.meta.env["VITE_TERRAIN_URL"] ||
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";

/** The camera orbits the pinned point at street-to-city distance, as it did before the workplan:
 *  the app is meant to be used close to the ground, looking around at the weather. */
export const DEFAULT_CAMERA = { headingDeg: 20, pitchDeg: -25, range: 6_200 };
export const MIN_ZOOM_M = 300;
export const MAX_ZOOM_M = 10_000;

/** OSM buildings from Cesium ion, drawn when the viewer is close enough to see them. The token is
 *  used for this layer only; imagery is Sentinel-2 cloudless and terrain comes from ArcGIS. */
async function addOSMBuildings(viewer: CesiumViewer, Cesium: Cesium) {
  const token = import.meta.env["VITE_CESIUM_ION_TOKEN"];
  if (!token) return; // no token: skip quietly instead of a 401 on every load
  try {
    Cesium.Ion.defaultAccessToken = token;
    const tileset = await Cesium.createOsmBuildingsAsync();
    tileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#f8fafc', 0.95)" });
    if (viewer.isDestroyed?.()) return;
    viewer.scene.primitives.add(tileset);
    tileset.loadProgress.addEventListener(() => viewer.scene.requestRender());
    viewer.scene.requestRender();
  } catch (e) {
    console.error("OSM Buildings load error:", e);
  }
}

/** The most a phone renders: its own pixel ratio, up to 1.5. */
export function maxPhoneScale(): number {
  return Math.min(1.5, Math.max(1.0, window.devicePixelRatio || 1));
}

/** Create the viewer with the satellite base layer, lighting, roads overlay, terrain and buildings. */
export function createViewer(C: Cesium, container: HTMLElement, roadsVisible: boolean) {
  let roads: CesiumEntity = null;
  const setRoadsVisible = (visible: boolean) => {
    roadsVisible = visible;
    if (roads) roads.show = visible;
    if (!viewer.isDestroyed?.()) viewer.scene.requestRender();
  };
  const phone = isPhone();
  const lite = isLite();
  const viewer = new C.Viewer(container, {
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    baseLayer: new C.ImageryLayer(
      new C.WebMapTileServiceImageryProvider({
        url: IMAGERY_URL,
        layer: "s2cloudless-2025_3857",
        style: "default",
        format: "image/jpeg",
        tileMatrixSetID: "GoogleMapsCompatible",
        maximumLevel: 14,
        // The wording EOX asks for. These tiles are for non-commercial use (CC BY-NC-SA 4.0).
        credit:
          '<a href="https://cloudless.eox.at" target="_blank" rel="noreferrer">EOxCloudless 2025</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2025), <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a>',
      }),
    ),
    contextOptions: { webgl: { alpha: false, antialias: !lite } },
    // Frames are drawn when something changes (see render-driver.ts), not all the time.
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    // Cesium's default is 4 samples per pixel: too many for a phone's GPU.
    msaaSamples: lite ? 1 : phone ? 2 : 4,
  });

  // Dev builds expose the viewer for debugging and visual checks from the console.
  if (import.meta.env.DEV)
    (window as unknown as { __nimbusViewer?: CesiumViewer }).__nimbusViewer = viewer;

  cheapHeights(viewer.scene);
  viewer.scene.globe.enableLighting = true;
  viewer.scene.globe.dynamicAtmosphereLighting = true;
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.scene.globe.baseColor = C.Color.fromCssColorString("#091415");
  viewer.scene.skyAtmosphere.hueShift = -0.08;
  viewer.scene.skyAtmosphere.saturationShift = -0.25;
  viewer.scene.skyAtmosphere.brightnessShift = -0.18;
  viewer.scene.fog.enabled = true;
  viewer.scene.fog.density = 0.0002;
  // Render at the screen's native resolution on desktops. Phones have 2-3x pixel ratios on
  // small GPUs: 3x means 9x the pixels for the volumetric march, so cap them at 1.5x (cheap ones
  // start at 1x; see render-governor.ts) and let terrain and imagery tiles be a little coarser
  // (fewer tile loads on mobile data too).
  const dpr = window.devicePixelRatio || 1;
  viewer.resolutionScale = lite ? 1 : phone ? maxPhoneScale() : Math.max(1.0, dpr);
  if (phone) viewer.scene.globe.maximumScreenSpaceError = lite ? 4 : 3;
  if (lite) viewer.scene.globe.tileCacheSize = 50; // Cesium keeps 100

  // Transparent Roads & Highway Overlay Layer (ArcGIS World Transportation)
  C.ArcGisMapServerImageryProvider.fromUrl(
    "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer",
  )
    .then((provider: CesiumEntity) => {
      if (viewer.isDestroyed?.()) return;
      const roadsLayer = viewer.imageryLayers.addImageryProvider(provider);
      roadsLayer.alpha = 0.95;
      roadsLayer.show = roadsVisible;
      roads = roadsLayer;
      viewer.scene.requestRender();
    })
    .catch((err: unknown) => {
      console.error("ArcGIS World Transportation load error:", err);
    });

  // Lock Camera Controller Settings
  const ctrl = viewer.scene.screenSpaceCameraController;
  ctrl.enableTranslate = false;
  ctrl.enableRotate = true;
  ctrl.enableTilt = true;
  ctrl.enableZoom = true;
  ctrl.minimumZoomDistance = MIN_ZOOM_M;
  ctrl.maximumZoomDistance = MAX_ZOOM_M;
  ctrl.inertiaSpin = 0.82;
  ctrl.inertiaZoom = 0.75;
  // Terrain
  viewer.scene.globe.depthTestAgainstTerrain = false;
  C.ArcGISTiledElevationTerrainProvider.fromUrl(TERRAIN_URL)
    .then((t: CesiumEntity) => {
      if (viewer.isDestroyed?.()) return;
      viewer.scene.terrainProvider = t;
      viewer.scene.requestRender();
    })
    .catch((e: unknown) => console.error("ArcGIS Terrain error:", e));
  // Buildings cost memory and draw calls that a cheap phone does not have.
  if (!lite) void addOSMBuildings(viewer, C);

  return { viewer, setRoadsVisible };
}
