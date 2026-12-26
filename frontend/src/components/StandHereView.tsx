import { groundHeight } from "@/components/globe/ground-height";
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { Smartphone } from "lucide-react";
import type { Cesium, CesiumViewer } from "@/components/globe/types";
import type { LatLon } from "@/lib/api-types";
import { compass } from "@/lib/conditions";
import {
  angles,
  blendLook,
  changeGate,
  direction,
  levelLook,
  lookFromPhone,
  projector,
  rotateLook,
  type Look,
} from "@/lib/look";
import type { NightSky } from "@/lib/night-sky";
import { drawSky, forgetLabels, hills, type Point, type SkyDisc } from "@/lib/sky-drawing";

/** Something to look for in the sky. */
export interface SkyMark {
  key: string;
  label: string;
  azimuth: number;
  elevation: number;
}

/** A little above head height, so that coarse terrain and the ground texture stay out of the way. */
const EYE_M = 8;
const FOV = 65;
/** Terrain levels the hills are read from: samples about 20 m apart near by, 150 m far off. */
const NEAR_LEVEL = 12;
const FAR_LEVEL = 9;
/** Less light than this from the stars, and the sky counts as shut by cloud or fog. */
const SHUT = 0.3;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

type PhoneEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };
type AskPermission = { requestPermission?: () => Promise<"granted" | "denied"> };

/**
 * The view of someone standing at the pin. It takes over the camera while it is mounted: drag to look
 * around, pinch or scroll to zoom, or let the phone's own movement steer. Marks name what is in the
 * sky, or sit at the edge on the side to turn to.
 */
