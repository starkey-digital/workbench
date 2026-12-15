import type { FileTarget } from '@workbench/types';
import type { FilesApi } from './files-api';

export type DocState = 'idle' | 'loading' | 'ready' | 'binary' | 'tooLarge' | 'error';

/** The folder a target's relative paths start from. */
export function rootOf(target: FileTarget): string {
	return target.worktreePath ?? target.projectPath;
}

/**
 * `path` relative to the target's folder: a relative one as it is (minus `./`),
 * an absolute one inside the folder with the folder cut off; `null` outside it.
 */
export function relativeTo(target: FileTarget, path: string): string | null {
	const root = rootOf(target).replace(/\/+$/, '');
	let rel = path;
	if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) {
		const norm = path.replaceAll('\\', '/');
		const base = root.replaceAll('\\', '/');
		if (!norm.startsWith(`${base}/`)) return null;
		rel = norm.slice(base.length + 1);
	}
	rel = rel.replace(/^(\.\/)+/, '');
	return rel && !rel.split('/').includes('..') ? rel : null;
}

/**
 * A link written in the file `from` (both relative to the folder), as a path
 * relative to the folder; absolute links as they are, `null` above the folder.
 */
export function linkedPath(from: string, link: string): string | null {
	if (link.startsWith('/') || /^[A-Za-z]:[\\/]/.test(link)) return link;
	const parts = from.split('/').slice(0, -1);
	for (const part of link.split('/')) {
		if (part === '..') {
			if (parts.pop() === undefined) return null;
		} else if (part && part !== '.') parts.push(part);
	}
	return parts.join('/') || null;
}

/** `path:12` or `path:12:3` (a chat's way of naming a place in a file). */
export function splitLine(ref: string): { path: string; line?: number } {
	const m = /^(.*?):(\d+)(?::\d+)?$/.exec(ref);
	return m ? { path: m[1], line: Number(m[2]) } : { path: ref };
}

/** One open file: its text on disk, the editor's text, and the version a save names. */
export class FileDoc {
	readonly path: string;
	state = $state<DocState>('idle');
	error = $state<string | null>(null);
	/** The text on disk, as last read or saved. */
	saved = $state.raw('');
	/** The editor's text. */
	text = $state.raw('');
	/** The file changed on disk since it was read: a save now would overwrite that. */
	conflict = $state(false);
	saving = $state(false);
	/** Bumped when `text` is replaced from disk, so the editor shows the new text. */
	revision = $state(0);
	/** The last line asked for (1-based); `seq` tells a repeat ask from the one shown. */
	jump = $state.raw<{ line: number; seq: number } | null>(null);
	/** The `seq` the editor last went to; not reactive, so going there changes no view. */
	jumped = 0;
	readonly dirty = $derived(this.state === 'ready' && this.text !== this.saved);
	/** The editor's own state (undo history, selection) while another file shows. */
	editorState: unknown = undefined;
	/** The version the text on disk was read or saved as. */
	private version: string | null = null;
	private readonly api: FilesApi;
	private readonly target: FileTarget;

	constructor(api: FilesApi, target: FileTarget, path: string) {
		this.api = api;
		this.target = target;
		this.path = path;
	}

	/** Read it (dropping any edits). */
	async load(): Promise<void> {
		this.state = this.state === 'ready' ? 'ready' : 'loading';
		try {
			const file = await this.api.read(this.target, this.path);
			this.version = file.version;
			this.conflict = false;
			this.error = null;
			if (file.content === null) {
				this.state = file.reason === 'tooLarge' ? 'tooLarge' : 'binary';
				return;
			}
			this.replace(file.content);
			this.state = 'ready';
		} catch (e) {
			this.error = message(e);
			if (this.state !== 'ready') this.state = 'error';
		}
	}

	/** A line was asked for that the editor hasn't gone to yet. */
	get jumpPending(): boolean {
		return !!this.jump && this.jump.seq !== this.jumped;
	}

	/** Show it at `line` (the editor goes there once it has the text). */
	goTo(line: number): void {
		this.jump = { line, seq: (this.jump?.seq ?? 0) + 1 };
	}

	/** Load it the first time it shows. */
	ensureLoaded(): void {
		if (this.state === 'idle') void this.load();
	}

