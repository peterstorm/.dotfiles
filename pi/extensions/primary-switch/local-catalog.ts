/**
 * What Pi's catalog (pi/models.json) must say of each primary: its provider, context window, request
 * shape and reasoning levels. Pure. The tests hold the repository's catalog to it, and
 * pi/verify-agent-install.ts holds the installed one, so an entry its engine would misread fails
 * before a machine installs it.
 */
import { isRecord } from "./artex.js";
import { DUO_WARMIND_PROVIDER, PRIMARY_PROVIDER } from "./switch.js";

/** Pi's reasoning levels, weakest first. */
export const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Level = (typeof LEVELS)[number];

export type ExpectedModel = Readonly<{
	contextWindow: number;
	/** DeepSeek's own request shape, or the plain `reasoning_effort` that Mistral's and Meta's templates read. */
	thinkingFormat: "deepseek" | undefined;
	/** The levels the model's chat template knows, weakest first; Pi hides the others and defaults to the last. */
	levels: readonly [...Level[], Level];
}>;

/** Context: the ds4-native launcher's executor context, or the 400K the catalog caps Flare's 1M at
 *  (owner's choice, 2026-12-13: quality at longer contexts is unmeasured). */
const NATIVE: ExpectedModel = { contextWindow: 262_144, thinkingFormat: "deepseek", levels: ["low", "high", "max"] };
const FLARE_DEEPSEEK: ExpectedModel = { ...NATIVE, contextWindow: 400_000 };
const FLARE_NANO: ExpectedModel = { contextWindow: 400_000, thinkingFormat: undefined, levels: ["low", "high", "max"] };
const FLARE_GLIMMER: ExpectedModel = { ...FLARE_NANO, levels: ["low", "medium", "high", "xhigh"] };

/** The local catalog is exactly the primaries' served ids (switch-primary.sh), by provider. */
export const LOCAL_CATALOG: Readonly<Record<string, Readonly<Record<string, ExpectedModel>>>> = {
	[PRIMARY_PROVIDER]: {
		"deepseek-v4.1-flash-1214-trellismx-tp2": FLARE_DEEPSEEK,
		"deepseek-v4.1-flash-1214-native": NATIVE,
		"warmind-1214-native": NATIVE,
		"deepseek-v4.1-flash-1214-duo-tp2": FLARE_DEEPSEEK,
		"nemochonk-nano-95b-duo-tp1": FLARE_NANO,
		"muse-glimmer-1.5-30b-duo-tp1": FLARE_GLIMMER,
	},
	[DUO_WARMIND_PROVIDER]: {
		"warmind-1214-duo-tp2": FLARE_DEEPSEEK,
		"warmind-nano-95b-duo-tp1": FLARE_NANO,
		"warmind-glimmer-30b-duo-tp1": FLARE_GLIMMER,
	},
};

type CatalogEntry = Readonly<Record<string, unknown>>;

const entriesOf = (provider: unknown): readonly CatalogEntry[] => {
	const models: unknown = isRecord(provider) ? provider.models : undefined;
	return Array.isArray(models) ? models.map((model: unknown) => (isRecord(model) ? model : {})) : [];
};

const entryDefects = (id: string, entry: CatalogEntry, expected: ExpectedModel): readonly string[] => {
	const compat = isRecord(entry.compat) ? entry.compat : {};
	const mapped = isRecord(entry.thinkingLevelMap) ? entry.thinkingLevelMap : {};
	const strongest = expected.levels[expected.levels.length - 1];
	return [
		...(entry.contextWindow === expected.contextWindow
			? []
			: [`${id} declares ${String(entry.contextWindow)} context, expected ${expected.contextWindow}`]),
		...(entry.defaultThinkingLevel === strongest
			? []
			: [`${id} does not default to ${strongest}, the strongest level its template knows`]),
		...LEVELS.flatMap((level) => {
			// null hides a level; Pi would offer one that is merely left out.
			const known = expected.levels.includes(level);
			if (mapped[level] === (known ? level : null)) return [];
			return [known ? `${id} does not expose ${level} reasoning` : `${id} does not hide unsupported ${level} reasoning`];
		}),
		...(compat.supportsDeveloperRole === false && compat.thinkingFormat === expected.thinkingFormat
			? []
			: [`${id} does not use the system role and the ${expected.thinkingFormat ?? "plain reasoning_effort"} thinking contract its engine serves`]),
	];
};

/** Everything wrong with a catalog's `providers` object, in words; empty when it matches LOCAL_CATALOG. */
export function catalogDefects(providers: unknown): readonly string[] {
	return Object.entries(LOCAL_CATALOG).flatMap(([provider, expectedModels]) => {
		const entries = entriesOf(isRecord(providers) ? providers[provider] : undefined);
		const ids = entries.map((entry) => String(entry.id)).sort();
		const expectedIds = Object.keys(expectedModels).sort();
		if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) {
			return [`${provider} must list exactly the primaries ${expectedIds.join(", ")}; found ${ids.join(", ") || "none"}`];
		}
		return entries.flatMap((entry) => entryDefects(String(entry.id), entry, expectedModels[String(entry.id)]));
	});
}
