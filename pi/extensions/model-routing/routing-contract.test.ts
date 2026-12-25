/**
 * The routing decisions this launcher and Loom must both make. Loom keeps its
 * own resolver and runs the same cases (`engine/tests/fixtures/routing-contract.json`
 * in the Loom repository): change both copies together.
 */
import { describe, expect, it } from "bun:test";
import contract from "./routing-contract.json";
import { parseModelReference, parseModelRoutingPolicy, resolveModelRoute, type ModelReference } from "./policy";

const ref = (raw: string): ModelReference => {
	const parsed = parseModelReference(raw);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.value;
};

describe("the routing contract shared with Loom", () => {
	const policy = parseModelRoutingPolicy(contract.policy);
	if (!policy.ok) throw new Error(policy.error.join("\n"));
	const served = { "desktop-vllm": { ok: true as const, value: ref(`desktop-vllm/${contract.served["desktop-vllm"]}`) } };

	it.each(contract.cases)("$name", ({ parent, agent, profile, route }) => {
		const routed = resolveModelRoute(
			policy.value,
			{ parent: { model: ref(parent), thinkingLevel: "high" }, workload: "subagent", profile, agent, served },
			"contract",
		);
		if (!routed.ok) throw new Error(JSON.stringify(routed.error));
		const model = routed.value.effective?.model;
		expect(`${model?.provider}/${model?.id}`).toBe(route);
	});
});
