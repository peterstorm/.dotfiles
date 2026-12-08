// The extension shell against a stub Pi API: lifecycle, registration, and the session port.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import nvimRelay, { sessionDelivery } from "./index";
import type { RelayRequest, RequestId } from "./protocol";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

let runtime = "";
const savedXdg = process.env.XDG_RUNTIME_DIR;
const savedPane = process.env.TMUX_PANE;

beforeEach(() => {
	runtime = mkdtempSync(join(tmpdir(), "nvim-relay-rt-"));
	process.env.XDG_RUNTIME_DIR = runtime;
	process.env.TMUX_PANE = "%7";
});

afterEach(() => {
	rmSync(runtime, { recursive: true, force: true });
	if (savedXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
	else process.env.XDG_RUNTIME_DIR = savedXdg;
	if (savedPane === undefined) delete process.env.TMUX_PANE;
	else process.env.TMUX_PANE = savedPane;
});

const registrationPath = () => join(runtime, "relay", `pi-${process.pid}.json`);
const socketPath = () => join(runtime, "relay", `pi-${process.pid}.sock`);

/** A stub Pi API and context that record what the extension does. */
function harness(options: Readonly<{ mode?: ExtensionContext["mode"]; idle?: boolean; name?: string }> = {}) {
	const handlers = new Map<string, Handler>();
	const sent: Array<Readonly<{ text: string; deliverAs?: string }>> = [];
	const pasted: string[] = [];
	const notices: string[] = [];
	const statuses: Array<string | undefined> = [];
	let name = options.name;
	const pi = {
		on: (event: string, handler: Handler) => {
			handlers.set(event, handler);
			return () => handlers.delete(event);
		},
		sendUserMessage: (text: string, opts?: { deliverAs?: string }) => {
			sent.push({ text, ...(opts?.deliverAs ? { deliverAs: opts.deliverAs } : {}) });
		},
		getSessionName: () => name,
	} as unknown as ExtensionAPI;
	const ctx = {
		mode: options.mode ?? "tui",
		cwd: "/home/u/proj",
		isIdle: () => options.idle ?? true,
		ui: {
			pasteToEditor: (text: string) => pasted.push(text),
			notify: (message: string) => notices.push(message),
			setStatus: (_key: string, text: string | undefined) => statuses.push(text),
		},
	} as unknown as ExtensionContext;
	nvimRelay(pi);
	const fire = async (event: string) => {
		await handlers.get(event)?.({ type: event }, ctx);
	};
	return { fire, sent, pasted, notices, statuses, rename: (n: string) => (name = n) };
}

const ask = (line: string): Promise<string> =>
	new Promise((resolve, reject) => {
		const socket = connect(socketPath());
		let received = "";
		socket.on("data", (c) => (received += c.toString()));
		socket.on("end", () => resolve(received));
		socket.on("error", reject);
		socket.write(`${line}\n`);
	});

describe("nvim-relay extension", () => {
	it("registers a TUI session where Neovim looks", async () => {
		const h = harness({ name: "auth work" });
		await h.fire("session_start");
		expect(JSON.parse(readFileSync(registrationPath(), "utf8"))).toEqual({
			v: 1,
			agent: "pi",
			pid: process.pid,
			cwd: "/home/u/proj",
			socket: socketPath(),
			label: "auth work",
			tmuxPane: "%7",
		});
		await h.fire("session_shutdown");
	});

	it("pastes a draft into the editor and flashes a footer status (which renders it)", async () => {
		const h = harness();
		await h.fire("session_start");
		const answer = await ask(JSON.stringify({ v: 1, id: "d1", delivery: "draft", urgency: "followUp", text: "src/a.ts:3" }));
		expect(JSON.parse(answer)).toEqual({ v: 1, id: "d1", ok: true });
		expect(h.pasted).toEqual(["src/a.ts:3"]);
		expect(h.statuses).toEqual(["↳ pasted from Neovim"]);
		expect(h.sent).toEqual([]);
		await h.fire("session_shutdown");
	});

	it("does not register print, json or rpc runs", async () => {
		const h = harness({ mode: "print" });
		await h.fire("session_start");
		expect(existsSync(registrationPath())).toBe(false);
		expect(existsSync(socketPath())).toBe(false);
	});

	it("removes socket and registration on shutdown, and shutdown twice is harmless", async () => {
		const h = harness();
		await h.fire("session_start");
		await h.fire("session_shutdown");
		await h.fire("session_shutdown");
		expect(existsSync(registrationPath())).toBe(false);
		expect(existsSync(socketPath())).toBe(false);
	});

	it("re-registers with the new name", async () => {
		const h = harness();
		await h.fire("session_start");
		h.rename("renamed");
		await h.fire("session_info_changed");
		expect(JSON.parse(readFileSync(registrationPath(), "utf8")).label).toBe("renamed");
		await h.fire("session_shutdown");
	});

	it("refuses to serve from a directory other users can reach", async () => {
		mkdirSync(join(runtime, "relay"), { mode: 0o755 });
		chmodSync(join(runtime, "relay"), 0o755);
		const h = harness();
		await h.fire("session_start");
		expect(existsSync(socketPath())).toBe(false);
		expect(h.notices[0]).toContain("accessible to other users");
	});
});

describe("sessionDelivery", () => {
	const request = (over: Partial<RelayRequest>): RelayRequest => ({
		id: "x" as RequestId,
		delivery: "submit",
		urgency: "followUp",
		text: "t",
		...over,
	});

	const port = (idle: boolean, live = true) => {
		const sent: Array<Readonly<{ text: string; deliverAs?: string }>> = [];
		let announced = 0;
		const ctx = { isIdle: () => idle, ui: { pasteToEditor: () => undefined } } as unknown as ExtensionContext;
		const pi = {
			sendUserMessage: (text: string, opts?: { deliverAs?: string }) =>
				sent.push({ text, ...(opts?.deliverAs ? { deliverAs: opts.deliverAs } : {}) }),
		} as unknown as Pick<ExtensionAPI, "sendUserMessage">;
		const deliver = sessionDelivery(pi, () => (live ? ctx : undefined), () => announced++);
		return { deliver, sent, announced: () => announced };
	};

	it("announces a paste, and only a paste", () => {
		const p = port(true);
		p.deliver(request({ delivery: "draft" }));
		p.deliver(request({}));
		expect(p.announced()).toBe(1);
	});

	it("starts a turn when idle", () => {
		const p = port(true);
		expect(p.deliver(request({}))).toEqual({ ok: true, value: null });
		expect(p.sent).toEqual([{ text: "t" }]);
	});

	it("queues behind a running turn", () => {
		const p = port(false);
		p.deliver(request({ urgency: "steer" }));
		expect(p.sent).toEqual([{ text: "t", deliverAs: "steer" }]);
	});

	it("refuses when no session is active", () => {
		expect(port(true, false).deliver(request({}))).toEqual({
			ok: false,
			error: { kind: "delivery-failed", message: "no active session" },
		});
	});
});
