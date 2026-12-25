/**
 * When a failed child says "this backend is out" and when its task may run again on the next one.
 * Pure: the launcher records the outage and runs the task (index.ts `runOnFirstAvailable`).
 */
import { isContextOverflow, isRetryableAssistantError, type Message } from "@earendil-works/pi-ai";
import { classifyOutage } from "../model-routing/backends.js";
import { outageReason, type BackendOutage } from "../model-routing/policy.js";

export type AttemptEnd = Readonly<{
	exitCode: number;
	messages: readonly Message[];
	stderr: string;
	stopReason?: string;
	errorMessage?: string;
	protocolErrors?: readonly string[];
	/** What a CLI worker reports about its backend, which decides instead of the error's text. A Pi child reports neither. */
	outage?: BackendOutage | null;
	backendFailed?: boolean;
}>;

/** How Pi reports a login it lacks or cannot refresh: on stderr, before the child sends any message. */
const NO_LOGIN = /^(?:Error: )?(?:No API key (?:found )?for|Authentication failed for|OAuth refresh failed for) .*$/mu;

/**
 * The outage an attempt met, or undefined when it met none. A CLI worker can meet one and still answer, or
 * fail for another reason: its run used up what the backend may be used for. In a Pi child it is what ended the
 * attempt, and only the provider's own error counts: never the child's prose, a tool's output or a crash.
 */
export function backendOutage(end: AttemptEnd, now: number): BackendOutage | undefined {
	if (end.outage !== undefined) return end.outage ?? undefined;
	if (end.stopReason === "error") {
		// Pi has already retried an error it counts as transient, so one that still ends the child has lasted.
		const last = end.messages.findLast((message) => message.role === "assistant");
		// A task too large for the model fails on every try, whatever else the error mentions.
		if (last !== undefined && isContextOverflow(last)) return undefined;
		return end.errorMessage === undefined ? undefined : classifyOutage(end.errorMessage, last !== undefined && isRetryableAssistantError(last), now);
	}
	if (end.exitCode === 0 || end.messages.length > 0) return undefined;
	const [refusal] = NO_LOGIN.exec(end.stderr) ?? [];
	return refusal === undefined ? undefined : classifyOutage(refusal, false, now);
}

/**
 * Why the backend, and not the task or the user, is what ended a failed attempt; undefined when it is not.
 * A CLI backend can fail without an outage: it cannot do this task where it runs, but the next task may fit.
 */
export function backendFailure(end: AttemptEnd, outage: BackendOutage | undefined): string | undefined {
	if (end.stopReason === "aborted" || end.backendFailed === false) return undefined;
	if (outage !== undefined) return outageReason(outage);
	return end.backendFailed ? (end.errorMessage ?? "it could not run this task") : undefined;
}

/** Loom's one-time permission to write. The first child spends it when it starts, so another one could edit nothing. */
const WRITE_GRANT = /<!-- LOOM_PI_WRITE_GRANT:/u;

/** Whether a task is good for one child only, so that a failure goes back to the caller, who can issue it anew. */
export const isSpentByOneChild = (task: string): boolean => WRITE_GRANT.test(task);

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
