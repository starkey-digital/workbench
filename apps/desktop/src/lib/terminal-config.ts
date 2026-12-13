import type { ITerminalOptions } from '@xterm/xterm';
import { TERMINAL_OPTIONS, TERMINAL_PALETTES, type Theme } from '@workbench/chat-ui';

export const terminalOptions: ITerminalOptions = {
	...TERMINAL_OPTIONS,
	allowTransparency: false,
	convertEol: false,
	lineHeight: 1.0,
	scrollback: 5000,
	// Desktop only: TerminalPane drops xterm's replies while history replays, so an
	// old size query can't answer into the live program; mobile doesn't yet.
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
