#!/usr/bin/env python3
"""Unit tests for the WARMIND DUO proxy (scripts/inference/shared/warmind_duo_proxy.py).

The pure core (steering a request, rewriting a models listing, judging what :8000 serves) by
table and by randomized properties; then the shell end to end against a mock Flare on
loopback, ephemeral ports. No GPU, no real engine.

Run directly (`python3 -I tests/warmind-duo-proxy-unit.py`) or as the flake check
`warmind-duo-proxy` (tests/warmind-duo-proxy-check.nix).
"""
import http.client
import importlib.util
import json
import pathlib
import random
import socket
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE = ROOT / "scripts" / "inference" / "shared" / "warmind_duo_proxy.py"
spec = importlib.util.spec_from_file_location("warmind_duo_proxy", MODULE)
proxy = importlib.util.module_from_spec(spec)
sys.modules["warmind_duo_proxy"] = proxy  # dataclasses resolve their module by name
spec.loader.exec_module(proxy)

failures = 0


def check(name, condition):
    global failures
    if condition:
        print(f"ok   {name}")
    else:
        failures += 1
        print(f"FAIL {name}", file=sys.stderr)


SERVED = "deepseek-v4.1-flash-1214-duo-tp2"
ALIAS = "warmind-1214-duo-tp2"
CFG = proxy.DuoModel(SERVED, ALIAS, 1.0)
NANO_SERVED = "nemochonk-nano-95b-duo-tp1"
NANO_ALIAS = "warmind-nano-95b-duo-tp1"
NANO = proxy.DuoModel(NANO_SERVED, NANO_ALIAS, 1.0)
GLIMMER = proxy.DuoModel("muse-glimmer-1.5-30b-duo-tp1", "warmind-glimmer-30b-duo-tp1", 1.0)
MODELS = (CFG, NANO, GLIMMER)


def steered(body, path="/v1/chat/completions", method="POST", cfg=CFG):
    return proxy.steer_request(method, path, json.dumps(body).encode() if not isinstance(body, bytes) else body, cfg)


def payload_of(result):
    return json.loads(result.body)


# --- steer_request -------------------------------------------------------------------

out = steered({"model": ALIAS, "messages": []})
check("adds steering_scale when absent", isinstance(out, proxy.Forward) and payload_of(out)["core_parameters"] == {"steering_scale": 1.0})
check("rewrites the alias to the served id", payload_of(out)["model"] == SERVED)

out = steered({"model": "other", "core_parameters": {"steering_scale": 0.0}})
check("keeps an explicit 0.0", payload_of(out)["core_parameters"] == {"steering_scale": 0.0})
check("leaves another model id alone", payload_of(out)["model"] == "other")

out = steered({"core_parameters": {"seed": 7}})
check("adds to existing core_parameters", payload_of(out)["core_parameters"] == {"seed": 7, "steering_scale": 1.0})

out = steered({"core_parameters": None})
check("null core_parameters counts as absent", payload_of(out)["core_parameters"] == {"steering_scale": 1.0})

for path in sorted(proxy.STEER_PATHS):
    out = steered({"model": ALIAS}, path=path)
    check(f"steers {path}", payload_of(out)["core_parameters"]["steering_scale"] == 1.0)

out = steered({"model": ALIAS, "messages": []}, path="/v1/messages/count_tokens")
check("count_tokens: model rewritten, not steered", payload_of(out) == {"model": SERVED, "messages": []})

for name, body in [
    ("not JSON", b"{nope"),
    ("not UTF-8", b"\xff\xfe"),
    ("a JSON array", b"[1, 2]"),
    ("a JSON string", b'"hi"'),
    ("empty", b""),
    ("nested past the interpreter's limit", b'{"messages": ' + b"[" * 200_000 + b"]" * 200_000 + b"}"),
    ("carrying an integer past Python's digit limit", b'{"seed": ' + b"9" * 5000 + b"}"),
]:
    out = steered(body)
    check(f"rejects a body that is {name} (400)", isinstance(out, proxy.Reject) and out.status == 400)

out = steered({"core_parameters": [1]})
check("rejects non-object core_parameters (400)", isinstance(out, proxy.Reject) and out.status == 400)

