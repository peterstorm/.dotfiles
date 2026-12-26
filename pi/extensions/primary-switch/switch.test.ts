import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Result } from "../model-routing/policy";
import type { ArtexMode, ArtexSync } from "./artex";
import { catalogModels, catalogProvider } from "./catalog.testkit";
import {
	DUO_SERVED,
	DUO_WARMIND_PROVIDER,
	duoPrimaryOf,
	failureTail,
	observe,
	PRIMARIES,
	PRIMARY_PROVIDER,
	PROVIDER_OF,
	parseStatusActive,
	parseSwitchReport,
	parseSwitchRequest,
	resolveToggle,
	runPrimarySwitch,
	type SessionModel,
	statusTarget,
	SWITCH_REQUESTS,
	switchCompletions,
	type Primary,
	type ScriptRun,
	type SwitchPorts,
	type SwitchRequest,
} from "./switch";

const WARMIND = "warmind-1214-native";
const DS1214 = "deepseek-v4.1-flash-1214-native";
const DEEPSEEK = "deepseek-v4.1-flash-1214-trellismx-tp2";
const DUO = "deepseek-v4.1-flash-1214-duo-tp2";
const DUO_WARMIND = "warmind-1214-duo-tp2";
const NANO = "nemochonk-nano-95b-duo-tp1";
const NANO_WARMIND = "warmind-nano-95b-duo-tp1";
const GLIMMER = "muse-glimmer-1.5-30b-duo-tp1";
const GLIMMER_WARMIND = "warmind-glimmer-30b-duo-tp1";
/** Every primary's served id; the Record type makes a new primary a compile error until it is listed. */
const SERVED: Readonly<Record<Primary, string>> = {
	deepseek: DEEPSEEK,
	"deepseek-1214": DS1214,
	warmind: WARMIND,
	duo: DUO,
	"duo-warmind": DUO_WARMIND,
	nano: NANO,
	"nano-warmind": NANO_WARMIND,
	glimmer: GLIMMER,
	"glimmer-warmind": GLIMMER_WARMIND,
};
/** Sessions on each DUO container's two models, and one on another primary. */
const ON_DUO: SessionModel = { provider: PRIMARY_PROVIDER, id: DUO };
const ON_DUO_WARMIND: SessionModel = { provider: DUO_WARMIND_PROVIDER, id: DUO_WARMIND };
const ON_NANO: SessionModel = { provider: PRIMARY_PROVIDER, id: NANO };
const ON_NANO_WARMIND: SessionModel = { provider: DUO_WARMIND_PROVIDER, id: NANO_WARMIND };
const ON_WARMIND: SessionModel = { provider: PRIMARY_PROVIDER, id: WARMIND };
/**
 * Retired primaries: no word, report or status line may name one again. Every GLM-5.3 primary
 * (2026-12-08 and 2026-12-26) and the 1017 `trellis` (2026-12-16; its 1214 TrellisMX successor is now
 * `deepseek`). `warmind` retired with 1017 and returned on 2026-12-17 as WARMIND-1214.
 */
const RETIRED = ["glm", "uncensored", "glm-native", "uncensored-native", "cyber-native", "trellis"] as const;
/** The DUO containers' pairs, stock then steered, and every primary in one. */
const PAIRS = [["duo", "duo-warmind"], ["nano", "nano-warmind"], ["glimmer", "glimmer-warmind"]] as const;
const DUO_PRIMARIES = PAIRS.flat();
const served = (primary: Primary) => ({ primary, servedId: SERVED[primary] });
const SCRIPT = join(import.meta.dir, "../../../scripts/inference/switch-primary.sh");

/** The model ids Pi's catalog offers under one provider. */
const catalogModelIds = (providerName: string): readonly string[] =>
	catalogModels(providerName).flatMap((model) => (typeof model.id === "string" ? [model.id] : []));

const reportOf = (primary: string, served: string, extra = "", port = 8000, provider = PRIMARY_PROVIDER): string =>
	`switching: deepseek-1214 -> ${primary}\nPRIMARY: ${primary} (${served} on :${port})\npi:      pi --model ${provider}/${served}\n${extra}`;

/** A function from switch-primary.sh, run on its own (sourcing the script defines functions only). */
const scriptFn = (fn: string, ...args: string[]): string => {
	const run = Bun.spawnSync(["bash", "-c", 'source "$1"; shift; "$@"', "bash", SCRIPT, fn, ...args]);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return run.stdout.toString().trim();
};

