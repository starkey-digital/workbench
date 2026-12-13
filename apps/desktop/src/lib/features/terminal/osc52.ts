/**
 * The text an OSC 52 sequence (`ESC ] 52 ; <selection> ; <base64> BEL`) asks to
 * copy, or null for anything not to act on: a read request (`?`), another
 * selection than the clipboard, or an empty or invalid payload (which would
 * clear the clipboard). Reads are never answered, so terminal output can't
 * learn the clipboard or send a reply into the running program.
 */
export function parseOsc52Copy(data: string): string | null {
	const split = data.indexOf(';');
	if (split < 0) return null;
	const selection = data.slice(0, split);
	const payload = data.slice(split + 1);
	// tmux's copy mode sends an empty selection, meaning the clipboard.
	if (selection !== '' && !selection.includes('c')) return null;
	if (payload === '' || payload === '?') return null;
	try {
		const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
		return new TextDecoder().decode(bytes) || null;
	} catch {
		return null;
	}
}
