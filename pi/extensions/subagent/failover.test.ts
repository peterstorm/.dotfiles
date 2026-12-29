import { describe, expect, it } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { type AttemptEnd, backendFailure, backendOutage, isGoodForOneChild, mayRunAgain, neverBegan } from "./failover";

const said = (...content: unknown[]): Message => ({ role: "assistant", content }) as unknown as Message;
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string) => ({ type: "toolCall", id: "1", name, arguments: {} });
const answered = (toolName: string): Message => ({ role: "toolResult", toolCallId: "1", toolName, content: [] }) as unknown as Message;
const end = { exitCode: 0, messages: [] as Message[], stderr: "" };
const DOWN = "Connection error.: connect ECONNREFUSED 192.0.2.1:8000";

describe("backendOutage", () => {
	it("reads the provider's own error, as one of all its models", () => {
		expect(backendOutage({ ...end, stopReason: "error", errorMessage: DOWN }, 0)).toMatchObject({ reason: "unreachable", scope: "backend" });
	});

	it("reads an error Pi retries as an outage of the server", () => {
		const errorMessage = "The provider ended the response before it was complete.";
		const failed = { role: "assistant", content: [], stopReason: "error", errorMessage } as unknown as Message;
		expect(backendOutage({ ...end, messages: [failed], stopReason: "error", errorMessage }, 0)?.reason).toBe("server unavailable");
	});

	it("takes a CLI worker's own word, also about a run that answered or a text that reads like an outage", () => {
		const outage = { reason: "usage limit reached", until: 1, scope: "model" } as const;
		expect(backendOutage({ ...end, outage }, 0)).toEqual(outage);
		// An older Loom does not say of what it is.
		expect(backendOutage({ ...end, outage: { reason: "rate limited", until: 1 } }, 0)).toEqual({ reason: "rate limited", until: 1, scope: "backend" });
		expect(backendOutage({ ...end, exitCode: 1, stopReason: "error", errorMessage: DOWN, outage: null }, 0)).toBeUndefined();
	});

	it("reads a task too large for the model as the task's failure, whatever else the error mentions", () => {
		const errorMessage = "Your input exceeds the context window of this model. See the billing docs on usage limits.";
		const failed = { role: "assistant", content: [], stopReason: "error", errorMessage } as unknown as Message;
		expect(backendOutage({ ...end, messages: [failed], stopReason: "error", errorMessage }, 0)).toBeUndefined();
	});

	it("reads a missing login from stderr when the child never spoke", () => {
		const stderr = "Extension notice\nNo API key found for openai-codex.\n\nUse /login";
		expect(backendOutage({ ...end, exitCode: 1, stderr }, 0)?.reason).toBe("login refused");
	});

	it.each([
		'Authentication failed for "openai-codex". Credentials may have expired or network is unavailable. Run \'/login openai-codex\'',
		"Error: OAuth refresh failed for openai-codex",
	])("reads a login that cannot be refreshed: %s", (stderr) => {
		expect(backendOutage({ ...end, exitCode: 1, stderr }, 0)?.reason).toBe("login refused");
	});

	it.each([
		["a success", { ...end, messages: [said(text(DOWN))], stopReason: "stop" }],
		["an earlier error the child recovered from", { ...end, stopReason: "stop", errorMessage: DOWN }],
		["an aborted child", { ...end, exitCode: 1, stopReason: "aborted", errorMessage: DOWN }],
		["a crash that mentions a connection", { ...end, exitCode: 1, stderr: DOWN }],
		["a crash after the child spoke", { ...end, exitCode: 1, messages: [said(text("hi"))], stderr: "No API key for x" }],
		["an error of the task", { ...end, stopReason: "error", errorMessage: "400 context too long" }],
	])("is no outage for %s", (_label, attempt) => {
		expect(backendOutage(attempt, 0)).toBeUndefined();
	});
});

describe("isGoodForOneChild", () => {
	it("is a task that carries Loom's one-time permission to write", () => {
		expect(isGoodForOneChild(`Implement it.\n\n<!-- LOOM_PI_WRITE_GRANT:${"a".repeat(64)} -->`)).toBe(true);
	});

	it.each(["Explain what LOOM_PI_WRITE_GRANT is.", "What reads <!-- LOOM_PI_WRITE_GRANT:<token> -->?"])("is not one that only speaks of it: %s", (task) => {
		expect(isGoodForOneChild(task)).toBe(false);
	});
});

describe("neverBegan", () => {
	const stderr = "No API key found for openai-codex.\n";
	it("is a child Pi refused for want of a login, and no other", () => {
		expect(neverBegan({ ...end, exitCode: 1, stderr })).toBe(true);
		expect(neverBegan({ ...end, exitCode: 1, stderr, messages: [said(text("hi"))] })).toBe(false);
		expect(neverBegan({ ...end, exitCode: 1, stderr: "crashed" })).toBe(false);
	});
});

describe("mayRunAgain", () => {
	it("allows a task that only read", () => {
		expect(mayRunAgain({ messages: [] })).toBe(true);
		expect(mayRunAgain({ messages: [said(text("looking"), call("read"), call("grep"), call("find"), call("ls")), answered("read")] })).toBe(true);
	});

	it.each(["bash", "edit", "write", "Read", "some_extension_tool"])("refuses one that called %s", (name) => {
		expect(mayRunAgain({ messages: [said(call("read")), said(call(name))] })).toBe(false);
		expect(mayRunAgain({ messages: [answered(name)] })).toBe(false);
	});

	it("refuses one whose output did not parse, which may have been any call", () => {
		expect(mayRunAgain({ messages: [], protocolErrors: ["{"] })).toBe(false);
	});
});

describe("backendFailure", () => {
	const failedEnd: AttemptEnd = { exitCode: 1, messages: [], stderr: "", stopReason: "error", errorMessage: "agy needs a Git repository" };
	const outage = { reason: "85% of the week used", until: Date.now() + 60_000, scope: "backend" } as const;

	it("is the outage the child ended on, with what that is of", () => {
		const reason = expect.stringMatching(/^85% of the week used, back /);
		expect(backendFailure(failedEnd, outage)).toEqual({ scope: "backend", reason });
		expect(backendFailure({ ...failedEnd, backendFailed: "model" }, outage)).toEqual({ scope: "backend", reason });
		expect(backendFailure({ ...failedEnd, backendFailed: "backend" }, { ...outage, scope: "model" })).toEqual({ scope: "model", reason });
	});

	it("is what a CLI worker says about itself when there is no outage; an older Loom does not say of what, so its other models are still tried", () => {
		for (const [backendFailed, scope] of [["backend", "backend"], ["model", "model"], [true, "model"]] as const) {
			expect(backendFailure({ ...failedEnd, backendFailed }, undefined)).toEqual({ scope, reason: "agy needs a Git repository" });
		}
	});

	it("is none when the task failed by itself or the user aborted, also with an outage beside it", () => {
		expect(backendFailure(failedEnd, undefined)).toBeUndefined();
		expect(backendFailure({ ...failedEnd, backendFailed: false }, outage)).toBeUndefined();
		expect(backendFailure({ ...failedEnd, stopReason: "aborted", backendFailed: "backend" }, outage)).toBeUndefined();
	});
});
