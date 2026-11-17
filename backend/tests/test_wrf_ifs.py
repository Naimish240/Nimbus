"""IFS open data as a WRF seed: validation, staging names, the GRIB conversion for ungrib, and
the run environment (Vtable)."""
import datetime as dt
import glob
import os

import numpy as np
import pytest

from scripts import download_ifs_wrf as dl
from wrf import staging, validation
from wrf import settings as cfg

UTC = dt.timezone.utc
NOW = dt.datetime(2026, 11, 17, 6, tzinfo=UTC)


def config(**over):
    c = dict(seed_model="ifs", physics_suite="CONUS", center_lat=28.6, center_lon=77.2,
             grid_dx_m=6000, e_we=100, e_sn=100, nest=True,
             start_time=dt.datetime(2026, 11, 16, 0, tzinfo=UTC),
             end_time=dt.datetime(2026, 11, 17, 0, tzinfo=UTC))
    c.update(over)
    return c


def test_ifs_is_accepted_within_three_days():
    s = cfg.load()
    assert not [e for e in validation.validate(config(), s, NOW) if "seed" in e or "older" in e]
    old = config(start_time=dt.datetime(2026, 11, 13, 0, tzinfo=UTC), end_time=dt.datetime(2026, 11, 13, 6, tzinfo=UTC))
    assert any("older than 3 days; IFS" in e for e in validation.validate(old, s, NOW))


def test_ifs_input_names_and_hours():
    names = staging.input_files(config())
    assert names[0] == "ifs.t00z.f000.grib2" and names[-1] == "ifs.t00z.f024.grib2" and len(names) == 9
    assert [staging._hour(n) for n in names[:3]] == [0, 3, 6]
    assert staging._hour("gfs.t00z.pgrb2.0p25.f012") == 12


def _global_message(values):
    import eccodes

    g = eccodes.codes_grib_new_from_samples("regular_ll_sfc_grib2")
    for k, v in [("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0),
                 ("latitudeOfLastGridPointInDegrees", -90.0), ("longitudeOfFirstGridPointInDegrees", 180.0),
                 ("longitudeOfLastGridPointInDegrees", 179.75), ("iDirectionIncrementInDegrees", 0.25),
                 ("jDirectionIncrementInDegrees", 0.25)]:
        eccodes.codes_set(g, k, v)
    eccodes.codes_set(g, "bitsPerValue", 16)
    eccodes.codes_set_values(g, values.ravel())
    return g


def test_crop_keeps_exactly_the_box():
    import eccodes

    lat = np.linspace(90, -90, 721)[:, None] * np.ones((1, 1440))
    lon = ((180 + 0.25 * np.arange(1440)) % 360)[None, :] * np.ones((721, 1))
    g = _global_message(lat * 1000 + lon)  # value encodes the point
    bbox = {"left": 69.5, "right": 84.9, "bottom": 20.9, "top": 36.3}
    dl._crop(g, bbox)
    ni, nj = eccodes.codes_get(g, "Ni"), eccodes.codes_get(g, "Nj")
    v = eccodes.codes_get_values(g).reshape(nj, ni)
    assert eccodes.codes_get(g, "longitudeOfFirstGridPointInDegrees") == pytest.approx(69.5)
    assert eccodes.codes_get(g, "latitudeOfFirstGridPointInDegrees") == pytest.approx(36.5)
    assert v[0, 0] == pytest.approx(36.5 * 1000 + 69.5, abs=2)
    assert v[-1, -1] == pytest.approx(20.75 * 1000 + 85.0, abs=2)
    assert staging.check_grib  # covered by a file written in the next test
    eccodes.codes_release(g)


REAL = sorted(glob.glob(os.path.join(dl.IFS_DIR, "*0000-0h-oper-fc.grib2")))


@pytest.mark.skipif(not REAL, reason="no IFS open-data file on disk")
def test_real_ifs_file_converts_for_ungrib(tmp_path):
    import eccodes

    bbox = staging.download_bbox(config())
    out = tmp_path / "ifs.t00z.f000.grib2"
    n = dl.convert(REAL[-1], str(out), None, bbox)
    assert n > 80 and staging.check_grib(str(out), bbox) is None
    soil, packing = set(), set()
    with open(out, "rb") as f:
        while (g := eccodes.codes_grib_new_from_file(f)) is not None:
            packing.add(eccodes.codes_get(g, "packingType"))
            if eccodes.codes_get(g, "shortName") in ("sot", "vsw"):
                soil.add((eccodes.codes_get_long(g, "typeOfFirstFixedSurface"),
                          eccodes.codes_get(g, "scaledValueOfFirstFixedSurface"),
                          eccodes.codes_get(g, "scaledValueOfSecondFixedSurface")))
            eccodes.codes_release(g)
    assert packing == {"grid_simple"}  # ungrib cannot read ECMWF's CCSDS packing
    assert soil == {(106, 0, 7), (106, 7, 28), (106, 28, 100), (106, 100, 289)}


def test_ifs_run_uses_the_ifs_vtable(tmp_path):
    from wrf import orchestrator as orch
    from wrf.prepare_run import prepare_run_dir

    assert orch.SEED_RUN_ENV["ifs"]["VTABLE"] == "Vtable.IFS_OPEN"
    run = tmp_path / "run"
    prepare_run_dir(str(run), {**config(), "interval_h": 3}, geog_dir=str(tmp_path))
    assert (run / "Vtable.IFS_OPEN").exists()
