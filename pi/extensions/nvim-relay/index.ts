/**
 * nvim-relay: lets relay.nvim ship selections from Neovim into this Pi session.
 *
 * On session_start (interactive TUI sessions only) the extension serves a Unix socket at
 * $XDG_RUNTIME_DIR/relay/pi-<pid>.sock and writes pi-<pid>.json beside it so Neovim can find
 * the session by its cwd. A draft lands in the editor (pasteToEditor); a submit starts a turn,
 * or queues as followUp/steer behind a running one. Both files go on session_shutdown.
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

type Running = Readonly<{ server: RelayServer; paths: RelayPaths }>;

/** The directory is private to this user, creating it if needed. */
const ensurePrivateDir = (dir: string): Result<null, string> => {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = statSync(dir);
	const uid = process.getuid?.();
	if (uid !== undefined && stat.uid !== uid) return { ok: false, error: `${dir} is owned by uid ${stat.uid}, not ${uid}` };
	if ((stat.mode & 0o077) !== 0) {
		return { ok: false, error: `${dir} is accessible to other users (mode ${(stat.mode & 0o777).toString(8)})` };
	}
	return { ok: true, value: null };
};

const writeAtomically = (path: string, content: string): void => {
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, content, { mode: 0o600 });
	renameSync(tmp, path);
};

const STATUS_KEY = "nvim-relay";
const STATUS_MS = 4_000;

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
				return { ok: true, value: null };
			case "send":
				pi.sendUserMessage(action.text);
				return { ok: true, value: null };
			case "queue":
				pi.sendUserMessage(action.text, { deliverAs: action.deliverAs });
				return { ok: true, value: null };
			default:
				return assertNever(action);
		}
	};

export default function nvimRelay(pi: ExtensionAPI): void {
	let running: Running | undefined;
	let session: ExtensionContext | undefined;
	let statusTimer: ReturnType<typeof setTimeout> | undefined;

	/** A footer note that a draft arrived; setStatus also requests the render the paste needs. */
	const announce = (ctx: ExtensionContext): void => {
		clearTimeout(statusTimer);
		ctx.ui.setStatus(STATUS_KEY, "↳ pasted from Neovim");
		statusTimer = setTimeout(() => {
			statusTimer = undefined;
			if (session === ctx) ctx.ui.setStatus(STATUS_KEY, undefined);
		}, STATUS_MS);
	};
	const deliver = sessionDelivery(pi, () => session, announce);

	const register = (ctx: ExtensionContext, paths: RelayPaths): void => {
		const registration = registrationOf(paths, process.pid, ctx.cwd, pi.getSessionName(), process.env.TMUX_PANE);
		writeAtomically(paths.registration, `${JSON.stringify(registration)}\n`);
	};

	const stop = async (): Promise<void> => {
		const current = running;
		running = undefined;
		session = undefined;
		clearTimeout(statusTimer);
		statusTimer = undefined;
		if (current === undefined) return;
		unlinkIfPresent(current.paths.registration);
		await current.server.close();
	};

	pi.on("session_start", async (_event, ctx) => {
		await stop();
		if (ctx.mode !== "tui") return; // print/json/rpc runs have no one at the editor
		const paths = relayPaths(process.env, process.getuid?.() ?? 0, process.pid);
		try {
			const dir = ensurePrivateDir(paths.dir);
			if (!dir.ok) {
				ctx.ui.notify(`nvim-relay disabled: ${dir.error}`, "warning");
				return;
			}
			running = { server: await startRelayServer(paths.socket, deliver), paths };
			session = ctx;
			register(ctx, paths);
		} catch (error) {
			await stop();
			ctx.ui.notify(`nvim-relay disabled: ${errorMessage(error)}`, "warning");
		}
	});

	// Keep the label Neovim's picker shows in step with /name.
	pi.on("session_info_changed", (_event, ctx) => {
		if (running !== undefined) register(ctx, running.paths);
	});

	pi.on("session_shutdown", stop);
}
