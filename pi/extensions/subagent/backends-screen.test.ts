import { describe, expect, it } from "bun:test";
import { parseModelReference } from "../model-routing/model-reference";
import { parseModelRoutingPolicy } from "../model-routing/policy";
import { NO_SESSION_BACKENDS, serializeSessionBackends, type SessionBackends } from "../model-routing/session-backends";
import { applyChoiceRequest, isPresetRequest, type BackendsRequest, type BackendsVocabulary } from "./backends-command";
import { runBackendsScreen, type Menu } from "./backends-screen";
import { backendsView, type ViewedAgent } from "./backends-view";
import { parentBinding } from "./model-routing";

const parsed = parseModelRoutingPolicy({
	schemaVersion: 1,
	defaultClass: "cloud",
	modelClasses: { local: ["desktop-vllm/*"] },
	targets: { local: { model: "llama/qwen", thinkingLevel: "high" }, claude: { model: "claude/opus", thinkingLevel: "high" }, list: { firstAvailable: ["local", "parent", "claude"] } },
	rules: [{ id: "all", when: { parentClass: "cloud" }, use: { kind: "named", target: "list" } }],
});
if (!parsed.ok) throw new Error(parsed.error.join("\n"));
const parent = parseModelReference("openai-codex/gpt");
if (!parent.ok) throw new Error(parent.error);
const AGENTS: readonly ViewedAgent[] = [
	{ name: "code-reviewer", work: "review", cliRefusals: { agy: null, claude: "it returns only an answer" } },
	{ name: "code-implementer-agent", work: "implement", cliRefusals: { agy: null, claude: null } },
];

/** Plays a user who takes these steps: the item whose label starts so, or `null` for going back; typing a name when asked for one. */
async function play(steps: readonly (string | null)[], names: readonly string[] = [], presets: readonly string[] = ["night"], start: SessionBackends = NO_SESSION_BACKENDS) {
	const left = [...steps], typed = [...names];
	const applied: BackendsRequest[] = [], refused: string[] = [], shown: Menu<unknown>[] = [];
	let session = start;
	if (!parsed.ok || !parent.ok) throw new Error("fixture");
	const { value: policy } = parsed;
	const vocabulary: BackendsVocabulary = { policy, agents: AGENTS.map(({ name }) => name), models: [{ provider: "github-copilot", id: "gpt-6" }, { provider: "ollama", id: "qwen3:30b" }], presets: { ok: true, value: presets } };
	await runBackendsScreen({
		look: async () => ({
			vocabulary,
			view: backendsView({
				policy, policyDigest: "d", parent: parentBinding(parent.value, "high"), served: {}, cliRefusals: { agy: null, claude: null },
				backends: { logins: { llama: true, "openai-codex": true, claude: true }, outages: {}, session },
			}, AGENTS),
		}),
		choose: async (menu) => {
			shown.push(menu);
			const step = left.shift();
			if (step === undefined || step === null) return undefined;
			const item = menu.items.find(({ label }) => label.replace(/^[* ] /u, "").startsWith(step));
			if (item === undefined) throw new Error(`no '${step}' in ${menu.title}: ${menu.items.map(({ label }) => label).join(", ")}`);
			return item.value ?? undefined;
		},
		askPresetName: async () => typed.shift(),
		apply: async (request) => {
			applied.push(request);
			if (request.kind !== "status" && !isPresetRequest(request)) session = applyChoiceRequest(session, request);
		},
		refuse: (reason) => { refused.push(reason); },
	});
	expect(left).toEqual([]);
	return { session: JSON.parse(serializeSessionBackends(session)), applied, refused, shown };
}
const NONE = { off: [], everything: null, work: {}, agents: {} };

