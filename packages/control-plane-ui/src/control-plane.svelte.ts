import type { ControlPlaneTransport } from '@workbench/transport';
import type {
	BranchInfo,
	CloneProjectRequest,
	CreateFolderRequest,
	FolderListing,
	GitHubRepo,
	ProjectConfig,
	ProjectEdit,
	SentryProjectRef,
	WorktreeInfo
} from '@workbench/types';
import { claimSentryLinks } from './sentry/sentry-view.ts';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Transport-driven control-plane state for a remote client's sidebar. Works against any
 * {@link ControlPlaneTransport} — the desktop app's local Tauri transport or a
 * remote `workbench-server` over HTTP. Covers the operations a remote client
 * needs: list, add, edit and remove projects, view/create worktrees and their
 * GitHub links. No terminal IO.
 */
export class ControlPlaneStore {
	private transport: ControlPlaneTransport;

	projects = $state<ProjectConfig[]>([]);
	/** Worktrees per project path, loaded on demand. */
	worktrees = $state<Record<string, WorktreeInfo[]>>({});
	/** Why a project's worktrees couldn't be loaded, by path; unset for a folder that isn't a git repo. */
	worktreeErrors = $state<Record<string, string>>({});
	/** The real path of the checkout each project's folder is in, by project path, loaded on demand. */
	repoRoots = $state<Record<string, string>>({});
	/** GitHub web URL per project path (null when it has none), loaded on demand. */
	githubUrls = $state<Record<string, string | null>>({});
	loading = $state(false);
	error = $state<string | null>(null);

	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private githubUrlsInFlight = new Set<string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private worktreesRequested = new Set<string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal bookkeeping only
	private worktreesInFlight = new Set<string>();
	private worktreeCalls = 0;
	/** The newest call whose answer counts, by path: an older one can't undo what came after it. */
	private worktreesAsOf: Record<string, number> = {};
	private projectCalls = 0;
	/** The newest call whose list was taken. */
	private projectsAsOf = 0;
	/** Project edits saved so far. */
	private projectEdits = 0;
	/** Calls started so far, and how many had started when `error` was set. */
	private runs = 0;
	private errorAt = 0;

	constructor(transport: ControlPlaneTransport) {
		this.transport = transport;
	}

