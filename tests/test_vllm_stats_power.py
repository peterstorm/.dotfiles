#!/usr/bin/env python3
"""Unit tests for the wall-socket power ledger (Shelly plug) and its stats-page section."""

import importlib.util
import pathlib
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


power = load_module("vllm_stats_power_record", SHARED / "vllm-stats-power-record.py")
heatmap = load_module("vllm_stats_heatmap_power", SHARED / "vllm-stats-heatmap.py")

READING = {"total_wh": 1000.0, "watts": 240.0, "relay_closed": True}


class DigestTest(unittest.TestCase):
    def test_matches_rfc7616_sha256_vector(self):
        challenge = power.parse_digest_challenge(
            'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, '
            'nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="x"'
        )
        header = power.digest_authorization(
            challenge, "Mufasa", "Circle of Life", "GET", "/dir/index.html",
            "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ",
        )
        self.assertIn('response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"', header)

    def test_refuses_challenges_it_cannot_answer(self):
        self.assertIsNone(power.parse_digest_challenge('Basic realm="x"'))
        self.assertIsNone(power.parse_digest_challenge('Digest realm="x", nonce="n", algorithm=MD5'))
        self.assertIsNone(power.parse_digest_challenge(""))


class ParseReadingTest(unittest.TestCase):
    def test_parses_a_real_status_reply(self):
        reading = power.parse_reading(
            {"id": 0, "output": True, "apower": 237.0, "aenergy": {"total": 65.152, "by_minute": [1, 2, 3]}}
        )
        self.assertEqual(reading, {"total_wh": 65.152, "watts": 237.0, "relay_closed": True})

    def test_unusable_replies_raise_instead_of_reading_as_zero(self):
        for bad in ({}, {"output": True}, None, {"output": True, "apower": -1, "aenergy": {"total": 1}}):
            with self.assertRaises(ValueError):
                power.parse_reading(bad)


class NextRowTest(unittest.TestCase):
    def test_first_poll_only_seeds_the_baseline(self):
        row, state = power.next_row(None, READING, 1_000)
        self.assertIsNone(row)
        self.assertEqual(state, {"ts": 1_000, "total_wh": 1000.0})

    def test_energy_is_the_counter_delta_and_average_follows(self):
        row, state = power.next_row({"ts": 1_000, "total_wh": 1000.0}, {**READING, "total_wh": 1060.0}, 1_900)
        self.assertEqual(row["energy_wh"], 60.0)
        self.assertEqual(row["interval_seconds"], 900)
        self.assertEqual(row["avg_watts"], 240.0)  # 60 Wh over 15 min
        self.assertEqual(row["counter_reset"], 0)
        self.assertEqual(state, {"ts": 1_900, "total_wh": 1060.0})

    def test_a_long_downtime_gap_keeps_exact_energy_and_a_low_average(self):
        row, _ = power.next_row({"ts": 0, "total_wh": 1000.0}, {**READING, "total_wh": 1020.0}, 8 * 3600)
        self.assertEqual(row["energy_wh"], 20.0)
        self.assertAlmostEqual(row["avg_watts"], 2.5)  # ~standby over 8 hours

    def test_a_counter_that_went_backwards_is_a_reset(self):
        row, state = power.next_row({"ts": 0, "total_wh": 5000.0}, {**READING, "total_wh": 12.0}, 900)
        self.assertEqual(row["energy_wh"], 12.0)
        self.assertEqual(row["counter_reset"], 1)
        self.assertEqual(state["total_wh"], 12.0)

    def test_a_clock_that_did_not_advance_records_nothing_and_keeps_the_baseline(self):
        old = {"ts": 500, "total_wh": 1000.0}
        row, state = power.next_row(old, READING, 500)
        self.assertIsNone(row)
        self.assertEqual(state, old)

    def test_energy_is_never_negative(self):
        for before, after in ((0.0, 0.0), (10.0, 500.0), (500.0, 10.0)):
            row, _ = power.next_row({"ts": 0, "total_wh": before}, {**READING, "total_wh": after}, 900)
            self.assertGreaterEqual(row["energy_wh"], 0.0)


