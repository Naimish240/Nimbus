"""When and how sky events become notifications on a phone (routes/alert_plan.py, /alerts/notifications)."""
import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from routes import alert_plan as plan
from routes import alerts
from tests.test_sky_events import NOW, api  # noqa: F401  (fixture)

UTC, IST = dt.timezone.utc, ZoneInfo("Asia/Kolkata")
NIGHT = (22, 7)


def ist(day, h, m=0):
    return dt.datetime(2026, 11, day, h, m, tzinfo=IST)


def event(kind, start, peak, end):
    iso = lambda t: t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    return {"id": f"{kind}-1", "type": kind, "level": "Vivid", "title": f"Vivid {kind} likely", "body": "Look west.",
            "start": iso(start), "peak": iso(peak), "end": iso(end), "lat": 28.6, "lon": 77.2}


def sun(kind, t):
    return event(kind, t - dt.timedelta(minutes=20), t, t + dt.timedelta(minutes=20))


@pytest.mark.parametrize("now, quiet, expected", [
    (ist(15, 14), NIGHT, ist(15, 20)),           # the evening before
    (ist(15, 14), (19, 7), ist(15, 18, 45)),     # quiet starts earlier: just before it
    (ist(15, 21), NIGHT, ist(15, 21)),           # learnt of after 20:00
    (ist(15, 23), (22, 5), ist(16, 6, 15)),      # too late that evening: half an hour before
    (ist(15, 23), (22, 6), ist(16, 6, 15)),
    (ist(15, 23), NIGHT, None),                  # quiet until after it
    (ist(16, 7), None, None),                    # over
])
def test_sunrise(now, quiet, expected):
    assert plan.fire_at(sun("sunrise", ist(16, 6, 45)), IST, quiet, now) == expected


def test_others_come_half_an_hour_ahead():
    sunset = sun("sunset", ist(15, 17, 27))
    assert plan.fire_at(sunset, IST, NIGHT, ist(15, 14)) == ist(15, 16, 57)
    assert plan.fire_at(sunset, IST, NIGHT, ist(15, 17, 10)) == ist(15, 17, 10)
    assert plan.fire_at(sunset, IST, NIGHT, ist(15, 17, 30)) is None
    bow = event("rainbow", ist(16, 7, 15), ist(16, 7, 30), ist(16, 8))
    assert plan.fire_at(bow, IST, NIGHT, ist(15, 14)) == ist(16, 7)  # held until the quiet hours end
    storm = event("lightning", ist(16, 1), ist(16, 2), ist(16, 3))
    assert plan.fire_at(storm, IST, NIGHT, ist(15, 14)) is None
    assert plan.fire_at(storm, IST, None, ist(15, 14)) == ist(16, 0, 30)


def test_words_use_the_phones_clock():
    out = plan.notifications([sun("sunrise", ist(16, 6, 45)), event("lightning", ist(15, 15), ist(15, 16), ist(15, 17))],
                             IST, NIGHT, ist(15, 14))
    storm, sunrise = out
    assert sunrise["title"] == "Vivid sunrise likely tomorrow"
    assert sunrise["body"] == "Vivid, around 6:45 AM. Look west."
    assert storm["body"] == "Forecast from about 3:00 PM to 5:00 PM, within about 10 km."
    assert sunrise["at_ms"] == ist(15, 20).timestamp() * 1000


def test_quiet_hours_and_zones():
    assert plan.parse_quiet("22-7") == (22, 7) and plan.parse_quiet("") is None and plan.parse_quiet("8-8") is None
    for bad in ("x", "22", "22-25", "1-2-3"):
        with pytest.raises(ValueError):
            plan.parse_quiet(bad)
    assert plan.is_quiet(ist(15, 13), (13, 15)) and not plan.is_quiet(ist(15, 15), (13, 15))
    assert plan.zone("Asia/Kolkata", 0) == IST
    assert plan.zone("../etc/passwd", 77.2).utcoffset(None) == dt.timedelta(hours=5)
    assert plan.zone(None, -74).utcoffset(None) == dt.timedelta(hours=-5)


@pytest.mark.parametrize("hhmm, waiting, expected", [
    ((5, 0), False, (8, 0)), ((5, 0), True, (8, 0)),   # the run has just begun: not before 08:00
    ((8, 1), False, (14, 0)), ((8, 1), True, (9, 1)), ((13, 30), True, (14, 0)), ((20, 0), True, (21, 0)),
])
def test_two_checks_a_day_and_hourly_only_while_a_run_is_late(hhmm, waiting, expected):
    at = lambda h, m: dt.datetime(2026, 11, 15, h, m, tzinfo=UTC)  # noqa: E731
    assert plan.next_fetch(at(*hhmm), waiting) == at(*expected)


def test_checks_go_on_the_next_day():
    assert plan.next_fetch(dt.datetime(2026, 11, 15, 14, tzinfo=UTC), False) == dt.datetime(2026, 11, 16, 8, tzinfo=UTC)


