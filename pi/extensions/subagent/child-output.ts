/** What a child writes, as the launcher reads it: whole lines from stdout, the end of stderr. */

const NEWLINE = 0x0a;

/**
 * The longest line a child may write. Pi's last event, `agent_end`, repeats every message of the run,
 * so a reviewer that read much writes a line of many MiB after its work is done.
 */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

export type LineReader = Readonly<{
	/** The lines `chunk` completes, without their newline. `isTooLong` when one, whole or not, exceeds the limit: nothing after it can be read. */
	read: (chunk: Buffer) => Readonly<{ lines: readonly Buffer[]; isTooLong: boolean }>;
	/** What came after the last newline. */
	rest: () => Buffer;
}>;

/** Cuts a stream into lines, looking at each byte once: a line of many chunks is only joined when it is whole. */
export function lineReader(maxBytes: number = MAX_LINE_BYTES): LineReader {
	let held: Buffer[] = [];
	let heldBytes = 0;
	const hold = (part: Buffer): void => {
		held.push(part);
		heldBytes += part.length;
	};
	const rest = (): Buffer => Buffer.concat(held);
	return Object.freeze({
		read: (chunk) => {
			const lines: Buffer[] = [];
			let start = 0;
			for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, start)) {
				hold(chunk.subarray(start, end));
				start = end + 1;
				if (heldBytes > maxBytes) return { lines, isTooLong: true };
				lines.push(rest());
				held = [];
				heldBytes = 0;
			}
			hold(chunk.subarray(start));
			return { lines, isTooLong: heldBytes > maxBytes };
		},
		rest,
	});
}

/** `current` with `addition` after it, or as much of the end of both as is kept of a child's stderr. */
export function appendStderr(current: string, addition: string): string {
	const combined = current + addition;
	const bytes = Buffer.byteLength(combined);
	return bytes <= MAX_STDERR_BYTES ? combined : Buffer.from(combined).subarray(bytes - MAX_STDERR_BYTES).toString("utf8");
}
