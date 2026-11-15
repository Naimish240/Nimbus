# WRF runs

A single-domain WPS + WRF run in the `ncar/iwrf:20241203` image, seeded from GFS 0.25°.
The default domain is 100 × 100 points at 9 km, centred on New Delhi (28.61° N, 77.21° E).

| File | What it does |
| :--- | :--- |
| `../scripts/download_gfs_wrf.py` | Downloads GFS with all levels and variables over a subregion (domain + 5°) into `data/wrf_input/<YYYYMMDD>_<HH>z/` |
| `namelist_generator.py` | Builds `namelist.wps` / `namelist.input` from a config dict |
| `prepare_run.py` | Creates a run directory: both namelists plus a copy of `run_wrf.sh` |
| `run_wrf.sh` | Runs inside the container: geogrid, ungrib, metgrid, real, wrf. Fails fast with the log tail |
| `check_wrfout.py` | Physical-range checks on the output |

## One-time setup

```bash
docker pull ncar/iwrf:20241203
mkdir -p data/geog data/wrf_cache
curl -L https://www2.mmm.ucar.edu/wrf/src/wps_files/geog_low_res_mandatory.tar.gz | tar -xz -C data/geog
```

The low-res geog unpacks to `data/geog/WPS_GEOG_LOW_RES` (1.5 GB) and is used with
`geog_data_res = 'lowres'`.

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

Output lands in `<run>/output/`: one `wrfout_d01_*` per hour, `rsl.out.0000`, the final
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
- `time_step = 5 × dx[km]` (45 s at 9 km), `radt = dx[km]` minutes.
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
5. turn the `wrfout_d01_*` files into volumes in `data/wrf_volumes/<id>/`, served by
   `GET /volume/wrf?run_id=<id>&time=<ISO>` and listed by `GET /wrf/runs`.

Restarting the backend is safe: `recover_jobs()` re-attaches to a container that is still running,
fails a run whose container is gone, and re-queues jobs that had not started. The newest
`WRF_KEEP_RUNS` finished runs keep their files; older ones are deleted and shown as `EXPIRED`.

## Deploying: Docker access and what to expose

The backend starts WRF containers through the Docker API. `backend/docker-compose.yml` does not mount
`/var/run/docker.sock` into the backend; it mounts it into a `tecnativa/docker-socket-proxy` that allows
only container and image calls, and the backend reaches it over an internal network
(`DOCKER_HOST=tcp://docker-proxy:2375`). The proxy's method filter (`POST=1`, `DELETE=1`) was written from
its documentation and **has not been run against a daemon**: on first deploy, submit a short run and check
that the container is created, started, killed on cancel, and removed. If removal fails you will see
"Could not remove container" in the backend log and leftover `nimbus-wrf-*` containers.

If your reverse proxy serves the public hostname, forward only what the public needs: `/forecasts`,
`/volume`, `/wrf/limits`, `/wrf/estimate`, `/wrf/jobs` (GET), `/wrf/runs`, `/wrf/domains`. Keep
`POST /wrf/submit` and `POST /wrf/jobs/*/cancel` on your own network, as well as the password.
