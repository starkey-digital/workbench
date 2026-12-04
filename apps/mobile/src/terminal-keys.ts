/** Keys an Android soft keyboard lacks, for the row under the terminal; they work with it closed
 * (the Ctrl latch needs the keyboard for its letter). */
export const TERMINAL_KEYS: { label: string; seq: string; name?: string }[] = [
	{ label: 'Esc', seq: '\x1b', name: 'Escape' },
	{ label: 'Tab', seq: '\t' },
	{ label: '⇧Tab', seq: '\x1b[Z', name: 'Shift Tab' },
	{ label: '^C', seq: '\x03', name: 'Control C' },
	{ label: '^D', seq: '\x04', name: 'Control D' },
	{ label: '↑', seq: '\x1b[A', name: 'Up' },
	{ label: '↓', seq: '\x1b[B', name: 'Down' },
	{ label: '←', seq: '\x1b[D', name: 'Left' },
	{ label: '→', seq: '\x1b[C', name: 'Right' },
	{ label: 'PgUp', seq: '\x1b[5~', name: 'Page up' },
	{ label: 'PgDn', seq: '\x1b[6~', name: 'Page down' },
	{ label: '⏎', seq: '\r', name: 'Enter' }
];

/** Whether terminal input is one typed printable character, the only thing Ctrl applies to. */
export const ctrlApplies = (data: string): boolean =>
	data.length === 1 && data.charCodeAt(0) >= 0x20 && data.charCodeAt(0) < 0x7f;

/** The next typed character with Ctrl held: an ASCII letter (or @ [ \ ] ^ _) becomes its control code. */
export function withCtrl(data: string): string {
	if (data === ' ') return '\x00';
	if (data === '?') return '\x7f';
	if (!ctrlApplies(data)) return data;
	let code = data.charCodeAt(0);
	if (code >= 0x61 && code <= 0x7a) code -= 0x20;
	return code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : data;
}
