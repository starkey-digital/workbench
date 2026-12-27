import type { SentryProjectRef } from './sentry.ts';
import type { PaneStatus } from './workspace.ts';

export type SplitDirection = 'horizontal' | 'vertical';

/** Two terminal tabs of one workspace shown side by side (horizontal) or stacked (vertical). */
export interface SplitView {
	direction: SplitDirection;
	tabIds: [string, string];
}

export interface ProjectTask {
	name: string;
	command: string;
}

export interface ProjectConfig {
	name: string;
	path: string;
	group?: string;
	shell?: string;
	/** Legacy: no longer editable or run; kept so saving doesn't drop it from disk. */
	startupCommand?: string;
	/** Legacy: replaced by package.json scripts; kept so saving doesn't drop it from disk. */
	tasks?: ProjectTask[];
	/**
	 * The Claude account new Claude sessions here start under, over the active
	 * one (`''`: the default login). The host resolves it at launch.
	 */
	claudeAccountId?: string;
	/** The Sentry projects its errors are reported to; each belongs to one project at most. */
	sentryProjects?: SentryProjectRef[];
}

/**
 * One project's add or edit from a remote client (`POST`/`PUT /projects`).
 * `path` names the folder and never changes; a blank `name` is the folder's.
 */
export interface ProjectEdit {
	path: string;
	name: string;
	group?: string;
	/** As {@link ProjectConfig.claudeAccountId}: absent follows the active account. */
	claudeAccountId?: string;
}

/** The folders inside one host folder (`GET /fs/folders`), for picking a project. */
export interface FolderListing {
	path: string;
	/** `null` at the filesystem root. */
	parent: string | null;
	folders: { name: string; path: string; /** Holds a `.git`. */ git: boolean }[];
}

/** `POST /fs/folders`: make an empty folder for a new project. */
export interface CreateFolderRequest {
	parent: string;
	name: string;
	/** `git init` it too. */
	gitInit?: boolean;
}

/** `POST /projects/clone`: clone a repository on the host and register it. */
export interface CloneProjectRequest {
	url: string;
	/** Absent: the host's clone folder, else home. */
	parent?: string;
	/** Absent: the repository's name, as `git clone` picks it. */
	folder?: string;
	/** Absent: the folder's name. */
	name?: string;
}

/** A runnable entry from a project's root `package.json` `scripts`. */
export interface PackageScript {
	name: string;
	command: string;
}

export type PackageManager = 'bun' | 'pnpm' | 'yarn' | 'npm';

/** A project's root `package.json`: its package manager and scripts (in file order). */
export interface PackageInfo {
	manager: PackageManager;
	managerVersion: string | null;
	/** `packageManager`, the lockfile name, or `default`. */
	detectedFrom: string;
	scripts: PackageScript[];
}

// ── Native (SwiftTerm) terminal types ──────────────────────────────────────
// These are used ONLY by the native SwiftTerm path (native_terminal.rs) and its
// Tauri events (terminal:data / terminal:exit). The xterm path no longer uses them — xterm attaches over
// WebSocket to TerminalManager in the embedded server.

export interface TerminalDataEvent {
	sessionId: string;
	data: string;
}

export interface TerminalExitEvent {
	sessionId: string;
	exitCode: number;
	signal?: number;
}

// ── Server terminal types (xterm over WebSocket) ─────────────────────────────
// Used by the desktop xterm path (ws://127.0.0.1:<port>/remote/terminals/:id/ws)
// and the mobile client. Mirror of the Rust structs in apps/server/src/terminal.rs.

/**
 * A terminal as `GET /remote/terminals` lists it.
 * Mirrors `TerminalMeta` in apps/server/src/terminal.rs.
 */
export interface ServerTerminalMeta {
	id: string;
	name?: string;
	cwd: string;
	/** Unix epoch milliseconds. */
	createdAt: number;
	alive: boolean;
	/** The Claude session its `claude` runs, listed before its plugin attaches. */
	claudeSessionId?: string;
	/** It printed something lately that wasn't the echo of typing (a TUI working). */
	busy?: boolean;
	/** Shown by the desktop's native view. */
	native?: boolean;
}

/** Who started a host update. Mirrors `UpdateOrigin` in crates/workbench-core/src/types.rs. */
export type UpdateOrigin = 'desktop' | 'remote';

/** `GET /host/update[?fresh=true]`. Mirrors `HostUpdateStatus` in crates/workbench-core/src/types.rs. */
export interface HostUpdateStatus {
	current: string;
	/** While `installing`, the version being installed. */
	available: string | null;
	/** The available release's notes. */
	body?: string | null;
	/** An install is still running, whichever device started it. */
	installing: boolean;
	startedBy?: UpdateOrigin | null;
}

