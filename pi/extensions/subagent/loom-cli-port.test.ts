import { describe, expect, it } from "bun:test";
import { connectCliWorkers, LOOM_CLI_WORKER_CHANNEL, type CliWorkerPort } from "./loom-cli-port";

const port = (): CliWorkerPort => ({ signedIn: () => true, refusal: () => null, run: () => Promise.reject(new Error("not run")) });
/** A bus on which each of `answers` is a listener that replies with it. */
const bus = (...answers: readonly unknown[]) => ({
	emit: (channel: string, event: unknown) => {
		expect(channel).toBe(LOOM_CLI_WORKER_CHANNEL);
		for (const answer of answers) (event as { respond: (value: unknown) => void }).respond(answer);
	},
});

describe("connectCliWorkers", () => {
	it("takes the last Loom that answers, which is the one a reload loaded", () => {
		const live = port();
		expect(connectCliWorkers(bus(port(), live))).toBe(live);
	});

	it("finds none without Loom, or in an answer that is not a port", () => {
		expect(connectCliWorkers(bus())).toBeUndefined();
		expect(connectCliWorkers(bus(null, "port", {}, { ...port(), run: "no" }))).toBeUndefined();
	});
});
