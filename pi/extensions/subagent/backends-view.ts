/**
 * The `/backends` command and what the user sees of backends: the status line, the report, and the
 * one notice when a backend goes down or comes back. Pure: index.ts observes and displays.
 */
import {
	backendEntries,
	backendStatus,
	formatModelBinding,
	isCliBackend,
	NO_SESSION_BACKENDS,
	sessionBackendEntries,
	type BackendStatus,
	type CliBackend,
	type ModelRoutingPolicy,
	type Result,
	type SessionBackends,
} from "../model-routing/policy.js";
import type { SubagentRoutingSnapshot } from "./model-routing.js";

/** The subagents a CLI backend can take; any other takes every one. */
type Limit = Readonly<{ row: string; short: string; sentence: string }>;
const LIMITS: Readonly<Record<CliBackend, Limit>> = Object.freeze({
	agy: Object.freeze({ row: "only for subagents that just read", short: "to read", sentence: "Subagents that only read" }),
	claude: Object.freeze({
		row: "only for subagents that just read, and implementers in a worktree of their own",
		short: "to read or implement",
		sentence: "Subagents that only read, and implementers in a worktree of their own,",
	}),
});

const limitOf = (status: BackendStatus | undefined): Limit | undefined =>
	status?.kind === "available" && isCliBackend(status.binding.model.provider) ? LIMITS[status.binding.model.provider] : undefined;

/**
 * Every backend this session's subagents can use, in the order tried, and which one they get now:
 * `current` when it takes what they do, `others` when they do more than a CLI backend takes.
 */
export type BackendsView = Readonly<{
	statuses: readonly BackendStatus[];
	current: string | undefined;
	others: string | undefined;
	session: SessionBackends;
}>;

export function backendsView(snapshot: SubagentRoutingSnapshot): BackendsView {
	const session = snapshot.backends?.session ?? NO_SESSION_BACKENDS;
	const statuses = sessionBackendEntries(snapshot.policy, snapshot.parent).map((entry) => backendStatus(snapshot.policy, entry, snapshot));
	const ordered = [
		...statuses.filter(({ entry }) => entry === session.first),
		...statuses.filter(({ entry }) => entry !== session.first),
	];
	return Object.freeze({
		statuses: Object.freeze(ordered),
		current: ordered.find(({ kind }) => kind === "available")?.entry,
		others: ordered.find((status) => status.kind === "available" && limitOf(status) === undefined)?.entry,
		session,
	});
}

/** Which backend subagents get, in a sentence. */
function usageLine({ statuses, current, others }: BackendsView): string {
	if (current === undefined) return "No backend is available: subagents are refused.";
	const limit = limitOf(statuses.find(({ entry }) => entry === current));
	if (limit === undefined) return `Subagents use ${current}.`;
	return `${limit.sentence} use ${current}; the others ${others === undefined ? "are refused" : `use ${others}`}.`;
}

/** The footer text: nothing while every subagent gets the first backend. */
export function backendsStatusLine({ statuses, current, others }: BackendsView): string | undefined {
	const [first] = statuses;
	if (first === undefined || (first.entry === current && current === others)) return undefined;
	const limit = limitOf(statuses.find(({ entry }) => entry === current));
	const used = limit === undefined ? (current ?? "no backend") : `${current} ${limit.short}, ${others ?? "no backend"} for the rest`;
	return `subagents: ${used}${first.kind === "available" ? "" : ` (${first.entry}: ${first.reason})`}`;
}

export function backendsReport(view: BackendsView): string {
	const { statuses, current, session } = view;
	if (statuses.length === 0) return "No firstAvailable list in model-routing.json applies to this session's model: subagents have one fixed route and no fallback.";
	const width = Math.max(...statuses.map(({ entry }) => entry.length));
	const rows = statuses.map((status) => {
		const limit = limitOf(status);
		const name = status.entry.padEnd(width);
		if (status.kind === "unavailable") return `✗ ${name}  ${status.reason}`;
		return `${status.entry === current ? "●" : "○"} ${name}  ${formatModelBinding(status.binding)}${limit === undefined ? "" : `  ${limit.row}`}`;
	});
	const chosen = session.first !== null || session.off.length > 0;
	return [usageLine(view), ...rows, ...(chosen ? ["Changed for this session; /backends reset undoes it."] : [])].join("\n");
}

