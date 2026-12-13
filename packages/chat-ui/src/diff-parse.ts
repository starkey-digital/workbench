export type DiffLineKind = 'add' | 'del' | 'ctx' | 'hunk' | 'note';

export interface DiffLine {
	kind: DiffLineKind;
	text: string;
	/** Line numbers in the old and new file; absent where the line isn't in that side. */
	old?: number;
	new?: number;
}

export interface DiffFile {
	/** The new path (the old one for a deleted file). */
	path: string;
	/** Set on a rename. */
	from?: string;
	status: 'added' | 'deleted' | 'renamed' | 'modified';
	binary: boolean;
	additions: number;
	deletions: number;
	lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** `a/x` / `b/x` from a `---`/`+++` line; null for `/dev/null`. */
function sidePath(line: string): string | null {
	const raw = line.slice(4).replace(/\t.*$/, '');
	if (raw === '/dev/null') return null;
	return raw.replace(/^[ab]\//, '');
}

/**
 * A `git diff` as files and numbered lines. Text that isn't a diff (a
 * "New file:" preview, a note) comes back as no files: show it as it is.
 */
export function parseDiff(text: string): DiffFile[] {
	const files: DiffFile[] = [];
	let file: DiffFile | null = null;
	let oldNo = 0;
	let newNo = 0;
	let inHunk = false;
	for (const line of text.split('\n')) {
		if (line.startsWith('diff --git ')) {
			const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
			file = {
				path: m?.[2] ?? line.slice(11),
				status: 'modified',
				binary: false,
				additions: 0,
				deletions: 0,
				lines: []
			};
			files.push(file);
			inHunk = false;
			continue;
		}
		if (!file) continue;
		if (!inHunk) {
			if (line.startsWith('new file mode')) file.status = 'added';
			else if (line.startsWith('deleted file mode')) file.status = 'deleted';
			else if (line.startsWith('rename from ')) {
				file.status = 'renamed';
				file.from = line.slice(12);
			} else if (line.startsWith('rename to ')) file.path = line.slice(10);
			else if (line.startsWith('Binary files ')) file.binary = true;
			else if (line.startsWith('--- ')) {
				const old = sidePath(line);
				if (old && file.status === 'deleted') file.path = old;
			} else if (line.startsWith('+++ ')) {
				const next = sidePath(line);
				if (next) file.path = next;
			}
		}
		const hunk = HUNK.exec(line);
		if (hunk) {
			inHunk = true;
			oldNo = Number(hunk[1]);
			newNo = Number(hunk[2]);
			file.lines.push({ kind: 'hunk', text: line });
			continue;
		}
		if (!inHunk) continue;
		if (line.startsWith('+')) {
			file.additions++;
			file.lines.push({ kind: 'add', text: line.slice(1), new: newNo++ });
		} else if (line.startsWith('-')) {
			file.deletions++;
			file.lines.push({ kind: 'del', text: line.slice(1), old: oldNo++ });
		} else if (line.startsWith(' ')) {
			file.lines.push({ kind: 'ctx', text: line.slice(1), old: oldNo++, new: newNo++ });
		} else if (line.startsWith('\\')) {
			file.lines.push({ kind: 'note', text: line });
		} else if (line.startsWith('…')) {
			file.lines.push({ kind: 'note', text: line });
		}
	}
	return files;
}
