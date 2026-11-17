# Nimbus workplan: Sonnet tasks

Read [WORKPLAN.md](WORKPLAN.md) first for the goal, current state, machine constraints, and the
order these steps run in relative to [WORKPLAN-OPUS.md](WORKPLAN-OPUS.md).

These are well-scoped engineering tasks with known fixes. Do one step per session.
If a step turns into debugging WRF output or numerical correctness, stop and hand it to Opus.

## S1: get the existing app running locally

Needs: nothing. Unblocks: everything.

- [ ] Add the user to the docker group (`sudo usermod -aG docker $USER`, then log out and in).
- [ ] Create the backend venv, install requirements, run `scripts/download_gfs.py` once.
- [ ] `npm install` in `frontend/`, copy `.env.example` to `.env`, run both servers.
- [ ] Fix GFS cleanup: [download_gfs.py:17](backend/scripts/download_gfs.py:17) globs `data/*.grib2`
      but files live in `data/GFS/`, so old cycles are never deleted. On this disk that fills up in days.
- [ ] Untrack `backend/forecasts.db-shm` and `backend/forecasts.db-wal` (add `*.db-*` to `.gitignore`).
- [ ] Delete dead code: `frontend/scratch_clouds.py`, `frontend/src/lib/weather-config.ts`,
      `frontend/src/lib/grid-sample.ts` (leftovers from an earlier design, imported nowhere).
- [ ] Fix the README: no root `docker-compose.yml` exists, and the 2D wind streamlines it describes
      are not implemented.

Done when: the app loads in a browser against the local backend and a point profile returns real data.

## S2: serve gridded data properly

Needs: O2 (volume format and post-processors). The bug fixes at the end need only S1.

- [x] New endpoint, for example `GET /volume/{source}?bbox=…&time=…&vars=…`, serving the O2 format.
- [x] Cache processed volumes on disk per (source, cycle, hour, bbox). The grid route currently opens
      the GRIB file ten times per request with indexing disabled (`indexpath: ''`).
- [x] Add `GET /forecasts/{model}/times` returning the cycle and available valid times. The frontend
      timeline is hardcoded to "now + 25 h" ([index.tsx:132](frontend/src/routes/index.tsx:132)), and
      the backend silently clamps out-of-range hours to the last file, so the wrong hour can be shown.
- [x] Make `source` explicit. Any model name other than `gfs` is treated as IFS right now.
- [x] Downloads are not atomic and a cycle is chosen as soon as `f000` exists, so the API can pick a
      half-published cycle and 404 on later hours. Download to a temp name, and only switch cycles
      when the set is complete.
- [x] IFS: check a real file. The code looks for `prate`, `r2`, `tcc`, and `cape`; IFS open data is
      expected to expose precipitation as accumulated `tp`, humidity as 2 m dewpoint, and CAPE as
      `mucape`. If so, IFS currently shows zero rain, 50% humidity, and no clouds. Map the real names.
- [x] Fixes in the existing grid route ([forecasts.py:564](backend/routes/forecasts.py:564)):
  - [x] `t_atm` takes pressure level index 0 (1000 hPa), but the thunder proxy and README treat it as
    upper-air. Select 500 hPa by value.
  - [x] `calc_pod_lightning(... round(temp - 273.15, 1) ...)` runs before the `temp is not None` check
    and raises on a missing value, turning the whole response into a 500.
  - [x] `round(t_atm, 1) if t_atm else None` drops a legitimate 0.0 °C.
  - [x] `GET /forecasts/` checks for `gfs_latest.nc`, which nothing ever writes. It always returns `[]`.
  - [x] Lightning and rainbow scores are computed in a Python loop for every grid point on every request.
    Vectorize with numpy.

Done when: the volume endpoint returns GFS data for a bbox in well under a second on a warm cache,
and `/times` drives a correct timeline.

Done 2026-11-15 (Sonnet). Notes:

- `GET /volume/gfs?time=&bbox=` serves GFS only, and only inside `NIMBUS_VOLUME_BBOX` (default Delhi
  ±8°). It has no `vars` parameter (the format is one file per time and box). `source=wrf` is added
  in S7, when run directories are registered. A cold request takes about 4 s, a warm one about 4 ms.
  The box is snapped outward to the 0.25° grid before caching.
- `/times` lists `valid_times` and `volume_valid_times`. Out-of-range times now return 404 with the
  available range, instead of silently clamping to the last file. The grid and profile responses
  carry `init_time` and `valid_time`.
- A cycle is "complete" when a `.complete_<YYYYMMDDHH>` marker exists. The API prefers the newest
  complete cycle, and falls back to the newest partial one only if none is complete. GFS and IFS now
  download to `*.part` and rename. The scheduler still runs once a day, so a cycle that was still
  being published at 05:30 UTC stays incomplete until the next day's run and the older cycle keeps
  serving. Running GFS every 6 h would fix that but needs about 4× the disk (about 12 GB/day).
