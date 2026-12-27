import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpTransport } from './http.ts';
import { createMockTransport } from './mock.ts';

function mockFetch(impl: (url: string, init: RequestInit) => Response | Promise<Response>) {
	const spy = vi.fn(impl);
	vi.stubGlobal('fetch', spy);
	return spy;
}

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

describe('HttpTransport route mapping', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('maps Git review to the registered project and exact worktree/file', async () => {
		const f = mockFetch(() => json('diff'));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await t.invoke('git_status', { path: '/repo' });
		expect(f.mock.calls[0][0]).toBe('http://host:4317/projects/git-status?projectPath=%2Frepo');
		await t.invoke('git_file_diff', {
			path: '/repo-wt',
			projectPath: '/repo',
			file: 'space & name.ts',
			staged: false
		});
		const url = new URL(f.mock.calls[1][0]);
		expect(url.pathname).toBe('/projects/git-diff');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			projectPath: '/repo',
			worktreePath: '/repo-wt',
			file: 'space & name.ts',
			staged: 'false'
		});
	});

	it("puts the host's active Claude account, null for the default login", async () => {
		const f = mockFetch(() => new Response(null, { status: 204 }));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await t.invoke('set_active_claude_account', { id: null });
		const [url, init] = f.mock.calls[0];
		expect(url).toBe('http://host:4317/settings/active-claude-account');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(String(init.body))).toEqual({ id: null });
	});

	it("maps the Sentry commands to the host's routes", async () => {
		const f = mockFetch(() => json(null));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const issue = { accountId: 'a', server: 'https://sentry.io', org: 'acme', issueId: '7' };
		const link = { server: 'https://sentry.io', org: 'acme', project: 'web' };
		await t.invoke('sentry_accounts', undefined);
		await t.invoke('sentry_overview', { period: '24h', environment: null });
		await t.invoke('sentry_overview', { period: '14d', environment: 'production' });
		await t.invoke('sentry_issue', issue);
		await t.invoke('sentry_set_status', { ...issue, status: 'resolved' });
		await t.invoke('sentry_fix_prompt', issue);
		await t.invoke('link_sentry_project', { path: '/repo', link });
		const query = 'accountId=a&server=https%3A%2F%2Fsentry.io&org=acme&issueId=7';
		expect(f.mock.calls.map(([url, init]) => `${init.method} ${url.slice(16)}`)).toEqual([
			'GET /sentry/accounts',
			'GET /sentry/overview?period=24h',
			'GET /sentry/overview?period=14d&environment=production',
			`GET /sentry/issue?${query}`,
			'PUT /sentry/status',
			'POST /sentry/fix-prompt',
			'PUT /projects/sentry-link'
		]);
		const body = (call: number) => JSON.parse(String(f.mock.calls[call][1].body));
		expect(body(4)).toEqual({ ...issue, status: 'resolved' });
		expect(body(5)).toEqual(issue);
		expect(body(6)).toEqual({ path: '/repo', link });
	});

	it('maps list_projects to GET /projects', async () => {
		const f = mockFetch(() => json([{ name: 'a', path: '/a' }]));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const res = await t.invoke('list_projects', undefined);
		expect(f).toHaveBeenCalledOnce();
		const [url, init] = f.mock.calls[0];
		expect(url).toBe('http://host:4317/projects');
		expect(init.method).toBe('GET');
		expect(res).toEqual([{ name: 'a', path: '/a' }]);
	});

	it('maps one-project edits to /projects and the folder picker to /fs/folders', async () => {
		const f = mockFetch((_url, init) =>
			init.method === 'DELETE' ? new Response(null, { status: 204 }) : json({})
		);
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const edit = { path: '/repo', name: 'Repo', claudeAccountId: '' };
		await t.invoke('add_project', { edit });
		await t.invoke('update_project', { edit });
		await t.invoke('remove_project', { path: '/repo' });
		await t.invoke('list_folders', {});
		await t.invoke('list_folders', { path: '/home/me' });
		expect(f.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
			['POST', 'http://host:4317/projects', JSON.stringify(edit)],
			['PUT', 'http://host:4317/projects', JSON.stringify(edit)],
			['DELETE', 'http://host:4317/projects', JSON.stringify({ path: '/repo' })],
			['GET', 'http://host:4317/fs/folders', undefined],
			['GET', 'http://host:4317/fs/folders?path=%2Fhome%2Fme', undefined]
		]);
	});

	it('maps making a project to /fs/folders, /projects/clone and /github/repos', async () => {
		const f = mockFetch(() => json({}));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const folder = { parent: '/home/me', name: 'new', gitInit: true };
		const clone = { url: 'https://github.com/acme/app', parent: '/home/me/Repos' };
		await t.invoke('create_folder', { request: folder });
		await t.invoke('clone_project', { request: clone });
		await t.invoke('github_list_repos', undefined);
		expect(f.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
			['POST', 'http://host:4317/fs/folders', JSON.stringify(folder)],
			['POST', 'http://host:4317/projects/clone', JSON.stringify(clone)],
			['GET', 'http://host:4317/github/repos', undefined]
		]);
	});

	it('puts path in the query string for list_worktrees', async () => {
		const f = mockFetch(() => json([]));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await t.invoke('list_worktrees', { path: '/repo' });
		expect(f.mock.calls[0][0]).toBe('http://host:4317/projects/worktrees?path=%2Frepo');
	});

	it('maps github_get_remote to GET /projects/github-remote and passes null through', async () => {
		const f = mockFetch(() => json(null));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const res = await t.invoke('github_get_remote', { path: '/repo' });
		expect(f.mock.calls[0][0]).toBe('http://host:4317/projects/github-remote?path=%2Frepo');
		expect(res).toBeNull();
	});

	it('drops undefined query params instead of serializing "undefined"', async () => {
		const f = mockFetch(() => json(null));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		// path intentionally missing
		await t.invoke('list_worktrees', {} as never);
		expect(f.mock.calls[0][0]).toBe('http://host:4317/projects/worktrees');
	});

	it('create_worktree returns the bare string result', async () => {
		mockFetch(() => json('/repo-feature'));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const path = await t.invoke('create_worktree', { request: { repoPath: '/repo' } });
		expect(path).toBe('/repo-feature');
	});

	it('sends the bearer token when configured', async () => {
		const f = mockFetch(() => json([]));
		const t = createHttpTransport({ baseUrl: 'http://host:4317', token: 'secret' });
		await t.invoke('list_projects', undefined);
		const headers = f.mock.calls[0][1].headers as Record<string, string>;
		expect(headers.authorization).toBe('Bearer secret');
	});

	it('throws with the server error message on non-ok responses', async () => {
		mockFetch(() => json({ error: 'boom' }, 500));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await expect(t.invoke('list_projects', undefined)).rejects.toThrow(/boom/);
	});

	it('maps the host update to GET/POST /host/update and keeps the HTTP status on errors', async () => {
		const f = mockFetch((_url, init) =>
			init.method === 'POST'
				? json({ version: '1.1.0' }, 202)
				: json({ error: "this server can't update its host" }, 501)
		);
		const t = createHttpTransport({ baseUrl: 'http://host:4317', token: 'secret' });
		await expect(t.invoke('host_update_status', undefined)).rejects.toMatchObject({ status: 501 });
		await expect(t.invoke('host_update_status', { fresh: true })).rejects.toMatchObject({
			status: 501
		});
		expect(await t.invoke('host_update_install', { version: '1.1.0' })).toEqual({
			version: '1.1.0'
		});
		expect(f.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
			['GET', 'http://host:4317/host/update', undefined],
			['GET', 'http://host:4317/host/update?fresh=true', undefined],
			['POST', 'http://host:4317/host/update', JSON.stringify({ version: '1.1.0' })]
		]);
	});

	it("maps the sidebar's git changes to the worktree they run in", async () => {
		const f = mockFetch(() => json(true));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await t.invoke('git_stage', { path: '/repo-wt', projectPath: '/repo', files: ['a.ts'] });
		expect(f.mock.calls[0][0]).toBe('http://host:4317/projects/git/stage');
		expect(JSON.parse(String(f.mock.calls[0][1].body))).toEqual({
			projectPath: '/repo',
			worktreePath: '/repo-wt',
			files: ['a.ts']
		});
		await t.invoke('git_push', { path: '/repo', setUpstream: true });
		expect(f.mock.calls[1][0]).toBe('http://host:4317/projects/git/push');
		expect(JSON.parse(String(f.mock.calls[1][1].body))).toEqual({
			projectPath: '/repo',
			setUpstream: true
		});
		await t.invoke('git_log', { path: '/repo', maxCount: 20 });
		expect(f.mock.calls[2][0]).toBe(
			'http://host:4317/projects/git-log?projectPath=%2Frepo&maxCount=20'
		);
		await t.invoke('github_merge_pr', {
			projectPath: '/repo',
			prNumber: 7,
			options: { method: 'squash', deleteBranch: true, admin: false, auto: true }
		});
		expect(f.mock.calls[3][0]).toBe('http://host:4317/projects/github/merge');
		await t.invoke('github_project_status', { projectPath: '/repo' });
		expect(f.mock.calls[4][0]).toBe('http://host:4317/projects/github-status?projectPath=%2Frepo');
	});

	it('throws for commands the server does not expose', async () => {
		mockFetch(() => json(null));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await expect(t.invoke('save_projects', { projects: [] })).rejects.toThrow(/not supported/);
	});
});