/**
 * What to announce after `before`: each backend that went down or came back. A backend the user
 * switched on or off is not news, and neither is what is as usual the first time it is seen: one that
 * is up, or a CLI backend that was never set up here.
 */
export function viewChanges(
	before: BackendsView | undefined,
	after: BackendsView,
): Readonly<{ text: string; level: "info" | "warning" }> | undefined {
	const chosenOff = new Set([...(before?.session.off ?? []), ...after.session.off]);
	const watched = after.statuses.filter(({ entry }) => !chosenOff.has(entry));
	const wasUp = (entry: string): boolean => before?.statuses.find((status) => status.entry === entry)?.kind !== "unavailable";
	const isUsual = (status: BackendStatus): boolean => before === undefined && status.kind === "unavailable" && status.cause === "not-set-up";
	const down = watched.flatMap((status) => (status.kind === "unavailable" && wasUp(status.entry) && !isUsual(status) ? [status] : []));
	const back = watched.filter((status) => status.kind === "available" && !wasUp(status.entry));
	if (down.length === 0 && back.length === 0) return undefined;
	const text = [
		...down.map(({ entry, reason }) => `Backend ${entry} is unavailable: ${reason}.`),
		...back.map(({ entry }) => `Backend ${entry} is available again.`),
		usageLine(after),
	].join(" ");
	return Object.freeze({ text, level: down.length > 0 ? "warning" : "info" });
}

const ENTRY_VERBS = ["use", "off", "on"] as const;
type EntryVerb = (typeof ENTRY_VERBS)[number];

export type BackendsRequest =
	| Readonly<{ kind: "status" }>
	| Readonly<{ kind: "reset" }>
	| Readonly<{ kind: EntryVerb; entry: string }>;

const isEntryVerb = (word: string): word is EntryVerb => ENTRY_VERBS.some((verb) => verb === word);

const entryNames = (policy: ModelRoutingPolicy): readonly string[] => backendEntries(policy).map(({ name }) => name);

export function parseBackendsRequest(args: string, policy: ModelRoutingPolicy): Result<BackendsRequest, string> {
	const [verb = "status", ...names] = args.trim().split(/\s+/u).filter((word) => word !== "");
	const [entry] = names;
	if ((verb === "status" || verb === "reset") && entry === undefined) return { ok: true, value: Object.freeze({ kind: verb }) };
	if (!isEntryVerb(verb) || entry === undefined || names.length > 1) {
		return { ok: false, error: "Usage: /backends [status | use <name> | off <name> | on <name> | reset]" };
	}
	const known = entryNames(policy);
	if (!known.includes(entry)) return { ok: false, error: `No backend '${entry}'. model-routing.json lists: ${known.join(", ") || "none"}` };
	return { ok: true, value: Object.freeze({ kind: verb, entry }) };
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

/** The session's choice after `request`. Using a backend also switches it on; switching the first one off drops it as first. */
export function applyBackendsRequest(session: SessionBackends, request: BackendsRequest): SessionBackends {
	switch (request.kind) {
		case "status":
			return session;
		case "reset":
			return NO_SESSION_BACKENDS;
		case "use":
			return Object.freeze({ first: request.entry, off: session.off.filter((entry) => entry !== request.entry) });
		case "on":
			return Object.freeze({ ...session, off: session.off.filter((entry) => entry !== request.entry) });
		case "off":
			return Object.freeze({
				first: session.first === request.entry ? null : session.first,
				off: [...session.off.filter((entry) => entry !== request.entry), request.entry],
			});
		default:
			return assertNever(request);
	}
}

/** The value `parseSessionBackends` reads back; undefined for no choice. */
export const serializeSessionBackends = ({ first, off }: SessionBackends): string | undefined =>
	first === null && off.length === 0 ? undefined : JSON.stringify({ first, off });

export function backendsCompletions(policy: ModelRoutingPolicy, prefix: string): readonly Readonly<{ value: string; label: string }>[] {
	const all = ["status", "reset", ...ENTRY_VERBS.flatMap((verb) => entryNames(policy).map((name) => `${verb} ${name}`))];
	return all.filter((value) => value.startsWith(prefix.trimStart())).map((value) => ({ value, label: value }));
}
