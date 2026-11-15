"""WRF post-processor tests against a 40 x 30 window of the O1 Delhi run (2026-11-15 00z,
rows 45-84, columns 40-69: Delhi up into the Garhwal Himalaya)."""
import os

import numpy as np
import pytest
import xarray as xr

from volume import format as vf
from volume.vertical import G, RD_CP
from volume.wrf import crop_indices, destagger, earth_relative, process_wrfout

FIX = os.path.join(os.path.dirname(__file__), 'fixtures')
F03 = os.path.join(FIX, 'wrfout_d01_20261115_03z.nc')
F04 = os.path.join(FIX, 'wrfout_d01_20261115_04z.nc')


@pytest.fixture(scope='module')
def raw():
    with xr.open_dataset(F04, decode_times=False) as ds:
        yield {k: ds[k].values[0].astype(np.float64) for k in ds.variables if k not in ('Times', 'XTIME')}


@pytest.fixture(scope='module')
def vol():
    return process_wrfout(F04, prev_path=F03)


def test_destagger():
    a = np.array([[0.0, 2.0, 6.0]])
    np.testing.assert_allclose(destagger(a, 1), [[1.0, 4.0]])


def test_heights_increase_and_start_above_terrain(raw):
    z = destagger((raw['PH'] + raw['PHB']) / G, 0)
    assert np.all(np.diff(z, axis=0) > 0)
    agl = z[0] - raw['HGT']
    assert agl.min() > 5 and agl.max() < 60   # lowest mass level ~25 m above ground


def test_rotation_matches_grid_geometry(raw):
    """Grid +y must point along (-sin a, cos a) in (east, north), the convention earth_relative uses."""
    lat, lon = raw['XLAT'], raw['XLONG']
    d_north = np.radians(lat[2:, 1:-1] - lat[:-2, 1:-1])
    d_east = np.radians(lon[2:, 1:-1] - lon[:-2, 1:-1]) * np.cos(np.radians(lat[1:-1, 1:-1]))
    angle_geom = np.arctan2(-d_east, d_north)        # rotation of grid north from true north
    angle_wrf = np.arctan2(raw['SINALPHA'], raw['COSALPHA'])[1:-1, 1:-1]
    assert np.max(np.abs(angle_geom - angle_wrf)) < np.radians(0.2)
    # And earth_relative agrees with that direction for a purely grid-northward wind.
    ue, ve = earth_relative(np.zeros_like(lat), np.ones_like(lat), raw['COSALPHA'], raw['SINALPHA'])
    np.testing.assert_allclose(np.arctan2(-ue, ve)[1:-1, 1:-1], angle_geom, atol=np.radians(0.2))
    assert np.abs(angle_wrf).max() > np.radians(0.3)  # the test window is off the central meridian


def test_rotation_preserves_speed(raw):
    u = destagger(raw['U'], 2)
    v = destagger(raw['V'], 1)
    ue, ve = earth_relative(u, v, raw['COSALPHA'], raw['SINALPHA'])
    np.testing.assert_allclose(np.hypot(ue, ve), np.hypot(u, v), rtol=1e-6)


@pytest.mark.parametrize('j,i', [(0, 0), (5, 9), (20, 15), (39, 29)])
def test_known_values_against_hand_interpolation(raw, vol, j, i):
    z = destagger((raw['PH'] + raw['PHB']) / G, 0)[:, j, i]
    p = raw['P'][:, j, i] + raw['PB'][:, j, i]
    t_c = (raw['T'][:, j, i] + 300.0) * (p / 1e5) ** RD_CP - 273.15
    u = destagger(raw['U'], 2)[:, j, i]
    v = destagger(raw['V'], 1)[:, j, i]
    ca, sa = raw['COSALPHA'][j, i], raw['SINALPHA'][j, i]
    for k, zt in enumerate(vol.levels_m):
        got = vol.fields['temp'][k, j, i]
        if zt < raw['HGT'][j, i]:
            assert np.isnan(got)
            continue
        if zt < z[0]:
            assert got == pytest.approx(t_c[0], abs=1e-4)
            continue
        assert got == pytest.approx(np.interp(zt, z, t_c), abs=1e-4)
        u_e = np.interp(zt, z, u) * ca - np.interp(zt, z, v) * sa
        assert vol.fields['u'][k, j, i] == pytest.approx(u_e, abs=1e-3)


def test_below_ground_masking_over_mountains(vol):
    terrain = vol.fields['terrain']
    assert terrain.max() > 2500, 'fixture should include Himalayan terrain'
    for k, zt in enumerate(vol.levels_m):
        t = vol.fields['temp'][k]
        assert np.all(np.isnan(t[terrain > zt]))
        assert np.all(np.isfinite(t[terrain <= zt]))


def test_physical_ranges(vol):
    f = vol.fields
    for name in ('cloud_water', 'cloud_ice', 'rain', 'snow'):
        assert np.nanmin(f[name]) >= 0.0, name
    assert 0.0 <= np.nanmin(f['cloud_fraction']) and np.nanmax(f['cloud_fraction']) <= 1.0
    assert -90 < np.nanmin(f['temp']) and np.nanmax(f['temp']) < 50
    # Temperature falls with height on average (troposphere, 1-12 km).
    means = [np.nanmean(f['temp'][k]) for k, z in enumerate(vol.levels_m) if 1000 <= z <= 12000]
    assert np.all(np.diff(means) < 0)
    assert np.nanmax(np.abs(f['w'])) < 10


def test_rain_is_deaccumulated(raw, vol):
    with xr.open_dataset(F03, decode_times=False) as prev:
        acc_prev = prev['RAINNC'].values[0] + prev['RAINC'].values[0]
    expected = np.clip(raw['RAINNC'] + raw['RAINC'] - acc_prev, 0, None)  # 1 h apart
    np.testing.assert_allclose(vol.fields['precip_rate'], expected, atol=1e-6)
    assert vol.fields['precip_rate'].min() >= 0
    assert np.all(process_wrfout(F03).fields['precip_rate'] == 0)  # no previous time


def test_surface_fields(raw, vol):
    np.testing.assert_allclose(vol.fields['t2'], raw['T2'] - 273.15)
    np.testing.assert_allclose(vol.fields['psfc'], raw['PSFC'] / 100)
    assert vol.fields['lat'].shape == (40, 30)
    assert vol.valid_time.isoformat() == '2026-11-15T04:00:00+00:00'
    assert vol.init_time.isoformat() == '2026-11-15T00:00:00+00:00'


def test_crop_to_bbox(raw):
    lat, lon = raw['XLAT'], raw['XLONG']
    bbox = (77.5, 29.0, 78.5, 30.0)
    j0, j1, i0, i1 = crop_indices(lat, lon, bbox)
    inside = (lat >= 29) & (lat <= 30) & (lon >= 77.5) & (lon <= 78.5)
    assert inside[j0:j1, i0:i1].sum() == inside.sum()
    v = process_wrfout(F04, bbox=bbox)
    assert v.fields['temp'].shape[1:] == (j1 - j0, i1 - i0)
    with pytest.raises(ValueError):
        crop_indices(lat, lon, (0, 0, 1, 1))


def test_encodes(vol):
    header, out = vf.decode(vf.encode(vol))
    assert header['source'] == 'wrf' and header['grid']['projection']['type'] == 'lambert'
    assert 'refl' in out
