/**
 * The screen `/backends` opens: menus over the same requests the command takes. Each menu is a pure
 * function of the view, and each choice in it carries what it does, so the flow only asks and applies.
 */
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { canonicalModel, parseModelReference, THINKING_LEVELS, type ModelReference } from "../model-routing/model-reference.js";
import type { BackendStatus } from "../model-routing/policy.js";
import { chosenBackends, chosenName, hasChoice, type BackendPick, type ChosenBackend } from "../model-routing/session-backends.js";
import {
	DEFAULT_LEVEL,
	namedBackends,
	parseBackendName,
	parseBackendsRequest,
	presetNames,
	rowName,
	type BackendsRequest,
	type BackendsRow,
	type BackendsVocabulary,
} from "./backends-command.js";
import { DEFAULT_PRESET } from "./backend-presets.js";
import { implementerNote, isLimitedFor, rowOrder, rowReach, rowUse, switchedOff, type BackendsView, type BackendsViewRow } from "./backends-view.js";

export type MenuItem<T> = Readonly<{
	label: string;
	description: string;
	/** What choosing it does; null for one that is shown and cannot be chosen. */
	value: T | null;
}>;

export type Menu<T> = Readonly<{ title: string; items: readonly MenuItem<T>[]; selected: number; isSearched: boolean }>;

/** What the screen is shown over: `look` observes afresh, so every menu tells how things are now. */
export type BackendsScreenPort = Readonly<{
	look: () => Promise<Readonly<{ view: BackendsView; vocabulary: BackendsVocabulary }>>;
	/** The value of the item the user chose, or undefined when they went back. */
	choose: <T>(menu: Menu<T>) => Promise<T | undefined>;
	askPresetName: () => Promise<string | undefined>;
	/** Carries the request out, and tells the user when it cannot. */
	apply: (request: BackendsRequest) => Promise<void>;
	refuse: (reason: string) => void;
}>;

type Look = Awaited<ReturnType<BackendsScreenPort["look"]>>;
type MainAction = Readonly<{ kind: "row"; row: BackendsRow }> | Readonly<{ kind: "agents" | "switches" | "presets" | "reset" }>;
type RowAction = Readonly<{ kind: "request"; request: BackendsRequest }> | Readonly<{ kind: "model" }>;

const menu = <T>(title: string, items: readonly MenuItem<T>[], options: Readonly<{ selected?: number; isSearched?: boolean }> = {}): Menu<T> =>
	Object.freeze({ title, items, selected: options.selected ?? 0, isSearched: options.isSearched ?? false });

export function mainMenu({ view, vocabulary }: Look, selected: number): Menu<MainAction> {
	const rows = view.rows.map((row): MenuItem<MainAction> => ({
		label: `${row.isSet ? "* " : "  "}${rowName(row.row)}`,
		description: `${rowOrder(row)}   now ${rowUse(row)}`,
		value: { kind: "row", row: row.row },
	}));
	return menu("Backends for subagents", [
		...rows,
		{ label: "  one agent…", description: "Give one agent backends of its own", value: { kind: "agents" } },
		{ label: "  on and off…", description: `Leave a backend out everywhere${view.session.off.length > 0 ? `; off now: ${view.session.off.join(", ")}` : ""}`, value: { kind: "switches" } },
		{ label: "  presets…", description: vocabulary.presets.ok ? presetNames(vocabulary).join(", ") || "Save this choice under a name" : vocabulary.presets.error, value: { kind: "presets" } },
		hasChoice(view.session)
			? { label: "  reset", description: "Undo every choice of this session", value: { kind: "reset" } }
			: { label: "  reset", description: "Nothing is changed (this also forgets recorded outages)", value: { kind: "reset" } },
	], { selected });
}

const providerOf = (status: BackendStatus | undefined, { policy }: BackendsVocabulary, name: string): string | undefined => {
	const target = Object.hasOwn(policy.targets, name) ? policy.targets[name] : undefined;
	if (target?.kind === "exact") return target.model.provider;
	return status?.kind === "available" ? status.binding.model.provider : undefined;
};

