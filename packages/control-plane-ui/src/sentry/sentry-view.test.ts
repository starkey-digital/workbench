import { describe, expect, it } from 'vitest';
import type {
	ProjectConfig,
	SentryFrame,
	SentryIssue,
	SentryOverview,
	SentryProject
} from '@workbench/types';
import {
	claimSentryLinks,
	filterIssues,
	hidesFrames,
	keepUnread,
	names,
	projectRows,
	sentryKey,
	visibleFrames,
	type IssueFilter
} from './sentry-view.ts';

const server = 'https://sentry.io';

function source(project: string, org = 'acme'): SentryProject {
	return {
		accountId: 'a',
		server,
		org,
		project,
		name: project,
		platform: null,
		environments: []
	};
}

function issue(id: string, project: string, change: Partial<SentryIssue> = {}): SentryIssue {
	return {
		accountId: 'a',
		server,
		org: 'acme',
		project,
		id,
		shortId: id,
		title: id,
		culprit: '',
		level: 'error',
		substatus: 'ongoing',
		events: 1,
		users: 1,
		firstSeen: '2026-12-01T00:00:00Z',
		lastSeen: '2026-12-24T00:00:00Z',
		permalink: '',
		trend: [],
		...change
	};
}

const ref = (project: string) => ({ server, org: 'acme', project });
const shop: ProjectConfig = {
	name: 'Shop',
	path: '/shop',
	sentryProjects: [ref('shop-web'), ref('shop-api')]
};

describe('projectRows', () => {
	const overview = {
		projects: [source('quiet'), source('noisy'), source('shop-web'), source('shop-api')],
		issues: [
			issue('1', 'noisy', { events: 900 }),
			issue('2', 'shop-web', { substatus: 'regressed', events: 5, trend: [[10, 2]] }),
			issue('3', 'shop-api', {
				substatus: 'new',
				events: 7,
				trend: [
					[10, 3],
					[5, 4]
				]
			})
		],
		truncated: [],
		failures: []
	};

	it('merges the Sentry projects linked to one Workbench project', () => {
		const row = projectRows(overview, [shop]).find((r) => r.path === '/shop');
		expect(row).toMatchObject({
			name: 'Shop',
			detail: 'acme/shop-web, acme/shop-api',
			problems: { escalating: 0, regressed: 1, new: 1 },
			problemCount: 2,
			open: 2,
			events: 12,
			trend: [
				[5, 4],
				[10, 5]
			]
		});
	});

	it('puts what got worse above what is only loud, and quiet projects last', () => {
		expect(projectRows(overview, [shop]).map((r) => r.name)).toEqual(['Shop', 'noisy', 'quiet']);
	});

	it('counts only the picked organization', () => {
		const both = { ...shop, sentryProjects: [ref('shop-web'), { ...ref('api'), org: 'beta' }] };
		const mixed: SentryOverview = {
			...overview,
			projects: [source('shop-web'), { ...source('api'), org: 'beta' }],
			issues: [issue('1', 'api', { org: 'beta', substatus: 'new', events: 4 })]
		};
		expect(projectRows(mixed, [both], 'acme')).toMatchObject([
			{ key: '/shop', detail: 'acme/shop-web', open: 0, events: 0, problemCount: 0 }
		]);
		expect(projectRows(mixed, [both], 'beta')).toMatchObject([
			{ key: '/shop', detail: 'beta/api', open: 1, events: 4, problemCount: 1 }
		]);
	});

	it('keeps an unlinked Sentry project on a row of its own', () => {
		const row = projectRows(overview, []).find((r) => r.name === 'shop-web');
		expect(row).toMatchObject({ key: sentryKey(ref('shop-web')), path: undefined, open: 1 });
	});
});