/** `POST /host/update`'s 202. Mirrors `HostUpdateStarted` in crates/workbench-core/src/types.rs. */
export interface HostUpdateStarted {
	version: string;
}

export interface TerminalActivityEvent {
	sessionId: string;
	active: boolean;
}

export interface CodexNotifyEvent {
	paneId: string;
	sessionId?: string;
	notifyEvent?: string;
	cwd?: string;
	codexPayload: Record<string, unknown>;
}

export type SessionType = 'shell' | 'claude' | 'codex';
export type AISessionType = 'claude' | 'codex';

/** Type guard: true for 'claude' and 'codex' session types */
export function isAISessionType(type: SessionType | undefined): type is AISessionType {
	return type === 'claude' || type === 'codex';
}

/**
 * A pane as the desktop renders it: the server model's pane (`WorkspacePane`)
 * plus this device's display choice (`view`).
 */
export interface TerminalPaneState {
	id: string;
	type?: SessionType;
	/** The pane's Claude session or Codex thread. */
	claudeSessionId?: string;
	/** Ids it had before a `/clear`. */
	previousIds?: string[];
	/** Claude: this device's choice. Codex: its mode on the server (`appServer` is chat). */
	view?: PaneView;
	/** Claude account the pane's process runs under (`''`: the default login); absent until the host picks one. */
	claudeAccountId?: string;
	/** The server terminal it shows; null until spawned, and for a Codex chat. */
	terminalId?: string | null;
	status?: PaneStatus;
	/** The session's title (Claude, Codex chat). */
	title?: string | null;
	busy?: boolean;
	waiting?: AgentSummary['waiting'];
	/** Why its last start failed. */
	error?: string | null;
	/** Bumped by every spawn, so a view re-attaches after a restart. */
	generation?: number;
	/** Its session is told about its branch's PR. */
	prWatch?: { pr?: number };
}

export type PaneView = 'terminal' | 'chat';

export interface TerminalTabState {
	id: string;
	label: string;
	split: SplitDirection;
	panes: TerminalPaneState[];
	type?: SessionType;
}

export interface ActiveClaudeSession {
	claudeSessionId: string;
	tabId: string;
	label: string;
	sessionType: 'claude' | 'codex';
	needsAttention?: boolean;
	awaitingInput?: boolean;
	worktreePath?: string;
}

export interface DiscoveredClaudeSession {
	sessionId: string;
	label: string;
	timestamp: string;
	lastMessageRole?: 'user' | 'assistant';
	/** Claude account whose config dir holds the transcript; absent is the default. */
	accountId?: string;
}

export interface ProjectWorkspace {
	id: string;
	projectPath: string;
	projectName: string;
	terminalTabs: TerminalTabState[];
	activeTerminalTabId: string;
	splitView?: SplitView;
	worktreePath?: string;
	branch?: string;
	renderer?: TerminalRenderer;
}

// Git types

export interface GitInfo {
	branch: string;
	repoRoot: string;
	isWorktree: boolean;
}

export interface WorktreeInfo {
	path: string;
	head: string;
	branch: string;
	isMain: boolean;
}

export interface BranchInfo {
	name: string;
	sha: string;
	isCurrent: boolean;
	isRemote: boolean;
}

export interface GitFileStatus {
	path: string;
	status: string;
	staged: boolean;
	unstaged: boolean;
}

export interface GitStatusResult {
	branch: string;
	files: GitFileStatus[];
	ahead: number;
	behind: number;
	hasUpstream: boolean;
}

export interface GitLogEntry {
	sha: string;
	shortSha: string;
	message: string;
	author: string;
	date: string;
	/** Not on any remote-tracking ref yet */
	unpushed: boolean;
}

export interface GitStashEntry {
	index: number;
	message: string;
	date: string;
}

export interface GitCommitResult {
	sha: string;
	message: string;
}

export interface GitCommitFile {
	path: string;
	status: string;
}

export interface WorktreeCopyOptions {
	aiConfig: boolean;
	envFiles: boolean;
}

export interface GitChangedEvent {
	projectPath: string;
}

export interface ProjectRefreshRequestedEvent {
	projectPath: string;
	source: string;
	trigger: string;
}

export interface GitHubProjectStatusEvent {
	projectPath: string;
	status: GitHubProjectStatus;
}

