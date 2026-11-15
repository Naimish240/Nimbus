# Nimbus workplan

Goal: visualize weather forecasts in 3D over a chosen city, from either
(a) GFS/IFS read directly, or (b) a local WRF downscaling run in the i-WRF container.

Audit date: 2026-11-15. Nothing was run during the audit: this machine has no backend venv,
no `node_modules`, no downloaded data, and the current user cannot reach the Docker socket.
Findings come from reading the code and from the public i-WRF repo and docs.

## Where things stand

| Area | State |
| :--- | :--- |
| GFS/IFS download + point profile (sounding) | Real, works in principle |
| 2D map | OSM tiles and a pin only. No weather layers, despite the README |
| 3D view | Real terrain and imagery, but the weather is mostly decoration driven by one point value |
| WRF run | Simulated. The container runs `sleep 5` and touches an empty `wrfout` file |
| WRF output → API → frontend | Does not exist |
| WRF UI (domain, submit, job status) | Does not exist |

The three biggest gaps:

1. **The 3D scene has no 3D data.** Clouds are random billboards scaled by a single total-cloud-cover
   number, rain streaks and lightning are random, and wind is one level (850 hPa) drawn at 180 m.
   The backend only downloads column-total cloud cover, so there is nothing vertical to draw.
2. **The 3D scene is smaller than the data.** The view is locked to ±0.45° around the pin with a
   10 km max camera range. GFS/IFS cells are 0.25°, and the frontend requests the grid without a
   bbox, so the backend returns every 32nd point (8° spacing). Usually zero grid points land in view
   and the heatmaps fall back to a single blob.
3. **WRF is a stub end to end.** Wrong container paths, no input staging, no geog data, no real
   executables, and nothing reads the output.

## Machine constraints (this laptop)

- 4 cores, 15 GB RAM, **20 GB free disk (96% full)**.
- `geog_high_res_mandatory` is 2.8 GB compressed and roughly 29 GB unpacked. It does not fit.
  Use `geog_low_res_mandatory` (150 MB compressed) to get going, then either free disk space or
  add individual high-res datasets (30s topography, MODIS land use) for city-scale runs.
- The i-WRF tutorial uses `--shm-size 14G`. Use about 4G here.
- Budget roughly 1 GB of `wrfout` per 24 h run at 100×100×35, plus WPS intermediates. Add cleanup.

---

## The work, split by model

The tasks live in two files. This file is the shared context both need.

- [WORKPLAN-SONNET.md](WORKPLAN-SONNET.md): steps S1–S9. Setup, API, frontend, orchestrator,
  deployment, security. Well-scoped engineering with known fixes.
- [WORKPLAN-OPUS.md](WORKPLAN-OPUS.md): steps O1–O4. Getting a real WRF run to pass, numerical
  post-processing, and volumetric rendering. The failure modes here are subtle.

Run one step per session, and have the session read this file plus its own plan.

## Order

| # | Step | Model | What it delivers | Needs |
| :- | :--- | :--- | :--- | :--- |
| 1 | S1 | Sonnet | App runs locally, GFS cleanup fixed, dead code gone | none |
| 2 | O1 | Opus | One real i-WRF run passes by hand; `run_wrf.sh`, fixed namelists | S1 |
| 3 | O2 | Opus | Shared volume format; GFS and WRF post-processors | O1 |
| 4 | S2 | Sonnet | Volume and times endpoints, caching, grid-route bug fixes | O2 |
| 5 | S3 | Sonnet | Frontend split into modules, React Query, types, error states | S1 |
| 6 | S4 | Sonnet | 3D view driven by data (stacked-layer clouds, real wind, legend) | S2, S3 |
| 7 | S5 | Sonnet | Secrets and CORS fixed | S1 |
| 8 | S6 | Sonnet | Push to `main` auto-deploys to the Portainer server | S5 |
| 9 | S7 | Sonnet | Orchestrator runs real WRF jobs and survives restarts | O1 |
| 10 | S8 | Sonnet | Domain picker, job panel, WRF runs selectable in the UI | S4, S7 |
| 11 | O3 | Opus | True volumetric clouds and rain | S4 |
| 12 | S9 | Sonnet | Docker socket proxy, tests, bundled Cesium, cleanup | S7 |
| 13 | O4 | Opus | Optional: 3 km nest, high-res geog, IFS as WRF seed | S7 |

Rows 5, 7, and 8 (S3, S5, S6) do not depend on the Opus steps, so they can run earlier or in parallel
with the Opus steps. After row 8 the GFS/IFS app deploys itself; WRF is ready for the server after row 12.

## Measured limits (fill in during O1 and S6)

- 6 h WRF run on the laptop (O1, 2026-11-15): 100×100×35 at 9 km over Delhi, 4 MPI ranks,
  GFS 00z seed. **14.5 min wall clock** (WPS + real.exe 11 s, wrf.exe 858 s). The first run on a
  machine adds about 4 min for Thompson lookup tables, which `run_wrf.sh` then caches.
  So roughly 2.4 min per forecast hour: a 24 h run is about 1 h, a 48 h run about 2 h.
- Disk used per run: **304 MB for 6 h** after cleanup (38 MB per hourly `wrfout`, 15 MB per 3-hourly
  `met_em`). About 1 GB per 24 h, as estimated. Shared, one-time: geog low-res 1.5 GB,
  Thompson table cache 370 MB, image 1.3 GB (compressed). GFS seed: about 5.5 MB per file.
- Server cores / RAM / free disk: _not recorded yet_

## Open questions

- ~~Which city or cities?~~ Delhi is the default (decided 2026-11-15). Lambert projection; low-res geog
  is fine at 9 km.
- Server specs (cores, RAM, free disk) and Portainer edition (Community or Business)?
- Which registry: GHCR, Docker Hub, or one you host yourself?
- Is the server the one behind `nimbus-server.wayhike.com`, and should WRF submission be reachable
  from the public internet or only from your own network?
- Is IFS as a WRF seed required? See O4; GFS is the only seed until that is tested.
