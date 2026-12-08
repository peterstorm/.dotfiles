/**
 * relay replies, v1: the pure half. Spec: relay.nvim docs/replies.md.
 *
 * A finished turn becomes a reply file that Neovim shows next to the code. This module builds
 * and checks reply records, picks a turn's prompt and answer out of a message list, names and
 * prunes reply files, and reads listener registrations. It is shared by the Pi extension
 * (index.ts) and the Claude Code hook (claude/hooks/nvim-relay-reply.ts); reply-store.ts does
 * the file I/O for both.
 */
import type { Result } from "../model-routing/policy";

export const REPLY_VERSION = 1;
export const MAX_TEXT_BYTES = 262_144;
export const MAX_PROMPT_BYTES = 16_384;
export const KEEP_PER_SESSION = 20;
const MAX_SESSION = 128;
const MAX_PIDS = 16;

export type Agent = "pi" | "claude";

export type ReplyRecord = Readonly<{
	v: typeof REPLY_VERSION;
	agent: Agent;
	session: string;
	at: number;
	cwd: string;
	text: string;
	prompt?: string;
	socket?: string;
	tmuxPane?: string;
	nvim?: string;
	pids?: readonly number[];
	aborted?: boolean;
	truncated?: boolean;
}>;

const REPLY: unique symbol = Symbol("Reply");
/** A record that satisfies docs/replies.md. Only `replyOf` makes one. */
export type Reply = ReplyRecord & { readonly [REPLY]: true };

/** Why a record is not a Reply. */
export type ReplyInvalid = Readonly<{ kind: "invalid-reply"; message: string }>;

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
const invalid = (message: string): Result<never, ReplyInvalid> => ({ ok: false, error: { kind: "invalid-reply", message } });

const isRecord = (x: unknown): x is Readonly<Record<string, unknown>> => typeof x === "object" && x !== null && !Array.isArray(x);
const isAbs = (x: unknown): x is string => typeof x === "string" && x.startsWith("/");
const isPosInt = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
const isPidList = (x: unknown): x is readonly number[] => Array.isArray(x) && x.length <= MAX_PIDS && x.every((p: unknown) => isPosInt(p));
const isFlag = (x: unknown): x is boolean | undefined => x === undefined || typeof x === "boolean";
const bytes = (s: string): number => Buffer.byteLength(s, "utf8");

export const isSession = (x: unknown): x is string =>
	typeof x === "string" && x.length > 0 && x.length <= MAX_SESSION && /^[A-Za-z0-9_-]+$/.test(x);

/** The one constructor of a Reply, by the rules relay.nvim's core/reply.lua parses with. Only
 * the fields of the contract are kept. */
export const replyOf = (d: unknown): Result<Reply, ReplyInvalid> => {
	if (!isRecord(d)) return invalid("not a JSON object");
	const { v, agent, session, at, cwd, text, prompt, socket, tmuxPane, nvim, pids, aborted, truncated } = d;
	if (v !== REPLY_VERSION) return invalid(`unsupported version ${String(v)}`);
	if (agent !== "pi" && agent !== "claude") return invalid(`unknown agent ${String(agent)}`);
	if (!isSession(session)) return invalid("bad session");
	if (!isPosInt(at)) return invalid("at must be a positive integer");
	if (!isAbs(cwd)) return invalid("cwd must be absolute");
	if (typeof text !== "string" || text.trim() === "" || bytes(text) > MAX_TEXT_BYTES) {
		return invalid(`text must be non-blank and at most ${MAX_TEXT_BYTES} bytes`);
	}
	if (prompt !== undefined && (typeof prompt !== "string" || bytes(prompt) > MAX_PROMPT_BYTES)) return invalid("bad prompt");
	if (tmuxPane !== undefined && (typeof tmuxPane !== "string" || !/^%\d+$/.test(tmuxPane))) return invalid("tmuxPane must be %N");
	if (!isFlag(aborted) || !isFlag(truncated)) return invalid("aborted and truncated must be booleans");
	if (agent === "pi" && !isAbs(socket)) return invalid("a pi reply needs its socket");
	if (agent === "pi" && (nvim !== undefined || pids !== undefined)) return invalid("nvim and pids are claude-only");
	if (agent === "claude" && socket !== undefined) return invalid("socket is pi-only");
	if (nvim !== undefined && (typeof nvim !== "string" || nvim === "")) return invalid("bad nvim");
	if (pids !== undefined && !isPidList(pids)) return invalid("bad pids");
	const record: ReplyRecord = {
		v,
		agent,
		session,
		at,
		cwd,
		text,
		...(typeof prompt === "string" ? { prompt } : {}),
		...(isAbs(socket) ? { socket } : {}),
		...(typeof tmuxPane === "string" ? { tmuxPane } : {}),
		...(typeof nvim === "string" ? { nvim } : {}),
		...(isPidList(pids) ? { pids } : {}),
		...(aborted !== undefined ? { aborted } : {}),
		...(truncated !== undefined ? { truncated } : {}),
	};
	return ok(record as Reply);
};

