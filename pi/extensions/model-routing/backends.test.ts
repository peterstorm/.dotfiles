import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	callOutageBook,
	classifyOutage,
	fileOutageBook,
	observeBackends,
	parseOutages,
	serializeOutages,
	type OutageBook,
} from "./backends";
import { outageEnd } from "./policy";
import { NO_SESSION_BACKENDS } from "./session-backends";

const NOW = 1_000_000;
const MINUTE = 60_000;

describe("classifyOutage", () => {
	it.each([
		["429 quota exceeded", "usage limit reached", 15],
		["You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.", "usage limit reached", 42],
		["Individual quota reached.", "usage limit reached", 15],
		["quota exhausted", "usage limit reached", 15],
		["quota used up", "usage limit reached", 15],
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
		["500 EngineCore encountered an issue", "server unavailable", 1],
		["Mistral API error (503): upstream", "server unavailable", 1],
		['{"error":{"code":503,"message":"try later","status":"UNAVAILABLE"}}', "server unavailable", 1],
		["OAuth refresh failed for openai-codex", "login refused", 5],
		['Authentication failed for "openai-codex". Credentials may have expired or network is unavailable.', "login refused", 5],
		['403 {"error":{"message":"OAuth token has been revoked"}}', "login refused", 5],
		["Your authentication token is expired. Please sign in again.", "login refused", 5],
		["Your authentication token has been invalidated. Please try signing in again.", "login refused", 5],
		['{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}', "login refused", 5],
		["400 API key expired. Please renew the API key.", "login refused", 5],
		['400 {"error":{"message":"Your credit balance is too low to access the Anthropic API."}}', "usage limit reached", 15],
		["402 Payment Required", "usage limit reached", 15],
		["Monthly Google AI Ultra allowance reached", "usage limit reached", 15],
		["Codex SSE response headers timed out after 20000ms", "unreachable", 1],
		["WebSocket closed 1006 before response.completed", "unreachable", 1],
		["terminated", "unreachable", 1],
		["Connection closed.", "unreachable", 1],
		["write EPIPE", "unreachable", 1],
		["getaddrinfo EAI_AGAIN chatgpt.com", "unreachable", 1],
		["prepared model reported device error 6", "server unavailable", 1],
		["prepared model reported device error 1", "server unavailable", 1],
	])("reads %s as an outage", (message, reason, minutes) => {
		expect(classifyOutage(message, false, NOW)).toEqual({ reason, until: NOW + minutes * MINUTE });
	});

	it.each([
		"Operation aborted",
		"github-copilot API error (400)",
		"This model's maximum context length is 50300 tokens",
		"Output token limit reached",
		"The response was filtered",
		"400 Invalid 'input[401].content': string too long",
		"400 the prompt quotes: rate limit, connection error, usage limit reached, 503 Service Unavailable",
		"400 the prompt quotes: prepared model reported device error 6",
		"404 model not found; see the billing page",
		"403 this region is not supported",
		"413 request of 429 images is too large",
		"Expected 502 tokens and got 504",
		"",
	])("leaves %p as the task's own failure", (message) => {
		expect(classifyOutage(message, false, NOW)).toBeUndefined();
	});

	it("takes Pi's word for an error that names no status, and the status over Pi's word", () => {
		expect(classifyOutage("The provider ended the response before it was complete.", true, NOW)?.reason).toBe("server unavailable");
		expect(classifyOutage("400 your text says: server error, rate limit", true, NOW)).toBeUndefined();
	});

	it("bounds a stated reset time", () => {
		expect(classifyOutage("usage limit. Try again in 0 min", false, NOW)?.until).toBe(NOW + MINUTE);
		expect(classifyOutage("usage limit. Try again in 99999999 min", false, NOW)?.until).toBe(NOW + 8 * 24 * 60 * MINUTE);
	});

	it("reads a quota reset stated in hours, minutes and seconds", () => {
		const message = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h23m39s.";
		expect(classifyOutage(message, false, NOW)).toEqual({ reason: "usage limit reached", until: NOW + ((2 * 60 + 23) * 60 + 39) * 1_000 });
	});

	it("reads full and abbreviated units, with one minute floor for a short reset", () => {
		expect(classifyOutage("usage limit reached. Reset in 1 hour 20 minutes.", false, NOW)?.until).toBe(NOW + 80 * MINUTE);
		expect(classifyOutage("usage limit reached. Resets in 2d 3h.", false, NOW)?.until).toBe(NOW + (2 * 24 + 3) * 60 * MINUTE);
		expect(classifyOutage("usage limit reached. Reset in 1h.", false, NOW)?.until).toBe(NOW + 60 * MINUTE);
		expect(classifyOutage("usage limit reached. Resets in 45s.", false, NOW)?.until).toBe(NOW + MINUTE);
	});

	it("falls back to the kind's hold for an unrecognized or partial unit", () => {
		expect(classifyOutage("rate limited. Try again in 500ms.", false, NOW)).toEqual({ reason: "rate limited", until: NOW + 2 * MINUTE });
		expect(classifyOutage("rate limited. Try again in 500 milliseconds.", false, NOW)).toEqual({ reason: "rate limited", until: NOW + 2 * MINUTE });
		expect(classifyOutage("usage limit reached. Resets in 1 month.", false, NOW)).toEqual({ reason: "usage limit reached", until: NOW + 15 * MINUTE });
		expect(classifyOutage("usage limit reached. Resets in 2 weeks.", false, NOW)).toEqual({ reason: "usage limit reached", until: NOW + 15 * MINUTE });
		expect(classifyOutage("usage limit reached. Resets in 2 hours 1 month.", false, NOW)).toEqual({ reason: "usage limit reached", until: NOW + 15 * MINUTE });
	});
});

