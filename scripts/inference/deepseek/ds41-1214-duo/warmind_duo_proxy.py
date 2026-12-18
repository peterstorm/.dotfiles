#!/usr/bin/env python3
"""The WARMIND endpoint of a WARMIND-1214 DUO Flare server: :8002 in front of :8000.

A DUO core serves stock DeepSeek-V4.1-Flash-1214 and WARMIND-1214 from one set of weights:
a request without `core_parameters.steering_scale` (or with 0.0) is bit-exact stock, 1.0 is
WARMIND. Neither ARTEX (its profile carries a model id and a base URL) nor Pi (a provider and a
model id) can send that field, so this proxy adds it. Clients pick WARMIND by pointing at :8002
instead of :8000; switching between the two models reloads nothing.

Modelled on jcartu's serve/scale_proxy.py (jcartu/WARMIND@d162906f): standard library only,
HTTP/1.0 with Connection: close so SSE streams end at EOF, hop-by-hop headers dropped,
Transfer-Encoding refused, the caller's Authorization passed through (Flare checks the key).
Where it differs, on purpose:

  - It answers 503 unless :8000 serves the DUO id. Upstream forwards to whatever serves, so
    after a switch to another primary its port kept answering as "WARMIND" from a model that
    never saw the steering field. The check is a GET /v1/models with the caller's own key; a
    positive verdict is cached for a few seconds per key, a 401/403 is passed through.
  - A body it cannot steer (not JSON, not an object, core_parameters not an object) is a 400.
    Upstream forwarded it unchanged, which is a stock answer on the WARMIND port, silently.
  - It advertises its own model id (`--alias`) in /v1/models, and rewrites that id to the
    served one in requests, so Pi's one-model-per-provider probe and ARTEX's profile name the
    model they get.

The decisions (steer a request, rewrite a models listing, judge what :8000 serves) are pure
functions over bytes; the HTTP handler below is the only code doing I/O.

  warmind_duo_proxy.py --listen 0.0.0.0:8002 --upstream 127.0.0.1:8000
  warmind_duo_proxy.py --self-test

Plan: docs/plans/2026-12-18-warmind-duo-switching.md. Tests: tests/warmind-duo-proxy-unit.py.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import socket
import sys
import threading
import time
from typing import Any, Union
from urllib.parse import urlsplit

DEFAULT_SERVED_ID = "deepseek-v4.1-flash-1214-duo-tp2"
DEFAULT_ALIAS = "warmind-1214-duo-tp2"
STEERING_PARAMETER = "steering_scale"

# Generation endpoints: the body is steered (and its model id rewritten).
STEER_PATHS = frozenset(("/v1/chat/completions", "/v1/completions", "/v1/responses", "/v1/messages"))
# No generation, so no steering; only the model id is rewritten.
MODEL_ONLY_PATHS = frozenset(("/v1/messages/count_tokens",))
MODELS_PATH = "/v1/models"

HOP_BY_HOP = frozenset((
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
    "trailers", "transfer-encoding", "upgrade", "host", "content-length",
    # Dropped so upstream answers uncompressed: the /v1/models rewrite reads the body.
    "accept-encoding",
))

VERDICT_TTL_SECONDS = 5.0
VERDICT_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class Config:
    served_id: str
    alias: str
    scale: float


# --- functional core ---------------------------------------------------------------


@dataclass(frozen=True)
class Forward:
    """Send this body upstream."""
    body: bytes


@dataclass(frozen=True)
class Reject:
    """Answer the caller with this status; nothing goes upstream."""
    status: int
    message: str


Steered = Union[Forward, Reject]


def _parse_object(body: bytes) -> Union[dict, str]:
    """The JSON object in a body, or why there is none."""
    try:
        payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return f"the body is not JSON ({exc.__class__.__name__})"
    if not isinstance(payload, dict):
        return "the body is not a JSON object"
    return payload


def _encode(payload: dict) -> bytes:
    # ensure_ascii keeps lone surrogates (valid JSON escapes) encodable.
    return json.dumps(payload, ensure_ascii=True).encode("ascii")


def steer_request(method: str, path: str, body: bytes, cfg: Config) -> Steered:
    """What to send upstream for one request. Total: every input yields Forward or Reject.

    A generation request gets `core_parameters.steering_scale = cfg.scale` unless the caller
    set it (an explicit 0.0 asks for stock and is kept); a request naming `cfg.alias` is
    rewritten to `cfg.served_id`. A generation body that cannot be steered is rejected: sent
    on unchanged it would be answered by the stock model.
    """
    steer = path in STEER_PATHS
    if method != "POST" or not (steer or path in MODEL_ONLY_PATHS):
        return Forward(body)
    if not body:
        return Reject(400, f"{path} needs a JSON body")
    payload = _parse_object(body)
    if isinstance(payload, str):
        return Reject(400, payload)
    if payload.get("model") == cfg.alias:
        payload["model"] = cfg.served_id
    if steer:
        parameters = payload.get("core_parameters")
        if parameters is None:
            parameters = {}
        if not isinstance(parameters, dict):
            return Reject(400, "core_parameters must be a JSON object")
        if STEERING_PARAMETER not in parameters:
            parameters = {**parameters, STEERING_PARAMETER: cfg.scale}
        payload["core_parameters"] = parameters
    return Forward(_encode(payload))


def upstream_path(path: str, cfg: Config) -> str:
    """The upstream path for a request path: /v1/models/<alias> becomes the served id's."""
    if path == f"{MODELS_PATH}/{cfg.alias}":
        return f"{MODELS_PATH}/{cfg.served_id}"
    return path


