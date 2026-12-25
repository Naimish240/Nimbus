"""Rainbow, lightning, sunrise and sunset scores over a WRF area, and GET /alerts."""
import datetime as dt
import os

import numpy as np
import pytest
from fastapi.testclient import TestClient

from routes import alerts
from volume import wrf as vwrf
from wrf import sky_events as sky

UTC = dt.timezone.utc
FIX = os.path.join(os.path.dirname(__file__), "fixtures")
LEVELS = np.arange(0, 16001, 500.0)
N = 61


def grid(rotation=0.0, dx_deg=0.05, n=N):
    j, i = np.mgrid[0:n, 0:n] - (n - 1) / 2
    a = np.radians(rotation)
    lat = 28.6 + dx_deg * (i * np.sin(a) + j * np.cos(a))
    lon = 77.2 + dx_deg * (i * np.cos(a) - j * np.sin(a)) / np.cos(np.radians(28.6))
    return sky.Grid(lat, lon)


def fields(**over):
    """A clear, dry, stable afternoon."""
    f = {k: np.zeros((N, N)) for k in ("precip_rate", "cloud_cover", "terrain")}
    f.update(t2=np.full((N, N), 25.0), rh2=np.full((N, N), 40.0), psfc=np.full((N, N), 1000.0))
    for k in ("cloud_water", "cloud_ice", "snow", "rain", "cloud_fraction"):
        f[k] = np.zeros((len(LEVELS), N, N))
    f["temp"] = np.broadcast_to((25 - 6 * LEVELS / 1000)[:, None, None], (len(LEVELS), N, N)).copy()
    f["rh"] = np.full((len(LEVELS), N, N), 30.0)
    f.update(over)
    return f


@pytest.mark.parametrize("rotation", [0, 25, -40])
def test_locate_finds_columns_on_rotated_grids(rotation):
    g = grid(rotation)
    jj, ii = np.mgrid[0:N, 0:N]
    j, i, inside = g.locate(g.lat, g.lon)
    assert (j == jj).all() and (i == ii).all() and inside.all()
    assert not g.locate(0.0, 0.0)[2]


def test_cape_matches_the_app():
    # Reference values from capeFromSounding in frontend/src/lib/phenomena.ts for the same soundings.
    t = np.stack([np.maximum(32 - 6.9 * (LEVELS - 200) / 1000, -75), np.maximum(20 - 5 * (LEVELS - 900) / 1000, -60)], 1)
    rh = np.stack([np.full(LEVELS.shape, 60.0), np.full(LEVELS.shape, 40.0)], 1)
    c = sky.cape(np.array([200.0, 900.0]), np.array([985.0, 910.0]), np.array([32.0, 20.0]), np.array([70.0, 50.0]),
                 LEVELS, t, rh)
    assert c == pytest.approx([8008.328, 0.0], abs=0.01)


def test_lightning_needs_cold_cloud():
    f = fields()
    assert sky.lightning_columns(f, LEVELS).max() == 0
    f["temp"] = np.broadcast_to((32 - 6.9 * LEVELS / 1000)[:, None, None], f["temp"].shape).copy()
    f["rh"][:], f["t2"][:], f["rh2"][:] = 60, 32, 70
    f["precip_rate"][:], f["cloud_cover"][:] = 8, 1
    assert sky.lightning_columns(f, LEVELS).max() == 0  # unstable and wet, but no ice in the cloud
    f["snow"][16, 30, 30] = 1.0
    out = sky.lightning_columns(f, LEVELS)
    assert out[30, 30] == 100 and (out > 0).sum() == 1


