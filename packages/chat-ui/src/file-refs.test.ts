import { describe, expect, it } from 'vitest';
import { fileRef, toolFile } from './file-refs';
import type { ToolItem } from './chat-format';

describe('fileRef', () => {
	it('reads paths and lines a chat names', () => {
		expect(fileRef('src/a.ts')).toEqual({ path: 'src/a.ts' });
		expect(fileRef('./src/a.ts:12')).toEqual({ path: './src/a.ts', line: 12 });
		expect(fileRef('/abs/a.rs:3:1')).toEqual({ path: '/abs/a.rs', line: 3 });
		expect(fileRef('docs/x.md#L12-L20')).toEqual({ path: 'docs/x.md', line: 12 });
		expect(fileRef('docs/CHAT.md#workers')).toEqual({ path: 'docs/CHAT.md' });
		expect(fileRef('guide.markdown')).toEqual({ path: 'guide.markdown' });
		expect(fileRef('package.json')).toEqual({ path: 'package.json' });
		expect(fileRef('apps/server/src/lib.rs')).toEqual({ path: 'apps/server/src/lib.rs' });
	});

	it('leaves code that only looks dotted', () => {
		for (const text of [
			'console.log',
			'self.method',
			'https://x.dev/a.ts',
			'src/',
			'src/lib',
			'npm run build',
			'a.ts; rm -rf',
			'v1.2.3'
		]) {
			expect(fileRef(text), text).toBeNull();
		}
	});
});

describe('toolFile', () => {
	const tool = (name: string, input: Record<string, unknown>) =>
		({ id: 't', name, input, status: 'ok' }) as unknown as ToolItem;

	it('names the file of a file tool, at the line a Read started', () => {
		expect(toolFile(tool('Edit', { file_path: '/r/a.ts' }))).toEqual({ path: '/r/a.ts' });
		expect(toolFile(tool('Read', { file_path: '/r/a.ts', offset: 40 }))).toEqual({
			path: '/r/a.ts',
			line: 40
		});
		expect(toolFile(tool('Bash', { command: 'ls' }))).toBeNull();
	});
});
