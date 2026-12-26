/** Shows one menu of backends-screen.ts in Pi's terminal UI, with arrow keys, and typing to search a long one. */
import { DynamicBorder, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, fuzzyFilter, Input, SelectList, Text, type Component } from "@earendil-works/pi-tui";
import type { Menu } from "./backends-screen.js";

const MAX_VISIBLE = 14;
const MAX_LABEL_WIDTH = 44;

export async function chooseInDialog<T>(ui: ExtensionContext["ui"], menu: Menu<T>): Promise<T | undefined> {
	const chosen = await ui.custom<number | undefined>((tui, theme, keybindings, done) => {
		const items = menu.items.map(({ label, description, value }, index) => ({
			value: String(index),
			label: value === null ? theme.fg("dim", label) : label,
			description,
		}));
		const listOf = (query: string): SelectList => {
			const shown = query.trim() === "" ? items : fuzzyFilter(items, query, ({ label, description }) => `${label} ${description}`);
			const list = new SelectList(shown, MAX_VISIBLE, {
				selectedPrefix: (text) => theme.fg("accent", text),
				selectedText: (text) => theme.fg("accent", text),
				description: (text) => theme.fg("muted", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: () => theme.fg("warning", "  Nothing matches"),
			}, { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: MAX_LABEL_WIDTH });
			// One that cannot be chosen stays where it is, with its reason beside it.
			list.onSelect = ({ value }) => { if (menu.items[Number(value)]?.value !== null) done(Number(value)); };
			list.onCancel = () => done(undefined);
			return list;
		};
		const search = menu.isSearched ? new Input() : undefined;
		if (search) search.focused = true;
		let list = listOf("");
		list.setSelectedIndex(menu.selected);
		const border = (): Component => new DynamicBorder((text: string) => theme.fg("accent", text));
		const frame = (): Container => {
			const container = new Container();
			container.addChild(border());
			container.addChild(new Text(theme.fg("accent", theme.bold(menu.title)), 1, 0));
			if (search) container.addChild(search);
			container.addChild(list);
			container.addChild(new Text(theme.fg("dim", `${search ? "type to search • " : ""}↑↓ move • enter choose • esc back`), 1, 0));
			container.addChild(border());
			return container;
		};
		const isListKey = (data: string): boolean =>
			(["tui.select.up", "tui.select.down", "tui.select.pageUp", "tui.select.pageDown", "tui.select.confirm", "tui.select.cancel"] as const)
				.some((action) => keybindings.matches(data, action));
		return {
			capturesViewportInput: true,
			render: (width: number) => frame().render(width),
			invalidate: () => list.invalidate(),
			handleInput: (data: string) => {
				if (search === undefined || isListKey(data)) {
					list.handleInput(data);
				} else {
					search.handleInput(data);
					list = listOf(search.getValue());
				}
				tui.requestRender();
			},
		};
	});
	return chosen === undefined ? undefined : (menu.items[chosen]?.value ?? undefined);
}
