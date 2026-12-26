/** Choices of backends saved under a name, in `<agentDir>/backend-presets.json`, and the one a session starts with. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Result } from "../model-routing/policy.js";
import {
	NO_SESSION_BACKENDS,
	parseSessionBackends,
	parseSessionBackendsWire,
	sessionBackendsWire,
	type SessionBackends,
} from "../model-routing/session-backends.js";

export type BackendPresets = Readonly<Record<string, SessionBackends>>;

/** The preset a new session starts with, when there is one. */
export const DEFAULT_PRESET = "default";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The presets of a file. One that cannot be read fails the whole file, so that saving another never drops it. */
export function parsePresets(raw: string): Result<BackendPresets, string> {
	let file: unknown;
	try {
		file = JSON.parse(raw);
	} catch (cause) {
		return { ok: false, error: `it is not JSON: ${cause instanceof Error ? cause.message : String(cause)}` };
	}
	if (!isRecord(file) || file.schemaVersion !== 1 || !isRecord(file.presets)) return { ok: false, error: "it is not a presets file of version 1" };
	const presets: (readonly [string, SessionBackends])[] = [];
	for (const [name, wire] of Object.entries(file.presets)) {
		const session = parseSessionBackendsWire(wire);
		if (session === undefined) return { ok: false, error: `its preset '${name}' is not a choice of backends` };
		presets.push([name, session]);
	}
	return { ok: true, value: Object.freeze(Object.fromEntries(presets)) };
}

export const serializePresets = (presets: BackendPresets): string =>
	`${JSON.stringify({ schemaVersion: 1, presets: Object.fromEntries(Object.entries(presets).map(([name, session]) => [name, sessionBackendsWire(session)])) }, null, 2)}\n`;

/** `presets` with `session` under `name`, or without that name for null. */
export function withPreset(presets: BackendPresets, name: string, session: SessionBackends | null): BackendPresets {
	const { [name]: _replaced, ...others } = presets;
	return Object.freeze(session === null ? others : { ...others, [name]: session });
}

export const presetsPath = (agentDir: string): string => join(agentDir, "backend-presets.json");

const isAbsent = (cause: unknown): boolean => cause instanceof Error && "code" in cause && cause.code === "ENOENT";

/** The saved presets: none when there is no file. */
export function readPresets(agentDir: string): Result<BackendPresets, string> {
	const path = presetsPath(agentDir);
	const failed = (reason: string) => ({ ok: false, error: `Cannot use ${path}: ${reason}` }) as const;
	try {
		const parsed = parsePresets(readFileSync(path, "utf-8"));
		return parsed.ok ? parsed : failed(parsed.error);
	} catch (cause) {
		return isAbsent(cause) ? { ok: true, value: Object.freeze({}) } : failed(cause instanceof Error ? cause.message : String(cause));
	}
}

/** Replaces the file whole. Two sessions that save in the same instant keep the later one's presets. */
export function writePresets(agentDir: string, presets: BackendPresets): void {
	const path = presetsPath(agentDir);
	mkdirSync(dirname(path), { recursive: true });
	const draft = `${path}.${process.pid}.tmp`;
	writeFileSync(draft, serializePresets(presets));
	renameSync(draft, path);
}

/** What a starting session can take its choice from. */
export type StartingFrom = Readonly<{
	/** The choice in force until now, for a session that goes on: one reloaded or forked. */
	live: string | undefined;
	/** The one the process was started with: a subagent's, or a benchmark's that wants none. */
	given: string | undefined;
	/** The last one made in this very session. */
	made: string | undefined;
	/** The default preset is for a session nobody has spoken in yet. */
	isNew: boolean;
	presets: BackendPresets;
}>;

/** The choice a session starts with: the first of those that there is. */
export function startingBackends({ live, given, made, isNew, presets }: StartingFrom): SessionBackends {
	const known = live ?? given ?? made;
	if (known !== undefined) return parseSessionBackends(known);
	return isNew && Object.hasOwn(presets, DEFAULT_PRESET) ? presets[DEFAULT_PRESET] : NO_SESSION_BACKENDS;
}
