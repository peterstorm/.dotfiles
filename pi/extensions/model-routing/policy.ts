import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const MODEL_PATTERN = /^[^/\s]+\/(?:\*|[^\s*]+)$/;
const MODEL_REFERENCE = /^[^/\s]+\/[^\s*]+$/;
const PROVIDER = /^[^/\s*]+$/;

export type Result<T, E> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{ ok: false; error: E }>;

const MODEL_REFERENCE_BRAND: unique symbol = Symbol("ModelReference");

export type ModelReference = Readonly<{
	provider: string;
	id: string;
	readonly [MODEL_REFERENCE_BRAND]: true;
}>;

export type ModelBinding = Readonly<{
	model: ModelReference;
	thinkingLevel?: ModelThinkingLevel;
}>;

/** A fixed model: always this provider/id. */
export type ExactTarget = Readonly<{
	kind: "exact";
	model: ModelReference;
	thinkingLevel?: ModelThinkingLevel;
}>;

/**
 * Whatever model `provider` serves right now. The policy cannot know that; the
 * shell probes the provider once per routing snapshot and passes the answer in
 * `RoutingRequest.served`. Without a pinned thinking level the parent's carries over.
 */
export type ServedTarget = Readonly<{
	kind: "served";
	provider: string;
	thinkingLevel?: ModelThinkingLevel;
}>;

export type SingleTarget = ExactTarget | ServedTarget;

/** The `firstAvailable` entry that means the parent session's own model; no target may take its name. */
export const PARENT_ENTRY = "parent";

/** One backend of a `firstAvailable` list: the name the policy gives it, and what it stands for. */
export type BackendEntry = Readonly<{ name: string; use: Readonly<{ kind: "parent" }> | SingleTarget }>;

/** Backends to try in order: the first one that is available takes the launch. */
export type FirstAvailableTarget = Readonly<{
	kind: "first-available";
	entries: readonly [BackendEntry, ...BackendEntry[]];
}>;

export type PolicyTarget = SingleTarget | FirstAvailableTarget;

/** Why a provider is being skipped, and the instant (epoch milliseconds) it is tried again. */
export type BackendOutage = Readonly<{ reason: string; until: number }>;

/** The operator's choice for this session, by entry name: the one to try first, and the ones to leave out. */
export type SessionBackends = Readonly<{ first: string | null; off: readonly string[] }>;

/**
 * What the shell observed about backends (backends.ts). A provider missing from
 * `logins` was not checked, and is not used. Loom reads the same facts from the
 * same places, so both pick the same backend (Loom's ADR-0180).
 */
export type BackendObservation = Readonly<{
	logins: Readonly<Record<string, boolean>>;
	outages: Readonly<Record<string, BackendOutage>>;
	session: SessionBackends;
	/** Providers that already failed the task being routed, and how: the launcher's own record of one task, which nothing observes. */
	failed?: Readonly<Record<string, string>>;
}>;

export const NO_SESSION_BACKENDS: SessionBackends = Object.freeze({ first: null, off: Object.freeze([]) });

/** Nothing observed: no login proven, no outage known, no session choice. */
export const NO_BACKEND_OBSERVATION: BackendObservation = Object.freeze({
	logins: Object.freeze({}),
	outages: Object.freeze({}),
	session: NO_SESSION_BACKENDS,
});

/** A backend a `firstAvailable` list passed over, and why. */
export type SkippedBackend = Readonly<{ entry: string; reason: string }>;

/** Which entry of a `firstAvailable` list took a launch, and the ones passed over before it. */
export type BackendChoice = Readonly<{ entry: string; skipped: readonly SkippedBackend[] }>;

/**
 * Programs that do a whole task themselves instead of serving a model to Pi. Loom runs them, and names
 * the same two (its `core/cli-backend.ts`). As a provider in a target, each means that program.
 */
const CLI_BACKENDS = ["agy", "claude"] as const;
export type CliBackend = (typeof CLI_BACKENDS)[number];

export const isCliBackend = (provider: string): provider is CliBackend => CLI_BACKENDS.some((backend) => backend === provider);

export type RuleSelector = Readonly<{
	parentClass?: string;
	parentModel?: string;
	workload?: string;
	profile?: string;
	agent?: string;
}>;

export type RuleTarget =
	| Readonly<{ kind: "declared" }>
	| Readonly<{ kind: "parent" }>
	| Readonly<{ kind: "named"; target: string }>;

