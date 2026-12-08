/**
 * nvim-relay-reply: a Claude Code hook that hands each finished turn's answer to relay.nvim.
 * Spec: relay.nvim docs/replies.md. The Pi side is ~/.dotfiles/pi/extensions/nvim-relay.
 *
 * Wired (roles/home-manager/core-apps/claude) on two events:
 * - UserPromptSubmit keeps the question, because Stop does not carry it.
 * - Stop publishes the reply: last_assistant_message, or the transcript's last answer.
 *
 * It does nothing unless Claude runs in tmux or a Neovim terminal and a Neovim is listening,
 * and it never fails a turn: every error goes to stderr and the exit code is 0.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relayPaths } from "../../../pi/extensions/nvim-relay/protocol";
import { buildReply, isSession, lastTurn, MAX_PROMPT_BYTES, truncateUtf8 } from "../../../pi/extensions/nvim-relay/replies";
import { listenerLive, publish, savePrompt, takePrompt } from "../../../pi/extensions/nvim-relay/reply-store";

const MAX_PIDS = 16;

/** What a hook event asks of this script, parsed from Claude Code's stdin JSON. */
export type HookInput =
	| Readonly<{ event: "UserPromptSubmit"; session: string; cwd: string; prompt: string }>
	| Readonly<{
			event: "Stop";
			session: string;
			cwd: string;
			stopHookActive: boolean;
			answer?: string;
			transcriptPath?: string;
	  }>;

const isRecord = (x: unknown): x is Readonly<Record<string, unknown>> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

/** The input of an event this hook handles, or null for anything else (other events, a
 * session id the reply file name cannot carry, malformed JSON values). */
export const parseHookInput = (raw: unknown, fallbackCwd: string): HookInput | null => {
	if (!isRecord(raw)) return null;
	const id = str(raw.session_id);
	const session = `claude-${id ?? ""}`;
	if (id === undefined || id === "" || !isSession(session)) return null;
	const given = str(raw.cwd);
	const cwd = given !== undefined && given.startsWith("/") ? given : fallbackCwd;
	if (raw.hook_event_name === "UserPromptSubmit") {
		const prompt = str(raw.prompt);
		return prompt === undefined ? null : { event: "UserPromptSubmit", session, cwd, prompt };
	}
	if (raw.hook_event_name === "Stop") {
		const answer = str(raw.last_assistant_message);
		const transcriptPath = str(raw.transcript_path);
		return {
			event: "Stop",
			session,
			cwd,
			stopHookActive: raw.stop_hook_active === true,
			...(answer === undefined ? {} : { answer }),
			...(transcriptPath === undefined ? {} : { transcriptPath }),
		};
	}
	return null;
};

/** Where Claude runs, as far as Neovim can match it to a tab; null when Neovim cannot. */
export type Place = Readonly<{ tmuxPane?: string; nvim?: string }>;

export const placeOf = (env: Readonly<Record<string, string | undefined>>): Place | null => {
	const pane = env.TMUX_PANE;
	const tmuxPane = pane !== undefined && /^%\d+$/.test(pane) ? pane : undefined;
	const nvim = env.NVIM !== undefined && env.NVIM !== "" ? env.NVIM : undefined;
	if (tmuxPane === undefined && nvim === undefined) return null;
	return { ...(tmuxPane === undefined ? {} : { tmuxPane }), ...(nvim === undefined ? {} : { nvim }) };
};

/** The last answer in a Claude Code transcript (JSONL, one entry per line, each assistant
 * entry holding a `message` with content blocks). Lines that do not parse are skipped. */
export const transcriptAnswer = (jsonl: string): string | undefined => {
	const messages = jsonl.split("\n").flatMap((line) => {
		if (line.trim() === "") return [];
		try {
			const entry: unknown = JSON.parse(line);
			return isRecord(entry) && isRecord(entry.message) ? [entry.message] : [];
		} catch {
			return [];
		}
	});
	return lastTurn(messages).text;
};

/** `pid` and its ancestors, nearest first, up to `max`; stops at init or an unknown parent. */
export const ancestry = (pid: number, parentOf: (pid: number) => number | undefined, max: number = MAX_PIDS): readonly number[] => {
	const chain: number[] = [];
	for (let p: number | undefined = pid; p !== undefined && p > 1 && chain.length < max && !chain.includes(p); p = parentOf(p)) {
		chain.push(p);
	}
	return chain;
};

/** A process's parent, from /proc on Linux, else from ps (macOS). */
const parentOf = (pid: number): number | undefined => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]); // after "comm) state "
		return Number.isSafeInteger(ppid) ? ppid : undefined;
	} catch {
		try {
			const ppid = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 500 }).trim());
			return Number.isSafeInteger(ppid) && ppid > 0 ? ppid : undefined;
		} catch {
			return undefined;
		}
	}
};

const readTranscript = (path: string): string | undefined => {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
};

/** What the hook did, for its tests and for stderr. */
export type Outcome =
	| Readonly<{ kind: "skipped"; reason: string }>
	| Readonly<{ kind: "prompt-saved" }>
	| Readonly<{ kind: "published" }>
	| Readonly<{ kind: "failed"; message: string }>;

/** One hook run: everything but reading stdin and exiting. */
export const handle = (raw: unknown, env: Readonly<Record<string, string | undefined>>, now: number): Outcome => {
	const input = parseHookInput(raw, process.cwd());
	if (input === null) return { kind: "skipped", reason: "not an event this hook handles" };
	if (input.event === "Stop" && input.stopHookActive) return { kind: "skipped", reason: "a Stop hook is already continuing" };
	const place = placeOf(env);
	if (place === null) return { kind: "skipped", reason: "not in tmux or a Neovim terminal" };
	const registry = relayPaths(env, process.getuid?.() ?? 0, process.pid).dir;
	if (!listenerLive(registry)) return { kind: "skipped", reason: "no Neovim is listening" };

	if (input.event === "UserPromptSubmit") {
		const saved = savePrompt(registry, input.session, truncateUtf8(input.prompt, MAX_PROMPT_BYTES).text);
		return saved.ok ? { kind: "prompt-saved" } : { kind: "failed", message: saved.error.message };
	}

	const prompt = takePrompt(registry, input.session);
	const text = input.answer ?? (input.transcriptPath === undefined ? undefined : transcriptAnswer(readTranscript(input.transcriptPath) ?? ""));
	if (text === undefined || text.trim() === "") return { kind: "skipped", reason: "the turn has no answer text" };
	const reply = buildReply({
		agent: "claude",
		session: input.session,
		at: now,
		cwd: input.cwd,
		text,
		...(prompt === undefined || prompt === "" ? {} : { prompt }),
		...place,
		...(place.nvim === undefined ? {} : { pids: ancestry(process.pid, parentOf) }),
	});
	if (!reply.ok) return { kind: "failed", message: reply.error.message };
	const published = publish(registry, reply.value);
	if (!published.ok) return { kind: "failed", message: published.error.message };
	return published.value === "written" ? { kind: "published" } : { kind: "skipped", reason: "no Neovim is listening" };
};

const main = async (): Promise<void> => {
	try {
		const raw: unknown = JSON.parse(await Bun.stdin.text());
		const outcome = handle(raw, process.env, Date.now());
		if (outcome.kind === "failed") process.stderr.write(`nvim-relay-reply: ${outcome.message}\n`);
	} catch (error) {
		process.stderr.write(`nvim-relay-reply: ${error instanceof Error ? error.message : String(error)}\n`);
	}
	process.exit(0);
};

if (import.meta.main) void main();
