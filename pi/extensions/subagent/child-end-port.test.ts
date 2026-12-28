import { describe, expect, it } from "bun:test";
import { CHILD_END_CHANNEL, onChildEnd, parseChildEnd } from "./child-end-port";
import { backendOutage } from "./failover";

const said = (stopReason: string, errorMessage?: string) => ({ role: "assistant", content: [], stopReason, ...(errorMessage === undefined ? {} : { errorMessage }) });
const LIMIT = "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.";
const event = { provider: "openrouter", model: "qwen/qwen4", exitCode: 1, stderr: "", messages: [said("error", LIMIT)] as unknown[] };
const outageIn = (changes: object) => {
	const parsed = parseChildEnd({ ...event, ...changes });
	return parsed && backendOutage(parsed.end, 0);
};

describe("the end of a child Loom started", () => {
	it("holds the provider's own error, in the last thing the child said, for a child of Pi", () => {
		expect(parseChildEnd(event)?.model).toMatchObject({ provider: "openrouter", id: "qwen/qwen4" });
		expect(outageIn({})).toEqual({ reason: "usage limit reached", until: 42 * 60_000, scope: "backend" });
		expect(outageIn({ messages: [], stderr: "No API key found for openrouter.\n" })?.reason).toBe("login refused");
		expect(outageIn({ messages: [said("error", LIMIT), said("stop")] })).toBeUndefined();
		// Loom ended it, which is nobody's outage.
		expect(outageIn({ messages: [said("toolUse")], stderr: "connection refused" })).toBeUndefined();
	});

	it("holds what a CLI backend said of itself, also that it met none", () => {
		const outage = { reason: "usage limit reached", until: 5, scope: "model" };
		expect(outageIn({ outage })).toEqual(outage as never);
		expect(outageIn({ outage: null })).toBeUndefined();
	});

	it.each([
		["no record", null],
		["a message that is none", { ...event, messages: ["hi"] }],
		["a provider that is two", { ...event, provider: "a/b" }],
		["no model", { ...event, model: undefined }],
		["an outage without an end", { ...event, outage: { reason: "x" } }],
		["an outage of something else", { ...event, outage: { reason: "x", until: 1, scope: "world" } }],
	])("is nothing for %s", (_label, wire) => {
		expect(parseChildEnd(wire)).toBeUndefined();
	});

	it("is heard until the session ends", () => {
		const listeners = new Set<(event: unknown) => void>();
		const heard: string[] = [];
		const stop = onChildEnd({
			on: (channel, listener) => {
				expect(channel).toBe(CHILD_END_CHANNEL);
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		}, ({ model }) => heard.push(model.id));
		for (const sent of [event, {}]) for (const listener of listeners) listener(sent);
		expect(heard).toEqual(["qwen/qwen4"]);
		stop();
		expect(listeners.size).toBe(0);
	});
});
