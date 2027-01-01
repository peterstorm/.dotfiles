// End-to-end contract for device-error auto-continue: when the local model server reports
// the observed stream error "prepared model reported device error N", Pi must omit the
// failed attempt, append "[device-recovered] Continue from where you left off.", and run the
// next request without a human prompt. Drives the real extension through createAgentSession
// against a scripted OpenAI-compatible server.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
	fakeProviderModelsJson,
	fakeProviderSettings,
	type FakeModelResponsePlan,
	type JournalEntry,
	startFakeModelServer,
	textOf,
} from "./helpers/fake-model-server";
import deviceRecovery, {
	DEVICE_RECOVERY_CUSTOM_TYPE,
	DEVICE_RECOVERY_MESSAGE,
	MAX_DEVICE_RECOVERY_ATTEMPTS,
} from "../extensions/device-recovery";

const scratch: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
	for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Entry = JournalEntry &
	Readonly<{
		id?: string;
		targetId?: string;
		replacement?: unknown;
		display?: boolean;
		message?: JournalEntry["message"] & Readonly<{ errorMessage?: string }>;
	}>;

const setupSession = async (plans: readonly [FakeModelResponsePlan, ...FakeModelResponsePlan[]]) => {
	const server = await startFakeModelServer(plans);
	closers.push(server.close);
	const agentDir = mkdtempSync(join(tmpdir(), "pi-device-recovery-agent-"));
	const cwd = mkdtempSync(join(tmpdir(), "pi-device-recovery-cwd-"));
	scratch.push(agentDir, cwd);
	writeFileSync(agentDir + "/models.json", fakeProviderModelsJson(server.port));
	const settingsManager = SettingsManager.inMemory(fakeProviderSettings());
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: [deviceRecovery] });
	await loader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		settingsManager,
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(cwd),
	});
	await session.bindExtensions({ mode: "print", commandContextActions: { reload: () => session.reload() } });
	const entries = (): Entry[] => session.sessionManager.getEntries() as Entry[];
	return { session, server, entries, cwd };
};

const assistantMessages = (entries: readonly Entry[], stopReason: string): Entry[] =>
	entries.filter((entry) => entry.type === "message" && entry.message?.role === "assistant" && entry.message.stopReason === stopReason);

const recoveryPrompts = (entries: readonly Entry[]): Entry[] =>
	entries.filter((entry) => entry.type === "custom_message" && entry.customType === DEVICE_RECOVERY_CUSTOM_TYPE);

describe("device error auto-continue", () => {
	it("omits the failed attempt, asks the model to continue, and completes the turn", async () => {
		const { session, server, entries } = await setupSession([
			{ kind: "device-error", code: 6 },
			{ kind: "stop", text: "Recovered after the device error." },
		]);
		try {
			await session.prompt("Start the task.");

			expect(server.bodies()).toHaveLength(2);
			const requests = server.bodies().map((body) => JSON.stringify(body));
			expect(requests[0]).not.toContain(DEVICE_RECOVERY_MESSAGE);
			expect(requests[1]).toContain(DEVICE_RECOVERY_MESSAGE);
			expect(requests[1]).not.toContain('"role":"assistant"');

			const journal = entries();
			const errors = assistantMessages(journal, "error");
			expect(errors).toHaveLength(1);
			expect(errors[0].message?.errorMessage).toContain("prepared model reported device error 6");

			const edits = journal.filter((entry) => entry.type === "context_edit");
			expect(edits).toHaveLength(1);
			expect(edits[0]).toMatchObject({ targetId: errors[0].id, replacement: null });

			const prompts = recoveryPrompts(journal);
			expect(prompts).toHaveLength(1);
			expect(textOf(prompts[0].content)).toBe(DEVICE_RECOVERY_MESSAGE);
			expect(prompts[0].display).toBe(true);

			const stops = assistantMessages(journal, "stop");
			expect(stops).toHaveLength(1);
			expect(textOf(stops[0].message?.content)).toContain("Recovered after the device error.");
		} finally {
			session.dispose();
		}
	}, 20_000);

	it("does not continue on an unrelated provider error", async () => {
		const { session, server, entries } = await setupSession([{ kind: "error", message: "invalid prompt" }]);
		try {
			await session.prompt("Start the task.");

			expect(server.bodies()).toHaveLength(1);
			expect(assistantMessages(entries(), "error")).toHaveLength(1);
			expect(recoveryPrompts(entries())).toHaveLength(0);
		} finally {
			session.dispose();
		}
	}, 20_000);

	it("gives up after the recovery budget instead of looping", async () => {
		const plans: readonly [FakeModelResponsePlan, ...FakeModelResponsePlan[]] = [
			{ kind: "device-error", code: 1 },
			...Array.from(
				{ length: MAX_DEVICE_RECOVERY_ATTEMPTS + 3 },
				(): FakeModelResponsePlan => ({ kind: "device-error", code: 1 }),
			),
		];
		const { session, server, entries } = await setupSession(plans);
		try {
			await session.prompt("Start the task.");

			const journal = entries();
			expect(server.bodies()).toHaveLength(1 + MAX_DEVICE_RECOVERY_ATTEMPTS);
			expect(assistantMessages(journal, "error")).toHaveLength(1 + MAX_DEVICE_RECOVERY_ATTEMPTS);
			expect(assistantMessages(journal, "stop")).toHaveLength(0);
			expect(recoveryPrompts(journal)).toHaveLength(MAX_DEVICE_RECOVERY_ATTEMPTS);
		} finally {
			session.dispose();
		}
	}, 20_000);

	it("stays bounded after a successful tool call", async () => {
		const plans: readonly [FakeModelResponsePlan, ...FakeModelResponsePlan[]] = [
			{ kind: "tool-call", name: "read", arguments: JSON.stringify({ path: "note.txt" }) },
			...Array.from(
				{ length: MAX_DEVICE_RECOVERY_ATTEMPTS + 3 },
				(): FakeModelResponsePlan => ({ kind: "device-error", code: 6 }),
			),
		];
		const { session, server, entries, cwd } = await setupSession(plans);
		writeFileSync(join(cwd, "note.txt"), "tool payload");
		try {
			await session.prompt("Read note.txt, then finish.");

			const journal = entries();
			expect(server.bodies()).toHaveLength(2 + MAX_DEVICE_RECOVERY_ATTEMPTS);
			expect(assistantMessages(journal, "error")).toHaveLength(1 + MAX_DEVICE_RECOVERY_ATTEMPTS);
			expect(assistantMessages(journal, "stop")).toHaveLength(0);
			expect(recoveryPrompts(journal)).toHaveLength(MAX_DEVICE_RECOVERY_ATTEMPTS);
		} finally {
			session.dispose();
		}
	}, 20_000);
});
