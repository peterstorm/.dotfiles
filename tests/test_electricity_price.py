#!/usr/bin/env python3
"""Unit tests for electricity-price.py: Danish time, parsing, full-price composition, when to fetch,
expensive windows, what the energy cost, and which Telegram messages are due. The shell runs against a
temporary directory with plain fakes for its two ports (the price source and the message sender)."""

import csv
import datetime as dt
import importlib.util
import json
import pathlib
import random
import statistics
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SHARED = ROOT / "scripts" / "inference" / "shared"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ep = load_module("electricity_price_under_test", SHARED / "electricity-price.py")
page = load_module("vllm_stats_page_for_electricity", SHARED / "vllm-stats-page.py")

DAY = dt.date(2026, 12, 18)  # winter: Copenhagen is UTC+1
TOMORROW = DAY + dt.timedelta(days=1)
D0, D1 = ep.day_bounds(DAY)
RADIUS_WINTER = (0.106175,) * 6 + (0.318524,) * 11 + (0.955573,) * 4 + (0.318524,) * 3  # Nettarif C, Oct-Dec 2026


def charges(grid=RADIUS_WINTER, valid_from=D0 - 30 * 86400, valid_to=None):
    flat = (lambda v: (v,) * 24)
    return [ep.Charge("grid", valid_from, valid_to, grid), ep.Charge("40000", valid_from, valid_to, flat(0.043)),
            ep.Charge("41000", valid_from, valid_to, flat(0.072)), ep.Charge("EA-001", valid_from, valid_to, flat(0.008))]


def spots(day=DAY, prices=None):
    start, end = ep.day_bounds(day)
    n = (end - start) // ep.SLOT
    prices = prices or [1.0] * n
    return [ep.Spot(start + i * ep.SLOT, ep.SLOT, prices[i]) for i in range(n)]


def priced(day=DAY, spot_prices=None):
    return ep.compose(spots(day, spot_prices), charges(), "DK2", 0.0).value


def price(start, total, seconds=ep.SLOT):
    return ep.Price(start, seconds, "DK2", 0, 0, 0, 0, 0, 0, 0.25, total)


def flat_day(day, total, spikes=()):
    """A fully priced day at ``total``, with (from_hour, to_hour, total) spikes; the first that covers an hour wins."""
    start, end = ep.day_bounds(day)
    out = []
    for ts in range(start, end, ep.SLOT):
        hour = (ts - start) / 3600
        value = next((v for a, b, v in spikes if a <= hour < b), total)
        out.append(price(ts, value))
    return out


def wire_charge(owner, code, note, hourly, valid_from="2026-10-01T00:00:00", valid_to="2027-01-01T00:00:00"):
    """A DatahubPricelist row. A number is a flat price, which DataHub sends as Price1 with Price2..24 empty."""
    prices = hourly if isinstance(hourly, tuple) else (hourly,) + (None,) * 23
    return dict(ChargeOwner=owner, ChargeTypeCode=code, Note=note, ValidFrom=valid_from, ValidTo=valid_to,
                **{f"Price{h + 1}": prices[h] for h in range(24)})


WIRE_CHARGES = {"records": [
    wire_charge("Radius Elnet A/S", "DT_C_01", "Nettarif C", RADIUS_WINTER),
    wire_charge(None, "40000", "Transmissions nettarif", 0.043),
    wire_charge(None, "41000", "Systemtarif", 0.072),
    wire_charge(None, "EA-001", "Elafgift", 0.008),
]}
ECB_XML = "<Cube time='2026-12-17'><Cube currency='USD' rate='1.0500'/><Cube currency='DKK' rate='7.4600'/></Cube>"


def wire_spot(day, dkk_per_mwh=1500.0, area="DK2"):
    a, b = ep.day_bounds(day)
    return [{"TimeUTC": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S"),
             "PriceArea": area, "DayAheadPriceDKK": dkk_per_mwh} for t in range(a, b, 900)]


class FakeSource:
    """The price source port, in memory: published days and a call log."""

    def __init__(self, published=(), offline=False):
        self.published = set(published)
        self.offline = offline
        self.calls = []

    def port(self):
        return ep.Source(self.spot, lambda code: WIRE_CHARGES, lambda: ECB_XML)

    def spot(self, area, first, last):
        self.calls.append((first, last))
        if self.offline:
            raise OSError("network is unreachable")
        days = [first + dt.timedelta(days=i) for i in range((last - first).days + 1)]
        return {"records": [r for d in days if d in self.published for r in wire_spot(d)]}