def rewrite_models(body: bytes, cfg: Config) -> bytes:
    """A /v1/models answer as the WARMIND endpoint shows it: the served id becomes the alias.

    Handles the listing (`{"data": [one model]}`) and a single model object. Anything else
    comes back unchanged.
    """
    payload = _parse_object(body)
    if isinstance(payload, str):
        return body
    data = payload.get("data")
    if isinstance(data, list):
        if len(data) == 1 and isinstance(data[0], dict) and data[0].get("id") == cfg.served_id:
            return _encode({**payload, "data": [{**data[0], "id": cfg.alias}]})
        return body
    if payload.get("id") == cfg.served_id:
        return _encode({**payload, "id": cfg.alias})
    return body


@dataclass(frozen=True)
class Duo:
    """:8000 serves the DUO id: forward."""


@dataclass(frozen=True)
class OtherModel:
    """:8000 answers, but with another model (another primary serves)."""
    ids: tuple


@dataclass(frozen=True)
class Denied:
    """:8000 refused the caller's key: pass its answer through."""
    status: int
    body: bytes


@dataclass(frozen=True)
class Broken:
    """:8000 gave an answer that says nothing about what it serves."""
    detail: str


Verdict = Union[Duo, OtherModel, Denied, Broken]


def judge_upstream(status: int, body: bytes, served_id: str) -> Verdict:
    """What :8000 serves, from its GET /v1/models answer. DUO exactly when it lists only `served_id`."""
    if status in (401, 403):
        return Denied(status, body)
    if status != 200:
        return Broken(f"GET /v1/models answered {status}")
    payload = _parse_object(body)
    if isinstance(payload, str):
        return Broken(f"GET /v1/models: {payload}")
    data = payload.get("data")
    if not isinstance(data, list):
        return Broken("GET /v1/models has no data list")
    ids = tuple(str(entry.get("id")) for entry in data if isinstance(entry, dict))
    return Duo() if ids == (served_id,) else OtherModel(ids)


def verdict_rejection(verdict: Verdict, served_id: str) -> Union[Reject, None]:
    """The answer for a verdict that is not DUO (None for DUO). A Denied verdict is passed through by the shell."""
    if isinstance(verdict, Duo):
        return None
    if isinstance(verdict, OtherModel):
        serving = ", ".join(verdict.ids) or "no model"
        return Reject(503, f"the WARMIND endpoint answers only while the DUO primary serves {served_id}; :8000 serves {serving}")
    if isinstance(verdict, Broken):
        return Reject(502, f"cannot tell what :8000 serves: {verdict.detail}")
    raise ValueError(f"no rejection for {verdict!r}")


