import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadModelRoutingPolicy } from "./config";
import { resolveModelRoute } from "./policy";
import { NO_SESSION_BACKENDS } from "./session-backends";

const scratch: string[] = [];

afterEach(() => {
	for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-model-routing-"));
	scratch.push(agentDir);
	return agentDir;
}

const policy = (ruleId = "local-parent") => JSON.stringify({
	schemaVersion: 1,
	defaultClass: "cloud",
	modelClasses: { local: ["desktop-vllm/*"] },
	targets: {},
	rules: [{ id: ruleId, when: { parentClass: "local" }, use: { kind: "parent" } }],
});

describe("model routing policy loader", () => {
	it("returns a content digest that changes with the execution policy", () => {
		const agentDir = fixture();
		const path = join(agentDir, "model-routing.json");
		writeFileSync(path, policy());
		const first = loadModelRoutingPolicy(agentDir);
		expect(first.ok).toBe(true);
		if (!first.ok) return;

		writeFileSync(path, policy("renamed-rule"));
		const second = loadModelRoutingPolicy(agentDir);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.value.digest).not.toBe(first.value.digest);
		expect(second.value.digest).toHaveLength(64);
	});

	it("reads the policy of the folder Pi uses, and of the one in the home folder when that has none", () => {
		const [agentDir, homeDir] = [fixture(), fixture()];
		writeFileSync(join(homeDir, "model-routing.json"), policy("home"));
		expect(loadModelRoutingPolicy(agentDir, homeDir)).toMatchObject({ ok: true, value: { path: join(homeDir, "model-routing.json"), policy: { rules: [{ id: "home" }] } } });
		writeFileSync(join(agentDir, "model-routing.json"), policy("active"));
		expect(loadModelRoutingPolicy(agentDir, homeDir)).toMatchObject({ ok: true, value: { path: join(agentDir, "model-routing.json"), policy: { rules: [{ id: "active" }] } } });
	});

	it("is a policy without rules when there is none in either: each agent keeps its own model, and /backends still counts", () => {
		const agentDir = fixture();
		const loaded = loadModelRoutingPolicy(agentDir, fixture());
		expect(loaded).toMatchObject({ ok: true, value: { path: join(agentDir, "model-routing.json"), policy: { targets: {}, rules: [] } } });
		if (!loaded.ok) return;
		expect(loaded.value.digest).toHaveLength(64);
		const parent = { model: { provider: "openai-codex", id: "gpt" } };
		const route = (session = NO_SESSION_BACKENDS) => resolveModelRoute(loaded.value.policy, {
			workload: "subagent", parent, backends: { logins: { "openai-codex": true }, outages: {}, session },
		}, loaded.value.digest);
		expect(route()).toMatchObject({ ok: true, value: { kind: "declared" } });
		expect(route({ ...NO_SESSION_BACKENDS, everything: { only: true, backends: [{ kind: "named", name: "parent" }] } })).toMatchObject({ ok: true, value: { kind: "override", effective: parent } });
	});

	it.each([
		["is malformed", (path: string) => writeFileSync(path, "not-json")],
		["breaks the schema", (path: string) => writeFileSync(path, "{}")],
		["is a link to a file that is gone", (path: string) => symlinkSync(`${path}.moved`, path)],
		["cannot be read", (path: string) => symlinkSync(path, path)],
	])("fails, and reads no other, when the policy of the folder Pi uses %s", (_what, make) => {
		const [agentDir, homeDir] = [fixture(), fixture()];
		const path = join(agentDir, "model-routing.json");
		make(path);
		writeFileSync(join(homeDir, "model-routing.json"), policy());
		expect(loadModelRoutingPolicy(agentDir, homeDir)).toMatchObject({ ok: false, error: { path } });
	});

	it("fails, and reads no other, when nobody can tell whether the folder Pi uses has one", () => {
		const [agentDir, homeDir] = [join(fixture(), "agent"), fixture()];
		writeFileSync(agentDir, "a file where the folder should be");
		writeFileSync(join(homeDir, "model-routing.json"), policy());
		expect(loadModelRoutingPolicy(agentDir, homeDir)).toMatchObject({ ok: false, error: { path: join(agentDir, "model-routing.json"), message: expect.stringContaining("ENOTDIR") } });
	});

	it("looks in the folder Pi was started with and in the user's ~/.pi/agent by itself", () => {
		const [home, active] = [fixture(), fixture()];
		mkdirSync(join(home, ".pi", "agent"), { recursive: true });
		writeFileSync(join(home, ".pi", "agent", "model-routing.json"), policy("home"));
		// A process of its own: this one keeps the home folder it was started with.
		const ruleOf = () => {
			const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", `const { loadModelRoutingPolicy } = await import(${JSON.stringify(join(import.meta.dir, "config.ts"))}); const loaded = loadModelRoutingPolicy(); console.log(loaded.ok ? loaded.value.policy.rules[0].id : loaded.error.message);`], {
				env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: active },
			});
			return stdout.toString().trim() || stderr.toString();
		};
		expect(ruleOf()).toBe("home");
		writeFileSync(join(active, "model-routing.json"), policy("active"));
		expect(ruleOf()).toBe("active");
	});
});