describe('MockTransport', () => {
	it('routes invoke to the registered handler', async () => {
		const t = createMockTransport();
		t.mockInvoke('list_projects', () => [{ name: 'm', path: '/m' }]);
		expect(await t.invoke('list_projects', undefined)).toEqual([{ name: 'm', path: '/m' }]);
	});

	it('delivers emitted events to subscribers and stops after unsubscribe', async () => {
		const t = createMockTransport();
		const seen: unknown[] = [];
		const unsub = await t.subscribe('codex:notify', (p) => seen.push(p));
		t.emitMockEvent('codex:notify', { a: 1 });
		unsub();
		t.emitMockEvent('codex:notify', { a: 2 });
		expect(seen).toEqual([{ a: 1 }]);
	});
});

describe('HttpTransport request timeouts', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		// A server that never answers: the fetch rejects only when its signal fires.
		mockFetch(
			(_url, init) =>
				new Promise((_, reject) =>
					init.signal?.addEventListener('abort', () =>
						reject(new DOMException('aborted', 'AbortError'))
					)
				)
		);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	/** Milliseconds until `invoke` gives up, and the error it gives up with. */
	async function budget(run: () => Promise<unknown>) {
		let error: Error | null = null;
		void run().catch((e: Error) => (error = e));
		let waited = 0;
		while (!error && waited < 300_000) {
			await vi.advanceTimersByTimeAsync(1000);
			waited += 1000;
		}
		return { waited, message: (error as Error | null)?.message };
	}

	it('rejects a stalled request with a clear timeout error', async () => {
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await expect(budget(() => t.invoke('list_projects', undefined))).resolves.toEqual({
			waited: 10_000,
			message: 'workbench-server: GET /projects timed out after 10s: the server is not responding'
		});
	});

	it('keeps other failures as they are', async () => {
		mockFetch(() => Promise.reject(new TypeError('Failed to fetch')));
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		await expect(t.invoke('list_projects', undefined)).rejects.toThrow('Failed to fetch');
	});

	it('gives routes that do slow work server-side a longer budget', async () => {
		const t = createHttpTransport({ baseUrl: 'http://host:4317' });
		const create = await budget(() => t.invoke('create_worktree', { request: {} } as never));
		expect(create.waited).toBe(120_000);
		const status = await budget(() => t.invoke('git_status', { path: '/repo' }));
		expect(status.waited).toBe(30_000);
	});
});
