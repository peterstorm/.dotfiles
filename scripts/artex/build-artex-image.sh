#!/usr/bin/env bash
# Build the four ARTEX images from the audited upstream checkout: the panel
# (peterstorm/artex) and, since v0.7.1, the sandbox trio — artex-runner (the
# only holder of the Docker socket), artex-worker (one per task, where agent
# commands run) and artex-egress-proxy (the per-task scope-enforcing proxy).
# Runs locally AND under .github/workflows/build-artex-image.yml (which adds
# the GHCR login + tag/publish steps — this script stays publish-agnostic).
#
# The audit bond: the source is pinned to the audited tag AND full SHA, and
# the worktree must be clean — "image ≠ audited source" is unrepresentable.
# The binary is stamped with the same version the release binaries job uses.
# TAG/FULL below are the only place the audited identity is written; moving to
# a new upstream release = a new audit, recorded in docs/plans, then these two
# lines. Audit history: v0.6.0 (a13c68cb) 2026-11-15; v0.7.0 (22ae88af)
# 2026-11-24, docs/plans/2026-11-24-artex-v0.7.0-upgrade.md; v0.7.1 (6479ed70)
# 2026-12-14, docs/plans/2026-12-14-artex-v0.7.1-upgrade.md.
#
# Security posture (the CERT-In lesson, institutionalized): no Docker Hub
# artex images — the only foreign inputs are the audited Dockerfiles' own
# bases (node:22, golang:1.26, debian, python) and their scanner and Node
# downloads, each verified against a SHA-256 pinned in those Dockerfiles.
# One gap upstream left open: the sandbox Dockerfiles' final stages say
# `FROM debian:bookworm-slim` with no digest. They are built with a BuildKit
# named context that binds that reference to the digest the audited panel
# Dockerfile already pins, WITHOUT editing the checkout (the clean-worktree
# bond holds), and the bind is proven after the build by layer prefix.
#
# Usage:
#   # under Actions (fresh clone into ./artex-src):
#   bash scripts/artex/build-artex-image.sh
#   # locally, from the audited checkout:
#   ARTX_SRC=~/dev/artex/src-v0.7.1 bash scripts/artex/build-artex-image.sh
set -euo pipefail

# The audited identity. ARTX_EXPECTED_TAG/ARTX_EXPECTED_SHA exist so the
# regression test can point the same assert block at fixture repos; unset
# (every real invocation, including the workflow) they are exactly these.
TAG="${ARTX_EXPECTED_TAG:-v0.7.1}"
FULL="${ARTX_EXPECTED_SHA:-6479ed70f339057118e32b93df238850eed658b7}"
SRC="${ARTX_SRC:-$PWD/artex-src}"

# One local tag per image, all carrying the audited short sha.
PANEL_IMAGE="peterstorm/artex:sha-${FULL:0:8}"
RUNNER_IMAGE="peterstorm/artex-runner:sha-${FULL:0:8}"
WORKER_IMAGE="peterstorm/artex-worker:sha-${FULL:0:8}"
EGRESS_IMAGE="peterstorm/artex-egress-proxy:sha-${FULL:0:8}"

# --- provenance: the audit bond --------------------------------------------
if [ ! -d "$SRC/.git" ]; then
  git clone --quiet --branch "$TAG" https://github.com/BaaRai/ARTEX "$SRC"
fi
actual_tag="$(git -C "$SRC" describe --tags --exact-match 2>/dev/null || true)"
actual_sha="$(git -C "$SRC" rev-parse HEAD 2>/dev/null || true)"
[ "$actual_tag" = "$TAG" ]  || { echo "FAIL: $SRC is not exactly at $TAG (got: ${actual_tag:-none})" >&2; exit 1; }
[ "$actual_sha" = "$FULL" ] || { echo "FAIL: $SRC HEAD is $actual_sha, expected $FULL" >&2; exit 1; }
# A failed probe is NOT a clean answer: capture the status and fail loudly,
# or a corrupt/stale index would silently pass the bond (the -z "" inversion).
status_out="$(git -C "$SRC" status --porcelain 2>/dev/null)" || {
  echo "FAIL: cannot verify $SRC is clean: git status failed" >&2
  exit 1
}
[ -z "$status_out" ] || { echo "FAIL: $SRC has uncommitted changes" >&2; exit 1; }
echo "provenance: $SRC @ $actual_tag ($actual_sha) = the audited checkout"