- IFS open data names: `2t`, `2d` (so RH is derived), `tprate` (rain rate), `mucape`, and `tcc` as a
  0–1 fraction. All are mapped now; the profile route had the same problems and is fixed too. It also
  uses real geopotential height `gh` for the sounding altitudes.
- The profile and grid routes turned every 404 into a 500 (`except Exception` caught the
  `HTTPException`). Fixed.
- PoD scores moved to `utils/pod.py` with vectorized versions, tested against the scalar ones.
- The IFS fix was checked on a 21-field subset of the 3 h step (byte-range download), not a full file.


## S3: frontend structure

Needs: S1. Do this before S4; it makes the 3D rewrite much easier.

- [x] Split [WeatherGlobe.tsx](frontend/src/components/WeatherGlobe.tsx) (1,460 lines) into a viewer
      shell plus one module per layer (clouds, wind, rain, heatmap, effects), each with
      `build / update / dispose`. Same for [index.tsx](frontend/src/routes/index.tsx) (1,183 lines):
      pull out the timeline, layer panel, and location panel. No behaviour change in this step.
- [x] Move data fetching to React Query. It is installed and its provider is mounted, but nothing
      uses it; both fetches are hand-written `useEffect`s. Cache per (model, time, bbox) and prefetch
      the next hours so timeline playback does not stall on a fresh read every 1.8 s.
- [x] Type the API responses. Forecast and profile data are `any` throughout (32 `any`s in the globe
      component), which is how invented fallbacks like `best.temp ?? best.t2m ?? 18.5` survive.
- [x] Show errors and empty states. Failures only reach `console.error` and the UI keeps showing
      defaults as if they were a forecast. Use the `sonner` toasts already in the project, and state
      the data's cycle and valid time on screen.
- [x] The tooltip position is written to React state every animation frame
      ([WeatherGlobe.tsx:1238](frontend/src/components/WeatherGlobe.tsx:1238)), re-rendering the whole
      component at 60 fps. Position it through a ref and a CSS transform.

Done when: `tsc --noEmit` and `eslint` pass, and the app behaves as before with the backend up and
shows a clear message with it down.

Done 2026-11-15 (Sonnet). Notes:

- `WeatherGlobe.tsx` is now a 400-line shell. Layers live in `components/globe/layers/` (clouds, wind,
  heatmap, rain, effects) as `{build, update, dispose}` objects sharing a `LayerContext`; the scene
  setup is `globe/scene.ts` and the tooltip is `globe/GlobeTooltip.tsx`. `routes/index.tsx` is about
  300 lines and composes `components/home/*` panels.
- Types are in `lib/api-types.ts`, fetching in `lib/api.ts` and React Query. Queries are keyed by
  (model, point, valid time) and the next two steps are prefetched. 4xx answers are not retried.
- The timeline now comes from `/forecasts/{model}/times` (`hooks/use-timeline.ts`), not "now + 25 h",
  so GFS shows hourly steps and IFS 3-hourly. Queries wait for it. The slider labels are generated
  from the steps.
- Errors show as persistent toasts that clear on recovery, and the data run and valid time are shown
  under the timeline. The panel no longer shows 12.4 km visibility or 0 for missing values ("--").
- The tooltip moves by writing a CSS transform through a ref; it re-renders only when its numbers
  change. Layers also rebuild when the forecast grid arrives, which the old effect did not do.
- Small behaviour changes: wind no longer replaces a true 0 m/s with the point's wind (the `|| u` bug),
  the nearest-grid-point fallback runs when the data changes instead of every frame, and the
  `navigate()` call that caused the one `tsc` error now names its route.
- Still open for S4: the invented defaults inside the globe's live values (68% cloud, 12.4 km), the
  random clouds, rain streaks and lightning, and the unused `forecastData`/`layer`/`windLevel`
  props on `WeatherMap2D`.
- `tsc --noEmit` and `eslint` pass (6 react-refresh warnings remain in the generated `ui/` files).
  Checked in the browser against the backend: 2D pin, profile panel, 3D globe, sheet pages, heatmap
  exclusivity, tooltip, and the server-down toast. The globe's imagery is dark here, so I could not
  judge how the layers look.


## S4: 3D view driven by data (first version)

Needs: S2, S3. Unblocks: O3.

- [x] Scene scale. For GFS/IFS direct, a ±0.45° box holds about four cells, so use a regional view
      (300–1000 km). For WRF, frame the camera to the domain bounds. Lift the
      `maximumZoomDistance = 10000` cap and add vertical exaggeration (10–20× is typical).
- [x] Request data by bbox. The 3D fetch at [index.tsx:235](frontend/src/routes/index.tsx:235) sends
      no bbox or zoom, which is why it gets the 8° grid.
- [x] Replace the random clouds (`buildClouds3D`) with stacked layers: one translucent textured
      rectangle per height level, alpha from cloud water. O3 upgrades this to a real volume later.
- [x] Rain: draw columns below cloud base from the rain field, instead of streaks scattered at
      random around the pin.