	/** Only a call started after the last failure clears it, so a concurrent success can't hide it. */
	private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
		const run = ++this.runs;
		try {
			const result = await fn();
			if (run > this.errorAt) this.error = null;
			return result;
		} catch (e) {
			this.error = messageOf(e);
			this.errorAt = this.runs;
			return undefined;
		}
	}

	async refresh() {
		this.loading = true;
		await Promise.all([
			this.loadProjects(),
			...Object.keys(this.githubUrls).map((path) => this.fetchGithubUrl(path)),
			...[...this.worktreesRequested].map((path) => this.fetchWorktrees(path))
		]);
		this.loading = false;
	}

	/** Answers whether the list was read. One asked for before an edit was saved may miss it, so it's read again. */
	async loadProjects(): Promise<boolean> {
		const call = ++this.projectCalls;
		const edits = this.projectEdits;
		const projects = await this.run(() => this.transport.invoke('list_projects', undefined));
		if (!projects) return false;
		if (edits !== this.projectEdits) return this.loadProjects();
		if (call < this.projectsAsOf) return true;
		this.projectsAsOf = call;
		this.projects = projects;
		return true;
	}

	private edited(projects: ProjectConfig[]): void {
		this.projectEdits += 1;
		this.projects = projects;
	}

	/** The project edits throw, so the form that sent one can show why it failed. */
	async addProject(edit: ProjectEdit): Promise<ProjectConfig> {
		return this.added(await this.transport.invoke('add_project', { edit }));
	}

	/** `project` saved on the server; a refresh that overlapped may have listed it already. */
	private added(project: ProjectConfig): ProjectConfig {
		this.edited([...this.projects.filter((p) => p.path !== project.path), project]);
		return project;
	}

	async updateProject(edit: ProjectEdit): Promise<ProjectConfig> {
		const project = await this.transport.invoke('update_project', { edit });
		this.edited(this.projects.map((p) => (p.path === project.path ? project : p)));
		return project;
	}

	/** Links a Sentry project to the project at `path`, off any other that had it. */
	async linkSentry(path: string, { server, org, project }: SentryProjectRef): Promise<void> {
		const link = { server, org, project };
		const owner = await this.transport.invoke('link_sentry_project', { path, link });
		this.edited(
			claimSentryLinks(this.projects, owner).map((p) => (p.path === owner.path ? owner : p))
		);
	}

	async removeProject(path: string): Promise<void> {
		await this.transport.invoke('remove_project', { path });
		this.edited(this.projects.filter((p) => p.path !== path));
	}

	/** The subfolders of `path` on the server's machine (its home folder when absent). */
	listFolders(path?: string): Promise<FolderListing> {
		return this.transport.invoke('list_folders', path ? { path } : {});
	}

	/** An empty folder on the server's machine (not yet a project); answers its path. */
	createFolder(request: CreateFolderRequest): Promise<string> {
		return this.transport.invoke('create_folder', { request });
	}

	/** Clones a repository on the server's machine and adds it as a project. */
	async cloneProject(request: CloneProjectRequest): Promise<ProjectConfig> {
		return this.added(await this.transport.invoke('clone_project', { request }));
	}

	/** The repositories the server's `gh` login reaches. */
	listGithubRepos(): Promise<GitHubRepo[]> {
		return this.transport.invoke('github_list_repos', undefined);
	}

	async loadWorktrees(projectPath: string) {
		this.worktreesRequested.add(projectPath);
		await this.run(() => this.listWorktrees(projectPath));
	}

	private async listWorktrees(projectPath: string) {
		const call = ++this.worktreeCalls;
		const list = await this.transport.invoke('list_worktrees', { path: projectPath });
		if (call <= (this.worktreesAsOf[projectPath] ?? 0)) return;
		this.worktreesAsOf[projectPath] = call;
		this.setWorktrees(projectPath, list);
	}

	private setWorktrees(projectPath: string, list: WorktreeInfo[]) {
		this.worktrees = { ...this.worktrees, [projectPath]: list };
		const { [projectPath]: _, ...errors } = this.worktreeErrors;
		this.worktreeErrors = errors;
	}

	/** A worktree was made or removed: a listing asked for before that is out of date. */
	private worktreesChanged(projectPath: string) {
		this.worktreesAsOf[projectPath] = this.worktreeCalls;
	}

	/** Loads once per path, quietly: a folder that isn't a git repo has no worktrees, not an error.
	 *  Any other failure leaves the path unset with its `worktreeErrors`, so another call tries
	 *  again. `refresh()` re-fetches every path asked for. */
	async ensureWorktrees(projectPath: string) {
		if (!(projectPath in this.worktrees)) await this.refreshWorktrees(projectPath);
	}

	/** As `ensureWorktrees`, but asks again for a loaded path too, which keeps its list until the
	 *  answer: a session can have switched branch since. */
	async refreshWorktrees(projectPath: string) {
		if (this.worktreesInFlight.has(projectPath)) return;
		this.worktreesRequested.add(projectPath);
		this.worktreesInFlight.add(projectPath);
		await this.fetchWorktrees(projectPath);
		this.worktreesInFlight.delete(projectPath);
	}

	private async fetchWorktrees(projectPath: string) {
		try {
			await this.listWorktrees(projectPath);
		} catch (e) {
			if (this.worktrees[projectPath]) return;
			const message = messageOf(e);
			if (/not a git repository/i.test(message)) this.setWorktrees(projectPath, []);
			else this.worktreeErrors = { ...this.worktreeErrors, [projectPath]: message };
		}
	}

	/** Loads once per path; quiet, and a failure (no git repo, no answer) leaves it to a later call. */
	async loadRepoRoot(projectPath: string) {
		if (projectPath in this.repoRoots) return;
		try {
			const { repoRoot } = await this.transport.invoke('git_info', { path: projectPath });
			this.repoRoots = { ...this.repoRoots, [projectPath]: repoRoot };
		} catch {
			// Unknown stays unset.
		}
	}

	/** Loads once per path; `refresh()` re-fetches the loaded ones. */
	async loadGithubUrl(projectPath: string) {
		if (!(projectPath in this.githubUrls)) await this.fetchGithubUrl(projectPath);
	}

	/** Best-effort, so it never sets `error`: a failed request keeps what was cached
	 *  (nothing, the first time) and a later call retries. */
	private async fetchGithubUrl(projectPath: string) {
		if (this.githubUrlsInFlight.has(projectPath)) return;
		this.githubUrlsInFlight.add(projectPath);
		try {
			const remote = await this.transport.invoke('github_get_remote', { path: projectPath });
			this.githubUrls = { ...this.githubUrls, [projectPath]: remote?.htmlUrl ?? null };
		} catch {
			// Unreachable server: keep the cached value.
		} finally {
			this.githubUrlsInFlight.delete(projectPath);
		}
	}

	/** A new branch's worktree; a failure lands in `error`. */
	createWorktree(projectPath: string, branch: string) {
		return this.run(() => this.addWorktree(projectPath, branch, true));
	}

	/** Checks out `branch` (made when `newBranch`) in a new worktree and answers its path, spelled as
	 *  the list has it: the host takes no other spelling (a project behind a symlink has two).
	 *  Throws, so the form that asked can show why. The host picks the base and folder. */
	async addWorktree(projectPath: string, branch: string, newBranch: boolean): Promise<string> {
		const path = await this.transport.invoke('create_worktree', {
			request: { repoPath: projectPath, branch, newBranch }
		});
		this.worktreesChanged(projectPath);
		await this.loadWorktrees(projectPath);
		return this.worktrees[projectPath]?.find((w) => w.branch === branch)?.path ?? path;
	}

	/** Removes a worktree's folder (and, asked, its branch: `git branch -d`, so unmerged work stays).
	 *  Throws, so a refusal (uncommitted changes without `force`) can be shown. */
	async removeWorktree(
		projectPath: string,
		worktreePath: string,
		{ force = false, deleteBranch = false } = {}
	): Promise<{ branchDeleted?: boolean } | null> {
		const removed = await this.transport.invoke('remove_worktree', {
			repoPath: projectPath,
			worktreePath,
			force,
			deleteBranch
		});
		this.worktreesChanged(projectPath);
		this.worktrees = {
			...this.worktrees,
			[projectPath]: (this.worktrees[projectPath] ?? []).filter((w) => w.path !== worktreePath)
		};
		void this.loadWorktrees(projectPath);
		return removed;
	}

	listBranches(projectPath: string): Promise<BranchInfo[]> {
		return this.transport.invoke('list_branches', { path: projectPath });
	}
}
