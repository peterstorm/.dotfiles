import { describe, expect, it } from "bun:test";
import { parseModelRoutingPolicy } from "../model-routing/policy";
import { NO_SESSION_BACKENDS, parseSessionBackends, serializeSessionBackends, type SessionBackends } from "../model-routing/session-backends";
import { applyChoiceRequest, BACKENDS_USAGE, backendsCompletions, isPresetRequest, parseBackendName, parseBackendsRequest, type BackendsVocabulary } from "./backends-command";

const parsed = parseModelRoutingPolicy({
	schemaVersion: 1,
	defaultClass: "cloud",
	modelClasses: { local: ["desktop-vllm/*"] },
	targets: { local: { served: "desktop-vllm" }, claude: { model: "claude/opus" }, list: { firstAvailable: ["local", "parent", "claude"] } },
	rules: [{ id: "all", when: { parentClass: "cloud" }, use: { kind: "named", target: "list" } }],
});
if (!parsed.ok) throw new Error(parsed.error.join("\n"));
const vocabulary: BackendsVocabulary = {
	policy: parsed.value,
	agents: ["scout", "code-reviewer"],
	models: [{ provider: "github-copilot", id: "gpt-6" }],
	presets: ["night"],
};

/** The choice after each line of input, as its wire form. */
const after = (...lines: readonly string[]): unknown => {
	let session: SessionBackends = NO_SESSION_BACKENDS;
	for (const line of lines) {
		const request = parseBackendsRequest(line, vocabulary);
		if (!request.ok) throw new Error(request.error);
		if (request.value.kind === "status" || isPresetRequest(request.value)) throw new Error(`not a choice: ${line}`);
		session = applyChoiceRequest(session, request.value);
		// What the variable carries is what was chosen.
		expect(parseSessionBackends(serializeSessionBackends(session))).toEqual(session);
	}
	return JSON.parse(serializeSessionBackends(session));
};
const NONE = { off: [], everything: null, work: {}, agents: {} };
const row = (only: boolean, ...backends: readonly unknown[]) => ({ only, backends });
const errorOf = (line: string): string => {
	const request = parseBackendsRequest(line, vocabulary);
	if (request.ok) throw new Error(`accepted: ${line}`);
	return request.error;
};

describe("what a user can say", () => {
	it("sets every subagent's backends, first or alone", () => {
		expect(after("use claude")).toEqual({ ...NONE, everything: row(false, "claude") });
		expect(after("everything claude parent")).toEqual({ ...NONE, everything: row(false, "claude", "parent") });
		expect(after("use claude", "only local")).toEqual({ ...NONE, everything: row(true, "local") });
	});

	it("sets one kind of work or one agent on top of that, by name or by model", () => {
		expect(after("only local", "implement claude", "review github-copilot/gpt-6:xhigh", "verify only github-copilot/gpt-6", "code-reviewer use parent")).toEqual({
			off: [],
			everything: row(true, "local"),
			work: {
				implement: row(false, "claude"),
				review: row(false, { model: "github-copilot/gpt-6", thinkingLevel: "xhigh" }),
				verify: row(true, { model: "github-copilot/gpt-6", thinkingLevel: "high" }),
			},
			agents: { "code-reviewer": row(false, "parent") },
		});
	});

	it("undoes one row, or everything", () => {
		expect(after("use claude", "review local", "scout local", "reset review")).toEqual({ ...NONE, everything: row(false, "claude"), agents: { scout: row(false, "local") } });
		expect(after("use claude", "scout local", "reset scout", "reset everything", "reset verify")).toEqual(NONE);
		expect(after("use claude", "off local", "reset")).toEqual(NONE);
	});

	it("switches backends off everywhere and on again, each in its old place", () => {
		expect(after("use claude", "off claude local", "off claude")).toEqual({ ...NONE, off: ["local", "claude"], everything: row(false, "claude") });
		expect(after("use claude", "off claude local", "on local claude")).toEqual({ ...NONE, everything: row(false, "claude") });
		// Choosing one that is off says that it is wanted.
		expect(after("off claude local", "review claude")).toEqual({ ...NONE, off: ["local"], work: { review: row(false, "claude") } });
	});

	it("names presets", () => {
		expect(parseBackendsRequest(" save  late-night ", vocabulary)).toEqual({ ok: true, value: { kind: "save", preset: "late-night" } });
		expect(parseBackendsRequest("load night", vocabulary)).toEqual({ ok: true, value: { kind: "load", preset: "night" } });
		expect(errorOf("load day")).toBe("No preset 'day'. Saved: night");
		expect(errorOf("forget day")).toContain("Saved: night");
		for (const bad of ["save", "save a b", "save a/b"]) expect(errorOf(bad)).toStartWith("Name one preset");
	});

	it("shows how things are", () => {
		for (const line of ["", "status"]) expect(parseBackendsRequest(line, vocabulary)).toEqual({ ok: true, value: { kind: "status" } });
	});

	it("refuses what names no backend, model, row or agent, and says what there is", () => {
		expect(errorOf("use gemini")).toBe("No backend 'gemini'. There are parent, local, claude, or name a model as provider/model[:level].");
		// A list is not a backend.
		expect(errorOf("use list")).toStartWith("No backend 'list'.");
		expect(errorOf("review github-copilot/gpt-7")).toBe("Pi is not signed in to a model 'github-copilot/gpt-7'. /model lists those it has.");
		expect(errorOf("review openrouter/a/b")).toContain("Loom cannot route");
		expect(errorOf("cook claude")).toStartWith("'cook' is no kind of work and no agent.");
		expect(errorOf("use claude claude")).toBe("'claude' is named twice.");
		for (const incomplete of ["use", "only", "review", "review only", "off", "status now", "reset review now"]) expect(errorOf(incomplete)).toBe(BACKENDS_USAGE);
	});

	it("takes another model of a program Pi has no login for", () => {
		expect(parseBackendName("claude/sonnet:low", vocabulary)).toMatchObject({ ok: true, value: { kind: "model", model: { provider: "claude", id: "sonnet" }, thinkingLevel: "low" } });
	});
});

describe("completions", () => {
	const values = (prefix: string) => backendsCompletions(prefix, vocabulary).map(({ value }) => value);
	it("offers what can come next, with what was said before it", () => {
		expect(values("re")).toEqual(["reset", "review"]);
		expect(values("review ")).toEqual(["review only", "review parent", "review local", "review claude", "review github-copilot/gpt-6"]);
		expect(values("review only cl")).toEqual(["review only claude"]);
		expect(values("use local ")).not.toContain("use local local");
		expect(values("reset code")).toEqual(["reset code-reviewer"]);
		expect(values("load ")).toEqual(["load night"]);
		for (const done of ["status ", "reset review ", "load night "]) expect(values(done)).toEqual([]);
	});

	it("offers nothing the command then refuses", () => {
		for (const prefix of ["use ", "review ", "off ", "reset ", "load "]) {
			for (const value of values(prefix).filter((each) => !each.endsWith(" only"))) expect(parseBackendsRequest(value, vocabulary).ok).toBe(true);
		}
	});
});
