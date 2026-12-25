/**
 * The routing decisions this launcher and Loom must both make. Loom keeps its
 * own resolver and runs the same cases (`engine/tests/fixtures/routing-contract.json`
 * in the Loom repository): change both copies together.
 */
import { describe, expect, it } from "bun:test";
import contract from "./routing-contract.json";
import {
	parseModelReference,
	parseModelRoutingPolicy,
	resolveModelRoute,
	type BackendOutage,
	type ModelReference,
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

const request = (parent: string, agent: string, profile: string) =>
	({ parent: { model: ref(parent), thinkingLevel: "high" as const }, workload: "subagent", profile, agent });

describe("the routing contract shared with Loom", () => {
	const policy = policyOf(contract.policy);

	it.each(contract.cases)("$name", ({ parent, agent, profile, route }) => {
		const routed = resolveModelRoute(policy, { ...request(parent, agent, profile), cliRefusal: null, served: servedModels(contract.served) }, "contract");
		if (!routed.ok) throw new Error(JSON.stringify(routed.error));
		const model = routed.value.effective?.model;
		expect(`${model?.provider}/${model?.id}`).toBe(route);
	});

	describe("firstAvailable", () => {
		const fallback = policyOf(contract.fallback.policy);

		it.each(contract.fallback.cases)("$name", ({ parent, agent, profile, cliRefusal, served, logins, outages, session, route, skipped }) => {
			const routed = resolveModelRoute(fallback, {
				...request(parent, agent, profile),
				cliRefusal,
				served: servedModels(served),
				backends: { logins: present<boolean>(logins), outages: present<BackendOutage>(outages), session },
			}, "contract");
			const model = routed.ok ? routed.value.effective?.model : undefined;
			expect(routed.ok
				? { route: `${model?.provider}/${model?.id}` }
				: { skipped: routed.error.kind === "no-backend-available" ? routed.error.skipped.map(({ entry }) => entry) : routed.error.kind },
			).toEqual(route === undefined ? { skipped } : { route });
		});

		it.each(contract.invalidTargets)("refuses $name", ({ targets }) => {
			expect(parseModelRoutingPolicy({ ...contract.fallback.policy, targets, rules: [] }).ok).toBe(false);
		});

		it("lets a target be named parent while no list gives that word a meaning", () => {
			const targets = { parent: { model: "a/b", thinkingLevel: "high" } };
			expect(parseModelRoutingPolicy({ ...contract.fallback.policy, targets, rules: [] }).ok).toBe(true);
		});
	});
});
