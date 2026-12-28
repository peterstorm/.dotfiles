import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
	canonicalModel,
	isThinkingLevel,
	parseModelReference,
	type ModelBinding,
	type ModelReference,
} from "./model-reference.js";
import {
	chosenBackends,
	chosenName,
	layeredEntries,
	NO_SESSION_BACKENDS,
	picksFor,
	type ChosenBackend,
	type SessionBackends,
	type WorkKind,
} from "./session-backends.js";

/** A `*` stands for a whole provider or a whole model, never for a part of a name. */
const MODEL_PATTERN = /^(?:\*|[^/\s*]+)\/(?:\*|[^\s*]+)$/;
const PROVIDER = /^[^/\s*]+$/;

export type Result<T, E> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{ ok: false; error: E }>;

/** A fixed model: always this provider/id, at this level. */
export type ExactTarget = Readonly<{
	kind: "exact";
	model: ModelReference;
	thinkingLevel: ModelThinkingLevel;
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

/**
 * A backend a launch may try: one the policy writes, or one the user chose for this session.
 * `unlisted` is a chosen name the policy gives no backend; it is kept to be refused by name, not dropped.
 */
export type TriedEntry = BackendEntry | Readonly<{ name: string; use: Readonly<{ kind: "unlisted" }> }>;

/** Backends to try in order: the first one that is available takes the launch. */
export type FirstAvailableTarget = Readonly<{
	kind: "first-available";
	entries: readonly [BackendEntry, ...BackendEntry[]];
}>;

export type PolicyTarget = SingleTarget | FirstAvailableTarget;

/** Why a backend is being skipped, and the instant (epoch milliseconds) it is tried again. */
export type BackendOutage = Readonly<{ reason: string; until: number }>;

/** What a failure is held against: the whole backend, or the one model that ran, which says nothing of its others. */
export type OutageScope = "backend" | "model";

/** An outage as a child met it. It is kept without its scope, under the key that says as much. */
export type MetOutage = Readonly<BackendOutage & { scope: OutageScope }>;

/** What an outage or a failure of `model` is kept under: its provider's name, or its own (Loom's ADR-0211). */
export const outageKey = (model: Pick<ModelReference, "provider" | "id">, scope: OutageScope): string =>
	scope === "backend" ? model.provider : canonicalModel(model);

/**
 * What the shell observed about backends (backends.ts). A provider missing from
 * `logins` was not checked, and is not used. Loom reads the same facts from the
 * same places, so both pick the same backend (Loom's ADR-0180).
 */
export type BackendObservation = Readonly<{
	logins: Readonly<Record<string, boolean>>;
	/** By `outageKey`. */
	outages: Readonly<Record<string, BackendOutage>>;
	session: SessionBackends;
	/** What already failed the task being routed, by `outageKey`, and how: the launcher's own record of one task, which nothing observes. */
	failed?: Readonly<Record<string, string>>;
}>;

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
export const CLI_BACKENDS = ["agy", "claude"] as const;
export type CliBackend = (typeof CLI_BACKENDS)[number];

export const isCliBackend = (provider: string): provider is CliBackend => CLI_BACKENDS.some((backend) => backend === provider);

export type RuleSelector = Readonly<{
	parentClass: string;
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
	/** The kind of work the agent does, which the user may have chosen backends for. Absent is none of the kinds. */
	work?: WorkKind;
	/** The backend this one task was asked to run on. It goes first, within what the user's choice allows. */
	asked?: ChosenBackend;
	/** What the shell probed for each served provider of providersToObserve(policy, parent, session). */
	served?: ServedModels;
	/** What the shell observed about backends, with the user's choice. Absent is nothing observed: no login is proven. */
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
	| Readonly<{ kind: "no-backend-available"; origin: ListOrigin; skipped: readonly SkippedBackend[] }>
	/** The task was asked to run on a backend the user's choice leaves out. */
	| Readonly<{ kind: "backend-not-allowed"; backend: string; allowed: readonly string[] }>;

/** Who named the list a launch tries: the policy's rule, or the user's choice for this session. */
type ListOrigin = "policy" | "session";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The two sides of a `MODEL_PATTERN`, cut at its first slash, since an id may hold more of them. */
const patternSides = (pattern: string): Readonly<{ provider: string; id: string }> => {
	const slash = pattern.indexOf("/");
	return { provider: pattern.slice(0, slash), id: pattern.slice(slash + 1) };
};

/** One side of a pattern: a lone `*` matches any; otherwise exact. */
const sideMatches = (pattern: string, side: string): boolean => pattern === "*" || pattern === side;

function matchesModel(pattern: string, model: ModelReference): boolean {
	const { provider, id } = patternSides(pattern);
	return sideMatches(provider, model.provider) && sideMatches(id, model.id);
}

/** Whether one model can match both; each side is a `*` or exact, so it is enough that one matches the other's. */
function modelPatternsOverlap(first: string, second: string): boolean {
	const [one, other] = [patternSides(first), patternSides(second)];
	const meet = (a: string, b: string): boolean => sideMatches(a, b) || sideMatches(b, a);
	return meet(one.provider, other.provider) && meet(one.id, other.id);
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
	const parsed: Partial<Record<keyof RuleSelector, string>> = {};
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
	const { parentClass, ...narrower } = parsed;
	if (parentClass === undefined) {
		if (raw.parentClass === undefined) errors.push(`${path}.parentClass must name the class of parent the rule is for`);
		return undefined;
	}
	return Object.freeze({ parentClass, ...narrower });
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
	const thinkingLevel = isThinkingLevel(target.thinkingLevel) ? target.thinkingLevel : undefined;
	if (model.kind === "present" && served.kind === "absent") {
		return thinkingLevel === undefined
			? { ok: false, error: [`${path} names an exact model and so needs a thinkingLevel`] }
			: { ok: true, value: Object.freeze({ kind: "exact", model: model.value, thinkingLevel }) };
	}
	if (served.kind === "present" && model.kind === "absent") {
		return { ok: true, value: Object.freeze({ kind: "served", provider: served.value, ...(thinkingLevel ? { thinkingLevel } : {}) }) };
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

	const { targets = {} } = raw;
	if (!isRecord(targets)) errors.push("targets must be an object");
	const parsedTargets = isRecord(targets) ? parseTargets(targets, errors) : {};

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
			const knownClasses = new Set([raw.defaultClass, ...Object.keys(parsedClasses)]);
			if (!knownClasses.has(selector.parentClass)) {
				errors.push(`${rulePath}.when.parentClass references unknown class ${selector.parentClass}`);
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
	if (when.parentClass !== parentClass) return false;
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
				value: Object.freeze({ model: target.model, thinkingLevel: target.thinkingLevel }),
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

/** The provider an entry launches on; undefined for `parent` without a parent model, and for a name that is no backend. */
const entryProvider = ({ use }: TriedEntry, parent: ModelBinding | undefined): string | undefined => {
	if (use.kind === "unlisted") return undefined;
	if (use.kind === "parent") return parent?.model.provider;
	return use.kind === "served" ? use.provider : use.model.provider;
};

const PARENT: BackendEntry = Object.freeze({ name: PARENT_ENTRY, use: Object.freeze({ kind: "parent" }) });

/** One entry per name, each where its name comes first. */
const byName = <Entry extends TriedEntry>(entries: readonly Entry[]): readonly Entry[] =>
	entries.filter(({ name }, index) => entries.findIndex((entry) => entry.name === name) === index);

/** What a chosen backend stands for under this policy. */
function chosenEntry(policy: ModelRoutingPolicy, backend: ChosenBackend): TriedEntry {
	const name = chosenName(backend);
	if (backend.kind === "model") return Object.freeze({ name, use: Object.freeze({ kind: "exact", model: backend.model, thinkingLevel: backend.thinkingLevel }) });
	if (name === PARENT_ENTRY) return PARENT;
	const target = ownEntry(policy.targets, name);
	return target === undefined || target.kind === "first-available"
		? Object.freeze({ name, use: Object.freeze({ kind: "unlisted" }) })
		: Object.freeze({ name, use: target });
}

/** The entries of the list a rule names, or none when it names no list. */
function listOf({ use }: RoutingRule, policy: ModelRoutingPolicy): readonly BackendEntry[] {
	const target = use.kind === "named" ? policy.targets[use.target] : undefined;
	return target?.kind === "first-available" ? target.entries : [];
}

/** What a rule routes to by itself: its list, or its one route. None for one that keeps the declared model. */
function routeEntries(rule: RoutingRule, policy: ModelRoutingPolicy): readonly BackendEntry[] {
	const { use } = rule;
	if (use.kind === "declared") return [];
	if (use.kind === "parent") return [PARENT];
	const target = policy.targets[use.target];
	return target.kind === "first-available" ? listOf(rule, policy) : [Object.freeze({ name: use.target, use: target })];
}

/** The entries of every list that a rule for this parent names. */
function parentEntries(policy: ModelRoutingPolicy, parent: ModelBinding | undefined): readonly BackendEntry[] {
	const classified = parent ? classifyModel(policy, parent.model) : undefined;
	const parentClass = classified?.ok ? classified.value : undefined;
	return byName(policy.rules.filter((rule) => ruleMatchesParent(rule, parent, parentClass)).flatMap((rule) => listOf(rule, policy)));
}

/**
 * The entries a rule gives a child once the user has chosen something for it. A list is as written.
 * A rule with one route has that route first and then what this parent's lists hold, so that a
 * choice always has something below it.
 */
function ruledEntries(rule: RoutingRule, policy: ModelRoutingPolicy, parent: ModelBinding): readonly BackendEntry[] {
	const own = routeEntries(rule, policy);
	const isList = listOf(rule, policy).length > 0;
	return isList || own.length === 0 ? own : byName([...own, ...parentEntries(policy, parent)]);
}

/**
 * Every backend a session on `parent` could use, one per name: first what its lists hold, then the
 * parent, the policy's other targets, and what the user chose.
 */
export function backendEntries(
	policy: ModelRoutingPolicy,
	parent: ModelBinding | undefined,
	session: SessionBackends,
): readonly TriedEntry[] {
	const targets = Object.entries(policy.targets).flatMap(([name, target]): BackendEntry[] =>
		(target.kind === "first-available" || name === PARENT_ENTRY ? [] : [{ name, use: target }]));
	const chosen = chosenBackends(session).map((backend) => chosenEntry(policy, backend));
	return byName<TriedEntry>([...parentEntries(policy, parent), PARENT, ...targets, ...chosen]);
}

/**
 * The providers whose state a launch may need, split by how it is observed: a live listing, or a
 * saved login. They are those the rules route to, the parent's, and those of every backend the user
 * chose or that is `asked` about: a target that nothing uses costs no probe.
 */
export function providersToObserve(
	policy: ModelRoutingPolicy,
	parent: ModelBinding | undefined,
	session: SessionBackends = NO_SESSION_BACKENDS,
	asked: readonly ChosenBackend[] = [],
): Readonly<{ served: readonly string[]; logins: readonly string[] }> {
	const chosen = [...chosenBackends(session), ...asked].map((backend) => chosenEntry(policy, backend));
	const providers = [PARENT, ...policy.rules.flatMap((rule) => routeEntries(rule, policy)), ...chosen].flatMap((entry) => entryProvider(entry, parent) ?? []);
	const sorted = (names: readonly string[]): readonly string[] => Object.freeze([...new Set(names)].sort());
	return Object.freeze({
		served: sorted(providers.filter((provider) => isServedProvider(policy, provider))),
		logins: sorted(providers.filter((provider) => !isServedProvider(policy, provider))),
	});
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

/** Why `model` cannot take a launch now, or undefined when it can. */
function unavailability(
	policy: ModelRoutingPolicy,
	model: ModelReference,
	request: Pick<RoutingRequest, "served" | "cliRefusals">,
	{ logins, outages, failed }: BackendObservation,
): Unavailable | undefined {
	const { provider, id } = model;
	const unfit = unfitReason(provider, request);
	if (unfit !== null) return notSetUp(unfit);
	/** What is held against the whole backend, or else against this model. */
	const heldIn = <T>(record: Readonly<Record<string, T>> | undefined): T | undefined =>
		ownEntry(record, outageKey(model, "backend")) ?? ownEntry(record, outageKey(model, "model"));
	const failure = heldIn(failed);
	if (failure !== undefined) return down(failure);
	const outage = heldIn(outages);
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

const SWITCHED_OFF = "switched off for this session";

/** Whether switching off the backend `off` leaves no way to `model` by naming it: it is that backend's own. */
function coversModel({ use }: TriedEntry, model: ModelReference, parent: ModelBinding | undefined): boolean {
	switch (use.kind) {
		case "unlisted":
			return false;
		case "parent":
			return parent !== undefined && canonicalModel(parent.model) === canonicalModel(model);
		case "served":
			return use.provider === model.provider;
		case "exact":
			return use.model.provider === model.provider && (use.model.id === model.id || isCliBackend(model.provider));
		default:
			return assertNever(use);
	}
}

/**
 * Why the session's switched-off names take an entry that launches `model`, or undefined when none
 * does: the entry's own name, the exact model it launches, or, for a model named outright, the
 * backend that model belongs to. Loom decides the same (its ADR-0191).
 */
function switchedOffReason(policy: ModelRoutingPolicy, entry: TriedEntry, model: ModelReference, off: readonly string[], parent: ModelBinding | undefined): string | undefined {
	const launched = canonicalModel(model);
	const by = off.find((name) => name === entry.name || name === launched ||
		(entry.name === launched && coversModel(chosenEntry(policy, { kind: "named", name }), model, parent)));
	if (by === undefined) return undefined;
	return by === entry.name ? SWITCHED_OFF : `${SWITCHED_OFF}, as ${by}`;
}

/** What one entry stands for in this session: the binding it would launch, or why it cannot. */
export type BackendStatus = Readonly<{ entry: string }> &
	(Readonly<{ kind: "available"; binding: ModelBinding }> | (Readonly<{ kind: "unavailable" }> & Unavailable));

export function backendStatus(
	policy: ModelRoutingPolicy,
	entry: TriedEntry,
	request: Pick<RoutingRequest, "parent" | "served" | "backends" | "cliRefusals">,
): BackendStatus {
	const backends = request.backends ?? NO_BACKEND_OBSERVATION;
	const unavailable = (why: Unavailable): BackendStatus => Object.freeze({ entry: entry.name, kind: "unavailable", ...why });
	const { off } = backends.session;
	if (off.includes(entry.name)) return unavailable({ cause: "switched-off", reason: SWITCHED_OFF });
	if (entry.use.kind === "unlisted") return unavailable(notSetUp("model-routing.json names no such backend"));
	let binding: ModelBinding;
	if (entry.use.kind === "parent") {
		if (!request.parent) return unavailable(down("this session has no model"));
		binding = request.parent;
	} else {
		const bound = targetBinding(entry.use, request);
		if (!bound.ok) return unavailable(down(bound.error.reason));
		binding = bound.value;
	}
	const offReason = switchedOffReason(policy, entry, binding.model, off, request.parent);
	if (offReason !== undefined) return unavailable({ cause: "switched-off", reason: offReason });
	const why = unavailability(policy, binding.model, request, backends);
	return why === undefined ? Object.freeze({ entry: entry.name, kind: "available", binding }) : unavailable(why);
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

const isSwitchedOff = (status: BackendStatus): boolean => status.kind === "unavailable" && status.cause === "switched-off";

/** The first available backend of a list, or every reason there is none. An entry the user switched off is never used. */
function firstAvailable(
	policy: ModelRoutingPolicy,
	entries: readonly TriedEntry[],
	request: RoutingRequest,
	origin: ListOrigin,
): Result<Readonly<{ effective: ModelBinding; backend: BackendChoice }>, RoutingError> {
	const skipped: SkippedBackend[] = [];
	for (const entry of entries) {
		const status = backendStatus(policy, entry, request);
		if (status.kind === "available") {
			const backend = Object.freeze({ entry: entry.name, skipped: Object.freeze(skipped) });
			return { ok: true, value: Object.freeze({ effective: status.binding, backend }) };
		}
		skipped.push(Object.freeze({ entry: entry.name, reason: status.reason }));
	}
	return { ok: false, error: { kind: "no-backend-available", origin, skipped: Object.freeze(skipped) } };
}

/**
 * The entries a launch tries because of what the user chose, or undefined when no choice bears on
 * it and the rule's own route stands. A task's own request goes before all of them, and is refused
 * where an `only` or a switched-off backend leaves it out.
 */
function chosenRoute(
	policy: ModelRoutingPolicy,
	rule: RoutingRule | undefined,
	request: RoutingRequest,
): Result<readonly TriedEntry[], RoutingError> | undefined {
	const { parent, backends = NO_BACKEND_OBSERVATION } = request;
	if (parent === undefined) return undefined;
	const { session } = backends;
	const picks = picksFor(session, request);
	const ruled = rule === undefined ? [] : ruledEntries(rule, policy, parent);
	const isOff = (entry: TriedEntry): boolean => isSwitchedOff(backendStatus(policy, entry, request));
	// A list skips what is switched off by itself; a rule with one route goes on to the lists.
	const isOneRouteOff = rule !== undefined && ruled.length > 0 && listOf(rule, policy).length === 0 && isOff(ruled[0]);
	if (picks.length === 0 && request.asked === undefined && !isOneRouteOff) return undefined;
	const entries = layeredEntries<TriedEntry>(picks, ruled, (backend) => chosenEntry(policy, backend));
	if (request.asked === undefined) return { ok: true, value: entries };
	const wanted = chosenEntry(policy, request.asked);
	const listed = entries.find(({ name }) => name === wanted.name);
	const isLimited = picks.some(({ only }) => only);
	// Inside an `only`, a model runs at the level the user gave it there.
	const asked = isLimited && listed !== undefined ? listed : wanted;
	if (!isOff(asked) && !(isLimited && listed === undefined)) return { ok: true, value: [asked, ...entries.filter((entry) => entry !== listed)] };
	const allowed = Object.freeze(entries.filter((entry) => !isOff(entry)).map(({ name }) => name));
	return { ok: false, error: { kind: "backend-not-allowed", backend: asked.name, allowed } };
}

/** The rule that decides a launch: the uniquely most specific one that matches it. */
function decidingRule(
	policy: ModelRoutingPolicy,
	request: RoutingRequest,
	parentClass: string | undefined,
): Result<RoutingRule | undefined, RoutingError> {
	const matching = policy.rules.filter((rule) => ruleMatches(rule, request, parentClass));
	const maxSpecificity = matching.reduce((max, rule) => Math.max(max, rule.specificity), -1);
	const winners = matching.filter((rule) => rule.specificity === maxSpecificity);
	return winners.length > 1
		? { ok: false, error: { kind: "ambiguous-rule", ruleIds: Object.freeze(winners.map((rule) => rule.id)) } }
		: { ok: true, value: winners[0] };
}

/** The names a launch tries, in order, whether or not each can be used; none when it keeps the model its definition declares. */
export function triedBackends(policy: ModelRoutingPolicy, request: RoutingRequest): readonly string[] {
	const classification = request.parent ? classifyModel(policy, request.parent.model) : undefined;
	const deciding = decidingRule(policy, request, classification?.ok ? classification.value : undefined);
	const rule = deciding.ok ? deciding.value : undefined;
	const chosen = chosenRoute(policy, rule, request);
	if (chosen !== undefined) return chosen.ok ? chosen.value.map(({ name }) => name) : [];
	return rule === undefined ? [] : routeEntries(rule, policy).map(({ name }) => name);
}

export function resolveModelRoute(
	policy: ModelRoutingPolicy,
	request: RoutingRequest,
	policyDigest: string,
): Result<RoutingDecision, RoutingError> {
	const classification = request.parent ? classifyModel(policy, request.parent.model) : undefined;
	if (classification && !classification.ok) return classification;
	const parentClass = classification?.value;
	const deciding = decidingRule(policy, request, parentClass);
	if (!deciding.ok) return deciding;
	const winner = deciding.value;
	const override = (route: Readonly<{ effective: ModelBinding; backend?: BackendChoice }>): Result<RoutingDecision, RoutingError> => ({
		ok: true,
		value: Object.freeze({ kind: "override", declared: request.declared, ...route, parentClass, ruleId: winner?.id, policyDigest }),
	});

	const chosen = chosenRoute(policy, winner, request);
	if (chosen !== undefined) {
		if (!chosen.ok) return chosen;
		const route = firstAvailable(policy, chosen.value, request, "session");
		return route.ok ? override(route.value) : route;
	}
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
	if (winner.use.kind === "parent") {
		return request.parent ? override({ effective: request.parent }) : { ok: false, error: { kind: "parent-unavailable", ruleId: winner.id } };
	}
	const target = policy.targets[winner.use.target];
	if (target.kind === "first-available") {
		const route = firstAvailable(policy, target.entries, request, "policy");
		return route.ok ? override(route.value) : route;
	}
	const provider = target.kind === "exact" ? target.model.provider : target.provider;
	const unfit = unfitReason(provider, request);
	if (unfit !== null) return { ok: false, error: { kind: "backend-unfit", ruleId: winner.id, provider, reason: unfit } };
	const bound = targetBinding(target, request);
	return bound.ok ? override({ effective: bound.value }) : { ok: false, error: { kind: "served-model-unknown", ruleId: winner.id, ...bound.error } };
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
			return `no backend is available${error.origin === "session" ? " among those /backends leaves" : ""}: ${error.skipped.map(({ entry, reason }) => `${entry}: ${reason}`).join("; ")}`;
		case "backend-not-allowed":
			return `the user's /backends choice leaves out ${error.backend} for this subagent; it allows ${error.allowed.join(", ") || "none"}. Only the user can change that`;
		default:
			return assertNever(error);
	}
}
