import { describe, expect, it, vi } from 'vitest';
import { ChatChanges } from './chat-changes.svelte.ts';

const DIFF = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y';

describe('ChatChanges', () => {
	it('shows the latest turn unless given a message', async () => {
		const load = vi.fn(async () => DIFF);
		const changes = new ChatChanges(load, () => 'm2');
		await changes.show('turn');
		expect(load).toHaveBeenLastCalledWith('turn', 'm2');
		expect(changes.files.map((f) => f.path)).toEqual(['a']);
		await changes.show('turn', 'm1');
		expect(load).toHaveBeenLastCalledWith('turn', 'm1');
		await changes.show('branch');
		expect(load).toHaveBeenLastCalledWith('branch', undefined);
		expect(changes.messageId).toBe('m1');
	});

	it('keeps the newest pick when replies arrive out of order', async () => {
		let release!: (text: string) => void;
		const slow = new Promise<string>((r) => (release = r));
		const load = vi.fn((scope: string) => (scope === 'turn' ? slow : Promise.resolve('fast')));
		const changes = new ChatChanges(load, () => 'm1');
		const first = changes.show('turn');
		await changes.show('uncommitted');
		release('stale');
		await first;
		expect(changes.text).toBe('fast');
		expect(changes.loading).toBe(false);
	});

	it('says so when there is no turn, and shows load errors', async () => {
		const changes = new ChatChanges(
			() => Promise.reject(new Error('not a git repository')),
			() => null
		);
		await changes.show('turn');
		expect(changes.error).toBe('No messages yet.');
		await changes.show('uncommitted');
		expect(changes.error).toBe('not a git repository');
	});
});

describe('ChatChanges notes', () => {
	it('closes the open note box when the diff is replaced or the panel closes', async () => {
		const changes = new ChatChanges(
			async () => '',
			() => 'm1'
		);
		changes.comments.pick('a.ts', 3);
		changes.comments.draft = 'half typed';
		await changes.show('branch');
		expect(changes.comments.selection).toBeNull();
		expect(changes.comments.draft).toBe('');
		changes.comments.pick('a.ts', 1);
		changes.close();
		expect(changes.comments.selection).toBeNull();
	});
});