raw = b'{"x": 1}'
check("GET passes through untouched", steered(raw, method="GET") == proxy.Forward(raw))
for path in ("/v1/embeddings", "/v1/chat/completions/", "/v1/chat/%63ompletions", "/generate"):
    out = steered({"model": ALIAS}, path=path)
    check(f"a POST it cannot steer is refused, never answered as stock (404): {path}", isinstance(out, proxy.Reject) and out.status == 404 and path in out.message)
    check(f"a GET there passes through: {path}", steered(b"", method="GET", path=path) == proxy.Forward(b""))

out = steered(b'{"model":"m","text":"\\ud83d"}')
check("a lone surrogate escape stays steerable", isinstance(out, proxy.Forward) and payload_of(out)["text"] == "\ud83d")

half = proxy.DuoModel(SERVED, ALIAS, 0.5)
check("uses the configured scale", payload_of(steered({}, cfg=half))["core_parameters"]["steering_scale"] == 0.5)

# Properties over random JSON objects: a steered generation request always carries a
# steering_scale, equal to the caller's when they set one and to the configured scale
# otherwise; every other top-level field survives (model only ever alias -> served id).
rng = random.Random(1214)


def random_value(depth=0):
    kinds = ["int", "float", "str", "bool", "null"] + (["list", "dict"] if depth < 3 else [])
    kind = rng.choice(kinds)
    if kind == "int":
        return rng.randint(-1000, 1000)
    if kind == "float":
        return rng.uniform(-1, 1)
    if kind == "str":
        return "".join(rng.choice("abé中\"\\") for _ in range(rng.randint(0, 6)))
    if kind == "bool":
        return rng.random() < 0.5
    if kind == "null":
        return None
    if kind == "list":
        return [random_value(depth + 1) for _ in range(rng.randint(0, 3))]
    return {f"k{i}": random_value(depth + 1) for i in range(rng.randint(0, 3))}


property_ok = True
for _ in range(500):
    body = {f"f{i}": random_value() for i in range(rng.randint(0, 5))}
    if rng.random() < 0.3:
        body["model"] = rng.choice([ALIAS, SERVED, "other"])
    explicit = None
    if rng.random() < 0.5:
        params = {f"p{i}": random_value(2) for i in range(rng.randint(0, 2))}
        if rng.random() < 0.5:
            explicit = rng.choice([0.0, 0.25, 1.0])
            params["steering_scale"] = explicit
        body["core_parameters"] = params
    out = steered(body)
    if not isinstance(out, proxy.Forward):
        property_ok = False
        break
    got = payload_of(out)
    want_scale = explicit if explicit is not None else 1.0
    others_kept = all(got[k] == v for k, v in body.items() if k not in ("model", "core_parameters"))
    model_ok = ("model" not in body) or got["model"] == (SERVED if body["model"] == ALIAS else body["model"])
    params_kept = all(got["core_parameters"][k] == v for k, v in (body.get("core_parameters") or {}).items())
    if not (got["core_parameters"]["steering_scale"] == want_scale and others_kept and model_ok and params_kept):
        property_ok = False
        break
check("property: 500 random objects steered, caller's fields and explicit scale kept", property_ok)

# --- rewrite_models / upstream_path ----------------------------------------------------

listing = {"object": "list", "data": [{"id": SERVED, "object": "model", "max_model_len": 400000}]}
rewritten = json.loads(proxy.rewrite_models(json.dumps(listing).encode(), CFG))
check("listing: served id becomes the alias, other fields kept", rewritten["data"] == [{"id": ALIAS, "object": "model", "max_model_len": 400000}])
other = json.dumps({"data": [{"id": "other-model"}]}).encode()
check("listing of another model unchanged", proxy.rewrite_models(other, CFG) == other)
two = json.dumps({"data": [{"id": SERVED}, {"id": "x"}]}).encode()
check("listing of two models unchanged", proxy.rewrite_models(two, CFG) == two)
check("single model object rewritten", json.loads(proxy.rewrite_models(json.dumps({"id": SERVED}).encode(), CFG)) == {"id": ALIAS})
check("non-JSON models body unchanged", proxy.rewrite_models(b"<html>", CFG) == b"<html>")
check("/v1/models/<alias> goes upstream as the served id", proxy.upstream_path(f"/v1/models/{ALIAS}", CFG) == f"/v1/models/{SERVED}")
check("other paths unchanged", proxy.upstream_path("/v1/chat/completions", CFG) == "/v1/chat/completions")

