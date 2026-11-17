"""ECMWF IFS open data as a WRF seed (initial and boundary conditions).

ECMWF publishes the IFS 0.25 deg forecast as open data: one global GRIB2 file per step (3-hourly to
144 h), about 100 MB each, with 13 pressure levels plus surface and soil fields. WRF's ungrib reads
it with wrf/vtables/Vtable.IFS_OPEN after two changes made here:

  * only the fields WRF needs are kept, repacked from CCSDS to simple packing (ungrib cannot
    read CCSDS: it "succeeds" with empty output);
  * the soil layers are rewritten. IFS open data codes them as "soil level 1..4" (GRIB2 level type
    151), which ungrib does not understand; they become depth layers (type 106) 0-7, 7-28, 28-100
    and 100-289 cm, the IFS land-surface layers, which WRF's METGRID.TBL knows as ST000007 ...

Output: <out_dir>/ifs.tHHz.fFFF.grib2. A step already downloaded for the app (data/IFS) is reused.
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import urllib.error
import urllib.request

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from utils.http_download import download  # noqa: E402

BASE_URL = "https://data.ecmwf.int/forecasts"
IFS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "IFS"))

PRESSURE_FIELDS = {"gh", "t", "u", "v", "r"}
SURFACE_FIELDS = {
    ("sp", "surface"), ("msl", "meanSea"), ("skt", "surface"), ("lsm", "surface"),
    ("z", "surface"), ("sd", "surface"), ("2t", "heightAboveGround"), ("2d", "heightAboveGround"),
    ("10u", "heightAboveGround"), ("10v", "heightAboveGround"),
}
SOIL_FIELDS = {"sot", "vsw"}
# IFS land-surface soil layers, cm (top, bottom), by layer number.
SOIL_LAYERS_CM = {1: (0, 7), 2: (7, 28), 3: (28, 100), 4: (100, 289)}


def file_name(cycle_hh: str, step: int) -> str:
    return f"ifs.t{cycle_hh}z.f{step:03d}.grib2"


def source_name(date_str: str, cycle_hh: str, step: int) -> str:
    return f"{date_str}{cycle_hh}0000-{step}h-oper-fc.grib2"


def source_url(date_str: str, cycle_hh: str, step: int) -> str:
    return f"{BASE_URL}/{date_str}/{cycle_hh}z/ifs/0p25/oper/{source_name(date_str, cycle_hh, step)}"


def published(date_str: str, cycle_hh: str, step: int) -> bool:
    """True when ECMWF has this step online (a HEAD request)."""
    try:
        req = urllib.request.Request(source_url(date_str, cycle_hh, step), method="HEAD")
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError):
        return False


# Invariant fields IFS sends only at step 0; later steps get a copy (with their own step).
INVARIANT = {("z", "surface")}


def _invariants(step0_src: str) -> list:
    """The step-0 messages of INVARIANT fields, as raw GRIB bytes."""
    import eccodes

    out = []
    with open(step0_src, "rb") as f:
        while True:
            g = eccodes.codes_grib_new_from_file(f)
            if g is None:
                break
            try:
                key = (eccodes.codes_get(g, "shortName"), eccodes.codes_get(g, "typeOfLevel"))
                if key in INVARIANT:
                    out.append(eccodes.codes_get_message(g))
            finally:
                eccodes.codes_release(g)
    return out


def _repack(g) -> None:
    """ECMWF packs open data with CCSDS (GRIB2 data representation template 42), which the
    ungrib in WRF's image cannot decode: it reports success and writes empty files. Simple
    packing (template 0) at 16 bits is what NCEP uses and ungrib reads everywhere."""
    import eccodes

    if eccodes.codes_get(g, "packingType") == "grid_simple":
        return
    # Decode first: switching packingType alone leaves a corrupt data section (seen with
    # ecCodes 2.4x: "Data section size mismatch"), which made ungrib segfault.
    values = eccodes.codes_get_values(g)
    eccodes.codes_set(g, "packingType", "grid_simple")
    eccodes.codes_set(g, "bitsPerValue", 16)
    eccodes.codes_set_values(g, values)


def _crop(g, bbox: dict | None) -> None:
    """Cut a global 0.25 deg message to bbox (left/right/top/bottom in degrees; longitudes may be
    0..360 or beyond, as staging.download_bbox gives them), the way NOMADS cuts GFS. A whole-globe
    IFS field set is ~180 MB per step at 16 bits and needs a huge stack in ungrib."""
    import eccodes
    import numpy as np

    if not bbox:
        return
    nj, ni = eccodes.codes_get(g, "Nj"), eccodes.codes_get(g, "Ni")
    lat0 = eccodes.codes_get(g, "latitudeOfFirstGridPointInDegrees")
    lon0 = eccodes.codes_get(g, "longitudeOfFirstGridPointInDegrees")
    d = eccodes.codes_get(g, "iDirectionIncrementInDegrees")
    if eccodes.codes_get(g, "jScansPositively") or eccodes.codes_get(g, "iScansNegatively"):
        raise RuntimeError("unexpected IFS scanning mode")
    vals = eccodes.codes_get_values(g).reshape(nj, ni)
    j1 = max(0, int(np.floor((lat0 - bbox["top"]) / d)))
    j2 = min(nj - 1, int(np.ceil((lat0 - bbox["bottom"]) / d)))
    i1 = int(np.floor((bbox["left"] - lon0) / d))
    i2 = int(np.ceil((bbox["right"] - lon0) / d))
    cols = np.arange(i1, i2 + 1) % ni
    sub = vals[j1:j2 + 1][:, cols]
    first_lon = (lon0 + i1 * d) % 360
    eccodes.codes_set(g, "Ni", len(cols))
    eccodes.codes_set(g, "Nj", j2 - j1 + 1)
    eccodes.codes_set(g, "latitudeOfFirstGridPointInDegrees", lat0 - j1 * d)
    eccodes.codes_set(g, "latitudeOfLastGridPointInDegrees", lat0 - j2 * d)
    eccodes.codes_set(g, "longitudeOfFirstGridPointInDegrees", first_lon)
    eccodes.codes_set(g, "longitudeOfLastGridPointInDegrees", (first_lon + (len(cols) - 1) * d) % 360)
    eccodes.codes_set_values(g, sub.ravel())


def convert(src: str, dest: str, step0_src: str | None = None, bbox: dict | None = None) -> int:
    """Keep the fields WRF needs, cut to bbox, and rewrite the soil layers as depth layers;
    invariant fields missing from a later step are copied from step0_src. Returns the number of
    messages written; raises if a needed field is still missing."""
    import eccodes

    kept = 0
    seen = set()
    tmp = dest + ".part"
    with open(src, "rb") as fin, open(tmp, "wb") as fout:
        while True:
            g = eccodes.codes_grib_new_from_file(fin)
            if g is None:
                break
            try:
                name = eccodes.codes_get(g, "shortName")
                level_type = eccodes.codes_get(g, "typeOfLevel")
                if level_type == "isobaricInhPa" and name in PRESSURE_FIELDS:
                    pass
                elif (name, level_type) in SURFACE_FIELDS:
                    pass
                elif level_type == "soilLayer" and name in SOIL_FIELDS:
                    layer = int(eccodes.codes_get(g, "level"))
                    if layer not in SOIL_LAYERS_CM:
                        continue
                    top, bottom = SOIL_LAYERS_CM[layer]
                    # Depth below land surface, in cm (scale factor 2 on metres).
                    eccodes.codes_set(g, "typeOfFirstFixedSurface", 106)
                    eccodes.codes_set(g, "scaleFactorOfFirstFixedSurface", 2)
                    eccodes.codes_set(g, "scaledValueOfFirstFixedSurface", top)
                    eccodes.codes_set(g, "typeOfSecondFixedSurface", 106)
                    eccodes.codes_set(g, "scaleFactorOfSecondFixedSurface", 2)
                    eccodes.codes_set(g, "scaledValueOfSecondFixedSurface", bottom)
                    name = f"{name}{layer}"
                else:
                    continue
                _repack(g)
                _crop(g, bbox)
                eccodes.codes_write(g, fout)
                seen.add(name if level_type != "isobaricInhPa" else f"{name}@pl")
                kept += 1
            finally:
                eccodes.codes_release(g)
        missing_inv = [k for k in INVARIANT if k[0] not in seen]
        if missing_inv and step0_src:
            step = None
            with open(src, "rb") as f:
                g = eccodes.codes_grib_new_from_file(f)
                if g is not None:
                    step = eccodes.codes_get(g, "forecastTime")
                    eccodes.codes_release(g)
            for raw in _invariants(step0_src):
                g = eccodes.codes_new_from_message(raw)
                try:
                    name = eccodes.codes_get(g, "shortName")
                    if name in seen or step is None:
                        continue
                    eccodes.codes_set(g, "forecastTime", step)
                    _repack(g)
                    _crop(g, bbox)
                    eccodes.codes_write(g, fout)
                    seen.add(name)
                    kept += 1
                finally:
                    eccodes.codes_release(g)
    needed = {f"{n}@pl" for n in PRESSURE_FIELDS} | {n for n, _ in SURFACE_FIELDS} | {
        f"{n}{k}" for n in SOIL_FIELDS for k in SOIL_LAYERS_CM}
    missing = sorted(needed - seen)
    if missing:
        os.remove(tmp)
        raise RuntimeError(f"IFS file {os.path.basename(src)} lacks fields WRF needs: {', '.join(missing)}")
    os.replace(tmp, dest)
    return kept


def wanted(row: dict) -> bool:
    """Whether a line of ECMWF's .index file is a field WRF needs."""
    lt, p = row.get("levtype"), row.get("param")
    if lt == "pl":
        return p in PRESSURE_FIELDS
    if lt == "sfc":
        return p in {n for n, _ in SURFACE_FIELDS}
    if lt == "sol":
        return p in SOIL_FIELDS and int(row.get("levelist", 0)) in SOIL_LAYERS_CM
    return False


