/**
 * Control-plane transport abstraction.
 *
 * The same control-plane UI (project list, worktree creation, session spawn) can
 * run against two backends:
 *  - {@link TauriTransport} — the local desktop app, talking to the Rust backend
 *    over Tauri IPC.
 *  - {@link HttpTransport} — a remote `workbench-server`, talking over HTTP +
 *    WebSocket (used by the mobile app and by the desktop in "remote" mode).
 *
 * It deliberately covers the **control plane only**. Terminal IO goes over the
 * server's terminal WebSocket and is NOT part of this interface. Use
 * {@link Capabilities.terminalIO} to feature-detect.
 */

import type {
	BranchInfo,
	CloneProjectRequest,
	CodexNotifyEvent,
	CreateFolderRequest,
	DiscoveredClaudeSession,
	FolderListing,
	GitCommitFile,
	GitCommitResult,
	GitHubCheckTransitionEvent,
	GitHubProjectStatus,
	GitHubProjectStatusEvent,
	GitHubRemote,
	GitHubRepo,
	GitInfo,
	GitLogEntry,
	GitStashEntry,
	GitStatusResult,
	HostUpdateStarted,
	HostUpdateStatus,
	MergePrOptions,
	PackageInfo,
	ProjectConfig,
	ProjectEdit,
	ProjectRefreshRequestedEvent,
	SentryAccountInfo,
	SentryIssueDetail,
	SentryIssueTarget,
	SentryOverview,
	SentryPeriod,
	SentryProjectRef,
	SentryStatus,
	WorkspaceCommand,
	WorkspaceCommandResult,
	WorktreeInfo
} from '@workbench/types';
import type { WorkspaceStreamHandlers } from './workspace.ts';

/** A control-plane command name and its argument/result shapes. */
export interface ControlPlaneCommands {
	list_projects: { args: void; result: ProjectConfig[] };
	save_projects: { args: { projects: ProjectConfig[] }; result: void };
	/** Server only: register one folder; answers the saved project. */
	add_project: { args: { edit: ProjectEdit }; result: ProjectConfig };
	/** Server only: rename/regroup/re-account one project; its path stays. */
	update_project: { args: { edit: ProjectEdit }; result: ProjectConfig };
	/** Server only: close its workspaces and unregister it; the folder stays. */
	remove_project: { args: { path: string }; result: void };
	/** Server only: the subfolders of `path` (the host's home when absent). */
	list_folders: { args: { path?: string }; result: FolderListing };
	/** Server only: make an empty folder (not yet a project); answers its path. */
	create_folder: { args: { request: CreateFolderRequest }; result: string };
	/** Server only: clone a repository on the host and register it. */
	clone_project: { args: { request: CloneProjectRequest }; result: ProjectConfig };
	/** The repositories the host's `gh` login reaches. */
	github_list_repos: { args: void; result: GitHubRepo[] };
	list_worktrees: { args: { path: string }; result: WorktreeInfo[] };
	create_worktree: { args: { request: unknown }; result: string };
	remove_worktree: {
		args: { repoPath: string; worktreePath: string; force: boolean; deleteBranch: boolean };
		/** Absent from hosts that predate `deleteBranch`. */
		result: { branchDeleted?: boolean } | null;
	};
	list_branches: { args: { path: string }; result: BranchInfo[] };
	git_info: { args: { path: string }; result: GitInfo };
	git_status: { args: { path: string; projectPath?: string }; result: GitStatusResult };
	git_file_diff: {
		args: { path: string; projectPath?: string; file: string; staged: boolean };
		result: string;
	};
	/** `null` when the folder has no GitHub `origin`. */
	github_get_remote: { args: { path: string }; result: GitHubRemote | null };
	discover_claude_sessions: { args: { projectPath: string }; result: DiscoveredClaudeSession[] };
	discover_codex_sessions: { args: { projectPath: string }; result: DiscoveredClaudeSession[] };
	load_claude_settings: { args: { scope: string; projectPath?: string }; result: unknown };
	load_workbench_settings: { args: void; result: unknown };
	/** The host's account for new Claude sessions (`null`: the default login); changes only that setting. */
	set_active_claude_account: { args: { id: string | null }; result: void };
	/** Server only: the app hosting it (the desktop). 501 from a standalone server. */
	host_update_status: { args: { fresh?: boolean } | void; result: HostUpdateStatus };
	/** Server only: install the reviewed `version`; the host restarts. 501 from a standalone server. */
	host_update_install: { args: { version?: string } | void; result: HostUpdateStarted };

