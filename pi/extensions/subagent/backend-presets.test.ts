import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_SESSION_BACKENDS, serializeSessionBackends, type SessionBackends } from "../model-routing/session-backends";
import { parsePresets, presetsPath, readPresets, serializePresets, startingBackends, withPreset, writePresets } from "./backend-presets";

const only = (name: string): SessionBackends => ({ ...NO_SESSION_BACKENDS, everything: { only: true, backends: [{ kind: "named", name }] } });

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
});

describe("the choice a session starts with", () => {
	const presets = { default: only("local"), night: only("claude") };
	it("is the one its process was given, then the one made in it, then the default preset", () => {
		const given = serializeSessionBackends(NO_SESSION_BACKENDS), made = serializeSessionBackends(only("parent"));
		expect(startingBackends(given, made, presets)).toEqual(NO_SESSION_BACKENDS);
		expect(startingBackends(undefined, made, presets)).toEqual(only("parent"));
		expect(startingBackends(undefined, undefined, presets)).toEqual(only("local"));
		expect(startingBackends(undefined, undefined, { night: only("claude") })).toEqual(NO_SESSION_BACKENDS);
	});
});
