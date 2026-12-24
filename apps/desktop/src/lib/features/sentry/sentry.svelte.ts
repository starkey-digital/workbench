import { invoke } from '@tauri-apps/api/core';
import { toast } from 'svelte-sonner';
import type { InstancesStore } from '$features/instances/instances.svelte';
import { log } from '$lib/log';
import type { ClaudeSessionStore } from '$stores/claudeSessions.svelte';
import type { ProjectStore } from '$stores/projects.svelte';
import type { WorkspaceStore } from '$stores/workspaces.svelte';
import type {
	SentryAccountEdit,
	SentryAccountInfo,
	SentryIssue,
	SentryIssueDetail,
	SentryOverview,
	SentryPeriod,
	SentryProjectRef,
	SentryStatus
} from '$types/sentry';
import {
	filterIssues,
	issueKey,
	keepUnread,
	linkedProject,
	names,
	problemOf,
	projectRows,
	type IssueFilter,
	type IssueSort
} from './sentry-view';

const TICK_MS = 30_000;
/** How old the overview gets before it is read again: while the page shows, and behind it. */
const SHOWN_MAX_AGE_MS = 2 * 60_000;
const HIDDEN_MAX_AGE_MS = 10 * 60_000;
/** Sentry's search can still list an issue just resolved; it stays hidden this long. */
const SETTLED_MS = 2 * 60_000;

const NOTHING: SentryOverview = { projects: [], issues: [], truncated: [], failures: [] };
const NO_FILTER: IssueFilter = { org: null, row: null, kind: 'all' };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const target = (issue: SentryIssue) => ({
	accountId: issue.accountId,
	server: issue.server,
	org: issue.org,
	issueId: issue.id
});

type Deps = {
	projects: Pick<ProjectStore, 'projects' | 'linkSentry'>;
	workspaces: Pick<WorkspaceStore, 'visits'>;
	instances: Pick<InstancesStore, 'visits' | 'activeId' | 'activeRemote' | 'localId' | 'setActive'>;
	sessions: Pick<ClaudeSessionStore, 'startAgentActionByProject'>;
};

/** The Sentry page: every account's projects and unresolved issues, and what to do with them. */
export class SentryStore {
	accounts = $state.raw<SentryAccountInfo[]>([]);
	private overview = $state.raw(NOTHING);
	/** When the overview shown was read; null before the first. */
	fetchedAt = $state<number | null>(null);
	loading = $state(false);
	error = $state('');
	/** The clock ages are shown against, moved on by each tick. */
	now = $state(Date.now());

	period = $state<SentryPeriod>('24h');
	environment = $state<string | null>(null);
	filter = $state.raw(NO_FILTER);
	sort = $state<IssueSort>('lastSeen');

	selected = $state.raw<SentryIssue | null>(null);
	detail = $state.raw<SentryIssueDetail | null>(null);
	detailError = $state('');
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

	readonly projects = $derived(this.overview.projects);
	readonly failures = $derived(this.overview.failures);
	readonly truncated = $derived(this.overview.truncated);
	readonly rows = $derived.by(() => projectRows(this.overview, this.deps.projects.projects));
	readonly issues = $derived.by(() =>
		filterIssues(this.overview.issues, this.deps.projects.projects, this.filter, this.sort)
	);
	readonly problemCount = $derived(this.overview.issues.filter(problemOf).length);
	readonly orgs = $derived(names(this.projects.map((p) => p.org)));
	readonly environments = $derived(names(this.projects.flatMap((p) => p.environments)));

	private run = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	/** The period and environment of the overview shown. */
	private shownFor = '';
	/** When each issue was resolved or ignored here, by `issueKey`. */
	private settled: Record<string, number> = {};

	constructor(deps: Deps) {
		this.deps = deps;
	}

	async load(): Promise<void> {
		this.timer ??= setInterval(() => this.tick(), TICK_MS);
		this.accounts = await invoke<SentryAccountInfo[]>('sentry_accounts');
		await this.refresh();
	}