/** What the fake ARTEX port answers unless a test says otherwise. */
const ARTEX_SYNCED: ArtexSync = { kind: "skipped", reason: "fake ARTEX" };

/** Plain fakes: a scripted run (or one per request word), a queue of probe answers, a fake clock that sleep advances. */
function fakePorts(options: Readonly<{
	run?: ScriptRun;
	runs?: Partial<Record<SwitchRequest, ScriptRun>>;
	probes?: ReadonlyArray<Result<string, string>>;
	select?: Result<string, string>;
	artex?: ArtexSync;
	session?: SessionModel;
}> = {}) {
	let clock = 0;
	const calls = {
		scripts: [] as SwitchRequest[],
		probes: 0,
		/** The provider of every probe, in order. */
		probed: [] as string[],
		selected: [] as string[],
		/** The provider of every selection, in order. */
		selectedFrom: [] as string[],
		artex: [] as Array<readonly [Primary, string, ArtexMode]>,
		/** Every port call in order, to check what happens before what. */
		order: [] as string[],
		progress: [] as Array<string | undefined>,
	};
	const probes = [...(options.probes ?? [{ ok: true, value: WARMIND }])];
	const ports: SwitchPorts = {
		runScript: async (request) => {
			calls.scripts.push(request);
			return options.runs?.[request] ?? options.run ?? { code: 0, stdout: reportOf("warmind", WARMIND), stderr: "", killed: false };
		},
		probeServed: async (provider) => {
			calls.probes++;
			calls.probed.push(provider);
			return probes.length > 1 ? probes.shift()! : probes[0];
		},
		selectModel: async (provider, servedId) => {
			calls.selected.push(servedId);
			calls.selectedFrom.push(provider);
			calls.order.push("select");
			return options.select ?? { ok: true, value: `${provider}/${servedId}` };
		},
		sessionModel: () => options.session,
		artex: async (primary, servedId, mode) => {
			calls.artex.push([primary, servedId, mode]);
			calls.order.push(`artex:${mode}`);
			return options.artex ?? ARTEX_SYNCED;
		},
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
		progress: (text) => calls.progress.push(text),
	};
	return { ports, calls };
}

const timing = { pollIntervalMs: 3_000, serveTimeoutMs: 30_000 };

describe("parsing the /switch request", () => {
	it("defaults to toggle and accepts exactly one known word, in any case", () => {
		expect(parseSwitchRequest("")).toEqual({ ok: true, value: "toggle" });
		expect(parseSwitchRequest("   ")).toEqual({ ok: true, value: "toggle" });
		for (const word of SWITCH_REQUESTS) {
			expect(parseSwitchRequest(word)).toEqual({ ok: true, value: word });
			expect(parseSwitchRequest(`  ${word.toUpperCase()} `)).toEqual({ ok: true, value: word });
		}
	});

	it("refuses unknown words and extra arguments with the usage", () => {
		for (const args of ["qwen", "warmind deepseek", "--force", "stop", ...RETIRED]) {
			const parsed = parseSwitchRequest(args);
			expect(parsed.ok).toBe(false);
			if (!parsed.ok) expect(parsed.error).toContain("usage: /switch");
		}
	});

	it("completes request words by prefix, each with a description", () => {
		expect(switchCompletions("").map((item) => item.value)).toEqual([...SWITCH_REQUESTS]);
		expect(switchCompletions("g").map((item) => item.value)).toEqual(["glimmer", "glimmer-warmind"]);
		expect(switchCompletions("glm")).toEqual([]);
		expect(switchCompletions("u")).toEqual([]);
		expect(switchCompletions("n").map((item) => item.value)).toEqual(["nano", "nano-warmind"]);
		expect(switchCompletions("d").map((item) => item.value)).toEqual(["deepseek", "deepseek-1214", "duo", "duo-warmind"]);
		expect(switchCompletions("deepseek-").map((item) => item.value)).toEqual(["deepseek-1214"]);
		expect(switchCompletions("duo").map((item) => item.value)).toEqual(["duo", "duo-warmind"]);
		expect(switchCompletions("t").map((item) => item.value)).toEqual(["toggle"]);
		expect(switchCompletions("tr")).toEqual([]);
		expect(switchCompletions("w").map((item) => item.value)).toEqual(["warmind"]);
		expect(switchCompletions("c")).toEqual([]);
		expect(switchCompletions("x")).toEqual([]);
		expect(switchCompletions("").every((item) => item.description.length > 0)).toBe(true);
	});
});

