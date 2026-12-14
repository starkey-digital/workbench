import type { DiffFile, DiffLine } from './diff-parse';

/** Where a code line sits: its new number, or its old one for a removed line. */
export interface Anchor {
	side: 'old' | 'new';
	number: number;
	text: string;
	/** The code lines either side of it on that side, within its hunk; null at a hunk's edge. */
	before: string | null;
	after: string | null;
}

/** A note on one line, or a run of lines, of a file's diff. */
export interface DiffComment {
	id: number;
	path: string;
	/** "line 12", "lines 12–14", "old line 5, new lines 5–6". */
	label: string;
	/** The lines it's about, with their `+`/`-`/` ` marks. */
	quote: string;
	/** Its last line, to find it again in a newer diff. */
	anchor: Anchor;
	/**
	 * Every line it covers, as `spanLine`, with `@@` where a hunk break fell:
	 * all must still be there, on the same side and with the same breaks, for it to sit inline.
	 */
	span: string[];
	body: string;
	/** Already added to the composer; resolving it removes it. */
	sent: boolean;
}

/** Lines the open comment box covers: indexes into one file's `lines` in the diff it was opened on. */
export interface Selection {
	path: string;
	start: number;
	end: number;
}

const MARK = { add: '+', del: '-', ctx: ' ' } as const;

type CodeLine = DiffLine & { kind: 'add' | 'del' | 'ctx' };

/** A line a comment can be on: code, not a hunk header or note. */
export function commentable(line: DiffLine): line is CodeLine {
	return line.kind === 'add' || line.kind === 'del' || line.kind === 'ctx';
}

function side(line: CodeLine): 'old' | 'new' {
	return line.kind === 'del' ? 'old' : 'new';
}

function numberOn(line: DiffLine, on: 'old' | 'new'): number | undefined {
	return on === 'old' ? line.old : line.new;
}

/** `lines`' span on each side: new numbers for kept and added lines, old ones for removed lines. */
export function rangeLabel(lines: DiffLine[]): string {
	const code = lines.filter(commentable);
	const span = (ns: number[]) => {
		const [lo, hi] = [Math.min(...ns), Math.max(...ns)];
		return lo === hi ? `line ${lo}` : `lines ${lo}–${hi}`;
	};
	const news = code.flatMap((l) => (l.kind !== 'del' && l.new !== undefined ? [l.new] : []));
	const olds = code.flatMap((l) => (l.kind === 'del' && l.old !== undefined ? [l.old] : []));
	if (olds.length === 0) return news.length ? span(news) : '';
	return news.length ? `old ${span(olds)}, new ${span(news)}` : `old ${span(olds)}`;
}

/** The text of the next code line on `on`'s side from `i`, stepping by `step`, within the hunk. */
function neighbour(lines: DiffLine[], i: number, on: 'old' | 'new', step: 1 | -1): string | null {
	for (let k = i + step; k >= 0 && k < lines.length; k += step) {
		const line = lines[k]!;
		if (!commentable(line)) return null;
		if (numberOn(line, on) !== undefined) return line.text;
	}
	return null;
}

function anchorAt(lines: DiffLine[], i: number): Anchor | null {
	const line = lines[i];
	if (!line || !commentable(line)) return null;
	const on = side(line);
	const number = numberOn(line, on);
	if (number === undefined) return null;
	return {
		side: on,
		number,
		text: line.text,
		before: neighbour(lines, i, on, -1),
		after: neighbour(lines, i, on, 1)
	};
}

/**
 * A line's side and text: `-` for a removed line, ` ` for a kept or added
 * one (a kept line can show as added in a wider diff, but a removed one is gone).
 */
function spanLine(line: DiffLine): string {
	if (line.kind === 'hunk') return '@@';
	return (line.kind === 'del' ? '-' : ' ') + line.text;
}

/** The code lines ending at `end` are `span`'s lines, so a range note's whole quote still holds. */
function spans(lines: DiffLine[], end: number, span: string[]): boolean {
	let k = end;
	for (let j = span.length - 1; j >= 0; j--) {
		// A note line ("No newline…") isn't code; a hunk break must be one the note had.
		while (k >= 0 && lines[k]!.kind === 'note') k--;
		const line = lines[k];
		if (!line || spanLine(line) !== span[j]) return false;
		k--;
	}
	return true;
}