export type RoutingRule = Readonly<{
	id: string;
	when: RuleSelector;
	use: RuleTarget;
	specificity: number;
}>;

export type ModelRoutingPolicy = Readonly<{
	schemaVersion: 1;
	defaultClass: string;
	modelClasses: Readonly<Record<string, readonly string[]>>;
	targets: Readonly<Record<string, PolicyTarget>>;
	rules: readonly RoutingRule[];
}>;

export type PolicyParseResult = Result<ModelRoutingPolicy, readonly string[]>;

export type RoutingRequest = Readonly<{
	parent?: ModelBinding;
	declared?: ModelBinding;
	workload: string;
	profile?: string;
	agent?: string;
	/** What the shell probed for each provider in servedProviders(policy, parent). */
	served?: ServedModels;
	/** What the shell observed for `firstAvailable` lists. Absent is nothing observed: no login is proven. */
	backends?: BackendObservation;
	/** Why each CLI backend cannot do this work, null where it can. Absent is no Loom to run them. */
	cliRefusals?: CliRefusals;
}>;

export type CliRefusals = Readonly<Record<CliBackend, string | null>>;

/** What `refusal` says of each CLI backend. */
export const cliRefusalsBy = (refusal: (backend: CliBackend) => string | null): CliRefusals =>
	Object.freeze({ agy: refusal("agy"), claude: refusal("claude") });

/**
 * provider -> the model it serves now, or why that could not be determined.
 * One entry per probed provider, so a provider cannot be both served and failed.
 */
export type ServedModels = Readonly<Record<string, Result<ModelReference, string>>>;

type RoutingDecisionBase = Readonly<{
	declared?: ModelBinding;
	parentClass?: string;
	ruleId?: string;
	policyDigest: string;
}>;

export type RoutingDecision =
	| Readonly<RoutingDecisionBase & { kind: "declared"; effective?: ModelBinding }>
	| Readonly<RoutingDecisionBase & { kind: "override"; effective: ModelBinding; backend?: BackendChoice }>;

export type RoutingError =
	| Readonly<{ kind: "ambiguous-model-class"; model: string; classes: readonly string[] }>
	| Readonly<{ kind: "ambiguous-rule"; ruleIds: readonly string[] }>
	| Readonly<{ kind: "parent-unavailable"; ruleId: string }>
	| Readonly<{ kind: "served-model-unknown"; ruleId: string; provider: string; reason: string }>
	/** The rule names one CLI backend, and that program cannot do this work. */
	| Readonly<{ kind: "backend-unfit"; ruleId: string; provider: string; reason: string }>
	| Readonly<{ kind: "no-backend-available"; ruleId: string; target: string; skipped: readonly SkippedBackend[] }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isThinkingLevel = (value: unknown): value is ModelThinkingLevel =>
	typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);

export const canonicalModel = ({ provider, id }: ModelReference): string => `${provider}/${id}`;

export function formatModelBinding(binding: ModelBinding): string {
	const model = canonicalModel(binding.model);
	return binding.thinkingLevel ? `${model}:${binding.thinkingLevel}` : model;
}

export function parseModelReference(raw: string): Result<ModelReference, string> {
	if (!MODEL_REFERENCE.test(raw)) return { ok: false, error: `invalid model reference ${JSON.stringify(raw)}` };
	const separator = raw.indexOf("/");
	return {
		ok: true,
		value: Object.freeze({
			provider: raw.slice(0, separator),
			id: raw.slice(separator + 1),
			[MODEL_REFERENCE_BRAND]: true as const,
		}),
	};
}

export function parseModelBinding(raw: string): Result<ModelBinding, string> {
	const match = raw.match(/^([^/\s]+)\/((?!\*)[^\s:]+)(?::(off|minimal|low|medium|high|xhigh|max))?$/);
	if (!match) return { ok: false, error: `invalid model binding ${JSON.stringify(raw)}` };
	const model = parseModelReference(`${match[1]}/${match[2]}`);
	if (!model.ok) return model;
	return {
		ok: true,
		value: Object.freeze({
			model: model.value,
			...(match[3] ? { thinkingLevel: match[3] as ModelThinkingLevel } : {}),
		}),
	};
}

function matchesModel(pattern: string, model: ModelReference): boolean {
	return pattern.endsWith("/*")
		? model.provider === pattern.slice(0, -2)
		: canonicalModel(model) === pattern;
}