describe("parsing the switch-primary.sh report", () => {
	it("reads the primary and its served id, and whether it was a no-op", () => {
		expect(parseSwitchReport(reportOf("warmind", WARMIND))).toEqual({
			ok: true,
			value: { primary: "warmind", servedId: WARMIND, unchanged: false },
		});
		expect(parseSwitchReport(reportOf("deepseek", DEEPSEEK, "(already the primary; nothing to do)\n"))).toEqual({
			ok: true,
			value: { primary: "deepseek", servedId: DEEPSEEK, unchanged: true },
		});
	});

	it("reads a report on the proxy's port", () => {
		expect(parseSwitchReport(reportOf("duo-warmind", DUO_WARMIND, "", 8002, DUO_WARMIND_PROVIDER))).toEqual({
			ok: true,
			value: { primary: "duo-warmind", servedId: DUO_WARMIND, unchanged: false },
		});
	});

	it("refuses output without the report line", () => {
		expect(parseSwitchReport("switching: warmind -> deepseek\n").ok).toBe(false);
		expect(parseSwitchReport("PRIMARY: warmind\n").ok).toBe(false);
		expect(parseSwitchReport(`PRIMARY: warmind (${WARMIND} on :port)\n`).ok).toBe(false);
	});

	it("parses what the script's own report function prints, for every primary", () => {
		// Golden test across the seam: run switch-primary.sh's real `report` (sourcing
		// the script defines functions only) and parse its output.
		const report = (...args: string[]): string => {
			const run = Bun.spawnSync(["bash", "-c", 'source "$1"; shift; report "$@"', "bash", SCRIPT, ...args]);
			if (run.exitCode !== 0) throw new Error(run.stderr.toString());
			return run.stdout.toString();
		};
		for (const primary of PRIMARIES) {
			expect(parseSwitchReport(report(primary))).toEqual({
				ok: true,
				value: { primary, servedId: SERVED[primary], unchanged: false },
			});
			expect(parseSwitchReport(report(primary, "noop"))).toEqual({
				ok: true,
				value: { primary, servedId: SERVED[primary], unchanged: true },
			});
		}
		expect(readFileSync(SCRIPT, "utf8")).toContain("Usage: switch-primary.sh [toggle|PRIMARY|status]");
		// The script's primary list is exactly Pi's: is_primary accepts each, and its message names them all.
		const script = readFileSync(SCRIPT, "utf8");
		const names = /^PRIMARY_NAMES="([^"]+)"$/m.exec(script)?.[1] ?? "";
		expect(names.split(/, | or /)).toEqual([...PRIMARIES]);
	});

	it("has a catalog model for every primary's served id, under that primary's provider", () => {
		// A primary without a catalog entry would finish its cutover and then fail at the
		// `model` stage ("is served but missing from pi/models.json"); catch that here.
		for (const primary of PRIMARIES) expect(catalogModelIds(PROVIDER_OF[primary])).toContain(SERVED[primary]);
		// desktop-warmind is the proxy's port and offers only the steered models, one served at a time.
		expect(catalogModelIds(DUO_WARMIND_PROVIDER)).toEqual(PAIRS.map(([, steered]) => SERVED[steered]));
	});

	it("agrees with the script on each primary's provider and port, and on every DUO primary's id", () => {
		for (const primary of PRIMARIES) {
			expect(scriptFn("provider_of_primary", primary)).toBe(PROVIDER_OF[primary]);
			const port = scriptFn("port_of_primary", primary);
			expect(catalogProvider(PROVIDER_OF[primary])?.baseUrl).toBe(`http://192.168.0.80:${port}/v1`);
		}
		for (const primary of DUO_PRIMARIES) expect(scriptFn("served_of_primary", primary)).toBe(DUO_SERVED[primary]);
	});

	it("reads the active primary from what the script's own status prints", () => {
		// Golden across the seam: run_request status with the container reads stubbed.
		const status = (active: string): string => {
			const run = Bun.spawnSync([
				"bash",
				"-c",
				'ACTIVE="$2"; source "$1"; read_active() { echo "$ACTIVE"; }; read_last() { echo warmind; }; run_request status',
				"bash",
				SCRIPT,
				active,
			]);
			if (run.exitCode !== 0) throw new Error(run.stderr.toString());
			return run.stdout.toString();
		};
		for (const primary of PRIMARIES) expect(parseStatusActive(status(primary))).toEqual({ primary, servedId: SERVED[primary] });
		expect(parseStatusActive(status("none"))).toBeUndefined();
		expect(parseStatusActive(status("multiple"))).toBeUndefined();
	});

	it("refuses a report naming a primary the script does not have", () => {
		expect(parseSwitchReport("PRIMARY: x (y on :8000)\n")).toEqual({
			ok: false,
			error: 'switch-primary.sh reported an unknown primary "x"',
		});
		for (const retired of RETIRED) {
			expect(parseSwitchReport(reportOf(retired, "glm-5.3-native")).ok).toBe(false);
			expect(parseStatusActive(`active:     ${retired} (glm-5.3-native)\n`)).toBeUndefined();
		}
	});

	it("keeps the meaningful tail of a failure and drops ssh banners", () => {
		const stderr = "** WARNING: connection is not using a post-quantum key exchange algorithm.\nerror: :8000 is busy (2 in flight)\n";
		expect(failureTail("switching: warmind -> deepseek\n", stderr)).toBe("error: :8000 is busy (2 in flight)");
		expect(failureTail("only stdout\n", "")).toBe("only stdout");
		expect(failureTail("", "")).toBe("no output");
		expect(failureTail("", Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n"), 3)).toBe("line 7\nline 8\nline 9");
	});
});

