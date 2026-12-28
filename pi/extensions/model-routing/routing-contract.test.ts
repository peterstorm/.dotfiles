/**
 * The routing decisions this launcher and Loom must both make. Loom keeps its
 * own resolver and runs the same cases (`engine/tests/fixtures/routing-contract.json`
 * in the Loom repository): change both copies together.
 */
import { describe, expect, it } from "bun:test";
import contract from "./routing-contract.json";
import { parseModelReference, type ModelReference } from "./model-reference";
import { isWorkKind, NO_SESSION_BACKENDS, parseSessionBackends, serializeSessionBackends, type SessionBackends } from "./session-backends";
import {
	cliRefusalsBy,
	parseModelRoutingPolicy,
	resolveModelRoute,
	type BackendOutage,
	type CliRefusals,
	type ModelRoutingPolicy,
	type ServedModels,
} from "./policy";

const ref = (raw: string): ModelReference => {
	const parsed = parseModelReference(raw);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.value;
};

const policyOf = (raw: unknown): ModelRoutingPolicy => {
	const parsed = parseModelRoutingPolicy(raw);
	if (!parsed.ok) throw new Error(parsed.error.join("\n"));
	return parsed.value;
};

/** What each provider serves in a case: a model id, or null for a server that does not answer. */
const servedModels = (served: Readonly<Record<string, string | null>>): ServedModels =>
	Object.fromEntries(Object.entries(served).map(([provider, id]) => [
		provider,
		id === null ? { ok: false as const, error: "down" } : { ok: true as const, value: ref(`${provider}/${id}`) },
	]));

/** A JSON import types a key only some cases hold as possibly undefined; the file itself holds none. */
const present = <T>(record: Readonly<Record<string, T | undefined>>): Readonly<Record<string, T>> =>
	Object.fromEntries(Object.entries(record).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])));

const request = (parent: string, agent: string, profile: string, work: string) => {
	if (!isWorkKind(work)) throw new Error(`no kind of work: ${work}`);
	return { parent: { model: ref(parent), thinkingLevel: "high" as const }, workload: "subagent", profile, agent, work };
};

/** A case's choice as it stands in the session variable, which this side writes too; null is none made. */
const sessionOf = (choice: object | null): SessionBackends => {
	if (choice === null) return NO_SESSION_BACKENDS;
	const session = parseSessionBackends(JSON.stringify(choice));
	expect(JSON.parse(serializeSessionBackends(session))).toEqual(choice);
	return session;
};

describe("the routing contract shared with Loom", () => {
	const policy = policyOf(contract.policy);

	it.each(contract.cases)("$name", ({ parent, agent, profile, work, route }) => {
		const routed = resolveModelRoute(policy, { ...request(parent, agent, profile, work), cliRefusals: cliRefusalsBy(() => null), served: servedModels(contract.served) }, "contract");
		if (!routed.ok) throw new Error(JSON.stringify(routed.error));
		const model = routed.value.effective?.model;
		expect(`${model?.provider}/${model?.id}`).toBe(route);
	});

	describe("firstAvailable", () => {
		const fallback = policyOf(contract.fallback.policy);

		it.each(contract.fallback.cases)("$name", ({ parent, agent, profile, work, cliRefusal, served, logins, outages, session, route, skipped }) => {
			const routed = resolveModelRoute(fallback, {
				...request(parent, agent, profile, work),
				// Loom routes only the work it issues, which either program can do or neither.
				cliRefusals: cliRefusalsBy(() => cliRefusal),
				served: servedModels(served),
				backends: { logins: present<boolean>(logins), outages: present<BackendOutage>(outages), session: sessionOf(session) },
			}, "contract");
			const model = routed.ok ? routed.value.effective?.model : undefined;
			expect(routed.ok
				? { route: `${model?.provider}/${model?.id}` }
				: { skipped: routed.error.kind === "no-backend-available" ? routed.error.skipped.map(({ entry }) => entry) : routed.error.kind },
			).toEqual(route === undefined ? { skipped } : { route });
		});

		it("passes over only the CLI backend that cannot do the work", () => {
			const chosen = (cliRefusals: CliRefusals) => {
				const routed = resolveModelRoute(fallback, {
					...request("openai-codex/gpt", "security-verifier-agent", "refutation", "verify"), cliRefusals, served: servedModels({ "desktop-vllm": "served-now" }),
					backends: { logins: { "openai-codex": true, claude: true, agy: true }, outages: {}, session: NO_SESSION_BACKENDS },
				}, "contract");
				return routed.ok ? routed.value.effective?.model.provider : routed.error.kind;
			};
			expect(chosen({ agy: null, claude: null })).toBe("claude");
			expect(chosen({ agy: null, claude: "it writes" })).toBe("agy");
			expect(chosen({ agy: "it writes", claude: null })).toBe("claude");
		});

		it.each(contract.invalidTargets)("refuses $name", ({ targets }) => {
			expect(parseModelRoutingPolicy({ ...contract.fallback.policy, targets, rules: [] }).ok).toBe(false);
		});

		it.each(contract.validPolicies)("takes a policy with $name", ({ policy }) => {
			expect(parseModelRoutingPolicy(policy)).toMatchObject({ ok: true });
		});

		it.each(contract.invalidPolicies)("refuses a policy with $name", ({ policy }) => {
			expect(parseModelRoutingPolicy(policy).ok).toBe(false);
		});

		it("lets a target be named parent while no list gives that word a meaning", () => {
			const targets = { parent: { model: "a/b", thinkingLevel: "high" } };
			expect(parseModelRoutingPolicy({ ...contract.fallback.policy, targets, rules: [] }).ok).toBe(true);
		});
	});
});
