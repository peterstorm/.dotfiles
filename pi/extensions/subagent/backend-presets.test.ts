import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { classifyModel, parseModelRoutingPolicy, type ModelRoutingPolicy } from "../model-routing/policy";
import { NO_SESSION_BACKENDS, chosenBackends, chosenName, serializeSessionBackends, type BackendPick, type ChosenBackend, type SessionBackends } from "../model-routing/session-backends";
import { namedBackends } from "./backends-command";
import {
	MAX_SYMLINK_HOPS,
	parsePresets,
	presetBackendDefects,
	presetsPath,
	PresetsWriteTargetError,
	readPresets,
	serializePresets,
	startingBackends,
	type BackendPresets,
	type StartingFrom,
	withPreset,
	writePresets,
} from "./backend-presets";

const only = (name: string): SessionBackends => ({ ...NO_SESSION_BACKENDS, everything: { only: true, backends: [{ kind: "named", name }] } });

function withTempDir(prefix: string, run: (tempDir: string) => void): void {
	const tempDir = mkdtempSync(join(tmpdir(), prefix));
	try {
		run(tempDir);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

describe("the presets file", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "backend-presets-")); });
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("reads back exactly what it writes, and leaves nothing beside it", () => {
		expect(readPresets(dir)).toEqual({ ok: true, value: {} });
		const presets = withPreset(withPreset({}, "night", only("local")), "__proto__", only("claude"));
		writePresets(dir, presets);
		expect(readPresets(dir)).toEqual({ ok: true, value: presets });
		expect(readdirSync(dir)).toEqual(["backend-presets.json"]);
		writePresets(dir, withPreset(presets, "night", null));
		const left = parsePresets(readFileSync(presetsPath(dir), "utf8"));
		expect(left.ok && Object.keys(left.value)).toEqual(["__proto__"]);
	});

	it.each([
		["not JSON", "{", "it is not JSON"],
		["another version", '{"schemaVersion":2,"presets":{}}', "not a presets file of version 1"],
		["a preset that is no choice", '{"schemaVersion":1,"presets":{"night":{"first":"local"}}}', "its preset 'night' is not a choice"],
	])("refuses a file with %s and names it", (_label, text, reason) => {
		writeFileSync(presetsPath(dir), text);
		const read = readPresets(dir);
		expect(read.ok ? "" : read.error).toStartWith(`Cannot use ${presetsPath(dir)}: `);
		expect(read.ok ? "" : read.error).toContain(reason);
	});

	it("writes a file a person can read", () => {
		expect(serializePresets({ night: only("local") })).toContain('\n    "night": {\n');
	});

	it("updates the target file through a symlink without replacing the link", () => {
		withTempDir("backend-presets-store-", (store) => {
			const target = join(store, "backend-presets.json");
			writeFileSync(target, serializePresets({ old: only("gemini") }));
			const link = presetsPath(dir);
			symlinkSync(target, link);

			const updated = { night: only("local") };
			writePresets(dir, updated);

			expect(lstatSync(link).isSymbolicLink()).toBe(true);
			expect(readlinkSync(link)).toBe(target);
			expect(readPresets(dir)).toEqual({ ok: true, value: updated });
			expect(parsePresets(readFileSync(target, "utf8"))).toEqual({ ok: true, value: updated });
			expect(readdirSync(dir)).toEqual(["backend-presets.json"]);
			expect(readdirSync(store)).toEqual(["backend-presets.json"]);
		});
	});

	it("follows relative and chained symlinks when writing", () => {
		withTempDir("backend-presets-chain-", (store) => {
			const target = join(store, "real-presets.json");
			const hop = join(store, "hop-presets.json");
			writeFileSync(target, serializePresets({}));
			symlinkSync("real-presets.json", hop);
			const link = presetsPath(dir);
			const relHop = relative(dirname(link), hop);
			symlinkSync(relHop, link);

			const updated = { night: only("claude") };
			writePresets(dir, updated);

			expect(lstatSync(link).isSymbolicLink()).toBe(true);
			expect(lstatSync(hop).isSymbolicLink()).toBe(true);
			expect(parsePresets(readFileSync(target, "utf8"))).toEqual({ ok: true, value: updated });
			expect(readdirSync(store).sort()).toEqual(["hop-presets.json", "real-presets.json"]);
		});
	});

	it("resolves a relative symlink against the canonical parent directory when reached through a directory symlink", () => {
		withTempDir("backend-presets-dirsym-", (root) => {
			const nested = join(root, "a", "b");
			mkdirSync(nested, { recursive: true });
			const target = join(root, "a", "target.json");
			writeFileSync(target, serializePresets({}));
			symlinkSync("../target.json", join(nested, "backend-presets.json"));
			const aliasDir = join(root, "alias");
			symlinkSync(nested, aliasDir);

			const updated = { night: only("gemini") };
			writePresets(aliasDir, updated);

			expect(lstatSync(join(nested, "backend-presets.json")).isSymbolicLink()).toBe(true);
			expect(parsePresets(readFileSync(target, "utf8"))).toEqual({ ok: true, value: updated });
		});
	});

	it("creates the target behind a dangling symlink without destroying the link", () => {
		withTempDir("backend-presets-dangling-", (store) => {
			const target = join(store, "nested", "backend-presets.json");
			const link = presetsPath(dir);
			symlinkSync(target, link);

			const updated = { night: only("local") };
			writePresets(dir, updated);

			expect(lstatSync(link).isSymbolicLink()).toBe(true);
			expect(readlinkSync(link)).toBe(target);
			expect(parsePresets(readFileSync(target, "utf8"))).toEqual({ ok: true, value: updated });
		});
	});

	it("refuses a symlink loop with ELOOP and leaves the link intact", () => {
		const link = presetsPath(dir);
		const other = join(dir, "other.json");
		symlinkSync(other, link);
		symlinkSync(link, other);

		let caught: unknown;
		try {
			writePresets(dir, { night: only("local") });
		} catch (cause) {
			caught = cause;
		}
		expect(caught).toBeInstanceOf(PresetsWriteTargetError);
		expect((caught as PresetsWriteTargetError).code).toBe("ELOOP");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
	});

	it("accepts a symlink chain at MAX_SYMLINK_HOPS and refuses one hop deeper with ELOOP", () => {
		withTempDir("backend-presets-hops-", (store) => {
			const target = join(store, "target.json");
			writeFileSync(target, serializePresets({}));
			let previous = target;
			for (let hop = 1; hop <= MAX_SYMLINK_HOPS; hop += 1) {
				const link = join(store, `hop-${hop}.json`);
				symlinkSync(previous, link);
				previous = link;
			}
			// 40 hops from agentDir (hop-39 -> ... -> target, with link itself as hop 40) succeeds.
			const atLimitDir = mkdtempSync(join(tmpdir(), "backend-presets-at-limit-"));
			try {
				symlinkSync(join(store, `hop-${MAX_SYMLINK_HOPS - 1}.json`), presetsPath(atLimitDir));
				const updated = { night: only("local") };
				writePresets(atLimitDir, updated);
				expect(parsePresets(readFileSync(target, "utf8"))).toEqual({ ok: true, value: updated });
			} finally {
				rmSync(atLimitDir, { recursive: true, force: true });
			}
			// 41 hops (link -> hop-40 -> ... -> target) refuses with ELOOP.
			symlinkSync(previous, presetsPath(dir));
			let caught: unknown;
			try {
				writePresets(dir, { night: only("claude") });
			} catch (cause) {
				caught = cause;
			}
			expect(caught).toBeInstanceOf(PresetsWriteTargetError);
			expect((caught as PresetsWriteTargetError).code).toBe("ELOOP");
		});
	});

	it("refuses a directory target with EISDIR and leaves no temporary draft behind", () => {
		withTempDir("backend-presets-dir-", (store) => {
			const targetDir = join(store, "is-a-dir");
			mkdirSync(targetDir);
			symlinkSync(targetDir, presetsPath(dir));

			let caught: unknown;
			try {
				writePresets(dir, { night: only("local") });
			} catch (cause) {
				caught = cause;
			}
			expect(caught).toBeInstanceOf(PresetsWriteTargetError);
			expect((caught as PresetsWriteTargetError).code).toBe("EISDIR");
			expect(readdirSync(store)).toEqual(["is-a-dir"]);
		});
	});
});

