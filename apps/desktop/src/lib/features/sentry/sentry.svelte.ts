import { invoke } from '@tauri-apps/api/core';
import {
	HIDDEN_MAX_AGE_MS,
	linkedProject,
	SentryBoard,
	SHOWN_MAX_AGE_MS
} from '@workbench/control-plane-ui/sentry';
import { createTauriTransport } from '@workbench/transport';
import { toast } from 'svelte-sonner';
import type { InstancesStore } from '$features/instances/instances.svelte';
import type { ClaudeSessionStore } from '$stores/claudeSessions.svelte';
import type { ProjectStore } from '$stores/projects.svelte';
import type { WorkspaceStore } from '$stores/workspaces.svelte';
import type {
	SentryAccountEdit,
	SentryAccountInfo,
	SentryIssue,
	SentryProjectRef,
	SentryStatus
} from '$types/sentry';

/** An overview older than this is read again when the page opens. */
const OPENED_MAX_AGE_MS = 30_000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Deps = {
	projects: Pick<ProjectStore, 'projects' | 'linkSentry'>;
	workspaces: Pick<WorkspaceStore, 'visits'>;
	instances: Pick<InstancesStore, 'visits' | 'activeId' | 'activeRemote' | 'localId' | 'setActive'>;
	sessions: Pick<ClaudeSessionStore, 'startAgentActionByProject'>;
};

/** The Sentry page: this machine's accounts, and what to do with their issues. */
export class SentryStore extends SentryBoard {
	/** The issue a session is being started for. */
	fixing = $state<string | null>(null);
	/** A Sentry project being linked, and the issue to fix once it is. */
	linking = $state.raw<{ ref: SentryProjectRef; fix?: SentryIssue } | null>(null);

	private readonly deps: Deps;
	/** Where the person was when they opened the page; going anywhere closes it. */
	private openedAt = $state<string | null>(null);
	private readonly place = $derived.by(() => {
		const { instances, workspaces } = this.deps;
		return `${instances.visits}:${instances.activeRemote?.visits ?? workspaces.visits}`;
	});
	readonly open = $derived(this.openedAt === this.place);

	constructor(deps: Deps) {
		// Always this machine's, whichever server the app shows.
		super(createTauriTransport(), () => deps.projects.projects);
		this.deps = deps;
	}

	protected override maxAge(): number {
		return this.open ? SHOWN_MAX_AGE_MS : HIDDEN_MAX_AGE_MS;
	}

	toggle(): void {
		this.openedAt = this.open ? null : this.place;
		if (this.open) this.refreshIfOlder(OPENED_MAX_AGE_MS);
	}

	/** Checks the token, then saves; throws why it didn't. */
	async putAccount(edit: SentryAccountEdit): Promise<void> {
		const saved = await invoke<SentryAccountInfo>('sentry_put_account', { edit });
		this.setAccounts(
			this.accounts.some((a) => a.id === saved.id)
				? this.accounts.map((a) => (a.id === saved.id ? saved : a))
				: [...this.accounts, saved]
		);
		void this.refresh();
	}

	async removeAccount(id: string): Promise<void> {
		await invoke('sentry_remove_account', { id });
		this.setAccounts(this.accounts.filter((a) => a.id !== id));
		this.clearFilters();
		void this.refresh();
	}

	/** As the board's, but says how it went instead of throwing. */
	override async settle(
		issue: SentryIssue,
		status: Exclude<SentryStatus, 'unresolved'>
	): Promise<void> {
		try {
			await super.settle(issue, status);
			toast.success(`${issue.shortId} ${status}`, {
				action: { label: 'Undo', onClick: () => void this.undo(issue) }
			});
		} catch (e) {
			toast.error(`Couldn't change ${issue.shortId}: ${message(e)}`);
		}
	}

	private async undo(issue: SentryIssue): Promise<void> {
		try {
			await this.reopen(issue);
		} catch (e) {
			toast.error(`Couldn't reopen ${issue.shortId}: ${message(e)}`);
		}
	}

	/** Start a Claude session on the issue in its linked project; asks for the project when it has none. */
	async fix(issue: SentryIssue): Promise<void> {
		if (this.fixing) return;
		const project = linkedProject(this.deps.projects.projects, issue);
		if (!project) {
			this.linking = { ref: issue, fix: issue };
			return;
		}
		this.fixing = issue.id;
		try {
			const prompt = await this.fixPrompt(issue);
			// The linked folders are this machine's.
			const { instances, sessions } = this.deps;
			if (instances.activeId !== instances.localId) instances.setActive(instances.localId);
			await sessions.startAgentActionByProject(
				project.path,
				{ name: issue.shortId, prompt },
				'claude'
			);
		} catch (e) {
			toast.error(`Couldn't start on ${issue.shortId}: ${message(e)}`);
		} finally {
			this.fixing = null;
		}
	}

	/** Link the project being linked, then fix the issue that asked for it. */
	async link(projectPath: string): Promise<void> {
		if (!this.linking) return;
		const { ref, fix } = this.linking;
		const { server, org, project } = ref;
		await this.deps.projects.linkSentry(projectPath, { server, org, project });
		this.linking = null;
		// The row it was in may be gone: it is its project's now.
		this.setFilter({ row: null });
		if (fix) await this.fix(fix);
	}
}
