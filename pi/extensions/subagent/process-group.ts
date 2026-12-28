import type { ChildProcess } from "node:child_process";

/** Grace between SIGTERM and SIGKILL, and between a child's exit and the end of what it left behind. */
export const GROUP_KILL_GRACE_MS = 5_000;

/**
 * Children are spawned detached so each one leads its own process group; aborting a call can then kill
 * the tree the child spawned (a reviewer's own `bash` tool included), not just the direct pid.
 * Windows has no process groups with this shape, so it keeps the default spawn mode and a direct kill.
 */
export function spawnDetachedOptions(): { detached: boolean } {
	return process.platform === "win32" ? { detached: false } : { detached: true };
}

type GroupLeader = Pick<ChildProcess, "pid" | "kill">;

/** Signals the whole group; false when it has nobody left in it, or never was one. Signal 0 only asks. */
function signalGroup({ pid }: GroupLeader, signal: NodeJS.Signals | 0): boolean {
	if (process.platform === "win32" || pid === undefined) return false;
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		return false;
	}
}

function killProcessGroup(proc: GroupLeader, signal: NodeJS.Signals): void {
	// Without a group (a failed spawn, Windows) a live child is still signalled by its own pid.
	if (!signalGroup(proc, signal)) proc.kill(signal);
}

/**
 * Makes a child spawned with `spawnDetachedOptions` end as a whole. Its `close` waits for everyone who
 * holds its pipes, so without this one process the child left behind keeps a finished call waiting for
 * ever. A grace after the child itself is gone, what is left of its group is killed and its pipes are closed.
 */
export function endWithChild(proc: ChildProcess): Readonly<{ stop: () => void }> {
	const afterGrace = (end: () => void): NodeJS.Timeout => setTimeout(end, GROUP_KILL_GRACE_MS).unref();
	proc.once("exit", () => {
		const leftovers = afterGrace(() => {
			signalGroup(proc, "SIGKILL");
			proc.stdout?.destroy();
			proc.stderr?.destroy();
		});
		// Nothing is left to end once the pipes are closed and the group is empty.
		proc.once("close", () => {
			if (!signalGroup(proc, 0)) clearTimeout(leftovers);
		});
	});
	return Object.freeze({
		/** SIGTERM for the whole group now, SIGKILL for a child that does not obey. */
		stop: () => {
			killProcessGroup(proc, "SIGTERM");
			afterGrace(() => {
				if (proc.exitCode === null && proc.signalCode === null) killProcessGroup(proc, "SIGKILL");
			});
		},
	});
}
