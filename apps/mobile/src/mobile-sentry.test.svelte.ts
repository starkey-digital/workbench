import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneStore } from '@workbench/control-plane-ui';
import { createMockTransport, type MockTransport } from '@workbench/transport';
import type { ProjectConfig, SentryIssue, SentryOverview } from '@workbench/types';
import { MobileSentry, UNDO_MS } from './mobile-sentry.svelte.ts';
import { sentrySummary } from './sentry-format.ts';

const server = 'https://sentry.io';
const link = { server, org: 'acme', project: 'web' };
const account = { id: 'a', name: 'Work', server };

const issue = (id: string, substatus = 'new'): SentryIssue => ({
	...link,
	accountId: 'a',
	id,
	shortId: `WEB-${id}`,
	title: id,
	culprit: '',
	level: 'error',
	substatus,
	events: 1,
	users: 1,
	firstSeen: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-24T00:00:00Z',
	permalink: '',
	trend: []
});

const overview = (): SentryOverview => ({
	projects: [{ ...link, accountId: 'a', name: 'Web', platform: null, environments: [] }],
	issues: [issue('1'), issue('2', 'ongoing')],
	truncated: [],
	failures: []
});

describe('MobileSentry', () => {
	let transport: MockTransport;
	let store: ControlPlaneStore;
	let sentry: MobileSentry;
	let overviews: number;
	/** The projects as the machine has them. */
	let saved: ProjectConfig[];
	const start = vi.fn(async () => {});
	const notify = vi.fn();

	const ids = () => sentry.issues.map((i) => i.id).sort();

	beforeEach(async () => {
		vi.useFakeTimers();
		overviews = 0;
		start.mockClear();
		notify.mockClear();
		transport = createMockTransport();
		transport.mockInvoke('sentry_accounts', () => [account]);
		transport.mockInvoke('sentry_overview', () => {
			overviews += 1;
			return overview();
		});
		transport.mockInvoke('sentry_set_status', () => undefined);
		transport.mockInvoke('sentry_fix_prompt', () => 'Fix it');
		transport.mockInvoke('sentry_issue', () => new Promise<never>(() => {}));
		saved = [
			{ name: 'App', path: '/app' },
			{ name: 'Old', path: '/old', sentryProjects: [{ ...link, project: 'api' }] }
		];
		transport.mockInvoke('list_projects', () => saved);
		store = new ControlPlaneStore(transport);
		store.projects = saved;
		sentry = new MobileSentry(transport, { store, start, notify });
		await sentry.load();
	});

	afterEach(() => {
		sentry.dispose();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('reads again on wake only once the overview is old, and never while hidden', async () => {
		await sentry.load();
		expect(overviews).toBe(1);

		const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(overviews).toBe(1);

		hidden.mockReturnValue(false);
		await sentry.load();
		expect(overviews).toBe(2);
	});

	it('drops what an account removed on the host had read', async () => {
		transport.mockInvoke('sentry_accounts', () => []);
		await sentry.load();
		expect(ids()).toEqual([]);
		expect(sentry.fetchedAt).toBeNull();
	});

	it('reads the projects a removed account shared with another one again', async () => {
		const other = { ...account, id: 'b' };
		transport.mockInvoke('sentry_accounts', () => [account, other]);
		transport.mockInvoke('sentry_overview', () => ({
			...overview(),
			failures: [{ accountId: 'a', org: 'locked', message: 'no scope' }]
		}));
		await sentry.load();
		expect(sentry.failures).toHaveLength(1);

		transport.mockInvoke('sentry_accounts', () => [other]);
		transport.mockInvoke('sentry_overview', () => ({
			...overview(),
			issues: [{ ...issue('1'), accountId: 'b' }]
		}));
		await sentry.load();
		expect(sentry.issues.map((i) => i.accountId)).toEqual(['b']);
		expect(sentry.failures).toEqual([]);
	});

	it('drops the filters with an account that is gone', async () => {
		const other = { ...account, id: 'b' };
		transport.mockInvoke('sentry_accounts', () => [account, other]);
		await sentry.load();
		sentry.setFilter({ org: 'beta' });
		await sentry.load();
		expect(sentry.filter.org).toBe('beta');
		transport.mockInvoke('sentry_accounts', () => [account]);
		await sentry.load();
		expect(sentry.filter.org).toBeNull();
		expect(ids()).toEqual(['1', '2']);
	});

	it('asks a machine without accounts for nothing more', async () => {
		const listed = vi.fn(() => saved);
		transport.mockInvoke('list_projects', listed);
		transport.mockInvoke('sentry_accounts', () => []);
		await sentry.load();
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(listed).not.toHaveBeenCalled();
	});

	it('goes Back from a project to the projects, then away', () => {
		sentry.show();
		sentry.showProject(sentry.rows[0].key);
		expect(sentry.tab).toBe('issues');
		sentry.back();
		expect([sentry.open, sentry.tab, sentry.filter.row]).toEqual([true, 'projects', null]);
		sentry.back();
		expect(sentry.open).toBe(false);
	});

	it('offers Undo for a while after settling an issue', async () => {
		const first = sentry.issues.find((i) => i.id === '1')!;
		await sentry.settle(first, 'resolved');
		expect(ids()).toEqual(['2']);
		await sentry.undo();
		expect(ids()).toEqual(['1', '2']);
		expect(sentry.settledLast).toBeNull();

		await sentry.settle(first, 'ignored');
		await vi.advanceTimersByTimeAsync(UNDO_MS);
		expect(sentry.settledLast).toBeNull();
	});

	it('puts an issue back and says why when Sentry refuses', async () => {
		transport.mockInvoke('sentry_set_status', () => Promise.reject(new Error('no scope')));
		await sentry.settle(sentry.issues[0], 'resolved');
		expect(ids()).toEqual(['1', '2']);
		expect(sentry.settledLast).toBeNull();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining('no scope'));
	});

	it('asks for an unlinked project once, then starts there', async () => {
		const linked = vi.fn(() => {
			saved = [{ ...saved[0], sentryProjects: [link] }, saved[1]];
			return saved[0];
		});
		transport.mockInvoke('link_sentry_project', linked);
		const first = sentry.issues.find((i) => i.id === '1')!;
		sentry.showProject(sentry.rows[0].key);
		sentry.select(first);
		await sentry.fix(first);
		expect(start).not.toHaveBeenCalled();
		expect(sentry.linking).toBe(first);

		await sentry.link(store.projects[0]);
		expect(linked).toHaveBeenCalledWith({ path: '/app', link });
		expect(sentry.linking).toBeNull();
		expect(start).toHaveBeenLastCalledWith('/app', 'WEB-1', 'Fix it');
		expect(sentry.pickedName).toBe('App');

		await sentry.fix(sentry.issues.find((i) => i.id === '2')!);
		expect(start).toHaveBeenLastCalledWith('/app', 'WEB-2', 'Fix it');
		expect(sentry.fixing).toBe(false);
	});

	it('starts where the desktop linked it since the projects were read', async () => {
		saved = [saved[0], { ...saved[1], sentryProjects: [link] }];
		sentry.showProject(sentry.rows[0].key);
		sentry.select(sentry.issues[0]);
		await sentry.fix(sentry.issues[0]);
		// The row it was picked from is /old's now.
		expect(sentry.pickedRow?.path).toBe('/old');
		expect(ids()).toEqual(['1', '2']);
		expect(sentry.linking).toBeNull();
		expect(start).toHaveBeenCalledWith('/old', expect.any(String), 'Fix it');
	});

	it('starts nothing when the links could not be read', async () => {
		saved = [{ ...saved[0], sentryProjects: [link] }, saved[1]];
		store.projects = saved;
		transport.mockInvoke('list_projects', () => Promise.reject(new Error('offline')));
		sentry.select(sentry.issues[0]);
		await sentry.fix(sentry.issues[0]);
		expect(start).not.toHaveBeenCalled();
		expect(sentry.linking).toBeNull();
		expect(sentry.fixing).toBe(false);
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("projects couldn't be read"));
	});

	it('keeps asking for the project when another account reads the issue', async () => {
		const first = sentry.issues.find((i) => i.id === '1')!;
		sentry.select(first);
		await sentry.fix(first);
		transport.mockInvoke('sentry_overview', () => ({
			...overview(),
			issues: [{ ...issue('1'), accountId: 'b' }]
		}));
		await sentry.refresh();
		expect(sentry.linking).toMatchObject({ id: '1', accountId: 'b' });
	});

	it("shows no other project's issues when the picked one can't be read", async () => {
		sentry.showProject(sentry.rows[0].key);
		transport.mockInvoke('sentry_overview', () => ({
			projects: [{ ...overview().projects[0], org: 'beta' }],
			issues: [{ ...issue('9'), org: 'beta' }],
			truncated: [],
			failures: [{ accountId: 'a', org: 'acme', message: 'limited' }]
		}));
		sentry.setPeriod('14d');
		await vi.advanceTimersByTimeAsync(0);
		expect(sentry.unresolved).toHaveLength(1);
		expect(ids()).toEqual([]);
		expect(sentry.pickedName).toBe('web');
		// Linked meanwhile, but still not read.
		store.projects = [{ name: 'App', path: '/app/', sentryProjects: [link] }];
		expect(sentry.pickedName).toBe('App');
		store.projects = [{ name: '', path: '/app/', sentryProjects: [link] }];
		expect(sentry.pickedName).toBe('app');
	});

	it('stops asking for a project once its issue is left', async () => {
		const [first, second] = sentry.issues;
		sentry.select(first);
		await sentry.fix(first);
		expect(sentry.linking).toBe(first);
		sentry.select(null);
		expect(sentry.linking).toBeNull();

		sentry.select(first);
		const late = sentry.fix(first);
		sentry.select(second);
		await late;
		expect(sentry.linking).toBeNull();
	});

	it('starts nothing when the link fails', async () => {
		transport.mockInvoke('link_sentry_project', () => Promise.reject(new Error('offline')));
		sentry.select(sentry.issues[0]);
		await sentry.fix(sentry.issues[0]);
		await sentry.link(store.projects[0]);
		expect(start).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("Couldn't link web: offline");
		expect(sentry.fixing).toBe(false);
	});

	it('sums up on Home, and says when something was not read', async () => {
		expect(sentrySummary(sentry)).toBe('1 got worse · 2 unresolved');
		transport.mockInvoke('sentry_overview', () => ({
			...overview(),
			issues: [issue('2', 'ongoing')],
			failures: [{ accountId: 'a', org: 'other', message: 'limited' }]
		}));
		await sentry.refresh();
		expect(sentrySummary(sentry)).toBe("Nothing got worse · 1 unresolved · some couldn't be read");
	});
});
