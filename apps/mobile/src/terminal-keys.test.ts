import { describe, expect, it } from 'vitest';
import { withCtrl } from './terminal-keys.ts';

describe('withCtrl', () => {
	it('turns letters of either case into control codes', () => {
		expect(withCtrl('c')).toBe('\x03');
		expect(withCtrl('C')).toBe('\x03');
		expect(withCtrl('r')).toBe('\x12');
		expect(withCtrl('[')).toBe('\x1b');
	});

	it('maps space and ? like a terminal does', () => {
		expect(withCtrl(' ')).toBe('\x00');
		expect(withCtrl('?')).toBe('\x7f');
	});

	it('leaves anything else alone', () => {
		expect(withCtrl('1')).toBe('1');
		expect(withCtrl('ab')).toBe('ab');
		expect(withCtrl('\x1b[A')).toBe('\x1b[A');
	});
});
