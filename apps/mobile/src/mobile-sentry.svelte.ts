import type { ControlPlaneStore } from '@workbench/control-plane-ui';
import {
	HIDDEN_MAX_AGE_MS,
	issueKey,
	linkedProject,
	SentryBoard,
	SHOWN_MAX_AGE_MS
} from '@workbench/control-plane-ui/sentry';
import type { ControlPlaneTransport } from '@workbench/transport';
import type { ProjectConfig, SentryIssue, SentryStatus } from '@workbench/types';
import { errorText } from './error-text.ts';

/** How long Undo is offered. */
export const UNDO_MS = 6000;

type Deps = {
	store: Pick<ControlPlaneStore, 'projects' | 'loadProjects' | 'linkSentry'>;
	/** Starts Claude in a project's folder with a first message. */
	start: (projectPath: string, label: string, prompt: string) => Promise<void>;
	/** Says why something failed, on whichever screen is up. */
	notify: (text: string) => void;
};

/**
 * The phone's Sentry screens, over the connected machine's accounts: that
 * machine asks Sentry and keeps the tokens. Kept on the client, so Back from a
 * session lands where they were left.
 */
export class MobileSentry extends SentryBoard {
	open = $state(false);
	tab = $state<'projects' | 'issues'>('projects');
	/** What was just resolved or ignored here, while Undo is offered. */
	settledLast = $state.raw<{ issue: SentryIssue; status: SentryStatus } | null>(null);
	/** An issue to fix whose Sentry project isn't linked yet. */
	linking = $state.raw<SentryIssue | null>(null);
	/** A session is being started. */
	fixing = $state(false);

	private readonly deps: Deps;

	constructor(transport: ControlPlaneTransport, deps: Deps) {
		super(transport, () => deps.store.projects);
		this.deps = deps;
	}

	/** Nothing is read while the app is behind another one. */
	protected override maxAge(): number {
		if (document.hidden) return Infinity;
		return this.open ? SHOWN_MAX_AGE_MS : HIDDEN_MAX_AGE_MS;
	}

	/** With the machine's projects: a link made on the desktop since then moves a row. */
	override async refresh(): Promise<void> {
		await super.refresh();
		if (this.accounts.length > 0 && !this.error) void this.deps.store.loadProjects();
	}

	/** Leaving an issue ends asking for its project; reading it with another account doesn't. */
	override select(issue: SentryIssue | null): void {
		const asked = this.linking && issueKey(this.linking);
		this.linking = issue && issueKey(issue) === asked ? issue : null;
		super.select(issue);
	}

	show(): void {
		this.open = true;
		this.refreshIfOlder(SHOWN_MAX_AGE_MS);
	}

	/** From a project's own issues to the projects, else away. */
	back = (): void => {
		if (this.tab === 'issues' && this.filter.row) {
			this.setFilter({ row: null });
			this.tab = 'projects';
		} else this.open = false;
	};

	/** A project's own issues. */
	showProject(row: string): void {
		this.setFilter({ row });
		this.tab = 'issues';
	}

	/** As the board's, but offers Undo, or says why it failed, instead of throwing. */
	override async settle(
		issue: SentryIssue,
		status: Exclude<SentryStatus, 'unresolved'>
	): Promise<void> {
		try {
			await super.settle(issue, status);
		} catch (e) {
			this.deps.notify(`Couldn't change ${issue.shortId}: ${errorText(e)}`);
			return;
		}
		const settled = { issue, status };
		this.settledLast = settled;
		setTimeout(() => {
			if (this.settledLast === settled) this.settledLast = null;
		}, UNDO_MS);
	}

	async undo(): Promise<void> {
		const issue = this.settledLast?.issue;
		if (!issue) return;
		this.settledLast = null;
		try {
			await this.reopen(issue);
		} catch (e) {
			this.deps.notify(`Couldn't reopen ${issue.shortId}: ${errorText(e)}`);
		}
	}

	/** Start Claude on the issue in its linked project; asks for the project when it has none. */
	async fix(issue: SentryIssue): Promise<void> {
		if (this.fixing) return;
		this.fixing = true;
		// The desktop may have linked it, or moved its link, since the projects were read.
		const read = await this.deps.store.loadProjects();
		this.fixing = false;
		if (!read) {
			this.deps.notify(`Couldn't start on ${issue.shortId}: the projects couldn't be read`);
			return;
		}
		const project = linkedProject(this.deps.store.projects, issue);
		const open = this.selected;
		if (project) await this.startOn(issue, project.path);
		else if (open && issueKey(open) === issueKey(issue)) this.linking = open;
	}

	/** Link the project of the issue waiting on it, then fix that issue there. */
	async link(project: ProjectConfig): Promise<void> {
		const issue = this.linking;
		if (!issue || this.fixing) return;
		this.fixing = true;
		try {
			await this.deps.store.linkSentry(project.path, issue);
		} catch (e) {
			this.deps.notify(`Couldn't link ${issue.project}: ${errorText(e)}`);
			return;
		} finally {
			this.fixing = false;
			this.linking = null;
		}
		// The row it was in may be gone: it is its project's now.
		this.setFilter({ row: null });
		await this.startOn(issue, project.path);
	}

	private async startOn(issue: SentryIssue, projectPath: string): Promise<void> {
		if (this.fixing) return;
		this.fixing = true;
		try {
			// A refresh may have read it with another account since.
			const now = this.unresolved.find((i) => issueKey(i) === issueKey(issue)) ?? issue;
			await this.deps.start(projectPath, issue.shortId, await this.fixPrompt(now));
		} catch (e) {
			this.deps.notify(`Couldn't start on ${issue.shortId}: ${errorText(e)}`);
		} finally {
			this.fixing = false;
		}
	}
}