def test_rainbow_needs_rain_opposite_an_unblocked_low_sun():
    g = grid()
    elev, west = np.full((N, N), 20.0), np.full((N, N), 270.0)
    f = fields()
    f["precip_rate"][:, 33:36] = 3.0  # a rain band east of the centre
    here = lambda **k: sky.rainbow_scores({**f, **k}, g, k.pop("elev", elev), k.pop("az", west))[30, 30]  # noqa: E731
    assert here() > 90
    assert sky.rainbow_scores(f, g, elev, np.full((N, N), 90.0))[30, 30] == 0  # the sun is on the rain's side
    assert sky.rainbow_scores(f, g, np.full((N, N), 50.0), west).max() == 0  # too high
    assert sky.rainbow_scores(f, g, np.full((N, N), -1.0), west).max() == 0  # down
    cover = np.zeros((N, N))
    cover[:, :31] = 1.0
    assert here(cloud_cover=cover) == 0  # overcast towards the sun
    assert here(precip_rate=np.zeros((N, N))) == 0


def test_sunset_wants_high_cloud_and_a_gap_towards_the_sun():
    g = grid()
    outer = grid(dx_deg=0.2)
    elev, az = np.full((N, N), -1.0), np.full((N, N), 260.0)
    zero = np.zeros((N, N))

    def score(low=0.0, mid=0.0, high=0.0, west=0.0):
        far = zero.copy()
        far[:, :28] = west  # low cloud beyond the western horizon
        return sky.glow_scores((zero + low, zero + mid, zero + high), g, (far, zero, zero), outer, elev, az)[30, 30]

    assert score(high=0.5) == pytest.approx(100)
    assert score() == pytest.approx(15)  # a bare sky
    assert score(high=0.5, west=1.0) < 25  # the light is cut off
    assert score(high=0.5, low=1.0) < 15  # hidden by low cloud
    assert sky.glow_scores((zero, zero, zero + 0.5), g, (zero, zero, zero), outer, np.full((N, N), 30.0), az).max() == 0


def test_tone_is_pink_for_high_cloud_in_dry_air_and_golden_for_mid_cloud_in_haze():
    g, zero = grid(), np.zeros((N, N))
    dry, humid = fields(rh=np.full((len(LEVELS), N, N), 30.0)), fields(rh=np.full((len(LEVELS), N, N), 90.0))
    assert sky.tone((zero, zero, zero + 0.5), dry, LEVELS, g)[30, 30] == pytest.approx(100)
    assert sky.tone((zero, zero + 0.5, zero), humid, LEVELS, g)[30, 30] == pytest.approx(0)
    assert 40 < sky.tone((zero, zero + 0.3, zero + 0.3), fields(rh=np.full((len(LEVELS), N, N), 60.0)), LEVELS, g)[30, 30] < 60


def test_build_and_load_a_real_run(tmp_path):
    src = tmp_path / "out"
    src.mkdir()
    for h in ("03", "04"):
        os.symlink(os.path.join(FIX, f"wrfout_d01_20261115_{h}z.nc"), src / f"wrfout_d01_2026-11-15_{h}:00:00")
    vols = tmp_path / "vol"
    vwrf.process_run(str(src), str(vols))
    assert sky.load(str(vols)) is None  # not scored yet
    sky.build_run(str(vols))
    s = sky.load(str(vols))["d01"]
    assert [t.hour for t in s.times] == [3, 4]
    assert s.scores.shape[:2] == (2, len(sky.TYPES)) and s.scores.max() <= 100


# ── the API ──────────────────────────────────────────────────────────────────

NOW = dt.datetime(2026, 11, 15, 9, 7, tzinfo=UTC)  # sunset in Delhi is about 11:57 UTC


def run_scores(minutes=15, hours=5, start=NOW.replace(minute=0), tone=80, **points):
    """points: type -> {(hour, minute): score} at the grid's centre."""
    s = object.__new__(sky.RunScores)
    s.grid = grid()
    s.times = [start + dt.timedelta(minutes=m) for m in range(0, hours * 60 + 1, minutes)]
    s.tone = np.full((len(s.times), N, N), tone, np.uint8)
    s.scores = np.zeros((len(s.times), len(sky.TYPES), N, N), np.uint8)
    for kind, at in points.items():
        for (h, m), v in at.items():
            s.scores[s.times.index(NOW.replace(hour=h, minute=m)), sky.TYPES.index(kind), 30, 30] = v
    return s