def error_body(message: str) -> bytes:
    return json.dumps({"error": {"message": message, "type": "warmind_duo_proxy"}}).encode("utf-8")


def parse_listen(listen: str) -> tuple:
    """host:port, with IPv6 hosts in brackets ([::1]:8002)."""
    if listen.startswith("["):
        if "]:" not in listen:
            raise ValueError(f"invalid IPv6 listen address (expected [host]:port): {listen}")
        host, port = listen[1:].rsplit("]:", 1)
    else:
        host, port = listen.rsplit(":", 1)
    return host, int(port)


# --- imperative shell ----------------------------------------------------------------


class VerdictCache:
    """Positive verdicts per caller key (a hash, never the key), for VERDICT_TTL_SECONDS."""

    def __init__(self, ttl: float = VERDICT_TTL_SECONDS, clock=time.monotonic):
        self._ttl = ttl
        self._clock = clock
        self._until: dict = {}
        self._lock = threading.Lock()

    @staticmethod
    def key(authorization: str) -> str:
        return hashlib.sha256(authorization.encode("utf-8", "surrogatepass")).hexdigest()

    def fresh(self, authorization: str) -> bool:
        with self._lock:
            return self._until.get(self.key(authorization), 0.0) > self._clock()

    def remember(self, authorization: str) -> None:
        with self._lock:
            self._until[self.key(authorization)] = self._clock() + self._ttl


@dataclass(frozen=True)
class Upstream:
    host: str
    port: int
    https: bool
    prefix: str

    @staticmethod
    def parse(url: str) -> "Upstream":
        parsed = urlsplit(url if "://" in url else f"http://{url}")
        https = parsed.scheme == "https"
        return Upstream(parsed.hostname or "127.0.0.1", parsed.port or (443 if https else 80), https, parsed.path.rstrip("/"))

    def connect(self, timeout: float) -> http.client.HTTPConnection:
        cls = http.client.HTTPSConnection if self.https else http.client.HTTPConnection
        return cls(self.host, self.port, timeout=timeout)


def read_verdict(upstream: Upstream, authorization: Union[str, None], served_id: str) -> Verdict:
    headers = {"Connection": "close"}
    if authorization is not None:
        headers["Authorization"] = authorization
    conn = upstream.connect(VERDICT_TIMEOUT_SECONDS)
    try:
        conn.request("GET", f"{upstream.prefix}{MODELS_PATH}", headers=headers)
        resp = conn.getresponse()
        return judge_upstream(resp.status, resp.read(), served_id)
    except (OSError, http.client.HTTPException) as exc:
        return Broken(f"{exc.__class__.__name__}: {exc}")
    finally:
        conn.close()


