/** Choices of backends saved under a name, in `<agentDir>/backend-presets.json`, and the one a session starts with. */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseModelReference } from "../model-routing/model-reference.js";
import type { Result } from "../model-routing/policy.js";
import {
	chosenBackends,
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

/**
 * Pure cross-file invariant: every named backend referenced by any preset (in a row or in `off`)
 * must exist in `allowedNames` (entries in `off` may also be canonical `provider/model` references).
 */
export function presetBackendDefects(presets: BackendPresets, allowedNames: readonly string[]): readonly string[] {
	const allowed = new Set(allowedNames);
	const defects: string[] = [];
	for (const [presetName, session] of Object.entries(presets)) {
		for (const backend of chosenBackends(session)) {
			if (backend.kind === "named" && !allowed.has(backend.name)) {
				defects.push(`preset '${presetName}' references unknown named backend '${backend.name}'`);
			}
		}
		for (const offEntry of session.off) {
			if (!allowed.has(offEntry) && !parseModelReference(offEntry).ok) {
				defects.push(`preset '${presetName}' switches off unknown backend '${offEntry}'`);
			}
		}
	}
	return Object.freeze(defects);
}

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

export const MAX_SYMLINK_HOPS = 40;

export class PresetsWriteTargetError extends Error {
	readonly code: "ELOOP" | "EISDIR" | "EINVAL";
	constructor(code: "ELOOP" | "EISDIR" | "EINVAL", message: string) {
		super(message);
		this.name = "PresetsWriteTargetError";
		this.code = code;
	}
}

/**
 * Follows symlink chains at `path` up to {@link MAX_SYMLINK_HOPS} hops (throwing
 * {@link PresetsWriteTargetError} with `code: "ELOOP"` on loops or deeper chains, and
 * `EISDIR`/`EINVAL` if the resolved target exists and is not a regular file) so
 * `renameSync` replaces the target file at its resolved path rather than replacing the link itself.
 */
function resolveWriteTarget(path: string): string {
	let current = path;
	for (let hops = 0; hops <= MAX_SYMLINK_HOPS; hops += 1) {
		let stat: ReturnType<typeof lstatSync>;
		try {
			stat = lstatSync(current);
		} catch (cause) {
			if (isAbsent(cause)) return current;
			throw cause;
		}
		if (!stat.isSymbolicLink()) {
			if (stat.isFile()) return current;
			if (stat.isDirectory()) throw new PresetsWriteTargetError("EISDIR", `EISDIR: presets target ${current} is a directory`);
			throw new PresetsWriteTargetError("EINVAL", `EINVAL: presets target ${current} is not a regular file`);
		}
		if (hops === MAX_SYMLINK_HOPS) break;
		current = resolve(realpathSync(dirname(current)), readlinkSync(current));
	}
	throw new PresetsWriteTargetError("ELOOP", `ELOOP: too many symbolic links while resolving ${path}`);
}

/** Replaces the file whole (following a symlink to its target). Two sessions that save in the same instant keep the later one's presets. */
export function writePresets(agentDir: string, presets: BackendPresets): void {
	const target = resolveWriteTarget(presetsPath(agentDir));
	mkdirSync(dirname(target), { recursive: true });
	const draft = `${target}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(draft, serializePresets(presets));
		renameSync(draft, target);
	} catch (cause) {
		try {
			rmSync(draft, { force: true });
		} catch {
			// unread-failure: preserve the primary write or rename failure if temp-file cleanup also fails
		}
		throw cause;
	}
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
