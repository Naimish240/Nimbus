"""IFS volumes: clouds estimated from humidity and scaled to IFS's own layer cloud cover."""
import glob
import os

import numpy as np
import pytest

from volume import ifs


def test_cloud_likelihood_rises_with_humidity():
    t = np.full(5, 15.0)
    f = ifs.cloud_likelihood(np.array([50, 80, 90, 99, 100.0]), t)
    assert f[0] == 0 and f[1] == 0 and 0 < f[2] < f[3] < f[4] <= 1


def test_ice_clouds_form_below_water_saturation():
    # 85 % RH (w.r.t. water) at -30 C is supersaturated w.r.t. ice: cloud there, not at +10 C.
    assert ifs.cloud_likelihood(np.array([85.0]), np.array([-30.0]))[0] > 0.5
    assert ifs.cloud_likelihood(np.array([85.0]), np.array([10.0]))[0] < 0.4


def test_layer_cover_sets_the_amount():
    p = np.array([1000, 850, 700, 500, 300, 200.0])
    cf = np.zeros((6, 1, 1))
    cf[1] = 0.4     # humid at 850 (low layer)
    cover = {"lcc": np.array([[0.8]]), "mcc": np.array([[0.0]]), "hcc": np.array([[0.5]])}
    out = ifs.layer_scaled(cf, p, cover)
    assert out[1, 0, 0] == pytest.approx(0.8)        # low layer peak = IFS low cloud cover
    assert out[2, 0, 0] == 0 and out[3, 0, 0] == 0   # no medium cloud
    assert out[4:, 0, 0].max() == pytest.approx(0.5)  # IFS has high cloud though RH shows none


IFS = sorted(glob.glob(os.path.join(os.path.dirname(__file__), "..", "data", "IFS", "*-3h-oper-fc.grib2")))


@pytest.mark.skipif(not IFS, reason="no IFS file on disk")
def test_real_ifs_volume():
    path = IFS[-1]
    step0 = path.replace("-3h-", "-0h-")
    vol = ifs.process_grib(path, (73.2, 24.6, 81.2, 32.6), step0 if os.path.exists(step0) else None)
    vol.validate()
    assert vol.extra["clouds"] == "estimated" and vol.source == "ifs"
    t2 = vol.fields["t2"]
    assert np.nanmin(t2) > -60 and np.nanmax(t2) < 55
    assert 0 <= np.nanmax(vol.fields["cloud_fraction"]) <= 1