# --- DuoModel ------------------------------------------------------------------------------

for name, args in [
    ("a NaN scale", (SERVED, ALIAS, float("nan"))),
    ("a scale above 1", (SERVED, ALIAS, 5.0)),
    ("a negative scale", (SERVED, ALIAS, -0.1)),
    ("an empty served id", ("", ALIAS, 1.0)),
    ("an empty alias", (SERVED, "", 1.0)),
    ("an alias equal to the served id", (SERVED, SERVED, 1.0)),
]:
    try:
        proxy.DuoModel(*args)
        check(f"DuoModel refuses {name}", False)
    except ValueError:
        check(f"DuoModel refuses {name}", True)
check("DuoModel takes the scale bounds", proxy.DuoModel(SERVED, ALIAS, 0.0).scale == 0.0 and proxy.DuoModel(SERVED, ALIAS, 1).scale == 1)

# --- parse_models --------------------------------------------------------------------------

check("parse_models: SERVED=ALIAS specs, in order, at one scale", proxy.parse_models([f"{m.served_id}={m.alias}" for m in MODELS], 1.0) == MODELS)
for name, specs in [
    ("no model at all", []),
    ("a spec without =", [SERVED]),
    ("a spec without an alias", [f"{SERVED}="]),
    ("one served id twice", [f"{SERVED}={ALIAS}", f"{SERVED}={NANO_ALIAS}"]),
    ("one alias for two cores", [f"{SERVED}={ALIAS}", f"{NANO_SERVED}={ALIAS}"]),
    ("an alias that is another core's served id", [f"{SERVED}={NANO_SERVED}", f"{NANO_SERVED}={NANO_ALIAS}"]),
]:
    try:
        proxy.parse_models(specs, 1.0)
        check(f"parse_models refuses {name}", False)
    except ValueError:
        check(f"parse_models refuses {name}", True)

# --- judge_upstream / admit ----------------------------------------------------------------

for model in MODELS:
    serving = json.dumps({"data": [{"id": model.served_id}]}).encode()
    check(f"DUO, naming the core that serves: {model.served_id}", proxy.judge_upstream(200, serving, MODELS) == proxy.Duo(model))
    check(f"a core that was not configured is not DUO: {model.served_id}", isinstance(proxy.judge_upstream(200, serving, tuple(m for m in MODELS if m != model)), proxy.OtherModel))
    check(f"admit: {model.served_id} proceeds as itself", proxy.admit(proxy.Duo(model), MODELS) == proxy.Proceed(model))
both = json.dumps({"data": [{"id": SERVED}, {"id": NANO_SERVED}]}).encode()
check("two DUO ids at once are not DUO", isinstance(proxy.judge_upstream(200, both, MODELS), proxy.OtherModel))
verdict = proxy.judge_upstream(200, other, MODELS)
check("another model is OtherModel", verdict == proxy.OtherModel(("other-model",)))
check("two models are not DUO", isinstance(proxy.judge_upstream(200, two, MODELS), proxy.OtherModel))
check("401 is Denied", proxy.judge_upstream(401, b"no", MODELS) == proxy.Denied(401, b"no"))
check("403 is Denied", isinstance(proxy.judge_upstream(403, b"", MODELS), proxy.Denied))
check("500 is Broken", isinstance(proxy.judge_upstream(500, b"", MODELS), proxy.Broken))
check("garbage is Broken", isinstance(proxy.judge_upstream(200, b"nope", MODELS), proxy.Broken))
check("no data list is Broken", isinstance(proxy.judge_upstream(200, b"{}", MODELS), proxy.Broken))
rejection = proxy.admit(verdict, MODELS)
check("admit: OtherModel answers 503 naming what serves", isinstance(rejection, proxy.Reject) and rejection.status == 503 and "other-model" in rejection.message)
check("admit: an empty listing says no model", "no model" in proxy.admit(proxy.OtherModel(()), MODELS).message)
check("admit: Broken answers 502", proxy.admit(proxy.Broken("x"), MODELS) == proxy.Reject(502, "cannot tell what :8000 serves: x"))
check("admit: the 503 names every DUO id that would serve", SERVED in rejection.message and NANO_SERVED in rejection.message)
check("admit: Denied passes :8000's own answer through", proxy.admit(proxy.Denied(401, b"no"), MODELS) == proxy.PassThrough(401, b"no"))
check("admit: an empty Denied body gets one", json.loads(proxy.admit(proxy.Denied(403, b""), MODELS).body)["error"]["message"] == "unauthorized")

