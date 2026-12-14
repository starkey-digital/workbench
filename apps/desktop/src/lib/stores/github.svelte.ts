import type {
	GitHubBranchRuns,
	GitHubBranchStatus,
	GitHubCheckDetail,
	GitHubCheckTransitionEvent,
	GitHubPR,
	GitHubProjectStatus,
	GitHubProjectStatusEvent,
	ProjectRefreshRequestedEvent,
	GitHubRemote,
	ProjectConfig
} from '$types/workbench';
import type { ControlPlaneTransport } from '@workbench/transport';
import { getClaudeSessionStore, getGitStore, getProjectStore, getWorkspaceStore } from './context';
import type { ClaudeSessionStore } from './claudeSessions.svelte';
import type { GitStore } from './git.svelte';
import type { WorkspaceStore } from './workspaces.svelte';
import { log } from '$lib/log';
import { transport } from '$lib/transport';
import { serial } from '$lib/utils/serial';

type CheckNotification = {
	name: string;
	bucket: 'pass' | 'fail';
	projectPath: string;
	prNumber: number;
};

/**
 * Local file edits can't change GitHub state, so they must never cost an API call.
 * The same event still drives the (local, free) git refresh in GitStore.
 */
const EDIT_ONLY_TRIGGERS = new Set([
	'post-tool-use-write',
	'post-tool-use-edit',
	'post-tool-use-notebook-edit'
]);

/** Floor between hook/watcher-driven GitHub fetches for a given project. */
const HOOK_REFRESH_THROTTLE_MS = 60_000;
const TRACKED_RETRY_MS = 15_000;
const TRACKED_RETRY_MAX_MS = 10 * 60_000;
/** A remote host's shown project is re-fetched this often, as the desktop's poller does. */
const REMOTE_POLL_MS = 90_000;
const REMOTE_PENDING_POLL_MS = 15_000;

export type PrCommand =
	| 'github_checkout_pr'
	| 'github_fetch_pr_branch'
	| 'github_update_pr_branch'
	| 'github_mark_pr_ready'
	| 'github_merge_pr';

export interface GitHubStoreDeps {
	workspaces: Pick<WorkspaceStore, 'activeWorkspace' | 'activeWorkspaceId' | 'resolvedBranch'>;
	git: Pick<GitStore, 'branchByProject' | 'worktreesByProject'>;
	sessions: Pick<ClaudeSessionStore, 'activeSessionsByProject'>;
	projects: { readonly projects: ProjectConfig[] };
	api?: Pick<ControlPlaneTransport, 'invoke' | 'subscribe'>;
	/** A remote host: it has no poller or events, so status is fetched and applied here. */
	remote?: boolean;
}

/** This machine's stores, from context: call during component init. */
function contextDeps(): GitHubStoreDeps {
	return {
		workspaces: getWorkspaceStore(),
		git: getGitStore(),
		sessions: getClaudeSessionStore(),
		projects: getProjectStore()
	};
}

export class GitHubStore {
	private readonly workspaces: GitHubStoreDeps['workspaces'];
	private readonly git: GitHubStoreDeps['git'];
	private readonly sessions: GitHubStoreDeps['sessions'];
	private readonly projects: GitHubStoreDeps['projects'];
	private readonly api: NonNullable<GitHubStoreDeps['api']>;
	private readonly remote: boolean;

	ghAvailable: boolean | null = $state(null);
	remoteByProject: Record<string, GitHubRemote | null> = $state({});
	prsByProject: Record<string, GitHubPR[]> = $state({});
	branchRunsByProject: Record<string, Record<string, GitHubBranchRuns>> = $state({});

	// Sidebar state
	private _overrideTarget: { projectPath: string; branch: string } | null = $state(null);
	private _overrideForWorkspaceId: string | null = $state(null);
	checksByPr: Record<string, GitHubCheckDetail[]> = $state({});

	/** The active workspace's own branch, ignoring any sidebar override */
	readonly activeTarget = $derived.by(() => {
		const ws = this.workspaces.activeWorkspace;
		if (!ws) return null;
		const branch = this.workspaces.resolvedBranch(ws) ?? null;
		if (!branch) return null;
		return { projectPath: ws.projectPath, branch };
	});

