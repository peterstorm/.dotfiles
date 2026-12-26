import { describe, expect, it } from "bun:test";
import { isRecord } from "./artex";
import { catalogProviders } from "./catalog.testkit";
import { catalogDefects, LEVELS, LOCAL_CATALOG } from "./local-catalog";

const MODELS = Object.entries(LOCAL_CATALOG).flatMap(([provider, models]) =>
	Object.entries(models).map(([id, expected]) => ({ provider, id, expected })));
const GLIMMER = "muse-glimmer-1.5-30b-duo-tp1";

type Entry = Readonly<Record<string, unknown>>;

/** The repository's catalog with one provider's model list changed. */
const withModels = (provider: string, change: (models: readonly Entry[]) => readonly Entry[]): unknown => {
	const providers = catalogProviders();
	const entry = providers[provider];
	if (!isRecord(entry) || !Array.isArray(entry.models)) throw new Error(`${provider} has no model list`);
	return { ...providers, [provider]: { ...entry, models: change(entry.models.filter((model: unknown) => isRecord(model))) } };
};
const patched = (provider: string, id: string, patch: (model: Entry) => Entry): unknown =>
	withModels(provider, (models) => models.map((model) => (model.id === id ? patch(model) : model)));
const levelsOf = (model: Entry): Entry => (isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap : {});

describe("the local catalog", () => {
	it("matches what each primary's engine and template take", () => {
		expect(catalogDefects(catalogProviders())).toEqual([]);
	});

	it("offers Glimmer medium and xhigh, and no max: Meta's template has none", () => {
		const glimmer = MODELS.find(({ id }) => id === GLIMMER);
		expect(glimmer?.expected.levels).toEqual(["low", "medium", "high", "xhigh"]);
		const asMax = patched("desktop-vllm", GLIMMER, (model) => ({ ...model, defaultThinkingLevel: "max" }));
		expect(catalogDefects(asMax)).toEqual([`${GLIMMER} does not default to xhigh, the strongest level its template knows`]);
	});

	it("reports one wrong field of any primary, naming it", () => {
		for (const { provider, id, expected } of MODELS) {
			const strongest = expected.levels[expected.levels.length - 1];
			const patches: ReadonlyArray<readonly [string, (model: Entry) => Entry]> = [
				["context", (model) => ({ ...model, contextWindow: 1 })],
				[`default to ${strongest}`, (model) => ({ ...model, defaultThinkingLevel: "low" })],
				["thinking contract", (model) => ({ ...model, compat: { ...(isRecord(model.compat) ? model.compat : {}), supportsDeveloperRole: true } })],
				["thinking contract", (model) => ({ ...model, compat: { ...(isRecord(model.compat) ? model.compat : {}), thinkingFormat: "qwen" } })],
				...LEVELS.map((level) => {
					const known = expected.levels.includes(level);
					const flipped = known ? null : level;
					return [`${level} reasoning`, (model: Entry) => ({ ...model, thinkingLevelMap: { ...levelsOf(model), [level]: flipped } })] as const;
				}),
			];
			for (const [words, patch] of patches) {
				const defects = catalogDefects(patched(provider, id, patch));
				expect(defects).toHaveLength(1);
				expect(defects[0]).toContain(id);
				expect(defects[0]).toContain(words);
			}
		}
	});

	it("refuses a level that is left out rather than hidden: Pi would offer it", () => {
		const leftOut = patched("desktop-vllm", GLIMMER, (model) => {
			const { max: _max, ...rest } = levelsOf(model);
			return { ...model, thinkingLevelMap: rest };
		});
		expect(catalogDefects(leftOut)).toEqual([`${GLIMMER} does not hide unsupported max reasoning`]);
	});

	it("refuses a missing, extra or repeated model, and a catalog that is not one", () => {
		for (const provider of Object.keys(LOCAL_CATALOG)) {
			const changes: ReadonlyArray<(models: readonly Entry[]) => readonly Entry[]> = [
				(models) => models.slice(1),
				(models) => [...models, { id: "glm-5.3-native" }],
				(models) => [...models, ...models.slice(0, 1)],
				(models) => [...models, {}],
			];
			for (const change of changes) {
				const defects = catalogDefects(withModels(provider, change));
				expect(defects).toHaveLength(1);
				expect(defects[0]).toStartWith(`${provider} must list exactly the primaries`);
			}
		}
		for (const junk of [undefined, null, [], "x", { "desktop-vllm": { models: "x" } }]) {
			expect(catalogDefects(junk)).toHaveLength(Object.keys(LOCAL_CATALOG).length);
		}
	});
});