check("parse_listen ipv4", proxy.parse_listen("0.0.0.0:8002") == ("0.0.0.0", 8002))
check("parse_listen ipv6", proxy.parse_listen("[::1]:8002") == ("::1", 8002))

# --- the request line and length ----------------------------------------------------------------

check("parse_target: path and query", (proxy.parse_target("/v1/models?x=1").path, proxy.parse_target("/v1/models?x=1").query) == ("/v1/models", "x=1"))
check("parse_target: a malformed URL is None", proxy.parse_target("http://[") is None)
for raw, want in [("0", 0), (" 42 ", 42), ("9" * 18, 10**18 - 1), ("", None), ("-1", None), ("+1", None), ("1_0", None), ("abc", None), ("\u00b2", None), ("\u0661", None), ("9" * 5000, None)]:
    check(f"parse_content_length({raw[:20]!r}) is {want}", proxy.parse_content_length(raw) == want)

# --- header policy ---------------------------------------------------------------------------

check("connection_tokens: comma lists, trimmed, lowercased", proxy.connection_tokens(["Keep-Alive, X-Trace ", "close"]) == frozenset({"keep-alive", "x-trace", "close"}))
sent_up = proxy.forward_headers([
    ("Authorization", "Bearer k"), ("Host", "x"), ("Content-Length", "99"), ("Accept-Encoding", "gzip"),
    ("Connection", "X-Trace"), ("X-Trace", "1"), ("X-Tag", "a"), ("X-Tag", "b"), ("Transfer-Encoding", "chunked"),
], 12)
check("forward_headers: end-to-end headers kept, repeats joined", sent_up["Authorization"] == "Bearer k" and sent_up["X-Tag"] == "a, b")
check("forward_headers: hop-by-hop and Connection-listed dropped", not {"Host", "Accept-Encoding", "X-Trace", "Transfer-Encoding"} & set(sent_up))
check("forward_headers: the rewritten body's length, and close", sent_up["Content-Length"] == "12" and sent_up["Connection"] == "close")
check("forward_headers: no length for no body", "Content-Length" not in proxy.forward_headers([("Content-Length", "5")], 0))
back = proxy.response_headers([("Content-Type", "text/event-stream"), ("Connection", "X-Up"), ("X-Up", "1"), ("Transfer-Encoding", "chunked"), ("X-Request-Id", "r")])
check("response_headers: only end-to-end headers return", back == [("Content-Type", "text/event-stream"), ("X-Request-Id", "r")])

frame = proxy.sse_error_frame("cut")
check("sse_error_frame: closes a half-written event, then one data event", frame.startswith(b"\n\ndata: ") and frame.endswith(b"\n\n"))
check("sse_error_frame: carries the message as JSON", json.loads(frame.strip()[len(b"data: "):])["error"]["message"] == "cut")

# --- end to end against a mock Flare --------------------------------------------------------

state = {"serving": SERVED, "key": "Bearer good", "seen": [], "models_gets": 0}


