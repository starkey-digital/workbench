import type {
	Capabilities,
	ControlPlaneCommands,
	ControlPlaneTransport,
	Unsubscribe
} from './transport.ts';
import { DEFAULT_TIMEOUT_MS, SLOW_TIMEOUT_MS, withTimeout } from './fetch-timeout.ts';
import { sentryRequest } from './sentry-routes.ts';
import { sidebarRequest } from './sidebar-routes.ts';
import { workspaceMethods, type OpenEventSource } from './workspace.ts';

export interface HttpTransportOptions {
	/** Base URL of the workbench-server, e.g. `http://my-box:4317`. */
	baseUrl: string;
	/** Optional bearer token if the server was started with `--token`. */
	token?: string;
	/** Opens the workspace stream's EventSource (tests inject a fake). */
	openEventSource?: OpenEventSource;
}

export type Req = {
	method: string;
	path: string;
	query?: Record<string, string>;
	body?: unknown;
	/** Longer than {@link DEFAULT_TIMEOUT_MS} for routes that do slow work server-side. */
	timeoutMs?: number;
};

/** Adding or removing a worktree checks out or deletes a whole tree and runs hooks. */
const WORKTREE_TIMEOUT_MS = 120_000;

/** A clone downloads the whole repository; the server gives `git` an hour, so wait past it. */
const CLONE_TIMEOUT_MS = 61 * 60_000;

/** `gh api --paginate` over every org may take the server's full 60s. */
const REPO_LIST_TIMEOUT_MS = 70_000;

/**
 * Maps each control-plane command to a concrete `workbench-server` request.
 * Commands the server intentionally does not expose (saving the whole project
 * list; a remote client edits one project at a time) are omitted and throw.
 */
function toRequest<K extends keyof ControlPlaneCommands>(
	name: K,
	args: ControlPlaneCommands[K]['args']
): Req {
	const a = (args ?? {}) as Record<string, unknown>;
	switch (name) {
		case 'list_projects':
			return { method: 'GET', path: '/projects' };
		case 'add_project':
			return { method: 'POST', path: '/projects', body: a.edit };
		case 'update_project':
			return { method: 'PUT', path: '/projects', body: a.edit };
		case 'remove_project':
			return { method: 'DELETE', path: '/projects', body: { path: a.path } };
		case 'list_folders':
			return {
				method: 'GET',
				path: '/fs/folders',
				...(a.path ? { query: { path: String(a.path) } } : {})
			};
		case 'create_folder':
			return { method: 'POST', path: '/fs/folders', body: a.request };
		case 'clone_project':
			return {
				method: 'POST',
				path: '/projects/clone',
				body: a.request,
				timeoutMs: CLONE_TIMEOUT_MS
			};
		case 'github_list_repos':
			return { method: 'GET', path: '/github/repos', timeoutMs: REPO_LIST_TIMEOUT_MS };
		case 'list_worktrees':
			return { method: 'GET', path: '/projects/worktrees', query: { path: String(a.path) } };
		case 'create_worktree':
			return {
				method: 'POST',
				path: '/projects/worktrees',
				body: a.request,
				timeoutMs: WORKTREE_TIMEOUT_MS
			};
		case 'remove_worktree':
			return {
				method: 'DELETE',
				path: '/projects/worktrees',
				body: a,
				timeoutMs: WORKTREE_TIMEOUT_MS
			};
		case 'list_branches':
			return { method: 'GET', path: '/projects/branches', query: { path: String(a.path) } };
		case 'git_info':
			return { method: 'GET', path: '/projects/git-info', query: { path: String(a.path) } };
		case 'git_status':
		case 'git_file_diff': {
			const projectPath = String(a.projectPath ?? a.path);
			return {
				method: 'GET',
				path: name === 'git_status' ? '/projects/git-status' : '/projects/git-diff',
				query: {
					projectPath,
					...(a.path !== projectPath ? { worktreePath: String(a.path) } : {}),
					...(name === 'git_file_diff' ? { file: String(a.file), staged: String(a.staged) } : {})
				},
				timeoutMs: SLOW_TIMEOUT_MS
			};
		}
		case 'github_get_remote':
			return { method: 'GET', path: '/projects/github-remote', query: { path: String(a.path) } };
		case 'discover_claude_sessions':
			return {
				method: 'GET',
				path: '/sessions/claude',
				query: { projectPath: String(a.projectPath) },
				timeoutMs: SLOW_TIMEOUT_MS
			};
		case 'discover_codex_sessions':
			return {
				method: 'GET',
				path: '/sessions/codex',
				query: { projectPath: String(a.projectPath) },
				timeoutMs: SLOW_TIMEOUT_MS
			};
		case 'load_claude_settings': {
			const query: Record<string, string> = { scope: String(a.scope) };
			if (a.projectPath) query.projectPath = String(a.projectPath);
			return { method: 'GET', path: '/settings/claude', query };
		}
		case 'load_workbench_settings':
			return { method: 'GET', path: '/settings/workbench' };
		case 'set_active_claude_account':
			return { method: 'PUT', path: '/settings/active-claude-account', body: { id: a.id ?? null } };
		case 'host_update_status':
			return {
				method: 'GET',
				path: '/host/update',
				...(a.fresh ? { query: { fresh: 'true' } } : {}),
				timeoutMs: SLOW_TIMEOUT_MS
			};
		case 'host_update_install':
			return {
				method: 'POST',
				path: '/host/update',
				...(a.version ? { body: { version: a.version } } : {}),
				timeoutMs: SLOW_TIMEOUT_MS
			};
		default: {
			const other = sidebarRequest(String(name), a) ?? sentryRequest(String(name), a);
			if (other) return other;
			throw new Error(`HttpTransport: command "${String(name)}" is not supported by the server`);
		}
	}
}

