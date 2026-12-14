import { describe, expect, it, vi } from 'vitest';
import type { FilesApi } from './files-api';
import { FileTreeState, fuzzyFilter } from './file-tree.svelte';

describe('fuzzyFilter', () => {
	const files = ['src/lib/editor.ts', 'src/main.ts', 'docs/EDITING.md', 'src/lib/edit-helpers.ts'];

	it('puts file-name matches first, then tighter ones', () => {
		expect(fuzzyFilter(files, 'editor')).toEqual(['src/lib/editor.ts']);
		expect(fuzzyFilter(files, 'edit')).toEqual([
			'docs/EDITING.md',
			'src/lib/editor.ts',
			'src/lib/edit-helpers.ts'
		]);
		expect(fuzzyFilter(files, 'mts')).toEqual(['src/main.ts']);
		expect(fuzzyFilter(files, 'zzz')).toEqual([]);
		expect(fuzzyFilter(files, '', 2)).toEqual(files.slice(0, 2));
	});
});

describe('FileTreeState', () => {
	it('reads a folder once, on first open, and re-reads open ones on refresh', async () => {
		const list = vi.fn(async (_t: unknown, dir: string) => [
			{ name: `${dir}x`, path: `${dir}/x`, dir: false, ignored: false }
		]);
		const tree = new FileTreeState({ list } as unknown as FilesApi, { projectPath: '/r' });

		await tree.toggle('src');
		await tree.toggle('src');
		await tree.toggle('src');
		expect(list).toHaveBeenCalledTimes(1);
		expect(tree.expanded.has('src')).toBe(true);

		await tree.refresh();
		expect(list.mock.calls.map((c) => c[1]).sort()).toEqual(['', 'src', 'src']);

		await tree.reveal('a/b/c.ts');
		expect([...tree.expanded].sort()).toEqual(['a', 'a/b', 'src']);
	});
});
