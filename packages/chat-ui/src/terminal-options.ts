/**
 * xterm options both apps share, as VS Code's integrated terminal sets them
 * (`xtermTerminal.ts`); a plain object so this package needs no xterm.
 * Each app also loads `@xterm/addon-unicode11` and sets
 * `terminal.unicode.activeVersion = '11'` (the unicode API is proposed, hence
 * `allowProposedApi`): xterm's default Unicode 6 widths draw emoji and many
 * symbols one cell wide where Claude Code and Codex count two, and the cursor drifts.
 */
export const TERMINAL_OPTIONS = {
	allowProposedApi: true,
	cursorBlink: true,
	/** Ambiguous-width glyphs (⏺ ✻ ●, Nerd Font icons) are scaled into their cell. */
	rescaleOverlappingGlyphs: true,
	/** `CSI 2J` pushes the screen into scrollback, as Terminal.app and iTerm do. */
	scrollOnEraseInDisplay: true,
	minimumContrastRatio: 4.5,
	windowOptions: { getWinSizePixels: true, getCellSizePixels: true, getWinSizeChars: true }
} as const;