function modelPatternsOverlap(first: string, second: string): boolean {
	const firstWildcard = first.endsWith("/*");
	const secondWildcard = second.endsWith("/*");
	if (!firstWildcard && !secondWildcard) return first === second;
	const firstProvider = first.slice(0, first.indexOf("/"));
	const secondProvider = second.slice(0, second.indexOf("/"));
	return firstProvider === secondProvider;
}

function unknownFields(record: Record<string, unknown>, allowed: readonly string[], path: string): string[] {
	const known = new Set(allowed);
	return Object.keys(record)
		.filter((key) => !known.has(key))
		.map((key) => `${path} contains unknown field ${key}`);
}

function parseSelector(raw: unknown, path: string, errors: string[]): RuleSelector | undefined {
	if (!isRecord(raw)) {
		errors.push(`${path} must be an object`);
		return undefined;
	}
	errors.push(...unknownFields(raw, ["parentClass", "parentModel", "workload", "profile", "agent"], path));
	const parsed: Record<string, string> = {};
	for (const field of ["parentClass", "parentModel", "workload", "profile", "agent"] as const) {
		const value = raw[field];
		if (value === undefined) continue;
		if (typeof value !== "string" || value.trim() === "") {
			errors.push(`${path}.${field} must be a non-empty string`);
			continue;
		}
		if (field === "parentModel" && !MODEL_PATTERN.test(value)) {
			errors.push(`${path}.parentModel is not a valid model pattern`);
			continue;
		}
		parsed[field] = value;
	}
	return Object.freeze(parsed);
}

function parseRuleTarget(raw: unknown, path: string, errors: string[]): RuleTarget | undefined {
	if (!isRecord(raw)) {
		errors.push(`${path} must be an object`);
		return undefined;
	}
	if (raw.kind === "declared" || raw.kind === "parent") {
		errors.push(...unknownFields(raw, ["kind"], path));
		return Object.freeze({ kind: raw.kind });
	}
	if (raw.kind === "named") {
		errors.push(...unknownFields(raw, ["kind", "target"], path));
		if (typeof raw.target !== "string" || raw.target.trim() === "") {
			errors.push(`${path}.target must be a non-empty string`);
			return undefined;
		}
		return Object.freeze({ kind: "named", target: raw.target });
	}
	errors.push(`${path}.kind must be declared, parent, or named`);
	return undefined;
}

/** One target field: not given, given and valid, or given and malformed. */
type FieldParse<T> =
	| Readonly<{ kind: "absent" }>
	| Readonly<{ kind: "present"; value: T }>
	| Readonly<{ kind: "malformed"; error: string }>;

function parseTargetModel(raw: unknown, path: string): FieldParse<ModelReference> {
	if (raw === undefined) return { kind: "absent" };
	const model = typeof raw === "string" ? parseModelReference(raw) : undefined;
	return model?.ok
		? { kind: "present", value: model.value }
		: { kind: "malformed", error: `${path}.model must be an exact provider/model reference` };
}

function parseTargetProvider(raw: unknown, path: string): FieldParse<string> {
	if (raw === undefined) return { kind: "absent" };
	return typeof raw === "string" && PROVIDER.test(raw)
		? { kind: "present", value: raw }
		: { kind: "malformed", error: `${path}.served must be a provider name` };
}

/** Parse a target once: each field independently, then exactly one of model or served. */
function parseTarget(target: Readonly<Record<string, unknown>>, path: string): Result<SingleTarget, readonly string[]> {
	const model = parseTargetModel(target.model, path);
	const served = parseTargetProvider(target.served, path);
	const malformed = [model, served].flatMap((field) => (field.kind === "malformed" ? [field.error] : []));
	if (target.thinkingLevel !== undefined && !isThinkingLevel(target.thinkingLevel)) {
		malformed.push(`${path}.thinkingLevel is invalid`);
	}
	if (malformed.length > 0) return { ok: false, error: malformed };
	const thinking = isThinkingLevel(target.thinkingLevel) ? { thinkingLevel: target.thinkingLevel } : {};
	if (model.kind === "present" && served.kind === "absent") {
		return { ok: true, value: Object.freeze({ kind: "exact", model: model.value, ...thinking }) };
	}
	if (served.kind === "present" && model.kind === "absent") {
		return { ok: true, value: Object.freeze({ kind: "served", provider: served.value, ...thinking }) };
	}
	return { ok: false, error: [`${path} must name exactly one of model or served`] };
}