	dispose(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	private tick(): void {
		this.now = Date.now();
		this.refreshIfOlder(this.open ? SHOWN_MAX_AGE_MS : HIDDEN_MAX_AGE_MS);
	}

	private refreshIfOlder(age: number): void {
		if (!this.loading && Date.now() - (this.fetchedAt ?? 0) >= age) void this.refresh();
	}

	toggle(): void {
		this.openedAt = this.open ? null : this.place;
		if (this.open) this.refreshIfOlder(TICK_MS);
	}

	async refresh(): Promise<void> {
		const run = ++this.run;
		if (this.accounts.length === 0) {
			this.overview = NOTHING;
			this.fetchedAt = null;
			this.loading = false;
			return;
		}
		this.loading = true;
		const asked = `${this.period}/${this.environment}`;
		try {
			const read = await invoke<SentryOverview>('sentry_overview', {
				period: this.period,
				environment: this.environment
			});
			if (run !== this.run) return;
			const overview = asked === this.shownFor ? keepUnread(this.overview, read) : read;
			this.overview = { ...overview, issues: overview.issues.filter((i) => !this.isSettled(i)) };
			this.shownFor = asked;
			this.followSelected();
			this.fetchedAt = this.now = Date.now();
			this.error = '';
		} catch (e) {
			if (run !== this.run) return;
			log.warn('SentryStore', 'Failed to read the overview:', e);
			this.error = message(e);
		} finally {
			if (run === this.run) this.loading = false;
		}
	}

	/** The open issue may now come from another account, which is then the one to act with. */
	private followSelected(): void {
		const open = this.selected;
		const now = open && this.overview.issues.find((i) => issueKey(i) === issueKey(open));
		if (now && now.accountId !== open.accountId) this.select(now);
	}

	setPeriod(period: SentryPeriod): void {
		this.period = period;
		void this.refresh();
	}

	setEnvironment(environment: string | null): void {
		this.environment = environment;
		void this.refresh();
	}

	setFilter(change: Partial<IssueFilter>): void {
		this.filter = { ...this.filter, ...change };
	}

	/** Checks the token, then saves; throws why it didn't. */
	async putAccount(edit: SentryAccountEdit): Promise<void> {
		const saved = await invoke<SentryAccountInfo>('sentry_put_account', { edit });
		const old = this.accounts.find((a) => a.id === saved.id);
		if (old && old.server !== saved.server) this.forget(saved.id);
		this.accounts = old
			? this.accounts.map((a) => (a.id === saved.id ? saved : a))
			: [...this.accounts, saved];
		void this.refresh();
	}

	async removeAccount(id: string): Promise<void> {
		await invoke('sentry_remove_account', { id });
		this.accounts = this.accounts.filter((a) => a.id !== id);
		this.filter = NO_FILTER;
		this.environment = null;
		this.forget(id);
		void this.refresh();
	}

	/** Drop what an account read: its issues' ids mean nothing on another server. */
	private forget(accountId: string): void {
		const others = (item: { accountId: string }) => item.accountId !== accountId;
		this.overview = {
			...this.overview,
			projects: this.overview.projects.filter(others),
			issues: this.overview.issues.filter(others)
		};
		if (this.selected?.accountId === accountId) this.select(null);
	}

	select(issue: SentryIssue | null): void {
		this.selected = issue;
		this.detail = null;
		this.detailError = '';
		if (issue) void this.loadDetail(issue);
	}

	private async loadDetail(issue: SentryIssue): Promise<void> {
		try {
			const detail = await invoke<SentryIssueDetail>('sentry_issue', target(issue));
			if (this.selected === issue) this.detail = detail;
		} catch (e) {
			if (this.selected === issue) this.detailError = message(e);
		}
	}

	private isSettled(issue: SentryIssue): boolean {
		return Date.now() - (this.settled[issueKey(issue)] ?? 0) < SETTLED_MS;
	}

	/** Resolve or ignore an issue: it leaves the list now, and comes back if Sentry refuses. */
	async settle(issue: SentryIssue, status: Exclude<SentryStatus, 'unresolved'>): Promise<void> {
		this.settled[issueKey(issue)] = Date.now();
		this.overview = {
			...this.overview,
			issues: this.overview.issues.filter((i) => i !== issue && !this.isSettled(i))
		};
		if (this.selected?.id === issue.id) this.select(null);
		try {
			await invoke('sentry_set_status', { ...target(issue), status });
			toast.success(`${issue.shortId} ${status}`, {
				action: { label: 'Undo', onClick: () => void this.reopen(issue) }
			});
		} catch (e) {
			this.restore(issue);
			toast.error(`Couldn't change ${issue.shortId}: ${message(e)}`);
		}
	}

	private async reopen(issue: SentryIssue): Promise<void> {
		try {
			await invoke('sentry_set_status', { ...target(issue), status: 'unresolved' });
			this.restore(issue);
		} catch (e) {
			toast.error(`Couldn't reopen ${issue.shortId}: ${message(e)}`);
		}
	}

	private restore(issue: SentryIssue): void {
		delete this.settled[issueKey(issue)];
		const others = this.overview.issues.filter((i) => issueKey(i) !== issueKey(issue));
		this.overview = { ...this.overview, issues: [...others, issue] };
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
			const prompt = await invoke<string>('sentry_fix_prompt', target(issue));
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
		this.filter = { ...this.filter, row: null };
		if (fix) await this.fix(fix);
	}
}
