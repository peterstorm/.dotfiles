/**
 * `/switch`: change desktop's primary model and move this Pi session onto it.
 *
 * scripts/inference/switch-primary.sh owns the decision, the idle gate, the
 * cutover and the rollback; it also owns which served id each primary has and
 * reports it. This module only parses the request and that report, then polls
 * the provider until it serves the reported id, selects that model, and brings
 * ARTEX onto it (artex.ts). Every effect goes through SwitchPorts, so the whole
 * flow runs against plain fakes.
 */
import type { Result } from "../model-routing/policy.js";
import type { ArtexMode, ArtexSync } from "./artex.js";

/** The provider pi/models.json serves the primaries under; the verifier checks routing agrees. */
export const PRIMARY_PROVIDER = "desktop-vllm";
/**
 * The provider of a DUO container's WARMIND model: desktop's warmind-duo-proxy on :8002, which
 * steers every request (machines/desktop/warmind-duo-proxy.nix). A provider of its own, because
 * Pi's routing reads exactly one served model per provider (model-routing/served.ts).
 */
export const DUO_WARMIND_PROVIDER = "desktop-warmind";

/** The primaries switch-primary.sh can report (it owns which served id each has). */
export const PRIMARIES = ["deepseek", "deepseek-1214", "warmind", "duo", "duo-warmind", "nano", "nano-warmind", "glimmer", "glimmer-warmind"] as const;
export type Primary = (typeof PRIMARIES)[number];

/** The script's vocabulary (`switch-primary.sh [toggle|PRIMARY|status]`). */
export const SWITCH_REQUESTS = ["toggle", ...PRIMARIES, "status"] as const;
export type SwitchRequest = (typeof SWITCH_REQUESTS)[number];

/** The provider each primary is served under: desktop-vllm's :8000 for all but a DUO container's WARMIND. */
export const PROVIDER_OF: Readonly<Record<Primary, string>> = Object.freeze({
	deepseek: PRIMARY_PROVIDER,
	"deepseek-1214": PRIMARY_PROVIDER,
	warmind: PRIMARY_PROVIDER,
	duo: PRIMARY_PROVIDER,
	"duo-warmind": DUO_WARMIND_PROVIDER,
	nano: PRIMARY_PROVIDER,
	"nano-warmind": DUO_WARMIND_PROVIDER,
	glimmer: PRIMARY_PROVIDER,
	"glimmer-warmind": DUO_WARMIND_PROVIDER,
});

// --- the DUO pairs -----------------------------------------------------------------
// A DUO container serves its stock model (duo, nano, glimmer: :8000) and WARMIND (duo-warmind,
// nano-warmind, glimmer-warmind: :8002) at once, so moving between the two changes only the client.
// Desktop cannot toggle them (switch-primary.sh refuses): which of the two a client uses is the
// client's state. So Pi resolves toggle from its session, while that session's container serves.

/** Every DUO primary and its served id (switch-primary.sh's served_of_primary, held equal by switch.test.ts). */
export const DUO_SERVED = Object.freeze({
	duo: "deepseek-v4.1-flash-1214-duo-tp2",
	"duo-warmind": "warmind-1214-duo-tp2",
	nano: "nemochonk-nano-95b-duo-tp1",
	"nano-warmind": "warmind-nano-95b-duo-tp1",
	glimmer: "muse-glimmer-1.5-30b-duo-tp1",
	"glimmer-warmind": "warmind-glimmer-30b-duo-tp1",
} as const satisfies Partial<Record<Primary, string>>);

export type DuoPrimary = keyof typeof DUO_SERVED;

const DUO_PRIMARIES = Object.keys(DUO_SERVED) as readonly DuoPrimary[];

/** The other model of the same container. */
const DUO_COUNTERPART: Readonly<Record<DuoPrimary, DuoPrimary>> = Object.freeze({
	duo: "duo-warmind",
	"duo-warmind": "duo",
	nano: "nano-warmind",
	"nano-warmind": "nano",
	glimmer: "glimmer-warmind",
	"glimmer-warmind": "glimmer",
});

/** Whether the container serving `active` is the one that serves this DUO primary. */
const servedBy = (duo: DuoPrimary, active: Primary): boolean => active === duo || active === DUO_COUNTERPART[duo];

