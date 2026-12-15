import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileContent } from '@workbench/types';
import type { FilesApi } from './files-api';
import { FileDoc, linkedPath, OpenFiles, relativeTo, splitLine } from './open-files.svelte';

const target = { projectPath: '/repo' };

/** A host with one file whose disk text the test changes. */
function fakeHost(initial = 'one\n') {
	const disk = { text: initial as string | null, n: 0 };
	const version = () => `v${disk.n}`;
	const api: FilesApi = {
		list: vi.fn(),
		search: vi.fn(),
		all: vi.fn(),
		read: vi.fn(async (): Promise<FileContent> => {
			if (disk.text === null) throw new Error("can't open a.ts");
			return { content: disk.text, reason: null, version: version(), size: disk.text.length };
		}),
		write: vi.fn(async (_t, _p, content: string, base: string | null) => {
			const current = disk.text === null ? null : version();
			if (base !== current) throw Object.assign(new Error('changed on disk'), { status: 409 });
			disk.text = content;
			disk.n++;
			return { version: version() };
		})
	};
	const changeOnDisk = (text: string) => {
		disk.text = text;
		disk.n++;
	};
	return { api, disk, changeOnDisk };
}

describe('paths', () => {
	it("resolves a link in a file from that file's folder", () => {
		expect(linkedPath('docs/CHAT.md', 'MOBILE.md')).toBe('docs/MOBILE.md');
		expect(linkedPath('docs/CHAT.md', '../apps/server/CLAUDE.md')).toBe('apps/server/CLAUDE.md');
		expect(linkedPath('README.md', './docs/a.md')).toBe('docs/a.md');
		expect(linkedPath('README.md', '../outside.md')).toBeNull();
		expect(linkedPath('docs/a.md', '/abs/b.md')).toBe('/abs/b.md');
	});

	it('makes chat paths relative to the folder', () => {
		expect(relativeTo(target, 'src/a.ts')).toBe('src/a.ts');
		expect(relativeTo(target, './src/a.ts')).toBe('src/a.ts');
		expect(relativeTo(target, '/repo/src/a.ts')).toBe('src/a.ts');
		expect(relativeTo({ projectPath: '/repo', worktreePath: '/wt' }, '/wt/b.ts')).toBe('b.ts');
		expect(relativeTo(target, '/elsewhere/a.ts')).toBeNull();
		expect(relativeTo(target, '/repository/a.ts')).toBeNull();
		expect(relativeTo(target, '../a.ts')).toBeNull();
	});

	it('splits a line off a reference', () => {
		expect(splitLine('src/a.ts:12')).toEqual({ path: 'src/a.ts', line: 12 });
		expect(splitLine('src/a.ts:12:4')).toEqual({ path: 'src/a.ts', line: 12 });
		expect(splitLine('src/a.ts')).toEqual({ path: 'src/a.ts' });
	});
});

describe('FileDoc', () => {
	it('saves edits over the version it read', async () => {
		const { api, disk } = fakeHost();
		const doc = new FileDoc(api, target, 'a.ts');
		await doc.load();
		expect(doc.state).toBe('ready');
		expect(doc.dirty).toBe(false);

		doc.text = 'two\n';
		expect(doc.dirty).toBe(true);
		expect(await doc.save()).toBe(true);

		expect(disk.text).toBe('two\n');
		expect(doc.dirty).toBe(false);
	});

	it('takes a change on disk while unedited, and holds a conflict while edited', async () => {
		const { api, disk, changeOnDisk } = fakeHost();
		const doc = new FileDoc(api, target, 'a.ts');
		await doc.load();

		changeOnDisk('agent wrote this\n');
		await doc.refresh();
		expect(doc.text).toBe('agent wrote this\n');
		expect(doc.revision).toBe(2);

		doc.text = 'mine\n';
		changeOnDisk('agent again\n');
		await doc.refresh();
		expect(doc.conflict).toBe(true);
		expect(doc.text).toBe('mine\n');

		// A save names the old version: refused, nothing lost on disk.
		expect(await doc.save()).toBe(false);
		expect(disk.text).toBe('agent again\n');

		expect(await doc.overwrite()).toBe(true);
		expect(disk.text).toBe('mine\n');
		expect(doc.conflict).toBe(false);
	});

	it('finds the conflict at save when nothing refreshed it', async () => {
		const { api, disk, changeOnDisk } = fakeHost();
		const doc = new FileDoc(api, target, 'a.ts');
		await doc.load();
		doc.text = 'mine\n';
		changeOnDisk('theirs\n');

		expect(await doc.save()).toBe(false);
		expect(doc.conflict).toBe(true);
		await doc.load();
		expect(doc.text).toBe('theirs\n');
		expect(doc.dirty).toBe(false);
		expect(disk.text).toBe('theirs\n');
	});

	it('saves a file deleted on disk as a new one when overwriting', async () => {
		const { api, disk } = fakeHost();
		const doc = new FileDoc(api, target, 'a.ts');
		await doc.load();
		doc.text = 'keep me\n';
		disk.text = null;

		expect(await doc.overwrite()).toBe(true);
		expect(disk.text).toBe('keep me\n');
	});

	it('says why a file cannot show', async () => {
		const { api } = fakeHost();
		vi.mocked(api.read).mockResolvedValueOnce({
			content: null,
			reason: 'binary',
			version: 'v',
			size: 4
		});
		const doc = new FileDoc(api, target, 'img.png');
		await doc.load();
		expect(doc.state).toBe('binary');
		expect(await doc.save()).toBe(false);
	});
});

describe('OpenFiles', () => {
	beforeEach(() => {
		const store: Record<string, string> = {};
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store[k] ?? null,
			setItem: (k: string, v: string) => (store[k] = v)
		});
	});

	it('keeps a line jump pending until the editor goes there, once per ask', () => {
		const { api } = fakeHost();
		const doc = new OpenFiles(api, target).open('README.md', 42);
		expect(doc.jumpPending).toBe(true);
		doc.jumped = doc.jump!.seq;
		expect(doc.jumpPending).toBe(false);
		doc.goTo(42);
		expect(doc.jumpPending).toBe(true);
	});

	it('opens tabs once, reveals a line, and shows a neighbour on close', () => {
		const { api } = fakeHost();
		const files = new OpenFiles(api, target);
		files.open('a.ts');
		const b = files.open('b.ts', 7);
		files.open('a.ts');

		expect(files.docs.map((d) => d.path)).toEqual(['a.ts', 'b.ts']);
		expect(b.jump?.line).toBe(7);
		expect(files.activePath).toBe('a.ts');

		files.close('a.ts');
		expect(files.activePath).toBe('b.ts');
		files.close('b.ts');
		expect(files.active).toBeNull();
	});

	it('keeps its tabs across a reload, loading each when it shows', () => {
		const { api } = fakeHost();
		const first = new OpenFiles(api, target, 'k');
		first.open('a.ts');
		first.open('b.ts');
		first.activate('a.ts');
		vi.mocked(api.read).mockClear();

		const again = new OpenFiles(api, target, 'k');
		expect(again.docs.map((d) => d.path)).toEqual(['a.ts', 'b.ts']);
		expect(again.activePath).toBe('a.ts');
		expect(api.read).not.toHaveBeenCalled();
		again.active?.ensureLoaded();
		expect(api.read).toHaveBeenCalledTimes(1);
	});
});
