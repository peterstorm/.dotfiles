/**
 * What the user sees of backends: the footer, the report, and the one notice when a backend goes
 * down or comes back. Pure: index.ts observes and displays.
 */
import { formatModelBinding } from "../model-routing/model-reference.js";
import {
	backendEntries,
	backendStatus,
	CLI_BACKENDS,
	isCliBackend,
	triedBackends,
	type BackendStatus,
	type CliBackend,
	type CliRefusals,
} from "../model-routing/policy.js";
import {
	hasChoice,
	NO_SESSION_BACKENDS,
	picksFor,
	WORK_KINDS,
	type SessionBackends,
	type WorkKind,
} from "../model-routing/session-backends.js";
import type { AgentConfig } from "./agents.js";
import { rowName, type BackendsRow } from "./backends-command.js";
import { resolveSubagentRoute, routingRequest, type SubagentRoutingSnapshot } from "./model-routing.js";

/** An agent this session can start, and why each CLI backend can never do what it is there for. */
export type ViewedAgent = Pick<AgentConfig, "name" | "model" | "modelProfile" | "work"> & Readonly<{ cliRefusals: CliRefusals | undefined }>;

/** The model an agent's definition declares, where neither the policy nor the user routes it. */
const OWN_MODEL = "its own model";
const NO_BACKEND = "no backend";

/** What one agent gets now. */
export type AgentUse = Readonly<{
	agent: ViewedAgent;
	/** The backends tried for it, in order. */
	tried: readonly string[];
	/** The one it gets, or `NO_BACKEND`. */
	used: string;
	/** The one it gets while every backend is up and nothing is chosen. */
	usual: string;
}>;

/** One row: whose backends it sets, what they are, and the agents it is about. */
export type BackendsViewRow = Readonly<{
	row: BackendsRow;
	/** The backends tried, in order, without those switched off. */
	tried: readonly string[];
	/** Whether the user limited this row, or one below it, to what is named. */
	isLimited: boolean;
	/** Whether the user set this very row. */
	isSet: boolean;
	uses: readonly AgentUse[];
}>;

export type BackendsView = Readonly<{
	/** Every backend this session could use, those of its lists first. */
	statuses: readonly BackendStatus[];
	uses: readonly AgentUse[];
	/** Everything, each kind of work, and each agent with a row of its own. */
	rows: readonly BackendsViewRow[];
	session: SessionBackends;
}>;

/** Stands for the agents when none is known: one that no CLI backend takes. */
const ANY_AGENT: ViewedAgent = Object.freeze({ name: "", cliRefusals: Object.freeze({ agy: "it may use every tool", claude: "it may use every tool" }) });

/** The names of the backends that are switched off, by their own name or by what they run. */
export const switchedOff = (statuses: readonly BackendStatus[]): ReadonlySet<string> =>
	new Set(statuses.flatMap((status) => (status.kind === "unavailable" && status.cause === "switched-off" ? [status.entry] : [])));

/** Whether an `only` of the user's bears on these agents. */
export const isLimitedFor = (session: SessionBackends, { name, work }: Readonly<{ name?: string; work?: WorkKind }>): boolean =>
	picksFor(session, { agent: name, work }).some(({ only }) => only);

