"""WRF static terrain data ("geog"): downloaded on the server when it is missing.

WPS geogrid needs terrain height, land use, soil and vegetation maps. They are not in git or in
the Docker image (about 4 GB unpacked), so the backend fetches them from UCAR the first time it
starts (in the background) and before a WRF run, if they are still missing:

  1. the mandatory low-resolution set -> data/geog/WPS_GEOG_LOW_RES      (150 MB download)
  2. 30-arc-second terrain             -> .../topo_gmted2010_30s           (183 MB)
  3. 30-arc-second MODIS land use      -> .../modis_landuse_20class_30s_with_lakes (33 MB)

2 and 3 give the ~2 km nest real terrain; runs detect them (namelist_generator.geog_data_res_for).
Each archive is unpacked into a temporary folder and moved into place in one rename, so a
half-unpacked dataset is never seen by a run. WRF_GEOG_AUTO=0 turns the download off.
"""
from __future__ import annotations

import logging
import os
import shutil
import tarfile
import tempfile
import threading
from typing import Callable, List, Optional, Tuple

from utils.http_download import download
from wrf import settings as cfg

logger = logging.getLogger(__name__)

BASE_URL = "https://www2.mmm.ucar.edu/wrf/src/wps_files/"
LOW_RES_DIR = "WPS_GEOG_LOW_RES"
# (archive, folder it creates inside WPS_GEOG_LOW_RES, required?)
HIGH_RES: List[Tuple[str, str]] = [
    ("topo_gmted2010_30s.tar.bz2", "topo_gmted2010_30s"),
    ("modis_landuse_20class_30s_with_lakes.tar.bz2", "modis_landuse_20class_30s_with_lakes"),
]
LOW_RES_ARCHIVE = "geog_low_res_mandatory.tar.gz"

_lock = threading.Lock()


def geog_root() -> str:
    return os.path.join(cfg.DATA_DIR, "geog")


def low_res_dir() -> str:
    return os.path.join(geog_root(), LOW_RES_DIR)


def low_res_ready() -> bool:
    # topo_gmted2010_5m is part of the mandatory set and is what geogrid reads first.
    return os.path.isdir(os.path.join(low_res_dir(), "topo_gmted2010_5m"))


def missing() -> List[str]:
    """Datasets still to fetch, in the order they are fetched."""
    out = [] if low_res_ready() else [LOW_RES_ARCHIVE]
    out += [a for a, d in HIGH_RES if not os.path.isdir(os.path.join(low_res_dir(), d))]
    return out


def _unpack(archive: str, into: str) -> None:
    mode = "r:bz2" if archive.endswith(".bz2") else "r:gz"
    with tarfile.open(archive, mode) as tf:
        # 'data' refuses absolute paths, links out of the folder and device files.
        tf.extractall(into, filter="data")


def _fetch(name: str, fetch: Callable[[str, str], None]) -> None:
    root = geog_root()
    os.makedirs(root, exist_ok=True)
    work = tempfile.mkdtemp(prefix=".geog-", dir=root)
    try:
        archive = os.path.join(work, name)
        logger.info("Geog: downloading %s", name)
        fetch(BASE_URL + name, archive)
        out = os.path.join(work, "out")
        os.makedirs(out)
        logger.info("Geog: unpacking %s", name)
        _unpack(archive, out)
        os.remove(archive)
        if name == LOW_RES_ARCHIVE:
            src, dest = os.path.join(out, LOW_RES_DIR), low_res_dir()
            if os.path.isdir(dest):
                # Only high-res folders were there (or a broken set): keep them, add the rest.
                for entry in os.listdir(src):
                    if not os.path.exists(os.path.join(dest, entry)):
                        os.rename(os.path.join(src, entry), os.path.join(dest, entry))
            else:
                os.rename(src, dest)
        else:
            folder = dict(HIGH_RES)[name]
            os.makedirs(low_res_dir(), exist_ok=True)
            os.rename(os.path.join(out, folder), os.path.join(low_res_dir(), folder))
        logger.info("Geog: %s ready", name)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def ensure(fetch: Optional[Callable[[str, str], None]] = None) -> bool:
    """Download whatever is missing. Returns True when the mandatory set is in place (the
    high-res sets are best effort: a run without them uses low-res terrain)."""
    if os.getenv("WRF_GEOG_AUTO", "1") == "0":
        return low_res_ready()
    fetch = fetch or (lambda url, dest: download(url, dest, timeout=300, attempts=4, backoff_s=30))
    with _lock:
        # Clear what an interrupted earlier attempt left behind.
        if os.path.isdir(geog_root()):
            for d in os.listdir(geog_root()):
                if d.startswith(".geog-"):
                    shutil.rmtree(os.path.join(geog_root(), d), ignore_errors=True)
        for name in missing():
            try:
                _fetch(name, fetch)
            except Exception:  # noqa: BLE001 - logged; the next start or run tries again
                logger.exception("Geog: %s failed", name)
                if name == LOW_RES_ARCHIVE:
                    return False
    return low_res_ready()


def ensure_in_background() -> None:
    if not missing():
        return
    threading.Thread(target=ensure, name="geog-setup", daemon=True).start()