describe("the outage file", () => {
	it("reads back exactly what it writes, without the outages that have ended", () => {
		const text = serializeOutages({ a: { reason: "x", until: NOW + 1 }, b: { reason: "y", until: NOW } });
		expect(parseOutages(text, NOW)).toEqual({ a: { reason: "x", until: NOW + 1 } });
	});

	it.each([undefined, "", "{", "[]", '{"schemaVersion":2,"outages":{}}', '{"schemaVersion":1,"outages":{"a":{"reason":"x"}}}', '{"schemaVersion":1,"outages":{"a":{"reason":"x","until":1e300}}}'])(
		"knows no outage from %p", (raw) => { expect(parseOutages(raw, NOW)).toEqual({}); });

	it("does not believe an end further off than any quota window, and keeps the entries beside it", () => {
		const DAY = 24 * 60 * MINUTE;
		const [good, week] = [{ reason: "x", until: NOW + 1 }, { reason: "y", until: NOW + 7 * DAY }];
		const text = JSON.stringify({ schemaVersion: 1, outages: { far: { reason: "x", until: NOW + 9 * DAY }, bad: { reason: "x" }, "": good, good, week } });
		expect(parseOutages(text, NOW)).toEqual({ good, week });
	});
});

it("tells when an outage ends in local time, with the date once that is a day away", () => {
	const noon = new Date(2026, 11, 25, 12, 0).getTime();
	expect(outageEnd(new Date(2026, 11, 25, 14, 5).getTime(), noon)).toBe("14:05");
	expect(outageEnd(new Date(2026, 11, 28, 9, 30).getTime(), noon)).toBe("2026-12-28 09:30");
});

describe("the Reclaw role chat fallback", () => {
	it("names the pinned Copilot and local Pi targets and requires reclaw PR #72", () => {
		const role = readFileSync(join(import.meta.dir, "../../../roles/reclaw/default.nix"), "utf8");
		expect(role).toContain(
			'RECLAW_CHAT_FALLBACK = "claude:sonnet,pi:github-copilot/claude-sonnet-5.5:medium,pi:desktop-vllm/deepseek-v4.1-flash-1214-duo-tp2:max";'
		);
		expect(role).toContain("Needs reclaw PR #72");
	});
});

