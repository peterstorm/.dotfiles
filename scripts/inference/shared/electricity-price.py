#!/usr/bin/env python3
"""Danish electricity prices for the stats page, and a Telegram warning before expensive hours.

What a kWh costs in Denmark, per 15-minute slot, all published a day ahead by Energinet
(api.energidataservice.dk, no key):

  spot           DayAheadPrices for the price area (DK2 for Copenhagen), DKK/MWh -> DKK/kWh
  grid           the grid company's time-of-day tariff (Radius Elnet "Nettarif C" for a household), by local hour
  transmission   Energinet "Transmissions nettarif" (40000)
  system         Energinet "Systemtarif" (41000)
  tax            "Elafgift" (EA-001)
  markup         the supplier's per-kWh markup (Altid Energi: none); a monthly subscription is not per kWh
  total          (sum of the above) * (1 + VAT)

All tariffs come from the same API (DatahubPricelist), so the full price needs no hand-copied numbers.

Files (``VLLM_STATS_DIR``, default /var/lib/vllm-stats):
  prices.csv        one row per slot with every component: the durable ledger the page prices energy with
  electricity.json  derived view: each day's median, its expensive windows, exchange rate, configuration
  alerts.json       which Telegram messages were sent, so each is sent once

``tick`` (every 15 minutes) fetches only when a needed day is missing: today, history back to the first power
reading, and tomorrow once it is due (Nord Pool publishes around 13:00 Danish time; until it is out, ``tick``
asks again every 30 minutes). Otherwise it makes no network call. Then it sends the messages that are due:
tomorrow's expensive windows once they are known, and a warning shortly before each window starts. A message is
marked sent only once Telegram accepts it, so a failed send is retried on the next tick.

Environment:
  ELPRICE_AREA            price area (default DK2)
  ELPRICE_GRID_OWNER      grid company as DataHub names it (default "Radius Elnet A/S")
  ELPRICE_GRID_CODE       its household tariff code (default DT_C_01, Radius "Nettarif C")
  ELPRICE_SUPPLIER        label only (default "Altid Energi")
  ELPRICE_SUPPLIER_NOTE   what the supplier charges outside the per-kWh price, shown on the page (default "")
  ELPRICE_MARKUP          supplier markup, DKK/kWh excl. VAT (default 0)
  ELPRICE_FACTOR          a slot is expensive at this multiple of its day's median (default 1.5)
  ELPRICE_LEAD_MINUTES    warn this long before a window starts (default 30)
  TELEGRAM_TOKEN          bot token (sealed; no token means alerts are logged, not sent)
  TELEGRAM_CHAT_ID        recipient
  VLLM_STATS_DIR          default /var/lib/vllm-stats

Functional core: everything above ``# --- imperative shell``. It takes data and the time as arguments and
returns values or ``Err``; it never reads a clock, a file or the network.
"""
import argparse
import bisect
import csv
import datetime as dt
import io
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Generic, NamedTuple, TypeVar, Union

T = TypeVar("T")

DIR = os.environ.get("VLLM_STATS_DIR", "/var/lib/vllm-stats")

API = "https://api.energidataservice.dk/dataset"
ECB = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
VAT = 0.25
PUBLISH_HOUR = 13  # Danish local hour from which tomorrow's prices are expected (and fetched)
RETRY_SECONDS = 1800  # while only tomorrow is missing, ask again at most this often
MIN_WINDOW_SECONDS = 1800  # a lone expensive quarter hour is noise, not a window worth a message
MAX_BACKFILL_DAYS = 400
SLOT = 900

# Energinet's charges, by DataHub code, with the name DataHub gives each: a row whose name differs is not ours.
ENERGINET = {"40000": "Transmissions nettarif", "41000": "Systemtarif", "EA-001": "Elafgift"}
COMPONENTS = ("spot", "grid", "transmission", "system", "tax", "markup")
COLUMNS = ["ts", "seconds", "area", *COMPONENTS, "vat", "total"]


# --- result ------------------------------------------------------------------


class Ok(NamedTuple, Generic[T]):
    value: T


class Err(NamedTuple):
    reason: str


Result = Union[Ok[T], Err]


# --- Danish time -------------------------------------------------------------
# Copenhagen is UTC+1, and UTC+2 from the last Sunday of March to the last Sunday of October (01:00 UTC both
# ways, the EU rule). Spelled out here so the core needs no time-zone database.


