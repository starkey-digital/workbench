/** The editor's files (`workbench_core::files`, the server's `/files/*` routes). */

/** A project folder, or one of its worktrees. */
export interface FileTarget {
	projectPath: string;
	worktreePath?: string;
}

export interface FileEntry {
	name: string;
	/** Relative to the project, `/`-separated. */
	path: string;
	dir: boolean;
	/** Excluded by `.gitignore`. */
	ignored: boolean;
}

export interface FileContent {
	/** Absent for a binary or too-large file; `reason` says which. */
	content: string | null;
	reason: 'binary' | 'tooLarge' | null;
	/** The base a save names. */
	version: string;
	size: number;
}

export interface SearchHit {
	path: string;
	line: number;
	column: number;
	text: string;
}

export interface SearchResult {
	hits: SearchHit[];
	/** More matched than the server sends. */
	truncated: boolean;
}
