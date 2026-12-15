import { describe, expect, it, vi } from 'vitest';
import { chatAgent, paneView, switching, switchPaneView } from './pane-view.svelte';

describe('chatAgent / paneView', () => {
	it('lets a Codex pane chat always, a Claude one only once it has a session', () => {
		expect(chatAgent({ id: 'a', type: 'codex' })).toBe('codex');
		expect(chatAgent({ id: 'b', type: 'claude' })).toBeNull();
		expect(chatAgent({ id: 'c', type: 'claude', claudeSessionId: 's' })).toBe('claude');
		expect(chatAgent({ id: 'd', type: 'shell' })).toBeNull();
	});

	it('shows chat only when the pane can', () => {
		expect(paneView({ id: 'a', type: 'claude', view: 'chat' })).toBe('terminal');
		expect(paneView({ id: 'b', type: 'codex', view: 'chat' })).toBe('chat');
		expect(paneView({ id: 'c', type: 'codex' })).toBe('terminal');
	});
});

describe('switchPaneView', () => {
	it('runs one switch per pane at a time, and frees the pane when it fails', async () => {
		let finish!: () => void;
		const store = {
			setPaneView: vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
		};
		const first = switchPaneView(store, 'p', 'chat');
		expect(switching.get('p')).toBe('chat');
		expect(await switchPaneView(store, 'p', 'terminal')).toBe(false);
		finish();
		expect(await first).toBe(true);
		expect(switching.has('p')).toBe(false);

		store.setPaneView.mockRejectedValueOnce(new Error('nope'));
		await expect(switchPaneView(store, 'p', 'chat')).rejects.toThrow('nope');
		expect(switching.has('p')).toBe(false);
	});
});
