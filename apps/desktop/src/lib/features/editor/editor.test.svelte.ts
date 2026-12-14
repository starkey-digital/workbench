import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorStore } from './editor.svelte';

const read = vi.fn();
vi.stubGlobal('fetch', async (url: string) => {
	read(url);
	return new Response(JSON.stringify({ content: 'x', version: 'v1', size: 1 }), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
});

const store: Record<string, string> = {};
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store[k] ?? null,
	setItem: (k: string, v: string) => (store[k] = v)
});

const ws = (activeTerminalTabId = 't1') => ({
	id: 'w1',
	projectPath: '/repo',
	worktreePath: undefined,
	activeTerminalTabId
});

describe('EditorStore', () => {
	let editor: EditorStore;
	beforeEach(() => {
		for (const k of Object.keys(store)) delete store[k];
		editor = new EditorStore(async () => ({ baseUrl: 'http://x' }), 'test.editor');
	});

	it('opens a file inside the folder over the terminal tab shown, and not one outside', () => {
		expect(editor.open(ws(), '/repo/src/a.ts', 3)).toBe(true);
		expect(editor.filesFor(ws()).active?.path).toBe('src/a.ts');
		expect(editor.isShown(ws())).toBe(true);
		expect(editor.open(ws(), '/elsewhere/b.ts')).toBe(false);
		expect(editor.filesFor(ws()).docs).toHaveLength(1);
	});

	it('uncovers the terminals when another tab becomes active or on hide', () => {
		editor.open(ws(), 'a.ts');
		expect(editor.isShown(ws('t2'))).toBe(false);
		editor.activate(ws('t2'), 'a.ts');
		expect(editor.isShown(ws('t2'))).toBe(true);
		editor.hide('w1');
		expect(editor.isShown(ws('t2'))).toBe(false);
	});

	it('asks before closing a file with unsaved edits', async () => {
		editor.open(ws(), 'a.ts');
		const doc = editor.filesFor(ws()).active!;
		await vi.waitFor(() => expect(doc.state).toBe('ready'));
		doc.text = 'edited';

		editor.close(ws(), 'a.ts');
		expect(editor.closing.open).toBe(true);
		expect(editor.filesFor(ws()).docs).toHaveLength(1);

		editor.discardAndClose();
		await vi.waitFor(() => expect(editor.filesFor(ws()).docs).toHaveLength(0));
		expect(editor.isShown(ws())).toBe(false);
	});
});
