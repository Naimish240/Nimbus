"""GFS 3D volumes for any place: the regional file when it covers the box, else an on-demand
NOMADS fetch for just that box (every user can pin anywhere)."""
import datetime as dt
import os

import pytest

from routes import volume as vroute
from scripts import download_gfs as dl


@pytest.fixture
def captured(monkeypatch):
    urls = []

    def fake_download(url, dest, **kw):
        urls.append(url)
        with open(dest, "wb") as f:
            f.write(b"GRIB fake")

    monkeypatch.setattr(dl, "download", fake_download)
    return urls


def test_box_across_the_meridian_keeps_signed_longitudes(tmp_path, captured):
    out = dl.fetch_gfs_volume_hour("20261116", "00", 12, bbox=(-4.25, 47.75, 4.25, 56.25),
                                   out_file=str(tmp_path / "a.grib2"), raise_errors=True)
    assert out and "leftlon=-4.25&rightlon=4.25" in captured[-1]


def test_other_boxes_use_0_to_360(tmp_path, captured):
    dl.fetch_gfs_volume_hour("20261116", "00", 12, bbox=(-100.0, 30.0, -90.0, 40.0),
                             out_file=str(tmp_path / "b.grib2"), raise_errors=True)
    assert "leftlon=260.0&rightlon=270.0" in captured[-1]


class Cycle:
    init = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)


def test_regional_file_only_when_it_covers_the_box(tmp_path, monkeypatch, captured):
    monkeypatch.setattr(vroute, "volume_bbox", lambda: (69.0, 20.0, 85.0, 37.0))
    monkeypatch.setattr(dl, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(vroute.ff, "DATA_DIR", str(tmp_path))
    regional = dl.volume_file_path("20261116", "00", 3)
    os.makedirs(os.path.dirname(regional))
    open(regional, "wb").write(b"GRIB")

    assert vroute._volume_grib(Cycle, 3, (72.0, 22.0, 80.0, 30.0)) == regional
    assert captured == []
    far = vroute._volume_grib(Cycle, 3, (136.0, 32.0, 144.0, 40.0))  # Tokyo: fetched on demand
    assert "ondemand" in far and os.path.exists(far) and len(captured) == 1
    assert vroute._volume_grib(Cycle, 3, (136.0, 32.0, 144.0, 40.0)) == far  # then cached
    assert len(captured) == 1
