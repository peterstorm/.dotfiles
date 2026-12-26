#!/usr/bin/env python3
"""Unit tests for the stats page: payload builder (pure) and HTML render (shell).

The view itself is exercised by tests/stats-page-core.test.mjs (pure JS) and by the
browser checks recorded in the PR; this file pins the data contract between them.
"""

import contextlib
import importlib.util
import io
import json
import pathlib
import random
import tempfile
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SHARED = ROOT / "scripts" / "inference" / "shared"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


page = load_module("vllm_stats_page_under_test", SHARED / "vllm-stats-page.py")
power_record = load_module("vllm_stats_power_record_for_page", SHARED / "vllm-stats-power-record.py")

DAY = 86400
NOON = 1_796_731_200  # a fixed instant; tests derive days from it with the same local-day rule as the page


def row(ts, model, gen=0.0, prompt=0.0, req=0.0, interval=900.0, engine="vllm", prate=None, grate=None):
    return {"ts": ts, "when": "", "model": model, "engine": engine, "endpoint": "e", "prompt": prompt,
            "generation": gen, "requests": req, "interval": interval, "prompt_rate": prate, "generation_rate": grate}


def prow(ts, wh, avg, sample=None, interval=900):
    return {"ts": ts, "interval": float(interval), "wh": wh, "avg": avg, "sample": avg if sample is None else sample}


class FamilyTest(unittest.TestCase):
    def test_builds_of_one_model_collapse_into_one_family(self):
        names = ["glm-5.3-flash-exl3-k4-vision-fp8kv-mtp-359k-v10", "glm-5.3-flash-hyperflare-tp2-v17", "glm-5.3-flash-spark-tp2-v14"]
        self.assertEqual({page.family_of(n) for n in names}, {("glm-5.3-flash", "GLM-5.3 Flash")})

    def test_neighbouring_models_stay_apart(self):
        ids = {page.family_of(n)[0] for n in ["deepseek-v4-flash", "deepseek-v4-flash-vision", "deepseek-v4.1-flash-native",
                                              "qwen3.8-27b", "muse-glimmer-30b", "warmind-1017-native", "glm-5.3-uncensored-native"]}
        self.assertEqual(ids, {"deepseek-v4-flash", "deepseek-v4.1-flash", "qwen3.8", "muse-glimmer", "warmind", "glm-5.3-native"})

    def test_both_nano_models_are_one_family_not_warminds(self):
        nano = ("nemochonk-nano", "NemoChonk Nano")
        self.assertEqual({page.family_of(n) for n in ["nemochonk-nano-95b-duo-tp1", "warmind-nano-95b-duo-tp1"]}, {nano})
        self.assertEqual(page.family_of("warmind-1214-duo-tp2")[0], "warmind")
        self.assertEqual(page.variant_of("nemochonk-nano-95b-duo-tp1", "nemochonk-nano"), "95b-duo-tp1")

    def test_both_glimmer_models_are_one_family_with_the_older_glimmer(self):
        ids = {page.family_of(n)[0] for n in ["muse-glimmer-1.5-30b-duo-tp1", "warmind-glimmer-30b-duo-tp1", "muse-glimmer-30b"]}
        self.assertEqual(ids, {"muse-glimmer"})

    def test_the_pre_tracking_aggregate_is_its_own_family(self):
        self.assertEqual(page.family_of(page.LEGACY_MODEL), page.LEGACY_FAMILY)

    def test_unknown_models_are_their_own_family_under_their_own_name(self):
        self.assertEqual(page.family_of("Brand-New-Model"), ("brand-new-model", "Brand-New-Model"))

    def test_variant_is_what_distinguishes_a_build_inside_its_family(self):
        self.assertEqual(page.variant_of("glm-5.3-flash-hyperflare-tp2-v17", "glm-5.3-flash"), "hyperflare-tp2-v17")
        self.assertEqual(page.variant_of("qwen3.8-27b", "qwen3.8"), "27b")
        self.assertEqual(page.variant_of("glm-5.3-flash", "glm-5.3-flash"), "glm-5.3-flash")  # nothing to strip
        self.assertEqual(page.variant_of("warmind-1017-native", "warmind"), "1017-native")
        self.assertEqual(page.variant_of("glm-5.3-uncensored-native", "glm-5.3-native"), "uncensored-native")  # shares only the leading tokens
        self.assertEqual(page.variant_of("deepseek-v4.1-flash-native", "deepseek-v4.1-flash"), "native")


