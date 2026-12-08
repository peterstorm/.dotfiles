#!/usr/bin/env python3
"""Unit tests for the wall-socket power recorder (Shelly plug). The page side is in test_vllm_stats_page.py."""

import importlib.util
import pathlib
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SHARED = ROOT / "scripts" / "inference" / "shared"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


power = load_module("vllm_stats_power_record", SHARED / "vllm-stats-power-record.py")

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


if __name__ == "__main__":
    unittest.main()
