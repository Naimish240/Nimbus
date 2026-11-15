"""Variable lookup and humidity helpers used by the grid and profile routes."""
import numpy as np
import xarray as xr

from routes.forecasts import _find, _rh_from_dewpoint, _slice


def _ds(name, dims, coord=None, step="instant", units="%"):
    shape = [3 if d == "isobaricInhPa" else 2 for d in dims]
    da = xr.DataArray(np.ones(shape), dims=dims, attrs={"GRIB_stepType": step, "GRIB_units": units})
    ds = da.to_dataset(name=name)
    if coord:
        ds = ds.assign_coords({coord[0]: coord[1]})
    return ds


def test_find_skips_multilevel_and_avg_variants():
    iso = _ds("tcc", ("isobaricInhPa", "latitude", "longitude"))
    avg = _ds("tcc", ("latitude", "longitude"), step="avg")
    inst = _ds("tcc", ("latitude", "longitude"))
    assert _find([iso, avg, inst], ("tcc",)) is inst["tcc"] or _find([iso, avg, inst], ("tcc",)).attrs["GRIB_stepType"] == "instant"
    assert _find([iso], ("tcc",)) is None  # per-level cloud cover is not total cloud cover


def test_find_matches_height_level():
    t2 = _ds("t2m", ("latitude", "longitude"), ("heightAboveGround", 2.0))
    t10 = _ds("t2m", ("latitude", "longitude"), ("heightAboveGround", 10.0))
    got = _find([t10, t2], ("t2m",), coord="heightAboveGround", level=2)
    assert float(got["heightAboveGround"]) == 2.0


def test_slice_missing_variable_is_none():
    assert _slice(None, slice(None), slice(None)) is None


def test_rh_from_dewpoint():
    assert _rh_from_dewpoint(np.array(293.15), np.array(293.15)) == 100.0
    rh = float(_rh_from_dewpoint(np.array(303.15), np.array(293.15)))
    assert 50 < rh < 60  # 30 C with 20 C dewpoint is about 55 %
