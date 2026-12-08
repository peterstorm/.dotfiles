/**
 * relay replies on disk: the I/O half of replies.ts, shared by the Pi extension and the
 * Claude Code hook. Every write is a dot-named temporary file renamed into place.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Result } from "../model-routing/policy";
import { privateDir } from "./protocol";
import { fileName, listenerPid, toPrune, type Reply } from "./replies";

/** Whether a process exists (signal 0 checks without sending anything). */
export const processAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
};

/** Whether any Neovim listener in the registry is alive. Unreadable entries do not count. */
export const listenerLive = (registryDir: string, alive: (pid: number) => boolean = processAlive): boolean => {
	let files: string[];
	try {
		files = readdirSync(registryDir);
	} catch {
		return false; // no registry yet: nobody is listening
	}
	return files.some((file) => {
		if (!/^nvim-\d+\.json$/.test(file)) return false;
		try {
			const raw: unknown = JSON.parse(readFileSync(join(registryDir, file), "utf8"));
			const pid = listenerPid(raw);
			return pid !== null && alive(pid);
		} catch {
			return false; // being written, or removed since the listing
		}
	});
};

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A nonce for a reply file name: 8 characters of [a-z0-9]. */
export const nonce = (): string => Array.from(randomBytes(8), (b) => ALPHABET.charAt(b % ALPHABET.length)).join("");

/** Why a reply could not be stored. */
export type StoreError = Readonly<{ kind: "not-private"; message: string }>;

/** Whether every one of `dirs` is private to this user (protocol.ts's privateDir). */
const ownedPrivately = (dirs: readonly string[]): Result<null, StoreError> => {
	for (const d of dirs) {
		const checked = privateDir(d, statSync(d), process.getuid?.());
		if (!checked.ok) return { ok: false, error: { kind: "not-private", message: checked.error } };
	}
	return { ok: true, value: null };
};

/** The replies directory, private to this user, created if needed. */
const ensureRepliesDir = (registryDir: string): Result<string, StoreError> => {
	const dir = join(registryDir, "replies");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const checked = ownedPrivately([registryDir, dir]);
	return checked.ok ? { ok: true, value: dir } : checked;
};

const writeAtomically = (dir: string, name: string, content: string): void => {
	const tmp = join(dir, `.${name}.tmp`);
	writeFileSync(tmp, content, { mode: 0o600 });
	renameSync(tmp, join(dir, name));
};

const promptFile = (session: string): string => `${session}.prompt`;

/** Keep the question that started a session's turn until the turn's reply is published (for
 * agents, like Claude Code, whose end-of-turn event does not carry it). */
export const savePrompt = (registryDir: string, session: string, prompt: string): Result<null, StoreError> => {
	const checked = ownedPrivately([registryDir]);
	if (checked.ok) writeAtomically(registryDir, promptFile(session), prompt);
	return checked;
};

/** The saved question of a session's turn, removed as it is read; undefined when none was. */
export const takePrompt = (registryDir: string, session: string): string | undefined => {
	const path = join(registryDir, promptFile(session));
	try {
		const prompt = readFileSync(path, "utf8");
		unlinkSync(path);
		return prompt;
	} catch {
		return undefined; // none saved: the turn started before a Neovim listened
	}
};

export type Published = "written" | "no-listener";

/** Write a reply for Neovim, if one is listening, and prune the session's old replies.
 * Filesystem failures other than a non-private directory throw: this is the shell. */
export const publish = (
	registryDir: string,
	reply: Reply,
	alive: (pid: number) => boolean = processAlive,
): Result<Published, StoreError> => {
	if (!listenerLive(registryDir, alive)) return { ok: true, value: "no-listener" };
	const dir = ensureRepliesDir(registryDir);
	if (!dir.ok) return dir;
	writeAtomically(dir.value, fileName(reply, nonce()), `${JSON.stringify(reply)}\n`);
	for (const old of toPrune(readdirSync(dir.value), reply.session)) {
		try {
			unlinkSync(join(dir.value, old));
		} catch {
			// Already gone: another writer for the same session pruned it first.
		}
	}
	return { ok: true, value: "written" };
};