/**
 * The same line, judged by its text and the lines either side of it: a
 * neighbour known in both must match, and at least one must, so a repeated
 * line (a lone `}`) never takes another's note.
 */
function same(saved: Anchor, found: Anchor): boolean {
	if (found.side !== saved.side || found.text !== saved.text) return false;
	let matched = 0;
	for (const key of ['before', 'after'] as const) {
		if (saved[key] === null || found[key] === null) continue;
		if (saved[key] !== found[key]) return false;
		matched++;
	}
	return matched > 0 || (saved.before === null && saved.after === null);
}

/** A fence longer than any run of backticks in `text`. */
function fence(text: string): string {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	return '`'.repeat(longest + 1);
}

/** How a message of notes starts. */
export const NOTES_HEADING = 'Review notes on your changes:';

/** The notes as one message, each quoting the lines it's about. */
export function notesPrompt(comments: DiffComment[]): string {
	const notes = comments.map((c) => {
		const f = fence(c.quote);
		return `${c.path}, ${c.label}:\n${f}diff\n${c.quote}\n${f}\n${c.body}`;
	});
	return `${NOTES_HEADING}\n\n${notes.join('\n\n')}`;
}

/**
 * `notes` after the draft. Under the draft's own heading when the draft is
 * still just as the last notes left it (`lastJoined`); anything typed since
 * keeps the new notes' heading, so they never read as part of that text.
 */
export function joinNotes(draft: string, notes: string, lastJoined: string | null): string {
	const typed = draft.trimEnd();
	if (!typed) return notes;
	const heading = `${NOTES_HEADING}\n\n`;
	const body =
		lastJoined !== null && typed === lastJoined.trimEnd() && notes.startsWith(heading)
			? notes.slice(heading.length)
			: notes;
	return `${typed}\n\n${body}`;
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
		const anchor = anchorAt(file.lines, open.end);
		if (!anchor || lines.length === 0) return false;
		this.list.push({
			id: this.nextId++,
			path: file.path,
			label: rangeLabel(lines),
			quote: lines.map((l) => MARK[l.kind] + l.text).join('\n'),
			anchor,
			span: file.lines
				.slice(open.start, open.end + 1)
				.filter((l) => commentable(l) || l.kind === 'hunk')
				.map(spanLine),
			body: text,
			sent: false
		});
		this.cancel();
		return true;
	}

	resolve(id: number): void {
		this.list = this.list.filter((c) => c.id !== id);
	}

	/**
	 * The unsent notes as one message, now marked added; with `id`, that one
	 * note again (taken out of the composer before it was sent). Null when
	 * there are none.
	 */
	take(id?: number): string | null {
		const notes = id === undefined ? this.unsent : this.list.filter((c) => c.id === id);
		if (notes.length === 0) return null;
		const prompt = notesPrompt(notes);
		for (const c of notes) c.sent = true;
		return prompt;
	}

	/**
	 * Where each note sits in `files`: under the line that is the same line
	 * (`same`) nearest to where it was. Notes whose line is gone or uncertain,
	 * or whose file isn't in this diff, come back as `elsewhere`.
	 */
	place(files: DiffFile[]): { at: Record<string, DiffComment[]>; elsewhere: DiffComment[] } {
		const at: Record<string, DiffComment[]> = {};
		const elsewhere: DiffComment[] = [];
		for (const c of this.list) {
			const lines = files.find((f) => f.path === c.path)?.lines ?? [];
			let best = -1;
			let distance = Infinity;
			lines.forEach((line, i) => {
				if (!commentable(line) || line.text !== c.anchor.text) return;
				const found = anchorAt(lines, i);
				if (!found || !same(c.anchor, found) || !spans(lines, i, c.span)) return;
				const d = Math.abs(found.number - c.anchor.number);
				if (d < distance) [best, distance] = [i, d];
			});
			if (best < 0) elsewhere.push(c);
			else (at[lineKey(c.path, best)] ??= []).push(c);
		}
		return { at, elsewhere };
	}
}

/** One line of one file, for `place`'s map. */
export function lineKey(path: string, index: number): string {
	return `${index}:${path}`;
}
