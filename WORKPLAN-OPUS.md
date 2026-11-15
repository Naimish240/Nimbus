# Nimbus workplan: Opus tasks

Read [WORKPLAN.md](WORKPLAN.md) first for the goal, current state, machine constraints, and the
order these steps run in relative to [WORKPLAN-SONNET.md](WORKPLAN-SONNET.md).

These are the pieces where the failure mode is subtle: debugging WRF from its logs, numerical
post-processing that can look plausible while being wrong, and volumetric rendering.
Do one step per session.

## O1: one manual i-WRF run, no app involved

Needs: S1 done (Docker access, GFS download working). Unblocks: O2, S7.

This step cannot be done by reasoning alone. The session must be able to run Docker and read the
`rsl.*` logs, then iterate on the namelists until the run passes.

Facts about the image (from the i-WRF Dockerfile and Hurricane Matthew use case):

- Image: `ncar/iwrf:latest` (1.3 GB, last pushed 2024-07). Pin the `20241203` tag instead of `latest`.
- WPS is at `/home/wrfuser/WPS`, WRF at `/home/wrfuser/WRF`. The orchestrator's `/wrf/WPS` is wrong.
- The environment (Intel MPI, netCDF paths) only loads after `source /etc/bashrc`.
- Runs as `wrfuser`, uid 5000. The mounted run directory must be writable by that uid.
- `ulimit -s unlimited` is needed before `wrf.exe`, and `--shm-size` is needed for Intel MPI.
- Geog data is expected at `/home/wrfuser/terrestrial_data`.

Steps:

- [ ] `docker pull ncar/iwrf:20241203`
- [ ] Download and unpack `geog_low_res_mandatory.tar.gz` from
      `https://www2.mmm.ucar.edu/wrf/src/wps_files/` into `backend/data/geog/`. Check the unpacked
      directory name and set `geog_data_path` and `geog_data_res = 'lowres'` to match.
- [ ] Write a WRF-specific GFS downloader. The current filter request cannot seed WRF: it has
      12 pressure levels and lacks `PRES` (surface), `PRMSL`, `ICEC`, `WEASD`, `SNOD`.
      Use the NOMADS filter with **all levels, all variables, and a subregion**
      (`subregion=&leftlon=…&rightlon=…&toplat=…&bottomlat=…`, domain plus about 5° padding),
      3-hourly, into `data/wrf_input/<cycle>/`. Regional subsets keep this to a few MB per file.
- [ ] Write `backend/wrf/run_wrf.sh`, modeled on i-WRF's `use_cases/Hurricane_Matthew/WRF/run.sh`:
      link `Vtable.GFS`, `link_grib.csh`, then `ungrib.exe`, `geogrid.exe`, `metgrid.exe`,
      `real.exe`, `mpirun -np 4 ./wrf.exe`. Fail fast, and check for
      `SUCCESS COMPLETE` in the `rsl.out.0000` tail after `real` and `wrf`. Take the core count,
      paths, and domain from environment variables so S7 and the server can reuse it unchanged.
- [ ] Run it for a 6 h forecast over the chosen city:
      `docker run --rm --shm-size 4G -v <run_dir>:/run -v <geog>:/home/wrfuser/terrestrial_data:ro -v <grib>:/input:ro ncar/iwrf:20241203 /bin/bash /run/run_wrf.sh`
- [ ] Fix the namelists in [namelist_generator.py](backend/wrf/namelist_generator.py) until that run passes:
  - `num_metgrid_levels = 34` and `num_metgrid_soil_levels = 4` are hardcoded. Read them from the
    `met_em` file (`ncdump -h`) instead; a mismatch makes `real.exe` abort.
  - `interval_seconds = 21600` must match the spacing of the GRIB files staged (3 h → 10800).
  - `physics_suite = 'CONUS'` is set and then every scheme is overridden explicitly. Pick one approach.
  - `cu_physics` must be 0 below about 4 km grid spacing.
  - `map_proj = 'mercator'` is fine for the tropics. Use `lambert` for mid-latitudes; choose by `ref_lat`.
  - Add `do_radar_ref = 1` so output has `REFL_10CM` for the visualization.
  - `time_step = 6 × dx_km` is the ceiling. Use `5 × dx_km` for margin over steep terrain.