	/** True while the sidebar shows a branch picked by the user (valid only for current workspace) */
	readonly sidebarOverridden = $derived.by(
		() =>
			this._overrideTarget !== null &&
			this._overrideForWorkspaceId === this.workspaces.activeWorkspaceId
	);

	/** Derived sidebar target: override or active workspace */
	readonly sidebarTarget = $derived(
		this.sidebarOverridden ? this._overrideTarget : this.activeTarget
	);

	/** PR matching the current sidebar target branch */
	readonly sidebarPr = $derived.by((): GitHubPR | null => {
		const target = this.sidebarTarget;
		if (!target) return null;
		const prs = this.prsByProject[target.projectPath] ?? [];
		return prs.find((p) => p.headRefName === target.branch) ?? null;
	});

	/** Branch workflow runs for the current sidebar target */
	readonly sidebarBranchRuns = $derived.by((): GitHubBranchRuns | null => {
		const target = this.sidebarTarget;
		if (!target) return null;
		return this.branchRunsByProject[target.projectPath]?.[target.branch] ?? null;
	});

	/** PR checks for the current sidebar PR */
	readonly sidebarChecks = $derived.by((): GitHubCheckDetail[] => {
		const target = this.sidebarTarget;
		const pr = this.sidebarPr;
		if (!target || !pr) return [];
		return this.checksByPr[this.prKey(target.projectPath, pr.number)] ?? [];
	});

	/** Overall CI state for the sidebar target: its PR's checks, else its branch runs */
	readonly sidebarChecksOverall = $derived(
		this.sidebarPr?.checksStatus.overall ?? this.sidebarBranchRuns?.status.overall ?? 'none'
	);

	/** Derived list of branches with active AI sessions */
	readonly activeBranches = $derived.by(() => {
		if (this.ghAvailable === false) return [];
		const sessionsByProject = this.sessions.activeSessionsByProject;
		const branches: Array<{ projectPath: string; branch: string }> = [];
		for (const project of this.projects.projects) {
			const hasSessions = (sessionsByProject[project.path]?.length ?? 0) > 0;
			if (!hasSessions) continue;
			const branch = this.git.branchByProject[project.path];
			if (branch) {
				branches.push({ projectPath: project.path, branch });
			}
			const worktrees = (this.git.worktreesByProject[project.path] ?? []).filter(
				(wt) => !wt.isMain
			);
			for (const wt of worktrees) {
				if (wt.branch) {
					branches.push({ projectPath: project.path, branch: wt.branch });
				}
			}
		}
		return branches;
	});