export function backendsView(snapshot: SubagentRoutingSnapshot, known: readonly ViewedAgent[]): BackendsView {
	const { policy, parent, backends } = snapshot;
	const session = backends?.session ?? NO_SESSION_BACKENDS;
	const unchosen: SubagentRoutingSnapshot = { ...snapshot, ...(backends ? { backends: { ...backends, session: NO_SESSION_BACKENDS } } : {}) };
	const entries = backendEntries(policy, parent, session);
	const statuses = entries.map((entry) => backendStatus(policy, entry, snapshot));
	const off = switchedOff(statuses);
	const useOf = (agent: ViewedAgent): AgentUse => {
		const own = { ...snapshot, cliRefusals: agent.cliRefusals };
		// A CLI backend that can never take this agent, or was never set up, is not what it usually gets.
		const isUsable = (name: string): boolean => {
			const entry = entries.find((candidate) => candidate.name === name);
			const status = entry && backendStatus(policy, entry, own);
			return !(status?.kind === "unavailable" && status.cause === "not-set-up");
		};
		const usual = triedBackends(policy, routingRequest(unchosen, agent));
		const tried = triedBackends(policy, routingRequest(own, agent));
		const route = resolveSubagentRoute(own, agent);
		const used = route.ok ? (route.value.audit.backend?.entry ?? tried[0] ?? OWN_MODEL) : NO_BACKEND;
		return Object.freeze({ agent, tried, used, usual: usual.find(isUsable) ?? usual[0] ?? OWN_MODEL });
	};
	const uses = (known.length > 0 ? known : [ANY_AGENT]).map(useOf);
	const rowOf = (row: BackendsRow, about: readonly AgentUse[], of: Readonly<{ name?: string; work?: WorkKind; modelProfile?: string }>, isSet: boolean): BackendsViewRow => Object.freeze({
		row,
		tried: triedBackends(policy, routingRequest(snapshot, of)).filter((name) => !off.has(name)),
		isLimited: isLimitedFor(session, of),
		isSet,
		uses: about,
	});
	// Also an agent this session does not have: its row came with a preset, and must be seen to be undone.
	const agentRows = Object.keys(session.agents).map((name) => {
		const use = uses.find(({ agent }) => agent.name === name);
		return rowOf({ kind: "agent", agent: name }, use === undefined ? [] : [use], use?.agent ?? { name }, true);
	});
	return Object.freeze({
		statuses,
		uses,
		rows: Object.freeze([
			rowOf({ kind: "everything" }, uses, {}, session.everything !== null),
			...WORK_KINDS.map((work) => rowOf({ kind: "work", work }, uses.filter(({ agent }) => agent.work === work), { work }, session.work[work] !== undefined)),
			...agentRows,
		]),
		session,
	});
}

/** The agents of `uses` by the backend they get, the one most of them get first. */
function byBackend(uses: readonly AgentUse[]): readonly (readonly [string, readonly AgentUse[]])[] {
	const groups = Map.groupBy(uses, ({ used }) => used);
	return [...groups].sort(([, first], [, second]) => second.length - first.length);
}

/** What most agents get, and each kind of work whose agents mostly get something else. */
function summary({ uses }: BackendsView): Readonly<{ main: string; others: readonly (readonly [string, string])[] }> {
	const main = byBackend(uses)[0]?.[0] ?? NO_BACKEND;
	const others = [...WORK_KINDS, undefined].flatMap((work) => {
		const most = byBackend(uses.filter(({ agent }) => agent.work === work))[0]?.[0];
		return most === undefined || most === main ? [] : [[work ?? "the rest", most] as const];
	});
	return { main, others };
}

/** Which backend subagents get, in a sentence. */
function usageLine(view: BackendsView): string {
	const { main, others } = summary(view);
	if (main === NO_BACKEND && others.length === 0) return "No backend is available: subagents are refused.";
	return `${[`Subagents use ${main}`, ...others.map(([work, backend]) => `${work}: ${backend}`)].join("; ")}.`;
}

/** A backend's name where there is little room: a model without its provider. */
const shortName = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

/** Why the backend most agents would get first is not used, when it is down or switched off. */
function firstOut({ uses, statuses }: BackendsView, main: string): string {
	const first = byBackend(uses)[0]?.[1][0]?.tried[0];
	const status = first === main ? undefined : statuses.find(({ entry }) => entry === first);
	return status?.kind === "unavailable" ? ` (${shortName(status.entry)}: ${status.reason})` : "";
}

/** The footer text: nothing while the user chose nothing and every subagent gets its usual backend. */
export function backendsStatusLine(view: BackendsView): string | undefined {
	if (!hasChoice(view.session) && view.uses.every(({ used, usual }) => used === usual)) return undefined;
	const { main, others } = summary(view);
	return `subagents: ${[shortName(main), ...others.map(([work, backend]) => `${work} ${shortName(backend)}`)].join(" · ")}${firstOut(view, main)}`;
}

const NAMED_AGENTS = 3;

const agentNames = (uses: readonly AgentUse[]): string => {
	const names = uses.map(({ agent }) => agent.name);
	return `${names.slice(0, NAMED_AGENTS).join(", ")}${names.length > NAMED_AGENTS ? ` and ${names.length - NAMED_AGENTS} more` : ""}`;
};

/** The kinds of work these agents do: what the row for everything, which is about them all, tells them apart by. */
const kindNames = (uses: readonly AgentUse[]): string => [...new Set(uses.map(({ agent }) => agent.work ?? agent.name))].join(", ");

/** What the agents of a row get now: the backend most of them get, and by name those that get another. */
export function rowUse({ row, uses }: Pick<BackendsViewRow, "row" | "uses">): string {
	const [most, ...others] = byBackend(uses);
	if (most === undefined) return row.kind === "agent" ? "no agent of this session" : "no agent does this";
	const named = row.kind === "everything" ? kindNames : agentNames;
	return `${most[0]}${others.length === 0 ? "" : ` (${others.map(([backend, those]) => `${named(those)}: ${backend}`).join("; ")})`}`;
}

