import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_PROMPT_BYTES, MAX_TEXT_BYTES } from "../../../pi/extensions/nvim-relay/replies";
import { rng } from "../../../pi/extensions/nvim-relay/test-support";
import { ancestry, handle, parseHookInput, parsePpid, placeOf, transcriptAnswer } from "./nvim-relay-reply";

const SESSION = "7f3c2a10-1b2c-4d5e-8f90-0123456789ab";

describe("parseHookInput", () => {
	it("reads the two events it handles", () => {
		expect(parseHookInput({ hook_event_name: "UserPromptSubmit", session_id: SESSION, cwd: "/p", prompt: "Explain this" }, "/x")).toEqual({
			ok: true,
			value: { event: "UserPromptSubmit", session: `claude-${SESSION}`, cwd: "/p", prompt: "Explain this" },
		});
		expect(
			parseHookInput(
				{ hook_event_name: "Stop", session_id: SESSION, cwd: "/p", stop_hook_active: false, last_assistant_message: "done", transcript_path: "/t.jsonl" },
				"/x",
			),
		).toEqual({
			ok: true,
			value: { event: "Stop", session: `claude-${SESSION}`, cwd: "/p", stopHookActive: false, answer: "done", transcriptPath: "/t.jsonl" },
		});
	});

	it("falls back to the hook's own cwd when Claude's is missing or relative", () => {
		expect(parseHookInput({ hook_event_name: "Stop", session_id: "s" }, "/x")).toMatchObject({ value: { cwd: "/x", stopHookActive: false } });
		expect(parseHookInput({ hook_event_name: "Stop", session_id: "s", cwd: "rel" }, "/x")).toMatchObject({ value: { cwd: "/x" } });
	});

	it("passes over other events", () => {
		expect(parseHookInput({ hook_event_name: "PreToolUse", session_id: SESSION }, "/x")).toEqual({ ok: true, value: null });
		expect(parseHookInput({ hook_event_name: "PreToolUse" }, "/x")).toEqual({ ok: true, value: null });
	});

	it("refuses its own events when malformed, and anything that is not an object", () => {
		for (const raw of [
			{ hook_event_name: "Stop", session_id: "../evil" },
			{ hook_event_name: "Stop" },
			{ hook_event_name: "Stop", session_id: "x".repeat(200) },
			{ hook_event_name: "UserPromptSubmit", session_id: SESSION },
			[1],
		]) {
			expect(parseHookInput(raw, "/x").ok).toBe(false);
		}
	});
});

describe("parsePpid", () => {
	it.each([
		["4242 (bash) S 123 4242 4242 0 -1", 123],
		["77 (a (b) c) S 9 77 77 0", 9], // a command name with parentheses and spaces
		["1 (systemd) S 0 1 1 0", 0],
		["garbage", undefined],
		["5 (x) S notapid", undefined],
		["5 (x)", undefined],
	])("%j has parent %j", (stat, ppid) => {
		expect(parsePpid(stat)).toBe(ppid);
	});
});

describe("placeOf", () => {
	it.each([
		[{}, null],
		[{ TMUX_PANE: "%3" }, { tmuxPane: "%3" }],
		[{ TMUX_PANE: "3" }, null],
		[{ NVIM: "/run/nvim.1.0" }, { nvim: "/run/nvim.1.0" }],
		[{ NVIM: "" }, null],
		[{ TMUX_PANE: "%3", NVIM: "/n" }, { tmuxPane: "%3", nvim: "/n" }],
	])("%j is %j", (env, place) => {
		expect(placeOf(env)).toEqual(place);
	});
});

describe("transcriptAnswer", () => {
	// The shape of a Claude Code transcript: one JSON entry per line; assistant entries split
	// per content block; tool results come back as user entries.
	const transcript = [
		JSON.stringify({ type: "user", message: { role: "user", content: "Explain this" }, uuid: "1" }),
		JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "…" }] } }),
		JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] } }),
		JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "src" }] } }),
		"{ a torn line",
		JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "It parses the header." }] } }),
		JSON.stringify({ type: "system", subtype: "stop_hook_summary" }),
		"",
	].join("\n");

	it("is the last assistant text, past tool calls, system entries and torn lines", () => {
		expect(transcriptAnswer(transcript)).toBe("It parses the header.");
	});

	it("is nothing for an empty or textless transcript", () => {
		expect(transcriptAnswer("")).toBeUndefined();
		expect(transcriptAnswer(transcript.split("\n").slice(0, 4).join("\n"))).toBeUndefined();
	});
});

