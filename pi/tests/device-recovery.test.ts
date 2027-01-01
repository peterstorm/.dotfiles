import { describe, expect, it } from "bun:test";
import type { AgentBeforeSettleEvent, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import deviceRecovery, {
	DEVICE_RECOVERY_CUSTOM_TYPE,
	DEVICE_RECOVERY_MESSAGE,
	MAX_DEVICE_RECOVERY_ATTEMPTS,
	decideDeviceRecovery,
	isDeviceError,
	type RecoveryContextEntry,
} from "../extensions/device-recovery";

const message = (id: string, role: string, stopReason?: string, errorMessage?: string): RecoveryContextEntry => ({
	sourceEntry: {
		id,
		type: "message",
		message: {
			role,
			...(stopReason === undefined ? {} : { stopReason }),
			...(errorMessage === undefined ? {} : { errorMessage }),
		},
	},
});

const assistantError = (id: string, errorMessage = "prepared model reported device error 6"): RecoveryContextEntry =>
	message(id, "assistant", "error", errorMessage);

const assistantSuccess = (id: string): RecoveryContextEntry => message(id, "assistant", "stop");

const user = (id: string): RecoveryContextEntry => message(id, "user");

const recoveryPrompt = (id: string, customType = DEVICE_RECOVERY_CUSTOM_TYPE): RecoveryContextEntry => ({
	sourceEntry: { id, type: "custom_message", customType },
});

const contextEdit = (id: string): RecoveryContextEntry => ({ sourceEntry: { id, type: "context_edit" } });

/** `attempts` recovery prompts, each followed by another device error. */
const failureStreak = (attempts: number): RecoveryContextEntry[] => {
	const entries: RecoveryContextEntry[] = [user("u0"), assistantError("a0")];
	for (let count = 0; count < attempts; count++) {
		entries.push(contextEdit(`edit-${count}`), recoveryPrompt(`r${count}`), assistantError(`a${count + 1}`));
	}
	return entries;
};

const harness = () => {
	let handler: ((event: AgentBeforeSettleEvent, ctx: ExtensionContext) => Promise<unknown>) | undefined;
	const api = {
		on(event: string, registered: typeof handler) {
			expect(event).toBe("agent_before_settle");
			handler = registered;
		},
	} as unknown as ExtensionAPI;
	deviceRecovery(api);
	if (!handler) throw new Error("device recovery extension must register agent_before_settle");
	return handler;
};

describe("device error recognition", () => {
	it("matches the exact errors from the Flare logs, including codes 1 and 6", () => {
		expect(isDeviceError("prepared model reported device error 6")).toBe(true);
		expect(isDeviceError("prepared model reported device error 1")).toBe(true);
		expect(isDeviceError("HTTP 500: prepared model reported device error 6")).toBe(true);
		expect(isDeviceError("Prepared Model Reported Device Error 42")).toBe(true);
	});

	it("does not match unrelated or malformed errors", () => {
		expect(isDeviceError("")).toBe(false);
		expect(isDeviceError("HTTP 500: server_error")).toBe(false);
		expect(isDeviceError("device error")).toBe(false);
		expect(isDeviceError("prepared model reported device error")).toBe(false);
		expect(isDeviceError("prepared model reported device error abc")).toBe(false);
	});

	it("accepts every numeric device error code (seeded property)", () => {
		let seed = 0x5eed1234;
		const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
		for (let index = 0; index < 200; index++) {
			const code = next();
			expect(isDeviceError(`prepared model reported device error ${code}`)).toBe(true);
		}
	});
});

describe("decideDeviceRecovery", () => {
	it("does nothing without a failed assistant response", () => {
		expect(decideDeviceRecovery([])).toEqual({ kind: "none" });
		expect(decideDeviceRecovery([user("u1"), assistantSuccess("a1")])).toEqual({ kind: "none" });
		expect(decideDeviceRecovery([user("u1"), message("t1", "toolResult")])).toEqual({ kind: "none" });
	});

	it("does nothing for errors that are not the model device error", () => {
		expect(decideDeviceRecovery([user("u1"), assistantError("a1", "HTTP 500: server_error")])).toEqual({ kind: "none" });
	});

	it("recovers a device error by targeting its persisted assistant entry", () => {
		expect(decideDeviceRecovery([user("u1"), assistantError("a1")])).toEqual({
			kind: "recover",
			failedEntryId: "a1",
			attempts: 0,
		});
	});

	it("recovers a device error that follows tool results", () => {
		expect(decideDeviceRecovery([user("u1"), assistantSuccess("a1"), message("t1", "toolResult"), assistantError("a2")])).toEqual({
			kind: "recover",
			failedEntryId: "a2",
			attempts: 0,
		});
	});

	it("counts prior recovery prompts in the same failure streak", () => {
		expect(decideDeviceRecovery(failureStreak(1))).toEqual({
			kind: "recover",
			failedEntryId: "a1",
			attempts: 1,
		});
	});

	it("gives up after the recovery budget is spent instead of looping", () => {
		expect(decideDeviceRecovery(failureStreak(MAX_DEVICE_RECOVERY_ATTEMPTS))).toEqual({
			kind: "give-up",
			failedEntryId: `a${MAX_DEVICE_RECOVERY_ATTEMPTS}`,
			attempts: MAX_DEVICE_RECOVERY_ATTEMPTS,
		});
	});

	it("resets the budget after a successful assistant response", () => {
		const entries = [
			...failureStreak(MAX_DEVICE_RECOVERY_ATTEMPTS),
			assistantSuccess("s1"),
			message("t1", "toolResult"),
			assistantError("a-new"),
		];
		expect(decideDeviceRecovery(entries)).toEqual({ kind: "recover", failedEntryId: "a-new", attempts: 0 });
	});

	it("counts and limits recoveries after a successful assistant response and tool result", () => {
		const entries: RecoveryContextEntry[] = [
			user("u1"),
			assistantSuccess("s1"),
			message("t1", "toolResult"),
			assistantError("a0"),
		];
		for (let attempt = 0; attempt < MAX_DEVICE_RECOVERY_ATTEMPTS; attempt++) {
			entries.push(contextEdit(`e${attempt}`), recoveryPrompt(`r${attempt}`), assistantError(`a${attempt + 1}`));
		}
		expect(decideDeviceRecovery(entries)).toEqual({
			kind: "give-up",
			failedEntryId: `a${MAX_DEVICE_RECOVERY_ATTEMPTS}`,
			attempts: MAX_DEVICE_RECOVERY_ATTEMPTS,
		});
	});

	it("does not recover an older device error after a newer assistant response", () => {
		expect(
			decideDeviceRecovery([user("u1"), assistantError("a1"), recoveryPrompt("r1"), assistantSuccess("s1")]),
		).toEqual({ kind: "none" });
		expect(
			decideDeviceRecovery([
				user("u1"),
				assistantError("a1"),
				recoveryPrompt("r1"),
				assistantError("a2", "HTTP 500: server_error"),
			]),
		).toEqual({ kind: "none" });
	});

	it("treats a trailing recovery prompt as already recovered", () => {
		expect(
			decideDeviceRecovery([user("u1"), assistantError("a1"), contextEdit("e1"), recoveryPrompt("r1")]),
		).toEqual({ kind: "none" });
	});

	it("resets the budget after a human prompt", () => {
		const entries = [...failureStreak(MAX_DEVICE_RECOVERY_ATTEMPTS), user("u-new"), assistantError("a-new")];
		expect(decideDeviceRecovery(entries)).toEqual({ kind: "recover", failedEntryId: "a-new", attempts: 0 });
	});

	it("ignores unrelated custom messages and context edits while counting the streak", () => {
		const entries: RecoveryContextEntry[] = [
			user("u1"),
			assistantError("a1"),
			contextEdit("e1"),
			recoveryPrompt("r1"),
			recoveryPrompt("other", "some-other-extension"),
			assistantError("a2"),
		];
		expect(decideDeviceRecovery(entries)).toEqual({ kind: "recover", failedEntryId: "a2", attempts: 1 });
	});

	it("covers every attempt count below and past the limit", () => {
		for (let attempts = 0; attempts <= MAX_DEVICE_RECOVERY_ATTEMPTS + 2; attempts++) {
			const decision = decideDeviceRecovery(failureStreak(attempts));
			if (attempts < MAX_DEVICE_RECOVERY_ATTEMPTS) {
				expect(decision).toEqual({
					kind: "recover",
					failedEntryId: `a${attempts}`,
					attempts,
				});
			} else {
				expect(decision).toEqual({
					kind: "give-up",
					failedEntryId: `a${attempts}`,
					attempts,
				});
			}
		}
	});
});

describe("device recovery extension boundary", () => {
	const boundary = (
		outcome: "completed" | "error",
		entries: RecoveryContextEntry[],
		priorEntries: AgentBeforeSettleEvent["entries"] = [],
		continueRequested = false,
	) =>
		({
			type: "agent_before_settle",
			outcome,
			entries: priorEntries,
			continue: continueRequested,
			context: { contextEntries: entries },
		}) as unknown as AgentBeforeSettleEvent;

	it("omits the failed attempt, appends the continuation prompt, and continues", async () => {
		const handler = harness();
		const result = await handler(boundary("error", [user("u1"), assistantError("a1")]), {} as ExtensionContext);
		expect(result).toEqual({
			entries: [
				{ type: "context_edit", targetId: "a1", replacement: null },
				{
					type: "custom_message",
					customType: DEVICE_RECOVERY_CUSTOM_TYPE,
					content: DEVICE_RECOVERY_MESSAGE,
					display: true,
				},
			],
			continue: true,
		});
	});

	it("preserves earlier boundary drafts", async () => {
		const handler = harness();
		const earlier = [{ type: "custom" as const, customType: "elsewhere", data: { kept: true } }];
		const result = (await handler(
			boundary("error", [user("u1"), assistantError("a1")], earlier),
			{} as ExtensionContext,
		)) as { entries: unknown[] };
		expect(result.entries[0]).toEqual(earlier[0]);
		expect(result.entries).toHaveLength(3);
	});

	it("stays out of completed runs and non-device failures", async () => {
		const handler = harness();
		expect(await handler(boundary("completed", [user("u1"), assistantError("a1")]), {} as ExtensionContext)).toBeUndefined();
		expect(
			await handler(boundary("error", [user("u1"), assistantError("a1", "HTTP 500: server_error")]), {} as ExtensionContext),
		).toBeUndefined();
	});

	it("stays out when an earlier boundary handler already requested a continuation", async () => {
		const handler = harness();
		expect(
			await handler(boundary("error", [user("u1"), assistantError("a1")], [], true), {} as ExtensionContext),
		).toBeUndefined();
	});

	it("stays out after the recovery budget is spent", async () => {
		const handler = harness();
		expect(
			await handler(boundary("error", failureStreak(MAX_DEVICE_RECOVERY_ATTEMPTS)), {} as ExtensionContext),
		).toBeUndefined();
	});
});
