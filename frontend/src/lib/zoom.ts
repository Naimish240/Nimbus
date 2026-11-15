import { MAX_ZOOM_M, MIN_ZOOM_M } from "@/components/globe/scene";

// The zoom slider is logarithmic: 1 km to 1500 km would be unusable on a linear scale.
const LOG_SPAN = Math.log(MAX_ZOOM_M / MIN_ZOOM_M);
export const zoomToSlider = (meters: number) =>
  Math.round((Math.log(Math.max(MIN_ZOOM_M, meters) / MIN_ZOOM_M) / LOG_SPAN) * 100);
export const sliderToZoom = (value: number) => MIN_ZOOM_M * Math.exp((value / 100) * LOG_SPAN);