class DanishTimeTest(unittest.TestCase):
    def test_offsets_follow_the_eu_rule(self):
        self.assertEqual(ep.dk_offset(D0), 3600)
        summer = ep.dk_epoch(dt.datetime(2026, 7, 1, 12))
        self.assertEqual(ep.dk_offset(summer), 7200)
        self.assertEqual(ep.dk_local(summer), dt.datetime(2026, 7, 1, 12))

    def test_days_are_23_24_or_25_hours(self):
        def hours(day):
            a, b = ep.day_bounds(day)
            return (b - a) / 3600
        self.assertEqual(hours(dt.date(2026, 3, 29)), 23)  # last Sunday of March
        self.assertEqual(hours(dt.date(2026, 10, 25)), 25)  # last Sunday of October
        self.assertEqual(hours(DAY), 24)

    def test_local_day_of_an_instant(self):
        self.assertEqual(ep.dk_day(D0), DAY)
        self.assertEqual(ep.dk_day(D0 - 1), DAY - dt.timedelta(days=1))  # 23:59:59 the night before, in Copenhagen


class ParseTest(unittest.TestCase):
    def test_spot_rows_become_kwh_slots_of_their_area_only(self):
        payload = {"records": [
            {"TimeUTC": "2026-12-17T23:15:00", "PriceArea": "DK2", "DayAheadPriceDKK": 1250.0},
            {"TimeUTC": "2026-12-17T23:00:00", "PriceArea": "DK2", "DayAheadPriceDKK": 1000.0},
            {"TimeUTC": "2026-12-17T23:00:00", "PriceArea": "DK1", "DayAheadPriceDKK": 9999.0},
        ]}
        slots = ep.parse_spot(payload, "DK2").value
        self.assertEqual([(s.start, s.seconds, s.dkk_per_kwh) for s in slots], [(D0, 900, 1.0), (D0 + 900, 900, 1.25)])

    def test_hourly_spot_rows_last_an_hour(self):
        payload = {"records": [{"TimeUTC": f"2025-09-01T0{h}:00:00", "PriceArea": "DK2", "DayAheadPriceDKK": 500} for h in range(3)]}
        self.assertEqual({s.seconds for s in ep.parse_spot(payload, "DK2").value}, {3600})

    def test_unreadable_spot_data_is_an_error_not_an_empty_day(self):
        self.assertIsInstance(ep.parse_spot({"nope": []}, "DK2"), ep.Err)
        self.assertIsInstance(ep.parse_spot({"records": [{"TimeUTC": "x", "PriceArea": "DK2", "DayAheadPriceDKK": 1}]}, "DK2"), ep.Err)

    def test_price_list_keeps_our_grid_tariff_and_energinets_charges_only(self):
        payload = {"records": [
            *WIRE_CHARGES["records"],
            wire_charge("Some Other Net", "DT_C_01", "Nettarif C", 9.0),  # same code, another grid company
            wire_charge(None, "40000", "Something else", 5.0),  # the code reused for another charge
        ]}
        parsed = ep.parse_charges(payload, "Radius Elnet A/S", "DT_C_01").value
        self.assertEqual(sorted(c.code for c in parsed), ["40000", "41000", "EA-001", "grid"])
        grid = next(c for c in parsed if c.code == "grid")
        self.assertEqual((grid.hourly, grid.valid_from), (RADIUS_WINTER, ep.dk_epoch(dt.datetime(2026, 10, 1))))
        self.assertEqual(next(c for c in parsed if c.code == "40000").hourly, (0.043,) * 24)  # Price2..24 empty: flat

    def test_unreadable_price_list_is_an_error(self):
        self.assertIsInstance(ep.parse_charges({"records": [wire_charge(None, "40000", "Transmissions nettarif", "x")]}, "R", "C"), ep.Err)

    def test_ecb_rates_give_usd_per_dkk(self):
        fx = ep.parse_fx(ECB_XML).value
        self.assertEqual(fx["date"], "2026-12-17")
        self.assertAlmostEqual(fx["usdPerDkk"], 1.05 / 7.46)
        self.assertIsInstance(ep.parse_fx("<Cube/>"), ep.Err)


