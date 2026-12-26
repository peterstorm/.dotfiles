import { describe, expect, it } from "bun:test";
import { NO_SESSION_BACKENDS, parseModelRoutingPolicy, type BackendObservation, type ServedModels, type SessionBackends } from "../model-routing/policy";
import { parseSessionBackends } from "../model-routing/backends";
import {
	applyBackendsRequest,
	backendsCompletions,
	backendsReport,
	backendsStatusLine,
	backendsView,
	parseBackendsRequest,
	serializeSessionBackends,
	viewChanges,
} from "./backends-view";
import { parentBinding, type SubagentRoutingSnapshot } from "./model-routing";

const policyWith = (firstAvailable: readonly string[] | undefined, targets: Readonly<Record<string, unknown>> = {}) => {
	const parsed = parseModelRoutingPolicy({
		schemaVersion: 1,
		defaultClass: "cloud",
		modelClasses: { local: ["desktop-vllm/*"] },
		targets: { local: { served: "desktop-vllm", thinkingLevel: "max" }, ...targets, ...(firstAvailable ? { list: { firstAvailable } } : {}) },
		rules: [{ id: "all", when: { parentClass: "cloud" }, use: { kind: "named", target: firstAvailable ? "list" : "local" } }],
	});
	if (!parsed.ok) throw new Error(parsed.error.join("\n"));
	return parsed.value;
};
const policy = policyWith(["local", "parent"]);
const UP: ServedModels = { "desktop-vllm": { ok: true, value: { provider: "desktop-vllm", id: "glm" } } };
const DOWN: ServedModels = { "desktop-vllm": { ok: false, error: "cannot reach desktop-vllm" } };

const view = (served: ServedModels, session: SessionBackends = NO_SESSION_BACKENDS, login = true) => {
	const backends: BackendObservation = { logins: { "openai-codex": login }, outages: {}, session };
	const snapshot: SubagentRoutingSnapshot = {
		policy, policyDigest: "d", parent: parentBinding({ provider: "openai-codex", id: "gpt" }, "high"), served, backends,
	};
	return backendsView(snapshot);
};

describe("what the user sees", () => {
	it("is silent in the footer while the first backend is used", () => {
		expect(backendsStatusLine(view(UP))).toBeUndefined();
		expect(backendsReport(view(UP))).toBe("Subagents use local.\n● local   desktop-vllm/glm:max\n○ parent  openai-codex/gpt:high");
	});

	it("names the backend in use and why the first one is not", () => {
		expect(backendsStatusLine(view(DOWN))).toBe("subagents: parent (local: cannot reach desktop-vllm)");
		expect(backendsReport(view(DOWN))).toContain("✗ local   cannot reach desktop-vllm\n● parent");
	});

	it("says when nothing is left", () => {
		const none = view(DOWN, NO_SESSION_BACKENDS, false);
		expect(backendsStatusLine(none)).toBe("subagents: no backend (local: cannot reach desktop-vllm)");
		expect(backendsReport(none)).toStartWith("No backend is available: subagents are refused.");
	});

	it("shows the session's choice first and how to undo it", () => {
		const chosen = view(UP, { first: "parent", off: [] });
		expect(backendsStatusLine(chosen)).toBeUndefined();
		expect(backendsReport(chosen)).toBe(
			"Subagents use parent.\n● parent  openai-codex/gpt:high\n○ local   desktop-vllm/glm:max\nChanged for this session; /backends reset undoes it.",
		);
	});

	it("says which kind of subagent gets which backend, whatever order they are listed in", () => {
		const shown = (list: readonly string[], logins: Readonly<Record<string, boolean>> = {}) => {
			const seen = backendsView({
				policy: policyWith(list, { claude: { model: "claude/opus" }, gemini: { model: "agy/helium" } }), policyDigest: "d", parent: parentBinding({ provider: "openai-codex", id: "gpt" }, "high"),
				served: UP, cliRefusals: { agy: null, claude: null }, backends: { logins: { "openai-codex": true, claude: true, agy: true, ...logins }, outages: {}, session: NO_SESSION_BACKENDS },
			});
			return [backendsReport(seen).split("\n")[0], backendsStatusLine(seen)];
		};
		expect(shown(["parent", "claude", "gemini"])).toEqual(["Subagents use parent.", undefined]);
		expect(shown(["gemini", "claude", "parent"])).toEqual([
			"Subagents that only read and implementers in a worktree of their own use gemini; the others use parent.",
			"subagents: gemini to read or implement, parent for the rest",
		]);
		expect(shown(["claude", "gemini", "parent"])).toEqual([
			"Subagents that only read and implementers in a worktree of their own use claude; the others use parent.",
			"subagents: claude to read or implement, parent for the rest",
		]);
		expect(shown(["gemini", "claude"])[0]).toBe("Subagents that only read and implementers in a worktree of their own use gemini; the others are refused.");
		expect(shown(["parent", "gemini"], { "openai-codex": false, agy: false })).toEqual(["No backend is available: subagents are refused.", expect.stringContaining("subagents: no backend (parent: ")]);
		expect(shown(["claude", "parent"], { "openai-codex": false })[1]).toBe("subagents: claude to read or implement, no backend for the rest");
	});

	it("explains a policy without a list", () => {
		expect(backendsReport(backendsView({ policy: policyWith(undefined), policyDigest: "d" }))).toStartWith("No firstAvailable list");
	});

	it("leaves out a list that no rule gives this session's model", () => {
		const local = parentBinding({ provider: "desktop-vllm", id: "glm" }, "high");
		expect(backendsReport(backendsView({ policy, policyDigest: "d", parent: local, served: UP }))).toStartWith("No firstAvailable list");
	});
});