describe("the outage books", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "backend-outages-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const outage = { reason: "usage limit reached", until: NOW + MINUTE };
	const met = { ...outage, scope: "backend" } as const;
	const on = (provider: string, id = "m") => ({ provider, id });

	it("keeps an outage of one model apart from its backend's, and never the scope, which no reader of the file knows", () => {
		const shared = fileOutageBook(dir, () => NOW);
		for (const book of [shared, callOutageBook(shared, () => NOW)]) {
			book.clear();
			book.record(on("agy", "helium"), { ...met, scope: "model" });
			expect(shared.current()).toEqual({ "agy/helium": outage });
			book.record(on("agy", "argon"), met);
			expect(book.current()).toEqual({ "agy/helium": outage, agy: outage });
			expect(JSON.parse(readFileSync(join(dir, "cache", "backend-outages.json"), "utf8")).outages).toEqual({ "agy/helium": outage, agy: outage });
		}
	});

	it("shares a recorded outage until it ends, keeps the others, and clears", () => {
		let now = NOW;
		const book = fileOutageBook(dir, () => now);
		expect(book.current()).toEqual({});
		book.record(on("a"), met);
		book.record(on("b"), { ...met, until: NOW + 2 * MINUTE });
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
		book.record(on("a"), met);
		expect(book.current()).toEqual({ a: outage });
	});

	it("never cuts a long outage short with a later, shorter one", () => {
		const long = { ...outage, until: NOW + 60 * MINUTE };
		const shared = fileOutageBook(dir, () => NOW);
		for (const book of [shared, callOutageBook(shared, () => NOW)]) {
			book.record(on("a"), { ...long, scope: "backend" });
			book.record(on("a"), { ...met, reason: "rate limited" });
			expect(book.current()).toEqual({ a: long });
		}
	});

	it("shares every outage a call meets", () => {
		const shared = fileOutageBook(dir, () => NOW);
		callOutageBook(shared, () => NOW).record(on("desktop-vllm"), met);
		expect(shared.current()).toEqual({ "desktop-vllm": outage });
	});

	it("still holds an outage it could not share, until it ends", () => {
		let now = NOW;
		const broken: OutageBook = { current: () => ({}), record: () => { throw new Error("disk full"); }, clear: () => {} };
		const call = callOutageBook(broken, () => now);
		call.record(on("a"), met);
		expect(call.current()).toEqual({ a: outage });
		now = outage.until;
		expect(call.current()).toEqual({});
	});

	it("asks the CLI backends' own login, whatever Pi stores under their names", () => {
		const registry = { getProviderAuthStatus: () => ({ configured: true, source: "stored" }) };
		const { logins } = observeBackends(["agy", "claude", "openai-codex"], registry, dir, fileOutageBook(dir), NO_SESSION_BACKENDS, (backend) => backend === "claude");
		expect(logins).toEqual({ agy: false, claude: true, "openai-codex": true });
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
		const loginsOf = (known: typeof sources) =>
			observeBackends(Object.keys(known), { getProviderAuthStatus: (provider) => known[provider] }, dir, fileOutageBook(dir), NO_SESSION_BACKENDS, () => false).logins;
		expect(loginsOf(sources)).toEqual({ stored: true, unresolved: true, key: true, command: true, environment: false, none: false });
		// `pi --api-key` covers whatever is saved, and is not passed on to a child.
		const covered = { saved: { configured: true, source: "runtime" }, unsaved: { configured: true, source: "runtime" } };
		expect(loginsOf(covered)).toEqual({ saved: false, unsaved: false });
		writeFileSync(join(dir, "auth.json"), '{"saved":{"type":"api_key","key":"k"}}');
		expect(loginsOf(covered)).toEqual({ saved: true, unsaved: false });
	});
});
