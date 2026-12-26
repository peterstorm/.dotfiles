import { describe, expect, it } from "bun:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { Menu } from "./backends-screen";
import { chooseInDialog } from "./menu-dialog";

const [UP, DOWN, ENTER, ESCAPE] = ["\x1b[A", "\x1b[B", "\r", "\x1b"];
const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
const menuOf = (over: Partial<Menu<string>> = {}): Menu<string> => ({
	title: "Pick", selected: 0, isSearched: false,
	items: [
		{ label: "local first", description: "then the ones below", value: "local" },
		{ label: "claude first", description: "cannot do this yet", value: null },
		{ label: "gemini first", description: "", value: "gemini" },
	],
	...over,
});

/** Shows `menu`, presses `keys`, and gives the answer with the last picture before each key. */
async function press(menu: Menu<string>, keys: readonly string[], width = 80) {
	const frames: string[] = [];
	const custom = (factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => Component) => new Promise((resolve) => {
		let isDone = false;
		const component = factory({ requestRender: () => {} }, theme, getKeybindings(), (value) => { isDone = true; resolve(value); });
		for (const key of keys) {
			const lines = component.render(width);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			frames.push(lines.join("\n"));
			if (!isDone) component.handleInput?.(key);
		}
		frames.push(component.render(width).join("\n"));
		if (!isDone) resolve("still open");
	});
	const answer = await chooseInDialog({ custom } as unknown as ExtensionContext["ui"], menu);
	return { answer, frames };
}

describe("a menu", () => {
	it("starts on the selected item and answers with the one chosen", async () => {
		expect((await press(menuOf(), [ENTER])).answer).toBe("local");
		expect((await press(menuOf({ selected: 2 }), [ENTER])).answer).toBe("gemini");
		expect((await press(menuOf(), [UP, ENTER])).answer).toBe("gemini");
		const { frames } = await press(menuOf(), [ENTER]);
		expect(frames[0]).toContain("→ local first");
		expect(frames[0]).toContain("enter choose • esc back");
	});

	it("stays open on an item that cannot be chosen, and closes without an answer on escape", async () => {
		const { answer, frames } = await press(menuOf(), [DOWN, ENTER, DOWN, ENTER]);
		expect(frames[2]).toContain("→ claude first");
		expect(answer).toBe("gemini");
		expect((await press(menuOf(), [DOWN, ESCAPE])).answer).toBeUndefined();
	});

	it("searches a long one as the user types", async () => {
		const items = Array.from({ length: 60 }, (_, index) => ({ label: `provider/model-${index}`, description: "", value: `m${index}` }));
		const { answer, frames } = await press(menuOf({ items, isSearched: true }), ["4", "2", ENTER], 40);
		expect(frames[2]).toContain("provider/model-42");
		expect(frames[2]).not.toContain("provider/model-41");
		expect(answer).toBe("m42");
		expect((await press(menuOf({ items, isSearched: true }), ["z", "z"])).frames[2]).toContain("Nothing matches");
	});
});
