import { describe, expect, it, vi } from 'vitest';
import type { SearchResult } from '@workbench/types';
import type { FilesApi } from './files-api';
import { FileSearchState } from './file-search.svelte';

const hit = (path: string, line: number) => ({ path, line, column: 1, text: 'x' });

describe('FileSearchState', () => {
	it('groups hits by file and keeps only the newest answer', async () => {
		let answer: (r: SearchResult) => void = () => {};
		const search = vi
			.fn()
			.mockImplementationOnce(() => new Promise<SearchResult>((r) => (answer = r)))
			.mockResolvedValueOnce({
				hits: [hit('a.ts', 1), hit('a.ts', 4), hit('b.ts', 2)],
				truncated: false
			});
		const state = new FileSearchState({ search } as unknown as FilesApi, { projectPath: '/r' });

		state.query = 'old';
		const first = state.run();
		state.query = 'new';
		await state.run();
		answer({ hits: [hit('stale.ts', 1)], truncated: false });
		await first;

		expect(state.groups.map((g) => [g.path, g.hits.length])).toEqual([
			['a.ts', 2],
			['b.ts', 1]
		]);
		expect(state.searching).toBe(false);
	});

	it('does not search for less than two characters', async () => {
		const search = vi.fn();
		const state = new FileSearchState({ search } as unknown as FilesApi, { projectPath: '/r' });
		state.query = ' a ';
		await state.run();
		expect(search).not.toHaveBeenCalled();
		expect(state.result).toBeNull();
	});
});
