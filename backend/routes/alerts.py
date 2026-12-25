"""GET /alerts: upcoming sky events (rainbows, lightning, sunrises, sunsets, valley fog, seas of cloud,
starry nights) over the WRF region, for notifications.

The scores behind it (wrf/sky_events.py) are computed when a WRF run completes, so a request only
reads them. With lat and lon: the events at that place. Without: per run, when and where in its area
each kind of event is likeliest. Times are UTC; the client words them in the user's time zone.

An event's ``id`` stays the same when a newer run forecasts it again, so a sender can remember which
ones it has already announced.

GET /alerts/notifications is what the phone apps call: the same events, already turned into
notifications for the phone's time zone and quiet hours (routes/alert_plan.py), for up to MAX_PLACES places.

GET /alerts/nearby: where within a drive each kind of event is likelier than at the place itself.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Dict, List, Optional, Tuple

import numpy as np
from fastapi import APIRouter, HTTPException, Query

from routes import alert_plan
from utils import forecast_files as ff
from utils.pod import calc_solar_position
from wrf import settings as cfg
from wrf import sky_events as sky

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/alerts", tags=["alerts"])

# Scores from which an event is worth a notification. First guesses: tune against real skies.
MIN_SCORE = {"rainbow": 50, "lightning": 50, "sunrise": 60, "sunset": 60, "valley_fog": 60, "cloud_sea": 60, "stars": 75}
MIN_STARS = dt.timedelta(hours=1)  # a shorter gap in the cloud is not a night for stars
MAX_PLACES = 8
# Nearby: a spot has to beat the place itself by this much, and a kilometre further costs this many points.
NEARBY_GAIN, NEARBY_COST_PER_KM = 10, 0.2
# Steps above the threshold this close together are one event.
MERGE_GAP = dt.timedelta(minutes=60)
_COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]

Step = Tuple[dt.datetime, float, float, float, dict]  # time, score, lat, lon, extra


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def compass(deg: float) -> str:
    return _COMPASS[round((deg % 360) / 45) % 8]


def _level(kind: str, score: float) -> str:
    if kind in ("sunrise", "sunset"):
        return "Spectacular" if score >= 80 else "Vivid" if score >= 60 else "Some colour" if score >= 35 else "Muted"
    if kind == "lightning" and score >= 75:
        return "Severe"
    return "High" if score >= 50 else "Moderate" if score >= 25 else "Low"


def _tone(value: float) -> str:
    return "pink" if value >= 60 else "golden" if value <= 40 else "pink and golden"


def _text(kind: str, score: float, facing: Optional[str], colour: Optional[str] = None) -> Tuple[str, str]:
    """(title, body) without a clock time: only the client knows the user's time zone. Below the usual
    threshold (a caller may lower it) the wording is weaker."""
    likely = score >= MIN_SCORE[kind]
    if kind == "lightning":
        return ("Thunderstorms likely" if likely else "Thunderstorms possible",
                "The forecast has storms within about 10 km.")
    if kind == "rainbow":
        return "Good chance of a rainbow" if likely else "A rainbow is possible", f"Look {facing}, with the sun behind you."
    if kind == "valley_fog":
        return "Valley fog likely" if likely else "Valley fog possible", "In the valleys within about 10 km. Best seen from above."
    if kind == "cloud_sea":
        return "Sea of clouds likely" if likely else "A sea of clouds is possible", "Cloud should lie below you, over the lower ground around."
    if kind == "stars":
        return "Good night for stars" if likely else "Some stars tonight", "Find a spot away from city lights."
    return f"Vivid {kind} likely" if likely else f"Some colour possible at {kind}", f"{str(colour).capitalize()} tones possible. Look {facing}."


def sun_crossing(lat: float, lon: float, near: dt.datetime) -> dt.datetime:
    """The sunrise or sunset nearest to ``near`` (which has the sun close to the horizon)."""
    height = lambda m: calc_solar_position(lat, lon, near + dt.timedelta(minutes=m))[0] + 0.833  # noqa: E731
    m = min(range(-90, 91), key=lambda x: abs(height(x)))
    return (near + dt.timedelta(minutes=m)).replace(second=0, microsecond=0)


def _groups(kind: str, steps: List[Step], min_score: float) -> List[List[Step]]:
    """Runs of steps at or above the threshold. A sunrise or sunset is a single step a day."""
    out: List[List[Step]] = []
    for s in steps:
        if s[1] < min_score:
            continue
        if out and s[0] - out[-1][-1][0] <= MERGE_GAP:
            out[-1].append(s)
        else:
            out.append([s])
    return out


def _event(kind: str, group: List[Step], step: dt.timedelta, ident: str) -> dict:
    t, score, lat, lon, extra = max(group, key=lambda s: s[1])
    start, end, facing_deg = group[0][0], group[-1][0] + step, None
    if kind in ("sunrise", "sunset"):
        t = sun_crossing(lat, lon, t)
        start, end = t - dt.timedelta(minutes=20), t + dt.timedelta(minutes=20)
    if kind in ("rainbow", "sunrise", "sunset"):
        _, sun_az, anti = calc_solar_position(lat, lon, t)
        facing_deg = anti if kind == "rainbow" else sun_az
    facing = None if facing_deg is None else compass(facing_deg)
    title, body = _text(kind, score, facing, extra.get("tone"))
    if kind == "stars":
        height, lit = sky.moon_at(lat, lon, t)
        extra = {**extra, "moon_pct": int(round(100 * lit)) if height > 0 else 0,
                 "moon_waxing": bool(sky.moon_at(lat, lon, t + dt.timedelta(hours=12))[1] > lit)}
        body = ("The moon is down. " if height <= 0 else f"The moon is {extra['moon_pct']}% lit. ") + body
    return {"id": ident, "type": kind, "score": int(round(score)), "level": _level(kind, score),
            "start": ff.iso(start), "peak": ff.iso(t), "end": ff.iso(end),
            "lat": round(lat, 3), "lon": round(lon, 3),
            "look_deg": None if facing_deg is None else int(round(facing_deg)) % 360, "look": facing,
            "title": title, "body": body, **extra}


def _events(steps: Dict[str, List[Step]], step: dt.timedelta, thresholds: Dict[str, float], where: str,
            now: dt.datetime, until: dt.datetime) -> List[dict]:
    out = []
    for kind, series in steps.items():
        n: Dict[str, int] = {}
        for g in _groups(kind, series, thresholds[kind]):
            if kind == "stars" and g[-1][0] + step - g[0][0] < MIN_STARS:
                continue
            # A night belongs to its evening, by the sun: it must not change its id at midnight UTC.
            first = g[0][0] + dt.timedelta(hours=g[0][3] / 15 - 12) if kind == "stars" else g[0][0]
            day = f"{first:%Y%m%d}"
            n[day] = n.get(day, 0) + 1
            e = _event(kind, g, step, f"{kind}-{day}-{n[day]}-{where}")
            if dt.datetime.fromisoformat(e["end"].replace("Z", "+00:00")) > now and g[0][0] <= until:
                out.append(e)
    return sorted(out, key=lambda e: e["start"])


def _at_sun_height(kind: str, steps: List[Step], elev: List[float]) -> List[Step]:
    """For a sunrise or sunset keep, per event, the step with the sun nearest the horizon."""
    if kind not in ("sunrise", "sunset"):
        return steps
    out: List[Tuple[Step, float]] = []
    for s, e in zip(steps, elev):
        if abs(e) > sky.TWILIGHT_DEG or (calc_solar_position(s[2], s[3], s[0])[1] < 180) != (kind == "sunrise"):
            continue
        if out and s[0] - out[-1][0][0] <= dt.timedelta(hours=3):
            if abs(e) < out[-1][1]:
                out[-1] = (s, abs(e))
        else:
            out.append((s, abs(e)))
    return [s for s, _ in out]


def _spacing(times: List[dt.datetime]) -> dt.timedelta:
    return min((b - a for a, b in zip(times, times[1:])), default=dt.timedelta(hours=1))


def _runs() -> List[dict]:
    """Completed runs that have not ended, newest first, with their scores (None: still computing)."""
    from database.database import SessionLocal
    from database.models import WrfRuns

    with SessionLocal() as db:
        rows = [(r.id, r.name or (r.config or {}).get("name"), r.init_time) for r in
                db.query(WrfRuns).filter(WrfRuns.status == "COMPLETED").order_by(WrfRuns.init_time.desc()).all()]
    out = []
    for run_id, name, init in rows:
        scores = sky.load(cfg.volume_dir(run_id))
        if scores and max(s.times[-1] for s in scores.values()) < _now():
            continue
        out.append({"run_id": run_id, "run_name": name, "init_time": init, "scores": scores})
    return out


def at_place(lat: float, lon: float, runs: List[dict], thresholds: Dict[str, float], now: dt.datetime,
             until: dt.datetime) -> Tuple[bool, List[dict]]:
    """(covered, events) at a place, from the finest domain of the runs that cover it (then the newest
    run). Another run only adds the time after the better one ends, so runs are never interleaved."""
    found = []
    for age, r in enumerate(runs):
        for dom, s in (r["scores"] or {}).items():
            j, i, inside = s.grid.locate(lat, lon)
            if inside:
                found.append((round(s.grid.dx / 100), age, r, dom, s, int(j), int(i)))
    found.sort(key=lambda c: c[:2])
    steps: Dict[str, List[Step]] = {k: [] for k in thresholds}
    last, spacing = None, dt.timedelta(minutes=15)
    for _, _, r, dom, s, j, i in found:
        times = [(k, t) for k, t in enumerate(s.times) if last is None or t > last]
        if not times:
            continue
        spacing = max(spacing, _spacing(s.times))
        extra = {"run_id": r["run_id"], "run_name": r["run_name"], "domain": dom}
        for kind in thresholds:
            col = s.scores[:, sky.TYPES.index(kind), j, i]
            sun = kind in ("sunrise", "sunset")
            steps[kind] += [(t, float(col[k]), lat, lon, {**extra, "tone": _tone(s.tone[k, j, i])} if sun else extra)
                            for k, t in times]
        last = max(s.times[-1], last or s.times[-1])
    for kind in steps:
        steps[kind] = _at_sun_height(kind, steps[kind], [calc_solar_position(lat, lon, s[0])[0] for s in steps[kind]])
    return bool(found), _events(steps, spacing, thresholds, f"{lat:.2f},{lon:.2f}", now, until)


def over_region(r: dict, thresholds: Dict[str, float], now: dt.datetime, until: dt.datetime) -> List[dict]:
    """The events of one run's whole area: when any place reaches the threshold, and the best place.
    ``area_pct`` is the share of the domain that does at the peak."""
    # The outermost domain covers everything; a finer one is better where it reaches higher.
    steps: Dict[str, List[Step]] = {}
    outer = r["scores"]["d01"]
    for kind, limit in thresholds.items():
        n, series = sky.TYPES.index(kind), []
        for k, t in enumerate(outer.times):
            best = None
            for dom, s in r["scores"].items():
                if t not in s.times:
                    continue
                a = s.scores[s.times.index(t), n]
                j, i = np.unravel_index(int(a.argmax()), a.shape)
                if best is None or a[j, i] > best[1]:
                    best = (t, float(a[j, i]), float(s.grid.lat[j, i]), float(s.grid.lon[j, i]),
                            {"run_id": r["run_id"], "run_name": r["run_name"], "domain": dom,
                             **({"tone": _tone(s.tone[s.times.index(t), j, i])} if kind in ("sunrise", "sunset") else {})})
            best[4]["area_pct"] = round(100 * float((outer.scores[k, n] >= limit).mean()), 1)
            series.append(best)
        steps[kind] = series
    return _events(steps, _spacing(outer.times), thresholds, r["run_id"], now, until)


TYPES_HELP = "comma-separated: " + ",".join(sky.TYPES)


def _kinds(types: Optional[str]) -> List[str]:
    kinds = [t.strip().lower() for t in types.split(",") if t.strip()] if types else list(sky.TYPES)
    if not kinds or any(k not in sky.TYPES for k in kinds):
        raise HTTPException(status_code=400, detail=f"types must be among {', '.join(sky.TYPES)}")
    return kinds


def _wrap(lon: float) -> float:
    return round(((lon + 180.0) % 360.0) - 180.0, 6)


@router.get("")
def get_alerts(lat: Optional[float] = Query(None, ge=-90, le=90), lon: Optional[float] = Query(None, ge=-180, le=360),
               types: Optional[str] = Query(None, description=TYPES_HELP),
               min_score: Optional[int] = Query(None, ge=1, le=100, description="default: 50 to 75 by type"),
               hours: float = Query(24, gt=0, le=240, description="how far ahead to look")):
    """Upcoming sky events at a place, or over each WRF run's area when lat and lon are left out."""
    if (lat is None) != (lon is None):
        raise HTTPException(status_code=400, detail="give both lat and lon, or neither")
    thresholds = {k: min_score or MIN_SCORE[k] for k in _kinds(types)}
    now, runs = _now(), _runs()
    until = now + dt.timedelta(hours=hours)
    out = {
        "generated": ff.iso(now),
        "min_score": thresholds,
        # Runs that have finished but are not scored yet: ask again in a minute.
        "pending_runs": [r["run_id"] for r in runs if r["scores"] is None],
    }
    runs = [r for r in runs if r["scores"]]
    if lat is not None:
        lon = _wrap(lon)
        covered, events = at_place(lat, lon, runs, thresholds, now, until)
        return {**out, "lat": lat, "lon": lon, "covered": covered, "events": events}
    out["runs"] = []
    for r in runs:
        g = r["scores"]["d01"].grid
        out["runs"].append({"run_id": r["run_id"], "run_name": r["run_name"], "init_time": r["init_time"],
                            "bbox": [round(float(v), 3) for v in (g.lon.min(), g.lat.min(), g.lon.max(), g.lat.max())],
                            "events": over_region(r, thresholds, now, until)})
    return out