@pytest.fixture
def api(monkeypatch):
    import main

    runs = []
    monkeypatch.setattr(alerts, "_now", lambda: NOW)
    monkeypatch.setattr(alerts, "_runs", lambda: runs)
    client = TestClient(main.app)

    def add(run_id, **kw):
        runs.append({"run_id": run_id, "run_name": run_id, "init_time": "2026111500", "scores": {"d01": run_scores(**kw)}})

    get = lambda q="": client.get("/alerts" + q)  # noqa: E731
    return add, get, runs


HERE = "?lat=28.6&lon=77.2"


def test_events_at_a_place(api):
    add, get, _ = api
    add("a", rainbow={(10, 15): 55, (10, 30): 80, (10, 45): 52, (11, 15): 40}, lightning={(9, 0): 90, (13, 0): 77},
        sunset={(11, 30): 20, (11, 45): 70, (12, 0): 85, (12, 15): 99})
    body = get(HERE).json()
    assert body["covered"] and body["pending_runs"] == []
    storm_now, bow, sunset, storm = body["events"]
    assert (storm_now["type"], storm_now["end"]) == ("lightning", "2026-11-15T09:15:00Z")  # still going on
    assert (bow["start"], bow["peak"], bow["end"], bow["score"]) == (
        "2026-11-15T10:15:00Z", "2026-11-15T10:30:00Z", "2026-11-15T11:00:00Z", 80)
    assert 50 < bow["look_deg"] < 75 and "Look" in bow["body"]  # away from a sun in the west-south-west
    # The step nearest the sunset counts (85), not the highest one; the time is the sunset itself.
    assert sunset["score"] == 85 and "2026-11-15T11:5" in sunset["peak"] and sunset["look"] == "west"
    assert (storm["score"], storm["level"], storm["look"]) == (77, "Severe", None)
    assert len({e["id"] for e in body["events"]}) == 4


def test_filters_and_bad_requests(api):
    add, get, _ = api
    add("a", rainbow={(10, 30): 80}, lightning={(13, 0): 60})
    kinds = lambda q: [e["type"] for e in get(HERE + q).json()["events"]]  # noqa: E731
    assert kinds("") == ["rainbow", "lightning"]
    assert kinds("&types=lightning") == ["lightning"]
    assert kinds("&min_score=70") == ["rainbow"]
    titles = [e["title"] for e in get(HERE + "&min_score=20").json()["events"]]
    assert titles == ["Good chance of a rainbow", "Thunderstorms likely"]
    assert kinds("&hours=2") == ["rainbow"]
    assert get("?lat=28.6").status_code == 400
    assert get("?types=aurora").status_code == 400
    far = get("?lat=-30&lon=20").json()
    assert far["covered"] is False and far["events"] == []


@pytest.mark.parametrize("tone, words", [(80, "Pink tones possible."), (10, "Golden tones possible."),
                                         (50, "Pink and golden tones possible.")])
def test_sunset_words_name_the_colour_and_direction(api, tone, words):
    add, get, _ = api
    add("a", sunset={(12, 0): 85}, tone=tone)
    (e,) = get(HERE).json()["events"]
    assert e["body"] == f"{words} Look west." or e["body"] == f"{words} Look south-west."
    (r,) = get().json()["runs"]
    assert words in r["events"][0]["body"]


def test_a_low_score_is_not_called_likely(api):
    add, get, _ = api
    add("a", sunset={(12, 0): 34})
    assert get(HERE).json()["events"] == []
    (e,) = get(HERE + "&min_score=20").json()["events"]
    assert "likely" not in e["title"] and e["level"] == "Muted"


