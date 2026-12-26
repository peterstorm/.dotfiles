/**
 * The `/backends` command: what a user can say, and the session's choice after it. Pure: index.ts
 * reads and stores the choice, and backends-screen.ts builds the same requests from menus.
 */
import { canonicalModel, isThinkingLevel, parseModelReference, THINKING_LEVELS } from "../model-routing/model-reference.js";
import { isCliBackend, PARENT_ENTRY, type ModelRoutingPolicy, type Result } from "../model-routing/policy.js";
import {
	chosenName,
	isChoosableModel,
	isWorkKind,
	NO_SESSION_BACKENDS,
	WORK_KINDS,
	type BackendPick,
	type ChosenBackend,
	type SessionBackends,
	type WorkKind,
} from "../model-routing/session-backends.js";

/** Whose backends are set: every subagent's, those of one kind of work, or one agent's. */
export type BackendsRow =
	| Readonly<{ kind: "everything" }>
	| Readonly<{ kind: "work"; work: WorkKind }>
	| Readonly<{ kind: "agent"; agent: string }>;

const EVERYTHING: BackendsRow = Object.freeze({ kind: "everything" });

/** The verbs a request can start with. */
const VERBS = ["status", "use", "only", "off", "on", "reset", "save", "load", "forget"] as const;
const AGENT_PREFIX = "agent:";
const isTaken = (word: string): boolean => word === EVERYTHING.kind || isWorkKind(word) || (VERBS as readonly string[]).includes(word);

/** How a row is said and shown. An agent named like a verb or another row is told apart by a prefix. */
export const rowName = (row: BackendsRow): string => {
	if (row.kind === "everything") return row.kind;
	if (row.kind === "work") return row.work;
	return isTaken(row.agent) ? `${AGENT_PREFIX}${row.agent}` : row.agent;
};

/** A change to the session's choice. */
export type ChoiceRequest =
	| Readonly<{ kind: "set"; row: BackendsRow; pick: BackendPick }>
	/** One row back to what is below it, or, without a row, the whole choice undone. */
	| Readonly<{ kind: "reset"; row: BackendsRow | null }>
	| Readonly<{ kind: "off" | "on"; backends: readonly [ChosenBackend, ...ChosenBackend[]] }>;

/** What is done with the choice as a whole, by a name it is saved under. */
const PRESET_VERBS = ["save", "load", "forget"] as const;
export type PresetRequest = Readonly<{ kind: (typeof PRESET_VERBS)[number]; preset: string }>;

export type BackendsRequest = Readonly<{ kind: "status" }> | ChoiceRequest | PresetRequest;

export const isPresetRequest = (request: BackendsRequest): request is PresetRequest => PRESET_VERBS.some((verb) => verb === request.kind);

/** The names a user can say in this session. */
export type BackendsVocabulary = Readonly<{
	policy: ModelRoutingPolicy;
	agents: readonly string[];
	/** The models Pi is signed in to, as far as they can be chosen (`isChoosableModel`). */
	models: readonly Readonly<{ provider: string; id: string }>[];
	/** The names of the saved presets, or why the file with them cannot be used. */
	presets: Result<readonly string[], string>;
}>;

/** The presets there are to choose from: none while their file cannot be used. */
export const presetNames = ({ presets }: Pick<BackendsVocabulary, "presets">): readonly string[] => (presets.ok ? presets.value : []);

export const BACKENDS_USAGE = [
	"Usage: /backends                                  open the screen",
	"       /backends use|only <backend…>              for every subagent",
	`       /backends <${WORK_KINDS.join("|")}|agent> [only] <backend…>`,
	"       /backends off|on <backend…>",
	"       /backends reset [row or agent]",
	"       /backends save|load|forget <preset>        'default' loads in each new session",
	"       /backends status",
	"A backend is a name (local, parent, …) or a model Pi is signed in to: provider/model[:level].",
].join("\n");

const fail = (error: string): Result<never, string> => ({ ok: false, error });
const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

/** The backends the policy gives a name, with the parent's model first. */
export const namedBackends = (policy: ModelRoutingPolicy): readonly string[] => [
	PARENT_ENTRY,
	...Object.entries(policy.targets).flatMap(([name, target]) => (target.kind === "first-available" || name === PARENT_ENTRY ? [] : [name])),
];

