import datetime as dt
import gzip
import struct

import numpy as np
import pytest

from volume import format as vf


def _volume(nz=4, ny=3, nx=5, seed=0):
    rng = np.random.default_rng(seed)
    levels = [float(z) for z in np.linspace(0, 3000, nz)]
    f = {}
    for name, spec in vf.FIELDS.items():
        shape = (nz, ny, nx) if spec.dims == ('z', 'y', 'x') else (ny, nx)
        if spec.dtype == 'float32':
            f[name] = rng.uniform(-80, 80, shape)
        else:
            f[name] = rng.uniform(spec.lo, spec.hi, shape)
    t0 = dt.datetime(2026, 11, 15, tzinfo=dt.timezone.utc)
    return vf.Volume('gfs', t0, t0 + dt.timedelta(hours=3), levels, {'type': 'latlon', 'dlat': 0.25, 'dlon': 0.25}, f)


def test_round_trip_within_half_a_step():
    vol = _volume()
    header, out = vf.decode(vf.encode(vol))
    assert header['format'] == 'nimbus-volume' and header['version'] == 1
    assert header['valid_time'] == '2026-11-15T03:00:00Z'
    assert header['grid']['nx'] == 5 and header['grid']['ny'] == 3
    for meta in header['fields']:
        name, spec = meta['name'], vf.FIELDS[meta['name']]
        a, b = vol.fields[name], out[name]
        if spec.dtype == 'float32':
            np.testing.assert_allclose(b, a, rtol=1e-6)
        elif spec.transform == 'linear':
            assert np.max(np.abs(b - a)) <= meta['encoding']['scale'] / 2 * 1.001, name
        else:  # sqrt: error is half a step in sqrt space
            err = np.abs(np.sqrt(b) - np.sqrt(a))
            assert np.max(err) <= meta['encoding']['scale'] / 2 * 1.001, name


def test_missing_and_clipping():
    vol = _volume()
    vol.fields['temp'][0, 0, 0] = np.nan
    vol.fields['cloud_water'][1, 1, 1] = -1e-20   # WRF round-off
    vol.fields['cloud_water'][1, 1, 2] = 50.0     # above range
    vol.fields['u'][0, 0, 1] = -500.0
    _, out = vf.decode(vf.encode(vol))
    assert np.isnan(out['temp'][0, 0, 0])
    assert out['cloud_water'][1, 1, 1] == 0.0
    assert out['cloud_water'][1, 1, 2] == pytest.approx(10.0, rel=1e-4)
    assert out['u'][0, 0, 1] == pytest.approx(-100.0)
    assert np.isfinite(out['temp']).sum() == out['temp'].size - 1


def test_zero_is_exact_for_hydrometeors():
    vol = _volume()
    vol.fields['rain'][:] = 0.0
    _, out = vf.decode(vf.encode(vol))
    assert np.all(out['rain'] == 0.0)


def test_layout_magic_and_alignment():
    raw = gzip.decompress(vf.encode(_volume()))
    assert raw[:4] == b'NVOL'
    (hlen,) = struct.unpack('<I', raw[4:8])
    import json
    header = json.loads(raw[8:8 + hlen])
    for f in header['fields']:
        assert f['offset'] % 8 == 0


def test_validate_rejects_bad_volumes():
    vol = _volume()
    del vol.fields['temp']
    with pytest.raises(ValueError, match='temp'):
        vf.encode(vol)
    vol = _volume()
    vol.fields['rh'] = vol.fields['rh'][:-1]
    with pytest.raises(ValueError, match='rh'):
        vf.encode(vol)
    vol = _volume()
    vol.fields['bogus'] = vol.fields['t2']
    with pytest.raises(ValueError, match='bogus'):
        vf.encode(vol)
