/**
 * The nvim-relay socket server: one request line in, one response line out, per connection.
 * Delivery is a port, so tests drive the real socket with a fake session.
 */
import { chmodSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import type { Result } from "../model-routing/policy";
import { errorMessage } from "../model-routing/served";
import {
	encodeResponse,
	MAX_REQUEST_BYTES,
	parseRequest,
	remember,
	tooLarge,
	type RelayRequest,
	type Rejection,
	type ReplayCache,
} from "./protocol";

/** Hands a parsed request to the session. Synchronous: Pi queues the work itself. */
export type DeliverPort = (request: RelayRequest) => Result<null, Rejection>;

export type RelayServer = Readonly<{ close: () => Promise<void> }>;

const IDLE_CLIENT_MS = 5_000;

export const unlinkIfPresent = (path: string): void => {
	try {
		unlinkSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
};

export const startRelayServer = async (socketPath: string, deliver: DeliverPort): Promise<RelayServer> => {
	let replay: ReplayCache = new Map();

	const answer = (line: string): string => {
		const parsed = parseRequest(line);
		if (!parsed.ok) return encodeResponse(parsed.error.id, { ok: false, error: parsed.error.rejection });
		const request = parsed.value;
		const earlier = replay.get(request.id);
		if (earlier !== undefined) return earlier; // a retried request is answered, not delivered twice
		let outcome: Result<null, Rejection>;
		try {
			outcome = deliver(request);
		} catch (error) {
			outcome = { ok: false, error: { kind: "delivery-failed", message: errorMessage(error) } };
		}
		const response = encodeResponse(request.id, outcome);
		replay = remember(replay, request.id, response);
		return response;
	};

	const serve = (socket: Socket): void => {
		socket.setTimeout(IDLE_CLIENT_MS, () => socket.destroy());
		const chunks: Buffer[] = [];
		let size = 0;
		let done = false;
		socket.on("data", (chunk: Buffer) => {
			if (done) return;
			const newline = chunk.indexOf(0x0a);
			const head = newline === -1 ? chunk : chunk.subarray(0, newline);
			chunks.push(head);
			size += head.length;
			if (size > MAX_REQUEST_BYTES) {
				done = true;
				socket.end(`${encodeResponse(null, { ok: false, error: tooLarge() })}\n`);
				return;
			}
			if (newline === -1) return;
			done = true;
			socket.end(`${answer(Buffer.concat(chunks).toString("utf8"))}\n`);
		});
		socket.on("error", () => socket.destroy());
	};

	// A socket file left by a crashed process with this pid would make listen fail.
	unlinkIfPresent(socketPath);
	const server = createServer(serve);
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});
	chmodSync(socketPath, 0o600);

	return {
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				unlinkIfPresent(socketPath);
			}),
	};
};
