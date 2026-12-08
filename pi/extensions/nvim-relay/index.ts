/**
 * nvim-relay: lets relay.nvim ship selections from Neovim into this Pi session.
 *
 * On session_start (interactive TUI sessions only) the extension serves a Unix socket,
 * pi-<pid>.sock, and writes pi-<pid>.json beside it so Neovim can find the session by its cwd.
 * Both live in $XDG_RUNTIME_DIR/relay, or $TMPDIR/relay-<uid> (/tmp/relay-<uid>) when
 * XDG_RUNTIME_DIR is unset. A draft lands in the editor (pasteToEditor); a submit starts a
 * turn, or queues as followUp/steer behind a running one. Both files go on session_shutdown.
 *
 * Trust boundary: whoever can write the socket can prompt this agent. The directory must be
 * owned by this user with no group/other access, or the extension refuses to serve.
 */
import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Result } from "../model-routing/policy";
import { errorMessage } from "../model-routing/served";
import { assertNever, planDelivery, registrationOf, relayPaths, type RelayPaths } from "./protocol";
import { startRelayServer, unlinkIfPresent, type DeliverPort, type RelayServer } from "./server";

/** The extension's whole lifecycle. A session is known before the server listens, so a
 * request arriving during start-up is delivered, not refused. */
type State =
	| Readonly<{ kind: "off" }>
	| Readonly<{ kind: "starting"; session: ExtensionContext; paths: RelayPaths }>
	| Readonly<{ kind: "serving"; session: ExtensionContext; paths: RelayPaths; server: RelayServer }>;

/** Whether a directory with this owner and mode keeps the socket private to `uid`. */
export const privateDir = (
	dir: string,
	stat: Readonly<{ uid: number; mode: number }>,
	uid: number | undefined,
): Result<null, string> => {
	if (uid !== undefined && stat.uid !== uid) return { ok: false, error: `${dir} is owned by uid ${stat.uid}, not ${uid}` };
	if ((stat.mode & 0o077) !== 0) {
		return { ok: false, error: `${dir} is accessible to other users (mode ${(stat.mode & 0o777).toString(8)})` };
	}
	return { ok: true, value: null };
};

/** The directory is private to this user, creating it if needed. */
const ensurePrivateDir = (dir: string): Result<null, string> => {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return privateDir(dir, statSync(dir), process.getuid?.());
};

const writeAtomically = (path: string, content: string): void => {
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, content, { mode: 0o600 });
	renameSync(tmp, path);
};

export const STATUS_KEY = "nvim-relay";
export const STATUS_MS = 4_000;

/** The production DeliverPort: the session's editor for drafts, its queue for submits.
 * `announced` runs after a paste: pasteToEditor feeds the editor without requesting a render,
 * so without it the draft stays invisible until the next keypress. */
export const sessionDelivery =
	(
		pi: Pick<ExtensionAPI, "sendUserMessage">,
		session: () => ExtensionContext | undefined,
		announced: (ctx: ExtensionContext) => void,
	): DeliverPort =>
	(request) => {
		const ctx = session();
		if (ctx === undefined) return { ok: false, error: { kind: "delivery-failed", message: "no active session" } };
		const action = planDelivery(request, ctx.isIdle());
		switch (action.kind) {
			case "paste":
				ctx.ui.pasteToEditor(action.text);
				announced(ctx);
				break;
			case "send":
				pi.sendUserMessage(action.text);
				break;
			case "queue":
				pi.sendUserMessage(action.text, { deliverAs: action.deliverAs });
				break;
			default:
				return assertNever(action);
		}
		return { ok: true, value: null };
	};

export default function nvimRelay(pi: ExtensionAPI): void {
	let state: State = { kind: "off" };
	let statusTimer: ReturnType<typeof setTimeout> | undefined;

	const sessionOf = (s: State): ExtensionContext | undefined => (s.kind === "off" ? undefined : s.session);

	const clearStatusTimer = (): void => {
		clearTimeout(statusTimer);
		statusTimer = undefined;
	};

	/** A footer note that a draft arrived; setStatus also requests the render the paste needs. */
	const announce = (ctx: ExtensionContext): void => {
		clearStatusTimer();
		ctx.ui.setStatus(STATUS_KEY, "↳ pasted from Neovim");
		statusTimer = setTimeout(() => {
			statusTimer = undefined;
			if (sessionOf(state) === ctx) ctx.ui.setStatus(STATUS_KEY, undefined);
		}, STATUS_MS);
	};
	const deliver = sessionDelivery(pi, () => sessionOf(state), announce);

	const register = (ctx: ExtensionContext, paths: RelayPaths): void => {
		const registration = registrationOf(paths, ctx.cwd, pi.getSessionName(), process.env.TMUX_PANE);
		writeAtomically(paths.registration, `${JSON.stringify(registration)}\n`);
	};

	/** Move to `next`, then tear down what the previous state held. */
	const enter = async (next: State): Promise<void> => {
		const previous = state;
		state = next;
		clearStatusTimer();
		if (previous.kind !== "serving") return;
		try {
			unlinkIfPresent(previous.paths.registration); // first, so Neovim stops finding the session
		} finally {
			await previous.server.close();
		}
	};

	const stop = (): Promise<void> => enter({ kind: "off" });

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return stop(); // print/json/rpc runs have no one at the editor
		const paths = relayPaths(process.env, process.getuid?.() ?? 0, process.pid);
		// Claimed before the first await: any later event replaces it, and this start then
		// stands down instead of leaving a server nobody tracks.
		const starting: State = { kind: "starting", session: ctx, paths };
		const current = (): boolean => state === starting;
		try {
			await enter(starting);
			if (!current()) return;
			const dir = ensurePrivateDir(paths.dir);
			if (!dir.ok) {
				await stop();
				ctx.ui.notify(`nvim-relay disabled: ${dir.error}`, "warning");
				return;
			}
			const server = await startRelayServer(paths.socket, deliver);
			if (!current()) {
				await server.close();
				return;
			}
			state = { kind: "serving", session: ctx, paths, server };
			register(ctx, paths);
		} catch (error) {
			if (sessionOf(state) === ctx) await stop();
			ctx.ui.notify(`nvim-relay disabled: ${errorMessage(error)}`, "warning");
		}
	});

	// Keep the label Neovim's picker shows in step with /name.
	pi.on("session_info_changed", (_event, ctx) => {
		if (state.kind !== "serving") return;
		try {
			register(ctx, state.paths);
		} catch (error) {
			ctx.ui.notify(`nvim-relay could not update its registration: ${errorMessage(error)}`, "warning");
		}
	});

	pi.on("session_shutdown", stop);
}