def _daily_run_waiting(now: dt.datetime) -> bool:
    """Is the newest daily WRF run still queued, running, or not scored yet?"""
    from database.database import SessionLocal
    from database.models import WrfRuns
    from wrf import daily

    with SessionLocal() as db:
        rows = [(r.id, r.status, r.init_time or "") for r in db.query(WrfRuns).all()
                if (r.config or {}).get("label") == daily.LABEL]
    if not rows:
        return False
    newest = max(init for _, _, init in rows)
    return any(status in ("QUEUED", "RUNNING") or (status == "COMPLETED" and sky.load(cfg.volume_dir(run_id)) is None)
               for run_id, status, init in rows if init == newest)


def _distance_km(lat: float, lon: float, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
    return np.hypot(lats - lat, (lons - lon) * np.cos(np.radians(lat))) * sky.M_PER_DEG / 1000


def _bearing(lat: float, lon: float, lat2: float, lon2: float) -> float:
    return float(np.degrees(np.arctan2((lon2 - lon) * np.cos(np.radians(lat)), lat2 - lat))) % 360


def best_nearby(scores: Dict[str, sky.RunScores], kind: str, lat: float, lon: float, radius_km: float,
                now: dt.datetime, until: dt.datetime) -> Optional[dict]:
    """The best place and time for ``kind`` within the radius in one run, and the best score at the place
    itself. Each spot is judged by the finest domain that covers it: domains score differently."""
    n, names = sky.TYPES.index(kind), list(scores)
    here, best = None, None
    for k in range(len(names) - 1, -1, -1):  # finest first
        s = scores[names[k]]
        j, i, inside = s.grid.locate(lat, lon)
        steps = [q for q, t in enumerate(s.times) if now - dt.timedelta(minutes=10) <= t <= until]
        if kind in ("sunrise", "sunset"):
            series = [(s.times[q], 0.0, lat, lon, {"q": q}) for q in steps]
            series = _at_sun_height(kind, series, [calc_solar_position(lat, lon, x[0])[0] for x in series])
            steps = [x[4]["q"] for x in series]
        if not steps:
            continue
        if here is None and inside:
            here = int(s.scores[steps, n, int(j), int(i)].max())
        km = _distance_km(lat, lon, s.grid.lat, s.grid.lon)
        usable = km <= radius_km
        if k + 1 < len(names):
            usable &= ~scores[names[k + 1]].grid.locate(s.grid.lat, s.grid.lon)[2]
        if not usable.any():
            continue
        jj, ii = np.nonzero(usable)
        near = s.scores[np.ix_(steps, [n])][:, 0][:, jj, ii].astype(float)
        worth = np.where(near > 0, near - NEARBY_COST_PER_KM * km[jj, ii], -np.inf)
        q, c = np.unravel_index(int(worth.argmax()), worth.shape)
        if np.isfinite(worth[q, c]) and (best is None or worth[q, c] > best[0]):
            best = (float(worth[q, c]), s.times[steps[q]], int(near[q, c]), float(s.grid.lat[jj[c], ii[c]]),
                    float(s.grid.lon[jj[c], ii[c]]), float(km[jj[c], ii[c]]), names[k])
    if best is None or here is None:
        return None
    _, t, score, la, lo, km, dom = best
    if kind in ("sunrise", "sunset"):
        t = sun_crossing(la, lo, t)
    deg = _bearing(lat, lon, la, lo)
    return {"type": kind, "score": score, "here": here, "level": _level(kind, score), "time": ff.iso(t),
            "lat": round(la, 3), "lon": round(lo, 3), "distance_km": round(km, 1), "bearing_deg": int(round(deg)) % 360,
            "direction": compass(deg), "domain": dom}


@router.get("/nearby")
def get_nearby(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=360),
               radius_km: float = Query(50, ge=5, le=150), types: Optional[str] = Query(None, description=TYPES_HELP),
               hours: float = Query(24, gt=0, le=72)):
    """Per kind of event, the spot nearby where it is worth going: likely there, and clearly likelier than
    at the place itself. Lightning is left out unless asked for: nobody should drive towards it."""
    kinds = _kinds(types) if types else [k for k in sky.TYPES if k != "lightning"]
    lon, now = _wrap(lon), _now()
    out = {"generated": ff.iso(now), "lat": lat, "lon": lon, "radius_km": radius_km, "covered": False, "spots": []}
    for r in _runs():
        if not r["scores"] or not any(s.grid.locate(lat, lon)[2] for s in r["scores"].values()):
            continue
        found = [best_nearby(r["scores"], k, lat, lon, radius_km, now, now + dt.timedelta(hours=hours)) for k in kinds]
        spots = [{**b, "run_id": r["run_id"]} for b in found
                 if b and b["score"] >= MIN_SCORE[b["type"]] and b["score"] >= b["here"] + NEARBY_GAIN]
        return {**out, "covered": True, "run_id": r["run_id"], "run_name": r["run_name"],
                "spots": sorted(spots, key=lambda b: b["time"])}
    return out


