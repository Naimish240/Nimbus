import type { Cesium, CesiumEntity, CesiumViewer } from "@/components/globe/types";

const IMAGERY_URL =
  import.meta.env["VITE_IMAGERY_URL"] ||
  "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{TileMatrix}/{TileRow}/{TileCol}.jpg";
const TERRAIN_URL =
  import.meta.env["VITE_TERRAIN_URL"] ||
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";

/** Camera range limits: from close to the pin out to a view of the whole 8-degree data box. */
/** Starting view: 400 km out, tilted, which frames the whole 8-degree data box. */
export const DEFAULT_CAMERA = { headingDeg: 20, pitchDeg: -35, range: 400_000 };
export const MIN_ZOOM_M = 1_000;
export const MAX_ZOOM_M = 1_500_000;

/** Create the viewer with the satellite base layer, lighting, roads overlay, terrain and buildings. */
export function createViewer(C: Cesium, container: HTMLElement, roadsVisible: boolean) {
  let roads: CesiumEntity = null;
  const setRoadsVisible = (visible: boolean) => {
    roadsVisible = visible;
    if (roads) roads.show = visible;
  };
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
        layer: "s2cloudless-2020_3857",
        style: "default",
        format: "image/jpeg",
        tileMatrixSetID: "GoogleMapsCompatible",
        maximumLevel: 14,
        credit: "Sentinel-2 cloudless · EOX · ESA",
      }),
    ),
    contextOptions: { webgl: { alpha: false, antialias: true } },
  });

  viewer.scene.globe.enableLighting = true;
  viewer.scene.globe.dynamicAtmosphereLighting = true;
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.scene.globe.baseColor = C.Color.fromCssColorString("#091415");
  viewer.scene.skyAtmosphere.hueShift = -0.08;
  viewer.scene.skyAtmosphere.saturationShift = -0.25;
  viewer.scene.skyAtmosphere.brightnessShift = -0.18;
  viewer.scene.fog.enabled = false; // regional scale: fog would hide the far side of the data box
  viewer.resolutionScale = Math.max(1.0, window.devicePixelRatio || 1);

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
      if (!viewer.isDestroyed?.()) viewer.scene.terrainProvider = t;
    })
    .catch((e: unknown) => console.error("ArcGIS Terrain error:", e));

  return { viewer, setRoadsVisible };
}