def make_handler(
    upstream_url: str,
    cfg: Config,
    timeout: float = 1800.0,
    max_body_bytes: int = 64 * 1024 * 1024,
    client_read_timeout: float = 60.0,
    cache: Union[VerdictCache, None] = None,
):
    upstream = Upstream.parse(upstream_url)
    verdicts = cache if cache is not None else VerdictCache()

    class WarmindDuoProxyHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send(self, status: int, body: bytes, content_type: str = "application/json") -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _refuse(self, status: int, message: str) -> None:
            # Method, path and status only: never a body or a key.
            print(f"[warmind-duo-proxy] {self.command} {urlsplit(self.path).path} -> {status}: {message}", file=sys.stderr, flush=True)
            self._send(status, error_body(message))

        def _read_body(self) -> Union[bytes, None]:
            """The request body, or None once an error answer has been sent."""
            if self.headers.get_all("Transfer-Encoding"):
                self._refuse(411, "Content-Length is required (Transfer-Encoding is not supported)")
                return None
            lengths = self.headers.get_all("Content-Length") or []
            if len(lengths) > 1:
                self._refuse(400, "more than one Content-Length header")
                return None
            if not lengths:
                return b""
            raw = lengths[0].strip()
            if not raw.isdigit():
                self._refuse(400, "invalid Content-Length header")
                return None
            size = int(raw)
            if size > max_body_bytes:
                self._refuse(413, f"request body exceeds {max_body_bytes} bytes")
                return None
            try:
                self.connection.settimeout(client_read_timeout)
                return self.rfile.read(size) if size else b""
            except (TimeoutError, socket.timeout, OSError):
                self._refuse(408, "timed out reading the request body")
                return None

        def _guard(self) -> bool:
            """Whether :8000 serves the DUO id for this caller; False once an answer has been sent."""
            authorization = self.headers.get("Authorization")
            if verdicts.fresh(authorization or ""):
                return True
            verdict = read_verdict(upstream, authorization, cfg.served_id)
            if isinstance(verdict, Duo):
                verdicts.remember(authorization or "")
                return True
            if isinstance(verdict, Denied):
                self._send(verdict.status, verdict.body or error_body("unauthorized"))
                return False
            rejection = verdict_rejection(verdict, cfg.served_id)
            self._refuse(rejection.status, rejection.message)
            return False

        def _forward(self) -> None:
            method = self.command
            body = self._read_body()
            if body is None:
                return
            parts = urlsplit(self.path)
            if not self._guard():
                return
            if method == "GET" and parts.path == "/health":
                self._send(200, json.dumps({"status": "ok", "serves": cfg.alias, "upstream": cfg.served_id}).encode("utf-8"))
                return
            steered = steer_request(method, parts.path, body, cfg)
            if isinstance(steered, Reject):
                self._refuse(steered.status, steered.message)
                return
            body = steered.body
            path = upstream_path(parts.path, cfg)
            target = f"{upstream.prefix}{path}" + (f"?{parts.query}" if parts.query else "")

            dropped = {
                token.strip().lower()
                for value in (self.headers.get_all("Connection") or [])
                for token in value.split(",")
                if token.strip()
            }
            headers: dict = {}
            for name, value in self.headers.items():
                if name.lower() in HOP_BY_HOP or name.lower() in dropped:
                    continue
                headers[name] = f"{headers[name]}, {value}" if name in headers else value
            if body:
                headers["Content-Length"] = str(len(body))
            headers["Connection"] = "close"

            conn = upstream.connect(timeout)
            sent = False
            try:
                self.connection.settimeout(timeout)
                conn.request(method, target, body=body or None, headers=headers)
                resp = conn.getresponse()
                resp_dropped = {
                    token.strip().lower()
                    for name, value in resp.getheaders()
                    if name.lower() == "connection"
                    for token in value.split(",")
                    if token.strip()
                }
                passed = [(n, v) for n, v in resp.getheaders() if n.lower() not in HOP_BY_HOP and n.lower() not in resp_dropped]
                if "text/event-stream" in (resp.getheader("Content-Type") or "").lower():
                    self.send_response(resp.status, resp.reason)
                    for name, value in passed:
                        self.send_header(name, value)
                    self.send_header("Connection", "close")
                    self.end_headers()
                    sent = True
                    if method != "HEAD":
                        while chunk := resp.read1(4096):
                            self.wfile.write(chunk)
                            self.wfile.flush()
                    return
                # Read the whole answer before the status line, so an upstream failure is still a clean 502.
                data = b"" if method == "HEAD" else resp.read()
                if method == "GET" and resp.status == 200 and (path == MODELS_PATH or path.startswith(f"{MODELS_PATH}/")):
                    data = rewrite_models(data, cfg)
                self.send_response(resp.status, resp.reason)
                for name, value in passed:
                    self.send_header(name, value)
                if method == "HEAD":
                    if resp.getheader("Content-Length") is not None:
                        self.send_header("Content-Length", resp.getheader("Content-Length"))
                else:
                    self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                sent = True
                if data:
                    self.wfile.write(data)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                return
            except (OSError, http.client.HTTPException) as exc:
                if not sent:
                    try:
                        self._refuse(502, f"upstream error: {exc.__class__.__name__}: {exc}")
                    except OSError:
                        pass
            finally:
                conn.close()

        do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = _forward

    return WarmindDuoProxyHandler