def test_endpoint(api, monkeypatch):  # noqa: F811
    add, get, _ = api
    waiting = False
    monkeypatch.setattr(alerts, "_daily_run_waiting", lambda now: waiting)
    add("a", rainbow={(10, 30): 80}, lightning={(13, 0): 90}, sunset={(12, 0): 55})
    q = "/notifications?lat=28.6&lon=77.2&tz=Asia/Kolkata&quiet=22-7"
    body = get(q).json()
    assert body["ready"] and body["covered"]
    assert [n["type"] for n in body["notifications"]] == ["rainbow", "lightning"]  # a 55 sunset is not vivid
    assert "4:00 PM" in body["notifications"][0]["body"]
    assert body["next_fetch_ms"] == NOW.replace(hour=14, minute=0).timestamp() * 1000
    assert [n["type"] for n in get(q + "&types=lightning").json()["notifications"]] == ["lightning"]
    waiting = True
    body = get(q).json()
    assert not body["ready"] and body["next_fetch_ms"] == (NOW + dt.timedelta(hours=1)).timestamp() * 1000
    assert get("/notifications?lat=28.6&lon=77.2&quiet=late").status_code == 400
    assert get("/notifications?lat=28.6").status_code == 400


def test_morning_fog_is_announced_the_evening_before():
    fog = event("valley_fog", ist(16, 6, 15), ist(16, 7), ist(16, 9))
    assert plan.fire_at(fog, IST, NIGHT, ist(15, 14)) == ist(15, 20)
    noon = event("cloud_sea", ist(16, 12), ist(16, 13), ist(16, 14))
    assert plan.fire_at(noon, IST, NIGHT, ist(15, 14)) == ist(16, 11, 30)
    assert plan.fire_at(fog, IST, NIGHT, ist(16, 7, 30)) == ist(16, 7, 30)  # already there, still worth it


def test_stars_during_quiet_hours_are_announced_before_them():
    early = event("stars", ist(15, 19), ist(15, 22), ist(16, 5))
    assert plan.fire_at(early, IST, NIGHT, ist(15, 14)) == ist(15, 18, 30)
    late = event("stars", ist(16, 1), ist(16, 3), ist(16, 5))  # the moon sets at 1
    assert plan.fire_at(late, IST, NIGHT, ist(15, 14)) == ist(15, 21, 45)
    (n,) = plan.notifications([{**late, "title": "Good night for stars", "body": "x"}], IST, NIGHT, ist(15, 14))
    assert n["title"] == "Good night for stars" and "from about 1:00 AM to 5:00 AM" in n["body"]


def test_several_places(api, monkeypatch):  # noqa: F811
    add, get, _ = api
    monkeypatch.setattr(alerts, "_daily_run_waiting", lambda now: False)
    add("a", rainbow={(10, 30): 80})
    body = get("/notifications?places=28.6,77.2;-30,20&tz=Asia/Kolkata").json()
    assert body["covered"] and body["covered_places"] == [True, False]
    assert [n["place"] for n in body["notifications"]] == [0]
    for bad in ("x", "1,2,3", "95,10", ";".join(["1,2"] * 9), ""):
        assert get(f"/notifications?places={bad}").status_code == 400
    assert get("/notifications").status_code == 400


def test_widget_events(api, monkeypatch):  # noqa: F811
    add, get, _ = api
    monkeypatch.setattr(alerts, "_daily_run_waiting", lambda now: False)
    add("a", rainbow={(10, 30): 80, (10, 45): 70}, lightning={(10, 45): 90}, sunset={(12, 0): 80})
    body = get("/notifications?places=28.6,77.2&tz=Asia/Kolkata&types=rainbow&quiet=0-23").json()
    assert body["notifications"] == []
    # The widget has every kind, in quiet hours too, and the storm before the rainbow it overlaps.
    kinds = [e["type"] for e in body["events"]]
    assert kinds == ["lightning", "rainbow", "sunset"]
    bow, sunset = body["events"][1:]
    assert 45 < bow["look_deg"] < 90 and bow["place"] == 0 and bow["start_ms"] <= bow["time_ms"] < bow["end_ms"]
    assert sunset["label"] == "Pink sunset"
    at = dt.datetime.fromtimestamp(body["sunsets_ms"][0] / 1000, IST)
    assert (at.hour, len(body["sunsets_ms"])) == (17, 3)


@pytest.mark.parametrize("lat, lon, n", [(60.0, 25.0, 3), (28.6, 77.2, 3), (-33.0, -70.0, 3), (78.0, 15.0, 0)])
def test_next_sunsets_in_june(lat, lon, n):
    now = dt.datetime(2026, 6, 21, 12, tzinfo=UTC)
    found = alerts.next_sunsets(lat, lon, now)
    assert len(found) == n and found == sorted(set(found)) and all(t > now for t in found)


def test_storm_bearing():
    import numpy as np
    from types import SimpleNamespace
    from wrf import sky_events as sky
    lat, lon = np.meshgrid(np.arange(28, 29.01, 0.05), np.arange(77, 78.01, 0.05), indexing="ij")
    a = np.zeros((1, len(sky.TYPES)) + lat.shape)
    s = SimpleNamespace(times=[NOW], scores=a, grid=SimpleNamespace(lat=lat, lon=lon))
    n = sky.TYPES.index("lightning")
    assert alerts.storm_bearing(s, NOW, 28.5, 77.5) is None
    a[0, n] = 90
    assert alerts.storm_bearing(s, NOW, 28.5, 77.5) is None  # all around
    a[0, n] = np.where((lat > 28.6) & (lon < 77.4), 90, 0)
    assert 300 < alerts.storm_bearing(s, NOW, 28.5, 77.5) < 345
