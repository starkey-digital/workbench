import { SLOW_TIMEOUT_MS } from './fetch-timeout.ts';
import type { Req } from './http.ts';

/** Fetch, pull, push and a commit's hooks reach the network or run for a while. */
export const GIT_NETWORK_TIMEOUT_MS = 120_000;

/** The server's `{projectPath, worktreePath?}`: `path` is the worktree when it isn't the project. */
function target(a: Record<string, unknown>): Record<string, string> {
	const projectPath = String(a.projectPath ?? a.path);
	return a.path && a.path !== projectPath
		? { projectPath, worktreePath: String(a.path) }
		: { projectPath };
}

/** Each git change's `POST /projects/git/:op`, and which wait on the network or hooks. */
const GIT_OPS: Record<string, { op: string; slow?: boolean }> = {
	git_stage: { op: 'stage' },
	git_unstage: { op: 'unstage' },
	git_commit: { op: 'commit', slow: true },
	git_commit_amend: { op: 'amend', slow: true },
	git_revert: { op: 'revert', slow: true },
	git_checkout_branch: { op: 'checkout', slow: true },
	git_create_branch: { op: 'create-branch' },
	git_stash_push: { op: 'stash-push' },
	git_stash_pop: { op: 'stash-pop' },
	git_stash_drop: { op: 'stash-drop' },
	git_discard_file: { op: 'discard' },
	git_fetch: { op: 'fetch', slow: true },
	git_pull: { op: 'pull', slow: true },
	git_push: { op: 'push', slow: true }
};

/** Each `github_*` change's `POST /projects/github/:op`; all wait on `gh`. */
const GITHUB_OPS: Record<string, string> = {
	github_rerun_workflow: 'rerun',
	github_checkout_pr: 'checkout-pr',
	github_fetch_pr_branch: 'fetch-pr-branch',
	github_update_pr_branch: 'update-branch',
	github_mark_pr_ready: 'mark-ready',
	github_merge_pr: 'merge'
};

/** The right sidebar's git, GitHub and Scripts commands, or `undefined` for any other. */
export function sidebarRequest(name: string, a: Record<string, unknown>): Req | undefined {
	const git = GIT_OPS[name];
	if (git) {
		const { path: _path, projectPath: _project, ...rest } = a;
		return {
			method: 'POST',
			path: `/projects/git/${git.op}`,
			body: { ...rest, ...target(a) },
			...(git.slow ? { timeoutMs: GIT_NETWORK_TIMEOUT_MS } : {})
		};
	}
	const github = GITHUB_OPS[name];
	if (github) {
		return {
			method: 'POST',
			path: `/projects/github/${github}`,
			body: a,
			timeoutMs: GIT_NETWORK_TIMEOUT_MS
		};
	}
	switch (name) {
		case 'git_log':
			return {
				method: 'GET',
				path: '/projects/git-log',
				query: { ...target(a), ...(a.maxCount ? { maxCount: String(a.maxCount) } : {}) }
			};
		case 'git_stash_list':
			return { method: 'GET', path: '/projects/git-stashes', query: target(a) };
		case 'git_show_files':
			return {
				method: 'GET',
				path: '/projects/git-show',
				query: { ...target(a), sha: String(a.sha) }
			};
		case 'get_package_info':
			return { method: 'GET', path: '/projects/package-info', query: target(a) };
		case 'github_is_available':
			// The host's `gh auth status` may take its full 15s.
			return { method: 'GET', path: '/github/available', timeoutMs: SLOW_TIMEOUT_MS };
		case 'github_project_status':
			return {
				method: 'GET',
				path: '/projects/github-status',
				query: { projectPath: String(a.projectPath) },
				timeoutMs: GIT_NETWORK_TIMEOUT_MS
			};
		default:
			return undefined;
	}
}