/**
 * Parse a `firstAvailable` target: a non-empty list of distinct entries, each `parent` or the
 * name of a single target. A list cannot name another list, so the order tried is the order written.
 */
function parseFirstAvailable(
	target: Readonly<Record<string, unknown>>,
	single: Readonly<Record<string, SingleTarget>>,
	path: string,
): Result<FirstAvailableTarget, readonly string[]> {
	const errors = unknownFields(target, ["firstAvailable"], path);
	const { firstAvailable } = target;
	if (!Array.isArray(firstAvailable)) return { ok: false, error: [...errors, `${path}.firstAvailable must be an array`] };
	const names: readonly unknown[] = firstAvailable;
	const entries: BackendEntry[] = [];
	for (const name of names) {
		if (typeof name !== "string") errors.push(`${path}.firstAvailable entries must be target names or ${PARENT_ENTRY}`);
		else if (entries.some((seen) => seen.name === name)) errors.push(`${path}.firstAvailable names ${name} twice`);
		else if (name === PARENT_ENTRY) entries.push(Object.freeze({ name, use: Object.freeze({ kind: "parent" }) }));
		else if (Object.hasOwn(single, name)) entries.push(Object.freeze({ name, use: single[name] }));
		else errors.push(`${path}.firstAvailable names ${JSON.stringify(name)}, which is not a model or served target`);
	}
	const [head, ...rest] = entries;
	if (errors.length > 0) return { ok: false, error: errors };
	if (head === undefined) return { ok: false, error: [`${path}.firstAvailable must name at least one backend`] };
	return { ok: true, value: Object.freeze({ kind: "first-available", entries: Object.freeze([head, ...rest] as const) }) };
}

/** Parse every target: the single ones first, then the lists that name them. */
function parseTargets(raw: Readonly<Record<string, unknown>>, errors: string[]): Record<string, PolicyTarget> {
	const single: Record<string, SingleTarget> = {};
	const lists: [name: string, target: Readonly<Record<string, unknown>>][] = [];
	for (const [name, target] of Object.entries(raw)) {
		const targetPath = `targets.${name}`;
		if (name.trim() === "") errors.push("targets keys must be non-empty");
		if (!isRecord(target)) {
			errors.push(`${targetPath} must be an object`);
			continue;
		}
		if (target.firstAvailable !== undefined) {
			lists.push([name, target]);
			continue;
		}
		errors.push(...unknownFields(target, ["model", "served", "thinkingLevel"], targetPath));
		const parsed = parseTarget(target, targetPath);
		if (parsed.ok) single[name] = parsed.value;
		else errors.push(...parsed.error);
	}
	if (lists.length > 0 && Object.hasOwn(raw, PARENT_ENTRY)) {
		errors.push(`targets.${PARENT_ENTRY}: no target may have this name, which a firstAvailable list reads as the parent's model`);
	}
	const targets: Record<string, PolicyTarget> = { ...single };
	for (const [name, target] of lists) {
		const parsed = parseFirstAvailable(target, single, `targets.${name}`);
		if (parsed.ok) targets[name] = parsed.value;
		else errors.push(...parsed.error);
	}
	return targets;
}

function selectorsOverlap(first: RuleSelector, second: RuleSelector): boolean {
	for (const field of ["parentClass", "workload", "profile", "agent"] as const) {
		if (first[field] !== undefined && second[field] !== undefined && first[field] !== second[field]) return false;
	}
	if (first.parentModel && second.parentModel && !modelPatternsOverlap(first.parentModel, second.parentModel)) return false;
	return true;
}

