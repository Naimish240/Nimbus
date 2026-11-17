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

Status: **done 2026-11-15** (uncommitted until reviewed). Code: [volumetric.ts](frontend/src/components/globe/layers/volumetric.ts),
[volume-texture.ts](frontend/src/components/globe/volume-texture.ts).

Built for the app's main view: near the ground at the pin, looking around (camera restored to the
pre-workplan orbit: 300 m–10 km, heading 20°, pitch −25°, range 6.2 km, no exaggeration).

- [x] Real volume: a ray-marched post-process stage, not `VoxelPrimitive` (experimental in 1.121,
      3D-Tiles-only, unlit). Half-resolution march (a third on phones), bilinear 4-tap upsample.
      The volume is packed into a 2D atlas texture (one tile per level plus a model-terrain tile),
      uploaded as raw bytes (canvas-sourced textures came out empty with the npm Cesium build).
      Lat/lon (GFS) and Lambert/Mercator (WRF) grids, mapped exactly via the header projection.
- [x] Shapes from the data, detail invented: cloud fraction becomes coverage (50 % cover = broken
      cloud), billowy cumulus for partial cover, sheets with rolls for overcast, cirrus streaks
      along the 9–11 km wind above ~7 km. Noise octaves down to ~120 m fade with distance.
- [x] Sun at the forecast's valid time: self-shadowing (light march), single + multiple
      scattering, forward lobe (silver linings), powder darkening, atmospheric reddening at low sun,
      sky-light occlusion (dark bases), cloud shadows on the ground, darkened haze in cloud
      shadow (crepuscular rays), distance haze.
- [x] Rain/snow as animated falling curtains from the precipitation field, lit with the clouds.
      Not yet seen on real data: the test hours were dry.
- [x] Occlusion: rays stop at the model terrain and at drawn primitives (depth texture, exact for
      primitives), so lightning, the rainbow arch and wind arrows sit correctly in front of or
      inside cloud. Lightning lighting the cloud from inside is O5.
- [x] Exaggeration: heights and optical depth use physical distance at any exaggeration; the app
      now runs at ×1.
- [x] Frame time: +7 ms per frame at 1024×768 on this laptop (13.3 vs 6.2 ms). Phone preset:
      48 steps, 3 light steps, one-third resolution, no shafts, no finest octave. Not yet
      measured on the Android build.
- [ ] Keep lightning and the rainbow (core features, see WORKPLAN.md) working with the volume
      renderer: bolts should light the cloud they start in, and the bow should be dimmed by cloud
      in front of it. Both are drawn in [effects.ts](frontend/src/components/globe/layers/effects.ts).
      Status: the ordering part is done (cloud in front hides them, cloud behind does not); bolts
      lighting their cloud and the bow's brightness in rain are left for O5.
- Placement verified: on/off difference maps over a 0.5° grid match the volume's optical depth.

### 2026-11-16: realistic atmosphere (owner: "render the way the atmosphere does in MSFS")

- [x] Our own sky: single-scattering atmosphere (Rayleigh, Mie, ozone) over a spherical Earth, sun
      disc, replacing Cesium's sky while the volume is shown (its stars show through at night).
      Sky pixels come from the depth texture (exactly 1.0 where nothing was drawn).
- [x] One light model: sunlight reaching every cloud, fog bank and raindrop passes through that
      atmosphere; the air is a medium in the march (aerial perspective, shafts from cloud shadow,
      more haze on humid days from 2 m humidity). Physical brightness ratios, ACES tone mapping.
- [x] Clouds from tileable Perlin-Worley noise (generated once, in the background, see
      [cloud-noise.ts](frontend/src/components/globe/cloud-noise.ts)): billowy cumulus eroded into
      wisps, stretched sheets for overcast; value noise until it is ready. Detail fades by distance.
- [x] Fog as a shallow lit layer (~200 m, uneven top) where 2 m humidity is near saturation,
      placed on the real ground near the camera (model terrain can be 150 m off).
- [x] Rain and snow near the camera in 3D (drops on cylinders around the camera, world-anchored,
      wind-slanted, occluded by drawn objects), driven by the forecast at the pin; fade out above
      ~1.5 km. Grey sky light under overcast. Faint heat shimmer above 32 °C.
- [x] Optical rainbow by default (see O5). Lightning flashes light their cloud (checked).
- Screenshots: [docs/screenshots/o3-atmosphere](docs/screenshots/o3-atmosphere).
- Fixed on the way: the overnight screen rain fell on dry days; frost corners and tints removed;
  the scheduled download skipped after sleep and could hang forever on one stalled connection.

## O4: nested domain (always on) and IFS seed

Needs: S7 (single-domain runs working through the orchestrator).