export interface GitHubCheckTransitionEvent {
	projectPath: string;
	prNumber: number;
	name: string;
	bucket: 'pass' | 'fail';
}

export interface TrelloMergeActionAppliedEvent {
	projectPath: string;
	branch: string;
	cardId: string;
}

// GitHub types

export interface GitHubRepo {
	name: string;
	nameWithOwner: string;
	description?: string | null;
	isPrivate: boolean;
	isFork: boolean;
	/** Web URL, e.g. https://github.com/owner/repo — also usable as HTTP clone URL */
	url: string;
	sshUrl: string;
}

export interface GitHubRemote {
	owner: string;
	repo: string;
	htmlUrl: string;
}

export interface GitHubChecksStatus {
	overall: 'success' | 'failure' | 'pending' | 'none';
	total: number;
	passing: number;
	failing: number;
	pending: number;
}

export interface GitHubPR {
	number: number;
	title: string;
	state: 'OPEN' | 'CLOSED' | 'MERGED';
	url: string;
	isDraft: boolean;
	headRefName: string;
	/** The PR's head commit; empty from an older host. */
	headRefOid?: string;
	reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
	checksStatus: GitHubChecksStatus;
	mergeStateStatus:
		| 'BEHIND'
		| 'BLOCKED'
		| 'CLEAN'
		| 'DIRTY'
		| 'DRAFT'
		| 'HAS_HOOKS'
		| 'UNKNOWN'
		| 'UNSTABLE'
		| null;
	actions: GitHubPRActions;
}

export interface GitHubPRActions {
	canMerge: boolean;
	canMarkReady: boolean;
	canUpdateBranch: boolean;
}

export interface MergePrOptions {
	method: 'squash' | 'merge' | 'rebase';
	deleteBranch: boolean;
	admin: boolean;
	auto: boolean;
}

export interface GitHubProjectStatus {
	remote: GitHubRemote | null;
	prs: GitHubPR[];
	branchRuns: Record<string, GitHubBranchRuns>;
	prChecks: Record<number, GitHubCheckDetail[]>;
}

export interface GitHubCheckDetail {
	name: string;
	bucket: 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel';
	workflow: string;
	link: string;
	startedAt: string | null;
	completedAt: string | null;
	description: string;
}

export interface GitHubWorkflowRun {
	id: number;
	name: string;
	displayTitle: string;
	headBranch: string;
	status: 'queued' | 'in_progress' | 'completed';
	conclusion: 'success' | 'failure' | 'cancelled' | 'skipped' | null;
	url: string;
	event: string;
	createdAt: string;
	updatedAt: string;
}

export interface GitHubBranchRuns {
	status: GitHubChecksStatus;
	runs: GitHubWorkflowRun[];
}

export interface GitHubBranchStatus {
	pr: GitHubPR | null;
	remote: GitHubRemote | null;
	branchRuns: GitHubBranchRuns | null;
}

// Workbench app settings

export type WorktreeStrategy = 'sibling' | 'inside';
export type WorktreeStartPoint = 'auto' | 'current' | 'custom';
export type TerminalRenderer = 'xterm' | 'native';
export type AccentColor = 'violet' | 'tideline' | 'ember' | 'moss' | 'iris';

export type AgentActionTarget = 'claude' | 'codex' | 'both';

/** Modes accepted by the Claude CLI's `--permission-mode` flag. */
export type ClaudePermissionMode =
	'default' | 'acceptEdits' | 'plan' | 'dontAsk' | 'auto' | 'bypassPermissions';

/** Codex `approval_policy` override; `default` leaves Codex's own config in charge. */
export type CodexApprovalPolicy = 'default' | 'on-request' | 'never';

/** Codex `sandbox_mode` override; `default` leaves Codex's own config in charge. */
export type CodexSandboxMode = 'default' | 'read-only' | 'workspace-write' | 'danger-full-access';

export interface AgentAction {
	id: string;
	name: string;
	prompt: string;
	target: AgentActionTarget;
	category: string;
	tags: string[];
}