class PersistenceTest(unittest.TestCase):
    def test_csv_gets_one_header_and_state_round_trips(self):
        with tempfile.TemporaryDirectory() as directory:
            csv_path, state_path = f"{directory}/power.csv", f"{directory}/power-state.json"
            row, state = power.next_row({"ts": 0, "total_wh": 0.0}, READING, 900)
            power.append_row(row, csv_path)
            power.append_row(row, csv_path)
            lines = pathlib.Path(csv_path).read_text().strip().splitlines()
            self.assertEqual(len(lines), 3)
            self.assertEqual(lines[0].split(","), power.COLUMNS)
            power.save_state(state, state_path)
            self.assertEqual(power.load_state(state_path), state)

    def test_a_missing_or_corrupt_state_means_seed_again(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertIsNone(power.load_state(f"{directory}/nope.json"))
            pathlib.Path(f"{directory}/bad.json").write_text("{not json")
            self.assertIsNone(power.load_state(f"{directory}/bad.json"))


def power_row(ts, wh, avg, sample=None, interval=900):
    return {"ts": ts, "interval": float(interval), "wh": wh, "avg": avg, "sample": avg if sample is None else sample}


class PageSectionTest(unittest.TestCase):
    def test_no_power_rows_renders_nothing(self):
        self.assertEqual(heatmap.power_section([], []), "")

    def test_load_power_skips_bad_rows_and_sorts(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "power.csv"
            path.write_text(
                ",".join(power.COLUMNS) + "\n"
                "200,x,900,60,240,250,1,0\n"
                "junk,x,900,60,240,250,1,0\n"
                "100,x,900,30,120,130,1,0\n"
            )
            self.assertEqual([r["ts"] for r in heatmap.load_power(str(path))], [100, 200])
        self.assertEqual(heatmap.load_power("/nonexistent/power.csv"), [])

    def test_energy_windows_and_daily_totals(self):
        end = int(time.time())
        rows = [power_row(end - 2 * 86400, 1000, 100), power_row(end - 3600, 500, 500), power_row(end, 250, 250)]
        self.assertAlmostEqual(heatmap.power_kwh(rows, end - 86400), 0.75)
        self.assertAlmostEqual(heatmap.power_kwh(rows, end - 7 * 86400), 1.75)
        self.assertAlmostEqual(sum(heatmap.power_daily(rows).values()), 1.75)

    def test_downtime_intervals_are_dots_not_line_segments(self):
        end = 1_000_000
        rows = [power_row(end - 3000, 60, 240), power_row(end - 2100, 60, 240),
                power_row(end - 1200, 20, 2.5, interval=8 * 3600), power_row(end, 60, 240)]
        svg = heatmap.power_chart(rows, end, "t")
        self.assertEqual(svg.count("<polyline"), 1)  # only the two adjacent normal rows join
        self.assertEqual(svg.count("<circle"), 4)  # every row still has its dot and tooltip

    def test_chart_with_nothing_recent_says_so(self):
        self.assertIn("No power samples", heatmap.power_chart([power_row(0, 1, 1)], 10 * 86400, "t"))

    def test_tokens_per_kwh_uses_only_the_window_power_tracking_covers(self):
        end = int(time.time())
        stats = [{"ts": end - 300, "generation": 2_000_000.0, "model": "m"},
                 {"ts": end - 20 * 86400, "generation": 900_000_000.0, "model": "m"}]  # before tracking began
        power_rows = [power_row(end - 2 * 86400, 500, 100), power_row(end - 600, 500, 2000), power_row(end, 500, 2000)]
        value, note = heatmap.tokens_per_kwh(power_rows, stats)
        self.assertEqual(value, heatmap.fmt(2_000_000 / 1.5))  # 3 x 500 Wh in the tracked window; the 900M older tokens are excluded
        self.assertIn("days", note)

    def test_tokens_per_kwh_waits_for_a_day_of_tracking(self):
        end = int(time.time())
        value, _ = heatmap.tokens_per_kwh([power_row(end - 900, 0.2, 248), power_row(end, 0.2, 248)],
                                          [{"ts": end, "generation": 2_000_000.0, "model": "m"}])
        self.assertEqual(value, "collecting")

    def test_tokens_per_kwh_is_not_available_without_tokens(self):
        end = int(time.time())
        value, _ = heatmap.tokens_per_kwh([power_row(end - 2 * 86400, 500, 100), power_row(end, 500, 2000)], [])
        self.assertEqual(value, "n/a")

    def test_render_includes_the_section_only_when_given_power_rows(self):
        end = int(time.time())
        stats = [heatmap.parse_row({
            "ts": str(end), "when": "now", "model": "m", "engine": "e", "endpoint": "x",
            "prompt_tokens": "10", "generation_tokens": "20", "requests": "1",
            "interval_seconds": "900", "prompt_tokens_per_second": "1", "generation_tokens_per_second": "2",
        })]
        with tempfile.TemporaryDirectory() as directory:
            with_power, without = f"{directory}/a.html", f"{directory}/b.html"
            heatmap.render(stats, with_power, [power_row(end, 500, 2000)])
            heatmap.render(stats, without)
            self.assertIn("Power draw", pathlib.Path(with_power).read_text())
            self.assertNotIn("Power draw", pathlib.Path(without).read_text())


if __name__ == "__main__":
    unittest.main()
