/** Exact models as routing names them: `provider/id`, with the thinking level a launch gets. Pure. */
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { Result } from "./policy.js";

export const THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const);

export const isThinkingLevel = (value: unknown): value is ModelThinkingLevel =>
	typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);

const MODEL_REFERENCE = /^[^/\s*]+\/[^\s*]+$/;
const MODEL_REFERENCE_BRAND: unique symbol = Symbol("ModelReference");

export type ModelReference = Readonly<{
	provider: string;
	id: string;
	readonly [MODEL_REFERENCE_BRAND]: true;
}>;

export type ModelBinding = Readonly<{
	model: ModelReference;
	thinkingLevel?: ModelThinkingLevel;
}>;

export const canonicalModel = ({ provider, id }: Pick<ModelReference, "provider" | "id">): string => `${provider}/${id}`;

export function formatModelBinding(binding: ModelBinding): string {
	const model = canonicalModel(binding.model);
	return binding.thinkingLevel ? `${model}:${binding.thinkingLevel}` : model;
}

export function parseModelReference(raw: string): Result<ModelReference, string> {
	if (!MODEL_REFERENCE.test(raw)) return { ok: false, error: `invalid model reference ${JSON.stringify(raw)}` };
	const separator = raw.indexOf("/");
	return {
		ok: true,
		value: Object.freeze({
			provider: raw.slice(0, separator),
			id: raw.slice(separator + 1),
			[MODEL_REFERENCE_BRAND]: true as const,
		}),
	};
}

export function parseModelBinding(raw: string): Result<ModelBinding, string> {
	const match = raw.match(/^([^/\s]+)\/((?!\*)[^\s:]+)(?::(off|minimal|low|medium|high|xhigh|max))?$/);
	if (!match) return { ok: false, error: `invalid model binding ${JSON.stringify(raw)}` };
	const model = parseModelReference(`${match[1]}/${match[2]}`);
	if (!model.ok) return model;
	return {
		ok: true,
		value: Object.freeze({
			model: model.value,
			...(match[3] ? { thinkingLevel: match[3] as ModelThinkingLevel } : {}),
		}),
	};
}
