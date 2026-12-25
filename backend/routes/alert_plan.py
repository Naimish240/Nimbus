"""Turns sky events into a phone's notifications: when each one fires, its words, and when the phone
should ask again. All of it is here so that the Android and iPhone code only fetches and schedules.

Times are the phone's: it sends its time zone and quiet hours with every request.
"""
from __future__ import annotations

import datetime as dt
from typing import List, Optional, Tuple
from zoneinfo import ZoneInfo

LEAD = dt.timedelta(minutes=30)
EVENING_HOUR = 20  # what happens early in the morning is announced the evening before
MORNING_TYPES = ("sunrise", "valley_fog", "cloud_sea")
MORNING_ENDS = 10  # local hour: fog that starts later gets the usual half hour
# UTC times at which phones ask. The 00Z GFS is complete about 04:45 and the daily WRF run starts then:
# the first check leaves it a few hours to finish, the second is for phones that missed the first.
FETCH_AT = (dt.time(8, 0), dt.time(14, 0))
RETRY = dt.timedelta(hours=1)  # while today's run is still going

Quiet = Optional[Tuple[int, int]]  # local hours, e.g. (22, 7)


def zone(name: Optional[str], lon: float) -> dt.tzinfo:
    """The named time zone, or solar time at the longitude if the name is not known."""
    try:
        return ZoneInfo(name or "")
    except (KeyError, ValueError, OSError):
        return dt.timezone(dt.timedelta(hours=round(lon / 15)))


def parse_quiet(text: Optional[str]) -> Quiet:
    """"22-7" -> (22, 7). Empty, or the same hour twice: none. ValueError when it is not two hours."""
    if not text:
        return None
    a, b = (int(v) for v in text.split("-"))
    if not (0 <= a <= 23 and 0 <= b <= 23):
        raise ValueError(text)
    return None if a == b else (a, b)


def is_quiet(local: dt.datetime, quiet: Quiet) -> bool:
    if quiet is None:
        return False
    a, b = quiet
    return a <= local.hour < b if a < b else local.hour >= a or local.hour < b


def quiet_end(local: dt.datetime, quiet: Tuple[int, int]) -> dt.datetime:
    end = local.replace(hour=quiet[1], minute=0, second=0, microsecond=0)
    return end if end > local else end + dt.timedelta(days=1)


def _time(iso: str) -> dt.datetime:
    return dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))


def clock(t: dt.datetime) -> str:
    return f"{t.hour % 12 or 12}:{t:%M %p}"


def fire_at(e: dict, tz: dt.tzinfo, quiet: Quiet, now: dt.datetime) -> Optional[dt.datetime]:
    """When to announce an event, in local time; None when no allowed moment is left before it."""
    peak, now = _time(e["peak"]).astimezone(tz), now.astimezone(tz)
    sun = e["type"] in ("sunrise", "sunset")
    # What is left to see: the moment itself for the sun, else until the event is over.
    last = peak if sun else _time(e["end"]).astimezone(tz)
    begin = peak if sun else _time(e["start"]).astimezone(tz)
    if e["type"] in MORNING_TYPES and begin.hour < MORNING_ENDS and begin > now:
        evening = (begin - dt.timedelta(days=1)).replace(hour=EVENING_HOUR, minute=0, second=0, microsecond=0)
        if is_quiet(evening, quiet):  # quiet hours that start earlier: just before them
            evening = evening.replace(hour=quiet[0]) - dt.timedelta(minutes=15)
        if evening >= now:
            return evening
        if not is_quiet(now, quiet) and now.date() < begin.date():
            return now  # learnt of it later that evening
    at = max(now, begin - LEAD)
    if e["type"] == "stars" and is_quiet(at, quiet) and not is_quiet(now, quiet):
        # A sky that clears, or a moon that sets, during the quiet hours: say so just before them.
        eve = at.replace(hour=quiet[0], minute=0, second=0, microsecond=0)
        eve -= dt.timedelta(days=eve > at, minutes=15)
        return max(now, eve)
    if is_quiet(at, quiet):
        at = quiet_end(at, quiet)
    return at if at < last else None


