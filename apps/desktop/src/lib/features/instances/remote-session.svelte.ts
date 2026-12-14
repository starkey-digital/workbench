import type { ControlPlaneTransport } from '@workbench/transport';
import type { ControlPlaneStore } from '@workbench/control-plane-ui';
import type {
	ClaudeAccount,
	ProjectConfig,
	WorkbenchSettings,
	WorktreeInfo
} from '$types/workbench';
import { defaultAccountName } from '$types/accounts';
import { workbenchServer, type WorkbenchServer } from '$features/chat/agent-api';
import { releaseChat } from '$features/chat/chat-registry.svelte';
import { EditorStore } from '$features/editor/editor.svelte';
import { ClaudeSessionStore } from '$stores/claudeSessions.svelte';
import { getWorkbenchSettingsStore } from '$stores/context';
import type { WorkbenchSettingsStore } from '$stores/workbench-settings.svelte';
import { WorkspaceStore } from '$stores/workspaces.svelte';
import type { RemoteInstance } from './instances.svelte';

/** This machine's settings a remote's workspaces still read (fonts, default views). */
export interface RemoteSessionDeps {
	settings: WorkbenchSettingsStore;
}

/** The instance's workspaces. Call during component init: it reads this machine's settings from context. */
export function remoteSession(instance: RemoteInstance): RemoteSession {
	return instance.session({ settings: getWorkbenchSettingsStore() });
}

/**
 * A remote server's workspaces, rendered by the same views as the local ones:
 * its own workspace and session stores, and the server its terminals and
 * chats attach to. Every process runs on that server. It follows the server's
 * snapshots from creation until `dispose`, so its chats are released as panes
 * close even while another instance is shown.
 */
export class RemoteSession {
	readonly server: WorkbenchServer;
	readonly workspaces: WorkspaceStore;
	readonly sessions: ClaudeSessionStore;
	/** Files open from the host, on this device. */
	readonly editor: EditorStore;
	/** The host's Claude logins: a chat switches to one of these, never this machine's. */
	claudeAccounts = $state<ClaudeAccount[]>([]);
	defaultAccountName = $state(defaultAccountName(null));
	/** The host's account for new Claude sessions; `undefined` is its default login. */
	activeAccountId = $state<string | undefined>();
	accountError = $state<string | null>(null);
	/** Every login on the host, the default one first with id `''` (as `ProjectConfig.claudeAccountId`). */
	readonly accountChoices = $derived([
		{ id: '', name: this.defaultAccountName },
		...this.claudeAccounts.map((a) => ({ id: a.id, name: a.name }))
	]);
	readonly activeAccountName = $derived(
		this.accountChoices.find((a) => a.id === (this.activeAccountId ?? ''))?.name ??
			this.defaultAccountName
	);
	private readonly uiKey: string;
	/** Bumped by each account switch; an account read started before one doesn't undo it. */
	private accountSwitches = 0;

	private readonly transport: ControlPlaneTransport;
	private readonly control: Pick<ControlPlaneStore, 'projects' | 'updateProject'>;

	constructor(
		id: string,
		address: { baseUrl: string; token?: string },
		transport: ControlPlaneTransport,
		control: Pick<ControlPlaneStore, 'projects' | 'updateProject'>,
		deps: RemoteSessionDeps
	) {
		this.transport = transport;
		this.control = control;
		this.uiKey = `workbench.workspace-ui.${id}`;
		this.server = { ...workbenchServer(id, async () => address, true), accounts: this };
		this.editor = new EditorStore(this.server.address, `workbench.editor.${id}`);
		this.workspaces = new WorkspaceStore(transport, {
			uiKey: this.uiKey,
			remote: true,
			settings: deps.settings,
			// This machine's git state says nothing about the host's paths.
			git: { statusByProject: {}, branchByProject: {} }
		});
		this.sessions = new ClaudeSessionStore(
			this.workspaces,
			this,
			// The host installs its own agent integrations.
			{ ensureIntegration: async () => true },
			transport,
			false
		);
		void this.workspaces.load();
		void this.loadAccounts();
	}

	/** The host's logins and its pick for new sessions; re-read on every health poll and Refresh.
	 *  It leaves `accountError` alone, so a poll can't hide why a switch failed. */
	async loadAccounts(): Promise<void> {
		const switches = this.accountSwitches;
		try {
			const settings = (await this.transport.invoke(
				'load_workbench_settings',
				undefined
			)) as WorkbenchSettings;
			this.claudeAccounts = settings.claudeAccounts ?? [];
			this.defaultAccountName = defaultAccountName(settings);
			// Read before a switch from here: its active account is older than the switch.
			if (switches !== this.accountSwitches) return;
			const active = settings.activeClaudeAccount;
			this.activeAccountId = this.claudeAccounts.some((a) => a.id === active)
				? (active ?? undefined)
				: undefined;
		} catch {
			/* An unreachable host keeps what was read last. */
		}
	}

	/** Sets the host's account for new Claude sessions; running ones keep theirs. */
	async setActiveAccount(id: string | undefined): Promise<void> {
		this.accountSwitches++;
		try {
			await this.transport.invoke('set_active_claude_account', { id: id ?? null });
			this.activeAccountId = id;
			this.accountError = null;
		} catch (e) {
			this.accountError = `Couldn't switch the account: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	/** The account new Claude sessions in the project start under; `undefined` follows the host's. */
	async setProjectAccount(project: ProjectConfig, accountId: string | undefined): Promise<void> {
		try {
			await this.control.updateProject({
				path: project.path,
				name: project.name,
				group: project.group,
				claudeAccountId: accountId
			});
			this.accountError = null;
		} catch (e) {
			this.accountError = `Couldn't set ${project.name}'s account: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	/** The server's project, or one named after the workspace when its list hasn't caught up. */
	getByPath(path: string): ProjectConfig | undefined {
		return this.control.projects.find((p) => p.path === path);
	}

	projectFor(ws: { projectPath: string; projectName: string }): ProjectConfig {
		return this.getByPath(ws.projectPath) ?? { name: ws.projectName, path: ws.projectPath };
	}

	/** Show the workspace for the project (or its worktree), opening it on the host if need be. */
	open(project: ProjectConfig, worktree?: WorktreeInfo): Promise<unknown> {
		const ws = worktree
			? this.workspaces.getByWorktreePath(worktree.path)
			: this.workspaces.getByProjectPath(project.path);
		if (ws) {
			this.workspaces.selectedId = ws.id;
			return Promise.resolve(null);
		}
		return worktree
			? this.workspaces.openWorktree(project, worktree.path, worktree.branch)
			: this.workspaces.open(project);
	}

	/** A new Claude session on the project's main checkout, or on the worktree. */
	async newSession(project: ProjectConfig, worktree?: WorktreeInfo): Promise<void> {
		if (!worktree) return this.sessions.startSessionByProject(project.path);
		const id =
			this.workspaces.getByWorktreePath(worktree.path)?.id ??
			(await this.workspaces.openWorktree(project, worktree.path, worktree.branch))?.workspaceId;
		if (id) await this.sessions.startSession(id);
	}

	/** The server was removed: stop following it and forget this device's state for it. */
	dispose(): void {
		this.workspaces.dispose();
		for (const ws of this.workspaces.workspaces)
			for (const tab of ws.terminalTabs) for (const pane of tab.panes) releaseChat(pane.id);
		try {
			localStorage.removeItem(this.uiKey);
		} catch {
			/* blocked storage holds nothing to forget */
		}
	}
}