def _last_sunday_utc(year, month):
    last = dt.date(year, month + 1, 1) - dt.timedelta(days=1)  # month is March or October
    sunday = last - dt.timedelta(days=(last.weekday() + 1) % 7)
    return int(dt.datetime(sunday.year, sunday.month, sunday.day, 1, tzinfo=dt.timezone.utc).timestamp())


def dk_offset(ts):
    """Seconds Copenhagen is ahead of UTC at instant ``ts``."""
    year = dt.datetime.fromtimestamp(ts, dt.timezone.utc).year
    return 7200 if _last_sunday_utc(year, 3) <= ts < _last_sunday_utc(year, 10) else 3600


def dk_local(ts):
    """Copenhagen wall-clock time of ``ts``, as a naive datetime."""
    return dt.datetime.fromtimestamp(ts + dk_offset(ts), dt.timezone.utc).replace(tzinfo=None)


def dk_epoch(local):
    """The instant a Copenhagen wall-clock time names. In the repeated autumn hour, the first one."""
    for offset in (7200, 3600):
        ts = int(local.replace(tzinfo=dt.timezone.utc).timestamp()) - offset
        if dk_offset(ts) == offset:
            return ts
    return int(local.replace(tzinfo=dt.timezone.utc).timestamp()) - 3600  # the skipped spring hour


def dk_day(ts):
    return dk_local(ts).date()


def day_bounds(day):
    """[start, end) of a Copenhagen calendar day in epoch seconds: 23, 24 or 25 hours."""
    start = dk_epoch(dt.datetime(day.year, day.month, day.day))
    nxt = day + dt.timedelta(days=1)
    return start, dk_epoch(dt.datetime(nxt.year, nxt.month, nxt.day))


# --- parsing (wire data -> domain) -----------------------------------------------


class Spot(NamedTuple):
    start: int
    seconds: int
    dkk_per_kwh: float


class Charge(NamedTuple):
    """One DataHub price-list row: valid on [valid_from, valid_to), 24 prices by local hour (DKK/kWh, excl. VAT)."""
    code: str
    valid_from: int
    valid_to: Union[int, None]
    hourly: tuple

    def at(self, ts):
        return self.hourly[dk_local(ts).hour]


def _utc_epoch(text):
    return int(dt.datetime.fromisoformat(text).replace(tzinfo=dt.timezone.utc).timestamp())


def parse_spot(payload, area) -> Result:
    """DayAheadPrices records -> slots sorted by start, each lasting until the next (the last as long as its
    predecessor). DKK/MWh becomes DKK/kWh."""
    try:
        records = [r for r in payload["records"] if r.get("PriceArea") == area]
        points = sorted((_utc_epoch(r["TimeUTC"]), float(r["DayAheadPriceDKK"]) / 1000) for r in records)
    except (KeyError, TypeError, ValueError) as error:
        return Err(f"unreadable day-ahead prices: {error!r}")
    slots = []
    for i, (start, price) in enumerate(points):
        if i + 1 < len(points):
            seconds = points[i + 1][0] - start
        else:
            seconds = slots[-1].seconds if slots else SLOT
        slots.append(Spot(start, min(seconds, 3600), price))
    return Ok(slots)


def parse_charges(payload, grid_owner, grid_code) -> Result:
    """DatahubPricelist records -> the household grid tariff and Energinet's charges. A row with Price2..24 empty
    is a flat price. Validity is Danish local time in the source."""
    charges = []
    try:
        for r in payload["records"]:
            code = r.get("ChargeTypeCode")
            is_grid = code == grid_code and r.get("ChargeOwner") == grid_owner
            is_energinet = ENERGINET.get(code) == r.get("Note")
            if not (is_grid or is_energinet):
                continue
            first = float(r["Price1"])
            hourly = tuple(first if r.get(f"Price{h}") is None else float(r[f"Price{h}"]) for h in range(1, 25))
            valid_to = r.get("ValidTo")
            charges.append(Charge(
                "grid" if is_grid else code,
                dk_epoch(dt.datetime.fromisoformat(r["ValidFrom"])),
                dk_epoch(dt.datetime.fromisoformat(valid_to)) if valid_to else None,
                hourly,
            ))
    except (KeyError, TypeError, ValueError) as error:
        return Err(f"unreadable price list: {error!r}")
    return Ok(charges)


