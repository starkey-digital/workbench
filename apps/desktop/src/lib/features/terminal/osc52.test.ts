import { describe, expect, it } from 'vitest';
import { parseOsc52Copy } from './osc52';

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

describe('parseOsc52Copy', () => {
	it('decodes a clipboard copy, UTF-8 included', () => {
		expect(parseOsc52Copy(`c;${b64('héllo ✻')}`)).toBe('héllo ✻');
	});

	it("takes tmux's empty selection and combined selections as the clipboard", () => {
		expect(parseOsc52Copy(`;${b64('a')}`)).toBe('a');
		expect(parseOsc52Copy(`pc;${b64('a')}`)).toBe('a');
	});

	it('ignores reads, other selections, and empty or invalid payloads', () => {
		expect(parseOsc52Copy('c;?')).toBeNull();
		expect(parseOsc52Copy(`p;${b64('a')}`)).toBeNull();
		expect(parseOsc52Copy('c;')).toBeNull();
		expect(parseOsc52Copy('c;not base64!')).toBeNull();
		expect(parseOsc52Copy('c')).toBeNull();
	});
});