describe("the DUO pairs", () => {
	it("knows a session's DUO model by provider and id together", () => {
		expect(duoPrimaryOf(ON_DUO)).toBe("duo");
		expect(duoPrimaryOf(ON_DUO_WARMIND)).toBe("duo-warmind");
		expect(duoPrimaryOf(ON_NANO)).toBe("nano");
		expect(duoPrimaryOf(ON_NANO_WARMIND)).toBe("nano-warmind");
		expect(duoPrimaryOf({ provider: PRIMARY_PROVIDER, id: GLIMMER })).toBe("glimmer");
		expect(duoPrimaryOf({ provider: DUO_WARMIND_PROVIDER, id: GLIMMER_WARMIND })).toBe("glimmer-warmind");
		expect(duoPrimaryOf(ON_WARMIND)).toBeUndefined();
		expect(duoPrimaryOf(undefined)).toBeUndefined();
		// The right id under the wrong provider is not the DUO model (and the reverse).
		expect(duoPrimaryOf({ provider: DUO_WARMIND_PROVIDER, id: DUO })).toBeUndefined();
		expect(duoPrimaryOf({ provider: PRIMARY_PROVIDER, id: DUO_WARMIND })).toBeUndefined();
	});

	it("turns a DUO session's toggle into its container's other model only while that container serves", () => {
		for (const [stock, steered] of PAIRS) {
			for (const active of [stock, steered].map(served)) {
				expect(resolveToggle(stock, active)).toBe(steered);
				expect(resolveToggle(steered, active)).toBe(stock);
			}
			// A stale DUO session (another primary serves, the other DUO container included, or nothing
			// does) gets plain toggle: never a start of its own container.
			for (const primary of PRIMARIES.filter((p) => p !== stock && p !== steered)) {
				expect(resolveToggle(stock, served(primary))).toBe("toggle");
				expect(resolveToggle(steered, served(primary))).toBe("toggle");
			}
			expect(resolveToggle(stock, undefined)).toBe("toggle");
		}
	});

	it("holds ARTEX in status to the session's DUO model only while that model's container serves", () => {
		for (const [stock, steered] of PAIRS) {
			expect(statusTarget(served(stock), steered)).toEqual(served(steered));
			expect(statusTarget(served(stock), stock)).toEqual(served(stock));
			expect(statusTarget(served(stock), undefined)).toEqual(served(stock));
			for (const primary of PRIMARIES.filter((p) => p !== stock && p !== steered)) {
				expect(statusTarget(served(primary), steered)).toEqual(served(primary));
			}
		}
	});
});