export function parseModelRoutingPolicy(raw: unknown): PolicyParseResult {
	if (!isRecord(raw)) return { ok: false, error: ["model routing policy must be an object"] };

	const errors: string[] = [];
	errors.push(...unknownFields(raw, ["schemaVersion", "defaultClass", "modelClasses", "targets", "rules"], "policy"));
	if (raw.schemaVersion !== 1) errors.push("schemaVersion must be 1");
	if (typeof raw.defaultClass !== "string" || raw.defaultClass.trim() === "") {
		errors.push("defaultClass must be a non-empty string");
	}

	const parsedClasses: Record<string, readonly string[]> = {};
	if (!isRecord(raw.modelClasses)) {
		errors.push("modelClasses must be an object");
	} else {
		for (const [className, patterns] of Object.entries(raw.modelClasses)) {
			if (className.trim() === "") errors.push("modelClasses keys must be non-empty");
			if (!Array.isArray(patterns) || patterns.length === 0) {
				errors.push(`modelClasses.${className} must be a non-empty array`);
				continue;
			}
			const validPatterns = patterns.filter((pattern): pattern is string => {
				const valid = typeof pattern === "string" && MODEL_PATTERN.test(pattern);
				if (!valid) errors.push(`modelClasses.${className} contains invalid model pattern ${JSON.stringify(pattern)}`);
				return valid;
			});
			parsedClasses[className] = Object.freeze(validPatterns);
		}
	}

	const classEntries = Object.entries(parsedClasses);
	for (let first = 0; first < classEntries.length; first++) {
		for (let second = first + 1; second < classEntries.length; second++) {
			for (const firstPattern of classEntries[first][1]) {
				for (const secondPattern of classEntries[second][1]) {
					if (modelPatternsOverlap(firstPattern, secondPattern)) {
						errors.push(
							`model classes ${classEntries[first][0]} and ${classEntries[second][0]} overlap at ${firstPattern} / ${secondPattern}`,
						);
					}
				}
			}
		}
	}

	if (!isRecord(raw.targets)) errors.push("targets must be an object");
	const parsedTargets = isRecord(raw.targets) ? parseTargets(raw.targets, errors) : {};

	const parsedRules: RoutingRule[] = [];
	const ruleIds = new Set<string>();
	if (!Array.isArray(raw.rules)) {
		errors.push("rules must be an array");
	} else {
		raw.rules.forEach((rule, index) => {
			const rulePath = `rules[${index}]`;
			if (!isRecord(rule)) {
				errors.push(`${rulePath} must be an object`);
				return;
			}
			errors.push(...unknownFields(rule, ["id", "when", "use"], rulePath));
			if (typeof rule.id !== "string" || rule.id.trim() === "") {
				errors.push(`${rulePath}.id must be a non-empty string`);
				return;
			}
			if (ruleIds.has(rule.id)) errors.push(`duplicate routing rule id ${rule.id}`);
			ruleIds.add(rule.id);
			const selector = parseSelector(rule.when, `${rulePath}.when`, errors);
			const target = parseRuleTarget(rule.use, `${rulePath}.use`, errors);
			if (!selector || !target) return;
			if (selector.parentClass) {
				const knownClasses = new Set([raw.defaultClass, ...Object.keys(parsedClasses)]);
				if (!knownClasses.has(selector.parentClass)) {
					errors.push(`${rulePath}.when.parentClass references unknown class ${selector.parentClass}`);
				}
			}
			if (target.kind === "named" && !Object.hasOwn(parsedTargets, target.target)) {
				errors.push(`${rulePath}.use references unknown target ${target.target}`);
			}
			parsedRules.push(Object.freeze({
				id: rule.id,
				when: selector,
				use: target,
				specificity: Object.keys(selector).length,
			}));
		});
	}

	for (let first = 0; first < parsedRules.length; first++) {
		for (let second = first + 1; second < parsedRules.length; second++) {
			if (
				parsedRules[first].specificity === parsedRules[second].specificity &&
				selectorsOverlap(parsedRules[first].when, parsedRules[second].when)
			) {
				errors.push(
					`equal-specificity routing rules ${parsedRules[first].id} and ${parsedRules[second].id} can match the same workload`,
				);
			}
		}
	}

	if (errors.length > 0) return { ok: false, error: Object.freeze(errors) };

	return {
		ok: true,
		value: Object.freeze({
			schemaVersion: 1,
			defaultClass: raw.defaultClass as string,
			modelClasses: Object.freeze(parsedClasses),
			targets: Object.freeze(parsedTargets),
			rules: Object.freeze(parsedRules),
		}),
	};
}

export function classifyModel(
	policy: ModelRoutingPolicy,
	model: ModelReference,
): Result<string, RoutingError> {
	const matchingClasses = Object.entries(policy.modelClasses)
		.filter(([, patterns]) => patterns.some((pattern) => matchesModel(pattern, model)))
		.map(([className]) => className);
	if (matchingClasses.length > 1) {
		return {
			ok: false,
			error: { kind: "ambiguous-model-class", model: canonicalModel(model), classes: Object.freeze(matchingClasses) },
		};
	}
	return { ok: true, value: matchingClasses[0] ?? policy.defaultClass };
}

