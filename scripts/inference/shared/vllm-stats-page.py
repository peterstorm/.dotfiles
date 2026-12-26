#!/usr/bin/env python3
"""Render the durable inference and power ledgers as one self-contained HTML page.

Inputs (``VLLM_STATS_DIR``, default /var/lib/vllm-stats):
  stats.csv   token deltas per endpoint/model (vllm-stats-record.py)
  power.csv   wall-socket energy per interval (vllm-stats-power-record.py), optional
  electricity.json  Danish full prices and what each day's energy cost (electricity-price.py), optional

Output: ``heatmap/index.html`` (the path the HTTP unit serves), a static page whose
data is embedded as JSON and whose views (period, models, charts, cost) are drawn
in the browser from the assets in ``stats-page/``.

Functional core: ``build_payload`` turns parsed rows into the JSON the page reads.
Imperative shell: ``main`` reads the CSVs and assets and writes the file atomically.
"""
import argparse
import bisect
import csv
import datetime as dt
import json
import os
import re
import sys
from collections import defaultdict
from typing import Literal, NamedTuple

DIR = os.environ.get("VLLM_STATS_DIR", "/var/lib/vllm-stats")
DEFAULT_OUT = os.path.join(DIR, "heatmap", "index.html")
ASSETS = os.environ.get(
    "VLLM_STATS_PAGE_ASSETS",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "stats-page"),
)
LEGACY_MODEL = "Historical aggregate"
LEGACY_COLUMNS = ["ts", "when", "prompt_tokens", "generation_tokens", "requests"]

# --- Cloud cost counterfactual -------------------------------------------
# Reference hosted prices per token, for pricing the recorded (self-hosted,
# $0 API-fee) usage as if it had been served by a hosted API.
PRICING_SOURCE = "LiteLLM model DB"
PRICING_AS_OF = "15 Sep 2026"
DEFAULT_CACHE_HIT = 0.95
# Electricity price per kWh, USD, for energy on days electricity-price.py has not priced (before it ran, or
# when its file is missing). Priced days use what the power actually cost, slot by slot.
DEFAULT_TARIFF = 0.30
# Intervals longer than this span downtime inside the observation gap; they
# deflate the rate and are excluded from the active-hour computation.
ACTIVE_WINDOW_MAX_SECS = 1200

PRICING = [
    {
        "id": "gpt-5.6-sol",
        "label": "GPT-5.6 Sol · OpenAI",
        "input": 4.0e-6, "output": 2.0e-5, "cache_read": 4.0e-7,
        "note": "$4.00/M in · $20.00/M out · $0.40/M cache-read",
    },
    {
        "id": "gpt-5.6-terra",
        "label": "GPT-5.6 Terra · OpenAI",
        "input": 2.0e-6, "output": 1.2e-5, "cache_read": 2.0e-7,
        "note": "$2.00/M in · $12.00/M out · $0.20/M cache-read",
    },
    {
        "id": "gpt-5.6-luna",
        "label": "GPT-5.6 Luna · OpenAI",
        "input": 2.0e-7, "output": 1.2e-6, "cache_read": 2.0e-8,
        "note": "$0.20/M in · $1.20/M out · $0.02/M cache-read",
    },
    {
        "id": "deepseek-v4.1-flash-openrouter",
        "label": "DeepSeek V4.1 Flash · OpenRouter",
        "input": 1.5e-7, "output": 6.0e-7, "cache_read": 3.0e-9,
        "note": "$0.15/M in · $0.60/M out · $0.003/M cache-read",
    },
    {
        "id": "deepseek-v4.1-flash-official",
        "label": "DeepSeek V4.1 Flash · official-pattern",
        "input": 3.0e-7, "output": 1.2e-6, "cache_read": 6.0e-9,
        "note": "$0.30/M in · $1.20/M out · mirrors DeepSeek's official v4-flash price",
    },
]