def parse_fx(xml_text) -> Result:
    """ECB daily reference rates -> (date, USD per DKK). Both are quoted per EUR."""
    date = re.search(r"time=['\"](\d{4}-\d{2}-\d{2})['\"]", xml_text)
    usd = re.search(r"currency=['\"]USD['\"]\s+rate=['\"]([\d.]+)['\"]", xml_text)
    dkk = re.search(r"currency=['\"]DKK['\"]\s+rate=['\"]([\d.]+)['\"]", xml_text)
    if not (date and usd and dkk):
        return Err("ECB rates lack a date, USD or DKK")
    return Ok({"date": date.group(1), "usdPerDkk": float(usd.group(1)) / float(dkk.group(1))})


# --- pricing -------------------------------------------------------------------


class Price(NamedTuple):
    """The full price of one slot, every component excl. VAT, and the total incl. VAT (DKK/kWh)."""
    start: int
    seconds: int
    area: str
    spot: float
    grid: float
    transmission: float
    system: float
    tax: float
    markup: float
    vat: float
    total: float


def charge_at(charges, code, ts):
    """The charge with this code in force at ``ts`` (the latest-starting one if rows overlap), or None."""
    live = [c for c in charges if c.code == code and c.valid_from <= ts and (c.valid_to is None or ts < c.valid_to)]
    return max(live, key=lambda c: c.valid_from).at(ts) if live else None


def compose(spots, charges, area, markup, vat=VAT) -> Result:
    """Every spot slot priced in full. A slot without one of the charges is an error, not a cheaper price."""
    prices = []
    for slot in spots:
        parts = {
            "grid": charge_at(charges, "grid", slot.start),
            "transmission": charge_at(charges, "40000", slot.start),
            "system": charge_at(charges, "41000", slot.start),
            "tax": charge_at(charges, "EA-001", slot.start),
        }
        missing = [name for name, value in parts.items() if value is None]
        if missing:
            return Err(f"no {', '.join(missing)} tariff in force at {dk_local(slot.start):%Y-%m-%d %H:%M}")
        net = slot.dkk_per_kwh + sum(parts.values()) + markup
        prices.append(Price(slot.start, slot.seconds, area, round(slot.dkk_per_kwh, 6), *(round(parts[k], 6) for k in
                            ("grid", "transmission", "system", "tax")), markup, vat, round(net * (1 + vat), 6)))
    return Ok(prices)


def merge(old, new):
    """The ledger with ``new`` slots added; a slot already there is replaced (prices are final once published,
    so this only matters if a tariff was corrected)."""
    by_start = {p.start: p for p in old}
    by_start.update({p.start: p for p in new})
    return [by_start[k] for k in sorted(by_start)]


# --- what to fetch ---------------------------------------------------------------


def day_complete(prices, day):
    start, end = day_bounds(day)
    starts = [p.start for p in prices]
    lo, hi = bisect.bisect_left(starts, start), bisect.bisect_left(starts, end)
    return sum(p.seconds for p in prices[lo:hi]) >= end - start


def fetch_window(prices, now, since_day):
    """The Danish days to fetch, as (first, last) inclusive, or None when nothing needed is missing.

    Needed: every day from ``since_day`` (the first power reading) through today, and tomorrow from
    PUBLISH_HOUR on. Before that hour tomorrow is not out yet, so its absence is not a reason to call."""
    today = dk_day(now)
    first = max(since_day, today - dt.timedelta(days=MAX_BACKFILL_DAYS))
    last = today + dt.timedelta(days=1) if dk_local(now).hour >= PUBLISH_HOUR else today
    missing = [d for d in _days(first, last) if not day_complete(prices, d)]
    return (missing[0], last) if missing else None


def should_fetch(window, now, last_attempt):
    """Whether to call the API now. History or today missing: always. Only tomorrow missing: it is due but
    not out yet, so ask again every RETRY_SECONDS rather than every tick."""
    if window is None:
        return False
    if window[0] <= dk_day(now):
        return True
    return last_attempt is None or now - last_attempt >= RETRY_SECONDS


def _days(first, last):
    return [first + dt.timedelta(days=i) for i in range((last - first).days + 1)]


# --- expensive windows -----------------------------------------------------------


class Window(NamedTuple):
    start: int
    end: int
    peak: float
    mean: float


def day_prices(prices, day):
    start, end = day_bounds(day)
    return [p for p in prices if start <= p.start < end]


