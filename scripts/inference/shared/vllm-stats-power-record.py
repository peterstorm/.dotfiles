#!/usr/bin/env python3
"""Record the workstation's wall-socket energy into a durable CSV.

The AI workstation sits behind a Shelly Plug M Gen3. The plug keeps no history,
only a lifetime energy counter (``aenergy.total``, Wh, monotonic) and the
instantaneous draw. Every 15 minutes (next to the token ledger) this appends one
row per interval to ``power.csv``:

  energy_wh      counter delta since the previous poll: exact, whatever happened in between
  avg_watts      energy_wh * 3600 / interval_seconds
  sample_watts   the instantaneous draw at poll time (a sample, not an average)

Because the counter keeps counting while the desktop is off, the first poll after
a long downtime records one long interval with the right energy and a low average.
The first ever poll only seeds the baseline, like the token recorder.

Environment:
  SHELLY_HOST      plug address (default shellyplugmg3-9070696e53ac.local, its mDNS name)
  SHELLY_USER      plug login (sops: secrets/hosts/desktop/shelly.yaml)
  SHELLY_PASSWORD  plug login
  VLLM_STATS_DIR   default /var/lib/vllm-stats
"""
import csv
import hashlib
import json
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.request

DIR = os.environ.get("VLLM_STATS_DIR", "/var/lib/vllm-stats")
HOST = os.environ.get("SHELLY_HOST", "shellyplugmg3-9070696e53ac.local")
CSVFILE = os.path.join(DIR, "power.csv")
STATE = os.path.join(DIR, "power-state.json")
COLUMNS = [
    "ts",
    "when",
    "interval_seconds",
    "energy_wh",
    "avg_watts",
    "sample_watts",
    "relay_closed",
    "counter_reset",
]


# --- functional core ---------------------------------------------------------


def sha256(text):
    return hashlib.sha256(text.encode()).hexdigest()


def parse_digest_challenge(header):
    """RFC 7616 challenge -> dict, or None when it is not SHA-256 / qop=auth."""
    if not header or not header.lower().startswith("digest "):
        return None
    fields = {
        m.group(1).lower(): m.group(2) if m.group(2) is not None else m.group(3)
        for m in re.finditer(r'(\w+)=(?:"([^"]*)"|([^,\s]+))', header[7:])
    }
    qop = fields.get("qop", "auth").split(",")[0].strip()
    if fields.get("algorithm", "MD5").upper() != "SHA-256" or qop != "auth":
        return None
    if "realm" not in fields or "nonce" not in fields:
        return None
    return {"realm": fields["realm"], "nonce": fields["nonce"], "qop": qop}


def digest_authorization(challenge, user, password, method, uri, cnonce, nc=1):
    nc_hex = f"{nc:08x}"
    ha1 = sha256(f"{user}:{challenge['realm']}:{password}")
    ha2 = sha256(f"{method}:{uri}")
    response = sha256(f"{ha1}:{challenge['nonce']}:{nc_hex}:{cnonce}:{challenge['qop']}:{ha2}")
    return (
        f'Digest username="{user}", realm="{challenge["realm"]}", nonce="{challenge["nonce"]}", '
        f'uri="{uri}", algorithm=SHA-256, qop={challenge["qop"]}, nc={nc_hex}, '
        f'cnonce="{cnonce}", response="{response}"'
    )


def parse_reading(status):
    """Shelly Switch.GetStatus reply -> reading dict; ValueError on anything unusable."""
    try:
        total = float(status["aenergy"]["total"])
        watts = float(status["apower"])
        closed = bool(status["output"])
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f"unusable plug status: {error!r}") from error
    if total < 0 or watts < 0:
        raise ValueError("negative energy or power in plug status")
    return {"total_wh": total, "watts": watts, "relay_closed": closed}


def next_row(state, reading, now):
    """(previous state, reading, now) -> (row or None, new state).

    No previous state: seed only. A counter that went backwards was reset (plug
    factory reset or counter wipe): the energy since the reset is the new total.
    A non-advancing clock records nothing and keeps the old baseline.
    """
    new_state = {"ts": now, "total_wh": reading["total_wh"]}
    if state is None:
        return None, new_state
    interval = now - state["ts"]
    if interval <= 0:
        return None, state
    reset = reading["total_wh"] < state["total_wh"]
    delta = reading["total_wh"] if reset else reading["total_wh"] - state["total_wh"]
    row = {
        "ts": now,
        "when": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now)),
        "interval_seconds": interval,
        "energy_wh": round(delta, 3),
        "avg_watts": round(delta * 3600 / interval, 1),
        "sample_watts": round(reading["watts"], 1),
        "relay_closed": int(reading["relay_closed"]),
        "counter_reset": int(reset),
    }
    return row, new_state


# --- imperative shell --------------------------------------------------------


def fetch_status(host, user, password, opener=urllib.request.urlopen):
    uri = "/rpc/Switch.GetStatus?id=0"
    url = f"http://{host}{uri}"
    try:
        with opener(url, timeout=8) as response:
            return json.load(response)  # auth disabled
    except urllib.error.HTTPError as error:
        if error.code != 401:
            raise
        challenge = parse_digest_challenge(error.headers.get("WWW-Authenticate", ""))
    if challenge is None:
        raise RuntimeError("plug sent an unsupported auth challenge")
    header = digest_authorization(challenge, user, password, "GET", uri, secrets.token_hex(16))
    request = urllib.request.Request(url, headers={"Authorization": header})
    with opener(request, timeout=8) as response:
        return json.load(response)


def load_state(path=STATE):
    try:
        with open(path) as stream:
            data = json.load(stream)
        return {"ts": int(data["ts"]), "total_wh": float(data["total_wh"])}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def save_state(state, path=STATE):
    temporary = f"{path}.{os.getpid()}.tmp"
    with open(temporary, "w") as stream:
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def append_row(row, path=CSVFILE):
    new_file = not os.path.exists(path) or os.path.getsize(path) == 0
    with open(path, "a", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=COLUMNS)
        if new_file:
            writer.writeheader()
        writer.writerow(row)
        stream.flush()
        os.fsync(stream.fileno())


def main():
    user, password = os.environ.get("SHELLY_USER", ""), os.environ.get("SHELLY_PASSWORD", "")
    if not user or not password:
        print("SHELLY_USER / SHELLY_PASSWORD are not set", file=sys.stderr)
        return 1
    os.makedirs(DIR, exist_ok=True)
    try:
        reading = parse_reading(fetch_status(HOST, user, password))
    except (OSError, ValueError, RuntimeError) as error:
        print(f"power: plug unreachable or unreadable ({error}); nothing recorded", file=sys.stderr)
        return 1
    previous = load_state()
    row, state = next_row(previous, reading, int(time.time()))
    if row is not None:
        append_row(row)
        print(f"power: {row['energy_wh']} Wh over {row['interval_seconds']}s (avg {row['avg_watts']} W, now {row['sample_watts']} W)")
    else:
        print("power: baseline seeded" if previous is None else "power: no new interval")
    save_state(state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