function ruleMatchesParent({ when }: RoutingRule, parent: ModelBinding | undefined, parentClass: string | undefined): boolean {
	if (when.parentClass !== undefined && when.parentClass !== parentClass) return false;
	return when.parentModel === undefined || (parent !== undefined && matchesModel(when.parentModel, parent.model));
}

function ruleMatches(rule: RoutingRule, request: RoutingRequest, parentClass: string | undefined): boolean {
	const selector = rule.when;
	if (!ruleMatchesParent(rule, request.parent, parentClass)) return false;
	if (selector.workload !== undefined && selector.workload !== request.workload) return false;
	if (selector.profile !== undefined && selector.profile !== request.profile) return false;
	if (selector.agent !== undefined && selector.agent !== request.agent) return false;
	return true;
}

/** The binding a single target stands for, given what the shell probed, or why its served model is unknown. */
function targetBinding(
	target: SingleTarget,
	request: Pick<RoutingRequest, "parent" | "served">,
): Result<ModelBinding, Readonly<{ provider: string; reason: string }>> {
	switch (target.kind) {
		case "exact":
			return {
				ok: true,
				value: Object.freeze({
					model: target.model,
					...(target.thinkingLevel ? { thinkingLevel: target.thinkingLevel } : {}),
				}),
			};
		case "served": {
			const unknown = (reason: string) => ({ ok: false, error: { provider: target.provider, reason } }) as const;
			const probed = request.served?.[target.provider];
			if (!probed) return unknown("it was not probed");
			if (!probed.ok) return unknown(probed.error);
			// The probe's key and its model must agree; a mis-keyed map is an error, not a route.
			if (probed.value.provider !== target.provider) {
				return unknown(`the probe returned ${canonicalModel(probed.value)}, a model of another provider`);
			}
			const thinkingLevel = target.thinkingLevel ?? request.parent?.thinkingLevel;
			return { ok: true, value: Object.freeze({ model: probed.value, ...(thinkingLevel ? { thinkingLevel } : {}) }) };
		}
		default:
			return assertNever(target);
	}
}

/**
 * Whether the policy reads `provider` through its live listing: some target is served by it. An
 * exact or parent backend on such a provider is available only while it serves that very model.
 */
const isServedProvider = (policy: ModelRoutingPolicy, provider: string): boolean =>
	Object.values(policy.targets).some((target) => target.kind === "served" && target.provider === provider);

/** The provider an entry launches on; undefined for `parent` without a parent model. */
const entryProvider = ({ use }: BackendEntry, parent: ModelBinding | undefined): string | undefined => {
	if (use.kind === "parent") return parent?.model.provider;
	return use.kind === "served" ? use.provider : use.model.provider;
};

/** Every entry of the `firstAvailable` lists `rules` use, one per name, in the order written. */
function listedEntries(policy: ModelRoutingPolicy, rules: readonly RoutingRule[]): readonly BackendEntry[] {
	const entries = new Map<string, BackendEntry>();
	for (const { use } of rules) {
		const target = use.kind === "named" ? policy.targets[use.target] : undefined;
		if (target?.kind !== "first-available") continue;
		for (const entry of target.entries) if (!entries.has(entry.name)) entries.set(entry.name, entry);
	}
	return Object.freeze([...entries.values()]);
}

export const backendEntries = (policy: ModelRoutingPolicy): readonly BackendEntry[] => listedEntries(policy, policy.rules);

/** The entries a session on `parent` can use: only rules that match that parent decide its subagents. */
export function sessionBackendEntries(policy: ModelRoutingPolicy, parent: ModelBinding | undefined): readonly BackendEntry[] {
	const classified = parent ? classifyModel(policy, parent.model) : undefined;
	const parentClass = classified?.ok ? classified.value : undefined;
	return listedEntries(policy, policy.rules.filter((rule) => ruleMatchesParent(rule, parent, parentClass)));
}

/** Providers whose served model some rule depends on: the shell probes exactly these. */
export function servedProviders(policy: ModelRoutingPolicy, parent?: ModelBinding): readonly string[] {
	const providers = new Set<string>();
	for (const { use } of policy.rules) {
		const target = use.kind === "named" ? policy.targets[use.target] : undefined;
		if (target?.kind === "served") providers.add(target.provider);
	}
	for (const entry of backendEntries(policy)) {
		const provider = entryProvider(entry, parent);
		if (provider !== undefined && isServedProvider(policy, provider)) providers.add(provider);
	}
	return Object.freeze([...providers].sort());
}

