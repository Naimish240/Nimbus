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

Status: **done 2026-11-15.** See [backend/wrf/README.md](backend/wrf/README.md) for how to run it.

Facts about the image, as checked (some differ from the i-WRF docs):

- Image: `ncar/iwrf:20241203` (pinned).
- WPS is at `/home/wrfuser/WPS`, WRF at `/home/wrfuser/WRF`. The orchestrator's `/wrf/WPS` is wrong.
- The environment (Intel MPI, netCDF paths) only loads after `source /etc/bashrc`.
- This tag runs as **root**, not `wrfuser`. Run it with `--user $(id -u):$(id -g)` so output stays
  owned by the host user.
- `ulimit -s unlimited` is needed before `wrf.exe`, and `--shm-size` (4G here) for Intel MPI.
- Geog data is mounted at `/home/wrfuser/terrestrial_data`; low-res unpacks to `WPS_GEOG_LOW_RES/`.
- Mount the run directory at `/wrf_run` (not `/run`, a system directory).
- Thompson MP computes ~370 MB of tables on first use; mount a shared `/wrf_cache` to reuse them.

Steps:

- [x] `docker pull ncar/iwrf:20241203`
- [x] Geog low-res into `backend/data/geog/WPS_GEOG_LOW_RES`, `geog_data_res = 'lowres'`.
- [x] WRF-specific GFS downloader: [download_gfs_wrf.py](backend/scripts/download_gfs_wrf.py)
      (all levels, all variables, domain + 5° subregion, 3-hourly, atomic writes, Delhi default).
- [x] [run_wrf.sh](backend/wrf/run_wrf.sh): env-driven paths and core count, fail-fast with log tails,
      `STAGE` progress lines, level counts read from `met_em`, table cache, cleanup, `summary.txt`.
      [prepare_run.py](backend/wrf/prepare_run.py) builds the run directory for it.
- [x] 6 h forecast over Delhi passes (`SUCCESS COMPLETE WRF`, 7 hourly `wrfout` files).
- [x] Namelist fixes in [namelist_generator.py](backend/wrf/namelist_generator.py): level counts from
      `met_em`, `interval_seconds` from the staged spacing, explicit physics presets (no
      `physics_suite`), `cu_physics = 0` below 4 km, projection by latitude, `do_radar_ref = 1`,
      `time_step = 5 × dx_km`. Also `diff_opt = 1`, `w_damping = 1` for the Himalaya, `radt = dx_km`.
- [x] Wall-clock time and disk use recorded in WORKPLAN.md.
- [x] Fixtures kept (outside git, 88 MB) in `backend/data/fixtures/wrf/o1_delhi_20261115_00z/`.
      Fields checked with [check_wrfout.py](backend/wrf/check_wrfout.py): T2 −25…32 °C, 10 m wind
      ≤ 16 m/s, rain ≤ 3 mm in 6 h, REFL_10CM ≤ 32 dBZ. Hydrometeor mixing ratios have ~−1e-20
      round-off negatives; O2 should clip them to 0.

Notes for S7: the orchestrator should call `prepare_run_dir`, mount as in the README, and run
`run_wrf.sh`. Its config dict needs `interval_h` (default 3). Parse `STAGE` lines for progress;
`wrf.exe` writes one `wrfout` per hour, which also gives a progress signal.

## O2: volume format and post-processors

Status: **done 2026-11-15.** Spec: [backend/volume/FORMAT.md](backend/volume/FORMAT.md).

- [x] Format: gzip(`NVOL` + JSON header + 8-byte-aligned blobs), 31 levels 0–15 km MSL every 500 m,
      fixed per-field quantization (uint8/uint16, sqrt for hydrometeors), NaN/max-code = missing.
      Python: [format.py](backend/volume/format.py); TS decoder: [volume.ts](frontend/src/lib/volume.ts)
      (checked to match Python on a real file).
- [x] WRF: [volume/wrf.py](backend/volume/wrf.py), numpy only (no wrf-python). Destagger, rotate,
      heights from PH+PHB, rain de-accumulated, bbox crop. 99×99 domain: ~0.5 MB/hour, ~1 s.
- [x] GFS: [volume/gfs.py](backend/volume/gfs.py) uses `gh` for heights, drops levels below `sp`,
      adds a surface level from 2 m/10 m fields. **Deviation:** the 3D fields are a separate
      *regional* download (`gfsvol_*.grib2`, `NIMBUS_VOLUME_BBOX`, default Delhi ±8°, ~1.25 MB/hour)
      in [download_gfs.py](backend/scripts/download_gfs.py), because adding them to the global file
      would be several GB per cycle. S2/S8 must deal with regions outside that box.
- [x] Tests: `cd backend && env/bin/python -m pytest` (33 pass; small fixtures in `backend/tests/fixtures`,
      3.8 MB). GFS and WRF agree at the same time within 1.5 K / 3 m/s.

Not done: the sounding route still uses the standard-atmosphere height formula
([forecasts.py:484](backend/routes/forecasts.py:484)); switching it to `gh` fits S2.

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
