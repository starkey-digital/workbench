import type { ControlPlaneTransport } from '@workbench/transport';
import { baseName } from '@workbench/types';
import type {
	ProjectConfig,
	SentryAccountInfo,
	SentryIssue,
	SentryIssueDetail,
	SentryIssueTarget,
	SentryOverview,
	SentryPeriod,
	SentryStatus
} from '@workbench/types';
import {
	currentRow,
	filterIssues,
	issueKey,
	keepUnread,
	names,
	problemOf,
	projectRows,
	type IssueFilter,
	type IssueSort
} from './sentry-view.ts';

const TICK_MS = 30_000;
/** How old the overview gets before it is read again: while the page shows, and behind it. */
export const SHOWN_MAX_AGE_MS = 2 * 60_000;
export const HIDDEN_MAX_AGE_MS = 10 * 60_000;
/** Sentry's search can still list an issue just resolved; it stays hidden this long. */
const SETTLED_MS = 2 * 60_000;

const NOTHING: SentryOverview = { projects: [], issues: [], truncated: [], failures: [] };
const NO_FILTER: IssueFilter = { org: null, row: null, kind: 'all' };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const accountKey = (a: SentryAccountInfo) => `${a.id} ${a.server}`;
const target = (issue: SentryIssue): SentryIssueTarget => ({
	accountId: issue.accountId,
	server: issue.server,
	org: issue.org,
	issueId: issue.id
});

/**
 * Every account's projects and unresolved issues, as one machine's backend
 * reads them: the desktop's Sentry page and the phone's Sentry screens.
 */
export class SentryBoard {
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

	protected readonly transport: ControlPlaneTransport;
	/** That machine's Workbench projects, whose links group the Sentry ones. */
	private readonly workbenchProjects: () => ProjectConfig[];

	readonly projects = $derived(this.overview.projects);
	readonly failures = $derived(this.overview.failures);
	readonly truncated = $derived(this.overview.truncated);
	readonly rows = $derived.by(() => projectRows(this.overview, this.workbenchProjects()));
	/** The rows of the organization picked, with only its issues counted. */
	readonly shownRows = $derived.by(() =>
		projectRows(this.overview, this.workbenchProjects(), this.filter.org)
	);
	/** Every unresolved issue read, whatever the filter. */
	readonly unresolved = $derived(this.overview.issues);
	private readonly pickedKey = $derived.by(
		() => this.filter.row && currentRow(this.workbenchProjects(), this.filter.row)
	);
	/** The row whose issues are picked; undefined for none, or one with no Sentry project read. */
	readonly pickedRow = $derived.by(() => this.rows.find((r) => r.key === this.pickedKey));
	/** What to call the picked row, also while it has nothing to show; null for none. */
	readonly pickedName = $derived.by(() => {
		const key = this.pickedKey;
		const project = this.workbenchProjects().find((p) => p.path === key);
		return key && (this.pickedRow?.name || project?.name || baseName(key));
	});
	readonly issues = $derived.by(() =>
		filterIssues(this.unresolved, this.workbenchProjects(), this.filter, this.sort)
	);
	readonly problemCount = $derived(this.unresolved.filter(problemOf).length);
	readonly orgs = $derived(names(this.projects.map((p) => p.org)));
	readonly environments = $derived(names(this.projects.flatMap((p) => p.environments)));

	private run = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	/** The period and environment of the overview shown. */
	private shownFor = '';
	/** When each issue was resolved or ignored here, by `issueKey`. */
	private settled: Record<string, number> = {};

	constructor(transport: ControlPlaneTransport, workbenchProjects: () => ProjectConfig[]) {
		this.transport = transport;
		this.workbenchProjects = workbenchProjects;
	}

	/** Reads the accounts, then the overview when they changed or it is old. Again any time. */
	async load(): Promise<void> {
		this.timer ??= setInterval(() => this.tick(), TICK_MS);
		const accounts = await this.transport.invoke('sentry_accounts', undefined);
		const known = this.accounts.map(accountKey);
		const keys = accounts.map(accountKey);
		const removed = known.some((key) => !keys.includes(key));
		const added = keys.some((key) => !known.includes(key));
		this.setAccounts(accounts);
		// The organization or environment picked may have gone with the account.
		if (removed) this.clearFilters();
		// One removed is read for too: another account may read the same projects.
		if (removed || added) await this.refresh();
		else this.refreshIfOlder(this.maxAge());
	}

	dispose(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** How old the overview may get as things are now. */
	protected maxAge(): number {
		return SHOWN_MAX_AGE_MS;
	}

	private tick(): void {
		this.now = Date.now();
		this.refreshIfOlder(this.maxAge());
	}

	protected refreshIfOlder(age: number): void {
		if (!this.loading && Date.now() - (this.fetchedAt ?? 0) >= age) void this.refresh();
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
			const read = await this.transport.invoke('sentry_overview', {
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
			if (run === this.run) this.error = messageOf(e);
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

	/** Back to every issue of every environment; the caller refreshes. */
	protected clearFilters(): void {
		this.filter = NO_FILTER;
		this.environment = null;
	}

	/** What an account that is gone or on another server now had read goes: its issues' ids mean nothing there. */
	protected setAccounts(accounts: SentryAccountInfo[]): void {
		const kept = accounts.map(accountKey);
		for (const old of this.accounts) if (!kept.includes(accountKey(old))) this.forget(old.id);
		this.accounts = accounts;
	}

	private forget(accountId: string): void {
		const others = (item: { accountId: string }) => item.accountId !== accountId;
		this.overview = {
			...this.overview,
			projects: this.overview.projects.filter(others),
			issues: this.overview.issues.filter(others),
			failures: this.overview.failures.filter(others)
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
			const detail = await this.transport.invoke('sentry_issue', target(issue));
			if (this.selected === issue) this.detail = detail;
		} catch (e) {
			if (this.selected === issue) this.detailError = messageOf(e);
		}
	}

	private isSettled(issue: SentryIssue): boolean {
		return Date.now() - (this.settled[issueKey(issue)] ?? 0) < SETTLED_MS;
	}

	/** Resolve or ignore an issue: it leaves the list now, and comes back if Sentry refuses, which throws. */
	async settle(issue: SentryIssue, status: Exclude<SentryStatus, 'unresolved'>): Promise<void> {
		this.settled[issueKey(issue)] = Date.now();
		this.overview = {
			...this.overview,
			issues: this.overview.issues.filter((i) => i !== issue && !this.isSettled(i))
		};
		if (this.selected?.id === issue.id) this.select(null);
		try {
			await this.transport.invoke('sentry_set_status', { ...target(issue), status });
		} catch (e) {
			this.restore(issue);
			throw e;
		}
	}

	/** Undo a `settle`; throws when Sentry refuses. */
	async reopen(issue: SentryIssue): Promise<void> {
		await this.transport.invoke('sentry_set_status', { ...target(issue), status: 'unresolved' });
		this.restore(issue);
	}

	private restore(issue: SentryIssue): void {
		delete this.settled[issueKey(issue)];
		const others = this.overview.issues.filter((i) => issueKey(i) !== issueKey(issue));
		this.overview = { ...this.overview, issues: [...others, issue] };
	}

	/** Writes the issue out on that machine; answers the prompt for a session on it. */
	protected fixPrompt(issue: SentryIssue): Promise<string> {
		return this.transport.invoke('sentry_fix_prompt', target(issue));
	}
}
