/**
 * Pool integration: drives the registered `subagent` tool through a fake Pi host and a fake child
 * process (the same execPath substitution the execution suite uses), so the parts that only exist in
 * the wiring are exercised for real — parameter parsing, governance refusal, dispatch through the
 * process-wide pool, result ordering, retries, background messages, and process-group cancellation.
 *
 * `bun test pi/extensions/subagent/pool.integration.test.ts` from the installed extension directory.
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import subagentExtension, { type SubagentDetails } from "./index";

const scratch: string[] = [];

afterEach(() => {
	for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ROUTING_POLICY = {
	schemaVersion: 1,
	defaultClass: "cloud",
	modelClasses: { local: ["desktop-vllm/*"] },
	targets: {},
	rules: [{ id: "local", when: { parentClass: "local" }, use: { kind: "parent" } }],
};

const AGENT_MARKDOWN = "---\nname: fixture\ndescription: pool fixture agent\n---\nDo the task.\n";

/** Fake child: sleeps per `sleep=NN` in the task, can fail once (`flaky`), or hang (`hang`). */
const FAKE_PI_SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const log = (record) => fs.appendFileSync(process.env.FAKE_PI_LOG, JSON.stringify(record) + "\\n");
log({ kind: "spawn", pid: process.pid, at: Date.now() });
const task = args[args.length - 1] || "";
const sleepMatch = /sleep=(\\d+)/.exec(task);
const sleepMs = sleepMatch ? Number(sleepMatch[1]) : 10;
if (task.includes("speak")) {
  process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "so far" }], model: "deepseek-v4-flash" } }) + "\\n");
}
if (task.includes("hang")) {
  // It says that it is there once it ignores the signal: before that it would obey it.
  spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);require('fs').appendFileSync(process.env.FAKE_PI_LOG,JSON.stringify({kind:'grandchild',pid:process.pid})+require('os').EOL)"], { stdio: "ignore" });
  process.on("SIGTERM", () => {
    log({ kind: "sigterm", pid: process.pid });
    // Obeys late, and leaves its own child, which does not obey at all.
    if (task.includes("slowly")) setTimeout(() => process.exit(143), 2500);
  });
  setInterval(() => {}, 1000);
} else if (task.includes("flaky")) {
  const marker = path.join(process.env.FAKE_STATE_DIR, "flaky-count");
  const count = fs.existsSync(marker) ? Number(fs.readFileSync(marker, "utf8")) : 0;
  fs.writeFileSync(marker, String(count + 1));
  if (count === 0) {
    log({ kind: "fail", pid: process.pid, at: Date.now() });
    process.stderr.write("transient failure\\n");
    process.exit(7);
  }
  finish();
} else {
  finish();
}
function finish() {
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done:" + task }], model: "deepseek-v4-flash" } }) + "\\n");
    log({ kind: "end", pid: process.pid, at: Date.now() });
    process.exit(0);
  }, sleepMs);
}
`;

type Fixture = Readonly<{
	root: string;
	agentDir: string;
	projectDir: string;
	logPath: string;
	stateDir: string;
	child: string;
	env: Readonly<Record<string, string>>;
}>;

function createFixture(): Fixture {
	const root = mkdtempSync(join(tmpdir(), "subagent-pool-"));
	scratch.push(root);
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	const stateDir = join(root, "state");
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	mkdirSync(join(projectDir, ".pi", "agents"), { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	writeFileSync(join(agentDir, "model-routing.json"), JSON.stringify(ROUTING_POLICY));
	writeFileSync(join(projectDir, ".pi", "agents", "fixture.md"), AGENT_MARKDOWN);
	const child = join(root, "fake-pi");
	writeFileSync(child, FAKE_PI_SOURCE);
	chmodSync(child, 0o755);
	return {
		root,
		agentDir,
		projectDir,
		logPath: join(root, "child.log"),
		stateDir,
		child,
		env: { PI_CODING_AGENT_DIR: agentDir, FAKE_PI_LOG: join(root, "child.log"), FAKE_STATE_DIR: stateDir },
	};
}

const MANAGED_ENV = ["PI_CODING_AGENT_DIR", "FAKE_PI_LOG", "FAKE_STATE_DIR", "PI_SUBAGENT_POOL_CONCURRENCY"] as const;

async function withFixture<T>(
	overrides: Readonly<Record<string, string>>,
	run: (fixture: Fixture) => Promise<T>,
): Promise<T> {
	const fixture = createFixture();
	const previous = new Map<string, string | undefined>();
	for (const key of MANAGED_ENV) previous.set(key, process.env[key]);
	const previousExecPath = process.execPath;
	Object.defineProperty(process, "execPath", { value: fixture.child, configurable: true });
	for (const [key, value] of Object.entries({ ...fixture.env, ...overrides })) process.env[key] = value;
	try {
		return await run(fixture);
	} finally {
		Object.defineProperty(process, "execPath", { value: previousExecPath, configurable: true });
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

type ToolExecute = (
	toolCallId: string,
	params: Record<string, unknown>,
	signal: AbortSignal | undefined,
	onUpdate: ((partial: AgentToolResult<SubagentDetails>) => void) | undefined,
	ctx: Record<string, unknown>,
) => Promise<AgentToolResult<SubagentDetails>>;

type Host = Readonly<{
	execute: ToolExecute;
	messages: string[];
	/** Every sendMessage with its delivery options, most recent last. */
	sent: readonly Readonly<{ content: string; options: Record<string, unknown> | undefined }>[];
	/** Event handlers captured from pi.on, by event name. */
	eventHandlers: ReadonlyMap<string, (payload?: unknown) => unknown>;
	commands: ReadonlyMap<string, (args: string, ctx: unknown) => Promise<void>>;
}>;

function host(): Host {
	let execute: ToolExecute | undefined;
	const messages: string[] = [];
	const sent: Array<{ content: string; options: Record<string, unknown> | undefined }> = [];
	const eventHandlers = new Map<string, (payload?: unknown) => unknown>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const pi = {
		events: { emit: () => {}, on: () => () => {} },
		registerTool: (tool: { execute: unknown }) => {
			execute = tool.execute as unknown as ToolExecute;
		},
		registerCommand: (name: string, { handler }: { handler: (args: string, ctx: unknown) => Promise<void> }) => { commands.set(name, handler); },
		sendMessage: (message: { content?: unknown }, options?: unknown) => {
			if (typeof message.content === "string") {
				messages.push(message.content);
				sent.push({ content: message.content, options: options as Record<string, unknown> | undefined });
			}
		},
		on: (event: string, handler: (payload?: unknown) => unknown) => {
			eventHandlers.set(event, handler);
		},
		appendEntry: () => {},
	} as unknown as ExtensionAPI;
	subagentExtension(pi);
	if (execute === undefined) throw new Error("subagent tool was not registered");
	return { execute, messages, sent, eventHandlers, commands };
}

function context(projectDir: string): Record<string, unknown> {
	return {
		cwd: projectDir,
		hasUI: false,
		model: { provider: "desktop-vllm", id: "deepseek-v4-flash" },
		thinkingLevel: "low",
		modelRegistry: { getProviderAuthStatus: () => ({ configured: false }), getAll: () => [], find: () => undefined, getApiKeyForProvider: async () => undefined },
		sessionManager: { getSessionId: () => "session-pool-test" },
	};
}

type ChildRecord = Readonly<{ kind: string; pid?: number; at?: number }>;

// Wire data is parsed, never cast: a log line without a `kind` must fail loudly here instead of
// reading as an unintended ChildRecord in whichever assertion consumes it.
const isChildRecord = (value: unknown): value is ChildRecord =>
	typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).kind === "string";

function readLog(logPath: string): ChildRecord[] {
	if (!existsSync(logPath)) return [];
	return readFileSync(logPath, "utf8")
		.trim()
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line, index): ChildRecord => {
			const parsed: unknown = JSON.parse(line);
			if (!isChildRecord(parsed)) {
				throw new Error(`child log line ${index} is not a ChildRecord: ${line.slice(0, 120)}`);
			}
			return parsed;
		});
}

function maxConcurrent(records: readonly ChildRecord[]): number {
	const events = records.flatMap((record) => {
		const at = typeof record.at === "number" ? record.at : 0;
		if (record.kind === "spawn") return [{ at, delta: 1 }];
		if (record.kind === "end") return [{ at, delta: -1 }];
		return [];
	});
	// Ends sort before starts on the same millisecond: the conservative reading.
	events.sort((left, right) => left.at - right.at || left.delta - right.delta);
	let live = 0;
	let highest = 0;
	for (const event of events) {
		live += event.delta;
		highest = Math.max(highest, live);
	}
	return highest;
}

function taskParams(tasks: string[], pool: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		tasks: tasks.map((task) => ({ agent: "fixture", task })),
		agentScope: "project",
		pool,
		...extra,
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
	const startedAt = Date.now();
	while (!predicate()) {
		if (Date.now() - startedAt >= timeoutMs) throw new Error(`condition timed out after ${timeoutMs}ms`);
		await Bun.sleep(10);
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe("subagent pool", () => {
	it("drains a blocking batch in input order without exceeding the configured cap", async () => {
		await withFixture({ PI_SUBAGENT_POOL_CONCURRENCY: "2" }, async (fixture) => {
			const { execute } = host();
			const tasks = ["t0 sleep=60", "t1 sleep=60", "t2 sleep=60", "t3 sleep=60", "t4 sleep=60"];
			const result = await execute("call-cap", taskParams(tasks, true), undefined, undefined, context(fixture.projectDir));

			expect(result.isError).toBeFalsy();
			expect(result.details?.results.map((task) => task.task)).toEqual(tasks);
			expect(result.details?.results.map((task) => task.exitCode)).toEqual([0, 0, 0, 0, 0]);
			expect(result.content[0]).toMatchObject({ type: "text" });
			expect(maxConcurrent(readLog(fixture.logPath))).toBeLessThanOrEqual(2);
		});
	});

	it("refuses an invalid maxAttempts before spawning", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute(
				"call-invalid",
				taskParams(["t0"], { maxAttempts: 4 }),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			expect(result.isError).toBe(true);
			expect(readLog(fixture.logPath)).toEqual([]);
		});
	});

	it("refuses a chain and an over-cap batch", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const chain = await execute(
				"call-chain",
				{ chain: [{ agent: "fixture", task: "first" }], agentScope: "project", pool: true },
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			expect(chain.isError).toBe(true);

			const tooMany = await execute(
				"call-many",
				taskParams(Array.from({ length: 65 }, (_unused, index) => `t${index}`), true),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			expect(tooMany.isError).toBe(true);
			expect(readLog(fixture.logPath)).toEqual([]);
		});
	});

	it("refuses background mode for Loom-governed tasks and spawns nothing", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute(
				"call-governed",
				taskParams(["binding\nTask ID: wave-1/impl-2\nLOOM_TASK_ID=x"], { background: true }),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			expect(result.isError).toBe(true);
			expect(result.content[0]).toMatchObject({ type: "text" });
			expect(readLog(fixture.logPath)).toEqual([]);
		});
	});

	it("returns immediately in background mode and reports completion as a message", async () => {
		await withFixture({}, async (fixture) => {
			const { execute, messages, sent } = host();
			const startedAt = Date.now();
			const result = await execute(
				"call-background",
				taskParams(["bg0 sleep=40", "bg1 sleep=40"], { background: true }),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			const elapsed = Date.now() - startedAt;
			expect(elapsed).toBeLessThan(2_000);
			expect(result.isError).toBeFalsy();
			expect(result.details?.pool).toEqual({ cap: 8, queued: 0, running: 2, settled: 0 });
			expect(result.details?.results).toEqual([]);

			await waitFor(() => messages.some((message) => message.includes("Subagent pool drained")));
			const drained = messages.join("\n\n");
			expect(drained).toContain("bg0 sleep=40");
			expect(drained).toContain("bg1 sleep=40");
			// The delivery options are part of the design contract (steer + triggerTurn): a completion
			// delivered any other way would not reach the parent turn.
			const completion = sent.at(-1);
			expect(completion?.options).toEqual({ deliverAs: "steer", triggerTurn: true });
		});
	});

	it("shows each task as it ends, and those without a slot as waiting", async () => {
		await withFixture({ PI_SUBAGENT_POOL_CONCURRENCY: "1" }, async (fixture) => {
			const { execute } = host();
			const updates: string[] = [];
			await execute("call-progress", taskParams(["p0 sleep=5", "p1 sleep=5"], true), undefined, (update) => {
				const [content] = update.content;
				if (content?.type === "text") updates.push(content.text);
			}, context(fixture.projectDir));
			expect([...new Set(updates)]).toEqual([
				"Pool: 0/2 done, 0 running, 2 waiting", "Pool: 0/2 done, 1 running, 1 waiting", "Pool: 1/2 done, 0 running, 1 waiting", "Pool: 1/2 done, 1 running", "Pool: all done",
			]);
		});
	});

	it("runs the single task of a call that also carries an empty list", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute("call-empty", { agent: "fixture", task: "e0", tasks: [], agentScope: "project", pool: true }, undefined, undefined, context(fixture.projectDir));
			expect(result.content).toEqual([{ type: "text", text: expect.stringContaining("done:Task: e0") }]);
		});
	});

	it("reports a background task that was cancelled before it got a slot", async () => {
		await withFixture({ PI_SUBAGENT_POOL_CONCURRENCY: "1" }, async (fixture) => {
			const { execute, messages, commands } = host();
			await execute("call-cancel", taskParams(["c0 sleep=200", "c1"], { background: true }), undefined, undefined, context(fixture.projectDir));
			await commands.get("pool")?.("cancel call-cancel#1", { hasUI: true, ui: { notify: () => {} } });
			await waitFor(() => messages.some((message) => message.includes("drained")));
			expect(messages.join("\n")).toMatch(/task 2: aborted[^]*task 1: completed|task 1: completed[^]*task 2: aborted/);
		});
	});

	it("asks for no new turn when the session ends with background work left", async () => {
		await withFixture({ PI_SUBAGENT_POOL_CONCURRENCY: "1" }, async (fixture) => {
			const { execute, messages, eventHandlers } = host();
			await execute("call-left", taskParams(["l0 sleep=60000", "l1"], { background: true }), undefined, undefined, context(fixture.projectDir));
			await waitFor(() => readLog(fixture.logPath).length > 0);
			await eventHandlers.get("session_shutdown")?.();
			expect(messages).toEqual([]);
		});
	}, 20_000);

	it("keeps what a task had said, and spent, when it is aborted", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const controller = new AbortController();
			const result = await execute("call-kept", taskParams(["speak first, then hang"], true), controller.signal, (update) => {
				if ((update.details.results[0]?.messages.length ?? 0) > 0) controller.abort();
			}, context(fixture.projectDir));
			expect(result.details.results[0]).toMatchObject({ stopReason: "aborted", usage: { turns: 1 }, messages: [{ role: "assistant" }] });
			expect(JSON.stringify(result.content)).toContain("Aborted: 0/1 completed before abort");
			expect(JSON.stringify(result.content)).toContain("so far");
		});
	}, 20_000);

	it("retries a process-level failure once and returns the successful attempt", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute(
				"call-retry",
				taskParams(["flaky sleep=5"], { maxAttempts: 2 }),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			const [task] = result.details?.results ?? [];
			expect(task?.exitCode).toBe(0);
			const spawns = readLog(fixture.logPath).filter((record) => record.kind === "spawn");
			const failures = readLog(fixture.logPath).filter((record) => record.kind === "fail");
			expect(spawns).toHaveLength(2);
			expect(failures).toHaveLength(1);
		});
	});

	it("returns blocking results in input order even when a task retries (I13)", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute(
				"call-order-retry",
				taskParams(["flaky sleep=5", "second sleep=5"], { maxAttempts: 2 }),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			expect(result.isError).toBeFalsy();
			// The retried task requeues at the ledger tail; results[i] is still task i.
			expect(result.details?.results.map((task) => task.task)).toEqual(["flaky sleep=5", "second sleep=5"]);
			expect(result.details?.results.map((task) => task.exitCode)).toEqual([0, 0]);
		});
	}, 20_000);

	it("never retries a task with a one-time write grant: a second child could edit nothing", async () => {
		await withFixture({}, async (fixture) => {
			const task = `flaky sleep=5\n\n<!-- LOOM_PI_WRITE_GRANT:${"a".repeat(64)} -->`;
			const result = await host().execute("call-grant", taskParams([task], { maxAttempts: 3 }), undefined, undefined, context(fixture.projectDir));
			expect(result.details?.results[0]?.exitCode).not.toBe(0);
			expect(readLog(fixture.logPath).filter((record) => record.kind === "spawn")).toHaveLength(1);
		});
	});

	it("never retries a Loom emission task: the descriptor makes it single-use (I5)", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const result = await execute(
				"call-descriptor",
				taskParams(
					["LOOM_EMISSION_DESCRIPTOR: tool0 kind0 v0 request0 digest0 schema0\nflaky sleep=5"],
					{ maxAttempts: 2 },
				),
				undefined,
				undefined,
				context(fixture.projectDir),
			);
			// Without a launch-port responder the descriptor task refuses before spawn; the single-use
			// property is that the failed attempt is terminal — no retry diagnostic, no second launch.
			const [task] = result.details?.results ?? [];
			expect(task?.exitCode).toBe(1);
			expect(task?.errorMessage).toMatch(/not admitted for emission RPC/u);
			expect(task?.stderr).not.toContain("retrying on the next free slot");
			expect(readLog(fixture.logPath)).toEqual([]);
		});
	});

	it("shows every task as waiting while other calls hold the slots, and one that is cancelled as ended", async () => {
		await withFixture({ PI_SUBAGENT_POOL_CONCURRENCY: "1" }, async (fixture) => {
			const { execute, commands } = host();
			await execute("call-holds", taskParams(["h0 sleep=400"], { background: true }), undefined, undefined, context(fixture.projectDir));
			const updates: string[] = [];
			const waits = execute("call-waits", taskParams(["w0", "w1"], true), undefined, (update) => {
				const [content] = update.content;
				if (content?.type === "text") updates.push(content.text);
			}, context(fixture.projectDir));
			await waitFor(() => updates.length > 0);
			await commands.get("pool")?.("cancel call-waits#1", { hasUI: true, ui: { notify: () => {} } });
			expect(updates).toEqual(["Pool: 0/2 done, 0 running, 2 waiting", "Pool: 1/2 done, 0 running, 1 waiting"]);
			expect((await waits).details.results.map(({ stopReason }) => stopReason)).toEqual([undefined, "aborted"]);
		});
	});

	it.each([["never obeys", "hang"], ["obeys late", "hang slowly"]])("kills the pooled child tree on session_shutdown, including a SIGTERM-ignoring grandchild, when the child %s", async (_how, task) => {
		await withFixture({}, async (fixture) => {
			const { execute, eventHandlers } = host();
			const controller = new AbortController();
			const pending = execute(
				"call-shutdown",
				taskParams([task], true),
				controller.signal,
				undefined,
				context(fixture.projectDir),
			);

			await waitFor(() => readLog(fixture.logPath).some((record) => record.kind === "grandchild"));
			const grandchild = readLog(fixture.logPath).find((record) => record.kind === "grandchild");
			const child = readLog(fixture.logPath).find((record) => record.kind === "spawn");
			const grandchildPid = grandchild?.pid;
			const childPid = child?.pid;
			if (typeof grandchildPid !== "number" || typeof childPid !== "number") {
				throw new Error("fixture did not record the child and grandchild pids");
			}

			const shutdown = eventHandlers.get("session_shutdown");
			if (typeof shutdown !== "function") throw new Error("session_shutdown handler was not registered");
			await (shutdown as () => Promise<void>)();

			// The handler must not return before the SIGKILL escalation could fire: a child that obeys
			// SIGTERM settles immediately while its ignoring descendant needs the group SIGKILL.
			await waitFor(() => !isAlive(childPid) && !isAlive(grandchildPid), 500);

			const result = await pending;
			const [ended] = result.details?.results ?? [];
			expect(result.isError).toBe(true);
			expect(ended?.stopReason).toBe("aborted");
		});
	}, 30_000);

	it("a pre-spawn throw resolves to a failed result instead of rejecting the call", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const originalMkdtemp = fs.promises.mkdtemp;
			fs.promises.mkdtemp = (async () => {
				throw new Error("tmpdir exhausted");
			}) as typeof fs.promises.mkdtemp;
			try {
				const result = await execute(
					"call-totality",
					{ agent: "fixture", task: "t0 sleep=5", agentScope: "project", pool: true },
					undefined,
					undefined,
					context(fixture.projectDir),
				);
				expect(result.isError).toBe(true);
				const text = result.content[0];
				expect(text?.type === "text" && /Agent failed: .*launch failed/u.test(text.text)).toBe(true);
				const [task] = result.details?.results ?? [];
				expect(task?.exitCode).toBe(1);
				expect(task?.errorMessage).toMatch(/Subagent launch failed: tmpdir exhausted/u);
				expect(task?.stderr).toContain("tmpdir exhausted");
				expect(readLog(fixture.logPath)).toEqual([]);
			} finally {
				fs.promises.mkdtemp = originalMkdtemp;
			}
		});
	}, 20_000);

	it("kills the whole process group on abort, including a SIGTERM-ignoring grandchild", async () => {
		await withFixture({}, async (fixture) => {
			const { execute } = host();
			const controller = new AbortController();
			const pending = execute(
				"call-hang",
				taskParams(["hang"], true),
				controller.signal,
				undefined,
				context(fixture.projectDir),
			);

			await waitFor(() => readLog(fixture.logPath).some((record) => record.kind === "grandchild"));
			const grandchild = readLog(fixture.logPath).find((record) => record.kind === "grandchild");
			controller.abort();
			const result = await pending;

			const [task] = result.details?.results ?? [];
			expect(result.isError).toBe(true);
			expect(task?.stopReason).toBe("aborted");
			expect(readLog(fixture.logPath).some((record) => record.kind === "sigterm")).toBe(true);
			const grandchildPid = grandchild?.pid;
			if (typeof grandchildPid !== "number") throw new Error("fixture did not record the grandchild pid");
			await waitFor(() => !isAlive(grandchildPid));
		});
	}, 20_000);
});
