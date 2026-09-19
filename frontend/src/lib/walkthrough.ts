import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";

export interface WalkthroughCallbacks {
  onOpenPin?: () => void;
  onLaunch3D?: () => void;
  onShowSoundingChart?: () => void;
  onShowOverview?: () => void;
  onShowTimeline?: () => void;
  onShowLayers?: () => void;
  onReturnTo2D?: () => void;
  onComplete?: () => void;
}

/**
 * Initializes and drives the interactive walkthrough for Nimbus:
 * 1. 2D Map exploration and putting a pin on the map
 * 2. Interacting with the fullscreen pin (metrics, PoD, sounding chart)
 * 3. Launching 3D Globe from the pin
 * 4. Navigating around in 3D (camera, timeline, mutually exclusive heatmaps, OSM roads)
 * 5. Returning to 2D Map & Settings
 */
export function startAppWalkthrough(callbacks?: WalkthroughCallbacks) {
  let driverObj: Driver;

  driverObj = driver({
    showProgress: true,
    progressText: "Step {{current}} of {{total}}",
    animate: true,
    allowClose: false,
    overlayColor: "rgba(0, 0, 0, 0.65)",
    stagePadding: 8,
    stageRadius: 16,
    popoverClass: "nimbus-driver-popover",
    nextBtnText: "Next →",
    prevBtnText: "← Back",
    doneBtnText: "Finish Tour",
    onDestroyed: () => {
      if (callbacks?.onComplete) callbacks.onComplete();
    },
    onHighlightStarted: (element, step) => {
      if (
        (step.element === "#tour-pin-metrics" ||
          step.element === "#tour-pin-pod" ||
          step.element === "#tour-launch-3d-btn") &&
        callbacks?.onOpenPin
      ) {
        callbacks.onOpenPin();
        if (callbacks?.onShowOverview) callbacks.onShowOverview();
      }
      if (step.element === "#tour-pin-sounding") {
        if (callbacks?.onOpenPin) callbacks.onOpenPin();
        if (callbacks?.onShowSoundingChart) callbacks.onShowSoundingChart();
      }
      if (step.element === "#tour-timeline") {
        if (callbacks?.onLaunch3D) callbacks.onLaunch3D();
        if (callbacks?.onShowTimeline) callbacks.onShowTimeline();
      }
      if (step.element === "#tour-layer-controls") {
        if (callbacks?.onLaunch3D) callbacks.onLaunch3D();
        if (callbacks?.onShowLayers) callbacks.onShowLayers();
      }
      if (step.element === "#tour-return-2d-btn" && callbacks?.onLaunch3D) {
        callbacks.onLaunch3D();
      }
    },
    steps: [
      {
        element: "#tour-brand-header",
        popover: {
          title: "1. Welcome to Nimbus",
          description:
            "Nimbus is an atmospheric analysis and 3D weather platform. It visualizes NOAA GFS and ECMWF IFS numerical forecast models with indicative optical simulation.",
          side: "bottom",
          align: "start",
        },
      },
      {
        element: "#tour-2d-map",
        popover: {
          title: "2. Explore & Drop a Pin",
          description:
            "Start by exploring the high-contrast OpenStreetMap. Click anywhere on the map to drop a pin on your target location to inspect its full atmospheric profile.",
          side: "top",
          align: "center",
          onNextClick: () => {
            if (callbacks?.onOpenPin) callbacks.onOpenPin();
            setTimeout(() => driverObj.moveNext(), 350);
          },
        },
      },
      {
        element: "#tour-pin-metrics",
        popover: {
          title: "3. Full-Screen Pin Analysis",
          description:
            "Dropping a pin expands into a full-screen atmospheric analysis. Review real-time surface temperature, relative humidity, 10m wind velocity, and convective CAPE instability.",
          side: "bottom",
          align: "center",
          onPrevClick: () => {
            if (callbacks?.onReturnTo2D) callbacks.onReturnTo2D();
            setTimeout(() => driverObj.movePrevious(), 300);
          },
        },
      },
      {
        element: "#tour-pin-pod",
        popover: {
          title: "4. Lightning & Rainbow PoD",
          description:
            "Check physical Probability of Detection (PoD). Rainbow PoD evaluates solar elevation and optimal antisolar azimuth. Lightning PoD evaluates convective instability and downdraft severity.",
          side: "bottom",
          align: "center",
          onNextClick: () => {
            if (callbacks?.onShowSoundingChart) callbacks.onShowSoundingChart();
            setTimeout(() => driverObj.moveNext(), 300);
          },
        },
      },
      {
        element: "#tour-pin-sounding",
        popover: {
          title: "5. Vertical Sounding Profile",
          description:
            "Inspect the vertical atmosphere from deep soil up to 130 km. Click 'What does this mean?' to read an educational guide on lapse rates, freezing levels (0°C), and temperature inversions.",
          side: "top",
          align: "center",
          onPrevClick: () => {
            if (callbacks?.onShowOverview) callbacks.onShowOverview();
            setTimeout(() => driverObj.movePrevious(), 300);
          },
        },
      },
      {
        element: "#tour-launch-3d-btn",
        popover: {
          title: "6. Launch 3D Globe Here",
          description:
            "Ready for 3D exploration? Click 'Launch 3D Globe Here' to transition directly into the 3D digital globe centered on this pinned coordinate.",
          side: "bottom",
          align: "end",
          onNextClick: () => {
            if (callbacks?.onLaunch3D) callbacks.onLaunch3D();
            setTimeout(() => driverObj.moveNext(), 400);
          },
        },
      },
      {
        element: "#tour-timeline",
        popover: {
          title: "7. Forecast Timeline in 3D",
          description:
            "Now you're navigating in 3D! Scrub through 24-hour forecast cycles to observe how clouds, winds, and pressure fields evolve over time.",
          side: "top",
          align: "center",
          onPrevClick: () => {
            if (callbacks?.onOpenPin) callbacks.onOpenPin();
            setTimeout(() => driverObj.movePrevious(), 350);
          },
          onNextClick: () => {
            if (callbacks?.onShowLayers) callbacks.onShowLayers();
            setTimeout(() => driverObj.moveNext(), 350);
          },
        },
      },
      {
        element: "#tour-layer-controls",
        popover: {
          title: "8. Mutually Exclusive Heatmaps & Layers",
          description:
            "Toggle between Precipitation Radar, Temperature Heatmap, and Relative Humidity Heatmap (strictly one active at a time). Toggle 3D volumetric clouds, wind streamlines, and OSM road networks.",
          side: "top",
          align: "center",
          onPrevClick: () => {
            if (callbacks?.onShowTimeline) callbacks.onShowTimeline();
            setTimeout(() => driverObj.movePrevious(), 350);
          },
        },
      },
      {
        element: "#tour-return-2d-btn",
        popover: {
          title: "9. Return to 2D Map",
          description:
            "When you're ready to pick another coordinate or region, click 'Return to Map' to go back to the 2D OpenStreetMap.",
          side: "bottom",
          align: "end",
          onNextClick: () => {
            if (callbacks?.onReturnTo2D) callbacks.onReturnTo2D();
            setTimeout(() => driverObj.moveNext(), 350);
          },
        },
      },
      {
        element: "#tour-settings-btn",
        popover: {
          title: "10. Settings & Credits",
          description:
            "Access numerical model preferences, metric/imperial units, and WayHike Technologies app credits here anytime.",
          side: "bottom",
          align: "end",
          onPrevClick: () => {
            if (callbacks?.onLaunch3D) callbacks.onLaunch3D();
            setTimeout(() => driverObj.movePrevious(), 350);
          },
        },
      },
    ],
  });

  driverObj.drive();
  return driverObj;
}
