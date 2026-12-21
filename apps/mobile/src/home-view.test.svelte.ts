import { expect, it } from 'vitest';
import { HomeView } from './home-view.svelte.ts';

it('opens each project on its main checkout, and keeps the pick until then', () => {
	const home = new HomeView();
	home.openProject('/api');
	home.worktree = '/api-sso';
	expect([home.project, home.worktree]).toEqual(['/api', '/api-sso']);

	home.closeProject();
	expect(home.project).toBeNull();

	home.openProject('/web');
	expect([home.project, home.worktree]).toEqual(['/web', null]);
});
