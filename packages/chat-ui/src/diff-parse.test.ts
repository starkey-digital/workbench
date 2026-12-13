import { describe, expect, it } from 'vitest';
import { parseDiff } from './diff-parse';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@ export
 keep
-old
+new
 tail
@@ -10 +10,2 @@
 ten
+eleven
\\ No newline at end of file
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 3333333..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/new.png b/new.png
new file mode 100644
index 0000000..4444444
Binary files /dev/null and b/new.png differ
diff --git a/before.md b/after.md
similarity index 90%
rename from before.md
rename to after.md
… Diff truncated`;

describe('parseDiff', () => {
	const files = parseDiff(DIFF);

	it('splits files and counts their changes', () => {
		expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
			['src/a.ts', 'modified', 2, 1],
			['gone.txt', 'deleted', 0, 1],
			['new.png', 'added', 0, 0],
			['after.md', 'renamed', 0, 0]
		]);
		expect(files[2].binary).toBe(true);
		expect(files[3].from).toBe('before.md');
	});

	it('numbers lines on each side', () => {
		const [a] = files;
		expect(a.lines.slice(1, 5)).toEqual([
			{ kind: 'ctx', text: 'keep', old: 1, new: 1 },
			{ kind: 'del', text: 'old', old: 2 },
			{ kind: 'add', text: 'new', new: 2 },
			{ kind: 'ctx', text: 'tail', old: 3, new: 3 }
		]);
		expect(a.lines.at(-2)).toEqual({ kind: 'add', text: 'eleven', new: 11 });
		expect(a.lines.at(-1)?.kind).toBe('note');
	});

	it("leaves text that isn't a diff to be shown as it is", () => {
		expect(parseDiff('New file: notes.txt\nhello')).toEqual([]);
		expect(parseDiff('')).toEqual([]);
	});
});
