/**
 * Fallback through the registered `subagent` tool: a real model listing over HTTP, a fake Pi child
 * that fails or answers by the model it was started with, a stand-in for Loom's CLI worker port, and
 * the outage file on disk.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import subagentExtension, { type SubagentDetails } from "./index";
import { LOOM_EMISSION_DESCRIPTOR_MARKER, LOOM_SUBAGENT_LAUNCH_CHANNEL } from "./loom-launch-port";
import type { Message } from "@earendil-works/pi-ai";
import { CHILD_END_CHANNEL } from "./child-end-port";
import { LOOM_CLI_WORKER_CHANNEL, type CliWorkerPort, type CliWorkerRequest, type CliWorkerResult } from "./loom-cli-port";

const NO_CHOICE = '{"off":[],"everything":null,"work":{},"agents":{}}';
const LOCAL = "desktop-vllm/glm";
const PARENT = "openai-codex/gpt";
const GEMINI = "google/gemini-helium";
const UNREACHABLE = { error: "Connection error.: connect ECONNREFUSED 192.0.2.1:8000" };
const QUOTA = { error: "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min." };

/** What the child does on each model: fail with `error`, after calling `tools` or once the file `waitsFor` is there, or answer with the model's name. */
type Behavior = Readonly<Record<string, Readonly<{ error?: string; stderr?: string; tools?: readonly string[]; waitsFor?: string }>>>;

const FAKE_PI = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1];
fs.appendFileSync(process.env.FAKE_PI_LOG, model + "\\n");
const { error, stderr, tools = [], waitsFor } = JSON.parse(process.env.FAKE_PI_BEHAVIOR)[model] ?? {};
while (waitsFor && !fs.existsSync(waitsFor)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
if (stderr) { process.stderr.write(stderr); process.exit(1); }
const usage = { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { total: 0 } };
const send = (message) => process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", usage, ...message } }) + "\\n");
if (tools.length > 0) send({ content: tools.map((name) => ({ type: "toolCall", id: name, name, arguments: {} })), stopReason: "toolUse" });
if (error) send({ content: [], stopReason: "error", errorMessage: error });
else send({ content: [{ type: "text", text: "answered by " + model }], stopReason: "stop" });
`;

type Tool = Readonly<{
	execute: (id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: ((update: unknown) => void) | undefined, ctx: unknown) => Promise<AgentToolResult<SubagentDetails>>;
	renderResult: (result: unknown, options: { expanded: boolean }, theme: unknown, context: unknown) => { render: (width: number) => string[] };
}>;

const ENV = ["PI_CODING_AGENT_DIR", "FAKE_PI_LOG", "FAKE_PI_BEHAVIOR", "PI_BACKENDS_SESSION"] as const;
const execPath = process.execPath;
const savedEnv = new Map(ENV.map((key) => [key, process.env[key]]));

let root: string;
let server: ReturnType<typeof Bun.serve>;
let serves: string | null;
/** How often the server was asked what it serves. */
let probes: number;
let logins: Record<string, boolean>;

const writePolicy = (targets: Record<string, unknown>, firstAvailable: readonly string[]): void =>
	writeFileSync(join(root, "model-routing.json"), JSON.stringify({
		schemaVersion: 1,
		defaultClass: "cloud",
		modelClasses: { local: ["desktop-vllm/*"] },
		targets: { local: { served: "desktop-vllm", thinkingLevel: "max" }, ...targets, list: { firstAvailable } },
		rules: [{ id: "cloud", when: { parentClass: "cloud" }, use: { kind: "named", target: "list" } }],
	}));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "subagent-fallback-"));
	serves = "glm";
	probes = 0;
	logins = { "openai-codex": true, google: true };
	server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (probes++, serves === null ? new Response("down", { status: 503 }) : Response.json({ data: [{ id: serves }] })) });
	mkdirSync(join(root, ".pi", "agents"), { recursive: true });
	writeFileSync(join(root, ".pi", "agents", "fixture.md"), "---\nname: fixture\ndescription: fallback fixture\nwork: implement\n---\nDo the task.\n");
	writeFileSync(join(root, ".pi", "agents", "reader.md"), "---\nname: reader\ndescription: only reads\nwork: plan\ntools: read, grep\n---\nRead.\n");
	writePolicy({ gemini: { model: GEMINI, thinkingLevel: "high" } }, ["local", "parent", "gemini"]);
	const child = join(root, "fake-pi");
	writeFileSync(child, FAKE_PI);
	chmodSync(child, 0o755);
	Object.defineProperty(process, "execPath", { value: child, configurable: true });
	process.env.PI_CODING_AGENT_DIR = root;
	process.env.FAKE_PI_LOG = join(root, "log");
	delete process.env.PI_BACKENDS_SESSION;
	// A process keeps the choice it was started with; each test is a process of its own.
	delete (globalThis as Record<symbol, unknown>)[Symbol.for("dotfiles.pi.backends.given")];
});

afterEach(async () => {
	Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await server.stop(true);
	rmSync(root, { recursive: true, force: true });
});

/** A session's host. `refusal` is why Loom's launch port refuses every launch it is asked about; left out, it knows of none. */
function host(cliWorkers?: CliWorkerPort, refusal?: string, entries: unknown[] = []) {
	let tool: Tool | undefined;
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void>; getArgumentCompletions?: (prefix: string) => readonly { value: string }[] | null }>();
	const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
	const listeners = new Map<string, (event: unknown) => void>();
	const notices: string[] = [];
	let status: string | undefined;
	subagentExtension({
		events: {
			emit: (channel: string, event: { kind?: string; respond?: (answer: unknown) => void }) => {
				if (channel === LOOM_CLI_WORKER_CHANNEL && cliWorkers) event.respond?.(cliWorkers);
				if (channel === LOOM_SUBAGENT_LAUNCH_CHANNEL && event.kind === "resolve" && refusal !== undefined) event.respond?.({ kind: "refused", reason: refusal });
			},
			on: (channel: string, listener: (event: unknown) => void) => {
				listeners.set(channel, listener);
				return () => { if (listeners.get(channel) === listener) listeners.delete(channel); };
			},
		},
		registerTool: (registered: unknown) => { tool = registered as Tool; },
		registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, command),
		sendMessage: () => {},
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
		on: (event: string, handler: (event: unknown, ctx: unknown) => Promise<void>) => handlers.set(event, handler),
	} as unknown as ExtensionAPI);
	if (tool === undefined) throw new Error("the subagent tool was not registered");
	const registered = tool;
	const ctx = {
		cwd: root,
		hasUI: true,
		ui: {
			notify: (text: string) => notices.push(text),
			setStatus: (_key: string, text: string | undefined) => { status = text; },
			confirm: async () => true,
		},
		model: { provider: "openai-codex", id: "gpt" },
		thinkingLevel: "high",
		modelRegistry: {
			getAll: () => [{ provider: "desktop-vllm", baseUrl: `http://127.0.0.1:${server.port}/v1` }],
			getAvailable: () => [{ provider: "openai-codex", id: "gpt" }, { provider: "xai", id: "grok" }, { provider: "openrouter", id: "a/b" }],
			find: () => ({}),
			getApiKeyForProvider: async () => "k",
			getProviderAuthStatus: (provider: string) => (logins[provider] ? { configured: true, source: "stored" } : { configured: false }),
		},
		sessionManager: { getSessionId: () => "session", getEntries: () => entries },
	};
	const run = (params: Record<string, unknown>, behavior: Behavior = {}, signal?: AbortSignal, onUpdate?: (update: unknown) => void) => {
		process.env.FAKE_PI_BEHAVIOR = JSON.stringify(behavior);
		return registered.execute("call", { agentScope: "project", confirmProjectAgents: false, ...params }, signal, onUpdate, ctx);
	};
	return {
		run,
		one: async (behavior: Behavior = {}, agent = "fixture") => {
			const result = await run({ agent, task: "look" }, behavior);
			const [only] = result.details.results;
			if (only === undefined) throw new Error("no result");
			return only;
		},
		backends: async (args: string, where: Readonly<{ hasUI?: boolean }> = {}) => { await commands.get("backends")?.handler(args, { ...ctx, ...where }); return notices.at(-1); },
		/** Opens the screen as a user who takes the items at these places in each menu, then goes back. */
		screen: async (...places: readonly (number | (() => number))[]) => {
			const left = [...places];
			await commands.get("backends")?.handler("", { ...ctx, mode: "tui", ui: { ...ctx.ui, custom: async () => { const next = left.shift(); return typeof next === "function" ? next() : next; } } });
			expect(left).toEqual([]);
		},
		completions: (prefix: string) => commands.get("backends")?.getArgumentCompletions?.(prefix)?.map(({ value }) => value),
		/** What another extension says on Pi's bus. */
		hears: (channel: string, event: unknown) => listeners.get(channel)?.(event),
		shutdown: () => handlers.get("session_shutdown")?.({ type: "session_shutdown" }, ctx),
		start: (reason = "startup") => handlers.get("session_start")?.({ type: "session_start", reason }, ctx),
		entries,
		rendered: (result: unknown, expanded = false) =>
			registered.renderResult(result, { expanded }, { fg: (_color: string, text: string) => text, bold: (text: string) => text }, {}).render(400).join("\n"),
		notices,
		status: () => status,
	};
}

