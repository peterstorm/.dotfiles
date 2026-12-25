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
	NO_SESSION_BACKENDS,
	type BackendObservation,
	type BackendOutage,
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

function parseOutage(raw: unknown): BackendOutage | undefined {
	if (!isRecord(raw) || !hasExactly(raw, ["reason", "until"])) return undefined;
	const { reason, until } = raw;
	return isName(reason) && typeof until === "number" && Number.isFinite(until) ? Object.freeze({ reason, until }) : undefined;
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

/** How each kind of outage reads, and how long it holds when the error names no reset time. */
const OUTAGE_KINDS: readonly Readonly<{ pattern: RegExp; reason: string; holdMs: number }>[] = Object.freeze([
	{
		pattern: /usage limit|quota exceeded|exceeded your .*quota|insufficient_quota|payment required|credit balance/iu,
		reason: "usage limit reached",
		holdMs: 15 * MINUTE,
	},
	{ pattern: /\b429\b|rate.?limit|too many requests/iu, reason: "rate limited", holdMs: 2 * MINUTE },
	{
		pattern: /no api key|provider is not configured|unauthorized|\b401\b|failed to refresh .*token/iu,
		reason: "login refused",
		holdMs: 5 * MINUTE,
	},
	{
		pattern: /connection error|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT|UND_ERR_|fetch failed|request timed out|socket hang up|other side closed/iu,
		reason: "unreachable",
		holdMs: MINUTE,
	},
	{ pattern: /\b50[234]\b|overloaded|service unavailable|bad gateway/iu, reason: "server unavailable", holdMs: MINUTE },
]);

/**
 * The outage a failed child's provider error describes, or undefined when the error is not known
 * to be one. An unknown error is the task's failure: it must never move the task to another model.
 */
export function classifyOutage(errorMessage: string, now: number): BackendOutage | undefined {
	const kind = OUTAGE_KINDS.find(({ pattern }) => pattern.test(errorMessage));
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
			writeFileSync(draft, serializeOutages({ ...current(), [provider]: outage }));
			renameSync(draft, path);
		},
		clear: () => rmSync(path, { force: true }),
	});
}

/**
 * The book one tool call uses. It keeps every outage the call meets, so its later tasks skip that
 * backend, and shares it with other sessions unless `isProbed`: a provider asked for its model at
 * the start of every call needs no record, and one dropped connection must not take it from everyone.
 */
export function callOutageBook(shared: OutageBook, isProbed: (provider: string) => boolean): OutageBook {
	const met = new Map<string, BackendOutage>();
	return Object.freeze({
		current: () => Object.freeze({ ...shared.current(), ...Object.fromEntries(met) }),
		record: (provider, outage) => {
			met.set(provider, outage);
			if (isProbed(provider)) return;
			try {
				shared.record(provider, outage);
			} catch {
				// The file only saves other calls a failed launch; this call already holds the outage.
			}
		},
		clear: () => {
			met.clear();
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

/** Observe the backends of `providers` for one tool call. */
export function observeBackends(
	providers: readonly string[],
	registry: AuthRegistry,
	book: OutageBook,
	env: Readonly<Record<string, string | undefined>>,
): BackendObservation {
	const hasSavedLogin = (provider: string): boolean => {
		const { source } = registry.getProviderAuthStatus(provider);
		return source !== undefined && SAVED_LOGIN_SOURCES.includes(source);
	};
	return Object.freeze({
		logins: Object.freeze(Object.fromEntries(providers.map((provider) => [provider, hasSavedLogin(provider)]))),
		outages: book.current(),
		session: parseSessionBackends(env[SESSION_BACKENDS_VARIABLE]),
	});
}
