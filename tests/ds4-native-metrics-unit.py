#!/usr/bin/env python3
"""Unit tests for the ds4-native metrics bridge's functional core.

Run directly (`python3 tests/ds4-native-metrics-unit.py`) or from
`tests/inference-monitoring-contract.sh`. No network, no Maya, no GPU.
"""
import importlib.util
import math
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE = ROOT / "scripts" / "inference" / "shared" / "ds4-native-metrics.py"
spec = importlib.util.spec_from_file_location("ds4_native_metrics", MODULE)
metrics = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metrics)

failures = 0


def check(name, condition):
    global failures
    if condition:
        print(f"ok   {name}")
    else:
        failures += 1
        print(f"FAIL {name}", file=sys.stderr)


EXPOSITION = """\
# HELP llamacpp:prompt_tokens_total Prompt tokens read
# TYPE llamacpp:prompt_tokens_total counter
llamacpp:prompt_tokens_total 300547
llamacpp:prompt_tokens_cached_total 13661656
llamacpp:tokens_predicted_total 91140
llamacpp:requests_processing 1
llamacpp:requests_deferred 2
maya:requests_total 209
maya:engine_tok_s 89.88
maya:engine_vram_hit 0.9505
maya:engine_vram_used 7998
maya:engine_vram_slots 8400
maya:engine_ram_used 1200
maya:engine_ram_slots 3000
"""

values = metrics.parse_gauges(EXPOSITION)
check("parses counters", values["llamacpp:prompt_tokens_total"] == 300547)
check("parses gauges", math.isclose(values["maya:engine_vram_hit"], 0.9505))
check("skips HELP/TYPE lines", len(values) == 12)

histogram = metrics.empty_histogram("e2e")
check("empty histogram is zero", histogram.total == 0 and set(histogram.counts) == {0})
histogram = metrics.observe(histogram, 2.0)
check("observation is counted", histogram.total == 1 and math.isclose(histogram.total_sum, 2.0))
check(
    "buckets are cumulative at the observation's bound",
    histogram.counts == (0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1),
)
histogram = metrics.observe(histogram, 0.2)
check(
    "a smaller observation lands in every later bucket",
    histogram.counts == (0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2),
)
before = histogram
histogram = metrics.observe(histogram, float("nan"))
check("NaN changes nothing", histogram == before)
histogram = metrics.observe(histogram, -1.0)
check("negative time changes nothing", histogram == before)

rows = [
    {
        "time": 1792590335.25,
        "api": "/v1/chat/completions",
        "prompt_tokens": 1200,
        "output_tokens": 80,
        "prompt_ms": 2400.0,
        "decode_ms": 800.0,
        "drafts_offered": 40.0,
        "drafts_accepted": 26.0,
    },
    {
        "time": 1792590340.5,
        "api": "/v1/messages",
        "prompt_tokens": 300,
        "output_tokens": 0,
        "prompt_ms": 100.0,
        "decode_ms": None,
        "drafts_offered": None,
        "drafts_accepted": None,
    },
]
seen, fresh = metrics.unseen(set(), rows)
check("first pass counts every row", len(fresh) == 2)
seen, fresh = metrics.unseen(seen, rows)
check("second pass counts none", fresh == [])
seen, fresh = metrics.unseen(seen, rows + [rows[0] | {"time": 1792590399.0}])
check("a new row is still counted", len(fresh) == 1)

snapshot = metrics.accrue(metrics.empty_snapshot("warmind-1017-native"), rows)
check("end-to-end latency needs a decode phase", snapshot.histograms["e2e"].total == 1)
check("inter-token latency observed once", snapshot.histograms["itl"].total == 1)
check(
    "inter-token latency is per output token",
    math.isclose(snapshot.histograms["itl"].total_sum, 800.0 / 1000.0 / 80.0),
)
check("ttft observed for both requests", snapshot.histograms["ttft"].total == 2)
check("drafts offered accrue", math.isclose(snapshot.spec_drafts, 40.0))
check("drafts accepted accrue", math.isclose(snapshot.spec_accepted, 26.0))

values["model_name"] = 'a"b'
snapshot = metrics.accrue(metrics.replace(snapshot, values=values), [])
out = metrics.render(snapshot)
check("model label is on counters", 'ds4:generation_tokens_total{model_name="warmind-1017-native"} 91140' in out)
check(
    "prompt tokens include the cached conversation",
    'ds4:prompt_tokens_total{model_name="warmind-1017-native"} 13962203' in out,
)
check("prefix hits are the cached tokens", 'ds4:prefix_cache_hits_total{model_name="warmind-1017-native"} 13661656' in out)
check("expert residency is exported", 'ds4:expert_cache_residency{model_name="warmind-1017-native"} 0.9505' in out)
values["maya:engine_drafts"] = 0.715
out = metrics.render(metrics.replace(snapshot, values=values))
check("DSpark kept ratio is exported", 'ds4:spec_accept_rate{model_name="warmind-1017-native"} 0.715' in out)
check("DSpark length uses the 5-token block", 'ds4:spec_accept_length{model_name="warmind-1017-native"} 4.57' in out)
check("histogram has an +Inf bucket", 'le="+Inf"} 2' in out)
check("histogram has a count", 'ds4:e2e_request_latency_seconds_count{model_name="warmind-1017-native"} 1' in out)
check("label values escape quotes", 'model_name="a\\"b"' in metrics.render(metrics.replace(snapshot, model='a"b')))

