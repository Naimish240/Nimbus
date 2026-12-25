"""Namelists must not change by accident. The golden files are the ones the verified O1 run used
(100 x 100 at 9 km over Delhi, 6 h from GFS 2026-11-15 00z, CONUS physics, 3-hourly input), except that output
is now every 15 minutes (it was hourly).

To change a namelist on purpose, regenerate the golden files with the snippet at the bottom."""
import datetime as dt
import os
import re

import pytest

from wrf.namelist_generator import (OUTPUT_MINUTES_CHOICES, PHYSICS_PRESETS, TARGET_DX_CHOICES_M, chain_config,
                                    chain_dx, choose_projection, generate_namelist_input, generate_namelist_wps, time_step_s)

GOLDEN = os.path.join(os.path.dirname(__file__), "golden")
START = dt.datetime(2026, 11, 15, 0)


def delhi(**over):
    cfg = dict(start_time=START, end_time=START + dt.timedelta(hours=6), interval_h=3, center_lat=28.61,
               center_lon=77.21, grid_dx_m=9000, e_we=100, e_sn=100, physics_suite="CONUS")
    cfg.update(over)
    return cfg


def golden(name):
    with open(os.path.join(GOLDEN, name)) as f:
        return f.read()


def test_wps_namelist_matches_golden():
    assert generate_namelist_wps(delhi()) == golden("delhi_9km_conus.namelist.wps")


def test_input_namelist_matches_golden():
    assert generate_namelist_input(delhi()) == golden("delhi_9km_conus.namelist.input")


def test_metgrid_counts_stay_placeholders_for_run_wrf_to_fill():
    text = generate_namelist_input(delhi())
    for token in ("@NUM_METGRID_LEVELS@", "@NUM_METGRID_SOIL_LEVELS@", "@NUM_LAND_CAT@"):
        assert token in text  # only metgrid knows these; a wrong hardcoded value aborts real.exe


def test_input_interval_follows_the_staged_files():
    def interval(text):
        return int(re.search(r"interval_seconds\s*=\s*(\d+)", text).group(1))

    six = delhi(interval_h=6, end_time=START + dt.timedelta(hours=12))
    assert interval(generate_namelist_wps(delhi())) == interval(generate_namelist_input(delhi())) == 10800
    assert interval(generate_namelist_wps(six)) == interval(generate_namelist_input(six)) == 21600


@pytest.mark.parametrize("lat, proj", [(5, "mercator"), (28.6, "lambert"), (-40, "lambert"), (75, "polar")])
def test_projection_by_latitude(lat, proj):
    assert choose_projection(lat)["map_proj"] == proj


def test_cumulus_is_off_below_4_km():
    text = generate_namelist_input(delhi(grid_dx_m=3000))
    assert " cu_physics" in text
    line = next(l for l in text.splitlines() if l.strip().startswith("cu_physics"))
    assert line.split("=")[1].strip().strip(",") == "0"


def test_time_step_is_five_times_dx_in_km():
    line = next(l for l in generate_namelist_input(delhi()).splitlines() if l.strip().startswith("time_step"))
    assert line.split("=")[1].strip().strip(",") == "45"


def _values(text, key):
    line = next(l for l in text.splitlines() if l.split("=")[0].strip() == key)
    return [v.strip() for v in line.split("=")[1].strip().strip(",").split(",")]


def test_output_is_every_15_minutes_unless_asked_otherwise():
    assert _values(generate_namelist_input(delhi()), "history_interval") == ["15"]
    nested = delhi(output_minutes=30, **chain_config(2000, 120))
    assert _values(generate_namelist_input(nested), "history_interval") == ["30", "30", "30"]
    with pytest.raises(ValueError):
        generate_namelist_input(delhi(output_minutes=20))


@pytest.mark.parametrize("minutes", OUTPUT_MINUTES_CHOICES)
def test_time_steps_land_on_every_output_time(minutes):
    # WRF writes at the first step at or after an output time, so the step must divide the interval.
    for dx in [chain_dx(t)[0] for t in TARGET_DX_CHOICES_M] + [27000]:
        step = time_step_s(dx, minutes)
        assert minutes * 60 % step == 0
        assert 3.5 * dx / 1000 <= step <= 5 * dx / 1000  # stable, and not needlessly slow


@pytest.mark.parametrize("raw, want", [(None, 15), ("", 15), ("30", 30), ("60", 60), ("20", 15), ("x", 15)])
def test_output_minutes_setting(monkeypatch, raw, want):
    from wrf import settings

    monkeypatch.delenv("WRF_OUTPUT_MINUTES", raising=False)
    if raw is not None:
        monkeypatch.setenv("WRF_OUTPUT_MINUTES", raw)
    assert settings.load().output_minutes == want


def test_every_physics_preset_generates():
    for name in PHYSICS_PRESETS:
        assert generate_namelist_input(delhi(physics_suite=name))


def test_bad_run_lengths_are_refused():
    with pytest.raises(ValueError):
        generate_namelist_wps(delhi(end_time=START))
    with pytest.raises(ValueError):
        generate_namelist_wps(delhi(end_time=START + dt.timedelta(hours=4)))  # not a multiple of the input interval


# To regenerate after an intentional change (from backend/):
#   env/bin/python - <<'PY'
#   import tests.test_wrf_golden as t
#   from wrf.namelist_generator import generate_namelist_wps, generate_namelist_input
#   open('tests/golden/delhi_9km_conus.namelist.wps','w').write(generate_namelist_wps(t.delhi()))
#   open('tests/golden/delhi_9km_conus.namelist.input','w').write(generate_namelist_input(t.delhi()))
#   PY
