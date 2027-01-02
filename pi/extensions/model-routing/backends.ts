/**
 * What a list of backends needs to know beside served models: saved logins and known outages.
 * Also the one place that reads a failed child's error as
 * "the backend is out" rather than "the task failed".
 *
 * Loom reads the outage file too (its `core/backend-availability.ts`), so its shape is a contract
 * between the two.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	isCliBackend,
	outageKey,
	type BackendObservation,
	type BackendOutage,
	type CliBackend,
	type MetOutage,
} from "./policy.js";
import type { ModelReference } from "./model-reference.js";
import type { SessionBackends } from "./session-backends.js";

/** By `outageKey`. */
export type Outages = Readonly<Record<string, BackendOutage>>;

/** The model a child ran on. */
type Ran = Pick<ModelReference, "provider" | "id">;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const parsedJson = (raw: string): unknown => {
	try {
		return JSON.parse(raw);
	} catch {
		// unread-failure: malformed JSON only means no value
		return undefined;
	}
};

const hasExactly = (record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
	Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

const MINUTE = 60_000;
/** The furthest end of an outage that is believed. The longest known quota window is a week; a later end is a wrong clock or unit. */
const MAX_OUTAGE_MS = 8 * 24 * 60 * MINUTE;

/** One recorded outage that is in force at `now`; undefined for one that has ended, and for anything else. */
function parseOutage(raw: unknown, now: number): BackendOutage | undefined {
	if (!isRecord(raw) || !hasExactly(raw, ["reason", "until"])) return undefined;
	const { reason, until } = raw;
	return isName(reason) && typeof until === "number" && until > now && until <= now + MAX_OUTAGE_MS ? Object.freeze({ reason, until }) : undefined;
}

/** The outages still in force at `now`. Each entry counts by itself: one that is not what `serializeOutages` writes is no outage. */
export function parseOutages(raw: string | undefined, now: number): Outages {
	const file = raw === undefined ? undefined : parsedJson(raw);
	if (!isRecord(file) || !hasExactly(file, ["schemaVersion", "outages"]) || file.schemaVersion !== 1 || !isRecord(file.outages)) {
		return Object.freeze({});
	}
	return Object.freeze(Object.fromEntries(Object.entries(file.outages).flatMap(([key, value]) => {
		const outage = parseOutage(value, now);
		return key === "" || outage === undefined ? [] : [[key, outage]];
	})));
}

/** `outages` with one more under `key`, which keeps the outage that ends last, so a short one never cuts a long one short. */
function withKept(outages: Outages, key: string, { reason, until }: BackendOutage): Outages {
	const known = Object.hasOwn(outages, key) ? outages[key] : undefined;
	return known !== undefined && known.until >= until ? outages : Object.freeze({ ...outages, [key]: Object.freeze({ reason, until }) });
}

/** `outages` with the one a child on `model` met. */
export const withOutage = (outages: Outages, model: Ran, outage: MetOutage): Outages => withKept(outages, outageKey(model, outage.scope), outage);

export const serializeOutages = (outages: Outages): string => `${JSON.stringify({ schemaVersion: 1, outages }, null, 2)}\n`;

/** What an outage is called, and how long it holds when the error names no reset time. */
type OutageKind = Readonly<{ reason: string; holdMs: number }>;
type WordedOutage = OutageKind & Readonly<{ pattern: RegExp }>;

const USAGE_LIMIT: WordedOutage = {
	pattern: /usage.?limits?|quota.?exceeded|quota\s+(?:reached|exhausted|used\s+up)|exceeded your .*quota|insufficient_quota|payment required|credit balance|available balance|out of (?:budget|extra usage)|billing|allowance reached|reached (?:your monthly|today's) .*(?:allowance|limit)|"code"\s*:\s*"?1308(?!\d)/iu,
	reason: "usage limit reached",
	holdMs: 15 * MINUTE,
};
const RATE_LIMIT: WordedOutage = {
	pattern: /rate.?limit|too many requests|throttling|slow_down|rate increased too quickly|resource_exhausted/iu,
	reason: "rate limited",
	holdMs: 2 * MINUTE,
};
const LOGIN: WordedOutage = {
	pattern: /no api key|provider is not configured|unauthorized|authentication failed|authentication_error|invalid.{0,12}api.?key|oauth refresh failed|token (?:is |has )?(?:been )?(?:expired|revoked|invalidated)|failed to refresh .*token/iu,
	reason: "login refused",
	holdMs: 5 * MINUTE,
};
const UNREACHABLE: WordedOutage = {
	pattern: /(?:connection|network|websocket|socket).{0,16}(?:error|refused|lost|closed|reset)|\b(?:ECONN(?:REFUSED|RESET|ABORTED)|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|ETIMEDOUT|EPIPE|EAI_AGAIN)\b|UND_ERR_|getaddrinfo|fetch failed|timed? out|timeout|socket hang up|other side closed|reset before headers|^terminated\b|stream (?:was interrupted|disconnected|ended (?:without|before))|request ended without/iu,
	reason: "unreachable",
	holdMs: MINUTE,
};
const SERVER: OutageKind = { reason: "server unavailable", holdMs: MINUTE };
/** Local Flare returns HTTP 500 `server_error` as this bare message without a status code, and Pi's retry classifier does not match it (device-recovery.ts). */
const DEVICE_ERROR: WordedOutage = {
	pattern: /\bprepared model reported device error \d+\b/iu,
	...SERVER,
};
const WORDED_OUTAGES: readonly WordedOutage[] = Object.freeze([USAGE_LIMIT, RATE_LIMIT, LOGIN, UNREACHABLE, DEVICE_ERROR]);

/** Anthropic refuses an account without credit, or over its own limit, with a 400. */
const ACCOUNT_LIMIT = /credit balance is too low|reached your specified api usage limits|out of extra usage/iu;

/** Google refuses a key it does not know, or no longer takes, with a 400. */
const KEY_REFUSED = /api key (?:not valid|expired)|api_key_invalid/iu;

/** The HTTP status an error opens with, as Pi and the provider SDKs write it: `429 …`, `X API error (503): …`, `{"error":{"code":503…`. */
const LEADING_STATUS = /^(?:error: )?(?:[\w .-]* error \(|http |\{\s*"error"\s*:\s*\{\s*"code"\s*:\s*)?([1-5]\d\d)(?![\w.])/iu;

/** The kind of outage an error describes. A status decides when there is one, since the text after it may quote the task. */
function outageKind(message: string, transient: boolean): OutageKind | undefined {
	const status = Number(LEADING_STATUS.exec(message)?.[1] ?? Number.NaN);
	if (Number.isNaN(status)) return WORDED_OUTAGES.find(({ pattern }) => pattern.test(message)) ?? (transient ? SERVER : undefined);
	if (status === 402) return USAGE_LIMIT;
	if (status === 401) return LOGIN;
	if (status === 408) return UNREACHABLE;
	if (status === 429) return USAGE_LIMIT.pattern.test(message) ? USAGE_LIMIT : RATE_LIMIT;
	if (status >= 500) return SERVER;
	// Any other refusal is about the request, unless it says the account may not make it.
	if (status === 403) return [USAGE_LIMIT, LOGIN].find(({ pattern }) => pattern.test(message));
	if (status !== 400) return undefined;
	if (ACCOUNT_LIMIT.test(message)) return USAGE_LIMIT;
	return KEY_REFUSED.test(message) ? LOGIN : undefined;
}

type DurationUnit = "d" | "h" | "m" | "s";

const UNIT_MS: Readonly<Record<DurationUnit, number>> = Object.freeze({ d: 24 * 60 * MINUTE, h: 60 * MINUTE, m: MINUTE, s: 1_000 });
const UNIT_TOKENS: ReadonlyMap<string, DurationUnit> = new Map([
	["d", "d"], ["day", "d"], ["days", "d"],
	["h", "h"], ["hr", "h"], ["hrs", "h"], ["hour", "h"], ["hours", "h"],
	["m", "m"], ["min", "m"], ["mins", "m"], ["minute", "m"], ["minutes", "m"],
	["s", "s"], ["sec", "s"], ["secs", "s"], ["second", "s"], ["seconds", "s"],
]);
const UNIT_PATTERN = [...UNIT_TOKENS.keys()].sort((left, right) => right.length - left.length).join("|");
const STATED_DURATION = new RegExp(String.raw`(?:try again|resets?) in ~?((?:\d+\s*(?:${UNIT_PATTERN})(?![a-z])\s*)+)`, "iu");
const DURATION_PART = new RegExp(String.raw`(\d+)\s*(${UNIT_PATTERN})(?![a-z])`, "giu");

/** The reset time an error states, such as `Try again in ~42 min` or `Resets in 2h23m39s`. */
function statedHoldMs(errorMessage: string): number | undefined {
	const stated = STATED_DURATION.exec(errorMessage);
	const phrase = stated?.[1];
	if (stated === null || phrase === undefined) return undefined;
	if (/^[\s,;]*\d/u.test(errorMessage.slice(stated.index + stated[0].length))) return undefined;
	let holdMs = 0;
	for (const [, amount, token] of phrase.matchAll(DURATION_PART)) {
		const unit = UNIT_TOKENS.get(token.toLowerCase());
		if (unit === undefined) return undefined;
		holdMs += Number(amount) * UNIT_MS[unit];
	}
	return Math.min(Math.max(holdMs, MINUTE), MAX_OUTAGE_MS);
}

/**
 * The outage a failed child's provider error describes, or undefined when the error is not known
 * to be one. An unknown error is the task's failure: it must never move the task to another model.
 * `transient` says that Pi itself counts the error among those a retry can cure.
 */
export function classifyOutage(errorMessage: string, transient: boolean, now: number): BackendOutage | undefined {
	const kind = outageKind(errorMessage, transient);
	if (kind === undefined) return undefined;
	const holdMs = statedHoldMs(errorMessage) ?? kind.holdMs;
	return Object.freeze({ reason: kind.reason, until: now + holdMs });
}

/** The outages every session on this machine shares. */
export type OutageBook = Readonly<{
	current: () => Outages;
	/** Keeps the outage a child on `model` met, against the model or its whole backend, as the outage says. */
	record: (model: Ran, outage: MetOutage) => void;
	clear: () => void;
}>;

/** The book kept in `<agentDir>/cache/backend-outages.json`. Two sessions writing at once keep the last write. */
export function fileOutageBook(agentDir: string, now: () => number = Date.now): OutageBook {
	const path = join(agentDir, "cache", "backend-outages.json");
	const current = (): Outages => {
		try {
			return parseOutages(readFileSync(path, "utf-8"), now());
		} catch {
			// unread-failure: absent or unreadable means no outage
			return Object.freeze({});
		}
	};
	return Object.freeze({
		current,
		record: (model, outage) => {
			mkdirSync(dirname(path), { recursive: true });
			const draft = `${path}.${process.pid}.tmp`;
			writeFileSync(draft, serializeOutages(withOutage(current(), model, outage)));
			renameSync(draft, path);
		},
		clear: () => rmSync(path, { force: true }),
	});
}

/**
 * The book one tool call uses: the shared one, and every outage this call met, which it holds also
 * when the file cannot be written.
 */
export function callOutageBook(shared: OutageBook, now: () => number = Date.now): OutageBook {
	let met: Outages = Object.freeze({});
	return Object.freeze({
		current: () => Object.entries(met)
			.filter(([, outage]) => outage.until > now())
			.reduce((outages, [key, outage]) => withKept(outages, key, outage), shared.current()),
		record: (model, outage) => {
			met = withOutage(met, model, outage);
			try {
				shared.record(model, outage);
			} catch {
				// unread-failure: this call already holds the outage
			}
		},
		clear: () => {
			met = Object.freeze({});
			shared.clear();
		},
	});
}

type AuthRegistry = Readonly<{
	getProviderAuthStatus: (provider: string) => Readonly<{ source?: string }>;
}>;

/**
 * Logins Pi keeps on disk, which are the only ones Loom can see too; a key read from the environment
 * is not one. A stored login that no longer works still counts: the launch fails, which records an outage.
 */
const SAVED_LOGIN_SOURCES: readonly string[] = ["stored", "models_json_key", "models_json_command"];

/** Whether `auth.json` holds an entry for `provider`. Read for its presence only. */
function hasStoredEntry(agentDir: string, provider: string): boolean {
	try {
		const stored = parsedJson(readFileSync(join(agentDir, "auth.json"), "utf-8"));
		return isRecord(stored) && Object.hasOwn(stored, provider);
	} catch {
		// unread-failure: absent or unreadable means no stored login
		return false;
	}
}

/** Observe the backends of `providers` for one tool call. A CLI backend keeps its own login, which Pi does not know of. */
export function observeBackends(
	providers: readonly string[],
	registry: AuthRegistry,
	agentDir: string,
	book: OutageBook,
	session: SessionBackends,
	isCliSignedIn: (backend: CliBackend) => boolean,
): BackendObservation {
	const hasSavedLogin = (provider: string): boolean => {
		if (isCliBackend(provider)) return isCliSignedIn(provider);
		const { source } = registry.getProviderAuthStatus(provider);
		// `pi --api-key` hides the saved login, which is the one a child, started without that key, uses.
		if (source === "runtime") return hasStoredEntry(agentDir, provider);
		return source !== undefined && SAVED_LOGIN_SOURCES.includes(source);
	};
	return Object.freeze({
		logins: Object.freeze(Object.fromEntries(providers.map((provider) => [provider, hasSavedLogin(provider)]))),
		outages: book.current(),
		session,
	});
}