/** Providers some `firstAvailable` list needs a saved login for: the shell checks exactly these. */
export function loginProviders(policy: ModelRoutingPolicy, parent?: ModelBinding): readonly string[] {
	const providers = backendEntries(policy)
		.map((entry) => entryProvider(entry, parent))
		.filter((provider): provider is string => provider !== undefined && !isServedProvider(policy, provider));
	return Object.freeze([...new Set(providers)].sort());
}

const ownEntry = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
	record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** The operator's local time an outage ends: the clock time, with its date when that is a day or more away. */
export function outageEnd(until: number, now: number = Date.now()): string {
	const end = new Date(until);
	const clock = `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
	return until - now < 86_400_000 ? clock : `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")} ${clock}`;
}

export const outageReason = ({ reason, until }: BackendOutage): string => `${reason}, back ${outageEnd(until)}`;

/**
 * Why a backend is passed over, for whoever tells the operator: they switched it off, it is a CLI backend
 * this machine or session was never set up for, or it cannot be used now.
 */
export type UnavailableCause = "switched-off" | "not-set-up" | "down";
type Unavailable = Readonly<{ cause: UnavailableCause; reason: string }>;

const down = (reason: string): Unavailable => Object.freeze({ cause: "down", reason });
const notSetUp = (reason: string): Unavailable => Object.freeze({ cause: "not-set-up", reason });

/** Why `provider` can never take this work, or null when it can: only a CLI backend is limited so. */
const unfitReason = (provider: string, { cliRefusals }: Pick<RoutingRequest, "cliRefusals">): string | null => {
	if (!isCliBackend(provider)) return null;
	return cliRefusals === undefined ? "Loom, which runs it, is not loaded" : cliRefusals[provider];
};

/** Why `provider` cannot take a launch of `id` now, or undefined when it can. */
function unavailability(
	policy: ModelRoutingPolicy,
	{ provider, id }: ModelReference,
	request: Pick<RoutingRequest, "served" | "cliRefusals">,
	{ logins, outages, failed }: BackendObservation,
): Unavailable | undefined {
	const unfit = unfitReason(provider, request);
	if (unfit !== null) return notSetUp(unfit);
	const failure = ownEntry(failed, provider);
	if (failure !== undefined) return down(failure);
	const outage = ownEntry(outages, provider);
	if (outage) return down(outageReason(outage));
	if (isServedProvider(policy, provider)) {
		const probed = ownEntry(request.served, provider);
		if (!probed) return down(`${provider} was not probed`);
		if (!probed.ok) return down(probed.error);
		return probed.value.id === id ? undefined : down(`${provider} serves ${probed.value.id} now, not ${id}`);
	}
	if (ownEntry(logins, provider)) return undefined;
	return isCliBackend(provider) ? notSetUp(`${provider} is not installed or not signed in`) : down(`Pi has no saved login for ${provider}`);
}

/** What one entry stands for in this session: the binding it would launch, or why it cannot. */
export type BackendStatus = Readonly<{ entry: string }> &
	(Readonly<{ kind: "available"; binding: ModelBinding }> | (Readonly<{ kind: "unavailable" }> & Unavailable));

export function backendStatus(
	policy: ModelRoutingPolicy,
	entry: BackendEntry,
	request: Pick<RoutingRequest, "parent" | "served" | "backends" | "cliRefusals">,
): BackendStatus {
	const backends = request.backends ?? NO_BACKEND_OBSERVATION;
	const unavailable = (why: Unavailable): BackendStatus => Object.freeze({ entry: entry.name, kind: "unavailable", ...why });
	if (backends.session.off.includes(entry.name)) return unavailable({ cause: "switched-off", reason: "switched off for this session" });
	let binding: ModelBinding;
	if (entry.use.kind === "parent") {
		if (!request.parent) return unavailable(down("this session has no model"));
		binding = request.parent;
	} else {
		const bound = targetBinding(entry.use, request);
		if (!bound.ok) return unavailable(down(bound.error.reason));
		binding = bound.value;
	}
	const why = unavailability(policy, binding.model, request, backends);
	return why === undefined ? Object.freeze({ entry: entry.name, kind: "available", binding }) : unavailable(why);
}