/** A model as the session names it. */
export type SessionModel = Readonly<{ provider: string; id: string }>;

/** Which DUO model a session uses, from its provider and id; undefined for any other model. */
export function duoPrimaryOf(model: SessionModel | undefined): DuoPrimary | undefined {
	if (model === undefined) return undefined;
	return DUO_PRIMARIES.find((primary) => model.provider === PROVIDER_OF[primary] && model.id === DUO_SERVED[primary]);
}

/**
 * Toggle for a session on a DUO model, given what status says serves: the container's other model
 * while that container serves; otherwise plain toggle, the script's to decide (a stale DUO session
 * must not start its container by toggling).
 */
export const resolveToggle = (sessionDuo: DuoPrimary, active: ServedPrimary | undefined): SwitchRequest =>
	active !== undefined && servedBy(sessionDuo, active.primary) ? DUO_COUNTERPART[sessionDuo] : "toggle";

/** A primary with the id it is served under. */
export type ServedPrimary = Readonly<{ primary: Primary; servedId: string }>;

/**
 * What a status check holds ARTEX to: what serves, except that while a DUO container serves, a
 * session on one of its models checks that one (a /switch moves ARTEX with the session).
 */
export const statusTarget = (active: ServedPrimary, sessionDuo: DuoPrimary | undefined): ServedPrimary =>
	sessionDuo !== undefined && servedBy(sessionDuo, active.primary) ? { primary: sessionDuo, servedId: DUO_SERVED[sessionDuo] } : active;

const isPrimary = (word: string): word is Primary => (PRIMARIES as readonly string[]).includes(word);

const REQUEST_HELP: Readonly<Record<SwitchRequest, string>> = {
	toggle: "stock <-> uncensored: deepseek-1214 <-> warmind (none on deepseek); duo <-> duo-warmind, nano <-> nano-warmind and glimmer <-> glimmer-warmind only from a session on one of the two, while its container serves",
	deepseek: "DeepSeek-V4.1-Flash-1214 BVT v4.1 2.54 bpw megakernel on Flare 0.8.0 (16 slots, vision, 400K context cap)",
	"deepseek-1214": "stock DeepSeek-V4.1-Flash-1214 on ds4-native (exact MXFP4), built from its own Checkpoint",
	warmind: "WARMIND-1214 (jcartu's abliterated 1214) on ds4-native: deepseek-1214 with WARMIND's Backbone",
	duo: "stock DeepSeek-V4.1-Flash-1214 from jcartu's WARMIND-1214 DUO v4.0 core (PAIR8K 2.60 bpw) on Flare (:8000; instant to and from duo-warmind)",
	"duo-warmind": "WARMIND-1214 from the same DUO container, steered by desktop's proxy (:8002; instant to and from duo)",
	nano: "stock NemoChonk Nano-95B (Mistral 5 Nano preview) from jcartu's WARMIND Nano DUO core on Flare, one GPU, vision (:8000; instant to and from nano-warmind)",
	"nano-warmind": "WARMIND Nano-95B from the same container, steered by desktop's proxy (:8002; instant to and from nano)",
	glimmer: "stock Muse Glimmer 1.5 30B (Meta's NVFP4) from jcartu's WARMIND Glimmer DUO core on Flare, one GPU, vision (:8000; instant to and from glimmer-warmind)",
	"glimmer-warmind": "WARMIND Glimmer 30B from the same container, steered by desktop's proxy (:8002; instant to and from glimmer)",
	status: "what serves now, what toggle would do, and whether ARTEX matches",
};

export const SWITCH_USAGE = `usage: /switch [${SWITCH_REQUESTS.join("|")}]  (default: toggle)`;

const isSwitchRequest = (word: string): word is SwitchRequest =>
	(SWITCH_REQUESTS as readonly string[]).includes(word);

/** Empty arguments mean toggle; anything else must be exactly one known word. */
export function parseSwitchRequest(args: string): Result<SwitchRequest, string> {
	const words = args.trim().toLowerCase().split(/\s+/).filter((word) => word !== "");
	if (words.length === 0) return { ok: true, value: "toggle" };
	if (words.length === 1 && isSwitchRequest(words[0])) return { ok: true, value: words[0] };
	return { ok: false, error: `unknown /switch argument "${args.trim()}"; ${SWITCH_USAGE}` };
}