def expensive_windows(slots, factor):
    """Runs of contiguous slots priced at ``factor`` times the day's median or more, lasting at least
    MIN_WINDOW_SECONDS. ``slots`` is one day."""
    if not slots:
        return []
    threshold = factor * statistics.median(p.total for p in slots)
    windows, run = [], []
    for p in slots:
        if p.total >= threshold and (not run or run[-1].start + run[-1].seconds == p.start):
            run.append(p)
            continue
        if run:
            windows.append(_window(run))
        run = [p] if p.total >= threshold else []
    if run:
        windows.append(_window(run))
    return [w for w in windows if w.end - w.start >= MIN_WINDOW_SECONDS]


def _window(run):
    seconds = sum(p.seconds for p in run)
    return Window(run[0].start, run[-1].start + run[-1].seconds, max(p.total for p in run),
                  sum(p.total * p.seconds for p in run) / seconds)


def cheapest_block(slots, seconds=3 * 3600):
    """The cheapest contiguous block of ``seconds`` in a day, as a Window, or None if the day is shorter."""
    best = None
    for i in range(len(slots)):
        run, total = [], 0
        for p in slots[i:]:
            if run and run[-1].start + run[-1].seconds != p.start:
                break
            run.append(p)
            total += p.seconds
            if total >= seconds:
                window = _window(run)
                if best is None or window.mean < best.mean:
                    best = window
                break
    return best


def price_energy(power_rows, prices):
    """What each Danish day's metered energy cost: {"costByDay": DKK, "pricedKwhByDay": kWh}.

    A power row is the energy of (ts - interval, ts]; it is spread evenly over that span and each part
    priced at the slot it falls in. Energy in a span with no price is left out of both maps, so cost /
    pricedKwh is always a true average price. A day is the one the row ended in, as on the page."""
    starts = [p.start for p in prices]
    cost, kwh = {}, {}
    for row in power_rows:
        begin, end, energy = row["ts"] - row["interval"], row["ts"], row["wh"] / 1000
        if row["interval"] <= 0 or energy <= 0:
            continue
        day = dk_day(end).isoformat()
        i = max(0, bisect.bisect_right(starts, begin) - 1)
        while i < len(prices) and prices[i].start < end:
            p = prices[i]
            overlap = min(end, p.start + p.seconds) - max(begin, p.start)
            if overlap > 0:
                part = energy * overlap / row["interval"]
                cost[day] = cost.get(day, 0.0) + part * p.total
                kwh[day] = kwh.get(day, 0.0) + part
            i += 1
    return {"costByDay": {d: round(v, 4) for d, v in sorted(cost.items())},
            "pricedKwhByDay": {d: round(v, 4) for d, v in sorted(kwh.items())}}


class DayView(NamedTuple):
    """One fully priced Danish day: its slots, their median total and its expensive windows."""
    slots: list
    median: float
    windows: list


def day_view(prices, day, factor):
    """The day's view, or None while it is not fully priced (a partial day has no meaningful median)."""
    if not day_complete(prices, day):
        return None
    slots = day_prices(prices, day)
    return DayView(slots, statistics.median(p.total for p in slots), expensive_windows(slots, factor))


def derive(prices, factor, days):
    """The per-day view the page reads for ``days``: median, expensive windows, cheapest 3 hours."""
    out = {}
    for day in days:
        view = day_view(prices, day, factor)
        if view is None:
            continue
        cheap = cheapest_block(view.slots)
        out[day.isoformat()] = {
            "bounds": list(day_bounds(day)),
            "median": round(view.median, 4),
            "windows": [{"start": w.start, "end": w.end, "peak": round(w.peak, 4), "mean": round(w.mean, 4)}
                        for w in view.windows],
            "cheapest": None if cheap is None else {"start": cheap.start, "end": cheap.end, "mean": round(cheap.mean, 4)},
        }
    return out


# --- alerts --------------------------------------------------------------------


class Alert(NamedTuple):
    key: str
    text: str


def _hm(ts):
    return dk_local(ts).strftime("%H:%M")


def _kr(value):
    return f"{value:.2f} kr"


def _cost(window, watts):
    if not watts:
        return ""
    kwh = watts / 1000 * (window.end - window.start) / 3600
    return f" At ~{watts:.0f} W the desktop costs {_kr(kwh * window.mean)} through it."


