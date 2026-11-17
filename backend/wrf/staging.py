"""Stage the GFS input a run needs, inside its own run directory.

Each run has its own `input/` because the regional subset depends on the domain: two domains at
the same cycle need different files, so a shared per-cycle directory would be wrong.
"""
from __future__ import annotations

import datetime as dt
import os
from typing import Any, Callable, Dict, List, Optional

from wrf.settings import WrfSettings
from wrf.validation import INTERVAL_H, PAD_DEG, domain_half_width_deg


class StagingError(RuntimeError):
    """Input data for a run is missing or could not be fetched."""


def input_files(config: Dict[str, Any]) -> List[str]:
    """File names the run needs, one per input interval from f000 to the end."""
    start: dt.datetime = config["start_time"]
    hours = int((config["end_time"] - start).total_seconds() // 3600)
    return [f"gfs.t{start:%H}z.pgrb2.0p25.f{h:03d}" for h in range(0, hours + 1, INTERVAL_H)]


def download_bbox(config: Dict[str, Any]) -> Dict[str, float]:
    """Subregion to request: the domain plus padding, longitudes in 0..360 as NOMADS wants."""
    dx = int(config["grid_dx_m"])
    r = max(domain_half_width_deg(dx, int(config["e_we"])), domain_half_width_deg(dx, int(config["e_sn"]))) + PAD_DEG
    lat, lon = float(config["center_lat"]), float(config["center_lon"]) % 360
    return {
        "left": round(lon - r, 2), "right": round(lon + r, 2),
        "bottom": round(max(lat - r, -90), 2), "top": round(min(lat + r, 90), 2),
    }


def _present(path: str) -> bool:
    return os.path.exists(path) and os.path.getsize(path) > 0


def stage_inputs(
    run_dir: str,
    config: Dict[str, Any],
    settings: WrfSettings,
    fetch: Optional[Callable[..., str]] = None,
    cancelled: Callable[[], bool] = lambda: False,
    log: Callable[[str], None] = lambda msg: None,
) -> str:
    """Make sure `<run_dir>/input` holds every needed GRIB file; returns that directory.

    Missing files are downloaded when WRF_AUTO_STAGE is on, otherwise the run fails with a message
    naming them. `fetch` is injectable for tests; it defaults to scripts/download_gfs_wrf.fetch.
    """
    in_dir = os.path.join(run_dir, "input")
    os.makedirs(in_dir, exist_ok=True)
    names = input_files(config)
    missing = [n for n in names if not _present(os.path.join(in_dir, n))]
    if missing and not settings.auto_stage:
        raise StagingError(f"GFS input is missing in {in_dir}: {', '.join(missing)}")
    if missing:
        if fetch is None:
            from scripts import download_gfs_wrf

            fetch = download_gfs_wrf.fetch
        start: dt.datetime = config["start_time"]
        bbox = download_bbox(config)
        log(f"Downloading GFS {start:%Y-%m-%d %H}z input: {len(missing)} of {len(names)} files missing")
        for i, name in enumerate(missing, 1):
            if cancelled():
                return in_dir
            hour = int(name[-3:])
            log(f"  GFS f{hour:03d} ({i}/{len(missing)})")
            try:
                fetch(f"{start:%Y%m%d}", f"{start:%H}", hour, bbox, in_dir)
            except Exception as e:  # noqa: BLE001 - report any download failure as a staging failure
                raise StagingError(
                    f"Could not download GFS {start:%Y-%m-%d %H}z f{hour:03d} ({e}). "
                    "NOMADS keeps about 10 days of cycles and publishes a cycle roughly 4 hours after its time."
                ) from e
    still = [n for n in names if not _present(os.path.join(in_dir, n))]
    if still and not cancelled():
        raise StagingError(f"GFS input does not cover the run: missing {', '.join(still)}")
    return in_dir