def byte_ranges(rows: list, max_gap: int = 256 * 1024) -> list:
    """(start, end inclusive) ranges covering the wanted messages; neighbours closer than
    max_gap are merged so a step takes a few dozen requests, not ~90."""
    spans = sorted((int(r["_offset"]), int(r["_offset"]) + int(r["_length"]) - 1) for r in rows if wanted(r))
    out: list = []
    for a, b in spans:
        if out and a - out[-1][1] <= max_gap:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def _get(url: str, headers: dict, timeout: float = 120, attempts: int = 3) -> bytes:
    import time

    last = None
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001 - retry timeouts and resets
            last = e
            time.sleep(5 * (attempt + 1))
    raise last


def download_fields(url: str, dest: str) -> None:
    """Fetch only the wanted messages of an ECMWF open-data file, using its .index (one JSON line
    per GRIB message with byte offset and length) and HTTP range requests."""
    import json

    index = _get(url.rsplit(".", 1)[0] + ".index", {}).decode()
    rows = [json.loads(line) for line in index.splitlines() if line.strip()]
    ranges = byte_ranges(rows)
    if not ranges:
        raise RuntimeError("index lists none of the needed fields")
    starts = {int(r["_offset"]): int(r["_length"]) for r in rows if wanted(r)}
    tmp = dest + ".part"
    with open(tmp, "wb") as out:
        for a, b in ranges:
            chunk = _get(url, {"Range": f"bytes={a}-{b}"})
            if len(chunk) != b - a + 1:
                raise RuntimeError(f"range {a}-{b}: got {len(chunk)} bytes")
            # Keep whole wanted messages only (merged ranges may include unwanted ones between).
            for off, n in sorted(starts.items()):
                if a <= off and off + n - 1 <= b:
                    out.write(chunk[off - a: off - a + n])
    os.replace(tmp, dest)