def storm_bearing(s: sky.RunScores, t: dt.datetime, lat: float, lon: float) -> Optional[int]:
    """Which way the storms are within 40 km; None when they are overhead or all around."""
    if t not in s.times:
        return None
    a = s.scores[s.times.index(t), sky.TYPES.index("lightning")].astype(float)
    w = np.where((_distance_km(lat, lon, s.grid.lat, s.grid.lon) <= 40) & (a >= MIN_SCORE["lightning"]), a, 0.0)
    if not w.sum():
        return None
    la, lo = float((w * s.grid.lat).sum() / w.sum()), float((w * s.grid.lon).sum() / w.sum())
    if float(_distance_km(lat, lon, np.array(la), np.array(lo))) < 5:
        return None
    return int(round(_bearing(lat, lon, la, lo))) % 360


def next_sunsets(lat: float, lon: float, now: dt.datetime, days: int = 3) -> List[dt.datetime]:
    """The coming sunsets; none where the sun does not set."""
    out = []
    for d in range(-1, days + 1):
        noon = dt.datetime.combine(now.date() + dt.timedelta(days=d), dt.time(12), dt.timezone.utc) - dt.timedelta(hours=lon / 15)
        t = noon + dt.timedelta(hours=6)
        for _ in range(4):  # each look reaches 90 minutes
            t = sun_crossing(lat, lon, t)
        if t > now and abs(calc_solar_position(lat, lon, t)[0] + 0.833) < 0.5:
            out.append(t)
    return out[:days]