export interface WorkbenchSettings {
	/** How new Claude tabs open. */
	defaultClaudeView: PaneView;
	worktreeStrategy: WorktreeStrategy;
	worktreeFetchBeforeCreate: boolean;
	worktreeStartPoint: WorktreeStartPoint;
	worktreeCustomBranch: string;
	trelloEnabled: boolean;
	gitSidebarEnabled: boolean;
	terminalTelemetryEnabled: boolean;
	/** Opt-in: socket breadcrumbs and chat traces on error reports (desktop and its phones). */
	extendedDiagnostics?: boolean;
	terminalRenderer: TerminalRenderer;
	agentActions: AgentAction[];
	codexConfigApproved?: boolean | null;
	claudePermissionMode: ClaudePermissionMode;
	codexApprovalPolicy: CodexApprovalPolicy;
	codexSandboxMode: CodexSandboxMode;
	/** Wrap Claude launches in @anthropic-ai/sandbox-runtime. */
	sandboxRuntimeEnabled: boolean;
	/** Domains the sandbox runtime permits egress to. */
	sandboxAllowedDomains: string[];
	cloneBaseDir?: string | null;
	accentColor?: AccentColor;
	serverMode?: boolean;
	serverPort?: number;
	/** Address the LAN server listens on: `0.0.0.0` (every interface) or one of this machine's. */
	serverBind?: string;
	/** Bearer token the LAN server requires; generated on first enable. */
	serverToken?: string | null;
	settingsWindowBounds?: SettingsWindowBounds | null;
	/** Extra Claude logins, each its own `CLAUDE_CONFIG_DIR`. `~/.claude` is implicit. */
	claudeAccounts?: ClaudeAccount[];
	/** Account new Claude sessions launch with; absent/null is the default `~/.claude`. */
	activeClaudeAccount?: string | null;
	/** What the default `~/.claude` account is called; absent/null shows "Default". */
	defaultClaudeAccountName?: string | null;
	/** Block idle sleep while an agent works; absent means on. */
	keepAwakeWhileWorking?: boolean;
}

export interface ClaudeAccount {
	id: string;
	name: string;
	/** Absolute path, exported to the session as `CLAUDE_CONFIG_DIR`. */
	configDir: string;
}

/** What `POST /transfer/claude` merged into a host's Claude config. */
export interface ClaudeImportReport {
	/** Files written; one that already existed there is never overwritten. */
	written: number;
	/** Files and MCP servers left as they were. */
	skipped: string[];
	accountsAdded: string[];
	mcpServersAdded: string[];
}

/** A project copied to another host (`copy_project_to_server`). */
export interface ProjectCopy {
	project: ProjectConfig;
	claude: ClaudeImportReport | null;
	/** The Claude config failed to copy; the project is there regardless. */
	claudeError: string | null;
}

/** `transfer:progress`: bytes of the project's archive (before compression) uploaded and in all. */
export interface TransferProgress {
	sent: number;
	total: number;
	/** The whole archive is out; the server is finishing (then the Claude config, if asked for). */
	done: boolean;
}

/** `claude auth status --json`, trimmed to what the UI shows. */
export interface ClaudeAuthStatus {
	loggedIn: boolean;
	email?: string;
	orgName?: string;
	subscriptionType?: string;
}

/** One plan limit from `claude -p /usage`, e.g. label "session" or "week (all models)". */
export interface UsageLimit {
	label: string;
	percent: number;
	/** e.g. "Oct 2 at 9am (Europe/London)" */
	resets?: string;
	/** Unix seconds; Codex reports the reset as a time rather than text. */
	resetsAt?: number;
}

/** A Claude Code plugin an account has, from `claude plugin list --json` (core `claude_plugins`). */
export interface InstalledPlugin {
	/** `name@marketplace`. */
	id: string;
	version?: string;
	/** `user`, or `project`/`local` for the chat's folder. */
	scope: 'user' | 'project' | 'local';
	enabled: boolean;
	description?: string;
}

/** A marketplace plugin not installed here. */
export interface AvailablePlugin {
	id: string;
	name: string;
	description: string;
	marketplace: string;
	installCount?: number;
}

/** `GET /agent/plugins`: what's installed, and up to 50 catalogue matches for the search. */
export interface PluginList {
	installed: InstalledPlugin[];
	available: AvailablePlugin[];
}

export type PluginAction = 'install' | 'enable' | 'disable' | 'update' | 'uninstall';

/** Persisted position + size of the draggable settings window. */
export interface SettingsWindowBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface IntegrationStatus {
	needsChanges: boolean;
	description: string;
}

export interface HookLogEntry {
	timestamp: string;
	level: 'event' | 'error';
	eventName?: string;
	paneId?: string;
	source?: string;
	summary: string;
	toolName?: string;
}

export interface ProjectFormState {
	name: string;
	path: string;
	group: string;
	shell: string;
	/** `ProjectConfig.claudeAccountId`; absent follows the active account. */
	claudeAccountId?: string;
	sentryProjects?: SentryProjectRef[];
}

/** Which CLI a chat session runs. */
export type AgentKind = 'claude' | 'codex';