def fetch(date_str: str, cycle_hh: str, step: int, bbox: dict, out_dir: str) -> str:
    """Same signature as download_gfs_wrf.fetch. ECMWF serves whole-globe files; they are cut to
    bbox here."""
    out_path = os.path.join(out_dir, file_name(cycle_hh, step))
    if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
        return out_path
    work = tempfile.mkdtemp(prefix=".ifs-", dir=out_dir)
    try:
        def source(st: int) -> str:
            cached = os.path.join(IFS_DIR, source_name(date_str, cycle_hh, st))
            if os.path.exists(cached):
                return cached
            path = os.path.join(work, f"f{st:03d}.grib2")
            if not os.path.exists(path):
                url = source_url(date_str, cycle_hh, st)
                try:
                    download_fields(url, path)  # only the fields WRF needs (about a third)
                except Exception:  # noqa: BLE001 - no index or ranges refused: take the whole file
                    download(url, path, timeout=120, attempts=3, backoff_s=10)
                with open(path, "rb") as f:
                    if f.read(4) != b"GRIB":
                        raise RuntimeError("response is not GRIB")
            return path

        # Step 0 carries the terrain height that later steps lack: keep a copy of just that.
        step0 = os.path.join(out_dir, f".ifs.t{cycle_hh}z.invariant.grib2")
        if step != 0 and not os.path.exists(step0):
            raw = _invariants(source(0))
            with open(step0 + ".part", "wb") as f:
                for m in raw:
                    f.write(m)
            os.replace(step0 + ".part", step0)
        convert(source(step), out_path, step0 if step != 0 else None, bbox)
        return out_path
    finally:
        shutil.rmtree(work, ignore_errors=True)