def due_alerts(prices, now, sent, watts, factor, lead_seconds):
    """Messages to send now, each keyed so it is sent once.

    day:<date>     tomorrow's expensive windows, once tomorrow is fully priced
    window:<ts>    an expensive window starting within ``lead_seconds``, or already under way (the desktop was
                   off or the timer late) and not yet over
    """
    alerts = []
    today = dk_day(now)
    tomorrow = today + dt.timedelta(days=1)
    views = {day: day_view(prices, day, factor) for day in (today, tomorrow)}
    ahead = views[tomorrow]
    key = f"day:{tomorrow.isoformat()}"
    if key not in sent and ahead is not None and ahead.windows:
        cheap = cheapest_block(ahead.slots)
        lines = [f"⚡ Tomorrow's electricity ({tomorrow:%a %d %b}), median {_kr(ahead.median)}/kWh. Expensive:"]
        lines += [f"• {_hm(w.start)}–{_hm(w.end)}: up to {_kr(w.peak)}/kWh, avg {_kr(w.mean)}.{_cost(w, watts)}"
                  for w in ahead.windows]
        if cheap:
            lines.append(f"Cheapest 3 h: {_hm(cheap.start)}–{_hm(cheap.end)} at {_kr(cheap.mean)}/kWh.")
        alerts.append(Alert(key, "\n".join(lines)))
    for view in views.values():
        if view is None:
            continue
        for w in view.windows:
            key = f"window:{w.start}"
            if key in sent or now >= w.end or now < w.start - lead_seconds:
                continue
            when = "now" if now >= w.start else f"in {round((w.start - now) / 60)} min"
            alerts.append(Alert(key, (
                f"⚡ Expensive electricity {when}: {_hm(w.start)}–{_hm(w.end)}, up to {_kr(w.peak)}/kWh "
                f"({w.peak / view.median:.1f}× the day's median of {_kr(view.median)}).{_cost(w, watts)}")))
    return alerts


def telegram_outcome(body):
    """Telegram's reply body -> Ok(None) if it accepted the message, else Err. Anything that is not a JSON
    object with ok: true (an HTML error page from a proxy, a truncated reply) is a refusal."""
    try:
        reply = json.loads(body)
    except ValueError:
        return Err(f"telegram replied with something that is not JSON: {body[:80]!r}")
    if isinstance(reply, dict) and reply.get("ok") is True:
        return Ok(None)
    if isinstance(reply, dict):
        return Err(f"telegram refused: {reply.get('error_code')} {reply.get('description')}")
    return Err(f"telegram replied with unexpected JSON: {body[:80]!r}")


def typical_watts(power_rows, now, hours=24):
    """Median average draw over the last ``hours`` of power readings, or None without readings."""
    recent = [r["avg"] for r in power_rows if r["ts"] >= now - hours * 3600 and r["interval"] <= 1200]
    return statistics.median(recent) if recent else None


def prune_sent(sent, now, keep_days=3):
    """Forget sent keys about days or windows long past, so the file does not grow forever."""
    horizon = now - keep_days * 86400
    return {key: ts for key, ts in sent.items() if ts >= horizon}


# --- imperative shell ---------------------------------------------------------------


