import type { ITerminalOptions } from '@xterm/xterm';
import { TERMINAL_OPTIONS, TERMINAL_PALETTES, type Theme } from '@workbench/chat-ui';

export const terminalOptions: ITerminalOptions = {
	...TERMINAL_OPTIONS,
	allowTransparency: false,
	convertEol: false,
	lineHeight: 1.0,
	scrollback: 5000,
	// Pixel/cell size reports (image viewers). TerminalPane drops those answering
	// replayed history; mobile doesn't, so it keeps them off.
	windowOptions: { getWinSizePixels: true, getCellSizePixels: true, getWinSizeChars: true }
};

export function searchDecorations(theme: Theme) {
	const { yellow, cursor } = TERMINAL_PALETTES[theme];
	return {
		matchBackground: yellow + '33',
		matchBorder: yellow + '66',
		matchOverviewRuler: yellow,
		activeMatchBackground: cursor + '44',
		activeMatchBorder: cursor,
		activeMatchColorOverviewRuler: cursor
	};
}