	// Sentry, read by the backend with its saved accounts; their tokens stay there.
	sentry_accounts: { args: void; result: SentryAccountInfo[] };
	sentry_overview: {
		args: { period: SentryPeriod; environment: string | null };
		result: SentryOverview;
	};
	sentry_issue: { args: SentryIssueTarget; result: SentryIssueDetail };
	sentry_set_status: { args: SentryIssueTarget & { status: SentryStatus }; result: void };
	/** Writes the issue out on that machine; answers the prompt for a session on it. */
	sentry_fix_prompt: { args: SentryIssueTarget; result: string };
	/** Server only: link a Sentry project to the project at `path`, off any other; answers the project. */
	link_sentry_project: {
		args: { path: string; link: SentryProjectRef };
		result: ProjectConfig;
	};

	// The right sidebar (git, GitHub, Scripts). `path` is the folder (a project or
	// one of its worktrees); a remote client also sends `projectPath` when they differ.
	git_log: { args: GitTarget & { maxCount?: number }; result: GitLogEntry[] };
	git_stash_list: { args: GitTarget; result: GitStashEntry[] };
	git_show_files: { args: GitTarget & { sha: string }; result: GitCommitFile[] };
	git_stage: { args: GitTarget & { files: string[] }; result: unknown };
	git_unstage: { args: GitTarget & { files: string[] }; result: unknown };
	git_commit: { args: GitTarget & { message: string }; result: GitCommitResult };
	git_commit_amend: { args: GitTarget & { message: string }; result: GitCommitResult };
	git_revert: { args: GitTarget & { sha: string }; result: GitCommitResult };
	git_checkout_branch: { args: GitTarget & { branch: string }; result: unknown };
	git_create_branch: { args: GitTarget & { name: string; checkout: boolean }; result: unknown };
	git_stash_push: { args: GitTarget & { message?: string }; result: unknown };
	git_stash_pop: { args: GitTarget & { index: number }; result: unknown };
	git_stash_drop: { args: GitTarget & { index: number }; result: unknown };
	git_discard_file: { args: GitTarget & { file: string }; result: unknown };
	git_fetch: { args: GitTarget; result: unknown };
	git_pull: { args: GitTarget; result: unknown };
	git_push: { args: GitTarget & { setUpstream: boolean }; result: unknown };
	get_package_info: { args: GitTarget; result: PackageInfo | null };
	github_is_available: { args: void; result: boolean };
	/** Server only: the project's PRs, runs and checks (the desktop's poller emits them instead). */
	github_project_status: { args: { projectPath: string }; result: GitHubProjectStatus };
	/** Desktop only: fetch now and emit `github:project-status`. */
	github_refresh_project: { args: { projectPath: string }; result: unknown };
	/** Desktop only: the projects its poller follows. */
	github_set_tracked_projects: { args: { projectPaths: string[] }; result: unknown };
	github_rerun_workflow: { args: { projectPath: string; runId: number }; result: unknown };
	github_checkout_pr: { args: { projectPath: string; prNumber: number }; result: unknown };
	github_fetch_pr_branch: {
		args: { projectPath: string; prNumber: number; branch: string };
		result: unknown;
	};
	github_update_pr_branch: { args: { projectPath: string; prNumber: number }; result: unknown };
	github_mark_pr_ready: { args: { projectPath: string; prNumber: number }; result: unknown };
	github_merge_pr: {
		args: { projectPath: string; prNumber: number; options: MergePrOptions };
		result: unknown;
	};
}

/** A folder git runs in, and the project it belongs to when that is another. */
export type GitTarget = { path: string; projectPath?: string };

/** Control-plane events streamed from the backend (NOT `terminal:data/exit`). */
export interface ControlPlaneEvents {
	'project:refresh-requested': ProjectRefreshRequestedEvent;
	'codex:notify': CodexNotifyEvent;
	/** Desktop only: its GitHub poller's fetches. */
	'github:project-status': GitHubProjectStatusEvent;
	'github:check-transition': GitHubCheckTransitionEvent;
}

export type Unsubscribe = () => void;

export interface Capabilities {
	/** Local PTY terminals available (desktop) vs remote-only (mobile/remote). */
	terminalIO: boolean;
	/** Native OS dialogs available (folder picker, etc.). */
	nativeDialogs: boolean;
}

export interface ControlPlaneTransport {
	invoke<K extends keyof ControlPlaneCommands>(
		name: K,
		args: ControlPlaneCommands[K]['args']
	): Promise<ControlPlaneCommands[K]['result']>;

	subscribe<E extends keyof ControlPlaneEvents>(
		event: E,
		cb: (payload: ControlPlaneEvents[E]) => void
	): Promise<Unsubscribe>;

	/** One command to the server's workspace model (`POST /workspace/commands`). */
	workspaceCommand(cmd: WorkspaceCommand): Promise<WorkspaceCommandResult>;

	/** Follow the workspace model's snapshots (`GET /events/workspace`), reconnecting on failure. */
	subscribeWorkspace(handlers: WorkspaceStreamHandlers): Unsubscribe;

	readonly capabilities: Capabilities;
}
