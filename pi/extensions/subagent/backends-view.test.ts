import { describe, expect, it } from "bun:test";
import { parseModelReference, type ModelReference } from "../model-routing/model-reference";
import { parseModelRoutingPolicy, type BackendObservation, type CliRefusals, type ServedModels } from "../model-routing/policy";
import { NO_SESSION_BACKENDS, parseSessionBackends, type SessionBackends } from "../model-routing/session-backends";
import { backendsReport, backendsStatusLine, backendsView, rowReach, viewChanges, type ViewedAgent } from "./backends-view";
import { parentBinding, type SubagentRoutingSnapshot } from "./model-routing";

const ref = (raw: string): ModelReference => {
	const parsed = parseModelReference(raw);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.value;
};
const policyWith = (firstAvailable: readonly string[], rules: readonly unknown[] = []) => {
	const parsed = parseModelRoutingPolicy({
		schemaVersion: 1,
		defaultClass: "cloud",
		modelClasses: { local: ["desktop-vllm/*"] },
		targets: { local: { served: "desktop-vllm", thinkingLevel: "max" }, claude: { model: "claude/opus", thinkingLevel: "high" }, list: { firstAvailable } },
		rules: [
			{ id: "all", when: { parentClass: "cloud" }, use: { kind: "named", target: "list" } },
			{ id: "desktop", when: { parentClass: "local" }, use: { kind: "named", target: "local" } },
			...rules,
		],
	});
	if (!parsed.ok) throw new Error(parsed.error.join("\n"));
	return parsed.value;
};
const UP: ServedModels = { "desktop-vllm": { ok: true, value: ref("desktop-vllm/glm") } };
const DOWN: ServedModels = { "desktop-vllm": { ok: false, error: "cannot reach desktop-vllm" } };

const FITS: CliRefusals = { agy: null, claude: null };
const UNFIT: CliRefusals = { agy: "it returns only an answer", claude: "it returns only an answer" };
const AGENTS: readonly ViewedAgent[] = [
	{ name: "scout", work: "explore", cliRefusals: UNFIT },
	{ name: "planner", work: "plan", cliRefusals: FITS },
	{ name: "code-implementer-agent", work: "implement", cliRefusals: FITS },
	{ name: "worker", work: "implement", cliRefusals: UNFIT },
	{ name: "code-reviewer", work: "review", cliRefusals: UNFIT },
	{ name: "comment-analyzer", work: "review", cliRefusals: UNFIT },
	{ name: "review-verifier-agent", work: "verify", cliRefusals: FITS },
];
const WORKER_RULE = { id: "worker", when: { parentClass: "cloud", agent: "worker" }, use: { kind: "parent" } };

type Case = Readonly<{ served?: ServedModels; choice?: object; logins?: Readonly<Record<string, boolean>>; outages?: BackendObservation["outages"]; agents?: readonly ViewedAgent[]; parent?: string; cli?: CliRefusals; listed?: readonly string[] }>;
const chosen = (choice: object): SessionBackends => {
	const session = parseSessionBackends(JSON.stringify({ off: [], everything: null, work: {}, agents: {}, ...choice }));
	expect(session).not.toBe(NO_SESSION_BACKENDS);
	return session;
};
const view = ({ served = UP, choice, logins = {}, outages = {}, agents = AGENTS, parent = "openai-codex/gpt", listed = ["local", "parent", "claude"], ...rest }: Case = {}) => {
	const snapshot: SubagentRoutingSnapshot = {
		policy: policyWith(listed, [WORKER_RULE]), policyDigest: "d", parent: parentBinding(ref(parent), "high"), served,
		cliRefusals: "cli" in rest ? rest.cli : FITS,
		backends: { logins: { "openai-codex": true, claude: true, "github-copilot": true, ...logins }, outages, session: choice ? chosen(choice) : NO_SESSION_BACKENDS },
	};
	return backendsView(snapshot, agents);
};
const only = (...backends: unknown[]) => ({ only: true, backends });
const first = (...backends: unknown[]) => ({ only: false, backends });
const GPT = { model: "github-copilot/gpt-6", thinkingLevel: "high" };