def test_id_survives_a_newer_run_and_runs_do_not_interleave(api):
    add, get, runs = api
    add("old", rainbow={(10, 30): 80, (13, 30): 90}, hours=5)
    first = get(HERE).json()["events"]
    runs.clear()
    add("new", rainbow={(10, 45): 70}, hours=4)
    add("old", rainbow={(10, 0): 99, (13, 30): 90}, hours=5)
    second = get(HERE).json()["events"]
    assert [(e["run_id"], e["score"]) for e in second] == [("new", 70), ("old", 90)]
    assert [e["id"] for e in second] == [e["id"] for e in first]


def test_region_overview_and_pending_runs(api):
    add, get, runs = api
    add("a", rainbow={(10, 30): 80})
    runs.append({"run_id": "b", "run_name": None, "init_time": "x", "scores": None})
    body = get().json()
    assert body["pending_runs"] == ["b"]
    (r,) = body["runs"]
    (e,) = r["events"]
    assert (e["type"], e["score"], e["lat"], e["lon"]) == ("rainbow", 80, 28.6, 77.2)
    assert e["area_pct"] == 0.0  # one column of 61 x 61



# ── fog, seas of cloud, stars ────────────────────────────────────────────────

def hills():
    """A ridge at 1200 m along the middle column, valley floors at 400 m."""
    x = np.abs(np.arange(N) - 30)
    return np.broadcast_to(400 + 800 * np.clip(1 - x / 3, 0, 1), (N, N)).copy()


def foggy(**over):
    zero = np.zeros((N, N))
    return fields(**{"terrain": hills(), "u10": zero, "v10": zero, **over})


def test_fog_needs_calm_saturated_air_or_cloud_water():
    f = foggy()
    assert sky.fog_columns(f, LEVELS).max() == 0
    f["rh2"][:] = 99
    assert sky.fog_columns(f, LEVELS)[5, 5] == pytest.approx(80)
    assert sky.fog_columns({**f, "u10": np.full((N, N), 6.0)}, LEVELS).max() == 0  # wind mixes it away
    f["cloud_water"][1, 5, 5] = 0.2  # the 500 m level is 100 m above this ground
    assert sky.fog_columns(f, LEVELS)[5, 5] == 100


def test_valley_fog_wants_a_valley_and_daylight():
    g, day = grid(dx_deg=0.02), np.full((N, N), 5.0)
    fog = np.where(hills() < 500, 90.0, 0)
    assert sky.valley_fog_scores(fog, hills(), g, day)[30, 27] > 80
    assert sky.valley_fog_scores(fog, hills(), g, day)[30, 5] == 0  # a plain, far from the ridge
    assert sky.valley_fog_scores(fog, hills(), g, day - 30).max() == 0
    assert sky.valley_fog_scores(fog, np.full((N, N), 400.0), g, day).max() == 0
    assert sky.valley_fog_scores(fog, hills(), grid(dx_deg=0.2), day).max() == 0  # too coarse for valleys


def test_cloud_sea_is_seen_from_above_only():
    g, day = grid(dx_deg=0.02), np.full((N, N), 5.0)
    f = foggy()
    fog = np.where(hills() < 700, 90.0, 0)
    out = sky.cloud_sea_scores(fog, f, LEVELS, g, day)
    assert out[30, 30] > 90 and out[30, 10] == 0  # the ridge, and the valley inside the fog
    f["cloud_fraction"][4] = 1.0  # a deck at 2000 m: over everybody
    assert sky.cloud_sea_scores(np.zeros((N, N)), f, LEVELS, g, day).max() == 0
    assert sky.cloud_sea_scores(fog, foggy(), LEVELS, g, day - 30).max() == 0


@pytest.mark.parametrize("when, lit", [
    # Published phases: new moon 2024-04-08 (a solar eclipse), full 2025-03-14 (a lunar one), first quarter 2025-01-06.
    (dt.datetime(2024, 4, 8, 18, 21, tzinfo=UTC), 0.0), (dt.datetime(2025, 3, 14, 6, 55, tzinfo=UTC), 1.0),
    (dt.datetime(2025, 1, 6, 23, 56, tzinfo=UTC), 0.5)])
