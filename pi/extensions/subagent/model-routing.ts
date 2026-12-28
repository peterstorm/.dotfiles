import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { AgentConfig } from "./agents.js";
import { formatModelBinding, parseModelReference, type ModelBinding } from "../model-routing/model-reference.js";
import {
	providersToObserve,
	resolveModelRoute,
	routingErrorMessage,
	type BackendChoice,
	type BackendObservation,
	type BackendOutage,
	type CliRefusals,
	type ModelRoutingPolicy,
	type ServedModels,
	type Result,
	type RoutingDecision,
	type RoutingRequest,
} from "../model-routing/policy.js";
import type { ChosenBackend, SessionBackends } from "../model-routing/session-backends.js";
import { probeServedModels, type ServedModelSource } from "../model-routing/served.js";

export type SubagentRoutingSnapshot = Readonly<{
	policy: ModelRoutingPolicy;
	policyDigest: string;
	parent?: ModelBinding;
	/** provider -> the model it serves or why that is unknown, probed once per tool call (model-routing/served.ts). */
	served?: ServedModels;
	/** What was observed about backends, with the user's choice, once per tool call (model-routing/backends.ts). */
	backends?: BackendObservation;
	/** Which CLI backends can do the work (`RoutingRequest.cliRefusals`): the session's answer, then each task's own. */
	cliRefusals?: CliRefusals;
	/** The backend one task was asked to run on (`RoutingRequest.asked`). */
	asked?: ChosenBackend;
}>;

export type RoutingAudit = Readonly<{
	decision: "declared" | "override";
	declared?: string;
	effective?: string;
	parentClass?: string;
	ruleId?: string;
	policyDigest: string;
	/** Which entry of a `firstAvailable` list took the launch, and the ones passed over. */
	backend?: BackendChoice;
}>;

export type ResolvedSubagentRoute = Readonly<{
	decision: RoutingDecision;
	args: readonly string[];
	audit: RoutingAudit;
}>;

/**
 * The one routing snapshot for a subagent tool call: observes every backend the session could use,
 * and those `asked` for by a task, once, so every task in a parallel batch or chain gets the same
 * answer even if the primary switches mid-call.
 */
export async function buildRoutingSnapshot(
	loaded: Readonly<{ policy: ModelRoutingPolicy; digest: string }>,
	parent: ModelBinding | undefined,
	source: ServedModelSource,
	choice: Readonly<{ session: SessionBackends; asked: readonly ChosenBackend[] }>,
	observe: (logins: readonly string[]) => BackendObservation,
): Promise<SubagentRoutingSnapshot> {
	const providers = providersToObserve(loaded.policy, parent, choice.session, choice.asked);
	const served = providers.served.length > 0 ? await probeServedModels(providers.served, source) : undefined;
	return Object.freeze({
		policy: loaded.policy,
		policyDigest: loaded.digest,
		...(parent ? { parent } : {}),
		...(served ? { served } : {}),
		backends: observe(providers.logins),
	});
}

/** The snapshot with `outages` for the ones it was taken with, some of which may have ended since, and without what already `failed` this task. */
export function withOutages(
	snapshot: SubagentRoutingSnapshot,
	outages: Readonly<Record<string, BackendOutage>>,
	failed: Readonly<Record<string, string>> = {},
): SubagentRoutingSnapshot {
	if (snapshot.backends === undefined) return snapshot;
	return Object.freeze({ ...snapshot, backends: Object.freeze({ ...snapshot.backends, outages, failed }) });
}

export function parentBinding(
	model: Readonly<{ provider: string; id: string }> | undefined,
	thinkingLevel: ModelThinkingLevel | undefined,
): ModelBinding | undefined {
	if (!model) return undefined;
	const parsed = parseModelReference(`${model.provider}/${model.id}`);
	// The name is cut at its first slash, so a provider with one in it would be another.
	if (!parsed.ok || parsed.value.provider !== model.provider) return undefined;
	return Object.freeze({
		model: parsed.value,
		...(thinkingLevel ? { thinkingLevel } : {}),
	});
}

export function bindingArguments(binding: ModelBinding | undefined): readonly string[] {
	if (!binding) return [];
	return Object.freeze([
		"--model",
		`${binding.model.provider}/${binding.model.id}`,
		...(binding.thinkingLevel ? ["--thinking", binding.thinkingLevel] : []),
	]);
}

/** What is routed for `agent` under `snapshot`. */
export const routingRequest = (
	{ parent, served, backends, cliRefusals, asked }: SubagentRoutingSnapshot,
	agent: Partial<Pick<AgentConfig, "name" | "modelProfile" | "work">>,
): RoutingRequest => ({
	parent,
	workload: "subagent",
	profile: agent.modelProfile,
	agent: agent.name,
	work: agent.work,
	asked,
	served,
	backends,
	cliRefusals,
});

export function resolveSubagentRoute(
	snapshot: SubagentRoutingSnapshot,
	agent: Pick<AgentConfig, "name" | "model" | "modelProfile" | "work">,
): Result<ResolvedSubagentRoute, string> {
	// Agent model declarations are Pi CLI expressions, not policy model bindings.
	// Keep them opaque so bare aliases and model IDs containing ':' retain Pi's
	// catalog-aware resolution semantics. Local/named overrides are exact policy
	// bindings and never depend on parsing the declaration.
	const routed = resolveModelRoute(snapshot.policy, routingRequest(snapshot, agent), snapshot.policyDigest);
	if (!routed.ok) return { ok: false, error: routingErrorMessage(routed.error) };
	const decision = routed.value;
	const usesDeclaration = decision.kind === "declared";
	const args = usesDeclaration
		? Object.freeze(agent.model ? ["--model", agent.model] : [])
		: bindingArguments(decision.effective);
	const effective = usesDeclaration
		? agent.model
		: decision.effective
			? formatModelBinding(decision.effective)
			: undefined;
	return {
		ok: true,
		value: Object.freeze({
			decision,
			args,
			audit: Object.freeze({
				decision: decision.kind,
				declared: agent.model,
				effective,
				parentClass: decision.parentClass,
				ruleId: decision.ruleId,
				policyDigest: decision.policyDigest,
				...(decision.kind === "override" && decision.backend ? { backend: decision.backend } : {}),
			}),
		}),
	};
}
