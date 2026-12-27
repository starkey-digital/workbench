/** A saved login, without its token: that never leaves the backend. */
export interface SentryAccountInfo {
	id: string;
	name: string;
	/** The server's origin, e.g. `https://sentry.io`. */
	server: string;
}

/** An account to add (no `id`) or change. A blank `token` keeps the saved one. */
export interface SentryAccountEdit {
	id?: string;
	name: string;
	server: string;
	token: string;
}

/** A Sentry project, by server rather than account, so a new token keeps its links. */
export interface SentryProjectRef {
	server: string;
	org: string;
	project: string;
}

export type SentryPeriod = '24h' | '14d';
export type SentryStatus = 'resolved' | 'ignored' | 'unresolved';

export interface SentryProject extends SentryProjectRef {
	/** An account that can read it. */
	accountId: string;
	name: string;
	platform: string | null;
	environments: string[];
}

/** Events in one bucket: `[unix seconds, count]`. */
export type SentryTrend = [at: number, count: number][];

export interface SentryIssue extends SentryProjectRef {
	accountId: string;
	id: string;
	shortId: string;
	title: string;
	culprit: string;
	level: string;
	/** `new`, `regressed`, `escalating`, `ongoing`; whatever else Sentry adds. */
	substatus: string;
	/** Over the period shown, like `users` and `trend`. */
	events: number;
	users: number;
	firstSeen: string;
	lastSeen: string;
	permalink: string;
	trend: SentryTrend;
}

/** An issue, and the account to read or change it with. */
export interface SentryIssueTarget {
	accountId: string;
	server: string;
	org: string;
	issueId: string;
}

export interface SentryFailure {
	accountId: string;
	org: string | null;
	message: string;
}

export interface SentryOverview {
	projects: SentryProject[];
	issues: SentryIssue[];
	/** Organizations with more unresolved issues than were read. */
	truncated: string[];
	failures: SentryFailure[];
}

export interface SentryFrame {
	function: string;
	file: string;
	line: number | null;
	inApp: boolean;
	context: [line: number, code: string][];
}

export interface SentryException {
	kind: string;
	value: string;
	/** The failing call first. */
	frames: SentryFrame[];
}

/** An issue over its whole life, with its latest event. */
export interface SentryIssueDetail {
	shortId: string;
	title: string;
	culprit: string;
	level: string;
	permalink: string;
	events: number;
	users: number;
	firstSeen: string;
	lastSeen: string;
	firstRelease: string | null;
	lastRelease: string | null;
	message: string;
	eventAt: string | null;
	exceptions: SentryException[];
	tags: { key: string; value: string }[];
}