describe("presetBackendDefects", () => {
	it("accepts presets whose named rows and off entries are known or canonical models", () => {
		const presets = {
			clean: {
				...only("local"),
				off: ["gemini", "openai-codex/gpt-6.3-astra"],
			},
		};
		expect(presetBackendDefects(presets, ["parent", "local", "gemini"])).toEqual([]);
	});

	it("reports unknown named backends in both rows and off lists", () => {
		const presets = {
			broken: {
				...only("ghost"),
				off: ["phantom"],
			},
		};
		expect(presetBackendDefects(presets, ["parent", "local"])).toEqual([
			"preset 'broken' references unknown named backend 'ghost'",
			"preset 'broken' switches off unknown backend 'phantom'",
		]);
	});
});

describe("the tracked dotfiles backend-presets.json", () => {
	const piDir = join(import.meta.dir, "..", "..");
	const tracked = (): Readonly<{ presets: BackendPresets; policy: ModelRoutingPolicy }> => {
		const presets = parsePresets(readFileSync(join(piDir, "backend-presets.json"), "utf8"));
		expect(presets.ok).toBe(true);
		const policy = parseModelRoutingPolicy(JSON.parse(readFileSync(join(piDir, "model-routing.json"), "utf8")) as unknown);
		expect(policy.ok).toBe(true);
		if (!presets.ok || !policy.ok) throw new Error("tracked presets or routing policy failed to parse");
		return { presets: presets.value, policy: policy.value };
	};

	it("parses cleanly and references only backends known to pi/model-routing.json", () => {
		const { presets, policy } = tracked();
		expect(presetBackendDefects(presets, namedBackends(policy))).toEqual([]);
	});

	it("keeps local and Claude out of the Gemini-only presets and mixes local with Gemini in the hybrid", () => {
		const { presets, policy } = tracked();
		const { all_gemini: allGemini, default: defaultPreset, local_gemini: localGemini } = presets;
		expect(allGemini).toBeDefined();
		expect(defaultPreset).toBeDefined();
		expect(localGemini).toBeDefined();
		if (allGemini === undefined || defaultPreset === undefined || localGemini === undefined) return;

		const expectNoClaude = (session: SessionBackends): void => {
			const backends = chosenBackends(session);
			expect(backends.some((backend) => backend.kind === "named" && backend.name === "claude")).toBe(false);
			expect(
				backends.some(
					(backend) =>
						backend.kind === "model" &&
						(backend.model.provider === "claude" || backend.model.id.toLowerCase().includes("claude")),
				),
			).toBe(false);
		};
		const expectClosedPicks = (session: SessionBackends): void => {
			expect(session.everything?.only ?? false).toBe(true);
			for (const pick of [...Object.values(session.work), ...Object.values(session.agents)]) {
				expect(pick.only).toBe(true);
			}
		};
		const isLocal = (backend: ChosenBackend): boolean => {
			if (backend.kind === "named") return backend.name === "local";
			const classified = classifyModel(policy, backend.model);
			expect(classified.ok).toBe(true);
			return classified.ok && classified.value === "local";
		};

		for (const session of [allGemini, defaultPreset]) {
			expect(session.off).toContain("local");
			expectClosedPicks(session);
			expect(chosenBackends(session).some(isLocal)).toBe(false);
			expectNoClaude(session);
		}
		expect(defaultPreset).toEqual(allGemini);

		expect(localGemini.off).toEqual([]);
		expectClosedPicks(localGemini);
		expect(chosenBackends(localGemini).some(isLocal)).toBe(true);
		expectNoClaude(localGemini);
		const hybridNames = chosenBackends(localGemini).map(chosenName);
		expect(hybridNames).toContain("local");
		expect(hybridNames).toContain("gemini");
		expect(hybridNames).toContain("agy/gemini-4-neon");

		const firstBackend = (pick: BackendPick | undefined): string | undefined =>
			pick === undefined ? undefined : chosenName(pick.backends[0]);
		expect(firstBackend(localGemini.work.implement)).toBe("local");
		expect(firstBackend(localGemini.work.plan)).toBe("agy/gemini-4-neon");
		expect(firstBackend(localGemini.work.review)).toBe("agy/gemini-4-neon");
		expect(firstBackend(localGemini.work.verify)).toBe("agy/gemini-4-neon");
		expect(firstBackend(localGemini.agents["code-simplifier"])).toBe("local");
		expect(firstBackend(localGemini.agents["comment-analyzer"])).toBe("local");
	});
});

describe("the choice a session starts with", () => {
	const presets = { default: only("local"), night: only("claude") };
	it("is the one in force, then the one its process was given, the one made in it, and for a new session the default preset", () => {
		const given = serializeSessionBackends(NO_SESSION_BACKENDS), made = serializeSessionBackends(only("parent"));
		const from: StartingFrom = { live: undefined, given: undefined, made: undefined, isNew: true, presets };
		expect(startingBackends({ ...from, live: made, given })).toEqual(only("parent"));
		expect(startingBackends({ ...from, given, made })).toEqual(NO_SESSION_BACKENDS);
		expect(startingBackends({ ...from, made })).toEqual(only("parent"));
		expect(startingBackends(from)).toEqual(only("local"));
		expect(startingBackends({ ...from, isNew: false })).toEqual(NO_SESSION_BACKENDS);
		expect(startingBackends({ ...from, presets: { night: only("claude") } })).toEqual(NO_SESSION_BACKENDS);
	});
});