describe("the /backends screen", () => {
	it("gives a model whose id has a level-like end the level chosen", async () => {
		const { session, refused } = await play(["review", "another model", "ollama/qwen3:30b", "max", "ollama/qwen3:30b first"]);
		expect(refused).toEqual([]);
		expect(session.work.review.backends).toEqual([{ model: "ollama/qwen3:30b", thinkingLevel: "max" }]);
	});

	it("says of one agent what an only of a row below leaves it", async () => {
		const { shown } = await play(["everything", "only local", "one agent", "code-reviewer"]);
		expect(shown.at(-2)?.title).toBe("Backends for code-reviewer: only local");
	});

	it("sets a row, comes back to it, and shows the change", async () => {
		const { session, shown } = await play(["implement", "claude first", null]);
		expect(session).toEqual({ ...NONE, work: { implement: { only: false, backends: ["claude"] } } });
		const last = shown.at(-1);
		expect(last?.items[last.selected]).toMatchObject({ label: "* implement", description: "claude → local → parent   now claude" });
	});

	it("limits every subagent to one backend, and undoes it", async () => {
		expect((await play(["everything", "only local"])).session).toEqual({ ...NONE, everything: { only: true, backends: ["local"] } });
		expect((await play(["everything", "only local", "everything", "clear"])).session).toEqual(NONE);
		expect((await play(["everything", "only local", "reset"])).session).toEqual(NONE);
	});

	it("shows a backend that cannot do a row's work with the reason, and lets nobody choose it", async () => {
		const { shown, applied } = await play(["review", "claude first"]);
		expect(shown[1]?.items.filter(({ value }) => value === null)).toEqual([
			{ label: "claude first", description: "cannot do this yet: it returns only an answer", value: null },
			{ label: "only claude", description: "cannot do this yet: it returns only an answer", value: null },
		]);
		expect(applied).toEqual([]);
	});

	it("says how many of a row's agents a backend can do, when it is not all", async () => {
		const { shown } = await play(["everything", null]);
		expect(shown[1]?.items.filter(({ label }) => label.endsWith("claude") || label === "claude first").map(({ description }) => description)).toEqual([
			"then the ones below; can do 1 of these 2 agents; implementers only in a worktree of their own",
			"or refuse; can do 1 of these 2 agents; implementers only in a worktree of their own",
		]);
	});

	it("lets a model be switched on again that is in no row any more", async () => {
		const off = "github-copilot/gpt-6";
		const { session } = await play(["on and off", off], [], [], { ...NO_SESSION_BACKENDS, off: [off] });
		expect(session).toEqual(NONE);
	});

	it("takes any model Pi is signed in to, with a level and a place", async () => {
		const { session, shown } = await play(["review", "another model", "github-copilot/gpt-6", "xhigh", "github-copilot/gpt-6 first", "review"]);
		expect(session).toEqual({ ...NONE, work: { review: { only: false, backends: [{ model: "github-copilot/gpt-6", thinkingLevel: "xhigh" }] } } });
		const levels = shown[3];
		expect(levels?.items[levels.selected]?.label).toBe("high");
		// Once chosen it is offered for every row, beside the named ones.
		expect(shown.at(-2)?.items.map(({ label }) => label)).toContain("only github-copilot/gpt-6");
	});

	it("sets one agent, which then has a row of its own", async () => {
		const { session, shown } = await play(["one agent", "code-reviewer", "only parent"]);
		expect(session).toEqual({ ...NONE, agents: { "code-reviewer": { only: true, backends: ["parent"] } } });
		expect(shown.at(-1)?.items.map(({ label }) => label)).toContain("* code-reviewer");
	});

	it("switches a backend off and on", async () => {
		expect((await play(["on and off", "local"])).session).toEqual({ ...NONE, off: ["local"] });
		expect((await play(["on and off", "local", "on and off", "local"])).session).toEqual(NONE);
	});

	it("saves, loads and forgets presets, and refuses a bad name", async () => {
		const chosen: SessionBackends = { ...NO_SESSION_BACKENDS, off: ["local"] };
		expect((await play(["presets", "save as", "presets", "load night", "presets", "forget night"], ["late"], ["night"], chosen)).applied).toEqual([
			{ kind: "save", preset: "late" }, { kind: "load", preset: "night" }, { kind: "forget", preset: "night" },
		]);
		const bad = await play(["presets", "save as"], ["a b"], [], chosen);
		expect([bad.applied, bad.refused.length]).toEqual([[], 1]);
		expect((await play(["presets", "save as"])).applied).toEqual([]);
	});

	it("changes nothing when the user goes back from any menu", async () => {
		for (const steps of [[null], ["review", null], ["one agent", null], ["one agent", "code-reviewer", null], ["review", "another model", null], ["review", "another model", "github", null], ["review", "another model", "github", "high", null], ["on and off", null], ["presets", null]]) {
			expect((await play([...steps, null].slice(0, steps[0] === null ? 1 : undefined))).applied).toEqual([]);
		}
	});
});