# The sandbox images' base, taken from the audited checkout itself: the one
# digest its Dockerfiles pin debian:bookworm-slim to. Zero or several digests
# is a refusal, never a guess (grep finding nothing must not end the script
# silently under pipefail, hence the neutralized status and the count check).
base_pins="$(grep -h -o -E 'debian:bookworm-slim@sha256:[0-9a-f]{64}' "$SRC"/Dockerfile* 2>/dev/null | sort -u || true)"
base_pin_count="$(printf '%s' "$base_pins" | grep -c . || true)"
[ "$base_pin_count" = "1" ] || {
  echo "FAIL: the audited Dockerfiles must pin debian:bookworm-slim to exactly one digest (found $base_pin_count)" >&2
  exit 1
}
BASE_PIN="$base_pins"
echo "base pin: $BASE_PIN (from the audited Dockerfile; binds the sandbox images' undigested FROM)"
# Test seam: the regression test runs exactly this assert block, no docker.
if [ "${ARTX_ASSERT_ONLY:-0}" = "1" ]; then exit 0; fi

command -v docker >/dev/null 2>&1 || { echo "FAIL: docker not found" >&2; exit 1; }

# --- build -------------------------------------------------------------------
echo "== docker build $PANEL_IMAGE =="
docker build --build-arg ARTEX_VERSION="$actual_tag" -t "$PANEL_IMAGE" "$SRC"

build_sandbox_image() { # <image> <dockerfile>
  echo "== docker build $1 ($2) =="
  docker buildx build --load \
    --build-context "debian:bookworm-slim=docker-image://$BASE_PIN" \
    --build-arg ARTEX_VERSION="$actual_tag" \
    -f "$SRC/$2" -t "$1" "$SRC"
}
build_sandbox_image "$RUNNER_IMAGE" Dockerfile.runner
build_sandbox_image "$WORKER_IMAGE" Dockerfile.worker
build_sandbox_image "$EGRESS_IMAGE" Dockerfile.egress-proxy

# --- verify ------------------------------------------------------------------
echo "== verify =="
in_image() { # <image> <sh -c script>: run a probe as root, entrypoint bypassed
  docker run --rm --user 0:0 --entrypoint /bin/sh "$1" -c "$2"
}

# The panel binary carries the audited version stamp (ldflags -X
# main.version, the same flags as the release binaries job — build.sh strips
# the leading v, so the expected string is the tag minus v; there is no
# -version flag to call).
expected_stamp="${TAG#v}"
stamp_pattern="$(printf '%s' "$expected_stamp" | sed 's/[.]/\\./g')"
# Capture with the pipeline's failure neutralized: under pipefail the raw
# assignment would exit before the guard below could print its diagnostic.
stamp="$(in_image "$PANEL_IMAGE" "grep -a -o -- '$stamp_pattern' /app/artex" | head -1 || true)"
[ "$stamp" = "$expected_stamp" ] || { echo "FAIL: panel binary does not carry the $expected_stamp stamp (got: ${stamp:-none})" >&2; exit 1; }
echo "panel stamp: $stamp"
# The toolbox gate: one probe per tool. Multi-operand `command -v` exits 0
# even when operands are missing, so a partially failed tool install must be
# caught per tool, by name. node is on the list for the deployment's
# sandbox-images init container, which runs on this image.
toolbox_missing="$(in_image "$PANEL_IMAGE" \
  'for t in nuclei httpx subfinder katana ffuf dalfox sqlmap bbot node; do
     command -v "$t" >/dev/null 2>&1 || echo "$t"
   done')" || { echo "FAIL: panel toolbox probe failed" >&2; exit 1; }