/** The level a chosen model runs at when the user names none. */
export const DEFAULT_LEVEL = "high";

const LEVEL_SUFFIX = new RegExp(`:(${THINKING_LEVELS.join("|")})$`, "u");

/** One backend as a user, or the main model for one task, names it. A model's own id may end like a level. */
export function parseBackendName(word: string, { policy, models }: Pick<BackendsVocabulary, "policy" | "models">): Result<ChosenBackend, string> {
	const names = namedBackends(policy);
	if (names.includes(word)) return ok(Object.freeze({ kind: "named", name: word }));
	const isSignedIn = (name: string): boolean => models.some(({ provider, id }) => `${provider}/${id}` === name);
	const level = isSignedIn(word) ? undefined : LEVEL_SUFFIX.exec(word)?.[1];
	const parsed = parseModelReference(level === undefined ? word : word.slice(0, -level.length - 1));
	if (!parsed.ok) return fail(`No backend '${word}'. There are ${names.join(", ")}, or name a model as provider/model[:level].`);
	const model = parsed.value;
	if (!isChoosableModel(model)) return fail(`'${word}' cannot be chosen: a model id with a '/' in it is one Loom cannot route.`);
	const isKnown = isCliBackend(model.provider) ? !model.id.includes(":") : isSignedIn(canonicalModel(model));
	if (!isKnown) return fail(`Pi is not signed in to a model '${canonicalModel(model)}'. /model lists those it has.`);
	return ok(Object.freeze({ kind: "model", model, thinkingLevel: isThinkingLevel(level) ? level : DEFAULT_LEVEL }));
}

/** One or more backends, none twice, in the order given. */
function parseBackends(words: readonly string[], vocabulary: BackendsVocabulary): Result<readonly [ChosenBackend, ...ChosenBackend[]], string> {
	const backends: ChosenBackend[] = [];
	for (const word of words) {
		const backend = parseBackendName(word, vocabulary);
		if (!backend.ok) return backend;
		if (backends.some((known) => chosenName(known) === chosenName(backend.value))) return fail(`'${chosenName(backend.value)}' is named twice.`);
		backends.push(backend.value);
	}
	const [head, ...rest] = backends;
	return head === undefined ? fail(BACKENDS_USAGE) : ok(Object.freeze([head, ...rest] as const));
}

function parseRow(word: string, { agents }: BackendsVocabulary): Result<BackendsRow, string> {
	if (word === EVERYTHING.kind) return ok(EVERYTHING);
	if (isWorkKind(word)) return ok(Object.freeze({ kind: "work", work: word }));
	const agent = word.startsWith(AGENT_PREFIX) ? word.slice(AGENT_PREFIX.length) : word;
	if (agents.includes(agent)) return ok(Object.freeze({ kind: "agent", agent }));
	return fail(`'${word}' is no kind of work and no agent.\n${BACKENDS_USAGE}`);
}

/** `[use|only] <backend…>` for one row. */
function parsePick(row: BackendsRow, words: readonly string[], vocabulary: BackendsVocabulary): Result<BackendsRequest, string> {
	const [mode] = words;
	const backends = parseBackends(mode === "only" || mode === "use" ? words.slice(1) : words, vocabulary);
	return backends.ok ? ok(Object.freeze({ kind: "set", row, pick: Object.freeze({ only: mode === "only", backends: backends.value }) })) : backends;
}

const PRESET_NAME = /^[\w.-]+$/u;

export const noSuchPreset = (preset: string, saved: readonly string[]): string => `No preset '${preset}'. Saved: ${saved.join(", ") || "none"}`;

function parsePreset(kind: PresetRequest["kind"], names: readonly string[], { presets }: BackendsVocabulary): Result<BackendsRequest, string> {
	const [preset] = names;
	if (preset === undefined || names.length > 1 || !PRESET_NAME.test(preset)) return fail(`Name one preset, with letters, digits, '.', '_' and '-' only: /backends ${kind} night`);
	if (kind === "save") return ok(Object.freeze({ kind, preset }));
	if (!presets.ok) return presets;
	if (!presets.value.includes(preset)) return fail(noSuchPreset(preset, presets.value));
	return ok(Object.freeze({ kind, preset }));
}

