import { describe, expect, it } from 'vitest';
import {
	DiffComments,
	joinNotes,
	lineKey,
	NOTES_HEADING,
	notesPrompt,
	rangeLabel
} from './diff-comments.svelte';
import { parseDiff } from './diff-parse';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 4;
 export { a, b, c };
`;

/** The same change, three lines further down. */
const SHIFTED = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -4,4 +4,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 4;
 export { a, b, c };
`;

function note(comments: DiffComments, body: string, start: number, end = start) {
	const [file] = parseDiff(DIFF);
	comments.pick(file!.path, start);
	if (end !== start) comments.pick(file!.path, end, true);
	comments.draft = body;
	return comments.save(file!);
}

describe('DiffComments', () => {
	it('quotes the lines a note covers and labels them by line number', () => {
		const comments = new DiffComments();
		// Lines: 0 hunk, 1 ctx, 2 del, 3 add, 4 ctx.
		expect(note(comments, '  keep b at 2  ', 2, 3)).toBe(true);
		expect(comments.list).toHaveLength(1);
		const c = comments.list[0]!;
		expect(c).toMatchObject({
			path: 'src/a.ts',
			label: 'old line 2, new line 2',
			quote: '-const b = 2;\n+const b = 3;',
			body: 'keep b at 2',
			sent: false
		});
		expect(comments.selection).toBeNull();
		expect(comments.draft).toBe('');
	});

	it('labels a range of lines on one side, and a single line', () => {
		const comments = new DiffComments();
		note(comments, 'range', 3, 4);
		note(comments, 'one', 1);
		expect(comments.list.map((c) => c.label)).toEqual(['lines 2–3', 'line 1']);
	});

	it('keeps nothing without a body, an open box or a code line', () => {
		const comments = new DiffComments();
		const [file] = parseDiff(DIFF);
		expect(comments.save(file!)).toBe(false);
		comments.pick(file!.path, 1);
		comments.draft = '   ';
		expect(comments.save(file!)).toBe(false);
		comments.pick(file!.path, 0);
		comments.draft = 'on the hunk header';
		expect(comments.save(file!)).toBe(false);
		expect(comments.list).toEqual([]);
	});

	it('stretches the open box with extend, in either direction, and restarts without', () => {
		const comments = new DiffComments();
		comments.pick('src/a.ts', 3);
		comments.draft = 'typed';
		comments.pick('src/a.ts', 1, true);
		expect(comments.selection).toEqual({ path: 'src/a.ts', start: 1, end: 3 });
		expect(comments.draft).toBe('typed');
		comments.pick('src/a.ts', 4);
		expect(comments.selection).toEqual({ path: 'src/a.ts', start: 4, end: 4 });
		expect(comments.draft).toBe('');
		comments.pick('other.ts', 2, true);
		expect(comments.selection).toEqual({ path: 'other.ts', start: 2, end: 2 });
	});

	it('hands the unsent notes over once, as one message', () => {
		const comments = new DiffComments();
		note(comments, 'first', 3);
		const prompt = comments.take();
		expect(prompt).toBe(
			'Review notes on your changes:\n\nsrc/a.ts, line 2:\n```diff\n+const b = 3;\n```\nfirst'
		);
		expect(comments.take()).toBeNull();
		note(comments, 'second', 4);
		expect(comments.take()).toContain('second');
		expect(comments.list.every((c) => c.sent)).toBe(true);
		// Taken out of the draft before it was sent: that one note again.
		const again = comments.take(comments.list[0]!.id);
		expect(again).toContain('first');
		expect(again).not.toContain('second');
		expect(comments.take()).toBeNull();
	});

	it('labels removed lines by their old numbers and the rest by their new ones', () => {
		const [file] = parseDiff(DIFF);
		const lines = file!.lines;
		expect(rangeLabel(lines.slice(2, 3))).toBe('old line 2');
		expect(rangeLabel(lines.slice(1, 5))).toBe('old line 2, new lines 1–3');
		expect(rangeLabel(lines.slice(0, 1))).toBe('');
	});

	it('never moves a note onto a repeated line with other lines around it', () => {
		const braces = (body: string) => `diff --git a/b.ts b/b.ts
--- a/b.ts
+++ b/b.ts
@@ -1,3 +1,3 @@
${body}`;
		const comments = new DiffComments();
		const [file] = parseDiff(braces(' function a() {\n+  return 1;\n }\n'));
		comments.pick('b.ts', 3);
		comments.draft = 'on a closing brace';
		expect(comments.save(file!)).toBe(true);
		// The same brace, now after another function's body.
		const other = comments.place(parseDiff(braces(' function b() {\n+  return 2;\n }\n')));
		expect(other.elsewhere).toHaveLength(1);
		// The same lines further down: still found.
		const moved = comments.place(parseDiff(braces(' x\n function a() {\n+  return 1;\n }\n')));
		expect(moved.at[lineKey('b.ts', 4)]).toHaveLength(1);
	});

	it('fences a quote longer than any backticks in it', () => {
		const prompt = notesPrompt([
			{
				id: 1,
				path: 'a.md',
				label: 'line 1',
				quote: '+```js',
				anchor: { side: 'new', number: 1, text: '```js', before: null, after: null },
				span: [' ```js'],
				body: 'b',
				sent: false
			}
		]);
		expect(prompt).toContain('````diff\n+```js\n````');
	});

	it('finds a note again when its line moves, and sets aside one whose line is gone', () => {
		const comments = new DiffComments();
		note(comments, 'on the added line', 3);
		note(comments, 'on the removed line', 2);
		const moved = comments.place(parseDiff(SHIFTED));
		expect(moved.at[lineKey('src/a.ts', 3)]?.map((c) => c.body)).toEqual(['on the added line']);
		expect(moved.at[lineKey('src/a.ts', 2)]?.map((c) => c.body)).toEqual(['on the removed line']);
		expect(moved.elsewhere).toEqual([]);

		const rewritten = comments.place(parseDiff(DIFF.replace('+const b = 3;', '+const b = 5;')));
		expect(rewritten.elsewhere.map((c) => c.body)).toEqual(['on the added line']);
		expect(comments.place([]).elsewhere).toHaveLength(2);
	});

	it('sets a range note aside once any of its lines changes', () => {
		const comments = new DiffComments();
		note(comments, 'the replacement', 2, 4);
		expect(comments.place(parseDiff(SHIFTED)).elsewhere).toEqual([]);
		const edited = DIFF.replace('-const b = 2;', '-const b = 9;');
		expect(comments.place(parseDiff(edited)).elsewhere).toHaveLength(1);
		// The first, kept, line of a range now removed: same text, other side;
		// its last line and that line's neighbours unchanged.
		const kept = new DiffComments();
		note(kept, 'from a through b', 1, 3);
		const removed = DIFF.replace(' const a = 1;', '-const a = 1;');
		expect(kept.place(parseDiff(DIFF)).elsewhere).toEqual([]);
		expect(kept.place(parseDiff(removed)).elsewhere).toHaveLength(1);
	});

	it('sets a range note aside when a hunk break opens inside it', () => {
		const comments = new DiffComments();
		note(comments, 'a to c', 1, 4);
		const split = DIFF.replace(' const a = 1;\n', ' const a = 1;\n@@ -9,3 +9,3 @@\n');
		expect(comments.place(parseDiff(split)).elsewhere).toHaveLength(1);
	});

	it('resolves a note away', () => {
		const comments = new DiffComments();
		note(comments, 'a', 1);
		note(comments, 'b', 3);
		comments.resolve(comments.list[0]!.id);
		expect(comments.list.map((c) => c.body)).toEqual(['b']);
	});
});

describe('joinNotes', () => {
	const notes = (body: string) => `${NOTES_HEADING}\n\n${body}`;

	it('starts an empty draft with the notes', () => {
		expect(joinNotes('  \n', notes('a'), null)).toBe(notes('a'));
	});

	it('puts notes after typed text, under their heading', () => {
		expect(joinNotes('Please also run the tests.\n', notes('a'), null)).toBe(
			`Please also run the tests.\n\n${notes('a')}`
		);
	});

	it('adds to the last notes under one heading while the draft is as they left it', () => {
		const first = joinNotes('', notes('a'), null);
		expect(joinNotes(`${first}\n`, notes('b'), first)).toBe(`${notes('a')}\n\nb`);
	});

	it('keeps the heading once anything was typed after the last notes', () => {
		const first = joinNotes('', notes('a'), null);
		const typed = `${first}\n\nAlso bump the version.`;
		expect(joinNotes(typed, notes('b'), first)).toBe(`${typed}\n\n${notes('b')}`);
	});
});