describe("the footer", () => {
	it("is silent while nothing is chosen and every subagent gets its usual backend", () => {
		expect(backendsStatusLine(view())).toBeUndefined();
		expect(backendsStatusLine(view({ parent: "desktop-vllm/glm" }))).toBeUndefined();
		// Unfit for claude, the reviewers get the next in the list, as always.
		expect(backendsStatusLine(view({ listed: ["claude", "parent"] }))).toBeUndefined();
	});

	it("names the backend in use, and why the usual one is not", () => {
		expect(backendsStatusLine(view({ served: DOWN }))).toBe("subagents: parent (local: cannot reach desktop-vllm)");
		expect(backendsStatusLine(view({ served: DOWN, logins: { "openai-codex": false } }))).toBe(
			"subagents: no backend · plan claude · implement claude · verify claude (local: cannot reach desktop-vllm)");
	});

	it("sums a choice up by kind of work, with models by their short name", () => {
		expect(backendsStatusLine(view({ choice: { everything: only("local") } }))).toBe("subagents: local");
		expect(backendsStatusLine(view({ choice: { everything: first("parent"), work: { review: first(GPT), verify: first("claude") } } }))).toBe("subagents: parent · review gpt-6 · verify claude");
		expect(backendsStatusLine(view({ choice: { off: ["local"] } }))).toBe("subagents: parent (local: switched off for this session)");
	});
});

describe("the report", () => {
	it("shows each row, what its agents get now, and every backend", () => {
		expect(backendsReport(view()).split("\n")).toEqual([
			"Subagents use local.",
			"",
			"  everything  local → parent → claude  now local (implement: parent)",
			"  explore     local → parent → claude  now local",
			"  plan        local → parent → claude  now local",
			"  implement   local → parent → claude  now local (worker: parent)",
			"  review      local → parent → claude  now local",
			"  verify      local → parent → claude  now local",
			"",
			"● local   desktop-vllm/glm:max",
			"● parent  openai-codex/gpt:high",
			"○ claude  claude/opus:high  for some of: plan, implement, verify; implementers only in a worktree of their own",
		]);
	});

	it("marks what the user set, says what an only leaves, and how to undo it", () => {
		const lines = backendsReport(view({ choice: { off: ["parent"], everything: only("local"), work: { implement: first("claude") }, agents: { scout: first(GPT) } } })).split("\n");
		expect(lines[0]).toBe("Subagents use local; explore: github-copilot/gpt-6; implement: claude.");
		expect(lines).toContain("* everything  only local                         now local (explore: github-copilot/gpt-6; implement: claude)");
		expect(lines).toContain("* implement   only claude → local                now claude (worker: local)");
		expect(lines).toContain("* scout       only github-copilot/gpt-6 → local  now github-copilot/gpt-6");
		expect(lines).toContain("✗ parent                switched off for this session");
		expect(lines).toContain("● github-copilot/gpt-6  github-copilot/gpt-6:high");
		expect(lines.at(-1)).toBe("Changed for this session (*); /backends reset undoes it.");
	});

	it("shows a row for an agent this session does not have, so that it can be undone", () => {
		expect(backendsReport(view({ choice: { agents: { elsewhere: only("local") } } }))).toContain("* elsewhere   only local               now no agent of this session");
	});

	it("shows a backend whose model is switched off as off", () => {
		const report = backendsReport(view({ choice: { off: ["openai-codex/gpt"] } }));
		expect(report).toContain("✗ parent  switched off for this session, as openai-codex/gpt");
		expect(report).toContain("  explore     local → claude ");
	});

	it("says when nothing is left", () => {
		const none = view({ served: DOWN, choice: { everything: only("local") } });
		expect(backendsStatusLine(none)).toBe("subagents: no backend (local: cannot reach desktop-vllm)");
		expect(backendsReport(none)).toStartWith("No backend is available: subagents are refused.");
		expect(backendsReport(view({ choice: { off: ["local", "parent", "claude"] } }))).toContain("now no backend");
	});

	it("shows a session whose subagents have one fixed route, and that it can be changed", () => {
		const fixed = backendsReport(view({ parent: "desktop-vllm/glm" }));
		expect(fixed).toContain("  everything  local  now local\n");
		expect(fixed).toContain("○ claude  claude/opus:high");
		expect(backendsReport(view({ parent: "desktop-vllm/glm", choice: { everything: first("claude") } }))).toContain("* everything  claude → local");
	});

	it("does without agents when none can be read", () => {
		expect(backendsReport(view({ agents: [] }))).toContain("○ claude  claude/opus:high  for no agent here");
		expect(backendsReport(view({ agents: [] }))).toContain("review      local → parent → claude  now no agent does this");
	});
});

