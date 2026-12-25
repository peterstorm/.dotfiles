import { describe, expect, it } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { backendOutage, mayRunAgain } from "./failover";

const said = (...content: unknown[]): Message => ({ role: "assistant", content }) as unknown as Message;
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string) => ({ type: "toolCall", id: "1", name, arguments: {} });
const end = { exitCode: 0, messages: [] as Message[], stderr: "" };
const DOWN = "Connection error.: connect ECONNREFUSED 192.0.2.1:8000";

describe("backendOutage", () => {
	it("reads the provider's own error", () => {
		expect(backendOutage({ ...end, stopReason: "error", errorMessage: DOWN }, 0)?.reason).toBe("unreachable");
	});

	it("reads a missing login from stderr when the child never spoke", () => {
		const stderr = "Extension notice\nNo API key found for openai-codex.\n\nUse /login";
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

describe("mayRunAgain", () => {
	it("allows a task that only read", () => {
		expect(mayRunAgain([])).toBe(true);
		expect(mayRunAgain([said(text("looking"), call("read"), call("grep"), call("find"), call("ls"))])).toBe(true);
	});

	it.each(["bash", "edit", "write", "Read", "some_extension_tool"])("refuses one that called %s", (name) => {
		expect(mayRunAgain([said(call("read")), said(call(name))])).toBe(false);
	});
});
