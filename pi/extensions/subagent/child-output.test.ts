import { describe, expect, it } from "bun:test";
import { appendStderr, lineReader } from "./child-output";

/** `bytes` cut at `cuts`, in any order and also outside it. */
const cutAt = (bytes: Buffer, cuts: readonly number[]): Buffer[] => {
	const places = [0, ...cuts.map((cut) => cut % (bytes.length + 1)).sort((left, right) => left - right), bytes.length];
	return places.slice(1).map((end, index) => bytes.subarray(places[index], end));
};

const readAll = (chunks: readonly Buffer[], maxBytes?: number) => {
	const reader = lineReader(maxBytes);
	const lines = chunks.flatMap((chunk) => reader.read(chunk).lines.map(String));
	return { lines, rest: reader.rest().toString() };
};

describe("lineReader", () => {
	it("reads the same lines however the bytes were cut, also in the middle of a character", () => {
		const text = "één\n\n🧵 twee\r\ndrie\nrest ✓";
		const bytes = Buffer.from(text);
		const whole = { lines: ["één", "", "🧵 twee\r", "drie"], rest: "rest ✓" };
		for (let first = 0; first <= bytes.length; first++) {
			for (let second = first; second <= bytes.length; second++) expect(readAll(cutAt(bytes, [first, second]))).toEqual(whole);
		}
		expect(readAll([...bytes].map((byte) => Buffer.from([byte])))).toEqual(whole);
	});

	it("tells of a line over the limit, whole or not, after the lines before it", () => {
		for (const text of ["ab\nabcd\nab\n", "ab\nabcd"]) {
			const { lines, isTooLong } = lineReader(3).read(Buffer.from(text));
			expect([lines.map(String), isTooLong]).toEqual([["ab"], true]);
		}
		expect(lineReader(3).read(Buffer.from("abc\nabc"))).toMatchObject({ isTooLong: false });
	});

	it("reads a line of many chunks without joining them again for each one", () => {
		const chunk = Buffer.alloc(64 * 1024, "x");
		const reader = lineReader();
		const startedAt = performance.now();
		for (let count = 0; count < 900; count++) expect(reader.read(chunk)).toEqual({ lines: [], isTooLong: false });
		expect(reader.read(Buffer.from("\n")).lines[0]?.length).toBe(900 * chunk.length);
		// Joining at every chunk would copy 26 GB.
		expect(performance.now() - startedAt).toBeLessThan(2_000);
	});
});

describe("appendStderr", () => {
	it("keeps the end, which names the error", () => {
		const kept = appendStderr("x".repeat(70_000), "\nError: no model");
		expect(Buffer.byteLength(kept)).toBe(64 * 1024);
		expect(kept.endsWith("\nError: no model")).toBe(true);
		expect(appendStderr("a", "b")).toBe("ab");
	});
});
