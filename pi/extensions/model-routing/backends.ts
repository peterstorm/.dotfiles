/**
 * What a `firstAvailable` list needs to know beside served models: saved logins, known outages,
 * and the session's `/backends` choice. Also the one place that reads a failed child's error as
 * "the backend is out" rather than "the task failed".
 *
 * Loom reads the outage file and the session variable too (its `core/backend-availability.ts`),
 * so their shapes are a contract between the two.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	isCliBackend,
	NO_SESSION_BACKENDS,
	type BackendObservation,
	type BackendOutage,
	type CliBackend,
	type SessionBackends,
} from "./policy.js";

export type Outages = Readonly<Record<string, BackendOutage>>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const parsedJson = (raw: string): unknown => {
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
};

const hasExactly = (record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
	Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The last instant a `Date` can name; a later one could not be told to the user. */
const MAX_INSTANT = 8_640_000_000_000_000;

function parseOutage(raw: unknown): BackendOutage | undefined {
	if (!isRecord(raw) || !hasExactly(raw, ["reason", "until"])) return undefined;
	const { reason, until } = raw;
	return isName(reason) && typeof until === "number" && Math.abs(until) <= MAX_INSTANT ? Object.freeze({ reason, until }) : undefined;
}

/** The outages still in force at `now`. Text that is not what `serializeOutages` writes holds none. */
export function parseOutages(raw: string | undefined, now: number): Outages {
	const file = raw === undefined ? undefined : parsedJson(raw);
	if (!isRecord(file) || !hasExactly(file, ["schemaVersion", "outages"]) || file.schemaVersion !== 1 || !isRecord(file.outages)) {
		return Object.freeze({});
	}
	const parsed = Object.entries(file.outages).map(([provider, outage]) => [provider, parseOutage(outage)] as const);
	if (parsed.some(([provider, outage]) => provider === "" || outage === undefined)) return Object.freeze({});
	return Object.freeze(Object.fromEntries(
		parsed.flatMap(([provider, outage]) => (outage !== undefined && outage.until > now ? [[provider, outage]] : [])),
	));
}

/** `outages` with one more: a provider keeps the outage that ends last, so a short one never cuts a long one short. */
export function withOutage(outages: Outages, provider: string, outage: BackendOutage): Outages {
	const known = Object.hasOwn(outages, provider) ? outages[provider] : undefined;
	return known !== undefined && known.until >= outage.until ? outages : Object.freeze({ ...outages, [provider]: outage });
}

export const serializeOutages = (outages: Outages): string => `${JSON.stringify({ schemaVersion: 1, outages }, null, 2)}\n`;

/** The environment variable the session's choice is kept in, so Loom's helper processes inherit it. */
export const SESSION_BACKENDS_VARIABLE = "PI_BACKENDS_SESSION";

export function parseSessionBackends(raw: string | undefined): SessionBackends {
	const value = raw === undefined ? undefined : parsedJson(raw);
	if (!isRecord(value) || !hasExactly(value, ["first", "off"])) return NO_SESSION_BACKENDS;
	const { first, off } = value;
	if ((first !== null && !isName(first)) || !Array.isArray(off)) return NO_SESSION_BACKENDS;
	const names: readonly unknown[] = off;
	return names.every(isName) ? Object.freeze({ first, off: Object.freeze([...names]) }) : NO_SESSION_BACKENDS;
}

const MINUTE = 60_000;
/** The longest a stated reset time is believed; the longest known quota window is a week. */
const MAX_OUTAGE_MS = 8 * 24 * 60 * MINUTE;

/** What an outage is called, and how long it holds when the error names no reset time. */
type OutageKind = Readonly<{ reason: string; holdMs: number }>;
type WordedOutage = OutageKind & Readonly<{ pattern: RegExp }>;

