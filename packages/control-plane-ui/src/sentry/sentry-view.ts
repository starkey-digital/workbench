import type {
	ProjectConfig,
	SentryException,
	SentryFrame,
	SentryIssue,
	SentryOverview,
	SentryPeriod,
	SentryProject,
	SentryProjectRef,
	SentryTrend
} from '@workbench/types';

/** Sentry's substatuses that say something changed, worst first. */
export const PROBLEMS = ['escalating', 'regressed', 'new'] as const;
export type Problem = (typeof PROBLEMS)[number];

export const PROBLEM_TONE: Record<Problem, string> = {
	escalating: 'border-wb-err/40 text-wb-err',
	regressed: 'border-wb-warn/40 text-wb-warn',
	new: 'border-wb-accent/40 text-wb-accent'
};

export type IssueKind = 'all' | 'problems' | Problem;
export type IssueSort = 'lastSeen' | 'events' | 'users';

export const PERIOD_LABELS: Record<SentryPeriod, string> = {
	'24h': 'Last 24 hours',
	'14d': 'Last 14 days'
};
export const KIND_LABELS: Record<IssueKind, string> = {
	all: 'All unresolved',
	problems: 'Changed for the worse',
	escalating: 'Escalating',
	regressed: 'Regressed',
	new: 'New'
};
export const SORT_LABELS: Record<IssueSort, string> = {
	lastSeen: 'Last seen',
	events: 'Most events',
	users: 'Most users'
};

export interface IssueFilter {
	org: string | null;
	/** A `ProjectRow.key`. */
	row: string | null;
	kind: IssueKind;
}

/** One line of the overview: a Workbench project with all its Sentry projects, or an unlinked one. */
export interface ProjectRow {
	key: string;
	name: string;
	detail: string;
	/** The Workbench project's folder, when linked. */
	path?: string;
	sources: SentryProject[];
	problems: Record<Problem, number>;
	problemCount: number;
	open: number;
	events: number;
	trend: SentryTrend;
}

export function sentryKey(ref: SentryProjectRef): string {
	return `${ref.server}/${ref.org}/${ref.project}`;
}

export function sameSentryProject(a: SentryProjectRef, b: SentryProjectRef): boolean {
	return sentryKey(a) === sentryKey(b);
}

/** An issue whichever account reads it. */
export function issueKey(issue: Pick<SentryIssue, 'server' | 'id'>): string {
	return `${issue.server}/${issue.id}`;
}

/**
 * `next`, with what was last read of the accounts and organizations it couldn't
 * read. A project another account did read is as `next` says.
 */
export function keepUnread(last: SentryOverview, next: SentryOverview): SentryOverview {
	const read = new Set(next.projects.map(sentryKey));
	const unread = (item: SentryProjectRef & { accountId: string }) =>
		!read.has(sentryKey(item)) &&
		next.failures.some((f) => f.accountId === item.accountId && (!f.org || f.org === item.org));
	// By key too: an issue keeps its id when its project's slug changes.
	const listed = new Set(next.issues.map(issueKey));
	const issues = last.issues.filter((i) => unread(i) && !listed.has(issueKey(i)));
	const capped = last.truncated.filter((org) => issues.some((i) => i.org === org));
	return {
		...next,
		projects: [...next.projects, ...last.projects.filter(unread)],
		issues: [...next.issues, ...issues],
		truncated: [...new Set([...next.truncated, ...capped])]
	};
}

/** `owner`'s Sentry projects taken off every other project: each has one owner at most. */
export function claimSentryLinks(projects: ProjectConfig[], owner: ProjectConfig): ProjectConfig[] {
	const claimed = new Set(owner.sentryProjects?.map(sentryKey));
	return projects.map((p) => {
		if (p.path === owner.path || !p.sentryProjects?.some((r) => claimed.has(sentryKey(r))))
			return p;
		const left = p.sentryProjects.filter((r) => !claimed.has(sentryKey(r)));
		return { ...p, sentryProjects: left.length ? left : undefined };
	});
}

export function linkedProject(
	projects: ProjectConfig[],
	ref: SentryProjectRef
): ProjectConfig | undefined {
	return projects.find((p) => p.sentryProjects?.some((r) => sameSentryProject(r, ref)));
}

