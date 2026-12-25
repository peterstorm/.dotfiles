/**
 * When a failed child says "this backend is out" and when its task may run again on the next one.
 * Pure: the launcher records the outage and runs the task (index.ts `runOnFirstAvailable`).
 */
import type { Message } from "@earendil-works/pi-ai";
import { classifyOutage } from "../model-routing/backends.js";
import type { BackendOutage } from "../model-routing/policy.js";

export type AttemptEnd = Readonly<{
	exitCode: number;
	messages: readonly Message[];
	stderr: string;
	stopReason?: string;
	errorMessage?: string;
}>;

/** How Pi reports a provider it has no login for: on stderr, before the child sends any message. */
const NO_LOGIN = /^No API key (?:found )?for .*$/mu;

/**
 * The outage that ended an attempt, or undefined when the attempt succeeded or failed for any other
 * reason. Only the provider's own error counts: never the child's prose, a tool's output or a crash.
 */
export function backendOutage(end: AttemptEnd, now: number): BackendOutage | undefined {
	if (end.stopReason === "error") return end.errorMessage === undefined ? undefined : classifyOutage(end.errorMessage, now);
	if (end.exitCode === 0 || end.messages.length > 0) return undefined;
	const [refusal] = NO_LOGIN.exec(end.stderr) ?? [];
	return refusal === undefined ? undefined : classifyOutage(refusal, now);
}

/** Pi's tools that change nothing, so a task that used only these can start over. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

/** Whether a task can start over elsewhere: the child called no tool that may have changed something. */
export const mayRunAgain = (messages: readonly Message[]): boolean =>
	messages.every((message) =>
		message.role !== "assistant" ||
		message.content.every((part) => part.type !== "toolCall" || READ_ONLY_TOOLS.has(part.name)));