/**
 * Codex's approval + sandbox presets (its own `/approvals` picker):
 * `read-only` = read-only sandbox, asks on request; `auto` = workspace-write,
 * asks on request; `full-access` = no sandbox, never asks.
 */
export type CodexMode = 'read-only' | 'auto' | 'full-access';

/**
 * Chat items for a Claude or Codex chat session (mirror of workbench-core
 * `claude_transcript::TranscriptItem`), streamed by the server's
 * `/agent/{claude,codex}/:id/ws`.
 */
export type TranscriptToolStatus = 'running' | 'ok' | 'error';

export interface TranscriptPatchHunk {
	oldStart: number;
	newStart: number;
	lines: string[];
}

export type ApprovalDecision = 'allow' | 'alwaysAllow' | 'deny';

export type PermissionMode =
	'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';

export type TranscriptItem =
	| {
			kind: 'user';
			id: string;
			text: string;
			timestamp: string;
			/** Images attached to the message (content isn't sent back). */
			images?: number;
			/** Names of the PDFs and text files attached (content isn't sent back). */
			files?: string[];
	  }
	| { kind: 'text'; id: string; text: string }
	| { kind: 'thinking'; id: string; text: string }
	| {
			kind: 'tool';
			id: string;
			name: string;
			input: Record<string, unknown> | null;
			status: TranscriptToolStatus;
			output?: string;
			/** Size of the whole output when `output` is a preview (ask the server for it). */
			fullOutputBytes?: number;
			patch?: TranscriptPatchHunk[];
	  }
	| {
			kind: 'approval';
			id: string;
			tool: string;
			input: Record<string, unknown> | null;
			description?: string;
			blockedPath?: string;
			canAlwaysAllow: boolean;
			/** Claude withdrew the request (turn interrupted, answered elsewhere). */
			expired: boolean;
			decision?: ApprovalDecision;
			/** `AskUserQuestion` answers: question text → chosen label(s) or own words. */
			answers?: Record<string, string>;
			/** No chat had it open, so the terminal's dialog asks it: `expired` once answered there. */
			inTerminal?: boolean;
	  }
	| {
			/** An MCP server asks the person for input (MCP elicitation). `id` is the request id. */
			kind: 'elicitation';
			id: string;
			server: string;
			message: string;
			/** `form`: fill in `schema`; `url`: open `url` (sign-in, payment). */
			mode: 'form' | 'url';
			url?: string;
			/** The MCP `requestedSchema`: `{ type: 'object', properties, required? }` of primitive fields. */
			schema?: Record<string, unknown>;
			title?: string;
			description?: string;
			/** The agent withdrew the request (turn interrupted, timed out). */
			expired: boolean;
			/** URL mode: the server reported the flow finished. */
			completed: boolean;
			/** Asked by a terminal `claude`'s own dialog: shown here, answered there. */
			inTerminal?: boolean;
			action?: ElicitationAction;
			/** What an accepted form sent. */
			content?: Record<string, unknown>;
	  }
	| { kind: 'notice'; id: string; text: string; inTerminal?: true }
	/** Something around the conversation: a denied tool, a hook that failed or blocked, recalled memories, a refusal, another mod's toast. */
	| {
			kind: 'event';
			id: string;
			event: TranscriptEventKind;
			title: string;
			detail?: string;
			/** Memory files (paths or URLs) for `memory`. */
			files?: string[];
			/** The mod a `toast` came from. */
			source?: string;
	  };

export type TranscriptEventKind = 'permissionDenied' | 'hook' | 'memory' | 'refusal' | 'toast';

/** An artifact on claude.ai an `Artifact` call published or opened (mirror of core `ArtifactInfo`). */
export interface ArtifactInfo {
	toolUseId: string;
	url: string;
	title?: string;
	action: 'created' | 'updated' | 'opened' | 'published';
	version?: string;
}

export type ElicitationAction = 'accept' | 'decline' | 'cancel';

/** A subagent or background job Claude started (mirror of core `TaskInfo`). */
export interface TaskInfo {
	id: string;
	toolUseId?: string;
	/** `agent` for subagents; otherwise the CLI's task type, e.g. `local_bash`. */
	kind: string;
	subagentType?: string;
	/** What messages address the agent by, when it was given a name. */
	name?: string;
	/** Its job now: a message that wakes a finished agent gives it a new one. */
	description: string;
	status: 'pending' | 'running' | 'completed' | 'failed' | 'stopped' | 'killed' | 'paused';
	background: boolean;
	toolUses: number;
	tokens: number;
	durationMs: number;
	/** What it's doing right now. */
	activity?: string;
	lastTool?: string;
	summary?: string;
	/** Whose `<id>.output` file holds the live output, when not `id` itself. */
	outputId?: string;
}

