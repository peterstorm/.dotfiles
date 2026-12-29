import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseModelRoutingPolicy, type ModelRoutingPolicy, type Result } from "./policy.js";

export type LoadedModelRoutingPolicy = Readonly<{
	policy: ModelRoutingPolicy;
	digest: string;
	/** Where it was read, or where it would be when there is none. */
	path: string;
}>;

export type PolicyLoadError = Readonly<{
	path: string;
	message: string;
}>;

/** What holds where no policy was written: no rule sends an agent anywhere, and the user's `/backends` choice still does. */
const NO_POLICY = JSON.stringify({ schemaVersion: 1, defaultClass: "any", modelClasses: {}, targets: {}, rules: [] });

/** Whether `path` holds no policy at all. A link to nothing is one that was moved, and reading it says so. */
function hasNoPolicy(path: string): boolean {
	try {
		lstatSync(path);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
}

/**
 * The policy in the agent folder Pi uses, or else the one in `~/.pi/agent`, or else one without
 * rules. Loom looks in the same places (its ADR-0211). A policy that is there and cannot be used is
 * an error, never a reason to look further.
 */
export function loadModelRoutingPolicy(
	agentDir: string = getAgentDir(),
	homeDir: string = join(homedir(), ".pi", "agent"),
): Result<LoadedModelRoutingPolicy, PolicyLoadError> {
	const own = join(agentDir, "model-routing.json");
	const found = [own, join(homeDir, "model-routing.json")].find((candidate) => !hasNoPolicy(candidate));
	const path = found ?? own;
	try {
		const source = found === undefined ? NO_POLICY : readFileSync(found, "utf-8");
		const parsedJson: unknown = JSON.parse(source);
		const parsed = parseModelRoutingPolicy(parsedJson);
		if (!parsed.ok) {
			return {
				ok: false,
				error: { path, message: parsed.error.map((error) => `  - ${error}`).join("\n") },
			};
		}
		return {
			ok: true,
			value: Object.freeze({
				policy: parsed.value,
				digest: createHash("sha256").update(source).digest("hex"),
				path,
			}),
		};
	} catch (error) {
		return {
			ok: false,
			error: {
				path,
				message: error instanceof Error ? error.message : String(error),
			},
		};
	}
}