- [x] Wind: use all levels at their real heights. Four levels are already sent and three are ignored.
      Also `bilinearInterp(...) || u` replaces a true 0 m/s with the fallback. The arrows are 256
      Cesium entities with two `CallbackProperty`s each; move to a single primitive or particle layer.
- [x] Heatmaps: render the gridded field to a texture with a proper colormap, replacing the radial
      blobs with value badges per point. Add a colour legend with units.
- [x] Add a vertical cross-section or slice plane.
- [x] Remove invented defaults (68% cloud, 12.4 km visibility, 15% lightning) shown before data
      arrives. Label or remove the lightning and rainbow effects, which are illustrative.
- [x] 2D map ([WeatherMap2D.tsx](frontend/src/components/WeatherMap2D.tsx)): props for `forecastData`,
      `layer`, and `windLevel` are declared and ignored. Implement a scalar overlay, or drop the props.

Done when: every weather element in the 3D view comes from the volume endpoint and changes with the
timeline, with nothing random on screen.

Done 2026-11-15 (Sonnet). Notes:

- Imagery stays Sentinel-2 cloudless (EOX) and terrain is the ArcGIS provider. The Ion-hosted OSM
  buildings (and the Ion token use) are removed. Cesium still draws its own "Cesium ion" logo credit.
- Scene: the camera now ranges 1 km to 1500 km (default 400 km, log-scale zoom slider), with a
  vertical exaggeration slider (default ×8, 1–20) applied to terrain and to every layer's heights. The
  3D view fetches an 8° box around the pin, aligned to 2°, from `/volume/gfs`. Fog is off.
- Layers (all in `components/globe/layers/`), each from the volume only: clouds are one translucent
  sheet per level (opacity from cloud water + ice and cloud fraction); rain is one column per grid
  point from the highest rainy level to the model terrain; wind is one polyline primitive with arrows at
  0.5, 1.5, 3, 5.5, 9 and 12 km; slice is a vertical curtain through the pin (west–east or south–north).
  Heatmaps are coloured textures of the surface field (volume, or the bbox grid response for IFS and
  hours without a volume) with ramps in `lib/colormap.ts`, shared with the legend, which now has
  units. The wind legend was mislabelled km/h; it is m/s.
- Where there is no volume (IFS, an hour without one, or outside `NIMBUS_VOLUME_BBOX`) a notice says
  so and only the surface heatmap is drawn.
- Removed: random clouds, rain streaks, the 68% / 12.4 km / 15% defaults, the nearest-grid fallback and
  the radial-blob heatmaps. The tooltip shows "--" for values the forecast lacks. Bolts and rainbow
  are kept but labelled as illustrations.
  **Superseded 2026-11-15:** lightning and the rainbow are core features and are now drawn from the
  volume, with scores for WRF too. See "Product requirements" in [WORKPLAN.md](WORKPLAN.md).
- `WeatherMap2D` lost its unused props. The wind legend and ramps no longer disagree with the data.
- Checked on real data: the layer builders against a cached volume (arrow heights, slice cells around the
  cloudiest column, ramps), and in the browser: volume fetch, cloud sheets, wind arrows, legend, slice
  toggle. Not checked: a rainy scene (the test hour was dry, so rain columns drew nothing) and a
  phone. There is no frontend test runner (vitest could not be installed offline), so the layer maths
  has no committed tests; S9 should add vitest.
- Open: volume files exist only for hours with a `gfsvol_*` file, so the scene needs the full
  `download_gfs.py` run for a timeline longer than one step.


## S5: security fixes before the first deploy

Needs: S1. Must be done before S6, since every push will go live.

- [x] `WRF_RUN_PASSWORD` defaults to a value committed in the compose file and `.env.example`.
      Remove the default and fail startup if it is unset.
- [x] Cancel takes the password as a query parameter, which lands in access logs. Use a header.
- [x] CORS is `allow_origin_regex=".*"` with credentials, which makes the `origins` list in
      [main.py](backend/main.py) dead code. Use the list.
- [x] The rate limiter trusts `X-Forwarded-For` from any client and never evicts old IPs.

Done 2026-11-15 (Sonnet). Notes:

- `utils/security.py` holds the password check, CORS list, client-IP logic and limiter. The server
  refuses to start (in the lifespan, before the scheduler) if `WRF_RUN_PASSWORD` is unset, under
  12 characters, or the old default. The compose file now fails with a message instead of defaulting.
  **`supersecret_wrf_run_123` is in git history: if any server ran with the default, change its password.**
- Both `POST /wrf/submit` and `POST /wrf/jobs/{id}/cancel` take the password in an `X-WRF-Password`
  header (the body `password` field is gone). The frontend does not call them yet, so S8 should send the
  header. Comparison is constant-time and five wrong attempts per address in ten minutes return 429.
- CORS uses `allow_origins` from `ALLOWED_ORIGINS` plus localhost/Capacitor/`null`; no wildcard is
  accepted, credentials are off, and only GET/POST/OPTIONS and the two needed headers are allowed. The LAN
  addresses moved out of the code into `.env.example` and the compose default.
