# Nimbus volume format, version 1

One file holds one source (GFS or WRF) at one valid time over one horizontal box: 3D fields on
fixed heights plus 2D surface fields. Both post-processors in this package write it, and the
frontend reads it. The Python reference implementation is [format.py](format.py), the
TypeScript decoder is [frontend/src/lib/volume.ts](../../frontend/src/lib/volume.ts).

## Layout

The file is a gzip stream (stored as `*.nvol.gz`, so it can be served as-is with
`Content-Encoding: gzip`). Uncompressed, it is:

| Bytes | Content |
| :--- | :--- |
| 0–3 | ASCII magic `NVOL` |
| 4–7 | Header length `H`, uint32 little-endian |
| 8 … 8+H | Header, UTF-8 JSON |
| … | Zero padding up to the next multiple of 8 = start of the data section |
| data section | Field blobs. Each blob starts at a multiple of 8 relative to the data section |

All binary values are little-endian.

## Header

```json
{
  "format": "nimbus-volume",
  "version": 1,
  "source": "gfs",
  "init_time": "2026-11-15T00:00:00Z",
  "valid_time": "2026-11-15T03:00:00Z",
  "grid": {
    "nx": 81, "ny": 81,
    "bbox": [73.21, 24.61, 81.21, 32.61],
    "projection": {"type": "latlon", "dlat": 0.25, "dlon": 0.25}
  },
  "levels_m": [0, 500, 1000, "…", 15000],
  "level_reference": "msl",
  "fields": [
    {"name": "cloud_water", "units": "g/kg", "long_name": "cloud liquid water mixing ratio",
     "dims": ["z", "y", "x"], "dtype": "uint8",
     "encoding": {"transform": "sqrt", "offset": 0.0, "scale": 0.0124, "missing": 255},
     "offset": 0, "length": 251100}
  ]
}
```

- `source`: `"gfs"` or `"wrf"`. A WRF volume also has `run_id`.
- `init_time`, `valid_time`: ISO 8601, UTC, `Z` suffix.
- `grid.bbox`: `[west, south, east, north]` in degrees, the extent of the points in the file.
  Longitudes are −180…180.
- `grid.projection`: `{"type": "latlon", "dlat", "dlon"}` for GFS (the grid is regular in
  lat/lon), or for WRF the projection of the native grid:
  `{"type": "lambert" | "mercator" | "polar", "dx_m", "dy_m", "truelat1", "truelat2", "stand_lon", "ref_lat", "ref_lon"}`.
  WRF points are regular in projected space, **not** in lat/lon. Always place points using the
  `lat` and `lon` fields; the projection is there for renderers that want an exact affine mapping.
- `levels_m`: heights of the 3D levels in metres above mean sea level, increasing.
- `fields[].offset`, `fields[].length`: byte range of the blob within the data section.
- Any other top-level keys are source metadata (for WRF: `run_id`; `grid.projection.crop` is the
  `[j0, j1, i0, i1]` window of the native grid).

## Arrays

- 3D fields have `dims = ["z", "y", "x"]` with shape `(len(levels_m), ny, nx)`; 2D fields have
  `["y", "x"]`. Row-major, `x` varies fastest.
- `y` increases northward (row 0 is the southern edge), `x` increases eastward, `z` upward.

## Encoding

`dtype` is `float32`, `uint8` or `uint16`.

- `float32`: stored as-is, `NaN` = missing. Used for `lat` and `lon` only.
- `uint8` / `uint16`: quantized. With `e = encoding`:
  - `q == e.missing` → missing (NaN). `missing` is the dtype's maximum (255 or 65535).
  - otherwise `s = e.offset + e.scale * q`, and the value is `s` when `e.transform == "linear"`
    or `s * s` when `e.transform == "sqrt"`.

Ranges are fixed per field (table below), not fitted to each file, so a value means the same
thing in every file and colour maps stay put across times and sources. Values outside the range
are clipped to it. Negative hydrometeor values (WRF advection round-off, around −1e-20) are
written as 0.

**Missing** means: below the ground (level height under the model terrain), above the model's
top, or not provided by the source.

## Fields

Every version-1 file has all fields marked *required*. Readers must ignore fields they do not know.

| Name | Dims | Units | dtype | Range, transform | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `lat` | y,x | degrees N | float32 | | required |
| `lon` | y,x | degrees E | float32 | −180…180 | required |
| `terrain` | y,x | m MSL | uint16 | −500…9000 | required. Model terrain, not real terrain |
| `t2` | y,x | °C | uint16 | −90…60 | required. 2 m temperature |
| `rh2` | y,x | % | uint16 | 0…100 | required. 2 m relative humidity (over water) |
| `u10`, `v10` | y,x | m/s | uint16 | −100…100 | required. 10 m wind, earth-relative (eastward, northward) |
| `psfc` | y,x | hPa | uint16 | 300…1100 | required. Surface pressure |
| `precip_rate` | y,x | mm/h | uint16 | 0…300, sqrt | required. GFS: instantaneous rate. WRF: mean since the previous output time (15 min by default), ending at `valid_time` (0 at the first output time) |
| `cloud_cover` | y,x | 0–1 | uint16 | 0…1 | required. GFS: total cloud cover. WRF: column maximum of `CLDFRA` (maximum overlap) |
| `temp` | z,y,x | °C | uint8 | −90…50 | required |
| `rh` | z,y,x | % | uint8 | 0…100 | required. Over water |
| `u`, `v` | z,y,x | m/s | uint8 | −100…100 | required. Earth-relative. Steps of 0.79 m/s |
| `w` | z,y,x | m/s | uint8 | −10…10 | required. Geometric vertical velocity, up positive. Steps of 0.079 m/s; large-scale ascent (~0.01 m/s) reads as 0 |
| `cloud_water` | z,y,x | g/kg | uint8 | 0…10, sqrt | required |
| `cloud_ice` | z,y,x | g/kg | uint8 | 0…10, sqrt | required |
| `rain` | z,y,x | g/kg | uint8 | 0…10, sqrt | required |
| `snow` | z,y,x | g/kg | uint8 | 0…10, sqrt | required. Snow + graupel |
| `cloud_fraction` | z,y,x | 0–1 | uint8 | 0…1 | required |
| `refl` | z,y,x | dBZ | uint8 | −35…75 | optional, WRF only (`REFL_10CM`) |

Mixing ratios are per kg of dry air (WRF) or of moist air (GFS); the difference is below 3 % and
is ignored.

## How each source is put on the levels

**GFS** (pressure levels 1000–50 hPa, 22 levels): the height of each pressure level is its
geopotential height `gh`. Pressure levels at higher pressure than the surface pressure `sp` are
dropped (GFS fills them by extrapolation). A surface level is added at `orog` using the 2 m and
10 m fields, with the hydrometeors and cloud fraction of the lowest level above ground. Each
column is then interpolated linearly in height. Levels below `orog` are missing.

**WRF** (terrain-following mass levels): heights come from `(PH + PHB) / g`, averaged to mass
levels. U, V, W are destaggered and U, V rotated to earth-relative with `COSALPHA`/`SINALPHA`.
Temperature comes from `T + 300` (potential temperature) and `P + PB`. Each column is
interpolated linearly in height. Levels below `HGT` are missing; levels between `HGT` and the
lowest mass level (about 25 m above ground) take the lowest-level value.

Bounding boxes: a GFS volume covers the 0.25° points inside the requested box. A WRF volume is
cropped to the smallest index rectangle of the native grid that holds every WRF point inside the
box, so its corners can reach slightly past the box.
