import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { errorMessage, probeServedModels, servedModelSourceFromRegistry } from "../model-routing/served.js";
import { type ArtexSync, describeArtexSync } from "./artex.js";
import { defaultCredentialsPath, syncArtexToPrimary } from "./artex-http.js";
import {
	parseSwitchRequest,
	runPrimarySwitch,
	SWITCH_REQUESTS,
	switchCompletions,
	type ScriptRun,
	type SwitchOutcome,
	type SwitchPorts,
} from "./switch.js";

const STATUS_KEY = "primary-switch";
/** Generous: a ds41 cold start plus the idle gate and a rollback can take many minutes. */
const SCRIPT_TIMEOUT_MS = 40 * 60_000;

/** The repo always lives at ~/.dotfiles (switch-primary.sh re-runs itself there over ssh). */
const switchScript = (): string =>
	process.env.PI_SWITCH_PRIMARY_SCRIPT ?? join(homedir(), ".dotfiles/scripts/inference/switch-primary.sh");

function ports(pi: ExtensionAPI, ctx: ExtensionCommandContext): SwitchPorts {
	const script = switchScript();
	const source = servedModelSourceFromRegistry(ctx.modelRegistry);
	const wired: SwitchPorts = {
		runScript: async (request): Promise<ScriptRun> => {
			if (!existsSync(script)) return { code: 127, stdout: "", stderr: `${script} does not exist`, killed: false };
			try {
				const run = await pi.exec("bash", [script, request], { timeout: SCRIPT_TIMEOUT_MS, cwd: homedir() });
				return { code: run.code, stdout: run.stdout, stderr: run.stderr, killed: run.killed };
			} catch (error) {
				return { code: 1, stdout: "", stderr: `cannot run ${script}: ${errorMessage(error)}`, killed: false };
			}
		},
		probeServed: async (provider) => {
			const entry = (await probeServedModels([provider], source))[provider];
			if (!entry) return { ok: false, error: `${provider} was not probed` };
			return entry.ok ? { ok: true, value: entry.value.id } : entry;
		},
		selectModel: async (provider, servedId) => {
			const model = ctx.modelRegistry.find(provider, servedId);
			if (!model) return { ok: false, error: `${provider}/${servedId} is served but missing from pi/models.json` };
			try {
				if (!(await pi.setModel(model))) return { ok: false, error: `no credentials for ${provider}` };
			} catch (error) {
				return { ok: false, error: `cannot select ${provider}/${servedId}: ${errorMessage(error)}` };
			}
			return { ok: true, value: `${provider}/${servedId}` };
		},
		sessionModel: () => (ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined),
		artex: (primary, servedId, mode) =>
			syncArtexToPrimary(primary, servedId, mode, { registry: ctx.modelRegistry, credentialsPath: defaultCredentialsPath() }),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		now: () => Date.now(),
		progress: (text) => ctx.ui.setStatus(STATUS_KEY, text),
	};
	return Object.freeze(wired);
}

/** A failed ARTEX sync warns: the switch itself succeeded. */
const artexLevel = (sync: ArtexSync): "info" | "warning" => (sync.kind === "failed" ? "warning" : "info");

function render(outcome: SwitchOutcome, ctx: ExtensionCommandContext): void {
	switch (outcome.kind) {
		case "status":
			ctx.ui.notify(`${outcome.text}\n${describeArtexSync(outcome.artex)}`, artexLevel(outcome.artex));
			return;
		case "switched": {
			const how = outcome.unchanged ? "already the primary" : `served after ${Math.round(outcome.waitedMs / 1000)} s`;
			ctx.ui.notify(`Primary: ${outcome.primary} (${how}). This session now uses ${outcome.model}.`, "info");
			ctx.ui.notify(describeArtexSync(outcome.artex), artexLevel(outcome.artex));
			return;
		}
		case "failed":
			ctx.ui.notify(`/switch failed (${outcome.stage}): ${outcome.message}`, "error");
			return;
		default:
			return assertNever(outcome);
	}
}

const assertNever = (value: never): never => {
	throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

export default function primarySwitchExtension(pi: ExtensionAPI) {
	pi.registerCommand("switch", {
		description: `Switch desktop's primary model (${SWITCH_REQUESTS.join("|")}) and move this session onto it`,
		getArgumentCompletions: (prefix) => [...switchCompletions(prefix)],
		handler: async (args, ctx) => {
			const request = parseSwitchRequest(args);
			if (!request.ok) {
				ctx.ui.notify(request.error, "error");
				return;
			}
			// The cutover is idle-gated on the server: a turn of this session still
			// streaming would block it (or be cut off by it), so let it finish first.
			if (request.value !== "status" && !ctx.isIdle()) {
				ctx.ui.notify("/switch waits for the current turn to finish", "info");
				await ctx.waitForIdle();
			}
			render(await runPrimarySwitch(request.value, ports(pi, ctx)), ctx);
		},
	});
}