/**
 * The first available backend of a list, or every reason there is none. The session's preferred
 * entry is tried first and its switched-off entries never; the rest keep the order written.
 */
function firstAvailable(
	policy: ModelRoutingPolicy,
	name: string,
	entries: readonly BackendEntry[],
	request: RoutingRequest,
	ruleId: string,
): Result<Readonly<{ binding: ModelBinding; backend: BackendChoice }>, RoutingError> {
	const first = request.backends?.session.first ?? null;
	const ordered = [...entries.filter((entry) => entry.name === first), ...entries.filter((entry) => entry.name !== first)];
	const skipped: SkippedBackend[] = [];
	for (const entry of ordered) {
		const status = backendStatus(policy, entry, request);
		if (status.kind === "available") {
			const backend = Object.freeze({ entry: entry.name, skipped: Object.freeze(skipped) });
			return { ok: true, value: Object.freeze({ binding: status.binding, backend }) };
		}
		skipped.push(Object.freeze({ entry: entry.name, reason: status.reason }));
	}
	return { ok: false, error: { kind: "no-backend-available", ruleId, target: name, skipped: Object.freeze(skipped) } };
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

export function resolveModelRoute(
	policy: ModelRoutingPolicy,
	request: RoutingRequest,
	policyDigest: string,
): Result<RoutingDecision, RoutingError> {
	const classification = request.parent ? classifyModel(policy, request.parent.model) : undefined;
	if (classification && !classification.ok) return classification;
	const parentClass = classification?.value;
	const matching = policy.rules.filter((rule) => ruleMatches(rule, request, parentClass));
	const maxSpecificity = matching.reduce((max, rule) => Math.max(max, rule.specificity), -1);
	const winners = matching.filter((rule) => rule.specificity === maxSpecificity);
	if (winners.length > 1) {
		return { ok: false, error: { kind: "ambiguous-rule", ruleIds: Object.freeze(winners.map((rule) => rule.id)) } };
	}

	const winner = winners[0];
	if (!winner || winner.use.kind === "declared") {
		return {
			ok: true,
			value: Object.freeze({
				kind: "declared",
				declared: request.declared,
				effective: request.declared,
				parentClass,
				ruleId: winner?.id,
				policyDigest,
			}),
		};
	}

	let effective: ModelBinding;
	let backend: BackendChoice | undefined;
	if (winner.use.kind === "parent") {
		if (!request.parent) return { ok: false, error: { kind: "parent-unavailable", ruleId: winner.id } };
		effective = request.parent;
	} else {
		const target = policy.targets[winner.use.target];
		if (target.kind === "first-available") {
			const chosen = firstAvailable(policy, winner.use.target, target.entries, request, winner.id);
			if (!chosen.ok) return chosen;
			effective = chosen.value.binding;
			backend = chosen.value.backend;
		} else {
			const provider = target.kind === "exact" ? target.model.provider : target.provider;
			const unfit = unfitReason(provider, request);
			if (unfit !== null) return { ok: false, error: { kind: "backend-unfit", ruleId: winner.id, provider, reason: unfit } };
			const bound = targetBinding(target, request);
			if (!bound.ok) return { ok: false, error: { kind: "served-model-unknown", ruleId: winner.id, ...bound.error } };
			effective = bound.value;
		}
	}
	return {
		ok: true,
		value: Object.freeze({
			kind: "override",
			declared: request.declared,
			effective,
			...(backend ? { backend } : {}),
			parentClass,
			ruleId: winner.id,
			policyDigest,
		}),
	};
}

export function routingErrorMessage(error: RoutingError): string {
	switch (error.kind) {
		case "ambiguous-model-class":
			return `model ${error.model} matches multiple classes: ${error.classes.join(", ")}`;
		case "ambiguous-rule":
			return `routing rules are ambiguous: ${error.ruleIds.join(", ")}`;
		case "parent-unavailable":
			return `routing rule ${error.ruleId} requires an active parent model`;
		case "served-model-unknown":
			return `routing rule ${error.ruleId} routes to whatever ${error.provider} serves, but what it serves could not be determined: ${error.reason}`;
		case "backend-unfit":
			return `routing rule ${error.ruleId} routes to ${error.provider}, which cannot do this work: ${error.reason}`;
		case "no-backend-available":
			return `no backend is available: ${error.skipped.map(({ entry, reason }) => `${entry}: ${reason}`).join("; ")}`;
		default:
			return assertNever(error);
	}
}