/** A subagent's own conversation (`GET /agent/claude/:id/tasks/:taskId/transcript`). */
export interface TaskTranscript {
	/** How many earlier items were left out. */
	start: number;
	items: TranscriptItem[];
}

/** A slash command the session accepts (built-ins, custom commands, skills). */
export interface SlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
}

/** A model the session can switch to. */
export interface ModelOption {
	value: string;
	displayName: string;
	description: string;
	resolvedModel: string | null;
	/** Effort levels it accepts; empty when it has no effort setting. */
	effortLevels: EffortLevel[];
	defaultEffort?: EffortLevel;
	inputModalities?: string[];
	serviceTiers?: { id: string; name: string; description: string }[];
}

/** `none`/`minimal` are Codex-only, `max` Claude-only. */
export type EffortLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The API call is being retried (overloaded, rate limited, …). */
export interface RetryInfo {
	attempt: number;
	maxRetries: number;
	retryDelayMs: number;
	error: string | null;
}

/** Latest usage-limit status. */
export interface RateLimitInfo {
	status: 'allowed' | 'allowed_warning' | 'rejected';
	/** Unix seconds. */
	resetsAt: number | null;
	kind: string | null;
	/** 0–1 share used. */
	utilization: number | null;
}

export interface TranscriptMeta {
	title: string | null;
	model: string | null;
	/** A `CodexMode` in a Codex chat; null there when Codex's own config is in charge. */
	permissionMode: PermissionMode | CodexMode | null;
	contextTokens: number | null;
	/** Claude only: unix ms when the prompt cache the latest API call used expires. */
	cacheExpiresAt?: number;
	/** Claude only: that cache's lifetime in seconds (3600 or 300). */
	cacheTtlSecs?: number;
	busy: boolean;
	/** Claude only: unix ms since the conversation has been compacting. */
	compactingSince?: number;
	tasks: TaskInfo[];
	retry: RetryInfo | null;
	rateLimit: RateLimitInfo | null;
	models: ModelOption[];
	/** The model picked in Workbench; null until one is. */
	modelChoice: string | null;
	/** The effort picked in Workbench; null means the model's default. */
	effort: EffortLevel | null;
	/** Codex only: the model's context window, in tokens (Claude's is inferred from the model). */
	contextWindow?: number;
	/** Codex only: plan limits as the stream reports them (Claude's come from `GET /agent/usage`). */
	usageLimits?: UsageLimit[];
	codex?: CodexState;
	/** Claude only: artifacts this conversation's `Artifact` calls touched, in call order. */
	artifacts?: ArtifactInfo[];
	/** Claude only: a likely next prompt, until the next turn starts. */
	promptSuggestion?: string;
	/** Claude only: the active `/goal`, until it's met or cleared. */
	goal?: GoalInfo;
	/** Claude only: ids of user items put into the running turn that no model request has read yet. */
	unreadQueued?: string[];
	/** Claude only: other mods' status lines, bands and panes in the chat's `claude`. */
	mods?: ModInfo[];
}

/**
 * A tree a mod drew (mirror of core `ModInfo`'s plain data): an element's
 * `type` (`Box`, `Text`, `Button`, …), its `props`, and children that are
 * elements or strings. A button's `press` handle stays with the mod.
 */
export interface ModTree {
	type: string;
	props?: Record<string, unknown>;
	children?: (ModTree | string | number | null)[];
}

/** One other mod's UI the chat can show, view-only (mirror of core `ModInfo`). */
export interface ModInfo {
	plugin: string;
	/** Its `$.ui.status` line. */
	status?: string;
	/** What it last drew above the prompt. */
	band?: ModTree;
	/** Its open panes, in open order. */
	panes?: { id: string; title?: string; tree: ModTree }[];
}

/**
 * The hidden prompt asking Claude to answer messages its turn didn't read.
 * Core (`claude_transcript::QUEUED_NUDGE`) and the plugin (`hooks/lines.ts`)
 * match it exactly; a core test checks the copies agree.
 */
export const QUEUED_NUDGE = 'Please answer the message I sent while you were working.';

/** A Claude session's `/goal`: it keeps taking turns until the condition holds. */
export interface GoalInfo {
	condition: string;
	/** Why the latest check found it not met yet; absent before the first check. */
	reason?: string;
}