describe("what cannot be chosen for a row", () => {
	const rowOf = (name: string, seen = view()) => {
		const row = seen.rows.find(({ row: candidate }) => candidate.kind === "work" && candidate.work === name);
		if (row === undefined) throw new Error(name);
		return row;
	};
	it("is a CLI backend that can do nothing of it, with the reason", () => {
		expect(rowReach(rowOf("review"), "claude")).toEqual({ kind: "none", reason: "it returns only an answer" });
		// One of the two implementers can, so the row can be set; the other goes on to the next backend.
		expect(rowReach(rowOf("implement"), "claude")).toEqual({ kind: "some", able: 1, of: 2 });
		expect(rowReach(rowOf("plan"), "claude")).toEqual({ kind: "all" });
		expect(rowReach(rowOf("review"), "openai-codex")).toEqual({ kind: "all" });
		expect(rowReach(rowOf("review"), undefined)).toEqual({ kind: "all" });
		expect(rowReach(rowOf("review", view({ agents: [] })), "claude")).toEqual({ kind: "all" });
		expect(rowReach(rowOf("review", view({ agents: AGENTS.map((agent) => ({ ...agent, cliRefusals: undefined })) })), "claude")).toEqual({ kind: "none", reason: "Loom, which runs it, is not loaded" });
	});
});

describe("viewChanges", () => {
	it("announces a backend going down and coming back, once each", () => {
		const [up, down] = [view(), view({ served: DOWN })];
		expect(viewChanges(undefined, up)).toBeUndefined();
		expect(viewChanges(undefined, down)).toEqual({ text: "Backend local is unavailable: cannot reach desktop-vllm. Subagents use parent.", level: "warning" });
		expect(viewChanges(up, down)?.level).toBe("warning");
		expect(viewChanges(down, down)).toBeUndefined();
		expect(viewChanges(down, up)).toEqual({ text: "Backend local is available again. Subagents use local.", level: "info" });
	});

	it("does not announce a CLI backend that was never set up here, but does one that went down", () => {
		expect(viewChanges(undefined, view({ logins: { claude: false } }))).toBeUndefined();
		expect(viewChanges(undefined, view({ cli: undefined }))).toBeUndefined();
		const out = view({ outages: { claude: { reason: "login refused", until: Date.now() + 60_000 } } });
		expect(viewChanges(undefined, out)?.text).toStartWith("Backend claude is unavailable: login refused, back ");
		expect(viewChanges(view(), view({ logins: { claude: false } }))?.text).toStartWith("Backend claude is unavailable: claude is not installed");
	});

	it("does not announce what the user switched themselves, or a backend no subagent would try", () => {
		const off = view({ choice: { off: ["local"] } });
		expect(viewChanges(view(), off)).toBeUndefined();
		expect(viewChanges(off, view())).toBeUndefined();
		expect(viewChanges(view({ choice: { everything: only("parent") } }), view({ served: DOWN, choice: { everything: only("parent") } }))).toBeUndefined();
	});
});
