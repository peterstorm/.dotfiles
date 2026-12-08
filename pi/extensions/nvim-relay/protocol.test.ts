import { describe, expect, it } from "bun:test";
import {
	encodeResponse,
	MAX_REQUEST_BYTES,
	parseRequest,
	planDelivery,
	registrationOf,
	relayPaths,
	remember,
	type RelayRequest,
	type ReplayCache,
	type RequestId,
} from "./protocol";

const line = (over: Readonly<Record<string, unknown>> = {}): string =>
	JSON.stringify({ v: 1, id: "n-1", delivery: "submit", urgency: "followUp", text: "src/a.ts:1-2", ...over });

/** Seeded generator so a failing property reproduces. */
const rng = (seed: number) => () => {
	seed = (seed * 1103515245 + 12345) % 2 ** 31;
	return seed / 2 ** 31;
};

describe("parseRequest", () => {
	it("parses a valid line", () => {
		expect(parseRequest(line())).toEqual({
			ok: true,
			value: { id: "n-1" as RequestId, delivery: "submit", urgency: "followUp", text: "src/a.ts:1-2" },
		});
	});

	it.each([
		["not JSON", "{", null, "not JSON"],
		["an array", "[1]", null, "not a JSON object"],
		["another version", line({ v: 2 }), "n-1", "unsupported protocol version 2"],
		["a missing id", line({ id: undefined }), null, "id must be"],
		["an empty id", line({ id: "" }), null, "id must be"],
		["an unknown delivery", line({ delivery: "now" }), "n-1", "delivery must be"],
		["an unknown urgency", line({ urgency: "asap" }), "n-1", "urgency must be"],
		["blank text", line({ text: "  \n" }), "n-1", "text must be"],
		["non-string text", line({ text: 3 }), "n-1", "text must be"],
	])("rejects %s as malformed, keeping the id it could read", (_name, raw, id, message) => {
		const parsed = parseRequest(raw);
		expect(parsed.ok).toBe(false);
		if (parsed.ok) return;
		expect(parsed.error.id as string | null).toBe(id);
		expect(parsed.error.rejection.kind).toBe("malformed");
		expect(parsed.error.rejection.message).toContain(message);
	});

	it("rejects an oversized line before parsing it", () => {
		const parsed = parseRequest(line({ text: "x".repeat(MAX_REQUEST_BYTES) }));
		expect(parsed.ok ? undefined : parsed.error.rejection.kind).toBe("too-large");
	});

	it("never throws, whatever the line (property)", () => {
		const next = rng(20261208);
		const alphabet = ['{', '}', '"', ':', ',', 'v', '1', 'id', 'text', 'null', '[', ']', '\\', ' ', 'draft'];
		for (let i = 0; i < 500; i++) {
			const raw = Array.from({ length: Math.floor(next() * 20) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
			expect(() => parseRequest(raw)).not.toThrow();
		}
	});
});

describe("planDelivery", () => {
	const request = (over: Partial<RelayRequest>): RelayRequest => ({
		id: "x" as RequestId,
		delivery: "submit",
		urgency: "followUp",
		text: "t",
		...over,
	});

	it("pastes a draft whether or not the agent is busy", () => {
		expect(planDelivery(request({ delivery: "draft" }), true)).toEqual({ kind: "paste", text: "t" });
		expect(planDelivery(request({ delivery: "draft" }), false)).toEqual({ kind: "paste", text: "t" });
	});

	it("sends a submit to an idle agent", () => {
		expect(planDelivery(request({}), true)).toEqual({ kind: "send", text: "t" });
	});

	it("queues a submit behind a running turn with the asked urgency", () => {
		expect(planDelivery(request({ urgency: "steer" }), false)).toEqual({ kind: "queue", text: "t", deliverAs: "steer" });
		expect(planDelivery(request({}), false)).toEqual({ kind: "queue", text: "t", deliverAs: "followUp" });
	});
});

describe("encodeResponse", () => {
	it("encodes success and refusal as the protocol lines", () => {
		expect(JSON.parse(encodeResponse("a" as RequestId, { ok: true, value: null }))).toEqual({ v: 1, id: "a", ok: true });
		expect(JSON.parse(encodeResponse(null, { ok: false, error: { kind: "malformed", message: "m" } }))).toEqual({
			v: 1,
			id: null,
			ok: false,
			error: { kind: "malformed", message: "m" },
		});
	});
});

describe("remember", () => {
	it("keeps at most capacity entries, evicting the oldest, without touching its input (property)", () => {
		const next = rng(7);
		for (let run = 0; run < 100; run++) {
			const capacity = 1 + Math.floor(next() * 5);
			let cache: ReplayCache = new Map();
			const order: string[] = [];
			for (let i = 0; i < Math.floor(next() * 20); i++) {
				const id = `r${Math.floor(next() * 8)}`;
				const before = new Map(cache);
				cache = remember(cache, id as RequestId, `resp-${id}`, capacity);
				expect(before.size).toBeLessThanOrEqual(capacity);
				const at = order.indexOf(id);
				if (at !== -1) order.splice(at, 1);
				order.push(id);
				expect([...cache.keys()]).toEqual(order.slice(-capacity));
			}
		}
	});
});

describe("relayPaths", () => {
	it("prefers XDG_RUNTIME_DIR", () => {
		expect(relayPaths({ XDG_RUNTIME_DIR: "/run/user/1000" }, 1000, 42)).toEqual({
			dir: "/run/user/1000/relay",
			socket: "/run/user/1000/relay/pi-42.sock",
			registration: "/run/user/1000/relay/pi-42.json",
		});
	});

	it("falls back to TMPDIR, then /tmp, per uid", () => {
		expect(relayPaths({ TMPDIR: "/var/tmp/" }, 501, 1).dir).toBe("/var/tmp/relay-501");
		expect(relayPaths({}, 501, 1).dir).toBe("/tmp/relay-501");
		expect(relayPaths({ XDG_RUNTIME_DIR: "" }, 501, 1).dir).toBe("/tmp/relay-501");
	});
});

describe("registrationOf", () => {
	const paths = relayPaths({ XDG_RUNTIME_DIR: "/run/user/1" }, 1, 9);

	it("records what Neovim needs to find and label the session", () => {
		expect(registrationOf(paths, 9, "/home/u/proj", "auth work", "%3")).toEqual({
			v: 1,
			agent: "pi",
			pid: 9,
			cwd: "/home/u/proj",
			socket: "/run/user/1/relay/pi-9.sock",
			label: "auth work",
			tmuxPane: "%3",
		});
	});

	it("omits an empty label and a malformed pane", () => {
		const registration = registrationOf(paths, 9, "/p", "", "3;rm");
		expect("label" in registration).toBe(false);
		expect("tmuxPane" in registration).toBe(false);
	});
});