# --- Model families ---------------------------------------------------------
# The ledger records one "model" per served build, so a month of tuning shows up
# as dozens of near-identical names (...-v10, -v11.1, ...). The page groups them
# into families and shows each build as a variant. Order matters: first match wins.
FAMILY_RULES = [
    (re.compile(r"^glm-5\.3-flash"), "glm-5.3-flash", "GLM-5.3 Flash"),
    (re.compile(r"^glm-5\.3-.*native"), "glm-5.3-native", "GLM-5.3 native"),
    (re.compile(r"^deepseek-v4\.1-flash"), "deepseek-v4.1-flash", "DeepSeek V4.1 Flash"),
    (re.compile(r"^deepseek-v4-flash"), "deepseek-v4-flash", "DeepSeek V4 Flash"),
    (re.compile(r"^qwen3\.8"), "qwen3.8", "Qwen 3.8"),
    (re.compile(r"^(muse|warmind)-glimmer"), "muse-glimmer", "Muse Glimmer"),
    (re.compile(r"^(nemochonk|warmind)-nano"), "nemochonk-nano", "NemoChonk Nano"),
    (re.compile(r"^warmind"), "warmind", "Warmind"),
]
LEGACY_FAMILY = ("historical", "Before model tracking")


def family_of(model):
    """(family id, label) for a recorded model name; unknown names are their own family."""
    if model == LEGACY_MODEL:
        return LEGACY_FAMILY
    lowered = model.lower()
    for pattern, family_id, label in FAMILY_RULES:
        if pattern.match(lowered):
            return family_id, label
    return lowered, model


def variant_of(model, family_id):
    """What distinguishes a build inside its family: the name minus the leading dash-tokens it shares
    with the family id (glm-5.3-uncensored-native in glm-5.3-native is uncensored-native)."""
    name_tokens, family_tokens = model.split("-"), family_id.split("-")
    shared = 0
    for ours, theirs in zip(name_tokens, family_tokens):
        if ours.lower() != theirs:
            break
        shared += 1
    rest = "-".join(name_tokens[shared:])
    return rest or model


# --- Parsing ----------------------------------------------------------------


