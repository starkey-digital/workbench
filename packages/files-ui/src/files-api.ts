import { serverJson, SLOW_TIMEOUT_MS, type ServerEndpoint } from '@workbench/transport';
import type { FileContent, FileEntry, FileTarget, SearchResult } from '@workbench/types';

/** A save of a big file over a slow link. */
const SAVE_TIMEOUT_MS = 60_000;

export interface SearchOptions {
	regex?: boolean;
	caseSensitive?: boolean;
}

/** A Workbench server's `/files/*` routes, for one host. */
export interface FilesApi {
	list(target: FileTarget, dir: string): Promise<FileEntry[]>;
	read(target: FileTarget, path: string): Promise<FileContent>;
	/** `version`: what was read (`null` for a new file). A stale one throws with status 409. */
	write(
		target: FileTarget,
		path: string,
		content: string,
		version: string | null
	): Promise<{ version: string }>;
	search(target: FileTarget, query: string, options?: SearchOptions): Promise<SearchResult>;
	/** Every file `.gitignore` doesn't exclude (the `@` mention list), for quick open. */
	all(target: FileTarget): Promise<string[]>;
}

function query(target: FileTarget, extra: Record<string, string | boolean | undefined> = {}) {
	const params = new URLSearchParams({ projectPath: target.projectPath });
	if (target.worktreePath) params.set('worktreePath', target.worktreePath);
	for (const [k, v] of Object.entries(extra)) if (v !== undefined) params.set(k, String(v));
	return params.toString();
}

/** `server` is read on every call, so a new address or token applies at once. */
export function filesClient(server: () => ServerEndpoint | Promise<ServerEndpoint>): FilesApi {
	const get = async <T>(path: string, timeoutMs?: number) =>
		(await serverJson<T>(await server(), 'GET', path, undefined, timeoutMs)) as T;
	return {
		list: (target, dir) => get(`/files/list?${query(target, { path: dir })}`),
		read: (target, path) => get(`/files/read?${query(target, { path })}`, SLOW_TIMEOUT_MS),
		async write(target, path, content, version) {
			const body = { ...target, path, content, version };
			return (await serverJson<{ version: string }>(
				await server(),
				'PUT',
				'/files/write',
				body,
				SAVE_TIMEOUT_MS
			)) as { version: string };
		},
		search: (target, q, options = {}) =>
			get(
				`/files/search?${query(target, { query: q, regex: options.regex, caseSensitive: options.caseSensitive })}`,
				SLOW_TIMEOUT_MS
			),
		all: async (target) =>
			(await get<string[] | null>(`/agent/files?${query(target)}`, SLOW_TIMEOUT_MS)) ?? []
	};
}