describe("judging one probe", () => {
	it("is served only when the provider serves exactly the reported id", () => {
		expect(observe(WARMIND, { ok: true, value: WARMIND })).toEqual({ kind: "served" });
		expect(observe(WARMIND, { ok: true, value: DEEPSEEK })).toEqual({ kind: "pending", detail: `still serving ${DEEPSEEK}` });
		expect(observe(WARMIND, { ok: false, error: "cannot reach desktop-vllm: ECONNREFUSED" })).toEqual({
			kind: "pending",
			detail: "cannot reach desktop-vllm: ECONNREFUSED",
		});
	});
});

describe("running a switch", () => {
	it("switches, polls through the cutover, then selects the served model", async () => {
		const { ports, calls } = fakePorts({
			probes: [
				{ ok: false, error: "cannot reach desktop-vllm: ECONNREFUSED" },
				{ ok: true, value: DEEPSEEK },
				{ ok: true, value: WARMIND },
			],
		});
		const outcome = await runPrimarySwitch("warmind", ports, timing);
		expect(outcome).toEqual({ kind: "switched", primary: "warmind", model: `desktop-vllm/${WARMIND}`, unchanged: false, waitedMs: 6_000, artex: ARTEX_SYNCED });
		expect(calls.scripts).toEqual(["warmind"]);
		expect(calls.probes).toBe(3);
		expect(calls.selected).toEqual([WARMIND]);
		// ARTEX moves only once the model serves and this session is on it.
		expect(calls.order).toEqual(["select", "artex:apply"]);
		expect(calls.artex).toEqual([["warmind", WARMIND, "apply"]]);
		expect(calls.progress.at(-1)).toBeUndefined();
		expect(calls.progress).toContain(`waiting for ${WARMIND}: still serving ${DEEPSEEK}`);
	});

	it("waits for the asked-for id while the other primary on the same engine still serves", async () => {
		// deepseek-1214 and warmind share an engine and a port; only the served id tells them apart.
		const { ports, calls } = fakePorts({
			run: { code: 0, stdout: reportOf("deepseek-1214", DS1214), stderr: "", killed: false },
			probes: [
				{ ok: true, value: WARMIND },
				{ ok: true, value: DS1214 },
			],
		});
		const outcome = await runPrimarySwitch("deepseek-1214", ports, timing);
		expect(outcome).toEqual({ kind: "switched", primary: "deepseek-1214", model: `desktop-vllm/${DS1214}`, unchanged: false, waitedMs: 3_000, artex: ARTEX_SYNCED });
		expect(calls.scripts).toEqual(["deepseek-1214"]);
		expect(calls.progress).toContain(`waiting for ${DS1214}: still serving ${WARMIND}`);
		expect(calls.selected).toEqual([DS1214]);
	});

	it("still moves the session onto the primary when it already serves", async () => {
		const { ports, calls } = fakePorts({
			run: { code: 0, stdout: reportOf("deepseek", DEEPSEEK, "(already the primary; nothing to do)\n"), stderr: "", killed: false },
			probes: [{ ok: true, value: DEEPSEEK }],
		});
		const outcome = await runPrimarySwitch("deepseek", ports, timing);
		expect(outcome).toEqual({ kind: "switched", primary: "deepseek", model: `desktop-vllm/${DEEPSEEK}`, unchanged: true, waitedMs: 0, artex: ARTEX_SYNCED });
		expect(calls.selected).toEqual([DEEPSEEK]);
		// A no-op switch still re-syncs ARTEX: `/switch <current>` is how to repair it.
		expect(calls.artex).toEqual([["deepseek", DEEPSEEK, "apply"]]);
	});

	it("succeeds when ARTEX fails, and carries ARTEX's failure beside it", async () => {
		const failed: ArtexSync = { kind: "failed", error: { kind: "request", call: "read profiles", detail: "ECONNREFUSED" } };
		const { ports } = fakePorts({ artex: failed });
		const outcome = await runPrimarySwitch("warmind", ports, timing);
		expect(outcome).toEqual({ kind: "switched", primary: "warmind", model: `desktop-vllm/${WARMIND}`, unchanged: false, waitedMs: 0, artex: failed });
	});

	it("reports status, checking ARTEX against the active primary without touching the session model", async () => {
		const { ports, calls } = fakePorts({
			run: { code: 0, stdout: "active:     warmind (warmind-1214-native)\nlast:       deepseek\ntoggle ->   start:deepseek-1214\n", stderr: "", killed: false },
		});
		const outcome = await runPrimarySwitch("status", ports, timing);
		expect(outcome).toEqual({
			kind: "status",
			text: "active:     warmind (warmind-1214-native)\nlast:       deepseek\ntoggle ->   start:deepseek-1214",
			artex: ARTEX_SYNCED,
		});
		expect(calls.probes).toBe(0);
		expect(calls.selected).toEqual([]);
		expect(calls.artex).toEqual([["warmind", "warmind-1214-native", "check"]]);
	});

	it("reports status with nothing serving without asking ARTEX", async () => {
		const { ports, calls } = fakePorts({ run: { code: 0, stdout: "active:     none\nlast:       warmind\n", stderr: "", killed: false } });
		const outcome = await runPrimarySwitch("status", ports, timing);
		expect(outcome).toEqual({ kind: "status", text: "active:     none\nlast:       warmind", artex: { kind: "skipped", reason: "no primary serves" } });
		expect(calls.artex).toEqual([]);
	});

	it("surfaces an active line it cannot parse instead of reading it as nothing serving", async () => {
		// `none` means nothing serves; any other unparseable active line is a drift to show, not hide.
		const { ports, calls } = fakePorts({ run: { code: 0, stdout: "active:     multiple\nlast:       warmind\n", stderr: "", killed: false } });
		const outcome = await runPrimarySwitch("status", ports, timing);
		expect(outcome).toEqual({
			kind: "status",
			text: "active:     multiple\nlast:       warmind",
			artex: { kind: "skipped", reason: "status had no parseable active: line" },
		});
		expect(calls.artex).toEqual([]);
	});

	it("stops at a failed script with its reason, leaving the session model alone", async () => {
		const { ports, calls } = fakePorts({
			run: { code: 1, stdout: "switching: warmind -> deepseek-1214\n", stderr: "error: deepseek-1214 failed to start; restoring warmind\n", killed: false },
		});
		const outcome = await runPrimarySwitch("deepseek-1214", ports, timing);
		expect(outcome).toEqual({
			kind: "failed",
			stage: "script",
			message: "switch-primary.sh exited 1:\nerror: deepseek-1214 failed to start; restoring warmind",
		});
		expect(calls.probes).toBe(0);
		expect(calls.selected).toEqual([]);
		expect(calls.progress.at(-1)).toBeUndefined();
	});

	it("names a killed script as a timeout", async () => {
		const { ports } = fakePorts({ run: { code: 143, stdout: "", stderr: "", killed: true } });
		const outcome = await runPrimarySwitch("toggle", ports, timing);
		expect(outcome.kind === "failed" && outcome.stage === "script" && outcome.message.includes("timeout")).toBe(true);
	});

	it("refuses a successful run without its report line", async () => {
		const { ports, calls } = fakePorts({ run: { code: 0, stdout: "something else\n", stderr: "", killed: false } });
		const outcome = await runPrimarySwitch("warmind", ports, timing);
		expect(outcome.kind === "failed" && outcome.stage).toBe("report");
		expect(calls.selected).toEqual([]);
	});

	it("gives up when the reported model is never served, and does not select it", async () => {
		const { ports, calls } = fakePorts({ probes: [{ ok: true, value: DEEPSEEK }] });
		const outcome = await runPrimarySwitch("warmind", ports, timing);
		expect(outcome).toEqual({
			kind: "failed",
			stage: "serve",
			message: `${WARMIND} was not served within 30 s (still serving ${DEEPSEEK})`,
		});
		expect(calls.probes).toBe(11);
		expect(calls.selected).toEqual([]);
	});

	it("reports a model the session cannot select", async () => {
		const { ports } = fakePorts({ select: { ok: false, error: `desktop-vllm/${WARMIND} is served but missing from pi/models.json` } });
		const outcome = await runPrimarySwitch("warmind", ports, timing);
		expect(outcome).toEqual({ kind: "failed", stage: "model", message: `desktop-vllm/${WARMIND} is served but missing from pi/models.json` });
	});

	it("leaves ARTEX alone whenever the switch itself fails", async () => {
		const failing = [
			fakePorts({ run: { code: 1, stdout: "", stderr: "error: busy\n", killed: false } }),
			fakePorts({ run: { code: 0, stdout: "something else\n", stderr: "", killed: false } }),
			fakePorts({ probes: [{ ok: true, value: DEEPSEEK }] }),
			fakePorts({ select: { ok: false, error: "no credentials for desktop-vllm" } }),
		];
		for (const { ports, calls } of failing) {
			expect((await runPrimarySwitch("warmind", ports, timing)).kind).toBe("failed");
			expect(calls.artex).toEqual([]);
		}
	});

	it("moves a session onto duo-warmind through its own provider, and ARTEX with it", async () => {
		const { ports, calls } = fakePorts({
			session: ON_DUO,
			run: { code: 0, stdout: reportOf("duo-warmind", DUO_WARMIND, "(already the primary; nothing to do)\n", 8002, DUO_WARMIND_PROVIDER), stderr: "", killed: false },
			probes: [{ ok: true, value: DUO_WARMIND }],
		});
		const outcome = await runPrimarySwitch("duo-warmind", ports, timing);
		expect(outcome).toEqual({
			kind: "switched",
			primary: "duo-warmind",
			model: `${DUO_WARMIND_PROVIDER}/${DUO_WARMIND}`,
			unchanged: true,
			waitedMs: 0,
			artex: ARTEX_SYNCED,
		});
		expect(calls.probed).toEqual([DUO_WARMIND_PROVIDER]);
		expect(calls.selectedFrom).toEqual([DUO_WARMIND_PROVIDER]);
		expect(calls.artex).toEqual([["duo-warmind", DUO_WARMIND, "apply"]]);
	});

	it("toggles a DUO session to the other DUO model by name, after status shows DUO serving", async () => {
		const duoStatus: ScriptRun = { code: 0, stdout: `active:     duo (${DUO})\nlast:       deepseek\n`, stderr: "", killed: false };
		const toWarmind = fakePorts({
			session: ON_DUO,
			runs: { status: duoStatus, "duo-warmind": { code: 0, stdout: reportOf("duo-warmind", DUO_WARMIND, "", 8002, DUO_WARMIND_PROVIDER), stderr: "", killed: false } },
			probes: [{ ok: true, value: DUO_WARMIND }],
		});
		await runPrimarySwitch("toggle", toWarmind.ports, timing);
		expect(toWarmind.calls.scripts).toEqual(["status", "duo-warmind"]);
		const toStock = fakePorts({
			session: ON_DUO_WARMIND,
			runs: { status: duoStatus, duo: { code: 0, stdout: reportOf("duo", DUO), stderr: "", killed: false } },
			probes: [{ ok: true, value: DUO }],
		});
		const outcome = await runPrimarySwitch("toggle", toStock.ports, timing);
		expect(toStock.calls.scripts).toEqual(["status", "duo"]);
		expect(toStock.calls.probed).toEqual([PRIMARY_PROVIDER]);
		expect(outcome.kind === "switched" && outcome.model).toBe(`${PRIMARY_PROVIDER}/${DUO}`);
		// Any other session's toggle is the script's to decide, with no status round trip.
		const elsewhere = fakePorts({ session: ON_WARMIND });
		await runPrimarySwitch("toggle", elsewhere.ports, timing);
		expect(elsewhere.calls.scripts).toEqual(["toggle"]);
	});

	it("sends a stale DUO session's toggle to the script as plain toggle, never starting DUO", async () => {
		const warmindStatus: ScriptRun = { code: 0, stdout: `active:     warmind (${WARMIND})\nlast:       duo\n`, stderr: "", killed: false };
		const { ports, calls } = fakePorts({ session: ON_DUO_WARMIND, runs: { status: warmindStatus, toggle: { code: 0, stdout: reportOf("deepseek-1214", DS1214), stderr: "", killed: false } }, probes: [{ ok: true, value: DS1214 }] });
		await runPrimarySwitch("toggle", ports, timing);
		expect(calls.scripts).toEqual(["status", "toggle"]);
	});

	it("toggles a Nano session inside the Nano container, and never from a DUO session's stale view", async () => {
		const nanoStatus: ScriptRun = { code: 0, stdout: `active:     nano (${NANO})\nlast:       duo\n`, stderr: "", killed: false };
		const onNano = fakePorts({
			session: ON_NANO,
			runs: { status: nanoStatus, "nano-warmind": { code: 0, stdout: reportOf("nano-warmind", NANO_WARMIND, "", 8002, DUO_WARMIND_PROVIDER), stderr: "", killed: false } },
			probes: [{ ok: true, value: NANO_WARMIND }],
		});
		const outcome = await runPrimarySwitch("toggle", onNano.ports, timing);
		expect(onNano.calls.scripts).toEqual(["status", "nano-warmind"]);
		expect(outcome.kind === "switched" && outcome.model).toBe(`${DUO_WARMIND_PROVIDER}/${NANO_WARMIND}`);
		expect(onNano.calls.artex).toEqual([["nano-warmind", NANO_WARMIND, "apply"]]);
		const onDuo = fakePorts({ session: ON_DUO, runs: { status: nanoStatus, toggle: { code: 1, stdout: "", stderr: "error: name nano or nano-warmind\n", killed: false } } });
		expect((await runPrimarySwitch("toggle", onDuo.ports, timing)).kind).toBe("failed");
		expect(onDuo.calls.scripts).toEqual(["status", "toggle"]);
	});

	it("stops at a failed status before toggling a DUO session", async () => {
		const { ports, calls } = fakePorts({ session: ON_DUO, runs: { status: { code: 1, stdout: "", stderr: "error: cannot inspect the primary containers\n", killed: false } } });
		const outcome = await runPrimarySwitch("toggle", ports, timing);
		expect(outcome).toEqual({ kind: "failed", stage: "script", message: "switch-primary.sh exited 1:\nerror: cannot inspect the primary containers" });
		expect(calls.scripts).toEqual(["status"]);
	});

	it("fails duo-warmind at the serve stage through its own provider when the proxy never serves it", async () => {
		const { ports, calls } = fakePorts({
			run: { code: 0, stdout: reportOf("duo-warmind", DUO_WARMIND, "", 8002, DUO_WARMIND_PROVIDER), stderr: "", killed: false },
			probes: [{ ok: false, error: "desktop-warmind answered 503" }],
		});
		const outcome = await runPrimarySwitch("duo-warmind", ports, timing);
		expect(outcome).toEqual({ kind: "failed", stage: "serve", message: `${DUO_WARMIND} was not served within 30 s (desktop-warmind answered 503)` });
		expect(new Set(calls.probed)).toEqual(new Set([DUO_WARMIND_PROVIDER]));
		expect(calls.selected).toEqual([]);
		expect(calls.artex).toEqual([]);
	});

	it("fails duo-warmind at the model stage when desktop-warmind's model cannot be selected", async () => {
		const { ports, calls } = fakePorts({
			run: { code: 0, stdout: reportOf("duo-warmind", DUO_WARMIND, "", 8002, DUO_WARMIND_PROVIDER), stderr: "", killed: false },
			probes: [{ ok: true, value: DUO_WARMIND }],
			select: { ok: false, error: `${DUO_WARMIND_PROVIDER}/${DUO_WARMIND} is served but missing from pi/models.json` },
		});
		const outcome = await runPrimarySwitch("duo-warmind", ports, timing);
		expect(outcome).toEqual({ kind: "failed", stage: "model", message: `${DUO_WARMIND_PROVIDER}/${DUO_WARMIND} is served but missing from pi/models.json` });
		expect(calls.selectedFrom).toEqual([DUO_WARMIND_PROVIDER]);
		expect(calls.artex).toEqual([]);
	});

	it("checks ARTEX in status against the DUO model this session uses", async () => {
		const stdout = `active:     duo (${DUO})\nlast:       deepseek\ntoggle ->   error:the DUO container serves stock and WARMIND at once (:8000 and :8002); name duo or duo-warmind\n`;
		const onWarmind = fakePorts({ session: ON_DUO_WARMIND, run: { code: 0, stdout, stderr: "", killed: false } });
		await runPrimarySwitch("status", onWarmind.ports, timing);
		expect(onWarmind.calls.scripts).toEqual(["status"]);
		expect(onWarmind.calls.artex).toEqual([["duo-warmind", DUO_WARMIND, "check"]]);
		const onStock = fakePorts({ session: ON_WARMIND, run: { code: 0, stdout, stderr: "", killed: false } });
		await runPrimarySwitch("status", onStock.ports, timing);
		expect(onStock.calls.artex).toEqual([["duo", DUO, "check"]]);
	});

	it("clears progress even when a port throws", async () => {
		const { ports, calls } = fakePorts();
		const throwing: SwitchPorts = { ...ports, runScript: async () => { throw new Error("boom"); } };
		await expect(runPrimarySwitch("warmind", throwing, timing)).rejects.toThrow("boom");
		expect(calls.progress.at(-1)).toBeUndefined();
	});
});