export function parseBackendsRequest(args: string, vocabulary: BackendsVocabulary): Result<BackendsRequest, string> {
	const [verb = "status", ...rest] = args.split(/\s+/u).filter((word) => word !== "");
	switch (verb) {
		case "status":
			return rest.length === 0 ? ok(Object.freeze({ kind: verb })) : fail(BACKENDS_USAGE);
		case "reset": {
			const [name, ...more] = rest;
			if (name === undefined) return ok(Object.freeze({ kind: verb, row: null }));
			const row = more.length === 0 ? parseRow(name, vocabulary) : fail(BACKENDS_USAGE);
			return row.ok ? ok(Object.freeze({ kind: verb, row: row.value })) : row;
		}
		case "save":
		case "load":
		case "forget":
			return parsePreset(verb, rest, vocabulary);
		case "off":
		case "on": {
			const backends = parseBackends(rest, vocabulary);
			return backends.ok ? ok(Object.freeze({ kind: verb, backends: backends.value })) : backends;
		}
		case "use":
		case "only":
			return parsePick(EVERYTHING, [verb, ...rest], vocabulary);
		default: {
			const row = parseRow(verb, vocabulary);
			return row.ok ? parsePick(row.value, rest, vocabulary) : row;
		}
	}
}

/** The choice with `row` set to `pick`, or without the row for null. */
function withRow(session: SessionBackends, row: BackendsRow, pick: BackendPick | null): SessionBackends {
	if (row.kind === "everything") return Object.freeze({ ...session, everything: pick });
	const [field, key] = row.kind === "work" ? ["work", row.work] as const : ["agents", row.agent] as const;
	const { [key]: _replaced, ...others }: Readonly<Record<string, BackendPick>> = session[field];
	return Object.freeze({ ...session, [field]: Object.freeze(pick === null ? others : { ...others, [key]: pick }) });
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

/** The session's choice after `request`. Choosing a backend also switches it on; one switched off keeps its place in every row. */
export function applyChoiceRequest(session: SessionBackends, request: ChoiceRequest): SessionBackends {
	const offWithout = (backends: readonly ChosenBackend[]): readonly string[] => {
		const names = backends.map(chosenName);
		return Object.freeze(session.off.filter((name) => !names.includes(name)));
	};
	switch (request.kind) {
		case "set":
			return withRow(Object.freeze({ ...session, off: offWithout(request.pick.backends) }), request.row, request.pick);
		case "reset":
			return request.row === null ? NO_SESSION_BACKENDS : withRow(session, request.row, null);
		case "on":
			return Object.freeze({ ...session, off: offWithout(request.backends) });
		case "off":
			return Object.freeze({ ...session, off: Object.freeze([...offWithout(request.backends), ...request.backends.map(chosenName)]) });
		default:
			return assertNever(request);
	}
}

/** The words that can stand after `said`. */
function nextWords(said: readonly string[], vocabulary: BackendsVocabulary): readonly string[] {
	const rows = [EVERYTHING.kind, ...WORK_KINDS, ...vocabulary.agents.map((agent) => rowName({ kind: "agent", agent }))];
	const [verb, ...rest] = said;
	const backends = [...namedBackends(vocabulary.policy), ...vocabulary.models.map(({ provider, id }) => `${provider}/${id}`)].filter((name) => !rest.includes(name));
	switch (verb) {
		case undefined:
			return [...VERBS, ...rows];
		case "status":
			return [];
		case "reset":
			return rest.length === 0 ? rows : [];
		case "save":
		case "load":
		case "forget":
			return rest.length === 0 ? presetNames(vocabulary) : [];
		case "use":
		case "only":
		case "off":
		case "on":
			return backends;
		default:
			return rest.length === 0 ? ["only", ...backends] : backends;
	}
}

/** What can complete `prefix`. A word already typed whole is not offered: the popup would take the Enter that sends the command. */
export function backendsCompletions(prefix: string, vocabulary: BackendsVocabulary): readonly Readonly<{ value: string; label: string }>[] {
	const said = prefix.trimStart().split(/\s+/u);
	const partial = said.pop() ?? "";
	return nextWords(said, vocabulary)
		.filter((word) => word.startsWith(partial) && word !== partial)
		.map((word) => ({ value: [...said, word].join(" "), label: word }));
}
