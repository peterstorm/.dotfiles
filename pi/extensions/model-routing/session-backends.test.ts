import { describe, expect, it } from "bun:test";
import {
	chosenBackends,
	chosenName,
	hasChoice,
	isChoosableModel,
	NO_SESSION_BACKENDS,
	parseSessionBackends,
	parseSessionBackendsWire,
	picksFor,
	serializeSessionBackends,
} from "./session-backends";

const NONE = { off: [], everything: null, work: {}, agents: {} };
const row = (only: boolean, ...backends: readonly unknown[]) => ({ only, backends });
const MODEL = { model: "github-copilot/gpt-6", thinkingLevel: "high" };
const WHOLE = { off: ["gemini"], everything: row(true, "local", MODEL), work: { review: row(false, "parent") }, agents: { scout: row(false, "claude") } };

describe("the session's choice in its variable", () => {
	it("reads back exactly what it writes", () => {
		for (const wire of [NONE, WHOLE]) {
			const session = parseSessionBackends(JSON.stringify(wire));
			expect(JSON.parse(serializeSessionBackends(session))).toEqual(wire);
			expect(parseSessionBackends(serializeSessionBackends(session))).toEqual(session);
			expect(hasChoice(session)).toBe(wire !== NONE);
		}
		expect(chosenBackends(parseSessionBackends(JSON.stringify(WHOLE))).map(chosenName)).toEqual(["local", "github-copilot/gpt-6", "parent", "claude"]);
	});

	// Loom reads the same text: what either refuses, the other must refuse too (its `session-backends.test.ts`).
	it.each([
		["the shape before rows", { first: "local", off: [] }],
		["an unknown field", { ...WHOLE, extra: 1 }],
		["an empty name", { ...WHOLE, off: [""] }],
		["a row without backends", { ...NONE, everything: row(true) }],
		["a row that names one twice", { ...NONE, everything: row(true, "local", "local") }],
		["a model without a level", { ...NONE, everything: row(true, { model: "a/b" }) }],
		["a model at an unknown level", { ...NONE, everything: row(true, { model: "a/b", thinkingLevel: "huge" }) }],
		["a model id Loom cannot name", { ...NONE, everything: row(true, { model: "openrouter/a/b", thinkingLevel: "high" }) }],
		["a kind of work that is none", { ...NONE, work: { cook: row(true, "local") } }],
		["an agent without a name", { ...NONE, agents: { "": row(true, "local") } }],
		["a list", []],
	])("is no choice for %s", (_label, wire) => {
		expect(parseSessionBackendsWire(wire)).toBeUndefined();
		expect(parseSessionBackends(JSON.stringify(wire))).toBe(NO_SESSION_BACKENDS);
	});

	it("is no choice when unset or not JSON", () => {
		for (const raw of [undefined, "", "local", "{"]) expect(parseSessionBackends(raw)).toBe(NO_SESSION_BACKENDS);
		expect(isChoosableModel({ id: "a/b" })).toBe(false);
	});

	it("applies the rows of a child from the most specific down, and none by an inherited name", () => {
		const session = parseSessionBackends(JSON.stringify(WHOLE));
		const names = (child: Parameters<typeof picksFor>[1]) => picksFor(session, child).map(({ backends }) => chosenName(backends[0]));
		expect(names({ agent: "scout", work: "review" })).toEqual(["claude", "parent", "local"]);
		expect(names({ agent: "toString" })).toEqual(["local"]);
		expect(names({})).toEqual(["local"]);
	});
});