export function StandHereView({
  viewerRef,
  cesiumRef,
  place,
  heading,
  marks,
  chart,
  sun,
  moon,
  onLeave,
}: {
  viewerRef: RefObject<CesiumViewer>;
  cesiumRef: RefObject<Cesium>;
  place: LatLon;
  /** Direction to face at first, degrees clockwise from north. */
  heading: number;
  marks: SkyMark[];
  /** The stars to draw, at night. */
  chart: NightSky | null;
  sun: SkyDisc;
  moon: SkyDisc & { lit: number };
  onLeave: () => void;
}) {
  const look = useRef<Look>(levelLook(heading, 12));
  const fov = useRef(FOV);
  const sensor = useRef<Look | null>(null);
  /** Added to the phone's compass; a sideways drag corrects a compass that is off. */
  const turn = useRef(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const boxRef = useRef<HTMLDivElement>(null);
  const facingRef = useRef<HTMLSpanElement>(null);
  const markRefs = useRef(new Map<string, HTMLDivElement>());
  /** Counts the marks put on the page, so that new ones get placed. */
  const markRound = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ place, marks, chart, sun, moon, onLeave });
  latest.current = { place, marks, chart, sun, moon, onLeave };
  const [motion, setMotion] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    look.current = levelLook(heading, 12);
  }, [heading, place.lat, place.lon]);

  useEffect(() => {
    let frame = 0;
    let ground = 0;
    let drawn: number | undefined; // the terrain on screen under the pin, asked now and then
    let askedAt = 0;
    // The true ground, asked for directly: the terrain on screen starts out as one coarse tile, which
    // can be hundreds of metres off, and does not sharpen around a camera that is stuck inside it.
    let known: {
      lat: number;
      lon: number;
      provider: unknown;
      height: number | null;
      failed: boolean;
    } | null = null;
    const askGround = (C: Cesium, viewer: CesiumViewer, lat: number, lon: number) => {
      const provider = viewer.terrainProvider;
      if (known && known.lat === lat && known.lon === lon && known.provider === provider) return;
      const mine = (known = {
        lat,
        lon,
        provider,
        height: null as number | null,
        failed: false as boolean,
      });
      askedAt = 0;
      drawn = undefined;
      const at = [C.Cartographic.fromDegrees(lon, lat, NaN)]; // stays NaN if the tile fails
      (provider.availability
        ? C.sampleTerrainMostDetailed(provider, at)
        : C.sampleTerrain(provider, 12, at)
      )
        .then(([p]: { height?: number }[]) => {
          if (Number.isFinite(p?.height)) mine.height = p!.height!;
          else mine.failed = true;
        })
        .catch(() => (mine.failed = true)); // offline: the terrain on screen has to do
    };
    let taken: CesiumViewer = null;
    let moonShown = true;
    let starsShown = true;
    let spot: unknown; // a Cartographic used again for every height asked
    const heightAt = (lon: number, lat: number): number | undefined => {
      const C = cesiumRef.current!;
      spot = C.Cartographic.fromDegrees(lon, lat, 0, spot);
      return groundHeight(taken!.scene.globe, spot as { longitude: number; latitude: number });
    };
    const around = hills(async (points: Point[]) => {
      const C = cesiumRef.current!;
      const provider = taken!.terrainProvider;
      const at = points.map((p) => C.Cartographic.fromDegrees(p.lon, p.lat, NaN));
      // Fills in the heights of the Cartographics it is given.
      await Promise.all(
        [true, false].map((near) =>
          C.sampleTerrain(
            provider,
            near ? NEAR_LEVEL : FAR_LEVEL,
            at.filter((_: unknown, i: number) => points[i]!.near === near),
          ),
        ),
      );
      return at.map((p: { height: number }) => (Number.isFinite(p.height) ? p.height : undefined));
    });
    // Each part is redone only when what it is made of has changed: an idle view costs next to nothing.
    const cameraStale = changeGate();
    const skyStale = changeGate();
    const marksStale = changeGate();
    const facingStale = changeGate();
    let w = 0;
    let h = 0;
    const sized = new ResizeObserver(() => {
      w = boxRef.current?.clientWidth ?? 0;
      h = boxRef.current?.clientHeight ?? 0;
    });
    if (boxRef.current) sized.observe(boxRef.current);
    // Android may throw a canvas away while the app is in the background.
    let lost = 0;
    const redraw = () => {
      forgetLabels();
      lost++;
    };
    const canvas = canvasRef.current;
    canvas?.addEventListener("contextrestored", redraw);
    document.addEventListener("visibilitychange", redraw);

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const viewer = viewerRef.current;
      const C = cesiumRef.current;
      if (!viewer || !C || viewer.isDestroyed?.()) return;
      // Cesium may draw only when asked.
      const render = () => viewer.scene.requestRender?.();
      if (taken !== viewer) {
        taken = viewer;
        viewer.scene.screenSpaceCameraController.enableInputs = false;
        // It would lift the camera to the orbit's least distance above the ground.
        viewer.scene.screenSpaceCameraController.enableCollisionDetection = false;
        viewer.camera.cancelFlight?.(); // it would carry the camera off again
        viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);
        // Ours is drawn larger, with its phase; Cesium's would peep out beside it.
        moonShown = viewer.scene.moon?.show ?? true;
        if (viewer.scene.moon) viewer.scene.moon.show = false;
        starsShown = viewer.scene.skyBox?.show ?? true;
        render();
      }
      if (sensor.current)
        look.current = blendLook(look.current, rotateLook(sensor.current, turn.current), 0.2);
      const { place, marks, chart, sun, moon } = latest.current;
      const { lat, lon } = place;
      askGround(C, viewer, lat, lon);
      // Never inside the terrain on screen either, while its tiles load.
      const loading = viewer.scene.globe.tilesLoaded === false;
      const t = performance.now();
      if (t - askedAt > (loading || drawn === undefined ? 200 : 1000)) {
        askedAt = t;
        drawn = heightAt(lon, lat);
      }
      // Both are stretched the way the terrain on screen is.
      const tall = viewer.scene.verticalExaggeration ?? 1;
      ground =
        known?.height == null
          ? (drawn ?? ground)
          : Math.max(known.height * tall, drawn ?? -Infinity);
      const now = look.current;
      if (cameraStale(now, viewer, lat, lon, ground)) {
        const at = C.Cartesian3.fromDegrees(lon, lat, ground + EYE_M);
        const frameOf = C.Transforms.eastNorthUpToFixedFrame(at);
        const world = (v: readonly number[]) =>
          C.Matrix4.multiplyByPointAsVector(
            frameOf,
            new C.Cartesian3(v[0], v[1], v[2]),
            new C.Cartesian3(),
          );
        viewer.camera.setView({
          destination: at,
          orientation: { direction: world(now.dir), up: world(now.up) },
        });
        render();
      }
      const wide = C.Math.toRadians(fov.current);
      if (viewer.camera.frustum.fov !== wide) {
        viewer.camera.frustum.fov = wide;
        render();
      }
      // Nor the photographed stars through an overcast, even while the 3D cloud is still loading.
      const skyBox = viewer.scene.skyBox;
      const stars = starsShown && !(chart && chart.clear < SHUT);
      if (skyBox && skyBox.show !== stars) {
        skyBox.show = stars;
        render();
      }

      if (facingStale(now) && facingRef.current) {
        const facing = angles(now.dir);
        const text = `${compass(facing.azimuth)} ${Math.round(facing.azimuth) % 360}°`;
        if (facingRef.current.textContent !== text) facingRef.current.textContent = text;
      }
      // Not from a guess at the ground: a wrong one hides the whole sky behind hills.
      const sure = known?.height != null || (known?.failed === true && drawn !== undefined);
      const eye = sure ? ground + EYE_M : NaN;
      const changes = around.step(lat, lon, eye, viewer.terrainProvider, tall);
      const ratio = window.devicePixelRatio;
      if (canvas && skyStale(now, fov.current, w, h, ratio, chart, sun, moon, changes, lost))
        drawSky(canvas, w, h, now, fov.current, {
          chart,
          sun,
          moon,
          horizon: around.horizon,
          hills: changes,
        });
      if (!marksStale(now, fov.current, w, h, marks, markRound.current)) return;
      const put = projector(now, fov.current, w, h);
      let left = 0;
      let right = 0;
      for (const m of marks) {
        const el = markRefs.current.get(m.key);
        if (!el) continue;
        const p = put(direction(m.azimuth, m.elevation));
        el.dataset["side"] = p.visible ? "in" : p.side;
        const x = p.visible ? p.x : p.side === "left" ? 8 : w - 8;
        // The sun and moon are drawn, so their names go below them.
        const below = m.key === "sun" || m.key === "moon";
        const y = p.visible
          ? p.y + (below ? 38 : 0)
          : h * 0.38 + 34 * (p.side === "left" ? left++ : right++);
        const shift = p.visible ? "-50%, -50%" : p.side === "left" ? "0, -50%" : "-100%, -50%";
        el.style.transform = `translate(${x}px, ${y}px) translate(${shift})`;
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      sized.disconnect();
      canvas?.removeEventListener("contextrestored", redraw);
      document.removeEventListener("visibilitychange", redraw);
      if (taken && !taken.isDestroyed?.()) {
        taken.scene.screenSpaceCameraController.enableInputs = true;
        taken.scene.screenSpaceCameraController.enableCollisionDetection = true;
        taken.camera.frustum.fov = Math.PI / 3; // Cesium's own
        if (taken.scene.moon) taken.scene.moon.show = moonShown;
        if (taken.scene.skyBox) taken.scene.skyBox.show = starsShown;
        taken.scene.requestRender?.();
        latest.current.onLeave();
      }
    };
  }, [viewerRef, cesiumRef]);

  useEffect(() => {
    if (!motion) return;
    let heard = false;
    let north: number | null = null; // iPhones: alpha starts anywhere, the compass comes separately
    const onMove = (event: Event) => {
      const e = event as PhoneEvent;
      if (e.alpha === null || e.beta === null || e.gamma === null) return;
      const angle = window.screen.orientation?.angle ?? 0;
      let now = lookFromPhone(e.alpha, e.beta, e.gamma, angle);
      if (typeof e.webkitCompassHeading === "number") {
        // The compass gives the way the top of a flat phone points; upright, the way its back does.
        const top = lookFromPhone(e.alpha, e.beta, e.gamma, 0).up;
        const seen = angles(Math.abs(top[2]) < 0.7 ? top : now.dir).azimuth;
        const off = ((e.webkitCompassHeading - seen + 540) % 360) - 180;
        north = north === null ? off : north + 0.05 * (((((off - north) % 360) + 540) % 360) - 180);
        now = rotateLook(now, north);
      } else if (e.type !== "deviceorientationabsolute" && !e.absolute) return; // not tied to north
      heard = true;
      sensor.current = now;
    };
    window.addEventListener("deviceorientationabsolute", onMove);
    window.addEventListener("deviceorientation", onMove);
    const timer = setTimeout(() => {
      if (heard) return;
      setMotion(false);
      setNote("No compass found on this device. Drag to look around.");
    }, 2500);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("deviceorientationabsolute", onMove);
      window.removeEventListener("deviceorientation", onMove);
      sensor.current = null;
      // Back to a level view in the same direction.
      const a = angles(look.current.dir);
      look.current = levelLook(a.azimuth, clamp(a.elevation, -60, 85));
    };
  }, [motion]);

  const toggleMotion = async () => {
    setNote(null);
    if (motion) return setMotion(false);
    if (typeof DeviceOrientationEvent === "undefined")
      return setNote("No compass found on this device. Drag to look around.");
    // iPhones ask, and only from a tap.
    const ask = (DeviceOrientationEvent as unknown as AskPermission).requestPermission;
    const answer = ask
      ? await ask.call(DeviceOrientationEvent).catch(() => "denied" as const)
      : "granted";
    if (answer !== "granted") return setNote("Motion access is off for Nimbus.");
    turn.current = 0;
    setMotion(true);
  };

  const zoom = (factor: number) => {
    fov.current = clamp(fov.current * factor, 25, 90);
  };

  const onPointerMove = (e: PointerEvent) => {
    const before = pointers.current.get(e.pointerId);
    if (!before) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, now);
    if (other) {
      const gap = (p: { x: number; y: number }) => Math.hypot(p.x - other.x, p.y - other.y);
      return zoom(clamp(gap(before) / Math.max(1, gap(now)), 0.8, 1.25));
    }
    const box = boxRef.current;
    if (!box) return;
    const perPixel = fov.current / Math.max(box.clientWidth, box.clientHeight);
    const dx = (now.x - before.x) * perPixel;
    if (sensor.current) {
      turn.current -= dx;
      return;
    }
    const a = angles(look.current.dir);
    look.current = levelLook(
      a.azimuth - dx,
      clamp(a.elevation + (now.y - before.y) * perPixel, -60, 85),
    );
  };
  const release = (e: PointerEvent) => pointers.current.delete(e.pointerId);

  return (
    <div
      ref={boxRef}
      className="absolute inset-0 z-10 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
      aria-label="Sky view from the pin. Drag to look around."
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onWheel={(e) => zoom(e.deltaY > 0 ? 1.08 : 1 / 1.08)}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      {marks.map((m) => (
        <div
          key={m.key}
          ref={(el) => {
            if (el) {
              markRefs.current.set(m.key, el);
              markRound.current++;
            } else markRefs.current.delete(m.key);
          }}
          data-side="in"
          className="group pointer-events-none absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap rounded-full border border-white/30 bg-slate-900/60 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur"
        >
          <span className="hidden group-data-[side=left]:inline">‹</span>
          {m.label}
          <span className="hidden group-data-[side=right]:inline">›</span>
        </div>
      ))}
      <div className="absolute inset-x-0 bottom-40 flex flex-col items-center gap-2">
        {note && (
          <p className="rounded-xl bg-slate-900/70 px-3 py-1.5 text-xs text-white">{note}</p>
        )}
        {!note && chart && chart.clear < SHUT && (
          <p className="rounded-xl bg-slate-900/70 px-3 py-1.5 text-xs text-white">
            The stars are hidden behind cloud or fog.
          </p>
        )}
        <div className="flex items-center gap-2">
          <span
            ref={facingRef}
            className="glass-pill min-w-20 px-3 py-2 text-center font-mono text-xs font-bold text-foreground"
          />
          <button
            type="button"
            aria-pressed={motion}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => void toggleMotion()}
            className={`glass-pill flex items-center gap-1.5 px-3 py-2 text-xs font-medium ${motion ? "text-primary" : "text-foreground"}`}
          >
            <Smartphone className="h-4 w-4" />
            {motion ? "Following your phone" : "Follow my phone"}
          </button>
        </div>
      </div>
    </div>
  );
}
