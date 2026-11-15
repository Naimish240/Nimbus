"""Column-wise interpolation from model levels to fixed heights, and shared thermodynamics."""
from __future__ import annotations

from typing import Dict, Sequence

import numpy as np

G = 9.80665            # m s-2
RD_CP = 287.04 / 1004.0  # R_d / c_p


def interp_to_heights(fields: Dict[str, np.ndarray], z_src: np.ndarray, targets: Sequence[float],
                      ground: np.ndarray, fill_below_lowest: bool = True) -> Dict[str, np.ndarray]:
    """Linearly interpolate each field from source levels to target heights, column by column.

    fields:   {name: (nk, ny, nx)} on the source levels. NaN marks an unusable source value.
    z_src:    (nk, ny, nx) heights of the source levels, m MSL. Need not be sorted; -inf or NaN
              marks a source level to ignore (for example a GFS pressure level below ground).
    targets:  target heights, m MSL, increasing.
    ground:   (ny, nx) terrain height. Targets below it are missing.
    fill_below_lowest: targets between ground and the lowest usable source level take the
              lowest level's value (WRF: the lowest mass level is ~25 m above ground).
              Otherwise they are missing.

    Returns {name: (len(targets), ny, nx)} float32, NaN = missing. Targets above the highest
    source level are missing.
    """
    z = np.where(np.isfinite(z_src), z_src, -np.inf).astype(np.float64)
    order = np.argsort(z, axis=0, kind='stable')   # ignored levels (-inf) sort to the bottom
    z = np.take_along_axis(z, order, axis=0)
    nk = z.shape[0]
    n_bad = np.isneginf(z).sum(axis=0)              # (ny, nx) index of the lowest usable level
    sorted_fields = {k: np.take_along_axis(np.asarray(v, dtype=np.float64), order, axis=0)
                     for k, v in fields.items()}

    lowest_z = np.take_along_axis(z, np.minimum(n_bad, nk - 1)[None], axis=0)[0]
    lowest_z = np.where(n_bad < nk, lowest_z, np.inf)
    top_z = z[-1]

    out = {k: np.full((len(targets),) + z.shape[1:], np.nan, dtype=np.float32) for k in fields}
    for t, zt in enumerate(targets):
        hi = (z <= zt).sum(axis=0)                   # first level strictly above zt
        hi_c = np.clip(hi, 1, nk - 1)
        lo_c = hi_c - 1
        z_lo = np.take_along_axis(z, lo_c[None], axis=0)[0]
        z_hi = np.take_along_axis(z, hi_c[None], axis=0)[0]
        with np.errstate(invalid='ignore', divide='ignore'):
            w = (zt - z_lo) / (z_hi - z_lo)
        inside = (zt >= lowest_z) & (zt <= top_z) & np.isfinite(z_lo)
        below = (zt < lowest_z) & (zt >= ground) & fill_below_lowest & (n_bad < nk)
        above_ground = zt >= ground
        for k, v in sorted_fields.items():
            v_lo = np.take_along_axis(v, lo_c[None], axis=0)[0]
            v_hi = np.take_along_axis(v, hi_c[None], axis=0)[0]
            val = np.where(inside, v_lo + w * (v_hi - v_lo), np.nan)
            if fill_below_lowest:
                v_bottom = np.take_along_axis(v, np.minimum(n_bad, nk - 1)[None], axis=0)[0]
                val = np.where(below, v_bottom, val)
            out[k][t] = np.where(above_ground, val, np.nan)
    return out


def saturation_vapour_pressure_hpa(t_c: np.ndarray) -> np.ndarray:
    """Over water, Bolton (1980)."""
    return 6.112 * np.exp(17.67 * t_c / (t_c + 243.5))


def rh_from_mixing_ratio(q: np.ndarray, p_hpa: np.ndarray, t_c: np.ndarray) -> np.ndarray:
    """Relative humidity (%) over water from water vapour mixing ratio (kg/kg)."""
    es = saturation_vapour_pressure_hpa(t_c)
    ws = 0.622 * es / np.maximum(p_hpa - es, 1e-3)
    return np.clip(100.0 * q / ws, 0.0, 100.0)