class LoadTest(unittest.TestCase):
    def test_legacy_five_column_files_load_as_the_historical_aggregate(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "stats.csv"
            path.write_text("ts,when,prompt_tokens,generation_tokens,requests\n100,x,10,5,2\n")
            rows = page.load(str(path))
            self.assertEqual((rows[0]["model"], rows[0]["generation"]), (page.LEGACY_MODEL, 5.0))

    def test_missing_files_are_empty_not_errors(self):
        self.assertEqual(page.load("/nonexistent/stats.csv"), [])
        self.assertEqual(page.load_power("/nonexistent/power.csv"), [])

    def test_power_rows_skip_junk_and_sort(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "power.csv"
            path.write_text(",".join(power_record.COLUMNS) + "\n200,x,900,60,240,250,1,0\njunk,x,900,60,240,250,1,0\n100,x,900,30,120,130,1,0\n")
            self.assertEqual([r["ts"] for r in page.load_power(str(path))], [100, 200])


class PayloadTest(unittest.TestCase):
    def setUp(self):
        self.now = NOON
        self.rows = [
            row(self.now - 40 * DAY, "glm-5.3-flash-a", gen=100, prompt=1000, req=2),
            row(self.now - 3 * DAY, "glm-5.3-flash-b", gen=300, prompt=3000, req=5, interval=600),
            row(self.now - 3 * DAY + 900, "qwen3.8-27b", gen=50, prompt=500, req=1, interval=7200),  # a long gap: not a clean window
            row(self.now - 1800, "glm-5.3-flash-b", gen=0, prompt=0, req=0),  # idle row
            row(self.now - 900, "glm-5.3-flash-b", gen=40, prompt=400, req=1, prate=5.0, grate=1.0),
            row(self.now - 900, "qwen3.8-27b", gen=0, prompt=0, req=0, prate=2.0, grate=0.5),
        ]
        self.payload = page.build_payload(self.rows, [], self.now)

    def test_the_payload_is_plain_json(self):
        self.assertEqual(json.loads(json.dumps(self.payload)), self.payload)

    def test_models_keep_first_seen_order_and_know_their_family_and_variant(self):
        names = [m["name"] for m in self.payload["models"]]
        self.assertEqual(names, ["glm-5.3-flash-a", "glm-5.3-flash-b", "qwen3.8-27b"])
        b = self.payload["models"][1]
        self.assertEqual((b["family"], b["variant"], b["engine"]), ("glm-5.3-flash", "b", "vllm"))

    def test_families_are_ordered_by_lifetime_output_with_history_last(self):
        rows = self.rows + [row(self.now - 2 * DAY, page.LEGACY_MODEL, gen=10_000_000, engine="legacy")]
        ids = [f["id"] for f in page.build_payload(rows, [], self.now)["families"]]
        self.assertEqual(ids, ["glm-5.3-flash", "qwen3.8", "historical"])  # historical is biggest here and still last

    def test_days_sum_per_build_and_every_row_is_accounted_for(self):
        days = {d["d"]: d for d in self.payload["days"]}
        self.assertEqual(sum(u[2] for d in days.values() for u in d["u"]), 490)  # 100+300+50+40
        self.assertEqual(sum(u[1] for d in days.values() for u in d["u"]), 4900)
        self.assertEqual(sum(u[3] for d in days.values() for u in d["u"]), 9)

    def test_active_totals_count_only_clean_windows_that_served_tokens(self):
        a = [sum(d["a"][i] for d in self.payload["days"]) for i in range(3)]
        # clean: the 900 s row (100 gen), the 600 s row (300 gen), the 900 s row (40 gen); the 7200 s gap and idle rows are out
        self.assertEqual(a, [440, 4400, 900 + 600 + 900])

    def test_latest_is_the_last_build_that_served_tokens_not_an_idle_row(self):
        self.assertEqual(self.payload["latest"], {"ts": self.now - 900, "model": 1})

    def test_recent_window_is_the_last_24_hours_only(self):
        recent = self.payload["recent"]
        self.assertEqual(recent["to"] - recent["from"], DAY)
        self.assertEqual(recent["tp"], [[self.now - 900, 7.0, 1.5]])  # rates of the two rows at that instant, summed

    def test_energy_is_attributed_to_the_day_it_ended_and_remembers_when_tracking_began(self):
        power = [prow(self.now - 1800, 100, 400), prow(self.now - 900, 50, 200), prow(self.now, 25, 100)]
        energy = page.build_payload(self.rows, power, self.now)["energy"]
        self.assertAlmostEqual(sum(energy["kwhByDay"].values()), 0.175)
        self.assertEqual(energy["since"], page.day_of(self.now - 1800 - 900))

    def test_no_power_data_means_no_energy_not_zero_energy(self):
        self.assertEqual(self.payload["energy"], {"since": None, "kwhByDay": {}, "splitByDay": {}})

    def test_an_empty_ledger_still_builds(self):
        payload = page.build_payload([], [], self.now)
        self.assertEqual((payload["days"], payload["models"], payload["latest"]), ([], [], None))

    def test_pricing_and_tariff_travel_with_the_payload(self):
        self.assertEqual(self.payload["pricing"], page.PRICING)
        self.assertEqual(self.payload["tariff"], page.DEFAULT_TARIFF)  # the fallback for energy without a price
        self.assertEqual(self.payload["defaultCacheHit"], 0.95)  # agent loops re-send long contexts; see the PR for the measured rates


ELECTRICITY = {
    "area": "DK2", "supplier": "Altid Energi", "supplierNote": "", "gridOwner": "Radius Elnet A/S", "markup": 0.0, "vat": 0.25, "factor": 1.5,
    "updatedTs": NOON, "fx": {"date": "2026-12-17", "usdPerDkk": 0.14},
    "days": {"2026-12-18": {"bounds": [NOON - 12 * 3600, NOON + 12 * 3600], "median": 2.1,
                            "windows": [{"start": NOON + 5 * 3600, "end": NOON + 9 * 3600, "peak": 3.0, "mean": 2.9}],
                            "cheapest": {"start": NOON - 9 * 3600, "end": NOON - 6 * 3600, "mean": 1.5}}},
    "slots": [{"start": NOON, "seconds": 900, "total": 2.13, "spot": 1.27, "grid": 0.32, "transmission": 0.043,
               "system": 0.072, "tax": 0.008, "markup": 0.0}],
    "costByDay": {"2026-12-18": 22.6}, "pricedKwhByDay": {"2026-12-18": 10.7},
    "gridCode": "DT_C_01", "lastAttemptTs": None,  # extra keys the page does not draw
}


class ElectricityTest(unittest.TestCase):
    def test_the_page_carries_the_part_it_draws_and_nothing_else(self):
        parsed = page.parse_electricity(ELECTRICITY)
        self.assertEqual(set(parsed), page.ELECTRICITY_KEYS)
        self.assertEqual(page.build_payload([], [], NOON, parsed)["electricity"]["costByDay"], {"2026-12-18": 22.6})

    def test_no_file_means_no_price_panel_not_a_broken_page(self):
        self.assertIsNone(page.load_electricity("/nonexistent/electricity.json"))
        self.assertIsNone(page.build_payload([], [], NOON)["electricity"])

    def test_a_malformed_file_is_rejected_whole(self):
        broken = [
            "not a dict",
            {k: v for k, v in ELECTRICITY.items() if k != "slots"},
            {**ELECTRICITY, "slots": [{"start": NOON, "seconds": 900, "total": 2.13}]},  # a slot missing its components
            {**ELECTRICITY, "slots": [[NOON, 900, 2.13, 1.27, 0.32, 0.043, 0.072, 0.008, 0.0]]},  # the old positional shape
            {**ELECTRICITY, "fx": {"usdPerDkk": "0.14"}},
            {**ELECTRICITY, "days": {"2026-12-18": {"median": 2.1, "windows": []}}},  # no bounds: the old format
            {**ELECTRICITY, "days": {"2026-12-18": {**ELECTRICITY["days"]["2026-12-18"], "windows": [[1, 2, 3, 4]]}}},
            {**ELECTRICITY, "costByDay": []},
        ]
        for raw in broken:
            self.assertIsInstance(page.parse_electricity(raw), page.Rejected, raw)
        self.assertNotIsInstance(page.parse_electricity({**ELECTRICITY, "fx": None}), page.Rejected)  # no rate yet is fine
        self.assertIn("slots", page.parse_electricity({k: v for k, v in ELECTRICITY.items() if k != "slots"}).reason)

    def test_an_unreadable_file_is_none(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "electricity.json"
            path.write_text("{truncated")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertIsNone(page.load_electricity(str(path)))
            self.assertIn("not drawn: unreadable", err.getvalue())  # a rejected file is reported, not silently hidden
            path.write_text(json.dumps(ELECTRICITY))
            self.assertIsNotNone(page.load_electricity(str(path)))


class EnergySplitTest(unittest.TestCase):
    """Each power interval is generating, idle or off, judged by the token windows it overlaps."""

    T = NOON - 6 * 3600  # a block of quarter hours, well inside one local day

    def split(self, power, rows):
        windows = page.generating_windows(rows)
        return [page.classify_power(p, windows, [w.end for w in windows]) for p in power]

    def test_an_interval_overlapping_a_generating_window_is_generating_and_carries_its_tokens(self):
        # the token recorder ran one second before the power recorder: the usual skew
        [piece] = self.split([prow(self.T + 900, 150, 600)], [row(self.T + 899, "m", gen=900, interval=900)])
        self.assertEqual(piece.state, "generating")
        self.assertAlmostEqual(piece.tokens, 900 * 899 / 900)

    def test_recorder_skew_alone_does_not_make_an_interval_generating(self):
        # the window ends one second into the next power interval; that second is skew, not work
        pieces = self.split([prow(self.T, 50, 200), prow(self.T + 900, 50, 200)], [row(self.T + 1, "m", gen=900, interval=900)])
        self.assertEqual([p.state for p in pieces], ["generating", "idle"])

    def test_a_window_straddling_two_intervals_is_shared_pro_rata_not_counted_twice(self):
        pieces = self.split([prow(self.T, 50, 200), prow(self.T + 900, 50, 200)], [row(self.T + 450, "m", gen=900, interval=900)])
        self.assertEqual([p.state for p in pieces], ["generating", "generating"])
        self.assertAlmostEqual(sum(p.tokens for p in pieces), 900)

    def test_intervals_without_tokens_are_idle_and_downtime_gaps_are_off(self):
        pieces = self.split(
            [prow(self.T, 50, 200), prow(self.T + 40_000, 30, 3, interval=39_100)],
            [row(self.T, "m", gen=0, interval=900), row(self.T + 40_000, "m", gen=500, interval=39_100)])  # an unclean window cannot vouch for an interval
        self.assertEqual([p.state for p in pieces], ["idle", "off"])
        self.assertEqual([p.tokens for p in pieces], [0.0, 0.0])

    def test_short_manual_polls_still_match_their_window(self):
        [piece] = self.split([prow(self.T + 29, 8, 1000, interval=29)], [row(self.T + 28, "m", gen=50, interval=29)])
        self.assertEqual(piece.state, "generating")

    def test_the_split_partitions_each_days_energy_and_never_invents_tokens(self):
        """Property, over seeded random ledgers: generating + idle + off is the day's kWh, and the tokens
        attributed never exceed the clean tokens generated."""
        rng = random.Random(20261210)
        for _ in range(200):
            power, rows, t, s = [], [], self.T, self.T + rng.randint(-5, 5)
            for _ in range(rng.randint(1, 30)):
                interval = rng.choice([900, 900, 900, 30, 5000])
                t += interval
                power.append(prow(t, rng.uniform(0, 300), 0, interval=interval))
            while s < t:
                interval = rng.choice([900, 900, 600, 4000])
                s += interval
                rows.append(row(s, "m", gen=rng.choice([0, 0, rng.randint(1, 5000)]), interval=interval))
            energy = page.build_energy(power, rows)
            for day, kwh in energy["kwhByDay"].items():
                states = energy["splitByDay"][day]
                self.assertAlmostEqual(sum(states[k][0] for k in page.ENERGY_STATES), kwh, places=3)
            attributed = sum(states["generating"][2] for states in energy["splitByDay"].values())
            clean = sum(r["generation"] for r in rows if page.is_clean_active(r))
            self.assertLessEqual(attributed, clean + len(power))  # per-day rounding only

    def test_the_payload_carries_the_split_by_day(self):
        energy = page.build_payload([row(self.T + 899, "m", gen=900, interval=900)], [prow(self.T + 900, 150, 600), prow(self.T + 1800, 50, 200)], NOON)["energy"]
        day = page.day_of(self.T + 900)
        self.assertEqual(energy["splitByDay"][day], {"generating": [0.15, 900, 899], "idle": [0.05, 900], "off": [0.0, 0]})


class RenderTest(unittest.TestCase):
    def test_the_page_is_one_self_contained_file_with_no_placeholders_left(self):
        html = page.render_html(page.build_payload([row(NOON, "qwen3.8-27b", gen=1, prompt=1, req=1)], [], NOON))
        for placeholder in ("{{CSS}}", "{{CORE_JS}}", "{{VIEW_JS}}", "{{DATA}}"):
            self.assertNotIn(placeholder, html)
        self.assertIn("StatsCore", html)
        self.assertIn('id="stats-data"', html)
        self.assertNotIn("http://", html.replace("http://www.w3.org/2000/svg", ""))  # no network, no CDN

    def test_hostile_model_names_cannot_break_out_of_the_data_script(self):
        evil = "x</script><script>alert(1)</script>"
        html = page.render_html(page.build_payload([row(NOON, evil, gen=1, prompt=1, req=1)], [], NOON))
        body = html.split('id="stats-data">', 1)[1].split("</script>", 1)[0]
        self.assertNotIn("<", body)  # every "<" is escaped, so no tag or comment can open inside the data
        self.assertEqual(json.loads(body)["models"][0]["name"], evil)  # still round-trips

    def test_write_is_atomic_and_leaves_no_temporary_file(self):
        with tempfile.TemporaryDirectory() as directory:
            target = pathlib.Path(directory) / "heatmap" / "index.html"
            page.write_atomic(str(target), "<p>hi</p>")
            self.assertEqual(target.read_text(), "<p>hi</p>")
            self.assertEqual([p.name for p in target.parent.iterdir()], ["index.html"])

    def test_main_writes_the_page_from_the_csvs(self):
        with tempfile.TemporaryDirectory() as directory:
            pathlib.Path(directory, "stats.csv").write_text(
                "ts,when,model,engine,endpoint,prompt_tokens,generation_tokens,requests,interval_seconds,prompt_tokens_per_second,generation_tokens_per_second\n"
                f"{int(time.time())},now,qwen3.8-27b,vllm,e,10,5,1,900,1,1\n")
            old = (page.DIR, page.DEFAULT_OUT)
            page.DIR, page.DEFAULT_OUT = directory, str(pathlib.Path(directory) / "heatmap" / "index.html")
            try:
                self.assertEqual(page.main(["--write"]), 0)
            finally:
                page.DIR, page.DEFAULT_OUT = old
            self.assertIn("Local inference", (pathlib.Path(directory) / "heatmap" / "index.html").read_text())


if __name__ == "__main__":
    unittest.main()
