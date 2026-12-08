// The real Unix socket server with a fake DeliverPort: framing, replay, limits, failures.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_REQUEST_BYTES, type RelayRequest } from "./protocol";
import { startRelayServer, type DeliverPort, type RelayServer } from "./server";

let dir = "";
let socketPath = "";
let server: RelayServer | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nvim-relay-"));
	socketPath = join(dir, "pi-1.sock");
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	rmSync(dir, { recursive: true, force: true });
});

/** Send raw bytes, resolve with the full response text once the server ends the stream. */
const exchange = (payload: string | Buffer): Promise<string> =>
	new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		let received = "";
		socket.on("data", (chunk) => {
			received += chunk.toString("utf8");
		});
		socket.on("end", () => resolve(received));
		socket.on("error", reject);
		socket.write(payload);
	});

const request = (id: string, over: Readonly<Record<string, unknown>> = {}): string =>
	`${JSON.stringify({ v: 1, id, delivery: "draft", urgency: "followUp", text: "src/a.ts:1", ...over })}\n`;

const recording = (): { port: DeliverPort; seen: RelayRequest[] } => {
	const seen: RelayRequest[] = [];
	return {
		seen,
		port: (r) => {
			seen.push(r);
			return { ok: true, value: null };
		},
	};
};

describe("relay server", () => {
	it("delivers one request and answers with one line", async () => {
		const fake = recording();
		server = await startRelayServer(socketPath, fake.port);
		expect(await exchange(request("a"))).toBe('{"v":1,"id":"a","ok":true}\n');
		expect(fake.seen.map((r) => r.id as string)).toEqual(["a"]);
	});

	it("is private to this user", async () => {
		server = await startRelayServer(socketPath, recording().port);
		expect(statSync(socketPath).mode & 0o777).toBe(0o600);
	});

	it("answers a retried id from memory without delivering twice", async () => {
		const fake = recording();
		server = await startRelayServer(socketPath, fake.port);
		const first = await exchange(request("same"));
		const second = await exchange(request("same"));
		expect(second).toBe(first);
		expect(fake.seen).toHaveLength(1);
	});

	it("reassembles a request split across writes", async () => {
		const fake = recording();
		server = await startRelayServer(socketPath, fake.port);
		const full = request("split");
		const answer = await new Promise<string>((resolve) => {
			const socket = connect(socketPath, () => {
				socket.write(full.slice(0, 10));
				setTimeout(() => socket.write(full.slice(10)), 20);
			});
			let received = "";
			socket.on("data", (c) => (received += c.toString()));
			socket.on("end", () => resolve(received));
		});
		expect(answer).toBe('{"v":1,"id":"split","ok":true}\n');
	});

	it("reports malformed input with the id it could read", async () => {
		const fake = recording();
		server = await startRelayServer(socketPath, fake.port);
		const answer = JSON.parse(await exchange(request("m", { delivery: "now" })));
		expect(answer).toMatchObject({ v: 1, id: "m", ok: false, error: { kind: "malformed" } });
		expect(fake.seen).toHaveLength(0);
	});

	it("refuses an oversized request without waiting for its end", async () => {
		server = await startRelayServer(socketPath, recording().port);
		const answer = JSON.parse(await exchange(Buffer.alloc(MAX_REQUEST_BYTES + 10, 0x61)));
		expect(answer).toMatchObject({ ok: false, error: { kind: "too-large" } });
	});

	it("turns a throwing session into a delivery-failed answer", async () => {
		server = await startRelayServer(socketPath, () => {
			throw new Error("editor unavailable");
		});
		expect(JSON.parse(await exchange(request("t")))).toEqual({
			v: 1,
			id: "t",
			ok: false,
			error: { kind: "delivery-failed", message: "editor unavailable" },
		});
	});

	it("replaces a stale socket file left by a crash", async () => {
		writeFileSync(socketPath, "stale");
		server = await startRelayServer(socketPath, recording().port);
		expect(await exchange(request("s"))).toContain('"ok":true');
	});

	it("removes its socket on close", async () => {
		server = await startRelayServer(socketPath, recording().port);
		await server.close();
		server = undefined;
		expect(existsSync(socketPath)).toBe(false);
	});
});