- [ ] Record wall-clock time and disk use for the 6 h run in WORKPLAN.md. That sets the domain and
      duration limits S7 enforces.
- [ ] Keep one `wrfout` file and its `met_em` inputs as fixtures for O2 and for tests.

Done when: a real `wrfout_d01_*` exists for each forecast hour, `rsl.out.0000` ends in
`SUCCESS COMPLETE WRF`, and the fields look sane (2 m temperature and wind in physical ranges).

## O2: volume format and post-processors

Needs: O1 (a real `wrfout`). Unblocks: S2, S4, O3.

- [ ] Define one volume format shared by GFS and WRF and write it down in the repo: fields on fixed
      height levels (for example 20 levels, 0–15 km), coordinates, units, and how missing data and
      below-ground cells are marked. Compact binary (float16 or quantized uint8, gzip) with a small
      JSON header. A 100×100×20 field is 200 KB as uint8.
- [ ] WRF post-processor (`wrf-python` or `xarray` + `xwrf`):
  - destagger U/V/W and rotate winds from grid-relative to earth-relative;
  - compute heights from `PH + PHB`, then interpolate every field to the fixed height levels;
  - cloud water + ice (`QCLOUD + QICE`), rain (`QRAIN` or `REFL_10CM`), wind, temperature, humidity,
    plus surface fields;
  - de-accumulate `RAINNC` (and `RAINC` if cumulus is on) into hourly rates;
  - include `XLAT`/`XLONG`, since the WRF grid is not regular in lat/lon.
- [ ] GFS post-processor producing the same format. Extend the visualization download to fields
      that carry vertical cloud structure on pressure levels (`CLWMR`, `ICMR`, `RWMR`, or `TCDC` per
      level, plus `DZDT`), and use `HGT` for real altitudes when interpolating pressure levels to
      height. `HGT` is already downloaded and never used; the sounding uses a standard-atmosphere
      formula and a hardcoded 1013.25 hPa surface ([forecasts.py:484](backend/routes/forecasts.py:484)).
- [ ] Tests against the O1 fixtures: known-value checks at a few grid points, mass and sign sanity
      for winds, non-negative rain rates, heights monotonic.

Done when: both processors emit the documented format for the same bbox and time, and the tests pass.

## O3: volumetric clouds and rain

Needs: S4 (the 3D view already draws data with stacked layers). Unblocks: nothing; this is the quality step.

- [ ] Replace the stacked-layer clouds from S4 with a real volume. Evaluate Cesium's `VoxelPrimitive`
      first (experimental; check its state in the Cesium version in use before committing), and fall
      back to a custom ray-marched shader on a box if it does not fit.
- [ ] Render rain as a volume from `QRAIN`/reflectivity, lit and blended consistently with the clouds.
- [ ] Keep vertical exaggeration consistent between the volume, the terrain, and the wind layers.
- [ ] Hold frame rate on a phone: cap ray steps, and scale volume resolution by device.

Done when: clouds and rain in the 3D view match the processed fields at the selected time, and the
view stays interactive on the Android build.

## O4 (optional): nested domain and IFS seed

Needs: S7 (single-domain runs working through the orchestrator).

- [ ] Nested `d02` at 3 km (3:1 from 9 km) for city-scale detail: two-domain namelists, nest
      placement from the UI box, `cu_physics = 0` on `d02`. It roughly quadruples run time, so check
      it against the limits recorded in O1.
- [ ] If the disk allows, switch to high-res geog or add individual high-res datasets (30s
      topography, MODIS land use). Low-res geog wastes most of what a 3 km nest offers.
- [ ] IFS as a WRF seed: ECMWF open-data GRIB2 uses CCSDS packing, which older WPS `ungrib` builds
      cannot read. Test it in the i-WRF image before promising it; GFS stays the only seed until then.