def _get(url, timeout=30):
    request = urllib.request.Request(url, headers={"User-Agent": "dotfiles-electricity-price"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode()


def _query(dataset, **params):
    return f"{API}/{dataset}?{urllib.parse.urlencode(params)}"


def fetch_spot(area, first, last):
    url = _query("DayAheadPrices", start=first.isoformat(), end=(last + dt.timedelta(days=1)).isoformat(),
                 filter=json.dumps({"PriceArea": [area]}), columns="TimeUTC,PriceArea,DayAheadPriceDKK", limit=0)
    return json.loads(_get(url))


def fetch_charges(grid_code):
    url = _query("DatahubPricelist", filter=json.dumps({"ChargeTypeCode": [grid_code, *ENERGINET]}),
                 start="2024-01-01", limit=0)
    return json.loads(_get(url))


class Source(NamedTuple):
    """The outbound port: what the shell asks Energi Data Service and the ECB. Wire payloads in, so the
    parsers above stay the one place that knows their shape."""
    spot: Callable  # (area, first_day, last_day) -> DayAheadPrices JSON
    charges: Callable  # (grid_code) -> DatahubPricelist JSON
    fx: Callable  # () -> ECB daily reference rates XML


HTTP = Source(fetch_spot, fetch_charges, lambda: _get(ECB))


def load_prices(path):
    if not os.path.exists(path):
        return []
    out = []
    with open(path, newline="") as stream:
        for row in csv.DictReader(stream):
            try:
                out.append(Price(int(row["ts"]), int(row["seconds"]), row["area"],
                                 *(float(row[k]) for k in (*COMPONENTS, "vat", "total"))))
            except (KeyError, TypeError, ValueError):
                continue
    return sorted(out, key=lambda p: p.start)


def _write_atomic(path, text):
    temporary = f"{path}.{os.getpid()}.tmp"
    try:
        with open(temporary, "w", encoding="utf-8", newline="") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def save_prices(prices, path):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(COLUMNS)
    for p in prices:
        writer.writerow([p.start, p.seconds, p.area, *(getattr(p, k) for k in (*COMPONENTS, "vat", "total"))])
    _write_atomic(path, buffer.getvalue())


def load_json(path, default):
    """The file's JSON, or ``default`` if it is missing. A file that is there but unreadable also gives the
    default, and says so: for alerts.json that means due messages may be sent again."""
    if not os.path.exists(path):
        return default
    try:
        with open(path) as stream:
            return json.load(stream)
    except (OSError, ValueError) as error:
        print(f"{path} is unreadable ({error}); starting from empty", file=sys.stderr)
        return default


def load_power(path):
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, newline="") as stream:
        for row in csv.DictReader(stream):
            try:
                rows.append({"ts": int(row["ts"]), "interval": float(row["interval_seconds"]),
                             "wh": float(row["energy_wh"]), "avg": float(row["avg_watts"])})
            except (KeyError, TypeError, ValueError):
                continue
    return sorted(rows, key=lambda r: r["ts"])


class Config(NamedTuple):
    area: str
    grid_owner: str
    grid_code: str
    supplier: str
    supplier_note: str
    markup: float
    factor: float
    lead_seconds: int

    @classmethod
    def from_env(cls, env):
        return cls(
            env.get("ELPRICE_AREA", "DK2"),
            env.get("ELPRICE_GRID_OWNER", "Radius Elnet A/S"),
            env.get("ELPRICE_GRID_CODE", "DT_C_01"),
            env.get("ELPRICE_SUPPLIER", "Altid Energi"),
            env.get("ELPRICE_SUPPLIER_NOTE", ""),
            float(env.get("ELPRICE_MARKUP", "0")),
            float(env.get("ELPRICE_FACTOR", "1.5")),
            int(float(env.get("ELPRICE_LEAD_MINUTES", "30")) * 60),
        )


def _unwrap(result):
    """The shell's boundary for the core's results: the value, or the reason raised for tick to report."""
    if isinstance(result, Err):
        raise RuntimeError(result.reason)
    return result.value


def fetch_if_needed(config, prices, power, now, derived, source):
    """Fetch the missing days (and the price list and exchange rate with them). Returns (prices, fx, note)."""
    since = dk_day(power[0]["ts"] - power[0]["interval"]) if power else dk_day(now)
    window = fetch_window(prices, now, since)
    fx = derived.get("fx")
    if window is None:
        return prices, fx, "prices complete; no fetch"
    if not should_fetch(window, now, derived.get("lastAttemptTs")):
        return prices, fx, f"{window[0]} not published at the last attempt; retrying later"
    derived["lastAttemptTs"] = now
    first, last = window
    spots = _unwrap(parse_spot(source.spot(config.area, first, last), config.area))
    charges = _unwrap(parse_charges(source.charges(config.grid_code), config.grid_owner, config.grid_code))
    priced = _unwrap(compose(spots, charges, config.area, config.markup))
    try:
        rate = parse_fx(source.fx())
    except (OSError, urllib.error.URLError) as error:
        rate = Err(str(error))
    if isinstance(rate, Ok):
        fx = rate.value
    else:
        print(f"exchange rate unavailable ({rate.reason}); keeping the last one ({fx and fx.get('date')})", file=sys.stderr)
    merged = merge(prices, priced)
    pending = fetch_window(merged, now, since)
    note = f"fetched {first}..{last}: {len(priced)} slots"
    if pending is not None:
        note += f"; {pending[0]} not published yet"
    return merged, fx, note


def send_telegram(token, chat_id, text):
    """The sender port's adapter. The token goes in the URL path, which Telegram requires; it is never
    logged, and a refusal is reported by Telegram's code and description only."""
    data = urllib.parse.urlencode({"chat_id": chat_id, "text": text}).encode()
    request = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=data)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            body = response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace") or json.dumps({"error_code": error.code, "description": error.reason})
    _unwrap(telegram_outcome(body))