/** `s` cut to at most `max` UTF-8 bytes on a character boundary, and whether it was cut. */
export const truncateUtf8 = (s: string, max: number): Readonly<{ text: string; cut: boolean }> => {
	if (bytes(s) <= max) return { text: s, cut: false };
	let used = 0;
	let end = 0;
	for (const ch of s) {
		const size = bytes(ch);
		if (used + size > max) break;
		used += size;
		end += ch.length;
	}
	return { text: s.slice(0, end), cut: true };
};

/** A turn's question and final answer, as far as a message list shows them. */
export type Turn = Readonly<{ prompt?: string; text?: string }>;

const textOf = (content: unknown): string | undefined => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts = content.flatMap((block: unknown) =>
		isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
	);
	return parts.length > 0 ? parts.join("\n\n") : undefined;
};

/** The last assistant message with text is the answer; the last user message before it, the
 * question. Anything that is not such a message (custom entries, tool results) is passed over. */
export const lastTurn = (messages: readonly unknown[]): Turn => {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (!isRecord(m) || m.role !== "assistant") continue;
		const text = textOf(m.content);
		if (text === undefined || text.trim() === "") continue;
		for (let j = i - 1; j >= 0; j--) {
			const u = messages[j];
			if (isRecord(u) && u.role === "user") {
				const prompt = textOf(u.content);
				return prompt !== undefined && prompt.trim() !== "" ? { prompt, text } : { text };
			}
		}
		return { text };
	}
	return {};
};

/** The fields of a reply before its limits are applied. */
export type ReplyDraft = Omit<ReplyRecord, "v" | "truncated">;

/** A Reply from a draft, with text and prompt cut to their limits (marked `truncated`). */
export const buildReply = (draft: ReplyDraft): Result<Reply, ReplyInvalid> => {
	const text = truncateUtf8(draft.text, MAX_TEXT_BYTES);
	const prompt = draft.prompt === undefined ? undefined : truncateUtf8(draft.prompt, MAX_PROMPT_BYTES);
	const cut = text.cut || (prompt?.cut ?? false);
	return replyOf({
		v: REPLY_VERSION,
		...draft,
		text: text.text,
		...(prompt === undefined ? {} : { prompt: prompt.text }),
		...(cut ? { truncated: true } : {}),
	});
};

/** `<session>.<at>.<nonce>.json`: a reply's file name, and its identity. */
export const fileName = (reply: Reply, nonce: string): string => `${reply.session}.${reply.at}.${nonce}.json`;

/** The session and time a reply file name carries, or null for anything else. */
export const nameInfo = (file: string): Readonly<{ session: string; at: number }> | null => {
	const m = /^([A-Za-z0-9_-]+)\.(\d{13})\.[a-z0-9]{1,16}\.json$/.exec(file);
	return m !== null && m[1] !== undefined && m[2] !== undefined && m[1].length <= MAX_SESSION
		? { session: m[1], at: Number(m[2]) }
		: null;
};

/** The files to delete so that `session` keeps its newest `keep`. Other sessions' files, and
 * anything that is not a reply file, are never chosen. */
export const toPrune = (files: readonly string[], session: string, keep: number = KEEP_PER_SESSION): readonly string[] =>
	files
		.flatMap((file) => {
			const info = nameInfo(file);
			return info !== null && info.session === session ? [{ file, at: info.at }] : [];
		})
		.sort((a, b) => b.at - a.at || (a.file < b.file ? 1 : -1))
		.slice(keep)
		.map((m) => m.file);

/** The pid of a listener registration (nvim-<pid>.json), or null for anything else. */
export const listenerPid = (decoded: unknown): number | null =>
	isRecord(decoded) && decoded.agent === "nvim" && isPosInt(decoded.pid) ? decoded.pid : null;