const launched = (): string[] => (existsSync(join(root, "log")) ? readFileSync(join(root, "log"), "utf8").trim().split("\n") : []);
const outageFile = (): string => join(root, "cache", "backend-outages.json");
const answer = (result: { messages: readonly unknown[] }): string => JSON.stringify(result.messages.at(-1));

describe("a subagent on a firstAvailable route", () => {
	it("runs on the first backend, quietly, while it works", async () => {
		const pi = host();
		const result = await pi.one();
		expect(launched()).toEqual([LOCAL]);
		expect(result.routing?.backend).toEqual({ entry: "local", skipped: [] });
		expect([pi.notices, pi.status()]).toEqual([[], undefined]);
	});

	it("goes straight to the parent's model when the local server is down, and says so once", async () => {
		serves = null;
		const pi = host();
		expect(answer(await pi.one())).toContain(`answered by ${PARENT}`);
		await pi.one();
		expect(launched()).toEqual([PARENT, PARENT]);
		expect(pi.notices).toHaveLength(1);
		expect(pi.notices[0]).toMatch(/^Backend local is unavailable: .*503.* Subagents use parent\.$/);
		expect(pi.status()).toMatch(/^subagents: parent \(local: /);
		serves = "glm";
		await pi.one();
		expect(pi.notices[1]).toBe("Backend local is available again. Subagents use local.");
		expect(pi.status()).toBeUndefined();
	});

	it("runs the task again on the next backend when one fails under it, down the whole list", async () => {
		const pi = host();
		const result = await pi.one({ [LOCAL]: { ...UNREACHABLE, tools: ["read"] }, [PARENT]: QUOTA });
		expect(launched()).toEqual([LOCAL, PARENT, GEMINI]);
		expect(result.exitCode).toBe(0);
		expect(result.errorMessage).toBeUndefined();
		expect(result.routing?.backend?.entry).toBe("gemini");
		expect(result.routing?.backend?.skipped.map(({ entry }) => entry)).toEqual(["local", "parent"]);
		// The failed attempts' tokens were spent, so they are counted: two on local, one each on the others.
		expect(result.usage).toMatchObject({ turns: 4, input: 40 });
	});

	it("shares what is out with other sessions, each for as long as it lasts", async () => {
		await host().one({ [LOCAL]: UNREACHABLE, [PARENT]: QUOTA });
		const { outages } = JSON.parse(readFileSync(outageFile(), "utf8"));
		expect(Object.keys(outages).sort()).toEqual(["desktop-vllm", "openai-codex"]);
		expect(outages["openai-codex"].until - Date.now()).toBeGreaterThan(41 * 60_000);
		expect(outages["desktop-vllm"].until - Date.now()).toBeLessThanOrEqual(60_000);
		await host().one();
		expect(launched().slice(3)).toEqual([GEMINI]);
	});

	it("keeps the next call off a server that lists its model and cannot run it", async () => {
		const pi = host();
		const broken = { [LOCAL]: { error: "500 EngineCore encountered an issue", tools: ["bash"] } };
		expect((await pi.one(broken)).stopReason).toBe("error");
		expect((await pi.one(broken)).exitCode).toBe(0);
		expect(launched()).toEqual([LOCAL, PARENT]);
	});

	it("fails over when the local server ends on a Flare device error", async () => {
		const pi = host();
		const result = await pi.one({ [LOCAL]: { error: "prepared model reported device error 6", tools: ["read"] } });
		expect(result.exitCode).toBe(0);
		expect(launched()).toEqual([LOCAL, PARENT]);
		const { outages } = JSON.parse(readFileSync(outageFile(), "utf8"));
		expect(outages["desktop-vllm"]?.reason).toBe("server unavailable");
	});

	it("reads a refused login from a child that never started", async () => {
		serves = null;
		const result = await host().one({ [PARENT]: { stderr: "No API key found for openai-codex.\n" } });
		expect(launched()).toEqual([PARENT, GEMINI]);
		expect(result.exitCode).toBe(0);
	});

	it.each([
		["the child may have changed something", { [LOCAL]: { ...UNREACHABLE, tools: ["bash"] } }],
		["the failure is the task's", { [LOCAL]: { error: "400 maximum context length exceeded" } }],
	])("never runs a task twice when %s", async (_label, behavior) => {
		const result = await host().one(behavior);
		expect(launched()).toEqual([LOCAL]);
		expect(result.stopReason).toBe("error");
	});

	it("gives a task with a one-time write grant to one child only, and the next one to a backend that works", async () => {
		const pi = host();
		const issued = () => pi.run({ agent: "fixture", task: `Implement it.\n\n<!-- LOOM_PI_WRITE_GRANT:${"a".repeat(64)} -->` }, { [LOCAL]: UNREACHABLE });
		expect((await issued()).isError).toBe(true);
		expect(launched()).toEqual([LOCAL]);
		expect((await issued()).details.results[0]?.exitCode).toBe(0);
		expect(launched()).toEqual([LOCAL, PARENT]);
	});

	it("gives a one-time write grant to the next backend when no child began, so nothing spent it", async () => {
		serves = null;
		const task = `Implement it.\n\n<!-- LOOM_PI_WRITE_GRANT:${"a".repeat(64)} -->`;
		const result = await host().run({ agent: "fixture", task }, { [PARENT]: { stderr: "No API key found for openai-codex.\n" } });
		expect(launched()).toEqual([PARENT, GEMINI]);
		expect(result.details.results[0]?.exitCode).toBe(0);
	});

	it("records an outage also where the policy gives one route, for the lists of others", async () => {
		writeFileSync(join(root, "model-routing.json"), JSON.stringify({
			schemaVersion: 1, defaultClass: "cloud", modelClasses: { local: ["desktop-vllm/*"] }, targets: {},
			rules: [{ id: "cloud", when: { parentClass: "cloud" }, use: { kind: "parent" } }],
		}));
		expect((await host().one({ [PARENT]: QUOTA })).stopReason).toBe("error");
		expect(launched()).toEqual([PARENT]);
		expect(Object.keys(JSON.parse(readFileSync(outageFile(), "utf8")).outages)).toEqual(["openai-codex"]);
	});

	it("works with a policy without rules: each agent has its own model, and /backends still chooses", async () => {
		writeFileSync(join(root, "model-routing.json"), JSON.stringify({ schemaVersion: 1, defaultClass: "any", modelClasses: {}, targets: {}, rules: [] }));
		writeFileSync(join(root, ".pi", "agents", "own.md"), "---\nname: own\ndescription: has a model\nwork: plan\nmodel: xai/grok\n---\nDo it.\n");
		const pi = host();
		await pi.start();
		expect(answer(await pi.one({}, "own"))).toContain("answered by xai/grok");
		expect(await pi.backends("only parent")).toStartWith("Subagents use parent.");
		await pi.one({}, "own");
		expect(launched()).toEqual(["xai/grok", PARENT]);
	});

	it("shows the user why a task failed, in every kind of call and view", async () => {
		const pi = host();
		const crash = { [LOCAL]: { stderr: `${"noise\n".repeat(30)}Error: no such extension\n` } };
		const step = { agent: "fixture", task: "look" }, unknown = { agent: "nobody", task: "look" };
		for (const [params, reason] of [
			[step, "Error: no such extension"], [{ tasks: [step] }, "Error: no such extension"], [{ chain: [step] }, "Error: no such extension"],
			[unknown, 'Error: Unknown agent: "nobody"'], [{ tasks: [unknown] }, 'Error: Unknown agent: "nobody"'], [{ chain: [unknown] }, 'Error: Unknown agent: "nobody"'],
		] as const) {
			const result = await pi.run(params, crash);
			for (const expanded of [false, true]) {
				const text = pi.rendered(result, expanded);
				expect(text).toContain(reason);
				expect(text.match(/noise/g)?.length ?? 0).toBeLessThan(10);
				expect(text).not.toContain("Error: Error:");
				if (!expanded) expect(text).not.toContain("(no output)");
			}
		}
	});

	it("shows of a program's own output only its end, and nothing that moves the cursor", async () => {
		const pi = host();
		const stderr = `${"y".repeat(60_000)}\u001b[2J\u001b[H\u001b[31mred\u001b[0m\u0007\n`;
		const result = await pi.run({ agent: "fixture", task: "look" }, { [LOCAL]: { stderr } });
		for (const expanded of [false, true]) {
			const text = pi.rendered(result, expanded);
			expect(text.replace(/\s+/g, " ")).toMatch(/Error: … y[y ]*red/);
			expect(text).not.toMatch(/[\u001b\u0007]/);
			expect(text.match(/y/g)?.length).toBeLessThan(1_500);
		}
	});

	it("hands over what the steps before the failed one of a chain found, and says how long the chain was", async () => {
		const pi = host();
		const step = { agent: "fixture", task: "look" };
		const result = await pi.run({ chain: [step, { ...step, agent: "nobody" }, step] });
		expect(result.isError).toBe(true);
		const [content] = result.content;
		expect(content?.type === "text" ? content.text : "").toMatch(/^Chain stopped at step 2 \(nobody\): Unknown agent[^]*## Step 1 \[fixture\] completed\n\nanswered by desktop-vllm\/glm$/);
		expect(pi.rendered(result)).toMatch(/^✗ chain 1\/3 steps/);
	});

	it("shows a subagent before it says anything, also on the backend it goes on to", async () => {
		const pi = host();
		const updates: string[] = [];
		await pi.run({ agent: "fixture", task: "look" }, { [LOCAL]: { stderr: "No API key found for desktop-vllm.\n" } }, undefined, (update) => updates.push(pi.rendered(update)));
		expect(updates.length).toBe(3);
		expect(updates[0]).toMatch(/^⏳ fixture[^]*\(running\.\.\.\)[^]*desktop-vllm\/glm:max \d+s/);
		expect(updates[1]).toMatch(/^⏳ fixture[^]*\(running\.\.\.\)[^]*openai-codex\/gpt:high \d+s ↪ parent \(local: login refused/);
	});

	it("tells the caller of a parallel call why a task failed", async () => {
		const step = { agent: "fixture", task: "look" };
		const { content } = await host().run({ tasks: [step, step] }, { [LOCAL]: { error: "400 no such tool" } });
		expect(JSON.stringify(content).match(/failed\\n\\n400 no such tool/g)).toHaveLength(2);
	});

	it("does not call a server back that a later call saw go down", async () => {
		const pi = host();
		await pi.backends("use parent");
		const slow = pi.run({ agent: "fixture", task: "look" }, { [PARENT]: { ...QUOTA, waitsFor: join(root, "go") } });
		while (launched().length === 0) await Bun.sleep(5);
		serves = null;
		await pi.one();
		writeFileSync(join(root, "go"), "");
		await slow;
		expect(pi.notices.slice(1).map((notice) => notice.split(":")[0])).toEqual(["Backend local is unavailable", "Backend parent is unavailable"]);
		expect(pi.status()).toMatch(/^subagents: gemini /);
	});

	it("keeps the provider's error and names every reason when no backend is left", async () => {
		const result = await host().one({ [LOCAL]: UNREACHABLE, [PARENT]: QUOTA, [GEMINI]: UNREACHABLE });
		expect(launched()).toEqual([LOCAL, PARENT, GEMINI]);
		expect(result.errorMessage).toBe(UNREACHABLE.error);
		expect(result.stderr).toMatch(/no backend is available: local: unreachable.*; parent: usage limit reached.*; gemini: unreachable/);
	});

	it("tries each backend once for a task, also when attempts outlast the outages", async () => {
		const now = Date.now;
		// Every launch takes an hour, so each outage has ended by the time the next backend fails.
		Date.now = () => now() + launched().length * 3_600_000;
		try {
			await host().one({ [LOCAL]: UNREACHABLE, [PARENT]: UNREACHABLE, [GEMINI]: UNREACHABLE });
		} finally {
			Date.now = now;
		}
		expect(launched()).toEqual([LOCAL, PARENT, GEMINI]);
	});

	it("returns to a backend whose outage ended while the call was running", async () => {
		mkdirSync(join(root, "cache"));
		const until = Date.now() + 60_000;
		writeFileSync(outageFile(), JSON.stringify({ schemaVersion: 1, outages: { "desktop-vllm": { reason: "unreachable", until } } }));
		const now = Date.now;
		Date.now = () => now() + launched().length * 3_600_000;
		try {
			const step = { agent: "fixture", task: "look" };
			await host().run({ chain: [step, step] });
		} finally {
			Date.now = now;
		}
		expect(launched()).toEqual([PARENT, LOCAL]);
	});

	it("spares the later steps of a chain, and later pooled tasks, a backend that failed", async () => {
		const step = { agent: "fixture", task: "look" };
		await host().run({ chain: [step, step] }, { [LOCAL]: UNREACHABLE });
		expect(launched()).toEqual([LOCAL, PARENT, PARENT]);
	});

	it("falls back for each parallel task and shows it on each row", async () => {
		const pi = host();
		const step = { agent: "fixture", task: "look" };
		for (const pool of [undefined, true]) {
			const result = await pi.run({ tasks: [step, step], ...(pool ? { pool } : {}) }, { [LOCAL]: UNREACHABLE });
			expect(result.details.results.map((each) => each.routing?.backend?.entry)).toEqual(["parent", "parent"]);
			for (const expanded of [false, true]) {
				expect(pi.rendered(result, expanded).match(/↪ parent \(local: unreachable, back \d\d:\d\d\)/g)).toHaveLength(2);
			}
		}
	});
});

describe("a CLI backend on a firstAvailable route", () => {
	type Reply = Partial<CliWorkerResult>;
	const FAILED: Reply = { answer: null, exitCode: 1, stopReason: "error", outcome: "failed", errorMessage: "Not logged in" };
	const NO_LOGIN = { reason: "login refused", until: Date.now() + 3_600_000 };

	/** Loom's port with stand-ins for both programs: each answers with its own name unless `replies` says otherwise. */
	const loom = (replies: Readonly<Partial<Record<string, Reply>>> = {}, signedOut: readonly string[] = []) => {
		const requests: CliWorkerRequest[] = [];
		const port: CliWorkerPort = {
			signedIn: (backend) => !signedOut.includes(backend),
			refusal: ({ agent, tools }) => (tools === null ? `${agent} may use every tool` : null),
			run: async (request) => {
				requests.push(request);
				request.onStep({ name: "read", args: { path: "/repo/a.ts" } });
				return {
					backend: request.backend, evidence: `${request.backend}-result`, outcome: "success", exitCode: 0, stopReason: "stop",
					answer: `answered by ${request.backend}`, errorMessage: null, stderr: "", outage: null, backendFailed: false,
					usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 10, turns: 2 },
					...replies[request.backend],
				};
			},
		};
		return { port, requests };
	};

	beforeEach(() => {
		serves = null;
		logins = { "openai-codex": false };
		writePolicy({
			claude: { model: "claude/claude-opus-5-6", thinkingLevel: "high" },
			gemini: { model: "agy/gemini-helium", thinkingLevel: "high" },
		}, ["local", "parent", "claude", "gemini"]);
	});

	it("does a read-only subagent's task through Loom and shows it as a native one", async () => {
		const { port, requests } = loom();
		const pi = host(port);
		const result = await pi.run({ agent: "reader", task: "look" });
		expect(launched()).toEqual([]);
		expect(requests).toMatchObject([{ backend: "claude", model: "claude-opus-5-6", thinking: "high", agent: "reader", tools: ["read", "grep"], systemPrompt: "Read.", task: "look", cwd: root }]);
		expect(result.isError).toBeUndefined();
		expect(result.content).toEqual([{ type: "text", text: "answered by claude" }]);
		// Loom reads these three by name.
		expect(result.details.results[0]).toMatchObject({ backend: "claude", evidence: "claude-result", outcome: "success", exitCode: 0, usage: { input: 7, turns: 2 } });
		for (const expanded of [false, true]) {
			expect(pi.rendered(result, expanded)).toMatch(/✓ reader[^]*→ read \/repo\/a\.ts[^]*answered by claude[^]*2 turns ↑7 ↓3 .*claude\/claude-opus-5-6:high \d+s ↪ claude \(local: /);
		}
	});

	it("goes on to another model of a program that is out of one, and keeps only that one for the next call", async () => {
		writePolicy({
			helium: { model: "agy/gemini-helium", thinkingLevel: "high" },
			argon: { model: "agy/gemini-argon", thinkingLevel: "high" },
		}, ["helium", "argon"]);
		const { port, requests } = loom();
		const spent = { ...FAILED, backendFailed: "model" as const, outage: { reason: "usage limit reached", until: Date.now() + 3_600_000, scope: "model" as const } };
		const pi = host({ ...port, run: async (request) => ({ ...(await port.run(request)), ...(request.model === "gemini-helium" ? spent : {}) }) });
		for (const _call of [1, 2]) expect((await pi.run({ agent: "reader", task: "look" })).isError).toBeUndefined();
		expect(requests.map(({ model }) => model)).toEqual(["gemini-helium", "gemini-argon", "gemini-argon"]);
		expect(JSON.parse(readFileSync(outageFile(), "utf8")).outages).toEqual({ "agy/gemini-helium": { reason: "usage limit reached", until: spent.outage.until } });
	});

	it.each([
		["tries another model of a program that could not do the task with one", "model", ["gemini-helium", "gemini-argon", "claude-opus-5-6"]],
		["does the same with an older Loom, which does not say what failed", true, ["gemini-helium", "gemini-argon", "claude-opus-5-6"]],
		["tries no other model of a program that could not do the task at all", "backend", ["gemini-helium", "claude-opus-5-6"]],
	] as const)("%s, and records nothing", async (_what, backendFailed, tried) => {
		writePolicy({
			helium: { model: "agy/gemini-helium", thinkingLevel: "high" },
			argon: { model: "agy/gemini-argon", thinkingLevel: "high" },
			claude: { model: "claude/claude-opus-5-6", thinkingLevel: "high" },
		}, ["helium", "argon", "claude"]);
		const { port, requests } = loom({ agy: { ...FAILED, errorMessage: "agy needs node", backendFailed } });
		const result = await host(port).one({}, "reader");
		expect(requests.map(({ model }) => model)).toEqual([...tried]);
		expect(result.routing?.backend).toEqual({ entry: "claude", skipped: ["helium", "argon"].map((entry) => ({ entry, reason: "agy needs node" })) });
		expect(existsSync(outageFile())).toBe(false);
	});

	it("passes over a backend on which an interview of Loom's met an outage, until the session ends", async () => {
		const { port, requests } = loom();
		const pi = host(port);
		const end = { provider: "claude", model: "claude-opus-5-6", exitCode: 1, stderr: "", messages: [], outage: { ...NO_LOGIN, scope: "backend" } };
		pi.hears(CHILD_END_CHANNEL, end);
		await pi.run({ agent: "reader", task: "look" });
		expect(requests.map(({ backend }) => backend)).toEqual(["agy"]);
		await pi.shutdown();
		rmSync(outageFile());
		pi.hears(CHILD_END_CHANNEL, end);
		expect(existsSync(outageFile())).toBe(false);
	});

	it("says so when an interview's outage cannot be recorded", async () => {
		const written: string[] = [];
		const write = process.stderr.write;
		process.stderr.write = ((text: string) => { written.push(text); return true; }) as typeof process.stderr.write;
		writeFileSync(join(root, "cache"), "");
		try {
			host(loom().port).hears(CHILD_END_CHANNEL, { provider: "agy", model: "gemini-helium", exitCode: 1, stderr: "", messages: [], outage: { ...NO_LOGIN, scope: "model" } });
		} finally {
			process.stderr.write = write;
		}
		expect(written.join("")).toMatch(/^subagent: the outage of agy\/gemini-helium could not be recorded: .+\n$/);
	});

	it.each([
		["a Pi child", "fixture", "local"],
		["claude", "reader", "claude"],
	])("shows %s as running until it has ended, alone, beside another and in a chain", async (_label, agent, backend) => {
		if (backend === "local") serves = "glm";
		const pi = host(loom().port);
		const step = { agent, task: "look", backend };
		const shown = async (params: Record<string, unknown>) => {
			const updates: string[] = [];
			const result = await pi.run(params, {}, undefined, (update) => updates.push(pi.rendered(update), pi.rendered(update, true)));
			expect(updates.length).toBeGreaterThan(0);
			return { updates, end: [pi.rendered(result), pi.rendered(result, true)] };
		};
		const alone = await shown(step);
		for (const text of alone.updates) expect(text).toMatch(new RegExp(`^⏳ ${agent}`));
		const beside = await shown({ tasks: [step, step] });
		expect(beside.updates[0]).toContain("⏳ parallel 0/2 done, 2 running");
		for (const text of beside.updates) expect(text).not.toContain("✗");
		const chain = await shown({ chain: [step, step] });
		expect(chain.updates[0]).toMatch(/^⏳ chain 0\/2 steps[^]*Step 1: \S+ ⏳/);
		expect(chain.updates.at(-1)).toMatch(/^⏳ chain 1\/2 steps[^]*Step 1: \S+ ✓[^]*Step 2: \S+ ⏳/);
		for (const text of [alone, beside, chain].flatMap(({ end }) => end)) {
			expect(text).toMatch(/^✓/);
			expect(text).not.toMatch(/⏳|✗/);
		}
	});

	it("gives an implementer to the one backend that takes it in its worktree, and hands Loom its whole transcript", async () => {
		const messages = [
			{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "/repo/a.ts" } }] },
			{ role: "toolResult", toolCallId: "t1", toolName: "edit", content: [{ type: "text", text: "ok" }], isError: false },
			{ role: "assistant", content: [{ type: "text", text: "Implemented." }] },
		] as unknown as Message[];
		const { port, requests } = loom({ claude: { evidence: "claude-transcript", answer: "Implemented.", messages } });
		const asked: unknown[] = [];
		const pi = host({ ...port, refusal: ({ agent }, place) => {
			asked.push([agent, place]);
			return place.backend === "claude" && place.cwd === join(root, "attempt") ? null : `${agent} writes code`;
		} });
		mkdirSync(join(root, "attempt"));
		await pi.backends("use gemini");
		const result = await pi.run({ agent: "fixture", task: "implement", cwd: "attempt" });
		expect(asked).toEqual([["fixture", { backend: "agy", cwd: join(root, "attempt") }], ["fixture", { backend: "claude", cwd: join(root, "attempt") }]]);
		expect(requests).toMatchObject([{ backend: "claude", cwd: join(root, "attempt") }]);
		expect(result.details.results[0]).toMatchObject({ backend: "claude", evidence: "claude-transcript", messages, exitCode: 0 });
		expect(result.content).toEqual([{ type: "text", text: "Implemented." }]);
		expect(pi.rendered(result, true).match(/→ edit \/repo\/a\.ts/g)).toHaveLength(1);

		const elsewhere = await pi.one({}, "fixture");
		expect(elsewhere.stderr).toContain("claude: fixture writes code");
	});

	it("passes them over for a subagent that does more than read", async () => {
		const { port, requests } = loom();
		const result = await host(port).one();
		expect(requests).toEqual([]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("claude: fixture may use every tool; gemini: fixture may use every tool");
	});

	it("goes on to the next one, and keeps later calls off the one that failed", async () => {
		const { port, requests } = loom({ claude: { ...FAILED, outage: NO_LOGIN, backendFailed: "backend" } });
		const pi = host(port);
		const result = await pi.one({}, "reader");
		expect(answer(result)).toContain("answered by agy");
		// Both attempts are paid for; the context is the last one's.
		expect(result.usage).toMatchObject({ input: 14, output: 6, turns: 4, contextTokens: 10 });
		await pi.one({}, "reader");
		expect(requests.map(({ backend }) => backend)).toEqual(["claude", "agy", "agy"]);
		expect(JSON.parse(readFileSync(outageFile(), "utf8")).outages).toEqual({ claude: NO_LOGIN });
	});

	it("keeps an answer that used up the backend, and asks it for no more", async () => {
		const { port, requests } = loom({ claude: { outage: { ...NO_LOGIN, reason: "80% of the week used, the rest is kept for you" } } });
		const pi = host(port);
		expect(answer(await pi.one({}, "reader"))).toContain("answered by claude");
		expect(answer(await pi.one({}, "reader"))).toContain("answered by agy");
		expect(requests).toHaveLength(2);
		expect(pi.notices.at(-1)).toContain("Backend claude is unavailable: 80% of the week used");
	});

	it("returns a failure that is the task's, once, also when it used up the backend", async () => {
		for (const outage of [null, { ...NO_LOGIN, reason: "85% of the week used" }]) {
			const { port, requests } = loom({ claude: { ...FAILED, outage } });
			expect(await host(port).one({}, "reader")).toMatchObject({ exitCode: 1, stopReason: "error", errorMessage: "Not logged in", messages: [] });
			expect(requests).toHaveLength(1);
		}
		expect(JSON.parse(readFileSync(outageFile(), "utf8")).outages.claude.reason).toBe("85% of the week used");
	});

	it("goes on when a backend cannot do this one task, and tries it again for the next", async () => {
		const { port, requests } = loom({ agy: { ...FAILED, errorMessage: "agy needs a Git repository", backendFailed: "backend" } });
		const pi = host(port);
		await pi.backends("use gemini");
		const result = await pi.one({}, "reader");
		expect(answer(result)).toContain("answered by claude");
		expect(result.routing?.backend?.skipped).toContainEqual({ entry: "gemini", reason: "agy needs a Git repository" });
		await pi.one({}, "reader");
		expect(requests.map(({ backend }) => backend)).toEqual(["agy", "claude", "agy", "claude"]);
		expect(existsSync(outageFile())).toBe(false);
	});

	it("stops with the user: the abort reaches the worker and no other backend gets the task", async () => {
		const stop = new AbortController();
		const { port, requests } = loom({ claude: { ...FAILED, stopReason: "aborted", outcome: "aborted", outage: NO_LOGIN } });
		const run: CliWorkerPort["run"] = (request) => {
			stop.abort();
			expect(request.signal?.aborted).toBe(true);
			return port.run(request);
		};
		const result = await host({ ...port, run }).run({ agent: "reader", task: "look" }, {}, stop.signal);
		expect(result.details.results[0]).toMatchObject({ stopReason: "aborted", exitCode: 1 });
		expect(requests).toHaveLength(1);
	});

	it("does each task of a parallel call and each step of a chain once", async () => {
		const { port, requests } = loom({ claude: { ...FAILED, outage: NO_LOGIN, backendFailed: "backend" } });
		const pi = host(port);
		const parallel = await pi.run({ tasks: [{ agent: "reader", task: "one" }, { agent: "reader", task: "two" }] });
		expect(parallel.details.results.map(answer)).toEqual([expect.stringContaining("answered by agy"), expect.stringContaining("answered by agy")]);
		requests.length = 0;
		const chain = await pi.run({ chain: [{ agent: "reader", task: "first" }, { agent: "reader", task: "after {previous}" }] });
		expect(chain.details.results).toHaveLength(2);
		expect(requests.map(({ task }) => task)).toEqual(["first", "after answered by agy"]);
	});

	it("does each pooled task once, and goes on to the next backend there too", async () => {
		const { port, requests } = loom({ claude: { ...FAILED, outage: NO_LOGIN, backendFailed: "backend" } });
		const pi = host(port);
		const result = await pi.run({ pool: true, tasks: [{ agent: "reader", task: "one" }, { agent: "reader", task: "two" }] });
		expect(result.details.results.map(answer)).toEqual([expect.stringContaining("answered by agy"), expect.stringContaining("answered by agy")]);
		expect(requests.filter(({ backend }) => backend === "agy").map(({ task }) => task).toSorted()).toEqual(["one", "two"]);
		expect(launched()).toEqual([]);
	});

	it("starts no worker, on any backend, when Loom refuses the launch", async () => {
		const { port, requests } = loom();
		const result = await host(port, "the checkout moved").one({}, "reader");
		expect(result).toMatchObject({ exitCode: 1, messages: [] });
		expect(result.stderr).toContain("Loom subagent launch was refused: the checkout moved");
		expect(requests).toEqual([]);
		expect(existsSync(outageFile())).toBe(false);
	});

	it("is quiet about programs this machine does not have", async () => {
		serves = "glm";
		logins = { "openai-codex": true };
		for (const port of [loom({}, ["agy", "claude"]).port, undefined]) {
			const pi = host(port);
			await pi.one({}, "reader");
			expect(pi.notices).toEqual([]);
		}
	});

	it("says which subagents get which backend, by what each is there for", async () => {
		logins = { "openai-codex": true };
		const { port } = loom({}, ["agy"]);
		const pi = host({ ...port, usualRefusal: ({ tools }) => (tools === null ? "it may use every tool" : null) });
		const lines = (await pi.backends("use claude"))?.split("\n") ?? [];
		expect(lines).toContain("  implement   claude → local → parent → gemini  now parent");
		expect(lines).toContain("  plan        claude → local → parent → gemini  now claude");
		expect(lines).toContain("● claude  claude/claude-opus-5-6:high  for some of: plan");
		expect(lines).toContain("✗ gemini  agy is not installed or not signed in");
		// An older Loom does not tell; then each task is still refused by itself.
		expect(await host(port).backends("status")).toContain("implement   claude → local → parent → gemini  now claude");
	});

	it("needs Loom in the session, whatever is signed in", async () => {
		const pi = host();
		expect((await pi.one({}, "reader")).stderr).toContain("claude: Loom, which runs it, is not loaded");
		expect(await pi.backends("")).toStartWith("No backend is available: subagents are refused.");
	});
});

describe("/backends", () => {
	it("changes which backend subagents get, for this session only, until reset", async () => {
		const pi = host();
		expect(await pi.backends("use gemini")).toStartWith("Subagents use gemini.");
		await pi.one();
		expect(await pi.backends("off gemini")).toStartWith("Subagents use local.");
		await pi.backends("off local");
		await pi.one();
		expect(launched()).toEqual([GEMINI, PARENT]);
		expect(pi.status()).toBe("subagents: parent (gemini: switched off for this session)");
		expect(await pi.backends("reset")).not.toContain("reset undoes it");
		// Written out, not unset: a subagent of this session must not load a preset of its own.
		expect(process.env.PI_BACKENDS_SESSION).toBe(NO_CHOICE);
		expect(pi.status()).toBeUndefined();
	});

	it("gives each kind of work and each agent its own, and refuses where only the named may be used", async () => {
		const pi = host();
		await pi.backends("only local");
		await pi.backends("implement gemini");
		await pi.backends("reader only parent");
		expect(pi.status()).toBe("subagents: gemini · plan parent");
		await pi.one({}, "fixture");
		await pi.one({}, "reader");
		expect(launched()).toEqual([GEMINI, PARENT]);
		const refused = await pi.one({ [PARENT]: QUOTA }, "reader");
		expect(launched()).toEqual([GEMINI, PARENT, PARENT]);
		expect(refused.stderr).toContain("no backend is available among those /backends leaves: parent: usage limit reached");
	});

	it("runs a subagent on any model Pi is signed in to, and falls back from it", async () => {
		logins = { ...logins, xai: true, openrouter: true };
		const pi = host();
		await pi.backends("implement xai/grok:low");
		await pi.one({ "xai/grok": UNREACHABLE });
		expect(launched()).toEqual(["xai/grok", LOCAL]);
		await pi.backends("implement openrouter/a/b");
		await pi.one();
		expect(launched().at(-1)).toBe("openrouter/a/b");
	});

	it("reset also forgets recorded outages", async () => {
		serves = null;
		const pi = host();
		await pi.one({ [PARENT]: QUOTA });
		expect(await pi.backends("status")).toMatch(/✗ parent +usage limit reached, back /);
		expect(await pi.backends("reset")).toContain(`● parent  ${PARENT}:high`);
	});

	it("answers on stderr where there are no notices", async () => {
		const written: string[] = [];
		const write = process.stderr.write;
		process.stderr.write = ((text: string) => { written.push(text); return true; }) as typeof process.stderr.write;
		try {
			await host().backends("status", { hasUI: false });
			await host().backends("use nobody", { hasUI: false });
		} finally {
			process.stderr.write = write;
		}
		expect(written.map((text) => text.split("\n")[0])).toEqual(["Subagents use local.", expect.stringMatching(/^No backend 'nobody'/)]);
	});

	it("asks a server once for the whole screen, whatever is opened in it", async () => {
		const pi = host();
		await pi.screen(0, () => { expect(probes).toBe(1); return -1; });
		expect(probes).toBe(1);
	});

	it("refuses an unknown name and changes nothing", async () => {
		expect(await host().backends("use nothing")).toStartWith("No backend 'nothing'.");
		expect(process.env.PI_BACKENDS_SESSION).toBeUndefined();
	});

	it("opens a screen that makes the same choices", async () => {
		const pi = host();
		// everything → "parent first" → back to the main menu → leave.
		await pi.screen(0, 0);
		await pi.one();
		expect(launched()).toEqual([PARENT]);
		expect(pi.status()).toBe("subagents: parent");
	});
});

describe("the backend one task asks for", () => {
	it("goes first for that task alone, in every kind of call", async () => {
		const pi = host();
		const asks = { agent: "fixture", task: "look", backend: "gemini" }, plain = { agent: "fixture", task: "look", backend: " " };
		await pi.run(asks);
		expect(launched().splice(0)).toEqual([GEMINI]);
		await pi.run({ chain: [plain, asks, plain] });
		expect(launched().slice(1)).toEqual([LOCAL, GEMINI, LOCAL]);
		for (const pool of [undefined, true]) {
			const { details } = await pi.run({ tasks: [plain, asks], chain: [], ...(pool ? { pool } : {}) });
			expect(details.results.map((each) => each.routing?.backend?.entry)).toEqual(["local", "gemini"]);
		}
	});

	it("falls back like any other, and says so", async () => {
		const result = await host().run({ agent: "fixture", task: "look", backend: "gemini" }, { [GEMINI]: UNREACHABLE });
		expect(launched()).toEqual([GEMINI, LOCAL]);
		expect(result.details.results[0]?.routing?.backend?.skipped.map(({ entry }) => entry)).toEqual(["gemini"]);
	});

	it("cannot leave what the user allows", async () => {
		const pi = host();
		await pi.backends("only local");
		const result = await pi.run({ agent: "fixture", task: "look", backend: "gemini" });
		expect(result.isError).toBe(true);
		expect(result.details.results[0]?.stderr).toContain("the user's /backends choice leaves out gemini for this subagent; it allows local.");
		expect(launched()).toEqual([]);
	});

	it("may be named once for a whole call, with a task's own before it", async () => {
		const pi = host();
		const { details } = await pi.run({ tasks: [{ agent: "fixture", task: "look" }, { agent: "fixture", task: "look", backend: "local" }], backend: "gemini" });
		expect(details.results.map((each) => each.routing?.backend?.entry)).toEqual(["gemini", "local"]);
		await pi.run({ chain: [{ agent: "fixture", task: "look" }], backend: "gemini" });
		expect(launched().at(-1)).toBe(GEMINI);
	});

	it("cannot be reached by its model when the user switched it off, nor at a level they did not allow", async () => {
		const pi = host();
		await pi.backends("off gemini");
		for (const backend of ["gemini", GEMINI]) {
			const result = await pi.run({ agent: "fixture", task: "look", backend });
			expect(result.isError).toBe(true);
		}
		expect(launched()).toEqual([]);
		await pi.backends(`only ${PARENT}:low`);
		const { details } = await pi.run({ agent: "fixture", task: "look", backend: `${PARENT}:max` });
		expect(details.results[0]?.routing?.effective).toBe(`${PARENT}:low`);
	});

	it("is refused before anything starts when it is unknown, or Loom has routed the task", async () => {
		const pi = host();
		const text = async (params: Record<string, unknown>) => JSON.stringify((await pi.run(params)).content);
		expect(await text({ tasks: [{ agent: "fixture", task: "look" }, { agent: "fixture", task: "look", backend: "nothing" }] })).toContain("No backend 'nothing'.");
		expect(await text({ agent: "fixture", task: `Review.\n${LOOM_EMISSION_DESCRIPTOR_MARKER} loom_emit review v1 request-1 context schema`, backend: "gemini" })).toContain("Loom chose the route");
		expect(launched()).toEqual([]);
	});
});

describe("the choice a session starts with", () => {
	it("is empty and written out, so that its subagents start with the same", async () => {
		const pi = host();
		await pi.start();
		expect(process.env.PI_BACKENDS_SESSION).toBe(NO_CHOICE);
		expect([pi.notices, pi.status()]).toEqual([[], undefined]);
	});

	it("is the default preset, in every new session but one that was given a choice", async () => {
		const first = host();
		await first.start();
		await first.backends("only parent");
		await first.backends("save default");
		await first.backends("reset");
		expect(await first.backends("status")).not.toContain("reset undoes it");

		const next = host();
		await next.start();
		await next.one();
		expect(launched()).toEqual([PARENT]);

		delete (globalThis as Record<symbol, unknown>)[Symbol.for("dotfiles.pi.backends.given")];
		process.env.PI_BACKENDS_SESSION = NO_CHOICE;
		const given = host();
		await given.start();
		await given.one();
		expect(launched()).toEqual([PARENT, LOCAL]);
	});

	it("is the one last made in it when it is resumed", async () => {
		const pi = host();
		await pi.start();
		await pi.backends("only gemini");
		await host().start();
		expect(process.env.PI_BACKENDS_SESSION).toBe(NO_CHOICE);
		const resumed = host(undefined, undefined, pi.entries);
		await resumed.start();
		await resumed.one();
		expect(launched()).toEqual([GEMINI]);
	});

	it("stays with the session: a default saved later changes no session that has begun", async () => {
		const pi = host();
		await pi.start();
		await pi.backends("only parent");
		await pi.backends("save default");
		const begun = host(undefined, undefined, [{ type: "message" }]);
		await begun.start("resume");
		expect(process.env.PI_BACKENDS_SESSION).toBe(NO_CHOICE);

		const fromDefault = host();
		await fromDefault.start("new");
		await pi.backends("forget default");
		await host(undefined, undefined, [...fromDefault.entries, { type: "message" }]).start("resume");
		expect(process.env.PI_BACKENDS_SESSION).toContain('"only":true');
	});

	it("goes with a session that is forked or reloaded, and is kept in it", async () => {
		const pi = host();
		await pi.start();
		await pi.backends("only parent");
		// Forked from a message before the choice was made.
		const forked = host(undefined, undefined, [{ type: "message" }]);
		await forked.start("fork");
		expect(process.env.PI_BACKENDS_SESSION).toContain('"only":true');
		delete process.env.PI_BACKENDS_SESSION;
		const resumed = host(undefined, undefined, forked.entries);
		await resumed.start("resume");
		expect(process.env.PI_BACKENDS_SESSION).toContain('"only":true');
	});

	it("tells of a preset that another session deleted in the meantime", async () => {
		const pi = host();
		await pi.backends("only parent");
		await pi.backends("save night");
		// The screen: presets → "load night", deleted while its menu was open.
		const presets = join(root, "backend-presets.json");
		await pi.screen(8, () => { writeFileSync(presets, '{"schemaVersion":1,"presets":{}}'); return 1; });
		expect(pi.notices.at(-1)).toBe("No preset 'night'. Saved: none");
	});

	it("loads and forgets presets by name", async () => {
		const pi = host();
		await pi.backends("only parent");
		await pi.backends("save night");
		await pi.backends("reset");
		expect(await pi.backends("load night")).toStartWith("Subagents use parent.");
		expect(pi.completions("load ")).toEqual(["load night"]);
		await pi.backends("forget night");
		expect(await pi.backends("load night")).toBe("No preset 'night'. Saved: none");
	});

	it("goes on without presets it cannot read, says so, and does not overwrite them", async () => {
		writeFileSync(join(root, "backend-presets.json"), "{");
		const pi = host();
		await pi.start();
		expect(pi.notices[0]).toStartWith(`Cannot use ${join(root, "backend-presets.json")}: `);
		expect(pi.notices[0]).toContain("starts without the preset 'default'");
		expect(await pi.backends("load night")).toStartWith("Cannot use ");
		expect(await pi.backends("save night")).toStartWith("Cannot use ");
		expect(readFileSync(join(root, "backend-presets.json"), "utf8")).toBe("{");
	});
});
