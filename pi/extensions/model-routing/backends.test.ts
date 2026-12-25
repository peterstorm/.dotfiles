import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	callOutageBook,
	classifyOutage,
	fileOutageBook,
	observeBackends,
	parseOutages,
	parseSessionBackends,
	serializeOutages,
	type OutageBook,
} from "./backends";
import { NO_SESSION_BACKENDS, outageEnd } from "./policy";

const NOW = 1_000_000;
const MINUTE = 60_000;

describe("classifyOutage", () => {
	it.each([
		["429 quota exceeded", "usage limit reached", 15],
		["You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.", "usage limit reached", 42],
		["Error: 429 Too Many Requests", "rate limited", 2],
		["Connection error.: connect EHOSTUNREACH 192.0.2.1:8000", "unreachable", 1],
		["Connection error.: connect ECONNREFUSED 192.0.2.1:8000", "unreachable", 1],
		["Request timed out.: Connect Timeout Error (UND_ERR_CONNECT_TIMEOUT)", "unreachable", 1],
		["terminated: read ETIMEDOUT", "unreachable", 1],
		["terminated: other side closed", "unreachable", 1],
		["getaddrinfo ENOTFOUND api.example.test", "unreachable", 1],
		["No API key found for \"openai-codex\"", "login refused", 5],
		["401 Unauthorized", "login refused", 5],
		["529 overloaded_error", "server unavailable", 1],
	])("reads %s as an outage", (message, reason, minutes) => {
		expect(classifyOutage(message, NOW)).toEqual({ reason, until: NOW + minutes * MINUTE });
	});

	it.each([
		"Operation aborted",
		"github-copilot API error (400)",
		"This model's maximum context length is 50300 tokens",
		"Output token limit reached",
		"The response was filtered",
		"",
	])("leaves %p as the task's own failure", (message) => {
		expect(classifyOutage(message, NOW)).toBeUndefined();
	});

	it("bounds a stated reset time", () => {
		expect(classifyOutage("usage limit. Try again in 0 min", NOW)?.until).toBe(NOW + MINUTE);
		expect(classifyOutage("usage limit. Try again in 99999999 min", NOW)?.until).toBe(NOW + 8 * 24 * 60 * MINUTE);
	});
});

describe("the outage file and the session's choice", () => {
	it("reads back exactly what it writes, without the outages that have ended", () => {
		const text = serializeOutages({ a: { reason: "x", until: NOW + 1 }, b: { reason: "y", until: NOW } });
		expect(parseOutages(text, NOW)).toEqual({ a: { reason: "x", until: NOW + 1 } });
	});

	it.each([undefined, "", "{", "[]", '{"schemaVersion":2,"outages":{}}', '{"schemaVersion":1,"outages":{"a":{"reason":"x"}}}'])(
		"knows no outage from %p", (raw) => { expect(parseOutages(raw, NOW)).toEqual({}); });

	it("reads a choice, and anything else as none", () => {
		expect(parseSessionBackends('{"first":"parent","off":["local"]}')).toEqual({ first: "parent", off: ["local"] });
		for (const raw of [undefined, "", "parent", '{"first":"a"}', '{"first":null,"off":[1]}', '{"first":null,"off":[],"x":1}']) {
			expect(parseSessionBackends(raw)).toEqual(NO_SESSION_BACKENDS);
		}
	});
});

it("tells when an outage ends in local time, with the date once that is a day away", () => {
	const noon = new Date(2026, 11, 25, 12, 0).getTime();
	expect(outageEnd(new Date(2026, 11, 25, 14, 5).getTime(), noon)).toBe("14:05");
	expect(outageEnd(new Date(2026, 11, 28, 9, 30).getTime(), noon)).toBe("2026-12-28 09:30");
});

describe("the outage books", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "backend-outages-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const outage = { reason: "usage limit reached", until: NOW + MINUTE };

	it("shares a recorded outage until it ends, keeps the others, and clears", () => {
		let now = NOW;
		const book = fileOutageBook(dir, () => now);
		expect(book.current()).toEqual({});
		book.record("a", outage);
		book.record("b", { ...outage, until: NOW + 2 * MINUTE });
		expect(Object.keys(fileOutageBook(dir, () => now).current())).toEqual(["a", "b"]);
		expect(readdirSync(join(dir, "cache"))).toEqual(["backend-outages.json"]);
		now = NOW + MINUTE;
		expect(Object.keys(book.current())).toEqual(["b"]);
		book.clear();
		book.clear();
		expect(book.current()).toEqual({});
	});

	it("replaces a file it cannot parse", () => {
		mkdirSync(join(dir, "cache"));
		writeFileSync(join(dir, "cache", "backend-outages.json"), "{");
		const book = fileOutageBook(dir, () => NOW);
		book.record("a", outage);
		expect(book.current()).toEqual({ a: outage });
	});

	it("keeps a probed provider's outage inside the call and shares every other", () => {
		const shared = fileOutageBook(dir, () => NOW);
		const call = callOutageBook(shared, (provider) => provider === "desktop-vllm");
		call.record("desktop-vllm", outage);
		call.record("openai-codex", outage);
		expect(Object.keys(call.current()).sort()).toEqual(["desktop-vllm", "openai-codex"]);
		expect(shared.current()).toEqual({ "openai-codex": outage });
	});

	it("still holds an outage it could not share", () => {
		const broken: OutageBook = { current: () => ({}), record: () => { throw new Error("disk full"); }, clear: () => {} };
		const call = callOutageBook(broken, () => false);
		call.record("a", outage);
		expect(call.current()).toEqual({ a: outage });
	});

	it("proves a login only by one Pi saved", () => {
		const sources: Record<string, { configured: boolean; source?: string }> = {
			stored: { configured: true, source: "stored" },
			unresolved: { configured: false, source: "stored" },
			key: { configured: true, source: "models_json_key" },
			command: { configured: true, source: "models_json_command" },
			environment: { configured: true, source: "environment" },
			none: { configured: false },
		};
		const observed = observeBackends(Object.keys(sources), { getProviderAuthStatus: (provider) => sources[provider] }, fileOutageBook(dir), {});
		expect(observed.logins).toEqual({ stored: true, unresolved: true, key: true, command: true, environment: false, none: false });
	});
});
