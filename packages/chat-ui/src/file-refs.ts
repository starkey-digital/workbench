import type { ToolItem } from './chat-format';

/** A file a chat names, and the line it points at. */
export interface FileRef {
	path: string;
	line?: number;
}

/** Endings that make a bare name (no folder) a file, not `console.log` or `self.method`. */
const KNOWN = new Set(
	'ts tsx js jsx mjs cjs svelte vue rs go py rb java kt swift c h cc cpp hpp cs php sh zsh bash fish md mdx markdown txt json jsonc toml yaml yml lock css scss html xml sql graphql proto env ini cfg conf gradle'.split(
		' '
	)
);

/**
 * `src/a.ts`, `./a.ts:12`, `/abs/a.rs:3:1`, `docs/x.md#L12`, `docs/x.md#heading`, `package.json`.
 * Not a URL, a folder, or a dotted name without a folder in it.
 */
export function fileRef(text: string): FileRef | null {
	const t = text.trim();
	if (!t || /\s/.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
	const m = /^(.+?)(?:#L(\d+)(?:-L?\d+)?|:(\d+)(?::\d+)?|#[\w-]+)?$/.exec(t);
	if (!m) return null;
	const path = m[1];
	if (!/^[\w@./-]+$/.test(path) || path.endsWith('/')) return null;
	const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
	if (!ext || (!path.includes('/') && !KNOWN.has(ext))) return null;
	const line = Number(m[2] ?? m[3]);
	return line > 0 ? { path, line } : { path };
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The file a Read/Edit/Write call works on. */
export function toolFile(tool: ToolItem): FileRef | null {
	if (!FILE_TOOLS.has(tool.name)) return null;
	const path = tool.input?.file_path ?? tool.input?.notebook_path;
	if (typeof path !== 'string' || !path) return null;
	const offset = tool.input?.offset;
	return typeof offset === 'number' && offset > 0 ? { path, line: offset } : { path };
}