- [x] Always-on nest of about 2 km over the domain centre (owner, 2026-11-15; 120 km chosen):
      `nest_layout` picks ratio 3 or 5 (6 km parent: 61 × 61 at 2 km), centred, with ≥ 5 parent
      cells around it; `cu_physics = 0` on d02; d02 needs only the initial time from WPS.
      Default parent is now 6 km. Validation rejects parents too small to hold it; the run-time
      estimate includes it. Tests: [test_wrf_nest.py](backend/tests/test_wrf_nest.py).
- [x] High-res geog: 30" GMTED2010 terrain and 30" MODIS land use added next to the low-res set,
      used automatically when present (`gmted2010_30s+modis_30s_lake+lowres`).
- [x] d02 volumes (`data/wrf_volumes/<id>/d02/`, `GET /volume/wrf?...&domain=d02`, `nest` in
      `/wrf/runs`); the 3D view draws the nest inside the parent in one march (blended over its
      last 4 cells), and the pin profile comes from the nest inside it.
- Measured: see "Measured limits" in WORKPLAN.md.
- [ ] IFS as a WRF seed: ECMWF open-data GRIB2 uses CCSDS packing, which older WPS `ungrib` builds
      cannot read. Test it in the i-WRF image before promising it; GFS stays the only seed until then.

## O5: rainbow and lightning inside the volume renderer

Status: **done 2026-11-15.** Code: [volumetric.ts](frontend/src/components/globe/layers/volumetric.ts), [storm.ts](frontend/src/components/globe/layers/storm.ts), [index.ts](frontend/src/components/globe/layers/index.ts), tests in [volumetric.test.ts](frontend/src/components/globe/layers/volumetric.test.ts).

Needs: O3 (the ray-marched clouds), S10 (the visuals the owner approved). This is the quality
step for the two core effects; S10 must already look right on its own.

- [x] Rainbow as an optical effect in the ray-march shader of
      [volumetric.ts](frontend/src/components/globe/layers/volumetric.ts), replacing the S10 arc
      mesh: for each pixel, take the angle between the view ray and the antisolar direction, and
      add the rainbow colours at 40.6°–42.4° (secondary at 50°–53°, reversed, with the dark band
      between them). Scale the brightness by the rain the ray passes through and by whether that
      rain is sunlit. This is how a real rainbow works, so it is always the right size on screen.
- [x] Superseded 2026-11-16 by the owner: "make it optical and physics grounded, like MSFS", shown
      only when the forecast's rainbow PoD allows it (which already depends on the sun). The bow
      is now purely optical (no artificial cut; brightness from sunlit rain along the ray), and
      the S10 arch is only `?fx=arch` or the fallback without a volume. Previous rule, kept for
      the record: the bow stays a **semicircle** standing on the ground (owner's choice, 2026-11-15: "that's
      what people expect"), at every zoom. A camera high above the scene would physically see a
      full ring; do not draw that. Cut the shader bow at the horizon of the observer at the pin, or
      keep the S10 arch geometry and use the shader only for its colour, brightness in rain, and
      occlusion by cloud.
- [x] Quality bar: more realism is welcome, but the result must not look worse than the S10
      version the owner approved. Compare against screenshots of it before replacing it.
- [x] Lightning lighting the cloud: add each active stroke as a short-lived point light in the
      march, so the cloud around a stroke glows from inside during the flash.
- [x] Keep the phone preset interactive: the rainbow term is cheap, but cap the number of
      simultaneous lightning lights (2–4).

Done: the rainbow appears in the rain shaft, is occluded by clouds in front of it, flashes
visibly light their clouds from the inside with soft diffuse illumination, and the phone preset caps
simultaneous lightning lights to 2 with no memory churn. Fallbacks are preserved when the volumetric
renderer is inactive.

---

# Phase 2 (owner approved 2026-11-17): run options, multiple runs, status

## O11: polar stereographic in the 3D renderer
- [ ] fitGridMapping + shader mapping for polar stereographic, checked against a polar WRF volume.

## O12: IFS as a WRF seed (after S11-S13)
- [ ] Downloader for the run's area (ECMWF open data, 0.25°, 13 pressure levels, surface and soil),
      Vtable for ungrib, staging + verification as for GFS, validation accepts `ifs`.
- [ ] A real IFS-seeded run passes check_wrfout.

## O13: review and real-run verification
- [ ] Review S11-S14. Real short runs: Mercator, polar, IFS. Then S15.

## O14: IFS 3D volumes (owner, 2026-11-17)
- [ ] /volume/ifs from IFS open data: 13 pressure levels; clouds diagnosed from RH (no cloud
      water in open data), labelled as estimated.

## O15: target-spacing domain chains (owner, 2026-11-17)
- [x] Rule/table (TARGET_DX_CHOICES_M, x3 until >= 9 km, max 3 domains, 1.5 km finest), N-domain
      namelists, GET /wrf/plan, submit/daily target fields, daily switched to 2 km/120 km.
- [x] Post-processing, /wrf/runs "levels", /volume d03, check_wrfout d03.
- [ ] Real 3-level run (18/6/2 km, Delhi).
