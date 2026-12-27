import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockTransport, type MockTransport } from '@workbench/transport';
import { ControlPlaneStore } from './control-plane.svelte.ts';
import type { ProjectConfig } from '@workbench/types';

describe('ControlPlaneStore', () => {
	let transport: MockTransport;
	let store: ControlPlaneStore;

	beforeEach(() => {
		transport = createMockTransport();
		store = new ControlPlaneStore(transport);
	});

	it('loadProjects populates projects', async () => {
		transport.mockInvoke('list_projects', () => [{ name: 'a', path: '/a' }]);
		await store.loadProjects();
		expect(store.projects).toEqual([{ name: 'a', path: '/a' }]);
	});

	it('reads the projects again when an edit was saved after they were asked for', async () => {
		const [a, b] = [
			{ name: 'a', path: '/a' },
			{ name: 'b', path: '/b' }
		];
		let answer = (_: ProjectConfig[]) => {};
		transport.mockInvoke('list_projects', () => new Promise((resolve) => (answer = resolve)));
		transport.mockInvoke('add_project', () => b);
		const reading = store.loadProjects();
		await store.addProject({ name: 'b', path: '/b' } as never);
		transport.mockInvoke('list_projects', () => [a, b]);
		answer([a]);
		expect(await reading).toBe(true);
		expect(store.projects).toEqual([a, b]);

		transport.mockInvoke('list_projects', () => new Promise((resolve) => (answer = resolve)));
		const slow = store.loadProjects();
		transport.mockInvoke('list_projects', () => [a, b]);
		await store.loadProjects();
		answer([a]);
		await slow;
		expect(store.projects).toEqual([a, b]);

		transport.mockInvoke('list_projects', () => Promise.reject(new Error('offline')));
		expect(await store.loadProjects()).toBe(false);
		expect(store.projects).toEqual([a, b]);
	});

	it('moves a Sentry project to the project it is linked to', async () => {
		const link = { server: 'https://sentry.io', org: 'acme', project: 'web' };
		store.projects = [
			{ name: 'a', path: '/a', sentryProjects: [link] },
			{ name: 'b', path: '/b' }
		];
		transport.mockInvoke('link_sentry_project', () => ({
			name: 'b',
			path: '/b',
			sentryProjects: [link]
		}));
		await store.linkSentry('/b', link);
		expect(store.projects.map((p) => p.sentryProjects)).toEqual([undefined, [link]]);
	});

	it('adds, edits and removes one project, keeping the list in step', async () => {
		store.projects = [{ name: 'a', path: '/a' }];
		transport.mockInvoke('add_project', (args) => ({ ...(args as { edit: object }).edit }));
		transport.mockInvoke('update_project', () => ({ name: 'A', path: '/a', group: 'g' }));
		transport.mockInvoke('remove_project', () => undefined);
		await store.addProject({ path: '/b', name: 'b' });
		await store.updateProject({ path: '/a', name: 'A', group: 'g' });
		expect(store.projects).toEqual([
			{ name: 'A', path: '/a', group: 'g' },
			{ path: '/b', name: 'b' }
		]);
		await store.removeProject('/b');
		expect(store.projects.map((p) => p.path)).toEqual(['/a']);
	});

	it('a refused project edit throws and leaves the list alone', async () => {
		store.projects = [{ name: 'a', path: '/a' }];
		transport.mockInvoke('add_project', () => {
			throw new Error('already a project: /a');
		});
		await expect(store.addProject({ path: '/a', name: '' })).rejects.toThrow(/already/);
		expect(store.projects).toHaveLength(1);
	});

	it('loadWorktrees stores per-project worktrees', async () => {
		transport.mockInvoke('list_worktrees', () => [{ path: '/a/wt', branch: 'x', isMain: false }]);
		await store.loadWorktrees('/a');
		expect(store.worktrees['/a']).toHaveLength(1);
	});

	describe('ensureWorktrees', () => {
		it('loads once per path, even while the first load is in flight', async () => {
			let calls = 0;
			transport.mockInvoke('list_worktrees', () => {
				calls++;
				return [{ path: '/a', branch: 'main', isMain: true }];
			});
			await Promise.all([store.ensureWorktrees('/a'), store.ensureWorktrees('/a')]);
			await store.ensureWorktrees('/a');
			expect(calls).toBe(1);
			expect(store.worktrees['/a']).toHaveLength(1);
		});

		it('treats a folder git refuses as having no worktrees, without an error', async () => {
			transport.mockInvoke('list_worktrees', () => {
				throw new Error('workbench-server: not a git repository: fatal');
			});
			await store.ensureWorktrees('/plain');
			expect(store.worktrees['/plain']).toEqual([]);
			expect(store.worktreeErrors).toEqual({});
			expect(store.error).toBeNull();
		});

		it('keeps any other failure apart from that, and tries again', async () => {
			let up = false;
			transport.mockInvoke('list_projects', () => []);
			transport.mockInvoke('list_worktrees', () => {
				if (!up) throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
				return [{ path: '/a', branch: 'main', isMain: true }];
			});
			await store.ensureWorktrees('/a');
			expect(store.worktrees['/a']).toBeUndefined();
			expect(store.worktreeErrors['/a']).toBe('503 Service Unavailable');

			up = true;
			await store.ensureWorktrees('/a');
			expect(store.worktrees['/a']).toHaveLength(1);
			expect(store.worktreeErrors).toEqual({});

			up = false;
			await store.refresh();
			expect(store.worktrees['/a']).toHaveLength(1);
		});

		it("refresh loads a path the host didn't answer for", async () => {
			let up = false;
			transport.mockInvoke('list_projects', () => []);
			transport.mockInvoke('list_worktrees', () => {
				if (!up) throw new Error('timed out');
				return [{ path: '/a', branch: 'main', isMain: true }];
			});
			await store.ensureWorktrees('/a');
			up = true;
			await store.refresh();
			expect(store.worktrees['/a']).toHaveLength(1);
		});

		it('refreshWorktrees reads a loaded path again and keeps its list when that fails', async () => {
			let answer = () => [{ path: '/a', branch: 'main', isMain: true }];
			transport.mockInvoke('list_worktrees', () => answer());
			await store.ensureWorktrees('/a');
			answer = () => [{ path: '/a', branch: 'feature', isMain: true }];
			await store.refreshWorktrees('/a');
			expect(store.worktrees['/a'][0].branch).toBe('feature');
			answer = () => {
				throw new Error('timed out');
			};
			await store.refreshWorktrees('/a');
			expect(store.worktrees['/a'][0].branch).toBe('feature');
			expect([store.error, store.worktreeErrors]).toEqual([null, {}]);
		});

		it('refresh re-fetches the loaded paths', async () => {
			transport.mockInvoke('list_projects', () => []);
			let branch = 'main';
			transport.mockInvoke('list_worktrees', () => [{ path: '/a', branch, isMain: true }]);
			await store.ensureWorktrees('/a');
			branch = 'next';
			await store.refresh();
			expect(store.worktrees['/a'][0].branch).toBe('next');
		});
	});

	describe('loadGithubUrl', () => {
		let calls: number;
		const remote = (result: unknown) =>
			transport.mockInvoke('github_get_remote', () => {
				calls++;
				return result;
			});

		beforeEach(() => (calls = 0));

		it('stores the repo web URL and loads each path once', async () => {
			remote({ owner: 'o', repo: 'r', htmlUrl: 'https://github.com/o/r' });
			await store.loadGithubUrl('/a');
			await store.loadGithubUrl('/a');
			expect(store.githubUrls['/a']).toBe('https://github.com/o/r');
			expect(calls).toBe(1);
		});

		it('caches null for a folder without a GitHub origin', async () => {
			remote(null);
			await store.loadGithubUrl('/a');
			await store.loadGithubUrl('/a');
			expect(store.githubUrls['/a']).toBeNull();
			expect(calls).toBe(1);
		});

		it('leaves a failed request uncached, without an error, so the next call retries', async () => {
			transport.mockInvoke('github_get_remote', () => {
				throw new Error('offline');
			});
			await store.loadGithubUrl('/a');
			expect('/a' in store.githubUrls).toBe(false);
			expect(store.error).toBeNull();

			remote({ owner: 'o', repo: 'r', htmlUrl: 'https://github.com/o/r' });
			await store.loadGithubUrl('/a');
			expect(store.githubUrls['/a']).toBe('https://github.com/o/r');
		});

		it('collapses concurrent calls for one path into one request', async () => {
			remote(null);
			await Promise.all([store.loadGithubUrl('/a'), store.loadGithubUrl('/a')]);
			expect(calls).toBe(1);
		});

		it('is re-fetched by refresh()', async () => {
			remote(null);
			transport.mockInvoke('list_projects', () => []);
			await store.loadGithubUrl('/a');

			remote({ owner: 'o', repo: 'r', htmlUrl: 'https://github.com/o/r' });
			await store.refresh();
			expect(calls).toBe(2);
			expect(store.githubUrls).toEqual({ '/a': 'https://github.com/o/r' });
		});
	});

	it('createWorktree reloads worktrees on success', async () => {
		const calls: string[] = [];
		transport.mockInvoke('create_worktree', () => {
			calls.push('create');
			return '/a/feature';
		});
		transport.mockInvoke('list_worktrees', () => {
			calls.push('list');
			return [];
		});
		const result = await store.createWorktree('/a', 'feature');
		expect(result).toBe('/a/feature');
		expect(calls).toEqual(['create', 'list']);
	});

	it('addWorktree checks out an existing branch and throws a refusal', async () => {
		const requests: unknown[] = [];
		transport.mockInvoke('create_worktree', (args) => {
			requests.push((args as { request: unknown }).request);
			if (requests.length > 1) throw new Error('branch is already checked out');
			return '/a-fix';
		});
		transport.mockInvoke('list_worktrees', () => [{ path: '/a-fix', branch: 'fix' }]);
		expect(await store.addWorktree('/a', 'fix', false)).toBe('/a-fix');
		expect(requests[0]).toEqual({ repoPath: '/a', branch: 'fix', newBranch: false });
		expect(store.worktrees['/a']).toHaveLength(1);
		await expect(store.addWorktree('/a', 'fix', false)).rejects.toThrow(/checked out/);
		expect(store.error).toBeNull();
	});

	describe('a listing asked for before a worktree was made or removed', () => {
		const main = { path: '/a', head: '1', branch: 'main', isMain: true };
		const fix = { path: '/a-fix', head: '2', branch: 'fix', isMain: false };
		let settle: { resolve: (v: unknown) => void; reject: (e: Error) => void };
		let answer: () => unknown;

		beforeEach(async () => {
			transport.mockInvoke('list_projects', () => []);
			transport.mockInvoke('create_worktree', () => '/a-fix');
			transport.mockInvoke('remove_worktree', () => null);
			transport.mockInvoke('list_worktrees', () => answer());
			answer = () => [main];
			await store.ensureWorktrees('/a');
		});

		const stalledRefresh = () => {
			answer = () => new Promise((resolve, reject) => (settle = { resolve, reject }));
			return store.refresh();
		};

		it("can't take the new one away, however it ends", async () => {
			for (const end of [() => settle.resolve([main]), () => settle.reject(new Error('timeout'))]) {
				const refresh = stalledRefresh();
				answer = () => [main, fix];
				await store.addWorktree('/a', 'fix', true);
				end();
				await refresh;
				expect(store.worktrees['/a']).toEqual([main, fix]);
			}
		});

		it("can't bring the removed one back, even when the re-list fails", async () => {
			answer = () => [main, fix];
			await store.loadWorktrees('/a');
			const refresh = stalledRefresh();
			answer = () => {
				throw new Error('timeout');
			};
			await store.removeWorktree('/a', '/a-fix');
			settle.resolve([main, fix]);
			await refresh;
			expect(store.worktrees['/a']).toEqual([main]);
		});
	});

	it('loadRepoRoot keeps the root it got and asks again after a failure', async () => {
		let up = false;
		let calls = 0;
		transport.mockInvoke('git_info', () => {
			calls++;
			if (!up) throw new Error('timed out');
			return { branch: 'main', repoRoot: '/real/a', isWorktree: false };
		});
		await store.loadRepoRoot('/link/a');
		expect([store.repoRoots, store.error]).toEqual([{}, null]);
		up = true;
		await store.loadRepoRoot('/link/a');
		await store.loadRepoRoot('/link/a');
		expect(store.repoRoots['/link/a']).toBe('/real/a');
		expect(calls).toBe(2);
	});

	it("addWorktree answers the path as the list spells it, not as the project's symlink does", async () => {
		transport.mockInvoke('create_worktree', () => '/link/a-fix');
		transport.mockInvoke('list_worktrees', () => [
			{ path: '/real/a', branch: 'main' },
			{ path: '/real/a-fix', branch: 'fix' }
		]);
		expect(await store.addWorktree('/link/a', 'fix', true)).toBe('/real/a-fix');
	});

	it('removeWorktree drops the row at once, sends the options and re-lists', async () => {
		store.worktrees = {
			'/a': [
				{ path: '/a', head: '1', branch: 'main', isMain: true },
				{ path: '/a-x', head: '2', branch: 'x', isMain: false }
			]
		};
		let sent: unknown;
		transport.mockInvoke('remove_worktree', (args) => {
			sent = args;
			return { branchDeleted: true };
		});
		let listed = 0;
		transport.mockInvoke('list_worktrees', () => {
			listed++;
			return [{ path: '/a', head: '1', branch: 'main', isMain: true }];
		});
		const removed = await store.removeWorktree('/a', '/a-x', { deleteBranch: true });
		expect(removed).toEqual({ branchDeleted: true });
		expect(sent).toEqual({
			repoPath: '/a',
			worktreePath: '/a-x',
			force: false,
			deleteBranch: true
		});
		expect(store.worktrees['/a'].map((w) => w.path)).toEqual(['/a']);
		await vi.waitFor(() => expect(listed).toBe(1));
	});

	it('a refused removeWorktree throws and keeps the row', async () => {
		const row = { path: '/a-x', head: '2', branch: 'x', isMain: false };
		store.worktrees = { '/a': [row] };
		transport.mockInvoke('remove_worktree', () => {
			throw new Error('contains modified or untracked files');
		});
		await expect(store.removeWorktree('/a', '/a-x')).rejects.toThrow(/modified/);
		expect(store.worktrees['/a']).toEqual([row]);
	});

	it('captures errors from the transport into store.error', async () => {
		transport.mockInvoke('list_projects', () => {
			throw new Error('network down');
		});
		await store.loadProjects();
		expect(store.error).toBe('network down');
		expect(store.projects).toEqual([]);
	});

	it('keeps a failure a concurrent success finishing later would have hidden', async () => {
		let answer: (v: unknown) => void = () => {};
		transport.mockInvoke('list_worktrees', () => new Promise((r) => (answer = r)));
		transport.mockInvoke('list_projects', () => {
			throw new Error('network down');
		});
		const worktrees = store.loadWorktrees('/a');
		await store.loadProjects();
		answer([]);
		await worktrees;
		expect(store.error).toBe('network down');

		transport.mockInvoke('list_projects', () => []);
		await store.loadProjects();
		expect(store.error).toBeNull();
	});
});