/** What a row can be set to: each backend first or alone, another model, or what is below it. */
export function rowMenu(row: BackendsViewRow, { view, vocabulary }: Look): Menu<RowAction> {
	const known: readonly ChosenBackend[] = [
		...namedBackends(vocabulary.policy).map((name) => ({ kind: "named" as const, name })),
		...chosenBackends(view.session).filter(({ kind }) => kind === "model"),
	];
	const backends = [...new Map(known.map((backend) => [chosenName(backend), backend])).values()];
	const items = [false, true].flatMap((only) => backends.map((backend): MenuItem<RowAction> => {
		const name = chosenName(backend);
		const label = only ? `only ${name}` : `${name} first`;
		const status = view.statuses.find(({ entry }) => entry === name);
		const provider = providerOf(status, vocabulary, name);
		const reach = rowReach(row, provider);
		if (reach.kind === "none") return { label, description: `cannot do this yet: ${reach.reason}`, value: null };
		const limit = reach.kind === "some" ? `can do ${reach.able} of these ${reach.of} agents` : "";
		const state = status?.kind === "unavailable" ? `now: ${status.reason}` : "";
		const rule = only ? "or refuse" : "then the ones below";
		return { label, description: [rule, limit, implementerNote(row.uses, provider), state].filter((part) => part !== "").join("; "), value: { kind: "request", request: { kind: "set", row: row.row, pick: { only, backends: [backend] } } } };
	}));
	const clear: readonly MenuItem<RowAction>[] = row.isSet
		? [{ label: "clear", description: "Back to what is set below this row", value: { kind: "request", request: { kind: "reset", row: row.row } } }]
		: [];
	return menu(`Backends for ${rowName(row.row)}: ${rowOrder(row)}`, [
		...clear,
		...items,
		{ label: "another model…", description: "Any model Pi is signed in to", value: { kind: "model" } },
	]);
}

export const agentsMenu = ({ view }: Look): Menu<BackendsViewRow> => {
	const off = switchedOff(view.statuses);
	return menu("Which agent?", view.uses.filter(({ agent }) => agent.name !== "").map((use): MenuItem<BackendsViewRow> => ({
		label: use.agent.name,
		description: `${use.agent.work ?? "other work"}   now ${use.used}`,
		value: {
			row: { kind: "agent", agent: use.agent.name },
			tried: use.tried.filter((name) => !off.has(name)),
			isLimited: isLimitedFor(view.session, use.agent),
			isSet: Object.hasOwn(view.session.agents, use.agent.name),
			uses: [use],
		},
	})), { isSearched: true });
};

export const modelsMenu = ({ vocabulary }: Look): Menu<ModelReference> =>
	menu("Which model?", vocabulary.models.flatMap(({ provider, id }): MenuItem<ModelReference>[] => {
		const model = parseModelReference(`${provider}/${id}`);
		return model.ok ? [{ label: canonicalModel(model.value), description: "", value: model.value }] : [];
	}), { isSearched: true });

export const levelsMenu = (model: ModelReference): Menu<ModelThinkingLevel> =>
	menu(`Thinking level for ${canonicalModel(model)}`, THINKING_LEVELS.map((level) => ({ label: level, description: "", value: level })), { selected: THINKING_LEVELS.indexOf(DEFAULT_LEVEL) });

export const orderMenu = (row: BackendsRow, backend: ChosenBackend): Menu<BackendPick> => {
	const name = chosenName(backend);
	return menu(`${name} for ${rowName(row)}`, [
		{ label: `${name} first`, description: "then the ones below", value: { only: false, backends: [backend] } },
		{ label: `only ${name}`, description: "or refuse", value: { only: true, backends: [backend] } },
	]);
};