[ -z "$toolbox_missing" ] || { echo "FAIL: panel toolbox incomplete, missing: $(printf '%s ' $toolbox_missing)" >&2; exit 1; }
echo "panel toolbox: all present"

# The base bind: each sandbox image's layers must begin with exactly the
# pinned base's layers. Had the named context not bound, BuildKit would have
# pulled whatever debian:bookworm-slim floats to today, and this prefix fails.
docker pull --quiet "$BASE_PIN" >/dev/null
layers_of() { docker image inspect -f '{{range .RootFS.Layers}}{{.}} {{end}}' "$1"; }
base_layers="$(layers_of "$BASE_PIN")"
[ -n "$base_layers" ] || { echo "FAIL: cannot read the layers of $BASE_PIN" >&2; exit 1; }
for image in "$RUNNER_IMAGE" "$WORKER_IMAGE" "$EGRESS_IMAGE"; do
  layers="$(layers_of "$image")"
  [ "${layers#"$base_layers"}" != "$layers" ] || {
    echo "FAIL: $image is not built on $BASE_PIN (the named-context bind did not take)" >&2
    exit 1
  }
done
echo "sandbox base: all three images start with the layers of $BASE_PIN"

# The runner binary is stamped with the tag as given (Dockerfile.runner passes
# ARTEX_VERSION to -X main.version unchanged).
runner_pattern="$(printf '%s' "$actual_tag" | sed 's/[.]/\\./g')"
runner_stamp="$(in_image "$RUNNER_IMAGE" "grep -a -o -- '$runner_pattern' /usr/local/bin/artex-runner" | head -1 || true)"
[ "$runner_stamp" = "$actual_tag" ] || { echo "FAIL: runner binary does not carry the $actual_tag stamp (got: ${runner_stamp:-none})" >&2; exit 1; }
echo "runner stamp: $runner_stamp"

# Worker and egress proxy run as the unprivileged uid the runner sets
# (CONTRACT.md §4); the worker's toolbox is what an agent's Bash can reach.
for image in "$WORKER_IMAGE" "$EGRESS_IMAGE"; do
  user="$(docker image inspect -f '{{.Config.User}}' "$image")"
  [ "$user" = "10001:10001" ] || { echo "FAIL: $image runs as '${user:-root}', expected 10001:10001" >&2; exit 1; }
done
worker_missing="$(in_image "$WORKER_IMAGE" \
  'for t in bash curl git jq nmap nc python3 perl dig artex-exec-wrap; do
     command -v "$t" >/dev/null 2>&1 || echo "$t"
   done')" || { echo "FAIL: worker toolbox probe failed" >&2; exit 1; }
[ -z "$worker_missing" ] || { echo "FAIL: worker toolbox incomplete, missing: $(printf '%s ' $worker_missing)" >&2; exit 1; }
in_image "$EGRESS_IMAGE" 'test -x /usr/local/bin/artex-egress-proxy' \
  || { echo "FAIL: $EGRESS_IMAGE has no executable artex-egress-proxy" >&2; exit 1; }
echo "sandbox images: users 10001:10001, worker toolbox present, egress proxy present"

# Hand the verified identities to the workflow's publish steps, so the image
# names and the provenance line are never typed a second time there.
if [ -n "${GITHUB_ENV:-}" ]; then
  {
    echo "ARTX_LOCAL_IMAGES=$PANEL_IMAGE $RUNNER_IMAGE $WORKER_IMAGE $EGRESS_IMAGE"
    echo "ARTX_TAG=$actual_tag"
    echo "ARTX_SHA=$actual_sha"
    echo "ARTX_BASE_PIN=$BASE_PIN"
  } >> "$GITHUB_ENV"
fi

echo "done: $PANEL_IMAGE $RUNNER_IMAGE $WORKER_IMAGE $EGRESS_IMAGE"
