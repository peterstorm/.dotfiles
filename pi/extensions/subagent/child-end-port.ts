/**
 * Hears from Loom how a child ended that Loom started itself, an interview (Loom's ADR-0211), so that an
 * outage it met is kept with those of this launcher's own children. Loom's side is `pi/child-end-report.ts` there.
 */
import type { Message } from "@earendil-works/pi-ai";
import { parseModelReference, type ModelReference } from "../model-routing/model-reference.js";
import type { AttemptEnd } from "./failover.js";
import type { ReportedOutage } from "./loom-cli-port.js";
import type { SubagentLaunchEventBus } from "./loom-launch-port.js";

export const CHILD_END_CHANNEL = "subagent:child-ended:v1";

export type ChildEnd = Readonly<{ model: ModelReference; end: AttemptEnd }>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);

const isMessages = (value: unknown): value is readonly Message[] =>
	Array.isArray(value) && value.every((message: unknown) => isRecord(message) && typeof message.role === "string");

const isOutage = (value: unknown): value is ReportedOutage =>
	isRecord(value) && typeof value.reason === "string" && typeof value.until === "number" && (value.scope === undefined || value.scope === "backend" || value.scope === "model");

/** What Loom reports, or undefined for anything else on the channel. Why a Pi child ended is read from its own last message. */
export function parseChildEnd(event: unknown): ChildEnd | undefined {
	if (!isRecord(event)) return undefined;
	const { provider, model: id, exitCode, stderr, messages, outage } = event;
	if (typeof provider !== "string" || typeof id !== "string" || typeof exitCode !== "number" || typeof stderr !== "string" || !isMessages(messages)) return undefined;
	if (outage !== undefined && outage !== null && !isOutage(outage)) return undefined;
	const model = parseModelReference(`${provider}/${id}`);
	if (!model.ok || model.value.provider !== provider) return undefined;
	const last = messages.findLast((message) => message.role === "assistant");
	return Object.freeze({ model: model.value, end: Object.freeze({ exitCode, stderr, messages, stopReason: last?.stopReason, errorMessage: last?.errorMessage, outage }) });
}

/** Calls `hear` with every end Loom reports, until the returned function is called. */
export const onChildEnd = (events: Required<Pick<SubagentLaunchEventBus, "on">>, hear: (end: ChildEnd) => void): (() => void) =>
	events.on(CHILD_END_CHANNEL, (event) => {
		const end = parseChildEnd(event);
		if (end !== undefined) hear(end);
	});
