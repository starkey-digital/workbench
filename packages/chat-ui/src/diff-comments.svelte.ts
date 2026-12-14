import type { DiffFile, DiffLine } from './diff-parse';

/** A note on one line, or a run of lines, of a file's diff. */
export interface DiffComment {
	id: number;
	path: string;
	/** "line 12" / "lines 12–14", as the diff numbered them. */
	label: string;
	/** The lines it's about, with their `+`/`-`/` ` marks. */
	quote: string;
	/** The last line it's about, to find it again in a newer diff. */
	anchor: { side: 'old' | 'new'; number: number; text: string };
	body: string;
	/** Already added to the composer; resolving it removes it. */
	sent: boolean;
}

/** Lines the open comment box covers: indexes into one file's `lines`. */
export interface Selection {
	path: string;
	start: number;
	end: number;
}

const MARK = { add: '+', del: '-', ctx: ' ' } as const;

/** A line a comment can be on: code, not a hunk header or note. */
export function commentable(line: DiffLine): line is DiffLine & { kind: 'add' | 'del' | 'ctx' } {
	return line.kind === 'add' || line.kind === 'del' || line.kind === 'ctx';
}

/** Where a line sits: its new number, or its old one for a removed line. */
function position(line: DiffLine): { side: 'old' | 'new'; number: number } | null {
	if (line.kind === 'del' && line.old !== undefined) return { side: 'old', number: line.old };
	if (line.new !== undefined) return { side: 'new', number: line.new };
	return null;
}

/** A fence longer than any run of backticks in `text`. */
function fence(text: string): string {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	return '`'.repeat(longest + 1);
}

/** The notes as one message, each quoting the lines it's about. */
export function notesPrompt(comments: DiffComment[]): string {
	const notes = comments.map((c) => {
		const f = fence(c.quote);
		return `${c.path}, ${c.label}:\n${f}diff\n${c.quote}\n${f}\n${c.body}`;
	});
	return `Review notes on your changes:\n\n${notes.join('\n\n')}`;
}

/** The chat's notes on its diffs, kept across refreshes and scopes until resolved. */
export class DiffComments {
	list = $state<DiffComment[]>([]);
	/** The lines the open comment box is for. */
	selection = $state<Selection | null>(null);
	/** What's typed in the open box; kept while it moves to cover a range. */
	draft = $state('');
	readonly unsent = $derived(this.list.filter((c) => !c.sent));
	private nextId = 1;

	/** Open the box on a line, or with `extend` stretch the open box to it (same file). */
	pick(path: string, index: number, extend = false): void {
		const open = this.selection;
		if (extend && open && open.path === path) {
			this.selection = {
				path,
				start: Math.min(open.start, open.end, index),
				end: Math.max(open.start, open.end, index)
			};
		} else {
			this.selection = { path, start: index, end: index };
			this.draft = '';
		}
	}

	cancel(): void {
		this.selection = null;
		this.draft = '';
	}

	/** Keep the open box's note, quoting its lines from `file`. False when there's nothing to keep. */
	save(file: DiffFile): boolean {
		const open = this.selection;
		const text = this.draft.trim();
		if (!open || open.path !== file.path || !text) return false;
		const lines = file.lines.slice(open.start, open.end + 1).filter(commentable);
		const last = lines[lines.length - 1];
		const where = last && position(last);
		if (!where) return false;
		const first = position(lines[0]!)!;
		const label =
			lines.length === 1 || first.number === where.number
				? `line ${where.number}`
				: `lines ${first.number}–${where.number}`;
		this.list.push({
			id: this.nextId++,
			path: file.path,
			label,
			quote: lines.map((l) => MARK[l.kind] + l.text).join('\n'),
			anchor: { ...where, text: last.text },
			body: text,
			sent: false
		});
		this.cancel();
		return true;
	}

	resolve(id: number): void {
		this.list = this.list.filter((c) => c.id !== id);
	}

	/** The unsent notes as one message, now marked sent; null when there are none. */
	take(): string | null {
		const unsent = this.unsent;
		if (unsent.length === 0) return null;
		const prompt = notesPrompt(unsent);
		for (const c of unsent) c.sent = true;
		return prompt;
	}

	/**
	 * Where each note sits in `files`: under the line with its anchor's text on
	 * the same side, the nearest to where it was. Notes whose line is gone, or
	 * whose file isn't in this diff, come back as `elsewhere`.
	 */
	place(files: DiffFile[]): { at: Record<string, DiffComment[]>; elsewhere: DiffComment[] } {
		const at: Record<string, DiffComment[]> = {};
		const elsewhere: DiffComment[] = [];
		for (const c of this.list) {
			const file = files.find((f) => f.path === c.path);
			let best = -1;
			let distance = Infinity;
			file?.lines.forEach((line, i) => {
				const where = commentable(line) ? position(line) : null;
				if (!where || where.side !== c.anchor.side || line.text !== c.anchor.text) return;
				const d = Math.abs(where.number - c.anchor.number);
				if (d < distance) [best, distance] = [i, d];
			});
			if (best < 0) {
				elsewhere.push(c);
				continue;
			}
			const key = lineKey(c.path, best);
			(at[key] ??= []).push(c);
		}
		return { at, elsewhere };
	}
}

/** One line of one file, for `place`'s map. */
export function lineKey(path: string, index: number): string {
	return `${index}:${path}`;
}