	/**
	 * Follow the file on disk: unedited, it takes the new text; edited, a
	 * change on disk is a conflict the person settles (reload or overwrite).
	 */
	async refresh(): Promise<void> {
		if (this.state !== 'ready' || this.saving) return;
		try {
			const file = await this.api.read(this.target, this.path);
			if (file.version === this.version || this.saving) return;
			if (this.dirty || file.content === null) {
				this.conflict = true;
				return;
			}
			this.version = file.version;
			this.replace(file.content);
		} catch {
			// Gone or unreachable: a save reports it.
		}
	}

	/** Save the editor's text over what was read; a change on disk since is a conflict. */
	async save(): Promise<boolean> {
		if (this.state !== 'ready' || this.saving || (!this.dirty && !this.conflict)) return false;
		return this.write(this.version);
	}

	/** Save over whatever is on disk now. */
	async overwrite(): Promise<boolean> {
		if (this.state !== 'ready' || this.saving) return false;
		try {
			const current = await this.api.read(this.target, this.path);
			return this.write(current.version);
		} catch (e) {
			// Deleted on disk: save it as a new file.
			if (isNotFound(e)) return this.write(null);
			this.error = message(e);
			return false;
		}
	}

	private async write(version: string | null): Promise<boolean> {
		const text = this.text;
		this.saving = true;
		try {
			const saved = await this.api.write(this.target, this.path, text, version);
			this.version = saved.version;
			this.saved = text;
			this.conflict = false;
			this.error = null;
			return true;
		} catch (e) {
			if ((e as { status?: number }).status === 409) this.conflict = true;
			else this.error = message(e);
			return false;
		} finally {
			this.saving = false;
		}
	}

	private replace(content: string): void {
		this.saved = content;
		this.text = content;
		this.revision++;
	}
}

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function isNotFound(e: unknown): boolean {
	return /can't (open|read)|No such file/i.test(message(e));
}

interface Saved {
	paths: string[];
	active: string | null;
}

/** The files open on one folder, as tabs; their paths outlive a reload when `storageKey` is given. */
export class OpenFiles {
	docs = $state<FileDoc[]>([]);
	activePath = $state<string | null>(null);
	readonly active = $derived(this.docs.find((d) => d.path === this.activePath) ?? null);
	readonly dirty = $derived(this.docs.some((d) => d.dirty));
	readonly target: FileTarget;
	private readonly api: FilesApi;
	private readonly storageKey?: string;

	constructor(api: FilesApi, target: FileTarget, storageKey?: string) {
		this.api = api;
		this.target = target;
		this.storageKey = storageKey;
		const saved = this.restore();
		this.docs = saved.paths.map((p) => new FileDoc(api, target, p));
		this.activePath = saved.active;
	}

	/** Show `path` (a path relative to the folder), at `line` when given. */
	open(path: string, line?: number): FileDoc {
		let doc = this.docs.find((d) => d.path === path);
		if (!doc) {
			doc = new FileDoc(this.api, this.target, path);
			this.docs.push(doc);
		}
		if (line) doc.goTo(line);
		this.activePath = path;
		doc.ensureLoaded();
		this.persist();
		return doc;
	}

	activate(path: string): void {
		const doc = this.docs.find((d) => d.path === path);
		if (!doc) return;
		this.activePath = path;
		doc.ensureLoaded();
		this.persist();
	}

	/** Its tab goes (edits too: the caller asks first); its neighbour shows. */
	close(path: string): void {
		const i = this.docs.findIndex((d) => d.path === path);
		if (i < 0) return;
		this.docs.splice(i, 1);
		if (this.activePath === path) {
			this.activePath = (this.docs[i] ?? this.docs[i - 1])?.path ?? null;
			this.active?.ensureLoaded();
		}
		this.persist();
	}

	private restore(): Saved {
		if (!this.storageKey) return { paths: [], active: null };
		try {
			const raw = JSON.parse(localStorage.getItem(this.storageKey) ?? 'null') as Saved | null;
			if (!raw || !Array.isArray(raw.paths)) return { paths: [], active: null };
			const paths = raw.paths.filter((p): p is string => typeof p === 'string');
			return { paths, active: paths.includes(raw.active ?? '') ? raw.active : (paths[0] ?? null) };
		} catch {
			return { paths: [], active: null };
		}
	}

	private persist(): void {
		if (!this.storageKey) return;
		try {
			const saved: Saved = { paths: this.docs.map((d) => d.path), active: this.activePath };
			localStorage.setItem(this.storageKey, JSON.stringify(saved));
		} catch {
			// Blocked storage: the tabs last this session only.
		}
	}
}