- The rate limiter ignores `X-Forwarded-For` unless the direct peer is in `TRUSTED_PROXIES`, then takes
  the right-most entry that is not itself trusted. It drops expired addresses and caps tracking at
  10,000. **For S6: behind Portainer's reverse proxy, set `TRUSTED_PROXIES` to the proxy's address or
  network, or every client shares one bucket (100 requests a minute for everybody).**
- `GET /wrf/jobs` and `/wrf/jobs/{id}` are still unauthenticated; S9 can decide whether that matters.
- Tests: `backend/tests/test_security.py` (16 tests). All 63 backend tests pass.


## S6: deploy to the Portainer server (push image → auto-run)

Needs: S5. Target flow: push to `main` → CI builds and pushes images to a registry → the server
pulls the new image and restarts the stack with no manual step.

Images and registry:

- [ ] Pick a registry the server can pull from (GHCR is the easy default with GitHub Actions). If the
      images are private, add the registry credentials in Portainer under Registries.
- [ ] CI workflow that runs `tsc --noEmit` and `eslint`, then builds and pushes `nimbus-backend` and
      `nimbus-frontend`, tagged with both `latest` and the git SHA (the SHA tag makes rollback possible).
- [ ] Frontend image: `VITE_API_URL` is baked in at build time, so pass it as a build arg in CI.
      Also add an nginx config with `try_files $uri /index.html`; the stock config 404s on a refresh
      of `/settings` or any other client-side route.
- [ ] WRF does not go into the backend image. The orchestrator launches `ncar/iwrf` as a sibling
      container, pulling the pinned tag if it is missing.

One stack for Portainer:

- [ ] Add a root `docker-compose.yml` (or `deploy/stack.yml`) that uses `image:` references, not
      `build:`. Keep the two existing compose files for local development.
- [ ] Use named volumes or fixed host paths for: forecast data, the SQLite DB, WRF run directories,
      and the geog dataset. Geog is downloaded once on the server and mounted read-only.
- [ ] All settings come from stack environment variables set in Portainer (`WRF_RUN_PASSWORD`,
      `ALLOWED_ORIGINS`, `HOST_DATA_DIR`, i-WRF image tag, core and memory limits). No secrets in the repo.
- [ ] Keep the healthcheck and `restart: unless-stopped`, and add a healthcheck for the frontend.

Auto-update, pick one:

- [ ] **Option A, Portainer webhook (preferred):** deploy the stack from this git repo, enable its
      webhook with "re-pull image", and have the last CI step `curl` the webhook URL (stored as a CI
      secret). Check which webhook types the Portainer edition offers first; some are Business Edition only.
- [ ] **Option B, Watchtower:** run Watchtower in the stack, scoped by label to the two Nimbus
      containers, polling the registry. Exclude the i-WRF image so a run is never replaced mid-flight.

Also:

- [ ] The backend's first start on an empty volume triggers a full GFS and IFS download. Make sure
      the volume persists so it does not repeat on every deploy.
- [ ] Record the server's cores, RAM, and free disk in WORKPLAN.md.

Done when: a commit to `main` shows up on the server without touching Portainer by hand.

**Skipped 2026-11-15 by decision**: the user deploys to Portainer by hand, so the CI workflow, registry,
and webhook/Watchtower auto-update were not built. What exists for a manual deploy: the backend compose
file now has the settings the stack needs (`WRF_RUN_PASSWORD` required, `TRUSTED_PROXIES`, `HOST_DATA_DIR`,
`WRF_*`) and the Docker socket proxy (see S9). Still open if they want it later: a root stack file with
`image:` references, an nginx `try_files` fallback for the frontend image, and `VITE_API_URL` as a build arg.


## S7: real orchestrator

Needs: O1 (working `run_wrf.sh` and namelists). Unblocks: S8, O4.

File: [orchestrator.py](backend/wrf/orchestrator.py), routes in [wrf.py](backend/routes/wrf.py).

- [x] Replace the simulated command with `run_wrf.sh` from O1. Mount run dir, geog (read-only), and
      GRIB input. Pass `shm_size`, `nano_cpus`/`mem_limit`, and the pinned image tag, all from
      environment variables so the laptop and server can differ without code changes.
- [x] Drop the `wps_geog` named volume as currently declared. Nothing populates it.
- [x] Stage inputs before launch: confirm GRIB files cover `start_time`–`end_time` and fail the job
      with a clear message if they do not.
- [x] Sibling-container mounts: the orchestrator passes paths to the Docker daemon, which resolves
      them on the host, not inside the backend container. `HOST_DATA_DIR` is never set in
      [docker-compose.yml](backend/docker-compose.yml). Either set it in the stack, or mount the same
      named volumes by name into the i-WRF container (cleaner under Portainer).
- [x] Progress: tail `rsl.error.0000`, parse `Timing for main: time <date>` lines, write `progress`.
      Add `GET /wrf/jobs/{id}/logs`.
- [x] Output: with `frames_per_outfile = 1` WRF writes one file per hour, but `output_path` stores a
      single filename. Store the run directory and list `wrfout_d0*` files.
