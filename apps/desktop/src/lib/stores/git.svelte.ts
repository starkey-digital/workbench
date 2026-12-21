import type {
	GitCommitFile,
	GitCommitResult,
	GitLogEntry,
	GitStashEntry,
	GitStatusResult,
	ProjectRefreshRequestedEvent,
	WorktreeInfo
} from '$types/workbench';
import type { ControlPlaneCommands, ControlPlaneTransport } from '@workbench/transport';
import { log } from '$lib/log';
import { transport } from '$lib/transport';

/** Watcher-driven refreshes of one project run at most this often (with a trailing run). */
const REFRESH_MIN_MS = 500;

export interface GitStoreOptions {
	/**
	 * A remote host's project for a folder: its git routes run only in a
	 * registered project or a known worktree of one, so each call names both.
	 */
	projectOf?: (path: string) => string | undefined;
}

type Command = keyof ControlPlaneCommands;

export class GitStore {
	worktreesByProject: Record<string, WorktreeInfo[]> = $state({});
	branchByProject: Record<string, string> = $state({});
	statusByProject: Record<string, GitStatusResult> = $state({});
	logByProject: Record<string, GitLogEntry[]> = $state({});
	stashByProject: Record<string, GitStashEntry[]> = $state({});

	// Non-reactive concurrency/staleness bookkeeping
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private refreshInFlight = new Set<string>();
	/** Projects asked to refresh again while one was running. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private refreshAgain = new Set<string>();
	private trailingRefresh: Record<string, ReturnType<typeof setTimeout>> = {};
	/** The latest request per fetch and project: an older answer arriving later is dropped. */
	private fetchSeq: Record<string, number> = {};
	/** Folders git last called no repository: a refresh asks `git_info` alone until that changes. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private notRepos = new Set<string>();
	lastRefreshedAt: Record<string, number> = {};

	private readonly api: Pick<ControlPlaneTransport, 'invoke' | 'subscribe'>;
	private readonly projectOf: GitStoreOptions['projectOf'];

	constructor(
		api: Pick<ControlPlaneTransport, 'invoke' | 'subscribe'> = transport(),
		options: GitStoreOptions = {}
	) {
		this.api = api;
		this.projectOf = options.projectOf;
		void api.subscribe('project:refresh-requested', (event: ProjectRefreshRequestedEvent) => {
			void this.refreshGitState(event.projectPath);
		});
	}

	/** `command` in the folder at `path`, on this store's host. */
	inFolder<T>(command: Command, path: string, args: Record<string, unknown> = {}): Promise<T> {
		const projectPath = this.projectOf?.(path);
		const all = { path, ...args, ...(projectPath && projectPath !== path ? { projectPath } : {}) };
		return this.api.invoke(command, all as never) as Promise<T>;
	}

	private async tryInvoke<T>(
		command: Command,
		path: string,
		args: Record<string, unknown>,
		warnPrefix: string
	): Promise<T | undefined> {
		try {
			return await this.inFolder<T>(command, path, args);
		} catch (e) {
			log.warn('GitStore', warnPrefix, e);
			return undefined;
		}
	}

	/**
	 * A project's state: undefined when it failed, or a newer request for it was
	 * sent meanwhile. Only `git_info` says whether the folder is a repository
	 * (`git_stash_list` succeeds in any folder).
	 */
	private async latest<T>(
		command: Command,
		path: string,
		args: Record<string, unknown>,
		warnPrefix: string
	): Promise<T | undefined> {
		const key = `${command}\0${path}`;
		const seq = (this.fetchSeq[key] ?? 0) + 1;
		this.fetchSeq[key] = seq;
		const result = await this.inFolder<T>(command, path, args).then(
			(value) => ({ value }),
			(error: unknown) => ({ error })
		);
		if (this.fetchSeq[key] !== seq) return undefined;
		const noRepo = 'error' in result && String(result.error).includes('not a git repository');
		if (command === 'git_info') {
			if (noRepo) this.notRepos.add(path);
			else this.notRepos.delete(path);
		}
		if ('value' in result) return result.value;
		if (!noRepo) log.warn('GitStore', warnPrefix, result.error);
		return undefined;
	}

	async fetchGitInfo(projectPath: string) {
		const info = await this.latest<{ branch: string; repoRoot: string; isWorktree: boolean }>(
			'git_info',
			projectPath,
			{},
			'Not a git repo or git info failed:'
		);
		if (info) {
			this.branchByProject = { ...this.branchByProject, [projectPath]: info.branch };
		}
	}

	async fetchWorktrees(projectPath: string) {
		const wts = await this.latest<WorktreeInfo[]>(
			'list_worktrees',
			projectPath,
			{},
			'Failed to list worktrees:'
		);
		if (wts) {
			this.worktreesByProject = { ...this.worktreesByProject, [projectPath]: wts };
		}
	}

	async fetchStatus(projectPath: string) {
		const status = await this.latest<GitStatusResult>(
			'git_status',
			projectPath,
			{},
			'Failed to fetch status:'
		);
		if (status) {
			this.statusByProject = { ...this.statusByProject, [projectPath]: status };
		}
	}

	async fetchLog(projectPath: string, maxCount = 20) {
		const log = await this.latest<GitLogEntry[]>(
			'git_log',
			projectPath,
			{ maxCount },
			'Failed to fetch log:'
		);
		if (log) {
			this.logByProject = { ...this.logByProject, [projectPath]: log };
		}
	}