class MockFlare(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):  # noqa: A002
        return

    def _send(self, status, data, content_type="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _authorized(self):
        if self.headers.get("Authorization") != state["key"]:
            self._send(401, b'{"error":"bad key"}')
            return False
        return True

    def do_GET(self):  # noqa: N802
        if not self._authorized():
            return
        if self.path.startswith("/v1/models/"):
            self._send(200, json.dumps({"id": self.path.rsplit("/", 1)[1], "object": "model"}).encode())
            return
        state["models_gets"] += 1
        self._send(200, json.dumps({"object": "list", "data": [{"id": state["serving"], "object": "model"}]}).encode())

    def do_POST(self):  # noqa: N802
        if not self._authorized():
            return
        doc = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
        state["seen"].append((self.path, doc, self.headers.get("Accept-Encoding")))
        if doc.get("cut"):
            # One chunk of a chunked SSE stream, then the connection drops: Flare dying mid-answer.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            part = b'data: {"partial": true}\n\n'
            self.wfile.write(f"{len(part):x}\r\n".encode() + part + b"\r\n")
            self.wfile.flush()
            self.close_connection = True
            self.connection.shutdown(2)
            return
        if doc.get("stream"):
            events = f"data: {json.dumps(doc)}\n\ndata: [DONE]\n\n".encode()
            self._send(200, events, "text/event-stream")
        else:
            self._send(200, json.dumps(doc).encode())


backend = proxy.serve("127.0.0.1", 0, MockFlare)
server = proxy.serve(
    "127.0.0.1", 0,
    proxy.make_handler(f"127.0.0.1:{backend.server_address[1]}", MODELS, 30.0, max_body_bytes=4096, client_read_timeout=0.5),
)
for srv in (backend, server):
    threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = server.server_address[1]


def raw_status(lines, body=b"", hang_up=False, target="/v1/chat/completions"):
    """Send a hand-built request (headers the HTTP client would refuse to send), return the status.
    `hang_up` closes the sending side after the body, so the proxy sees the body end early."""
    sock = socket.create_connection(("127.0.0.1", PORT), timeout=10)
    try:
        sock.sendall(("\r\n".join([f"POST {target} HTTP/1.1", "Host: x", "Authorization: Bearer good", *lines]) + "\r\n\r\n").encode("latin-1") + body)
        if hang_up:
            sock.shutdown(socket.SHUT_WR)
        return int(sock.makefile("rb").readline().split()[1])
    finally:
        sock.close()
BASE = f"http://127.0.0.1:{PORT}"


def call(method, path, body=None, key="Bearer good", headers=None):
    data = json.dumps(body).encode() if isinstance(body, dict) else body
    hdrs = {"Content-Type": "application/json", **(headers or {})}
    if key:
        hdrs["Authorization"] = key
    request = urllib.request.Request(f"{BASE}{path}", data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(request, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


try:
    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS, "messages": []}, headers={"Accept-Encoding": "gzip"})
    echoed = json.loads(data)
    check("e2e: steering added", status == 200 and echoed["core_parameters"] == {"steering_scale": 1.0})
    check("e2e: alias rewritten to the served id", echoed["model"] == SERVED)
    # The caller's gzip is dropped; http.client then asks for identity itself.
    check("e2e: the caller's Accept-Encoding not forwarded", state["seen"][-1][2] in (None, "identity"))

    status, data = call("POST", "/v1/messages", {"model": ALIAS, "core_parameters": {"steering_scale": 0.0}})
    check("e2e: explicit 0.0 kept", status == 200 and json.loads(data)["core_parameters"] == {"steering_scale": 0.0})

    status, data = call("GET", "/v1/models")
    check("e2e: /v1/models lists the alias only", status == 200 and [m["id"] for m in json.loads(data)["data"]] == [ALIAS])

    status, data = call("GET", f"/v1/models/{ALIAS}")
    check("e2e: /v1/models/<alias> answers as the alias", status == 200 and json.loads(data)["id"] == ALIAS)

    status, data = call("GET", "/health")
    check("e2e: /health ok while DUO serves", status == 200 and json.loads(data)["serves"] == ALIAS)

    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS, "stream": True})
    text = data.decode()
    check("e2e: SSE streamed with steering", status == 200 and '"steering_scale": 1.0' in text and "[DONE]" in text)

    status, data = call("POST", "/v1/chat/completions", b"{not json")
    check("e2e: unparseable body is a 400, nothing forwarded", status == 400 and len(state["seen"]) == 3)

    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS}, key="Bearer bad")
    check("e2e: upstream 401 passed through", status == 401 and b"bad key" in data)
    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS}, key=None)
    check("e2e: no key is a 401 too", status == 401)

    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    conn.putrequest("POST", "/v1/chat/completions")
    conn.putheader("Transfer-Encoding", "chunked")
    conn.putheader("Content-Length", "5")
    conn.endheaders()
    conn.send(b"0\r\n\r\n")
    check("e2e: Transfer-Encoding refused (411)", conn.getresponse().status == 411)
    conn.close()

    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    conn.putrequest("POST", "/v1/chat/completions")
    conn.putheader("Content-Length", "8192")
    conn.endheaders()
    check("e2e: oversized body refused (413)", conn.getresponse().status == 413)
    conn.close()

    check("e2e: two Content-Length headers refused (400)", raw_status(["Content-Length: 2", "Content-Length: 2"], b"{}") == 400)
    check("e2e: a non-numeric Content-Length refused (400)", raw_status(["Content-Length: abc"]) == 400)
    check("e2e: a Content-Length int() cannot take is still answered (400)", raw_status(["Content-Length: \u00b2"]) == 400)
    check("e2e: a malformed request target is still answered (400)", raw_status(["Content-Length: 0"], target="http://[") == 400)
    before = len(state["seen"])
    status, _ = call("POST", "/v1/embeddings", {"model": ALIAS})
    check("e2e: a POST it cannot steer is a 404, nothing forwarded", status == 404 and len(state["seen"]) == before)
    check("e2e: a body that never arrives times out (408)", raw_status(["Content-Length: 50"], b"{}") == 408)
    before = len(state["seen"])
    check("e2e: a body cut short of its Content-Length refused (400)", raw_status(["Content-Length: 50"], b"{}", hang_up=True) == 400)
    check("e2e: nothing forwarded for a short body", len(state["seen"]) == before)

    # A stream Flare cuts mid-answer: the caller gets what came, then an error event, not a clean end.
    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS, "stream": True, "cut": True})
    check("e2e: a cut stream keeps what arrived", status == 200 and b'"partial": true' in data)
    check("e2e: a cut stream ends with an error event", b"upstream failed mid-stream" in data and b"[DONE]" not in data)

    # The other DUO core on :8000: the same endpoint is its WARMIND, under its own ids.
    state["serving"] = NANO_SERVED
    status, data = call("GET", "/v1/models")
    check("e2e: Nano serving lists Nano's alias only", status == 200 and [m["id"] for m in json.loads(data)["data"]] == [NANO_ALIAS])
    status, data = call("GET", "/health")
    check("e2e: /health names the core that serves", status == 200 and json.loads(data)["serves"] == NANO_ALIAS and json.loads(data)["upstream"] == NANO_SERVED)
    status, data = call("POST", "/v1/chat/completions", {"model": NANO_ALIAS, "messages": []})
    check("e2e: Nano's alias rewritten and steered", status == 200 and json.loads(data)["model"] == NANO_SERVED and json.loads(data)["core_parameters"] == {"steering_scale": 1.0})
    state["serving"] = SERVED

    # No verdict cache: every request asks :8000 what it serves, so a switch away from DUO is
    # refused on the very next request.
    gets = state["models_gets"]
    call("POST", "/v1/chat/completions", {"model": ALIAS})
    call("POST", "/v1/chat/completions", {"model": ALIAS})
    check("e2e: each request checks :8000 afresh", state["models_gets"] == gets + 2)
    state["serving"] = "deepseek-v4.1-flash-1214-native"
    before = len(state["seen"])
    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS})
    check("e2e: 503 on the first request after :8000 switches away", status == 503 and b"deepseek-v4.1-flash-1214-native" in data)
    check("e2e: nothing forwarded on 503", len(state["seen"]) == before)
    status, _ = call("GET", "/v1/models")
    check("e2e: /v1/models is a 503 too", status == 503)

    state["serving"] = SERVED
    backend.shutdown()
    backend.server_close()
    status, data = call("POST", "/v1/chat/completions", {"model": ALIAS})
    check("e2e: 502 when :8000 does not answer", status == 502)
finally:
    server.shutdown()

if failures:
    print(f"{failures} check(s) failed", file=sys.stderr)
    sys.exit(1)
print("all warmind-duo-proxy checks passed")