export const switchesMenu = ({ view, vocabulary }: Look): Menu<BackendsRequest> => {
	const models = chosenBackends(view.session).filter(({ kind }) => kind === "model");
	const listed = [...namedBackends(vocabulary.policy).map((name) => ({ kind: "named" as const, name })), ...models];
	// A model that was switched off and then taken out of every row is still off, and only shown here.
	const others = view.session.off.filter((name) => !listed.some((backend) => chosenName(backend) === name)).flatMap((name) => {
		const backend = parseBackendName(name, vocabulary);
		return backend.ok ? [backend.value] : [];
	});
	const backends = [...listed, ...others];
	return menu("Switch a backend on or off", backends.map((backend): MenuItem<BackendsRequest> => {
		const isOff = view.session.off.includes(chosenName(backend));
		return { label: chosenName(backend), description: isOff ? "off: switch it on" : "on: switch it off", value: { kind: isOff ? "on" : "off", backends: [backend] } };
	}));
};

export const presetsMenu = ({ view, vocabulary }: Look): Menu<BackendsRequest | "save"> => menu<BackendsRequest | "save">("Presets", [
	hasChoice(view.session)
		? { label: "save as…", description: `Save this choice; '${DEFAULT_PRESET}' loads in each new session`, value: "save" }
		: { label: "save as…", description: "Nothing is chosen in this session yet", value: null },
	...presetNames(vocabulary).map((preset): MenuItem<BackendsRequest> => ({ label: `load ${preset}`, description: "In place of this session's choice", value: { kind: "load", preset } })),
	...presetNames(vocabulary).map((preset): MenuItem<BackendsRequest> => ({ label: `forget ${preset}`, description: "Delete the preset", value: { kind: "forget", preset } })),
]);

/** The model, level and order the user picks for a row, or undefined when they went back. */
async function chooseModel(port: BackendsScreenPort, row: BackendsRow, look: Look): Promise<BackendsRequest | undefined> {
	const model = await port.choose(modelsMenu(look));
	if (model === undefined) return undefined;
	const thinkingLevel = await port.choose(levelsMenu(model));
	if (thinkingLevel === undefined) return undefined;
	const pick = await port.choose(orderMenu(row, { kind: "model", model, thinkingLevel }));
	return pick === undefined ? undefined : { kind: "set", row, pick };
}

async function setRow(port: BackendsScreenPort, row: BackendsViewRow, look: Look): Promise<BackendsRequest | undefined> {
	const action = await port.choose(rowMenu(row, look));
	if (action === undefined) return undefined;
	return action.kind === "request" ? action.request : chooseModel(port, row.row, look);
}

async function choosePreset(port: BackendsScreenPort, look: Look): Promise<BackendsRequest | undefined> {
	const action = await port.choose(presetsMenu(look));
	if (action !== "save") return action;
	const name = await port.askPresetName();
	if (name === undefined) return undefined;
	const request = parseBackendsRequest(`save ${name}`, look.vocabulary);
	if (request.ok) return request.value;
	port.refuse(request.error);
	return undefined;
}

/** The request behind one choice of the main menu, or undefined when the user went back from it. */
async function requestFor(port: BackendsScreenPort, action: MainAction, look: Look): Promise<BackendsRequest | undefined> {
	switch (action.kind) {
		case "row": {
			const row = look.view.rows.find((candidate) => rowName(candidate.row) === rowName(action.row));
			return row === undefined ? undefined : setRow(port, row, look);
		}
		case "agents": {
			const row = await port.choose(agentsMenu(look));
			return row === undefined ? undefined : setRow(port, row, look);
		}
		case "switches":
			return port.choose(switchesMenu(look));
		case "presets":
			return choosePreset(port, look);
		case "reset":
			return { kind: "reset", row: null };
		default:
			return assertNever(action);
	}
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

/** Shows the main menu until the user leaves it. */
export async function runBackendsScreen(port: BackendsScreenPort): Promise<void> {
	let selected = 0;
	for (;;) {
		const look = await port.look();
		const main = mainMenu(look, selected);
		const action = await port.choose(main);
		if (action === undefined) return;
		selected = main.items.findIndex(({ value }) => value === action);
		const request = await requestFor(port, action, look);
		if (request !== undefined) await port.apply(request);
	}
}
