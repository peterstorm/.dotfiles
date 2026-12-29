/**
 * The launcher's side of Loom's CLI worker port: `agy` and `claude`, each run as a whole program that
 * does one task. Loom owns everything about them (which tasks they may take, whether they are signed in,
 * how they are run) and answers with the port itself; its side is `pi/cli-worker-port.ts` there.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { BackendOutage, CliBackend, OutageScope } from "../model-routing/policy.js";
import type { SubagentLaunchEventBus } from "./loom-launch-port.js";

export const LOOM_CLI_WORKER_CHANNEL = "loom:cli-worker:v1";

/** An outage as Loom tells it. An older Loom does not say of what it is, and means the backend. */
export type ReportedOutage = Readonly<BackendOutage & { scope?: OutageScope }>;

/** One tool call of a CLI worker, in Pi's own names. */
export type CliStep = Readonly<{ name: string; args: Record<string, unknown> }>;

/** The Agent and task about to start; `tools` is what its definition declares, null when it declares none. */
export type CliTask = Readonly<{ agent: string; tools: readonly string[] | null; task: string }>;

export type CliWorkerRequest = CliTask & Readonly<{
	backend: CliBackend;
	model: string;
	thinking: string | undefined;
	systemPrompt: string;
	cwd: string;
	signal: AbortSignal | undefined;
	onStep: (step: CliStep) => void;
}>;

export type CliWorkerResult = Readonly<{
	backend: CliBackend;
	/** Tells Loom what the result proves: its answer alone, or the transcript in `messages`. */
	evidence: string;
	outcome: string;
	exitCode: number;
	stopReason: "stop" | "error" | "aborted";
	answer: string | null;
	/** Everything the program did, as a Pi child would have said it; null, or absent from an older Loom, when there is only the answer. */
	messages?: readonly Message[] | null;
	errorMessage: string | null;
	usage: Readonly<{ input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; contextTokens: number; turns: number }>;
	stderr: string;
	/** Why the backend, or this model of it, takes no more work now, however this run ended; null when it does. */
	outage: ReportedOutage | null;
	/** What of the backend ended this run, and not the task or an abort: the task may then go to its next model, or only past all of them. An older Loom says `true` for either. */
	backendFailed: OutageScope | boolean;
}>;

export type CliWorkerPort = Readonly<{
	signedIn: (backend: CliBackend) => boolean;
	/** Why this backend cannot do the task in that folder, or null when it can. */
	refusal: (task: CliTask, place: Readonly<{ backend: CliBackend; cwd: string }>) => string | null;
	/** Why the backend can never do what this Agent is there for, or null when it can. An older Loom does not tell. */
	usualRefusal?: (agent: Omit<CliTask, "task">, backend: CliBackend) => string | null;
	/** Always resolves; a failure is a result. */
	run: (request: CliWorkerRequest) => Promise<CliWorkerResult>;
}>;

const isPort = (value: unknown): value is CliWorkerPort => {
	if (typeof value !== "object" || value === null) return false;
	const { signedIn, refusal, run } = value as Record<string, unknown>;
	return [signedIn, refusal, run].every((member) => typeof member === "function");
};

/**
 * Loom's port, or undefined when Loom is not loaded in this session. The bus is synchronous, and a
 * `/reload` leaves the previous Loom listening on it, so the last answer is the live one.
 */
export function connectCliWorkers(events: Pick<SubagentLaunchEventBus, "emit">): CliWorkerPort | undefined {
	let port: CliWorkerPort | undefined;
	events.emit(LOOM_CLI_WORKER_CHANNEL, Object.freeze({
		kind: "connect",
		respond: (answer: unknown) => {
			if (isPort(answer)) port = answer;
		},
	}));
	return port;
}
