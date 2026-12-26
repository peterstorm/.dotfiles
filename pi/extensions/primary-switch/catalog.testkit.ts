/**
 * Test helper: Pi's catalog (pi/models.json) and its providers, parsed from the file, never cast.
 * switch.test.ts and artex.test.ts read model ids, base URLs and context windows through it, and
 * local-catalog.test.ts the whole.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "./artex";

const CATALOG = join(import.meta.dir, "../../models.json");

/** The catalog's providers by name; empty when the file has none. */
export function catalogProviders(): Readonly<Record<string, unknown>> {
	const root: unknown = JSON.parse(readFileSync(CATALOG, "utf8"));
	const providers = isRecord(root) ? root.providers : undefined;
	return isRecord(providers) ? providers : {};
}

/** A provider's entry, or undefined when the catalog has no such provider. */
export function catalogProvider(name: string): Readonly<Record<string, unknown>> | undefined {
	const provider = catalogProviders()[name];
	return isRecord(provider) ? provider : undefined;
}

/** A provider's model entries that are objects. */
export function catalogModels(name: string): ReadonlyArray<Readonly<Record<string, unknown>>> {
	const models: unknown = catalogProvider(name)?.models;
	return Array.isArray(models) ? models.filter((model: unknown) => isRecord(model)) : [];
}
