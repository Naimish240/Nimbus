"""WRF terrain data is fetched on a fresh server and moved into place only when complete."""
import io
import os
import tarfile

import pytest

from wrf import geog
from wrf import settings as cfg


def _tar(path, mode, files):
    with tarfile.open(path, mode) as tf:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "DATA_DIR", str(tmp_path))
    monkeypatch.delenv("WRF_GEOG_AUTO", raising=False)
    return tmp_path


def fake_fetch(calls, fail=()):
    def fetch(url, dest):
        name = url.rsplit("/", 1)[1]
        calls.append(name)
        if name in fail:
            raise OSError("network down")
        if name == geog.LOW_RES_ARCHIVE:
            _tar(dest, "w:gz", {"WPS_GEOG_LOW_RES/topo_gmted2010_5m/index": b"x",
                                "WPS_GEOG_LOW_RES/albedo_modis/index": b"y"})
        else:
            folder = dict(geog.HIGH_RES)[name]
            _tar(dest, "w:bz2", {f"{folder}/index": b"z"})
    return fetch


def test_fetches_everything_once(data, geog_real_ensure):
    calls = []
    assert geog_real_ensure(fake_fetch(calls)) is True
    root = data / "geog" / "WPS_GEOG_LOW_RES"
    for d in ("topo_gmted2010_5m", "albedo_modis", "topo_gmted2010_30s", "modis_landuse_20class_30s_with_lakes"):
        assert (root / d / "index").exists()
    assert len(calls) == 3
    assert geog_real_ensure(fake_fetch(calls)) is True
    assert len(calls) == 3  # nothing missing: no second download
    assert not [d for d in os.listdir(data / "geog") if d.startswith(".geog-")]


def test_failed_high_res_still_allows_runs_and_retries_later(data, geog_real_ensure):
    calls = []
    assert geog_real_ensure(fake_fetch(calls, fail={"topo_gmted2010_30s.tar.bz2"})) is True
    assert not (data / "geog" / "WPS_GEOG_LOW_RES" / "topo_gmted2010_30s").exists()
    assert geog.missing() == ["topo_gmted2010_30s.tar.bz2"]
    geog_real_ensure(fake_fetch(calls))
    assert geog.missing() == []


def test_failed_low_res_blocks_runs(data, geog_real_ensure):
    assert geog_real_ensure(fake_fetch([], fail={geog.LOW_RES_ARCHIVE})) is False
    assert not (data / "geog" / "WPS_GEOG_LOW_RES").exists()  # nothing half-unpacked


def test_can_be_turned_off(data, geog_real_ensure, monkeypatch):
    monkeypatch.setenv("WRF_GEOG_AUTO", "0")
    calls = []
    assert geog_real_ensure(fake_fetch(calls)) is False
    assert calls == []
