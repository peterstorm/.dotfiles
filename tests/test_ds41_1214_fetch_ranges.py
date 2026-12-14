#!/usr/bin/env python3
"""Unit tests for scripts/inference/deepseek/ds41-1214-native/fetch-ranges.py.

A local HTTP server serves a file by range requests, through a redirect (as huggingface.co sends
to its CDN). The tests prove: the fetched file is the served bytes; a server that drops
connections mid-range is resumed from the bytes written; a restart after a crash resumes from the
progress file; a server that ignores Range is refused; a present file is left alone. Standard
library only:

    python3 -I tests/test_ds41_1214_fetch_ranges.py   (or docker run ... python -I ...)
"""

import http.server
import importlib.util
import json
import os
import pathlib
import random
import tempfile
import threading
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "inference" / "deepseek" / "ds41-1214-native" / "fetch-ranges.py"
spec = importlib.util.spec_from_file_location("fetch_ranges", SCRIPT)
fetch_ranges = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch_ranges)

DATA = random.Random(1214).randbytes(3 * 1024 * 1024 + 4321)


class Server:
    """Serves DATA at /blob (by Range), redirecting /resolve/blob to it. drop_every: cut every Nth
    response short; honour_range: whether Range is answered with 206."""

    def __init__(self, drop_every=0, honour_range=True):
        state = {"n": 0}
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/resolve/"):
                    self.send_response(302)
                    self.send_header("Location", "/blob")
                    self.end_headers()
                    return
                state["n"] += 1
                spec_ = self.headers.get("Range")
                if not outer.honour_range or not spec_:
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(DATA)))
                    self.end_headers()
                    self.wfile.write(DATA)
                    return
                start, end = (int(x) for x in spec_.removeprefix("bytes=").split("-"))
                body = DATA[start:end + 1]
                self.send_response(206)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if outer.drop_every and state["n"] % outer.drop_every == 0:
                    self.wfile.write(body[: len(body) // 3])  # then close: a short body
                    return
                self.wfile.write(body)

        self.drop_every, self.honour_range = drop_every, honour_range
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}/resolve"

    def close(self):
        self.httpd.shutdown()


class FetchRanges(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.out = os.path.join(self.dir, "blob")
        fetch_ranges.CHUNK = 64 * 1024
        fetch_ranges.FLUSH = 128 * 1024
        fetch_ranges.time.sleep = lambda s: None

    def fetch(self, server):
        try:
            return fetch_ranges.fetch(f"{server.base}/blob", self.out, len(DATA))
        finally:
            server.close()

    def test_ranges_tile_the_file(self):
        for size in (1, 7, 8, 9, 1000, len(DATA)):
            for n in (1, 3, 8):
                r = fetch_ranges.ranges(size, n)
                self.assertEqual(r[0][0], 0)
                self.assertEqual(r[-1][1], size)
                self.assertTrue(all(a[1] == b[0] for a, b in zip(r, r[1:])))
                self.assertTrue(all(s < e for s, e in r))

    def test_fetches_the_served_bytes_through_a_redirect(self):
        self.assertTrue(self.fetch(Server()))
        self.assertEqual(pathlib.Path(self.out).read_bytes(), DATA)
        self.assertFalse(os.path.exists(self.out + ".part"))
        self.assertFalse(os.path.exists(self.out + ".part.progress"))

    def test_short_bodies_are_resumed_from_the_bytes_written(self):
        self.assertTrue(self.fetch(Server(drop_every=2)))
        self.assertEqual(pathlib.Path(self.out).read_bytes(), DATA)

    def test_a_restart_resumes_from_the_progress_file(self):
        # A crash: half of every range on disk and in the progress file, the rest garbage.
        segments = fetch_ranges.ranges(len(DATA), fetch_ranges.SEGMENTS)
        part = bytearray(b"\xee" * len(DATA))
        progress = {}
        for i, (s, e) in enumerate(segments):
            mid = s + (e - s) // 2
            part[s:mid] = DATA[s:mid]
            progress[str(i)] = mid
        pathlib.Path(self.out + ".part").write_bytes(part)
        pathlib.Path(self.out + ".part.progress").write_text(json.dumps(progress))
        self.assertTrue(self.fetch(Server()))
        self.assertEqual(pathlib.Path(self.out).read_bytes(), DATA)

    def test_a_server_that_ignores_range_is_refused(self):
        fetch_ranges.ATTEMPTS = 2
        try:
            self.assertFalse(self.fetch(Server(honour_range=False)))
        finally:
            fetch_ranges.ATTEMPTS = 40
        self.assertFalse(os.path.exists(self.out))

    def test_a_present_file_is_left_alone(self):
        pathlib.Path(self.out).write_bytes(DATA)
        server = Server()
        server.close()
        self.assertTrue(fetch_ranges.fetch(f"{server.base}/blob", self.out, len(DATA)))
        self.assertEqual(pathlib.Path(self.out).read_bytes(), DATA)


if __name__ == "__main__":
    unittest.main(verbosity=1)