- [x] After a run completes, run the O2 WRF post-processor so the volume endpoint can serve it.
- [x] Cancel bug: killing the container makes `container.wait()` return non-zero, and the worker then
      overwrites `CANCELLED` with `FAILED`. Re-read status before writing.
- [x] Containers leak when `run`/`wait` raises. Remove in a `finally`.
- [x] Restart recovery, required because every deploy restarts the backend: the queue is an
      in-memory list. On startup, re-attach to a still-running i-WRF container by its stored
      `container_id` or mark the run failed, and re-queue `QUEUED` rows.
- [x] Domains: `WrfRuns.domain_id` is a foreign key to `wrf_domains`, but nothing creates domain rows
      (SQLite just doesn't enforce it). Either add `/wrf/domains` CRUD or store the domain on the run.
- [x] Validate requests: cap `e_we × e_sn`, duration, and grid spacing to the limits recorded in O1.
- [x] Delete old run directories (keep the last N).

Done when: `POST /wrf/submit` produces a completed run whose fields are served by the volume
endpoint, and a backend restart mid-run does not lose the job.

Done 2026-11-15 (Sonnet). **Not run against a real Docker daemon**: this user cannot reach
`/var/run/docker.sock`, so the container launch, `images.pull`, `kill` and re-attach calls are tested
against a fake Docker client only (`tests/test_wrf_orchestrator.py`). The first real submit on a
machine with Docker is the real test; run it with a 6 h Delhi domain and watch `GET /wrf/jobs/<id>/logs`.
Notes:

- Code: `wrf/orchestrator.py` (queue, worker, launch, follow, finish, cancel, recovery, cleanup),
  `wrf/settings.py` (env settings), `wrf/validation.py` (limits and the run-time estimate),
  `wrf/staging.py`, `wrf/progress.py`, `database/migrate.py`. Settings are listed in `.env.example`.
- The data directory is mounted whole at `/data` in the WRF container, so there is no separate geog
  mount and no `wps_geog` volume; the geog path in `namelist.wps` is `/data/geog/WPS_GEOG_LOW_RES/`.
  Set `HOST_DATA_DIR` (host path or volume name) when the backend runs in a container.
- Limits (from the O1 measurement): 24 h, 30–200 points a side, at most 22,500 points, 3–27 km
  spacing, start on a GFS cycle no older than 9 days, GFS seed only, five queued or running jobs.
- The run request keeps its domain geometry inline; a `wrf_domains` row is created for each run so the
  foreign key holds (`GET /wrf/domains`). `domain_id` is optional.
- `output_path` now holds the run directory; the wrfout files are in `<run>/output/`. Volumes are in
  `data/wrf_volumes/<id>/`. New columns are added to existing databases by `database/migrate.py`.
- New routes: `GET /wrf/limits`, `/wrf/estimate`, `/wrf/domains`, `/wrf/runs` (completed runs with
  times and extent), `/wrf/jobs/{id}/logs`, and `GET /volume/wrf?run_id=&time=`.
- The WRF volume is regular in the Lambert grid, not in lat/lon. S8 must place columns by the `lat` /
  `lon` fields (cloud and heatmap rectangles can use the bounding box as an approximation; about 2° of
  rotation at Delhi).
- 105 backend tests pass (`tests/test_wrf_*.py` are new; `tests/conftest.py` resets rate limits).


## S8: WRF in the UI

Needs: S4, S7.

- [x] Domain picker on the 2D map: draw or drag a box around the city, choose grid spacing, show the
      resulting grid size and an estimated run time.
- [x] Submit form and a jobs panel (status, progress bar, log tail, cancel).
- [x] Add completed WRF runs to the model selector next to GFS/IFS. Selecting one sets the timeline
      to the run's times and frames the 3D camera on its domain.
- [x] Show the domain outline in the 3D view.

Done 2026-11-15 (Sonnet). Checked in the browser against the backend with a stand-in completed run built
from the test fixtures (no real WRF run exists on this machine, and no Docker access), and with a real
submit that was then cancelled. Notes:

- A "WRF" button in the header opens a side panel with two tabs. **New run**: label, centre, GFS cycle
  (the cycles from the last 8 days that are already published), length, grid spacing, points per side,
  physics, and a summary line with the grid size, extent and the backend's run-time estimate. The yellow
  box on the 2D map follows the form; click the map or drag its handle to move it. **Runs**: every job
  with status, a progress bar, the first lines of an error, a log tail (polls while active), Cancel,
  and "Open in 3D" for completed ones. The password is typed once per tab (sessionStorage) and sent in
  the `X-WRF-Password` header.
- Completed runs appear in the model selector after GFS and IFS. Selecting one (or "Open in 3D") sets the
  timeline to the run's valid times, moves the pin to the domain centre and fits the camera
  (`frame` prop on `WeatherGlobe`). The 3D view draws a yellow wireframe box around the domain
  (`globe/layers/domain.ts`) and takes wind arrows and rain columns from the volume's own lat/lon fields.
- A WRF run has no `/profile` endpoint, so the pinned-point panel and tooltip are read from the volume
  column (`lib/profile-from-volume.ts`): surface values and a sounding by height. Lightning and rainbow
  scores, CAPE and visibility are shown as "--" or explained, not invented.
- Clouds and the heatmap texture still use the domain's bounding box, so they are rotated about 2° at
  Delhi relative to the true Lambert grid. The O3 volumetric layer handles projected grids properly.
- The Runs list polls every 5 s while a job is active, otherwise every 30 s.
- Not verified: a real container run end to end, the panel on a phone, and the 3D picture of a real
  (not fixture) WRF run.


## S9: remaining hardening and cleanup

Needs: S7. Do before enabling WRF on the public server.

- [x] The backend container mounts `/var/run/docker.sock`, which is root on the host for anyone who
      compromises the API. Put a socket proxy (for example `tecnativa/docker-socket-proxy`, limited to
      container create/start/stop/logs and image pull) between the backend and the daemon, and keep
      the WRF routes off the public hostname if possible.
- [x] Tests: namelist generation (golden files), the grid endpoints against one small GRIB fixture.
- [x] Bundle Cesium and the Leaflet CSS instead of loading them from CDNs at runtime. The APK
      shows no map without internet access to those CDNs.
- [x] PWA manifest: icons point to `../icons/`, outside `public/` and not shipped; they are declared
      `image/png` but are WebP; `name`, `start_url`, and `display` are missing.
- [ ] 44 of the generated `components/ui/*` files are imported nowhere. Delete them along with their
      Radix dependencies (and `recharts`, `react-hook-form`, `zod`, `react-leaflet` if also unused).
- [ ] `/settings` only redirects to `/?settings=true`. Keep one of the two.
- [x] Android: cleartext traffic is allowed globally, user-installed CAs are trusted, and
      `allowNavigation` is `*`. Restrict to the server's HTTPS host for a build handed to anyone else.


## S10: lightning and rainbow you can see

Needs: S4. Unblocks: O5. Read "Product requirements" in [WORKPLAN.md](WORKPLAN.md) first.

The owner's direction (2026-11-15): these two must be **visual**. When the score (PoD) is good, show
somewhat random lightning strokes across the region and a rainbow that looks like a rainbow. The
score decides *whether* and *how much*; it does not have to decide exactly *where*. The owner liked
the lightning as it was before the 2026-11-15 rewrite and has not seen the rewrite.

State of the code: the working tree has an uncommitted rewrite of
[effects.ts](frontend/src/components/globe/layers/effects.ts) that draws at most 16 bolts at
computed columns and a small, physically sized bow (about 35 px wide at the default zoom). That
rendering is what this step replaces. The old lightning is in git:
`git show c49b061:frontend/src/components/globe/layers/effects.ts`. Keep
[phenomena.ts](frontend/src/lib/phenomena.ts) and [sun.ts](frontend/src/lib/sun.ts): they supply the
scores (including for WRF runs) and the sun direction.

Lightning:

- [x] Bring back the old look and feel from `c49b061`: jagged cloud-to-ground strokes scattered at
      random, pale blue, flashing briefly with random brightness. Show it to the owner next to the
      current version before deleting either.
- [x] Trigger on a good score, not on exact columns. Use the per-column lightning score from
      `phenomena.ts` (or the pin's score where there is no volume). Where the score is 40% or more,
      scatter strokes at random inside that area; more strokes and faster flashing as the score
      rises (about 6 strokes at 40%, 20 or more at 80%).
- [x] Re-roll positions every few seconds so strokes move around the stormy area instead of
      repeating at fixed spots.
- [x] Scale strokes to the scene: start at the cloud layer above the spot (or 3–5 km if there is
      none), end at the terrain, heights multiplied by the vertical exaggeration, sideways wander
      scaled with the stroke so it is visible at the default 400 km view.
- [x] Keep the "3D Bolts" button: on forces strokes around the pin even with a low score, off
      hides them. Reset the override when the pin or the time changes, so hiding once does not
      hide every later storm.
- [x] One draw path for all strokes (one primitive with per-stroke flash), not hundreds of
      entities with callbacks.

Rainbow (first version):

- [x] Show it when the pin's rainbow score is 40% or more (sun between 0° and 42°, rain, broken
      cloud), and on the "3D Rainbow" button.
- [x] Make it large and obvious, and make it a **semicircle** (owner's choice, 2026-11-15: "that's
      what people expect"): an arch standing on the ground in the direction opposite the sun, sized
      to the view (about a third of the camera range across, re-sized when the camera zooms), not
      to the true distance of the rain. Never a full ring, at any zoom.
- [x] Make it look like a rainbow: smooth red-to-violet gradient with red outside, soft edges,
      fading toward the ground, a fainter secondary bow outside it, and a slightly brighter sky
      inside the arc. No hard-edged lines.
- [x] Do not stretch it with the vertical exaggeration (it must stay circular).

Quality bar (owner, 2026-11-15): more realism is welcome for both effects, but **neither may look
worse than the version at commit `c49b061`**. That commit is the baseline. Capture screenshots or a
short recording of it first (same pin, time, zoom and a forced-on effect), compare each change
against them, and keep the baseline rendering if a change does not clearly beat it.

Shared:

- [x] Replace the two status lines in the pin tooltip with one short line each that says why the
      effect is on ("storm score 62%", "rain opposite a low sun"). No disclaimers.
- [x] Vitest: stroke count versus score, strokes stay inside the scored area, arc direction equals
      the antisolar azimuth.

Done when: with a stormy volume loaded, strokes flicker across the stormy area in the default view
without touching any control; with a qualifying sun and rain, a rainbow is the first thing you
notice; and the owner has seen both and approved them. Test with a synthetic storm (the cached
Delhi November data is dry and will show nothing on its own).

Progress 2026-11-15 (Sonnet), S10 built, **owner approval still open**:

- Open the app with `?fx=new` (default), `?fx=classic` (the lightning and rainbow exactly as committed
  in c49b061, kept in `layers/effects-classic.ts`) or `?fx=rewrite` (the physically sized rewrite, still in
  `layers/effects.ts`) to compare the three. Nothing was deleted: the owner has to look at them side by
  side first. In dev, `?storm=85` pretends the pin scores 85 % so strokes show without a real storm.
- Lightning (`layers/storm.ts`, rules in `lib/storm.ts`): from a 40 % score, 6 strokes, rising to 20 at
  80 %; flashes every 3.5 s at 40 % down to 1 s at 100 %, bright or dim at random, pale blue, with a soft
  halo and one or two branches per stroke. Strokes are scattered over every forecast column that scores
  40 % or more (`stormCells` in `phenomena.ts`), weighted toward the highest scores, and re-rolled every
  4 s. Without a storm map, or when "3D Bolts" is pressed, they are scattered around the pin over about
  the width of the view. One primitive, flash by a per-stroke colour update each frame.
- Rainbow (`layers/arch.ts`, geometry in `lib/arch.ts`): a semicircle (180°, never a ring) standing on
  the ground toward the antisolar azimuth, about a third of the camera range across and re-sized when
  the camera zooms, red outside to violet inside, soft edges, fading feet, a fainter secondary bow,
  and a brighter sky inside. Not stretched by the vertical exaggeration.
- Buttons: a press now resets when the pin or the time changes. The tooltip says why each effect is on
  ("storm score 85%", "rain opposite a low sun (12°)") with no disclaimer.
- Tests: 24 new in `lib/storm.test.ts` and `lib/arch.test.ts` (stroke count vs score, strokes stay
  inside the scored area and 3 km tall, arc direction equals the antisolar azimuth, semicircle,
  colours). Checked in the browser with a forced storm and a forced rainbow: both draw.
- Found and fixed on the way: the Cesium npm swap broke the heatmap (`SingleTileImageryProvider` needs
  an explicit tile size since 1.121) and crashed viewer start-up; fixed in `layers/heatmap.ts`.
- This commit also includes the earlier uncommitted rewrite that S10 builds on (`phenomena.ts`, `sun.ts`,
  the `effects.ts` rewrite, the tooltip and the profile-from-volume scores), because the new layers need
  its types and scores and could not be committed without it.
- Not done: the baseline screenshots next to the new look, and the owner's decision. Also still to
  judge: stroke and arch sizes at the restored 6 km default camera (they were tuned in that view only),
  and a real storm (no stormy volume is cached).


Progress 2026-11-15 (Sonnet), partly done:

- Done: Docker socket proxy in `backend/docker-compose.yml` (**not run against a daemon**; the
  `POST`/`DELETE` filter needs a first-deploy check, see `backend/wrf/README.md`); golden namelist tests
  (the O1 run's namelists) and grid/profile endpoint tests on a real GFS fixture; frontend vitest suite
  (40 tests, `npm test`) with real GFS and WRF volume fixtures, which found and fixed a duplicate point
  in `gridOutline`; Leaflet CSS bundled (the CDN link is gone); PWA manifest fixed (icons now in
  `public/icons`, real PNGs, `name`, `start_url`, `display`); Android release builds are HTTPS-only with
  system CAs only and WebView debugging off, debug builds keep cleartext and user CAs
  (`CAP_RELEASE=1` also restricts navigation, see README); OSM buildings are back via the Ion token.
- **Held on purpose**: deleting the unused `components/ui/*` files and their dependencies, and removing
  the `/settings` route. The user wants the menus left as they are until they say what to change, so
  nothing was removed or restructured.
- Done later the same day: Cesium is bundled from npm (`cesium@1.121.1`, the version the CDN loader pointed
  at). `src/lib/cesium-loader.ts` now does a dynamic `import("cesium")` and still returns the namespace
  (also set on `window.Cesium`). Workers, textures and widget images are copied to `public/cesium` by
  `scripts/copy-cesium.mjs` (runs on install, dev and build; the folder is gitignored). Three npm
  `overrides` are needed to keep a consistent set: `@cesium/engine` 11.0.0, `@cesium/widgets` 8.0.0 and
  `@zip.js/zip.js` 2.7.73, because newer releases of those break Cesium 1.121 at build time. Vite
  needs `optimizeDeps.include: ["cesium"]` or the dev server serves a stale pre-bundle after an install
  ("504 Outdated Optimize Dep"). Checked in the browser: the globe renders, 32 local `/cesium/` assets
  load, and the only external Cesium traffic is Ion for the OSM buildings. The build is about 5 MB of
  JavaScript plus 7 MB of assets larger, which also goes into the APK.
- Held, as above: UI deletion and the `/settings` route. Google Fonts are also still loaded from the network (system fonts are the fallback).


---

# Phase 2 (owner approved 2026-11-17): run options, multiple runs, status

Shared order with Opus (see WORKPLAN-OPUS.md, phase 2). Run by subagents. Do NOT commit; Opus
reviews and commits. Backend tests: `cd backend && env/bin/python -m pytest -q`. Frontend:
`cd frontend && npx tsc --noEmit -p . && npx eslint src && npx vitest run`.

## S11: wait for and verify every input file before WRF starts (backend)

- [x] Before the container starts, every input hour the run needs (start, then each 3 h boundary
      to the end) is on disk. If NOMADS has not published the later hours yet, the run waits
      ("waiting for input" in the run log), re-checking every 10 min, up to WRF_INPUT_WAIT_H (6 h);
      then it fails with a message naming the missing hours. Cancelling while waiting works.
- [x] Each file is checked: starts with `GRIB`, ends with `7777`, and its grid covers the domain
      plus margin (eccodes). A bad file is deleted and fetched again once.
- [x] Every step is written to the run log (orchestrator `_log`).

## S12: projection choice (backend)

- [x] `projection`: `auto` (today's latitude rule), `lambert`, `mercator`, `polar`, on the submit
      request, the daily location, stored in the run config and returned by the API.
- [x] Namelist uses it; validation refuses Mercator beyond |lat| 60 and polar within |lat| 30, with
      the reason. Tests for each.

## S13: run name, length, seed field, daily options (backend)

- [x] `name` (max 80 chars) on submit; stored (DB column via database/migrate.py), in the API and in
      the run log's first line. Daily runs: automatic name "Daily · <lat> <lon> · <date>".
- [x] Run length: `hours` chosen per run (3 h steps, up to WRF_MAX_HOURS). The daily location also
      stores `hours`, `projection`, `seed_model` (gfs only until Opus lands IFS; validation keeps
      refusing ifs for now) and `name_prefix` optional.
- [x] `GET /status` (public, read-only): GFS listener (cycle being fetched, hours on disk / 49,
      complete, cycle being served, last and next check), IFS (latest cycle, files), terrain data
      (ready, missing parts), WRF (queue: active/queued runs with progress, last finished run).

## S14: app and website (frontend), after S11-S13

- [x] WRF panel, New run and Daily tabs: name, hours, projection, seed (IFS disabled with "coming"
      until the API accepts it).
- [x] Runs list: name, area, times, seed, projection, resolution, status, "View in 3D" (camera to it).
- [x] Source picker lists runs by name. Auto at a pin: finest covering run, then newest (daily or
      not); same rule in /forecasts/point (backend routes/point.py), badges show the run name.
- [x] 2D map: outlines of completed runs' areas.
- [x] "Server status" view (WRF panel tab or Settings → Tools): data from GET /status, refreshing
      every 30 s.
- [x] Phone-size check of every new view.

## S15: APK and commit (after Opus review)

## S16: the selected source drives pin, forecast and 3D; expired runs deleted (owner, 2026-11-17)

- [x] Source dropdown: "Auto" (default: best covering WRF run, else GFS — today's rule), "GFS",
      "IFS", and each valid (not expired) completed WRF run by name. The choice drives the 3D
      view, the pin details and the forecast screen, from the nearest grid points of that source.
- [x] /forecasts/point?source=auto|gfs|ifs|wrf:<id>: GFS from point cubes, IFS from point cubes
      built from data/IFS files (3-hourly), a WRF run from its volumes only. Labels per hour.
- [x] Expired runs: a completed run whose end_time is in the past has its run dir and volumes
      deleted (status EXPIRED); failed/cancelled runs' files deleted at once. Scheduler job.

## S18: guided "New run" flow on target spacing, 3-level display (owner, 2026-11-17)

- [x] New run as a guided flow (Where / How detailed / When / More options / Summary + Start),
      built on GET /wrf/plan and /wrf/limits target_dx_m; map shows every level as nested boxes.
- [x] Daily tab: summary card + "Change" opening the same flow (target spacing/size included).
- [x] Runs list: "Run again" and "Make this daily"; levels shown (e.g. 18 → 6 → 2 km).
- [x] 3D, pin and forecast use the finest level covering the pin (d03 > d02 > d01).
