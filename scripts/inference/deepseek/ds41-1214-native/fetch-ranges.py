"""Fetch files over HTTP range requests, resumably: the files huggingface_hub will not fetch without
xet (over its 50 GB limit; pins.sh, DS41_1214_HUB_HTTP_LIMIT).

    python -I fetch-ranges.py BASE_URL DIR SIZE PATH [SIZE PATH ...]

Each PATH (relative to DIR) is fetched from BASE_URL/PATH as SEGMENTS ranges at once, into a file
DIR/PATH.part of its full size. Every range's progress is written to DIR/PATH.part.progress (JSON)
after the bytes before it are on disk (fdatasync), so a restart -- the container's, or the host's --
resumes each range where its last flush ended. PATH appears only when every range is complete; its
sha256 is checked by download-ds41-1214.sh --verify, against the manifest. Standard library only.
"""

import json
import os
import sys
import threading
import time
import urllib.request

SEGMENTS = 8
CHUNK = 8 << 20
FLUSH = 256 << 20
ATTEMPTS = 40
REPORT_SECONDS = 60


def ranges(size, n):
    """[start, end) of n ranges tiling [0, size)."""
    step = -(-size // n)
    return [(i * step, min(size, (i + 1) * step)) for i in range(n) if i * step < size]


def fetch(url, out, size):
    if os.path.exists(out) and os.path.getsize(out) == size:
        print(f"{out}: present", flush=True)
        return True
    part, progress = out + ".part", out + ".part.progress"
    segments = ranges(size, SEGMENTS)
    done = {}
    if os.path.exists(part) and os.path.getsize(part) == size and os.path.exists(progress):
        with open(progress) as f:
            done = {int(k): v for k, v in json.load(f).items()}
    else:
        fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
        os.ftruncate(fd, size)
        os.close(fd)
    fd = os.open(part, os.O_WRONLY)
    lock = threading.Lock()
    failed = []

    def save(i, at):
        with lock:
            done[i] = at
            with open(progress + ".tmp", "w") as f:
                json.dump(done, f)
            os.replace(progress + ".tmp", progress)

    def worker(i, start, end):
        at, attempts = done.get(i, start), 0
        while at < end:
            try:
                req = urllib.request.Request(url, headers={"Range": f"bytes={at}-{end - 1}"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    if r.status != 206:
                        raise OSError(f"HTTP {r.status}, not a range")
                    unflushed = 0
                    while at < end:
                        data = r.read(min(CHUNK, end - at))
                        if not data:
                            raise OSError("the body ended early")
                        os.pwrite(fd, data, at)
                        at += len(data)
                        unflushed += len(data)
                        if unflushed >= FLUSH:
                            os.fdatasync(fd)
                            save(i, at)
                            unflushed = 0
                attempts = 0
            except Exception as e:  # network errors of every kind: retry from the bytes written
                attempts += 1
                if attempts > ATTEMPTS:
                    failed.append(f"range {i}: {e}")
                    return
                print(f"{out} range {i} at {at}: {e}; retry {attempts}/{ATTEMPTS}", flush=True)
                time.sleep(min(60, 2 * attempts))
        os.fdatasync(fd)
        save(i, at)

    threads = [threading.Thread(target=worker, args=(i, s, e)) for i, (s, e) in enumerate(segments)]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        next(t for t in threads if t.is_alive()).join(REPORT_SECONDS)
        with lock:
            have = sum(done.get(i, s) - s for i, (s, _) in enumerate(segments))
        print(f"{out}: {have / 1e9:.1f} of {size / 1e9:.1f} GB on disk", flush=True)
    os.close(fd)
    if failed:
        print(f"{out}: failed: {'; '.join(failed)}", file=sys.stderr, flush=True)
        return False
    os.replace(part, out)
    os.remove(progress)
    print(f"{out}: complete", flush=True)
    return True


def main(argv):
    if len(argv) < 4 or len(argv) % 2:
        sys.exit("usage: fetch-ranges.py BASE_URL DIR SIZE PATH [SIZE PATH ...]")
    base, directory = argv[0].rstrip("/"), argv[1]
    files = [(int(argv[i]), argv[i + 1]) for i in range(2, len(argv), 2)]
    ok = all([fetch(f"{base}/{path}", os.path.join(directory, path), size) for size, path in files])
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main(sys.argv[1:])
