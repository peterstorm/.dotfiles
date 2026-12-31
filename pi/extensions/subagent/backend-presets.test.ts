import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseModelRoutingPolicy } from "../model-routing/policy";
import { chosenBackends, NO_SESSION_BACKENDS, serializeSessionBackends, type SessionBackends } from "../model-routing/session-backends";
import { namedBackends } from "./backends-command";
import { parsePresets, presetsPath, readPresets, serializePresets, startingBackends, type StartingFrom, withPreset, writePresets } from "./backend-presets";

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

		expect(() => writePresets(dir, { night: only("local") })).toThrow(/ELOOP|Too many symbolic links/u);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
	});

	it("cleans up the temporary draft when renaming onto an unwritable target fails", () => {
		withTempDir("backend-presets-dir-", (store) => {
			const targetDir = join(store, "is-a-dir");
			mkdirSync(targetDir);
			symlinkSync(targetDir, presetsPath(dir));

			expect(() => writePresets(dir, { night: only("local") })).toThrow();
			expect(readdirSync(store)).toEqual(["is-a-dir"]);
		});
	});
});

describe("the tracked dotfiles backend-presets.json", () => {
	it("parses cleanly and references only backends known to pi/model-routing.json", () => {
		const piDir = join(import.meta.dir, "..", "..");
		const presetsRaw = readFileSync(join(piDir, "backend-presets.json"), "utf8");
		const parsedPresets = parsePresets(presetsRaw);
		expect(parsedPresets.ok).toBe(true);
		if (!parsedPresets.ok) return;

		const routingRaw: unknown = JSON.parse(readFileSync(join(piDir, "model-routing.json"), "utf8"));
		const parsedPolicy = parseModelRoutingPolicy(routingRaw);
		expect(parsedPolicy.ok).toBe(true);
		if (!parsedPolicy.ok) return;

		const allowedNames = new Set(namedBackends(parsedPolicy.value));
		expect(Object.keys(parsedPresets.value)).toContain("all_gemini");
		for (const [presetName, session] of Object.entries(parsedPresets.value)) {
			for (const backend of chosenBackends(session)) {
				if (backend.kind === "named") {
					expect(allowedNames.has(backend.name), `preset '${presetName}' references unknown named backend '${backend.name}'`).toBe(true);
				}
			}
		}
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