export function createHttpTransport(opts: HttpTransportOptions): ControlPlaneTransport {
	const base = opts.baseUrl.replace(/\/$/, '');

	const headers = (): Record<string, string> => {
		const h: Record<string, string> = { 'content-type': 'application/json' };
		if (opts.token) h.authorization = `Bearer ${opts.token}`;
		return h;
	};

	const capabilities: Capabilities = { terminalIO: false, nativeDialogs: false };

	return {
		capabilities,
		...workspaceMethods(async () => ({ baseUrl: base, token: opts.token }), opts.openEventSource),

		async invoke(name, args) {
			const req = toRequest(name, args);
			// Drop missing values so an absent param never serializes as the literal
			// string "undefined" (which would hit the server as a bogus path).
			const cleanQuery = req.query
				? Object.fromEntries(
						Object.entries(req.query).filter(([, v]) => v != null && v !== 'undefined')
					)
				: undefined;
			const qs =
				cleanQuery && Object.keys(cleanQuery).length
					? '?' + new URLSearchParams(cleanQuery).toString()
					: '';
			return withTimeout(
				`workbench-server: ${req.method} ${req.path}`,
				req.timeoutMs ?? DEFAULT_TIMEOUT_MS,
				async (signal) => {
					const res = await fetch(`${base}${req.path}${qs}`, {
						method: req.method,
						headers: headers(),
						body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
						signal
					});
					if (!res.ok) {
						let message = `${res.status} ${res.statusText}`;
						try {
							const err = await res.json();
							if (err?.error) message = err.error;
						} catch {
							/* keep status text */
						}
						throw Object.assign(new Error(`workbench-server: ${message}`), { status: res.status });
					}
					if (res.status === 204) return undefined as never;
					const text = await res.text();
					return (text ? JSON.parse(text) : undefined) as never;
				}
			);
		},

		// The server has no stream for these events; workspace changes come
		// over `subscribeWorkspace`.
		async subscribe(): Promise<Unsubscribe> {
			return () => {};
		}
	};
}