describe("ancestry", () => {
	it("is a chain of distinct pids above init, at most max long, starting at the process", () => {
		const next = rng(9);
		for (let i = 0; i < 300; i++) {
			const parents = new Map<number, number>();
			for (let p = 2; p < 40; p++) parents.set(p, Math.floor(next() * 45)); // may loop, may end anywhere
			const start = 2 + Math.floor(next() * 38);
			const max = 1 + Math.floor(next() * 20);
			const chain = ancestry(start, (p) => parents.get(p), max);
			expect(chain[0]).toBe(start);
			expect(chain.length).toBeLessThanOrEqual(max);
			expect(new Set(chain).size).toBe(chain.length);
			expect(chain.every((p) => p > 1)).toBe(true);
			for (let j = 1; j < chain.length; j++) expect(parents.get(chain[j - 1] ?? 0)).toBe(chain[j]);
		}
	});
});

describe("handle", () => {
	let root = "";
	const registry = () => join(root, "relay");
	const env = (over: Record<string, string> = {}) => ({ XDG_RUNTIME_DIR: root, TMUX_PANE: "%12", ...over });
	const listen = () =>
		writeFileSync(join(registry(), "nvim-1.json"), JSON.stringify({ v: 1, agent: "nvim", pid: process.pid, cwd: "/p" }));
	const prompt = (text: string) => ({ hook_event_name: "UserPromptSubmit", session_id: SESSION, cwd: "/p", prompt: text });
	const stop = (over: Record<string, unknown> = {}) => ({
		hook_event_name: "Stop",
		session_id: SESSION,
		cwd: "/p",
		stop_hook_active: false,
		last_assistant_message: "Two issues.",
		...over,
	});
	const published = (): Array<Record<string, unknown>> => {
		const dir = join(registry(), "replies");
		try {
			return readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
		} catch {
			return [];
		}
	};

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "nvim-relay-hook-"));
		mkdirSync(registry(), { mode: 0o700 });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("publishes the answer paired with the question that started the turn", () => {
		listen();
		expect(handle(prompt("Review this for bugs"), env(), 1)).toEqual({ kind: "prompt-saved" });
		expect(handle(stop(), env(), 1_765_190_000_002)).toEqual({ kind: "published" });
		expect(published()).toEqual([
			{
				v: 1,
				agent: "claude",
				session: `claude-${SESSION}`,
				at: 1_765_190_000_002,
				cwd: "/p",
				tmuxPane: "%12",
				prompt: "Review this for bugs",
				text: "Two issues.",
			},
		]);
		expect(readdirSync(registry()).filter((f) => f.endsWith(".prompt"))).toEqual([]); // the question was consumed
	});

	it("names the Neovim and the process chain when Claude runs in a Neovim terminal", () => {
		listen();
		handle(stop(), { XDG_RUNTIME_DIR: root, NVIM: "/run/nvim.4242.0" }, 1_765_190_000_003);
		const [reply] = published();
		expect(reply).toMatchObject({ nvim: "/run/nvim.4242.0" });
		expect(reply?.tmuxPane).toBeUndefined();
		expect((reply?.pids as number[])[0]).toBe(process.pid);
	});

	it("falls back to the transcript when Claude leaves the answer out", () => {
		listen();
		const path = join(root, "t.jsonl");
		writeFileSync(path, `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "from the transcript" }] } })}\n`);
		handle(stop({ last_assistant_message: undefined, transcript_path: path }), env(), 1_765_190_000_004);
		expect(published()[0]).toMatchObject({ text: "from the transcript" });
	});

	it.each([
		["no Neovim is listening", () => undefined, stop(), env(), "no Neovim is listening"],
		["outside tmux and Neovim", listen, stop(), {}, "not in tmux or a Neovim terminal"],
		["a Stop hook already continuing", listen, stop({ stop_hook_active: true }), env(), "a Stop hook is already continuing"],
		["another event", listen, { hook_event_name: "PreToolUse", session_id: SESSION }, env(), "not an event this hook handles"],
		["an answer with no text", listen, stop({ last_assistant_message: " " }), env(), "the turn has no answer text"],
	])("writes nothing for %s", (_name, setup, input, environment, reason) => {
		setup();
		expect(handle(input, { ...environment, XDG_RUNTIME_DIR: root }, 1)).toEqual({ kind: "skipped", reason });
		expect(published()).toEqual([]);
	});

	it("saves no question when no Neovim is listening", () => {
		handle(prompt("q"), env(), 1);
		expect(readdirSync(registry())).toEqual([]);
	});

	it("cuts an oversized question and answer, and the reply says so", () => {
		listen();
		handle(prompt("q".repeat(MAX_PROMPT_BYTES + 100)), env(), 1);
		handle(stop({ last_assistant_message: "a".repeat(MAX_TEXT_BYTES + 100) }), env(), 1_765_190_000_005);
		const [reply] = published();
		expect(reply?.truncated).toBe(true);
		expect(Buffer.byteLength(String(reply?.prompt))).toBe(MAX_PROMPT_BYTES);
		expect(Buffer.byteLength(String(reply?.text))).toBe(MAX_TEXT_BYTES);
	});

	it("marks a reply truncated when only the question was cut", () => {
		listen();
		handle(prompt("q".repeat(MAX_PROMPT_BYTES + 1)), env(), 1);
		handle(stop(), env(), 1_765_190_000_006);
		expect(published()[0]).toMatchObject({ truncated: true, text: "Two issues." });
	});

	it("keeps the question for the turn's next Stop when this one has no answer text", () => {
		listen();
		handle(prompt("Explain this"), env(), 1);
		expect(handle(stop({ last_assistant_message: " " }), env(), 1_765_190_000_007)).toMatchObject({ kind: "skipped" });
		handle(stop(), env(), 1_765_190_000_008);
		expect(published()[0]).toMatchObject({ prompt: "Explain this" });
	});

	it("reports a transcript it cannot read, and a session id no file can carry", () => {
		listen();
		const missing = handle(stop({ last_assistant_message: undefined, transcript_path: join(root, "gone.jsonl") }), env(), 1_765_190_000_009);
		expect(missing).toMatchObject({ kind: "failed", message: expect.stringContaining("gone.jsonl") });
		expect(handle(stop({ session_id: "../evil" }), env(), 1_765_190_000_010)).toMatchObject({ kind: "failed" });
		expect(published()).toEqual([]);
	});

	it("deletes questions left by turns that never finished", () => {
		listen();
		const stale = join(registry(), "claude-gone.prompt");
		writeFileSync(stale, "abandoned");
		const twoDaysAgo = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
		utimesSync(stale, twoDaysAgo, twoDaysAgo);
		handle(prompt("new"), env(), Date.now());
		expect(readdirSync(registry()).filter((f) => f.endsWith(".prompt"))).toEqual([`claude-${SESSION}.prompt`]);
	});
});

