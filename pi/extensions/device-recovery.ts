import type { ExtensionAPI, SessionBoundaryDraft } from "@earendil-works/pi-coding-agent";

// A local model server can fail a request with a device error instead of tokens.
// Desktop Flare logs the exact wording as `stage=stream code=server_error
// message="prepared model reported device error 1"` (and error 6); Pi records the
// bare message on an assistant response with stopReason "error". The next request
// succeeds. Pi's retry classifier does not match that wording, so the run ends and
// waits for a human prompt. Recover the same way compaction and reload do: omit the
// failed assistant attempt from model context, append a continuation prompt, and
// let Pi run the next request.

export const DEVICE_RECOVERY_CUSTOM_TYPE = "device-error-recovery";
export const DEVICE_RECOVERY_MESSAGE = "[device-recovered] Continue from where you left off.";
export const MAX_DEVICE_RECOVERY_ATTEMPTS = 3;

const DEVICE_ERROR_PATTERN = /\bprepared model reported device error \d+\b/i;

/** Whether an assistant error is the model server's transient device failure. */
export const isDeviceError = (errorMessage: string): boolean => DEVICE_ERROR_PATTERN.test(errorMessage);

/** The minimal projected-entry shape the decision needs; ProjectedSessionEntry satisfies it. */
export type RecoveryContextEntry = Readonly<{
	sourceEntry: Readonly<{
		id: string;
		type: string;
		customType?: string;
		message?: Readonly<{ role: string; stopReason?: string; errorMessage?: string }>;
	}>;
}>;

export type DeviceRecoveryDecision =
	| Readonly<{ kind: "none" }>
	| Readonly<{ kind: "recover"; failedEntryId: string; attempts: number }>
	| Readonly<{ kind: "give-up"; failedEntryId: string; attempts: number }>;

/**
 * Pure: inspect the projected context backwards from the newest entry. Recovery
 * applies only when the newest assistant response is a device error, and only up
 * to `maxAttempts` consecutive recoveries with no successful assistant response or
 * human prompt between them. Counting recovery prompts in the journal keeps the
 * limit across reloads and session resumes.
 */
export const decideDeviceRecovery = (
	entries: readonly RecoveryContextEntry[],
	maxAttempts = MAX_DEVICE_RECOVERY_ATTEMPTS,
): DeviceRecoveryDecision => {
	let failedEntryId: string | undefined;
	let attempts = 0;
	for (let index = entries.length - 1; index >= 0; index--) {
		const source = entries[index].sourceEntry;
		if (source.type === "custom_message") {
			if (failedEntryId !== undefined && source.customType === DEVICE_RECOVERY_CUSTOM_TYPE) attempts += 1;
			continue;
		}
		if (source.type !== "message" || source.message === undefined) continue;
		const { role, stopReason, errorMessage } = source.message;
		if (role === "user") break;
		if (role !== "assistant") continue;
		if (stopReason === "error" && errorMessage !== undefined && isDeviceError(errorMessage)) {
			failedEntryId ??= source.id;
			continue;
		}
		// A successful or unrelated assistant answer ends the failure streak;
		// recoveries before it belong to an earlier, already-resolved failure.
		attempts = 0;
		break;
	}
	if (failedEntryId === undefined) return { kind: "none" };
	return attempts >= maxAttempts
		? { kind: "give-up", failedEntryId, attempts }
		: { kind: "recover", failedEntryId, attempts };
};

export default function deviceRecovery(pi: ExtensionAPI) {
	pi.on("agent_before_settle", async (event) => {
		if (event.outcome !== "error") return;
		const decision = decideDeviceRecovery(event.context.contextEntries);
		if (decision.kind !== "recover") return;

		const entries: SessionBoundaryDraft[] = [
			...event.entries,
			{ type: "context_edit", targetId: decision.failedEntryId, replacement: null },
			{
				type: "custom_message",
				customType: DEVICE_RECOVERY_CUSTOM_TYPE,
				content: DEVICE_RECOVERY_MESSAGE,
				display: true,
			},
		];
		return { entries, continue: true };
	});
}
