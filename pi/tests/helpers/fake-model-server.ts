// Shared helpers for SDK-level pi tests: a fake OpenAI-compatible chat-completions
// server whose responses are scripted per request (a short stop response by default)
// plus the journal-poking utilities the e2e contracts share.
// SSE shape mirrors the heredoc servers in tests/pi-*-contract.sh (those stay
// self-contained: separate processes that cannot import TS).
import { createServer, type Server, type ServerResponse } from "node:http";

export type JournalEntry = Readonly<{
	type: string;
	customType?: string;
	data?: unknown;
	content?: unknown;
	message?: { role: string; content: unknown; stopReason?: string };
}>;

export const textOf = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.filter((part) => part?.type === "text").map((part) => (part as { text: string }).text).join("\n");
	return "";
};

export const waitFor = async (predicate: () => boolean, what: string, timeoutMs = 10_000): Promise<void> => {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
};

export type FakeModelResponsePlan =
	| Readonly<{ kind: "stop"; text: string }>
	| Readonly<{ kind: "tool-call"; name: string; arguments: string }>
	| Readonly<{ kind: "device-error"; code: number }>
	| Readonly<{ kind: "error"; message: string }>;

export type FakeModelServer = Readonly<{
	port: number;
	bodies: () => readonly unknown[];
	close: () => Promise<void>;
}>;

const writeSseChoices = (res: ServerResponse, choices: readonly unknown[]): void => {
	res.writeHead(200, { "content-type": "text/event-stream" });
	const base = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 0, model: "fakemodel" };
	for (const choice of choices) {
		res.write(`data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`);
	}
	res.write(`data: ${JSON.stringify({
		...base,
		choices: [],
		usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
	})}\n\n`);
	res.write("data: [DONE]\n\n");
	res.end();
};

const writeTextStopSse = (res: ServerResponse, text: string): void =>
	writeSseChoices(res, [
		{ index: 0, delta: { content: text }, finish_reason: null },
		{ index: 0, delta: {}, finish_reason: "stop" },
	]);

const writeToolCallSse = (res: ServerResponse, name: string, args: string): void =>
	writeSseChoices(res, [
		{
			index: 0,
			delta: { tool_calls: [{ index: 0, id: "call_fake", type: "function", function: { name, arguments: args } }] },
			finish_reason: null,
		},
		{ index: 0, delta: {}, finish_reason: "tool_calls" },
	]);

const writeErrorSse = (
	res: ServerResponse,
	error: Readonly<{ type: string; message: string; code: string | null }>,
): void => {
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.write(`data: ${JSON.stringify({
		error: { type: error.type, message: error.message, param: null, code: error.code },
	})}\n\n`);
	res.end();
};

export const startFakeModelServer = async (
	responses: readonly [FakeModelResponsePlan, ...FakeModelResponsePlan[]] =
		[{ kind: "stop", text: "Acknowledged." }],
): Promise<FakeModelServer> => {
	const bodies: unknown[] = [];
	const server: Server = createServer((req, res) => {
		if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
			res.writeHead(404).end();
			return;
		}
		let raw = "";
		req.on("data", (chunk) => {
			raw += chunk;
		});
		req.on("end", () => {
			let body: unknown;
			try {
				body = JSON.parse(raw);
			} catch {
				// unread-failure: malformed request body gets HTTP 400 and is recorded raw
				bodies.push(raw);
				res.writeHead(400).end();
				return;
			}
			bodies.push(body);
			const plan = responses[Math.min(bodies.length - 1, responses.length - 1)];
			if (plan.kind === "stop") {
				writeTextStopSse(res, plan.text);
				return;
			}
			if (plan.kind === "tool-call") {
				writeToolCallSse(res, plan.name, plan.arguments);
				return;
			}
			if (plan.kind === "device-error") {
				writeErrorSse(res, {
					type: "server_error",
					message: `prepared model reported device error ${plan.code}`,
					code: "server_error",
				});
				return;
			}
			writeErrorSse(res, { type: "invalid_request_error", message: plan.message, code: null });
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	return {
		port,
		bodies: () => bodies,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
};

/** models.json content for the fake provider, pinned as the session default. */
export const fakeProviderModelsJson = (port: number): string =>
	JSON.stringify({
		providers: {
			fakeprov: {
				baseUrl: `http://127.0.0.1:${port}/v1`,
				api: "openai-completions",
				apiKey: "fake-key",
				models: [{
					id: "fakemodel",
					name: "Fake Model",
					reasoning: false,
					input: ["text"],
					contextWindow: 8192,
					maxTokens: 8192,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				}],
			},
		},
	});

/** Settings that pin the fake provider: without a default, provider-default
 * discovery picks a real configured provider (env-auth) and turns leave localhost. */
export const fakeProviderSettings = (): Record<string, unknown> => ({
	compaction: { enabled: false },
	defaultProvider: "fakeprov",
	defaultModel: "fakemodel",
});
