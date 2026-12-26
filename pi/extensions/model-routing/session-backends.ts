/**
 * What the user chose for this session with `/backends`: which backends its subagents try, by kind
 * of work and by agent. Pure.
 *
 * The choice travels in a session variable, and Loom reads it there with its own parser (its
 * `core/session-backends.ts` and ADR-0190), so its shape is a contract between the two. A choice
 * layers on the list the policy gives a child: the one for its agent on the one for its kind of
 * work, on the one for everything.
 */
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { canonicalModel, isThinkingLevel, parseModelReference, type ModelReference } from "./model-reference.js";

/** The kinds of work a subagent is started for: the rows the user sets backends for. */
export const WORK_KINDS = Object.freeze(["explore", "plan", "implement", "review", "verify"] as const);
export type WorkKind = (typeof WORK_KINDS)[number];

export const isWorkKind = (value: unknown): value is WorkKind => (WORK_KINDS as readonly unknown[]).includes(value);

/** One backend the user chose: an entry by the name the policy gives it, or an exact model. */
export type ChosenBackend =
	| Readonly<{ kind: "named"; name: string }>
	| Readonly<{ kind: "model"; model: ModelReference; thinkingLevel: ModelThinkingLevel }>;

/** The backends chosen for one row, in the order tried: before the ones below them, or instead of them. */
export type BackendPick = Readonly<{ only: boolean; backends: readonly [ChosenBackend, ...ChosenBackend[]] }>;

export type SessionBackends = Readonly<{
	/** Entries no subagent may use, by name. */
	off: readonly string[];
	everything: BackendPick | null;
	work: Readonly<Partial<Record<WorkKind, BackendPick>>>;
	agents: Readonly<Record<string, BackendPick>>;
}>;

/** No choice made: every subagent follows the policy. */
export const NO_SESSION_BACKENDS: SessionBackends = Object.freeze({
	off: Object.freeze([]),
	everything: null,
	work: Object.freeze({}),
	agents: Object.freeze({}),
});

/** The environment variable the choice is kept in, so subagents and Loom's helper processes inherit it. */
export const SESSION_BACKENDS_VARIABLE = "PI_BACKENDS_SESSION";

/** The name an entry is listed, switched off and reported by. */
export const chosenName = (backend: ChosenBackend): string =>
	backend.kind === "named" ? backend.name : canonicalModel(backend.model);

/** The picks that apply to a child, the most specific first. */
export function picksFor(
	{ everything, work, agents }: SessionBackends,
	child: Readonly<{ agent?: string; work?: WorkKind }>,
): readonly BackendPick[] {
	const byAgent = child.agent !== undefined && Object.hasOwn(agents, child.agent) ? agents[child.agent] : undefined;
	const byWork = child.work === undefined ? undefined : work[child.work];
	return [byAgent, byWork, everything ?? undefined].filter((pick) => pick !== undefined);
}

/** Every backend any row of the choice names. */
export const chosenBackends = ({ everything, work, agents }: SessionBackends): readonly ChosenBackend[] =>
	[everything, ...Object.values(work), ...Object.values(agents)].flatMap((pick) => pick?.backends ?? []);

export const hasChoice = (session: SessionBackends): boolean => session.off.length > 0 || chosenBackends(session).length > 0;

/**
 * The entries `picks` leave of `listed`, in the order tried. Each pick puts its own backends before
 * the entries below it, or in their place when it is an `only`; an entry is tried once, where it comes first.
 */
export function layeredEntries<Entry extends Readonly<{ name: string }>>(
	picks: readonly BackendPick[],
	listed: readonly Entry[],
	entryOf: (backend: ChosenBackend) => Entry,
): readonly Entry[] {
	return picks.reduceRight<readonly Entry[]>((below, { only, backends }) => {
		const chosen = backends.map(entryOf);
		return only ? chosen : [...chosen, ...below.filter(({ name }) => chosen.every((entry) => entry.name !== name))];
	}, listed);
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

const hasExactly = (record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
	Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));

