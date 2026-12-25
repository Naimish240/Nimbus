# WRF runs

A WPS + WRF run in the `ncar/iwrf:20241203` image, seeded from GFS 0.25°. Every run has two
domains: the parent (default 100 × 100 at 6 km, 600 km across, centred on New Delhi, 28.61° N
77.21° E) and an always-on nest of about 2 km over its centre (61 × 61 at 2 km, 120 km across;
owner's request, 2026-11-15). The nest ratio is 3 for a 6 km parent, 5 for 9 or 12 km
(`nest_layout` in `namelist_generator.py`); `--no-nest` gives a single domain.

| File | What it does |
| :--- | :--- |
| `../scripts/download_gfs_wrf.py` | Downloads GFS with all levels and variables over a subregion (domain + 5°) into `data/wrf_input/<YYYYMMDD>_<HH>z/` |
| `namelist_generator.py` | Builds `namelist.wps` / `namelist.input` from a config dict |
| `prepare_run.py` | Creates a run directory: both namelists plus a copy of `run_wrf.sh` |
| `run_wrf.sh` | Runs inside the container: geogrid, ungrib, metgrid, real, wrf. Fails fast with the log tail |
| `check_wrfout.py` | Physical-range checks on the output |

## One-time setup

On a server nothing needs doing by hand: on first start the backend downloads the terrain data
below in the background (`wrf/geog.py`, about 365 MB, 4 GB unpacked), and a WRF run waits for it
if it is still missing. `WRF_GEOG_AUTO=0` turns that off. By hand, on a laptop:

```bash
docker pull ncar/iwrf:20241203
mkdir -p data/geog data/wrf_cache
curl -L https://www2.mmm.ucar.edu/wrf/src/wps_files/geog_low_res_mandatory.tar.gz | tar -xz -C data/geog
```

The low-res geog unpacks to `data/geog/WPS_GEOG_LOW_RES` (1.5 GB). For the 2 km nest add the
30-arc-second terrain and MODIS land use into the same folder (about 2 GB more):

```bash
cd data/geog
curl -L -C - -o topo.tar.bz2 https://www2.mmm.ucar.edu/wrf/src/wps_files/topo_gmted2010_30s.tar.bz2
curl -L -C - -o lu.tar.bz2 https://www2.mmm.ucar.edu/wrf/src/wps_files/modis_landuse_20class_30s_with_lakes.tar.bz2
tar -xjf topo.tar.bz2 -C WPS_GEOG_LOW_RES && tar -xjf lu.tar.bz2 -C WPS_GEOG_LOW_RES && rm topo.tar.bz2 lu.tar.bz2
```

When both folders are present, runs use `geog_data_res = 'gmted2010_30s+modis_30s_lake+lowres'`
(high-res terrain and land use, low-res for the rest); otherwise `'lowres'`.

## A run, by hand (from `backend/`)

```bash
python scripts/download_gfs_wrf.py --hours 6
python -m wrf.prepare_run --input data/wrf_input/20261115_00z --hours 6 --out data/wrf_runs/test
docker run --rm --user "$(id -u):$(id -g)" --shm-size 4G \
  -v "$PWD/data/wrf_runs/test:/wrf_run" \
  -v "$PWD/data/geog:/home/wrfuser/terrestrial_data:ro" \
  -v "$PWD/data/wrf_input/20261115_00z:/input:ro" \
  -v "$PWD/data/wrf_cache:/wrf_cache" \
  ncar/iwrf:20241203 /bin/bash /wrf_run/run_wrf.sh
env/bin/python -m wrf.check_wrfout data/wrf_runs/test/output
```

Output lands in `<run>/output/`: one `wrfout_d01_*` (parent) and one `wrfout_d02_*` (nest) per hour, `rsl.out.0000`, the final
`namelist.input`, and `summary.txt` (wall time, file count, disk use). The script prints
`STAGE <name> start|done <seconds>` lines that the orchestrator can parse for progress.

## Things that differ from what the docs suggest

- The `20241203` image runs as **root**, not `wrfuser` (uid 5000). Running it with
  `--user $(id -u):$(id -g)` works and keeps the output owned by you.
- Mount the run directory at `/wrf_run`, not `/run`; `/run` is a system directory in the container.
- `num_metgrid_levels` (34 for GFS 0.25°), `num_metgrid_soil_levels` (4) and `num_land_cat` (21)
  are filled in by `run_wrf.sh` from the `met_em` header, so other seeds work without code changes.
- Thompson microphysics computes ~370 MB of lookup tables on first use (~4 min on 4 cores).
  `run_wrf.sh` stores them in `/wrf_cache` and links them on later runs. Without that mount
  every run pays the 4 minutes again.

## Namelist choices

- Projection by latitude: Mercator below 15°, Lambert (tangent at the centre) up to 70°, polar above.
- Output every 15 minutes; `WRF_OUTPUT_MINUTES` can be 15, 30 or 60. Disk use and post-processing
  scale with the number of output times.
- `time_step` is the largest step up to `5 × dx[km]` that divides the output interval (45 s at 9 km;
  120 s, not 135 s, at 27 km), so files land exactly on :00, :15, :30 and :45. `radt = dx[km]` minutes.
- Physics presets `CONUS` (default) and `tropical` are written out scheme by scheme; WRF's own
  `physics_suite` is not used. `cu_physics` is forced to 0 below 4 km.
- `do_radar_ref = 1`, so output carries `REFL_10CM`.
- `w_damping = 1` and `diff_opt = 1`: the Himalaya sits in the north of a Delhi domain.

## Measured (laptop, 4 cores, 6 h forecast, GFS 2026-11-15 00z)

See the "Measured limits" section of `WORKPLAN.md` at the repo root.

Fixtures for post-processing tests are kept outside git (they are 88 MB) in
`data/fixtures/wrf/o1_delhi_20261115_00z/`: `wrfout` for 03z and 04z, the 03z `met_em`, and the namelists.

## Through the API (S7)

`POST /wrf/submit` (header `X-WRF-Password`) validates the request against the limits in
`wrf/validation.py`, stores it, and queues it. One worker runs jobs one at a time:

1. write the run directory (`data/wrf_runs/<id>/`: namelists and `run_wrf.sh`);
2. stage GFS input into `<run>/input/` (missing hours are downloaded from NOMADS for the domain plus 5°);
3. start a sibling `ncar/iwrf` container with `data/` mounted at `/data` (`HOST_DATA_DIR` says where
   `data/` is on the Docker host), the geog data at `/data/geog/WPS_GEOG_LOW_RES/`;
4. follow `run.log` and `rsl.out.0000` for progress (`GET /wrf/jobs/<id>`, `/wrf/jobs/<id>/logs`);
5. turn the `wrfout_d01_*` files into volumes in `data/wrf_volumes/<id>/` and the nest's
   `wrfout_d02_*` into `data/wrf_volumes/<id>/d02/`, served by
   `GET /volume/wrf?run_id=<id>&time=<ISO>&domain=d01|d02` and listed by `GET /wrf/runs` (a run
   with a nest has a `nest` entry with its bbox). The 3D view draws the nest inside the parent:
   2 km detail in the local sky, the parent out to the horizon.

Restarting the backend is safe: `recover_jobs()` re-attaches to a container that is still running,
fails a run whose container is gone, and re-queues jobs that had not started. The newest
`WRF_KEEP_RUNS` finished runs keep their files; older ones are deleted and shown as `EXPIRED`.

## The daily run, and the forecast at any place

The server runs one forecast a day for one standing location (`wrf/daily.py`):

- the location is set with `POST /wrf/daily/location` (header `X-WRF-Password`, checked against
  `WRF_RUN_PASSWORD` in `backend/.env`, read on each request) and kept in `data/wrf_daily.json`
  until a new one is sent, or until `POST /wrf/daily/stop` (same header) turns the daily run off;
- at 04:45 UTC (and at startup, if the day's run is missing) a run is queued from that day's
  **00Z** GFS cycle for **30 h** (`WRF_DAILY_HOURS`, capped by `WRF_MAX_HOURS`): 18 km,
  6 km and 2 km grids over the location;
- once it completes, the GFS seeds of earlier daily runs are deleted.

Every other place, for every user, is GFS: the 3D view fetches the GFS volume for any box
(`routes/volume.py`), and `GET /forecasts/point?lat=&lon=` gives the forecast at a pin (hourly, plus
every output time of a covering WRF run), each time from the best model covering it: the daily run's 2 km nest, then its 6 km parent, then
GFS interpolated from the four nearest 0.25° points (`routes/point.py`). GFS points are read from
per-hour float16 "point cubes" (`utils/point_cube.py`, ~16 MB each), built when an hour is
downloaded, so a series is ~50 small reads instead of 49 GRIB scans.

## Sky events for notifications

When a run completes, `wrf/sky_events.py` scores every column of every domain at every output time for
rainbows, lightning, sunrises and sunsets (0-100) and stores the result beside the volumes
(`sky_scores.npz`). `GET /alerts` turns the scores into events and computes nothing itself:

- `GET /alerts?lat=28.6&lon=77.2`: upcoming events at a place: `type`, `score`, `level`, `start`,
  `peak`, `end` (UTC), the direction to look, and a `title` and `body` for a notification.
  `covered` is false where no current run reaches.
- `GET /alerts`: the same per run, for its whole area, with the best place and `area_pct`.
- Options: `types=rainbow,sunset`, `min_score=60`, `hours=12`.
- `id` is stable between runs, so a sender can skip what it has already announced.

- `GET /alerts/nearby?lat=&lon=&radius_km=50`: places close by with a clearly better score than here.
- `GET /alerts/notifications?places=28.6,77.2;28.4,76.9&tz=Asia/Kolkata&quiet=22-7` (up to 8 places; `lat=&lon=` also works): what the phone apps call. The same
  events as ready notifications (`routes/alert_plan.py`): when to show each (30 minutes ahead, a
  sunrise the evening before, never in quiet hours), its words, and `next_fetch_ms`, when to ask
  again: 08:00 and 14:00 UTC, a few hours after the 00Z GFS, and hourly only while the day's run is late.
  While `ready` is false the phone keeps what it has.
  `events` and `sunsets_ms` are for the home-screen widget (`HorizonWidget.java`): every kind of event,
  whichever are announced, with a storm before what it overlaps.

There is no push service. Each phone fetches that plan in the background and schedules it itself
(`frontend/android/.../SkyAlerts.java`, `frontend/ios/App/App/SkyAlertsPlugin.swift`), so no location or
device token is stored on the server.

Sunrises and sunsets also get a colour hint, pink (high cloud, dry air) or golden (mid-level cloud,
humid air). Dust and smoke are not in the model, so it is worded as possible.

Lightning is a forecast, not detection: do not rely on it for
safety. The sunrise and sunset score and all thresholds (`MIN_SCORE` in `routes/alerts.py`) are first
guesses that need tuning against real skies.

## Run options: seed, projection, length, name

- **Seed** (`seed_model`): `gfs` (NOMADS, 0.25°, 34 levels, ~9 days online, cycle out ~4 h after
  its time) or `ifs` (ECMWF open data, 0.25°, 13 pressure levels, ~3 days online, out ~7-8 h after).
  IFS input (`scripts/download_ifs_wrf.py`) is fetched field by field with HTTP ranges from
  ECMWF's `.index`, cut to the domain, repacked from CCSDS to simple packing (this ungrib cannot
  read CCSDS: it "succeeds" with empty output), and its soil layers ("soil level 1..4") rewritten as
  depth layers 0-7/7-28/28-100/100-289 cm. ungrib reads it with `wrf/vtables/Vtable.IFS_OPEN`,
  copied into each run directory. Checked with a real run (Delhi, 2026-11-16 00z, 6 h).
- **Projection**: `auto` (Mercator within 15° of the equator, Lambert to 70°, polar beyond),
  `lambert`, `mercator` (refused beyond 60°), `polar` (refused within 30° of the equator).
- **Length**: 3-hour steps up to `WRF_MAX_HOURS`.
- **Name**: up to 80 characters, shown in the app and the run log's first line.
- **Inputs before WRF**: every hour is downloaded and verified first (see `.env.example`,
  `WRF_INPUT_*`); waiting and each file are written to the run log.
- `run_wrf.sh` raises the stack limit before ungrib: ungrib keeps whole fields on the stack.

## Runs that are no longer useful

Every 15 min (and at startup) `orchestrator.expire_runs` deletes the files of completed runs whose
last valid time has passed (status `EXPIRED`) and of failed or cancelled runs (their `run.log`
is kept). `GET /wrf/runs` lists only runs that still cover the future. `GET /status` reports the GFS
listener, IFS, terrain data and the WRF queue.

## Deploying: Docker access and what to expose

The backend starts WRF containers through the Docker API. `backend/docker-compose.yml` does not mount
`/var/run/docker.sock` into the backend; it mounts it into a `tecnativa/docker-socket-proxy` that allows
only container and image calls, and the backend reaches it over an internal network
(`DOCKER_HOST=tcp://docker-proxy:2375`). The proxy's method filter (`POST=1`, `DELETE=1`) was written from
its documentation and **has not been run against a daemon**: on first deploy, submit a short run and check
that the container is created, started, killed on cancel, and removed. If removal fails you will see
"Could not remove container" in the backend log and leftover `nimbus-wrf-*` containers.

If your reverse proxy serves the public hostname, forward only what the public needs: `/forecasts`,
`/volume`, `/alerts`, `/status`, and the GET routes under `/wrf` (`limits`, `plan`, `estimate`, `jobs`,
`runs`, `domains`, `daily`). Keep the POST routes (`/wrf/submit`, `/wrf/jobs/*/cancel`,
`/wrf/daily/location`, `/wrf/daily/stop`) on your own network if you can; they need the password.