def _places(text: Optional[str], lat: Optional[float], lon: Optional[float]) -> List[Tuple[float, float]]:
    if text is None:
        if lat is None or lon is None:
            raise HTTPException(status_code=400, detail="give places, or lat and lon")
        return [(lat, _wrap(lon))]
    try:
        out = [tuple(float(v) for v in p.split(",")) for p in text.split(";") if p]
        if not 1 <= len(out) <= MAX_PLACES or not all(len(p) == 2 and -90 <= p[0] <= 90 and -180 <= p[1] <= 360 for p in out):
            raise ValueError(text)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"places must be 1 to {MAX_PLACES} pairs, like 28.61,77.21;12.97,77.59")
    return [(la, _wrap(lo)) for la, lo in out]


@router.get("/notifications")
def get_notifications(lat: Optional[float] = Query(None, ge=-90, le=90), lon: Optional[float] = Query(None, ge=-180, le=360),
                      places: Optional[str] = Query(None, max_length=400, description="lat,lon pairs separated by ;"),
                      types: Optional[str] = Query(None, description=TYPES_HELP),
                      quiet: Optional[str] = Query(None, description="local hours without notifications, e.g. 22-7"),
                      tz: Optional[str] = Query(None, max_length=64, description="IANA time zone, e.g. Asia/Kolkata")):
    """What a phone should schedule for its places, and when it should ask again. While ``ready`` is
    false the newest run is not in yet: keep what is scheduled. ``place`` is the index of the place a
    notification is for; the phone knows its name, which is never sent here."""
    try:
        hours = alert_plan.parse_quiet(quiet)
    except ValueError:
        raise HTTPException(status_code=400, detail="quiet must be two hours, like 22-7")
    now, spots = _now(), _places(places, lat, lon)
    kinds, runs = _kinds(types), _runs()
    unscored = any(r["scores"] is None for r in runs)
    runs = [r for r in runs if r["scores"]]
    waiting = _daily_run_waiting(now)
    covered, planned, widget = [], [], []
    for n, (la, lo) in enumerate(spots):
        inside, events = at_place(la, lo, runs, MIN_SCORE, now, now + dt.timedelta(hours=48))
        covered.append(inside)
        wanted = [e for e in events if e["type"] in kinds]
        planned += [{**p, "place": n} for p in alert_plan.notifications(wanted, alert_plan.zone(tz, lo), hours, now)]
        by_run = {r["run_id"]: r["scores"] for r in runs}
        for e in events:
            if e["type"] == "lightning":
                peak = dt.datetime.fromisoformat(e["peak"].replace("Z", "+00:00"))
                e["look_deg"] = storm_bearing(by_run[e["run_id"]][e["domain"]], peak, la, lo)
            e["place"] = n
        widget += events
    return {"ready": not (waiting or unscored), "covered": any(covered), "covered_places": covered,
            # For the home-screen widget: all kinds of event, whichever are announced, and the sunsets
            # at the first place for a day with nothing to show.
            "events": alert_plan.widget_events(widget),
            "sunsets_ms": [int(t.timestamp() * 1000) for t in next_sunsets(*spots[0], now)],
            "notifications": sorted(planned, key=lambda p: p["at_ms"]),
            "next_fetch_ms": int(alert_plan.next_fetch(now, waiting or unscored).timestamp() * 1000)}