def _words(e: dict, at: dt.datetime, tz: dt.tzinfo) -> Tuple[str, str]:
    start, peak, end = (_time(e[k]).astimezone(tz) for k in ("start", "peak", "end"))
    tomorrow = peak.date() > at.date() and e["type"] != "stars"  # a night is still tonight after midnight
    title = e["title"] + (" tomorrow" if tomorrow else "")
    if e["type"] in ("sunrise", "sunset"):
        return title, f"{e['level']}, around {clock(peak)}. {e['body']}"
    if e["type"] == "stars":
        span = f"until about {clock(end)}" if start <= at else f"from about {clock(start)} to {clock(end)}"
        return title, f"Clear and dark {span}. {e['body']}"
    if e["type"] in ("rainbow", "valley_fog", "cloud_sea"):
        return title, f"Best around {clock(peak)}. {e['body']}"
    when = f"until about {clock(end)}" if start <= at else f"from about {clock(start)} to {clock(end)}"
    return title, f"Forecast {when}, within about 10 km."


def notifications(events: List[dict], tz: dt.tzinfo, quiet: Quiet, now: dt.datetime) -> List[dict]:
    out = []
    for e in events:
        at = fire_at(e, tz, quiet, now)
        if at is None:
            continue
        title, body = _words(e, at, tz)
        out.append({"id": e["id"], "type": e["type"], "title": title, "body": body,
                    "at_ms": _ms(at), "until_ms": _ms(_time(e["end"])),
                    # What a tap opens.
                    "lat": e["lat"], "lon": e["lon"], "time_ms": _ms(_time(e["peak"])), "look_deg": e.get("look_deg")})
    return sorted(out, key=lambda n: n["at_ms"])


_LABELS = {"rainbow": "Rainbow chance", "lightning": "Storms likely", "valley_fog": "Valley fog likely",
           "cloud_sea": "Sea of clouds likely", "stars": "Clear stars"}


def widget_events(events: List[dict]) -> List[dict]:
    """What the home-screen widget draws: every event, also those that fall in the quiet hours. In order
    of time, but a storm comes before whatever it overlaps."""
    out = []
    for e in events:
        colour = str(e.get("tone", "")).capitalize()
        out.append({"id": e["id"], "type": e["type"], "score": e["score"],
                    "label": _LABELS.get(e["type"]) or f"{colour} {e['type']}",
                    "start_ms": _ms(_time(e["start"])), "time_ms": _ms(_time(e["peak"])), "end_ms": _ms(_time(e["end"])),
                    "lat": e["lat"], "lon": e["lon"], "look_deg": e.get("look_deg"),
                    **{k: e[k] for k in ("place", "tone", "moon_pct", "moon_waxing") if k in e}})

    def order(e: dict) -> Tuple[int, bool]:
        begin = e["start_ms"]
        if e["type"] == "lightning":
            begin = min([begin] + [o["start_ms"] for o in out if o["start_ms"] < e["end_ms"] and o["end_ms"] > begin])
        return begin, e["type"] != "lightning"

    return sorted(out, key=order)


def _ms(t: dt.datetime) -> int:
    return int(t.timestamp() * 1000)


def next_fetch(now: dt.datetime, waiting: bool) -> dt.datetime:
    """The next daily check, or sooner while today's run is late."""
    now = now.astimezone(dt.timezone.utc)
    slots = [dt.datetime.combine(now.date() + dt.timedelta(days=d), t, dt.timezone.utc) for d in (0, 1) for t in FETCH_AT]
    upcoming = next(s for s in slots if s > now)
    return min(upcoming, now + RETRY) if waiting and now >= slots[0] else upcoming
