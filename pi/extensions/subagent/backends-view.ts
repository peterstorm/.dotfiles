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
	type ModelReference,
	type ModelRoutingPolicy,
	type Result,
	type SessionBackends,
} from "../model-routing/policy.js";
import type { SubagentRoutingSnapshot } from "./model-routing.js";

/** The kinds of subagent, as far as backends tell them apart, and how each is named in a sentence. */
const WORK = ["reading", "implementing", "other"] as const;
type Work = (typeof WORK)[number];
const NAMES: Readonly<Record<Work, string>> = Object.freeze({
	reading: "subagents that only read",
	implementing: "implementers in a worktree of their own",
	other: "the others",
});
const VERBS: Readonly<Record<Work, string>> = Object.freeze({ reading: "read", implementing: "implement", other: "the rest" });

/** What a CLI backend can take; any other takes everything. */
const CLI_WORK: Readonly<Record<CliBackend, readonly Work[]>> = Object.freeze({ agy: ["reading"], claude: ["reading", "implementing"] });

const workOf = ({ provider }: ModelReference): readonly Work[] => (isCliBackend(provider) ? CLI_WORK[provider] : WORK);

/** Every backend this session's subagents can use, in the order tried, and the one each kind of subagent gets now. */
export type BackendsView = Readonly<{
	statuses: readonly BackendStatus[];
	used: Readonly<Record<Work, string | undefined>>;
	session: SessionBackends;
}>;

export function backendsView(snapshot: SubagentRoutingSnapshot): BackendsView {
	const session = snapshot.backends?.session ?? NO_SESSION_BACKENDS;
	const statuses = sessionBackendEntries(snapshot.policy, snapshot.parent).map((entry) => backendStatus(snapshot.policy, entry, snapshot));
	const ordered = [
		...statuses.filter(({ entry }) => entry === session.first),
		...statuses.filter(({ entry }) => entry !== session.first),
	];
	const firstFor = (work: Work): string | undefined =>
		ordered.find((status) => status.kind === "available" && workOf(status.binding.model).includes(work))?.entry;
	return Object.freeze({
		statuses: Object.freeze(ordered),
		used: Object.freeze({ reading: firstFor("reading"), implementing: firstFor("implementing"), other: firstFor("other") }),
		session,
	});
}

type Share = Readonly<{ entry: string | undefined; works: readonly Work[] }>;

/** The backends in use, each with the kinds of subagent it gets. What implementers share with the others goes without saying. */
function sharesOf({ used }: BackendsView): readonly Share[] {
	const named = WORK.filter((work) => work !== "implementing" || used.implementing !== used.other);
	return [...new Set(named.map((work) => used[work]))].map((entry) => ({ entry, works: named.filter((work) => used[work] === entry) }));
}

/** Which backend subagents get, in a sentence. */
function usageLine(view: BackendsView): string {
	const shares = sharesOf(view);
	if (shares.length === 1) {
		const [{ entry }] = shares;
		return entry === undefined ? "No backend is available: subagents are refused." : `Subagents use ${entry}.`;
	}
	const line = shares.map(({ entry, works }) => `${works.map((work) => NAMES[work]).join(" and ")} ${entry === undefined ? "are refused" : `use ${entry}`}`).join("; ");
	return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

/** The footer text: nothing while every subagent gets the first backend. */
export function backendsStatusLine(view: BackendsView): string | undefined {
	const [first] = view.statuses;
	const shares = sharesOf(view);
	if (first === undefined || (shares.length === 1 && shares[0].entry === first.entry)) return undefined;
	const named = ({ entry = "no backend", works }: Share): string =>
		shares.length === 1 ? entry : `${entry} ${works.includes("other") ? "for" : "to"} ${works.map((work) => VERBS[work]).join(" or ")}`;
	const used = shares.map(named).join(", ");
	return `subagents: ${used}${first.kind === "available" ? "" : ` (${first.entry}: ${first.reason})`}`;
}

export function backendsReport(view: BackendsView): string {
	const { statuses, used, session } = view;
	if (statuses.length === 0) return "No firstAvailable list in model-routing.json applies to this session's model: subagents have one fixed route and no fallback.";
	const width = Math.max(...statuses.map(({ entry }) => entry.length));
	const rows = statuses.map((status) => {
		const name = status.entry.padEnd(width);
		if (status.kind === "unavailable") return `✗ ${name}  ${status.reason}`;
		const works = workOf(status.binding.model);
		const limit = works.length === WORK.length ? "" : `  only for ${works.map((work) => NAMES[work]).join(" and ")}`;
		return `${Object.values(used).includes(status.entry) ? "●" : "○"} ${name}  ${formatModelBinding(status.binding)}${limit}`;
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
