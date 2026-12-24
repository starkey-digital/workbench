import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'svelte-sonner';
import { clearInvokeMocks, invokeSpy, mockInvoke } from '../../../test/tauri-mocks';
import type { ProjectConfig } from '$types/workbench';
import type { SentryIssue, SentryOverview, SentryProjectRef } from '$types/sentry';
import { SentryStore } from './sentry.svelte';

vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const server = 'https://sentry.io';
const account = { id: 'a', name: 'Work', server };

function issue(id: string): SentryIssue {
	return {
		accountId: 'a',
		server,
		org: 'acme',
		project: 'web',
		id,
		shortId: `WEB-${id}`,
		title: id,
		culprit: '',
		level: 'error',
		substatus: 'new',
		events: 1,
		users: 1,
		firstSeen: '2026-12-01T00:00:00Z',
		lastSeen: '2026-12-24T00:00:00Z',
		permalink: '',
		trend: []
	};
}

function overview(...ids: string[]): SentryOverview {
	return {
		projects: [
			{
				accountId: 'a',
				server,
				org: 'acme',
				project: 'web',
				name: 'Web',
				platform: null,
				environments: []
			}
		],
		issues: ids.map(issue),
		truncated: [],
		failures: []
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('SentryStore', () => {
	let projects = $state<ProjectConfig[]>([]);
	const workspaces = $state({ visits: 0 });
	const instances = $state({
		visits: 0,
		activeId: 'local',
		activeRemote: undefined,
		localId: 'local' as const,
		setActive: (id: string) => {
			instances.visits += 1;
			instances.activeId = id;
		}
	});
	const startSession = vi.fn();
	let store: SentryStore;

	const ids = () => store.issues.map((i) => i.id);

	beforeEach(async () => {
		projects = [{ name: 'App', path: '/app' }];
		instances.activeId = 'local';
		startSession.mockReset();
		store = new SentryStore({
			projects: {
				get projects() {
					return projects;
				},
				linkSentry: async (path: string, ref: SentryProjectRef) => {
					projects = projects.map((p) => (p.path === path ? { ...p, sentryProjects: [ref] } : p));
				}
			},
			workspaces,
			instances,
			sessions: { startAgentActionByProject: startSession }
		});
		mockInvoke('sentry_accounts', () => [account]);
		mockInvoke('sentry_overview', () => overview('1', '2'));
		await store.load();
	});

	afterEach(() => {
		store.dispose();
		clearInvokeMocks();
		vi.mocked(toast.success).mockReset();
		vi.mocked(toast.error).mockReset();
	});

	it('asks Sentry for nothing while there is no account', async () => {
		mockInvoke('sentry_accounts', () => []);
		invokeSpy.mockClear();
		await store.load();
		expect(invokeSpy.mock.calls.map(([command]) => command)).toEqual(['sentry_accounts']);
		expect(store.problemCount).toBe(0);
	});

	it('closes when the person goes to a workspace or another server', () => {
		store.toggle();
		expect(store.open).toBe(true);
		workspaces.visits += 1;
		expect(store.open).toBe(false);

		store.toggle();
		instances.setActive('remote');
		expect(store.open).toBe(false);
		instances.setActive('local');
		expect(store.open).toBe(false);
	});

	it('drops an answer to a question asked before the latest', async () => {
		const slow = deferred<SentryOverview>();
		mockInvoke('sentry_overview', () => slow.promise);
		const first = store.refresh();
		mockInvoke('sentry_overview', () => overview('new'));
		store.setPeriod('14d');
		await flush();
		slow.resolve(overview('stale'));
		await first;
		expect(ids()).toEqual(['new']);
		expect(store.loading).toBe(false);
	});

	it('keeps the last overview when a refresh fails', async () => {
		mockInvoke('sentry_overview', () => Promise.reject('offline'));
		await store.refresh();
		expect(store.error).toBe('offline');
		expect(ids()).toEqual(['1', '2']);
	});

	it('keeps the issues of an organization it could not read, for the same question only', async () => {
		const failed = {
			...overview(),
			projects: [],
			failures: [{ accountId: 'a', org: 'acme', message: 'limited' }]
		};
		mockInvoke('sentry_overview', () => failed);
		await store.refresh();
		expect(ids()).toEqual(['1', '2']);
		expect(store.failures).toHaveLength(1);

		store.setPeriod('14d');
		await flush();
		expect(ids()).toEqual([]);
	});

	it('acts on the open issue with the account that reads it now', async () => {
		store.select(store.issues[0]);
		mockInvoke('sentry_overview', () => ({
			...overview(),
			issues: [{ ...issue('1'), accountId: 'b' }]
		}));
		await store.refresh();
		expect(store.selected?.accountId).toBe('b');
	});

	it('forgets what an account read once it points to another server', async () => {
		store.select(store.issues[0]);
		mockInvoke('sentry_put_account', () => ({ ...account, server: 'https://other.example' }));
		mockInvoke('sentry_overview', () => ({
			...overview(),
			projects: [],
			failures: [{ accountId: 'a', org: 'acme', message: 'limited' }]
		}));
		await store.putAccount({ id: 'a', name: 'Work', server: 'https://other.example', token: 't' });
		await flush();
		expect(ids()).toEqual([]);
		expect(store.selected).toBeNull();
	});

	it('hides a resolved issue Sentry still lists, and Undo brings it back', async () => {
		await store.settle(store.issues[0], 'resolved');
		await store.refresh();
		expect(ids()).toEqual(['2']);

		const options = vi.mocked(toast.success).mock.calls[0][1];
		(options?.action as unknown as { onClick: () => void }).onClick();
		await flush();
		expect(invokeSpy).toHaveBeenCalledWith('sentry_set_status', {
			accountId: 'a',
			server,
			org: 'acme',
			issueId: '1',
			status: 'unresolved'
		});
		expect(ids().sort()).toEqual(['1', '2']);
	});

	it('puts the issue back when Sentry refuses the change', async () => {
		mockInvoke('sentry_set_status', () => Promise.reject('no scope'));
		await store.settle(store.issues[0], 'ignored');
		expect(ids().sort()).toEqual(['1', '2']);
		expect(toast.error).toHaveBeenCalledWith("Couldn't change WEB-1: no scope");
	});

	it('shows only the picked issue when details answer out of order', async () => {
		const slow = deferred<unknown>();
		mockInvoke('sentry_issue', (args) =>
			(args as { issueId: string }).issueId === '1' ? slow.promise : { shortId: 'WEB-2' }
		);
		const [one, two] = store.issues;
		store.select(one);
		store.select(two);
		await flush();
		slow.resolve({ shortId: 'WEB-1' });
		await flush();
		expect(store.detail?.shortId).toBe('WEB-2');
	});

	it('asks for the project of an unlinked issue, then fixes it there on this machine', async () => {
		mockInvoke('sentry_fix_prompt', () => 'Fix WEB-1');
		instances.activeId = 'remote';
		await store.fix(store.issues[0]);
		expect(startSession).not.toHaveBeenCalled();
		expect(store.linking?.fix?.id).toBe('1');

		await store.link('/app');
		expect(projects[0].sentryProjects).toEqual([{ server, org: 'acme', project: 'web' }]);
		expect(store.linking).toBeNull();
		expect(instances.activeId).toBe('local');
		expect(startSession).toHaveBeenCalledWith(
			'/app',
			{ name: 'WEB-1', prompt: 'Fix WEB-1' },
			'claude'
		);
		expect(store.fixing).toBeNull();
	});
});