# --- the shell reads the engine live, through the fetch port ---------------
# The idle gate (inference-profile-catalog.sh) trusts the first bridge that
# answers, so a scrape must describe :8000 as it is now: a request that started
# since the last scrape must show, and an engine that left :8000 must turn the
# bridge 503 at once, not after a poll interval or a staleness window
# (2026-11-29: a 15 s poll and a 90 s stale snapshot refused one cutover and
# read a gone engine's snapshot as the new one's load).


class FakeEngine:
    """The fetch port's in-memory adapter: serves whatever the test sets."""

    def __init__(self):
        self.up = True
        self.running = 0
        self.waiting = 0
        self.model = "warmind-1017-native"
        self.rows = []
        self.reads = 0

    def __call__(self, path):
        self.reads += 1
        if not self.up:
            raise OSError("connection refused")
        if path == "/metrics/prometheus":
            return (
                "llamacpp:prompt_tokens_total 10\nllamacpp:tokens_predicted_total 5\n"
                f"llamacpp:requests_processing {self.running}\n"
                f"llamacpp:requests_deferred {self.waiting}\nmaya:requests_total {len(self.rows)}\n"
            )
        if path == "/v1/models":
            return '{"data": [{"id": "%s"}]}' % self.model
        if path == "/metrics?requests=all":
            return metrics.json.dumps({"requests": self.rows})
        raise AssertionError(f"unexpected path {path}")


def running_of(body):
    return [line for line in body.splitlines() if line.startswith("ds4:requests_running{")]


class FakeClock:
    """The clock port's advanceable adapter."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


clock = FakeClock()
engine = FakeEngine()
source = metrics.EngineSource(engine, clock=clock)


def next_sample():
    """A scrape the idle gate's next sample makes: 2 s after the last."""
    clock.now += 2.0
    return source.scrape()


status, body = next_sample()
check("a readable engine answers 200", status == 200)
check("an idle engine reads 0 running", running_of(body) == ['ds4:requests_running{model_name="warmind-1017-native"} 0'])
engine.running, engine.waiting = 1, 2
status, body = next_sample()
check("a request that just started shows on the next sample", running_of(body) == ['ds4:requests_running{model_name="warmind-1017-native"} 1'])
check("waiting requests show too", 'ds4:requests_waiting{model_name="warmind-1017-native"} 2' in body)
engine.up = False
status, body = next_sample()
check("an engine that left :8000 is a 503 on the next sample, not its last snapshot", status == 503 and "ds4:requests_running" not in body)
check("the 503 names why", "connection refused" in body)
engine.up, engine.running, engine.waiting = True, 0, 0
status, body = next_sample()
check("an engine that arrived answers on the first sample after it", status == 200 and running_of(body))

engine.rows = rows
next_sample()
status, body = next_sample()
check("history rows still count once across scrapes", 'ds4:time_to_first_token_seconds_count{model_name="warmind-1017-native"} 2' in body)
engine.model = "deepseek-v4.1-flash-native"
status, body = next_sample()
check("a different model restarts the cumulative series", 'ds4:time_to_first_token_seconds_count{model_name="deepseek-v4.1-flash-native"} 2' in body)


class NotNative(FakeEngine):
    def __call__(self, path):
        if path == "/metrics/prometheus":
            return "vllm:num_requests_running 0\n"
        return super().__call__(path)


status, body = metrics.EngineSource(NotNative()).scrape()
check("another runtime on :8000 is a 503", status == 503 and "not a ds4-native server" in body)

# --- one read serves every scrape inside the freshness window ----------------------
# Prometheus, the recorder and the idle gate scrape :8010 independently, and the port
# is open on the LAN: a read per hit would multiply Maya's load and queue scrapes past
# the gate's 5 s budget. The window is under the gate's 2 s sample spacing, so every
# gate sample still reads live.
check("the freshness window is under the idle gate's 2 s sample spacing", 0 < metrics.FRESH_SECONDS < 2.0)
clock, engine = FakeClock(), FakeEngine()
shared = metrics.EngineSource(engine, clock=clock)
first = shared.scrape()
reads = engine.reads
engine.running = 1
clock.now += metrics.FRESH_SECONDS / 2
check("a scrape inside the window shares the last read", shared.scrape() == first and engine.reads == reads)
clock.now += metrics.FRESH_SECONDS
status, body = shared.scrape()
check("a scrape after the window reads again", engine.reads > reads and running_of(body) == ['ds4:requests_running{model_name="warmind-1017-native"} 1'])
engine.up = False
reads = engine.reads
clock.now += metrics.FRESH_SECONDS
status, _ = shared.scrape()
check("an engine gone is a 503 once the window passes", status == 503 and engine.reads == reads + 1)
reads = engine.reads
status, _ = shared.scrape()
check("a failed read is shared inside the window too", status == 503 and engine.reads == reads)


class SlowEngine(FakeEngine):
    """A Maya that takes a while: every read waits until released."""

    def __init__(self):
        super().__init__()
        self.release = metrics.threading.Event()

    def __call__(self, path):
        self.release.wait(5)
        return super().__call__(path)


slow = SlowEngine()
concurrent = metrics.EngineSource(slow, clock=FakeClock())
answers = []
threads = [metrics.threading.Thread(target=lambda: answers.append(concurrent.scrape())) for _ in range(3)]
for thread in threads:
    thread.start()
slow.release.set()
for thread in threads:
    thread.join(10)
check("concurrent scrapes share one read of the engine (three GETs)", len(answers) == 3 and len(set(answers)) == 1 and slow.reads == 3)
check("the server answers scrapes on threads", issubclass(metrics.BridgeServer, metrics.ThreadingHTTPServer))

if failures:
    print(f"{failures} failure(s)", file=sys.stderr)
    raise SystemExit(1)
print("PASS: ds4-native metrics functional core and live shell")