def serve(host: str, port: int, handler) -> ThreadingHTTPServer:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET

    class Server(ThreadingHTTPServer):
        address_family = family
        request_queue_size = 128
        daemon_threads = True

    return Server((host, port), handler)


def self_test() -> None:
    """A quick end-to-end check against a mock Flare: steering added, a wrong upstream refused."""
    import urllib.error
    import urllib.request

    cfg = Config(DEFAULT_SERVED_ID, DEFAULT_ALIAS, 1.0)
    serving = {"id": DEFAULT_SERVED_ID}

    class MockFlare(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _json(self, payload: dict) -> None:
            data = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            self._json({"object": "list", "data": [{"id": serving["id"], "object": "model"}]})

        def do_POST(self) -> None:  # noqa: N802
            self._json(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))

    backend = serve("127.0.0.1", 0, MockFlare)
    proxy = serve("127.0.0.1", 0, make_handler(f"127.0.0.1:{backend.server_address[1]}", cfg, cache=VerdictCache(ttl=0.0)))
    for server in (backend, proxy):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{proxy.server_address[1]}"
    try:
        request = urllib.request.Request(
            f"{base}/v1/chat/completions",
            data=json.dumps({"model": DEFAULT_ALIAS, "messages": []}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        echoed = json.loads(urllib.request.urlopen(request).read())
        assert echoed["core_parameters"] == {STEERING_PARAMETER: 1.0}, echoed
        assert echoed["model"] == DEFAULT_SERVED_ID, echoed
        models = json.loads(urllib.request.urlopen(f"{base}/v1/models").read())
        assert [m["id"] for m in models["data"]] == [DEFAULT_ALIAS], models
        serving["id"] = "glm-5.3-flash-hyperflare-tp2-v18"
        try:
            urllib.request.urlopen(request)
            raise AssertionError("a non-DUO upstream was not refused")
        except urllib.error.HTTPError as exc:
            assert exc.code == 503, exc.code
        print("WARMIND_DUO_PROXY_SELF_TEST_PASS")
    finally:
        proxy.shutdown()
        backend.shutdown()


def main() -> None:
    ap = argparse.ArgumentParser(description="The WARMIND endpoint of a WARMIND-1214 DUO Flare server.")
    ap.add_argument("--listen", default="127.0.0.1:8002", help="host:port to bind (default 127.0.0.1:8002)")
    ap.add_argument("--upstream", default="127.0.0.1:8000", help="the DUO Flare server, host:port or URL")
    ap.add_argument("--served-id", default=DEFAULT_SERVED_ID, help="the id the DUO server serves on the upstream")
    ap.add_argument("--alias", default=DEFAULT_ALIAS, help="the id this endpoint advertises")
    ap.add_argument("--steering-scale", dest="scale", type=float, default=1.0, help="steering_scale added when absent, in [0, 1]")
    ap.add_argument("--timeout", type=float, default=1800.0, help="upstream socket timeout, seconds")
    ap.add_argument("--max-body-bytes", type=int, default=64 * 1024 * 1024, help="largest request body (default 64 MiB)")
    ap.add_argument("--self-test", action="store_true", help="run a quick end-to-end check against a mock and exit")
    args = ap.parse_args()

    if args.self_test:
        self_test()
        return
    if not math.isfinite(args.scale) or not 0.0 <= args.scale <= 1.0:
        raise SystemExit(f"error: --steering-scale must be finite and within [0, 1], got {args.scale}")
    if not args.served_id or not args.alias or args.served_id == args.alias:
        raise SystemExit("error: --served-id and --alias must be non-empty and differ")

    cfg = Config(args.served_id, args.alias, args.scale)
    host, port = parse_listen(args.listen)
    server = serve(host, port, make_handler(args.upstream, cfg, args.timeout, args.max_body_bytes))
    print(f"[warmind-duo-proxy] http://{args.listen} -> {args.upstream}: {cfg.alias} = {cfg.served_id} at steering_scale {cfg.scale}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