describe('filterIssues', () => {
	const issues = [
		issue('old', 'shop-web', { lastSeen: '2026-12-01T00:00:00Z', events: 50 }),
		issue('fresh', 'shop-api', { substatus: 'new', users: 9 }),
		issue('other', 'x', { org: 'beta', substatus: 'escalating', lastSeen: '2026-12-10T00:00:00Z' })
	];
	const ids = (change: Partial<IssueFilter>, sort: 'lastSeen' | 'events' | 'users' = 'lastSeen') =>
		filterIssues(issues, [shop], { org: null, row: null, kind: 'all', ...change }, sort).map(
			(i) => i.id
		);

	it('filters by organization, project row and what changed', () => {
		expect(ids({ org: 'beta' })).toEqual(['other']);
		expect(ids({ row: '/shop' })).toEqual(['fresh', 'old']);
		// Picked before it was linked to Shop.
		expect(ids({ row: sentryKey(ref('shop-web')) })).toEqual(['fresh', 'old']);
		expect(ids({ row: 'unread' })).toEqual([]);
		expect(ids({ kind: 'problems' })).toEqual(['fresh', 'other']);
		expect(ids({ kind: 'new' })).toEqual(['fresh']);
	});

	it('sorts by last seen, events or users', () => {
		expect(ids({})).toEqual(['fresh', 'other', 'old']);
		expect(ids({}, 'events')[0]).toBe('old');
		expect(ids({}, 'users')[0]).toBe('fresh');
	});
});

describe('keepUnread', () => {
	const last = {
		projects: [source('web'), source('shop', 'beta')],
		issues: [issue('1', 'web'), issue('2', 'shop', { org: 'beta' }), issue('gone', 'web')],
		truncated: ['acme', 'beta'],
		failures: []
	};
	const after = (org: string | null, accountId = 'a') =>
		keepUnread(last, {
			projects: [source('web')],
			issues: [issue('1', 'web', { events: 9 })],
			truncated: [],
			failures: [{ accountId, org, message: '' }]
		});

	// 'gone' is dropped in both: its project was read, whichever account it came from.
	it('keeps what was last read of an organization or account that failed', () => {
		for (const org of ['beta', null]) {
			expect(after(org).truncated).toEqual(['beta']);
			expect(after(org).projects.map((p) => p.project)).toEqual(['web', 'shop']);
			expect(after(org).issues.map((i) => [i.id, i.events])).toEqual([
				['1', 9],
				['2', 1]
			]);
		}
	});

	it('lists an issue once when its project was renamed', () => {
		const next = {
			projects: [source('frontend')],
			issues: [issue('1', 'frontend', { accountId: 'b' })],
			truncated: [],
			failures: [{ accountId: 'a', org: null, message: '' }]
		};
		const kept = keepUnread(last, next).issues.filter((i) => i.id === '1');
		expect(kept.map((i) => i.project)).toEqual(['frontend']);
	});

	it('drops what was read and is gone', () => {
		expect(after('acme').issues.map((i) => i.id)).toEqual(['1']);
		expect(after(null, 'other').issues.map((i) => i.id)).toEqual(['1']);
	});
});

describe('claimSentryLinks', () => {
	it('moves a Sentry project to its new owner', () => {
		const owner = { name: 'New', path: '/new', sentryProjects: [ref('shop-web')] };
		const [before, after] = claimSentryLinks([shop, owner], owner);
		expect(before.sentryProjects).toEqual([ref('shop-api')]);
		expect(after).toBe(owner);
	});

	it('leaves projects that lose nothing untouched', () => {
		const owner = { name: 'New', path: '/new' };
		expect(claimSentryLinks([shop, owner], owner)[0]).toBe(shop);
	});
});

it('names drops repeats and the unnamed environment', () => {
	expect(names(['prod', '', 'dev', 'prod'])).toEqual(['dev', 'prod']);
});

describe('visibleFrames', () => {
	const frame = (name: string, inApp: boolean): SentryFrame => ({
		function: name,
		file: '',
		line: null,
		inApp,
		context: []
	});
	const own = frame('own', true);
	const library = frame('library', false);

	it('hides library frames only beside our own', () => {
		expect(visibleFrames([library, own], false)).toEqual([own]);
		expect(visibleFrames([library, own], true)).toEqual([library, own]);
		expect(visibleFrames([library], false)).toEqual([library]);
	});

	it('says when a stack hides any', () => {
		const stack = (...frames: SentryFrame[]) => [{ kind: '', value: '', frames }];
		expect(hidesFrames(stack(library, own))).toBe(true);
		expect(hidesFrames(stack(library))).toBe(false);
	});
});