class Paths(NamedTuple):
    prices: str
    derived: str
    alerts: str
    power: str

    @classmethod
    def under(cls, directory):
        return cls(*(os.path.join(directory, name) for name in ("prices.csv", "electricity.json", "alerts.json", "power.csv")))


def tick(env, now, directory=DIR, fetch=True, send=True, source=HTTP, sender=send_telegram):
    """One run: fetch if a needed day is missing, rewrite the derived view, send the messages that are due.
    Returns the exit status: 1 if a fetch or a send failed (what is known is still written)."""
    config = Config.from_env(env)
    paths = Paths.under(directory)
    os.makedirs(directory, exist_ok=True)
    prices = load_prices(paths.prices)
    power = load_power(paths.power)
    derived = load_json(paths.derived, {})
    status = 0
    if fetch:
        try:
            prices, fx, note = fetch_if_needed(config, prices, power, now, derived, source)
            save_prices(prices, paths.prices)
            derived["fx"] = fx
            print(note)
        except (OSError, ValueError, RuntimeError, urllib.error.URLError) as error:
            print(f"price fetch failed: {error}", file=sys.stderr)
            status = 1  # the page and alerts still run on what is already known
    derived.setdefault("fx", None)  # the page needs the key, even before the first exchange rate
    today = dk_day(now)
    shown = [today - dt.timedelta(days=1), today, today + dt.timedelta(days=1)]
    first_shown, _ = day_bounds(shown[0])
    _, last_shown = day_bounds(shown[-1])
    derived.update({
        "area": config.area, "gridOwner": config.grid_owner, "gridCode": config.grid_code,
        "supplier": config.supplier, "supplierNote": config.supplier_note, "markup": config.markup, "vat": VAT,
        "factor": config.factor, "updatedTs": now, "days": derive(prices, config.factor, shown),
        # yesterday through tomorrow, for the page's curve
        "slots": [{"start": p.start, "seconds": p.seconds, "total": p.total, **{k: getattr(p, k) for k in COMPONENTS}}
                  for p in prices if first_shown <= p.start < last_shown],
        **price_energy(power, prices),
    })
    _write_atomic(paths.derived, json.dumps(derived, separators=(",", ":")))

    sent = prune_sent(load_json(paths.alerts, {}), now)
    token, chat = env.get("TELEGRAM_TOKEN", ""), env.get("TELEGRAM_CHAT_ID", "")
    for alert in due_alerts(prices, now, sent, typical_watts(power, now), config.factor, config.lead_seconds):
        if not send or not (token and chat):
            # A dry run, or no credentials: show it and leave it unsent, so a real run still delivers it.
            print(f"would send {alert.key}{'' if not send else ' (no Telegram credentials)'}:\n{alert.text}")
            continue
        try:
            sender(token, chat, alert.text)
        except (OSError, RuntimeError, urllib.error.URLError) as error:
            print(f"alert {alert.key} not sent: {error}", file=sys.stderr)
            status = 1
            continue  # not marked sent, so the next tick tries again
        print(f"sent {alert.key}")
        sent[alert.key] = now
        _write_atomic(paths.alerts, json.dumps(sent, indent=1, sort_keys=True))  # at once: a later crash must not resend it
    if send:
        _write_atomic(paths.alerts, json.dumps(sent, indent=1, sort_keys=True))  # the pruned set, even when nothing was due
    return status


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("command", choices=["tick", "show"], help="tick: fetch if needed, then alert; show: print today")
    parser.add_argument("--no-fetch", action="store_true", help="use only what is already on disk")
    parser.add_argument("--dry-run", action="store_true", help="print due alerts instead of sending them")
    args = parser.parse_args(argv)
    now = int(time.time())
    if args.command == "show":
        prices = load_prices(Paths.under(DIR).prices)
        slots = day_prices(prices, dk_day(now))
        for p in slots:
            marker = " <- now" if p.start <= now < p.start + p.seconds else ""
            print(f"{_hm(p.start)}  {p.total:6.3f} kr/kWh  (spot {p.spot:+.3f}, grid {p.grid:.3f}){marker}")
        return 0 if slots else 1
    return tick(os.environ, now, fetch=not args.no_fetch, send=not args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
