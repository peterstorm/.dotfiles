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

/** The groups that were told to end, or lost their leader, and may still have somebody in them. */
const ending = new Set<GroupLeader>();

/** Resolves once every group that is ending has ended: at the latest a grace after it was told to. */
export async function endingGroupsGone(): Promise<void> {
	while (ending.size > 0) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * Makes a child spawned with `spawnDetachedOptions` end as a whole. Its `close` waits for everyone who
 * holds its pipes, so without this one process the child left behind keeps a finished call waiting for
 * ever. A grace after the child itself is gone, what is left of its group is killed and its pipes are closed.
 */
export function endWithChild(proc: ChildProcess): Readonly<{ stop: () => void }> {
	let isEmpty = false;
	const killAfterGrace = (then: () => void = () => {}): void => {
		ending.add(proc);
		setTimeout(() => {
			// The id of a group that was seen empty may be another's by now.
			if (!isEmpty) killProcessGroup(proc, "SIGKILL");
			ending.delete(proc);
			then();
		}, GROUP_KILL_GRACE_MS).unref();
	};
	proc.once("exit", () => killAfterGrace(() => {
		proc.stdout?.destroy();
		proc.stderr?.destroy();
	}));
	proc.once("close", () => {
		isEmpty = !signalGroup(proc, 0);
		if (isEmpty) ending.delete(proc);
	});
	return Object.freeze({
		/** SIGTERM for the whole group now, and SIGKILL after the grace for whoever is left in it. */
		stop: () => {
			killProcessGroup(proc, "SIGTERM");
			killAfterGrace();
		},
	});
}