export function problemOf(issue: SentryIssue): Problem | null {
	return PROBLEMS.find((p) => p === issue.substatus) ?? null;
}

function sumTrends(issues: SentryIssue[]): SentryTrend {
	const buckets: Record<number, number> = {};
	for (const { trend } of issues)
		for (const [at, count] of trend) buckets[at] = (buckets[at] ?? 0) + count;
	return Object.entries(buckets)
		.map(([at, count]): [number, number] => [Number(at), count])
		.sort(([a], [b]) => a - b);
}

function groupBy<T>(items: T[], key: (item: T) => string): Record<string, T[]> {
	const groups: Record<string, T[]> = {};
	for (const item of items) (groups[key(item)] ??= []).push(item);
	return groups;
}

/** The key of the row an issue or Sentry project belongs to. */
export function rowKey(projects: ProjectConfig[], ref: SentryProjectRef): string {
	return linkedProject(projects, ref)?.path ?? sentryKey(ref);
}

/** A row's key as the links are now: an unlinked Sentry project may have been linked since. */
export function currentRow(projects: ProjectConfig[], key: string): string {
	return projects.find((p) => p.sentryProjects?.some((r) => sentryKey(r) === key))?.path ?? key;
}

/**
 * Every project, the ones where something changed first, then the loudest. With
 * `org`, only that organization's Sentry projects and issues count.
 */
export function projectRows(
	overview: SentryOverview,
	projects: ProjectConfig[],
	org: string | null = null
): ProjectRow[] {
	const inOrg = (item: SentryProjectRef) => !org || item.org === org;
	const sources = groupBy(overview.projects.filter(inOrg), (p) => rowKey(projects, p));
	const issues = groupBy(overview.issues.filter(inOrg), (i) => rowKey(projects, i));
	return Object.entries(sources)
		.map(([key, sources]): ProjectRow => {
			const project = linkedProject(projects, sources[0]);
			const own = issues[key] ?? [];
			const count = (problem: Problem) => own.filter((i) => i.substatus === problem).length;
			const problems = {
				escalating: count('escalating'),
				regressed: count('regressed'),
				new: count('new')
			};
			return {
				key,
				name: project?.name ?? sources[0].name,
				detail: sources.map((s) => `${s.org}/${s.project}`).join(', '),
				path: project?.path,
				sources,
				problems,
				problemCount: problems.escalating + problems.regressed + problems.new,
				open: own.length,
				events: own.reduce((sum, i) => sum + i.events, 0),
				trend: sumTrends(own)
			};
		})
		.sort(
			(a, b) =>
				b.problemCount - a.problemCount || b.events - a.events || a.name.localeCompare(b.name)
		);
}

export function filterIssues(
	issues: SentryIssue[],
	projects: ProjectConfig[],
	filter: IssueFilter,
	sort: IssueSort
): SentryIssue[] {
	const row = filter.row && currentRow(projects, filter.row);
	return issues
		.filter(
			(i) =>
				(!filter.org || i.org === filter.org) &&
				(!row || rowKey(projects, i) === row) &&
				(filter.kind === 'all' ||
					(filter.kind === 'problems' ? problemOf(i) !== null : i.substatus === filter.kind))
		)
		.sort((a, b) =>
			sort === 'lastSeen' ? b.lastSeen.localeCompare(a.lastSeen) : b[sort] - a[sort]
		);
}

/** Each name once, sorted. A project's unnamed environment is `''`: it can't be asked for. */
export function names(all: string[]): string[] {
	return [...new Set(all)].filter(Boolean).sort();
}

/** "1.2k" past a thousand. */
export function compact(count: number): string {
	return Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(
		count
	);
}

/** A stack without its library frames, unless `all` or it has nothing else. */
export function visibleFrames(frames: SentryFrame[], all: boolean): SentryFrame[] {
	return all || !frames.some((f) => f.inApp) ? frames : frames.filter((f) => f.inApp);
}

/** Whether `visibleFrames` leaves any out of these stacks. */
export function hidesFrames(exceptions: SentryException[]): boolean {
	return exceptions.some((e) => visibleFrames(e.frames, false).length < e.frames.length);
}
