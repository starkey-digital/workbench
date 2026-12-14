import { describe, expect, it, vi } from 'vitest';
import type { FilesApi } from '@workbench/files-ui';
import { MobileFiles } from './mobile-files.svelte.ts';

const api = {
	read: vi.fn(async () => ({ content: 'x', version: 'v1', size: 1 }))
} as unknown as FilesApi;

describe('MobileFiles', () => {
	it('opens files inside the folder, and steps back file, ask, close', async () => {
		const screen = new MobileFiles(api, { projectPath: '/repo' }, 'repo');
		expect(screen.open('/other/a.ts')).toBe(false);
		expect(screen.open('/repo/src/a.ts', 4)).toBe(true);
		expect(screen.view).toBe('file');
		const doc = screen.files.active!;
		await vi.waitFor(() => expect(doc.state).toBe('ready'));
		doc.text = 'edited';

		expect(screen.back()).toBe(true);
		expect(screen.view).toBe('tree');
		expect(screen.back()).toBe(true);
		expect(screen.confirmingClose).toBe(true);
		expect(screen.back()).toBe(false);
	});

	it('closes from the tree at once with nothing unsaved', () => {
		const screen = new MobileFiles(api, { projectPath: '/repo' }, 'repo');
		expect(screen.back()).toBe(false);
	});
});