describe("the hook process", () => {
	const script = join(import.meta.dir, "nvim-relay-reply.ts");
	const run = (stdin: string, env: Record<string, string> = {}) =>
		Bun.spawnSync(["bun", script], { stdin: Buffer.from(stdin), env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } });

	it("never fails a turn and never prints to stdout, whatever it is given", () => {
		const next = rng(13);
		const inputs = ["", "{", "null", "[]", "42", '"x"', JSON.stringify({ hook_event_name: "Stop", session_id: SESSION, stop_hook_active: "yes" })];
		for (let i = 0; i < 6; i++) inputs.push(Array.from({ length: 40 }, () => String.fromCharCode(32 + Math.floor(next() * 95))).join(""));
		for (const input of inputs) {
			const r = run(input, { TMUX_PANE: "%1", XDG_RUNTIME_DIR: "/nonexistent/for/this/test" });
			expect(r.exitCode).toBe(0);
			expect(r.stdout.toString()).toBe("");
		}
	});

	it("exits fast when there is nothing to do", () => {
		const started = performance.now();
		const r = run(JSON.stringify({ hook_event_name: "Stop", session_id: SESSION, stop_hook_active: false }));
		expect(r.exitCode).toBe(0);
		expect(performance.now() - started).toBeLessThan(1000); // a bun start-up, well under 100 ms; generous for loaded CI
	});
});
