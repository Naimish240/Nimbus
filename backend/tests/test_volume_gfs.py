"""GFS post-processor tests against a regional volume GRIB (GFS 2026-11-15 00z f004) and a
consistency check against the WRF run seeded from the same cycle."""
import os

import numpy as np
import pytest
import xarray as xr

from volume import format as vf
from volume.gfs import process_grib
from volume.wrf import process_wrfout

FIX = os.path.join(os.path.dirname(__file__), 'fixtures')
GRIB = os.path.join(FIX, 'gfsvol_20261115_t00z_f004.grib2')
WRF04 = os.path.join(FIX, 'wrfout_d01_20261115_04z.nc')
WRF03 = os.path.join(FIX, 'wrfout_d01_20261115_03z.nc')
BBOX = (76.0, 28.0, 80.0, 32.0)


def _iso(short):
    return xr.open_dataset(GRIB, engine='cfgrib', backend_kwargs={
        'indexpath': '', 'filter_by_keys': {'typeOfLevel': 'isobaricInhPa', 'shortName': short}})


@pytest.fixture(scope='module')
def vol():
    return process_grib(GRIB, BBOX)


def test_grid_orientation_and_extent(vol):
    lat, lon = vol.fields['lat'], vol.fields['lon']
    assert lat.shape == (17, 17)                     # 4 deg / 0.25 + 1
    assert np.all(np.diff(lat[:, 0]) > 0)            # south -> north
    assert np.all(np.diff(lon[0]) > 0)               # west -> east
    assert vol.bbox() == [76.0, 28.0, 80.0, 32.0]
    assert vol.valid_time.isoformat() == '2026-11-15T04:00:00+00:00'


def test_known_value_at_500_hpa():
    """At the exact height of a pressure level, the volume returns that level's value."""
    with _iso('gh') as gh, _iso('t') as t:
        lat, lon = 29.0, 78.0
        z500 = float(gh['gh'].sel(isobaricInhPa=500, latitude=lat, longitude=lon))
        t500 = float(t['t'].sel(isobaricInhPa=500, latitude=lat, longitude=lon)) - 273.15
    v = process_grib(GRIB, (lon, lat, lon, lat), levels_m=[z500])
    assert v.fields['temp'].shape == (1, 1, 1)
    assert v.fields['temp'][0, 0, 0] == pytest.approx(t500, abs=1e-4)


def test_heights_of_pressure_levels_increase():
    with _iso('gh') as gh:
        a = gh['gh'].sortby('isobaricInhPa', ascending=False).values
    assert np.all(np.diff(a, axis=0) > 0)


def test_below_ground_masking(vol):
    terrain = vol.fields['terrain']
    assert terrain.max() > 3000 and vol.fields['psfc'].min() < 700
    for k, zt in enumerate(vol.levels_m):
        t = vol.fields['temp'][k]
        assert np.all(np.isnan(t[terrain > zt]))
        assert np.all(np.isfinite(t[terrain <= zt]))


def test_surface_level_uses_2m_values(vol):
    # A target exactly at the terrain height of one point returns t2 there.
    j, i = 3, 4
    z = float(vol.fields['terrain'][j, i])
    lat, lon = float(vol.fields['lat'][j, i]), float(vol.fields['lon'][j, i])
    v = process_grib(GRIB, (lon, lat, lon, lat), levels_m=[z])
    assert v.fields['temp'][0, 0, 0] == pytest.approx(vol.fields['t2'][j, i], abs=1e-4)


def test_physical_ranges(vol):
    f = vol.fields
    for name in ('cloud_water', 'cloud_ice', 'rain', 'snow', 'precip_rate'):
        assert np.nanmin(f[name]) >= 0.0, name
    assert np.nanmax(f['cloud_fraction']) <= 1.0 and np.nanmax(f['cloud_cover']) <= 1.0
    assert np.nanmax(np.abs(f['w'])) < 10
    means = [np.nanmean(f['temp'][k]) for k, z in enumerate(vol.levels_m) if 1000 <= z <= 12000]
    assert np.all(np.diff(means) < 0)


def test_encodes(vol):
    header, out = vf.decode(vf.encode(vol))
    assert header['source'] == 'gfs' and header['grid']['projection']['type'] == 'latlon'
    assert set(vf.REQUIRED_FIELDS) <= set(out)


def test_consistent_with_wrf_from_same_cycle():
    """WRF started from this GFS cycle 4 h earlier, so the large-scale fields must agree."""
    w = process_wrfout(WRF04, prev_path=WRF03)
    lat, lon = w.fields['lat'], w.fields['lon']
    bbox = (float(lon.min()), float(lat.min()), float(lon.max()), float(lat.max()))
    g = process_grib(GRIB, bbox)
    assert g.levels_m == w.levels_m
    for zt, name, tol in ((5000, 'temp', 1.5), (10000, 'temp', 1.5), (10000, 'u', 3.0), (5000, 'rh', 15.0)):
        k = w.levels_m.index(zt)
        diff = abs(np.nanmean(g.fields[name][k]) - np.nanmean(w.fields[name][k]))
        assert diff < tol, f'{name} at {zt} m differs by {diff:.2f}'
    assert abs(np.nanmean(g.fields['psfc']) - np.nanmean(w.fields['psfc'])) < 10
