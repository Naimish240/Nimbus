"""The vectorized PoD functions must agree with the scalar ones."""
import datetime

import numpy as np

from utils import pod

T = datetime.datetime(2026, 11, 15, 7, 30, tzinfo=datetime.timezone.utc)


def test_solar_position_matches_scalar():
    rng = np.random.default_rng(1)
    lat, lon = rng.uniform(-80, 80, 200), rng.uniform(-180, 360, 200)
    elev, anti = pod.solar_position_grid(lat, lon, T)
    for i in range(200):
        e, _, a = pod.calc_solar_position(float(lat[i]), float(lon[i]), T)
        assert abs(elev[i] - e) < 0.011 and abs(((anti[i] - a) + 180) % 360 - 180) < 0.011


def test_rainbow_and_lightning_match_scalar():
    rng = np.random.default_rng(2)
    n = 2000
    precip = np.round(rng.choice([0, 0.05, 0.3, 2, 8], n) * rng.uniform(0, 2, n), 2)
    clouds = np.round(rng.uniform(0, 100, n), 1)
    rh = np.round(rng.uniform(0, 100, n), 1)
    elev = np.round(rng.uniform(-30, 80, n), 2)
    az = np.round(rng.uniform(0, 360, n), 2)
    cape = rng.choice([0, 50, 150, 500, 1500, 3000], n) * rng.uniform(0, 1.5, n)
    t2m = np.round(rng.uniform(-20, 40, n), 1)
    t_atm = np.round(rng.uniform(-40, 0, n), 1)
    t_atm[::7] = np.nan
    rb = pod.pod_rainbow_grid(precip, clouds, rh, elev, az)
    lt = pod.pod_lightning_grid(cape, precip, clouds, t2m, t_atm)
    for i in range(n):
        assert rb[i] == pod.calc_pod_rainbow(precip[i], clouds[i], rh[i], elev[i], az[i])["pod"]
        ta = None if np.isnan(t_atm[i]) else float(t_atm[i])
        assert lt[i] == pod.calc_pod_lightning(cape[i], precip[i], clouds[i], float(t2m[i]), ta)["pod"]