class ComposeTest(unittest.TestCase):
    def test_full_price_is_every_component_plus_vat(self):
        [slot] = [p for p in priced() if p.start == D0 + 18 * 3600]  # 18:00, the grid tariff's peak
        self.assertEqual((slot.spot, slot.grid, slot.transmission, slot.system, slot.tax), (1.0, 0.955573, 0.043, 0.072, 0.008))
        self.assertAlmostEqual(slot.total, (1.0 + 0.955573 + 0.043 + 0.072 + 0.008) * 1.25, places=6)

    def test_property_total_is_net_times_vat_for_any_spot_price(self):
        rng = random.Random(20261218)
        for _ in range(50):
            spot = [rng.uniform(-0.5, 5) for _ in range(96)]
            markup = rng.uniform(0, 0.2)
            for p in ep.compose(spots(prices=spot), charges(), "DK2", markup).value:
                net = p.spot + p.grid + p.transmission + p.system + p.tax + p.markup
                self.assertAlmostEqual(p.total, net * 1.25, places=5)

    def test_grid_tariff_follows_local_hour_in_summer_time_too(self):
        out = ep.compose(spots(dt.date(2026, 7, 1)), charges(valid_from=0), "DK2", 0).value
        at = {ep.dk_local(p.start).hour: p.grid for p in out}
        self.assertEqual((at[5], at[6], at[17], at[21]), (0.106175, 0.318524, 0.955573, 0.318524))

    def test_a_slot_without_a_tariff_is_an_error_not_a_cheap_price(self):
        result = ep.compose(spots(), charges(valid_to=D0 + 3600), "DK2", 0)
        self.assertIsInstance(result, ep.Err)
        self.assertIn("grid", result.reason)

    def test_a_newer_tariff_row_wins_where_rows_overlap(self):
        newer = ep.Charge("grid", D0 - 3600, None, (2.0,) * 24)
        self.assertEqual({p.grid for p in ep.compose(spots(), charges() + [newer], "DK2", 0).value}, {2.0})

    def test_merge_adds_and_replaces_by_slot(self):
        merged = ep.merge([price(D0, 1.0), price(D0 + 900, 1.0)], [price(D0 + 900, 2.0), price(D0 + 1800, 3.0)])
        self.assertEqual([(p.start, p.total) for p in merged], [(D0, 1.0), (D0 + 900, 2.0), (D0 + 1800, 3.0)])

    def test_prices_round_trip_through_the_csv(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(pathlib.Path(directory) / "prices.csv")
            ep.save_prices(priced(), path)
            self.assertEqual(ep.load_prices(path), priced())
            with open(path) as stream:
                self.assertEqual(next(csv.reader(stream)), ep.COLUMNS)


class FetchWindowTest(unittest.TestCase):
    NOON = D0 + 12 * 3600
    AFTERNOON = D0 + 14 * 3600

    def test_nothing_to_fetch_once_today_is_known_and_tomorrow_is_not_due(self):
        self.assertIsNone(ep.fetch_window(priced(), self.NOON, DAY))

    def test_tomorrow_is_needed_from_publish_hour_on(self):
        self.assertEqual(ep.fetch_window(priced(), self.AFTERNOON, DAY), (TOMORROW, TOMORROW))
        self.assertIsNone(ep.fetch_window(priced() + priced(TOMORROW), self.AFTERNOON, DAY))

    def test_history_back_to_the_first_power_reading_is_backfilled(self):
        self.assertEqual(ep.fetch_window(priced(), self.NOON, DAY - dt.timedelta(days=3)), (DAY - dt.timedelta(days=3), DAY))

    def test_a_partly_priced_day_is_missing(self):
        self.assertEqual(ep.fetch_window(priced()[:-1], self.NOON, DAY), (DAY, DAY))

    def test_waiting_for_tomorrow_retries_at_most_every_retry_period(self):
        tomorrow_only = (TOMORROW, TOMORROW)
        self.assertTrue(ep.should_fetch(tomorrow_only, self.AFTERNOON, None))
        self.assertFalse(ep.should_fetch(tomorrow_only, self.AFTERNOON, self.AFTERNOON - 60))
        self.assertTrue(ep.should_fetch(tomorrow_only, self.AFTERNOON, self.AFTERNOON - ep.RETRY_SECONDS))
        self.assertTrue(ep.should_fetch((DAY, TOMORROW), self.AFTERNOON, self.AFTERNOON - 60))  # today missing: always
        self.assertFalse(ep.should_fetch(None, self.AFTERNOON, None))


class WindowTest(unittest.TestCase):
    def test_windows_are_runs_at_the_factor_of_the_median_or_more(self):
        windows = ep.expensive_windows(flat_day(DAY, 2.0, spikes=[(17, 21, 3.2), (7, 8, 2.9)]), 1.5)
        self.assertEqual([(w.start, w.end, w.peak) for w in windows], [(D0 + 17 * 3600, D0 + 21 * 3600, 3.2)])

    def test_a_lone_expensive_quarter_hour_is_not_a_window(self):
        self.assertEqual(ep.expensive_windows(flat_day(DAY, 2.0, spikes=[(9, 9.25, 9.0)]), 1.5), [])
        self.assertEqual(len(ep.expensive_windows(flat_day(DAY, 2.0, spikes=[(9, 9.5, 9.0)]), 1.5)), 1)

    def test_a_gap_in_the_slots_splits_a_window(self):
        day = [p for p in flat_day(DAY, 2.0, spikes=[(17, 21, 3.2)]) if p.start != D0 + 19 * 3600]
        self.assertEqual(len(ep.expensive_windows(day, 1.5)), 2)

    def test_property_every_window_slot_is_at_the_threshold_and_windows_never_overlap(self):
        rng = random.Random(42)
        for _ in range(100):
            day = [price(D0 + i * 900, rng.uniform(0.5, 5)) for i in range(96)]
            threshold = 1.5 * statistics.median(p.total for p in day)
            windows = ep.expensive_windows(day, 1.5)
            for w in windows:
                self.assertGreaterEqual(w.end - w.start, ep.MIN_WINDOW_SECONDS)
                self.assertTrue(all(p.total >= threshold for p in day if w.start <= p.start < w.end))
            for a, b in zip(windows, windows[1:]):
                self.assertLessEqual(a.end, b.start)

    def test_cheapest_three_hours(self):
        cheap = ep.cheapest_block(flat_day(DAY, 2.0, spikes=[(3, 4, 0.5), (2, 5, 1.0)]))
        self.assertEqual((cheap.start, cheap.end), (D0 + 2 * 3600, D0 + 5 * 3600))
        self.assertAlmostEqual(cheap.mean, (1.0 + 0.5 + 1.0) / 3)

    def test_derive_skips_days_not_fully_priced(self):
        out = ep.derive(flat_day(DAY, 2.0)[:-1] + flat_day(TOMORROW, 2.0), 1.5, [DAY, TOMORROW])
        self.assertEqual(list(out), [TOMORROW.isoformat()])
        self.assertEqual(out[TOMORROW.isoformat()]["bounds"], list(ep.day_bounds(TOMORROW)))

    def test_derived_windows_and_cheapest_are_named(self):
        out = ep.derive(flat_day(DAY, 2.0, spikes=[(17, 21, 3.2), (3, 6, 1.0)]), 1.5, [DAY])[DAY.isoformat()]
        self.assertEqual(out["windows"], [{"start": D0 + 17 * 3600, "end": D0 + 21 * 3600, "peak": 3.2, "mean": 3.2}])
        self.assertEqual(out["cheapest"], {"start": D0 + 3 * 3600, "end": D0 + 6 * 3600, "mean": 1.0})


class PriceEnergyTest(unittest.TestCase):
    def test_a_reading_is_spread_over_the_slots_it_spans(self):
        out = ep.price_energy([{"ts": D0 + 1350, "interval": 900, "wh": 1000}], [price(D0, 1.0), price(D0 + 900, 3.0)])
        self.assertEqual(out, {"costByDay": {DAY.isoformat(): 2.0}, "pricedKwhByDay": {DAY.isoformat(): 1.0}})

    def test_energy_without_a_price_is_left_out_of_both_maps(self):
        out = ep.price_energy([{"ts": D0 + 900, "interval": 1800, "wh": 1000}], [price(D0, 2.0)])
        self.assertEqual(out, {"costByDay": {DAY.isoformat(): 1.0}, "pricedKwhByDay": {DAY.isoformat(): 0.5}})

    def test_property_fully_priced_energy_is_all_counted_at_a_price_between_the_extremes(self):
        rng = random.Random(1218)
        prices = [price(D0 + i * 900, rng.uniform(0.5, 5)) for i in range(96 * 2)]
        for _ in range(100):
            rows, t = [], D0 + rng.randint(0, 3600)
            while True:
                interval = rng.choice([900, 900, 30, 5000])
                if t + interval > D0 + 2 * 86400:
                    break
                t += interval
                rows.append({"ts": t, "interval": interval, "wh": rng.uniform(0, 400)})
            out = ep.price_energy(rows, prices)
            kwh = sum(r["wh"] for r in rows) / 1000
            self.assertAlmostEqual(sum(out["pricedKwhByDay"].values()), kwh, places=2)
            cost = sum(out["costByDay"].values())
            self.assertLessEqual(cost, kwh * 5 + 0.01)
            self.assertGreaterEqual(cost, kwh * 0.5 - 0.01)


class AlertTest(unittest.TestCase):
    def setUp(self):
        self.prices = flat_day(DAY, 2.0, spikes=[(17, 21, 3.2)]) + flat_day(TOMORROW, 2.0, spikes=[(8, 10, 3.5)])

    def due(self, now, sent=(), watts=300.0):
        return ep.due_alerts(self.prices, now, {k: 0 for k in sent}, watts, 1.5, 1800)

    def test_tomorrows_windows_are_announced_once_tomorrow_is_priced(self):
        [alert] = [a for a in self.due(D0 + 14 * 3600) if a.key.startswith("day:")]
        self.assertEqual(alert.key, f"day:{TOMORROW.isoformat()}")
        self.assertIn("08:00–10:00", alert.text)
        self.assertIn("up to 3.50 kr/kWh", alert.text)
        self.assertIn("Cheapest 3 h", alert.text)
        self.assertIn(f"{0.3 * 2 * 3.5:.2f} kr", alert.text)  # 300 W for 2 h at 3.50 kr

    def test_no_announcement_for_a_flat_tomorrow_or_an_unpriced_one(self):
        flat = flat_day(DAY, 2.0) + flat_day(TOMORROW, 2.0)
        self.assertEqual(ep.due_alerts(flat, D0 + 14 * 3600, {}, None, 1.5, 1800), [])
        today_only = ep.due_alerts(self.prices[:96], D0 + 14 * 3600, {}, None, 1.5, 1800)
        self.assertEqual([a for a in today_only if a.key.startswith("day:")], [])

    def test_a_window_warns_within_the_lead_time_and_not_before(self):
        start = D0 + 17 * 3600
        self.assertEqual(self.due(start - 1801, sent=[f"day:{TOMORROW}"]), [])
        [alert] = self.due(start - 1200, sent=[f"day:{TOMORROW}"])
        self.assertEqual(alert.key, f"window:{start}")
        self.assertIn("in 20 min", alert.text)
        self.assertIn("1.6× the day's median", alert.text)

    def test_a_window_already_under_way_warns_now_and_a_finished_one_never(self):
        start, end = D0 + 17 * 3600, D0 + 21 * 3600
        [alert] = self.due(start + 600, sent=[f"day:{TOMORROW}"])
        self.assertIn("Expensive electricity now", alert.text)
        self.assertEqual(self.due(end, sent=[f"day:{TOMORROW}"]), [])

    def test_sent_messages_are_not_due_again(self):
        start = D0 + 17 * 3600
        self.assertEqual(self.due(start - 600, sent=[f"day:{TOMORROW}", f"window:{start}"]), [])

    def test_the_cost_line_needs_a_power_reading(self):
        [alert] = self.due(D0 + 17 * 3600 - 600, sent=[f"day:{TOMORROW}"], watts=None)
        self.assertNotIn("desktop costs", alert.text)

    def test_typical_watts_is_the_recent_median_ignoring_downtime_gaps(self):
        now = D0 + 86400
        rows = [{"ts": now - 3600, "interval": 900, "avg": 100}, {"ts": now - 1800, "interval": 900, "avg": 300},
                {"ts": now - 900, "interval": 900, "avg": 200}, {"ts": now, "interval": 40000, "avg": 5}]
        self.assertEqual(ep.typical_watts(rows, now), 200)
        self.assertIsNone(ep.typical_watts(rows, now + 3 * 86400))

    def test_old_sent_keys_are_pruned(self):
        self.assertEqual(ep.prune_sent({"a": 0, "b": 10 * 86400}, 11 * 86400), {"b": 10 * 86400})


class TickTest(unittest.TestCase):
    """The shell, end to end against a directory, with fakes for the price source and the sender."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        ep.save_prices(flat_day(DAY, 2.0, spikes=[(17, 21, 3.2)]) + flat_day(TOMORROW, 2.0), str(self.dir / "prices.csv"))
        (self.dir / "power.csv").write_text(
            "ts,when,interval_seconds,energy_wh,avg_watts,sample_watts,relay_closed,counter_reset\n"
            f"{D0 + 3600},x,900,75,300,300,1,0\n{D0 + 4500},x,900,75,300,300,1,0\n")
        self.env = {"TELEGRAM_TOKEN": "t", "TELEGRAM_CHAT_ID": "1"}
        self.sent = []
        self.source = FakeSource()

    def tearDown(self):
        self.tmp.cleanup()

    def sender(self, token, chat, text):
        self.sent.append((token, chat, text))

    def run_tick(self, now, **kw):
        kw.setdefault("sender", self.sender)
        return ep.tick(self.env, now, directory=str(self.dir), source=self.source.port(), **kw)

    def alerts(self):
        return json.loads((self.dir / "alerts.json").read_text())

    def page_view(self):
        """What the stats page makes of the tick's output: the contract between the two scripts."""
        parsed = page.parse_electricity(json.loads((self.dir / "electricity.json").read_text()))
        self.assertNotIsInstance(parsed, page.Rejected, parsed)
        return parsed

    def test_a_due_message_is_sent_once_and_remembered(self):
        now = D0 + 17 * 3600 - 600
        self.assertEqual(self.run_tick(now), 0)
        self.assertEqual([(t, c) for t, c, _ in self.sent], [("t", "1")])
        self.assertEqual(self.run_tick(now + 60), 0)
        self.assertEqual(len(self.sent), 1)
        self.assertIn(f"window:{D0 + 17 * 3600}", self.alerts())
        self.assertEqual(self.source.calls, [])  # everything needed was on disk: no network

    def test_a_failed_send_is_retried_on_the_next_tick(self):
        def refused(*_):
            raise RuntimeError("telegram refused: 502")
        now = D0 + 17 * 3600 - 600
        self.assertEqual(self.run_tick(now, sender=refused), 1)
        self.assertEqual(self.alerts(), {})
        self.run_tick(now + 60)
        self.assertEqual(len(self.sent), 1)

    def test_a_dry_run_or_missing_credentials_never_marks_a_message_sent(self):
        now = D0 + 17 * 3600 - 600
        self.run_tick(now, send=False)
        self.assertFalse((self.dir / "alerts.json").exists())
        self.env = {}
        self.run_tick(now)
        self.assertEqual((self.sent, self.alerts()), ([], {}))

    def test_the_derived_view_is_what_the_page_reads(self):
        self.run_tick(D0 + 12 * 3600, send=False)
        parsed = self.page_view()
        self.assertEqual(len(parsed["slots"]), 96 * 2)  # today and tomorrow; yesterday is not priced here
        self.assertEqual(parsed["costByDay"], {DAY.isoformat(): 0.3})  # 0.15 kWh at 2.00 kr
        window = parsed["days"][DAY.isoformat()]["windows"][0]
        self.assertEqual((window["start"], window["end"]), (D0 + 17 * 3600, D0 + 21 * 3600))
        self.assertEqual(set(parsed["slots"][0]), set(page.SLOT_KEYS))

    def test_an_offline_fetch_still_writes_what_is_known_and_fails_the_run(self):
        (self.dir / "prices.csv").unlink()
        self.source = FakeSource(offline=True)
        self.assertEqual(self.run_tick(D0 + 12 * 3600), 1)
        self.assertIsNone(self.page_view()["fx"])  # no rate yet, and the page still draws the file

    def prices_bytes(self):
        return (self.dir / "prices.csv").read_bytes()

    def test_an_unreadable_spot_reply_fails_the_run_and_keeps_the_prices(self):
        ep.save_prices(flat_day(DAY, 2.0), str(self.dir / "prices.csv"))  # tomorrow missing, so it fetches
        before = self.prices_bytes()
        port = self.source.port()._replace(spot=lambda *a: {"nope": []})
        self.assertEqual(ep.tick(self.env, D0 + 14 * 3600, directory=str(self.dir), send=False, source=port), 1)
        self.assertEqual(self.prices_bytes(), before)

    def test_a_price_list_missing_a_tariff_writes_no_partial_slots(self):
        ep.save_prices(flat_day(DAY, 2.0), str(self.dir / "prices.csv"))
        before = self.prices_bytes()
        self.source = FakeSource(published=[TOMORROW])
        port = self.source.port()._replace(charges=lambda code: {"records": WIRE_CHARGES["records"][1:]})  # no grid tariff
        status = ep.tick(self.env, D0 + 14 * 3600, directory=str(self.dir), send=False, source=port)
        self.assertEqual(status, 1)
        self.assertEqual(self.prices_bytes(), before)

    def test_a_failing_or_malformed_exchange_rate_keeps_the_last_one_and_still_saves_prices(self):
        def ecb_down():
            raise OSError("ECB down")
        for fx in (lambda: "<Cube/>", ecb_down):
            with self.subTest(fx=fx):
                ep.save_prices(flat_day(DAY, 2.0), str(self.dir / "prices.csv"))  # tomorrow missing, so it fetches
                (self.dir / "electricity.json").write_text(json.dumps({"fx": {"date": "2026-12-01", "usdPerDkk": 0.15}}))
                port = FakeSource(published=[TOMORROW]).port()._replace(fx=fx)
                self.assertEqual(ep.tick(self.env, D0 + 14 * 3600, directory=str(self.dir), send=False, source=port), 0)
                self.assertEqual(self.page_view()["fx"], {"date": "2026-12-01", "usdPerDkk": 0.15})
                self.assertEqual(len(ep.load_prices(str(self.dir / "prices.csv"))), 96 * 2)

    def test_a_sent_message_is_remembered_even_if_a_later_send_in_the_same_tick_crashes(self):
        both_due = flat_day(DAY, 2.0, spikes=[(17, 21, 3.2)]) + flat_day(TOMORROW, 2.0, spikes=[(8, 10, 3.5)])
        ep.save_prices(both_due, str(self.dir / "prices.csv"))
        calls = []

        def second_crashes(token, chat, text):
            calls.append(text)
            if len(calls) == 2:
                raise KeyboardInterrupt  # anything the loop does not catch: a kill, a bug
        with self.assertRaises(KeyboardInterrupt):
            self.run_tick(D0 + 17 * 3600 - 600, sender=second_crashes)  # the day message, then the window warning
        self.assertEqual(list(self.alerts()), [f"day:{TOMORROW}"])

    def test_a_corrupt_alerts_file_is_reported_not_silently_reset(self):
        (self.dir / "alerts.json").write_text("{truncated")
        import contextlib
        import io
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.run_tick(D0 + 12 * 3600, send=False)
        self.assertIn("alerts.json is unreadable", err.getvalue())

    def test_tomorrow_is_fetched_when_due_retried_while_unpublished_and_then_left_alone(self):
        ep.save_prices(flat_day(DAY, 2.0), str(self.dir / "prices.csv"))
        afternoon = D0 + 14 * 3600
        self.assertEqual(self.run_tick(afternoon - 7200, send=False), 0)  # noon: tomorrow is not due
        self.assertEqual(self.source.calls, [])
        self.run_tick(afternoon, send=False)  # due, not published yet
        self.run_tick(afternoon + 900, send=False)  # within the retry period: no call
        self.assertEqual(self.source.calls, [(TOMORROW, TOMORROW)])
        self.source.published.add(TOMORROW)
        self.run_tick(afternoon + ep.RETRY_SECONDS, send=False)
        self.assertEqual(len(self.source.calls), 2)
        self.assertEqual(len(ep.load_prices(str(self.dir / "prices.csv"))), 96 * 2)
        derived = json.loads((self.dir / "electricity.json").read_text())
        self.assertAlmostEqual(derived["fx"]["usdPerDkk"], 1.05 / 7.46)
        self.run_tick(afternoon + 2 * ep.RETRY_SECONDS, send=False)
        self.assertEqual(len(self.source.calls), 2)  # complete: never asks again

    def test_fetched_prices_are_the_full_price(self):
        (self.dir / "prices.csv").unlink()
        self.source = FakeSource(published=[DAY])
        self.run_tick(D0 + 12 * 3600, send=False)
        at_18 = next(p for p in ep.load_prices(str(self.dir / "prices.csv")) if p.start == D0 + 18 * 3600)
        self.assertAlmostEqual(at_18.total, (1.5 + 0.955573 + 0.043 + 0.072 + 0.008) * 1.25, places=5)  # 18:00 is peak tariff


class TelegramOutcomeTest(unittest.TestCase):
    def test_only_an_ok_true_object_is_delivery(self):
        self.assertEqual(ep.telegram_outcome('{"ok": true, "result": {}}'), ep.Ok(None))
        for body in ('{"ok": false, "error_code": 400, "description": "chat not found"}', '{"ok": "yes"}', "[]", "null"):
            self.assertIsInstance(ep.telegram_outcome(body), ep.Err, body)

    def test_a_refusal_names_the_code_and_description(self):
        err = ep.telegram_outcome('{"ok": false, "error_code": 401, "description": "Unauthorized"}')
        self.assertEqual(err.reason, "telegram refused: 401 Unauthorized")

    def test_a_non_json_reply_is_a_refusal_not_a_crash(self):
        err = ep.telegram_outcome("<html>502 Bad Gateway</html>")
        self.assertIsInstance(err, ep.Err)
        self.assertIn("not JSON", err.reason)


class DaylightSavingDayTest(unittest.TestCase):
    """The last Sunday of October has 25 hours, 100 slots; the last Sunday of March 23 hours, 92."""

    def test_long_and_short_days_compose_completely_and_derive(self):
        for day, n in ((dt.date(2026, 10, 25), 100), (dt.date(2026, 3, 29), 92)):
            prices = ep.compose(spots(day), charges(valid_from=0), "DK2", 0).value
            self.assertEqual(len(prices), n)
            self.assertTrue(ep.day_complete(prices, day))
            self.assertTrue(ep.day_complete(prices[:-1] + [], day) is False)
            self.assertEqual(list(ep.derive(prices, 1.5, [day])), [day.isoformat()])
            self.assertIsNone(ep.fetch_window(prices, ep.day_bounds(day)[0] + 3600, day))

    def test_the_grid_tariff_follows_the_wall_clock_through_the_repeated_hour(self):
        day = dt.date(2026, 10, 25)
        prices = ep.compose(spots(day), charges(valid_from=0), "DK2", 0).value
        hours = [ep.dk_local(p.start).hour for p in prices]
        self.assertEqual(hours.count(2), 8)  # 02:00-03:00 happens twice
        self.assertEqual({p.grid for p in prices if ep.dk_local(p.start).hour == 2}, {0.106175})

    def test_energy_across_the_repeated_hour_counts_once_on_its_own_day(self):
        day = dt.date(2026, 10, 25)
        start, _ = ep.day_bounds(day)
        prices = [price(t, 2.0) for t in range(start, start + 5 * 3600, 900)]
        rows = [{"ts": start + 3 * 3600 + 450, "interval": 3600, "wh": 1000}]  # straddles the second 02:00
        out = ep.price_energy(rows, prices)
        self.assertEqual(out, {"costByDay": {day.isoformat(): 2.0}, "pricedKwhByDay": {day.isoformat(): 1.0}})


class ConfigTest(unittest.TestCase):
    def test_defaults_are_copenhagen_radius_and_altid(self):
        c = ep.Config.from_env({})
        self.assertEqual((c.area, c.grid_owner, c.grid_code, c.supplier, c.supplier_note, c.markup, c.factor, c.lead_seconds),
                         ("DK2", "Radius Elnet A/S", "DT_C_01", "Altid Energi", "", 0.0, 1.5, 1800))


if __name__ == "__main__":
    unittest.main()