export function switchCompletions(prefix: string): ReadonlyArray<Readonly<{ value: string; label: string; description: string }>> {
	const wanted = prefix.trim().toLowerCase();
	return SWITCH_REQUESTS.filter((request) => request.startsWith(wanted)).map((request) => ({
		value: request,
		label: request,
		description: REQUEST_HELP[request],
	}));
}

/** What the script reports after a switch or a no-op: `PRIMARY: <name> (<served-id> on :<port>)`. */
export type SwitchReport = Readonly<{ primary: Primary; servedId: string; unchanged: boolean }>;

const REPORT_LINE = /^PRIMARY: (\S+) \((\S+) on :\d+\)$/m;
const NOOP_LINE = "(already the primary; nothing to do)";

export function parseSwitchReport(stdout: string): Result<SwitchReport, string> {
	const match = REPORT_LINE.exec(stdout);
	if (!match) return { ok: false, error: "switch-primary.sh finished without its PRIMARY report line" };
	const primary = match[1];
	if (!isPrimary(primary)) return { ok: false, error: `switch-primary.sh reported an unknown primary "${primary}"` };
	return { ok: true, value: Object.freeze({ primary, servedId: match[2], unchanged: stdout.includes(NOOP_LINE) }) };
}

/** What `status` reports as serving: `active:     <primary> (<served-id>)`, when a primary serves. */
const STATUS_ACTIVE_LINE = /^active:\s+(\S+) \((\S+)\)$/m;

export function parseStatusActive(stdout: string): ServedPrimary | undefined {
	const match = STATUS_ACTIVE_LINE.exec(stdout);
	return match && isPrimary(match[1]) ? Object.freeze({ primary: match[1], servedId: match[2] }) : undefined;
}

/** The last meaningful lines of a failed run, without ssh's own banner warnings. */
export function failureTail(stdout: string, stderr: string, lines: number = 6): string {
	const pick = (text: string) =>
		text.split("\n").map((line) => line.trimEnd()).filter((line) => line !== "" && !line.startsWith("** "));
	const fromStderr = pick(stderr);
	const chosen = fromStderr.length > 0 ? fromStderr : pick(stdout);
	return chosen.slice(-lines).join("\n") || "no output";
}

/** One probe of the provider, judged against the id the script reported. */
export type Observation =
	| Readonly<{ kind: "served" }>
	| Readonly<{ kind: "pending"; detail: string }>;

export function observe(targetId: string, probed: Result<string, string>): Observation {
	if (!probed.ok) return { kind: "pending", detail: probed.error };
	return probed.value === targetId
		? { kind: "served" }
		: { kind: "pending", detail: `still serving ${probed.value}` };
}

export type ScriptRun = Readonly<{ code: number; stdout: string; stderr: string; killed: boolean }>;

export type SwitchPorts = Readonly<{
	/** Run switch-primary.sh with one request word. */
	runScript: (request: SwitchRequest) => Promise<ScriptRun>;
	/** The id a provider serves now, or why that is unknown. Never throws. */
	probeServed: (provider: string) => Promise<Result<string, string>>;
	/** Make the session use the provider's catalog model with this served id; returns its `provider/id`. */
	selectModel: (provider: string, servedId: string) => Promise<Result<string, string>>;
	/** The model this session uses now, if any. */
	sessionModel: () => SessionModel | undefined;
	/** Bring ARTEX onto this primary (apply) or say how far it is (check). Never throws. */
	artex: (primary: Primary, servedId: string, mode: ArtexMode) => Promise<ArtexSync>;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	/** Footer progress; undefined clears it. */
	progress: (text: string | undefined) => void;
}>;

export type SwitchTiming = Readonly<{ pollIntervalMs: number; serveTimeoutMs: number }>;

export const DEFAULT_TIMING: SwitchTiming = Object.freeze({ pollIntervalMs: 3_000, serveTimeoutMs: 300_000 });

export type SwitchFailureStage = "script" | "report" | "serve" | "model";

/**
 * A switch that served and selected its model has succeeded, whatever ARTEX did:
 * ARTEX's sync is reported beside it, never as the switch's failure.
 */
