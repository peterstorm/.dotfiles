/**
 * When a failed child says "this backend is out" and when its task may run again on the next one.
 * Pure: the launcher records the outage and runs the task (index.ts `runOnFirstAvailable`).
 */
import { isContextOverflow, isRetryableAssistantError, type Message } from "@earendil-works/pi-ai";
import { classifyOutage } from "../model-routing/backends.js";
import { outageReason, type BackendOutage, type MetOutage, type OutageScope } from "../model-routing/policy.js";
import type { CliWorkerResult, ReportedOutage } from "./loom-cli-port.js";

export type AttemptEnd = Readonly<{
	exitCode: number;
	messages: readonly Message[];
	stderr: string;
	stopReason?: string;
	errorMessage?: string;
	protocolErrors?: readonly string[];
	/** What a CLI worker reports about its backend, which decides instead of the error's text. A Pi child reports neither. */
	outage?: ReportedOutage | null;
	backendFailed?: CliWorkerResult["backendFailed"];
}>;

/** Why a task goes on without what failed it: the whole backend, or the one model that ran. */
export type BackendFailure = Readonly<{ scope: OutageScope; reason: string }>;

/** How Pi reports a login it lacks or cannot refresh: on stderr, before the child sends any message. */
const NO_LOGIN = /^(?:Error: )?(?:No API key (?:found )?for|Authentication failed for|OAuth refresh failed for) .*$/mu;

/** The line with which Pi refused to start the child for want of a login, or undefined when it did start one. */
const missingLogin = ({ exitCode, messages, stderr }: AttemptEnd): string | undefined =>
	exitCode === 0 || messages.length > 0 ? undefined : NO_LOGIN.exec(stderr)?.[0];

/** An outage as Pi's providers have it: of all their models. */
const ofBackend = (outage: BackendOutage | undefined): MetOutage | undefined => outage && Object.freeze({ ...outage, scope: "backend" });

/**
 * The outage an attempt met, or undefined when it met none. A CLI worker can meet one and still answer, or
 * fail for another reason: its run used up what the backend may be used for. In a Pi child it is what ended the
 * attempt, and only the provider's own error counts: never the child's prose, a tool's output or a crash.
 */
export function backendOutage(end: AttemptEnd, now: number): MetOutage | undefined {
	if (end.outage === null) return undefined;
	if (end.outage !== undefined) return Object.freeze({ ...end.outage, scope: end.outage.scope ?? "backend" });
	if (end.stopReason === "error") {
		// Pi has already retried an error it counts as transient, so one that still ends the child has lasted.
		const last = end.messages.findLast((message) => message.role === "assistant");
		// A task too large for the model fails on every try, whatever else the error mentions.
		if (last !== undefined && isContextOverflow(last)) return undefined;
		return end.errorMessage === undefined ? undefined : ofBackend(classifyOutage(end.errorMessage, last !== undefined && isRetryableAssistantError(last), now));
	}
	const refusal = missingLogin(end);
	return refusal === undefined ? undefined : ofBackend(classifyOutage(refusal, false, now));
}

/**
 * What of the backend, and not the task or the user, ended a failed attempt; undefined when nothing did.
 * A CLI backend can fail without an outage: it cannot do this task where it runs, but the next task may fit.
 */
export function backendFailure(end: AttemptEnd, outage: MetOutage | undefined): BackendFailure | undefined {
	if (end.stopReason === "aborted" || end.backendFailed === false) return undefined;
	if (outage !== undefined) return Object.freeze({ scope: outage.scope, reason: outageReason(outage) });
	if (end.backendFailed === undefined) return undefined;
	// An older Loom does not say what failed; another model then costs at most one start.
	const scope = end.backendFailed === true ? "model" : end.backendFailed;
	return Object.freeze({ scope, reason: end.errorMessage ?? "it could not run this task" });
}

/** Loom's one-time permission to write, spelled as Loom reads it: a task may well quote the marker's name. */
const WRITE_GRANT = /<!-- LOOM_PI_WRITE_GRANT:[0-9a-f]{64} -->/u;

/** Whether a task is good for one child only: the first one spends the permission when it starts, and another could edit nothing. */
export const isGoodForOneChild = (task: string): boolean => WRITE_GRANT.test(task);

/** Whether Pi refused to start the child for want of a login. It looks for one before the child begins, so nothing is spent. */
export const neverBegan = (end: AttemptEnd): boolean => missingLogin(end) !== undefined;

/** Pi's tools that change nothing, so a task that used only these can start over. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

/** The tools a message shows the child used: called in it, or answered by it. */
const toolsIn = (message: Message): readonly string[] => {
	if (message.role === "toolResult") return [message.toolName];
	return message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : [])) : [];
};

/**
 * Whether a task can start over elsewhere: the child used no tool that may have changed something.
 * Output that did not parse may have been such a call, so then nothing is known.
 */
export const mayRunAgain = ({ messages, protocolErrors = [] }: Pick<AttemptEnd, "messages" | "protocolErrors">): boolean =>
	protocolErrors.length === 0 && messages.flatMap(toolsIn).every((name) => READ_ONLY_TOOLS.has(name));