def number(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def optional_number(value):
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def parse_row(row):
    try:
        timestamp = int(row.get("ts", ""))
    except (TypeError, ValueError):
        return None
    return {
        "ts": timestamp,
        "when": row.get("when", ""),
        "model": row.get("model") or LEGACY_MODEL,
        "engine": row.get("engine") or "legacy",
        "endpoint": row.get("endpoint") or "legacy",
        "prompt": number(row.get("prompt_tokens")),
        "generation": number(row.get("generation_tokens")),
        "requests": number(row.get("requests")),
        "interval": optional_number(row.get("interval_seconds")),
        "prompt_rate": optional_number(row.get("prompt_tokens_per_second")),
        "generation_rate": optional_number(row.get("generation_tokens_per_second")),
    }


def load(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="") as stream:
        raw_rows = list(csv.reader(stream))
    if not raw_rows:
        return []
    header = raw_rows[0]
    if header == LEGACY_COLUMNS:
        rows = [
            {
                "ts": row[0], "when": row[1], "model": LEGACY_MODEL,
                "engine": "legacy", "endpoint": "legacy",
                "prompt_tokens": row[2], "generation_tokens": row[3], "requests": row[4],
                "interval_seconds": "", "prompt_tokens_per_second": "",
                "generation_tokens_per_second": "",
            }
            for row in raw_rows[1:] if len(row) == 5
        ]
    else:
        rows = [dict(zip(header, row)) for row in raw_rows[1:] if row]
    return [parsed for row in rows if (parsed := parse_row(row)) is not None]


def parse_power_row(row):
    try:
        return {
            "ts": int(row["ts"]),
            "interval": float(row["interval_seconds"]),
            "wh": float(row["energy_wh"]),
            "avg": float(row["avg_watts"]),
            "sample": float(row["sample_watts"]),
        }
    except (KeyError, TypeError, ValueError):
        return None


def load_power(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="") as stream:
        parsed = [parse_power_row(row) for row in csv.DictReader(stream)]
    return sorted((row for row in parsed if row is not None), key=lambda row: row["ts"])


ELECTRICITY_KEYS = {"area", "supplier", "supplierNote", "gridOwner", "markup", "vat", "factor", "updatedTs", "fx",
                    "days", "slots", "costByDay", "pricedKwhByDay"}
SLOT_KEYS = ("start", "seconds", "total", "spot", "grid", "transmission", "system", "tax", "markup")
WINDOW_KEYS = ("start", "end", "peak", "mean")
CHEAPEST_KEYS = ("start", "end", "mean")


class Rejected(NamedTuple):
    """Why electricity.json cannot be drawn: the page shows no price panel and the render says why."""
    reason: str


def _numbers(obj, keys):
    return isinstance(obj, dict) and all(isinstance(obj.get(k), (int, float)) and not isinstance(obj.get(k), bool) for k in keys)


def _is_price_day(day):
    return (isinstance(day, dict) and isinstance(day.get("bounds"), list) and len(day["bounds"]) == 2
            and isinstance(day.get("median"), (int, float)) and isinstance(day.get("windows"), list)
            and all(_numbers(w, WINDOW_KEYS) for w in day["windows"])
            and (day.get("cheapest") is None or _numbers(day["cheapest"], CHEAPEST_KEYS)))


def parse_electricity(raw):
    """electricity.json -> the part the page draws, or Rejected with the reason. A malformed file must cost
    the page its price panel, never the whole page."""
    if not isinstance(raw, dict):
        return Rejected("not a JSON object")
    missing = sorted(ELECTRICITY_KEYS - raw.keys())
    if missing:
        return Rejected(f"missing {', '.join(missing)}")
    if not (isinstance(raw["slots"], list) and all(_numbers(r, SLOT_KEYS) for r in raw["slots"])):
        return Rejected("a slot lacks one of " + ", ".join(SLOT_KEYS))
    if not all(isinstance(raw[k], dict) for k in ("days", "costByDay", "pricedKwhByDay")):
        return Rejected("days, costByDay and pricedKwhByDay must be objects")
    if not all(_is_price_day(d) for d in raw["days"].values()):
        return Rejected("a day lacks bounds, median, windows or cheapest in the current shape")
    fx = raw["fx"]
    if fx is not None and not _numbers(fx, ("usdPerDkk",)):
        return Rejected("fx has no usdPerDkk")
    return {k: raw[k] for k in sorted(ELECTRICITY_KEYS)}


def load_electricity(path):
    """The price panel's data, or None. A file that is there but rejected is reported on stderr: a writer and
    reader out of step after a partial deploy would otherwise just hide the panel."""
    if not os.path.exists(path):
        return None
    try:
        with open(path) as stream:
            parsed = parse_electricity(json.load(stream))
    except (OSError, ValueError) as error:
        parsed = Rejected(f"unreadable: {error}")
    if isinstance(parsed, Rejected):
        print(f"{path} not drawn: {parsed.reason}", file=sys.stderr)
        return None
    return parsed


# --- Payload (functional core) -----------------------------------------------


def day_of(ts):
    return dt.date.fromtimestamp(ts).isoformat()


def is_clean_active(row):
    """A window that served tokens and whose length is trustworthy as a duration."""
    return row["generation"] > 0 and bool(row["interval"]) and row["interval"] <= ACTIVE_WINDOW_MAX_SECS


def build_models(rows):
    """Distinct builds in first-seen order, with the family they belong to."""
    first, last, totals = {}, {}, defaultdict(float)
    engines = {}
    for row in sorted(rows, key=lambda r: r["ts"]):
        name = row["model"]
        first.setdefault(name, day_of(row["ts"]))
        last[name] = day_of(row["ts"])
        totals[name] += row["generation"]
        engines[name] = row["engine"]
    models = []
    for name in first:
        family_id, _ = family_of(name)
        models.append({
            "name": name,
            "family": family_id,
            "engine": engines[name],
            "variant": variant_of(name, family_id),
            "firstDay": first[name],
            "lastDay": last[name],
            "gen": totals[name],
        })
    return models


def build_families(models):
    """Families by lifetime output, biggest first; colors are assigned from this order."""
    labels, totals = {}, defaultdict(float)
    for model in models:
        family_id, label = family_of(model["name"])
        labels[family_id] = label
        totals[family_id] += model["gen"]
    ordered = sorted(totals, key=lambda f: (f == LEGACY_FAMILY[0], -totals[f]))
    return [{"id": f, "label": labels[f], "gen": totals[f]} for f in ordered]


def build_days(rows, model_index):
    days = {}
    for row in rows:
        day = days.setdefault(day_of(row["ts"]), {"u": {}, "a": [0.0, 0.0, 0.0]})
        usage = day["u"].setdefault(model_index[row["model"]], [0.0, 0.0, 0.0])
        usage[0] += row["prompt"]
        usage[1] += row["generation"]
        usage[2] += row["requests"]
        if is_clean_active(row):
            day["a"][0] += row["generation"]
            day["a"][1] += row["prompt"]
            day["a"][2] += row["interval"]
    return [
        {"d": d, "u": [[mi, *map(round, vals)] for mi, vals in sorted(day["u"].items())],
         "a": [round(day["a"][0]), round(day["a"][1]), round(day["a"][2])]}
        for d, day in sorted(days.items())
    ]


EnergyState = Literal["generating", "idle", "off"]
ENERGY_STATES: tuple[EnergyState, ...] = ("generating", "idle", "off")
# The token and power recorders run back to back in one oneshot, a second or so apart. An
# overlap shorter than this between a power interval and a token window is that skew, not work.
RECORDER_SKEW_SECS = 60


class Window(NamedTuple):
    """A clean token window that served tokens, (start, end] in epoch seconds."""
    start: float
    end: float
    generation: float


class EnergySlice(NamedTuple):
    """One power interval, classified. Only a generating slice carries tokens."""
    state: EnergyState
    kwh: float
    secs: float
    tokens: float


def generating_windows(rows):
    """Clean windows that served tokens, sorted by end, so a power interval can find its overlaps by bisection."""
    return sorted(
        (Window(r["ts"] - r["interval"], r["ts"], r["generation"]) for r in rows if is_clean_active(r)),
        key=lambda w: w.end,
    )


def classify_power(power_row, windows, ends):
    """What the machine was doing during one power interval, and the tokens it made then.

    off         the interval spans downtime (longer than a clean window): the energy is exact, the activity unknown
    generating  a clean token window overlaps it by more than recorder skew; each window's tokens are shared
                pro rata to overlap, so a window straddling two power intervals is not counted twice
    idle        powered and polled, but no tokens
    """
    p_end = power_row["ts"]
    p_start = p_end - power_row["interval"]
    kwh = power_row["wh"] / 1000
    if power_row["interval"] > ACTIVE_WINDOW_MAX_SECS:
        return EnergySlice("off", kwh, power_row["interval"], 0.0)
    slack = min(RECORDER_SKEW_SECS, power_row["interval"] / 2)
    tokens, overlapped = 0.0, False
    for window in windows[bisect.bisect_right(ends, p_start):]:
        if window.end >= p_end + ACTIVE_WINDOW_MAX_SECS:
            break  # a clean window is at most that long, so this one and every later one start after the interval
        overlap = min(window.end, p_end) - max(window.start, p_start)
        if overlap > slack:
            overlapped = True
            tokens += window.generation * overlap / (window.end - window.start)
    if overlapped:
        return EnergySlice("generating", kwh, power_row["interval"], tokens)
    return EnergySlice("idle", kwh, power_row["interval"], 0.0)


def build_energy(power_rows, rows=()):
    """Energy per day, and the same energy split by what the machine was doing.

    splitByDay[day] = {"generating": [kwh, secs, tokens], "idle": [kwh, secs], "off": [kwh, secs]}
    The three states partition the day's energy: their kWh add up to kwhByDay[day].
    """
    if not power_rows:
        return {"since": None, "kwhByDay": {}, "splitByDay": {}}
    windows = generating_windows(rows)
    ends = [w.end for w in windows]
    by_day = defaultdict(float)
    split = defaultdict(lambda: {state: [0.0, 0.0, 0.0] for state in ENERGY_STATES})
    for row in power_rows:
        day = day_of(row["ts"])
        by_day[day] += row["wh"] / 1000
        piece = classify_power(row, windows, ends)
        totals = split[day][piece.state]
        totals[0] += piece.kwh
        totals[1] += piece.secs
        totals[2] += piece.tokens
    first = power_rows[0]
    return {
        "since": day_of(first["ts"] - first["interval"]),
        "kwhByDay": {day: round(kwh, 4) for day, kwh in sorted(by_day.items())},
        "splitByDay": {
            day: {
                "generating": [round(s["generating"][0], 4), round(s["generating"][1]), round(s["generating"][2])],
                "idle": [round(s["idle"][0], 4), round(s["idle"][1])],
                "off": [round(s["off"][0], 4), round(s["off"][1])],
            }
            for day, s in sorted(split.items())
        },
    }


def build_recent(rows, power_rows, now_ts):
    """The last 24 hours, for the 'right now' panel: throughput and draw."""
    start = now_ts - 24 * 3600
    rates = defaultdict(lambda: [0.0, 0.0])
    for row in rows:
        if row["ts"] < start or row["prompt_rate"] is None or row["generation_rate"] is None:
            continue
        rates[row["ts"]][0] += row["prompt_rate"]
        rates[row["ts"]][1] += row["generation_rate"]
    return {
        "from": start,
        "to": now_ts,
        "tp": [[ts, round(p, 2), round(g, 2)] for ts, (p, g) in sorted(rates.items())],
        "watts": [
            [r["ts"], round(r["avg"], 1), round(r["sample"], 1), round(r["interval"])]
            for r in power_rows if r["ts"] >= start
        ],
    }


def build_latest(rows, models, model_index):
    """The most recent build that actually served tokens (not just an idle row)."""
    served = [r for r in rows if r["generation"] > 0]
    if not served:
        return None
    row = max(served, key=lambda r: r["ts"])
    return {"ts": row["ts"], "model": model_index[row["model"]]}


def build_payload(rows, power_rows, now_ts, electricity=None):
    """Everything the page draws, as plain JSON-serialisable data. Pure."""
    models = build_models(rows)
    model_index = {m["name"]: i for i, m in enumerate(models)}
    days = build_days(rows, model_index)
    return {
        "version": 1,
        "generatedTs": now_ts,
        "today": day_of(now_ts),
        "firstDay": days[0]["d"] if days else day_of(now_ts),
        "families": build_families(models),
        "models": models,
        "days": days,
        "energy": build_energy(power_rows, rows),
        "recent": build_recent(rows, power_rows, now_ts),
        "latest": build_latest(rows, models, model_index),
        "pricing": PRICING,
        "pricingSource": PRICING_SOURCE,
        "pricingAsOf": PRICING_AS_OF,
        "tariff": DEFAULT_TARIFF,
        "electricity": electricity,
        "defaultCacheHit": DEFAULT_CACHE_HIT,
    }


# --- Rendering (imperative shell) ---------------------------------------------


def read_asset(name, assets=ASSETS):
    with open(os.path.join(assets, name), encoding="utf-8") as stream:
        return stream.read()


def render_html(payload, assets=ASSETS):
    """Inline the CSS, scripts and data into the template: one file, no network."""
    page = read_asset("template.html", assets)
    for placeholder, asset in (("{{CSS}}", "page.css"), ("{{CORE_JS}}", "core.js"), ("{{VIEW_JS}}", "view.js")):
        page = page.replace(placeholder, read_asset(asset, assets))
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    data = data.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")  # no "<" survives, so no tag or comment can open
    return page.replace("{{DATA}}", data)


def write_atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temporary = f"{path}.{os.getpid()}.tmp"
    try:
        with open(temporary, "w", encoding="utf-8") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main(argv=None):
    import time

    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="write the HTML page")
    args = parser.parse_args(argv)
    rows = load(os.path.join(DIR, "stats.csv"))
    if not rows:
        print("no ledger data yet — first run only seeds the baseline")
        return 0
    payload = build_payload(rows, load_power(os.path.join(DIR, "power.csv")), int(time.time()),
                            load_electricity(os.path.join(DIR, "electricity.json")))
    gen = sum(sum(u[2] for u in day["u"]) for day in payload["days"])
    print(
        f"{len(payload['models'])} builds in {len(payload['families'])} families · "
        f"{len(payload['days'])} days · {gen:,.0f} generated tokens"
    )
    if args.write:
        write_atomic(DEFAULT_OUT, render_html(payload))
        print(f"stats page written to {DEFAULT_OUT}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