def test_moon_phase(when, lit):
    assert sky.moon_at(0, 0, when)[1] == pytest.approx(lit, abs=0.02)


def test_moon_stands_where_the_eclipsed_sun_was():
    t = dt.datetime(2024, 4, 8, 18, 18, tzinfo=UTC)  # totality over Dallas, sun about 64 deg up
    sun = sky.sun_at(np.array([[32.78]]), np.array([[-96.8]]), t)[0][0, 0]
    assert float(sky.moon_at(32.78, -96.8, t)[0]) == pytest.approx(sun, abs=2)


def test_stars_want_a_dark_clear_moonless_sky():
    g, night, none = grid(), np.full((N, N), -30.0), np.zeros((N, N))
    new, full = dt.datetime(2026, 1, 18, 19, 52, tzinfo=UTC), dt.datetime(2025, 3, 14, 18, 55, tzinfo=UTC)
    score = lambda f, e=night, t=new: sky.star_scores(f, LEVELS, none, g, e, t)[30, 30]  # noqa: E731
    assert score(fields()) > 95
    assert score(fields(), t=full) < 40
    assert score(fields(cloud_cover=np.ones((N, N)))) == 0
    assert score(fields(), e=np.full((N, N), -5.0)) == 0


def test_star_events_need_an_hour(api):
    add, get, _ = api
    night = {(13, m): 90 for m in (0, 15, 30, 45)}
    add("a", stars={**night, (14, 0): 90}, valley_fog={(10, 0): 70})
    fog, stars = get(HERE).json()["events"]
    assert fog["title"] == "Valley fog likely" and fog["look"] is None
    assert stars["title"] == "Good night for stars" and "moon" in stars["body"] and "20261115" in stars["id"]


# ── nearby ───────────────────────────────────────────────────────────────────

def test_nearby_finds_a_better_spot(api):
    add, _, runs = api
    client = TestClient(__import__("main").app)
    ask = lambda q="": client.get("/alerts/nearby" + HERE + q).json()  # noqa: E731
    assert ask()["covered"] is False
    add("a", rainbow={(10, 30): 55})
    s = runs[0]["scores"]["d01"]
    k = s.times.index(NOW.replace(hour=10, minute=45))
    s.scores[k, 0, 32, 32] = 90  # about 15 km to the north-east
    s.scores[k, 0, 50, 30] = 95  # 111 km north
    s.scores[k, 1, 32, 32] = 90
    body = ask()
    (spot,) = body["spots"]  # no lightning
    assert (spot["type"], spot["score"], spot["here"], spot["direction"]) == ("rainbow", 90, 55, "north-east")
    assert 14 < spot["distance_km"] < 17 and spot["time"] == "2026-11-15T10:45:00Z"
    assert ask("&radius_km=10")["spots"] == []
    s.scores[k, 0, 30, 30] = 85
    assert ask()["spots"] == []  # no better than here


def test_nearby_prefers_the_finest_domain_for_each_spot(api):
    _, _, runs = api
    outer, inner = run_scores(), run_scores()
    inner.grid = grid(dx_deg=0.01)  # about 33 km to each side
    k = outer.times.index(NOW.replace(hour=11, minute=0))
    outer.scores[k, 0, 32, 32] = 99  # inside the nest, which does not agree
    outer.scores[k, 0, 30, 38] = 80  # beyond it
    runs.append({"run_id": "a", "run_name": "a", "init_time": "x", "scores": {"d01": outer, "d02": inner}})
    (spot,) = TestClient(__import__("main").app).get("/alerts/nearby" + HERE).json()["spots"]
    assert (spot["score"], spot["domain"], spot["direction"]) == (80, "d01", "east")
