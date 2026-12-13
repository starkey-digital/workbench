import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	MAX_STASHED,
	PromptStash,
	STASH_KEY,
	parseStash,
	stashLabel
} from './prompt-stash.svelte.ts';

const draft = (text: string) => ({ text, images: [], files: [] });

describe('parseStash', () => {
	it('keeps only well-formed entries', () => {
		expect(parseStash(null)).toEqual([]);
		expect(parseStash('{oops')).toEqual([]);
		expect(parseStash('{}')).toEqual([]);
		expect(parseStash(JSON.stringify([{ ...draft('a'), at: 1 }, { text: 'b' }, null]))).toEqual([
			{ ...draft('a'), at: 1 }
		]);
	});
});

describe('stashLabel', () => {
	it('shows the first line, else what it attaches', () => {
		expect(stashLabel({ ...draft('\n  fix the build\nthen deploy'), at: 1 })).toBe('fix the build');
		const files = [{ mediaType: 'text/plain' as const, data: 'x', name: 'a.txt' }];
		expect(stashLabel({ text: '', images: [], files, at: 1 })).toBe('1 attachment');
	});
});

describe('PromptStash', () => {
	let store: Record<string, string>;
	let full = false;

	beforeEach(() => {
		store = {};
		full = false;
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store[k] ?? null,
			setItem: (k: string, v: string) => {
				if (full) throw new Error('QuotaExceededError');
				store[k] = v;
			}
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('saves newest first and gives entries back by index', () => {
		const stash = new PromptStash();
		expect(stash.push(draft('first'), 10)).toBeNull();
		expect(stash.push(draft('second'), 10)).toBeNull();
		expect(stash.entries.map((p) => p.text)).toEqual(['second', 'first']);
		expect(stash.entries[0].at).toBe(11);
		expect(new PromptStash().entries).toHaveLength(2);
		expect(stash.take(1)?.text).toBe('first');
		expect(parseStash(store[STASH_KEY]).map((p) => p.text)).toEqual(['second']);
		expect(stash.take(5)).toBeUndefined();
	});

	it("refuses what storage can't hold, keeping nothing half-saved", () => {
		const stash = new PromptStash();
		full = true;
		expect(stash.push(draft('big'))).toMatch(/too big/);
		expect(stash.entries).toEqual([]);
	});

	it('refuses past the cap instead of dropping an old prompt', () => {
		store[STASH_KEY] = JSON.stringify(
			Array.from({ length: MAX_STASHED }, (_, i) => ({ ...draft(`p${i}`), at: i }))
		);
		const stash = new PromptStash();
		expect(stash.push(draft('one more'))).toMatch(/holds 100/);
		expect(stash.entries).toHaveLength(MAX_STASHED);
	});
});