/** The order a row tries its backends in. */
export const rowOrder = ({ tried, isLimited }: Pick<BackendsViewRow, "tried" | "isLimited">): string =>
	`${isLimited ? "only " : ""}${tried.join(" → ") || (isLimited ? NO_BACKEND : OWN_MODEL)}`;

/** What a CLI backend that takes implementers asks for them, whoever they are; empty when it takes none of these. */
export const implementerNote = (uses: readonly AgentUse[], provider: string | undefined): string =>
	CLI_BACKENDS.some((backend) => backend === provider && uses.some(({ agent }) => agent.work === "implement" && agent.cliRefusals?.[backend] === null))
		? "implementers only in a worktree of their own"
		: "";

/** The kinds of work a CLI backend can do for some agent of this session. */
function cliWork({ uses }: BackendsView, backend: CliBackend): string {
	const able = uses.filter(({ agent }) => agent.cliRefusals?.[backend] === null);
	const kinds = [...WORK_KINDS.filter((work) => able.some(({ agent }) => agent.work === work)), ...(able.some(({ agent }) => agent.work === undefined) ? ["others"] : [])];
	if (kinds.length === 0) return "for no agent here";
	return [`for some of: ${kinds.join(", ")}`, implementerNote(uses, backend)].filter((part) => part !== "").join("; ");
}

export function backendsReport(view: BackendsView): string {
	const { statuses, uses, rows, session } = view;
	const column = (names: readonly string[]): number => Math.max(...names.map((name) => name.length));
	const rowWidth = column(rows.map(({ row }) => rowName(row)));
	const orderWidth = column(rows.map(rowOrder));
	const rowLines = rows.map((row) => `${row.isSet ? "*" : " "} ${rowName(row.row).padEnd(rowWidth)}  ${rowOrder(row).padEnd(orderWidth)}  now ${rowUse(row)}`);
	const width = column(statuses.map(({ entry }) => entry));
	const backendLines = statuses.map((status) => {
		const name = status.entry.padEnd(width);
		if (status.kind === "unavailable") return `✗ ${name}  ${status.reason}`;
		const { provider } = status.binding.model;
		return `${uses.some(({ used }) => used === status.entry) ? "●" : "○"} ${name}  ${formatModelBinding(status.binding)}${isCliBackend(provider) ? `  ${cliWork(view, provider)}` : ""}`;
	});
	const undo = hasChoice(session) ? ["", "Changed for this session (*); /backends reset undoes it."] : [];
	return [usageLine(view), "", ...rowLines, "", ...backendLines, ...undo].join("\n");
}

/** How much of what a row is about a backend can do: all of it, some of its agents' work, or nothing for this reason. */
export type RowReach = Readonly<{ kind: "all" }> | Readonly<{ kind: "some"; able: number; of: number }> | Readonly<{ kind: "none"; reason: string }>;

/** How much of a row's work a backend on `provider` can do. Only a CLI backend is limited. */
export function rowReach({ uses }: Pick<BackendsViewRow, "uses">, provider: string | undefined): RowReach {
	const backend = CLI_BACKENDS.find((name) => name === provider);
	if (backend === undefined) return { kind: "all" };
	const refusals = uses.map(({ agent }) => (agent.cliRefusals === undefined ? "Loom, which runs it, is not loaded" : agent.cliRefusals[backend])).filter((reason) => reason !== null);
	const [reason] = refusals;
	if (reason === undefined) return { kind: "all" };
	return refusals.length === uses.length ? { kind: "none", reason } : { kind: "some", able: uses.length - refusals.length, of: uses.length };
}

/**
 * What to announce after `before`: each backend that went down or came back, among those some agent
 * tries. A backend the user switched on or off is not news, and neither is what is as usual the first
 * time it is seen: one that is up, or a CLI backend that was never set up here.
 */
export function viewChanges(
	before: BackendsView | undefined,
	after: BackendsView,
): Readonly<{ text: string; level: "info" | "warning" }> | undefined {
	const chosenOff = new Set([...switchedOff(before?.statuses ?? []), ...switchedOff(after.statuses)]);
	const watched = after.statuses.filter(({ entry }) => !chosenOff.has(entry) && after.uses.some(({ tried }) => tried.includes(entry)));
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