/** A chat's prompt cache upkeep, run by the server (Claude only). */
export interface CachePolicy {
	/** Unix ms; hidden keep-alive turns refresh the cache until then (at most 24h ahead). */
	keepWarmUntil?: number;
}

export type CodexAction =
	| 'compact'
	| 'review'
	| 'fork'
	| 'rename'
	| 'archive'
	| 'unarchive'
	| 'threads'
	| 'history'
	| 'collaboration'
	| 'serviceTier'
	| 'goal'
	| 'clearGoal'
	| 'queueAdd'
	| 'queueUpdate'
	| 'queueDelete'
	| 'queueReorder'
	| 'queueSend'
	| 'queuePause'
	| 'inspect'
	| 'login'
	| 'cancelLogin'
	| 'mcpLogin'
	| 'remoteEnable'
	| 'remoteDisable'
	| 'remotePair'
	| 'remoteRevoke'
	| 'backgroundTerminate'
	| 'backgroundClean'
	| 'realtimeStart'
	| 'realtimeStop'
	| 'realtimeAudio'
	| 'realtimeText'
	| 'elicitation';
export interface CodexState {
	approvalPolicy: unknown | null;
	sandbox: Record<string, unknown> | null;
	capabilities: string[];
	collaborationModes: {
		name: string;
		mode: string | null;
		model: string | null;
		reasoning_effort: string | null;
	}[];
	collaborationMode: string | null;
	serviceTier: string | null;
	goal: {
		objective: string;
		status: string;
		tokenBudget: number | null;
		tokensUsed?: number;
		[key: string]: unknown;
	} | null;
	queue: { id: string; text: string; images: number; files: string[] }[];
	queuePaused?: boolean;
	hasOlderHistory: boolean;
	realtime: boolean;
}
export interface ChatArtifact {
	type: 'image';
	mimeType: string;
	data: string;
}
export type AgentServerMsg =
	| { t: 'codexResult'; requestId: string; result?: unknown; error?: string }
	| { t: 'codexEvent'; method: string; params: Record<string, unknown> }
	| { t: 'artifacts'; id: string; content: ChatArtifact[] }
	| {
			t: 'snapshot';
			sessionId: string;
			/** Index of the first item sent; older history stays on disk. */
			start: number;
			items: TranscriptItem[];
			meta: TranscriptMeta;
			commands: SlashCommand[];
			cachePolicy?: CachePolicy;
			exited: boolean;
			/** The Claude login the chat runs under (`null`: the default); absent from older servers. */
			claudeAccountId?: string | null;
			/** The server answers `{t:'resync'}` with a fresh snapshot; absent from older servers. */
			resync?: boolean;
			/** Changes this client hadn't been sent yet were on their way; absent from older servers. */
			inFlight?: boolean;
	  }
	| { t: 'cachePolicy'; policy: CachePolicy }
	/** `[index, item]` pairs that were added or changed. */
	| { t: 'update'; changes: [number, TranscriptItem][]; meta?: TranscriptMeta }
	| { t: 'exit'; code: number | null; message: string | null }
	| { t: 'error'; message: string }
	/** The slash command list changed (sent apart from meta: it's large). */
	| { t: 'commands'; commands: SlashCommand[] }
	/** Reply to `output`: the whole output of a tool shown as a preview. */
	| { t: 'output'; toolId: string; text: string | null }
	/** Reply to `taskOutput`: the end of a background task's output, null until it exists. */
	| { t: 'taskOutput'; taskId: string; text: string | null; bytes: number | null }
	/** Reply to `rewind`: the file restore (or its preview, when `dryRun`), or why it failed. */
	| {
			t: 'rewind';
			messageId: string;
			dryRun: boolean;
			files: RewindFiles | null;
			error: string | null;
	  }
	/** The process restarted under the same id (a conversation rewind): attach again. */
	| { t: 'replaced' }
	| { t: 'revoked' };

/** Claude's answer to a file rewind (the Agent SDK's `RewindFilesResult`). */
export interface RewindFiles {
	canRewind: boolean;
	error?: string;
	/** Absolute paths; only on a dry run. */
	filesChanged?: string[];
	insertions?: number;
	deletions?: number;
}

/** An image attached to either agent's chat message, with base64 data. */
export interface ChatImage {
	mediaType: string;
	data: string;
	name: string;
}

/**
 * A PDF or text file uploaded to either agent's chat: `data` is base64
 * for a PDF and the text itself for a text file.
 */
export interface ChatFile {
	mediaType: 'application/pdf' | 'text/plain';
	data: string;
	name: string;
}

