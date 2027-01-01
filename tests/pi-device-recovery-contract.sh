#!/usr/bin/env bash
# Contract: pi auto-continue after the model server reports a device error.
#
# The model answer arrives as an SSE error event ("prepared model reported device
# error 6"), which Pi records as stopReason "error" with the bare message. The
# device-recovery extension omits that failed attempt, appends
# "[device-recovered] Continue from where you left off.", and lets Pi continue
# the turn without a human prompt.
#
# Drives the deployed pi CLI (print mode, the same binding the TUI uses) against
# a fake OpenAI-compatible model server and asserts, end to end in one session
# file:
#   - the first assistant response is the device error;
#   - the failed attempt is omitted with a context_edit;
#   - the continuation prompt is journaled and answered normally.
#
# Requires: pi on PATH (the Nix-built package under test), node on PATH.
set -euo pipefail

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

command -v pi >/dev/null || fail "pi is not on PATH"
command -v node >/dev/null || fail "node is not on PATH"
HERE="$(cd "$(dirname "$0")" && pwd)"
EXT_SOURCE="$HERE/../pi/extensions/device-recovery.ts"
[ -f "$EXT_SOURCE" ] || fail "missing extension source at $EXT_SOURCE"

PI_BIN="$(readlink -f "$(command -v pi)")"
PI_DIST="$(dirname "$PI_BIN")/../lib/node_modules/@earendil-works/pi-coding-agent/dist"
[ -d "$PI_DIST" ] || fail "cannot locate pi dist under $PI_BIN"

TMP="$(mktemp -d /tmp/pi-device-recovery-contract.XXXXXX)"
PORT=$(( 8600 + RANDOM % 1400 ))
cleanup() {
  [ -n "${SERVER_PID:-}" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Fake OpenAI-compatible chat-completions server. A request carrying the
# continuation marker succeeds; every other request is the device error inside
# an HTTP 200 SSE stream, mirroring the Flare server.
# ---------------------------------------------------------------------------
cat > "$TMP/server.js" <<'EOF'
import http from "node:http";
const PORT = Number(process.env.FAKE_PORT);
function textOf(msg) {
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) return msg.content.filter((c) => c && c.type === "text").map((c) => c.text).join("\n");
  return "";
}
function sseStop(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const base = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 0, model: "fakemodel" };
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}
function sseDeviceError(res) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ error: { type: "server_error", message: "prepared model reported device error 6", param: null, code: "server_error" } })}\n\n`);
  res.end();
}
http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) { res.writeHead(404).end(); return; }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body; try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
    const messages = body.messages ?? [];
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (lastUser && textOf(lastUser).includes("[device-recovered]")) sseStop(res, "Continued after device error.");
    else sseDeviceError(res);
  });
}).listen(PORT, "127.0.0.1");
EOF

home="$TMP/home" work="$TMP/work"
mkdir -p "$home/.pi/agent/extensions" "$work"
cp "$EXT_SOURCE" "$home/.pi/agent/extensions/device-recovery.ts"
cat > "$home/.pi/agent/models.json" <<EOF
{
  "providers": {
    "fakeprov": {
      "baseUrl": "http://127.0.0.1:$PORT/v1",
      "api": "openai-completions",
      "apiKey": "fake-key",
      "models": [{
        "id": "fakemodel",
        "name": "Fake Model",
        "reasoning": false,
        "input": ["text"],
        "contextWindow": 100000,
        "maxTokens": 8192,
        "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
      }]
    }
  }
}
EOF
cat > "$home/.pi/agent/settings.json" <<'EOF'
{
  "compaction": { "enabled": false },
  "retry": { "enabled": false }
}
EOF
FAKE_PORT="$PORT" node "$TMP/server.js" > "$TMP/server.log" 2>&1 &
SERVER_PID=$!
sleep 0.5

rc=0
(cd "$work" && HOME="$home" node "$PI_DIST/cli.js" -p "Start the task." \
    --provider fakeprov --model fakemodel \
    > "$TMP/out.txt" 2> "$TMP/err.txt") || rc=$?
kill "$SERVER_PID" 2>/dev/null || true
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=

[ "$rc" = 0 ] || fail "pi exited $rc (stderr: $(head -c 300 "$TMP/err.txt"))"
grep -q "Continued after device error." "$TMP/out.txt" || fail "the recovered answer was not printed (output: $(head -c 300 "$TMP/out.txt"))"

session_file="$(ls -t "$home"/.pi/agent/sessions/*/*.jsonl 2>/dev/null | head -1)" || true
[ -n "$session_file" ] || fail "no session file written"

node -e '
  const fs = require("fs");
  const lines = fs.readFileSync(process.argv[1], "utf8").trim().split("\n");
  const entries = [];
  for (const line of lines) {
    let e;
    try {
      e = JSON.parse(line);
    } catch (error) {
      console.error(`FAIL: malformed JSON line in session transcript: ${error.message}`);
      process.exit(1);
    }
    entries.push(e);
  }
  const assistant = entries.filter((e) => e.type === "message" && e.message?.role === "assistant");
  const errorIndex = assistant.findIndex((e) => e.message.stopReason === "error");
  if (errorIndex < 0) { console.error("FAIL: no assistant error entry in session"); process.exit(1); }
  const errorEntry = assistant[errorIndex];
  if (!String(errorEntry.message.errorMessage ?? "").includes("prepared model reported device error 6")) {
    console.error(`FAIL: unexpected assistant error message: ${errorEntry.message.errorMessage}`);
    process.exit(1);
  }
  const edits = entries.filter((e) => e.type === "context_edit");
  if (!(edits.length === 1 && edits[0].targetId === errorEntry.id && edits[0].replacement === null)) {
    console.error(`FAIL: expected one context_edit omitting the failed attempt, got ${JSON.stringify(edits)}`);
    process.exit(1);
  }
  const prompts = entries.filter((e) => e.type === "custom_message" && e.customType === "device-error-recovery");
  if (prompts.length !== 1 || typeof prompts[0].content !== "string" || !prompts[0].content.includes("[device-recovered] Continue from where you left off.")) {
    console.error(`FAIL: expected one device-recovery continuation prompt, got ${JSON.stringify(prompts)}`);
    process.exit(1);
  }
  const stopIndex = entries.findIndex((e) => e.type === "message" && e.message?.role === "assistant" && e.message.stopReason === "stop");
  const promptIndex = entries.indexOf(prompts[0]);
  if (!(promptIndex > entries.indexOf(errorEntry) && stopIndex > promptIndex)) {
    console.error("FAIL: continuation prompt or recovered assistant response is out of order");
    process.exit(1);
  }
' "$session_file" || fail "session transcript assertions failed (see above)"

if grep -q "Extension error" "$TMP/err.txt"; then
  fail "extension errors surfaced: $(head -c 300 "$TMP/err.txt")"
fi

printf 'OK: pi device error auto-continue (error -> omitted -> continuation -> answer)\n'
