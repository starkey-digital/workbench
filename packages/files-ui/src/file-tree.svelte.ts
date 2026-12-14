import { SvelteSet } from 'svelte/reactivity';
import type { FileEntry, FileTarget } from '@workbench/types';
import type { FilesApi } from './files-api';

/** A folder's tree, each folder read when it first opens. */
export class FileTreeState {
	/** Each read folder's entries, by its path (`''`: the root). */
	children = $state<Record<string, FileEntry[]>>({});
	readonly expanded = new SvelteSet<string>();
	error = $state<string | null>(null);
	private readonly api: FilesApi;
	private readonly target: FileTarget;

	constructor(api: FilesApi, target: FileTarget) {
		this.api = api;
		this.target = target;
	}

	async load(dir = ''): Promise<void> {
		try {
			this.children[dir] = await this.api.list(this.target, dir);
			this.error = null;
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
		}
	}

	async toggle(dir: string): Promise<void> {
		if (this.expanded.delete(dir)) return;
		this.expanded.add(dir);
		if (!this.children[dir]) await this.load(dir);
	}

	/** Re-read the root and every open folder (files come and go under agents). */
	async refresh(): Promise<void> {
		await Promise.all(['', ...this.expanded].map((dir) => this.load(dir)));
	}

	/** Open the folders down to `path`, e.g. to show the file being edited. */
	async reveal(path: string): Promise<void> {
		const parts = path.split('/').slice(0, -1);
		for (let i = 1; i <= parts.length; i++) {
			const dir = parts.slice(0, i).join('/');
			this.expanded.add(dir);
			if (!this.children[dir]) await this.load(dir);
		}
	}
}

/**
 * Files whose path holds `query`'s characters in order, best first: a match in
 * the file name, then a tighter one, then a shorter path.
 */
export function fuzzyFilter(files: string[], query: string, limit = 50): string[] {
	const q = query.toLowerCase().replace(/\s+/g, '');
	if (!q) return files.slice(0, limit);
	const scored: { file: string; score: number }[] = [];
	for (const file of files) {
		const score = fuzzyScore(file, q);
		if (score !== null) scored.push({ file, score });
	}
	scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length);
	return scored.slice(0, limit).map((s) => s.file);
}

/** Lower is better; `null`: not every character is there in order. */
function fuzzyScore(file: string, q: string): number | null {
	const lower = file.toLowerCase();
	const nameStart = lower.lastIndexOf('/') + 1;
	let at = -1;
	let first = -1;
	let gaps = 0;
	for (const ch of q) {
		const next = lower.indexOf(ch, at + 1);
		if (next < 0) return null;
		if (first < 0) first = next;
		if (at >= 0) gaps += next - at - 1;
		at = next;
	}
	const inName = lower.slice(nameStart).includes(q) ? 0 : first >= nameStart ? 50 : 100;
	return inName + gaps;
}
