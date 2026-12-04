/** Keys an Android soft keyboard lacks, for the row under the terminal; they work with it closed. */
export const TERMINAL_KEYS: { label: string; seq: string; name?: string }[] = [
	{ label: 'Esc', seq: '\x1b', name: 'Escape' },
	{ label: 'Tab', seq: '\t' },
	{ label: '⇧Tab', seq: '\x1b[Z', name: 'Shift Tab' },
	{ label: '^C', seq: '\x03', name: 'Control C' },
	{ label: '↑', seq: '\x1b[A', name: 'Up' },
	{ label: '↓', seq: '\x1b[B', name: 'Down' },
	{ label: '←', seq: '\x1b[D', name: 'Left' },
	{ label: '→', seq: '\x1b[C', name: 'Right' },
	{ label: 'PgUp', seq: '\x1b[5~', name: 'Page up' },
	{ label: 'PgDn', seq: '\x1b[6~', name: 'Page down' },
	{ label: '⏎', seq: '\r', name: 'Enter' }
];

/** The next typed character with Ctrl held: a letter (or @ [ \ ] ^ _) becomes its control code. */
export function withCtrl(data: string): string {
	if (data === ' ') return '\x00';
	if (data === '?') return '\x7f';
	if (data.length !== 1) return data;
	const code = data.toUpperCase().charCodeAt(0);
	return code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : data;
}