	readonly trackedProjectPaths = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain utility set for dedupe
		const seen = new Set<string>();
		for (const { projectPath } of this.activeBranches) {
			seen.add(projectPath);
		}
		return Array.from(seen);
	});

	// Notification callback — registered by consumer (App.svelte), called directly on transitions
	private onCheckCompleteCallback: ((notification: CheckNotification) => void) | null = null;

	// Not reactive — internal bookkeeping only
	private trackedProjectsFingerprint = '';
	private trackedSync = serial();
	private trackedRetry: ReturnType<typeof setTimeout> | undefined;
	private trackedRetryMs = TRACKED_RETRY_MS;
	lastRefreshedAt: Record<string, number> = {};
	private lastHookRefreshAt: Record<string, number> = {};
	private pendingHookRefresh: Record<string, ReturnType<typeof setTimeout>> = {};

	constructor(deps: GitHubStoreDeps = contextDeps()) {
		this.workspaces = deps.workspaces;
		this.git = deps.git;
		this.sessions = deps.sessions;
		this.projects = deps.projects;
		this.api = deps.api ?? transport();
		this.remote = deps.remote ?? false;
		void this.api.subscribe('project:refresh-requested', (event: ProjectRefreshRequestedEvent) => {
			this.handleRefreshRequest(event);
		});
		void this.api.subscribe('github:project-status', (event: GitHubProjectStatusEvent) => {
			this.applyProjectStatus(event.projectPath, event.status);
		});
		void this.api.subscribe('github:check-transition', (event: GitHubCheckTransitionEvent) => {
			const callback = this.onCheckCompleteCallback;
			if (!callback) return;
			callback({
				name: event.name,
				bucket: event.bucket,
				projectPath: event.projectPath,
				prNumber: event.prNumber
			});
		});
	}

	async checkGhAvailable(): Promise<boolean> {
		if (this.ghAvailable !== null) return this.ghAvailable;
		try {
			const available = await this.api.invoke('github_is_available', undefined);
			this.ghAvailable = available;
			return available;
		} catch {
			// A remote host may just be unreachable or slow: ask again on the next poll.
			if (!this.remote) this.ghAvailable = false;
			return false;
		}
	}

	getBranchStatus(projectPath: string, branch: string): GitHubBranchStatus | undefined {
		const prs = this.prsByProject[projectPath];
		if (!prs) return undefined;
		const pr = prs.find((p) => p.headRefName === branch) ?? null;
		const remote = this.remoteByProject[projectPath] ?? null;
		const branchRuns = this.branchRunsByProject[projectPath]?.[branch] ?? null;
		return { pr, remote, branchRuns };
	}

	getRemoteUrl(projectPath: string): string | null {
		return this.remoteByProject[projectPath]?.htmlUrl ?? null;
	}

	/**
	 * Throttle hook/watcher-driven fetches to one per project per window, but keep a
	 * trailing edge: in a stage → commit → push burst the *last* event is the one that
	 * changed GitHub state, so dropping it would leave the UI stale until the slow poll.
	 * Explicit user actions call `refreshProject` directly and are never throttled.
	 */
	private handleRefreshRequest(payload: ProjectRefreshRequestedEvent): void {
		if (EDIT_ONLY_TRIGGERS.has(payload.trigger)) return;
		const { projectPath } = payload;
		const elapsed = Date.now() - (this.lastHookRefreshAt[projectPath] ?? 0);

		if (elapsed >= HOOK_REFRESH_THROTTLE_MS) {
			void this.runHookRefresh(projectPath);
			return;
		}
		if (this.pendingHookRefresh[projectPath]) return;
		this.pendingHookRefresh[projectPath] = setTimeout(() => {
			delete this.pendingHookRefresh[projectPath];
			void this.runHookRefresh(projectPath);
		}, HOOK_REFRESH_THROTTLE_MS - elapsed);
	}

	private async runHookRefresh(projectPath: string): Promise<void> {
		// Stamp only once a fetch can actually happen — otherwise an event arriving
		// during the startup `gh` probe burns the whole window on a no-op.
		if (this.ghAvailable !== true) return;
		this.lastHookRefreshAt[projectPath] = Date.now();
		await this.refreshProject(projectPath);
	}

	async refreshProject(projectPath: string): Promise<void> {
		// A remote host is asked first: its sidebar may show before anything probes it.
		if (this.remote ? !(await this.checkGhAvailable()) : this.ghAvailable !== true) return;
		try {
			if (this.remote) {
				const status = await this.api.invoke('github_project_status', { projectPath });
				this.applyProjectStatus(projectPath, status);
			} else {
				await this.api.invoke('github_refresh_project', { projectPath });
			}
			this.lastRefreshedAt[projectPath] = Date.now();
		} catch (e) {
			log.warn('GitHubStore', 'Failed to request project refresh:', e);
		}
	}

	/** One change to a PR (or its branch); throws with `gh`'s message. */
	async prAction(
		command: PrCommand,
		projectPath: string,
		prNumber: number,
		extra: Record<string, unknown> = {}
	): Promise<void> {
		await this.api.invoke(command, { projectPath, prNumber, ...extra } as never);
	}

	/** Re-run workflow runs, then refresh the project once for the whole batch. */
	async rerunWorkflows(projectPath: string, runIds: number[]): Promise<void> {
		try {
			await Promise.all(
				runIds.map((runId) => this.api.invoke('github_rerun_workflow', { projectPath, runId }))
			);
		} finally {
			await this.refreshProject(projectPath);
		}
	}

	private applyProjectStatus(projectPath: string, status: GitHubProjectStatus): void {
		if (this.ghAvailable === false) return;
		this.remoteByProject = { ...this.remoteByProject, [projectPath]: status.remote };
		this.prsByProject = { ...this.prsByProject, [projectPath]: status.prs };
		this.branchRunsByProject = {
			...this.branchRunsByProject,
			[projectPath]: status.branchRuns
		};

		const prefix = `${projectPath}::`;
		const nextChecksByPr = { ...this.checksByPr };
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain utility set for key tracking
		const incomingKeys = new Set<string>();

		for (const [prNum, checks] of Object.entries(status.prChecks)) {
			const prNumber = Number(prNum);
			if (!Number.isFinite(prNumber)) continue;
			const key = this.prKey(projectPath, prNumber);
			incomingKeys.add(key);
			nextChecksByPr[key] = checks;
		}

		for (const key of Object.keys(nextChecksByPr)) {
			if (key.startsWith(prefix) && !incomingKeys.has(key)) {
				delete nextChecksByPr[key];
			}
		}

		this.checksByPr = nextChecksByPr;
	}

	/** One send at a time, each of the set as it is then, so the newest set lands last. */
	syncTrackedProjects(): Promise<void> {
		return this.trackedSync(() => this.sendTrackedProjects());
	}

	private async sendTrackedProjects(): Promise<void> {
		if (this.ghAvailable !== true || this.remote) return;
		const projectPaths = this.trackedProjectPaths.slice().sort();
		const fingerprint = projectPaths.join('\n');
		if (fingerprint === this.trackedProjectsFingerprint) return;
		try {
			await this.api.invoke('github_set_tracked_projects', { projectPaths });
			this.trackedProjectsFingerprint = fingerprint;
			clearTimeout(this.trackedRetry);
			this.trackedRetryMs = TRACKED_RETRY_MS;
		} catch (e) {
			log.warn('GitHubStore', 'Failed to sync tracked projects:', e);
			// The set may not change again for a long while, so try again on our own,
			// backing off while it keeps failing.
			clearTimeout(this.trackedRetry);
			this.trackedRetry = setTimeout(() => void this.syncTrackedProjects(), this.trackedRetryMs);
			this.trackedRetryMs = Math.min(this.trackedRetryMs * 2, TRACKED_RETRY_MAX_MS);
		}
	}

	// --- PR checks / sidebar ---

	private prKey(projectPath: string, prNumber: number): string {
		return `${projectPath}::${prNumber}`;
	}

	onCheckComplete(callback: (notification: CheckNotification) => void): void {
		this.onCheckCompleteCallback = callback;
	}

	getPrChecks(projectPath: string, prNumber: number): GitHubCheckDetail[] | undefined {
		return this.checksByPr[this.prKey(projectPath, prNumber)];
	}

	showBranch(projectPath: string, branch: string): void {
		this._overrideTarget = { projectPath, branch };
		this._overrideForWorkspaceId = this.workspaces.activeWorkspaceId;
		void this.refreshProject(projectPath);
	}

	clearSidebarOverride(): void {
		this._overrideTarget = null;
		this._overrideForWorkspaceId = null;
	}

	/**
	 * A remote host's stand-in for the desktop's poller: the shown project, every
	 * 90s, every 15s while its checks run. Call it on a timer while the sidebar shows.
	 */
	async pollShown(): Promise<void> {
		const path = this.sidebarTarget?.projectPath;
		if (!path || !(await this.checkGhAvailable())) return;
		const every = this.sidebarChecksOverall === 'pending' ? REMOTE_PENDING_POLL_MS : REMOTE_POLL_MS;
		if (Date.now() - (this.lastRefreshedAt[path] ?? 0) >= every) await this.refreshProject(path);
	}

	/** Call after projects load — checks gh availability, then fetches status per project */
	async initForProjects(projectPaths: string[]): Promise<void> {
		const available = await this.checkGhAvailable();
		if (!available) return;

		// Polling stays on projects with sessions; every project's status is fetched once.
		await this.syncTrackedProjects();
		await Promise.all(projectPaths.map((p) => this.refreshProject(p)));
	}
}