export type SwitchOutcome =
	| Readonly<{ kind: "status"; text: string; artex: ArtexSync }>
	| Readonly<{ kind: "switched"; primary: Primary; model: string; unchanged: boolean; waitedMs: number; artex: ArtexSync }>
	| Readonly<{ kind: "failed"; stage: SwitchFailureStage; message: string }>;

/** Poll until `provider` serves `targetId` or the deadline passes. */
export async function waitUntilServed(
	provider: string,
	targetId: string,
	ports: Pick<SwitchPorts, "probeServed" | "sleep" | "now" | "progress">,
	timing: SwitchTiming,
): Promise<Result<number, string>> {
	const started = ports.now();
	for (;;) {
		const seen = observe(targetId, await ports.probeServed(provider));
		const waited = ports.now() - started;
		if (seen.kind === "served") return { ok: true, value: waited };
		if (waited >= timing.serveTimeoutMs) {
			return { ok: false, error: `${targetId} was not served within ${Math.round(timing.serveTimeoutMs / 1000)} s (${seen.detail})` };
		}
		ports.progress(`waiting for ${targetId}: ${seen.detail}`);
		await ports.sleep(timing.pollIntervalMs);
	}
}

/** A run that did not finish cleanly, as the switch's failure; undefined for a clean run. */
function scriptFailure(run: ScriptRun): SwitchOutcome | undefined {
	if (!run.killed && run.code === 0) return undefined;
	const why = run.killed ? "switch-primary.sh was stopped (timeout)" : `switch-primary.sh exited ${run.code}`;
	return { kind: "failed", stage: "script", message: `${why}:\n${failureTail(run.stdout, run.stderr)}` };
}

export async function runPrimarySwitch(
	request: SwitchRequest,
	ports: SwitchPorts,
	timing: SwitchTiming = DEFAULT_TIMING,
): Promise<SwitchOutcome> {
	try {
		const sessionDuo = duoPrimaryOf(ports.sessionModel());
		let word: SwitchRequest = request;
		if (request === "toggle" && sessionDuo !== undefined) {
			// Only status knows whether a DUO container still serves this session's model.
			ports.progress("reading primary status");
			const status = await ports.runScript("status");
			const failed = scriptFailure(status);
			if (failed !== undefined) return failed;
			word = resolveToggle(sessionDuo, parseStatusActive(status.stdout));
		}
		ports.progress(word === "status" ? "reading primary status" : `switching primary (${word})`);
		const run = await ports.runScript(word);
		const failed = scriptFailure(run);
		if (failed !== undefined) return failed;
		if (word === "status") {
			const active = parseStatusActive(run.stdout);
			// The script prints `active:     none` when nothing serves; any other unparseable
			// active line (an unknown name, a `multiple` state, a format drift) must surface,
			// not be read as "nothing serves".
			const nothingServes = /^active:\s+none\s*$/m.test(run.stdout);
			if (active === undefined) {
				const reason = nothingServes ? "no primary serves" : "status had no parseable active: line";
				return { kind: "status", text: run.stdout.trim(), artex: { kind: "skipped", reason } };
			}
			const held = statusTarget(active, sessionDuo);
			return { kind: "status", text: run.stdout.trim(), artex: await ports.artex(held.primary, held.servedId, "check") };
		}

		const report = parseSwitchReport(run.stdout);
		if (!report.ok) return { kind: "failed", stage: "report", message: `${report.error}:\n${failureTail(run.stdout, "")}` };

		const provider = PROVIDER_OF[report.value.primary];
		const served = await waitUntilServed(provider, report.value.servedId, ports, timing);
		if (!served.ok) return { kind: "failed", stage: "serve", message: served.error };

		const model = await ports.selectModel(provider, report.value.servedId);
		if (!model.ok) return { kind: "failed", stage: "model", message: model.error };

		ports.progress(`syncing ARTEX to ${report.value.servedId}`);
		const artex = await ports.artex(report.value.primary, report.value.servedId, "apply");
		return {
			kind: "switched",
			primary: report.value.primary,
			model: model.value,
			unchanged: report.value.unchanged,
			waitedMs: served.value,
			artex,
		};
	} finally {
		ports.progress(undefined);
	}
}