	async fetchStashes(projectPath: string) {
		const stashes = await this.latest<GitStashEntry[]>(
			'git_stash_list',
			projectPath,
			{},
			'Failed to fetch stashes:'
		);
		if (stashes) {
			this.stashByProject = { ...this.stashByProject, [projectPath]: stashes };
		}
	}

	async stageFiles(projectPath: string, files: string[]) {
		const ok = await this.tryInvoke<void>(
			'git_stage',
			projectPath,
			{ files },
			'Failed to stage files:'
		);
		if (ok !== undefined) {
			await this.fetchStatus(projectPath);
		}
	}

	async unstageFiles(projectPath: string, files: string[]) {
		const ok = await this.tryInvoke<void>(
			'git_unstage',
			projectPath,
			{ files },
			'Failed to unstage files:'
		);
		if (ok !== undefined) {
			await this.fetchStatus(projectPath);
		}
	}

	/** Throws with git's message (e.g. a failing pre-commit hook) so the UI can show it. */
	async commit(projectPath: string, message: string): Promise<GitCommitResult> {
		const result = await this.inFolder<GitCommitResult>('git_commit', projectPath, { message });
		await Promise.all([this.fetchStatus(projectPath), this.fetchLog(projectPath)]);
		return result;
	}

	async checkoutBranch(projectPath: string, branch: string) {
		await this.inFolder('git_checkout_branch', projectPath, { branch });
		await this.refreshGitState(projectPath);
	}

	// Stash/discard throw so the UI can report git's error (e.g. a pop that conflicts)
	async stashPush(projectPath: string, message?: string) {
		await this.inFolder('git_stash_push', projectPath, { message });
		await Promise.all([this.fetchStatus(projectPath), this.fetchStashes(projectPath)]);
	}

	async stashPop(projectPath: string, index: number) {
		try {
			await this.inFolder('git_stash_pop', projectPath, { index });
		} finally {
			// A conflicting pop still changes the working tree
			await Promise.all([this.fetchStatus(projectPath), this.fetchStashes(projectPath)]);
		}
	}

	async stashDrop(projectPath: string, index: number) {
		await this.inFolder('git_stash_drop', projectPath, { index });
		await this.fetchStashes(projectPath);
	}

	async discardFile(projectPath: string, file: string) {
		await this.inFolder('git_discard_file', projectPath, { file });
		await this.fetchStatus(projectPath);
	}

	async fetch(projectPath: string) {
		await this.inFolder('git_fetch', projectPath);
		await this.fetchStatus(projectPath);
	}

	async pull(projectPath: string) {
		await this.inFolder('git_pull', projectPath);
		await Promise.all([
			this.fetchStatus(projectPath),
			this.fetchLog(projectPath),
			this.fetchGitInfo(projectPath)
		]);
	}

	async push(projectPath: string, setUpstream = false) {
		await this.inFolder('git_push', projectPath, { setUpstream });
		await this.fetchStatus(projectPath);
	}

	/**
	 * Requests during a refresh, or within `REFRESH_MIN_MS` of one, coalesce into
	 * one trailing refresh: the last event of a burst is the one that matters.
	 */
	async refreshGitState(projectPath: string) {
		if (this.refreshInFlight.has(projectPath)) {
			this.refreshAgain.add(projectPath);
			return;
		}
		const wait = REFRESH_MIN_MS - (Date.now() - (this.lastRefreshedAt[projectPath] ?? 0));
		if (wait > 0) {
			this.trailingRefresh[projectPath] ??= setTimeout(() => {
				delete this.trailingRefresh[projectPath];
				void this.refreshGitState(projectPath);
			}, wait);
			return;
		}
		this.refreshInFlight.add(projectPath);
		try {
			const wasRepo = !this.notRepos.has(projectPath);
			if (!wasRepo) await this.fetchGitInfo(projectPath);
			if (!this.notRepos.has(projectPath)) {
				await Promise.all([
					wasRepo && this.fetchGitInfo(projectPath),
					this.fetchWorktrees(projectPath),
					this.fetchStatus(projectPath),
					this.fetchLog(projectPath),
					this.fetchStashes(projectPath)
				]);
			}
			this.lastRefreshedAt[projectPath] = Date.now();
		} finally {
			this.refreshInFlight.delete(projectPath);
			if (this.refreshAgain.delete(projectPath)) void this.refreshGitState(projectPath);
		}
	}

	async showFiles(projectPath: string, sha: string): Promise<GitCommitFile[]> {
		const files = await this.tryInvoke<GitCommitFile[]>(
			'git_show_files',
			projectPath,
			{ sha },
			'Failed to show files:'
		);
		return files ?? [];
	}

	async revert(projectPath: string, sha: string): Promise<GitCommitResult | null> {
		try {
			const result = await this.inFolder<GitCommitResult>('git_revert', projectPath, { sha });
			await Promise.all([this.fetchStatus(projectPath), this.fetchLog(projectPath)]);
			return result;
		} catch (e) {
			log.warn('GitStore', 'Failed to revert:', e);
			throw e;
		}
	}

	async createBranch(projectPath: string, name: string, checkout = true) {
		await this.inFolder('git_create_branch', projectPath, { name, checkout });
		await this.refreshGitState(projectPath);
	}

	async commitAmend(projectPath: string, message: string): Promise<GitCommitResult> {
		const result = await this.inFolder<GitCommitResult>('git_commit_amend', projectPath, {
			message
		});
		await Promise.all([this.fetchStatus(projectPath), this.fetchLog(projectPath)]);
		return result;
	}

	async refreshAll(projectPaths: string[]) {
		await Promise.all(projectPaths.map((p) => this.refreshGitState(p)));
	}
}