describe("viewChanges", () => {
	it("announces a backend going down and coming back, once each", () => {
		expect(viewChanges(undefined, view(UP))).toBeUndefined();
		expect(viewChanges(undefined, view(DOWN))).toEqual({
			text: "Backend local is unavailable: cannot reach desktop-vllm. Subagents use parent.", level: "warning",
		});
		expect(viewChanges(view(UP), view(DOWN))?.level).toBe("warning");
		expect(viewChanges(view(DOWN), view(DOWN))).toBeUndefined();
		expect(viewChanges(view(DOWN), view(UP))).toEqual({ text: "Backend local is available again. Subagents use local.", level: "info" });
	});

	it("does not announce a CLI backend that was never set up here, but does one that went down", () => {
		const listed = policyWith(["local", "claude"], { claude: { model: "claude/opus" } });
		const seen = (signedIn: boolean, over: Partial<SubagentRoutingSnapshot> = {}, outages: BackendObservation["outages"] = {}) =>
			backendsView({ policy: listed, policyDigest: "d", parent: parentBinding({ provider: "openai-codex", id: "gpt" }, "high"), served: UP, cliRefusals: { agy: null, claude: null }, backends: { logins: { claude: signedIn }, outages, session: NO_SESSION_BACKENDS }, ...over });
		expect(viewChanges(undefined, seen(false))).toBeUndefined();
		expect(viewChanges(undefined, seen(true, { cliRefusals: undefined }))).toBeUndefined();
		expect(backendsReport(seen(false))).toContain("✗ claude  claude is not installed or not signed in");
		const out = seen(true, {}, { claude: { reason: "login refused", until: Date.now() + 60_000 } });
		expect(viewChanges(undefined, out)?.text).toStartWith("Backend claude is unavailable: login refused, back ");
		expect(viewChanges(seen(true), seen(false))?.text).toStartWith("Backend claude is unavailable: claude is not installed");
	});

	it("does not announce what the user switched themselves", () => {
		const off = view(UP, { first: null, off: ["local"] });
		expect(viewChanges(view(UP), off)).toBeUndefined();
		expect(viewChanges(off, view(UP))).toBeUndefined();
	});
});

describe("/backends", () => {
	it("parses each request and refuses what names no backend", () => {
		expect(parseBackendsRequest("", policy)).toEqual({ ok: true, value: { kind: "status" } });
		expect(parseBackendsRequest(" reset ", policy)).toEqual({ ok: true, value: { kind: "reset" } });
		expect(parseBackendsRequest("use  parent", policy)).toEqual({ ok: true, value: { kind: "use", entry: "parent" } });
		expect(parseBackendsRequest("off gemini", policy)).toEqual({ ok: false, error: "No backend 'gemini'. model-routing.json lists: local, parent" });
		for (const bad of ["use", "stop", "reset now", "use local parent"]) expect(parseBackendsRequest(bad, policy).ok).toBe(false);
	});

	it("keeps one consistent choice, which the environment variable carries unchanged", () => {
		const steps = [
			[{ kind: "off", entry: "local" }, { first: null, off: ["local"] }],
			[{ kind: "off", entry: "local" }, { first: null, off: ["local"] }],
			[{ kind: "use", entry: "local" }, { first: "local", off: [] }],
			[{ kind: "status" }, { first: "local", off: [] }],
			[{ kind: "off", entry: "local" }, { first: null, off: ["local"] }],
			[{ kind: "on", entry: "local" }, { first: null, off: [] }],
			[{ kind: "use", entry: "parent" }, { first: "parent", off: [] }],
			[{ kind: "reset" }, NO_SESSION_BACKENDS],
		] as const;
		let session: SessionBackends = NO_SESSION_BACKENDS;
		for (const [request, expected] of steps) {
			session = applyBackendsRequest(session, request);
			expect(session).toEqual(expected);
			expect(parseSessionBackends(serializeSessionBackends(session))).toEqual(expected);
		}
		expect(serializeSessionBackends(session)).toBeUndefined();
	});

	it("completes verbs and names", () => {
		expect(backendsCompletions(policy, "use ").map(({ value }) => value)).toEqual(["use local", "use parent"]);
		expect(backendsCompletions(policy, "re").map(({ value }) => value)).toEqual(["reset"]);
	});
});
