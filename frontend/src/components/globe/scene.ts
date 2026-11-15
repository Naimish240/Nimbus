import type { Cesium, CesiumEntity, CesiumViewer } from "@/components/globe/types";

const IMAGERY_URL =
  import.meta.env["VITE_IMAGERY_URL"] ||
  "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{TileMatrix}/{TileRow}/{TileCol}.jpg";
const TERRAIN_URL =
  import.meta.env["VITE_TERRAIN_URL"] ||
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";

export const MIN_ZOOM_M = 300;
export const MAX_ZOOM_M = 10000;

async function addOSMBuildings(viewer: CesiumViewer, Cesium: Cesium) {
  try {
    Cesium.Ion.defaultAccessToken = import.meta.env["VITE_CESIUM_ION_TOKEN"] || "";
    const b = await Cesium.createOsmBuildingsAsync();
    b.style = new Cesium.Cesium3DTileStyle({
      color: "color('#f8fafc', 0.95)",
    });
    if (!viewer.isDestroyed?.()) viewer.scene.primitives.add(b);
  } catch (e) {
    console.error("OSM Buildings load error:", e);
  }
}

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
  viewer.scene.fog.enabled = true;
  viewer.scene.fog.density = 0.0002;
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

  // Terrain & OSM Buildings
  C.Ion.defaultAccessToken = import.meta.env["VITE_CESIUM_ION_TOKEN"] || "";
  viewer.scene.globe.depthTestAgainstTerrain = false;
  C.ArcGISTiledElevationTerrainProvider.fromUrl(TERRAIN_URL)
    .then((t: CesiumEntity) => {
      if (!viewer.isDestroyed?.()) viewer.scene.terrainProvider = t;
    })
    .catch((e: unknown) => console.error("ArcGIS Terrain error:", e));
  void addOSMBuildings(viewer, C).catch(() => {});

  return { viewer, setRoadsVisible };
}
