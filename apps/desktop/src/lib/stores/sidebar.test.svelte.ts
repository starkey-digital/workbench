import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SidebarStore } from './sidebar.svelte';

const mockStoreGet = vi.fn();
const mockStoreSet = vi.fn();
const mockStoreSave = vi.fn();
vi.mock('@tauri-apps/plugin-store', () => ({
	load: vi.fn(async () => ({
		get: mockStoreGet,
		set: mockStoreSet,
		save: mockStoreSave
	}))
}));

describe('SidebarStore', () => {
	let store: SidebarStore;

	beforeEach(() => {
		vi.clearAllMocks();
		store = new SidebarStore();
	});

	it('toggles open and persists it', async () => {
		expect(store.open).toBe(false);

		await store.toggle();
		expect(store.open).toBe(true);
		expect(mockStoreSet).toHaveBeenLastCalledWith('githubSidebarOpen', true);

		await store.toggle();
		expect(store.open).toBe(false);
		expect(mockStoreSet).toHaveBeenLastCalledWith('githubSidebarOpen', false);
	});

	it('loads persisted state', async () => {
		mockStoreGet.mockResolvedValueOnce(true);

		await store.init();

		expect(store.open).toBe(true);
	});

	it('ignores non-boolean persisted value', async () => {
		mockStoreGet.mockResolvedValueOnce('not-a-boolean');

		await store.init();

		expect(store.open).toBe(false);
	});

	it('handles load failure gracefully', async () => {
		mockStoreGet.mockRejectedValueOnce(new Error('no file'));

		await store.init();

		expect(store.open).toBe(false);
	});
});