/** A file read for a chat message (desktop drag-and-drop, `read_chat_attachment`). */
export type ChatAttachment = ({ kind: 'image' } & ChatImage) | ({ kind: 'file' } & ChatFile);

export type AgentClientMsg =
	/** Ask for a fresh snapshot on this socket. */
	| { t: 'resync' }
	| { t: 'codex'; requestId: string; action: CodexAction; params?: Record<string, unknown> }
	| { t: 'artifacts'; id: string }
	| {
			t: 'prompt';
			text: string;
			images?: Omit<ChatImage, 'name'>[];
			files?: ChatFile[];
			/** Claude: end the running turn (its running Bash moves to the background) and send. */
			now?: boolean;
	  }
	| {
			t: 'approve';
			requestId: string;
			decision: ApprovalDecision;
			answers?: Record<string, string>;
	  }
	| {
			t: 'elicit';
			requestId: string;
			action: ElicitationAction;
			content?: Record<string, string | number | boolean | string[]>;
	  }
	| { t: 'interrupt' }
	| { t: 'restart' }
	| { t: 'mode'; mode: PermissionMode | CodexMode }
	/** Carry a Claude chat on under another Claude account (`null`: the default). */
	| { t: 'account'; accountId: string | null }
	| { t: 'model'; model: string }
	| { t: 'effort'; effort: EffortLevel }
	| { t: 'output'; toolId: string }
	| { t: 'taskOutput'; taskId: string }
	/** Refresh the prompt cache now with a hidden keep-alive turn. */
	| { t: 'cachePing' }
	| { t: 'cachePolicy'; policy: CachePolicy }
	/**
	 * Go back to before the prompt `messageId` (Claude only): restore the files
	 * changed since (`code`) and/or restart the conversation from there.
	 */
	| { t: 'rewind'; messageId: string; code: boolean; conversation: boolean; dryRun: boolean };

/** The running session a chat view attaches to (a pane's). */
export interface ChatTarget {
	/** Absent is Claude. */
	agent?: AgentKind;
	projectPath: string;
	worktreePath?: string;
	sessionId: string;
	paneId?: string;
	/** The pane's Claude account (`''`: the default login). */
	claudeAccountId?: string;
}

/** Counts of a session's unfinished subagents (`agents`) and other tasks. */
export interface RunningTasks {
	agents: number;
	tasks: number;
}

/** A running chat session, as `GET /agent` lists it (phone home screen). */
export interface AgentSummary {
	agent: AgentKind;
	sessionId: string;
	projectPath: string;
	worktreePath: string | null;
	paneId: string | null;
	/** The Claude account it runs under; null is the default login. */
	claudeAccountId: string | null;
	title: string | null;
	model: string | null;
	busy: boolean;
	exited: boolean;
	/** Unix ms: when the current turn started; null while idle. */
	busySince: number | null;
	/** Unix ms of the last change, for "12m ago". */
	updatedAt: number;
	/** Unix ms when the last turn went idle; null before one ends, absent from older servers. */
	turnEndedAt?: number | null;
	/**
	 * The oldest unanswered approval, question or MCP elicitation (`tool: 'Elicitation'`).
	 * `inTerminal`: asked in the terminal's own dialog (no chat was open), so only answerable there.
	 */
	waiting: { id: string; tool: string; preview: string; inTerminal?: boolean } | null;
	/** The newest tool call still running in this turn. */
	running: { name: string; detail: string } | null;
	/** Subagents and other tasks (background shells) still going; absent from older servers. */
	runningTasks?: RunningTasks;
	/** Ids it ran under before a `/clear`, so a client holding one follows the re-key. */
	previousIds: string[];
	/** The server terminal whose interactive `claude` this chat is. */
	terminalId?: string;
}

/**
 * `agent:attention` (desktop): a session on this machine started or stopped waiting
 * on someone, or finished a turn. Mirrors `workbench_server::attention::Attention`.
 */
export interface AgentAttention {
	kind: 'waiting' | 'resolved' | 'turnEnded';
	claudeAccountId?: string | null;
	/** A Codex TUI completion; opening it must attach its terminal, not start a chat. */
	terminalOnly?: boolean;
	agent: AgentKind;
	sessionId: string;
	previousIds: string[];
	paneId: string | null;
	terminalId: string | null;
	projectPath: string;
	worktreePath: string | null;
	title: string | null;
	waiting: AgentSummary['waiting'];
	/** Still mid-turn (an answered approval lets the turn go on). */
	busy: boolean;
}