/** Whether both programs can name this model: Loom reads exactly one `/`. */
export const isChoosableModel = ({ id }: Pick<ModelReference, "id">): boolean => !id.includes("/");

function parseChosenBackend(raw: unknown): ChosenBackend | undefined {
	if (isName(raw)) return Object.freeze({ kind: "named", name: raw });
	if (!isRecord(raw) || !hasExactly(raw, ["model", "thinkingLevel"]) || typeof raw.model !== "string" || !isThinkingLevel(raw.thinkingLevel)) return undefined;
	const model = parseModelReference(raw.model);
	return model.ok && isChoosableModel(model.value) ? Object.freeze({ kind: "model", model: model.value, thinkingLevel: raw.thinkingLevel }) : undefined;
}

/** One row: at least one backend, none twice. */
function parsePick(raw: unknown): BackendPick | undefined {
	if (!isRecord(raw) || !hasExactly(raw, ["only", "backends"]) || typeof raw.only !== "boolean" || !Array.isArray(raw.backends)) return undefined;
	const wire: readonly unknown[] = raw.backends;
	const backends = wire.map(parseChosenBackend).filter((backend) => backend !== undefined);
	const [head, ...rest] = backends;
	if (head === undefined || backends.length !== wire.length || new Set(backends.map(chosenName)).size !== wire.length) return undefined;
	return Object.freeze({ only: raw.only, backends: Object.freeze([head, ...rest] as const) });
}

/** The rows of one map, or undefined when a key or a row is not one. */
function parsePicks(raw: unknown, isRow: (key: string) => boolean): Readonly<Record<string, BackendPick>> | undefined {
	if (!isRecord(raw)) return undefined;
	const rows = Object.entries(raw).flatMap(([key, value]) => {
		const pick = isRow(key) ? parsePick(value) : undefined;
		return pick === undefined ? [] : [[key, pick] as const];
	});
	return rows.length === Object.keys(raw).length ? Object.freeze(Object.fromEntries(rows)) : undefined;
}

/** A choice from its wire form, or undefined for anything `sessionBackendsWire` does not write. */
export function parseSessionBackendsWire(raw: unknown): SessionBackends | undefined {
	if (!isRecord(raw) || !hasExactly(raw, ["off", "everything", "work", "agents"]) || !Array.isArray(raw.off)) return undefined;
	const off: readonly unknown[] = raw.off;
	const everything = raw.everything === null ? null : parsePick(raw.everything);
	const work = parsePicks(raw.work, isWorkKind);
	const agents = parsePicks(raw.agents, isName);
	if (!off.every(isName) || everything === undefined || work === undefined || agents === undefined) return undefined;
	return Object.freeze({ off: Object.freeze([...off]), everything, work, agents });
}

/** The choice in the session variable. Unset, or not what `serializeSessionBackends` writes, is no choice. */
export function parseSessionBackends(raw: string | undefined): SessionBackends {
	if (raw === undefined) return NO_SESSION_BACKENDS;
	try {
		const wire: unknown = JSON.parse(raw);
		return parseSessionBackendsWire(wire) ?? NO_SESSION_BACKENDS;
	} catch {
		// Not JSON, so not a choice this launcher wrote.
		return NO_SESSION_BACKENDS;
	}
}

const pickWire = ({ only, backends }: BackendPick) => ({
	only,
	backends: backends.map((backend) => (backend.kind === "named" ? backend.name : { model: canonicalModel(backend.model), thinkingLevel: backend.thinkingLevel })),
});

const picksWire = (picks: Readonly<Record<string, BackendPick>>) =>
	Object.fromEntries(Object.entries(picks).map(([row, pick]) => [row, pickWire(pick)]));

/** The plain JSON value `parseSessionBackendsWire` reads back. */
export const sessionBackendsWire = ({ off, everything, work, agents }: SessionBackends) => ({
	off,
	everything: everything === null ? null : pickWire(everything),
	work: picksWire(work),
	agents: picksWire(agents),
});

export const serializeSessionBackends = (session: SessionBackends): string => JSON.stringify(sessionBackendsWire(session));