const USAGE_LIMIT: WordedOutage = {
	pattern: /usage.?limits?|quota.?exceeded|exceeded your .*quota|insufficient_quota|payment required|credit balance|available balance|out of (?:budget|extra usage)|billing|allowance reached|reached (?:your monthly|today's) .*(?:allowance|limit)|"code"\s*:\s*"?1308(?!\d)/iu,
	reason: "usage limit reached",
	holdMs: 15 * MINUTE,
};
const RATE_LIMIT: WordedOutage = {
	pattern: /rate.?limit|too many requests|throttling|slow_down|rate increased too quickly|resource_exhausted/iu,
	reason: "rate limited",
	holdMs: 2 * MINUTE,
};
const LOGIN: WordedOutage = {
	pattern: /no api key|provider is not configured|unauthorized|authentication failed|authentication_error|invalid.{0,12}api.?key|oauth refresh failed|token (?:has )?(?:been )?(?:expired|revoked)|failed to refresh .*token/iu,
	reason: "login refused",
	holdMs: 5 * MINUTE,
};
const UNREACHABLE: WordedOutage = {
	pattern: /(?:connection|network|websocket|socket).{0,16}(?:error|refused|lost|closed|reset)|\b(?:ECONN(?:REFUSED|RESET|ABORTED)|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|ETIMEDOUT|EPIPE|EAI_AGAIN)\b|UND_ERR_|getaddrinfo|fetch failed|timed? out|timeout|socket hang up|other side closed|reset before headers|^terminated\b|stream (?:was interrupted|disconnected|ended (?:without|before))|request ended without/iu,
	reason: "unreachable",
	holdMs: MINUTE,
};
const SERVER: OutageKind = { reason: "server unavailable", holdMs: MINUTE };
const WORDED_OUTAGES: readonly WordedOutage[] = Object.freeze([USAGE_LIMIT, RATE_LIMIT, LOGIN, UNREACHABLE]);

/** Anthropic refuses an account without credit, or over its own limit, with a 400. */
const ACCOUNT_LIMIT = /credit balance is too low|reached your specified api usage limits|out of extra usage/iu;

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
	return status === 400 && ACCOUNT_LIMIT.test(message) ? USAGE_LIMIT : undefined;
}

/**
 * The outage a failed child's provider error describes, or undefined when the error is not known
 * to be one. An unknown error is the task's failure: it must never move the task to another model.
 * `transient` says that Pi itself counts the error among those a retry can cure.
 */
export function classifyOutage(errorMessage: string, transient: boolean, now: number): BackendOutage | undefined {
	const kind = outageKind(errorMessage, transient);
	if (kind === undefined) return undefined;
	const minutes = /try again in ~?(\d+) ?min/iu.exec(errorMessage)?.[1];
	const holdMs = minutes === undefined ? kind.holdMs : Math.min(Math.max(Number(minutes), 1) * MINUTE, MAX_OUTAGE_MS);
	return Object.freeze({ reason: kind.reason, until: now + holdMs });
}

/** The outages every session on this machine shares. */
export type OutageBook = Readonly<{
	current: () => Outages;
	record: (provider: string, outage: BackendOutage) => void;
	clear: () => void;
}>;

/** The book kept in `<agentDir>/cache/backend-outages.json`. Two sessions writing at once keep the last write. */
export function fileOutageBook(agentDir: string, now: () => number = Date.now): OutageBook {
	const path = join(agentDir, "cache", "backend-outages.json");
	const current = (): Outages => {
		try {
			return parseOutages(readFileSync(path, "utf-8"), now());
		} catch {
			// Absent or unreadable: no outage is known, so the worst case is one launch that fails.
			return Object.freeze({});
		}
	};
	return Object.freeze({
		current,
		record: (provider, outage) => {
			mkdirSync(dirname(path), { recursive: true });
			const draft = `${path}.${process.pid}.tmp`;
			writeFileSync(draft, serializeOutages(withOutage(current(), provider, outage)));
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
			.reduce((outages, [provider, outage]) => withOutage(outages, provider, outage), shared.current()),
		record: (provider, outage) => {
			met = withOutage(met, provider, outage);
			try {
				shared.record(provider, outage);
			} catch {
				// The file only saves other calls a failed launch; this call already holds the outage.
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
		// Absent or unreadable: no login is proven, so the backend is passed over.
		return false;
	}
}

/** Observe the backends of `providers` for one tool call. A CLI backend keeps its own login, which Pi does not know of. */
export function observeBackends(
	providers: readonly string[],
	registry: AuthRegistry,
	agentDir: string,
	book: OutageBook,
	env: Readonly<Record<string, string | undefined>>,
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
		session: parseSessionBackends(env[SESSION_BACKENDS_VARIABLE]),
	});
}
